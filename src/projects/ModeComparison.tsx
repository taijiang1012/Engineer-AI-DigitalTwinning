import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import WorkbenchHeader from "../design/WorkbenchHeader";
import { useLanguage } from "../design/Language";
import { compareModes, measurementSchema, modeLabels, simulationSchema, type Measurements, type Simulation } from "./modalCalibration";

type Named<T> = { name: string; data: T };
type Inputs = { measured?: Named<Measurements>; initial?: Named<Simulation>; revised?: Named<Simulation> };
type Slot = keyof Inputs;

export function example() {
  const sensorNames = ["L1","R1","L2","R2","L3","R3","L4","R4"];
  const modes = modeLabels.map((label,i) => ({
    label, frequency_Hz: [1.1,2.5,4.1,1.7,3.4,5.2][i],
    sensors: sensorNames.map((name,j) => ({ name, value: Math.sin((i%3+1)*(1+Math.floor(j/2))*Math.PI/5)*(i>=3 && j%2 ? -1 : 1) })),
  }));
  function variant(revised: boolean) {
    return { sensorNames, modes: modes.map((m,i) => ({
      mode: i+1, frequencyHz: m.frequency_Hz*(revised ? 1.015+i*.008 : 1.1+i*.018),
      values: m.sensors.map((s,j) => s.value+(revised ? .05 : .32)*Math.sin(j+1)),
      sensorParticipation: .5, deckSymmetry: i<3 ? 1 : 0,
    })) };
  }
  return { measured:{name:"demo-reference",data:{modes}}, initial:{name:"demo-R0",data:variant(false)}, revised:{name:"demo-R1",data:variant(true)} };
}

export function ComparisonCharts({ measured, initial, revised, labels }: Inputs & {labels?:[string,string]}) {
  const { locale } = useLanguage();
  const tr = (zh:string,en:string) => locale==="en"?en:zh;
  const [label,setLabel] = useState<typeof modeLabels[number]>("V1");
  const base = useMemo(()=>measured && initial && compareModes(measured.data,initial.data),[measured?.data,initial?.data]);
  const updated = useMemo(()=>measured && revised && compareModes(measured.data,revised.data),[measured?.data,revised?.data]);
  if (!measured || !initial || !revised || !base || !updated) return null;
  const names = [tr("实测","Measured"),...(labels ?? [tr("初版","Initial"),tr("校准版","Revised")])];
  const ref = measured.data.modes.find(m=>m.label===label)!;
  const rows = [base,updated].map(report=>report.matches.find(row=>row.label===label));
  const simulations = [initial,revised];
  const vectors = [ref.sensors.map(s=>s.value),...rows.map((row,i)=>{
    const sim=simulations[i].data;
    const mode=sim.modes.find(m=>m.mode===row?.mode);
    return mode && ref.sensors.map(s=>mode.values[sim.sensorNames.indexOf(s.name)]);
  })];
  const aligned=vectors.map(values=>{
    if(!values) return undefined;
    const peak=Math.max(...values.map(Math.abs));
    const sign=values.reduce((sum,v,i)=>sum+(v/peak)*ref.sensors[i].value,0)<0?-1:1;
    return values.map(v=>v/peak*sign);
  });
  const x=(i:number)=>12+i*576/(ref.sensors.length-1);
  return <section className="mode-chart">
    <label>{tr("选择目标模态","Target mode")} <select value={label} onChange={e=>setLabel(e.target.value as typeof label)}>{modeLabels.map(k=><option key={k}>{k}</option>)}</select></label>
    <h3>{tr("六阶频率误差","Frequency errors across six modes")}</h3>
    <p>{tr("选择一阶查看下方振型。频率绝对误差小于 5% 且 MAC 大于 0.8 时达标。","Select a mode to inspect its shape. Passing requires absolute frequency error below 5% and MAC above 0.8.")}</p>
    <div className="mode-overview">{modeLabels.map(target => {
      const matches=[base,updated].map(r=>r.matches.find(m=>m.label===target));
      return <button type="button" key={target} aria-pressed={label===target} onClick={()=>setLabel(target)}>
        <strong>{target}</strong>{matches.map((m,i)=><small key={i}>{names[i+1]} {m ? (m.relativeError*100).toFixed(1)+"%" : "—"}</small>)}
      </button>;
    })}</div>
    <p>{tr("测点振型叠加 · 按测点名称对齐，统一方向并按峰值归一化","Sensor mode shapes · aligned by channel name and sign, normalized to unit peak")}</p>
    <svg viewBox="0 0 600 150" role="img" aria-label={tr("三组测点振型对比","Comparison of three sensor mode shapes")}>
      <path d="M12 75 H588" stroke="currentColor" opacity=".3"/>
      {aligned.map((v,i)=>v && <polyline key={i} fill="none" stroke={["#8192a5","#b47636","#468fa3"][i]} strokeWidth="3" strokeDasharray={["2 4","8 4",undefined][i]} points={v.map((n,j)=>x(j)+","+(75-60*n)).join(" ")}/>)}
    </svg>
    <div className="mode-legend">{names.map((n,i)=><span key={n}><i style={{borderColor:["#8192a5","#b47636","#468fa3"][i],borderStyle:["dotted","dashed","solid"][i]}}/>{n}</span>)}</div>
    <div className="pr-modal-table"><table><thead><tr>{[tr("版本","Version"),"Hz",tr("频率误差","Frequency error"),"MAC",tr("判定","Criteria")].map(n=><th key={n}>{n}</th>)}</tr></thead><tbody>
      <tr><th>{names[0]}</th><td>{ref.frequency_Hz.toFixed(3)}</td><td>—</td><td>—</td><td>—</td></tr>
      {rows.map((r,i)=><tr key={i}><th>{names[i+1]}</th>{r?<><td>{r.calculatedHz.toFixed(3)}</td><td>{(100*r.relativeError).toFixed(2)}%</td><td>{r.mac.toFixed(3)}</td><td>{r.passes?tr("达标","Pass"):tr("未达标","Outside limits")}</td></>:<td colSpan={4}>{[base,updated][i].state==="mapping-mismatch"?tr("测点不匹配","Channel mismatch"):tr("没有可配对振型","No eligible mode")}</td>}</tr>)}
    </tbody></table></div>
    <details><summary>{tr("逐测点查看归一化振幅","Inspect normalized sensor values")}</summary><div className="pr-modal-table"><table><thead><tr><th>{tr("测点","Channel")}</th>{names.map(n=><th key={n}>{n}</th>)}</tr></thead><tbody>{ref.sensors.map((s,i)=><tr key={s.name}><th>{s.name}</th>{aligned.map((v,j)=><td key={j}>{v?.[i].toFixed(3)??"—"}</td>)}</tr>)}</tbody></table></div></details>
  </section>;
}

export default function ModeComparison() {
  const {locale}=useLanguage();
  const tr=(zh:string,en:string)=>locale==="en"?en:zh;
  const [inputs,setInputs]=useState<Inputs>({});
  const [demo,setDemo]=useState(false);
  const [error,setError]=useState("");
  const revisions=useRef({measured:0,initial:0,revised:0});
  const slots:Slot[]=["measured","initial","revised"];
  async function load(slot:Slot,file:File) {
    const rev=++revisions.current[slot];
    setError("");
    if(demo){setInputs({});setDemo(false);}
    setInputs(old=>({...old,[slot]:undefined}));
    try{
      if(file.size>20_000_000) throw Error();
      const raw=JSON.parse((await file.text()).replace(/^\uFEFF/,""));
      const data=slot==="measured"?measurementSchema.parse(raw):simulationSchema.parse(raw);
      if(rev===revisions.current[slot])setInputs(old=>({...old,[slot]:{name:file.name,data}}));
    }catch{if(rev===revisions.current[slot])setError(file.name);}
  }
  return <div className="pr-app"><WorkbenchHeader/><main className="pr-main wb-container">
    <Link to="/projects">{tr("返回工程任务","Back to projects")}</Link>
    <h1>{tr("初版与校准版对比","Initial and calibrated model comparison")}</h1>
    <p>{tr("选择同一工程的实测模态 JSON 和两个版本的 modes.json，按六个目标模态比较。","Choose measured modes and two modes.json files from the same project to compare six target modes.")}</p>
    <section className="pr-start-card comparison-inputs">
    {slots.map((slot,i)=><label className="pr-name-label" key={slot}>{[tr("实测参考","Measured reference"),tr("初版模型","Initial model"),tr("校准后模型","Revised model")][i]}<input type="file" accept=".json,application/json" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void load(slot,f);}}/><small>{inputs[slot]?.name}</small></label>)}
    <button className="pr-secondary" onClick={()=>{slots.forEach(s=>revisions.current[s]++);setInputs(example());setDemo(true);setError("");}}>{tr("查看合成对比示例","Explore synthetic comparison")}</button>
    {demo&&<p role="status">{tr("合成示例数据，仅演示比较方法。","Synthetic data for demonstrating the comparison.")}</p>}
    {error&&<p role="alert">{tr("无法读取文件，请检查 JSON 格式和测点。","Could not read the file. Check its JSON structure and channels.")} {error}</p>}
    </section><ComparisonCharts {...inputs}/></main></div>;
}
