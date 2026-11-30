export function WindowTitleBar({ title }: { title: string }) {
  return <div className="window-titlebar">
    <div className="window-project-title" title={title}>{title}</div>
  </div>;
}
