import { clean, formatYuan } from './util.js';

function haystack(candidate) {
  const l = candidate.listing;
  return [l.title, l.rentType, l.district, l.businessArea, l.community, l.layout, l.orientation, l.floor, ...(l.tags ?? []), l.description ?? '']
    .filter(Boolean)
    .join(' ');
}

function moneyTag(rent) {
  if (Number.isFinite(rent)) return formatYuan(rent);
  return '月租未知';
}

function areaTag(area) {
  if (Number.isFinite(area) && area > 0) return `面积 ${Math.round(area * 10) / 10}㎡`;
  return '面积未知';
}

function orientationTag(candidate) {
  const orientation = clean(candidate.listing.orientation).replace(/\s+/g, '');
  if (!orientation) return null;
  if (/南北/.test(orientation)) return '南北通透';
  if (/^(南|北|东|西|东南|西南|东北|西北)$/.test(orientation)) return `朝${orientation}`;
  return `朝向 ${orientation}`;
}

function decorationTag(candidate) {
  const hay = haystack(candidate);
  if (/豪装/.test(hay)) return '豪装';
  if (/精装|精装修/.test(hay)) return '精装';
  if (/简装/.test(hay)) return '简装';
  if (/毛坯/.test(hay)) return '毛坯';
  return null;
}

function shortFloor(floor) {
  const text = clean(floor)
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/共\s*\d+\s*层/g, '')
    .replace(/[\/／]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text ? text.slice(0, 16) : '';
}

function elevatorLabel(candidate) {
  const value = candidate.features?.elevator;
  if (value === true) return '有电梯';
  if (value === false) return '无电梯';
  return '电梯未知';
}

function photoTag(candidate, aspect) {
  const state = (candidate.imageNeeds ?? []).find((item) => item.aspect === aspect);
  if (state?.state === 'met') return state.status === 'text' ? '独立卫浴（文字）' : '独立卫浴（看图）';
  if (state?.state === 'unmet') return '未确认独立卫浴';
  if (candidate.features?.privateBath === true) return '独立卫浴（文字）';
  if (candidate.features?.privateBath === false) return '非独立卫浴';
  return '独立卫浴未核验';
}

function commuteTags(candidate, mode) {
  const info = candidate.commuteInfo ?? {};
  const minutes = (value) => (Number.isFinite(value) ? `${Math.round(value)} 分钟` : '未知');
  const transit = `公交 ${minutes(info.transitMinutes)}`;
  const driving = `驾车 ${minutes(info.drivingMinutes)}`;
  if (mode === 'driving') {
    return [`驾车通勤 ${minutes(info.drivingMinutes)}`];
  }
  if (mode === 'both') {
    const tags = [`通勤 公交${minutes(info.transitMinutes)} / 驾车${minutes(info.drivingMinutes)}`];
    if (Number.isFinite(info.transitTransfers)) tags.push(`公交换乘 ${info.transitTransfers} 次`);
    else tags.push('公交换乘未知');
    tags.push(moneyTag(candidate.listing.rent), areaTag(candidate.listing.area));
    return tags;
  }
  const tags = [`公交通勤 ${minutes(info.transitMinutes)}`];
  if (Number.isFinite(info.transitTransfers)) tags.push(`换乘 ${info.transitTransfers} 次`);
  else tags.push('换乘未知');
  tags.push(moneyTag(candidate.listing.rent), areaTag(candidate.listing.area));
  return tags;
}

function moveInTag(candidate) {
  const hay = haystack(candidate);
  if (/随时入住/.test(hay)) return '可随时入住';
  const match = hay.match(/(\d{4}[年./-]\d{1,2}月?(?:[./-]?\d{1,2}日?)?|\d{1,2}月\d{1,2}日)\s*(?:起租|后起租)/);
  if (match) return `${match[1]}起租`;
  return '起租日未知';
}

/**
 * Return 3-5 compact, type-specific tags (4 for most types) without exposing any internal score or relative index.
 */
export function buildKeyTags(candidate, criteria) {
  const type = criteria.primaryType || 'value';
  const l = candidate.listing;
  let tags;
  if (type === 'commute') {
    tags = commuteTags(candidate, criteria.commute?.mode ?? 'transit');
    if (!criteria.commute || tags.length < 3) tags = [moneyTag(l.rent), areaTag(l.area), orientationTag(candidate) ?? '朝向未知'];
    return tags.slice(0, 4);
  }
  if (type === 'quality') {
    const decoration = decorationTag(candidate) ?? '装修未知';
    const orientation = orientationTag(candidate) ?? '朝向未知';
    const floor = shortFloor(l.floor);
    const lift = elevatorLabel(candidate);
    const floorAndLift = floor ? `${floor}·${lift}` : lift;
    const place = clean(l.community) || clean(l.businessArea) || clean(l.district);
    const placeTag = place ? `${place.slice(0, 12)}·${Number.isFinite(l.rent) ? formatYuan(l.rent) : '租金未知'}` : '小区未知';
    return [decoration, orientation, floorAndLift, placeTag];
  }
  if (type === 'shared') {
    const text = haystack(candidate);
    const room = /主卧|主房间/.test(text) ? '主卧' : /次卧/.test(text) ? '次卧' : /单间/.test(text) ? '合租单间' : '主卧/次卧未知';
    const share = `室友情况未知`;
    return [room, photoTag(candidate, 'private_bathroom'), share, moneyTag(l.rent)];
  }
  if (type === 'shortTerm') {
    const short = candidate.features?.shortTerm === true ? '可短租' : candidate.features?.shortTerm === false ? '不可短租' : '短租待确认';
    const furnished = /拎包入住|家具家电齐全|全屋家具|带家具/.test(haystack(candidate))
      ? '拎包入住'
      : /毛坯|空房无家具/.test(haystack(candidate)) ? '不带家具' : '拎包入住未知';
    return [short, moveInTag(candidate), furnished, moneyTag(l.rent)];
  }

  // value / 性价比与空间
  const unit = Number.isFinite(l.rent) && Number.isFinite(l.area) && l.area > 0
    ? `每㎡ ${Math.round(l.rent / l.area)} 元/月`
    : '每㎡租金未知';
  const decoration = decorationTag(candidate);
  const orientation = orientationTag(candidate);
  const finish = decoration && orientation ? `${decoration}·${orientation}`
    : decoration ?? orientation ?? '装修/朝向未知';
  return [moneyTag(l.rent), areaTag(l.area), unit, finish];
}

function sourceCoverageLine(report) {
  const name = report.name ?? report.id;
  if (!report.ok) return `${name}：抓取失败${report.error ? `（${report.error}）` : ''}`;
  const total = Number.isFinite(report.totalReported) ? `，页面显示总数 ${report.totalReported}` : '';
  const details = report.detailsFailed ? `，详情未补全 ${report.detailsFailed} 条` : '';
  const partial = report.pagesOk < report.pagesRequested ? `，成功 ${report.pagesOk}/${report.pagesRequested} 页` : '';
  const error = report.error ? `（${report.error}）` : '';
  return `${name}：本次取到 ${report.fetched} 条列表${partial}${total}${details}${error}`;
}

export function coverageSummary(reports) {
  if (!reports?.length) return '尚未抓取来源数据。';
  return reports.map(sourceCoverageLine).join('；') + '。';
}

export function sourceLinks(candidate) {
  const l = candidate.listing;
  return `[${l.sourceName ?? l.source} 原房源页](${l.sourceUrl})`;
}

export function compactCard(candidate) {
  const l = candidate.listing;
  const tags = candidate.keyTags ?? [];
  const lines = [`- ${tags.map((tag) => `【${tag}】`).join(' ')}`, `  ${l.title}`, `  [${l.sourceName ?? l.source} 原房源页](${l.sourceUrl})`];
  if (candidate.cautions?.length) lines.push(`  待核实：${candidate.cautions.join('；')}`);
  if (candidate.duplicateWarning) lines.push(`  去重提示：${candidate.duplicateWarning}`);
  return lines.join('\n');
}
