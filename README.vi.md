# Easy LaTeX

[English](README.md) · [![CI](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml?query=branch%3Amain)

**Easy LaTeX là ứng dụng desktop AI-first để viết báo cáo, bài nghiên cứu và đề bài bằng LaTeX.** Bạn bắt đầu bằng cách mô tả tài liệu muốn viết. Agent có thể soạn bản nháp, sửa trực tiếp các tệp trong dự án, biên dịch PDF trên máy và đọc lỗi để sửa lại. Sau đó, bạn đọc và chỉnh bản thảo trong **Visual**. Khi cần can thiệp vào cú pháp LaTeX, bạn có thể mở **Code**.

![Khung AI cạnh bản thảo trong Visual, với yêu cầu mẫu giải thích phương trình và biên dịch PDF](docs/images/ai-workspace.png)

## Thử với một báo cáo ngắn

Chạy các lệnh sau trong terminal để mở ứng dụng. Ví dụ đã được kiểm tra với Node.js 22.18 và npm 10.

```bash
git clone https://github.com/Huydinh2106/easy-lateX.git
cd easy-lateX
npm ci
npm run dev
```

Tại màn hình **Projects**, chọn **Open project** và mở một bản sao của [thư mục ví dụ về nhiệt độ cà phê](examples/cooling-curve). Chọn **AI** trên thanh công cụ. Agent tích hợp **Easy LaTeX Free** dùng dịch vụ trực tuyến. Bạn cũng có thể cấu hình agent khác trong **AI settings**.

1. **AI — giao việc bằng lời.** Chọn chế độ **Agent** và thử gửi yêu cầu bên dưới. Sau khi agent sửa xong, chọn **View diff** để xem từng dòng thay đổi. Dùng **Undo turn** nếu bạn muốn thử một cách giải thích khác.

   > Thêm một ví dụ tính từng bước để giải thích vì sao sau 20 phút cà phê còn 35 °C. Giữ nguyên bảng và biên dịch lại PDF.

2. **Visual — đọc và chỉnh bản thảo.** Đọc lời giải ngay cạnh phương trình, đổi tên đề mục hoặc sửa bảng trực tiếp. Chọn **PDF → Recompile** để xem bản đã dàn trang. [Ảnh chế độ Visual](docs/images/visual-editor.png)
3. **Code — xem mã nguồn khi cần.** Mở `main.tex` trong **Code** rồi nhấp đúp vào dòng chứa phương trình để tìm vị trí tương ứng trên PDF. [Ảnh mã nguồn và PDF](docs/images/editor-and-pdf.png)

Lần biên dịch đầu tiên cần mạng để tải TeX Live. Khi đã có đủ gói cho tài liệu, bạn có thể soạn và biên dịch trên máy ngay cả khi ngoại tuyến.

## Agent làm việc với tài liệu như thế nào?

- **Đọc ngữ cảnh từ trình soạn thảo.** Agent có thể dùng đoạn văn đang chọn, nội dung chưa lưu và thông báo lỗi từ lần biên dịch gần nhất. Agent tích hợp sửa các tệp dự án trên máy. Agent bên ngoài kết nối qua Agent Client Protocol (ACP) và dùng các công cụ chuyên cho LaTeX qua Model Context Protocol (MCP). [Tích hợp agent](docs/ai-integration.md) · [Công cụ soạn thảo và biên dịch](apps/desktop/src/mcp/tools)
- **Dùng kết quả biên dịch để sửa bài.** Bạn có thể yêu cầu biên dịch ngay trong cùng lượt viết. Nếu gặp lỗi, agent có thể tìm dòng được báo, sửa mã và chạy lại. [Kiểm thử vòng lặp biên dịch và sửa lỗi](apps/desktop/test/CompileRepairLoop.spec.ts)
- **Xem lại và hoàn tác từng lượt.** Mỗi lượt chỉnh sửa có một checkpoint. Khi hoàn tác, ứng dụng có thể giữ những dòng bạn tự sửa sau đó và báo xung đột nếu hai thay đổi chồng lên nhau. [Mã xử lý checkpoint](apps/desktop/src/main/services/checkpoint/CheckpointService.ts) · [Kiểm thử hoàn tác](apps/desktop/test/WorkspaceSyncAndCheckpoints.spec.ts)

## Chỉnh trực quan, mã nguồn và PDF

Visual ghi thay đổi từ tiêu đề, công thức và bảng về cùng các tệp `.tex` mà agent đang sửa. Trong mục **Formula**, bạn có thể vẽ công thức hoặc tải ảnh, kiểm tra kết quả nhận dạng rồi chèn vào bài. Pix2Text chạy trên máy bằng ONNX Runtime sau lần đầu tải mô hình 118 MB.

Code dùng CodeMirror 6. Ứng dụng quản lý bộ TeX Live trên máy và gọi pdfLaTeX, XeLaTeX hoặc LuaLaTeX qua `latexmk`. PDF.js hiển thị kết quả. Mỗi bản PDF có dữ liệu SyncTeX riêng để tra cứu hai chiều giữa mã nguồn và trang đã dàn. [Kiến trúc desktop](docs/architecture.md) · [Gói xử lý LaTeX](packages/latex/src)

Backend Supabase tùy chọn quản lý tài khoản, quyền sửa theo từng tệp và lịch sử phiên bản. Nút **Collaborate** trong ứng dụng hiện hiển thị thông báo “coming soon”. [Hướng dẫn cấu hình Supabase](docs/SUPABASE_CLOUD.vi.md)

## Kiểm tra dự án

```bash
npm run typecheck
npm run lint
npm test
```

GitHub Actions còn build và kiểm thử API độc lập với PostgreSQL. Chạy `npm run compiler:test` để kiểm tra bằng bộ biên dịch TeX thật trên máy, hoặc `npm run package` để đóng gói ứng dụng. [Các tài liệu kiểm thử](apps/desktop/test/fixtures/compiler)
