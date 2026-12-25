import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  isTileWalkable,
  loadDefaultGameConfig,
  type DashHitEvent,
  type FighterInput,
} from '../src/index.js';

function moveInput(x: number, y: number): FighterInput {
  return {
    moveCommand: { x, y },
    holdInDeadzone: false,
    facingOverride: null,
  };
}

const HOLD_DEADZONE: FighterInput = {
  moveCommand: null,
  holdInDeadzone: true,
  facingOverride: null,
};

describe('[S1.1-U3] shared-sim — 4 方位移動衝撞、魂飛魄散隨機重生與正面互撞彈回', () => {
  it('高速 4 方位衝刺穿過靜止與集氣中敵方：應防穿模扣血、攻擊方集魂、破氣扣技並觸發魂飛魄散，且同隊與無敵不受傷', () => {
    const config = loadDefaultGameConfig();
    const { damage, vanishRespawnTicks } = config.balance.dashCollision;
    const { soulGainPerDamage } = config.balance.fighter;
    const { startupTicks, breakExtraSpPenalty } = config.balance.charge;

    const world = new SimulationWorld(config, { rngSeed: 0x12345678 });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 100 });
    world.spawnFighter({ id: 'red_ally', team: 'red', tile: { x: 4, y: 3 }, facing: 'E', sp: 100 });
    world.spawnFighter({ id: 'blue_idle', team: 'blue', tile: { x: 6, y: 3 }, facing: 'W', hp: 100, sp: 100 });
    world.spawnFighter({
      id: 'blue_invuln',
      team: 'blue',
      tile: { x: 8, y: 3 },
      facing: 'W',
      hp: 100,
      invulnerableTicks: 10,
    });

    // Long 8-tile dash East in 4 ticks (> 2 tiles/tick) passing ally, stationary enemy, and invulnerable enemy
    let hitEventFound = false;
    for (let t = 0; t < config.balance.fighter.dashDurationTicks; t += 1) {
      const snap = world.step({
        red_1: t === 0 ? moveInput(10, 3) : IDLE_FIGHTER_INPUT,
      });
      for (const ev of snap.events) {
        if (ev.type === 'dash_hit' && ev.targetId === 'blue_idle') {
          hitEventFound = true;
          expect(ev.attackerId).toBe('red_1');
          expect(ev.damageDealt).toBe(damage);
          expect(ev.soulGained).toBeCloseTo(damage * soulGainPerDamage, 6);
          expect(ev.killed).toBe(false);
          expect(ev.respawnTicks).toBe(vanishRespawnTicks);
        }
      }
    }

    expect(hitEventFound).toBe(true);

    // Attacker finishes dash cleanly at (10, 3) and gains Soul
    const red = world.getFighter('red_1')!;
    expect(red.x).toBe(10.5);
    expect(red.y).toBe(3.5);
    expect(red.isMoving).toBe(false);
    expect(red.soul).toBeCloseTo(damage * soulGainPerDamage, 6);

    // Same-team ally & invulnerable enemy are untouched
    expect(world.getFighter('red_ally')!.hp).toBe(100);
    expect(world.getFighter('red_ally')!.respawnTicks).toBe(0);
    expect(world.getFighter('blue_invuln')!.hp).toBe(100);
    expect(world.getFighter('blue_invuln')!.respawnTicks).toBe(0);

    // Hit target took fixed dash damage and vanished into scatter respawn
    const victim = world.getFighter('blue_idle')!;
    expect(victim.hp).toBe(100 - damage);
    expect(victim.respawnReason).toBe('scatter');
    expect(victim.respawnTicks).toBeGreaterThan(0);

    // Dashing into an actively charging enemy breaks charge (-15 extra SP) AND triggers scatter vanish
    const world2 = new SimulationWorld(config, { rngSeed: 0xabcdef01 });
    world2.spawnFighter({ id: 'r1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 100 });
    world2.spawnFighter({ id: 'b1', team: 'blue', tile: { x: 5, y: 3 }, facing: 'W', hp: 100, sp: 40 });
    for (let i = 0; i <= startupTicks; i += 1) {
      world2.step({ b1: HOLD_DEADZONE });
    }
    expect(world2.getFighter('b1')!.chargePhase).toBe('charging');

    let breakEvent: DashHitEvent | undefined;
    let spBeforeImpactTick = world2.getFighter('b1')!.sp;
    for (let t = 0; t < config.balance.fighter.dashDurationTicks; t += 1) {
      spBeforeImpactTick = world2.getFighter('b1')!.sp;
      const snapBreak = world2.step({
        r1: t === 0 ? moveInput(7, 3) : IDLE_FIGHTER_INPUT,
        b1: HOLD_DEADZONE,
      });
      const hit = snapBreak.events.find((e) => e.type === 'dash_hit');
      if (hit?.type === 'dash_hit') {
        breakEvent = hit;
        break;
      }
    }

    expect(breakEvent?.type).toBe('dash_hit');
    if (breakEvent?.type === 'dash_hit') {
      expect(breakEvent.chargeBroken).toBe(true);
      expect(breakEvent.extraSpPenalty).toBe(breakExtraSpPenalty);
    }
    const brokenTarget = world2.getFighter('b1')!;
    expect(brokenTarget.respawnReason).toBe('scatter');
    // b1 regenerated 1 tick of SP in Phase A of the impact tick, then lost breakExtraSpPenalty in Phase B
    expect(brokenTarget.sp).toBeCloseTo(
      spBeforeImpactTick + config.balance.charge.spRegenPerSec / config.balance.tickRate - breakExtraSpPenalty,
      6,
    );
  });

  it('魂飛魄散退場與確定性 PRNG 隨機重生：應於空地保留殘血重生、避開敵方安全距離且同種子完全重現', () => {
    const config = loadDefaultGameConfig();
    const {
      damage,
      vanishRespawnTicks,
      respawnMinEnemyDistTiles,
      respawnInvulnerableTicks,
    } = config.balance.dashCollision;

    const runScatterRespawn = (seed: number) => {
      const world = new SimulationWorld(config, { rngSeed: seed });
      world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 3 }, facing: 'E', sp: 100 });
      world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 4, y: 3 }, facing: 'W', hp: 100, sp: 60 });

      // Dash hit blue_1 on tick 0
      world.step({ red_1: moveInput(6, 3) });
      const vanished = world.getFighter('blue_1')!;
      expect(vanished.respawnReason).toBe('scatter');
      expect(vanished.respawnTicks).toBe(vanishRespawnTicks);
      expect(vanished.hp).toBe(100 - damage);

      // While vanished: inputs & hits are ignored for vanishRespawnTicks - 1 ticks
      for (let t = 1; t < vanishRespawnTicks; t += 1) {
        world.step({ blue_1: moveInput(10, 3) });
        const stillGone = world.getFighter('blue_1')!;
        expect(stillGone.respawnTicks).toBe(vanishRespawnTicks - t);
      }
      expect(world.applyHit({ targetId: 'blue_1', damage: 50, sourceId: 'red_1' }).applied).toBe(false);

      // Final countdown tick triggers deterministic PRNG respawn
      const respawnSnap = world.step({});
      const respawnEvent = respawnSnap.events.find((e) => e.type === 'fighter_respawn');
      expect(respawnEvent?.type).toBe('fighter_respawn');

      const back = world.getFighter('blue_1')!;
      const red = world.getFighter('red_1')!;
      expect(back.respawnTicks).toBe(0);
      expect(back.respawnReason).toBe('none');
      // Non-lethal scatter preserves remaining HP & SP (compatible with 丸子 / 飯糰 healing)
      expect(back.hp).toBe(100 - damage);
      expect(back.sp).toBe(60);
      expect(back.invulnerableTicks).toBe(respawnInvulnerableTicks);

      const tileX = Math.floor(back.x);
      const tileY = Math.floor(back.y);
      expect(isTileWalkable(config.map, tileX, tileY)).toBe(true);
      expect(Math.hypot(back.x - red.x, back.y - red.y)).toBeGreaterThanOrEqual(
        respawnMinEnemyDistTiles - 1e-6,
      );

      return {
        tile: { x: tileX, y: tileY },
        rngState: world.getRngState(),
        hash: world.getStateHash(),
      };
    };

    const runA = runScatterRespawn(0x20261225);
    const runB = runScatterRespawn(0x20261225);
    const runOtherSeed = runScatterRespawn(0x99887766);

    expect(runA).toEqual(runB);
    expect(runOtherSeed.rngState).not.toBe(runA.rngState);
  });

  it('衝撞使敵方 HP 歸零：應結算擊殺數與隊伍比分，並於 match.respawnTicks 後滿血滿技隨機復活', () => {
    const config = loadDefaultGameConfig();
    const { respawnTicks } = config.balance.match;
    const { maxHp, maxSp } = config.balance.fighter;
    const { damage } = config.balance.dashCollision;

    const world = new SimulationWorld(config, { rngSeed: 0x42424242 });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    world.spawnFighter({
      id: 'blue_1',
      team: 'blue',
      tile: { x: 8, y: 7 },
      facing: 'W',
      hp: damage,
      sp: 12,
      soul: 55,
    });

    const killSnap = world.step({ red_1: moveInput(10, 7) });
    const killEvent = killSnap.events.find((e) => e.type === 'fighter_kill');
    expect(killEvent).toEqual({
      type: 'fighter_kill',
      tick: 0,
      killerId: 'red_1',
      killerTeam: 'red',
      victimId: 'blue_1',
      victimTeam: 'blue',
      teamKills: { red: 1, blue: 0 },
    });

    expect(world.getTeamKills()).toEqual({ red: 1, blue: 0 });
    expect(world.getFighter('red_1')!.kills).toBe(1);
    const deadBlue = world.getFighter('blue_1')!;
    expect(deadBlue.hp).toBe(0);
    expect(deadBlue.deaths).toBe(1);
    expect(deadBlue.respawnReason).toBe('kill');
    expect(deadBlue.respawnTicks).toBe(respawnTicks);

    // Step exact match.respawnTicks to respawn with full HP/SP and reset Soul
    let respawnEventFound = false;
    for (let t = 0; t < respawnTicks; t += 1) {
      const snap = world.step({});
      const ev = snap.events.find((e) => e.type === 'fighter_respawn');
      if (ev?.type === 'fighter_respawn') {
        respawnEventFound = true;
        expect(ev.reason).toBe('kill');
        expect(isTileWalkable(config.map, ev.tile.x, ev.tile.y)).toBe(true);
      }
    }

    expect(respawnEventFound).toBe(true);
    const revived = world.getFighter('blue_1')!;
    expect(revived.respawnTicks).toBe(0);
    expect(revived.hp).toBe(maxHp);
    expect(revived.sp).toBe(maxSp);
    expect(revived.soul).toBe(0);
    expect(revived.coins).toBeGreaterThanOrEqual(config.balance.economy.respawnMinCoins);
  });

  it('同 Tick（0T）與 ≤ 1 Tick 差正面互撞：雙方應零傷害並各彈回 1 格且遇牆不穿牆', () => {
    const config = loadDefaultGameConfig();
    const { clashBounceDurationTicks } = config.balance.dashCollision;

    // Case 1: Exact same tick (0T diff) head-on clash on open center corridor (6,7) vs (10,7)
    const worldSameTick = new SimulationWorld(config);
    worldSameTick.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldSameTick.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', sp: 100 });

    let clashEventSeen = false;
    let bounceTargetRedX = 0;
    let bounceTargetBlueX = 0;

    for (let t = 0; t < 4; t += 1) {
      const snap = worldSameTick.step({
        red_1: t === 0 ? moveInput(11, 7) : IDLE_FIGHTER_INPUT,
        blue_1: t === 0 ? moveInput(5, 7) : IDLE_FIGHTER_INPUT,
      });
      const clash = snap.events.find((e) => e.type === 'dash_clash');
      if (clash?.type === 'dash_clash') {
        clashEventSeen = true;
        bounceTargetBlueX = clash.bounceTargetA.x; // 'blue_1' < 'red_1' canonically
        bounceTargetRedX = clash.bounceTargetB.x;
        break;
      }
    }

    expect(clashEventSeen).toBe(true);
    const redAtClash = worldSameTick.getFighter('red_1')!;
    const blueAtClash = worldSameTick.getFighter('blue_1')!;
    expect(redAtClash.hp).toBe(100);
    expect(blueAtClash.hp).toBe(100);
    expect(redAtClash.soul).toBe(0);
    expect(blueAtClash.soul).toBe(0);
    expect(redAtClash.respawnTicks).toBe(0);
    expect(blueAtClash.respawnTicks).toBe(0);
    expect(redAtClash.moveKind).toBe('bounce');
    expect(blueAtClash.moveKind).toBe('bounce');
    expect(redAtClash.moveDir).toBe('W');
    expect(blueAtClash.moveDir).toBe('E');

    const redSpAtClash = redAtClash.sp;
    const blueSpAtClash = blueAtClash.sp;

    // Finish bounce animation: 0 extra SP cost, cleanly separated on opposite sides
    for (let t = 0; t < clashBounceDurationTicks; t += 1) {
      worldSameTick.step({});
    }
    const redSettled = worldSameTick.getFighter('red_1')!;
    const blueSettled = worldSameTick.getFighter('blue_1')!;
    expect(redSettled.isMoving).toBe(false);
    expect(blueSettled.isMoving).toBe(false);
    expect(redSettled.x).toBe(bounceTargetRedX + 0.5);
    expect(blueSettled.x).toBe(bounceTargetBlueX + 0.5);
    expect(blueSettled.x - redSettled.x).toBeGreaterThanOrEqual(2);
    expect(redSettled.sp).toBeCloseTo(redSpAtClash, 6);
    expect(blueSettled.sp).toBeCloseTo(blueSpAtClash, 6);

    // Case 2: 1-Tick difference (within clashWindowTicks = 1) still triggers mutual clash bounce
    const worldOneTickDiff = new SimulationWorld(config);
    worldOneTickDiff.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldOneTickDiff.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', sp: 100 });

    let clash1t = false;
    for (let t = 0; t < 4; t += 1) {
      const snap = worldOneTickDiff.step({
        red_1: t === 0 ? moveInput(12, 7) : IDLE_FIGHTER_INPUT,
        blue_1: t === 1 ? moveInput(5, 7) : IDLE_FIGHTER_INPUT,
      });
      if (snap.events.some((e) => e.type === 'dash_clash')) {
        clash1t = true;
        break;
      }
    }
    expect(clash1t).toBe(true);
    expect(worldOneTickDiff.getFighter('red_1')!.hp).toBe(100);
    expect(worldOneTickDiff.getFighter('blue_1')!.hp).toBe(100);

    // Case 3: Wall-backed clash -> fighter against outer wall (1,3) does NOT bounce into wall (0,3)
    const worldWall = new SimulationWorld(config);
    worldWall.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 1, y: 3 }, facing: 'E', sp: 100 });
    worldWall.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 2, y: 3 }, facing: 'W', sp: 100 });

    const snapWall = worldWall.step({
      red_1: moveInput(4, 3),
      blue_1: moveInput(1, 3),
    });
    expect(snapWall.events.some((e) => e.type === 'dash_clash')).toBe(true);
    for (let t = 0; t < clashBounceDurationTicks; t += 1) {
      worldWall.step({});
    }
    const redWall = worldWall.getFighter('red_1')!;
    const blueWall = worldWall.getFighter('blue_1')!;
    expect(isTileWalkable(config.map, Math.floor(redWall.x), Math.floor(redWall.y))).toBe(true);
    expect(redWall.x).toBe(1.5);
    expect(blueWall.x).toBe(3.5);

    // Case 4: Asymmetric dash lengths meeting off tile center (e.g. Red 5 tiles vs Blue 4 tiles -> midX ~ 9.68)
    // Both must anchor symmetrically to the shared clash tile (9) and bounce to (8) and (10) without floor-boundary bias!
    const worldOffCenter = new SimulationWorld(config);
    worldOffCenter.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100 });
    worldOffCenter.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', sp: 100 });

    const snapOff = worldOffCenter.step({
      red_1: moveInput(12, 7), // 5 tiles East
      blue_1: moveInput(7, 7), // 4 tiles West
    });
    const clashOff = snapOff.events.find((e) => e.type === 'dash_clash');
    expect(clashOff?.type).toBe('dash_clash');
    if (clashOff?.type === 'dash_clash') {
      // 'blue_1' < 'red_1': Blue lands on tile 10, Red lands on tile 8 (symmetric around clash tile 9)
      expect(clashOff.bounceTargetA).toEqual({ x: 10, y: 7 });
      expect(clashOff.bounceTargetB).toEqual({ x: 8, y: 7 });
    }
  });

  it('正面對衝發動時差超過互撞視窗（≥ 2 Ticks）：應由先發動移動者勝出並撞飛後發動者', () => {
    const config = loadDefaultGameConfig();
    const { damage } = config.balance.dashCollision;

    const world = new SimulationWorld(config, { rngSeed: 0x77777777 });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 13, y: 7 }, facing: 'W', sp: 100 });

    // Red initiates on tick 0; Blue initiates 2 ticks late (tick 2 > clashWindowTicks = 1)
    let hitTargetId: string | null = null;
    for (let t = 0; t < 5; t += 1) {
      const snap = world.step({
        red_1: t === 0 ? moveInput(14, 7) : IDLE_FIGHTER_INPUT,
        blue_1: t === 2 ? moveInput(6, 7) : IDLE_FIGHTER_INPUT,
      });
      expect(snap.events.some((e) => e.type === 'dash_clash')).toBe(false);
      const hit = snap.events.find((e) => e.type === 'dash_hit');
      if (hit?.type === 'dash_hit') {
        hitTargetId = hit.targetId;
      }
    }

    expect(hitTargetId).toBe('blue_1');
    expect(world.getFighter('red_1')!.hp).toBe(100);
    expect(world.getFighter('red_1')!.respawnTicks).toBe(0);
    expect(world.getFighter('blue_1')!.hp).toBe(100 - damage);
    expect(world.getFighter('blue_1')!.respawnReason).toBe('scatter');
  });

  it('執行 1000 Tick 含衝撞、魂飛魄散隨機重生、擊殺與互撞彈回之雙世界重播：即使出生順序相反仍逐位元完全一致', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (reverseSpawn: boolean) => {
      const world = new SimulationWorld(config, { rngSeed: 0x51a0b199 });
      if (reverseSpawn) {
        world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 13, y: 3 }, facing: 'W', sp: 100 });
        world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 3, y: 3 }, facing: 'E', sp: 100 });
      } else {
        world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 3, y: 3 }, facing: 'E', sp: 100 });
        world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 13, y: 3 }, facing: 'W', sp: 100 });
      }

      let totalHits = 0;
      let totalClashes = 0;
      let totalRespawns = 0;

      for (let t = 0; t < 1000; t += 1) {
        const phase = t % 70;
        const red = world.getFighter('red_1')!;
        const blue = world.getFighter('blue_1')!;

        let redInput: FighterInput = IDLE_FIGHTER_INPUT;
        let blueInput: FighterInput = IDLE_FIGHTER_INPUT;

        if (phase === 0) {
          // Force simultaneous head-on clash periodically on row 3
          if (red.respawnTicks === 0 && blue.respawnTicks === 0) {
            redInput = moveInput(Math.floor(blue.x), Math.floor(red.y));
            blueInput = moveInput(Math.floor(red.x), Math.floor(blue.y));
          }
        } else if (phase === 15) {
          if (red.respawnTicks === 0 && blue.respawnTicks === 0) {
            redInput = moveInput(Math.floor(blue.x), Math.floor(blue.y));
          }
        } else if (phase >= 30 && phase < 55) {
          redInput = HOLD_DEADZONE;
          blueInput = HOLD_DEADZONE;
        }

        const snap = world.step({ red_1: redInput, blue_1: blueInput });
        for (const ev of snap.events) {
          if (ev.type === 'dash_hit') totalHits += 1;
          if (ev.type === 'dash_clash') totalClashes += 1;
          if (ev.type === 'fighter_respawn') totalRespawns += 1;
        }
      }

      return {
        hash: world.getStateHash(),
        rngState: world.getRngState(),
        teamKills: world.getTeamKills(),
        snapshot: world.getSnapshot(),
        totalHits,
        totalClashes,
        totalRespawns,
      };
    };

    const resA = runReplay(false);
    const resB = runReplay(true);

    expect(resA.hash).toBe(resB.hash);
    expect(resA.rngState).toBe(resB.rngState);
    expect(resA.teamKills).toEqual(resB.teamKills);
    expect(resA.snapshot).toEqual(resB.snapshot);
    expect(resA.totalClashes + resA.totalHits).toBeGreaterThan(0);
  });
});
