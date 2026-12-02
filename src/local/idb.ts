// A small key-value store on top of IndexedDB: one database per account, one
// object store. update() reads and writes several keys in a single transaction,
// so two tabs adding changes at the same moment cannot hand out the same number.

const STORE = 'kv';

function promised<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export interface KV {
  get<T>(keys: string[]): Promise<(T | undefined)[]>;
  /** Read `keys`, hand their values to `change`, and write back what it returns, all in one transaction. */
  update<T extends unknown[]>(keys: string[], change: (values: T) => T): Promise<T>;
  close(): void;
}

export async function openKV(name: string): Promise<KV> {
  const request = indexedDB.open(name, 1);
  request.onupgradeneeded = () => request.result.createObjectStore(STORE);
  const db = await promised(request);
  // Another tab is deleting this database (signing out): let it.
  db.onversionchange = () => db.close();

  return {
    async get<T>(keys: string[]) {
      const store = db.transaction(STORE, 'readonly').objectStore(STORE);
      return Promise.all(keys.map((key) => promised(store.get(key) as IDBRequest<T | undefined>)));
    },

    update<T extends unknown[]>(keys: string[], change: (values: T) => T) {
      return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, 'readwrite');
        const store = tx.objectStore(STORE);
        const values: unknown[] = [];
        let read = 0;
        let result: T;
        keys.forEach((key, i) => {
          const get = store.get(key);
          get.onsuccess = () => {
            values[i] = get.result;
            if (++read < keys.length) return;
            try {
              result = change(values as T);
              keys.forEach((k, j) => store.put(result[j], k));
            } catch (error) {
              tx.abort();
              reject(error);
            }
          };
        });
        tx.oncomplete = () => resolve(result);
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('Could not save on this device.'));
      });
    },

    close: () => db.close(),
  };
}

export function deleteKV(name: string): Promise<void> {
  return new Promise((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}
