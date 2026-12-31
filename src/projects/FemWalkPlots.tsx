import type { FemWalkPredictionRecord, FemWalkReveal, FemWalkingStatus } from "../setup/connector";

const number = (v?: number | null) => v != null && Number.isFinite(v) ? Number(v.toPrecision(4)).toString() : "—";
const percent = (v?: number) => v == null ? "—" : number(100 * v) + "%";
type Series = { xs: number[]; ys: number[] };
type Band = { p5: number[]; p50: number[]; p95: number[] };

function validSeries({ xs, ys }: Series) {
  return xs.length > 0 && ys.length === xs.length && xs.every(Number.isFinite) && ys.every(Number.isFinite);
}

/** Envelopes and spectra have separate measured and predicted time/frequency grids. */
function Plot({ en, title, prediction, measured, low, high, ticks, axis }: {
  en: boolean; title: string; prediction: Series; measured?: Series;
  low?: number[]; high?: number[]; ticks?: string[]; axis: string;
}) {
  const { xs, ys } = prediction;
  const obs = measured && validSeries(measured) ? measured : undefined;
  const band = low && high && validSeries({ xs, ys: low }) && validSeries({ xs, ys: high });
  if (!validSeries(prediction)) return <div className="fem-ext-muted">{title} · {en ? "Missing values" : "数据不完整"}</div>;

  const W = 380, H = 156, x0 = 62, y0 = 15, w = W - x0 - 18, h = H - y0 - 30;
  // Use complete data for the scale even on long records. Avoid spreading large arrays into Math.max.
  const max = (a: number[]) => a.reduce((m, v) => Math.max(m, v), 0);
  const xMax = Math.max(max(xs), max(obs?.xs || [])) || 1;
  const yMax = Math.max(max(ys), max(obs?.ys || []), max(high || [])) || 1;
  const x = (v: number) => x0 + (ticks ? (v + 0.5) / ticks.length : v / xMax) * w;
  const y = (v: number) => y0 + h * (1 - v / yMax);
  const points = (a: number[], b: number[]) => a.map((v, i) => `${x(v).toFixed(2)},${y(b[i]).toFixed(2)}`);
  return (
    <div className="fem-ext-chart-box">
      <strong>{title}</strong>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {[0, 0.5, 1].map(t => <g key={t}>
          <line x1={x0} x2={x0 + w} y1={y(t * yMax)} y2={y(t * yMax)} stroke="var(--line)"/>
          <text x={x0 - 6} y={y(t * yMax) + 4} textAnchor="end">{Number((t * yMax).toPrecision(3))}</text>
        </g>)}
        {ticks ? ticks.map((tick, i) =>
          i % Math.ceil(ticks.length / 5) === 0 && <text key={i} x={x(i)} y={H - 10} textAnchor="middle">
            {tick.length > 8 ? tick.slice(0, 7) + "…" : tick}
          </text>
        ) : [0, 0.25, 0.5, 0.75, 1].map(t =>
          <text key={t} x={x(t * xMax)} y={H - 10} textAnchor="middle">{number(t * xMax)}</text>
        )}
        {ticks ? ticks.map((tick, i) => <g key={i}>
          <title>{tick} · {number(ys[i])} [{number(low?.[i])}–{number(high?.[i])}]{obs && " / " + number(obs.ys[i])}</title>
          {band && <line className="walk-interval" x1={x(i)} x2={x(i)} y1={y(low[i])} y2={y(high[i])}
            strokeWidth={Math.min(16, w / ticks.length * 0.58)}/>}
          <circle cx={x(i)} cy={y(ys[i])} r="3" fill="var(--walk-prediction)"/>
        </g>) : <>
          {band && <polygon className="walk-interval" points={[...points(xs, high), ...points(xs, low).reverse()].join(" ")}/>}
          <polyline points={points(xs, ys).join(" ")} fill="none" stroke="var(--walk-prediction)" strokeWidth="2"/>
        </>}
        {obs && <g className="walk-measured">
          <polyline points={points(obs.xs, obs.ys).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray="5 2"/>
          {ticks && obs.ys.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="4" fill="none" stroke="currentColor" strokeWidth="2"/>)}
        </g>}
      </svg>
      <div className="fem-ext-muted">{axis}</div>
    </div>
  );
}

function Checks({ reveal, en }: { reveal: FemWalkReveal; en: boolean }) {
  const { B1, B2, C1, C2 } = reveal.checks;
  const rows = [
    ["B1", en ? "Spectral peaks" : "主峰频率", B1.pass,
      `${en ? "Max. error" : "最大误差"} ${B1.max_abs_err_pct == null ? "—" : number(B1.max_abs_err_pct) + "%"} · ${en ? "Unmatched" : "未匹配"} ${B1.missing}`],
    ["B2", en ? "Sensor distribution" : "测点响应分布", B2.pass,
      `${en ? "Within tolerance" : "误差在限值内的比例"} ${percent(B2.share_within)}`],
    ["C1", en ? "Amplitude consistency" : "幅值一致性", C1.pass,
      `${en ? "Log scatter" : "对数离散度"} ${number(C1.log_scatter)} · ${en ? "Limit" : "限值"} ${number(C1.limit)}`],
    ["C2", en ? "Absolute amplitude" : "绝对幅值", C2.pass, C2.pass == null
      ? (en ? "Measurement units are unknown." : "实测单位未确认。")
      : `${en ? "RMS within band" : "均方根落在区间内的比例"} ${percent(C2.share_inside)}`],
  ] as const;
  return (
    <div className="fem-ext-list" data-testid={`walk-checks-${reveal.group}`}>
      <strong className="fem-ext-subhead">{reveal.group === "blind"
        ? (en ? "Blind group checks" : "盲组检查结果") : (en ? "Test group checks" : "测试组检查结果")}</strong>
      <div className="walk-checks">
        {rows.map(([key, label, passed, value]) => <div key={key} className="fem-ext-item">
          <div className="fem-ext-item-head">
            <strong>{key} · {label}</strong>
            <span className={`fem-ext-badge ${passed == null ? "" : passed ? "ok" : "warn"}`}>
              {passed == null ? (en ? "Not checked" : "未检查") : passed ? (en ? "Passed" : "通过") : (en ? "Failed" : "未通过")}
            </span>
          </div>
          <span className="fem-ext-muted">{value}</span>
        </div>)}
      </div>
    </div>
  );
}

function RecordPlots({ en, record, sensors, reveal }: {
  en: boolean; record: FemWalkPredictionRecord; sensors: string[]; reveal: FemWalkReveal | null;
}) {
  const { rms, peak, file, fp_hz } = record;
  const row = reveal?.records.find(r => r.file === file);
  const index = sensors.map((_, i) => i);
  const named = (values: number[]) => sensors.map(s => values[reveal!.sensors.indexOf(s)]);
  const axes = en ? "Sensor · in/s²" : "测点 · in/s²";
  const cell = (b: Band, i: number) => `${number(b.p50[i])} [${number(b.p5[i])} – ${number(b.p95[i])}]`;
  const absolute = row && reveal?.checks.C2.units === "in/s^2" ? row : undefined;
  return <article className="fem-ext-item walk-record">
    <div className="fem-ext-item-head">
      <strong>{file}</strong>
      <span className="fem-ext-muted">{record.group === "blind" ? (en ? "Blind" : "盲组") : (en ? "Test" : "测试组")}
        {" · "}{en ? "Step frequency" : "步频"} {number(fp_hz)} Hz</span>
    </div>
    {row && !absolute && <span className="fem-ext-muted">{en ? "Measurement units are unknown. Overlay unavailable." : "实测单位未确认，不能叠加实测曲线。"}</span>}
    <div className="fem-ext-row walk-legend">
      <span>{en ? "Predicted median" : "预测中位数"}</span>
      <span>{en ? "5–95% interval (except spectrum)" : "5–95% 区间（频谱除外）"}</span>
      {absolute && <span>{en ? "Measured" : "实测"}</span>}
    </div>
    <div className="fem-ext-charts">
      {rms && <Plot en={en} title={en ? "RMS" : "均方根（RMS）"} prediction={{ xs: index, ys: rms.p50 }}
        measured={absolute && { xs: index, ys: named(absolute.rms_meas) }} ticks={sensors} axis={axes} low={rms.p5} high={rms.p95}/>}
      {peak && <Plot en={en} title={en ? "Peak" : "峰值"} prediction={{ xs: index, ys: peak.p50 }}
        measured={absolute && { xs: index, ys: named(absolute.peak_meas) }} ticks={sensors} axis={axes} low={peak.p5} high={peak.p95}/>}
      {record.env_t && record.env_p50 && <Plot en={en} title={`${en ? "Running RMS envelope" : "滑动均方根包络"} · ${record.env_sensor}`}
        prediction={{ xs: record.env_t, ys: record.env_p50 }} low={record.env_p5} high={record.env_p95}
        measured={absolute && { xs: absolute.env_t, ys: absolute.env_meas }} axis={en ? "Time (s) · in/s²" : "时间（s）· in/s²"}/>}
      {record.psd_f && record.psd_p50 && <Plot en={en} title={en ? "Power spectrum (PSD)" : "功率谱密度（PSD）"}
        prediction={{ xs: record.psd_f, ys: record.psd_p50 }}
        measured={absolute && { xs: absolute.psd_f, ys: absolute.psd_meas }} axis={en ? "Frequency (Hz) · (in/s²)²/Hz" : "频率（Hz）· (in/s²)²/Hz"}/>}
    </div>
    {rms && peak && <details>
      <summary>{en ? "Values by sensor (in/s²)" : "查看各测点数值（in/s²）"}</summary>
      <div className="fem-ext-table-wrap"><table className="fem-ext-table">
        <thead><tr>
          <th>{en ? "Sensor" : "测点"}</th>
          <th>{en ? "RMS [5–95%]" : "预测均方根 [5–95%]"}</th>
          {absolute && <th>{en ? "Measured RMS" : "实测均方根"}</th>}
          <th>{en ? "Peak [5–95%]" : "预测峰值 [5–95%]"}</th>
          {absolute && <th>{en ? "Measured peak" : "实测峰值"}</th>}
        </tr></thead>
        <tbody>{sensors.map((sensor, i) => <tr key={sensor}>
          <td>{sensor}</td><td>{cell(rms, i)}</td>
          {absolute && <td>{number(absolute.rms_meas[reveal!.sensors.indexOf(sensor)])}</td>}
          <td>{cell(peak, i)}</td>
          {absolute && <td>{number(absolute.peak_meas[reveal!.sensors.indexOf(sensor)])}</td>}
        </tr>)}</tbody>
      </table></div>
    </details>}
  </article>;
}

export default function FemWalkPlots({ status, en }: { status: FemWalkingStatus; en: boolean }) {
  const { prediction, testReveal, blindReveal } = status;
  if (!prediction) return null;
  return <>
    {testReveal && <Checks reveal={testReveal} en={en}/>}
    {prediction.blindRevealed && blindReveal && <Checks reveal={blindReveal} en={en}/>}
    {prediction.records.map(pr => pr.hidden || (pr.group === "blind" && !prediction.blindRevealed)
      ? <div key={pr.file} className="fem-ext-item">
          <strong>{pr.file}</strong>
          <span className="fem-ext-muted">{en ? "Blind prediction hidden until reveal." : "盲组预测结果在揭示前保持隐藏。"}</span>
        </div>
      : <RecordPlots key={pr.file} en={en} record={pr} sensors={prediction.sensors}
          reveal={pr.group === "blind" ? blindReveal : testReveal}/>)}
  </>;
}
