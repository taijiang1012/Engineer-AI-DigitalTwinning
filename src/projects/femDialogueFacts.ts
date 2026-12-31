import type { FemDialogueFact } from "../setup/connector";
import { CRED_ITEM_LABELS } from "./FemCredibility";
import { keepReasonText } from "./FemCalibration";

type Row = Record<string, unknown>;
const rows = (v: unknown) => (Array.isArray(v) ? v as Row[] : []);
const has = (v: unknown) => v !== null && v !== undefined && v !== "";
const num = (v: unknown) => Number(Number(v).toPrecision(5)).toString();

const RUN_STATES: Record<string, [string, string]> = {
  running: ["正在运行", "running"], pause_requested: ["正在暂停", "pausing"], paused: ["已暂停", "paused"],
  resuming: ["正在继续", "resuming"], waiting: ["等待工程师回答", "waiting for the engineer"], completed: ["已完成", "completed"],
  done: ["已完成", "completed"], failed: ["出错停止", "failed"], stopped: ["已停止", "stopped"],
};
const SUPPORTS: Record<string, [string, string]> = {
  pinned: ["铰接", "pinned"], roller: ["可沿一个方向滑动", "roller"], fixed: ["固结", "fixed"],
};
const STOP_C: Record<string, [string, string]> = {
  accept: ["已接受", "accepted"], repair: ["要求修改", "changes requested"], need_info: ["需要补充资料", "more information needed"],
};
const CITATIONS: [RegExp, [string, string]][] = [
  [/^ledger\//, ["建模记录", "modeling record"]], [/^\.fem\/state/, ["运行状态", "run status"]], [/^\.fem\/jobs/, ["作业登记", "job register"]],
  [/^inputs\//, ["上传的资料", "uploaded files"]], [/opened\.json$/, ["读图记录", "drawing reading log"]], [/build\.json$/, ["模型", "model"]],
  [/model_sheet/, ["信息表", "information sheet"]], [/model_review/, ["模型复核", "model review"]],
  [/^site\/calibration/, ["校准记录", "calibration record"]], [/results/, ["求解结果", "solver results"]],
];

export function citationLabel(path: string, en: boolean) {
  const found = CITATIONS.find(([re]) => re.test(path));
  return found ? `${found[1][en ? 1 : 0]} (${path})` : path;
}

/** True when the records hold nothing on what was asked; the question can then go to the assistant. */
export function factUnmatched(fact: FemDialogueFact) {
  return fact.matched === false || (fact.kind === "modes" && (fact.solved !== true || !rows(fact.rows).length));
}

/** One answer line per item. Every line states a recorded value, or says that none is recorded. */
export function factLines(fact: FemDialogueFact, en: boolean): string[] {
  const c = (zh: string, e: string) => (en ? e : zh);
  const pair = (map: Record<string, [string, string]>, key: unknown) => map[String(key)]?.[en ? 1 : 0] ?? c("没有记录", "not recorded");
  const colon = c("：", ": ");
  const list = (items: string[]) => items.join(c("、", ", "));
  switch (fact.kind) {
    case "progress": {
      const waiting = rows(fact.waitingDetails);
      return [c(`状态：${pair(RUN_STATES, fact.state)}。`, `Status: ${pair(RUN_STATES, fact.state)}.`),
        ...(waiting.length ? waiting.map(q => c(`等待你回答 ${q.id}：${q.text}`, `Waiting for your answer to ${q.id}: ${q.text}`))
          : [c("没有等待回答的问题。", "No questions are waiting for an answer.")])];
    }
    case "sources": {
      const files = rows(fact.files) as unknown as string[];
      return [c(`共 ${fact.fileCount} 份资料${files.length ? `：${list(files)}` : ""}。`, `${fact.fileCount} files${files.length ? `: ${list(files)}` : ""}.`),
        c(`图纸已细读 ${fact.readPages} 页，概览 ${fact.overviewPages} 页。`, `Drawing pages read closely: ${fact.readPages}. Skimmed: ${fact.overviewPages}.`)];
    }
    case "page_components":
      return rows(fact.pages).flatMap(p => {
        const items = rows(p.items);
        return items.length ? [c(`第 ${p.page} 页有 ${items.length} 个构件引用：`, `${items.length} components cite page ${p.page}:`),
          ...items.map(x => [x.id, x.name].filter(has).join(" ") + ([x.material, x.section].some(has) ? colon + [x.material, x.section].filter(has).join(c("，", ", ")) : ""))]
          : [c(`记录里没有构件引用第 ${p.page} 页。`, `No recorded component cites page ${p.page}.`)];
      });
    case "component_match": {
      if (fact.matched === false) return [c("记录里没有找到你问的构件。请写明构件编号或名称，或转给建模助手。", "No recorded component matches. Give its ID or name, or forward the question to the assistant.")];
      const items = rows(fact.items), total = Number(fact.count);
      return [...items.map(x => {
        const pages = rows(x.pages) as unknown as number[];
        const parts = [`${c("材料", "material")} ${has(x.material) ? x.material : c("没有记录", "not recorded")}`,
          `${c("截面", "section")} ${has(x.section) ? x.section : c("没有记录", "not recorded")}`,
          pages.length ? c(`来源：图纸第 ${list(pages.map(String))} 页`, `source: drawing page ${list(pages.map(String))}`) : c("来源页没有记录", "source page not recorded")];
        return `${x.id} ${x.name ?? ""}${colon}${parts.join(c("；", "; "))}`;
      }), ...(total > items.length ? [c(`另有 ${total - items.length} 个匹配的构件没有列出。`, `${total - items.length} more matches are not listed.`)] : [])];
    }
    case "components": {
      const items = rows(fact.items), total = Number(fact.count);
      if (!total) return [c("还没有记录构件。", "No components recorded yet.")];
      return [c(`共 ${total} 个构件${total > items.length ? `，先列出 ${items.length} 个` : ""}：`, `${total} components${total > items.length ? `, first ${items.length}` : ""}:`),
        ...items.map(x => [x.id, x.name, x.material].filter(has).join(" · "))];
    }
    case "supports": {
      const items = rows(fact.items);
      if (!items.length) return [c("模型和信息表里都没有支座记录。", "Neither the model nor the information sheet records any supports.")];
      return items.map(x => {
        const dofs = rows(x.dofs) as unknown as number[];
        const names = c("顺桥向 X,横桥向 Y,竖向 Z,绕 X 转动,绕 Y 转动,绕 Z 转动", "X,Y,Z,rotation about X,rotation about Y,rotation about Z").split(",").map(n => en ? n : n.replace(/^(顺桥向|横桥向|竖向) /, "沿 "));
        return `${x.id}${colon}${pair(SUPPORTS, x.condition)}${dofs.length ? c("，约束 ", ", restrains ") + list(dofs.map(d => names[d - 1] ?? String(d))) : ""}`
          + `${has(x.free) ? c(`，可沿 ${String(x.free).toUpperCase()} 移动`, `, free along ${String(x.free).toUpperCase()}`) : ""}${has(x.nodeCount) ? c(`（${x.nodeCount} 个节点）`, ` (${x.nodeCount} nodes)`) : ""}`;
      });
    }
    case "parameters": {
      const mats = rows(fact.materials), params = rows(fact.parameters), assumptions = rows(fact.assumptions);
      return [c(`单位制：${fact.units ?? "没有记录"}。`, `Units: ${fact.units ?? "not recorded"}.`),
        ...mats.map(m => `${m.name}${colon}E ${has(m.E) ? num(m.E) : "—"}，ν ${has(m.nu) ? num(m.nu) : "—"}，${c("密度", "density")} ${has(m.density) ? num(m.density) : "—"}`.replaceAll("，", c("，", ", "))),
        ...params.map(p => `${p.id} ${p.name ?? ""}${colon}${p.final ?? p.nominal ?? "—"} ${p.unit ?? ""}`.trim()),
        ...assumptions.map(a => `${c("建模假设", "Assumption")} ${a.id}${colon}${a.statement}`)];
    }
    case "modes": {
      const items = rows(fact.rows);
      if (fact.solved !== true) {
        const notes = rows(fact.readingNotes) as unknown as string[];
        return [c("还没有求解，没有频率结果。", "The model is not solved, so there are no frequencies."),
          ...(notes.length ? [c("建模记录里的说明（不是求解结果）：", "Notes in the modeling record (not solver results):"), ...notes] : [])];
      }
      const from = c(`${fact.modelLabel}${fact.resultVersion ? `，结果版本 ${fact.resultVersion}` : ""}`, `${fact.modelLabelEn}${fact.resultVersion ? `, result version ${fact.resultVersion}` : ""}`);
      if (!items.length) return [c(`结果里没有第 ${fact.requestedMode} 阶，共有 ${fact.count} 阶（${from}）。`, `Mode ${fact.requestedMode} is not in the results, which hold ${fact.count} modes (${from}).`)];
      return [c(`来自${from}，共 ${fact.count} 阶：`, `From the ${from}, ${fact.count} modes in total:`),
        ...items.map(r => c(`第 ${r.mode} 阶：${num(r.frequency_hz)} Hz`, `Mode ${r.mode}: ${num(r.frequency_hz)} Hz`)),
        ...(fact.holdoutRedacted ? [c("留出验证的模态和误差在揭示前不显示。", "Hold-out modes and their errors stay hidden until the reveal.")] : [])];
    }
    case "checks": {
      const review = fact.modelReview as Row | null, stops = (fact.stops ?? {}) as Row;
      const status = (v: unknown) => v === "pass" ? c("通过", "passed") : v === "fail" ? c("未通过", "failed")
        : v === "pending_reveal" ? c("等待揭示", "waiting for the reveal") : c("未检查", "not checked");
      const cred = rows(fact.credibility);
      const done = (v: unknown) => v === "done" ? c("已完成", "done") : c("未完成", "not done");
      return [review ? c(`模型复核（${review.model ?? "模型"}）：未通过 ${review.fail ?? "—"} 项，警告 ${review.warn ?? "—"} 项。`, `Model review (${review.model ?? "model"}): ${review.fail ?? "—"} failed, ${review.warn ?? "—"} warnings.`)
        : c("模型复核：未检查。", "Model review: not checked."),
        ...(cred.length ? [c("初始模型的可信度检查：", "Credibility checks on the baseline model: ") + list(cred.map(x => `${CRED_ITEM_LABELS[x.id as keyof typeof CRED_ITEM_LABELS]?.[en ? 1 : 0] ?? x.id} ${status(x.status)}`))] : []),
        c(`停点 A 签认${done(stops.stopA)}，停点 B 计划冻结${done(stops.stopB)}，停点 C ${STOP_C[String(stops.stopC)]?.[0] ?? "未决定"}。`,
          `Stop A sign-off: ${done(stops.stopA)}. Stop B plan freeze: ${done(stops.stopB)}. Stop C: ${STOP_C[String(stops.stopC)]?.[1] ?? "not decided"}.`)];
    }
    case "calibration": {
      const items = rows(fact.rounds);
      return [fact.planId ? c("验证计划：已冻结。", "Verification plan: frozen.") : c("验证计划：还没有冻结。", "Verification plan: not frozen yet."),
        items.length ? c(`共 ${fact.roundCount} 轮，当前最佳：${fact.bestFeasibleId === "baseline" ? "初始模型" : fact.bestFeasibleId ?? "还没有可行的版本"}。`, `${fact.roundCount} rounds. Best so far: ${fact.bestFeasibleId ?? "no feasible version yet"}.`)
          : c("还没有校准轮次。", "No calibration rounds yet."),
        ...items.map(r => `${r.roundId}${colon}${keepReasonText(r.keepReason as string, en) || c("没有评价", "not evaluated")}`)];
    }
    case "budget":
      return [c(`校准求解已用 ${fact.solveCount} 次，上限 ${fact.maxSolves ?? "没有记录"}。`, `Calibration solves used: ${fact.solveCount} of ${fact.maxSolves ?? "an unrecorded limit"}.`),
        c(`校准轮次已用 ${fact.roundCount} 轮，上限 ${fact.maxRounds ?? "没有记录"}。`, `Calibration rounds used: ${fact.roundCount} of ${fact.maxRounds ?? "an unrecorded limit"}.`),
        ...(fact.isDefault ? [c("上限是默认值，未经工程师确认。", "The limits are defaults that no engineer has confirmed.")] : []),
        c(`建模助手登记的作业：${fact.registeredJobs} 个。`, `Jobs registered by the assistant: ${fact.registeredJobs}.`)];
    default:
      return [];
  }
}
