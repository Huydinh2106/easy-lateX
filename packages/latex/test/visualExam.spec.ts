import { describe, expect, it } from 'vitest';
import {
  availableChoiceLayouts,
  buildNewExamQuestionTemplate,
  moveVisualBlock,
  parseExamPreamble,
  parseInline,
  parseOutline,
  parseVisualDocument,
  planVisualMove,
  replaceVisualRange,
  switchExamChoiceLayout,
  toggleExamChoiceCorrect,
  visualExamNumbers
} from '../src';

const vnCustomExam = String.raw`\documentclass[11pt,a4paper]{article}
\newcommand{\R}{\mathbb{R}}
\DeclareMathOperator{\dom}{dom}
\newcommand{\Cau}{\refstepcounter{cau}\textbf{Câu \thecau: }}
\newcommand{\Bon}[4]{#1 #2 #3 #4}
\newcommand{\Hai}[4]{#1 #2 #3 #4}
\newcommand{\Doc}[4]{#1 #2 #3 #4}
\newcommand{\Hinh}[1]{\begin{center}\input{hinh/#1}\end{center}}
\begin{document}
\fontsize{11}{13}\selectfont
\lineskiplimit=1bp \lineskip=2.5bp

\begin{center}
\textcolor{red}{\textbf{ĐỀ 01}}
\end{center}

\noindent{\bfseries\color{blue}PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn.} Thí sinh trả lời từ câu 1 đến câu 12.

\Cau Cho dãy số $(u_n)$ với $u_n = 3^n$. Số hạng $u_{2n}$ bằng
\Bon{$3^n + 3$.}{$9^n$.}{$3^n \cdot 3$.}{$4^{2n}$.}

\Cau Cho hình chóp $S.ABCD$ có đáy là hình thang. Giao tuyến của $(SAB)$ và $(IJG)$ là
\Doc
{$SC$.}
{Đường thẳng qua $S$ và song song với $AB$.}
{Đường thẳng qua $G$ và song song với $DC$.}
{Đường thẳng qua $G$ và cắt $BC$.}

\Cau Cho tứ diện $ABCD$. Mệnh đề nào sau đây \textbf{sai}?
\Hinh{cau7}
\Hai{$G_1G_2 // (ABD)$.}{$G_1G_2 = \frac{2}{3}AB$.}
{$AB$ và $CD$ chéo nhau.}{$G_1G_2 // AB$.}

\noindent\textbf{PHẦN II. Câu trắc nghiệm đúng sai.}

\Cau Cho hàm số $f(x) = x^2 - 4x + 3$.
\choiceTF
{\True $f(1) = 0$.}
{$f(0) = 1$.}
{\True Đồ thị có đỉnh $I(2;-1)$.}
{Hàm số đồng biến trên $\R$.}
\end{document}`;

describe('Math exam visual parsing and lossless edits', () => {
  it('hides TeX typography declarations, preserves styled headers, and parses multiline \\Cau/\\Bon/\\Doc/\\Hai/\\Hinh questions', () => {
    const doc = parseVisualDocument(vnCustomExam);
    expect(doc.complete).toBe(true);

    // Top \fontsize + \lineskiplimit + \lineskip must become hidden Document settings, never editable prose
    const settingsBlock = doc.blocks[0]!;
    expect(settingsBlock.kind).toBe('protected');
    expect(settingsBlock.label).toBe('Document settings');

    // Exam title and part header remain editable paragraphs with lossless styled inline nodes
    const titleBlock = doc.blocks.find(b => b.kind === 'paragraph' && vnCustomExam.slice(b.contentFrom, b.contentTo).includes('ĐỀ 01'))!;
    expect(titleBlock).toBeDefined();
    const titleNodes = parseInline(vnCustomExam.slice(titleBlock.contentFrom, titleBlock.contentTo));
    expect(titleNodes.map(n => n.source).join('')).toBe(vnCustomExam.slice(titleBlock.contentFrom, titleBlock.contentTo));
    expect(titleNodes[0]?.color).toBe('#b91c1c');
    expect(titleNodes[0]?.children?.[0]?.kind).toBe('bold');

    const partBlock = doc.blocks.find(b => b.kind === 'paragraph' && vnCustomExam.slice(b.contentFrom, b.contentTo).includes('PHẦN I'))!;
    expect(partBlock).toBeDefined();
    const partSource = vnCustomExam.slice(partBlock.contentFrom, partBlock.contentTo);
    expect(parseInline(partSource).map(n => n.source).join('')).toBe(partSource);

    // Four structured questions parsed cleanly
    const questionBlocks = doc.blocks.filter(b => b.exam);
    expect(questionBlocks).toHaveLength(4);

    // Question 1: \Bon (4 cols)
    const q1 = questionBlocks[0]!.exam!;
    expect(vnCustomExam.slice(q1.stemFrom, q1.stemTo)).toBe('Cho dãy số $(u_n)$ với $u_n = 3^n$. Số hạng $u_{2n}$ bằng');
    expect(q1.choices?.columns).toBe(4);
    expect(q1.choices?.items.map(item => vnCustomExam.slice(item.contentFrom, item.contentTo))).toEqual([
      '$3^n + 3$.', '$9^n$.', '$3^n \\cdot 3$.', '$4^{2n}$.'
    ]);

    // Question 2: multiline \Doc (1 col, all 4 choices parsed without [LaTeX] leftovers)
    const q2 = questionBlocks[1]!.exam!;
    expect(q2.choices?.columns).toBe(1);
    expect(q2.choices?.items).toHaveLength(4);
    expect(vnCustomExam.slice(q2.choices!.items[2]!.contentFrom, q2.choices!.items[2]!.contentTo)).toBe(
      'Đường thẳng qua $G$ và song song với $DC$.'
    );

    // Question 3: \Hinh{cau7} + multiline \Hai (2 cols)
    const q3 = questionBlocks[2]!.exam!;
    expect(q3.figures).toHaveLength(1);
    expect(q3.figures[0]).toMatchObject({kind: 'macro-media', command: 'Hinh', rawArg: 'cau7'});
    expect(q3.choices?.columns).toBe(2);
    expect(q3.choices?.items).toHaveLength(4);
    expect(vnCustomExam.slice(q3.choices!.items[3]!.contentFrom, q3.choices!.items[3]!.contentTo)).toBe('$G_1G_2 // AB$.');

    // Question 4: PHẦN II resets counter to Câu 1 and parses \choiceTF with \True markers
    const q4 = questionBlocks[3]!.exam!;
    expect(q4.choices?.style).toBe('tf');
    expect(q4.choices?.items.map(i => [i.label, i.isCorrect])).toEqual([
      ['a', true], ['b', false], ['c', true], ['d', false]
    ]);
    expect(vnCustomExam.slice(q4.choices!.items[0]!.contentFrom, q4.choices!.items[0]!.contentTo)).toBe('$f(1) = 0$.');

    const numbers = visualExamNumbers(vnCustomExam, doc.blocks);
    expect(questionBlocks.map(b => numbers.get(b.from))).toEqual(['Câu 1', 'Câu 2', 'Câu 3', 'Câu 1']);
  });

  it('extracts preamble macro hints, choice families, and safe KaTeX math macros', () => {
    const preamble = parseExamPreamble(vnCustomExam);
    expect(preamble.choiceCommands.has('Bon')).toBe(true);
    expect(preamble.choiceCommands.has('Hai')).toBe(true);
    expect(preamble.choiceCommands.has('Doc')).toBe(true);
    expect(preamble.figureMacroHints.get('Hinh')).toEqual({prefix: 'hinh/', kind: 'input'});
    expect(preamble.mathMacros['\\R']).toBe('\\mathbb{R}');
    expect(preamble.mathMacros['\\dom']).toBe('\\operatorname{dom}');
    expect(preamble.mathMacros['\\Bon']).toBeUndefined();
    expect(preamble.supportsTrueMarker).toBe(true);
  });

  it('switches \\Bon / \\Hai / \\Doc layout without touching a single byte inside choices', () => {
    const doc = parseVisualDocument(vnCustomExam);
    const preamble = parseExamPreamble(vnCustomExam);
    const q1 = doc.blocks.find(b => b.exam)?.exam!;
    const layouts = availableChoiceLayouts(q1.choices!, preamble);
    expect(layouts.map(l => l.columns)).toEqual([4, 2, 1]);

    const asTwoCols = switchExamChoiceLayout(vnCustomExam, q1, 2, preamble)!;
    expect(asTwoCols).toBe(vnCustomExam.replace('\\Bon{$3^n + 3$.}', '\\Hai{$3^n + 3$.}'));
    const reparsed = parseVisualDocument(asTwoCols).blocks.find(b => b.exam)?.exam!;
    expect(reparsed.choices?.columns).toBe(2);
    expect(asTwoCols.slice(reparsed.choices!.items[1]!.contentFrom, reparsed.choices!.items[1]!.contentTo)).toBe('$9^n$.');
  });

  it('parses ex_test environments with \\immini, \\choice, \\shortans, \\loigiai and toggles \\True losslessly', () => {
    const exTestSource = String.raw`\documentclass{article}
\usepackage[dethi]{ex_test}
\begin{document}
\begin{ex}[NB]
\immini{
Cho đồ thị hàm số $y = f(x)$ như hình vẽ. Giá trị cực đại là
}{
\begin{tikzpicture}\draw (0,0)--(1,1);\end{tikzpicture}
}
\choice[2]
{$0$}
{\True $2$}
{$-1$}
{$3$}
\loigiai{Quan sát đồ thị suy ra $y_{\text{CĐ}} = 2$.}
\end{ex}

\begin{ex}
Tính tích phân $I = \int_0^1 2x\,\mathrm{d}x$.
\shortans{$1$}
\loigiai{Ta có $I = x^2\big|_0^1 = 1$.}
\end{ex}

\begin{bt}
Giải phương trình $x^2 - 1 = 0$.
\end{bt}
\end{document}`;

    const doc = parseVisualDocument(exTestSource);
    const preamble = parseExamPreamble(exTestSource);
    expect(preamble.hasExTest).toBe(true);
    expect(preamble.supportsTrueMarker).toBe(true);

    const questions = doc.blocks.filter(b => b.exam);
    expect(questions).toHaveLength(3);

    const q1 = questions[0]!.exam!;
    expect(q1.tag).toBe('NB');
    expect(exTestSource.slice(q1.stemFrom, q1.stemTo)).toBe('Cho đồ thị hàm số $y = f(x)$ như hình vẽ. Giá trị cực đại là');
    expect(q1.figures).toHaveLength(1);
    expect(q1.figures[0]).toMatchObject({kind: 'tikz', command: 'immini', sideBySide: true});
    expect(q1.choices?.columns).toBe(2);
    expect(q1.choices?.items[1]?.isCorrect).toBe(true);
    expect(q1.solution?.editable).toBe(true);
    expect(exTestSource.slice(q1.solution!.contentFrom, q1.solution!.contentTo)).toContain('Quan sát đồ thị');

    // Toggle MCQ correct answer from B (index 1) -> D (index 3)
    const toggled = toggleExamChoiceCorrect(exTestSource, q1, 3)!;
    expect(toggled).toContain('{$2$}');
    expect(toggled).toContain('{\\True $3$}');
    const q1After = parseVisualDocument(toggled).blocks.find(b => b.exam)?.exam!;
    expect(q1After.choices?.items.map(i => i.isCorrect)).toEqual([false, false, false, true]);

    // Question 2: shortans
    const q2 = questions[1]!.exam!;
    expect(exTestSource.slice(q2.shortAnswer!.contentFrom, q2.shortAnswer!.contentTo)).toBe('$1$');

    // Auto numbering: Câu 1, Câu 2, Bài 1
    const numbers = visualExamNumbers(exTestSource, doc.blocks);
    expect(questions.map(b => numbers.get(b.from))).toEqual(['Câu 1', 'Câu 2', 'Bài 1']);
  });

  it('supports standard LaTeX exam class questions, choices, and CorrectChoice toggling', () => {
    const examClassSource = String.raw`\documentclass{exam}
\begin{document}
\begin{questions}
\question[5] Compute $\lim_{x\to 0}\frac{\sin x}{x}$.
\begin{choices}
\choice $0$
\CorrectChoice $1$
\choice $\infty$
\choice None
\end{choices}
\begin{solution}
The standard limit equals $1$.
\end{solution}
\end{questions}
\end{document}`;

    const doc = parseVisualDocument(examClassSource);
    const qBlocks = doc.blocks.filter(b => b.exam);
    expect(qBlocks).toHaveLength(1);
    const q = qBlocks[0]!.exam!;
    expect(q.tag).toBe('5');
    expect(q.choices?.items.map(i => i.isCorrect)).toEqual([false, true, false, false]);
    expect(qBlocks[0]?.list).toBe('questions');

    const toggled = toggleExamChoiceCorrect(examClassSource, q, 0)!;
    expect(toggled).toContain('\\CorrectChoice $0$');
    expect(toggled).toContain('\\choice $1$');
  });

  it('reorders standalone exam questions cleanly and populates exam outline entries', () => {
    const doc = parseVisualDocument(vnCustomExam);
    const q1Idx = doc.blocks.findIndex(b => b.exam);
    const q2Idx = doc.blocks.findIndex((b, idx) => idx > q1Idx && b.exam);
    const move = planVisualMove(vnCustomExam, doc, q1Idx)!;
    expect(move).not.toBeNull();
    const drop = move.drops.find(d => d.index === q2Idx && d.side === 'after')!;
    const moved = moveVisualBlock(vnCustomExam, move, drop)!;
    expect(moved.source.indexOf('Cho hình chóp')).toBeLessThan(moved.source.indexOf('Cho dãy số'));

    // Choice patch only alters the exact range
    const q1 = doc.blocks[q1Idx]!.exam!;
    const patched = replaceVisualRange(vnCustomExam, q1.choices!.items[1]!.contentFrom, q1.choices!.items[1]!.contentTo, '$9^{n+1}$.');
    expect(patched).toBe(vnCustomExam.replace('{$9^n$.}', '{$9^{n+1}$.}'));

    // Exam outline includes ĐỀ 01, PHẦN I, Câu 1..3, PHẦN II, Câu 1
    const outline = parseOutline(vnCustomExam, 'de/de01.tex');
    expect(outline.map(item => [item.type, item.title])).toEqual([
      ['chapter', 'ĐỀ 01'],
      ['section', 'PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn'],
      ['subsection', 'Câu 1 · Cho dãy số (u_n) với u_n = 3^n. Số hạng u…'],
      ['subsection', 'Câu 2 · Cho hình chóp S.ABCD có đáy là hình thang…'],
      ['subsection', 'Câu 3 · Cho tứ diện ABCD. Mệnh đề nào sau đây sai?'],
      ['section', 'PHẦN II. Câu trắc nghiệm đúng sai'],
      ['subsection', 'Câu 1 · Cho hàm số f(x) = x^2 - 4x + 3.']
    ]);
  });

  it('recognizes custom \\cau{N} + \\phuongan macros, clean headers without noisy pills, and rich segmented stems with tables/cases', () => {
    const customExam = String.raw`\documentclass[11pt,a4paper]{article}
\usepackage{amsmath,amssymb,tabularx}
\newcommand{\made}{0101}
\newcommand{\nhanmanh}[1]{\textbf{\textcolor{blue}{#1}}}
\newcommand{\cachdong}{\vspace{4pt}}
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
\textit{Thời gian làm bài: 90 phút, không kể thời gian phát đề}
\end{minipage}

\noindent\textbf{Họ, tên thí sinh:} \dotfill\par
\noindent\textbf{Số báo danh:} \dotfill

\hfill\fbox{\textbf{Mã đề \made}}

\cachdong

\noindent\nhanmanh{PHẦN I: Thí sinh trả lời từ câu 1 đến câu 12.}

\cau{1} Trong không gian với hệ tọa độ $Oxyz$, cho hai điểm $A(1; 5; 1)$ và $B(3; 3; 1)$. Vectơ $\overrightarrow{AB}$ có tọa độ là
\phuongan{$(2;-2;0)$.}{$(-2;2;0)$.}{$(4;8;2)$.}{$(2;2;0)$.}

\cau{2} Cho bảng phân bố tần số như sau:
\begin{center}
\begin{tabular}{|c|*{4}{c|}}
\hline
Lớp & $[0;2)$ & $[2;4)$ & $[4;6)$ & $[6;8)$ \\
\hline
Tần số & 3 & 5 & 8 & 4 \\
\hline
\end{tabular}
\end{center}
Nhóm chứa mốt của mẫu số liệu là
\phuongan{$[0;2)$.}{$[2;4)$.}{$[4;6)$.}{$[6;8)$.}

\cau{3} Cho hệ $\begin{cases} x + y = 3 \\ x - y = 1 \end{cases}$ và $F(x) = 4x^3$. Tìm nguyên hàm:
\phuongan{$f(x) = 12x^2$.}{$f(x) = x^4$.}{$f(x) = 4x^2$.}{$f(x) = 16x^2$.}
\end{document}`;

    const preamble = parseExamPreamble(customExam);
    expect(preamble.dynamicQuestionCommands.get('cau')?.takesNumberArg).toBe(true);
    expect(preamble.dynamicChoiceCommands.get('phuongan')).toMatchObject({style: 'abcd', columns: 4});
    expect(preamble.inlineTextMacros.get('made')).toBe('0101');
    expect(preamble.inlineWrapperMacros.get('nhanmanh')).toMatchObject({style: 'bold', color: '#1d4ed8'});
    expect(preamble.invisibleMacros.has('cachdong')).toBe(true);

    const doc = parseVisualDocument(customExam, preamble);
    expect(doc.complete).toBe(true);

    // Header minipage keeps lossless inline nodes with ZERO noisy pills (no par / nointerlineskip / centerline)
    const headerBlock = doc.blocks.find(b => b.kind === 'paragraph' && customExam.slice(b.contentFrom, b.contentTo).includes('BỘ GIÁO DỤC'))!;
    expect(headerBlock).toBeDefined();
    const headerNodes = parseInline(customExam.slice(headerBlock.contentFrom, headerBlock.contentTo), 0, {preamble});
    expect(headerNodes.map(n => n.source).join('')).toBe(customExam.slice(headerBlock.contentFrom, headerBlock.contentTo));
    expect(headerNodes.some(n => !n.children && (n.text === 'par' || n.text === 'nointerlineskip' || n.text === 'centerline'))).toBe(false);
    const centerlineNode = headerNodes.find(n => n.command === 'centerline');
    expect(centerlineNode?.box).toBe('center');
    expect(centerlineNode?.children?.[0]?.visual).toBe('rule');

    // Candidate info has visual dotfill and line-break \par (no pills)
    const infoBlock = doc.blocks.find(b => b.kind === 'paragraph' && customExam.slice(b.contentFrom, b.contentTo).includes('Họ, tên'))!;
    const infoNodes = parseInline(customExam.slice(infoBlock.contentFrom, infoBlock.contentTo), 0, {preamble});
    expect(infoNodes.filter(n => n.visual === 'dotfill')).toHaveLength(2);
    expect(infoNodes.some(n => n.text === 'dotfill' || n.text === 'par')).toBe(false);

    // \fbox{\textbf{Mã đề \made}} unwraps with frame box + resolved macro text
    const fboxBlock = doc.blocks.find(b => b.kind === 'paragraph' && customExam.slice(b.contentFrom, b.contentTo).includes('\\fbox'))!;
    expect(fboxBlock).toBeDefined();
    const fboxNodes = parseInline(customExam.slice(fboxBlock.contentFrom, fboxBlock.contentTo), 0, {preamble});
    const fboxNode = fboxNodes.find(n => n.command === 'fbox');
    expect(fboxNode?.box).toBe('frame');
    expect(fboxNode?.children?.length).toBeGreaterThan(0);

    // All 3 questions recognized cleanly without leaked numbers and with \phuongan choices
    const qBlocks = doc.blocks.filter(b => b.exam);
    expect(qBlocks).toHaveLength(3);
    const numbers = visualExamNumbers(customExam, doc.blocks);
    expect(qBlocks.map(b => numbers.get(b.from))).toEqual(['Câu 1', 'Câu 2', 'Câu 3']);

    // Câu 1: stem does NOT start with "1 ", and \phuongan parsed into 4 choices
    const q1 = qBlocks[0]!.exam!;
    expect(customExam.slice(q1.stemFrom, q1.stemTo)).toMatch(/^Trong không gian/);
    expect(q1.choices?.command).toBe('phuongan');
    expect(q1.choices?.columns).toBe(4);
    expect(q1.choices?.items.map(i => customExam.slice(i.contentFrom, i.contentTo))).toEqual([
      '$(2;-2;0)$.', '$(-2;2;0)$.', '$(4;8;2)$.', '$(2;2;0)$.'
    ]);

    // Câu 2: embedded table + text before & after -> segmented stem (editable, NOT collapsed!)
    const q2 = qBlocks[1]!.exam!;
    expect(q2.stemEditable).toBe(true);
    expect(q2.stemSegments?.map(s => s.kind)).toEqual(['text', 'table', 'text']);
    expect(q2.choices?.items).toHaveLength(4);

    // Câu 3: inline math containing \begin{cases}...\end{cases} stays directly editable!
    const q3 = qBlocks[2]!.exam!;
    expect(q3.stemEditable).toBe(true);
    expect(customExam.slice(q3.stemFrom, q3.stemTo)).toMatch(/^Cho hệ/);
    expect(q3.choices?.items).toHaveLength(4);

    // New question template matches \cau{4} + \phuongan
    const nextTemplate = buildNewExamQuestionTemplate(qBlocks.map(b => b.exam!), preamble);
    expect(nextTemplate).toContain('\\cau{4}');
    expect(nextTemplate).toContain('\\phuongan{A}{B}{C}{D}');
  });

  it('adapts automatically to format tweaks: xparse macros, custom environments, multicols, enumerate/tabular choices, plain bold questions, and preamble-less fragments', () => {
    const variedExam = String.raw`\documentclass{article}
\NewDocumentCommand{\luachon}{O{4} m m m m}{\textbf{A.} #2 \textbf{B.} #3 \textbf{C.} #4 \textbf{D.} #5}
\newenvironment{cautn}[1]{\noindent\textbf{Câu #1. }}{}
\newtheorem{cauhoi}{Câu}
\newenvironment{baigiai}{\noindent\textbf{Bài giải: }}{}
\newcommand{\traloingan}[1]{\textbf{Trả lời: } #1}
\begin{document}
\begin{multicols}{2}
\begin{cautn}{10}
Cho hàm số $y = x^2$. Đạo hàm là:
\luachon[2]{$2x$}{$x$}{$x^2$}{$2$}
\begin{baigiai}
Ta có:
\begin{align*}
y' &= 2x
\end{align*}
Suy ra chọn A.
\end{baigiai}
\end{cautn}

\begin{cauhoi}
Giá trị của $\sin(\pi/2)$ bằng:
\begin{enumerate}[label=\textbf{\Alph*.}]
  \item $0$.
  \item $1$.
  \item $-1$.
  \item $2$.
\end{enumerate}
\end{cauhoi}

\noindent\textbf{Câu 12.} Nghiệm của phương trình $x - 5 = 0$ là:
\begin{tabularx}{\linewidth}{XXXX}
\textbf{A.} $3$. & \textbf{B.} $4$. & \textbf{C.} $5$. & \textbf{D.} $6$.
\end{tabularx}

\noindent\textbf{Câu 13.} Tính $2 + 3$.
\traloingan{$5$}
\end{multicols}
\end{document}`;

    const preamble = parseExamPreamble(variedExam);
    const doc = parseVisualDocument(variedExam, preamble);
    const qBlocks = doc.blocks.filter(b => b.exam);
    expect(qBlocks).toHaveLength(4);

    // 1. Custom environment \begin{cautn}{10} + xparse \luachon[2] + layout switching + segmented solution
    const q1 = qBlocks[0]!.exam!;
    expect(q1.explicitNumber).toBe('10');
    expect(variedExam.slice(q1.stemFrom, q1.stemTo)).toBe('Cho hàm số $y = x^2$. Đạo hàm là:');
    expect(q1.choices?.columns).toBe(2);
    expect(q1.choices?.items).toHaveLength(4);
    expect(availableChoiceLayouts(q1.choices!, preamble).map(o => o.columns)).toEqual([4, 2, 1]);
    expect(switchExamChoiceLayout(variedExam, q1, 4, preamble)).toContain('\\luachon[4]');
    expect(q1.solution?.editable).toBe(true);
    expect(q1.solution?.segments?.map(s => s.kind)).toEqual(['text', 'math', 'text']);

    // 2. \newtheorem{cauhoi}{Câu} + enumerate[label=\textbf{\Alph*.}] choices
    const q2 = qBlocks[1]!.exam!;
    expect(q2.choices?.command).toBe('enumerate');
    expect(q2.choices?.style).toBe('abcd');
    expect(q2.choices?.items.map(i => variedExam.slice(i.contentFrom, i.contentTo))).toEqual(['$0$.', '$1$.', '$-1$.', '$2$.']);

    // 3. Plain bold \textbf{Câu 12.} + tabularx A/B/C/D choices
    const q3 = qBlocks[2]!.exam!;
    expect(q3.explicitNumber).toBe('12');
    expect(q3.choices?.command).toBe('tabularx');
    expect(q3.choices?.columns).toBe(4);
    expect(q3.choices?.items.map(i => variedExam.slice(i.contentFrom, i.contentTo))).toEqual(['$3$.', '$4$.', '$5$.', '$6$.']);

    // 4. Plain bold \textbf{Câu 13.} + custom \traloingan
    const q4 = qBlocks[3]!.exam!;
    expect(q4.explicitNumber).toBe('13');
    expect(variedExam.slice(q4.shortAnswer!.contentFrom, q4.shortAnswer!.contentTo)).toBe('$5$');

    // 5. Standalone fragment WITHOUT preamble (e.g. macros in external .sty) still recognizes \cau{1} + \phuongan
    const noPreambleFragment = String.raw`\cau{1} Cho $a = 2$. Giá trị $a^2$ là:
\phuongan{$2$.}{$4$.}{$6$.}{$8$.}`;
    const fragDoc = parseVisualDocument(noPreambleFragment);
    expect(fragDoc.blocks).toHaveLength(1);
    const fq = fragDoc.blocks[0]!.exam!;
    expect(fq.explicitNumber).toBe('1');
    expect(noPreambleFragment.slice(fq.stemFrom, fq.stemTo)).toBe('Cho $a = 2$. Giá trị $a^2$ là:');
    expect(fq.choices?.items.map(i => noPreambleFragment.slice(i.contentFrom, i.contentTo))).toEqual(['$2$.', '$4$.', '$6$.', '$8$.']);

    // 6. Normal prose paragraph containing $\begin{cases}...\end{cases}$ remains editable (NOT protected LaTeX block)
    const casesPara = String.raw`Xét hệ phương trình $\begin{cases} x + y = 2 \\ x - y = 0 \end{cases}$ trên $\mathbb{R}$.`;
    expect(parseVisualDocument(casesPara).blocks[0]?.kind).toBe('paragraph');
  });
});
