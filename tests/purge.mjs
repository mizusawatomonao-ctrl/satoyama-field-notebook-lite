import assert from "node:assert/strict";

export async function exercisePurge({ page, context, origin, save, checkpoint, closeContext, launch, restartOnRevisedCache }) {
  const actors = ["R8破棄甲", "R8破棄乙"];
  const kept = "R8保全";
  const foreign = "R8別所有者";
  const find = (selector) => page.locator(selector);
  const card = (memo) => page.locator("article").filter({hasText:memo});
  const control = (text) => page.getByRole("button",{name:text,exact:true});
  const message = (text) => find("#message").filter({hasText:text}).waitFor();
  const idle = () => page.waitForFunction(()=>!document.querySelector("main").inert,null,{timeout:15000});
  const status = async (text) => {
    await message(text);await idle();
    assert(!/件を完全に削除しました/.test(await find("#message").textContent()));
  };

  async function editSynthetic(flags) {
    return page.evaluate(async flags=>{
      const db=await new Promise((resolve,reject)=>{
        const open=indexedDB.open("device-notes",1);open.onsuccess=()=>resolve(open.result);open.onerror=()=>reject(open.error);
      });
      try{
        await new Promise((resolve,reject)=>{
          const tx=db.transaction("entries","readwrite");
          tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error("synthetic fixture aborted"));
          const store=tx.objectStore("entries");
          const get=store.get(flags.id);
          get.onsuccess=()=>{
            if(!get.result){tx.abort();return;}
            store.put({...get.result,...flags.replace});
          };
        });
      }finally{db.close();}
    },flags);
  }

  async function trashView() {
    await idle();
    await find("#list").click();
    await control("ごみ箱へ").click();
    await page.getByRole("heading",{name:/ごみ箱/}).waitFor();
  }

  async function openConfirm(memos=actors) {
    await trashView();
    for(const memo of memos) await card(memo).locator("input").check();
    await find("#purge").click();
    const dialog=page.getByRole("dialog");
    await dialog.waitFor();
    for(const memo of memos)await dialog.getByText(memo,{exact:false}).waitFor();
    assert.match(await find("#deleteTitle").textContent(),new RegExp(memos.length+"件"));
    return find("#confirmDelete").elementHandle();
  }

  await save(kept,"a.png");
  await save(actors[0],"b.png");
  await save(actors[1],"c.webm");
  const first=await checkpoint("r8-purge-seed");
  const [targetA,targetB]=actors.map(memo=>first.find(row=>row.memo===memo));
  const retained=first.find(row=>row.memo===kept);
  assert(targetA.original&&targetB.original&&retained.original);
  await editSynthetic({id:targetA.id,replace:{rev:2,history:[{rev:1,at:targetA.at,name:"以前の名",memo:"合成旧履歴",place:""}],
    candidates:["R8合成候補"],dataset:"R8合成目録"}});
  await editSynthetic({id:retained.id,replace:{id:"8cb86000-0000-4000-8000-000000000000",owner:"synthetic-other",memo:foreign,trash:true}});
  await find("#list").click();
  for(const memo of actors){
    await card(memo).getByRole("button",{name:"ごみ箱に移す",exact:true}).click();
    await message("ごみ箱に移しました");await idle();
  }
  await trashView();
  assert.equal(await card(foreign).count(),0);
  const base=await checkpoint("r8-purge-before");
  assert.equal(base.length,4);
  assert(base.find(row=>row.id===targetA.id).history.length===1);

  for(const scenario of ["quota","abort"]){
    await openConfirm();
    await page.evaluate(scenario=>{
      const proto=IDBObjectStore.prototype;
      const original=proto.delete;
      window.r8Purge={original,count:0};
      proto.delete=function(key){
        if(this.name==="entries"&&++window.r8Purge.count===2){
          if(scenario==="quota") throw new DOMException("Synthetic low capacity","QuotaExceededError");
          const request=original.call(this,key);
          this.transaction.abort();
          return request;
        }
        return original.call(this,key);
      };
    },scenario);
    await find("#confirmDelete").click();
    await status("削除を中止しました");
    assert.equal(await page.evaluate(()=>{
      const state=window.r8Purge;
      IDBObjectStore.prototype.delete=state.original;
      delete window.r8Purge;
      return state.count;
    }),2);
    assert.deepEqual(await checkpoint("r8-purge-"+scenario),base);
  }

  await openConfirm();
  await editSynthetic({id:targetB.id,replace:{owner:"synthetic-other"}});
  await find("#confirmDelete").click();
  await status("削除を中止しました");
  assert.deepEqual(await checkpoint("r8-purge-owner"),base.map(row=>row.id===targetB.id?{...row,owner:"synthetic-other"}:row));
  await editSynthetic({id:targetB.id,replace:{owner:"local"}});

  const pinnedScope=await openConfirm();
  await find("#query").evaluate(input=>{
    input.value="R8破棄甲";
    input.dispatchEvent(new Event("input",{bubbles:true}));
  });
  assert.equal(await find("#confirmDelete").count(),0);
  await pinnedScope.evaluate(button=>button.click());
  assert.deepEqual(await checkpoint("r8-purge-scope"),base);

  const oldConfirm=await openConfirm();
  const second=await context.newPage();
  try{
    await second.goto(origin+"/",{waitUntil:"domcontentloaded"});
    await second.locator("#list").click();
    await second.getByRole("button",{name:"ごみ箱へ",exact:true}).click();
    await second.locator("article").filter({hasText:actors[0]}).getByRole("button",{name:"元に戻す",exact:true}).click();
    await second.locator("#message").filter({hasText:"元に戻しました"}).waitFor();
  }finally{await second.close();}
  await page.bringToFront();
  await status("削除を中止しました");
  assert.equal(await find("#confirmDelete").count(),0);
  await oldConfirm.evaluate(button=>button.click());
  const afterTab=await checkpoint("r8-purge-stale-tab");
  assert.deepEqual(afterTab,base.map(row=>{
    if(row.id!==targetA.id)return row;
    const {trash,...rest}=row;
    return {...rest,rev:row.rev+1};
  }));
  await find("#list").click();
  await card(actors[0]).getByRole("button",{name:"ごみ箱に移す",exact:true}).click();
  await message("ごみ箱に移しました");await idle();
  const beforeDelete=await checkpoint("r8-purge-before-unknown");

  await openConfirm();
  await page.evaluate(ids=>{
    const proto=IDBObjectStore.prototype;
    const get=proto.get, remove=proto.delete;
    window.r8Unclear={get,remove,deletes:0,blocked:0};
    proto.delete=function(key){
      if(this.name==="entries"&&ids.includes(key))window.r8Unclear.deletes++;
      return remove.call(this,key);
    };
    proto.get=function(key){
      const state=window.r8Unclear;
      if(this.name==="entries"&&this.transaction.mode==="readonly"&&state.deletes===2&&state.blocked===0&&ids.includes(key)){
        state.blocked++;
        throw new Error("Synthetic readback interruption after completion");
      }
      return get.call(this,key);
    };
  },[targetA.id,targetB.id]);
  await find("#confirmDelete").click();
  await status("削除結果が不明です");
  assert.equal(await find("#purge").count(),0);
  const remaining=beforeDelete.filter(row=>row.id!==targetA.id&&row.id!==targetB.id);
  assert.deepEqual(await checkpoint("r8-purge-unknown-committed"),remaining);
  await find("#resolve").click();
  await status("対象は残っていません");
  assert.deepEqual(await page.evaluate(()=>{
    const state=window.r8Unclear;
    IDBObjectStore.prototype.get=state.get;
    IDBObjectStore.prototype.delete=state.remove;
    delete window.r8Unclear;
    return [state.deletes,state.blocked];
  }),[2,1]);
  assert.deepEqual(await checkpoint("r8-purge-original-readonly-lookup"),remaining);
  await closeContext();
  const offline=await launch(true);
  await restartOnRevisedCache(remaining,"r8-purge-update-restart");
  console.log("R8 purge: capacity/abort atomic, owner/scope/old-tab denied, completed readback failed then read-only lookup, no resurrection");
  return offline;
}
