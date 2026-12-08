/**
 * 字体字距调整（Kerning）解析器（纯 TypeScript，零外部依赖）：
 * - 支持 TrueType `kern` 表（Windows Format 0 / Apple Format 0 水平字距对）
 * - 支持 OpenType `GPOS` 表 `kern` 特性下的 LookupType 2（PairPos Format 1 逐对映射 + Format 2 ClassDef 矩阵）与 LookupType 9（ExtensionPos）
 * - 统一输出 KerningTable，提供 O(1) 的 `getKerning(leftGid, rightGid)`（字体单位）
 */

export interface KerningTable {
  hasKerning: boolean;
  /** 返回两个相邻 glyphId 之间的水平字距微调值（字体单位，负值表示拉近，如 AV / To / WA） */
  get(leftGid: number, rightGid: number): number;
}

const EMPTY_KERNING: KerningTable = {
  hasKerning: false,
  get: () => 0,
};

interface ClassPairSubtable {
  coverage: Set<number>;
  classDef1: Map<number, number>;
  classDef2: Map<number, number>;
  class2Count: number;
  values: Int16Array;
}

function u16(buf: Buffer, off: number): number {
  return buf.readUInt16BE(off);
}

function i16(buf: Buffer, off: number): number {
  return buf.readInt16BE(off);
}

function u32(buf: Buffer, off: number): number {
  return buf.readUInt32BE(off);
}

function tagAt(buf: Buffer, off: number): string {
  return String.fromCharCode(buf[off], buf[off + 1], buf[off + 2], buf[off + 3]);
}

function pairKey(left: number, right: number): number {
  return left * 65536 + right;
}

/* ------------------------------------------------------------------ TrueType kern 表 */

function parseKernTable(buf: Buffer, offset: number, length: number, pairs: Map<number, number>): void {
  const end = Math.min(buf.length, offset + length);
  if (offset + 4 > end) return;
  const version16 = u16(buf, offset);

  let p: number;
  let nTables: number;
  let isApple = false;

  if (version16 === 0) {
    // OpenType / Windows kern header: version(u16=0), nTables(u16)
    nTables = u16(buf, offset + 2);
    p = offset + 4;
  } else if (offset + 8 <= end && u32(buf, offset) === 0x00010000) {
    // Apple kern header: version(u32=0x00010000), nTables(u32)
    isApple = true;
    nTables = u32(buf, offset + 4);
    p = offset + 8;
  } else {
    return;
  }

  for (let t = 0; t < Math.min(nTables, 64); t += 1) {
    if (isApple) {
      if (p + 8 > end) break;
      const subLen = u32(buf, p);
      const coverage = u16(buf, p + 4);
      const format = coverage & 0xff;
      const isVertical = (coverage & 0x8000) !== 0;
      const isCrossStream = (coverage & 0x4000) !== 0;
      const subStart = p + 8;
      const subEnd = Math.min(end, p + subLen);
      if (format === 0 && !isVertical && !isCrossStream && subStart + 8 <= subEnd) {
        parseKernFormat0(buf, subStart, subEnd, pairs);
      }
      if (subLen < 8) break;
      p += subLen;
    } else {
      if (p + 6 > end) break;
      const subLen = u16(buf, p + 2);
      const coverage = u16(buf, p + 4);
      const format = (coverage >> 8) & 0xff;
      const isHorizontal = (coverage & 0x0001) !== 0;
      const isMinimum = (coverage & 0x0002) !== 0;
      const isCrossStream = (coverage & 0x0004) !== 0;
      const subStart = p + 6;
      const subEnd = Math.min(end, p + subLen);
      if (format === 0 && isHorizontal && !isMinimum && !isCrossStream && subStart + 8 <= subEnd) {
        parseKernFormat0(buf, subStart, subEnd, pairs);
      }
      if (subLen < 6) break;
      p += subLen;
    }
  }
}

function parseKernFormat0(buf: Buffer, start: number, end: number, pairs: Map<number, number>): void {
  const nPairs = u16(buf, start);
  let p = start + 8;
  for (let i = 0; i < nPairs && p + 6 <= end; i += 1) {
    const left = u16(buf, p);
    const right = u16(buf, p + 2);
    const value = i16(buf, p + 4);
    if (value !== 0) {
      pairs.set(pairKey(left, right), value);
    }
    p += 6;
  }
}

/* ------------------------------------------------------------------ OpenType GPOS PairPos */

function valueRecordSize(valueFormat: number): number {
  let bits = 0;
  let v = valueFormat & 0xff;
  while (v) {
    bits += v & 1;
    v >>= 1;
  }
  return bits * 2;
}

/** 读取 ValueRecord 中的 xAdvance（位掩码 0x0004） */
function readXAdvance(buf: Buffer, offset: number, valueFormat: number): number {
  if ((valueFormat & 0x0004) === 0) return 0;
  let fieldOff = offset;
  if (valueFormat & 0x0001) fieldOff += 2; // xPlacement
  if (valueFormat & 0x0002) fieldOff += 2; // yPlacement
  if (fieldOff + 2 > buf.length) return 0;
  return i16(buf, fieldOff);
}

function parseCoverage(buf: Buffer, offset: number, end: number): number[] {
  if (offset + 4 > end) return [];
  const format = u16(buf, offset);
  const glyphs: number[] = [];
  if (format === 1) {
    const count = u16(buf, offset + 2);
    let p = offset + 4;
    for (let i = 0; i < count && p + 2 <= end; i += 1) {
      glyphs.push(u16(buf, p));
      p += 2;
    }
  } else if (format === 2) {
    const count = u16(buf, offset + 2);
    let p = offset + 4;
    for (let i = 0; i < count && p + 6 <= end; i += 1) {
      const startGid = u16(buf, p);
      const endGid = u16(buf, p + 2);
      for (let g = startGid; g <= endGid && glyphs.length < 65536; g += 1) {
        glyphs.push(g);
      }
      p += 6;
    }
  }
  return glyphs;
}

function parseClassDef(buf: Buffer, offset: number, end: number): Map<number, number> {
  const map = new Map<number, number>();
  if (offset + 4 > end) return map;
  const format = u16(buf, offset);
  if (format === 1 && offset + 6 <= end) {
    const startGid = u16(buf, offset + 2);
    const count = u16(buf, offset + 4);
    let p = offset + 6;
    for (let i = 0; i < count && p + 2 <= end; i += 1) {
      const cls = u16(buf, p);
      if (cls !== 0) map.set(startGid + i, cls);
      p += 2;
    }
  } else if (format === 2) {
    const count = u16(buf, offset + 2);
    let p = offset + 4;
    let written = 0;
    const MAX_CLASSDEF_ENTRIES = 65536;
    for (let i = 0; i < count && p + 6 <= end; i += 1) {
      const startGid = u16(buf, p);
      const endGid = u16(buf, p + 2);
      const cls = u16(buf, p + 4);
      if (cls !== 0) {
        for (let g = startGid; g <= endGid; g += 1) {
          map.set(g, cls);
          written += 1;
          if (written >= MAX_CLASSDEF_ENTRIES) return map;
        }
      }
      p += 6;
    }
  }
  return map;
}

const MAX_CLASS_TABLES = 64;
const MAX_CLASS_TABLE_ELEMENTS = 1_000_000;

function parsePairPosSubtable(
  buf: Buffer,
  subOff: number,
  end: number,
  pairs: Map<number, number>,
  classTables: ClassPairSubtable[],
  budget: { totalClassElements: number },
): void {
  if (subOff + 10 > end) return;
  const posFormat = u16(buf, subOff);
  const covOff = subOff + u16(buf, subOff + 2);
  const vf1 = u16(buf, subOff + 4);
  const vf2 = u16(buf, subOff + 6);
  const vr1Size = valueRecordSize(vf1);
  const vr2Size = valueRecordSize(vf2);
  if ((vf1 & 0x0004) === 0) return; // 仅关心水平 xAdvance 字距调整

  if (posFormat === 1) {
    const pairSetCount = u16(buf, subOff + 8);
    const covered = parseCoverage(buf, covOff, end);
    const recSize = 2 + vr1Size + vr2Size;
    for (let i = 0; i < Math.min(pairSetCount, covered.length); i += 1) {
      const offPos = subOff + 10 + i * 2;
      if (offPos + 2 > end) break;
      const psOff = subOff + u16(buf, offPos);
      if (psOff + 2 > end) continue;
      const pairCount = u16(buf, psOff);
      let p = psOff + 2;
      const leftGid = covered[i];
      for (let j = 0; j < pairCount && p + recSize <= end; j += 1) {
        const rightGid = u16(buf, p);
        const xAdv = readXAdvance(buf, p + 2, vf1);
        if (xAdv !== 0) {
          const key = pairKey(leftGid, rightGid);
          if (!pairs.has(key)) pairs.set(key, xAdv);
        }
        p += recSize;
      }
    }
    return;
  }

  if (posFormat === 2 && subOff + 16 <= end) {
    if (classTables.length >= MAX_CLASS_TABLES) return;
    const classDef1Off = subOff + u16(buf, subOff + 8);
    const classDef2Off = subOff + u16(buf, subOff + 10);
    const class1Count = u16(buf, subOff + 12);
    const class2Count = u16(buf, subOff + 14);
    const elementCount = class1Count * class2Count;
    if (
      class1Count === 0 ||
      class2Count === 0 ||
      elementCount > 262144 ||
      budget.totalClassElements + elementCount > MAX_CLASS_TABLE_ELEMENTS
    ) {
      return;
    }
    const covered = parseCoverage(buf, covOff, end);
    if (covered.length === 0) return;
    const classDef1 = parseClassDef(buf, classDef1Off, end);
    const classDef2 = parseClassDef(buf, classDef2Off, end);

    const recordStride = vr1Size + vr2Size;
    const values = new Int16Array(elementCount);
    let hasNonZero = false;
    let p = subOff + 16;
    for (let c1 = 0; c1 < class1Count; c1 += 1) {
      for (let c2 = 0; c2 < class2Count; c2 += 1) {
        if (p + recordStride > end) break;
        const xAdv = readXAdvance(buf, p, vf1);
        if (xAdv !== 0) {
          values[c1 * class2Count + c2] = xAdv;
          hasNonZero = true;
        }
        p += recordStride;
      }
    }
    if (hasNonZero) {
      budget.totalClassElements += elementCount;
      classTables.push({
        coverage: new Set(covered),
        classDef1,
        classDef2,
        class2Count,
        values,
      });
    }
  }
}

function parseGposKerning(
  buf: Buffer,
  offset: number,
  length: number,
  pairs: Map<number, number>,
  classTables: ClassPairSubtable[],
): void {
  const end = Math.min(buf.length, offset + length);
  if (offset + 10 > end) return;
  const featureListOff = offset + u16(buf, offset + 6);
  const lookupListOff = offset + u16(buf, offset + 8);
  if (featureListOff + 2 > end || lookupListOff + 2 > end) return;

  // 收集 `kern` 特性引用的全部 Lookup 索引
  const kernLookups = new Set<number>();
  const featureCount = u16(buf, featureListOff);
  for (let i = 0; i < featureCount; i += 1) {
    const rec = featureListOff + 2 + i * 6;
    if (rec + 6 > end) break;
    const tag = tagAt(buf, rec);
    if (tag !== 'kern') continue;
    const fOff = featureListOff + u16(buf, rec + 4);
    if (fOff + 4 > end) continue;
    const lookupCount = u16(buf, fOff + 2);
    for (let j = 0; j < lookupCount; j += 1) {
      const lp = fOff + 4 + j * 2;
      if (lp + 2 > end) break;
      kernLookups.add(u16(buf, lp));
    }
  }
  if (kernLookups.size === 0) return;

  const totalLookups = u16(buf, lookupListOff);
  const budget = { totalClassElements: 0 };
  for (const lIdx of kernLookups) {
    if (lIdx >= totalLookups) continue;
    const lOffPtr = lookupListOff + 2 + lIdx * 2;
    if (lOffPtr + 2 > end) continue;
    const lOff = lookupListOff + u16(buf, lOffPtr);
    if (lOff + 6 > end) continue;
    const lookupType = u16(buf, lOff);
    const subCount = u16(buf, lOff + 4);
    for (let s = 0; s < subCount; s += 1) {
      const sOffPtr = lOff + 6 + s * 2;
      if (sOffPtr + 2 > end) break;
      const subOff = lOff + u16(buf, sOffPtr);
      if (lookupType === 2) {
        parsePairPosSubtable(buf, subOff, end, pairs, classTables, budget);
      } else if (lookupType === 9 && subOff + 8 <= end) {
        // ExtensionPos：解包到真实的 LookupType 2
        const extType = u16(buf, subOff + 2);
        const extOffset = u32(buf, subOff + 4);
        if (extType === 2) {
          parsePairPosSubtable(buf, subOff + extOffset, end, pairs, classTables, budget);
        }
      }
    }
  }
}

/* ------------------------------------------------------------------ 统一入口 */

export function parseKerningTables(
  buf: Buffer,
  kernRec: { offset: number; length: number } | undefined,
  gposRec: { offset: number; length: number } | undefined,
): KerningTable {
  const pairs = new Map<number, number>();
  const classTables: ClassPairSubtable[] = [];

  try {
    if (gposRec) parseGposKerning(buf, gposRec.offset, gposRec.length, pairs, classTables);
  } catch {
    /* 忽略异常 GPOS，退回 kern 表 */
  }
  try {
    if (kernRec) parseKernTable(buf, kernRec.offset, kernRec.length, pairs);
  } catch {
    /* 忽略异常 kern 表 */
  }

  if (pairs.size === 0 && classTables.length === 0) {
    return EMPTY_KERNING;
  }

  return {
    hasKerning: true,
    get(leftGid: number, rightGid: number): number {
      const direct = pairs.get(pairKey(leftGid, rightGid));
      if (direct !== undefined) return direct;
      for (const ct of classTables) {
        if (!ct.coverage.has(leftGid)) continue;
        const c1 = ct.classDef1.get(leftGid) ?? 0;
        const c2 = ct.classDef2.get(rightGid) ?? 0;
        const idx = c1 * ct.class2Count + c2;
        const v = ct.values[idx] ?? 0;
        if (v !== 0) return v;
      }
      return 0;
    },
  };
}
