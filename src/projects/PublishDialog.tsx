import { useLanguage } from "../design/Language";
import React, { useState } from "react";
import { Link } from "react-router-dom";
import { Dialog } from "../phase1/shared";
import { publicationIssue, publishProject } from "./store";
import type { Bridge } from "../api/schema";
import type { ModelSession } from "../modeling/engine";
import type { AnalysisReport } from "../modeling/analysis";
export default function PublishDialog({
  bridge,
  session,
  report,
  onClose,
}: {
  bridge: Bridge;
  session: ModelSession;
  report: AnalysisReport | null;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const [lon, setLon] = useState(""),
    [lat, setLat] = useState(""),
    [error, setError] = useState(""),
    [done, setDone] = useState(false),
    [ack, setAck] = useState(false);
  const issue = publicationIssue(session, report);
  return (
    <Dialog title={t("可选：添加到地图")} subtitle={bridge.name} onClose={onClose}>
      <div className="fe-publish">
        {done ? (
          <div style={{ padding: 24 }}>
            <h3>{t("已添加到本机地图")}</h3>
            <p>
              {t("仅当前浏览器可见。之后修改模型需要重新分析并再次确认地图记录。")}</p>
            <Link to={"/overview?bridge=" + encodeURIComponent(bridge.id)}>{t("打开地图查看")}</Link>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              try {
                if (!lon.trim() || !lat.trim())
                  throw new Error("请填写经纬度。");
                if (!ack) throw new Error("请确认地图信息与分析范围。");
                if (!report) throw new Error("请先完成分析。");
                publishProject(
                  bridge,
                  session,
                  report,
                  Number(lon),
                  Number(lat),
                );
                setDone(true);
              } catch (e) {
                setError(e instanceof Error ? e.message : "无法保存地图记录");
              }
            }}
          >
            <p>
              {t("完成分析后，你可以选择是否收录到地图。默认项目不会出现在地图上。")}</p>
            <p>
              {t("当前原型保存到本浏览器的地图，不会上传到公共服务器。需要公共共享时，再接入服务器存储与权限。")}</p>
            {issue && <p className="fe-notice">{issue}</p>}
            <label>
              {t("经度（−180 至 180）")}<input
                type="number"
                step="any"
                min="-180"
                max="180"
                required
                value={lon}
                onChange={(e) => setLon(e.target.value)}
              />
            </label>
            <label>
              {t("纬度（−90 至 90）")}<input
                type="number"
                step="any"
                min="-90"
                max="90"
                required
                value={lat}
                onChange={(e) => setLat(e.target.value)}
              />
            </label>
            <label className="fe-check">
              <input
                type="checkbox"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
              />
              {t("我已核对位置与分析范围，理解简化梁分析不代表整桥安全评定。")}</label>
            {error && <p role="alert">{t(error)}</p>}
            <button type="submit" className="fe-primary" disabled={!!issue}>
              {t("确认添加到本机地图")}</button>
          </form>
        )}
      </div>
    </Dialog>
  );
}
