import { parseInline, type InlineNode } from '@easy-latex/latex';

type Alignment = 'left' | 'center' | 'right';
type Rule = 'line' | 'heavy' | 'middle';

interface Column {
  align: Alignment;
  width?: string;
  lineBefore?: boolean;
}

export interface TableCell {
  from: number;
  to: number;
  column: number;
  span: number;
  align: Alignment;
  lineBefore: boolean;
  lineAfter: boolean;
  editable: boolean;
}

interface Row {
  cells: TableCell[];
  ruleBefore?: Rule;
}

export interface VisualTableLayout {
  columns: Column[];
  rows: Row[];
  ruleAfter?: Rule;
  headerRows: number;
  centered: boolean;
  captionAfter: boolean;
}

const groupEnd = (text: string, start: number, open = '{', close = '}'): number => {
  if (text[start] !== open) return -1;
  let depth = 1;
  for (let index = start + 1; index < text.length; index++) {
    const character = text[index];
    if (character === '\\') {index++; continue;}
    if (character === '%') {
      index = text.indexOf('\n', index);
      if (index < 0) return -1;
    }
    if (open === '[' && character === '{') {
      const end = groupEnd(text, index);
      if (end < 0) return -1;
      index = end - 1;
      continue;
    }
    if (character === open) depth++;
    if (character === close && --depth === 0) return index + 1;
  }
  return -1;
};

function skipSpace(text: string, from: number): number {
  let at = from;
  while (at < text.length) {
    if (/\s/.test(text[at]!)) {at++; continue;}
    if (text[at] !== '%') break;
    const newline = text.indexOf('\n', at);
    at = newline < 0 ? text.length : newline + 1;
  }
  return at;
}

function readGroup(text: string, from: number): {raw: string; start: number; end: number} | null {
  const start = skipSpace(text, from);
  const end = groupEnd(text, start);
  return end < 0 ? null : {raw: text.slice(start + 1, end - 1), start: start + 1, end};
}

function findTabular(text: string): {at: number; end: number; name: string} | null {
  const opening = /\\begin\s*\{(tabular\*?|tabularx)\}/y;
  for (let at = 0; at < text.length;) {
    if (text[at] === '{') {
      const end = groupEnd(text, at);
      if (end < 0) return null;
      at = end;
    } else if (text[at] === '%') at = skipSpace(text, at);
    else if (text[at] === '\\') {
      opening.lastIndex = at;
      const found = opening.exec(text);
      if (found) return {at, end: opening.lastIndex, name: found[1]!};
      at += 2;
    } else at++;
  }
  return null;
}

function expandSpecRepeats(spec: string, depth = 0): string | null {
  if (depth > 4) return null;
  let result = '';
  for (let index = 0; index < spec.length; index++) {
    if (spec[index] === '*') {
      const countGroup = readGroup(spec, index + 1);
      const bodyGroup = countGroup && readGroup(spec, countGroup.end);
      if (!countGroup || !bodyGroup || !/^\d+$/.test(countGroup.raw.trim())) return null;
      const count = Number(countGroup.raw.trim());
      if (count < 0 || count > 64) return null;
      const expandedBody = expandSpecRepeats(bodyGroup.raw, depth + 1);
      if (expandedBody === null) return null;
      result += expandedBody.repeat(count);
      if (result.length > 512) return null;
      index = bodyGroup.end - 1;
      continue;
    }
    result += spec[index]!;
  }
  return result;
}

function columnSpec(rawSpec: string): {columns: Column[]; finalLine: boolean} | null {
  const spec = expandSpecRepeats(rawSpec);
  if (spec === null) return null;
  const columns: Column[] = [];
  let lineBefore = false;
  let pendingAlign: Alignment | undefined;
  for (let index = 0; index < spec.length; index++) {
    const token = spec[index]!;
    if (/\s/.test(token)) continue;
    if (token === '|') {lineBefore = true; continue;}
    if (token === '>' || token === '<' || token === '@' || token === '!') {
      const modifier = readGroup(spec, index + 1);
      if (!modifier) return null;
      if (token === '>') {
        if (/\\centering\b/.test(modifier.raw)) pendingAlign = 'center';
        else if (/\\raggedleft\b/.test(modifier.raw)) pendingAlign = 'right';
        else if (/\\raggedright\b/.test(modifier.raw)) pendingAlign = 'left';
      }
      index = modifier.end - 1;
      continue;
    }
    if (!'lcrXpmb'.includes(token)) return null;
    const align = pendingAlign ?? (token === 'c' ? 'center' : token === 'r' ? 'right' : 'left');
    let width: string | undefined;
    if ('pmb'.includes(token)) {
      const size = readGroup(spec, index + 1);
      if (!size) return null;
      const length = size.raw.trim();
      const percentage = /^(0?\.\d+|1(?:\.0+)?)\\(?:line|text|column)width$/.exec(length);
      if (percentage) width = `${Number(percentage[1]) * 100}%`;
      else if (/^\d+(?:\.\d+)?(?:pt|mm|cm|in|em)$/.test(length)) width = length;
      index = size.end - 1;
    }
    columns.push({align, lineBefore, ...(width ? {width} : {})});
    lineBefore = false;
    pendingAlign = undefined;
    if (columns.length > 64) return null;
  }
  return columns.length ? {columns, finalLine: lineBefore} : null;
}

function textIsEditable(nodes: InlineNode[]): boolean {
  return nodes.every(node => node.kind !== 'opaque' && (!node.children || textIsEditable(node.children)));
}

function cellContent(text: string, from: number, to: number, column: number, columns: Column[], finalLine: boolean): TableCell | null {
  const raw = text.slice(from, to);
  let start = from + raw.length - raw.trimStart().length;
  let end = Math.max(start, from + raw.trimEnd().length);
  let span = 1;
  let align = columns[column]?.align;
  let lineBefore = columns[column]?.lineBefore ?? false;
  let lineAfter = false;
  if (!align) return null;
  if (/^\\multicolumn\b/.test(text.slice(start, end))) {
    const count = readGroup(text, start + '\\multicolumn'.length);
    const spec = count && readGroup(text, count.end);
    const contents = spec && readGroup(text, spec.end);
    const adjusted = spec && columnSpec(spec.raw);
    if (!count || !contents || contents.end !== end || !adjusted || adjusted.columns.length !== 1 || !/^\d+$/.test(count.raw.trim())) return null;
    span = Number(count.raw);
    if (span < 1 || column + span > columns.length) return null;
    align = adjusted.columns[0]!.align;
    lineBefore = adjusted.columns[0]!.lineBefore ?? false;
    lineAfter = adjusted.finalLine;
    start = contents.start;
    end = contents.end - 1;
  } else {
    lineAfter = column === columns.length - 1 && finalLine;
  }
  const contents = text.slice(start, end);
  return {from: start, to: end, column, span, align, lineBefore, lineAfter, editable: textIsEditable(parseInline(contents))};
}

function endMath(text: string, from: number, delimiter: string): number {
  const close = delimiter === '\\(' ? '\\)' : delimiter;
  for (let at = from + delimiter.length; at < text.length; at++) {
    if (text[at] === '%') {
      const newline = text.indexOf('\n', at);
      if (newline < 0) return -1;
      at = newline;
      continue;
    }
    if (text.startsWith(close, at)) return at + close.length;
    if (text[at] === '\\') at++;
  }
  return -1;
}

const rules: Record<string, Rule> = {hline: 'line', toprule: 'heavy', midrule: 'middle', bottomrule: 'heavy'};

/** Predictable subset only. Keep unknown table layouts in their protected Code block. */
export function parseVisualTable(text: string): VisualTableLayout | null {
  if (text.length > 120_000) return null;
  const table = findTabular(text);
  if (!table) return null;
  let at = table.end;
  if (table.name !== 'tabular') {
    const width = readGroup(text, at);
    if (!width) return null;
    at = width.end;
  }
  const optional = skipSpace(text, at);
  if (text[optional] === '[') {
    at = groupEnd(text, optional, '[', ']');
    if (at < 0) return null;
  }
  const preamble = readGroup(text, at);
  const spec = preamble && columnSpec(preamble.raw);
  if (!preamble || !spec) return null;
  at = preamble.end;
  const {columns, finalLine} = spec;
  const rows: Row[] = [];
  let cells: TableCell[] = [], column = 0, start = at;
  let ruleBefore: Rule | undefined;
  let headerRows = 0;
  const command = /\\([a-zA-Z@]+\*?|[^\s])/y;
  const pushCell = (end: number) => {
    const cell = cellContent(text, start, end, column, columns, finalLine);
    if (!cell) return false;
    cells.push(cell);
    column += cell.span;
    return true;
  };
  const pushRow = () => {
    if (column !== columns.length || rows.length >= 300) return false;
    rows.push({cells, ...(ruleBefore ? {ruleBefore} : {})});
    cells = []; column = 0; ruleBefore = undefined;
    return true;
  };

  while (at < text.length) {
    const symbol = text[at];
    if (symbol === '%') {at = skipSpace(text, at); continue;}
    if (symbol === '{') {at = groupEnd(text, at); if (at < 0) return null; continue;}
    if (symbol === '$' || text.startsWith('\\(', at)) {
      at = endMath(text, at, text.startsWith('$$', at) ? '$$' : text.startsWith('\\(', at) ? '\\(' : '$');
      if (at < 0) return null;
      continue;
    }
    if (symbol === '&') {
      if (!pushCell(at) || column >= columns.length) return null;
      start = ++at;
      continue;
    }
    if (symbol !== '\\') {at++; continue;}
    command.lastIndex = at;
    const name = command.exec(text)?.[1];
    if (!name) return null;
    const after = command.lastIndex;
    if (name === 'end') {
      const closed = readGroup(text, after);
      if (closed?.raw !== table.name || findTabular(text.slice(closed.end))) return null;
      if (cells.length || skipSpace(text, start) < at) {
        if (!pushCell(at) || !pushRow()) return null;
      }
      return rows.length ? {
        columns, rows, headerRows, ...(ruleBefore ? {ruleAfter: ruleBefore} : {}),
        centered: /\\centering\b|\\begin\s*\{center\}/.test(text.slice(0, table.at)),
        captionAfter: /\\caption\*?\b/.test(text.slice(closed.end))
      } : null;
    }
    if (name === '\\' || name === 'tabularnewline') {
      if (!pushCell(at) || !pushRow()) return null;
      at = after + Number(text[after] === '*');
      const spacing = skipSpace(text, at);
      if (text[spacing] === '[') {at = groupEnd(text, spacing, '[', ']'); if (at < 0) return null;}
      start = at;
      continue;
    }
    if (Object.hasOwn(rules, name) && !cells.length && skipSpace(text, start) === at) {
      ruleBefore = rules[name];
      if (name === 'midrule' && !headerRows) headerRows = rows.length;
      const option = skipSpace(text, after);
      at = text[option] === '[' ? groupEnd(text, option, '[', ']') : after;
      if (at < 0) return null;
      start = at;
      continue;
    }
    if (['begin', '[', 'cline', 'cmidrule', 'multirow', 'verb', 'verb*', 'cr', 'noalign'].includes(name)) return null;
    if (/^[a-zA-Z@]+\*?$/.test(name)) {
      const argument = skipSpace(text, after);
      if (text[argument] === '[') {
        const closed = groupEnd(text, argument, '[', ']');
        if (closed > 0 && !/(?:^|[^\\])(?:\\\\)*&|\\\\|\\end\s*\{/.test(text.slice(argument + 1, closed - 1))) {
          at = closed;
          continue;
        }
      }
    }
    at = after;
  }
  return null;
}
