import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  parseKeList,
  parseFangList,
  parseWellceeApi,
  parseWellceeDetail,
} from '../lib/sources.js';
import {
  emptyCriteria,
  applyCriteriaPatch,
  hasSearchSignal,
  summarizeCriteria,
  criteriaWarnings,
} from '../lib/criteria.js';
import {
  deriveFeatures,
  evaluateCandidate,
  rankCandidates,
  publicRank,
} from '../lib/scoring.js';
import { RentalService } from '../lib/service.js';
import { RENTAL_TOOL_NAMES } from '../lib/tools.js';
import { lookupCommute } from '../lib/amap.js';
import { estimateCommute, clearPublicGeocodeCache } from '../lib/free-commute.js';
import { OPENING_MESSAGE } from '../lib/opening.js';
import {
  apply,
  inject,
  name,
  RENTAL_SKILL_NAME,
} from '../index.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function fixture(name) {
  return readFileSync(join(ROOT, 'tests', 'fixtures', name), 'utf8');
}

function makeListing(overrides = {}) {
  return {
    id: 'ke:test',
    source: 'ke',
    sourceName: '贝壳找房',
    sourceUrl: 'https://bj.zu.ke.com/zufang/TEST.html',
    title: '整租·望京花园 2室1厅 南',
    rent: 5000,
    rentType: '整租',
    layout: '2室1厅1卫',
    bedrooms: 2,
    bathrooms: 1,
    livingRooms: 1,
    area: 70,
    orientation: '南',
    floor: '中楼层（共6层）',
    district: '朝阳区',
    businessArea: '望京',
    community: '望京花园',
    tags: ['近地铁', '有电梯'],
    description: '采光好，交通方便。',
    images: ['https://img.example.test/a.jpg'],
    latitude: null,
    longitude: null,
    publishedAt: null,
    deposit: null,
    fetchedAt: new Date().toISOString(),
    ...overrides,
  };
}

function sourceMock(lists) {
  const calls = [];
  const fn = async (sourceId, { pagesPerSource } = {}) => {
    calls.push(sourceId);
    const listings = structuredClone(lists[sourceId] ?? []);
    return {
      listings,
      report: {
        pagesRequested: pagesPerSource ?? 1,
        pagesOk: pagesPerSource ?? 1,
        fetched: listings.length,
      },
    };
  };
  fn.calls = calls;
  return fn;
}

test('sample parsers return structurally usable listings', () => {
  const ke = parseKeList(fixture('sample_ke.html'), 1);
  assert.equal(ke.listings.length, 30);
  assert.ok(ke.total > 90000);
  assert.ok(ke.listings.every((l) => l.id.startsWith('ke:') && l.rent > 0 && l.sourceUrl.startsWith('https://')));

  const fang = parseFangList(fixture('sample_fang.html'), 1);
  assert.equal(fang.listings.length, 60);
  assert.ok(fang.listings.every((l) => l.id.startsWith('fang:') && l.rent > 0));
  assert.ok(fang.listings.some((l) => l.description));

  const wd = parseWellceeDetail(fixture('sample_wellcee_detail.html'), null);
  assert.equal(wd.rent, 2000);
  assert.equal(wd.deposit, 2000);
  assert.equal(wd.district, '昌平区');
  assert.ok(wd.images.length >= 1);

  const wa = parseWellceeApi({
    data: {
      list: [{
        id: '12345',
        district: 'Chaoyang',
        address: 'Chaoyang 望京花园',
        rent: '3,500 RMB/月',
        tags: ['South-Facing', 'Metro Nearby', '独立卫生间'],
        imgs: ['/sample.jpg'],
        latitude: '40.1',
        longitude: '116.2',
      }],
      total: 1,
      pageNum: 1,
      pageSize: 20,
    },
  }, 1);
  assert.equal(wa.listings.length, 1);
  assert.equal(wa.listings[0].rent, 3500);
  assert.ok(wa.listings[0].images[0].startsWith('https://'));
  assert.ok(wa.listings[0].tags.includes('朝南'));
  assert.ok(wa.listings[0].tags.includes('近地铁'));
});

test('criteria patch merges, clears, and infers primary type', () => {
  const c = applyCriteriaPatch(emptyCriteria(), {
    budgetMin: '2,000',
    budgetMax: 3500,
    districts: '朝阳、海淀',
    rentType: '合租',
    mustHave: '近地铁,独立卫浴',
    preferred: ['朝南'],
    primaryType: '合租单间',
    commute: { destination: '国贸', mode: '公交', maxMinutes: 45 },
  });
  assert.equal(c.budgetMin, 2000);
  assert.equal(c.budgetMax, 3500);
  assert.deepEqual(c.districts, ['朝阳', '海淀']);
  assert.equal(c.rentType, '合租');
  assert.deepEqual(c.imageNeeds, ['private_bathroom']);
  assert.equal(c.primaryType, 'shared');
  assert.equal(c.commute.mode, 'transit');
  assert.equal(c.commute.maxMinutes, 45);
  assert.equal(c.commute.anchor, 'work');
  assert.equal(hasSearchSignal(c), true);
  assert.match(summarizeCriteria(c), /合租单间/);

  const homeOnly = applyCriteriaPatch(emptyCriteria(), { commute: { origin: '望京花园', mode: 'both', maxMinutes: 30 } });
  assert.equal(homeOnly.commute.anchor, 'home');
  assert.equal(homeOnly.primaryType, 'commute');
  assert.match(summarizeCriteria(homeOnly), /现住址：望京花园/);
  assert.match(summarizeCriteria(homeOnly), /在现住址附近找/);

  const cleared = applyCriteriaPatch(c, {
    budgetMax: null,
    districts: [],
    mustHave: [],
    imageNeeds: [],
    commute: null,
    primaryType: null,
  });
  assert.equal(cleared.budgetMax, null);
  assert.deepEqual(cleared.districts, []);
  assert.deepEqual(cleared.mustHave, []);
  assert.deepEqual(cleared.imageNeeds, []);
  assert.equal(cleared.commute, null);
  assert.equal(cleared.primaryType, 'shared');

  const inferred = applyCriteriaPatch(emptyCriteria(), { rentType: '合租' });
  assert.equal(inferred.primaryType, 'shared');
  assert.equal(hasSearchSignal(emptyCriteria()), false);
  assert.ok(criteriaWarnings(applyCriteriaPatch(emptyCriteria(), { budgetMin: 5000, budgetMax: 3000 })).length >= 1);
});

test('scoring applies hard filters and keeps internal scores out of public output', () => {
  const criteria = applyCriteriaPatch(emptyCriteria(), {
    budgetMax: 6000,
    districts: ['朝阳'],
    primaryType: 'value',
    preferred: ['朝南'],
  });
  const l1 = makeListing();
  const l2 = makeListing({ id: 'ke:test2', rent: 5500, area: 90, orientation: '北' });
  const l3 = makeListing({ id: 'ke:test3', rent: 7500 });
  const e1 = evaluateCandidate(l1, criteria);
  const e2 = evaluateCandidate(l2, criteria);
  const e3 = evaluateCandidate(l3, criteria);
  assert.equal(e1.excluded, false);
  assert.equal(e1.features.south, true);
  assert.equal(e3.excluded, true);
  assert.match(e3.reason, /超过预算/);
  const ranked = rankCandidates([
    { ...e1, listing: l1, cautions: e1.cautions ?? [] },
    { ...e2, listing: l2, cautions: e2.cautions ?? [] },
  ], criteria);
  assert.equal(ranked.length, 2);
  assert.ok(ranked.every((candidate) => typeof candidate.score === 'number'));
  const pub = publicRank(ranked[0]);
  assert.equal(pub.id, l1.id);
  assert.ok(!('score' in pub));
  assert.ok(!('value' in pub));
  assert.equal(pub.features.south, true);
  assert.equal(deriveFeatures(l1).elevator, true);

  const noShared = applyCriteriaPatch(criteria, { mustNotHave: ['合租'] });
  assert.equal(evaluateCandidate(makeListing({ rentType: '合租' }), noShared).excluded, true);
});

test('service reuses the pool, returns exactly the public card fields, and supports new batches', async () => {
  const lists = {
    ke: [makeListing({ id: 'ke:1', rent: 4000 })],
    fang: [makeListing({ id: 'fang:1', source: 'fang', sourceName: '房天下', rent: 4100, sourceUrl: 'https://zu.fang.com/1.htm' })],
    wellcee: [makeListing({ id: 'wellcee:1', source: 'wellcee', sourceName: 'Wellcee', rent: 4200, sourceUrl: 'https://www.wellcee.com/cn/rent-apartment/1' })],
  };
  const mock = sourceMock(lists);
  const fakeFetchImage = async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg', bytes: 3 });
  const service = new RentalService({ searchSourceFn: mock, fetchImageFn: fakeFetchImage });
  const first = await service.search('session-a', {
    criteria: { budgetMax: 6000, districts: ['朝阳区'], primaryType: 'value' },
    pagesPerSource: 1,
  }, {
    saveImage: async (input) => ({ attachmentId: 'cover', mediaType: input.mediaType, bytes: input.data.length, width: 100, height: 80 }),
  });
  assert.equal(first.status, 'ok');
  assert.equal(first.dataMode, 'fresh');
  assert.equal(first.results.length, 3);
  for (const item of first.results) {
    assert.ok(item.listingId);
    assert.equal(item.url, item.sourceUrl);
    assert.ok(Array.isArray(item.keyTags) && item.keyTags.length >= 3);
    assert.equal(item.keyTags[0], `${item.rent.toLocaleString('en-US')} 元/月`);
  }
  const serialized = JSON.stringify(first.results);
  assert.ok(!serialized.includes('"score"'));
  assert.ok(!serialized.includes('valueNorm'));
  assert.ok(first.results.every((item) => item.imageAttachment?.attachmentId === 'cover'));
  assert.equal(mock.calls.length, 3);

  const second = await service.search('session-a', {});
  assert.equal(second.dataMode, 'cached');
  assert.equal(mock.calls.length, 3);
  assert.equal(second.fetchedAt, first.fetchedAt);
  assert.equal(second.results.length, 3);
  assert.ok(second.results.every((item) => item.previouslyShown === true));

  const batched = new RentalService({ searchSourceFn: mock, shortlistLimit: 1 });
  const b1 = await batched.search('session-b', {
    criteria: { budgetMax: 6000, districts: ['朝阳区'], primaryType: 'value' },
    pagesPerSource: 1,
  });
  assert.equal(b1.results.length, 1);
  const firstId = b1.results[0].listingId;
  const b2 = await batched.search('session-b', { newBatch: true });
  assert.equal(b2.results.length, 1);
  assert.notEqual(b2.results[0].listingId, firstId);
  assert.equal(b2.results[0].previouslyShown, false);
});

test('image inspection gates presentation and a visible finding releases it', async () => {
  const listing = makeListing({
    id: 'ke:image',
    title: '整租·测试小区 1室',
    tags: [],
    description: '近地铁。',
    images: ['https://img.example.test/room.jpg'],
  });
  const mock = sourceMock({ ke: [listing], fang: [], wellcee: [] });
  const service = new RentalService({
    searchSourceFn: mock,
    fetchImageFn: async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg', bytes: 3 }),
  });
  const criteria = {
    budgetMax: 6000,
    districts: ['朝阳区'],
    mustHave: ['有客厅'],
    primaryType: 'value',
  };
  const before = await service.search('session-image', { criteria, pagesPerSource: 1 });
  assert.equal(before.status, 'ok');
  assert.equal(before.presentationReady, false);
  assert.equal(before.inspectionQueue.length, 1);
  assert.equal(before.inspectionQueue[0].listingId, 'ke:image');
  assert.deepEqual(before.inspectionQueue[0].aspects, ['living_room']);

  let savedInput = null;
  const inspected = await service.inspectImages('session-image', {
    listingId: 'ke:image',
    limit: 1,
  }, {
    saveImage: async (input) => {
      savedInput = input;
      return { attachmentId: 'att-1', mediaType: input.mediaType, bytes: input.data.length, width: 100, height: 80 };
    },
  });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.shownCount, 1);
  assert.equal(inspected.hasMore, false);
  assert.equal(inspected.images[0].attachment.attachmentId, 'att-1');
  assert.equal(savedInput.mediaType, 'image/jpeg');
  assert.match(savedInput.name, /\.jpg$/);

  const recorded = service.recordImageFinding('session-image', {
    listingId: 'ke:image',
    findings: [{
      aspect: 'living_room',
      status: 'visible',
      confidence: 'high',
      evidence: '图1：独立的沙发、茶几和电视柜区域。',
    }],
  });
  assert.equal(recorded.ok, true);
  assert.equal(recorded.recorded.length, 1);
  const after = await service.search('session-image', {}, {
    saveImage: async (input) => ({ attachmentId: 'cover-image', mediaType: input.mediaType, bytes: input.data.length, width: 100, height: 80 }),
  });
  assert.equal(after.presentationReady, true);
  assert.equal(after.results.length, 1);
  assert.equal(after.results[0].imageAttachment.attachmentId, 'cover-image');
});

test('high-confidence not_visible finding excludes a candidate; suspected finding does not', async () => {
  const listing = makeListing({
    id: 'ke:no-living',
    title: '整租·测试小区 1室',
    tags: [],
    description: '近地铁。',
  });
  const mock = sourceMock({ ke: [listing], fang: [], wellcee: [] });
  const criteria = {
    budgetMax: 6000,
    districts: ['朝阳区'],
    mustHave: ['有客厅'],
    primaryType: 'value',
  };
  const fakeFetchImage = async () => ({ data: new Uint8Array([1]), mediaType: 'image/jpeg', bytes: 1 });
  const service = new RentalService({ searchSourceFn: mock, fetchImageFn: fakeFetchImage });
  await service.search('session-exclude', { criteria, pagesPerSource: 1 });
  await service.inspectImages('session-exclude', { listingId: 'ke:no-living', limit: 1 }, {
    saveImage: async () => ({ attachmentId: 'att-2', mediaType: 'image/jpeg', bytes: 1, width: 10, height: 10 }),
  });
  service.recordImageFinding('session-exclude', {
    listingId: 'ke:no-living',
    findings: [{
      aspect: 'living_room',
      status: 'suspected',
      confidence: 'low',
      evidence: '图1只拍到卧室，没有别的照片，无法判断是否有客厅。',
    }],
  });
  const kept = await service.search('session-exclude', {});
  assert.equal(kept.presentationReady, true);
  assert.equal(kept.results.length, 1);

  const service2 = new RentalService({ searchSourceFn: mock, fetchImageFn: fakeFetchImage });
  await service2.search('session-exclude-2', { criteria, pagesPerSource: 1 });
  await service2.inspectImages('session-exclude-2', { listingId: 'ke:no-living', limit: 1 }, {
    saveImage: async () => ({ attachmentId: 'att-3', mediaType: 'image/jpeg', bytes: 1, width: 10, height: 10 }),
  });
  service2.recordImageFinding('session-exclude-2', {
    listingId: 'ke:no-living',
    findings: [{
      aspect: 'living_room',
      status: 'not_visible',
      confidence: 'high',
      evidence: '图1：整张只显示卧室床铺与衣柜，没有可辨认的客厅空间，且全屋仅此一张照片。',
    }],
  });
  const excluded = await service2.search('session-exclude-2', {});
  assert.equal(excluded.results.length, 0);
  assert.ok(excluded.diagnostics.excludedCount >= 1);
});

test('commute uses the AMap result as a hard filter when maxMinutes is set', async () => {
  const listed = makeListing({ id: 'ke:commute', rent: 4500 });
  const mock = sourceMock({ ke: [listed], fang: [], wellcee: [] });
  let received = null;
  const service = new RentalService({
    config: { amapKey: 'test-key' },
    searchSourceFn: mock,
    lookupCommuteFn: async (input) => {
      received = input;
      return {
        byId: new Map([[listed.id, {
          transitMinutes: 32,
          transitTransfers: 1,
          transitCost: 4,
          transitDistanceMeters: 6200,
          drivingMinutes: 25,
          drivingDistanceMeters: 5400,
          message: null,
        }]]),
        report: { requested: 1, checked: 1, failures: [], error: null, destinationAddress: '国贸' },
      };
    },
  });
  const result = await service.search('session-commute', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      primaryType: 'commute',
      commute: { destination: '国贸', mode: 'transit', maxMinutes: 40 },
    },
    pagesPerSource: 1,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].commuteTimes.transitMinutes, 32);
  assert.equal(result.results[0].commuteTimes.drivingMinutes, 25);
  assert.ok(result.results[0].keyTags.includes('到公司公交 32 分钟'));
  assert.equal(result.results[0].commuteText, '到公司：公交 32 分钟（换乘 1 次）');
  assert.ok(received?.candidates?.length === 1);
});

test('service computes both home and work commute legs and attaches cover photos with text', async () => {
  const listed = makeListing({ id: 'ke:both', rent: 4500 });
  const mock = sourceMock({ ke: [listed], fang: [], wellcee: [] });
  let received = null;
  const service = new RentalService({
    config: { amapKey: 'test-key' },
    searchSourceFn: mock,
    fetchImageFn: async () => ({ data: new Uint8Array([1, 2, 3, 4]), mediaType: 'image/jpeg', bytes: 4 }),
    lookupCommuteFn: async (input) => {
      received = input;
      return {
        byId: new Map([[listed.id, {
          transitMinutes: 32, transitTransfers: 1,
          drivingMinutes: 25,
          homeTransitMinutes: 12, homeTransitTransfers: 0,
          homeDrivingMinutes: 18,
        }]]),
        report: {
          configured: true, anchor: 'work', requested: 1, checked: 1,
          originAddress: '北京市朝阳区望京花园', destinationAddress: '北京市朝阳区国贸',
          failures: [], warnings: [], error: null,
        },
      };
    },
  });
  const result = await service.search('session-both', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'both', maxMinutes: 40 },
    },
    pagesPerSource: 1,
  }, {
    saveImage: async (input) => ({ attachmentId: 'photo-both', mediaType: input.mediaType, bytes: input.data.length, width: 120, height: 90 }),
  });
  assert.equal(result.status, 'ok');
  assert.equal(received.commute.origin, '望京花园');
  assert.equal(received.commute.destination, '国贸');
  assert.equal(received.commute.anchor, 'work');
  assert.equal(result.results.length, 1);
  const item = result.results[0];
  assert.equal(item.commuteTimes.homeTransitMinutes, 12);
  assert.equal(item.commuteTimes.homeDrivingMinutes, 18);
  assert.match(item.commuteText, /到公司：公交 32 分钟（换乘 1 次） \/ 驾车 25 分钟/);
  assert.match(item.commuteText, /到现住址：公交 12 分钟（换乘 0 次） \/ 驾车 18 分钟/);
  assert.equal(item.keyTags[0], '到公司 公交32 分钟 / 驾车25 分钟');
  assert.equal(item.imageAttachment.attachmentId, 'photo-both');
  assert.equal(JSON.stringify(result).includes('"score"'), false);
});

test('AMap lookup geocodes both addresses and calculates both commute legs', async () => {
  const originalFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    seen.push(url.pathname);
    if (url.pathname.endsWith('/geocode/geo')) {
      const address = url.searchParams.get('address');
      const points = {
        '望京花园': '116.470000,39.990000',
        '国贸': '116.460000,39.910000',
      };
      const location = points[address] ?? '116.470000,39.990000';
      return new Response(JSON.stringify({ status: '1', geocodes: [{ location, formatted_address: `北京市 ${address}`, province: '北京市', city: '北京市', district: '朝阳区', level: '兴趣点' }] }), { status: 200 });
    }
    if (url.pathname.endsWith('/direction/transit/integrated')) {
      const toWork = url.searchParams.get('destination') === '116.460000,39.910000';
      return new Response(JSON.stringify({
        status: '1',
        route: { transits: [{
          duration: String((toWork ? 32 : 12) * 60), distance: '5000', cost: '4', walking_distance: '400',
          segments: [{ bus: { buslines: [{}] } }, { bus: { buslines: [{}] } }],
        }] },
      }), { status: 200 });
    }
    if (url.pathname.endsWith('/direction/driving')) {
      const toWork = url.searchParams.get('destination') === '116.460000,39.910000';
      return new Response(JSON.stringify({
        status: '1',
        route: { paths: [{ duration: String((toWork ? 25 : 18) * 60), distance: toWork ? '5400' : '3100' }] },
      }), { status: 200 });
    }
    throw new Error(`unexpected AMap path ${url.pathname}`);
  };
  try {
    const candidate = { listing: makeListing({ id: 'ke:geo', latitude: null, longitude: null }) };
    const lookup = await lookupCommute({
      candidates: [candidate],
      key: 'test-key',
      commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'both' },
    });
    const info = lookup.byId.get('ke:geo');
    assert.equal(info.transitMinutes, 32);
    assert.equal(info.transitTransfers, 1);
    assert.equal(info.drivingMinutes, 25);
    assert.equal(info.homeTransitMinutes, 12);
    assert.equal(info.homeDrivingMinutes, 18);
    assert.equal(info.homeTransitTransfers, 1);
    assert.equal(lookup.report.anchor, 'work');
    assert.equal(lookup.report.checked, 1);
    assert.equal(lookup.report.originAddress, '北京市 望京花园');
    assert.equal(lookup.report.destinationAddress, '北京市 国贸');
    assert.equal(seen.filter((path) => path.endsWith('/geocode/geo')).length, 3);
    assert.ok(seen.filter((path) => path.endsWith('/direction/transit/integrated')).length === 2);
    assert.ok(seen.filter((path) => path.endsWith('/direction/driving')).length === 2);
    assert.equal('_commuteCandidatePoint' in candidate, false);

    const noKey = await lookupCommute({
      candidates: [candidate],
      key: null,
      commute: { origin: '望京花园', anchor: 'home', mode: 'transit' },
    });
    assert.equal(noKey.report.configured, false);
    assert.match(noKey.byId.get('ke:geo').message, /未配置高德/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('service uses free commute estimates as marked ordering signals, not hard filters', async () => {
  const listed = makeListing({ id: 'ke:free-commute', rent: 4500 });
  const mock = sourceMock({ ke: [listed], fang: [], wellcee: [] });
  let received = null;
  const service = new RentalService({
    searchSourceFn: mock,
    estimateCommuteFn: async (input) => {
      received = input;
      return {
        byId: new Map([[listed.id, {
          estimated: true,
          estimateProvider: 'OpenStreetMap',
          locationPrecision: 'community',
          locationName: '望京花园',
          transitMinutes: 43,
          transitMinutesMin: 30,
          transitMinutesMax: 55,
          drivingMinutes: 25,
          drivingDistanceMeters: 5400,
          homeTransitMinutes: 20,
          homeTransitMinutesMin: 16,
          homeTransitMinutesMax: 28,
          homeDrivingMinutes: 12,
        }]]),
        report: {
          configured: false,
          engine: 'osm-estimate',
          estimated: true,
          attribution: '© OpenStreetMap 贡献者；地理编码：Photon（komoot）；路网矩阵：FOSSGIS OSRM',
          anchor: 'work',
          requested: 1,
          checked: 1,
          failures: [],
          warnings: [],
          error: null,
        },
      };
    },
  });
  const result = await service.search('session-free-commute', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      primaryType: 'commute',
      commute: { destination: '国贸', mode: 'transit', maxMinutes: 40 },
    },
    pagesPerSource: 1,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.results.length, 1, 'a coarse estimate above maxMinutes must not exclude the listing');
  assert.equal(received?.candidates.length, 1);
  assert.equal(result.commuteReport.estimated, true);
  assert.equal(result.commuteReport.configured, false);
  const item = result.results[0];
  assert.equal(item.commuteTimes.estimated, true);
  assert.equal(item.commuteTimes.transitMinutesMin, 30);
  assert.equal(item.commuteTimes.transitMinutesMax, 55);
  assert.equal(item.commute.estimated, true);
  assert.ok(item.cautions.some((text) => text.includes('不用于 40 分钟上限硬筛选')));
  assert.match(item.commuteText, /公交 约 30–55 分钟（估算）/);
  assert.match(item.commuteText, /免费粗估，非实际路线/);
  assert.ok(item.keyTags[0].includes('估算'));
  assert.ok(item.keyTags[0].includes('30–55'));
  assert.ok(result.notices.some((text) => text.includes('只用于排序参考')));
  assert.equal(JSON.stringify(result).includes('"score"'), false);
});

test('keyless commute estimator uses Photon + OSRM and marks every value estimated', async () => {
  clearPublicGeocodeCache();
  const requested = [];
  const points = {
    '望京花园': [116.467, 40.0068],
    '国贸': [116.4556, 39.907],
    '测试小区': [116.48, 39.93],
  };
  const fakeFetch = async (input) => {
    const url = new URL(String(input));
    requested.push(url);
    if (url.hostname === 'photon.komoot.io') {
      const q = url.searchParams.get('q');
      const coords = points[q];
      return new Response(JSON.stringify(coords ? {
        features: [{
          type: 'Feature',
          geometry: { type: 'Point', coordinates: coords },
          properties: { name: q, city: '北京市', district: '朝阳区', countrycode: 'CN', osm_value: 'residential' },
        }],
      } : { features: [] }), { status: 200 });
    }
    if (url.hostname === 'routing.openstreetmap.de' && url.pathname.includes('/table/v1/driving/')) {
      return new Response(JSON.stringify({
        code: 'Ok',
        durations: [[600, 1200]],
        distances: [[5000, 8000]],
      }), { status: 200 });
    }
    throw new Error(`unexpected public map URL ${url}`);
  };
  const candidate = { listing: makeListing({ id: 'ke:public-estimate', latitude: null, longitude: null, community: '测试小区' }) };
  const lookup = await estimateCommute({
    candidates: [candidate],
    commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'both' },
    fetchFn: fakeFetch,
    respectRateLimits: false,
  });
  const info = lookup.byId.get('ke:public-estimate');
  assert.equal(lookup.report.engine, 'osm-estimate');
  assert.equal(lookup.report.estimated, true);
  assert.equal(lookup.report.configured, false);
  assert.equal(lookup.report.checked, 1);
  assert.equal(lookup.report.precisionCounts.community, 1);
  assert.equal(lookup.report.originAddress.includes('望京花园'), true);
  assert.equal(lookup.report.destinationAddress.includes('国贸'), true);
  assert.equal(info.estimated, true);
  assert.equal(info.estimateProvider, 'OpenStreetMap');
  assert.equal(info.locationPrecision, 'community');
  assert.equal(info.drivingMinutes, 20);
  assert.equal(info.homeDrivingMinutes, 10);
  assert.equal(info.transitMinutesMin, 28);
  assert.equal(info.transitMinutesMax, 57);
  assert.equal(info.transitMinutes, 43);
  assert.equal(info.homeTransitMinutesMin, 21);
  assert.equal(info.homeTransitMinutesMax, 43);
  assert.equal(requested.filter((url) => url.hostname === 'photon.komoot.io').length, 3);
  assert.equal(requested.filter((url) => url.hostname === 'routing.openstreetmap.de').length, 1);
  assert.ok(requested.every((url) => url.searchParams.get('lang') !== 'zh'));
});

test('plugin registers four tools, one skill, and one prompt section', async () => {
  assert.equal(name, 'dsh-rental-advisor');
  assert.deepEqual(inject, ['tools', 'skills', 'systemPrompt', 'attachments']);
  const tools = [];
  const skills = [];
  const sections = [];
  const ctx = {
    tools: { register: (definition) => { tools.push(definition); return () => {}; } },
    skills: { register: (skill) => { skills.push(skill); return () => {}; } },
    systemPrompt: { section: (section) => { sections.push(section); return () => {}; } },
    attachments: { saveImage: async () => ({}) },
  };
  apply(ctx, {});
  assert.deepEqual(tools.map((tool) => tool.name).sort(), [...RENTAL_TOOL_NAMES].sort());
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, RENTAL_SKILL_NAME);
  assert.ok(skills[0].content.replace(/^\s*>\s?/gm, '').includes(OPENING_MESSAGE));
  assert.ok(sections[0].text.includes(OPENING_MESSAGE));
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, 'plugin:dsh-rental-advisor');

  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.ok(Array.isArray(tool.output.render({}, { ok: true })));
  }
  const searchTool = tools.find((tool) => tool.name === 'rental_search');
  const noSession = await searchTool.execute({}, {});
  assert.equal(noSession.ok, false);
  assert.match(noSession.error, /会话标识/);

  const inspectTool = tools.find((tool) => tool.name === 'rental_inspect_images');
  const blocks = inspectTool.output.render({}, {
    ok: true,
    listingId: 'ke:1',
    images: [{
      index: 1,
      attachment: { attachmentId: 'att-x', mediaType: 'image/jpeg', bytes: 3, width: 10, height: 10 },
    }],
  });
  const imageBlock = blocks.find((block) => block.type === 'image');
  assert.equal(imageBlock.attachment.attachmentId, 'att-x');

  const searchBlocks = searchTool.output.render({}, {
    ok: true,
    status: 'ok',
    presentationReady: true,
    results: [{
      listingId: 'ke:1',
      title: '测试房源',
      image: 'https://img.example/1.jpg',
      imageAttachment: { attachmentId: 'cover-x', mediaType: 'image/jpeg', bytes: 3, width: 10, height: 10 },
    }],
  });
  assert.ok(searchBlocks.find((block) => block.type === 'image')?.attachment.attachmentId === 'cover-x');
  assert.equal(JSON.parse(searchBlocks[0].text).results[0].imageAttachmentId, 'cover-x');
});
