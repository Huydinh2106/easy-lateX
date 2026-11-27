import { describe, expect, it } from 'vitest';
import { parseVisualDocument } from '../src/parser/visualDocument';
import { moveVisualBlock, planVisualMove } from '../src/parser/visualOrder';

describe('moving visual blocks', () => {
  it('moves a heading, its label, nested sections and tables as one source range', () => {
    const first = String.raw`\section[Short]{First}
\label{sec:first}
First body.

\subsection{Nested}
\begin{table}
\caption{Example}
\label{tab:example}
\end{table}`;
    const second = String.raw`\section{Second}
Second body.`;
    const input = '\\begin{document}\r\n' + `${first}\n\n${second}\n`.replace(/\n/g, '\r\n') + '\\end{document}\r\n';
    const model = parseVisualDocument(input);
    const move = planVisualMove(input, model, 0)!;
    const drop = move.drops.find(candidate => candidate.side === 'after' && candidate.index === model.blocks.length - 1)!;
    const result = moveVisualBlock(input, move, drop)!;
    expect(result.source).toBe('\\begin{document}\r\n' + `${second}\n\n${first}\n`.replace(/\n/g, '\r\n') + '\\end{document}\r\n');
    expect(result.source.slice(result.offset)).toMatch(/^\\section\[Short\]/);
  });

  it('does not move a subsection across parents or drop a paragraph inside an environment', () => {
    const input = String.raw`\section{One}
\subsection{First}
Text.

\begin{quote}
Quoting.
\end{quote}

\section{Two}
\subsection{Second}
Second text.`;
    const model = parseVisualDocument(input);
    expect(planVisualMove(input, model, 1)).toBeNull();
    const paragraph = planVisualMove(input, model, 2)!;
    expect(paragraph.drops.every(drop => model.blocks[drop.index]?.container === undefined)).toBe(true);
    const drop = paragraph.drops.find(candidate => candidate.index === 5 && candidate.side === 'after')!;
    expect(moveVisualBlock(input, paragraph, drop)?.source).toContain('\\subsection{Second}\n\nText.\n\nSecond text.');
  });

  it('moves a full table with its caption and a following label and leaves other content intact', () => {
    const table = String.raw`\begin{table}[ht]
\caption{Bảng thử nghiệm}
\begin{tabular}{c}A\\B\end{tabular}
\end{table}
\label{tab:demo}`;
    const input = `Start.\n\nAnother paragraph.\n\n${table}\n\nSee \\ref{tab:demo}.\n`;
    const model = parseVisualDocument(input);
    expect(model.blocks[2]?.caption).toBe('Bảng thử nghiệm');
    const move = planVisualMove(input, model, 2)!;
    const drop = move.drops.find(candidate => candidate.index === 1 && candidate.side === 'before')!;
    expect(moveVisualBlock(input, move, drop)?.source).toBe(`Start.\n\n${table}\n\nAnother paragraph.\n\nSee \\ref{tab:demo}.\n`);
  });
});
