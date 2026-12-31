import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Archive, ArchiveRestore, Ellipsis, Trash2 } from "lucide-react";
import { useLanguage } from "../design/Language";
import type { BridgeType } from "./bridgeMetadata";
import { FEM_STEP_LABELS, SOLVE_WITHOUT_ABAQUS, type ProjectCard } from "./projectCards";

const profiles: Record<BridgeType, string> = {
  girder: "M3 19h66v5H3z M21 24v11h4V24 M47 24v11h4V24 M18 35h10m16 0h10",
  truss: "M5 26 16 10h40l11 16 M16 10l10 16 10-16 10 16 10-16 M16 10v16m40-16v16M36 10v16",
  arch: "M5 26Q36-16 67 26 M15 15v11m10-18v18M36 5v21M47 8v18m10-11v11",
  suspension: "M3 25 16 7Q36 32 56 7l13 18 M16 4v31M56 4v31 M21 12v14m5-10v10m5-7v7m5-6v6m5-7v7m5-10v10m5-14v14",
  cable_stayed: "M23 4v31M49 4v31 M4 26 23 7l13 19L49 7l19 19 M13 26l10-13 6 13m14 0 6-13 10 13",
};

function BridgeIcon({ type }: { type?: BridgeType }) {
  return (
    <svg className="pr-bridge-icon" aria-hidden="true" viewBox="0 0 72 40" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {type ? <path d={profiles[type]} /> : <path d="M6 17h60" strokeDasharray="4 5" />}
      {type !== "girder" && <path d="M3 26h66" />}
      <path d={type === "girder" ? "M5 24v11h6V24m50 0v11h6V24" : "M5 26v9h6v-9m50 0v9h6v-9"} />
      <path d="M2 35h12m44 0h12" />
    </svg>
  );
}

function formatDate(value: string, en: boolean) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString(en ? "en-US" : "zh-CN", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
}

type CardProps = {
  card: ProjectCard;
  title: string;
  importing: boolean;
  paired: boolean;
  noAbaqus?: boolean;
  onImport: () => void;
  onArchive: () => void;
  onDelete: () => void;
};

function CardMenu({ card, onArchive, onDelete }: Pick<CardProps, "card" | "onArchive" | "onDelete">) {
  const { locale } = useLanguage();
  const copy = (zh: string, en: string) => locale === "en" ? en : zh;
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div className="pr-card-tools" ref={root} onKeyDown={event => {
      if (open && event.key === "Escape") close();
    }}>
      <button type="button" ref={trigger} className="pr-icon-btn" aria-label={copy("更多操作", "More actions")}
        aria-expanded={open} aria-controls={open ? menuId : undefined} onClick={() => setOpen(!open)}>
        <Ellipsis aria-hidden="true" />
      </button>
      {open && (
        <div className="pr-card-menu" id={menuId}>
          {card.previousProjects.length > 0 && (
            <details className="pr-card-versions">
              <summary>{copy("历史版本", "Previous versions")} ({card.previousProjects.length})</summary>
              <ul>
                {card.previousProjects.map(prev => (
                  <li key={prev.id}>
                    <Link to={"/modeling/" + prev.id}>
                      {formatDate(prev.createdAt, locale === "en")}
                      <small>#{prev.id.slice(-6)}</small>
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          )}
          <button type="button" onClick={() => { close(); onArchive(); }}>
            {card.archived ? <ArchiveRestore aria-hidden="true" /> : <Archive aria-hidden="true" />}
            {card.archived ? copy("移回进行中", "Move to in progress") : copy("移到已完成", "Move to completed")}
          </button>
          <button type="button" className="is-danger" onClick={() => { close(); onDelete(); }}>
            <Trash2 aria-hidden="true" />{copy("删除项目", "Delete project")}
          </button>
        </div>
      )}
    </div>
  );
}

export default function ProjectCardView({
  card, title, importing, paired, noAbaqus = false, onImport, onArchive, onDelete,
}: CardProps) {
  const { locale } = useLanguage();
  const copy = (zh: string, en: string) => locale === "en" ? en : zh;
  const { stage, readingStep, waitingQuestionCount: n, componentCount, bridgeType } = card;
  const typeLabels = {
    girder: copy("梁桥", "Girder"),
    truss: copy("桁架桥", "Truss"),
    arch: copy("拱桥", "Arch"),
    suspension: copy("悬索桥", "Suspension"),
    cable_stayed: copy("斜拉桥", "Cable-stayed"),
  };
  const status = {
    reading: copy("读图中", "Reading drawings"),
    waiting_answers: n
      ? copy(`待你回答 ${n} 个问题`, `${n} ${n === 1 ? "question" : "questions"} to answer`)
      : copy("待你回答问题", "Questions to answer"),
    model_ready: paired ? copy("模型已建好", "Model ready") : copy("待导入", "Ready to import"),
    imported: copy("已导入", "Imported"),
  };
  const stepLabel = noAbaqus && readingStep?.label === FEM_STEP_LABELS.solve ? SOLVE_WITHOUT_ABAQUS : readingStep?.label;
  const stepHint = stage === "reading" && readingStep && stepLabel
    ? copy(`第 ${readingStep.number} 步 ${stepLabel[0]}`, `Step ${readingStep.number} · ${stepLabel[1]}`)
    : undefined;
  const updated = formatDate(card.updatedAt, locale === "en");
  const meta = [
    bridgeType && typeLabels[bridgeType],
    componentCount !== undefined && copy(`${componentCount} 个构件`, `${componentCount} ${componentCount === 1 ? "part" : "parts"}`),
  ].filter(Boolean).join(" · ");
  const titleId = useId();
  const importingLabel = copy("正在导入…", "Importing…");
  const isPairedTask = Boolean(card.taskName && paired);

  return (
    <article className={"pr-project-card" + (stage === "waiting_answers" ? " is-waiting" : "")}
      aria-labelledby={titleId} data-card-key={card.key} data-stage={stage}>
      <div className="pr-project-card-top">
        <span className="pr-state" title={stepHint}>{status[stage]}</span>
        {card.hasNewVersion && <span className="pr-new-version">{copy("有新版本", "New version")}</span>}
        <CardMenu card={card} onArchive={onArchive} onDelete={onDelete} />
      </div>
      <div className="pr-project-info">
        <BridgeIcon type={bridgeType} />
        <div className="pr-project-caption">
          <strong className="pr-project-title" id={titleId} title={title}>
            {title}{card.shortId && <small>#{card.shortId}</small>}
          </strong>
          <div className="pr-project-meta">
            {meta}{meta && updated && " · "}
            {updated && <time dateTime={card.updatedAt} title={copy(`更新于 ${updated}`, `Updated ${updated}`)}>{updated}</time>}
          </div>
        </div>
      </div>
      <div className="pr-card-footer">
        {isPairedTask && card.taskName ? (
          <>
            {stage === "reading" && (
              <Link to={`/projects/${encodeURIComponent(card.taskName)}/build`} className="pr-secondary pr-card-action">
                {copy("查看进度", "View progress")}
              </Link>
            )}
            {stage === "waiting_answers" && (
              <Link to={`/projects/${encodeURIComponent(card.taskName)}/build`} className="pr-primary pr-card-action">
                {copy("回答问题", "Answer questions")}
              </Link>
            )}
            {stage === "model_ready" && (
              <Link to={`/projects/${encodeURIComponent(card.taskName)}`} className="pr-primary pr-card-action">
                {copy("打开项目", "Open project")}
              </Link>
            )}
            {stage === "imported" && (
              <Link to={`/projects/${encodeURIComponent(card.taskName)}`} className="pr-primary pr-card-action">
                {copy("打开项目", "Open project")}
              </Link>
            )}
            <div className="pr-card-links">
              {card.hasNewVersion && (
                <button type="button" className="pr-text-link pr-update" disabled={importing} onClick={onImport}>
                  {importing ? importingLabel : copy("导入新版本", "Import update")}
                </button>
              )}
              {stage === "model_ready" && (
                <button type="button" className="pr-text-link" disabled={importing} onClick={onImport}>
                  {importing ? importingLabel : copy("在参数工作台中打开", "Open in workbench")}
                </button>
              )}
              {stage === "imported" && card.currentProject && (
                <Link to={"/modeling/" + card.currentProject.id} className="pr-text-link">
                  {copy("在参数工作台中打开", "Open in workbench")}
                </Link>
              )}
            </div>
          </>
        ) : (
          <>
            {stage === "imported" && card.currentProject ? (
              <Link to={"/modeling/" + card.currentProject.id} className="pr-primary pr-card-action">
                {copy("打开工作台", "Open workbench")}
              </Link>
            ) : stage === "model_ready" ? (
              <button type="button" className="pr-primary pr-card-action" disabled={importing || !paired} onClick={onImport}>
                {importing ? importingLabel : copy("打开工作台", "Open workbench")}
              </button>
            ) : (
              <span className="pr-project-meta">{copy("连接本机助手后查看", "Pair helper to open")}</span>
            )}
          </>
        )}
      </div>
    </article>
  );
}
