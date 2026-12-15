import { commuteAnchorOf } from './amap.js';
import { clean, sleep, unique } from './util.js';

/**
 * Keyless, coarse commute estimates.
 *
 * These numbers come from public OpenStreetMap-based services:
 * - Photon (komoot) for turning an address / community name into a point;
 * - FOSSGIS OSRM for a free-flow driving matrix.
 *
 * Public transit is only a deliberately wide distance-based band. There is no
 * timetable, live traffic, walking access, or transfer data behind it. Every
 * number produced here is labelled as an estimate and is never used as a hard
 * maxMinutes filter.
 */

export const FREE_ESTIMATE_ATTRIBUTION = '© OpenStreetMap 贡献者；地理编码：Photon（komoot）；路网矩阵：FOSSGIS OSRM；公共交通为按道路里程推算的估算。';
export const FREE_ESTIMATE_NOTE = '免费粗估：基于公开道路与地图数据，非实际路线，不含实时拥堵、班次、步行接驳和换乘。';

const PHOTON_ENDPOINT = 'https://photon.komoot.io/api/';
const OSRM_TABLE_ENDPOINT = 'https://routing.openstreetmap.de/routed-car/table/v1/driving';
const OSM_USER_AGENT = 'dsh-rental-advisor/1.3.0 (+https://github.com/suger93c-sudo/dsh-rental-advisor)';
const BEIJING_BIAS = { lat: 39.905, lng: 116.407 };
const GEOCODE_GAP_MS = 1100;
const ROUTING_GAP_MS = 1100;
const GEOCODE_CACHE_LIMIT = 250;

const geocodeCache = new Map();

class RateGate {
  constructor(minIntervalMs) {
    this.minIntervalMs = minIntervalMs;
    this.last = 0;
    this.tail = Promise.resolve();
  }

  run(task, signal) {
    const execute = async () => {
      const wait = this.last + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      if (signal?.aborted) throw new Error('公开地图请求已取消');
      this.last = Date.now();
      return task();
    };
    const result = this.tail.then(execute, execute);
    this.tail = result.catch(() => {});
    return result;
  }
}

const geocodeGate = new RateGate(GEOCODE_GAP_MS);
const routingGate = new RateGate(ROUTING_GAP_MS);

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function inBeijing(point) {
  return point
    && isFiniteNumber(point.lng) && isFiniteNumber(point.lat)
    && point.lng >= 115.3 && point.lng <= 117.6
    && point.lat >= 39.3 && point.lat <= 41.2;
}

function pointText(point) {
  return `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`;
}

/** Great-circle distance in metres between two WGS84 points. */
export function haversineMeters(a, b) {
  if (!inBeijing(a) || !inBeijing(b)) return null;
  const toRadians = (degrees) => degrees * Math.PI / 180;
  const earthRadiusMeters = 6371008.8;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);
  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * earthRadiusMeters * Math.asin(Math.min(1, Math.sqrt(h)));
}

function withPath(anchor, name) {
  return anchor === 'home' ? `home${name[0].toUpperCase()}${name.slice(1)}` : name;
}

function anchorHasRoute(info, anchor) {
  return anchor === 'home'
    ? isFiniteNumber(info?.homeTransitMinutes) || isFiniteNumber(info?.homeDrivingMinutes)
    : isFiniteNumber(info?.transitMinutes) || isFiniteNumber(info?.drivingMinutes);
}

function pointFromListing(listing) {
  const rawLng = listing?.longitude;
  const rawLat = listing?.latitude;
  if (rawLng == null || rawLat == null || String(rawLng).trim() === '' || String(rawLat).trim() === '') return null;
  const point = { lng: Number(rawLng), lat: Number(rawLat) };
  return inBeijing(point) ? point : null;
}

function placeFromFeature(feature) {
  const geometry = feature?.geometry;
  const props = feature?.properties ?? {};
  const coordinates = Array.isArray(geometry?.coordinates) ? geometry.coordinates : [];
  const lng = Number(coordinates[0]);
  const lat = Number(coordinates[1]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (!inBeijing({ lng, lat })) return null;
  const countryCode = String(props.countrycode ?? '').toUpperCase();
  if (countryCode && countryCode !== 'CN') return null;
  const placeText = [props.city, props.state, props.county].filter(Boolean).join(' ');
  if (placeText && !/北京/.test(placeText)) return null;
  const name = clean(props.name) || null;
  const address = unique(
    [name, clean(props.street), clean(props.locality), clean(props.district), clean(props.city)].filter(Boolean),
  ).join('，') || null;
  return { lng, lat, name, address, osmValue: clean(props.osm_value) || null };
}

async function fetchJson(url, { fetchFn, signal, timeoutMs, retries = 0 }) {
  for (let attempt = 0; ; attempt += 1) {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      const response = await fetchFn(url, {
        signal: combined,
        headers: {
          'user-agent': OSM_USER_AGENT,
          accept: 'application/json',
          'accept-language': 'zh-CN,zh;q=0.9',
        },
      });
      if (!response.ok) throw new Error(`公开地图服务返回 HTTP ${response.status}`);
      try {
        return await response.json();
      } catch {
        throw new Error('公开地图服务返回了无法解析的内容');
      }
    } catch (error) {
      if (signal?.aborted) throw new Error('公开地图请求已取消');
      const original = error instanceof Error ? error.message : String(error);
      let normalized;
      if (/^公开地图服务返回/.test(original)) normalized = new Error(original);
      else if (timeout.aborted) normalized = new Error('公开地图请求超时');
      else normalized = new Error(`公开地图请求失败：${original}`);
      const retryable = /HTTP (?:429|5\d\d)|超时|公开地图请求失败/.test(normalized.message);
      if (!retryable || attempt >= retries) throw normalized;
      // Public demo instances can briefly rate-limit. Back off inside this
      // rate-gated task, then retry the same request a bounded number of times.
      await sleep(700 * (attempt + 1));
    }
  }
}

async function photonLookup(query, { fetchFn, signal, timeoutMs, respectRateLimits }) {
  const text = clean(query).replace(/\s+/g, ' ');
  if (!text) return null;
  const cacheKey = text.toLowerCase();
  if (geocodeCache.has(cacheKey)) return geocodeCache.get(cacheKey);
  const url = new URL(PHOTON_ENDPOINT);
  url.searchParams.set('q', text);
  url.searchParams.set('limit', '3');
  url.searchParams.set('lat', String(BEIJING_BIAS.lat));
  url.searchParams.set('lon', String(BEIJING_BIAS.lng));
  const request = () => fetchJson(url, { fetchFn, signal, timeoutMs, retries: 2 });
  const data = await (respectRateLimits ? geocodeGate.run(request, signal) : request());
  let place = null;
  for (const feature of Array.isArray(data?.features) ? data.features : []) {
    const candidate = placeFromFeature(feature);
    if (candidate) {
      place = candidate;
      break;
    }
  }
  if (!place) return null;
  geocodeCache.set(cacheKey, place);
  if (geocodeCache.size > GEOCODE_CACHE_LIMIT) {
    const oldest = geocodeCache.keys().next().value;
    if (oldest !== undefined) geocodeCache.delete(oldest);
  }
  return place;
}

function candidateSearchTerms(listing) {
  const result = [];
  const add = (text, precision) => {
    const value = clean(text).replace(/\s+/g, ' ');
    if (value && !result.some((item) => item.text === value)) result.push({ text: value, precision });
  };
  const community = clean(listing?.community);
  if (community) {
    add(community, 'community');
    const shortened = community.replace(/\s*[-—–]\s*.*$/, '').trim();
    if (shortened && shortened !== community) add(shortened, 'community');
  }
  add(listing?.businessArea, 'business_area');
  return result;
}

function estimateTransitBand(distanceMeters) {
  if (!isFiniteNumber(distanceMeters) || distanceMeters <= 0) return null;
  const km = distanceMeters / 1000;
  // Deliberately wide band: slower than a car, with a fixed access/wait allowance.
  const min = Math.max(12, Math.round(8 + (km / 24) * 60));
  const max = Math.max(min + 6, Math.round(20 + (km / 13) * 60));
  return { min, max, minutes: Math.round((min + max) / 2) };
}

function assignEstimate(info, anchor, seconds, distanceMeters) {
  const driveMinutes = Math.max(1, Math.round(seconds / 60));
  info[withPath(anchor, 'drivingMinutes')] = driveMinutes;
  if (isFiniteNumber(distanceMeters)) info[withPath(anchor, 'drivingDistanceMeters')] = Math.round(distanceMeters);
  const band = estimateTransitBand(distanceMeters);
  if (band) {
    info[withPath(anchor, 'transitMinutes')] = band.minutes;
    info[withPath(anchor, 'transitMinutesMin')] = band.min;
    info[withPath(anchor, 'transitMinutesMax')] = band.max;
  }
}

function newEstimateReport(commute, candidates, maxCandidates) {
  const anchor = commuteAnchorOf(commute);
  return {
    configured: false,
    engine: 'osm-estimate',
    estimated: true,
    attribution: FREE_ESTIMATE_ATTRIBUTION,
    anchor,
    origin: commute?.origin ?? null,
    originAddress: null,
    originPoint: null,
    originError: null,
    destination: commute?.destination ?? null,
    destinationAddress: null,
    destinationPoint: null,
    destinationError: null,
    mode: commute?.mode ?? 'transit',
    maxMinutes: commute?.maxMinutes ?? null,
    requested: candidates.length,
    checked: 0,
    skippedForBudget: Math.max(0, candidates.length - Math.max(0, maxCandidates)),
    error: null,
    warnings: [FREE_ESTIMATE_NOTE],
    failures: [],
    precisionCounts: { listing: 0, community: 0, business_area: 0 },
    distanceAvailable: 0,
    routeEstimationError: null,
    distanceFallback: false,
  };
}

/**
 * Estimate transit and driving times for a bounded list of candidates.
 * @param {object} options
 * @param {Array<{listing: object}>} options.candidates
 * @param {{origin?: string, destination?: string, anchor?: 'work'|'home', mode?: 'transit'|'driving'|'both', maxMinutes?: number|null}} options.commute
 * @returns {Promise<{byId: Map<string, object>, report: object}>}
 */
export async function estimateCommute({
  candidates = [],
  commute = {},
  signal,
  maxCandidates = 24,
  timeoutMs = 10000,
  fetchFn = globalThis.fetch,
  respectRateLimits = true,
} = {}) {
  const remaining = candidates.slice(0, Math.max(0, maxCandidates));
  const report = newEstimateReport(commute, candidates, maxCandidates);
  const byId = new Map();
  const anchor = commuteAnchorOf(commute);
  const failAll = (message) => {
    for (const candidate of remaining) {
      byId.set(candidate.listing.id, {
        estimated: true,
        estimateProvider: 'OpenStreetMap',
        message,
      });
    }
    report.error = message;
    return { byId, report };
  };
  if (!remaining.length) return { byId, report };
  if (typeof fetchFn !== 'function') return failAll('当前运行环境没有可用的网络请求能力，无法估算通勤');

  const lookupAddress = async (address, label) => {
    if (!clean(address)) return null;
    try {
      const place = await photonLookup(address, { fetchFn, signal, timeoutMs, respectRateLimits });
      if (!place) return { error: `${label}地址定位失败：公开地图没有找到“${clean(address)}”` };
      return { place };
    } catch (error) {
      return { error: `${label}地址定位失败：${error?.message ?? String(error)}` };
    }
  };

  const originLookup = commute.origin
    ? await lookupAddress(commute.origin, '现住址')
    : null;
  const destinationLookup = commute.destination
    ? await lookupAddress(commute.destination, '公司')
    : null;

  if (originLookup?.place) {
    report.originAddress = originLookup.place.address;
    report.originPoint = pointText(originLookup.place);
  } else if (originLookup?.error) {
    report.originError = originLookup.error;
  }
  if (destinationLookup?.place) {
    report.destinationAddress = destinationLookup.place.address;
    report.destinationPoint = pointText(destinationLookup.place);
  } else if (destinationLookup?.error) {
    report.destinationError = destinationLookup.error;
  }
  if (commute.origin && !originLookup?.place) report.warnings.push(report.originError ?? '公开地图未能定位现住址');
  if (commute.destination && !destinationLookup?.place) report.warnings.push(report.destinationError ?? '公开地图未能定位公司地址');

  const anchorLookup = anchor === 'home' ? originLookup : destinationLookup;
  if (!anchorLookup?.place) {
    return failAll(anchor === 'home'
      ? (report.originError ?? '公开地图未能定位现住址，无法估算通勤')
      : (report.destinationError ?? '公开地图未能定位公司地址，无法估算通勤'));
  }

  const targets = [];
  if (originLookup?.place) targets.push({ anchor: 'home', place: originLookup.place, label: '到现住址' });
  if (destinationLookup?.place) targets.push({ anchor: 'work', place: destinationLookup.place, label: '到公司' });

  const located = [];
  for (const candidate of remaining) {
    const listing = candidate.listing;
    const direct = pointFromListing(listing);
    if (direct) {
      report.precisionCounts.listing += 1;
      located.push({ candidate, point: direct, precision: 'listing' });
      continue;
    }
    let place = null;
    let geocoderError = null;
    for (const term of candidateSearchTerms(listing)) {
      try {
        const hit = await photonLookup(term.text, { fetchFn, signal, timeoutMs, respectRateLimits });
        if (hit) {
          place = hit;
          const precision = term.precision;
          report.precisionCounts[precision] += 1;
          located.push({ candidate, point: place, precision, placeName: place.name ?? null });
          break;
        }
      } catch (error) {
        geocoderError = error?.message ?? String(error);
        break;
      }
    }
    if (!place) {
      const message = `通勤/直线距离未估算：未能定位该房源${geocoderError ? `（${geocoderError}）` : '（小区/商圈信息不足或公开地图没有匹配）'}`;
      report.failures.push({ id: listing.id, message });
      byId.set(listing.id, { estimated: true, estimateProvider: 'OpenStreetMap', message });
    }
  }

  if (!located.length) {
    report.routeEstimationError = report.failures[0]?.message ?? '没有可用于估算通勤的房源位置';
    report.warnings.push('未能定位任何候选房源；通勤/直线距离标记为未估算，本轮仍按其他条件排序。');
    return { byId, report };
  }

  // Straight-line distance is available whenever the target was located, even
  // if the public routing service is down. It is a ranking fallback, never a
  // commuting-time claim; the real route estimate below can only refine it.
  for (const item of located) {
    const info = {
      estimated: true,
      estimateProvider: 'OpenStreetMap',
      locationPrecision: item.precision,
      locationName: item.placeName ?? null,
    };
    for (const target of targets) {
      const meters = haversineMeters(item.point, target.place);
      if (Number.isFinite(meters)) {
        info[withPath(target.anchor, 'straightLineDistanceMeters')] = Math.round(meters);
      }
    }
    byId.set(item.candidate.listing.id, info);
  }
  const countAnchorDistances = () => located.filter((item) => {
    const info = byId.get(item.candidate.listing.id);
    const meters = withPath(anchor, 'straightLineDistanceMeters');
    return Number.isFinite(info?.[meters]);
  }).length;
  const makeDistanceFallback = (reason) => {
    report.distanceAvailable = countAnchorDistances();
    report.routeEstimationError = reason;
    report.distanceFallback = report.distanceAvailable > 0;
    if (report.distanceFallback) {
      report.warnings.push(`${reason}；已改用直线距离辅助排序（不是通勤时间）。`);
    }
    for (const item of located) {
      const info = byId.get(item.candidate.listing.id);
      if (anchorHasRoute(info, anchor)) continue;
      info.message = `道路路线估算未完成：${reason}。已使用直线距离辅助排序，直线距离不是通勤时间`;
      report.failures.push({ id: item.candidate.listing.id, message: info.message });
    }
  };

  const allPoints = [
    ...located.map((item) => item.point),
    ...targets.map((target) => target.place),
  ];
  const sourceIndices = located.map((_, index) => index).join(';');
  const destinationIndices = targets.map((_, index) => located.length + index).join(';');
  const tableUrl = `${OSRM_TABLE_ENDPOINT}/${allPoints.map(pointText).join(';')}`
    + `?sources=${sourceIndices}&destinations=${destinationIndices}&annotations=duration,distance`;

  let table;
  try {
    const request = () => fetchJson(tableUrl, { fetchFn, signal, timeoutMs: Math.max(timeoutMs, 15000) });
    table = await (respectRateLimits ? routingGate.run(request, signal) : request());
    if (table?.code !== 'Ok') {
      throw new Error(`路网服务返回 code=${table?.code ?? 'unknown'}${table?.message ? `（${table.message}）` : ''}`);
    }
  } catch (error) {
    makeDistanceFallback(`路网服务不可用：${error?.message ?? String(error)}`);
    return { byId, report };
  }

  const durations = Array.isArray(table.durations) ? table.durations : [];
  const distances = Array.isArray(table.distances) ? table.distances : [];
  for (let i = 0; i < located.length; i += 1) {
    const { candidate, point, precision, placeName } = located[i];
    const listingId = candidate.listing.id;
    const info = byId.get(listingId);
    const notes = [];
    let assigned = 0;
    for (let j = 0; j < targets.length; j += 1) {
      const seconds = Number(durations[i]?.[j]);
      const distance = Number(distances[i]?.[j]);
      if (!Number.isFinite(seconds) || seconds < 0) {
        notes.push(`${targets[j].label}未找到可用道路路线`);
        continue;
      }
      assignEstimate(info, targets[j].anchor, seconds, Number.isFinite(distance) && distance > 0 ? distance : null);
      assigned += 1;
    }
    if (!assigned) {
      info.message = notes.join('；') || '路网服务没有返回该房源的路线';
      const hasDistance = Number.isFinite(info[withPath(anchor, 'straightLineDistanceMeters')]);
      if (hasDistance) info.message += '。已使用直线距离辅助排序，直线距离不是通勤时间';
      report.failures.push({ id: listingId, message: info.message });
    } else if (notes.length) {
      info.message = notes.join('；');
    }
    byId.set(listingId, info);
    if (anchorHasRoute(info, anchor)) report.checked += 1;
  }
  report.distanceAvailable = countAnchorDistances();
  if (report.checked === 0) {
    const reason = '没有成功估算任何候选的道路通勤时间';
    report.routeEstimationError = reason;
    report.distanceFallback = report.distanceAvailable > 0;
    if (report.distanceFallback) {
      report.warnings.push(`${reason}，已改用直线距离辅助排序（不是通勤时间）。`);
    } else {
      report.error = report.error ?? '没有可用于估算通勤的房源位置或距离';
    }
  }
  return { byId, report };
}

/** Test helper: clears the in-memory geocoder cache. */
export function clearPublicGeocodeCache() {
  geocodeCache.clear();
}
