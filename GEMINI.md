# Shinobi Clash 專案對話與工作規範

## 新對話自動命名規則
- 在本專案（`E:\Personal\Shinobi-Clash`）開啟任何新對話時，若對話標題仍為系統自動產生的預設標題，應於開始實作前主動透過 `ConversationService/UpdateConversation`（參考 `conversations` skill）將目前對話標題依本專案既有格式命名：
  - 單一微單元：`完成 S<階段> U<單元>`（例如：`完成 S1.2 U2`、`完成 S1.3 U1`）
  - 跨多個微單元：`完成 S<階段> U<起始> - U<結束>`（例如：`完成 S1.2 U1 - U2`）
  - 階段規劃或規格重構：`<主題> + S<階段>`（例如：`專案計畫 + S0.1`）
