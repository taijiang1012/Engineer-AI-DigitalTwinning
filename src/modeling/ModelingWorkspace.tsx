import { siteName, useLanguage } from "../design/Language";
import { readCase, sameCase } from "./beamResultSchema";
import FEAWorkspace from "./FEAWorkspace";
import TextBuild from "./TextBuild";
import PublishDialog from "../projects/PublishDialog";
import { assessModel, isDecisionCurrent, readTaskState } from "../task/workflow";
import { partStatus } from "./partStatus";
import { findProject } from "../projects/store";
import { chinese } from "../design/chinese";
import { HeaderControls } from "../design/Theme";
import React, {
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  Folder,
  FolderOpen,
  History,
  Layers,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  TriangleAlert,
  Undo2,
  X,
} from "lucide-react";
import { api } from "../api/client";
import type { Bridge } from "../api/schema";
import { Dialog, StateCard } from "../phase1/shared";
import {
  changes,
  fields,
  interpretPrompt,
  latestUndoTarget,
  parameterSchema,
  progress,
  restoreSession,
  sessionKey,
  steps,
  transition,
  type ModelComponent,
  type Parameters,
} from "./engine";
import AbaqusRun from "./AbaqusRun";
import ChangeHistory from "./ChangeHistory";
import { getInputIssues, type InputIssue } from "./inputChecks";
import AnalysisPanel, {
  AnalysisDetail,
  SupplementDialog,
} from "./AnalysisPanel";
import {
  reportSchema,
  reportFreshness,
  resolveFinding,
  buildAnalysisContext,
  createDemoReport,
  type AnalysisReport,
  type AnalysisFinding,
  type AnalysisContext,
} from "./analysis";
import {
  assistantModels,
  assistantProviders,
  suggestParameters,
  type AssistantModel,
} from "./assistant";
import "./style.css";
import "./workspace.css";
import "./studio-clean.css";
const Scene = lazy(() => import("./ModelScene"));
const statusLabels = {
  idle: "准备就绪",
  running: "正在分析参数",
  paused: "已暂停",
  needs_review: "等待人工确认",
  completed: "模型已就绪",
};
function draftOf(p: Parameters) {
  return Object.fromEntries(
    Object.entries(p).map(([k, v]) => [k, String(v)]),
  ) as Record<keyof Parameters, string>;
}
export default function ModelingWorkspace() {
  const { localize, t } = useLanguage();
  const { id = "SB-0001" } = useParams();
  const [searchParams] = useSearchParams();
  const demo = searchParams.get("analysisDemo") === "1";
  const query = useQuery({
    queryKey: ["bridge", id],
    queryFn: ({ signal }) => api.bridge(id, signal),
    networkMode: "always",
  });
  return query.isPending ? (
    <div className="m-full-state">
      <StateCard title={t("正在加载建模工作台…")} />
    </div>
  ) : query.isError ? (
    <div className="m-full-state">
      <StateCard
        kind="error"
        title={t("桥梁数据未能加载")}
        description={localize(query.error.message)}
        onRetry={() => void query.refetch()}
        action={
          <Link to="/projects" className="p-btn">
            {t("返回分析项目")}</Link>
        }
      />
    </div>
  ) : (
    <Studio
      key={id + (demo ? ".analysis-demo" : "")}
      bridge={query.data}
      demo={demo}
    />
  );
}
function Studio({ bridge, demo }: { bridge: Bridge; demo: boolean }) {
  const { locale, localize, formatMessage, t } = useLanguage();
  const project = demo ? undefined : findProject(bridge.id);
  const freshModel = () => restoreSession(null, bridge, project?.inputs);
  const storageKey = sessionKey(bridge.id) + (demo ? ".analysis-demo" : "");
  const reportKey =
    "smartbridge.analysis.v1." + bridge.id + (demo ? ".demo" : "");
  const navigate = useNavigate();
  const [session, dispatch] = useReducer(transition, bridge, (b) => {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) return restoreSession(raw, b, project?.inputs);
      const fresh = freshModel();
      return demo
        ? { ...fresh, stage: 6, tick: 5, status: "completed" as const }
        : fresh;
    } catch {
      const fresh = freshModel();
      return demo
        ? { ...fresh, stage: 6, tick: 5, status: "completed" as const }
        : fresh;
    }
  });
  const [report, setReport] = useState<AnalysisReport | null>(() => {
    try {
      const raw = localStorage.getItem(reportKey);
      if (raw) {
        const saved = reportSchema.parse(JSON.parse(raw));
        if (saved.bridgeId === bridge.id) return saved;
      }
    } catch {}
    return demo ? createDemoReport(session) : null;
  });
  const archiveKey = reportKey + ".history";
  const [archives, setArchives] = useState<AnalysisReport[]>(() => {
    try {
      return reportSchema
        .array()
        .parse(JSON.parse(localStorage.getItem(archiveKey) || "[]"));
    } catch {
      return [];
    }
  });
  const [showPublish, setShowPublish] = useState(false);
  const commitReport = (next: AnalysisReport) => {
    if (report && JSON.stringify(report) !== JSON.stringify(next)) {
      const history = [report, ...archives].slice(0, 10);
      try {
        localStorage.setItem(archiveKey, JSON.stringify(history));
        setArchives(history);
      } catch {
        setReportError("历史报告未能保存，请导出当前数据备份。");
        return;
      }
    }
    setReport(next);
    setActiveFindingId(null);
    setAnalysisContext(null);
    setSupplementId(null);
    setTab("analysis");
  };
  const [reportError, setReportError] = useState("");
  const [activeFindingId, setActiveFindingId] = useState<string | null>(null);
  const [supplementId, setSupplementId] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ componentId: string; token: number }>();
  const [focusField, setFocusField] = useState<{
    componentId: string;
    field: keyof Parameters;
    token: number;
  }>();
  const [fieldError, setFieldError] = useState<{
    field: keyof Parameters;
    message: string;
  } | null>(null);
  const [analysisContext, setAnalysisContext] =
    useState<AnalysisContext | null>(null);
  const reportImportSequence = useRef(0);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const activeFinding = report?.analysis?.findings.find(
    (finding) => finding.id === activeFindingId,
  );
  const [currentCase, setCurrentCase] = useState(() => readCase(bridge.id));
  const solvedCase = report?.analysis?.beam?.case;
  const caseChanged = !!(currentCase && solvedCase && !sameCase(currentCase, solvedCase));
  const reportCurrent = !caseChanged && report?.status === "completed"
    && reportFreshness(report, session).state === "current";
  const activeComponent = activeFinding
    ? resolveFinding(activeFinding, session).component
    : null;
  const unresolvedActive =
    !!activeFinding && (!activeComponent || !reportCurrent);
  const selected = session.components.find((c) => c.id === session.selected)!;
  const [draft, setDraft] = useState(() => draftOf(selected.parameters));
  const [proposal, setProposal] = useState<{
    id: string;
    parameters: Parameters;
    source: string;
  } | null>(null);
  const [message, setMessage] = useState(""),
    [storageError, setStorageError] = useState(""),
    [prompt, setPrompt] = useState("");
  const [assistantModel, setAssistantModel] = useState<AssistantModel>("local");
  const [apiKeys, setApiKeys] = useState<
    Partial<Record<Exclude<AssistantModel, "local">, string>>
  >({});
  const [request, setRequest] = useState<{
    text: string;
    model: AssistantModel;
    key: string;
    id: string;
    parameters: Parameters;
    analysis?: AnalysisContext;
  } | null>(null);
  const [assistant, setAssistant] =
    useState("输入参数和目标值，生成修改预览。");
  const [showAbaqus, setShowAbaqus] = useState(false);
  const [showHistory, setShowHistory] = useState(false),
    [showReset, setShowReset] = useState(false),
    [showCloud, setShowCloud] = useState(false),
    [showIds, setShowIds] = useState(false),
    [componentSearch, setComponentSearch] = useState("");
  const [tab, setTab] = useState<
    "tree" | "scene" | "parameters" | "ai" | "analysis"
  >(demo ? "analysis" : "scene");
  const [chat, setChat] = useState<
    { role: "user" | "assistant"; text: string }[]
  >([]);
  const [confirmed, setConfirmed] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [materialOpen, setMaterialOpen] = useState(false);
  useEffect(() => {
    if (
      fieldError &&
      !["length", "width", "height", "material"].includes(fieldError.field)
    )
      setAdvanced(true);
  }, [fieldError]);
  const fieldset = useRef<HTMLFieldSetElement>(null);
  const generated = selected.stage <= session.stage;
  const editable = session.status !== "running";
  const dirty = Object.keys(draft).some(
    (k) =>
      draft[k as keyof Parameters] !==
      String(selected.parameters[k as keyof Parameters]),
  );
  const blocked = dirty || !!proposal || !!request;
  const reviewed = isDecisionCurrent(readTaskState(bridge.id), session, "model");
  const taskPath = "/modeling/" + bridge.id;
  const inputIssues = useMemo(() => getInputIssues(session), [session]);
  // Same status colours as the task workspace: red = a check found a problem, amber = an open question.
  // findProject returns a fresh object each render, so the memo keys on the session and re-reads it.
  const hasIntake = !!project?.intake;
  const partTones = useMemo(() => {
    const stored = hasIntake ? findProject(bridge.id) : undefined;
    if (!stored?.intake) return undefined;
    const answers = readTaskState(bridge.id).reviewAnswers;
    const openQuestions = (stored.reviewItems ?? []).filter((_, i) => !answers?.[i]?.trim());
    return partStatus({ session, intake: stored.intake, openQuestions, checks: assessModel(session) }).tones;
  }, [hasIntake, bridge.id, session]);
  const undoTarget = latestUndoTarget(session);
  const percent = progress(session);
  const groups = useMemo(
    () => [...new Set(session.components.map((c) => c.group))],
    [session.components],
  );
  const [open, setOpen] = useState<Record<string, boolean>>({
    桥面系统: true,
    下部结构: true,
    支座与连接: true,
    主承重结构: true,
  });
  useEffect(() => {
    setDraft(draftOf(selected.parameters));
    setProposal(null);
    setMessage("");
    setFieldError(null);
  }, [session.selected, session.revision]);
  useEffect(() => {
    if (
      !focusField ||
      selected.id !== focusField.componentId ||
      tab !== "parameters"
    )
      return;
    const frame = window.requestAnimationFrame(() => {
      const input = fieldset.current?.querySelector<HTMLElement>(
        `[data-parameter="${focusField.field}"]`,
      );
      input?.focus();
      input?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusField, selected.id, tab]);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(session));
      setStorageError("");
    } catch {
      setStorageError(
        "浏览器存储不可用。当前工作仅保留到页面关闭；请导出参数备份。",
      );
    }
  }, [session, storageKey]);
  useEffect(() => {
    try {
      if (report) localStorage.setItem(reportKey, JSON.stringify(report));
      else localStorage.removeItem(reportKey);
    } catch {
      setReportError("分析结果未能保存到浏览器；关闭页面后需要重新导入报告。");
    }
  }, [report, reportKey]);
  useEffect(() => {
    if (session.status !== "running") return;
    const timer = setInterval(() => dispatch({ type: "tick" }), 250);
    return () => clearInterval(timer);
  }, [session.status]);
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    const run = async () => {
      const source = assistantModels[request.model];
      try {
        const result =
          request.model === "local"
            ? interpretPrompt(request.text, request.parameters)
            : await suggestParameters(
                request.model,
                request.key,
                request.text,
                request.id,
                request.parameters,
                controller.signal,
                request.analysis,
              );
        if (controller.signal.aborted) return;
        setAssistant(result.message);
        setChat((v) => [
          ...v.slice(-9),
          { role: "assistant", text: result.message },
        ]);
        if (
          result.parameters &&
          changes(request.parameters, result.parameters).length
        ) {
          setProposal({
            id: request.id,
            parameters: result.parameters,
            source,
          });
          setDraft(draftOf(result.parameters));
          if (
            changes(request.parameters, result.parameters).some(
              (key) => !["length", "width", "height", "material"].includes(key),
            )
          )
            setAdvanced(true);
          setTab("parameters");
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        const message =
          error instanceof Error && error.name === "TimeoutError"
            ? "模型响应超时，请重试。"
            : error instanceof TypeError
              ? "无法连接模型提供商，请检查网络后重试。"
              : error instanceof Error
                ? error.message
                : "模型请求失败，请重试。";
        setChat((v) => [...v.slice(-9), { role: "assistant", text: message }]);
      } finally {
        if (!controller.signal.aborted) setRequest(null);
      }
    };
    const timer = window.setTimeout(
      () => void run(),
      request.model === "local" ? 300 : 0,
    );
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [request]);
  useEffect(() => {
    const prevent = (e: BeforeUnloadEvent) => {
      if (blocked) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [blocked]);
  useEffect(() => {
    if (session.status === "needs_review") {
      setTab("parameters");
      setConfirmed(false);
    }
  }, [session.status]);
  const choose = (id: string) => {
    if (blocked) {
      setMessage("请先应用或放弃当前修改，再切换构件。");
      return false;
    }
    const component = session.components.find((item) => item.id === id);
    if (!component) return false;
    if (session.status === "running") dispatch({ type: "pause" });
    if (activeFindingId || analysisContext) setPrompt("");
    setActiveFindingId(null);
    setAnalysisContext(null);
    dispatch({ type: "select", id });
    setFocus((previous) => ({
      componentId: id,
      token: (previous?.token ?? 0) + 1,
    }));
    setComponentSearch("");
    setOpen((previous) => ({ ...previous, [component.group]: true }));
    setTab("parameters");
    return true;
  };
  const openInput = (componentId: string, field: keyof Parameters) => {
    if (!choose(componentId)) return;
    setAdvanced(true);
    setMaterialOpen(true);
    setFocusField((previous) => ({
      componentId,
      field,
      token: (previous?.token ?? 0) + 1,
    }));
  };
  const resolveInputIssue = (issue: InputIssue) =>
    openInput(issue.componentId, issue.field);
  const undo = () => {
    if (!undoTarget || blocked || !editable) return;
    setActiveFindingId(null);
    setAnalysisContext(null);
    dispatch({ type: "undo" });
    dispatch({ type: "select", id: undoTarget.componentId });
    setFocus((previous) => ({
      componentId: undoTarget.componentId,
      token: (previous?.token ?? 0) + 1,
    }));
    setTab("parameters");
  };
  const discard = () => {
    setDraft(draftOf(selected.parameters));
    setProposal(null);
    setMessage("");
    setRequest(null);
    setFieldError(null);
  };
  const preview = () => {
    if (!editable) return;
    const reject = (field: keyof Parameters, explanation: string) => {
      const message = selected.name + "（" + selected.id + "）：" + explanation;
      setFieldError({ field, message });
      setMessage(message);
      setFocusField((previous) => ({
        componentId: selected.id,
        field,
        token: (previous?.token ?? 0) + 1,
      }));
    };
    if (!draft.material.trim()) {
      reject("material", "还没有选择材料，请选择材料并核对下面的材料参数。");
      return;
    }
    const empty = fields.find((f) => !draft[f.key].trim());
    if (empty) {
      reject(
        empty.key,
        "尚未填写" + empty.label + "，请填写，单位为 " + empty.unit + "。",
      );
      return;
    }
    const parsed = parameterSchema.safeParse({
      ...Object.fromEntries(fields.map((f) => [f.key, Number(draft[f.key])])),
      material: draft.material,
    });
    if (!parsed.success) {
      const key = parsed.error.issues[0].path[0] as keyof Parameters;
      const definition = fields.find((f) => f.key === key);
      reject(
        key,
        definition
          ? definition.label +
              "需要在 " +
              definition.min +
              "–" +
              definition.max +
              " " +
              definition.unit +
              " 之间，请检查数值与单位。"
          : "请选择列表中的材料。",
      );
      return;
    }
    setFieldError(null);
    if (!changes(selected.parameters, parsed.data).length) {
      setMessage("参数未变化。");
      return;
    }
    setProposal({
      id: selected.id,
      parameters: parsed.data,
      source: "人工参数编辑",
    });
    setMessage(
      generated
        ? "已生成预览。蓝色为拟修改构件，半透明为原位置。"
        : "请核对参数差异。应用后将用于组件生成。",
    );
  };
  const apply = () => {
    if (!proposal || !editable) return;
    dispatch({
      type: proposal.source === "人工参数编辑" ? "apply_input" : "apply",
      id: proposal.id,
      parameters: proposal.parameters,
      source: proposal.source,
    });
    setProposal(null);
    setMessage("修正已应用。可撤销，或继续处理。");
  };
  const submitPrompt = (text = prompt) => {
    if (unresolvedActive) {
      setMessage(
        "这条结果暂未定位。请先在组件树或模型中明确选择一个构件，再发送指令。",
      );
      return;
    }
    if (!text.trim()) return;
    if (analysisContext) {
      const currentFinding = report?.analysis?.findings.find(
        (item) => item.id === analysisContext.finding.id,
      );
      if (
        !report ||
        !currentFinding ||
        !reportCurrent ||
        currentFinding.componentId !== selected.id
      ) {
        setMessage(
          "这条结果与当前模型不再对应。请重新计算并导入报告，再请求建议。",
        );
        return;
      }
      if (assistantModel === "local") {
        setAssistant(
          "分析建议需要选择 GPT 或 Claude 并填写对应密钥。结果和参数已经附上，无需复制。",
        );
        setChat((v) => [
          ...v.slice(-9),
          {
            role: "assistant",
            text: "分析上下文已就绪。请选择 GPT 或 Claude 并填写对应密钥后发送；本地指令演示不进行分析诊断。",
          },
        ]);
        return;
      }
    }
    const key =
      assistantModel === "local" ? "" : apiKeys[assistantModel]?.trim() || "";
    if (assistantModel !== "local" && !key) return;
    if (!generated || session.status === "idle") {
      const text = "先开始分析与组装，待该构件生成后再提交修正。";
      setAssistant(text);
      setChat((v) => [...v.slice(-9), { role: "assistant", text }]);
      return;
    }
    if (blocked) {
      setMessage("请先应用或放弃当前修改。");
      return;
    }
    if (session.status === "running") dispatch({ type: "pause" });
    setRequest({
      text: text.trim(),
      model: assistantModel,
      key,
      id: selected.id,
      parameters: selected.parameters,
      analysis:
        analysisContext && report && activeFinding
          ? buildAnalysisContext(report, activeFinding, session)
          : undefined,
    });
    setChat((v) => [...v.slice(-9), { role: "user", text: text.trim() }]);
    setPrompt("");
    setAssistant("正在处理修正指令。");
  };
  const leave = () => {
    if (blocked) {
      setMessage("请先应用或放弃修改，再返回项目。");
      return;
    }
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          ...session,
          status: session.status === "running" ? "paused" : session.status,
        }),
      );
    } catch {}
    navigate("/projects");
  };
  const navigateSafely = (
    event: React.MouseEvent<HTMLAnchorElement>,
    path: string,
  ) => {
    event.preventDefault();
    if (blocked) {
      setMessage("请先应用或放弃当前修改，再离开工作台。");
      return;
    }
    if (session.status === "running") dispatch({ type: "pause" });
    navigate(path);
  };
  const exported = () => {
    const blob = new Blob(
      [
        JSON.stringify(
          {
            ...session,
            exportedAt: new Date().toISOString(),
            resultType:
              "Illustrative parametric model — not a finite-element result",
            source: "Browser-local modeling demo",
          },
          null,
          2,
        ),
      ],
      { type: "application/json" },
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = bridge.id + "-model-v" + session.revision + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const showResults = () => {
    setTab("analysis");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const importReport = async (file: File) => {
    const sequence = ++reportImportSequence.current;
    setReportError("");
    try {
      if (file.size > 1_000_000) throw new Error("报告不能超过 1 MB。");
      const result = reportSchema.parse(JSON.parse(await file.text()));
      if (sequence !== reportImportSequence.current) return;
      if (result.bridgeId !== session.bridgeId) {
        setReportError("这份报告属于其他桥梁，请选择当前桥梁的报告。");
        return;
      }
      commitReport(result);
      setTab("analysis");
      setShowAbaqus(false);
    } catch (error) {
      if (sequence === reportImportSequence.current)
        setReportError(
          error instanceof Error && error.message === "报告不能超过 1 MB。"
            ? error.message
            : "无法读取报告。请选择新版运行器或结果提取器生成的 smartbridge-result.json。",
        );
    }
  };
  const selectFinding = (finding: AnalysisFinding) => {
    if (blocked) {
      setMessage("请先应用或放弃当前修改，再查看另一条结果。");
      return;
    }
    setActiveFindingId(finding.id);
    setAnalysisContext(null);
    if (!report || !reportCurrent) {
      setTab("parameters");
      return;
    }
    const component = resolveFinding(finding, session).component;
    if (!component) {
      setTab("parameters");
      return;
    }
    if (session.status === "running") dispatch({ type: "pause" });
    dispatch({ type: "select", id: component.id });
    setFocus((previous) => ({
      componentId: component.id,
      token: (previous?.token ?? 0) + 1,
    }));
    setComponentSearch("");
    setOpen((previous) => ({ ...previous, [component.group]: true }));
    setTab("scene");
  };
  const requestAnalysis = () => {
    if (
      !report ||
      !activeFinding ||
      !reportCurrent ||
      !activeComponent ||
      blocked
    )
      return;
    const context = buildAnalysisContext(report, activeFinding, session);
    setAnalysisContext(context);
    setPrompt(
      "请根据这条结果和构件参数，提出下一步核查与修改建议，并说明还缺哪些数据。",
    );
    setTab("ai");
    setMessage(
      "结果数值、目标、工况和构件参数已附入 AI 请求。请选择模型后发送。",
    );
    window.requestAnimationFrame(() => promptInput.current?.focus());
  };
  const saveSupplement = (limit: number, loadCase: string, note: string) => {
    if (!report || !supplementId || !reportCurrent || blocked) return;
    setReport({
      ...report,
      analysis: report.analysis && {
        ...report.analysis,
        findings: report.analysis.findings.map((finding) =>
          finding.id !== supplementId
            ? finding
            : {
                ...finding,
                limit,
                limitSource: "user",
                supplement: {
                  loadCaseNote: loadCase,
                  note,
                  updatedAt: new Date().toISOString(),
                },
              },
        ),
      },
    });
    setAnalysisContext(null);
    setSupplementId(null);
    setMessage("补充数据已保存，已重新比较目标。模型和计算值未改变。");
  };
  const [showAssembly, setShowAssembly] = useState(false);
  const [reviewPrompt, setReviewPrompt] = useState(false);
  useEffect(() => { setReviewPrompt(session.status === "needs_review"); }, [session.status]);
  const openReview = () => {
    setReviewPrompt(false);
    setTab("parameters");
    requestAnimationFrame(() => fieldset.current?.scrollIntoView({ block: "nearest" }));
  };
  const totalGenerated = session.components.filter(
    (c) => c.stage <= session.stage,
  ).length;
  return (
    <div className="m-app s-studio" lang={locale}>
      <a
        className="p-skip"
        href="#model-main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById("model-main")?.focus();
        }}
      >
        {t("跳至建模视图")}</a>
      <header className="m-header">
        <button className="m-back" onClick={leave} aria-label={t("返回分析项目")}>
          <ArrowLeft size={18} />
        </button>
        <Link
          to="/projects"
          className="m-brand"
          onClick={(e) => {
            e.preventDefault();
            leave();
          }}
        >
          <span className="sb-brand-mark">
            <Layers size={20} />
          </span>
          <span className="sb-brand-name">{siteName}</span>
        </Link>
        <span className="m-header-divider" />
        <div className="m-project">
          <strong>{localize(bridge.name)}</strong>
          <span>
            {bridge.id} · v{session.revision}
          </span>
        </div>
        <div className="m-header-right">
          <HeaderControls />
          <details className="sc-tools">
            <summary>
              {t("项目操作 ")}<ChevronDown size={15} />
            </summary>
            <div>
              <button disabled={blocked || demo || !reviewed || !reportCurrent} onClick={() => setShowPublish(true)}>
                {t("添加到地图")}</button>
              <button onClick={() => setShowAbaqus(true)}>
                {t("Abaqus 三维分析")}</button>
              <button onClick={() => setShowHistory(true)}>{t("修改记录")}</button>
              <button onClick={exported}>{t("导出模型参数")}</button>
              <button onClick={() => setShowReset(true)}>{t("重新开始")}</button>
            </div>
          </details>
        </div>
      </header>
      {demo && (
        <div className="a-demo-bar">
          <span>{t("联动示例 · 数值为演示数据，未运行 Abaqus")}</span>
          <Link
            to={"/modeling/" + bridge.id}
            onClick={(event) => navigateSafely(event, "/modeling/" + bridge.id)}
          >
            {t("返回我的模型")}</Link>
        </div>
      )}
      <nav className="fe-model-flow sc-view-nav" aria-label={t("工作台视图")}>
        <button
          aria-pressed={tab !== "analysis"}
          onClick={() => {
            setTab("scene");
            window.scrollTo({ top: 0, behavior: "smooth" });
          }}
        >
          {t("模型与修改")}</button>
        <button aria-pressed={tab === "analysis"} onClick={showResults}>
          {t("有限元分析")}</button>
      </nav>
      <section className="m-runbar" aria-label={t("建模进度")}>
        <div className="m-run-title">
          <span className={"m-status-dot " + session.status} />
          <strong>{t(statusLabels[session.status])}</strong>
          {session.status !== "completed" && (
            <span className="m-stage">
              {t(steps[session.stage])}{" "}
              <span>
                · {session.stage + 1} / {steps.length}
              </span>
            </span>
          )}
        </div>
        {session.status !== "completed" && (
          <>
            <div
              className="m-progress"
              role="progressbar"
              aria-label={t("参数检查与装配进度")}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
            >
              <span style={{ width: percent + "%" }} />
            </div>
            <strong className="m-percent">{percent}%</strong>
          </>
        )}
        <div className="m-run-actions">
          {!demo && <Link className="m-button secondary" to={taskPath} onClick={e => navigateSafely(e, taskPath)}>{t("工程任务")}</Link>}
          <button
            className="m-button secondary"
            disabled={
              !session.undo.length || session.status === "running" || blocked
            }
            onClick={undo}
            title={
              undoTarget
                ? formatMessage("撤销对「{0}」的最近修改", undoTarget.componentName)
                : t("暂无可撤销的修改")
            }
          >
            <Undo2 size={16} />
            {t("撤销")}{undoTarget ? " " + undoTarget.componentId : ""}
          </button>
          {session.status === "running" ? (
            <button
              className="m-button primary"
              onClick={() => dispatch({ type: "pause" })}
            >
              <Pause size={16} />
              {t("暂停处理")}</button>
          ) : session.status === "idle" ? (
            <button
              className="m-button primary"
              disabled={blocked}
              onClick={() => dispatch({ type: "start" })}
            >
              <Play size={16} />
              {t("开始分析与组装")}</button>
          ) : session.status === "needs_review" ? (
            <button
              className="m-button checkpoint"
              onClick={() => {
                setTab("parameters");
                fieldset.current?.scrollIntoView({ block: "nearest" });
              }}
            >
              <TriangleAlert size={16} />
              {t("处理人工确认")}</button>
          ) : session.status === "completed" ? null : (
            <button
              className="m-button primary"
              disabled={blocked}
              onClick={() => dispatch({ type: "resume" })}
            >
              <Play size={16} />
              {t("继续处理")}</button>
          )}
        </div>
      </section>
      {storageError && (
        <div className="m-storage-error" role="alert">
          {t(storageError)}
        </div>
      )}
      {message && (
        <div className="m-global-message" role="status">
          {t(message)}
        </div>
      )}
      {report && !reportCurrent && (
        <div className="s-recompute" role="status">
          <TriangleAlert size={16} />
          <span>
            <strong>{t("需要重新计算")}</strong> {t(" · 参数或模型已变化，底部仍是旧计算结果。")}</span>
          <button onClick={showResults}>{t("查看旧结果")}</button>
        </div>
      )}
      <div className="m-mobile-tabs" role="tablist" aria-label={t("建模面板")}>
        {(
          [
            ["tree", "部件"],
            ["scene", "模型"],
            ["parameters", "参数"],
            ["ai", "AI"],
            ["analysis", report && !reportCurrent ? "结果 · 需重算" : "结果"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {t(label)}
          </button>
        ))}
      </div>
      <main
        className={"m-layout s-workspace mobile-" + tab}
        id="model-main"
        data-view={tab === "analysis" ? "analysis" : "model"}
        tabIndex={-1}
      >
        <aside className="m-tree-panel">
          <div className="m-panel-title">
            <div>
              <h2>{t("构件")}</h2>
            </div>
          </div>
          <div className="m-tree-search">
            <input
              aria-label={t("搜索组件")}
              value={componentSearch}
              onChange={(e) => setComponentSearch(e.target.value)}
              placeholder={t("搜索名称或编号…")}
            />
          </div>
          <details className="s-input-issues">
            <summary>
              <TriangleAlert size={14} />
              {inputIssues.length
                ? formatMessage("待核对 · {0}", inputIssues.length)
                : t("输入信息已核对")}
            </summary>
            {inputIssues.length > 0 && (
              <p>{t("点一条提示，直接打开对应部件的输入位置。")}</p>
            )}
            <div>
              {inputIssues.map((issue) => (
                <button key={issue.id} onClick={() => resolveInputIssue(issue)}>
                  <strong>{t(issue.title)}</strong>
                  <span>
                    {t(issue.actionLabel)} <ArrowRight size={12} />
                  </span>
                </button>
              ))}
            </div>
          </details>
          <div className="m-folders" aria-label={t("模型组件目录")}>
            {groups.map((group) => {
              const components = session.components.filter(
                (c) =>
                  c.group === group &&
                  (!componentSearch ||
                    (c.name + " " + c.id)
                      .toLowerCase()
                      .includes(componentSearch.toLowerCase())),
              );
              if (!components.length) return null;
              const expanded = !!componentSearch || open[group];
              return (
                <section key={group}>
                  <button
                    className="m-folder"
                    aria-expanded={expanded}
                    onClick={() =>
                      setOpen((v) => ({ ...v, [group]: !expanded }))
                    }
                  >
                    {expanded ? (
                      <ChevronDown size={14} />
                    ) : (
                      <ChevronRight size={14} />
                    )}{" "}
                    {expanded ? <FolderOpen size={17} /> : <Folder size={17} />}
                    <strong>{t(group)}</strong>
                    <span>{components.length}</span>
                  </button>
                  {expanded && (
                    <div className="m-leaves">
                      {components.map((c) => (
                        <ComponentButton
                          key={c.id}
                          component={c}
                          selected={c.id === selected.id}
                          generated={c.stage <= session.stage}
                          modified={session.undo.some(
                            (u) => u.componentId === c.id,
                          )}
                          onClick={() => choose(c.id)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
            {!session.components.some((c) =>
              (c.name + " " + c.id)
                .toLowerCase()
                .includes(componentSearch.toLowerCase()),
            ) && (
              <p className="m-empty-search">{t("未找到组件。试试「桥墩」或 P1。")}</p>
            )}
          </div>
          <div className="m-tree-footer">
            <span>
              <i className="m-key current" />
              {t("已生成 ")}{totalGenerated}
            </span>
            <span>
              <i className="m-key pending" />
              {t("待生成 ")}{session.components.length - totalGenerated}
            </span>
          </div>
        </aside>
        <section className="m-center">
          <div className="m-viewport">
            <div className="m-viewport-top">
              <div>
                <span className="m-overline">
                  {session.status === "completed"
                    ? t("参数模型")
                    : t("数据分析与装配")}
                </span>
                <h2>
                  {unresolvedActive ? t("等待定位对应部件") : localize(selected.name)}
                  <span>{selected.id}</span>
                </h2>
              </div>
              {session.status !== "completed" && <div className="model-view-switch">
                <button className="m-button secondary" aria-pressed={showAssembly} onClick={() => setShowAssembly(!showAssembly)}>{showAssembly ? (locale === "en" ? "Show stages" : "查看阶段清单") : (locale === "en" ? "Show assembly in 3D" : "查看组装中的 3D 模型")}</button>
              </div>}
              <div className="m-viewport-toggles">
                <label>
                  <input
                    type="checkbox"
                    checked={showIds}
                    onChange={(e) => setShowIds(e.target.checked)}
                  />
                  {locale === "en" ? "IDs" : "显示编号"}
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={showCloud}
                    onChange={(e) => setShowCloud(e.target.checked)}
                  />
                  {t("参考点")}
                </label>
              </div>
            </div>
            {activeFinding && (
              <div className="a-scene-context">
                <span>
                  {unresolvedActive
                    ? t("本条结果暂未定位")
                    : formatMessage("结果关联 · {0}", activeFinding.componentId)}{" "}
                  · {t(activeFinding.title)}
                </span>
                <button
                  className="a-text-button"
                  onClick={() => setTab("parameters")}
                >
                  {t("结果与参数")}</button>
              </div>
            )}
            <div className="m-scene-wrap">
              {session.status === "completed" || showAssembly ? (
                <Suspense
                  fallback={<StateCard title={t("正在加载 3D 建模视图…")} />}
                >
                  <Scene
                    showIds={showIds}
                    autoFit={!!project}
                    partTones={partTones}
                    session={session}
                    preview={proposal || undefined}
                    onSelect={choose}
                    length={bridge.length}
                    showCloud={showCloud}
                    focus={focus}
                    suppressSelection={unresolvedActive}
                  />
                </Suspense>
              ) : (
                <TextBuild
                  session={session}
                  source={project?.sourceName || "已有桥梁示例参数"}
                />
              )}
            </div>
            <div className="m-viewport-bottom">
              <span>
                <i className="m-key selected" />
                {unresolvedActive
                  ? t("本条结果暂未定位")
                  : formatMessage("已选中 {0}", selected.id)}
              </span>
              {proposal ? (
                <span className="m-preview-label">{t("修改预览 · 尚未应用")}</span>
              ) : (
                <span>
                  {totalGenerated} / {session.components.length} {t(" 个组件已生成")}</span>
              )}
              <span className="m-model-version">{t("版本 v")}{session.revision}</span>
            </div>
          </div>
          <section className="m-assistant">
            <header>
              <span className="m-ai-icon">
                <Sparkles size={17} />
              </span>
              <h2>{t("AI 协作")}</h2>
              <select
                className="m-model-select"
                aria-label={t("选择 AI 模型")}
                value={assistantModel}
                disabled={!!request}
                onChange={(event) =>
                  setAssistantModel(event.target.value as AssistantModel)
                }
              >
                {Object.entries(assistantModels).map(([id, label]) => (
                  <option key={id} value={id}>
                    {t(label)}
                  </option>
                ))}
              </select>
              <span className="m-target">
                {t("目标")}{" "}
                <strong>{unresolvedActive ? t("未定位") : selected.id}</strong>
              </span>
            </header>
            {assistantModel !== "local" && (
              <div className="m-ai-connection">
                <label>
                  {assistantProviders[assistantModel]} {t(" API 密钥")}<input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={!!request}
                    value={apiKeys[assistantModel] || ""}
                    onChange={(event) =>
                      setApiKeys({
                        ...apiKeys,
                        [assistantModel]: event.target.value,
                      })
                    }
                  />
                </label>
                <small>
                  {t("密钥仅保留在当前工作台。发送时，指令及所选构件参数会发给模型提供商。")}</small>
              </div>
            )}
            {analysisContext && (
              <div className="a-assistant-context">
                <strong>{t("已附上：")}{t(analysisContext.finding.title)}</strong>
                <small>
                  {t("包含结果数值、目标、工况、构件参数及报告版本。")}{!reportCurrent && t("模型已变化，请重新计算后再请求建议。")}
                </small>
                {assistantModel === "local" && (
                  <small>
                    {t("请选择 GPT 或 Claude 并填写密钥；本地演示不会生成分析诊断。")}</small>
                )}
                <button
                  className="a-text-button"
                  disabled={!!request}
                  onClick={() => {
                    setAnalysisContext(null);
                    setPrompt("");
                  }}
                >
                  {t("移除分析上下文")}</button>
              </div>
            )}
            <div className="m-chat" aria-live="polite">
              {chat.length
                ? chat.slice(-2).map((c, i) => (
                    <p key={i} className={c.role}>
                      {c.role === "user" ? (
                        <span>{t("你")}</span>
                      ) : (
                        <Sparkles size={15} />
                      )}
                      <span>{c.text}</span>
                    </p>
                  ))
                : null}
              {request && (
                <p>
                  <LoaderCircle className="spin" size={16} />
                  {t("正在解析，等待生成预览…")}</p>
              )}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submitPrompt();
              }}
            >
              <div className="m-prompt-box">
                <textarea
                  rows={2}
                  maxLength={1000}
                  ref={promptInput}
                  aria-label={t("AI 建模修正指令")}
                  placeholder={formatMessage("描述对 {0} 的修正，例如：宽度改为 2.8 m", selected.id)}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  disabled={!!request || unresolvedActive}
                />
                <button
                  type="submit"
                  className="m-send"
                  disabled={
                    !!request ||
                    unresolvedActive ||
                    !prompt.trim() ||
                    (assistantModel !== "local" &&
                      !apiKeys[assistantModel]?.trim())
                  }
                  aria-label={t("发送修正指令")}
                >
                  {request ? (
                    <LoaderCircle className="spin" size={18} />
                  ) : (
                    <Send size={18} />
                  )}
                </button>
              </div>
              <div className="m-prompt-bottom">
                <button
                  type="button"
                  onClick={() =>
                    setPrompt("宽度改为 2.8 m，弹性模量改为 32 GPa")
                  }
                >
                  {t("填入示例指令")}</button>
                <span>{t("发送会暂停处理 · 确认后应用")}</span>
              </div>
            </form>
          </section>
        </section>
        <div className="s-right-column">
          <aside className="m-parameter-panel">
            <div className="m-panel-title">
              <div>
                <h2>{t("构件参数")}</h2>
              </div>
              <span className="m-component-id">
                {unresolvedActive ? t("未定位") : selected.id}
              </span>
            </div>
            <div className="m-parameter-scroll">
              {report && activeFinding && (
                <AnalysisDetail
                  key={activeFinding.id}
                  report={report}
                  finding={activeFinding}
                  session={session}
                  disabled={blocked || !reportCurrent}
                  onLocate={() => selectFinding(activeFinding)}
                  onData={() => setSupplementId(activeFinding.id)}
                  onSuggest={requestAnalysis}
                />
              )}
              {!unresolvedActive && (
                <>
                  <div className="m-selected-card">
                    <span className="m-cube">
                      <Box size={22} />
                    </span>
                    <div>
                      <strong>{t(selected.name)}</strong>
                      <span>
                        {t(selected.group)} · {selected.id}
                      </span>
                    </div>
                    <span
                      className={"m-generated " + (!generated ? "waiting" : "")}
                    >
                      {generated ? t("已生成") : t("待生成")}
                    </span>
                  </div>
                  <details
                    open={materialOpen}
                    onToggle={(event) =>
                      setMaterialOpen(event.currentTarget.open)
                    }
                    className={
                      "s-material-check" +
                      (selected.materialConfirmed ? " confirmed" : "")
                    }
                  >
                    <summary>
                      {selected.materialConfirmed ? (
                        <Check size={15} />
                      ) : (
                        <TriangleAlert size={15} />
                      )}
                      {selected.materialConfirmed ? t("材料已核对") : t("材料待核对")}
                    </summary>
                    <p>{t("请按资料核对材料、弹性模量、密度和泊松比。")}</p>
                    {!selected.materialConfirmed && (
                      <div>
                        <button
                          className="a-text-button"
                          disabled={blocked}
                          onClick={() => openInput(selected.id, "material")}
                        >
                          {t("查看材料参数")}</button>
                        <button
                          className="m-button secondary"
                          disabled={!editable || blocked}
                          onClick={() =>
                            dispatch({
                              type: "confirm_material",
                              id: selected.id,
                              parameters: selected.parameters,
                              source: "人工核对材料信息",
                            })
                          }
                        >
                          {t("我已按资料核对")}</button>
                      </div>
                    )}
                  </details>
                  {(!editable || !generated) && (
                    <div className="m-parameter-hint">
                      {!editable
                        ? t("暂停处理后即可编辑参数。")
                        : formatMessage("可提前输入精确值，组件将在「{0}」阶段生成。", steps[selected.stage])}
                    </div>
                  )}
                  {session.status === "needs_review" &&
                    selected.id === "B2" && (
                      <div className="m-checkpoint">
                        <strong>
                          <TriangleAlert size={16} />
                          {t("位置判断需要人工确认")}</strong>
                        <p>
                          {t("请根据导入资料核对支座位置与偏移量，确认后继续组装。")}</p>
                      </div>
                    )}
                  <fieldset ref={fieldset} disabled={!editable || !!request}>
                    <legend className="p-sr-only">{t("组件参数")}</legend>
                    <div className="m-value-head">
                      <span>{t("参数 / 单位")}</span>
                      <span>{t("当前值")}</span>
                      <span>{t("拟修改值")}</span>
                    </div>
                    <label className="m-material">
                      <span>{t("材料")}</span>
                      <small>
                        {selected.parameters.material
                          .replace(" concrete", "")
                          .replace("Structural steel", "钢材")}
                      </small>
                      <select
                        aria-label={t("拟修改材料")}
                        data-parameter="material"
                        aria-invalid={
                          fieldError?.field === "material" || undefined
                        }
                        aria-describedby={
                          fieldError?.field === "material"
                            ? "parameter-field-error"
                            : undefined
                        }
                        value={draft.material}
                        onChange={(e) => {
                          setDraft((v) => ({ ...v, material: e.target.value }));
                          setProposal(null);
                          setFieldError(null);
                        }}
                      >
                        <option value="">{t("请选择材料")}</option>
                        <option value="C40 concrete">{t("C40 混凝土")}</option>
                        <option value="C50 concrete">{t("C50 混凝土")}</option>
                        <option value="Structural steel">{t("结构钢")}</option>
                      </select>
                    </label>
                    {fields.map((f) => (
                      <label
                        className={
                          "m-field " +
                          (f.key !== "length" &&
                          f.key !== "width" &&
                          f.key !== "height"
                            ? "sc-advanced-field "
                            : "") +
                          (draft[f.key] !== String(selected.parameters[f.key])
                            ? "changed"
                            : "")
                        }
                        key={f.key}
                        hidden={
                          !advanced &&
                          !["length", "width", "height"].includes(f.key)
                        }
                      >
                        <span>
                          {t(f.label)}
                          <small>{f.unit}</small>
                        </span>
                        <output>{String(selected.parameters[f.key])}</output>
                        <input
                          type="number"
                          aria-label={formatMessage("拟修改{0}（{1}）", f.label, f.unit)}
                          data-parameter={f.key}
                          aria-invalid={
                            fieldError?.field === f.key || undefined
                          }
                          aria-describedby={
                            fieldError?.field === f.key
                              ? "parameter-field-error"
                              : undefined
                          }
                          min={f.min}
                          max={f.max}
                          step="any"
                          inputMode="decimal"
                          value={draft[f.key]}
                          onChange={(e) => {
                            setDraft((v) => ({
                              ...v,
                              [f.key]: e.target.value,
                            }));
                            setProposal(null);
                            setMessage("");
                            setFieldError(null);
                          }}
                        />
                      </label>
                    ))}
                    <button
                      className="sc-advanced-toggle"
                      type="button"
                      onClick={() => setAdvanced(!advanced)}
                      aria-expanded={advanced}
                    >
                      {advanced ? t("收起更多参数") : t("材料物性与位置参数")}
                      <ChevronDown size={14} />
                    </button>
                  </fieldset>
                  {fieldError && (
                    <div
                      className="s-field-error"
                      id="parameter-field-error"
                      role="alert"
                    >
                      <TriangleAlert size={15} />
                      {t(fieldError.message)}
                    </div>
                  )}
                  <div className="m-input-check">
                    <Check size={14} />
                    <span>{t("仅检查输入范围，不代表结构安全通过。")}</span>
                  </div>
                  {proposal && (
                    <div className="m-proposal">
                      <h3>
                        {t("修改预览")}{" "}
                        <span>
                          {
                            changes(selected.parameters, proposal.parameters)
                              .length
                          }{" "}
                          {t("项")}</span>
                      </h3>
                      {changes(selected.parameters, proposal.parameters).map(
                        (k) => (
                          <p key={k}>
                            <span>
                              {fields.find((f) => f.key === k)?.label || t("材料")}
                            </span>
                            <del>{String(selected.parameters[k])}</del>
                            <ArrowRight size={12} />
                            <strong>{String(proposal.parameters[k])}</strong>
                          </p>
                        ),
                      )}
                      {generated && (
                        <small>{t("青蓝色：拟修改构件 · 半透明：原位置")}</small>
                      )}
                    </div>
                  )}
                  {session.status === "needs_review" && (
                    <div className="m-confirm-checkpoint">
                      <label>
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => setConfirmed(e.target.checked)}
                        />
                        {t("我已核对支座 B2 的位置")}</label>
                      <button
                        className="m-button secondary"
                        disabled={!confirmed || blocked}
                        onClick={() => dispatch({ type: "confirm" })}
                      >
                        <Check size={15} />
                        {t("确认此节点")}</button>
                    </div>
                  )}
                </>
              )}
            </div>
            {!unresolvedActive && (
              <div className="m-edit-actions">
                {proposal ? (
                  <button
                    className="m-button primary"
                    disabled={!editable || !!request}
                    onClick={apply}
                  >
                    <Check size={16} />
                    {t("应用修正")}</button>
                ) : (
                  <button
                    className="m-button primary"
                    disabled={!editable || !dirty || !!request}
                    onClick={preview}
                  >
                    <Layers size={16} />
                    {t("预览修改")}</button>
                )}
                <button
                  className="m-button secondary"
                  disabled={!blocked}
                  onClick={discard}
                >
                  <X size={15} />
                  {t("放弃")}</button>
              </div>
            )}
          </aside>
        </div>
        <div id="workspace-results" className="s-results">
          {!demo && !reviewed && <p className="fe-notice">
            {t("先记录当前模型的核对意见")}{" "}
            <Link to={taskPath} onClick={e => navigateSafely(e, taskPath)}>{t("去核对模型")}</Link>
          </p>}
          <FEAWorkspace
            session={session}
            report={report}
            archives={archives}
            blocked={blocked || !reviewed || demo}
            demo={demo}
            onCaseChange={setCurrentCase}
            initialMode={demo ? "reports" : "compute"}
            onReport={commitReport}
            onAbaqus={() => setShowAbaqus(true)}
            onChoose={choose}
            onMaterial={(id) =>
              dispatch({
                type: "confirm_material",
                id,
                source: "人工核对简化梁分析材料",
              })
            }
          >
            <AnalysisPanel
              session={session}
              report={report}
              activeId={activeFindingId}
              onFinding={selectFinding}
              onImport={(file) => void importReport(file)}
              error={reportError}
              onDemo={() => {
                if (blocked) {
                  setMessage("请先应用或放弃当前修改。");
                  return;
                }
                if (demo) {
                  setReport(createDemoReport(session));
                  setActiveFindingId(null);
                  setAnalysisContext(null);
                } else navigate("/modeling/" + bridge.id + "?analysisDemo=1");
              }}
              onAbaqus={() => setShowAbaqus(true)}
            />
          </FEAWorkspace>
        </div>
      </main>
      <footer className="m-footer">
        <span>
          <span className="m-status-dot" />
          {t("示意参数模型 · 非实测重建")}</span>
        <span>
          {storageError ? t("未保存") : t("本地自动保存")} · v{session.revision}
        </span>
      </footer>
      {showPublish && (
        <PublishDialog
          bridge={bridge}
          session={session}
          report={report}
          onClose={() => setShowPublish(false)}
        />
      )}
      {showAbaqus && (
        <AbaqusRun
          session={session}
          blocked={blocked || !reviewed || demo}
          report={report}
          error={reportError}
          onImport={(file) => void importReport(file)}
          onResults={() => {
            setShowAbaqus(false);
            showResults();
          }}
          onClose={() => setShowAbaqus(false)}
        />
      )}
      {supplementId &&
        report?.analysis?.findings.find(
          (finding) => finding.id === supplementId,
        ) && (
          <SupplementDialog
            finding={
              report.analysis.findings.find(
                (finding) => finding.id === supplementId,
              )!
            }
            onSave={saveSupplement}
            onClose={() => setSupplementId(null)}
          />
        )}
      {reviewPrompt && <Dialog title={t("位置判断需要人工确认")} subtitle={t("请根据导入资料核对支座位置与偏移量，确认后继续组装。")} onClose={() => setReviewPrompt(false)}>
        <button className="m-button primary" onClick={openReview}>{t("处理人工确认")}</button>
      </Dialog>}
      {showHistory && (
        <Dialog
          title={t("建模历史")}
          subtitle={t("当前桥梁 · 浏览器本地记录")}
          onClose={() => setShowHistory(false)}
        >
          <ChangeHistory
            session={session}
            blocked={blocked}
            onUndo={undo}
            onSelectComponent={(id) => {
              if (choose(id)) setShowHistory(false);
            }}
          />
        </Dialog>
      )}
      {showReset && (
        <Dialog
          title={t("重新开始这座桥梁的演示？")}
          subtitle={t("将清空该桥梁的建模参数、进度和修正历史；审核队列不受影响。")}
          onClose={() => setShowReset(false)}
        >
          <div className="m-reset-dialog">
            <button
              className="m-button secondary"
              onClick={() => setShowReset(false)}
            >
              {t("保留当前工作")}</button>
            <button
              className="m-button primary"
              onClick={() => {
                setRequest(null);
                setProposal(null);
                setDraft(draftOf(freshModel().components[0].parameters));
                ++reportImportSequence.current;
                setReport(null);
                setActiveFindingId(null);
                setAnalysisContext(null);
                setSupplementId(null);
                setChat([]);
                setPrompt("");
                setConfirmed(false);
                setMessage("");
                setFieldError(null);
                setFocusField(undefined);
                dispatch({ type: "reset", session: freshModel() });
                setShowReset(false);
              }}
            >
              {t("重新开始")}</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
function ComponentButton({
  component: c,
  selected,
  generated,
  modified,
  onClick,
}: {
  component: ModelComponent;
  selected: boolean;
  generated: boolean;
  modified: boolean;
  onClick: () => void;
}) {
  const { t } = useLanguage();
  return (
    <button
      className={
        "m-leaf " +
        (selected ? "selected " : "") +
        (!generated ? "not-generated" : "")
      }
      aria-pressed={selected}
      onClick={onClick}
    >
      <Box size={14} />
      <span>{t(c.name)}</span>
      {modified ? (
        <i className="m-modified" aria-label={t("已修正")} />
      ) : (
        <i
          className={"m-leaf-dot " + (generated ? "ready" : "")}
          aria-label={generated ? t("已生成") : t("待生成")}
        />
      )}
    </button>
  );
}
