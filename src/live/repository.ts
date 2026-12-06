import {
  acceptEvent,
  jobSchema,
  type RecordedJob,
  type ProgressEvent,
} from "./protocol";
export const recordKey = "smartbridge.event-recordings.v1";
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}
export function loadRecords(storage: StorageLike): RecordedJob[] {
  const raw = storage.getItem(recordKey);
  if (!raw) return [];
  const rows = jobSchema.array().parse(JSON.parse(raw));
  for (const row of rows) {
    const checked: ProgressEvent[] = [];
    for (const e of row.events) {
      if (acceptEvent(checked, e, row.id)) checked.push(e);
    }
    const statusEvent = [...checked]
      .reverse()
      .find((e) => e.type === "job.status");
    if (
      statusEvent?.type === "job.status" &&
      statusEvent.payload.status !== row.status
    )
      throw new Error("Stored job status does not match event log");
  }
  return rows;
}
export function saveRecord(storage: StorageLike, record: RecordedJob) {
  const rows = loadRecords(storage),
    index = rows.findIndex((j) => j.id === record.id);
  if (index < 0) rows.push(record);
  else rows[index] = record;
  storage.setItem(recordKey, JSON.stringify(rows));
}
export function append(record: RecordedJob, raw: unknown) {
  const e = acceptEvent(record.events, raw, record.id);
  if (!e) return record;
  if (Date.parse(e.timestamp) < Date.parse(record.createdAt))
    throw new Error("Event predates job creation");
  return {
    ...record,
    events: [...record.events, e],
    status: e.type === "job.status" ? e.payload.status : record.status,
  };
}
