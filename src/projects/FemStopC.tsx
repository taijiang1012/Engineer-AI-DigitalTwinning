import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Download, FileArchive, RefreshCw, ShieldAlert } from "lucide-react";
import { useLanguage } from "../design/Language";
import {
  fem,
  type FemFinalManifest,
  type FemStopCStatus,
} from "../setup/connector";
import "./femStopC.css";

function newIdemKey(): string {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
    return `sc-${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `sc-${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 8)}`;
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function judgmentTone(code: string): "ok" | "warn" | "err" {
  if (code === "success") return "ok";
  if (code === "check_failed" || code === "not_reached") return "err";
  return "warn";
}

function actionLabel(action: string, en: boolean): string {
  if (action === "accept") return en ? "Accept with limitations" : "接受并记录局限";
  if (action === "repair") return en ? "Request repair" : "要求修复";
  if (action === "need_info") return en ? "Request more info" : "补充资料";
  return action;
}

const CATEGORY_WORDS: Record<string, [string, string]> = {
  materials: ["材料", "Materials"], sections: ["截面", "Sections"], elements: ["单元", "Elements"],
  nodes: ["节点坐标", "Nodes"], supports: ["支座", "Supports"], mass: ["质量", "Mass"],
  springs: ["弹簧/连接", "Springs/connectors"], loads: ["荷载", "Loads"], steps: ["分析步", "Steps"],
  unclassified: ["其他", "Other"],
};
const STATUS_WORDS: Record<string, [string, string]> = {
  pass: ["通过", "Pass"], fail: ["未通过", "Fail"], not_checked: ["未检查", "Not checked"],
  pending_reveal: ["待揭示", "Pending reveal"], weak: ["依据不足", "Weak"], hidden: ["待揭示", "Hidden"],
  not_comparable: ["无法比较", "Not comparable"], ambiguous: ["无法确定对应", "Ambiguous"],
  strong: ["强", "Strong"], moderate: ["中", "Moderate"],
  insufficient_data: ["资料不足", "Insufficient data"], model_issue: ["模型问题", "Model issue"], undetermined: ["无法判断", "Undetermined"],
};
const ITEM_WORDS: Record<string, [string, string]> = {
  fit: ["必达模态拟合", "Fit"], motion: ["测点参与", "Sensor motion"], state: ["设计状态", "Design state"],
  check: ["留出检验", "Hold-out check"], supports: ["支座反力", "Support reactions"], weight: ["自重", "Weight"],
  modes: ["频段覆盖", "Mode coverage"], count: ["参数与模态数", "Parameter count"], ranges: ["参数范围", "Parameter ranges"],
  identifiability: ["参数能否区分", "Identifiability"],
};
const INVALID_WORDS: Record<string, [string, string]> = {
  version_changed: ["查看的是另一个版本", "a different version is selected"],
  model_sha256_changed: ["模型已改动", "the model changed"], plan_sha256_changed: ["验证计划已改动", "the plan changed"],
  measured_sha256_changed: ["实测数据已改动", "the measured data changed"], audit_digest_changed: ["模型差异已改动", "the model differences changed"],
  credibility_changed: ["检查结果已改动", "the check results changed"],
};
const word = (map: Record<string, [string, string]>, key: string, en: boolean) => map[key]?.[en ? 1 : 0] ?? key;

export default function FemStopC({
  taskName,
  connectorKey,
  runId,
  readOnly = false,
  onChanged,
}: {
  taskName: string;
  connectorKey: string;
  runId: string;
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => (en ? enText : zh);

  const [version, setVersion] = useState("baseline");
  const [status, setStatus] = useState<FemStopCStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [onlyUnexplained, setOnlyUnexplained] = useState(false);
  const [action, setAction] = useState<"accept" | "repair" | "need_info">("accept");
  const [limitations, setLimitations] = useState("");
  const [reason, setReason] = useState("");
  const [acks, setAcks] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  const [manifest, setManifest] = useState<FemFinalManifest | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const v = version;
    const seq = ++loadSeq.current;
    setLoading(true);
    setError(null);
    try {
      const res = await fem.stopc(connectorKey, taskName, v, runId);
      if (seq !== loadSeq.current) return;
      setStatus(res);
      setAcks([]);
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setError(err instanceof Error ? err.message : copy("无法加载停点 C 状态。", "Failed to load Stop C status."));
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [connectorKey, taskName, runId, version]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!status?.delivery.available) {
      setManifest(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fem.finalDelivery(connectorKey, taskName, status.version, runId, "manifest.json");
        const parsed = JSON.parse(await res.blob.text()) as FemFinalManifest;
        if (!cancelled) setManifest(parsed);
      } catch {
        if (!cancelled) setManifest(null);
      }
    })();
    return () => { cancelled = true; };
  }, [status?.delivery.available, status?.engineerDecision?.id, status?.version, connectorKey, taskName, runId]);

  const toggleAck = (id: string) => {
    setAcks((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]);
  };

  const submitDecision = async () => {
    if (!status) return;
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fem.stopcDecision(connectorKey, {
        task: taskName,
        run: runId,
        version: status.version,
        action,
        limitations: action === "accept" ? limitations.trim() : "",
        reason: action === "accept" ? "" : reason.trim(),
        acknowledgedItems: action === "accept" ? acks : [],
        modelSha256: status.binding.modelSha256,
        planSha256: status.binding.planSha256,
        measuredSha256: status.binding.measuredSha256,
        auditDigest: status.binding.auditDigest,
        credibilityDigest: status.binding.credibilityDigest,
        idempotencyKey: newIdemKey(),
      });
      setStatus(res.status);
      setNotice(
        res.duplicate
          ? copy("这个决定之前已经记录过。", "This decision was already recorded.")
          : copy("停点 C 决定已保存，并写入插件记录。", "Stop C decision saved and written to the plugin log."),
      );
      onChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("提交停点 C 决定失败。", "Failed to submit Stop C decision."));
    } finally {
      setSubmitting(false);
    }
  };

  const downloadZip = async () => {
    if (!status) return;
    setDownloading("zip");
    setError(null);
    try {
      const res = await fem.finalDelivery(connectorKey, taskName, status.version, runId);
      triggerBlobDownload(res.blob, res.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("下载交付包失败。", "Failed to download delivery package."));
    } finally {
      setDownloading(null);
    }
  };

  const downloadItem = async (path: string) => {
    if (!status) return;
    setDownloading(path);
    setError(null);
    try {
      const res = await fem.finalDelivery(connectorKey, taskName, status.version, runId, path);
      triggerBlobDownload(res.blob, res.filename);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy(`下载 ${path} 失败。`, `Failed to download ${path}.`));
    } finally {
      setDownloading(null);
    }
  };

  const downloadCaeKit = async () => {
    if (!status) return;
    setDownloading("cae-kit");
    setError(null);
    try {
      const res = await fem.caePackage(connectorKey, taskName, status.version, runId);
      triggerBlobDownload(res.blob, res.filename);
      setNotice(copy("已下载 CAE 导出重试小包（含脚本、目标 INP、说明和清单）。不会影响已有结果。", "Downloaded the CAE export retry kit (script, target INP, instructions and manifest). Existing results are unaffected."));
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("下载 CAE 导出小包失败。", "Failed to download CAE export kit."));
    } finally {
      setDownloading(null);
    }
  };

  const uploadCaeFile = async (file: File | undefined) => {
    if (!status || !manifest || !file) return;
    const inpEntry =
      manifest.files.find((f) => f.path.startsWith("final/") && f.path.endsWith(".inp") && f.available && f.sha256)
      ?? manifest.files.find((f) => f.path.startsWith("baseline/") && f.path.endsWith(".inp") && f.available && f.sha256);
    if (!inpEntry?.sha256) {
      setError(copy("交付清单中找不到对应 INP 的校验摘要，无法校验 CAE 文件。", "No target INP SHA-256 found in the manifest to verify the CAE file."));
      return;
    }
    setDownloading("cae-upload");
    setError(null);
    setNotice(null);
    try {
      const reqId = `cae-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const res = await fem.caeUpload(connectorKey, {
        task: taskName,
        run: runId,
        version: status.version,
        inpSha256: inpEntry.sha256,
        requestId: reqId,
        file,
      });
      const hdrText = en
        ? (res.record.headerNoteEn ?? "not verified by opening in Abaqus")
        : (res.record.headerNote ?? "未经 Abaqus 打开验证");
      setNotice(
        res.duplicate
          ? copy("该 CAE 上传请求已处理过，未重复写入。", "This CAE upload request was already processed.")
          : copy(`已保存 ${res.record.caeFile}（${res.record.size} 字节；${hdrText}），不影响已有 INP 和结果。`, `Saved ${res.record.caeFile} (${res.record.size} bytes; ${hdrText}). Existing INP and results are unaffected.`),
      );
      const mfRes = await fem.finalDelivery(connectorKey, taskName, status.version, runId, "manifest.json");
      const mfText = await mfRes.blob.text();
      setManifest(JSON.parse(mfText) as FemFinalManifest);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy("上传 CAE 文件失败（请确认文件头、大小和对应 INP 一致）。", "Failed to upload CAE file (check header, size and matching INP)."));
    } finally {
      setDownloading(null);
    }
  };

  const reqAcks = status?.requiredAcknowledgements ?? [];
  const missingAcks = reqAcks.filter((a) => !acks.includes(a.id));
  const canSubmit = !readOnly && !submitting && !!status && (
    action === "accept"
      ? limitations.trim().length > 0 && missingAcks.length === 0
      : reason.trim().length > 0
  );

  const visibleEntries = status
    ? (onlyUnexplained ? status.audit.unexplained : status.audit.entries)
    : [];

  return (
    <section className="fstopc-panel" data-testid="fem-stopc-panel" aria-label={copy("停点 C 与最终交付", "Stop C & Final Delivery")}>
      <div className="fstopc-head">
        <h4>{copy("停点 C：模型差异审计、验收与最终交付", "Stop C: Model Diff Audit, Acceptance & Final Delivery")}</h4>
        <div className="fstopc-controls">
          <label className="fstopc-muted">
            {copy("版本：", "Version: ")}
            <select
              className="fstopc-select"
              value={version}
              onChange={(e) => { setStatus(null); setVersion(e.target.value); }}
              data-testid="fstopc-version-select"
            >
              {(status?.availableVersions ?? ["baseline"]).map((v) => (
                <option key={v} value={v}>{v === "baseline" ? copy("baseline（基准）", "baseline") : v.startsWith("CHG-") ? copy(`局部修改 ${v}`, `Local edit ${v}`) : v}</option>
              ))}
            </select>
          </label>
          <button type="button" className="fstopc-btn" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={14} aria-hidden="true" />
            {copy("刷新审计状态", "Refresh Audit")}
          </button>
        </div>
      </div>

      {loading && <p className="fstopc-muted">{copy("正在计算模型差异审计与停点 C 状态…", "Computing model diff audit and Stop C status…")}</p>}
      {error && <p className="fstopc-notice is-err" role="alert">{error}</p>}
      {notice && <p className="fstopc-notice is-ok" role="status">{notice}</p>}

      {status && (
        <>
          <div className="fstopc-dual">
            <div className="fstopc-box">
              <div className="fstopc-box-label">{copy("工具判定", "Tool Judgment (unchanged by acceptance)")}</div>
              <span className={`fstopc-badge is-${judgmentTone(status.toolJudgment.overall)}`} data-testid="fstopc-tool-judgment">
                {status.toolJudgment.overall === "success" ? <CheckCircle2 size={13} aria-hidden="true" /> : <ShieldAlert size={13} aria-hidden="true" />}
                {en ? status.toolJudgment.labelEn : status.toolJudgment.labelZh}
              </span>
              <p className="fstopc-muted">{copy("接受不会改变工具判定，也不代表结构安全认证。", "Acceptance does not alter tool judgment or certify structural safety.")}</p>
            </div>
            <div className="fstopc-box">
              <div className="fstopc-box-label">{copy("工程师决定", "Engineer Decision")}</div>
              {status.engineerDecision ? (
                <>
                  <span
                    className={`fstopc-badge is-${status.engineerDecision.valid && status.engineerDecision.action === "accept" ? "ok" : "warn"}`}
                    data-testid="fstopc-engineer-decision"
                  >
                    {actionLabel(status.engineerDecision.action, en)} · {status.engineerDecision.valid ? copy("当前有效", "Valid") : copy("已失效", "Invalidated")}
                  </span>
                  {!status.engineerDecision.valid && (
                    <p className="fstopc-muted">
                      {copy("失效原因：", "Invalidated by: ")}
                      {status.engineerDecision.invalidationReasons.map((x) => word(INVALID_WORDS, x, en)).join(copy("、", ", "))}
                    </p>
                  )}
                </>
              ) : (
                <p className="fstopc-muted" data-testid="fstopc-engineer-decision">{copy("尚未记录停点 C 决定。", "No Stop C decision recorded yet.")}</p>
              )}
            </div>
          </div>

          <div className="fstopc-three">
            <div className="fstopc-box">
              <h5>{en ? status.threeParts.canReproduce.titleEn : status.threeParts.canReproduce.titleZh}</h5>
              <p>{status.threeParts.canReproduce.text}</p>
            </div>
            <div className="fstopc-box">
              <h5>{en ? status.threeParts.dataCanDetermine.titleEn : status.threeParts.dataCanDetermine.titleZh}</h5>
              <p>{status.threeParts.dataCanDetermine.text}</p>
            </div>
            <div className="fstopc-box">
              <h5>{en ? status.threeParts.fragile.titleEn : status.threeParts.fragile.titleZh}</h5>
              <p>{status.threeParts.fragile.text}</p>
            </div>
          </div>

          <div className="fstopc-section">
            <div className="fstopc-section-head">
              <h5>
                {copy("模型差异审计", "Model Diff Audit")} ({status.audit.totalDiffCount} · {copy("未解释", "unexplained")}: {status.audit.unexplainedCount} · {copy("未归类", "unclassified")}: {status.audit.unclassifiedCount})
              </h5>
              <label className="fstopc-muted">
                <input
                  type="checkbox"
                  checked={onlyUnexplained}
                  onChange={(e) => setOnlyUnexplained(e.target.checked)}
                  data-testid="fstopc-filter-unexplained"
                />{" "}
                {copy("仅显示未解释改动", "Show unexplained only")}
              </label>
            </div>
            {status.audit.truncated && <p className="fstopc-muted">{copy("差异较多，表中只列前 500 条，未解释的排在前面。", "Only the first 500 differences are listed, unexplained ones first.")}</p>}
            {visibleEntries.length === 0 ? (
              <p className="fstopc-muted">
                {status.audit.comparable === false
                  ? copy("缺少模型文件，无法比较。", "Model files are missing, so nothing was compared.")
                  : onlyUnexplained
                  ? copy("没有未解释的改动。", "No unexplained changes.")
                  : copy("初版与当前版本 INP 没有检测到差异。", "No INP differences detected between baseline and selected version.")}
              </p>
            ) : (
              <div className="fstopc-table-wrap">
                <table className="fstopc-table" data-testid="fstopc-diff-table">
                  <thead>
                    <tr>
                      <th>{copy("类别", "Category")}</th>
                      <th>{copy("条目", "Key")}</th>
                      <th>{copy("初版", "Before")}</th>
                      <th>{copy("当前", "After")}</th>
                      <th>{copy("归因", "Attribution")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleEntries.map((entry) => (
                      <tr key={entry.id}>
                        <td>
                          {word(CATEGORY_WORDS, entry.category, en)}
                          {entry.category === "unclassified" && (
                            <span className="fstopc-badge is-warn"> {copy("未归类", "Unclassified")}</span>
                          )}
                        </td>
                        <td><code>{entry.key}</code></td>
                        <td>{entry.before}</td>
                        <td>{entry.after}</td>
                        <td>
                          {entry.explained
                            ? entry.source === "local_component_edit"
                              ? <>{en ? entry.sourceLabelEn : entry.sourceLabelZh}<br />{copy("依据：", "Basis: ")}{entry.reason}</>
                              : `${entry.params.map((p) => p.startsWith("local_edit:") ? copy(`局部修改 ${p.slice(11)}`, `Local edit ${p.slice(11)}`) : p).join(", ")}${entry.rounds.length ? ` (${entry.rounds.join(", ")})` : ""}`
                            : <span className="fstopc-badge is-err"><AlertTriangle size={12} aria-hidden="true" /> {copy("未解释", "Unexplained")}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="fstopc-section">
            <h5>{copy("未达标原因", "Why required modes did not pass")}</h5>
            {status.failureReasons.length === 0 ? (
              <p className="fstopc-muted">{copy("当前评价中没有未达标的必达模态。", "No non-passing required modes in the current evaluation.")}</p>
            ) : (
              <div className="fstopc-table-wrap">
                <table className="fstopc-table">
                  <thead>
                    <tr>
                      <th>{copy("模态", "Mode")}</th>
                      <th>{copy("状态", "Status")}</th>
                      <th>{copy("分类", "Category")}</th>
                      <th>{copy("依据强弱", "Strength")}</th>
                      <th>{copy("证据摘要", "Evidence")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {status.failureReasons.map((fr) => (
                      <tr key={fr.label}>
                        <td><strong>{fr.label}</strong></td>
                        <td>{word(STATUS_WORDS, fr.modeStatus, en)}</td>
                        <td>{word(STATUS_WORDS, fr.category, en)}</td>
                        <td>{word(STATUS_WORDS, fr.evidenceStrength, en)}</td>
                        <td>{fr.evidence.map((e) => `${word(ITEM_WORDS, e.kind, en)}${copy("：", ": ")}${word(STATUS_WORDS, e.status, en)}`).join(copy("；", "; "))}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="fstopc-section">
            <h5>{copy("停点 C 工程师决定", "Stop C Engineer Decision")}</h5>
            <div className="fstopc-radio-row" role="radiogroup" aria-label={copy("决定类型", "Decision type")}>
              <label>
                <input type="radio" name="stopc-action" checked={action === "accept"} onChange={() => setAction("accept")} disabled={readOnly} />{" "}
                {copy("接受并记录局限", "Accept with limitations")}
              </label>
              <label>
                <input type="radio" name="stopc-action" checked={action === "repair"} onChange={() => setAction("repair")} disabled={readOnly} />{" "}
                {copy("要求修复", "Request repair")}
              </label>
              <label>
                <input type="radio" name="stopc-action" checked={action === "need_info"} onChange={() => setAction("need_info")} disabled={readOnly} />{" "}
                {copy("补充资料", "Request more info")}
              </label>
            </div>

            {action === "accept" ? (
              <>
                {reqAcks.length > 0 && (
                  <div className="fstopc-ack-list">
                    <div className="fstopc-muted"><strong>{copy("以下各项没有通过，接受前请逐项勾选，表示您已知悉：", "Tick each item that has not passed before accepting:")}</strong></div>
                    {reqAcks.map((item) => (
                      <label className="fstopc-ack-item" key={item.id}>
                        <input
                          type="checkbox"
                          checked={acks.includes(item.id)}
                          onChange={() => toggleAck(item.id)}
                          disabled={readOnly}
                          data-testid={`fstopc-ack-${item.id}`}
                        />
                        <span>{word(ITEM_WORDS, item.id, en)}{copy("（", " (")}{word(STATUS_WORDS, item.status, en)}{copy("）：", "): ")}{item.reason}</span>
                      </label>
                    ))}
                  </div>
                )}
                <textarea
                  className="fstopc-textarea"
                  placeholder={copy("必填：记录本次接受的模型局限、未验证频段及使用约束…", "Required: document limitations, unverified bands, and usage constraints…")}
                  value={limitations}
                  onChange={(e) => setLimitations(e.target.value)}
                  disabled={readOnly}
                  data-testid="fstopc-limitations"
                />
              </>
            ) : (
              <textarea
                className="fstopc-textarea"
                placeholder={copy("必填：说明要求修复或补充资料的原因…", "Required: explain why repair or more information is requested…")}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                disabled={readOnly}
                data-testid="fstopc-reason"
              />
            )}

            <div className="fstopc-controls">
              <button
                type="button"
                className="fstopc-btn is-primary"
                onClick={() => void submitDecision()}
                disabled={!canSubmit}
                data-testid="fstopc-submit"
              >
                {submitting
                  ? copy("正在提交停点 C 决定…", "Submitting Stop C decision…")
                  : copy("提交停点 C 决定并写回插件", "Submit Stop C Decision & Write Note")}
              </button>
              {readOnly && <span className="fstopc-muted">{copy("只读模式，无法提交决定。", "Read-only mode.")}</span>}
              {!readOnly && action === "accept" && missingAcks.length > 0 && (
                <span className="fstopc-muted">{copy(`尚有 ${missingAcks.length} 项待勾选知悉。`, `${missingAcks.length} item(s) still need acknowledgement.`)}</span>
              )}
            </div>
          </div>

          <div className="fstopc-section">
            <div className="fstopc-section-head">
              <h5>{copy("最终交付包与清单", "Final Delivery Package & Manifest")}</h5>
              <button
                type="button"
                className="fstopc-btn is-primary"
                onClick={() => void downloadZip()}
                disabled={!status.delivery.available || downloading !== null}
                data-testid="fstopc-download-zip"
              >
                <FileArchive size={14} aria-hidden="true" />
                {downloading === "zip"
                  ? copy("正在打包下载…", "Downloading ZIP…")
                  : copy("下载最终交付 ZIP", "Download Final Delivery ZIP")}
              </button>
            </div>
            {!status.delivery.available ? (
              <p className="fstopc-muted">
                {copy("需先有有效的停点 C 接受决定后才可下载最终交付包。", "A valid Stop C acceptance is required before downloading final delivery.")}
              </p>
            ) : manifest ? (
              <div className="fstopc-table-wrap">
                <table className="fstopc-table" data-testid="fstopc-manifest-table">
                  <thead>
                    <tr>
                      <th>{copy("文件", "File")}</th>
                      <th>{copy("大小", "Size")}</th>
                      <th>{copy("状态 / 缺失原因", "Status / Missing reason")}</th>
                      <th>{copy("操作", "Action")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {manifest.files.map((f) => (
                      <tr key={f.path}>
                        <td><code>{f.path}</code></td>
                        <td>{f.available ? `${f.size} B` : "—"}</td>
                        <td>
                          {f.available
                            ? (f.path.startsWith("cae/") && f.path.endsWith(".cae")
                              ? (en
                                ? (f.header_note_en ?? "Available (not verified by opening in Abaqus)")
                                : (f.header_note ?? "可用（未经 Abaqus 打开验证）"))
                              : copy("可用", "Available"))
                            : (f.missing_reason ?? copy("缺失", "Missing"))}
                        </td>
                        <td>
                          {f.available ? (
                            <button
                              type="button"
                              className="fstopc-btn"
                              onClick={() => void downloadItem(f.path)}
                              disabled={downloading !== null}
                            >
                              <Download size={12} aria-hidden="true" />
                              {copy("下载此项", "Download")}
                            </button>
                          ) : f.path.startsWith("cae/") && f.path.endsWith(".cae") ? (
                            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                              <button
                                type="button"
                                className="fstopc-btn"
                                data-testid="fstopc-cae-kit-btn"
                                onClick={() => void downloadCaeKit()}
                                disabled={downloading !== null}
                              >
                                <Download size={12} aria-hidden="true" />
                                {copy("下载 CAE 重试包", "Download CAE kit")}
                              </button>
                              {!readOnly && (
                                <label className="fstopc-btn" style={{ cursor: downloading !== null ? "not-allowed" : "pointer" }}>
                                  <span>{copy("上传 .cae", "Upload .cae")}</span>
                                  <input
                                    type="file"
                                    accept=".cae"
                                    data-testid="fstopc-cae-upload-input"
                                    style={{ display: "none" }}
                                    disabled={downloading !== null}
                                    onChange={(e) => {
                                      const file = e.target.files?.[0];
                                      e.target.value = "";
                                      void uploadCaeFile(file);
                                    }}
                                  />
                                </label>
                              )}
                            </div>
                          ) : (
                            <span className="fstopc-muted">{copy("不可用", "Unavailable")}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="fstopc-muted">{copy("正在读取交付清单…", "Loading delivery manifest…")}</p>
            )}
          </div>

          {status.history.length > 0 && (
            <div className="fstopc-section">
              <h5>{copy("停点 C 决定历史（只追加）", "Stop C Decision History (append-only)")}</h5>
              <div className="fstopc-history">
                {status.history.slice().reverse().map((h) => (
                  <div className="fstopc-history-item" key={h.id}>
                    <strong><code>{h.id}</code></strong> · {actionLabel(h.action, en)} · <code>{h.version}</code> · {h.valid ? copy("有效", "Valid") : `${copy("已失效", "Invalid")} (${h.invalidationReasons.map((x) => word(INVALID_WORDS, x, en)).join(copy("、", ", "))})`} · {h.timestamp}
                    {h.limitations && <div>{copy("局限：", "Limitations: ")}{h.limitations}</div>}
                    {h.reason && <div>{copy("原因：", "Reason: ")}{h.reason}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
