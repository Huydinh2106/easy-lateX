import {
  AlertCircle,
  ArrowUpRight,
  ChevronsUpDown,
  FilePlus2,
  FileText,
  FolderOpen,
  GraduationCap,
  Grid2X2,
  List,
  LogIn,
  LogOut,
  LockKeyhole,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  Star,
  User,
  X
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Account, RecentProject } from "@easy-latex/shared-types";

import logoUrl from "../../assets/easy-latex-icon.svg";
import { renderPdfCover } from "../pdf/renderPdfCover";

type ProjectFilter = "all" | "available" | "missing";
type ProjectView = "list" | "grid";

const VIEW_STORAGE_KEY = "easy-latex:dashboard-view";

function readInitialView(): ProjectView {
  try {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored === "list" || stored === "grid") return stored;
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return "grid";
}

interface ProjectDashboardProps {
  account: Account | null;
  sessionPersistence?: "secure" | "memory" | undefined;
  busy: boolean;
  sidebarCollapsed: boolean;
  onToggleSidebar(): void;
  onSignIn(): void;
  onSignOut(): void;
  recentProjects: RecentProject[];
  projectsDirectory: string;
  error: string | null;
  onCreateProject(name: string): Promise<boolean>;
  onChooseProjectsDirectory(): Promise<string | null>;
  onOpenProject(): Promise<void>;
  onOpenRecent(workspacePath: string): Promise<boolean>;
  onForgetRecent(workspacePath: string): Promise<void>;
  onProjectCoverSaved(workspacePath: string, coverUrl: string): void;
  onDismissError(): void;
}

function compactPath(workspacePath: string): string {
  const parts = workspacePath.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 3) return workspacePath;
  return `…/${parts.slice(-3).join("/")}`;
}

export function ProjectDashboard(props: ProjectDashboardProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ProjectFilter>("all");
  const [view, setView] = useState<ProjectView>(readInitialView);
  const [lastAttempt, setLastAttempt] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [projectName, setProjectName] = useState("");
  const [creating, setCreating] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [brokenCovers, setBrokenCovers] = useState<Record<string, boolean>>({});
  const accountMenuRef = useRef<HTMLDivElement>(null);
  const backfilledPathsRef = useRef<Set<string>>(new Set());
  const { busy, onDismissError, onOpenProject, onProjectCoverSaved } = props;
  const macMenu = window.macMenu;
  const sidebarCollapsed = Boolean(macMenu && props.sidebarCollapsed);
  const sidebarToggleLabel = sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar";
  const sidebarLabelClass = sidebarCollapsed ? "visually-hidden" : undefined;

  const total = props.recentProjects.length;
  const shortcutLabel = macMenu ? "⌘N" : "Ctrl N";

  const projects = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return props.recentProjects.filter((project) => {
      if (filter === "available" && !project.available) return false;
      if (filter === "missing" && project.available) return false;
      return !needle
        || project.name.toLocaleLowerCase().includes(needle)
        || project.workspacePath.toLocaleLowerCase().includes(needle);
    });
  }, [filter, props.recentProjects, query]);

  const changeView = (next: ProjectView) => {
    setView(next);
    try {
      window.localStorage.setItem(VIEW_STORAGE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
  };

  useEffect(() => {
    const cachedPdfForCover = window.desktop?.project?.cachedPdfForCover;
    const saveCover = window.desktop?.project?.saveCover;
    if (typeof cachedPdfForCover !== "function" || typeof saveCover !== "function") return;
    const candidates = props.recentProjects.filter((project) => (
      project.available
      && project.hasCachedPdf
      && !project.coverUrl
      && !backfilledPathsRef.current.has(project.workspacePath)
    ));
    if (candidates.length === 0) return;

    let cancelled = false;
    void (async () => {
      for (const project of candidates) {
        if (cancelled) break;
        backfilledPathsRef.current.add(project.workspacePath);
        try {
          const source = await cachedPdfForCover(project.workspacePath);
          if (!source || cancelled) continue;
          const imageBytes = await renderPdfCover(source.pdfUrl);
          if (!imageBytes || imageBytes.byteLength === 0 || cancelled) continue;
          const coverUrl = await saveCover({
            workspacePath: project.workspacePath,
            imageBytes,
            compiledAt: source.compiledAt
          });
          if (coverUrl && !cancelled) {
            onProjectCoverSaved(project.workspacePath, coverUrl);
          }
        } catch {
          // Skip projects whose cached PDF cannot be rendered right now.
        }
      }
    })();

    return () => { cancelled = true; };
  }, [props.recentProjects, onProjectCoverSaved]);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(event.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAccountMenuOpen(false);
    };
    window.addEventListener("mousedown", handleClickOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("mousedown", handleClickOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [accountMenuOpen]);

  const newProject = useCallback(() => {
    setLastAttempt(null);
    onDismissError();
    setProjectName("");
    setCreateOpen(true);
  }, [onDismissError]);

  const canOpenProjects = !busy && !createOpen;
  useEffect(() => {
    if (!macMenu) return;
    void macMenu.update({ screen: "projects", canOpenProjects })
      .catch(error => console.error("Could not update the macOS menu", error));
  }, [macMenu, canOpenProjects]);

  useEffect(() => {
    if (macMenu) return macMenu.onCommand(command => {
      if (!canOpenProjects) return;
      if (command === "newProject") newProject();
      if (command === "openProject") void onOpenProject();
    });
    const handleShortcut = (event: KeyboardEvent): void => {
      if (busy) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === "n") {
        event.preventDefault();
        newProject();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [macMenu, busy, canOpenProjects, newProject, onOpenProject]);

  const openRecent = async (workspacePath: string): Promise<void> => {
    setLastAttempt(workspacePath);
    await props.onOpenRecent(workspacePath);
  };

  const createProject = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!projectName.trim() || creating) return;
    setCreating(true);
    const created = await props.onCreateProject(projectName);
    setCreating(false);
    if (created) setCreateOpen(false);
  };

  return (
    <div className={sidebarCollapsed ? "dashboard-shell dashboard-sidebar-collapsed" : "dashboard-shell"}>
      <aside id="dashboard-sidebar" className="dashboard-sidebar">
        <div className="dashboard-brand">
          <img className="dashboard-brand-mark" src={logoUrl} alt="" />
          <strong>Easy LaTeX</strong>
          {macMenu ? (
            <button
              className="button dashboard-sidebar-toggle"
              type="button"
              aria-controls="dashboard-sidebar"
              aria-expanded={!sidebarCollapsed}
              aria-label={sidebarToggleLabel}
              title={sidebarToggleLabel}
              onClick={() => {
                setAccountMenuOpen(false);
                props.onToggleSidebar();
              }}
            >
              {sidebarCollapsed ? <PanelLeftOpen aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
            </button>
          ) : null}
        </div>

        <nav className="dashboard-nav" aria-label="Workspace">
          <span className="dashboard-nav-label">Workspace</span>
          <button className="dashboard-nav-item" type="button" aria-current="page" title={sidebarCollapsed ? "Projects" : undefined}>
            <FileText aria-hidden="true" />
            <span className={sidebarLabelClass}>Projects</span>
          </button>
          <button className="dashboard-nav-item" type="button" disabled title="Starred projects are not enabled yet">
            <Star aria-hidden="true" />
            <span className={sidebarLabelClass}>Starred</span>
          </button>
          <button className="dashboard-nav-item" type="button" disabled title="Project templates are not enabled yet">
            <GraduationCap aria-hidden="true" />
            <span className={sidebarLabelClass}>Templates</span>
          </button>
        </nav>

        <div className="dashboard-sidebar-footer" ref={accountMenuRef}>
          {props.account ? (
            <div className="dashboard-account-wrapper">
              {accountMenuOpen ? (
                <div className="dashboard-account-menu" role="menu" aria-label="Account menu">
                  <div className="dashboard-account-menu-header">
                    <span className="dashboard-avatar" aria-hidden="true">
                      {props.account.displayName.slice(0, 2).toUpperCase()}
                    </span>
                    <div className="dashboard-account-menu-meta">
                      <strong>{props.account.displayName}</strong>
                      <small>{props.account.email}</small>
                    </div>
                  </div>
                  <div className="dashboard-account-menu-divider" />
                  {props.sessionPersistence === "memory" ? (
                    <p className="dashboard-session-notice"><LockKeyhole aria-hidden="true" />Sign in again after closing the app.</p>
                  ) : null}
                  <button
                    className="dashboard-account-menu-item dashboard-account-menu-signout"
                    type="button"
                    role="menuitem"
                    disabled={props.busy}
                    onClick={() => {
                      setAccountMenuOpen(false);
                      props.onSignOut();
                    }}
                  >
                    <LogOut aria-hidden="true" />
                    <span>Sign out</span>
                  </button>
                </div>
              ) : null}

              <button
                className="dashboard-account-trigger"
                type="button"
                aria-expanded={accountMenuOpen}
                aria-haspopup="menu"
                aria-label={sidebarCollapsed ? props.account.displayName : undefined}
                onClick={() => setAccountMenuOpen((prev) => !prev)}
                title="Account menu"
              >
                <span className="dashboard-avatar" aria-hidden="true">
                  {props.account.displayName.slice(0, 2).toUpperCase()}
                </span>
                <span className="dashboard-account-name">{props.account.displayName}</span>
                <ChevronsUpDown className="dashboard-account-chevron" aria-hidden="true" />
              </button>
            </div>
          ) : (
            <div className="dashboard-guest-panel">
              <div className="dashboard-account-info">
                <span className="dashboard-avatar dashboard-avatar-guest" aria-hidden="true">
                  <User aria-hidden="true" />
                </span>
                <span className="dashboard-account-name">Local workspace</span>
              </div>
              <button
                className="button button-secondary dashboard-signin-btn"
                type="button"
                disabled={props.busy}
                title={sidebarCollapsed ? "Sign in" : undefined}
                onClick={props.onSignIn}
              >
                <LogIn aria-hidden="true" />
                <span className={sidebarLabelClass}>Sign in</span>
              </button>
            </div>
          )}
        </div>
      </aside>

      <section className="dashboard-stage">
        <main className="dashboard-main">
          <header className="dashboard-page-heading">
            <h1>Projects</h1>
            <div className="dashboard-heading-actions">
              <button className="button button-secondary dashboard-new-project" type="button" disabled={props.busy} onClick={() => void props.onOpenProject()}>
                <FolderOpen aria-hidden="true" />
                <span>Open project</span>
              </button>
              <button className="button button-primary dashboard-new-project" type="button" disabled={props.busy} onClick={newProject}>
                <Plus aria-hidden="true" />
                <span>New project</span>
                <kbd className="dashboard-btn-kbd" aria-hidden="true">{shortcutLabel}</kbd>
              </button>
            </div>
          </header>

          {props.error ? (
            <div className="dashboard-error" role="alert">
              <AlertCircle aria-hidden="true" />
              <span><strong>Project action failed.</strong><small>{props.error}</small></span>
              {lastAttempt ? (
                <button className="button button-secondary" type="button" onClick={() => void openRecent(lastAttempt)}><RefreshCw aria-hidden="true" /> Retry</button>
              ) : (
                <button className="dashboard-dismiss" type="button" onClick={props.onDismissError} aria-label="Dismiss error"><X aria-hidden="true" /></button>
              )}
            </div>
          ) : null}

          <section className="dashboard-projects" aria-label="Recent projects">
            <div className="dashboard-projects-toolbar">
              <div className="dashboard-section-title"><strong>Continue writing</strong><span>{projects.length} of {total} projects</span></div>
              <label className="dashboard-search">
                <Search aria-hidden="true" />
                <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search projects…" aria-label="Search projects" />
              </label>
              <div className="dashboard-filter" role="tablist" aria-label="Project availability">
                {(["all", "available", "missing"] as const).map((value) => (
                  <button key={value} className={filter === value ? "dashboard-filter-active" : ""} type="button" role="tab" aria-selected={filter === value} onClick={() => setFilter(value)}>
                    {value === "all" ? "All" : value === "available" ? "Available" : "Missing"}
                  </button>
                ))}
              </div>
              <div className="dashboard-view-toggle" aria-label="Project view">
                <button className={view === "list" ? "dashboard-view-active" : ""} type="button" onClick={() => changeView("list")} aria-label="List view" aria-pressed={view === "list"}><List aria-hidden="true" /></button>
                <button className={view === "grid" ? "dashboard-view-active" : ""} type="button" onClick={() => changeView("grid")} aria-label="Grid view" aria-pressed={view === "grid"}><Grid2X2 aria-hidden="true" /></button>
              </div>
            </div>

            <div className={`dashboard-project-list dashboard-project-list-${view}`}>
              {projects.length > 0 ? projects.map((project) => {
                const coverUrl = project.coverUrl && !brokenCovers[project.coverUrl] ? project.coverUrl : undefined;
                return (
                  <article className="dashboard-project-card" key={project.workspacePath}>
                    <button
                      className="dashboard-project-open"
                      type="button"
                      disabled={props.busy}
                      onClick={() => void openRecent(project.workspacePath)}
                      title={project.workspacePath}
                    >
                      {view === "grid" ? (
                        <span className="dashboard-project-cover" aria-hidden="true">
                          {coverUrl ? (
                            <span className="dashboard-project-cover-sheet">
                              <img
                                className="dashboard-project-cover-image"
                                src={coverUrl}
                                alt=""
                                loading="lazy"
                                onError={() => setBrokenCovers((prev) => ({ ...prev, [coverUrl]: true }))}
                              />
                            </span>
                          ) : (
                            <span className="dashboard-project-cover-placeholder">
                              <span className="dashboard-project-cover-badge"><FileText aria-hidden="true" /></span>
                              <span className="dashboard-project-cover-lines">
                                <span />
                                <span />
                                <span />
                              </span>
                            </span>
                          )}
                        </span>
                      ) : coverUrl ? (
                        <span className="dashboard-project-thumb" aria-hidden="true">
                          <img
                            className="dashboard-project-thumb-image"
                            src={coverUrl}
                            alt=""
                            loading="lazy"
                            onError={() => setBrokenCovers((prev) => ({ ...prev, [coverUrl]: true }))}
                          />
                        </span>
                      ) : (
                        <span className="dashboard-project-icon"><FolderOpen aria-hidden="true" /></span>
                      )}

                      <span className="dashboard-project-copy">
                        <strong>{project.name}</strong>
                        <small>{compactPath(project.workspacePath)}</small>
                      </span>
                      <span className="visually-hidden">
                        {project.available ? "On this device" : "Folder missing"}
                      </span>
                      {!project.available ? (
                        <span className="dashboard-project-missing-badge">Folder missing</span>
                      ) : null}
                      <ArrowUpRight className="dashboard-project-arrow" aria-hidden="true" />
                    </button>

                    <button
                      className="dashboard-project-forget"
                      type="button"
                      disabled={props.busy}
                      onClick={() => void props.onForgetRecent(project.workspacePath)}
                      aria-label={`Remove ${project.name} from recent projects`}
                      title="Remove from recents"
                    >
                      <X aria-hidden="true" />
                    </button>
                  </article>
                );
              }) : (
                <div className="dashboard-empty">
                  <span className="dashboard-empty-icon"><FilePlus2 aria-hidden="true" /></span>
                  <h2>{query || filter !== "all" ? "No matching projects" : "Create your first project"}</h2>
                  <p>{query || filter !== "all" ? "Try a different search or availability filter." : "Create a new LaTeX project, or open an existing folder on this device."}</p>
                  {!query && filter === "all" ? (
                    <div className="dashboard-empty-actions">
                      <button className="button button-primary button-large" type="button" onClick={newProject}><Plus aria-hidden="true" /> New project</button>
                      <button className="button button-secondary button-large" type="button" onClick={() => void props.onOpenProject()}><FolderOpen aria-hidden="true" /> Open existing</button>
                    </div>
                  ) : null}
                </div>
              )}
            </div>
          </section>
        </main>
      </section>

      {createOpen ? (
        <div className="dashboard-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !creating) setCreateOpen(false); }}>
          <form className="dashboard-dialog" role="dialog" aria-modal="true" aria-labelledby="create-project-title" onSubmit={(event) => void createProject(event)}>
            <header className="dashboard-dialog-header">
              <div>
                <h2 id="create-project-title">Create a LaTeX project</h2>
                <p>A new folder with main.tex will be created on this device.</p>
              </div>
              <button type="button" onClick={() => setCreateOpen(false)} disabled={creating} aria-label="Close"><X aria-hidden="true" /></button>
            </header>
            <label className="dashboard-dialog-field">
              <span>Project name</span>
              <input autoFocus value={projectName} onChange={(event) => { setProjectName(event.target.value); if (props.error) props.onDismissError(); }} placeholder="My research paper" maxLength={80} />
            </label>
            {props.projectsDirectory ? (
              <div className="dashboard-location-field">
                <span>Save new projects to</span>
                <div>
                  <code title={props.projectsDirectory}>{props.projectsDirectory}</code>
                  <button className="button button-secondary" type="button" disabled={creating} onClick={() => void props.onChooseProjectsDirectory()}>
                    Change folder
                  </button>
                </div>
              </div>
            ) : null}
            {props.error ? <p className="dashboard-dialog-error" role="alert"><AlertCircle aria-hidden="true" /> {props.error}</p> : null}
            <footer className="dashboard-dialog-actions">
              <button className="button button-secondary" type="button" onClick={() => setCreateOpen(false)} disabled={creating}>Cancel</button>
              <button className="button button-primary" type="submit" disabled={creating || !projectName.trim()}>{creating ? "Creating…" : "Create project"}</button>
            </footer>
          </form>
        </div>
      ) : null}
    </div>
  );
}
