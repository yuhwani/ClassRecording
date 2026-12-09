import { Children, isValidElement, type ReactNode } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** A 요약/정리 노트 with a table of contents (its `## ` headings) on the left. */

const plain = (s: string) => s.replace(/[*_`]/g, "").trim();
const anchor = (s: string) => `sec-${plain(s).replace(/\s+/g, "-")}`;

function textOf(node: ReactNode): string {
  return Children.toArray(node).map((c) => {
    if (typeof c === "string" || typeof c === "number") return String(c);
    if (isValidElement<{ children?: ReactNode }>(c)) return textOf(c.props.children);
    return "";
  }).join("");
}

export function NoteDoc({ markdown, meta }: { markdown: string; meta?: ReactNode }) {
  const heads = [...markdown.matchAll(/^## (.+)$/gm)].map((m) => plain(m[1]));
  const jump = (h: string) => document.getElementById(anchor(h))?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <div className={heads.length > 1 ? "doc-layout" : ""}>
      {heads.length > 1 && (
        <nav className="toc">
          <div className="toc-title">목차</div>
          {heads.map((h, i) => (
            <button key={i} className="toc-item" onClick={() => jump(h)}><span className="toc-label">{h}</span></button>
          ))}
        </nav>
      )}
      <article className="markdown">
        {meta}
        <ReactMarkdown remarkPlugins={[remarkGfm]}
          components={{ h2: ({ children }) => <h2 id={anchor(textOf(children))}>{children}</h2> }}>
          {markdown}
        </ReactMarkdown>
      </article>
    </div>
  );
}
