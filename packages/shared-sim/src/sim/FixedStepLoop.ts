export interface FixedStepLoopOptions {
  tickRate: number;
  maxFrameDeltaMs?: number;
  maxStepsPerFrame?: number;
}

export interface FixedStepAdvanceResult {
  ticksExecuted: number;
  alpha: number;
  clampedDeltaMs: number;
  droppedMs: number;
}

const STEP_THRESHOLD = 1000;
const STEP_EPSILON = 1e-6;

/**
 * Refresh-rate-independent fixed timestep accumulator.
 * Uses `ms * tickRate` accumulator units so common display rates (60/120/144/240Hz)
 * divide into 30Hz ticks with negligible drift and expose interpolation `alpha` in [0, 1).
 */
export class FixedStepLoop {
  readonly tickRate: number;
  readonly fixedStepMs: number;
  readonly maxFrameDeltaMs: number;
  readonly maxStepsPerFrame: number;

  private accumulatorUnits = 0;

  constructor(options: FixedStepLoopOptions) {
    if (!Number.isInteger(options.tickRate) || options.tickRate <= 0) {
      throw new Error(`tickRate must be a positive integer, got ${options.tickRate}`);
    }
    this.tickRate = options.tickRate;
    this.fixedStepMs = 1000 / options.tickRate;
    this.maxFrameDeltaMs = options.maxFrameDeltaMs ?? 250;
    this.maxStepsPerFrame = options.maxStepsPerFrame ?? 5;
  }

  reset(): void {
    this.accumulatorUnits = 0;
  }

  getAlpha(): number {
    return Math.min(1, Math.max(0, this.accumulatorUnits / STEP_THRESHOLD));
  }

  advance(frameDeltaMs: number, onTick: () => void): FixedStepAdvanceResult {
    const safeDelta = Number.isFinite(frameDeltaMs) && frameDeltaMs > 0 ? frameDeltaMs : 0;
    const clampedDeltaMs = Math.min(safeDelta, this.maxFrameDeltaMs);

    this.accumulatorUnits += clampedDeltaMs * this.tickRate;

    let ticksExecuted = 0;
    while (
      this.accumulatorUnits >= STEP_THRESHOLD - STEP_EPSILON &&
      ticksExecuted < this.maxStepsPerFrame
    ) {
      this.accumulatorUnits = Math.max(0, this.accumulatorUnits - STEP_THRESHOLD);
      onTick();
      ticksExecuted += 1;
    }

    let droppedMs = 0;
    if (this.accumulatorUnits >= STEP_THRESHOLD - STEP_EPSILON) {
      droppedMs = this.accumulatorUnits / this.tickRate;
      this.accumulatorUnits = 0;
    }

    return {
      ticksExecuted,
      alpha: this.getAlpha(),
      clampedDeltaMs,
      droppedMs,
    };
  }
}
