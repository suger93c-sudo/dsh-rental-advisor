import { clamp, clean, median, normalizeText, parseInteger, round } from './util.js';

export const TYPE_LABELS = {
  commute: '通勤优先',
  value: '性价比/空间优先',
  quality: '居住品质优先',
  shared: '合租单间',
  shortTerm: '短租过渡',
};

export const PRIMARY_TYPES = Object.keys(TYPE_LABELS);

const FEATURE_LABELS = {
  south: '朝南/南北通透',
  metro: '近地铁',
  elevator: '有电梯',
  heating: '有供暖',
  privateBath: '独立卫浴',
  livingRoom: '有客厅',
  balcony: '有阳台',
  shortTerm: '可短租',
  furnished: '精装/拎包入住',
  pets: '可养宠物',
};

function districtCore(value) {
  return clean(value).replace(/[市]\s*$/, '').replace(/[区县]\s*$/, '');
}

export function normalizeDistrict(value) {
  const text = clean(value);
  if (!text) return '';
  if (/[区县]$/.test(text)) return text;
  const known = [
    '东城区', '西城区', '朝阳区', '海淀区', '丰台区', '石景山区', '门头沟区', '房山区',
    '通州区', '顺义区', '昌平区', '大兴区', '怀柔区', '平谷区', '密云区', '延庆区',
  ];
  return known.find((district) => districtCore(district) === districtCore(text)) ?? text;
}

function listingHaystack(listing) {
  return [
    listing.title,
    listing.rentType,
    listing.district,
    listing.businessArea,
    listing.community,
    listing.layout,
    listing.orientation,
    listing.floor,
    ...(listing.tags ?? []),
    listing.description ?? '',
  ]
    .filter(Boolean)
    .join(' ');
}

function explicitNegative(hay, positivePattern, negativePattern) {
  if (negativePattern.test(hay)) return false;
  return positivePattern.test(hay) ? true : null;
}

export function deriveFeatures(listing) {
  const hay = listingHaystack(listing);
  const orientation = clean(listing.orientation);
  const southByOrientation = orientation ? /南/.test(orientation) : false;
  const northOnly = Boolean(orientation) && !southByOrientation;
  const southNegative = /无南向|朝北|全北向|北向/.test(hay) || northOnly;
  return {
    south: southByOrientation || (!southNegative && /朝南|南北通透|南向|South-Facing/i.test(hay))
      ? true
      : southNegative
        ? false
        : null,
    metro: explicitNegative(hay, /近地铁|地铁\s*\d|地铁房|双地铁|地铁旁|Metro Nearby/i, /不近地铁|无地铁|远离地铁/),
    elevator: explicitNegative(hay, /有电梯|电梯房|带电梯|电梯\b/, /无电梯|没有电梯|没电梯|步梯/),
    heating: explicitNegative(hay, /集中供暖|自采暖|有地暖|地暖|供暖/, /无供暖|没有暖气/),
    privateBath: explicitNegative(
      hay,
      /独立卫浴|独立卫生间|独门独卫|独卫|带独立卫生间|主卧带独立卫生间|私人浴室|private bathroom/i,
      /无独卫|没有独立卫浴|非独立卫生间|公用卫生间|公共卫生间|公卫/,
    ),
    livingRoom: explicitNegative(hay, /客厅|起居室|living room/i, /无客厅|没有客厅|开间无客厅/),
    balcony: explicitNegative(hay, /阳台|balcony/i, /无阳台|没有阳台/),
    shortTerm: explicitNegative(hay, /短租|可短租|短租过渡|周租|日租/, /不可短租|不短租|仅长租/),
    furnished: explicitNegative(hay, /精装修|精装\b|拎包入住|家具家电齐全|全屋家具|带家具/, /毛坯|空房无家具/),
    pets: explicitNegative(hay, /可养宠物|可养猫|可养狗|宠物友好/, /不可养宠物|禁止养宠物|不能养宠/),
  };
}

const MUST_ALIASES = new Map([
  ['近地铁', 'metro'],
  ['地铁', 'metro'],
  ['有电梯', 'elevator'],
  ['电梯房', 'elevator'],
  ['电梯', 'elevator'],
  ['独立卫浴', 'privateBath'],
  ['独卫', 'privateBath'],
  ['有独卫', 'privateBath'],
  ['有客厅', 'livingRoom'],
  ['客厅', 'livingRoom'],
  ['朝南', 'south'],
  ['南向', 'south'],
  ['有阳台', 'balcony'],
  ['阳台', 'balcony'],
  ['集中供暖', 'heating'],
  ['供暖', 'heating'],
  ['地暖', 'heating'],
  ['可短租', 'shortTerm'],
  ['短租', 'shortTerm'],
  ['精装修', 'furnished'],
  ['精装', 'furnished'],
  ['拎包入住', 'furnished'],
  ['可养宠物', 'pets'],
  ['宠物友好', 'pets'],
]);

export function featureEvidence(term, listing, features = deriveFeatures(listing)) {
  const key = MUST_ALIASES.get(clean(term));
  if (key) {
    const state = features[key];
    if (state === true) return { state: 'met', label: FEATURE_LABELS[key] };
    if (state === false) return { state: 'unmet', label: FEATURE_LABELS[key] };
    return { state: 'unknown', label: FEATURE_LABELS[key] };
  }
  if (listingHaystack(listing).toLowerCase().includes(normalizeText(term))) {
    return { state: 'met', label: term };
  }
  return { state: 'unknown', label: term };
}

function matchDistrict(listing, districts) {
  if (!districts?.length) return true;
  if (!listing.district) return null;
  const target = districtCore(listing.district);
  return districts.some((district) => districtCore(normalizeDistrict(district)) === target);
}

function matchBusinessArea(listing, areas) {
  if (!areas?.length) return true;
  const values = [listing.businessArea, listing.community, listing.title].filter(Boolean);
  const text = values.join(' ');
  if (areas.some((area) => text.includes(clean(area)))) return true;
  return listing.businessArea ? false : null;
}

function checkRange(value, min, max, label, cautions) {
  if (value === null || value === undefined) {
    if (min !== null || max !== null) cautions.push(`${label}未知，无法核对范围`);
    return true;
  }
  if (min !== null && value < min) return false;
  if (max !== null && value > max) return false;
  return true;
}

function commuteCheck(criteria, info) {
  const commute = criteria.commute;
  if (!commute) return { excluded: false, cautions: [], minutes: null, known: false };
  const anchor = commute.anchor === 'home' ? 'home' : 'work';
  const targetLabel = anchor === 'home' ? '到现住址' : '到公司';
  const modes = commute.mode === 'both' ? ['transit', 'driving'] : [commute.mode || 'transit'];
  const cautions = [];
  const estimated = info?.estimated === true;
  for (const mode of modes) {
    const label = mode === 'driving' ? '驾车' : '公共交通';
    const minutes = anchor === 'home'
      ? (mode === 'driving' ? info?.homeDrivingMinutes : info?.homeTransitMinutes)
      : (mode === 'driving' ? info?.drivingMinutes : info?.transitMinutes);
    if (!Number.isFinite(minutes)) {
      const stage = estimated ? '未估算' : '未核验';
      cautions.push(info?.message ? `${targetLabel}${label}时间${stage}：${info.message}` : `${targetLabel}${label}时间${stage}`);
      continue;
    }
    if (estimated) {
      // Public-map estimates are deliberately coarse. They may help ordering,
      // but they must never act as a hard commute-time filter.
      const range = mode === 'transit'
        ? (anchor === 'home'
          ? [info?.homeTransitMinutesMin, info?.homeTransitMinutesMax]
          : [info?.transitMinutesMin, info?.transitMinutesMax])
        : [];
      const band = range.length === 2 && range.every(Number.isFinite) && range[1] > range[0]
        ? `（约 ${Math.round(range[0])}–${Math.round(range[1])} 分钟区间）`
        : '';
      cautions.push(`${targetLabel}${label}为免费地图估算${band}，非实际路线${commute.maxMinutes != null ? `，不用于 ${commute.maxMinutes} 分钟上限硬筛选` : ''}`);
      continue;
    }
    if (criteria.commute.maxMinutes != null && minutes > criteria.commute.maxMinutes) {
      return {
        excluded: true,
        reason: `高德${targetLabel}${label}约 ${Math.round(minutes)} 分钟，超过 ${criteria.commute.maxMinutes} 分钟`,
        cautions,
        minutes,
        known: true,
      };
    }
  }
  const singleMinutes = modes.length === 1
    ? (anchor === 'home'
      ? (modes[0] === 'driving' ? info?.homeDrivingMinutes ?? null : info?.homeTransitMinutes ?? null)
      : (modes[0] === 'driving' ? info?.drivingMinutes ?? null : info?.transitMinutes ?? null))
    : null;
  const known = anchor === 'home'
    ? Number.isFinite(info?.homeTransitMinutes) || Number.isFinite(info?.homeDrivingMinutes)
    : Number.isFinite(info?.transitMinutes) || Number.isFinite(info?.drivingMinutes);
  return {
    excluded: false,
    cautions,
    minutes: singleMinutes,
    known,
  };
}

export function evaluateCandidate(listing, criteria, findings = null, commuteInfo = null) {
  const cautions = [];
  let reason = null;
  const features = deriveFeatures(listing);
  const stop = (message) => {
    reason = message;
    return { excluded: true, reason, cautions, features, imageNeeds: [] };
  };

  if (Number.isFinite(criteria.budgetMax) && listing.rent != null && listing.rent > criteria.budgetMax) {
    return stop(`租金 ${listing.rent} 元/月，超过预算 ${criteria.budgetMax} 元/月`);
  }
  if (Number.isFinite(criteria.budgetMin) && listing.rent != null && listing.rent < criteria.budgetMin) {
    return stop(`租金 ${listing.rent} 元/月，低于下限 ${criteria.budgetMin} 元/月`);
  }
  if ((Number.isFinite(criteria.budgetMax) || Number.isFinite(criteria.budgetMin)) && listing.rent == null) {
    cautions.push('租金未标，无法核对预算');
  }

  if (criteria.rentType && listing.rentType) {
    if (listing.rentType !== criteria.rentType) return stop(`租赁方式为${listing.rentType}，不符合${criteria.rentType}要求`);
  } else if (criteria.rentType && !listing.rentType) {
    cautions.push('整租/合租未标，待核对');
  }

  const districtMatch = matchDistrict(listing, criteria.districts);
  if (districtMatch === false) return stop(`所在区为${listing.district}，不在指定区域`);
  if (districtMatch === null) cautions.push('所在区未知，待核对区域');
  const areaMatch = matchBusinessArea(listing, criteria.businessAreas);
  if (areaMatch === false) return stop(`商圈/位置不在指定范围`);
  if (areaMatch === null) cautions.push('商圈未知，待核对位置');

  if (!checkRange(listing.bedrooms, criteria.bedroomsMin, criteria.bedroomsMax, '卧室数', cautions)) {
    return stop(`卧室数为 ${listing.bedrooms}，不符合要求`);
  }
  if (!checkRange(listing.bathrooms, criteria.bathroomsMin, criteria.bathroomsMax, '卫生间数', cautions)) {
    return stop(`卫生间数为 ${listing.bathrooms}，不符合要求`);
  }
  if (!checkRange(listing.area, criteria.areaMin, criteria.areaMax, '面积', cautions)) {
    return stop(`面积为 ${listing.area}㎡，不符合要求`);
  }

  for (const term of criteria.mustHave ?? []) {
    const evidence = featureEvidence(term, listing, features);
    if (evidence.state === 'unmet') return stop(`不满足必须条件：${clean(term)}（来源信息显示不满足）`);
    if (evidence.state === 'unknown') cautions.push(`${clean(term)}是否满足未标注/待确认`);
  }
  for (const term of criteria.mustNotHave ?? []) {
    const needle = normalizeText(term);
    if (needle && listingHaystack(listing).toLowerCase().includes(needle)) {
      return stop(`命中不想要的条件：${clean(term)}`);
    }
  }

  const imageState = [];
  for (const aspect of criteria.imageNeeds ?? []) {
    const label = aspect === 'private_bathroom' ? '独立卫浴' : aspect === 'living_room' ? '客厅' : aspect;
    const finding = findings?.[listing.id]?.[aspect];
    if (finding) {
      if (finding.status === 'visible') {
        imageState.push({ aspect, label, state: 'met', status: finding.status });
      } else if (finding.status === 'not_visible' && finding.confidence === 'high') {
        imageState.push({ aspect, label, state: 'unmet', status: finding.status });
        return stop(`看图核验：未看到${label}`);
      } else {
        imageState.push({ aspect, label, state: 'unknown', status: finding.status });
        cautions.push(`${label}看图${finding.status === 'not_visible' ? '疑似未看到' : finding.status === 'suspected' ? '疑似有但未确认' : '无法判断'}`);
      }
    } else {
      const textEvidence = aspect === 'private_bathroom' ? features.privateBath : aspect === 'living_room' ? features.livingRoom : null;
      if (textEvidence === true) {
        imageState.push({ aspect, label, state: 'met', status: 'text' });
      } else if (textEvidence === false) {
        imageState.push({ aspect, label, state: 'unmet', status: 'text' });
        return stop(`来源信息显示没有${label}`);
      } else {
        imageState.push({ aspect, label, state: 'unknown', status: 'not_checked' });
        cautions.push(`${label}待看图确认`);
      }
    }
  }

  const commute = commuteCheck(criteria, commuteInfo);
  if (commute.excluded) {
    return {
      excluded: true,
      reason: commute.reason,
      cautions: [...cautions, ...commute.cautions],
      features,
      imageNeeds: imageState,
      commute,
    };
  }
  cautions.push(...commute.cautions);

  return {
    excluded: false,
    reason: null,
    cautions,
    features,
    imageNeeds: imageState,
    commute: commute.minutes != null
      ? {
        minutes: commute.minutes,
        mode: criteria.commute?.mode ?? 'transit',
        known: commute.known,
        estimated: commuteInfo?.estimated === true,
      }
      : (criteria.commute ? {
        minutes: null,
        mode: criteria.commute.mode ?? 'transit',
        known: commute.known,
        estimated: commuteInfo?.estimated === true,
      } : null),
  };
}

function valueContext(candidates) {
  const ctx = new Map();
  function grade(group, fields) {
    if (group.length < 3) return false;
    const withArea = fields.includes('area')
      ? group.filter(({ listing }) => Number.isFinite(listing.area) && listing.area > 0 && Number.isFinite(listing.rent))
      : [];
    const perArea = withArea.length >= 3;
    const values = group
      .map(({ listing }) => {
        if (!Number.isFinite(listing.rent)) return null;
        if (perArea) {
          if (!(listing.area > 0)) return null;
          return listing.rent / listing.area;
        }
        return listing.rent;
      })
      .filter(Number.isFinite);
    const center = median(values);
    if (!Number.isFinite(center) || center <= 0) return false;
    for (const item of group) {
      if (ctx.has(item.listing.id)) continue;
      if (!Number.isFinite(item.listing.rent)) continue;
      if (perArea && !(item.listing.area > 0)) continue;
      const value = perArea ? item.listing.rent / item.listing.area : item.listing.rent;
      ctx.set(item.listing.id, {
        rel: clamp(((center - value) / center) * 2, -1, 1),
        available: true,
        basis: perArea ? '同源同租赁方式同卧室数的同区单价中位数' : '同源同租赁方式同卧室数的同区租金中位数',
        perArea,
        sampleSize: group.length,
      });
    }
    return true;
  }

  const exact = new Map();
  for (const candidate of candidates) {
    const l = candidate.listing;
    const key = [l.source, l.rentType ?? '未知', l.bedrooms ?? '未知', normalizeDistrict(l.district) || '未知'].join('|');
    if (!exact.has(key)) exact.set(key, []);
    exact.get(key).push(candidate);
  }
  for (const group of exact.values()) grade(group, ['district', 'area']);

  const fallback = new Map();
  for (const candidate of candidates) {
    if (ctx.has(candidate.listing.id)) continue;
    const l = candidate.listing;
    const key = [l.source, l.rentType ?? '未知', l.bedrooms ?? '未知'].join('|');
    if (!fallback.has(key)) fallback.set(key, []);
    fallback.get(key).push(candidate);
  }
  for (const group of fallback.values()) grade(group, ['area']);

  for (const candidate of candidates) {
    if (!ctx.has(candidate.listing.id)) {
      ctx.set(candidate.listing.id, { rel: 0, available: false, basis: '样本不足，未计算相对值', perArea: false, sampleSize: 0 });
    }
  }
  return ctx;
}

function featureScore(features) {
  const weights = {
    metro: 18, south: 12, elevator: 10, privateBath: 15, livingRoom: 8, balcony: 6,
    heating: 8, furnished: 8, shortTerm: 7, pets: 2,
  };
  let score = 0;
  for (const [key, weight] of Object.entries(weights)) if (features[key] === true) score += weight;
  return clamp(score / 94, 0, 1);
}

function matchPreferred(preferred, listing, features) {
  let count = 0;
  for (const term of preferred ?? []) {
    if (featureEvidence(term, listing, features).state === 'met') count += 1;
  }
  return count;
}

function typeScore(type, { features, valueNorm, listing, commuteInfo, anchor }) {
  switch (type) {
    case 'commute': {
      const minutes = (anchor === 'home'
        ? [commuteInfo?.homeTransitMinutes, commuteInfo?.homeDrivingMinutes]
        : [commuteInfo?.transitMinutes, commuteInfo?.drivingMinutes]).filter(Number.isFinite);
      const best = minutes.length ? Math.min(...minutes) : null;
      return (best === null ? 0.15 : clamp(1 - best / 120, 0, 1) * 0.8) + featureScore(features) * 0.15 + valueNorm * 0.05;
    }
    case 'quality':
      return featureScore(features) * 0.8 + valueNorm * 0.12 + (features.south === true ? 0.05 : 0) + (listing.images?.length ? 0.03 : 0);
    case 'shared':
      return valueNorm * 0.32 + featureScore(features) * 0.3 + (listing.rentType === '合租' ? 0.25 : 0.05) + (features.privateBath === true ? 0.13 : 0);
    case 'shortTerm':
      return (features.shortTerm === true ? 0.55 : 0.12) + valueNorm * 0.23 + featureScore(features) * 0.2;
    case 'value':
    default:
      return valueNorm * 0.62 + featureScore(features) * 0.25 + (listing.rent != null && listing.area > 0 ? clamp(listing.area / 100, 0, 1) * 0.13 : 0);
  }
}

export function rankCandidates(evaluated, criteria, findings = null, commuteById = null) {
  const active = evaluated.filter((candidate) => !candidate.excluded);
  const values = valueContext(active);
  const primary = criteria.primaryType || 'value';
  const secondary = criteria.secondaryType && criteria.secondaryType !== primary ? criteria.secondaryType : null;
  const anchor = criteria.commute?.anchor === 'home' ? 'home' : 'work';
  const ranked = active.map((candidate) => {
    const l = candidate.listing;
    const features = candidate.features ?? deriveFeatures(l);
    const value = values.get(l.id) ?? { rel: 0, available: false, basis: '样本不足，未计算相对值', sampleSize: 0 };
    const valueNorm = value.available ? (value.rel + 1) / 2 : 0.5;
    const commuteInfo = commuteById?.get(l.id) ?? null;
    const ctx = { features, valueNorm, listing: l, commuteInfo, anchor };
    const primaryScore = clamp(typeScore(primary, ctx), 0, 1.05);
    const secondaryScore = secondary ? clamp(typeScore(secondary, ctx), 0, 1.05) : null;
    let score = secondaryScore === null ? primaryScore : primaryScore * 0.75 + secondaryScore * 0.25;
    const primaryMinutesKnown = anchor === 'home'
      ? Number.isFinite(commuteInfo?.homeTransitMinutes) || Number.isFinite(commuteInfo?.homeDrivingMinutes)
      : Number.isFinite(commuteInfo?.transitMinutes) || Number.isFinite(commuteInfo?.drivingMinutes);
    if (primary === 'commute' && !primaryMinutesKnown) {
      score *= 0.72;
    }
    const preferredMatches = matchPreferred(criteria.preferred, l, features);
    score += Math.min(preferredMatches * 0.025, 0.1);
    score -= Math.min(candidate.cautions.length * 0.012, 0.12);
    return {
      ...candidate,
      features,
      value,
      commuteInfo,
      preferredMatches,
      score,
      effectivePrimary: primary,
      secondary,
    };
  });
  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if ((a.listing.rent ?? Number.POSITIVE_INFINITY) !== (b.listing.rent ?? Number.POSITIVE_INFINITY)) {
      return (a.listing.rent ?? Number.POSITIVE_INFINITY) - (b.listing.rent ?? Number.POSITIVE_INFINITY);
    }
    return a.listing.id.localeCompare(b.listing.id);
  });
  return ranked;
}

export function publicRank(candidate) {
  // Deliberately excludes score, relative-value index, medians, and every other internal ranking number.
  return {
    id: candidate.listing.id,
    source: candidate.listing.source,
    sourceName: candidate.listing.sourceName,
    sourceUrl: candidate.listing.sourceUrl,
    title: candidate.listing.title,
    rent: candidate.listing.rent,
    rentType: candidate.listing.rentType,
    layout: candidate.listing.layout,
    bedrooms: candidate.listing.bedrooms,
    bathrooms: candidate.listing.bathrooms,
    area: candidate.listing.area,
    orientation: candidate.listing.orientation,
    floor: candidate.listing.floor,
    district: candidate.listing.district,
    businessArea: candidate.listing.businessArea,
    community: candidate.listing.community,
    tags: candidate.listing.tags ?? [],
    image: candidate.listing.images?.[0] ?? null,
    images: candidate.listing.images ?? [],
    floorPlan: null,
    cautions: candidate.cautions ?? [],
    imageNeeds: candidate.imageNeeds ?? [],
    commute: candidate.commute ?? null,
    features: candidate.features,
    preferredMatches: candidate.preferredMatches ?? 0,
  };
}
