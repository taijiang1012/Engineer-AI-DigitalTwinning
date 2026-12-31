import { ComparisonCharts } from "./ModeComparison";
import { useMemo, useRef, useState } from "react";
import { useLanguage } from "../design/Language";
import { modeLabels, measurementSchema, simulationSchema, compareModes } from "./modalCalibration";
import type { Measurements, Simulation } from "./modalCalibration";

export function saveArtifact(name: string, content: string, mime = "text/plain") {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function Calibration({ solution, jobId, mappingNote, onData, previous, decisions, hidden, loadFromConnector }: {
  hidden: boolean;
  loadFromConnector?: () => Promise<{ name: string; content: string }>;
  solution?: Simulation;
  jobId?: string;
  mappingNote: string;
  onData: (value: Measurements | undefined) => void;
  previous?: { id: string; solution: Simulation };
  decisions?: Record<string, unknown>;
}) {
  const { locale } = useLanguage();
  const copy = (zh: string, en: string) => locale === "en" ? en : zh;
  const [measurement, setMeasurement] = useState<{ data: Measurements; name: string }>();
  const [error, setError] = useState("");
  const [imported, setImported] = useState<{ solution: Simulation; name: string }>();
  const [importError, setImportError] = useState(false);
  const [pastedMeasurement, setPastedMeasurement] = useState("");
  const [loadingMeasured, setLoadingMeasured] = useState(false);
  const measurementRevision = useRef(0);
  const simulationRevision = useRef(0);
  const [baseline, setBaseline] = useState<{ name:string; data:Simulation }>();
  const current = solution ?? imported?.solution;
  const report = useMemo(() => current && measurement ? compareModes(measurement.data, current) : undefined, [measurement, current]);
  const before = useMemo(() => previous && measurement ? compareModes(measurement.data, previous.solution) : undefined, [previous, measurement]);
  const passed = report?.matches.filter((row) => row.passes).length ?? 0;

  async function readMeasurement(name: string, content: Promise<string>) {
    const revision = ++measurementRevision.current;
    setError("");
    setMeasurement(undefined);
    onData(undefined);
    try {
      const text = await content;
      const value = measurementSchema.parse(JSON.parse(text.replace(/^\uFEFF/, "")));
      if (revision !== measurementRevision.current) return;
      setMeasurement({ data: value, name });
      onData(value);
    } catch {
      if (revision === measurementRevision.current) setError("invalid");
    }
  }

  async function readSimulation(file: File) {
    const revision = ++simulationRevision.current;
    setImported(undefined);
    setImportError(false);
    try {
      if (file.size > 20_000_000) throw new Error();
      const data = simulationSchema.parse(JSON.parse((await file.text()).replace(/^\uFEFF/, "")));
      if (revision === simulationRevision.current) setImported({ solution: data, name: file.name });
    } catch {
      if (revision === simulationRevision.current) setImportError(true);
    }
  }

  const percent = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" });
  const decimal = new Intl.NumberFormat(locale, { maximumFractionDigits: 4 });
  return <section hidden={hidden} className="pr-calibration" aria-label={copy("模态校准", "Modal calibration")}>
    <h3>{copy("模态校准", "Modal calibration")}</h3>
    <p>{copy("上传包含 V1–V3、T1–T3 实测频率及具名测点振型的 JSON。每阶频率绝对误差须小于 5%，MAC 须大于 0.8。", "Load measured frequencies and named sensor mode shapes for V1–V3 and T1–T3. Each pair needs an absolute frequency error below 5% and MAC above 0.8.")}</p>
    <label className="pr-name-label">{copy("实测模态 JSON", "Measured modes JSON")}
      <input type="file" accept=".json,application/json" onChange={(event) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (!file) return;
        const content = file.size <= 2_000_000 ? file.text() : Promise.reject(new Error());
        void readMeasurement(file.name, content).finally(() => {
          if (input.files?.[0] === file) input.value = "";
        });
      }}/>
    </label>
    {loadFromConnector && <button className="pr-secondary" disabled={loadingMeasured} onClick={async () => {
      setLoadingMeasured(true);
      try {
        const file = await loadFromConnector();
        await readMeasurement(file.name, Promise.resolve(file.content));
      } catch {
        setError("invalid");
      } finally {
        setLoadingMeasured(false);
      }
    }}>{copy("读取本机实测文件", "Load Local Measurements")}</button>}
    <details className="pr-paste-measurement">
      <summary>{copy("粘贴实测 JSON", "Paste Measured JSON")}</summary>
      <form onSubmit={(event) => {
        event.preventDefault();
        void readMeasurement(copy("粘贴的实测数据", "Pasted measurements"), Promise.resolve(pastedMeasurement));
      }}>
        <label className="pr-name-label">{copy("实测 JSON 文本", "Measured JSON Text")}
          <textarea className="pr-name-input" rows={4} maxLength={2_000_000} value={pastedMeasurement}
            onChange={(event) => setPastedMeasurement(event.target.value)}/>
        </label>
        <button className="pr-secondary" disabled={!pastedMeasurement.trim()}>{copy("读取实测数据", "Load Measurements")}</button>
      </form>
    </details>
    {error && <p role="alert">{copy("无法读取文件。请检查六阶标签、正频率和一致的测点名称。", "Could not read this file. Check the six mode labels, positive frequencies, and consistent sensor names.")}</p>}
    {measurement && <p>{measurement.name} · {measurement.data.modes[0].sensors.length} {copy("个测点自由度", "sensor DOFs")}</p>}
    {!solution && <label className="pr-name-label">{copy("已有 Abaqus 计算振型 JSON（选填）", "Existing Abaqus Mode Shapes JSON (Optional)")}
      <input type="file" accept=".json,application/json" onChange={(event) => {
        const input = event.currentTarget;
        const file = input.files?.[0];
        if (file) void readSimulation(file).finally(() => {
          if (input.files?.[0] === file) input.value = "";
        });
      }} />
    </label>}
    {!solution && imported && <p>{imported.name}</p>}
    {importError && <p role="alert">{copy("无法读取计算振型 JSON。请使用连接器产生的 modes.json。", "Could not read the mode shapes. Use the modes.json produced by the connector.")}</p>}
    {current && <button className="pr-secondary" onClick={()=>setBaseline({name:jobId || imported?.name || "R0",data:current})}>{copy("将当前计算结果设为对比初版","Use current results as the baseline")}</button>}
    {baseline && <p>{copy("已固定初版","Pinned baseline")} · {baseline.name}</p>}
    {baseline && measurement && current && current !== baseline.data && <>
      <h4>{copy("初版与本轮结果对比","Baseline versus current results")}</h4>
      <ComparisonCharts measured={measurement} initial={baseline} revised={{name:jobId || imported?.name || "R1",data:current}}/>
    </>}
    {mappingNote && <p className="pr-file-note">{mappingNote}</p>}
    {report && report.state !== "compared" && <p role="alert">{report.state === "mapping-mismatch"
      ? copy("实测与计算的测点名称不一致。请核对传感器映射。", "Measured channels are missing from the solver output. Review the sensor mapping.")
      : copy("缺少桥面两侧的对应测点，暂时无法区分竖向和扭转模态。", "Mapped deck-edge pairs are needed to distinguish vertical and torsional modes.")}</p>}
    {report?.state === "compared" && <>
      <p role="status"><strong>{passed}/6 {copy("阶达到数值阈值", "meet the numerical criteria")}</strong>{before?.state === "compared" &&
        <> · {copy("上一次", "Previous run")}: {before.matches.filter((row) => row.passes).length}/6</>}</p>
      <p className="pr-file-note">{copy("按相同测点计算 MAC。配对筛查使用桥面变形对称性和测点参与度，仍需人工复核。", "MAC uses matching sensor DOFs. Pairing screens for deck symmetry and sensor participation and requires engineering review.")}</p>
      <div className="pr-modal-table"><table>
        <thead><tr>{[copy("目标", "Target"), copy("计算阶次", "FE mode"), copy("实测 Hz", "Measured Hz"), copy("计算 Hz", "FE Hz"), copy("误差", "Error"), "MAC"].map((heading) => <th scope="col" key={heading}>{heading}</th>)}</tr></thead>
        <tbody>{modeLabels.map((label) => {
          const row = report.matches.find((entry) => entry.label === label);
          return <tr key={label}><th scope="row">{label}</th>
            {row ? <><td>{row.mode}</td><td>{decimal.format(row.measuredHz)}</td><td>{decimal.format(row.calculatedHz)}</td>
              <td>{percent.format(row.relativeError)}</td><td>{decimal.format(row.mac)}</td></>
              : <td colSpan={5}>{copy("未找到满足筛查的配对", "No eligible pairing")}</td>}</tr>;
        })}</tbody>
      </table></div>
      <button className="pr-secondary" onClick={() => saveArtifact("smartbridge-modal-comparison.json", JSON.stringify({
        jobId, measurement: measurement?.name, simulation: !solution ? imported?.name : undefined, mappingNote, decisions,
        criteria: { absoluteRelativeFrequencyErrorLessThan: 0.05, macGreaterThan: 0.8 },
        passed, comparisons: report.matches,
      }, null, 2), "application/json")}>{copy("下载校准比较", "Download Modal Comparison")}</button>
    </>}
  </section>;
}
