import type { FemTask } from "../setup/connector";
import "./FemTaskList.css";

/** Tasks of the start page's own flow (task "sb-" + project id "fem-<12 hex>"). */
export const femFlowTask = /^sb-fem-[0-9a-f]{12}$/;

function status(task: FemTask, en: boolean) {
  if (task.atReview) return en ? "Waiting for review" : "等待审核";
  if (task.sheet) return en ? "Sheet ready" : "信息表已生成";
  if (task.state === "running" || task.port) return en ? "Reading" : "读图中";
  if (task.state === "waiting") return en ? "Waiting" : "等待中";
  if (task.state === "paused") return en ? "Paused" : "已暂停";
  if (task.state === "done") return en ? "Finished" : "已完成";
  if (task.state === "failed" || task.state === "stopped") return en ? "Stopped" : "已停止";
  return task.started ? (en ? "Started" : "已开始") : (en ? "Not started" : "未开始");
}

const time = (value: string | undefined, en: boolean) => {
  const date = value ? new Date(value) : undefined;
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleString(en ? "en-US" : "zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
};

/** "Reading tasks on this computer": lets a browser that did not start a task reopen it. */
export default function FemTaskList({ tasks, current, en, onOpen, imported }: {
  tasks: FemTask[]; current?: string; en: boolean; onOpen: (task: FemTask) => void;
  /** Whether this browser has a project imported from the task. */
  imported?: (task: FemTask) => boolean;
}) {
  const shown = tasks.filter(task => femFlowTask.test(task.name))
    .sort((a, b) => (Date.parse(b.created ?? "") || 0) - (Date.parse(a.created ?? "") || 0)).slice(0, 10);
  return <div className="pr-fem-tasks">
    <h4>{en ? "Reading tasks on this computer" : "本机已有的读图任务"}</h4>
    {shown.length === 0
      ? <p className="pr-file-note">{en ? "No reading tasks on this computer yet." : "这台电脑上还没有读图任务。"}</p>
      : <ul>{shown.map(task => {
        const mine = task.name === current;
        return <li key={task.name} className={mine ? "is-current" : undefined} aria-current={mine ? "true" : undefined}>
          <span className="pr-fem-task-name" title={task.name}>{task.title || task.name}</span>
          <span className="pr-fem-task-meta">{[time(task.created, en), status(task, en), imported?.(task) ? (en ? "Imported" : "已导入") : ""].filter(Boolean).join(" · ")}</span>
          {mine
            ? <span className="pr-fem-task-current">{en ? "Current" : "当前"}</span>
            : <button type="button" className="pr-secondary" onClick={() => onOpen(task)}>{en ? "Open" : "打开"}</button>}
        </li>;
      })}</ul>}
  </div>;
}
