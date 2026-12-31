import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ConnectorError, fem, type FemWalkingStatus, type FemWalkResponse } from "../setup/connector";
import FemWalkPlots from "./FemWalkPlots";

type Props = { en: boolean; taskName: string; runId?: string; connectorKey: string; readOnly?: boolean };
type Message = { zh: string; en: string; detail?: string };
const header = "file_name,subject_mass_kg,motion_start_time_s,motion_end_time_s,x_start_in,x_end_in,path_offset_from_west_in,speed_in_s,direction,speed,footwear,trial_id";
const staleLabels: Record<string, [string, string]> = {
  model_changed: ["模型文件已变化", "Model changed"],
  result_version_changed: ["结果版本已变化", "Result version changed"],
  records_changed: ["行走记录已变化", "Walking records changed"],
  acceptance_changed: ["验收决定已变化", "Acceptance changed"],
  inputs_changed: ["预测输入已变化", "Prediction inputs changed"],
  prediction_changed: ["冻结的预测文件已变化", "Frozen prediction changed"],
};

function issue(cause: unknown): Message {
  const generic = { zh: "操作未完成，请检查输入和本机助手连接，再刷新状态。", en: "Check the inputs and the local assistant connection, then refresh the status." };
  if (cause instanceof ConnectorError) {
    return {
      zh: cause.errorZh || generic.zh,
      en: cause.errorZh ? cause.message : generic.en,
      detail: cause.detail || (cause.errorZh ? undefined : cause.message),
    };
  }
  return generic;
}

async function asBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function Uncertainty({ status, en }: { status: FemWalkingStatus; en: boolean }) {
  const items: Record<string, [string, string, string, string]> = {
    step_frequency: ["由实测信号估计，变异系数 1%，步间隔变异系数 2–5%", "Estimated from signals, CV 1%, step interval CV 2–5%",
      "Brownjohn 等（2004）与 Zivanovic 等（2005）的工作假设", "Assumption based on Brownjohn et al. (2004) and Zivanovic et al. (2005)"],
    damping: ["采用配对的实测阻尼范围，无配对值时取 1%（0.5–2%）", "Measured range when paired, otherwise 1% (0.5–2%)",
      "实测模态或工具默认值", "Measured modes or tool default"],
    dlf: ["一阶变异系数 30%，二至四阶 40%，步幅荷载变异系数 5%", "First harmonic CV 30%, harmonics 2–4 CV 40%, step amplitude CV 5%",
      "Young（2001）均值与工具假设", "Young (2001) mean factors and tool assumptions"],
    phase: ["二至四阶在 0 到 2π 间均匀分布", "Harmonics 2–4 uniform from 0 to 2π",
      "工具假设", "Tool assumption"],
  };
  return <details className="fem-ext-item">
    <summary>{en ? "Uncertainty ranges and sources" : "查看不确定范围及其来源"}</summary>
    <div className="fem-ext-muted">{en ? "Default assumptions have not been confirmed by an engineer." : "以下工具假设为默认，未经工程师确认。"}</div>
    <div className="fem-ext-table-wrap">
      <table className="fem-ext-table">
        <thead><tr><th>{en ? "Parameter" : "参数"}</th><th>{en ? "Range" : "不确定范围"}</th><th>{en ? "Source" : "来源"}</th></tr></thead>
        <tbody>
          {status.uncertaintySources.map(u => <tr key={u.parameter}>
            <td>{en ? u.labelEn : u.labelZh}</td>
            <td>{items[u.parameter]?.[en ? 1 : 0] ?? (en ? u.range : "没有记录")}</td>
            <td>{items[u.parameter]?.[en ? 3 : 2] ?? (en ? u.source : "来源未注明")}</td>
          </tr>)}
          {status.prediction?.damping?.map(d => <tr key={d.mode}>
            <td>{en ? "Mode" : "模态"} {d.mode} · {d.f} Hz</td>
            <td>{+(d.zeta * 100).toPrecision(4)}% ({+(d.range[0] * 100).toPrecision(4)}–{+(d.range[1] * 100).toPrecision(4)}%)</td>
            <td>{d.from === "assumed 1 %" ? (en ? "Unconfirmed default" : "默认，未经工程师确认") : d.from}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </details>;
}

export default function FemWalking({ en, taskName, runId, connectorKey, readOnly }: Props) {
  const [data, setData] = useState<FemWalkingStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message>();
  const [notice, setNotice] = useState<Message>();
  const [confirmBlind, setConfirmBlind] = useState(false);
  const latest = useRef(0);
  const language = en ? "en" : "zh";
  const base = { task: taskName, run: runId };
  const pred = data?.prediction;
  const metadata = data?.metadata;
  const locked = !!pred?.blindRevealed || !!data?.missing.includes("blind_revealed");

  // Ignore both late reads and replies to requests made before switching runs or tabs.
  const perform = useCallback(async (request: () => Promise<FemWalkResponse>, success?: Message) => {
    const serial = ++latest.current;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    setConfirmBlind(false);
    try {
      const res = await request();
      if (latest.current !== serial) return;
      if (!res.ok || !res.status) throw new ConnectorError(res.error ?? "", 409, res.detail, res.errorZh);
      if (res.status.task !== taskName || (runId && res.status.run !== runId)) {
        setError({ zh: "运行已切换，请刷新后再试。", en: "The run changed. Refresh and try again." });
        return;
      }
      setData(res.status);
      setNotice(success);
      return true;
    } catch (err) {
      if (latest.current === serial) setError(issue(err));
    } finally {
      if (latest.current === serial) setBusy(false);
    }
  }, [taskName, runId]);

  const load = useCallback(() => perform(async () => ({
    ok: true, status: await fem.walking(connectorKey, taskName, runId),
  })), [perform, connectorKey, taskName, runId]);

  useEffect(() => {
    void load();
    return () => { ++latest.current; };
  }, [load]);

  const upload = async (event: FormEvent<HTMLFormElement>, isTable: boolean) => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const file = fields.get("file");
    setNotice(undefined);
    if (!(file instanceof File) || !(isTable ? /\.(csv|xlsx)$/i : /\.csv$/i).test(file.name)) {
      setError(isTable ? { zh: "请选择 CSV 或 XLSX 记录表。", en: "Choose a CSV or XLSX record table." }
        : { zh: "激励记录仅支持 CSV。", en: "Excitation records must be CSV files." });
      return;
    }
    if (!file.size || file.size > 10 * 1024 * 1024) {
      setError({ zh: "文件不能为空，大小上限为 10 MB。", en: "Choose a nonempty file up to 10 MB." });
      return;
    }
    const common = { ...base, fileName: file.name };
    const fs = Number(fields.get("fs"));
    const bridgeLengthIn = Number(fields.get("length")), bridgeWidthIn = Number(fields.get("width"));
    if (isTable && ![bridgeLengthIn, bridgeWidthIn].every(v => Number.isFinite(v) && v > 0)) {
      setError({ zh: "请用英寸填写大于零的桥长和桥宽。", en: "Enter positive bridge dimensions in inches." });
      return;
    }
    if (!isTable && !(fs >= 512 && fs <= 65536 && fs % 256 === 0)) {
      setError({ zh: "采样率须为 512 至 65536 Hz 之间的 256 的整数倍。", en: "Use a multiple of 256 Hz from 512 to 65536 Hz." });
      return;
    }
    const ok = await perform(async () => {
      if (isTable) return fem.uploadWalkingRecord(connectorKey, {
        ...common, group: "metadata", bridgeLengthIn, bridgeWidthIn,
        xOrigin: fields.get("x") === "north" ? "north" : "south",
        yOrigin: fields.get("y") === "west" ? "west" : "east",
        ...(/\.xlsx$/i.test(file.name) ? { contentBase64: await asBase64(file) } : { content: await file.text() }),
      });
      return fem.uploadWalkingRecord(connectorKey, {
        ...common, group: fields.get("group") === "blind" ? "blind" : "test", sampleRateHz: fs,
        content: await file.text(), units: "in/s^2",
      });
    }, { zh: `已上传并校验 ${file.name}。`, en: `Uploaded and validated ${file.name}.` });
    if (ok) form.reset();
  };

  const reveal = (group: "test" | "blind") => {
    if (!pred || pred.stale || readOnly || busy || (group === "blind" && !confirmBlind)) return;
    void perform(() => fem.revealWalking(connectorKey, { ...base, group,
      predictionId: pred.predictionId, predictionSha256: pred.predictionSha256 }),
      group === "test" ? { zh: "已揭示测试组。", en: "Test group revealed." }
        : { zh: "已揭示盲组，本次运行的预测已锁定。", en: "Blind group revealed. Predictions for this run are now locked." });
  };

  return <div className="fem-ext-list">
    <div className="fem-ext-notice warn">
      {en ? "Use only after acceptance. Do not recalibrate the frozen structure with walking records."
        : "仅用于验收后验证。不得使用行人激励记录回调已冻结的结构。"}
    </div>
    <div className="fem-ext-row">
      <button type="button" className="fem-ext-btn" disabled={busy} onClick={() => void load()}>
        {en ? "Refresh validation status" : "刷新验证状态"}
      </button>
      {busy && <span role="status" className="fem-ext-muted">{en ? "Waiting for the local assistant…" : "正在等待本机助手返回结果…"}</span>}
      {readOnly && <span className="fem-ext-muted">{en ? "Historical runs are read-only." : "历史运行仅供查阅，不能上传、预测或揭示。"}</span>}
    </div>
    {error && <div role="alert" className="fem-ext-notice danger">
      {error[language]}
      {error.detail && <details><summary>{en ? "Technical details" : "查看错误详情"}</summary><pre className="fem-ext-pre">{error.detail}</pre></details>}
    </div>}
    {notice && <div role="status" className="fem-ext-notice">{notice[language]}</div>}
    {data && <>
      {!data.ready && (!locked || data.missing.some(m => m !== "blind_revealed")) && <div className="fem-ext-item">
        <strong>{en ? "Validation is currently unavailable" : "现在不能验证"}</strong>
        {data.issues?.length ? <ul>{data.issues.map((reason, i) => <li key={i}>{reason[language]}</li>)}</ul>
          : <span>{en ? "Confirm acceptance, model units, results and measurement files." : "请检查验收决定、模型单位、结果包和实测资料是否齐全。"}</span>}
      </div>}
      {metadata && <div className="fem-ext-item">
        <strong>{en ? "Record table" : "记录表"} · {metadata.fileName}</strong>
        <span className="fem-ext-muted">{metadata.rowCount} {en ? "rows" : "行"} · {metadata.bridgeLengthIn} × {metadata.bridgeWidthIn} in ·
          {" X "}{metadata.xOrigin === "north" ? (en ? "from north" : "从北端起算") : (en ? "from south" : "从南端起算")} ·
          {" Y "}{metadata.yOrigin === "west" ? (en ? "from west" : "从西侧起算") : (en ? "from east" : "从东侧起算")}</span>
      </div>}
      {!pred && !readOnly && !locked && <>
        <form className="fem-ext-item" onSubmit={e => void upload(e, true)}>
          <div className="fem-ext-item-head">
            <strong>{en ? "Walking record table" : "行走记录表"}</strong>
            <a download="walking-template.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(header + "\r\n")}`}>
              {en ? "Download CSV header template" : "下载 CSV 表头模板"}
            </a>
          </div>
          <div className="fem-ext-muted">
            {en ? "Use one row per CSV with its file name, mass (kg), motion start and end (s), positions and offset (in), speed (in/s), direction, speed class, footwear and trial ID."
              : "每份激励记录占一行。请按模板填写文件名、体重（kg）、起止时间（s）、起止位置与横向偏移（in）、行走速度（in/s）、方向、速度分组、鞋类与试验编号。"}
          </div>
          <div className="fem-ext-upload-grid">
            <div className="fem-ext-field">
              <label htmlFor="walk-metadata">{en ? "Table (CSV or XLSX)" : "记录表（CSV 或 XLSX）"}</label>
              <input type="file" id="walk-metadata" name="file" accept=".csv,.xlsx" required/>
            </div>
            <div className="fem-ext-field">
              <label htmlFor="walk-length">{en ? "Bridge length (in)" : "桥长（in）"}</label>
              <input id="walk-length" name="length" type="number" step="any" required/>
            </div>
            <div className="fem-ext-field">
              <label htmlFor="walk-width">{en ? "Bridge width (in)" : "桥宽（in）"}</label>
              <input id="walk-width" name="width" type="number" step="any" required/>
            </div>
            <div className="fem-ext-field">
              <label htmlFor="walk-x">{en ? "X origin" : "X 坐标起点"}</label>
              <select id="walk-x" name="x" required defaultValue="">
                <option value="" disabled>{en ? "Choose end" : "请选择"}</option>
                <option value="north">{en ? "North" : "北端"}</option><option value="south">{en ? "South" : "南端"}</option>
              </select>
            </div>
            <div className="fem-ext-field">
              <label htmlFor="walk-y">{en ? "Y origin" : "Y 坐标起点"}</label>
              <select id="walk-y" name="y" required defaultValue="">
                <option value="" disabled>{en ? "Choose side" : "请选择"}</option>
                <option value="west">{en ? "West" : "西侧"}</option><option value="east">{en ? "East" : "东侧"}</option>
              </select>
            </div>
            <button className="fem-ext-btn" disabled={busy}>{en ? "Upload and check table" : "上传并校验记录表"}</button>
          </div>
        </form>
        <form className="fem-ext-item" onSubmit={e => void upload(e, false)}>
          <strong>{en ? "Walking acceleration records" : "行走加速度记录"}</strong>
          <div className="fem-ext-muted">
            {en ? "Use in/s² and evenly spaced times in seconds starting at zero. Use a multiple of 256 Hz from 512 to 65536 Hz. Sensor names must match the measured vertical modes."
              : "仅支持 in/s²。时间列从零秒起，间隔均匀。采样率为 512 至 65536 Hz 之间的 256 的整数倍。通道名称需对应实测竖向测点。"}
          </div>
          <div className="fem-ext-upload-grid">
            <div className="fem-ext-field">
              <label htmlFor="walk-file">{en ? "Acceleration CSV" : "激励记录（CSV）"}</label>
              <input type="file" id="walk-file" name="file" accept=".csv" required/>
            </div>
            <div className="fem-ext-field">
              <label htmlFor="walk-fs">{en ? "Sample rate (Hz)" : "采样率（Hz）"}</label>
              <input id="walk-fs" name="fs" type="number" step="any" required/>
            </div>
            <div className="fem-ext-field">
              <label htmlFor="walk-group">{en ? "Group" : "记录分组"}</label>
              <select id="walk-group" name="group" required defaultValue="">
                <option value="" disabled>{en ? "Choose group" : "请选择"}</option>
                <option value="test">{en ? "Test" : "测试组"}</option>
                <option value="blind">{en ? "Blind (sealed)" : "盲组（揭示前封存）"}</option>
              </select>
            </div>
            <button className="fem-ext-btn" disabled={busy}>{en ? "Upload and check record" : "上传并校验激励记录"}</button>
          </div>
        </form>
      </>}
      {data.records.length > 0 && <div className="fem-ext-table-wrap"><table className="fem-ext-table">
        <thead><tr><th>{en ? "File" : "文件名"}</th><th>{en ? "Group" : "分组"}</th><th>{en ? "Record details" : "记录信息"}</th></tr></thead>
        <tbody>{data.records.map(r => <tr key={r.fileName}>
          <td>{r.fileName}</td>
          <td>{r.group === "blind" ? (en ? "Blind" : "盲组") : (en ? "Test" : "测试组")}</td>
          <td>{r.hidden || (r.group === "blind" && !pred?.blindRevealed)
            ? (en ? "Sealed until reveal. Only the name is shown." : "揭示前已封存，仅显示文件名。")
            : `${r.units === "in/s^2" ? "in/s²" : "—"} · ${r.sampleRateHz ?? "—"} Hz · ${r.durationS ?? "—"} s`}</td>
        </tr>)}</tbody>
      </table></div>}
      {pred && <div className="fem-ext-stats">
        <span className="fem-ext-stat">{en ? "Model digest" : "模型摘要"} · {pred.modelSha256?.slice(0, 10) || "—"}</span>
        <span className="fem-ext-stat">{en ? "Results" : "结果版本"} · {pred.resultVersion ?? "—"}</span>
        <span className="fem-ext-stat">{en ? "Records digest" : "记录摘要"} · {pred.recordsSha256.slice(0, 10)}</span>
        {pred.nMc && <span className="fem-ext-stat">{en ? "Monte Carlo draws" : "蒙特卡洛抽样次数"} · {pred.nMc}</span>}
        {pred.bandHz && <span className="fem-ext-stat">{en ? "Band" : "频段"} · {pred.bandHz.join("–")} Hz</span>}
      </div>}
      {pred?.stale && <div className="fem-ext-notice warn">
        <strong>{en ? "Prediction expired. Reveal is disabled." : "预测已过期，不能揭示。"}</strong>
        {" "}{pred.staleReasons.map(r => staleLabels[r]?.[en ? 1 : 0] ?? (en ? "Binding changed" : "绑定已变化")).join(" / ")}
      </div>}
      <div className="fem-ext-muted">{locked
        ? (en ? "Blind group revealed. This run is locked." : "盲组已揭示。本次运行已锁定，不能再次揭示盲组或另建预测。")
        : pred ? (en ? "Records are frozen. A new prediction preserves the previous output." : "记录已冻结，不能再上传或改组。另建预测时会保留原结果。")
        : (en ? "Freezing a prediction locks all uploads for this run." : "首次冻结预测后，本次运行不能再上传记录或修改分组。")}</div>
      {!readOnly && <div className="fem-ext-row">
        {!locked && <button type="button" className="fem-ext-btn primary" disabled={busy || !data.ready}
          onClick={() => void perform(() => fem.predictWalking(connectorKey, { ...base, requestId: crypto.randomUUID() }),
            { zh: "已冻结行人响应预测。", en: "Walking prediction frozen." })}>
          {pred ? (en ? "Freeze another prediction" : "另建并冻结预测") : (en ? "Run and freeze prediction" : "运行并冻结行人响应预测")}
        </button>}
        {pred && data.hasTestRecords && !data.testReveal && <button type="button" className="fem-ext-btn" disabled={busy || pred.stale}
          onClick={() => reveal("test")}>{en ? "Reveal test group" : "揭示测试组"}</button>}
        {pred && data.hasBlindRecords && !locked && !confirmBlind && <button type="button" className="fem-ext-btn danger" disabled={busy || pred.stale}
          onClick={() => setConfirmBlind(true)}>{en ? "Reveal blind group once" : "揭示盲组（仅一次）"}</button>}
        {confirmBlind && pred && !locked && <div className="fem-ext-row">
          <span className="fem-ext-muted">{en ? "One reveal is allowed across all predictions for this run." : "本次运行的所有预测共用一次盲组揭示机会。"}</span>
          <button type="button" className="fem-ext-btn danger" disabled={busy || pred.stale} onClick={() => reveal("blind")}>
            {en ? "Confirm blind reveal" : "确认揭示盲组"}
          </button>
          <button type="button" className="fem-ext-btn" onClick={() => setConfirmBlind(false)}>{en ? "Cancel" : "取消"}</button>
        </div>}
      </div>}
      {!pred?.stale && <FemWalkPlots status={data} en={en}/>}
      <Uncertainty status={data} en={en}/>
    </>}
  </div>;
}
