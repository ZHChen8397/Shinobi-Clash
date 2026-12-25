import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  computeSweptCircleTileImpactTime,
  getWeaponCadenceTicks,
  getWeaponTotalTicks,
  loadDefaultGameConfig,
  type FighterInput,
} from '../src/index.js';

describe('[S1.2-U2] shared-sim — 雙武器九宮格掃描圓命中、正面攔截、側翼擦過、破招與背刺', () => {
  it('九宮格聯集 × 連續掃描圓（R=0.38）命中、鄰格零誤中、多幀防重複扣血與全額 SP 返還：應精準分辨苦無 1 格與太刀 3 格並防止雙重返技', () => {
    const config = loadDefaultGameConfig();
    const { kunai, katana } = config.weapons;

    // Analytical boundary check: stationary circle at adjacent tile center (dist = 0.50 > R = 0.38) -> null
    expect(computeSweptCircleTileImpactTime(7.5, 6.5, 7.5, 6.5, 0.38, { x: 7, y: 7 })).toBeNull();
    // Stationary circle inside target tile center -> toi = 0
    expect(computeSweptCircleTileImpactTime(7.5, 7.5, 7.5, 7.5, 0.38, { x: 7, y: 7 })).toBe(0);

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 50, weaponId: 'kunai' });
    world.spawnFighter({ id: 'ally', team: 'red', tile: { x: 7, y: 7 }, facing: 'W' });
    world.spawnFighter({ id: 'blue_mid', team: 'blue', tile: { x: 7, y: 7 }, facing: 'W', hp: 100 });
    world.spawnFighter({ id: 'blue_side', team: 'blue', tile: { x: 7, y: 6 }, facing: 'W', hp: 100 });
    world.spawnFighter({ id: 'blue_invuln', team: 'blue', tile: { x: 7, y: 8 }, facing: 'W', hp: 100, invulnerableTicks: 10 });

    // Start Kunai East swing: pays 3 SP immediately (50 -> 47)
    world.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    expect(world.getFighter('red')!.sp).toBe(47);
    expect(world.getFighter('blue_mid')!.hp).toBe(100);

    // Advance startup tick 2 -> still startup, no hit
    world.step({});
    expect(world.getFighter('red')!.attackPhase).toBe('startup');
    expect(world.getFighter('blue_mid')!.hp).toBe(100);

    // Active tick 1: Kunai hits ONLY blue_mid at (7,7); ally unharmed; blue_side at (7,6) has 0 false hit!
    const soulRate = config.balance.fighter.soulGainPerDamage;
    const active1 = world.step({});
    expect(world.getFighter('red')!.attackPhase).toBe('active');
    expect(active1.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        attackerId: 'red',
        targetId: 'blue_mid',
        weaponId: 'kunai',
        damageDealt: kunai.damage,
        soulGained: expect.closeTo(kunai.damage * soulRate, 6),
        spRefunded: kunai.spCost,
        isBackstab: false,
        interceptedDash: false,
        flankGraze: false,
      }),
    );
    expect(world.getFighter('blue_mid')!.hp).toBe(100 - kunai.damage);
    expect(world.getFighter('blue_mid')!.respawnTicks).toBe(0); // Weapon hit does NOT vanish non-lethal target
    expect(world.getFighter('blue_side')!.hp).toBe(100);
    expect(world.getFighter('ally')!.hp).toBe(100);
    expect(world.getFighter('red')!.sp).toBe(50); // Full 3 SP refunded!
    expect(world.getFighter('red')!.soul).toBeCloseTo(kunai.damage * soulRate, 6);

    // Active tick 2: same target MUST NOT be hit a second time by the same swing
    const active2 = world.step({});
    expect(active2.events.filter((e) => e.type === 'weapon_hit')).toHaveLength(0);
    expect(world.getFighter('blue_mid')!.hp).toBe(100 - kunai.damage);

    // Wait out recovery + cooldown, switch to Katana, and swing East to cleave BOTH blue_mid (7,7) and blue_side (7,6)
    // while blue_invuln (7,8) is still invulnerable -> zero hit on invuln, and SP refunded ONLY ONCE (5 SP, not 10!)
    const remainingKunaiTicks = getWeaponCadenceTicks(kunai) - 4;
    for (let i = 0; i < remainingKunaiTicks; i += 1) {
      world.step({});
    }
    world.grantInvulnerability('blue_invuln', 10);
    world.step({
      red: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'E',
        attackCommand: true,
        weaponSwitch: 'katana',
      },
    });
    expect(world.getFighter('red')!.sp).toBe(50 - katana.spCost);

    // Katana startup = 3T -> advance ticks 2, 3 (still startup), then tick 4 (active 1)
    world.step({});
    world.step({});
    const katanaActive = world.step({});
    const katanaHits = katanaActive.events.filter((e) => e.type === 'weapon_hit');
    expect(katanaHits).toHaveLength(2);
    expect(world.getFighter('blue_mid')!.hp).toBe(100 - kunai.damage - katana.damage);
    expect(world.getFighter('blue_side')!.hp).toBe(100 - katana.damage);
    expect(world.getFighter('blue_invuln')!.hp).toBe(100);
    // Single 5 SP refund even though 2 enemies were hit
    expect(world.getFighter('red')!.sp).toBe(50);
    expect(world.getFighter('red')!.soul).toBeCloseTo(
      (kunai.damage + katana.damage * 2) * soulRate,
      6,
    );
  });

  it('武器命中集氣中目標（選項 1：僅中斷集氣、不觸發破氣硬直）與致命斬殺：應扣血重置起手且不鎖死零技逃生，HP 歸零正常結算擊殺', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai' });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7, y: 7 }, facing: 'W', hp: 30, sp: 0 });

    // Blue holds deadzone from 0 SP to enter active charging (> startupTicks)
    for (let i = 0; i <= config.balance.charge.startupTicks + 1; i += 1) {
      world.step({
        blue: { moveCommand: null, holdInDeadzone: true, facingOverride: 'W' },
      });
    }
    expect(world.getFighter('blue')!.chargePhase).toBe('charging');
    const spBeforeHit = world.getFighter('blue')!.sp;
    expect(spBeforeHit).toBeGreaterThan(0);

    // Red Kunai swing hits charging Blue on active tick 1 (startup 2T -> tick 3)
    world.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
      blue: { moveCommand: null, holdInDeadzone: true, facingOverride: 'W' },
    });
    world.step({ blue: { moveCommand: null, holdInDeadzone: true, facingOverride: 'W' } });
    const spRightBeforeImpact = world.getFighter('blue')!.sp;
    const hitSnap = world.step({ blue: { moveCommand: null, holdInDeadzone: true, facingOverride: 'W' } });

    const blueAfterInterrupt = world.getFighter('blue')!;
    expect(blueAfterInterrupt.hp).toBe(30 - config.weapons.kunai.damage);
    // Option 1: cleanly interrupts charge (resets to 'none', must restart 5T startup) WITHOUT 14T stagger or -15 SP wipe!
    expect(blueAfterInterrupt.chargePhase).toBe('none');
    expect(blueAfterInterrupt.chargeHoldTicks).toBe(0);
    expect(blueAfterInterrupt.staggerTicks).toBe(0);
    expect(blueAfterInterrupt.staggerReason).toBe('none');
    expect(blueAfterInterrupt.sp).toBeGreaterThanOrEqual(spRightBeforeImpact);
    expect(hitSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        chargeBroken: false,
        chargeInterrupted: true,
        extraSpPenalty: 0,
        killed: false,
      }),
    );

    // Next tick holding deadzone restarts startup (tick 1/5) and during Kunai's cooldown Blue can recharge >= 8 SP to escape!
    for (let i = 3; i < getWeaponCadenceTicks(config.weapons.kunai); i += 1) {
      world.step({ blue: { moveCommand: null, holdInDeadzone: true, facingOverride: 'W' } });
    }
    expect(world.getFighter('blue')!.sp).toBeGreaterThanOrEqual(config.balance.fighter.moveSpCostPerTile);

    // Switch to Katana (22 dmg >= remaining 16 HP) and finish Blue
    world.step({
      red: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'E',
        attackCommand: true,
        weaponSwitch: 'katana',
      },
    });
    world.step({});
    world.step({});
    const killSnap = world.step({});

    expect(killSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        killed: true,
        remainingHp: 0,
      }),
    );
    expect(killSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'fighter_kill',
        killerId: 'red',
        victimId: 'blue',
        teamKills: { red: 1, blue: 0 },
      }),
    );
    expect(world.getFighter('blue')!.respawnReason).toBe('kill');
    expect(world.getFighter('blue')!.respawnTicks).toBe(config.balance.match.respawnTicks);
  });

  it('# 掩體遮蔽與打牆火花事件（weapon_wall_hit）：應阻擋穿牆傷害、不返還空揮 SP 並於首個 active Tick 發出一次打牆事件', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    // In arena_01, (5,6), (5,7), (5,8) are '#' cover; (4,7) faces East directly into cover; (6,7) is behind cover
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 4, y: 7 }, facing: 'E', sp: 50, weaponId: 'katana' });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 6, y: 7 }, facing: 'W', hp: 100 });

    world.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    world.step({});
    world.step({});
    // Active tick 1: emits weapon_wall_hit for all 3 cover tiles, deals 0 damage, refunds 0 SP
    const active1 = world.step({});
    const wallEvents1 = active1.events.filter((e) => e.type === 'weapon_wall_hit');
    expect(wallEvents1).toHaveLength(1);
    expect(wallEvents1[0]).toMatchObject({
      type: 'weapon_wall_hit',
      fighterId: 'red',
      weaponId: 'katana',
      dir: 'E',
      blockedTiles: [
        { x: 5, y: 6 },
        { x: 5, y: 7 },
        { x: 5, y: 8 },
      ],
    });
    expect(world.getFighter('blue')!.hp).toBe(100);
    expect(world.getFighter('red')!.sp).toBe(50 - config.weapons.katana.spCost);

    // Active tick 2 & 3: should NOT spam duplicate weapon_wall_hit events
    const active2 = world.step({});
    const active3 = world.step({});
    expect(active2.events.filter((e) => e.type === 'weapon_wall_hit')).toHaveLength(0);
    expect(active3.events.filter((e) => e.type === 'weapon_wall_hit')).toHaveLength(0);

    // Partial cover case: standing at (4,5) facing East -> (5,4) & (5,5) open, (5,6) is '#'
    const worldPartial = new SimulationWorld(config);
    worldPartial.spawnFighter({ id: 'red', team: 'red', tile: { x: 4, y: 5 }, facing: 'E', sp: 50, weaponId: 'katana' });
    worldPartial.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 5, y: 5 }, facing: 'W', hp: 100 });
    worldPartial.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldPartial.step({});
    worldPartial.step({});
    const partialActive = worldPartial.step({});
    expect(partialActive.events).toContainEqual(
      expect.objectContaining({ type: 'weapon_wall_hit', blockedTiles: [{ x: 5, y: 6 }] }),
    );
    expect(partialActive.events).toContainEqual(
      expect.objectContaining({ type: 'weapon_hit', targetId: 'blue', damageDealt: 22, spRefunded: 5 }),
    );
    expect(worldPartial.getFighter('red')!.sp).toBe(50);
  });

  it('正面衝刺攔截（彈退至身前 2 格＋僵直＋靠牆夾限）vs 太刀側翼擦過不中斷衝刺 vs 背後衝撞因果序：應由刀鋒先制彈退正面對衝，側翼擦過則扣血但不中斷衝刺', () => {
    const config = loadDefaultGameConfig();
    const {
      interceptKnockbackTiles,
      interceptKnockbackDurationTicks,
      interceptStaggerTicks,
    } = config.balance.weaponCombat;

    // 1. Head-on dash intercept (Option A): Red at (7,7) facing East in Kunai active; Blue at (11,7) dashes West to (5,7)
    const worldIntercept = new SimulationWorld(config);
    worldIntercept.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 50, weaponId: 'kunai' });
    worldIntercept.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', sp: 100 });

    // Start Kunai 2 ticks early so active tick 1 coincides with Blue's dash tick 1
    worldIntercept.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldIntercept.step({});
    const interceptSnap = worldIntercept.step({
      blue: { moveCommand: { x: 5, y: 7 }, holdInDeadzone: false, facingOverride: 'W' },
    });

    const expectedStopX = 7 + interceptKnockbackTiles; // (9, 7): 2 tiles ahead, outside 1-tile melee range!
    const redAfter = worldIntercept.getFighter('red')!;
    const blueAfter = worldIntercept.getFighter('blue')!;
    expect(redAfter.hp).toBe(100); // Blade wins: Red takes zero damage!
    expect(redAfter.respawnTicks).toBe(0);
    expect(redAfter.sp).toBe(50); // Full SP refunded on intercept!
    expect(blueAfter.hp).toBe(100 - config.weapons.kunai.damage);
    expect(blueAfter.x).toBe(8.5); // Starts knockback slide from blade contact tile (8,7)
    expect(blueAfter.y).toBe(7.5);
    expect(blueAfter.moveKind).toBe('bounce');
    expect(blueAfter.moveTargetX).toBe(expectedStopX + 0.5);
    expect(blueAfter.staggerTicks).toBe(interceptStaggerTicks);
    expect(blueAfter.staggerReason).toBe('intercept');
    expect(interceptSnap.events.filter((e) => e.type === 'dash_hit')).toHaveLength(0);
    expect(interceptSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        attackerId: 'red',
        targetId: 'blue',
        interceptedDash: true,
        flankGraze: false,
        interceptStopTile: { x: expectedStopX, y: 7 },
        interceptStaggerTicks,
      }),
    );

    // Verify Blue slides smoothly over interceptKnockbackDurationTicks and stays strictly action-locked for exact interceptStaggerTicks
    for (let t = 1; t <= interceptStaggerTicks; t += 1) {
      worldIntercept.step({
        blue: { moveCommand: { x: 12, y: 7 }, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
      });
      const b = worldIntercept.getFighter('blue')!;
      expect(b.attackPhase).toBe('none');
      expect(b.moveKind === 'none' || b.moveKind === 'bounce').toBe(true);
      expect(b.staggerTicks).toBe(interceptStaggerTicks - t);
      if (t >= interceptKnockbackDurationTicks) {
        expect(b.isMoving).toBe(false);
        expect(b.x).toBe(expectedStopX + 0.5);
        expect(b.y).toBe(7.5);
      }
    }
    expect(worldIntercept.getFighter('blue')!.staggerReason).toBe('none');
    worldIntercept.step({
      blue: { moveCommand: { x: 12, y: 7 }, holdInDeadzone: false, facingOverride: 'E' },
    });
    expect(worldIntercept.getFighter('blue')!.isMoving).toBe(true);
    expect(worldIntercept.getFighter('blue')!.moveKind).toBe('dash');

    // 1b. Cover-clamped knockback intercept: Red at (3,7) facing East -> tile 1 (4,7) is '.', tile 2 (5,7) is '#' cover
    // Intercepting Blue at (4,7) must clamp cleanly to (4,7) without clipping into '#' cover!
    const worldWallClamp = new SimulationWorld(config);
    worldWallClamp.spawnFighter({ id: 'red', team: 'red', tile: { x: 3, y: 7 }, facing: 'E', weaponId: 'kunai' });
    worldWallClamp.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 4, y: 7 }, facing: 'W', sp: 100 });
    worldWallClamp.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldWallClamp.step({});
    const wallClampSnap = worldWallClamp.step({
      blue: { moveCommand: { x: 2, y: 7 }, holdInDeadzone: false, facingOverride: 'W' },
    });
    expect(wallClampSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        interceptedDash: true,
        interceptStopTile: { x: 4, y: 7 },
      }),
    );
    expect(worldWallClamp.getFighter('blue')!.x).toBe(4.5);
    expect(worldWallClamp.getFighter('blue')!.isMoving).toBe(false);
    expect(worldWallClamp.getFighter('blue')!.staggerTicks).toBe(interceptStaggerTicks);

    // 1c. Multi-tick active blade barrier: enemy hit while stationary on active tick 1 cannot phase through active tick 2!
    const worldBarrier = new SimulationWorld(config);
    worldBarrier.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 50, weaponId: 'katana' });
    worldBarrier.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 8, y: 7 }, facing: 'W', sp: 100 });
    worldBarrier.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldBarrier.step({});
    worldBarrier.step({});
    // Active tick 1: Blue stationary -> takes 22 dmg, SP refunded once
    worldBarrier.step({});
    expect(worldBarrier.getFighter('blue')!.hp).toBe(100 - config.weapons.katana.damage);
    expect(worldBarrier.getFighter('red')!.sp).toBe(50);
    // Active tick 2: Blue dashes head-on West into still-active Katana -> intercepted & knocked back with 0 extra damage!
    const barrierSnap = worldBarrier.step({
      blue: { moveCommand: { x: 5, y: 7 }, holdInDeadzone: false, facingOverride: 'W' },
    });
    expect(barrierSnap.events.filter((e) => e.type === 'dash_hit')).toHaveLength(0);
    expect(barrierSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        interceptedDash: true,
        damageDealt: 0,
        spRefunded: 0,
        interceptStopTile: { x: expectedStopX, y: 7 },
      }),
    );
    expect(worldBarrier.getFighter('red')!.hp).toBe(100);
    expect(worldBarrier.getFighter('blue')!.hp).toBe(100 - config.weapons.katana.damage);
    expect(worldBarrier.getFighter('blue')!.staggerReason).toBe('intercept');

    // 1d. Exhaustive mutual-exclusion & single-event invariant: no single dash vs slash timing
    // can emit BOTH intercept AND dash_hit, nor emit > 1 combat hit event for a single dash
    for (const w of ['kunai', 'katana'] as const) {
      for (let dist = 1; dist <= 5; dist += 1) {
        for (let dashLen = 2; dashLen <= 8; dashLen += 2) {
          for (let delay = -2; delay <= 7; delay += 1) {
            const wInv = new SimulationWorld(config);
            wInv.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: w });
            wInv.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7 + dist, y: 7 }, facing: 'W', sp: 100 });
            let interceptCount = 0;
            let dashHitCount = 0;
            for (let t = 0; t < 16; t += 1) {
              const snap = wInv.step({
                red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: t === 2 },
                blue: {
                  moveCommand: t === 2 + delay ? { x: Math.max(1, 7 + dist - dashLen), y: 7 } : null,
                  holdInDeadzone: false,
                  facingOverride: 'W',
                },
              });
              interceptCount += snap.events.filter((e) => e.type === 'weapon_hit' && e.interceptedDash).length;
              dashHitCount += snap.events.filter((e) => e.type === 'dash_hit').length;
            }
            expect(interceptCount > 0 && dashHitCount > 0).toBe(false);
            expect(interceptCount + dashHitCount).toBeLessThanOrEqual(1);
          }
        }
      }
    }

    // 2. Katana parallel flank graze (lane y=6, tile (8,6) is wing cell '1'): Blue takes damage but dash continues!
    const worldFlank = new SimulationWorld(config);
    worldFlank.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 50, weaponId: 'katana' });
    worldFlank.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 6 }, facing: 'W', sp: 100 });

    worldFlank.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldFlank.step({});
    worldFlank.step({});
    const flankSnap = worldFlank.step({
      blue: { moveCommand: { x: 6, y: 6 }, holdInDeadzone: false, facingOverride: 'W' },
    });
    expect(flankSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        weaponId: 'katana',
        damageDealt: config.weapons.katana.damage,
        interceptedDash: false,
        flankGraze: true,
        interceptStopTile: null,
        interceptStaggerTicks: 0,
      }),
    );
    expect(worldFlank.getFighter('blue')!.isMoving).toBe(true);
    expect(worldFlank.getFighter('blue')!.staggerTicks).toBe(0);
    // Finish remaining 3 dash ticks -> Blue cleanly arrives at (6, 6)
    for (let i = 1; i < config.balance.fighter.dashDurationTicks; i += 1) {
      worldFlank.step({});
    }
    expect(worldFlank.getFighter('blue')!.isMoving).toBe(false);
    expect(worldFlank.getFighter('blue')!.x).toBe(6.5);
    expect(worldFlank.getFighter('blue')!.y).toBe(6.5);

    // 3. Perpendicular cross-cut across active tile: takes damage without stopping dash
    const worldCross = new SimulationWorld(config);
    worldCross.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
    worldCross.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 8, y: 5 }, facing: 'S', sp: 100 });
    worldCross.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldCross.step({});
    const crossSnap = worldCross.step({
      blue: { moveCommand: { x: 8, y: 10 }, holdInDeadzone: false, facingOverride: 'S' },
    });
    expect(crossSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        interceptedDash: false,
        flankGraze: true,
        damageDealt: config.weapons.kunai.damage,
      }),
    );
    expect(worldCross.getFighter('blue')!.isMoving).toBe(true);

    // 4. Rear ambush causality: Red at (8,7) slashing East (blade at (9,7)), Blue at (6,7) dashes East through Red's back
    const worldRear = new SimulationWorld(config);
    worldRear.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E', weaponId: 'kunai' });
    worldRear.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldRear.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldRear.step({});
    const rearSnap = worldRear.step({
      blue: { moveCommand: { x: 11, y: 7 }, holdInDeadzone: false, facingOverride: 'E' },
    });
    // Blue hit Red's body BEFORE reaching front blade -> dash collision wins, Blue takes 0 blade damage!
    expect(rearSnap.events.filter((e) => e.type === 'weapon_hit')).toHaveLength(0);
    expect(rearSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'dash_hit',
        attackerId: 'blue',
        targetId: 'red',
      }),
    );
    expect(worldRear.getFighter('blue')!.hp).toBe(100);
    expect(worldRear.getFighter('red')!.respawnReason).toBe('scatter');
  });

  it('前搖（startup）與後搖（recovery）遭衝撞阻擋失敗破招：應發出帶 interruptedAttackPhase 的 dash_hit 並清除揮刀狀態', () => {
    const config = loadDefaultGameConfig();

    // Case A: Startup counter-hit (出手太慢)
    const worldStartup = new SimulationWorld(config);
    worldStartup.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E', weaponId: 'katana' });
    worldStartup.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', sp: 100 });

    const startupSnap = worldStartup.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
      blue: { moveCommand: { x: 6, y: 7 }, holdInDeadzone: false, facingOverride: 'W' },
    });
    expect(startupSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'dash_hit',
        attackerId: 'blue',
        targetId: 'red',
        interruptedAttackPhase: 'startup',
        interruptedWeaponId: 'katana',
      }),
    );
    expect(worldStartup.getFighter('red')!.attackPhase).toBe('none');
    expect(worldStartup.getFighter('red')!.respawnReason).toBe('scatter');

    // Case B: Recovery counter-hit (收刀破綻)
    const worldRecovery = new SimulationWorld(config);
    worldRecovery.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E', weaponId: 'kunai' });
    worldRecovery.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', sp: 100 });

    // Kunai: startup 2T + active 2T = 4T -> tick 5 is recovery 1/1
    worldRecovery.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    for (let i = 1; i < config.weapons.kunai.startupTicks + config.weapons.kunai.activeTicks; i += 1) {
      worldRecovery.step({});
    }
    const recoverySnap = worldRecovery.step({
      blue: { moveCommand: { x: 6, y: 7 }, holdInDeadzone: false, facingOverride: 'W' },
    });
    expect(recoverySnap.events).toContainEqual(
      expect.objectContaining({
        type: 'dash_hit',
        attackerId: 'blue',
        targetId: 'red',
        interruptedAttackPhase: 'recovery',
        interruptedWeaponId: 'kunai',
      }),
    );
    expect(worldRecovery.getFighter('red')!.attackPhase).toBe('none');
    expect(worldRecovery.getFighter('red')!.respawnReason).toBe('scatter');
  });

  it('武器背刺（定義 1：attackDir === target.facing，1.25x 四捨五入）與 1.0 關閉開關：苦無應 14→18、太刀含側翼格應 22→28，且一般衝撞不吃背刺', () => {
    const config = loadDefaultGameConfig();

    // Kunai backstab: Red faces E, Blue at (7,7) also faces E -> 14 * 1.25 = 17.5 -> 18
    const worldKunai = new SimulationWorld(config);
    worldKunai.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai' });
    worldKunai.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7, y: 7 }, facing: 'E', hp: 100 });
    worldKunai.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldKunai.step({});
    const kunaiSnap = worldKunai.step({});
    const soulRate = config.balance.fighter.soulGainPerDamage;
    expect(kunaiSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        damageDealt: 18,
        soulGained: expect.closeTo(18 * soulRate, 6),
        isBackstab: true,
      }),
    );
    expect(worldKunai.getFighter('blue')!.hp).toBe(82);

    // Katana side-cell backstab (wing cell (7,6)): Red faces E, Blue at (7,6) also faces E -> 22 * 1.25 = 27.5 -> 28
    const worldKatana = new SimulationWorld(config);
    worldKatana.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana' });
    worldKatana.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7, y: 6 }, facing: 'E', hp: 100 });
    worldKatana.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldKatana.step({});
    worldKatana.step({});
    const katanaSnap = worldKatana.step({});
    expect(katanaSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        damageDealt: 28,
        soulGained: expect.closeTo(28 * soulRate, 6),
        isBackstab: true,
      }),
    );
    expect(worldKatana.getFighter('blue')!.hp).toBe(72);

    // Setting backstabMultiplier = 1.0 cleanly disables backstab
    const noBackstabCfg = structuredClone(config);
    noBackstabCfg.balance.weaponCombat.backstabMultiplier = 1.0;
    const worldNoBs = new SimulationWorld(noBackstabCfg);
    worldNoBs.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana' });
    worldNoBs.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7, y: 7 }, facing: 'E', hp: 100 });
    worldNoBs.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    worldNoBs.step({});
    worldNoBs.step({});
    const noBsSnap = worldNoBs.step({});
    expect(noBsSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_hit',
        damageDealt: 22,
        isBackstab: false,
      }),
    );

    // Regular dash collision from behind does NOT receive backstab multiplier (stays 20 dmg)
    const worldDash = new SimulationWorld(config);
    worldDash.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    worldDash.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 8, y: 7 }, facing: 'E', hp: 100 });
    const dashSnap = worldDash.step({
      red: { moveCommand: { x: 10, y: 7 }, holdInDeadzone: false, facingOverride: 'E' },
    });
    expect(dashSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'dash_hit',
        damageDealt: config.balance.dashCollision.damage,
      }),
    );
  });

  it('同 Tick 雙武器互砍公平性與 1000 Tick 綜合實戰確定性重播：雙方同時致命揮砍應公平雙殺，且反序出生仍逐位元雜湊一致', () => {
    const config = loadDefaultGameConfig();

    // Same-tick mutual lethal slash: both Red and Blue at 10 HP strike on exact same tick -> mutual kill!
    const tradeWorld = new SimulationWorld(config);
    tradeWorld.spawnFighter({ id: 'a_red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', hp: 10, weaponId: 'kunai' });
    tradeWorld.spawnFighter({ id: 'z_blue', team: 'blue', tile: { x: 8, y: 7 }, facing: 'W', hp: 10, weaponId: 'kunai' });
    tradeWorld.step({
      a_red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
      z_blue: { moveCommand: null, holdInDeadzone: false, facingOverride: 'W', attackCommand: true },
    });
    tradeWorld.step({});
    const tradeSnap = tradeWorld.step({});
    expect(tradeSnap.events.filter((e) => e.type === 'weapon_hit')).toHaveLength(2);
    expect(tradeSnap.teamKills).toEqual({ red: 1, blue: 1 });
    expect(tradeWorld.getFighter('a_red')!.respawnReason).toBe('kill');
    expect(tradeWorld.getFighter('z_blue')!.respawnReason).toBe('kill');

    // 1000-tick deterministic replay with reverse spawn order
    const runReplay = (reverseSpawn: boolean, backstabMult: number) => {
      const cfg = structuredClone(config);
      cfg.balance.weaponCombat.backstabMultiplier = backstabMult;
      const world = new SimulationWorld(cfg, { rngSeed: 0x20261225 });
      const spawnRed = () =>
        world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
      const spawnBlue = () =>
        world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 8, y: 7 }, facing: 'E', weaponId: 'katana' });
      if (reverseSpawn) {
        spawnBlue();
        spawnRed();
      } else {
        spawnRed();
        spawnBlue();
      }

      const hashes: string[] = [];
      let weaponHitCount = 0;
      let backstabCount = 0;
      for (let t = 0; t < 1000; t += 1) {
        const red = world.getFighter('red_1')!;
        const blue = world.getFighter('blue_1')!;

        let redInput: FighterInput = IDLE_FIGHTER_INPUT;
        let blueInput: FighterInput = IDLE_FIGHTER_INPUT;

        if (red.respawnTicks === 0 && red.staggerTicks === 0) {
          const dist = Math.hypot(blue.x - red.x, blue.y - red.y);
          const dirToBlue =
            Math.abs(blue.x - red.x) >= Math.abs(blue.y - red.y)
              ? blue.x >= red.x
                ? 'E'
                : 'W'
              : blue.y >= red.y
                ? 'S'
                : 'N';
          const stepDx = dirToBlue === 'E' ? 1 : dirToBlue === 'W' ? -1 : 0;
          const stepDy = dirToBlue === 'S' ? 1 : dirToBlue === 'N' ? -1 : 0;

          if (t % 95 === 0) {
            redInput = {
              moveCommand: null,
              holdInDeadzone: false,
              facingOverride: dirToBlue,
              weaponSwitch: red.weaponId === 'kunai' ? 'katana' : 'kunai',
            };
          } else if (dist <= 1.8 && red.attackCooldownTicks === 0) {
            redInput = {
              moveCommand: null,
              holdInDeadzone: false,
              facingOverride: dirToBlue,
              attackCommand: true,
            };
          } else if (red.sp < 25) {
            redInput = { moveCommand: null, holdInDeadzone: true, facingOverride: dirToBlue };
          } else if (t % 23 === 0 && blue.respawnTicks === 0) {
            // Alternate between stopping 1 tile adjacent for melee and full dash collision
            const stopAdjacent = t % 46 === 0;
            const targetX = Math.floor(blue.x) - (stopAdjacent ? stepDx : 0);
            const targetY = Math.floor(blue.y) - (stopAdjacent ? stepDy : 0);
            redInput = {
              moveCommand: { x: targetX, y: targetY },
              holdInDeadzone: false,
              facingOverride: dirToBlue,
            };
          } else {
            redInput = { moveCommand: null, holdInDeadzone: false, facingOverride: dirToBlue };
          }
        }

        if (blue.respawnTicks === 0 && blue.staggerTicks === 0) {
          const dirToRed =
            Math.abs(red.x - blue.x) >= Math.abs(red.y - blue.y)
              ? red.x >= blue.x
                ? 'E'
                : 'W'
              : red.y >= blue.y
                ? 'S'
                : 'N';
          const awayFromRed =
            dirToRed === 'E' ? 'W' : dirToRed === 'W' ? 'E' : dirToRed === 'N' ? 'S' : 'N';
          // Periodically turn away to expose backstab windows during melee exchanges
          const blueFace = t % 40 < 15 ? awayFromRed : dirToRed;
          if (t % 29 === 10 && red.respawnTicks === 0) {
            blueInput = {
              moveCommand: { x: Math.floor(red.x), y: Math.floor(red.y) },
              holdInDeadzone: false,
              facingOverride: dirToRed,
            };
          } else if (t % 17 === 0) {
            blueInput = {
              moveCommand: null,
              holdInDeadzone: false,
              facingOverride: blueFace,
              attackCommand: true,
            };
          } else if (blue.sp < 30) {
            blueInput = { moveCommand: null, holdInDeadzone: true, facingOverride: blueFace };
          } else {
            blueInput = { moveCommand: null, holdInDeadzone: false, facingOverride: blueFace };
          }
        }

        const snap = world.step({ red_1: redInput, blue_1: blueInput });
        for (const ev of snap.events) {
          if (ev.type === 'weapon_hit') {
            weaponHitCount += 1;
            if (ev.isBackstab) backstabCount += 1;
          }
        }
        if (t % 100 === 99) {
          hashes.push(world.getStateHash());
        }
      }
      return {
        finalHash: world.getStateHash(),
        hashes,
        weaponHitCount,
        backstabCount,
        totalKunaiTicks: getWeaponTotalTicks(cfg.weapons.kunai),
      };
    };

    const runNormal = runReplay(false, 1.25);
    const runReversed = runReplay(true, 1.25);
    const runNoBackstab = runReplay(false, 1.0);

    expect(runNormal.weaponHitCount).toBeGreaterThan(0);
    expect(runNormal.backstabCount).toBeGreaterThan(0);
    expect(runNormal.hashes).toEqual(runReversed.hashes);
    expect(runNormal.finalHash).toBe(runReversed.finalHash);
    expect(runNormal.finalHash).not.toBe(runNoBackstab.finalHash);
  });
});
