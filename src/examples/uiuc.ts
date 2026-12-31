// Modeling example: UIUC Hydrosystems Laboratory pedestrian suspension bridge.
// Every number comes from src/cobuild/drawing.ts (sheet-referenced facts) or is
// tagged as convention / estimated. Units: m, MPa, kg/m³. Coordinates: x east
// (origin at midspan between grids B.7 and B.6), y up, z south (north plane at −z).
import { ambiguities, cableHeight, eastEndX, facts, hangerGrid, hangerX, westEndX } from "../cobuild/drawing";
import type { ModelComponent, Parameters } from "../modeling/engine";
import type { SheetCell } from "../modeling/modelSheet";
import type { Intake } from "../projects/intake";
import { createProject, findProject, type Project } from "../projects/store";

export const uiucExampleId = "uiuc-hydrosystems";

const FT = 0.3048;
const IN = 0.0254;
const KSI = 6.894757; // MPa
const PCF = 16.018463; // kg/m³
const r6 = (x: number) => Math.round(x * 1e6) / 1e6 + 0;

// AISC shape dimensions (in), used by convention for the sections named on S2.07.
const W24x76 = { d: 23.9, bf: 8.99, tf: 0.68, tw: 0.44 };
const W18x35 = { d: 17.7, bf: 6.0, A: 10.3 };

// ---- elevations ---------------------------------------------------------------
// The buttress base is not dimensioned: y = 0 is taken at El. 100'-0" (estimated).
const baseFt = 100;
const deckTop = (facts.elevations.deckFt - baseFt) * FT; // top of slab, S4.03
const slab = (facts.deck.deckIn + facts.deck.toppingIn) * IN; // 2" deck + 3 1/4" topping, S2.07
const steelTop = deckTop - slab; // top of steel at underside of slab (convention)
const girderBottom = steelTop - W24x76.d * IN;
const bearingH = 2 * IN; // estimated
const seat = 1 * FT; // girder bears 1 ft into each buttress (estimated)
const butt = facts.buttressWidthFt * FT; // 4 ft, S2.07 / S4.03
const plane = (facts.deck.widthFt / 2) * FT; // cable planes 20 ft apart
const west = westEndX * FT, east = eastEndX * FT; // grid limits of the teaching model
const span = east - west;
const mid = (west + east) / 2;

// Cable: hanger tops from S4.03; anchors estimated by extending the end segments
// straight to each buttress centreline (anchorage not dimensioned, det. 2/S4.03).
const tops = hangerX.map((x, i) => [x * FT, deckTop + cableHeight[i] * FT] as const);
const slopeW = (tops[1][1] - tops[0][1]) / (tops[1][0] - tops[0][0]);
const slopeE = (tops[9][1] - tops[8][1]) / (tops[9][0] - tops[8][0]);
const anchorWX = west - butt / 2, anchorEX = east + butt / 2;
const anchorW = [anchorWX, tops[0][1] + slopeW * (anchorWX - tops[0][0])] as const;
const anchorE = [anchorEX, tops[9][1] + slopeE * (anchorEX - tops[9][0])] as const;
const cablePts = [anchorW, ...tops, anchorE];
const cxMin = anchorWX, cLen = anchorEX - anchorWX;
const cyMin = Math.min(...cablePts.map(p => p[1])), cyMax = Math.max(...cablePts.map(p => p[1]));
const cHeight = cyMax - cyMin;
const cablePath = cablePts.map(([x, y]) => [r6((x - cxMin) / cLen - 0.5), r6((y - cyMin) / cHeight - 0.5)] as [number, number]);
const buttTop = Math.max(anchorW[1], anchorE[1]) + 3 * FT; // estimated

// ---- materials ----------------------------------------------------------------
const steel = (E: number, density = 7850): Pick<Parameters, "material" | "elasticModulus" | "density" | "poisson"> =>
  ({ material: "Structural steel", elasticModulus: r6(E), density: r6(density), poisson: 0.3 });
const concrete = (density: number): Pick<Parameters, "material" | "elasticModulus" | "density" | "poisson"> =>
  ({ material: "C40 concrete", elasticModulus: 32500, density: r6(density), poisson: 0.2 });
const cableDia = facts.cable.diameterIn * IN;
const cableGross = Math.PI * (facts.cable.diameterIn / 2) ** 2; // in²
const cableDensity = 7850 * facts.cable.minAreaIn2 / cableGross; // metallic area smeared over the circle
const slabDensity = facts.deck.slabLwPsf / ((facts.deck.deckIn + facts.deck.toppingIn) / 12) * PCF; // 42 psf over 5 1/4"
const fbDensity = 7850 * W18x35.A / (W18x35.d * W18x35.bf); // W18x35 weight over its outline

// ---- components ---------------------------------------------------------------
type Tags = NonNullable<Intake["parts"][number]["tags"]>;
const components: ModelComponent[] = [];
const parts: Intake["parts"] = [];
const g = (ref: string): SheetCell => ({ tag: "given", ref });
const c = (ref: string): SheetCell => ({ tag: "convention", ref });
const e = (ref: string): SheetCell => ({ tag: "estimated", ref });
function add(
  id: string, name: string, group: string, kind: ModelComponent["kind"], stage: number,
  at: [number, number, number], size: [number, number, number],
  material: Pick<Parameters, "material" | "elasticModulus" | "density" | "poisson">,
  source: string, tags: Tags, extra: Pick<ModelComponent, "section" | "path"> = {},
) {
  components.push({
    id, name, group, kind, stage, x: r6(at[0]), y: r6(at[1]), z: r6(at[2]),
    parameters: { length: r6(size[0]), height: r6(size[1]), width: r6(size[2]), offsetX: 0, offsetZ: 0, ...material },
    ...extra, materialConfirmed: false,
  });
  parts.push({ id, source, generated: false, edited: [], tags });
}

// 1. Buttresses (anchor blocks) at each end.
const buttWidth = facts.deck.widthFt * FT + 4 * FT; // estimated: deck width + 2 ft each side
for (const [id, side, x, grid] of [["BT-W", "西", west - butt / 2, "C"], ["BT-E", "东", east + butt / 2, "B.14"]] as const)
  add(id, `${side}锚固墩 ${id}`, "锚固墩", "abutment", 1, [x, buttTop / 2, 0], [butt, buttTop, buttWidth], concrete(2500),
    `Assumed face at S1.04 grid ${grid}; S2.07/S4.03 4 ft thick`, {
      position: e(`Assumed face at grid ${grid} (S1.04); base El. 100'-0" and top not dimensioned (estimated)`),
      section: e(`4 ft thick (S2.07, S4.03); ${Math.round(buttWidth / FT)} ft wide and ${(buttTop / FT).toFixed(1)} ft high estimated`),
      material: e("Concrete grade not in the extracted facts; C40 placeholder"),
      mass: e("Outline × 2500 kg/m³; real shape and anchorage not dimensioned (det. 2/S4.03)"),
    });

// 2. Bearings under the girder ends, seated inside each buttress.
for (const [end, side, x, note] of [["W", "西", west - seat / 2, "Hydrosystems end"], ["E", "东", east + seat / 2, "Newmark end, 3\" expansion joint (S2.07)"]] as const)
  for (const [n, label, z] of [["N", "北", -plane], ["S", "南", plane]] as const)
    add(`S-${end}-${n}`, `${side}${label}支座 S-${end}-${n}`, "支座", "bearing", 2, [x, girderBottom - bearingH / 2, z], [seat, bearingH, 1 * FT], steel(200000),
      `S2.07 ${note}`, {
        position: e(`Under girder end, ${note}; seat length not dimensioned`),
        section: e("Bearing not detailed; 12 × 12 × 2 in pad estimated"),
        material: c("Steel E 200 GPa, ρ 7850 by convention"),
        mass: e("Pad size estimated"),
      });

// 3. Main cables, north and south planes, through the hanger tops.
for (const [n, label, z] of [["N", "北", -plane], ["S", "南", plane]] as const)
  add(`C-${n}`, `${label}主缆 C-${n}`, "主缆", "cable", 3, [cxMin + cLen / 2, (cyMin + cyMax) / 2, z], [cLen, cHeight, cableDia],
    steel(facts.cable.Eksi * KSI, cableDensity), "S4.03 cable heights; S1.04 dia.; S1.01 Bridge Cable Notes 1", {
      position: e("Through hanger tops (cable heights S4.03); anchor points estimated: anchorage not dimensioned (det. 2/S4.03)"),
      section: g("4 1/8\" dia. (S1.04, S4.03 sec. A); 4\" on S4.03 sec. B / det. 1"),
      material: g("E 18,800 ksi, Fy 170 ksi (S1.01 Bridge Cable Notes 1)"),
      mass: e("Min. metallic area 11.80 in² (S1.04) at 7850 kg/m³ smeared over the 4 1/8\" circle"),
    }, { path: cablePath });

// 4. Hangers, west (B.11) to east (B.2), from top of girder to the cable.
for (const [n, label, z] of [["N", "北", -plane], ["S", "南", plane]] as const)
  tops.forEach(([x, top], i) =>
    add(`H-${n}${i + 1}`, `${label}吊杆 H-${n}${i + 1}（${hangerGrid[i]}）`, "吊杆", "hanger", 4, [x, (top + steelTop) / 2, z], [0.05, top - steelTop, facts.hanger.diameterIn * IN],
      steel(facts.hanger.Eksi * KSI), `S1.04 grid ${hangerGrid[i]}; S4.03 cable height`, {
        position: g(`Grid ${hangerGrid[i]} at 8'-0" (S1.04); top at cable centre (S4.03); lower end at top of girder by convention`),
        section: g("1 1/2\" dia. (S1.04)"),
        material: g("E 18,800 ksi (S1.01 Bridge Cable Notes 2); ρ 7850 by convention"),
        mass: c("Solid 1 1/2\" rod at 7850 kg/m³"),
      }));

// 5. Edge girders W24x76 on the cable planes, and floor beams W18x35 at the hanger lines.
for (const [n, label, z] of [["N", "北", -plane], ["S", "南", plane]] as const)
  add(`G-${n}`, `${label}边梁 G-${n}（W24x76）`, "主梁", "girder", 5, [mid, steelTop - W24x76.d * IN / 2, z], [span + 2 * seat, W24x76.d * IN, W24x76.bf * IN],
    steel(facts.girder.Eksi * KSI), "S2.07 edge member W24x76", {
      position: e("On the cable plane (S2.07); top of steel at underside of slab by convention; 1 ft seat into each buttress estimated"),
      section: c("W24x76 (S2.07); d 23.9, bf 8.99, tf 0.68, tw 0.44 in from the AISC shape table"),
      material: c("E 29,000 ksi (S2.07); ρ 7850 and ν 0.3 by convention"),
      mass: c("76 lb/ft (W24x76)"),
    }, { section: { type: "i", web: r6(W24x76.tw * IN), top: r6(W24x76.tf * IN), bottom: r6(W24x76.tf * IN) } });
tops.forEach(([x], i) =>
  add(`FB${i + 1}`, `楼面梁 FB${i + 1}（${hangerGrid[i]}）`, "楼面梁", "girder", 5, [x, steelTop - W18x35.d * IN / 2, 0], [W18x35.bf * IN, W18x35.d * IN, 2 * plane],
    steel(29000 * KSI, fbDensity), `S2.07 floor beam W18x35, grid ${hangerGrid[i]}`, {
      position: c(`At hanger line ${hangerGrid[i]}, 8 ft spacing (S2.07); top of steel at underside of slab`),
      section: c("W18x35 (S2.07), drawn as its 17.7 × 6 in outline: the engine has no transverse I section"),
      material: c("Steel E 29,000 ksi; ρ smeared so the outline weighs 35 lb/ft"),
      mass: c("35 lb/ft (W18x35)"),
    }));

// 6. Composite deck slab.
add("D1", "桥面板 D1", "桥面板", "deck", 6, [mid, deckTop - slab / 2, 0], [span, slab, facts.deck.widthFt * FT], concrete(slabDensity),
  "S2.07 composite deck legend; S4.03 deck el.; S1.04 slab load", {
    position: g("Top of slab El. 132'-9 1/2\" (S4.03); grid C to B.14 (S1.04)"),
    section: g("20 ft wide; 2\" deck + 3 1/4\" topping (S2.07)"),
    material: e("Slab type open: lightweight per S2.07 / 42 psf (S1.04), NWT per det. 11/S3.07; C40 placeholder"),
    mass: e("42 psf (S1.04) smeared over 5 1/4\"; enclosure/roof is extra non-structural mass, not modelled"),
  });

const ftIn = (ft: number) => { const f = Math.floor(ft + 1e-9); const i = Math.round((ft - f) * 12 * 4) / 4; return `${f}'-${i}"`; };

export const uiucExample: {
  id: string; name: [string, string]; summary: [string, string];
  facts: { label: [string, string]; value: string; sheet: string }[];
  input: { structure: string; length: number; components: ModelComponent[] };
  intake: Intake; reviewItems: string[];
} = {
  id: uiucExampleId,
  name: ["UIUC 水力学实验室人行悬索桥", "UIUC Hydrosystems Laboratory pedestrian suspension bridge"],
  summary: [
    "连接 Hydrosystems 与 Newmark 实验楼的封闭人行悬索桥。两根主缆各挂 10 根吊杆，吊起 W24x76 边梁、W18x35 楼面梁和组合楼板，两端锚入锚固墩。每个数值都标注图纸出处，图上没有的标为按约定或框架估算。",
    "Enclosed pedestrian suspension bridge between the Hydrosystems and Newmark laboratories. Two main cables each carry 10 hangers that hold W24x76 edge girders, W18x35 floor beams and a composite slab, anchored in a buttress at each end. Every value cites its sheet; anything not on the drawings is labelled convention or estimated.",
  ],
  facts: [
    { label: ["示意范围 C–B.14", "Teaching model extent C–B.14"], value: `${(eastEndX - westEndX).toFixed(2)} ft (${span.toFixed(2)} m)`, sheet: "S1.04" },
    { label: ["吊杆间距", "Hanger spacing"], value: "8'-0\" × 10 per cable", sheet: "S1.04" },
    { label: ["主缆中心高（跨中 / 端部吊杆）", "Cable above slab (midspan / end hanger)"], value: `${ftIn(cableHeight[4])} / ${ftIn(cableHeight[0])}`, sheet: "S4.03" },
    { label: ["主缆直径", "Cable diameter"], value: `4 1/8" (4" on S4.03 sec. B) = ${(cableDia * 1000).toFixed(1)} mm`, sheet: "S1.04, S4.03" },
    { label: ["主缆最小金属面积", "Cable min. metallic area"], value: `11.80 in² = ${(facts.cable.minAreaIn2 * 645.16).toFixed(0)} mm²`, sheet: "S1.04" },
    { label: ["主缆 / 吊杆弹性模量", "Cable / hanger modulus"], value: `18,800 ksi = ${Math.round(facts.cable.Eksi * KSI).toLocaleString("en-US")} MPa`, sheet: "S1.01" },
    { label: ["吊杆直径", "Hanger diameter"], value: `1 1/2" = ${(facts.hanger.diameterIn * 25.4).toFixed(1)} mm`, sheet: "S1.04" },
    { label: ["边梁", "Edge girders"], value: "W24x76, E 29,000 ksi", sheet: "S2.07" },
    { label: ["楼面梁", "Floor beams"], value: "W18x35 @ 8'-0\"", sheet: "S2.07" },
    { label: ["桥面", "Deck"], value: `20 ft wide, 2" deck + 3 1/4" topping, 42 psf (LW) / 53 psf (NW)`, sheet: "S2.07, S1.04" },
    { label: ["桥面标高", "Deck elevation"], value: "132'-9 1/2\"", sheet: "S4.03" },
    { label: ["吊杆荷载（恒 / 附加恒+活）", "Hanger load (DL / SIDL+LL)"], value: `${facts.hangerLoads.dlK} k / ${facts.hangerLoads.sidlLlK} k`, sheet: "S1.04" },
    { label: ["活载", "Live load"], value: `${facts.liveLoadPsf} psf`, sheet: "S1.04" },
    { label: ["围护与屋盖（本示例省略）", "Enclosure and roof (omitted here)"], value: "W12x26 roof beams, HSS8x6x3/8 columns, roof El. 145'-3 1/2\"", sheet: "S2.07, S4.03" },
  ],
  input: { structure: "suspension", length: r6(span), components },
  intake: {
    model: "UIUC Hydrosystems drawings, 95% submission 22 May 2018 (S1.01–S4.03)",
    plan: "Read the bridge sheets, convert ft/in/ksi to m/MPa/kg·m⁻³, tag each value given / convention / estimated. Anchorage, bearings, buttress size and slab type are not settled by the drawings.",
    parts,
  },
  // The three gaps that change the model most, in Chinese (the source language);
  // English lives in src/design/en.json. The anchorage stays an estimated tag.
  reviewItems: [
    `两端边梁怎么支承？图上 Newmark 端有 3" 伸缩缝，但没写支座条件。我们暂按“只约束竖向”处理，影响 S-W-N、S-W-S、S-E-N、S-E-S、G-N、G-S。`,
    `楼板是轻质混凝土还是普通混凝土？S2.07 和 42 psf 荷载对应轻质，S3.07 详图 11 写的是 NWT。我们暂按 42 psf，影响 D1。`,
    `主缆直径用 4 1/8" 还是 4"？S1.04 写 4 1/8"，S4.03 剖面 B 写 4"，另给最小金属面积 11.80 in²。我们暂按 4 1/8" 和 11.80 in²，影响 C-N、C-S。`,
  ],
};

/** The drawing gaps the example records only as estimated tags (not asked). */
export const uiucRecordedGaps = [ambiguities.anchorage];

const signature = () => JSON.stringify(uiucExample.input) + JSON.stringify(uiucExample.intake) + JSON.stringify(uiucExample.reviewItems);
const signatureKey = "smartbridge.example.uiuc.signature";

/** Saves the example under its fixed id, or returns the saved copy if the example data has not changed. */
export function openUiucExample(): Project {
  const key = "smartbridge.example.uiuc.current";
  const savedId = localStorage.getItem(key);
  const existing = findProject(savedId?.startsWith(uiucExampleId + "-") ? savedId : uiucExampleId);
  if (existing && localStorage.getItem(signatureKey) === signature()) return existing;
  // A new teaching revision must not erase the previous model or its review history.
  const id = existing || findProject(uiucExampleId) ? uiucExampleId + "-" + crypto.randomUUID() : uiucExampleId;
  const project = createProject(
    structuredClone(uiucExample.input), uiucExample.name[0], "UIUC Hydrosystems drawings (S1.01–S4.03)",
    [...uiucExample.reviewItems], structuredClone(uiucExample.intake), undefined, { id },
  );
  localStorage.setItem(key, project.id);
  localStorage.setItem(signatureKey, signature());
  return project;
}
