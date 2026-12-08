/**
 * 纯 TypeScript 的 OpenType CFF (v1) / Type 2 CharString 轮廓解析器（零外部依赖）：
 * - 支持常规 Name-keyed OTF（如各类西文/商业 OTF）与 CID-keyed CJK OTF（如思源黑体 / 思源宋体 `FDArray` + `FDSelect`）
 * - 支持 Global Subr / Local Subr 子程序调用（含标准 bias 计算）与 HintMask/CntrMask 掩码消费
 * - 输出与 server/lib/ttf.ts 完全一致的 SVG 路径指令（M / L / C / Z），y 向下、基线 y = 0、em 单位
 */

export interface CffFontData {
  charStrings: Buffer[];
  globalSubrs: Buffer[];
  localSubrsByFd: Buffer[][];
  /** CID 字体按 glyphId 选择对应的 FD（Font DICT）索引；非 CID 字体恒返回 0 */
  selectFd: (gid: number) => number;
}

const r4 = (v: number): string => {
  const n = Math.round(v * 10000) / 10000;
  return n === 0 ? '0' : String(n);
};

/* ------------------------------------------------------------------ CFF INDEX & DICT */

function readUIntBE(buf: Buffer, offset: number, size: number): number {
  let v = 0;
  for (let i = 0; i < size; i += 1) {
    v = v * 256 + buf[offset + i];
  }
  return v;
}

function readCffIndex(buf: Buffer, offset: number): { items: Buffer[]; nextOffset: number } {
  if (offset < 0 || offset + 2 > buf.length) {
    return { items: [], nextOffset: buf.length };
  }
  const count = buf.readUInt16BE(offset);
  if (count === 0) {
    return { items: [], nextOffset: offset + 2 };
  }
  if (offset + 3 > buf.length) {
    throw new Error('CFF INDEX 头部越界');
  }
  const offSize = buf[offset + 2];
  if (!Number.isInteger(offSize) || offSize < 1 || offSize > 4) {
    throw new Error(`CFF INDEX offSize 非法（${offSize}）`);
  }
  const offsetsStart = offset + 3;
  const offsetsBytes = (count + 1) * offSize;
  const dataBase = offsetsStart + offsetsBytes - 1; // CFF 偏移为 1-based
  if (offsetsStart + offsetsBytes > buf.length) {
    throw new Error('CFF INDEX 偏移表越界');
  }
  const items: Buffer[] = new Array(count);
  let prev = readUIntBE(buf, offsetsStart, offSize);
  for (let i = 0; i < count; i += 1) {
    const next = readUIntBE(buf, offsetsStart + (i + 1) * offSize, offSize);
    const start = Math.max(0, dataBase + prev);
    const end = Math.min(buf.length, Math.max(start, dataBase + next));
    items[i] = buf.subarray(start, end);
    prev = next;
  }
  const totalEnd = Math.min(buf.length, dataBase + prev);
  return { items, nextOffset: totalEnd };
}

function parseBcdFloat(buf: Buffer, start: number): { value: number; next: number } {
  let s = '';
  let p = start;
  while (p < buf.length) {
    const byte = buf[p++];
    for (const nib of [(byte >> 4) & 0x0f, byte & 0x0f]) {
      if (nib <= 9) s += String(nib);
      else if (nib === 0x0a) s += '.';
      else if (nib === 0x0b) s += 'E';
      else if (nib === 0x0c) s += 'E-';
      else if (nib === 0x0e) s += '-';
      else if (nib === 0x0f) {
        const val = Number.parseFloat(s);
        return { value: Number.isFinite(val) ? val : 0, next: p };
      }
    }
  }
  const val = Number.parseFloat(s);
  return { value: Number.isFinite(val) ? val : 0, next: p };
}

function parseCffDict(buf: Buffer): Map<number, number[]> {
  const dict = new Map<number, number[]>();
  const operands: number[] = [];
  let i = 0;
  while (i < buf.length) {
    const b0 = buf[i++];
    if (b0 <= 21) {
      let op = b0;
      if (b0 === 12 && i < buf.length) {
        op = 1200 + buf[i++];
      }
      dict.set(op, operands.slice());
      operands.length = 0;
    } else if (b0 === 28 && i + 1 < buf.length) {
      operands.push(buf.readInt16BE(i));
      i += 2;
    } else if (b0 === 29 && i + 3 < buf.length) {
      operands.push(buf.readInt32BE(i));
      i += 4;
    } else if (b0 === 30) {
      const parsed = parseBcdFloat(buf, i);
      operands.push(parsed.value);
      i = parsed.next;
    } else if (b0 >= 32 && b0 <= 246) {
      operands.push(b0 - 139);
    } else if (b0 >= 247 && b0 <= 250 && i < buf.length) {
      operands.push((b0 - 247) * 256 + buf[i++] + 108);
    } else if (b0 >= 251 && b0 <= 254 && i < buf.length) {
      operands.push(-(b0 - 251) * 256 - buf[i++] - 108);
    } else {
      break;
    }
  }
  return dict;
}

function parseFdSelect(cff: Buffer, offset: number, numGlyphs: number): (gid: number) => number {
  if (offset <= 0 || offset >= cff.length) return () => 0;
  const format = cff[offset];
  if (format === 0) {
    const base = offset + 1;
    return (gid: number) => (gid >= 0 && base + gid < cff.length ? cff[base + gid] : 0);
  }
  if (format === 3 && offset + 3 <= cff.length) {
    const nRanges = cff.readUInt16BE(offset + 1);
    const ranges: { first: number; fd: number }[] = [];
    let p = offset + 3;
    for (let i = 0; i < nRanges && p + 3 <= cff.length; i += 1) {
      ranges.push({ first: cff.readUInt16BE(p), fd: cff[p + 2] });
      p += 3;
    }
    const sentinel = p + 2 <= cff.length ? cff.readUInt16BE(p) : numGlyphs;
    return (gid: number) => {
      if (gid < 0 || gid >= sentinel || ranges.length === 0) return 0;
      let lo = 0;
      let hi = ranges.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const nextFirst = mid + 1 < ranges.length ? ranges[mid + 1].first : sentinel;
        if (gid < ranges[mid].first) hi = mid - 1;
        else if (gid >= nextFirst) lo = mid + 1;
        else return ranges[mid].fd;
      }
      return 0;
    };
  }
  return () => 0;
}

function loadLocalSubrs(cff: Buffer, privEntry: number[] | undefined): Buffer[] {
  if (!privEntry || privEntry.length < 2) return [];
  const [privSize, privOffset] = privEntry;
  if (privSize <= 0 || privOffset <= 0 || privOffset + privSize > cff.length) return [];
  const privDict = parseCffDict(cff.subarray(privOffset, privOffset + privSize));
  const subrsRel = privDict.get(19)?.[0];
  if (!subrsRel || subrsRel <= 0) return [];
  return readCffIndex(cff, privOffset + subrsRel).items;
}

/** 解析整个 CFF 表（子缓冲区：从 CFF 表头 0 开始） */
export function parseCffTable(cff: Buffer): CffFontData {
  if (cff.length < 4) throw new Error('CFF 表长度不足');
  const major = cff[0];
  const hdrSize = cff[2];
  if (major !== 1) throw new Error(`暂仅支持 CFF v1（当前版本 ${major}）`);
  if (hdrSize < 4 || hdrSize > cff.length) throw new Error(`CFF 头部长度非法（${hdrSize}）`);

  const nameIdx = readCffIndex(cff, hdrSize);
  const topDictIdx = readCffIndex(cff, nameIdx.nextOffset);
  if (topDictIdx.items.length === 0) throw new Error('CFF Top DICT 为空');
  const stringIdx = readCffIndex(cff, topDictIdx.nextOffset);
  const globalSubrIdx = readCffIndex(cff, stringIdx.nextOffset);

  const topDict = parseCffDict(topDictIdx.items[0]);
  const charStringsOff = topDict.get(17)?.[0];
  if (charStringsOff === undefined || charStringsOff <= 0) {
    throw new Error('CFF 缺少 CharStrings 偏移');
  }
  const charStrings = readCffIndex(cff, charStringsOff).items;

  // CID-keyed 字体（如思源黑体/宋体 OTF）具有 FDArray (1236) 与 FDSelect (1237)
  const fdArrayOff = topDict.get(1236)?.[0];
  const fdSelectOff = topDict.get(1237)?.[0];
  let localSubrsByFd: Buffer[][] = [];
  let selectFd: (gid: number) => number = () => 0;

  if (fdArrayOff !== undefined && fdArrayOff > 0) {
    const fdIdx = readCffIndex(cff, fdArrayOff);
    localSubrsByFd = fdIdx.items.map((fdBuf) => {
      const fdDict = parseCffDict(fdBuf);
      return loadLocalSubrs(cff, fdDict.get(18));
    });
    if (fdSelectOff !== undefined && fdSelectOff > 0) {
      selectFd = parseFdSelect(cff, fdSelectOff, charStrings.length);
    }
  } else {
    localSubrsByFd = [loadLocalSubrs(cff, topDict.get(18))];
  }

  return {
    charStrings,
    globalSubrs: globalSubrIdx.items,
    localSubrsByFd,
    selectFd,
  };
}

/* ------------------------------------------------------------------ Type 2 CharString 虚拟机 */

function subrBias(count: number): number {
  if (count < 1240) return 107;
  if (count < 33900) return 1131;
  return 32768;
}

export interface CffOutlineTransform {
  upem: number;
  cursorEm: number;
  baselineYEm: number;
}

/** 执行单个字形的 Type 2 CharString，向 cmds 追加 em 坐标的 SVG path 指令（y 向下） */
export function renderCffGlyph(
  cff: CffFontData,
  gid: number,
  tx: CffOutlineTransform,
  cmds: string[],
): void {
  const cs = cff.charStrings[gid];
  if (!cs || cs.length === 0) return;

  const fdIdx = cff.selectFd(gid);
  const localSubrs = cff.localSubrsByFd[fdIdx] ?? cff.localSubrsByFd[0] ?? [];
  const localBias = subrBias(localSubrs.length);
  const globalBias = subrBias(cff.globalSubrs.length);

  const stack: number[] = [];
  const transient = new Array<number>(32).fill(0);
  const budget = {
    ops: 0,
    maxOps: 50_000,
    subrCalls: 0,
    maxSubrCalls: 10_000,
    cmdsAdded: 0,
    maxCmds: 20_000,
  };
  const MAX_STACK = 64;
  let x = 0;
  let y = 0;
  let hasWidth = false;
  let nStems = 0;
  let pathOpen = false;
  let ended = false;

  const pushStack = (...vals: number[]): boolean => {
    if (stack.length + vals.length > MAX_STACK) {
      ended = true;
      return false;
    }
    stack.push(...vals);
    return true;
  };

  const pushCmd = (cmd: string): boolean => {
    if (budget.cmdsAdded >= budget.maxCmds) {
      ended = true;
      return false;
    }
    cmds.push(cmd);
    budget.cmdsAdded += 1;
    return true;
  };

  const fx = (v: number) => r4(tx.cursorEm + v / tx.upem);
  const fy = (v: number) => r4(tx.baselineYEm - v / tx.upem);

  const moveTo = (nx: number, ny: number) => {
    if (ended) return;
    if (pathOpen && !pushCmd('Z')) return;
    x = nx;
    y = ny;
    if (!pushCmd(`M ${fx(x)} ${fy(y)}`)) return;
    pathOpen = true;
  };

  const lineTo = (nx: number, ny: number) => {
    if (ended) return;
    x = nx;
    y = ny;
    pushCmd(`L ${fx(x)} ${fy(y)}`);
  };

  const curveTo = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    if (ended) return;
    if (!pushCmd(`C ${fx(x1)} ${fy(y1)} ${fx(x2)} ${fy(y2)} ${fx(x3)} ${fy(y3)}`)) return;
    x = x3;
    y = y3;
  };

  const consumeWidthIfNeeded = (expectedParity: 0 | 1) => {
    if (hasWidth) return;
    if (stack.length % 2 === expectedParity) {
      stack.shift();
    }
    hasWidth = true;
  };

  const run = (code: Buffer, depth: number) => {
    if (depth > 16 || ended) return;
    let i = 0;
    while (i < code.length && !ended) {
      if (++budget.ops > budget.maxOps) {
        ended = true;
        break;
      }
      const b0 = code[i++];

      // 数值操作数
      if (b0 >= 32 && b0 <= 246) {
        pushStack(b0 - 139);
        continue;
      }
      if (b0 >= 247 && b0 <= 250 && i < code.length) {
        pushStack((b0 - 247) * 256 + code[i++] + 108);
        continue;
      }
      if (b0 >= 251 && b0 <= 254 && i < code.length) {
        pushStack(-(b0 - 251) * 256 - code[i++] - 108);
        continue;
      }
      if (b0 === 28 && i + 1 < code.length) {
        pushStack(code.readInt16BE(i));
        i += 2;
        continue;
      }
      if (b0 === 255 && i + 3 < code.length) {
        pushStack(code.readInt32BE(i) / 65536);
        i += 4;
        continue;
      }

      // 操作码
      switch (b0) {
        case 1: // hstem
        case 3: // vstem
        case 18: // hstemhm
        case 23: // vstemhm
          consumeWidthIfNeeded(1);
          nStems += Math.floor(stack.length / 2);
          stack.length = 0;
          break;

        case 19: // hintmask
        case 20: // cntrmask
          consumeWidthIfNeeded(1);
          nStems += Math.floor(stack.length / 2);
          stack.length = 0;
          i += Math.ceil(nStems / 8);
          break;

        case 4: // vmoveto
          consumeWidthIfNeeded(0);
          if (stack.length >= 1) moveTo(x, y + stack[0]);
          stack.length = 0;
          break;

        case 21: // rmoveto
          consumeWidthIfNeeded(1);
          if (stack.length >= 2) moveTo(x + stack[0], y + stack[1]);
          stack.length = 0;
          break;

        case 22: // hmoveto
          consumeWidthIfNeeded(0);
          if (stack.length >= 1) moveTo(x + stack[0], y);
          stack.length = 0;
          break;

        case 5: { // rlineto
          let k = 0;
          while (k + 1 < stack.length) {
            lineTo(x + stack[k], y + stack[k + 1]);
            k += 2;
          }
          stack.length = 0;
          break;
        }

        case 6: // hlineto
        case 7: { // vlineto
          let horiz = b0 === 6;
          for (let k = 0; k < stack.length; k += 1) {
            if (horiz) lineTo(x + stack[k], y);
            else lineTo(x, y + stack[k]);
            horiz = !horiz;
          }
          stack.length = 0;
          break;
        }

        case 8: { // rrcurveto
          let k = 0;
          while (k + 5 < stack.length) {
            const x1 = x + stack[k];
            const y1 = y + stack[k + 1];
            const x2 = x1 + stack[k + 2];
            const y2 = y1 + stack[k + 3];
            const x3 = x2 + stack[k + 4];
            const y3 = y2 + stack[k + 5];
            curveTo(x1, y1, x2, y2, x3, y3);
            k += 6;
          }
          stack.length = 0;
          break;
        }

        case 24: { // rcurveline
          let k = 0;
          while (k + 7 < stack.length) {
            const x1 = x + stack[k];
            const y1 = y + stack[k + 1];
            const x2 = x1 + stack[k + 2];
            const y2 = y1 + stack[k + 3];
            const x3 = x2 + stack[k + 4];
            const y3 = y2 + stack[k + 5];
            curveTo(x1, y1, x2, y2, x3, y3);
            k += 6;
          }
          if (k + 1 < stack.length) {
            lineTo(x + stack[k], y + stack[k + 1]);
          }
          stack.length = 0;
          break;
        }

        case 25: { // rlinecurve
          let k = 0;
          while (k + 7 < stack.length) {
            lineTo(x + stack[k], y + stack[k + 1]);
            k += 2;
          }
          if (k + 5 < stack.length) {
            const x1 = x + stack[k];
            const y1 = y + stack[k + 1];
            const x2 = x1 + stack[k + 2];
            const y2 = y1 + stack[k + 3];
            const x3 = x2 + stack[k + 4];
            const y3 = y2 + stack[k + 5];
            curveTo(x1, y1, x2, y2, x3, y3);
          }
          stack.length = 0;
          break;
        }

        case 26: { // vvcurveto
          let k = 0;
          let dx1 = 0;
          if (stack.length % 4 === 1) {
            dx1 = stack[k++];
          }
          while (k + 3 < stack.length) {
            const x1 = x + dx1;
            const y1 = y + stack[k];
            const x2 = x1 + stack[k + 1];
            const y2 = y1 + stack[k + 2];
            const x3 = x2;
            const y3 = y2 + stack[k + 3];
            curveTo(x1, y1, x2, y2, x3, y3);
            dx1 = 0;
            k += 4;
          }
          stack.length = 0;
          break;
        }

        case 27: { // hhcurveto
          let k = 0;
          let dy1 = 0;
          if (stack.length % 4 === 1) {
            dy1 = stack[k++];
          }
          while (k + 3 < stack.length) {
            const x1 = x + stack[k];
            const y1 = y + dy1;
            const x2 = x1 + stack[k + 1];
            const y2 = y1 + stack[k + 2];
            const x3 = x2 + stack[k + 3];
            const y3 = y2;
            curveTo(x1, y1, x2, y2, x3, y3);
            dy1 = 0;
            k += 4;
          }
          stack.length = 0;
          break;
        }

        case 30: // vhcurveto
        case 31: { // hvcurveto
          let k = 0;
          let startVert = b0 === 30;
          while (k + 3 < stack.length) {
            const isLast = k + 4 >= stack.length || k + 5 === stack.length;
            const extra = isLast && k + 5 === stack.length ? stack[k + 4] : 0;
            if (startVert) {
              const x1 = x;
              const y1 = y + stack[k];
              const x2 = x1 + stack[k + 1];
              const y2 = y1 + stack[k + 2];
              const x3 = x2 + stack[k + 3];
              const y3 = y2 + extra;
              curveTo(x1, y1, x2, y2, x3, y3);
            } else {
              const x1 = x + stack[k];
              const y1 = y;
              const x2 = x1 + stack[k + 1];
              const y2 = y1 + stack[k + 2];
              const x3 = x2 + extra;
              const y3 = y2 + stack[k + 3];
              curveTo(x1, y1, x2, y2, x3, y3);
            }
            k += isLast && k + 5 === stack.length ? 5 : 4;
            startVert = !startVert;
          }
          stack.length = 0;
          break;
        }

        case 10: { // callsubr
          if (++budget.subrCalls > budget.maxSubrCalls) {
            ended = true;
            break;
          }
          const subIdx = (stack.pop() ?? 0) + localBias;
          const sub = localSubrs[subIdx];
          if (sub) run(sub, depth + 1);
          break;
        }

        case 29: { // callgsubr
          if (++budget.subrCalls > budget.maxSubrCalls) {
            ended = true;
            break;
          }
          const subIdx = (stack.pop() ?? 0) + globalBias;
          const sub = cff.globalSubrs[subIdx];
          if (sub) run(sub, depth + 1);
          break;
        }

        case 11: // return
          return;

        case 14: // endchar
          if (!hasWidth && stack.length > 0) hasWidth = true;
          stack.length = 0;
          ended = true;
          return;

        case 12: { // 双字节扩展指令
          if (i >= code.length) break;
          const b1 = code[i++];
          switch (b1) {
            case 34: { // hflex
              if (stack.length >= 7) {
                const x1 = x + stack[0], y1 = y;
                const x2 = x1 + stack[1], y2 = y1 + stack[2];
                const x3 = x2 + stack[3], y3 = y2;
                const x4 = x3 + stack[4], y4 = y3;
                const x5 = x4 + stack[5], y5 = y;
                const x6 = x5 + stack[6], y6 = y;
                curveTo(x1, y1, x2, y2, x3, y3);
                curveTo(x4, y4, x5, y5, x6, y6);
              }
              stack.length = 0;
              break;
            }
            case 35: { // flex
              if (stack.length >= 12) {
                const x1 = x + stack[0], y1 = y + stack[1];
                const x2 = x1 + stack[2], y2 = y1 + stack[3];
                const x3 = x2 + stack[4], y3 = y2 + stack[5];
                const x4 = x3 + stack[6], y4 = y3 + stack[7];
                const x5 = x4 + stack[8], y5 = y4 + stack[9];
                const x6 = x5 + stack[10], y6 = y5 + stack[11];
                curveTo(x1, y1, x2, y2, x3, y3);
                curveTo(x4, y4, x5, y5, x6, y6);
              }
              stack.length = 0;
              break;
            }
            case 36: { // hflex1
              if (stack.length >= 9) {
                const x1 = x + stack[0], y1 = y + stack[1];
                const x2 = x1 + stack[2], y2 = y1 + stack[3];
                const x3 = x2 + stack[4], y3 = y2;
                const x4 = x3 + stack[5], y4 = y3;
                const x5 = x4 + stack[6], y5 = y4 + stack[7];
                const x6 = x5 + stack[8], y6 = y;
                curveTo(x1, y1, x2, y2, x3, y3);
                curveTo(x4, y4, x5, y5, x6, y6);
              }
              stack.length = 0;
              break;
            }
            case 37: { // flex1
              if (stack.length >= 11) {
                const sx0 = x;
                const sy0 = y;
                const x1 = x + stack[0], y1 = y + stack[1];
                const x2 = x1 + stack[2], y2 = y1 + stack[3];
                const x3 = x2 + stack[4], y3 = y2 + stack[5];
                const x4 = x3 + stack[6], y4 = y3 + stack[7];
                const x5 = x4 + stack[8], y5 = y4 + stack[9];
                const isHoriz = Math.abs(x5 - sx0) > Math.abs(y5 - sy0);
                const x6 = isHoriz ? x5 + stack[10] : sx0;
                const y6 = isHoriz ? sy0 : y5 + stack[10];
                curveTo(x1, y1, x2, y2, x3, y3);
                curveTo(x4, y4, x5, y5, x6, y6);
              }
              stack.length = 0;
              break;
            }
            case 9: { const a = stack.pop() ?? 0; pushStack(Math.abs(a)); break; }
            case 10: { const b = stack.pop() ?? 0; const a = stack.pop() ?? 0; pushStack(a + b); break; }
            case 11: { const b = stack.pop() ?? 0; const a = stack.pop() ?? 0; pushStack(a - b); break; }
            case 12: { const b = stack.pop() ?? 1; const a = stack.pop() ?? 0; pushStack(b ? a / b : 0); break; }
            case 14: { const a = stack.pop() ?? 0; pushStack(-a); break; }
            case 18: { stack.pop(); break; }
            case 20: { const idx = Math.trunc(stack.pop() ?? 0); const val = stack.pop() ?? 0; if (idx >= 0 && idx < transient.length) transient[idx] = val; break; }
            case 21: { const idx = Math.trunc(stack.pop() ?? 0); pushStack(transient[idx] ?? 0); break; }
            case 22: { const v2 = stack.pop() ?? 0; const v1 = stack.pop() ?? 0; const s2 = stack.pop() ?? 0; const s1 = stack.pop() ?? 0; pushStack(v1 <= v2 ? s1 : s2); break; }
            case 24: { const b = stack.pop() ?? 0; const a = stack.pop() ?? 0; pushStack(a * b); break; }
            case 26: { const a = stack.pop() ?? 0; pushStack(Math.sqrt(Math.max(0, a))); break; }
            case 27: { const a = stack.pop() ?? 0; pushStack(a, a); break; }
            case 28: { const b = stack.pop() ?? 0; const a = stack.pop() ?? 0; pushStack(b, a); break; }
            default:
              stack.length = 0;
              break;
          }
          break;
        }

        default:
          stack.length = 0;
          break;
      }
    }
  };

  run(cs, 0);
  if (pathOpen) cmds.push('Z');
}
