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

const OUTPUT_OBJECT = { type: 'object' };

const CRITERIA_PROPERTIES = {
  budgetMin: { type: ['number', 'null'], minimum: 0, description: '月租预算下限（元/月）；null 表示清除。' },
  budgetMax: { type: ['number', 'null'], minimum: 0, description: '月租预算上限（元/月）；null 表示清除。' },
  rentType: { type: ['string', 'null'], enum: ['整租', '合租', null], description: '整租或合租；null 清除。' },
  districts: { type: 'array', items: { type: 'string' }, description: '北京行政区，例如 ["朝阳区","海淀区"]；[] 表示不限。' },
  businessAreas: { type: 'array', items: { type: 'string' }, description: '商圈、板块或位置关键词，例如 ["望京","国贸"]；[] 表示不限。' },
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
    description: '通勤条件；null 清除整个通勤条件。目的地是硬约束的基础，maxMinutes 只有在高德路线核验成功时才用于硬过滤。',
    properties: {
      destination: { type: 'string', description: '通勤目的地，例如公司或学校名称/地址。' },
      mode: { type: 'string', enum: ['transit', 'driving', 'both'], description: 'transit=公共交通，driving=驾车，both=两者都要看。' },
      maxMinutes: { type: ['number', 'null'], minimum: 1, description: '单程通勤时间上限（分钟）；null 表示不设时限，只提供通勤时间。' },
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
    description: '北京租房找房主工具：按用户条件筛选、内部排序并返回最多 8 套候选（含 keyTags、来源链接、覆盖与通勤说明）。只在需要找房或用户修改条件/要换一批时调用。首次必须先向用户问“你想找一个什么样的房子？”，不要一次抛多个问题。criteria 支持增量合并，用户反馈后要来回重搜并说明调整。若结果 presentationReady=false，先按 inspectionQueue 用 rental_inspect_images 看图并用 rental_record_image_finding 记录，再重新调用本工具，最后才向用户展示。绝不向用户展示内部 score/指数，也不要绕过登录/验证码或声称已核验所有平台。',
    parameters: SEARCH_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderJson },
    execute: safeExecute((sessionId, args, exec) => service.search(sessionId, args, { signal: exec?.signal })),
  });

  register({
    name: 'rental_inspect_images',
    description: '把当前候选池中某套房源的真实照片带入当前对话供看图。只在 rental_search 结果列出 inspectionQueue 且 canInspect=true，或用户明确要求查看某套图时调用；它不是删改条件的工具。返回图片块和 nextStartIndex。看完后必须调用 rental_record_image_finding 记录照片证据，再调用 rental_search 重筛；不要仅凭标题/标签下结论，更不要把“没拍到”当作“没有”。',
    parameters: INSPECT_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderInspectImages },
    execute: safeExecute((sessionId, args, exec) => service.inspectImages(sessionId, args, {
      signal: exec?.signal,
      saveImage: ctx.attachments ? (input) => ctx.attachments.saveImage(input) : undefined,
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
    description: '清空当前对话里这个插件保存的找房条件、候选池、已推荐记录和看图结果。用户说“重新开始/忘掉前面的条件/换个需求”或检测到全新找房需求时使用；返回后只问一句“你想找一个什么样的房子？”。',
    parameters: RESET_SCHEMA,
    output: { schema: OUTPUT_OBJECT, render: renderJson },
    execute: safeExecute((sessionId) => service.reset(sessionId)),
  });

  return ids;
}
