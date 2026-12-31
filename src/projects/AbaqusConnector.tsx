import { browserPair } from "./LocalAssistant";
import { useLanguage } from "../design/Language";
import { beamFields, staticBeamInput } from "./beamDemo";
import { parameterSchema, type Parameters } from "../modeling/engine";
import type { BeamDraft } from "./beamDemo";
import { useEffect, useState } from "react";
import { Plug } from "lucide-react";
import { bridgeSchema, jobSchema, pilotSourcesSchema, readSimulation } from "./abaqusJob";
import type { AbaqusJob, BridgeModel } from "./abaqusJob";
import Calibration, { saveArtifact } from "./Calibration";
import { FemProgressHttp as FemProgress } from "./FemProgress";
import type { Measurements, Simulation } from "./modalCalibration";

const base = "http://127.0.0.1:8789";
const recentJobKey = "smartbridge.abaqus.recent-job";
const validJobId = /^[a-f0-9]{32}$/;
type SourceFile = { name: string; sha256: string };
type SourceKind = "drawing" | "description";
type JobKind = "demo" | "bridge" | "pilot";

function recentJob() {
  try { return sessionStorage.getItem(recentJobKey) ?? ""; }
  catch { return ""; }
}

export default function AbaqusConnector({ beamDraft, reviewItems, onStaticTask }: {
  beamDraft?: BeamDraft;
  reviewItems: string[];
  onStaticTask: (input: NonNullable<ReturnType<typeof staticBeamInput>>) => void;
}) {
  const { locale, t } = useLanguage();
  const copy = (zh: string, en: string) => locale === "en" ? en : zh;
  const [protocol, setProtocol] = useState(false);
  const [femProgress, setFemProgress] = useState(false);
  const [localMeasured, setLocalMeasured] = useState(false);
  const [bridge, setBridge] = useState<BridgeModel>();
  const [kind, setKind] = useState<JobKind>("demo");
  const [pilotSources, setPilotSources] = useState<{ drawing: string; description: string }>();
  const [drawing, setDrawing] = useState<SourceFile>();
  const [description, setDescription] = useState<SourceFile>();
  const [modulusSource, setModulusSource] = useState<"" | SourceKind>("");
  const [artifactBusy, setArtifactBusy] = useState(false);
  const [materials, setMaterials] = useState<Record<string, number | undefined>>({});
  const [approved, setApproved] = useState(false);
  const [mappingConfirmed, setMappingConfirmed] = useState(false);
  const [answers, setAnswers] = useState<string[]>([]);
  const [measured, setMeasured] = useState<Measurements>();
  const [jobId, setJobId] = useState("");
  const [resumeId, setResumeId] = useState(recentJob);
  const [job, setJob] = useState<AbaqusJob>();
  const [connectionLost, setConnectionLost] = useState(false);
  const [latestRun, setLatestRun] = useState<{ id: string; solution: Simulation; decisions: Record<string, unknown> }>();
  const [previous, setPrevious] = useState<{ id: string; solution: Simulation }>();
  const [submittedDecisions, setSubmittedDecisions] = useState<Record<string, unknown>>();
  const stages = {
    queued: copy("收到任务", "Job received"), model: copy("准备有限元输入", "Prepare finite element input"),
    material: copy("定义材料", "Define material"), mesh: copy("生成梁单元", "Generate beam elements"),
    constraints: copy("施加边界约束", "Apply boundary conditions"), solve: copy("运行 Abaqus", "Run Abaqus"),
    extract: copy("提取模态结果", "Extract modal results"), save: copy("保存 CAE", "Save CAE"),
    complete: copy("任务完成", "Job completed"),
  };
  const activeJob = !!jobId && (!job || job.status === "running");
  const [code, setCode] = useState("");
  const [state, setState] = useState<"offline" | "missing" | "ready">("offline");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [frequencies, setFrequencies] = useState<number[]>([]);

  const [demoReady, setDemoReady] = useState(false);
  const [values, setValues] = useState<BeamDraft>({});
  const [material, setMaterial] = useState<Parameters["material"] | "">("");
  const staticInput = staticBeamInput(values, material);
  const [deck, setDeck] = useState("");
  const [ranDemo, setRanDemo] = useState(false);
  const fields = Object.entries(beamFields) as [keyof BeamDraft, (typeof beamFields)[keyof BeamDraft]][];
  useEffect(() => {
    if (beamDraft) {
      setKind("demo");
      setValues(beamDraft);
      setMaterial("");
      requestAnimationFrame(() => document.getElementById("pr-beam-demo")?.scrollIntoView());
    }
    setApproved(false);
  }, [beamDraft]);
  useEffect(() => {
    setAnswers([]);
    setApproved(false);
  }, [reviewItems]);

  useEffect(() => {
    if (!jobId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(base + "/jobs/" + jobId, {
          headers: { Authorization: "Bearer " + code.trim() },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
        if (response.status === 403 || response.status === 404) {
          setJobId("");
          setError("找不到此作业，或连接码已更换。可在结果文件夹导入 modes.json。");
          return;
        }
        if (!response.ok) throw new Error();
        const next = jobSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        setConnectionLost(false);
        setJob(next);
        if (next.status === "running") timer = setTimeout(poll, 1200);
        else if (next.status === "completed" && next.result) {
          if (next.result.frequencies) {
            setDeck(next.result.inputDeck ?? "");
            setFrequencies(next.result.frequencies);
            setRanDemo(true);
            setKind("demo");
          }
          const solution = readSimulation(next);
          if (solution) {
            setKind(next.result?.artifacts ? "pilot" : "bridge");
            setLatestRun((last) => {
              if (last?.id === next.id) return last;
              const archivedDecision = next.result?.decision;
              return { id: next.id, solution, decisions: submittedDecisions
                ?? (archivedDecision && typeof archivedDecision === "object" ? archivedDecision as Record<string, unknown> : {}) };
            });
          }
        }
      } catch {
        if (controller.signal.aborted) return;
        setConnectionLost(true);
        timer = setTimeout(poll, 3000);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [jobId, code, submittedDecisions]);

  async function readSource(source: SourceKind, file: File | undefined) {
    const setFile = source === "drawing" ? setDrawing : setDescription;
    setFile(undefined);
    setModulusSource("");
    setError("");
    if (!file) return;
    const valid = source === "drawing" ? /\.pdf$/i.test(file.name) && file.size <= 10_485_760
      : /\.txt$/i.test(file.name) && file.size <= 65_536;
    if (!valid || !file.size) {
      setError(copy("请选择原始 PDF 图纸或 TXT 说明。", "Choose the original PDF drawing or TXT description."));
      return;
    }
    setBusy(true);
    try {
      const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
      setFile({ name: file.name, sha256: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("") });
    } catch {
      setError(copy("无法读取该文件。", "Could not read the file."));
    } finally {
      setBusy(false);
    }
  }

  async function downloadModel(extension: "inp" | "cae") {
    if (!job || artifactBusy) return;
    setArtifactBusy(true);
    setError("");
    try {
      const response = await fetch(`${base}/jobs/${job.id}/artifacts/${extension}`, {
        headers: { Authorization: "Bearer " + code.trim() }, signal: AbortSignal.timeout(30000),
      });
      if (!response.ok) throw new Error();
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `SmartBridge-initial-${job.id.slice(0, 8)}.${extension}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setError(copy("模型文件下载失败。请检查本机连接后重试。", "Download failed. Check the local connector and try again."));
    } finally {
      setArtifactBusy(false);
    }
  }

  async function submitJob() {
    if (activeJob || busy || blocked) return;
    setBusy(true);
    setError("");
    try {
      const parameters = kind === "pilot" ? {} : kind === "bridge" ? materials : values;
      const decision = { kind, parameters,
        review: kind === "pilot" ? [] : reviewItems.map((question, i) => ({ question, answer: answers[i]?.trim() })),
        inputConfirmed: kind === "pilot" ? Boolean(modulusSource) : approved,
        mappingConfirmed: kind === "pilot" || (kind === "bridge" && mappingConfirmed),
        ...(kind === "pilot" ? { pilot: { sources: { drawing: drawing?.sha256, description: description?.sha256 }, modulusSource } } : {}),
      };
      const response = await fetch(base + "/jobs", {
        method: "POST", headers: { Authorization: "Bearer " + code.trim(), "Content-Type": "application/json" },
        body: JSON.stringify({ kind: kind === "pilot" ? "bridge" : kind, parameters, decision }), signal: AbortSignal.timeout(15000),
      });
      const data = await response.json();
      if (!response.ok || typeof data.id !== "string") throw new Error(data.error || "无法提交 Abaqus 作业。");
      setJob(undefined);
      setFrequencies([]);
      setDeck("");
      if (kind === "bridge") setPrevious(latestRun);
      setSubmittedDecisions(decision);
      setResumeId(data.id);
      try { sessionStorage.setItem(recentJobKey, data.id); } catch { /* The job can still be reopened manually. */ }
      setJobId(data.id);
    } catch (err) {
      setError(err instanceof Error && err.name !== "TypeError" ? err.message : "无法提交 Abaqus 作业。");
    } finally {
      setBusy(false);
    }
  }

  const namesMatch = !measured || !bridge || measured.modes[0].sensors.every(({ name }) => bridge.sensorNames.includes(name));
  const pilotMatches = !!pilotSources && drawing?.sha256 === pilotSources.drawing && description?.sha256 === pilotSources.description;
  const canReview = protocol && kind !== "pilot" && (kind === "demo" ? demoReady : !!bridge);
  const blocked = kind === "pilot" ? !pilotMatches || !modulusSource : !approved || reviewItems.some((_, index) => !answers[index]?.trim())
    || (kind === "bridge" ? !bridge || !mappingConfirmed || !namesMatch || Object.values(materials).some((value) => !value || value <= 0)
      : !demoReady || fields.some(([field]) => values[field] === undefined));
  const locked = busy || activeJob;
  const recordedDecision = job?.result?.decision ?? submittedDecisions;
  const beamRecord = recordedDecision?.kind === "demo" ? recordedDecision : undefined;
  const recordedAnswers = Array.isArray(beamRecord?.review) ? beamRecord.review : [];


  async function request(action: "status" | "test" | "demo", credential = code.trim()) {
    const test = action !== "status";
    setDeck("");
    setRanDemo(action === "demo");
    setBusy(true);
    setError("");
    if (!test) { setState("offline"); setFemProgress(false); }
    setFrequencies([]);
    try {
      const response = await fetch(base + "/" + action, {
        method: test ? "POST" : "GET",
        headers: { Authorization: "Bearer " + credential,
          ...(action === "demo" ? { "Content-Type": "application/json" } : {}) },
        body: action === "demo" ? JSON.stringify(values) : undefined,
        signal: AbortSignal.timeout(test ? 255000 : 30000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "连接器请求失败。");
      if (test) {
        setFrequencies(data.frequencies);
        if (action === "demo") setDeck(data.inputDeck ?? "");
      } else {
        setState(data.abaqusAvailable ? "ready" : "missing");
        setDemoReady(Boolean(data.demoAvailable));
        setProtocol(data.jobProtocol === 1);
        setFemProgress(data.femProgress === true);
        const pilot = pilotSourcesSchema.safeParse(data.pilotSources);
        setPilotSources(pilot.success ? pilot.data : undefined);
        setLocalMeasured(data.measurementsAvailable === true);
        const configuredBridge = bridgeSchema.safeParse(data.bridge);
        if (configuredBridge.success) {
          setBridge(configuredBridge.data);
          if (pilot.success) setKind("pilot");
          else if (!data.demoAvailable) setKind("bridge");
          setMaterials(configuredBridge.data.materials);
        } else setBridge(undefined);
        setMappingConfirmed(false);
        setApproved(false);
      }
    } catch (err) {
      setError(err instanceof Error && err.name === "TypeError"
        ? "无法访问本机连接器。请确认连接器和网页在同一台电脑上，并允许浏览器访问本机网络。"
        : err instanceof Error ? err.message : "请求失败。");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    async function connect() {
      const credential = browserPair();
      if (!credential || stopped) return;
      try {
        const res = await fetch(base + "/status", {headers:{Authorization:"Bearer " + credential}, signal:AbortSignal.timeout(3000)});
        if (stopped || res.status === 403) return;
        if (!res.ok) throw Error();
        setCode(credential);
        await request("status", credential);
      } catch { if (!stopped) timer = setTimeout(connect, 5000); }
    }
    void connect();
    window.addEventListener("engineer-paired", connect);
    return () => { stopped = true; clearTimeout(timer); window.removeEventListener("engineer-paired", connect); };
  }, []);

  return <section className="pr-start-card pr-solver" aria-labelledby="pr-connector-title">
    <div className="pr-card-heading"><Plug size={22}/><h2 id="pr-connector-title">{copy("有限元分析", "Finite element analysis")}</h2></div>
    <div className="pr-card-body">
      <p role="status">{t(busy ? "正在等候连接器响应…" : { offline: "未连接", missing: "连接器已连接，未检测到 Abaqus", ready: "已连接，检测到 Abaqus" }[state])}</p>
      {error && <p role="alert" style={{whiteSpace: "pre-wrap"}}>{t(error)}</p>}
      {frequencies.length > 0 && !(ranDemo && job?.result?.frequencies) && <p role="status">{ranDemo ? copy("简支梁求解已完成。", "Beam analysis completed.") : t("Abaqus 小算例已完成。")}{" "}{t("模态频率（Hz）")}{locale === "en" ? ": " : " "}{frequencies.map(value => value.toFixed(4)).join(locale === "en" ? ", " : "、")}</p>}
    </div>
    <div className="pr-card-actions">

      <button className="pr-secondary" disabled={locked || state !== "ready"} onClick={() => void request("test")}>{t("运行模态小算例")}</button>
    </div>
    {femProgress && kind !== "demo" && <details className="pr-resume">
      <summary>{copy("查看外部工作流", "View external workflow")}</summary>
      <FemProgress base={base} code={code.trim()}/>
    </details>}
    <div className="pr-card-body pr-model-settings">
      <label className="pr-name-label">{copy("作业类型", "Job type")}
        <select className="pr-name-input" value={kind} disabled={locked} onChange={(event) => {
          setKind(event.target.value as JobKind);
          setApproved(false);
        }}>
          <option value="demo">{copy("简支梁模态分析", "Beam Modal Analysis")}</option>
          <option value="bridge">{copy("本机整桥模型与实测校准", "Local Bridge Model and Modal Calibration")}</option>
          <option value="pilot">{copy("Smart Bridge 整桥建模试点", "Smart Bridge Drawing-to-Model Pilot")}</option>
        </select>
      </label>
    </div>
    {kind === "pilot" && <div className="pr-card-body pr-model-settings">
      <h3>{copy("选取原始图纸和说明", "Select the original drawing and description")}</h3>
      <p>{copy("此试点用已审阅的 Smart Bridge 整桥模型模板。网页核对文件版本并把你确认的索参数写进本轮模型。", "This pilot uses the reviewed Smart Bridge finite-element template. The page checks the source files and applies your cable material decision to this run.")}</p>
      {state === "ready" && !pilotSources && <p role="status">{copy("当前本机连接器尚未启用此试点。", "The current local connector is missing the pilot configuration.")}</p>}
      <label className="pr-name-label">{copy("桥梁图纸 PDF", "Bridge drawing PDF")}
        <input type="file" accept=".pdf,application/pdf" disabled={locked} onChange={event => void readSource("drawing", event.target.files?.[0])}/>
      </label>
      <label className="pr-name-label">{copy("结构说明 TXT", "Bridge description TXT")}
        <input type="file" accept=".txt,text/plain" disabled={locked} onChange={event => void readSource("description", event.target.files?.[0])}/>
      </label>
      {pilotSources && drawing && description && <p role="status">{pilotMatches
        ? copy("已核对图纸和说明版本。", "Drawing and description matched the reviewed case.")
        : copy("所选文件与本机的试点资料版本不一致。", "The selected files differ from the reviewed case on this computer.")}</p>}
      {pilotMatches && <label className="pr-name-label">{copy("工程确认：主缆和吊杆的杨氏模量以哪份资料为准？", "Engineer review: which source sets Young’s modulus for the main cables and hangers?")}
        <select className="pr-name-input" value={modulusSource} disabled={locked}
          onChange={event => setModulusSource(event.target.value as "" | SourceKind)}>
          <option value="">{copy("请选择依据", "Choose a source")}</option>
          <option value="drawing">{copy("图纸 · 18,800 ksi", "Drawing · 18,800 ksi")}</option>
          <option value="description">{copy("说明 · 29,000 ksi", "Description · 29,000 ksi")}</option>
        </select>
      </label>}
      <button className="pr-primary" disabled={locked || blocked || state !== "ready"} onClick={() => void submitJob()}>
        {copy("生成初版模型并运行 Abaqus", "Generate Initial Model and Run Abaqus")}
      </button>
    </div>}
    {kind === "demo" && <div className="pr-card-body" id="pr-beam-demo">
      <div className="pr-parameter-heading">
      <h3>{copy("矩形简支梁", "Simply Supported Rectangular Beam")}</h3>
      <button type="button" className="pr-secondary" disabled={locked}
        onClick={() => { setMaterial(""); setValues(Object.fromEntries(fields.map(([field, [, example]]) => [field, example]))); setApproved(false); }}>
        {t("填入示例参数")}</button>
      </div>
      <p>{copy("核对六项参数。模型沿跨度划分为 24 个梁单元，一端铰支、一端滚支，求解前六阶固有频率。", "Review six parameters. The model uses 24 beam elements with pin and roller supports to solve for the first six natural frequencies.")}</p>
      {state === "ready" && !demoReady && <p>{copy("请下载并启动本页的新版连接器，然后重新连接。", "Download and start the updated connector on this page, then reconnect.")}</p>}
      <div className="pr-fields">
      {fields.map(([field, [label]]) => <label key={field} className="pr-name-label">{t(label)}
        <input type="number" step="any" className="pr-name-input" value={values[field] ?? ""} disabled={locked}
          onChange={(event) => {
            const value = event.target.valueAsNumber;
            setValues(previous => ({ ...previous, [field]: Number.isFinite(value) ? value : undefined }));
            setApproved(false);
          }} />
      </label>)}
      </div>
      <div className="pr-static-task">
        <h3>{copy("浏览器静力分析", "Browser static analysis")}</h3>
        <p>{copy("将六项参数复制到独立任务，核对材料后设置静力荷载与支承。此路径不计算模态频率。", "Copy these six values to a new task. Check the material, then set supports and a static load. This path does not calculate modal frequencies.")}</p>
        <label className="pr-name-label">{t("材料类型")}
          <select className="pr-name-input" value={material} disabled={locked}
            onChange={event => setMaterial(parameterSchema.shape.material.safeParse(event.target.value).data ?? "")}>
            <option value="">{copy("请选择材料", "Choose a material")}</option>
            <option value="C40 concrete">{t("C40 混凝土")}</option>
            <option value="C50 concrete">{t("C50 混凝土")}</option>
            <option value="Structural steel">{t("结构钢")}</option>
          </select>
        </label>
        {material && !staticInput && <p role="alert">{copy(
          "请核对跨度 0.05–500 m、宽 0.05–50 m、高 0.05–60 m、弹性模量 10⁸–3×10¹¹ Pa、密度 500–25000 kg/m³ 和泊松比 0–0.49。",
          "Check span 0.05–500 m, width 0.05–50 m, depth 0.05–60 m, E 10⁸–3×10¹¹ Pa, density 500–25000 kg/m³ and Poisson ratio 0–0.49."
        )}</p>}
        <button type="button" className="pr-secondary" disabled={locked || !staticInput}
          onClick={() => staticInput && onStaticTask(staticInput)}>{copy("新建静力分析任务", "Create static analysis task")}</button>
      </div>
      {!protocol && <button type="button" className="pr-primary"
        disabled={locked || state !== "ready" || !demoReady || reviewItems.length > 0 || fields.some(([field]) => values[field] === undefined)}
        onClick={() => void request("demo")}>{t("生成模型并运行 Abaqus")}</button>}
      {state === "ready" && !protocol && <p className="pr-file-note">{copy("更新并重启连接器即可启用真实进度、人工确认和整桥校准。", "Update and restart the connector to enable live job stages, review, and bridge calibration.")}</p>}
      {deck && !job?.result?.inputDeck && <button type="button" className="pr-secondary" onClick={() => {
        const url = URL.createObjectURL(new Blob([deck], { type: "text/plain" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "smartbridge-demo.inp";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}>{t("下载 Abaqus 输入文件")}</button>}
    </div>}
    {kind === "bridge" && <div className="pr-card-body pr-model-settings">
      <h3>{copy("整桥模型", "Bridge Model")}</h3>
      {!bridge ? <p>{copy("当前电脑尚未载入整桥模型和测点映射。", "No bridge model and sensor map are loaded on this computer.")}</p>
        : <><p>{bridge.name} · {bridge.sensorNames.length} {copy("个计算测点", "mapped solver channels")}</p>
          <p className="pr-file-note">{copy("以下为本地整桥输入文件中的杨氏模量。使用输入文件原有单位。修改后提交新作业，原模型文件会保留。", "These Young’s moduli use the original deck units. Each change runs as a new job while preserving the original deck.")}</p>
          {Object.entries(bridge.materials).map(([name, original]) => <label key={name} className="pr-name-label">{name} · {copy("基准", "Baseline")} {original}
            <input className="pr-name-input" type="number" step="any" min={0} value={materials[name] ?? ""} disabled={locked}
              onChange={(event) => {
                const value = event.target.valueAsNumber;
                setMaterials((current) => ({ ...current, [name]: Number.isFinite(value) ? value : undefined }));
                setApproved(false);
              }}/>
          </label>)}
          <label className="pr-review-check"><input type="checkbox" disabled={locked} checked={mappingConfirmed}
            onChange={(event) => { setMappingConfirmed(event.target.checked); setApproved(false); }}/>
            {copy("我已核对实测测点与 Abaqus 节点及自由度的对应关系。", "I verified the mapping between measured channels and Abaqus node DOFs.")}
          </label>
          {!namesMatch && <p role="alert">{copy("实测文件中有测点未出现在当前模型映射中。", "The measurement file contains channels missing from this model’s sensor map.")}</p>}
        </>}
    </div>}
    <Calibration hidden={kind === "demo"} loadFromConnector={state === "ready" && localMeasured ? async () => {
      const response = await fetch(base + "/measurements", {
        headers: { Authorization: "Bearer " + code.trim() }, signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error("Could not load connector measurements.");
      const data = await response.json();
      if (typeof data.name !== "string" || typeof data.content !== "string") throw new Error("Invalid connector measurements.");
      return { name: data.name, content: data.content };
    } : undefined} solution={latestRun?.solution} jobId={latestRun?.id} mappingNote={bridge?.mappingNote ?? ""}
        onData={(data) => { setMeasured(data); setMappingConfirmed(false); setApproved(false); }}
        previous={previous?.id !== latestRun?.id ? previous : undefined} decisions={latestRun?.decisions}/>
    {canReview && <div className="pr-card-body pr-solver-review">
      <h3>{copy("人工确认", "Engineer Review")}</h3>
      <p>{copy("作业会等你核对输入并回答下列问题后再提交。涉及模型的决定请同步到本轮提交的参数或本机输入文件。", "The job waits for your review and answers. Apply any model decisions to the submitted parameters or the local input deck.")}</p>
      {reviewItems.map((question, index) => <label key={question + index} className="pr-name-label">{question}
        <textarea className="pr-name-input" rows={2} disabled={locked} value={answers[index] ?? ""} maxLength={1000}
          onChange={(event) => {
            const value = event.target.value;
            setAnswers((current) => Object.assign([...current], { [index]: value }));
            setApproved(false);
          }}/>
      </label>)}
      <label className="pr-review-check"><input type="checkbox" checked={approved} disabled={locked}
        onChange={(event) => setApproved(event.target.checked)}/>
        {copy("我已核对本轮材料、几何和边界条件的依据。", "I reviewed the basis for the materials, geometry, and boundary conditions.")}
      </label>
      <button type="button" className="pr-primary" disabled={locked || blocked || state !== "ready"} onClick={() => void submitJob()}>
        {kind === "demo" ? t("生成模型并运行 Abaqus") : copy("提交整桥模态分析", "Run Bridge Modal Analysis")}
      </button>
    </div>}
    {protocol && state === "ready" && !locked && <details className="pr-resume">
      <summary>{copy("恢复已有作业", "Resume an Existing Job")}</summary>
      <form onSubmit={(event) => {
        event.preventDefault();
        const id = resumeId.trim();
        if (!validJobId.test(id)) return;
        setError("");
        setJob(undefined);
        setConnectionLost(false);
        setFrequencies([]);
        setDeck("");
        setSubmittedDecisions(undefined);
        setKind("bridge");
        setJobId(id);
      }}>
        <label className="pr-name-label">{copy("作业编号（结果文件夹名）", "Job ID (result folder name)")}
          <input className="pr-name-input" value={resumeId} onChange={(event) => setResumeId(event.target.value)} maxLength={32}/>
        </label>
        <button className="pr-secondary" disabled={!validJobId.test(resumeId.trim())}>{copy("读取作业进度", "Restore Job Progress")}</button>
      </form>
    </details>}
    {jobId && <div className="pr-card-body pr-solver-progress" aria-live="polite">
      <h3>{copy("真实作业进度", "Live Job Progress")}</h3>
      <p className="pr-file-note">{copy("作业编号", "Job ID")}: <code>{jobId}</code></p>
      {beamRecord && <details>
        <summary>{copy("本次提交的参数与人工确认", "Submitted parameters and review")}</summary>
        {fields.map(([field, [label]]) => <p key={field}>{t(label)} · {String((beamRecord.parameters as BeamDraft | undefined)?.[field] ?? "—")}</p>)}
        {recordedAnswers.map((item, i) => typeof item?.question === "string" && typeof item?.answer === "string" && <p key={i}>{item.question} · {item.answer}</p>)}
      </details>}
      {connectionLost && <p role="status">{copy("暂时无法读取进度，正在重连。", "Progress is temporarily unavailable. Reconnecting.")}</p>}
      <ol>{(job?.events ?? ["queued" as const]).map((key) => <li key={key} aria-current={key === job?.stage ? "step" : undefined}>{stages[key]}</li>)}</ol>
      {job?.error && <p role="alert" style={{ whiteSpace: "pre-wrap" }}>{t(job.error)}</p>}
      {job?.result?.frequencies && <div>
        <strong>{copy("各阶固有频率（Hz）", "Natural frequencies by mode (Hz)")}</strong>
        <ol>{job.result.frequencies.map((value, index) => <li key={index}>{value.toFixed(4)} Hz</li>)}</ol>
        {job.result.inputDeck && <button className="pr-secondary" onClick={() => saveArtifact(
          "beam-" + job.id + ".inp", job.result!.inputDeck!, "text/plain")}>{t("下载 Abaqus 输入文件")}</button>}
      </div>}
      {job?.result?.folder && <p>{copy("本机结果文件夹", "Local Result Folder")}: <code>{job.result.folder}</code></p>}
      {job?.result?.caeWarning && <p role="status">{copy("模态结果已提取。CAE 另存失败，请查看文件夹中的 save.log。", "Modal results were extracted. CAE export failed. See save.log in the result folder.")}</p>}
      {job?.result?.artifacts && <>
        {latestRun?.id === job.id && <p>{copy("已提取的正频率模态", "Extracted positive-frequency modes")} · {latestRun.solution.modes.length}</p>}
        {job.result.decision?.pilot && <p>{copy("本轮主缆及吊杆杨氏模量", "Main cable and hanger Young’s modulus for this run")} · {new Intl.NumberFormat(locale).format(job.result.decision.pilot.youngModulusPsi / 1000)} ksi · {job.result.decision.pilot.modulusSource === "drawing" ? copy("图纸", "Drawing") : copy("说明", "Description")}</p>}
        {job.result.artifacts.map(extension => <button key={extension} className="pr-secondary" disabled={artifactBusy}
          onClick={() => void downloadModel(extension)}>{copy("下载初版", "Download initial")} .{extension}</button>)}
      </>}
      {kind === "bridge" && latestRun && latestRun.id === job?.id && <button className="pr-secondary" onClick={() => saveArtifact(
        "smartbridge-calculated-modes.json", JSON.stringify(latestRun.solution, null, 2), "application/json",
      )}>{copy("下载计算振型 JSON", "Download Calculated Mode Shapes")}</button>}
    </div>}
  </section>;
}
