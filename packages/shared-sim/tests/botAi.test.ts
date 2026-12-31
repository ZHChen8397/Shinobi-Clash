import { describe, expect, it } from 'vitest';
import {
  BotManager,
  SimulationWorld,
  createBotBrain,
  decideBotInput,
  findCardinalPathBFS,
  findRetreatTile,
  hasClearCardinalLine,
  isTileWalkable,
  loadDefaultGameConfig,
  type BotWorldObservation,
  type FighterInput,
} from '../src/index.js';

function makeObs(world: SimulationWorld): BotWorldObservation {
  return {
    tick: world.getTick(),
    coinCostEnabled: world.isCoinCostEnabled(),
    fighters: world.getFighters(),
    projectiles: world.getProjectiles(),
    coinPickups: world.getCoinPickups(),
  };
}

describe('[S1.5-U2] shared-sim — 確定性效用狀態機 Bot AI 引擎與 4 方位繞牆尋路', () => {
  it('4 方位繞牆尋路（findCardinalPathBFS）與直線遮蔽檢查：應精準繞過 # 掩體且維持純 4 方位無斜向並提取首段直線衝刺格', () => {
    const config = loadDefaultGameConfig();
    const { map } = config;

    // On arena_01, row y=7 has solid cover '#' at x=5 and x=15 (rows y=6..8)
    const blockedLine = hasClearCardinalLine(map, { x: 2, y: 7 }, { x: 10, y: 7 });
    expect(blockedLine.aligned).toBe(true);
    expect(blockedLine.clear).toBe(false);

    const path = findCardinalPathBFS(map, { x: 2, y: 7 }, { x: 10, y: 7 });
    expect(path.reachable).toBe(true);
    expect(path.distance).toBeGreaterThan(8); // Must detour around cover at x=5
    expect(path.firstSegmentDir).not.toBeNull();
    expect(path.firstSegmentSteps).toBeGreaterThan(0);
    expect(path.firstSegmentEndTile).not.toBeNull();

    // Every step must be strictly 4-way adjacent (Manhattan step = 1) and walkable '.'
    let prev = { x: 2, y: 7 };
    for (const step of path.pathTiles) {
      expect(isTileWalkable(map, step.x, step.y)).toBe(true);
      const stepDist = Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y);
      expect(stepDist).toBe(1);
      prev = step;
    }
    expect(prev).toEqual({ x: 10, y: 7 });

    // Unreachable solid wall tile returns reachable=false
    const wallPath = findCardinalPathBFS(map, { x: 2, y: 7 }, { x: 5, y: 7 });
    expect(wallPath.reachable).toBe(false);
    expect(wallPath.pathTiles).toHaveLength(0);
  });

  it('三檔難度設定（easy / normal / hard）與初忍隔離規則：初忍不應主動發動忍走，中／上忍具備遞增決策與反應階梯', () => {
    const config = loadDefaultGameConfig();
    const { easy, normal, hard } = config.botAi.difficulties;

    expect(easy.decisionIntervalTicks).toBeGreaterThan(normal.decisionIntervalTicks);
    expect(normal.decisionIntervalTicks).toBeGreaterThan(hard.decisionIntervalTicks);
    expect(easy.reactionDelayTicks).toBeGreaterThan(normal.reactionDelayTicks);
    expect(normal.reactionDelayTicks).toBeGreaterThan(hard.reactionDelayTicks);
    expect(easy.deflectAccuracy).toBeLessThan(normal.deflectAccuracy);
    expect(normal.deflectAccuracy).toBeLessThan(hard.deflectAccuracy);
    expect(easy.stepCancelChance).toBe(0);
    expect(easy.allowSteelBuff).toBe(false);
    expect(easy.allowSacredWater).toBe(false);
    expect(easy.allowReflexSteelBlock).toBe(false);
    expect(easy.allowReflexEvade).toBe(false);
    expect(easy.combatCooldownTicks).toBeGreaterThan(normal.combatCooldownTicks);
    expect(normal.combatCooldownTicks).toBeGreaterThan(hard.combatCooldownTicks);
    expect(normal.stepCancelChance).toBeGreaterThan(0);
    expect(hard.stepCancelChance).toBeGreaterThan(normal.stepCancelChance);

    // Run 300 ticks of 1v1 easy bot vs idle red; easy bot must NEVER trigger step-cancel, Steel, or Sacred Water
    const world = new SimulationWorld(config, { rngSeed: 0x11223344 });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', hp: 100, sp: 100 });
    world.spawnFighter({ id: 'blue_easy', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', hp: 100, sp: 100 });
    const bots = new BotManager(config, 0x11223344);
    bots.registerBot('blue_easy', 'easy');

    let easyStepCancelCount = 0;
    let easySteelCastCount = 0;
    let easySacredWaterCount = 0;
    for (let t = 0; t < 300; t += 1) {
      const inputs = bots.decideAll(makeObs(world));
      const snap = world.step(inputs);
      for (const ev of snap.events) {
        if (ev.type === 'step_cancel_queued' && ev.fighterId === 'blue_easy') {
          easyStepCancelCount += 1;
        }
        if (ev.type === 'skill_cast_start' && ev.fighterId === 'blue_easy' && ev.skillId === 'steel') {
          easySteelCastCount += 1;
        }
        if (ev.type === 'item_use_start' && ev.fighterId === 'blue_easy' && ev.itemId === 'sacredWater') {
          easySacredWaterCount += 1;
        }
      }
    }
    expect(easyStepCancelCount).toBe(0);
    expect(easySteelCastCount).toBe(0);
    expect(easySacredWaterCount).toBe(0);
  });

  it('低技原地集氣與高危斷氣保護：安全低技應透過標準 holdInDeadzone 集氣回復 SP，遭敵方貼近直線威脅時應停止集氣', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 0x22334455 });
    // Place blue safely behind cover at (18, 7) with low SP (10), red far away at (2, 7)
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E', sp: 100 });
    world.spawnFighter({ id: 'blue_bot', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W', sp: 10, coins: 60 });
    // Remove sacredWater so bot chooses pure deadzone charging
    const bState = world.getFighter('blue_bot')!;
    const brain = createBotBrain('blue_bot', 'normal', 0x22334455, config);
    // Override sacredWater check by draining all items via world? Instead use custom itemLoadout without sacredWater!
    const world2 = new SimulationWorld(config, { rngSeed: 0x22334455 });
    world2.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E', sp: 100 });
    world2.spawnFighter({
      id: 'blue_bot',
      team: 'blue',
      tile: { x: 18, y: 7 },
      facing: 'W',
      sp: 10,
      coins: 60,
      itemLoadout: [
        { itemId: 'dango', count: 5 },
        { itemId: 'onigiri', count: 4 },
      ],
    });
    expect(bState.sp).toBe(10);

    let sawChargingInput = false;
    for (let t = 0; t < 50; t += 1) {
      const input = decideBotInput(brain, makeObs(world2), config);
      if (input.holdInDeadzone) sawChargingInput = true;
      world2.step({ blue_bot: input });
    }
    expect(sawChargingInput).toBe(true);
    expect(world2.getFighter('blue_bot')!.sp).toBeGreaterThan(30);

    // Now move red onto an open cardinal line 3 tiles away while blue is still low SP -> bot must NOT blindly sit charging
    world2.resetFighterPosition('red_1', 15, 3, 'E', false);
    world2.resetFighterPosition('blue_bot', 18, 3, 'W', false);
    const blueThreatened = world2.getFighter('blue_bot')!;
    expect(blueThreatened.sp).toBeGreaterThan(20);
    const brain2 = createBotBrain('blue_bot', 'hard', 0x22334455, config);
    const threatWorld = new SimulationWorld(config, { rngSeed: 0x22334455 });
    threatWorld.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 9, y: 7 }, facing: 'E', sp: 100 });
    threatWorld.spawnFighter({
      id: 'blue_bot',
      team: 'blue',
      tile: { x: 12, y: 7 },
      facing: 'W',
      sp: 20,
      coins: 60,
      itemLoadout: [{ itemId: 'dango', count: 2 }],
    });
    const threatenedInput = decideBotInput(brain2, makeObs(threatWorld), config);
    expect(threatenedInput.holdInDeadzone).toBe(false);
  });

  it('殘血道具補血（丸子／飯糰）零作弊驗證：殘血時應透過標準 itemSlotCommand 吃飯糰回血並正確消耗庫存', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 0x33445566 });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E', hp: 100, sp: 100 });
    world.spawnFighter({ id: 'blue_bot', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W', hp: 35, sp: 100 });

    const bots = new BotManager(config, 0x33445566);
    bots.registerBot('blue_bot', 'normal');

    let healedEventSeen = false;
    let emittedItemCmd = false;
    for (let t = 0; t < 20; t += 1) {
      const inputs = bots.decideAll(makeObs(world));
      if (inputs.blue_bot?.itemSlotCommand !== null && inputs.blue_bot?.itemSlotCommand !== undefined) {
        emittedItemCmd = true;
      }
      const snap = world.step(inputs);
      for (const ev of snap.events) {
        if (ev.type === 'item_use_complete' && ev.fighterId === 'blue_bot' && ev.hpHealed > 0) {
          healedEventSeen = true;
        }
      }
    }

    const blueAfter = world.getFighter('blue_bot')!;
    expect(emittedItemCmd).toBe(true);
    expect(healedEventSeen).toBe(true);
    expect(blueAfter.hp).toBeGreaterThan(80); // 35 + 60 = 95 HP via onigiri
    const onigiriSlot = blueAfter.itemSlots.find((s) => s.itemId === 'onigiri')!;
    expect(onigiriSlot.count).toBe(3); // Consumed 1 onigiri cleanly via SimulationWorld
  });

  it('地圖搶幣經濟決策（零偷幣作弊）：金幣耗盡時應繞牆前往金幣袋拾取入帳，免費尬鏢模式則不無謂搶幣', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 0x44556677 });
    // Put red far away at (2, 2); put blue at (13, 7) with 0 coins near center_main (10, 7) (+30 coins)
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 2 }, facing: 'E', hp: 100, sp: 100 });
    world.spawnFighter({ id: 'blue_bot', team: 'blue', tile: { x: 13, y: 7 }, facing: 'W', hp: 100, sp: 100, coins: 0 });

    const bots = new BotManager(config, 0x44556677);
    bots.registerBot('blue_bot', 'normal');

    let collectedCoins = false;
    for (let t = 0; t < 40; t += 1) {
      const inputs = bots.decideAll(makeObs(world));
      const snap = world.step(inputs);
      for (const ev of snap.events) {
        if (ev.type === 'coin_pickup_collected' && ev.fighterId === 'blue_bot') {
          collectedCoins = true;
        }
      }
    }
    expect(collectedCoins).toBe(true);
    expect(world.getFighter('blue_bot')!.coins).toBeGreaterThanOrEqual(30);

    // When coinCostEnabled === false (free 尬鏢 mode), SEEK_COIN must not be chosen
    const freeWorld = new SimulationWorld(config, { rngSeed: 0x44556677 });
    freeWorld.setCoinCostEnabled(false);
    freeWorld.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 2 }, facing: 'E', hp: 100, sp: 100 });
    freeWorld.spawnFighter({ id: 'blue_bot', team: 'blue', tile: { x: 13, y: 7 }, facing: 'W', hp: 100, sp: 100, coins: 0 });
    const freeBrain = createBotBrain('blue_bot', 'normal', 0x44556677, config);
    decideBotInput(freeBrain, makeObs(freeWorld), config);
    expect(freeBrain.lastTelemetry.state).not.toBe('SEEK_COIN');
  });

  it('武器揮砍、正面攔截與來襲錢鏢彈反：上忍應透過標準 attackCommand 彈反遠距來鏢並正面攔截敵方直線衝刺', () => {
    const config = loadDefaultGameConfig();

    // Case A: Deflect incoming Coin Shuriken fired from 8 tiles away
    const deflectWorld = new SimulationWorld(config, { rngSeed: 0x55667788 });
    deflectWorld.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    deflectWorld.spawnFighter({
      id: 'blue_hard',
      team: 'blue',
      tile: { x: 13, y: 7 },
      facing: 'W',
      weaponId: 'kunai',
      sp: 100,
    });
    const hardConfig = structuredClone(config);
    hardConfig.botAi.difficulties.hard.deflectAccuracy = 1.0;
    hardConfig.botAi.difficulties.hard.reactionDelayTicks = 0;

    const botsA = new BotManager(hardConfig, 0x55667788);
    botsA.registerBot('blue_hard', 'hard');

    let deflected = false;
    for (let t = 0; t < 25; t += 1) {
      // Red draws shuriken at t=0 and throws East immediately at t=5
      const redInput: FighterInput =
        t === 0
          ? { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', skillSlotCommand: 1 }
          : t === 5
            ? { moveCommand: null, holdInDeadzone: false, facingOverride: 'E', shurikenThrowDir: 'E' }
            : { moveCommand: null, holdInDeadzone: false, facingOverride: 'E' };
      // Only activate Bot reflex once projectile is flying so we isolate projectile deflect cleanly
      const blueInput: FighterInput =
        deflectWorld.getProjectiles().length > 0
          ? botsA.decideForFighter('blue_hard', makeObs(deflectWorld))
          : { moveCommand: null, holdInDeadzone: false, facingOverride: 'W' };
      const snap = deflectWorld.step({ red_1: redInput, blue_hard: blueInput });
      if (snap.events.some((e) => e.type === 'projectile_deflect' && e.newOwnerId === 'blue_hard')) {
        deflected = true;
      }
    }
    expect(deflected).toBe(true);

    // Case B: Head-on intercept enemy straight-line dash when blade startup fits before impact
    const interceptWorld = new SimulationWorld(config, { rngSeed: 0x66778899 });
    interceptWorld.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100 });
    interceptWorld.spawnFighter({
      id: 'blue_hard',
      team: 'blue',
      tile: { x: 13, y: 7 },
      facing: 'W',
      weaponId: 'kunai',
      sp: 100,
    });
    const hardInterceptCfg = structuredClone(config);
    hardInterceptCfg.botAi.difficulties.hard.interceptAccuracy = 1.0;
    hardInterceptCfg.botAi.difficulties.hard.reactionDelayTicks = 0;
    const botsB = new BotManager(hardInterceptCfg, 0x66778899);
    botsB.registerBot('blue_hard', 'hard');

    let intercepted = false;
    for (let t = 0; t < 12; t += 1) {
      const redInput: FighterInput =
        t === 0
          ? { moveCommand: { x: 12, y: 7 }, holdInDeadzone: false, facingOverride: 'E' }
          : { moveCommand: null, holdInDeadzone: false, facingOverride: 'E' };
      const blueInput: FighterInput =
        t === 0
          ? { moveCommand: null, holdInDeadzone: false, facingOverride: 'W' }
          : botsB.decideForFighter('blue_hard', makeObs(interceptWorld));
      const snap = interceptWorld.step({ red_1: redInput, blue_hard: blueInput });
      if (snap.events.some((e) => e.type === 'weapon_hit' && e.attackerId === 'blue_hard' && e.interceptedDash)) {
        intercepted = true;
      }
    }
    expect(intercepted).toBe(true);
  });

  it('基礎雙動作忍走與零失手自爆：上忍應純透過標準 FighterInput 完成忍走預約與免疫滑行，且全程絕不觸發錢鏢自爆', () => {
    const config = loadDefaultGameConfig();
    const scConfig = structuredClone(config);
    scConfig.botAi.difficulties.hard.stepCancelChance = 1.0;
    scConfig.botAi.difficulties.hard.utilityWeights.stepCancel = 2.0;

    const world = new SimulationWorld(scConfig, { rngSeed: 0x778899aa });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, hp: 100 });
    world.spawnFighter({ id: 'blue_hard', team: 'blue', tile: { x: 11, y: 8 }, facing: 'W', sp: 100, hp: 100, coins: 60 });

    const bots = new BotManager(scConfig, 0x778899aa);
    bots.registerBot('blue_hard', 'hard');

    let sawStepCancelQueued = false;
    let sawStepCancelTransit = false;
    let sawMisfire = false;

    for (let t = 0; t < 120; t += 1) {
      const inputs = bots.decideAll(makeObs(world));
      const snap = world.step(inputs);
      for (const ev of snap.events) {
        if (ev.type === 'step_cancel_queued' && ev.fighterId === 'blue_hard') {
          sawStepCancelQueued = true;
        }
        if (ev.type === 'step_cancel_start' && ev.fighterId === 'blue_hard') {
          sawStepCancelTransit = true;
        }
        if (ev.type === 'shuriken_misfire' && ev.fighterId === 'blue_hard') {
          sawMisfire = true;
        }
      }
    }

    expect(sawStepCancelQueued).toBe(true);
    expect(sawStepCancelTransit).toBe(true);
    expect(sawMisfire).toBe(false);
  });

  it('3v3 六名 Bot 實戰 1000 Tick 確定性雙世界重播：同種子重播後雙方狀態雜湊、比分、金幣與所有 Bot 遙測應逐位元完全一致', () => {
    const config = loadDefaultGameConfig();
    const seed = 0x51a0b303;

    const runSixBotSimulation = () => {
      const world = new SimulationWorld(config, { rngSeed: seed });
      const bots = new BotManager(config, seed);
      const redDiffs = ['easy', 'normal', 'hard'] as const;
      const blueDiffs = ['hard', 'normal', 'easy'] as const;

      for (let i = 0; i < 3; i += 1) {
        const rId = `red_${i + 1}`;
        const bId = `blue_${i + 1}`;
        world.spawnFighter({
          id: rId,
          team: 'red',
          tile: config.map.spawns.red[i]!,
          facing: 'E',
          weaponId: i % 2 === 0 ? 'kunai' : 'katana',
        });
        world.spawnFighter({
          id: bId,
          team: 'blue',
          tile: config.map.spawns.blue[i]!,
          facing: 'W',
          weaponId: i % 2 === 0 ? 'katana' : 'kunai',
        });
        bots.registerBot(rId, redDiffs[i]!);
        bots.registerBot(bId, blueDiffs[i]!);
      }

      let totalCombatEvents = 0;
      let totalMisfires = 0;
      const checkpointHashes: string[] = [];

      for (let t = 0; t < 1000; t += 1) {
        const inputs = bots.decideAll(makeObs(world));
        const snap = world.step(inputs);
        for (const ev of snap.events) {
          if (
            ev.type === 'dash_hit' ||
            ev.type === 'weapon_hit' ||
            ev.type === 'projectile_hit' ||
            ev.type === 'projectile_deflect' ||
            ev.type === 'coin_pickup_collected'
          ) {
            totalCombatEvents += 1;
          }
          if (ev.type === 'shuriken_misfire') {
            totalMisfires += 1;
          }
        }
        if ((t + 1) % 250 === 0) {
          checkpointHashes.push(world.getStateHash());
        }
      }

      return {
        finalHash: world.getStateHash(),
        checkpointHashes,
        teamKills: world.getTeamKills(),
        totalCombatEvents,
        totalMisfires,
        telemetry: bots.getAllTelemetry(),
      };
    };

    const runA = runSixBotSimulation();
    const runB = runSixBotSimulation();

    expect(runA.totalCombatEvents).toBeGreaterThan(20);
    expect(runA.totalMisfires).toBe(0);
    expect(runA.checkpointHashes).toEqual(runB.checkpointHashes);
    expect(runA.finalHash).toBe(runB.finalHash);
    expect(runA.teamKills).toEqual(runB.teamKills);
    expect(runA.telemetry).toEqual(runB.telemetry);
  });

  it('常態金幣順路搶幣與擊殺掉幣拾取（fix S1.5-U2）：非破產狀態面對近距離中路大袋／掉幣與 3v3 實戰時應主動撿取金幣', () => {
    const config = loadDefaultGameConfig();

    // Case 1: Normal Bot with 40 coins (NOT broke) standing 3 tiles from center_main (+30) while enemy is across map
    const world = new SimulationWorld(config, { rngSeed: 0x20260001 });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E', coins: 60 });
    world.spawnFighter({ id: 'blue_bot', team: 'blue', tile: { x: 13, y: 7 }, facing: 'W', coins: 40, sp: 100 });

    const bots = new BotManager(config, 0x20260001);
    bots.registerBot('blue_bot', 'normal');

    let pickedCenter = false;
    for (let t = 0; t < 80; t += 1) {
      const inputs = bots.decideAll(makeObs(world));
      const snap = world.step(inputs);
      if (snap.events.some((e) => e.type === 'coin_pickup_collected' && e.fighterId === 'blue_bot')) {
        pickedCenter = true;
        break;
      }
    }
    expect(pickedCenter).toBe(true);
    expect(world.getFighter('blue_bot')!.coinsCollected).toBeGreaterThanOrEqual(30);

    // Case 2: 6-Bot 3v3 real match over 900 ticks -> Bots must actively collect multiple map/drop coin bags
    const world3v3 = new SimulationWorld(config, { rngSeed: 0x20260002, matchMode: 'tdm_3v3' });
    const bots3v3 = new BotManager(config, 0x20260002);
    for (let i = 0; i < 3; i += 1) {
      world3v3.spawnFighter({ id: `red_${i + 1}`, team: 'red', tile: config.map.spawns.red[i]!, facing: 'E' });
      world3v3.spawnFighter({ id: `blue_${i + 1}`, team: 'blue', tile: config.map.spawns.blue[i]!, facing: 'W' });
      bots3v3.registerBot(`red_${i + 1}`, 'normal');
      bots3v3.registerBot(`blue_${i + 1}`, 'normal');
    }
    let totalBotCoinPickups = 0;
    for (let t = 0; t < 900; t += 1) {
      if (world3v3.getMatchState().phase === 'ended') break;
      const snap = world3v3.step(bots3v3.decideAll(makeObs(world3v3)));
      for (const ev of snap.events) {
        if (ev.type === 'coin_pickup_collected') {
          totalBotCoinPickups += 1;
        }
      }
    }
    expect(totalBotCoinPickups).toBeGreaterThanOrEqual(3);
  });

  it('角落防卡死與防來回震盪（fix S1.5-U2）：findRetreatTile 不應誘使退入地圖死角，且 Bot 進入角落後應迅速脫困不來回空轉', () => {
    const config = loadDefaultGameConfig();

    // 1. Already safe out of enemy sightlines at (3, 1) -> findRetreatTile must return null (no corner pacing)
    const safeRetreat = findRetreatTile(config.map, { x: 3, y: 1 }, [{ x: 10, y: 7 }], 4, 4);
    expect(safeRetreat).toBeNull();

    // 2. Retreating near top-left border must NOT prefer dead-end corner (1, 1) when open safer lane exists
    const nearCorner = findRetreatTile(config.map, { x: 2, y: 2 }, [{ x: 5, y: 2 }], 3, 3);
    if (nearCorner !== null) {
      expect(nearCorner.tile).not.toEqual({ x: 1, y: 1 });
    }

    // 3. Corner-trapped critical-HP Bot with zero healing items must break out of the (1..2, 1..2) corner pocket
    const world = new SimulationWorld(config, { rngSeed: 0x20260003 });
    world.spawnFighter({
      id: 'red_corner',
      team: 'red',
      tile: { x: 1, y: 1 },
      facing: 'E',
      hp: 15,
      sp: 100,
      itemLoadout: [
        { itemId: 'dango', count: 0 },
        { itemId: 'onigiri', count: 0 },
        { itemId: 'sacredWater', count: 0 },
      ],
    });
    world.spawnFighter({ id: 'blue_guard', team: 'blue', tile: { x: 6, y: 3 }, facing: 'W', hp: 100, sp: 100 });

    const bots = new BotManager(config, 0x20260003);
    bots.registerBot('red_corner', 'normal');

    let escapedCorner = false;
    let maxConsecutiveReversals = 0;
    let consecutiveReversals = 0;
    const visited: Array<{ x: number; y: number }> = [{ x: 1, y: 1 }];

    for (let t = 0; t < 240; t += 1) {
      const inputs = bots.decideAll(makeObs(world));
      world.step(inputs);
      const f = world.getFighter('red_corner')!;
      if (f.respawnTicks > 0 || f.isMoving) continue;
      const tile = { x: Math.floor(f.x), y: Math.floor(f.y) };
      if (tile.x >= 4 || tile.y >= 4) {
        escapedCorner = true;
      }
      const last = visited[visited.length - 1]!;
      if (tile.x !== last.x || tile.y !== last.y) {
        const prev = visited.length >= 2 ? visited[visited.length - 2] : undefined;
        if (prev && prev.x === tile.x && prev.y === tile.y) {
          consecutiveReversals += 1;
          maxConsecutiveReversals = Math.max(maxConsecutiveReversals, consecutiveReversals);
        } else {
          consecutiveReversals = 0;
        }
        visited.push(tile);
      }
    }

    expect(escapedCorner).toBe(true);
    expect(maxConsecutiveReversals).toBeLessThanOrEqual(2);
  });
});
