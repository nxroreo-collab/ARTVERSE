/**
 * 手绘输入防抖与压感归一化引擎（Rope Stabilizer + Velocity Pressure）：
 * - 经典 Lazy Nezumi 绳索稳定器：指针拖动一根长度为 R 的绳子拉动笔尖，0~100 无级可调，鼠标也能画出丝滑长弧
 * - 自动压感适配：检测到真实数位板/触控笔压感直接保留；纯鼠标输入按运笔速度平滑映射为自然笔锋压感
 */

export interface StrokeSample {
  x: number;
  y: number;
  pressure: number; // 0~1
  t: number; // ms 时间戳
}

export class RopeStabilizer {
  private readonly radius: number;
  private tipX = 0;
  private tipY = 0;
  private initialized = false;

  /** stabilizer: 0~100（0 表示关闭防抖，100 表示强绳索拉线） */
  constructor(stabilizer: number, zoom = 1) {
    const clamped = Math.max(0, Math.min(100, stabilizer));
    this.radius = clamped <= 1 ? 0 : (clamped * 0.35) / Math.max(0.1, zoom);
  }

  push(sample: StrokeSample): StrokeSample {
    if (!this.initialized || this.radius <= 0) {
      this.tipX = sample.x;
      this.tipY = sample.y;
      this.initialized = true;
      return { ...sample };
    }
    const dx = sample.x - this.tipX;
    const dy = sample.y - this.tipY;
    const dist = Math.hypot(dx, dy);
    if (dist > this.radius) {
      const pull = dist - this.radius;
      this.tipX += (dx / dist) * pull;
      this.tipY += (dy / dist) * pull;
    } else {
      // 轻微弹性跟随，避免短笔画完全不动
      this.tipX += dx * 0.18;
      this.tipY += dy * 0.18;
    }
    return {
      x: Math.round(this.tipX * 100) / 100,
      y: Math.round(this.tipY * 100) / 100,
      pressure: sample.pressure,
      t: sample.t,
    };
  }
}

/**
 * 压感归一化与速度模拟：
 * - mode='pen'：严格使用硬件压感
 * - mode='velocity'：使用运笔速度模拟毛笔/钢笔粗细变化（慢粗快细，起笔/收笔自动锥形收锋）
 * - mode='auto'：若样本中存在真实硬件压感波动（不恒为 0 或 0.5），优先使用硬件压感，否则走速度模拟
 */
export function normalizeStrokePressures(
  samples: StrokeSample[],
  mode: 'auto' | 'velocity' | 'pen' = 'auto',
): StrokeSample[] {
  if (samples.length === 0) return [];
  if (samples.length === 1) return [{ ...samples[0], pressure: Math.max(0.2, samples[0].pressure || 0.6) }];

  const hasRealPressure =
    mode === 'pen' ||
    (mode === 'auto' &&
      samples.some((s) => Number.isFinite(s.pressure) && s.pressure > 0 && Math.abs(s.pressure - 0.5) > 0.04));

  if (hasRealPressure) {
    // 对真实压感做轻量 3 点滑动平均去毛刺
    return samples.map((s, i) => {
      const prev = samples[Math.max(0, i - 1)].pressure;
      const next = samples[Math.min(samples.length - 1, i + 1)].pressure;
      const smooth = Math.max(0.08, Math.min(1, (prev + s.pressure * 2 + next) / 4));
      return { ...s, pressure: Math.round(smooth * 1000) / 1000 };
    });
  }

  // 速度模拟压感
  const n = samples.length;
  let ema = 0.65;
  return samples.map((s, i) => {
    const prev = samples[Math.max(0, i - 1)];
    const dt = Math.max(4, s.t - prev.t);
    const dist = Math.hypot(s.x - prev.x, s.y - prev.y);
    const speed = dist / dt; // px / ms
    // speed ~ 0 -> p=0.95；speed >= 1.8 -> p=0.22
    const target = Math.max(0.22, Math.min(0.95, 0.95 - speed * 0.42));
    ema = ema * 0.72 + target * 0.28;

    // 起笔与收笔锥形收锋（前后各 12% 行程）
    const u = i / Math.max(1, n - 1);
    const taper = Math.min(1, u / 0.12, (1 - u) / 0.12);
    const tapered = Math.max(0.14, ema * (0.35 + 0.65 * taper));
    return { ...s, pressure: Math.round(tapered * 1000) / 1000 };
  });
}
