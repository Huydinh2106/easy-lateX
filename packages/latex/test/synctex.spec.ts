import { describe, expect, it } from "vitest";
import { computeSourceLineSpans, forwardSearch, inverseSearch, parseSyncTeX } from "../src/synctex/synctexParser";

const sampleSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Input:2:/workspace/chapters/intro.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
!100
{1
[1,1:6578176,6578176:26312704,65781760,0
(1,5:6578176,13156352:13156352,657817,131563
h1,5:6578176,13156352:6578176,657817,131563
k1,5:13156352,=:65781
g1,5:13222133,=
)
(1,10:6578176,19734528:19734528,657817,131563
h1,10:6578176,19734528:13156352,657817,131563
)
]
}1
{2
(2,15:6578176,13156352:13156352,657817,131563
h2,15:6578176,13156352:6578176,657817,131563
)
}2
Postamble:
Count:2
!200
Post Scriptum:
`;

describe("SyncTeX parser", () => {
  it("parses preamble, inputs, and sheet records", () => {
    const data = parseSyncTeX(sampleSyncTeX);
    expect(data.version).toBe(1);
    expect(data.files.get(1)).toBe("/workspace/main.tex");
    expect(data.files.get(2)).toBe("/workspace/chapters/intro.tex");
    expect(data.records.length).toBeGreaterThan(0);
    expect(data.records.some((r) => r.page === 1 && r.line === 5)).toBe(true);
    expect(data.records.some((r) => r.page === 2 && r.line === 15)).toBe(true);
  });

  it("parses Input: records that appear dynamically inside the Content: section", () => {
    const contentWithDynamicInput = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h1,1:6578176,6578176:6578176,657817,0
}1
Input:2:/workspace/./chapters/c1/intro.tex
{2
h2,10:6578176,6578176:6578176,657817,0
}2
Postamble:
Count:2
Post Scriptum:
`;
    const data = parseSyncTeX(contentWithDynamicInput);
    expect(data.files.get(2)).toBe("/workspace/./chapters/c1/intro.tex");
    const inv = inverseSearch(data, 2, 100, 100);
    expect(inv.available).toBe(true);
    expect(inv.file).toBe("chapters/c1/intro.tex");
    expect(inv.line).toBe(10);
  });

  describe("forward search (TeX -> PDF)", () => {
    it("locates line 5 in main.tex on page 1", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = forwardSearch(data, "main.tex", 5);
      expect(result.available).toBe(true);
      expect(result.page).toBe(1);
      expect(result.x).toBe(100);
      expect(result.y).toBe(190);
    });

    it("locates line 15 in chapters/intro.tex on page 2", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = forwardSearch(data, "chapters/intro.tex", 15);
      expect(result.available).toBe(true);
      expect(result.page).toBe(2);
      expect(result.x).toBe(100);
      expect(result.y).toBe(190);
    });

    it("falls back to closest line when exact line is not typeset", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      // Line 6 does not exist; line 5 is the closest
      const result = forwardSearch(data, "main.tex", 6);
      expect(result.available).toBe(true);
      expect(result.page).toBe(1);
      expect(result.y).toBe(190);
    });

    it("returns reason when file is not in synctex data", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = forwardSearch(data, "nonexistent.tex", 1);
      expect(result.available).toBe(false);
      expect(result.reason).toContain("not found");
    });

    it("avoids container vboxes when column is provided but SyncTeX omits column numbers", () => {
      const titlePageSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
[1,9:4736286,49235230:27590656,44498944,0
(1,9:6767902,6833438:25559040,0,0
h1,9:6767902,6833438:25559040,0,0
)
(1,9:6767902,23166700:25559040,1200000,260000
x1,9:14728000,23166700
)
]
}1
Postamble:
`;
      const data = parseSyncTeX(titlePageSyncTeX);
      const result = forwardSearch(data, "main.tex", 9, 1);
      expect(result.available).toBe(true);
      expect(result.page).toBe(1);
      expect(result.x).toBe(103);
      expect(result.y).toBe(334);
    });

    it("ignores previous-page shipout chrome from \\chapter and lands on the actual chapter page", () => {
      const chapterSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Input:2:/workspace/./chapters/ch1.tex
Input:3:/output/main.toc
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{2
[2,1:4736286,49235230:27590656,44498944,0
[2,1:6767902,49235230:25559040,43188224,0
(2,1:6767902,6833438:25559040,0,0
)
[2,1:6767902,47269150:25559040,38797312,0
(3,1:6767902,19000000:25559040,657817,131563
x3,1:8000000,19000000
)
]
(2,1:6767902,49235230:25559040,504504,0
x2,1:19739887,49235230
)
]
]
}2
{3
[1,14:4736286,49235230:27590656,44498944,0
(2,1:6767902,14501150:25559040,1212640,316971
x2,1:12982801,14501150
)
]
}3
Postamble:
`;
      const data = parseSyncTeX(chapterSyncTeX);
      const result = forwardSearch(data, "chapters/ch1.tex", 1, 10);
      expect(result.available).toBe(true);
      expect(result.page).toBe(3);
      expect(result.x).toBe(103);
      expect(result.y).toBe(202);
    });

    it("ignores closing hboxes and trailing glue attributed to the next \\item or table row", () => {
      const listSyncTeX = `SyncTeX Version:1
Input:1:/workspace/chapters/ch1.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{3
(1,13:8687573,33128000:23632418,657817,131563
x1,12:10168000,33128000
x1,12:12000000,33128000
k1,13:32319991,33128000:1795000
g1,13:32319991,33128000
)
(1,14:8687573,34730000:23632418,657817,131563
x1,13:10168000,34730000
x1,13:14000000,34730000
g1,14:32319991,34730000
)
}3
Postamble:
`;
      const data = parseSyncTeX(listSyncTeX);
      const item2 = forwardSearch(data, "chapters/ch1.tex", 13, 9);
      expect(item2.available).toBe(true);
      expect(item2.page).toBe(3);
      expect(item2.y).toBe(520);
    });

    it("maps columns proportionally across wrapped PDF lines on a long single-line paragraph", () => {
      const sp = 65781.76;
      const longParaSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(1,6:${Math.round(100 * sp)},${Math.round(200 * sp)}:${Math.round(380 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
x1,5:${Math.round(120 * sp)},${Math.round(200 * sp)}
x1,5:${Math.round(250 * sp)},${Math.round(200 * sp)}
x1,5:${Math.round(400 * sp)},${Math.round(200 * sp)}
)
(1,6:${Math.round(100 * sp)},${Math.round(220 * sp)}:${Math.round(380 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
x1,5:${Math.round(120 * sp)},${Math.round(220 * sp)}
x1,5:${Math.round(250 * sp)},${Math.round(220 * sp)}
x1,5:${Math.round(400 * sp)},${Math.round(220 * sp)}
)
(1,6:${Math.round(100 * sp)},${Math.round(240 * sp)}:${Math.round(380 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
x1,5:${Math.round(120 * sp)},${Math.round(240 * sp)}
x1,5:${Math.round(250 * sp)},${Math.round(240 * sp)}
x1,5:${Math.round(400 * sp)},${Math.round(240 * sp)}
)
}1
Postamble:
`;
      const data = parseSyncTeX(longParaSyncTeX);
      const sourceLine = "a".repeat(300);
      const [lineSpan] = computeSourceLineSpans(sourceLine);

      const start = forwardSearch(data, "main.tex", 5, 1, { lineSpan });
      const middle = forwardSearch(data, "main.tex", 5, 150, { lineSpan });
      const end = forwardSearch(data, "main.tex", 5, 295, { lineSpan });

      expect(start).toMatchObject({ available: true, page: 1, y: 192 });
      expect(middle).toMatchObject({ available: true, page: 1, y: 212 });
      expect(end).toMatchObject({ available: true, page: 1, y: 232 });
    });

    it("skips empty pre-display spacer boxes and guards LuaTeX sentinel rule dimensions", () => {
      const sp = 65781.76;
      const eqSyncTeX = `SyncTeX Version:1
Input:1:/workspace/././main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(1,10:${Math.round(100 * sp)},${Math.round(200 * sp)}:${Math.round(380 * sp)},0,0
h1,10:${Math.round(100 * sp)},${Math.round(200 * sp)}:${Math.round(18 * sp)},0,0
k1,10:${Math.round(480 * sp)},${Math.round(200 * sp)}:${Math.round(362 * sp)}
g1,10:${Math.round(480 * sp)},${Math.round(200 * sp)}
)
(1,12:${Math.round(220 * sp)},${Math.round(240 * sp)}:${Math.round(120 * sp)},${Math.round(12 * sp)},${Math.round(2 * sp)}
r1,12:${Math.round(220 * sp)},${Math.round(240 * sp)}:26214,-1073741824,-1073741824
x1,12:${Math.round(240 * sp)},${Math.round(240 * sp)}
)
}1
Postamble:
`;
      const data = parseSyncTeX(eqSyncTeX);
      const fromOpen = forwardSearch(data, "main.tex", 10, 1);
      expect(fromOpen).toMatchObject({ available: true, page: 1, x: 220, y: 228 });
      const rule = data.records.find((r) => r.type === "r")!;
      expect(rule.y).toBeGreaterThan(200);
      expect(rule.y).toBeLessThan(260);
    });

    it("maps XeLaTeX paragraphs containing inline math across all wrapped lines instead of trapping at the formula", () => {
      const sp = 65781.76;
      const xeMathParaSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
k1,5:${Math.round(140 * sp)},${Math.round(174 * sp)}:${Math.round(6 * sp)}
k1,5:${Math.round(300 * sp)},${Math.round(174 * sp)}:${Math.round(6 * sp)}
(1,5:${Math.round(360 * sp)},${Math.round(188 * sp)}:${Math.round(50 * sp)},${Math.round(9 * sp)},${Math.round(2 * sp)}
$1,5:${Math.round(366 * sp)},${Math.round(188 * sp)}
x1,5:${Math.round(380 * sp)},${Math.round(188 * sp)}
x1,5:${Math.round(410 * sp)},${Math.round(188 * sp)}
)
k1,5:${Math.round(140 * sp)},${Math.round(202 * sp)}:${Math.round(6 * sp)}
k1,5:${Math.round(280 * sp)},${Math.round(217 * sp)}:${Math.round(6 * sp)}
k1,5:${Math.round(200 * sp)},${Math.round(246 * sp)}:${Math.round(6 * sp)}
g1,5:${Math.round(205 * sp)},${Math.round(261 * sp)}
}1
Postamble:
`;
      const data = parseSyncTeX(xeMathParaSyncTeX);
      const sourceLine = "Trình bày bối cảnh. Công thức $E=mc^2$ ở dòng hai. " + "Nội dung tiếp theo rất dài. ".repeat(10);
      const [lineSpan] = computeSourceLineSpans(sourceLine);

      const start = forwardSearch(data, "main.tex", 5, 1, { lineSpan });
      const end = forwardSearch(data, "main.tex", 5, sourceLine.length - 5, { lineSpan });
      expect(start).toMatchObject({ available: true, page: 1, y: 166 });
      expect(end).toMatchObject({ available: true, page: 1, y: 253 });
    });

    it("ignores leading wrapped-line x artifacts on the previous \\item and lands on the next \\item", () => {
      const sp = 65781.76;
      const wrappedItemSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(1,21:${Math.round(132 * sp)},${Math.round(400 * sp)}:${Math.round(360 * sp)},${Math.round(8 * sp)},${Math.round(2 * sp)}
x1,21:${Math.round(155 * sp)},${Math.round(400 * sp)}
k1,20:${Math.round(160 * sp)},${Math.round(400 * sp)}:${Math.round(4 * sp)}
x1,20:${Math.round(220 * sp)},${Math.round(400 * sp)}
k1,21:${Math.round(492 * sp)},${Math.round(400 * sp)}:0
)
(1,22:${Math.round(132 * sp)},${Math.round(450 * sp)}:${Math.round(360 * sp)},${Math.round(8 * sp)},${Math.round(2 * sp)}
x1,21:${Math.round(135 * sp)},${Math.round(450 * sp)}
x1,21:${Math.round(210 * sp)},${Math.round(450 * sp)}
)
}1
Postamble:
`;
      const data = parseSyncTeX(wrappedItemSyncTeX);
      const item2 = forwardSearch(data, "main.tex", 21, 7);
      expect(item2).toMatchObject({ available: true, page: 1, y: 442 });
    });

    it("ignores centering fill kerns around a figure image so \\caption lands on the caption text", () => {
      const sp = 65781.76;
      const figCaptionSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Input:2:/usr/local/texlive/2026/texmf-dist/tex/latex/graphics/graphicx.sty
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{3
(1,16:${Math.round(103 * sp)},${Math.round(551 * sp)}:${Math.round(389 * sp)},${Math.round(113 * sp)},0
k1,16:${Math.round(212 * sp)},${Math.round(551 * sp)}:${Math.round(109 * sp)}
(1,15:${Math.round(212 * sp)},${Math.round(551 * sp)}:${Math.round(170 * sp)},${Math.round(113 * sp)},0
r2,100:${Math.round(212 * sp)},${Math.round(551 * sp)}:${Math.round(170 * sp)},${Math.round(113 * sp)},0
)
g1,16:${Math.round(382 * sp)},${Math.round(551 * sp)}
k1,16:${Math.round(492 * sp)},${Math.round(551 * sp)}:${Math.round(109 * sp)}
)
(1,16:${Math.round(103 * sp)},${Math.round(578 * sp)}:${Math.round(389 * sp)},${Math.round(11 * sp)},${Math.round(2 * sp)}
k1,16:${Math.round(212 * sp)},${Math.round(578 * sp)}:${Math.round(109 * sp)}
(1,16:${Math.round(212 * sp)},${Math.round(578 * sp)}:${Math.round(170 * sp)},${Math.round(11 * sp)},${Math.round(2 * sp)}
x1,16:${Math.round(236 * sp)},${Math.round(578 * sp)}
)
k1,16:${Math.round(492 * sp)},${Math.round(578 * sp)}:${Math.round(109 * sp)}
)
}3
Postamble:
`;
      const data = parseSyncTeX(figCaptionSyncTeX);
      const onImage = forwardSearch(data, "main.tex", 15, 1);
      const onCaption = forwardSearch(data, "main.tex", 16, 1);
      expect(onImage).toMatchObject({ available: true, page: 3, x: 212, y: 438 });
      expect(onCaption).toMatchObject({ available: true, page: 3, x: 103, y: 567 });
    });

    it("keeps body text before and after \\footnote on the main paragraph while mapping inside \\footnote to the footnote", () => {
      const sp = 65781.76;
      const footnoteSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{4
h1,65:${Math.round(128 * sp)},${Math.round(495 * sp)}:${Math.round(15 * sp)},${Math.round(8 * sp)},${Math.round(2 * sp)}
x1,65:${Math.round(160 * sp)},${Math.round(495 * sp)}
x1,65:${Math.round(280 * sp)},${Math.round(495 * sp)}
x1,65:${Math.round(400 * sp)},${Math.round(495 * sp)}
(1,65:${Math.round(103 * sp)},${Math.round(719 * sp)}:${Math.round(389 * sp)},${Math.round(9 * sp)},${Math.round(2 * sp)}
x1,65:${Math.round(140 * sp)},${Math.round(719 * sp)}
x1,65:${Math.round(260 * sp)},${Math.round(719 * sp)}
)
}4
Postamble:
`;
      const sourceLine = "FootnoteBefore text before\\footnote{This is a very long footnote at the bottom.} and FootnoteAfter continues.";
      const [lineSpan] = computeSourceLineSpans(sourceLine);
      const data = parseSyncTeX(footnoteSyncTeX);

      const before = forwardSearch(data, "main.tex", 65, 1, { lineSpan });
      const inside = forwardSearch(data, "main.tex", 65, sourceLine.indexOf("very long") + 1, { lineSpan });
      const after = forwardSearch(data, "main.tex", 65, sourceLine.indexOf("FootnoteAfter") + 1, { lineSpan });

      expect(before).toMatchObject({ available: true, page: 4, y: 487 });
      expect(inside).toMatchObject({ available: true, page: 4, y: 711 });
      expect(after).toMatchObject({ available: true, page: 4, y: 487 });
    });

    it("does not apply proportional column interpolation when falling back to a neighboring line", () => {
      const sp = 65781.76;
      const fallbackSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
x1,10:${Math.round(100 * sp)},${Math.round(200 * sp)}
x1,10:${Math.round(100 * sp)},${Math.round(260 * sp)}
}1
Postamble:
`;
      const data = parseSyncTeX(fallbackSyncTeX);
      const [lineSpan] = computeSourceLineSpans("Some long unrendered line without SyncTeX records at all.");
      const res = forwardSearch(data, "main.tex", 9, 50, { lineSpan });
      expect(res).toMatchObject({ available: true, page: 1, y: 192 });
    });

    it("marks nested foreign table-cell hboxes and trailing row glue as artifacts so next row stays on its own line", () => {
      const sp = 65781.76;
      const tableSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(1,14:${Math.round(90 * sp)},${Math.round(460 * sp)}:${Math.round(400 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
(1,14:${Math.round(90 * sp)},${Math.round(460 * sp)}:${Math.round(180 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
x1,13:${Math.round(95 * sp)},${Math.round(460 * sp)}
)
g1,14:${Math.round(270 * sp)},${Math.round(460 * sp)}
)
(1,15:${Math.round(90 * sp)},${Math.round(480 * sp)}:${Math.round(400 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
x1,14:${Math.round(95 * sp)},${Math.round(480 * sp)}
)
}1
Postamble:
`;
      const data = parseSyncTeX(tableSyncTeX);
      const res = forwardSearch(data, "main.tex", 14, 1);
      expect(res).toMatchObject({ available: true, page: 1, y: 472 });
    });

    it("keeps a \\rule hbox valid even when pdfTeX tags its inner rule node with the root shipout file", () => {
      const sp = 65781.76;
      const ruleSyncTeX = `SyncTeX Version:1
Input:1:/workspace/main.tex
Input:2:/workspace/chapters/c1.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
(2,20:${Math.round(90 * sp)},${Math.round(580 * sp)}:${Math.round(400 * sp)},${Math.round(120 * sp)},0
k2,20:${Math.round(190 * sp)},${Math.round(580 * sp)}:${Math.round(100 * sp)}
(2,19:${Math.round(190 * sp)},${Math.round(580 * sp)}:${Math.round(200 * sp)},${Math.round(120 * sp)},0
r1,4:${Math.round(190 * sp)},${Math.round(580 * sp)}:${Math.round(200 * sp)},${Math.round(120 * sp)},0
)
k2,20:${Math.round(490 * sp)},${Math.round(580 * sp)}:${Math.round(100 * sp)}
)
(2,20:${Math.round(90 * sp)},${Math.round(620 * sp)}:${Math.round(400 * sp)},${Math.round(10 * sp)},${Math.round(2 * sp)}
x2,20:${Math.round(200 * sp)},${Math.round(620 * sp)}
)
}1
Postamble:
`;
      const data = parseSyncTeX(ruleSyncTeX);
      const ruleRes = forwardSearch(data, "chapters/c1.tex", 19, 1);
      const captionRes = forwardSearch(data, "chapters/c1.tex", 20, 1);
      expect(ruleRes).toMatchObject({ available: true, page: 1, y: 460 });
      expect(captionRes).toMatchObject({ available: true, page: 1, y: 610 });
    });
  });

  describe("inverse search (PDF -> TeX)", () => {
    it("maps click on page 1 to line 5 of main.tex", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = inverseSearch(data, 1, 120, 195);
      expect(result.available).toBe(true);
      expect(result.file).toBe("main.tex");
      expect(result.line).toBe(5);
    });

    it("maps click on page 1 near line 10 to line 10 of main.tex", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = inverseSearch(data, 1, 150, 295);
      expect(result.available).toBe(true);
      expect(result.file).toBe("main.tex");
      expect(result.line).toBe(10);
    });

    it("maps click on page 2 to chapters/intro.tex", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = inverseSearch(data, 2, 120, 195);
      expect(result.available).toBe(true);
      expect(result.file).toBe("chapters/intro.tex");
      expect(result.line).toBe(15);
    });

    it("handles page with no records gracefully", () => {
      const data = parseSyncTeX(sampleSyncTeX);
      const result = inverseSearch(data, 99, 100, 100);
      expect(result.available).toBe(false);
      expect(result.reason).toContain("page 99");
    });

    it("prefers leaf text records inside an included file over outer container boxes from parent file", () => {
      // Container box [1,50 covers whole page from main.tex (\input{chapters/section.tex})
      // Inside it are leaf records k2,23 and x2,23 from chapters/section.tex
      const nestedSyncTeX = `SyncTeX Version:1
Input:1:/workspace/thesis.tex
Input:2:/workspace/chapters/c1/c1_introduction.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{10
[1,157:4736286,51753031:30692631,47016745,0
(1,157:5594039,17451754:29834878,967103,165620
k2,23:7415424,17451754:315822
x2,23:9222454,17451754
)
]
}10
Postamble:
Count:10
!100
Post Scriptum:
`;
      const data = parseSyncTeX(nestedSyncTeX);
      // Click at the text on line 23 (x ~ 140, y ~ 260)
      const res = inverseSearch(data, 10, 140, 260);
      expect(res.available).toBe(true);
      expect(res.file).toBe("chapters/c1/c1_introduction.tex");
      expect(res.line).toBe(23);
    });

    it("avoids false matches when two files share the same basename", () => {
      const multiFileSyncTeX = `SyncTeX Version:1
Input:1:/workspace/thesis.tex
Input:2:/workspace/chapters/c1/intro.tex
Input:3:/workspace/chapters/c2/intro.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
h2,5:6578176,13156352:6578176,657817,131563
}1
{2
h3,12:6578176,13156352:6578176,657817,131563
}2
Postamble:
Count:2
!100
Post Scriptum:
`;
      const data = parseSyncTeX(multiFileSyncTeX);
      const fwd1 = forwardSearch(data, "chapters/c1/intro.tex", 5);
      expect(fwd1.available).toBe(true);
      expect(fwd1.page).toBe(1);

      const fwd2 = forwardSearch(data, "chapters/c2/intro.tex", 12);
      expect(fwd2.available).toBe(true);
      expect(fwd2.page).toBe(2);
    });
  });
});
