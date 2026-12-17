# Easy LaTeX

[English](README.md) · [![Trạng thái kiểm thử](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml?query=branch%3Amain)

**Easy LaTeX là ứng dụng soạn thảo LaTeX trên máy tính, được thiết kế theo hướng AI-first.** Từ mô tả của bạn, trợ lý AI có thể viết bản nháp cho một báo cáo, bài nghiên cứu hay bộ bài tập rồi biên dịch thành PDF. Bạn đọc lại và chỉnh công thức, bảng biểu trong **Visual**. Khi cần sửa trực tiếp một lệnh LaTeX, bạn mở **Code**.

Ngoài trợ lý tích hợp **Easy LaTeX Free**, bạn có thể thêm các mô hình OpenAI qua Codex bằng tài khoản **ChatGPT**, dùng **Claude** của Anthropic hoặc kết nối **Gemini** qua **Google Antigravity**.

![Bản thảo về nhiệt độ cà phê trong Visual. Bên cạnh là khung AI với yêu cầu giải thích phép tính và biên dịch PDF.](docs/images/ai-workspace.png)

## Tạo dự án từ mẫu

Mở **Templates** ở thanh bên để xem 36 mẫu, gồm 18 mẫu tiếng Việt và 18 mẫu tiếng Anh. Lọc theo nhóm hoặc ngôn ngữ, hoặc gõ từ khóa không dấu như `khoa luan` hay `de thi`. Chọn một mẫu để xem từng trang, đặt tên rồi bấm **Create project**. Bạn cũng có thể chọn mẫu trong **New project** hoặc giữ **Blank document** để bắt đầu với trang trắng.

Mỗi dự án có thư mục riêng. Ví dụ, mẫu khóa luận tách các chương thành tệp `.tex`, còn mẫu **Research paper** có sẵn `references.bib`. [Xem thư viện mẫu](docs/images/templates.png)

## Kết nối và chọn mô hình AI

Mở khung **AI**, rồi bấm biểu tượng bánh răng để vào **AI Settings**. Nếu thấy nút **Install** bên cạnh dịch vụ muốn dùng, hãy bấm để cài công cụ kết nối. Sau đó, chọn **Sign in** để đăng nhập hoặc **API key** để nhập khóa API.

| Mô hình muốn dùng | Mục cần chọn trong ứng dụng | Cách kết nối |
| --- | --- | --- |
| Các mô hình OpenAI mà Codex hỗ trợ | **Codex (OpenAI)** | Đăng nhập bằng tài khoản ChatGPT hoặc nhập khóa API của OpenAI. |
| Claude | **Claude (Anthropic)** | Đăng nhập bằng tài khoản Claude hoặc nhập khóa API của Anthropic. |
| Gemini | **Gemini (Antigravity)** | Đăng nhập bằng tài khoản Google qua Antigravity hoặc nhập khóa API Gemini. |

![Cửa sổ AI Settings của Easy LaTeX với các mục Codex (OpenAI), Claude (Anthropic) và Gemini (Antigravity).](docs/images/ai-providers.png)

Đóng cửa sổ cài đặt, rồi bấm vào **tên mô hình ngay dưới ô nhập tin nhắn**. Trong danh sách **Model**, chọn mô hình bạn muốn dùng. Danh sách này phụ thuộc vào các dịch vụ đã kết nối và quyền truy cập của tài khoản. Để thêm một kết nối khác, chọn **Manage agents**.

## Chạy thử trên máy

Để chạy ứng dụng từ mã nguồn, bạn cần Node.js và npm. Ví dụ này đã được thử với Node.js 22.18 và npm 10. Mở terminal và chạy lần lượt các lệnh sau.

```bash
git clone https://github.com/Huydinh2106/easy-lateX.git
cd easy-lateX
npm ci
npm run dev
```

Trong thư mục `examples/cooling-curve` có một báo cáo ngắn giải thích nhiệt độ cà phê thay đổi thế nào theo thời gian. Sao chép thư mục này ra nơi bạn muốn lưu bài. Trong ứng dụng, vào **Projects → Open project** rồi chọn thư mục vừa sao chép. [Xem báo cáo mẫu](examples/cooling-curve/main.tex)

1. **Giao việc cho AI.** Mở khung **AI** trên thanh công cụ và chọn chế độ **Agent** để trợ lý có thể sửa tài liệu. Thử gửi yêu cầu sau.

   > Trong mục “A simple model”, thêm phép tính giải thích vì sao sau 20 phút cà phê còn 35 °C. Giữ nguyên bảng số liệu, sau đó biên dịch lại PDF.

   Khi trợ lý làm xong, chọn **View diff** để xem từng dòng đã sửa. Chọn **Undo turn** nếu muốn hoàn tác lượt sửa vừa rồi.

2. **Chỉnh bản thảo trong Visual.** Đọc phần giải thích vừa thêm, đổi tiêu đề hoặc sửa một ô trong bảng. Để xem tài liệu sau khi dàn trang, chọn **PDF** rồi bấm **Recompile**. [Xem giao diện Visual](docs/images/visual-editor.png)
3. **Yêu cầu sửa ngay trên PDF.** Kéo chọn đoạn văn trong bản PDF vừa biên dịch, bấm **Edit with AI**, nhập “Rút gọn đoạn này còn hai câu, giữ nguyên các số liệu” rồi nhấn **Enter**. Ở chế độ **Agent**, AI sẽ tìm đoạn tương ứng trong mã LaTeX để sửa và biên dịch lại. Chọn **Open AI chat** để xem phản hồi hoặc duyệt yêu cầu của AI.
4. **Mở Code khi cần sửa mã LaTeX.** Mở tệp `main.tex` trong chế độ **Code**. Khi đã biên dịch tài liệu, bạn có thể nhấp đúp vào dòng chứa phương trình để tìm phương trình đó trên trang PDF. [Xem mã nguồn cạnh bản PDF](docs/images/editor-and-pdf.png)

Trợ lý AI cần kết nối mạng. Phần biên dịch chạy trên máy của bạn. Lần đầu, ứng dụng tải TeX Live và các gói cần thiết cho tài liệu. Sau đó, bạn có thể tiếp tục chỉnh sửa và biên dịch tài liệu đó khi ngoại tuyến.

## Bên trong ứng dụng

Easy LaTeX dùng Agent Client Protocol (ACP) để kết nối với các trợ lý bên ngoài. Qua Model Context Protocol (MCP), các trợ lý này có thể dùng những công cụ của trình soạn thảo, chẳng hạn lấy đoạn văn đang chọn hoặc đọc lỗi biên dịch. [Các công cụ dành cho AI](apps/desktop/src/mcp/tools)

- **Trợ lý AI làm việc ngay trên bản thảo.** Trợ lý có thể đọc đoạn văn bạn đang chọn, nội dung chưa lưu và thông báo lỗi từ trình biên dịch. Nếu bản nháp có lỗi LaTeX, trợ lý có thể sửa tệp rồi biên dịch lại. Ứng dụng ghi lại thay đổi theo từng lượt. Nếu bạn đã tự sửa cùng một dòng, ứng dụng sẽ báo xung đột khi bạn hoàn tác lượt sửa của AI. [Cách tích hợp AI](docs/ai-integration.md) · [Kiểm thử sửa lỗi biên dịch](apps/desktop/test/CompileRepairLoop.spec.ts) · [Kiểm thử hoàn tác](apps/desktop/test/WorkspaceSyncAndCheckpoints.spec.ts)
- **Visual và Code cùng sửa một tài liệu.** Mọi thay đổi đối với tiêu đề, công thức và bảng trong Visual đều được ghi vào tệp `.tex`. Trong mục **Formula**, bạn còn có thể vẽ công thức hoặc chọn ảnh có sẵn. Ứng dụng dùng Pix2Text và ONNX Runtime để nhận dạng ngay trên máy sau khi tải mô hình 118 MB. Bạn xem lại biểu thức LaTeX trước khi chèn vào bài. [Mã xử lý tài liệu LaTeX](packages/latex/src)
- **Từ mã nguồn đến trang PDF.** CodeMirror 6 đảm nhiệm phần soạn mã. Ứng dụng dùng `latexmk` để chạy pdfLaTeX, XeLaTeX hoặc LuaLaTeX, rồi hiển thị PDF bằng PDF.js. SyncTeX giúp bạn đi từ một dòng mã đến vị trí tương ứng trong PDF và ngược lại. [Kiến trúc ứng dụng](docs/architecture.md)

Phần máy chủ dùng Supabase để quản lý tài khoản, quyền chỉnh sửa từng tệp và lịch sử phiên bản. Tính năng cộng tác trên ứng dụng desktop vẫn đang phát triển. Nút **Collaborate** hiện hiển thị thông báo “coming soon”. [Hướng dẫn cấu hình Supabase](docs/SUPABASE_CLOUD.vi.md)

## Kiểm thử và đóng gói

Chạy các lệnh sau tại thư mục gốc của repo để kiểm tra kiểu dữ liệu TypeScript, kiểm tra mã bằng ESLint và chạy bộ kiểm thử tự động.

```bash
npm run typecheck
npm run lint
npm test
```

GitHub Actions cũng kiểm thử phần API với PostgreSQL. Để kiểm tra quá trình biên dịch trên máy bằng các tài liệu mẫu, chạy `npm run compiler:test`. Để đóng gói ứng dụng cho hệ điều hành đang dùng, chạy `npm run package`. [Bộ tài liệu mẫu dùng để kiểm thử](apps/desktop/test/fixtures/compiler)
