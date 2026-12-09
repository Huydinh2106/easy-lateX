# Easy LaTeX

[English](README.md) · [![CI](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml?query=branch%3Amain)

Easy LaTeX là ứng dụng desktop để viết báo cáo, bài nghiên cứu và đề bài bằng LaTeX. Bạn có thể mở thư mục `.tex` có sẵn, sửa mã nguồn hoặc chỉnh công thức và bảng bằng giao diện trực quan, rồi biên dịch để xem PDF ngay bên cạnh. Bạn có thể làm việc với dự án trên máy mà không cần tài khoản.

![Mã LaTeX của ví dụ về nhiệt độ cà phê bên cạnh bản PDF vừa biên dịch trong Easy LaTeX](docs/images/editor-and-pdf.png)

[Mở mã nguồn của ví dụ](examples/cooling-curve/main.tex) · [Xem cùng tài liệu trong chế độ Visual](docs/images/visual-editor.png)

## Chạy thử

Ví dụ đã được kiểm tra với Node.js 22.18 và npm 10. Chạy các lệnh sau trong terminal để mở ứng dụng.

```bash
git clone https://github.com/Huydinh2106/easy-lateX.git
cd easy-lateX
npm ci
npm run dev
```

1. Tại màn hình **Projects**, chọn **Open project** và mở thư mục `examples/cooling-curve`.
2. Mở `main.tex`, chọn **PDF** ở thanh trên cùng rồi bấm **Recompile**. Lần đầu cần kết nối mạng để tải bộ biên dịch TeX Live. Khi đã có đủ gói cho tài liệu, bạn có thể biên dịch ngoại tuyến.
3. Trong chế độ **Code**, nhấp đúp vào dòng chứa phương trình để tìm vị trí tương ứng trên PDF. Chuyển sang **Visual**, sửa tiêu đề rồi biên dịch lại để xem thay đổi.

## Các tính năng chính

| Tính năng | Cách hoạt động |
| --- | --- |
| Soạn mã và chỉnh trực quan | CodeMirror 6 dùng để sửa mã nguồn. Chế độ Visual ghi thay đổi từ tiêu đề, công thức và bảng về cùng tệp `.tex`, đồng thời lập dàn ý theo thứ tự các tệp được chèn vào tài liệu. |
| Biên dịch trên máy | `latexmk` điều phối pdfLaTeX, XeLaTeX hoặc LuaLaTeX. PDF.js hiển thị kết quả. Mỗi bản PDF đi kèm dữ liệu SyncTeX riêng, nên khi lần biên dịch mới thất bại, bạn vẫn có thể tra ngược về mã nguồn từ bản xem trước đó. |
| Nhận dạng công thức | Vào **Visual → Formula** để vẽ công thức hoặc tải ảnh. Mô hình Pix2Text chạy bằng ONNX Runtime ngay trên máy. Bạn có thể kiểm tra mã LaTeX trước khi chèn. Lần đầu cần tải mô hình 118 MB. |
| Chỉnh sửa với AI | Agent có thể dùng đoạn văn bản đang chọn và thông báo lỗi từ trình biên dịch để sửa tài liệu. Bạn có thể xem các dòng đã thay đổi và hoàn tác từng lượt sửa. Ứng dụng kết nối với agent bên ngoài qua Agent Client Protocol (ACP). |

Repo cũng có backend Supabase để quản lý tài khoản, quyền chỉnh sửa theo từng tệp và lịch sử phiên bản. Nút **Collaborate** trong ứng dụng hiện hiển thị thông báo “coming soon”.

## Tìm hiểu mã nguồn

- [Kiến trúc desktop](docs/architecture.md) mô tả cách React giao tiếp với tiến trình chính của Electron qua lớp preload có kiểu dữ liệu. [Bộ kiểm thử kiến trúc](apps/desktop/test/ArchitectureAndSecurity.spec.ts) kiểm tra ranh giới giữa các lớp này.
- [Gói xử lý LaTeX](packages/latex/src) chứa phần phân tích tài liệu, tìm tệp gốc, đọc lỗi biên dịch và xử lý dữ liệu SyncTeX.
- [Tích hợp AI](docs/ai-integration.md) giải thích cách agent dùng công cụ của editor và trình biên dịch. [Dịch vụ checkpoint](apps/desktop/src/main/services/checkpoint/CheckpointService.ts) quản lý thay đổi và hoàn tác.
- [Hướng dẫn Supabase](docs/SUPABASE_CLOUD.vi.md) mô tả cách cấu hình API, PostgreSQL và kho lưu trữ tệp cho backend tùy chọn.

## Kiểm tra dự án

```bash
npm run typecheck
npm run lint
npm test
```

GitHub Actions còn build và kiểm thử API độc lập với PostgreSQL. Chạy `npm run compiler:test` để kiểm tra các bộ biên dịch TeX trên máy. [Các tài liệu kiểm thử](apps/desktop/test/fixtures/compiler) có ví dụ về tiếng Việt, danh mục tài liệu tham khảo, dự án nhiều tệp và lỗi biên dịch. Dùng `npm run package` để đóng gói ứng dụng cho máy của bạn.
