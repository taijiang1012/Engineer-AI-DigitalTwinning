import { useLanguage } from "../design/Language";
import { Dialog } from "../phase1/shared";
import { type ModelSession } from "./engine";
import { exportJob, reportFreshness, type AnalysisReport } from "./analysis";

export default function AbaqusRun({ session, blocked, report, error, onImport, onResults, onClose }: {
  session: ModelSession; blocked: boolean; report: AnalysisReport | null; error: string;
  onImport: (file: File) => void; onResults: () => void; onClose: () => void;
}) {
  const { t } = useLanguage();
  const downloadJob = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(exportJob(session), null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = "smartbridge-job.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <Dialog title={t("本地 Abaqus 分析")} subtitle={session.bridgeId + " · v" + session.revision} onClose={onClose}>
    <div className="m-abaqus"><ol>
      <li><button className="m-button primary" disabled={blocked || session.status !== "completed"} onClick={downloadJob}>{t("下载当前构件参数")}</button>
        {(blocked || session.status !== "completed") && <p>{t("请先完成模型装配，并应用或放弃未保存的修改。")}</p>}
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
