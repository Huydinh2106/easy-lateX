# Easy LaTeX Desktop Design System

- **Status:** authoritative implementation contract
- **Scope:** desktop LaTeX workspace
- **Default theme:** light
- **Source of truth:** this document

Easy LaTeX is a focused desktop application for opening, editing, compiling,
and previewing ordinary LaTeX projects. Its project dashboard borrows the calm,
document-focused hierarchy of the earlier product while remaining a local
desktop experience. It must not behave like a cloud portal or general-purpose IDE.

## 1. Product principles

1. The document is the center of the workspace.
2. The filesystem is visible but visually secondary to the active document.
3. Compile status and problems are understandable without reading raw logs.
4. PDF is contextual and resizable, not a permanently forced half-screen.
5. User source is never silently overwritten, relocated, or stored in a database.
6. System activity is calm: save, watch, and compile states use concise status.
7. Advanced infrastructure such as Git and SyncTeX stays behind product language.
8. The application has its own product shell; it does not reproduce another editor.

The MVP hierarchy is:

1. LaTeX source editor;
2. compile and PDF feedback;
3. project files and document structure;
4. advanced history and synchronization infrastructure.

Optional authentication and shared projects extend this release through the
View/Edit/Done contract in `docs/COLLABORATION.md`. Local projects remain available
without an account. AI writing, terminal access and realtime coediting remain outside this release.
Visual editing is an additional presentation of the same LaTeX source buffer,
with the supported scope and preservation rules defined in section 9.

## 2. Project dashboard and canonical workspace

The dashboard is the application entry point. It uses one workspace sidebar,
a compact breadcrumb top bar, and one project list for both local folders and
collaborative projects. Local work is available without an account. Authentication
opens in a dialog when the user requests collaboration; it does not replace the
project dashboard with a separate shared-project hub.

- Sign-in uses one full-width GitHub action, explicit browser handoff progress,
  cancel/retry feedback and a truthful session-retention notice. Server settings
  stay in a secondary disclosure. Collapsed settings are excluded from the
  dialog's keyboard focus cycle.
- Collaboration dialogs use the same spacing, neutral surfaces and green accent.
  Invitations explain repository write access, show errors within the dialog and
  prevent duplicate submission. Legacy migration verifies ownership, then lets
  the user review a named project before creating its private repository.
- Dialogs restore focus when closed, contain Tab navigation and support Escape
  when no request is in flight. Long names and messages wrap within the dialog.

- `Projects` contains recent folders and the signed-in account's projects in one
  list. A folder bound to a server project appears only once. Cards show whether
  collaboration is enabled rather than separate Local and Shared project types.
- `New project` asks for a name and creates a starter `main.tex` plus `.gitignore`
  in the configured projects folder. No account or separate creation mode is needed.
- **Collaborate** on a card or in the editor saves pending changes, requests
  sign-in when needed and activates collaboration on that project. A persisted
  backend-scoped folder binding keeps its identity across restart and sign-out;
  bound folders always open through collaboration. A stable, owner-scoped
  creation request ID makes retries and concurrent activation reuse one project.
- Shared source files are edited directly in the bound project folder. Every
  open refreshes published files from GitHub, overwriting edits made outside
  Easy LaTeX. Received publications update local files automatically while
  preserving a different file with an active local Edit lease. The real folder
  path is visible. PostgreSQL holds coordination metadata; Git transport and
  Easy LaTeX recovery drafts remain separate. Edit stays unavailable until
  synchronization succeeds. Saves show actual completion or failure.
- Invitations appear on the same Projects dashboard. Both project types use the
  same editor frame, toolbar, file explorer, outline, resizers, Problems and PDF.
  Shared files add View/Edit/Done and server-enforced exclusive editing. Shared
  rename, deletion and attachment replacement remain outside this version.
- Shared file access uses one pill switch labelled `View` and `Edit`, with a
  sliding selected segment. It changes mode only after access is granted or
  released; unavailable edit access disables the switch. `Done` remains the
  separate action that commits and pushes to GitHub, waits for backend
  verification, then returns to View. Saved local, publishing, confirmed and
  retry-needed states are distinct.
- The default projects folder starts at `Documents/Easy LaTeX`; `Change…` uses
  the native folder picker and persists the selection for later projects.
- `Open project` uses the native folder picker for an existing local folder.
- Search, availability filters, and list/grid views operate entirely in memory.
- Recent paths are read through a narrow main-process API and opening a recent
  path is allowed only when it is already in trusted settings.
- Missing folders stay visible with an explicit state and a recoverable error.
- Removing a recent entry only forgets its path; it never deletes project files.
- Starred projects and templates may be visible as disabled navigation context;
  they must not pretend that unavailable features or data already exist.
- The footer states that the workspace is private and filesystem-backed.

The dashboard follows this layout:

```text
┌───────────────┬────────────────────────────────────────────────────┐
│ Easy LaTeX    │ Local workspace  ›  Projects          New   Avatar │
├───────────────┼────────────────────────────────────────────────────┤
│ Local         │ Projects                         New project        │
│ workspace     │ Continue writing / description                     │
│               │                                                    │
│ Projects      │ Search       All / Available / Missing   List/Grid │
│ Starred       │ ────────────────────────────────────────────────── │
│ Templates     │ Recent local folders or first-project empty state  │
│               │                                                    │
│ Private       │ Filesystem-first workspace                         │
└───────────────┴────────────────────────────────────────────────────┘
```

After opening a project, the canonical editor workspace is:

```text
┌────────────────────────────────────────────────────────────────────┐
│ Project   Root document   Engine      Saved   PDF   Compile        │
├──────────────┬───────────────────────────────┬─────────────────────┤
│ Project      │ Active source                 │ PDF preview         │
│ explorer     │                               │ (optional)          │
│              │                               │                     │
│              ├───────────────────────────────┤                     │
│              │ Problems (collapsible)        │                     │
└──────────────┴───────────────────────────────┴─────────────────────┘
```

Canonical dimensions:

```css
--topbar-height: 49px;
--explorer-width: 232px;
--pdf-width: 520px;
--problems-height: 220px;
```

- The editor always receives the largest stable area.
- The explorer may narrow to 180px but never becomes a dense icon-only IDE rail.
- The PDF panel is 360–900px, defaults to 520px, and overlays on a narrow window.
- The Problems panel is 120–480px and collapses to a 40px heading.
- Opening PDF must not reduce the editor below a usable width; overlay it instead.

## 3. Design tokens

Components use semantic variables. Raw colors or one-off shadows must not appear
inside feature components.

```css
:root {
  --color-bg-canvas: #fafafa;
  --color-bg-surface: #ffffff;
  --color-bg-subtle: #f7f7f7;
  --color-bg-muted: #f2f2f2;
  --color-bg-hover: #f5f5f5;
  --color-bg-pressed: #eeeeee;

  --color-text-primary: #171717;
  --color-text-secondary: #525252;
  --color-text-muted: #737373;
  --color-text-disabled: #a3a3a3;

  --color-border-subtle: #efefef;
  --color-border-default: #e5e5e5;
  --color-border-strong: #d4d4d4;

  --color-accent: #047857;
  --color-accent-hover: #065f46;
  --color-accent-pressed: #064e3b;
  --color-accent-soft: #ecfdf5;
  --color-selection: rgba(5, 150, 105, 0.18);
  --color-focus: #059669;

  --color-info: #1d4ed8;
  --color-warning: #b45309;
  --color-danger: #b91c1c;
  --color-success: #047857;
}
```

Emerald is used for the primary action, focus, selection, successful compilation,
and the active editor cursor. Warning and danger colors are semantic only.

## 4. Typography and spacing

Use Geist Sans for product UI and Geist Mono for source, file paths, logs, and
technical values. System fallbacks are required when fonts are unavailable.

| Role | Size / line | Weight |
| --- | --- | --- |
| Workspace UI | 13 / 18px | 400 |
| Control | 13 / 18px | 500 |
| Panel title | 12 / 16px | 600 |
| Empty-state title | 14 / 20px | 600 |
| Source | 14 / 23px | 400 |
| Welcome title | 36 / 42px | 600 |

Spacing follows a 4px scale: 4, 8, 12, 16, 20, 24, 32, 40, and 48px.
Functional controls use 4–16px most often. Avoid nested card layouts.

## 5. Surfaces and elevation

1. Canvas: application background.
2. Surface: editor, top bar, inputs, and PDF page.
3. Subtle surface: explorer and PDF viewport.
4. Selected surface: white or accent-soft plus a non-color selection indicator.
5. Floating surface: menus and toasts with one hairline and restrained shadow.

Sidebars and ordinary panels have no shadows. Shadows indicate actual overlap.
Borders are 1px. Focus rings are 2px.

Rounded shapes follow one shared scale: buttons, single-line fields, selects,
and segmented controls use pill corners like the View/Edit switch; compact rows
use 10px corners, cards and floating panels use 20px, and dialogs use 24px.
The Root and Engine toolbar selectors retain their original 6px corners.
Project tree rows retain square corners and fill the explorer width, with the
selected row's straight accent marker along the left edge.

## 6. Controls

- Primary button: one principal action per region, 32px high.
- Secondary button: neutral surface and default border.
- Icon button: circular within a square hit area, named with `aria-label`, tooltip when meaning is unclear.
- Select: visible label, 28–32px high, native keyboard behavior.
- Destructive actions: explicit label and confirmation naming the affected object.
- Disabled controls remain readable and explain their state when necessary.

All controls implement default, hover, focus-visible, pressed, disabled, and
loading states where applicable. Hover-only actions are prohibited.

## 7. Top bar and compile behavior

The top bar contains:

- product mark and project folder name;
- root document selector;
- engine selector;
- save state;
- PDF toggle;
- Compile or Cancel.

It does not contain a browser navigation bar, a dense menu strip, cloud presence,
or unrelated future actions.

Compile states:

| State | Label and behavior |
| --- | --- |
| Idle | `Ready to compile` |
| Starting | `Starting pdfLaTeX/XeLaTeX/LuaLaTeX` |
| Running | `Compiling`; Cancel is available |
| Cancelling | `Cancelling…`; repeated cancellation is disabled |
| Success | `PDF updated`; quiet success indicator |
| Failed | `Compilation failed`; open actionable Problems |
| Cancelled | `Compilation cancelled`; preserve previous PDF |

A thin progress edge may animate while running. Never invent a percentage.

Compilation is executed by `latexmk` inside the versioned compiler image. The
project is mounted read-only at `/workspace`; only `.easy-latex/build` is mounted
writable at `/output`. The container has no network, no Linux capabilities, a
read-only root filesystem, no privilege escalation, a process limit, CPU and
memory limits, and shell escape disabled. Docker Desktop must be running, and a
missing compiler image is reported with the exact local build command.

## 8. Project explorer

- Row height: 30–32px.
- Directories precede files and use disclosure arrows.
- Nesting is represented by indentation, not nested bordered containers.
- The selected file uses surface contrast and a 2px accent edge.
- The root document has a star and accessible label.
- Generated build files, `.git`, and internal application files are hidden.
- Symlinks outside the workspace never appear as traversable project content.
- The heading exposes New file, New folder, Add files, and Add folder actions.
- Clicking a folder makes it the destination for subsequent create/import
  actions; the destination is always visible and can be reset to project root.
- Add actions use native pickers and copy local content into the project. They
  never upload over the network or overwrite an existing path.
- Folder imports preserve their tree, reject symbolic links and internal folder
  names, and enforce bounded file-count and size limits.
- Dropping local files or folders copies them into the highlighted directory;
  dragging an explorer row moves it within the project without overwriting.
- Right-clicking any row opens a compact Rename/Delete menu. Rename stays inline,
  while deletion requires explicit confirmation and updates the root document.
- The resizable outline panel sits below the project tree. Code mode shows the
  active file's headings, and Visual mode shows the root document and its
  included headings in reading order. Both outlines support collapsing levels
  and navigation to the selected heading.

The explorer shows implementation structure because source editing is the MVP,
but it remains visually quieter than the active document.

## 9. LaTeX editor

The editor is an independent `LatexEditor` component. Configuration is split
into language, completion, extensions, and theme modules.

Required behavior:

- line numbers, search, selection matching, history, and bracket matching;
- syntax highlighting for LaTeX source;
- basic commands and environment completion;
- error and warning decorations;
- `Mod+S` save;
- jump to file/line from Problems;
- preserve dirty content during a filesystem conflict.

Do not add a minimap, activity bar, terminal, extension marketplace, or generic
IDE decoration. Source text uses the neutral surface and the product token system.

### Visual mode

- One pill switch above the active editor is labelled `Code` and `Visual`, with
  a sliding selected segment and a named keyboard-accessible switch. It appears
  for `.tex` files; other text files retain the ordinary source editor. Code is
  the initial presentation. Switching modes never saves or rewrites the source.
- Both modes share one workspace buffer, save state, external-conflict handling,
  compile flow and collaboration access rules. Visual mode never grants Edit
  access. Project outline selections jump to the heading in Visual. Protected
  source and preamble locations open at the relevant Code position.
- The visual surface fills the editor pane. Page edges and editing blocks have
  no decorative borders. The toolbar prioritizes undo, redo, bold and formulas.
  Secondary formatting and document details live in the More menu. The footer
  points to PDF for final layout.
- Visual follows static `\input` and `\include` paths in the project as one document.
  Edits still belong to a single source file. Switching to Code opens the file and
  position of the selected text or the current visual region. Visual uses the
  available editor width and flows continuously. TeX determines the final page
  layout in PDF.
- Supported edits include prose, headings, bold and underline on selected text,
  simple bulleted/numbered lists, abstract/quote content and existing title,
  author and date fields. Enter splits paragraphs or list items; an empty list
  item exits the list. Shift+Enter inserts a LaTeX line break. Backspace/Delete
  can join neighboring prose or items in the same list. Blank fields use UI
  placeholders, never example text inserted into the user's source.
- Visual edits patch only the affected source range. Switching or focusing must
  preserve every byte. Preambles, comments, custom commands, references and
  unsupported structures are retained, rather than regenerated from HTML.
  Paste accepts plain text and typed LaTeX-special characters are escaped.
- Chapters and sections open by default in document order on a continuous canvas.
  A chevron beside each heading with content toggles its section. Numbered headings
  follow the LaTeX source.
- Drag handles and their arrow keys reorder supported blocks within a file.
  Moving a heading moves its section and nested headings among its peers. Tables
  move with their captions and labels. Each move is a single undo step. Simple
  `\input` and `\include` links open project files.
- Standard `tabular` tables show their cells, alignment and rules in Visual.
  Users can edit text inside a cell. The table structure, caption, and labels
  stay in the source, and unfamiliar table layouts retain the Code fallback.
- Equations render locally through KaTeX with trust disabled and bounded macro
  expansion. The local formula panel inserts inline or display math and edits
  simple existing expressions using a symbol palette. Advanced math, complex
  tables, figures, custom environments, nested/custom lists and arbitrary TeX
  use protected blocks or inline tokens with a Code action.
- Undo/redo, save and formatting shortcuts work in Visual mode. Visual history
  survives a mode switch and resets when an external source replacement arrives.
  Vietnamese IME composition commits after composition ends. View-only fields
  remain readable and editing/insertion controls are disabled.
- Visual editing controls share the document header with the mode switch. At
  narrow widths, controls use compact labels or icons and the document scrolls
  within its panel. Controls have accessible names, focus states and reduced-motion
  support. Hover is never required to discover the Code action.

## 10. Save and external changes

Save states are `Saved`, `Modified`, `Saving…`, `Changed on disk`, and
`Save failed`.

- Routine successful saves remain quiet.
- A failed save preserves the editor buffer.
- A changed-on-disk conflict never chooses a side automatically.
- File switching and Compile must first resolve or successfully save dirty source.
- External clean-file changes reload from disk.
- External dirty-file changes retain the local buffer and show a recoverable alert.

## 11. Problems panel

Problems are grouped into errors and warnings but displayed in one keyboard
navigable list for the MVP. Each row contains severity icon, plain message, and
file/line. Clicking a row opens the source and places the cursor at the location.

Raw compiler output is collapsed under `Technical log`. Do not make the raw log
the default failure UI.

## 12. PDF preview

The PDF panel uses PDF.js rendered canvas content. Browser PDF plugins and
external viewers are not the embedded preview.

The top toolbar has a PDF/AI switch matching the editor's Code/Visual switch,
in the former Preview button position. Opening a project selects AI by default.
PDF preview and AI chat share the same resizable space and only one is visible
at a time. Compile and source-to-PDF navigation select PDF automatically, even
while chat is selected. Switching modes preserves the chat draft and PDF viewer.
Selecting either mode reopens the right panel if it was closed. AI chat currently
shows an explicit disconnected state and disables sending until an AI service
is connected.

PDF header controls:

- current page and total pages;
- editable current-page field for an optional direct jump;
- zoom out/in and fit to width (the default, follows panel resizing);
- stale indicator;
- close.

All pages are stacked in a continuous vertical scroll area. Track the current
page while scrolling; render only nearby canvases to keep long documents light.
Page buttons must not be required to read the next page.

Explorer/editor, editor/PDF, and editor/Problems dividers support pointer dragging,
arrow keys (Shift for larger steps), and double-click or Enter to reset. Save panel
dimensions at the end of a gesture. Keep at least 420px for the editor or overlay
PDF when the window cannot accommodate all panels; cap Problems to leave source
visible. The File outline retains its existing horizontal resize handle.

Keep the current PDF visible while compiling. If compilation creates a PDF, load
it automatically and show `With errors` if the build reports errors. If the build
produces no PDF or is cancelled, keep the previous preview and mark it `Out of
date`. Source changes also mark the preview `Out of date`.

## 13. Problems and error hierarchy

1. Inline editor diagnostic for a source location.
2. Problems panel for compile results.
3. Toast for a recoverable operation failure.
4. Full workspace state only when the project cannot be used.

Errors say what failed and what was preserved. Do not display raw stack traces,
internal IPC channel names, or absolute system paths unless the user asks for
technical details.

## 14. Empty and loading states

- No project: one focused explanation and `Open project folder` action.
- Empty folder: explain that no files exist; do not fabricate a template.
- No selected file: direct the user to the explorer.
- No PDF: provide Compile guidance.
- PDF loading: restrained spinner and text.
- Missing compiler image: explain that Docker Desktop must be running and that
  `npm run compiler:build` creates the required local image.

## 15. Save feedback

The workspace extends to the bottom of the window. Local projects show unsaved changes,
active saves, and save errors in the top bar. Shared projects show draft and save feedback
near the View, Edit, and Done controls.

Do not show branch names, commit hashes, remote status, container status, or server
ports in the workspace. Shared projects expose account and collaboration actions
through product labels; technical Git operations remain hidden.

## 16. Responsive desktop behavior

| Width | Behavior |
| --- | --- |
| 1280px+ | Explorer, editor, and optional PDF side by side |
| 960–1279px | PDF overlays the editor edge; editor remains usable |
| Below 960px | Unsupported as a packaged window minimum |

The app is desktop-only for this release. Touch-first and mobile layouts are not
implemented, but controls remain accessible at 200% zoom.

## 17. Accessibility

Target WCAG 2.2 AA.

- Logical DOM and tab order follow explorer → editor → PDF → Problems.
- Trees, buttons, selects, details, and status regions use native semantics.
- Icon-only controls have accessible names.
- Color never communicates severity or selection alone.
- Save failure and compile completion/failure are announced.
- Routine successful save is not announced.
- Focus-visible is never removed without replacement.
- Reduced motion removes looping decorative movement.
- Keyboard access must cover open, save, compile, cancel, file selection,
  diagnostics, PDF navigation, and panel close.

## 18. Security-visible UX

- Only a user-selected project folder can become the active workspace.
- File paths displayed in UI are project-relative.
- No arbitrary shell command or terminal is exposed.
- External links and new windows are blocked by default. GitHub authentication
  opens a validated GitHub App authorization URL in the system browser. Backend
  state/S256 PKCE and a separate desktop proof protect the isolated loopback
  handoff. Tokens stay in main and secrets stay on the backend.
- PDF artifacts are accessed through an opaque application URL.
- A rejected path operation produces a normal recoverable error, never fallback
  access outside the workspace.

## 19. Future capabilities

SyncTeX may add forward and inverse navigation to the existing editor and PDF
components. Shared project History reads Git on the desktop. Restore version remains future work. Cloud synchronization
may be added through a `SyncManager` that observes the same filesystem events.

These capabilities must not replace the filesystem as local source of truth or
introduce technical Git vocabulary into the ordinary workspace.

## 20. Implementation checklist

Before a feature is complete, verify:

- empty, populated, loading, success, error, and cancellation states;
- dirty-buffer preservation;
- external-file conflict behavior;
- keyboard-only operation;
- accessible names and status announcements;
- 200% zoom and reduced motion;
- narrow-window behavior;
- no Node or Electron object leaks into renderer code;
- no raw style value when a semantic token already exists;
- no business logic embedded in a React presentation component.
