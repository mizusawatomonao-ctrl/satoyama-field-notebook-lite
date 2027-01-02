import {albumName, albums, attachment, digest, filename, formats, hex, kind, pack, unpack, uuid, video, type Receipt} from "./vault.js";
// This entry has no remote client. Only the dedicated device namespace is visible.
type Entry = {
  id: string;
  owner: "local";
  rev: number;
  trash?: boolean;
  at: string;
  memo: string;
  name: string;
  place: string;
  photo?: Blob;
  thumb?: Blob;
  size?: number;
  hash?: string;
  mediaId?: string;
  mime?: string;
  previewHash?: string;
  receipt?: Receipt;
  history?: {rev:number; at:string; name:string; memo:string; place:string}[];
  candidates?: string[];
  dataset?: string;
};
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const main = document.querySelector("main")!;
const val = (id: string) => $<HTMLInputElement>(id).value;
const urls: string[] = [];
let busy = false;
let hasUnsavedInput: (() => boolean) | undefined;
let blocked = false;
let ready = false;
let update = false;
let broken = false;
const syntheticRemoval = false;
const basicOnly = false;
const day = (iso: string) => new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0,16).replace("T"," ");

function reset() {
  hasUnsavedInput = undefined;
  watch = undefined;
  main.querySelector("dialog")?.close();
  main.replaceChildren();
  $("message").textContent = "";
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
}
function valid() {
  if (blocked) return false;
  let issue = "";
  try {
    if (!window.isSecureContext || window.top !== window || location.origin !== "http://127.0.0.1:58632" ||
        !["/","/index.html"].includes(location.pathname) || location.search || location.hash) {
      issue = "森の手帖の専用アドレスで開いてください";
    } else if (localStorage.getItem("device-locked") !== null) {
      issue = "利用停止中。端末の記録は保持しています";
    } else if (localStorage.getItem("identity") !== null) {
      issue = "別の利用情報があります。本人を確認できないため表示を停止しました";
    }
  } catch { issue = "保存域を利用できません"; }
  if (!issue) return true;
  blocked = true;
  reset();
  $("status").textContent = issue;
  document.querySelector("nav")!.replaceChildren();
  document.querySelector("nav")!.style.display = "none";
  return false;
}
function status() {
  if (!valid()) return;
  $("status").textContent = (navigator.onLine ? "接続あり" : "圏外") + " ｜ " +
    (ready ? "圏外準備済" : broken ? "圏外準備未完了。接続して開き直してください" : "圏外準備中") +
    (update ? " ｜ 更新があります。入力を保存し、全タブを閉じて開き直してください" : "");
}
function say(text: string) {
  if (valid()) $("message").textContent = text;
}
async function run(task: () => unknown) {
  if (busy || !valid()) return;
  busy = true;
  main.inert = true;
  document.querySelector("nav")!.inert = true;
  try { await task(); }
  catch (e) {
    say(e instanceof Error && /[ぁ-龠]/.test(e.message)
      ? e.message : "処理を確認できません。空き容量を確認してやり直してください");
  } finally {
    busy = false;
    main.inert = false;
    document.querySelector("nav")!.inert = false;
    if (postponed) void recheck();
  }
}
function view(tab: string, html: string) {
  reset();
  for (const button of document.querySelectorAll("nav button")) {
    button.setAttribute("aria-current", String(tab === button.id));
  }
  main.innerHTML = html;
  window.scrollTo(0,0);
}
function tag<K extends keyof HTMLElementTagNameMap>(parent:HTMLElement, key:K, text = "") {
  const el = document.createElement(key);
  el.textContent = text;
  parent.append(el);
  return el;
}
function button(parent:HTMLElement, label:string, task:()=>unknown) {
  const b = tag(parent, "button", label);
  b.onclick = () => { if (b.isConnected) void run(task); };
  return b;
}
function imageUrl(blob:Blob) {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  return url;
}
function picture(parent:HTMLElement, blob:Blob, lazy = false) {
  const img = tag(parent,"img");
  img.alt = "観察写真";
  if (lazy) img.loading = "lazy";
  img.src = imageUrl(blob);
  return img;
}
async function thumbnail(blob: Blob) {
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  try {
    const ratio = Math.min(0.75, 640 / Math.max(bitmap.width,bitmap.height));
    canvas.width = Math.max(1,Math.floor(bitmap.width * ratio));
    canvas.height = Math.max(1,Math.floor(bitmap.height * ratio));
    canvas.getContext("2d")!.drawImage(bitmap,0,0,canvas.width,canvas.height);
  } finally { bitmap.close(); }
  return new Promise<Blob>((ok,bad) =>
    canvas.toBlob(b => b ? ok(b) : bad(Error("変換できません")), "image/jpeg",0.72));
}
function database() {
  return new Promise<IDBDatabase>((ok,bad) => {
    if (!valid()) return bad(Error());
    const q = indexedDB.open("device-notes",1);
    q.onupgradeneeded = () => q.result.createObjectStore("entries", {keyPath:"id"});
    q.onsuccess = () => ok(q.result);
    q.onerror = () => bad(q.error);
  });
}
const read = <T>(q:IDBRequest<T>) => new Promise<T>((ok,bad) => {
  q.onsuccess = () => ok(q.result);
  q.onerror = () => bad(q.error);
});
function belongs(n:Entry) {
  if (!n || n.owner !== "local" || ("trash" in n && typeof n.trash !== "boolean") || !Number.isSafeInteger(n.rev) || n.rev < 1 ||
      !/^[a-f0-9-]{36}$/.test(n.id) || !Number.isFinite(Date.parse(n.at)) ||
      ![n.at,n.id,n.name,n.memo,n.place].every(x => typeof x === "string") ||
      !Object.keys(n).every(k =>
        ["owner","rev","at","id","memo","name","place","photo","size","hash","thumb","trash",
          "mediaId","mime","previewHash","receipt","history","candidates","dataset"].includes(k))) return false;
  if(n.history!==undefined && (!Array.isArray(n.history) || !n.history.every(h=>h &&
    Number.isSafeInteger(h.rev) && h.rev<n.rev && [h.at,h.name,h.memo,h.place].every(v=>typeof v==="string") &&
    Object.keys(h).every(k=>["rev","at","name","memo","place"].includes(k))))) return false;
  if(n.candidates!==undefined && (!Array.isArray(n.candidates)||n.candidates.some(x=>typeof x!=="string")))return false;
  if(n.dataset!==undefined && typeof n.dataset!=="string")return false;
  if(n.receipt!==undefined && (!n.receipt || typeof n.receipt.bundle!=="string" ||
    !hex(n.receipt.sha) || !Number.isSafeInteger(n.receipt.rev) || n.receipt.rev>=n.rev ||
    !Number.isFinite(Date.parse(n.receipt.saved)) || !Object.keys(n.receipt).every(k=>["bundle","sha","rev","saved"].includes(k))))return false;
  if (!n.photo && !n.receipt)
    return n.photo===undefined && n.hash===undefined && n.size===undefined && n.thumb===undefined &&
      n.mediaId===undefined && n.mime===undefined && n.previewHash===undefined;
  return (n.mediaId===undefined||uuid(n.mediaId)) && formats.includes(kind(n)) &&
    n.thumb instanceof Blob && n.thumb.type==="image/jpeg" && hex(n.hash) &&
    (n.previewHash===undefined||hex(n.previewHash)) && Number.isSafeInteger(n.size) && n.size!>0 &&
    (n.photo===undefined ? !!n.receipt : n.photo instanceof Blob && n.photo.type===kind(n) && n.photo.size===n.size);
}
async function intact(n:Entry) {
  if (!belongs(n)) return false;
  if (n.previewHash && await digest(n.thumb!)!==n.previewHash) return false;
  if (!n.photo) return !!n.receipt || (!n.hash && !n.size && !n.thumb);
  return !!n.thumb && n.photo.size === n.size && (await digest(n.photo)) === n.hash;
}
async function write(entry:Entry, unchanged:()=>boolean, old?: Entry, committed?: () => void) {
  if (!belongs(entry)) throw Error();
  const db = await database();
  try {
    await new Promise<void>((ok,bad) => {
      const tx = db.transaction("entries","readwrite",{durability:"strict"});
      tx.oncomplete = () => { committed?.(); notify(); ok(); };
      tx.onabort = () => bad(Error());
      const store = tx.objectStore("entries");
      const q = store.get(entry.id);
      q.onsuccess = () => {
        try {
          const prior:Entry|undefined = q.result;
          if (!unchanged() || (old ? !same(old, prior) || old.hash !== entry.hash ||
              old.rev !== entry.rev - 1 : prior !== undefined || entry.rev !== 1)) return tx.abort();
          const save = () => {
            if (!unchanged()) return tx.abort();
            const saved = store.put(entry);
            saved.onsuccess = () => { if (!unchanged()) tx.abort(); };
          };
          if (old) withVerifiedBytes(store, [old], [prior!], save);
          else save();
        } catch { tx.abort(); }
      };
    });
    const back:Entry = await read(db.transaction("entries").objectStore("entries").get(entry.id));
    const moving = old && old.trash !== entry.trash;
    if (!unchanged() || !await sameBytes(entry,back) || (!moving && !await intact(back)))
      throw Error();
    return back;
  } finally { db.close(); }
}


// No note contents or durable deletion log. A lost completion notification can
// only be resolved by checking the original keys, never by issuing delete again.
type Ref = Pick<Entry, "id" | "rev">;
let uncertain: Ref[] = [];
let changes: BroadcastChannel;
let watch: (() => Promise<void>) | undefined;
let postponed = false;
let inspecting = false;
let pageShown = true;
function conceal() {
  main.hidden = true;
  $("message").hidden = true;
  const modal = main.querySelector("dialog");
  if (modal) modal.hidden = true;
}
function notify() {
  changes.postMessage("changed");
}
function same(a: Entry, b: Entry | undefined): b is Entry {
  return !!b && belongs(b) && b.id === a.id && b.rev === a.rev && b.trash === a.trash &&
    JSON.stringify(a) === JSON.stringify(b) && a.photo?.type === b.photo?.type &&
    a.thumb?.size === b.thumb?.size;
}
// The metadata comparison alone cannot distinguish same-sized replacement blobs.
// A disposal decision compares the two live snapshots, with no export or
// digest requirement. Compare in chunks so peak memory stays bounded.
async function equalBlob(a: Blob, b: Blob) {
  if (a.type !== b.type || a.size !== b.size) return false;
  const chunk = 256 * 1024;
  for (let offset = 0; offset < a.size; offset += chunk) {
    const left = new Uint8Array(await a.slice(offset,offset+chunk).arrayBuffer());
    const right = new Uint8Array(await b.slice(offset,offset+chunk).arrayBuffer());
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  }
  return true;
}
async function sameBytes(selected: Entry, stored: Entry, previewOnly = false) {
  if (!same(selected, stored)) return false;
  if (!selected.photo) return !selected.thumb || await equalBlob(selected.thumb,stored.thumb!);
  return (previewOnly || await equalBlob(selected.photo, stored.photo!)) &&
    await equalBlob(selected.thumb!, stored.thumb!);
}

// Act only inside an active request callback. Repeated key lookups keep the
// same transaction alive during asynchronous blob reads, excluding writers.
function withVerifiedBytes(store: IDBObjectStore, expected: Entry[], actual: Entry[], change: () => void) {
  const tx = store.transaction;
  let ready = false;
  let failed = false;
  const compare = async () => {
    for (let i = 0; i < expected.length; i++) {
      if (!valid() || !await sameBytes(expected[i], actual[i])) throw Error();
    }
    ready = true;
  };
  const pulse = () => {
    const key = store.getKey(expected[0].id);
    key.onsuccess = () => {
      try {
        if (failed || !valid()) return tx.abort();
        if (ready) change();
        else pulse();
      } catch { tx.abort(); }
    };
  };
  void compare().catch(() => { failed = true; });
  pulse();
}
async function lookup(refs: Ref[]): Promise<(Entry | undefined)[]> {
  const db = await database();
  try {
    const store = db.transaction("entries").objectStore("entries");
    return await Promise.all(refs.map(r => read(store.get(r.id))));
  } finally { db.close(); }
}
function stale(text = "記録が変更されました。写真帳から開き直してください") {
  if (!valid()) return;
  view("list", "");
  say(text);
  button(main, "写真帳へ", () => list());
  button(main, "ごみ箱へ", () => list(true)).id = "trash";
}
function observe(rows: Entry[], invalidate: (changed: Entry[]) => void, previewOnly = false,
  unavailable?: () => void) {
  const check = async () => {
    let current: (Entry | undefined)[];
    try { current = await lookup(rows); }
    catch (error) {
      if (!unavailable) throw error;
      if (watch === check && !busy && valid()) unavailable();
      return;
    }
    if (watch !== check || !valid()) return;
    const changed: Entry[] = [];
    for (const [i, row] of rows.entries()) {
      const stored = current[i];
      if (!stored || !await sameBytes(row, stored, previewOnly)) changed.push(row);
      if (watch !== check || !valid()) return;
      if (busy) { postponed = true; return; }
    }
    if (changed.length) invalidate(changed);
  };
  watch = check;
}
async function recheck() {
  if (!valid()) return;
  if (busy || inspecting) { postponed = true; return; }
  inspecting = true;
  try {
    do {
      postponed = false;
      const check = watch;
      try { await check?.(); }
      catch { if (watch === check && !busy) stale("記録の現在の状態を確認できません"); }
    } while (postponed && !busy && valid());
  } finally {
    inspecting = false;
    if (busy && main.hidden) postponed = true;
    if (!busy && !postponed && pageShown && !document.hidden && valid()) {
      main.hidden = false;
      $("message").hidden = false;
      const modal = main.querySelector("dialog");
      if (modal) modal.hidden = false;
    }
  }
}
async function present(row: Entry, task: () => void) {
  view("list", "<p>記録を確認しています</p>");
  let current: Entry | undefined;
  try { [current] = await lookup([row]); }
  catch { return stale("記録を確認できません。写真帳から開き直してください"); }
  if (!current || !await sameBytes(row, current)) return stale();
  if (valid()) task();
}
async function move(row: Entry, trash: boolean) {
  if (!belongs(row) || !!row.trash === trash || uncertain.some(r => r.id === row.id))
    return say("変更できません。ごみ箱で元の結果を照会してください");
  const next = { ...row, rev: row.rev + 1 };
  if (trash) next.trash = true;
  else delete next.trash;
  try {
    await write(next, valid, row);
    await list(!trash);
    say(trash ? "ごみ箱に移しました" : "元に戻しました");
  } catch {
    stale("変更を確認できません。写真帳とごみ箱を開き直してください");
  }
}

function erase(db: IDBDatabase, rows: Entry[]): Promise<"done" | "aborted" | "unknown"> {
  return new Promise((resolve) => {
    const tx = db.transaction("entries", "readwrite", { durability:"strict" });
    const store = tx.objectStore("entries");
    let timer = 0;
    const finish = (result: "done" | "aborted" | "unknown") => {
      clearTimeout(timer);
      resolve(result);
    };
    tx.onabort = () => finish("aborted");
    tx.oncomplete = () => finish("done");
    const stop = () => {
      try { tx.abort(); } catch { finish("unknown"); }
    };
    const checked = new Map<string, Entry>();
    for (const row of rows) {
      const get = store.get(row.id);
      get.onsuccess = () => {
        try {
          const now: Entry | undefined = get.result;
          if (!valid() || !same(row, now) || now.trash !== true || checked.has(row.id))
            return stop();
          checked.set(row.id, now);
          if (checked.size !== rows.length) return;
          withVerifiedBytes(store, rows, rows.map(r => checked.get(r.id)!), () => {
            timer = window.setTimeout(() => finish("unknown"), 1500);
            for (const id of checked.keys()) {
              const remove = store.delete(id);
              remove.onsuccess = () => {
                if (!valid()) return stop();
              };
            }
          });
        } catch { stop(); }
      };
    }
  });
}

async function resolveRemoval() {
  if (!uncertain.length) return;
  const refs = uncertain;
  let current: (Entry | undefined)[];
  try { current = await lookup(refs); }
  catch { return unknown(); }
  if (!valid() || refs !== uncertain) return;
  const missing = current.filter(r => r === undefined).length;
  const original = current.filter((r,i) => r && belongs(r) && r.id === refs[i].id &&
    r.rev === refs[i].rev && r.trash === true).length;
  uncertain = [];
  try { await list(true); }
  catch { uncertain = refs; return unknown(); }
  say(missing === refs.length ? "対象は残っていません。どの操作で消えたかは確認できません" :
    original === refs.length ? "対象はすべて残っています。削除は再実行していません" :
    "対象の状態が変わりました。削除は再実行していません");
}
function unknown() {
  if (!valid()) return;
  view("list", "<h1>削除結果の確認</h1>");
  say("削除結果が不明です。同じ操作を繰り返さず、元の結果を照会してください");
  button(main, "元の結果を照会", resolveRemoval).id = "resolve";
}
async function purge(rows: Entry[]) {
  if (!rows.length || !valid() || rows.some(n => uncertain.some(r => r.id === n.id))) return;
  say("削除結果を確認しています");
  const db = await database();
  const refs = rows.map(({id,rev}) => ({id,rev}));
  let result: "done" | "aborted" | "unknown";
  try {
    result = await erase(db, rows);
  } catch {
    result = "unknown";
  } finally { db.close(); }
  if (result === "aborted") return interrupted();
  notify();
  if (result === "done") {
    try {
      const remaining = await lookup(refs);
      if (remaining.every(r => r === undefined) && valid()) {
        await list(true);
        say(rows.length + "件を完全に削除しました");
        return;
      }
    } catch { /* Only a new read can establish current presence. */ }
  }
  uncertain.push(...refs);
  unknown();
}
function interrupted() {
  stale("削除を中止しました。対象を確認し、ごみ箱から選び直してください");
}

function compose(old?: Entry) {
  if (!valid()) return;
  view("new", (old ? "<h1>記録を訂正</h1>" :
    '<h1>今日の観察</h1><label>写真・動画を選ぶ<input id="photo" type="file" accept="image/jpeg,image/png,image/webp,video/webm,video/mp4"></label>') +
    '<label>メモ<textarea id="memo" maxlength="2000" placeholder="写真・動画だけでも保存できます"></textarea></label>' +
    '<details><summary>日時・場所・生物名</summary>' +
    '<label>観察日時（日本時間）<input id="at" type="datetime-local"></label>' +
    '<label>場所<input id="place" maxlength="150"></label>' +
    '<label>生物名<input id="name" maxlength="150" placeholder="未同定"></label></details>' +
    '<button class="primary" id="save">端末に保存</button>');
  const key = old?.id || crypto.randomUUID();
  let pending: Entry | undefined;
  let outdated = false;
  $<HTMLInputElement>("at").value = day(old?.at || new Date().toISOString()).replace(" ","T");
  for (const k of ["memo","place","name"] as const) $<HTMLInputElement>(k).value = old?.[k] || "";
  const selected = () => old ? old.photo : $<HTMLInputElement>("photo").files?.[0];
  const formValues = () => ["at", "memo", "place", "name"].map(val);
  const initialValues = formValues();
  hasUnsavedInput = () => !!pending || (!old && !!selected()) ||
    formValues().some((value, i) => value !== initialValues[i]);
  if (old) observe([old], () => {
    outdated = true;
    say("別の画面で記録が更新されました。この入力を確認し、写真帳から新版を開き直してください");
  }, false, () => say("記録の現状を確認できません。入力はこの画面に残しています"));
  const save = $("save");
  save.onclick = () => void run(async () => {
    if (!save.isConnected) return;
    if (pending) {
      try {
        const [back] = await lookup([pending]);
        if (!valid() || !save.isConnected) return;
        if (!back || !await sameBytes(pending, back) || !await intact(back)) {
          if (valid()) say("元の書込みと一致しません。入力を残したまま終了しました。写真帳で確認してください");
          return;
        }
        if (!valid() || !save.isConnected) return;
        detail(back);
        say("端末に保存しました");
      } catch {
        say("保存結果をまだ読めません。元の記録をもう一度照会してください");
      }
      return;
    }
    if (outdated) return say("新版を上書きできません。この入力を確認してから写真帳を開いてください");
    say("");
    const raw = selected();
    const memo = val("memo"), name = val("name"), place = val("place"), time = val("at");
    if (!memo.trim() && !raw && !old?.receipt) return say("写真・動画かメモを追加してください");
    if (!time) return say("観察日時を指定してください");
    if (raw && !formats.includes(raw.type)) return say("JPEG・PNG・WebP・WebM・MP4を選んでください");
    const unchanged = () => valid() && save.isConnected && selected() === raw && val("at") === time &&
      val("memo") === memo && val("name") === name && val("place") === place;
    try {
      if (old && !await intact(old)) throw Error();
      const photo = old ? old.photo : raw && new Blob([await raw.arrayBuffer()],{type:raw.type});
      const thumb=old?.thumb || (photo && await frame(photo));
      const row:Entry = {
        ...old,
        id:key, owner:"local", rev:(old?.rev ?? 0)+1, at:old && day(old.at).replace(" ","T")===time ? old.at : new Date(time + "+09:00").toISOString(),
        memo, name, place, photo, size:old?.size||photo?.size, hash:old?.hash || (photo && await digest(photo)),
        thumb, previewHash:old?.previewHash || (thumb && await digest(thumb)),
        mediaId:old ? old.mediaId : photo && crypto.randomUUID(), mime:old?.mime||photo?.type,
        history:old ? [...(old.history||[]),{rev:old.rev,at:old.at,name:old.name,memo:old.memo,place:old.place}] : []
      };
      if (!unchanged()) throw Error();
      const saved = await write(row,unchanged,old,() => {
        pending = row;
        watch = undefined;
      });
      if (!valid()) return;
      detail(saved);
      say("端末に保存しました");
    } catch {
      if (pending && valid() && save.isConnected) {
        for (const input of main.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"))
          input.readOnly = true;
        const photoInput = $<HTMLInputElement>("photo");
        if (photoInput) photoInput.disabled = true;
        save.textContent = "保存結果を照会";
        say("書込み後の読戻しを確認できません。同じ記録の結果を読取り専用で照会できます");
      } else {
        say("保存を確認できません。入力・空き容量と写真帳を確認してください。");
      }
    }
  });
}

async function list(trash = false) {
  const db = await database();
  let rows: Entry[];
  try { rows = await read(db.transaction("entries").objectStore("entries").getAll()); }
  finally { db.close(); }
  if (!valid()) return;
  const visible = rows.filter(n => belongs(n) && !!n.trash === trash).sort((a,b)=>b.at.localeCompare(a.at));
  view("list", '<h1></h1><input id="query" type="search" aria-label="検索" placeholder="日付・場所・生物名・メモで検索">');
  const heading = main.querySelector("h1")!;
  const cards = new Map<Entry, HTMLElement>();
  const boxes = new Map<Entry, HTMLInputElement>();
  let count: HTMLElement, purgeButton: HTMLButtonElement, allButton: HTMLButtonElement;
  let dialog: HTMLDialogElement | undefined;
  const displayed = () => [...cards].filter(([,card]) => !card.hidden).map(([n]) => n);
  const selected = () => displayed().filter(n => boxes.get(n)?.checked);
  const refresh = () => {
    heading.textContent = (trash ? "ごみ箱" : "写真帳") + "・" + cards.size + "件";
    if (!trash) return;
    const total = displayed().length, chosen = selected().length;
    count.textContent = "表示 " + total + "件 ｜ 選択 " + chosen + "件";
    purgeButton.disabled = chosen === 0;
    allButton.disabled = total === 0;
  };
  function closeDialog() {
    dialog?.querySelectorAll("img").forEach(img => {
      URL.revokeObjectURL(img.src);
      const i = urls.indexOf(img.src);
      if (i >= 0) urls.splice(i, 1);
    });
    dialog?.close();
    dialog?.remove();
    dialog = undefined;
  }
  function ask() {
    const pinned = selected();
    if (!pinned.length || dialog) return;
    const template = $<HTMLTemplateElement>("deletePrompt");
    const modal = template.content.querySelector("dialog")!.cloneNode(true) as HTMLDialogElement;
    main.append(modal);
    modal.style.maxWidth = "min(90vw, 32rem)";
    modal.style.overflowWrap = "anywhere";
    dialog = modal;
    $("deleteTitle").textContent = pinned.length + "件を完全に削除しますか？";
    for (const n of pinned) {
      if (n.thumb) picture(modal, n.thumb);
      tag(modal,"p",day(n.at) + " ｜ " + (n.name || "未同定") + " ｜ "+mediaStatus(n) +
        "\n" + n.place + " " + n.memo + "\n" + n.id);
    }
    const cancel = () => {
      closeDialog();
      say("削除を取り消しました");
    };
    modal.oncancel = event => { event.preventDefault(); cancel(); };
    const back = button(modal,"キャンセル",cancel);
    back.id = "cancelDelete";
    back.autofocus = true;
    const confirm = button(modal,"完全に削除", async () => {
      if (dialog !== modal || !modal.open) return;
      closeDialog();
      const current = selected();
      if (current.length !== pinned.length || current.some((n,i) => n !== pinned[i])) return interrupted();
      await purge(pinned);
    });
    confirm.id = "confirmDelete";
    confirm.className = "danger";
    modal.showModal();
  }
  if (trash) {
    button(main, "写真帳へ", () => list());
    if (uncertain.length) button(main,"元の結果を照会",resolveRemoval).id = "resolve";
    count = tag(main, "p");
    count.id = "selection";
    count.setAttribute("aria-live","polite");
    allButton = button(main,"表示中を全選択",() => {
      for (const [n,box] of boxes) box.checked = !box.disabled && !cards.get(n)!.hidden;
      refresh();
    });
    allButton.id = "selectAll";
    purgeButton = button(main,"完全に削除",ask);
    purgeButton.id = "purge";
    purgeButton.className = "danger";
  } else {
    button(main,"ごみ箱へ",() => list(true)).id = "trash";
  }
  for (const row of visible) {
    const card = tag(main,"article");
    cards.set(row, card);
    if (row.thumb) picture(card,row.thumb,true);
    tag(card,"p",(row.name || "未同定") + " ｜ " + day(row.at) + "\n" + row.place + " " + row.memo+"\n"+mediaStatus(row));
    const pending = uncertain.some(r => r.id === row.id);
    if (trash) {
      const box = tag(tag(card,"label",pending ? "照会待ち" : "選択"),"input");
      box.type = "checkbox";
      box.disabled = pending;
      box.onchange = refresh;
      boxes.set(row, box);
    }
    button(card,"開く",() => present(row, () => detail(row)));
    button(card,trash ? "元に戻す" : "ごみ箱に移す",() => move(row,!trash)).disabled = pending;
  }
  refresh();
  $("query").oninput = () => {
    closeDialog();
    for (const box of boxes.values()) box.checked = false;
    for (const card of cards.values()) card.hidden = !card.querySelector("p")!.textContent?.includes(val("query"));
    refresh();
  };
  observe(visible, changed => {
    if (changed.some(n => boxes.get(n)?.checked)) {
      closeDialog();
      return interrupted();
    }
    for (const n of changed) {
      const card = cards.get(n);
      if (!card) continue;
      const src = card.querySelector("img")?.src;
      if (src) URL.revokeObjectURL(src);
      card.remove();
      cards.delete(n);
      boxes.delete(n);
      visible.splice(visible.indexOf(n), 1);
    }
    refresh();
  }, true);
}
async function useOriginal(row: Entry, image: HTMLImageElement, action: (url:string) => void) {
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("entries");
      const store = tx.objectStore("entries");
      tx.onabort = () => reject(Error());
      tx.oncomplete = () => resolve();
      const get = store.get(row.id);
      get.onsuccess = () => {
        const now: Entry | undefined = get.result;
        if (!same(row, now)) return tx.abort();
        withVerifiedBytes(store, [row], [now], () => {
          if (now.photo && image.isConnected && !main.hidden && !document.hidden && valid())
            action(imageUrl(now.photo));
        });
      };
    });
  } catch {
    if (image.isConnected) stale();
  } finally { db.close(); }
}
function detail(n:Entry) {
  if (!valid() || !belongs(n)) return;
  view("list","");
  observe([n], () => stale());
  if (n.trash) tag(main, "small", "ごみ箱");
  tag(main,"h1",n.name || "未同定");
  tag(main,"p",day(n.at) + " JST " + n.place + "\n" + n.memo);
  tag(main,"p",mediaStatus(n));
  if(n.history?.length){
    const history=tag(main,"details");
    tag(history,"summary","訂正前の記録　"+n.history.length+"件");
    for(const h of n.history)tag(history,"p","版"+h.rev+"　"+day(h.at)+"　"+h.name+"　"+h.place+"\n"+h.memo);
  }
  if(!n.photo && n.thumb){
    picture(main,n.thumb);
    tag(main,"p","動画再生・原寸表示には「原本整理」から退避一式を再取込してください。");
  }
  if (n.photo) {
    const img = picture(main,n.thumb || n.photo);
    if(video(n)) button(main,"原本を再生",()=>useOriginal(n,img,url=>{
      const player=main.querySelector("video")||tag(main,"video");
      player.controls=true;player.src=url;player.playsInline=true;
      void player.play().catch(()=>say("再生ボタンで再試行してください"));
    }));
    else button(main,"原本を拡大表示",() => useOriginal(n, img, url => { img.src = url; }));
    const link = tag(main,"a","原本を書き出す");
    link.tabIndex = 0;
    link.setAttribute("role","link");
    link.onkeydown = event => {
      if (event.key === "Enter") { event.preventDefault(); link.click(); }
    };
    link.download = n.id + "." + n.photo.type.split("/")[1];
    const picker = tag(tag(main,"label","書き出したファイルを選び直して照合"),"input");
    picker.id = "check";
    picker.type = "file";
    let attempt = 0;
    function invalidate(message:string) {
      attempt++;
      picker.value = "";
      say(message);
    }
    link.onclick = event => {
      event.preventDefault();
      if (!valid() || !link.isConnected) return;
      invalidate("未照合。保存先のファイルを選び直してください");
      void run(() => useOriginal(n, img, url => {
        const download = document.createElement("a");
        download.href = url;
        download.download = link.download;
        download.click();
      }));
    };
    picker.oncancel = () => invalidate("照合を取り消しました");
    picker.onchange = () => {
      const file = picker.files?.[0], token = ++attempt;
      say("未照合");
      void run(async () => {
        if (!file) return invalidate("照合を取り消しました");
        const ok = file.size === n.size && await digest(file) === n.hash && await intact(n);
        if (valid() && picker.isConnected && attempt === token && file === picker.files?.[0])
          say(ok ? "原本と一致・サイズとSHA-256を照合しました" : "不一致。端末の原本は保持しています");
      });
    };
  }
  button(main,"次の記録",()=>compose()).className = "primary";
  if (!n.trash) button(main,"訂正",()=>present(n,() => compose(n)));
  button(main,n.trash ? "元に戻す" : "ごみ箱に移す",() => move(n,!n.trash));
}

async function confirmOffline() {
  if (!valid() || !navigator.serviceWorker.controller) return;
  const channel = new MessageChannel();
  const ok = await new Promise<boolean>(resolve=>{
    const timer = setTimeout(()=>resolve(false),5000);
    channel.port1.onmessage = event => { clearTimeout(timer);resolve(event.data===true); };
    navigator.serviceWorker.controller!.postMessage("static-ready",[channel.port2]);
  });
  channel.port1.close();
  ready = ok;
  broken = !ok;
  status();
}
async function prepare() {
  try {
    navigator.serviceWorker.addEventListener("controllerchange",()=>void confirmOffline());
    const registration = await navigator.serviceWorker.register("/sw.js",{updateViaCache:"none"});
    update = !!registration.waiting;
    const watch = () => {
      const worker = registration.installing;
      worker?.addEventListener("statechange",()=>{
        if (worker.state === "redundant") {
          if (!navigator.serviceWorker.controller) broken = true;
          else say("更新できません。保存後に接続して開き直してください");
          status();
        }
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          update = true;
          status();
        }
      });
    };
    watch();
    registration.addEventListener("updatefound",watch);
    setTimeout(()=>{ if (!ready) { broken=true; status(); } },15000);
    await navigator.serviceWorker.ready;
    await confirmOffline();
  } catch { broken = true; status(); }
}

if (valid()) {
  changes = new BroadcastChannel("device-entries");
  changes.onmessage = () => void recheck();
  for (const [id, open] of [["new", () => compose()], ["list", list], ["vault", storageDesk]] as const) {
    $(id).onclick = () => void run(() => {
      if (hasUnsavedInput?.() && !confirm("未保存の入力と選択した写真・動画を破棄して移動しますか？")) return;
      return open();
    });
  }
  if(basicOnly) $("vault").remove();
  window.addEventListener("storage",event=>{
    if (event.key === "identity" || event.key === "device-locked" || event.key === null) {
      if (valid()) { reset(); location.reload(); }
    }
  });
  window.addEventListener("pagehide",() => { pageShown = false; conceal(); });
  window.addEventListener("pageshow",() => {
    pageShown = true;
    conceal();
    status();
    void recheck();
  });
  document.addEventListener("visibilitychange",() => {
    conceal();
    if (!document.hidden) void recheck();
  });
  window.addEventListener("focus",() => void recheck());
  window.addEventListener("online",()=>{ status(); void recheck(); });
  window.addEventListener("offline",status);
  status();
  compose();
  void prepare();
}

async function frame(blob:Blob) {
  if(!blob.type.startsWith("video/")) return thumbnail(blob);
  const v=document.createElement("video");
  const url=URL.createObjectURL(blob);
  try {
    v.muted=true; v.playsInline=true;
    await new Promise<void>((ok,bad)=>{
      const timer=setTimeout(()=>bad(Error("動画の読込が遅いため中止しました")),15000);
      v.onerror=()=>{clearTimeout(timer);bad(Error("再生できない動画です"));};
      v.onloadeddata=()=>{clearTimeout(timer);ok();};
      v.src=url;
    });
    // MediaRecorder streams may have a black lead-in and no duration table.
    // Wait for playback to advance to an actual early frame before painting.
    await new Promise<void>((ok,bad)=>{
      const stop=()=>{clearTimeout(timer);v.pause();ok();};
      const timer=setTimeout(()=>bad(Error("代表画像を取得できません")),10000);
      v.onended=stop;
      v.ontimeupdate=()=>{if(v.currentTime>=0.15)stop();};
      void v.play().catch(()=>{clearTimeout(timer);bad(Error("動画を再生できません"));});
    });
    if(!v.videoWidth || !v.videoHeight) throw Error("動画のサイズを確認してください");
    const canvas=document.createElement("canvas");
    const scale=Math.min(0.75,640/Math.max(v.videoWidth,v.videoHeight));
    canvas.width=Math.max(1,Math.floor(v.videoWidth*scale));
    canvas.height=Math.max(1,Math.floor(v.videoHeight*scale));
    canvas.getContext("2d")!.drawImage(v,0,0,canvas.width,canvas.height);
    return await new Promise<Blob>((ok,bad)=>canvas.toBlob(b=>b?ok(b):bad(Error()),"image/jpeg",0.72));
  } finally {v.removeAttribute("src");v.load();URL.revokeObjectURL(url);}
}
// Ignore prior preview bytes whenever the original exists, including legacy
// rows with no previewHash. Only keep a verified, smaller independent raster.
async function independentPreview(n:Entry,original?:Blob) {
  const src=original||n.photo;
  if(!src) {
    if(!n.receipt||!n.thumb||!n.previewHash||n.previewHash===n.hash||await digest(n.thumb)!==n.previewHash)
      throw Error("縮小画像を確認できません。原本を再取込してください");
    return n.thumb;
  }
  if(!src.type.startsWith("video/")){
    const b=await createImageBitmap(src);
    try{
      if(b.width<=1 && b.height<=1)throw Error("最小画像はさらに縮小できません。書出しのみ可能です");
    }finally{b.close();}
  }
  // Verify that the selected member can be decoded now. A stored poster
  // alone says nothing about whether future playback will work.
  const decoded=await frame(src);
  const preview=video(n)&&n.thumb&&n.previewHash&&await digest(n.thumb)===n.previewHash ? n.thumb : decoded;
  if(await digest(preview)===n.hash)throw Error("縮小画像が原本と同じです。書出しのみ可能です");
  return preview;
}
const mediaStatus = (n:Entry) => !n.thumb ? "メモのみ" :
  (video(n)?"動画":"写真")+" ｜ "+(n.photo?"アプリ内あり":"退避済み・アプリ内なし")+
  (n.receipt ? "\n退避先の控え　"+n.receipt.bundle+"　"+filename(n)+"　版"+n.receipt.rev : "");
const bytes = (size:number) => size.toLocaleString("ja-JP")+" B";
const volume = (rows:Entry[]) => rows.reduce((a,n)=>a+(n.size||0),0);

async function snapshot() {
  const db=await database();
  try {return await read<Entry[]>(db.transaction("entries").objectStore("entries").getAll());}
  finally {db.close();}
}
function dedicated(n:Entry, all:Entry[]) {
  return !all.some(other=>other.id!==n.id && (other.mediaId===attachment(n) || other.id===attachment(n)));
}
async function checkTargets(rows:Entry[], all:Entry[], forDisposal:boolean) {
  if(!valid() || !rows.length || new Set(rows.map(n=>n.id)).size!==rows.length) throw Error();
  for (const n of rows) {
    const actual=all.find(r=>r.id===n.id);
    if(!actual || !belongs(n) || n.trash || !n.thumb || !await sameBytes(n,actual) ||
        !await intact(actual) || (forDisposal && (!dedicated(n,all) || uncertain.some(r=>r.id===n.id)))) {
      throw Error("要確認。対象・版・原本・共有参照・処理状態が変わりました。保全して選び直してください");
    }
  }
}
function download(blob:Blob, filename:string) {
  if(!valid()) return;
  const a=document.createElement("a");
  a.href=imageUrl(blob);
  a.download=filename;
  a.click();
}
async function storageDesk() {
  const all=await snapshot();
  if(!valid()) return;
  const candidates=all.filter(n=>belongs(n)&&!n.trash&&n.thumb).sort((a,b)=>b.at.localeCompare(a.at));
  view("vault",'<h1>観察を残して原本だけ整理</h1>'+
    '<p>① 範囲を選ぶ → ② 退避一式を保存 → ③ 実ファイルを選び直す。書出しだけでも終了できます。</p>'+
    '<p>原本には撮影位置などが残ることがあります。同じ端末の紛失・故障で両方失うおそれがあります。</p>'+
    '<label>日付・場所・採用名・メモ<input type="search" id="filter"></label>'+
    '<div class="row"><button id="pickAll">表示中を全選択</button><button id="none">解除</button></div>'+
    '<p id="capacity" role="status"></p><p class="hint">保存先は本人指定のアプリ外のフォルダ。ブラウザで毎回保存先を確認し、空の専用フォルダを選んでください。低容量時は選択数を減らして分割できます。</p>'+
    '<label><input type="checkbox" id="withAlbum" checked> 閲覧用アルバムを退避一式に同梱</label>'+
    '<details><summary>アルバムの内容を確認</summary><p>日時・採用名・縮小画像・退避名を出力します。場所欄は含みません。採用名と任意のメモはそのまま出力します。精密位置や連絡先が含まれていないか確認してください。</p>'+
    '<label><input type="checkbox" id="memoOpt"> メモをプレビューし、含める観察を選ぶ</label><div id="memoPreview"></div>'+
    '<label>1冊の件数<select id="per"><option>20</option><option>10</option><option>2</option></select></label></details>'+
    '<button class="primary" id="writeTar">退避一式を保存</button><button id="justAlbum">アルバムだけ作成</button>'+
    '<p id="progress"></p><div id="books"></div><hr>'+
    '<h2>退避済みファイルを使う</h2><p>退避時と同じ対象を選び、一式（.tar）を展開せず指定。移動時は移動先から再選択。紛失時は別の同じ控えを探し、見つからなければ整理しないでください。</p>'+
    '<label>照合・再取込用の一式<input id="readTar" type="file" accept=".tar"></label><div id="verified"></div>'+
    '<p id="excluded" class="hint"></p><div id="options"></div>');
  const items=new Map<Entry,{card:HTMLElement;box:HTMLInputElement}>();
  const selected=()=>[...items].filter(([,x])=>!x.card.hidden&&x.box.checked).map(([n])=>n);
  const current=(rows:Entry[])=>valid()&&main.querySelector("#options")===container&&
    selected().length===rows.length && rows.every((n,i)=>selected()[i]===n);
  const container=$("options"), picker=$<HTMLInputElement>("readTar");
  const checked=(id:string)=>$<HTMLInputElement>(id).checked;
  const clear=()=>{picker.value="";$("verified").replaceChildren();};
  const memoChoices=new Map<Entry,HTMLInputElement>();
  function previewMemos() {
    memoChoices.clear();
    const container=$("memoPreview");
    container.replaceChildren();
    if(!checked("memoOpt"))return;
    for(const n of selected()){
      const section=tag(container,"section");
      const label=tag(section,"label");
      const check=tag(label,"input");
      check.type="checkbox";
      tag(label,"strong",(n.name||"未同定")+" ｜ "+day(n.at)+" のメモを含める");
      tag(section,"p",n.memo);
      memoChoices.set(n,check);
    }
  }
  function refresh() {
    clear();
    $("books").replaceChildren(); $("progress").textContent="";
    const rows=selected(), inside=rows.filter(n=>n.photo), total=volume(inside);
    const space=total*3+rows.reduce((sum,n)=>sum+(n.thumb?.size||0)*4+65536,1024*1024);
    $("capacity").textContent="選択 "+rows.length+" 観察 ｜ アプリ内原本 "+inside.length+" 件・"+bytes(total)+
      "\n保存先と一時コピーを合わせた空き目安 "+bytes(space)+"（概算）";
    $<HTMLButtonElement>("writeTar").disabled=!rows.length||rows.length!==inside.length;
    $<HTMLButtonElement>("justAlbum").disabled=!rows.length;
    picker.disabled=!rows.length || (inside.length>0 && rows.length!==inside.length);
    if(picker.disabled&&rows.length) $("progress").textContent="アプリ内ありと退避済みは分けて選択してください";
    if(!inside.length&&rows.length) $("progress").textContent="再取込の原本合計 "+bytes(volume(rows))+"。一時分を含め "+bytes(volume(rows)*3+space)+" 空きを推奨";
  }
  $("excluded").textContent="対象はこの端末の自分の記録のみ。ごみ箱・メモのみ・本人や処理状態が不明なものは除外。";
  for(const n of candidates){
    const card=tag(container,"article");
    picture(card,n.thumb!,true);
    const box=tag(tag(card,"label","選択　"+(n.name||"未同定")+" ｜ "+day(n.at)),"input");
    box.type="checkbox";box.onchange=()=>{refresh();previewMemos();};
    tag(card,"p",mediaStatus(n)+" ｜ "+bytes(n.size!)+"\n"+n.place+" "+n.memo);
    if(!dedicated(n,all)) tag(card,"strong","要確認・共有参照。原本整理から除外");
    items.set(n,{box,card});
  }
  refresh();
  $("pickAll").onclick=()=>{for(const {card,box} of items.values())box.checked=!card.hidden;refresh();previewMemos();};
  $("none").onclick=()=>{for(const {box} of items.values())box.checked=false;refresh();previewMemos();};
  for(const id of ["withAlbum","per"]) $(id).onchange=refresh;
  $("memoOpt").onchange=()=>{refresh();previewMemos();};
  $("filter").oninput=()=>{
    for(const [n,{card,box}] of items){
      box.checked=false;
      card.hidden=![n.name,n.memo,n.place,day(n.at)].join(" ").includes(val("filter"));
    }
    refresh();
    previewMemos();
  };
  async function exportFiles(originals:boolean){
    refresh();
    const rows=selected();
    if(!rows.length || !current(rows)) return;
    const memo=new Set(rows.filter(n=>memoChoices.get(n)?.checked).map(n=>n.id));
    const makeBooks=!originals||checked("withAlbum");
    if(originals&&rows.some(n=>!n.photo)) throw Error("退避済みの原本は再取込が必要です");
    await checkTargets(rows,await snapshot(),false);
    let tar=originals?pack(rows):undefined;
    let books:Blob[]=[];
    let albumFailure="";
    if(makeBooks) {
      try {
        const safe:Entry[]=[];
        for(const n of rows)safe.push({...n,thumb:await independentPreview(n)});
        books=await albums(safe,memo,Number(val("per")));
        if(originals) tar=pack(rows,books);
      } catch {albumFailure="アルバム作成または同梱に失敗。アルバムだけ再作成できます。原本の照合は続けられます。";}
    }
    await checkTargets(rows,await snapshot(),false);
    if(!current(rows)) return;
    if(tar){
      const name="mori-"+crypto.randomUUID()+".tar";
      download(tar,name);
      $("progress").textContent="保存を依頼しました。完了は未確認　"+name+"（"+bytes(tar.size)+"）。実ファイルを再選択して照合できます。";
    }
    if(albumFailure) $("progress").textContent+="\n"+albumFailure;
    if(!books.length) return;
    tag($("books"),"p",originals&&!albumFailure?"アルバムを同梱しました。各冊の単独保存もできます。":"閲覧用HTMLを単独で保存できます。");
    books.forEach((book,i)=>button($("books"),"第"+(i+1)+"冊を保存（全"+books.length+"冊）",async()=>{
      await checkTargets(rows,await snapshot(),false);
      if(current(rows)) download(book,albumName(i));
    }));
  }
  $("writeTar").onclick=()=>void run(()=>exportFiles(true));
  $("justAlbum").onclick=()=>void run(()=>exportFiles(false));
  picker.oncancel=()=>{clear();say("照合を取り消しました。原本は保持しています");};
  picker.onchange=()=>void run(async()=>{
    const rows=selected(), file=picker.files?.[0];
    const panel=$("verified");
    panel.replaceChildren();
    if(!file || !rows.length || !current(rows)) return;
    const restore=rows.every(n=>!n.photo);
    const guard=()=>current(rows)&&picker.files?.[0]===file&&picker.isConnected&&!picker.disabled;
    try {
      const before=await snapshot();
      await checkTargets(rows,before,true);
      const {sha,blobs}=await unpack(file,rows,restore);
      const previews=new Map<string,{thumb:Blob;previewHash:string}>();
      for (const n of rows) {
        const src=blobs.get(n.id)!;
        if(restore)await frame(src);
        else {
          const thumb=await independentPreview(n,src);
          previews.set(n.id,{thumb,previewHash:await digest(thumb)});
        }
      }
      if(!guard()) throw Error();
      say("実ファイル照合完了。確定するまで変更しません");
      tag(panel,"p",file.name+" ｜ 適格 "+rows.length+" 件・除外 0 件\n"+
        (restore?"元の観察・添付へ再取込します。追記は保ちます。":"削減見込み "+bytes(volume(rows))+"（論理量）。本文・履歴・名前・縮小画像と退避先の原本は残ります。原寸表示・動画再生・再判定は再取込が必要です。")+
        "\n確認中は退避ファイルを移動・変更しないでください。");
      for(const n of rows) tag(panel,"small",day(n.at)+" "+(n.name||"未同定")+" "+filename(n));
      button(panel,"取り消す",()=>{clear();say("取り消しました");}).id="cancelVault";
      if (!restore && !syntheticRemoval) {
        tag(panel, "p", "原本の除去は公開前検証が完了するまで停止中です。退避と照合は使えます。");
        return;
      }
      const apply=button(panel,restore?"一括再取込":"確認した原本だけを取り除く",async()=>{
        panel.replaceChildren();
        if(!guard()) return stale();
        await commitBundle(rows,file,sha,restore,guard,previews);
      });
      apply.className="primary"; apply.id="applyVault";
    } catch(e){
      if(!valid()) return;
      clear();
      say("要確認・適格 0 件。選択 "+rows.length+" 件を全て保全。"+
        (e instanceof Error && /[ぁ-龠]/.test(e.message)?e.message:"一式の欠落・改変・閲覧権限・空き容量を確認してください"));
    }
  });
  observe(candidates,()=>stale("記録が変わったため整理を中止しました。選び直してください"),true);
}

// Strict, all-or-nothing. Keep the transaction live while checking the selected
// file again against current records. Never retry writes on a missing event.
async function commitBundle(rows:Entry[],file:File,sha:string,restore:boolean,guard:()=>boolean,previews:Map<string,{thumb:Blob;previewHash:string}>) {
  if(!restore && !syntheticRemoval) return;
  const db=await database();
  const planned:Entry[]=[];
  let result:string;
  try {
    result=await new Promise<string>((done)=>{
      const tx=db.transaction("entries","readwrite",{durability:"strict"});
      const store=tx.objectStore("entries");
      let timeout=0;
      const finish=(s:string)=>{clearTimeout(timeout);done(s);};
      tx.onabort=()=>finish("aborted");
      tx.oncomplete=()=>finish("done");
      const q=store.getAll();
      q.onsuccess=()=>{
        let ready=false,failed=false;
        const verify=async()=>{
          await checkTargets(rows,q.result,true);
          const again=await unpack(file,rows,restore);
          if(again.sha!==sha) throw Error();
          for(const n of rows){
            const after:Entry={...n,rev:n.rev+1,mime:kind(n),mediaId:attachment(n)};
            if(restore) after.photo=again.blobs.get(n.id)!;
            else {
              const small=previews.get(n.id);
              if(!small || small.previewHash===n.hash) throw Error();
              Object.assign(after,small);
              delete after.photo;
              after.receipt={bundle:file.name,sha,rev:n.rev,saved:new Date().toISOString()};
            }
            if(!belongs(after)) throw Error();
            planned.push(after);
          }
          ready=true;
        };
        const pulse=()=>{
          const key=store.getKey(rows[0].id);
          key.onsuccess=()=>{
            try{
              if(failed || !guard()) return tx.abort();
              if(!ready) return pulse();
              timeout=window.setTimeout(()=>finish("unknown"),2000);
              for(const row of planned) {
                const write=store.put(row);
                write.onsuccess=()=>{if(!guard())tx.abort();};
              }
            } catch {try{tx.abort();}catch{/* Already aborted by IndexedDB. onabort still resolves the outcome. */}}
          };
        };
        void verify().catch(()=>{failed=true;});
        pulse();
      };
    });
  } finally {db.close();}
  if(!valid()) return;
  notify();
  view("vault","<h1>対象別の結果照会</h1>");
  let changed=0;
  try{
    const now=await lookup(rows);
    if(!valid()) return;
    if(result==="unknown")tag(main,"p","応答不明のため保存域を再読しました。自動再実行はしません。");
    for(const [i,old] of rows.entries()){
      const found=now[i];
      const applied=planned[i] && found && await sameBytes(planned[i],found) && await intact(found);
      const retained=found && await sameBytes(old,found);
      if(!valid())return;
      if(applied)changed++;
      tag(main,"p",old.id+" ｜ "+(applied?mediaStatus(found!):retained?"変更なし":"要確認・写真帳を再読してください"));
    }
    say(changed===rows.length ? changed+"件 "+(restore?"再取込完了":"原本整理完了") :
      "要確認。中断・変更・読み取り権限・空き容量を確認してください");
  }catch{say("要確認。結果を取得できません。写真帳で現在の状態を再読してください");}
}
