import { useCallback, useEffect, useState } from "react";
import { useLanguage } from "../design/Language";
import { ConnectorError, fem, type FemTranslateStatus } from "../setup/connector";

export default function FemTranslateCopy({
  taskName,
  connectorKey,
  runId,
  runState,
  readOnly,
}: {
  taskName: string;
  connectorKey: string;
  runId: string;
  runState?: string | null;
  readOnly?: boolean;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);
  const targetLang: "en" | "zh" = en ? "zh" : "en";
  const [status, setStatus] = useState<FemTranslateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const finished = runState === "completed" || runState === "done";

  const refresh = useCallback(async () => {
    try {
      const next = await fem.translateStatus(connectorKey, taskName, runId, targetLang);
      setStatus(next);
      setError("");
    } catch {
      // Status may not exist yet for older runs or stopped hosts.
    }
  }, [connectorKey, taskName, runId, targetLang]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (status?.state !== "running") return;
    const timer = setTimeout(() => void refresh(), 2500);
    return () => clearTimeout(timer);
  }, [status?.state, refresh]);

  async function trigger() {
    if (busy || readOnly || !finished) return;
    setBusy(true);
    setError("");
    try {
      const reqId = `tr-${runId}-${targetLang}-${Date.now()}`;
      const next = await fem.translateStart(connectorKey, {
        task: taskName,
        run: runId,
        to: targetLang,
        requestId: reqId,
      });
      setStatus(next);
    } catch (cause) {
      if (cause instanceof ConnectorError) {
        setError(en ? cause.message : (cause.errorZh || "当前运行尚未完成或助手不可用，暂无法生成另一语言副本。"));
      } else {
        setError(copy("请求失败，请稍后重试。", "Request failed. Please try again later."));
      }
    } finally {
      setBusy(false);
    }
  }

  const targetName = targetLang === "en" ? copy("英文", "English") : copy("中文", "Chinese");
  const stateText = status?.state === "running"
    ? copy(`正在生成${targetName}副本（已完成 ${status.done ?? 0}/${status.total ?? 0} 段）…`, `Generating ${targetName} copy (${status.done ?? 0}/${status.total ?? 0} chunks)…`)
    : status?.state === "done" || status?.ready
      ? copy(`${targetName}仪表板副本已就绪（编号、文件名和数值保持不变）。`, `${targetName} dashboard copy is ready (IDs, file names, and numbers stay unchanged).`)
      : status?.state === "error"
        ? copy(`生成失败：${status.error || "未知原因"}`, `Generation failed: ${status.error || "unknown reason"}`)
        : copy(`还没有${targetName}仪表板副本。`, `No ${targetName} dashboard copy yet.`);

  return (
    <section className="fp-notice" aria-label={copy("另一语言仪表板副本", "Other-language dashboard copy")}>
      <div className="in-stage-row">
        <strong>{copy("仪表板双语副本", "Bilingual dashboard copy")}</strong>
        <button
          type="button"
          className="fd-btn"
          disabled={busy || readOnly || !finished || status?.state === "running"}
          title={!finished ? copy("任务完成后才能生成副本", "Available after the run completes") : undefined}
          onClick={() => void trigger()}
        >
          {busy
            ? copy("正在发起…", "Starting…")
            : copy(`生成${targetName}副本`, `Generate ${targetName} copy`)}
        </button>
      </div>
      <p className="pr-file-note">{stateText}</p>
      {!finished && (
        <p className="pr-file-note">
          {copy("当前运行尚未完成；完成后可保留原记录并生成另一语言的仪表板副本。", "This run is not finished yet. After completion, you can keep the original records and generate a dashboard copy in the other language.")}
        </p>
      )}
      {error && <p role="alert" className="pr-ai-error">{error}</p>}
    </section>
  );
}
