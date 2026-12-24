export interface RateStats {
  renderFps: number;
  simHz: number;
  windowMs: number;
}

interface SampleEntry {
  timeMs: number;
  ticks: number;
}

const CUTOFF_EPSILON_MS = 1e-6;

/**
 * Sliding-window performance monitor tracking Render FPS vs fixed-step Sim Hz independently.
 */
export class RateMonitor {
  private readonly windowMs: number;
  private readonly samples: SampleEntry[] = [];
  private totalWindowTicks = 0;
  private lastPrunedTimeMs: number | null = null;

  constructor(windowMs = 1000) {
    this.windowMs = Math.max(100, windowMs);
  }

  reset(): void {
    this.samples.length = 0;
    this.totalWindowTicks = 0;
    this.lastPrunedTimeMs = null;
  }

  recordFrame(nowMs: number, ticksExecuted: number): RateStats {
    const safeTicks = Math.max(0, Math.floor(ticksExecuted));
    this.samples.push({ timeMs: nowMs, ticks: safeTicks });
    this.totalWindowTicks += safeTicks;

    const cutoff = nowMs - this.windowMs + CUTOFF_EPSILON_MS;
    while (this.samples.length > 0 && (this.samples[0]?.timeMs ?? nowMs) <= cutoff) {
      const removed = this.samples.shift();
      if (removed) {
        this.totalWindowTicks -= removed.ticks;
        this.lastPrunedTimeMs = removed.timeMs;
      }
    }

    return this.getStats(nowMs);
  }

  getStats(nowMs?: number): RateStats {
    const count = this.samples.length;
    if (count === 0) {
      return { renderFps: 0, simHz: 0, windowMs: this.windowMs };
    }

    const last = nowMs ?? this.samples[count - 1]!.timeMs;

    if (this.lastPrunedTimeMs !== null) {
      const elapsedMs = last - this.lastPrunedTimeMs;
      if (elapsedMs <= 0) {
        return { renderFps: 0, simHz: 0, windowMs: this.windowMs };
      }
      return {
        renderFps: (count * 1000) / elapsedMs,
        simHz: (this.totalWindowTicks * 1000) / elapsedMs,
        windowMs: this.windowMs,
      };
    }

    // Warm-up phase before the first window has elapsed
    const first = this.samples[0]!.timeMs;
    const elapsedMs = last - first;
    if (elapsedMs <= 0) {
      return { renderFps: 0, simHz: 0, windowMs: this.windowMs };
    }

    const framesIntervalCount = Math.max(1, count - 1);
    const ticksInSpan = Math.max(0, this.totalWindowTicks - (this.samples[0]?.ticks ?? 0));
    return {
      renderFps: (framesIntervalCount * 1000) / elapsedMs,
      simHz: (ticksInSpan * 1000) / elapsedMs,
      windowMs: this.windowMs,
    };
  }
}
