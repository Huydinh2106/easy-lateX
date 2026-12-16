export const templateCategories = ["Academic", "Education", "Presentations", "Career", "Work"] as const;
export type TemplateCategory = typeof templateCategories[number];

export interface ProjectTemplate {
  id: string;
  title: string;
  category: TemplateCategory;
  language: "vi" | "en";
  description: string;
  keywords: string;
}

export const projectTemplates: readonly ProjectTemplate[] = [
  {
    id: "thesis-vi", title: "Khóa luận tốt nghiệp", category: "Academic", language: "vi",
    description: "Trang bìa, mục lục, chương tách tệp và phụ lục.",
    keywords: "thesis dissertation luận văn báo cáo"
  },
  {
    id: "portfolio", title: "Design portfolio", category: "Career", language: "en",
    description: "A two-page case study with editable mockups and a before-and-after comparison.",
    keywords: "project ux ui product design hồ sơ năng lực thiết kế sản phẩm dự án"
  },
  {
    id: "event-vi", title: "Áp phích sự kiện", category: "Presentations", language: "vi",
    description: "Poster ngang có lịch, địa điểm và hình minh họa thiên văn bằng TikZ.",
    keywords: "event poster invitation astronomy thông báo câu lạc bộ sự kiện"
  },
  {
    id: "research-paper", title: "Research paper", category: "Academic", language: "en",
    description: "Two columns with an abstract, a table and BibTeX references.",
    keywords: "article journal bài báo nghiên cứu khoa học"
  },
  {
    id: "geometry-vi", title: "Phiếu học tập Hình học", category: "Education", language: "vi",
    description: "Tam giác vẽ bằng TikZ, ba bài tập và lời giải có thể bật khi in.",
    keywords: "geometry worksheet math triangle toán lớp 8 đường trung bình hình tam giác"
  },
  {
    id: "defense-vi", title: "Bảo vệ khóa luận", category: "Presentations", language: "vi",
    description: "Slide Beamer 16:9 từ câu hỏi nghiên cứu đến kết luận.",
    keywords: "thesis defense slides thuyết trình luận văn"
  },
  {
    id: "technical-note", title: "Programming note", category: "Academic", language: "en",
    description: "A Python listing with line numbers, a recurrence and a worked example.",
    keywords: "algorithm code listings technical note thuật toán lập trình mã nguồn tin học"
  },
  {
    id: "cv-vi", title: "CV hai cột", category: "Career", language: "vi",
    description: "Kinh nghiệm, kỹ năng và dự án cá nhân trên một trang.",
    keywords: "resume hồ sơ xin việc tuyển dụng"
  },
  {
    id: "gantt", title: "Gantt chart", category: "Work", language: "en",
    description: "An eight-week schedule with editable task bars, milestones and owners.",
    keywords: "timeline planning project management tiến độ dự án biểu đồ kế hoạch"
  },
  {
    id: "lab-report", title: "Lab report", category: "Academic", language: "en",
    description: "A results table and a plot built from the same measurements.",
    keywords: "physics pgfplots chart graph báo cáo thí nghiệm thực hành đồ thị"
  },
  {
    id: "internship-vi", title: "Báo cáo thực tập", category: "Academic", language: "vi",
    description: "Bìa, nhật ký theo tuần trong tệp riêng và phần nhận xét của người hướng dẫn.",
    keywords: "internship report work placement sinh viên doanh nghiệp"
  },
  {
    id: "exam-vi", title: "Đề kiểm tra Toán", category: "Education", language: "vi",
    description: "Câu trắc nghiệm, tự luận và tùy chọn hiện đáp án.",
    keywords: "math exam quiz test đề thi bài tập"
  },
  {
    id: "pitch-deck", title: "Product pitch deck", category: "Presentations", language: "en",
    description: "Five widescreen slides on a problem, a product and a pilot with measurable goals.",
    keywords: "startup beamer pitch deck slides proposal giới thiệu sản phẩm khởi nghiệp thuyết trình"
  },
  {
    id: "slides", title: "Conference slides", category: "Presentations", language: "en",
    description: "A 16:9 Beamer talk with side-by-side comparisons and a chart.",
    keywords: "presentation talk thuyết trình hội nghị"
  },
  {
    id: "quote-vi", title: "Báo giá dịch vụ", category: "Work", language: "vi",
    description: "Bảng hạng mục tự tính thành tiền và tổng cộng từ số lượng và đơn giá nguyên.",
    keywords: "quotation estimate pricing thiết kế chi phí báo giá dịch vụ"
  },
  {
    id: "newsletter-vi", title: "Bản tin hai cột", category: "Work", language: "vi",
    description: "Tin chính, bài viết ngắn và lịch sự kiện trong tháng.",
    keywords: "newsletter magazine tạp chí"
  },
  {
    id: "masters-thesis", title: "Master’s thesis", category: "Academic", language: "en",
    description: "A book layout with front matter, chapter files, cross-references and an appendix.",
    keywords: "graduate dissertation research luận văn thạc sĩ nghiên cứu"
  },
  {
    id: "report-vi", title: "Báo cáo đồ án", category: "Academic", language: "vi",
    description: "Thông tin nhóm, sơ đồ TikZ và bảng kết quả kiểm thử.",
    keywords: "course project report môn học bài tập lớn"
  },
  {
    id: "physics-vi", title: "Đề cương ôn tập Vật lý", category: "Education", language: "vi",
    description: "Công thức, đồ thị vận tốc và bài tự kiểm tra về chuyển động thẳng.",
    keywords: "physics revision formula sheet cheat sheet ôn thi vật lí lớp 10"
  },
  {
    id: "lecture-notes", title: "Lecture notes", category: "Education", language: "en",
    description: "A diagram, numbered theorem, proof and practice questions.",
    keywords: "math tikz linear algebra bài giảng ghi chú toán định lý"
  },
  {
    id: "application-vi", title: "Thư ứng tuyển", category: "Career", language: "vi",
    description: "Thư xin thực tập có liên kết đến email và hồ sơ bài viết.",
    keywords: "job application cover letter internship xin việc tuyển dụng"
  },
  {
    id: "resume", title: "One-page résumé", category: "Career", language: "en",
    description: "A single-column layout for experience, projects and skills.",
    keywords: "cv job application hồ sơ xin việc"
  },
  {
    id: "workshop-vi", title: "Slide thực hành", category: "Presentations", language: "vi",
    description: "Bài giảng Beamer 4:3 có bảng số liệu, biểu đồ và thời lượng từng hoạt động.",
    keywords: "workshop presentation slides dữ liệu thuyết trình lớp học tập huấn"
  },
  {
    id: "poster", title: "Research poster", category: "Presentations", language: "en",
    description: "An A3 landscape poster with three columns and a TikZ chart.",
    keywords: "conference scientific áp phích khoa học hội nghị"
  },
  {
    id: "syllabus", title: "Course syllabus", category: "Education", language: "en",
    description: "A six-week teaching calendar with learning outcomes and assessment weights.",
    keywords: "course outline class grading đề cương học phần môn học lịch giảng dạy"
  },
  {
    id: "lesson-plan-vi", title: "Giáo án", category: "Education", language: "vi",
    description: "Mục tiêu, hoạt động theo thời lượng và phiếu cuối giờ.",
    keywords: "lesson plan teaching giáo viên kế hoạch bài dạy"
  },
  {
    id: "essay-vi", title: "Tiểu luận văn học", category: "Academic", language: "vi",
    description: "Bài phân tích văn bản có đoạn trích, chú thích cuối trang và kết luận.",
    keywords: "essay literature humanities bài luận ngữ văn phân tích trích dẫn"
  },
  {
    id: "proposal", title: "Research proposal", category: "Academic", language: "en",
    description: "Research question, study design, schedule and resources.",
    keywords: "đề cương nghiên cứu đề tài"
  },
  {
    id: "academic-cv", title: "Academic CV", category: "Career", language: "en",
    description: "A chronological record of research, publications, talks and teaching.",
    keywords: "curriculum vitae resume researcher hồ sơ học thuật công bố khoa học giảng viên"
  },
  {
    id: "brief-vi", title: "Kế hoạch dự án", category: "Work", language: "vi",
    description: "Mục tiêu, các mốc bàn giao, rủi ro và tiêu chí nghiệm thu.",
    keywords: "project brief plan timeline tiến độ"
  },
  {
    id: "flashcards", title: "Printable flashcards", category: "Education", language: "en",
    description: "Six foldable statistics cards with questions and answers on a single A4 sheet.",
    keywords: "study flash cards statistics math thẻ ghi nhớ học tập ôn thi thống kê"
  },
  {
    id: "problem-set", title: "Problem set", category: "Education", language: "en",
    description: "Graded exercises with space for work and optional solutions.",
    keywords: "math worksheet homework assignment bài tập toán lời giải"
  },
  {
    id: "request-vi", title: "Đơn đề nghị mượn phòng", category: "Work", language: "vi",
    description: "Mẫu đơn có thông tin người làm đơn, nhu cầu thiết bị và chỗ ký xác nhận.",
    keywords: "request form letter room booking văn bản hành chính đơn từ xin phép"
  },
  {
    id: "minutes-vi", title: "Biên bản cuộc họp", category: "Work", language: "vi",
    description: "Quyết định, phân công, thời hạn và chữ ký xác nhận.",
    keywords: "meeting minutes notes họp nhóm"
  },
  {
    id: "weekly-planner", title: "Weekly planner", category: "Work", language: "en",
    description: "A printable week with priorities, daily appointments, checkboxes and a review.",
    keywords: "calendar schedule checklist agenda lịch tuần kế hoạch công việc thời khóa biểu"
  },
  {
    id: "cover-letter", title: "Cover letter", category: "Career", language: "en",
    description: "A formal application with linked email and portfolio.",
    keywords: "job application thư xin việc ứng tuyển"
  }
];
