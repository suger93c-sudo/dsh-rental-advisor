import { errorMessage } from './util.js';

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

function sniffImage(buffer) {
  if (!buffer || buffer.length < 12) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a) return 'image/png';
  if (buffer.subarray(0, 6).toString('ascii') === 'GIF87a' || buffer.subarray(0, 6).toString('ascii') === 'GIF89a') return 'image/gif';
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

export async function fetchImage(url, { signal, timeoutMs = 18_000, referer } = {}) {
  if (!url) throw new Error('图片地址为空');
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort(signal.reason ?? new Error('操作已取消'));
  if (signal?.aborted) controller.abort(signal.reason ?? new Error('操作已取消'));
  else signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error('图片下载超时'));
  }, timeoutMs);
  try {
    const headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
      Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    };
    if (referer) headers.Referer = referer;
    const response = await fetch(url, { headers, redirect: 'follow', signal: controller.signal });
    if (!response.ok) throw new Error(`图片下载失败：HTTP ${response.status}`);
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_IMAGE_BYTES) throw new Error('图片超过 15MB 上限');
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0) throw new Error('图片内容为空');
    if (arrayBuffer.byteLength > MAX_IMAGE_BYTES) throw new Error('图片超过 15MB 上限');
    const buffer = Buffer.from(arrayBuffer);
    const headerType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    const sniffed = sniffImage(buffer);
    const mediaType = sniffed ?? (headerType.startsWith('image/') ? headerType : null);
    if (!mediaType) throw new Error('返回内容不是可识别的图片');
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mediaType)) {
      throw new Error(`暂不支持该图片格式：${mediaType}`);
    }
    return { data: new Uint8Array(arrayBuffer), mediaType, bytes: arrayBuffer.byteLength };
  } catch (error) {
    if (timedOut) throw new Error('图片下载超时');
    throw new Error(errorMessage(error));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
