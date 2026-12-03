// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMemo, useRef, useState } from 'react';
import { DocumentEditor, type DocumentEditorHandle } from '../src/renderer/features/editor/DocumentEditor';
import { VisualEditor } from '../src/renderer/features/editor/visual/VisualEditor';
import { FileOutline } from '../src/renderer/features/project/FileOutline';
import { useDocumentOutline } from '../src/renderer/hooks/useDocumentOutline';
import { renderMath } from '../src/renderer/features/editor/visual/mathPreview';
import { parseVisualTable } from '../src/renderer/features/editor/visual/tableLayout';

vi.mock('../src/renderer/features/editor/visual/visualPdfFigure', () => ({
  renderPdfFigureImage: vi.fn().mockResolvedValue('data:image/png;base64,PDFPREVIEW')
}));

Object.defineProperty(Range.prototype, 'getClientRects', {configurable: true, value: () => []});

vi.mock('mathlive', () => {
  class MathfieldElement extends HTMLElement {
    value = '';
    errors: unknown[] = [];
    setValue(value: string) {this.value = value;}
  }
  if (!customElements.get('math-field')) customElements.define('math-field', MathfieldElement);
  return {MathfieldElement};
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const vnExamRoot = String.raw`\documentclass[11pt,a4paper]{article}
\newcommand{\R}{\mathbb{R}}
\newcommand{\Cau}{\refstepcounter{cau}\textbf{Câu \thecau: }}
\newcommand{\Bon}[4]{#1 #2 #3 #4}
\newcommand{\Hai}[4]{#1 #2 #3 #4}
\newcommand{\Doc}[4]{#1 #2 #3 #4}
\newcommand{\Hinh}[1]{\begin{center}\input{hinh/#1}\end{center}}
\begin{document}
\fontsize{11}{13}\selectfont
\lineskiplimit=1bp \lineskip=2.5bp
\input{de/de01}
\end{document}`;

const vnExamChapter = String.raw`\begin{center}
\textcolor{red}{\textbf{ĐỀ 01}}
\end{center}

\noindent\textbf{PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn.}

\Cau Cho dãy số $(u_n)$ với $u_n = 3^n$. Số hạng $u_{2n}$ bằng
\Bon{$3^n + 3$.}{\True $9^n$.}{$3^n \cdot 3$.}{$4^{2n}$.}

\Cau Cho tứ diện $ABCD$. Mệnh đề nào sau đây \textbf{sai}?
\Hinh{cau7}
\Hai{$G_1G_2 // (ABD)$.}{$G_1G_2 = \frac{2}{3}AB$.}
{$AB$ và $CD$ chéo nhau.}{$G_1G_2 // AB$.}

\Cau Cho hình chóp $S.ABCD$. Giao tuyến của $(SAB)$ và $(IJG)$ là
\Doc
{$SC$.}
{Đường thẳng qua $S$ và song song với $AB$.}
{Đường thẳng qua $G$ và song song với $DC$.}
{Đường thẳng qua $G$ và cắt $BC$.}`;

function Harness({initial, projectFiles, onEditWithAi}: {initial: string; projectFiles?: readonly string[]; onEditWithAi?: ((range: {from: number; to: number; label?: string}) => void) | undefined}) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <VisualEditor
        path="main.tex"
        value={value}
        projectFiles={projectFiles}
        onEditWithAi={onEditWithAi}
        onChange={setValue}
        onSave={vi.fn()}
        onOpenCode={vi.fn()}
      />
      <textarea aria-label="Buffer" value={value} readOnly />
    </>
  );
}

describe('Visual Mode — Math Exam Optimization', () => {
  it('renders structured math question cards, hides TeX settings, edits choices, IME, formulas, AI menu & undoes cleanly', async () => {
    const fullSource = vnExamRoot.replace('\\input{de/de01}', vnExamChapter);
    const onEditWithAi = vi.fn();
    render(<Harness initial={fullSource} projectFiles={['main.tex', 'hinh/cau7.tex']} onEditWithAi={onEditWithAi} />);

    const canvas = within(screen.getByRole('article'));
    // Typography settings (\fontsize + \lineskiplimit + \lineskip) are hidden cleanly on the visual canvas
    expect(canvas.queryByText(/=1bp/)).not.toBeInTheDocument();
    expect(canvas.queryByText(/=2\.5bp/)).not.toBeInTheDocument();
    expect(canvas.queryByText('Bon')).not.toBeInTheDocument();
    expect(canvas.queryByText('Doc')).not.toBeInTheDocument();
    expect(canvas.queryByText('LaTeX')).not.toBeInTheDocument();

    // Footer shows exam question count
    expect(screen.getByText(/3 câu hỏi/)).toBeVisible();

    // Question 1: 4-col grid with \True highlighted on B and directly editable choices
    const q1Card = screen.getByRole('region', {name: 'Câu 1'});
    expect(within(q1Card).getByText('Câu 1.')).toBeVisible();
    const choiceBBtn = within(q1Card).getByRole('button', {name: 'Câu 1 · Đáp án B (đúng)'});
    expect(choiceBBtn).toHaveAttribute('aria-pressed', 'true');

    // Toggle correct answer from B -> C
    const choiceCBtn = within(q1Card).getByRole('button', {name: 'Câu 1 · Đáp án C'});
    fireEvent.click(choiceCBtn);
    expect(screen.getByLabelText('Buffer')).toHaveValue(
      fullSource.replace('{\\True $9^n$.}{$3^n \\cdot 3$.}', '{$9^n$.}{\\True $3^n \\cdot 3$.}')
    );

    // Undo restores \True back to B
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(fullSource);

    // Switch layout from \Bon (4 cột) -> \Hai (2 cột) without touching choices
    fireEvent.click(within(q1Card).getByRole('button', {name: '2 cột'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(
      fullSource.replace('\\Bon{$3^n + 3$.}', '\\Hai{$3^n + 3$.}')
    );
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));

    // Inline formula click inside Choice B opens FormulaDialog and patches only that formula while preserving \True
    const choiceBField = screen.getByRole('textbox', {name: 'Câu 1 · Choice B'});
    const formulaBtn = within(choiceBField).getByRole('button', {name: 'Edit inline formula'});
    fireEvent.click(formulaBtn);
    const dialog = screen.getByRole('dialog', {name: 'Edit formula'});
    const mathField = await waitFor(() => {
      const input = dialog.querySelector<HTMLElement & {value: string}>('math-field');
      expect(input).toBeInTheDocument();
      return input!;
    });
    mathField.value = '9^{n+1}';
    fireEvent.input(mathField);
    fireEvent.click(within(dialog).getByRole('button', {name: 'Apply'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(fullSource.replace('{\\True $9^n$.}', '{\\True $9^{n+1}$.}'));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(fullSource);

    // Question 2: \Hinh{cau7} resolves to hinh/cau7.tex with Open file button
    const q2Card = screen.getByRole('region', {name: 'Câu 2'});
    expect(within(q2Card).getByText('hinh/cau7.tex')).toBeVisible();
    expect(within(q2Card).getByRole('button', {name: /Open file/})).toBeVisible();

    // Right-click menu offers "Sửa câu này với AI" and "Delete question"
    fireEvent.contextMenu(q2Card);
    fireEvent.click(screen.getByRole('menuitem', {name: 'Sửa câu này với AI'}));
    expect(onEditWithAi).toHaveBeenCalledOnce();
    const aiCall = onEditWithAi.mock.calls[0]![0] as {from: number; to: number};
    expect(fullSource.slice(aiCall.from, aiCall.to)).toContain('\\Hinh{cau7}');
    expect(fullSource.slice(aiCall.from, aiCall.to)).toContain('\\Hai{');

    // Question 3: multiline \Doc choice C supports Vietnamese IME composition & Undo
    const q3ChoiceC = screen.getByRole('textbox', {name: 'Câu 3 · Choice C'});
    expect(q3ChoiceC).toHaveTextContent('Đường thẳng qua');
    fireEvent.focus(q3ChoiceC);
    fireEvent.compositionStart(q3ChoiceC);
    q3ChoiceC.textContent = 'Đường thẳng song song mới.';
    fireEvent.input(q3ChoiceC);
    expect(screen.getByLabelText('Buffer')).toHaveValue(fullSource);
    fireEvent.compositionEnd(q3ChoiceC);
    expect(screen.getByLabelText('Buffer')).toHaveValue(
      fullSource.replace('Đường thẳng qua $G$ và song song với $DC$.', 'Đường thẳng song song mới.')
    );
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(fullSource);
    expect(screen.getByRole('textbox', {name: 'Câu 3 · Choice C'})).toHaveTextContent('Đường thẳng qua');

    // Delete question from context menu and undo restores it completely
    fireEvent.contextMenu(screen.getByRole('region', {name: 'Câu 3'}));
    fireEvent.click(screen.getByRole('menuitem', {name: 'Delete question'}));
    expect(screen.getByText(/2 câu hỏi/)).toBeVisible();
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(fullSource);
    expect(screen.getByText(/3 câu hỏi/)).toBeVisible();
  });

  it('supports ex_test collapsible solutions, short answers, and adding a matching question', () => {
    const exTest = String.raw`\documentclass{article}
\usepackage[dethi]{ex_test}
\begin{document}
\begin{ex}[VD]
Tính $I = \int_0^1 2x\,\mathrm{d}x$.
\shortans{$1$}
\loigiai{Ta có $I = 1$.}
\end{ex}
\end{document}`;
    render(<Harness initial={exTest} />);

    expect(screen.getByText('VD')).toBeVisible();
    expect(screen.getByText('Trả lời ngắn')).toBeVisible();

    // Short answer is directly editable
    const shortAns = screen.getByRole('textbox', {name: 'Câu 1 · Short answer'});
    fireEvent.focus(shortAns);
    shortAns.textContent = '2';
    fireEvent.input(shortAns);
    expect(screen.getByLabelText('Buffer')).toHaveValue(exTest.replace('\\shortans{$1$}', '\\shortans{2}'));

    // Collapsible solution opens and is editable
    const solToggle = screen.getByRole('button', {name: 'Lời giải'});
    expect(solToggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(solToggle);
    expect(solToggle).toHaveAttribute('aria-expanded', 'true');
    const solEditor = screen.getByRole('textbox', {name: 'Câu 1 · Solution'});
    expect(solEditor).toHaveTextContent('Ta có');

    // Add question inserts matching \begin{ex}...\shortans{}...\end{ex}
    fireEvent.click(screen.getByRole('button', {name: 'Thêm câu hỏi'}));
    expect((screen.getByLabelText<HTMLTextAreaElement>('Buffer')).value).toContain('\\shortans{}');
    expect(screen.getByText(/2 câu hỏi/)).toBeVisible();
  });

  it('edits included multi-file exam chapters and populates Project Outline with questions', async () => {
    const onChange = vi.fn();
    function Editor() {
      const [chapter, setChapter] = useState(vnExamChapter);
      const editor = useRef<DocumentEditorHandle>(null);
      const sources = useMemo(() => new Map([['main.tex', vnExamRoot], ['de/de01.tex', chapter]]), [chapter]);
      const outline = useDocumentOutline('main.tex', 'de/de01.tex', chapter);
      return (
        <>
          <FileOutline
            filePath="de/de01.tex"
            projectRoot={outline.projectRoot}
            items={outline.items}
            activeVisualOffset={outline.activeVisualOffset}
            height={260}
            onHeightChange={vi.fn()}
            onSelect={item => editor.current?.jumpToOutline(item)}
          />
          <DocumentEditor
            ref={editor}
            path="de/de01.tex"
            value={chapter}
            diagnostics={[]}
            visualRoot="main.tex"
            visualSources={sources}
            projectFiles={['main.tex', 'de/de01.tex', 'hinh/cau7.tex']}
            onProjectOutlineChange={outline.setProject}
            onVisualOutlineOffsetChange={outline.setVisualOffset}
            onSave={vi.fn()}
            onChange={next => {
              onChange(next);
              setChapter(next);
            }}
          />
        </>
      );
    }

    render(<Editor />);
    fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));

    // Project outline populates ĐỀ 01, PHẦN I, and Câu 1..3 instead of showing empty!
    const tree = await screen.findByRole('tree', {name: 'Project outline of main.tex'});
    const outlineLabels = within(tree).getAllByRole('treeitem').map(row => row.querySelector('.outline-item span')?.textContent);
    expect(outlineLabels).toContain('ĐỀ 01');
    expect(outlineLabels).toContain('PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn');
    expect(outlineLabels.some(label => label?.startsWith('Câu 1 ·'))).toBe(true);
    expect(outlineLabels.some(label => label?.startsWith('Câu 3 ·'))).toBe(true);

    // Editing a choice inside de/de01.tex round-trips cleanly back to de/de01.tex only
    const choiceA = screen.getByRole('textbox', {name: 'Câu 3 · Choice A'});
    fireEvent.focus(choiceA);
    choiceA.textContent = 'SD.';
    fireEvent.input(choiceA);
    await waitFor(() => expect(onChange).toHaveBeenCalledWith(vnExamChapter.replace('{$SC$.}', '{SD.}')));
  });

  it('renders Vietnamese exam KaTeX macros (\\heva, \\hoac, \\vv, preamble \\R) and exam header tabularx specs', () => {
    const host = document.createElement('span');
    expect(renderMath(host, String.raw`$\heva{x+y=2 \\ x-y=0}$`)).toBe(true);
    expect(renderMath(host, String.raw`$\hoac{x=1 \\ x=-1}$`)).toBe(true);
    expect(renderMath(host, String.raw`$\vv{AB} \songsong \vv{CD}$`)).toBe(true);
    expect(renderMath(host, String.raw`$x \in \R$`, false, {'\\R': '\\mathbb{R}'})).toBe(true);

    const headerTable = parseVisualTable(String.raw`\begin{tabularx}{\textwidth}{>{\centering\arraybackslash}p{0.42\textwidth} >{\centering\arraybackslash}X}
\textbf{TRƯỜNG THPT THỦ ĐỨC} & \textbf{ÔN TẬP CUỐI HKI} \\
\textbf{TỔ TOÁN} & \textbf{NĂM HỌC 2026 - 2027}
\end{tabularx}`);
    expect(headerTable).not.toBeNull();
    expect(headerTable?.columns.map(c => c.align)).toEqual(['center', 'center']);
    expect(headerTable?.rows).toHaveLength(2);
  });

  it('never renders generic LaTeX inline pills for empty or bare brace groups while preserving source bytes', () => {
    const raw = 'Cho {tập hợp} $A${} và {\\textbf{điểm}} $M$.';
    render(<Harness initial={raw} />);
    const canvas = within(screen.getByRole('article'));
    expect(canvas.queryByText('LaTeX')).not.toBeInTheDocument();
    expect(canvas.getByText('tập hợp')).toBeVisible();
    expect(canvas.getByText('điểm')).toBeVisible();
    expect(screen.getByLabelText('Buffer')).toHaveValue(raw);
  });

  it('displays raster, PDF, and \\includegraphics-wrapped \\Hinh figures directly while keeping TikZ static', async () => {
    const readImage = vi.fn().mockResolvedValue('data:image/png;base64,RASTER');
    const readPdf = vi.fn().mockResolvedValue(new Uint8Array([37, 80, 68, 70]));
    const previewTikz = vi.fn();
    const readFile = vi.fn().mockImplementation((target: string) => {
      if (target === 'hinh/wrap_img.tex') {
        return Promise.resolve({path: target, content: '\\begin{center}\\includegraphics{hinh/photo.PNG}\\end{center}'});
      }
      return Promise.resolve({path: target, content: '\\begin{tikzpicture}\\draw (0,0)--(1,1);\\end{tikzpicture}'});
    });
    vi.stubGlobal('desktop', {
      visual: {readImage, readPdf, previewTikz},
      file: {read: readFile}
    });

    try {
      const examWithFigures = String.raw`\documentclass{article}
\newcommand{\Hinh}[1]{\begin{center}\includegraphics{hinh/#1}\end{center}}
\begin{document}
\Cau Câu có ảnh PNG.
\Hinh{photo}
\Bon{A}{B}{C}{D}

\Cau Câu có hình PDF kèm kích thước.
\Hinh{5cm}{vector_fig}
\Bon{A}{B}{C}{D}

\Cau Câu có file tex bọc ảnh.
\Hinh{wrap_img}
\Bon{A}{B}{C}{D}

\Cau Câu có hình TikZ trong file tex.
\Hinh{tikz_only}
\Bon{A}{B}{C}{D}

\begin{ex}
\immini{Câu có TikZ trực tiếp.}{\begin{tikzpicture}\draw (0,0)--(2,2);\end{tikzpicture}}
\choice{1}{2}{3}{4}
\end{ex}
\end{document}`;

      render(
        <DocumentEditor
          path="main.tex"
          value={examWithFigures}
          diagnostics={[]}
          projectFiles={['main.tex', 'hinh/photo.PNG', 'hinh/vector_fig.pdf', 'hinh/wrap_img.tex', 'hinh/tikz_only.tex']}
          visualMediaWorkspace="/exam"
          onChange={vi.fn()}
          onSave={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('switch', {name: 'Visual mode'}));

      // 1. Raster image via \Hinh{photo} (case-insensitive .PNG) renders directly
      const pngImg = await screen.findByRole('img', {name: 'photo.PNG'});
      expect(pngImg).toHaveAttribute('src', 'data:image/png;base64,RASTER');

      // 2. Vector PDF figure via 2-arg \Hinh{5cm}{vector_fig} renders directly with width
      const pdfImg = await screen.findByRole('img', {name: 'vector_fig.pdf'});
      expect(pdfImg).toHaveAttribute('src', 'data:image/png;base64,PDFPREVIEW');
      expect(pdfImg.style.width).toBe('5cm');
      expect(readPdf).toHaveBeenCalledWith('/exam', 'hinh/vector_fig.pdf');

      // 3. .tex wrapper containing \includegraphics renders its image directly
      const wrappedImg = await screen.findByRole('img', {name: 'hinh/wrap_img.tex'});
      expect(wrappedImg).toHaveAttribute('src', 'data:image/png;base64,RASTER');

      // 4 & 5. TikZ (both external .tex and inline \immini TikZ) stays static and NEVER invokes previewTikz
      expect(screen.getByText('hinh/tikz_only.tex')).toBeVisible();
      expect(screen.getByText('TikZ diagram')).toBeVisible();
      expect(previewTikz).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('renders custom \\cau{N} + \\phuongan exams cleanly with zero noisy header pills, editable framed boxes, and inline tables inside questions', () => {
    const customExam = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage{amsmath,amssymb,tabularx}
\newcommand{\cau}[1]{\noindent\textbf{Câu #1. }}
\newcommand{\phuongan}[4]{%
  \begin{tabularx}{\linewidth}{XXXX}
    \textbf{A.} #1 & \textbf{B.} #2 & \textbf{C.} #3 & \textbf{D.} #4
  \end{tabularx}%
}
\begin{document}
\noindent
\begin{minipage}[t]{0.42\textwidth}
\centering
\textbf{BỘ GIÁO DỤC VÀ ĐÀO TẠO}\par
\nointerlineskip
\centerline{\rule{3.5cm}{0.5pt}}
\nointerlineskip
\textbf{ĐỀ THI CHÍNH THỨC}\par
\textit{(Đề thi có 04 trang)}
\end{minipage}
\hfill
\begin{minipage}[t]{0.55\textwidth}
\centering
\textbf{KỲ THI TỐT NGHIỆP TRUNG HỌC PHỔ THÔNG NĂM 2026}\par
\textbf{Môn thi: TOÁN}\par
\textit{Thời gian làm bài: 90 phút}
\end{minipage}

\noindent\textbf{Họ, tên thí sinh:} \dotfill\par
\noindent\textbf{Số báo danh:} \dotfill

\hfill\fbox{\textbf{Mã đề 0101}}

\noindent\textbf{PHẦN I: Thí sinh trả lời từ câu 1 đến câu 12.}

\cau{1} Trong không gian $Oxyz$, cho $A(1;5;1)$ và $B(3;3;1)$. Vectơ $\overrightarrow{AB}$ có tọa độ là
\phuongan{$(2;-2;0)$.}{$(-2;2;0)$.}{$(4;8;2)$.}{$(2;2;0)$.}

\cau{2} Cho bảng tần số mẫu số liệu:
\begin{center}
\begin{tabular}{|c|*{3}{c|}}
\hline
Nhóm & A & B & C \\
\hline
Tần số & 4 & 7 & 5 \\
\hline
\end{tabular}
\end{center}
Nhóm có tần số lớn nhất là
\phuongan{Nhóm A.}{Nhóm B.}{Nhóm C.}{Không xác định.}

\cau{3} Cho hệ $\begin{cases} x + y = 2 \\ x - y = 0 \end{cases}$ và $F(x) = 4x^3$. Nguyên hàm là
\phuongan{$12x^2$.}{$x^4$.}{$4x^2$.}{$16x^2$.}
\end{document}`;

    const {container} = render(<Harness initial={customExam} />);
    const canvas = within(screen.getByRole('article'));

    // Zero meaningless inline pills (no par, nointerlineskip, centerline, dotfill, fbox, phuongan)
    expect(container.querySelectorAll('.visual-inline-token')).toHaveLength(0);
    expect(canvas.queryByText('par')).not.toBeInTheDocument();
    expect(canvas.queryByText('nointerlineskip')).not.toBeInTheDocument();
    expect(canvas.queryByText('centerline')).not.toBeInTheDocument();
    expect(canvas.queryByText('dotfill')).not.toBeInTheDocument();
    expect(canvas.queryByText('fbox')).not.toBeInTheDocument();
    expect(canvas.queryByText('phuongan')).not.toBeInTheDocument();
    expect(canvas.queryByText('Nội dung câu hỏi (LaTeX nâng cao)')).not.toBeInTheDocument();

    // Visual dotfill, rule, and framed box render cleanly
    expect(container.querySelectorAll('.visual-inline-dotfill')).toHaveLength(2);
    expect(container.querySelectorAll('.visual-inline-rule')).toHaveLength(1);
    const frameEl = container.querySelector<HTMLElement>('.visual-inline-frame')!;
    expect(frameEl).toBeInTheDocument();
    expect(frameEl).toHaveTextContent('Mã đề 0101');

    // Editing text inside \fbox preserves \fbox{\textbf{...}} losslessly
    const codeText = within(frameEl).getByText('Mã đề 0101');
    const frameField = codeText.closest<HTMLElement>('[data-visual-font-text]')!;
    fireEvent.focus(frameField);
    codeText.textContent = 'Mã đề 0202';
    fireEvent.input(frameField);
    expect(screen.getByLabelText('Buffer')).toHaveValue(customExam.replace('Mã đề 0101', 'Mã đề 0202'));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(customExam);

    // Câu 1: stem does not leak "1 " and all 4 \phuongan choices are editable
    const q1Card = screen.getByRole('region', {name: 'Câu 1'});
    const q1Stem = within(q1Card).getByRole('textbox', {name: 'Câu 1 · Stem'});
    expect(q1Stem.textContent?.trim()).toMatch(/^Trong không gian/);
    const q1ChoiceD = within(q1Card).getByRole('textbox', {name: 'Câu 1 · Choice D'});
    fireEvent.focus(q1ChoiceD);
    q1ChoiceD.textContent = '(0;0;0).';
    fireEvent.input(q1ChoiceD);
    expect(screen.getByLabelText('Buffer')).toHaveValue(customExam.replace('{$(2;2;0)$.}', '{(0;0;0).}'));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(customExam);

    // Câu 2: embedded table renders cleanly inside question card with editable cells + Undo
    const q2Card = screen.getByRole('region', {name: 'Câu 2'});
    expect(within(q2Card).getByText('Cho bảng tần số mẫu số liệu:')).toBeVisible();
    expect(within(q2Card).getByText('Nhóm có tần số lớn nhất là')).toBeVisible();
    const cell = within(q2Card).getByRole('textbox', {name: 'Row 2, column 3'});
    expect(cell).toHaveTextContent('7');
    fireEvent.focus(cell);
    cell.textContent = '9';
    fireEvent.input(cell);
    expect(screen.getByLabelText('Buffer')).toHaveValue(customExam.replace('Tần số & 4 & 7 & 5', 'Tần số & 4 & 9 & 5'));
    fireEvent.click(screen.getByRole('button', {name: 'Undo'}));
    expect(screen.getByLabelText('Buffer')).toHaveValue(customExam);
    expect(within(q2Card).getByRole('textbox', {name: 'Row 2, column 3'})).toHaveTextContent('7');

    // Câu 3: inline \begin{cases} renders via KaTeX without collapsing
    const q3Card = screen.getByRole('region', {name: 'Câu 3'});
    expect(within(q3Card).getByRole('textbox', {name: 'Câu 3 · Stem'})).toBeVisible();
    expect(within(q3Card).getByRole('textbox', {name: 'Câu 3 · Choice B'})).toBeVisible();

    // "+ Thêm câu hỏi" inserts matching \cau{4} + \phuongan
    fireEvent.click(screen.getByRole('button', {name: 'Thêm câu hỏi'}));
    const afterAdd = (screen.getByLabelText<HTMLTextAreaElement>('Buffer')).value;
    expect(afterAdd).toContain('\\cau{4}');
    expect(afterAdd).toContain('\\phuongan{A}{B}{C}{D}');
    expect(screen.getByText(/4 câu hỏi/)).toBeVisible();
  });
});
