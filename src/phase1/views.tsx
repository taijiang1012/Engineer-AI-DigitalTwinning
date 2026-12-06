import { useLanguage } from "../design/Language";
import { chinese } from "../design/chinese";
import React, { lazy, Suspense, type ComponentType } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Box,
  CheckCircle2,
  ArrowUpRight,
  TriangleAlert,
  Clock,
  FileText,
} from "lucide-react";
import { api } from "../api/client";
import { getMockScenario } from "../api/mock";
import type { Bridge } from "../api/schema";
import { StateCard, Term, ViewBoundary } from "./shared";
const ExistingViewer = lazy(() => import("../phase2/TwinViewer"));
export function TwinPreview({
  bridge,
  large = false,
  offline = false,
}: {
  bridge: Bridge;
  large?: boolean;
  offline?: boolean;
}) {
  const { localize, t } = useLanguage();
  const query = useQuery({
    queryKey: ["twin", bridge.id],
    queryFn: ({ signal }) => api.twin(bridge.id, signal),
    enabled: bridge.hasModel,
    networkMode: "always",
    retry: 1,
  });
  if (!bridge.hasModel)
    return (
      <div className="p-no-twin">
        <Box size={28} />
        <strong>{t("暂无数字孪生")}</strong>
        <p>{t("建模需要照片、测量文件或图纸。")}</p>
      </div>
    );
  if (query.isPending) return <StateCard title={t("正在加载模型元数据…")} />;
  if (query.isError)
    return (
      <StateCard
        kind={offline ? "offline" : "error"}
        title={t("无法加载数字孪生元数据")}
        description={localize(query.error.message)}
        onRetry={() => void query.refetch()}
      />
    );
  if (offline || getMockScenario() === "twin-error")
    return (
      <StateCard
        kind="offline"
        title={t("离线时无法加载三维预览")}
        description={t("仍可查看检查指标和缓存的模型信息。")}
        onRetry={() => void query.refetch()}
      />
    );
  return (
    <ViewBoundary label={t("三维预览")}>
      <Suspense fallback={<StateCard title={t("正在加载三维查看器…")} />}>
        <ExistingViewer twin={query.data} large={large} />
      </Suspense>
    </ViewBoundary>
  );
}
export function ActivityView() {
  const { locale, localize, t } = useLanguage();
  const query = useQuery({
    queryKey: ["activity"],
    queryFn: ({ signal }) => api.activity(signal),
    networkMode: "always",
    retry: 1,
  });
  return (
    <section className="p-data-page">
      <header>
        <div>
          <span className="p-overline">{t("工作区历史")}</span>
          <h1>{t("活动记录")}</h1>
          <p>
            {t("查看审核决定、模型变更和工作流事件。演示记录保存在当前浏览器中。")}</p>
        </div>
      </header>
      {query.isPending ? (
        <StateCard title={t("正在加载活动记录…")} />
      ) : query.isError ? (
        <StateCard
          kind="error"
          title={t("无法加载活动记录")}
          description={localize(query.error.message)}
          onRetry={() => void query.refetch()}
        />
      ) : !query.data.length ? (
        <StateCard
          kind="empty"
          title={t("暂无活动记录")}
          description={t("新的模型和审核事件将在此显示。")}
        />
      ) : (
        <div className="p-events">
          {query.data.map((event) => (
            <article key={event.id}>
              <span className="p-event-icon">
                {event.kind === "review" ? (
                  <TriangleAlert size={19} />
                ) : (
                  <Box size={19} />
                )}
              </span>
              <div>
                <h2>{localize(event.title)}</h2>
                <p>{event.detail.split(" · ").map(chinese).join(" · ")}</p>
                <span>
                  {localize(event.user)} ·{" "}
                  {new Date(event.timestamp).toLocaleString(locale, {
                    timeZone: "America/Detroit",
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}{" "}
                  {t("（美国东部时间）")}</span>
              </div>
              <span className="p-small-tag">
                {event.id.startsWith("ACT-") && event.id.length > 15
                  ? t("演示审核决定")
                  : t("示例事件")}
              </span>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
export function ModelMetadata({ bridge }: { bridge: Bridge }) {
  const { localize, t } = useLanguage();
  return (
    <dl className="p-facts">
      <div>
        <dt>{t("结构类型")}</dt>
        <dd>{localize(bridge.type)}</dd>
      </div>
      <div>
        <dt>{t("总长")}</dt>
        <dd>{bridge.length} m</dd>
      </div>
      <div>
        <dt>{t("建成年份")}</dt>
        <dd>{bridge.year ?? t("未提供")}</dd>
      </div>
      <div>
        <dt>
          <Term text="模型版本" description={t("数字孪生的保存版本。")} />
        </dt>
        <dd>{bridge.version ? "v" + bridge.version : t("尚未创建")}</dd>
      </div>
    </dl>
  );
}
