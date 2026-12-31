import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { femSheetFingerprint } from "../modeling/femSheet";
import {
  browserConnector,
  buildAtLeast,
  ConnectorError,
  expectedBuild,
  fem,
  storedKey,
  type FemEnv,
  type FemSheetData,
  type FemTask,
} from "../setup/connector";
import { parseFemSnapshot, type FemProgressSnapshot } from "./FemProgress";
import type { LiveTaskData } from "./projectCards";

const POLL_MS = 3000;
const ENV_RETRY_DELAY_MS = 600;

export function isAuthRejected(error: unknown): boolean {
  return error instanceof ConnectorError && (error.status === 401 || error.status === 403);
}

async function fetchEnvWithRetry(secret: string): Promise<FemEnv> {
  try {
    return await fem.env(secret);
  } catch (cause) {
    if (isAuthRejected(cause)) throw cause;
    await new Promise((resolve) => setTimeout(resolve, ENV_RETRY_DELAY_MS));
    return fem.env(secret);
  }
}

export type FemConnectorState = {
  connected: boolean;
  outdated: boolean;
  paired: boolean;
  key: string;
  env: FemEnv | null;
  checking: boolean;
  error: string;
  pair: () => Promise<void>;
  retry: () => Promise<void>;
  disconnect: () => void;
};

/**
 * Single connector/pairing hub for the projects page.
 * Fetches /fem/tasks only when paired, and polls only in-progress tasks or an open progress panel.
 */
export function useFemHub(visibleTaskNames: string[]) {
  const [key, setKey] = useState("");
  const [connected, setConnected] = useState(false);
  const [outdated, setOutdated] = useState(false);
  const [paired, setPaired] = useState(false);
  const [env, setEnv] = useState<FemEnv | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [tasks, setTasks] = useState<FemTask[]>([]);
  const [liveByTask, setLiveByTask] = useState<Record<string, LiveTaskData>>({});
  const attempt = useRef(0);
  const pairingRef = useRef(false);

  const disconnect = useCallback(() => {
    setKey("");
    setPaired(false);
    setEnv(null);
    setTasks([]);
    setLiveByTask({});
  }, []);

  const loadTasks = useCallback(async (secret: string) => {
    try {
      const reply = await fem.tasks(secret);
      setTasks(Array.isArray(reply.tasks) ? reply.tasks : []);
    } catch (cause) {
      if (isAuthRejected(cause)) disconnect();
    }
  }, [disconnect]);

  const refresh = useCallback(async (doPair = false) => {
    const id = ++attempt.current;
    setChecking(true);
    setError("");
    let activeSecret = "";
    try {
      const info = await browserConnector.info();
      if (id !== attempt.current) return;
      setConnected(Boolean(info));
      const fresh = Boolean(info && buildAtLeast(info.build, expectedBuild) && info.features?.includes("fem-intake"));
      setOutdated(Boolean(info) && !fresh);
      if (!info || !fresh) {
        disconnect();
        return;
      }
      if (doPair) {
        pairingRef.current = true;
        try {
          activeSecret = await browserConnector.pair();
        } finally {
          pairingRef.current = false;
        }
      } else {
        activeSecret = storedKey();
      }
      if (id !== attempt.current) return;
      if (!activeSecret) {
        disconnect();
        return;
      }
      // Keep the paired state immediately so transient /fem/env errors (e.g. HTTP 503)
      // never flash the unpaired pairing prompt.
      setKey(activeSecret);
      setPaired(true);

      const tasksPromise = fem.tasks(activeSecret).catch((cause) => {
        if (isAuthRejected(cause)) throw cause;
        return null;
      });
      const nextEnv = await fetchEnvWithRetry(activeSecret);
      const nextTasks = await tasksPromise;
      if (id !== attempt.current) return;
      setEnv(nextEnv);
      if (nextTasks) setTasks(Array.isArray(nextTasks.tasks) ? nextTasks.tasks : []);
    } catch (cause) {
      if (id !== attempt.current) return;
      if (isAuthRejected(cause)) {
        disconnect();
        return;
      }
      if (activeSecret) {
        // Transient error (e.g. HTTP 503 / timeout) while holding a valid key: keep paired.
        setKey(activeSecret);
        setPaired(true);
      }
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      if (id === attempt.current) setChecking(false);
    }
  }, [disconnect]);

  useEffect(() => {
    void refresh(false);
    const onPaired = () => {
      if (pairingRef.current) return;
      void refresh(false);
    };
    window.addEventListener("engineer-paired", onPaired);
    return () => {
      attempt.current++;
      window.removeEventListener("engineer-paired", onPaired);
    };
  }, [refresh]);

  const refreshTasks = useCallback(() => {
    if (paired && key) void loadTasks(key);
  }, [paired, key, loadTasks]);

  // The connector can report progress only for tasks that have started.
  const connectorTaskSet = useMemo(() => new Set(tasks.filter((t) => t.started).map((t) => t.name)), [tasks]);
  const pollKey = useMemo(() => {
    if (!paired || !key) return "";
    return [...new Set(visibleTaskNames.filter((name) => connectorTaskSet.has(name)))].sort().join(",");
  }, [paired, key, visibleTaskNames, connectorTaskSet]);

  useEffect(() => {
    if (!pollKey || !paired || !key) return;
    const names = pollKey.split(",").filter(Boolean);
    const controller = new AbortController();
    const timers: ReturnType<typeof setTimeout>[] = [];
    const alive = () => !controller.signal.aborted;

    const pollOne = async (taskName: string) => {
      if (!alive()) return;
      let snapshot: FemProgressSnapshot | undefined;
      let offline = false;
      try {
        snapshot = parseFemSnapshot(await fem.progress(key, taskName));
        if (!alive()) return;
      } catch (cause) {
        if (!alive()) return;
        if (isAuthRejected(cause)) {
          disconnect();
          return;
        }
        offline = true;
      }

      let sheet: FemSheetData | undefined;
      let fingerprint: string | undefined;
      if (snapshot && !offline) {
        const sheetStep = snapshot.steps.find((s) => s.id === "sheet");
        const runId = sheetStep?.status === "fail" ? null : snapshot.runId;
        if (runId) {
          try {
            const data = await fem.sheet(key, taskName);
            if (!alive()) return;
            // The drawing names can already identify a card while the sheet is being prepared.
            if (data.runId === runId) {
              sheet = data;
              if (data.sheet) fingerprint = femSheetFingerprint(data);
            }
          } catch (cause) {
            if (!alive()) return;
            if (isAuthRejected(cause)) {
              disconnect();
              return;
            }
          }
        }
      }

      if (!alive()) return;
      setLiveByTask((prev) => {
        const existing = prev[taskName];
        if (offline) {
          return { ...prev, [taskName]: { ...existing, offline: true } };
        }
        return {
          ...prev,
          [taskName]: {
            snapshot,
            offline: false,
            sheet,
            fingerprint,
          },
        };
      });

      if (alive()) {
        timers.push(setTimeout(() => void pollOne(taskName), POLL_MS));
      }
    };

    for (const taskName of names) {
      void pollOne(taskName);
    }

    return () => {
      controller.abort();
      for (const timer of timers) clearTimeout(timer);
    };
  }, [pollKey, paired, key, disconnect]);

  const connector: FemConnectorState = useMemo(
    () => ({
      connected,
      outdated,
      paired,
      key,
      env,
      checking,
      error,
      pair: () => refresh(true),
      retry: () => refresh(false),
      disconnect,
    }),
    [connected, outdated, paired, key, env, checking, error, refresh, disconnect],
  );

  return { connector, tasks, liveByTask, refreshTasks };
}
