import {
  canAffordSkillCast,
  canAffordSkillCoins,
  canAffordWeaponAttack,
  computeMoveSpBudget,
  formatQueuedActionLabel,
  formatStepCancelComboLabel,
  formatTicksAsClock,
  type FighterState,
  type GameConfigBundle,
  type MatchState,
  type TeamId,
} from '@shinobi-clash/shared-sim';

interface ActiveBuffPill {
  cls: string;
  text: string;
}

/**
 * Drives the Layout-B Bottom Combat Dock outside the playable arena canvas:
 * - 0% map obstruction across the entire 21×15 grid
 * - Real-time 體 (HP) / 技 (SP) / 魂 (Soul) gauges, coins, and SP reach budget
 * - Toggles `body.is-dragging` during active canvas drags so North/South overshoot
 *   never accidentally triggers clicks or hover traps on top/bottom HUD bars
 */
export class ResourceHud {
  private readonly config: GameConfigBundle;
  private readonly barEl: HTMLElement | null;
  private readonly hpValEl: HTMLElement | null;
  private readonly hpFillEl: HTMLElement | null;
  private readonly spValEl: HTMLElement | null;
  private readonly spFillEl: HTMLElement | null;
  private readonly spWarnTickEl: HTMLElement | null;
  private readonly soulValEl: HTMLElement | null;
  private readonly soulFillEl: HTMLElement | null;
  private readonly coinCardEl: HTMLElement | null;
  private readonly coinLabelEl: HTMLElement | null;
  private readonly coinsValEl: HTMLElement | null;
  private readonly buffBarEl: HTMLElement | null;
  private readonly redScoreEl: HTMLElement | null;
  private readonly blueScoreEl: HTMLElement | null;
  private readonly redTargetEl: HTMLElement | null;
  private readonly blueTargetEl: HTMLElement | null;
  private readonly redAliveEl: HTMLElement | null;
  private readonly blueAliveEl: HTMLElement | null;
  private readonly matchTimerEl: HTMLElement | null;
  private readonly weaponBadgeEl: HTMLElement | null;
  private readonly weaponNameEl: HTMLElement | null;
  private readonly weaponCdFillEl: HTMLElement | null;
  private readonly skillSlotEls: Array<HTMLButtonElement | null>;
  private readonly skillKeyEls: Array<HTMLElement | null>;
  private readonly skillNameEls: Array<HTMLElement | null>;
  private readonly skillCdFillEls: Array<HTMLElement | null>;
  private readonly itemSlotEls: Array<HTMLButtonElement | null>;
  private readonly itemNameEls: Array<HTMLElement | null>;
  private readonly itemQtyEls: Array<HTMLElement | null>;
  private readonly itemCdFillEls: Array<HTMLElement | null>;
  private lastBuffSignature = '';

  constructor(config: GameConfigBundle) {
    this.config = config;
    const hasDocument = typeof document !== 'undefined';
    this.barEl = hasDocument ? document.getElementById('combat-hud') : null;
    this.hpValEl = hasDocument ? document.getElementById('hud-hp-val') : null;
    this.hpFillEl = hasDocument ? document.getElementById('hud-hp-fill') : null;
    this.spValEl = hasDocument ? document.getElementById('hud-sp-val') : null;
    this.spFillEl = hasDocument ? document.getElementById('hud-sp-fill') : null;
    this.spWarnTickEl = hasDocument ? document.getElementById('hud-sp-warn-tick') : null;
    this.soulValEl = hasDocument ? document.getElementById('hud-soul-val') : null;
    this.soulFillEl = hasDocument ? document.getElementById('hud-soul-fill') : null;
    this.coinCardEl = hasDocument ? document.getElementById('hud-coin-card') : null;
    this.coinLabelEl = hasDocument ? document.getElementById('hud-coin-label') : null;
    this.coinsValEl = hasDocument ? document.getElementById('hud-coins-val') : null;
    this.buffBarEl = hasDocument ? document.getElementById('hud-buff-bar') : null;
    this.redScoreEl = hasDocument ? document.getElementById('hud-red-score') : null;
    this.blueScoreEl = hasDocument ? document.getElementById('hud-blue-score') : null;
    this.redTargetEl = hasDocument ? document.getElementById('hud-red-target') : null;
    this.blueTargetEl = hasDocument ? document.getElementById('hud-blue-target') : null;
    this.redAliveEl = hasDocument ? document.getElementById('hud-red-alive') : null;
    this.blueAliveEl = hasDocument ? document.getElementById('hud-blue-alive') : null;
    this.matchTimerEl = hasDocument ? document.getElementById('hud-match-timer') : null;
    this.weaponBadgeEl = hasDocument ? document.getElementById('hud-weapon-badge') : null;
    this.weaponNameEl = hasDocument ? document.getElementById('hud-weapon-name') : null;
    this.weaponCdFillEl = hasDocument ? document.getElementById('hud-weapon-cd-fill') : null;
    this.skillSlotEls = [0, 1].map((idx) =>
      hasDocument
        ? (document.getElementById(`hud-skill-slot-${idx}`) as HTMLButtonElement | null)
        : null,
    );
    this.skillKeyEls = [0, 1].map((idx) =>
      hasDocument ? document.getElementById(`hud-skill-key-${idx}`) : null,
    );
    this.skillNameEls = [0, 1].map((idx) =>
      hasDocument ? document.getElementById(`hud-skill-name-${idx}`) : null,
    );
    this.skillCdFillEls = [0, 1].map((idx) =>
      hasDocument ? document.getElementById(`hud-skill-cd-fill-${idx}`) : null,
    );
    this.itemSlotEls = [0, 1, 2].map((idx) =>
      hasDocument
        ? (document.getElementById(`hud-item-slot-${idx}`) as HTMLButtonElement | null)
        : null,
    );
    this.itemNameEls = [0, 1, 2].map((idx) =>
      hasDocument ? document.getElementById(`hud-item-name-${idx}`) : null,
    );
    this.itemQtyEls = [0, 1, 2].map((idx) =>
      hasDocument ? document.getElementById(`hud-item-qty-${idx}`) : null,
    );
    this.itemCdFillEls = [0, 1, 2].map((idx) =>
      hasDocument ? document.getElementById(`hud-item-cd-fill-${idx}`) : null,
    );

    if (this.spWarnTickEl) {
      const pct = Math.round(config.balance.fighter.lowSpWarningRatio * 100);
      this.spWarnTickEl.style.left = `${pct}%`;
    }
  }

  bindSkillSlots(handler: (slotIndex: number) => void): () => void {
    const unbinds: Array<() => void> = [];
    this.skillSlotEls.forEach((btn, idx) => {
      if (!btn) return;
      const onClick = () => {
        handler(idx);
        btn.blur();
      };
      btn.addEventListener('click', onClick);
      unbinds.push(() => btn.removeEventListener('click', onClick));
    });
    return () => {
      for (const unbind of unbinds) {
        unbind();
      }
    };
  }

  bindItemSlots(handler: (slotIndex: number) => void): () => void {
    const unbinds: Array<() => void> = [];
    this.itemSlotEls.forEach((btn, idx) => {
      if (!btn) return;
      const onClick = () => {
        handler(idx);
        btn.blur();
      };
      btn.addEventListener('click', onClick);
      unbinds.push(() => btn.removeEventListener('click', onClick));
    });
    return () => {
      for (const unbind of unbinds) {
        unbind();
      }
    };
  }

  setDragging(isDragging: boolean): void {
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('is-dragging', isDragging);
    }
  }

  render(
    fighter: FighterState | undefined,
    timeMs: number,
    isDragging = false,
    teamKills?: Record<TeamId, number>,
    coinCostEnabled = this.config.balance.economy.coinCostEnabled,
    matchState?: MatchState,
    allFighters?: readonly FighterState[],
  ): void {
    this.setDragging(isDragging);
    if (teamKills) {
      if (this.redScoreEl) {
        this.redScoreEl.textContent = String(teamKills.red).padStart(2, '0');
      }
      if (this.blueScoreEl) {
        this.blueScoreEl.textContent = String(teamKills.blue).padStart(2, '0');
      }
    }
    if (matchState) {
      const isTdm = matchState.mode === 'tdm_3v3';
      const targetText = isTdm ? `/${matchState.targetKills}` : '';
      if (this.redTargetEl) {
        this.redTargetEl.textContent = targetText;
        this.redTargetEl.style.display = isTdm ? 'inline' : 'none';
      }
      if (this.blueTargetEl) {
        this.blueTargetEl.textContent = targetText;
        this.blueTargetEl.style.display = isTdm ? 'inline' : 'none';
      }
      if (this.matchTimerEl) {
        const isOvertime = matchState.phase === 'overtime';
        const isUrgent =
          isTdm &&
          matchState.phase === 'playing' &&
          matchState.remainingTicks <= this.config.balance.tickRate * 30;
        this.matchTimerEl.classList.toggle('overtime', isOvertime);
        this.matchTimerEl.classList.toggle('urgent', isUrgent);
        if (!isTdm) {
          this.matchTimerEl.textContent = '1v1 沙盒';
        } else if (matchState.phase === 'ended') {
          this.matchTimerEl.textContent = '終場';
        } else if (isOvertime) {
          this.matchTimerEl.textContent = `驟死 ${formatTicksAsClock(matchState.overtimeRemainingTicks, this.config.balance.tickRate)}`;
        } else {
          this.matchTimerEl.textContent = formatTicksAsClock(
            matchState.remainingTicks,
            this.config.balance.tickRate,
          );
        }
      }
    }
    if (allFighters && this.redAliveEl && this.blueAliveEl) {
      const renderDots = (el: HTMLElement, team: TeamId) => {
        const members = allFighters
          .filter((f) => f.team === team)
          .sort((a, b) => a.id.localeCompare(b.id));
        if (members.length <= 1) {
          el.style.display = 'none';
          return;
        }
        el.style.display = 'inline-flex';
        const html = members
          .map((m) => {
            const stateCls =
              m.respawnTicks > 0
                ? m.respawnReason === 'kill'
                  ? 'dead'
                  : 'scatter'
                : 'alive';
            return `<span class="alive-dot ${team} ${stateCls}" title="${m.id}"></span>`;
          })
          .join('');
        if (el.dataset.sig !== html) {
          el.dataset.sig = html;
          el.innerHTML = html;
        }
      };
      renderDots(this.redAliveEl, 'red');
      renderDots(this.blueAliveEl, 'blue');
    }
    if (!fighter || !this.barEl) return;

    const fighterCfg = this.config.balance.fighter;
    const hpRatio = Math.max(0, Math.min(1, fighter.hp / fighterCfg.maxHp));
    const spRatio = Math.max(0, Math.min(1, fighter.sp / fighterCfg.maxSp));
    const soulRatio = Math.max(0, Math.min(1, fighter.soul / fighterCfg.maxSoul));
    const budget = computeMoveSpBudget(fighter.sp, fighter.infiniteSpTicks, fighterCfg);
    const pulse = 0.55 + 0.45 * Math.sin(timeMs * 0.014);
    const isVanished = fighter.respawnTicks > 0;
    const isStaggered = !isVanished && fighter.staggerTicks > 0;
    const isCharging = !isVanished && fighter.chargePhase === 'charging';
    const isSteelCasting =
      !isVanished &&
      ((fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'steel') ||
        (fighter.stepCancelPostInvulnTicks > 0 && fighter.stepCancelPostActionKind === 'skill'));
    const isSteelActive = !isVanished && fighter.steelBuffTicks > 0;
    const isStepCancelTransit = !isVanished && fighter.stepCancelPhase === 'transit';

    this.barEl.classList.toggle('vanished', isVanished);
    this.barEl.classList.toggle('staggered', isStaggered);
    this.barEl.classList.toggle('step-cancel', !isStaggered && isStepCancelTransit);
    this.barEl.classList.toggle('charging', !isStaggered && !isStepCancelTransit && isCharging);
    this.barEl.classList.toggle(
      'steel-active',
      !isVanished && !isStaggered && !isStepCancelTransit && (isSteelCasting || isSteelActive),
    );
    this.barEl.classList.toggle(
      'infinite-sp',
      !isVanished && !isStaggered && !isSteelCasting && !isSteelActive && fighter.infiniteSpTicks > 0,
    );
    this.barEl.classList.toggle(
      'low-sp',
      !isVanished && !isStaggered && !isCharging && fighter.infiniteSpTicks === 0 && fighter.lowSpWarning,
    );

    if (this.hpValEl) {
      this.hpValEl.textContent = `${Math.round(fighter.hp)} / ${fighterCfg.maxHp}`;
    }
    if (this.hpFillEl) {
      this.hpFillEl.style.width = `${(hpRatio * 100).toFixed(1)}%`;
      this.hpFillEl.style.backgroundColor =
        hpRatio > 0.5 ? '#22c55e' : hpRatio > 0.25 ? '#f59e0b' : '#ef4444';
    }

    if (this.spValEl) {
      this.spValEl.textContent = `${Math.round(fighter.sp)} / ${fighterCfg.maxSp}`;
    }
    if (this.spFillEl) {
      this.spFillEl.style.width = `${(spRatio * 100).toFixed(1)}%`;
      this.spFillEl.style.backgroundColor = isStaggered
        ? '#ef4444'
        : isCharging
          ? '#fbbf24'
          : fighter.infiniteSpTicks > 0
            ? '#22d3ee'
            : fighter.lowSpWarning
              ? '#ef4444'
              : '#38bdf8';
      this.spFillEl.style.opacity =
        isStaggered || (!isCharging && fighter.infiniteSpTicks === 0 && fighter.lowSpWarning)
          ? pulse.toFixed(2)
          : '1';
    }

    if (this.soulValEl) {
      this.soulValEl.textContent = `${Math.round(fighter.soul)} / ${fighterCfg.maxSoul}`;
    }
    if (this.soulFillEl) {
      this.soulFillEl.style.width = `${(soulRatio * 100).toFixed(1)}%`;
      this.soulFillEl.style.backgroundColor = '#c084fc';
    }

    if (this.coinsValEl) {
      this.coinsValEl.textContent = String(fighter.coins);
    }
    if (this.coinCardEl) {
      this.coinCardEl.classList.toggle('free-mode', !coinCostEnabled);
      this.coinCardEl.classList.toggle(
        'low-coins',
        coinCostEnabled && fighter.coins < this.config.skills.coinShuriken.coinCost,
      );
    }
    if (this.coinLabelEl) {
      this.coinLabelEl.textContent = coinCostEnabled ? '金幣' : '金幣·免費';
    }

    const equippedWeapon = this.config.weapons[fighter.weaponId];
    const canAffordWeapon = canAffordWeaponAttack(
      fighter.sp,
      fighter.infiniteSpTicks,
      equippedWeapon,
    );

    const isOnCooldown = fighter.attackPhase === 'none' && fighter.attackCooldownTicks > 0;
    const cdRatio =
      isOnCooldown && fighter.attackCooldownTotalTicks > 0
        ? Math.max(0, Math.min(1, fighter.attackCooldownTicks / fighter.attackCooldownTotalTicks))
        : 0;
    const cdSec = (fighter.attackCooldownTicks / this.config.balance.tickRate).toFixed(2);

    if (this.weaponBadgeEl) {
      this.weaponBadgeEl.classList.toggle('katana', fighter.weaponId === 'katana');
      this.weaponBadgeEl.classList.toggle('active', fighter.attackPhase === 'active');
      this.weaponBadgeEl.classList.toggle(
        'no-sp',
        fighter.attackPhase === 'none' && !isOnCooldown && !canAffordWeapon,
      );
    }
    if (this.weaponCdFillEl) {
      this.weaponCdFillEl.style.width = isOnCooldown ? `${(cdRatio * 100).toFixed(1)}%` : '0%';
    }
    if (this.weaponNameEl) {
      this.weaponNameEl.textContent = isOnCooldown
        ? `${equippedWeapon.name} ${cdSec}s`
        : `${equippedWeapon.name} · RMB`;
    }

    // Render active skill slots (Q = Steel, W = Coin Shuriken)
    const steelCfg = this.config.skills.steel;
    const shurikenCfg = this.config.skills.coinShuriken;
    for (let idx = 0; idx < this.skillSlotEls.length; idx += 1) {
      const slotEl = this.skillSlotEls[idx];
      const keyEl = this.skillKeyEls[idx];
      const nameEl = this.skillNameEls[idx];
      const cdFillEl = this.skillCdFillEls[idx];
      const slotState = fighter.skillSlots[idx];
      if (!slotEl || !slotState) continue;

      if (slotState.skillId === 'coinShuriken') {
        const isDrawingThis =
          fighter.skillCastPhase === 'startup' && fighter.skillCastSlotIndex === idx;
        const isHoldingThis =
          fighter.skillCastPhase === 'holding' && fighter.skillCastSlotIndex === idx;
        const isLockedGap = !isDrawingThis && !isHoldingThis && slotState.cooldownTicks > 0;
        const isJammed = isLockedGap && fighter.shurikenJamStrikes > 0;
        const gapRatio =
          isLockedGap && slotState.cooldownTotalTicks > 0
            ? Math.max(0, Math.min(1, slotState.cooldownTicks / slotState.cooldownTotalTicks))
            : isHoldingThis && fighter.skillCastTotalTicks > 0
              ? Math.max(
                  0,
                  Math.min(
                    1,
                    (fighter.skillCastTotalTicks - fighter.skillCastTick + 1) /
                      fighter.skillCastTotalTicks,
                  ),
                )
              : 0;
        const canAffordCoins = canAffordSkillCoins(fighter.coins, coinCostEnabled, shurikenCfg);
        const canAffordSp = canAffordSkillCast(fighter.sp, fighter.infiniteSpTicks, shurikenCfg);
        const isQueuedShuriken =
          fighter.queuedSecondAction?.kind === 'skill' &&
          fighter.queuedSecondAction.slotIndex === idx;

        slotEl.classList.toggle('casting', isDrawingThis);
        slotEl.classList.toggle('holding', isHoldingThis);
        slotEl.classList.toggle('queued', isQueuedShuriken);
        slotEl.classList.toggle('jammed', isJammed && !isQueuedShuriken);
        slotEl.classList.toggle('recast-gap', isLockedGap && !isJammed && !isQueuedShuriken);
        slotEl.classList.toggle(
          'no-sp',
          !isDrawingThis &&
            !isHoldingThis &&
            !isLockedGap &&
            !isQueuedShuriken &&
            (!canAffordCoins || !canAffordSp),
        );
        slotEl.classList.remove('buff-active', 'cooldown');

        if (cdFillEl) {
          cdFillEl.style.height =
            isLockedGap || (isHoldingThis && fighter.skillCastTotalTicks > 0)
              ? `${(gapRatio * 100).toFixed(1)}%`
              : '0%';
        }
        if (keyEl) {
          keyEl.textContent = isHoldingThis
            ? fighter.stepCancelReturnToOrigin
              ? '點丟·彈回原位'
              : '點丟 / 起拖忍走'
            : coinCostEnabled
              ? `W · ${shurikenCfg.coinCost}幣`
              : 'W · 免費';
        }
        if (nameEl) {
          const holdText = fighter.stepCancelReturnToOrigin
            ? '落點持鏢'
            : fighter.skillCastTotalTicks > 0
              ? `持鏢 ${(
                  Math.max(0, fighter.skillCastTotalTicks - fighter.skillCastTick + 1) /
                  this.config.balance.tickRate
                ).toFixed(1)}s`
              : '持鏢待發';
          nameEl.textContent = isQueuedShuriken
            ? isVanished
              ? '遺留觸發'
              : '預約第2動'
            : isDrawingThis
              ? `拿鏢 ${fighter.skillCastTick}/${fighter.skillCastTotalTicks}`
              : isHoldingThis
                ? holdText
                : isJammed
                  ? `警示${fighter.shurikenJamStrikes}/${shurikenCfg.misfireMaxStrikes} ${slotState.cooldownTicks}T`
                  : isLockedGap
                    ? `破綻 ${slotState.cooldownTicks}T`
                    : !canAffordCoins
                      ? '金幣不足'
                      : shurikenCfg.name;
        }
        continue;
      }

      const isCastingThis =
        (fighter.skillCastPhase === 'startup' && fighter.skillCastSlotIndex === idx) ||
        (fighter.stepCancelPostInvulnTicks > 0 &&
          fighter.stepCancelPostActionKind === 'skill' &&
          fighter.stepCancelPostSlotIndex === idx);
      const isZeroCdGap =
        !isCastingThis && steelCfg.cooldownTicks === 0 && slotState.cooldownTicks > 0;
      const slotOnCd =
        !isCastingThis && steelCfg.cooldownTicks > 0 && slotState.cooldownTicks > 0;
      const slotCdRatio =
        slotOnCd && slotState.cooldownTotalTicks > 0
          ? Math.max(0, Math.min(1, slotState.cooldownTicks / slotState.cooldownTotalTicks))
          : 0;
      const slotCdSec = (slotState.cooldownTicks / this.config.balance.tickRate).toFixed(1);
      const canAfford = canAffordSkillCast(fighter.sp, fighter.infiniteSpTicks, steelCfg);

      const isQueuedThis =
        fighter.queuedSecondAction?.kind === 'skill' &&
        fighter.queuedSecondAction.slotIndex === idx;

      slotEl.classList.toggle('casting', isCastingThis);
      slotEl.classList.toggle('queued', isQueuedThis);
      slotEl.classList.toggle('recast-gap', isZeroCdGap && !isQueuedThis);
      slotEl.classList.toggle('buff-active', !isCastingThis && !isZeroCdGap && isSteelActive && !slotOnCd);
      slotEl.classList.toggle('cooldown', slotOnCd);
      slotEl.classList.toggle('no-sp', !isCastingThis && !slotOnCd && !isZeroCdGap && !canAfford && !isQueuedThis);

      if (cdFillEl) {
        cdFillEl.style.height = slotOnCd ? `${(slotCdRatio * 100).toFixed(1)}%` : '0%';
      }
      if (nameEl) {
        const costLabel = `${steelCfg.spCost}SP`;
        nameEl.textContent = isQueuedThis
          ? isVanished
            ? '遺留觸發'
            : '預約第2動'
          : isCastingThis
            ? fighter.stepCancelPostInvulnTicks > 0
              ? `無敵衝 ${fighter.stepCancelPostInvulnTicks}T`
              : `變身 ${fighter.skillCastTick}/${fighter.skillCastTotalTicks}`
            : isZeroCdGap
              ? `空隙 ${slotState.cooldownTicks}T`
              : slotOnCd
                ? `${steelCfg.name} ${slotCdSec}s`
                : `${steelCfg.name} ${costLabel}`;
      }
    }

    // Render active consumable item slots (1 = dango, 2 = onigiri, 3 = sacredWater)
    const itemCdRatio =
      fighter.itemSharedCooldownTicks > 0 && fighter.itemSharedCooldownTotalTicks > 0
        ? Math.max(
            0,
            Math.min(1, fighter.itemSharedCooldownTicks / fighter.itemSharedCooldownTotalTicks),
          )
        : 0;
    for (let idx = 0; idx < this.itemSlotEls.length; idx += 1) {
      const slotEl = this.itemSlotEls[idx];
      const nameEl = this.itemNameEls[idx];
      const qtyEl = this.itemQtyEls[idx];
      const cdFillEl = this.itemCdFillEls[idx];
      const slotState = fighter.itemSlots[idx];
      if (!slotEl || !slotState) continue;

      const itemCfg = this.config.items.catalog[slotState.itemId];
      const isCastingItem =
        (fighter.itemCastPhase === 'startup' && fighter.itemCastSlotIndex === idx) ||
        (fighter.stepCancelPostInvulnTicks > 0 &&
          fighter.stepCancelPostActionKind === 'item' &&
          fighter.stepCancelPostSlotIndex === idx);
      const isQueuedItem =
        fighter.queuedSecondAction?.kind === 'item' &&
        fighter.queuedSecondAction.slotIndex === idx;
      const isOnCd = !isCastingItem && !isQueuedItem && fighter.itemSharedCooldownTicks > 0;
      const isEmpty = !isCastingItem && !isQueuedItem && slotState.count <= 0;

      slotEl.classList.toggle('sacred-water', slotState.itemId === 'sacredWater');
      slotEl.classList.toggle('casting', isCastingItem);
      slotEl.classList.toggle('queued', isQueuedItem);
      slotEl.classList.toggle('cooldown', isOnCd);
      slotEl.classList.toggle('empty', isEmpty);

      if (cdFillEl) {
        cdFillEl.style.height = isOnCd ? `${(itemCdRatio * 100).toFixed(1)}%` : '0%';
      }
      if (nameEl) {
        nameEl.textContent = isQueuedItem
          ? isVanished
            ? '遺留'
            : '預約'
          : isCastingItem
            ? fighter.stepCancelPostInvulnTicks > 0
              ? `衝${fighter.stepCancelPostInvulnTicks}T`
              : `${itemCfg.shortLabel}${fighter.itemCastTick}/${fighter.itemCastTotalTicks}`
            : itemCfg.name;
      }
      if (qtyEl) {
        qtyEl.textContent = isOnCd ? `${fighter.itemSharedCooldownTicks}T` : `×${slotState.count}`;
      }
    }

    const tickRate = this.config.balance.tickRate;

    // Dynamic Buff/Debuff badge bar: completely empty when idle/normal; shows concise timed pills
    // only for real combat states (supports simultaneous stacking like Steel + Infinite SP).
    if (this.buffBarEl) {
      const pills: ActiveBuffPill[] = [];

      if (isVanished) {
        const sec = (fighter.respawnTicks / tickRate).toFixed(1);
        const label = fighter.respawnReason === 'kill' ? '陣亡復活' : '魂飛魄散';
        pills.push({ cls: 'vanish', text: `${label} ${sec}s` });
      }
      if (fighter.queuedSecondAction !== null) {
        const qLabel = formatQueuedActionLabel(
          fighter.queuedSecondAction,
          this.config.skills,
          this.config.weapons,
          fighter.weaponId,
          this.config.items,
        );
        pills.push({
          cls: 'step-queued',
          text: isVanished ? `遺留:${qLabel}` : `預約:${qLabel}`,
        });
      }
      if (!isVanished && fighter.stepCancelPhase === 'transit') {
        const combo =
          formatStepCancelComboLabel(fighter.stepCancelKind, fighter.stepCancelReturnToOrigin) ||
          '忍走';
        pills.push({ cls: 'step-cancel', text: `${combo}免疫` });
      } else if (!isVanished && fighter.stepCancelPhase === 'link_gap') {
        pills.push({ cls: 'step-gap', text: `可拖曳忍走 ${fighter.stepCancelWindowTicks + 1}T` });
      } else if (!isVanished && fighter.stepCancelPhase === 'landing_gap') {
        pills.push({ cls: 'step-gap', text: `落地破綻 ${fighter.stepCancelTimerTicks}T` });
      }
      if (isStaggered) {
        const sec = (fighter.staggerTicks / tickRate).toFixed(1);
        const label =
          fighter.staggerReason === 'intercept'
            ? '攔截僵直'
            : fighter.staggerReason === 'misfire'
              ? '失手自爆'
              : '破氣鎖定';
        pills.push({
          cls: fighter.staggerReason === 'misfire' ? 'misfire' : 'stagger',
          text: `${label} ${sec}s`,
        });
      }
      if (!isVanished && fighter.skillCastPhase === 'startup' && fighter.skillCastId === 'coinShuriken') {
        pills.push({ cls: 'shuriken-cast', text: `拿鏢無敵 ${fighter.skillCastTick}/${fighter.skillCastTotalTicks}` });
      } else if (!isVanished && fighter.skillCastPhase === 'holding' && fighter.skillCastId === 'coinShuriken') {
        const holdLabel = fighter.stepCancelReturnToOrigin
          ? '落點持鏢·丟即回原位'
          : fighter.skillCastTotalTicks > 0
            ? `持鏢待發 ${(
                Math.max(0, fighter.skillCastTotalTicks - fighter.skillCastTick + 1) / tickRate
              ).toFixed(1)}s`
            : '持鏢待發';
        pills.push({ cls: 'shuriken-hold', text: holdLabel });
      }
      if (!isVanished && fighter.shurikenJamStrikes > 0) {
        pills.push({
          cls: 'shuriken-jam',
          text: `錢鏢卡拍 ${fighter.shurikenJamStrikes}/${shurikenCfg.misfireMaxStrikes}`,
        });
      }
      if (!isVanished && fighter.itemCastPhase === 'startup' && fighter.itemCastId !== null) {
        const iName = this.config.items.catalog[fighter.itemCastId]?.name ?? fighter.itemCastId;
        pills.push({
          cls: 'item-cast',
          text: `${iName}保護 ${fighter.itemCastTick}/${fighter.itemCastTotalTicks}`,
        });
      }
      if (fighter.stepCancelPostInvulnTicks > 0) {
        const isItemStage5 =
          fighter.stepCancelPostActionKind === 'item' && fighter.stepCancelPostItemId !== null;
        const postName = isItemStage5
          ? `${this.config.items.catalog[fighter.stepCancelPostItemId!]?.name ?? '道具'}無敵衝`
          : '鋼鐵無敵衝';
        pills.push({
          cls: isItemStage5 ? 'item-cast' : 'steel-cast',
          text: `${postName} ${fighter.stepCancelPostInvulnTicks}T (剩${fighter.stepCancelPostMovesLeft}折)`,
        });
      } else if (isSteelCasting) {
        pills.push({ cls: 'steel-cast', text: '鋼鐵無敵' });
      } else if (fighter.steelBuffTicks > 0) {
        const sec = (fighter.steelBuffTicks / tickRate).toFixed(1);
        const expiring = fighter.steelBuffTicks <= tickRate ? ' expiring' : '';
        pills.push({ cls: `steel${expiring}`, text: `鋼鐵 ${sec}s` });
      }
      if (fighter.infiniteSpTicks > 0) {
        const sec = (fighter.infiniteSpTicks / tickRate).toFixed(1);
        pills.push({ cls: 'infinite', text: `神水免費 ≤${budget.maxTiles}格 ${sec}s` });
      }
      if (isCharging) {
        pills.push({ cls: 'charging', text: '集氣中' });
      }
      if (!isVanished && !isStaggered && fighter.infiniteSpTicks === 0) {
        if (!budget.canMove) {
          pills.push({ cls: 'low-sp', text: '技耗盡' });
        } else if (fighter.lowSpWarning) {
          pills.push({ cls: 'low-sp', text: '低技' });
        }
      }

      const signature = pills.map((p) => `${p.cls}:${p.text}`).join('|');
      if (signature !== this.lastBuffSignature) {
        this.lastBuffSignature = signature;
        this.buffBarEl.innerHTML = '';
        for (const pill of pills) {
          const el = document.createElement('span');
          el.className = `buff-pill ${pill.cls}`;
          el.textContent = pill.text;
          this.buffBarEl.appendChild(el);
        }
      }
    }
  }
}
