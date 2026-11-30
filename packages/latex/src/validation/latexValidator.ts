export type LatexValidationIssueKind =
  | "unclosed-env"
  | "unexpected-end"
  | "mismatched-env"
  | "unclosed-brace"
  | "unexpected-brace";

export interface LatexValidationIssue {
  kind: LatexValidationIssueKind;
  message: string;
  line: number;
  column: number;
  envName?: string | undefined;
  expectedEnv?: string | undefined;
}

export interface LatexValidationResult {
  valid: boolean;
  issues: LatexValidationIssue[];
}

const VERBATIM_ENVIRONMENTS = new Set(["verbatim", "verbatim*", "lstlisting", "minted", "comment"]);
const MAX_ISSUES = 30;

function isEscaped(source: string, index: number): boolean {
  let slashes = 0;
  for (let cursor = index - 1; cursor >= 0 && source[cursor] === "\\"; cursor -= 1) {
    slashes += 1;
  }
  return slashes % 2 === 1;
}

function advancePosition(text: string, start: number, end: number, state: { line: number; column: number }): void {
  for (let index = start; index < end; index += 1) {
    if (text[index] === "\n") {
      state.line += 1;
      state.column = 1;
    } else {
      state.column += 1;
    }
  }
}

/**
 * Fast (<5ms) static balance validator for LaTeX environments (`\begin{...}` / `\end{...}`)
 * and curly braces (`{` / `}`), ignoring comments, verbatim environments, and `\verb`.
 */
export function validateLatexStructure(source: string): LatexValidationResult {
  const issues: LatexValidationIssue[] = [];
  const envStack: Array<{ name: string; line: number; column: number }> = [];
  const braceStack: Array<{ line: number; column: number }> = [];
  const pos = { line: 1, column: 1 };

  const pushIssue = (issue: LatexValidationIssue): void => {
    if (issues.length < MAX_ISSUES) issues.push(issue);
  };

  let index = 0;
  const length = source.length;

  while (index < length) {
    const ch = source[index] ?? "";

    // Comment to end of line
    if (ch === "%" && !isEscaped(source, index)) {
      const nextNewline = source.indexOf("\n", index + 1);
      if (nextNewline === -1) break;
      advancePosition(source, index, nextNewline + 1, pos);
      index = nextNewline + 1;
      continue;
    }

    // Backslash command checks
    if (ch === "\\" && !isEscaped(source, index)) {
      // Inline \verb|...| or \verb*|...|
      if (source.startsWith("\\verb", index)) {
        const afterVerb = index + 5;
        const nextChar = source[afterVerb];
        const isStarred = nextChar === "*";
        const delimIndex = isStarred ? afterVerb + 1 : afterVerb;
        const delim = source[delimIndex];
        // Ensure it's \verb followed by a non-letter delimiter (not \verbatim etc.)
        if (delim && !/[a-zA-Z]/.test(delim) && delim !== "\n" && delim !== "\r") {
          const closing = source.indexOf(delim, delimIndex + 1);
          const lineEnd = source.indexOf("\n", delimIndex + 1);
          const stop = closing !== -1 && (lineEnd === -1 || closing < lineEnd)
            ? closing + 1
            : lineEnd !== -1
              ? lineEnd + 1
              : length;
          advancePosition(source, index, stop, pos);
          index = stop;
          continue;
        }
      }

      // \begin{env}
      if (source.startsWith("\\begin", index)) {
        const after = source.slice(index + 6);
        const match = /^\s*\{([a-zA-Z0-9*._-]+)\}/.exec(after);
        if (match) {
          const envName = match[1]!;
          const envLine = pos.line;
          const envColumn = pos.column;
          const consumed = 6 + match[0].length;
          advancePosition(source, index, index + consumed, pos);
          index += consumed;

          if (VERBATIM_ENVIRONMENTS.has(envName)) {
            const endToken = `\\end{${envName}}`;
            const endIndex = source.indexOf(endToken, index);
            if (endIndex === -1) {
              pushIssue({
                kind: "unclosed-env",
                envName,
                line: envLine,
                column: envColumn,
                message: `Unclosed environment \\begin{${envName}}`
              });
              break;
            }
            advancePosition(source, index, endIndex + endToken.length, pos);
            index = endIndex + endToken.length;
            continue;
          }

          envStack.push({ name: envName, line: envLine, column: envColumn });
          continue;
        }
      }

      // \end{env}
      if (source.startsWith("\\end", index)) {
        const after = source.slice(index + 4);
        const match = /^\s*\{([a-zA-Z0-9*._-]+)\}/.exec(after);
        if (match) {
          const envName = match[1]!;
          const envLine = pos.line;
          const envColumn = pos.column;
          const consumed = 4 + match[0].length;
          advancePosition(source, index, index + consumed, pos);
          index += consumed;

          const top = envStack[envStack.length - 1];
          if (!top) {
            pushIssue({
              kind: "unexpected-end",
              envName,
              line: envLine,
              column: envColumn,
              message: `Unexpected \\end{${envName}} with no matching \\begin{${envName}}`
            });
          } else if (top.name === envName) {
            envStack.pop();
          } else {
            // Check if it matches a deeper open environment so we can recover cleanly.
            let foundIndex = -1;
            for (let stackIdx = envStack.length - 2; stackIdx >= 0; stackIdx -= 1) {
              if (envStack[stackIdx]?.name === envName) {
                foundIndex = stackIdx;
                break;
              }
            }
            pushIssue({
              kind: "mismatched-env",
              envName,
              expectedEnv: top.name,
              line: envLine,
              column: envColumn,
              message: `Mismatched \\end{${envName}}; expected \\end{${top.name}}`
            });
            if (foundIndex !== -1) {
              envStack.splice(foundIndex);
            }
          }
          continue;
        }
      }
    }

    // Curly braces (skip escaped \{ and \})
    if (ch === "{" && !isEscaped(source, index)) {
      braceStack.push({ line: pos.line, column: pos.column });
    } else if (ch === "}" && !isEscaped(source, index)) {
      if (braceStack.length === 0) {
        pushIssue({
          kind: "unexpected-brace",
          line: pos.line,
          column: pos.column,
          message: "Unexpected closing brace '}'"
        });
      } else {
        braceStack.pop();
      }
    }

    if (ch === "\n") {
      pos.line += 1;
      pos.column = 1;
    } else {
      pos.column += 1;
    }
    index += 1;
  }

  for (let stackIdx = envStack.length - 1; stackIdx >= 0; stackIdx -= 1) {
    const unclosed = envStack[stackIdx]!;
    pushIssue({
      kind: "unclosed-env",
      envName: unclosed.name,
      line: unclosed.line,
      column: unclosed.column,
      message: `Unclosed environment \\begin{${unclosed.name}}`
    });
  }

  for (let stackIdx = braceStack.length - 1; stackIdx >= 0; stackIdx -= 1) {
    const unclosed = braceStack[stackIdx]!;
    pushIssue({
      kind: "unclosed-brace",
      line: unclosed.line,
      column: unclosed.column,
      message: "Unclosed opening brace '{'"
    });
  }

  return {
    valid: issues.length === 0,
    issues
  };
}
