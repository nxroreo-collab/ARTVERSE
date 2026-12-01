/**
 * 零依赖 PNG 解码 + 像素对比，供视觉回归测试使用。
 *
 * 只支持 Chrome 截图会产出的形态：8bit、非隔行、colorType 0/2/4/6。
 * 遇到其它形态直接报错而不是静默返回「一样」，避免假通过。
 */
import zlib from 'node:zlib';

const SIGNATURE = 0x89504e47;

function unfilterRow(filter, cur, prev, bpp) {
  const n = cur.length;
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < n; i += 1) cur[i] = (cur[i] + cur[i - bpp]) & 0xff;
      return;
    case 2:
      for (let i = 0; i < n; i += 1) cur[i] = (cur[i] + prev[i]) & 0xff;
      return;
    case 3:
      for (let i = 0; i < n; i += 1) {
        const left = i >= bpp ? cur[i - bpp] : 0;
        cur[i] = (cur[i] + ((left + prev[i]) >> 1)) & 0xff;
      }
      return;
    case 4:
      for (let i = 0; i < n; i += 1) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        cur[i] = (cur[i] + pred) & 0xff;
      }
      return;
    default:
      throw new Error(`未知 PNG 行过滤器：${filter}`);
  }
}

/** 解码 PNG → { width, height, rgba } */
export function decodePng(buffer) {
  if (buffer.length < 8 || buffer.readUInt32BE(0) !== SIGNATURE) throw new Error('不是 PNG 文件');
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];

  while (pos + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + length;
  }

  if (bitDepth !== 8) throw new Error(`仅支持 8bit PNG，实际 ${bitDepth}bit`);
  if (interlace !== 0) throw new Error('不支持隔行扫描 PNG');
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType];
  if (!channels) throw new Error(`不支持的 colorType：${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const rgba = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const cur = Buffer.alloc(stride);
  let read = 0;

  for (let y = 0; y < height; y += 1) {
    const filter = raw[read];
    read += 1;
    raw.copy(cur, 0, read, read + stride);
    read += stride;
    unfilterRow(filter, cur, prev, channels);

    for (let x = 0; x < width; x += 1) {
      const s = x * channels;
      const d = (y * width + x) * 4;
      if (channels === 3 || channels === 4) {
        rgba[d] = cur[s];
        rgba[d + 1] = cur[s + 1];
        rgba[d + 2] = cur[s + 2];
        rgba[d + 3] = channels === 4 ? cur[s + 3] : 255;
      } else if (channels === 2) {
        rgba[d] = rgba[d + 1] = rgba[d + 2] = cur[s];
        rgba[d + 3] = cur[s + 1];
      } else {
        rgba[d] = rgba[d + 1] = rgba[d + 2] = cur[s];
        rgba[d + 3] = 255;
      }
    }
    cur.copy(prev);
  }

  return { width, height, rgba };
}

/**
 * 对比两张图：逐像素比较，任一通道差值超过 tolerance 即算「变了」。
 * @returns {{ sameSize: boolean; width: number; height: number; changed: number; total: number; ratio: number; message: string }}
 */
export function diffImages(actual, expected, { tolerance = 12 } = {}) {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    return {
      sameSize: false,
      width: actual.width,
      height: actual.height,
      changed: actual.width * actual.height,
      total: actual.width * actual.height,
      ratio: 1,
      message: `尺寸不同：实际 ${actual.width}×${actual.height}，基线 ${expected.width}×${expected.height}`,
    };
  }

  const total = actual.width * actual.height;
  let changed = 0;
  for (let i = 0; i < actual.rgba.length; i += 4) {
    if (
      Math.abs(actual.rgba[i] - expected.rgba[i]) > tolerance ||
      Math.abs(actual.rgba[i + 1] - expected.rgba[i + 1]) > tolerance ||
      Math.abs(actual.rgba[i + 2] - expected.rgba[i + 2]) > tolerance ||
      Math.abs(actual.rgba[i + 3] - expected.rgba[i + 3]) > tolerance
    ) {
      changed += 1;
    }
  }

  const ratio = changed / total;
  return {
    sameSize: true,
    width: actual.width,
    height: actual.height,
    changed,
    total,
    ratio,
    message: `${(ratio * 100).toFixed(3)}% 像素不同（${changed}/${total}）`,
  };
}
