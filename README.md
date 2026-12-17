# Easy LaTeX

[Tiếng Việt](README.vi.md) · [![CI](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Huydinh2106/easy-lateX/actions/workflows/ci.yml?query=branch%3Amain)

**Easy LaTeX is an AI-first desktop app for writing papers, reports, and problem sets.** Tell the agent what you want to write. It can draft the document, edit your project files, compile a PDF on your machine, and use compiler errors to revise its work. Refine the result in **Visual**, and open **Code** when you want precise control over the LaTeX source.

Write with **Easy LaTeX Free** or connect models from **OpenAI (ChatGPT via Codex)**, **Anthropic (Claude)**, and **Google (Gemini via Antigravity)**. You can switch models from the chat panel while working on the same document.

![A draft request in the AI panel asks the agent to explain the cooling equation shown in the visual editor and compile the PDF](docs/images/ai-workspace.png)

## Start from a template

Open **Templates** in the sidebar to browse 36 templates, 18 in English and 18 in Vietnamese. Filter by category or language, or search by keyword. Choose a template to preview its pages, enter a name, and click **Create project**. You can also select a template in **New project** or keep **Blank document**.

Each project gets its own editable files. The thesis includes separate chapter files, and **Research paper** includes a BibTeX database. [View the gallery](docs/images/templates.png)

## Connect a model

Open **AI settings** using the gear in the AI panel. If your provider shows **Install**, install its agent first, then choose **Sign in** or **API key**.

| Models | Provider in Easy LaTeX | Connection options |
| --- | --- | --- |
| OpenAI models available through Codex | **Codex (OpenAI)** | Sign in with ChatGPT or enter an OpenAI API key. |
| Claude | **Claude (Anthropic)** | Sign in with Claude or enter an Anthropic API key. |
| Gemini | **Gemini (Antigravity)** | Sign in with Google through Antigravity or enter a Gemini API key. |

![Easy LaTeX AI Settings showing Codex (OpenAI), Claude (Anthropic), and Gemini (Antigravity)](docs/images/ai-providers.png)

Close settings and click the current model name below the message box. The **Model** menu lists the models available through your connected agents. **Manage agents** takes you back to connection settings.

## Try it on a one-page report

Start the desktop app from a terminal. The example was tested with Node.js 22.18 and npm 10.

```bash
git clone https://github.com/Huydinh2106/easy-lateX.git
cd easy-lateX
npm ci
npm run dev
```

On the **Projects** screen, choose **Open project** and open a copy of [the cooling-curve example](examples/cooling-curve). Select **AI** in the top bar and try the built-in online agent or a model you connected.

1. **AI — give the agent a writing task.** In **Agent** mode, try the request below. After the edit, open **View diff** to review the changed lines. Use **Undo turn** if you want to try a different explanation.

   > Add a worked example showing why the coffee reaches 35 °C after 20 minutes. Keep the table and compile the PDF.

2. **Visual — refine the draft.** Read the new explanation alongside the equation. Rename a heading or edit the table directly. Choose **PDF → Recompile** to see your changes on the page. [Visual editor screenshot](docs/images/visual-editor.png)
3. **Request an edit from the PDF.** Drag over text in the latest PDF, click **Edit with AI**, type “Shorten this to two sentences and keep all the numbers,” and press **Enter**. In **Agent** mode, the AI looks for the corresponding LaTeX, edits the source, and recompiles. Choose **Open AI chat** to read its reply or review an approval request.
4. **Code — inspect the source when needed.** Open `main.tex` in **Code** and double-click the equation line to jump to its typeset position in the PDF. [Source and PDF side by side](docs/images/editor-and-pdf.png)

The first compilation needs an internet connection to install TeX Live. Once the required packages are available, local editing and compilation work offline.

## How the agent works

- **Context from the editor.** The agent can work with the selected passage, unsaved text, and diagnostics from the latest build. The built-in provider edits local project files. External agents connect through the Agent Client Protocol (ACP) and can use the editor's LaTeX-specific tools through the Model Context Protocol (MCP). [Agent integration](docs/ai-integration.md) · [Editor and compiler tools](apps/desktop/src/mcp/tools)
- **Feedback from the compiler.** A writing task can include a build. The agent can locate a reported error, edit the source, and compile again. The repair-loop tests exercise that sequence. [Compile and repair tests](apps/desktop/test/CompileRepairLoop.spec.ts)
- **Changes you can review.** Each editing turn has a checkpoint. Undo can preserve later edits when they touch different lines and reports a conflict when they overlap. [Checkpoint implementation](apps/desktop/src/main/services/checkpoint/CheckpointService.ts) · [Undo tests](apps/desktop/test/WorkspaceSyncAndCheckpoints.spec.ts)

## Visual editing, source, and PDF

Visual mode maps headings, equations, and tables back to the same `.tex` files the agent edits. Under **Formula**, draw an equation or upload an image, then review the recognized LaTeX before inserting it. Recognition runs on the device with Pix2Text and ONNX Runtime after a one-time 118 MB model download.

Code mode uses CodeMirror 6. A managed TeX Live installation runs pdfLaTeX, XeLaTeX, or LuaLaTeX through `latexmk`. PDF.js renders the result, and each preview keeps its own SyncTeX map for navigation between the source and the PDF. [Desktop architecture](docs/architecture.md) · [LaTeX parsing](packages/latex/src)

The optional Supabase backend handles accounts, per-file edit leases, and revision history. The desktop **Collaborate** button currently displays a “coming soon” notice. [Cloud setup in Vietnamese](docs/SUPABASE_CLOUD.vi.md)

## Development checks

```bash
npm run typecheck
npm run lint
npm test
```

GitHub Actions also builds and tests the standalone API against PostgreSQL. Run `npm run compiler:test` to exercise real TeX engines locally, or `npm run package` to build the desktop app for your machine. [Compiler fixtures](apps/desktop/test/fixtures/compiler)
