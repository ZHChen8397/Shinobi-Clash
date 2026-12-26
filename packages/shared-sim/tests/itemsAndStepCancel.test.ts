import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  computeItemBagTotal,
  computeItemLoadoutPoints,
  computeMoveSpBudget,
  isFighterInvulnerable,
  loadDefaultGameConfig,
  validateItemLoadout,
  type FighterInput,
} from '../src/index.js';

describe('[S1.5-U1] shared-sim — 經典道具配裝框架、升級版神水、道具忍走與 Stage 5 道具 L 衝', () => {
  it('自由配裝框架驗證（5 槽／12 顆／19 點預算）與局內補道具上限：應準確攔截超點／超量並於滿包時不自動轉幣', () => {
    const config = loadDefaultGameConfig();
    const { items } = config;

    expect(items.maxSlots).toBe(5);
    expect(items.maxBagCount).toBe(12);
    expect(items.maxLoadoutPoints).toBe(19);
    expect(items.sharedCooldownTicks).toBe(15);

    const defCheck = validateItemLoadout(items.defaultLoadout, items);
    expect(defCheck.ok).toBe(true);
    expect(defCheck.totalCount).toBe(12);
    expect(defCheck.totalPoints).toBe(19);
    expect(computeItemLoadoutPoints(items.defaultLoadout, items)).toBe(19);

    // Custom valid loadout: 12 dango (12 pts <= 19)
    const allDango = validateItemLoadout([{ itemId: 'dango', count: 12 }], items);
    expect(allDango.ok).toBe(true);
    expect(allDango.totalPoints).toBe(12);

    // Invalid: 10 onigiri = 20 pts > 19 pts budget (prevents degenerate free-loadout onigiri stacking)
    const overPoints = validateItemLoadout([{ itemId: 'onigiri', count: 10 }], items);
    expect(overPoints.ok).toBe(false);

    // Invalid: 13 dango > 12 maxBagCount
    const overBag = validateItemLoadout([{ itemId: 'dango', count: 13 }], items);
    expect(overBag.ok).toBe(false);

    // Invalid: duplicate itemId across two slots
    const dupSlot = validateItemLoadout(
      [
        { itemId: 'dango', count: 3 },
        { itemId: 'dango', count: 2 },
      ],
      items,
    );
    expect(dupSlot.ok).toBe(false);

    // Spawn with custom partial loadout (6 items) -> addItemToFighter fills up to 12 and stops without minting coins
    const world = new SimulationWorld(config);
    world.spawnFighter({
      id: 'red',
      team: 'red',
      tile: { x: 4, y: 7 },
      itemLoadout: [
        { itemId: 'dango', count: 4 },
        { itemId: 'sacredWater', count: 2 },
      ],
    });
    const coinsBefore = world.getFighter('red')!.coins;
    const addOk = world.addItemToFighter('red', 'onigiri', 8); // Only 6 room left (6 -> 12)
    expect(addOk.reason).toBe('ok');
    expect(addOk.added).toBe(6);
    expect(addOk.newTotalBagCount).toBe(12);
    expect(computeItemBagTotal(world.getFighter('red')!.itemSlots)).toBe(12);

    const addFull = world.addItemToFighter('red', 'dango', 1);
    expect(addFull.reason).toBe('bag_full');
    expect(addFull.added).toBe(0);
    expect(world.getFighter('red')!.coins).toBe(coinsBefore); // Never converts overflow to coins
  });

  it('丸子／飯糰／神水 6T 短無敵擋鏢銷毀、15T 共用冷卻、升級版神水（7 SP/格·保底 3 格）與陣亡不補道具：應嚴格符合規則', () => {
    const config = loadDefaultGameConfig();
    const dango = config.items.catalog.dango;
    const onigiri = config.items.catalog.onigiri;
    const water = config.items.catalog.sacredWater;
    const world = new SimulationWorld(config);

    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', hp: 30, sp: 50 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 8, y: 7 }, facing: 'W', hp: 100, sp: 100 });

    // Tick 0: Red eats dango (slot 0, count 5 -> 4), Blue starts Coin Shuriken draw (5T)
    const startSnap = world.step({
      red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 0 },
      blue: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 },
    });
    expect(
      startSnap.events.some(
        (e) => e.type === 'item_use_start' && e.itemId === 'dango' && e.remainingCount === 4,
      ),
    ).toBe(true);
    expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(true);

    // During ticks 1..4 Red stays invulnerable; Blue throws on tick 5 while Red is on tick 6 invuln -> blocked & destroyed!
    for (let i = 0; i < 4; i += 1) {
      world.step({});
      expect(isFighterInvulnerable(world.getFighter('red')!)).toBe(true);
    }
    // Tick 5: Red is at itemCastTick=6 (last invuln tick), Blue releases Coin Shuriken West -> reaches Red & destroyed by 6T invuln!
    let shurikenBlocked = false;
    const tick5Snap = world.step({
      blue: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'W' },
    });
    if (tick5Snap.events.some((e) => e.type === 'projectile_destroy' && e.reason === 'blocked_invuln')) {
      shurikenBlocked = true;
    }
    // Tick 6: dango completes -> +20 HP (30 -> 50) & 15T shared cooldown starts
    const tick6Snap = world.step({});
    if (tick6Snap.events.some((e) => e.type === 'projectile_destroy' && e.reason === 'blocked_invuln')) {
      shurikenBlocked = true;
    }
    expect(shurikenBlocked).toBe(true);
    expect(
      tick6Snap.events.some(
        (e) =>
          e.type === 'item_use_complete' &&
          e.itemId === 'dango' &&
          e.hpHealed === dango.healAmount &&
          e.sharedCooldownTicks === config.items.sharedCooldownTicks,
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.hp).toBe(30 + dango.healAmount);
    expect(world.getFighter('red')!.itemSharedCooldownTicks).toBe(config.items.sharedCooldownTicks - 1);

    // Trying to eat onigiri (slot 1) during 15T shared cooldown is DENIED
    const cdDeniedSnap = world.step({
      red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 1 },
    });
    expect(
      cdDeniedSnap.events.some(
        (e) => e.type === 'item_use_denied' && e.itemId === 'onigiri' && e.reason === 'on_cooldown',
      ),
    ).toBe(true);

    // Wait out remaining shared CD
    for (let i = 0; i < config.items.sharedCooldownTicks; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.itemSharedCooldownTicks).toBe(0);

    // Drink Sacred Water (slot 2, count 3 -> 2): 6T startup -> grants 180T infiniteSpTicks
    world.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 2 } });
    for (let i = 0; i < water.startupTicks; i += 1) {
      world.step({});
    }
    const afterWater = world.getFighter('red')!;
    expect(afterWater.infiniteSpTicks).toBe(water.durationTicks - 1);
    expect(afterWater.itemSlots[2]!.count).toBe(2);

    // Upgraded Sacred Water reach: at 50 SP with 7 SP/tile -> maxTiles = floor(50/7) = 7 tiles at 0 SP cost!
    const budget50 = computeMoveSpBudget(afterWater.sp, afterWater.infiniteSpTicks, config.balance.fighter);
    expect(budget50.spCostPerTile).toBe(0);
    expect(budget50.maxTiles).toBe(Math.floor(50 / config.balance.fighter.moveSpCostPerTile));

    // Wait out shared CD and use Onigiri (slot 1, +60 HP, clamped to 100)
    for (let i = 0; i < config.items.sharedCooldownTicks; i += 1) {
      world.step({});
    }
    world.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 1 } });
    for (let i = 0; i < onigiri.startupTicks; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.hp).toBe(100);
    expect(world.getFighter('red')!.itemSlots[1]!.count).toBe(3);

    // Kill Red -> death respawn MUST NOT refill finite 12-item match inventory!
    world.applyHit({ targetId: 'red', sourceId: 'blue', damage: 200, ignoreInvulnerability: true });
    for (let i = 0; i < config.balance.match.respawnTicks; i += 1) {
      world.step({});
    }
    const revived = world.getFighter('red')!;
    expect(revived.hp).toBe(100);
    expect(revived.itemSlots[0]!.count).toBe(4);
    expect(revived.itemSlots[1]!.count).toBe(3);
    expect(revived.itemSlots[2]!.count).toBe(2);
    expect(computeItemBagTotal(revived.itemSlots)).toBe(9);
  });

  it('忍術＋道具＋走（鋼鐵+神水+走）、揮刀＋道具＋走（太刀+飯糰+走）與道具＋錢鏢＋走（100% 丟後彈回原位）：應全類別打通', () => {
    const config = loadDefaultGameConfig();

    // 1. 鋼鐵 + 神水 + 走 -> Stage 5 神水立刻生效，落地無敵 L 衝 0 SP 移動！
    const w1 = new SimulationWorld(config);
    w1.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 6 }, facing: 'E', sp: 60 });
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Steel #1 (-25 SP -> 35 SP)
    const q1 = w1.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 2 } }); // Queue Sacred Water (slot 2: 3 -> 2)
    expect(
      q1.events.some(
        (e) =>
          e.type === 'step_cancel_queued' &&
          e.comboKind === 'skill_item' &&
          e.action.kind === 'item' &&
          e.action.itemId === 'sacredWater',
      ),
    ).toBe(true);
    for (let i = 0; i < 8; i += 1) {
      w1.step({});
    }
    // Slide 3 tiles East (-21 SP -> 14 SP left)
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 6 } } });
    for (let i = 0; i < 7; i += 1) {
      w1.step({});
    }
    // Stage 5 enters Sacred Water 6T free-move invuln -> Sacred Water activates IMMEDIATELY on entry,
    // so 14 SP fighter can L-dash 3 tiles South (guaranteed min 3 tiles) for 0 SP!
    w1.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 9 } } });
    expect(w1.getFighter('red')!.infiniteSpTicks).toBeGreaterThan(170);
    expect(w1.getFighter('red')!.stepCancelPostActionKind).toBe('item');
    expect(w1.getFighter('red')!.stepCancelPostMovesLeft).toBe(1);
    for (let i = 0; i < config.balance.fighter.dashDurationTicks; i += 1) {
      w1.step({});
    }
    expect(w1.getFighter('red')!.y).toBe(9.5);
    expect(w1.getFighter('red')!.sp).toBeCloseTo(14, 6); // 0 SP spent on Stage 5 Sacred Water L-dash!

    // 2. 揮刀 + 飯糰 + 走 -> 落地進入 Stage 5 立即回復 +60 HP
    const w2 = new SimulationWorld(config);
    w2.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'katana', hp: 30, sp: 100 });
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } });
    const q2 = w2.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 1 } }); // Onigiri
    expect(q2.events.some((e) => e.type === 'step_cancel_queued' && e.comboKind === 'weapon_item')).toBe(true);
    for (let i = 0; i < 6; i += 1) {
      w2.step({});
    }
    w2.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 7 } } });
    for (let i = 0; i < 8; i += 1) {
      w2.step({});
    }
    expect(w2.getFighter('red')!.hp).toBe(90); // 30 + 60 HP
    expect(w2.getFighter('red')!.stepCancelPostActionKind).toBe('item');

    // 3. 丸子 + 錢鏢 + 走 -> 忍走途中禁撿中路金幣，落點持鏢，丟出當刻 100% 確定性彈回原位 (6, 7)！
    const w3 = new SimulationWorld(config);
    w3.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', hp: 70, sp: 100, coins: 60 });
    w3.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 0 } }); // Dango
    const q3 = w3.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Queue Coin Shuriken (-10 coins -> 50)
    expect(q3.events.some((e) => e.type === 'step_cancel_queued' && e.comboKind === 'item_skill')).toBe(true);
    expect(w3.getFighter('red')!.coins).toBe(50);
    for (let i = 0; i < 6; i += 1) {
      w3.step({});
    }
    // Slide East across center_main (10, 7) to (11, 7) -> MUST NOT collect center_main during return-to-origin shuriken transit!
    w3.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 7 } } });
    for (let i = 0; i < 8; i += 1) {
      w3.step({});
    }
    // Now in Coin Shuriken 5T startup -> advance 5T to holding at (11, 7)
    for (let i = 0; i < config.skills.coinShuriken.startupTicks; i += 1) {
      w3.step({});
    }
    const holding = w3.getFighter('red')!;
    expect(holding.hp).toBe(90); // Dango healed +20
    expect(holding.coins).toBe(50); // Did NOT grab center_main during transit!
    expect(holding.x).toBe(11.5);
    expect(holding.skillCastPhase).toBe('holding');
    expect(holding.stepCancelReturnToOrigin).toBe(true);

    // Throw East -> 100% deterministic snapback to origin (6, 7)!
    const throwSnap = w3.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'E' } });
    expect(
      throwSnap.events.some(
        (e) => e.type === 'step_cancel_snapback' && e.originTile.x === 6 && e.originTile.y === 7,
      ),
    ).toBe(true);
    for (let i = 0; i < config.balance.stepCancel.shurikenReturnDurationTicks; i += 1) {
      w3.step({});
    }
    expect(w3.getFighter('red')!.x).toBe(6.5);
    expect(w3.getFighter('red')!.y).toBe(7.5);
  });

  it('雙道具忍走（丸子+飯糰+走）、Stage 5 最多 2 折無敵 L 衝與反無限護欄（Stage 5 道具禁止再接力道具，但允許未 L 衝前付費接力鋼鐵）', () => {
    const config = loadDefaultGameConfig();

    // A. Dual-item step-cancel + 2 invincible L-dashes (hits Blue through Katana!) + 15T shared CD after Stage 5
    const wA = new SimulationWorld(config);
    wA.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 6 }, facing: 'E', hp: 20, sp: 100 });
    wA.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 9, y: 8 }, facing: 'N', weaponId: 'katana', sp: 100 });

    wA.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 0 } }); // Dango (5 -> 4)
    const qA = wA.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 1 } }); // Queue Onigiri (4 -> 3)
    expect(qA.events.some((e) => e.type === 'step_cancel_queued' && e.comboKind === 'item_item')).toBe(true);

    // Finish Dango 6T startup (ticks 1..5) + 2T link_gap (ticks 6..7)
    for (let i = 0; i < 6; i += 1) {
      wA.step({});
    }
    expect(wA.getFighter('red')!.hp).toBe(40); // Dango +20 applied
    expect(wA.getFighter('red')!.stepCancelPhase).toBe('link_gap');

    // Slide East (6,6 -> 9,6)
    wA.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 6 } } });
    for (let i = 0; i < 4; i += 1) {
      wA.step({});
    }
    // Blue swings Katana North right as Red finishes landing_gap
    wA.step({ blue: { ...IDLE_FIGHTER_INPUT, attackCommand: true, facingOverride: 'N' } });
    wA.step({});
    wA.step({});

    // Stage 5 Onigiri begins (6T free-move invuln, max 2 moves, HP 40 -> 100 immediately!)
    // Red L-dashes South through Blue's active Katana -> invulnerable L-dash scatters Blue!
    let scatteredBlue = false;
    const sL1 = wA.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 9 } } });
    if (sL1.events.some((e) => e.type === 'dash_hit' && e.targetId === 'blue')) scatteredBlue = true;
    expect(wA.getFighter('red')!.hp).toBe(100);
    expect(wA.getFighter('red')!.stepCancelPostMovesLeft).toBe(1);
    for (let i = 0; i < config.balance.fighter.dashDurationTicks - 1; i += 1) {
      const s = wA.step({});
      if (s.events.some((e) => e.type === 'dash_hit' && e.targetId === 'blue')) scatteredBlue = true;
    }
    expect(scatteredBlue).toBe(true);
    expect(wA.getFighter('blue')!.respawnReason).toBe('scatter');

    // Within remaining 2T of the 6T window, Red executes 2nd L-dash West (9,9 -> 7,9)
    wA.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 7, y: 9 } } });
    expect(wA.getFighter('red')!.stepCancelPostMovesLeft).toBe(0);
    // Finish remaining Stage 5 ticks -> Stage 5 ends cleanly and triggers 15T shared item cooldown!
    for (let i = 0; i < 4; i += 1) {
      wA.step({});
    }
    expect(wA.getFighter('red')!.stepCancelPostInvulnTicks).toBe(0);
    expect(wA.getFighter('red')!.itemSharedCooldownTicks).toBeGreaterThan(0);

    // B. Anti-infinite relay guard: during Stage 5 Item, pressing another item is BLOCKED (`item_relay_blocked`),
    // while pressing Steel (25 SP) BEFORE L-dashing is allowed and locks into stationary completion -> Wave-2 link_gap!
    const wB = new SimulationWorld(config);
    wB.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', hp: 50, sp: 100 });
    wB.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 0 } });
    wB.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 1 } });
    for (let i = 0; i < 6; i += 1) {
      wB.step({});
    }
    wB.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 8, y: 7 } } });
    for (let i = 0; i < 8; i += 1) {
      wB.step({});
    }
    expect(wB.getFighter('red')!.stepCancelPostActionKind).toBe('item');
    const dangoBeforeBlock = wB.getFighter('red')!.itemSlots[0]!.count;

    // Attempt item -> item relay during Stage 5 Item -> strictly BLOCKED!
    const blockedSnap = wB.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 0 } });
    expect(
      blockedSnap.events.some((e) => e.type === 'item_use_denied' && e.reason === 'item_relay_blocked'),
    ).toBe(true);
    expect(wB.getFighter('red')!.itemSlots[0]!.count).toBe(dangoBeforeBlock);
    expect(wB.getFighter('red')!.queuedSecondAction).toBeNull();

    // Relay into Steel (pays 25 SP!) -> ALLOWED, converts remaining Stage 5 ticks to stationary item startup -> Wave-2 link_gap!
    const spBeforeRelay = wB.getFighter('red')!.sp;
    const relaySnap = wB.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    expect(
      relaySnap.events.some(
        (e) => e.type === 'step_cancel_queued' && e.comboKind === 'item_skill' && e.action.kind === 'skill',
      ),
    ).toBe(true);
    expect(wB.getFighter('red')!.sp).toBeCloseTo(spBeforeRelay - config.skills.steel.spCost, 6);
    expect(wB.getFighter('red')!.itemCastPhase).toBe('startup');
    expect(wB.getFighter('red')!.stepCancelPostInvulnTicks).toBe(0);

    // Finish remaining stationary ticks -> enters Wave-2 link_gap WITHOUT double-healing!
    for (let i = 0; i < 6; i += 1) {
      wB.step({});
    }
    expect(wB.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    expect(wB.getFighter('red')!.itemSharedCooldownTicks).toBeGreaterThan(0);
  });

  it('道具遺留觸發（銜接空檔／落地破綻被撞魂飛魄散）：已預扣的道具於重生當 Tick 自動補發且不重複扣庫存', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 7788 });
    // Start at 40 HP: after Steel completes (50% mitigation), Blue's 20-dmg dash deals 10 dmg -> 30 HP;
    // then legacy Onigiri (+60 HP) heals to 90 HP!
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', hp: 40, sp: 100 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 7 }, facing: 'W', hp: 100, sp: 100 });

    // Red casts Steel + queues Onigiri (slot 1: 4 -> 3 prepaid)
    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    world.step({ red: { ...IDLE_FIGHTER_INPUT, itemSlotCommand: 1 } });
    expect(world.getFighter('red')!.itemSlots[1]!.count).toBe(3);

    // Advance to Stage 2 link_gap (vulnerable) and get scattered by Blue's dash (-20 HP -> 30 HP)
    for (let i = 0; i < 7; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    let scatteredRed = false;
    const sDash0 = world.step({
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 5, y: 7 } },
    });
    if (sDash0.events.some((e) => e.type === 'dash_hit' && e.targetId === 'red')) {
      scatteredRed = true;
    }
    for (let i = 1; i < config.balance.fighter.dashDurationTicks && !scatteredRed; i += 1) {
      const s = world.step({});
      if (s.events.some((e) => e.type === 'dash_hit' && e.targetId === 'red')) {
        scatteredRed = true;
      }
    }
    expect(scatteredRed).toBe(true);
    expect(world.getFighter('red')!.respawnReason).toBe('scatter');
    expect(world.getFighter('red')!.queuedSecondAction?.kind).toBe('item');

    // Wait for remaining scatter respawn ticks -> queued Onigiri auto-triggers with 0 extra count deducted -> heals 30 + 60 = 90 HP!
    const remRespawn = world.getFighter('red')!.respawnTicks;
    let respawnSnap = world.getSnapshot();
    for (let i = 0; i < remRespawn; i += 1) {
      respawnSnap = world.step({});
    }
    expect(
      respawnSnap.events.some(
        (e) =>
          e.type === 'step_cancel_second_action' &&
          e.fromRespawn === true &&
          e.executed === true &&
          e.action.kind === 'item',
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.itemCastPhase).toBe('startup');
    expect(world.getFighter('red')!.itemSlots[1]!.count).toBe(3); // Never double-deducted!

    for (let i = 0; i < config.items.catalog.onigiri.startupTicks; i += 1) {
      world.step({});
    }
    expect(world.getFighter('red')!.hp).toBe(90); // 30 (after scatter) + 60 (Onigiri)
  });

  it('執行 1000 Tick 含經典道具、道具忍走、Stage 5 L 衝與反序出生之雙世界重播：應逐位元狀態雜湊完全一致', () => {
    const config = loadDefaultGameConfig();

    const runReplay = (reverseSpawn: boolean): string => {
      const world = new SimulationWorld(config, { rngSeed: 20261501 });
      if (reverseSpawn) {
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 7 }, facing: 'W', weaponId: 'katana', hp: 80 });
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai', hp: 80 });
      } else {
        world.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai', hp: 80 });
        world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 14, y: 7 }, facing: 'W', weaponId: 'katana', hp: 80 });
      }

      for (let t = 0; t < 1000; t += 1) {
        const phase = t % 120;
        const redInput: FighterInput = {
          ...IDLE_FIGHTER_INPUT,
          itemSlotCommand:
            phase === 0 ? 0 : phase === 1 ? 2 : phase === 55 ? 1 : null,
          skillSlotCommand: phase === 40 ? 0 : phase === 85 ? 1 : null,
          moveCommand:
            phase === 8
              ? { x: 10, y: 7 }
              : phase === 17
                ? { x: 10, y: 10 }
                : phase === 70
                  ? { x: 6, y: 7 }
                  : null,
          shurikenThrowDir: phase === 92 ? 'E' : null,
          holdInDeadzone: phase >= 100 && phase < 115,
        };
        const blueInput: FighterInput = {
          ...IDLE_FIGHTER_INPUT,
          itemSlotCommand: phase === 25 ? 1 : null,
          attackCommand: phase === 15 || phase === 60,
          moveCommand: phase === 35 ? { x: 11, y: 7 } : phase === 80 ? { x: 14, y: 7 } : null,
        };
        world.step({ red: redInput, blue: blueInput });
      }

      return world.getStateHash();
    };

    expect(runReplay(false)).toBe(runReplay(true));
  });
});
