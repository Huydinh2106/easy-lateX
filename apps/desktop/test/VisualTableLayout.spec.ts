import { describe, expect, it } from 'vitest';
import { parseVisualTable } from '../src/renderer/features/editor/visual/tableLayout';

describe('visual LaTeX table layout', () => {
  it('keeps booktabs rules, alignment and cell ranges separate from the caption and row commands', () => {
    const source = String.raw`\begin{table}[htbp]
  \centering
  \caption{Kết quả}
  \label{tab:test}
  \begin{tabular}{lrr}
    \toprule
    Phương án & Mẫu A & Mẫu B \\[2pt]
    \midrule
    Phát triển \& thử & 9.2 & 9.4 \\
    \bottomrule
  \end{tabular}
\end{table}`;
    const table = parseVisualTable(source)!;
    expect(table.columns.map(column => column.align)).toEqual(['left', 'right', 'right']);
    expect(table.rows.map(row => row.ruleBefore)).toEqual(['heavy', 'middle']);
    expect(table.headerRows).toBe(1);
    expect(table.ruleAfter).toBe('heavy');
    expect(table.centered).toBe(true);
    const cell = table.rows[1]!.cells[0]!;
    expect(source.slice(cell.from, cell.to)).toBe('Phát triển \\& thử');
    expect(source.slice(0, cell.from) + 'Đã sửa' + source.slice(cell.to)).toBe(source.replace('Phát triển \\& thử', 'Đã sửa'));
  });

  it('supports an empty cell, vertical rules, merged columns, and a protected formula', () => {
    const source = '\\begin{tabular}{|l|rr|}\n\\hline\n\\multicolumn{2}{|c|}{Mẫu chung} & $x^2$ \\\\\nLớp A & & 10\n\\end{tabular}';
    const table = parseVisualTable(source)!;
    const merged = table.rows[0]!.cells[0]!;
    expect(merged).toMatchObject({span: 2, align: 'center', lineBefore: true, lineAfter: true, editable: true});
    expect(source.slice(merged.from, merged.to)).toBe('Mẫu chung');
    expect(table.rows[0]!.cells[1]).toMatchObject({column: 2, editable: false});
    const empty = table.rows[1]!.cells[1]!;
    expect(empty.from).toBe(empty.to);
    expect(empty.editable).toBe(true);
  });

  it('leaves unfamiliar preambles and nested tables in the Code fallback', () => {
    expect(parseVisualTable('\\begin{tabular}{lS}\nA & B\\end{tabular}')).toBeNull();
    expect(parseVisualTable('\\begin{tabular}{l}\\begin{tabular}{l}A\\end{tabular}\\end{tabular}')).toBeNull();
  });

  it('ignores commented math delimiters inside multiline cell math', () => {
    const source = '\\begin{tabular}{ll}\n$x % $ note\n+ y$ & OK \\\\\n\\end{tabular}';
    const table = parseVisualTable(source)!;
    expect(table).not.toBeNull();
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0]!.cells[0]!.editable).toBe(false);
    expect(table.rows[0]!.cells[1]!.editable).toBe(true);
  });

  it('keeps cells editable when escaped symbols or macros are followed by unmatched brackets', () => {
    const source = '\\begin{tabular}{ll}\n50\\% [0, 1) & A \\& [0, 1) \\\\\n\\alpha [0, 1) & x] \\\\\n\\end{tabular}';
    const table = parseVisualTable(source)!;
    expect(table).not.toBeNull();
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]!.cells[0]!.editable).toBe(true);
    expect(table.rows[0]!.cells[1]!.editable).toBe(true);
    expect(source.slice(table.rows[0]!.cells[0]!.from, table.rows[0]!.cells[0]!.to)).toBe('50\\% [0, 1)');
  });

  it('expands *{N}{spec} repeated column specs commonly used in math exam tables', () => {
    const source = '\\begin{center}\n\\begin{tabular}{|c|*{4}{c|}}\n\\hline\nNhóm & A & B & C & D \\\\\n\\hline\n\\end{tabular}\n\\end{center}';
    const table = parseVisualTable(source)!;
    expect(table).not.toBeNull();
    expect(table.centered).toBe(true);
    expect(table.columns).toHaveLength(5);
    expect(table.columns.map(c => c.align)).toEqual(['center', 'center', 'center', 'center', 'center']);
    expect(table.rows[0]!.cells[4]!.lineAfter).toBe(true);
  });
});
