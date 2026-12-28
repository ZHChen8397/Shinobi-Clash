import {
  ITEM_LOADOUT_PRESETS,
  createDefaultTdm3v3Setup,
  validateItemLoadout,
  type BotDifficulty,
  type GameConfigBundle,
  type ItemId,
  type ItemLoadoutEntry,
  type MatchMode,
  type MatchSettlementSummary,
  type Tdm3v3SetupConfig,
  type TeamId,
  type WeaponId,
} from '@shinobi-clash/shared-sim';

export interface KillFeedEntryInput {
  killerName: string | null;
  killerTeam: TeamId | null;
  victimName: string;
  victimTeam: TeamId;
  methodLabel: string;
  involvesLocalPlayer: boolean;
  isSelfKill?: boolean;
}

export interface MatchUiCallbacks {
  onStartTdm3v3: (setup: Tdm3v3SetupConfig) => void;
  onStartSandbox: (playerWeaponId: WeaponId, playerItemLoadout: ItemLoadoutEntry[]) => void;
  onRematchTdm3v3: () => void;
}

const ITEM_ORDER: readonly ItemId[] = ['dango', 'onigiri', 'sacredWater'];
const KILL_FEED_MAX_ITEMS = 5;
const KILL_FEED_LIFETIME_MS = 5500;

function cloneSetup(setup: Tdm3v3SetupConfig): Tdm3v3SetupConfig {
  return {
    ...setup,
    playerItemLoadout: setup.playerItemLoadout.map((e) => ({ ...e })),
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Manages the HTML overlays for S1.5-U3:
 * - Pre-Match Setup Modal (3v3 TDM / 1v1 Sandbox, Weapon, Item Loadout 12-cap/19-pt, Ally/Enemy Bot Difficulty, Coin Mode)
 * - Live Kill Feed (top-right inside `.arena-stage`, non-blocking `pointer-events: none`)
 * - Match Phase Announcements (Sudden-Death Overtime, Match Point)
 * - Post-Match Settlement Modal (Winner, End Reason, MVP, 6-Fighter Full Stats Table, Rematch / Setup / Sandbox)
 */
export class MatchUiController {
  private readonly config: GameConfigBundle;
  private readonly callbacks: MatchUiCallbacks;
  private draftMode: MatchMode = 'tdm_3v3';
  private draftSetup: Tdm3v3SetupConfig;
  private activeMode: MatchMode = 'tdm_3v3';
  private hasStartedOnce = false;
  private preMatchOpen = false;
  private settlementOpen = false;

  private readonly prematchModalEl: HTMLElement | null;
  private readonly settlementModalEl: HTMLElement | null;
  private readonly killFeedEl: HTMLElement | null;
  private readonly announcementEl: HTMLElement | null;
  private readonly sandboxBarEl: HTMLElement | null;
  private readonly tdmBarEl: HTMLElement | null;
  private readonly tdmSummaryEl: HTMLElement | null;
  private readonly modeOpenBtnEl: HTMLElement | null;
  private readonly stagePillEl: HTMLElement | null;

  private readonly unbinds: Array<() => void> = [];
  private announcementTimer: number | null = null;

  constructor(config: GameConfigBundle, callbacks: MatchUiCallbacks) {
    this.config = config;
    this.callbacks = callbacks;
    this.draftSetup = createDefaultTdm3v3Setup(config);

    const hasDoc = typeof document !== 'undefined';
    this.prematchModalEl = hasDoc ? document.getElementById('prematch-modal') : null;
    this.settlementModalEl = hasDoc ? document.getElementById('settlement-modal') : null;
    this.killFeedEl = hasDoc ? document.getElementById('kill-feed') : null;
    this.announcementEl = hasDoc ? document.getElementById('match-announcement') : null;
    this.sandboxBarEl = hasDoc ? document.getElementById('sandbox-bar') : null;
    this.tdmBarEl = hasDoc ? document.getElementById('tdm-bar') : null;
    this.tdmSummaryEl = hasDoc ? document.getElementById('tdm-setup-summary') : null;
    this.modeOpenBtnEl = hasDoc ? document.getElementById('match-setup-btn') : null;
    this.stagePillEl = hasDoc ? document.getElementById('hud-stage-pill') : null;

    this.bindStaticControls();
    this.renderPreMatchForm();
  }

  private on(el: HTMLElement | null, event: string, handler: (e: Event) => void): void {
    if (!el) return;
    el.addEventListener(event, handler);
    this.unbinds.push(() => el.removeEventListener(event, handler));
  }

  private bindStaticControls(): void {
    if (typeof document === 'undefined') return;

    this.on(this.modeOpenBtnEl, 'click', () => {
      this.openPreMatch(this.activeMode);
    });

    // Mode tabs inside Pre-Match modal
    this.on(document.getElementById('pm-mode-tdm'), 'click', () => {
      this.draftMode = 'tdm_3v3';
      this.renderPreMatchForm();
    });
    this.on(document.getElementById('pm-mode-sandbox'), 'click', () => {
      this.draftMode = 'sandbox';
      this.renderPreMatchForm();
    });

    // Weapon buttons
    this.on(document.getElementById('pm-weapon-kunai'), 'click', () => {
      this.draftSetup.playerWeaponId = 'kunai';
      this.renderPreMatchForm();
    });
    this.on(document.getElementById('pm-weapon-katana'), 'click', () => {
      this.draftSetup.playerWeaponId = 'katana';
      this.renderPreMatchForm();
    });

    // Item loadout presets
    for (const preset of ITEM_LOADOUT_PRESETS) {
      this.on(document.getElementById(`pm-preset-${preset.id}`), 'click', () => {
        this.draftSetup.playerItemLoadout = preset.loadout.map((e) => ({ ...e }));
        this.renderPreMatchForm();
      });
    }

    // Item +/- steppers
    for (const itemId of ITEM_ORDER) {
      this.on(document.getElementById(`pm-item-${itemId}-dec`), 'click', () => {
        this.adjustItemCount(itemId, -1);
      });
      this.on(document.getElementById(`pm-item-${itemId}-inc`), 'click', () => {
        this.adjustItemCount(itemId, +1);
      });
    }

    // Ally & Enemy Bot Difficulty buttons
    const diffs: readonly BotDifficulty[] = ['easy', 'normal', 'hard'];
    for (const diff of diffs) {
      this.on(document.getElementById(`pm-ally-${diff}`), 'click', () => {
        this.draftSetup.allyDifficulty = diff;
        this.renderPreMatchForm();
      });
      this.on(document.getElementById(`pm-enemy-${diff}`), 'click', () => {
        this.draftSetup.enemyDifficulty = diff;
        this.renderPreMatchForm();
      });
    }

    // Coin economy rule toggles
    this.on(document.getElementById('pm-coin-on'), 'click', () => {
      this.draftSetup.coinCostEnabled = true;
      this.renderPreMatchForm();
    });
    this.on(document.getElementById('pm-coin-off'), 'click', () => {
      this.draftSetup.coinCostEnabled = false;
      this.renderPreMatchForm();
    });

    // Launch / Resume buttons
    this.on(document.getElementById('pm-start-btn'), 'click', () => {
      this.launchDraftMode();
    });
    this.on(document.getElementById('pm-cancel-btn'), 'click', () => {
      if (this.hasStartedOnce) {
        this.closePreMatch();
      }
    });

    // Settlement modal actions
    this.on(document.getElementById('settle-rematch-btn'), 'click', () => {
      this.hideSettlement();
      this.callbacks.onRematchTdm3v3();
    });
    this.on(document.getElementById('settle-setup-btn'), 'click', () => {
      this.hideSettlement();
      this.openPreMatch('tdm_3v3');
    });
    this.on(document.getElementById('settle-sandbox-btn'), 'click', () => {
      this.hideSettlement();
      this.draftMode = 'sandbox';
      this.activeMode = 'sandbox';
      this.hasStartedOnce = true;
      this.syncTopBars();
      this.callbacks.onStartSandbox(
        this.draftSetup.playerWeaponId,
        this.draftSetup.playerItemLoadout.map((e) => ({ ...e })),
      );
    });
  }

  private adjustItemCount(itemId: ItemId, delta: number): void {
    const nextLoadout = ITEM_ORDER.map((id) => {
      const existing = this.draftSetup.playerItemLoadout.find((e) => e.itemId === id);
      const baseCount = existing ? existing.count : 0;
      return {
        itemId: id,
        count: id === itemId ? Math.max(0, baseCount + delta) : baseCount,
      };
    });
    const check = validateItemLoadout(nextLoadout, this.config.items);
    if (!check.ok && delta > 0) return;
    this.draftSetup.playerItemLoadout = nextLoadout;
    this.renderPreMatchForm();
  }

  private launchDraftMode(): void {
    const check = validateItemLoadout(this.draftSetup.playerItemLoadout, this.config.items);
    if (!check.ok) return;

    this.activeMode = this.draftMode;
    this.hasStartedOnce = true;
    this.closePreMatch();
    this.hideSettlement();
    this.syncTopBars();

    if (this.draftMode === 'tdm_3v3') {
      this.callbacks.onStartTdm3v3(cloneSetup(this.draftSetup));
    } else {
      this.callbacks.onStartSandbox(
        this.draftSetup.playerWeaponId,
        this.draftSetup.playerItemLoadout.map((e) => ({ ...e })),
      );
    }
  }

  getActiveMode(): MatchMode {
    return this.activeMode;
  }

  getCurrentSetup(): Tdm3v3SetupConfig {
    return cloneSetup(this.draftSetup);
  }

  isBlockingInput(): boolean {
    return this.preMatchOpen || this.settlementOpen;
  }

  setActiveModeDirect(mode: MatchMode, setup?: Tdm3v3SetupConfig): void {
    this.activeMode = mode;
    this.draftMode = mode;
    this.hasStartedOnce = true;
    if (setup) {
      this.draftSetup = cloneSetup(setup);
    }
    this.syncTopBars();
    this.renderPreMatchForm();
  }

  openPreMatch(preferredMode?: MatchMode): void {
    if (preferredMode) {
      this.draftMode = preferredMode;
    }
    this.preMatchOpen = true;
    this.hideSettlement();
    this.renderPreMatchForm();
    this.prematchModalEl?.classList.add('open');
  }

  closePreMatch(): void {
    this.preMatchOpen = false;
    this.prematchModalEl?.classList.remove('open');
  }

  syncTopBars(): void {
    const isTdm = this.activeMode === 'tdm_3v3';
    if (this.sandboxBarEl) {
      this.sandboxBarEl.style.display = isTdm ? 'none' : 'flex';
    }
    if (this.tdmBarEl) {
      this.tdmBarEl.style.display = isTdm ? 'flex' : 'none';
    }
    if (this.stagePillEl) {
      this.stagePillEl.textContent = isTdm
        ? 'M1 / 3v3 團隊死鬥'
        : 'M1 / 1v1 沙盒練習';
      this.stagePillEl.classList.toggle('tdm-pill', isTdm);
    }
    if (this.tdmSummaryEl && isTdm) {
      const wName = this.config.weapons[this.draftSetup.playerWeaponId].name;
      const allyLabel = this.config.botAi.difficulties[this.draftSetup.allyDifficulty].label;
      const enemyLabel = this.config.botAi.difficulties[this.draftSetup.enemyDifficulty].label;
      const coinTag = this.draftSetup.coinCostEnabled
        ? `扣${this.config.skills.coinShuriken.coinCost}幣`
        : '免費尬鏢';
      this.tdmSummaryEl.textContent = `你:${wName}｜紅隊友:${allyLabel}｜藍敵方:${enemyLabel}｜${coinTag}`;
    }
  }

  private renderPreMatchForm(): void {
    if (typeof document === 'undefined') return;
    const isTdm = this.draftMode === 'tdm_3v3';

    document.getElementById('pm-mode-tdm')?.classList.toggle('active', isTdm);
    document.getElementById('pm-mode-sandbox')?.classList.toggle('active', !isTdm);

    const tdmSection = document.getElementById('pm-tdm-only-section');
    if (tdmSection) {
      tdmSection.style.display = isTdm ? 'grid' : 'none';
    }

    document
      .getElementById('pm-weapon-kunai')
      ?.classList.toggle('active', this.draftSetup.playerWeaponId === 'kunai');
    document
      .getElementById('pm-weapon-katana')
      ?.classList.toggle('active', this.draftSetup.playerWeaponId === 'katana');

    const check = validateItemLoadout(this.draftSetup.playerItemLoadout, this.config.items);
    const bagEl = document.getElementById('pm-bag-meter');
    const ptsEl = document.getElementById('pm-pts-meter');
    if (bagEl) {
      bagEl.textContent = `攜帶數量：${check.totalCount} / ${this.config.items.maxBagCount} 顆`;
      bagEl.classList.toggle('at-cap', check.totalCount >= this.config.items.maxBagCount);
    }
    if (ptsEl) {
      ptsEl.textContent = `配裝點數：${check.totalPoints} / ${this.config.items.maxLoadoutPoints} 點`;
      ptsEl.classList.toggle('at-cap', check.totalPoints >= this.config.items.maxLoadoutPoints);
    }

    for (const itemId of ITEM_ORDER) {
      const entry = this.draftSetup.playerItemLoadout.find((e) => e.itemId === itemId);
      const count = entry?.count ?? 0;
      const itemCfg = this.config.items.catalog[itemId];
      const countEl = document.getElementById(`pm-item-${itemId}-count`);
      if (countEl) {
        countEl.textContent = String(count);
      }
      const decBtn = document.getElementById(`pm-item-${itemId}-dec`) as HTMLButtonElement | null;
      const incBtn = document.getElementById(`pm-item-${itemId}-inc`) as HTMLButtonElement | null;
      if (decBtn) {
        decBtn.disabled = count <= 0;
      }
      if (incBtn) {
        const canAdd =
          check.totalCount + 1 <= this.config.items.maxBagCount &&
          check.totalPoints + itemCfg.loadoutPoints <= this.config.items.maxLoadoutPoints;
        incBtn.disabled = !canAdd;
      }
    }

    const diffs: readonly BotDifficulty[] = ['easy', 'normal', 'hard'];
    for (const diff of diffs) {
      document
        .getElementById(`pm-ally-${diff}`)
        ?.classList.toggle('active', this.draftSetup.allyDifficulty === diff);
      document
        .getElementById(`pm-enemy-${diff}`)
        ?.classList.toggle('active', this.draftSetup.enemyDifficulty === diff);
    }

    document
      .getElementById('pm-coin-on')
      ?.classList.toggle('active', this.draftSetup.coinCostEnabled);
    document
      .getElementById('pm-coin-off')
      ?.classList.toggle('active', !this.draftSetup.coinCostEnabled);

    const startBtn = document.getElementById('pm-start-btn') as HTMLButtonElement | null;
    if (startBtn) {
      startBtn.disabled = !check.ok;
      startBtn.textContent = isTdm ? '開始 3v3 團隊死鬥' : '進入 1v1 沙盒練習';
    }
    const cancelBtn = document.getElementById('pm-cancel-btn');
    if (cancelBtn) {
      cancelBtn.style.display = this.hasStartedOnce ? 'inline-flex' : 'none';
    }
  }

  clearKillFeed(): void {
    if (this.killFeedEl) {
      this.killFeedEl.innerHTML = '';
    }
    this.hideAnnouncement();
  }

  pushKillFeed(entry: KillFeedEntryInput): void {
    if (!this.killFeedEl) return;

    const item = document.createElement('div');
    item.className = `kf-item${entry.involvesLocalPlayer ? ' kf-local' : ''}`;

    const victimCls = entry.victimTeam === 'red' ? 'kf-red' : 'kf-blue';
    if (entry.isSelfKill || entry.killerName === null) {
      item.innerHTML = `<span class="${victimCls}">${escapeHtml(entry.victimName)}</span><span class="kf-method kf-misfire">${escapeHtml(entry.methodLabel)}</span>`;
    } else {
      const killerCls = entry.killerTeam === 'red' ? 'kf-red' : 'kf-blue';
      item.innerHTML = `<span class="${killerCls}">${escapeHtml(entry.killerName)}</span><span class="kf-method">${escapeHtml(entry.methodLabel)}</span><span class="${victimCls}">${escapeHtml(entry.victimName)}</span>`;
    }

    this.killFeedEl.appendChild(item);
    while (this.killFeedEl.children.length > KILL_FEED_MAX_ITEMS) {
      this.killFeedEl.firstElementChild?.remove();
    }

    window.setTimeout(() => {
      item.classList.add('kf-fade');
      window.setTimeout(() => {
        item.remove();
      }, 320);
    }, KILL_FEED_LIFETIME_MS);
  }

  showAnnouncement(
    title: string,
    subtitle: string,
    tone: 'overtime' | 'matchpoint' | 'info' = 'info',
    durationMs = 2800,
  ): void {
    if (!this.announcementEl) return;
    if (this.announcementTimer !== null) {
      window.clearTimeout(this.announcementTimer);
      this.announcementTimer = null;
    }
    this.announcementEl.className = `match-announcement visible tone-${tone}`;
    this.announcementEl.innerHTML = `<div class="ma-title">${escapeHtml(title)}</div><div class="ma-sub">${escapeHtml(subtitle)}</div>`;
    this.announcementTimer = window.setTimeout(() => {
      this.hideAnnouncement();
    }, durationMs);
  }

  hideAnnouncement(): void {
    if (this.announcementTimer !== null) {
      window.clearTimeout(this.announcementTimer);
      this.announcementTimer = null;
    }
    if (this.announcementEl) {
      this.announcementEl.className = 'match-announcement';
      this.announcementEl.innerHTML = '';
    }
  }

  showSettlement(summary: MatchSettlementSummary): void {
    if (!this.settlementModalEl) return;
    this.settlementOpen = true;
    this.closePreMatch();

    const bannerEl = document.getElementById('settle-banner');
    const titleEl = document.getElementById('settle-title');
    const reasonEl = document.getElementById('settle-reason');
    const scoreEl = document.getElementById('settle-score');
    const durationEl = document.getElementById('settle-duration');
    const mvpEl = document.getElementById('settle-mvp');
    const tablesEl = document.getElementById('settle-tables');

    const winnerTone =
      summary.winner === 'red' ? 'win-red' : summary.winner === 'blue' ? 'win-blue' : 'win-draw';
    if (bannerEl) {
      bannerEl.className = `settle-banner ${winnerTone}`;
    }
    if (titleEl) {
      titleEl.textContent =
        summary.winner === 'red'
          ? '紅隊勝利！'
          : summary.winner === 'blue'
            ? '藍隊勝利'
            : '延長賽平手';
    }
    if (reasonEl) {
      reasonEl.textContent = summary.endReasonLabel;
    }
    if (scoreEl) {
      scoreEl.innerHTML = `<span class="sc-red">${String(summary.teamKills.red).padStart(2, '0')}</span><span class="sc-sep">:</span><span class="sc-blue">${String(summary.teamKills.blue).padStart(2, '0')}</span>`;
    }
    if (durationEl) {
      durationEl.textContent = summary.overtime
        ? `對局時長 ${summary.durationFormatted}（含驟死延長賽）`
        : `對局時長 ${summary.durationFormatted}（目標 ${summary.targetKills} 殺）`;
    }
    if (mvpEl) {
      if (summary.mvp) {
        const mvpTeamTag = summary.mvp.team === 'red' ? '紅隊' : '藍隊';
        const wName = this.config.weapons[summary.mvp.weaponId].name;
        mvpEl.innerHTML = `<span class="mvp-crown">MVP</span><strong class="${summary.mvp.team === 'red' ? 'kf-red' : 'kf-blue'}">${escapeHtml(summary.mvp.displayName)}</strong><span class="mvp-meta">${mvpTeamTag} · ${wName} · ${summary.mvp.kills} 殺 / ${summary.mvp.deaths} 死 · 輸出 ${summary.mvp.damageDealt} · 彈反 ${summary.mvp.deflects}</span>`;
        mvpEl.style.display = 'flex';
      } else {
        mvpEl.style.display = 'none';
      }
    }

    if (tablesEl) {
      const renderTeamTable = (team: TeamId, label: string) => {
        const t = summary.teams[team];
        const rowsHtml = t.fighters
          .map((row) => {
            const wName = this.config.weapons[row.weaponId].name;
            const badges: string[] = [];
            if (row.isHuman) badges.push('<span class="tbl-badge you">YOU</span>');
            if (row.isMvp) badges.push('<span class="tbl-badge mvp">MVP</span>');
            return `<tr class="${row.isHuman ? 'row-human' : ''}">
              <td class="col-name">${escapeHtml(row.displayName)} ${badges.join(' ')}</td>
              <td>${escapeHtml(wName)}</td>
              <td class="num strong">${row.kills}</td>
              <td class="num">${row.deaths}</td>
              <td class="num">${row.kdRatio.toFixed(2)}</td>
              <td class="num">${row.damageDealt}</td>
              <td class="num">${row.damageTaken}</td>
              <td class="num">${row.deflects}</td>
              <td class="num">${row.itemsUsed}</td>
              <td class="num">${row.coinsCollected}</td>
            </tr>`;
          })
          .join('');
        return `<div class="settle-team-block team-${team}">
          <div class="settle-team-head">
            <span>${label}</span>
            <span class="num">${t.kills} 擊殺 · 總輸出 ${t.damageDealt}</span>
          </div>
          <table class="settle-table">
            <thead>
              <tr>
                <th class="col-name">忍者</th>
                <th>武器</th>
                <th class="num">擊殺</th>
                <th class="num">陣亡</th>
                <th class="num">K/D</th>
                <th class="num">輸出</th>
                <th class="num">承傷</th>
                <th class="num">彈反</th>
                <th class="num">道具</th>
                <th class="num">拾幣</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
              <tr class="row-total">
                <td class="col-name">隊伍合計</td>
                <td>—</td>
                <td class="num strong">${t.kills}</td>
                <td class="num">${t.deaths}</td>
                <td class="num">—</td>
                <td class="num">${t.damageDealt}</td>
                <td class="num">${t.damageTaken}</td>
                <td class="num">${t.deflects}</td>
                <td class="num">${t.itemsUsed}</td>
                <td class="num">${t.coinsCollected}</td>
              </tr>
            </tbody>
          </table>
        </div>`;
      };
      tablesEl.innerHTML =
        renderTeamTable('red', '紅隊（我方）') + renderTeamTable('blue', '藍隊（敵方）');
    }

    this.settlementModalEl.classList.add('open');
  }

  hideSettlement(): void {
    this.settlementOpen = false;
    this.settlementModalEl?.classList.remove('open');
  }

  destroy(): void {
    this.hideAnnouncement();
    for (const unbind of this.unbinds) {
      unbind();
    }
    this.unbinds.length = 0;
  }
}
