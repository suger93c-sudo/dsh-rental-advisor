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
import { RENTAL_TOOL_NAMES, hostImagePathFor } from '../lib/tools.js';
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
  assert.equal(item.previewPath, null);
  assert.equal(item.previewMarkdown, null);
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
          straightLineDistanceMeters: 3200,
          homeTransitMinutes: 20,
          homeTransitMinutesMin: 16,
          homeTransitMinutesMax: 28,
          homeDrivingMinutes: 12,
          homeStraightLineDistanceMeters: 2800,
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
  assert.equal(item.commuteTimes.straightLineDistanceMeters, 3200);
  assert.equal(item.commute.estimated, true);
  assert.equal(item.commute.distanceMeters, 3200);
  assert.ok(item.cautions.some((text) => text.includes('不用于 40 分钟上限硬筛选')));
  assert.match(item.commuteText, /公交 约 30–55 分钟（估算）/);
  assert.match(item.commuteText, /直线约 3\.2 公里/);
  assert.match(item.commuteText, /免费粗估，非实际路线/);
  assert.ok(item.keyTags[0].includes('估算'));
  assert.ok(item.keyTags[0].includes('30–55'));
  assert.ok(item.keyTags[1].includes('直线约 3.2 公里'));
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
  assert.ok(info.straightLineDistanceMeters > 2500 && info.straightLineDistanceMeters < 5000);
  assert.ok(info.homeStraightLineDistanceMeters > 7000 && info.homeStraightLineDistanceMeters < 12000);
  assert.equal(lookup.report.distanceAvailable, 1);
  assert.equal(lookup.report.routeEstimationError, null);
  assert.equal(requested.filter((url) => url.hostname === 'photon.komoot.io').length, 3);
  assert.equal(requested.filter((url) => url.hostname === 'routing.openstreetmap.de').length, 1);
  assert.ok(requested.every((url) => url.searchParams.get('lang') !== 'zh'));
});

test('unresolved or missing target addresses block results and ask the user to change address', async () => {
  const listed = makeListing({ id: 'ke:target-block', rent: 4500 });
  const mock = sourceMock({ ke: [listed], fang: [], wellcee: [] });
  let lookupCalls = 0;
  const service = new RentalService({
    config: { amapKey: 'test-key' },
    searchSourceFn: mock,
    lookupCommuteFn: async () => {
      lookupCalls += 1;
      return {
        byId: new Map(),
        report: {
          configured: true,
          engine: 'amap',
          anchor: 'work',
          requested: 1,
          checked: 0,
          originError: null,
          destinationError: '公司地址定位失败：公开地图没有找到“不存在的公司XYZ”',
          error: '公司地址定位失败：公开地图没有找到“不存在的公司XYZ”',
          failures: [],
          warnings: [],
        },
      };
    },
  });
  const blocked = await service.search('session-target-block', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      commute: { origin: '望京花园', destination: '不存在的公司XYZ', anchor: 'work', mode: 'transit' },
    },
    pagesPerSource: 1,
  });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.status, 'address_unresolved');
  assert.deepEqual(blocked.results, []);
  assert.equal(lookupCalls, 1);
  assert.equal(blocked.blockingIssue.type, 'address_unresolved');
  assert.equal(blocked.blockingIssue.role, 'destination');
  assert.equal(blocked.blockingIssue.address, '不存在的公司XYZ');
  assert.match(blocked.blockingIssue.error, /公司地址定位失败/);
  assert.match(blocked.message, /本轮不返回任何房源/);
  assert.match(blocked.message, /更换或补充更完整的地址/);
  assert.ok(blocked.notices.some((text) => text.includes('本轮已停止返回房源')));
  assert.equal(blocked.inspectionQueue.length, 0);

  let missingLookupCalls = 0;
  const missingService = new RentalService({
    config: { amapKey: 'test-key' },
    searchSourceFn: mock,
    lookupCommuteFn: async () => {
      missingLookupCalls += 1;
      throw new Error('must not query commute without the anchor address');
    },
  });
  const missing = await missingService.search('session-target-missing', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      commute: { origin: '望京花园', anchor: 'work', mode: 'transit' },
    },
    pagesPerSource: 1,
  });
  assert.equal(missing.status, 'address_missing');
  assert.deepEqual(missing.results, []);
  assert.equal(missingLookupCalls, 0);
  assert.equal(missing.blockingIssue.type, 'address_missing');
  assert.equal(missing.blockingIssue.role, 'destination');
  assert.equal(missing.blockingIssue.address, null);
  assert.match(missing.message, /缺少通勤目标地址/);

  const unavailableService = new RentalService({
    searchSourceFn: mock,
    estimateCommuteFn: async ({ candidates }) => ({
      byId: new Map(candidates.map(({ listing }) => [listing.id, {
        estimated: true,
        estimateProvider: 'OpenStreetMap',
        message: '路网服务返回 code=NoRoute',
      }])),
      report: {
        configured: false,
        engine: 'osm-estimate',
        estimated: true,
        anchor: 'work',
        requested: candidates.length,
        checked: 0,
        destinationError: null,
        originError: null,
        error: '免费通勤估算失败：路网服务返回 code=NoRoute',
        failures: [],
        warnings: [],
      },
    }),
  });
  const unavailable = await unavailableService.search('session-target-unavailable', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'transit' },
    },
    pagesPerSource: 1,
  });
  assert.equal(unavailable.status, 'commute_unavailable');
  assert.deepEqual(unavailable.results, []);
  assert.equal(unavailable.blockingIssue.type, 'commute_unavailable');
  assert.equal(unavailable.blockingIssue.role, 'destination');
  assert.equal(unavailable.blockingIssue.address, '国贸');
  assert.match(unavailable.message, /无法取得通勤时间或直线距离/);
  assert.equal(unavailable.commuteReport.estimated, true);
});

test('keyless estimator keeps straight-line distances when the routing service is unavailable', async () => {
  clearPublicGeocodeCache();
  const points = {
    '望京花园': [116.467, 40.0068],
    '国贸': [116.4556, 39.907],
    '测试小区': [116.48, 39.93],
  };
  const fakeFetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'photon.komoot.io') {
      const q = url.searchParams.get('q');
      const coords = points[q];
      return new Response(JSON.stringify(coords ? {
        features: [{
          type: 'Feature',
          geometry: { type: 'Point', coordinates: coords },
          properties: { name: q, city: '北京市', countrycode: 'CN', osm_value: 'residential' },
        }],
      } : { features: [] }), { status: 200 });
    }
    if (url.hostname === 'routing.openstreetmap.de') {
      return new Response('temporarily unavailable', { status: 503 });
    }
    throw new Error(`unexpected public map URL ${url}`);
  };
  const lookup = await estimateCommute({
    candidates: [{ listing: makeListing({ id: 'ke:straight-fallback', latitude: null, longitude: null, community: '测试小区' }) }],
    commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'transit' },
    fetchFn: fakeFetch,
    respectRateLimits: false,
  });
  const info = lookup.byId.get('ke:straight-fallback');
  assert.equal(lookup.report.checked, 0);
  assert.equal(lookup.report.distanceAvailable, 1);
  assert.equal(lookup.report.distanceFallback, true);
  assert.match(lookup.report.routeEstimationError, /路网服务不可用/);
  assert.equal(lookup.report.error, null);
  assert.ok(lookup.report.warnings.some((text) => text.includes('直线距离')));
  assert.equal(info.transitMinutes, undefined);
  assert.equal(info.drivingMinutes, undefined);
  assert.ok(info.straightLineDistanceMeters > 2500 && info.straightLineDistanceMeters < 5000);
  assert.ok(info.homeStraightLineDistanceMeters > 7000 && info.homeStraightLineDistanceMeters < 12000);
  assert.match(info.message, /直线距离不是通勤时间/);
});

test('straight-line distance dominates ordering and is labelled when minutes are unavailable', async () => {
  const near = makeListing({
    id: 'ke:distance-near', title: '近处小房', rent: 4800, area: 30, bedrooms: 1, layout: '1室1厅1卫',
    community: '近处小区', tags: [], orientation: '北', floor: '低楼层（共6层）',
  });
  const far = makeListing({
    id: 'ke:distance-far', title: '远处大房', rent: 2500, area: 100, bedrooms: 3, layout: '3室1厅1卫',
    community: '远处小区', tags: ['近地铁', '有电梯', '精装', '朝南'], orientation: '南', floor: '中楼层（共18层）',
  });
  const service = new RentalService({
    searchSourceFn: sourceMock({ ke: [far, near], fang: [], wellcee: [] }),
    estimateCommuteFn: async ({ candidates }) => ({
      byId: new Map(candidates.map(({ listing }) => [listing.id, listing.id === near.id
        ? {
          estimated: true,
          estimateProvider: 'OpenStreetMap',
          locationPrecision: 'community',
          locationName: '近处小区',
          straightLineDistanceMeters: 2000,
          message: '道路路线估算未完成：路网服务不可用。已使用直线距离辅助排序，直线距离不是通勤时间',
        }
        : {
          estimated: true,
          estimateProvider: 'OpenStreetMap',
          locationPrecision: 'community',
          locationName: '远处小区',
          straightLineDistanceMeters: 18000,
          message: '道路路线估算未完成：路网服务不可用。已使用直线距离辅助排序，直线距离不是通勤时间',
        }])),
      report: {
        configured: false,
        engine: 'osm-estimate',
        estimated: true,
        attribution: '© OpenStreetMap 贡献者；Photon（komoot）；FOSSGIS OSRM',
        anchor: 'work',
        requested: candidates.length,
        checked: 0,
        distanceAvailable: candidates.length,
        distanceFallback: true,
        routeEstimationError: '没有成功估算任何候选的道路通勤时间',
        failures: [],
        warnings: ['路网不可用，已使用直线距离辅助排序'],
        error: null,
      },
    }),
  });
  const result = await service.search('session-distance-ranking', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      primaryType: 'value',
      commute: { destination: '国贸', anchor: 'work', mode: 'transit' },
    },
    pagesPerSource: 1,
  });
  assert.equal(result.status, 'ok');
  assert.equal(result.blockingIssue, null);
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].listingId, near.id, 'a close home should outrank a far one even when value is the secondary preference');
  assert.equal(result.results[0].commuteTimes.straightLineDistanceMeters, 2000);
  assert.equal(result.results[0].commuteTimes.transitMinutes, null);
  assert.match(result.results[0].commuteText, /到公司：直线约 2\.0 公里（仅用于距离排序，不是通勤时间）/);
  assert.doesNotMatch(result.results[0].commuteText, /分钟（估算）/);
  assert.equal(result.commuteReport.error, null);
  assert.equal(result.commuteReport.distanceFallback, true);
  assert.equal(result.commuteReport.distanceAvailable, 2);
  assert.ok(result.notices.some((text) => text.includes('路网路线估算未完成')));
  assert.ok(result.notices.some((text) => text.includes('直线距离不是通勤时间')));
  assert.equal(JSON.stringify(result).includes('"score"'), false);

  const commutePrimary = await service.search('session-distance-ranking', {
    criteria: { primaryType: 'commute' },
  });
  const nearby = commutePrimary.results[0];
  assert.equal(nearby.listingId, near.id);
  assert.equal(nearby.keyTags[0], '到公司直线约 2.0 公里');
  assert.ok(nearby.keyTags.includes('仅按直线距离排序'));
  assert.equal(nearby.cautions.some((text) => text.includes('仅用于距离排序，不是通勤时间')), true);
});

test('a failed non-anchor endpoint stays a warning when the anchor commute succeeds', async () => {
  const listed = makeListing({ id: 'ke:anchor-ok', rent: 4500 });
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
          transitMinutes: 30,
          transitMinutesMin: 22,
          transitMinutesMax: 48,
          drivingMinutes: 20,
          drivingDistanceMeters: 6200,
          message: null,
        }]]),
        report: {
          configured: false,
          engine: 'osm-estimate',
          estimated: true,
          attribution: '© OpenStreetMap contributors',
          anchor: 'work',
          destinationAddress: '国贸，北京市',
          originError: '现住址地址定位失败：公开地图没有找到“无法定位的现住址”',
          destinationError: null,
          requested: 1,
          checked: 1,
          failures: [],
          warnings: ['现住址地址定位失败：公开地图没有找到“无法定位的现住址”'],
          error: null,
        },
      };
    },
  });
  const result = await service.search('session-anchor-ok', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      commute: { origin: '无法定位的现住址', destination: '国贸', anchor: 'work', mode: 'both' },
    },
    pagesPerSource: 1,
  });
  assert.equal(received.commute.anchor, 'work');
  assert.equal(result.status, 'ok');
  assert.equal(result.blockingIssue, null);
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].commuteTimes.transitMinutes, 30);
  assert.match(result.commuteReport.originError, /现住址地址定位失败/);
});

test('saved photos get local DSH preview metadata for result cards', async () => {
  const listed = makeListing({ id: 'ke:preview', rent: 4500 });
  const mock = sourceMock({ ke: [listed], fang: [], wellcee: [] });
  const service = new RentalService({
    searchSourceFn: mock,
    fetchImageFn: async () => ({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg', bytes: 3 }),
  });
  const fakeAttachment = { attachmentId: 'sha256:cover', mediaType: 'image/jpeg', bytes: 3, width: 120, height: 90 };
  const hostPath = 'C:\\Users\\Test User\\.dsh\\attachments\\obj #1 (a).jpg';
  let pathLookups = 0;
  const saved = await service.search('session-preview', {
    criteria: { budgetMax: 6000, districts: ['朝阳区'], primaryType: 'value' },
    pagesPerSource: 1,
  }, {
    saveImage: async () => fakeAttachment,
    imageHostPath: (attachment) => {
      pathLookups += 1;
      assert.equal(attachment, fakeAttachment);
      return hostPath;
    },
  });
  const item = saved.results[0];
  assert.equal(item.imageAttachment.attachmentId, 'sha256:cover');
  assert.equal(item.imageHostPath, undefined);
  assert.equal(item.previewPath, 'C:/Users/Test User/.dsh/attachments/obj #1 (a).jpg');
  assert.equal(
    item.previewMarkdown,
    '![整租·望京花园 2室1厅 南](C:/Users/Test%20User/.dsh/attachments/obj%20%231%20%28a%29.jpg)',
  );
  assert.ok(pathLookups >= 1);
  assert.ok(JSON.stringify(saved).includes(item.previewMarkdown));

  const inspected = await service.inspectImages('session-preview', {
    listingId: 'ke:preview', limit: 1,
  }, {
    saveImage: async () => ({ ...fakeAttachment, attachmentId: 'sha256:inspect' }),
    imageHostPath: () => hostPath,
  });
  assert.equal(inspected.ok, true);
  assert.equal(inspected.images[0].previewPath, 'C:/Users/Test User/.dsh/attachments/obj #1 (a).jpg');
  assert.match(inspected.images[0].previewMarkdown, /^!\[整租·望京花园/);
  assert.match(inspected.images[0].previewMarkdown, /%20%231%20%28a%29\.jpg\)$/);

  const noPreview = new RentalService({
    searchSourceFn: sourceMock({ ke: [listed], fang: [], wellcee: [] }),
    fetchImageFn: async () => ({ data: new Uint8Array([1]), mediaType: 'image/jpeg', bytes: 1 }),
  });
  const unbacked = await noPreview.search('session-preview-relative', {
    criteria: { budgetMax: 6000, districts: ['朝阳区'], primaryType: 'value' },
    pagesPerSource: 1,
  }, {
    saveImage: async () => fakeAttachment,
    imageHostPath: () => 'relative/path.jpg',
  });
  assert.equal(unbacked.results[0].previewPath, null);
  assert.equal(unbacked.results[0].previewMarkdown, null);
  assert.equal(unbacked.results[0].imageAttachment.attachmentId, 'sha256:cover');
  assert.equal(unbacked.results[0].imageError, undefined);

  assert.equal(hostImagePathFor({ attachments: {} }, fakeAttachment), null);
  assert.equal(hostImagePathFor({ attachments: { imageHostPath: () => hostPath } }, fakeAttachment), hostPath);
  assert.equal(hostImagePathFor({ attachments: { imageHostPath: () => null } }, fakeAttachment), null);
  assert.equal(hostImagePathFor({ attachments: { imageHostPath: () => { throw new Error('bad attachment'); } } }, fakeAttachment), null);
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
  assert.ok(skills[0].content.replace(/\r\n/g, '\n').replace(/^\s*>\s?/gm, '').includes(OPENING_MESSAGE));
  assert.ok(sections[0].text.includes(OPENING_MESSAGE));
  assert.ok(skills[0].content.includes('communities'));
  assert.ok(sections[0].text.includes('communities'));
  assert.equal(sections.length, 1);
  assert.equal(sections[0].name, 'plugin:dsh-rental-advisor');

  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.ok(Array.isArray(tool.output.render({}, { ok: true })));
  }
  const searchTool = tools.find((tool) => tool.name === 'rental_search');
  assert.equal(searchTool.parameters.properties.criteria.properties.communities.type, 'array');
  assert.match(searchTool.description, /communities/);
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

test('keyless commute estimator never substitutes a district centre for a missing listing location', async () => {
  clearPublicGeocodeCache();
  const requested = [];
  const points = {
    '望京花园': [116.467, 40.0068],
    '国贸': [116.4556, 39.907],
  };
  let routingCalls = 0;
  const fakeFetch = async (input) => {
    const url = new URL(String(input));
    requested.push(url);
    if (url.hostname === 'photon.komoot.io') {
      const coords = points[url.searchParams.get('q')];
      return new Response(JSON.stringify({
        features: coords ? [{
          type: 'Feature',
          geometry: { type: 'Point', coordinates: coords },
          properties: { name: url.searchParams.get('q'), city: '北京市', countrycode: 'CN', osm_value: 'residential' },
        }] : [],
      }), { status: 200 });
    }
    if (url.hostname === 'routing.openstreetmap.de') routingCalls += 1;
    throw new Error(`unexpected public map URL ${url}`);
  };
  const lookup = await estimateCommute({
    candidates: [{
      listing: makeListing({
        id: 'fang:unknown-location',
        latitude: null,
        longitude: null,
        community: '查无此小区',
        businessArea: '查无此商圈',
        district: '朝阳区',
      }),
    }],
    commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'transit' },
    fetchFn: fakeFetch,
    respectRateLimits: false,
  });
  const info = lookup.byId.get('fang:unknown-location');
  assert.equal(lookup.report.error, null);
  assert.equal(lookup.report.distanceAvailable, 0);
  assert.equal(lookup.report.checked, 0);
  assert.match(lookup.report.routeEstimationError, /通勤\/直线距离未估算/);
  assert.equal(lookup.report.precisionCounts.district, undefined);
  assert.equal(info.straightLineDistanceMeters, undefined);
  assert.equal(info.transitMinutes, undefined);
  assert.match(info.message, /未能定位该房源/);
  assert.equal(routingCalls, 0);
  assert.ok(requested.filter((url) => url.hostname === 'photon.komoot.io').length >= 4);

  // A target that was located is still P0-exact; only the unlocatable
  // listing is left without a distance, and that alone must not block results.
  const listed = makeListing({
    id: 'fang:unknown-location',
    latitude: null,
    longitude: null,
    community: '查无此小区',
    businessArea: '查无此商圈',
    district: '朝阳区',
  });
  const service = new RentalService({
    searchSourceFn: sourceMock({ ke: [], fang: [listed], wellcee: [] }),
    estimateCommuteFn: async () => lookup,
    fetchImageFn: async () => ({ data: new Uint8Array([1]), mediaType: 'image/jpeg' }),
  });
  const result = await service.search('session-no-fake-district', {
    criteria: {
      budgetMax: 6000,
      districts: ['朝阳区'],
      primaryType: 'value',
      commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'transit' },
    },
    pagesPerSource: 1,
  }, { saveImage: async () => ({ attachmentId: 'sha256:unknown-location', mediaType: 'image/jpeg', bytes: 1, width: 1, height: 1 }) });
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 1);
  assert.equal(result.commuteReport.distanceAvailable, 0);
  assert.equal(result.results[0].commuteTimes.straightLineDistanceMeters, null);
  assert.equal(result.results[0].commuteTimes.transitMinutes, null);
  assert.match(result.results[0].commuteText, /未估算|未核验/);
  assert.ok(result.notices.some((text) => text.includes('没有候选取得可用的直线距离或通勤估算') && !text.includes('已改用目标地址的直线距离')));
});

test('keyless commute estimator backs off and retries Photon rate limits', async () => {
  clearPublicGeocodeCache();
  const points = {
    '望京花园': [116.467, 40.0068],
    '国贸': [116.4556, 39.907],
    '测试小区': [116.48, 39.93],
  };
  let communityAttempts = 0;
  const fakeFetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'photon.komoot.io') {
      const q = url.searchParams.get('q');
      if (q === '测试小区') {
        communityAttempts += 1;
        if (communityAttempts === 1) return new Response('rate limited', { status: 429 });
      }
      const coords = points[q];
      return new Response(JSON.stringify(coords ? {
        features: [{
          type: 'Feature',
          geometry: { type: 'Point', coordinates: coords },
          properties: { name: q, city: '北京市', countrycode: 'CN', osm_value: 'residential' },
        }],
      } : { features: [] }), { status: 200 });
    }
    if (url.hostname === 'routing.openstreetmap.de') {
      return new Response(JSON.stringify({ code: 'Ok', durations: [[600, 1200]], distances: [[5000, 8000]] }), { status: 200 });
    }
    throw new Error(`unexpected public map URL ${url}`);
  };
  const lookup = await estimateCommute({
    candidates: [{ listing: makeListing({ id: 'ke:rate-retry', latitude: null, longitude: null, community: '测试小区' }) }],
    commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'transit' },
    fetchFn: fakeFetch,
    respectRateLimits: false,
  });
  assert.equal(communityAttempts, 2);
  assert.equal(lookup.report.checked, 1);
  assert.equal(lookup.report.precisionCounts.community, 1);
  assert.ok(lookup.byId.get('ke:rate-retry').straightLineDistanceMeters > 0);
});

test('keyless commute estimator counts listing coordinates as listing precision', async () => {
  clearPublicGeocodeCache();
  const points = {
    '望京花园': [116.467, 40.0068],
    '国贸': [116.4556, 39.907],
  };
  const photonQueries = [];
  const fakeFetch = async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'photon.komoot.io') {
      const q = url.searchParams.get('q');
      photonQueries.push(q);
      const coords = points[q];
      return new Response(JSON.stringify(coords ? {
        features: [{
          type: 'Feature',
          geometry: { type: 'Point', coordinates: coords },
          properties: { name: q, city: '北京市', countrycode: 'CN', osm_value: 'residential' },
        }],
      } : { features: [] }), { status: 200 });
    }
    if (url.hostname === 'routing.openstreetmap.de') {
      return new Response(JSON.stringify({ code: 'Ok', durations: [[600, 1200]], distances: [[5000, 8000]] }), { status: 200 });
    }
    throw new Error(`unexpected public map URL ${url}`);
  };
  const lookup = await estimateCommute({
    candidates: [{
      listing: makeListing({
        id: 'wellcee:direct-location',
        latitude: 39.93,
        longitude: 116.48,
        community: '平台已给坐标的小区',
      }),
    }],
    commute: { origin: '望京花园', destination: '国贸', anchor: 'work', mode: 'transit' },
    fetchFn: fakeFetch,
    respectRateLimits: false,
  });
  assert.equal(lookup.report.precisionCounts.listing, 1);
  assert.equal(photonQueries.includes('平台已给坐标的小区'), false);
  assert.equal(lookup.byId.get('wellcee:direct-location').locationPrecision, 'listing');
  assert.equal(lookup.report.checked, 1);
});

test('explicit communities are a hard location constraint and never fall back to another district', async () => {
  const criteria = applyCriteriaPatch(emptyCriteria(), { communities: ['望京花园西区'] });
  assert.deepEqual(criteria.communities, ['望京花园西区']);
  assert.equal(criteria.primaryType, 'value');
  assert.equal(hasSearchSignal(criteria), true);
  assert.ok(summarizeCriteria(criteria).includes('指定小区'));

  const target = makeListing({ id: 'ke:target', community: '望京花园西区-3号楼', district: '朝阳区', businessArea: '望京' });
  assert.equal(evaluateCandidate(target, criteria).excluded, false);

  const genericSameCommunity = makeListing({ id: 'ke:generic', community: '望京花园', district: '朝阳区', businessArea: '望京' });
  assert.equal(evaluateCandidate(genericSameCommunity, criteria).excluded, true);
  assert.equal(evaluateCandidate(makeListing({ id: 'ke:same-area', community: '望京新城', businessArea: '望京' }), criteria).excluded, true);

  const fengtai = makeListing({
    id: 'ke:fengtai', community: '芳城园', district: '丰台区', businessArea: '方庄', title: '整租·方庄芳城园 1室1厅',
  });
  assert.equal(evaluateCandidate(fengtai, criteria).excluded, true);

  const missingCommunity = makeListing({ id: 'wellcee:no-community', community: null, businessArea: null, district: '丰台区' });
  const missingResult = evaluateCandidate(missingCommunity, criteria);
  assert.equal(missingResult.excluded, true);
  assert.match(missingResult.reason, /未提供小区名/);

  // Safety net when a model mistakenly uses the broader businessAreas field for an exact community name:
  // missing/irrelevant location metadata must not let an unrelated listing through.
  const misrouted = applyCriteriaPatch(emptyCriteria(), { businessAreas: ['望京花园西区'] });
  assert.equal(evaluateCandidate(fengtai, misrouted).excluded, true);
  assert.equal(evaluateCandidate(missingCommunity, misrouted).excluded, true);
  assert.equal(evaluateCandidate(target, misrouted).excluded, false);

  const service = new RentalService({
    config: {},
    sourceIds: ['ke'],
    searchSourceFn: sourceMock({ ke: [fengtai, missingCommunity, target] }),
  });
  const result = await service.search('community-session', { criteria: { communities: ['望京花园西区'] } });
  assert.equal(result.status, 'ok');
  assert.deepEqual(result.results.map((item) => item.listingId), ['ke:target']);
  assert.equal(result.diagnostics.fetchedCount, 3);
  assert.equal(result.diagnostics.matchedCount, 1);
});

test('an explicit community with no matching listing returns honest no_matches instead of irrelevant areas', async () => {
  const fengtai = makeListing({
    id: 'ke:fengtai', community: '芳城园', district: '丰台区', businessArea: '方庄', title: '整租·方庄芳城园',
  });
  const missingCommunity = makeListing({
    id: 'wellcee:no-community', community: null, district: '丰台区', businessArea: null,
    title: '整租·附近公寓',
  });
  const service = new RentalService({
    config: {},
    sourceIds: ['ke'],
    searchSourceFn: sourceMock({ ke: [fengtai, missingCommunity] }),
  });
  const result = await service.search('community-empty-session', { criteria: { communities: ['望京花园西区'] } });
  assert.equal(result.status, 'no_matches');
  assert.deepEqual(result.results, []);
  assert.match(result.message, /没有找到与指定小区/);
  assert.match(result.message, /不要.*其他小区凑数|不用其他小区凑数/);
});

test('Beike apartment availability text is not misread as district, business area, or community', () => {
  const html = `
    <div class="content__list--item" data-house_code="826291" data-total="90000">
      <a class="content__list--item--aside" href="/apartment/9830.html">
        <img data-src="https://ke-image.ljcdn.com/wanjia/example.jpg.250x182.jpg">
      </a>
      <div class="content__list--item--main">
        <p class="content__list--item--title"><a href="/apartment/9830.html">独栋·冠寓 北京酒仙桥店 开间</a></p>
        <p class="content__list--item--des"><span class="room__left">仅剩2间</span><i>/</i>33.00㎡<i>/</i>2间在租<i>/</i>1室0厅1卫</p>
        <span class="content__list--item-price"><em>4300</em> 元/月</span>
      </div>
    </div>`;
  const [listing] = parseKeList(html, 1).listings;
  assert.equal(listing.rent, 4300);
  assert.equal(listing.area, 33);
  assert.equal(listing.layout, '1室0厅1卫');
  assert.equal(listing.district, null);
  assert.equal(listing.businessArea, null);
  assert.equal(listing.community, null);
  assert.equal(evaluateCandidate(listing, applyCriteriaPatch(emptyCriteria(), { communities: ['仅剩2间'] })).excluded, true);
});

test('rent type and non-photo must-haves require affirmative evidence', () => {
  const shared = applyCriteriaPatch(emptyCriteria(), { rentType: '合租' });
  assert.equal(evaluateCandidate(makeListing({ rentType: '合租主卧' }), shared).excluded, false);
  assert.equal(evaluateCandidate(makeListing({ rentType: '合租次卧' }), shared).excluded, false);
  const unknownRent = evaluateCandidate(makeListing({ rentType: null }), shared);
  assert.equal(unknownRent.excluded, true);
  assert.match(unknownRent.reason, /租赁方式未标明/);
  assert.equal(evaluateCandidate(makeListing({ rentType: '整租' }), shared).excluded, true);

  const whole = applyCriteriaPatch(emptyCriteria(), { rentType: '整租' });
  assert.equal(evaluateCandidate(makeListing({ rentType: '整租' }), whole).excluded, false);
  assert.equal(evaluateCandidate(makeListing({ rentType: '合租主卧' }), whole).excluded, true);
  assert.equal(evaluateCandidate(makeListing({ rentType: null }), whole).excluded, true);

  const strict = applyCriteriaPatch(emptyCriteria(), { mustHave: ['近地铁', '有电梯'] });
  const missingFacts = makeListing({ tags: [], floor: '中楼层（共6层）' });
  const unconfirmed = evaluateCandidate(missingFacts, strict);
  assert.equal(unconfirmed.excluded, true);
  assert.match(unconfirmed.reason, /无法确认必须条件/);

  const photoCheck = applyCriteriaPatch(emptyCriteria(), { mustHave: ['有客厅'] });
  const unknownRoom = makeListing({
    title: '整租·测试一居', layout: '1室0厅', livingRooms: 0, tags: [], description: '采光好',
  });
  const pendingPhoto = evaluateCandidate(unknownRoom, photoCheck);
  assert.equal(pendingPhoto.excluded, false, '客厅 can still be established by inspecting photos');
  assert.ok(pendingPhoto.cautions.some((text) => text.includes('待看图确认')));
  assert.deepEqual(photoCheck.imageNeeds, ['living_room']);
});

test('estimated proximity stays dominant over the chosen secondary preference', () => {
  const criteria = applyCriteriaPatch(emptyCriteria(), {
    primaryType: 'quality',
    commute: { destination: '国贸', anchor: 'work', mode: 'transit' },
  });
  const near = makeListing({
    id: 'ke:near', title: '近处简装小房', rent: 4800, area: 30, bedrooms: 1, layout: '1室1厅1卫',
    orientation: '北', tags: [], floor: '低楼层（共6层）',
  });
  const far = makeListing({
    id: 'ke:far', title: '远处精装大房', rent: 2600, area: 100, bedrooms: 3, layout: '3室1厅1卫',
    orientation: '南', tags: ['近地铁', '有电梯', '精装'], floor: '中楼层（共18层）',
  });
  const nearInfo = { estimated: true, straightLineDistanceMeters: 1500, transitMinutes: 18 };
  const farInfo = { estimated: true, straightLineDistanceMeters: 12000, transitMinutes: 60 };
  const commuteById = new Map([[near.id, nearInfo], [far.id, farInfo]]);
  const evaluated = [
    { ...evaluateCandidate(near, criteria, null, nearInfo), listing: near },
    { ...evaluateCandidate(far, criteria, null, farInfo), listing: far },
  ];
  const ranked = rankCandidates(evaluated, criteria, null, commuteById);
  assert.equal(ranked[0].listing.id, near.id);
  assert.ok(ranked[0].commuteDistanceMeters < ranked[1].commuteDistanceMeters);
});
