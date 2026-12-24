# 《忍影亂鬥》（Shinobi Clash）

純技術 4 方位動作對戰遊戲（致敬《忍豆風雲2》核心立回玩法）：移動即耗技、原地集氣／破氣、200ms 印契滑步忍走、苦無／太刀 × 鋼鐵／錢鏢（揮砍擊飛彈反＋地圖搶幣）。

## 專案架構

- `data/`：純 JSON 資料驅動設定（平衡數值、武器、忍術、對稱掩體地圖）
- `packages/shared-sim/`：零引擎依賴的 30Hz 確定性模擬核心
- `packages/web-client/`：Vite + Phaser 3 2D 客戶端表現層
- `packages/room-server/`：Node.js 權威房間伺服器（M1.5 啟用）
- `docs/`：設計規格與每階段結案報告（`docs/reports/`）

## 常用指令（Windows PowerShell 請用 `npm.cmd`）

```powershell
# 安裝所有套件
npm.cmd install

# 執行全部自動化測試
npm.cmd test

# 型別檢查
npm.cmd run typecheck

# 啟動前端本機試玩
npm.cmd run dev
```
