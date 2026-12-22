import type { Cycle } from "./engine";

export type Saved = { cycle: Cycle; serial: number };
let opening: Promise<IDBDatabase> | undefined;
function db() {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("bridge-modal-iterations", 1);
    r.onupgradeneeded = () => {
      const store = r.result.createObjectStore("cycles", { keyPath: "id" });
      store.createIndex("byScope", "scope");
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(Error("storage"));
  }));
}
export async function historyFor(scope: string): Promise<Saved[]> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const q = d.transaction("cycles").objectStore("cycles").index("byScope").getAll(scope);
    q.onsuccess = () => resolve(q.result.sort((a, b) => b.cycle.started - a.cycle.started));
    q.onerror = () => reject(q.error);
  });
}
// Only one tab may advance a given approval. A failed write must stop the loop.
export async function commit(cycle: Cycle, previous: number): Promise<Saved> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const tx = d.transaction("cycles", "readwrite"),
      store = tx.objectStore("cycles");
    const get = store.get(cycle.id);
    const value = { cycle, serial: previous + 1 };
    get.onsuccess = () => {
      if ((get.result?.serial ?? 0) !== previous) {
        reject(Error("conflict"));
        tx.abort();
        return;
      }
      store.put({ ...value, id: cycle.id, scope: cycle.scope.key });
    };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(tx.error ?? Error("storage"));
  });
}
