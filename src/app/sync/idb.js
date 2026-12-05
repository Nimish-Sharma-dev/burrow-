// Tiny IndexedDB key/value store. Holds each note's CRDT state so merges survive restarts.
let dbp = null;
function open() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const r = indexedDB.open('burrow-sync', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbp;
}
const run = async (mode, fn) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('kv', mode);
    const req = fn(tx.objectStore('kv'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
};
export const get = (k) => run('readonly', (s) => s.get(k));
export const set = (k, v) => run('readwrite', (s) => s.put(v, k));
export const del = (k) => run('readwrite', (s) => s.delete(k));
export const keys = (prefix) => run('readonly', (s) => s.getAllKeys(IDBKeyRange.bound(prefix, prefix + '\uffff')));
