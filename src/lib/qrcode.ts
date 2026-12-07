/**
 * 零依赖纯本地 QR Code（Byte 模式，ECC Level L，Version 1~6）生成器。
 * 用于在设置页把局域网 / 外网访问地址离线渲染为可扫码的 SVG，绝不请求任何外部 CDN。
 */

// Version 1..6（ECC Level L）容量参数：[总数据码字数, 单块纠错码字数, 块数, 对齐定位中心坐标]
const VERSIONS: { dataCodewords: number; ecPerBlock: number; blocks: number; align: number[] }[] = [
  { dataCodewords: 19, ecPerBlock: 7, blocks: 1, align: [] }, // V1 (21x21)
  { dataCodewords: 34, ecPerBlock: 10, blocks: 1, align: [6, 18] }, // V2 (25x25)
  { dataCodewords: 55, ecPerBlock: 15, blocks: 1, align: [6, 22] }, // V3 (29x29)
  { dataCodewords: 80, ecPerBlock: 20, blocks: 1, align: [6, 26] }, // V4 (33x33)
  { dataCodewords: 108, ecPerBlock: 26, blocks: 1, align: [6, 30] }, // V5 (37x37)
  { dataCodewords: 136, ecPerBlock: 18, blocks: 2, align: [6, 34] }, // V6 (41x41)
];

/* ------------------------------------------------------------------ GF(256) 与 Reed-Solomon */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: number[], ecLen: number): number[] {
  const gen = rsGenerator(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const byte of data) {
    const factor = byte ^ rem.shift()!;
    rem.push(0);
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i += 1) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

/* ------------------------------------------------------------------ 矩阵绘制 */

function formatBits(mask: number): number {
  // ECC Level L = 01，与 3 位 mask 拼成 5 位数据，再求 BCH(15,5) 校验并与 0x5412 异或
  const data = (0b01 << 3) | (mask & 7);
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function placeFinder(grid: number[][], reserved: boolean[][], row: number, col: number): void {
  const size = grid.length;
  for (let dr = -1; dr <= 7; dr += 1) {
    for (let dc = -1; dc <= 7; dc += 1) {
      const r = row + dr;
      const c = col + dc;
      if (r < 0 || c < 0 || r >= size || c >= size) continue;
      const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const border = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      grid[r][c] = inside && (border || core) ? 1 : 0;
      reserved[r][c] = true;
    }
  }
}

function placeAlignment(grid: number[][], reserved: boolean[][], row: number, col: number): void {
  for (let dr = -2; dr <= 2; dr += 1) {
    for (let dc = -2; dc <= 2; dc += 1) {
      const r = row + dr;
      const c = col + dc;
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      grid[r][c] = dist === 0 || dist === 2 ? 1 : 0;
      reserved[r][c] = true;
    }
  }
}

function writeFormat(grid: number[][], reserved: boolean[][], mask: number): void {
  const size = grid.length;
  const bits = formatBits(mask);
  const bit = (i: number) => (bits >>> i) & 1;

  for (let i = 0; i <= 5; i += 1) {
    grid[8][i] = bit(14 - i);
    reserved[8][i] = true;
  }
  grid[8][7] = bit(8);
  grid[8][8] = bit(7);
  grid[7][8] = bit(6);
  reserved[8][7] = reserved[8][8] = reserved[7][8] = true;
  for (let i = 0; i <= 5; i += 1) {
    grid[5 - i][8] = bit(5 - i);
    reserved[5 - i][8] = true;
  }

  for (let i = 0; i <= 7; i += 1) {
    grid[8][size - 1 - i] = bit(i);
    reserved[8][size - 1 - i] = true;
  }
  for (let i = 0; i <= 6; i += 1) {
    grid[size - 7 + i][8] = bit(14 - i);
    reserved[size - 7 + i][8] = true;
  }
  grid[size - 8][8] = 1; // 固定暗点
  reserved[size - 8][8] = true;
}

function penaltyScore(grid: number[][]): number {
  const n = grid.length;
  let score = 0;
  let dark = 0;
  for (let r = 0; r < n; r += 1) {
    let runRow = 1;
    let runCol = 1;
    for (let c = 0; c < n; c += 1) {
      if (grid[r][c]) dark += 1;
      if (c > 0) {
        if (grid[r][c] === grid[r][c - 1]) runRow += 1;
        else {
          if (runRow >= 5) score += 3 + (runRow - 5);
          runRow = 1;
        }
        if (grid[c][r] === grid[c - 1][r]) runCol += 1;
        else {
          if (runCol >= 5) score += 3 + (runCol - 5);
          runCol = 1;
        }
      }
      if (r < n - 1 && c < n - 1) {
        const v = grid[r][c];
        if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) score += 3;
      }
    }
    if (runRow >= 5) score += 3 + (runRow - 5);
    if (runCol >= 5) score += 3 + (runCol - 5);
  }
  const ratio = Math.abs((dark * 100) / (n * n) - 50);
  score += Math.floor(ratio / 5) * 10;
  return score;
}

export interface QrSvgResult {
  size: number;
  path: string;
}

/** 将短文本（如局域网/外网网址，UTF-8 ≤ 134 字节）编码为 QR SVG 路径数据 */
export function buildQrSvg(text: string): QrSvgResult | null {
  const bytes = Array.from(new TextEncoder().encode(text));
  const versionIdx = VERSIONS.findIndex((v) => bytes.length + 2 <= v.dataCodewords);
  if (versionIdx < 0) return null;

  const spec = VERSIONS[versionIdx];
  const version = versionIdx + 1;
  const size = 17 + version * 4;

  // 1. 构建数据位流：Byte 模式(0100) + 8 位长度 + 字节 + 终止符 + 补齐码字
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const totalDataBits = spec.dataCodewords * 8;
  pushBits(0, Math.min(4, totalDataBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let w = 0;
    for (let j = 0; j < 8; j += 1) w = (w << 1) | bits[i + j];
    dataWords.push(w);
  }
  let padToggle = true;
  while (dataWords.length < spec.dataCodewords) {
    dataWords.push(padToggle ? 0xec : 0x11);
    padToggle = !padToggle;
  }

  // 2. 分块计算 Reed-Solomon 纠错码字并交错
  const blockSize = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const chunk = dataWords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(chunk);
    ecBlocks.push(rsEncode(chunk, spec.ecPerBlock));
  }

  const codewords: number[] = [];
  for (let i = 0; i < blockSize; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) codewords.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) codewords.push(ecBlocks[b][i]);
  }

  const streamBits: number[] = [];
  for (const w of codewords) {
    for (let i = 7; i >= 0; i -= 1) streamBits.push((w >>> i) & 1);
  }

  // 3. 布置固定功能图形（定位、定时、对齐与格式预留区）
  const baseGrid = Array.from({ length: size }, () => new Array<number>(size).fill(0));
  const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));

  placeFinder(baseGrid, reserved, 0, 0);
  placeFinder(baseGrid, reserved, 0, size - 7);
  placeFinder(baseGrid, reserved, size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    baseGrid[6][i] = i % 2 === 0 ? 1 : 0;
    baseGrid[i][6] = i % 2 === 0 ? 1 : 0;
    reserved[6][i] = true;
    reserved[i][6] = true;
  }

  for (const r of spec.align) {
    for (const c of spec.align) {
      if (reserved[r][c]) continue;
      placeAlignment(baseGrid, reserved, r, c);
    }
  }
  writeFormat(baseGrid, reserved, 0);

  // 4. 在 8 种掩码中选择惩罚最低的一种
  let bestGrid: number[][] | null = null;
  let bestScore = Infinity;

  for (let mask = 0; mask < 8; mask += 1) {
    const grid = baseGrid.map((row) => row.slice());
    let bitIdx = 0;
    let upward = true;

    for (let col = size - 1; col >= 1; col -= 2) {
      if (col === 6) col -= 1;
      for (let i = 0; i < size; i += 1) {
        const row = upward ? size - 1 - i : i;
        for (let dc = 0; dc < 2; dc += 1) {
          const c = col - dc;
          if (reserved[row][c]) continue;
          const v = bitIdx < streamBits.length ? streamBits[bitIdx++] : 0;
          grid[row][c] = maskBit(mask, row, c) ? v ^ 1 : v;
        }
      }
      upward = !upward;
    }

    writeFormat(grid, reserved, mask);
    const score = penaltyScore(grid);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = grid;
    }
  }

  if (!bestGrid) return null;

  const quiet = 2;
  const parts: string[] = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (bestGrid[r][c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return { size: size + quiet * 2, path: parts.join('') };
}
