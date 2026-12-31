import { useState, type FormEvent, type ReactNode } from "react";
import { CheckCircle2, Circle, CircleDot, OctagonAlert } from "lucide-react";
import type { ModelSession } from "../modeling/engine";
import type { ModelingStep } from "../modeling/modelSheet";
import BlockTabs, { usePick, type Pair } from "./BlockTabs";
import { pendingTargets } from "./target";
import { useLanguage } from "../design/Language";

export type OverviewBlock = "questions" | "progress" | "next";
export const keepCurrent: Pair = ["不清楚：保持现在的做法", "Not sure: keep the current approach"];
const stepStatus: Record<ModelingStep["status"], Pair> = {
  done: ["已完成", "Done"], current: ["进行中", "In progress"], todo: ["未开始", "Not started"], blocked: ["受阻", "Blocked"],
};
const stepIcon = { done: CheckCircle2, current: CircleDot, todo: Circle, blocked: OctagonAlert };
const maxShown = 3;

/** 总览: status, at most three questions, the seven modeling steps and the next step. */
export default function TaskOverview({ block, onBlock, session, questions, answers, steps, blocked, onAnswer, onJump, next, summary }: {
  block: OverviewBlock; onBlock: (block: OverviewBlock) => void;
  session: ModelSession; questions: string[]; answers: string[];
  steps: ModelingStep[]; blocked: boolean;
  onAnswer: (index: number, answer: string) => void; onJump: (id: string) => void;
  next: ReactNode; summary: ReactNode;
}) {
  const pick = usePick();
  // Stored questions are zh; t() shows their English text from en.json when it exists.
  const { t } = useLanguage();
  const open = questions.flatMap((q, i) => answers[i]?.trim() ? [] : [i]);
  const shown = open.slice(0, maxShown);
  const answered = questions.flatMap((q, i) => answers[i]?.trim() ? [i] : []);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const submit = (index: number) => (event: FormEvent) => {
    event.preventDefault();
    const text = drafts[index]?.trim();
    if (!text || blocked) return;
    onAnswer(index, text);
    setDrafts(d => ({ ...d, [index]: "" }));
  };
  return <>
    {summary}
    <BlockTabs label={pick(["总览分块", "Overview blocks"])} active={block} onChange={onBlock} blocks={[
      { key: "questions", title: ["需要你决定的问题", "Your decisions"], count: open.length, alert: open.length > 0 },
      { key: "progress", title: ["建模进度", "Modeling progress"] },
      { key: "next", title: ["下一步", "Next step"] },
    ]}/>
    {block === "questions" && <section className="tw-check-panel tw-review-answers tw-questions">
      {!questions.length && <p className="tw-panel-intro">{pick(["这一轮没有需要你决定的问题。", "No questions for you in this round."])}</p>}
      {questions.length > 0 && !open.length && <p className="tw-panel-intro">{pick(["问题都已回答。到“下一步”审核模型。", "All questions answered. Review the model under Next step."])}</p>}
      {shown.map(index => {
        const ids = [...pendingTargets(session.components, [questions[index]])];
        return <form key={index} className="tw-question" onSubmit={submit(index)}>
          <p>{t(questions[index])}</p>
          {ids.length > 0 && <div className="tw-id-list"><span>{pick(["涉及构件", "Components"])}</span>
            {ids.map(id => <button key={id} type="button" className="tw-id" disabled={blocked} onClick={() => onJump(id)}>{id}</button>)}</div>}
          <div className="tw-question-actions">
            <input aria-label={pick(["你的回答", "Your answer"]) + " " + (index + 1)} value={drafts[index] ?? ""} maxLength={500} disabled={blocked}
              placeholder={pick(["写下你的决定或依据", "Write your decision or its basis"])}
              onChange={e => setDrafts(d => ({ ...d, [index]: e.target.value }))}/>
            <button type="submit" className="tw-primary" disabled={blocked || !drafts[index]?.trim()}>{pick(["确定", "Answer"])}</button>
            <button type="button" className="tw-secondary" disabled={blocked} onClick={() => onAnswer(index, pick(keepCurrent))}>{pick(keepCurrent)}</button>
          </div>
        </form>;
      })}
      {open.length > maxShown && <p className="tw-panel-intro">{pick(["回答完这几个后，还有 ", "After these, "])}{open.length - maxShown}{pick([" 个问题会出现在这里。", " more will appear here."])}</p>}
      {answered.length > 0 && <details className="tw-answered"><summary>{pick(["已回答", "Answered"])} · {answered.length}</summary>
        <ul>{answered.map(index => <li key={index}><p>{t(questions[index])}</p><strong>{answers[index]}</strong>
          <button type="button" className="tw-text-button" disabled={blocked} onClick={() => onAnswer(index, "")}>{pick(["重新回答", "Change"])}</button></li>)}</ul>
      </details>}
    </section>}
    {block === "progress" && <section className="tw-panel">
      <ol className="tw-steps">{steps.map(step => {
        const Icon = stepIcon[step.status];
        return <li key={step.key} className={step.status}>
          <Icon size={18} aria-hidden="true"/>
          <div><strong>{pick(step.title)}</strong>{step.note && <p>{pick(step.note)}</p>}</div>
          <span>{pick(stepStatus[step.status])}</span>
        </li>;
      })}</ol>
    </section>}
    {block === "next" && next}
  </>;
}
