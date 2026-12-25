import { editorText as t } from "@/i18n";

import { Children, isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import styles from "./save-note.module.css";

const languages: Record<string, string> = {
  js: "JavaScript",
  javascript: "JavaScript",
  ts: "TypeScript",
  typescript: "TypeScript",
  jsx: "JSX",
  tsx: "TSX",
  py: "Python",
  python: "Python",
  json: "JSON",
  html: "HTML",
  css: "CSS",
  sql: "SQL",
  bash: "Bash",
  sh: "Shell",
  shell: "Shell",
  go: "Go",
  rust: "Rust",
  java: "Java",
  kotlin: "Kotlin",
  swift: "Swift",
  yaml: "YAML",
  yml: "YAML",
  md: "Markdown",
  markdown: "Markdown",
  cpp: "C++",
  c: "C",
  csharp: "C#",
  ruby: "Ruby",
  php: "PHP",
};

/** Approved Review 7 presentation; the header is excluded from note capture. */
export function AnswerCode({ children }: { children?: ReactNode }) {
  const code = Children.toArray(children).find(isValidElement);
  const className = isValidElement<{ className?: string }>(code) ? code.props.className : "";
  const language = languages[className?.match(/language-([\w+#-]+)/)?.[1]?.toLowerCase() ?? ""] ?? t("Код");
  const pre = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(false), 2000);
      return () => clearTimeout(timer);
    }
  }, [copied]);
  return (
    <div className="chat-code" data-code-block>
      <div className={styles.codeHeader} data-code-header>
        <span className="ui-meta font-medium">{language}</span>
        <div className="chat-code-actions">
          <Button
            variant="ghost"
            aria-label={copied ? t("Код скопирован") : t("Копировать код")}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(pre.current?.textContent ?? "");
                setCopied(true);
                setFailed(false);
              } catch {
                setFailed(true);
              }
            }}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span>{copied ? t("Скопировано") : t("Копировать")}</span>
          </Button>
        </div>
      </div>
      <pre ref={pre} tabIndex={0} aria-label={t("Блок кода") + " · " + language}>
        {children}
      </pre>
      {failed && (
        <p data-code-feedback role="status" className="ui-meta p-3">
          {t("Не удалось скопировать. Выделите код вручную.")}
        </p>
      )}
    </div>
  );
}
