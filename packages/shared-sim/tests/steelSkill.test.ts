import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  InputMapper,
  MOUSE_BUTTON_LEFT,
  SimulationWorld,
  applySteelDamageReduction,
  isFighterInvulnerable,
  loadDefaultGameConfig,
  type FighterInput,
} from '../src/index.js';

describe('[S1.3-U1] shared-sim — 忍術「鋼鐵」單槽無 CD、8T 無敵動畫、2T 可命中空隙、減傷 50% 與神水照扣技', () => {
  it('鋼鐵單槽完整生命週期與神水開技規則：應扣 25 SP、歷經 8T 無敵動畫、啟動 135T 減傷與 2T 空隙，且神水下開技仍須扣 25 SP（僅移動免費）', () => {
    const config = loadDefaultGameConfig();
    const steelCfg = config.skills.steel;
    expect(steelCfg.startupTicks).toBe(8);
    expect(steelCfg.recoveryGapTicks).toBe(2);
    expect(steelCfg.spCost).toBe(25);
    expect(steelCfg.durationTicks).toBe(135);
    expect(steelCfg.cooldownTicks).toBe(0);
    expect(steelCfg.damageReduction).toBe(0.5);

    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    expect(world.getFighter('p1')!.skillSlots.length).toBeGreaterThanOrEqual(1);
    expect(world.getFighter('p1')!.skillSlots[0]!.skillId).toBe('steel');

    // Tick 0: Cast Steel on single slot 0 (Q)
    const snap0 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    const f0 = world.getFighter('p1')!;
    expect(f0.sp).toBe(75);
    expect(f0.skillCastPhase).toBe('startup');
    expect(f0.skillCastId).toBe('steel');
    expect(f0.skillCastSlotIndex).toBe(0);
    expect(f0.skillCastTick).toBe(1);
    expect(f0.skillCastTotalTicks).toBe(8);
    expect(isFighterInvulnerable(f0)).toBe(true);
    expect(f0.steelBuffTicks).toBe(0);
    expect(snap0.events.some((e) => e.type === 'skill_cast_start' && e.slotIndex === 0 && e.spCost === 25)).toBe(true);

    // Ticks 1..7: remain invulnerable across all 8 startup ticks
    for (let t = 2; t <= 8; t += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
      const ft = world.getFighter('p1')!;
      expect(ft.skillCastPhase).toBe('startup');
      expect(ft.skillCastTick).toBe(t);
      expect(isFighterInvulnerable(ft)).toBe(true);
    }

    // Tick 8: cast completes, buff activates (135T -> 134 after Phase C), mandatory 2T vulnerable gap starts (2 -> 1),
    // AND fighter can immediately dash on this exact completion tick with 0 dead ticks!
    const snapDone = world.step({
      p1: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 8, y: 7 } },
    });
    const fDone = world.getFighter('p1')!;
    expect(fDone.skillCastPhase).toBe('none');
    expect(isFighterInvulnerable(fDone)).toBe(false);
    expect(fDone.steelBuffTicks).toBe(134);
    expect(fDone.steelBuffTotalTicks).toBe(135);
    expect(fDone.skillSlots[0]!.cooldownTicks).toBe(1);
    expect(fDone.isMoving).toBe(true);
    expect(fDone.moveDir).toBe('E');
    expect(
      snapDone.events.some(
        (e) =>
          e.type === 'skill_cast_complete' &&
          e.slotIndex === 0 &&
          e.durationTicks === 135 &&
          e.cooldownTicks === 2,
      ),
    ).toBe(true);

    // Advance remaining 134 ticks so Steel buff expires on exact tick 142 (135 ticks total active)
    for (let i = 0; i < 133; i += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
      expect(world.getFighter('p1')!.steelBuffTicks).toBeGreaterThan(0);
    }
    world.step({ p1: IDLE_FIGHTER_INPUT });
    expect(world.getFighter('p1')!.steelBuffTicks).toBe(0);
    expect(world.getFighter('p1')!.steelBuffTotalTicks).toBe(0);
    expect(world.getFighter('p1')!.skillSlots[0]!.cooldownTicks).toBe(0);

    // Under 神水 (infiniteSpTicks), Steel STILL costs 25 SP (movement is free, skills are NOT free!)
    world.grantInfiniteSp('p1', 30);
    const spBeforeWaterCast = world.getFighter('p1')!.sp;
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(world.getFighter('p1')!.skillCastPhase).toBe('startup');
    expect(world.getFighter('p1')!.sp).toBeCloseTo(spBeforeWaterCast - steelCfg.spCost, 6);

    // With SP < 25 even under 神水: cannot cast Steel, but CAN still dash freely!
    world.spawnFighter({ id: 'drywater', team: 'red', tile: { x: 6, y: 3 }, facing: 'E', sp: 0, infiniteSpTicks: 30 });
    const denyWater = world.step({ drywater: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(
      denyWater.events.some(
        (e) => e.type === 'skill_cast_denied' && e.fighterId === 'drywater' && e.reason === 'insufficient_sp',
      ),
    ).toBe(true);
    world.step({ drywater: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 12, y: 3 } } });
    expect(world.getFighter('drywater')!.isMoving).toBe(true);
  });

  it('0 CD 連放與強制 2T 可命中收招空隙：動畫結束後 2T 內不可無縫再按 Q 且可受擊（防無限無敵），第 3 Tick 即可再放刷新鋼鐵', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });

    // Cast #1 (Ticks 0..7 = 8T invulnerable)
    world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < 7; i += 1) {
      world.step({});
    }
    expect(world.getFighter('p1')!.skillCastTick).toBe(8);

    // Tick 10 (Gap tick 1 of 2): trying to spam Q immediately on completion tick is DENIED with recast_gap, AND fighter is vulnerable!
    const gapSnap1 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(
      gapSnap1.events.some(
        (e) => e.type === 'skill_cast_denied' && e.slotIndex === 0 && e.reason === 'recast_gap',
      ),
    ).toBe(true);
    expect(world.getFighter('p1')!.skillCastPhase).toBe('none');
    expect(isFighterInvulnerable(world.getFighter('p1')!)).toBe(false);

    // Direct hit during gap tick 1 succeeds (mitigated 50% by newly active Steel: 20 -> 10)
    const hitInGap = world.applyHit({ targetId: 'p1', damage: 20 });
    expect(hitInGap.applied).toBe(true);
    expect(hitInGap.steelMitigated).toBe(true);
    expect(hitInGap.damageDealt).toBe(10);

    // Tick 11 (Gap tick 2 of 2): still denied with recast_gap
    const gapSnap2 = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(
      gapSnap2.events.some(
        (e) => e.type === 'skill_cast_denied' && e.slotIndex === 0 && e.reason === 'recast_gap',
      ),
    ).toBe(true);
    expect(world.getFighter('p1')!.skillCastPhase).toBe('none');
    expect(world.getFighter('p1')!.skillSlots[0]!.cooldownTicks).toBe(0);

    // Tick 12 (After 2T vulnerable gap): 0 CD allows immediate re-cast on the SAME Q slot!
    const recastSnap = world.step({ p1: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(recastSnap.events.some((e) => e.type === 'skill_cast_start' && e.slotIndex === 0)).toBe(true);
    expect(world.getFighter('p1')!.skillCastPhase).toBe('startup');
    expect(isFighterInvulnerable(world.getFighter('p1')!)).toBe(true);

    // Low SP denial test (without infinite SP, < 25 SP cannot cast)
    world.spawnFighter({ id: 'lowsp', team: 'red', tile: { x: 4, y: 7 }, facing: 'E', sp: 24 });
    const lowSpSnap = world.step({ lowsp: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(
      lowSpSnap.events.some(
        (e) =>
          e.type === 'skill_cast_denied' &&
          e.fighterId === 'lowsp' &&
          e.reason === 'insufficient_sp' &&
          e.requiredSp === 25,
      ),
    ).toBe(true);
    expect(world.getFighter('lowsp')!.skillCastPhase).toBe('none');
  });

  it('10T 施法變身無敵擋招：應於變身期間完全免疫一般衝撞與近戰揮砍（含同 Tick 反應開鋼鐵硬吃來襲）', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E' });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', weaponId: 'katana' });

    // Same-tick reactive Steel cast right as Blue launches a dash straight through Red
    world.step({
      red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 },
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 6, y: 7 } },
    });
    for (let i = 0; i < 4; i += 1) {
      const snap = world.step({ red: IDLE_FIGHTER_INPUT, blue: IDLE_FIGHTER_INPUT });
      expect(snap.events.some((e) => e.type === 'dash_hit')).toBe(false);
    }
    expect(world.getFighter('red')!.hp).toBe(100);
    expect(world.getFighter('red')!.respawnTicks).toBe(0);
    expect(world.getFighter('blue')!.x).toBe(6.5);

    // Melee Kunai slash during Red's 10T invulnerable startup misses completely
    world.resetFighterPosition('red', 8, 7, 'E', true);
    world.resetFighterPosition('blue', 9, 7, 'W', true);
    world.setFighterWeapon('blue', 'kunai', true);

    world.step({
      red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 },
      blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true },
    });
    for (let i = 0; i < 5; i += 1) {
      const snap = world.step({ red: IDLE_FIGHTER_INPUT, blue: IDLE_FIGHTER_INPUT });
      expect(snap.events.some((e) => e.type === 'weapon_hit')).toBe(false);
    }
    expect(world.getFighter('red')!.hp).toBe(100);
    expect(world.getFighter('blue')!.attackRefunded).toBe(false);
    expect(world.getFighter('blue')!.soul).toBe(0);
  });

  it('鋼鐵減傷 50% 結算：衝撞應扣 10 血仍觸發魂飛魄散並保留剩餘鋼鐵，武器／背刺應精準減半且陣亡時清除鋼鐵', () => {
    const config = loadDefaultGameConfig();
    const steelCfg = config.skills.steel;

    expect(applySteelDamageReduction(20, 100, steelCfg)).toEqual({
      finalDamage: 10,
      mitigated: true,
      mitigatedAmount: 10,
    });
    expect(applySteelDamageReduction(15, 100, steelCfg)).toEqual({
      finalDamage: 8,
      mitigated: true,
      mitigatedAmount: 7,
    });
    expect(applySteelDamageReduction(20, 0, steelCfg)).toEqual({
      finalDamage: 20,
      mitigated: false,
      mitigatedAmount: 0,
    });

    // 1. Dash collision against Steel-buffed target: 20 -> 10 dmg, Blue gains 10 Soul, Red still scatters & keeps Steel!
    const world = new SimulationWorld(config, { rngSeed: 1337 });
    world.spawnFighter({
      id: 'red',
      team: 'red',
      tile: { x: 8, y: 7 },
      facing: 'E',
      steelBuffTicks: 135,
    });
    world.spawnFighter({
      id: 'blue',
      team: 'blue',
      tile: { x: 10, y: 7 },
      facing: 'W',
      weaponId: 'kunai',
    });

    const dashSnap = world.step({
      red: IDLE_FIGHTER_INPUT,
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 7, y: 7 } },
    });
    let dashHitEv = dashSnap.events.find((e) => e.type === 'dash_hit');
    for (let i = 0; i < 4 && !dashHitEv; i += 1) {
      const s = world.step({ red: IDLE_FIGHTER_INPUT, blue: IDLE_FIGHTER_INPUT });
      dashHitEv = s.events.find((e) => e.type === 'dash_hit');
    }

    expect(dashHitEv).toBeDefined();
    const expectedSteelDashSoul = 10 * config.balance.fighter.soulGainPerDamage;
    if (dashHitEv && dashHitEv.type === 'dash_hit') {
      expect(dashHitEv.damageDealt).toBe(10);
      expect(dashHitEv.steelMitigated).toBe(true);
      expect(dashHitEv.soulGained).toBeCloseTo(expectedSteelDashSoul, 6);
      expect(dashHitEv.killed).toBe(false);
    }
    const scatteredRed = world.getFighter('red')!;
    expect(scatteredRed.hp).toBe(90);
    expect(scatteredRed.respawnTicks).toBe(config.balance.dashCollision.vanishRespawnTicks);
    expect(scatteredRed.respawnReason).toBe('scatter');
    expect(scatteredRed.steelBuffTicks).toBeGreaterThan(0);
    expect(world.getFighter('blue')!.soul).toBeCloseTo(expectedSteelDashSoul, 6);

    for (let i = 0; i < config.balance.dashCollision.vanishRespawnTicks; i += 1) {
      world.step({ red: IDLE_FIGHTER_INPUT, blue: IDLE_FIGHTER_INPUT });
    }
    const respawnedRed = world.getFighter('red')!;
    expect(respawnedRed.respawnTicks).toBe(0);
    expect(respawnedRed.hp).toBe(90);
    expect(respawnedRed.steelBuffTicks).toBeGreaterThan(0);

    // 2. Weapon melee hits & backstabs halved: Kunai 14->7, Kunai backstab 18->9, Katana backstab 28->14
    const world2 = new SimulationWorld(config);
    world2.spawnFighter({
      id: 'red',
      team: 'red',
      tile: { x: 8, y: 7 },
      facing: 'E',
      steelBuffTicks: 135,
    });
    world2.spawnFighter({
      id: 'blue',
      team: 'blue',
      tile: { x: 9, y: 7 },
      facing: 'W',
      weaponId: 'kunai',
    });

    // Kunai front hit: 14 -> 7
    world2.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    let hit1;
    for (let i = 0; i < 4 && !hit1; i += 1) {
      const s = world2.step({});
      hit1 = s.events.find((e) => e.type === 'weapon_hit');
    }
    expect(hit1?.type === 'weapon_hit' && hit1.damageDealt).toBe(7);
    expect(hit1?.type === 'weapon_hit' && hit1.steelMitigated).toBe(true);
    expect(hit1?.type === 'weapon_hit' && hit1.isBackstab).toBe(false);

    // Kunai backstab: 14*1.25 = 18 -> 9
    world2.resetFighterPosition('red', 8, 7, 'W', false);
    world2.resetFighterPosition('blue', 9, 7, 'W', false);
    world2.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    let hit1b;
    for (let i = 0; i < 4 && !hit1b; i += 1) {
      const s = world2.step({});
      hit1b = s.events.find((e) => e.type === 'weapon_hit');
    }
    expect(hit1b?.type === 'weapon_hit' && hit1b.isBackstab).toBe(true);
    expect(hit1b?.type === 'weapon_hit' && hit1b.steelMitigated).toBe(true);
    expect(hit1b?.type === 'weapon_hit' && hit1b.damageDealt).toBe(9);

    // Katana backstab: 22*1.25 = 28 -> 14
    world2.resetFighterPosition('red', 8, 7, 'E', false);
    world2.resetFighterPosition('blue', 7, 7, 'E', false);
    world2.setFighterWeapon('blue', 'katana', true);
    const hpBeforeBackstab = world2.getFighter('red')!.hp;
    world2.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    let hit2;
    for (let i = 0; i < 6 && !hit2; i += 1) {
      const s = world2.step({});
      hit2 = s.events.find((e) => e.type === 'weapon_hit');
    }
    expect(hit2?.type === 'weapon_hit' && hit2.isBackstab).toBe(true);
    expect(hit2?.type === 'weapon_hit' && hit2.steelMitigated).toBe(true);
    expect(hit2?.type === 'weapon_hit' && hit2.damageDealt).toBe(14);
    expect(world2.getFighter('red')!.hp).toBe(hpBeforeBackstab - 14);

    // 3. Lethal hit while Steel active: clears Steel buff & resets slots on kill respawn
    const world3 = new SimulationWorld(config);
    world3.spawnFighter({ id: 'red', team: 'red', tile: { x: 8, y: 7 }, facing: 'E', hp: 10 });
    world3.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W' });
    world3.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < config.skills.steel.startupTicks; i += 1) {
      world3.step({});
    }
    expect(world3.getFighter('red')!.steelBuffTicks).toBeGreaterThan(0);

    const lethalRes = world3.applyHit({ targetId: 'red', damage: 20, sourceId: 'blue' });
    expect(lethalRes.applied).toBe(true);
    expect(lethalRes.steelMitigated).toBe(true);
    expect(lethalRes.damageDealt).toBe(10);
    expect(lethalRes.killed).toBe(true);
    expect(world3.getFighter('red')!.steelBuffTicks).toBe(0);

    for (let i = 0; i < config.balance.match.respawnTicks; i += 1) {
      world3.step({});
    }
    const freshRed = world3.getFighter('red')!;
    expect(freshRed.respawnTicks).toBe(0);
    expect(freshRed.hp).toBe(100);
    expect(freshRed.steelBuffTicks).toBe(0);
    expect(freshRed.skillSlots[0]!.cooldownTicks).toBe(0);
  });

  it('InputMapper 技能觸發與施法鎖定拖曳：集氣中按 Q 應無懲罰轉變身並取消拖曳，變身動畫途中禁止起拖，變身完後可立即起拖衝刺', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config);
    world.spawnFighter({ id: 'p1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 50 });

    const mapper = new InputMapper({
      dragStartRadiusTiles: config.balance.fighter.dragStartRadiusTiles,
      dragDeadzoneTiles: config.balance.fighter.dragDeadzoneTiles,
      map: config.map,
    });

    // Hold inside deadzone until actively charging
    mapper.setPointerWorldPosition(6.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 6.5, 7.5, true)).toBe(true);
    for (let i = 0; i < config.balance.charge.startupTicks + 2; i += 1) {
      const f = world.getFighter('p1')!;
      world.step({ p1: mapper.sampleInput(f.x, f.y, f.facing, false) });
    }
    expect(world.getFighter('p1')!.chargePhase).toBe('charging');

    // Press Q while holding inside deadzone -> cleanly interrupts charge (no stagger) & cancels drag during skill animation
    expect(mapper.triggerSkillSlot(0, true)).toBe(true);
    expect(mapper.isDragArmed()).toBe(false);
    const castSample = mapper.sampleInput(6.5, 7.5, 'E', false);
    expect(castSample.skillSlotCommand).toBe(0);
    expect(castSample.holdInDeadzone).toBe(false);

    world.step({ p1: castSample });
    expect(world.getFighter('p1')!.skillCastPhase).toBe('startup');
    expect(world.getFighter('p1')!.chargePhase).toBe('none');
    expect(world.getFighter('p1')!.staggerTicks).toBe(0);

    // During Steel transformation (Ticks 1..10): starting left-drag is forbidden
    mapper.setPointerWorldPosition(6.6, 7.5);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, 6.5, 7.5, false)).toBe(false);
    expect(mapper.isDragArmed()).toBe(false);

    for (let i = 0; i < config.skills.steel.startupTicks; i += 1) {
      world.step({ p1: IDLE_FIGHTER_INPUT });
    }

    // After 10T Steel transformation completes -> left-drag unlocks cleanly
    const postCast = world.getFighter('p1')!;
    expect(postCast.skillCastPhase).toBe('none');
    expect(postCast.steelBuffTicks).toBe(134);
    expect(mapper.handlePointerDown(MOUSE_BUTTON_LEFT, postCast.x, postCast.y, true)).toBe(true);
    mapper.setPointerWorldPosition(9.4, 7.5);
    expect(mapper.handlePointerUp(MOUSE_BUTTON_LEFT, postCast.x, postCast.y, 'E')).toBe(true);

    const launchInp = mapper.sampleInput(postCast.x, postCast.y, postCast.facing, false);
    expect(launchInp.moveCommand).toEqual({ x: 9, y: 7 });
    world.step({ p1: launchInp });

    const launched = world.getFighter('p1')!;
    expect(launched.isMoving).toBe(true);
    expect(launched.moveTargetX).toBe(9.5);
  });

  it('1000 Tick 鋼鐵實戰重播確定性（含反序出生）：雙世界每個 Tick 的狀態雜湊應 100% 一致', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (reverseSpawn: boolean): string[] => {
      const world = new SimulationWorld(config, { rngSeed: 20261301 });
      if (reverseSpawn) {
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', weaponId: 'katana' });
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
      } else {
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai' });
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', weaponId: 'katana' });
      }

      const hashes: string[] = [];
      for (let tick = 0; tick < 1000; tick += 1) {
        const redInput: FighterInput = {
          moveCommand: tick % 47 === 10 ? { x: 10, y: 7 } : tick % 47 === 28 ? { x: 7, y: 7 } : null,
          holdInDeadzone: tick % 47 >= 35 && tick % 47 <= 45,
          facingOverride: 'E',
          attackCommand: tick % 29 === 5,
          skillSlotCommand: tick % 60 === 0 || tick % 60 === 12 ? 0 : null,
        };
        const blueInput: FighterInput = {
          moveCommand: tick % 53 === 11 ? { x: 7, y: 7 } : tick % 53 === 31 ? { x: 11, y: 7 } : null,
          holdInDeadzone: tick % 53 >= 38 && tick % 53 <= 50,
          facingOverride: 'W',
          attackCommand: tick % 37 === 12,
          skillSlotCommand: tick % 80 === 20 ? 0 : null,
        };
        world.step({ red: redInput, blue: blueInput });
        hashes.push(world.getStateHash());
      }
      return hashes;
    };

    const hashesA = runReplay(false);
    const hashesB = runReplay(true);
    expect(hashesA).toEqual(hashesB);
  });
});
