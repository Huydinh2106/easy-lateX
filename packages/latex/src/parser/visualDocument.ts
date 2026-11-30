/** A conservative, range-based projection. Unchanged LaTeX is never regenerated. */
export type VisualBlockKind = 'paragraph' | 'heading' | 'item' | 'protected';
export interface VisualBlock {
  kind: VisualBlockKind;
  from: number;
  to: number;
  contentFrom: number;
  contentTo: number;
  command?: string;
  list?: 'itemize' | 'enumerate';
  listFrom?: number;
  listTo?: number;
  label?: string;
  caption?: string;
  includedPath?: string;
  container?: string;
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
  children?: InlineNode[];
  graphic?: VisualGraphic;
  spacing?: true;
}
export interface VisualGraphic { path: string; width?: string; }
export type VisualMedia = {kind: 'image'; graphic: VisualGraphic} | {kind: 'tikz'; source: string};

const sectionCounters = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
const headingCommands = new Set(['part', 'chapter', ...sectionCounters]);
const numberingCommands = new Set(['documentclass', 'setcounter', 'addtocounter', 'appendix', 'frontmatter', 'mainmatter', 'backmatter']);
const marks: Record<string, 'bold' | 'italic' | 'underline'> = {textbf: 'bold', textit: 'italic', emph: 'italic', underline: 'underline'};
const fontCommands = new Set([
  'textnormal', 'textrm', 'textsf', 'texttt', 'textmd', 'textup', 'textsl', 'textsc',
  'tiny', 'scriptsize', 'footnotesize', 'small', 'normalsize', 'large', 'Large', 'LARGE', 'huge', 'Huge'
]);
const spacingWithLength = new Set(['hspace', 'hspace*', 'vspace', 'vspace*', 'addvspace']);
const spacingWithoutLength = new Set(['hfill', 'vfill', 'smallskip', 'medskip', 'bigskip', 'quad', 'qquad', 'enspace', 'enskip', 'thinspace', 'negthinspace']);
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

const commandPattern = /\\([a-zA-Z@]+\*?|[^\s])/y;
const beginEnvPattern = /\\begin\{([^}]+)\}/y;
const beginOrEndEnvPattern = /\\(begin|end)\{([^}]+)\}/y;
const blankLinePattern = /\r?\n[ \t]*\r?\n/y;
const blockBreakCommandPattern = /\\(?:begin|end|part|chapter|section|subsection|subsubsection|paragraph|subparagraph|maketitle|tableofcontents)\b/y;
const documentClassArgPattern = /\s*(?:\[[^\]]*\]\s*)?\{\s*([\w-]+)\s*\}/y;
const counterArgPattern = /\s*\{\s*([a-z]+)\s*\}\s*\{\s*([+-]?\d+)\s*\}/y;
const unsafeMacroPattern = /(?:^|[^\\])(?:\\\\)*\\(?:def|gdef|edef|xdef|let|catcode|newcommand|renewcommand|newenvironment|renewenvironment|if[a-zA-Z]*|else|fi|verb\*?|end|documentclass|usepackage)\b/;

export function escapeLatex(text: string): string {
  return text.replace(/[\\{}$&#%_^~]/g, character => ({'\\': '\\textbackslash{}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}'}[character] ?? `\\${character}`));
}
function escaped(source: string, at: number): boolean {
  let count = 0;
  while (at > 0 && source[--at] === '\\') count++;
  return count % 2 === 1;
}
function skipHorizontalSpace(source: string, at: number, limit = source.length): number {
  while (at < limit && (source[at] === ' ' || source[at] === '\t')) at++;
  return at;
}
function isNewLineStart(source: string, from: number, at: number): boolean {
  let cursor = at - 1;
  while (cursor >= from && (source[cursor] === ' ' || source[cursor] === '\t')) cursor--;
  return cursor >= from && (source[cursor] === '\n' || source[cursor] === '\r');
}
/** Returns the position after a balanced group, skipping escaped braces and comments. */
function groupEnd(source: string, at: number, open = '{', close = '}', limit = source.length): number | null {
  if (at >= limit || source[at] !== open) return null;
  let depth = 1;
  for (let index = at + 1; index < limit; index++) {
    if (source[index] === '%' && !escaped(source, index)) {const newline = source.indexOf('\n', index); if (newline < 0 || newline >= limit) return null; index = newline; continue;}
    if (escaped(source, index)) continue;
    if (source[index] === open) depth++;
    if (source[index] === close && --depth === 0) return index + 1;
  }
  return null;
}
function commandAt(source: string, at: number, limit = source.length): {name: string; end: number} | null {
  if (at >= limit || source[at] !== '\\') return null;
  commandPattern.lastIndex = at;
  const match = commandPattern.exec(source);
  return match && commandPattern.lastIndex <= limit ? {name: match[1]!, end: commandPattern.lastIndex} : null;
}
function argumentsEnd(source: string, at: number, limit = source.length, allowBrace = true): number {
  let end = at;
  while (end < limit) {
    const start = skipHorizontalSpace(source, end, limit);
    const delimiter = source[start];
    if (start >= limit || (delimiter !== '[' && (!allowBrace || delimiter !== '{'))) break;
    const next = groupEnd(source, start, delimiter, delimiter === '{' ? '}' : ']', limit);
    if (next === null) return delimiter === '[' ? end : limit;
    if (delimiter === '[' && /(?:\r?\n[ \t]*\r?\n|\\(?:begin|end)\{)/.test(source.slice(start + 1, next - 1))) break;
    end = next;
  }
  return end;
}
function inlineSpacingEnd(source: string, command: {name: string; end: number}, limit = source.length): number | null {
  if (spacingWithoutLength.has(command.name)) return command.end;
  if (!spacingWithLength.has(command.name)) return null;
  return groupEnd(source, skipHorizontalSpace(source, command.end, limit), '{', '}', limit);
}
function inlineCommandEnd(source: string, command: {name: string; end: number}, limit = source.length): number {
  const spacingEnd = inlineSpacingEnd(source, command, limit);
  if (spacingEnd !== null) return spacingEnd;
  if (/^verb\*?$/.test(command.name)) {
    const delimiter = command.end < limit ? source[command.end] : undefined;
    const close = delimiter ? source.indexOf(delimiter, command.end + 1) : -1;
    return close < 0 || close >= limit ? limit : close + 1;
  }
  if (command.name === '\\') return argumentsEnd(source, command.end, limit, false);
  if (!/^[a-zA-Z@]+\*?$/.test(command.name)) return command.end;
  return argumentsEnd(source, command.end, limit);
}
function environmentEnd(source: string, at: number, depth = 0, limit = source.length): {end: number; name: string; innerFrom: number; innerTo: number; closed: boolean} | null {
  beginEnvPattern.lastIndex = at;
  const start = beginEnvPattern.exec(source);
  if (!start || beginEnvPattern.lastIndex > limit) return null;
  if (depth > 64) return {name: start[1]!, innerFrom: at, innerTo: limit, end: limit, closed: false};
  const name = start[1]!;
  const innerFrom = beginEnvPattern.lastIndex;
  // Verbatim bodies do not follow ordinary TeX token rules.
  if (/^(verbatim\*?|lstlisting|minted|comment)$/.test(name)) {
    const close = `\\end{${name}}`;
    const innerTo = source.indexOf(close, innerFrom);
    const closed = innerTo >= 0 && innerTo + close.length <= limit;
    return {name, innerFrom, innerTo: closed ? innerTo : limit, end: closed ? innerTo + close.length : limit, closed};
  }
  for (let index = innerFrom; index < limit;) {
    if (source[index] === '%' && !escaped(source, index)) {const newline = source.indexOf('\n', index); index = newline < 0 || newline >= limit ? limit : newline + 1; continue;}
    if (source[index] === '$' || source.startsWith('\\(', index) || source.startsWith('\\[', index)) {index = mathEnd(source, index, limit); continue;}
    if (source[index] === '\\' && !escaped(source, index)) {
      beginOrEndEnvPattern.lastIndex = index;
      const token = beginOrEndEnvPattern.exec(source);
      if (token && beginOrEndEnvPattern.lastIndex <= limit) {
        if (token[1] === 'begin') {
          const nested = environmentEnd(source, index, depth + 1, limit);
          if (!nested?.closed) return {name, innerFrom, innerTo: limit, end: limit, closed: false};
          index = nested.end; continue;
        }
        if (token[2] !== name) return {name, innerFrom, innerTo: limit, end: limit, closed: false};
        return {name, innerFrom, innerTo: index, end: beginOrEndEnvPattern.lastIndex, closed: true};
      }
      const command = commandAt(source, index, limit);
      if (command?.name === 'verb' || command?.name === 'verb*') {
        const delimiter = command.end < limit ? source[command.end] : undefined;
        const end = delimiter ? source.indexOf(delimiter, command.end + 1) : -1;
        index = end < 0 || end >= limit ? limit : end + 1; continue;
      }
      if (command) {index = inlineCommandEnd(source, command, limit); continue;}
    }
    index++;
  }
  return {name, innerFrom, innerTo: limit, end: limit, closed: false};
}
function mathEnd(source: string, at: number, limit = source.length): number {
  const delimiter = source.startsWith('$$', at) ? '$$' : source.startsWith('\\[', at) ? '\\]' : source.startsWith('\\(', at) ? '\\)' : '$';
  const openingLength = delimiter.length;
  for (let index = at + openingLength; index < limit; index++) {
    if (source[index] === '%' && !escaped(source, index)) {
      const newline = source.indexOf('\n', index);
      if (newline < 0 || newline >= limit) return limit;
      index = newline;
      continue;
    }
    if (source.startsWith(delimiter, index) && index + delimiter.length <= limit && !escaped(source, index)) return index + delimiter.length;
  }
  return limit;
}

function graphicAt(source: string, commandEnd: number): VisualGraphic | undefined {
  let start = skipHorizontalSpace(source, commandEnd);
  const optionsEnd = groupEnd(source, start, '[', ']');
  const width = optionsEnd === null ? undefined : /(?:^|,)\s*width\s*=\s*([^,]+)/
    .exec(source.slice(start + 1, optionsEnd - 1))?.[1]?.trim();
  if (optionsEnd !== null) start = skipHorizontalSpace(source, optionsEnd);
  const end = groupEnd(source, start);
  if (end === null) return undefined;
  const path = source.slice(start + 1, end - 1).trim();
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

export function parseInline(source: string, depth = 0): InlineNode[] {
  if (depth > 64) return [{kind: 'opaque', source, text: 'Custom formatting'}];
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
      const literals: Record<string, string> = {textbackslash: '\\', textasciicircum: '^', textasciitilde: '~'};
      if (literals[command.name] && source.startsWith('{}', command.end)) {
        nodes.push({kind: 'text', source: source.slice(at, command.end + 2), text: literals[command.name]!}); at = command.end + 2; continue;
      }
      const mark = marks[command.name];
      if (mark && source[command.end] === '{') {
        const end = groupEnd(source, command.end);
        if (end !== null) {nodes.push({kind: mark, source: source.slice(at, end), command: command.name, children: parseInline(source.slice(command.end + 1, end - 1), depth + 1)}); at = end; continue;}
      }
      if (fontCommands.has(command.name) && source[command.end] === '{') {
        const end = groupEnd(source, command.end);
        if (end !== null) {
          // Show the words inside font commands while keeping the original group intact.
          nodes.push({kind: 'opaque', source: source.slice(at, end), text: command.name, command: command.name, children: parseInline(source.slice(command.end + 1, end - 1), depth + 1)});
          at = end;
          continue;
        }
      }
      const spacingEnd = inlineSpacingEnd(source, command);
      if (spacingEnd !== null) {
        nodes.push({kind: 'opaque', source: source.slice(at, spacingEnd), spacing: true});
        at = spacingEnd;
        continue;
      }
      const end = inlineCommandEnd(source, command);
      const labels: Record<string, string> = {cite: 'Citation', citep: 'Citation', citet: 'Citation', ref: 'Reference', eqref: 'Reference', label: 'Label', includegraphics: 'Image', input: 'Included file', include: 'Included file', maketitle: 'Document title', tableofcontents: 'Table of contents', clearpage: 'Page break', newpage: 'Page break', '\\': 'Line break'};
      const graphic = /^includegraphics\*?$/.test(command.name) ? graphicAt(source, command.end) : undefined;
      nodes.push({kind: 'opaque', source: source.slice(at, end), text: graphic ? 'Image' : labels[command.name] ?? command.name, ...(graphic ? {graphic} : {})}); at = end; continue;
    }
    if (source.startsWith('{[}', at)) {
      flush(); nodes.push({kind: 'text', source: '{[}', text: '['}); at += 3; continue;
    }
    if ('{}&#_^'.includes(character)) {
      // Bare grouping and alignment syntax may affect surrounding text: keep it opaque.
      flush(); const end = character === '{' ? groupEnd(source, at) ?? source.length : at + 1;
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
    // Keep commands embedded in prose opaque. Block commands can share a line.
    const next = commandAt(source, following, to)?.name.replace(/\*$/, '');
    if (!next || (!structuralCommands.has(next) && !headingCommands.has(next) && next !== 'begin')) return null;
  }
  return {
    ...protectedBlock(from, end, label),
    ...(label === 'Included file' && argument && !/[{}\r\n]/.test(argument) ? {includedPath: argument} : {})
  };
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

function parseBody(source: string, from: number, to: number): VisualBlock[] {
  const blocks: VisualBlock[] = [];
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
        if (closed && ['abstract', 'quote', 'quotation', 'center'].includes(name)) {
          const children = parseBody(source, innerFrom, innerTo);
          if (children.length) {blocks.push(...children.map(block => ({...block, container: name}))); at = end; continue;}
        }
        if (closed && (name === 'itemize' || name === 'enumerate')) {
          const inner = source.slice(innerFrom, innerTo);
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
          // Nested lists, custom labels, options and unescaped comments remain intact as a protected block.
          const hasUnescapedPercent = /(?:^|[^\\])(?:\\\\)*%/.test(inner);
          const hasNestedBegin = /(?:^|[^\\])(?:\\\\)*\\begin\b/.test(inner);
          if (!hasUnsupportedItemSyntax && !hasUnescapedPercent && !hasNestedBegin && items.length && !inner.slice(0, items[0]!.index).trim()) {
            items.forEach((item, index) => {
              const itemFrom = innerFrom + item.index;
              const itemTo = index + 1 < items.length ? innerFrom + items[index + 1]!.index : innerTo;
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
    // Stop at paragraph boundaries, display math or structural commands outside groups.
    while (at < to) {
      const ch = source[at];
      if (at > start) {
        if ((ch === '\\' && source[at + 1] === '[') || (ch === '$' && source[at + 1] === '$')) break;
        if (ch === '\n' || ch === '\r') {
          blankLinePattern.lastIndex = at;
          if (blankLinePattern.test(source) && blankLinePattern.lastIndex <= to) break;
        }
        if (ch === '\\') {
          blockBreakCommandPattern.lastIndex = at;
          if (blockBreakCommandPattern.test(source) && blockBreakCommandPattern.lastIndex <= to) break;
          if (isNewLineStart(source, start, at)) {
            const candidate = commandAt(source, at, to);
            if (candidate && structuralCommands.has(candidate.name) && structuralBlock(source, at, to, candidate)) break;
          }
        }
      }
      if (ch === '%') {const newline = source.indexOf('\n', at); at = newline < 0 || newline >= to ? to : newline + 1; continue;}
      if (ch === '$' || source.startsWith('\\(', at) || source.startsWith('\\[', at)) {at = mathEnd(source, at, to); continue;}
      if (ch === '{') {at = groupEnd(source, at, '{', '}', to) ?? to; continue;}
      if (ch === '\\') {
        const token = commandAt(source, at, to);
        if (token) {
          at = inlineCommandEnd(source, token, to); continue;
        }
      }
      at++;
    }
    const end = start + source.slice(start, at).trimEnd().length;
    if (end > start) {
      const raw = source.slice(start, end);
      const nodes = parseInline(raw);
      // Commands which change TeX interpretation must never be edited as prose.
      const unsafe = hasUnsafeInlineMacro(nodes);
      const onlyOpaque = nodes.every(node => node.kind === 'opaque' && node.text !== 'Equation' && !node.children?.length);
      const onlySpacing = nodes.some(node => node.spacing) && nodes.every(node =>
        node.spacing || node.text === 'Comment' || (node.kind === 'text' && !node.text?.trim()));
      const label = unsafe ? 'LaTeX block' : onlySpacing ? 'Layout spacing'
        : onlyOpaque ? nodes.find(node => !node.spacing)?.text ?? 'LaTeX block' : undefined;
      blocks.push(label ? protectedBlock(start, end, label) : {kind: 'paragraph', from: start, to: end, contentFrom: start, contentTo: end});
    }
    if (at === start) at++;
  }
  return blocks;
}

export function parseVisualDocument(source: string): VisualDocument {
  // Locate document boundaries using the same structural scanner as the body.
  // This skips comments, macro arguments and verbatim environments in the preamble.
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
    // A preamble being written by an agent is not a body fragment.
    return {blocks: source.trim() ? [protectedBlock(0, source.length, 'Document setup')] : [], bodyFrom: source.length, bodyTo: source.length, complete: false};
  }
  return {blocks: parseBody(source, bodyFrom, bodyTo), bodyFrom, bodyTo, complete};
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
