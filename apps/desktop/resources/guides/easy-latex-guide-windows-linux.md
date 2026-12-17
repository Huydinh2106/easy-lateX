# Easy LaTeX User Guide — Windows & Linux

> Official application reference for **Easy LaTeX on Windows & Linux**.
> Use this guide to answer questions about how to use Easy LaTeX on Windows or Linux with exact menu names, controls, keyboard shortcuts, and compiler workflows. Respond in the user's language while preserving exact UI labels.

---

## 1. Overview & Window Layout (Windows & Linux)

**Easy LaTeX** is a local-first desktop LaTeX editor with:
- **Project Dashboard** for creating and opening local LaTeX project folders.
- **Project Explorer & Outline** (left sidebar) for files, folders, imports, main `.tex` selection, and document headings.
- **Dual Editor** (center pane): **Code Mode** (CodeMirror 6) and **Visual Mode** (rich WYSIWYG-like editing over real `.tex` files, including an interactive Formula Editor and on-device handwritten/image formula recognition).
- **Right Pane** toggled between **PDF Preview** (with SyncTeX two-way navigation) and **AI Chat** (multi-provider AI agents with project-wide editing, non-destructive checkpoints, and automatic compile verification).
- **Problems Panel** (bottom collapsible drawer) for compiler errors, warnings, and the full technical build log.
- **App-Managed Local TeX Live 2026 Compiler** running directly on Windows & Linux (no Docker required), supporting `pdfLaTeX`, `XeLaTeX`, `LuaLaTeX`, `BibTeX`, `Biber`, and `SyncTeX`, with automatic on-demand package installation into a shared cache.

### In-Window Top Menu Bar (Windows & Linux — Important!)

On **Windows & Linux**, the OS native menu bar is hidden; all workspace menus live directly in the **in-window top toolbar** at the top of the Easy LaTeX window:

1. **Left side of the Top Toolbar**:
   - **Easy LaTeX logo button** (`Back to workspace`) — returns to the Project Dashboard.
   - **`File`** menu:
     - `Save`
     - `Recompile` / `Cancel` *(shown here when the PDF preview is closed or when the right pane is in AI mode)*
     - `Auto Compile` *(checkbox — automatically recompiles after edits or saves)*
   - **`Edit`** menu:
     - `Undo`, `Redo`
     - **`LaTeX engine`** radio group:
       - **`pdfLaTeX`**
       - **`XeLaTeX`**
       - **`LuaLaTeX`**
       *(Disabled while a compilation is currently running.)*
   - **`Selection`** menu:
     - `Select All`
   - **`View`** menu:
     - `PDF Preview` — switch the right pane to PDF preview
     - `AI Chat` — switch the right pane to AI chat
     - `Show Problems` / `Hide Problems` — toggle the bottom Problems panel

2. **Right side of the Top Toolbar**:
   - Save status indicator (`Saved`, `Unsaved`, `Saving…`, `Conflict`, or error state).
   - `Collaborate` button (placeholder; collaboration is coming soon).
   - **`PDF` / `AI` toggle switch** to flip the right pane between **PDF Preview** and **AI Chat**.

3. **Resizable Panels**:
   - Drag the vertical dividers between **Project Explorer**, **Editor**, and **PDF / AI Pane**, or drag the horizontal divider above **Problems** (and between the file tree and **Outline**).

---

## 2. Managing Projects & Files

### Project Dashboard
- **Create a new project**: Click **New project** (or press `Ctrl+N`), enter a project name (1–80 characters), and click **Create project**. Easy LaTeX creates a folder with starter `main.tex` and `.gitignore` inside the default projects folder (`Documents/Easy LaTeX`).
- **Start from a template.** Open **Templates** in the sidebar. Search by keyword or filter by category and language. Select a card to preview the pages, edit the project name, and click **Create project**. The **Template** menu in **New project** offers the same choices and defaults to **Blank document**.
- **Change default projects folder**: In the **Create a LaTeX project** dialog, click **Change folder**.
- **Open an existing folder**: Click **Open project** and select any local folder containing `.tex` files.
- **Recent projects**: Filter by `All`, `Available`, or `Missing`; search by project name or path; switch between **Grid view** (with PDF cover thumbnails) and **List view**; click `×` on a card to remove it from recents (this does not delete files on disk).
- **Easy LaTeX Account** (bottom-left of Dashboard): Click **Sign in** to sign in with Email or Google (optional; increases Built-in Free AI daily quota).

### Project Explorer & Document Outline (Left Sidebar)
- **Top header**: Displays the project name and icon actions (apply to the selected folder, or project root if none selected):
  - **New file** (defaults to `untitled.tex`)
  - **New folder** (defaults to `new-folder`)
  - **Add files** (import external files)
  - **Add folder** (import an external folder)
- **Drag & Drop**: Drag external files or folders from File Explorer / Files directly into the file tree to copy/import them; drag files or folders inside the tree to move them.
- **Right-click context menu** on any file or folder (or press `Shift+F10` / `ContextMenu` key):
  - **Add to AI chat** — attaches that file or folder as explicit context in the AI composer.
  - **Set as Main Document** *(for `.tex` files)* — marks the root `.tex` file compiled by Easy LaTeX (indicated by a star icon ★; disabled while compiling).
  - **Rename** — rename in place.
  - **Delete** — permanently deletes the file or folder after confirmation.
- **File Outline / Project Outline** (bottom of left sidebar):
  - Automatically parses `\part`, `\chapter`, `\section`, `\subsection`, `\subsubsection`.
  - In **Code Mode**, shows **File outline** for the open `.tex` file; in **Visual Mode**, shows **Project outline** across included files (`\input`, `\include`).
  - Click any heading to jump straight to it; click chevrons to collapse/expand nested headings.

---

## 3. Code Mode, Visual Mode & Formula Editor

Switch between **Code** and **Visual** using the **`Code` / `Visual`** toggle at the top-right of the editor header (available for `.tex` files). Non-`.tex` text files open as plain text; images open in the built-in **Image Viewer** (supports `Ctrl+Scroll` zoom).

### Code Mode
- CodeMirror 6 editor with LaTeX syntax highlighting, LaTeX command autocomplete, inline error/warning underlines, and line numbers.
- **Edit selection with AI**: Highlight any text in Code Mode and click **`Sửa phần này với AI`** in the editor header bar to send that exact selection (file + line range) to AI Chat.

### Visual Mode
- Edits the underlying `.tex` source directly without leaving a rich-document view.
- **Formatting Toolbar**:
  - `Undo` (`Ctrl+Z`), `Redo` (`Ctrl+Shift+Z` or `Ctrl+Y`)
  - **Text style** dropdown (`Paragraph`, `Section`, `Subsection`, etc.)
  - `Bold` (`Ctrl+B`), `Italic` (`Ctrl+I`), `Underline` (`Ctrl+U`)
  - `Bulleted list` (`itemize`), `Numbered list` (`enumerate`)
  - **`Formula`** button (`Σ Formula`) to insert an equation
- **Visual Blocks & Interactions**:
  - Edit paragraphs, headings (collapsible sections), lists, inline tables (click cells to edit), document title/author/date (`Edit details`), and exam/multiple-choice questions (toggle correct choice, switch choice column layout, or click **`Thêm câu hỏi`**).
  - Reorder blocks by dragging the left grip handle (or focus the grip and press `↑` / `↓`).
  - Inline previews for images, PDFs, equations (KaTeX), and TikZ diagrams. Protected/complex LaTeX blocks include an **`Open Code`** button to jump directly to the corresponding line in Code Mode.
  - **Right-click a block** for context actions: **`Go to PDF`**, send block/selection to AI, or delete block.

### Formula Editor & On-Device Formula Recognition
Click **`Formula`** in the Visual Mode toolbar (or click an existing editable inline/display equation):
1. **Type**: MathLive interactive math field with **Structures** (fraction, square root, superscript, subscript, sum, integral, product, limit) and **Symbols** palettes. Press `Tab` to move between blanks; choose **Inline** or **Separate line** placement; press **`Ctrl+Enter`** (or click `Insert` / `Apply`).
2. **Draw**: Sketch a handwritten formula on the drawing canvas (`Ctrl+Z` to undo last stroke, `Clear` to reset) → click **`Convert to formula`**. Runs locally on-device (first use downloads a ~118 MB recognition model).
3. **Upload image**: Click, drag-and-drop, or paste (`Ctrl+V`) a PNG, JPEG, or WebP formula screenshot (up to 20 MB) → click **`Convert to formula`**, review the recognized LaTeX in `Type` mode, and insert.

### Unsaved Buffer & External Disk Conflict Protection
- Easy LaTeX never silently overwrites unsaved edits when a file changes externally on disk.
- If a conflict occurs, a banner offers **`Keep Mine`**, **`Reload Disk`**, or **`Merge`** (inserts conflict markers for manual review).

---

## 4. Compiling LaTeX, Switching Engines, PDF Preview & SyncTeX

### How to Switch the LaTeX Compiler Engine on Windows & Linux
1. **Manual UI method (Windows & Linux)**:
   - Click **`Edit`** in the top toolbar of the Easy LaTeX window.
   - Under the **`LaTeX engine`** group, click **`pdfLaTeX`**, **`XeLaTeX`**, or **`LuaLaTeX`**.
   - *(Note: The engine choices are disabled while a build is actively running; wait for compilation to finish or click `Cancel` first.)*
2. **Automatic AI method**:
   - In **Agent Mode** (or **Full Access Mode**), simply ask the AI Agent (e.g., *"Switch to XeLaTeX"* / *"Chuyển sang XeLaTeX giúp tôi"*) — the AI can call `set_compiler_engine` to switch it immediately and update the `Edit → LaTeX engine` menu automatically.

### How to Set the Main `.tex` File, Recompile & Toggle Auto Compile
- **Main document**: Right-click the root `.tex` file (e.g. `main.tex`) in Project Explorer → **`Set as Main Document`**.
- **Recompile**:
  - Switch the top-right toggle to **`PDF`** and click **`Recompile`** (click **`Cancel`** to stop a running compile), OR
  - When the PDF preview is closed or you are in the AI tab, open **`File` → `Recompile`** in the top toolbar.
- **Auto Compile**:
  - Click the **dropdown arrow (`▾`)** attached to the right side of the **`Recompile`** split button in the PDF toolbar → choose **`Auto Compile`**: **`On`** or **`Off`**, OR
  - Toggle **`File` → `Auto Compile`** in the top toolbar, OR
  - In **Agent Mode** (or **Full Access Mode**), ask the AI Agent (e.g., *"Turn on Auto Compile"* / *"Bật Auto Compile giúp tôi"*) — the AI can call `set_auto_compile` to toggle it immediately and sync the UI.
  - When **Auto Compile** is **On**, Easy LaTeX automatically saves and recompiles shortly after edits stop (or immediately when you press `Ctrl+S`, change the engine, or switch the main document).

### Compiler Engine Selection Guide (by Document Type)

| Engine | Best For / Document Types | Preamble & Package Notes |
| --- | --- | --- |
| **`pdfLaTeX`** *(default)* | Standard English papers, IEEE / ACM / Springer / Elsevier / arXiv templates, fastest builds, classic TeX/Computer Modern/`newtx`/`mathptmx` fonts. | For Vietnamese under `pdfLaTeX`, use `\usepackage[utf8]{inputenc}`, `\usepackage[T5]{fontenc}`, `\usepackage[vietnamese]{babel}` (or `vntex`). **Cannot** load `fontspec`, `polyglossia`, `xeCJK`, or `luacode`. |
| **`XeLaTeX`** | Documents requiring **system TrueType/OpenType Unicode fonts** via `fontspec` — e.g., **Times New Roman**, Arial, Cambria, Noto Serif; Vietnamese theses/reports requiring Times New Roman 13pt/14pt; multilingual documents (`polyglossia`), CJK (`xeCJK`), Arabic/RTL, or `unicode-math`. | Load `\usepackage{fontspec}` (e.g. `\setmainfont{Times New Roman}` using installed OS fonts, or TeX Live OpenType fonts such as `TeX Gyre Termes`, `Liberation Serif`, `Noto Serif`, or `Latin Modern Roman`). Do **not** load `inputenc` or `T1`/`T5` `fontenc` with `fontspec`. |
| **`LuaLaTeX`** | Unicode/OpenType fonts (`fontspec`) **plus** Lua scripting (`\directlua`, `luacode`), TikZ Graph Drawing (`\usetikzlibrary{graphs,graphdrawing}`), `tikz-feynman`, full `microtype` expansion with OpenType fonts, or huge documents/plots (`pgfplots`) that exceed pdfTeX/XeTeX memory limits. | Supports `fontspec` + `babel`/`polyglossia` + modern LuaTeX packages. Slightly slower startup than `pdfLaTeX`, very reliable for large builds. |

> **Local Font Tip (Windows & Linux)**: Because Easy LaTeX runs its app-managed **TeX Live 2026** directly on your machine, `XeLaTeX` and `LuaLaTeX` can use both installed system fonts (such as `Times New Roman` on Windows) and TeX Live OpenType/TrueType fonts (`TeX Gyre Termes`, `Latin Modern Roman`, `Liberation Serif`, `Noto Serif`), automatically installing missing TeX Live font packages when needed.

### App-Managed Local TeX Live, Auto-Install & Offline Mode
- Easy LaTeX manages a compact, isolated **TeX Live 2026** runtime directly on your machine (no Docker Desktop, Docker Engine, or manual TeX Live / MiKTeX installation required). Output and auxiliary files are stored in `.easy-latex/build/`.
- **Just click Recompile**: When a document requires a LaTeX package or font not yet installed, Easy LaTeX automatically downloads it from the matching **TeX Live 2026** repository, saves it in the shared app-managed TeX Live tree (reused across all projects), and recompiles automatically.
- **Offline compilation**: Documents whose required packages are already installed compile completely offline. If a document needs an additional package while offline, Easy LaTeX notifies you that an internet connection is required and keeps your latest compiled PDF preview intact.
- **Security**: `-no-shell-escape`, `shell_escape=f`, and paranoid output protection (`openout_any=p`) are strictly enforced, so external-program packages like `minted` (Pygments) or `svg` (Inkscape) cannot execute arbitrary shell commands. Use `listings` for code highlighting and pre-converted PDF/PNG/JPG figures.
- `BibTeX`, `Biber`, and `SyncTeX` (`-synctex=1`) are handled automatically by `latexmk`.

### PDF Preview, SyncTeX & Problems Panel
- **PDF Toolbar**: `Recompile` / `Cancel` split button (with `▾` dropdown for **Auto Compile** `On` / `Off`), `Out of date` and `With errors` badges, page jump box (`page / total`), zoom `-` / `%` / `+`, `Fit to width`, close `×`. Zoom smoothly with **`Ctrl + Scroll`**.
- **Forward Sync (Source → PDF)**:
  - Press **`Ctrl + Alt + J`** in Code Mode or Visual Mode, OR
  - **`Alt + Click`** in Code Mode or Visual Mode, OR
  - **Double-click** a line in Code Mode, OR
  - Right-click a block in Visual Mode → **`Go to PDF`**.
- **Inverse Sync (PDF → Source)**:
  - **`Ctrl + Click`** or **Double-click** on text in the PDF preview to jump to the matching `.tex` file and line.
- **Problems Panel**:
  - Toggle via **`View → Show Problems`** (or click the **Problems** bar at the bottom).
  - Click any error or warning to jump to the file and line; expand **Technical log** for raw `latexmk` / TeX output; click **`Sửa lỗi với AI`** when compile errors appear.

---

## 5. AI Assistant, Agents, Permissions & Checkpoints

Open the AI panel via the top-right **`PDF` / `AI`** switch or **`View → AI Chat`**.

### Supported AI Agents & Setup
Click the **gear icon (`AI settings`)** in the AI panel header to manage providers, sign-in, API keys, and usage quotas:
- **Easy LaTeX AI (Built-in Free)**: Ready immediately via Easy LaTeX Free Gateway — no API key required (guest daily quota, or sign in to an Easy LaTeX account for higher daily limits).
- **Codex (OpenAI)**: Bundled Apache-2.0 ACP runtime. Sign in with ChatGPT in your browser or enter an OpenAI API key (stored encrypted in the OS credential store).
- **Claude Code (Anthropic)**: Detected if installed, or click **Install** (only with explicit consent). Sign in via browser or Anthropic API key.
- **Gemini (Antigravity)**: Detects official Google `agy` CLI or installs official standalone binary after consent. Sign in with Google account or Gemini API key.

Click the **Agent / Model pill** at the bottom-left of the AI composer to switch agents, dynamically discovered models, and thinking/reasoning effort levels.

### Permission Modes (Shield Pill in Composer Footer)
- **`Read-only`** *(Ask Mode)*: Inspects project files, reads Easy LaTeX guides, and answers questions without editing files, changing the compiler engine, or compiling.
- **`Agent`** *(default)*: Reads and edits files across the entire project folder, switches the compiler engine when needed, and compiles/verifies PDF output with zero-error auto-repair. File deletion and risky operations ask for approval.
- **`Full Access`** *(supported ACP agents like Codex & Claude Code)*: Allows running commands without per-step confirmation after acknowledging the confirmation prompt.

### Attaching Files, Images & Context
- Click **`+`** in the composer (or paste / drag-and-drop) to attach up to **6 items per message**:
  - Images: PNG, JPEG, WebP, GIF, BMP (up to 5 MB each).
  - PDFs: up to 8 MB (text extracted automatically, or page 1 rendered as image for scanned PDFs).
  - Text, LaTeX, BibTeX, CSV, JSON, code and ZIP files have no file size limit. The AI receives up to 80,000 characters per attachment.
  - A ZIP counts as one attachment. The app reads supported text files inside it, starting with LaTeX sources. Attach images and PDFs separately.
- Right-click a file or folder in Project Explorer → **`Add to AI chat`**.
- Select text in Code Mode → click **`Sửa phần này với AI`** (or right-click a block in Visual Mode).
- When compile errors exist, click **`Fix errors`** above the composer or **`Sửa lỗi với AI`** in Problems.
- Composer controls: `Enter` sends, `Shift+Enter` inserts newline, `↑` / `↓` cycles previous prompts, header icons open **Conversation history**, **New conversation**, and **AI settings**.

### Non-Destructive Checkpoints & Diffs
- Every AI editing turn snapshots modified files under `.easy-latex/agent/checkpoints/` (never runs `git reset --hard` or `git clean -fd`).
- After a turn, the checkpoint bar shows changed files (`+added` / `-removed`), **`View PDF`**, **`View diff`**, **`Accept`**, and **`Undo turn`** (safely reverts that turn's file changes and compiler engine changes while protecting later manual edits).

---

## 6. Windows & Linux Keyboard Shortcuts Quick Reference

| Action | Windows / Linux Shortcut |
| --- | --- |
| New Project *(Dashboard)* | `Ctrl+N` |
| Save Active File | `Ctrl+S` |
| Undo / Redo | `Ctrl+Z` / `Ctrl+Shift+Z` or `Ctrl+Y` |
| Select All | `Ctrl+A` |
| Bold / Italic / Underline *(Visual Mode)* | `Ctrl+B` / `Ctrl+I` / `Ctrl+U` |
| Sync Source → PDF *(Forward Sync)* | `Ctrl+Alt+J` or `Alt+Click` *(or Double-click in Code Mode)* |
| Sync PDF → Source *(Inverse Sync)* | `Ctrl+Click` or `Double-click` on PDF |
| Zoom PDF / Image | `Ctrl+Scroll` |
| Apply Formula *(Formula Editor)* | `Ctrl+Enter` |
| Undo Stroke *(Draw Formula)* | `Ctrl+Z` |
| Paste Formula Image *(Upload Image tab)* | `Ctrl+V` |
| Explorer Context Menu | Right-click or `Shift+F10` / `ContextMenu` |
| Send AI Message / Newline | `Enter` / `Shift+Enter` |
| Previous / Next AI Prompt History | `↑` / `↓` |
