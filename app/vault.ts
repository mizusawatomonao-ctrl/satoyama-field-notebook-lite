
// One attachment per observation, as in the -05 standalone profile.
export const formats = ["image/jpeg","image/png","image/webp","video/webm","video/mp4"];
export const hex = (x:unknown) => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
export const uuid = (x:unknown) => typeof x === "string" && /^[a-f0-9-]{36}$/.test(x);
export const maxBatch = 96 * 1024 * 1024;
export type Receipt = {bundle:string; sha:string; rev:number; saved:string};
type Label = {id:string; mediaId?:string; rev:number; size?:number; hash?:string; mime?:string;
  photo?:Blob; thumb?:Blob; receipt?:Receipt; name:string; memo:string; place:string; at:string};
type Member = {observation:string; attachment:string; version:number; file:string; mime:string;
  size:number; sha256:string};
export const attachment = (n:Label) => n.mediaId || n.id;
export const kind = (n:Label) => n.mime || n.photo?.type || "";
export const video = (n:Label) => kind(n).startsWith("video/");
export const filename = (n:Label) => n.id+"_"+attachment(n)+"."+kind(n).split("/")[1];
const enc = new TextEncoder();
const fail = () :never => {throw Error("退避一式の欠落・重複・版・内容を確認してください。対象は変更していません");};
function member(n:Label, version:number):Member {
  return {observation:n.id,attachment:attachment(n),version,file:filename(n),mime:kind(n),size:n.size!,sha256:n.hash!};
}
export async function digest(blob: Blob) {
  const h = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return Array.from(new Uint8Array(h), b => b.toString(16).padStart(2,"0")).join("");
}
// Fixed USTAR subset. No archive paths, links, extensions or filesystem extraction.
// Rebuild every header exactly and require zero padding, a canonical map and exact EOF.
function header(name:string, size:number) {
  const h = new Uint8Array(512);
  const put = (offset:number,value:string) => h.set(enc.encode(value),offset);
  put(0,name);
  put(100,"0000600\0"+"0000000\0"+"0000000\0"+size.toString(8).padStart(11,"0")+"\0"+"00000000000\0        0");
  put(257,"ustar\0"+"00");
  put(148,h.reduce((sum,b)=>sum+b,0).toString(8).padStart(6,"0")+"\0 ");
  return h;
}
const padding = (length:number) => (512-length%512)%512;
export const albumName = (index:number) => index ? "index-"+(index+1)+".html" : "index.html";

export function pack(rows:Label[], books:Blob[] = []) {
  const files=rows.map(n=>member(n,n.rev));
  const parts:BlobPart[]=[];
  const add = (name:string,blob:Blob)=>{
    parts.push(header(name,blob.size),blob,new Uint8Array(padding(blob.size)));
  };
  add("map.json",new Blob([JSON.stringify({format:"SFN.local/1",files})]));
  rows.forEach((n,i)=>add(files[i].file,n.photo!));
  books.forEach((book,i)=>add(albumName(i),book));
  parts.push(new Uint8Array(1024));
  const tar = new Blob(parts,{type:"application/x-tar"});
  if (files.length>256 || tar.size>maxBatch) throw Error("1回96 MiB・256件まで。小分けにしてください");
  return tar;
}
export async function unpack(file:File, rows:Label[], restore:boolean) {
  if (!file.size || file.size>maxBatch || !rows.length) fail();
  // Snapshot only the bytes freshly read from the user-selected external file.
  const data = new Uint8Array(await file.arrayBuffer());
  if (data.length!==file.size) fail();
  let cursor=0;
  const check=(expect:Uint8Array)=>{
    for (const b of expect) if (data[cursor++]!==b) fail();
  };
  const next=(name:string,size:number,mime:string)=>{
    if (!Number.isSafeInteger(size) || size<1 || size>data.length-cursor) fail();
    check(header(name,size));
    const b = new Blob([data.subarray(cursor,cursor+size)],{type:mime});
    cursor+=size;
    check(new Uint8Array(padding(size)));
    return b;
  };
  const len=parseInt(new TextDecoder().decode(data.subarray(124,135)),8);
  if (len>256*1024) fail();
  const raw=await next("map.json",len,"application/json").text();
  const {files} = JSON.parse(raw) as {files:Member[]};
  if (!Array.isArray(files) || !files.length || files.length>256 || (!restore && files.length!==rows.length) ||
      JSON.stringify({format:"SFN.local/1",files})!==raw) fail();
  const ids=new Set<string>(), blobs=new Map<string,Blob>(), members=new Map<string,Member>();
  for (const f of files) {
    if (!uuid(f.observation) || !uuid(f.attachment) || !Number.isSafeInteger(f.version) || f.version<1 ||
        !formats.includes(f.mime) || !hex(f.sha256) || f.file!==f.observation+"_"+f.attachment+"."+f.mime.split("/")[1] ||
        ids.has(f.attachment) || blobs.has(f.observation)) fail();
    const blob=next(f.file,f.size,f.mime);
    if (await digest(blob)!==f.sha256) fail();
    ids.add(f.attachment); blobs.set(f.observation,blob); members.set(f.observation,f);
  }
  const originalsEnd = cursor;
  // Album members are optional. Check the tar structure without decoding or
  // trusting their bytes. The per-original receipt excludes every album page.
  for (let i = 0; data.length - cursor > 1024; i++) {
    if (i >= files.length) fail();
    const size = parseInt(new TextDecoder().decode(data.subarray(cursor+124,cursor+135)),8);
    next(albumName(i),size,"text/html");
  }
  check(new Uint8Array(1024));
  if (cursor!==data.length) fail();
  const sha=await digest(new Blob([data.subarray(0,originalsEnd),new Uint8Array(1024)]));
  for (const n of rows) {
    if (restore ? n.receipt?.sha!==sha || !!n.photo : !n.photo || await digest(n.photo)!==n.hash) fail();
    if (JSON.stringify(member(n,restore ? n.receipt!.rev : n.rev))!==JSON.stringify(members.get(n.id))) fail();
  }
  return {sha,blobs};
}
function esc(s:string) {
  return s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll('"',"&quot;").replaceAll("'","&#39;");
}
async function preview(blob:Blob) {
  // Always paint a new raster. Even older thumbnails may contain private metadata.
  const bmp=await createImageBitmap(blob);
  const canvas=document.createElement("canvas");
  try {
    const scale=Math.min(1,480/Math.max(bmp.width,bmp.height));
    canvas.width=Math.max(1,Math.round(bmp.width*scale));
    canvas.height=Math.max(1,Math.round(bmp.height*scale));
    canvas.getContext("2d")!.drawImage(bmp,0,0,canvas.width,canvas.height);
    const jpeg=canvas.toDataURL("image/jpeg",0.78);
    if (!jpeg.startsWith("data:image/jpeg;base64,")) throw Error();
    return jpeg;
  } finally {bmp.close();}
}
export async function albums(rows:Label[], memo:ReadonlySet<string>, pageSize:number) {
  const books:Blob[]=[];
  const total=Math.ceil(rows.length/pageSize);
  for(let i=0;i<total;i++){
    const page=rows.slice(i*pageSize,(i+1)*pageSize);
    const cards:string[]=[];
    for(const n of page) {
      const t=new Date(Date.parse(n.at)+9*3600000).toISOString().slice(0,16).replace("T"," ");
      const image=await preview(n.thumb!);
      const jpeg=Uint8Array.from(atob(image.split(",")[1]),c=>c.charCodeAt(0));
      if(await digest(new Blob([jpeg]))===n.hash)throw Error("原本と等しい縮小画像は書き出せません");
      cards.push('<article><img alt="縮小画像" src="'+image+'"><div><small>'+t+' JST　'+(video(n)?"動画・代表画像":"写真")+
        '</small><h2>'+esc(n.name.trim()||"未同定")+'</h2>'+
        (memo.has(n.id)?'<p>'+esc(n.memo)+'</p>':"")+'<small>'+esc(filename(n))+'</small></div></article>');
    }
    const html='<!doctype html><html lang="ja"><meta charset="utf-8">'+
      '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'+
      '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer">'+
      '<title>森の手帖　閲覧用アルバム</title><style>body{max-width:68rem;margin:auto;background:#f8f6ed;color:#173d2f;padding:5vw;font:16px/1.55 system-ui,sans-serif}'+
      'header{border-bottom:1px solid #96aca0;margin-bottom:1.5rem;padding-bottom:1em}h1,h2{font:600 1.6rem/1.4 serif;margin:.35em 0}h2{font-size:1.25rem}'+
      'main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,17rem),1fr));gap:1rem}article{border-radius:1rem;overflow:hidden;background:white;overflow-wrap:anywhere;break-inside:avoid}'+
      'article div{padding:1rem}small{color:#486456}img{width:100%;height:14rem;object-fit:contain;background:#e6ece3}p{white-space:pre-wrap}</style>'+
      '<header>森の手帖　／　本人用　'+(i+1)+' 冊目・全 '+total+' 冊<h1>観察アルバム</h1>この冊 '+page.length+' 件　全 '+rows.length+' 件　｜　書出し時点の控え・自動更新なし</header><main>'+
      cards.join("")+'</main></html>';
    books.push(new Blob([html],{type:"text/html;charset=utf-8"}));
  }
  return books;
}
