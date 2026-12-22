import { useLanguage } from "./design/Language";
import ModeComparison from "./projects/ModeComparison";
import Projects from "./projects/Projects";
import Home from "./design/Home";
import { LanguageProvider } from "./design/Language";
import { ThemeProvider } from "./design/Theme";
import React, { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import Workspace from "./phase1/Workspace";
import { StateCard, ViewBoundary } from "./phase1/shared";
import "./phase1/style.css";
import "./design/typography.css";
import "./design/workbench.css";
const ModelingWorkspace = lazy(() => import("./modeling/ModelingWorkspace"));
const TaskWorkspace = lazy(() => import("./task/TaskWorkspace"));
const LiveWorkspace = lazy(() => import("./live/LiveWorkspace"));
const CoBuild = lazy(() => import("./cobuild/CoBuild"));
const CalibrationPage = lazy(() => import("./calibration/CalibrationLab"));
const AdvisorPage = lazy(() => import("./calibration/AdvisorPage"));
const Setup = lazy(() => import("./setup/Setup"));
const Workbench = lazy(() => import("./workbench/Workbench"));
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 300_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});
function AppRoutes() {
  const { t } = useLanguage();
  return <>
      <HashRouter>
        <ViewBoundary label={t("工作区")}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/comparison" element={<ModeComparison/>}/>
            <Route path="/calibration" element={<Suspense fallback={<StateCard title={t("正在加载建模工作台…")}/>}><CalibrationPage/></Suspense>}/>
            <Route path="/advisor" element={<Suspense fallback={<StateCard title={t("正在加载建模工作台…")}/>}><AdvisorPage/></Suspense>}/>
            <Route path="/projects" element={<Projects/>}/>
            {["/overview", "/models", "/review", "/activity"].map((path) => (
              <Route key={path} path={path} element={<Workspace />} />
            ))}
            <Route
              path="/modeling/:id"
              element={
                <Suspense
                  fallback={<StateCard title={t("正在加载建模工作台…")} />}
                >
                  <TaskWorkspace />
                </Suspense>
              }
            />
            <Route
              path="/modeling/:id/live"
              element={
                <Suspense
                  fallback={<StateCard title={t("正在加载实时建模…")} />}
                >
                  <ModelingWorkspace />
                </Suspense>
              }
            />
            <Route
              path="/cobuild"
              element={
                <Suspense fallback={<StateCard title={t("正在加载 AI 协同建模…")} />}>
                  <CoBuild />
                </Suspense>
              }
            />
            <Route
              path="/setup"
              element={
                <Suspense fallback={<StateCard title={t("正在加载一键部署…")} />}>
                  <Setup />
                </Suspense>
              }
            />
            <Route
              path="/workbench"
              element={
                <Suspense fallback={<StateCard title={t("正在加载建模工作台…")} />}>
                  <Workbench />
                </Suspense>
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </ViewBoundary>
      </HashRouter>
  </>;
}

createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={queryClient}>
    <ThemeProvider>
      <LanguageProvider>
        <AppRoutes />
      </LanguageProvider>
    </ThemeProvider>
  </QueryClientProvider>,
);
