import {
  clean,
  decodeHtml,
  htmlAttributes,
  parseInteger,
  parseNumber,
  stripTags,
  toAbsolute,
  unique,
  uniqueBy,
} from './util.js';

export const SOURCE_DEFS = {
  ke: {
    id: 'ke',
    name: '贝壳找房',
    homepage: 'https://bj.zu.ke.com/zufang/',
  },
  fang: {
    id: 'fang',
    name: '房天下',
    homepage: 'https://zu.fang.com/bj/',
  },
  wellcee: {
    id: 'wellcee',
    name: 'Wellcee',
    homepage: 'https://www.wellcee.com/rent-apartment/beijing/list',
  },
};

export const SOURCE_IDS = Object.keys(SOURCE_DEFS);

const BASE_HEADERS = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept-language': 'zh-CN,zh;q=0.9,en;q=0.7',
  accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8',
};

const WELLCEE_CITY_ID = '15102232786514309';
const WELLCEE_PAGE_SIZE = 20;

const DISTRICT_ZH = {
  chaoyang: '朝阳区',
  haidian: '海淀区',
  changping: '昌平区',
  tongzhou: '通州区',
  daxing: '大兴区',
  fengtai: '丰台区',
  shijingshan: '石景山区',
  shunyi: '顺义区',
  dongcheng: '东城区',
  xicheng: '西城区',
  mentougou: '门头沟区',
  fangshan: '房山区',
  huairou: '怀柔区',
  miyun: '密云区',
  pinggu: '平谷区',
  yanqing: '延庆区',
};

const WELLCEE_TAG_ZH = {
  'metro nearby': '近地铁',
  'amenities nearby': '生活便利',
  sublet: '转租',
  'south-facing': '朝南',
  studio: '开间',
  'high quality landlord': '高素质房东',
  '带地暖': '有地暖',
  '高素质房东': '高素质房东',
};

function combinedSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function looksLikeBlockPage(html) {
  const head = String(html).slice(0, 15000);
  return (
    /callback\.(?:58|ganji)\.com\/antibot|antibot\/verifycode|人机验证|访问验证|安全验证|验证码/i.test(head) &&
    !/content__list--item--title|class=["'][^"']*houseList/.test(html)
  );
}

export async function fetchText(url, { signal, timeoutMs = 20_000, headers = {} } = {}) {
  const response = await fetch(url, {
    headers: { ...BASE_HEADERS, ...headers },
    signal: combinedSignal(signal, timeoutMs),
    redirect: 'follow',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
  if (looksLikeBlockPage(text)) throw new Error('来源返回了验证码或反爬验证页（未绕过）');
  return text;
}

export function kePageUrl(page = 1) {
  return page <= 1 ? 'https://bj.zu.ke.com/zufang/' : `https://bj.zu.ke.com/zufang/pg${page}/`;
}

export function fangPageUrl(page = 1) {
  return page <= 1 ? 'https://zu.fang.com/bj/' : `https://zu.fang.com/bj/house/i3${page}/`;
}

function parseLayout(text) {
  const match = String(text ?? '').match(/(\d+)\s*室(?:\s*(\d+)\s*厅)?(?:\s*(\d+)\s*卫)?/);
  if (!match) return {};
  return {
    layout: clean(match[0]),
    bedrooms: Number(match[1]),
    livingRooms: match[2] ? Number(match[2]) : null,
    bathrooms: match[3] ? Number(match[3]) : null,
  };
}

function parseArea(text) {
  const match = String(text ?? '').match(/(\d+(?:\.\d+)?)\s*(?:㎡|m²|m2|平米)/i);
  return match ? Number(match[1]) : null;
}

function normalizeFloor(value) {
  const text = clean(value);
  if (!text) return null;
  return text
    .replace(/\s*[（(]\s*/g, '（')
    .replace(/\s*[）)]\s*/g, '）')
    .replace(/\s*[／/]\s*/g, '/');
}

function rentTypeFrom(text) {
  const value = String(text ?? '');
  if (/合租|单间|主卧|次卧/.test(value)) return '合租';
  if (/整租|整房|整套/.test(value)) return '整租';
  return null;
}

function firstImage(block) {
  for (const tag of block.match(/<img\b[^>]*>/gi) ?? []) {
    const attrs = htmlAttributes(tag);
    const candidate = attrs['data-src'] || attrs['data-original'] || attrs['data-lazy-src'] || attrs.src;
    if (candidate && !candidate.startsWith('data:') && !/loading|placeholder|default\/250/i.test(candidate)) {
      return toAbsolute(candidate, 'https://bj.zu.ke.com/');
    }
  }
  return null;
}

function normalizeSourceListing(listing) {
  return {
    bedrooms: null,
    bathrooms: null,
    livingRooms: null,
    area: null,
    rentType: null,
    orientation: null,
    floor: null,
    district: null,
    businessArea: null,
    community: null,
    tags: [],
    images: [],
    latitude: null,
    longitude: null,
    publishedAt: null,
    deposit: null,
    description: null,
    ...listing,
  };
}

export function parseKeList(html, page = 1) {
  const starts = [];
  const opener = /<div\b[^>]*\bclass=["'][^"']*\bcontent__list--item(?![-\w])[^"']*["'][^>]*>/gi;
  for (const match of html.matchAll(opener)) {
    starts.push({ start: match.index, openEnd: opener.lastIndex, openTag: match[0] });
  }
  const items = [];
  let total = null;
  for (let index = 0; index < starts.length; index += 1) {
    const entry = starts[index];
    const block = html.slice(entry.start, starts[index + 1]?.start ?? html.length);
    const openAttrs = htmlAttributes(entry.openTag);
    if (total === null && openAttrs['data-total']) total = parseInteger(openAttrs['data-total']);

    const titleBlock = block.match(
      /<p\b[^>]*class=["'][^"']*content__list--item--title[^"']*["'][^>]*>([\s\S]*?)<\/p>/i,
    )?.[1];
    const titleAnchor = titleBlock?.match(/<a\b[^>]*>([\s\S]*?)<\/a>/i);
    const title = clean(stripTags(titleAnchor?.[1] ?? titleBlock ?? ''));
    if (!title) continue;
    const anchorTag = titleBlock?.match(/<a\b[^>]*>/i)?.[0] ?? '';
    const asideTag = block.match(/<a\b[^>]*content__list--item--aside[^>]*>/i)?.[0] ?? '';
    const href = htmlAttributes(anchorTag).href || htmlAttributes(asideTag).href;
    const sourceUrl = toAbsolute(href, 'https://bj.zu.ke.com/');
    if (!sourceUrl) continue;

    const houseCode =
      openAttrs['data-house_code'] ||
      href?.match(/\/(?:zufang|apartment)\/([^/?#]+?)\.html/i)?.[1] ||
      href;
    const id = `ke:${houseCode}`;

    const desBlock = block.match(
      /<p\b[^>]*class=["'][^"']*content__list--item--des[^"']*["'][^>]*>([\s\S]*?)<\/p>/i,
    )?.[1];
    const desText = stripTags(desBlock ?? '');
    const parts = desText
      .split('/')
      .map((part) => clean(part))
      .filter(Boolean);
    // Regular listings start the description with "区-商圈-小区" anchor links. Some apartment
    // listings (e.g. 冠寓/乐乎) instead begin with availability text such as "仅剩2间" and expose
    // no location in this block. That availability text must never become a fake district/community.
    const locationParts = (parts[0] ?? '').split(/\s*-\s*/).map((part) => clean(part)).filter(Boolean);
    const hasLocation = /^.+?(?:区|县)$/.test(locationParts[0] ?? '');
    const [district = null, businessArea = null, ...restCommunity] = hasLocation ? locationParts : [null, null];
    let community = hasLocation ? (restCommunity.join('-') || locationParts[0] || null) : null;
    let area = null;
    let orientation = null;
    let floor = null;
    let layout = null;
    for (const part of parts.slice(1)) {
      if (area === null) {
        const candidate = parseArea(part);
        if (candidate !== null) {
          area = candidate;
          continue;
        }
      }
      if (part.includes('楼层') || /^(?:低|中|高|顶|底)层/.test(part)) {
        floor = normalizeFloor(part);
        continue;
      }
      if (/\d+\s*室/.test(part)) {
        layout = part;
        continue;
      }
      if (/^[东南西北]{1,2}(\s*[东南西北]{1,2})*$/.test(part.replace(/朝/g, ''))) {
        orientation = part.replace(/^朝/, '');
      }
    }
    if (!layout && desText.match(/(\d+\s*室[^/\s]*)/)) layout = desText.match(/(\d+\s*室[^/\s]*)/)?.[1] ?? null;
    if (area === null) area = parseArea(desText);
    if (!orientation) {
      const candidate = parts.slice(1).find((part) => /^[东南西北\s]{1,4}$/.test(part));
      if (candidate) orientation = clean(candidate);
    }

    const price = parseInteger(
      block.match(/<span\b[^>]*content__list--item-price[^>]*>[\s\S]*?<em[^>]*>([\s\S]*?)<\/em>/i)?.[1],
    );
    const tags = [];
    for (const match of block.matchAll(
      /<i\b[^>]*class=["'][^"']*content__item__tag[^"']*["'][^>]*>([\s\S]*?)<\/i>/gi,
    )) {
      const value = clean(stripTags(match[1]));
      if (value) tags.push(value);
    }

    const layoutInfo = parseLayout(layout ?? desText);
    const listing = normalizeSourceListing({
      id,
      source: 'ke',
      sourceName: SOURCE_DEFS.ke.name,
      sourceUrl,
      title,
      rent: Number.isFinite(price) ? price : null,
      rentType: rentTypeFrom(`${title} ${layout ?? ''}`),
      district,
      businessArea,
      community,
      area,
      orientation,
      floor,
      ...layoutInfo,
      tags: unique(tags),
      images: [firstImage(block)].filter(Boolean),
      fetchedAt: new Date().toISOString(),
    });
    items.push(listing);
  }
  return { listings: uniqueBy(items, (item) => item.id), total, page };
}

export async function fetchKePage(page = 1, options = {}) {
  const html = await fetchText(kePageUrl(page), options);
  return parseKeList(html, page);
}

function parseLdJson(html) {
  const result = [];
  for (const match of String(html).matchAll(
    /<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
  )) {
    try {
      const parsed = JSON.parse(match[1].trim());
      if (Array.isArray(parsed)) result.push(...parsed);
      else result.push(parsed);
    } catch {
      // A broken JSON-LD block is optional enrichment; the HTML card is still usable.
    }
  }
  return result;
}

function fangLdItems(html) {
  const byId = new Map();
  let total = null;
  for (const data of parseLdJson(html)) {
    if (data?.['@type'] !== 'ItemList') continue;
    total = parseInteger(data.numberOfItems) ?? total;
    for (const entry of data.itemListElement ?? []) {
      const item = entry?.item ?? entry;
      if (!item?.url) continue;
      const id = item.url.match(/chuzu\/\d+_(\d+)_/i)?.[1] ?? item.url;
      const props = {};
      for (const property of item.additionalProperty ?? []) {
        if (property?.name && property?.value !== undefined) props[property.name] = property.value;
      }
      byId.set(String(id), {
        name: item.name,
        description: item.description,
        image: item.image,
        url: item.url,
        price: parseInteger(item.offers?.price),
        props,
      });
    }
  }
  return { byId, total };
}

export function parseFangList(html, page = 1) {
  const ld = fangLdItems(html);
  const items = [];
  const cardOpen = /<dl\b[^>]*>/gi;
  let total = ld.total;
  for (const match of html.matchAll(cardOpen)) {
    const attrs = htmlAttributes(match[0]);
    const classes = (attrs.class ?? '').split(/\s+/);
    if (!classes.includes('list') || classes.includes('search-list')) continue;
    const end = html.indexOf('</dl>', match.index + match[0].length);
    if (end < 0) continue;
    const block = html.slice(match.index, end + 5);
    const titleBlock = block.match(/<p\b[^>]*class=["'][^"']*\btitle\b[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    const titleTag = titleBlock.match(/<a\b[^>]*>/i)?.[0] ?? '';
    const titleAttr = htmlAttributes(titleTag);
    const title = clean(decodeHtml(titleAttr.title || stripTags(titleTag) || stripTags(titleBlock)));
    if (!title) continue;
    const linkHref = titleAttr.href || block.match(/<a\b[^>]*href=["']([^"']*chuzu[^"']*)["']/i)?.[1];
    const sourceUrl = toAbsolute(linkHref, 'https://zu.fang.com/');
    if (!sourceUrl) continue;
    const idValue =
      sourceUrl.match(/chuzu\/\d+_(\d+)_/i)?.[1] || attrs['data-houseid'] || sourceUrl.match(/(\d+)/)?.[1];
    if (!idValue) continue;
    const id = `fang:${idValue}`;
    const extra = ld.byId.get(String(idValue)) ?? {};

    const infoBlock = block.match(/<p\b[^>]*class=["'][^"']*font15[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    const infoText = stripTags(infoBlock);
    const infoParts = infoText.split(/\s*[|｜]\s*/).map(clean).filter(Boolean);
    let rentType = null;
    let layoutText = null;
    let area = null;
    let orientation = null;
    for (const part of infoParts) {
      if (/^(整租|合租)/.test(part)) rentType = part.match(/^(整租|合租)/)?.[1] ?? rentType;
      if (!layoutText && /\d+\s*室/.test(part)) layoutText = part;
      if (area === null && part.includes('㎡')) area = parseArea(part);
      if (!orientation && part.includes('朝')) orientation = part.replace(/^朝/, '').trim();
    }
    rentType = extra.props?.['租赁方式'] || rentType || rentTypeFrom(title);
    layoutText = extra.props?.['户型'] || layoutText || extra.description || '';
    area = area ?? parseArea(extra.props?.['面积'] ?? '') ?? parseArea(extra.description ?? '');
    orientation = orientation ?? (clean(extra.props?.['朝向'] ?? '').replace(/^朝/, '') || null);
    const floor = normalizeFloor(extra.props?.['楼层'] ?? '') || null;

    const locationBlock =
      block.match(/<p\b[^>]*class=["'][^"']*gray6\s+mt12[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1] ?? '';
    let locationParts = [...locationBlock.matchAll(/<span\b[^>]*>([\s\S]*?)<\/span>/gi)].map((m) =>
      clean(stripTags(m[1])),
    );
    if (!locationParts.length) locationParts = stripTags(locationBlock).split(/\s*-\s*/).map(clean);
    locationParts = locationParts.filter(Boolean);
    const [district = null, businessArea = null, ...communityParts] = locationParts;
    const community = communityParts.join('-') || extra.props?.['小区'] || null;

    const tags = [];
    for (const tagMatch of block.matchAll(/<span\b[^>]*class=["'][^"']*\bnote\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/gi)) {
      const value = clean(stripTags(tagMatch[1]));
      if (value) tags.push(value);
    }
    if (extra.props?.['标签']) {
      for (const tag of String(extra.props['标签']).split(/[、,，]/)) {
        const value = clean(tag);
        if (value) tags.push(value);
      }
    }

    const priceTag = block.match(/<span\b[^>]*\bclass=["'][^"']*\bprice\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i);
    const rent = parseInteger(stripTags(priceTag?.[1] ?? '')) ?? extra.price ?? null;
    let image = null;
    for (const imgTag of block.match(/<img\b[^>]*>/gi) ?? []) {
      const imgAttrs = htmlAttributes(imgTag);
      const candidate = imgAttrs['data-original'] || imgAttrs['data-src'] || imgAttrs['data-lazy-src'] || imgAttrs.src;
      if (candidate && !candidate.startsWith('data:') && !/loading|placeholder/i.test(candidate)) {
        image = toAbsolute(candidate, 'https://zu.fang.com/');
        break;
      }
    }
    if (!image && extra.image) image = toAbsolute(extra.image, 'https://zu.fang.com/');

    const layoutInfo = parseLayout(layoutText);
    const listing = normalizeSourceListing({
      id,
      source: 'fang',
      sourceName: SOURCE_DEFS.fang.name,
      sourceUrl,
      title,
      rent,
      rentType,
      district,
      businessArea,
      community,
      area,
      orientation,
      floor,
      ...layoutInfo,
      tags: unique(tags),
      images: [image].filter(Boolean),
      description: extra.description ?? null,
      fetchedAt: new Date().toISOString(),
    });
    items.push(listing);
  }
  if (total === null) {
    const match = html.match(/共\s*([\d,]+)\s*套/);
    total = match ? parseInteger(match[1]) : null;
  }
  return { listings: uniqueBy(items, (item) => item.id), total, page };
}

export async function fetchFangPage(page = 1, options = {}) {
  const html = await fetchText(fangPageUrl(page), options);
  return parseFangList(html, page);
}

function zhDistrict(region, fallback = null) {
  const value = clean(region);
  if (!value) return fallback;
  if (/[市区县]$/.test(value)) return value;
  const chineseMatch = Object.values(DISTRICT_ZH).find(
    (district) => district.replace(/[区县]$/, '') === value,
  );
  if (chineseMatch) return chineseMatch;
  return DISTRICT_ZH[value.toLowerCase()] ?? fallback;
}

function normalizeWellceeTag(tag) {
  const original = clean(tag);
  if (!original) return '';
  const mapped = WELLCEE_TAG_ZH[original.toLowerCase()];
  if (mapped) return mapped;
  if (/[\u4e00-\u9fff]/.test(original)) return original;
  return original
    .toLowerCase()
    .split(/\s+/)
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(' ');
}

function wellceeRent(item) {
  const match = String(item.rent ?? '').replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  return match ? Math.round(Number(match[1])) : null;
}

export function parseWellceeApi(json, page = 1) {
  const data = json?.data ?? {};
  const items = Array.isArray(data.list) ? data.list : [];
  const listings = items.map((item) => {
    const district = zhDistrict(item.district);
    const address = clean(item.address);
    const community = address.replace(/^[A-Za-z][A-Za-z\s-]*\s+/, '').trim() || null;
    const tags = unique((item.tags ?? []).map(normalizeWellceeTag).filter(Boolean));
    return normalizeSourceListing({
      id: `wellcee:${item.id}`,
      source: 'wellcee',
      sourceName: SOURCE_DEFS.wellcee.name,
      sourceUrl: `https://www.wellcee.com/cn/rent-apartment/${item.id}`,
      title: address || community || `Wellcee 房源 ${item.id}`,
      rent: wellceeRent(item),
      district,
      community,
      tags,
      images: (item.imgs ?? []).map((url) => toAbsolute(url, 'https://www.wellcee.com/')).filter(Boolean),
      latitude: Number.isFinite(Number(item.latitude)) ? Number(item.latitude) : null,
      longitude: Number.isFinite(Number(item.longitude)) ? Number(item.longitude) : null,
      fetchedAt: new Date().toISOString(),
    });
  });
  return {
    listings: uniqueBy(listings, (item) => item.id),
    total: parseInteger(data.total),
    page,
    pageSize: parseInteger(data.pageSize) ?? WELLCEE_PAGE_SIZE,
  };
}

export async function fetchWellceePage(page = 1, { signal, timeoutMs = 20_000 } = {}) {
  const body = {
    districtIds: [],
    subways: [],
    subwayStationIds: [],
    businessIds: [],
    rentTypeIds: [],
    timeTypeIds: [],
    tagTypeIds: [],
    bedroom: [],
    price: [],
    recommend: true,
    cityId: WELLCEE_CITY_ID,
    lang: 'cn',
    pageNum: page,
  };
  let response;
  try {
    response = await fetch('https://www.wellcee.com/api/v3/frontend/house/get', {
      method: 'POST',
      headers: {
        ...BASE_HEADERS,
        accept: 'application/json, text/plain, */*',
        'content-type': 'application/json',
        origin: 'https://www.wellcee.com',
        referer: 'https://www.wellcee.com/rent-apartment/beijing/list',
      },
      body: JSON.stringify(body),
      signal: combinedSignal(signal, timeoutMs),
    });
  } catch (error) {
    throw error;
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const json = await response.json();
  if (json?.code !== 200 || !json.data) {
    throw new Error(`Wellcee API 返回异常（code=${json?.code ?? '?'}）`);
  }
  return parseWellceeApi(json, page);
}

export function parseWellceeDetail(html, existing = null) {
  const data = parseLdJson(html).find((entry) => entry?.['@type'] === 'RealEstateListing');
  if (!data) throw new Error('Wellcee 详情页没有可解析的房源结构');
  const text = stripTags(html);
  const typeMatch = text.match(/类型\s*(整租|合租)\s*\/\s*([^\s]+)/);
  const depositMatch = text.match(/押金\s*([\d,]+)\s*RMB/i);
  const floorMatch = text.match(/楼层\s*([0-9]+|低楼层|中楼层|高楼层|顶层|底层)/);
  const visibleAreaMatch = text.match(/面积\s*(\d+(?:\.\d+)?)\s*(?:㎡|m²|m2|平米)/i);
  const address = data.address ?? {};
  const region = zhDistrict(address.addressRegion ?? '', null);
  const community = clean(address.streetAddress || data.name || existing?.community || '');
  const rentType = typeMatch?.[1] ?? existing?.rentType ?? null;
  const rent = parseInteger(data.offers?.price) ?? existing?.rent ?? null;
  const area =
    (visibleAreaMatch ? Number(visibleAreaMatch[1]) : null) ??
    parseNumber(data.floorSize?.value) ??
    existing?.area ??
    null;
  const amenities = (data.amenityFeature ?? [])
    .filter((entry) => entry?.value !== false)
    .map((entry) => clean(entry?.name))
    .filter(Boolean);
  const baseTags = existing?.tags ?? [];
  const tags = unique([...baseTags, ...amenities]);
  const images = (Array.isArray(data.image) ? data.image : [data.image])
    .map((url) => toAbsolute(url, 'https://www.wellcee.com/'))
    .filter(Boolean);
  const id = existing?.id ?? `wellcee:${clean(data.url).match(/(\d+)\/?$/)?.[1] ?? ''}`;
  const titleName = clean(data.name || community);
  const title = titleName ? `${rentType ? `${rentType}·` : ''}${titleName}` : (existing?.title ?? 'Wellcee 房源');
  const priceNote = typeMatch?.[2] ? (typeMatch[2] === '长租' ? '长租' : typeMatch[2]) : null;
  return normalizeSourceListing({
    ...(existing ?? {}),
    id,
    source: 'wellcee',
    sourceName: SOURCE_DEFS.wellcee.name,
    sourceUrl: existing?.sourceUrl ?? `https://www.wellcee.com/cn/rent-apartment/${id.split(':')[1]}`,
    title,
    rent,
    rentType,
    bedrooms: parseInteger(data.numberOfRooms) ?? existing?.bedrooms ?? null,
    bathrooms: parseInteger(data.numberOfBathroomsTotal) ?? existing?.bathrooms ?? null,
    layout:
      data.numberOfRooms != null
        ? `${data.numberOfRooms}室${data.numberOfBathroomsTotal != null ? `${data.numberOfBathroomsTotal}卫` : ''}`
        : (existing?.layout ?? null),
    area,
    orientation: existing?.orientation ?? (tags.includes('朝南') ? '朝南' : null),
    floor: floorMatch ? normalizeFloor(floorMatch[1]) : (existing?.floor ?? null),
    district: region ?? existing?.district ?? null,
    community: community || existing?.community || null,
    tags: [...tags, ...(priceNote ? [priceNote] : [])],
    images: images.length ? images : (existing?.images ?? []),
    latitude: Number.isFinite(Number(data.geo?.latitude)) ? Number(data.geo.latitude) : (existing?.latitude ?? null),
    longitude: Number.isFinite(Number(data.geo?.longitude)) ? Number(data.geo.longitude) : (existing?.longitude ?? null),
    publishedAt: data.datePosted ?? existing?.publishedAt ?? null,
    description: data.description ?? existing?.description ?? null,
    deposit: depositMatch ? parseInteger(depositMatch[1]) : (existing?.deposit ?? null),
    fetchedAt: new Date().toISOString(),
  });
}

export async function fetchWellceeDetail(id, existing = null, { signal, timeoutMs = 20_000 } = {}) {
  const numericId = String(id).replace(/^wellcee:/, '');
  const url = `https://www.wellcee.com/cn/rent-apartment/${numericId}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { ...BASE_HEADERS, referer: 'https://www.wellcee.com/rent-apartment/beijing/list' },
      signal: combinedSignal(signal, timeoutMs),
      redirect: 'follow',
    });
  } catch (error) {
    throw error;
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  return parseWellceeDetail(html, existing);
}

export async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

export async function searchSource(source, { startPage = 1, pagesPerSource = 2, signal } = {}) {
  const pages = Array.from({ length: pagesPerSource }, (_, index) => startPage + index);
  const pageResults = [];
  let firstError = null;
  for (const page of pages) {
    try {
      let result;
      if (source === 'ke') result = await fetchKePage(page, { signal });
      else if (source === 'fang') result = await fetchFangPage(page, { signal });
      else if (source === 'wellcee') result = await fetchWellceePage(page, { signal });
      else throw new Error(`未知来源：${source}`);
      pageResults.push(result);
    } catch (error) {
      firstError ??= error;
    }
  }
  let listings = pageResults.flatMap((result) => result.listings);
  const report = {
    id: source,
    name: SOURCE_DEFS[source]?.name ?? source,
    homepage: SOURCE_DEFS[source]?.homepage ?? null,
    pagesRequested: pages.length,
    pagesOk: pageResults.length,
    pages: pageResults.map((result) => result.page),
    fetched: listings.length,
    totalReported: pageResults.find((result) => Number.isFinite(result.total))?.total ?? null,
    ok: pageResults.length > 0,
    error: firstError ? firstError.message || String(firstError) : null,
    detailsEnriched: 0,
    detailsFailed: 0,
  };
  if (source === 'wellcee' && listings.length) {
    let failed = 0;
    let enriched = 0;
    const detailed = await mapWithConcurrency(listings, 5, async (listing) => {
      try {
        const result = await fetchWellceeDetail(listing.id, listing, { signal });
        enriched += 1;
        return result;
      } catch {
        failed += 1;
        return listing;
      }
    });
    report.detailsEnriched = enriched;
    report.detailsFailed = failed;
    listings = detailed;
    if (!enriched && failed) {
      report.error = report.error ?? 'Wellcee 详情补全失败，部分字段保持未知';
    }
  }
  return { listings, report };
}
