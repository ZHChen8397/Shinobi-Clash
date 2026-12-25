# Shinobi Clash 專案對話與工作規範

## 新對話自動命名規則
- **觸發時機**：僅在本專案（`E:\Personal\Shinobi-Clash`）開啟新對話並**確認進入微單元實作、階段規劃或規格重構**時執行一次；一般問答、問題排查或單純查詢**不要**呼叫 `ConversationService`。
- **命名格式**：
  - 單一微單元：`完成 S<階段> U<單元>`（例如：`完成 S1.2 U2`、`完成 S1.3 U1`）
  - 跨多個微單元：`完成 S<階段> U<起始> - U<結束>`（例如：`完成 S1.2 U1 - U2`）
  - 階段規劃或規格重構：`<主題> + S<階段>`（例如：`專案計畫 + S0.1`）
- **PowerShell 5.1 安全呼叫規範（防卡死背景 Task）**：
  - 直接呼叫 `ConversationService/UpdateConversation` 即可，不需先呼叫 `GetConversation`。
  - **嚴禁裸用 `Invoke-WebRequest`**（未加 `-UseBasicParsing` 會觸發 IE MSHTML/COM 在沙盒中永久卡死並轉為背景 Task；未關閉進度條則會觸發 `Access is denied 0x5`）。
  - 一律使用以下範本（設定 `$ProgressPreference = 'SilentlyContinue'`、改用 `Invoke-RestMethod` 並以 UTF-8 位元組送出以避免中文亂碼）：
    ```powershell
    $ProgressPreference = 'SilentlyContinue'; $headers = @{ "Content-Type" = "application/json"; "Connect-Protocol-Version" = "1"; "x-antigravity-csrf-token" = $env:ANTIGRAVITY_CSRF_TOKEN }; $body = @{ conversationId = $env:ANTIGRAVITY_CONVERSATION_ID; annotations = @{ title = "<標題>" } } | ConvertTo-Json -Compress -Depth 5; Invoke-RestMethod -TimeoutSec 5 -Method Post -Uri "http://$($env:ANTIGRAVITY_LS_ADDRESS)/product.v1.ConversationService/UpdateConversation" -Headers $headers -Body ([System.Text.Encoding]::UTF8.GetBytes($body)) | Out-Null
    ```
