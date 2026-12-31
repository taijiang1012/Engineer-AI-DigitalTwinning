import { useLanguage } from "../design/Language";
import { assessModel } from "../task/workflow";
import { Dialog } from "../phase1/shared";
import { type ModelSession } from "./engine";
import { exportJob, reportFreshness, type AnalysisReport } from "./analysis";

export default function AbaqusRun({ session, blocked, report, error, onImport, onResults, onClose }: {
  session: ModelSession; blocked: boolean; report: AnalysisReport | null; error: string;
  onImport: (file: File) => void; onResults: () => void; onClose: () => void;
}) {
  const { t, locale } = useLanguage();
  const incompatible = assessModel(session).filter(check => check.id.endsWith("-abaqus-id"));
  const canExport = !blocked && session.status === "completed" && !incompatible.length;
  const downloadJob = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(exportJob(session), null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "smartbridge-job.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <Dialog title={t("本地 Abaqus 分析")} subtitle={session.bridgeId + " · v" + session.revision} onClose={onClose}>
    <div className="m-abaqus"><ol>
      <li><button className="m-button primary" disabled={!canExport} onClick={downloadJob}>{t("下载当前构件参数")}</button>
        {!!incompatible.length && <p role="alert">
          {t("编号与当前 Abaqus 运行器不兼容")} · {incompatible.map(item => item.componentId).join(", ")}
          <br/>{locale === "en" ? "Use a letter followed by up to 15 letters, digits, underscores or hyphens. Prefixes must be unique after lowercasing and replacing hyphens with underscores." : "编号以英文字母开头，可含英文字母、数字、下划线、连字符，最多 16 位。转成小写并将连字符替换成下划线后必须唯一。"}
        </p>}
        {session.components.some(c => c.id.includes("-")) && <p>{locale === "en"
          ? "Use lowercase INP prefixes with hyphens replaced by underscores (H-N1 → h_n1_width). Keep the original ID in mapping.json."
          : "INP 参数前缀使用小写，连字符改为下划线（如 H-N1 → h_n1_width）。mapping.json 保留原始编号。"}</p>}
        {(blocked || session.status !== "completed") && <p>{locale === "en"
          ? "Complete assembly, resolve pending edits and review the model before exporting."
          : "请先完成模型装配、处理待应用修改，并在总览审核模型。"}</p>}
      </li>
      <li><p>{t("准备可运行的 Abaqus 输入模板，并按完整构件编号建立实例和节点集／单元集的对应关系。位移单位和目标值由你明确填写。")}</p>
        <p><a href="./abaqus/run_smartbridge.py" download>{t("下载本地运行器")}</a> · <a href="./abaqus/extract_smartbridge.py" download>{t("下载结果提取器")}</a> · <a href="./abaqus/mapping.example.json" download>{t("下载映射示例")}</a> · <a href="./abaqus/README.txt" target="_blank" rel="noreferrer">{t("运行与映射说明")}</a></p>
        <pre><code>python run_smartbridge.py smartbridge-job.json bridge.inp --mapping mapping.json</code></pre>
        <p>{t("网页通过文件与本地 Abaqus 交接，不会直接启动你电脑上的求解器。没有映射的结果会保留为“暂未定位”。")}</p>
      </li>
      <li><label>{t("导入运行报告")}<input type="file" accept=".json,application/json" onChange={(event) => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = ""; if (file) onImport(file);
      }}/></label>
        <div role="status">{error && <p>{t(error)}</p>}{report && <><p>{report.status === "completed" ? t("已导入运行报告") : t("运行未确认完成")} · v{report.revision} · {report.message}</p>
          <p>{t(reportFreshness(report, session).reason)}</p><button className="m-button secondary" onClick={onResults}>{t("查看分析结果")}</button></>}
        </div>
      </li>
    </ol></div>
  </Dialog>;
}
