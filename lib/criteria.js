import { clean, unique } from './util.js';

export const PRIMARY_LABELS = {
  commute: '通勤优先',
  value: '性价比/空间优先',
  quality: '居住品质优先',
  shared: '合租单间',
  shortTerm: '短租过渡',
};
export const PRIMARY_TYPES = Object.keys(PRIMARY_LABELS);

export const MODE_LABELS = {
  transit: '公共交通',
  driving: '驾车',
  both: '公共交通和驾车',
};

export const ANCHOR_LABELS = {
  work: '围绕公司通勤',
  home: '在现住址附近',
};

export const IMAGE_ASPECT_LABELS = {
  living_room: '客厅',
  private_bathroom: '独立卫浴',
};
export const IMAGE_ASPECTS = Object.keys(IMAGE_ASPECT_LABELS);

const PRIMARY_ALIASES = new Map([
  ['commute', 'commute'], ['通勤', 'commute'], ['通勤优先', 'commute'],
  ['value', 'value'], ['性价比', 'value'], ['性价比优先', 'value'], ['空间', 'value'], ['空间优先', 'value'], ['性价比/空间优先', 'value'], ['性价比空间优先', 'value'],
  ['quality', 'quality'], ['品质', 'quality'], ['品质优先', 'quality'], ['居住品质', 'quality'], ['居住品质优先', 'quality'],
  ['shared', 'shared'], ['合租', 'shared'], ['合租单间', 'shared'],
  ['shortterm', 'shortTerm'], ['short_term', 'shortTerm'], ['short-term', 'shortTerm'], ['短租', 'shortTerm'], ['短租过渡', 'shortTerm'],
]);

const ARRAY_KEYS = ['districts', 'businessAreas', 'communities', 'mustHave', 'mustNotHave', 'preferred', 'imageNeeds'];
const NUMBER_KEYS = [
  'budgetMin', 'budgetMax', 'bedroomsMin', 'bedroomsMax', 'bathroomsMin', 'bathroomsMax',
  'areaMin', 'areaMax',
];

function isUnlimited(value) {
  return value === null || (typeof value === 'string' && /^(不限|不限预算|不限区域|都可以|无所谓|随便|无|any|none)$/i.test(value.trim()));
}

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string') return null;
  const match = value.replace(/[,，\s]/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const number = Number(match[0]);
  return Number.isFinite(number) ? number : null;
}

function toNumberOrNull(value) {
  if (value === undefined || isUnlimited(value)) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  return toNumber(value);
}

function toStringArray(value) {
  if (value === undefined || isUnlimited(value)) return [];
  const source = Array.isArray(value) ? value : [value];
  return unique(source
    .flatMap((item) => (typeof item === 'string' ? item.split(/[，,、;；\n]+/) : [item]))
    .map((item) => clean(item).trim())
    .filter((item) => item && !isUnlimited(item)));
}

export function normalizePrimaryType(value) {
  if (typeof value !== 'string') return null;
  return PRIMARY_ALIASES.get(value.trim().toLowerCase().replace(/\s+/g, '')) ?? null;
}

export function normalizeRentType(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || isUnlimited(text)) return null;
  if (/合租|单间|主卧|次卧/.test(text)) return '合租';
  if (/整租|整套|整房/.test(text)) return '整租';
  return null;
}

export function normalizeCommuteMode(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/both|all|两者|都/.test(text)) return 'both';
  if (/driv|car|驾车|开车|自驾/.test(text)) return 'driving';
  if (/transit|public|bus|subway|metro|公交|地铁|公共交通/.test(text)) return 'transit';
  return null;
}

export function normalizeAnchor(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (!text || isUnlimited(text)) return null;
  if (/^(home|near_home|nearby|nearby_home)$/.test(text) || /现住址|现居|当前房|附近|我家|住处|家附近|周边/.test(text)) return 'home';
  if (/^(work|commute|office)$/.test(text) || /公司|上班|工作|通勤|学校|单位/.test(text)) return 'work';
  return null;
}

export function normalizeImageAspect(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/bath|卫生间|洗手间|卫浴|独卫|浴室|厕所/.test(text)) return 'private_bathroom';
  if (/living|livingroom|客厅|起居/.test(text)) return 'living_room';
  return null;
}

export function emptyCriteria() {
  return {
    budgetMin: null,
    budgetMax: null,
    rentType: null,
    districts: [],
    businessAreas: [],
    communities: [],
    bedroomsMin: null,
    bedroomsMax: null,
    bathroomsMin: null,
    bathroomsMax: null,
    areaMin: null,
    areaMax: null,
    mustHave: [],
    mustNotHave: [],
    preferred: [],
    primaryType: null,
    secondaryType: null,
    commute: null,
    imageNeeds: [],
  };
}

function withDefaults(criteria) {
  const base = { ...emptyCriteria(), ...(criteria && typeof criteria === 'object' ? criteria : {}) };
  for (const key of ARRAY_KEYS) base[key] = Array.isArray(base[key]) ? [...base[key]] : [];
  return base;
}

/**
 * Merge only the fields supplied by the caller. An explicit null/empty-list clears a condition;
 * omitted fields keep the current conversation's value.
 */
export function applyCriteriaPatch(previous, patch) {
  const next = withDefaults(previous);
  const p = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(p, key) && p[key] !== undefined;

  for (const key of NUMBER_KEYS) {
    if (has(key)) next[key] = toNumberOrNull(p[key]);
  }

  // A small convenience alias: accept `budget: 3000` or `budget: "2000-3000"`.
  if (has('budget') && !has('budgetMin') && !has('budgetMax')) {
    const raw = p.budget;
    if (isUnlimited(raw)) {
      next.budgetMin = null;
      next.budgetMax = null;
    } else if (typeof raw === 'string') {
      const numbers = raw.replace(/[,，]/g, '').match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      if (numbers.length >= 2) {
        next.budgetMin = Math.min(numbers[0], numbers[1]);
        next.budgetMax = Math.max(numbers[0], numbers[1]);
      } else if (numbers.length === 1) {
        next.budgetMax = numbers[0];
      }
    } else if (typeof raw === 'number' && Number.isFinite(raw)) {
      next.budgetMax = raw;
    }
  }

  if (has('rentType')) next.rentType = normalizeRentType(p.rentType);
  for (const key of ['districts', 'businessAreas', 'communities', 'mustHave', 'mustNotHave', 'preferred']) {
    if (has(key)) next[key] = toStringArray(p[key]);
  }

  if (has('primaryType')) {
    next.primaryType = isUnlimited(p.primaryType) ? null : normalizePrimaryType(p.primaryType) ?? next.primaryType;
  }
  if (has('secondaryType')) {
    next.secondaryType = isUnlimited(p.secondaryType) ? null : normalizePrimaryType(p.secondaryType) ?? next.secondaryType;
  }

  if (has('imageNeeds')) {
    next.imageNeeds = unique(toStringArray(p.imageNeeds).map(normalizeImageAspect).filter(Boolean));
  }

  if (has('commute')) {
    const raw = p.commute;
    if (raw === null || isUnlimited(raw)) {
      next.commute = null;
    } else if (typeof raw === 'string') {
      const destination = clean(raw).trim();
      const current = next.commute ?? { destination: null, origin: null, mode: 'transit', maxMinutes: null, anchor: 'work' };
      next.commute = destination ? { ...current, destination, anchor: current.anchor ?? 'work' } : null;
    } else if (typeof raw === 'object' && !Array.isArray(raw)) {
      const current = next.commute ?? { destination: null, origin: null, mode: 'transit', maxMinutes: null, anchor: null };
      const merged = { ...current };
      if (Object.prototype.hasOwnProperty.call(raw, 'origin')) {
        merged.origin = isUnlimited(raw.origin) ? null : clean(raw.origin ?? '').trim() || null;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'destination')) {
        merged.destination = isUnlimited(raw.destination) ? null : clean(raw.destination ?? '').trim() || null;
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'mode')) {
        merged.mode = normalizeCommuteMode(raw.mode) ?? current.mode ?? 'transit';
      } else if (!merged.mode) {
        merged.mode = 'transit';
      }
      if (Object.prototype.hasOwnProperty.call(raw, 'maxMinutes')) {
        merged.maxMinutes = toNumberOrNull(raw.maxMinutes);
      }
      if (merged.maxMinutes === undefined) merged.maxMinutes = null;
      if (Object.prototype.hasOwnProperty.call(raw, 'anchor')) {
        merged.anchor = normalizeAnchor(raw.anchor);
      }
      const hasOrigin = Boolean(merged.origin);
      const hasDestination = Boolean(merged.destination);
      if (hasOrigin || hasDestination) {
        if (!merged.anchor) merged.anchor = hasOrigin && !hasDestination ? 'home' : 'work';
        if (!merged.mode) merged.mode = 'transit';
        next.commute = merged;
      } else {
        next.commute = null;
      }
    }
  }

  // "客厅 / 独立卫浴" stated as a must-have is checked against photos when text is inconclusive.
  const hardRequirements = (next.mustHave ?? []).join(' ');
  if (/客厅|living.?room/i.test(hardRequirements) && !next.imageNeeds.includes('living_room')) {
    next.imageNeeds.push('living_room');
  }
  if (/独卫|独立.{0,4}(卫生间|洗手间|卫浴|浴室|厕所)|private.?bath/i.test(hardRequirements) && !next.imageNeeds.includes('private_bathroom')) {
    next.imageNeeds.push('private_bathroom');
  }

  if (!next.primaryType) {
    if (next.commute?.origin || next.commute?.destination) next.primaryType = 'commute';
    else if (next.rentType === '合租') next.primaryType = 'shared';
    else next.primaryType = 'value';
  }
  if (next.secondaryType && next.secondaryType === next.primaryType) next.secondaryType = null;

  return next;
}

export function hasSearchSignal(criteria) {
  if (!criteria) return false;
  const hasNumber = [...NUMBER_KEYS].some((key) => Number.isFinite(criteria[key]));
  const hasList = ['districts', 'businessAreas', 'communities', 'mustHave', 'mustNotHave', 'preferred', 'imageNeeds']
    .some((key) => Array.isArray(criteria[key]) && criteria[key].length > 0);
  return hasNumber || hasList || Boolean(criteria.rentType) || Boolean(criteria.commute?.origin) || Boolean(criteria.commute?.destination);
}

function formatMoney(value) {
  return `¥${Math.round(value).toLocaleString('zh-CN')}`;
}

function formatNumber(value) {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}

function rangeText(min, max, unit, label) {
  if (Number.isFinite(min) && Number.isFinite(max)) return `${label} ${formatNumber(min)}–${formatNumber(max)}${unit}`;
  if (Number.isFinite(max)) return `${label} ≤${formatNumber(max)}${unit}`;
  if (Number.isFinite(min)) return `${label} ≥${formatNumber(min)}${unit}`;
  return '';
}

export function summarizeCriteria(criteria) {
  if (!criteria) return '尚未给出具体找房条件';
  const parts = [];
  const budget = [];
  if (Number.isFinite(criteria.budgetMin)) budget.push(`≥${formatMoney(criteria.budgetMin)}`);
  if (Number.isFinite(criteria.budgetMax)) budget.push(`≤${formatMoney(criteria.budgetMax)}`);
  if (budget.length) parts.push(`月租 ${budget.join(' 且 ')}`);

  if (criteria.rentType) parts.push(criteria.rentType);
  if (criteria.districts?.length) parts.push(`区域：${criteria.districts.join('、')}`);
  if (criteria.communities?.length) parts.push(`指定小区（仅限这些小区）：${criteria.communities.join('、')}`);
  if (criteria.businessAreas?.length) parts.push(`商圈/位置：${criteria.businessAreas.join('、')}`);

  const ranges = [
    rangeText(criteria.bedroomsMin, criteria.bedroomsMax, ' 间', '卧室'),
    rangeText(criteria.bathroomsMin, criteria.bathroomsMax, ' 间', '卫生间'),
    rangeText(criteria.areaMin, criteria.areaMax, '㎡', '面积'),
  ].filter(Boolean);
  if (ranges.length) parts.push(ranges.join('；'));
  if (criteria.mustHave?.length) parts.push(`必须：${criteria.mustHave.join('、')}`);
  if (criteria.mustNotHave?.length) parts.push(`不要：${criteria.mustNotHave.join('、')}`);
  if (criteria.preferred?.length) parts.push(`偏好：${criteria.preferred.join('、')}`);
  if (criteria.commute?.origin || criteria.commute?.destination || criteria.commute?.anchor) {
    const commute = criteria.commute;
    const mode = commute.mode ?? 'transit';
    const max = Number.isFinite(commute.maxMinutes) ? `，单程 ≤${commute.maxMinutes} 分钟` : '';
    if (commute.anchor === 'home') {
      parts.push(`在现住址附近找${commute.origin ? `（现住址：${commute.origin}）` : '（现住址待补充）'}；${MODE_LABELS[mode] ?? mode}${max}`);
    } else {
      parts.push(`围绕公司通勤${commute.destination ? `（公司/学校：${commute.destination}）` : '（公司地址待补充）'}；${MODE_LABELS[mode] ?? mode}${max}`);
    }
    if (commute.anchor === 'home' && commute.destination) parts.push(`公司地址：${commute.destination}`);
    if (commute.anchor !== 'home' && commute.origin) parts.push(`现住址：${commute.origin}`);
  }
  if (criteria.imageNeeds?.length) {
    parts.push(`需看图核验：${criteria.imageNeeds.map((aspect) => IMAGE_ASPECT_LABELS[aspect] ?? aspect).join('、')}`);
  }
  if (criteria.primaryType) {
    parts.push(`排序偏好：${PRIMARY_LABELS[criteria.primaryType] ?? criteria.primaryType}`);
    if (criteria.secondaryType) parts.push(`次要偏好：${PRIMARY_LABELS[criteria.secondaryType] ?? criteria.secondaryType}`);
  }
  return parts.length ? parts.join('；') : '尚未给出具体找房条件';
}

export function criteriaWarnings(criteria) {
  const warnings = [];
  if (Number.isFinite(criteria.budgetMin) && Number.isFinite(criteria.budgetMax) && criteria.budgetMin > criteria.budgetMax) {
    warnings.push('预算下限高于上限，请和用户确认是否写反。');
  }
  if (Number.isFinite(criteria.bedroomsMin) && Number.isFinite(criteria.bedroomsMax) && criteria.bedroomsMin > criteria.bedroomsMax) {
    warnings.push('卧室数下限高于上限，请和用户确认。');
  }
  if (Number.isFinite(criteria.areaMin) && Number.isFinite(criteria.areaMax) && criteria.areaMin > criteria.areaMax) {
    warnings.push('面积下限高于上限，请和用户确认。');
  }
  if (criteria.commute?.anchor === 'work' && !criteria.commute?.destination) {
    warnings.push('已选择围绕公司通勤，但还缺公司地址，暂时不能计算到公司的通勤时间。');
  }
  if (criteria.commute?.anchor === 'home' && !criteria.commute?.origin) {
    warnings.push('已选择在当前房子附近找，但还缺现住址或当前位置，暂时不能按距离筛选。');
  }
  if (criteria.commute?.origin && !criteria.commute?.destination) {
    warnings.push('已提供现住址，但还缺公司地址，暂时不能计算到公司的通勤时间。');
  }
  if (criteria.commute?.destination && !criteria.commute?.origin) {
    warnings.push('已提供公司地址，但还缺现住址（或当前位置），暂时不能计算到现住址的路线。');
  }
  if (!criteria.commute) {
    const onlyCommute = [];
    if (criteria.primaryType === 'commute') onlyCommute.push('通勤优先');
    if (criteria.secondaryType === 'commute') onlyCommute.push('次要通勤偏好');
    if (onlyCommute.length) warnings.push(`${onlyCommute.join('和')}已设置，但还没有地址；请补充现住址或公司地址，才能计算通勤时间。`);
  }
  return warnings;
}
