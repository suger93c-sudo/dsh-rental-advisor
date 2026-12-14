import { lookupCommute, amapKeyFromConfig } from './amap.js';
import {
  applyCriteriaPatch,
  criteriaWarnings,
  emptyCriteria,
  hasSearchSignal,
  IMAGE_ASPECT_LABELS,
  normalizeImageAspect,
  summarizeCriteria,
} from './criteria.js';
import { fetchImage } from './images.js';
import { buildKeyTags, coverageSummary } from './render.js';
import { evaluateCandidate, publicRank, rankCandidates } from './scoring.js';
import { searchSource, SOURCE_DEFS, SOURCE_IDS } from './sources.js';
import { clamp, clean, errorMessage, normalizeText, unique } from './util.js';

const SHORTLIST_LIMIT = 8;
const COMMUTE_CANDIDATE_LIMIT = 24;
const DEFAULT_PAGES = 2;

function nowIso(clock) {
  const value = typeof clock === 'function' ? clock() : new Date();
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

function shanghaiTime(iso) {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((part) => [part.type, part.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  } catch {
    return iso;
  }
}

function parsePages(value, fallback = DEFAULT_PAGES) {
  const number = Number(value);
  if (!Number.isFinite(number)) return clamp(fallback, 1, 5);
  return clamp(Math.trunc(number), 1, 5);
}

function failedReport(id, pagesRequested, error) {
  const def = SOURCE_DEFS[id] ?? {};
  return {
    id,
    name: def.name ?? id,
    homepage: def.homepage ?? null,
    pagesRequested,
    pagesOk: 0,
    pages: [],
    fetched: 0,
    totalReported: null,
    ok: false,
    error: errorMessage(error),
    detailsEnriched: 0,
    detailsFailed: 0,
  };
}

function sourceComparable(listing) {
  return normalizeText(listing.community ?? '').replace(/[\s()（）·\-—,，.。]/g, '');
}

/**
 * Conservative cross-source duplicate hint: same community + same bedroom count + very similar rent and area.
 * Both listings stay visible; the user/agent gets a warning rather than an automatic deletion.
 */
export function findPossibleDuplicates(listings) {
  const byKey = new Map();
  for (const listing of listings) {
    const community = sourceComparable(listing);
    if (!community || !Number.isFinite(listing.bedrooms) || !Number.isFinite(listing.rent) || !Number.isFinite(listing.area)) continue;
    const key = `${community}|${listing.bedrooms}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(listing);
  }
  const result = new Map();
  for (const group of byKey.values()) {
    for (let i = 0; i < group.length; i += 1) {
      for (let j = i + 1; j < group.length; j += 1) {
        const a = group[i];
        const b = group[j];
        if (a.source === b.source) continue;
        if (a.rentType && b.rentType && a.rentType !== b.rentType) continue;
        if (Math.abs(a.rent - b.rent) / Math.max(a.rent, b.rent, 1) > 0.05) continue;
        if (Math.abs(a.area - b.area) / Math.max(a.area, b.area, 1) > 0.08) continue;
        const msgForB = `另一来源「${a.sourceName ?? a.source}」有疑似同套：${a.title}（${a.rent} 元/月，${a.area}㎡）`;
        const msgForA = `另一来源「${b.sourceName ?? b.source}」有疑似同套：${b.title}（${b.rent} 元/月，${b.area}㎡）`;
        if (!result.has(a.id)) result.set(a.id, msgForB);
        if (!result.has(b.id)) result.set(b.id, msgForA);
      }
    }
  }
  return result;
}

function publicCommuteInfo(info) {
  if (!info) return null;
  const finite = (value) => (Number.isFinite(value) ? value : null);
  return {
    transitMinutes: finite(info.transitMinutes),
    transitTransfers: finite(info.transitTransfers),
    transitCost: finite(info.transitCost),
    transitDistanceMeters: finite(info.transitDistanceMeters),
    drivingMinutes: finite(info.drivingMinutes),
    drivingDistanceMeters: finite(info.drivingDistanceMeters),
    message: info.message ?? null,
  };
}

function buildInspectionQueue(selected) {
  const queue = [];
  for (const candidate of selected) {
    const waiting = (candidate.imageNeeds ?? []).filter((item) => item.state === 'unknown' && item.status === 'not_checked');
    if (!waiting.length) continue;
    const imageCount = candidate.listing.images?.length ?? 0;
    queue.push({
      listingId: candidate.listing.id,
      title: candidate.listing.title,
      aspects: waiting.map((item) => item.aspect),
      aspectLabels: waiting.map((item) => IMAGE_ASPECT_LABELS[item.aspect] ?? item.aspect),
      imageCount,
      canInspect: imageCount > 0,
      reason: imageCount > 0
        ? '来源文字无法确认这些项，需要先看该房源图片并记录证据，再调用 rental_search 重新筛选。'
        : '该房源未提供图片，无法通过看图核验；请在回复中如实标注为未确认，不要调用图片检查。',
    });
  }
  return queue;
}

export class RentalService {
  constructor({
    config = {},
    searchSourceFn = searchSource,
    lookupCommuteFn = lookupCommute,
    fetchImageFn = fetchImage,
    now = () => new Date(),
    sourceIds = SOURCE_IDS,
    shortlistLimit = SHORTLIST_LIMIT,
    commuteCandidateLimit = COMMUTE_CANDIDATE_LIMIT,
  } = {}) {
    this.amapKey = amapKeyFromConfig(config);
    this.searchSourceFn = searchSourceFn;
    this.lookupCommuteFn = lookupCommuteFn;
    this.fetchImageFn = fetchImageFn;
    this.now = now;
    this.sourceIds = [...sourceIds];
    this.shortlistLimit = shortlistLimit;
    this.commuteCandidateLimit = commuteCandidateLimit;
    this.states = new Map();
  }

  _state(sessionId) {
    let state = this.states.get(sessionId);
    if (!state) {
      state = {
        criteria: emptyCriteria(),
        pool: [],
        coverage: null,
        fetchedAt: null,
        pagesPerSource: DEFAULT_PAGES,
        findings: {},
        seenIds: new Set(),
        round: 0,
        searchedAt: null,
      };
      this.states.set(sessionId, state);
    }
    return state;
  }

  reset(sessionId) {
    this.states.delete(sessionId);
    return {
      ok: true,
      status: 'reset',
      cleared: true,
      openingQuestion: '你想找一个什么样的房子？',
      message: '已清空本对话的找房条件和房源记忆。若这是新找房需求，请只问用户一句：你想找一个什么样的房子？',
    };
  }

  async _fetchAll(pagesPerSource, signal) {
    const results = await Promise.all(this.sourceIds.map(async (sourceId) => {
      try {
        const raw = await this.searchSourceFn(sourceId, { pagesPerSource, signal });
        const listings = Array.isArray(raw?.listings) ? raw.listings : [];
        const base = failedReport(sourceId, pagesPerSource, '来源未返回报告');
        const report = { ...base, pagesOk: 1, fetched: listings.length, ok: true, error: null, ...(raw?.report ?? {}) };
        report.id = report.id ?? sourceId;
        report.name = report.name ?? SOURCE_DEFS[sourceId]?.name ?? sourceId;
        return { listings, report };
      } catch (error) {
        return { listings: [], report: failedReport(sourceId, pagesPerSource, error) };
      }
    }));
    return results;
  }

  async search(sessionId, input = {}, { signal } = {}) {
    if (!sessionId) {
      return { ok: false, status: 'error', error: '当前对话没有可用的会话标识，无法保存找房状态。' };
    }
    const state = this._state(sessionId);
    const query = input && typeof input === 'object' ? input : {};
    const rawCriteria = query.criteria && typeof query.criteria === 'object' && !Array.isArray(query.criteria)
      ? query.criteria
      : {};
    state.criteria = applyCriteriaPatch(state.criteria, rawCriteria);
    const warnings = criteriaWarnings(state.criteria);
    const criteriaSummary = summarizeCriteria(state.criteria);

    if (!hasSearchSignal(state.criteria)) {
      return {
        ok: true,
        status: 'needs_criteria',
        message: '目前还没有可用于搜索的条件。请只问一个最关键的问题：你想找一个什么样的房子？先不要抓取或推荐。',
        openingQuestion: '你想找一个什么样的房子？',
        criteriaSummary,
        criteria: state.criteria,
        warnings,
        results: [],
        inspectionQueue: [],
        presentationReady: true,
        coverage: [],
        coverageSummary: '尚未抓取来源数据。',
      };
    }

    const pagesPerSource = parsePages(query.pagesPerSource, state.pagesPerSource);
    const requestedRefresh = query.refresh === true;
    let fetchedNow = false;
    if (requestedRefresh || state.pool.length === 0) {
      const results = await this._fetchAll(pagesPerSource, signal);
      const listings = [];
      for (const result of results) {
        for (const listing of result.listings) {
          if (listing?.id) listings.push(listing);
        }
      }
      const byId = new Map();
      for (const listing of listings) if (!byId.has(listing.id)) byId.set(listing.id, listing);
      state.pool = [...byId.values()];
      state.coverage = results.map((result) => result.report);
      state.pagesPerSource = pagesPerSource;
      state.fetchedAt = nowIso(this.now);
      fetchedNow = true;
      if (!state.coverage.some((report) => report.ok)) {
        state.searchedAt = state.fetchedAt;
        return {
          ok: false,
          status: 'sources_failed',
          message: '本次所有来源都没有成功抓取，未使用旧候选冒充新结果。请查看 coverage，稍后重试或告知用户当前来源不可用。',
          criteriaSummary,
          criteria: state.criteria,
          warnings,
          dataMode: 'fresh',
          fetchedAt: state.fetchedAt,
          fetchedAtText: shanghaiTime(state.fetchedAt),
          searchedAt: state.searchedAt,
          searchedAtText: shanghaiTime(state.searchedAt),
          coverage: state.coverage,
          coverageSummary: coverageSummary(state.coverage),
          results: [],
          inspectionQueue: [],
          presentationReady: true,
          commuteReport: null,
          notices: ['全部来源抓取失败，没有可展示候选。'],
          diagnostics: { fetchedCount: 0, matchedCount: 0, excludedCount: 0, shortlisted: 0, shortlistLimit: this.shortlistLimit },
          previouslyShownCount: 0,
        };
      }
    }

    const findings = state.findings;
    const makeCandidate = (listing, commuteInfo = null) => {
      const evaluated = evaluateCandidate(listing, state.criteria, findings, commuteInfo);
      return { ...evaluated, listing, cautions: unique(evaluated.cautions ?? []) };
    };

    let active = state.pool.map((listing) => makeCandidate(listing, null)).filter((candidate) => !candidate.excluded);
    let commuteReport = null;
    let commuteInfoMap = null;

    if (state.criteria.commute?.destination) {
      const commute = state.criteria.commute;
      commuteInfoMap = new Map();
      if (!active.length) {
        commuteReport = {
          configured: Boolean(this.amapKey), destination: commute.destination, destinationAddress: null, destinationPoint: null,
          mode: commute.mode ?? 'transit', maxMinutes: commute.maxMinutes ?? null,
          requested: 0, checked: 0, skippedForBudget: 0, error: null, failures: [],
        };
      } else if (!this.amapKey) {
        const message = '未配置高德 Web 服务 Key，无法核验通勤';
        commuteReport = {
          configured: false, destination: commute.destination, destinationAddress: null, destinationPoint: null,
          mode: commute.mode ?? 'transit', maxMinutes: commute.maxMinutes ?? null,
          requested: active.length, checked: 0, skippedForBudget: 0, error: message, failures: [],
        };
        active = active.map((candidate) => {
          const info = { message };
          commuteInfoMap.set(candidate.listing.id, info);
          return makeCandidate(candidate.listing, info);
        }).filter((candidate) => !candidate.excluded);
      } else {
        const preRanked = rankCandidates(active, state.criteria, findings, null);
        const limit = Math.max(0, this.commuteCandidateLimit);
        const toCheck = preRanked.slice(0, limit);
        try {
          const lookedUp = await this.lookupCommuteFn({
            candidates: toCheck, commute, key: this.amapKey, signal, maxCandidates: limit,
          });
          const byId = lookedUp?.byId ?? new Map();
          commuteReport = lookedUp?.report ?? {
            configured: true, destination: commute.destination, destinationAddress: null, destinationPoint: null,
            mode: commute.mode ?? 'transit', maxMinutes: commute.maxMinutes ?? null,
            requested: toCheck.length, checked: 0, skippedForBudget: 0, error: '高德通勤查询未返回报告', failures: [],
          };
          const checkedIds = new Set(toCheck.map((candidate) => candidate.listing.id));
          const fallbackMessage = `本轮只对无通勤条件下排名靠前的 ${toCheck.length} 套候选核验了高德通勤，其余候选未核验`;
          active = active.map((candidate) => {
            const id = candidate.listing.id;
            const info = byId.get(id) ?? { message: checkedIds.has(id) ? '高德未返回该房源的通勤结果' : fallbackMessage };
            commuteInfoMap.set(id, info);
            return makeCandidate(candidate.listing, info);
          }).filter((candidate) => !candidate.excluded);
        } catch (error) {
          const message = `高德通勤核验失败：${errorMessage(error)}`;
          commuteReport = {
            configured: true, destination: commute.destination, destinationAddress: null, destinationPoint: null,
            mode: commute.mode ?? 'transit', maxMinutes: commute.maxMinutes ?? null,
            requested: toCheck.length, checked: 0, skippedForBudget: 0, error: message, failures: [],
          };
          active = active.map((candidate) => {
            const info = { message };
            commuteInfoMap.set(candidate.listing.id, info);
            return makeCandidate(candidate.listing, info);
          }).filter((candidate) => !candidate.excluded);
        }
      }
    }

    const duplicates = findPossibleDuplicates(active.map((candidate) => candidate.listing));
    for (const candidate of active) candidate.duplicateWarning = duplicates.get(candidate.listing.id) ?? null;

    const ranked = rankCandidates(active, state.criteria, findings, commuteInfoMap);
    const totalMatched = ranked.length;
    const selectionSource = query.newBatch === true
      ? ranked.filter((candidate) => !state.seenIds.has(candidate.listing.id))
      : ranked;
    const selected = selectionSource.slice(0, this.shortlistLimit);

    const results = selected.map((candidate) => {
      const listing = candidate.listing;
      const pub = publicRank(candidate);
      const images = Array.isArray(listing.images) ? listing.images : [];
      delete pub.images;
      delete pub.preferredMatches;
      const previouslyShown = state.seenIds.has(listing.id);
      state.seenIds.add(listing.id);
      return {
        ...pub,
        listingId: pub.id,
        url: pub.sourceUrl,
        image: images[0] ?? null,
        imageCount: images.length,
        keyTags: buildKeyTags(candidate, state.criteria),
        previouslyShown,
        duplicateWarning: candidate.duplicateWarning ?? null,
        commuteTimes: publicCommuteInfo(candidate.commuteInfo),
        descriptionSnippet: clean(listing.description ?? '').replace(/\s+/g, ' ').slice(0, 200) || null,
        deposit: listing.deposit ?? null,
        publishedAt: listing.publishedAt ?? null,
      };
    });

    const searchedAt = nowIso(this.now);
    state.searchedAt = searchedAt;
    state.round += 1;
    const inspectionQueue = buildInspectionQueue(selected);
    const needsInspection = inspectionQueue.some((item) => item.canInspect);
    const dataMode = fetchedNow ? 'fresh' : 'cached';
    let status = 'ok';
    if (!results.length) status = totalMatched === 0 ? 'no_matches' : query.newBatch === true ? 'no_new' : 'no_matches';

    const notices = [];
    if (dataMode === 'cached') {
      notices.push(`本次没有重新抓取；基于本对话 ${shanghaiTime(state.fetchedAt) ?? state.fetchedAt} 抓取的同一批候选重新筛选。来源页面之后可能已变化。`);
    }
    if (state.coverage?.some((report) => !report.ok)) {
      notices.push('有来源本次抓取失败或部分失败；coverage 中列出的就是本次实际拿到的范围，未列出不等于不存在。');
    }
    if (commuteReport?.error) notices.push(`通勤核验未完整完成：${commuteReport.error}`);
    if (warnings.length) notices.push(...warnings);
    if (needsInspection) {
      notices.push('presentationReady=false：仍有必须条件需要看图核验。请先调用 rental_inspect_images，再用 rental_record_image_finding 记录证据，然后再次调用 rental_search 获取最终结果，不要把当前列表先当最终结果发给用户。');
    } else if (results.length) {
      notices.push('presentationReady=true：可以按卡片规范展示。每轮最多 8 条，关键标签用 keyTags；不要把同一批的备用候选也发出。');
    }

    let message;
    if (status === 'no_matches') message = '按当前条件，本轮来源候选中没有匹配房源。请查看 coverage 与 cautions，并最多只向用户提出一个最关键的澄清或放宽建议。';
    else if (status === 'no_new') message = '当前对话中符合条件且未推荐过的候选已用完。可以刷新来源（refresh=true）或建议用户放宽一个条件；不要拿 previouslyShown 的旧候选冒充新一批。';
    else if (needsInspection) message = '已得到待核验候选。presentationReady=false，请按 inspectionQueue 完成看图核验并重新搜索后再展示。';
    else message = `已返回 ${results.length} 套候选。请按每轮最多 8 条、只展示关键标签和来源链接的卡片规范回复。`;

    return {
      ok: true,
      status,
      message,
      criteriaSummary,
      criteria: state.criteria,
      warnings,
      dataMode,
      fetchedAt: state.fetchedAt,
      fetchedAtText: shanghaiTime(state.fetchedAt),
      searchedAt,
      searchedAtText: shanghaiTime(searchedAt),
      coverage: state.coverage ?? [],
      coverageSummary: coverageSummary(state.coverage),
      results,
      inspectionQueue,
      presentationReady: !needsInspection,
      commuteReport,
      notices,
      diagnostics: {
        fetchedCount: state.pool.length,
        matchedCount: totalMatched,
        excludedCount: state.pool.length - totalMatched,
        shortlisted: results.length,
        shortlistLimit: this.shortlistLimit,
      },
      previouslyShownCount: results.filter((item) => item.previouslyShown).length,
      round: state.round,
    };
  }

  async inspectImages(sessionId, input = {}, { signal, saveImage } = {}) {
    if (!sessionId) return { ok: false, error: '当前对话没有可用的会话标识。' };
    const state = this._state(sessionId);
    const listing = state.pool.find((item) => item.id === input.listingId);
    if (!listing) {
      return {
        ok: false,
        error: '当前候选池中没有这套房源。请先调用 rental_search 取得候选，再对结果里的 listingId 看房图。',
        requestedListingId: input.listingId ?? null,
      };
    }
    if (typeof saveImage !== 'function') return { ok: false, error: '当前运行环境没有提供图片附件保存能力。' };
    const images = Array.isArray(listing.images) ? listing.images.filter(Boolean) : [];
    if (!images.length) {
      return {
        ok: false, error: '该房源没有可下载的图片，无法通过看图核验；请在回复中如实标注为未确认。',
        listingId: listing.id, totalImages: 0, shownCount: 0, hasMore: false,
      };
    }
    let aspects = [];
    if (Array.isArray(input.aspects) && input.aspects.length) {
      aspects = unique(input.aspects.map(normalizeImageAspect).filter(Boolean));
    } else if (state.criteria.imageNeeds?.length) {
      aspects = [...state.criteria.imageNeeds];
    } else {
      aspects = ['living_room', 'private_bathroom'];
    }
    const limit = clamp(Number.isFinite(Number(input.limit)) ? Math.trunc(Number(input.limit)) : 6, 1, 6);
    const startIndex = clamp(Number.isFinite(Number(input.startIndex)) ? Math.trunc(Number(input.startIndex)) : 0, 0, images.length);
    const batch = images.slice(startIndex, startIndex + limit);
    if (!batch.length) {
      return {
        ok: false, error: '从 startIndex 开始没有更多图片了。', listingId: listing.id,
        totalImages: images.length, shownStartIndex: startIndex, shownCount: 0, hasMore: false, aspects,
      };
    }
    const saved = [];
    const failures = [];
    for (let offset = 0; offset < batch.length; offset += 1) {
      const index = startIndex + offset;
      const url = batch[offset];
      try {
        const image = await this.fetchImageFn(url, { signal, referer: listing.sourceUrl });
        const extension = image.mediaType === 'image/jpeg' ? 'jpg' : image.mediaType.split('/')[1];
        const safeId = String(listing.id).replace(/[^a-z0-9]+/gi, '-');
        const attachment = await saveImage({
          data: image.data,
          mediaType: image.mediaType,
          name: `rental-${safeId}-${index + 1}.${extension}`,
        });
        saved.push({
          index: index + 1,
          url,
          attachment,
          mediaType: image.mediaType,
          bytes: image.bytes,
          width: attachment?.width ?? null,
          height: attachment?.height ?? null,
        });
      } catch (error) {
        failures.push({ index: index + 1, url, error: errorMessage(error) });
      }
    }
    const nextStart = startIndex + batch.length;
    const hasMore = nextStart < images.length;
    return {
      ok: saved.length > 0,
      ...(saved.length ? {} : { error: failures[0]?.error ? `这些图片下载或保存失败：${failures[0].error}` : '没有成功取得图片。' }),
      listingId: listing.id,
      title: listing.title,
      sourceUrl: listing.sourceUrl,
      aspects,
      aspectLabels: aspects.map((aspect) => IMAGE_ASPECT_LABELS[aspect] ?? aspect),
      totalImages: images.length,
      shownStartIndex: startIndex,
      shownCount: saved.length,
      images: saved,
      failures,
      hasMore,
      nextStartIndex: hasMore ? nextStart : null,
      instruction: '只依据刚刚展示的照片判断，不要把标题文字当作看图结果。请随后调用 rental_record_image_finding 记录每个方面的 status、confidence 和照片证据（例如“图2：看到沙发和茶几，为独立客厅”）；照片里没看到不等于房源一定没有，除非证据足以高置信度确认缺席。',
    };
  }

  recordImageFinding(sessionId, input = {}) {
    if (!sessionId) return { ok: false, error: '当前对话没有可用的会话标识。' };
    const state = this._state(sessionId);
    const listing = state.pool.find((item) => item.id === input.listingId);
    if (!listing) {
      return {
        ok: false, error: '当前候选池中没有这套房源，无法记录看图结果。请先调用 rental_search。',
        requestedListingId: input.listingId ?? null,
      };
    }
    const rawFindings = Array.isArray(input.findings) ? input.findings : [];
    if (!rawFindings.length) return { ok: false, error: 'findings 不能为空；请提供至少一条 {aspect,status,confidence,evidence}。', listingId: listing.id };
    const recorded = [];
    const rejected = [];
    const validStatuses = new Set(['visible', 'not_visible', 'suspected', 'unknown']);
    const validConfidences = new Set(['high', 'medium', 'low']);
    for (const raw of rawFindings) {
      const aspect = normalizeImageAspect(raw?.aspect);
      const status = validStatuses.has(raw?.status) ? raw.status : null;
      const confidence = validConfidences.has(raw?.confidence) ? raw.confidence : 'low';
      const evidence = clean(raw?.evidence ?? '').replace(/\s+/g, ' ').trim().slice(0, 400);
      if (!aspect || !status || !evidence) {
        rejected.push({ input: raw ?? null, error: 'aspect/status 无效，或 evidence 为空。' });
        continue;
      }
      const record = { aspect, status, confidence, evidence, recordedAt: nowIso(this.now) };
      state.findings[listing.id] ??= {};
      state.findings[listing.id][aspect] = record;
      recorded.push({
        ...record,
        aspectLabel: IMAGE_ASPECT_LABELS[aspect] ?? aspect,
        effect: status === 'visible'
          ? '该项看图满足；若在 criteria.imageNeeds 中，不会再因该项被排除。'
          : status === 'not_visible' && confidence === 'high'
            ? '按当前规则，下次 rental_search 会把该房源视为不满足此看图硬条件而排除。'
            : '该项仍为不确定，下次搜索会给出待核实提示，不会硬排除。',
      });
    }
    const pendingAspects = (state.criteria.imageNeeds ?? []).filter((aspect) => {
      const record = state.findings[listing.id]?.[aspect];
      return !record || !['visible', 'not_visible'].includes(record.status) || (record.status === 'not_visible' && record.confidence !== 'high');
    });
    const unexpectedAspects = recorded.filter((item) => !(state.criteria.imageNeeds ?? []).includes(item.aspect));
    return {
      ok: recorded.length > 0,
      listingId: listing.id,
      recorded,
      rejected,
      pendingAspects,
      ...(recorded.length ? {} : { error: '没有任何 finding 被记录，请检查 aspect/status/evidence。' }),
      nextStep: recorded.length
        ? '请调用 rental_search（criteria 可传 {} 沿用当前条件并重新筛选/排序）；不要只改口述结论而不重新搜索。'
        : '修正 findings 后重试。',
      notice: unexpectedAspects.length
        ? `已记录 ${unexpectedAspects.map((item) => item.aspectLabel).join('、')} 的看图结果，但当前 criteria.imageNeeds 不包含这些项。若它们是用户刚提出的硬条件，请在下一次 rental_search 的 criteria.imageNeeds 中加入。`
        : null,
    };
  }
}
