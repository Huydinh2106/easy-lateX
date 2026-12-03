/** Shared low-level, lossless TeX scanning primitives for visual document & exam parsing. */

export const commandPattern = /\\([a-zA-Z@]+\*?|[^\s])/y;
export const beginEnvPattern = /\\begin\{([^}]+)\}/y;
export const beginOrEndEnvPattern = /\\(begin|end)\{([^}]+)\}/y;
export const blankLinePattern = /\r?\n[ \t]*\r?\n/y;

export const spacingWithLength = new Set([
  'hspace', 'hspace*', 'vspace', 'vspace*', 'addvspace', 'phantom', 'hphantom', 'vphantom'
]);
export const spacingWithoutLength = new Set([
  'hfill', 'hfil', 'vfill', 'vfil', 'hss', 'vss', 'filbreak',
  'smallskip', 'medskip', 'bigskip', 'quad', 'qquad', 'enspace', 'enskip',
  'thinspace', 'negthinspace', 'medspace', 'thickspace', 'negmedspace', 'negthickspace',
  'nointerlineskip', 'offinterlineskip', 'strut', 'mathstrut', 'bigstrut',
  'leavevmode', 'ignorespaces', 'ignorespacesafterend', 'relax', 'protect', 'unskip', 'null', 'empty',
  'nobreak', 'break', 'goodbreak', 'allowbreak', 'samepage', 'eject', 'supereject',
  'arraybackslash', 'qedhere', 'qed',
  '!', '/', '-', '@'
]);

/** TeX spacing/penalty primitives that take an unbraced glue, dimen, or integer argument (e.g. `\vskip 4pt`, `\kern -1pt`). */
export const texGlueSpacingCommands = new Set([
  'vskip', 'hskip', 'kern', 'mkern', 'penalty', 'prevdepth', 'hangindent', 'hangafter', 'looseness'
]);

/** Pure TeX dimen/skip/count/penalty registers that can take `=value` or `value` assignments. */
export const texRegisterCommands = new Set([
  'lineskiplimit', 'lineskip', 'baselineskip', 'parskip', 'parindent',
  'abovedisplayskip', 'belowdisplayskip', 'abovedisplayshortskip', 'belowdisplayshortskip',
  'topskip', 'jot', 'tabcolsep', 'arraycolsep', 'fboxsep', 'fboxrule',
  'hfuzz', 'vfuzz', 'overfullrule', 'tolerance', 'hbadness', 'vbadness',
  'widowpenalty', 'clubpenalty', 'displaywidowpenalty', 'predisplaypenalty', 'postdisplaypenalty',
  'interlinepenalty', 'brokenpenalty', 'spaceskip', 'xspaceskip',
  'thinmuskip', 'medmuskip', 'thickmuskip', 'leftskip', 'rightskip', 'parfillskip',
  'emergencystretch', 'maxdepth', 'mathsurround', 'columnsep', 'columnseprule',
  'itemsep', 'parsep', 'topsep', 'partopsep', 'labelsep', 'labelwidth', 'leftmargin', 'rightmargin'
]);

/** Layout / typography declaration commands that emit no visible text in the body. */
export const layoutDeclarationCommands = new Map<string, number>([
  ['fontsize', 2],
  ['selectfont', 0],
  ['linespread', 1],
  ['setstretch', 1],
  ['setlength', 2],
  ['addtolength', 2],
  ['settowidth', 2],
  ['settoheight', 2],
  ['settodepth', 2],
  ['everymath', 1],
  ['everydisplay', 1],
  ['allowdisplaybreaks', 0],
  ['pagestyle', 1],
  ['thispagestyle', 1],
  ['fancyhf', 1],
  ['fancyhead', 1],
  ['fancyfoot', 1],
  ['lhead', 1],
  ['chead', 1],
  ['rhead', 1],
  ['lfoot', 1],
  ['cfoot', 1],
  ['rfoot', 1],
  ['firstpageheader', 3],
  ['runningheader', 3],
  ['firstpagefooter', 3],
  ['runningfooter', 3],
  ['extraheadheight', 1],
  ['extrafootheight', 1],
  ['geometry', 1],
  ['newgeometry', 1],
  ['restoregeometry', 0],
  ['definecolor', 3],
  ['colorlet', 2],
  ['tikzset', 1],
  ['pgfplotsset', 1],
  ['setlist', 1],
  ['captionsetup', 1],
  ['hypersetup', 1],
  ['markboth', 2],
  ['markright', 1],
  ['selectlanguage', 1],
  ['raggedbottom', 0],
  ['flushbottom', 0],
  ['onehalfspacing', 0],
  ['doublespacing', 0],
  ['singlespacing', 0],
  ['frenchspacing', 0],
  ['nonfrenchspacing', 0],
  ['sloppy', 0],
  ['fussy', 0],
  ['Opensolutionfile', 1],
  ['Closesolutionfile', 1],
  ['printanswers', 0],
  ['noprintanswers', 0],
  ['pointsinmargin', 0],
  ['pointsinrightmargin', 0],
  ['nopointsinmargin', 0],
  ['boxedpoints', 0],
  ['droppoints', 0],
  ['droptotalpoints', 0],
  ['makeatletter', 0],
  ['makeatother', 0],
  ['setcounter', 2],
  ['addtocounter', 2],
  ['stepcounter', 1],
  ['refstepcounter', 1]
]);

/** Inline formatting / declaration commands that produce no visible text when used inline. */
export const inlineDeclarationCommands = new Map<string, number>([
  ['noindent', 0],
  ['indent', 0],
  ['centering', 0],
  ['raggedright', 0],
  ['raggedleft', 0],
  ['displaystyle', 0],
  ['textstyle', 0],
  ['scriptstyle', 0],
  ['scriptscriptstyle', 0],
  ['normalfont', 0],
  ['normalcolor', 0],
  ['selectfont', 0],
  ['fontsize', 2],
  ['linespread', 1],
  ['setstretch', 1],
  ['tiny', 0],
  ['scriptsize', 0],
  ['footnotesize', 0],
  ['small', 0],
  ['normalsize', 0],
  ['large', 0],
  ['Large', 0],
  ['LARGE', 0],
  ['huge', 0],
  ['Huge', 0],
  ['bfseries', 0],
  ['mdseries', 0],
  ['itshape', 0],
  ['upshape', 0],
  ['slshape', 0],
  ['scshape', 0],
  ['sffamily', 0],
  ['rmfamily', 0],
  ['ttfamily', 0],
  ['bf', 0],
  ['it', 0],
  ['em', 0],
  ['rm', 0],
  ['sf', 0],
  ['tt', 0],
  ['sc', 0],
  ['sl', 0],
  ['color', 1],
  ['nolinebreak', 0],
  ['nopagebreak', 0],
  ['pagebreak', 0],
  ['suppressfloats', 0],
  ['FloatBarrier', 0],
  ['phantomsection', 0],
  ['index', 1],
  ['allowdisplaybreaks', 0]
]);

const texDimenAtom = String.raw`(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[ \t]*(?:(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex|mu|fil{1,3})(?![a-zA-Z])|\\[a-zA-Z@]+))?|[+-]?\\(?:baselineskip|parskip|parindent|linewidth|textwidth|columnwidth|smallskipamount|medskipamount|bigskipamount|fill|z@)(?![a-zA-Z@]))`;
const texGlueValuePattern = new RegExp(
  String.raw`[ \t]*=?[ \t]*${texDimenAtom}(?:[ \t]+(?:plus|minus)[ \t]+${texDimenAtom})*`,
  'y'
);

export function escaped(source: string, at: number): boolean {
  let count = 0;
  while (at > 0 && source[--at] === '\\') count++;
  return count % 2 === 1;
}

export function skipHorizontalSpace(source: string, at: number, limit = source.length): number {
  while (at < limit && (source[at] === ' ' || source[at] === '\t')) at++;
  return at;
}

/**
 * Skip spaces, comments, and at most one line break (never crossing a blank line `\n\s*\n`).
 * Used between multi-line macro arguments such as `\Doc {A}\n{B}\n{C}\n{D}`.
 */
export function skipArgGap(source: string, at: number, limit = source.length): number {
  let cursor = at;
  let sawBlankLine = false;
  while (cursor < limit && !sawBlankLine) {
    const ch = source[cursor]!;
    if (ch === ' ' || ch === '\t') {
      cursor++;
      continue;
    }
    if (ch === '%') {
      const nl = source.indexOf('\n', cursor);
      if (nl < 0 || nl >= limit) return limit;
      cursor = nl + 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      const next = ch === '\r' && source[cursor + 1] === '\n' ? cursor + 2 : cursor + 1;
      const afterIndent = skipHorizontalSpace(source, next, limit);
      if (afterIndent < limit && (source[afterIndent] === '\r' || source[afterIndent] === '\n')) {
        sawBlankLine = true;
        break;
      }
      cursor = afterIndent;
      continue;
    }
    break;
  }
  return cursor;
}

export function isNewLineStart(source: string, from: number, at: number): boolean {
  let cursor = at - 1;
  while (cursor >= from && (source[cursor] === ' ' || source[cursor] === '\t')) cursor--;
  return cursor >= from && (source[cursor] === '\n' || source[cursor] === '\r');
}

/** Returns the position after a balanced group, skipping escaped braces and comments. */
export function groupEnd(source: string, at: number, open = '{', close = '}', limit = source.length): number | null {
  if (at >= limit || source[at] !== open) return null;
  let depth = 1;
  for (let index = at + 1; index < limit; index++) {
    if (source[index] === '%' && !escaped(source, index)) {
      const newline = source.indexOf('\n', index);
      if (newline < 0 || newline >= limit) return null;
      index = newline;
      continue;
    }
    if (escaped(source, index)) continue;
    if (source[index] === open) depth++;
    if (source[index] === close && --depth === 0) return index + 1;
  }
  return null;
}

export function commandAt(source: string, at: number, limit = source.length): {name: string; end: number} | null {
  if (at >= limit || source[at] !== '\\') return null;
  commandPattern.lastIndex = at;
  const match = commandPattern.exec(source);
  return match && commandPattern.lastIndex <= limit ? {name: match[1]!, end: commandPattern.lastIndex} : null;
}

/** Matches `\lineskiplimit=1bp`, `\lineskip=2.5bp`, `\parskip 3pt plus 1pt`, etc. */
export function texRegisterAssignmentEnd(source: string, command: {name: string; end: number}, limit = source.length): number | null {
  if (!texRegisterCommands.has(command.name)) return null;
  texGlueValuePattern.lastIndex = command.end;
  const match = texGlueValuePattern.exec(source);
  if (!match || match[0].trim().length === 0 || texGlueValuePattern.lastIndex > limit) return null;
  return texGlueValuePattern.lastIndex;
}

/** Matches layout/inline declaration command with optional `[...]` and exact braced arg count. */
export function declarationCommandEnd(
  source: string,
  command: {name: string; end: number},
  table: ReadonlyMap<string, number>,
  limit = source.length
): number | null {
  const argCount = table.get(command.name);
  if (argCount === undefined) return null;
  let end = command.end;
  // Commands like \color[RGB]{0,0,0}, \allowdisplaybreaks[1], \Opensolutionfile{ans}[ans/ans1]
  const optStart = skipHorizontalSpace(source, end, limit);
  if (optStart < limit && source[optStart] === '[') {
    const optEnd = groupEnd(source, optStart, '[', ']', limit);
    if (optEnd !== null && !/(?:\r?\n[ \t]*\r?\n|\\(?:begin|end)\{)/.test(source.slice(optStart + 1, optEnd - 1))) {
      end = optEnd;
    }
  }
  for (let i = 0; i < argCount; i++) {
    const start = skipHorizontalSpace(source, end, limit);
    const next = groupEnd(source, start, '{', '}', limit);
    if (next === null || next > limit) return null;
    end = next;
  }
  if (command.name === 'Opensolutionfile') {
    const trailingOpt = skipHorizontalSpace(source, end, limit);
    if (trailingOpt < limit && source[trailingOpt] === '[') {
      const optEnd = groupEnd(source, trailingOpt, '[', ']', limit);
      if (optEnd !== null) end = optEnd;
    }
  }
  return end;
}

export function argumentsEnd(source: string, at: number, limit = source.length, allowBrace = true): number {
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

const zeroArgNoBraceCommands = new Set(['par', 'newline', 'dotfill', 'hrulefill', 'cr', 'tabularnewline']);
const optionalOnlyCommands = new Set(['linebreak', 'nolinebreak', 'pagebreak', 'nopagebreak', 'tabularnewline']);
const hruleSpecPattern = /[ \t]*(?:width|height|depth)[ \t]*=?[ \t]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)[ \t]*(?:pt|pc|in|bp|cm|mm|dd|cc|sp|em|ex)(?![a-zA-Z])/y;

/** Matches `\hrule` with optional `width`/`height`/`depth` TeX rule specifiers. */
export function hruleCommandEnd(source: string, command: {name: string; end: number}, limit = source.length): number | null {
  if (command.name !== 'hrule') return null;
  let end = command.end;
  while (end < limit) {
    hruleSpecPattern.lastIndex = end;
    const match = hruleSpecPattern.exec(source);
    if (!match || hruleSpecPattern.lastIndex > limit) break;
    end = hruleSpecPattern.lastIndex;
  }
  return end;
}

export function inlineSpacingEnd(source: string, command: {name: string; end: number}, limit = source.length): number | null {
  if (spacingWithoutLength.has(command.name)) return command.end;
  if (texGlueSpacingCommands.has(command.name)) {
    texGlueValuePattern.lastIndex = command.end;
    const match = texGlueValuePattern.exec(source);
    if (match && match[0].trim().length > 0 && texGlueValuePattern.lastIndex <= limit) {
      return texGlueValuePattern.lastIndex;
    }
    return null;
  }
  if (!spacingWithLength.has(command.name)) return null;
  return groupEnd(source, skipHorizontalSpace(source, command.end, limit), '{', '}', limit);
}

export function inlineCommandEnd(source: string, command: {name: string; end: number}, limit = source.length): number {
  const spacingEnd = inlineSpacingEnd(source, command, limit);
  if (spacingEnd !== null) return spacingEnd;
  const regEnd = texRegisterAssignmentEnd(source, command, limit);
  if (regEnd !== null) return regEnd;
  const hruleEnd = hruleCommandEnd(source, command, limit);
  if (hruleEnd !== null) return hruleEnd;
  if (optionalOnlyCommands.has(command.name)) return argumentsEnd(source, command.end, limit, false);
  if (zeroArgNoBraceCommands.has(command.name)) return command.end;
  if (/^verb\*?$/.test(command.name)) {
    const delimiter = command.end < limit ? source[command.end] : undefined;
    const close = delimiter ? source.indexOf(delimiter, command.end + 1) : -1;
    return close < 0 || close >= limit ? limit : close + 1;
  }
  if (command.name === '\\') {
    const afterStar = command.end < limit && source[command.end] === '*' ? command.end + 1 : command.end;
    return argumentsEnd(source, afterStar, limit, false);
  }
  if (!/^[a-zA-Z@]+\*?$/.test(command.name)) return command.end;
  return argumentsEnd(source, command.end, limit);
}

export function mathEnd(source: string, at: number, limit = source.length): number {
  const delimiter = source.startsWith('$$', at) ? '$$' : source.startsWith('\\[', at) ? '\\]' : source.startsWith('\\(', at) ? '\\)' : '$';
  const openingLength = delimiter.length;
  for (let index = at + openingLength; index < limit; index++) {
    if (source[index] === '%' && !escaped(source, index)) {
      const newline = source.indexOf('\n', index);
      if (newline < 0 || newline >= limit) return limit;
      index = newline;
      continue;
    }
    if (source.startsWith(delimiter, index) && index + delimiter.length <= limit && !escaped(source, index)) {
      return index + delimiter.length;
    }
  }
  return limit;
}

export function environmentEnd(
  source: string,
  at: number,
  depth = 0,
  limit = source.length
): {end: number; name: string; innerFrom: number; innerTo: number; closed: boolean} | null {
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
    if (source[index] === '%' && !escaped(source, index)) {
      const newline = source.indexOf('\n', index);
      index = newline < 0 || newline >= limit ? limit : newline + 1;
      continue;
    }
    if (source[index] === '$' || source.startsWith('\\(', index) || source.startsWith('\\[', index)) {
      index = mathEnd(source, index, limit);
      continue;
    }
    if (source[index] === '\\' && !escaped(source, index)) {
      beginOrEndEnvPattern.lastIndex = index;
      const token = beginOrEndEnvPattern.exec(source);
      if (token && beginOrEndEnvPattern.lastIndex <= limit) {
        if (token[1] === 'begin') {
          const nested = environmentEnd(source, index, depth + 1, limit);
          if (!nested?.closed) return {name, innerFrom, innerTo: limit, end: limit, closed: false};
          index = nested.end;
          continue;
        }
        if (token[2] !== name) return {name, innerFrom, innerTo: limit, end: limit, closed: false};
        return {name, innerFrom, innerTo: index, end: beginOrEndEnvPattern.lastIndex, closed: true};
      }
      const command = commandAt(source, index, limit);
      if (command?.name === 'verb' || command?.name === 'verb*') {
        const delimiter = command.end < limit ? source[command.end] : undefined;
        const end = delimiter ? source.indexOf(delimiter, command.end + 1) : -1;
        index = end < 0 || end >= limit ? limit : end + 1;
        continue;
      }
      if (command) {
        index = inlineCommandEnd(source, command, limit);
        continue;
      }
    }
    index++;
  }
  return {name, innerFrom, innerTo: limit, end: limit, closed: false};
}
