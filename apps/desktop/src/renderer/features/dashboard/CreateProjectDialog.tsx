import { AlertCircle } from "lucide-react";
import { useState } from "react";
import { projectTemplates, templateCategories, type ProjectTemplate } from "../../../templates/catalog";
import { Dialog } from "../../components/Dialog";
import { TemplatePreview } from "./TemplateGallery";

export interface ProjectCreationProps {
  projectsDirectory: string;
  error: string | null;
  onCreateProject(name: string, templateId?: string): Promise<boolean>;
  onChooseProjectsDirectory(): Promise<string | null>;
  onDismissError(): void;
}

interface CreateProjectDialogProps extends ProjectCreationProps {
  initialTemplate: ProjectTemplate | "blank";
  onClose(): void;
}

export function CreateProjectDialog(props: CreateProjectDialogProps) {
  const initial = props.initialTemplate === "blank" ? undefined : props.initialTemplate;
  const [template, setTemplate] = useState(initial);
  const [projectName, setProjectName] = useState(initial?.title ?? "");
  const [creating, setCreating] = useState(false);

  const changeTemplate = (id: string) => {
    const next = projectTemplates.find(item => item.id === id);
    if (!projectName || projectName === template?.title) setProjectName(next?.title ?? "");
    setTemplate(next);
    props.onDismissError();
  };

  const close = () => {
    if (creating) return;
    props.onDismissError();
    props.onClose();
  };

  const createProject = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!projectName.trim() || creating) return;
    setCreating(true);
    try {
      const created = template
        ? await props.onCreateProject(projectName, template.id)
        : await props.onCreateProject(projectName);
      if (created) props.onClose();
    } finally {
      setCreating(false);
    }
  };

  return (
    <Dialog title="Create a LaTeX project" description="A new folder with main.tex will be created on this device."
      closeLabel="Close" busy={creating} onClose={close}>
      {template && <TemplatePreview key={template.id} template={template} />}
      <form className="project-dialog-fields" onSubmit={event => void createProject(event)}>
        <label className="dashboard-dialog-field">
          <span>Project name</span>
          <input value={projectName} disabled={creating} onFocus={event => event.target.select()}
            onChange={event => { setProjectName(event.target.value); if (props.error) props.onDismissError(); }}
            placeholder="My research paper" maxLength={80} />
        </label>
        <label className="dashboard-dialog-field">
          <span>Template</span>
          <select value={template?.id ?? ""} disabled={creating} onChange={event => changeTemplate(event.target.value)}>
            <option value="">Blank document</option>
            {templateCategories.map(category => (
              <optgroup key={category} label={category}>
                {projectTemplates.filter(item => item.category === category).map(item => (
                  <option key={item.id} value={item.id} lang={item.language}>{item.title}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        {template && <p className="template-description" lang={template.language}>{template.description}</p>}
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
          <button className="button button-secondary" type="button" onClick={close} disabled={creating}>Cancel</button>
          <button className="button button-primary" type="submit" disabled={creating || !projectName.trim()}>{creating ? "Creating…" : "Create project"}</button>
        </footer>
      </form>
    </Dialog>
  );
}
