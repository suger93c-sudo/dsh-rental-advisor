import { PRIMARY_TYPES, IMAGE_ASPECTS, normalizePrimaryType } from './criteria.js';
import { errorMessage } from './util.js';

function renderJson(_args, value) {
  let text;
  try {
    text = JSON.stringify(value ?? null, null, 2);
  } catch {
    text = String(value);
  }
  return [{ type: 'text', text }];
}

function renderSearchResults(_args, value) {
  const results = Array.isArray(value?.results) ? value.results : [];
  const compact = value && typeof value === 'object'
    ? {
      ...value,
      results: results.map(({ imageAttachment, ...rest }) => ({
        ...rest,
        imageAttachmentId: imageAttachment?.attachmentId ?? null,
        imageWidth: imageAttachment?.width ?? null,
        imageHeight: imageAttachment?.height ?? null,
      })),
    }
    : value;
  const blocks = [{ type: 'text', text: JSON.stringify(compact ?? null, null, 2) }];
  if (value?.presentationReady !== false) {
    results.forEach((result, index) => {
      if (!result?.imageAttachment) return;
      blocks.push({ type: 'text', text: `房源图 ${index + 1}（listingId=${result.listingId}）：${result.title ?? ''}` });
      blocks.push({ type: 'image', attachment: result.imageAttachment });
    });
  }
  return blocks;
}

function renderInspectImages(_args, value) {
  const images = Array.isArray(value?.images) ? value.images : [];
  const compact = value && typeof value === 'object'
    ? {
      ...value,
      images: images.map(({ attachment, ...rest }) => ({
        ...rest,
        attachmentId: attachment?.attachmentId ?? null,
        width: attachment?.width ?? rest.width ?? null,
        height: attachment?.height ?? rest.height ?? null,
      })),
    }
    : value;
  const blocks = [{ type: 'text', text: JSON.stringify(compact ?? null, null, 2) }];
  for (const image of images) {
    if (!image?.attachment) continue;
    blocks.push({ type: 'text', text: `图 ${image.index}（listingId=${value.listingId}）` });
    blocks.push({ type: 'image', attachment: image.attachment });
  }
  return blocks;
}

function sessionIdFromExec(exec) {
  return exec?.agent?.session?.id ?? exec?.agent?.sessionId ?? exec?.session?.id ?? null;
}

function losslessJson(value) {
  return JSON.parse(JSON.stringify(value === undefined ? null : value));
}

export function hostImagePathFor(ctx, ref) {
  try {
    if (typeof ctx.attachments?.imageHostPath !== 'function') return null;
    return ctx.attachments.imageHostPath(ref) ?? null;
  } catch {
    return null;
  }
}

const OUTPUT_OBJECT = { type: 'object' };

const CRITERIA_PROPERTIES = {
  budgetMin: { type: ['number', 'null'], minimum: 0, description: '月租预算下限（元/月）；null 表示清除。' },
  budgetMax: { type: ['number', 'null'], minimum: 0, description: '月租预算上限（元/月）；null 表示清除。' },
  rentType: { type: ['string', 'null'], enum: ['整租', '合租', null], description: '整租或合租；null 清除。' },
  districts: { type: 'array', items: { type: 'string' }, description: '北京行政区，例如 ["朝阳区","海淀区"]；[] 表示不限。' },
  businessAreas: { type: 'array', items: { type: 'string' }, description: '较宽的商圈、板块或位置关键词，例如 ["望京","国贸"]。只用于商圈级筛选，不能代替用户明确的小区名；[] 表示不限。' },
  communities: { type: 'array', items: { type: 'string' }, description: '用户明确指定要租在其中的住宅小区/公寓/楼宇名称，例如 ["望京花园西区","千鹤家园"]。必须保留用户说的小区名并作为硬条件，不要写进 businessAreas、mustHave 或 preferred；也不要擅自换成附近商圈或其他小区。[] 表示清除。' },
  bedroomsMin: { type: ['number', 'null'], minimum: 0, description: '卧室数下限；null 清除。' },
  bedroomsMax: { type: ['number', 'null'], minimum: 0, description: '卧室数上限；null 清除。' },
  bathroomsMin: { type: ['number', 'null'], minimum: 0, description: '卫生间数下限；null 清除。' },
  bathroomsMax: { type: ['number', 'null'], minimum: 0, description: '卫生间数上限；null 清除。' },
  areaMin: { type: ['number', 'null'], minimum: 0, description: '面积下限（㎡）；null 清除。' },
  areaMax: { type: ['number', 'null'], minimum: 0, description: '面积上限（㎡）；null 清除。' },
  mustHave: { type: 'array', items: { type: 'string' }, description: '硬性必须项，例如 ["近地铁","有电梯","有客厅","独立卫浴"]；[] 清除。' },
  mustNotHave: { type: 'array', items: { type: 'string' }, description: '明确不要的条件关键词，例如 ["合租","顶楼"]；[] 清除。' },
  preferred: { type: 'array', items: { type: 'string' }, description: '加分但非硬的偏好，例如 ["朝南","有阳台"]；[] 清除。' },
  primaryType: {
    type: ['string', 'null'],
    enum: [...PRIMARY_TYPES, null],
    description: '用户选定的主要排序偏好：commute=通勤优先，value=性价比/空间优先，quality=居住品质优先，shared=合租单间，shortTerm=短租过渡。未指定时可省略；null 让工具推断。',
  },
  secondaryType: {
    type: ['string', 'null'],
    enum: [...PRIMARY_TYPES, null],
    description: '可选的次要排序偏好，取值同 primaryType，但不能与主要偏好相同；null 清除。',
  },
  commute: {
    type: ['object', 'null'],
    additionalProperties: false,
    description: '通勤/位置条件；null 清除整个条件。origin=现住址或当前位置，destination=公司/学校地址；两个地址都提供时两边都会尽量计算。anchor 决定优先按哪一端排序及 maxMinutes 上限针对哪一端。没有高德 Key 时自动使用免费公开地图粗估并标注“估算”；只要目标地址定位成功就同时计算直线距离，通勤时间不可得或路网服务失败时仍按直线距离参与排序。有目标地址时，距离/通勤是排序的主要因素，也影响其他主偏好的排序。',
    properties: {
      origin: { type: ['string', 'null'], description: '用户的现住址或当前位置（从对话文字中取得），例如“朝阳区望京某小区”。' },
      destination: { type: ['string', 'null'], description: '公司或学校地址，例如“海淀区中关村大街某号”。' },
      anchor: {
        type: ['string', 'null'],
        enum: ['work', 'home', null],
        description: 'work=围绕公司的通勤距离找；home=在当前房子/现住址附近找。两个地址都提供时都会计算，但排序及 maxMinutes 主要针对 anchor 这一端。缺省：只有 origin 时按 home，否则按 work。',
      },
      mode: { type: 'string', enum: ['transit', 'driving', 'both'], description: 'transit=公共交通，driving=驾车，both=两者都要看。' },
      maxMinutes: { type: ['number', 'null'], minimum: 1, description: '所选 anchor 一端的单程时间上限（分钟）；只有高德对应路线核验成功时才用于硬过滤。免费粗估和直线距离只用于排序，不用来硬过滤。null 表示不设时限，只提供通勤/距离信息。' },
    },
  },
  imageNeeds: {
    type: 'array',
    items: { type: 'string', enum: IMAGE_ASPECTS },
    description: '必须通过真实房源照片核验的硬条件：living_room=客厅，private_bathroom=独立卫浴。mustHave 中写了客厅/独立卫浴会自动加入；[] 清除。',
  },
};

const CRITERIA_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  description: '找房条件。可只传新增或修改的字段，省略的字段保留当前对话值；显式 null 或 [] 表示清除该项。不要编造用户未说过的硬条件。',
  properties: CRITERIA_PROPERTIES,
};

const SEARCH_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    criteria: CRITERIA_SCHEMA,
    refresh: {
      type: 'boolean',
      description: '默认 false：复用本对话已抓取的候选池，仅重新筛选/排序并如实标注原抓取时间。true：重新访问三个来源抓取最新列表（只在首次或用户明确要求重新抓取/刷新时传）。',
    },
    newBatch: {
      type: 'boolean',
      description: '默认 false。用户说“换一批/还有别的/再推荐一些”时传 true，只返回本对话此前没推荐过的房源；若已用完会返回 status=no_new。',
    },
    pagesPerSource: {
      type: 'integer', minimum: 1, maximum: 5,
      description: '刷新时每个来源抓取的列表页数，默认沿用首次值 2。页数越多候选越多但更慢。',
    },
  },
};

const INSPECT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    listingId: { type: 'string', description: '必须是 rental_search 返回结果或当前候选池里的 listingId。' },
    aspects: {
      type: 'array', items: { type: 'string', enum: IMAGE_ASPECTS },
      description: '本轮要依据照片判断的方面；通常省略（沿用 criteria.imageNeeds；若没有则两者都看）。',
    },
    startIndex: { type: 'integer', minimum: 0, description: '从第几张图开始（0 基）；默认 0。更多图片用上次返回的 nextStartIndex。' },
    limit: { type: 'integer', minimum: 1, maximum: 6, description: '本次最多带入的图片数，默认 6。' },
  },
  required: ['listingId'],
};

const RECORD_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    listingId: { type: 'string', description: '看的是哪套候选的图片。' },
    findings: {
      type: 'array', minItems: 1,
      description: '每项必须是基于照片证据的判断；没有数据就如实标 unknown/suspected，不要猜。',
      items: {
        type: 'object', additionalProperties: false,
        properties: {
          aspect: { type: 'string', enum: IMAGE_ASPECTS },
          status: {
            type: 'string', enum: ['visible', 'not_visible', 'suspected', 'unknown'],
            description: 'visible=照片里确认看到了；not_visible=查看的照片里明确没看到；suspected=疑似但未确认；unknown=无法判断。',
          },
          confidence: {
            type: 'string', enum: ['high', 'medium', 'low'],
            description: '只有照片覆盖主要空间或有直接反证时，才可用 not_visible+high；仅“没拍到”请用 suspected/unknown+low。',
          },
          evidence: { type: 'string', minLength: 1, maxLength: 400, description: '具体照片证据，指明图几及所见，如“图2：沙发、茶几和独立客厅”或“图1-6仅有卧室/厨房/卫生间，无客厅”。' },
        },
        required: ['aspect', 'status', 'confidence', 'evidence'],
      },
    },
  },
  required: ['listingId', 'findings'],
};

const RESET_SCHEMA = { type: 'object', additionalProperties: false, properties: {} };

export const RENTAL_TOOL_NAMES = ['rental_search', 'rental_inspect_images', 'rental_record_image_finding', 'rental_reset'];

export function registerTools(ctx, service) {
  const ids = [];
  const safeExecute = (fn) => async (args, exec) => {
    try {
      const sessionId = sessionIdFromExec(exec);
      if (!sessionId) return { ok: false, status: 'error', error: '当前工具调用缺少会话标识，无法关联找房状态。' };
      // DSH rejects tool results containing undefined properties, NaN, Infinity, -0, or other
      // values that a JSON round trip would change. Our optional listing fields use undefined/null
      // internally, so publish a plain, lossless JSON copy at the tool boundary.
      return losslessJson(await fn(sessionId, args ?? {}, exec));
    } catch (error) {
      return losslessJson({ ok: false, status: 'error', error: errorMessage(error) });
    }
  };

  const register = (definition) => {
    const result = ctx.tools.register(definition);
    ids.push(definition.name);
    return result;
  };

  register({
    name: 'rental_search',
    description: '北京租房找房主工具：按用户条件筛选、内部排序并返回最多 8 套候选（含 keyTags、来源链接、覆盖与通勤/直线距离说明）。只在需要找房或用户修改条件/要换一批时调用。初次找房必须先向用户发这一段开场白：你想围绕公司的通勤距离选房子，还是在当前房子附近找？有没有什么具体要求，比如合租、预算、硬件设施等？如果方便，也发我一下你的现住址（或当前位置）和公司地址，我来算通勤时间。然后等用户回答，不要在此之前抓取或推荐；之后每次只追问最关键的一个缺失项。用户说当前位置时传 criteria.commute.origin，说公司时传 criteria.commute.destination。criteria 支持增量合并：anchor=work 或 home。**用户明确指定小区时，必须把原小区名传入 criteria.communities（不是商圈，也不是模糊偏好）；它是精确位置硬条件，只保留小区名匹配的房源。若 status=no_matches，要说明本次抓取的候选里没找到该小区，不能拿同区、附近、通勤沿线的其他小区充数，也不能擅自放宽到其他小区。** 用户反馈后要来回重搜并说明调整。若 status 为 address_unresolved/address_missing/commute_unavailable，说明目标地址未定位或连直线距离都无法取得：本轮不返回任何房源，只请用户更换/补充更具体地址或如实说明，绝不展示其他房源。若 presentationReady=false，先按 inspectionQueue 用 rental_inspect_images 看图并用 rental_record_image_finding 记录，再重新调用本工具，最后才向用户展示。呈现结果时卡片首图用该条的 previewMarkdown（DSH 内嵌预览），没有 previewMarkdown 才用 image 并如实说明；用 keyTags、commuteText，不展示内部 score/指数，不要绕过登录/验证码或声称已核验所有平台。若 commuteReport.estimated 为 true，必须称其为免费公开地图粗估、非实际路线，不得说成高德/实际核验，也不得用估算值声称满足 maxMinutes 硬条件；若路线估算未完成且使用直线距离，必须说明“直线距离仅用于排序，不是通勤时间”，不得把直线距离说成行程时间。有目标地址时直线距离/通勤主要影响排序（value 等其他偏好也不能压过它）。',
    parameters: SEARCH_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderSearchResults },
    execute: safeExecute((sessionId, args, exec) => service.search(sessionId, args, {
      signal: exec?.signal,
      saveImage: ctx.attachments ? (input) => ctx.attachments.saveImage(input) : undefined,
      imageHostPath: (ref) => hostImagePathFor(ctx, ref),
    })),
  });

  register({
    name: 'rental_inspect_images',
    description: '把当前候选池中某套房源的真实照片带入当前对话供看图。只在 rental_search 结果列出 inspectionQueue 且 canInspect=true，或用户明确要求查看某套图时调用；它不是删改条件的工具。返回图片块和 nextStartIndex。看完后必须调用 rental_record_image_finding 记录照片证据，再调用 rental_search 重筛；不要仅凭标题/标签下结论，更不要把“没拍到”当作“没有”。',
    parameters: INSPECT_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderInspectImages },
    execute: safeExecute((sessionId, args, exec) => service.inspectImages(sessionId, args, {
      signal: exec?.signal,
      saveImage: ctx.attachments ? (input) => ctx.attachments.saveImage(input) : undefined,
      imageHostPath: (ref) => hostImagePathFor(ctx, ref),
    })),
  });

  register({
    name: 'rental_record_image_finding',
    description: '记录对某套房源照片的具体观察，供下一次 rental_search 用于筛选/降级不确定项。只记录照片里真实看到的证据：visible=确认有；not_visible+high 才能触发硬排除且必须有充分证据；只是没拍到用 suspected/unknown+low；unknown/suspected 仍保留并提示待核实。记录后要在回复中告诉用户看图结论与不确定项，并重新调用 rental_search。',
    parameters: RECORD_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderJson },
    execute: safeExecute((sessionId, args) => service.recordImageFinding(sessionId, args)),
  });

  register({
    name: 'rental_reset',
    description: '清空当前对话里这个插件保存的找房条件、候选池、已推荐记录和看图结果。用户说“重新开始/忘掉前面的条件/换个需求”或检测到全新找房需求时使用；返回后请用返回的 openingQuestion（新版开场白：问围绕公司还是现住址附近、有哪些具体要求、邀请提供现住址与公司地址）开始，然后等用户回答。',
    parameters: RESET_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderJson },
    execute: safeExecute((sessionId) => service.reset(sessionId)),
  });

  return ids;
}
