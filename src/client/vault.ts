import type { VaultBox, VaultDelta } from "../shared/vault";

const DB = "harbor-vault";
const STORE = "boxes";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function keyOf(profileId: string, accountId: string) {
  return `${profileId}:${accountId}`;
}

export async function loadVault(profileId: string): Promise<VaultBox[]> {
  if (!profileId) return [];
  const db = await openDb();
  const rows = await new Promise<VaultBox[]>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const store = tx.objectStore(STORE);
    const request = store.getAll();
    const keys = store.getAllKeys();
    request.onerror = () => reject(request.error);
    keys.onerror = () => reject(keys.error);
    tx.oncomplete = () => {
      const prefix = `${profileId}:`;
      const out: VaultBox[] = [];
      const keyList = (keys.result || []) as IDBValidKey[];
      const values = request.result || [];
      keyList.forEach((key, index) => {
        if (String(key).startsWith(prefix) && values[index]) out.push(values[index] as VaultBox);
      });
      resolve(out);
    };
  });
  db.close();
  return rows;
}

export async function putBox(profileId: string, box: VaultBox) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(box, keyOf(profileId, box.id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function removeBox(profileId: string, accountId: string) {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(keyOf(profileId, accountId));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export async function applyVaultDelta(profileId: string, delta?: VaultDelta) {
  if (!profileId || !delta) return;
  for (const id of delta.remove || []) await removeBox(profileId, id);
  for (const box of delta.upsert || []) await putBox(profileId, box);
}

/** Mark one saved login as the one in use. Others for that site stay signed in. */
export async function selectAccountLocal(profileId: string, accountId: string): Promise<VaultBox[]> {
  const all = await loadVault(profileId);
  const chosen = all.find((item) => item.id === accountId);
  if (!chosen) return all;
  for (const item of all) {
    if (item.platform === chosen.platform) {
      item.selected = item.id === accountId;
      await putBox(profileId, item);
    }
  }
  return loadVault(profileId);
}
