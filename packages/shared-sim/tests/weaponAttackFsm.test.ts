import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  getWeaponCadenceTicks,
  getWeaponTotalTicks,
  loadDefaultGameConfig,
  resolveWeaponAttackFrame,
  resolveWeaponHitTiles,
  type FighterInput,
} from '../src/index.js';

describe('[S1.2-U1] shared-sim — 雙武器九宮格 FSM、右鍵零延遲輸入與揮刀預備起拖', () => {
  it('右鍵零延遲觸發與揮刀中預備起拖：應於畫布任意位置 0ms 揮砍、揮刀中預先拉線放開並於收刀當 Tick 無縫衝刺', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai' });

    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    // Pointer far outside start radius (North): right-click triggers immediately with 0ms delay
    mapper.setPointerWorldPosition(6.5, 2.5);
    expect(mapper.isPointerInStartRadius(6.5, 7.5)).toBe(false);
    expect(mapper.triggerAttack(true)).toBe(true);

    const attackSample = mapper.sampleInput(6.5, 7.5, 'E', false);
    expect(attackSample.attackCommand).toBe(true);
    expect(attackSample.facingOverride).toBe('N');
    world.step({ p1: attackSample });
    expect(world.getFighter('p1')!.attackPhase).toBe('startup');

    // Mid-swing (Tick 1 of 7): player immediately clicks left-button on character, drags East to (10, 7) and releases!
    mapper.setPointerWorldPosition(6.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 6.5, 7.5, true)).toBe(true);
    mapper.setPointerWorldPosition(10.4, 7.5);
    expect(mapper.handlePointerUp(MOUSE_BUTTON_LEFT, 6.5, 7.5, 'N')).toBe(true);
    expect(mapper.getQueuedMoveCommand()).toEqual({ x: 10, y: 7 });

    // Advance remaining mid-attack ticks (attackTick 2..7) with retainPendingMove: true
    for (let i = 0; i < getWeaponTotalTicks(config.weapons.kunai) - 1; i += 1) {
      const f = world.getFighter('p1')!;
      const isMidNotEnding = f.attackPhase !== 'none' && f.attackTick < f.attackTotalTicks;
      const inp = mapper.sampleInput(f.x, f.y, f.facing, isMidNotEnding, {
        retainPendingMove: isMidNotEnding,
      });
      expect(inp.moveCommand).toBeNull();
      expect(mapper.getQueuedMoveCommand()).toEqual({ x: 10, y: 7 });
      world.step({ p1: inp });
    }

    // Final recovery tick finished: on exact next tick (attackTick === attackTotalTicks), queued move fires with 0 dead tick!
    const preFinish = world.getFighter('p1')!;
    expect(preFinish.attackTick).toBe(preFinish.attackTotalTicks);
    const launchInput = mapper.sampleInput(preFinish.x, preFinish.y, preFinish.facing, false, {
      retainPendingMove: false,
    });
    expect(launchInput.moveCommand).toEqual({ x: 10, y: 7 });
    expect(mapper.getQueuedMoveCommand()).toBeNull();

    world.step({ p1: launchInput });
    const dashing = world.getFighter('p1')!;
    expect(dashing.attackPhase).toBe('none');
    expect(dashing.isMoving).toBe(true);
    expect(dashing.moveDir).toBe('E');
    expect(dashing.moveTargetX).toBe(10.5);

    // Hard lock (stagger/moving) drops queued move and never buffers attacks
    mapper.setPointerWorldPosition(6.5, 7.5);
    expect(mapper.triggerAttack(false)).toBe(false);
    mapper.triggerAttack(true);
    expect(mapper.sampleInput(dashing.x, dashing.y, dashing.facing, true).attackCommand).toBe(false);
    expect(mapper.sampleInput(dashing.x, dashing.y, dashing.facing, false).attackCommand).toBe(false);

    // Same-tick Mode 2 combo: holding left-drag, tap RMB then release LMB within the SAME 33ms tick
    // must preserve the newly released move and launch it with 0 dead ticks on recovery completion!
    const world2 = new SimulationWorld(config);
    world2.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana' });
    const mapper2 = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });
    mapper2.setPointerWorldPosition(6.6, 7.5);
    expect(mapper2.handlePointerDown(MOUSE_BUTTON_LEFT, 6.5, 7.5, true)).toBe(true);
    mapper2.setPointerWorldPosition(10.4, 7.5);
    expect(mapper2.triggerAttack(true)).toBe(true);
    expect(mapper2.handlePointerUp(MOUSE_BUTTON_LEFT, 6.5, 7.5, 'E')).toBe(true);
    expect(mapper2.getQueuedMoveCommand()).toEqual({ x: 10, y: 7 });

    const sameTickSample = mapper2.sampleInput(6.5, 7.5, 'E', false);
    expect(sameTickSample.attackCommand).toBe(true);
    expect(sameTickSample.moveCommand).toBeNull();
    expect(mapper2.getQueuedMoveCommand()).toEqual({ x: 10, y: 7 });
    world2.step({ p1: sameTickSample });

    for (let i = 1; i < getWeaponTotalTicks(config.weapons.katana); i += 1) {
      const f = world2.getFighter('p1')!;
      const isMidNotEnding = f.attackPhase !== 'none' && f.attackTick < f.attackTotalTicks;
      const inp = mapper2.sampleInput(f.x, f.y, f.facing, isMidNotEnding, {
        retainPendingMove: isMidNotEnding,
      });
      world2.step({ p1: inp });
    }
    const postKatana = world2.getFighter('p1')!;
    const dashLaunch = mapper2.sampleInput(postKatana.x, postKatana.y, postKatana.facing, false);
    expect(dashLaunch.moveCommand).toEqual({ x: 10, y: 7 });
    world2.step({ p1: dashLaunch });
    expect(world2.getFighter('p1')!.isMoving).toBe(true);
    expect(world2.getFighter('p1')!.moveTargetX).toBe(10.5);
  });

  it('左鍵按住不放期間右鍵揮刀（方案 1）：死區外應維持拖曳預覽待放開才衝刺，死區內應中斷集氣且收刀後重走 5T 起手', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 60, weaponId: 'kunai' });

    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    // Case 1: Hold left-drag outside deadzone (aiming 4 tiles East), tap right-click without releasing left button
    mapper.setPointerWorldPosition(6.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 6.5, 7.5, true)).toBe(true);
    mapper.setPointerWorldPosition(10.5, 7.5); // Outside deadzone -> East preview
    expect(mapper.triggerAttack(true)).toBe(true);
    expect(mapper.isDragArmed()).toBe(true); // Drag remains armed!

    // Complete entire Kunai swing (7T) + 1 free tick while still holding left-drag outside deadzone
    for (let t = 0; t <= getWeaponTotalTicks(config.weapons.kunai); t += 1) {
      const f = world.getFighter('p1')!;
      const isMidNotEnding = f.attackPhase !== 'none' && f.attackTick < f.attackTotalTicks;
      const inp = mapper.sampleInput(f.x, f.y, f.facing, isMidNotEnding, {
        retainPendingMove: isMidNotEnding,
      });
      world.step({ p1: inp });
    }

    // After recovery finishes, still holding left button outside deadzone -> stationary, NOT charging, drag still armed!
    const afterAimSlash = world.getFighter('p1')!;
    expect(afterAimSlash.attackPhase).toBe('none');
    expect(afterAimSlash.isMoving).toBe(false);
    expect(afterAimSlash.chargePhase).toBe('none');
    expect(mapper.isDragArmed()).toBe(true);
    expect(mapper.getDragPreview(afterAimSlash.x, afterAimSlash.y, afterAimSlash.facing)?.targetTile).toEqual({
      x: 10,
      y: 7,
    });

    // Now pull pointer back into deadzone while still holding left button -> charge startup (5T) -> charging
    // Also wait out any remaining post-recovery weapon cooldown before testing Case 2's emergency slash
    mapper.setPointerWorldPosition(6.6, 7.5);
    const chargeAndCooldownTicks = Math.max(
      config.balance.charge.startupTicks + 2,
      config.weapons.kunai.cooldownTicks,
    );
    for (let i = 0; i < chargeAndCooldownTicks; i += 1) {
      const f = world.getFighter('p1')!;
      world.step({ p1: mapper.sampleInput(f.x, f.y, f.facing, false) });
    }
    const charging = world.getFighter('p1')!;
    expect(charging.chargePhase).toBe('charging');
    const spBeforeEmergencySlash = charging.sp;

    // Case 2: Emergency right-click while holding inside deadzone -> interrupts charge, keeps dragArmed, 0 SP regen during swing
    expect(mapper.triggerAttack(true)).toBe(true);
    expect(mapper.isDragArmed()).toBe(true);
    world.step({ p1: mapper.sampleInput(charging.x, charging.y, charging.facing, false) });
    const midSlash = world.getFighter('p1')!;
    expect(midSlash.attackPhase).toBe('startup');
    expect(midSlash.chargePhase).toBe('none');
    expect(midSlash.sp).toBeCloseTo(spBeforeEmergencySlash - config.weapons.kunai.spCost, 6);

    // Finish remaining 6 ticks of Kunai swing while still holding deadzone -> 0 SP regenerated during entire swing
    for (let i = 1; i < getWeaponTotalTicks(config.weapons.kunai); i += 1) {
      const f = world.getFighter('p1')!;
      const isMidNotEnding = f.attackPhase !== 'none' && f.attackTick < f.attackTotalTicks;
      world.step({
        p1: mapper.sampleInput(f.x, f.y, f.facing, isMidNotEnding, {
          retainPendingMove: isMidNotEnding,
        }),
      });
    }
    expect(world.getFighter('p1')!.sp).toBeCloseTo(spBeforeEmergencySlash - config.weapons.kunai.spCost, 6);

    // Next 5 ticks holding deadzone must restart full 5T startup (no regen yet) before resuming charging on tick 6
    for (let i = 1; i <= config.balance.charge.startupTicks; i += 1) {
      const f = world.getFighter('p1')!;
      world.step({ p1: mapper.sampleInput(f.x, f.y, f.facing, false) });
      expect(world.getFighter('p1')!.chargePhase).toBe('startup');
      expect(world.getFighter('p1')!.sp).toBeCloseTo(spBeforeEmergencySlash - config.weapons.kunai.spCost, 6);
    }
    const fReady = world.getFighter('p1')!;
    world.step({ p1: mapper.sampleInput(fReady.x, fReady.y, fReady.facing, false) });
    expect(world.getFighter('p1')!.chargePhase).toBe('charging');
    expect(world.getFighter('p1')!.sp).toBeGreaterThan(spBeforeEmergencySlash - config.weapons.kunai.spCost);
  });

  it('原版九宮格攻擊格位（苦無 2/4/6/8 vs 太刀 123/147/369/789）與掩體遮蔽：應四向精準對齊並截斷 # 掩體格', () => {
    const config = loadDefaultGameConfig();
    const { kunai, katana } = config.weapons;
    const center = { x: 10, y: 7 }; // Open center of arena_01

    // Kunai: 1 cell directly ahead (2 / 4 / 6 / 8 around 5)
    expect(resolveWeaponHitTiles(center, 'N', kunai).activeTiles).toEqual([{ x: 10, y: 6 }]);
    expect(resolveWeaponHitTiles(center, 'S', kunai).activeTiles).toEqual([{ x: 10, y: 8 }]);
    expect(resolveWeaponHitTiles(center, 'E', kunai).activeTiles).toEqual([{ x: 11, y: 7 }]);
    expect(resolveWeaponHitTiles(center, 'W', kunai).activeTiles).toEqual([{ x: 9, y: 7 }]);

    // Katana: 3-cell wide front cleave (123 / 789 / 369 / 147 around 5)
    expect(resolveWeaponHitTiles(center, 'N', katana).activeTiles).toEqual([
      { x: 9, y: 6 },
      { x: 10, y: 6 },
      { x: 11, y: 6 },
    ]);
    expect(resolveWeaponHitTiles(center, 'S', katana).activeTiles).toEqual([
      { x: 11, y: 8 },
      { x: 10, y: 8 },
      { x: 9, y: 8 },
    ]);
    expect(resolveWeaponHitTiles(center, 'E', katana).activeTiles).toEqual([
      { x: 11, y: 6 },
      { x: 11, y: 7 },
      { x: 11, y: 8 },
    ]);
    expect(resolveWeaponHitTiles(center, 'W', katana).activeTiles).toEqual([
      { x: 9, y: 8 },
      { x: 9, y: 7 },
      { x: 9, y: 6 },
    ]);

    // Cover occlusion: standing at (4, 7) facing East into interior cover '#' at (5, 7)
    // In arena_01, (5, 6), (5, 7), (5, 8) are all '#' cover -> Katana East has 0 active, 3 blocked!
    const blockedEast = resolveWeaponHitTiles({ x: 4, y: 7 }, 'E', katana, config.map);
    expect(blockedEast.activeTiles).toEqual([]);
    expect(blockedEast.blockedTiles).toHaveLength(3);

    // Standing at (4, 5) facing East: (5, 4) & (5, 5) are '.', (5, 6) is '#' -> 2 active, 1 blocked
    const partialEast = resolveWeaponHitTiles({ x: 4, y: 5 }, 'E', katana, config.map);
    expect(partialEast.activeTiles).toEqual([
      { x: 5, y: 4 },
      { x: 5, y: 5 },
    ]);
    expect(partialEast.blockedTiles).toEqual([{ x: 5, y: 6 }]);
  });

  it('苦無與太刀完整 FSM 生命週期：應依 weapons.json 幀數逐 Tick 精準切換前搖／判定／後搖、鎖定面朝與切武並於結束當 Tick 無縫恢復自由', () => {
    const config = loadDefaultGameConfig();
    const { kunai, katana } = config.weapons;
    const expectedPhaseSeq = (w: typeof kunai) => [
      ...Array<string>(w.startupTicks).fill('startup'),
      ...Array<string>(w.activeTicks).fill('active'),
      ...Array<string>(w.recoveryTicks).fill('recovery'),
    ];
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai' });

    const startSnap = world.step({
      p1: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'S',
        attackCommand: true,
        weaponSwitch: null,
      },
    });
    expect(startSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_attack_start',
        fighterId: 'p1',
        weaponId: 'kunai',
        dir: 'S',
        spCost: kunai.spCost,
      }),
    );

    const kunaiTotal = getWeaponTotalTicks(kunai);
    const observedPhases: string[] = [world.getFighter('p1')!.attackPhase];
    for (let tickIdx = 2; tickIdx <= kunaiTotal; tickIdx += 1) {
      world.step({
        p1: {
          moveCommand: { x: 10, y: 7 },
          holdInDeadzone: true,
          facingOverride: 'W',
          attackCommand: true,
          weaponSwitch: 'katana',
        },
      });
      const f = world.getFighter('p1')!;
      observedPhases.push(f.attackPhase);
      expect(f.attackTick).toBe(tickIdx);
      expect(f.attackDir).toBe('S');
      expect(f.facing).toBe('S');
      expect(f.isMoving).toBe(false);
      expect(f.chargePhase).toBe('none');
      expect(f.weaponId).toBe('kunai');
    }

    expect(observedPhases).toEqual(expectedPhaseSeq(kunai));

    // Exact tick after recovery ends: body is IMMEDIATELY unlocked (can switch weapon & turn/move),
    // while post-recovery attackCooldownTicks blocks re-swinging and is NOT reset by weapon switch!
    world.step({
      p1: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'E',
        attackCommand: true,
        weaponSwitch: 'katana',
      },
    });
    const postRecovery = world.getFighter('p1')!;
    expect(postRecovery.weaponId).toBe('katana');
    expect(postRecovery.attackPhase).toBe('none');
    expect(postRecovery.facing).toBe('E');

    if (kunai.cooldownTicks > 0) {
      expect(postRecovery.attackCooldownTicks).toBe(kunai.cooldownTicks - 1);
      // Wait remaining cooldown ticks; attacking during cooldown must stay blocked
      for (let c = 1; c < kunai.cooldownTicks; c += 1) {
        world.step({
          p1: {
            moveCommand: null,
            holdInDeadzone: false,
            facingOverride: 'E',
            attackCommand: true,
            weaponSwitch: null,
          },
        });
        expect(world.getFighter('p1')!.attackPhase).toBe('none');
      }
      expect(world.getFighter('p1')!.attackCooldownTicks).toBe(0);
      // Exact tick cooldown hits 0 (total cadence = 2+2+4+11 = 19T): Katana swing launches cleanly
      world.step({
        p1: {
          moveCommand: null,
          holdInDeadzone: false,
          facingOverride: 'E',
          attackCommand: true,
          weaponSwitch: null,
        },
      });
    }

    const katanaStart = world.getFighter('p1')!;
    const katanaTotal = getWeaponTotalTicks(katana);
    expect(katanaStart.weaponId).toBe('katana');
    expect(katanaStart.attackWeaponId).toBe('katana');
    expect(katanaStart.attackPhase).toBe('startup');
    expect(katanaStart.attackTick).toBe(1);
    expect(katanaStart.attackTotalTicks).toBe(katanaTotal);
    expect(katanaStart.attackDir).toBe('E');

    const katanaPhases: string[] = [katanaStart.attackPhase];
    for (let tickIdx = 2; tickIdx <= katanaTotal; tickIdx += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
      katanaPhases.push(world.getFighter('p1')!.attackPhase);
    }
    expect(katanaPhases).toEqual(expectedPhaseSeq(katana));

    world.step({ p1: IDLE_FIGHTER_INPUT });
    const done = world.getFighter('p1')!;
    expect(done.attackPhase).toBe('none');
    expect(done.attackWeaponId).toBeNull();
    expect(done.attackTick).toBe(0);
    expect(done.attackStepCancelOpen).toBe(false);
    expect(done.attackCooldownTicks).toBe(Math.max(0, katana.cooldownTicks - 1));
  });

  it('收招硬直與揮刀冷卻分離＋冷卻尾端微緩衝：收招後應立即解鎖移動／集氣而不卡頓，且冷卻尾端點擊應於就緒當 Tick 精準出刀', () => {
    const config = loadDefaultGameConfig();
    const { katana } = config.weapons;
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana' });

    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    // Launch Katana swing at tick 0
    world.step({
      p1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    // Advance remaining body animation ticks (ticks 2..total)
    for (let i = 1; i < getWeaponTotalTicks(katana); i += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
    }

    // Immediately on recovery completion tick, fighter can dash freely while weapon cooldown ticks down!
    world.step({
      p1: { moveCommand: { x: 9, y: 7 }, holdInDeadzone: false, facingOverride: null },
    });
    const dashingOnCooldown = world.getFighter('p1')!;
    expect(dashingOnCooldown.attackPhase).toBe('none');
    expect(dashingOnCooldown.isMoving).toBe(true);
    expect(dashingOnCooldown.moveDir).toBe('E');
    expect(dashingOnCooldown.attackCooldownTicks).toBe(katana.cooldownTicks - 1);

    // Let dash finish and cooldown drain down to 2 ticks remaining
    while (world.getFighter('p1')!.attackCooldownTicks > 2) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
    }
    const nearReady = world.getFighter('p1')!;
    expect(nearReady.isMoving).toBe(false);
    expect(nearReady.attackCooldownTicks).toBe(2);

    // Click right-mouse 2 ticks before cooldown finishes -> buffered via retainPendingAttack and fires on exact tick 0!
    mapper.setPointerWorldPosition(nearReady.x, nearReady.y - 2);
    expect(mapper.triggerAttack(true)).toBe(true);
    for (let i = 0; i < 2; i += 1) {
      const f = world.getFighter('p1')!;
      const inp = mapper.sampleInput(f.x, f.y, f.facing, false, { retainPendingAttack: true });
      expect(inp.attackCommand).toBe(false);
      world.step({ p1: inp });
    }
    const readyFighter = world.getFighter('p1')!;
    expect(readyFighter.attackCooldownTicks).toBe(0);
    const fireInp = mapper.sampleInput(readyFighter.x, readyFighter.y, readyFighter.facing, false, {
      retainPendingAttack: false,
    });
    expect(fireInp.attackCommand).toBe(true);
    world.step({ p1: fireInp });
    expect(world.getFighter('p1')!.attackPhase).toBe('startup');
    expect(world.getFighter('p1')!.attackDir).toBe('N');
  });

  it('武器微額耗技（苦無 3 SP／太刀 5 SP）、技不足拒絕與無限技免費揮砍：應精準扣技、SP 不足時發出 weapon_attack_denied 且不進入前搖', () => {
    const config = loadDefaultGameConfig();
    expect(config.weapons.kunai.spCost).toBe(3);
    expect(config.weapons.katana.spCost).toBe(5);
    expect(config.weapons.kunai.spRefundOnHit).toBe(true);
    expect(config.weapons.katana.spRefundOnHit).toBe(true);

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, sp: 4, weaponId: 'katana' });

    const deniedSnap = world.step({
      p1: { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', attackCommand: true },
    });
    expect(deniedSnap.events).toContainEqual(
      expect.objectContaining({
        type: 'weapon_attack_denied',
        fighterId: 'p1',
        weaponId: 'katana',
        reason: 'insufficient_sp',
        requiredSp: 5,
        currentSp: 4,
      }),
    );
    expect(world.getFighter('p1')!.attackPhase).toBe('none');
    expect(world.getFighter('p1')!.sp).toBe(4);

    world.step({
      p1: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'E',
        attackCommand: true,
        weaponSwitch: 'kunai',
      },
    });
    expect(world.getFighter('p1')!.attackPhase).toBe('startup');
    expect(world.getFighter('p1')!.sp).toBe(1);
    expect(world.getFighter('p1')!.attackSpPaid).toBe(3);

    for (let i = 1; i < getWeaponCadenceTicks(config.weapons.kunai); i += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
    }
    world.grantInfiniteSp('p1', 30);
    world.step({
      p1: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'N',
        attackCommand: true,
        weaponSwitch: 'katana',
      },
    });
    const infAttack = world.getFighter('p1')!;
    expect(infAttack.attackPhase).toBe('startup');
    expect(infAttack.attackWeaponId).toBe('katana');
    expect(infAttack.sp).toBe(1);
    expect(infAttack.attackSpPaid).toBe(0);
  });

  it('資料驅動揮刀走取消視窗（stepCancelable／stepCancelWindowTicks）：應僅於後搖前段精準開啟 attackStepCancelOpen，關閉開關時全程維持 false', () => {
    const config = loadDefaultGameConfig();
    const { kunai, katana } = config.weapons;
    const expectedWindowFlags = (w: typeof kunai) => [
      ...Array<boolean>(w.startupTicks).fill(false),
      ...Array<boolean>(w.activeTicks).fill(false),
      ...Array<boolean>(w.stepCancelWindowTicks).fill(true),
      ...Array<boolean>(w.recoveryTicks - w.stepCancelWindowTicks).fill(false),
    ];

    const kunaiWindowFlags = Array.from({ length: getWeaponTotalTicks(kunai) }, (_, idx) =>
      resolveWeaponAttackFrame(kunai, idx + 1).stepCancelOpen,
    );
    expect(kunaiWindowFlags).toEqual(expectedWindowFlags(kunai));

    const katanaWindowFlags = Array.from({ length: getWeaponTotalTicks(katana) }, (_, idx) =>
      resolveWeaponAttackFrame(katana, idx + 1).stepCancelOpen,
    );
    expect(katanaWindowFlags).toEqual(expectedWindowFlags(katana));

    const disabledConfig = structuredClone(config);
    disabledConfig.weapons.kunai.stepCancelable = false;
    const worldEnabled = new SimulationWorld(config);
    const worldDisabled = new SimulationWorld(disabledConfig);
    worldEnabled.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, weaponId: 'kunai' });
    worldDisabled.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, weaponId: 'kunai' });

    const attackInput: FighterInput = {
      moveCommand: null,
      holdInDeadzone: false,
      facingOverride: 'E',
      attackCommand: true,
    };

    const enabledSeq: boolean[] = [];
    const disabledSeq: boolean[] = [];
    for (let t = 0; t < getWeaponTotalTicks(kunai); t += 1) {
      const inp = t === 0 ? attackInput : IDLE_FIGHTER_INPUT;
      worldEnabled.step({ p1: inp });
      worldDisabled.step({ p1: inp });
      enabledSeq.push(worldEnabled.getFighter('p1')!.attackStepCancelOpen);
      disabledSeq.push(worldDisabled.getFighter('p1')!.attackStepCancelOpen);
    }

    expect(enabledSeq).toEqual(kunaiWindowFlags);
    expect(disabledSeq.every((v) => v === false)).toBe(true);
  });

  it('揮砍途中遭敵方衝撞或退場／衝刺狀態鎖定：應立即清除攻擊狀態，且衝刺／破氣硬直／退場期間禁止揮砍與切武', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'W', weaponId: 'katana' });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai' });

    world.step({
      red: { moveCommand: null, holdInDeadzone: false, facingOverride: 'W', attackCommand: true },
      blue: { moveCommand: { x: 10, y: 7 }, holdInDeadzone: false, facingOverride: 'E' },
    });

    const redAfterHit = world.getFighter('red')!;
    expect(redAfterHit.respawnTicks).toBe(config.balance.dashCollision.vanishRespawnTicks);
    expect(redAfterHit.attackPhase).toBe('none');
    expect(redAfterHit.attackWeaponId).toBeNull();

    world.step({
      red: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'E',
        attackCommand: true,
        weaponSwitch: 'kunai',
      },
      blue: IDLE_FIGHTER_INPUT,
    });
    expect(world.getFighter('red')!.attackPhase).toBe('none');
    expect(world.getFighter('red')!.weaponId).toBe('katana');

    const blueMidDash = world.getFighter('blue')!;
    expect(blueMidDash.isMoving).toBe(true);
    world.step({
      blue: {
        moveCommand: null,
        holdInDeadzone: false,
        facingOverride: 'N',
        attackCommand: true,
        weaponSwitch: 'katana',
      },
    });
    expect(world.getFighter('blue')!.attackPhase).toBe('none');
    expect(world.getFighter('blue')!.weaponId).toBe('kunai');
  });

  it('執行 1000 Tick 含雙武器切換、右鍵揮砍與衝刺交錯之雙世界重播：應逐位元狀態雜湊完全一致，且單一武器差異即改變雜湊', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (startWeapon: 'kunai' | 'katana', seed: number) => {
      const world = new SimulationWorld(config, { rngSeed: seed });
      world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 4, y: 7 }, facing: 'E', weaponId: startWeapon });
      world.spawnFighter({ id: 'p2', team: 'blue', tile: { x: 16, y: 7 }, facing: 'W', weaponId: 'kunai' });

      const hashes: string[] = [];
      for (let t = 0; t < 1000; t += 1) {
        const p1 = world.getFighter('p1')!;
        let p1Input: FighterInput = IDLE_FIGHTER_INPUT;

        if (t % 110 === 5) {
          p1Input = {
            moveCommand: null,
            holdInDeadzone: false,
            facingOverride: 'E',
            attackCommand: true,
            weaponSwitch: p1.weaponId === 'kunai' ? 'katana' : 'kunai',
          };
        } else if (t % 35 === 0) {
          p1Input = {
            moveCommand: null,
            holdInDeadzone: false,
            facingOverride: (['N', 'E', 'S', 'W'] as const)[(t / 35) % 4]!,
            attackCommand: true,
          };
        } else if (t % 60 === 20 && p1.sp >= 24) {
          const nextX = p1.x < 7 ? 7 : 4;
          p1Input = {
            moveCommand: { x: nextX, y: 7 },
            holdInDeadzone: false,
            facingOverride: null,
          };
        } else if (p1.sp < 30) {
          p1Input = {
            moveCommand: null,
            holdInDeadzone: true,
            facingOverride: 'E',
          };
        }

        world.step({ p1: p1Input, p2: IDLE_FIGHTER_INPUT });
        if (t % 100 === 99) {
          hashes.push(world.getStateHash());
        }
      }
      return { finalHash: world.getStateHash(), hashes };
    };

    const runA = runReplay('kunai', 0x51a0b1);
    const runB = runReplay('kunai', 0x51a0b1);
    const runKatana = runReplay('katana', 0x51a0b1);

    expect(runA.hashes).toEqual(runB.hashes);
    expect(runA.finalHash).toBe(runB.finalHash);
    expect(runA.finalHash).not.toBe(runKatana.finalHash);
  });
});
