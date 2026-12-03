/** Lossless, range-based parser and edit helpers for LaTeX math exam documents. */
import {
  commandAt,
  declarationCommandEnd,
  environmentEnd,
  escaped,
  groupEnd,
  inlineCommandEnd,
  inlineDeclarationCommands,
  inlineSpacingEnd,
  layoutDeclarationCommands,
  mathEnd,
  skipArgGap,
  skipHorizontalSpace,
  texRegisterAssignmentEnd
} from './texScan';

export type ExamQuestionKind = 'question' | 'exercise' | 'example';
export type ExamChoiceStyle = 'abcd' | 'tf';
export type ExamChoiceColumns = 1 | 2 | 4;
export type ExamChoiceLayoutFamily = 'vn-grid' | 'vn-tf' | 'ex-test' | 'ex-test-tf' | 'custom';

export interface ExamChoiceItem {
  index: number;
  label: string;
  argFrom: number;
  argTo: number;
  contentFrom: number;
  contentTo: number;
  isCorrect: boolean;
  correctFrom?: number;
  correctTo?: number;
  correctToken?: string;
}

export interface ExamChoiceGroup {
  command: string;
  from: number;
  to: number;
  commandFrom: number;
  commandTo: number;
  style: ExamChoiceStyle;
  columns: ExamChoiceColumns;
  items: ExamChoiceItem[];
  layoutFamily?: ExamChoiceLayoutFamily;
  isEnvironment?: boolean;
}

export interface ExamShortAnswer {
  command: string;
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
}

export interface ExamFigureRef {
  kind: 'image' | 'tikz' | 'macro-media';
  command?: string;
  from: number;
  to: number;
  rawArg?: string;
  imagePath?: string;
  imageWidth?: string;
  tikzSource?: string;
  caption?: string;
  sideBySide?: boolean;
}

export interface ExamBodyListItem {
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
}

export type ExamBodySegment =
  | { kind: 'text'; from: number; to: number }
  | { kind: 'math'; from: number; to: number }
  | { kind: 'table'; from: number; to: number; caption?: string }
  | { kind: 'figure'; figure: ExamFigureRef }
  | { kind: 'list'; listType: 'itemize' | 'enumerate'; from: number; to: number; items: ExamBodyListItem[] }
  | { kind: 'raw'; from: number; to: number; label: string };

export interface ExamSolution {
  command: string;
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  editable: boolean;
  segments?: ExamBodySegment[];
}

export interface VisualExamQuestion {
  kind: ExamQuestionKind;
  syntax: 'command' | 'environment';
  marker: string;
  counter: string;
  labelPrefix: string;
  explicitNumber?: string;
  takesNumberArg?: boolean;
  tag?: string;
  from: number;
  to: number;
  stemFrom: number;
  stemTo: number;
  stemEditable: boolean;
  stemSegments?: ExamBodySegment[];
  figures: ExamFigureRef[];
  choices?: ExamChoiceGroup;
  shortAnswer?: ExamShortAnswer;
  solution?: ExamSolution;
}

export interface ExamFigureMacroHint {
  prefix: string;
  kind: 'image' | 'input';
}

export interface DynamicQuestionSpec {
  name: string;
  syntax: 'command' | 'environment';
  kind: ExamQuestionKind;
  labelPrefix: string;
  counter: string;
  takesNumberArg?: boolean;
  bodyArgIndex?: 1 | 2;
}

export interface DynamicChoiceSpec {
  name: string;
  style: ExamChoiceStyle;
  columns: ExamChoiceColumns | 'auto';
  layoutFamily: ExamChoiceLayoutFamily;
  hasOptionalArg?: boolean;
  optionalArgDefault?: string;
}

export interface DynamicInlineWrapperSpec {
  style?: 'bold' | 'italic' | 'mono' | 'smallcaps' | 'strikethrough';
  color?: string;
  box?: 'frame' | 'center';
}

export interface ExamPreambleInfo {
  hasExTest: boolean;
  hasExamClass: boolean;
  supportsTrueMarker: boolean;
  choiceCommands: ReadonlySet<string>;
  figureMacroHints: ReadonlyMap<string, ExamFigureMacroHint>;
  mathMacros: Record<string, string>;
  dynamicQuestionCommands: ReadonlyMap<string, DynamicQuestionSpec>;
  dynamicQuestionEnvironments: ReadonlyMap<string, DynamicQuestionSpec>;
  dynamicChoiceCommands: ReadonlyMap<string, DynamicChoiceSpec>;
  dynamicShortAnswerCommands: ReadonlySet<string>;
  dynamicSolutionCommands: ReadonlySet<string>;
  dynamicSolutionEnvironments: ReadonlySet<string>;
  dynamicFigureCommands: ReadonlySet<string>;
  dynamicHeadingCommands: ReadonlyMap<string, {level: 'part' | 'section' | 'subsection'; prefix?: string}>;
  inlineTextMacros: ReadonlyMap<string, string>;
  inlineWrapperMacros: ReadonlyMap<string, DynamicInlineWrapperSpec>;
  invisibleMacros: ReadonlySet<string>;
}

interface QuestionSpec {
  kind: ExamQuestionKind;
  labelPrefix: string;
  counter: string;
  takesNumberArg?: boolean;
  bodyArgIndex?: 1 | 2;
}

interface ChoiceCommandSpec {
  style: ExamChoiceStyle;
  columns: ExamChoiceColumns | 'auto';
  layoutFamily: ExamChoiceLayoutFamily;
}

export const examQuestionEnvironments = new Map<string, QuestionSpec>([
  ['ex', {kind: 'question', labelPrefix: 'Câu', counter: 'ex'}],
  ['cau', {kind: 'question', labelPrefix: 'Câu', counter: 'cau'}],
  ['cauhoi', {kind: 'question', labelPrefix: 'Câu', counter: 'cau'}],
  ['bt', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bt'}],
  ['baitap', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bt'}],
  ['vd', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['vidu', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['question', {kind: 'question', labelPrefix: 'Question', counter: 'question'}]
]);

export const examQuestionCommands = new Map<string, QuestionSpec>([
  ['Cau', {kind: 'question', labelPrefix: 'Câu', counter: 'cau'}],
  ['Cau*', {kind: 'question', labelPrefix: 'Câu', counter: 'cau'}],
  ['cau', {kind: 'question', labelPrefix: 'Câu', counter: 'cau'}],
  ['cau*', {kind: 'question', labelPrefix: 'Câu', counter: 'cau'}],
  ['Bai', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bai'}],
  ['Bai*', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bai'}],
  ['bai', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bai'}],
  ['bai*', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bai'}],
  ['Bt', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bt'}],
  ['Bt*', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bt'}],
  ['bt', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bt'}],
  ['bt*', {kind: 'exercise', labelPrefix: 'Bài', counter: 'bt'}],
  ['Vd', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['Vd*', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['vd', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['vd*', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['ViDu', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['vidu', {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'}],
  ['question', {kind: 'question', labelPrefix: 'Question', counter: 'question'}]
]);

export const examChoiceCommands = new Map<string, ChoiceCommandSpec>([
  // Vietnamese custom grid choice macros (\Bon, \Hai, \Doc, \Mot)
  ['Bon', {style: 'abcd', columns: 4, layoutFamily: 'vn-grid'}],
  ['bon', {style: 'abcd', columns: 4, layoutFamily: 'vn-grid'}],
  ['boncot', {style: 'abcd', columns: 4, layoutFamily: 'vn-grid'}],
  ['bonc', {style: 'abcd', columns: 4, layoutFamily: 'vn-grid'}],
  ['Hai', {style: 'abcd', columns: 2, layoutFamily: 'vn-grid'}],
  ['hai', {style: 'abcd', columns: 2, layoutFamily: 'vn-grid'}],
  ['haicot', {style: 'abcd', columns: 2, layoutFamily: 'vn-grid'}],
  ['haic', {style: 'abcd', columns: 2, layoutFamily: 'vn-grid'}],
  ['Doc', {style: 'abcd', columns: 1, layoutFamily: 'vn-grid'}],
  ['doc', {style: 'abcd', columns: 1, layoutFamily: 'vn-grid'}],
  ['Mot', {style: 'abcd', columns: 1, layoutFamily: 'vn-grid'}],
  ['mot', {style: 'abcd', columns: 1, layoutFamily: 'vn-grid'}],
  ['motcot', {style: 'abcd', columns: 1, layoutFamily: 'vn-grid'}],
  ['motc', {style: 'abcd', columns: 1, layoutFamily: 'vn-grid'}],
  // ex_test multiple-choice macros
  ['choice', {style: 'abcd', columns: 'auto', layoutFamily: 'ex-test'}],
  ['choice*', {style: 'abcd', columns: 'auto', layoutFamily: 'ex-test'}],
  ['choicet', {style: 'abcd', columns: 'auto', layoutFamily: 'ex-test'}],
  ['choiceh', {style: 'abcd', columns: 2, layoutFamily: 'ex-test'}],
  ['choiced', {style: 'abcd', columns: 1, layoutFamily: 'ex-test'}],
  ['choicen', {style: 'abcd', columns: 'auto', layoutFamily: 'ex-test'}],
  // True / False (Đúng / Sai — 2025+ Vietnamese math exam PHẦN II)
  ['choiceTF', {style: 'tf', columns: 1, layoutFamily: 'ex-test-tf'}],
  ['choiceTF*', {style: 'tf', columns: 1, layoutFamily: 'ex-test-tf'}],
  ['choiceTFt', {style: 'tf', columns: 1, layoutFamily: 'ex-test-tf'}],
  ['BonTF', {style: 'tf', columns: 4, layoutFamily: 'vn-tf'}],
  ['HaiTF', {style: 'tf', columns: 2, layoutFamily: 'vn-tf'}],
  ['DocTF', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}],
  ['MotTF', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}],
  ['DungSai', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}],
  ['dungsai', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}],
  ['DS', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}],
  ['BonDS', {style: 'tf', columns: 4, layoutFamily: 'vn-tf'}],
  ['HaiDS', {style: 'tf', columns: 2, layoutFamily: 'vn-tf'}],
  ['DocDS', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}],
  ['MotDS', {style: 'tf', columns: 1, layoutFamily: 'vn-tf'}]
]);

export const examShortAnswerCommands = new Set(['shortans', 'dapso', 'kq', 'KQN', 'TraLoiNgan', 'tln', 'traloingan']);
export const examSolutionCommands = new Set(['loigiai', 'Loigiai', 'huongdan', 'Huongdan', 'hd', 'baigiai', 'Baigiai']);
export const examSolutionEnvironments = new Set(['solution', 'loigiai', 'huongdan', 'baigiai']);
export const examFigureCommands = new Set([
  'Hinh', 'hinh', 'Hinhve', 'hinhve', 'Chenhinh', 'chenhinh',
  'VeHinh', 'vehinh', 'HinhAnh', 'hinhanh', 'Img', 'img'
]);
export const examChoiceEnvironments = new Set(['choices', 'oneparchoices', 'checkboxes', 'oneparcheckboxes', 'tasks']);
export const examHeadingCommands = new Map<string, {level: 'part' | 'section' | 'subsection'; prefix?: string}>([
  ['De', {level: 'part', prefix: 'ĐỀ '}],
  ['de', {level: 'part', prefix: 'ĐỀ '}],
  ['Made', {level: 'part', prefix: 'MÃ ĐỀ '}],
  ['made', {level: 'part', prefix: 'MÃ ĐỀ '}],
  ['Tieude', {level: 'part'}],
  ['tieude', {level: 'part'}],
  ['Phan', {level: 'section'}],
  ['phan', {level: 'section'}],
  ['partex', {level: 'section'}],
  ['Dang', {level: 'subsection'}],
  ['dang', {level: 'subsection'}]
]);
export const examZeroArgPartCommands = new Map<string, string>([
  ['PhanI', 'PHẦN I'],
  ['PhanII', 'PHẦN II'],
  ['PhanIII', 'PHẦN III'],
  ['PhanIV', 'PHẦN IV']
]);

const correctMarkerCommands = new Set(['True', 'true', 'dun', 'dung', 'dapan']);
const unsafeTextCommands = new Set([
  'def', 'gdef', 'edef', 'xdef', 'let', 'catcode',
  'newcommand', 'renewcommand', 'providecommand',
  'newenvironment', 'renewenvironment',
  'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
  'NewDocumentEnvironment', 'RenewDocumentEnvironment',
  'verb', 'verb*', 'begin', 'end', 'documentclass', 'usepackage', 'else', 'fi'
]);
const unsafeMathFragmentPattern = /(?:^|[^\\])(?:\\\\)*\\(?:def|gdef|edef|xdef|let|catcode|newcommand|renewcommand|providecommand|newenvironment|renewenvironment|verb\*?|documentclass|usepackage|end\{document\})\b/;
const unsafeMathMacroBodyPattern = /\\(?:def|gdef|edef|xdef|let|catcode|newcommand|renewcommand|providecommand|newenvironment|renewenvironment|input|include|includegraphics|write|openout|closeout|read|csname|endcsname|expandafter|futurelet|if[a-zA-Z]*|else|fi|loop|repeat|verb|begin\{document\}|end\{document\}|@)|[#]{2}/;

const displayMathEnvironments = new Set([
  'equation', 'equation*', 'align', 'align*', 'gather', 'gather*',
  'multline', 'multline*', 'flalign', 'flalign*', 'displaymath'
]);
const tableEnvironments = new Set(['tabular', 'tabular*', 'tabularx', 'table', 'table*', 'longtable']);
const figureWrapperEnvironments = new Set(['figure', 'figure*']);

const nonChoiceMacroNames = new Set([
  'newcommand', 'renewcommand', 'providecommand', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand', 'DeclareDocumentCommand',
  'newenvironment', 'renewenvironment', 'newtheorem', 'newtcolorbox', 'def', 'gdef', 'edef', 'xdef', 'let',
  'documentclass', 'usepackage', 'input', 'include', 'includegraphics', 'label', 'ref', 'eqref', 'cite', 'citep', 'citet',
  'section', 'subsection', 'subsubsection', 'chapter', 'part', 'paragraph', 'subparagraph',
  'textbf', 'textit', 'emph', 'underline', 'uline', 'textcolor', 'colorbox', 'fcolorbox',
  'fbox', 'framebox', 'mbox', 'hbox', 'makebox', 'parbox', 'raisebox', 'scalebox', 'resizebox', 'rotatebox', 'centerline', 'leftline', 'rightline',
  'multicolumn', 'multirow', 'cline', 'cmidrule', 'addcontentsline', 'addtocontents', 'setcounter', 'addtocounter', 'setlength', 'addtolength',
  'definecolor', 'colorlet', 'fontsize', 'rule', 'href', 'hyperlink', 'hypertarget', 'texorpdfstring',
  'immini', 'frac', 'dfrac', 'tfrac', 'binom', 'overset', 'underset', 'stackrel', 'xrightarrow', 'xleftarrow',
  'firstpageheader', 'runningheader', 'firstpagefooter', 'runningfooter', 'markboth', 'caption', 'footnote',
  'begin', 'end', 'item', 'task', 'CorrectChoice', 'True', 'true', 'dun', 'dung'
]);

const safePreambleColors: Record<string, string> = {
  red: '#b91c1c', darkred: '#991b1b', crimson: '#b91c1c',
  blue: '#1d4ed8', darkblue: '#1e3a8a', navy: '#1e3a8a', midnightblue: '#1e3a8a', royalblue: '#1d4ed8',
  green: '#047857', darkgreen: '#065f46', teal: '#0f766e', cyan: '#0e7490',
  orange: '#c2410c', brown: '#78350f', purple: '#6d28d9', violet: '#6d28d9', magenta: '#a21caf',
  gray: '#525252', darkgray: '#404040', black: '#171717'
};

export function getQuestionCommandSpec(name: string, preamble?: ExamPreambleInfo): QuestionSpec | undefined {
  return preamble?.dynamicQuestionCommands.get(name) ?? examQuestionCommands.get(name);
}

export function getQuestionEnvironmentSpec(name: string, preamble?: ExamPreambleInfo): QuestionSpec | undefined {
  return preamble?.dynamicQuestionEnvironments.get(name) ?? examQuestionEnvironments.get(name);
}

export function getChoiceCommandSpec(name: string, preamble?: ExamPreambleInfo): ChoiceCommandSpec | undefined {
  return examChoiceCommands.get(name) ?? preamble?.dynamicChoiceCommands.get(name);
}

export function isExamShortAnswerCommand(name: string, preamble?: ExamPreambleInfo): boolean {
  return examShortAnswerCommands.has(name) || Boolean(preamble?.dynamicShortAnswerCommands.has(name));
}

export function isExamSolutionCommand(name: string, preamble?: ExamPreambleInfo): boolean {
  return examSolutionCommands.has(name) || Boolean(preamble?.dynamicSolutionCommands.has(name));
}

export function isExamSolutionEnvironment(name: string, preamble?: ExamPreambleInfo): boolean {
  return examSolutionEnvironments.has(name) || Boolean(preamble?.dynamicSolutionEnvironments.has(name));
}

export function isExamFigureCommand(name: string, preamble?: ExamPreambleInfo): boolean {
  return examFigureCommands.has(name) || Boolean(preamble?.dynamicFigureCommands.has(name));
}

export function getExamHeadingSpec(name: string, preamble?: ExamPreambleInfo): {level: 'part' | 'section' | 'subsection'; prefix?: string} | undefined {
  return examHeadingCommands.get(name) ?? preamble?.dynamicHeadingCommands.get(name);
}

function trimRange(source: string, from: number, to: number): {from: number; to: number} {
  let start = from;
  let end = to;
  while (start < end && /\s/.test(source[start]!)) start++;
  while (end > start && /\s/.test(source[end - 1]!)) end--;
  return {from: start, to: end};
}

function readBalancedBracedArg(source: string, at: number, limit: number): {argFrom: number; argTo: number; innerFrom: number; innerTo: number} | null {
  const start = skipArgGap(source, at, limit);
  if (start >= limit || source[start] !== '{') return null;
  const end = groupEnd(source, start, '{', '}', limit);
  if (end === null || end > limit) return null;
  return {argFrom: start, argTo: end, innerFrom: start + 1, innerTo: end - 1};
}

function readOptionalBracketArg(source: string, at: number, limit: number): {from: number; to: number; text: string} | null {
  const start = skipArgGap(source, at, limit);
  if (start >= limit || source[start] !== '[') return null;
  const end = groupEnd(source, start, '[', ']', limit);
  if (end === null || end > limit) return null;
  const inner = source.slice(start + 1, end - 1);
  if (/(?:\r?\n[ \t]*\r?\n|\\(?:begin|end)\{)/.test(inner)) return null;
  return {from: start, to: end, text: inner.trim()};
}

function isCandidateHeuristicChoiceName(name: string, preamble?: ExamPreambleInfo): boolean {
  if (!/^[a-zA-Z]+\*?$/.test(name)) return false;
  if (nonChoiceMacroNames.has(name)) return false;
  if (getQuestionCommandSpec(name, preamble)) return false;
  if (isExamFigureCommand(name, preamble)) return false;
  if (isExamShortAnswerCommand(name, preamble)) return false;
  if (isExamSolutionCommand(name, preamble)) return false;
  if (getExamHeadingSpec(name, preamble)) return false;
  if (examZeroArgPartCommands.has(name)) return false;
  if (inlineDeclarationCommands.has(name) || layoutDeclarationCommands.has(name)) return false;
  return true;
}

/** Probe whether an unknown command at `at` looks like a 4-braced-arg choice macro (e.g. `\phuongan{A}{B}{C}{D}`). */
export function probeHeuristicChoiceEnd(
  source: string,
  command: {name: string; end: number},
  limit = source.length,
  preamble?: ExamPreambleInfo
): number | null {
  if (!isCandidateHeuristicChoiceName(command.name, preamble)) return null;
  let cursor = command.end;
  if (cursor < limit && source[cursor] === '!') cursor++;
  const opt = readOptionalBracketArg(source, cursor, limit);
  if (opt) cursor = opt.to;
  let count = 0;
  while (count < 5) {
    const arg = readBalancedBracedArg(source, cursor, limit);
    if (!arg) break;
    cursor = arg.argTo;
    count++;
  }
  return count === 4 ? cursor : null;
}

/** Skip past an exam multi-arg choice/figure/shortans/solution command cleanly across line breaks & comments. */
export function examCommandEnd(
  source: string,
  command: {name: string; end: number},
  limit = source.length,
  preamble?: ExamPreambleInfo,
  allowHeuristicChoice = false
): number | null {
  if (getChoiceCommandSpec(command.name, preamble)) {
    let cursor = command.end;
    if (cursor < limit && source[cursor] === '!') cursor++;
    const opt = readOptionalBracketArg(source, cursor, limit);
    if (opt) cursor = opt.to;
    let count = 0;
    while (count < 6) {
      const arg = readBalancedBracedArg(source, cursor, limit);
      if (!arg) break;
      cursor = arg.argTo;
      count++;
      if (count === 4) {
        const peek = skipArgGap(source, cursor, limit);
        if (peek >= limit || source[peek] !== '{') break;
      }
    }
    return count >= 2 ? cursor : null;
  }
  if (command.name === 'immini') {
    let cursor = command.end;
    const opt = readOptionalBracketArg(source, cursor, limit);
    if (opt) cursor = opt.to;
    const first = readBalancedBracedArg(source, cursor, limit);
    if (!first) return null;
    const second = readBalancedBracedArg(source, first.argTo, limit);
    return second ? second.argTo : null;
  }
  if (isExamFigureCommand(command.name, preamble)) {
    let cursor = command.end;
    const opt = readOptionalBracketArg(source, cursor, limit);
    if (opt) cursor = opt.to;
    const first = readBalancedBracedArg(source, cursor, limit);
    if (!first) return null;
    cursor = first.argTo;
    const secondStart = skipHorizontalSpace(source, cursor, limit);
    if (secondStart < limit && source[secondStart] === '{') {
      const secondEnd = groupEnd(source, secondStart, '{', '}', limit);
      if (secondEnd !== null && secondEnd <= limit) cursor = secondEnd;
    }
    return cursor;
  }
  if (isExamShortAnswerCommand(command.name, preamble) || isExamSolutionCommand(command.name, preamble)) {
    let cursor = command.end;
    const opt = readOptionalBracketArg(source, cursor, limit);
    if (opt) cursor = opt.to;
    const arg = readBalancedBracedArg(source, cursor, limit);
    return arg ? arg.argTo : null;
  }
  if (allowHeuristicChoice) {
    return probeHeuristicChoiceEnd(source, command, limit, preamble);
  }
  return null;
}

function inferAutoColumns(source: string, items: ExamChoiceItem[], style: ExamChoiceStyle): ExamChoiceColumns {
  if (style === 'tf') return 1;
  const maxLen = Math.max(0, ...items.map(item => source.slice(item.contentFrom, item.contentTo).replace(/\\[a-zA-Z]+/g, 'xx').length));
  if (maxLen <= 18 && items.length === 4) return 4;
  if (maxLen <= 44) return 2;
  return 1;
}

function parseChoiceItemContent(source: string, argFrom: number, argTo: number, innerFrom: number, innerTo: number, index: number, style: ExamChoiceStyle): ExamChoiceItem {
  const label = style === 'tf' ? String.fromCharCode(97 + index) : String.fromCharCode(65 + index);
  const trimmed = trimRange(source, innerFrom, innerTo);
  let contentFrom = trimmed.from;
  let contentTo = trimmed.to;
  let isCorrect = false;
  let correctFrom: number | undefined;
  let correctTo: number | undefined;
  let correctToken: string | undefined;

  if (contentFrom < contentTo && source[contentFrom] === '\\') {
    const cmd = commandAt(source, contentFrom, contentTo);
    if (cmd && correctMarkerCommands.has(cmd.name)) {
      isCorrect = true;
      correctToken = `\\${cmd.name}`;
      correctFrom = contentFrom;
      let after = cmd.end;
      if (source.startsWith('{}', after) && after + 2 <= contentTo) after += 2;
      const afterSpace = skipHorizontalSpace(source, after, contentTo);
      correctTo = afterSpace;
      contentFrom = afterSpace;
      while (contentFrom < contentTo && /\s/.test(source[contentFrom]!)) contentFrom++;
    }
  }

  if (contentFrom === contentTo && !isCorrect) {
    contentFrom = innerFrom;
    contentTo = innerTo;
  }

  return {
    index,
    label,
    argFrom,
    argTo,
    contentFrom,
    contentTo,
    isCorrect,
    ...(correctFrom !== undefined ? {correctFrom} : {}),
    ...(correctTo !== undefined ? {correctTo} : {}),
    ...(correctToken !== undefined ? {correctToken} : {})
  };
}

function parseChoiceCommandWithSpec(
  source: string,
  at: number,
  command: {name: string; end: number},
  limit: number,
  spec: ChoiceCommandSpec
): ExamChoiceGroup | null {
  let cursor = command.end;
  if (cursor < limit && source[cursor] === '!') cursor++;
  const opt = readOptionalBracketArg(source, cursor, limit);
  if (opt) cursor = opt.to;
  const commandTo = cursor;

  const args: Array<{argFrom: number; argTo: number; innerFrom: number; innerTo: number}> = [];
  while (args.length < 6) {
    const arg = readBalancedBracedArg(source, cursor, limit);
    if (!arg) break;
    args.push(arg);
    cursor = arg.argTo;
    if (args.length === 4) {
      const peek = skipArgGap(source, cursor, limit);
      if (peek >= limit || source[peek] !== '{') break;
    }
  }
  if (args.length < 2) return null;

  const items = args.map((arg, index) =>
    parseChoiceItemContent(source, arg.argFrom, arg.argTo, arg.innerFrom, arg.innerTo, index, spec.style)
  );

  let columns: ExamChoiceColumns;
  const optText = opt?.text ?? '';
  if (optText === '1') columns = 1;
  else if (optText === '2') columns = 2;
  else if (optText === '4') columns = 4;
  else if (spec.columns === 'auto') columns = inferAutoColumns(source, items, spec.style);
  else columns = spec.columns;

  return {
    command: command.name,
    from: at,
    to: cursor,
    commandFrom: at,
    commandTo,
    style: spec.style,
    columns,
    items,
    layoutFamily: spec.layoutFamily
  };
}

function parseChoiceCommand(
  source: string,
  at: number,
  command: {name: string; end: number},
  limit: number,
  preamble?: ExamPreambleInfo
): ExamChoiceGroup | null {
  const spec = getChoiceCommandSpec(command.name, preamble);
  if (spec) return parseChoiceCommandWithSpec(source, at, command, limit, spec);
  // Heuristic fallback for unknown 4-arg choice macros (e.g. \phuongan{A}{B}{C}{D} when preamble lives in .sty)
  if (!isCandidateHeuristicChoiceName(command.name, preamble)) return null;
  const heuristicSpec: ChoiceCommandSpec = {
    style: /(?:tf|ds|dungsai|menhde)$/i.test(command.name) ? 'tf' : 'abcd',
    columns: 'auto',
    layoutFamily: 'custom'
  };
  const parsed = parseChoiceCommandWithSpec(source, at, command, limit, heuristicSpec);
  if (!parsed || parsed.items.length !== 4) return null;
  // Verify nothing arbitrary sits after the 4 choices (only whitespace, comments, or another exam subpart)
  const restStart = skipArgGap(source, parsed.to, limit);
  if (restStart < limit) {
    const restCh = source[restStart]!;
    if (restCh !== '\\') return null;
    const nextCmd = commandAt(source, restStart, limit);
    if (!nextCmd) return null;
    const isSubpartFollow = nextCmd.name === 'begin'
      || isExamSolutionCommand(nextCmd.name, preamble)
      || isExamShortAnswerCommand(nextCmd.name, preamble)
      || isExamFigureCommand(nextCmd.name, preamble)
      || nextCmd.name === 'par'
      || nextCmd.name === 'vspace'
      || nextCmd.name === 'medskip'
      || nextCmd.name === 'smallskip'
      || nextCmd.name === 'bigskip';
    if (!isSubpartFollow) return null;
  }
  return parsed;
}

function detectEnumerateChoiceStyle(optText: string): ExamChoiceStyle | null {
  if (/\\Alph\b|(?:^|[^a-zA-Z])A[.)]|\(A\)/.test(optText)) return 'abcd';
  if (/\\alph\b|(?:^|[^a-zA-Z])a[.)]|\(a\)/.test(optText)) return 'tf';
  return null;
}

function parseChoiceEnvironment(
  source: string,
  at: number,
  env: {name: string; innerFrom: number; innerTo: number; end: number},
  forcedColumns?: ExamChoiceColumns
): ExamChoiceGroup | null {
  let bodyFrom = env.innerFrom;
  let style: ExamChoiceStyle = 'abcd';
  let columns: ExamChoiceColumns = forcedColumns ?? (env.name === 'oneparchoices' || env.name === 'oneparcheckboxes' ? 4 : 1);

  if (env.name === 'tasks') {
    const opt = readOptionalBracketArg(source, bodyFrom, env.innerTo);
    if (opt) {
      const inferred = detectEnumerateChoiceStyle(opt.text);
      if (inferred) style = inferred;
      bodyFrom = opt.to;
    }
    const parenStart = skipHorizontalSpace(source, bodyFrom, env.innerTo);
    if (parenStart < env.innerTo && source[parenStart] === '(') {
      const parenEnd = groupEnd(source, parenStart, '(', ')', env.innerTo);
      if (parenEnd !== null) {
        const cols = Number(source.slice(parenStart + 1, parenEnd - 1).trim());
        if (cols >= 4) columns = 4;
        else if (cols === 2 || cols === 3) columns = 2;
        else columns = 1;
        bodyFrom = parenEnd;
      }
    }
  } else if (env.name === 'enumerate') {
    const opt = readOptionalBracketArg(source, bodyFrom, env.innerTo);
    if (!opt) return null;
    const inferred = detectEnumerateChoiceStyle(opt.text);
    if (!inferred) return null;
    style = inferred;
    bodyFrom = opt.to;
  }

  const itemMarkers: Array<{at: number; end: number; name: string; isCorrect: boolean}> = [];
  for (let pos = bodyFrom; pos < env.innerTo;) {
    const ch = source[pos]!;
    if (ch === '%' && !escaped(source, pos)) {
      const nl = source.indexOf('\n', pos);
      pos = nl < 0 || nl >= env.innerTo ? env.innerTo : nl + 1;
      continue;
    }
    if (ch === '{') {
      pos = groupEnd(source, pos, '{', '}', env.innerTo) ?? env.innerTo;
      continue;
    }
    if (ch === '$' || source.startsWith('\\(', pos) || source.startsWith('\\[', pos)) {
      pos = mathEnd(source, pos, env.innerTo);
      continue;
    }
    if (ch === '\\') {
      const cmd = commandAt(source, pos, env.innerTo);
      if (cmd) {
        if (cmd.name === 'begin') {
          const nested = environmentEnd(source, pos, 0, env.innerTo);
          pos = nested ? nested.end : env.innerTo;
          continue;
        }
        if (env.name === 'tasks' && (cmd.name === 'task' || cmd.name === 'task*')) {
          let end = cmd.end;
          const opt = readOptionalBracketArg(source, end, env.innerTo);
          if (opt) end = opt.to;
          itemMarkers.push({at: pos, end, name: cmd.name, isCorrect: false});
          pos = end;
          continue;
        }
        if (env.name === 'enumerate' && cmd.name === 'item') {
          let end = cmd.end;
          const opt = readOptionalBracketArg(source, end, env.innerTo);
          if (opt) end = opt.to;
          itemMarkers.push({at: pos, end, name: cmd.name, isCorrect: false});
          pos = end;
          continue;
        }
        if (env.name !== 'tasks' && env.name !== 'enumerate' && (cmd.name === 'choice' || cmd.name === 'CorrectChoice')) {
          itemMarkers.push({at: pos, end: cmd.end, name: cmd.name, isCorrect: cmd.name === 'CorrectChoice'});
          pos = cmd.end;
          continue;
        }
        pos = inlineCommandEnd(source, cmd, env.innerTo);
        continue;
      }
    }
    pos++;
  }

  if (itemMarkers.length < 2 || (env.name === 'enumerate' && itemMarkers.length > 6)) return null;

  const items: ExamChoiceItem[] = itemMarkers.map((marker, index) => {
    const rawEnd = index + 1 < itemMarkers.length ? itemMarkers[index + 1]!.at : env.innerTo;
    if (env.name === 'enumerate' || env.name === 'tasks') {
      return parseChoiceItemContent(source, marker.at, rawEnd, marker.end, rawEnd, index, style);
    }
    const trimmed = trimRange(source, marker.end, rawEnd);
    const label = style === 'tf' ? String.fromCharCode(97 + index) : String.fromCharCode(65 + index);
    return {
      index,
      label,
      argFrom: marker.at,
      argTo: rawEnd,
      contentFrom: trimmed.from,
      contentTo: trimmed.to,
      isCorrect: marker.isCorrect,
      correctFrom: marker.at,
      correctTo: marker.end,
      correctToken: marker.isCorrect ? '\\CorrectChoice' : '\\choice'
    };
  });

  return {
    command: env.name,
    from: at,
    to: env.end,
    commandFrom: at,
    commandTo: bodyFrom,
    style,
    columns,
    items,
    isEnvironment: true
  };
}

/** Detect a tabular/tabularx block whose cells are labeled A./B./C./D. (or a)/b)/c)/d)) choices. */
function parseChoiceTabular(
  source: string,
  at: number,
  env: {name: string; innerFrom: number; innerTo: number; end: number}
): ExamChoiceGroup | null {
  let cursor = env.innerFrom;
  if (env.name !== 'tabular') {
    const widthArg = readBalancedBracedArg(source, cursor, env.innerTo);
    if (!widthArg) return null;
    cursor = widthArg.argTo;
  }
  const optPos = readOptionalBracketArg(source, cursor, env.innerTo);
  if (optPos) cursor = optPos.to;
  const colArg = readBalancedBracedArg(source, cursor, env.innerTo);
  if (!colArg) return null;
  cursor = colArg.argTo;

  // Split top-level rows by \\ and cells by &
  const rows: Array<Array<{from: number; to: number}>> = [];
  let rowCells: Array<{from: number; to: number}> = [];
  let cellStart = cursor;
  for (let pos = cursor; pos < env.innerTo;) {
    const ch = source[pos]!;
    if (ch === '%' && !escaped(source, pos)) {
      const nl = source.indexOf('\n', pos);
      pos = nl < 0 || nl >= env.innerTo ? env.innerTo : nl + 1;
      continue;
    }
    if (ch === '{') {pos = groupEnd(source, pos, '{', '}', env.innerTo) ?? env.innerTo; continue;}
    if (ch === '$' || source.startsWith('\\(', pos) || source.startsWith('\\[', pos)) {
      pos = mathEnd(source, pos, env.innerTo); continue;
    }
    if (ch === '&' && !escaped(source, pos)) {
      rowCells.push({from: cellStart, to: pos});
      cellStart = pos + 1;
      pos++;
      continue;
    }
    if (ch === '\\') {
      const cmd = commandAt(source, pos, env.innerTo);
      if (cmd?.name === '\\') {
        rowCells.push({from: cellStart, to: pos});
        rows.push(rowCells);
        rowCells = [];
        pos = inlineCommandEnd(source, cmd, env.innerTo);
        cellStart = pos;
        continue;
      }
      if (cmd?.name === 'begin') {
        const nested = environmentEnd(source, pos, 0, env.innerTo);
        pos = nested ? nested.end : env.innerTo;
        continue;
      }
      if (cmd) {pos = inlineCommandEnd(source, cmd, env.innerTo); continue;}
    }
    pos++;
  }
  if (rowCells.length || source.slice(cellStart, env.innerTo).trim()) {
    rowCells.push({from: cellStart, to: env.innerTo});
    rows.push(rowCells);
  }

  const nonEmptyCells = rows.flat().filter(cell => {
    const text = source.slice(cell.from, cell.to).replace(/\\hline\b/g, '').trim();
    return text.length > 0;
  });
  if (nonEmptyCells.length < 2 || nonEmptyCells.length > 6) return null;

  const choiceLabelPrefix = /^(?:\\(?:hline|noindent|centering)\s*)*(?:\\(?:textbf|bfseries|bf)\s*\{\s*|\{\s*\\(?:bfseries|bf)\s+|\\textcolor(?:\[[^\]]*\])?\{[^}]*\}\s*\{\s*(?:\\textbf\s*\{)?)?(\(?([A-Da-d])([.)]?))\s*\}*\s*([.)]?)\s*/;
  const parsedItems: ExamChoiceItem[] = [];
  let detectedStyle: ExamChoiceStyle | null = null;

  for (let i = 0; i < nonEmptyCells.length; i++) {
    const cell = nonEmptyCells[i]!;
    const trimmed = trimRange(source, cell.from, cell.to);
    const slice = source.slice(trimmed.from, trimmed.to);
    const m = choiceLabelPrefix.exec(slice);
    if (!m) return null;
    const letter = m[2]!;
    const hasPunct = Boolean(m[3] || m[4] || m[1]!.startsWith('('));
    if (!hasPunct) return null;
    const isLower = letter === letter.toLowerCase();
    const expectedUpper = String.fromCharCode(65 + i);
    const expectedLower = String.fromCharCode(97 + i);
    if (i === 0) {
      if (letter === 'A') detectedStyle = 'abcd';
      else if (letter === 'a') detectedStyle = 'tf';
      else return null;
    } else if ((detectedStyle === 'abcd' && letter !== expectedUpper) || (detectedStyle === 'tf' && letter !== expectedLower)) {
      return null;
    }
    if (isLower && detectedStyle !== 'tf') return null;
    if (!detectedStyle) return null;
    const contentStart = trimmed.from + m[0].length;
    parsedItems.push(parseChoiceItemContent(source, trimmed.from, trimmed.to, contentStart, trimmed.to, i, detectedStyle));
  }

  if (!detectedStyle || parsedItems.length < 2) return null;
  const maxRowCols = Math.max(...rows.map(r => r.length));
  const columns: ExamChoiceColumns = maxRowCols >= 4 ? 4 : maxRowCols >= 2 ? 2 : 1;

  return {
    command: env.name,
    from: at,
    to: env.end,
    commandFrom: at,
    commandTo: cursor,
    style: detectedStyle,
    columns,
    items: parsedItems,
    isEnvironment: true
  };
}

function parseGraphicDetails(raw: string): {path: string; width?: string} | undefined {
  const match = /\\includegraphics\*?\s*(?:\[([^\]]*)\]\s*)?\{\s*([^}]+)\s*\}/.exec(raw);
  if (!match) return undefined;
  const path = match[2]!.trim();
  if (!path || /[\\{}%#$~:\r\n]/.test(path) || path.startsWith('/')) return undefined;
  const width = match[1] ? /(?:^|,)\s*width\s*=\s*([^,]+)/.exec(match[1])?.[1]?.trim() : undefined;
  return width ? {path, width} : {path};
}

function parseFigureFromFragment(source: string, from: number, to: number, command?: string, rawArg?: string, sideBySide = false): ExamFigureRef {
  const fragment = rawArg ?? source.slice(from, to);
  const tikzMatch = /\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}/.exec(fragment);
  if (tikzMatch) {
    return {kind: 'tikz', ...(command ? {command} : {}), from, to, rawArg: fragment.trim(), tikzSource: tikzMatch[0], ...(sideBySide ? {sideBySide: true} : {})};
  }
  const graphic = parseGraphicDetails(fragment);
  if (graphic) {
    return {
      kind: 'image',
      ...(command ? {command} : {}),
      from,
      to,
      rawArg: fragment.trim(),
      imagePath: graphic.path,
      ...(graphic.width ? {imageWidth: graphic.width} : {}),
      ...(sideBySide ? {sideBySide: true} : {})
    };
  }
  return {
    kind: 'macro-media',
    ...(command ? {command} : {}),
    from,
    to,
    rawArg: fragment.trim(),
    ...(sideBySide ? {sideBySide: true} : {})
  };
}

/**
 * Check whether a text fragment is safely editable in a single inline editor.
 * Properly ignores comments and math-internal environments (e.g. `$\begin{cases}...\end{cases}$`).
 */
export function isSimpleEditableFragment(source: string, from: number, to: number): boolean {
  for (let pos = from; pos < to;) {
    const ch = source[pos]!;
    if (ch === '%' && !escaped(source, pos)) {
      const nl = source.indexOf('\n', pos);
      pos = nl < 0 || nl >= to ? to : nl + 1;
      continue;
    }
    if (ch === '$' || source.startsWith('\\(', pos) || source.startsWith('\\[', pos)) {
      const end = mathEnd(source, pos, to);
      if (unsafeMathFragmentPattern.test(source.slice(pos, end))) return false;
      pos = end;
      continue;
    }
    if (ch === '\\') {
      const cmd = commandAt(source, pos, to);
      if (cmd) {
        if (unsafeTextCommands.has(cmd.name) || /^if[a-zA-Z]+$/.test(cmd.name)) return false;
        pos = cmd.end;
        continue;
      }
    }
    pos++;
  }
  return true;
}

function minipageInnerStart(source: string, innerFrom: number, innerTo: number): number | null {
  let cursor = skipHorizontalSpace(source, innerFrom, innerTo);
  for (let i = 0; i < 3 && cursor < innerTo && source[cursor] === '['; i++) {
    const optEnd = groupEnd(source, cursor, '[', ']', innerTo);
    if (optEnd === null) return null;
    cursor = skipHorizontalSpace(source, optEnd, innerTo);
  }
  const widthEnd = groupEnd(source, cursor, '{', '}', innerTo);
  return widthEnd !== null && widthEnd <= innerTo ? widthEnd : null;
}

function extractSimpleCaption(raw: string): string | undefined {
  const match = /\\caption(?:\[[^\]\r\n]*\])?\s*\{/.exec(raw);
  if (!match) return undefined;
  const start = match.index + match[0].length - 1;
  const end = groupEnd(raw, start);
  if (end === null) return undefined;
  const inner = raw.slice(start + 1, end - 1).trim();
  return inner && !/[\\{}]/.test(inner) ? inner : undefined;
}

function isMediaOnlySnippet(trimmed: string): boolean {
  return /^(?:\\(?:centering|noindent)\s*)*(?:\\(?:scalebox|resizebox\*?)\s*(?:\{[^}]*\}\s*){1,2}\s*\{)?\s*\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}\s*\}?(?:\s*\\caption(?:\[[^\]]*\])?\{[^{}]*\})?$/.test(trimmed)
    || /^(?:\\(?:centering|noindent)\s*)*\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{[^}]+\}(?:\s*\\caption(?:\[[^\]]*\])?\{[^{}]*\})?$/.test(trimmed);
}

function parseSimpleBodyList(source: string, env: {name: 'itemize' | 'enumerate'; innerFrom: number; innerTo: number}): ExamBodyListItem[] | null {
  let start = env.innerFrom;
  const opt = readOptionalBracketArg(source, start, env.innerTo);
  if (opt) start = opt.to;
  const inner = source.slice(start, env.innerTo);
  if (/(?:^|[^\\])(?:\\\\)*%/.test(inner) || /(?:^|[^\\])(?:\\\\)*\\begin\b/.test(inner)) return null;
  const markers: Array<{index: number; length: number}> = [];
  for (let pos = 0; pos < inner.length;) {
    if (inner[pos] === '{') {pos = groupEnd(inner, pos) ?? inner.length; continue;}
    if (inner[pos] === '$' || inner.startsWith('\\(', pos)) {pos = mathEnd(inner, pos); continue;}
    if (inner[pos] === '\\') {
      const token = commandAt(inner, pos);
      if (token) {
        if (token.name === 'item') {
          const afterSpaces = skipHorizontalSpace(inner, token.end);
          let peek = afterSpaces;
          while (peek < inner.length && /\s/.test(inner[peek]!)) peek++;
          if (inner[peek] === '[') return null;
          markers.push({index: pos, length: afterSpaces - pos});
          pos = afterSpaces;
          continue;
        }
        pos = inlineCommandEnd(inner, token);
        continue;
      }
    }
    pos++;
  }
  if (!markers.length || inner.slice(0, markers[0]!.index).trim()) return null;
  return markers.map((marker, index) => {
    const itemFrom = start + marker.index;
    const itemTo = index + 1 < markers.length ? start + markers[index + 1]!.index : env.innerTo;
    const contentFrom = itemFrom + marker.length;
    const trimmed = trimRange(source, contentFrom, itemTo);
    return {from: itemFrom, to: itemTo, contentFrom: trimmed.from, contentTo: trimmed.to};
  });
}

function parseFigureCommandAt(
  source: string,
  pos: number,
  cmd: {name: string; end: number},
  regionTo: number
): {figure: ExamFigureRef; end: number} | null {
  let cursor = cmd.end;
  const opt = readOptionalBracketArg(source, cursor, regionTo);
  if (opt) cursor = opt.to;
  const arg = readBalancedBracedArg(source, cursor, regionTo);
  if (!arg) return null;
  let end = arg.argTo;
  let figureRaw = source.slice(arg.innerFrom, arg.innerTo);
  let caption: string | undefined;
  let widthHint: string | undefined;
  if (opt?.text) {
    const optWidth = /(?:^|,)\s*width\s*=\s*([^,]+)/.exec(opt.text)?.[1]?.trim();
    if (optWidth) widthHint = optWidth;
  }
  const secondStart = skipHorizontalSpace(source, end, regionTo);
  if (secondStart < regionTo && source[secondStart] === '{') {
    const secondEnd = groupEnd(source, secondStart, '{', '}', regionTo);
    if (secondEnd !== null && secondEnd <= regionTo) {
      end = secondEnd;
      const firstTrimmed = figureRaw.trim();
      const secondText = source.slice(secondStart + 1, secondEnd - 1).trim();
      const lengthLike = /^(?:0?\.\d+|\d+(?:\.\d+)?)\s*(?:cm|mm|pt|bp|in|em|\\linewidth|\\textwidth|\\columnwidth)?$/;
      if (lengthLike.test(firstTrimmed) && secondText && !lengthLike.test(secondText)) {
        widthHint = firstTrimmed;
        figureRaw = secondText;
      } else if (secondText && !lengthLike.test(secondText)) {
        caption = secondText;
      } else if (lengthLike.test(secondText)) {
        widthHint = secondText;
      }
    }
  }
  const figure = parseFigureFromFragment(source, pos, end, cmd.name, figureRaw);
  if (widthHint && !figure.imageWidth) figure.imageWidth = widthHint;
  if (caption) figure.caption = caption;
  return {figure, end};
}

/**
 * Segment a question stem or solution body into rich renderable/editable parts
 * (editable inline prose, display math environments, editable tables, figures, lists, or localized raw chips).
 * Returns `undefined` when the region is plain inline content with no embedded block constructs.
 */
export function segmentExamBody(
  source: string,
  from: number,
  to: number,
  preamble?: ExamPreambleInfo,
  depth = 0
): ExamBodySegment[] | undefined {
  if (depth > 8 || from >= to) return undefined;

  let hasBlockConstruct = false;
  for (let pos = from; pos < to;) {
    const ch = source[pos]!;
    if (ch === '%' && !escaped(source, pos)) {
      const nl = source.indexOf('\n', pos);
      pos = nl < 0 || nl >= to ? to : nl + 1;
      continue;
    }
    if (ch === '$' || source.startsWith('\\(', pos) || source.startsWith('\\[', pos)) {
      pos = mathEnd(source, pos, to);
      continue;
    }
    if (ch === '{') {
      pos = groupEnd(source, pos, '{', '}', to) ?? to;
      continue;
    }
    if (source.startsWith('\\begin{', pos)) {
      hasBlockConstruct = true;
      break;
    }
    if (ch === '\\') {
      const cmd = commandAt(source, pos, to);
      if (cmd && isExamFigureCommand(cmd.name, preamble)) {
        hasBlockConstruct = true;
        break;
      }
      if (cmd) {pos = inlineCommandEnd(source, cmd, to); continue;}
    }
    pos++;
  }
  if (!hasBlockConstruct) return undefined;

  const segments: ExamBodySegment[] = [];
  let textStart = from;

  const flushText = (end: number) => {
    const trimmed = trimRange(source, textStart, end);
    if (trimmed.from >= trimmed.to) return;
    // Ignore chunks consisting purely of layout spacing/declarations/comments
    const cleaned = source.slice(trimmed.from, trimmed.to)
      .replace(/%[^\r\n]*/g, '')
      .replace(/\\(?:noindent|centering|hfill|vfill|smallskip|medskip|bigskip|quad|qquad|par|nointerlineskip)\b/g, '')
      .trim();
    if (!cleaned) return;
    if (isSimpleEditableFragment(source, trimmed.from, trimmed.to)) {
      segments.push({kind: 'text', from: trimmed.from, to: trimmed.to});
    } else {
      segments.push({kind: 'raw', from: trimmed.from, to: trimmed.to, label: 'LaTeX nâng cao'});
    }
  };

  for (let pos = from; pos < to;) {
    const ch = source[pos]!;
    if (ch === '%' && !escaped(source, pos)) {
      const nl = source.indexOf('\n', pos);
      pos = nl < 0 || nl >= to ? to : nl + 1;
      continue;
    }
    if (ch === '$' || source.startsWith('\\(', pos) || source.startsWith('\\[', pos)) {
      pos = mathEnd(source, pos, to);
      continue;
    }
    if (ch === '{') {
      pos = groupEnd(source, pos, '{', '}', to) ?? to;
      continue;
    }
    if (source.startsWith('\\begin{', pos)) {
      const env = environmentEnd(source, pos, 0, to);
      if (env?.closed) {
        flushText(pos);
        if (displayMathEnvironments.has(env.name)) {
          segments.push({kind: 'math', from: pos, to: env.end});
        } else if (tableEnvironments.has(env.name)) {
          const caption = extractSimpleCaption(source.slice(env.innerFrom, env.innerTo));
          segments.push({kind: 'table', from: pos, to: env.end, ...(caption ? {caption} : {})});
        } else if (env.name === 'tikzpicture') {
          segments.push({kind: 'figure', figure: {kind: 'tikz', from: pos, to: env.end, tikzSource: source.slice(pos, env.end)}});
        } else if (figureWrapperEnvironments.has(env.name)) {
          const innerTrimmed = source.slice(env.innerFrom, env.innerTo).trim();
          const caption = extractSimpleCaption(innerTrimmed);
          const fig = parseFigureFromFragment(source, pos, env.end, undefined, innerTrimmed);
          if (caption) fig.caption = caption;
          if (fig.kind === 'image' || fig.kind === 'tikz') {
            segments.push({kind: 'figure', figure: fig});
          } else {
            segments.push({kind: 'raw', from: pos, to: env.end, label: 'Figure'});
          }
        } else if (env.name === 'center' || env.name === 'flushleft' || env.name === 'flushright' || env.name === 'quote' || env.name === 'quotation') {
          const innerTrimmed = source.slice(env.innerFrom, env.innerTo).trim();
          if (isMediaOnlySnippet(innerTrimmed)) {
            segments.push({kind: 'figure', figure: parseFigureFromFragment(source, pos, env.end, undefined, innerTrimmed)});
          } else if (/^(?:\\centering\s*)?\\begin\{(?:tabular\*?|tabularx)\}[\s\S]*\\end\{(?:tabular\*?|tabularx)\}$/.test(innerTrimmed)) {
            segments.push({kind: 'table', from: pos, to: env.end});
          } else {
            const innerSegs = segmentExamBody(source, env.innerFrom, env.innerTo, preamble, depth + 1);
            if (innerSegs?.length) {
              segments.push(...innerSegs);
            } else {
              const trimmed = trimRange(source, env.innerFrom, env.innerTo);
              if (trimmed.from < trimmed.to) {
                if (isSimpleEditableFragment(source, trimmed.from, trimmed.to)) {
                  segments.push({kind: 'text', from: trimmed.from, to: trimmed.to});
                } else {
                  segments.push({kind: 'raw', from: pos, to: env.end, label: env.name});
                }
              }
            }
          }
        } else if (env.name === 'minipage') {
          const bodyStart = minipageInnerStart(source, env.innerFrom, env.innerTo);
          if (bodyStart !== null) {
            const innerTrimmed = source.slice(bodyStart, env.innerTo).trim();
            if (isMediaOnlySnippet(innerTrimmed)) {
              segments.push({kind: 'figure', figure: parseFigureFromFragment(source, pos, env.end, undefined, innerTrimmed)});
            } else {
              const innerSegs = segmentExamBody(source, bodyStart, env.innerTo, preamble, depth + 1);
              if (innerSegs?.length) segments.push(...innerSegs);
              else {
                const trimmed = trimRange(source, bodyStart, env.innerTo);
                if (trimmed.from < trimmed.to) {
                  segments.push(
                    isSimpleEditableFragment(source, trimmed.from, trimmed.to)
                      ? {kind: 'text', from: trimmed.from, to: trimmed.to}
                      : {kind: 'raw', from: pos, to: env.end, label: 'minipage'}
                  );
                }
              }
            }
          } else {
            segments.push({kind: 'raw', from: pos, to: env.end, label: 'minipage'});
          }
        } else if (env.name === 'itemize' || env.name === 'enumerate') {
          const items = parseSimpleBodyList(source, {name: env.name, innerFrom: env.innerFrom, innerTo: env.innerTo});
          if (items && items.every(item => isSimpleEditableFragment(source, item.contentFrom, item.contentTo))) {
            segments.push({kind: 'list', listType: env.name, from: pos, to: env.end, items});
          } else {
            segments.push({kind: 'raw', from: pos, to: env.end, label: 'Custom list'});
          }
        } else {
          segments.push({kind: 'raw', from: pos, to: env.end, label: env.name});
        }
        pos = env.end;
        textStart = pos;
        continue;
      }
    }
    if (ch === '\\') {
      const cmd = commandAt(source, pos, to);
      if (cmd && isExamFigureCommand(cmd.name, preamble)) {
        const parsedFig = parseFigureCommandAt(source, pos, cmd, to);
        if (parsedFig) {
          flushText(pos);
          segments.push({kind: 'figure', figure: parsedFig.figure});
          pos = parsedFig.end;
          textStart = pos;
          continue;
        }
      }
      if (cmd) {pos = inlineCommandEnd(source, cmd, to); continue;}
    }
    pos++;
  }

  flushText(to);
  return segments.length ? segments : undefined;
}

const explicitNumberArgPattern = /^(?:(?:Câu|Bài|Ví\s*dụ|Question|Problem|Exercise)\s*)?(\d+[a-zA-Z]?)\.?$/i;

function extractExplicitNumberArg(raw: string): string | null {
  const cleaned = raw
    .replace(/\\(?:textbf|bfseries|bf|textnormal|textrm)\b/g, '')
    .replace(/[{}]/g, '')
    .trim();
  const match = explicitNumberArgPattern.exec(cleaned);
  return match ? match[1]! : null;
}

export interface PlainExamQuestionStart {
  kind: ExamQuestionKind;
  labelPrefix: string;
  counter: string;
  explicitNumber: string;
  bodyFrom: number;
}

const plainQuestionPatterns = [
  /^(?:\\noindent\s*)?\\textbf\s*\{\s*(?:\\textcolor(?:\[[^\]]*\])?\{[^}]*\}\s*\{\s*)?(Câu|Bài|Ví\s*dụ|Question)\s+(\d+[a-zA-Z]?)\s*[.:]?\s*\}\s*\}?\s*[.:]?[ \t]*/i,
  /^(?:\\noindent\s*)?\\textcolor(?:\[[^\]]*\])?\{[^}]*\}\s*\{\s*\\textbf\s*\{\s*(Câu|Bài|Ví\s*dụ|Question)\s+(\d+[a-zA-Z]?)\s*[.:]?\s*\}\s*\}\s*[.:]?[ \t]*/i,
  /^(?:\\noindent\s*)?\{\s*\\(?:bfseries|bf)(?:\s*\\color(?:\[[^\]]*\])?\{[^}]*\})?\s+(Câu|Bài|Ví\s*dụ|Question)\s+(\d+[a-zA-Z]?)\s*[.:]?\s*\}\s*[.:]?[ \t]*/i
];

/** Match a plain-LaTeX bold question start like `\noindent\textbf{Câu 1.} ...` without custom macros. */
export function matchPlainExamQuestionStart(source: string, from: number, to: number): PlainExamQuestionStart | null {
  const head = source.slice(from, Math.min(to, from + 180));
  for (const pattern of plainQuestionPatterns) {
    const match = pattern.exec(head);
    if (!match) continue;
    const rawPrefix = match[1]!.replace(/\s+/g, ' ').trim();
    const num = match[2]!;
    const bodyFrom = from + match[0].length;
    if (bodyFrom >= to || !source.slice(bodyFrom, to).trim()) return null;
    const lower = rawPrefix.toLowerCase();
    const kind: ExamQuestionKind = lower.startsWith('bài') ? 'exercise' : lower.startsWith('ví') ? 'example' : 'question';
    const counter = lower.startsWith('bài') ? 'bai' : lower.startsWith('ví') ? 'vd' : lower.startsWith('question') ? 'question' : 'cau';
    const labelPrefix = lower.startsWith('bài') ? 'Bài' : lower.startsWith('ví') ? 'Ví dụ' : lower.startsWith('question') ? 'Question' : 'Câu';
    return {kind, labelPrefix, counter, explicitNumber: num, bodyFrom};
  }
  return null;
}

/**
 * Parse a single exam question block (command, environment, or plain `\textbf{Câu 1.}`)
 * into exact editable sub-ranges for stem (or rich segments), figures, choices, short answer, and solution.
 */
export function parseExamQuestionBlock(
  source: string,
  from: number,
  to: number,
  options?: {
    syntax: 'command' | 'environment';
    marker: string;
    kind: ExamQuestionKind;
    labelPrefix: string;
    counter: string;
    explicitNumber?: string;
    takesNumberArg?: boolean;
    tag?: string;
    bodyFrom: number;
    bodyTo: number;
  },
  preamble?: ExamPreambleInfo
): VisualExamQuestion | null {
  let syntax: 'command' | 'environment' = options?.syntax ?? 'command';
  let marker = options?.marker ?? '';
  let kind: ExamQuestionKind = options?.kind ?? 'question';
  let labelPrefix = options?.labelPrefix ?? '';
  let counter = options?.counter ?? 'cau';
  let explicitNumber = options?.explicitNumber;
  let takesNumberArg = options?.takesNumberArg;
  let tag = options?.tag;
  let bodyFrom = options?.bodyFrom ?? from;
  let bodyTo = options?.bodyTo ?? to;
  let cmdSpec: QuestionSpec | undefined;

  if (!options) {
    if (source.startsWith('\\begin{', from)) {
      const env = environmentEnd(source, from, 0, to);
      const spec = env?.closed ? getQuestionEnvironmentSpec(env.name, preamble) : undefined;
      if (!env || !spec) return null;
      cmdSpec = spec;
      syntax = 'environment';
      marker = env.name;
      kind = spec.kind;
      labelPrefix = spec.labelPrefix;
      counter = spec.counter;
      takesNumberArg = spec.takesNumberArg;
      bodyFrom = env.innerFrom;
      bodyTo = env.innerTo;
      const opt = readOptionalBracketArg(source, bodyFrom, bodyTo);
      if (opt) {
        tag = opt.text || undefined;
        bodyFrom = opt.to;
      }
      // Handle environments taking a mandatory number/title arg: \begin{cau}{1} ... \end{cau}
      const firstBrace = readBalancedBracedArg(source, bodyFrom, bodyTo);
      if (firstBrace) {
        const afterBrace = skipArgGap(source, firstBrace.argTo, bodyTo);
        const numText = extractExplicitNumberArg(source.slice(firstBrace.innerFrom, firstBrace.innerTo));
        if ((spec.takesNumberArg || numText !== null) && afterBrace < bodyTo) {
          if (numText) explicitNumber = numText;
          else if (spec.takesNumberArg) {
            const rawNum = source.slice(firstBrace.innerFrom, firstBrace.innerTo).trim();
            if (rawNum && rawNum.length <= 24) explicitNumber = rawNum;
          }
          takesNumberArg = true;
          bodyFrom = firstBrace.argTo;
        }
      }
    } else if (source[from] === '\\') {
      const cmd = commandAt(source, from, to);
      const spec = cmd ? getQuestionCommandSpec(cmd.name, preamble) : undefined;
      if (cmd && spec) {
        cmdSpec = spec;
        syntax = 'command';
        marker = cmd.name;
        kind = spec.kind;
        labelPrefix = spec.labelPrefix;
        counter = spec.counter;
        takesNumberArg = spec.takesNumberArg;
        bodyFrom = cmd.end;
        const opt = readOptionalBracketArg(source, bodyFrom, to);
        if (opt) {
          tag = opt.text || undefined;
          bodyFrom = opt.to;
        }
      }
    }
  }

  let scanFrom = bodyFrom;
  let scanTo = bodyTo;
  let trailingSubpartsFrom: number | null = null;

  // Handle \cau{1} ..., \cau{1}{stem...}, \Cau{stem...}, and \Cau{stem...}\Bon{...}
  if (syntax === 'command' && marker) {
    const firstArg = readBalancedBracedArg(source, scanFrom, scanTo);
    if (firstArg) {
      const innerRaw = source.slice(firstArg.innerFrom, firstArg.innerTo);
      const innerPreview = innerRaw.trimStart();
      const isStyledGroup = /^\\(?:bfseries|bf|itshape|it|color|large|Large|LARGE|huge|Huge|small|footnotesize|centering)\b/.test(innerPreview);
      const afterFirst = skipArgGap(source, firstArg.argTo, scanTo);
      const numText = !isStyledGroup ? extractExplicitNumberArg(innerRaw) : null;

      if ((cmdSpec?.takesNumberArg || numText !== null) && afterFirst < scanTo) {
        // Explicit number arg: \cau{1} Trong không gian... OR \cau{1}{Trong không gian...}
        explicitNumber = numText ?? (innerRaw.trim().length <= 24 ? innerRaw.trim() : undefined);
        takesNumberArg = true;
        scanFrom = firstArg.argTo;

        // Check if a second braced arg wraps the question body: \cau{1}{body}
        const secondArg = readBalancedBracedArg(source, scanFrom, scanTo);
        if (secondArg) {
          const secondPreview = source.slice(secondArg.innerFrom, secondArg.innerTo).trimStart();
          const secondStyled = /^\\(?:bfseries|bf|itshape|it|color|large|Large|LARGE|huge|Huge|small|footnotesize|centering)\b/.test(secondPreview);
          const afterSecond = skipArgGap(source, secondArg.argTo, scanTo);
          if (!secondStyled) {
            if (afterSecond >= scanTo) {
              scanFrom = secondArg.innerFrom;
              scanTo = secondArg.innerTo;
            } else if (isFollowedByExamSubpart(source, afterSecond, scanTo, preamble)) {
              scanFrom = secondArg.innerFrom;
              scanTo = secondArg.innerTo;
              trailingSubpartsFrom = afterSecond;
            }
          }
        }
      } else if (!isStyledGroup) {
        // Single braced body arg: \Cau{...} or \Cau{stem...}\Bon{A}{B}{C}{D}
        if (afterFirst >= scanTo) {
          scanFrom = firstArg.innerFrom;
          scanTo = firstArg.innerTo;
        } else if (isFollowedByExamSubpart(source, afterFirst, scanTo, preamble)) {
          scanFrom = firstArg.innerFrom;
          scanTo = firstArg.innerTo;
          trailingSubpartsFrom = afterFirst;
        }
      }
    }
  }

  const figures: ExamFigureRef[] = [];
  let choices: ExamChoiceGroup | undefined;
  let shortAnswer: ExamShortAnswer | undefined;
  let solution: ExamSolution | undefined;

  interface StructuralCut { from: number; to: number; role: 'choice' | 'shortans' | 'solution' | 'figure' | 'immini'; }
  const cuts: StructuralCut[] = [];
  const scanState: {imminiLeft: {from: number; to: number} | null} = {imminiLeft: null};

  function buildSolution(solCmd: string, solFrom: number, solTo: number, innerFrom: number, innerTo: number): ExamSolution {
    const inner = trimRange(source, innerFrom, innerTo);
    const contentFrom = inner.from === inner.to ? innerFrom : inner.from;
    const contentTo = inner.from === inner.to ? innerTo : inner.to;
    const segments = segmentExamBody(source, contentFrom, contentTo, preamble);
    const editable = segments
      ? segments.some(seg => seg.kind !== 'raw')
      : isSimpleEditableFragment(source, contentFrom, contentTo);
    return {
      command: solCmd,
      from: solFrom,
      to: solTo,
      contentFrom,
      contentTo,
      editable,
      ...(segments ? {segments} : {})
    };
  }

  function scanRegion(regionFrom: number, regionTo: number, allowImmini: boolean) {
    for (let pos = regionFrom; pos < regionTo;) {
      const ch = source[pos]!;
      if (ch === '%' && !escaped(source, pos)) {
        const nl = source.indexOf('\n', pos);
        pos = nl < 0 || nl >= regionTo ? regionTo : nl + 1;
        continue;
      }
      if (ch === '$' || source.startsWith('\\(', pos) || source.startsWith('\\[', pos)) {
        pos = mathEnd(source, pos, regionTo);
        continue;
      }
      if (ch === '{') {
        pos = groupEnd(source, pos, '{', '}', regionTo) ?? regionTo;
        continue;
      }
      if (source.startsWith('\\begin{', pos)) {
        const env = environmentEnd(source, pos, 0, regionTo);
        if (env?.closed) {
          // Side-by-side minipage pair (alternative to \immini)
          if (allowImmini && env.name === 'minipage' && !source.slice(regionFrom, pos).trim()) {
            const firstBody = minipageInnerStart(source, env.innerFrom, env.innerTo);
            if (firstBody !== null) {
              let gap = env.end;
              while (gap < regionTo) {
                if (/\s/.test(source[gap]!)) {gap++; continue;}
                if (source[gap] === '%') {const nl = source.indexOf('\n', gap); gap = nl < 0 ? regionTo : nl + 1; continue;}
                if (source[gap] === '\\') {
                  const spCmd = commandAt(source, gap, regionTo);
                  const spEnd = spCmd ? inlineSpacingEnd(source, spCmd, regionTo) : null;
                  if (spEnd !== null) {gap = spEnd; continue;}
                }
                break;
              }
              if (source.startsWith('\\begin{minipage}', gap)) {
                const secondEnv = environmentEnd(source, gap, 0, regionTo);
                const secondBody = secondEnv?.closed ? minipageInnerStart(source, secondEnv.innerFrom, secondEnv.innerTo) : null;
                if (secondEnv && secondBody !== null) {
                  const secondTrimmed = source.slice(secondBody, secondEnv.innerTo).trim();
                  if (isMediaOnlySnippet(secondTrimmed)) {
                    scanState.imminiLeft = {from: firstBody, to: env.innerTo};
                    figures.push(parseFigureFromFragment(source, gap, secondEnv.end, 'minipage', secondTrimmed, true));
                    cuts.push({from: pos, to: secondEnv.end, role: 'immini'});
                    pos = secondEnv.end;
                    continue;
                  }
                }
              }
            }
          }
          // Choice environments (\begin{choices}, \begin{tasks}, \begin{enumerate}[label=\Alph*.])
          if (!choices && (examChoiceEnvironments.has(env.name) || env.name === 'enumerate')) {
            const parsed = parseChoiceEnvironment(source, pos, env);
            if (parsed) {
              choices = parsed;
              cuts.push({from: pos, to: env.end, role: 'choice'});
              pos = env.end;
              continue;
            }
          }
          // \begin{multicols}{2}\begin{enumerate}[label=\Alph*.]...\end{enumerate}\end{multicols}
          if (!choices && env.name === 'multicols') {
            const colArg = readBalancedBracedArg(source, env.innerFrom, env.innerTo);
            if (colArg) {
              const colNum = Number(source.slice(colArg.innerFrom, colArg.innerTo).trim());
              const cols: ExamChoiceColumns = colNum >= 4 ? 4 : colNum >= 2 ? 2 : 1;
              const innerStart = skipArgGap(source, colArg.argTo, env.innerTo);
              if (source.startsWith('\\begin{', innerStart)) {
                const innerEnv = environmentEnd(source, innerStart, 0, env.innerTo);
                if (innerEnv?.closed && (innerEnv.name === 'enumerate' || examChoiceEnvironments.has(innerEnv.name))
                  && !source.slice(innerEnv.end, env.innerTo).trim()) {
                  const parsed = parseChoiceEnvironment(source, innerStart, innerEnv, cols);
                  if (parsed) {
                    choices = {...parsed, from: pos, to: env.end};
                    cuts.push({from: pos, to: env.end, role: 'choice'});
                    pos = env.end;
                    continue;
                  }
                }
              }
            }
          }
          // Tabular/tabularx formatted specifically as A./B./C./D. choices
          if (!choices && (env.name === 'tabular' || env.name === 'tabularx' || env.name === 'tabular*')) {
            const parsed = parseChoiceTabular(source, pos, env);
            if (parsed) {
              choices = parsed;
              cuts.push({from: pos, to: env.end, role: 'choice'});
              pos = env.end;
              continue;
            }
          }
          if (!solution && isExamSolutionEnvironment(env.name, preamble)) {
            solution = buildSolution(env.name, pos, env.end, env.innerFrom, env.innerTo);
            cuts.push({from: pos, to: env.end, role: 'solution'});
            pos = env.end;
            continue;
          }
          if (env.name === 'tikzpicture') {
            figures.push({kind: 'tikz', from: pos, to: env.end, tikzSource: source.slice(pos, env.end)});
            cuts.push({from: pos, to: env.end, role: 'figure'});
            pos = env.end;
            continue;
          }
          if (env.name === 'center') {
            const centerInner = source.slice(env.innerFrom, env.innerTo).trim();
            if (isMediaOnlySnippet(centerInner)) {
              figures.push(parseFigureFromFragment(source, pos, env.end, undefined, centerInner));
              cuts.push({from: pos, to: env.end, role: 'figure'});
              pos = env.end;
              continue;
            }
          }
          pos = env.end;
          continue;
        }
      }
      if (ch === '\\') {
        const cmd = commandAt(source, pos, regionTo);
        if (cmd) {
          if (allowImmini && cmd.name === 'immini') {
            let cursor = cmd.end;
            const opt = readOptionalBracketArg(source, cursor, regionTo);
            if (opt) cursor = opt.to;
            const first = readBalancedBracedArg(source, cursor, regionTo);
            const second = first ? readBalancedBracedArg(source, first.argTo, regionTo) : null;
            if (first && second) {
              const before = source.slice(regionFrom, pos).trim();
              if (!before) {
                scanState.imminiLeft = {from: first.innerFrom, to: first.innerTo};
                figures.push(parseFigureFromFragment(source, second.argFrom, second.argTo, 'immini', source.slice(second.innerFrom, second.innerTo), true));
                cuts.push({from: pos, to: second.argTo, role: 'immini'});
                pos = second.argTo;
                continue;
              }
            }
          }
          if (!shortAnswer && isExamShortAnswerCommand(cmd.name, preamble)) {
            let cursor = cmd.end;
            const opt = readOptionalBracketArg(source, cursor, regionTo);
            if (opt) cursor = opt.to;
            const arg = readBalancedBracedArg(source, cursor, regionTo);
            if (arg) {
              const inner = trimRange(source, arg.innerFrom, arg.innerTo);
              shortAnswer = {
                command: cmd.name,
                from: pos,
                to: arg.argTo,
                contentFrom: inner.from === inner.to ? arg.innerFrom : inner.from,
                contentTo: inner.from === inner.to ? arg.innerTo : inner.to
              };
              cuts.push({from: pos, to: arg.argTo, role: 'shortans'});
              pos = arg.argTo;
              continue;
            }
          }
          if (!solution && isExamSolutionCommand(cmd.name, preamble)) {
            let cursor = cmd.end;
            const opt = readOptionalBracketArg(source, cursor, regionTo);
            if (opt) cursor = opt.to;
            const arg = readBalancedBracedArg(source, cursor, regionTo);
            if (arg) {
              solution = buildSolution(cmd.name, pos, arg.argTo, arg.innerFrom, arg.innerTo);
              cuts.push({from: pos, to: arg.argTo, role: 'solution'});
              pos = arg.argTo;
              continue;
            }
          }
          if (isExamFigureCommand(cmd.name, preamble)) {
            const parsedFig = parseFigureCommandAt(source, pos, cmd, regionTo);
            if (parsedFig) {
              figures.push(parsedFig.figure);
              cuts.push({from: pos, to: parsedFig.end, role: 'figure'});
              pos = parsedFig.end;
              continue;
            }
          }
          if (!choices) {
            const parsed = parseChoiceCommand(source, pos, cmd, regionTo, preamble);
            if (parsed) {
              choices = parsed;
              cuts.push({from: pos, to: parsed.to, role: 'choice'});
              pos = parsed.to;
              continue;
            }
          }
          pos = inlineCommandEnd(source, cmd, regionTo);
          continue;
        }
      }
      pos++;
    }
  }

  scanRegion(scanFrom, scanTo, true);
  if (trailingSubpartsFrom !== null) {
    scanRegion(trailingSubpartsFrom, bodyTo, false);
  }

  if (!marker && !explicitNumber && !choices && !shortAnswer) return null;

  let stemRegionFrom = scanFrom;
  let stemRegionTo = scanTo;

  const imminiRange = scanState.imminiLeft;
  if (imminiRange) {
    const innerCutsStart = cuts.length;
    scanRegion(imminiRange.from, imminiRange.to, false);
    const innerCuts = cuts.slice(innerCutsStart).sort((a, b) => a.from - b.from);
    stemRegionFrom = imminiRange.from;
    stemRegionTo = innerCuts.length > 0 ? innerCuts[0]!.from : imminiRange.to;
  } else {
    const sortedCuts = [...cuts].filter(cut => cut.from >= scanFrom && cut.to <= scanTo).sort((a, b) => a.from - b.from);
    const firstNonFigureCut = sortedCuts.find(cut => cut.role !== 'figure');
    const boundary = firstNonFigureCut ? firstNonFigureCut.from : scanTo;
    let stemEnd = boundary;
    const keptFigures: ExamFigureRef[] = [];
    const figureCuts = sortedCuts.filter(cut => cut.role === 'figure' && cut.to <= boundary);
    for (let i = figureCuts.length - 1; i >= 0; i--) {
      const cut = figureCuts[i]!;
      if (!source.slice(cut.to, stemEnd).trim()) {
        stemEnd = cut.from;
        const fig = figures.find(f => f.from === cut.from && f.to === cut.to);
        if (fig) keptFigures.unshift(fig);
      }
    }
    for (const fig of figures) {
      if (fig.sideBySide || fig.from >= boundary) {
        if (!keptFigures.includes(fig)) keptFigures.push(fig);
      }
    }
    figures.length = 0;
    figures.push(...keptFigures);
    stemRegionTo = stemEnd;
  }

  const trimmedStem = trimRange(source, stemRegionFrom, stemRegionTo);
  const stemFrom = trimmedStem.from === trimmedStem.to ? stemRegionFrom : trimmedStem.from;
  const stemTo = trimmedStem.from === trimmedStem.to ? stemRegionFrom : trimmedStem.to;
  const stemSegments = segmentExamBody(source, stemFrom, stemTo, preamble);
  const stemEditable = stemSegments
    ? stemSegments.some(seg => seg.kind !== 'raw')
    : isSimpleEditableFragment(source, stemFrom, stemTo);

  return {
    kind,
    syntax,
    marker,
    counter,
    labelPrefix,
    ...(explicitNumber ? {explicitNumber} : {}),
    ...(takesNumberArg ? {takesNumberArg: true} : {}),
    ...(tag ? {tag} : {}),
    from,
    to,
    stemFrom,
    stemTo,
    stemEditable,
    ...(stemSegments ? {stemSegments} : {}),
    figures,
    ...(choices ? {choices} : {}),
    ...(shortAnswer ? {shortAnswer} : {}),
    ...(solution ? {solution} : {})
  };
}

function isFollowedByExamSubpart(source: string, at: number, limit: number, preamble?: ExamPreambleInfo): boolean {
  if (at >= limit || source[at] !== '\\') return false;
  if (source.startsWith('\\begin{', at)) {
    const env = environmentEnd(source, at, 0, limit);
    return Boolean(env?.closed && (
      examChoiceEnvironments.has(env.name)
      || isExamSolutionEnvironment(env.name, preamble)
      || env.name === 'tikzpicture'
      || env.name === 'center'
      || env.name === 'enumerate'
      || env.name === 'multicols'
    ));
  }
  const cmd = commandAt(source, at, limit);
  if (!cmd) return false;
  return Boolean(
    getChoiceCommandSpec(cmd.name, preamble)
    || isExamShortAnswerCommand(cmd.name, preamble)
    || isExamSolutionCommand(cmd.name, preamble)
    || isExamFigureCommand(cmd.name, preamble)
    || probeHeuristicChoiceEnd(source, cmd, limit, preamble) !== null
  );
}

interface ParsedMacroDef {
  name: string;
  arity: number;
  mandatoryArity: number;
  hasOptionalArg: boolean;
  optionalArgDefault?: string;
  body: string;
}

function parseXparseArgSpec(argSpec: string): {arity: number; mandatoryArity: number; hasOptionalArg: boolean; optionalArgDefault?: string} {
  let arity = 0;
  let mandatoryArity = 0;
  let hasOptionalArg = false;
  let optionalArgDefault: string | undefined;
  for (let i = 0; i < argSpec.length; i++) {
    const ch = argSpec[i]!;
    if (/\s|\+/.test(ch)) continue;
    if (ch === 'm') {
      arity++;
      mandatoryArity++;
    } else if (ch === 'o' || ch === 'O' || ch === 'd' || ch === 'D') {
      arity++;
      hasOptionalArg = true;
      if (ch === 'O' || ch === 'D') {
        const nextBrace = skipHorizontalSpace(argSpec, i + 1);
        if (argSpec[nextBrace] === '{') {
          const end = groupEnd(argSpec, nextBrace);
          if (end !== null) {
            optionalArgDefault = argSpec.slice(nextBrace + 1, end - 1).trim();
            i = end - 1;
          }
        }
      }
    } else if (ch === 's' || ch === 't') {
      arity++;
      if (ch === 't') i++;
    }
  }
  return {arity, mandatoryArity, hasOptionalArg, ...(optionalArgDefault !== undefined ? {optionalArgDefault} : {})};
}

function inferChoiceSpecFromDef(def: ParsedMacroDef): DynamicChoiceSpec | null {
  if (def.mandatoryArity !== 4) return null;
  const firstChoiceParam = def.hasOptionalArg ? 2 : 1;
  const hasAllChoiceParams = [0, 1, 2, 3].every(offset => def.body.includes(`#${firstChoiceParam + offset}`));
  if (!hasAllChoiceParams) return null;

  const choiceNameLike = /^(?:choice|chon|luachon|phuongan|pa|dapan|dap|abcd|bon|hai|doc|mot|menhde|dungsai|ds|tf|mc|opt|options?|ans|answers?)[a-zA-Z0-9*]*$/i.test(def.name);
  const bodyHasAbcdLabels = /(?:^|[^a-zA-Z\\])(?:\(?A[.)]|\\textbf\{A|A\.|\\Alph\b)[\s\S]*(?:\(?B[.)]|\\textbf\{B|B\.)/.test(def.body);
  const bodyHasTfLabels = /(?:^|[^a-zA-Z\\])(?:\(?a[.)]|\\textbf\{a|a\)|\\alph\b)[\s\S]*(?:\(?b[.)]|\\textbf\{b|b\))/.test(def.body);
  const bodyHasGrid = /\\begin\{(?:tabular|tabularx|multicols|tasks|enumerate|minipage)\}|\\parbox|\\makebox|\\choice|\\Bon|\\Hai|\\Doc/.test(def.body);
  if (!choiceNameLike && !bodyHasAbcdLabels && !bodyHasTfLabels && !bodyHasGrid) return null;

  const style: ExamChoiceStyle = /(?:tf|ds|dungsai|menhde)$/i.test(def.name) || (bodyHasTfLabels && !bodyHasAbcdLabels)
    ? 'tf'
    : 'abcd';

  let columns: ExamChoiceColumns | 'auto' = 'auto';
  if (!def.hasOptionalArg) {
    if (/XXXX|\*\{4\}|multicols\}\{4\}|tasks\}\(4\)|0\.2[0-5]\\(?:line|text|column)width/.test(def.body)) columns = 4;
    else if (/XX|\*\{2\}|multicols\}\{2\}|tasks\}\(2\)|0\.4[5-9]\\(?:line|text|column)width|0\.5\\(?:line|text|column)width/.test(def.body)) columns = 2;
    else if (/(?:&[^\\]*){3}/.test(def.body)) columns = 4;
    else if (/&[\s\S]*\\\\[\s\S]*&/.test(def.body)) columns = 2;
    else if (/\\begin\{enumerate\}|\\\\|\\par\b/.test(def.body) && !def.body.includes('&') && !/\\hfill\b/.test(def.body)) columns = 1;
  }

  return {
    name: def.name,
    style,
    columns,
    layoutFamily: 'custom',
    ...(def.hasOptionalArg ? {hasOptionalArg: true} : {}),
    ...(def.optionalArgDefault !== undefined ? {optionalArgDefault: def.optionalArgDefault} : {})
  };
}

function classifyQuestionLabel(body: string): {kind: ExamQuestionKind; labelPrefix: string; counter: string} | null {
  if (/(?:ĐỀ\s|PHẦN\s|MÃ\s*ĐỀ|Lời\s*giải|Hướng\s*dẫn|Đáp\s*(?:án|số)|Solution|Proof|Chứng\s*minh)/i.test(body)) return null;
  if (/(?:^|[^\p{L}])Câu(?:[^\p{L}]|$)/iu.test(body)) return {kind: 'question', labelPrefix: 'Câu', counter: 'cau'};
  if (/(?:^|[^\p{L}])Bài(?:[^\p{L}]|$)/iu.test(body)) return {kind: 'exercise', labelPrefix: 'Bài', counter: 'bai'};
  if (/(?:^|[^\p{L}])Ví\s*dụ(?:[^\p{L}]|$)/iu.test(body)) return {kind: 'example', labelPrefix: 'Ví dụ', counter: 'vd'};
  if (/\bQuestion\b/i.test(body)) return {kind: 'question', labelPrefix: 'Question', counter: 'question'};
  if (/\bProblem\b/i.test(body)) return {kind: 'exercise', labelPrefix: 'Problem', counter: 'problem'};
  if (/\bExercise\b/i.test(body)) return {kind: 'exercise', labelPrefix: 'Exercise', counter: 'exercise'};
  return null;
}

function inferQuestionArgShape(body: string, mandatoryArity: number, hasOptionalArg: boolean): {takesNumberArg?: boolean; bodyArgIndex?: 1 | 2} {
  if (mandatoryArity === 0) return {};
  const numParam = hasOptionalArg ? '#2' : '#1';
  const nextParam = hasOptionalArg ? '#3' : '#2';
  const labelFollowedByNum = new RegExp(`(?:Câu|Bài|Ví\\s*dụ|Question|Problem|Exercise)(?:\\s|~|\\\\\\s)*${numParam}`, 'i').test(body);
  const usesCounter = /\\(?:refstepcounter|stepcounter|the[a-zA-Z]+|arabic|roman|Roman)\b/.test(body);
  if (mandatoryArity === 1) {
    if (labelFollowedByNum && !usesCounter) return {takesNumberArg: true};
    return {bodyArgIndex: 1};
  }
  if (mandatoryArity === 2 && labelFollowedByNum && body.includes(nextParam)) {
    return {takesNumberArg: true, bodyArgIndex: 2};
  }
  return {};
}

function extractCounterName(body: string, fallback: string): string {
  const match = /\\(?:refstepcounter|stepcounter)\s*\{([a-zA-Z]+)\}/.exec(body);
  return match ? match[1]!.toLowerCase() : fallback.toLowerCase();
}

function isPureLayoutBody(body: string): boolean {
  let sawAny = false;
  for (let pos = 0; pos < body.length;) {
    const ch = body[pos]!;
    if (/\s/.test(ch)) {pos++; continue;}
    if (ch === '{' || ch === '}') {pos++; continue;}
    if (ch !== '\\') return false;
    const cmd = commandAt(body, pos);
    if (!cmd) return false;
    const end = inlineSpacingEnd(body, cmd)
      ?? texRegisterAssignmentEnd(body, cmd)
      ?? declarationCommandEnd(body, cmd, layoutDeclarationCommands)
      ?? declarationCommandEnd(body, cmd, inlineDeclarationCommands);
    if (end === null) return false;
    sawAny = true;
    pos = end;
  }
  return sawAny;
}

function extractSimpleInlineText(body: string): string | null {
  if (!body || body.length > 140 || /#|\\(?:begin|end|def|gdef|edef|xdef|let|if|else|fi|input|include|includegraphics|refstepcounter|stepcounter|setcounter|the[a-zA-Z]+|rule|dotfill|hrule|par|vspace|hspace|vskip|hskip|newline)/.test(body)) {
    return null;
  }
  // Skip genuine math macros (\mathbb, \frac, \operatorname, ^, _, etc.)
  if (/\\(?:mathbb|mathcal|mathfrak|mathscr|mathrm|mathbf|operatorname|vec|overrightarrow|widehat|frac|dfrac|tfrac|int|sum|prod|lim|sin|cos|tan|log|ln|sqrt|left|right|parallel|perp|notin|in|subset|cup|cap|cdot|times|pm|mp|le|ge|neq|approx|infty|alpha|beta|gamma|delta|Delta|pi|theta|lambda|omega|to|rightarrow|Rightarrow|Leftrightarrow)\b|[\^_$]/.test(body)) {
    return null;
  }
  const plain = body
    .replace(/\\(?:textbf|textit|emph|underline|uline|textnormal|textrm|textsf|texttt|textmd|textup|textsl|textsc|MakeUppercase|MakeLowercase|mbox|fbox)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\textcolor(?:\[[^\]]*\])?\{[^{}]*\}\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:bfseries|bf|itshape|it|em|rmfamily|sffamily|ttfamily|normalfont|selectfont|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|noindent|centering)\b/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain || plain.includes('\\')) return null;
  return plain;
}

function extractSimpleInlineWrapper(body: string): DynamicInlineWrapperSpec | null {
  if (!body || body.length > 180 || /\\(?:begin|end|def|gdef|edef|xdef|let|if|else|fi|input|include|includegraphics|refstepcounter|stepcounter|setcounter|par\b)/.test(body)) {
    return null;
  }
  const paramMatches = body.match(/#\d/g);
  if (!paramMatches || paramMatches.length !== 1 || paramMatches[0] !== '#1') return null;
  // Must not introduce extra literal words around #1
  const withoutMacros = body
    .replace(/\\textcolor(?:\[[^\]]*\])?\{([^{}]*)\}/g, '')
    .replace(/\\color(?:\[[^\]]*\])?\{([^{}]*)\}/g, '')
    .replace(/\\(?:textbf|textit|emph|underline|uline|textnormal|textrm|textsf|texttt|textmd|textup|textsl|textsc|MakeUppercase|MakeLowercase|mbox|fbox|centerline|bfseries|bf|itshape|it|em|rmfamily|sffamily|ttfamily|normalfont|selectfont|tiny|scriptsize|footnotesize|small|normalsize|large|Large|LARGE|huge|Huge|sout|st)\b/g, '')
    .replace(/#1/g, '')
    .replace(/[{}]/g, '')
    .trim();
  if (withoutMacros.length > 0) return null;

  const spec: DynamicInlineWrapperSpec = {};
  if (/\\(?:textbf|bfseries|bf)\b/.test(body)) spec.style = 'bold';
  else if (/\\(?:textit|emph|itshape|it|em|textsl)\b/.test(body)) spec.style = 'italic';
  else if (/\\(?:texttt|ttfamily)\b/.test(body)) spec.style = 'mono';
  else if (/\\textsc\b/.test(body)) spec.style = 'smallcaps';
  else if (/\\(?:sout|st)\b/.test(body)) spec.style = 'strikethrough';

  const colorMatch = /\\(?:textcolor|color)(?:\[[^\]]*\])?\{([^{}]*)\}/.exec(body);
  if (colorMatch) {
    const base = colorMatch[1]!.trim().toLowerCase().split('!')[0]?.trim();
    if (base && safePreambleColors[base]) spec.color = safePreambleColors[base];
  }
  if (/\\fbox\b/.test(body)) spec.box = 'frame';
  else if (/\\centerline\b/.test(body)) spec.box = 'center';
  return spec;
}

/**
 * Inspect preamble (and optionally body) to learn exam packages, custom question/choice/figure/shortans/solution/heading macros,
 * figure macro path prefixes, simple inline text/wrapper macros, and safe math macros for KaTeX.
 */
export function parseExamPreamble(source: string): ExamPreambleInfo {
  const bodyIdx = source.indexOf('\\begin{document}');
  const preamble = bodyIdx >= 0 ? source.slice(0, bodyIdx) : source;
  const body = bodyIdx >= 0 ? source.slice(bodyIdx) : source;
  const uncommentedPreamble = preamble.replace(/((?:^|[^\\\r\n])(?:\\\\)*)%[^\r\n]*/gm, '$1');
  const uncommentedBody = body.replace(/((?:^|[^\\\r\n])(?:\\\\)*)%[^\r\n]*/gm, '$1');

  const hasExTest = /\\usepackage(?:\[[^\]]*\])?\{[^}]*\bex_test\b[^}]*\}/.test(uncommentedPreamble);
  const hasExamClass = /\\documentclass(?:\[[^\]]*\])?\{exam\}/.test(uncommentedPreamble);
  const choiceCommands = new Set<string>();
  const figureMacroHints = new Map<string, ExamFigureMacroHint>();
  const mathMacros: Record<string, string> = {};

  const dynamicQuestionCommands = new Map<string, DynamicQuestionSpec>();
  const dynamicQuestionEnvironments = new Map<string, DynamicQuestionSpec>();
  const dynamicChoiceCommands = new Map<string, DynamicChoiceSpec>();
  const dynamicShortAnswerCommands = new Set<string>();
  const dynamicSolutionCommands = new Set<string>();
  const dynamicSolutionEnvironments = new Set<string>();
  const dynamicFigureCommands = new Set<string>();
  const dynamicHeadingCommands = new Map<string, {level: 'part' | 'section' | 'subsection'; prefix?: string}>();
  const inlineTextMacros = new Map<string, string>();
  const inlineWrapperMacros = new Map<string, DynamicInlineWrapperSpec>();
  const invisibleMacros = new Set<string>();

  if (hasExTest) {
    choiceCommands.add('choice');
    choiceCommands.add('choiceTF');
  }

  const macroDefs: ParsedMacroDef[] = [];

  // 1. \newcommand / \renewcommand / \providecommand
  const cmdDefPattern = /\\(?:newcommand|renewcommand|providecommand)\*?\s*\{?\\([a-zA-Z]+)\}?\s*(?:\[(\d+)\]\s*)?(?:\[([^\]]*)\]\s*)?\{/g;
  let match: RegExpExecArray | null;
  while ((match = cmdDefPattern.exec(uncommentedPreamble))) {
    const name = match[1]!;
    const arity = Number(match[2] ?? '0');
    const hasOptionalArg = match[3] !== undefined;
    const optionalArgDefault = match[3]?.trim();
    const mandatoryArity = Math.max(0, arity - (hasOptionalArg ? 1 : 0));
    const bodyStart = cmdDefPattern.lastIndex - 1;
    const bodyEnd = groupEnd(uncommentedPreamble, bodyStart);
    if (bodyEnd === null) continue;
    const defBody = uncommentedPreamble.slice(bodyStart + 1, bodyEnd - 1).trim();
    macroDefs.push({
      name, arity, mandatoryArity, hasOptionalArg,
      ...(optionalArgDefault !== undefined ? {optionalArgDefault} : {}),
      body: defBody
    });
    cmdDefPattern.lastIndex = bodyEnd;
  }

  // 2. \NewDocumentCommand / \RenewDocumentCommand / \ProvideDocumentCommand / \DeclareDocumentCommand
  const xparseCmdPattern = /\\(?:NewDocumentCommand|RenewDocumentCommand|ProvideDocumentCommand|DeclareDocumentCommand)\s*\{?\\([a-zA-Z]+)\}?\s*\{/g;
  while ((match = xparseCmdPattern.exec(uncommentedPreamble))) {
    const name = match[1]!;
    const specStart = xparseCmdPattern.lastIndex - 1;
    const specEnd = groupEnd(uncommentedPreamble, specStart);
    if (specEnd === null) continue;
    const argSpec = uncommentedPreamble.slice(specStart + 1, specEnd - 1);
    const bodyStart = skipHorizontalSpace(uncommentedPreamble, specEnd);
    const bodyEnd = bodyStart < uncommentedPreamble.length && uncommentedPreamble[bodyStart] === '{'
      ? groupEnd(uncommentedPreamble, bodyStart)
      : null;
    if (bodyEnd === null) continue;
    const defBody = uncommentedPreamble.slice(bodyStart + 1, bodyEnd - 1).trim();
    const parsedSpec = parseXparseArgSpec(argSpec);
    macroDefs.push({name, ...parsedSpec, body: defBody});
    xparseCmdPattern.lastIndex = bodyEnd;
  }

  // 3. \def / \gdef / \edef / \xdef
  const defPattern = /\\(?:gdef|edef|xdef|def)\s*\\([a-zA-Z]+)([^{]*)\{/g;
  while ((match = defPattern.exec(uncommentedPreamble))) {
    const name = match[1]!;
    const paramSpec = match[2] ?? '';
    const bodyStart = defPattern.lastIndex - 1;
    const bodyEnd = groupEnd(uncommentedPreamble, bodyStart);
    if (bodyEnd === null) continue;
    const defBody = uncommentedPreamble.slice(bodyStart + 1, bodyEnd - 1).trim();
    const params = paramSpec.match(/#\d/g) ?? [];
    const arity = params.length;
    macroDefs.push({name, arity, mandatoryArity: arity, hasOptionalArg: false, body: defBody});
    defPattern.lastIndex = bodyEnd;
  }

  // Classify every macro definition
  for (const def of macroDefs) {
    const {name, arity, mandatoryArity, hasOptionalArg, body: defBody} = def;

    // Known or custom choice commands
    if (examChoiceCommands.has(name)) {
      choiceCommands.add(name);
      continue;
    }
    const inferredChoice = inferChoiceSpecFromDef(def);
    if (inferredChoice) {
      dynamicChoiceCommands.set(name, inferredChoice);
      choiceCommands.add(name);
      continue;
    }

    // Known question commands — still inspect their arg shape (e.g. \newcommand{\cau}[1]{\textbf{Câu #1. }})!
    const knownQ = examQuestionCommands.get(name);
    if (knownQ) {
      const shape = inferQuestionArgShape(defBody, mandatoryArity, hasOptionalArg);
      const labelInfo = classifyQuestionLabel(defBody);
      dynamicQuestionCommands.set(name, {
        name,
        syntax: 'command',
        kind: labelInfo?.kind ?? knownQ.kind,
        labelPrefix: labelInfo?.labelPrefix ?? knownQ.labelPrefix,
        counter: extractCounterName(defBody, knownQ.counter),
        ...shape
      });
      continue;
    }

    // Known or custom figure commands
    const imgMatch = /\\includegraphics\*?(?:\[[^\]]*\])?\{([^}]*)#[12]/.exec(defBody);
    const inpMatch = /\\input\{([^}]*)#[12]/.exec(defBody);
    const isTikzMacro = mandatoryArity >= 1 && mandatoryArity <= 2 && /\\begin\{tikzpicture\}/.test(defBody);
    if (examFigureCommands.has(name) || ((imgMatch || inpMatch || isTikzMacro) && mandatoryArity >= 1 && mandatoryArity <= 2 && !nonChoiceMacroNames.has(name))) {
      if (!examFigureCommands.has(name)) dynamicFigureCommands.add(name);
      if (imgMatch) figureMacroHints.set(name, {prefix: imgMatch[1]!.trim(), kind: 'image'});
      else if (inpMatch) figureMacroHints.set(name, {prefix: inpMatch[1]!.trim(), kind: 'input'});
      continue;
    }

    // Known or custom short-answer commands
    if (examShortAnswerCommands.has(name)) continue;
    if (mandatoryArity === 1 && !nonChoiceMacroNames.has(name) && /(?:Đáp\s*(?:số|án)|Trả\s*lời|Kết\s*quả|Short\s*answer|\\shortans\b)/i.test(defBody) && !/(?:Lời\s*giải|Hướng\s*dẫn)/i.test(defBody)) {
      dynamicShortAnswerCommands.add(name);
      continue;
    }

    // Known or custom solution commands
    if (examSolutionCommands.has(name)) continue;
    if (mandatoryArity === 1 && !nonChoiceMacroNames.has(name) && /(?:Lời\s*giải|Hướng\s*dẫn|Bài\s*giải|\bSolution\b|\\loigiai\b)/i.test(defBody)) {
      dynamicSolutionCommands.add(name);
      continue;
    }

    // Known or custom exam heading commands (only skip 1+ arg heading macros; 0-arg \newcommand{\made}{0101} is an inline text macro!)
    if (examHeadingCommands.has(name) && mandatoryArity >= 1) continue;
    if (mandatoryArity === 1 && !nonChoiceMacroNames.has(name) && /(?:^|[^\p{L}])(?:PHẦN|ĐỀ\s*THI|MÃ\s*ĐỀ|DẠNG)(?:[^\p{L}]|$)/iu.test(defBody) && defBody.includes('#1')) {
      const level = /MÃ\s*ĐỀ|ĐỀ\s*THI/i.test(defBody) ? 'part' : /DẠNG/i.test(defBody) ? 'subsection' : 'section';
      dynamicHeadingCommands.set(name, {level});
      continue;
    }

    // Custom question commands (e.g. \cautn, \cauhoi, \cautracnghiem, \prob)
    if (mandatoryArity <= 2 && !nonChoiceMacroNames.has(name) && !correctMarkerCommands.has(name)) {
      const qLabel = classifyQuestionLabel(defBody);
      if (qLabel) {
        const shape = inferQuestionArgShape(defBody, mandatoryArity, hasOptionalArg);
        const hasCounterOrNum = Boolean(shape.takesNumberArg) || /\\(?:refstepcounter|stepcounter|the[a-zA-Z]+)\b/.test(defBody);
        if (hasCounterOrNum) {
          dynamicQuestionCommands.set(name, {
            name,
            syntax: 'command',
            kind: qLabel.kind,
            labelPrefix: qLabel.labelPrefix,
            counter: extractCounterName(defBody, name),
            ...shape
          });
          continue;
        }
      }
    }

    // Simple 0-arg invisible or text macros, and 1-arg styling wrappers
    if (!correctMarkerCommands.has(name) && !nonChoiceMacroNames.has(name)) {
      if (arity === 0 && isPureLayoutBody(defBody)) {
        invisibleMacros.add(name);
        continue;
      }
      if (arity === 0) {
        const simpleText = extractSimpleInlineText(defBody);
        if (simpleText) {
          inlineTextMacros.set(name, simpleText);
          continue;
        }
      }
      if (arity === 1 && !hasOptionalArg) {
        const wrapper = extractSimpleInlineWrapper(defBody);
        if (wrapper) {
          inlineWrapperMacros.set(name, wrapper);
          continue;
        }
      }
    }

    // Extract simple safe math macros for KaTeX preview
    if (
      arity <= 2 &&
      defBody.length > 0 &&
      defBody.length <= 200 &&
      !correctMarkerCommands.has(name) &&
      !unsafeMathMacroBodyPattern.test(defBody)
    ) {
      if (!/\\(?:section|chapter|part|textbf|begin\{center\}|begin\{minipage\}|vspace|hspace|newpage|clearpage|setcounter|refstepcounter|stepcounter|par\b|noindent)/.test(defBody)) {
        mathMacros[`\\${name}`] = defBody;
      }
    }
  }

  // 4. \newenvironment / \renewenvironment
  const envDefPattern = /\\(?:newenvironment|renewenvironment)\*?\s*\{([a-zA-Z0-9*]+)\}\s*(?:\[(\d+)\]\s*)?(?:\[([^\]]*)\]\s*)?\{/g;
  while ((match = envDefPattern.exec(uncommentedPreamble))) {
    const envName = match[1]!;
    const arity = Number(match[2] ?? '0');
    const hasOptionalArg = match[3] !== undefined;
    const mandatoryArity = Math.max(0, arity - (hasOptionalArg ? 1 : 0));
    const beginStart = envDefPattern.lastIndex - 1;
    const beginEnd = groupEnd(uncommentedPreamble, beginStart);
    if (beginEnd === null) continue;
    const beginBody = uncommentedPreamble.slice(beginStart + 1, beginEnd - 1).trim();
    const endStart = skipHorizontalSpace(uncommentedPreamble, beginEnd);
    const endEnd = endStart < uncommentedPreamble.length && uncommentedPreamble[endStart] === '{'
      ? groupEnd(uncommentedPreamble, endStart)
      : null;

    const knownEnv = examQuestionEnvironments.get(envName);
    if (knownEnv) {
      const shape = inferQuestionArgShape(beginBody, mandatoryArity, hasOptionalArg);
      const labelInfo = classifyQuestionLabel(beginBody);
      dynamicQuestionEnvironments.set(envName, {
        name: envName,
        syntax: 'environment',
        kind: labelInfo?.kind ?? knownEnv.kind,
        labelPrefix: labelInfo?.labelPrefix ?? knownEnv.labelPrefix,
        counter: extractCounterName(beginBody, knownEnv.counter),
        ...(shape.takesNumberArg ? {takesNumberArg: true} : {})
      });
    } else if (/(?:Lời\s*giải|Hướng\s*dẫn|Bài\s*giải|\bSolution\b)/i.test(beginBody)) {
      dynamicSolutionEnvironments.add(envName);
    } else {
      const qLabel = classifyQuestionLabel(beginBody);
      if (qLabel) {
        const shape = inferQuestionArgShape(beginBody, mandatoryArity, hasOptionalArg);
        dynamicQuestionEnvironments.set(envName, {
          name: envName,
          syntax: 'environment',
          kind: qLabel.kind,
          labelPrefix: qLabel.labelPrefix,
          counter: extractCounterName(beginBody, envName),
          ...(shape.takesNumberArg ? {takesNumberArg: true} : {})
        });
      }
    }
    envDefPattern.lastIndex = endEnd ?? beginEnd;
  }

  // 5. \NewDocumentEnvironment / \RenewDocumentEnvironment
  const xparseEnvPattern = /\\(?:NewDocumentEnvironment|RenewDocumentEnvironment)\s*\{([a-zA-Z0-9*]+)\}\s*\{/g;
  while ((match = xparseEnvPattern.exec(uncommentedPreamble))) {
    const envName = match[1]!;
    const specStart = xparseEnvPattern.lastIndex - 1;
    const specEnd = groupEnd(uncommentedPreamble, specStart);
    if (specEnd === null) continue;
    const parsedSpec = parseXparseArgSpec(uncommentedPreamble.slice(specStart + 1, specEnd - 1));
    const beginStart = skipHorizontalSpace(uncommentedPreamble, specEnd);
    const beginEnd = beginStart < uncommentedPreamble.length && uncommentedPreamble[beginStart] === '{'
      ? groupEnd(uncommentedPreamble, beginStart)
      : null;
    if (beginEnd === null) continue;
    const beginBody = uncommentedPreamble.slice(beginStart + 1, beginEnd - 1).trim();
    const knownEnv = examQuestionEnvironments.get(envName);
    if (knownEnv) {
      const shape = inferQuestionArgShape(beginBody, parsedSpec.mandatoryArity, parsedSpec.hasOptionalArg);
      dynamicQuestionEnvironments.set(envName, {
        name: envName,
        syntax: 'environment',
        kind: knownEnv.kind,
        labelPrefix: knownEnv.labelPrefix,
        counter: extractCounterName(beginBody, knownEnv.counter),
        ...(shape.takesNumberArg ? {takesNumberArg: true} : {})
      });
    } else if (/(?:Lời\s*giải|Hướng\s*dẫn|Bài\s*giải|\bSolution\b)/i.test(beginBody)) {
      dynamicSolutionEnvironments.add(envName);
    } else {
      const qLabel = classifyQuestionLabel(beginBody);
      if (qLabel) {
        const shape = inferQuestionArgShape(beginBody, parsedSpec.mandatoryArity, parsedSpec.hasOptionalArg);
        dynamicQuestionEnvironments.set(envName, {
          name: envName,
          syntax: 'environment',
          kind: qLabel.kind,
          labelPrefix: qLabel.labelPrefix,
          counter: extractCounterName(beginBody, envName),
          ...(shape.takesNumberArg ? {takesNumberArg: true} : {})
        });
      }
    }
    xparseEnvPattern.lastIndex = beginEnd;
  }

  // 6. \newtheorem{envName}[shared]{Title}
  const thmPattern = /\\newtheorem\*?\s*\{([a-zA-Z0-9*]+)\}\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g;
  while ((match = thmPattern.exec(uncommentedPreamble))) {
    const envName = match[1]!;
    const title = match[2]!.trim();
    if (!dynamicQuestionEnvironments.has(envName)) {
      const qLabel = classifyQuestionLabel(title);
      if (qLabel) {
        dynamicQuestionEnvironments.set(envName, {
          name: envName,
          syntax: 'environment',
          kind: qLabel.kind,
          labelPrefix: qLabel.labelPrefix,
          counter: envName.toLowerCase()
        });
      }
    }
  }

  // 7. \newtcolorbox / \DeclareTColorBox
  const tcbPattern = /\\(?:newtcolorbox|DeclareTColorBox)\s*(?:\[[^\]]*\]\s*)?\{([a-zA-Z0-9*]+)\}\s*(?:\[(\d+)\]\s*)?(?:\[([^\]]*)\]\s*)?\{/g;
  while ((match = tcbPattern.exec(uncommentedPreamble))) {
    const envName = match[1]!;
    const arity = Number(match[2] ?? '0');
    const hasOptionalArg = match[3] !== undefined;
    const mandatoryArity = Math.max(0, arity - (hasOptionalArg ? 1 : 0));
    const optsStart = tcbPattern.lastIndex - 1;
    const optsEnd = groupEnd(uncommentedPreamble, optsStart);
    if (optsEnd === null) continue;
    const optsBody = uncommentedPreamble.slice(optsStart + 1, optsEnd - 1);
    if (!dynamicQuestionEnvironments.has(envName)) {
      const qLabel = classifyQuestionLabel(optsBody);
      if (qLabel) {
        const shape = inferQuestionArgShape(optsBody, mandatoryArity, hasOptionalArg);
        dynamicQuestionEnvironments.set(envName, {
          name: envName,
          syntax: 'environment',
          kind: qLabel.kind,
          labelPrefix: qLabel.labelPrefix,
          counter: extractCounterName(optsBody, envName),
          ...(shape.takesNumberArg ? {takesNumberArg: true} : {})
        });
      } else if (/(?:Lời\s*giải|Hướng\s*dẫn|Bài\s*giải|\bSolution\b)/i.test(optsBody)) {
        dynamicSolutionEnvironments.add(envName);
      }
    }
    tcbPattern.lastIndex = optsEnd;
  }

  // 8. \DeclareMathOperator{\foo}{bar}
  const opPattern = /\\DeclareMathOperator\*?\s*\{\\([a-zA-Z]+)\}\s*\{([^{}]{1,60})\}/g;
  while ((match = opPattern.exec(uncommentedPreamble))) {
    const name = match[1]!;
    const text = match[2]!.trim();
    if (!unsafeMathMacroBodyPattern.test(text)) {
      mathMacros[`\\${name}`] = `\\operatorname{${text}}`;
    }
  }

  // Detect known choice commands actually used in body (for standalone included chapters)
  for (const name of examChoiceCommands.keys()) {
    const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`\\\\${escapedName}(?![a-zA-Z])`).test(uncommentedBody)) {
      choiceCommands.add(name);
    }
  }

  const supportsTrueMarker = hasExTest
    || /\\(?:newcommand|renewcommand|providecommand|def|let)\s*\{?\\(?:True|true|dun|dung)\b/.test(uncommentedPreamble)
    || /\\(?:True|true)\b/.test(uncommentedBody);

  return {
    hasExTest,
    hasExamClass,
    supportsTrueMarker,
    choiceCommands,
    figureMacroHints,
    mathMacros,
    dynamicQuestionCommands,
    dynamicQuestionEnvironments,
    dynamicChoiceCommands,
    dynamicShortAnswerCommands,
    dynamicSolutionCommands,
    dynamicSolutionEnvironments,
    dynamicFigureCommands,
    dynamicHeadingCommands,
    inlineTextMacros,
    inlineWrapperMacros,
    invisibleMacros
  };
}

const examCounterNames = new Set(['cau', 'Cau', 'ex', 'Ex', 'bt', 'Bt', 'vd', 'Vd', 'bai', 'Bai', 'question']);
const counterSetPattern = /\s*\{\s*([a-zA-Z]+)\s*\}\s*\{\s*([+-]?\d+)\s*\}/y;
const examResetTextPattern = /^(?:ĐỀ\s+(?:SỐ\s+)?\d+|PHẦN\s+[IVX\d]+|BÀI\s+KIỂM\s+TRA)\b/i;

/**
 * Compute auto-numbered display labels (`Câu 1`, `Câu 2`, `Bài 1`, ...) for all exam question blocks.
 * Respects explicit question numbers (`\cau{5}`), `\setcounter` / `\addtocounter`, and resets at new exams/parts.
 */
export function visualExamNumbers(
  source: string,
  blocks: ReadonlyArray<{kind: string; from: number; to: number; contentFrom: number; contentTo: number; label?: string; exam?: VisualExamQuestion}>
): Map<number, string> {
  const numbers = new Map<number, string>();
  const counters = new Map<string, number>();

  const resetAll = () => counters.clear();

  for (const block of blocks) {
    if (block.exam) {
      const q = block.exam;
      if (q.explicitNumber) {
        const display = q.labelPrefix && !q.explicitNumber.toLowerCase().startsWith(q.labelPrefix.toLowerCase())
          ? `${q.labelPrefix} ${q.explicitNumber}`
          : q.explicitNumber;
        numbers.set(block.from, display);
        const parsedInt = Number.parseInt(q.explicitNumber, 10);
        if (Number.isSafeInteger(parsedInt) && parsedInt > 0) counters.set(q.counter, parsedInt);
        continue;
      }
      if (!q.labelPrefix || q.marker.endsWith('*')) continue;
      const next = (counters.get(q.counter) ?? 0) + 1;
      counters.set(q.counter, next);
      numbers.set(block.from, `${q.labelPrefix} ${next}`);
      continue;
    }

    const raw = source.slice(block.from, block.to);
    if (block.kind === 'protected') {
      const setRegex = /\\(setcounter|addtocounter)/g;
      let m: RegExpExecArray | null;
      while ((m = setRegex.exec(raw))) {
        counterSetPattern.lastIndex = setRegex.lastIndex;
        const argMatch = counterSetPattern.exec(raw);
        if (!argMatch) continue;
        const rawName = argMatch[1]!;
        const value = Number(argMatch[2]!);
        if (!examCounterNames.has(rawName) || !Number.isSafeInteger(value)) continue;
        const key = rawName.toLowerCase();
        counters.set(key, m[1] === 'addtocounter' ? (counters.get(key) ?? 0) + value : value);
      }
      if (/^\\(?:De|de|Made|made|Phan|phan|PhanI|PhanII|PhanIII|PhanIV|partex)\b/.test(raw.trimStart())) {
        resetAll();
      }
      continue;
    }

    if (block.kind === 'heading' || block.kind === 'paragraph') {
      const plain = source.slice(block.contentFrom, block.contentTo)
        .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, ' ')
        .replace(/[{}]/g, '')
        .trim();
      if (examResetTextPattern.test(plain)) {
        resetAll();
      }
    }
  }

  return numbers;
}

/** Losslessly toggle the correct-answer marker (`\True` or `\CorrectChoice`) on a choice item. */
export function toggleExamChoiceCorrect(source: string, question: VisualExamQuestion, choiceIndex: number): string | null {
  const group = question.choices;
  if (!group || choiceIndex < 0 || choiceIndex >= group.items.length) return null;
  const target = group.items[choiceIndex]!;

  // Standard `exam` class (\choice <-> \CorrectChoice)
  if (group.isEnvironment && group.command !== 'tasks' && group.command !== 'enumerate' && !tableEnvironments.has(group.command)) {
    if (target.correctFrom === undefined || target.correctTo === undefined) return null;
    const edits: Array<{from: number; to: number; replacement: string}> = [];
    if (target.isCorrect) {
      edits.push({from: target.correctFrom, to: target.correctTo, replacement: '\\choice'});
    } else {
      for (const item of group.items) {
        if (item.isCorrect && item.correctFrom !== undefined && item.correctTo !== undefined) {
          edits.push({from: item.correctFrom, to: item.correctTo, replacement: '\\choice'});
        }
      }
      edits.push({from: target.correctFrom, to: target.correctTo, replacement: '\\CorrectChoice'});
    }
    edits.sort((a, b) => b.from - a.from);
    let next = source;
    for (const edit of edits) next = next.slice(0, edit.from) + edit.replacement + next.slice(edit.to);
    return next;
  }

  if (group.isEnvironment) return null;

  const edits: Array<{from: number; to: number; replacement: string}> = [];

  if (target.isCorrect) {
    if (target.correctFrom === undefined || target.correctTo === undefined) return null;
    edits.push({from: target.correctFrom, to: target.correctTo, replacement: ''});
  } else {
    if (group.style === 'abcd') {
      for (const item of group.items) {
        if (item.isCorrect && item.correctFrom !== undefined && item.correctTo !== undefined) {
          edits.push({from: item.correctFrom, to: item.correctTo, replacement: ''});
        }
      }
    }
    const existingToken = group.items.find(item => item.correctToken)?.correctToken ?? '\\True';
    const insertAt = target.contentFrom;
    const needsSpace = insertAt >= target.argTo - 1 || !/^\s/.test(source.slice(insertAt));
    edits.push({from: insertAt, to: insertAt, replacement: `${existingToken}${needsSpace ? ' ' : ''}`});
  }

  edits.sort((a, b) => b.from - a.from);
  let next = source;
  for (const edit of edits) next = next.slice(0, edit.from) + edit.replacement + next.slice(edit.to);
  return next;
}

export interface ExamLayoutOption {
  columns: ExamChoiceColumns;
  label: string;
  replacement: string;
}

/** Return safe layout switching options for a choice group (only macros known to exist). */
export function availableChoiceLayouts(group: ExamChoiceGroup, preamble: ExamPreambleInfo): ExamLayoutOption[] {
  if (group.isEnvironment) return [];
  if (group.layoutFamily === 'ex-test') {
    return [
      {columns: 4, label: '4 cột', replacement: '\\choice'},
      {columns: 2, label: '2 cột', replacement: '\\choice[2]'},
      {columns: 1, label: '1 cột', replacement: '\\choice[1]'}
    ];
  }
  if (group.layoutFamily === 'ex-test-tf') {
    return [
      {columns: 2, label: '2 cột', replacement: '\\choiceTF[2]'},
      {columns: 1, label: '1 cột', replacement: '\\choiceTF'}
    ];
  }
  if (group.layoutFamily === 'vn-grid') {
    const isLower = group.command[0] === group.command[0]!.toLowerCase();
    const candidates: Array<{columns: ExamChoiceColumns; label: string; names: string[]}> = [
      {columns: 4, label: '4 cột', names: isLower ? ['bon', 'Bon', 'boncot', 'bonc'] : ['Bon', 'bon', 'boncot', 'bonc']},
      {columns: 2, label: '2 cột', names: isLower ? ['hai', 'Hai', 'haicot', 'haic'] : ['Hai', 'hai', 'haicot', 'haic']},
      {columns: 1, label: '1 cột', names: isLower ? ['doc', 'mot', 'Doc', 'Mot', 'motcot', 'motc'] : ['Doc', 'Mot', 'doc', 'mot', 'motcot', 'motc']}
    ];
    const options: ExamLayoutOption[] = [];
    for (const candidate of candidates) {
      const found = candidate.names.find(name => name === group.command || preamble.choiceCommands.has(name));
      if (found) options.push({columns: candidate.columns, label: candidate.label, replacement: `\\${found}`});
    }
    return options.length > 1 ? options : [];
  }
  if (group.layoutFamily === 'custom') {
    const dyn = preamble.dynamicChoiceCommands.get(group.command);
    if (dyn?.hasOptionalArg && (dyn.optionalArgDefault === '1' || dyn.optionalArgDefault === '2' || dyn.optionalArgDefault === '4')) {
      return [
        {columns: 4, label: '4 cột', replacement: `\\${group.command}[4]`},
        {columns: 2, label: '2 cột', replacement: `\\${group.command}[2]`},
        {columns: 1, label: '1 cột', replacement: `\\${group.command}[1]`}
      ];
    }
  }
  return [];
}

/** Losslessly switch the column layout command (`\Bon` <-> `\Hai` <-> `\Doc`, `\choice` <-> `\choice[2]` <-> `\choice[1]`). */
export function switchExamChoiceLayout(
  source: string,
  question: VisualExamQuestion,
  columns: ExamChoiceColumns,
  preamble: ExamPreambleInfo
): string | null {
  const group = question.choices;
  if (!group || group.columns === columns) return null;
  const option = availableChoiceLayouts(group, preamble).find(candidate => candidate.columns === columns);
  if (!option) return null;
  if (source.slice(group.commandFrom, group.commandTo) === option.replacement) return null;
  return source.slice(0, group.commandFrom) + option.replacement + source.slice(group.commandTo);
}

/** Build a new blank question matching the document's existing exam syntax. */
export function buildNewExamQuestionTemplate(
  existingQuestions: ReadonlyArray<VisualExamQuestion>,
  preamble: ExamPreambleInfo,
  newline = '\n'
): string {
  const last = existingQuestions.at(-1);
  const nextExplicitNum = (() => {
    if (!last?.explicitNumber) return existingQuestions.length + 1;
    const parsed = Number.parseInt(last.explicitNumber, 10);
    return Number.isSafeInteger(parsed) ? parsed + 1 : existingQuestions.length + 1;
  })();

  if (last?.syntax === 'environment') {
    const env = last.marker || 'ex';
    const open = last.takesNumberArg ? `\\begin{${env}}{${nextExplicitNum}}` : `\\begin{${env}}`;
    if (last.choices && !last.choices.isEnvironment) {
      return `${open}${newline}Nội dung câu hỏi...${newline}\\${last.choices.command}${newline}{Phương án A}${newline}{Phương án B}${newline}{Phương án C}${newline}{Phương án D}${newline}\\end{${env}}`;
    }
    if (last.choices?.style === 'tf') {
      return `${open}${newline}Nội dung câu hỏi...${newline}\\choiceTF${newline}{Mệnh đề a}${newline}{Mệnh đề b}${newline}{Mệnh đề c}${newline}{Mệnh đề d}${newline}\\end{${env}}`;
    }
    if (last.shortAnswer) {
      return `${open}${newline}Nội dung câu hỏi...${newline}\\${last.shortAnswer.command}{}${newline}\\end{${env}}`;
    }
    if (last.choices) {
      return `${open}${newline}Nội dung câu hỏi...${newline}\\choice${newline}{Phương án A}${newline}{Phương án B}${newline}{Phương án C}${newline}{Phương án D}${newline}\\end{${env}}`;
    }
    return `${open}${newline}Nội dung bài tập...${newline}\\end{${env}}`;
  }
  if (last?.syntax === 'command') {
    const choiceCmd = last.choices && !last.choices.isEnvironment
      ? `\\${last.choices.command}`
      : preamble.choiceCommands.has('Bon') ? '\\Bon'
      : [...preamble.dynamicChoiceCommands.keys()][0] ? `\\${[...preamble.dynamicChoiceCommands.keys()][0]}`
      : preamble.hasExTest ? '\\choice'
      : null;
    if (!last.marker) {
      const prefix = `\\noindent\\textbf{${last.labelPrefix || 'Câu'} ${nextExplicitNum}.} `;
      return choiceCmd
        ? `${prefix}Nội dung câu hỏi...${newline}${choiceCmd}{A}{B}{C}{D}`
        : `${prefix}Nội dung câu hỏi...`;
    }
    if (last.marker === 'question') {
      return `\\question Question text...`;
    }
    const header = last.takesNumberArg ? `\\${last.marker}{${nextExplicitNum}}` : `\\${last.marker}`;
    if (choiceCmd) {
      return `${header} Nội dung câu hỏi...${newline}${choiceCmd}{A}{B}{C}{D}`;
    }
    return `${header} Nội dung câu hỏi...`;
  }
  if (preamble.hasExTest) {
    return `\\begin{ex}${newline}Nội dung câu hỏi...${newline}\\choice${newline}{Phương án A}${newline}{Phương án B}${newline}{Phương án C}${newline}{Phương án D}${newline}\\end{ex}`;
  }
  return `\\Cau Nội dung câu hỏi...${newline}\\Bon{A}{B}{C}{D}`;
}
