import { describe, expect, it } from 'vitest';
import {
  BotManager,
  SimulationWorld,
  buildMatchSettlementSummary,
  createDefaultTdm3v3Setup,
  createTdm3v3Roster,
  formatMatchEndReasonZh,
  formatTicksAsClock,
  loadDefaultGameConfig,
  type BotWorldObservation,
  type MatchEndEvent,
  type MatchOvertimeStartEvent,
  type MatchRosterMeta,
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

describe('[S1.5-U3] shared-sim — 本機 3v3 團隊死鬥規則、60s 驟死延長賽、陣亡 90T 復活與對局結算', () => {
  it('率先達目標擊殺（15 殺）與結算凍結：達標當 Tick 應立即觸發 match_end 並凍結後續步進', () => {
    const config = loadDefaultGameConfig();
    expect(config.balance.match.targetKills).toBe(15);
    expect(config.balance.match.timeLimitSeconds).toBe(240);
    expect(config.balance.match.overtimeLimitSeconds).toBe(60);
    expect(config.balance.match.respawnTicks).toBe(90);

    const world = new SimulationWorld(config, {
      rngSeed: 0x33330001,
      matchMode: 'tdm_3v3',
    });
    const setup = createDefaultTdm3v3Setup(config);
    const roster = createTdm3v3Roster(config, setup);
    for (const slot of roster) {
      world.spawnFighter({
        id: slot.id,
        team: slot.team,
        tile: slot.spawnTile,
        facing: slot.facing,
        weaponId: slot.weaponId,
        itemLoadout: slot.itemLoadout,
      });
    }

    const initialMatch = world.getMatchState();
    expect(initialMatch.mode).toBe('tdm_3v3');
    expect(initialMatch.phase).toBe('playing');
    expect(initialMatch.remainingTicks).toBe(240 * 30);
    expect(formatTicksAsClock(initialMatch.remainingTicks, 30)).toBe('04:00');

    // Score 14 kills for red, verify match still playing
    for (let k = 0; k < 14; k += 1) {
      world.resetFighterPosition('blue_1', 10, 7, 'W', true);
      const hit = world.applyHit({
        targetId: 'blue_1',
        damage: 100,
        sourceId: 'red_1',
        ignoreInvulnerability: true,
      });
      expect(hit.killed).toBe(true);
      expect(hit.respawnTicksApplied).toBe(90);
    }
    const midSnap = world.step();
    expect(midSnap.match.phase).toBe('playing');
    expect(midSnap.teamKills.red).toBe(14);

    // 15th kill triggers target_kills match_end on the next step
    world.resetFighterPosition('blue_2', 10, 7, 'W', true);
    world.applyHit({
      targetId: 'blue_2',
      damage: 100,
      sourceId: 'red_1',
      ignoreInvulnerability: true,
    });
    const endSnap = world.step();
    expect(endSnap.match.phase).toBe('ended');
    expect(endSnap.match.winner).toBe('red');
    expect(endSnap.match.endReason).toBe('target_kills');
    expect(endSnap.teamKills.red).toBe(15);

    const endEvent = endSnap.events.find((e): e is MatchEndEvent => e.type === 'match_end');
    expect(endEvent).toBeDefined();
    expect(endEvent?.winner).toBe('red');
    expect(endEvent?.reason).toBe('target_kills');
    expect(endEvent?.overtime).toBe(false);

    // Subsequent step() calls must freeze world state & emit zero events
    const frozenHash = world.getStateHash();
    const frozenTick = world.getTick();
    const afterSnap = world.step({
      red_1: {
        moveCommand: { x: 4, y: 7 },
        holdInDeadzone: false,
        facingOverride: 'E',
      },
    });
    expect(afterSnap.events).toHaveLength(0);
    expect(world.getTick()).toBe(frozenTick);
    expect(world.getStateHash()).toBe(frozenHash);
  });

  it('正規時間結束（240s）非平手勝出與平手觸發 60s 驟死延長賽（下一殺即勝／超時平手）', () => {
    const config = loadDefaultGameConfig();

    // Case 1: Time limit expiry with Blue leading -> Blue wins by time_limit
    const worldLead = new SimulationWorld(config, {
      rngSeed: 0x33330002,
      matchMode: 'tdm_3v3',
      matchRulesOverride: { targetKills: 15, timeLimitSeconds: 2, overtimeLimitSeconds: 2 },
    });
    worldLead.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    worldLead.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W' });
    worldLead.applyHit({ targetId: 'red_1', damage: 100, sourceId: 'blue_1', ignoreInvulnerability: true });

    let leadEnd: MatchEndEvent | undefined;
    for (let t = 0; t < 60; t += 1) {
      const snap = worldLead.step();
      leadEnd = snap.events.find((e): e is MatchEndEvent => e.type === 'match_end') ?? leadEnd;
    }
    expect(leadEnd).toBeDefined();
    expect(leadEnd?.winner).toBe('blue');
    expect(leadEnd?.reason).toBe('time_limit');
    expect(worldLead.getMatchState().remainingTicks).toBe(0);

    // Case 2: Tied at regulation expiry -> 60s sudden-death overtime -> next kill wins immediately
    const worldOtKill = new SimulationWorld(config, {
      rngSeed: 0x33330003,
      matchMode: 'tdm_3v3',
      matchRulesOverride: { targetKills: 15, timeLimitSeconds: 1, overtimeLimitSeconds: 2 },
    });
    worldOtKill.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    worldOtKill.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W' });

    let otStartEvent: MatchOvertimeStartEvent | undefined;
    for (let t = 0; t < 30; t += 1) {
      const snap = worldOtKill.step();
      otStartEvent =
        snap.events.find((e): e is MatchOvertimeStartEvent => e.type === 'match_overtime_start') ??
        otStartEvent;
    }
    expect(otStartEvent).toBeDefined();
    expect(otStartEvent?.overtimeTicks).toBe(60);
    expect(worldOtKill.getMatchState().phase).toBe('overtime');
    expect(worldOtKill.getMatchState().overtimeRemainingTicks).toBe(60);

    // Advance 10 ticks in overtime, then red scores a sudden-death kill
    for (let t = 0; t < 10; t += 1) {
      worldOtKill.step();
    }
    worldOtKill.applyHit({
      targetId: 'blue_1',
      damage: 100,
      sourceId: 'red_1',
      ignoreInvulnerability: true,
    });
    const otWinSnap = worldOtKill.step();
    expect(otWinSnap.match.phase).toBe('ended');
    expect(otWinSnap.match.winner).toBe('red');
    expect(otWinSnap.match.endReason).toBe('overtime_sudden_death');
    expect(formatMatchEndReasonZh(otWinSnap.match.endReason)).toBe('驟死延長賽一擊致勝');

    // Case 3: Overtime expires still tied -> draw (overtime_timeout)
    const worldOtDraw = new SimulationWorld(config, {
      rngSeed: 0x33330004,
      matchMode: 'tdm_3v3',
      matchRulesOverride: { targetKills: 15, timeLimitSeconds: 1, overtimeLimitSeconds: 1 },
    });
    worldOtDraw.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 2, y: 7 }, facing: 'E' });
    worldOtDraw.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 18, y: 7 }, facing: 'W' });

    for (let t = 0; t < 60; t += 1) {
      worldOtDraw.step();
    }
    const drawState = worldOtDraw.getMatchState();
    expect(drawState.phase).toBe('ended');
    expect(drawState.winner).toBe('draw');
    expect(drawState.endReason).toBe('overtime_timeout');
    expect(drawState.overtimeRemainingTicks).toBe(0);
  });

  it('3v3 陣亡 90T 復活、同隊零友軍傷害與自訂賽前道具／武器配裝：應嚴格隔離隊友並正確套用配裝', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, { rngSeed: 0x33330005, matchMode: 'tdm_3v3' });
    const roster = createTdm3v3Roster(config, {
      playerWeaponId: 'katana',
      playerItemLoadout: [
        { itemId: 'dango', count: 1 },
        { itemId: 'onigiri', count: 6 },
        { itemId: 'sacredWater', count: 3 },
      ],
      allyDifficulty: 'normal',
      enemyDifficulty: 'hard',
      coinCostEnabled: true,
    });
    expect(roster).toHaveLength(6);
    expect(roster.filter((r) => r.team === 'red')).toHaveLength(3);
    expect(roster.filter((r) => r.team === 'blue')).toHaveLength(3);

    for (const slot of roster) {
      world.spawnFighter({
        id: slot.id,
        team: slot.team,
        tile: slot.spawnTile,
        facing: slot.facing,
        weaponId: slot.weaponId,
        itemLoadout: slot.itemLoadout,
      });
    }

    const player = world.getFighter('red_1')!;
    expect(player.weaponId).toBe('katana');
    expect(player.itemSlots.map((s) => `${s.itemId}:${s.count}`)).toEqual([
      'dango:1',
      'onigiri:6',
      'sacredWater:3',
    ]);

    // Place red_1 & red_2 adjacent and have red_1 slash & dash through red_2 -> 0 friendly fire
    world.resetFighterPosition('red_1', 7, 7, 'E', true);
    world.resetFighterPosition('red_2', 8, 7, 'E', true);
    for (let t = 0; t < 8; t += 1) {
      world.step({
        red_1: {
          moveCommand: t === 0 ? { x: 10, y: 7 } : null,
          holdInDeadzone: false,
          facingOverride: 'E',
          attackCommand: t === 5,
        },
      });
    }
    expect(world.getFighter('red_2')!.hp).toBe(100);
    expect(world.getFighter('red_2')!.respawnTicks).toBe(0);

    // Kill red_2 by blue_1 -> exact 90T respawn countdown, then full HP/SP respawn with min 30 coins
    world.setFighterCoins('red_2', 10);
    const killRes = world.applyHit({
      targetId: 'red_2',
      damage: 100,
      sourceId: 'blue_1',
      ignoreInvulnerability: true,
    });
    expect(killRes.killed).toBe(true);
    expect(killRes.respawnTicksApplied).toBe(90);
    expect(world.getFighter('red_2')!.respawnTicks).toBe(90);

    for (let t = 0; t < 89; t += 1) {
      world.step();
    }
    expect(world.getFighter('red_2')!.respawnTicks).toBe(1);
    const respawnSnap = world.step();
    const respawned = world.getFighter('red_2')!;
    expect(respawned.respawnTicks).toBe(0);
    expect(respawned.hp).toBe(100);
    expect(respawned.sp).toBe(100);
    expect(respawned.coins).toBe(30);
    expect(respawnSnap.events.some((e) => e.type === 'fighter_respawn' && e.fighterId === 'red_2' && e.reason === 'kill')).toBe(true);
  });

  it('對局個人戰績累計（輸出／承傷／彈反／道具／拾幣）與確定性結算報表及 MVP 評定', () => {
    const config = loadDefaultGameConfig();
    const world = new SimulationWorld(config, {
      rngSeed: 0x33330006,
      matchMode: 'tdm_3v3',
      matchRulesOverride: { targetKills: 2, timeLimitSeconds: 60, overtimeLimitSeconds: 30 },
    });
    world.spawnFighter({ id: 'red_1', team: 'red', tile: { x: 7, y: 7 }, facing: 'E', weaponId: 'katana' });
    world.spawnFighter({ id: 'red_2', team: 'red', tile: { x: 2, y: 4 }, facing: 'E', weaponId: 'kunai' });
    world.spawnFighter({ id: 'blue_1', team: 'blue', tile: { x: 12, y: 7 }, facing: 'W', weaponId: 'kunai' });
    world.spawnFighter({ id: 'blue_2', team: 'blue', tile: { x: 18, y: 4 }, facing: 'W', weaponId: 'katana' });

    // red_1 uses dango (itemsUsed += 1) and collects center coin bag at (10,7)
    world.applyHit({ targetId: 'red_1', damage: 20, sourceId: 'blue_1', ignoreInvulnerability: true });
    for (let t = 0; t < 8; t += 1) {
      world.step({
        red_1: {
          moveCommand: null,
          holdInDeadzone: false,
          facingOverride: 'E',
          itemSlotCommand: t === 0 ? 0 : null,
        },
      });
    }
    expect(world.getFighter('red_1')!.itemsUsed).toBe(1);
    expect(world.getFighter('red_1')!.damageTaken).toBe(20);
    expect(world.getFighter('blue_1')!.damageDealt).toBe(20);

    // red_1 dashes onto center coin bag at (10,7) and collects +30 coins
    for (let t = 0; t < 6; t += 1) {
      world.step({
        red_1: {
          moveCommand: t === 0 ? { x: 10, y: 7 } : null,
          holdInDeadzone: false,
          facingOverride: 'E',
        },
      });
    }
    expect(world.getFighter('red_1')!.coinsCollected).toBe(30);

    // red_1 lands 2 kills to end match
    world.applyHit({ targetId: 'blue_1', damage: 100, sourceId: 'red_1', ignoreInvulnerability: true });
    world.applyHit({ targetId: 'blue_2', damage: 100, sourceId: 'red_1', ignoreInvulnerability: true });
    const finalSnap = world.step();
    expect(finalSnap.match.phase).toBe('ended');

    const meta: Record<string, MatchRosterMeta> = {
      red_1: { displayName: '你（紅隊長）', shortTag: '你', isHuman: true, botDifficulty: null },
      red_2: { displayName: '紅隊友 2', shortTag: '紅2', isHuman: false, botDifficulty: 'normal' },
      blue_1: { displayName: '藍忍 1', shortTag: '藍1', isHuman: false, botDifficulty: 'normal' },
      blue_2: { displayName: '藍忍 2', shortTag: '藍2', isHuman: false, botDifficulty: 'normal' },
    };
    const summary = buildMatchSettlementSummary(finalSnap, meta);
    expect(summary.winner).toBe('red');
    expect(summary.teamKills).toEqual({ red: 2, blue: 0 });
    expect(summary.mvp?.id).toBe('red_1');
    expect(summary.mvp?.isMvp).toBe(true);
    expect(summary.teams.red.damageDealt).toBe(200);
    expect(summary.teams.red.itemsUsed).toBe(1);
    expect(summary.teams.red.coinsCollected).toBe(30);
    expect(summary.teams.blue.deaths).toBe(2);
  });

  it('6 人 3v3 全員 Bot 實戰 1000 Tick 反序出生重播：應逐位元狀態雜湊、比分與結算完全一致', () => {
    const config = loadDefaultGameConfig();

    const run3v3Replay = (reverseSpawnOrder: boolean) => {
      const seed = 0x51503003;
      const world = new SimulationWorld(config, { rngSeed: seed, matchMode: 'tdm_3v3' });
      const roster = createTdm3v3Roster(config, {
        playerWeaponId: 'katana',
        playerItemLoadout: config.items.defaultLoadout,
        allyDifficulty: 'normal',
        enemyDifficulty: 'hard',
        coinCostEnabled: true,
      });
      const orderedRoster = reverseSpawnOrder ? [...roster].reverse() : roster;
      const bots = new BotManager(config, seed);
      for (const slot of orderedRoster) {
        world.spawnFighter({
          id: slot.id,
          team: slot.team,
          tile: slot.spawnTile,
          facing: slot.facing,
          weaponId: slot.weaponId,
          itemLoadout: slot.itemLoadout,
        });
        bots.registerBot(slot.id, slot.botDifficulty ?? 'normal');
      }

      const checkpoints: string[] = [];
      for (let t = 0; t < 1000; t += 1) {
        if (world.getMatchState().phase === 'ended') break;
        const inputs = bots.decideAll(makeObs(world));
        world.step(inputs);
        if (t % 100 === 99) {
          checkpoints.push(world.getStateHash());
        }
      }

      const snap = world.getSnapshot();
      return {
        checkpoints,
        finalHash: world.getStateHash(),
        teamKills: snap.teamKills,
        match: snap.match,
        summary: buildMatchSettlementSummary(snap),
      };
    };

    const runA = run3v3Replay(false);
    const runB = run3v3Replay(true);

    expect(runA.checkpoints).toEqual(runB.checkpoints);
    expect(runA.finalHash).toBe(runB.finalHash);
    expect(runA.teamKills).toEqual(runB.teamKills);
    expect(runA.match).toEqual(runB.match);
    expect(runA.summary).toEqual(runB.summary);
    // Ensure real 3v3 combat occurred over 1000 ticks
    const totalDamage = runA.summary.teams.red.damageDealt + runA.summary.teams.blue.damageDealt;
    expect(totalDamage).toBeGreaterThan(0);
  });
});
