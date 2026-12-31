import { SOLVE_WITHOUT_ABAQUS } from "./projectCards";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, FileText, ListFilter, PenLine, Pencil, Sparkles, MessageSquare, BookOpen, Link2, ArrowUp, ArrowDown, HelpCircle, ImagePlus } from "lucide-react";
import { z } from "zod";
import { useLanguage } from "../design/Language";
import { ConnectorError, fem, type FemQuestionBatch, type FemQuestionCard } from "../setup/connector";
import { extractPageNumber, femPdfErrorText, openFemPdfPage, PAGE_REF_RE } from "./femPdf";
import FemControlBar from "./FemControlBar";
import FemDialogueDrawer, { FemAuthImage, type DialogueTab } from "./FemDialogueDrawer";
import { type GlossaryTermId } from "./FemGlossary";
import FemStopA from "./FemStopA";
import FemStopB from "./FemStopB";
import FemCalibration from "./FemCalibration";
import FemCredibility from "./FemCredibility";
import FemStopC from "./FemStopC";
import FemSensitivity from "./FemSensitivity";
import FemVersions from "./FemVersions";
import FemExtensions from "./FemExtensions";
import FemTranslateCopy from "./FemTranslateCopy";
import { isRunPausedOrPausing } from "./femControl";
import "./femProgress.css";

const stepIds = z.enum(["inputs", "read", "sheet", "check", "build", "solve", "verify", "review"]);
const count = z.number().int().nonnegative().optional();
const snapshotSchema = z.object({
  runId: z.string().nullable(),
  state: z.string().optional(),
  busy: z.boolean().optional(),
  atReview: z.boolean().optional(),
  declaration: z.object({
    noMoreSources: z.boolean().nullable(),
    codeSystem: z.string().nullable(),
  }).optional(),
  // /fem/tasks/progress only: the task host's background Claude Code session.
  host: z.object({
    busy: z.boolean().nullish(), turn: z.number().nullish(), elapsed_s: z.number().nullish(), last_error: z.string().nullish(),
  }).nullish(),
  steps: z.array(z.object({
    id: stepIds, status: z.enum(["todo", "done", "fail", "ask"]), running: z.boolean().optional(),
    files: z.array(z.string()).optional(), jobs: z.array(z.string()).optional(),
    read: count, unread: count, conflicts: count, materials: count, missing: count, estimated: count,
    n: count, warn: count, blocking: count,
  })),
  questions: z.array(z.object({ id: z.string(), text: z.string(), why: z.string(),
    options: z.array(z.object({ label: z.string(), text: z.string() })),
  })),
});

type Snapshot = z.infer<typeof snapshotSchema>;
type Step = Snapshot["steps"][number];
type Question = Snapshot["questions"][number];
type Reply = { choice: string; text: string };
type QuestionMode = "idle" | "other" | "custom" | "note";
const emptyReply: Reply = { choice: "", text: "" };

export type FemProgressSnapshot = Snapshot;
export type FemAnswers = Record<string, Reply>;

const RECOMMENDED_RE = /(推荐|建议|recommended|default|preferred)/i;

function pickSuggestedOption(options: Question["options"]) {
  if (!options.length) return undefined;
  return options.find(opt => RECOMMENDED_RE.test(opt.label) || RECOMMENDED_RE.test(opt.text)) ?? options[0];
}

function isAnswered(reply: Reply | undefined) {
  return Boolean(reply?.choice || reply?.text.trim());
}

/** Splits text and turns drawing page references (p10, P13, 图纸 p31, sheet 5, 第10页) into small chips. */
function renderWithPageChips(
  text: string,
  pdfUrl?: string,
  onOpenPage?: (page: number, hint: string) => void,
  copy?: (zh: string, en: string) => string,
  disabled?: boolean,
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
    const content = <><FileText size={11} aria-hidden="true" />{label}</>;
    if (pdfUrl && pageNum) {
      nodes.push(
        <a key={`p-${key++}`} className="fq-page-chip" href={`${pdfUrl}#page=${pageNum}`} target="_blank" rel="noopener noreferrer">
          {content}
        </a>,
      );
    } else if (onOpenPage && pageNum) {
      const page = Number(pageNum);
      nodes.push(
        <button
          key={`p-${key++}`}
          type="button"
          className="fq-page-chip is-clickable"
          disabled={disabled}
          title={copy ? copy(`打开图纸第 ${page} 页`, `Open drawing page ${page}`) : undefined}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            onOpenPage(page, text);
          }}
        >
          {content}
        </button>,
      );
    } else {
      nodes.push(<span key={`p-${key++}`} className="fq-page-chip">{content}</span>);
    }
    lastIndex = match.index + raw.length;
  }
  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/** Checks a progress body (connector /fem/progress or /fem/tasks/progress); throws on a wrong shape. */
export function parseFemSnapshot(data: unknown): Snapshot {
  return snapshotSchema.parse(data);
}

/**
 * Polls `load` every `intervalMs` (and once at once) while mounted and `load` is set; aborts on unmount.
 * `offline` is true after a failed poll and keeps the last snapshot shown.
 */
export function useFemSnapshot(load: ((signal: AbortSignal) => Promise<unknown>) | undefined, intervalMs = 3000) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!load) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = parseFemSnapshot(await load!(controller.signal));
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setOffline(false);
      } catch {
        if (!controller.signal.aborted) setOffline(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, intervalMs);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [load, intervalMs]);
  return { snapshot, offline };
}

/** The repository dashboard's run, read through the Abaqus connector's /fem/progress and /fem/review. */
export function FemProgressHttp({ base, code }: { base: string; code: string }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const response = await fetch(`${base}/fem/progress`, {
      headers: { Authorization: `Bearer ${code}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
    if (!response.ok) throw new Error();
    return response.json();
  }, [base, code]);
  const { snapshot, offline } = useFemSnapshot(load, 2000);
  return <FemProgress snapshot={snapshot} offline={offline} onAnswer={async (runId, answers) => {
    const response = await fetch(`${base}/fem/review`, {
      method: "POST", headers: { Authorization: `Bearer ${code}`, "Content-Type": "application/json" },
      body: JSON.stringify({ runId, answers }), signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) throw new Error();
  }}/>;
}

/** Live checklist of a fem run plus its stop-A questions. The data source is the caller's. */
/** An answer besides picking one option. `kind` excludes the options and each other; asking for an image does not. */
type Extra = { kind?: "uncertain" | "skip" | "rank"; ranking: string[]; image: boolean };
const noExtra: Extra = { ranking: [], image: false };

const deliveryReasons: Record<NonNullable<FemQuestionBatch["deliveryReason"]>, [string, string]> = {
  not_running: ["建模助手没有运行。启动后请重新通知。", "The assistant is not running. Start it, then notify it again."],
  not_at_review: ["建模助手现在不在等待回答的阶段。请刷新进度。", "The assistant is not waiting for answers now. Refresh the progress."],
  busy: ["建模助手正在处理其他内容，请稍后重新通知。", "The assistant is busy. Notify it again later."],
  answer_failed: ["部分回答没有写入，任务还没有继续。请重新通知，已写入的不会重复。", "Some answers were not recorded and the run has not continued. Notify again; recorded answers are not repeated."],
  submit_failed: ["回答已写入，但任务没有继续。请重新通知，回答不会重复。", "The answers were recorded, but the run did not continue. Notify again; answers are not repeated."],
};

export default function FemProgress({ snapshot, offline = false, onAnswer, title, emptyText, pdfUrl, taskName, projectName, connectorKey, inputFiles, onRefresh, onKillHost, readOnly = false, replayReasons = [], noAbaqus = false, selectedRunId, onSelectRun, activeRunId }: {
  snapshot?: Snapshot; offline?: boolean;
  /** Sends the engineer's answers for this run; reject to show the retry message. */
  onAnswer: (runId: string | null, answers: FemAnswers) => Promise<void>;
  title?: string; emptyText?: string;
  /** Optional accessible URL to the task's input PDF for `#page=N` links on drawing page chips. */
  pdfUrl?: string;
  /** Optional connector task ID (sb-fem-<12hex>) so page chips fetch the PDF via the paired connector. */
  taskName?: string;
  projectName?: string;
  /** Optional pairing key for the connector. Falls back to storedKey(). */
  connectorKey?: string;
  /** Optional known input/drawing filenames for matching multi-PDF tasks. */
  inputFiles?: string[];
  /** Optional refresh callback invoked after control or declaration actions. */
  onRefresh?: () => void;
  /** Optional separate host-process kill callback (distinct from Stop run). */
  onKillHost?: () => Promise<void> | void;
  readOnly?: boolean;
  replayReasons?: string[];
  /** This computer has no Abaqus, so the solve step only prepares files. */
  noAbaqus?: boolean;
  selectedRunId?: string | null;
  onSelectRun?: (runId: string) => void;
  activeRunId?: string | null;
}) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const copy = (zh: string, enText: string) => en ? enText : zh;
  const [proposalBase, setProposalBase] = useState<{ id: string; at: number } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DialogueTab>("chat");
  const [drawerTerm, setDrawerTerm] = useState<GlossaryTermId | undefined>(undefined);
  const [drawerComp, setDrawerComp] = useState<string | null>(null);
  const [richCards, setRichCards] = useState<Record<string, FemQuestionCard>>({});
  const [cardError, setCardError] = useState(false);
  const [cardLoad, setCardLoad] = useState(0);
  const [extras, setExtras] = useState<Record<string, Extra>>({});
  const [batch, setBatch] = useState<FemQuestionBatch | null>(null);
  const lastRequest = useRef<{ answers: string; id: string } | null>(null);
  const [replies, setReplies] = useState<Record<string, Reply>>({});
  const [modes, setModes] = useState<Record<string, QuestionMode>>({});
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [openingPdf, setOpeningPdf] = useState(false);
  const [pdfNotice, setPdfNotice] = useState("");
  const [message, setMessage] = useState<"sent" | "failed" | "reload">();
  const reviewKey = JSON.stringify([snapshot?.runId, snapshot?.questions]);
  const snapshotFiles = snapshot?.steps.find((step) => step.id === "inputs")?.files;
  const knownFiles = inputFiles?.length ? inputFiles : snapshotFiles;

  const handleOpenPage = useCallback((page: number, hint: string) => {
    setPdfNotice("");
    if (!taskName) {
      setPdfNotice(femPdfErrorText("not_found", en));
      return;
    }
    setOpeningPdf(true);
    void openFemPdfPage({ taskName, page, hint, key: connectorKey, knownFiles }).then((result) => {
      if (!result.ok) setPdfNotice(femPdfErrorText(result.reason, en));
    }).finally(() => {
      setOpeningPdf(false);
    });
  }, [taskName, connectorKey, knownFiles, en]);

  useEffect(() => {
    setReplies({});
    setModes({});
    setCollapsed({});
    setExtras({});
    setRichCards({});
    setBatch(null);
    setMessage(undefined);
  }, [snapshot?.runId]);
  // Reload the cards when any question changes, and drop what was chosen for a question that now reads differently.
  const questionKey = JSON.stringify((snapshot?.questions ?? []).map(q => [q.id, q.text, q.options]));
  const cardShas = useRef<Record<string, string>>({});
  useEffect(() => {
    if (!taskName || !connectorKey || !/^sb-fem-[0-9a-f]{12}$/.test(taskName) || !snapshot?.runId || !snapshot.atReview) return;
    let active = true;
    setCardError(false);
    void fem.questionsList(connectorKey, taskName, snapshot.runId).then((res) => {
      if (!active) return;
      const cards = res.questions ?? [];
      const changed = cards.filter(c => cardShas.current[c.id] && cardShas.current[c.id] !== c.questionSha256).map(c => c.id);
      cardShas.current = Object.fromEntries(cards.map(c => [c.id, c.questionSha256]));
      const keep = <T,>(m: Record<string, T>) => changed.length ? Object.fromEntries(Object.entries(m).filter(([id]) => !changed.includes(id))) : m;
      setExtras(keep);
      setReplies(keep);
      setCollapsed(keep);
      setRichCards(Object.fromEntries(cards.map(c => [c.id, c])));
      setBatch(res.pendingBatch ?? null);
    }).catch(() => { if (active) setCardError(true); });
    return () => { active = false; };
  }, [taskName, connectorKey, snapshot?.runId, snapshot?.atReview, questionKey, cardLoad]);
  useEffect(() => {
    if (snapshot?.questions.length) setMessage(undefined);
  }, [reviewKey, snapshot?.questions.length]);

  function openDrawer(tab: DialogueTab, opts?: { term?: GlossaryTermId; comp?: string | null }) {
    setDrawerTab(tab);
    setDrawerTerm(opts?.term);
    setDrawerComp(opts?.comp ?? null);
    setDrawerOpen(true);
  }

  const extraOf = (id: string) => extras[id] ?? noExtra;
  function isQuestionDone(id: string) {
    const x = extraOf(id);
    return isAnswered(replies[id]) || x.image || x.kind === "uncertain" || x.kind === "skip" || (x.kind === "rank" && x.ranking.length > 0);
  }

  function setExtra(id: string, change: Partial<Extra>) {
    setMessage(undefined);
    setExtras(curr => ({ ...curr, [id]: { ...(curr[id] ?? noExtra), ...change } }));
  }

  /** Choose or leave one of the exclusive answers. Choosing it clears the picked option; skipping clears everything. */
  function toggleKind(id: string, kind: "uncertain" | "skip") {
    const on = extraOf(id).kind !== kind;
    setExtra(id, { kind: on ? kind : undefined, ranking: [], ...(on && kind === "skip" ? { image: false } : {}) });
    if (on) {
      updateReply(id, kind === "skip" ? { choice: "", text: "" } : { choice: "" });
      setModes(curr => ({ ...curr, [id]: kind === "skip" ? "idle" : "note" }));
    }
  }

  function toggleRankOption(qid: string, label: string) {
    const prev = extraOf(qid).ranking;
    const ranking = prev.includes(label) ? prev.filter(x => x !== label) : [...prev, label];
    setExtra(qid, { kind: ranking.length ? "rank" : undefined, ranking });
    if (ranking.length) {
      updateReply(qid, { choice: "" });
      setModes(curr => ({ ...curr, [qid]: "note" }));
    }
  }

  function moveRankOption(qid: string, label: string, dir: -1 | 1) {
    const arr = [...extraOf(qid).ranking];
    const idx = arr.indexOf(label), next = idx + dir;
    if (idx < 0 || next < 0 || next >= arr.length) return;
    [arr[idx], arr[next]] = [arr[next], arr[idx]];
    setExtra(qid, { ranking: arr });
  }

  async function sendBatch(run: string, requestId: string, answers: FemQuestionBatch["answers"]) {
    const res = await fem.questionsAnswer(connectorKey!, { task: taskName!, run, requestId, answers });
    if (res.deliveryStatus === "sent") {
      setBatch(null);
      setMessage("sent");
    } else {
      setBatch(res);
    }
  }

  async function notifyAgain() {
    if (!batch || !snapshot?.runId || busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await sendBatch(snapshot.runId, batch.requestId, batch.answers);
    } catch {
      setMessage("failed");
    } finally {
      setBusy(false);
    }
  }

  async function submit() {
    if (!snapshot?.runId || !snapshot.atReview || snapshot.busy || busy || offline) return;
    const usedRich = snapshot.questions.some(q => extraOf(q.id).kind || extraOf(q.id).image);
    if (usedRich && (cardError || snapshot.questions.some(q => !richCards[q.id]))) {
      setMessage("reload");
      return;
    }
    setBusy(true);
    setMessage(undefined);
    try {
      if (usedRich) {
        const answers = snapshot.questions.map((q) => {
          const x = extraOf(q.id), rep = replies[q.id] ?? emptyReply;
          return {
            questionId: q.id, questionSha256: richCards[q.id].questionSha256, skip: x.kind === "skip", choice: rep.choice,
            selection: x.kind === "rank" ? x.ranking : [], text: rep.text, uncertain: x.kind === "uncertain", requestImage: x.image,
          };
        });
        const content = JSON.stringify(answers);
        // The same answers keep their id, so a second click cannot submit them twice.
        if (lastRequest.current?.answers !== content) lastRequest.current = { answers: content, id: `ans-${crypto.randomUUID()}` };
        await sendBatch(snapshot.runId, lastRequest.current.id, answers);
      } else {
        await onAnswer(snapshot.runId, Object.fromEntries(snapshot.questions.map(({ id }) => [id, replies[id] ?? emptyReply])));
        setMessage("sent");
      }
    } catch (cause) {
      const stale = cause instanceof ConnectorError && cause.status === 409;
      setMessage(stale ? "reload" : "failed");
      if (stale) setCardError(true);
    } finally {
      setBusy(false);
    }
  }

  function updateReply(id: string, change: Partial<Reply>) {
    setMessage(undefined);
    setReplies(current => ({ ...current, [id]: { ...(current[id] ?? emptyReply), ...change } }));
  }

  function acceptSuggestion(question: Question) {
    const suggested = pickSuggestedOption(question.options);
    if (!suggested) return;
    const prev = replies[question.id] ?? emptyReply;
    updateReply(question.id, { choice: suggested.label, text: prev.text });
    setExtra(question.id, { kind: undefined, ranking: [] });
    setModes(current => ({ ...current, [question.id]: "idle" }));
    setCollapsed(current => ({ ...current, [question.id]: true }));
  }

  function pickOption(question: Question, label: string) {
    const prev = replies[question.id] ?? emptyReply;
    updateReply(question.id, { choice: label, text: prev.text });
    setExtra(question.id, { kind: undefined, ranking: [] });
    setModes(current => ({ ...current, [question.id]: "idle" }));
    setCollapsed(current => ({ ...current, [question.id]: true }));
  }

  function openCustom(id: string) {
    updateReply(id, { choice: "" });
    setExtra(id, { kind: undefined, ranking: [] });
    setModes(current => ({ ...current, [id]: "custom" }));
    setCollapsed(current => ({ ...current, [id]: false }));
  }

  function expandCard(id: string) {
    setCollapsed(current => ({ ...current, [id]: false }));
  }

  function toggleOther(id: string) {
    setModes(current => ({ ...current, [id]: current[id] === "other" ? "idle" : "other" }));
  }

  function toggleNote(id: string) {
    setModes(current => ({ ...current, [id]: current[id] === "note" ? "idle" : "note" }));
  }

  function answerSummary(question: Question, reply: Reply | undefined) {
    if (!reply) return "";
    if (reply.choice) {
      const opt = question.options.find(item => item.label === reply.choice);
      const suggested = pickSuggestedOption(question.options);
      const prefix = suggested && suggested.label === reply.choice ? copy("已同意：", "Accepted: ") : "";
      return `${prefix}${opt ? opt.text : reply.choice}`;
    }
    const text = reply.text.trim();
    return text.length > 42 ? `${text.slice(0, 42)}…` : text;
  }

  const labels = {
    inputs: copy("接收资料", "Receive source files"), read: copy("阅读图纸和说明", "Read drawings and description"),
    sheet: copy("整理构件与材料", "Compile components and materials"), check: copy("核查缺项与建模依据", "Check completeness and evidence"),
    build: copy("生成和组装有限元模型", "Build and assemble the FE model"), solve: noAbaqus ? copy(...SOLVE_WITHOUT_ABAQUS) : copy("运行 Abaqus", "Run Abaqus"),
    verify: copy("对照资料检查模型", "Verify the model against the sources"), review: copy("工程师审核", "Engineer review"),
  };
  const groups = [
    { title: copy("读取资料", "Read source material"), ids: ["inputs", "read"] },
    { title: copy("整理建模依据", "Prepare model inputs"), ids: ["sheet", "check"] },
    { title: copy("生成有限元模型", "Build the finite-element model"), ids: ["build"] },
    { title: copy("求解、检查与审核", "Solve, check and review"), ids: ["solve", "verify", "review"] },
  ];
  function details(step: Step) {
    const stats: string[] = [];
    if (step.read !== undefined && (step.read || step.unread)) stats.push(copy(`已读 ${step.read} · 未读 ${step.unread ?? 0}`, `${step.read} read · ${step.unread ?? 0} unread`));
    if (step.conflicts) stats.push(copy(`${step.conflicts} 处资料冲突`, `${step.conflicts} source conflicts`));
    if (step.materials) stats.push(copy(`${step.materials} 种材料`, `${step.materials} materials`));
    if (step.missing) stats.push(copy(`${step.missing} 项缺失或未确定`, `${step.missing} missing or open`));
    if (step.estimated) stats.push(copy(`${step.estimated} 项估计值`, `${step.estimated} estimated values`));
    if (step.n) stats.push(copy(`${step.n} 项检查 · ${step.blocking ?? 0} 项阻塞 · ${step.warn ?? 0} 项提示`,
      `${step.n} checks · ${step.blocking ?? 0} blocking · ${step.warn ?? 0} notices`));
    return [...(step.files ?? []), ...(step.jobs ?? []), ...stats].join(" · ");
  }

  const hasSteps = Boolean(snapshot?.steps.length);
  const pausedOrPausing = isRunPausedOrPausing(snapshot?.state);
  const reviewPending = snapshot?.atReview && !snapshot.busy && !readOnly;
  const questions = snapshot?.questions ?? [];
  const answeredCount = questions.filter(q => isQuestionDone(q.id)).length;
  const totalCount = questions.length;
  const remainingCount = totalCount - answeredCount;
  const allAnswered = totalCount > 0 && remainingCount === 0;

  return <section className="pr-fem-progress" aria-labelledby="fem-progress-title">
    <div className="fp-head">
      <h3 id="fem-progress-title">{title ?? copy("实时建模进度", "Live Modeling Progress")}</h3>
      {snapshot?.runId && <p className="pr-file-note">{copy("任务", "Run")} <code>{snapshot.runId}</code></p>}
    </div>
    {replayReasons.length > 0 && (
      <p role="status" className="fp-notice is-warn" data-testid="fem-replay-banner">
        <strong>{readOnly ? copy("只读回放", "Read-only replay") : copy("本机不能求解", "No solves on this computer")}</strong>
        {copy("：", ": ")}
        {replayReasons.join(copy("；", "; "))}
        {readOnly
          ? copy("。已禁用启动真实运行和修改操作。", ". Live runs and modifications are disabled.")
          : copy("。读图、建模和回答问题照常可用；求解请导出求解包到有 Abaqus 的电脑（如 CAEN）运行。", ". Reading, modeling and answers still work here; export the solve package to a computer with Abaqus (such as CAEN).")}
      </p>
    )}
    {taskName && connectorKey && /^sb-fem-[0-9a-f]{12}$/.test(taskName) && snapshot?.runId && (
      <>
        <FemControlBar
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          runState={snapshot.state}
          declaration={snapshot.declaration}
          readOnly={readOnly}
          selectedRunId={selectedRunId}
          onSelectRun={onSelectRun}
          activeRunId={activeRunId}
          onChanged={() => onRefresh?.()}
          onKillHost={onKillHost}
        />
        <div className="fd-bar" role="toolbar" aria-label={copy("建模辅助工具", "Modeling tools")}>
          <button type="button" className="fd-launch-btn is-primary" onClick={() => openDrawer("chat")}>
            <MessageSquare size={14} aria-hidden="true" />
            {copy("建模助手对话", "Assistant Chat")}
          </button>
          <button type="button" className="fd-launch-btn" onClick={() => openDrawer("glossary", { term: "frequency" })}>
            <BookOpen size={14} aria-hidden="true" />
            {copy("术语图解", "Glossary")}
          </button>
          <button type="button" className="fd-launch-btn" onClick={() => openDrawer("links")}>
            <Link2 size={14} aria-hidden="true" />
            {copy("图纸与属性联动", "Drawing Links")}
          </button>
        </div>
        <FemDialogueDrawer
          key={`${taskName}|${snapshot.runId}`}
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          contextView="progress"
          initialTab={drawerTab}
          initialTerm={drawerTerm}
          initialComponentId={drawerComp}
          readOnly={readOnly}
        />
      </>
    )}
    {offline && <p role="status" className="fp-notice is-warn">{copy("暂时无法读取仓库进度，正在重连。已显示的记录会保留。", "The FEM host is unavailable. Reconnecting while keeping the last progress shown.")}</p>}
    {!snapshot && !offline && <p role="status" className="fp-notice">{copy("正在读取仓库任务…", "Reading the FEM run…")}</p>}
    {snapshot && !snapshot.runId && <p className="fp-notice">{emptyText ?? copy("仓库工作台尚未启动任务。", "Start a run in the repository dashboard to see its progress here.")}</p>}
    {snapshot?.runId && !hasSteps && <p className="fp-notice">{copy("当前任务没有建模清单。", "This run has no modeling checklist.")}</p>}
    {snapshot?.host?.busy && <p role="status" className="pr-fem-host fp-notice">{copy("本机 Claude Code 正在工作", "Local Claude Code is working")}
      {snapshot.host.turn ? copy(` · 第 ${snapshot.host.turn} 轮`, ` · turn ${snapshot.host.turn}`) : ""}
      {snapshot.host.elapsed_s ? copy(` · 已用 ${Math.max(1, Math.round(snapshot.host.elapsed_s / 60))} 分钟`, ` · ${Math.max(1, Math.round(snapshot.host.elapsed_s / 60))} min`) : ""}</p>}
    {snapshot?.host?.last_error && <p role="alert" className="fp-notice is-err">{copy("Claude Code 报错：", "Claude Code error: ")}{snapshot.host.last_error.slice(0, 400)}</p>}
    {snapshot?.state === "paused" && <p role="status" className="fp-notice is-warn">{copy("仓库任务已暂停，暂停期间不会提交新作业。", "The FEM run is paused; no new jobs will be submitted.")}</p>}
    {hasSteps && <ol className="pr-fem-stages" aria-live="polite">{groups.map(group => <li key={group.ids[0]}>
      <h4>{group.title}</h4>
      <ul>{snapshot?.steps.filter(step => group.ids.includes(step.id)).map(step => {
        const statusKey = step.status === "ask" ? "ask"
          : step.running ? (step.status === "fail" ? "fail" : "running")
          : step.status;
        const status = step.status === "ask" ? copy("等待你确认", "Waiting for you")
          : step.running ? copy(step.status === "fail" ? "正在修正" : "进行中", step.status === "fail" ? "Correcting" : "In progress")
          : { todo: copy("待开始", "Pending"), done: copy("已完成", "Done"), fail: copy("检查未通过", "Check failed") }[step.status];
        const summary = details(step);
        return <li key={step.id} aria-current={step.running || step.status === "ask" ? "step" : undefined}>
          <div>
            <span className="fp-step-name">{labels[step.id]}</span>
            <span className={`fp-step-status is-${statusKey}`}>
              <span className="fp-step-dot" aria-hidden="true" />
              {status}
            </span>
          </div>
          {summary && <small>{summary}</small>}
        </li>;
      })}</ul>
    </li>)}</ol>}
    {reviewPending && message !== "sent" && <form className="pr-fem-review" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <div className="fq-header">
        <div className="fq-header-title">
          <h4>{copy("等待工程师确认", "Engineer Review Required")}</h4>
        </div>
        <div className="fq-progress-meta" aria-live="polite">
          <span className={`fq-progress-pill ${allAnswered ? "is-complete" : ""}`}>
            {allAnswered && <Check size={12} aria-hidden="true" />}
            {copy(`已回答 ${answeredCount} / ${totalCount}`, `Answered ${answeredCount} / ${totalCount}`)}
          </span>
          <span className="fq-progress-track" aria-hidden="true">
            <span
              className={`fq-progress-fill ${allAnswered ? "is-complete" : ""}`}
              style={{ width: `${totalCount ? Math.round((answeredCount / totalCount) * 100) : 0}%` }}
            />
          </span>
        </div>
      </div>

      <div className="fq-list">
        {pdfNotice && <p role="status" className="fp-notice is-warn fq-pdf-notice">{pdfNotice}</p>}
        {questions.map((question, index) => {
          const reply = replies[question.id];
          const answered = isAnswered(reply);
          const isCollapsed = answered && Boolean(collapsed[question.id]);
          const suggested = pickSuggestedOption(question.options);
          const otherOptions = question.options.filter(opt => opt.label !== suggested?.label);
          const mode: QuestionMode = modes[question.id] ?? (question.options.length === 0 ? "custom" : "idle");
          const showEditor = question.options.length === 0 || mode === "custom" || mode === "note";
          const suggestedSelected = Boolean(suggested && reply?.choice === suggested.label);

          if (isCollapsed) {
            return (
              <div key={question.id} className="fq-card is-collapsed" data-question-id={question.id}>
                <button
                  type="button"
                  className="fq-summary"
                  onClick={() => expandCard(question.id)}
                  disabled={busy || offline}
                  aria-expanded={false}
                >
                  <span className="fq-summary-check" aria-hidden="true"><Check size={12} /></span>
                  <span className="fq-summary-q">{question.text}</span>
                  <span className="fq-summary-a">{answerSummary(question, reply)}</span>
                  <span className="fq-summary-edit">
                    <Pencil size={12} aria-hidden="true" />
                    {copy("修改", "Edit")}
                  </span>
                </button>
              </div>
            );
          }

          const rich = richCards[question.id];
          const isRequired = rich ? rich.required : true;
          const extra = extraOf(question.id);
          const rankOrder = extra.ranking;

          return (
            <fieldset key={question.id} className="fq-card is-open" disabled={busy || offline} data-question-id={question.id}>
              <div className="fq-card-head">
                <span className="fq-index">{question.id || `Q${index + 1}`}</span>
                <div className="fq-card-head-body">
                  <div className="fq-meta-row">
                    <span className={`fq-tag ${isRequired ? "is-required" : "is-skippable"}`}>
                      {isRequired ? copy("必须回答", "Required") : copy("可跳过", "Skippable")}
                    </span>
                    {(rich?.components ?? []).map((cid) => (
                      <button
                        key={cid}
                        type="button"
                        className="fd-chip"
                        onClick={() => openDrawer("links", { comp: cid })}
                      >
                        <Link2 size={11} aria-hidden="true" />
                        {cid}
                      </button>
                    ))}
                  </div>
                  <legend className="fq-question">{renderWithPageChips(question.text, pdfUrl, taskName ? handleOpenPage : undefined, copy, openingPdf)}</legend>
                  {question.why && <p className="fq-why">{copy("影响：", "Impact: ")}{renderWithPageChips(question.why, pdfUrl, taskName ? handleOpenPage : undefined, copy, openingPdf)}</p>}
                  {rich?.how && <p className="fq-how">{copy("如何判断：", "How to judge: ")}{renderWithPageChips(rich.how, pdfUrl, taskName ? handleOpenPage : undefined, copy, openingPdf)}</p>}
                </div>
              </div>

              {rich?.figure?.kind === "drawing" && taskName && connectorKey && (
                <div className="fq-fig-box">
                  <FemAuthImage
                    taskName={taskName}
                    connectorKey={connectorKey}
                    runId={snapshot?.runId ?? undefined}
                    path={rich.figure.file}
                    alt={rich.figure.caption || copy("问题局部图纸", "Question drawing crop")}
                  />
                  <p className="fq-fig-caption">
                    {rich.figure.caption}
                    {rich.figure.isFallbackFullPage && <> · {copy("没有找到局部图，已显示整页。", "The detail image is missing; showing the full page.")}</>}
                  </p>
                  {!rich.figure.isFallbackFullPage && rich.figure.fullPageFile && rich.figure.fullPageFile !== rich.figure.file && (
                    <details className="fq-how">
                      <summary>{copy("在整页中查看位置", "Show its place on the full page")}</summary>
                      <WholePage {...{ taskName, connectorKey }} runId={snapshot?.runId ?? undefined} path={rich.figure.fullPageFile}
                        alt={copy("整页图纸", "Full drawing page")} boxes={rich.figure.bbox ? [rich.figure.bbox] : []} />
                    </details>
                  )}
                </div>
              )}

              {suggested && (
                <div className="fq-suggestion">
                  <span className="fq-suggestion-tag">
                    <Sparkles size={11} aria-hidden="true" />
                    {copy("AI 建议（未预选）", "AI suggestion (not pre-selected)")}
                  </span>
                  <span className="fq-suggestion-text">
                    {suggested.label && <span className="fq-suggestion-label">{suggested.label}</span>}
                    {suggested.text}
                  </span>
                </div>
              )}

              {question.options.length > 0 && (
                <div className="fq-actions" role="group" aria-label={copy("选择操作", "Choose action")}>
                  <button
                    type="button"
                    className={`fq-seg-btn ${suggestedSelected ? "is-selected" : "is-accept"}`}
                    onClick={() => acceptSuggestion(question)}
                  >
                    <Check size={14} aria-hidden="true" />
                    {copy("同意建议", "Accept suggestion")}
                  </button>
                  {otherOptions.length > 0 && (
                    <button
                      type="button"
                      className={`fq-seg-btn ${mode === "other" ? "is-selected" : ""}`}
                      aria-expanded={mode === "other"}
                      onClick={() => toggleOther(question.id)}
                    >
                      <ListFilter size={14} aria-hidden="true" />
                      {copy("选其他", "Pick another")}
                    </button>
                  )}
                  <button
                    type="button"
                    className={`fq-seg-btn ${mode === "custom" ? "is-selected" : ""}`}
                    onClick={() => openCustom(question.id)}
                  >
                    <PenLine size={14} aria-hidden="true" />
                    {copy("自己写", "Write own")}
                  </button>
                  <button
                    type="button"
                    className={`fq-seg-btn ${extra.kind === "uncertain" ? "is-selected" : ""}`}
                    aria-pressed={extra.kind === "uncertain"}
                    onClick={() => toggleKind(question.id, "uncertain")}
                  >
                    <HelpCircle size={13} aria-hidden="true" />
                    {copy("不确定", "Uncertain")}
                  </button>
                  <button
                    type="button"
                    className={`fq-seg-btn ${extra.image ? "is-selected" : ""}`}
                    aria-pressed={extra.image}
                    disabled={extra.kind === "skip"}
                    onClick={() => setExtra(question.id, { image: !extra.image })}
                  >
                    <ImagePlus size={13} aria-hidden="true" />
                    {copy("要求补图", "Ask for a clearer image")}
                  </button>
                  {!isRequired && (
                    <button
                      type="button"
                      className={`fq-seg-btn ${extra.kind === "skip" ? "is-selected" : ""}`}
                      aria-pressed={extra.kind === "skip"}
                      onClick={() => toggleKind(question.id, "skip")}
                    >
                      {copy("跳过", "Skip")}
                    </button>
                  )}
                  {reply?.choice && mode !== "note" && (
                    <button
                      type="button"
                      className="fq-seg-btn is-ghost"
                      onClick={() => toggleNote(question.id)}
                    >
                      {copy("补充说明", "Add note")}
                    </button>
                  )}
                </div>
              )}

              {rich?.allowMultiRank && question.options.length >= 2 && (
                <details className="fq-how" style={{ marginTop: 6 }}>
                  <summary style={{ cursor: "pointer" }}>{copy("选几个并排出先后", "Pick several and rank them")}</summary>
                  <div className="fq-rank-list">
                    {question.options.map((opt) => {
                      const pos = rankOrder.indexOf(opt.label);
                      return (
                        <div key={opt.label} className="fq-rank-item">
                          <input
                            type="checkbox"
                            aria-label={`${opt.label} ${opt.text}`}
                            checked={pos >= 0}
                            onChange={() => toggleRankOption(question.id, opt.label)}
                          />
                          {pos >= 0 && <span className="fq-rank-num">{pos + 1}</span>}
                          <span style={{ flex: 1 }}>{opt.label} · {opt.text}</span>
                          {pos >= 0 && (
                            <>
                              <button type="button" className="fd-icon-btn" style={{ width: 26, height: 26 }} aria-label={copy("上移", "Move up")} onClick={() => moveRankOption(question.id, opt.label, -1)}>
                                <ArrowUp size={12} />
                              </button>
                              <button type="button" className="fd-icon-btn" style={{ width: 26, height: 26 }} aria-label={copy("下移", "Move down")} onClick={() => moveRankOption(question.id, opt.label, 1)}>
                                <ArrowDown size={12} />
                              </button>
                            </>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </details>
              )}

              {mode === "other" && otherOptions.length > 0 && (
                <div className="fq-options" role="radiogroup" aria-label={copy("其他选项", "Other options")}>
                  {otherOptions.map(option => {
                    const selected = reply?.choice === option.label;
                    return (
                      <button
                        key={option.label}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`fq-option-btn ${selected ? "is-selected" : ""}`}
                        onClick={() => pickOption(question, option.label)}
                      >
                        <span className="fq-option-key">{option.label}</span>
                        <span className="fq-option-text">{option.text}</span>
                      </button>
                    );
                  })}
                </div>
              )}

              {showEditor && (
                <div className="fq-editor">
                  <label className="fq-editor-label" htmlFor={`fq-input-${question.id}`}>
                    {mode === "note"
                      ? copy("补充说明（可选）", "Additional note (optional)")
                      : copy("工程说明", "Engineering response")}
                  </label>
                  <textarea
                    id={`fq-input-${question.id}`}
                    className="fq-textarea"
                    value={reply?.text ?? ""}
                    rows={2}
                    maxLength={2000}
                    placeholder={mode === "note"
                      ? copy("填写需要补充的工程依据或限制条件…", "Add engineering context or constraints…")
                      : copy("输入你的答复…", "Write your answer…")}
                    onChange={event => updateReply(question.id, { text: event.target.value })}
                    onKeyDown={event => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && isAnswered(replies[question.id])) {
                        setCollapsed(current => ({ ...current, [question.id]: true }));
                      }
                    }}
                  />
                  {answered && (
                    <div className="fq-editor-foot">
                      <button
                        type="button"
                        className="fq-seg-btn"
                        onClick={() => setCollapsed(current => ({ ...current, [question.id]: true }))}
                      >
                        <Check size={13} aria-hidden="true" />
                        {copy("完成", "Done")}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </fieldset>
          );
        })}
      </div>

      <div className="fq-footer">
        <p className="fq-footer-hint">
          {allAnswered
            ? copy("全部问题已确认，可以继续建模任务。", "All questions answered. Ready to continue.")
            : copy("点“同意建议”可快速完成；已答问题会自动折叠。", "Click Accept suggestion for quick answers. Answered cards collapse automatically.")}
        </p>
        <button
          type="submit"
          className={`fq-submit ${allAnswered && !pausedOrPausing ? "is-ready" : "is-pending"}`}
          disabled={offline || busy || pausedOrPausing || !allAnswered}
        >
          {pausedOrPausing
            ? copy("运行暂停中，暂不可继续", "Paused — resume before continuing")
            : busy
              ? copy("正在提交…", "Submitting…")
              : allAnswered
                ? copy("确认并继续建模任务", "Confirm and Continue FEM Run")
                : copy(`还差 ${remainingCount} 个问题`, `${remainingCount} left to answer`)}
        </button>
      </div>
    </form>}
    {message === "sent" && <p role="status" className="fp-notice is-ok">{copy("已提交工程师确认。", "Engineering review submitted.")}</p>}
    {cardError && message !== "reload" && reviewPending && <p role="status" className="fp-notice is-warn">{copy("图纸和跳过、排序等选项没有加载。", "Drawings and the skip and ranking choices did not load.")} <button type="button" className="fd-btn" onClick={() => setCardLoad(n => n + 1)}>{copy("重新加载", "Reload")}</button></p>}
    {message === "reload" && <p role="alert" className="fp-notice is-err">{copy("问题有变化或没有加载完整，回答没有提交。请重新加载并核对。", "A question changed or did not load, so nothing was submitted. Reload and check.")} <button type="button" className="fd-btn" onClick={() => { setMessage(undefined); setCardLoad(n => n + 1); }}>{copy("重新加载", "Reload")}</button></p>}
    {batch && reviewPending && message !== "sent" && <div role="alert" className="fp-notice is-warn">
      <p>{copy("你的回答已保存，但任务还没有继续。", "Your answers are saved, but the run has not continued.")} {batch.deliveryReason && deliveryReasons[batch.deliveryReason][en ? 1 : 0]}</p>
      {batch.deliveryDetail && <details><summary>{copy("查看原因", "Details")}</summary>{batch.deliveryDetail}</details>}
      <button type="button" className="fd-btn is-primary" disabled={busy || offline || readOnly} onClick={() => void notifyAgain()}>{copy("重新通知建模助手", "Notify the assistant again")}</button>
    </div>}
    {message === "failed" && <p role="alert" className="fp-notice is-err">{copy("未能确认任务已继续。请根据最新问题重试，已记录的回答会保留。", "Could not confirm the run resumed. Use the latest questions to retry. Recorded answers are retained.")}</p>}
    {taskName && connectorKey && /^sb-fem-[0-9a-f]{12}$/.test(taskName) && snapshot?.runId && (
      <>
        <FemStopA
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          readOnly={readOnly}
          onChanged={() => onRefresh?.()}
        />
        <FemStopB
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          readOnly={readOnly}
          onChanged={() => onRefresh?.()}
        />
        <FemCalibration
          requestedBase={proposalBase}
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          readOnly={readOnly}
          onChanged={() => onRefresh?.()}
        />
        <FemSensitivity
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          readOnly={readOnly}
          onChanged={() => onRefresh?.()}
        />
        <FemCredibility
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          readOnly={readOnly}
          onChanged={() => onRefresh?.()}
        />
        <FemStopC
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          readOnly={readOnly}
          onChanged={() => onRefresh?.()}
        />
        <FemTranslateCopy
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          runState={snapshot.state}
          readOnly={readOnly}
        />
        <FemVersions
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId}
          offline={offline}
          onChanged={() => onRefresh?.()}
          onContinueFromRound={(id) => setProposalBase({ id, at: Date.now() })}
        />
        <FemExtensions
          key={JSON.stringify([taskName, snapshot.runId, connectorKey])}
          projectName={projectName}
          taskName={taskName}
          connectorKey={connectorKey}
          runId={snapshot.runId ?? undefined}
          readOnly={readOnly}
        />
      </>
    )}
  </section>;
}

/** Loads the page only once it is opened. */
function WholePage(props: Parameters<typeof FemAuthImage>[0]) {
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const details = ref.current?.closest("details");
    const update = () => setOpen(Boolean(details?.open));
    details?.addEventListener("toggle", update);
    return () => details?.removeEventListener("toggle", update);
  }, []);
  return <div ref={ref}>{open && <FemAuthImage {...props} />}</div>;
}
