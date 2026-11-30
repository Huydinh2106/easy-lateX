import { describe, expect, it } from "vitest";
import { computeUnifiedDiff, formatUnifiedDiff } from "../src";

describe("unifiedDiff", () => {
  it("computes localized hunks, line counts, and formatted unified diff for modified files", () => {
    const before = [
      "\\section{Giới thiệu}",
      "Dòng 2",
      "Dòng 3",
      "Dòng cũ cần sửa",
      "Dòng 5",
      "Dòng 6"
    ].join("\n") + "\n";

    const after = [
      "\\section{Giới thiệu}",
      "Dòng 2",
      "Dòng 3",
      "Dòng mới đã rút gọn",
      "Dòng bổ sung",
      "Dòng 5",
      "Dòng 6"
    ].join("\n") + "\n";

    const diff = computeUnifiedDiff("main.tex", before, after, { contextLines: 1 });
    expect(diff.kind).toBe("modified");
    expect(diff.addedLines).toBe(2);
    expect(diff.removedLines).toBe(1);
    expect(diff.hunks).toHaveLength(1);
    expect(diff.hunks[0]!.lines.map(l => `${l.type}:${l.content}`)).toEqual([
      "context:Dòng 3",
      "remove:Dòng cũ cần sửa",
      "add:Dòng mới đã rút gọn",
      "add:Dòng bổ sung",
      "context:Dòng 5"
    ]);

    const formatted = formatUnifiedDiff(diff);
    expect(formatted).toContain("--- a/main.tex");
    expect(formatted).toContain("+++ b/main.tex");
    expect(formatted).toContain("-Dòng cũ cần sửa");
    expect(formatted).toContain("+Dòng mới đã rút gọn");
  });

  it("handles file creation, deletion, and identical content cleanly", () => {
    const created = computeUnifiedDiff("sections/ch1.tex", null, "\\section{Một}\nNội dung\n");
    expect(created.kind).toBe("created");
    expect(created.addedLines).toBe(2);
    expect(created.removedLines).toBe(0);

    const deleted = computeUnifiedDiff("sections/old.tex", "A\nB\nC\n", null);
    expect(deleted.kind).toBe("deleted");
    expect(deleted.addedLines).toBe(0);
    expect(deleted.removedLines).toBe(3);

    const unchanged = computeUnifiedDiff("main.tex", "same\n", "same\n");
    expect(unchanged.hunks).toEqual([]);
    expect(unchanged.addedLines).toBe(0);
    expect(unchanged.removedLines).toBe(0);
  });
});
