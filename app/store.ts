export interface Body {
  id: string;
  field: string;
  at: string;
  memo: string;
  name: string;
  place: string;
  event: string | null;
  image: string | null;
}
export interface Payload extends Body {
  op: string;
  expected: number;
}
export interface Note extends Body {
  owner: string;
  rev: number;
  version: number;
  dirty: boolean;
  trash: boolean;
  photo?: Blob;
  hash?: string;
  size?: number;
  staged?: string;
  pending?: Payload;
  upload?: { id: string; hash: string };
  title?: string;
}
export interface Field {
  id: string;
  owner: string;
  title: string;
  rev: number;
}
export const uuid = () => crypto.randomUUID();
export async function digest(blob: Blob) {
  const h = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function payload(n: Note): Payload {
  const { id, field, at, memo, name, place, event, image } = n;
  return { id, field, at, memo, name, place, event, image, op: uuid(), expected: n.version };
}
const database = () =>
  new Promise<IDBDatabase>((ok, bad) => {
    const q = indexedDB.open("field-lite", 1);
    q.onupgradeneeded = () => q.result.createObjectStore("book", { keyPath: "id" });
    q.onsuccess = () => ok(q.result);
    q.onerror = () => bad(q.error);
  });
export async function all() {
  const db = await database();
  try {
    return await new Promise<(Note | Field)[]>((ok, bad) => {
      const q = db.transaction("book").objectStore("book").getAll();
      q.onsuccess = () => ok(q.result);
      q.onerror = () => bad(q.error);
    });
  } finally {
    db.close();
  }
}
export async function verifyPhoto(n: Note) {
  if (n.photo && (n.size !== n.photo.size || n.hash !== (await digest(n.photo))))
    throw Error("原本が初回と一致しません。訂正・送信を中止しました");
}
export async function move(rows: Note[], owner: string, valid: () => boolean) {
  if (!rows.length) return;
  for (const n of rows) await verifyPhoto(n);
  const db = await database();
  try {
    await new Promise<void>((ok, bad) => {
      const tx = db.transaction("book", "readwrite", { durability: "strict" });
      tx.onabort = () => bad(Error("移動できません。ゲスト側を開き直してください"));
      tx.oncomplete = () => ok();
      const store = tx.objectStore("book");
      for (const n of rows) {
        const q = store.get(n.id);
        q.onsuccess = () => {
          if (!valid() || q.result?.owner !== "guest" || q.result.rev !== n.rev) return tx.abort();
          store.put({ ...q.result, owner, rev: n.rev + 1, moved: true });
        };
      }
    });
  } finally {
    db.close();
  }
}
export async function put<T extends Note | Field>(value: T, valid: () => boolean) {
  const db = await database();
  const next = { ...value, rev: value.rev + 1 };
  try {
    await new Promise<void>((ok, bad) => {
      const tx = db.transaction("book", "readwrite", { durability: "strict" });
      tx.onabort = () => bad(tx.error || Error("別画面で変更されました。開き直してください"));
      tx.oncomplete = () => ok();
      const store = tx.objectStore("book");
      const prior = store.get(value.id);
      prior.onsuccess = () => {
        if (!valid() || (prior.result?.rev ?? 0) !== value.rev) return tx.abort();
        store.put(next);
      };
    });
    const back = await new Promise<T>((ok, bad) => {
      const q = db.transaction("book").objectStore("book").get(value.id);
      q.onerror = () => bad(q.error);
      q.onsuccess = () => ok(q.result);
    });
    if (
      !valid() ||
      JSON.stringify(back) !== JSON.stringify(next) ||
      ("photo" in next &&
        next.photo &&
        (!("photo" in back) ||
          !back.photo ||
          back.photo.size !== next.photo.size ||
          (await digest(back.photo)) !== next.hash))
    )
      throw Error("読戻し未確認。写真帳で確認してください");
    if (!valid()) throw Error("本人が変わりました");
    return back;
  } finally {
    db.close();
  }
}
