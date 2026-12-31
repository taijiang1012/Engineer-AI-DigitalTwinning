import { useState } from "react";
import { BookOpen } from "lucide-react";
import { useLanguage } from "../design/Language";
import "./femDialogue.css";

export type GlossaryTermId = "frequency" | "mode_shape" | "mac" | "torsion" | "support_uplift";

type TermDef = {
  id: GlossaryTermId;
  zh: string;
  en: string;
  descZh: string;
  descEn: string;
};

export const GLOSSARY_TERMS: TermDef[] = [
  {
    id: "frequency",
    zh: "频率",
    en: "Frequency",
    descZh: "结构每秒自由振动的次数（单位：Hz）。第一阶频率通常最低，刚度越大或质量越小，频率越高。",
    descEn: "Number of free vibration cycles per second (Hz). Stiffer or lighter structures vibrate at higher frequencies.",
  },
  {
    id: "mode_shape",
    zh: "振型",
    en: "Mode Shape",
    descZh: "结构在某一固有频率下各点相对位移的形态（如一阶竖弯呈半个正弦波，二阶呈 S 形反对称波）。",
    descEn: "Relative deflection pattern of the structure at a given natural frequency (e.g., half-wave vs. S-shape).",
  },
  {
    id: "mac",
    zh: "MAC 相似度",
    en: "MAC",
    descZh: "衡量实测振型与计算振型向量方向的相似程度，取值 0 到 1。越接近 1 表示两种振型形状越一致。",
    descEn: "Modal Assurance Criterion measuring directional similarity between measured and calculated mode shapes (0 to 1).",
  },
  {
    id: "torsion",
    zh: "扭转",
    en: "Torsion",
    descZh: "桥面绕顺桥向纵轴发生的左右反向倾斜转动。左右两侧测点相位相反时，通常表现为扭转模态。",
    descEn: "Twisting rotation of the deck around the longitudinal axis. Opposite-phase motion across deck edges indicates torsion.",
  },
  {
    id: "support_uplift",
    zh: "支座受拉",
    en: "Support Uplift",
    descZh: "自重工况下支座反力指向下方（出现拉力而非压力），通常提示模型约束或荷载布置存在异常。",
    descEn: "Downward tensile reaction at a bearing under dead load, typically indicating abnormal restraint or load distribution.",
  },
];

function TermSvg({ id, en }: { id: GlossaryTermId; en: boolean }) {
  if (id === "frequency") {
    return (
      <svg className="fd-glossary-svg" viewBox="0 0 360 120" role="img" aria-label={en ? "Frequency diagram" : "频率示意图"}>
        <line x1="24" y1="64" x2="336" y2="64" stroke="currentColor" strokeOpacity="0.3" strokeDasharray="4 4" />
        <path d="M24 64 Q64 16 104 64 T184 64 T264 64 T336 64" fill="none" stroke="var(--accent)" strokeWidth="2.5" />
        <line x1="24" y1="98" x2="184" y2="98" stroke="#d97706" strokeWidth="1.8" />
        <line x1="24" y1="92" x2="24" y2="104" stroke="#d97706" strokeWidth="1.8" />
        <line x1="184" y1="92" x2="184" y2="104" stroke="#d97706" strokeWidth="1.8" />
        <text x="104" y="113" textAnchor="middle" fontSize="11" fill="currentColor">
          {en ? "Period T = 1 / f (s)" : "周期 T = 1 / f（秒）"}
        </text>
        <text x="342" y="24" textAnchor="end" fontSize="11" fill="var(--accent)" fontWeight="600">
          {en ? "f = cycles / s (Hz)" : "f = 每秒振动次数 (Hz)"}
        </text>
      </svg>
    );
  }
  if (id === "mode_shape") {
    return (
      <svg className="fd-glossary-svg" viewBox="0 0 360 130" role="img" aria-label={en ? "Mode shape diagram" : "振型示意图"}>
        <line x1="28" y1="45" x2="332" y2="45" stroke="currentColor" strokeOpacity="0.35" strokeDasharray="4 4" />
        <path d="M28 45 Q180 4 332 45" fill="none" stroke="var(--accent)" strokeWidth="2.5" />
        <circle cx="28" cy="45" r="4" fill="currentColor" />
        <circle cx="332" cy="45" r="4" fill="currentColor" />
        <text x="180" y="18" textAnchor="middle" fontSize="11" fill="var(--accent)" fontWeight="600">
          {en ? "1st bending (half-wave)" : "一阶竖弯（半波）"}
        </text>
        <line x1="28" y1="98" x2="332" y2="98" stroke="currentColor" strokeOpacity="0.35" strokeDasharray="4 4" />
        <path d="M28 98 Q104 62 180 98 T332 98" fill="none" stroke="#0d9488" strokeWidth="2.5" />
        <circle cx="28" cy="98" r="4" fill="currentColor" />
        <circle cx="332" cy="98" r="4" fill="currentColor" />
        <text x="180" y="122" textAnchor="middle" fontSize="11" fill="#0d9488" fontWeight="600">
          {en ? "2nd bending (S-shape)" : "二阶竖弯（S 形反对称）"}
        </text>
      </svg>
    );
  }
  if (id === "mac") {
    return (
      <svg className="fd-glossary-svg" viewBox="0 0 360 120" role="img" aria-label={en ? "MAC diagram" : "MAC 示意图"}>
        <rect x="24" y="20" width="90" height="80" fill="none" stroke="currentColor" strokeOpacity="0.2" />
        <line x1="34" y1="88" x2="100" y2="34" stroke="var(--accent)" strokeWidth="2.5" />
        <line x1="34" y1="88" x2="104" y2="40" stroke="#16a34a" strokeWidth="2.2" strokeDasharray="4 3" />
        <text x="69" y="113" textAnchor="middle" fontSize="11" fill="#16a34a" fontWeight="600">
          {en ? "MAC ≈ 0.98 (match)" : "MAC ≈ 0.98（一致）"}
        </text>
        <rect x="236" y="20" width="90" height="80" fill="none" stroke="currentColor" strokeOpacity="0.2" />
        <line x1="250" y1="88" x2="310" y2="88" stroke="var(--accent)" strokeWidth="2.5" />
        <line x1="250" y1="88" x2="250" y2="30" stroke="#dc2626" strokeWidth="2.2" strokeDasharray="4 3" />
        <text x="281" y="113" textAnchor="middle" fontSize="11" fill="#dc2626" fontWeight="600">
          {en ? "MAC ≈ 0.00 (orthogonal)" : "MAC ≈ 0.00（正交）"}
        </text>
        <text x="176" y="62" textAnchor="middle" fontSize="11" fill="currentColor" opacity="0.7">
          {en ? "0 → 1" : "相似度 0 → 1"}
        </text>
      </svg>
    );
  }
  if (id === "torsion") {
    return (
      <svg className="fd-glossary-svg" viewBox="0 0 360 120" role="img" aria-label={en ? "Torsion diagram" : "扭转示意图"}>
        <line x1="70" y1="60" x2="290" y2="60" stroke="currentColor" strokeOpacity="0.3" strokeDasharray="4 4" />
        <line x1="90" y1="82" x2="270" y2="38" stroke="var(--accent)" strokeWidth="6" strokeLinecap="round" />
        <circle cx="180" cy="60" r="5" fill="#d97706" />
        <path d="M84 72 L84 44" stroke="#dc2626" strokeWidth="2" markerEnd="url(#t-arrow-up)" />
        <path d="M276 48 L276 76" stroke="#dc2626" strokeWidth="2" />
        <text x="78" y="34" textAnchor="middle" fontSize="11" fill="#dc2626">{en ? "Down / Up" : "一侧抬升"}</text>
        <text x="282" y="94" textAnchor="middle" fontSize="11" fill="#dc2626">{en ? "Opposite" : "另一侧下沉"}</text>
        <text x="180" y="112" textAnchor="middle" fontSize="11" fill="currentColor">
          {en ? "Cross-section twisting about bridge axis" : "横断面绕纵轴扭转"}
        </text>
      </svg>
    );
  }
  return (
    <svg className="fd-glossary-svg" viewBox="0 0 360 120" role="img" aria-label={en ? "Support uplift diagram" : "支座受拉示意图"}>
      <rect x="44" y="42" width="272" height="14" rx="3" fill="var(--accent)" fillOpacity="0.2" stroke="var(--accent)" strokeWidth="2" />
      <polygon points="80,56 68,82 92,82" fill="none" stroke="currentColor" strokeWidth="2" />
      <line x1="60" y1="82" x2="100" y2="82" stroke="currentColor" strokeWidth="2" />
      <line x1="80" y1="106" x2="80" y2="84" stroke="#16a34a" strokeWidth="2.5" />
      <text x="80" y="116" textAnchor="middle" fontSize="10.5" fill="#16a34a" fontWeight="600">
        {en ? "Compression (normal)" : "受压（正常）"}
      </text>
      <polygon points="280,56 268,82 292,82" fill="none" stroke="#dc2626" strokeWidth="2" />
      <line x1="260" y1="82" x2="300" y2="82" stroke="#dc2626" strokeWidth="2" />
      <line x1="280" y1="84" x2="280" y2="106" stroke="#dc2626" strokeWidth="2.5" />
      <text x="280" y="116" textAnchor="middle" fontSize="10.5" fill="#dc2626" fontWeight="600">
        {en ? "Tension / uplift (check!)" : "受拉脱空（需排查）"}
      </text>
      <text x="180" y="28" textAnchor="middle" fontSize="11" fill="currentColor">
        {en ? "Dead-load support reaction direction" : "自重工况下支座反力方向"}
      </text>
    </svg>
  );
}

export function FemGlossaryView({ initialTerm }: { initialTerm?: GlossaryTermId }) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const [selected, setSelected] = useState<GlossaryTermId>(initialTerm ?? "frequency");
  const term = GLOSSARY_TERMS.find((t) => t.id === selected) ?? GLOSSARY_TERMS[0];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="fd-shortcuts" role="tablist" aria-label={en ? "Glossary terms" : "术语列表"}>
        {GLOSSARY_TERMS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={selected === item.id}
            className={`fd-chip ${selected === item.id ? "is-active" : ""}`}
            onClick={() => setSelected(item.id)}
          >
            {en ? item.en : item.zh}
          </button>
        ))}
      </div>
      <article className="fd-glossary-card">
        <h4>{en ? `${term.en} · ${term.zh}` : `${term.zh} · ${term.en}`}</h4>
        <TermSvg id={term.id} en={en} />
        <p>{en ? term.descEn : term.descZh}</p>
      </article>
    </div>
  );
}

export function GlossaryChip({ termId, onOpen }: { termId: GlossaryTermId; onOpen: (id: GlossaryTermId) => void }) {
  const { locale } = useLanguage();
  const en = locale === "en";
  const def = GLOSSARY_TERMS.find((t) => t.id === termId);
  if (!def) return null;
  return (
    <button
      type="button"
      className="fd-chip"
      onClick={() => onOpen(termId)}
      title={en ? `Explain ${def.en}` : `查看“${def.zh}”图解`}
    >
      <BookOpen size={11} aria-hidden="true" />
      {en ? def.en : def.zh}
    </button>
  );
}
