import type { ArenaMapConfig, BalanceConfig, TeamId, TileCoord } from '../types/config.js';
import type { CoinPickupState, FighterState, MoveKind } from '../types/sim.js';
import { isTileWalkable } from './gridCollision.js';
import { normalizeZero } from './resources.js';

export function oppositeTeam(team: TeamId): TeamId {
  return team === 'red' ? 'blue' : 'red';
}

/**
 * Builds the canonical initial list of fixed map coin pickups ('center' large bag / 'wing' small bags)
 * from `map.coinPickups` and `balance.economy`. All fixed map pickups start active on Tick 0.
 */
export function createInitialMapCoinPickups(
  map: ArenaMapConfig,
  economy: BalanceConfig['economy'],
): CoinPickupState[] {
  return map.coinPickups
    .map((spawn): CoinPickupState => {
      const isCenter = spawn.kind === 'center';
      const coins = isCenter ? economy.centerPickupCoins : economy.wingPickupCoins;
      const respawnTotalTicks = isCenter
        ? economy.centerPickupRespawnTicks
        : economy.wingPickupRespawnTicks;
      return {
        id: spawn.id,
        kind: spawn.kind,
        tile: { x: spawn.x, y: spawn.y },
        x: normalizeZero(spawn.x + 0.5),
        y: normalizeZero(spawn.y + 0.5),
        radius: economy.pickupRadiusTiles,
        coins,
        active: true,
        respawnTicks: 0,
        respawnTotalTicks,
        despawnTicks: 0,
        despawnTotalTicks: 0,
        spawnTick: 0,
        droppedById: null,
        eligibleTeam: null,
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Authoritative eligibility check for collecting a coin bag (A2-precision rule):
 * - Fighter must be alive on field (`respawnTicks === 0`).
 * - Fighter must NOT be staggered (`staggerTicks > 0`: weapon intercept / charge break / misfire)
 *   or bouncing (`moveKind === 'bounce'`: head-on clash bounce / intercept knockback / repel / snapback),
 *   so guarding a coin bag with a blade intercept or clash cleanly denies the grab.
 * - Non-returning high-SP 忍走 (e.g., 鋼鐵走 `stepCancelReturnToOrigin === false`) MAY grab coins mid-transit,
 *   while zero-risk snapback shuriken 忍走 (`stepCancelReturnToOrigin === true`) CANNOT vacuum coins mid-transit
 *   and must land on the coin tile (entering vulnerable 2T `landing_gap`) to collect.
 * - Kill-drop coin bags (`eligibleTeam !== null`) can ONLY be collected by the killing/enemy team,
 *   preventing teammate coin-printing and 1v1 respawn self-farming.
 */
export function canFighterCollectCoinPickup(
  fighter: Pick<
    FighterState,
    'team' | 'respawnTicks' | 'staggerTicks' | 'moveKind' | 'stepCancelPhase' | 'stepCancelReturnToOrigin'
  >,
  pickup: Pick<CoinPickupState, 'active' | 'eligibleTeam'>,
  activeMoveKind: MoveKind = fighter.moveKind,
): boolean {
  if (!pickup.active) return false;
  if (fighter.respawnTicks > 0) return false;
  if (fighter.staggerTicks > 0) return false;
  if (fighter.moveKind === 'bounce' || activeMoveKind === 'bounce') return false;
  if (
    fighter.stepCancelReturnToOrigin &&
    (fighter.stepCancelPhase === 'transit' || activeMoveKind === 'step_cancel')
  ) {
    return false;
  }
  if (pickup.eligibleTeam !== null && pickup.eligibleTeam !== fighter.team) {
    return false;
  }
  return true;
}

/**
 * Resolves coins after respawn:
 * - Death respawn ('kill'): enforces minimum guaranteed coin floor (`respawnMinCoins`, default 30)
 *   while preserving any higher balance the player already carried.
 * - Non-lethal scatter ('scatter' 魂飛魄散): preserves exact current coins without topping up.
 */
export function computeRespawnCoins(
  currentCoins: number,
  reason: 'scatter' | 'kill',
  economy: Pick<BalanceConfig['economy'], 'respawnMinCoins'>,
): { coins: number; minCoinsApplied: boolean } {
  const safeCurrent = Math.max(0, Math.trunc(Number.isFinite(currentCoins) ? currentCoins : 0));
  if (reason !== 'kill') {
    return { coins: safeCurrent, minCoinsApplied: false };
  }
  const minFloor = Math.max(0, Math.trunc(economy.respawnMinCoins));
  if (safeCurrent < minFloor) {
    return { coins: minFloor, minCoinsApplied: true };
  }
  return { coins: safeCurrent, minCoinsApplied: false };
}

/**
 * Resolves a valid walkable tile for a kill-drop coin bag based on the victim's death position.
 */
export function resolveKillDropTile(
  map: ArenaMapConfig,
  x: number,
  y: number,
  prevX: number,
  prevY: number,
): TileCoord {
  const minX = 1;
  const maxX = Math.max(1, map.width - 2);
  const minY = 1;
  const maxY = Math.max(1, map.height - 2);

  const clampTile = (val: number, min: number, max: number) => {
    const t = Math.floor(val);
    if (t < min) return min;
    if (t > max) return max;
    return t;
  };

  const primary: TileCoord = {
    x: clampTile(x, minX, maxX),
    y: clampTile(y, minY, maxY),
  };
  if (isTileWalkable(map, primary.x, primary.y)) {
    return primary;
  }

  const fallback: TileCoord = {
    x: clampTile(prevX, minX, maxX),
    y: clampTile(prevY, minY, maxY),
  };
  if (isTileWalkable(map, fallback.x, fallback.y)) {
    return fallback;
  }

  return { x: minX, y: minY };
}
