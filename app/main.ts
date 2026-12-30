import {
  all,
  put,
  verifyPhoto,
  move,
  digest,
  uuid,
  payload,
  type Note,
  type Field,
  type Body,
} from "./store.js";
import { current, active, online, request, rpc, login, preview, type Identity } from "./remote.js";
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const main = document.querySelector("main")!;
const val = (id: string) => $<HTMLInputElement>(id).value;
const say = (msg = "") => {
  if (valid()) $("message").textContent = msg;
};
const s = current();
const valid = () => active(s);
let page = 0,
  busy = false,
  urls: string[] = [],
  selected: string | null = null,
  ready = false;
type Trip = { id: string; invite: string | null; title: string; host: boolean; members: string[] };
let shared = false;
let trip: Trip | undefined;
function status() {
  $("status").textContent =
    s.alias +
    " ｜ " +
    (navigator.onLine ? "接続あり" : "圏外") +
    " ｜ " +
    (s.token ? (s.until <= Date.now() ? "期限切れ・端末のみ" : "本人端末") : "個人ノート") +
    " ｜ " +
    (ready ? "圏外準備済" : "準備中");
}
function clear() {
  shared = false;
  page++;
  main.replaceChildren();
  for (const url of urls) URL.revokeObjectURL(url);
  urls = [];
  say();
}
function show(nav: string, html: string) {
  clear();
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.setAttribute("aria-current", String(b.id === nav)));
  main.innerHTML = html;
  window.scrollTo(0, 0);
}
function tag<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, name: K, text = "") {
  const e = document.createElement(name);
  e.textContent = text;
  parent.append(e);
  return e;
}
function picture(parent: HTMLElement, photo: Blob) {
  const url = URL.createObjectURL(photo);
  urls.push(url);
  const img = tag(parent, "img");
  img.src = url;
  img.alt = "観察写真";
}
type Task = () => unknown;
async function run(task: Task) {
  if (busy || !valid()) return;
  busy = true;
  document.querySelectorAll<HTMLButtonElement>("nav button").forEach((b) => (b.disabled = true));
  try {
    await task();
  } catch (e) {
    if (valid())
      say(
        e instanceof Error && /[ぁ-龠]/.test(e.message)
          ? e.message
          : "完了を確認できません。入力を保ち、容量・接続・本人を確認してください",
      );
  } finally {
    busy = false;
    document.querySelectorAll<HTMLButtonElement>("nav button").forEach((b) => (b.disabled = false));
  }
}
function bind(id: string, task: Task) {
  $(id).onclick = () => void run(task);
}
function button(parent: HTMLElement, text: string, task: Task, cls = "") {
  const b = tag(parent, "button", text);
  b.className = cls;
  b.onclick = () => void run(task);
  return b;
}
const own = async () => (await all()).filter((x) => x.owner === s.owner);
const notes = async () => (await own()).filter((x): x is Note => "version" in x).reverse();
const stamp = (time = Date.now()) => new Date(time + 9 * 3600000).toISOString().slice(0, 16);
function label(n: Note) {
  return (
    n.field +
    " ｜ " +
    (n.event ? "観察会「" + n.title + "」の参加者" : "本人のみ") +
    "\n" +
    "端末保存 ｜ " +
    (n.pending || n.upload
      ? "結果不明・照会待ち"
      : n.dirty
        ? n.version
          ? "訂正未送信"
          : "未送信・未共有"
        : "本文同期済み") +
    (n.image ? " ｜ 表示画像同期済み" : n.staged ? " ｜ 表示画像受領・反映待ち" : "")
  );
}
async function compose(n?: Note) {
  const fields = (await own()).filter((x): x is Field => !("version" in x));
  if (!valid()) return;
  if (!n && !fields.length) return fieldForm();
  show(
    "new",
    "<h1>" +
      (n ? "記録を訂正" : "今日の観察") +
      '</h1><div id="target"></div>' +
      (n
        ? '<p id="original"></p>'
        : '<label>フィールド<select id="field"></select></label><div class="row"><button id="edit">名前を変更</button><button id="add">新しい場所</button></div><label>写真を選ぶ<input type="file" accept="image/jpeg,image/png,image/webp" id="photo"></label>') +
      '<label>メモ<textarea maxlength="2000" id="memo" placeholder="写真だけでも保存できます"></textarea></label>' +
      "<details " +
      (n ? "open" : "") +
      '><summary>日時・場所・生物名</summary><label>観察日時（日本時間）<input type="datetime-local" id="at"></label><label>場所<input maxlength="150" id="place"></label><label>生物名<input maxlength="150" id="name" placeholder="未同定"></label></details>' +
      '<button class="primary" id="save">端末に保存</button>',
  );
  const dest = n ? n.event : trip?.id;
  const title = n ? n.title : trip?.title;
  $("target").textContent = dest
    ? "観察会「" + title + "」｜同期すると参加者にフィールド・日時・名前・選択した表示画像を共有"
    : "個人用 ｜ この端末に保存・自動送信なし";
  if (n) $("original").textContent = n.field;
  else {
    if (trip)
      button($("target"), "個人用に戻す", () => {
        trip = undefined;
        return compose();
      });
    const picker = $<HTMLSelectElement>("field");
    for (const f of fields) picker.add(new Option(f.title, f.id, false, f.id === selected));
    picker.onchange = () => {
      selected = picker.value;
    };
    bind("add", () => fieldForm());
    bind("edit", () => fieldForm(fields.find((f) => f.id === picker.value)));
  }
  $<HTMLInputElement>("at").value = stamp(n ? Date.parse(n.at) : Date.now());
  for (const k of ["name", "memo", "place"] as const) $<HTMLInputElement>(k).value = n?.[k] || "";
  bind("save", async () => {
    const photo = n ? n.photo : $<HTMLInputElement>("photo").files?.[0];
    if (!val("memo").trim() && !photo) return say("メモか写真を追加してください");
    if (!val("at")) return say("観察日時を指定してください");
    if (photo && !n) {
      if (!["image/jpeg", "image/png", "image/webp"].includes(photo.type))
        return say("JPEG・PNG・WebPを選んでください");
      const bmp = await createImageBitmap(photo);
      bmp.close();
    }
    if (n) await verifyPhoto(n);
    const record: Note = {
      ...(n || { id: uuid(), owner: s.owner, version: 0, rev: 0, trash: false, image: null }),
      field: n ? n.field : fields.find((f) => f.id === val("field"))!.title,
      event: dest || null,
      title,
      at: new Date(val("at") + ":00+09:00").toISOString(),
      place: val("place"),
      name: val("name"),
      memo: val("memo"),
      dirty: true,
      photo,
      size: n ? n.size : photo?.size,
      hash: n ? n.hash : photo ? await digest(photo) : undefined,
    };
    const back = await put(record, valid);
    if (valid()) {
      detail(back);
      say("端末に保存しました");
    }
  });
}
function fieldForm(f?: Field) {
  show(
    "new",
    "<h1>フィールドを" +
      (f ? "編集" : "作成") +
      '</h1><label>活動する場所の名前<input id="title" maxlength="100" placeholder="みどりの森"></label><button id="start" class="primary">ここで始める</button>',
  );
  $<HTMLInputElement>("title").value = f?.title || "";
  bind("start", async () => {
    if (!val("title").trim()) return say("名前を入力してください");
    selected = (
      await put(
        { ...(f || { id: uuid(), owner: s.owner, rev: 0 }), title: val("title").trim() },
        valid,
      )
    ).id;
    await compose();
  });
}
async function list(trash = false) {
  const rows = (await notes()).filter((n) => n.trash === trash);
  if (!valid()) return;
  show(
    "list",
    "<h1>" +
      (trash ? "ごみ箱" : "写真帳") +
      "・" +
      rows.length +
      '件</h1><input type="search" aria-label="検索" placeholder="日付・場所・生物名で探す" id="query"><div id="items"></div>',
  );
  for (const n of rows) {
    const card = tag($("items"), "article");
    if (n.photo) picture(card, n.photo);
    tag(
      card,
      "p",
      (n.name || "未同定") +
        " ｜ " +
        stamp(Date.parse(n.at)).replace("T", " ") +
        "\n" +
        n.place +
        " " +
        n.memo,
    );
    tag(card, "small", label(n));
    button(card, "開く", () => detail(n));
  }
  $("query").oninput = () =>
    document
      .querySelectorAll("article")
      .forEach((a) => (a.hidden = !a.textContent?.includes(val("query"))));
  button(main, trash ? "写真帳へ" : "ごみ箱へ", () => list(!trash));
}
function detail(n: Note) {
  if (!valid()) return;
  show("list", "");
  tag(main, "h1", n.name || "未同定");
  tag(main, "p", label(n));
  tag(main, "p", stamp(Date.parse(n.at)).replace("T", " ") + " JST " + n.place + "\n" + n.memo);
  if (n.photo) {
    picture(main, n.photo);
    const link = tag(main, "a", "原本を書き出す");
    link.download = n.id + "." + n.photo.type.split("/")[1];
    link.href = urls.at(-1)!;
    const check = tag(main, "label", "書き出したファイルを再選択して照合");
    const input = tag(check, "input");
    input.type = "file";
    input.onchange = () =>
      void run(async () => {
        const file = input.files?.[0];
        if (!file || !n.photo) return;
        const good =
          file.size === n.size &&
          file.size === n.photo.size &&
          (await digest(file)) === n.hash &&
          (await digest(n.photo)) === n.hash;
        if (valid() && input.isConnected)
          say(good ? "原本と一致・バイト数とSHA-256" : "不一致・原本は保持しています");
      });
  }
  button(main, "次の記録", () => compose(), "primary");
  if (!n.trash && !n.pending && !n.upload && !n.staged) button(main, "訂正", () => compose(n));
  if (!n.trash) syncButtons(n);
  if (!n.pending && !n.upload)
    button(
      main,
      n.trash ? "元に戻す" : "ごみ箱に移す",
      async () => {
        if (
          n.trash ||
          confirm(
            (n.name || "未同定") +
              " " +
              n.at +
              " をごみ箱へ？ 端末の本文・原本、書出し先と同期済みのコピーは残ります。実消去はしません。",
          )
        ) {
          await put({ ...n, trash: !n.trash }, valid);
          await list();
        }
      },
      "danger",
    );
}
bind("new", () => compose());
bind("list", () => list());
window.addEventListener("storage", () => {
  if (!valid()) {
    clear();
    location.reload();
  }
});
window.addEventListener("pageshow", () => {
  if (!valid()) {
    clear();
    location.reload();
  }
});
navigator.serviceWorker
  .register("/sw.js")
  .then(() => navigator.serviceWorker.ready)
  .then(() => {
    ready = true;
    status();
  })
  .catch(() => say("圏外準備ができません"));
status();
void run(() => compose());
function switchTo(next: Identity) {
  if (!valid()) return;
  localStorage.setItem("identity", JSON.stringify(next));
  clear();
  location.reload();
}
async function profile() {
  show("user", "<h1>本人・同期</h1>");
  if (s.token) {
    tag(
      main,
      "p",
      s.alias +
        " ｜ 参加者ID " +
        s.owner +
        " ｜ 端末閲覧はこのプロファイルを信頼します。期限切れでも原本と下書きは端末に残ります。",
    );
    button(main, "同期した活動を確認", async () => {
      const rows = await rpc<(Body & { version: number })[]>(s, "my_notes");
      if (!online(s)) return;
      show("user", "<h1>本人の同期記録</h1>");
      tag(main, "p", rows.length + "件");
      for (const r of rows)
        tag(
          main,
          "article",
          r.field +
            " " +
            r.at +
            " " +
            (r.name || "未同定") +
            " " +
            r.memo +
            (r.image ? "・表示画像あり" : ""),
        );
    });
    button(main, "ログアウト", async () => {
      let ended = false;
      try {
        if (online(s)) ended = (await request(s, "/auth/v1/logout?scope=local", {})).ok;
      } catch {}
      if (!ended) alert("サーバー失効は未確認。端末だけログアウトします。");
      switchTo({ owner: "guest", alias: "ゲスト", token: "", until: 0, stamp: uuid() });
    });
    tag(main, "p", "再ログインは同じIDで。別人への切替はログアウト後に行ってください。");
  }
  main.insertAdjacentHTML(
    "beforeend",
    '<label>合成ID<input autocomplete="off" id="alias"></label><label>実験専用パスワード<input type="password" id="password" autocomplete="off"></label>',
  );
  const choices = new Map<Note, HTMLInputElement>();
  if (!s.token) {
    const rows = (await notes()).filter((n) => !n.trash);
    if (!valid()) return;
    if (rows.length) tag(main, "p", "選んだゲスト記録だけを本人用に移動。自動送信なし。");
    for (const n of rows) {
      const l = tag(main, "label", n.field + " " + n.at + " " + n.memo + " " + n.name);
      if (n.photo) picture(l, n.photo);
      const c = tag(l, "input");
      c.type = "checkbox";
      choices.set(n, c);
    }
  } else $<HTMLInputElement>("alias").value = s.alias;
  async function enter(signup: boolean) {
    const chosen = [...choices].filter(([, c]) => c.checked).map(([n]) => n);
    const alias = val("alias");
    if (s.token && s.alias !== alias) return say("別人へはログアウト後に切り替えてください");
    if (
      chosen.length &&
      !confirm(
        chosen.length +
          "件を " +
          alias +
          " の本人用に移動しますか？ ゲストからは見えなくなります。",
      )
    )
      return;
    const next = await login(s, alias, val("password"), signup);
    if (s.token && s.owner !== next.owner) throw Error("本人が一致しません");
    if (!valid()) return;
    await move(chosen, next.owner, valid);
    try {
      switchTo(next);
    } catch {
      say("移動先は選んだ本人の写真帳です。同じIDでログインしてください");
    }
  }
  button(main, "ログイン", () => enter(false), "primary");
  if (!s.token) button(main, "合成アカウントを作成", () => enter(true));
}
bind("user", profile);
const objectPath = (id: string) => "/storage/v1/object/authenticated/views/" + id + ".jpg";
async function sync(n: Note, withImage = false) {
  if (!online(s) || s.owner !== n.owner)
    return say("未送信・接続と同一本人のログインを確認してください");
  if (n.event && !n.pending && !n.upload) {
    const events = await rpc<Trip[]>(s, "my_events");
    if (!events.some((e) => e.id === n.event)) return say("参加資格がありません。端末に保持します");
  }
  let row = n;
  try {
    if (withImage && n.photo && !row.upload && !row.pending) {
      await verifyPhoto(n);
      const jpg = await preview(n.photo);
      if ((await digest(jpg)) === n.hash) throw Error("原本と同一のため送信を中止しました");
      const upload = { id: uuid(), hash: await digest(jpg) };
      row = await put({ ...row, upload }, valid);
      await request(s, "/storage/v1/object/views/" + upload.id + ".jpg", jpg);
    }
    if (row.upload) {
      const image = row.upload.id;
      if (n.upload) {
        const receipt = await rpc<string>(s, "resolve_image", { photo: image });
        if (receipt === "absent") {
          row = await put({ ...row, upload: undefined }, valid);
          detail(row);
          say("画像は未受領。元の送信を停止しました");
          return;
        }
        if (receipt !== "received") throw Error();
      }
      const back = await (await request(s, objectPath(image))).blob();
      if ((await digest(back)) !== row.upload.hash) throw Error("表示画像の結果不明");
      row = await put({ ...row, upload: undefined, staged: image }, valid);
      // The image receipt is independent of publishing the note.
      if (n.upload) {
        detail(row);
        say("画像の受領確認済み。表示画像を反映してください");
        return;
      }
    }
    if (!row.pending)
      row = await put(
        { ...row, pending: payload({ ...row, image: row.staged || row.image }) },
        valid,
      );
    const result = await rpc<{ state: string; version: number }>(
      s,
      n.pending ? "resolve_note" : "apply_note",
      { payload: row.pending },
    );
    if (result.state === "absent") {
      row = await put({ ...row, pending: undefined }, valid);
      detail(row);
      say("未受領を確認。元操作は停止済みです。");
      return;
    }
    if (result.state !== "done" || result.version !== n.version + 1) throw Error();
    row = await put(
      {
        ...row,
        pending: undefined,
        staged: undefined,
        image: row.pending!.image,
        version: result.version,
        dirty: false,
      },
      valid,
    );
    detail(row);
    say("同期を確認しました");
  } catch (e) {
    if (valid()) {
      detail(row);
      say(
        (row.pending || row.upload ? "結果不明。再送せず照会してください。" : "") +
          (e instanceof Error && e.message.includes("失効")
            ? e.message
            : "接続・本人・権限を確認してください"),
      );
    }
  }
}
function syncButtons(n: Note) {
  if (!s.token) return;
  if (n.pending || n.upload) {
    button(main, "元の結果を照会", () => sync(n));
    return;
  }
  if (n.staged) {
    button(main, "表示画像を反映", () => sync(n));
    button(main, "画像の反映を取りやめる", async () => {
      if (
        !confirm(
          "端末の原本と本文は残ります。受領済みの表示画像は本人専用でサーバーに残ります。反映を取りやめますか？",
        )
      )
        return;
      const back = await put({ ...n, staged: undefined }, valid);
      detail(back);
      say("画像の反映を取りやめました");
    });
    return;
  }
  if (n.dirty) button(main, "本文を同期", () => sync(n));
  if (n.photo && !n.image) button(main, "表示画像も同期", () => sync(n, true));
  if (n.event)
    tag(
      main,
      "small",
      "参加者にはフィールド・日時・名前・選択した表示画像だけを共有。正確な場所や個人情報を写さないでください。",
    );
}
async function meetings() {
  show("events", "<h1>観察会</h1>");
  if (!online(s)) return say("本人ログインと接続が必要です。個人用の端末保存は続けられます");
  shared = true;
  const requested = page;
  const trips = await rpc<Trip[]>(s, "my_events");
  if (!online(s) || requested !== page || document.hidden) return;
  main.insertAdjacentHTML(
    "beforeend",
    '<label>観察会名（主催ごとに一意）<input id="eventTitle" maxlength="100"></label><button id="create">回を作成</button><label>招待コード<input id="invite"></label><button id="join">参加する</button>',
  );
  bind("create", async () => {
    await rpc(s, "create_event", { title: val("eventTitle") });
    await meetings();
  });
  bind("join", async () => {
    await rpc(s, "join_event", { eid: val("invite") });
    await meetings();
  });
  for (const t of trips) {
    const card = tag(main, "article");
    tag(card, "h2", t.title);
    if (t.host) {
      tag(card, "p", "参加者にだけ伝える招待コード");
      tag(card, "code", t.invite!);
      for (const member of t.members)
        button(card, "参加取消 " + member, async () => {
          if (confirm(member + " の " + t.title + " への参加を取り消しますか？")) {
            await rpc(s, "revoke_member", { eid: t.id, member });
            await meetings();
          }
        });
    }
    button(card, "ここで記録", () => {
      trip = t;
      return compose();
    });
    button(card, "投稿を見る", async () => {
      const initial = page;
      const rows = await rpc<Body[]>(s, "event_notes", { eid: t.id });
      if (!online(s) || initial !== page || document.hidden) return;
      show("events", "");
      shared = true;
      tag(main, "h1", t.title);
      tag(main, "p", "参加者向け・" + rows.length + "件");
      const generation = page;
      setTimeout(() => {
        if (generation === page) hideShared();
      }, 15000);
      async function recheck() {
        if (generation !== page) return;
        try {
          const allowed = await rpc<Trip[]>(s, "my_events");
          if (generation !== page) return;
          if (!allowed.some((event) => event.id === t.id)) return hideShared();
          setTimeout(recheck, 3000);
        } catch {
          if (generation === page) hideShared();
        }
      }
      setTimeout(recheck, 3000);
      try {
        for (const r of rows) {
          const item = tag(
            main,
            "article",
            r.field + " " + stamp(Date.parse(r.at)) + " " + (r.name || "未同定"),
          );
          if (r.image) {
            const blob = await (await request(s, objectPath(r.image))).blob();
            if (generation !== page || !online(s) || document.hidden) return;
            picture(item, blob);
          }
        }
      } catch (e) {
        hideShared();
        throw e;
      }
    });
  }
}
function hideShared() {
  if (shared) {
    clear();
    say("共有表示を終了しました。接続後に観察会から再確認してください");
  }
}
bind("events", meetings);
window.addEventListener("offline", () => {
  hideShared();
  status();
});
window.addEventListener("online", status);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hideShared();
});
setInterval(() => {
  status();
  if (!online(s)) hideShared();
}, 1000);
