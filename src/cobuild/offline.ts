import type { Transport } from "./agent";
import { ambiguities, cableHeight, eastEndX, facts, hangerGrid, hangerX, westEndX } from "./drawing";
import { byKind } from "./model";
import type { Block, Message, Session, ToolUseBlock } from "./session";

// Offline demo agent. It replays a fixed modeling plan built from values already read from
// the drawings (drawing.ts), asks the four questions the drawings genuinely leave open, and
// understands a small set of instructions. It does not read the PDF and is not a language
// model; anything it cannot parse gets an honest reply asking to connect Claude.

type Locale = "zh-CN" | "en";
type Call = { name: string; input: Record<string, unknown> };
type Decisions = Record<string, string | undefined>;

const round = (v: number, d = 2) => Number(v.toFixed(d));
/** Cable profile through the hanger heights on S4.03 (least-squares parabola, ft). */
export const cableProfile = (x: number) => 2.533 + 0.008333 * x * x;
const sectionTable: Record<string, { A: number; Ix: number }> = {
  W21X68: { A: 20.0, Ix: 1480 }, W24X68: { A: 20.1, Ix: 1830 }, W24X76: { A: 22.4, Ix: 2100 },
  W24X84: { A: 24.7, Ix: 2370 }, W24X94: { A: 27.7, Ix: 2700 }, W27X84: { A: 24.8, Ix: 2850 }, W27X94: { A: 27.6, Ix: 3270 },
};
const sidlPerHanger = facts.hangerLoads.sidlLlK - (facts.liveLoadPsf * 8 * 10) / 1000; // 13.5 k minus 10 k of live load

export type OfflineState = {
  cursor: number; counter: number; emitted: [string,Call][]; topics:[string,string][];
  decisions:Decisions; reemit:Call[];
};
export function offlineAgent(locale: Locale, thinkMs = 350, saved?:OfflineState): Transport & { reset(): void } {
  const T = (zh: string, en: string) => (locale === "en" ? en : zh);
  const gap = (key: keyof typeof ambiguities) => (locale === "en" ? ambiguities[key].en : ambiguities[key].zh);
  let cursor = saved?.cursor ?? 0;
  let counter = saved?.counter ?? 0;
  const emitted = new Map<string, Call>(saved?.emitted);
  const topics = new Map<string, string>(saved?.topics);
  const decisions: Decisions = {...saved?.decisions};
  let reemit: Call[] = saved?.reemit.slice() ?? [];

  const anchors = () => {
    const sym = decisions.anchorage === "symmetric";
    const wx = sym ? -eastEndX : westEndX;
    const ex = eastEndX;
    return { anchorWestX: round(wx), anchorWestY: round(cableProfile(wx)), anchorEastX: round(ex), anchorEastY: round(cableProfile(ex)) };
  };
  const cableArea = () => (decisions.cable_area === "gross_4125" ? 13.36 : decisions.cable_area === "gross_4" ? 12.57 : facts.cable.minAreaIn2);
  const dlPerHanger = () => round(facts.hangerLoads.dlK + (decisions.slab === "normal" ? ((facts.deck.slabNwPsf - facts.deck.slabLwPsf) * 80) / 1000 : 0));
  const supportTypes = () =>
    decisions.supports === "roller_pin" ? ["roller", "pin"] : decisions.supports === "pin_pin" ? ["pin", "pin"] : ["pin", "roller"];

  const ask = (topic: string, question: string, why: string, options: { id: string; label: string; detail?: string }[], sheets: string[], componentIds: string[] = []): Call =>
    ({ name: "ask_user", input: { topic, question, why, options, sheets, componentIds } });
  const stage = (s: string, zh: string, en: string): Call => ({ name: "set_stage", input: { stage: s, message: T(zh, en) } });
  const add = (id: string, kind: string, label: string, params: Record<string, unknown>, sheets: string[], note: string, confidence = 0.95): Call =>
    ({ name: "add_component", input: { id, kind, label, params, sheets, note, confidence } });

  const moves: (() => Call[])[] = [
    () => [
      stage("read", "读取图纸：只用桥梁相关的 S 系列图纸", "Reading the drawings: bridge sheets only"),
      { name: "log_finding", input: { title: T("桥梁布置", "Bridge layout"), detail: T("10 根吊杆，网格 B.11–B.2，间距 8 ft；西端 Hydrosystems（网格 C），东端 Newmark（网格 B.14）。", "10 hangers on grids B.11–B.2 at 8 ft; Hydrosystems at the west end (grid C), Newmark at the east end (grid B.14)."), sheets: ["S1.04", "S4.03"] } },
      { name: "log_finding", input: { title: T("主缆与吊杆", "Cable and hangers"), detail: T("主缆 Ø4 1/8\"，最小金属面积 11.80 in²，E = 18,800 ksi；吊杆 Ø1 1/2\"。", "Cable Ø4 1/8\", minimum metallic area 11.80 in², E = 18,800 ksi; hangers Ø1 1/2\"."), sheets: ["S1.01", "S1.04", "S4.03"] } },
      { name: "log_finding", input: { title: T("桥面与围护", "Deck and enclosure"), detail: T("边梁 W24x76，楼面梁 W18x35 @ 8 ft，桥面宽 20 ft；围护柱 HSS8x6x3/8，屋面梁 W12x26。", "Edge girders W24x76, floor beams W18x35 at 8 ft, 20 ft wide deck; enclosure columns HSS8x6x3/8, roof beams W12x26."), sheets: ["S2.07", "S4.03"] } },
      { name: "log_finding", input: { title: T("荷载", "Loads"), detail: T("每根吊杆：DL 3.5 k，SIDL+LL 13.5 k（活载 125 psf）。S1.04 还给出了主缆拉力和位移表，用于最后对比。", "Per hanger: DL 3.5 k, SIDL+LL 13.5 k (live load 125 psf). S1.04 also prints cable tension and displacement tables, used for comparison at the end."), sheets: ["S1.04"] } },
    ],
    () => [
      stage("cable", "主缆：先放两端锚固墩", "Cable: placing the end buttresses first"),
      add("BW", "buttress", T("西端锚固墩（网格 C）", "West buttress (grid C)"), { x: round(westEndX - 2), side: "west", widthFt: 4, heightFt: 32 }, ["S2.07", "S4.03"], T("宽 4 ft；高度为示意。", "4 ft wide; height is schematic.")),
      add("BE", "buttress", T("东端锚固墩（网格 B.14）", "East buttress (grid B.14)"), { x: round(eastEndX + 2), side: "east", widthFt: 4, heightFt: 32 }, ["S2.07", "S4.03"], T("宽 4 ft；高度为示意。", "4 ft wide; height is schematic.")),
      ask("anchorage", T("主缆在锚固墩里的锚点位置怎么取？", "Where should the cable anchor inside each buttress?"),
        T("S4.03 详图 2 画了锚固，但没有标尺寸。锚点高度决定端部主缆的倾角，进而影响端段拉力。", "Detail 2/S4.03 shows the anchorage but gives no dimensions. The anchor height sets the end slope of the cable and so the end-segment tension."),
        [
          { id: "grid", label: T("沿主缆抛物线延伸到两端墩面（推荐）", "Extend the cable parabola to each buttress face (recommended)"), detail: T("西端 x = −51.6 ft、高 24.7 ft；东端 x = 43.7 ft、高 18.5 ft。符合 S4.03 的吊杆高度。", "West x = −51.6 ft at 24.7 ft; east x = 43.7 ft at 18.5 ft. Consistent with the hanger heights on S4.03.") },
          { id: "symmetric", label: T("两端对称锚固", "Symmetric anchors"), detail: T("两端都取 x = ±43.7 ft、高 18.5 ft。S1.04 两端段拉力几乎相同（A≈L），支持对称。", "Both at x = ±43.7 ft, 18.5 ft high. The nearly equal end tensions on S1.04 (A ≈ L) support this.") },
        ], ["S4.03", "S1.04"]),
    ],
    () => [
      add("CABLE", "cable", T("主缆（每侧一根）", "Main cable (one per side)"), { areaIn2: facts.cable.minAreaIn2, diameterIn: facts.cable.diameterIn, Eksi: facts.cable.Eksi, ...anchors() }, ["S1.01", "S1.04", "S4.03"],
        T("先用最小金属面积 11.80 in²；直径在图纸间不一致。", "Using the 11.80 in² minimum metallic area for now; the diameter differs between sheets."), 0.6),
      ask("cable_area", T("主缆截面积用哪个值？", "Which cable area should the analysis use?"), gap("cableArea") + " " + T("面积直接影响主缆伸长和跨中挠度。", "The area directly affects cable stretch and midspan deflection."),
        [
          { id: "min_area", label: T("11.80 in²：图纸给的最小金属面积（推荐）", "11.80 in²: minimum metallic area on the drawings (recommended)"), detail: T("偏保守，位移略大。", "Conservative; slightly larger displacements.") },
          { id: "gross_4125", label: T("13.36 in²：按 Ø4 1/8\" 圆面积", "13.36 in²: full circle of Ø4 1/8\""), detail: T("会高估钢丝绳的金属面积。", "Overstates the metallic area of a strand.") },
          { id: "gross_4", label: T("12.57 in²：按 Ø4\" 圆面积", "12.57 in²: full circle of Ø4\""), detail: T("对应 S4.03 剖面 B 的标注。", "Matches the callout in section B/S4.03.") },
        ], ["S1.04", "S4.03"], ["CABLE"]),
    ],
    () => [
      ...(cableArea() !== facts.cable.minAreaIn2 ? [{ name: "update_component", input: { id: "CABLE", params: { areaIn2: cableArea() }, reason: T("按工程师选择的截面积。", "Area chosen by the engineer."), confidence: 0.9 } }] : []),
      stage("hangers", "吊杆：B.11 到 B.2，每 8 ft 一根", "Hangers: B.11 to B.2, one every 8 ft"),
      ...hangerX.map((x, i) => add("H" + (i + 1), "hanger", T("吊杆 ", "Hanger ") + hangerGrid[i], { x, cableY: round(cableHeight[i]), diameterIn: facts.hanger.diameterIn, Eksi: facts.hanger.Eksi }, ["S1.04", "S4.03"],
        T("主缆高度取自 S4.03 纵剖面。", "Cable height from the longitudinal section on S4.03."))),
    ],
    () => [
      stage("deck", "桥面：边梁、楼面梁、楼板", "Deck: edge girders, floor beams, slab"),
      add("GIRDER", "girder", T("边梁 W24x76（两侧）", "Edge girders W24x76 (both sides)"), { section: "W24x76", Ain2: facts.girder.Ain2, IxIn4: facts.girder.IxIn4, Eksi: facts.girder.Eksi, xStart: round(westEndX), xEnd: round(eastEndX) }, ["S2.07"],
        T("从网格 C 到 B.14。", "From grid C to B.14.")),
      add("FB", "floorBeam", T("楼面梁 W18x35 @ 8 ft", "Floor beams W18x35 at 8 ft"), { section: "W18x35", spacingFt: 8, count: 12 }, ["S2.07"], T("横向连接两侧边梁，吊杆处各一根。", "Span between the edge girders, one at each hanger.")),
      add("DECK", "deck", T("组合楼板（轻质混凝土）", "Composite slab (lightweight concrete)"), { widthFt: facts.deck.widthFt, slabPsf: facts.deck.slabLwPsf, concrete: "lightweight" }, ["S2.07", "S1.04"],
        T("先按图例的轻质混凝土 42 psf。", "Using the legend's lightweight concrete, 42 psf, for now."), 0.55),
      ask("slab", T("楼板按轻质还是普通混凝土？", "Is the slab lightweight or normal-weight concrete?"), gap("slab") + " " + T("改为普通混凝土会让每根吊杆的恒载增加约 0.88 k。", "Normal weight adds about 0.88 k of dead load per hanger."),
        [
          { id: "lightweight", label: T("轻质混凝土 42 psf（推荐）", "Lightweight, 42 psf (recommended)"), detail: T("与 S1.04 的吊杆荷载一致。", "Consistent with the hanger loads on S1.04.") },
          { id: "normal", label: T("普通混凝土 53 psf", "Normal weight, 53 psf"), detail: T("按 S3.07 详图 11 的 NWT 标注；每根吊杆 DL 变为 4.38 k。", "Per the NWT note in detail 11/S3.07; DL becomes 4.38 k per hanger.") },
        ], ["S2.07", "S3.07", "S1.04"], ["DECK"]),
    ],
    () => [
      ...(decisions.slab === "normal" ? [{ name: "update_component", input: { id: "DECK", params: { slabPsf: facts.deck.slabNwPsf, concrete: "normal" }, reason: T("工程师选择普通混凝土。", "Engineer chose normal-weight concrete."), sheets: ["S3.07"], confidence: 0.9 } }] : []),
      stage("enclosure", "围护结构：柱和屋面梁（只作为荷载，不进入计算模型）", "Enclosure: columns and roof beams (carried as load, not in the analysis model)"),
      add("COL", "column", T("围护柱 HSS8x6x3/8", "Enclosure columns HSS8x6x3/8"), { section: "HSS8x6x3/8", heightFt: round(facts.elevations.roofFt - facts.elevations.deckFt) }, ["S2.07", "S4.03"], T("桥面到屋面 12.5 ft。", "12.5 ft from deck to roof.")),
      add("ROOF", "roofBeam", T("屋面梁 W12x26", "Roof beams W12x26"), { section: "W12x26", heightFt: round(facts.elevations.roofFt - facts.elevations.deckFt) }, ["S2.07"], ""),
    ],
    () => [
      stage("supports_loads", "支座与荷载", "Supports and loads"),
      ask("supports", T("桥面边梁两端的支座条件怎么取？", "What are the end conditions of the deck girders?"), gap("supports") + " " + T("支座决定纵向约束，影响边梁弯矩和主缆受力分配。", "This sets the longitudinal restraint and how load is shared between girder and cable."),
        [
          { id: "pin_roller", label: T("西端铰支、东端滑动（推荐）", "West pinned, east roller (recommended)"), detail: T("伸缩缝在 Newmark（东）端。", "The expansion joint is at the Newmark (east) end.") },
          { id: "roller_pin", label: T("西端滑动、东端铰支", "West roller, east pinned") },
          { id: "pin_pin", label: T("两端铰支", "Both pinned"), detail: T("与伸缩缝不符，只作对比。", "Contradicts the expansion joint; for comparison only.") },
        ], ["S2.07"]),
    ],
    () => {
      const [w, e] = supportTypes();
      return [
        add("SW", "support", T("西端支座", "West support"), { x: round(westEndX), side: "west", type: w }, ["S2.07"], T("工程师确认。", "Confirmed by the engineer.")),
        add("SE", "support", T("东端支座", "East support"), { x: round(eastEndX), side: "east", type: e }, ["S2.07"], T("工程师确认。", "Confirmed by the engineer.")),
        add("LOADS", "loadCase", T("吊杆荷载（每侧）", "Hanger loads (per side)"), { dlPerHangerK: dlPerHanger(), sidlLlPerHangerK: facts.hangerLoads.sidlLlK }, ["S1.04"],
          decisions.slab === "normal" ? T("DL 按普通混凝土加大。", "DL increased for normal-weight concrete.") : T("S1.04 典型吊杆荷载。", "Typical hanger loads from S1.04.")),
        stage("analysis", "分析：DL、SIDL+LL、TL 三个工况", "Analysis: DL, SIDL+LL and TL"),
        { name: "run_analysis", input: { label: T("初始模型", "Initial model") } },
      ];
    },
    () => [
      stage("review", "核对结果", "Reviewing the results"),
      { name: "finish", input: { summary: T(
        "模型已建完并完成分析。已确认：锚固、主缆面积、楼板类型、支座条件。请注意：本模型是单索面二维线性模型，未计入主缆、边梁自重和围护结构的实际传力；与 S1.04 的差异主要来自这些简化。",
        "The model is built and analysed. Confirmed with you: anchorage, cable area, slab type, end supports. Note: this is a 2D linear model of one cable plane; cable and girder self-weight and the real load path of the enclosure are not included, which explains most of the difference from S1.04.") } },
    ],
  ];

  function interpret(raw: string, session: Session): { calls: Call[]; reply: string } {
    const selected = raw.match(/Selected component: ([A-Za-z0-9_.-]+)/)?.[1];
    const text = raw.replace(/^\[Engineer\]\s*/, "").replace(/^Selected component:[^\n]*\n/, "");
    const calls: Call[] = [];
    const notes: string[] = [];
    const hangers = byKind(session.model, "hanger");
    const number = (s: string) => Number(s);

    const named = [...new Set(text.toUpperCase().match(/\bH\d+\b/g) ?? [])];
    const all = /所有|全部|\ball\b/i.test(text);
    const target = selected ?? named[0];
    const ids = hangers.map(h => h.id);
    const value = text.replace(/\bH\d+\b/gi,"").match(/(?:吊杆|hanger|直径|diameter|thick)[^0-9-]*?(\d+(?:\.\d+)?)/i);
    if (value && !/毫米|厘米|\b(?:mm|cm|ft)\b/i.test(text)) {
      const d = number(value[1]);
      if (named.length > 1 || (target && (!ids.includes(target) || all || named.some(id => id !== target))) || (!target && !all)) {
        return {calls:[],reply:T("请选中一根吊杆。批量修改请先取消选择，并明确写出“所有吊杆”。","Select a single hanger. To edit all, clear the selection and specify all hangers.")};
      }
      if (d > 0.25 && d <= 6) {
        for (const id of target ? [target] : ids)
          calls.push({ name: "update_component", input: { id, params: { diameterIn: d }, reason: T("吊杆直径 ", "Hanger diameter ") + d + " in" } });
        if (calls.length) notes.push((target ?? T("已建吊杆","Existing hangers")) + " · " + d + " in");
      }
    }
    const area = text.match(/(主缆|cable)[^0-9]*?(面积|area)[^0-9]*?(\d+(?:\.\d+)?)/i);
    if (area && byKind(session.model, "cable").length) {
      calls.push({ name: "update_component", input: { id: "CABLE", params: { areaIn2: number(area[3]) }, reason: T("工程师指令", "Engineer instruction") } });
      notes.push(T("主缆面积改为 ", "Cable area set to ") + area[3] + " in²");
    }
    const section = text.match(/W\s?(\d{2})\s*[xX×]\s*(\d{2,3})/);
    if (section && byKind(session.model, "girder").length) {
      const key = "W" + section[1] + "X" + section[2];
      const props = sectionTable[key];
      if (props) {

        calls.push({ name: "update_component", input: { id: "GIRDER", params: { section: "W" + section[1] + "x" + section[2], Ain2: props.A, IxIn4: props.Ix }, reason: T("工程师指令：更换边梁截面", "Engineer: change girder section") } });
        notes.push(T("边梁改为 ", "Girder changed to ") + key);
      } else notes.push(T("离线代理的截面表里没有 ", "The offline section table has no ") + key);
    }
    const live = text.match(/(\d+(?:\.\d+)?)\s*psf/i);
    if (live && /活载|活荷|live/i.test(text) && byKind(session.model, "loadCase").length) {
      const value = round(sidlPerHanger + (number(live[1]) * 80) / 1000);
      calls.push({ name: "update_component", input: { id: "LOADS", params: { sidlLlPerHangerK: value }, reason: T("活载 ", "Live load ") + live[1] + " psf × 80 ft²" } });
      notes.push(T("每根吊杆 SIDL+LL 改为 ", "SIDL+LL per hanger set to ") + value + " k");
    }
    for (const [side, id, zh] of [["west", "SW", "西"], ["east", "SE", "东"]] as const) {
      const m = text.match(new RegExp("(" + side + "|" + zh + "端?)[^,，;；。.]*?(pin|roller|铰|滑动|滚|固定)", "i"));
      if (m && session.model.components.some((c) => c.id === id)) {
        const type = /roller|滑动|滚/i.test(m[2]) ? "roller" : "pin";
        calls.push({ name: "update_component", input: { id, params: { type }, reason: T("工程师指令", "Engineer instruction") } });
        notes.push((side === "west" ? T("西端", "West end") : T("东端", "East end")) + " · " + type);
      }
    }
    if (selected && calls.some(c => c.input.id !== selected)) return {calls:[],reply:T("修改目标与所选构件不一致，未执行。请重新选择。","Target does not match your selection. Nothing changed.")};
    const rerun = /重新(计算|分析)|再算|re-?run|run (the )?analysis/i.test(text);
    if ((calls.length && session.runs.length) || (rerun && !calls.length)) {
      calls.push({ name: "run_analysis", input: { label: T("修改后：", "After: ") + text.slice(0, 40) } });
    }
    if (!calls.length) {
      return { calls, reply: notes[0] ?? T(
        "离线演示代理只理解几类指令，例如“吊杆直径改成 2 英寸”“边梁换成 W27x84”“活载 100 psf”“东端改成铰支”“重新分析”。其他指令需要连接 Claude 才能处理。",
        "The offline demo agent understands only a few instructions, e.g. \"hanger diameter 2 in\", \"use W27x84 girders\", \"live load 100 psf\", \"east end pinned\", \"rerun analysis\". Connect Claude for anything else.") };
    }
    return { calls, reply: notes.length ? T("待审核方案 · ", "Proposed change · ") + notes.join(" / ") : T("核对当前分析结果。","Checking current analysis.") };
  }

  function toBlocks(calls: Call[]): ToolUseBlock[] {
    return calls.map((call) => {
      const id = "off_" + ++counter;
      emitted.set(id, call);
      if (call.name === "ask_user") topics.set(id, String(call.input.topic));
      return { type: "tool_use", id, name: call.name, input: call.input };
    });
  }

  return {
    kind: "offline",
    checkpoint: () => ({cursor, counter, emitted:[...emitted], topics:[...topics], decisions:{...decisions}, reemit:[...reemit]}),
    reset() { cursor = 0; counter = 0; emitted.clear(); topics.clear(); reemit = []; for (const k of Object.keys(decisions)) delete decisions[k]; },
    async next(transcript: Message[], session: Session): Promise<Message> {
      if (thinkMs) await new Promise((r) => setTimeout(r, thinkMs));
      const deck = byKind(session.model,"deck")[0];
      if (deck) decisions.slab=deck.params.concrete;
      const last = transcript.at(-1);
      const content: Block[] = [];
      const calls: Call[] = [];
      for (const block of last?.content ?? []) {
        if (block.type !== "tool_result") continue;
        const topic = topics.get(block.tool_use_id);
        if (topic) {
          try {
            const answer = JSON.parse(block.content) as { answer: string | null };
            if (answer.answer) decisions[topic] = answer.answer;
            else reemit.push(emitted.get(block.tool_use_id)!);
          } catch { reemit.push(emitted.get(block.tool_use_id)!); }
        } else if (block.content.startsWith("Skipped:")) {
          const call = emitted.get(block.tool_use_id);
          if (call && !/finished|rejected|outside scope/.test(block.content) && !["remove_component","update_component"].includes(call.name)) reemit.push(call);
        }
      }
      for (const block of last?.content ?? []) {
        if (block.type !== "text" || !block.text.startsWith("[Engineer]")) continue;
        const { calls: own, reply } = interpret(block.text, session);
        content.push({ type: "text", text: reply });
        calls.push(...own);
      }
      if (reemit.length) {
        calls.push(...reemit);
        reemit = [];
      } else if (cursor < moves.length && !session.summary) {
        calls.push(...moves[cursor++]());
      }
      content.push(...toBlocks(calls));
      if (!content.length) content.push({ type: "text", text: "" });
      return { role: "assistant", content };
    },
  };
}
