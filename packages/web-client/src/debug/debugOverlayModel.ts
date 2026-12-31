import {
  DEFAULT_WORLD_RNG_SEED,
  computeMoveSpBudget,
  createInitialMatchState,
  formatRngSeedHex,
  formatStepCancelComboLabel,
  formatTicksAsClock,
  isTileWalkable,
  normalizePrngSeed,
  resolveQuadrantFacing,
  resolveWeaponAttackFrame,
  resolveWeaponHitTiles,
  type BotTelemetry,
  type CardinalDragPreview,
  type ChargePhase,
  type CoinPickupKind,
  type CoinPickupState,
  type Direction4,
  type FighterState,
  type GameConfigBundle,
  type GridMapView,
  type ItemCastPhase,
  type ItemId,
  type ItemSlotState,
  type MatchState,
  type MoveKind,
  type PointerPosition,
  type ProjectileState,
  type QueuedSecondAction,
  type RespawnReason,
  type SkillCastPhase,
  type SkillId,
  type SkillSlotState,
  type StaggerReason,
  type StepCancelComboKind,
  type StepCancelPhase,
  type StepCancelPostActionKind,
  type TeamId,
  type TileCoord,
  type WeaponAttackPhase,
  type WeaponId,
} from '@shinobi-clash/shared-sim';

export interface DebugKeyEventLike {
  code: string;
  repeat?: boolean;
}

export interface DebugKeyHandleResult {
  handled: boolean;
  enabled: boolean;
}

/**
 * Pure toggle controller for the F3 Debug overlay (zero DOM dependency).
 * Pressing F3 toggles visibility; key-repeat events are marked handled (so browser
 * Find dialog can still be prevented) without flickering the toggle state.
 */
export class DebugOverlayController {
  private enabled: boolean;

  constructor(initialEnabled = false) {
    this.enabled = initialEnabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setEnabled(next: boolean): boolean {
    this.enabled = next;
    return this.enabled;
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    return this.enabled;
  }

  handleKeyEvent(event: DebugKeyEventLike): DebugKeyHandleResult {
    if (event.code !== 'F3') {
      return { handled: false, enabled: this.enabled };
    }
    if (!event.repeat) {
      this.enabled = !this.enabled;
    }
    return { handled: true, enabled: this.enabled };
  }
}

export interface LineSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface CoverTileBox {
  x: number;
  y: number;
  isBorder: boolean;
}

export interface QuadrantGeometry {
  originX: number;
  originY: number;
  activeQuadrant: Direction4;
  /** Diagonal with slope +1 passing through origin, clipped to map bounds. */
  diagonalNwSe: LineSegment2D;
  /** Diagonal with slope -1 passing through origin, clipped to map bounds. */
  diagonalNeSw: LineSegment2D;
  /** World-space anchor positions (in tiles) for the N/S/E/W quadrant labels. */
  labelPositions: Record<Direction4, { x: number; y: number }>;
}

export interface DebugOtherFighterBox {
  id: string;
  team: TeamId;
  logicX: number;
  logicY: number;
  renderX: number;
  renderY: number;
  occupiedTile: TileCoord;
  radius: number;
  hp: number;
  maxHp: number;
  respawnTicks: number;
  invulnerableTicks: number;
  staggerTicks: number;
  staggerReason: StaggerReason;
  attackPhase: WeaponAttackPhase;
  skillCastPhase: SkillCastPhase;
  steelBuffTicks: number;
  stepCancelPhase: StepCancelPhase;
  moveKind: MoveKind;
}

export interface DebugActorTelemetry {
  id: string;
  team: FighterState['team'];
  logicX: number;
  logicY: number;
  renderX: number;
  renderY: number;
  occupiedTile: TileCoord;
  vx: number;
  vy: number;
  speedTilesPerSec: number;
  facing: Direction4;
  stateLabel: string;
  hp: number;
  maxHp: number;
  sp: number;
  maxSp: number;
  soul: number;
  maxSoul: number;
  coins: number;
  shurikenJamStrikes: number;
  lowSpWarning: boolean;
  infiniteSpTicks: number;
  maxSpTiles: number;
  weaponId: WeaponId;
  weaponName: string;
  attackPhase: WeaponAttackPhase;
  attackDir: Direction4 | null;
  attackTick: number;
  attackTotalTicks: number;
  attackPhaseTick: number;
  attackPhaseTotalTicks: number;
  attackSpPaid: number;
  attackRefunded: boolean;
  attackStepCancelOpen: boolean;
  attackCooldownTicks: number;
  attackCooldownTotalTicks: number;
  attackActiveTiles: TileCoord[];
  attackBlockedTiles: TileCoord[];
  skillSlots: SkillSlotState[];
  skillCastPhase: SkillCastPhase;
  skillCastSlotIndex: number | null;
  skillCastId: SkillId | null;
  skillCastTick: number;
  skillCastTotalTicks: number;
  itemSlots: ItemSlotState[];
  itemCastPhase: ItemCastPhase;
  itemCastSlotIndex: number | null;
  itemCastId: ItemId | null;
  itemCastTick: number;
  itemCastTotalTicks: number;
  itemSharedCooldownTicks: number;
  itemSharedCooldownTotalTicks: number;
  steelBuffTicks: number;
  steelBuffTotalTicks: number;
  stepCancelPhase: StepCancelPhase;
  stepCancelKind: StepCancelComboKind;
  stepCancelTimerTicks: number;
  stepCancelWindowTicks: number;
  stepCancelTarget: TileCoord | null;
  stepCancelOriginTile: TileCoord | null;
  stepCancelReturnToOrigin: boolean;
  queuedSecondAction: QueuedSecondAction | null;
  stepCancelPostInvulnTicks: number;
  stepCancelPostActionKind: StepCancelPostActionKind;
  stepCancelPostItemId: ItemId | null;
  stepCancelPostMovesLeft: number;
  stepCancelPostMovesMax: number;
  isMoving: boolean;
  moveKind: MoveKind;
  moveDir: Direction4 | null;
  moveElapsedTicks: number;
  moveDurationTicks: number;
  moveStart: { x: number; y: number } | null;
  moveTarget: { x: number; y: number } | null;
  isHoldingDeadzone: boolean;
  chargePhase: ChargePhase;
  chargeHoldTicks: number;
  chargeStartupTicks: number;
  staggerTicks: number;
  staggerReason: StaggerReason;
  breakStaggerTicks: number;
  interceptStaggerTicks: number;
  misfireStaggerTicks: number;
  invulnerableTicks: number;
  respawnTicks: number;
  respawnReason: RespawnReason;
  kills: number;
  deaths: number;
  collisionRadiusTiles: number;
  dragStartRadiusTiles: number;
  dragDeadzoneTiles: number;
  adjacentWalkable: Record<Direction4, boolean>;
  quadrants: QuadrantGeometry;
}

export interface DebugInputTelemetry {
  pointerWorld: PointerPosition | null;
  pointerTile: TileCoord | null;
  dx: number | null;
  dy: number | null;
  distanceTiles: number | null;
  activeQuadrant: Direction4 | null;
  inStartRadius: boolean;
  inDeadzone: boolean;
  dragArmed: boolean;
  dragPreview: CardinalDragPreview | null;
}

export interface DebugSimTelemetry {
  simHz: number;
  renderFps: number;
  tick: number;
  ticksExecuted: number;
  alpha: number;
  droppedMs: number;
  stateHash: string;
  tickRate: number;
  dashDurationTicks: number;
  dashDurationMs: number;
}

export interface DebugProjectileBox {
  id: string;
  ownerId: string;
  team: TeamId;
  dir: Direction4;
  logicX: number;
  logicY: number;
  renderX: number;
  renderY: number;
  radius: number;
  traveledTiles: number;
  maxRangeTiles: number;
  deflectedCount: number;
}

export interface DebugCoinPickupBox {
  id: string;
  kind: CoinPickupKind;
  tile: TileCoord;
  x: number;
  y: number;
  radius: number;
  coins: number;
  active: boolean;
  respawnTicks: number;
  respawnTotalTicks: number;
  despawnTicks: number;
  despawnTotalTicks: number;
  eligibleTeam: TeamId | null;
}

export interface DebugOverlaySnapshot {
  sim: DebugSimTelemetry;
  actor: DebugActorTelemetry | null;
  otherFighters: DebugOtherFighterBox[];
  projectiles: DebugProjectileBox[];
  coinPickups: DebugCoinPickupBox[];
  bots: BotTelemetry[];
  coinCostEnabled: boolean;
  teamKills: Record<TeamId, number>;
  match: MatchState;
  rngSeed: number;
  input: DebugInputTelemetry;
}

export interface BuildDebugOverlaySnapshotParams {
  config: GameConfigBundle;
  fighter: FighterState | undefined;
  otherFighters?: readonly FighterState[];
  projectiles?: readonly ProjectileState[];
  coinPickups?: readonly CoinPickupState[];
  bots?: readonly BotTelemetry[];
  coinCostEnabled?: boolean;
  teamKills?: Record<TeamId, number>;
  match?: MatchState;
  rngSeed?: number;
  alpha: number;
  simHz: number;
  renderFps: number;
  tick: number;
  ticksExecuted: number;
  droppedMs: number;
  stateHash: string;
  pointer: PointerPosition | null;
  dragArmed: boolean;
  dragStartRadiusTiles: number;
  dragDeadzoneTiles: number;
  dragPreview: CardinalDragPreview | null;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Extracts all non-walkable ('#') cover and border tile boxes from a map grid.
 */
export function extractCoverTileBoxes(map: GridMapView): CoverTileBox[] {
  const boxes: CoverTileBox[] = [];
  for (let y = 0; y < map.height; y += 1) {
    const row = map.rows[y] ?? '';
    for (let x = 0; x < map.width; x += 1) {
      if (row[x] === '#') {
        const isBorder =
          x === 0 || y === 0 || x === map.width - 1 || y === map.height - 1;
        boxes.push({ x, y, isBorder });
      }
    }
  }
  return boxes;
}

/**
 * Computes the ±45° 4-quadrant partition diagonals clipped cleanly to [0, mapWidth] × [0, mapHeight],
 * plus clamped N/S/E/W label anchor positions in tile coordinates.
 */
export function computeQuadrantGeometry(
  originX: number,
  originY: number,
  mapWidth: number,
  mapHeight: number,
  activeQuadrant: Direction4,
  labelOffsetTiles = 1.55,
): QuadrantGeometry {
  const ox = clamp(originX, 0, mapWidth);
  const oy = clamp(originY, 0, mapHeight);

  // Slope +1: (ox + t, oy + t) within [0, mapWidth] × [0, mapHeight]
  const nwSeMin = -Math.min(ox, oy);
  const nwSeMax = Math.min(mapWidth - ox, mapHeight - oy);
  const diagonalNwSe: LineSegment2D = {
    x1: ox + nwSeMin,
    y1: oy + nwSeMin,
    x2: ox + nwSeMax,
    y2: oy + nwSeMax,
  };

  // Slope -1: (ox + t, oy - t) within [0, mapWidth] × [0, mapHeight]
  const neSwMin = -Math.min(ox, mapHeight - oy);
  const neSwMax = Math.min(mapWidth - ox, oy);
  const diagonalNeSw: LineSegment2D = {
    x1: ox + neSwMin,
    y1: oy - neSwMin,
    x2: ox + neSwMax,
    y2: oy - neSwMax,
  };

  const margin = 0.45;
  const maxLabelX = Math.max(margin, mapWidth - margin);
  const maxLabelY = Math.max(margin, mapHeight - margin);

  const labelPositions: Record<Direction4, { x: number; y: number }> = {
    N: {
      x: clamp(ox, margin, maxLabelX),
      y: clamp(oy - labelOffsetTiles, margin, maxLabelY),
    },
    S: {
      x: clamp(ox, margin, maxLabelX),
      y: clamp(oy + labelOffsetTiles, margin, maxLabelY),
    },
    E: {
      x: clamp(ox + labelOffsetTiles, margin, maxLabelX),
      y: clamp(oy, margin, maxLabelY),
    },
    W: {
      x: clamp(ox - labelOffsetTiles, margin, maxLabelX),
      y: clamp(oy, margin, maxLabelY),
    },
  };

  return {
    originX: ox,
    originY: oy,
    activeQuadrant,
    diagonalNwSe,
    diagonalNeSw,
    labelPositions,
  };
}

/**
 * Builds a complete, deterministic snapshot of debug geometry and telemetry data
 * for both rendering and unit testing.
 */
export function buildDebugOverlaySnapshot(
  params: BuildDebugOverlaySnapshotParams,
): DebugOverlaySnapshot {
  const { config, fighter, pointer, dragArmed, dragPreview } = params;
  const clampedAlpha = clamp(params.alpha, 0, 1);
  const dashDurationTicks = config.balance.fighter.dashDurationTicks;
  const dashDurationMs = Math.round((dashDurationTicks / config.balance.tickRate) * 1000);

  const sim: DebugSimTelemetry = {
    simHz: params.simHz,
    renderFps: params.renderFps,
    tick: params.tick,
    ticksExecuted: params.ticksExecuted,
    alpha: clampedAlpha,
    droppedMs: params.droppedMs,
    stateHash: params.stateHash,
    tickRate: config.balance.tickRate,
    dashDurationTicks,
    dashDurationMs,
  };

  const otherFighters: DebugOtherFighterBox[] = (params.otherFighters ?? []).map((other) => ({
    id: other.id,
    team: other.team,
    logicX: other.x,
    logicY: other.y,
    renderX: other.prevX + (other.x - other.prevX) * clampedAlpha,
    renderY: other.prevY + (other.y - other.prevY) * clampedAlpha,
    occupiedTile: { x: Math.floor(other.x), y: Math.floor(other.y) },
    radius: other.radius,
    hp: other.hp,
    maxHp: config.balance.fighter.maxHp,
    respawnTicks: other.respawnTicks,
    invulnerableTicks: other.invulnerableTicks,
    staggerTicks: other.staggerTicks,
    staggerReason: other.staggerReason,
    attackPhase: other.attackPhase,
    skillCastPhase: other.skillCastPhase,
    steelBuffTicks: other.steelBuffTicks,
    stepCancelPhase: other.stepCancelPhase,
    moveKind: other.moveKind,
  }));
  const teamKills: Record<TeamId, number> = params.teamKills
    ? { red: params.teamKills.red, blue: params.teamKills.blue }
    : { red: 0, blue: 0 };
  const match: MatchState = params.match
    ? { ...params.match }
    : createInitialMatchState(config.balance, 'sandbox');
  const rngSeed = normalizePrngSeed(params.rngSeed ?? DEFAULT_WORLD_RNG_SEED);
  const projectiles: DebugProjectileBox[] = (params.projectiles ?? []).map((proj) => ({
    id: proj.id,
    ownerId: proj.ownerId,
    team: proj.team,
    dir: proj.dir,
    logicX: proj.x,
    logicY: proj.y,
    renderX: proj.prevX + (proj.x - proj.prevX) * clampedAlpha,
    renderY: proj.prevY + (proj.y - proj.prevY) * clampedAlpha,
    radius: proj.radius,
    traveledTiles: proj.traveledTiles,
    maxRangeTiles: proj.maxRangeTiles,
    deflectedCount: proj.deflectedCount,
  }));
  const coinPickups: DebugCoinPickupBox[] = (params.coinPickups ?? []).map((p) => ({
    id: p.id,
    kind: p.kind,
    tile: { x: p.tile.x, y: p.tile.y },
    x: p.x,
    y: p.y,
    radius: p.radius,
    coins: p.coins,
    active: p.active,
    respawnTicks: p.respawnTicks,
    respawnTotalTicks: p.respawnTotalTicks,
    despawnTicks: p.despawnTicks,
    despawnTotalTicks: p.despawnTotalTicks,
    eligibleTeam: p.eligibleTeam,
  }));
  const coinCostEnabled = params.coinCostEnabled ?? config.balance.economy.coinCostEnabled;
  const bots: BotTelemetry[] = (params.bots ?? []).map((b) => ({
    ...b,
    targetTile: b.targetTile ? { ...b.targetTile } : null,
    plannedPath: b.plannedPath.map((t) => ({ ...t })),
    topUtilities: b.topUtilities.map((u) => ({ ...u })),
  }));

  if (!fighter) {
    return {
      sim,
      actor: null,
      otherFighters,
      projectiles,
      coinPickups,
      bots,
      coinCostEnabled,
      teamKills,
      match,
      rngSeed,
      input: {
        pointerWorld: pointer ? { ...pointer } : null,
        pointerTile: pointer
          ? { x: Math.floor(pointer.x), y: Math.floor(pointer.y) }
          : null,
        dx: null,
        dy: null,
        distanceTiles: null,
        activeQuadrant: null,
        inStartRadius: false,
        inDeadzone: false,
        dragArmed,
        dragPreview,
      },
    };
  }

  const renderX = fighter.prevX + (fighter.x - fighter.prevX) * clampedAlpha;
  const renderY = fighter.prevY + (fighter.y - fighter.prevY) * clampedAlpha;
  const occupiedTile: TileCoord = {
    x: Math.floor(fighter.x),
    y: Math.floor(fighter.y),
  };

  const dx = pointer !== null ? pointer.x - fighter.x : null;
  const dy = pointer !== null ? pointer.y - fighter.y : null;
  const distanceTiles = dx !== null && dy !== null ? Math.hypot(dx, dy) : null;
  const inStartRadius =
    distanceTiles !== null && distanceTiles <= params.dragStartRadiusTiles;
  const inDeadzone =
    distanceTiles !== null && distanceTiles <= params.dragDeadzoneTiles;

  const activeQuadrant: Direction4 =
    fighter.attackPhase !== 'none' && fighter.attackDir !== null
      ? fighter.attackDir
      : fighter.isMoving && fighter.moveDir !== null
        ? fighter.moveDir
        : dx !== null && dy !== null
          ? resolveQuadrantFacing(dx, dy, fighter.facing, 0.12)
          : fighter.facing;

  const chargeStartupTicks = config.balance.charge.startupTicks;
  const breakStaggerTicks = config.balance.charge.breakStaggerTicks;
  const interceptStaggerTicks = config.balance.weaponCombat.interceptStaggerTicks;
  const misfireStaggerTicks = config.skills.coinShuriken.misfireStaggerTicks;
  const equippedWeapon = config.weapons[fighter.weaponId];
  const activeWeapon =
    fighter.attackWeaponId !== null ? config.weapons[fighter.attackWeaponId] : equippedWeapon;
  const attackFrame =
    fighter.attackPhase !== 'none'
      ? resolveWeaponAttackFrame(activeWeapon, fighter.attackTick)
      : null;
  const attackTiles =
    fighter.attackPhase !== 'none' && fighter.attackDir !== null
      ? resolveWeaponHitTiles(occupiedTile, fighter.attackDir, activeWeapon, config.map)
      : { activeTiles: [], blockedTiles: [] };

  const stateLabel =
    fighter.respawnTicks > 0
      ? `${fighter.respawnReason === 'kill' ? '陣亡重生' : '魂飛魄散'}(${fighter.respawnTicks}T)${fighter.queuedSecondAction ? '+遺留第二動作' : ''}`
      : fighter.staggerTicks > 0
        ? fighter.staggerReason === 'intercept'
          ? `攔截僵直(${fighter.staggerTicks}/${interceptStaggerTicks}T)`
          : fighter.staggerReason === 'misfire'
            ? `失手自爆(${fighter.staggerTicks}/${misfireStaggerTicks}T)`
            : `破氣硬直(${fighter.staggerTicks}/${breakStaggerTicks}T)`
        : fighter.stepCancelPostInvulnTicks > 0
          ? fighter.stepCancelPostActionKind === 'item' && fighter.stepCancelPostItemId !== null
            ? `忍走第2段${config.items.catalog[fighter.stepCancelPostItemId]?.name ?? '道具'}無敵(${fighter.stepCancelPostInvulnTicks}T/餘${fighter.stepCancelPostMovesLeft}衝)`
            : `忍走第2段鋼鐵無敵(${fighter.stepCancelPostInvulnTicks}T/餘${fighter.stepCancelPostMovesLeft}衝)`
          : fighter.stepCancelPhase === 'transit'
          ? `${formatStepCancelComboLabel(fighter.stepCancelKind, fighter.stepCancelReturnToOrigin) || '忍走'}免疫中(${fighter.moveDir ?? fighter.facing})`
          : fighter.stepCancelPhase === 'link_gap'
            ? `忍走銜接空檔(${fighter.stepCancelTimerTicks}T/窗${fighter.stepCancelWindowTicks}T)`
            : fighter.stepCancelPhase === 'landing_gap'
              ? `忍走落地破綻(${fighter.stepCancelTimerTicks}T)`
              : fighter.itemCastPhase === 'startup' && fighter.itemCastId !== null
                ? `${config.items.catalog[fighter.itemCastId]?.name ?? fighter.itemCastId}短無敵(${fighter.itemCastTick}/${fighter.itemCastTotalTicks}T)`
              : fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'steel'
                ? `鋼鐵變身無敵(${fighter.skillCastTick}/${fighter.skillCastTotalTicks}T)`
                : fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'coinShuriken'
                  ? `錢鏢拿鏢無敵(${fighter.skillCastTick}/${fighter.skillCastTotalTicks}T)`
                  : fighter.skillCastPhase === 'holding' && fighter.skillCastId === 'coinShuriken'
                    ? fighter.skillCastTotalTicks > 0
                      ? `錢鏢持鏢待發(${fighter.skillCastTick}/${fighter.skillCastTotalTicks}T)`
                      : `錢鏢持鏢待發(${fighter.skillCastTick}T/∞)`
                : fighter.attackPhase !== 'none' && attackFrame !== null
                  ? `${activeWeapon.name}${
                      attackFrame.phase === 'startup'
                        ? '前搖'
                        : attackFrame.phase === 'active'
                          ? '判定'
                          : fighter.attackStepCancelOpen
                            ? '後搖·可揮刀走'
                            : '後搖'
                    }(${attackFrame.phaseTick}/${attackFrame.phaseTotalTicks}T)`
                  : fighter.isMoving
                    ? fighter.moveKind === 'bounce'
                      ? `互撞彈回(${fighter.moveDir ?? fighter.facing})`
                      : `鎖定衝刺(${fighter.moveDir ?? fighter.facing})`
                    : fighter.chargePhase === 'charging'
                      ? `原地集氣中(${fighter.chargeHoldTicks}T)`
                      : fighter.chargePhase === 'startup'
                        ? `聚氣起手(${fighter.chargeHoldTicks}/${chargeStartupTicks}T)`
                        : dragArmed
                          ? fighter.isHoldingDeadzone || inDeadzone
                            ? '死區取消/集氣'
                            : '4 方位瞄準落點'
                          : fighter.steelBuffTicks > 0
                            ? `鋼鐵減傷50%(${fighter.steelBuffTicks}T)`
                            : '靜止待命';

  const adjacentWalkable: Record<Direction4, boolean> = {
    N: isTileWalkable(config.map, occupiedTile.x, occupiedTile.y - 1),
    S: isTileWalkable(config.map, occupiedTile.x, occupiedTile.y + 1),
    E: isTileWalkable(config.map, occupiedTile.x + 1, occupiedTile.y),
    W: isTileWalkable(config.map, occupiedTile.x - 1, occupiedTile.y),
  };

  const quadrants = computeQuadrantGeometry(
    renderX,
    renderY,
    config.map.width,
    config.map.height,
    activeQuadrant,
  );
  const spBudget = computeMoveSpBudget(
    fighter.sp,
    fighter.infiniteSpTicks,
    config.balance.fighter,
  );

  return {
    sim,
    actor: {
      id: fighter.id,
      team: fighter.team,
      logicX: fighter.x,
      logicY: fighter.y,
      renderX,
      renderY,
      occupiedTile,
      vx: fighter.vx,
      vy: fighter.vy,
      speedTilesPerSec: Math.hypot(fighter.vx, fighter.vy),
      facing: fighter.facing,
      stateLabel,
      hp: fighter.hp,
      maxHp: config.balance.fighter.maxHp,
      sp: fighter.sp,
      maxSp: config.balance.fighter.maxSp,
      soul: fighter.soul,
      maxSoul: config.balance.fighter.maxSoul,
      coins: fighter.coins,
      shurikenJamStrikes: fighter.shurikenJamStrikes,
      lowSpWarning: fighter.lowSpWarning,
      infiniteSpTicks: fighter.infiniteSpTicks,
      maxSpTiles: spBudget.maxTiles,
      weaponId: fighter.weaponId,
      weaponName: equippedWeapon.name,
      attackPhase: fighter.attackPhase,
      attackDir: fighter.attackDir,
      attackTick: fighter.attackTick,
      attackTotalTicks: fighter.attackTotalTicks,
      attackPhaseTick: attackFrame?.phaseTick ?? 0,
      attackPhaseTotalTicks: attackFrame?.phaseTotalTicks ?? 0,
      attackSpPaid: fighter.attackSpPaid,
      attackRefunded: fighter.attackRefunded,
      attackStepCancelOpen: fighter.attackStepCancelOpen,
      attackCooldownTicks: fighter.attackCooldownTicks,
      attackCooldownTotalTicks: fighter.attackCooldownTotalTicks,
      attackActiveTiles: attackTiles.activeTiles,
      attackBlockedTiles: attackTiles.blockedTiles,
      skillSlots: fighter.skillSlots.map((s) => ({ ...s })),
      skillCastPhase: fighter.skillCastPhase,
      skillCastSlotIndex: fighter.skillCastSlotIndex,
      skillCastId: fighter.skillCastId,
      skillCastTick: fighter.skillCastTick,
      skillCastTotalTicks: fighter.skillCastTotalTicks,
      itemSlots: fighter.itemSlots.map((s) => ({ ...s })),
      itemCastPhase: fighter.itemCastPhase,
      itemCastSlotIndex: fighter.itemCastSlotIndex,
      itemCastId: fighter.itemCastId,
      itemCastTick: fighter.itemCastTick,
      itemCastTotalTicks: fighter.itemCastTotalTicks,
      itemSharedCooldownTicks: fighter.itemSharedCooldownTicks,
      itemSharedCooldownTotalTicks: fighter.itemSharedCooldownTotalTicks,
      steelBuffTicks: fighter.steelBuffTicks,
      steelBuffTotalTicks: fighter.steelBuffTotalTicks,
      stepCancelPhase: fighter.stepCancelPhase,
      stepCancelKind: fighter.stepCancelKind,
      stepCancelTimerTicks: fighter.stepCancelTimerTicks,
      stepCancelWindowTicks: fighter.stepCancelWindowTicks,
      stepCancelTarget: fighter.stepCancelTarget ? { ...fighter.stepCancelTarget } : null,
      stepCancelOriginTile: fighter.stepCancelOriginTile ? { ...fighter.stepCancelOriginTile } : null,
      stepCancelReturnToOrigin: fighter.stepCancelReturnToOrigin,
      queuedSecondAction: fighter.queuedSecondAction ? { ...fighter.queuedSecondAction } : null,
      stepCancelPostInvulnTicks: fighter.stepCancelPostInvulnTicks,
      stepCancelPostActionKind: fighter.stepCancelPostActionKind,
      stepCancelPostItemId: fighter.stepCancelPostItemId,
      stepCancelPostMovesLeft: fighter.stepCancelPostMovesLeft,
      stepCancelPostMovesMax: fighter.stepCancelPostMovesMax,
      isMoving: fighter.isMoving,
      moveKind: fighter.moveKind,
      moveDir: fighter.moveDir,
      moveElapsedTicks: fighter.moveElapsedTicks,
      moveDurationTicks: fighter.moveDurationTicks,
      moveStart:
        fighter.moveStartX !== null && fighter.moveStartY !== null
          ? { x: fighter.moveStartX, y: fighter.moveStartY }
          : null,
      moveTarget:
        fighter.moveTargetX !== null && fighter.moveTargetY !== null
          ? { x: fighter.moveTargetX, y: fighter.moveTargetY }
          : null,
      isHoldingDeadzone: fighter.isHoldingDeadzone,
      chargePhase: fighter.chargePhase,
      chargeHoldTicks: fighter.chargeHoldTicks,
      chargeStartupTicks,
      staggerTicks: fighter.staggerTicks,
      staggerReason: fighter.staggerReason,
      breakStaggerTicks,
      interceptStaggerTicks,
      misfireStaggerTicks,
      invulnerableTicks: fighter.invulnerableTicks,
      respawnTicks: fighter.respawnTicks,
      respawnReason: fighter.respawnReason,
      kills: fighter.kills,
      deaths: fighter.deaths,
      collisionRadiusTiles: fighter.radius,
      dragStartRadiusTiles: params.dragStartRadiusTiles,
      dragDeadzoneTiles: params.dragDeadzoneTiles,
      adjacentWalkable,
      quadrants,
    },
    otherFighters,
    projectiles,
    coinPickups,
    bots,
    coinCostEnabled,
    teamKills,
    match,
    rngSeed,
    input: {
      pointerWorld: pointer ? { ...pointer } : null,
      pointerTile: pointer
        ? { x: Math.floor(pointer.x), y: Math.floor(pointer.y) }
        : null,
      dx,
      dy,
      distanceTiles,
      activeQuadrant,
      inStartRadius,
      inDeadzone,
      dragArmed,
      dragPreview,
    },
  };
}

function formatSigned(value: number): string {
  const fixed = value.toFixed(2);
  return value >= 0 ? `+${fixed}` : fixed;
}

/**
 * Compact 1-line HUD text shown when F3 Debug overlay is OFF.
 */
export function formatCompactHudLine(
  snapshot: DebugOverlaySnapshot,
  debugEnabled: boolean,
): string {
  const { sim, actor } = snapshot;
  const statusTag =
    actor && actor.respawnTicks > 0
      ? ` [${actor.respawnReason === 'kill' ? '陣亡' : '魂飛魄散'}:${actor.respawnTicks}T${actor.queuedSecondAction ? '|遺留' : ''}]`
      : actor && actor.staggerTicks > 0
        ? ` [${actor.staggerReason === 'intercept' ? '攔截' : actor.staggerReason === 'misfire' ? '自爆' : '破氣'}:${actor.staggerTicks}T]`
        : actor && actor.stepCancelPostInvulnTicks > 0
          ? ` [${actor.stepCancelPostActionKind === 'item' ? '道具無敵衝' : '鋼鐵無敵衝'} ${actor.stepCancelPostInvulnTicks}T 餘${actor.stepCancelPostMovesLeft}折]`
          : actor && actor.stepCancelPhase === 'transit'
          ? ` [忍走免疫:${formatStepCancelComboLabel(actor.stepCancelKind, actor.stepCancelReturnToOrigin) || 'SC'}]`
          : actor && actor.stepCancelPhase === 'link_gap'
            ? ` [銜接空檔:${actor.stepCancelTimerTicks}T]`
            : actor && actor.stepCancelPhase === 'landing_gap'
              ? ` [落地破綻:${actor.stepCancelTimerTicks}T]`
              : actor && actor.itemCastPhase === 'startup' && actor.itemCastId !== null
                ? ` [道具無敵 ${actor.itemCastTick}/${actor.itemCastTotalTicks}T${actor.queuedSecondAction ? '|預約' : ''}]`
              : actor && actor.skillCastPhase === 'startup' && actor.skillCastId === 'steel'
                ? ` [鋼鐵無敵 ${actor.skillCastTick}/${actor.skillCastTotalTicks}T${actor.queuedSecondAction ? '|預約' : ''}]`
                : actor && actor.skillCastPhase === 'startup' && actor.skillCastId === 'coinShuriken'
                  ? ` [拿鏢無敵 ${actor.skillCastTick}/${actor.skillCastTotalTicks}T]`
                  : actor && actor.skillCastPhase === 'holding' && actor.skillCastId === 'coinShuriken'
                    ? actor.skillCastTotalTicks > 0
                      ? ` [持鏢待發 ${actor.skillCastTick}/${actor.skillCastTotalTicks}T]`
                      : ` [持鏢待發 ${actor.skillCastTick}T]`
                : actor && actor.attackPhase !== 'none'
                  ? ` [${actor.weaponName}:${actor.attackPhase.toUpperCase()} ${actor.attackPhaseTick}/${actor.attackPhaseTotalTicks}T${actor.attackStepCancelOpen ? '|SC' : ''}${actor.queuedSecondAction ? '|預約' : ''}]`
                  : actor && actor.moveKind === 'bounce'
                    ? ' [互撞彈回]'
                    : actor && actor.chargePhase === 'charging'
                      ? ' [集氣中]'
                      : actor && actor.chargePhase === 'startup'
                        ? ` [起手:${actor.chargeHoldTicks}/${actor.chargeStartupTicks}T]`
                        : actor && actor.steelBuffTicks > 0
                          ? ` [鋼鐵:${actor.steelBuffTicks}T]`
                          : '';
  const tileStr = actor
    ? `Tile: (${actor.occupiedTile.x}, ${actor.occupiedTile.y}) | Face: ${actor.facing} | 武器:${actor.weaponName} | HP:${Math.round(actor.hp)} SP:${Math.round(actor.sp)} 魂:${Math.round(actor.soul)}${statusTag}`
    : 'No Actor';
  const debugTag = debugEnabled ? '[F3] Debug: ON' : '[F3] Debug: OFF';
  return `Sim: ${sim.simHz.toFixed(1).padStart(5, ' ')} Hz | Render: ${sim.renderFps.toFixed(1).padStart(5, ' ')} FPS | Tick: #${String(sim.tick).padStart(6, '0')} | ${tileStr} | ${debugTag}`;
}

/**
 * Multi-line structured telemetry overlay shown when F3 Debug overlay is ON.
 */
export function formatDebugTelemetryLines(snapshot: DebugOverlaySnapshot): string[] {
  const { sim, actor, input } = snapshot;

  const lineSim = `[F3 DEBUG] Sim: ${sim.simHz.toFixed(1).padStart(5, ' ')} Hz | Render: ${sim.renderFps.toFixed(1).padStart(5, ' ')} FPS | Tick: #${String(sim.tick).padStart(6, '0')} | Steps: ${sim.ticksExecuted} | Alpha: ${sim.alpha.toFixed(2)} | Drop: ${sim.droppedMs.toFixed(1)}ms | Hash: 0x${sim.stateHash}`;

  if (!actor) {
    return [lineSim, '[ACTOR] None'];
  }

  const spCapLabel = Number.isFinite(actor.maxSpTiles) ? `${actor.maxSpTiles}` : 'INF';
  const spTag = actor.infiniteSpTicks > 0 ? '[INF]' : actor.lowSpWarning ? '[LOW]' : '';
  const invulnTag = actor.invulnerableTicks > 0 ? ` INVULN:${actor.invulnerableTicks}T` : '';
  const lineActor = `[ACTOR] ${actor.id}(${actor.team}) | HP:${actor.hp.toFixed(0)}/${actor.maxHp} SP:${actor.sp.toFixed(1)}/${actor.maxSp}${spTag}(≤${spCapLabel}格) 魂:${actor.soul.toFixed(0)} | K/D:${actor.kills}/${actor.deaths}${invulnTag} | Tile:(${actor.occupiedTile.x},${actor.occupiedTile.y}) Logic:(${actor.logicX.toFixed(2)},${actor.logicY.toFixed(2)}) | Face:${actor.facing} | ${actor.stateLabel}`;

  const adj = actor.adjacentWalkable;
  const adjStr = `N:${adj.N ? '.' : '#'} S:${adj.S ? '.' : '#'} E:${adj.E ? '.' : '#'} W:${adj.W ? '.' : '#'}`;
  const dashProgress = actor.isMoving
    ? `${actor.moveElapsedTicks}/${actor.moveDurationTicks}T`
    : `0/${sim.dashDurationTicks}T (~${sim.dashDurationMs}ms)`;
  const lineHitbox = `[HITBOX] Body R=${actor.collisionRadiusTiles.toFixed(2)} | Start R=${actor.dragStartRadiusTiles.toFixed(2)} | Deadzone R=${actor.dragDeadzoneTiles.toFixed(2)} | Dash: ${dashProgress} | 鄰格: ${adjStr}`;

  const ptrStr =
    input.pointerWorld !== null && input.pointerTile !== null && input.dx !== null && input.dy !== null && input.distanceTiles !== null
      ? `Ptr: (${input.pointerWorld.x.toFixed(2)}, ${input.pointerWorld.y.toFixed(2)}) T(${input.pointerTile.x},${input.pointerTile.y}) | d=(${formatSigned(input.dx)}, ${formatSigned(input.dy)}) Dist=${input.distanceTiles.toFixed(2)} | Quad: ${input.activeQuadrant ?? '-'}`
      : 'Ptr: (未進入畫布)';
  const lineInput = `[INPUT] ${ptrStr} | StartRing: ${input.inStartRadius ? 'IN' : 'OUT'} | Deadzone: ${input.inDeadzone ? 'IN' : 'OUT'} | Drag: ${input.dragArmed ? 'ARMED' : 'OFF'}`;

  let lineRay = '[RAYCAST] 待命中（角色起拖圈內按住左鍵拖曳檢視 4 方位格線截斷）';
  if (actor.respawnTicks > 0) {
    lineRay = `[RAYCAST] RESPAWNING (${actor.respawnReason.toUpperCase()} · ${actor.respawnTicks}T) — 隨機重生倒數中`;
  } else if (actor.staggerTicks > 0) {
    const isIntercept = actor.staggerReason === 'intercept';
    const isMisfire = actor.staggerReason === 'misfire';
    const maxStagger = isIntercept
      ? actor.interceptStaggerTicks
      : isMisfire
        ? actor.misfireStaggerTicks
        : actor.breakStaggerTicks;
    lineRay = `[RAYCAST] STAGGER LOCKED (${actor.staggerTicks}/${maxStagger}T) — ${isIntercept ? '正面攔截僵直鎖定中' : isMisfire ? '錢鏢失手自爆硬直鎖定中' : '破氣硬直操作鎖定中'}`;
  } else if (input.dragPreview !== null) {
    const pv = input.dragPreview;
    if (pv.inDeadzone) {
      const chargeStr =
        actor.chargePhase === 'charging'
          ? `CHARGING ${actor.chargeHoldTicks}T`
          : actor.chargePhase === 'startup'
            ? `STARTUP ${actor.chargeHoldTicks}/${actor.chargeStartupTicks}T`
            : 'HOLD';
      lineRay = `[RAYCAST] IN DEADZONE (${chargeStr}｜放開取消 / 持續按住集氣) | Quad: ${pv.direction}`;
    } else {
      const targetStr = pv.targetTile
        ? `(${pv.targetTile.x},${pv.targetTile.y})`
        : pv.spInsufficient
          ? 'NONE(技不足)'
          : 'NONE(貼牆)';
      const blockStr = pv.blocked && pv.blockedTile
        ? `YES @(${pv.blockedTile.x},${pv.blockedTile.y})`
        : 'NO';
      const spStr = pv.spInsufficient
        ? 'INSUFFICIENT'
        : pv.spTruncated
          ? `CAP(-${pv.estimatedSpCost}SP)`
          : `-${pv.estimatedSpCost}SP`;
      lineRay = `[RAYCAST] Dir: ${pv.direction} | Steps: ${pv.pathTiles.length} | Target: ${targetStr} | CoverBlock: ${blockStr} | SP: ${spStr}`;
    }
  } else if (actor.isMoving && actor.moveTarget !== null) {
    const moveTag =
      actor.moveKind === 'bounce'
        ? 'CLASH BOUNCE'
        : actor.moveKind === 'step_cancel'
          ? 'STEP-CANCEL GLIDE [IMMUNE]'
          : 'LOCKED DASH';
    lineRay = `[RAYCAST] ${moveTag} → Dir: ${actor.moveDir ?? actor.facing} | Target: (${Math.floor(actor.moveTarget.x)},${Math.floor(actor.moveTarget.y)}) | Progress: ${actor.moveElapsedTicks}/${actor.moveDurationTicks}T`;
  }

  const weaponStepCancelTag = actor.attackStepCancelOpen ? 'OPEN' : 'CLOSED';
  const refundTag = actor.attackRefunded ? 'YES' : 'NO';
  const totalHitCells = actor.attackActiveTiles.length + actor.attackBlockedTiles.length;
  const lineWeapon =
    actor.attackPhase !== 'none'
      ? `[WEAPON] ${actor.weaponName}(${actor.weaponId}) | Phase: ${actor.attackPhase.toUpperCase()} (${actor.attackPhaseTick}/${actor.attackPhaseTotalTicks}T, Total ${actor.attackTick}/${actor.attackTotalTicks}T) | Dir: ${actor.attackDir ?? actor.facing} | Cells: ${actor.attackActiveTiles.length}/${totalHitCells} | Paid: ${actor.attackSpPaid}SP (Refund:${refundTag}) | StepCancel: ${weaponStepCancelTag}`
      : actor.attackCooldownTicks > 0
        ? `[WEAPON] ${actor.weaponName}(${actor.weaponId}) | Phase: COOLDOWN (${actor.attackCooldownTicks}/${actor.attackCooldownTotalTicks}T) | StepCancel: CLOSED`
        : `[WEAPON] ${actor.weaponName}(${actor.weaponId}) | Phase: IDLE | StepCancel: CLOSED`;

  const slotKeyNames = ['Q', 'W', 'E', 'R'];
  const slotSummary = actor.skillSlots
    .map((slot) => {
      const key = slotKeyNames[slot.slotIndex] ?? `S${slot.slotIndex}`;
      const cdStr =
        slot.cooldownTicks > 0
          ? slot.skillId === 'coinShuriken'
            ? actor.shurikenJamStrikes > 0
              ? `JAM#${actor.shurikenJamStrikes} ${slot.cooldownTicks}T`
              : `GAP ${slot.cooldownTicks}T`
            : slot.skillId === 'steel' && slot.cooldownTotalTicks <= 6
              ? `GAP ${slot.cooldownTicks}T`
              : `CD ${slot.cooldownTicks}T`
          : 'READY';
      return `${key}:${slot.skillId}(${cdStr})`;
    })
    .join(' | ');
  const castStr =
    actor.skillCastPhase === 'startup' && actor.skillCastId !== null
      ? `${actor.skillCastId.toUpperCase()} STARTUP ${actor.skillCastTick}/${actor.skillCastTotalTicks}T [INVULN]`
      : actor.skillCastPhase === 'holding' && actor.skillCastId !== null
        ? `${actor.skillCastId.toUpperCase()} HOLDING ${actor.skillCastTick}/${actor.skillCastTotalTicks > 0 ? `${actor.skillCastTotalTicks}T` : 'INF'} [VULN]`
        : 'IDLE';
  const buffStr =
    actor.steelBuffTicks > 0
      ? `ACTIVE ${actor.steelBuffTicks}/${actor.steelBuffTotalTicks}T (-50%)`
      : 'OFF';
  const lineSkill = `[SKILL] Cast: ${castStr} | SteelBuff: ${buffStr} | Slots: ${slotSummary}`;

  const queuedStr =
    actor.queuedSecondAction === null
      ? 'NONE'
      : actor.queuedSecondAction.kind === 'skill'
        ? `skill:${actor.queuedSecondAction.skillId}(S${actor.queuedSecondAction.slotIndex})`
        : actor.queuedSecondAction.kind === 'item'
          ? `item:${actor.queuedSecondAction.itemId}(I${actor.queuedSecondAction.slotIndex})`
          : `weapon:${actor.weaponId}`;
  const scTargetStr = actor.stepCancelTarget
    ? `(${actor.stepCancelTarget.x},${actor.stepCancelTarget.y})`
    : '-';
  const scPhaseTag =
    actor.stepCancelPhase === 'transit'
      ? 'TRANSIT [IMMUNE]'
      : actor.stepCancelPhase === 'link_gap'
        ? 'LINK_GAP [VULN]'
        : actor.stepCancelPhase === 'landing_gap'
          ? 'LANDING_GAP [VULN]'
          : 'IDLE';
  const postStr =
    actor.stepCancelPostInvulnTicks > 0
      ? ` | PostInvuln: ${actor.stepCancelPostActionKind === 'item' ? `ITEM(${actor.stepCancelPostItemId})` : 'STEEL'} ${actor.stepCancelPostInvulnTicks}T(M:${actor.stepCancelPostMovesLeft}/${actor.stepCancelPostMovesMax})`
      : '';
  const returnStr = actor.stepCancelReturnToOrigin
    ? ` | ReturnOrigin: ${actor.stepCancelOriginTile ? `(${actor.stepCancelOriginTile.x},${actor.stepCancelOriginTile.y})` : 'ARMED'}`
    : '';
  const lineStepCancel = `[STEPCANCEL] Phase: ${scPhaseTag} | Kind: ${actor.stepCancelKind} | Gap: ${actor.stepCancelTimerTicks}T | Win: ${actor.stepCancelWindowTicks}T | 2nd: ${queuedStr} | Target: ${scTargetStr}${postStr}${returnStr}`;

  const projSummary =
    snapshot.projectiles.length > 0
      ? snapshot.projectiles
          .slice(0, 3)
          .map(
            (p) =>
              `${p.id}(${p.team[0]?.toUpperCase() ?? '?'}:${p.dir}${p.deflectedCount > 0 ? ` DEF×${p.deflectedCount}` : ''} ${p.traveledTiles.toFixed(1)}/${p.maxRangeTiles > 0 ? p.maxRangeTiles : 'INF'})`,
          )
          .join(', ')
      : 'NONE';
  const lineProj = `[PROJ] Active: ${snapshot.projectiles.length} (${projSummary}) | Coins: ${actor.coins} (Cost:${snapshot.coinCostEnabled ? 'ON' : 'FREE'}) | ShurikenJam: ${actor.shurikenJamStrikes}`;

  const mapBags = snapshot.coinPickups.filter((p) => p.kind === 'center' || p.kind === 'wing');
  const activeMapBags = mapBags.filter((p) => p.active).length;
  const mapBagSummary =
    mapBags.length > 0
      ? mapBags
          .map((p) => `${p.id}:${p.active ? `+${p.coins}` : `CD ${p.respawnTicks}T`}`)
          .join(', ')
      : 'NONE';
  const killDrops = snapshot.coinPickups.filter((p) => p.kind === 'kill_drop' && p.active);
  const dropSummary =
    killDrops.length > 0
      ? ` (${killDrops
          .slice(0, 3)
          .map(
            (d) =>
              `${d.id}:+${d.coins}${d.eligibleTeam ? `[${d.eligibleTeam[0]?.toUpperCase()}]` : ''} ${d.despawnTicks}T`,
          )
          .join(', ')})`
      : '';
  const lineEconomy = `[ECONOMY] Cost: ${snapshot.coinCostEnabled ? 'ON' : 'FREE'} | Coins: ${actor.coins} | MapBags: ${activeMapBags}/${mapBags.length} (${mapBagSummary}) | Drops: ${killDrops.length}${dropSummary}`;

  const itemSlotsSummary = actor.itemSlots
    .map((s) => `[${s.slotIndex + 1}]${s.itemId}:${s.count}/${s.maxCount}`)
    .join(' ');
  const itemTotalCount = actor.itemSlots.reduce((sum, s) => sum + s.count, 0);
  const itemCastStr =
    actor.itemCastPhase === 'startup' && actor.itemCastId !== null
      ? `${actor.itemCastId.toUpperCase()} ${actor.itemCastTick}/${actor.itemCastTotalTicks}T [INVULN]`
      : 'IDLE';
  const itemCdStr =
    actor.itemSharedCooldownTicks > 0
      ? `CD ${actor.itemSharedCooldownTicks}/${actor.itemSharedCooldownTotalTicks}T`
      : 'READY';
  const lineItem = `[ITEM] Cast: ${itemCastStr} | Shared: ${itemCdStr} | Bag: ${itemTotalCount} (${itemSlotsSummary || 'EMPTY'}) | SacredWater: ${actor.infiniteSpTicks}T(≤${spCapLabel}格)`;

  const aiLines =
    snapshot.bots.length === 0
      ? ['[AI] Inactive (點擊頂部「AI」或 [F4] 切換藍忍為 AI·初忍 / 中忍 / 上忍)']
      : snapshot.bots.map((bot) => {
          const targetPart =
            bot.targetFighterId !== null
              ? `${bot.targetFighterId}${bot.targetTile ? `@(${bot.targetTile.x},${bot.targetTile.y})` : ''}`
              : bot.targetTile
                ? `(${bot.targetTile.x},${bot.targetTile.y})`
                : '-';
          const topPart =
            bot.topUtilities.length > 0
              ? bot.topUtilities.map((u) => `${u.state}:${u.score.toFixed(0)}`).join(', ')
              : '-';
          const threatPart = bot.reactionThreat ? ` | Threat:${bot.reactionThreat}` : '';
          return `[AI] ${bot.fighterId}[${bot.difficulty.toUpperCase()}] ${bot.state} | Target:${targetPart} | Plan:${bot.stepCancelPlan} | Path:${bot.plannedPath.length} | Top:${topPart} | In:${bot.lastInputSummary}${threatPart}`;
        });

  const matchClock =
    snapshot.match.mode === 'tdm_3v3'
      ? snapshot.match.phase === 'overtime'
        ? `OT ${formatTicksAsClock(snapshot.match.overtimeRemainingTicks, sim.tickRate)}`
        : snapshot.match.phase === 'ended'
          ? `ENDED(${snapshot.match.winner ?? '-'})`
          : formatTicksAsClock(snapshot.match.remainingTicks, sim.tickRate)
      : 'ENDLESS';
  const totalFighters = (actor ? 1 : 0) + snapshot.otherFighters.length;
  const lineMatch = `[MATCH] Mode: ${snapshot.match.mode.toUpperCase()} | Phase: ${snapshot.match.phase.toUpperCase()} | Score: R ${snapshot.teamKills.red} - B ${snapshot.teamKills.blue} (Target:${snapshot.match.targetKills}) | Clock: ${matchClock} | Fighters: ${totalFighters} (Bots:${snapshot.bots.length}) | Seed: ${formatRngSeedHex(snapshot.rngSeed)}`;

  return [
    lineSim,
    lineActor,
    lineHitbox,
    lineInput,
    lineRay,
    lineWeapon,
    lineSkill,
    lineStepCancel,
    lineProj,
    lineEconomy,
    lineItem,
    ...aiLines,
    lineMatch,
  ];
}
