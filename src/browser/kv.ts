import type { Schema } from './schema';

const DB_NAME = 'nudge';
const STORE = 'kv';

let opened: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.addEventListener('upgradeneeded', () => request.result.createObjectStore(STORE));
    request.addEventListener('success', () => {
      const db = request.result;
      db.addEventListener('close', () => (opened = undefined));
      db.addEventListener('versionchange', () => {
        db.close();
        opened = undefined;
      });
      resolve(db);
    });
    request.addEventListener('error', () => reject(request.error ?? new Error('could not open IndexedDB')));
  }).catch((error: unknown) => {
    opened = undefined;
    throw error;
  });
  return opened;
}

async function transact<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => () => T): Promise<T> {
  const transaction = (await database()).transaction(STORE, mode);
  const result = work(transaction.objectStore(STORE));
  return new Promise((resolve, reject) => {
    transaction.addEventListener('complete', () => resolve(result()));
    transaction.addEventListener('error', () => reject(transaction.error ?? new Error('IndexedDB transaction failed')));
    transaction.addEventListener('abort', () =>
      reject(transaction.error ?? new Error('IndexedDB transaction aborted')),
    );
  });
}

export function get<K extends keyof Schema>(key: K): Promise<Schema[K] | undefined> {
  return transact('readonly', (store) => {
    const request: IDBRequest<Schema[K] | undefined> = store.get(key);
    return () => request.result;
  });
}

export function set<K extends keyof Schema>(key: K, value: Schema[K]): Promise<void> {
  return transact('readwrite', (store) => {
    store.put(value, key);
    return () => undefined;
  });
}

export function update<K extends keyof Schema>(
  key: K,
  change: (current: Schema[K] | undefined) => Schema[K],
): Promise<Schema[K]> {
  return transact('readwrite', (store) => {
    let next: Schema[K] | undefined;
    const read: IDBRequest<Schema[K] | undefined> = store.get(key);
    read.addEventListener('success', () => {
      next = change(read.result);
      store.put(next, key);
    });
    return () => {
      if (next === undefined) throw new Error(`update of ${key} did not run`);
      return next;
    };
  });
}

/** Like `update`, but only for a stored value, and writes nothing when `change` returns the value it was given. */
export function amend<K extends keyof Schema>(
  key: K,
  change: (current: Schema[K]) => Schema[K],
): Promise<Schema[K] | undefined> {
  return transact('readwrite', (store) => {
    let next: Schema[K] | undefined;
    const read: IDBRequest<Schema[K] | undefined> = store.get(key);
    read.addEventListener('success', () => {
      if (read.result === undefined) return;
      next = change(read.result);
      if (next !== read.result) store.put(next, key);
    });
    return () => next;
  });
}

export function remove(key: keyof Schema): Promise<void> {
  return transact('readwrite', (store) => {
    store.delete(key);
    return () => undefined;
  });
}

export function clearAllBut(kept: readonly (keyof Schema)[]): Promise<void> {
  const keep = new Set<IDBValidKey>(kept);
  return transact('readwrite', (store) => {
    const keys = store.getAllKeys();
    keys.addEventListener('success', () => {
      for (const key of keys.result) if (!keep.has(key)) store.delete(key);
    });
    return () => undefined;
  });
}

/** Like `update`, for two keys in one transaction; a first value of undefined leaves that key as it was. */
export function updatePair<A extends keyof Schema, B extends keyof Schema>(
  first: A,
  second: B,
  change: (a: Schema[A] | undefined, b: Schema[B] | undefined) => [Schema[A] | undefined, Schema[B]],
): Promise<Schema[B]> {
  return transact('readwrite', (store) => {
    let next: Schema[B] | undefined;
    const readA: IDBRequest<Schema[A] | undefined> = store.get(first);
    const readB: IDBRequest<Schema[B] | undefined> = store.get(second);
    readB.addEventListener('success', () => {
      const [a, b] = change(readA.result, readB.result);
      if (a !== undefined) store.put(a, first);
      store.put(b, second);
      next = b;
    });
    return () => {
      if (next === undefined) throw new Error(`update of ${first} and ${second} did not run`);
      return next;
    };
  });
}
