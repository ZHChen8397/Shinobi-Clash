import { describe, expect, it } from 'vitest';
import {
  IDLE_FIGHTER_INPUT,
  SimulationWorld,
  loadDefaultGameConfig,
  type FighterInput,
} from '../src/index.js';

describe('[S1.4-U3] shared-sim — 地圖金幣刷新、搶幣經濟、擊殺掉幣與復活保底', () => {
  it('開局金幣與地圖固定金幣點初始化：角色應預設持有 60 幣，且中路大袋 (+30) 與兩翼小袋 (+15) 開局皆為可拾取狀態', () => {
    const config = loadDefaultGameConfig();
    const econ = config.balance.economy;
    const world = new SimulationWorld(config);

    const red = world.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    const blue = world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W' });

    expect(red.coins).toBe(econ.startingCoins);
    expect(blue.coins).toBe(econ.startingCoins);
    expect(econ.startingCoins).toBe(60);

    const pickups = world.getCoinPickups();
    expect(pickups).toHaveLength(config.map.coinPickups.length);

    const center = pickups.find((p) => p.id === 'center_main');
    const north = pickups.find((p) => p.id === 'wing_north');
    const south = pickups.find((p) => p.id === 'wing_south');

    expect(center).toBeDefined();
    expect(center!.kind).toBe('center');
    expect(center!.active).toBe(true);
    expect(center!.coins).toBe(econ.centerPickupCoins);
    expect(center!.respawnTotalTicks).toBe(econ.centerPickupRespawnTicks);
    expect(center!.tile).toEqual({ x: 10, y: 7 });

    expect(north).toBeDefined();
    expect(north!.kind).toBe('wing');
    expect(north!.active).toBe(true);
    expect(north!.coins).toBe(econ.wingPickupCoins);
    expect(north!.respawnTotalTicks).toBe(econ.wingPickupRespawnTicks);
    expect(north!.tile).toEqual({ x: 10, y: 2 });

    expect(south).toBeDefined();
    expect(south!.kind).toBe('wing');
    expect(south!.active).toBe(true);
    expect(south!.coins).toBe(econ.wingPickupCoins);
    expect(south!.respawnTotalTicks).toBe(econ.wingPickupRespawnTicks);
    expect(south!.tile).toEqual({ x: 10, y: 12 });
  });

  it('高速衝刺橫越搶幣、鄰格不誤撿與定時精準刷新：中路 +30 (450T) 與兩翼 +15 (360T) 應零漏檢並準時重刷', () => {
    const config = loadDefaultGameConfig();
    const econ = config.balance.economy;
    const world = new SimulationWorld(config);

    // 1. Standing on adjacent tile (10, 6) next to center_main (10, 7) must NOT accidentally grab it
    world.spawnFighter({ id: 'adjacent', team: 'blue', tile: { x: 10, y: 6 }, facing: 'S', coins: 60 });
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });

    world.step({});
    expect(world.getFighter('adjacent')!.coins).toBe(60);
    expect(world.getCoinPickups().find((p) => p.id === 'center_main')!.active).toBe(true);

    // 2. High-speed 4-tick dash directly through (10, 7) from (7, 7) -> (12, 7) MUST sweep & grab center_main (+30)
    let centerCollectTick = -1;
    for (let i = 0; i < config.balance.fighter.dashDurationTicks; i += 1) {
      const snap = world.step({
        red:
          i === 0
            ? { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 12, y: 7 } }
            : IDLE_FIGHTER_INPUT,
      });
      const collected = snap.events.find(
        (e) => e.type === 'coin_pickup_collected' && e.pickupId === 'center_main',
      );
      if (collected && collected.type === 'coin_pickup_collected') {
        centerCollectTick = collected.tick;
        expect(collected.fighterId).toBe('red');
        expect(collected.kind).toBe('center');
        expect(collected.coinsGained).toBe(econ.centerPickupCoins);
        expect(collected.newCoins).toBe(60 + econ.centerPickupCoins);
        expect(collected.respawnTicks).toBe(econ.centerPickupRespawnTicks);
      }
    }
    expect(centerCollectTick).toBeGreaterThanOrEqual(0);
    expect(world.getFighter('red')!.coins).toBe(60 + econ.centerPickupCoins);
    expect(world.getFighter('red')!.x).toBe(12.5);

    const centerAfterGrab = world.getCoinPickups().find((p) => p.id === 'center_main')!;
    expect(centerAfterGrab.active).toBe(false);

    // 3. Also grab wing_north (+15) using a second world with clean timing to verify exact 360T & 450T respawn ticks
    const wTimer = new SimulationWorld(config);
    wTimer.spawnFighter({ id: 'p_center', team: 'red', tile: { x: 9, y: 7 }, facing: 'E', coins: 60 });
    wTimer.spawnFighter({ id: 'p_wing', team: 'blue', tile: { x: 9, y: 2 }, facing: 'E', coins: 60 });

    // Both step 1 tile East onto (10, 7) and (10, 2) on Tick 0 -> collected on Tick 0
    const grabSnap = wTimer.step({
      p_center: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } },
      p_wing: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 2 } },
    });
    expect(
      grabSnap.events.filter((e) => e.type === 'coin_pickup_collected'),
    ).toHaveLength(2);
    expect(wTimer.getFighter('p_center')!.coins).toBe(60 + econ.centerPickupCoins);
    expect(wTimer.getFighter('p_wing')!.coins).toBe(60 + econ.wingPickupCoins);
    expect(wTimer.getCoinPickups().find((p) => p.id === 'center_main')!.respawnTicks).toBe(
      econ.centerPickupRespawnTicks,
    );
    expect(wTimer.getCoinPickups().find((p) => p.id === 'wing_north')!.respawnTicks).toBe(
      econ.wingPickupRespawnTicks,
    );

    // Move both fighters 2 tiles away so bags don't get re-grabbed immediately on respawn
    for (let i = 0; i < config.balance.fighter.dashDurationTicks; i += 1) {
      wTimer.step({});
    }
    wTimer.step({
      p_center: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 8, y: 7 } },
      p_wing: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 8, y: 2 } },
    });

    // Advance tick-by-tick and verify exact respawn ticks (wing = 360T, center = 450T after Tick 0 collection)
    let wingRespawnTick = -1;
    let centerRespawnTick = -1;
    while (wTimer.getTick() <= econ.centerPickupRespawnTicks + 2) {
      const s = wTimer.step({});
      for (const ev of s.events) {
        if (ev.type === 'coin_pickup_respawn' && ev.pickupId === 'wing_north') {
          wingRespawnTick = ev.tick;
          expect(ev.coins).toBe(econ.wingPickupCoins);
        }
        if (ev.type === 'coin_pickup_respawn' && ev.pickupId === 'center_main') {
          centerRespawnTick = ev.tick;
          expect(ev.coins).toBe(econ.centerPickupCoins);
        }
      }
    }

    expect(wingRespawnTick).toBe(econ.wingPickupRespawnTicks);
    expect(centerRespawnTick).toBe(econ.centerPickupRespawnTicks);
    expect(wTimer.getCoinPickups().find((p) => p.id === 'wing_north')!.active).toBe(true);
    expect(wTimer.getCoinPickups().find((p) => p.id === 'center_main')!.active).toBe(true);
  });

  it('雙方競速搶幣 TOI 公平判定與退場狀態禁拾取：先抵達者獨得金幣、絕不雙重發放且魂飛魄散中不可拾取', () => {
    const config = loadDefaultGameConfig();
    const econ = config.balance.economy;
    const world = new SimulationWorld(config);

    // Same-tick orthogonal race toward center_main (10, 7):
    // Red (9,7)->(10,7) crosses coin pickup radius on Tick 0 at TOI ~0.686;
    // Blue (10,9)->(10,6) crosses coin pickup radius on Tick 0 at TOI ~0.990 (no body clash on Tick 0).
    // Strictly smaller TOI (Red) must win the single bag exclusively!
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 9, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    world.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 10, y: 9 }, facing: 'N', sp: 100, coins: 60 });

    const snap = world.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } },
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 6 } },
    });

    const collectedEvents = snap.events.filter((e) => e.type === 'coin_pickup_collected');
    expect(collectedEvents).toHaveLength(1);
    expect(collectedEvents[0]!.type === 'coin_pickup_collected' && collectedEvents[0]!.fighterId).toBe('red');
    expect(world.getFighter('red')!.coins).toBe(60 + econ.centerPickupCoins);
    expect(world.getFighter('blue')!.coins).toBe(60);

    // Vanished fighter standing on a coin tile before scattering cannot pick up coins while respawnTicks > 0
    const worldVanish = new SimulationWorld(config);
    worldVanish.spawnFighter({ id: 'red', team: 'red', tile: { x: 10, y: 2 }, facing: 'E', hp: 100, coins: 60 });
    worldVanish.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W', hp: 100, coins: 60 });
    // First scatter red off the map before step()
    worldVanish.applyHit({
      targetId: 'red',
      sourceId: 'blue',
      damage: 20,
      vanishOnNonLethalHit: true,
    });
    expect(worldVanish.getFighter('red')!.respawnTicks).toBeGreaterThan(0);
    worldVanish.step({});
    expect(worldVanish.getFighter('red')!.coins).toBe(60);
    expect(worldVanish.getCoinPickups().find((p) => p.id === 'wing_north')!.active).toBe(true);
  });

  it('擊殺掉幣 (+25) 僅限敵隊拾取、同隊與復活本人禁撿、同 Tick 落地可見、逾期消失與自爆不掉幣：應完整滿足防印鈔規則', () => {
    const config = loadDefaultGameConfig();
    const econ = config.balance.economy;
    expect(econ.killDropCoins).toBe(25);

    // 1. Weapon kill drops +25 bag restricted to enemy team ('red'); teammate ('blue_2') & respawned victim ('blue') CANNOT grab it!
    const wWeapon = new SimulationWorld(config);
    wWeapon.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', weaponId: 'kunai', coins: 60 });
    wWeapon.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7, y: 7 }, facing: 'W', hp: 10, coins: 0 });
    wWeapon.spawnFighter({ id: 'blue_2', team: 'blue', tile: { x: 9, y: 7 }, facing: 'W', hp: 100, coins: 60 });

    let dropId = '';
    for (let i = 0; i < 6; i += 1) {
      const s = wWeapon.step({
        red: i === 0 ? { ...IDLE_FIGHTER_INPUT, attackCommand: true } : IDLE_FIGHTER_INPUT,
      });
      const dropEv = s.events.find((e) => e.type === 'coin_drop_spawn');
      if (dropEv && dropEv.type === 'coin_drop_spawn') {
        dropId = dropEv.pickupId;
        expect(dropEv.victimId).toBe('blue');
        expect(dropEv.killerId).toBe('red');
        expect(dropEv.eligibleTeam).toBe('red');
        expect(dropEv.coins).toBe(econ.killDropCoins);
        expect(dropEv.tile).toEqual({ x: 7, y: 7 });
        expect(dropEv.despawnTicks).toBe(econ.killDropDespawnTicks);
      }
    }
    expect(dropId).not.toBe('');
    const dropBag = wWeapon.getCoinPickups().find((p) => p.id === dropId);
    expect(dropBag).toBeDefined();
    expect(dropBag!.kind).toBe('kill_drop');
    expect(dropBag!.eligibleTeam).toBe('red');
    expect(dropBag!.coins).toBe(econ.killDropCoins);

    // Teammate blue_2 dashes straight onto (7, 7) -> MUST NOT collect blue's kill drop!
    wWeapon.step({ blue_2: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 7, y: 7 } } });
    for (let i = 0; i < config.balance.fighter.dashDurationTicks; i += 1) wWeapon.step({});
    expect(wWeapon.getFighter('blue_2')!.x).toBe(7.5);
    expect(wWeapon.getFighter('blue_2')!.coins).toBe(60);
    expect(wWeapon.getCoinPickups().some((p) => p.id === dropId && p.active)).toBe(true);

    // Move blue_2 out of the way, wait for blue to respawn with min 30 coins, move blue back onto (7, 7) -> MUST NOT self-farm!
    wWeapon.resetFighterPosition('blue_2', 18, 13, 'W', false);
    for (let i = 0; i < config.balance.match.respawnTicks + 2; i += 1) {
      wWeapon.step({});
    }
    expect(wWeapon.getFighter('blue')!.respawnTicks).toBe(0);
    expect(wWeapon.getFighter('blue')!.coins).toBe(econ.respawnMinCoins);
    wWeapon.resetFighterPosition('blue', 7, 7, 'W', false);
    wWeapon.step({});
    expect(wWeapon.getFighter('blue')!.coins).toBe(econ.respawnMinCoins);
    expect(wWeapon.getCoinPickups().some((p) => p.id === dropId && p.active)).toBe(true);

    // Enemy team ('red') dashes onto (7, 7) -> collects +25 kill drop cleanly!
    wWeapon.resetFighterPosition('blue', 18, 12, 'W', false);
    const pickSnap = wWeapon.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 7, y: 7 } },
    });
    expect(
      pickSnap.events.some(
        (e) =>
          e.type === 'coin_pickup_collected' &&
          e.pickupId === dropId &&
          e.kind === 'kill_drop' &&
          e.fighterId === 'red' &&
          e.coinsGained === econ.killDropCoins,
      ),
    ).toBe(true);
    expect(wWeapon.getFighter('red')!.coins).toBe(60 + econ.killDropCoins);
    expect(wWeapon.getCoinPickups().some((p) => p.id === dropId)).toBe(false);

    // 2. Dash kill drops +40 visibly on the kill tick (NOT instantaneously vacuumed on the exact kill tick!)
    const wDash = new SimulationWorld(config);
    wDash.spawnFighter({ id: 'red', team: 'red', tile: { x: 6, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    wDash.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 7, y: 7 }, facing: 'W', hp: 15, coins: 60 });

    // Red dashes from (6, 7) -> (9, 7), killing Blue at (7, 7) on Tick 0; drop stays visible on (7, 7)
    const dashKillSnap = wDash.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 7 } },
    });
    const dashDropEv = dashKillSnap.events.find((e) => e.type === 'coin_drop_spawn');
    expect(dashDropEv).toBeDefined();
    expect(
      dashKillSnap.events.some((e) => e.type === 'coin_pickup_collected' && e.kind === 'kill_drop'),
    ).toBe(false);
    expect(wDash.getCoinPickups().some((p) => p.kind === 'kill_drop')).toBe(true);

    // 3. Uncollected kill drop expires cleanly after `killDropDespawnTicks`
    const wExpire = new SimulationWorld(config);
    wExpire.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', coins: 60 });
    wExpire.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 1 }, facing: 'W', hp: 10, coins: 60 });
    wExpire.applyHit({ targetId: 'blue', sourceId: 'red', damage: 20 });
    const expireDrop = wExpire.getCoinPickups().find((p) => p.kind === 'kill_drop')!;
    expect(expireDrop).toBeDefined();
    expect(expireDrop.despawnTicks).toBe(econ.killDropDespawnTicks);

    let despawnedAt = -1;
    for (let t = 0; t < econ.killDropDespawnTicks + 2; t += 1) {
      const s = wExpire.step({});
      const ev = s.events.find((e) => e.type === 'coin_drop_despawn' && e.pickupId === expireDrop.id);
      if (ev) {
        despawnedAt = ev.tick;
        break;
      }
    }
    expect(despawnedAt).toBe(econ.killDropDespawnTicks - 1);
    expect(wExpire.getCoinPickups().some((p) => p.id === expireDrop.id)).toBe(false);

    // 4. Self-kill (Coin Shuriken misfire self-damage) must NOT spawn a kill-drop coin bag (anti-farm)
    const wSelf = new SimulationWorld(config);
    wSelf.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', hp: 10, coins: 60 });
    wSelf.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Start 5T draw
    wSelf.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike 1
    wSelf.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike 2
    const misfireSnap = wSelf.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Strike 3 -> self-kill!
    expect(misfireSnap.events.some((e) => e.type === 'shuriken_misfire' && e.killed)).toBe(true);
    expect(misfireSnap.events.some((e) => e.type === 'coin_drop_spawn')).toBe(false);
    expect(wSelf.getCoinPickups().some((p) => p.kind === 'kill_drop')).toBe(false);
  });

  it('架刀正面攔截僵直、0T 互撞彈回禁撿，以及鋼鐵走可搶幣 vs 錢鏢忍走滑行途中禁撿須落地破綻才撿（A2 精準版）：應精準區分守點與回彈規則', () => {
    const config = loadDefaultGameConfig();
    const econ = config.balance.economy;
    const sc = config.balance.stepCancel;
    const steelCfg = config.skills.steel;

    // 1. Weapon head-on intercept at center_main (10, 7):
    // Red stands at (9, 7) guarding (10, 7) with Kunai; Blue dashes West from (12, 7) -> (9, 7)
    // Red intercepts Blue in Phase B1 -> Blue gets knocked back + 7T stagger AND MUST NOT steal center_main!
    const wGuard = new SimulationWorld(config);
    wGuard.spawnFighter({ id: 'red', team: 'red', tile: { x: 9, y: 7 }, facing: 'E', weaponId: 'kunai', sp: 100, coins: 60 });
    wGuard.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 12, y: 7 }, facing: 'W', sp: 100, coins: 60 });

    wGuard.step({ red: { ...IDLE_FIGHTER_INPUT, attackCommand: true } }); // Kunai startup 1/2
    wGuard.step({}); // Kunai startup 2/2
    // Active tick 1: Blue dashes West straight into Red's active blade on tile (10, 7)
    const interceptSnap = wGuard.step({
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 9, y: 7 } },
    });
    expect(
      interceptSnap.events.some((e) => e.type === 'weapon_hit' && e.interceptedDash && e.targetId === 'blue'),
    ).toBe(true);
    expect(interceptSnap.events.some((e) => e.type === 'coin_pickup_collected')).toBe(false);
    expect(wGuard.getFighter('blue')!.coins).toBe(60);
    expect(wGuard.getFighter('blue')!.staggerReason).toBe('intercept');
    expect(wGuard.getCoinPickups().find((p) => p.id === 'center_main')!.active).toBe(true);

    // 2. 0T head-on clash at center_main (10, 7): both bounce back 1 tile -> NEITHER steals center_main!
    const wClash = new SimulationWorld(config);
    wClash.spawnFighter({ id: 'red', team: 'red', tile: { x: 9, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    wClash.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 11, y: 7 }, facing: 'W', sp: 100, coins: 60 });

    const clashSnap = wClash.step({
      red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 12, y: 7 } },
      blue: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 8, y: 7 } },
    });
    expect(clashSnap.events.some((e) => e.type === 'dash_clash')).toBe(true);
    expect(clashSnap.events.some((e) => e.type === 'coin_pickup_collected')).toBe(false);
    expect(wClash.getFighter('red')!.coins).toBe(60);
    expect(wClash.getFighter('blue')!.coins).toBe(60);
    expect(wClash.getCoinPickups().find((p) => p.id === 'center_main')!.active).toBe(true);

    // 3. 鋼鐵走 (Q+Q+走, non-returning high-SP 忍走) gliding through (10, 7) from (7, 7) -> (11, 7):
    //    DOES collect center_main (+30) mid-transit because player pays 50 SP + movement SP!
    const wSteelSc = new SimulationWorld(config);
    wSteelSc.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    wSteelSc.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    wSteelSc.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } });
    for (let i = 0; i < steelCfg.startupTicks; i += 1) wSteelSc.step({});
    expect(wSteelSc.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    wSteelSc.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 7 } } });
    expect(wSteelSc.getFighter('red')!.stepCancelPhase).toBe('transit');
    expect(wSteelSc.getFighter('red')!.stepCancelReturnToOrigin).toBe(false);
    for (let i = 1; i < sc.slideDurationTicks; i += 1) wSteelSc.step({});
    expect(wSteelSc.getFighter('red')!.x).toBe(11.5);
    expect(wSteelSc.getFighter('red')!.coins).toBe(60 + econ.centerPickupCoins);
    expect(wSteelSc.getCoinPickups().find((p) => p.id === 'center_main')!.active).toBe(false);

    // 4a. 鋼鐵+錢鏢+走 (dual-action snapback 忍走) gliding PAST (10, 7) from (7, 7) -> (11, 7):
    //     MUST NOT vacuum center_main mid-transit!
    const wShurikenPass = new SimulationWorld(config);
    wShurikenPass.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    wShurikenPass.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Steel Action 1
    wShurikenPass.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Queue W (60 -> 50 coins)
    for (let i = 0; i < steelCfg.startupTicks; i += 1) wShurikenPass.step({});
    expect(wShurikenPass.getFighter('red')!.stepCancelPhase).toBe('link_gap');
    wShurikenPass.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 11, y: 7 } } });
    expect(wShurikenPass.getFighter('red')!.stepCancelPhase).toBe('transit');
    expect(wShurikenPass.getFighter('red')!.stepCancelReturnToOrigin).toBe(true);
    for (let i = 1; i < sc.slideDurationTicks + sc.landingVulnerableTicks + 1; i += 1) {
      wShurikenPass.step({});
    }
    expect(wShurikenPass.getFighter('red')!.x).toBe(11.5);
    expect(wShurikenPass.getFighter('red')!.coins).toBe(50);
    expect(wShurikenPass.getCoinPickups().find((p) => p.id === 'center_main')!.active).toBe(true);

    // 4b. 鋼鐵+錢鏢+走 landing DIRECTLY ON (10, 7):
    //     NOT collected during immune transit (Ticks 1..6); collected ONLY upon landing in vulnerable landing_gap!
    const wShurikenLand = new SimulationWorld(config);
    wShurikenLand.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', sp: 100, coins: 60 });
    wShurikenLand.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 0 } }); // Steel Action 1
    wShurikenLand.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } }); // Queue W (60 -> 50 coins)
    for (let i = 0; i < steelCfg.startupTicks; i += 1) wShurikenLand.step({});
    wShurikenLand.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } } });
    for (let i = 1; i < sc.slideDurationTicks; i += 1) {
      const s = wShurikenLand.step({});
      expect(s.events.some((e) => e.type === 'coin_pickup_collected')).toBe(false);
    }
    // Just finished immune transit -> entered vulnerable landing_gap at (10.5, 7.5), NOT yet collected during transit!
    expect(wShurikenLand.getFighter('red')!.stepCancelPhase).toBe('landing_gap');
    expect(wShurikenLand.getFighter('red')!.coins).toBe(50);

    // Next tick is vulnerable landing_gap -> now collects center_main (+30 -> 80)!
    const landGrabSnap = wShurikenLand.step({});
    expect(
      landGrabSnap.events.some((e) => e.type === 'coin_pickup_collected' && e.pickupId === 'center_main'),
    ).toBe(true);
    expect(wShurikenLand.getFighter('red')!.coins).toBe(50 + econ.centerPickupCoins);
  });

  it('復活保底 30 幣、魂飛魄散保留原幣與高餘額不扣減：應精準執行復活保底邏輯', () => {
    const config = loadDefaultGameConfig();
    const econ = config.balance.economy;

    // 1. Fighter dies with 0 coins -> respawns with `respawnMinCoins` (30) and `minCoinsApplied: true`
    const wPoor = new SimulationWorld(config, { rngSeed: 101 });
    wPoor.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', hp: 20, coins: 0 });
    wPoor.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 13 }, facing: 'W', hp: 100, coins: 60 });
    wPoor.applyHit({ targetId: 'red', sourceId: 'blue', damage: 20 });

    let poorRespawnCoins = -1;
    let poorMinApplied = false;
    for (let i = 0; i < config.balance.match.respawnTicks + 2; i += 1) {
      const s = wPoor.step({});
      const ev = s.events.find((e) => e.type === 'fighter_respawn' && e.fighterId === 'red');
      if (ev && ev.type === 'fighter_respawn') {
        poorRespawnCoins = ev.coinsAfterRespawn;
        poorMinApplied = ev.minCoinsApplied;
        break;
      }
    }
    expect(poorRespawnCoins).toBe(econ.respawnMinCoins);
    expect(poorMinApplied).toBe(true);
    expect(wPoor.getFighter('red')!.coins).toBe(30);

    // 2. Fighter dies with 85 coins (> 30) -> keeps 85 coins (`minCoinsApplied: false`)
    const wRich = new SimulationWorld(config, { rngSeed: 202 });
    wRich.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', hp: 20, coins: 85 });
    wRich.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 13 }, facing: 'W', hp: 100, coins: 60 });
    wRich.applyHit({ targetId: 'red', sourceId: 'blue', damage: 20 });

    let richRespawnCoins = -1;
    let richMinApplied = true;
    for (let i = 0; i < config.balance.match.respawnTicks + 2; i += 1) {
      const s = wRich.step({});
      const ev = s.events.find((e) => e.type === 'fighter_respawn' && e.fighterId === 'red');
      if (ev && ev.type === 'fighter_respawn') {
        richRespawnCoins = ev.coinsAfterRespawn;
        richMinApplied = ev.minCoinsApplied;
        break;
      }
    }
    expect(richRespawnCoins).toBe(85);
    expect(richMinApplied).toBe(false);
    expect(wRich.getFighter('red')!.coins).toBe(85);

    // 3. Non-lethal scatter (魂飛魄散) with 10 coins -> does NOT top up to 30 (`minCoinsApplied: false`)
    const wScatter = new SimulationWorld(config, { rngSeed: 303 });
    wScatter.spawnFighter({ id: 'red', team: 'red', tile: { x: 2, y: 1 }, facing: 'E', hp: 100, coins: 10 });
    wScatter.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 18, y: 13 }, facing: 'W', hp: 100, coins: 60 });
    wScatter.applyHit({ targetId: 'red', sourceId: 'blue', damage: 20, vanishOnNonLethalHit: true });

    let scatterRespawnCoins = -1;
    let scatterMinApplied = true;
    for (let i = 0; i < config.balance.dashCollision.vanishRespawnTicks + 2; i += 1) {
      const s = wScatter.step({});
      const ev = s.events.find((e) => e.type === 'fighter_respawn' && e.fighterId === 'red');
      if (ev && ev.type === 'fighter_respawn') {
        scatterRespawnCoins = ev.coinsAfterRespawn;
        scatterMinApplied = ev.minCoinsApplied;
        break;
      }
    }
    expect(scatterRespawnCoins).toBe(10);
    expect(scatterMinApplied).toBe(false);
    expect(wScatter.getFighter('red')!.coins).toBe(10);
  });

  it('coinCostEnabled 經濟開關與完整搶幣補彈迴圈：扣幣模式下 0 幣禁丟、搶中路 +30 即復投，免費模式 0 幣可無限連投', () => {
    const config = loadDefaultGameConfig();
    const shurikenCfg = config.skills.coinShuriken;
    const world = new SimulationWorld(config);
    // Start 1 tile West of center_main (10, 7) with only 10 coins (enough for 1 shuriken)
    world.spawnFighter({ id: 'red', team: 'red', tile: { x: 9, y: 7 }, facing: 'N', coins: 10 });

    // Cast & throw 1st shuriken -> 10 -> 0 coins
    world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) world.step({});
    world.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'N' } });
    for (let i = 0; i < shurikenCfg.recoveryGapTicks; i += 1) world.step({});
    expect(world.getFighter('red')!.coins).toBe(0);

    // Attempt 2nd shuriken with coinCostEnabled=true & 0 coins -> denied with insufficient_coins!
    const deniedSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    expect(
      deniedSnap.events.some(
        (e) =>
          e.type === 'skill_cast_denied' &&
          e.skillId === 'coinShuriken' &&
          e.reason === 'insufficient_coins',
      ),
    ).toBe(true);

    // Switch to free mode (coinCostEnabled = false) -> 0 coins casts freely without going negative!
    world.setCoinCostEnabled(false);
    const freeCastSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    expect(
      freeCastSnap.events.some(
        (e) => e.type === 'skill_cast_start' && e.skillId === 'coinShuriken' && e.coinCost === 0,
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.coins).toBe(0);
    for (let i = 0; i < shurikenCfg.startupTicks - 1; i += 1) world.step({});
    world.step({ red: { ...IDLE_FIGHTER_INPUT, shurikenThrowDir: 'N' } });
    for (let i = 0; i < shurikenCfg.recoveryGapTicks; i += 1) world.step({});

    // Switch back to economy mode (coinCostEnabled = true) -> dash East onto center_main (+30) -> immediately casts!
    world.setCoinCostEnabled(true);
    world.step({ red: { ...IDLE_FIGHTER_INPUT, moveCommand: { x: 10, y: 7 } } });
    for (let i = 1; i < config.balance.fighter.dashDurationTicks; i += 1) world.step({});
    expect(world.getFighter('red')!.coins).toBe(config.balance.economy.centerPickupCoins);

    const refillCastSnap = world.step({ red: { ...IDLE_FIGHTER_INPUT, skillSlotCommand: 1 } });
    expect(
      refillCastSnap.events.some(
        (e) =>
          e.type === 'skill_cast_start' &&
          e.skillId === 'coinShuriken' &&
          e.coinCost === shurikenCfg.coinCost,
      ),
    ).toBe(true);
    expect(world.getFighter('red')!.coins).toBe(
      config.balance.economy.centerPickupCoins - shurikenCfg.coinCost,
    );
  });

  it('1000 Tick 金幣刷新、競速搶幣、擊殺掉幣與復活保底雙世界重播（含反序出生）：每個 Tick 狀態雜湊應 100% 一致', () => {
    const config = loadDefaultGameConfig();
    const worldA = new SimulationWorld(config, { rngSeed: 0x514c0103 });
    const worldB = new SimulationWorld(config, { rngSeed: 0x514c0103 });

    // Spawn in opposite orders to verify full spawn-order independence
    worldA.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai', coins: 60 });
    worldA.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 13, y: 7 }, facing: 'W', weaponId: 'katana', coins: 60 });

    worldB.spawnFighter({ id: 'blue', team: 'blue', tile: { x: 13, y: 7 }, facing: 'W', weaponId: 'katana', coins: 60 });
    worldB.spawnFighter({ id: 'red', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'kunai', coins: 60 });

    let totalPickups = 0;
    let totalRespawns = 0;
    let totalDrops = 0;

    for (let tick = 0; tick < 1000; tick += 1) {
      const redA = worldA.getFighter('red')!;
      const blueA = worldA.getFighter('blue')!;

      const redInput: FighterInput = {
        moveCommand:
          tick % 60 === 2
            ? { x: 10, y: 7 }
            : tick % 60 === 30
              ? { x: 10, y: 2 }
              : tick % 60 === 48
                ? { x: 7, y: 7 }
                : null,
        holdInDeadzone: redA.sp < 30,
        facingOverride: tick % 20 < 10 ? 'E' : 'W',
        attackCommand: tick % 35 === 10,
        skillSlotCommand: tick % 45 === 5 ? 1 : null,
        shurikenThrowDir:
          redA.skillCastPhase === 'holding' ? (tick % 2 === 0 ? 'E' : 'S') : null,
      };

      const blueInput: FighterInput = {
        moveCommand:
          tick % 65 === 4
            ? { x: 10, y: 7 }
            : tick % 65 === 34
              ? { x: 10, y: 12 }
              : tick % 65 === 52
                ? { x: 13, y: 7 }
                : null,
        holdInDeadzone: blueA.sp < 30,
        facingOverride: tick % 20 < 10 ? 'W' : 'E',
        attackCommand: tick % 40 === 12,
        skillSlotCommand: tick % 50 === 8 ? 1 : null,
        shurikenThrowDir:
          blueA.skillCastPhase === 'holding' ? (tick % 2 === 0 ? 'W' : 'N') : null,
      };

      const snapA = worldA.step({ red: redInput, blue: blueInput });
      const snapB = worldB.step({ red: redInput, blue: blueInput });

      expect(worldA.getStateHash()).toBe(worldB.getStateHash());
      expect(snapA.coinPickups).toEqual(snapB.coinPickups);

      for (const ev of snapA.events) {
        if (ev.type === 'coin_pickup_collected') totalPickups += 1;
        if (ev.type === 'coin_pickup_respawn') totalRespawns += 1;
        if (ev.type === 'coin_drop_spawn') totalDrops += 1;
      }
    }

    expect(totalPickups).toBeGreaterThanOrEqual(2);
    expect(totalRespawns).toBeGreaterThanOrEqual(1);
    expect(totalDrops).toBeGreaterThanOrEqual(0);
  });
});
