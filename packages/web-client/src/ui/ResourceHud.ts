import {
  canAffordWeaponAttack,
  computeMoveSpBudget,
  resolveWeaponAttackFrame,
  type FighterState,
  type GameConfigBundle,
  type TeamId,
} from '@shinobi-clash/shared-sim';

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
  private readonly coinsValEl: HTMLElement | null;
  private readonly statusEl: HTMLElement | null;
  private readonly redScoreEl: HTMLElement | null;
  private readonly blueScoreEl: HTMLElement | null;
  private readonly weaponSlotEl: HTMLButtonElement | null;
  private readonly weaponNameEl: HTMLElement | null;
  private readonly weaponCdFillEl: HTMLElement | null;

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
    this.coinsValEl = hasDocument ? document.getElementById('hud-coins-val') : null;
    this.statusEl = hasDocument ? document.getElementById('hud-sp-status') : null;
    this.redScoreEl = hasDocument ? document.getElementById('hud-red-score') : null;
    this.blueScoreEl = hasDocument ? document.getElementById('hud-blue-score') : null;
    this.weaponSlotEl = hasDocument
      ? (document.getElementById('hud-weapon-slot') as HTMLButtonElement | null)
      : null;
    this.weaponNameEl = hasDocument ? document.getElementById('hud-weapon-name') : null;
    this.weaponCdFillEl = hasDocument ? document.getElementById('hud-weapon-cd-fill') : null;

    if (this.spWarnTickEl) {
      const pct = Math.round(config.balance.fighter.lowSpWarningRatio * 100);
      this.spWarnTickEl.style.left = `${pct}%`;
    }
  }

  bindWeaponToggle(handler: () => void): () => void {
    const btn = this.weaponSlotEl;
    if (!btn) return () => {};
    const onClick = () => {
      handler();
      btn.blur();
    };
    btn.addEventListener('click', onClick);
    return () => {
      btn.removeEventListener('click', onClick);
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
    if (!fighter || !this.barEl) return;

    const fighterCfg = this.config.balance.fighter;
    const chargeCfg = this.config.balance.charge;
    const hpRatio = Math.max(0, Math.min(1, fighter.hp / fighterCfg.maxHp));
    const spRatio = Math.max(0, Math.min(1, fighter.sp / fighterCfg.maxSp));
    const soulRatio = Math.max(0, Math.min(1, fighter.soul / fighterCfg.maxSoul));
    const budget = computeMoveSpBudget(fighter.sp, fighter.infiniteSpTicks, fighterCfg);
    const pulse = 0.55 + 0.45 * Math.sin(timeMs * 0.014);
    const isVanished = fighter.respawnTicks > 0;
    const isBouncing = !isVanished && fighter.isMoving && fighter.moveKind === 'bounce';
    const isStaggered = !isVanished && fighter.staggerTicks > 0;
    const isCharging = !isVanished && fighter.chargePhase === 'charging';
    const isStartup = !isVanished && fighter.chargePhase === 'startup';

    this.barEl.classList.toggle('vanished', isVanished);
    this.barEl.classList.toggle('staggered', isStaggered);
    this.barEl.classList.toggle('charging', !isStaggered && isCharging);
    this.barEl.classList.toggle('infinite-sp', !isVanished && !isStaggered && fighter.infiniteSpTicks > 0);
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

    const equippedWeapon = this.config.weapons[fighter.weaponId];
    const activeWeapon =
      fighter.attackWeaponId !== null ? this.config.weapons[fighter.attackWeaponId] : equippedWeapon;
    const attackFrame =
      fighter.attackPhase !== 'none'
        ? resolveWeaponAttackFrame(activeWeapon, fighter.attackTick)
        : null;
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

    if (this.weaponSlotEl) {
      this.weaponSlotEl.classList.toggle('katana', fighter.weaponId === 'katana');
      this.weaponSlotEl.classList.toggle('startup', fighter.attackPhase === 'startup');
      this.weaponSlotEl.classList.toggle('active', fighter.attackPhase === 'active');
      this.weaponSlotEl.classList.toggle('recovery', fighter.attackPhase === 'recovery');
      this.weaponSlotEl.classList.toggle(
        'cancel-open',
        fighter.attackPhase === 'recovery' && fighter.attackStepCancelOpen,
      );
      this.weaponSlotEl.classList.toggle('cooldown', isOnCooldown);
      this.weaponSlotEl.classList.toggle(
        'no-sp',
        fighter.attackPhase === 'none' && !isOnCooldown && !canAffordWeapon,
      );
    }
    if (this.weaponCdFillEl) {
      this.weaponCdFillEl.style.height = isOnCooldown ? `${(cdRatio * 100).toFixed(1)}%` : '0%';
    }
    if (this.weaponNameEl) {
      const costText = fighter.infiniteSpTicks > 0 ? '免費' : `${equippedWeapon.spCost}SP`;
      this.weaponNameEl.textContent = isOnCooldown
        ? `${equippedWeapon.name} ${cdSec}s`
        : `${equippedWeapon.name} ${costText}`;
    }

    if (this.statusEl) {
      this.statusEl.className = 'hud-status';
      if (isVanished) {
        const sec = (fighter.respawnTicks / this.config.balance.tickRate).toFixed(1);
        this.statusEl.classList.add('vanished');
        const label = fighter.respawnReason === 'kill' ? '陣亡退場' : '魂飛魄散';
        this.statusEl.textContent = `${label} · 隨機重生 ${sec}s`;
      } else if (isStaggered) {
        const sec = (fighter.staggerTicks / this.config.balance.tickRate).toFixed(2);
        this.statusEl.classList.add('staggered');
        const staggerName = fighter.staggerReason === 'intercept' ? '攔截僵直' : '破氣硬直';
        this.statusEl.textContent = `${staggerName} · 鎖定 ${fighter.staggerTicks}T (${sec}s)`;
      } else if (isBouncing) {
        this.statusEl.classList.add('bounce');
        this.statusEl.textContent = '正面互撞 · 彈回 1 格';
      } else if (attackFrame && attackFrame.phase !== 'none') {
        if (attackFrame.phase === 'startup') {
          this.statusEl.classList.add('attack-startup');
          this.statusEl.textContent = `${activeWeapon.name} 前搖 ${attackFrame.phaseTick}/${attackFrame.phaseTotalTicks}T`;
        } else if (attackFrame.phase === 'active') {
          this.statusEl.classList.add('attack-active');
          this.statusEl.textContent = `${activeWeapon.name} 判定 ${attackFrame.phaseTick}/${attackFrame.phaseTotalTicks}T`;
        } else if (fighter.attackStepCancelOpen) {
          this.statusEl.classList.add('attack-cancel');
          this.statusEl.textContent = `${activeWeapon.name} 後搖 ${attackFrame.phaseTick}/${attackFrame.phaseTotalTicks}T · 可揮刀走`;
        } else {
          this.statusEl.classList.add('attack-recovery');
          this.statusEl.textContent = `${activeWeapon.name} 後搖 ${attackFrame.phaseTick}/${attackFrame.phaseTotalTicks}T`;
        }
      } else if (isCharging) {
        this.statusEl.classList.add('charging');
        this.statusEl.textContent = `集氣中 · +${chargeCfg.spRegenPerSec}技/s`;
      } else if (isStartup) {
        this.statusEl.classList.add('startup');
        this.statusEl.textContent = `聚氣起手 ${fighter.chargeHoldTicks}/${chargeCfg.startupTicks}T`;
      } else if (fighter.infiniteSpTicks > 0) {
        const sec = (fighter.infiniteSpTicks / this.config.balance.tickRate).toFixed(1);
        this.statusEl.classList.add('infinite');
        this.statusEl.textContent = `無限技 ${sec}s · 不限距離`;
      } else if (!budget.canMove) {
        this.statusEl.classList.add('empty');
        this.statusEl.textContent = `技耗盡 · 死區長按集氣 (<${fighterCfg.moveSpCostPerTile} SP)`;
      } else if (budget.isZeroSpLimp) {
        this.statusEl.classList.add('limp');
        this.statusEl.textContent = `低技跛行 · 限 1 格 (${budget.dashDurationTicks}T)`;
      } else if (fighter.lowSpWarning) {
        this.statusEl.classList.add('warn');
        this.statusEl.textContent = isOnCooldown
          ? `低技警告 · 可衝 ${budget.maxTiles} 格 · 揮刀冷卻 ${cdSec}s`
          : `低技警告 · 可衝 ${budget.maxTiles} 格 (${fighterCfg.moveSpCostPerTile} SP/格)`;
      } else {
        this.statusEl.textContent = isOnCooldown
          ? `可衝 ${budget.maxTiles} 格 · 揮刀冷卻 ${cdSec}s`
          : `可衝 ${budget.maxTiles} 格 · ${fighterCfg.moveSpCostPerTile} SP/格`;
      }
    }
  }
}
