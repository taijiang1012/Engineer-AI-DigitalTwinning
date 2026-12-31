import { useCallback, useMemo, useState, type ReactNode } from "react";
import { FileText } from "lucide-react";
import { useLanguage } from "../design/Language";
import { extractPageNumber, femPdfErrorText, openFemPdfPage, PAGE_REF_RE } from "../projects/femPdf";
import { dedupeSources } from "./format";
import "./pageChip.css";

function renderSourceWithPageChips(
  text: string,
  en: boolean,
  onOpenPage: (page: number, hint: string) => void,
  disabled: boolean,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  PAGE_REF_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = PAGE_REF_RE.exec(text)) !== null) {
    const raw = match[0];
    const pageNum = extractPageNumber(match);
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const label = raw.trim();
    if (pageNum) {
      const page = Number(pageNum);
      nodes.push(
        <button
          key={`sp-${key++}`}
          type="button"
          className="tw-page-chip"
          disabled={disabled}
          title={en ? `Open drawing page ${page}` : `打开图纸第 ${page} 页`}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOpenPage(page, text);
          }}
        >
          <FileText size={11} aria-hidden="true" />
          {label}
        </button>,
      );
    } else {
      nodes.push(raw);
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

export default function SourceSummary({
  text,
  prefix,
  suffix,
  max = 3,
  className,
  taskName,
}: {
  text?: string | null;
  prefix?: string;
  suffix?: string;
  max?: number;
  className?: string;
  taskName?: string;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState("");
  const items = useMemo(() => dedupeSources(text), [text]);
  const sep = en ? "; " : "；";

  const handleOpenPage = useCallback((page: number, hint: string) => {
    setNotice("");
    if (!taskName) return;
    setOpening(true);
    void openFemPdfPage({ taskName, page, hint }).then((result) => {
      if (!result.ok) setNotice(femPdfErrorText(result.reason, en));
    }).finally(() => {
      setOpening(false);
    });
  }, [taskName, en]);

  if (!items.length && !prefix && !suffix) return null;

  const hasMore = items.length > max;
  const visible = expanded || !hasMore ? items : items.slice(0, max);
  const rest = items.length - max;
  const fullText = items.join(sep);
  const visibleText = visible.join(sep);

  return (
    <span className={className ? `tw-source-summary ${className}` : "tw-source-summary"} title={fullText || undefined}>
      {prefix}
      <span>
        {taskName
          ? renderSourceWithPageChips(visibleText, en, (page) => handleOpenPage(page, fullText), opening)
          : visibleText}
      </span>
      {hasMore && (
        <button
          type="button"
          className="tw-source-more"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded
            ? en ? "Show less" : "收起"
            : en ? `+${rest} more` : `另 ${rest} 处`}
        </button>
      )}
      {suffix}
      {notice && <span role="status" className="tw-page-chip-notice">{notice}</span>}
    </span>
  );
}
