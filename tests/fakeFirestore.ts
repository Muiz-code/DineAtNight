/**
 * Minimal in-memory stand-in for the Firebase Admin Firestore API, covering
 * only what lib/payments.ts and lib/scanners.ts use: collection().get(),
 * collection().doc().get/create/set/update/delete, getAll(), and
 * runTransaction() with tx.get/tx.set/tx.update/tx.delete.
 *
 * Plain field values are merged into the store; FieldValue sentinels
 * (increment, serverTimestamp) are recorded in `updates` for assertions.
 */

import { FieldValue } from "firebase-admin/firestore";

type Data = Record<string, unknown>;

export function createFakeFirestore(seed: Record<string, Data> = {}) {
  const store = new Map<string, Data>(Object.entries(seed).map(([k, v]) => [k, { ...v }]));
  const updates: { path: string; data: Data }[] = [];

  const snapshot = (id: string, data: Data | undefined) => ({
    id,
    exists: data !== undefined,
    data: () => (data ? { ...data } : undefined),
    get: (key: string) => data?.[key],
  });

  const plain = (data: Data) =>
    Object.fromEntries(Object.entries(data).filter(([, v]) => !(v instanceof FieldValue)));

  const applySet = (path: string, data: Data, merge = false) => {
    updates.push({ path, data });
    store.set(path, merge ? { ...(store.get(path) ?? {}), ...plain(data) } : plain(data));
  };

  const applyUpdate = (path: string, data: Data) => {
    updates.push({ path, data });
    const current = store.get(path);
    if (!current) throw new Error(`No document to update: ${path}`);
    for (const [k, v] of Object.entries(data)) {
      if (v instanceof FieldValue && v.isEqual(FieldValue.delete())) {
        // FieldValue.delete(), also on a dotted path ("pushSubs.abc")
        const parts = k.split(".");
        let obj: Data | undefined = current;
        for (const p of parts.slice(0, -1)) obj = obj?.[p] as Data | undefined;
        if (obj) delete obj[parts.at(-1)!];
      } else if (!(v instanceof FieldValue)) current[k] = v;
    }
  };

  const docRef = (collection: string, id: string) => {
    const path = `${collection}/${id}`;
    return {
      id,
      path,
      get: async () => snapshot(id, store.get(path)),
      create: async (data: Data) => {
        if (store.has(path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
        store.set(path, { ...data });
      },
      set: async (data: Data, opts?: { merge?: boolean }) => applySet(path, data, opts?.merge),
      update: async (data: Data) => applyUpdate(path, data),
      delete: async () => void store.delete(path),
    };
  };
  type DocRef = ReturnType<typeof docRef>;

  type Query = {
    where: (field: string, op: string, value: unknown) => Query;
    orderBy: (field: string, dir?: "asc" | "desc") => Query;
    limit: (n: number) => Query;
    get: () => Promise<{ docs: (ReturnType<typeof snapshot> & { ref: DocRef })[] }>;
  };
  type QueryOpts = { filters: [string, string, unknown][]; order?: [string, "asc" | "desc"]; max?: number };
  // Supports "==" and "in", one orderBy (numbers/strings) and limit
  const queryRef = (collection: string, q: QueryOpts = { filters: [] }): Query => ({
    where: (field, op, value) => queryRef(collection, { ...q, filters: [...q.filters, [field, op, value]] }),
    orderBy: (field, dir = "asc") => queryRef(collection, { ...q, order: [field, dir] }),
    limit: (n) => queryRef(collection, { ...q, max: n }),
    get: async () => {
      let rows = [...store.entries()].filter(([path, data]) => path.startsWith(collection + "/") && !path.slice(collection.length + 1).includes("/") && q.filters.every(([field, op, value]) => op === "in" ? (value as unknown[]).includes(data[field]) : data[field] === value));
      if (q.order) {
        const [field, dir] = q.order;
        rows = rows.filter(([, d]) => d[field] !== undefined).sort(([, a], [, b]) => ((a[field] as number) < (b[field] as number) ? -1 : (a[field] as number) > (b[field] as number) ? 1 : 0) * (dir === "desc" ? -1 : 1));
      }
      if (q.max !== undefined) rows = rows.slice(0, q.max);
      return { docs: rows.map(([path, data]) => { const id = path.slice(collection.length + 1); return { ...snapshot(id, data), ref: docRef(collection, id) }; }) };
    },
  });
  let queue = Promise.resolve();
  const db = {
    collection: (collection: string) => ({
      ...queryRef(collection),
      // doc() with no id gets a new random id, like Firestore
      doc: (id?: string) => docRef(collection, id ?? `auto${Math.random().toString(36).slice(2, 12)}`),
      get: async () => ({
        docs: [...store.entries()]
          .filter(([path]) => path.startsWith(`${collection}/`))
          .map(([path, data]) => {
            const id = path.slice(collection.length + 1);
            return { ...snapshot(id, data), ref: docRef(collection, id) };
          }),
      }),
    }),
    getAll: (...refs: DocRef[]) => Promise.all(refs.map((r) => r.get())),
    // Batched writes, applied together on commit
    batch: () => {
      const ops: (() => void)[] = [];
      const b = {
        update: (ref: DocRef, data: Data) => (ops.push(() => applyUpdate(ref.path, data)), b),
        set: (ref: DocRef, data: Data, opts?: { merge?: boolean }) => (ops.push(() => applySet(ref.path, data, opts?.merge)), b),
        delete: (ref: DocRef) => (ops.push(() => void store.delete(ref.path)), b),
        commit: async () => ops.forEach((op) => op()),
      };
      return b;
    },
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      const previous = queue;
      let release!: () => void;
      queue = new Promise<void>(resolve => { release = resolve; });
      await previous;
      try {
      // Writes are buffered and applied only if the callback succeeds, like Firestore
      const pending: (() => void)[] = [];
      const tx = {
        get: (ref: { get: () => Promise<unknown> }) => ref.get(),
        getAll: (...refs: DocRef[]) => Promise.all(refs.map((r) => r.get())),
        update: (ref: DocRef, data: Data) => void pending.push(() => applyUpdate(ref.path, data)),
        set: (ref: DocRef, data: Data, opts?: { merge?: boolean }) =>
          void pending.push(() => applySet(ref.path, data, opts?.merge)),
        delete: (ref: DocRef) => void pending.push(() => void store.delete(ref.path)),
        create: (ref: DocRef, data: Data) =>
          void pending.push(() => {
            if (store.has(ref.path)) throw Object.assign(new Error("ALREADY_EXISTS"), { code: 6 });
            applySet(ref.path, data);
          }),
      };
      const result = await fn(tx);
      for (const apply of pending) apply();
      return result;
      } finally { release(); }
    },
  };

  return { db, store, updates };
}
