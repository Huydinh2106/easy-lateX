# Easy LaTeX

[Tiếng Việt](README.vi.md) · [![CI](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml?query=branch%3Amain)

Easy LaTeX is a desktop editor for people writing papers, reports, and problem sets. Open a folder of `.tex` files, edit the source or work visually with equations and tables, then compile and inspect the PDF alongside your draft. Local projects work without an account.

![Easy LaTeX showing the source of a cooling-curve example beside its compiled PDF](docs/images/editor-and-pdf.png)

[Open the example source](examples/cooling-curve/main.tex) · [See the same document in Visual mode](docs/images/visual-editor.png)

## Try the editor

The example was tested with Node.js 22.18 and npm 10. Start the desktop app from a terminal.

```bash
git clone https://github.com/Huydinh2106/easy-lateX.git
cd easy-lateX
npm ci
npm run dev
```

1. On the **Projects** screen, choose **Open project** and select the `examples/cooling-curve` folder.
2. Open `main.tex`, select **PDF** in the top bar, and click **Recompile**. The first build downloads the managed TeX Live runtime and needs an internet connection. Once the required packages are installed, the project compiles offline.
3. In **Code** mode, double-click the line containing the cooling equation to find it in the PDF. Switch to **Visual**, edit the heading, then recompile to see the change.

## Inside the editor

| Feature | How it works |
| --- | --- |
| Source and visual editing | CodeMirror 6 edits the source. The visual editor maps headings, equations, and tables back to the same `.tex` files. It follows included files to build a project outline. |
| Local compilation | `latexmk` drives pdfLaTeX, XeLaTeX, or LuaLaTeX. PDF.js displays the result. Each preview keeps its own SyncTeX map, so a failed build can leave the previous PDF and its navigation intact. |
| Formula recognition | Draw an equation or upload an image in **Visual → Formula**. A worker runs Pix2Text with ONNX Runtime on the device. Review the recognized LaTeX before inserting it. First use downloads a 118 MB model. |
| AI-assisted revision | Agents can use editor selections and compiler diagnostics when revising a document. File checkpoints let you review the diff and undo an editing turn. External agents connect through the Agent Client Protocol (ACP). |

The repository also contains a Supabase backend for accounts, per-file edit leases, and revision history. The desktop **Collaborate** button currently displays a “coming soon” notice.

## Explore the implementation

- [Desktop architecture](docs/architecture.md) covers the Electron main process, typed preload bridge, and React renderer. [Boundary tests](apps/desktop/test/ArchitectureAndSecurity.spec.ts) enforce the separation.
- [LaTeX package](packages/latex/src) contains the visual document parser, root detection, compiler log diagnostics, and SyncTeX parsing.
- [Agent integration](docs/ai-integration.md) describes how providers use editor and compiler tools. The [checkpoint service](apps/desktop/src/main/services/checkpoint/CheckpointService.ts) handles edits and undo.
- [Cloud setup in Vietnamese](docs/SUPABASE_CLOUD.vi.md) covers the optional API, PostgreSQL, and file storage.

## Development checks

```bash
npm run typecheck
npm run lint
npm test
```

GitHub Actions also builds and tests the standalone API against PostgreSQL. Run `npm run compiler:test` to exercise real TeX engines locally. The [compiler fixtures](apps/desktop/test/fixtures/compiler) cover Vietnamese text, bibliographies, multi-file projects, and errors. Use `npm run package` to build the desktop app for your machine.
