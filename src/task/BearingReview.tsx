import { useLanguage } from "../design/Language";
import { bearingContacts } from "../modeling/bearingContacts";
import type { ModelComponent } from "../modeling/engine";

export default function BearingReview({ bearing, components, choose, blocked }: {
  bearing: ModelComponent; components: ModelComponent[]; choose: (id: string) => void; blocked: boolean;
}) {
  const en = useLanguage().locale === "en";
  const contacts = bearingContacts(components, bearing);
  const describe = (gap: number) => {
    if (Math.abs(gap) < 1e-8) return en ? "Flush" : "齐平";
    const mm = Math.abs(gap) * 1000;
    const value = mm < 0.01 ? "<0.01" : Number(mm.toFixed(2));
    return (gap > 0 ? en ? "Gap " : "间隙 " : en ? "Overlap " : "嵌入 ") + value + " mm";
  };
  return <section className="tw-bearing-review">
    <strong>{bearing.id} · {en ? "Bearing alignment" : "支座对位"}</strong>
    {(["above", "below"] as const).map(side => <div key={side}>
      <span>{side === "above" ? en ? "Above" : "上方" : en ? "Below" : "下方"}</span>
      {contacts[side].length ? contacts[side].map(({ id, gap }) =>
        <button type="button" className="tw-secondary" key={id} disabled={blocked} onClick={() => choose(id)}>
          <code>{id}</code>{describe(gap)}
        </button>) : (en ? "No overlapping footprint found" : "未找到平面投影重叠的构件")}
    </div>)}
    <small>{en ? "Nearest faces in the applied model. Verify contact and restraints separately." : "按已应用模型的最近表面计算。接触关系和约束需另行核对。"}</small>
  </section>;
}
