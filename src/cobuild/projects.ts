import type { AgentCheckpoint, Transport } from "./agent";

// Browser-local engineering data. Keep the transport (PDF bytes and API
// credentials) out of both stores. One transaction updates the index and task.
export type ProjectInfo = {
  id: string;
  name: string;
  locale: "en" | "zh-CN";
  kind: Transport["kind"];
  drawing?: string;
  updated: number;
  versions: number;
  serial: number;
};
export type SavedProject = ProjectInfo & { checkpoint: AgentCheckpoint };

let opening: Promise<IDBDatabase> | undefined;
function db() {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("bridge-co-build", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("projects", { keyPath: "id" });
      request.result.createObjectStore("index", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error("Database blocked"));
  }));
}

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
export async function listProjects(): Promise<ProjectInfo[]> {
  const all: ProjectInfo[] = await read((await db()).transaction("index").objectStore("index").getAll());
  return all.sort((a, b) => b.updated - a.updated);
}
export async function openProject(id: string): Promise<SavedProject | undefined> {
  return read((await db()).transaction("projects").objectStore("projects").get(id));
}

export async function saveProject(info: ProjectInfo, checkpoint: AgentCheckpoint) {
  const database = await db();
  return new Promise<ProjectInfo>((resolve, reject) => {
    const tx = database.transaction(["index", "projects"], "readwrite");
    const index = tx.objectStore("index");
    const check = index.get(info.id);
    const next = { ...info, serial: info.serial + 1, updated: Date.now(), versions: checkpoint.state.runs.length };
    check.onsuccess = () => {
      if ((check.result?.serial ?? 0) !== info.serial) {
        reject(Error("conflict"));
        tx.abort();
        return;
      }
      index.put(next);
      tx.objectStore("projects").put({ ...next, checkpoint });
    };
    tx.oncomplete = () => resolve(next);
    tx.onabort = () => reject(tx.error ?? Error("Storage unavailable"));
  });
}

export async function drawingId(base64: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(base64));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
