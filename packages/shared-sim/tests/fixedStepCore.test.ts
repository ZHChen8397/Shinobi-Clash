import { describe, expect, it } from 'vitest';
import {
  FixedStepLoop,
  RateMonitor,
  SimulationWorld,
  loadDefaultGameConfig,
  type Direction4,
  type FighterInput,
  type TileCoord,
} from '../src/index.js';

const SCRIPTED_WAYPOINTS: readonly TileCoord[] = [
  { x: 10, y: 7 },
  { x: 10, y: 4 },
  { x: 6, y: 4 },
  { x: 6, y: 10 },
  { x: 14, y: 10 },
  { x: 14, y: 7 },
];

function buildScriptedInput(tick: number, offset: number): FighterInput {
  const phase = (tick + offset) % 50;
  const waypointIndex = Math.floor((tick + offset) / 50) % SCRIPTED_WAYPOINTS.length;
  const moveCommand = phase === 0 ? (SCRIPTED_WAYPOINTS[waypointIndex] ?? null) : null;
  const holdInDeadzone = phase >= 35 && phase < 45;
  const facings: readonly (Direction4 | null)[] = [null, 'N', 'E', 'S', 'W', null];
  const facingOverride = facings[Math.floor((tick + offset) / 29) % facings.length] ?? null;

  return { moveCommand, holdInDeadzone, facingOverride };
}

describe('[S0.2-U1] shared-sim — 30Hz 固定步長確定性核心與頻率監控', () => {
  it('在 30/60/120/144/240Hz 與浮動掉幀下執行 10 秒：應精準步進 300 Tick 且最終狀態雜湊一致', () => {
    const config = loadDefaultGameConfig();
    const durationMs = 10_000;
    const expectedTicks = 300;

    const runWithFrameDeltas = (deltas: number[]) => {
      const world = new SimulationWorld(config);
      world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 } });
      world.spawnFighter({ id: 'p2', team: 'blue', tile: { x: 14, y: 7 } });
      const loop = new FixedStepLoop({ tickRate: config.balance.tickRate });

      for (const dt of deltas) {
        loop.advance(dt, () => {
          const tick = world.getTick();
          world.step({
            p1: buildScriptedInput(tick, 0),
            p2: buildScriptedInput(tick, 17),
          });
        });
      }

      return {
        tick: world.getTick(),
        hash: world.getStateHash(),
        snapshot: world.getSnapshot(),
      };
    };

    const makeConstantFpsDeltas = (fps: number): number[] => {
      const totalFrames = Math.round((durationMs / 1000) * fps);
      const dt = 1000 / fps;
      return Array.from({ length: totalFrames }, () => dt);
    };

    // Deterministic variable-jitter frame deltas summing to exactly 10,000 ms
    const jitterPattern = [6.2, 16.8, 33.4, 8.1, 11.5, 24.0]; // sum = 100.0 ms
    const jitterDeltas: number[] = [];
    for (let i = 0; i < 100; i += 1) {
      jitterDeltas.push(...jitterPattern);
    }

    const baseline = runWithFrameDeltas(makeConstantFpsDeltas(30));
    expect(baseline.tick).toBe(expectedTicks);

    for (const fps of [60, 120, 144, 240]) {
      const result = runWithFrameDeltas(makeConstantFpsDeltas(fps));
      expect(result.tick).toBe(expectedTicks);
      expect(result.hash).toBe(baseline.hash);
      expect(result.snapshot).toEqual(baseline.snapshot);
    }

    const jitterResult = runWithFrameDeltas(jitterDeltas);
    expect(jitterResult.tick).toBe(expectedTicks);
    expect(jitterResult.hash).toBe(baseline.hash);
    expect(jitterResult.snapshot).toEqual(baseline.snapshot);
  });

  it('執行 1000 Tick 雙世界重播：應逐位元一致，且單一 Tick 輸入改動即改變雜湊', () => {
    const config = loadDefaultGameConfig();
    const totalTicks = 1000;
    const checkpoints = [100, 250, 500, 750, 1000];

    const worldA = new SimulationWorld(config);
    worldA.spawnFighter({ id: 'alpha', team: 'red', tile: { x: 2, y: 7 } });
    worldA.spawnFighter({ id: 'beta', team: 'blue', tile: { x: 18, y: 7 } });

    // Spawn in reverse order to verify canonical ordering determinism
    const worldB = new SimulationWorld(config);
    worldB.spawnFighter({ id: 'beta', team: 'blue', tile: { x: 18, y: 7 } });
    worldB.spawnFighter({ id: 'alpha', team: 'red', tile: { x: 2, y: 7 } });

    const worldMutated = new SimulationWorld(config);
    worldMutated.spawnFighter({ id: 'alpha', team: 'red', tile: { x: 2, y: 7 } });
    worldMutated.spawnFighter({ id: 'beta', team: 'blue', tile: { x: 18, y: 7 } });

    const hashesA: string[] = [];
    const hashesB: string[] = [];
    let hashAtMutationA = '';
    let hashAtMutationMutated = '';

    for (let t = 0; t < totalTicks; t += 1) {
      const inputAlpha = buildScriptedInput(t, 0);
      const inputBeta = buildScriptedInput(t, 25);

      worldA.step({ alpha: inputAlpha, beta: inputBeta });
      worldB.step({ beta: inputBeta, alpha: inputAlpha });

      // Diverge by 1 tick moveCommand at tick 20 (when alpha is stationary with SP available)
      const mutatedAlpha: FighterInput =
        t === 20
          ? {
              ...inputAlpha,
              moveCommand: { x: 4, y: 10 },
            }
          : inputAlpha;
      worldMutated.step({ alpha: mutatedAlpha, beta: inputBeta });

      if (t === 20) {
        hashAtMutationA = worldA.getStateHash();
        hashAtMutationMutated = worldMutated.getStateHash();
      }

      if (checkpoints.includes(t + 1)) {
        hashesA.push(worldA.getStateHash());
        hashesB.push(worldB.getStateHash());
      }
    }

    expect(worldA.getTick()).toBe(totalTicks);
    expect(worldB.getTick()).toBe(totalTicks);
    expect(hashesA).toEqual(hashesB);
    expect(worldA.getSnapshot()).toEqual(worldB.getSnapshot());
    expect(hashAtMutationMutated).not.toBe(hashAtMutationA);
  });

  it('遭遇單幀極端卡頓或無效時間差：應受螺旋死亡上限保護且不產生 NaN', () => {
    const loop = new FixedStepLoop({
      tickRate: 30,
      maxFrameDeltaMs: 250,
      maxStepsPerFrame: 5,
    });

    let executed = 0;
    const res = loop.advance(5000, () => {
      executed += 1;
    });

    expect(res.clampedDeltaMs).toBe(250);
    expect(res.ticksExecuted).toBe(5);
    expect(executed).toBe(5);
    expect(res.droppedMs).toBeGreaterThan(0);
    expect(res.alpha).toBeGreaterThanOrEqual(0);
    expect(res.alpha).toBeLessThanOrEqual(1);

    // Invalid/negative delta is safely ignored
    const invalidRes = loop.advance(Number.NaN, () => {
      executed += 1;
    });
    expect(invalidRes.ticksExecuted).toBe(0);
    expect(Number.isNaN(invalidRes.alpha)).toBe(false);
  });

  it('在 60 / 144 / 240 FPS 渲染下使用 RateMonitor：應獨立量測出 30Hz 模擬頻率與正確 Render FPS', () => {
    for (const renderFps of [60, 144, 240]) {
      const loop = new FixedStepLoop({ tickRate: 30 });
      const monitor = new RateMonitor(1000);
      const dt = 1000 / renderFps;
      let nowMs = 0;
      let lastStats = monitor.getStats();

      // Simulate 2 seconds so the 1000ms sliding window is fully saturated
      const totalFrames = renderFps * 2;
      for (let i = 0; i < totalFrames; i += 1) {
        nowMs += dt;
        const step = loop.advance(dt, () => {});
        lastStats = monitor.recordFrame(nowMs, step.ticksExecuted);
      }

      expect(lastStats.simHz).toBeCloseTo(30, 0);
      expect(lastStats.renderFps).toBeCloseTo(renderFps, 0);
    }
  });
});
