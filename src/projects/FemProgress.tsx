import { useEffect, useState } from "react";
import { z } from "zod";
import { useLanguage } from "../design/Language";

const stepIds = z.enum(["inputs", "read", "sheet", "check", "build", "solve", "verify", "review"]);
const count = z.number().int().nonnegative().optional();
const snapshotSchema = z.object({
  runId: z.string().nullable(),
  state: z.string().optional(),
  busy: z.boolean().optional(),
  atReview: z.boolean().optional(),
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
type Reply = { choice: string; text: string };
const emptyReply: Reply = { choice: "", text: "" };

export default function FemProgress({ base, code }: { base: string; code: string }) {
  const { locale } = useLanguage();
  const copy = (zh: string, en: string) => locale === "en" ? en : zh;
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [offline, setOffline] = useState(false);
  const [replies, setReplies] = useState<Record<string, Reply>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<"sent" | "failed">();
  const reviewKey = JSON.stringify([snapshot?.runId, snapshot?.questions]);

  useEffect(() => { setReplies({}); setMessage(undefined); }, [snapshot?.runId]);
  useEffect(() => { if (snapshot?.questions.length) setMessage(undefined); }, [reviewKey, snapshot?.questions.length]);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const response = await fetch(`${base}/fem/progress`, {
          headers: { Authorization: `Bearer ${code}` },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
        });
        if (!response.ok) throw new Error();
        const next = snapshotSchema.parse(await response.json());
        if (controller.signal.aborted) return;
        setSnapshot(next);
        setOffline(false);
      } catch {
        if (!controller.signal.aborted) setOffline(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
      }
    }
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [base, code]);

  async function submit() {
    if (!snapshot?.atReview || snapshot.busy || busy || offline) return;
    setBusy(true);
    setMessage(undefined);
    try {
      const response = await fetch(`${base}/fem/review`, {
        method: "POST", headers: { Authorization: `Bearer ${code}`, "Content-Type": "application/json" },
        body: JSON.stringify({ runId: snapshot.runId, answers: Object.fromEntries(
          snapshot.questions.map(({ id }) => [id, replies[id] ?? emptyReply]),
        ) }), signal: AbortSignal.timeout(25000),
      });
      if (!response.ok) throw new Error();
      setMessage("sent");
    } catch {
      setMessage("failed");
    } finally {
      setBusy(false);
    }
  }

  function updateReply(id: string, change: Partial<Reply>) {
    setMessage(undefined);
    setReplies(current => ({ ...current, [id]: { ...(current[id] ?? emptyReply), ...change } }));
  }

  const labels = {
    inputs: copy("接收资料", "Receive source files"), read: copy("阅读图纸和说明", "Read drawings and description"),
    sheet: copy("整理构件与材料", "Compile components and materials"), check: copy("核查缺项与建模依据", "Check completeness and evidence"),
    build: copy("生成和组装有限元模型", "Build and assemble the FE model"), solve: copy("运行 Abaqus", "Run Abaqus"),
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
  const reviewPending = snapshot?.atReview && !snapshot.busy;
  return <section className="pr-fem-progress" aria-labelledby="fem-progress-title">
    <h3 id="fem-progress-title">{copy("实时建模进度", "Live Modeling Progress")}</h3>
    {snapshot?.runId && <p className="pr-file-note">{copy("任务", "Run")} <code>{snapshot.runId}</code></p>}
    {offline && <p role="status">{copy("暂时无法读取仓库进度，正在重连。已显示的记录会保留。", "The FEM host is unavailable. Reconnecting while keeping the last progress shown.")}</p>}
    {!snapshot && !offline && <p role="status">{copy("正在读取仓库任务…", "Reading the FEM run…")}</p>}
    {snapshot && !snapshot.runId && <p>{copy("仓库工作台尚未启动任务。", "Start a run in the repository dashboard to see its progress here.")}</p>}
    {snapshot?.runId && !hasSteps && <p>{copy("当前任务没有建模清单。", "This run has no modeling checklist.")}</p>}
    {snapshot?.state === "paused" && <p role="status">{copy("仓库任务已暂停。", "The FEM run is paused.")}</p>}
    {hasSteps && <ol className="pr-fem-stages" aria-live="polite">{groups.map(group => <li key={group.ids[0]}>
      <h4>{group.title}</h4>
      <ul>{snapshot?.steps.filter(step => group.ids.includes(step.id)).map(step => {
        const status = step.status === "ask" ? copy("等待你确认", "Waiting for you")
          : step.running ? copy(step.status === "fail" ? "正在修正" : "进行中", step.status === "fail" ? "Correcting" : "In progress")
          : { todo: copy("待开始", "Pending"), done: copy("已完成", "Done"), fail: copy("检查未通过", "Check failed") }[step.status];
        const summary = details(step);
        return <li key={step.id} aria-current={step.running || step.status === "ask" ? "step" : undefined}>
          <div><span>{labels[step.id]}</span><strong>{status}</strong></div>
          {summary && <small>{summary}</small>}
        </li>;
      })}</ul>
    </li>)}</ol>}
    {reviewPending && message !== "sent" && <form className="pr-fem-review" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h4>{copy("等待工程师确认", "Engineer Review Required")}</h4>
      {snapshot.questions.map(question => <fieldset key={question.id} disabled={busy || offline}>
        <legend>{question.text}</legend>
        {question.why && <p>{question.why}</p>}
        {question.options.length > 0 && <label>{copy("选择回复", "Select a reply")}
          <select className="pr-name-input" value={replies[question.id]?.choice ?? ""}
            onChange={event => updateReply(question.id, { choice: event.target.value })}>
            <option value="">{copy("填写自己的回答", "Write your own answer")}</option>
            {question.options.map(option => <option value={option.label} key={option.label}>{option.text}</option>)}
          </select>
        </label>}
        <label>{copy("工程说明", "Engineering response")}
          <textarea className="pr-name-input" value={replies[question.id]?.text ?? ""} rows={2} maxLength={2000}
            onChange={event => updateReply(question.id, { text: event.target.value })}/>
        </label>
      </fieldset>)}
      <button className="pr-primary" disabled={offline || busy || snapshot.questions.some(({ id }) => !replies[id]?.choice && !replies[id]?.text.trim())}>
        {copy("确认并继续建模任务", "Confirm and Continue FEM Run")}
      </button>
    </form>}
    {message === "sent" && <p role="status">{copy("已提交工程师确认。", "Engineering review submitted.")}</p>}
    {message === "failed" && <p role="alert">{copy("未能确认任务已继续。请根据最新问题重试，已记录的回答会保留。", "Could not confirm the run resumed. Use the latest questions to retry. Recorded answers are retained.")}</p>}
  </section>;
}
