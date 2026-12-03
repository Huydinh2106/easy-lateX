import { Check, Copy } from "lucide-react";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from "react";
import { renderMath } from "../editor/visual/mathPreview";
import {
  parseMarkdown,
  type InlineNode,
  type MarkdownBlock,
  type TableAlignment
} from "./aiMarkdownParser";

const LATEX_LANGUAGES = new Set(["latex", "tex", "ltx", "sty", "cls"]);

function formatLanguageLabel(language: string): string {
  if (!language) return "text";
  return language;
}

function AiMath({
  content,
  raw,
  display = false
}: {
  content: string;
  raw: string;
  display?: boolean;
}) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [rendered, setRendered] = useState(false);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (!content.trim()) {
      host.replaceChildren();
      setRendered(false);
      return;
    }
    const delimited = display ? `$$${content}$$` : `$${content}$`;
    setRendered(renderMath(host, delimited, display));
  }, [content, display]);

  if (display) {
    return (
      <div className="ai-math-display" data-math-display="true">
        <span ref={hostRef} className="ai-math-host" hidden={!rendered} />
        {!rendered ? (
          <pre className="ai-math-fallback-block">
            <code>{raw}</code>
          </pre>
        ) : null}
      </div>
    );
  }

  return (
    <span className="ai-math-inline" data-math-inline="true">
      <span ref={hostRef} className="ai-math-host" hidden={!rendered} />
      {!rendered ? <code className="ai-inline-code ai-math-fallback">{raw}</code> : null}
    </span>
  );
}

function AiCodeBlock({
  language,
  content,
  streaming = false
}: {
  language: string;
  content: string;
  streaming?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const isLatex = LATEX_LANGUAGES.has(language);
  const isMermaid = language === "mermaid";

  useEffect(() => {
    setCopied(false);
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [content]);

  const handleCopy = () => {
    if (!navigator.clipboard?.writeText) return;
    void navigator.clipboard
      .writeText(content)
      .then(() => {
        setCopied(true);
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          setCopied(false);
          timerRef.current = null;
        }, 1600);
      })
      .catch(() => undefined);
  };

  const codeClassName = [
    "ai-code-content",
    isLatex ? "ai-code-latex" : "",
    isMermaid ? "ai-code-mermaid" : ""
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={`ai-code-block${isLatex ? " ai-code-block-latex" : ""}${isMermaid ? " ai-code-block-mermaid" : ""}`}
      data-language={language || "text"}
      data-streaming={streaming ? "true" : undefined}
    >
      <div className="ai-code-header">
        <span className="ai-code-lang">{formatLanguageLabel(language)}</span>
        <button
          type="button"
          className={`ai-code-copy${copied ? " is-copied" : ""}`}
          onClick={handleCopy}
          aria-label="Copy code"
        >
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
      </div>
      <pre className="ai-code-pre">
        <code className={codeClassName}>{content}</code>
      </pre>
    </div>
  );
}

function renderInlineNodes(nodes: InlineNode[]): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return <Fragment key={index}>{node.value}</Fragment>;
      case "break":
        return <br key={index} />;
      case "strong":
        return <strong key={index}>{renderInlineNodes(node.children)}</strong>;
      case "em":
        return <em key={index}>{renderInlineNodes(node.children)}</em>;
      case "del":
        return <del key={index}>{renderInlineNodes(node.children)}</del>;
      case "code":
        return (
          <code key={index} className="ai-inline-code">
            {node.value}
          </code>
        );
      case "math":
        return <AiMath key={index} content={node.content} raw={node.raw} display={Boolean(node.display)} />;
      case "link":
        return (
          <a
            key={index}
            className="ai-link"
            href={node.href}
            title={node.title ?? node.href}
            target="_blank"
            rel="noopener noreferrer"
          >
            {renderInlineNodes(node.children)}
          </a>
        );
    }
  });
}

function alignmentStyle(alignment: TableAlignment | undefined): { textAlign: "left" | "center" | "right" } | undefined {
  if (!alignment) return undefined;
  return { textAlign: alignment };
}

function AiTable({
  alignments,
  headers,
  rows
}: {
  alignments: TableAlignment[];
  headers: InlineNode[][];
  rows: InlineNode[][][];
}) {
  return (
    <div className="ai-table-scroll" tabIndex={0} role="region" aria-label="Markdown table">
      <table className="ai-table">
        <thead>
          <tr>
            {headers.map((cell, colIndex) => {
              const align = alignments[colIndex] ?? null;
              return (
                <th
                  key={colIndex}
                  scope="col"
                  style={alignmentStyle(align)}
                  data-align={align ?? undefined}
                >
                  {renderInlineNodes(cell)}
                </th>
              );
            })}
          </tr>
        </thead>
        {rows.length > 0 ? (
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {row.map((cell, colIndex) => {
                  const align = alignments[colIndex] ?? null;
                  return (
                    <td
                      key={colIndex}
                      style={alignmentStyle(align)}
                      data-align={align ?? undefined}
                    >
                      {renderInlineNodes(cell)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        ) : null}
      </table>
    </div>
  );
}

function renderHeading(level: 1 | 2 | 3 | 4 | 5 | 6, children: InlineNode[], key: number): ReactNode {
  const className = `ai-heading ai-heading-${level}`;
  const content = renderInlineNodes(children);
  switch (level) {
    case 1:
      return <h1 key={key} className={className}>{content}</h1>;
    case 2:
      return <h2 key={key} className={className}>{content}</h2>;
    case 3:
      return <h3 key={key} className={className}>{content}</h3>;
    case 4:
      return <h4 key={key} className={className}>{content}</h4>;
    case 5:
      return <h5 key={key} className={className}>{content}</h5>;
    case 6:
      return <h6 key={key} className={className}>{content}</h6>;
  }
}

function renderBlocks(blocks: MarkdownBlock[], streaming: boolean): ReactNode[] {
  return blocks.map((block, index) => {
    const isLast = index === blocks.length - 1;

    switch (block.type) {
      case "heading":
        return renderHeading(block.level, block.children, index);

      case "paragraph":
        return (
          <p key={index} className="ai-paragraph">
            {renderInlineNodes(block.children)}
          </p>
        );

      case "code":
        return (
          <AiCodeBlock
            key={index}
            language={block.language}
            content={block.content}
            streaming={streaming && isLast && !block.closed}
          />
        );

      case "math":
        return (
          <AiMath
            key={index}
            content={block.content}
            raw={block.raw}
            display
          />
        );

      case "blockquote":
        return (
          <blockquote key={index} className="ai-blockquote">
            {renderBlocks(block.blocks, streaming && isLast)}
          </blockquote>
        );

      case "list": {
        const ListTag = block.ordered ? "ol" : "ul";
        const isTaskList = block.items.some((item) => item.checked !== undefined);
        return (
          <ListTag
            key={index}
            className={`ai-list${block.ordered ? " ai-list-ordered" : " ai-list-unordered"}${isTaskList ? " ai-task-list" : ""}`}
            start={block.ordered && block.start !== 1 ? block.start : undefined}
          >
            {block.items.map((item, itemIndex) => {
              const singleParagraph =
                item.blocks.length === 1 && item.blocks[0]?.type === "paragraph"
                  ? item.blocks[0]
                  : null;

              const itemContent = singleParagraph ? (
                renderInlineNodes(singleParagraph.children)
              ) : (
                <div className="ai-list-item-blocks">
                  {renderBlocks(item.blocks, streaming && isLast && itemIndex === block.items.length - 1)}
                </div>
              );

              if (item.checked !== undefined) {
                return (
                  <li key={itemIndex} className="ai-list-item ai-task-item">
                    <input
                      type="checkbox"
                      className="ai-task-checkbox"
                      checked={item.checked}
                      disabled
                      readOnly
                      aria-label={item.checked ? "Completed task" : "Incomplete task"}
                    />
                    <span className="ai-task-label">{itemContent}</span>
                  </li>
                );
              }

              return (
                <li key={itemIndex} className="ai-list-item">
                  {itemContent}
                </li>
              );
            })}
          </ListTag>
        );
      }

      case "table":
        return (
          <AiTable
            key={index}
            alignments={block.alignments}
            headers={block.headers}
            rows={block.rows}
          />
        );

      case "hr":
        return <hr key={index} className="ai-hr" />;
    }
  });
}

export interface AiMarkdownProps {
  content: string;
  streaming?: boolean | undefined;
}

export const AiMarkdown = memo(function AiMarkdown({ content, streaming = false }: AiMarkdownProps) {
  const blocks = useMemo(() => parseMarkdown(content), [content]);
  if (blocks.length === 0) return null;

  return <div className="ai-markdown">{renderBlocks(blocks, streaming)}</div>;
});
