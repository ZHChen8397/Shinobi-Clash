import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  isFighterInvulnerable,
  loadDefaultGameConfig,
  type FighterInput,
} from '../src/index.js';

describe('[S1.4-U1] shared-sim — 忍術「錢鏢」兩段式持鏢瞄準、無敵擋鏢銷毀、全直線極速與乾淨 6T 破綻', () => {
  it('兩段式拿鏢生命週期與金幣開關：應 0 SP 純耗 10 幣、前 5T 無敵 → 無限持鏢選方位 → 左鍵/W 丟出進 3T 極速破綻', () => {
    const config = loadDefaultGameConfig();
    const cfg = config.skills.coinShuriken;
    expect(cfg.startupTicks).toBe(5);
    expect(cfg.maxHoldTicks).toBe(0); // 0 = unlimited hold until manual throw or scatter/kill
    expect(cfg.recoveryGapTicks).toBe(3);
    expect(cfg.spCost).toBe(0);
    expect(cfg.cooldownTicks).toBe(0);
    expect(cfg.coinCost).toBe(10);
    expect(cfg.jamPenaltyTicks).toBe(0);
    expect(cfg.misfireMaxStrikes).toBe(3);
    expect(cfg.rangeTiles).toBe(0); // 0 = full straight line until fighter / wall
    expect(cfg.speedTilesPerSec).toBeGreaterThanOrEqual(30);
    expect(cfg.damage).toBe(20);
    expect(cfg.knockbackTiles).toBe(0);

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', sp: 0, coins: 20 });
    expect(world.getFighter('p1')!.skillSlots.map((s) => s.skillId)).toEqual(['steel', 'coinShuriken']);

    // Tick 0: Press W -> 5T draw-coin invuln startup, deducts 10 coins & 0 SP
    const snap0 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    const f0 = world.getFighter('p1')!;
    expect(f0.sp).toBe(0);
    expect(f0.coins).toBe(10);
    expect(f0.skillCastPhase).toBe('startup');
    expect(f0.skillCastId).toBe('coinShuriken');
    expect(f0.skillCastTick).toBe(1);
    expect(f0.skillCastTotalTicks).toBe(5);
    expect(isFighterInvulnerable(f0)).toBe(true);
    expect(
      snap0.events.some(
        (e) =>
          e.type === 'skill_cast_start' &&
          e.skillId === 'coinShuriken' &&
          e.spCost === 0 &&
          e.coinCost === 10 &&
          e.startupTicks === 5,
      ),
    ).toBe(true);

    // Ticks 1..4: clean wait through all 5 invuln ticks (no W mashing)
    for (let t = 2; t <= 5; t += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
      const ft = world.getFighter('p1')!;
      expect(ft.skillCastPhase).toBe('startup');
      expect(ft.skillCastTick).toBe(t);
      expect(isFighterInvulnerable(ft)).toBe(true);
    }

    // Tick 5: startup completes -> enters vulnerable unlimited 'holding' state (NO projectile spawned yet!)
    const snapHold = world.step({ p1: { ...IDLE_FIGHTER_INPUT, facingOverride: 'S' } });
    const fHold = world.getFighter('p1')!;
    expect(fHold.skillCastPhase).toBe('holding');
    expect(fHold.skillCastId).toBe('coinShuriken');
    expect(fHold.skillCastTick).toBe(1);
    expect(fHold.skillCastTotalTicks).toBe(0);
    expect(fHold.facing).toBe('S');
    expect(isFighterInvulnerable(fHold)).toBe(false);
    expect(snapHold.projectiles).toHaveLength(0);

    // Hold for 150 ticks (5.0 full seconds > old 3s cap) -> NEVER auto-throws! Stays cleanly in 'holding'!
    for (let i = 0; i < 150; i += 1) {
      const s = world.step({ p1: { ...IDLE_FIGHTER_INPUT, facingOverride: i % 2 === 0 ? 'E' : 'S' } });
      expect(s.events.some((e) => e.type === 'projectile_spawn')).toBe(false);
      expect(world.getFighter('p1')!.skillCastPhase).toBe('holding');
    }

    // Left-click direction 'E' throws immediately and starts clean 3T recovery gap (3 -> 2 after Phase C)
    const snapThrow = world.step({ p1: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    const fThrow = world.getFighter('p1')!;
    expect(fThrow.skillCastPhase).toBe('none');
    expect(fThrow.facing).toBe('E');
    expect(fThrow.skillSlots[1]!.cooldownTicks).toBe(2);
    expect(fThrow.skillSlots[1]!.cooldownTotalTicks).toBe(3);
    expect(snapThrow.events.some((e) => e.type === 'projectile_spawn' && e.ownerId === 'p1' && e.dir === 'E')).toBe(true);
    expect(snapThrow.projectiles).toHaveLength(1);

    // Wait remaining 2 ticks of 3T gap -> ready again!
    world.step({ p1: IDLE_FIGHTER_INPUT });
    world.step({ p1: IDLE_FIGHTER_INPUT });
    expect(world.getFighter('p1')!.skillSlots[1]!.cooldownTicks).toBe(0);

    // 2nd draw & immediate buffered throw on Tick 5 (uses last 10 coins -> 0 coins)
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      world.step({});
    }
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    expect(world.getFighter('p1')!.coins).toBe(0);

    // After 3T gap with 0 coins -> denied with insufficient_coins; coinCostEnabled=false waives coin cost!
    for (let i = 0; i < cfg.recoveryGapTicks; i += 1) {
      world.step({});
    }
    const snapNoCoin = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    expect(
      snapNoCoin.events.some(
        (e) =>
          e.type === 'skill_cast_denied' &&
          e.skillId === 'coinShuriken' &&
          e.reason === 'insufficient_coins',
      ),
    ).toBe(true);

    world.setCoinCostEnabled(false);
    const snapFree = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    expect(
      snapFree.events.some(
        (e) => e.type === 'skill_cast_start' && e.skillId === 'coinShuriken' && e.coinCost === 0,
      ),
    ).toBe(true);
  });

  it('持鏢不可取消且僅魂飛魄散／陣亡可中斷：按 Q、右鍵、移動或吃非致死刀／鏢皆不中斷持鏢，遭衝撞魂飛魄散則立刻中斷', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 1401 });
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 8, y: 7 }, facing: 'W', weaponId: 'kunai', coins: 60 });

    // Red draws Coin Shuriken and enters holding state
    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < config.skills.coinShuriken.startupTicks; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');

    // Attempt to cancel holding with Q (Steel), Right-click (Weapon), or any move command -> ALL blocked!
    // (Single-action 錢鏢走 is prohibited; holding Coin Shuriken stays strictly stationary until thrown or scattered/killed.)
    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(world.getFighter('red')!.skillCastId).toBe('coinShuriken');
    world.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(world.getFighter('red')!.attackPhase).toBe('none');
    world.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 7, y: 5 } } });
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(world.getFighter('red')!.isMoving).toBe(false);

    // Non-lethal Kunai slash from Blue deals damage (14) WITHOUT interrupting Red's held Coin Shuriken!
    world.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    for (let i = 0; i < 4; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.hp).toBe(100 - config.weapons.kunai.damage);
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');

    // Non-lethal enemy Coin Shuriken hit deals damage (20) WITHOUT interrupting Red's held Coin Shuriken!
    const shurikenHitRes = world.applyHit({
      targetId: 'red',
      damage: config.skills.coinShuriken.damage,
      sourceId: 'blue',
      canBreakCharge: true,
      vanishOnNonLethalHit: false,
    });
    expect(shurikenHitRes.applied).toBe(true);
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');

    // Enemy dash collision triggers 魂飛魄散 (scatter) -> IMMEDIATELY interrupts Red's held Coin Shuriken!
    world.resetFighterPosition('blue', 10, 7, 'W', false);
    world.step({ blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 7 } } });
    for (let i = 0; i < 4; i += 1) {
      world.step({});
    }
    const redAfterDash = world.getFighter('red')!;
    expect(redAfterDash.respawnTicks).toBeGreaterThan(0);
    expect(redAfterDash.respawnReason).toBe('scatter');
    expect(redAfterDash.skillCastPhase).toBe('none');
  });

  it('5T 拿鏢無敵擋下敵方來鏢並立刻銷毀：即使無敵在下一 Tick 結束也絕不補吃延遲傷害，且雙鏢對飛互不抵銷', () => {
    const config = loadDefaultGameConfig();
    const cfg = config.skills.coinShuriken;
    const world = new SimulationWorld(config);
    // Open top corridor: Red at (2, 1), Blue at (14, 1) (12 tiles apart so timing works across any speed!)
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 1 }, facing: 'W', coins: 60 });

    // Blue draws at Tick 0 and buffers immediate throw West on Tick 5
    world.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      world.step({});
    }
    world.step({ blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' } }); // Tick 5: Blue projectile spawns!

    const stepPerTick = cfg.speedTilesPerSec / config.balance.tickRate;
    // Compute exact ticks until Blue's projectile reaches Red (x=2.5 + 0.62 = 3.12)
    // After Tick 5 spawn step, projectile is at x = 14.5 - stepPerTick
    const distRemaining = 14.5 - stepPerTick - (2.5 + 0.38 + cfg.projectileRadiusTiles);
    const ticksUntilImpact = Math.max(1, Math.ceil(distRemaining / stepPerTick));
    // Trigger Red's 5T draw-coin invuln right so its LAST invuln tick catches the incoming projectile!
    const drawOffset = Math.max(0, ticksUntilImpact - cfg.startupTicks);

    let blockedEv;
    let redHit = false;
    let blueHitEv;
    for (let t = 0; t < ticksUntilImpact + 20; t += 1) {
      const redInp: FighterInput =
        t === drawOffset
          ? { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 }
          : t === drawOffset + cfg.startupTicks
            ? { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' }
            : IDLE_FIGHTER_INPUT;
      const snap = world.step({ red: redInp });
      if (snap.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'red')) {
        redHit = true;
      }
      blockedEv =
        blockedEv ??
        snap.events.find((e) => e.type === 'projectile_destroy' && e.reason === 'blocked_invuln');
      blueHitEv =
        blueHitEv ??
        snap.events.find((e) => e.type === 'projectile_hit' && e.targetId === 'blue');
    }

    expect(redHit).toBe(false);
    expect(world.getFighter('red')!.hp).toBe(100);
    expect(blockedEv).toBeDefined();
    if (blockedEv && blockedEv.type === 'projectile_destroy') {
      expect(blockedEv.reason).toBe('blocked_invuln');
      expect(blockedEv.blockedById).toBe('red');
      expect(blockedEv.ownerId).toBe('blue');
    }
    expect(blueHitEv).toBeDefined();
    expect(world.getFighter('blue')!.hp).toBe(100 - cfg.damage);

    // Two opposing shurikens crossing mid-air pass through each other without cancelling
    const worldCross = new SimulationWorld(config);
    worldCross.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', coins: 60 });
    worldCross.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 1 }, facing: 'W', coins: 60 });
    worldCross.step({
      red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 },
      blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 },
    });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      worldCross.step({});
    }
    worldCross.step({
      red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' },
      blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' },
    });
    let redStruck = false;
    let blueStruck = false;
    for (let i = 0; i < 20; i += 1) {
      const s = worldCross.step({});
      if (s.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'red')) redStruck = true;
      if (s.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'blue')) blueStruck = true;
    }
    expect(redStruck).toBe(true);
    expect(blueStruck).toBe(true);
  });

  it('方案 A（3T 極速破綻＋拿鏢中與破綻內搶按 W 累計 3 次自爆）：不延長破綻，拿鏢中連砸或跨拿鏢＋破綻達 3 次即自爆，且不影響鋼鐵', () => {
    const config = loadDefaultGameConfig();
    const cfg = config.skills.coinShuriken;
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', coins: 60, sp: 100 });

    // 1. Mashing W 3 times during 5T draw startup immediately triggers 失手自爆!
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Tick 0: start draw (tick 1/5)
    const w1 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #1
    expect(w1.events.some((e) => e.type === 'shuriken_jam' && e.strikeCount === 1 && e.penaltyTicks === 0)).toBe(true);
    const w2 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #2
    expect(w2.events.some((e) => e.type === 'shuriken_jam' && e.strikeCount === 2)).toBe(true);
    const boomStartup = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #3 -> BOOM!
    const boomEv = boomStartup.events.find((e) => e.type === 'shuriken_misfire');
    expect(boomEv).toBeDefined();
    if (boomEv && boomEv.type === 'shuriken_misfire') {
      expect(boomEv.selfDamageDealt).toBe(cfg.misfireSelfDamage);
      expect(boomEv.steelMitigated).toBe(false);
      expect(boomEv.staggerTicks).toBe(cfg.misfireStaggerTicks);
    }
    expect(world.getFighter('p1')!.skillCastPhase).toBe('none');
    expect(world.getFighter('p1')!.staggerReason).toBe('misfire');
    expect(world.getFighter('p1')!.shurikenJamStrikes).toBe(0);

    // 2. Cross-phase accumulation: 2 premature W presses during 5T startup + throw + 1 premature W during 3T gap -> BOOM!
    world.resetFighterPosition('p1', 7, 7, 'E', true);
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Tick 0: draw 1/5
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #1 (tick 2/5)
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #2 (tick 3/5)
    world.step({}); // tick 4/5
    world.step({}); // tick 5/5
    // Tick 5: throw East cleanly -> enters 3T recovery gap (3 -> 2 after Phase C) with strikes=2 preserved!
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    expect(world.getFighter('p1')!.skillSlots[1]!.cooldownTicks).toBe(2);
    expect(world.getFighter('p1')!.shurikenJamStrikes).toBe(2);
    // Mash W once during the 3T gap -> Strike #3 -> BOOM!
    const crossBoom = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    expect(crossBoom.events.some((e) => e.type === 'shuriken_misfire')).toBe(true);
    expect(world.getFighter('p1')!.staggerReason).toBe('misfire');

    // 3. Waiting out the clean 3T gap after 2 premature strikes resets strikes to 0 (no misfire!)
    world.resetFighterPosition('p1', 7, 7, 'E', true);
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #1
    world.step({});
    world.step({});
    world.step({});
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } }); // 3T gap starts (2 left)
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike #2 (1 left, NOT extended!)
    expect(world.getFighter('p1')!.skillSlots[1]!.cooldownTicks).toBe(1);
    world.step({}); // 3T gap finishes -> strikes reset to 0!
    expect(world.getFighter('p1')!.skillSlots[1]!.cooldownTicks).toBe(0);
    expect(world.getFighter('p1')!.shurikenJamStrikes).toBe(0);

    // 4. Isolation guarantee: during the 3T Coin Shuriken gap, casting Steel (Q) NEVER triggers jam or misfire!
    world.resetFighterPosition('p1', 7, 7, 'E', true);
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      world.step({});
    }
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    const steelSnap = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(steelSnap.events.some((e) => e.type === 'shuriken_jam')).toBe(false);
    expect(steelSnap.events.some((e) => e.type === 'skill_cast_start' && e.skillId === 'steel')).toBe(true);

    // 5. Misfire while Steel buff is active: self-damage is halved (12 -> 6)
    world.spawnFighter({ id: 'steel_p', team: 'red', tile: { x: 7, y: 11 }, facing: 'E', steelBuffTicks: 100 });
    world.step({ steel_p: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    world.step({ steel_p: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    world.step({ steel_p: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    const steelBoom = world.step({ steel_p: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    const steelBoomEv = steelBoom.events.find((e) => e.type === 'shuriken_misfire');
    expect(steelBoomEv?.type === 'shuriken_misfire' && steelBoomEv.steelMitigated).toBe(true);
    expect(steelBoomEv?.type === 'shuriken_misfire' && steelBoomEv.selfDamageDealt).toBe(6);
  });

  it('全地圖整條直線射程、掩體撞牆銷毀與命中結算（20 傷／鋼鐵減半 10／破氣／無擊退／擊殺）：應符合完整攻擊型忍術規則', () => {
    const config = loadDefaultGameConfig();
    const cfg = config.skills.coinShuriken;

    // 1. Cover '#' at (5, 7) strictly blocks projectile from (4, 7) to (6, 7)
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 4, y: 7 }, facing: 'E', coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 6, y: 7 }, facing: 'W', coins: 60 });

    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      world.step({});
    }
    let wallDestroyEv;
    const releaseSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    wallDestroyEv = releaseSnap.events.find((e) => e.type === 'projectile_destroy');
    for (let i = 0; i < 6 && !wallDestroyEv; i += 1) {
      const snap = world.step({});
      expect(snap.events.some((e) => e.type === 'projectile_hit')).toBe(false);
      wallDestroyEv = snap.events.find((e) => e.type === 'projectile_destroy');
    }
    expect(wallDestroyEv).toBeDefined();
    if (wallDestroyEv && wallDestroyEv.type === 'projectile_destroy') {
      expect(wallDestroyEv.reason).toBe('wall');
      expect(wallDestroyEv.hitTile).toEqual({ x: 5, y: 7 });
    }
    expect(world.getFighter('blue')!.hp).toBe(100);

    // 2. Full-lane snipe across 16 tiles (x=2 -> x=18) hits Blue for 20 dmg, 0 knockback, no backstab bonus, grants Soul!
    const world2 = new SimulationWorld(config);
    world2.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', coins: 60 });
    world2.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 1 }, facing: 'E', coins: 60 });

    world2.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      world2.step({});
    }
    world2.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });

    let longHitEv;
    for (let i = 0; i < 25 && !longHitEv; i += 1) {
      const snap = world2.step({});
      longHitEv = snap.events.find((e) => e.type === 'projectile_hit' && e.targetId === 'blue');
    }
    expect(longHitEv).toBeDefined();
    if (longHitEv && longHitEv.type === 'projectile_hit') {
      expect(longHitEv.damageDealt).toBe(cfg.damage);
      expect(longHitEv.soulGained).toBeCloseTo(cfg.damage * config.balance.fighter.soulGainPerDamage, 6);
    }
    expect(world2.getFighter('blue')!.hp).toBe(100 - cfg.damage);
    expect(world2.getFighter('blue')!.x).toBe(18.5);
    expect(world2.getFighter('blue')!.respawnTicks).toBe(0);

    // 3. Hit against charging enemy with active Steel buff: halved 20 -> 10, triggers FULL 14T 破氣硬直 & -15 SP!
    const world3 = new SimulationWorld(config);
    world3.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', coins: 60 });
    world3.spawnFighter({
      id: 'blue',
      team: 'blue',
      tile: { x: 11, y: 7 },
      facing: 'W',
      sp: 50,
      steelBuffTicks: 100,
    });
    for (let i = 0; i <= config.balance.charge.startupTicks; i += 1) {
      world3.step({ blue: { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true } });
    }
    world3.step({
      red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 },
      blue: { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true },
    });
    for (let i = 0; i < cfg.startupTicks - 1; i += 1) {
      world3.step({ blue: { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true } });
    }
    let breakHitEv;
    const throwSnap3 = world3.step({
      red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' },
      blue: { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true },
    });
    breakHitEv = throwSnap3.events.find((e) => e.type === 'projectile_hit');
    for (let i = 0; i < 12 && !breakHitEv; i += 1) {
      const snap = world3.step({ blue: { ...IDLE_FIGHTER_INPUT, holdInDeadzone: true } });
      breakHitEv = snap.events.find((e) => e.type === 'projectile_hit');
    }
    expect(breakHitEv).toBeDefined();
    if (breakHitEv && breakHitEv.type === 'projectile_hit') {
      expect(breakHitEv.damageDealt).toBe(10);
      expect(breakHitEv.steelMitigated).toBe(true);
      expect(breakHitEv.chargeBroken).toBe(true);
    }
    expect(world3.getFighter('blue')!.staggerReason).toBe('charge_break');
  });

  it('1000 Tick 兩段式持鏢＋時間差＋鋼鐵＋自爆實戰重播確定性（含反序出生）：雙世界每個 Tick 狀態雜湊應 100% 一致', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (reverseSpawn: boolean): string[] => {
      const world = new SimulationWorld(config, { rngSeed: 20261401 });
      world.setCoinCostEnabled(false);
      if (reverseSpawn) {
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 12, y: 7 }, facing: 'W', weaponId: 'katana' });
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
      } else {
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 12, y: 7 }, facing: 'W', weaponId: 'katana' });
      }

      const hashes: string[] = [];
      for (let tick = 0; tick < 1000; tick += 1) {
        const redMashWindow = tick % 73 >= 16 && tick % 73 <= 22;
        const redInput: FighterInput = {
          moveCommand: tick % 61 === 30 ? { x: 9, y: 7 } : tick % 61 === 45 ? { x: 7, y: 7 } : null,
          holdInDeadzone: tick % 61 >= 50 && tick % 61 <= 58,
          facingOverride: tick % 2 === 0 ? 'E' : 'S',
          attackCommand: tick % 41 === 3,
          skillSlotCommand: redMashWindow ? 1 : tick % 73 === 0 ? 1 : tick % 73 === 35 ? 0 : null,
          shurikenThrowDir: tick % 73 === 11 ? 'E' : null,
        };
        const blueInput: FighterInput = {
          moveCommand: tick % 59 === 25 ? { x: 10, y: 7 } : tick % 59 === 40 ? { x: 12, y: 7 } : null,
          holdInDeadzone: tick % 59 >= 48 && tick % 59 <= 56,
          facingOverride: 'W',
          attackCommand: tick % 37 === 7,
          skillSlotCommand: tick % 29 === 0 ? 1 : tick % 89 === 12 ? 0 : null,
          shurikenThrowDir: tick % 29 === 12 ? 'W' : null,
        };
        world.step({ red: redInput, blue: blueInput });
        hashes.push(world.getStateHash());
      }
      return hashes;
    };

    expect(runReplay(false)).toEqual(runReplay(true));
  });

  it('舉鏢拿鏢無敵期間遭敵方直接衝撞同格：舉鏢者應無傷進入持鏢，且衝撞者應順滑退至身前 1 格絕不重疊', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E', coins: 60, sp: 100 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', coins: 60, sp: 100 });

    // Tick 0: Red draws Coin Shuriken (5T draw invuln) while Blue dashes directly onto Red's tile (8, 7)
    world.step({
      red: { ...IDLE_FIGHTER_INPUT, facingOverride: 'E', skillSlotCommand: 1 },
      blue: { ...IDLE_FIGHTER_INPUT, facingOverride: 'W', moveCommand: { x: 8, y: 7 } },
    });

    // Advance 8 ticks so Blue finishes bounce and Red enters holding
    for (let i = 0; i < 8; i += 1) {
      world.step({});
    }

    const red = world.getFighter('red')!;
    const blue = world.getFighter('blue')!;
    expect(red.hp).toBe(100);
    expect(red.respawnTicks).toBe(0);
    expect(red.skillCastId).toBe('coinShuriken');
    expect(red.skillCastPhase).toBe('holding');
    expect(Math.floor(red.x)).toBe(8);
    expect(Math.floor(red.y)).toBe(7);

    // Blue must settle cleanly on tile (9, 7) in front of Red, NEVER overlapping on (8, 7)!
    expect(blue.isMoving).toBe(false);
    expect(Math.floor(blue.x)).toBe(9);
    expect(Math.floor(blue.y)).toBe(7);
  });
});
