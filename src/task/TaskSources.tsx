import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, FileText } from "lucide-react";
import { useLanguage } from "../design/Language";
import type { ModelSession } from "../modeling/engine";
import { modelSheet, type ChecklistItem, type SheetCell, type SheetRow, type SourceTag } from "../modeling/modelSheet";
import { resolveProjectTaskNameById } from "../projects/femPdf";
import type { Intake } from "../projects/intake";
import BlockTabs, { usePick, type Pair } from "./BlockTabs";
import SourceSummary from "./SourceSummary";
import { formatSourceList } from "./format";

type Block = "checklist" | "sources" | "sheet" | "gaps";
const fieldsOf = ["position", "section", "material", "mass"] as const;
type Field = typeof fieldsOf[number];

export const tagLabels: Record<SourceTag, Pair> = {
  given: ["资料给出", "Given"],
  convention: ["按约定", "Convention"],
  estimated: ["框架估算", "Estimated"],
  missing: ["缺失", "Missing"],
};
const fieldLabels: Record<Field, Pair> = {
  position: ["位置", "Position"], section: ["截面", "Section"], material: ["材料", "Material"], mass: ["质量", "Mass"],
};
const statusLabels: Record<ChecklistItem["status"], Pair> = {
  complete: ["齐全", "Complete"], estimated: ["含框架估计", "Includes estimates"],
  missing: ["有缺失", "Missing"], na: ["不适用", "N/A"],
};

export function TagChip({ cell }: { cell: SheetCell }) {
  const pick = usePick();
  const label = pick(tagLabels[cell.tag]);
  const ref = formatSourceList(cell.ref, "; ");
  return <span className={"tw-tag tw-tag-" + cell.tag} tabIndex={ref ? 0 : undefined}
    data-ref={ref || undefined} title={ref || undefined} aria-label={ref ? label + " · " + ref : label}>{label}</span>;
}

function IdButton({ id, onChoose, blocked }: { id: string; onChoose: (id: string) => void; blocked: boolean }) {
  return <button type="button" className="tw-id" disabled={blocked} onClick={() => onChoose(id)}>{id}</button>;
}

export default function TaskSources({ session, intake, onChoose, blocked }: {
  session: ModelSession; intake?: Intake; onChoose: (id: string) => void; blocked: boolean;
}) {
  const { t } = useLanguage();
  const pick = usePick();
  const taskName = useMemo(() => resolveProjectTaskNameById(session.bridgeId), [session.bridgeId]);
  const sheet = useMemo(() => modelSheet(session, intake), [session, intake]);
  const dedupedSources = useMemo(() => {
    const merged = new Map<string, number>();
    for (const source of sheet.sources) {
      const cleaned = formatSourceList(source.name, "; ") || source.name;
      merged.set(cleaned, (merged.get(cleaned) ?? 0) + source.count);
    }
    return [...merged].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [sheet.sources]);
  const gaps = useMemo(() => {
    const list: { row: SheetRow; field: Field; cell: SheetCell }[] = [];
    for (const tag of ["missing", "estimated"] as const)
      for (const row of sheet.rows) for (const field of fieldsOf)
        if (row[field].tag === tag) list.push({ row, field, cell: row[field] });
    return list;
  }, [sheet]);
  const missing = gaps.filter(g => g.cell.tag === "missing").length;
  const [block, setBlock] = useState<Block>(missing ? "gaps" : "checklist");
  const [open, setOpen] = useState<string>();
  const totals = useMemo(() => {
    const count: Record<SourceTag, number> = { given: 0, convention: 0, estimated: 0, missing: 0 };
    for (const row of sheet.rows) for (const field of fieldsOf) count[row[field].tag]++;
    return count;
  }, [sheet]);
  return <section className="tw-sources" aria-label={pick(["资料", "Sources"])}>
    <BlockTabs label={pick(["资料页分块", "Sources blocks"])} active={block} onChange={setBlock} blocks={[
      { key: "checklist", title: ["信息检查清单", "Checklist"] },
      { key: "sources", title: ["读了哪些资料", "Sources read"], count: dedupedSources.length },
      { key: "sheet", title: ["各构件的资料信息", "Per component"], count: sheet.rows.length },
      { key: "gaps", title: ["缺失和估计", "Missing and estimated"], count: gaps.length, alert: missing > 0 },
    ]}/>
    {block === "checklist" && <div className="tw-panel">
      <p className="tw-panel-intro">{pick(["每座结构都检查同一组项目。点一项，看它涉及哪些构件。", "The same checks for every structure. Open a row to see its components."])}</p>
      <p className="tw-tag-totals">{(Object.keys(totals) as SourceTag[]).map(tag =>
        <span key={tag}><TagChip cell={{ tag }}/> {totals[tag]}</span>)}</p>
      <ul className="tw-checklist">
        {sheet.checklist.map(item => {
          const expanded = open === item.key;
          return <li key={item.key} className={"status-" + item.status}>
            <button type="button" aria-expanded={expanded} onClick={() => setOpen(expanded ? undefined : item.key)}>
              {expanded ? <ChevronDown size={15}/> : <ChevronRight size={15}/>}
              <strong>{pick(item.title)}</strong>
              <span className={"tw-status-chip " + item.status}>{pick(statusLabels[item.status])}</span>
              <small>{item.componentIds.length} {pick(["个构件", item.componentIds.length === 1 ? "component" : "components"])}</small>
            </button>
            <p>{pick(item.detail)}</p>
            {expanded && <div className="tw-id-list">{item.componentIds.length
              ? item.componentIds.map(id => <IdButton key={id} id={id} onChoose={onChoose} blocked={blocked}/>)
              : <span>{pick(["没有对应构件。", "No components."])}</span>}</div>}
          </li>;
        })}
      </ul>
    </div>}
    {block === "sources" && <div className="tw-panel">
      {dedupedSources.length ? <ul className="tw-source-list">{dedupedSources.map(source =>
        <li key={source.name}><FileText size={16}/><SourceSummary text={t(source.name)} taskName={taskName} max={3}/><small>{source.count} {pick(["项信息", source.count === 1 ? "item" : "items"])}</small></li>)}</ul>
        : <p className="tw-panel-intro">{pick(["还没有读到任何资料。", "No sources read yet."])}</p>}
    </div>}
    {block === "sheet" && <div className="tw-panel">
      <p className="tw-panel-intro">{pick(["每格标明信息来源；悬停或聚焦查看出处。点编号到模型页。", "Each cell shows where the value came from; hover or focus for the reference. Click an ID to open it on the model page."])}</p>
      <div className="tw-sheet-scroll"><table className="tw-sheet">
        <thead><tr><th scope="col">{pick(["构件", "Component"])}</th>{fieldsOf.map(f => <th key={f} scope="col">{pick(fieldLabels[f])}</th>)}</tr></thead>
        <tbody>{sheet.rows.map(row => <tr key={row.id}>
          <th scope="row"><span><IdButton id={row.id} onChoose={onChoose} blocked={blocked}/><small>{t(row.name)}</small></span></th>
          {fieldsOf.map(f => <td key={f}><TagChip cell={row[f]}/></td>)}
        </tr>)}</tbody>
      </table></div>
    </div>}
    {block === "gaps" && <div className="tw-panel">
      {gaps.length ? <ul className="tw-gaps">{gaps.map(({ row, field, cell }) =>
        <li key={row.id + field} className={cell.tag}>
          <TagChip cell={cell}/><IdButton id={row.id} onChoose={onChoose} blocked={blocked}/>
          <span>{t(row.name)} · {pick(fieldLabels[field])}</span>
          {cell.ref && <small><SourceSummary text={cell.ref} taskName={taskName} max={3}/></small>}
        </li>)}</ul>
        : <p className="tw-panel-intro">{pick(["没有缺失或估计的信息。", "Nothing is missing or estimated."])}</p>}
    </div>}
  </section>;
}
