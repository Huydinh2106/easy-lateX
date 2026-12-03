# Easy LaTeX

Easy LaTeX is a filesystem-first desktop editor for LaTeX projects. Electron
provides the native shell, React renders the product UI, CodeMirror 6 edits
source, PDF.js renders compile output, and the Electron main process owns all
filesystem and process access. Easy LaTeX compiles locally with its own compact
TeX Live 2026 runtime.

Local projects do not require a web server, database, or cloud account. A normal
local folder remains their source of truth. Cloud projects support sign-in with
email/password or Google through Supabase Auth and use an API hosted on Supabase
Edge Functions.
Supabase PostgreSQL stores complete source and revision history, membership and
edit leases; a private Supabase Storage bucket stores binary resources.

## Requirements

- Node.js 22 or newer
- npm 10 or newer

The first compile sets up TeX Live in the app's data directory. To prepare it
from the terminal and check its status, run the following after `npm install`.

```bash
npm run compiler:prepare
npm run compiler:check
```

The runtime includes `latexmk`, pdfLaTeX, XeLaTeX, LuaLaTeX, BibTeX, Biber,
and SyncTeX. Easy LaTeX downloads missing packages from the matching TeX Live
release and shares them across projects. Projects with all required packages
installed compile offline.

Run the compiler fixture matrix when testing the managed runtime.

```bash
npm run compiler:test
```

The matrix covers Vietnamese, all three engines, BibTeX, Biber, TikZ,
`booktabs`, `hyperref`, `listings`, multi-file projects, diagnostics, and
cancellation.

Compile attempts to finish all passes despite errors. A newly generated PDF is
shown with a `With errors` label when Problems reports errors. Preview snapshots
keep the previous PDF available when a build produces no PDF or is cancelled.

## Local projects and files

`New project` creates a cloud project containing `main.tex` after email sign-in.
Opening it creates a local working folder for editing and compilation.
Saved source, resources and revision history remain in Supabase.
`Open project` continues to open any existing local LaTeX folder.

The project explorer can create files and folders or copy selected files and
complete folder trees into the active project. Imported content stays local,
existing paths are never overwritten, and symbolic links are rejected. Files
and folders can also be dropped from Finder, moved between project folders by
dragging, and renamed or deleted from the right-click menu.

In Code mode, the File outline tracks headings in the active `.tex` file. In
Visual mode, the Project outline follows the root document and its included
files in reading order. Selecting a heading takes you to it in the editor.

In Visual mode, choose **Formula** and then **Draw** or **Upload image** to
convert one handwritten or printed equation to editable LaTeX. Review the
result before inserting it inline or on a separate line. Recognition runs on
your device. The first conversion downloads the 118 MB [Pix2Text-MFR model](https://huggingface.co/breezedeus/pix2text-mfr), which is saved for offline use.

After compiling, double-click a source line to scroll the PDF preview to its
typeset position and highlight it. This also works while viewing a cloud project
without Edit access. The mapping belongs to the displayed PDF, so navigation stays
paired with the current preview when a build produces no PDF. Compile again after
editing source to update the PDF and its positions.

## Development

```bash
npm install
npm run dev
```

Quality gates:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Create a packaged desktop application with:

```bash
npm run package
```

## Optional collaboration and accounts

Enable collaboration on any project with **Collaborate**. The project keeps one
entry in **Projects**, including after restart or sign-out. Editing with others
requires an account. Existing local folders can still be opened and edited
without an account.

Create an account with your email and password, confirm your email when prompted,
then sign in. Password recovery also uses email. Electron main keeps account
sessions in the OS key store when available. GitHub is not required for accounts,
cloud project storage or collaboration.

Only one person can Edit each file, while different files can be edited in
parallel. Done saves source and a complete revision in one database transaction,
then releases the edit lease. SSE carries project IDs; desktops reload the
authorized cloud snapshot and update their project files.
Shared edits save directly into the project folder. Opening a shared project
replaces outside local edits with the saved Supabase version before Edit is
available. Easy LaTeX recovery drafts stay separate. Compilation still runs on
the user's machine.

Configure the public API URL, email delivery, and optional Google provider using
[the Supabase Cloud guide](docs/SUPABASE_CLOUD.vi.md), then start the desktop with
`npm run dev`. Build the Edge backend with `npm run supabase:build`. The current
cloud installation starts fresh; importing projects from the older GitHub
backend is optional recovery work documented in [the legacy guide](docs/COLLABORATION.md).

## Architecture

- [Desktop architecture](docs/architecture.md)
- [AI agent integration](docs/ai-integration.md)
- [Security and compiler safeguards](docs/security.md)

## Repository layout

```text
apps/desktop/          Electron main, preload, and React renderer
apps/api/              Cloud HTTP handlers, account integration and data rules
packages/shared-types/ IPC and domain contracts shared across processes
packages/latex/        LaTeX parsing, completion, root detection, diagnostics
supabase/              Database migrations and Edge Function entrypoint
docs/design/DESIGN.md  Authoritative desktop UI contract
```

Project-specific local metadata and generated files live below `.easy-latex/`
inside the opened project. Local projects stay on disk; cloud projects also keep
their complete saved source and revision history in Supabase.
