import type { WorldSnapshot } from '../types/sim.js';

const FNV_OFFSET_BASIS = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

class DeterministicFnv1aHasher {
  private hash = FNV_OFFSET_BASIS;
  private readonly floatBuf = new ArrayBuffer(8);
  private readonly floatView = new DataView(this.floatBuf);
  private readonly floatBytes = new Uint8Array(this.floatBuf);

  writeUint8(byte: number): void {
    this.hash ^= byte & 0xff;
    this.hash = Math.imul(this.hash, FNV_PRIME) >>> 0;
  }

  writeInt32(value: number): void {
    const v = value | 0;
    this.writeUint8((v >>> 24) & 0xff);
    this.writeUint8((v >>> 16) & 0xff);
    this.writeUint8((v >>> 8) & 0xff);
    this.writeUint8(v & 0xff);
  }

  writeFloat64(value: number): void {
    const normalized = Object.is(value, -0) ? 0 : value;
    this.floatView.setFloat64(0, normalized, false);
    for (let i = 0; i < 8; i += 1) {
      this.writeUint8(this.floatBytes[i] ?? 0);
    }
  }

  writeBool(value: boolean): void {
    this.writeUint8(value ? 1 : 0);
  }

  writeString(value: string): void {
    this.writeInt32(value.length);
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      this.writeUint8((code >>> 8) & 0xff);
      this.writeUint8(code & 0xff);
    }
  }

  digestHex(): string {
    return this.hash.toString(16).padStart(8, '0');
  }
}

/**
 * Computes a deterministic 32-bit FNV-1a hex hash over the canonical world state,
 * encoding IEEE-754 float64 bits directly so even 1-ULP divergence is detected.
 */
export function computeWorldStateHash(snapshot: WorldSnapshot): string {
  const hasher = new DeterministicFnv1aHasher();

  hasher.writeInt32(snapshot.tick);
  hasher.writeInt32(snapshot.tickRate);
  hasher.writeString(snapshot.mapId);
  hasher.writeInt32(snapshot.rngState | 0);
  hasher.writeBool(snapshot.coinCostEnabled);
  hasher.writeInt32(snapshot.nextProjectileSeq);
  hasher.writeInt32(snapshot.nextCoinDropSeq);
  hasher.writeInt32(snapshot.teamKills.red);
  hasher.writeInt32(snapshot.teamKills.blue);
  hasher.writeString(snapshot.match.mode);
  hasher.writeString(snapshot.match.phase);
  hasher.writeInt32(snapshot.match.targetKills);
  hasher.writeInt32(snapshot.match.elapsedTicks);
  hasher.writeInt32(snapshot.match.remainingTicks);
  hasher.writeInt32(snapshot.match.overtimeRemainingTicks);
  hasher.writeString(snapshot.match.winner ?? '');
  hasher.writeString(snapshot.match.endReason);
  hasher.writeInt32(snapshot.match.endedAtTick ?? -1);

  const sortedFighters = [...snapshot.fighters].sort((a, b) => a.id.localeCompare(b.id));
  hasher.writeInt32(sortedFighters.length);

  for (const f of sortedFighters) {
    hasher.writeString(f.id);
    hasher.writeString(f.team);
    hasher.writeString(f.facing);
    hasher.writeFloat64(f.x);
    hasher.writeFloat64(f.y);
    hasher.writeFloat64(f.vx);
    hasher.writeFloat64(f.vy);
    hasher.writeFloat64(f.radius);
    hasher.writeFloat64(f.hp);
    hasher.writeFloat64(f.sp);
    hasher.writeFloat64(f.soul);
    hasher.writeInt32(f.coins);
    hasher.writeBool(f.lowSpWarning);
    hasher.writeInt32(f.infiniteSpTicks);
    hasher.writeString(f.weaponId);
    hasher.writeString(f.attackWeaponId ?? '');
    hasher.writeString(f.attackPhase);
    hasher.writeString(f.attackDir ?? '');
    hasher.writeInt32(f.attackTick);
    hasher.writeInt32(f.attackTotalTicks);
    hasher.writeFloat64(f.attackSpPaid);
    hasher.writeBool(f.attackRefunded);
    hasher.writeBool(f.attackStepCancelOpen);
    hasher.writeInt32(f.attackHitTargetIds.length);
    for (const hitId of f.attackHitTargetIds) {
      hasher.writeString(hitId);
    }
    hasher.writeInt32(f.attackCooldownTicks);
    hasher.writeInt32(f.attackCooldownTotalTicks);
    hasher.writeInt32(f.skillSlots.length);
    for (const slot of f.skillSlots) {
      hasher.writeInt32(slot.slotIndex);
      hasher.writeString(slot.skillId);
      hasher.writeInt32(slot.cooldownTicks);
      hasher.writeInt32(slot.cooldownTotalTicks);
    }
    hasher.writeString(f.skillCastPhase);
    hasher.writeInt32(f.skillCastSlotIndex ?? -1);
    hasher.writeString(f.skillCastId ?? '');
    hasher.writeInt32(f.skillCastTick);
    hasher.writeInt32(f.skillCastTotalTicks);
    hasher.writeFloat64(f.skillCastSpPaid);
    hasher.writeInt32(f.itemSlots.length);
    for (const slot of f.itemSlots) {
      hasher.writeInt32(slot.slotIndex);
      hasher.writeString(slot.itemId);
      hasher.writeInt32(slot.count);
      hasher.writeInt32(slot.maxCount);
    }
    hasher.writeString(f.itemCastPhase);
    hasher.writeInt32(f.itemCastSlotIndex ?? -1);
    hasher.writeString(f.itemCastId ?? '');
    hasher.writeInt32(f.itemCastTick);
    hasher.writeInt32(f.itemCastTotalTicks);
    hasher.writeBool(f.itemCastEffectApplied);
    hasher.writeFloat64(f.itemCastAppliedHeal);
    hasher.writeInt32(f.itemCastAppliedInfSp);
    hasher.writeInt32(f.itemSharedCooldownTicks);
    hasher.writeInt32(f.itemSharedCooldownTotalTicks);
    hasher.writeInt32(f.steelBuffTicks);
    hasher.writeInt32(f.steelBuffTotalTicks);
    hasher.writeInt32(f.shurikenJamStrikes);
    hasher.writeString(f.shurikenThrowBufferedDir ?? '');
    hasher.writeString(f.stepCancelPhase);
    hasher.writeString(f.stepCancelKind);
    hasher.writeInt32(f.stepCancelTimerTicks);
    hasher.writeInt32(f.stepCancelWindowTicks);
    hasher.writeBool(f.stepCancelTarget !== null);
    hasher.writeInt32(f.stepCancelTarget?.x ?? 0);
    hasher.writeInt32(f.stepCancelTarget?.y ?? 0);
    hasher.writeBool(f.stepCancelOriginTile !== null);
    hasher.writeInt32(f.stepCancelOriginTile?.x ?? 0);
    hasher.writeInt32(f.stepCancelOriginTile?.y ?? 0);
    hasher.writeBool(f.stepCancelReturnToOrigin);
    hasher.writeBool(f.queuedSecondAction !== null);
    if (f.queuedSecondAction !== null) {
      hasher.writeString(f.queuedSecondAction.kind);
      hasher.writeFloat64(f.queuedSecondAction.spPaid);
      if (f.queuedSecondAction.kind === 'skill') {
        hasher.writeInt32(f.queuedSecondAction.slotIndex);
        hasher.writeString(f.queuedSecondAction.skillId);
        hasher.writeInt32(f.queuedSecondAction.coinPaid);
      } else if (f.queuedSecondAction.kind === 'item') {
        hasher.writeInt32(f.queuedSecondAction.slotIndex);
        hasher.writeString(f.queuedSecondAction.itemId);
      } else {
        hasher.writeString(f.queuedSecondAction.facing ?? '');
      }
    }
    hasher.writeInt32(f.stepCancelPostInvulnTicks);
    hasher.writeInt32(f.stepCancelPostInvulnTotalTicks);
    hasher.writeString(f.stepCancelPostActionKind);
    hasher.writeString(f.stepCancelPostItemId ?? '');
    hasher.writeInt32(f.stepCancelPostSlotIndex ?? -1);
    hasher.writeInt32(f.stepCancelPostMovesLeft);
    hasher.writeInt32(f.stepCancelPostMovesMax);
    hasher.writeBool(f.isMoving);
    hasher.writeString(f.moveKind);
    hasher.writeInt32(f.moveStartTick);
    hasher.writeString(f.moveDir ?? '');
    hasher.writeBool(f.moveStartX !== null);
    hasher.writeFloat64(f.moveStartX ?? 0);
    hasher.writeBool(f.moveStartY !== null);
    hasher.writeFloat64(f.moveStartY ?? 0);
    hasher.writeBool(f.moveTargetX !== null);
    hasher.writeFloat64(f.moveTargetX ?? 0);
    hasher.writeBool(f.moveTargetY !== null);
    hasher.writeFloat64(f.moveTargetY ?? 0);
    hasher.writeInt32(f.moveElapsedTicks);
    hasher.writeInt32(f.moveDurationTicks);
    hasher.writeFloat64(f.moveSpCostTotal);
    hasher.writeFloat64(f.moveSpSpent);
    hasher.writeBool(f.isHoldingDeadzone);
    hasher.writeString(f.chargePhase);
    hasher.writeInt32(f.chargeHoldTicks);
    hasher.writeInt32(f.staggerTicks);
    hasher.writeString(f.staggerReason);
    hasher.writeInt32(f.invulnerableTicks);
    hasher.writeInt32(f.respawnTicks);
    hasher.writeString(f.respawnReason);
    hasher.writeInt32(f.kills);
    hasher.writeInt32(f.deaths);
    hasher.writeFloat64(f.damageDealt);
    hasher.writeFloat64(f.damageTaken);
    hasher.writeInt32(f.deflects);
    hasher.writeInt32(f.itemsUsed);
    hasher.writeInt32(f.coinsCollected);
  }

  const sortedProjectiles = [...snapshot.projectiles].sort((a, b) => a.id.localeCompare(b.id));
  hasher.writeInt32(sortedProjectiles.length);
  for (const p of sortedProjectiles) {
    hasher.writeString(p.id);
    hasher.writeString(p.kind);
    hasher.writeString(p.ownerId);
    hasher.writeString(p.team);
    hasher.writeString(p.dir);
    hasher.writeFloat64(p.x);
    hasher.writeFloat64(p.y);
    hasher.writeFloat64(p.vx);
    hasher.writeFloat64(p.vy);
    hasher.writeFloat64(p.radius);
    hasher.writeFloat64(p.damage);
    hasher.writeFloat64(p.traveledTiles);
    hasher.writeFloat64(p.maxRangeTiles);
    hasher.writeInt32(p.spawnTick);
    hasher.writeInt32(p.deflectedCount);
  }

  const sortedPickups = [...snapshot.coinPickups].sort((a, b) => a.id.localeCompare(b.id));
  hasher.writeInt32(sortedPickups.length);
  for (const c of sortedPickups) {
    hasher.writeString(c.id);
    hasher.writeString(c.kind);
    hasher.writeInt32(c.tile.x);
    hasher.writeInt32(c.tile.y);
    hasher.writeFloat64(c.x);
    hasher.writeFloat64(c.y);
    hasher.writeFloat64(c.radius);
    hasher.writeInt32(c.coins);
    hasher.writeBool(c.active);
    hasher.writeInt32(c.respawnTicks);
    hasher.writeInt32(c.respawnTotalTicks);
    hasher.writeInt32(c.despawnTicks);
    hasher.writeInt32(c.despawnTotalTicks);
    hasher.writeInt32(c.spawnTick);
    hasher.writeString(c.droppedById ?? '');
    hasher.writeString(c.eligibleTeam ?? '');
  }

  return hasher.digestHex();
}
