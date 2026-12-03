import katex from 'katex';
import 'katex/dist/katex.min.css';

/** Safe built-in KaTeX macro shims for ubiquitous Vietnamese/math-exam notation. */
export const defaultExamMathMacros: Readonly<Record<string, string>> = {
  '\\heva': '\\left\\{\\begin{aligned}#1\\end{aligned}\\right.',
  '\\hoac': '\\left[\\begin{aligned}#1\\end{aligned}\\right.',
  '\\vv': '\\overrightarrow{#1}',
  '\\vect': '\\overrightarrow{#1}',
  '\\goc': '\\widehat{#1}',
  '\\tg': '\\operatorname{tg}',
  '\\cotg': '\\operatorname{cotg}',
  '\\arctg': '\\operatorname{arctg}',
  '\\arccotg': '\\operatorname{arccotg}',
  '\\sh': '\\operatorname{sh}',
  '\\ch': '\\operatorname{ch}',
  '\\wideparen': '\\overset{\\frown}{#1}',
  '\\songsong': '\\parallel',
  '\\vuonggoc': '\\perp',
  '\\khongthuoc': '\\notin',
  '\\dx': '\\,\\mathrm{d}x',
  '\\dy': '\\,\\mathrm{d}y',
  '\\dz': '\\,\\mathrm{d}z',
  '\\dt': '\\,\\mathrm{d}t',
  '\\du': '\\,\\mathrm{d}u',
  '\\dv': '\\,\\mathrm{d}v'
};

export function isDisplayMathSource(source: string): boolean {
  return source.startsWith('\\[') || source.startsWith('$$')
    || /^\\begin\{(?:equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|displaymath)\}/.test(source);
}

export function editableFormula(source: string): {expression: string; opening: string; closing: string} | null {
  const opening = ['$$', '\\[', '\\(', '$'].find(delimiter => source.startsWith(delimiter));
  if (!opening) return null;
  const closing = opening === '\\[' ? '\\]' : opening === '\\(' ? '\\)' : opening;
  const expression = source.slice(opening.length, -closing.length);
  return source.endsWith(closing) && isVisualFormula(expression) ? {expression, opening, closing} : null;
}

export function isVisualFormula(expression: string): boolean {
  if (!expression.trim() || expression.length > 12000) return false;
  if (/(?:^|[^\\])(?:\\\\)*[$%]|\\(?:placeholder|gdef|def|xdef|edef|let|global|newcommand|renewcommand|providecommand|newenvironment|renewenvironment|input|include|includegraphics|href|url|htmlClass|htmlId|htmlStyle|htmlData|verb|require|label|tag|write)\b/.test(expression)) return false;
  return renderMathStrict(document.createElement('span'), `\\(${expression}\\)`, false);
}

export function mathExpression(source: string): string | null {
  if (source.startsWith('$$') && source.endsWith('$$')) return source.slice(2, -2);
  if (source.startsWith('$') && source.endsWith('$')) return source.slice(1, -1);
  if ((source.startsWith('\\(') && source.endsWith('\\)')) || (source.startsWith('\\[') && source.endsWith('\\]'))) return source.slice(2, -2);
  const ensure = /^\\ensuremath\s*\{([\s\S]*)\}$/.exec(source);
  if (ensure) return ensure[1]!;
  const environment = /^\\begin\{(equation\*?|align\*?|gather\*?|multline\*?|flalign\*?|displaymath)\}([\s\S]*)\\end\{\1\}$/.exec(source);
  if (!environment) return null;
  const body = environment[2]!.replace(/\\label\{[^}]*\}/g, '');
  if (environment[1]!.startsWith('align') || environment[1]!.startsWith('flalign')) return `\\begin{aligned}${body}\\end{aligned}`;
  if (environment[1]!.startsWith('gather') || environment[1]!.startsWith('multline')) return `\\begin{gathered}${body}\\end{gathered}`;
  return body;
}

function renderMathStrict(host: HTMLElement, source: string, displayMode: boolean, macros?: Record<string, string>): boolean {
  const expression = mathExpression(source);
  if (expression === null || expression.length > 12000) return false;
  try {
    katex.render(expression, host, {
      displayMode,
      throwOnError: true,
      trust: false,
      strict: 'ignore',
      maxExpand: 200,
      maxSize: 20,
      output: 'htmlAndMathml',
      ...(macros ? {macros} : {})
    });
    return true;
  } catch {
    host.replaceChildren();
    return false;
  }
}

/** Render math with KaTeX, supporting safe built-in exam macros and optional preamble macros. */
export function renderMath(host: HTMLElement, source: string, displayMode = false, customMacros?: Readonly<Record<string, string>>): boolean {
  const macros: Record<string, string> = customMacros
    ? {...defaultExamMathMacros, ...customMacros}
    : {...defaultExamMathMacros};
  return renderMathStrict(host, source, displayMode, macros);
}
