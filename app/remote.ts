export const api = "http://127.0.0.1:57481";
export type Identity = {
  owner: string;
  alias: string;
  token: string;
  until: number;
  stamp: string;
};
export function current(): Identity {
  const guest = { owner: "guest", stamp: "initial", alias: "ゲスト", until: 0, token: "" };
  const raw = localStorage.getItem("identity");
  if (raw === null) return guest;
  try {
    const id = JSON.parse(raw);
    if (typeof id.stamp !== "string" || !id.stamp) throw Error();
    if (id.owner === "guest" && !id.token) return { ...guest, stamp: id.stamp };
    // Local consistency check only. The API verifies signature and live session.
    const encoded = id.token.split(".")[1].replaceAll("-", "+").replaceAll("_", "/");
    const claims = JSON.parse(atob(encoded));
    if (
      typeof id.owner === "string" &&
      id.owner === claims.sub &&
      claims.exp * 1000 === id.until &&
      claims.role === "authenticated" &&
      claims.email === id.alias + "@example.test"
    )
      return id;
  } catch {}
  return { ...guest, stamp: "unknown", alias: "本人不明・ゲストのみ（再ログインしてください）" };
}
export function active(s: Identity) {
  const live = current();
  return live.stamp === s.stamp && live.owner === s.owner && live.token === s.token;
}
export const online = (s: Identity) =>
  active(s) && navigator.onLine && !!s.token && Date.now() < s.until;
export async function request(s: Identity, path: string, data?: object, auth = true) {
  if (location.origin !== "http://127.0.0.1:57490") throw Error("実験用ローカル環境専用です");
  const key = await (
    await fetch("/client", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
    })
  ).json();
  if (!key || !active(s) || (auth && !online(s)))
    throw Error("接続と本人ログインを確認してください");
  const headers = new Headers({ apikey: key });
  if (auth) headers.set("authorization", "Bearer " + s.token);
  if (data) headers.set("content-type", data instanceof Blob ? "image/jpeg" : "application/json");
  const r = await fetch(api + path, {
    method: data ? "POST" : "GET",
    headers,
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    body: data instanceof Blob ? data : data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  if (!active(s) || (auth && !online(s))) throw Error("本人または接続が変わりました");
  if (!r.ok) {
    if (auth && (r.status === 401 || r.status === 403))
      throw Error("失効または権限なし。同じ本人で再ログインしてください");
    throw Error("受付未確認。入力・参加資格・同期状況を確認してください");
  }
  return r;
}
export async function rpc<T>(s: Identity, name: string, data = {}): Promise<T> {
  const body = await (await request(s, "/rest/v1/rpc/" + name, data)).text();
  const result = body ? JSON.parse(body) : null;
  if (!online(s)) throw Error("ログインを確認してください");
  return result;
}
export async function login(
  s: Identity,
  alias: string,
  password: string,
  signup: boolean,
): Promise<Identity> {
  if (!/^[a-z][a-z0-9]{2,19}$/.test(alias) || password.length < 8)
    throw Error("合成IDは英小文字開始の英数字3〜20字、パスワードは8字以上");
  const res = await request(
    s,
    signup ? "/auth/v1/signup" : "/auth/v1/token?grant_type=password",
    { email: alias + "@example.test", password },
    false,
  );
  const a = await res.json();
  if (!active(s)) throw Error("本人が変わりました");
  if (!a.access_token || !a.user.id || !a.expires_at) throw Error("ログインできません");
  return {
    owner: a.user.id,
    token: a.access_token,
    alias,
    until: a.expires_at * 1000,
    stamp: crypto.randomUUID(),
  };
}
export async function preview(photo: Blob) {
  const bmp = await createImageBitmap(photo);
  const c = document.createElement("canvas");
  const scale = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close();
  return new Promise<Blob>((ok, bad) =>
    c.toBlob((b) => (b ? ok(b) : bad(Error("変換失敗"))), "image/jpeg", 0.72),
  );
}
