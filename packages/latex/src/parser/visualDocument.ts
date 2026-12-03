/** A conservative, range-based projection. Unchanged LaTeX is never regenerated. */
import {
  argumentsEnd,
  blankLinePattern,
  commandAt,
  declarationCommandEnd,
  environmentEnd,
  escaped,
  groupEnd,
  hruleCommandEnd,
  inlineCommandEnd,
  inlineDeclarationCommands,
  inlineSpacingEnd,
  isNewLineStart,
  layoutDeclarationCommands,
  mathEnd,
  skipArgGap,
  skipHorizontalSpace,
  texRegisterAssignmentEnd,
  texRegisterCommands
} from './texScan';
import {
  examChoiceEnvironments,
  examCommandEnd,
  examFigureCommands,
  examSolutionEnvironments,
  examZeroArgPartCommands,
  getChoiceCommandSpec,
  getExamHeadingSpec,
  getQuestionCommandSpec,
  getQuestionEnvironmentSpec,
  isExamFigureCommand,
  isExamShortAnswerCommand,
  isExamSolutionCommand,
  isExamSolutionEnvironment,
  matchPlainExamQuestionStart,
  parseExamPreamble,
  parseExamQuestionBlock,
  probeHeuristicChoiceEnd,
  type ExamPreambleInfo,
  type VisualExamQuestion
} from './visualExam';

export type VisualBlockKind = 'paragraph' | 'heading' | 'item' | 'protected';
export interface VisualBlock {
  kind: VisualBlockKind;
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  command?: string;
  list?: 'itemize' | 'enumerate' | 'questions';
  listFrom?: number;
  listTo?: number;
  label?: string;
  caption?: string;
  includedPath?: string;
  container?: string;
  exam?: VisualExamQuestion;
}
export interface VisualDocument {
  blocks: VisualBlock[];
  bodyFrom: number;
  bodyTo: number;
  complete: boolean;
}
export interface InlineNode {
  kind: 'text' | 'bold' | 'italic' | 'underline' | 'opaque';
  source: string;
  text?: string;
  command?: string;
  prefix?: string;
  suffix?: string;
  color?: string;
  background?: string;
  style?: 'bold' | 'italic' | 'mono' | 'smallcaps' | 'strikethrough' | 'superscript' | 'subscript';
  box?: 'frame' | 'center' | 'left' | 'right';
  visual?: 'dotfill' | 'rule' | 'macro-text';
  width?: string;
  children?: InlineNode[];
  graphic?: VisualGraphic;
  spacing?: true;
  setting?: true;
}
export interface ParseInlineOptions {
  preamble?: ExamPreambleInfo;
}
export interface VisualGraphic { path: string; width?: string; }
export type VisualMedia = {kind: 'image'; graphic: VisualGraphic} | {kind: 'tikz'; source: string};

const sectionCounters = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const headingCommands = new Set(['part', 'chapter', ...sectionCounters]);
const numberingCommands = new Set(['documentclass', 'setcounter', 'addtocounter', 'appendix', 'frontmatter', 'mainmatter', 'backmatter']);
const marks: Record<string, 'bold' | 'italic' | 'underline'> = {
  textbf: 'bold', textit: 'italic', emph: 'italic', underline: 'underline', uline: 'underline'
};
const fontCommands = new Map<string, InlineNode['style'] | undefined>([
  ['textnormal', undefined], ['textrm', undefined], ['textsf', undefined], ['texttt', 'mono'],
  ['textmd', undefined], ['textup', undefined], ['textsl', 'italic'], ['textsc', 'smallcaps'],
  ['text', undefined],
  ['tiny', undefined], ['scriptsize', undefined], ['footnotesize', undefined], ['small', undefined],
  ['normalsize', undefined], ['large', undefined], ['Large', undefined], ['LARGE', undefined],
  ['huge', undefined], ['Huge', undefined],
  ['MakeUppercase', undefined], ['MakeLowercase', undefined],
  ['textsuperscript', 'superscript'], ['textsubscript', 'subscript'],
  ['sout', 'strikethrough'], ['st', 'strikethrough'],
  ['hl', undefined], ['uwave', undefined], ['dashuline', undefined], ['dotuline', undefined],
  ['enquote', undefined], ['enquote*', undefined], ['uplevel', undefined]
]);
const singleArgBoxWrappers = new Map<string, {maxOpt: number; box?: InlineNode['box']}>([
  ['fbox', {maxOpt: 0, box: 'frame'}],
  ['framebox', {maxOpt: 2, box: 'frame'}],
  ['mbox', {maxOpt: 0}],
  ['hbox', {maxOpt: 0}],
  ['vbox', {maxOpt: 0}],
  ['makebox', {maxOpt: 2}],
  ['centerline', {maxOpt: 0, box: 'center'}],
  ['leftline', {maxOpt: 0, box: 'left'}],
  ['rightline', {maxOpt: 0, box: 'right'}],
  ['smash', {maxOpt: 1}]
]);
const twoArgWrappers = new Map<string, {preOpt: number; midOpt: number; bgArg?: true}>([
  ['colorbox', {preOpt: 1, midOpt: 0, bgArg: true}],
  ['parbox', {preOpt: 3, midOpt: 0}],
  ['raisebox', {preOpt: 0, midOpt: 2}],
  ['scalebox', {preOpt: 0, midOpt: 1}],
  ['rotatebox', {preOpt: 1, midOpt: 0}],
  ['href', {preOpt: 0, midOpt: 0}],
  ['hyperlink', {preOpt: 0, midOpt: 0}],
  ['hypertarget', {preOpt: 0, midOpt: 0}]
]);
const threeArgWrappers = new Map<string, {preOpt: number; frame?: true; bgArg?: true}>([
  ['fcolorbox', {preOpt: 1, frame: true, bgArg: true}],
  ['resizebox', {preOpt: 0}],
  ['resizebox*', {preOpt: 0}]
]);
const typographySymbols: Record<string, string> = {
  dots: '…',
  ldots: '…',
  textendash: '–',
  textemdash: '—',
  textquoteleft: '‘',
  textquoteright: '’',
  textquotedblleft: '“',
  textquotedblright: '”',
  textbullet: '•',
  textperiodcentered: '·',
  textdegree: '°',
  textregistered: '®',
  texttrademark: '™',
  copyright: '©',
  textbar: '|',
  textless: '<',
  textgreater: '>',
  S: '§',
  P: '¶',
  dag: '†',
  ddag: '‡'
};
const styledGroupDeclarations = new Map<string, number>([
  ['bfseries', 0], ['bf', 0], ['mdseries', 0],
  ['itshape', 0], ['it', 0], ['em', 0], ['upshape', 0], ['slshape', 0], ['sl', 0],
  ['scshape', 0], ['sc', 0], ['sffamily', 0], ['sf', 0], ['rmfamily', 0], ['rm', 0], ['ttfamily', 0], ['tt', 0],
  ['centering', 0], ['raggedright', 0], ['raggedleft', 0],
  ['tiny', 0], ['scriptsize', 0], ['footnotesize', 0], ['small', 0], ['normalsize', 0],
  ['large', 0], ['Large', 0], ['LARGE', 0], ['huge', 0], ['Huge', 0],
  ['normalfont', 0], ['normalcolor', 0], ['selectfont', 0], ['fontsize', 2], ['color', 1]
]);
const safeLatexColors: Record<string, string> = {
  red: '#b91c1c',
  darkred: '#991b1b',
  crimson: '#b91c1c',
  blue: '#1d4ed8',
  darkblue: '#1e3a8a',
  navy: '#1e3a8a',
  midnightblue: '#1e3a8a',
  royalblue: '#1d4ed8',
  green: '#047857',
  darkgreen: '#065f46',
  teal: '#0f766e',
  cyan: '#0e7490',
  orange: '#c2410c',
  brown: '#78350f',
  purple: '#6d28d9',
  violet: '#6d28d9',
  magenta: '#a21caf',
  gray: '#525252',
  darkgray: '#404040',
  lightgray: '#f3f4f6',
  yellow: '#fef9c3',
  black: '#171717',
  white: '#ffffff'
};
const structuralCommands = new Map<string, readonly [number, string]>([
  ['input', [1, 'Included file']], ['include', [1, 'Included file']],
  ['label', [1, 'Label']], ['maketitle', [0, 'Document title']],
  ['tableofcontents', [0, 'Table of contents']], ['listoffigures', [0, 'List of figures']],
  ['listoftables', [0, 'List of tables']], ['bibliography', [1, 'Bibliography']],
  ['newpage', [0, 'Page break']], ['clearpage', [0, 'Page break']], ['cleardoublepage', [0, 'Page break']],
  ['addcontentsline', [3, 'Document settings']], ['addtocontents', [2, 'Document settings']],
  ['setcounter', [2, 'Document settings']], ['addtocounter', [2, 'Document settings']],
  ['pagenumbering', [1, 'Document settings']], ['phantomsection', [0, 'Document settings']],
  ['bibliographystyle', [1, 'Document settings']], ['nocite', [1, 'Document settings']],
  ['appendix', [0, 'Document settings']], ['frontmatter', [0, 'Document settings']],
  ['mainmatter', [0, 'Document settings']], ['backmatter', [0, 'Document settings']]
]);
const examInnerEnvironments = new Set([
  ...examChoiceEnvironments,
  ...examSolutionEnvironments,
  'tikzpicture', 'center', 'flushleft', 'flushright',
  'equation', 'equation*', 'align', 'align*', 'aligned', 'gather', 'gather*',
  'multline', 'multline*', 'flalign', 'flalign*', 'displaymath', 'cases', 'array',
  'tabular', 'tabular*', 'tabularx', 'table', 'table*', 'longtable',
  'figure', 'figure*', 'minipage', 'enumerate', 'itemize', 'multicols'
]);
const unwrappedContainerEnvironments = new Set([
  'abstract', 'quote', 'quotation', 'center', 'flushleft', 'flushright',
  'small', 'normalsize', 'large', 'Large', 'footnotesize', 'framed'
]);
const optionalArgContainerEnvironments = new Set(['tcolorbox', 'mdframed']);

const blockBreakCommandPattern = /\\(?:begin|end|part|chapter|section|subsection|subsubsection|paragraph|subparagraph|maketitle|tableofcontents)\b/y;
const documentClassArgPattern = /\s*(?:\[[^\]]*\]\s*)?\{\s*([\w-]+)\s*\}/y;
const counterArgPattern = /\s*\{\s*([a-z]+)\s*\}\s*\{\s*([+-]?\d+)\s*\}/y;
const unsafeMacroPattern = /(?:^|[^\\])(?:\\\\)*\\(?:def|gdef|edef|xdef|let|catcode|newcommand|renewcommand|newenvironment|renewenvironment|if[a-zA-Z]*|else|fi|verb\*?|end|documentclass|usepackage)\b/;
const unsafeMathMacroPattern = /(?:^|[^\\])(?:\\\\)*\\(?:def|gdef|edef|xdef|let|catcode|newcommand|renewcommand|providecommand|newenvironment|renewenvironment|verb\*?|documentclass|usepackage|end\{document\})\b/;
const lineMacroDefinitionCommands = new Set([
  'def', 'gdef', 'edef', 'xdef', 'let', 'newcommand', 'renewcommand', 'providecommand',
  'newenvironment', 'renewenvironment', 'NewDocumentCommand', 'RenewDocumentCommand', 'ProvideDocumentCommand',
  'NewDocumentEnvironment', 'RenewDocumentEnvironment'
]);

export function escapeLatex(text: string): string {
  return text.replace(/[\\{}$&#%_^~]/g, character => ({'\\': '\\textbackslash{}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}'}[character] ?? `\\${character}`));
}

function safeColorValue(raw: string): string | undefined {
  const base = raw.trim().toLowerCase().split('!')[0]?.trim();
  return base ? safeLatexColors[base] : undefined;
}

function safeRuleWidth(raw: string): string | undefined {
  const value = raw.trim();
  if (/^\d+(?:\.\d+)?(?:cm|mm|pt|in|em|ex|px)$/.test(value)) return value;
  const pct = /^(0?\.\d+|1(?:\.0+)?)\\(?:line|text|column)width$/.exec(value);
  if (pct) return `${Math.round(Number(pct[1]) * 100)}%`;
  if (/^\\(?:line|text|column)width$/.test(value)) return '100%';
  return undefined;
}

function hasUnsafeCodeOutsideMath(fragment: string, forbidBeginEnd = false): boolean {
  for (let pos = 0; pos < fragment.length;) {
    const ch = fragment[pos]!;
    if (ch === '%' && !escaped(fragment, pos)) {
      const nl = fragment.indexOf('\n', pos);
      pos = nl < 0 ? fragment.length : nl + 1;
      continue;
    }
    if (ch === '$' || fragment.startsWith('\\(', pos) || fragment.startsWith('\\[', pos)) {
      const end = mathEnd(fragment, pos);
      if (unsafeMathMacroPattern.test(fragment.slice(pos, end))) return true;
      pos = end;
      continue;
    }
    if (ch === '\\') {
      const cmd = commandAt(fragment, pos);
      if (cmd) {
        if (forbidBeginEnd && (cmd.name === 'begin' || cmd.name === 'end')) return true;
        if (unsafeMacroPattern.test(`\\${cmd.name}`)) return true;
        pos = cmd.end;
        continue;
      }
    }
    pos++;
  }
  return false;
}

function graphicAt(source: string, commandEnd: number, allowTwoArgWidth = false): VisualGraphic | undefined {
  let start = skipHorizontalSpace(source, commandEnd);
  const optionsEnd = groupEnd(source, start, '[', ']');
  let width = optionsEnd === null ? undefined : /(?:^|,)\s*width\s*=\s*([^,]+)/
    .exec(source.slice(start + 1, optionsEnd - 1))?.[1]?.trim();
  if (optionsEnd !== null) start = skipHorizontalSpace(source, optionsEnd);
  const end = groupEnd(source, start);
  if (end === null) return undefined;
  let path = source.slice(start + 1, end - 1).trim();
  if (allowTwoArgWidth) {
    const secondStart = skipHorizontalSpace(source, end);
    const secondEnd = secondStart < source.length && source[secondStart] === '{' ? groupEnd(source, secondStart) : null;
    if (secondEnd !== null) {
      const second = source.slice(secondStart + 1, secondEnd - 1).trim();
      const lengthLike = /^(?:0?\.\d+|\d+(?:\.\d+)?)\s*(?:cm|mm|pt|bp|in|em|\\linewidth|\\textwidth|\\columnwidth)?$/;
      if (lengthLike.test(path) && second && !lengthLike.test(second)) {
        width = width ?? path;
        path = second;
      }
    }
  }
  if (!path || /[\\{}%#$~:\r\n]/.test(path) || path.startsWith('/')) return undefined;
  return width ? {path, width} : {path};
}

/** Collect media inside a supported float or an opaque standalone block. */
export function parseVisualMedia(source: string): VisualMedia[] {
  const media: VisualMedia[] = [];
  const wrappers = new Set(['figure', 'figure*', 'center', 'minipage', 'subfigure']);
  function scan(from: number, to: number, depth: number) {
    if (depth > 16) return;
    for (let at = from; at < to;) {
      if (source[at] === '%') {const end = source.indexOf('\n', at); at = end < 0 ? to : end + 1; continue;}
      if (source[at] === '{') {at = groupEnd(source, at) ?? to; continue;}
      if (source[at] === '$' || source.startsWith('\\(', at) || source.startsWith('\\[', at)) {at = mathEnd(source, at); continue;}
      if (source.startsWith('\\begin{', at)) {
        const environment = environmentEnd(source, at);
        if (environment) {
          if (environment.closed && environment.end <= to) {
            if (environment.name === 'tikzpicture') media.push({kind: 'tikz', source: source.slice(at, environment.end)});
            else if (wrappers.has(environment.name)) scan(environment.innerFrom, environment.innerTo, depth + 1);
          }
          at = environment.end;
          continue;
        }
      }
      const command = source[at] === '\\' ? commandAt(source, at) : null;
      if (command) {
        if (command.name === 'includegraphics' || command.name === 'includegraphics*') {
          const graphic = graphicAt(source, command.end);
          if (graphic) media.push({kind: 'image', graphic});
        } else if (examFigureCommands.has(command.name)) {
          const end = examCommandEnd(source, command, to) ?? inlineCommandEnd(source, command, to);
          const snippet = source.slice(at, end);
          const tikzMatch = /\\begin\{tikzpicture\}[\s\S]*\\end\{tikzpicture\}/.exec(snippet);
          if (tikzMatch) {
            media.push({kind: 'tikz', source: tikzMatch[0]});
          } else {
            const graphic = graphicAt(source, command.end, true);
            if (graphic) media.push({kind: 'image', graphic});
          }
          at = end;
          continue;
        }
        at = inlineCommandEnd(source, command);
        continue;
      }
      at++;
    }
  }
  scan(0, source.length, 0);
  return media;
}

/** Try to unwrap a balanced `{ ... }` group into a lossless inline wrapper (or hidden spacing if empty). */
function parseBracedGroup(source: string, at: number, end: number, depth: number, options?: ParseInlineOptions): InlineNode | null {
  const full = source.slice(at, end);
  if (hasUnsafeCodeOutsideMath(full, true)) return null;
  let cursor = at + 1;
  let style: InlineNode['style'];
  let color: string | undefined;

  while (cursor < end - 1) {
    while (cursor < end - 1 && /\s/.test(source[cursor]!)) cursor++;
    if (cursor >= end - 1 || source[cursor] !== '\\') break;
    const cmd = commandAt(source, cursor, end - 1);
    if (!cmd || !styledGroupDeclarations.has(cmd.name)) break;
    const next = declarationCommandEnd(source, cmd, styledGroupDeclarations, end - 1);
    if (next === null) break;
    if (cmd.name === 'bfseries' || cmd.name === 'bf') style = 'bold';
    else if (cmd.name === 'itshape' || cmd.name === 'it' || cmd.name === 'em' || cmd.name === 'slshape' || cmd.name === 'sl') style = 'italic';
    else if (cmd.name === 'ttfamily' || cmd.name === 'tt') style = 'mono';
    else if (cmd.name === 'scshape' || cmd.name === 'sc') style = 'smallcaps';
    else if (cmd.name === 'color') {
      const braceStart = source.indexOf('{', cmd.end);
      const braceEnd = braceStart >= 0 && braceStart < next ? groupEnd(source, braceStart, '{', '}', next) : null;
      if (braceEnd !== null) color = safeColorValue(source.slice(braceStart + 1, braceEnd - 1)) ?? color;
    }
    cursor = next;
  }

  while (cursor < end - 1 && (source[cursor] === ' ' || source[cursor] === '\t')) cursor++;
  if (cursor >= end - 1 || !source.slice(cursor, end - 1).trim()) {
    return {kind: 'opaque', source: full, spacing: true};
  }

  return {
    kind: 'opaque',
    source: full,
    text: 'Styled text',
    command: 'group',
    prefix: source.slice(at, cursor),
    suffix: '}',
    ...(color ? {color} : {}),
    ...(style ? {style} : {}),
    children: parseInline(source.slice(cursor, end - 1), depth + 1, options)
  };
}

function skipOptionalArgs(source: string, at: number, maxOpt: number): number {
  let cursor = at;
  for (let i = 0; i < maxOpt; i++) {
    const start = skipHorizontalSpace(source, cursor);
    if (start >= source.length || source[start] !== '[') break;
    const end = groupEnd(source, start, '[', ']');
    if (end === null) break;
    cursor = end;
  }
  return cursor;
}

export function parseInline(source: string, depth = 0, options?: ParseInlineOptions): InlineNode[] {
  if (depth > 64) return [{kind: 'opaque', source, text: 'Custom formatting'}];
  const preamble = options?.preamble;
  const nodes: InlineNode[] = [];
  let plain = '';
  const flush = () => {if (plain) {nodes.push({kind: 'text', source: plain, text: plain.replace(/\r?\n[ \t]*/g, ' ').replace(/~/g, '\u00a0')}); plain = '';}};
  for (let at = 0; at < source.length;) {
    const character = source[at]!;
    if (character === '$' || source.startsWith('\\(', at) || source.startsWith('\\[', at)) {
      flush(); const end = mathEnd(source, at); nodes.push({kind: 'opaque', source: source.slice(at, end), text: 'Equation'}); at = end; continue;
    }
    if (character === '%') {
      flush(); const end = source.indexOf('\n', at); const to = end < 0 ? source.length : end + 1;
      nodes.push({kind: 'opaque', source: source.slice(at, to), text: 'Comment'}); at = to; continue;
    }
    if (character === '\\') {
      flush(); const command = commandAt(source, at);
      if (!command) {nodes.push({kind: 'opaque', source: source.slice(at), text: 'LaTeX'}); break;}
      if (['%', '&', '#', '$', '_', '{', '}'].includes(command.name)) {
        nodes.push({kind: 'text', source: source.slice(at, command.end), text: command.name}); at = command.end; continue;
      }
      if (command.name === ' ') {
        nodes.push({kind: 'text', source: source.slice(at, command.end), text: ' '}); at = command.end; continue;
      }
      const literals: Record<string, string> = {textbackslash: '\\', textasciicircum: '^', textasciitilde: '~'};
      if (literals[command.name] && source.startsWith('{}', command.end)) {
        nodes.push({kind: 'text', source: source.slice(at, command.end + 2), text: literals[command.name]!}); at = command.end + 2; continue;
      }
      // Common typography symbols (\ldots, \dots, \textdegree, \textendash, ...)
      if (Object.hasOwn(typographySymbols, command.name)) {
        const end = source.startsWith('{}', command.end) ? command.end + 2 : command.end;
        nodes.push({kind: 'text', source: source.slice(at, end), text: typographySymbols[command.name]!});
        at = end;
        continue;
      }
      if (command.name === 'LaTeX' || command.name === 'TeX') {
        const end = source.startsWith('{}', command.end) ? command.end + 2 : command.end;
        nodes.push({kind: 'opaque', source: source.slice(at, end), text: command.name, visual: 'macro-text'});
        at = end;
        continue;
      }
      // Paragraph & line breaks (\par, \newline, \linebreak, \\, \cr, \tabularnewline)
      if (command.name === '\\' || command.name === 'par' || command.name === 'newline' || command.name === 'linebreak' || command.name === 'cr' || command.name === 'tabularnewline') {
        let end = command.end;
        if (command.name === '\\') {
          const afterStar = end < source.length && source[end] === '*' ? end + 1 : end;
          end = argumentsEnd(source, afterStar, source.length, false);
        } else if (command.name === 'linebreak' || command.name === 'tabularnewline') {
          end = argumentsEnd(source, end, source.length, false);
        }
        nodes.push({kind: 'opaque', source: source.slice(at, end), text: 'Line break', command: command.name});
        at = end;
        continue;
      }
      // Visual leaders & rules (\dotfill, \hrulefill, \hrule, \rule)
      if (command.name === 'dotfill') {
        nodes.push({kind: 'opaque', source: source.slice(at, command.end), text: 'Dotted line', visual: 'dotfill'});
        at = command.end;
        continue;
      }
      if (command.name === 'hrulefill') {
        nodes.push({kind: 'opaque', source: source.slice(at, command.end), text: 'Horizontal rule', visual: 'rule'});
        at = command.end;
        continue;
      }
      if (command.name === 'hrule') {
        const end = hruleCommandEnd(source, command) ?? command.end;
        nodes.push({kind: 'opaque', source: source.slice(at, end), text: 'Horizontal rule', visual: 'rule'});
        at = end;
        continue;
      }
      if (command.name === 'rule') {
        const afterOpt = skipOptionalArgs(source, command.end, 1);
        const wStart = skipHorizontalSpace(source, afterOpt);
        const wEnd = wStart < source.length && source[wStart] === '{' ? groupEnd(source, wStart) : null;
        const hStart = wEnd !== null ? skipHorizontalSpace(source, wEnd) : -1;
        const hEnd = hStart >= 0 && hStart < source.length && source[hStart] === '{' ? groupEnd(source, hStart) : null;
        if (wEnd !== null && hEnd !== null) {
          const width = safeRuleWidth(source.slice(wStart + 1, wEnd - 1));
          nodes.push({kind: 'opaque', source: source.slice(at, hEnd), text: 'Horizontal rule', visual: 'rule', ...(width ? {width} : {})});
          at = hEnd;
          continue;
        }
      }
      // Inline \ensuremath{...} renders cleanly via KaTeX
      if (command.name === 'ensuremath') {
        const start = skipHorizontalSpace(source, command.end);
        const end = start < source.length && source[start] === '{' ? groupEnd(source, start) : null;
        if (end !== null) {
          nodes.push({kind: 'opaque', source: source.slice(at, end), text: 'Equation'});
          at = end;
          continue;
        }
      }
      // \url{...} / \nolinkurl{...} renders monospace text cleanly
      if (command.name === 'url' || command.name === 'nolinkurl') {
        const start = skipHorizontalSpace(source, command.end);
        const end = start < source.length && source[start] === '{' ? groupEnd(source, start) : null;
        if (end !== null) {
          const inner = source.slice(start + 1, end - 1);
          nodes.push({kind: 'opaque', source: source.slice(at, end), text: inner || 'URL', style: 'mono', visual: 'macro-text'});
          at = end;
          continue;
        }
      }
      // Basic inline marks (\textbf, \textit, \emph, \underline, \uline)
      const mark = marks[command.name];
      if (mark && source[command.end] === '{') {
        const end = groupEnd(source, command.end);
        if (end !== null) {nodes.push({kind: mark, source: source.slice(at, end), command: command.name, children: parseInline(source.slice(command.end + 1, end - 1), depth + 1, options)}); at = end; continue;}
      }
      // Font & inline text wrapper commands (\texttt, \textsc, \textsuperscript, \sout, \Large{...}, ...)
      if (fontCommands.has(command.name) && source[command.end] === '{') {
        const end = groupEnd(source, command.end);
        if (end !== null) {
          const inner = source.slice(command.end + 1, end - 1);
          if (!hasUnsafeCodeOutsideMath(inner, true)) {
            const style = fontCommands.get(command.name);
            nodes.push({
              kind: 'opaque',
              source: source.slice(at, end),
              text: command.name,
              command: command.name,
              prefix: `\\${command.name}{`,
              suffix: '}',
              ...(style ? {style} : {}),
              children: parseInline(inner, depth + 1, options)
            });
            at = end;
            continue;
          }
        }
      }
      // Single-arg box wrappers (\fbox, \framebox, \mbox, \hbox, \makebox, \centerline, \leftline, \rightline, \smash)
      const singleBox = singleArgBoxWrappers.get(command.name);
      if (singleBox) {
        const afterOpt = skipOptionalArgs(source, command.end, singleBox.maxOpt);
        const contentStart = skipHorizontalSpace(source, afterOpt);
        const contentEnd = contentStart < source.length && source[contentStart] === '{' ? groupEnd(source, contentStart) : null;
        if (contentEnd !== null) {
          const inner = source.slice(contentStart + 1, contentEnd - 1);
          if (!hasUnsafeCodeOutsideMath(inner, true)) {
            nodes.push({
              kind: 'opaque',
              source: source.slice(at, contentEnd),
              text: command.name,
              command: command.name,
              prefix: source.slice(at, contentStart + 1),
              suffix: '}',
              ...(singleBox.box ? {box: singleBox.box} : {}),
              children: parseInline(inner, depth + 1, options)
            });
            at = contentEnd;
            continue;
          }
        }
      }
      // \textcolor[model]{color}{content}
      if (command.name === 'textcolor') {
        let cursor = skipHorizontalSpace(source, command.end);
        const optEnd = source[cursor] === '[' ? groupEnd(source, cursor, '[', ']') : null;
        if (optEnd !== null) cursor = skipHorizontalSpace(source, optEnd);
        const colorEnd = source[cursor] === '{' ? groupEnd(source, cursor) : null;
        if (colorEnd !== null) {
          const colorName = source.slice(cursor + 1, colorEnd - 1);
          const contentStart = skipHorizontalSpace(source, colorEnd);
          const contentEnd = source[contentStart] === '{' ? groupEnd(source, contentStart) : null;
          if (contentEnd !== null) {
            const inner = source.slice(contentStart + 1, contentEnd - 1);
            if (!hasUnsafeCodeOutsideMath(inner, true)) {
              const color = safeColorValue(colorName);
              nodes.push({
                kind: 'opaque',
                source: source.slice(at, contentEnd),
                text: 'textcolor',
                command: 'textcolor',
                prefix: source.slice(at, contentStart + 1),
                suffix: '}',
                ...(color ? {color} : {}),
                children: parseInline(inner, depth + 1, options)
              });
              at = contentEnd;
              continue;
            }
          }
        }
      }
      // Two-arg wrappers (\colorbox, \parbox, \raisebox, \scalebox, \rotatebox, \href, \hyperlink, \hypertarget)
      const twoArg = twoArgWrappers.get(command.name);
      if (twoArg) {
        const afterPre = skipOptionalArgs(source, command.end, twoArg.preOpt);
        const arg1Start = skipHorizontalSpace(source, afterPre);
        const arg1End = arg1Start < source.length && source[arg1Start] === '{' ? groupEnd(source, arg1Start) : null;
        if (arg1End !== null) {
          const afterMid = skipOptionalArgs(source, arg1End, twoArg.midOpt);
          const contentStart = skipHorizontalSpace(source, afterMid);
          const contentEnd = contentStart < source.length && source[contentStart] === '{' ? groupEnd(source, contentStart) : null;
          if (contentEnd !== null) {
            const inner = source.slice(contentStart + 1, contentEnd - 1);
            if (!hasUnsafeCodeOutsideMath(inner, true)) {
              const background = twoArg.bgArg ? safeColorValue(source.slice(arg1Start + 1, arg1End - 1)) : undefined;
              nodes.push({
                kind: 'opaque',
                source: source.slice(at, contentEnd),
                text: command.name,
                command: command.name,
                prefix: source.slice(at, contentStart + 1),
                suffix: '}',
                ...(background ? {background} : {}),
                children: parseInline(inner, depth + 1, options)
              });
              at = contentEnd;
              continue;
            }
          }
        }
      }
      // Three-arg wrappers (\fcolorbox, \resizebox, \resizebox*)
      const threeArg = threeArgWrappers.get(command.name);
      if (threeArg) {
        const afterPre = skipOptionalArgs(source, command.end, threeArg.preOpt);
        const arg1Start = skipHorizontalSpace(source, afterPre);
        const arg1End = arg1Start < source.length && source[arg1Start] === '{' ? groupEnd(source, arg1Start) : null;
        const arg2Start = arg1End !== null ? skipHorizontalSpace(source, arg1End) : -1;
        const arg2End = arg2Start >= 0 && arg2Start < source.length && source[arg2Start] === '{' ? groupEnd(source, arg2Start) : null;
        const contentStart = arg2End !== null ? skipHorizontalSpace(source, arg2End) : -1;
        const contentEnd = contentStart >= 0 && contentStart < source.length && source[contentStart] === '{' ? groupEnd(source, contentStart) : null;
        if (arg2End !== null && contentEnd !== null) {
          const inner = source.slice(contentStart + 1, contentEnd - 1);
          if (!hasUnsafeCodeOutsideMath(inner, true)) {
            const background = threeArg.bgArg ? safeColorValue(source.slice(arg2Start + 1, arg2End - 1)) : undefined;
            nodes.push({
              kind: 'opaque',
              source: source.slice(at, contentEnd),
              text: command.name,
              command: command.name,
              prefix: source.slice(at, contentStart + 1),
              suffix: '}',
              ...(threeArg.frame ? {box: 'frame' as const} : {}),
              ...(background ? {background} : {}),
              children: parseInline(inner, depth + 1, options)
            });
            at = contentEnd;
            continue;
          }
        }
      }
      // \texorpdfstring{tex}{pdf}
      if (command.name === 'texorpdfstring') {
        const arg1Start = skipHorizontalSpace(source, command.end);
        const arg1End = arg1Start < source.length && source[arg1Start] === '{' ? groupEnd(source, arg1Start) : null;
        const arg2Start = arg1End !== null ? skipHorizontalSpace(source, arg1End) : -1;
        const arg2End = arg2Start >= 0 && arg2Start < source.length && source[arg2Start] === '{' ? groupEnd(source, arg2Start) : null;
        if (arg1End !== null && arg2End !== null) {
          const inner = source.slice(arg1Start + 1, arg1End - 1);
          if (!hasUnsafeCodeOutsideMath(inner, true)) {
            nodes.push({
              kind: 'opaque',
              source: source.slice(at, arg2End),
              text: 'texorpdfstring',
              command: 'texorpdfstring',
              prefix: source.slice(at, arg1Start + 1),
              suffix: source.slice(arg1End - 1, arg2End),
              children: parseInline(inner, depth + 1, options)
            });
            at = arg2End;
            continue;
          }
        }
      }
      // Preamble-learned invisible, 0-arg text, and 1-arg styling wrapper macros
      if (preamble) {
        if (preamble.invisibleMacros.has(command.name)) {
          const end = source.startsWith('{}', command.end) ? command.end + 2 : command.end;
          nodes.push({kind: 'opaque', source: source.slice(at, end), spacing: true});
          at = end;
          continue;
        }
        const resolvedText = preamble.inlineTextMacros.get(command.name);
        if (resolvedText !== undefined) {
          const end = source.startsWith('{}', command.end) ? command.end + 2 : command.end;
          nodes.push({kind: 'opaque', source: source.slice(at, end), text: resolvedText, visual: 'macro-text'});
          at = end;
          continue;
        }
        const dynWrapper = preamble.inlineWrapperMacros.get(command.name);
        if (dynWrapper) {
          const contentStart = skipHorizontalSpace(source, command.end);
          const contentEnd = contentStart < source.length && source[contentStart] === '{' ? groupEnd(source, contentStart) : null;
          if (contentEnd !== null) {
            const inner = source.slice(contentStart + 1, contentEnd - 1);
            if (!hasUnsafeCodeOutsideMath(inner, true)) {
              nodes.push({
                kind: 'opaque',
                source: source.slice(at, contentEnd),
                text: command.name,
                command: command.name,
                prefix: source.slice(at, contentStart + 1),
                suffix: '}',
                ...(dynWrapper.style ? {style: dynWrapper.style} : {}),
                ...(dynWrapper.color ? {color: dynWrapper.color} : {}),
                ...(dynWrapper.box ? {box: dynWrapper.box} : {}),
                children: parseInline(inner, depth + 1, options)
              });
              at = contentEnd;
              continue;
            }
          }
        }
      }
      // Inline page breaks stay hidden while keeping label metadata
      if (command.name === 'newpage' || command.name === 'clearpage' || command.name === 'cleardoublepage') {
        nodes.push({kind: 'opaque', source: source.slice(at, command.end), text: 'Page break', spacing: true});
        at = command.end;
        continue;
      }
      const spacingEnd = inlineSpacingEnd(source, command);
      if (spacingEnd !== null) {
        nodes.push({kind: 'opaque', source: source.slice(at, spacingEnd), spacing: true});
        at = spacingEnd;
        continue;
      }
      const registerEnd = texRegisterAssignmentEnd(source, command);
      if (registerEnd !== null) {
        nodes.push({kind: 'opaque', source: source.slice(at, registerEnd), spacing: true, setting: true});
        at = registerEnd;
        continue;
      }
      const layoutDeclEnd = declarationCommandEnd(source, command, layoutDeclarationCommands);
      if (layoutDeclEnd !== null) {
        nodes.push({kind: 'opaque', source: source.slice(at, layoutDeclEnd), spacing: true, setting: true});
        at = layoutDeclEnd;
        continue;
      }
      const inlineDeclEnd = declarationCommandEnd(source, command, inlineDeclarationCommands);
      if (inlineDeclEnd !== null) {
        nodes.push({kind: 'opaque', source: source.slice(at, inlineDeclEnd), spacing: true});
        at = inlineDeclEnd;
        continue;
      }
      const examEnd = examCommandEnd(source, command, source.length, preamble);
      const end = examEnd ?? inlineCommandEnd(source, command);
      const labels: Record<string, string> = {
        cite: 'Citation', citep: 'Citation', citet: 'Citation', parencite: 'Citation', textcite: 'Citation', autocite: 'Citation',
        ref: 'Reference', eqref: 'Reference', pageref: 'Reference', autoref: 'Reference', cref: 'Reference', Cref: 'Reference', nameref: 'Reference',
        label: 'Label', includegraphics: 'Image', input: 'Included file', include: 'Included file',
        maketitle: 'Document title', tableofcontents: 'Table of contents', clearpage: 'Page break', newpage: 'Page break', '\\': 'Line break'
      };
      const graphic = /^includegraphics\*?$/.test(command.name)
        ? graphicAt(source, command.end)
        : isExamFigureCommand(command.name, preamble)
          ? graphicAt(source, command.end, true)
          : undefined;
      nodes.push({kind: 'opaque', source: source.slice(at, end), text: graphic ? 'Image' : labels[command.name] ?? command.name, ...(graphic ? {graphic} : {})}); at = end; continue;
    }
    if (source.startsWith('{[}', at)) {
      flush(); nodes.push({kind: 'text', source: '{[}', text: '['}); at += 3; continue;
    }
    if ('{}&#_^'.includes(character)) {
      // Unwrap safe balanced `{...}` groups so their real content renders; keep unsafe/stray syntax hidden in Visual Mode.
      flush();
      const end = character === '{' ? groupEnd(source, at) ?? source.length : at + 1;
      if (character === '{' && end <= source.length && source[end - 1] === '}') {
        const grouped = parseBracedGroup(source, at, end, depth, options);
        if (grouped) {
          nodes.push(grouped);
          at = end;
          continue;
        }
      }
      nodes.push({kind: 'opaque', source: source.slice(at, end), text: 'LaTeX'}); at = end; continue;
    }
    plain += character; at++;
  }
  flush(); return nodes;
}

function hasUnsafeInlineMacro(nodes: InlineNode[]): boolean {
  for (const node of nodes) {
    if (node.kind === 'text') continue;
    if (node.kind === 'opaque') {
      if (node.text === 'Comment') continue;
      if (node.text === 'Equation') {
        if (unsafeMathMacroPattern.test(node.source)) return true;
        continue;
      }
      if (node.children) {
        if (hasUnsafeInlineMacro(node.children)) return true;
        continue;
      }
      if (unsafeMacroPattern.test(node.source)) return true;
    } else if (node.children && hasUnsafeInlineMacro(node.children)) {
      return true;
    }
  }
  return false;
}

function protectedBlock(from: number, to: number, label: string): VisualBlock {
  return {kind: 'protected', from, to, contentFrom: from, contentTo: to, label};
}

function structuralBlock(source: string, from: number, to: number, command: {name: string; end: number}): VisualBlock | null {
  const definition = structuralCommands.get(command.name);
  if (!definition) return null;
  const [argumentCount, label] = definition;
  let end = command.end;
  let argument = '';
  for (let index = 0; index < argumentCount; index++) {
    const start = skipHorizontalSpace(source, end, to);
    const next = groupEnd(source, start, '{', '}', to);
    if (next === null || next > to) return null;
    argument = source.slice(start + 1, next - 1).trim();
    end = next;
  }
  const following = skipHorizontalSpace(source, end, to);
  if (following < to && !/[\r\n%]/.test(source[following]!)) {
    const next = commandAt(source, following, to)?.name.replace(/\*$/, '');
    if (!next || (!structuralCommands.has(next) && !headingCommands.has(next) && next !== 'begin')) return null;
  }
  return {
    ...protectedBlock(from, end, label),
    ...(label === 'Included file' && argument && !/[{}\r\n]/.test(argument) ? {includedPath: argument} : {})
  };
}

function examHeadingBlock(source: string, from: number, to: number, command: {name: string; end: number}, preamble?: ExamPreambleInfo): VisualBlock | null {
  if (examZeroArgPartCommands.has(command.name)) {
    const following = skipHorizontalSpace(source, command.end, to);
    if (following < to && !/[\r\n%]/.test(source[following]!)) return null;
    return protectedBlock(from, command.end, examZeroArgPartCommands.get(command.name)!);
  }
  if (!getExamHeadingSpec(command.name, preamble)) return null;
  let contentStart = skipHorizontalSpace(source, command.end, to);
  const optEnd = groupEnd(source, contentStart, '[', ']', to);
  if (optEnd !== null) contentStart = skipHorizontalSpace(source, optEnd, to);
  const end = groupEnd(source, contentStart, '{', '}', to);
  if (end === null || end > to) return null;
  const afterArg = skipHorizontalSpace(source, end, to);
  if (afterArg < to && (source[afterArg] === '{' || !/[\r\n%]/.test(source[afterArg]!))) return null;
  return {kind: 'heading', from, to: end, contentFrom: contentStart + 1, contentTo: end - 1, command: command.name};
}

function blockCaption(source: string): string | undefined {
  const match = /^[ \t]*\\caption(?:\[[^\]\r\n]*\])?[ \t]*\{/m.exec(source);
  if (!match) return undefined;
  const start = match.index + match[0].length - 1;
  const end = groupEnd(source, start);
  if (end === null) return undefined;
  const nodes = parseInline(source.slice(start + 1, end - 1));
  return nodes.every(node => node.kind === 'text') ? nodes.map(node => node.text).join('') : undefined;
}

function isSettingOrMacroStart(source: string, at: number, to: number): boolean {
  const cmd = commandAt(source, at, to);
  if (!cmd) return false;
  return layoutDeclarationCommands.has(cmd.name)
    || texRegisterCommands.has(cmd.name)
    || lineMacroDefinitionCommands.has(cmd.name);
}

function isExamSubpartStart(source: string, at: number, to: number, preamble?: ExamPreambleInfo): boolean {
  if (at >= to || source[at] !== '\\') return false;
  if (source.startsWith('\\begin{', at)) {
    const env = environmentEnd(source, at, 0, to);
    if (!env?.closed) return false;
    if (getQuestionEnvironmentSpec(env.name, preamble)) return false;
    return examChoiceEnvironments.has(env.name)
      || isExamSolutionEnvironment(env.name, preamble)
      || env.name === 'tikzpicture'
      || env.name === 'center'
      || env.name === 'enumerate'
      || env.name === 'multicols'
      || env.name === 'tabular'
      || env.name === 'tabularx';
  }
  const cmd = commandAt(source, at, to);
  if (!cmd) return false;
  return Boolean(
    getChoiceCommandSpec(cmd.name, preamble)
    || isExamShortAnswerCommand(cmd.name, preamble)
    || isExamSolutionCommand(cmd.name, preamble)
    || isExamFigureCommand(cmd.name, preamble)
    || probeHeuristicChoiceEnd(source, cmd, to, preamble) !== null
  );
}

function looksLikeQuestionContinuation(source: string, peek: number, to: number, preamble?: ExamPreambleInfo): boolean {
  if (peek >= to) return false;
  if (source[peek] === '%') return false;
  if (matchPlainExamQuestionStart(source, peek, to)) return false;
  if (isSettingOrMacroStart(source, peek, to)) return false;
  if (source[peek] === '\\') {
    const cmd = commandAt(source, peek, to);
    if (cmd) {
      if (headingCommands.has(cmd.name.replace(/\*$/, ''))) return false;
      if (getQuestionCommandSpec(cmd.name, preamble)) return false;
      if (getExamHeadingSpec(cmd.name, preamble) || examZeroArgPartCommands.has(cmd.name)) return false;
      if (structuralCommands.has(cmd.name)) return false;
    }
    if (source.startsWith('\\begin{', peek)) {
      const env = environmentEnd(source, peek, 0, to);
      if (env && getQuestionEnvironmentSpec(env.name, preamble)) return false;
    }
  }
  const previewPlain = source.slice(peek, Math.min(to, peek + 120))
    .replace(/\\[a-zA-Z]+\*?(?:\[[^\]]*\])?/g, ' ')
    .replace(/[{}]/g, '')
    .trim();
  if (/^(?:ĐỀ\s+(?:SỐ\s+)?\d+|PHẦN\s+[IVX\d]+|BÀI\s+KIỂM\s+TRA|HẾT\b)/i.test(previewPlain)) return false;

  // Scan up to the next blank line to see if this continuation leads directly into choices/shortans/solution.
  for (let pos = peek; pos < to;) {
    const ch = source[pos]!;
    if (ch === '\n' || ch === '\r') {
      blankLinePattern.lastIndex = pos;
      if (blankLinePattern.test(source) && blankLinePattern.lastIndex <= to) {
        let afterBlank = blankLinePattern.lastIndex;
        while (afterBlank < to && /\s/.test(source[afterBlank]!)) afterBlank++;
        return isExamSubpartStart(source, afterBlank, to, preamble);
      }
    }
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
    if (ch === '\\') {
      if (source.startsWith('\\begin{', pos)) {
        const env = environmentEnd(source, pos, 0, to);
        if (!env?.closed || getQuestionEnvironmentSpec(env.name, preamble)) return false;
        if (examChoiceEnvironments.has(env.name) || isExamSolutionEnvironment(env.name, preamble) || env.name === 'enumerate' || env.name === 'multicols') {
          return true;
        }
        pos = env.end;
        continue;
      }
      const cmd = commandAt(source, pos, to);
      if (cmd) {
        if (getQuestionCommandSpec(cmd.name, preamble) || headingCommands.has(cmd.name.replace(/\*$/, ''))) return false;
        if (getChoiceCommandSpec(cmd.name, preamble) || isExamShortAnswerCommand(cmd.name, preamble)
          || isExamSolutionCommand(cmd.name, preamble) || probeHeuristicChoiceEnd(source, cmd, to, preamble) !== null) {
          return true;
        }
        pos = inlineCommandEnd(source, cmd, to);
        continue;
      }
    }
    pos++;
  }
  return false;
}

function minipageBodyStart(source: string, innerFrom: number, innerTo: number): number | null {
  let cursor = skipHorizontalSpace(source, innerFrom, innerTo);
  for (let optCount = 0; optCount < 3 && cursor < innerTo && source[cursor] === '['; optCount++) {
    const optEnd = groupEnd(source, cursor, '[', ']', innerTo);
    if (optEnd === null) return null;
    cursor = skipHorizontalSpace(source, optEnd, innerTo);
  }
  const widthEnd = groupEnd(source, cursor, '{', '}', innerTo);
  return widthEnd !== null && widthEnd <= innerTo ? widthEnd : null;
}

function skipEnvOptionalArg(source: string, innerFrom: number, innerTo: number): {bodyFrom: number; optText?: string} {
  const start = skipHorizontalSpace(source, innerFrom, innerTo);
  if (start < innerTo && source[start] === '[') {
    const optEnd = groupEnd(source, start, '[', ']', innerTo);
    if (optEnd !== null && optEnd <= innerTo && !/(?:\r?\n[ \t]*\r?\n|\\(?:begin|end)\{)/.test(source.slice(start + 1, optEnd - 1))) {
      return {bodyFrom: optEnd, optText: source.slice(start + 1, optEnd - 1).trim()};
    }
  }
  return {bodyFrom: innerFrom};
}

function parseBody(source: string, from: number, to: number, preamble?: ExamPreambleInfo): VisualBlock[] {
  const blocks: VisualBlock[] = [];
  const deferredPlainQuestions: Array<{blockIndex: number; exam: VisualExamQuestion}> = [];
  let at = from;
  while (at < to) {
    if (/\s/.test(source[at]!)) {at++; continue;}
    const start = at;
    if (source[at] === '%') {
      const newline = source.indexOf('\n', at); at = newline < 0 || newline >= to ? to : newline;
      blocks.push(protectedBlock(start, at, 'Comment')); continue;
    }
    const command = commandAt(source, at, to);
    if (command && headingCommands.has(command.name.replace(/\*$/, ''))) {
      let contentStart = skipHorizontalSpace(source, command.end, to);
      const shortTitleEnd = groupEnd(source, contentStart, '[', ']', to);
      if (shortTitleEnd !== null) contentStart = skipHorizontalSpace(source, shortTitleEnd, to);
      const end = groupEnd(source, contentStart, '{', '}', to);
      if (end !== null && end <= to) {
        blocks.push({kind: 'heading', from: start, to: end, contentFrom: contentStart + 1, contentTo: end - 1, command: command.name}); at = end; continue;
      }
    }
    const examHeading = command && examHeadingBlock(source, start, to, command, preamble);
    if (examHeading) {
      blocks.push(examHeading);
      at = examHeading.to;
      continue;
    }
    const standalone = command && structuralBlock(source, start, to, command);
    if (standalone) {
      blocks.push(standalone);
      at = standalone.to;
      continue;
    }
    if (source.startsWith('\\begin{', at)) {
      const environment = environmentEnd(source, at, 0, to);
      if (environment) {
        const {name, end, innerFrom, innerTo, closed} = environment;
        if (closed && getQuestionEnvironmentSpec(name, preamble)) {
          const exam = parseExamQuestionBlock(source, start, end, undefined, preamble);
          if (exam) {
            blocks.push({
              kind: 'protected',
              from: start,
              to: end,
              contentFrom: exam.stemFrom,
              contentTo: exam.stemTo,
              label: 'Question',
              exam
            });
            at = end;
            continue;
          }
        }
        if (closed && name === 'questions') {
          const inner = source.slice(innerFrom, innerTo);
          const markers: number[] = [];
          for (let position = 0; position < inner.length;) {
            if (inner[position] === '%' && !escaped(inner, position)) {
              const nl = inner.indexOf('\n', position);
              position = nl < 0 ? inner.length : nl + 1;
              continue;
            }
            if (inner[position] === '{') {position = groupEnd(inner, position) ?? inner.length; continue;}
            if (inner[position] === '$' || inner.startsWith('\\(', position) || inner.startsWith('\\[', position)) {
              position = mathEnd(inner, position);
              continue;
            }
            if (inner.startsWith('\\begin{', position)) {
              const nested = environmentEnd(inner, position);
              position = nested ? nested.end : inner.length;
              continue;
            }
            if (inner[position] === '\\') {
              const token = commandAt(inner, position);
              if (token?.name === 'question') {
                markers.push(innerFrom + position);
                position = token.end;
                continue;
              }
              if (token) {position = inlineCommandEnd(inner, token); continue;}
            }
            position++;
          }
          if (markers.length && !source.slice(innerFrom, markers[0]!).trim()) {
            let allParsed = true;
            const parsedBlocks: VisualBlock[] = [];
            for (let i = 0; i < markers.length; i++) {
              const qFrom = markers[i]!;
              const rawEnd = i + 1 < markers.length ? markers[i + 1]! : innerTo;
              const qTo = qFrom + source.slice(qFrom, rawEnd).trimEnd().length;
              const exam = parseExamQuestionBlock(source, qFrom, qTo, undefined, preamble);
              if (!exam) {allParsed = false; break;}
              parsedBlocks.push({
                kind: 'protected',
                from: qFrom,
                to: qTo,
                contentFrom: exam.stemFrom,
                contentTo: exam.stemTo,
                label: 'Question',
                list: 'questions',
                listFrom: start,
                listTo: end,
                exam
              });
            }
            if (allParsed && parsedBlocks.length) {
              blocks.push(...parsedBlocks);
              at = end;
              continue;
            }
          }
        }
        if (closed && unwrappedContainerEnvironments.has(name)) {
          const children = parseBody(source, innerFrom, innerTo, preamble);
          if (children.length && children.every(child => child.label !== 'Incomplete LaTeX block')) {
            const container = ['abstract', 'quote', 'quotation', 'center'].includes(name) ? name : undefined;
            blocks.push(...children.map(block => (container && !block.container ? {...block, container} : block)));
            at = end;
            continue;
          }
        }
        if (closed && optionalArgContainerEnvironments.has(name)) {
          const {bodyFrom} = skipEnvOptionalArg(source, innerFrom, innerTo);
          const children = parseBody(source, bodyFrom, innerTo, preamble);
          if (children.length && children.every(child => child.label !== 'Incomplete LaTeX block')) {
            blocks.push(...children);
            at = end;
            continue;
          }
        }
        if (closed && name === 'multicols') {
          const colStart = skipHorizontalSpace(source, innerFrom, innerTo);
          const colEnd = colStart < innerTo && source[colStart] === '{' ? groupEnd(source, colStart, '{', '}', innerTo) : null;
          if (colEnd !== null) {
            const {bodyFrom} = skipEnvOptionalArg(source, colEnd, innerTo);
            const children = parseBody(source, bodyFrom, innerTo, preamble);
            if (children.length && children.every(child => child.label !== 'Incomplete LaTeX block')) {
              blocks.push(...children);
              at = end;
              continue;
            }
          }
        }
        if (closed && name === 'minipage') {
          const bodyStart = minipageBodyStart(source, innerFrom, innerTo);
          if (bodyStart !== null) {
            const children = parseBody(source, bodyStart, innerTo, preamble);
            if (children.length && children.every(child => child.label !== 'Incomplete LaTeX block')) {
              blocks.push(...children.map(block => ({...block, container: 'minipage'})));
              at = end;
              continue;
            }
          }
        }
        if (closed && (name === 'itemize' || name === 'enumerate')) {
          const {bodyFrom: listInnerFrom, optText} = skipEnvOptionalArg(source, innerFrom, innerTo);
          // Recognize \begin{enumerate}[label=\textbf{Câu \arabic*.}] as an exam questions list!
          const enumQuestionMatch = name === 'enumerate' && optText
            ? /(?:Câu|Bài|Ví\s*dụ|Question|Problem)/i.exec(optText)?.[0]
            : undefined;
          if (enumQuestionMatch) {
            const listInner = source.slice(listInnerFrom, innerTo);
            const markers: Array<{at: number; end: number}> = [];
            for (let position = 0; position < listInner.length;) {
              if (listInner[position] === '%' && !escaped(listInner, position)) {
                const nl = listInner.indexOf('\n', position);
                position = nl < 0 ? listInner.length : nl + 1;
                continue;
              }
              if (listInner[position] === '{') {position = groupEnd(listInner, position) ?? listInner.length; continue;}
              if (listInner[position] === '$' || listInner.startsWith('\\(', position) || listInner.startsWith('\\[', position)) {
                position = mathEnd(listInner, position);
                continue;
              }
              if (listInner.startsWith('\\begin{', position)) {
                const nested = environmentEnd(listInner, position);
                position = nested ? nested.end : listInner.length;
                continue;
              }
              if (listInner[position] === '\\') {
                const token = commandAt(listInner, position);
                if (token?.name === 'item') {
                  markers.push({at: listInnerFrom + position, end: listInnerFrom + skipHorizontalSpace(listInner, token.end)});
                  position = token.end;
                  continue;
                }
                if (token) {position = inlineCommandEnd(listInner, token); continue;}
              }
              position++;
            }
            if (markers.length && !source.slice(listInnerFrom, markers[0]!.at).trim()) {
              const lower = enumQuestionMatch.toLowerCase();
              const qKind = lower.startsWith('bài') || lower === 'problem' ? 'exercise' : lower.startsWith('ví') ? 'example' : 'question';
              const qLabel = lower.startsWith('bài') ? 'Bài' : lower.startsWith('ví') ? 'Ví dụ' : lower === 'question' ? 'Question' : lower === 'problem' ? 'Problem' : 'Câu';
              const qCounter = lower.startsWith('bài') ? 'bai' : lower.startsWith('ví') ? 'vd' : lower;
              let allParsed = true;
              const parsedBlocks: VisualBlock[] = [];
              for (let i = 0; i < markers.length; i++) {
                const qFrom = markers[i]!.at;
                const rawEnd = i + 1 < markers.length ? markers[i + 1]!.at : innerTo;
                const qTo = qFrom + source.slice(qFrom, rawEnd).trimEnd().length;
                const exam = parseExamQuestionBlock(source, qFrom, qTo, {
                  syntax: 'command',
                  marker: 'item',
                  kind: qKind,
                  labelPrefix: qLabel,
                  counter: qCounter,
                  bodyFrom: markers[i]!.end,
                  bodyTo: qTo
                }, preamble);
                if (!exam) {allParsed = false; break;}
                parsedBlocks.push({
                  kind: 'protected',
                  from: qFrom,
                  to: qTo,
                  contentFrom: exam.stemFrom,
                  contentTo: exam.stemTo,
                  label: 'Question',
                  list: 'questions',
                  listFrom: start,
                  listTo: end,
                  exam
                });
              }
              if (allParsed && parsedBlocks.length) {
                blocks.push(...parsedBlocks);
                at = end;
                continue;
              }
            }
          }

          const inner = source.slice(listInnerFrom, innerTo);
          const items: {index: number; length: number}[] = [];
          let hasUnsupportedItemSyntax = false;
          for (let position = 0; position < inner.length;) {
            if (inner[position] === '%') {hasUnsupportedItemSyntax = true; break;}
            if (inner[position] === '{') {position = groupEnd(inner, position) ?? inner.length; continue;}
            if (inner[position] === '$' || inner.startsWith('\\(', position)) {position = mathEnd(inner, position); continue;}
            if (inner[position] === '\\') {
              const token = commandAt(inner, position);
              if (token) {
                if (token.name === 'begin') {hasUnsupportedItemSyntax = true; break;}
                if (token.name === 'item') {
                  const afterSpaces = skipHorizontalSpace(inner, token.end);
                  let peek = afterSpaces;
                  while (peek < inner.length && /\s/.test(inner[peek]!)) peek++;
                  if (inner[peek] === '[') {hasUnsupportedItemSyntax = true; break;}
                  const length = afterSpaces - position;
                  items.push({index: position, length});
                  position = afterSpaces;
                  continue;
                }
                position = inlineCommandEnd(inner, token); continue;
              }
            }
            position++;
          }
          const hasUnescapedPercent = /(?:^|[^\\])(?:\\\\)*%/.test(inner);
          const hasNestedBegin = /(?:^|[^\\])(?:\\\\)*\\begin\b/.test(inner);
          if (!hasUnsupportedItemSyntax && !hasUnescapedPercent && !hasNestedBegin && items.length && !inner.slice(0, items[0]!.index).trim()) {
            items.forEach((item, index) => {
              const itemFrom = listInnerFrom + item.index;
              const itemTo = index + 1 < items.length ? listInnerFrom + items[index + 1]!.index : innerTo;
              const contentFrom = itemFrom + item.length;
              const contentTo = contentFrom + source.slice(contentFrom, itemTo).trimEnd().length;
              blocks.push({kind: 'item', from: itemFrom, to: itemTo, contentFrom, contentTo, list: name, listFrom: start, listTo: end});
            });
            at = end; continue;
          }
        }
        const labels: Record<string, string> = {tabular: 'Table', 'tabular*': 'Table', tabularx: 'Table', table: 'Table', 'table*': 'Table', longtable: 'Table', figure: 'Figure', 'figure*': 'Figure', equation: 'Equation', 'equation*': 'Equation', align: 'Equations', 'align*': 'Equations', abstract: 'Abstract', tikzpicture: 'Diagram', itemize: 'Custom list', enumerate: 'Custom list', verbatim: 'Verbatim text'};
        const label = closed ? labels[name] ?? name : 'Incomplete LaTeX block';
        const caption = label === 'Table' || label === 'Figure' ? blockCaption(source.slice(innerFrom, innerTo)) : undefined;
        blocks.push({...protectedBlock(start, end, label), ...(caption ? {caption} : {})}); at = end; continue;
      }
    }
    if (source.startsWith('\\[', at) || source.startsWith('$$', at)) {
      at = mathEnd(source, at, to); blocks.push(protectedBlock(start, at, 'Equation')); continue;
    }

    const questionCmdSpec = command ? getQuestionCommandSpec(command.name, preamble) : undefined;
    const plainQuestion = !questionCmdSpec ? matchPlainExamQuestionStart(source, start, to) : null;
    const startsExamQuestion = Boolean(questionCmdSpec || plainQuestion);
    const startsSettings = isSettingOrMacroStart(source, start, to);
    const startsMacroDef = Boolean(command && lineMacroDefinitionCommands.has(command.name));
    let sawExamSubpart = false;

    // Stop at paragraph boundaries, display math or structural commands outside groups.
    while (at < to) {
      const ch = source[at];
      if (at > start) {
        if (!startsExamQuestion && ((ch === '\\' && source[at + 1] === '[') || (ch === '$' && source[at + 1] === '$'))) break;
        if (ch === '\n' || ch === '\r') {
          blankLinePattern.lastIndex = at;
          if (blankLinePattern.test(source) && blankLinePattern.lastIndex <= to) {
            if (startsExamQuestion) {
              let peek = blankLinePattern.lastIndex;
              while (peek < to && /\s/.test(source[peek]!)) peek++;
              if (isExamSubpartStart(source, peek, to, preamble) || (!sawExamSubpart && looksLikeQuestionContinuation(source, peek, to, preamble))) {
                at = peek;
                continue;
              }
            }
            break;
          }
          if (startsSettings && isNewLineStart(source, start, at + 1)) {
            const nextLine = skipHorizontalSpace(source, ch === '\r' && source[at + 1] === '\n' ? at + 2 : at + 1, to);
            if (nextLine < to && source[nextLine] !== '\r' && source[nextLine] !== '\n') {
              const nextIsSetting = isSettingOrMacroStart(source, nextLine, to);
              const nextIsMacroDef = Boolean(commandAt(source, nextLine, to) && lineMacroDefinitionCommands.has(commandAt(source, nextLine, to)!.name));
              if (!nextIsSetting || startsMacroDef !== nextIsMacroDef) break;
            }
          }
        }
        if (ch === '\\') {
          if (startsExamQuestion && source.startsWith('\\begin{', at)) {
            const env = environmentEnd(source, at, 0, to);
            if (env?.closed && !getQuestionEnvironmentSpec(env.name, preamble) && (examInnerEnvironments.has(env.name) || isExamSolutionEnvironment(env.name, preamble))) {
              if (examChoiceEnvironments.has(env.name) || isExamSolutionEnvironment(env.name, preamble)) sawExamSubpart = true;
              at = env.end;
              continue;
            }
            break;
          }
          blockBreakCommandPattern.lastIndex = at;
          if (blockBreakCommandPattern.test(source) && blockBreakCommandPattern.lastIndex <= to) break;
          if (isNewLineStart(source, start, at)) {
            if (matchPlainExamQuestionStart(source, at, to)) break;
            const candidate = commandAt(source, at, to);
            if (candidate) {
              if (structuralCommands.has(candidate.name) && structuralBlock(source, at, to, candidate)) break;
              if (getQuestionCommandSpec(candidate.name, preamble)) break;
              if (getExamHeadingSpec(candidate.name, preamble) || examZeroArgPartCommands.has(candidate.name)) {
                if (examHeadingBlock(source, at, to, candidate, preamble)) break;
              }
              if (!startsSettings && isSettingOrMacroStart(source, at, to)) break;
              if (startsSettings && startsMacroDef && !lineMacroDefinitionCommands.has(candidate.name)) break;
            }
          }
        }
        if (ch === '{' && isNewLineStart(source, start, at) && matchPlainExamQuestionStart(source, at, to)) {
          break;
        }
      }
      if (ch === '%') {const newline = source.indexOf('\n', at); at = newline < 0 || newline >= to ? to : newline + 1; continue;}
      if (ch === '$' || source.startsWith('\\(', at) || source.startsWith('\\[', at)) {at = mathEnd(source, at, to); continue;}
      if (ch === '{') {at = groupEnd(source, at, '{', '}', to) ?? to; continue;}
      if (ch === '\\') {
        const token = commandAt(source, at, to);
        if (token) {
          if (startsExamQuestion && at === start && questionCmdSpec) {
            at = token.end;
            continue;
          }
          const examEnd = examCommandEnd(source, token, to, preamble, startsExamQuestion);
          if (examEnd !== null) {
            if (getChoiceCommandSpec(token.name, preamble) || isExamShortAnswerCommand(token.name, preamble) || probeHeuristicChoiceEnd(source, token, to, preamble) !== null) {
              sawExamSubpart = true;
            }
            at = examEnd;
            continue;
          }
          if (startsExamQuestion && token.name === 'question') {
            at = token.end;
            const optStart = skipArgGap(source, at, to);
            if (optStart < to && source[optStart] === '[') {
              const optEnd = groupEnd(source, optStart, '[', ']', to);
              if (optEnd !== null) at = optEnd;
            }
            continue;
          }
          at = inlineCommandEnd(source, token, to); continue;
        }
      }
      at++;
    }
    const end = start + source.slice(start, at).trimEnd().length;
    if (end > start) {
      if (questionCmdSpec || sawExamSubpart) {
        const exam = plainQuestion
          ? parseExamQuestionBlock(source, start, end, {
              syntax: 'command',
              marker: '',
              kind: plainQuestion.kind,
              labelPrefix: plainQuestion.labelPrefix,
              counter: plainQuestion.counter,
              explicitNumber: plainQuestion.explicitNumber,
              bodyFrom: plainQuestion.bodyFrom,
              bodyTo: end
            }, preamble)
          : parseExamQuestionBlock(source, start, end, undefined, preamble);
        if (exam) {
          blocks.push({
            kind: 'protected',
            from: start,
            to: end,
            contentFrom: exam.stemFrom,
            contentTo: exam.stemTo,
            label: 'Question',
            exam
          });
          if (at === start) at++;
          continue;
        }
      } else if (plainQuestion) {
        const exam = parseExamQuestionBlock(source, start, end, {
          syntax: 'command',
          marker: '',
          kind: plainQuestion.kind,
          labelPrefix: plainQuestion.labelPrefix,
          counter: plainQuestion.counter,
          explicitNumber: plainQuestion.explicitNumber,
          bodyFrom: plainQuestion.bodyFrom,
          bodyTo: end
        }, preamble);
        if (exam && (exam.choices || exam.shortAnswer || exam.solution || exam.figures.length > 0)) {
          blocks.push({
            kind: 'protected',
            from: start,
            to: end,
            contentFrom: exam.stemFrom,
            contentTo: exam.stemTo,
            label: 'Question',
            exam
          });
          if (at === start) at++;
          continue;
        }
        if (exam) {
          deferredPlainQuestions.push({blockIndex: blocks.length, exam});
        }
      }
      const raw = source.slice(start, end);
      const nodes = parseInline(raw, 0, preamble ? {preamble} : undefined);
      const unsafe = hasUnsafeInlineMacro(nodes);
      const onlySettings = nodes.some(node => node.setting) && nodes.every(node =>
        node.spacing || node.setting || node.text === 'Comment' || (node.kind === 'text' && !node.text?.trim()));
      const onlySpacing = nodes.some(node => node.spacing || node.text === 'Line break') && nodes.every(node =>
        node.spacing || node.text === 'Comment' || node.text === 'Line break' || (node.kind === 'text' && !node.text?.trim()));
      const onlyOpaque = nodes.every(node => node.kind === 'opaque' && node.text !== 'Equation' && !node.children?.length && !node.visual);
      const label = unsafe ? 'LaTeX block' : onlySettings ? 'Document settings' : onlySpacing ? 'Layout spacing'
        : onlyOpaque ? nodes.find(node => !node.spacing)?.text ?? 'LaTeX block' : undefined;
      blocks.push(label ? protectedBlock(start, end, label) : {kind: 'paragraph', from: start, to: end, contentFrom: start, contentTo: end});
    }
    if (at === start) at++;
  }

  // Promote bare plain-text questions (\textbf{Câu 1.} without choices) when the document clearly contains exam questions
  if (deferredPlainQuestions.length > 0) {
    const existingExamCount = blocks.filter(block => Boolean(block.exam)).length;
    if (existingExamCount > 0 || deferredPlainQuestions.length >= 2) {
      for (const candidate of deferredPlainQuestions) {
        const block = blocks[candidate.blockIndex];
        if (!block) continue;
        blocks[candidate.blockIndex] = {
          kind: 'protected',
          from: block.from,
          to: block.to,
          contentFrom: candidate.exam.stemFrom,
          contentTo: candidate.exam.stemTo,
          label: 'Question',
          exam: candidate.exam
        };
      }
    }
  }

  return blocks;
}

export function parseVisualDocument(source: string, preambleOverride?: ExamPreambleInfo): VisualDocument {
  let bodyFrom = 0, bodyTo = source.length;
  let found = false, complete = true, hasPreambleCommand = false;
  for (let at = 0; at < source.length;) {
    if (source[at] === '%') {const next = source.indexOf('\n', at); at = next < 0 ? source.length : next + 1; continue;}
    if (source.startsWith('\\begin{document}', at)) {bodyFrom = at + '\\begin{document}'.length; found = true; break;}
    if (source.startsWith('\\begin{', at)) {const env = environmentEnd(source, at); if (env) {at = env.end; continue;}}
    if (source[at] === '\\') {
      const command = commandAt(source, at);
      if (command) {
        if (command.name === 'documentclass' || command.name === 'usepackage') hasPreambleCommand = true;
        at = inlineCommandEnd(source, command); continue;
      }
    }
    if (source[at] === '{') {at = groupEnd(source, at) ?? source.length; continue;}
    at++;
  }
  if (found) {
    let at = bodyFrom;
    complete = false;
    while (at < source.length) {
      if (source[at] === '%') {const next = source.indexOf('\n', at); at = next < 0 ? source.length : next + 1; continue;}
      if (source.startsWith('\\end{document}', at)) {bodyTo = at; complete = true; break;}
      if (source.startsWith('\\begin{', at)) {const env = environmentEnd(source, at); if (env) {at = env.end; continue;}}
      if (source[at] === '{') {at = groupEnd(source, at) ?? source.length; continue;}
      if (source[at] === '\\') {const command = commandAt(source, at); if (command) {at = inlineCommandEnd(source, command); continue;}}
      at++;
    }
  } else if (hasPreambleCommand) {
    return {blocks: source.trim() ? [protectedBlock(0, source.length, 'Document setup')] : [], bodyFrom: source.length, bodyTo: source.length, complete: false};
  }
  const preamble = preambleOverride ?? (found ? parseExamPreamble(source) : undefined);
  return {blocks: parseBody(source, bodyFrom, bodyTo, preamble), bodyFrom, bodyTo, complete};
}

/** Find explicit numbering settings outside comments, groups, math and protected environments. */
function* headingNumberingCommands(source: string, from: number, to: number) {
  for (let at = from; at < to;) {
    const character = source[at];
    if (character === '%') {const next = source.indexOf('\n', at); at = next < 0 ? to : next + 1; continue;}
    if (character === '{') {at = groupEnd(source, at) ?? to; continue;}
    if (character === '$' || source.startsWith('\\(', at) || source.startsWith('\\[', at)) {at = mathEnd(source, at); continue;}
    if (source.startsWith('\\begin{document}', at)) return;
    if (source.startsWith('\\begin{', at)) {
      const environment = environmentEnd(source, at);
      if (environment) {at = environment.end; continue;}
    }
    if (character === '\\') {
      const command = commandAt(source, at);
      if (command) {
        if (numberingCommands.has(command.name)) yield {from: at, ...command};
        at = inlineCommandEnd(source, command);
        continue;
      }
    }
    at++;
  }
}

function romanPart(number: number): string {
  if (number <= 0 || number > 3999) return String(number);
  const numerals = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']] as const;
  let result = '';
  for (const [value, numeral] of numerals) {
    result += numeral.repeat(Math.floor(number / value));
    number %= value;
  }
  return result;
}

/** Preview standard LaTeX heading numbers, keyed by the heading's source offset. */
export function visualHeadingNumbers(source: string, document: VisualDocument): Map<number, string> {
  const numbers = new Map<number, string>();
  const headings = document.blocks.filter(block => block.kind === 'heading');
  const lastHeading = headings.at(-1);
  if (!lastHeading) return numbers;

  const preamble = [...headingNumberingCommands(source, 0, document.bodyFrom)];
  const classCommand = preamble.find(command => command.name === 'documentclass');
  let documentClass: string | undefined;
  if (classCommand) {
    documentClassArgPattern.lastIndex = classCommand.end;
    documentClass = documentClassArgPattern.exec(source)?.[1];
  }
  const book = documentClass === 'book' || documentClass === 'scrbook' || documentClass === 'extbook';
  const chaptered = book || /^(?:report|scrreprt|extreport|memoir)$/.test(documentClass ?? '') ||
    (!/^(?:article|scrartcl|extarticle)$/.test(documentClass ?? '') && headings.some(block => /^chapter\*?$/.test(block.command ?? '')));
  const names = chaptered ? ['chapter', ...sectionCounters] : sectionCounters;
  const counters = names.map(() => 0);
  let part = 0;
  let depth = chaptered ? 2 : 3;
  let appendix = false;
  let mainMatter = true;
  const commands = [...preamble, ...headingNumberingCommands(source, document.bodyFrom, lastHeading.from)];
  let cursor = 0;

  for (const heading of headings) {
    while (commands[cursor] && commands[cursor]!.from < heading.from) {
      const command = commands[cursor++]!;
      if (command.name === 'appendix') {
        appendix = true;
        counters.fill(0, 0, 2);
      } else if (command.name === 'mainmatter' || command.name === 'frontmatter' || command.name === 'backmatter') {
        mainMatter = command.name === 'mainmatter';
      } else if (command.name === 'setcounter' || command.name === 'addtocounter') {
        counterArgPattern.lastIndex = command.end;
        const match = counterArgPattern.exec(source);
        if (!match) continue;
        const [, name, raw] = match;
        const value = Number(raw);
        if (!Number.isSafeInteger(value)) continue;
        const index = names.indexOf(name!);
        const add = command.name === 'addtocounter';
        if (name === 'secnumdepth') depth = add ? depth + value : value;
        else if (name === 'part') part = add ? part + value : value;
        else if (index >= 0) counters[index] = add ? counters[index]! + value : value;
      }
    }

    const command = heading.command;
    if (command === 'part') {
      if (depth >= (chaptered ? -1 : 0)) numbers.set(heading.from, romanPart(++part));
      continue;
    }
    const index = names.indexOf(command ?? '');
    if (index < 0 || index + (chaptered ? 0 : 1) > depth || (command === 'chapter' && book && !mainMatter)) continue;
    counters[index] = counters[index]! + 1;
    counters.fill(0, index + 1);
    const label = counters.slice(0, index + 1).map(String);
    const first = counters[0]!;
    if (appendix && first >= 0 && first <= 26) label[0] = first ? String.fromCharCode(64 + first) : '';
    numbers.set(heading.from, label.join('.'));
  }
  return numbers;
}

/** True when a LaTeX fragment ends inside an active `%` comment without a trailing newline. */
export function endsWithActiveComment(source: string): boolean {
  const last = parseInline(source).at(-1);
  return Boolean(last?.kind === 'opaque' && last.text === 'Comment' && !last.source.endsWith('\n'));
}

export function replaceVisualRange(source: string, from: number, to: number, replacement: string): string {
  if (from < 0 || to < from || to > source.length) throw new Error('Invalid visual edit range');
  return source.slice(0, from) + replacement + source.slice(to);
}

export interface DocumentDetail {name: 'title' | 'author' | 'date'; from: number; to: number; content: string;}
/** Metadata ranges in the preamble, excluding macro definitions and comments. */
export function parseDocumentDetails(source: string): DocumentDetail[] {
  const details: DocumentDetail[] = [];
  for (let at = 0; at < source.length;) {
    if (source.startsWith('\\begin{document}', at)) break;
    if (source[at] === '%') {const next = source.indexOf('\n', at); at = next < 0 ? source.length : next + 1; continue;}
    if (source.startsWith('\\begin{', at)) {const environment = environmentEnd(source, at); if (environment) {at = environment.end; continue;}}
    if (source[at] === '{') {at = groupEnd(source, at) ?? source.length; continue;}
    if (source[at] === '\\') {
      const command = commandAt(source, at);
      if (command) {
        if (command.name === 'title' || command.name === 'author' || command.name === 'date') {
          let contentStart = skipHorizontalSpace(source, command.end);
          const shortEnd = groupEnd(source, contentStart, '[', ']');
          if (shortEnd !== null) contentStart = skipHorizontalSpace(source, shortEnd);
          const end = groupEnd(source, contentStart);
          if (end !== null) details.push({name: command.name, from: contentStart + 1, to: end - 1, content: source.slice(contentStart + 1, end - 1)});
        }
        at = inlineCommandEnd(source, command); continue;
      }
    }
    at++;
  }
  return details;
}
