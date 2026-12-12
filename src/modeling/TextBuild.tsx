import { useLanguage } from "../design/Language";
import React from "react";
import {
  CheckCircle2,
  LoaderCircle,
  FileText,
  AlertCircle,
} from "lucide-react";
import type { ModelSession } from "./engine";
const labels = [
  "开始分析导入参数",
  "核对桥面部件",
  "核对桥墩与桥台",
  "核对支座与连接",
  "核对主承重部件",
  "检查尺寸与材料输入",
  "组装参数模型",
];
export default function TextBuild({
  session,
  source,
}: {
  session: ModelSession;
  source: string;
}) {
  const { t } = useLanguage();
  return (
    <section className="fe-build" aria-label={t("文件分析与装配进度")}>
      <FileText size={32} />
      <h2>
        {session.status === "idle"
          ? t("文件与数据已就绪")
          : session.status === "needs_review"
            ? t("需要人工核对")
            : session.status === "paused"
              ? t("处理已暂停")
              : t(labels[session.stage])}
      </h2>
      <p>{t(source)} {t(" · 完成后显示完整 3D 模型")}</p>
      <ol>
        {labels.map((label, i) => (
          <li
            className={
              i < session.stage ? "done" : i === session.stage ? "active" : ""
            }
            key={label}
          >
            {i < session.stage ? (
              <CheckCircle2 size={18} />
            ) : i === session.stage && session.status === "running" ? (
              <LoaderCircle size={18} className="spin" />
            ) : (
              <span className="fe-stage-ring" />
            )}
            <div>
              <strong>{t(label)}</strong>
              {i === session.stage && (
                <small>
                  {session.status === "idle"
                    ? t("等待开始")
                    : session.status === "needs_review"
                      ? t("支座参数需要人工确认；请在右侧核对。")
                      : session.components
                          .filter((c) => c.stage === i)
                          .map((c) => t(c.name))
                          .join("、") || t("检查参数完整性与组件关联")}
                </small>
              )}
            </div>
            <span>
              {i < session.stage
                ? t("已完成")
                : i === session.stage
                  ? session.status === "running"
                    ? t("处理中")
                    : t("待处理")
                  : t("等待")}
            </span>
          </li>
        ))}
      </ol>
      <p className="fe-build-note">
        <AlertCircle size={16} />
        {t("这是结构化参数检查与示意几何装配，不执行照片、PDF 或点云重建。材料真实性与工况仍需人工核对。")}</p>
    </section>
  );
}
