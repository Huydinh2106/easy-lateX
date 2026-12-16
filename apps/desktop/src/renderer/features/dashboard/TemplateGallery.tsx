import { ArrowUpRight, ChevronLeft, ChevronRight, Search, SearchX, ZoomIn, ZoomOut } from "lucide-react";
import { useState } from "react";
import { projectTemplates, templateCategories, type ProjectTemplate, type TemplateCategory } from "../../../templates/catalog";
import "./templates.css";

const languageNames = { vi: "Tiếng Việt", en: "English" };
const previews = import.meta.glob<string>("../../../templates/*/page-*.webp", {
  eager: true, import: "default"
});

function searchable(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

const gallery = projectTemplates.map(template => ({
  template,
  text: searchable([template.title, template.description, template.category, template.keywords,
    languageNames[template.language]].join(" ")),
  pages: Object.keys(previews)
    .filter(path => path.includes(`/${template.id}/`))
    .sort()
    .map(path => previews[path])
}));

interface TemplateGalleryProps {
  busy: boolean;
  onChoose(template: ProjectTemplate): void;
}

export function TemplateGallery({ busy, onChoose }: TemplateGalleryProps) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<TemplateCategory | "All">("All");
  const [language, setLanguage] = useState("");
  const words = searchable(query.trim()).split(/\s+/);
  const matches = gallery.filter(({ template, text }) => {
    if (category !== "All" && template.category !== category) return false;
    if (language && template.language !== language) return false;
    return words.every(word => text.includes(word));
  });

  return (
    <section aria-label="Project templates" className="template-gallery">
      <div className="dashboard-projects-toolbar">
        <div className="dashboard-filter" role="group" aria-label="Template category">
          {(["All", ...templateCategories] as const).map(value => (
            <button key={value} type="button" aria-pressed={category === value}
              className={category === value ? "dashboard-filter-active" : ""}
              onClick={() => setCategory(value)}>{value}</button>
          ))}
        </div>
        <span className="template-count" role="status">
          {matches.length} {matches.length === 1 ? "template" : "templates"}
        </span>
        <label className="dashboard-search">
          <Search aria-hidden="true" />
          <input type="search" value={query} onChange={event => setQuery(event.target.value)}
            placeholder="Search templates…" aria-label="Search templates" />
        </label>
        <select className="template-language" aria-label="Template language" value={language}
          onChange={event => setLanguage(event.target.value)}>
          <option value="">All languages</option>
          <option value="vi">Tiếng Việt</option>
          <option value="en">English</option>
        </select>
      </div>
      {matches.length ? (
        <div className="template-grid">
          {matches.map(({ template, pages }) => (
            <button key={template.id} type="button" className="template-card" disabled={busy}
              data-category={template.category} onClick={() => onChoose(template)} aria-haspopup="dialog">
              <span className="template-cover">
                <img src={pages[0]} loading="lazy" alt="" />
              </span>
              <span className="template-caption">
                <strong lang={template.language}>{template.title}</strong>
                <small>{languageNames[template.language]} · {pages.length} {pages.length === 1 ? "page" : "pages"}</small>
                <ArrowUpRight aria-hidden="true" />
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="dashboard-empty">
          <span className="dashboard-empty-icon"><SearchX aria-hidden="true" /></span>
          <h2>No matching templates</h2>
          <p>Try another keyword, category or language.</p>
          <button type="button" className="button button-secondary"
            onClick={() => { setQuery(""); setCategory("All"); setLanguage(""); }}>Clear filters</button>
        </div>
      )}
    </section>
  );
}

export function TemplatePreview({ template }: { template: ProjectTemplate }) {
  const pages = gallery.find(item => item.template.id === template.id)?.pages ?? [];
  const [page, setPage] = useState(0);
  const [zoom, setZoom] = useState(false);
  const zoomLabel = zoom ? "Fit page" : "Zoom in";
  return (
    <div className="template-preview" data-category={template.category}>
      <div key={page} className={zoom ? "template-page template-page-zoom" : "template-page"}>
        <img src={pages[page]} alt={`${template.title}, page ${page + 1}`} />
      </div>
      <div className="template-preview-controls">
        {pages.length > 1 && (
          <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => setPage(page - 1)}>
            <ChevronLeft aria-hidden="true" />
          </button>
        )}
        <span aria-live="polite">Page {page + 1} of {pages.length}</span>
        {pages.length > 1 && (
          <button type="button" aria-label="Next page" disabled={page === pages.length - 1} onClick={() => setPage(page + 1)}>
            <ChevronRight aria-hidden="true" />
          </button>
        )}
        <button type="button" aria-label={zoomLabel} title={zoomLabel} onClick={() => setZoom(!zoom)}>
          {zoom ? <ZoomOut aria-hidden="true" /> : <ZoomIn aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
