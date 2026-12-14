import { clean } from './util.js';

const AMAP_ENDPOINT = 'https://restapi.amap.com/v3';
const DEFAULT_CITY = '北京';

export class AmapError extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = 'AmapError';
    this.code = code;
  }
}

export function amapKeyFromConfig(config = {}) {
  return clean(
    config?.amapKey
      ?? config?.amap_key
      ?? process.env.AMAP_WEB_SERVICE_KEY
      ?? process.env.AMAP_WEB_KEY
      ?? '',
  ) || null;
}

async function amapGet(path, params, { key, signal, timeoutMs = 12000 } = {}) {
  if (!key) throw new AmapError('未配置高德 Web 服务 Key');
  const url = new URL(`${AMAP_ENDPOINT}${path}`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(name, String(value));
  }
  url.searchParams.set('key', key);
  const timeout = AbortSignal.timeout(timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await fetch(url, { signal: combined, headers: { accept: 'application/json' } });
  } catch (error) {
    if (signal?.aborted) throw new AmapError('高德请求已取消');
    if (timeout.aborted) throw new AmapError('高德请求超时');
    throw new AmapError(`高德请求失败：${error?.message ?? error}`);
  }
  if (!response.ok) throw new AmapError(`高德 HTTP ${response.status}`);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new AmapError('高德返回了无法解析的内容');
  }
  if (String(data.status) !== '1') {
    const code = data.infocode ? String(data.infocode) : null;
    const info = clean(data.info) || '未知错误';
    let message = `高德接口返回错误：${info}`;
    if (code === '10001' || code === '10002') message = '高德 Key 无效或类型不对，请使用高德 Web 服务 Key';
    else if (code === '10003') message = '高德 Key 今日调用额度已用完';
    else if (code === '10004') message = '高德 Key 请求过于频繁，请稍后再试';
    else if (code === '10009') message = '高德 Key 与当前服务平台不匹配，请使用 Web 服务 Key';
    else if (code === '10044') message = '高德 Key 调用量已达上限';
    else if (code === '20000') message = '高德服务暂时不可用';
    else if (code === '20800') message = '高德路线规划超出距离限制';
    else if (code === '20802') message = '高德未找到可用路线';
    throw new AmapError(message, code);
  }
  return data;
}

function parseLocation(value) {
  const [lng, lat] = String(value ?? '').split(',').map(Number);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  return { lng, lat, location: `${lng.toFixed(6)},${lat.toFixed(6)}` };
}

export function parseGeocodeResponse(data) {
  const geo = data?.geocodes?.[0];
  if (!geo) return null;
  const point = parseLocation(geo.location);
  if (!point) return null;
  return {
    ...point,
    formattedAddress: clean(geo.formatted_address) || null,
    province: clean(geo.province) || null,
    city: clean(geo.city) || DEFAULT_CITY,
    district: clean(geo.district) || null,
    level: clean(geo.level) || null,
  };
}

export async function geocode(address, { key, city = DEFAULT_CITY, signal, timeoutMs } = {}) {
  const query = clean(address);
  if (!query) throw new AmapError('地址为空，无法进行高德地理编码');
  const data = await amapGet('/geocode/geo', { address: query, city }, { key, signal, timeoutMs });
  const result = parseGeocodeResponse(data);
  if (!result) throw new AmapError(`高德未找到地址“${query}”`);
  return result;
}

export function parseDrivingResponse(data) {
  const paths = data?.route?.paths ?? [];
  if (!paths.length) return null;
  let best = null;
  for (const path of paths) {
    const seconds = Number(path?.duration);
    if (!Number.isFinite(seconds) || seconds < 0) continue;
    const distance = Number(path?.distance);
    if (!best || seconds < best.seconds) {
      best = {
        seconds,
        minutes: Math.max(1, Math.round(seconds / 60)),
        distanceMeters: Number.isFinite(distance) ? distance : null,
        taxiCost: path?.taxi_cost != null && Number.isFinite(Number(path.taxi_cost)) ? Number(path.taxi_cost) : null,
      };
    }
  }
  return best;
}

export function parseTransitResponse(data) {
  const transits = data?.route?.transits ?? [];
  if (!transits.length) return null;
  let best = null;
  for (const transit of transits) {
    const seconds = Number(transit?.duration);
    if (!Number.isFinite(seconds) || seconds < 0) continue;
    const distance = Number(transit?.distance);
    if (!best || seconds < best.seconds) {
      best = {
        seconds,
        minutes: Math.max(1, Math.round(seconds / 60)),
        distanceMeters: Number.isFinite(distance) ? distance : null,
        cost: transit?.cost != null && Number.isFinite(Number(transit.cost)) ? Number(transit.cost) : null,
        walkingMeters: transit?.walking_distance != null && Number.isFinite(Number(transit.walking_distance))
          ? Number(transit.walking_distance)
          : null,
        transfers: Array.isArray(transit?.segments)
          ? Math.max(0, transit.segments.filter((segment) => segment?.bus?.buslines?.length).length - 1)
          : null,
      };
    }
  }
  return best;
}

export async function drivingRoute(origin, destination, { key, signal, timeoutMs } = {}) {
  const data = await amapGet('/direction/driving', {
    origin, destination, strategy: 0, extensions: 'base',
  }, { key, signal, timeoutMs });
  const result = parseDrivingResponse(data);
  if (!result) throw new AmapError('高德未找到可用驾车路线');
  return result;
}

export async function transitRoute(origin, destination, { key, city = DEFAULT_CITY, signal, timeoutMs } = {}) {
  const data = await amapGet('/direction/transit/integrated', {
    origin, destination, city, cityd: city, strategy: 0, nightflag: 0,
  }, { key, signal, timeoutMs });
  const result = parseTransitResponse(data);
  if (!result) throw new AmapError('高德未找到可用公共交通路线');
  return result;
}

export function commuteModeText(mode) {
  if (mode === 'driving') return '驾车';
  if (mode === 'both') return '公共交通和驾车';
  return '公共交通';
}

async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  async function run() {
    while (true) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  }
  const count = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: count }, () => run()));
  return results;
}

function candidatePoint(listing) {
  if (listing?.longitude == null || listing?.latitude == null
    || String(listing.longitude).trim() === '' || String(listing.latitude).trim() === '') {
    return null;
  }
  const lng = Number(listing.longitude);
  const lat = Number(listing.latitude);
  if (Number.isFinite(lng) && Number.isFinite(lat)) return `${lng.toFixed(6)},${lat.toFixed(6)}`;
  return null;
}

export function listingGeocodeQuery(listing) {
  return ['北京市', listing.district, listing.businessArea, listing.community]
    .map(clean)
    .filter(Boolean)
    .join(' ');
}

function routeFieldNames(anchor, mode) {
  if (anchor === 'home') {
    return mode === 'driving'
      ? { minutes: 'homeDrivingMinutes', distance: 'homeDrivingDistanceMeters' }
      : {
        minutes: 'homeTransitMinutes',
        distance: 'homeTransitDistanceMeters',
        cost: 'homeTransitCost',
        transfers: 'homeTransitTransfers',
      };
  }
  return mode === 'driving'
    ? { minutes: 'drivingMinutes', distance: 'drivingDistanceMeters' }
    : { minutes: 'transitMinutes', distance: 'transitDistanceMeters', cost: 'transitCost', transfers: 'transitTransfers' };
}

function assignRoute(info, anchor, mode, route) {
  const fields = routeFieldNames(anchor, mode);
  info[fields.minutes] = route.minutes;
  if (route.distanceMeters != null) info[fields.distance] = route.distanceMeters;
  if (mode === 'transit') {
    if (route.cost != null) info[fields.cost] = route.cost;
    if (route.transfers != null) info[fields.transfers] = route.transfers;
  }
}

function anchorHasRoute(info, anchor) {
  return anchor === 'home'
    ? Number.isFinite(info?.homeTransitMinutes) || Number.isFinite(info?.homeDrivingMinutes)
    : Number.isFinite(info?.transitMinutes) || Number.isFinite(info?.drivingMinutes);
}

export function commuteAnchorOf(commute) {
  return commute?.anchor === 'home' ? 'home' : 'work';
}

/**
 * Resolve commute times for a bounded candidate list from the candidate to the
 * work address and/or to the current-home address. Missing key, geocoding
 * failures, or AMap errors produce per-listing messages, never guessed minutes.
 * The anchor decides which address drives sorting / the maxMinutes hard limit;
 * when both addresses are supplied, both directions are calculated.
 */
export async function lookupCommute({
  candidates,
  commute,
  key,
  signal,
  maxCandidates = 24,
  timeoutMs = 12000,
  concurrency = 3,
} = {}) {
  const byId = new Map();
  const anchor = commuteAnchorOf(commute);
  const mode = commute?.mode ?? 'transit';
  const report = {
    configured: Boolean(key),
    anchor,
    origin: commute?.origin ?? null,
    originAddress: null,
    originPoint: null,
    originError: null,
    destination: commute?.destination ?? null,
    destinationAddress: null,
    destinationPoint: null,
    destinationError: null,
    mode,
    maxMinutes: commute?.maxMinutes ?? null,
    requested: candidates.length,
    checked: 0,
    skippedForBudget: 0,
    error: null,
    warnings: [],
    failures: [],
  };
  const failAll = (message) => {
    for (const candidate of candidates) byId.set(candidate.listing.id, { message });
    return { byId, report };
  };
  const anchorAddress = anchor === 'home' ? commute?.origin : commute?.destination;
  if (!anchorAddress) {
    report.error = anchor === 'home'
      ? '已选择在现住址附近找，但还缺现住址或当前位置，无法计算到现住址的距离'
      : '已选择围绕公司通勤，但还缺公司地址，无法计算到公司的通勤时间';
    return failAll(report.error);
  }
  if (!key) return failAll('未配置高德 Web 服务 Key');

  const decode = async (address, label) => {
    if (!address) return null;
    try {
      return { point: await geocode(address, { key, city: DEFAULT_CITY, signal, timeoutMs }), error: null };
    } catch (error) {
      return { point: null, error: `${label}地址定位失败：${error?.message ?? String(error)}` };
    }
  };
  const [originGeo, destinationGeo] = await Promise.all([
    decode(commute.origin, '现住址'),
    decode(commute.destination, '公司'),
  ]);
  if (originGeo?.point) {
    report.originAddress = originGeo.point.formattedAddress;
    report.originPoint = originGeo.point.location;
  } else if (originGeo?.error) {
    report.originError = originGeo.error;
  }
  if (destinationGeo?.point) {
    report.destinationAddress = destinationGeo.point.formattedAddress;
    report.destinationPoint = destinationGeo.point.location;
  } else if (destinationGeo?.error) {
    report.destinationError = destinationGeo.error;
  }

  const anchorGeo = anchor === 'home' ? originGeo : destinationGeo;
  if (!anchorGeo?.point) {
    report.error = anchor === 'home'
      ? (report.originError ?? '高德未能定位现住址')
      : (report.destinationError ?? '高德未能定位公司地址');
    return failAll(report.error);
  }

  const targets = [];
  if (originGeo?.point) targets.push({ anchor: 'home', point: originGeo.point.location, label: '到现住址' });
  if (destinationGeo?.point) targets.push({ anchor: 'work', point: destinationGeo.point.location, label: '到公司' });
  const optionalMissing = [];
  if (commute.origin && !originGeo?.point) optionalMissing.push(report.originError ?? '高德未能定位现住址');
  if (commute.destination && !destinationGeo?.point) optionalMissing.push(report.destinationError ?? '高德未能定位公司地址');
  if (optionalMissing.length) report.warnings.push(...optionalMissing);

  const list = candidates.slice(0, Math.max(0, maxCandidates));
  report.skippedForBudget = Math.max(0, candidates.length - list.length);
  const uniqueAddresses = new Map();
  for (const candidate of list) {
    const listing = candidate.listing;
    const direct = candidatePoint(listing);
    if (direct) {
      candidate._commuteCandidatePoint = direct;
      continue;
    }
    const query = listingGeocodeQuery(listing);
    if (!query) {
      candidate._commuteCandidatePoint = null;
      candidate._commuteLocationError = '房源缺少可用于定位的地址';
      continue;
    }
    candidate._commuteAddress = query;
    if (!uniqueAddresses.has(query)) uniqueAddresses.set(query, null);
  }

  const addressList = [...uniqueAddresses.keys()];
  const geoResults = await mapPool(addressList, concurrency, async (address) => {
    try {
      const point = await geocode(address, { key, city: DEFAULT_CITY, signal, timeoutMs });
      return { point: point.location, error: null };
    } catch (error) {
      return { point: null, error: error?.message ?? String(error) };
    }
  });
  const addressMap = new Map(addressList.map((address, index) => [address, geoResults[index]]));

  for (const candidate of list) {
    if (candidate._commuteCandidatePoint) continue;
    const geo = candidate._commuteAddress ? addressMap.get(candidate._commuteAddress) : null;
    candidate._commuteCandidatePoint = geo?.point ?? null;
    if (!candidate._commuteCandidatePoint) {
      candidate._commuteLocationError = candidate._commuteLocationError ?? geo?.error ?? '高德未能定位此房源';
    }
  }

  const modes = mode === 'both' ? ['transit', 'driving'] : [mode === 'driving' ? 'driving' : 'transit'];
  try {
    const routeResults = await mapPool(list, concurrency, async (candidate) => {
      const listingId = candidate.listing.id;
      if (!candidate._commuteCandidatePoint) {
        const message = candidate._commuteLocationError ?? '高德未能定位此房源';
        report.failures.push({ id: listingId, message });
        return { listingId, info: { message } };
      }
      const info = {};
      const errors = [];
      for (const target of targets) {
        for (const routeMode of modes) {
          try {
            const route = routeMode === 'driving'
              ? await drivingRoute(candidate._commuteCandidatePoint, target.point, { key, signal, timeoutMs })
              : await transitRoute(candidate._commuteCandidatePoint, target.point, { key, city: DEFAULT_CITY, signal, timeoutMs });
            assignRoute(info, target.anchor, routeMode, route);
          } catch (error) {
            const message = error?.message ?? String(error);
            errors.push(`${target.label}${routeMode === 'driving' ? '驾车' : '公共交通'}：${message}`);
          }
        }
      }
      const notes = [...optionalMissing, ...errors];
      if (errors.length) report.failures.push({ id: listingId, message: errors.join('；') });
      if (notes.length) info.message = notes.join('；');
      return { listingId, info };
    });

    for (const result of routeResults) {
      byId.set(result.listingId, result.info);
      if (anchorHasRoute(result.info, anchor)) report.checked += 1;
    }
  } finally {
    for (const candidate of list) {
      delete candidate._commuteCandidatePoint;
      delete candidate._commuteAddress;
      delete candidate._commuteLocationError;
    }
  }

  return { byId, report };
}
