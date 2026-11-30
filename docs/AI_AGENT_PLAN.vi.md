# Kế hoạch Lập trình Tính năng AI Agent Chuyên Xử lý Tài liệu LaTeX

> [!NOTE]
> Bản kế hoạch này được thiết kế bám sát kiến trúc hiện có của **Easy LaTeX** và đặc tả tại [PRODUCT_SPEC.vi.md](PRODUCT_SPEC.vi.md) cùng [DESIGN.md](design/DESIGN.md), với các định hướng đã chốt:
> - **Người dùng dùng ngay, không phải tự nhập API key (Zero-Key UX).**
> - **Ưu tiên các nhà cung cấp API bên thứ 3 có gói miễn phí** kết hợp cơ chế **tự động dự phòng (Auto-Fallback)** khi chạm giới hạn RPM/RPD.
> - **Chính sách an toàn mặc định:** Tự áp dụng viết/chỉnh/sửa kèm Diff & Hoàn tác 1-click; **luôn hỏi xác nhận khi xóa tệp/thư mục** hoặc ghi đè lớn.
> - **Thứ tự triển khai:** Hoàn thiện trọn vẹn trên dự án Local (Giai đoạn 1–3), sau đó mở rộng đầu vào Ảnh/ZIP và dự án Cộng tác `SharedWorkspace` (Giai đoạn 4), kiểm thử nghiệm thu toàn diện (Giai đoạn 5).

---

## 1. Quyết định Kiến trúc Cốt lõi: "Vòng lặp Agent Cục bộ + Gateway AI Miễn phí trên Backend"

> [!CAUTION]
> **Tuyệt đối không nhúng API Key bên thứ 3 vào ứng dụng Desktop Electron.** Bất kỳ khóa nào đóng gói trong `.asar` đều có thể bị giải nén trong vài giây và làm cạn/khóa quota miễn phí.

Easy LaTeX **đã có sẵn** backend HTTP/SSE triển khai trên **Supabase Edge Function** ([supabase-handler.ts](../apps/api/src/supabase-handler.ts), [index.ts](../supabase/functions/easy-latex-api/index.ts), build qua [supabase-build.mjs](../scripts/supabase-build.mjs)) và cấu hình sẵn `EASY_LATEX_API_URL` trong [.env.example](../.env.example).

Vì vậy, ta áp dụng kiến trúc lai tối ưu nhất cho ứng dụng desktop:

1. **Electron Main Process sở hữu Vòng lặp Agent (`AgentOrchestrator`) & Công cụ cục bộ:**
   - Trực tiếp đọc/ghi/xóa tệp qua [FileManager.ts](../apps/desktop/src/main/services/filesystem/FileManager.ts) và [WorkspaceManager.ts](../apps/desktop/src/main/services/workspace/WorkspaceManager.ts), biên dịch Docker qua [CompileManager.ts](../apps/desktop/src/main/services/compiler/CompileManager.ts), quản lý lịch sử và snapshot hoàn tác cục bộ.
2. **Backend AI Gateway (`apps/api` — Supabase Edge Function) sở hữu Bộ não API Miễn phí & Quản lý Khóa:**
   - Giữ toàn bộ API key miễn phí trong **Supabase Secrets** (hoặc `.env.local` khi dev cục bộ).
   - Mỗi yêu cầu `POST /ai/turn` chỉ thực hiện **đúng 1 bước gọi LLM streaming (2–15 giây)** rồi đóng stream; khi Electron Main chạy tool cục bộ hoặc biên dịch Docker (10–30 giây), **không giữ kết nối tới Edge Function** → **không bao giờ dính giới hạn timeout 110 giây** của Supabase Edge Function.
   - Đổi model hoặc thêm/bớt nhà cung cấp miễn phí chỉ cần đổi biến môi trường trên server — **không cần phát hành lại bản cài đặt Desktop App**.

```mermaid
flowchart TB
    subgraph Renderer["Renderer Process (React + CodeMirror + Visual)"]
        UI["AiChatPanel (Dùng ngay, không bắt nhập key)"]
        Hook["useAiAgentController"]
        Editor["DocumentEditor (Code & Visual)"]
        WS["useWorkspaceController / SharedWorkspace"]
        UI <--> Hook
        Hook <--> WS
        WS <--> Editor
    end

    subgraph Preload["Preload Bridge (contextBridge)"]
        IPCBridge["window.desktop.ai.*"]
    end

    subgraph Main["Electron Main Process (Agent Loop + Local Tools)"]
        IPC["ai.ipc.ts + validation.ts"]
        Orch["AgentOrchestrator (ReAct Loop)"]
        Ctx["ContextBuilder (LaTeX + Tiếng Việt + Visual Rules)"]
        GWClient["GatewayLlmProvider (Gọi EASY_LATEX_API_URL/ai/turn)"]
        Sess["SessionStore (.easy-latex/agent/sessions/)"]
        Chk["CheckpointManager (.easy-latex/agent/snapshots/)"]
        Tools["LatexToolRegistry (Zod)"]
        Adapter["WorkspaceAdapter (Local / Shared)"]
        FM["FileManager & WorkspaceManager"]
        CM["CompileManager (Docker TeX Live 2026)"]
        LP["@easy-latex/latex"]
    end

    subgraph Backend["Backend AI Gateway (apps/api -> Supabase Edge Function)"]
        Auth["Auth / Fair-Use Rate Limiter (PostgreSQL)"]
        Router["Free-Tier Router & Auto-Fallback Chain"]
        P1["Gemini Adapter (Web fetch SSE)"]
        P2["OpenAI-Compatible Adapter (Groq / OpenRouter / Mistral)"]
    end

    Hook <--> IPCBridge
    IPCBridge <--> IPC
    IPC <--> Orch
    Orch --> Ctx
    Orch <--> GWClient
    Orch <--> Tools
    Orch --> Sess
    Orch --> Chk
    Tools --> Adapter
    Tools --> LP
    Adapter --> FM
    Adapter --> CM

    GWClient <--> |"HTTPS SSE (1 bước LLM / request)"| Auth
    Auth --> Router
    Router --> P1
    Router --> P2
    P1 -. "Server Secret: GEMINI_API_KEY" .-> Ext1["Google AI Studio (Free Tier)"]
    P2 -. "Server Secrets: GROQ / OPENROUTER" .-> Ext2["Groq / OpenRouter (:free) / Cerebras"]
```

---

## 2. Chiến lược Nhà cung cấp API Miễn phí & Tự động Dự phòng (Free-Tier Pool)

Một điểm quan trọng khi dùng API miễn phí là mỗi hãng đều áp giới hạn theo phút (RPM) và theo ngày (RPD). Nếu chỉ gắn cứng 1 nhà cung cấp, ứng dụng sẽ dễ báo lỗi `429 Too Many Requests` khi Agent chạy nhiều bước liên tiếp (đọc → sửa → biên dịch → sửa lỗi → biên dịch lại).

### 2.1. Chuỗi nhà cung cấp miễn phí đề xuất (Ưu tiên từ trên xuống)

| Thứ tự | Nhà cung cấp (Free Tier) | Giao thức | Thế mạnh cho LaTeX Agent | Vai trò trong Router |
| --- | --- | --- | --- | --- |
| **1 (Chính)** | **Google Gemini API** (Google AI Studio Free Tier) | `GeminiAdapter` (Web `fetch` SSE) | Tiếng Việt xuất sắc, ngữ cảnh dài (đọc nhiều tệp `.tex`), **Tool Calling** ổn định, **Vision** tốt (đọc ảnh công thức/đề bài). | Mặc định chính (`gemini-2.5-flash`), dự phòng nội bộ sang `gemini-2.5-flash-lite` khi chạm RPM. |
| **2 (Dự phòng nhanh)** | **Groq API** (Free Tier) | `OpenAiCompatibleAdapter` | Tốc độ phản hồi cực nhanh, hỗ trợ **Tool Calling** (Llama 3.3 70B / Qwen / Llama 4 Scout). | Dự phòng tức thì khi Gemini chạm giới hạn hoặc cho tác vụ chỉnh sửa nhanh. |
| **3 (Dự phòng đa dạng)** | **OpenRouter (`:free` models)** *(và tùy chọn **Cerebras** / **Mistral Free**)* | `OpenAiCompatibleAdapter` | Dùng chung 1 adapter chuẩn OpenAI-compatible để gắn bất kỳ model `:free` nào có hỗ trợ tool calling (Qwen, DeepSeek, Llama, Gemma) chỉ bằng biến môi trường. | Dự phòng cấp 3 khi cả Gemini và Groq đều hết quota tạm thời. |
| *(Tùy chọn nâng cao — ẩn)* | **Ollama cục bộ / BYOK** | `OpenAiCompatibleAdapter` (chạy trực tiếp ở Electron Main) | Miễn phí vô hạn, chạy offline hoàn toàn nếu người dùng đã cài Ollama, hoặc tự nhập key riêng khi cần vượt hạn mức gói miễn phí. | Không hiển thị làm rào cản mặc định; đặt gọn trong mục *Cài đặt nâng cao*. |

> [!IMPORTANT]
> **Ràng buộc build Supabase Edge ([supabase-build.mjs](../scripts/supabase-build.mjs)):** Bundle Edge Function chỉ cho phép 3 gói ngoài (`pg`, `zod`, `@supabase/supabase-js`) và cấm `node:fs`, `node:child_process`, `fastify`. Do đó, toàn bộ adapter (`GeminiAdapter`, `OpenAiCompatibleAdapter`) sẽ được viết thuần bằng **Web `fetch` + `ReadableStream` SSE** — chạy đồng nhất trên cả Deno (Supabase Edge) lẫn Node.js 22 (dev cục bộ & Electron Main) mà không thêm thư viện nặng.

### 2.2. Cơ chế định tuyến & chống gián đoạn (`FreeTierRouter`)
1. **Định tuyến theo năng lực (Capability-aware):**
   - Nếu lượt gửi có **hình ảnh** → chỉ chọn provider có `supportsVision = true` (ưu tiên Gemini Free → model Vision free khác).
   - Nếu lượt chỉ có chữ + công cụ LaTeX → chạy theo chuỗi `AI_PROVIDER_ORDER` cấu hình trên server (ví dụ: `gemini_primary,gemini_lite,groq,openrouter`).
2. **Tự động chuyển mạch trong suốt (Transparent Failover):**
   - Khi gọi provider #1 gặp `429` (hết quota) hoặc `500/502/503/timeout` **trước khi phát token đầu tiên**, Backend AI Gateway tự động thử provider #2 ngay trong cùng request và gắn cờ cooldown ngắn (60 giây) cho provider vừa gặp lỗi.
   - Người dùng không thấy lỗi vặt và không phải thao tác chọn lại model.
3. **Cấu hình động qua Supabase Secrets (Zero-Update Switching):**
   ```env
   AI_PROVIDER_ORDER=gemini_primary,gemini_lite,groq,openrouter
   GEMINI_API_KEY=...
   GEMINI_PRIMARY_MODEL=gemini-2.5-flash
   GEMINI_LITE_MODEL=gemini-2.5-flash-lite
   GROQ_API_KEY=...
   GROQ_MODEL=llama-3.3-70b-versatile
   OPENROUTER_API_KEY=...
   OPENROUTER_MODEL=qwen/qwen3-coder:free
   AI_ALLOW_GUEST=true
   AI_GUEST_DAILY_TURNS=15
   AI_USER_DAILY_TURNS=100
   AI_USER_RPM=15
   ```
4. **Kiểm soát hạn mức công bằng (Fair-Use Rate Limiting) & Quyền truy cập:**
   - **Không bắt nhập API key.**
   - **Chế độ mặc định thân thiện nhất:**
     - Nếu người dùng **đã đăng nhập tài khoản Easy LaTeX miễn phí** (qua hệ thống email/mật khẩu có sẵn trong `AccountManager`): cấp hạn mức cao (ví dụ 100 lượt/ngày, 15 request/phút) theo `account.id` lưu trong bảng PostgreSQL `ai.usage_counters`.
     - Nếu người dùng **chưa đăng nhập** (mở dự án local ngay lần đầu): hỗ trợ **dùng thử ngay lập tức (Guest Mode)** khi `AI_ALLOW_GUEST=true` với hạn mức bảo vệ chặt hơn (ví dụ 15 lượt/ngày theo hash IP + `deviceId` sinh ngẫu nhiên một lần trong Electron Main) — khi hết lượt dùng thử chỉ cần bấm **"Đăng nhập miễn phí để tiếp tục"** ngay trong khung chat (mở `AccountDialog` có sẵn, vẫn không cần nhập key).
5. **Thông báo minh bạch về gói miễn phí:**
   - Hiển thị 1 dòng ghi chú ngắn gọn, không gây phiền trong lần mở đầu tiên / phần thông tin AI: *"Đang dùng dịch vụ AI miễn phí của Easy LaTeX. Chỉ nội dung tệp liên quan trong cuộc trò chuyện được gửi để xử lý."*

---

## 3. Luồng thực thi & Bộ công cụ Chuyên biệt LaTeX (Viết, Chỉnh, Sửa, Xóa)

### 3.1. Vòng đời một lượt Agent (`AgentOrchestrator`)

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> PreparingContext: User gửi yêu cầu (+ tệp / vùng chọn / ảnh)
    PreparingContext --> StreamingTurn: Lưu dirty buffer & tạo Checkpoint Snapshot
    StreamingTurn --> AwaitingOutline: Chế độ "Duyệt dàn ý trước"
    AwaitingOutline --> StreamingTurn: User duyệt / chỉnh dàn ý
    AwaitingOutline --> Cancelled: User hủy

    StreamingTurn --> ToolPlanning: Backend trả về Tool Calls
    ToolPlanning --> AwaitingApproval: Xóa tệp/thư mục hoặc ghi đè lớn (>50%) hoặc chế độ Duyệt mọi bước
    ToolPlanning --> ExecutingTools: Tool đọc hoặc viết/sửa được phép tự áp dụng
    AwaitingApproval --> ExecutingTools: User bấm Chấp nhận
    AwaitingApproval --> StreamingTurn: User bấm Từ chối (báo lại cho LLM điều chỉnh)

    ExecutingTools --> Compiling: Agent gọi compile_project
    Compiling --> StreamingTurn: Lỗi biên dịch (retry <= 3) -> tự sửa
    Compiling --> StreamingTurn: Biên dịch thành công -> tóm tắt kết quả
    ExecutingTools --> StreamingTurn: Gửi Tool Results cho bước LLM tiếp theo

    StreamingTurn --> Completed: Hoàn tất trả lời cuối
    StreamingTurn --> Error: Lỗi mạng / hết hạn mức ngày / chạm max steps
    StreamingTurn --> Cancelled: User bấm Dừng (AbortController)
    ExecutingTools --> Cancelled: User bấm Dừng
    Compiling --> Cancelled: User bấm Dừng (hủy Docker compile)
    Completed --> Idle
    Error --> Idle
    Cancelled --> Idle
```

### 3.2. Bộ công cụ LaTeX (`LatexToolRegistry`)

Mọi tham số đều kiểm định bằng `zod` và thực thi qua `WorkspaceAdapter` (kế thừa 100% kiểm tra đường dẫn, chống symlink, chặn `.git`/`.easy-latex`/`node_modules` của [FileManager.ts](../apps/desktop/src/main/services/filesystem/FileManager.ts)):

| Nhóm | Công cụ | Chức năng & Cơ chế bảo vệ |
| --- | --- | --- |
| **Đọc & Phân tích** *(tự chạy)* | `list_project_files` | Liệt kê cây tệp dự án, đánh dấu `rootDocument` và tệp đang mở. |
| | `read_file` | Đọc tệp văn bản theo khoảng dòng (`startLine`, `endLine`) có đánh số dòng (tối đa ~400 dòng/lần để tiết kiệm context). |
| | `search_project` | Tìm chuỗi / regex trên toàn bộ `.tex`, `.bib`, `.sty`, `.cls` (tra cứu `\label`, `\ref`, `\cite`, `\input`, tiêu đề mục). |
| | `get_document_outline` | Dùng `parseOutline()` từ `@easy-latex/latex` + dựng cây `\input`/`\include` trả về dàn ý kèm phạm vi dòng. |
| | `get_compile_diagnostics` | Đọc lỗi/cảnh báo mới nhất đã phân tích từ `CompileResult` (`parseLatexLog()`). |
| **Viết, Chỉnh & Sửa** *(tự áp dụng + Diff + Hoàn tác)* | `create_file` | Tạo tệp mới (`.tex`, `.bib`, `.sty`, ...); từ chối ghi đè nếu đã tồn tại. |
| | `edit_file_patch` | **Công cụ chỉnh sửa chủ lực.** Thay thế đoạn `oldText` → `newText` khớp duy nhất trong tệp, bảo toàn nguyên vẹn preamble, comment và nội dung ngoài phạm vi. |
| | `write_file` | Ghi toàn bộ tệp (dùng khi tạo bản nháp mới hoặc tái cấu trúc lớn). Nếu ghi đè làm mất >50% tệp đang có nội dung, tự động bật **thẻ xác nhận**. |
| | `move_or_rename_path` | Gọi `WorkspaceManager.movePath()`, tự cập nhật `rootDocument` và quét/cập nhật các lệnh `\input`/`\include` liên quan. |
| | `set_project_config` | Đổi `rootDocument` hoặc `compilerEngine` (`pdflatex` ↔ `xelatex` ↔ `lualatex`, ví dụ tự chuyển `xelatex` khi cần `fontspec` cho tiếng Việt). |
| **Xóa** *(bảo vệ cấp cao)* | `delete_section_or_block` | Xóa đoạn/mục trong tệp qua patch có kiểm tra cân bằng `\begin`/`\end`, hiện diff đỏ và hoàn tác 1-click. |
| | `delete_path` | Gọi `WorkspaceManager.removePath()`. **Luôn tạm dừng chờ xác nhận tường minh** kèm: đường dẫn chính xác, số tệp nếu là thư mục, cảnh báo nếu là `rootDocument` hoặc đang được tham chiếu bởi `\input`/`\include`/`\includegraphics`/`\bibliography` ở tệp khác, và **sao lưu vào Checkpoint trước khi xóa** để vẫn khôi phục được. |
| **Biên dịch & Tự sửa** | `compile_project` | Gọi `CompileManager.build()` trong Docker TeX Live 2026 không mạng; trả về lỗi/cảnh báo cấu trúc + đoạn log đã lọc gọn. Tự động sửa lỗi và biên dịch lại tối đa **3 lần/lượt**. |

### 3.3. Kiểm tra tĩnh nhanh LaTeX & Quy tắc Tiếng Việt / Visual Mode
- Bổ sung bộ tiện ích nhẹ (<5ms) trong `packages/latex/src/validation/`:
  - `latexValidator.ts`: Kiểm tra cân bằng `\begin{...}`/`\end{...}` và dấu ngoặc `{}` (bỏ qua comment `%`, `verbatim`, `lstlisting`) ngay sau khi Agent sinh patch.
  - `referenceAnalyzer.ts`: Quét tất cả tham chiếu `\input`, `\include`, `\includegraphics`, `\bibliography`, `\addbibresource` để cảnh báo tác động trước khi xóa hoặc đổi tên tệp.
  - `unifiedDiff.ts`: Sinh diff theo dòng có cấu trúc hiển thị trong UI.
- Trong `ContextBuilder` (System Prompt): nhúng quy tắc sinh LaTeX chuẩn tiếng Việt (`utf8` + `T5` + `babel`/`vietnamese` cho `pdflatex`, hoặc `fontspec` cho `xelatex`), và ưu tiên cấu trúc chuẩn (`\section`, `itemize`/`enumerate`, `tabular`, công thức chuẩn KaTeX) để tài liệu do Agent tạo **mở và chỉnh sửa trực tiếp được trong chế độ Visual** theo đúng [PRODUCT_SPEC.vi.md](PRODUCT_SPEC.vi.md).

---

## 4. Đồng bộ Editor, Checkpoint Hoàn tác & Giao diện Người dùng

### 4.1. Checkpoint & Tránh xung đột bộ đệm
1. **Checkpoint tự động (`CheckpointManager`):** Lưu bản chụp nguyên trạng các tệp bị thay đổi/xóa trước mỗi lượt Agent vào `.easy-latex/agent/snapshots/<turnId>/` (giữ tối đa 20 lượt gần nhất / 50 MB). Bấm **"Hoàn tác lượt này"** sẽ khôi phục toàn bộ (xóa tệp Agent vừa tạo, trả lại nội dung cũ của tệp vừa sửa, phục hồi tệp vừa xóa).
2. **Cập nhật `.gitignore` mẫu:** Sửa `INITIAL_GITIGNORE` trong [WorkspaceManager.ts](../apps/desktop/src/main/services/workspace/WorkspaceManager.ts) từ `.easy-latex/build/` thành `.easy-latex/` để lịch sử chat và snapshot không bị đẩy nhầm lên Git.
3. **Đồng bộ mượt với [useWorkspaceController.ts](../apps/desktop/src/renderer/hooks/useWorkspaceController.ts):**
   - Trước khi gửi lượt Agent: tự lưu tệp đang mở nếu đang ở trạng thái `modified`.
   - Khi Agent ghi tệp đang mở: sự kiện `ai:event` (`file-mutated`) báo cho `useWorkspaceController` biết thay đổi do Agent tạo → nạp lại nội dung mới sạch sẽ cho cả `Code` và `Visual` mà không bật cảnh báo giả `Changed on disk`, đánh dấu `pdfStale = true` và làm mới `ProjectExplorer` / `FileOutline`.
   - Khi Agent chạy biên dịch trung gian trong vòng lặp tự sửa lỗi: giữ nguyên người dùng ở panel AI thay vì đột ngột chuyển sang PDF khi còn lỗi; hiện nút **"Xem PDF"** (hoặc tự chuyển khi biên dịch cuối thành công).

### 4.2. Thiết kế `AiChatPanel.tsx` (Tuân thủ [DESIGN.md](design/DESIGN.md))
- **Trạng thái mặc định mở là dùng ngay:** Không hiện thông báo *"Chưa kết nối"* hay form đòi nhập API key. Khi mở dự án, ô nhập liệu **đã bật sẵn sàng** (chỉ hiện thanh nhỏ mời đăng nhập miễn phí nếu server tắt chế độ Guest hoặc khi Guest dùng hết lượt ngày).
- **Thanh đầu panel:** Chọn cuộc trò chuyện / `+ Cuộc trò chuyện mới`, bộ chuyển chế độ **Thực thi ngay | Duyệt dàn ý | Chỉ hỏi đáp**, biểu tượng bánh răng nhỏ mở `AiSettingsDialog` (chỉnh chính sách duyệt thay đổi, tự động biên dịch, và mục thu gọn *Nâng cao: Dùng API Key riêng / Ollama*).
- **Dòng thời gian tin nhắn (`AiMessageList`):**
  - Render Markdown + toán học bằng `katex` (đã cài sẵn).
  - `AiToolCallCard`: Các dòng hoạt động gọn gàng (`Đọc main.tex`, `Sửa sections/ch1.tex (+15 -3)`, `Biên dịch pdflatex · Thành công`), bấm vào tên tệp nhảy thẳng tới dòng tương ứng trong Editor.
  - `AiOutlineCard`: Thẻ xem và chỉnh trực tiếp dàn ý ở chế độ *Duyệt dàn ý trước*, kèm nút **Duyệt & Tạo bản nháp**.
  - `AiApprovalCard`: Thẻ xác nhận bắt buộc cho thao tác **xóa tệp/thư mục** (liệt kê các tệp đang tham chiếu) hoặc ghi đè lớn, kèm `AiDiffView` và nút **Chấp nhận / Từ chối**.
  - Thanh tổng kết lượt: Liệt kê tệp đã tạo/sửa/xóa + nút `Xem Diff`, `Hoàn tác`, `Xem PDF`.
- **Khung nhập (`AiComposer`):**
  - Đa dòng (`Enter` gửi, `Shift+Enter` xuống dòng), nút Gửi / Dừng.
  - Gắn ngữ cảnh: `@tệp`, đoạn đang chọn từ Code/Visual (*"Sửa phần này với AI"*), nút nhanh *"Sửa lỗi biên dịch"* khi có `diagnostics`, đính kèm ảnh & mở tệp ZIP (Giai đoạn 4).
  - Hiển thị nhẹ nhàng trạng thái hạn mức miễn phí khi sắp chạm ngưỡng (không gây rối khi còn nhiều lượt).

---

## 5. Cấu trúc Tệp Dự kiến trong Monorepo

### 5.1. `packages/shared-types/`
- `src/AiAgent.ts` *(mới)*: Toàn bộ kiểu cho Gateway request/response (`AiTurnRequest`, `AiGatewayEvent`), Provider status, Session, Message, ToolCall, DiffHunk, ApprovalRequest, OutlineProposal, CheckpointSummary, `AiDesktopApi`.
- `src/DesktopApi.ts`, `src/index.ts` *(sửa)*: Thêm `ai: AiDesktopApi`.

### 5.2. `packages/latex/`
- `src/validation/latexValidator.ts` *(mới)*
- `src/validation/referenceAnalyzer.ts` *(mới)*
- `src/diff/unifiedDiff.ts` *(mới)*
- `src/index.ts` *(sửa)*

### 5.3. `apps/api/` & `supabase/` (Backend AI Gateway Miễn phí)
- `supabase/migrations/<timestamp>_ai_usage.sql` *(mới)*: Bảng `ai.usage_counters` theo dõi hạn mức công bằng theo ngày/phút cho tài khoản và guest.
- `apps/api/src/ai/providers/gemini.ts` *(mới)*: Adapter Google AI Studio Free Tier thuần Web `fetch` SSE (hỗ trợ text, vision, function calling).
- `apps/api/src/ai/providers/openaiCompatible.ts` *(mới)*: Adapter thuần Web `fetch` SSE cho Groq Free Tier, OpenRouter `:free`, Mistral/Cerebras Free Tier.
- `apps/api/src/ai/router.ts` *(mới)*: Bộ định tuyến theo năng lực (Vision/Tools) + chuỗi Auto-Fallback + cooldown khi gặp `429/503`.
- `apps/api/src/ai/rateLimit.ts` *(mới)*: Kiểm soát RPM và hạn mức ngày trong PostgreSQL.
- `apps/api/src/ai/aiRoutes.ts` *(mới)*: Cung cấp `GET /ai/status` và `POST /ai/turn` (streaming SSE chuẩn hóa).
- `apps/api/src/supabase-handler.ts`, `apps/api/src/supabase-runtime.ts`, `apps/api/src/server.ts` *(sửa)*: Gắn tuyến `/ai/*` vào cả Edge Function và local Fastify dev server.

### 5.4. `apps/desktop/src/main/` & `preload/`
- `services/ai/GatewayLlmProvider.ts` *(mới)*: Gọi `EASY_LATEX_API_URL/ai/turn` (kèm token `AccountManager` nếu đã đăng nhập hoặc `deviceId` cho Guest), đọc SSE stream và hỗ trợ hủy qua `AbortSignal`.
- `services/ai/DirectLlmProvider.ts` *(mới — tùy chọn nâng cao)*: Kết nối trực tiếp Ollama cục bộ hoặc BYOK key lưu qua `SecureSessionStorage`.
- `services/ai/AiConfigService.ts` *(mới)*
- `services/ai/tools/WorkspaceAdapter.ts` *(mới)*: `LocalWorkspaceAdapter` (Giai đoạn 2) & `SharedWorkspaceAdapter` (Giai đoạn 4).
- `services/ai/tools/LatexToolRegistry.ts` *(mới)*
- `services/ai/CheckpointManager.ts` *(mới)*
- `services/ai/SessionStore.ts` *(mới)*
- `services/ai/ContextBuilder.ts` *(mới)*
- `services/ai/AgentOrchestrator.ts` *(mới)*
- `services/ai/ZipImportService.ts` *(mới — Giai đoạn 4)*
- `ipc/ai.ipc.ts` *(mới)*, `ipc/channels.ts`, `ipc/validation.ts`, `main/index.ts`, `preload/desktop-api.ts` *(sửa)*.

### 5.5. `apps/desktop/src/renderer/`
- `features/ai/useAiAgentController.ts` *(mới)*
- `features/ai/AiChatPanel.tsx` *(nâng cấp)*
- `features/ai/AiMessageList.tsx`, `AiToolCallCard.tsx`, `AiApprovalCard.tsx`, `AiOutlineCard.tsx`, `AiDiffView.tsx`, `AiComposer.tsx`, `AiSettingsDialog.tsx` *(mới)*
- `components/WorkspaceFrame.tsx`, `App.tsx`, `hooks/useWorkspaceController.ts`, `features/collaboration/SharedWorkspace.tsx`, `styles/app.css` *(sửa)*.

---

## 6. Lộ trình Triển khai Chi tiết (5 Giai đoạn)

Mỗi giai đoạn kết thúc phải vượt qua đầy đủ các cổng kiểm định: `npm run lint`, `npm run typecheck`, `npm test`, `npm run build` và `npm run supabase:build` (khi chạm `apps/api`).

### Giai đoạn 1: Backend AI Gateway Miễn phí (Auto-Fallback) & Streaming Chat Zero-Key
- **Backend (`apps/api` + `supabase`):**
  1. Khai báo hợp đồng trong `packages/shared-types/src/AiAgent.ts`.
  2. Viết `gemini.ts` và `openaiCompatible.ts` thuần Web `fetch` SSE (tương thích hoàn toàn [supabase-build.mjs](../scripts/supabase-build.mjs)).
  3. Xây dựng `router.ts` (ưu tiên Gemini Free → Gemini Flash-Lite → Groq Free → OpenRouter `:free`, tự động failover khi gặp `429/503`) và `rateLimit.ts` + migration `ai.usage_counters`.
  4. Gắn `GET /ai/status` và `POST /ai/turn` vào `supabase-handler.ts`, `supabase-runtime.ts`, `server.ts`.
- **Desktop (`apps/desktop`):**
  5. Viết `GatewayLlmProvider`, `SessionStore`, `ai.ipc.ts`, `preload/desktop-api.ts`.
  6. Nâng cấp [AiChatPanel.tsx](../apps/desktop/src/renderer/features/ai/AiChatPanel.tsx) hoạt động **ngay không cần nhập key**, hỗ trợ streaming, nút Dừng, quản lý phiên chat, và hiển thị luồng mời đăng nhập miễn phí 1 chạm khi hết lượt dùng thử Guest.
- **Nghiệm thu:** Mở app (dev với `.env.local` hoặc Supabase Edge đã set `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY`) → mở dự án → gõ tin nhắn trong khung AI là trả lời streaming ngay lập tức, không cần nhập key; mô phỏng Provider #1 trả về `429` thì tự động chuyển mượt sang Provider #2.

### Giai đoạn 2: Lõi LaTeX Agent — Đọc, Viết, Chỉnh, Sửa, Xóa & Hoàn tác
- **Công việc:**
  1. Xây dựng `latexValidator.ts`, `referenceAnalyzer.ts`, `unifiedDiff.ts` trong `packages/latex`.
  2. Triển khai `LocalWorkspaceAdapter`, `LatexToolRegistry`, `CheckpointManager`, `ContextBuilder`, `AgentOrchestrator`.
  3. Xây dựng `AiToolCallCard`, `AiApprovalCard`, `AiDiffView` và nút **Hoàn tác lượt này**.
  4. Kết nối đồng bộ [useWorkspaceController.ts](../apps/desktop/src/renderer/hooks/useWorkspaceController.ts) (lưu dirty buffer trước lượt, nhận `file-mutated` nạp lại Code & Visual không gây xung đột giả).
  5. Cập nhật `INITIAL_GITIGNORE` trong [WorkspaceManager.ts](../apps/desktop/src/main/services/workspace/WorkspaceManager.ts) thành `.easy-latex/`.
- **Nghiệm thu:** Agent viết mới báo cáo LaTeX nhiều tệp, sửa cục bộ 1 mục giữ nguyên phần còn lại, đổi tên tệp kèm cập nhật `\input`, dừng hỏi xác nhận kèm danh sách tham chiếu trước khi xóa tệp, và khôi phục hoàn hảo khi bấm **Hoàn tác**.

### Giai đoạn 3: Tự động Biên dịch & Tự sửa lỗi + Duyệt Dàn ý + Sửa vùng chọn
- **Công việc:**
  1. Tích hợp `compile_project` với [CompileManager.ts](../apps/desktop/src/main/services/compiler/CompileManager.ts) (tối đa 3 lần tự sửa/lượt, lọc log gọn, không giật chuyển tab PDF giữa các lần lỗi).
  2. Xây dựng chế độ **Duyệt dàn ý trước** (`AiOutlineCard`) song song với **Thực thi ngay**.
  3. Thêm nút **"Sửa phần này với AI"** từ vùng chọn trong Code và Visual mode, đính kèm `@tệp`, và nút nhanh **"Sửa lỗi biên dịch"**.
  4. Thêm tùy chọn nâng cao (thu gọn) trong `AiSettingsDialog` cho chính sách duyệt thay đổi, bật/tắt tự biên dịch, và tùy chọn Ollama/BYOK cho người dùng chuyên sâu.
- **Nghiệm thu:** Hoàn thành trọn vẹn luồng tạo báo cáo tiếng Việt từ chữ trong [PRODUCT_SPEC.vi.md](PRODUCT_SPEC.vi.md): tạo bản nháp (ngay hoặc qua duyệt dàn ý), tự biên dịch & tự sửa lỗi LaTeX ra PDF, rút gọn một mục giữ nguyên nội dung ngoài phạm vi, mở chỉnh mượt trên Visual và xuất PDF cuối.

### Giai đoạn 4: Đầu vào Ảnh (Vision), Dự án ZIP & Dự án Cộng tác (`SharedWorkspace`)
- **Công việc:**
  1. Đính kèm ảnh (chọn tệp / kéo-thả / dán clipboard) trong `AiComposer` → định tuyến tự động qua provider hỗ trợ Vision (Gemini Free ưu tiên) để đọc công thức, bảng số liệu, đề bài, bố cục.
  2. Xây dựng `ZipImportService` trong Electron Main (kiểm tra chống zip-slip, chặn symlink, giới hạn kích thước/số tệp) giúp mở dự án `.zip` để Agent chỉnh sửa và biên dịch.
  3. Triển khai `SharedWorkspaceAdapter` tích hợp với [SharedWorkspace.tsx](../apps/desktop/src/renderer/features/collaboration/SharedWorkspace.tsx): khóa chế độ đọc cho `viewer`, tôn trọng `Edit lease` khi sửa tệp chia sẻ và dẫn người dùng bấm **Done** đẩy lên Supabase.
- **Nghiệm thu:** Đạt đủ 3 bộ đầu vào (chữ, ảnh, ZIP) trong [PRODUCT_SPEC.vi.md](PRODUCT_SPEC.vi.md) và hoạt động an toàn trên dự án cộng tác.

### Giai đoạn 5: Kiểm thử Tự động, Triển khai Edge & Nghiệm thu Chất lượng
- **Công việc:**
  1. Bộ test tự động toàn diện:
     - `apps/api/test/ai-gateway.spec.ts`: test parse SSE Gemini & OpenAI-compatible, test **auto-failover khi gặp 429/503**, test rate limit theo user & guest, test từ chối payload vượt ngưỡng.
     - `packages/latex/test/`: `latexValidator.spec.ts`, `referenceAnalyzer.spec.ts`, `unifiedDiff.spec.ts`.
     - `apps/desktop/test/`: `AiToolSecurity.spec.ts` (chặn path traversal, bắt buộc duyệt xóa, rollback khôi phục tệp đã xóa), `AgentOrchestrator.spec.ts` (vòng lặp tự sửa biên dịch, hủy giữa chừng), `AiChatPanel.spec.tsx`.
  2. Chạy `npm run supabase:build` kiểm tra bundle Edge Function sạch (không lọt secret/Node built-in cấm) và viết hướng dẫn nạp Supabase Secrets cho các API key miễn phí trong `docs/`.
  3. Nghiệm thu thực tế với Docker compiler (`npm run compiler:test`) và rà soát đầy đủ checklist mục 20 của [DESIGN.md](design/DESIGN.md) (WCAG 2.2 AA, bàn phím, 200% zoom, cửa sổ hẹp 960–1279px, reduced motion).

---

## 7. Lưu ý Vận hành & Bảo mật

| Rủi ro | Biện pháp kiểm soát |
| --- | --- |
| Lộ API key miễn phí qua gói cài đặt Desktop | Toàn bộ key nằm trong Supabase Edge Secrets / `.env.local` ở server; Desktop app không bao giờ chứa hay nhận key. |
| Hết quota phút/ngày (429) trên 1 nhà cung cấp miễn phí | Chuỗi **Auto-Fallback** (`Gemini Flash` → `Gemini Flash-Lite` → `Groq` → `OpenRouter :free`) tự chuyển mạch trong suốt + giới hạn công bằng theo người dùng/guest. |
| LLM sửa hỏng hoặc xóa nhầm nội dung quan trọng | Bắt buộc patch khớp chính xác (`edit_file_patch`), bắt buộc xác nhận tường minh khi xóa tệp/thư mục kèm cảnh báo tham chiếu, và sao lưu `Checkpoint` tự động cho Hoàn tác 1-click. |
| Vòng lặp tự sửa lỗi biên dịch chạy vô hạn | Giới hạn cứng `maxToolSteps = 15`, `maxCompileRetries = 3`, nút **Dừng** hủy tức thì cả API stream và Docker compiler. |
| Prompt injection nằm trong tệp `.tex` từ ZIP lạ | Cô lập dữ liệu tool trong ranh giới rõ ràng; không có công cụ chạy shell; Docker biên dịch không mạng & tắt `--shell-escape`; thao tác xóa tệp luôn cần xác nhận thủ công. |
