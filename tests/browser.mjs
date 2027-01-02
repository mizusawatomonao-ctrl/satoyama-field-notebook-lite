import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { networkInterfaces } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { exercisePurge } from "./purge.mjs";
import { contentSecurityPolicy, loopbackServer, origin, port, readAssets } from "../loopback.mjs";

const mode = process.argv[2];
assert(["basic", "faults", "purge-r8", "update", "nojs", "csp"].includes(mode), "Choose basic, faults, purge-r8, update, nojs or csp");
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const require = createRequire(import.meta.url);
const playwrightPath = process.env.B1_PLAYWRIGHT_CORE;
const playwrightMetadata = require(playwrightPath ? join(playwrightPath, "package.json") : "playwright-core/package.json");
assert.equal(playwrightMetadata.version, "1.63.0", "Use the locked Playwright Core version");
const { chromium } = require(playwrightPath || "playwright-core");
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  /^(systemroot|windir|localappdata|temp|tmp|userprofile|programfiles|programdata|path|comspec)$/i.test(name)));
const browserOptions = {
  env, executablePath: realpathSync(process.env.B1_CHROMIUM_PATH || chromium.executablePath()),
  headless: true, chromiumSandbox: true,
  args: ["--disable-extensions","--disable-sync","--disable-background-networking","--disable-component-update",
    "--disable-gpu","--proxy-server=http://127.0.0.1:1","--proxy-bypass-list=127.0.0.1",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
};
const results = process.env.B1_REGRESSION_RESULTS || join(root,".test-results");
mkdirSync(results,{recursive:true});
assert(lstatSync(results).isDirectory());
const dir = mkdtempSync(join(results,mode+"-"));
const profile = mkdtempSync(join(dir,"profile-"));
const dist = join(root,"dist-basic");
let context, page, profileClosed = false, outage = "", deliberateUnavailable = 0;
const requests = [], errors = [], serverRejects = [], cspRefusals = [];
const fresh = readAssets(new URL("../dist-basic/", import.meta.url));
const files = new Map(fresh);
if(mode==="update"){
  const previous = process.env.B1_PREVIOUS_DIST;
  if(previous){
    const old=realpathSync(previous);
    assert.notEqual(old,realpathSync(dist));
    for(const name of files.keys())files.set(name,readFileSync(join(old,name)));
    console.log("Update input: supplied previous distribution");
  }else{
    const html=files.get("index.html").toString("utf8").replace('<template id="vault"></template>','<button id="vault">原本整理</button>');
    const worker=files.get("sw.js").toString("utf8");
    files.set("index.html",Buffer.from(html));
    files.set("sw.js",Buffer.from(worker.replace(/const cacheName = prefix \+ "[a-f0-9]{24}";/,
      'const cacheName = prefix + "111111111111111111111111";')
      .replace(/"\/":"[a-f0-9]{64}"/,'"/":"'+createHash("sha256").update(html).digest("hex")+'"')));
    console.log("Update input: synthetic previous cache");
  }
}
const server = loopbackServer(files, {
  onDenied: result => serverRejects.push(result),
  unavailable: name => {
    if(name!==outage)return false;
    deliberateUnavailable++;
    return true;
  }
});
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fixture = (name) => join(root,"tests","sample","input",name);
const find = (selector) => page.locator(selector);
const click = (name) => page.getByRole("button",{name,exact:true}).click();
const message = (text) => find("#message").filter({hasText:text}).waitFor();
const card = (text) => find("article").filter({hasText:text});
const operation = (name) => console.log(new Date().toISOString(),name);

async function withDeadline(task, label, milliseconds=15000){
  let timer;
  try{
    return await Promise.race([task(),new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(Error(label+" timed out after "+milliseconds+" ms")),milliseconds);
    })]);
  }finally{clearTimeout(timer);}
}

async function launch(offline) {
  operation(offline?"Opening dedicated profile offline":"Opening dedicated profile for local setup");
  profileClosed=false;
  context = await chromium.launchPersistentContext(profile,{...browserOptions,offline,acceptDownloads:true,
    javaScriptEnabled:mode!=="nojs",timezoneId:"Asia/Tokyo",timeout:20000});
  page = context.pages()[0];
  page.setDefaultTimeout(15000);
  context.on("request",request => requests.push([request.method(),request.url(),request.postData(),!!request.serviceWorker()]));
  const watchTab = tab => {
    tab.on("pageerror",error => {
      const frame=error.stack?.match(/(?:device|vault)\.js:\d+:\d+/)?.[0];
      errors.push({name:error.name,frame});
    });
    tab.on("websocket",socket => requests.push(["WS",socket.url(),null]));
    tab.on("console",message=>{
      if(/(?:violates?|violating).*Content Security Policy|refused to connect/i.test(message.text()))cspRefusals.push(message.type());
    });
  };
  watchTab(page);
  context.on("page",watchTab);
  const first = await page.goto(origin+"/",{waitUntil:"domcontentloaded",timeout:15000});
  assert.equal(await first.headerValue("content-security-policy"),contentSecurityPolicy);
  if(mode==="nojs")return;
  try {
    await find("#status").filter({hasText:"圏外準備済"}).waitFor({ timeout: 18000 });
  } catch (error) {
    const startup = await withDeadline(() => page.evaluate(async () => {
      const registration = await navigator.serviceWorker.getRegistration();
      const safeState = document.querySelector("#status")?.textContent || "";
      return {
        status: safeState.includes("圏外準備未完了") ? "broken" : safeState.includes("圏外準備中") ? "pending" : "other",
        secureContext: window.isSecureContext,
        controller: Boolean(navigator.serviceWorker.controller),
        installing: registration?.installing?.state || null,
        waiting: registration?.waiting?.state || null,
        active: registration?.active?.state || null,
        cacheCount: (await caches.keys()).length
      };
    }), "Inspect isolated startup", 3500).catch(() => ({ unavailable: true }));
    console.log("B1 startup diagnostic", JSON.stringify({ ...startup, pageErrors: errors, requests: requests.length, serverDenials: serverRejects.length }));
    throw error;
  }
  if (offline) {
    assert(first.fromServiceWorker());
    await page.waitForFunction(() => !navigator.onLine);
  } else {
    const interfaces = Object.entries(networkInterfaces());
    const loopbackOnly = process.platform === "linux" && interfaces.length === 1 &&
      interfaces[0][0] === "lo" && interfaces[0][1].length > 0 &&
      interfaces[0][1].every(address => address.internal);
    if (loopbackOnly) {
      // Loopback is excluded from Chromium's Linux online-link detection.
      assert.equal(first.url(), origin + "/");
      assert.equal(first.status(), 200);
      assert.equal(first.fromServiceWorker(), false);
      console.log("B1 isolated loopback setup", JSON.stringify({
        navigatorOnline: await page.evaluate(() => navigator.onLine),
        status: first.status(),
        fromServiceWorker: first.fromServiceWorker(),
      }));
    } else {
      await page.waitForFunction(() => navigator.onLine);
    }
  }
  operation(offline?"Offline profile ready":"Local setup complete");
}

async function closeContext(){
  if(!context)return;
  const active=context;
  context=undefined;
  await withDeadline(()=>active.close(),"Close dedicated browser");
  profileClosed=true;
}

async function closeServer(){
  if(server.listening){
    const closed=new Promise(resolve=>server.close(resolve));
    server.closeAllConnections();
    await withDeadline(()=>closed,"Close dedicated test server",5000);
  }
}

async function checkpoint(stage){
  const state=await page.evaluate(async () => {
    if (!(await indexedDB.databases()).some(db => db.name === "device-notes")) return null;
    const db=await new Promise((resolve,reject) => {
      const open=indexedDB.open("device-notes",1);
      open.onsuccess=()=>resolve(open.result);
      open.onerror=()=>reject(open.error);
    });
    const stores=[...db.objectStoreNames];
    const records=await new Promise((resolve,reject) => {
      const request=db.transaction("entries").objectStore("entries").getAll();
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
    });
    db.close();
    const sha=async blob => blob ? [...new Uint8Array(await crypto.subtle.digest("SHA-256",await blob.arrayBuffer()))]
      .map(byte=>byte.toString(16).padStart(2,"0")).join("") : null;
    const rows=[];
    let logical=0, original=0;
    for(const {photo,thumb,...meta} of records){
      original+=photo?.size??0;
      logical+=(photo?.size??0)+(thumb?.size??0)+new TextEncoder().encode(JSON.stringify(meta)).length;
      rows.push({...meta,original:await sha(photo),preview:await sha(thumb)});
    }
    const storage=await navigator.storage.estimate();
    return {rows,stores,logical,original,estimate:storage.usage,quota:storage.quota,quotaFree:storage.quota-storage.usage,
      otherStorage:localStorage.length+sessionStorage.length};
  });
  if (!state) return [];
  assert.deepEqual(state.stores,["entries"]);
  assert.equal(state.otherStorage,0);
  writeFileSync(join(dir,stage+".json"),JSON.stringify(state,null,2)+"\n");
  console.log(stage,JSON.stringify({rows:state.rows.length,logical:state.logical,original:state.original,
    estimate:state.estimate,quota:state.quota,quotaFree:state.quotaFree}));
  return state.rows;
}

async function save(memo,name){
  operation("Saving synthetic record: "+(name||"memo only"));
  await find("#new").click();
  await find("#memo").fill(memo);
  if(name) await find("#photo").setInputFiles(fixture(name));
  await find("#save").click();
  await message("端末に保存しました");
  operation("Saved synthetic record");
}

async function setName(memo,name){
  await find("#list").click();
  await find("#query").fill(memo);
  await card(memo).getByRole("button",{name:"開く",exact:true}).click();
  await click("訂正");
  await find("summary").click();
  await find("#name").fill(name);
  await find("#save").click();
  await message("端末に保存しました");
}

async function download(trigger,filename){
  const [item]=await Promise.all([page.waitForEvent("download"),trigger()]);
  assert(!readFileExists(filename),"Use a new download path");
  await item.saveAs(filename);
  await item.delete();
  return readFileSync(filename);
}

function readFileExists(filename){
  try{readFileSync(filename);return true;}catch(error){if(error.code!=="ENOENT")throw error;return false;}
}

async function basic(){
  const memo="木陰で一輪";
  await find("#photo").setInputFiles(fixture("a.png"));
  await find("#memo").fill(memo);
  assert.equal(await find("#vault").count(),0);
  const navigation=["new","list"];
  for(const id of navigation){
    let confirmed=false;
    page.once("dialog",dialog => {confirmed=true;return dialog.dismiss();});
    await find("#"+id).click();
    assert(confirmed);
    assert.equal(await find("#memo").inputValue(),memo);
    assert.equal(await find("#photo").evaluate(input=>input.files.length),1);
  }
  await find("#save").click();await message("端末に保存しました");
  await closeContext();await launch(true);
  await setName(memo,"合成花の採用名");
  const file=join(dir,"external-a.png");
  assert.deepEqual(await download(()=>page.getByRole("link",{name:"原本を書き出す"}).click(),file),readFileSync(fixture("a.png")));
  await find("#check").setInputFiles(file);
  await message("原本と一致");
  const baseline=await checkpoint("basic-original");
  assert.equal(baseline.length,1);
  assert.equal(baseline[0].original,digest(readFileSync(fixture("a.png"))));
  assert.equal(baseline[0].name,"合成花の採用名");
  for(const [name,fixture] of [["未退避単独","c.webm"],["複数甲","b.png"],["複数乙","b.png"],
    ["絞込甲","b.png"],["絞込乙","b.png"],["対象外","b.png"]]) await save(name,fixture);
  const pre=await checkpoint("basic-before-trash");
  await find("#list").click();
  for(const text of ["未退避単独","複数甲","複数乙","絞込甲","絞込乙","対象外"]){
    await card(text).getByRole("button",{name:"ごみ箱に移す",exact:true}).click();
    await message("ごみ箱に移しました");
  }
  await click("ごみ箱へ");
  await card("対象外").getByRole("button",{name:"元に戻す",exact:true}).click();
  await message("元に戻しました");
  await page.getByRole("heading",{name:/ごみ箱/}).waitFor();
  await card("未退避単独").locator("input").check();
  const queued=await checkpoint("basic-before-purge");
  assert.equal(queued.length,7);
  await confirmPurge(["未退避単独"],true);
  assert.deepEqual(await checkpoint("basic-cancel"),queued);
  await confirmPurge(["未退避単独"]);
  const afterOne=await checkpoint("basic-purge-one");
  assert.deepEqual(afterOne,queued.filter(row=>row.memo!=="未退避単独"));
  for(const text of ["複数甲","複数乙"]) await card(text).locator("input").check();
  await confirmPurge(["複数甲","複数乙"]);
  const afterMultiple=await checkpoint("basic-purge-multiple");
  assert.deepEqual(afterMultiple,afterOne.filter(row=>!row.memo.startsWith("複数")));
  await find("#query").fill("絞込");
  await click("表示中を全選択");
  await confirmPurge(["絞込甲","絞込乙"]);
  const afterAll=await checkpoint("basic-purge-filter");
  assert.deepEqual(afterAll,afterMultiple.filter(row=>!row.memo.startsWith("絞込")));
  await closeContext();await launch(true);
  const after=await checkpoint("basic-restart");
  assert.deepEqual(after,afterAll);
  assert.equal(after.length,2);
  assert.deepEqual(after.find(row=>row.memo===memo),baseline[0]);
  const kept=pre.find(row=>row.memo==="対象外");
  assert.deepEqual(after.find(row=>row.memo==="対象外"),{...kept,rev:kept.rev+2});
  assert.deepEqual(readFileSync(file),readFileSync(fixture("a.png")));
  await restartOnRevisedCache(after,'basic-update-restart');
  await save("追加保存","a.png");
  console.log("B1: draft",navigation.length,"restart, search, name, byte-identical external readback, cancel, restore, 1+2+2 purges, nonresurrection, additional save");
}

async function confirmPurge(targets,cancel=false){
  const count=targets.length;
  await find("#purge").click();
  const dialog=page.getByRole("dialog");
  await dialog.waitFor();
  assert.match(await find("#deleteTitle").textContent(),new RegExp(count+"件"));
  assert.match(await find("#deleteWarning").textContent(),/未退避.*復元できません.*外部/);
  for(const target of targets)await dialog.getByText(target,{exact:false}).waitFor();
  await find(cancel?"#cancelDelete":"#confirmDelete").click();
  await dialog.waitFor({state:"detached"});
  await page.waitForFunction(()=>!document.querySelector("main").inert,null,{timeout:15000});
  await message(cancel?"取り消しました":count+"件を完全に削除しました");
}

async function saveFaults(){
 const names=['memo','at','place','name'];
 const expected=['木陰で一輪・','2026-12-31T10:12','合成の場所','合成の花'];
 const png=readFileSync(fixture('a.png'));
 const initialRev=await page.evaluate(async()=>await caches.keys());
 assert.equal(initialRev.length,1);
 assert.equal(await find('#vault, #events, #sync, #login, #signup').count(),0);
 await page.getByText('観察会',{exact:true}).waitFor({state:'hidden'});
 async function fill(fault){
  await find('#new').click();
  await find('summary').click();
  await find('#photo').setInputFiles(fixture('b.png'));
  await find('#photo').setInputFiles(fixture('a.png'));
  for(const [i,id] of names.entries())await find('#'+id).fill(expected[i]+(id==='memo'?fault:''));
 }
 const settled=()=>page.waitForFunction(()=>!document.querySelector('main').inert);
 const submit=async()=>{await find('#save').click();await settled();};
 const currentState=()=>page.evaluate(()=>window.saveFaultState);
 async function checkDraft(fault){
  for(const [i,id] of names.entries())assert.equal(await find('#'+id).inputValue(),expected[i]+(id==='memo'?fault:''));
  assert.equal(await find('#photo').evaluate(input=>input.files[0].size),png.length);
 }
 for(const fault of ['abort','quota','readback']){
  await fill(fault);
  const n=(await checkpoint('fault-before-'+fault)).length;
  await page.evaluate(fault=>{
   if(!window.idbNative){
    window.idbNative={put:IDBObjectStore.prototype.put,get:IDBObjectStore.prototype.get};
    IDBObjectStore.prototype.put=function(row,...args){
     const state=window.saveFaultState;
     if(!state||this.name!=='entries')return window.idbNative.put.call(this,row,...args);
     state.writes++;
     state.key??=row.id;
     if(state.writes===1&&state.fault==='quota')throw new DOMException('synthetic limit','QuotaExceededError');
     const out=window.idbNative.put.call(this,row,...args);
     if(state.writes===1&&state.fault==='abort')this.transaction.abort();
     if(state.writes===1&&state.fault==='readback')state.toBlock=2;
     return out;
    };
    IDBObjectStore.prototype.get=function(key){
     const state=window.saveFaultState;
     if(this.name==='entries'&&this.transaction.mode==='readonly'&&state?.key===key&&state.toBlock){
      state.toBlock--;state.blocked++;
      throw new DOMException('synthetic readback','UnknownError');
     }
     return window.idbNative.get.call(this,key);
    };
   }
   window.saveFaultState={fault,writes:0,blocked:0,toBlock:0,key:null};
  },fault);
  await submit();
  await checkDraft(fault);
  assert.doesNotMatch(await find('#message').innerText(),/端末に保存しました/);
  const during=await checkpoint('fault-during-'+fault);
  assert.equal(during.length,n+(fault==='readback'?1:0));
  const key=(await currentState()).key;
  if(fault==='readback'){
   await message('同じ記録');
   assert.equal(await find('#save').innerText(),'保存結果を照会');
   await submit();await checkDraft(fault);
   await message('まだ読めません');
  }
  await submit();await message('端末に保存しました');
  const state=await currentState();
  assert.equal(state.key,key);
  assert.equal(state.writes,fault==='readback'?1:2);
  assert.equal(state.blocked,fault==='readback'?2:0);
  const final=await checkpoint('fault-final-'+fault);
  const note=final.find(r=>r.id===key);
  assert.equal(final.length,n+1);
  assert.equal(note.original,digest(png));
  assert.equal(note.size,png.length);assert.equal(note.rev,1);
  assert(note.mediaId&&note.preview&&note.owner==='local');
  assert.deepEqual(note.history,[]);
  assert.deepEqual([note.memo,note.at,note.place,note.name],[expected[0]+fault,'2026-12-31T01:12:00.000Z',expected[2],expected[3]]);
  await page.evaluate(()=>{window.saveFaultState=null;});
  console.log('fault result',fault,JSON.stringify(state));
 }
 const primary=page;const second=await context.newPage();
 await second.goto(origin+'/');
 const openEdit=async(target)=>{
  await target.locator('#list').click();
  await target.locator('article').filter({hasText:expected[0]+'readback'}).getByRole('button',{name:'開く',exact:true}).click();
  await target.getByRole('button',{name:'訂正',exact:true}).click();
 };
 await openEdit(primary);await primary.locator('#memo').fill('旧タブの入力を保全');
 await openEdit(second);await second.locator('#memo').fill('新タブで確定');
 await second.locator('#save').click();
 await second.getByText('端末に保存しました',{exact:true}).waitFor();
 await second.close();await primary.bringToFront();
 await primary.waitForFunction(()=>!document.querySelector('main').hidden);
 assert.equal(await primary.locator('#memo').inputValue(),'旧タブの入力を保全');
 await submit();
 const prior=await checkpoint('fault-stale-tab');
 assert.equal(prior.length,3);
 const updated=prior.find(r=>r.memo==='新タブで確定');
 assert.equal(updated.rev,2);assert.equal(updated.original,digest(png));assert.equal(updated.history[0].memo,expected[0]+'readback');
 await closeContext();await launch(true);
 const restored=await checkpoint('fault-restart');
 assert.deepEqual(restored,prior);
 await restartOnRevisedCache(prior,'fault-update-restart');
 console.log('B1 faults: exact record preserved, old tab retained draft, updated cache and restarted offline, no sharing controls');
}

async function restartOnRevisedCache(before,stage){
 await context.setOffline(false);
 const revision='d1234567890abcde12345678';
 files.set('sw.js',Buffer.from(files.get('sw.js').toString('utf8').replace(/const cacheName = prefix \+ "[a-f0-9]{24}";/,'const cacheName = prefix + "'+revision+'";')));
 server.listen(port,'127.0.0.1');await once(server,'listening');
 await page.evaluate(async()=>await (await navigator.serviceWorker.getRegistration()).update());
 await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting);
 await page.goto('about:blank');
 const probe=await context.newPage();await probe.goto(origin+'/');
 await probe.waitForFunction(async next=>(await caches.keys()).join('')==='device-static-v1-'+next,revision);
 await page.close();page=probe;
 assert.equal(await find('#vault, #events, #sync').count(),0);
 await context.setOffline(true);await closeServer();await closeContext();await launch(true);
 assert.deepEqual(await checkpoint(stage),before);
 assert.equal(await find('#vault, #events, #sync').count(),0);
}

async function observeUpdate(expected){
  return withDeadline(()=>page.evaluate(async state=>{
    const registration=await navigator.serviceWorker.getRegistration();
    return new Promise((resolve,reject)=>{
      registration.addEventListener("updatefound",()=>{
        const worker=registration.installing;
        const inspect=()=>{
          if (worker.state===state)resolve(worker.state);
          else if (worker.state==="redundant")reject(Error("Unexpected redundant service worker"));
        };
        worker.addEventListener("statechange",inspect);
        inspect();
      },{once:true});
      registration.update().catch(reject);
    });
  },expected),"Observe service worker "+expected);
}

async function updateFromOlderCache(){
  const prior=await page.evaluate(()=>caches.keys());
  assert.equal(prior.length,1);
  const next=/const cacheName = prefix \+ "([a-f0-9]{24})";/.exec(fresh.get("sw.js").toString())[1];
  assert.notEqual(prior[0],"device-static-v1-"+next);
  await save("更新前の保全写真","a.png");
  const before=await checkpoint("update-old-cache");
  const second=await context.newPage();
  const secondNavigation=await second.goto(origin+"/",{waitUntil:"domcontentloaded",timeout:15000});
  assert(secondNavigation.fromServiceWorker());
  await page.bringToFront();
  await find("#new").click();
  await find("#photo").setInputFiles(fixture("b.png"));
  await find("#memo").fill("更新途中の未保存入力");

  for (const [name, bytes] of fresh) files.set(name,bytes);
  server.listen(port,"127.0.0.1");await once(server,"listening");
  await context.setOffline(false);
  outage="style.css";
  assert.equal(await observeUpdate("redundant"),"redundant");
  assert(deliberateUnavailable>0,"Expected a deliberately failed local asset fetch");
  assert.deepEqual(await page.evaluate(()=>caches.keys()),prior);
  assert.equal(await find("#memo").inputValue(),"更新途中の未保存入力");
  assert.equal(await find("#photo").evaluate(input=>input.files.length),1);
  assert.deepEqual(await checkpoint("update-interrupted"),before);

  outage="";
  const installing=context.waitForEvent("serviceworker",{timeout:15000});
  assert.equal(await observeUpdate("installed"),"installed");
  const worker=await installing;
  await page.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting,null,{timeout:15000});
  assert.equal(await find("#memo").inputValue(),"更新途中の未保存入力");
  assert.equal(await find("#photo").evaluate(input=>input.files.length),1);
  await find("#save").click();await message("端末に保存しました");
  const saved=await checkpoint("update-before-activation");
  assert.equal(saved.length,2);
  assert(saved.some(row=>row.memo==="更新途中の未保存入力"&&row.original===digest(readFileSync(fixture("b.png")))));
  assert.deepEqual(saved.find(row=>row.id===before[0].id),before[0]);
  await page.goto("about:blank");
  assert(await second.evaluate(async()=>!!(await navigator.serviceWorker.getRegistration()).waiting));
  await second.close();
  const keys=await withDeadline(()=>worker.evaluate(async expected=>{
    const limit=Date.now()+12000;
    while(Date.now()<limit){
      const keys=await caches.keys();
      if(!self.registration.waiting&&keys.length===1&&keys[0]===expected)return keys;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error("Updated cache did not become the only active generation");
  },"device-static-v1-"+next),"Activate the new cache after old tabs leave");
  assert.deepEqual(keys,["device-static-v1-"+next]);

  await closeServer();await closeContext();await launch(true);
  assert.deepEqual(await checkpoint("update-restart-offline"),saved);
  assert.equal(await find("#vault, #events, #sync").count(),0);
  await context.setOffline(false);
  assert.deepEqual(await checkpoint("update-after-reconnect"),saved);
  console.log("B1 update: old cache on failed asset, old tab holds activation, draft retained and saved, new cache alone, offline restart and reconnect");
}

function removeOwned(directory){
  const root=realpathSync(dir);
  assert(lstatSync(directory).isDirectory()&&!lstatSync(directory).isSymbolicLink());
  const target=realpathSync(directory);
  const local=relative(root,target);
  assert(local&&!local.startsWith("..")&&!isAbsolute(local));
  rmSync(target,{recursive:true,force:true,maxRetries:6,retryDelay:150});
}

try{
  server.listen(port,"127.0.0.1");await once(server,"listening");
  await launch(false);
  console.log("Chromium",context.browser().version(),"mode",mode,"dir",dir);
  const cspProbe="http://127.0.0.1:1/b1-csp-test";
  if(mode==="nojs"){
    assert.equal(await find("button#vault").count(),0);
    assert.equal(await find("template#vault").count(),1);
    assert.equal(await find("nav button").count(),2);
    console.log("B1 static page: no original-removal control with JavaScript disabled");
  }else if(mode==="csp"){
    const observation=await withDeadline(()=>page.evaluate(async target=>{
      const violation=new Promise(resolve=>document.addEventListener("securitypolicyviolation", event=>{
        if(event.effectiveDirective==="connect-src")resolve({ effectiveDirective:event.effectiveDirective, disposition:event.disposition });
      },{once:true}));
      await fetch(target,{credentials:"omit"}).then(()=>{throw Error("CSP probe was not rejected");},()=>{});
      return violation;
    },cspProbe),"CSP loopback control");
    assert.deepEqual(observation,{effectiveDirective:"connect-src",disposition:"enforce"});
    console.log("B1 CSP control",JSON.stringify({source:"injected-other-origin-loopback-GET",...observation}));
  }else{
    operation("Switching browser offline");
    await withDeadline(()=>context.setOffline(true),"Set dedicated browser offline");
    await page.waitForFunction(()=>!navigator.onLine,null,{timeout:15000});
    operation("Stopping dedicated local server");
    await closeServer();
    operation("Dedicated server stopped");
    await (mode === "purge-r8" ? exercisePurge({page,context,origin,save,checkpoint,closeContext,launch,restartOnRevisedCache}) :
      mode === "faults" ? saveFaults() : mode === "update" ? updateFromOlderCache() : basic());
  }
  const traffic={staticPage:0,staticWorker:0,localBlobReads:0,controlledLoopback:0,rejected:[]};
  for(const [method,url,body,byWorker] of requests){
    const u=new URL(url);
    if(mode==="csp"&&method==="GET"&&url===cspProbe&&body===null){traffic.controlledLoopback++;continue;}
    if(method==="GET" && body===null && u.origin===origin){
      if(u.protocol==="blob:"){traffic.localBlobReads++;continue;}
      if(u.protocol==="http:"&&!u.search&&!u.hash&&(u.pathname==="/"||u.pathname==="/favicon.ico"||files.has(u.pathname.slice(1)))){
        if(byWorker)traffic.staticWorker++;else traffic.staticPage++;
        continue;
      }
    }
    traffic.rejected.push({method,scheme:u.protocol,sameOrigin:u.origin===origin,hasBody:body!==null});
  }
  console.log("Traffic classes",JSON.stringify(traffic));
  console.log("Page errors, server denials and CSP",JSON.stringify({errors,serverRejects,cspRefusals,deliberateUnavailable}));
  assert.deepEqual(errors,[]);
  assert.deepEqual(serverRejects,[]);
  if(mode!=="csp")assert.deepEqual(cspRefusals,[]);
  assert.deepEqual(traffic.rejected,[]);
  await closeContext();
  console.log("PASS-B1", mode,"requests",requests.length,"rejected",traffic.rejected.length);
}finally{
  try{await closeContext();}finally{
    try{await closeServer();}finally{if(profileClosed)removeOwned(profile);}
  }
}
