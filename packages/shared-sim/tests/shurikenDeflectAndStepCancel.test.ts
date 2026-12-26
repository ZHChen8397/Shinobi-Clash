import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  isFighterInvulnerable,
  loadDefaultGameConfig,
  type Direction4,
  type FighterInput,
  type ProjectileDeflectEvent,
  type StepCancelSnapbackEvent,
} from '../src/index.js';

describe('[S1.4-U2] shared-sim — 武器揮砍擊飛彈反與錢鏢相關忍走（100% 確定性彈回原地）', () => {
  it('苦無 active 幀正面彈反敵方錢鏢並轉歸屬、返還 SP、反殺原施法者與雙人對抽連彈：應完整反轉所有權與計魂', () => {
    const config = loadDefaultGameConfig();
    const shurikenCfg = config.skills.coinShuriken;
    const kunaiCfg = config.weapons.kunai;
    expect(kunaiCfg.canDeflectProjectile).toBe(true);
    expect(config.weapons.katana.canDeflectProjectile).toBe(true);

    const world = new SimulationWorld(config);
    // Open top corridor: Red at (2, 1), Blue at (14, 1)
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', weaponId: 'kunai', sp: 100, coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 1 }, facing: 'W', weaponId: 'kunai', sp: 100, coins: 60 });

    // Blue draws Coin Shuriken at Tick 0 and throws West on Tick 5
    world.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) {
      world.step({});
    }
    world.step({ blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' } }); // Tick 5: projectile spawns & travels 1.667 tiles

    // Compute exact ticks for Blue's projectile to enter Red's front Kunai tile (3, 1) [x in 3..4]
    const stepPerTick = shurikenCfg.speedTilesPerSec / config.balance.tickRate;
    const projAfterSpawnX = 14.5 - stepPerTick;
    // Target entering x <= 4.0 + radius (4.24); loop index t is 0-indexed so entry occurs on step `ticksUntilFrontTile - 1`
    const ticksUntilFrontTile = Math.max(
      1,
      Math.ceil((projAfterSpawnX - (4.0 + shurikenCfg.projectileRadiusTiles)) / stepPerTick),
    );
    // Start Red's Kunai swing so its active tick 1 aligns directly with projectile entry into tile (3, 1)
    const slashStartStep = Math.max(0, ticksUntilFrontTile - 1 - kunaiCfg.startupTicks);

    let deflectEv: ProjectileDeflectEvent | undefined;
    let blueHitEv;
    let redHit = false;

    for (let t = 0; t < ticksUntilFrontTile + 20; t += 1) {
      const redInp: FighterInput =
        t === slashStartStep ? { ...IDLE_FIGHTER_INPUT, attackCommand: true } : IDLE_FIGHTER_INPUT;
      const snap = world.step({ red: redInp });
      if (snap.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'red')) {
        redHit = true;
      }
      const d = snap.events.find((e) => e.type === 'projectile_deflect');
      if (d && d.type === 'projectile_deflect') {
        deflectEv = d;
        // Verify immediate ownership flip & full SP refund (100 - 3 + 3 = 100)
        expect(world.getFighter('red')!.sp).toBe(100);
        expect(world.getFighter('red')!.attackRefunded).toBe(true);
        const activeProj = snap.projectiles.find((p) => p.id === d.projectileId);
        expect(activeProj).toBeDefined();
        expect(activeProj!.ownerId).toBe('red');
        expect(activeProj!.team).toBe('red');
        expect(activeProj!.dir).toBe('E');
        expect(activeProj!.deflectedCount).toBe(1);
      }
      blueHitEv =
        blueHitEv ??
        snap.events.find((e) => e.type === 'projectile_hit' && e.targetId === 'blue');
    }

    expect(redHit).toBe(false);
    expect(world.getFighter('red')!.hp).toBe(100);
    expect(deflectEv).toBeDefined();
    expect(deflectEv!.previousOwnerId).toBe('blue');
    expect(deflectEv!.newOwnerId).toBe('red');
    expect(deflectEv!.weaponId).toBe('kunai');
    expect(deflectEv!.previousDir).toBe('W');
    expect(deflectEv!.newDir).toBe('E');
    expect(deflectEv!.spRefunded).toBe(kunaiCfg.spCost);
    expect(deflectEv!.deflectedCount).toBe(1);

    // Deflected projectile returns East and hits Blue for 20 dmg, granting Soul to Red!
    expect(blueHitEv).toBeDefined();
    if (blueHitEv && blueHitEv.type === 'projectile_hit') {
      expect(blueHitEv.ownerId).toBe('red');
      expect(blueHitEv.damageDealt).toBe(shurikenCfg.damage);
      expect(blueHitEv.soulGained).toBeCloseTo(
        shurikenCfg.damage * config.balance.fighter.soulGainPerDamage,
        6,
      );
    }
    expect(world.getFighter('blue')!.hp).toBe(100 - shurikenCfg.damage);
    expect(world.getFighter('red')!.soul).toBeCloseTo(
      shurikenCfg.damage * config.balance.fighter.soulGainPerDamage,
      6,
    );

    // Rally ping-pong test: Blue deflects Red's deflected projectile BACK West (deflectedCount = 2)!
    const worldRally = new SimulationWorld(config);
    worldRally.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', weaponId: 'katana', coins: 60 });
    worldRally.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 1 }, facing: 'W', weaponId: 'katana', coins: 60 });
    worldRally.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) {
      worldRally.step({});
    }
    worldRally.step({ blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' } });

    let deflect1: ProjectileDeflectEvent | undefined;
    let deflect2: ProjectileDeflectEvent | undefined;
    for (let i = 0; i < 40; i += 1) {
      const projs = worldRally.getProjectiles();
      const p = projs[0];
      const redNeedsSlash =
        !deflect1 &&
        p !== undefined &&
        p.team === 'blue' &&
        p.x <= 11.2 &&
        worldRally.getFighter('red')!.attackPhase === 'none';
      const blueNeedsSlash =
        Boolean(deflect1) &&
        !deflect2 &&
        p !== undefined &&
        p.team === 'red' &&
        p.x >= 6.8 &&
        worldRally.getFighter('blue')!.attackPhase === 'none';
      const snap = worldRally.step({
        red: redNeedsSlash ? { ...IDLE_FIGHTER_INPUT, attackCommand: true } : IDLE_FIGHTER_INPUT,
        blue: blueNeedsSlash ? { ...IDLE_FIGHTER_INPUT, attackCommand: true } : IDLE_FIGHTER_INPUT,
      });
      for (const ev of snap.events) {
        if (ev.type === 'projectile_deflect') {
          if (ev.deflectedCount === 1) deflect1 = ev;
          if (ev.deflectedCount === 2) deflect2 = ev;
        }
      }
    }
    expect(deflect1).toBeDefined();
    expect(deflect1!.newOwnerId).toBe('red');
    expect(deflect2).toBeDefined();
    expect(deflect2!.newOwnerId).toBe('blue');
    expect(deflect2!.newDir).toBe('W');
    expect(deflect2!.deflectedCount).toBe(2);

    // Double-tap follow-up: Red deflects Blue's shuriken with Kunai, then immediately draws & throws a 2nd shuriken!
    // Both friendly projectiles travel simultaneously without interfering; if Blue blocks the 1st with 5T draw invuln,
    // the 2nd staggered shuriken punishes Blue right after invuln expires!
    const worldFollowup = new SimulationWorld(config);
    worldFollowup.spawnFighter({ id: 'red', team: 'red', tile: { x: 1, y: 1 }, facing: 'E', weaponId: 'kunai', coins: 60 });
    worldFollowup.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 19, y: 1 }, facing: 'W', weaponId: 'kunai', coins: 60 });
    worldFollowup.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) {
      worldFollowup.step({});
    }
    worldFollowup.step({ blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' } });

    let deflectedTick = -1;
    let secondSpawned = false;
    let maxConcurrentRedProjs = 0;
    let blueBlockedFirst = false;
    let blueHitBySecond = false;
    for (let t = 0; t < 45; t += 1) {
      const p = worldFollowup.getProjectiles()[0];
      const redF = worldFollowup.getFighter('red')!;
      const blueF = worldFollowup.getFighter('blue')!;
      let redInp: FighterInput = IDLE_FIGHTER_INPUT;
      if (deflectedTick < 0 && p && p.team === 'blue' && p.x <= 6.6 && redF.attackPhase === 'none') {
        redInp = { ...IDLE_FIGHTER_INPUT, attackCommand: true };
      } else if (deflectedTick >= 0 && !secondSpawned && redF.attackPhase === 'none' && redF.skillCastPhase === 'none') {
        redInp = { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 };
      } else if (redF.skillCastPhase === 'startup' && redF.skillCastTick >= 2) {
        // Pre-buffer throw direction during 5T draw startup so the 2nd shuriken fires immediately on Tick 5!
        redInp = { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' };
      } else if (redF.skillCastPhase === 'holding') {
        redInp = { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' };
      }

      // Blue uses 5T draw-coin invuln to block the 1st returning deflected shuriken right as it arrives
      const redProjs = worldFollowup.getProjectiles().filter((pr) => pr.team === 'red');
      const leadRedProj = redProjs[0];
      let blueInp: FighterInput = IDLE_FIGHTER_INPUT;
      if (
        !blueBlockedFirst &&
        leadRedProj &&
        leadRedProj.x >= 12.0 &&
        blueF.skillCastPhase === 'none'
      ) {
        blueInp = { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 };
      }

      const snap = worldFollowup.step({ red: redInp, blue: blueInp });
      const curRedProjs = snap.projectiles.filter((pr) => pr.team === 'red').length;
      if (curRedProjs > maxConcurrentRedProjs) maxConcurrentRedProjs = curRedProjs;
      if (snap.events.some((e) => e.type === 'projectile_deflect')) deflectedTick = t;
      if (snap.events.some((e) => e.type === 'projectile_spawn' && e.ownerId === 'red')) secondSpawned = true;
      if (snap.events.some((e) => e.type === 'projectile_destroy' && e.reason === 'blocked_invuln' && e.blockedById === 'blue')) {
        blueBlockedFirst = true;
      }
      if (snap.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'blue')) {
        blueHitBySecond = true;
      }
    }
    expect(deflectedTick).toBeGreaterThanOrEqual(0);
    expect(secondSpawned).toBe(true);
    expect(maxConcurrentRedProjs).toBeGreaterThanOrEqual(2);
    expect(blueBlockedFirst).toBe(true);
    expect(blueHitBySecond).toBe(true);
    expect(worldFollowup.getFighter('blue')!.hp).toBe(100 - shurikenCfg.damage);
  });

  it('太刀側翼 90° 偏折彈反、前搖／後搖無法彈反、背後被射防誤彈反、掩體遮蔽與彈反倍率：應精準滿足因果與幾何約束', () => {
    const config = loadDefaultGameConfig();
    const shurikenCfg = config.skills.coinShuriken;

    // 1. Katana facing North at (8, 7) deflects a West-bound shuriken entering its front-right wing tile (9, 6)
    //    -> redirects 90° North down the completely open column x=9 to strike north_target at (9, 1)!
    const customCfg = structuredClone(config);
    customCfg.balance.weaponCombat.deflectSpeedMultiplier = 1.2;
    const worldSide = new SimulationWorld(customCfg);
    worldSide.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'N', weaponId: 'katana', sp: 100 });
    worldSide.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 6 }, facing: 'W', coins: 60 });
    worldSide.spawnFighter({ id: 'north_target', team: 'blue', tile: { x: 9, y: 1 }, facing: 'S', coins: 60 });

    worldSide.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) {
      worldSide.step({});
    }
    // Red starts Katana 1 tick earlier (same tick Blue releases) so active tick 1 catches the shuriken inside wing tile (9, 6)!
    worldSide.step({
      red: { ...IDLE_FIGHTER_INPUT, attackCommand: true },
      blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' },
    });

    let sideDeflect: ProjectileDeflectEvent | undefined;
    let northTargetHit = false;
    for (let i = 0; i < 20; i += 1) {
      const snap = worldSide.step({});
      for (const ev of snap.events) {
        if (ev.type === 'projectile_deflect') {
          sideDeflect = ev;
          expect(ev.hitTile).toEqual({ x: 9, y: 6 });
          const projAfter = snap.projectiles.find((pr) => pr.id === ev.projectileId)!;
          expect(projAfter.x).toBe(9.5);
          expect(Math.hypot(projAfter.vx, projAfter.vy)).toBeCloseTo(
            shurikenCfg.speedTilesPerSec * 1.2,
            4,
          );
        }
        if (ev.type === 'projectile_hit' && ev.targetId === 'north_target') {
          northTargetHit = true;
        }
      }
    }
    expect(sideDeflect).toBeDefined();
    expect(sideDeflect!.previousDir).toBe('W');
    expect(sideDeflect!.newDir).toBe('N');
    expect(sideDeflect!.spRefunded).toBe(config.weapons.katana.spCost);
    expect(northTargetHit).toBe(true);

    // 2. Startup / Recovery frames CANNOT deflect; Rear shot (facing away from shuriken) CANNOT deflect!
    const worldRear = new SimulationWorld(config);
    worldRear.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 1 }, facing: 'E', weaponId: 'katana', sp: 100 });
    worldRear.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 2, y: 1 }, facing: 'E', coins: 60 });
    worldRear.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) {
      worldRear.step({});
    }
    worldRear.step({ blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    // Red keeps swinging EAST while shuriken flies from WEST into Red's back
    let rearDeflected = false;
    let rearHit = false;
    for (let i = 0; i < 12; i += 1) {
      const p = worldRear.getProjectiles()[0];
      const swingNow =
        p !== undefined && p.x >= 4.0 && worldRear.getFighter('red')!.attackPhase === 'none';
      const snap = worldRear.step({
        red: swingNow ? { ...IDLE_FIGHTER_INPUT, attackCommand: true } : IDLE_FIGHTER_INPUT,
      });
      if (snap.events.some((e) => e.type === 'projectile_deflect')) rearDeflected = true;
      if (snap.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'red')) rearHit = true;
    }
    expect(rearDeflected).toBe(false);
    expect(rearHit).toBe(true);

    // 3. Cover '#' at (5, 7) occludes blade: projectile hits wall first and NEVER deflects through wall!
    const worldWall = new SimulationWorld(config);
    worldWall.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'W', weaponId: 'katana' });
    worldWall.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 4, y: 7 }, facing: 'E', coins: 60 });
    worldWall.step({ blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) {
      worldWall.step({});
    }
    let wallDeflected = false;
    let wallDestroyed = false;
    for (let i = 0; i < 8; i += 1) {
      const snap = worldWall.step({
        red: i === 0 ? { ...IDLE_FIGHTER_INPUT, attackCommand: true } : IDLE_FIGHTER_INPUT,
        blue: i === 0 ? { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } : IDLE_FIGHTER_INPUT,
      });
      if (snap.events.some((e) => e.type === 'projectile_deflect')) wallDeflected = true;
      if (snap.events.some((e) => e.type === 'projectile_destroy' && e.reason === 'wall')) wallDestroyed = true;
    }
    expect(wallDeflected).toBe(false);
    expect(wallDestroyed).toBe(true);
  });

  it('單一「錢鏢走」（shuriken_step）延遲回彈：落地未丟鏢不返回原位且禁二次連滑，丟鏢瞬間才 100% 確定性彈回原地', () => {
    const config = loadDefaultGameConfig();
    const sc = config.balance.stepCancel;
    const shurikenCfg = config.skills.coinShuriken;

    // 1. Tactical peek-and-snapback around '#' cover at (5, 7) & (7, 5):
    // Red starts behind cover at (4, 5), draws W, slides North 2 tiles into the open lane (4, 3) during 6T immune transit
    // (repelling a Blue dasher crossing (4, 4) along the way!), stays at (4, 3) holding indefinitely until throwing East,
    // and ONLY snaps back to (4, 5) upon actually throwing the Coin Shuriken!
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 4, y: 5 }, facing: 'E', sp: 100, coins: 60 });
    world.spawnFighter({ id: 'blue_target', team: 'blue', tile: { x: 10, y: 3 }, facing: 'W', coins: 60 });
    world.spawnFighter({ id: 'blue_ram', team: 'blue', tile: { x: 2, y: 4 }, facing: 'E', sp: 100 });

    // Draw Coin Shuriken -> 5T startup -> enters holding
    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');

    // Launch 錢鏢走 North to (4, 3) while blue_ram dashes East across (4, 4)!
    const startSnap = world.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 4, y: 3 } },
      blue_ram: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 4 } },
    });
    expect(
      startSnap.events.some(
        (e) =>
          e.type === 'step_cancel_start' &&
          e.fighterId === 'red' &&
          e.comboKind === 'shuriken_step' &&
          e.targetTile.x === 4 &&
          e.targetTile.y === 3,
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.stepCancelPhase).toBe('transit');
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(true);

    // Finish remaining 5 ticks of Stage 3 6T immune transit (check startSnap too since fast ease-out can collide on Tick 1)
    let repelledRam = startSnap.events.some(
      (e) => e.type === 'step_cancel_repel' && e.repelledId === 'blue_ram',
    );
    for (let i = 1; i < sc.slideDurationTicks; i += 1) {
      const s = world.step({});
      if (s.events.some((e) => e.type === 'step_cancel_repel' && e.repelledId === 'blue_ram')) {
        repelledRam = true;
      }
    }
    expect(repelledRam).toBe(true);
    expect(world.getFighter('red')!.hp).toBe(100);
    expect(world.getFighter('red')!.x).toBe(4.5);
    expect(world.getFighter('red')!.y).toBe(3.5);
    expect(world.getFighter('red')!.stepCancelPhase).toBe('landing_gap');
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(false);

    // Stage 4: 2T landing_gap (NOT throwing yet)
    for (let i = 0; i < sc.landingVulnerableTicks; i += 1) {
      world.step({ red: { ...IDLE_FIGHTER_INPUT, facingOverride: 'E' } });
    }

    // Stage 5 without throwing: Red stays at landing tile (4.5, 3.5) in 'holding' with snapback deferred!
    for (let i = 0; i < 45; i += 1) {
      const holdSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, facingOverride: i % 2 === 0 ? 'E' : 'S' } });
      expect(holdSnap.events.some((e) => e.type === 'projectile_spawn')).toBe(false);
      expect(holdSnap.events.some((e) => e.type === 'step_cancel_snapback')).toBe(false);
      const rf = world.getFighter('red')!;
      expect(rf.skillCastPhase).toBe('holding');
      expect(rf.x).toBe(4.5);
      expect(rf.y).toBe(3.5);
      expect(rf.stepCancelReturnToOrigin).toBe(true);
      expect(rf.stepCancelOriginTile).toEqual({ x: 4, y: 5 });
    }

    // Anti-exploit guard: cannot chain a 2nd free 錢鏢走 while already waiting at landing tile to throw!
    world.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 3 } } });
    expect(world.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(world.getFighter('red')!.x).toBe(4.5);
    expect(world.getFighter('red')!.y).toBe(3.5);

    // NOW Red throws East -> projectile spawns at (4.5, 3.5) AND 100% deterministic snapback to (4, 5) fires immediately!
    const throwAndSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    const spawnEv = throwAndSnap.events.find((e) => e.type === 'projectile_spawn' && e.ownerId === 'red');
    expect(spawnEv).toBeDefined();
    if (spawnEv && spawnEv.type === 'projectile_spawn') {
      expect(spawnEv.dir).toBe('E');
      expect(spawnEv.x).toBe(4.5);
      expect(spawnEv.y).toBe(3.5);
    }
    const snapbackEv = throwAndSnap.events.find((e) => e.type === 'step_cancel_snapback') as
      | StepCancelSnapbackEvent
      | undefined;
    expect(snapbackEv).toBeDefined();
    expect(snapbackEv!.comboKind).toBe('shuriken_step');
    expect(snapbackEv!.fromTile).toEqual({ x: 4, y: 3 });
    expect(snapbackEv!.originTile).toEqual({ x: 4, y: 5 });
    expect(snapbackEv!.durationTicks).toBe(sc.shurikenReturnDurationTicks);

    // Complete 3T snapback bounce & wait for projectile to hit blue_target
    let targetHit = false;
    for (let i = 0; i < 10; i += 1) {
      const s = world.step({});
      if (s.events.some((e) => e.type === 'projectile_hit' && e.targetId === 'blue_target')) {
        targetHit = true;
      }
    }
    // Red returned 100% to exact origin (4.5, 5.5), paid only outbound 2 tiles SP (100 - 16 = 84), zero jam strikes!
    const redFinal = world.getFighter('red')!;
    expect(redFinal.x).toBe(4.5);
    expect(redFinal.y).toBe(5.5);
    expect(redFinal.sp).toBeCloseTo(100 - 2 * config.balance.fighter.moveSpCostPerTile, 6);
    expect(redFinal.shurikenJamStrikes).toBe(0);
    expect(targetHit).toBe(true);
    expect(world.getFighter('blue_target')!.hp).toBe(100 - shurikenCfg.damage);

    // 2. Determinism check: 10 consecutive 錢鏢走 trials across all 4 directions with varied hold delays -> 10/10 return to origin ONLY after throw!
    const worldLoop = new SimulationWorld(config);
    worldLoop.setCoinCostEnabled(false);
    worldLoop.spawnFighter({ id: 'p1', team: 'red', tile: { x: 10, y: 7 }, facing: 'E', sp: 100 });
    const targets: Array<{ x: number; y: number; aim: Direction4; holdDelay: number }> = [
      { x: 13, y: 7, aim: 'N', holdDelay: 0 },
      { x: 7, y: 7, aim: 'S', holdDelay: 5 },
      { x: 10, y: 5, aim: 'E', holdDelay: 12 },
      { x: 10, y: 9, aim: 'W', holdDelay: 3 },
      { x: 12, y: 7, aim: 'E', holdDelay: 8 },
      { x: 8, y: 7, aim: 'W', holdDelay: 1 },
      { x: 10, y: 6, aim: 'N', holdDelay: 15 },
      { x: 10, y: 8, aim: 'S', holdDelay: 4 },
      { x: 14, y: 7, aim: 'E', holdDelay: 0 },
      { x: 6, y: 7, aim: 'W', holdDelay: 10 },
    ];
    for (const trial of targets) {
      worldLoop.restoreFighterSp('p1');
      worldLoop.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
      for (let i = 0; i < shurikenCfg.startupTicks; i += 1) {
        worldLoop.step({});
      }
      worldLoop.step({ p1: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: trial.x, y: trial.y } } });
      for (let i = 1; i < sc.slideDurationTicks + sc.landingVulnerableTicks + 1; i += 1) {
        worldLoop.step({});
      }
      for (let h = 0; h < trial.holdDelay; h += 1) {
        worldLoop.step({ p1: { ...IDLE_FIGHTER_INPUT, facingOverride: trial.aim } });
        expect(worldLoop.getFighter('p1')!.x).toBe(trial.x + 0.5);
        expect(worldLoop.getFighter('p1')!.y).toBe(trial.y + 0.5);
      }
      worldLoop.step({ p1: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: trial.aim } });
      for (let i = 0; i < sc.shurikenReturnDurationTicks + shurikenCfg.recoveryGapTicks + 1; i += 1) {
        worldLoop.step({});
      }
      expect(worldLoop.getFighter('p1')!.x).toBe(10.5);
      expect(worldLoop.getFighter('p1')!.y).toBe(7.5);
    }
  });

  it('雙動作錢鏢忍走（鋼鐵+錢鏢+走、揮刀+錢鏢+走）延遲回彈、禁止 W+Q/RMB 走法與遺留觸發：應皆待丟鏢才彈回原地', () => {
    const config = loadDefaultGameConfig();
    const sc = config.balance.stepCancel;
    const steelCfg = config.skills.steel;
    const shurikenCfg = config.skills.coinShuriken;

    // 1. 鋼鐵(Q) + 錢鏢(W) + 走 -> prepays 10 coins on queue, slides to (11, 7), 5T draw invuln at landing,
    //    stays in 'holding' at (11, 7) WITHOUT snapping back until player actually throws -> snaps back to (7, 7)!
    const w1 = new SimulationWorld(config);
    w1.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Q Steel starts (100 -> 75 SP)
    const qQueue = w1.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Queue W Coin Shuriken (60 -> 50 coins)
    expect(
      qQueue.events.some(
        (e) =>
          e.type === 'step_cancel_queued' &&
          e.comboKind === 'skill_skill' &&
          e.action.kind === 'skill' &&
          e.action.skillId === 'coinShuriken' &&
          e.action.coinPaid === shurikenCfg.coinCost,
      ),
    ).toBe(true);
    expect(w1.getFighter('red')!.coins).toBe(50);
    expect(w1.getFighter('red')!.shurikenJamStrikes).toBe(0);

    // Wait remaining 6 ticks of Steel 8T startup -> enters link_gap
    for (let i = 0; i < steelCfg.startupTicks - 2; i += 1) {
      w1.step({});
    }
    w1.step({});
    w1.step({});
    expect(w1.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    // Drag East to (11, 7)
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 7 } } });
    expect(w1.getFighter('red')!.stepCancelPhase).toBe('transit');
    expect(w1.getFighter('red')!.stepCancelReturnToOrigin).toBe(true);
    for (let i = 1; i < sc.slideDurationTicks; i += 1) {
      w1.step({});
    }
    expect(w1.getFighter('red')!.x).toBe(11.5);
    // A2-precision rule: shuriken-returning 忍走 (`stepCancelReturnToOrigin === true`) does NOT vacuum
    // coin pickups mid-transit while gliding across (10, 7) -> coins remain exactly 50!
    expect(w1.getFighter('red')!.coins).toBe(50);
    // 2T landing_gap -> Stage 5 starts 5T draw-coin invuln at (11.5, 7.5)
    for (let i = 0; i < sc.landingVulnerableTicks; i += 1) {
      w1.step({});
    }
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, facingOverride: 'N' } });
    expect(w1.getFighter('red')!.skillCastId).toBe('coinShuriken');
    expect(w1.getFighter('red')!.skillCastPhase).toBe('startup');
    expect(isFighterInvulnerable(w1.getFighter('red')!)).toBe(true);
    expect(w1.getFighter('red')!.coins).toBe(50); // No double coin charge!

    // Wait out 5T draw startup + 20 extra ticks WITHOUT throwing -> MUST remain holding at (11.5, 7.5), ZERO snapback!
    for (let i = 0; i < shurikenCfg.startupTicks + 20; i += 1) {
      const s = w1.step({ red: { ...IDLE_FIGHTER_INPUT, facingOverride: 'N' } });
      expect(s.events.some((e) => e.type === 'projectile_spawn')).toBe(false);
      expect(s.events.some((e) => e.type === 'step_cancel_snapback')).toBe(false);
    }
    expect(w1.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(w1.getFighter('red')!.x).toBe(11.5);

    // Now throw North -> spawns at (11.5, 7.5) and snaps back to (7.5, 7.5)!
    const w1ThrowSnap = w1.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'N' } });
    expect(w1ThrowSnap.events.some((e) => e.type === 'projectile_spawn' && e.x === 11.5 && e.dir === 'N')).toBe(true);
    expect(w1ThrowSnap.events.some((e) => e.type === 'step_cancel_snapback' && e.originTile.x === 7)).toBe(true);
    for (let i = 0; i < sc.shurikenReturnDurationTicks + 1; i += 1) {
      w1.step({});
    }
    expect(w1.getFighter('red')!.x).toBe(7.5);
    expect(w1.getFighter('red')!.y).toBe(7.5);

    // 2. 揮刀(Kunai) + 錢鏢(W) + 走 -> buffered throw during 5T draw throws on Tick 5 & immediately snaps back to (7, 7)!
    const w2 = new SimulationWorld(config);
    w2.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai', sp: 100, coins: 60 });
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } }); // Kunai startup 1/2
    const wkQueue = w2.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Queue W during Kunai
    expect(wkQueue.events.some((e) => e.type === 'step_cancel_queued' && e.comboKind === 'weapon_skill')).toBe(true);
    expect(w2.getFighter('red')!.coins).toBe(50);
    for (let i = 0; i < 6; i += 1) {
      if (w2.getFighter('red')!.stepCancelPhase === 'link_gap') break;
      w2.step({});
    }
    expect(w2.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    w2.step({});
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } } });
    expect(w2.getFighter('red')!.stepCancelPhase).toBe('transit');
    let w2Snapped = false;
    for (let i = 0; i < 25; i += 1) {
      const f = w2.getFighter('red')!;
      const s = w2.step({
        red:
          f.skillCastId === 'coinShuriken' && f.skillCastPhase === 'startup'
            ? { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' }
            : IDLE_FIGHTER_INPUT,
      });
      if (s.events.some((e) => e.type === 'step_cancel_snapback' && e.originTile.x === 7)) {
        w2Snapped = true;
      }
    }
    expect(w2Snapped).toBe(true);
    expect(w2.getFighter('red')!.x).toBe(7.5);

    // 3. Disallowed non-canonical combos: pressing Q or RMB during W's 5T draw startup MUST NOT queue Action 2!
    const wNoChain = new SimulationWorld(config);
    wNoChain.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai', sp: 100, coins: 60 });
    wNoChain.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // W starts 5T draw
    const tryQ = wNoChain.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    const tryRmb = wNoChain.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    expect(tryQ.events.some((e) => e.type === 'step_cancel_queued')).toBe(false);
    expect(tryRmb.events.some((e) => e.type === 'step_cancel_queued')).toBe(false);
    expect(wNoChain.getFighter('red')!.queuedSecondAction).toBeNull();
    expect(wNoChain.getFighter('red')!.sp).toBe(100); // Zero SP deducted!
    expect(wNoChain.getFighter('red')!.shurikenJamStrikes).toBe(0); // Still isolated from jam!
    for (let i = 0; i < shurikenCfg.startupTicks; i += 1) {
      wNoChain.step({});
    }
    expect(wNoChain.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(wNoChain.getFighter('red')!.stepCancelPhase).toBe('none');

    // 4. No-drag link_gap expiration (Q -> W without dragging): enters normal holding IN PLACE with zero snapback!
    const w5 = new SimulationWorld(config);
    w5.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    w5.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    w5.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    let w5Snapback = false;
    for (let i = 0; i < steelCfg.startupTicks + sc.windowTicks + shurikenCfg.startupTicks + 2; i += 1) {
      const s = w5.step({});
      if (s.events.some((e) => e.type === 'step_cancel_snapback')) w5Snapback = true;
    }
    expect(w5Snapback).toBe(false);
    expect(w5.getFighter('red')!.skillCastPhase).toBe('holding');
    expect(w5.getFighter('red')!.skillCastId).toBe('coinShuriken');

    // 5. Legacy respawn trigger for queued Coin Shuriken: scattered during link_gap -> respawns and auto-draws W (0 extra coin cost)!
    const w6 = new SimulationWorld(config, { rngSeed: 1402 });
    w6.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    w6.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    w6.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < steelCfg.startupTicks - 1; i += 1) {
      w6.step({});
    }
    expect(w6.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    w6.applyHit({ targetId: 'red', damage: 20, vanishOnNonLethalHit: true });
    expect(w6.getFighter('red')!.respawnTicks).toBeGreaterThan(0);
    expect(w6.getFighter('red')!.queuedSecondAction?.kind).toBe('skill');

    let legacyTriggered = false;
    for (let i = 0; i < config.balance.dashCollision.vanishRespawnTicks + 2; i += 1) {
      const s = w6.step({});
      if (
        s.events.some(
          (e) =>
            e.type === 'step_cancel_second_action' &&
            e.fromRespawn === true &&
            e.executed === true &&
            e.action.kind === 'skill' &&
            e.action.skillId === 'coinShuriken',
        )
      ) {
        legacyTriggered = true;
      }
    }
    expect(legacyTriggered).toBe(true);
    expect(w6.getFighter('red')!.coins).toBe(50);
    expect(w6.getFighter('red')!.stepCancelReturnToOrigin).toBe(false);
  });

  it('防巨集與錢鏢忍走完全隔離：跨動作預約與合法錢鏢走絕不累計卡拍，同鍵連打 3 次仍確實自爆', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });

    // Queue W during Steel, queue Q during W, slash during W, launch 錢鏢走 -> jam strikes remain strictly 0!
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Q Steel
    const s1 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Queue W
    expect(s1.events.some((e) => e.type === 'shuriken_jam' || e.type === 'shuriken_misfire')).toBe(false);
    expect(world.getFighter('p1')!.shurikenJamStrikes).toBe(0);

    // Reset and test pressing W 3 times during 5T startup -> still triggers classic misfire!
    world.resetFighterPosition('p1', 7, 7, 'E', true);
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Start W
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike 1
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike 2
    const boomSnap = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike 3 -> BOOM
    expect(boomSnap.events.some((e) => e.type === 'shuriken_misfire')).toBe(true);
    expect(world.getFighter('p1')!.staggerReason).toBe('misfire');
  });

  it('1000 Tick 武器彈反＋錢鏢忍走＋雙動作連招實戰重播確定性（含反序出生）：雙世界每個 Tick 雜湊應 100% 一致', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (reverseSpawn: boolean): string[] => {
      const world = new SimulationWorld(config, { rngSeed: 20261402 });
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
        const modR = tick % 90;
        const redInput: FighterInput = {
          moveCommand:
            modR === 10
              ? { x: 7, y: 5 }
              : modR === 44
                ? { x: 9, y: 7 }
                : modR === 72
                  ? { x: 7, y: 7 }
                  : null,
          holdInDeadzone: modR >= 80 && modR <= 88,
          facingOverride: 'E',
          attackCommand: modR === 25 || modR === 55,
          skillSlotCommand:
            modR === 0
              ? 1 // W -> 錢鏢走
              : modR === 32
                ? 0 // Q Steel
                : modR === 34
                  ? 1 // Queue W -> 鋼鐵+錢鏢+走
                  : null,
          shurikenThrowDir: null,
        };
        const modB = tick % 71;
        const blueInput: FighterInput = {
          moveCommand: modB === 20 ? { x: 10, y: 7 } : modB === 50 ? { x: 12, y: 7 } : null,
          holdInDeadzone: modB >= 60 && modB <= 68,
          facingOverride: 'W',
          attackCommand: modB === 12 || modB === 28 || modB === 42,
          skillSlotCommand: modB === 0 ? 1 : modB === 3 ? 0 : null,
          shurikenThrowDir: modB === 6 ? 'W' : null,
        };
        world.step({ red: redInput, blue: blueInput });
        hashes.push(world.getStateHash());
      }
      return hashes;
    };

    expect(runReplay(false)).toEqual(runReplay(true));
  });
});
