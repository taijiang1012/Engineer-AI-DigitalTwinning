import type { StoredResultRecord } from "./types";

const DB_NAME = "smartbridge-fea-results-v1";
const DB_VERSION = 1;
const STORE_NAME = "results";

// In-memory fallback if IndexedDB is unavailable (e.g., restricted context).
const memoryFallback = new Map<string, StoredResultRecord>();

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("byBridge", "bridgeId", { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

export async function listResults(bridgeId: string): Promise<StoredResultRecord[]> {
  if (!hasIndexedDb()) {
    return [...memoryFallback.values()]
      .filter((r) => r.bridgeId === bridgeId)
      .sort((a, b) => a.importedAt.localeCompare(b.importedAt));
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readonly");
    const store = tx.objectStore(STORE_NAME);
    const idx = store.index("byBridge");
    const req = idx.getAll(bridgeId);
    req.onsuccess = () => {
      const rows = (req.result as StoredResultRecord[]).sort((a, b) =>
        a.importedAt.localeCompare(b.importedAt),
      );
      resolve(rows);
    };
    req.onerror = () => reject(req.error ?? new Error("IndexedDB read failed"));
  });
}

export async function saveResult(record: StoredResultRecord): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallback.set(record.id, record);
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("IndexedDB write failed"));
  });
}

export async function deleteResult(id: string): Promise<void> {
  if (!hasIndexedDb()) {
    memoryFallback.delete(id);
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error ?? new Error("IndexedDB delete failed"));
  });
}

export async function renameResult(id: string, label: string): Promise<void> {
  if (!hasIndexedDb()) {
    const cur = memoryFallback.get(id);
    if (cur) memoryFallback.set(id, { ...cur, label });
    return;
  }
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const cur = getReq.result as StoredResultRecord | undefined;
      if (!cur) return resolve();
      const putReq = store.put({ ...cur, label });
      putReq.onsuccess = () => resolve();
      putReq.onerror = () => reject(putReq.error ?? new Error("IndexedDB rename failed"));
    };
    getReq.onerror = () => reject(getReq.error ?? new Error("IndexedDB get failed"));
  });
}
