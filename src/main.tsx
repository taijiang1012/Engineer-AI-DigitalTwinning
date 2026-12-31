import { useLanguage } from "./design/Language";
import Projects from "./projects/Projects";
import Home from "./design/Home";
import { LanguageProvider } from "./design/Language";
import { ThemeProvider } from "./design/Theme";
import React, { lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StateCard, ViewBoundary } from "./phase1/shared";
import "./phase1/style.css";
import "./design/typography.css";
import "./design/workbench.css";

const ModelingWorkspace = lazy(() => import("./modeling/ModelingWorkspace"));
const TaskWorkspace = lazy(() => import("./task/TaskWorkspace"));
const FemTaskPage = lazy(() => import("./projects/FemTaskPage"));
const Examples = lazy(() => import("./examples/Examples"));

const Calibration = lazy(() => import("./calibration/CalibrationLab"));
const Advisor = lazy(() => import("./calibration/AdvisorPage"));
const Setup = lazy(() => import("./setup/Setup"));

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
  return (
    <HashRouter>
      <ViewBoundary label={t("工作区")}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/projects" element={<Projects />} />
          <Route
            path="/projects/:task"
            element={
              <Suspense fallback={<StateCard title={t("正在加载项目…")} />}>
                <FemTaskPage />
              </Suspense>
            }
          />
          <Route
            path="/projects/:task/:stage"
            element={
              <Suspense fallback={<StateCard title={t("正在加载项目…")} />}>
                <FemTaskPage />
              </Suspense>
            }
          />
          <Route
            path="/examples"
            element={
              <Suspense fallback={<StateCard title={t("正在加载实例…")} />}>
                <Examples />
              </Suspense>
            }
          />
          <Route
            path="/modeling/:id"
            element={
              <Suspense fallback={<StateCard title={t("正在加载建模工作台…")} />}>
                <TaskWorkspace />
              </Suspense>
            }
          />
          <Route
            path="/modeling/:id/assembly"
            element={
              <Suspense fallback={<StateCard title={t("正在加载实时建模…")} />}>
                <ModelingWorkspace />
              </Suspense>
            }
          />
          {Object.entries({ calibration: Calibration, advisor: Advisor, setup: Setup }).map(([path, Page]) =>
            <Route key={path} path={"/" + path} element={
              <Suspense fallback={<StateCard title={t("正在加载建模工作台…")} />}><Page /></Suspense>
            } />
          )}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </ViewBoundary>
    </HashRouter>
  );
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
