import { useLanguage } from "../design/Language";
import { ArrowRight, History, MapPin, RotateCcw } from "lucide-react";
import { latestUndoTarget, type ModelSession } from "./engine";
import "./history.css";

export interface ChangeHistoryProps {
  session: ModelSession;
  blocked: boolean;
  onUndo: () => void;
  onSelectComponent: (id: string) => void;
}

type HistoryEntry = ModelSession["history"][number];
type Change = NonNullable<HistoryEntry["changes"]>[number];

function displayValue(value: Change["before"], field: string) {
  if (field === "material") {
    if (value === "C40 concrete") return "C40 混凝土";
    if (value === "C50 concrete") return "C50 混凝土";
    if (value === "Structural steel") return "结构钢";
  }
  return typeof value === "number"
    ? value.toLocaleString("zh-CN", { maximumFractionDigits: 20 })
    : String(value);
}

function ChangeValues({ changes, restoring = false }: { changes: Change[]; restoring?: boolean }) {
  const { t } = useLanguage();
  return (
    <dl className="ch-values">
      {changes.map((change) => (
        <div key={change.field}>
          <dt>{t(change.label)}</dt>
          <dd>
            <span className="ch-before">
              <span className="ch-sr-only">{restoring ? t("当前值") : t("修改前")}：</span>
              {displayValue(restoring ? change.after : change.before, change.field)}
            </span>
            <ArrowRight size={14} aria-hidden="true" />
            <span className="ch-after">
              <span className="ch-sr-only">{restoring ? t("恢复为") : t("修改后")}：</span>
              {displayValue(restoring ? change.before : change.after, change.field)}
            </span>
            {change.unit && change.unit !== "—" && <small>{change.unit}</small>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function attribution(entry: HistoryEntry) {
  if (entry.actorLabel) return entry.actorLabel;
  if (entry.actor === "ai_confirmed") return "AI 建议 · 由你确认";
  if (entry.actor === "human") return "你（手动操作）";
  return entry.action || /修正已应用|撤销修正|参数修改|材料确认/.test(entry.title)
    ? "操作者未记录"
    : "流程记录";
}

function Timestamp({ value }: { value: string }) {
  const { locale, t } = useLanguage();
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return <span>{t("时间未记录")}</span>;
  return (
    <time dateTime={date.toISOString()} title={t("美国东部时间")}>
      {date.toLocaleString(locale, {
        timeZone: "America/Detroit",
        month: "2-digit",
        day: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      })}
      <span className="ch-time-zone">{t("美国东部时间")}</span>
    </time>
  );
}

export default function ChangeHistory({ session, blocked, onUndo, onSelectComponent }: ChangeHistoryProps) {
  const { formatMessage, t } = useLanguage();
  const target = latestUndoTarget(session);
  const undone = new Set(session.history.flatMap((entry) => entry.undoOf ? [entry.undoOf] : []));
  const running = session.status === "running";
  const undoBlocked = blocked || running || !target;
  const blockedReason = running
    ? "请先暂停建模，再撤销修改。"
    : blocked
      ? "请先应用或放弃当前未保存的修改，再撤销。"
      : !target
        ? "暂无可撤销的修改。"
        : "只撤销最近一次修改；更早的记录仍保留。";
  const componentButton = (id: string, name?: string) => {
    const present = session.components.some((component) => component.id === id);
    return (
      <button
        type="button"
        className="ch-component"
        disabled={blocked || !present}
        title={blocked ? t("请先处理当前未保存的修改，再定位部件。") : !present ? t("该部件已不在当前模型中。") : formatMessage("定位{0}", name || id)}
        onClick={() => onSelectComponent(id)}
      >
        <MapPin size={14} aria-hidden="true" />
        {name || id}
        {name && !name.includes(id) && <span>（{id}）</span>}
      </button>
    );
  };

  return (
    <section className="m-change-history" aria-label={t("修改记录与撤销")}>
      <div className="ch-undo">
        <div className="ch-undo-heading">
          <div>
            <strong>{t("撤销最近一次修改")}</strong>
            <p>{t("当前模型 v")}{session.revision}</p>
          </div>
          <button type="button" className="ch-undo-button" disabled={undoBlocked} onClick={onUndo} aria-describedby="ch-undo-reason">
            <RotateCcw size={15} aria-hidden="true" />
            {t("撤销最近一次修改")}</button>
        </div>
        {target && (
          <div className="ch-undo-preview">
            {componentButton(target.componentId, target.componentName)}
            <div className="ch-attribution"><span>{target.actorLabel}</span><span>{t("来源：")}{target.source}</span></div>
            <p className="ch-preview-label">{t("撤销后将恢复为：")}</p>
            {target.changes.length > 0 && <ChangeValues changes={target.changes} restoring />}
            {target.confirmationOnly && <p>{t("恢复本次操作前的材料确认状态，参数数值不变。")}</p>}
          </div>
        )}
        <p id="ch-undo-reason" className="ch-helper">{blockedReason}</p>
      </div>

      <div className="ch-list-heading">
        <h3><History size={16} aria-hidden="true" />{t("修改与操作记录")}</h3>
        <span>{t("最近的在前")}</span>
      </div>
      {!session.history.length ? (
        <div className="ch-empty">
          <History size={24} aria-hidden="true" />
          <strong>{t("还没有修改记录")}</strong>
          <p>{t("应用参数修改或确认材料后，这里会记录部件、改动内容和操作来源。")}</p>
        </div>
      ) : (
        <ol className="ch-list">
          {session.history.map((entry) => (
            <li key={entry.id}>
              <article className={entry.action === "undo" ? "ch-entry is-undo" : "ch-entry"}>
                <div className="ch-entry-heading">
                  <h4>{t(entry.title)}</h4>
                  <div className="ch-entry-badges">
                    {undone.has(entry.id) && <span className="ch-revision">{t("已撤销")}</span>}
                    {entry.revisionAfter !== undefined && (
                      <span className="ch-revision">
                        {entry.revisionBefore !== undefined && `v${entry.revisionBefore} → `}v{entry.revisionAfter}
                      </span>
                    )}
                  </div>
                </div>
                {entry.componentId && componentButton(entry.componentId, entry.componentName)}
                <div className="ch-attribution">
                  <span>{attribution(entry)}</span>
                  {entry.source && <span>{t("来源：")}{entry.source}</span>}
                </div>
                {entry.changes?.length ? (
                  <ChangeValues changes={entry.changes} />
                ) : entry.action === "confirm_material" ? (
                  <p className="ch-detail">{t("已确认该部件的材料信息，参数数值未改变。")}</p>
                ) : (
                  <>
                    <p className="ch-detail">{t(entry.detail)}</p>
                    {!entry.action && /修正已应用|撤销修正|参数修改|材料确认/.test(entry.title) && (
                      <p className="ch-legacy">{t("旧记录未保存详细的修改前后数值及操作者信息。")}</p>
                    )}
                  </>
                )}
                {entry.materialConfirmedBefore !== undefined && entry.materialConfirmedAfter !== undefined && entry.materialConfirmedBefore !== entry.materialConfirmedAfter && (
                  <p className="ch-confirmation">
                    {t("材料确认：")}{entry.materialConfirmedBefore ? t("已确认") : t("待确认")} → {entry.materialConfirmedAfter ? t("已确认") : t("待确认")}
                  </p>
                )}
                <div className="ch-entry-time"><Timestamp value={entry.time} /></div>
              </article>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
