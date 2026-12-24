# 《忍影亂鬥》（Shinobi Clash）分步開發與驗收計畫

## 工作紀律（嚴格遵守）
- 採 **Playable-First 垂直切片**，每一步完成後必須：
  1. 補齊 Vitest 自動化測試並全部綠燈（含 `npm.cmd run typecheck` 與 `npm.cmd test`）。
  2. 產出簡短階段報告並存檔至 `docs/reports/Sxx-report.md`。
  3. **停下來等待使用者親玩驗收並明確說「沒問題」**，才可進入下一步。
- 技術棧定案：TypeScript 全端（`npm workspaces` + `Phaser 3` + `Vite` + `Vitest` + M1.5 原生 `ws` + M3 `Electron + steamworks.js`）。
- Windows PowerShell 請使用 `npm.cmd` / `npx.cmd`。

## 微步驟總覽（S0.1 – S3.2）

- [x] **S0.1（M0）**：Monorepo 骨架、JSON 資料驅動設定（`data/*.json`）與 Vitest 測試管線（已完成並驗收）
- [ ] **S0.2（M0）**：30Hz 固定步長確定性核心（`SimulationWorld`）、`InputMapper`（物理 `KeyboardEvent.code` + SOCD + 4 象限面朝）、圓形-格子掩體滑牆碰撞、`F3` Debug 判定框與即時 30Hz／Render FPS 監控（含多更新率與 1000 Tick 重播雜湊測試）
- [ ] **S1.1（M1）**：原版「體／技／魂」、移動／疾跑即耗技（`zeroSpMoveFactor`）、原地集氣與破氣硬直（附木樁測試）
- [ ] **S1.2（M1）**：雙武器立回系統（苦無 vs 太刀前搖／判定／後搖 FSM、4 方位揮砍框與刀光打擊回饋）
- [ ] **S1.3（M1）**：忍術「鋼鐵」（減傷 50%）與官方化忍走「印契滑步（200ms 緩衝窗＋殘影特效）」
- [ ] **S1.4（M1）**：忍術「錢鏢」（4 向直線、無擊退、撞牆銷毀、對撞抵銷）、武器揮砍擊飛彈反、地圖金幣刷新／搶幣經濟（含 `coinCostEnabled` 開關）
- [ ] **S1.5（M1 里程碑）**：本機 3v3 團隊死鬥規則、效用狀態機 Bot AI（掩體集氣、搶幣、鋼鐵走、破氣突襲）與完整對局結算
- [ ] **S1.6（M1.5）**：原生 `ws` 權威房間伺服器（`room-server`）、6 碼房間代碼開房／換隊／AI 自動補位
- [ ] **S1.7（M1.5）**：客戶端本地預測、狀態校正、遠端 100ms 平滑插值、伺服器端 2~3 Tick 彈反回溯與延遲模擬器
- [ ] **S2.1（M2）**：3~4 槽位賽前自由配招、補齊經典忍術（元氣／偽裝／熱血）與新武器
- [ ] **S2.2（M2）**：第二模式「拯救公主（攻城牆，免疫忍術僅武器可拆）」與原版純鍵盤操作預設檔
- [ ] **S3.1（M3）**：正式 4 方位精靈圖與音效替換、水平「德／段位」橫向解鎖（零數值碾壓）
- [ ] **S3.2（M3）**：`packages/desktop-steam`（Electron + `steamworks.js` + `PlatformAdapter`）Steam 桌面封裝
