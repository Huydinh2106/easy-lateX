# Compiler integration fixtures

`npm run compiler:test` tests `LocalTeXLiveCompiler` and `TeXLiveManager` directly
against Easy LaTeX's compact app-managed TeX Live 2026 runtime. It never calls a
host TeX executable or Docker. Tests verify:

- pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber, and SyncTeX builds across all valid fixtures;
- automatic missing-package and OpenType font downloads from the matching-version TeX Live repository, shared reuse across projects, and automatic recompilation;
- full offline compilation when required packages are already installed;
- clear offline notification and preservation of the previous PDF when a missing package requires network access;
- missing-package and BibTeX diagnostics, TikZ previews, recoverable errors, and active build cancellation.

These integration tests are opt-in (`EASY_LATEX_COMPILER_INTEGRATION=1`); `npm test` runs fast deterministic unit tests.

| Fixture | Engine | Coverage |
| --- | --- | --- |
| `pdflatex-basic` | pdfLaTeX | Basic PDF and SyncTeX |
| `pdflatex-vietnamese` | pdfLaTeX | Vietnamese and `vietnam.sty` (auto-installed `vntex`) |
| `xelatex-unicode` | XeLaTeX | Unicode and OpenType fonts (`TeX Gyre Termes`, auto-installed `tex-gyre`) |
| `lualatex-unicode` | LuaLaTeX | Unicode and OpenType fonts (`Latin Modern Roman`) |
| `bibtex` | pdfLaTeX | BibTeX workflow |
| `biber` | pdfLaTeX | `biblatex`/Biber workflow (auto-installed `biblatex`) |
| `packages` | pdfLaTeX | TikZ, `booktabs`, `longtable`, `hyperref`, `listings` (batch auto-install) |
| `multifile` | pdfLaTeX | `\input` and `\include` |
| `broken` | pdfLaTeX | Non-existent package diagnostics (expected failure) |
| `cancel` | pdfLaTeX | Cancellation of an active local compilation |
