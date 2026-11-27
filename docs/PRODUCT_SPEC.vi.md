# Đặc tả sản phẩm Easy LaTeX

**Định hướng** · Tạo báo cáo LaTeX bằng AI Agent

## Mục tiêu sản phẩm

Easy LaTeX giúp sinh viên, nhà nghiên cứu và bất kỳ ai cần tạo báo cáo LaTeX mà không muốn học sâu về cú pháp. Người dùng giao yêu cầu bằng chữ, hình ảnh hoặc một tệp ZIP chứa mã nguồn LaTeX. AI Agent tạo hoặc chỉnh sửa báo cáo trong dự án, rồi biên dịch để người dùng xem và hoàn thiện kết quả.

## Vai trò của Agent, Visual và Code

| Thành phần | Vai trò trong luồng soạn báo cáo |
| --- | --- |
| AI Agent | Là điểm bắt đầu của một báo cáo mới. Agent tạo và sửa tài liệu, dùng trình biên dịch để kiểm tra kết quả và có thể xử lý lỗi LaTeX trong nội dung nó tạo. Người dùng có thể tiếp tục giao việc cho Agent khi đang chỉnh tài liệu. |
| Visual | Là nơi đọc và chỉnh trực tiếp các chi tiết như tiêu đề, đề mục và đoạn văn. Người dùng có thể tự sửa nhanh hoặc chỉ định một phần tài liệu để Agent chỉnh theo yêu cầu. |
| Code | Là chế độ tùy chọn dành cho người am hiểu LaTeX cần kiểm tra hoặc chỉnh mã nguồn. Agent, Visual và Code cùng làm việc trên một dự án. |

## Luồng sử dụng chính

1. Người dùng nhập yêu cầu bằng chữ, đưa hình ảnh hoặc đưa một tệp ZIP chứa dự án LaTeX. Họ có thể kèm chỉ dẫn bằng chữ khi gửi ảnh hoặc ZIP.
2. Người dùng chọn **Tạo bản nháp ngay** hoặc **Duyệt dàn ý trước**. Ở cách thứ hai, Agent đưa dàn ý để người dùng xem, chỉnh và duyệt trước khi tạo bản nháp.
3. Agent tạo hoặc chỉnh sửa dự án, chạy biên dịch và hiển thị PDF. Khi nội dung Agent tạo gặp lỗi LaTeX, Agent dùng thông tin từ trình biên dịch để sửa và thử lại.
4. Người dùng chỉnh chi tiết trong Visual hoặc yêu cầu Agent sửa một phần. Sau khi biên dịch lại, họ kiểm tra và lưu bản PDF hoàn chỉnh để nộp hoặc chia sẻ.

## Khoảng trống hiện tại

App đã có trình soạn Code, Visual và luồng biên dịch, xem PDF. Khung AI chat hiện hiển thị trạng thái chưa kết nối và nút gửi đang tắt. Phần cần xây dựng là AI Agent có thể thực hiện các thao tác trên dự án, đọc kết quả biên dịch và đưa người dùng từ yêu cầu ban đầu đến bản báo cáo có thể chỉnh sửa. [Khung AI chat](../apps/desktop/src/renderer/features/ai/AiChatPanel.tsx) · [Thiết kế Visual](design/DESIGN.md#visual-mode).

## Bản dùng thử đầu tiên

**Mốc đề xuất** · Dùng một báo cáo tiếng Việt làm bài nghiệm thu xuyên suốt. Chuẩn bị ba bộ đầu vào tương ứng để kiểm tra luồng từ chữ, từ ảnh và từ ZIP.

| Luồng | Tiêu chí nghiệm thu đề xuất |
| --- | --- |
| Tạo từ yêu cầu bằng chữ | Agent dùng đúng dữ kiện và cấu trúc đã yêu cầu để tạo dự án LaTeX. Bản nháp mở được trong Visual. |
| Tạo từ hình ảnh | Agent đọc được thông tin cần dùng trong ảnh mẫu và đưa thông tin đó vào đúng phần của báo cáo. |
| Làm việc từ tệp ZIP | App mở được dự án mẫu trong ZIP. Agent chỉnh báo cáo theo yêu cầu và biên dịch được dự án với các tệp và tài nguyên mà tài liệu tham chiếu. |
| Chọn cách bắt đầu | Chế độ tạo ngay đi thẳng đến bản nháp khi đủ thông tin. Chế độ duyệt dàn ý cho phép người dùng sửa và xác nhận dàn ý trước khi Agent tạo bản nháp. |
| Biên dịch và xử lý lỗi | Agent chạy trình biên dịch và hiển thị PDF thành công. Với một lỗi LaTeX có thể sửa trong bản nháp, Agent dùng thông tin lỗi để sửa và chạy lại. Nếu vẫn lỗi, app hiển thị trạng thái hiện tại và việc người dùng cần làm tiếp. |
| Yêu cầu Agent sửa một phần | Người dùng yêu cầu rút gọn một mục cụ thể trên bản đã tạo. Mục đó được cập nhật trong dự án, nội dung ngoài phạm vi yêu cầu giữ nguyên và PDF phản ánh bản mới sau khi biên dịch. |
| Chỉnh bằng Visual và lấy PDF | Người dùng sửa tiêu đề và một đoạn văn có dấu tiếng Việt, lưu, mở lại rồi lưu bản PDF cuối. PDF chứa các sửa đổi. Người dùng thực hiện toàn bộ bài nghiệm thu mà không cần mở Code. |

## Thứ tự triển khai đề xuất

1. Làm luồng từ yêu cầu bằng chữ đến bản PDF đầu tiên, gồm hai cách bắt đầu.
2. Bổ sung luồng nhận ảnh và mở dự án từ ZIP. Kiểm tra Agent có thể biên dịch và sửa lỗi trên các dự án mẫu.
3. Hoàn thiện việc sửa một phần bằng Agent, chỉnh chi tiết trong Visual và lưu bản PDF cuối.

## Quyết định còn mở

Chọn một báo cáo thực tế làm mẫu nghiệm thu và xác định người dùng sẽ đưa ảnh với mục đích gì trong luồng mẫu, chẳng hạn đọc số liệu, lấy nội dung từ ảnh đề bài hoặc tham khảo bố cục.
