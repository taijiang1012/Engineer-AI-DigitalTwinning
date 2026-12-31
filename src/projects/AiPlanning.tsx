import { FileUp } from "lucide-react";
import { compareDrafts, prepareDraft, readSchedule, sectionKeys, type Draft } from "./intake";
import DraftReview, { type ReviewedDraft } from "./DraftReview";
import "./intake.css";
import { useLanguage } from "../design/Language";
import type { BeamDraft } from "./beamDemo";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import FemEnvCard from "./FemEnvCard";
import FemTaskList from "./FemTaskList";
import FemProgress, { useFemSnapshot } from "./FemProgress";
import { femSheetFingerprint, femSheetToProject } from "../modeling/femSheet";
import { femImportOf, saveFemTaskLink, type FemTaskLink } from "./store";
import type { FemConnectorState } from "./useFemHub";
import { browserConnector, buildAtLeast, ConnectorError, expectedBuild, fem, storedKey, type FemEnv, type FemFileRole, type FemSheetData, type FemTask } from "../setup/connector";
import { buildFemStartOptions, type CodeSystemChoice, type SourcesCompleteChoice } from "./femControl";
import type { FemStartScope, FemStartTarget } from "../setup/connector";

type Provider = "openai" | "anthropic" | "gemini";
type Mode = "personal" | "trial";
const limit = 10 * 1024 * 1024;
/** The local fem path takes drawings up to the connector's upload limit (FEM_UPLOAD_LIMIT). */
const femLimit = 80 * 1024 * 1024;
/** File types the connector's /fem/tasks/upload accepts (FEM_UPLOAD_TYPES). */
const femTypes = /\.(pdf|png|jpe?g|txt|md|csv|xlsx|docx|inp|cae)$/i;
type AiPath = "fem" | "key";
type UploadItemState = {
  status: "pending" | "uploading" | "done" | "error" | "cancelled";
  progress: number;
  error?: string;
  duplicateOf?: string[];
  sha256?: string;
};

function encodePdf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("无法读取 PDF。"));
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.readAsDataURL(file);
  });
}

type Schedule = { name: string; draft: Draft };
type Plan = { plan: string; model: string; incomplete: boolean; beamDraft?: BeamDraft; modelDraft?: unknown; reviewItems: string[] };

export default function AiPlanning({ goal, onGoal, onBeamDraft, onReview, onCreate, name, onName, sampleRequest = 0, externalConnector, onFemTaskStarted }: {
  goal: "model" | "calibrate"; onGoal: (value: "model" | "calibrate") => void;
  onBeamDraft?: (draft?: BeamDraft) => void; onReview?: (items: string[]) => void;
  onCreate: (draft: ReviewedDraft) => void; name: string; onName: (value: string) => void;
  /** Increment to load the nine-part example once (e.g. from /projects?sample=9). */
  sampleRequest?: number;
  /** Shared connector state owned by the projects page so pairing happens in one place. */
  externalConnector?: FemConnectorState;
  /** Called immediately after a local plugin task is started (switches to its live card). */
  onFemTaskStarted?: (record: FemTaskLink) => void;
}) {
  const { locale, t } = useLanguage();
  const en = locale === "en";
  const [provider, setProvider] = useState<Provider>("gemini");
  const [mode, setMode] = useState<Mode>("personal");
  const [geminiModel, setGeminiModel] = useState("gemini-3.5-flash-lite");
  const [trial, setTrial] = useState<Partial<Record<Provider, boolean>>>({});
  const [credential, setCredential] = useState("");
  const [description, setDescription] = useState("");
  // Drawings: the local fem path takes several (≤ 80 MB each); the API-key path accepts exactly one (≤ 10 MB).
  const [pdfs, setPdfs] = useState<File[]>([]);
  const pdf = pdfs[0];
  const [modelFiles, setModelFiles] = useState<File[]>([]);
  const [roleOverrides, setRoleOverrides] = useState<Record<string, FemFileRole>>({});
  const [startScope, setStartScope] = useState<FemStartScope>(goal === "calibrate" ? "full" : "model");
  const [caeModelChoices, setCaeModelChoices] = useState<string[]>([]);
  const [selectedCaeModel, setSelectedCaeModel] = useState("");
  const [caeProbeNote, setCaeProbeNote] = useState("");
  const [targetModes, setTargetModes] = useState("");
  const [targetCompare, setTargetCompare] = useState<"" | "freq" | "freq_and_shape">("");
  const [targetFreqTol, setTargetFreqTol] = useState("");
  const [targetMacMin, setTargetMacMin] = useState("");
  const [targetOther, setTargetOther] = useState("");
  const [textFile, setTextFile] = useState<File>();
  const [scheduleFile, setScheduleFile] = useState<File>();
  const [aiPath, setAiPath] = useState<AiPath>("fem");
  const [schedule, setSchedule] = useState<Schedule>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<Plan>();
  const [review, setReview] = useState<{ draft: Draft; questions: string[]; source: string }>();
  const [showAI, setShowAI] = useState(false);
  const [drag, setDrag] = useState(false);
  const [sourcesComplete, setSourcesComplete] = useState<SourcesCompleteChoice>("undecided");
  const [codeSystem, setCodeSystem] = useState<CodeSystemChoice>("undecided");
  useEffect(() => {
    setStartScope((prev) => (prev === "calibrate" && goal === "calibrate" ? prev : goal === "calibrate" ? "full" : "model"));
  }, [goal]);
  const aiRequired = !!pdf || !!description.trim() || modelFiles.length > 0;
  const sending = showAI || aiRequired;
  // The example must never overwrite an uploaded schedule, a draft under review or the user's own PDF/notes.
  const hasUserInput = !!schedule || !!pdf || modelFiles.length > 0 || !!description.trim() || !!review || !!result;
  const keyPath = sending && aiPath === "key";
  const invalidPdf = keyPath && (pdfs.length > 1 || (pdf?.size ?? 0) > limit);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  // Removing all AI inputs also revokes the previous selection and credentials.
  useEffect(() => {
    if (!sending) { setCredential(""); setAiPath("fem"); }
  }, [sending]);
  const canSend = !invalidPdf && credential.trim() && (mode === "personal" || trial[provider]);

  const startTarget = useMemo<FemStartTarget | undefined>(() => {
    const modes = targetModes.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean);
    const freqTol = targetFreqTol.trim() === "" ? undefined : Number(targetFreqTol);
    const macMin = targetMacMin.trim() === "" ? undefined : Number(targetMacMin);
    const other = targetOther.trim();
    if (!modes.length && !targetCompare && freqTol === undefined && macMin === undefined && !other) return undefined;
    return {
      ...(modes.length ? { modes } : {}),
      ...(targetCompare ? { compare: targetCompare } : {}),
      ...(freqTol !== undefined && Number.isFinite(freqTol) ? { freq_tol_pct: freqTol } : {}),
      ...(macMin !== undefined && Number.isFinite(macMin) ? { mac_min: macMin } : {}),
      ...(other ? { other } : {}),
    };
  }, [targetModes, targetCompare, targetFreqTol, targetMacMin, targetOther]);

  const localFem = useLocalFem({
    enabled: sending && aiPath === "fem",
    pdfs,
    modelFiles,
    textFile,
    scheduleFile,
    roleOverrides,
    setRoleOverrides,
    description,
    name,
    goal,
    startScope,
    caeModelChoices,
    setCaeModelChoices,
    selectedCaeModel,
    setSelectedCaeModel,
    caeProbeNote,
    setCaeProbeNote,
    startTarget,
    sourcesComplete,
    codeSystem,
    externalConnector,
    onFemTaskStarted,
  });

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/ai/options", { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (data?.trial) setTrial(data.trial);
        if (typeof data?.geminiModel === "string") setGeminiModel(data.geminiModel);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const locked = busy || localFem.starting;
  function switchPath() {
    // <summary> can still be clicked in a disabled fieldset. Never switch while
    // importing files or transferring them to the local connector.
    if (locked && !request.current) return;
    request.current?.abort();
    request.current = null;
    setBusy(false);
    setCredential("");
    setAiPath(keyPath ? "fem" : "key");
    resetResult();
  }
  function resetResult() {
    setResult(undefined);
    setReview(undefined);
    onBeamDraft?.(undefined);
    onReview?.([]);
    setError("");
  }
  async function addFiles(files: File[]) {
    if (!files.length || locked) return;
    setBusy(true);
    resetResult();
    try {
      const seen = new Set<string>();
      let nextPdfs = pdfs, nextModels = modelFiles, nextTable = schedule, nextText = description, nextTextFile = textFile, nextScheduleFile = scheduleFile;
      const added: File[] = [];
      const addedModels: File[] = [];
      for (const file of files) {
        const kind = /\.pdf$/i.test(file.name) ? "pdf"
          : /\.(inp|cae)$/i.test(file.name) ? "model"
            : /\.(txt|md)$/i.test(file.name) ? "text"
              : /\.(csv|tsv|xlsx|json)$/i.test(file.name) ? "table" : "";
        if (!kind || ((kind === "text" || kind === "table") && seen.has(kind))) throw Error(t("一次可选多份 PDF 图纸、INP/CAE 模型文件、一份 TXT 或 MD 和一份构件表。"));
        seen.add(kind);
        if (kind === "pdf") {
          if (file.size > femLimit || await file.slice(0, 5).text() !== "%PDF-") throw Error(t("请选择有效的 PDF 图纸，最大 80 MB。"));
          if (added.some(a => a.name === file.name)) throw Error(en ? "Rename duplicate PDFs before uploading." : "同批图纸文件名重复，请先重命名。");
          added.push(file);
        } else if (kind === "model") {
          if (file.size > femLimit || file.size <= 0) throw Error(en ? "Select a non-empty INP or CAE file up to 80 MB." : "请选择非空的 INP 或 CAE 模型文件（最大 80 MB）。");
          if (addedModels.some(a => a.name === file.name)) throw Error(en ? "Rename duplicate model files before uploading." : "同批模型文件名重复，请先重命名。");
          addedModels.push(file);
        } else if (kind === "text") {
          if (file.size > 80000 || (nextText = await file.text()).length > 20000) throw Error(en ? "Use up to 20,000 characters." : "结构说明请控制在 20000 字符以内。");
          nextTextFile = file;
        } else { nextTable = { name: file.name, draft: await readSchedule(file, en) }; nextScheduleFile = file; }
      }
      if (added.length) nextPdfs = [...pdfs.filter(p => !added.some(a => a.name === p.name)), ...added];
      if (addedModels.length) {
        nextModels = [...modelFiles.filter(m => !addedModels.some(a => a.name === m.name)), ...addedModels];
        setCaeModelChoices([]);
        setSelectedCaeModel("");
        setCaeProbeNote("");
      }
      if (nextPdfs.length > 12) throw Error(en ? "Upload up to 12 drawings at a time." : "一次最多上传 12 份图纸。");
      setPdfs(nextPdfs);
      setModelFiles(nextModels);
      setSchedule(nextTable);
      setScheduleFile(nextScheduleFile);
      setDescription(nextText);
      setTextFile(nextTextFile);
      if (addedModels.length > 0) {
        onGoal("calibrate");
        setStartScope("calibrate");
      }
    } catch (cause) {
      // An invalid replacement must not silently submit an older document.
      setSchedule(undefined);
      setScheduleFile(undefined);
      setPdfs([]);
      setModelFiles([]);
      if (textFile) { setTextFile(undefined); setDescription(""); }
      setError(cause instanceof SyntaxError ? (en ? "Invalid JSON." : "JSON 格式错误，请检查文件。") : String(cause instanceof Error ? cause.message : cause));
    } finally { setBusy(false); }
  }

  async function loadSample() {
    setBusy(true);
    try {
      const response = await fetch("/smartbridge-schedule.csv");
      if (!response.ok) throw Error();
      const sample = new File([await response.blob()], "smartbridge-schedule.csv");
      const draft = await readSchedule(sample, en);
      resetResult();
      setSchedule({ name: sample.name, draft });
      setScheduleFile(sample);
      setReview({ draft, questions: [], source: sample.name });
      setError("");
      if (!name.trim()) onName(en ? "Two-span bridge · Example" : "双跨梁桥 · 示例");
    } catch {
      setError(en ? "Could not load the example schedule." : "无法读取构件表示例。");
    } finally { setBusy(false); }
  }

  useEffect(() => {
    if (sampleRequest > 0 && !locked && !hasUserInput) void loadSample();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sampleRequest]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (sending && aiPath === "fem") return; // the local Claude Code path starts from its own button
    if (locked || request.current || (sending && !canSend) || (!schedule && !aiRequired)) return;
    const controller = new AbortController();
    request.current = controller;
    resetResult();
    setBusy(true);
    try {
      let draft = schedule?.draft;
      const source = [schedule?.name, pdf?.name, description.trim() && (en ? "Description" : "结构说明")].filter(Boolean).join(" · ");
      const questions: string[] = [];
      if (sending) {
        const table = draft ? "\n构件表（已有编号和读数请保留，与图纸不一致时按编号指出冲突；generated=true 为自动编号，并非图纸编号，坐标和尺寸 m，偏移 mm，path 为主缆相对中心的归一化折线，E MPa，密度 kg/m³；section 为可选截面，type 为 box/t/i/bearing，web/top/bottom/plate 为厚度 m，未给出的厚度留空不要猜测）：\n" +
          JSON.stringify(draft.rows.map(({ id, generated, kind, name, values, source, section, path }) => ({ id, path, ...(generated ? { generated: true } : {}), kind, name, ...values,
            ...(section?.type || sectionKeys.some(k => section?.[k]) ? { section: Object.fromEntries(Object.entries(section).filter(([, v]) => v)) } : {}), source }))) : "";
        if ((description + table).length > 20000) throw Error(en ? "Combined AI input exceeds 20,000 characters. Use local schedule review or shorten the input." : "说明与构件表合计超过 AI 输入上限 20000 字符，请缩短资料或单独在本地核对构件表。");
        const document = pdf ? { name: pdf.name, data: await encodePdf(pdf) } : undefined;
        if (controller.signal.aborted) return;
        const response = await fetch("/api/ai/plan", {
          signal: controller.signal, redirect: "error",
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider, mode, locale, credential: credential.trim(), description: description + table,
            pdf: document }),
        });
        if (!response.headers.get("Content-Type")?.includes("application/json")) throw Error(t("无法连接平台的 AI 服务。"));
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) throw Error(data.error || t("生成建模计划失败。"));
        const items: string[] = Array.isArray(data.reviewItems) ? data.reviewItems.filter((q: unknown) => typeof q === "string") : [];
        setResult({ ...data, reviewItems: items });
        if (data.incomplete) return;
        questions.push(...items);
        if (data.modelDraft) {
          const ai = prepareDraft(data.modelDraft, en);
          if (draft) questions.push(...compareDrafts(draft, ai, en));
          else draft = ai;
        }
      }
      if (draft) setReview({ draft, questions, source });
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : t("生成建模计划失败。"));
    } finally {
      if (request.current === controller) { request.current = null; setBusy(false); }
    }
  }

  useEffect(() => {
    if (review || result) document.querySelector(".in-start .pr-ai-result, .in-review")?.scrollIntoView({ block: "start" });
  }, [review, result]);

  return <section className="pr-start-card pr-ai in-start" aria-labelledby="pr-ai-title">
    <div className="in-head">
      <div>
        <div className="pr-card-heading"><FileUp/><h2 id="pr-ai-title">{en ? "1 · Give the materials" : "1 · 给资料"}</h2></div>
        <p className="pr-card-description">{t("选文件、拖入，或直接用文字描述。构件表在本地核对；图纸和说明由本机 Claude Code 用 Ziluo fem 插件读取。")}</p>
      </div>
      <button type="button" className="pr-primary in-sample" disabled={locked || hasUserInput}
        title={hasUserInput ? (en ? "Remove the current files to try the example" : "移除当前资料后可试用示例") : undefined}
        onClick={() => { if (!hasUserInput) void loadSample(); }}>{en ? "Try 9 parts" : "试用九构件示例"}</button>
    </div>
    <form className="pr-card-body" onSubmit={submit}>
      <fieldset disabled={locked} onKeyDown={event => {
        // Typing a name or a credential must never submit the drawing implicitly.
        if (event.key === "Enter" && event.target instanceof HTMLInputElement && ["text", "password"].includes(event.target.type)) event.preventDefault();
      }}>
        <div className="in-sources">
          <div>
            <label className={"pr-upload pr-dropzone in-drop" + (drag ? " is-dragging" : "")}
              onDragOver={e => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
              onDrop={e => { e.preventDefault(); setDrag(false); void addFiles(Array.from(e.dataTransfer.files)); }}>
              <FileUp size={22}/><strong>{en ? "Drop files or browse" : "拖入图纸、说明或构件表"}</strong>
              <small>{t("PDF 图纸 / INP 或 CAE 模型 ≤ 80 MB · TXT / MD · XLSX / CSV / TSV / JSON ≤ 5 MB")}</small>
              <input aria-label={en ? "Project files" : "上传工程资料"} type="file" multiple accept=".pdf,.txt,.md,.csv,.tsv,.xlsx,.json,.inp,.cae"
                onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ""; void addFiles(files); }}/>
            </label>
            <div className="in-files">
              {schedule && <button type="button" onClick={() => { setSchedule(undefined); setScheduleFile(undefined); resetResult(); }}>{schedule.name} · {schedule.draft.rows.length} ×</button>}
              {pdfs.map(file => <button type="button" key={file.name} onClick={() => { setPdfs(list => list.filter(p => p !== file)); resetResult(); }}>{file.name} ×</button>)}
              {modelFiles.map(file => <button type="button" key={file.name} onClick={() => { setModelFiles(list => list.filter(m => m !== file)); resetResult(); }}>{file.name} ×</button>)}
              {textFile && <button type="button" onClick={() => { setTextFile(undefined); setDescription(""); resetResult(); }}>{textFile.name} ×</button>}
            </div>
            <a href="/smartbridge-schedule.csv" download className="in-link">{en ? "Download example schedule (CSV)" : "下载带坐标的构件表示例（CSV）"}</a>
            <p className="pr-file-note">{en ? "Match the example headers. XLSX reads the first sheet. Empty IDs are assigned automatically." : "按示例表头填写，Excel 读取首张表。已有编号保留，空编号按构件类型分配。"}</p>
          </div>
          <div>
            <label htmlFor="pr-project-name">{t("项目名称 ")}
              <input id="pr-project-name" className="pr-name-input" value={name} maxLength={100}
                onChange={e => onName(e.target.value)} placeholder={t("例如：三跨梁桥静载分析")}/>
            </label>
            <label>{t("结构说明或建模要求")}<textarea className="pr-name-input" rows={3} maxLength={20000} value={description}
              placeholder={en ? "Include the origin, axes, dimensions, materials and drawing references." : "可粘贴说明，注明坐标原点、构件尺寸、材料与图号。"}
              onChange={e => { setDescription(e.target.value); setTextFile(undefined); resetResult(); }}/></label>
          </div>
        </div>
        <label className="in-ai-toggle"><input type="checkbox" checked={sending} disabled={aiRequired}
          onChange={e => { setShowAI(e.target.checked); resetResult(); }}/>
          {en ? "Review with AI" : "使用 AI 核对资料"}{aiRequired && (en ? " · Required for PDF and text" : " · PDF 和结构说明需要 AI 解析")}</label>
        {sending && <details className="in-key-path" open={keyPath}>
          <summary onClick={event => { event.preventDefault(); switchPath(); }}>{t("备用：用 API Key 读图")}</summary>
          {keyPath && <>
          {invalidPdf && <p role="alert" className="pr-ai-error">{t("用 API Key 读图时只能附一份 PDF，最大 10 MB。")}</p>}
          <div className="in-connect">
            <label>{t("AI 服务")}<select className="pr-name-input" value={provider} onChange={event => {
              setProvider(event.target.value as Provider); setCredential(""); resetResult();
            }}>
              <option value="openai">ChatGPT (OpenAI) · GPT-4.1 mini</option>
              <option value="anthropic">Claude (Anthropic) · Haiku 4.5</option>
              <option value="gemini">Gemini (Google) · {geminiModel === "gemini-3.5-flash-lite" ? "3.5 Flash-Lite" : geminiModel}</option>
            </select></label>
            <label>{t("使用方式")}<select className="pr-name-input" value={mode} onChange={event => {
              setMode(event.target.value as Mode); setCredential(""); resetResult();
            }}>
              <option value="personal">{t("使用自己的 API Key")}</option>
              <option value="trial">{t("项目免费试用")}</option>
            </select></label>
            {mode === "trial" && !trial[provider] ? <p>{t("该服务的项目免费试用暂未开放。")}</p> :
              <label>{mode === "trial" ? t("实验访问码") : "API Key"}
                <input className="pr-name-input" type="password" autoComplete="off" required maxLength={512}
                  value={credential} onChange={event => setCredential(event.target.value)}/></label>}
          </div>
          <p className="pr-file-note">{en ? "The selected provider receives the drawing, notes and component values when you submit. Provider charges may apply. Keys are not saved." : "提交后会把图纸、说明和构件表读数发给所选服务商，可能产生 API 费用。密钥不会保存。"}</p>
          </>}
        </details>}
        <fieldset className="pr-goal">
          <legend>{en ? "2 · What to do" : "2 · 要做什么"}</legend>
          <label><input type="radio" name="pr-goal" checked={startScope === "model"} onChange={() => { setStartScope("model"); onGoal("model"); }}/>{en ? "Model only" : "只建模"}</label>
          <label><input type="radio" name="pr-goal" checked={startScope === "full"} onChange={() => { setStartScope("full"); onGoal("calibrate"); }}/>{en ? "Model then calibrate" : "建模后校准"}</label>
          <label><input type="radio" name="pr-goal" checked={startScope === "calibrate"} onChange={() => { setStartScope("calibrate"); onGoal("calibrate"); }}/>{en ? "Calibrate existing model" : "校准已有模型"}</label>
          {startScope === "full" && <p className="pr-file-note">{en ? "After model review, select a matching solver model and verify sensor channels. No solve starts automatically." : "审核后再选择匹配的求解模型，核对传感器测点。系统不会自动提交计算。"}</p>}
          {startScope === "calibrate" && <p className="pr-file-note">{en ? "Provide an existing .inp file (or .cae when Abaqus is installed on this computer). The original stays read-only and a separate baseline copy is recorded with SHA-256." : "请提供已有的 .inp 文件（若本机装有 Abaqus 也可提供 .cae）。原件保持只读，并独立建立带哈希记录的基准副本。"}</p>}
          {startScope === "calibrate" && caeProbeNote && <p className="pr-ai-error" role="status">{caeProbeNote}</p>}
          {startScope === "calibrate" && caeModelChoices.length > 1 && (
            <label htmlFor="pr-cae-model">
              {en ? "Select model from CAE file (required)" : "选择 CAE 文件中的模型（必选）"}
              <select id="pr-cae-model" className="pr-name-input" value={selectedCaeModel} onChange={e => setSelectedCaeModel(e.target.value)}>
                <option value="">{en ? "-- Choose a model --" : "-- 请选择模型 --"}</option>
                {caeModelChoices.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
          )}
          <div className="pr-start-meta">
            <label htmlFor="pr-sources-complete">
              {en ? "Sources complete" : "资料是否完整"}
              <select
                id="pr-sources-complete"
                className="pr-name-input"
                value={sourcesComplete}
                onChange={e => setSourcesComplete(e.target.value as SourcesCompleteChoice)}
              >
                <option value="undecided">{en ? "Undecided (not a commitment)" : "未定（不记为承诺）"}</option>
                <option value="yes">{en ? "Yes (complete)" : "是（已齐全）"}</option>
                <option value="no">{en ? "No (more may follow)" : "否（可能补充）"}</option>
              </select>
            </label>
            <label htmlFor="pr-code-system">
              {en ? "Code system" : "规范体系"}
              <select
                id="pr-code-system"
                className="pr-name-input"
                value={codeSystem}
                onChange={e => setCodeSystem(e.target.value as CodeSystemChoice)}
              >
                <option value="undecided">{en ? "Undecided" : "未定"}</option>
                <option value="US">US</option>
                <option value="CN">CN</option>
                <option value="US+CN">US+CN</option>
              </select>
            </label>
          </div>
          <p className="pr-file-note">{en ? "Default \"Undecided\" is never recorded as an engineer commitment." : "默认的“未定”不会记作工程师承诺。"}</p>
          <details className="in-section">
            <summary>{en ? "Optional initial targets (blank = undecided, never recorded as a commitment)" : "初始目标（可选，留空为未定，不会记为工程师承诺）"}</summary>
            <div className="pr-start-meta in-targets-grid">
              <label htmlFor="pr-target-modes">
                {en ? "Required modes" : "必达模态"}
                <input id="pr-target-modes" className="pr-name-input" type="text" maxLength={200}
                  value={targetModes} onChange={e => setTargetModes(e.target.value)}
                  placeholder={en ? "Undecided (e.g. V1, V2, T1)" : "未定（如 V1, V2, T1）"}/>
              </label>
              <label htmlFor="pr-target-compare">
                {en ? "Comparison" : "比较方式"}
                <select id="pr-target-compare" className="pr-name-input" value={targetCompare}
                  onChange={e => setTargetCompare(e.target.value as "" | "freq" | "freq_and_shape")}>
                  <option value="">{en ? "Undecided" : "未定"}</option>
                  <option value="freq">{en ? "Frequency only" : "仅频率"}</option>
                  <option value="freq_and_shape">{en ? "Frequency and mode shape" : "频率加振型"}</option>
                </select>
              </label>
              <label htmlFor="pr-target-tol">
                {en ? "Allowed freq error (%)" : "允许频率误差（%）"}
                <input id="pr-target-tol" className="pr-name-input" type="number" step="0.1" min="0.1" max="100"
                  value={targetFreqTol} onChange={e => setTargetFreqTol(e.target.value)}
                  placeholder={en ? "Undecided" : "未定"}/>
              </label>
              <label htmlFor="pr-target-mac">
                {en ? "Minimum MAC" : "最小振型相似度"}
                <input id="pr-target-mac" className="pr-name-input" type="number" step="0.01" min="0.01" max="1"
                  value={targetMacMin} onChange={e => setTargetMacMin(e.target.value)}
                  placeholder={en ? "Undecided" : "未定"}/>
              </label>
            </div>
            <label htmlFor="pr-target-other">
              {en ? "Other requirements" : "其他要求"}
              <textarea id="pr-target-other" className="pr-name-input" rows={2} maxLength={1000}
                value={targetOther} onChange={e => setTargetOther(e.target.value)}
                placeholder={en ? "Undecided" : "未定"}/>
            </label>
          </details>
        </fieldset>
        {sending && !keyPath && localFem.panel}
        {(!sending || keyPath) && <button className="pr-primary" type="submit" disabled={busy || (!schedule && !aiRequired) || (sending && !canSend)}>
          {busy ? t("正在分析资料…") : (en ? "3 · Start" : "3 · 开始") + (sending ? t("（用 API Key 读取资料）") : (en ? " (check the schedule locally)" : "（本地核对构件表）"))}</button>}
      </fieldset>
    </form>
    {error && <p className="pr-ai-error" role="alert">{t(error)}</p>}
    {localFem.progress}
    {localFem.tasksPanel}
    {result && <article className="pr-ai-result" aria-live="polite">
      <h3>{t("建模计划草稿")} · {result.model}</h3>
      {result.incomplete && <p role="alert">{en ? "Truncated response. Split the input and retry." : "输出被截断，已停用本次草稿。请拆分资料后重试。"}</p>}
      <div>{result.plan}</div>
      {!review && <><ol>{result.reviewItems.map((q, i) => <li key={i}>{q}</li>)}</ol>
        <p>{en ? "No usable part list. Add component IDs, positions and dimensions or attach a schedule." : "尚未得到可用的构件清单，请补充编号、位置、尺寸或附上构件表。"}</p></>}
    </article>}
    {review && <DraftReview {...review} plan={result?.plan} model={result?.model} onCreate={onCreate}/>}
  </section>;
}

// ---- 本机 Claude Code 读图（Ziluo fem 插件） ------------------------------------------------
// The local connector (public/abaqus/smartbridge_connector.py, "fem-intake") opens a task sb-<project id>,
// receives the files, starts the plugin's dashboard host with scope "model", and reports its progress and
// the model sheet. Nothing here reads a path on this computer; the connector builds every path itself.

const femTaskKey = "smartbridge.fem-intake.v1";
type FemTaskRecord = { projectId: string; task: string; name: string; goal: "model" | "calibrate"; started: string };
function readFemTask(): FemTaskRecord | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(femTaskKey) || "null");
    return value && typeof value.task === "string" && typeof value.projectId === "string" ? value : undefined;
  } catch { return undefined; }
}
function saveFemTask(record: FemTaskRecord | undefined) {
  try { if (record) localStorage.setItem(femTaskKey, JSON.stringify(record)); else localStorage.removeItem(femTaskKey); } catch { /* the page keeps it */ }
}
/** Project ids of this path are short enough for the connector's task names (≤ 40: sb-fem-<12 hex>). */
const newFemProjectId = () => "fem-" + Array.from(crypto.getRandomValues(new Uint8Array(6)), n => n.toString(16).padStart(2, "0")).join("");
const roleOf = (file: { name: string }): FemFileRole =>
  /\.(inp|cae)$/i.test(file.name) ? "model"
    : /\.(pdf|png|jpe?g)$/i.test(file.name) ? "drawing"
      : /\.(txt|md|docx)$/i.test(file.name) ? "description"
        : "data";

function rolePurposeLabel(role: FemFileRole, en: boolean): string {
  switch (role) {
    case "drawing": return en ? "Drawing (geometry & notes)" : "图纸（几何与标注）";
    case "description": return en ? "Description (structure text)" : "结构说明（文字描述）";
    case "data": return en ? "Measured / schedule data" : "实测/构件表数据";
    case "model": return en ? "Existing model (INP/CAE)" : "已有模型（INP/CAE）";
    case "skip": return en ? "Skip (do not pass to plugin)" : "跳过（不传给插件）";
  }
}

function useLocalFem({
  enabled, pdfs, modelFiles, textFile, scheduleFile, roleOverrides, setRoleOverrides,
  description, name, goal, startScope, caeModelChoices, setCaeModelChoices, selectedCaeModel, setSelectedCaeModel,
  caeProbeNote, setCaeProbeNote, startTarget, sourcesComplete, codeSystem, externalConnector, onFemTaskStarted,
}: {
  enabled: boolean; pdfs: File[]; modelFiles: File[]; textFile?: File; scheduleFile?: File;
  roleOverrides: Record<string, FemFileRole>;
  setRoleOverrides: (fn: (prev: Record<string, FemFileRole>) => Record<string, FemFileRole>) => void;
  description: string; name: string; goal: "model" | "calibrate"; startScope: FemStartScope;
  caeModelChoices: string[]; setCaeModelChoices: (models: string[]) => void;
  selectedCaeModel: string; setSelectedCaeModel: (m: string) => void;
  caeProbeNote: string; setCaeProbeNote: (msg: string) => void;
  startTarget?: FemStartTarget;
  sourcesComplete: SourcesCompleteChoice; codeSystem: CodeSystemChoice;
  externalConnector?: FemConnectorState;
  onFemTaskStarted?: (record: FemTaskLink) => void;
}) {
  const { locale, t } = useLanguage();
  const en = locale === "en";
  const [ownKey, setOwnKey] = useState("");
  const [ownConnected, setOwnConnected] = useState(false);
  const [ownOutdated, setOwnOutdated] = useState(false);
  const [ownPaired, setOwnPaired] = useState(false);
  const [ownEnv, setOwnEnv] = useState<FemEnv | null>(null);
  const [ownChecking, setOwnChecking] = useState(false);
  const [task, setTask] = useState<FemTaskRecord | undefined>(readFemTask);
  const [stage, setStage] = useState("");
  const [error, setError] = useState("");
  const [tasks, setTasks] = useState<FemTask[]>([]);
  const [uploadStates, setUploadStates] = useState<Record<string, UploadItemState>>({});
  const [pendingTaskId, setPendingTaskId] = useState<string>("");
  const [localPathInput, setLocalPathInput] = useState("");
  const [localImports, setLocalImports] = useState<Array<{ name: string; size: number; sha256: string; duplicateOf?: string[] }>>([]);
  const [addingPath, setAddingPath] = useState(false);
  const [probingCae, setProbingCae] = useState(false);
  const uploadAbortRef = useRef<AbortController | null>(null);
  const attempt = useRef(0);
  const pairingRef = useRef(false);

  const key = externalConnector ? externalConnector.key : ownKey;
  const connected = externalConnector ? externalConnector.connected : ownConnected;
  const outdated = externalConnector ? externalConnector.outdated : ownOutdated;
  const paired = externalConnector ? externalConnector.paired : ownPaired;
  const env = externalConnector ? externalConnector.env : ownEnv;
  const checking = externalConnector ? externalConnector.checking : ownChecking;

  const disconnect = useCallback(() => {
    if (externalConnector) { externalConnector.disconnect(); return; }
    setOwnKey("");
    setOwnPaired(false);
    setOwnEnv(null);
    setTasks([]);
  }, [externalConnector]);
  const refresh = useCallback(async (pair = false) => {
    if (externalConnector) {
      if (pair) await externalConnector.pair();
      else await externalConnector.retry();
      return;
    }
    const id = ++attempt.current;
    setOwnChecking(true);
    setError("");
    let secret = "";
    try {
      const info = await browserConnector.info();
      if (id !== attempt.current) return;
      setOwnConnected(Boolean(info));
      const fresh = Boolean(info && buildAtLeast(info.build, expectedBuild) && info.features?.includes("fem-intake"));
      setOwnOutdated(Boolean(info) && !fresh);
      if (!info || !fresh) {
        disconnect();
        return;
      }
      if (pair) {
        pairingRef.current = true;
        try {
          secret = await browserConnector.pair();
        } finally {
          pairingRef.current = false;
        }
      } else {
        secret = storedKey();
      }
      if (id !== attempt.current) return;
      if (!secret) {
        disconnect();
        return;
      }
      setOwnKey(secret);
      setOwnPaired(true);
      let next: FemEnv;
      try {
        next = await fem.env(secret);
      } catch (cause) {
        if (rejected(cause)) throw cause;
        await new Promise((resolve) => setTimeout(resolve, 600));
        if (id !== attempt.current) return;
        next = await fem.env(secret);
      }
      if (id !== attempt.current) return;
      setOwnEnv(next);
    } catch (cause) {
      if (id !== attempt.current) return;
      if (rejected(cause)) {
        disconnect();
        return;
      }
      if (secret) {
        setOwnKey(secret);
        setOwnPaired(true);
      }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (id === attempt.current) setOwnChecking(false);
    }
  }, [disconnect, externalConnector]);

  useEffect(() => {
    if (externalConnector) return;
    void refresh();
    const again = () => {
      if (pairingRef.current) return;
      void refresh();
    };
    window.addEventListener("engineer-paired", again);
    return () => { attempt.current++; window.removeEventListener("engineer-paired", again); };
  }, [refresh, externalConnector]);

  // Tasks on this computer, also those another browser started (GET /fem/tasks lists names and states, no paths).
  useEffect(() => {
    if (externalConnector || !key || !paired) return;
    let live = true;
    fem.tasks(key)
      .then(reply => { if (live) setTasks(Array.isArray(reply.tasks) ? reply.tasks : []); })
      .catch(cause => { if (live && rejected(cause)) disconnect(); });
    return () => { live = false; };
  }, [externalConnector, key, paired, task?.task, disconnect]);

  function open(item: FemTask) {
    const record: FemTaskRecord = { projectId: item.name.slice(3), task: item.name, name: item.title || item.name,
      goal: item.goal === "calibrate" ? "calibrate" : "model", started: item.created || new Date().toISOString() };
    setError("");
    saveFemTask(record);
    setTask(record);
  }

  const ready = connected && paired && env?.claude === "ready" && Boolean(env?.plugin) && env?.pymupdf;
  const uploads = [
    ...pdfs,
    ...modelFiles,
    ...(textFile && femTypes.test(textFile.name) ? [textFile] : []),
    ...(scheduleFile && femTypes.test(scheduleFile.name) ? [scheduleFile] : []),
  ];
  const skipped = scheduleFile && !femTypes.test(scheduleFile.name) ? scheduleFile.name : "";
  const allEntries: Array<{ name: string; size: number; source: "upload" | "local" }> = [
    ...uploads.map(f => ({ name: f.name, size: f.size, source: "upload" as const })),
    ...localImports.filter(li => !uploads.some(u => u.name === li.name)).map(li => ({ name: li.name, size: li.size, source: "local" as const })),
  ];
  const roleMap: Record<string, FemFileRole> = Object.fromEntries(
    allEntries.map(item => [item.name, roleOverrides[item.name] ?? roleOf(item)]),
  );
  const missingItems: string[] = [];
  const hasModel = allEntries.some(item => roleMap[item.name] === "model");
  const hasDescOrDrawing = allEntries.some(item => roleMap[item.name] === "description" || roleMap[item.name] === "drawing") || description.trim().length > 0;
  const hasData = allEntries.some(item => roleMap[item.name] === "data");
  if (startScope === "calibrate") {
    if (!hasModel) missingItems.push(en ? "Existing model file (.inp or .cae)" : "已有模型文件（.inp 或 .cae）");
    if (caeModelChoices.length > 1 && !selectedCaeModel) missingItems.push(en ? "Select a model from the multi-model CAE file" : "需从多模型 CAE 中明确选择一个模型");
  } else {
    if (!hasDescOrDrawing) missingItems.push(en ? "Structure description (file or text) or drawing" : "结构说明（文件或文字）或图纸");
  }
  if ((startScope === "full" || startScope === "calibrate") && !hasData) {
    missingItems.push(en ? "Measured modal data (can be provided later before Stop B)" : "实测模态数据（可在停点 B 前补充）");
  }
  const hasBlockingMissing = startScope === "calibrate"
    ? (!hasModel || (caeModelChoices.length > 1 && !selectedCaeModel))
    : !hasDescOrDrawing;

  const canStart = enabled && ready && key && !checking && (Boolean(onFemTaskStarted) || !task) && !stage && !hasBlockingMissing;

  function ensureTaskId(): string {
    if (pendingTaskId) return pendingTaskId;
    const projectId = newFemProjectId();
    const tid = "sb-" + projectId;
    setPendingTaskId(tid);
    return tid;
  }

  async function importLocalPath() {
    const raw = localPathInput.trim();
    if (!raw || !key || addingPath) return;
    setError("");
    setAddingPath(true);
    try {
      const tid = ensureTaskId();
      const res = await fem.addPath(key, { name: tid, path: raw, requestId: "add-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8) });
      setLocalImports(prev => [...prev.filter(x => x.name !== res.filename), { name: res.filename, size: res.size, sha256: res.sha256, duplicateOf: res.duplicateOf }]);
      setLocalPathInput("");
      if (res.filename.toLowerCase().endsWith(".cae")) {
        setProbingCae(true);
        setCaeProbeNote(en ? "Inspecting CAE model list with Abaqus (this may take up to 60 seconds), please wait…" : "正在使用 Abaqus 读取 CAE 模型列表（最多可能需要 60 秒），请稍候…");
        try {
          const probe = await fem.caeModels(key, { name: tid, filename: res.filename });
          if (!probe.ok) {
            setCaeModelChoices([]);
            setSelectedCaeModel("");
            setCaeProbeNote(en ? (probe.error || "Cannot read CAE file; upload an INP file instead.") : (probe.errorZh || "无法读取 CAE 文件，请改传 INP 文件。"));
          } else if (probe.models.length > 1) {
            setCaeModelChoices(probe.models);
            setSelectedCaeModel("");
            setCaeProbeNote(en ? `Found ${probe.models.length} models in ${res.filename}. Choose one before starting.` : `在 ${res.filename} 中检测到 ${probe.models.length} 个模型，请先明确选择其中一个。`);
          } else {
            setCaeModelChoices(probe.models);
            setSelectedCaeModel(probe.models[0] || "");
            setCaeProbeNote("");
          }
        } finally {
          setProbingCae(false);
        }
      }
    } catch (cause) {
      if (rejected(cause)) disconnect();
      setError(cause instanceof ConnectorError ? (en ? cause.message : (cause.errorZh || cause.message)) : (cause instanceof Error ? cause.message : String(cause)));
    } finally {
      setAddingPath(false);
    }
  }

  async function uploadSingleFile(tid: string, file: File, signal: AbortSignal): Promise<{ ok: boolean; duplicateOf?: string[]; sha256?: string }> {
    setUploadStates(prev => ({ ...prev, [file.name]: { status: "uploading", progress: 0 } }));
    try {
      const res = await fem.upload(key, tid, file, {
        signal,
        onProgress: (pct) => {
          setUploadStates(prev => ({ ...prev, [file.name]: { status: "uploading", progress: pct } }));
        },
      });
      setUploadStates(prev => ({
        ...prev,
        [file.name]: { status: "done", progress: 100, duplicateOf: res.duplicateOf, sha256: res.sha256 },
      }));
      return { ok: true, duplicateOf: res.duplicateOf, sha256: res.sha256 };
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === "AbortError") {
        setUploadStates(prev => ({ ...prev, [file.name]: { status: "cancelled", progress: 0, error: en ? "Cancelled" : "已取消" } }));
        return { ok: false };
      }
      const msg = cause instanceof Error ? cause.message : String(cause);
      setUploadStates(prev => ({ ...prev, [file.name]: { status: "error", progress: 0, error: msg } }));
      if (rejected(cause)) disconnect();
      return { ok: false };
    }
  }

  async function retryUploadFile(file: File) {
    if (!key) return;
    const tid = ensureTaskId();
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setError("");
    await uploadSingleFile(tid, file, controller.signal);
    if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
  }

  function cancelUpload() {
    uploadAbortRef.current?.abort();
  }

  async function start() {
    if (!canStart) return;
    const tid = ensureTaskId();
    const projectId = tid.slice(3);
    const record: FemTaskRecord = { projectId, task: tid, name: name.trim(), goal: startScope === "model" ? "model" : "calibrate", started: new Date().toISOString() };
    const controller = new AbortController();
    uploadAbortRef.current = controller;
    setError("");
    try {
      for (const [i, file] of uploads.entries()) {
        if (roleMap[file.name] === "skip") continue;
        if (uploadStates[file.name]?.status === "done") continue;
        if (file.size > femLimit) throw Error(t("请选择有效的文件，最大 80 MB。"));
        setStage(`${t("正在上传资料")} ${i + 1}/${uploads.length} · ${file.name}`);
        const up = await uploadSingleFile(tid, file, controller.signal);
        if (!up.ok) {
          throw Error(controller.signal.aborted
            ? (en ? "Upload cancelled." : "上传已取消。")
            : (en ? `Failed to upload ${file.name}. Retry that file or check the connector.` : `上传 ${file.name} 失败，请点击该文件重试。`));
        }
        if (file.name.toLowerCase().endsWith(".cae") && roleMap[file.name] === "model") {
          setProbingCae(true);
          setStage(en ? `Inspecting models in ${file.name} with Abaqus (up to 60 s)…` : `正在使用 Abaqus 读取 ${file.name} 中的模型列表（最多 60 秒）…`);
          setCaeProbeNote(en ? "Inspecting CAE model list with Abaqus (this may take up to 60 seconds), please wait…" : "正在使用 Abaqus 读取 CAE 模型列表（最多可能需要 60 秒），请稍候…");
          let probe;
          try {
            probe = await fem.caeModels(key, { name: tid, filename: file.name });
          } finally {
            setProbingCae(false);
          }
          if (!probe.ok) {
            setCaeModelChoices([]);
            setSelectedCaeModel("");
            const msg = en ? (probe.error || "Cannot read CAE file without Abaqus; upload an INP file.") : (probe.errorZh || "本机无法读取 CAE 文件，请改传 INP 文件。");
            setCaeProbeNote(msg);
            if (!allEntries.some(e => roleMap[e.name] === "model" && e.name.toLowerCase().endsWith(".inp"))) {
              throw Error(msg);
            }
          } else if (probe.models.length > 1 && !selectedCaeModel) {
            setCaeModelChoices(probe.models);
            const msg = en ? `Multiple models found in ${file.name}. Please choose one before starting.` : `在 ${file.name} 中发现多个模型，请先明确选择一个后再启动。`;
            setCaeProbeNote(msg);
            throw Error(msg);
          }
        }
      }
      setStage(t("正在启动本机 Claude Code…"));
      const label = record.name || (locale === "en" ? "the bridge" : "这座桥");
      const startOpts = buildFemStartOptions({ goal, scope: startScope, sourcesComplete, codeSystem });
      const activeFiles = Object.fromEntries(
        allEntries.map(item => [item.name, roleMap[item.name]] as const),
      );
      await fem.start(key, {
        name: record.task, lang: locale === "en" ? "en" : "zh",
        purpose: startScope === "model" ? "model" : "calibrate",
        text: [
          locale === "en"
            ? (startScope === "calibrate" ? `Calibrate the existing finite-element model of ${label}.` : `Build the finite-element model of ${label}${startScope === "full" ? " (to be calibrated later)" : " (model only)"}.`)
            : (startScope === "calibrate" ? `校准${label}的已有有限元模型。` : `建立${label}的有限元模型（${startScope === "full" ? "之后校准" : "只建模"}）。`),
          description.trim(),
        ].filter(Boolean).join("\n\n"),
        files: activeFiles,
        title: record.name,
        ...(startTarget ? { target: startTarget } : {}),
        ...(selectedCaeModel ? { caeModel: selectedCaeModel } : {}),
        ...startOpts,
      });
      setPendingTaskId("");
      saveFemTask(record);
      saveFemTaskLink({ ...record, pdfName: pdfs[0]?.name });
      if (onFemTaskStarted) {
        onFemTaskStarted(record);
      } else {
        setTask(record);
      }
    } catch (cause) {
      if (rejected(cause)) disconnect();
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (uploadAbortRef.current === controller) uploadAbortRef.current = null;
      setStage("");
    }
  }

  function forget() {
    if (task && key) void fem.stop(key, task.task).catch(() => {});
    saveFemTask(undefined);
    setTask(undefined);
  }

  const panel = <div className="pr-fem-intake">
    <h3>{t("本机 Claude Code 读图（Ziluo fem 插件）")}</h3>
    <p className="pr-file-note">{t("图纸和说明交给这台电脑上的 Claude Code，用 Ziluo fem 插件逐页读图，整理成带出处的模型信息表。文件不经过网站服务器，Claude Code 会使用所连接的模型服务处理资料。请仅提交允许共享的文件。")}</p>
    {outdated && <p role="alert">{t("本机连接器版本过旧，请重新下载安装后再试。")}</p>}
    {externalConnector && !paired && connected
      ? <p className="pr-file-note">{t("请先在页面顶部配对本机助手。")}</p>
      : <FemEnvCard env={env} connected={connected} paired={paired} busy={checking}
          onPair={() => void refresh(true)} onRetry={() => void refresh()}/>}
    {connected && paired && (
      <div className="in-local-path">
        <label htmlFor="pr-local-path">{en ? "Or copy a single local file from this computer (no symlinks or folders)" : "或从执行机本地路径复制单个文件（拒绝符号链接和目录）"}</label>
        <div className="in-local-path-row">
          <input id="pr-local-path" className="pr-name-input" type="text" value={localPathInput}
            onChange={e => setLocalPathInput(e.target.value)}
            placeholder={en ? "/absolute/path/to/model.inp" : "输入单个文件的绝对路径"}/>
          <button type="button" className="pr-secondary" disabled={!localPathInput.trim() || addingPath || probingCae} onClick={() => void importLocalPath()}>
            {probingCae ? (en ? "Inspecting CAE…" : "探测 CAE 中…") : addingPath ? (en ? "Copying…" : "复制中…") : (en ? "Copy file into task" : "复制到任务")}
          </button>
        </div>
        {probingCae && <p className="pr-file-note" role="status">{en ? "Probing Abaqus / CAE model list can take up to 60 seconds. Please keep this page open." : "正在探测 Abaqus / CAE 模型列表，最多可能需要 60 秒，请保持页面打开。"}</p>}
      </div>
    )}
    {allEntries.length > 0 && (
      <div className="in-role-table" role="region" aria-label={en ? "File roles and upload status" : "文件用途与上传状态"}>
        <table>
          <thead>
            <tr>
              <th>{en ? "File" : "文件"}</th>
              <th>{en ? "Role" : "用途角色"}</th>
              <th>{en ? "Status" : "状态"}</th>
            </tr>
          </thead>
          <tbody>
            {allEntries.map(item => {
              const role = roleMap[item.name];
              const up = uploadStates[item.name];
              const uploadFile = uploads.find(f => f.name === item.name);
              const localInfo = localImports.find(li => li.name === item.name);
              const dups = up?.duplicateOf || localInfo?.duplicateOf;
              return (
                <tr key={item.name}>
                  <td>
                    <strong>{item.name}</strong>
                    <div className="pr-file-note">{rolePurposeLabel(role, en)}</div>
                    {dups && dups.length > 0 && (
                      <div className="in-dup-warn" role="status">
                        {en ? `Same content (SHA-256) as: ${dups.join(", ")}` : `内容哈希与已有文件重复：${dups.join("、")}`}
                      </div>
                    )}
                  </td>
                  <td>
                    <select
                      aria-label={en ? `Role for ${item.name}` : `${item.name} 的用途角色`}
                      className="pr-name-input"
                      value={role}
                      disabled={Boolean(stage)}
                      onChange={e => setRoleOverrides(prev => ({ ...prev, [item.name]: e.target.value as FemFileRole }))}
                    >
                      <option value="drawing">{en ? "Drawing" : "图纸"}</option>
                      <option value="description">{en ? "Description" : "结构说明"}</option>
                      <option value="data">{en ? "Data / schedule" : "实测/数据"}</option>
                      <option value="model">{en ? "Model (INP/CAE)" : "已有模型"}</option>
                      <option value="skip">{en ? "Skip" : "跳过"}</option>
                    </select>
                  </td>
                  <td>
                    {item.source === "local" ? (
                      <span>{en ? "Copied" : "已复制"}</span>
                    ) : up?.status === "uploading" ? (
                      <div className="in-upload-progress">
                        <progress max={100} value={up.progress}/> <span>{up.progress}%</span>
                      </div>
                    ) : up?.status === "done" ? (
                      <span>{en ? "Uploaded" : "已上传"}</span>
                    ) : up?.status === "error" || up?.status === "cancelled" ? (
                      <div className="in-upload-retry">
                        <span className="in-warn">{up.error || (en ? "Failed" : "失败")}</span>
                        {uploadFile && <button type="button" className="pr-secondary" onClick={() => void retryUploadFile(uploadFile)}>{en ? "Retry" : "重试"}</button>}
                      </div>
                    ) : (
                      <span>{role === "skip" ? (en ? "Skipped" : "跳过") : (en ? "Ready" : "待上传")}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    )}
    {missingItems.length > 0 && (
      <div className="in-missing-list" role="status">
        <strong>{en ? "Missing items before start:" : "启动前缺项提示："}</strong>
        <ul>{missingItems.map(m => <li key={m}>{m}</li>)}</ul>
      </div>
    )}
    {skipped && <p className="pr-file-note">{t("构件表格式不能交给插件，只在本地核对：")}{skipped}</p>}
    {stage && (
      <div className="in-stage-row">
        <span>{stage}</span>
        {uploadAbortRef.current && (
          <button type="button" className="pr-secondary" onClick={cancelUpload}>{en ? "Cancel upload" : "取消上传"}</button>
        )}
      </div>
    )}
    {task && !onFemTaskStarted
      ? <p role="status">{t("已在本机启动读图任务：")}<code>{task.task}</code></p>
      : <button className="pr-primary" type="button" disabled={!canStart} onClick={() => void start()}>
        {stage || (startScope === "calibrate" ? (en ? "3 · Start calibrating existing model" : "3 · 开始校准已有模型") : t("3 · 开始（本机 Claude Code 读图）"))}</button>}
    {(!task || Boolean(onFemTaskStarted)) && !ready && !checking && <p className="pr-file-note">{t("本机助手、Claude Code、fem 插件和 PyMuPDF 都就绪后才能开始。")}</p>}
    {error && <p className="pr-ai-error" role="alert">{error}</p>}
  </div>;

  const panelShown = enabled || (Boolean(task) && !key);
  const tasksPanel = externalConnector || !connected || outdated ? null : paired && key
    ? <section className="pr-fem-tasks-section" aria-label={t("本机已有的读图任务")}>
        <FemTaskList tasks={tasks} current={task?.task} en={locale === "en"} onOpen={open}
          imported={item => Boolean(femImportOf(item.name.slice(3)))}/>
      </section>
    : !panelShown
      ? <section className="pr-fem-tasks-section" aria-label={t("本机已有的读图任务")}>
          <h3>{t("本机已有的读图任务")}</h3>
          <p className="pr-file-note">{t("配对本机助手后可查看并打开这台电脑上已有的读图任务。")}</p>
          <FemEnvCard env={env} connected={connected} paired={paired} busy={checking}
            onPair={() => void refresh(true)} onRetry={() => void refresh()}/>
          {error && <p className="pr-ai-error" role="alert">{error}</p>}
        </section>
      : null;

  const progress = onFemTaskStarted || !task ? null : key
    ? <FemTaskProgress key={task.task} task={task} secret={key} forget={forget} disconnect={disconnect}
        error={!enabled ? error : ""} setError={setError}/>
    : <section className="pr-fem-run">
        {!enabled && panel}
        <button className="pr-secondary" type="button" onClick={forget} disabled={checking}>
          {locale === "en" ? "Forget this task on this browser" : "仅清除本浏览器的任务记录"}
        </button>
      </section>;
  return { panel, tasksPanel, progress, starting: Boolean(stage) };
}

// A different task gets a fresh polling component. The progress hook retains the
// last snapshot during an outage, but that snapshot must never authorize import.
function rejected(error: unknown) {
  return error instanceof ConnectorError && (error.status === 401 || error.status === 403);
}

function FemTaskProgress({ task, secret, forget, disconnect, error, setError }: {
  disconnect: () => void;
  task: FemTaskRecord; secret: string; forget: () => void; error: string; setError: (message: string) => void;
}) {
  const { locale, t } = useLanguage();
  const navigate = useNavigate();
  const load = useCallback(async (signal: AbortSignal) => {
    try { return await fem.progress(secret, task.task); }
    catch (cause) { if (!signal.aborted && rejected(cause)) disconnect(); throw cause; }
  }, [secret, task.task, disconnect]);
  const { snapshot, offline } = useFemSnapshot(secret ? load : undefined, 3000);
  const sheetStep = snapshot?.steps.find(step => step.id === "sheet");
  const runId = offline || !secret || sheetStep?.status === "fail" ? null : snapshot?.runId;
  const tick = JSON.stringify([runId, sheetStep, snapshot?.atReview, snapshot?.busy, snapshot?.state]);
  const [loaded, setLoaded] = useState<{ tick: string; data: FemSheetData }>();
  const sheet = runId && loaded?.tick === tick && loaded.data.runId === runId ? loaded.data : undefined;
  const hasGeometry = Object.values(sheet?.build?.components ?? {}).some(group => group.geometry?.length);
  // The latest project imported from this task (gone once deleted) and whether the plugin result changed since.
  const fingerprint = useMemo(() => sheet ? femSheetFingerprint(sheet) : "", [sheet]);
  const imported = sheet ? femImportOf(task.projectId) : undefined;
  const unchanged = Boolean(imported && imported.fingerprint === fingerprint);
  const openProject = (id: string) => navigate("/modeling/" + id + "?view=model");

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    setLoaded(undefined);
    if (!runId) return;
    async function refreshSheet() {
      try {
        const data = await fem.sheet(secret, task.task);
        if (live) setLoaded(data.runId === runId && data.sheet ? { tick, data } : undefined);
      } catch (cause) {
        if (live && rejected(cause)) disconnect();
        if (live) setLoaded(undefined);
      } finally {
        // A failed read must recover even if the checklist has not changed.
        if (live) timer = setTimeout(refreshSheet, 3000);
      }
    }
    void refreshSheet();
    return () => { live = false; clearTimeout(timer); };
  }, [tick, runId, secret, task.task, disconnect]);

  function importSheet() {
    if (!sheet) return;
    try {
      const input = "openQuestions" in sheet ? sheet : {
        ...sheet, openQuestions: snapshot?.questions.map(({ id, text }) => ({ id, text: text.slice(0, 900) })),
      };
      const project = femSheetToProject(input, { name: task.name, id: task.projectId, lang: locale === "en" ? "en" : "zh", goal: task.goal });
      openProject(project.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  return <section className="pr-fem-run" aria-label={t("本机读图进度")}>
    <FemProgress snapshot={snapshot} offline={offline || !secret} taskName={task.task} projectName={task.name} connectorKey={secret} title={t("本机读图进度")}
      emptyText={t("任务已创建，等待本机 Claude Code 开始。")}
      onKillHost={async () => { await fem.stop(secret, task.task); }}
      onAnswer={async (id, answers) => { await fem.review(secret, { name: task.task, runId: id, answers }); }}/>
    <div className="pr-fem-actions">
      {sheet
        ? <>
          <p>{t("模型信息表已生成")}{snapshot?.host?.busy || snapshot?.busy ? t("（仍在更新，可稍后再导入最新版本）") : ""}</p>
          <p className="pr-file-note">{hasGeometry
            ? t("插件已生成构件几何，可导入三维工作台。")
            : t("目前只有构件表。现在导入会使用示意位置；要查看插件计算的坐标，请等待几何生成。")}</p>
          {imported && <p className="pr-file-note">{t(unchanged
            ? "已导入到工作台。插件结果未变，打开会回到同一个模型。"
            : "插件结果已更新（上次导入后）。导入新版本会另建一个模型，已确认且数值未变的核对会沿用。")}</p>}
          {imported && unchanged
            ? <button className="pr-primary" type="button" onClick={() => openProject(imported.projectId)}>{t("打开工作台")}</button>
            : <button className="pr-primary" type="button" onClick={importSheet}>{t(imported ? "导入新版本" : hasGeometry ? "导入到工作台" : "导入示意模型")}</button>}
          {imported && !unchanged && <button className="pr-fem-previous" type="button" onClick={() => openProject(imported.projectId)}>{t("打开上一版")}</button>}
        </>
        : <p className="pr-file-note">{t("模型信息表生成后可导入到工作台。")}</p>}
      <button className="pr-secondary" type="button" onClick={forget}>{t("结束这个读图任务")}</button>
    </div>
    {error && <p className="pr-ai-error" role="alert">{error}</p>}
  </section>;
}
