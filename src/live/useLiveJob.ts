import { suppliedEvents, syntheticRun } from "./synthetic";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Bridge } from "../api/schema";
import { append, loadRecords, saveRecord } from "./repository";
import { jobSchema, type RecordedJob } from "./protocol";
import {
  cancelJob,
  createJob,
  eventURL,
  liveConfig,
  liveToken,
  streamFetcher,
} from "./api";
import { followEvents, type Connection } from "./transport";
export function useLiveJob(bridge: Bridge) {
  const [error, setError] = useState("");
  const [archives, setArchives] = useState<RecordedJob[]>(() => {
    try {
      return loadRecords(localStorage).filter((j) => j.bridgeId === bridge.id);
    } catch {
      return [];
    }
  });
  const [job, setJob] = useState<RecordedJob | null>(
      () => archives.at(-1) || null,
    ),
    ref = useRef(job);
  ref.current = job;
  const [connection, setConnection] = useState<Connection>("closed"),
    [connectionNote, setConnectionNote] = useState(""),
    [generation, setGeneration] = useState(0);
  const [cursor, setCursor] = useState(0),
    [playing, setPlaying] = useState(false),
    [speed, setSpeed] = useState(1),
    [busy, setBusy] = useState(false);
  const position = useRef(0),
    drop = useRef<() => void>(() => {});
  const commit = useCallback(
    (next: RecordedJob) => {
      saveRecord(localStorage, next);
      ref.current = next;
      setJob(next);
      setArchives(
        loadRecords(localStorage).filter((j) => j.bridgeId === bridge.id),
      );
    },
    [bridge.id],
  );
  useEffect(() => {
    const current = ref.current;
    if (!current || current.status !== "running") {
      setConnection("closed");
      return;
    }
    if (current.source !== (liveConfig.mock ? "mock" : "service")) {
      setConnection("error");
      setConnectionNote("此任务属于另一种连接模式，当前仅可回放已存事件。");
      return;
    }
    const controller = new AbortController();
    void followEvents({
      jobId: current.id,
      url: eventURL(current.id),
      token: liveToken(),
      fetcher: streamFetcher,
      lastSequence: () => ref.current?.events.length || 0,
      terminal: () => ref.current?.status !== "running",
      onEvent: (e) => {
        const next = append(ref.current!, e);
        if (next !== ref.current) commit(next);
      },
      onState: (state, note) => {
        setConnection(state);
        setConnectionNote(note || "");
      },
      signal: controller.signal,
      onReconnectControl: (fn) => {
        drop.current = fn;
      },
    }).catch((e) => {
      setConnection("error");
      setConnectionNote(String(e));
    });
    return () => {
      controller.abort();
      drop.current = () => {};
    };
  }, [job?.id, generation, commit]);
  useEffect(() => {
    if (!playing || !job) return;
    let last = performance.now();
    const timer = setInterval(() => {
      const current = ref.current;
      if (!current) return;
      const now = performance.now(),
        delta = now - last;
      last = now;
      const base = Date.parse(current.createdAt),
        max = current.events.length
          ? (current.events.at(-1)!.t_ms ??
            Date.parse(current.events.at(-1)!.timestamp) - base)
          : 0;
      position.current = Math.min(max, position.current + delta * speed);
      setCursor((old) => {
        let n = old;
        while (
          n < current.events.length &&
          (current.events[n].t_ms ??
            Date.parse(current.events[n].timestamp) - base) <= position.current
        )
          n++;
        if (n === current.events.length && current.status !== "running")
          setPlaying(false);
        return n;
      });
    }, 40);
    return () => clearInterval(timer);
  }, [playing, speed, job?.id]);
  const start = async (fail = false) => {
    setBusy(true);
    setError("");
    try {
      const created = await createJob(bridge, fail);
      const next = jobSchema.parse({
        id: created.id,
        bridgeId: bridge.id,
        createdAt: created.createdAt,
        source: liveConfig.mock ? "mock" : "service",
        events: [],
        status: "running",
      });
      commit(next);
      position.current = 0;
      setCursor(0);
      setPlaying(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "无法创建任务");
    } finally {
      setBusy(false);
    }
  };
  const loadSupplied = () => {
    try {
      const createdAt = new Date(
        Date.parse(syntheticRun.events[0].ts) - syntheticRun.events[0].t_ms,
      ).toISOString();
      const next = jobSchema.parse({
        id: syntheticRun.meta.job_id,
        bridgeId: syntheticRun.meta.bridge_id,
        createdAt,
        source: "mock",
        events: suppliedEvents(syntheticRun.meta.job_id, createdAt),
        status: "done",
      });
      commit(next);
      position.current = 0;
      setCursor(0);
      setPlaying(true);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  };
  const select = (id: string) => {
    try {
      const next = loadRecords(localStorage).find((j) => j.id === id);
      if (!next) throw new Error("Stored job not found");
      ref.current = next;
      setJob(next);
      position.current = 0;
      setCursor(0);
      setPlaying(false);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  };
  const seek = (n: number) => {
    const current = ref.current;
    if (!current) return;
    const next = Math.max(0, Math.min(n, current.events.length));
    position.current = next
      ? (current.events[next - 1].t_ms ??
        Date.parse(current.events[next - 1].timestamp) -
          Date.parse(current.createdAt))
      : 0;
    setCursor(next);
    setPlaying(false);
  };
  const replay = () => {
    position.current = 0;
    setCursor(0);
    setPlaying(true);
  };
  const cancel = async () => {
    if (!job) return;
    setBusy(true);
    try {
      await cancelJob(job.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };
  return {
    job,
    archives,
    error,
    setError,
    connection,
    connectionNote,
    cursor,
    playing,
    setPlaying,
    speed,
    setSpeed,
    busy,
    start,
    loadSupplied,
    select,
    seek,
    replay,
    cancel,
    reconnect: () => setGeneration((v) => v + 1),
    disconnect: () => drop.current(),
  };
}
