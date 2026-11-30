# 試卷手寫筆跡清除工具技術規格

## 1. 概述

本工具讓使用者用手機拍下或選取試卷圖片，自動移除所有非印刷筆跡，並保留印刷內容。擦除由 TextIn「自动擦除手写文字」完成。處理後的頁面可預覽，可把單張存進相簿，並可下載為 PDF。

允許少量失敗：手寫蓋在印刷圖片上而分不開時，留在圖上；蓋住印刷字而分不開時，保留印刷字，寧可留下少量筆跡。這類頁面仍照常輸出。

## 2. 目標與非目標

### 目標

- 移除手寫字、塗鴉、箭頭、圈選、畫線、螢光筆，以及紅、藍、黑筆和鉛筆。
- 保留印刷題目、選項、頁碼、格線、表格、公式、印刷圖片與線圖。
- 印刷文字保持原圖的繁體或簡體，不轉換、不改字、不新增文字、不重排版面。
- 提供預覽。每一張已清除的頁面可直接存進相簿，整批頁面也可下載為 PDF。
- 支援以手機拍攝或從相簿上傳。

### 非目標

- 不保證像素級還原。
- 不在手寫無法與印刷圖片或印刷字分離時挖空印刷內容。
- 不把「印刷區 OCR 前後不一致」當成整頁作廢條件。
- 不處理多頁合成為一份已裝訂的原始檔以外的版面重編。每一張上傳圖對應 PDF 的一頁；一次上傳多張時，依上傳順序組成一份 PDF。

## 3. 使用流程

1. 使用者在 App 內啟動文件掃描，或從相簿選擇試卷圖片。
2. 客戶端先做紙張偵測、透視校正與裁切；長邊超過 1920 時縮到 1920、JPEG 質量 97，再上傳。
3. 伺服器校正方向、轉成 JPEG，並把長邊縮到模型可接受的大小。
4. 伺服器將圖送交 TextIn 手寫擦除，只採用回傳的圖像。
5. App 顯示處理後的預覽。使用者可把單張 JPEG 存進相簿，或下載 PDF。
6. 手寫殘留、圖上筆跡未移除，或少量印刷筆畫變化，仍顯示預覽並允許下載。

處理通常需要數秒到數十秒。上傳後立即返回工作編號，工作進 SQS，由獨立 worker Lambda 一次只跑一份；客戶端輪詢狀態，完成後再取預覽。

## 4. 擦除服務

擦除由 TextIn `handwritten_erase` 完成，不使用可覆寫的客戶端 prompt。

- 認證：`TEXTIN_APP_ID`、`TEXTIN_SECRET_CODE`（請求頭 `x-ti-app-id`、`x-ti-secret-code`）。
- 請求：JPEG 二進位；`crop` 由工作決定（`0` 關閉切邊，`1` 執行切邊），`binarization` 由工作決定（`0` 關閉增強銳化，`1` 執行），`dewarp=0`、`doc_direction=0`（不彎曲矯正、不轉正），`image_type=1` 回彩色圖。
- 回應：只採用 `result.image` 圖像。

API 金鑰只放在伺服器。客戶端不接觸模型。

## 5. 技術堆疊

| 層級 | 選擇 | 職責 |
|---|---|---|
| App | React Native 0.88 | 文件掃描、相簿選圖、上傳、預覽、下載 PDF |
| 掃描 | iOS VisionKit、Android ML Kit Document Scanner | 紙張偵測、透視校正、裁切 |
| 後端 | Go | 收圖、前處理、呼叫模型、工作狀態、輸出 PDF |
| 擦除 | TextIn 自动擦除手写文字 | 去除手寫與批改痕跡，保留印刷內容 |
| PDF | 內嵌 JPEG | 每一頁放一張結果圖，不重新壓縮、不轉成可搜尋文字 |

## 6. 後端行為

### 前處理

- 依 EXIF 轉正，統一編碼為 JPEG。
- 只縮一次給 TextIn：長邊 1920、JPEG quality 95；仍超過約 3MB 再降質，最低 70。預覽／PDF 用同一張圖，不再先存 2560 再縮。
- TextIn 回圖若已是 JPEG 且長邊 ≤ 1920 則原樣留下；超過 1920 才縮，非 JPEG 才轉成 JPEG quality 99。
- 單張上傳圖超過 20MB 回 `1105`。
- 單張上傳圖對應一次模型呼叫。同一份工作同時最多 2 張。工作結束後再等 1 秒才結束這次執行，避免下一份立刻開打。

### JSON 回傳

JSON API 一律為 `{ "code": int32, "reason": string, "data": object | null }`，HTTP 狀態固定 `200`。`code = 200` 代表成功，此時 `reason` 固定為 `success`；其它 `code` 代表失敗，`reason` 為英文說明。圖片與 PDF 下載成功時仍回傳檔案本身（HTTP 200）；失敗時改回上述 JSON（仍是 HTTP 200，以 `code` 判斷）。

| code | 名稱 | reason |
|---|---|---|
| 200 | OK | success |
| 1001 | AuthInvalid | invalid google sign-in |
| 1002 | AuthUnavailable | auth service unavailable |
| 1003 | AuthFailed | sign-in failed |
| 1004 | Unauthorized | unauthorized |
| 1101 | InvalidRequest | invalid request |
| 1102 | NoPages | no pages uploaded |
| 1103 | InvalidImage | cannot read image |
| 1104 | TooManyPages | too many pages |
| 1105 | ImageTooLarge | image too large |
| 1201 | JobNotFound | job not found or expired |
| 1202 | JobNotReady | result not ready |
| 1203 | JobFailed | model call failed |
| 1204 | PageNotFound | page not found |
| 1401 | InsufficientCredits | not enough erases |
| 1901 | Internal | internal error |

### 工作

| 方法 | 路徑 | 行為 |
|---|---|---|
| `POST` | `/scanexercise/auth/google` | 以 Google `id_token` 登入或自動註冊，回傳帳號、剩餘次數 `remaining` 與 3 日 JWT `token`。第一次註冊送 2 次 |
| `GET` | `/scanexercise/me` | 回傳目前帳號與剩餘清除次數 |
| `POST` | `/scanexercise/uploads` | JSON `{ "count": n }` 回傳 `{ "files": [{ "key", "url" }] }`。先看剩餘次數，不足回 `1401` 且不發上傳網址。`url` 為 S3 預簽 PUT（15 分鐘、`Content-Type: image/jpeg`），`key` 形如 `uploads/{userId}/{batch}/{i}.jpg` |
| `POST` | `/scanexercise/jobs` | JSON `{ "keys": [...], "crop": 0\|1, "binarization": 0\|1 }`，`keys` 必須是該使用者剛取得的 upload key；伺服器從 S3 讀圖、前處理後建立工作。仍接受 `multipart/form-data`（本機／測試）。回傳工作編號與扣次後的 `remaining`。按頁預扣，次數不足回 `1401`。工作丟進 FIFO SQS `scanexercise-jobs.fifo`（同一 `MessageGroupId`），由 `scanexercise-worker` 一次處理一份。TextIn 每次同時最多 2 張。某一張失敗就不再送後面的張；同一批裡已經成功的頁保留。只退沒成功的頁。整份工作結束後再等 1 秒 |
| `GET` | `/scanexercise/jobs/{id}` | 回傳狀態：`pending`、`running`、`succeeded`、`failed`，以及目前 `remaining`。`running` 超過 TextIn 逾時加 60 秒沒有心跳、或 `pending` 超過保留時間（預設 24 小時），標成 `failed`（`model timed out`）並退次。排隊等 worker 時維持 `pending` |
| `GET` | `/scanexercise/jobs/{id}/preview` | 成功的頁回傳結果圖。工作失敗時仍可讀已完成的頁 |

`/scanexercise/me`、`/scanexercise/uploads` 與 `/scanexercise/jobs` 需 `Authorization: Bearer <token>`。狀態為 `failed` 時回傳可顯示的錯誤，例如模型拒絕、逾時或輸出中沒有圖像。不把「仍有手寫殘留」標成失敗。`GET /jobs/{id}` 成功取得失敗工作時，外層 `code` 仍是 200，失敗寫在 `data.status` / `data.error`。清除按頁計費，餘額存在 DynamoDB `Users` 的 `USER#<id>` / `BALANCE`。

### PDF

- 一頁圖成為 PDF 的一頁。已清除的用結果圖，還沒清除的用原圖。
- 頁面順序與畫面上的頁序相同。
- App 在手機上組成 PDF 再交給系統分享，不把圖或 PDF 經 Lambda 傳回，因此不受 6MB 限制。
- 不重新排版題目，不把圖轉成可搜尋文字。

### 檔案生命週期

試卷可能含姓名、學號與分數。原圖與結果圖存在 S3 `scanexercise`（`jobs/{id}/...`），工作 meta 存在 DynamoDB `Jobs`（`pk=PROJECT#scanexercise#JOB#{id}`，`sk=META`）。超過保留時間後刪除。保留時間的預設值為 24 小時（DynamoDB TTL 與 S3 lifecycle）。伺服器不組 PDF，記錄也不寫入試卷影像內容。

## 7. App 行為

- 掃描與相簿匯入都走系統文件掃描，不另做一套裁切介面。
- 送出後立刻拿到工作編號，跳到該筆工作的清除畫面（排隊中／處理中，完成後顯示結果）。左上圓鈕回到最近工作。App 開著就輪詢，不在首頁鎖住等待。
- 點一筆工作可看結果。預覽可進全螢幕，並可返回列表。結果約保留 24 小時。
- 預覽不阻擋下載。使用者可在仍有殘留筆跡時把單張 JPEG 存進相簿，或下載 PDF。
- 單張只存已清除的結果圖，按下後直接寫入相簿。存好後這一頁的下載按鈕消失。還沒清除的頁面不能單獨儲存。
- PDF 在手機上組成，經系統分享表輸出。
- 無網路或工作失敗時顯示錯誤，並保留使用者手上的原圖。

## 8. 驗收

上線前用真卷各準備繁體與簡體樣本，且樣本須包含：

- 寫在空白與格線上的手寫字、塗鴉、箭頭與圈選
- 紅筆、藍筆與鉛筆
- 印刷圖片，以及寫在圖片上的筆跡
- 寫在印刷題目上的筆跡

通過條件：

- 空白與格線上的非印刷筆跡大多數已移除。
- 印刷圖片仍在；圖上分不開的筆跡可以留下。
- 題目沒有整段消失、明顯改寫或繁簡轉換。少量筆畫誤差可接受。
- 每一張成功的模型回應都能預覽、存進相簿，並能放進 PDF。
- 模型失敗時工作為 `failed`，且不會把原圖當成清除結果。

## 9. 已知限制

- 服務在中國大陸公有雲處理影像。
- 極端重疊、極淡鉛筆或複雜塗改仍可能殘留。
- 單頁按次計費。一次工作的頁數應設上限，預設 10 頁。
