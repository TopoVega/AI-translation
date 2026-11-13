/* ============ 数据 ============ */
const docs = [];   /* 听记列表：仅保存用户导入的真实文件 */
const srcMap = { ai:["src-ai","AI带你看视频"], upload:["src-upload","上传文件"], live:["src-live","钉钉直播"] };
const DEFAULT_CFG = { baseURL:"http://127.0.0.1:8000/v1", apiKey:"", model:"" };  /* 默认：本地大模型 */

let curTranscript = [], curTotal = 0, curMedia = null;

/* ============ 本地持久化（IndexedDB：转写记录 + 原媒体文件 + 文件夹） ============ */
let _idb = null;
function openIDB(){
  return new Promise((resolve, reject)=>{
    if(_idb){ resolve(_idb); return; }
    /* v3：新增 media store —— 原媒体与记录分离存放，
       列表页加载 docs 时不再把整个视频读进内存（此前启动即 OOM 的根源） */
    const req = indexedDB.open("ai-translation-db", 3);
    req.onupgradeneeded = (e)=>{
      const d = e.target.result;
      if(!d.objectStoreNames.contains("docs")) d.createObjectStore("docs", { keyPath:"id" });
      if(!d.objectStoreNames.contains("folders")) d.createObjectStore("folders", { keyPath:"id" });
      if(!d.objectStoreNames.contains("media")) d.createObjectStore("media");
    };
    req.onsuccess = ()=>{ _idb = req.result; resolve(_idb); };
    req.onerror = ()=>reject(req.error);
  });
}
async function saveFolderDB(folder){
  if(!_idb){ try { await openIDB(); } catch(e){ return; } }
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("folders","readwrite");
      tx.objectStore("folders").put(folder);
      tx.oncomplete = ()=>resolve();
      tx.onerror = ()=>resolve();
    } catch(e){ resolve(); }
  });
}
function loadFoldersDB(){
  if(!_idb) return Promise.resolve([]);
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("folders","readonly");
      const req = tx.objectStore("folders").getAll();
      req.onsuccess = ()=>resolve(req.result||[]);
      req.onerror = ()=>resolve([]);
    } catch(e){ resolve([]); }
  });
}
function deleteFolderDB(id){
  if(!_idb) return Promise.resolve();
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("folders","readwrite");
      tx.objectStore("folders").delete(id);
      tx.oncomplete = ()=>resolve();
    } catch(e){ resolve(); }
  });
}
async function saveDoc(doc){
  if(!_idb){
    try { await openIDB(); } catch(e){ return; }
  }
  /* 媒体与记录分离：docs 里只留轻量引用，避免列表加载把整段视频读进内存。
     媒体只在首次保存时写一次，之后每次进度更新不再重复写 GB 级数据。 */
  const blob = doc.mediaBlob || null;
  if(blob && !doc.__mediaSaved){
    await saveMediaBlob(doc.id, blob);
    doc.__mediaSaved = true;
  }
  const lean = Object.assign({}, doc);
  delete lean.mediaBlob;
  delete lean.__mediaSaved;
  if(blob) lean.hasMedia = true;
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("docs","readwrite");
      tx.objectStore("docs").put(lean);
      tx.oncomplete = ()=>resolve();
      tx.onerror = ()=>{ console.error("保存记录失败", tx.error); resolve(); };
    } catch(e){ resolve(); }
  });
}
function loadAllDocs(){
  if(!_idb) return Promise.resolve([]);
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("docs","readonly");
      const req = tx.objectStore("docs").getAll();
      req.onsuccess = ()=>resolve(req.result||[]);
      req.onerror = ()=>resolve([]);
    } catch(e){ resolve([]); }
  });
}
function deleteDoc(id){
  if(!_idb) return Promise.resolve();
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("docs","readwrite");
      tx.objectStore("docs").delete(id);
      tx.oncomplete = ()=>resolve();
    } catch(e){ resolve(); }
  });
}

/* ---------- 原媒体单独存取（按需懒加载，不随记录一起读出） ---------- */
/* ---------- 原媒体存取：Android App 用 Filesystem，桌面/PWA 用 IndexedDB ---------- */
const nativeCache = window.AITingjiNativeCache || null;
function saveMediaBlob(id, blob){
  if(nativeCache && nativeCache.enabled) return nativeCache.save(id, blob);
  if(!blob || !_idb) return Promise.resolve();
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("media","readwrite");
      tx.objectStore("media").put(blob, id);
      tx.oncomplete = ()=>resolve();
      tx.onerror = ()=>resolve();
    } catch(e){ resolve(); }
  });
}
function loadMediaBlob(id){
  if(nativeCache && nativeCache.enabled) return nativeCache.load(id);
  if(!_idb) return Promise.resolve(null);
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("media","readonly");
      const req = tx.objectStore("media").get(id);
      req.onsuccess = ()=>resolve(req.result||null);
      req.onerror = ()=>resolve(null);
    } catch(e){ resolve(null); }
  });
}
function deleteMediaBlob(id){
  if(nativeCache && nativeCache.enabled) return nativeCache.remove(id);
  if(!_idb) return Promise.resolve();
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("media","readwrite");
      tx.objectStore("media").delete(id);
      tx.oncomplete = ()=>resolve();
      tx.onerror = ()=>resolve();
    } catch(e){ resolve(); }
  });
}
function listMediaIds(){
  if(nativeCache && nativeCache.enabled) return nativeCache.listIds();
  if(!_idb) return Promise.resolve([]);
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("media","readonly");
      const req = tx.objectStore("media").getAllKeys();
      req.onsuccess = ()=>resolve(req.result||[]);
      req.onerror = ()=>resolve([]);
    } catch(e){ resolve([]); }
  });
}
/* 清空全部原媒体（保留转写文本与关键帧），用于回收手机/浏览器磁盘 */
function purgeAllMedia(){
  if(nativeCache && nativeCache.enabled) return nativeCache.clear();
  if(!_idb) return Promise.resolve(0);
  return new Promise((resolve)=>{
    try {
      const tx = _idb.transaction("media","readwrite");
      tx.objectStore("media").clear();
      tx.oncomplete = ()=>resolve(1);
      tx.onerror = ()=>resolve(0);
    } catch(e){ resolve(0); }
  });
}
async function mediaUsageText(){
  try {
    if(nativeCache && nativeCache.enabled){
      const bytes = await nativeCache.usage();
      return bytes >= 1073741824 ? (bytes/1073741824).toFixed(2)+" GB" : Math.round(bytes/1048576)+" MB";
    }
    if(navigator.storage && navigator.storage.estimate){
      const est = await navigator.storage.estimate();
      if(est && est.usage){
        return (est.usage >= 1073741824) ? (est.usage/1073741824).toFixed(2)+" GB" : Math.round(est.usage/1048576)+" MB";
      }
    }
  } catch(e){}
  return "未知";
}

/* ============ 工具 ============ */
const $ = id => document.getElementById(id);
function fmt(s){ s=Math.floor(s); const h=String(Math.floor(s/3600)).padStart(2,"0"), m=String(Math.floor(s%3600/60)).padStart(2,"0"), sec=String(s%60).padStart(2,"0"); return h+":"+m+":"+sec; }
function fmtShort(s){ s=Math.floor(s); return String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0"); }
function nowStr(ts){ const d = ts ? new Date(ts) : new Date(), p=n=>String(n).padStart(2,"0"); return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+" "+p(d.getHours())+":"+p(d.getMinutes()); }
let toastTimer;
function toast(msg, ms){ const t=$("toastEl"); t.textContent=msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove("show"), ms||2200); }

/* ============ 列表 + 文件夹 ============ */
let curFilter="all";
let sortBy = "name";       /* 排序方式：name=名称（默认）/ time=创建时间 */
let folders = [];          /* 文件夹：[{id, name, createTime}] */
let curFolderId = null;    /* null=根视图，否则为当前打开的文件夹 id */
let moveDocId = null;

function toggleSortMenu(){ $("sortMenu").classList.toggle("hidden"); }
function setSort(key, label){
  sortBy = key;
  $("sortLabel").textContent = label;
  $("sortMenu").classList.add("hidden");
  renderList();
}
/* 点击页面其它区域关闭排序菜单 */
document.addEventListener("click", (e)=>{
  const menu = $("sortMenu");
  if(menu && !menu.classList.contains("hidden") && !(e.target && e.target.closest && e.target.closest(".sort-wrap"))) menu.classList.add("hidden");
});

function esc(s){ return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }

function switchTab(el){ document.querySelectorAll(".tab").forEach(t=>t.classList.remove("active")); el.classList.add("active"); curFilter=el.dataset.f; renderList(); }

function renderFoldersArea(){
  const grid = $("folderGrid"), crumbs = $("folderCrumbs"), tabs = $("listTabs");
  const btnImport = $("btnImport"), listTable = $("listTable"), btnNewFolder = $("btnNewFolder");
  if(curFolderId === null){
    /* 根视图：只显示文件夹卡片，不显示导入/表格/tabs */
    crumbs.classList.add("hidden");
    tabs.classList.add("hidden");
    btnImport.style.display = "none";
    listTable.style.display = "none";
    btnNewFolder.style.display = "";   /* 根视图显示「新建文件夹」 */
    grid.innerHTML = folders.map(f=>{
      const n = docs.filter(d=>d.folderId===f.id).length;
      return `<div class="folder-card" onclick="enterFolder(${f.id})" title="打开文件夹">
        <div class="folder-ico">📁</div>
        <div class="folder-name">${esc(f.name)}</div>
        <div class="folder-count">${n} 条记录</div>
        <div class="folder-del" onclick="event.stopPropagation();deleteFolder(${f.id})" title="删除文件夹及其中记录">✕</div>
      </div>`;
    }).join("");
    grid.classList.remove("hidden");
  } else {
    /* 文件夹视图：显示导入按钮 + 表格 + 面包屑 */
    grid.classList.add("hidden");
    tabs.classList.remove("hidden");
    crumbs.classList.remove("hidden");
    btnImport.style.display = "";
    listTable.style.display = "";
    btnNewFolder.style.display = "none";   /* 文件夹内不显示「新建文件夹」 */
    const f = folders.find(x=>x.id===curFolderId);
    crumbs.innerHTML = `
      <div class="crumb-back" onclick="exitFolder()">← 返回全部</div>
      <div class="crumb-name">📁 ${f ? esc(f.name) : ""}</div>
      <div class="crumb-del" onclick="deleteFolder(${curFolderId})">删除文件夹</div>`;
  }
}

async function createFolder(){
  const name = prompt("请输入文件夹名称（如：Python 教程系列）：");
  if(!name || !name.trim()) return;
  const f = { id: Date.now(), name: name.trim().slice(0,40), createTime: Date.now() };
  folders.push(f);
  await saveFolderDB(f);
  renderList();
  toast("已创建文件夹「"+f.name+"」");
}

/* 保证至少有一个默认文件夹 */
async function ensureDefaultFolder(){
  if(folders.length === 0){
    const def = { id: Date.now(), name: "默认文件夹", createTime: Date.now() };
    folders.push(def);
    await saveFolderDB(def);
  }
}

async function deleteFolder(id){
  const f = folders.find(x=>x.id===id);
  if(!f) return;
  const n = docs.filter(d=>d.folderId===id).length;
  const msg = n
    ? `确定删除文件夹「${f.name}」？\n\n其中 ${n} 条转写记录（含视频）将一并删除，不可恢复！`
    : `删除空文件夹「${f.name}」？`;
  if(!confirm(msg)) return;
  const toDel = docs.filter(d=>d.folderId===id);
  for(const d of toDel){ await deleteDoc(d.id); }
  for(let i=docs.length-1;i>=0;i--){ if(docs[i].folderId===id) docs.splice(i,1); }
  folders = folders.filter(x=>x.id!==id);
  await deleteFolderDB(id);
  if(curFolderId===id) curFolderId = null;
  await ensureDefaultFolder();   /* 删空后补一个默认文件夹 */
  renderList();
  toast("已删除");
}

function enterFolder(id){ curFolderId = id; renderList(); }
function exitFolder(){ curFolderId = null; renderList(); }

function openMoveMenu(docId){
  moveDocId = docId;
  const d = docs.find(x=>x.id===docId);
  if(!d) return;
  $("moveFolderList").innerHTML =
    folders.map(f=>`<div class="move-opt ${d.folderId===f.id?"cur":""}" onclick="moveDocTo(${f.id})">📁 ${esc(f.name)}</div>`).join("") +
    (folders.length===0 ? `<div style="color:#9aa0a8;font-size:12.5px;padding:10px 14px 4px">还没有文件夹，先在左侧「新建文件夹」</div>` : "");
  $("maskMove").classList.remove("hidden");
}
function closeMoveMenu(){ $("maskMove").classList.add("hidden"); moveDocId=null; }
async function moveDocTo(folderId){
  const d = docs.find(x=>x.id===moveDocId);
  if(d){
    d.folderId = folderId;
    await saveDoc(d);
  }
  closeMoveMenu();
  renderList();
  toast("已移入文件夹");
}

async function deleteRecord(id){
  const d = docs.find(x=>x.id===id);
  if(!d) return;
  if(!confirm(`确定删除「${d.name}」？\n\n该转写记录（含视频）将永久删除，不可恢复！`)) return;
  if(d.mediaUrl){ try { URL.revokeObjectURL(d.mediaUrl); } catch(e){} }
  await deleteDoc(d.id);
  await deleteMediaBlob(d.id);   /* 同时回收原媒体，否则磁盘只增不减 */
  if(d.mediaUrl){ try { URL.revokeObjectURL(d.mediaUrl); } catch(e){} }
  const idx = docs.findIndex(x=>x.id===id);
  if(idx >= 0) docs.splice(idx, 1);
  renderList();
  toast("已删除记录");
}

function renderList(){
  renderFoldersArea();
  const kw = $("globalSearch").value.trim();
  const rows = docs.filter(d=>{
    /* 文件夹过滤：根视图只显示未分组；文件夹视图只显示该文件夹的 */
    if(curFolderId === null){ if(d.folderId) return false; }
    else { if(d.folderId !== curFolderId) return false; }
    if(curFilter==="mine" && !d.me) return false;
    if(curFilter==="shared" && !d.shared) return false;
    if(kw && !(d.name+d.desc).includes(kw)) return false;
    return true;
  }).sort((a,b)=>{
    /* 排序：名称按拼音升序；创建时间按时间戳降序（最新在前） */
    if(sortBy === "name") return (a.name||"").localeCompare(b.name||"", "zh");
    return (b.id||0) - (a.id||0);
  });
  $("listBody").innerHTML = rows.length ? rows.map(d=>{
    return `<tr onclick="openDetail(${d.id})">
      <td><div class="doc-name">${hl(kw,d.name)}</div><div class="doc-desc">${hl(kw,d.desc)}</div></td>
      <td style="color:#8a9099;white-space:nowrap">${d.time}</td>
      <td class="duration">${fmt(d.dur)}</td>
      <td style="color:#8a9099">${d.size}</td>
      <td><span class="row-act" onclick="event.stopPropagation();openMoveMenu(${d.id})">📁 移入</span><span class="row-act row-del" onclick="event.stopPropagation();deleteRecord(${d.id})">🗑 删除</span></td></tr>`;
  }).join("") : `<tr><td colspan="5" style="text-align:center;color:#9aa0a8;padding:60px 0;font-size:14px">${curFolderId!==null ? "此文件夹还没有记录<br><br><span style=\"font-size:13px\">点击左侧「导入文件」，视频将保存到此文件夹</span>" : "暂无听记记录<br><br><span style=\"font-size:13px\">点击左侧「导入文件」，上传音视频开始 AI 转写</span>"}</td></tr>`;
}
/* 高亮：先转义再插入 <mark>，避免 yt-dlp 标题 / 模型输出里带 HTML 时被执行 */
function hl(kw,text){
  const t = esc(text);
  if(!kw) return t;
  const k = esc(kw);
  return t.split(k).join("<mark>"+k+"</mark>");
}
$("globalSearch").addEventListener("input", renderList);

/* ============ 详情 ============ */
let curDoc=null, playing=false, curSec=0, playTimer=null, curPane="transcript";
async function openDetail(id, processing){
  curDoc = docs.find(d=>d.id===id);
  if(!curDoc) return;
  /* 原媒体按需懒加载：只有真正打开这条记录时才读出来，列表加载零媒体开销 */
  if(curDoc.hasMedia && !curDoc.mediaUrl && !curDoc.mediaBlob){
    const blob = await loadMediaBlob(id);
    if(blob){
      curDoc.mediaBlob = blob;
      curDoc.__mediaSaved = true;
      curDoc.mediaUrl = URL.createObjectURL(blob);
    } else {
      curDoc.hasMedia = false;   /* 标记有但实际已被清理 */
    }
  }
  document.body.classList.add("body-detail");   /* 进入详情：隐藏全局顶部栏 */
  $("dTitle").textContent = curDoc.name;        /* 视频标题显示在左栏顶部 */
  curTotal = curDoc.mediaUrl ? curDoc.dur : 0;
  curTranscript = curDoc.realResult ? transcriptFromAPI(curDoc.realResult, curDoc.dur) : [];
  $("pTotal").textContent = fmtShort(curTotal);
  curSec=0; stopPlay(); setupMedia();
  renderWave(); renderSpeakerTrack();
  $("page-list").classList.add("hidden");
  $("page-detail").classList.remove("hidden");
  switchPane(document.querySelector('.d-tab[data-pane="transcript"]'));
  if(processing && curDoc.mediaUrl){
    showProcessingUI("准备处理…", curDoc.realResult ? "" : "");
    if(curDoc.realResult){ renderTranscript(""); renderMinutes(); }
    return;
  }
  renderTranscript(""); renderMinutes();
  $("qaThreads").innerHTML = "";
  addQA("ai","我是本篇听记的 AI 助手，可以帮您总结要点、追溯原文。试试下方的快捷提问～");
}
function backToList(){ stopPlay(); document.body.classList.remove("body-detail"); $("page-detail").classList.add("hidden"); $("page-list").classList.remove("hidden"); }

function renderWave(){
  const w=$("wavebars"); w.innerHTML="";
  for(let i=0;i<90;i++){
    const b=document.createElement("div"); b.className="wavebar";
    b.style.height=(6+Math.abs(Math.sin(i*0.7))*30+Math.random()*6)+"px";
    w.appendChild(b);
  }
}
function renderSpeakerTrack(){
  $("speakerTrack").innerHTML = curTranscript.map(seg=>{
    const sp = spkInfo(seg.sp);
    return `<div class="sp-seg" title="${sp.name}" style="background:${sp.color};flex:1" onclick="seekTo(${seg.t})"></div>`;
  }).join("");
}
function renderTranscript(kw){
  /* 转写文字块与视频关键帧按时间轴融合渲染 */
  const items = [];
  curTranscript.forEach(seg=>items.push({ type:"text", t:seg.t, seg }));
  const frames = (curDoc && curDoc.frames) || [];
  frames.forEach(f=>items.push({ type:"frame", t:f.t, f }));
  if(frames.length && !curTranscript.length) items.push({ type:"text", t:0, seg:{ t:0, sp:"spk", text:"（转写尚未完成，先看关键帧）" } });
  items.sort((a,b)=>a.t-b.t);
  $("pane-transcript").innerHTML = items.map(it=>{
    if(it.type==="frame"){
      return `<div class="frame-card" onclick="seekTo(${it.f.t})" title="点击跳转到此处">
        <img src="${it.f.src}" alt="关键帧">
        <span class="frame-tag">▶ ${fmtShort(it.f.t)}</span>
      </div>`;
    }
    const seg = it.seg, i = curTranscript.indexOf(seg);
    return `<div class="tx-block" id="tx-${i}" onclick="seekTo(${seg.t})">
      <span class="tx-time">${fmtShort(seg.t)}</span>
      <span class="tx-text">${hl(kw,seg.text)}</span>
    </div>`;
  }).join("");
}
function doHighlight(v){ renderTranscript(v.trim()); }

function buildGalleryHTML(){
  const frames = (curDoc && curDoc.frames) || [];
  if(!frames.length) return "";
  const rows = frames.map((f,i)=>{
    const nextT = (i+1 < frames.length) ? frames[i+1].t : curTotal;
    const sents = curTranscript.filter(s=>s.t>=f.t && s.t<nextT).map(s=>s.text);
    const brief = sents.slice(0,3).join(" ");
    return `<div class="gf-row">
      <div class="gf-img" onclick="seekTo(${f.t})" title="点击跳转"><img src="${f.src}"><span>${fmtShort(f.t)}</span></div>
      <div class="gf-text"><b>${fmtShort(f.t)}</b>${esc(brief) || "（该时段无语音内容）"}</div>
    </div>`;
  }).join("");
  return `<div class="minutes-card">
    <h3>🖼️ 图文纪要 <span style="font-size:10px;color:#ff6b35;background:#fff0ea;padding:1px 6px;border-radius:6px">NEW</span> <span style="font-size:11px;color:#28a745;background:#eef7ee;padding:2px 8px;border-radius:6px">真实关键帧</span></h3>
    ${rows}
    <p style="font-size:12px;color:#9aa0a8;margin-top:10px">💡 共 ${frames.length} 个关键帧 · 点击画面可跳转视频对应位置</p>
  </div>`;
}
function renderMinutes(){
  if(curDoc && curDoc.realResult){
    const text = curDoc.realResult.text || "";
    const sents = splitSents(text);
    const kws = extractKeywords(text, 10);
    const summary = sents.slice(0,4).join("。");
    $("pane-minutes").innerHTML = `
    <div class="minutes-card">
      <h3>📋 智能纪要 <span style="font-size:11px;color:#28a745;background:#eef7ee;padding:2px 8px;border-radius:6px">真实转写 · 本地生成</span></h3>
      <div class="m-meta">
        <span>主题<b>${esc(curDoc.name)}</b></span>
        <span>时长<b>${fmtShort(curTotal)}</b></span>
        <span>来源<b>导入${curDoc.isVideo?"视频":"音频"}</b></span>
      </div>
      <div class="m-sec"><h4>💬 摘要</h4><p>${summary ? esc(summary)+"。" : "（内容过短，无摘要）"}</p></div>
      <div class="m-sec"><h4>🗂️ 全文概览</h4><p>共 <b>${sents.length}</b> 个句子 · <b>${text.length}</b> 字 · <b>${curTranscript.length}</b> 段转写</p></div>
      <div class="m-sec"><h4>🔑 关键词</h4><p style="line-height:2">${kws.length ? kws.map(k=>'<span style="display:inline-block;background:#e6f2ff;color:#0089ff;border-radius:6px;padding:2px 10px;margin:2px 4px 2px 0"># '+esc(k)+'</span>').join("") : "—"}</p></div>
      <div class="m-sec"><p style="font-size:12px;color:#9aa0a8">💡 纪要由本地算法基于真实转写文本生成；接入 LLM 后可获得结构化纪要与更精准摘要</p></div>
    </div>
    ${buildGalleryHTML() || `<div class="minutes-card" style="background:linear-gradient(135deg,#f5f0ff,#eef5ff)">
      <h3>📊 图文纪要 <span style="font-size:10px;color:#ff6b35;background:#fff0ea;padding:1px 6px;border-radius:6px">NEW</span></h3>
      <p style="font-size:13px;color:#5b6169;line-height:1.8">导入视频后自动抓取关键帧生成图文纪要。<button style="color:#0089ff;font-size:13px" onclick="toast('正在生成图文纪要（原型演示）…')">立即生成 ›</button></p>
    </div>`}`;
    return;
  }
  $("pane-minutes").innerHTML = `<div style="text-align:center;color:#9aa0a8;padding:60px 0;font-size:13px">暂无纪要<br><br>导入音视频并完成转写后，此处将基于真实转写内容生成智能纪要</div>`;
}

function switchPane(el){
  document.querySelectorAll(".d-tab").forEach(t=>t.classList.remove("active"));
  el.classList.add("active"); curPane=el.dataset.pane;
  ["transcript","minutes","qa"].forEach(p=>$("pane-"+p).classList.toggle("hidden",p!==curPane));
  $("dToolbar").style.display = (curPane==="transcript") ? "flex" : "none";
}

/* ============ 播放器（真实媒体 / 模拟） ============ */
function setupMedia(){
  if(curMedia){ curMedia.pause(); curMedia=null; }
  $("mediaBox").innerHTML=""; $("mediaBox").classList.add("hidden");
  if(!curDoc || !curDoc.mediaUrl) return;
  const m = document.createElement(curDoc.isVideo?"video":"audio");
  m.src = curDoc.mediaUrl; m.preload = "metadata";
  m.onplay = ()=>{ playing=true; $("playIcon").innerHTML='<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>'; };
  m.onpause = ()=>{ playing=false; $("playIcon").innerHTML='<polygon points="9,6 20,12 9,18"/>'; };
  m.ontimeupdate = ()=>{ curSec=m.currentTime; highlightAt(curSec); };
  if(curDoc.isVideo){
    m.controls = true; m.style.width="100%";
    $("mediaBox").classList.remove("hidden"); $("mediaBox").appendChild(m);
    $("playerCard").classList.add("hidden");   /* 视频：隐藏声波播放卡，左边纯显示视频 */
  } else {
    m.style.display="none"; $("playerCard").classList.remove("hidden"); $("playerCard").appendChild(m);
  }
  curMedia = m;
}
let lastAutoIdx = -1, autoFollow = true, isProgramScroll = false;
function highlightAt(sec){
  $("pTime").childNodes[0].nodeValue = fmtShort(sec)+" / ";
  const litCount = Math.floor(sec/curTotal*90);
  document.querySelectorAll(".wavebar").forEach((b,i)=>b.classList.toggle("lit", i<litCount));
  let idx=-1;
  curTranscript.forEach((seg,i)=>{ if(sec>=seg.t) idx=i; });
  document.querySelectorAll(".tx-block").forEach((b,i)=>{
    b.classList.toggle("playing", i===idx && curPane==="transcript");
  });
  /* 只在「播放块切换」且「用户未手动滚动」时自动定位一次，避免持续强制拉回滚动条 */
  if(idx !== lastAutoIdx && autoFollow){
    lastAutoIdx = idx;
    const el = document.getElementById("tx-"+idx);
    if(el){
      isProgramScroll = true;
      el.scrollIntoView({block:"nearest",behavior:"smooth"});
      setTimeout(()=>{ isProgramScroll = false; }, 500);
    }
  }
}
/* 用户手动滚动（滚轮/触摸滑动/拖滚动条）转写区时，暂停自动跟随，直到再次点击转写块跳转 */
function pauseFollow(e){
  if(isProgramScroll) return;
  if(e.target && e.target.closest && e.target.closest(".pane")) autoFollow = false;
}
document.addEventListener("wheel", pauseFollow, {passive:true});
document.addEventListener("touchmove", pauseFollow, {passive:true});
document.addEventListener("scroll", pauseFollow, {passive:true, capture:true});
function togglePlay(){
  if(curMedia){ curMedia.paused ? curMedia.play() : curMedia.pause(); return; }
  playing ? stopPlay() : startPlay();
}
function startPlay(){
  playing=true;
  $("playIcon").innerHTML='<rect x="6" y="5" width="4" height="14"/><rect x="14" y="5" width="4" height="14"/>';
  playTimer=setInterval(()=>{
    curSec+=1; if(curSec>=curTotal){ stopPlay(); curSec=curTotal; }
    highlightAt(curSec);
  },1000);
}
function stopPlay(){
  if(curMedia){ curMedia.pause(); return; }
  playing=false; clearInterval(playTimer);
  $("playIcon").innerHTML='<polygon points="9,6 20,12 9,18"/>';
}
function seekTo(t){
  autoFollow = true;   /* 用户主动点击跳转，恢复自动跟随 */
  if(curMedia){ curMedia.currentTime=t; curMedia.play(); toast("已定位至 "+fmtShort(t)); return; }
  curSec=t; highlightAt(curSec);
  if(!playing) startPlay();
  toast("已定位至 "+fmtShort(t));
}

/* ============ AI问答 ============ */
function addQA(role,text){
  const d=document.createElement("div"); d.className="qa-msg "+role; d.innerHTML="<span></span>";
  d.firstChild.textContent=text; $("qaThreads").appendChild(d); $("qaThreads").scrollTop=99999;
}
function askAI(preset){
  const q = preset || $("qaInput").value.trim(); if(!q) return;
  if(!preset) $("qaInput").value="";
  addQA("user",q);
  setTimeout(()=>addQA("ai", aiAnswer(q)), 600);
}
function aiAnswer(q){
  if(curDoc && curDoc.realResult){
    const sents = splitSents(curDoc.realResult.text);
    if(q.includes("总结")||q.includes("要点")||q.includes("摘要")){
      return "本篇要点（前文核心句）：\n"+sents.slice(0,5).map(s=>"· "+s).join("\n");
    }
    const keys = (q.match(/[\u4e00-\u9fa5]{2,3}/g)||[]).slice(0,5);
    const hits = sents.filter(s=>keys.some(k=>s.includes(k))).slice(0,3);
    if(hits.length) return "根据转写原文找到相关内容：\n"+hits.map(s=>"· "+s).join("\n");
    return "未在转写原文中找到直接相关内容。当前问答为本地关键词检索，接入 LLM 后可支持开放问答。";
  }
  return "暂无转写内容。请先导入音视频并完成真实转写后再提问。";
}

/* ============ 模板弹窗 ============ */
const tplData = {
  "推荐":[
    ["📊","图文纪要","图文融合，一图掌握会议全貌与关键要点","NEW",1],
    ["📝","会议纪要","帮我智能总结会议内容并生成待办","FREE",1],
    ["🗒️","日常记录","帮我分段总结摘要","FREE",1],
    ["🤝","客户拜访","拜访要点总结，沉淀客户跟进线索","FREE",1],
    ["💼","面试报告","适用于企业招聘的结构化面试评估","FREE",1],
    ["📚","学习笔记","帮我精准捕捉课堂精华","FREE",1],
  ],
  "会议":[["📝","会议纪要","智能总结会议内容生成待办","FREE",1],["📊","图文纪要","图文融合的会议全貌","NEW",1],["🎥","直播回放导入","导入直播回放自动生成纪要","FREE",1]],
  "面试":[["💼","面试报告","结构化面试评估表","FREE",1],["🎤","采访速记","采访问答式整理","FREE",1]],
  "销售":[["📞","电话记录","通话要点与跟进提醒","FREE",1],["🤝","客户拜访","拜访要点总结","FREE",1]],
  "医疗":[["🏥","病例讨论","病例讨论会结构化记录","",1],["💊","用药指导","医嘱与用药说明记录","",1]],
  "法律":[["⚖️","庭审记录","庭审要点与时间线","",1],["📑","合同谈判","条款分歧与让步记录","",1]],
  "金融":[["📈","路演记录","路演问答与投资亮点","",1]],
  "教育":[["🏫","教研活动","教研讨论与课程设计","",1],["🎓","参观游览","参观讲解与学习记录","NEW",1]],
  "自定义":[["➕","新建模板","自由编辑模板字段，适配企业流程","",0]],
};
let curCat="推荐";
function openTemplate(){
  $("maskTpl").classList.remove("hidden");
  $("tplCats").innerHTML=Object.keys(tplData).map(c=>`<span class="cat-chip ${c===curCat?"active":""}" onclick="pickCat('${c}')">${c}</span>`).join("");
  renderTplCards();
}
function pickCat(c){ curCat=c; openTemplate(); }
function renderTplCards(){
  $("tplCards").innerHTML=tplData[curCat].map(t=>`
    <div class="tpl-card" onclick="useTpl('${t[1]}')">
      <div class="ic">${t[0]}</div>
      <div class="nm">${t[1]} ${t[3]?`<span class="${t[3]==="NEW"?"nw":"free"}">${t[3]}</span>`:""}</div>
      <div class="ds">${t[2]}</div>
    </div>`).join("");
}
function useTpl(name){ closeAll(); toast(`已使用「${name}」模板`); openRecord(); }

/* ============ 录音 ============ */
let recTimer=null, recSec=0;
function openRecord(){
  $("maskRec").classList.remove("hidden");
  const wave=$("recWave"); wave.innerHTML="";
  for(let i=0;i<28;i++){ const b=document.createElement("div"); b.className="rec-bar";
    b.style.animationDelay=(i*0.07)+"s"; wave.appendChild(b); }
  recSec=0; $("recTime").textContent="00:00"; $("recFallback").innerHTML="";
  recTimer=setInterval(()=>{ recSec++; $("recTime").textContent=fmtShort(recSec); },1000);
}
function stopRec(save){
  clearInterval(recTimer);
  $("maskRec").classList.add("hidden");
  if(save){
    toast("实时录音转写需接入麦克风采集，当前版本请使用「导入文件」进行真实转写");
  }
}
function closeAll(){ $("maskTpl").classList.add("hidden"); }

/* ============ 导入真实音视频（支持真实转写） ============ */
function importFile(){ $("fileInput").value=""; $("fileInput").click(); }
function handleFile(input){
  const file = input.files[0]; if(!file) return;
  addDocFromMedia(file, { name: file.name });
}

/* ---------- 本地选文件 与 链接下载 共用的入口 ---------- */
function addDocFromMedia(file, opts){
  opts = opts || {};
  const rawName = opts.name || file.name || "媒体文件";
  const url = URL.createObjectURL(file);
  const isVideo = (opts.isVideo != null)
    ? opts.isVideo
    : (/\.(mp4|webm|mov|mkv|avi|flv|m4v|wmv)$/i.test(rawName) || /^video\//.test(file.type||""));
  const probe = document.createElement(isVideo?"video":"audio");
  probe.preload = "metadata"; probe.src = url;
  probe.onloadedmetadata = ()=>{
    const dur = Math.max(1, Math.floor(probe.duration)||60);
    const doc = {
      id:Date.now(), name:rawName.replace(/\.[^.]+$/,""),
      desc: opts.desc || ("已导入本地"+(isVideo?"视频":"音频")+" · AI 转写中…"),
      time:nowStr(), dur, size:(file.size/1048576).toFixed(1)+" MB",
      src:"upload", by:"我", me:true, shared:false,
      mediaUrl:url, mediaBlob:file, hasMedia:true, isVideo, realResult:null, frames:null, folderId:curFolderId,
    };
    docs.unshift(doc); renderList();
    saveDoc(doc);   /* 立即持久化（含原始媒体文件，刷新后可恢复） */
    openDetail(doc.id, true);
    processImported(file, doc);
  };
  probe.onerror = ()=>toast("无法读取该媒体，可能格式不支持");
}

/* ---------- 从链接导入（yt-dlp 后端下载） ---------- */
const IS_ELECTRON = !!(window.api && window.api.openBrowser);
/* 从任意分享文案里抠出第一个 http(s) 链接（不受周围文字影响） */
function extractUrl(t){
  const m = (t || "").match(/https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/);
  return m ? m[0] : "";
}
function openUrlImport(){ $("urlInput").value=""; try { const s = localStorage.getItem("dlCookieSource")||""; if($("urlCookie")) $("urlCookie").value = s; } catch(e){} const bb=$("btnOpenBrowser"); if(bb) bb.style.display = IS_ELECTRON ? "inline-block" : "none"; $("maskUrl").classList.remove("hidden"); setTimeout(()=>$("urlInput").focus(),50); }
function closeUrlImport(){ $("maskUrl").classList.add("hidden"); }
function confirmUrlImport(){
  const raw = $("urlInput").value.trim();
  const url = extractUrl(raw) || raw;
  if(!url || !/^https?:\/\//i.test(url)){ toast("请输入视频链接（可直接粘贴整段分享文案）"); return; }
  const browser = ($("urlCookie") && $("urlCookie").value) || "";
  try { localStorage.setItem("dlCookieSource", browser); } catch(e) {}
  closeUrlImport();
  importFromUrl(url, browser);
}
function openBuiltInBrowser(){
  if(!IS_ELECTRON){
    toast("这里是浏览器/网页模式，没有内置浏览器。请在项目目录运行 npm start（或打开打包的桌面版）后用桌面应用使用。", 6000);
    return;
  }
  const u = extractUrl(($("urlInput") && $("urlInput").value) || "") || (($("urlInput") && $("urlInput").value.trim()) || "");
  window.api.openBrowser(u && /^https?:\/\//i.test(u) ? u : "https://www.douyin.com/");
}
function handleImportUrl(url){
  if(!url) return;
  try { $("urlInput").value = url; } catch(e){}
  let cookie = ""; try { cookie = localStorage.getItem("dlCookieSource") || ""; } catch(e){}
  importFromUrl(url, cookie);
}
if (window.api && window.api.onImportUrl) { try { window.api.onImportUrl(handleImportUrl); } catch(e){} }
if (window.api && window.api.onImportMedia) {
  try { window.api.onImportMedia((d) => {
    if (d && d.url) { toast("已截获视频，开始导入转写…"); ingestFromServerUrl(d.name || "在线视频", d.url); }
  }); } catch(e){}
}
if (window.api && window.api.onCaptureStatus) {
  try { window.api.onCaptureStatus((d) => {
    if (!d) return;
    if (d.pct >= 100) { setDlProg(d.text || "截获完成", 100); setTimeout(hideDlProg, 1500); }
    else if (d.pct <= 0 && d.text) { showDlProg(d.text); }
    else { showDlProg(d.text || "截获中…"); setDlProg(d.text, d.pct); }
  }); } catch(e){}
}
let pendingCapture = null;
function confirmCapture(ok){
  $("maskCapture").classList.add("hidden");
  if (ok && pendingCapture) { toast("开始导入转写…"); ingestFromServerUrl(pendingCapture.name || "在线视频", pendingCapture.url); }
  pendingCapture = null;
}
if (window.api && window.api.onCaptureReady) {
  try { window.api.onCaptureReady((d) => {
    if (!d || !d.url) return;
    pendingCapture = d;
    const partial = (d.complete === false);
    $("capTitle").textContent = partial
      ? ("《" + (d.name || "在线视频") + "》只截获到部分内容（约 " + Math.round((d.gotBytes||0)/1048576) + " MB" +
         (d.expectedBytes ? " / 完整约 " + Math.round(d.expectedBytes/1048576) + " MB" : "") + "），仍要开始转写吗？")
      : ("《" + (d.name || "在线视频") + "》已截获完成，是否开始转写？");
    $("maskCapture").classList.remove("hidden");
  }); } catch(e){}
}
function showDlProg(txt){ const e=$("dlProg"); if(e) e.style.display="block"; setDlProg(txt, 0); }
function setDlProg(txt, pct){
  const t=$("dlProgText"); if(t && txt!=null) t.textContent=txt;
  const b=$("dlProgBar"); if(b && pct!=null) b.style.width=Math.max(0,Math.min(100,pct))+"%";
}
function hideDlProg(){ const e=$("dlProg"); if(e) e.style.display="none"; }

let urlPollTimer = null;
function pollDownload(jobId){
  return new Promise(resolve=>{
    clearInterval(urlPollTimer);
    urlPollTimer = setInterval(async ()=>{
      try{
        const r = await fetch(withToken("/api/download/status?job="+encodeURIComponent(jobId)));
        const s = await r.json();
        if(s.status==="probing"){ setDlProg("正在解析链接…", 3); }
        else if(s.status==="downloading"){
          const pct = Math.round(s.percent||0);
          const label = s.stage ? s.stage : (s.title?("下载中："+s.title):"下载中视频…");
          setDlProg(label+"  "+pct+"%", pct);
        }
        if(s.status==="done" || s.status==="error"){ clearInterval(urlPollTimer); resolve(s); }
      }catch(e){ /* 轮询瞬时失败忽略，下次再试 */ }
    }, 700);
  });
}

async function importFromUrl(url, browser){
  showDlProg("正在解析链接…");
  let jobId;
  try{
    const r = await fetch(apiUrl("/api/download"), { method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }), body: JSON.stringify({ url, browser: browser || "" }) });
    const j = await r.json();
    if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
    jobId = j.job;
  }catch(e){ hideDlProg(); toast("解析失败："+e.message); return; }

  const s = await pollDownload(jobId);
  if(s.status==="error"){ hideDlProg(); toast("下载失败："+(s.error||"未知错误")); return; }

  setDlProg("下载完成，正在读取…", 100);
  let blob;
  try{
    const fr = await fetch(withToken(s.file));
    if(!fr.ok) throw new Error("HTTP "+fr.status);
    blob = await fr.blob();
  }catch(e){ hideDlProg(); toast("读取视频失败："+e.message); return; }
  hideDlProg();

  const filename = (s.title || "在线视频") + ".mp4";
  const file = new File([blob], filename, { type:"video/mp4" });
  toast("下载完成，开始转写…");
  addDocFromMedia(file, { name: filename, isVideo:true, desc:"来自在线链接 · AI 转写中…" });
}

/* ---------- 图文转写：抓取视频关键帧 ---------- */
/* 截图规律：每 10 秒采样一帧；若与上一张保留帧画面相差不大（灰度差小于阈值）则跳过 */
const CAPTURE_INTERVAL = 10;      /* 采样间隔：秒 */
const SIMILAR_THRESHOLD = 10;     /* 平均灰度差阈值（0-255）：小于此值判定"画面相似"，跳过 */
const MAX_FRAMES = 60;            /* 截图上限，防止画面剧烈变化时帧数过多 */

function grayscaleSignature(ctx){
  const d = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
  const g = [];
  for(let i=0;i<d.length;i+=4){
    g.push(0.299*d[i] + 0.587*d[i+1] + 0.114*d[i+2]);
  }
  return g;
}
function avgDiff(a, b){
  let s = 0;
  for(let i=0;i<a.length;i++) s += Math.abs(a[i]-b[i]);
  return s / a.length;
}

async function captureFrames(url, duration, onProgress){
  const video = document.createElement("video");
  video.src = url; video.muted = true; video.preload = "auto"; video.playsInline = true;
  try {
    await new Promise((res,rej)=>{
      video.onloadeddata = res;
      video.onerror = ()=>rej(new Error("视频解码失败"));
      setTimeout(()=>rej(new Error("视频加载超时")), 30000);
    });
    const W = 320;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = Math.max(2, Math.round(W * (video.videoHeight||9) / (video.videoWidth||16)));
    const ctx = canvas.getContext("2d");
    /* 小图用于相似度比对 */
    const tiny = document.createElement("canvas");
    tiny.width = 32; tiny.height = 18;
    const tinyCtx = tiny.getContext("2d");

    const total = Math.max(1, Math.floor(duration / CAPTURE_INTERVAL));
    const frames = [];
    let prevSig = null;

    for(let i=0;i<total;i++){
      const t = Math.min(duration - 0.2, CAPTURE_INTERVAL*(i+0.5));   /* 每个 10 秒区间的中点 */
      await new Promise(res=>{ video.onseeked = res; video.currentTime = t; });
      try {
        /* 先算当前帧灰度签名，与上一张保留帧比较 */
        tinyCtx.drawImage(video, 0, 0, tiny.width, tiny.height);
        const sig = grayscaleSignature(tinyCtx);
        if(prevSig && avgDiff(prevSig, sig) < SIMILAR_THRESHOLD){
          if(onProgress) onProgress(i+1, total);   /* 画面相似，跳过本帧 */
          continue;
        }
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        frames.push({ t:Math.floor(t), src: canvas.toDataURL("image/jpeg", 0.72) });
        prevSig = sig;
        if(frames.length >= MAX_FRAMES) break;
      } catch(e){ /* 个别帧绘制失败则跳过 */ }
      if(onProgress) onProgress(i+1, total);
    }
    return frames;
  } finally {
    /* 关键：释放临时 video，避免与播放器的 video 争抢同一个 blob 解码器导致画面卡顿 */
    try {
      video.pause();
      video.removeAttribute("src");
      video.load();
    } catch(e){}
  }
}
async function processImported(file, doc){
  if(doc.isVideo){
    try {
      setProcStep("正在抓取视频关键帧…", "在浏览器本地完成，不消耗流量<br>抓帧后开始转写");
      doc.frames = await captureFrames(doc.mediaUrl, doc.dur, (i,n)=>setProcStep(`正在抓取视频关键帧 ${i}/${n}…`));
      saveDoc(doc);   /* 关键帧抓取后持久化 */
    } catch(e){ doc.frames = null; toast("关键帧抓取失败（"+e.message+"），仅做纯文字转写"); }
  }
  const cfg = getCfg();
  if(cfg && cfg.baseURL){ await runRealTranscribe(file, doc, cfg); }
  else { showNotConfigured(); }
}

function showNotConfigured(){
  /* 未配置转写接口：不填充任何假数据，明确提示 */
  stopProcTimer();
  $("pane-transcript").innerHTML = `<div style="text-align:center;color:#9aa0a8;padding:60px 0;font-size:14px;line-height:2">
    未配置转写接口<br>
    <span style="font-size:13px">请点击右上角 ⚙ 配置接口地址后再导入文件<br>
    本地大模型接口地址：<b style="color:#5b6169">http://127.0.0.1:8000/v1</b>（API Key 留空）</span>
  </div>`;
  renderMinutes();
  $("qaThreads").innerHTML = "";
  toast("未配置转写接口，请点击右上角 ⚙ 配置");
}

/* ---------- 手机 App 连接电脑服务器的地址 ----------
   桌面浏览器同源访问留空即可；Android App 内页面从本地加载，
   所有 /api、/media 请求必须加上这里配置的电脑地址。 */
function getServerAddr(){
  try { return (localStorage.getItem("aiServerAddr") || "").trim().replace(/\/+$/, ""); } catch(e){ return ""; }
}
function apiUrl(u){
  const base = getServerAddr();
  if(!base) return u;
  return base + (String(u).charAt(0) === "/" ? u : "/" + u);
}
function isNativeApp(){ return !!(window.AITingjiNativeCache && window.AITingjiNativeCache.enabled); }

/* ---------- 手机自动发现电脑 ----------
   原生插件拿本机 IP → 推断所在 /24 网段 → 并发扫描 3210 端口 → /api/lan/info 凭 app 字段识别。
   配对成功后把电脑的 Tailscale 地址一并存下，出门（4G+Tailscale）时先试它。 */
function getDeviceIPs(){
  return new Promise((resolve) => {
    const ni = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NetInfo;
    if (!ni) return resolve([]);
    try {
      ni.getIPs().then(r => resolve((r && r.ips) || [])).catch(() => resolve([]));
    } catch(e){ resolve([]); }
  });
}
function probeServer(url, timeoutMs){
  return new Promise((resolve) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => { ctl.abort(); resolve(null); }, timeoutMs || 700);
    fetch(url + "/api/lan/info", { signal: ctl.signal })
      .then(r => (r.ok ? r.json() : null))
      .then(j => {
        clearTimeout(timer);
        resolve(j && j.app === "ai-tingji-video" && j.lan ? j : null);
      })
      .catch(() => { clearTimeout(timer); resolve(null); });
  });
}
async function autoDiscoverServer(){
  if(!isNativeApp()) return null;
  const ips = await getDeviceIPs();
  const subnets = new Set();
  ips.forEach(ip => {
    const p = ip.split(".");
    if(p.length === 4) subnets.add(p[0] + "." + p[1] + "." + p[2]);
  });
  if(!subnets.size){ return null; }
  const self = new Set(ips);
  const candidates = [];
  subnets.forEach(s => {
    for(let i = 1; i < 255; i++){
      const ip = s + "." + i;
      if(!self.has(ip)) candidates.push("http://" + ip + ":3210");
    }
  });
  const BATCH = 32;
  for(let i = 0; i < candidates.length; i += BATCH){
    const batch = candidates.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(u => probeServer(u, 900)));
    for(let j = 0; j < results.length; j++){
      if(results[j]) return { url: batch[j], info: results[j] };
    }
  }
  return null;
}
/* 手机连接入口：先验已存地址（含出门时存的 Tailscale），失败则扫描当前网段 */
async function connectToServer(verbose){
  if(!isNativeApp()) return false;
  const saved = getServerAddr();
  if(saved){
    const info = await probeServer(saved, 2500);
    if(info){ if(verbose) toast("已连接电脑：" + saved); await rememberServer(saved, info); return true; }
  }
  const savedTS = [];
  try { (JSON.parse(localStorage.getItem("aiServerTS") || "[]")).forEach(u => savedTS.push(u)); } catch(e){}
  for(const u of savedTS){
    if(u === saved) continue;
    const info = await probeServer(u, 2500);
    if(info){
      try { localStorage.setItem("aiServerAddr", u); } catch(e){}
      if(verbose) toast("已通过 Tailscale 连接电脑：" + u);
      await rememberServer(u, info);
      return true;
    }
  }
  if(verbose) toast("正在自动寻找电脑…", 8000);
  const found = await autoDiscoverServer();
  if(!found){
    if(verbose) toast("未找到电脑：请确认手机与电脑同一 Wi-Fi（或两端都开 Tailscale），且电脑已运行 AI带你看视频", 8000);
    return false;
  }
  try { localStorage.setItem("aiServerAddr", found.url); } catch(e){}
  await rememberServer(found.url, found.info);
  toast("已自动连接电脑：" + found.url, 5000);
  return true;
}
async function rememberServer(url, info){
  if(!info || !Array.isArray(info.tailscaleIPs)) return;
  const ts = info.tailscaleIPs.map(ip => "http://" + ip + ":" + (info.port || 3210));
  try { localStorage.setItem("aiServerTS", JSON.stringify(ts)); } catch(e){}
}
async function testServerAddr(){
  const addr = ($("cfgServerAddr").value || "").trim().replace(/\/+$/, "");
  if(!/^https?:\/\/.+/i.test(addr)){ toast("请先填写以 http:// 开头的服务器地址"); return; }
  toast("正在连接 " + addr + " …");
  try {
    const r = await fetch(addr + "/api/watch/config", { headers: apiHeaders() });
    if(!r.ok) throw new Error("HTTP " + r.status);
    toast("连接成功，手机可以使用了");
  } catch(e) {
    toast("连接失败：" + e.message + "，请确认手机与电脑同一网络、电脑已运行 AI带你看视频", 6000);
  }
}
/* 桌面端设置页「手机连接」卡片：显示服务器地址与令牌，供抄到手机 App */
async function loadLanInfo(){
  const row = $("lanInfoRow"), box = $("lanInfoBox");
  if(!row || !box) return;
  if(isNativeApp()){ row.style.display = "none"; return; }
  let info = null;
  try {
    const r = await fetch(apiUrl("/api/lan/info"));
    if(r.ok) info = await r.json();
  } catch(e){}
  row.style.display = info ? "" : "none";
  if(!info) return;
  const urls = [];
  (info.lanIPs || []).forEach(ip => urls.push({ u: "http://" + ip + ":" + info.port, tag: "在家（同一 Wi-Fi）" }));
  (info.tailscaleIPs || []).forEach(ip => urls.push({ u: "http://" + ip + ":" + info.port, tag: "出门在外（Tailscale）" }));
  let html = "";
  if(!info.lan){
    html += '<div style="color:#f59e0b">⚠ 当前服务仅监听本机，手机无法连接</div>';
  } else if(!urls.length){
    html += '<div style="color:#f59e0b">⚠ 未检测到局域网 IP，请检查网络连接</div>';
  } else {
    urls.forEach((x, i) => {
      html += '<div>服务器地址 ' + (i ? "" : "① ") + '<b style="user-select:all">' + esc(x.u) + '</b>'
        + ' <span style="opacity:.55">· ' + esc(x.tag) + '</span>'
        + ' <a href="javascript:;" onclick="copyText(\'' + esc(x.u) + '\')" style="color:#6ea8fe;margin-left:6px">复制</a></div>';
    });
    if(info.token){
      html += '<div>访问令牌 <b style="user-select:all;font-family:monospace;letter-spacing:1px">' + esc(info.token) + '</b>'
        + ' <a href="javascript:;" onclick="copyText(\'' + esc(info.token) + '\')" style="color:#6ea8fe;margin-left:6px">复制</a></div>';
    }
    html += '<div style="opacity:.5;margin-top:2px">手机 App：设置 → 服务器地址 + 令牌 → 测试连接。填一次即可，永久有效。</div>';
  }
  box.innerHTML = html;
}
function copyText(t){
  try {
    navigator.clipboard.writeText(t).then(() => toast("已复制"), () => toast(t));
  } catch(e) { toast(t); }
}

/* ---------- 代理访问令牌（仅当服务端设置 AI_TINGJI_TOKEN 时需要） ---------- */
function getProxyToken(){
  try { return localStorage.getItem("proxyToken") || ""; } catch(e){ return ""; }
}
function apiHeaders(extra){
  const h = Object.assign({}, extra || {});
  const t = getProxyToken();
  if(t) h["x-ai-tingji-token"] = t;
  return h;
}
/* 媒体经 <video src>/<img src> 加载，无法带请求头，令牌只能走查询串；手机 App 下还需补服务器前缀 */
function withToken(url){
  const t = getProxyToken();
  const full = apiUrl(url);
  if(!t) return full;
  return full + (full.indexOf("?") >= 0 ? "&" : "?") + "token=" + encodeURIComponent(t);
}

/* ---------- 转写接口配置 ---------- */
function getCfg(){
  try {
    const c = JSON.parse(localStorage.getItem("asrConfig")||"null");
    if(c && c.baseURL) return c;   /* 用户手动配置优先 */
  } catch {}
  return DEFAULT_CFG;              /* 未配置时默认用本地大模型，无需手动填写 */
}
function openSettings(){
  const c = getCfg() || {};
  $("cfgBase").value = c.baseURL || "http://127.0.0.1:8000/v1";
  $("cfgKey").value = c.apiKey || "";
  $("cfgModel").value = c.model || "";
  $("cfgProxyToken").value = getProxyToken();
  const srvRow = $("srvAddrRow");
  if(srvRow) srvRow.style.display = isNativeApp() ? "" : "none";
  const srvInput = $("cfgServerAddr");
  if(srvInput) srvInput.value = getServerAddr();
  loadLanInfo();
  loadWatchConfig();
  refreshStoreUsage();
  $("maskSet").classList.remove("hidden");
}
function closeSettings(){ $("maskSet").classList.add("hidden"); }
async function refreshStoreUsage(){
  const el = $("storeUsage"); if(!el) return;
  el.textContent = "占用 " + (await mediaUsageText()) + "（含转写文本与关键帧）";
}
/* 只清理当前记录的手机/浏览器视频缓存，保留转写文本与关键帧 */
async function clearCurrentMediaCache(){
  if(!curDoc){ toast("请先打开一条视频记录"); return; }
  if(!curDoc.hasMedia){ toast("当前记录没有视频缓存"); return; }
  if(!confirm("删除当前视频缓存？\n转写文本和关键帧会保留。")) return;
  await deleteMediaBlob(curDoc.id);
  if(curDoc.mediaUrl){ try { URL.revokeObjectURL(curDoc.mediaUrl); } catch(e){} }
  curDoc.mediaUrl = null; curDoc.mediaBlob = null; curDoc.hasMedia = false; curDoc.__mediaSaved = false;
  await saveDoc(curDoc);
  setupMedia();
  toast(nativeCache && nativeCache.enabled ? "已删除手机缓存，电脑端视频不受影响" : "已删除当前媒体缓存");
  await refreshStoreUsage();
}
/* 只清理全部原音视频，保留转写文本与关键帧 */
async function purgeMedia(){
  if(!confirm("将删除全部已保存的原音视频。\n转写文本与关键帧会完整保留，但记录将无法再回放。\n\n确定继续吗？")) return;
  await purgeAllMedia();
  for(const d of docs){
    if(d.mediaUrl){ try { URL.revokeObjectURL(d.mediaUrl); } catch(e){} }
    d.mediaUrl = null; d.mediaBlob = null; d.hasMedia = false; d.__mediaSaved = false;
    await saveDoc(d);
  }
  if(curDoc){ curDoc.mediaUrl = null; curDoc.mediaBlob = null; curDoc.hasMedia = false; curDoc.__mediaSaved = false; setupMedia(); }
  toast("已清理全部原媒体，转写内容保留");
  await refreshStoreUsage();
}
function saveSettings(){
  const cfg = { baseURL:$("cfgBase").value.trim(), apiKey:$("cfgKey").value.trim(), model:$("cfgModel").value.trim() };
  localStorage.setItem("asrConfig", JSON.stringify(cfg));
  try { localStorage.setItem("proxyToken", ($("cfgProxyToken").value || "").trim()); } catch(e){}
  try { localStorage.setItem("aiServerAddr", ($("cfgServerAddr") && $("cfgServerAddr").value || "").trim().replace(/\/+$/, "")); } catch(e){}
  refreshGear(); closeSettings();
  const isLocal = /127\.0\.0\.1|localhost/.test(cfg.baseURL);
  toast(cfg.baseURL
    ? (isLocal ? "已配置本地服务，导入音视频将走真实转写" : (cfg.apiKey ? "已配置云端服务，导入将走真实转写" : "已配置云端地址但未填 Key，转写可能失败"))
    : "未填写接口地址，将使用默认本地大模型");
}
function refreshGear(){
  const c = getCfg();
  $("gearBtn").classList.toggle("on", !!(c && c.baseURL));
  $("gearBtn").title = (c && c.baseURL) ? "转写接口已配置（真实转写）" : "转写接口设置（未配置）";
}

/* ---------- 下载目录自动导入（配合浏览器下载插件，如 抖音下载大师） ---------- */
let watchState = { enabled:false, dir:"", defaultDir:"" };
let watchTimer = null;
async function loadWatchConfig(){
  try{
    const r = await fetch(withToken("/api/watch/config")); const j = await r.json(); watchState = j;
    const en = $("watchEnabled"), dir = $("watchDir");
    if(en) en.checked = !!j.enabled;
    if(dir){ dir.value = j.dir || ""; dir.placeholder = "默认：" + (j.defaultDir || "系统下载文件夹"); }
    if(j.enabled) startWatchPolling(); else stopWatchPolling();
  }catch(e){ /* 后端不支持时静默 */ }
}
async function saveWatch(){
  const enabled = $("watchEnabled").checked;
  const dir = $("watchDir").value.trim();
  try{
    const r = await fetch(apiUrl("/api/watch"), { method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }), body: JSON.stringify({ enabled, dir }) });
    const j = await r.json(); if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
    watchState = j;
    toast(j.enabled ? ("已开启自动导入，监听："+(j.dir||"")) : "已关闭自动导入");
    if(j.enabled) startWatchPolling(); else stopWatchPolling();
  }catch(e){ toast("保存监听设置失败："+e.message); }
}
function startWatchPolling(){ if(watchTimer) return; watchTimer = setInterval(pollWatch, 3000); pollWatch(); }
function stopWatchPolling(){ if(watchTimer){ clearInterval(watchTimer); watchTimer = null; } }
async function pollWatch(){
  try{
    const r = await fetch(withToken("/api/watch/pending")); const j = await r.json();
    const items = j.items || [];
    for(const it of items){ await ingestFromServerUrl(it.name, it.url); }
    if(items.length) toast("检测到 " + items.length + " 个新下载视频，已自动导入转写");
  }catch(e){ /* 轮询失败忽略 */ }
}
async function ingestFromServerUrl(name, url){
  try{
    const fr = await fetch(withToken(url)); if(!fr.ok) throw new Error("HTTP "+fr.status);
    const blob = await fr.blob();
    const ext = (name.match(/\.[^.]+$/) || [".mp4"])[0].toLowerCase();
    const isVideo = /\.(mp4|m4v|mov|mkv|webm|avi|flv|wmv)$/i.test(name);
    const file = new File([blob], name, { type: (isVideo ? "video/" : "audio/") + ext.slice(1) });
    addDocFromMedia(file, { name, isVideo, desc:"📥 自动导入 · AI 转写中…" });
  }catch(e){ toast("自动导入失败（"+name+"）："+e.message); }
}

/* ---------- 真实转写链路 ---------- */
function fileToBase64(file){
  return new Promise((resolve,reject)=>{
    const r = new FileReader();
    r.onload = ()=>resolve(r.result.split(",")[1]);
    r.onerror = ()=>reject(new Error("读取文件失败"));
    r.readAsDataURL(file);
  });
}
let procStartTime = 0, procTimer = null;
function showProcessingUI(stepText, hintHTML){
  procStartTime = Date.now();
  $("pane-transcript").innerHTML = `<div class="processing">
    <div class="proc-spinner"></div>
    <div class="proc-step" id="procStep">${stepText}</div>
    <div class="proc-hint">${hintHTML||""}</div>
    <div class="proc-elapsed" id="procElapsed">已用时 0 秒</div>
    <button id="procAbort" onclick="abortTranscribe()" style="margin-top:14px;height:34px;padding:0 20px;font-size:13px;border:1px solid #e5e7eb;border-radius:8px;background:#fff;color:#5b6169;cursor:pointer">中止转写</button>
  </div>`;
  clearInterval(procTimer);
  procTimer = setInterval(()=>{
    const el = $("procElapsed");
    if(el) el.textContent = "已用时 " + Math.floor((Date.now()-procStartTime)/1000) + " 秒";
  }, 1000);
}
function stopProcTimer(){
  clearInterval(procTimer);
  const el = $("procElapsed"); if(el) el.remove();
}
function setProcStep(txt, hint){
  const s = $("procStep"); if(s) s.textContent = txt;
  const h = document.querySelector("#pane-transcript .proc-hint"); if(h && hint) h.innerHTML = hint;
}
/* ---------- 音轨提取与分段转写（支持大视频） ---------- */
function extractAudioBuffer(file){
  return file.arrayBuffer().then(ab=>{
    const ctx = new (window.AudioContext||window.webkitAudioContext)();
    return ctx.decodeAudioData(ab).finally(()=>ctx.close());
  });
}
async function resampleTo16kMono(buffer){
  const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(buffer.duration*16000)), 16000);
  const src = off.createBufferSource();
  src.buffer = buffer; src.connect(off.destination); src.start();
  return await off.startRendering();
}
function audioBufferToWav(buffer, fromSec, toSec){
  const sr = buffer.sampleRate;
  const s = Math.max(0, Math.floor(fromSec*sr));
  const e = Math.min(buffer.length, Math.ceil(toSec*sr));
  const len = e - s;
  const ab = new ArrayBuffer(44 + len*2);
  const v = new DataView(ab);
  const ws = (o,str)=>{ for(let i=0;i<str.length;i++) v.setUint8(o+i, str.charCodeAt(i)); };
  ws(0,"RIFF"); v.setUint32(4, 36+len*2, true); ws(8,"WAVE");
  ws(12,"fmt "); v.setUint32(16,16,true); v.setUint16(20,1,true); v.setUint16(22,1,true);
  v.setUint32(24,sr,true); v.setUint32(28,sr*2,true); v.setUint16(32,2,true); v.setUint16(34,16,true);
  ws(36,"data"); v.setUint32(40,len*2,true);
  const ch = buffer.getChannelData(0);
  for(let i=0;i<len;i++){
    let x = ch[s+i]; x = Math.max(-1, Math.min(1, x));
    v.setInt16(44+i*2, x<0 ? x*0x8000 : x*0x7FFF, true);
  }
  return new Blob([ab], { type:"audio/wav" });
}
function blobToBase64(blob){
  return new Promise((resolve,reject)=>{
    const r = new FileReader();
    r.onload = ()=>resolve(r.result.split(",")[1]);
    r.onerror = ()=>reject(new Error("读取音频数据失败"));
    r.readAsDataURL(blob);
  });
}
async function callTranscribe(cfg, filename, mime, dataBase64){
  const r = await fetch(apiUrl("/api/transcribe"), {
    method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }),
    body: JSON.stringify({ filename, mime, dataBase64, config:cfg })
  });
  const j = await r.json();
  if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
  return j;
}

const SEG_SEC = 180; /* 每段 3 分钟，避免长音频撑爆 8GB 显存（实测 8 分钟整段会占满显存导致极慢） */
const SEG_MAX_RETRY = 3;      /* 单段失败重试次数 */
const SEG_RETRY_WAIT = 3000;  /* 重试退避基数（毫秒），实际等待 3s / 6s */
const sleep = ms => new Promise(r=>setTimeout(r, ms));
let transcribeAbort = false;
function abortTranscribe(){
  transcribeAbort = true;
  setProcStep("正在中止…", "已完成的段落会保留，可从中断处继续");
}

/* 浏览器本地处理（回退路径）：提取音轨 → 16kHz 单声道 → 分段转写 */
async function localTranscribe(file, doc, cfg){
  /* ---- 视频或超大文件：本地提取音轨 → 16kHz 单声道 → 分段转写 ---- */
  if(doc.dur > 7200){ toast("视频超过 2 小时，浏览器内存可能不足，转写可能失败"); }
  setProcStep("正在提取音轨…",
    "在浏览器本地完成，仅上传压缩后的音频（不传视频画面）<br>解码音轨约需 20-40 秒（视视频时长），请耐心等待");
  const audioBuf = await extractAudioBuffer(file);
  const mono = await resampleTo16kMono(audioBuf);
  const parts = Math.max(1, Math.ceil(mono.duration/SEG_SEC));
  let textAll = "", segsAll = [], anySeg = false;
  /* 断点续传：每段成功后立刻落盘，中断/失败后重跑会跳过已完成的分段 */
  const cache = doc.segCache || (doc.segCache = {});
  const applySeg = (j, offset)=>{
    textAll += (j.text||"") + (j.text?"\n":"");
    if(j.segments && j.segments.length){
      anySeg = true;
      j.segments.forEach(s=>{
        if(!(s.text||"").trim()) return;
        segsAll.push({ start:(s.start||0)+offset, end:(s.end||0)+offset, text:(s.text||"").trim() });
      });
    }
  };
  const doneCount = Object.keys(cache).length;
  if(doneCount) setProcStep(`继续转写 · 已完成 ${doneCount}/${parts} 段…`, "已完成的分段将自动跳过，不会重复计费/耗时");
  for(let i=0;i<parts;i++){
    if(transcribeAbort) throw new Error("已中止");
    if(cache[i]){ applySeg(cache[i], i*SEG_SEC); continue; }
    setProcStep(`AI 转写中（真实）· 第 ${i+1}/${parts} 段…`,
      `已压缩为 16kHz 单声道 WAV · 每段 ${SEG_SEC/60} 分钟<br>单段转写约需 15-30 秒，请勿关闭页面`);
    const wav = audioBufferToWav(mono, i*SEG_SEC, (i+1)*SEG_SEC);
    const b64 = await blobToBase64(wav);
    let j = null, lastErr = null;
    for(let a=1; a<=SEG_MAX_RETRY && !transcribeAbort; a++){
      try { j = await callTranscribe(cfg, "part"+(i+1)+".wav", "audio/wav", b64); break; }
      catch(e){
        lastErr = e;
        if(a < SEG_MAX_RETRY){
          setProcStep(`第 ${i+1}/${parts} 段失败，${SEG_RETRY_WAIT/1000*a} 秒后重试（第 ${a} 次）…`,
            `错误：${esc(e.message||"")}`);
          await sleep(SEG_RETRY_WAIT * a);
        }
      }
    }
    if(!j){
      if(transcribeAbort) throw new Error("已中止");
      throw lastErr || new Error("转写失败");
    }
    cache[i] = { text:j.text||"", segments:j.segments||null };
    saveDoc(doc);   /* 成功一段落一段，作为续传检查点 */
    applySeg(j, i*SEG_SEC);
  }
  delete doc.segCache;   /* 全部完成，清掉检查点 */
      delete doc.segCache;   /* 全部完成，清掉检查点 */
      return { text:textAll.trim(), segments: anySeg ? segsAll : null };
}

/* ---------- 服务端转写任务（优先路径） ---------- */
async function uploadForJob(file){
  const r = await fetch(apiUrl("/api/upload"), {
    method: "POST",
    headers: apiHeaders({ "Content-Type": "application/octet-stream", "x-filename": encodeURIComponent(file.name || "media.bin") }),
    body: file,
  });
  const j = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error || ("上传失败 HTTP " + r.status));
  return j.key;
}
async function runServerJob(doc, file, cfg){
  const key = await uploadForJob(file);
  const r = await fetch(apiUrl("/api/jobs/transcribe"), {
    method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ media: key, config: cfg }),
  });
  const j = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error || ("创建任务失败 HTTP " + r.status));
  doc.jobId = j.job;
  for(;;){
    const st = await (await fetch(withToken("/api/jobs/status?job=" + encodeURIComponent(j.job)))).json();
    if(st.status === "done") return st.result;
    if(st.status === "error") throw new Error(st.error || "服务端转写失败");
    setProcStep(st.stage || "服务端转写中…",
      "服务端异步处理 · " + st.done + "/" + st.total + " 段<br>任务在服务端执行，切换页面或最小化不会中断");
    if(transcribeAbort){
      try { await fetch(apiUrl("/api/jobs/cancel"), { method:"POST", headers: apiHeaders({"Content-Type":"application/json"}), body: JSON.stringify({ job: j.job }) }); } catch(e){}
      throw new Error("已中止");
    }
    await sleep(1500);
  }
}

async function runRealTranscribe(file, doc, cfg){
  const needExtract = doc.isVideo || file.size > 25*1048576;
  transcribeAbort = false;
  try {
    if(needExtract){
      /* 优先交给服务端：浏览器里跑长循环，切后台会被冻结（手机上必挂） */
      try {
        setProcStep("正在提交到服务端…", "服务端异步转写 · 切换页面或最小化也不会中断");
        doc.realResult = await runServerJob(doc, file, cfg);
      } catch(e){
        if(transcribeAbort) throw new Error("已中止");
        toast("服务端转写不可用（" + e.message + "），改用浏览器本地处理…");
        doc.realResult = await localTranscribe(file, doc, cfg);
      }
    } else {
      /* ---- 小音频文件：直接上传原始文件 ---- */
      setProcStep("正在上传音频…", "通过本地代理转发，Key 不经过外部页面");
      const dataBase64 = await fileToBase64(file);
      setProcStep("AI 转写中（真实调用）…",
        `模型：<b>${esc(cfg.model||"whisper-1")}</b> · 端点：${esc(cfg.baseURL)}<br>时长越长转写越久，请勿关闭页面`);
      const j = await callTranscribe(cfg, file.name, file.type, dataBase64);
      doc.realResult = { text:j.text||"", segments:j.segments||null };
    }
    curTranscript = transcriptFromAPI(doc.realResult, doc.dur);
    renderSpeakerTrack();
    doc.desc = "真实转写完成 · " + ((doc.realResult.text||"").slice(0,42)) + "…";
    renderList();
    saveDoc(doc);   /* 转写结果持久化 */
    finishProcessing(true);
  } catch(err){
    let e = err;
    if(transcribeAbort){ showAborted(doc); return; }
    if(needExtract && file.size <= 25*1048576){
      toast("音轨提取失败（"+e.message+"），尝试直接上传原文件…");
      try {
        const dataBase64 = await fileToBase64(file);
        const j = await callTranscribe(cfg, file.name, file.type, dataBase64);
        doc.realResult = { text:j.text||"", segments:j.segments||null };
        curTranscript = transcriptFromAPI(doc.realResult, doc.dur);
        renderSpeakerTrack();
        doc.desc = "真实转写完成 · " + ((j.text||"").slice(0,42)) + "…";
        renderList(); saveDoc(doc); finishProcessing(true);
        return;
      } catch(e2){ /* 继续走回退 */ e = e2; }
    }
    toast("转写失败："+e.message);
    doc.desc = "转写失败";
    renderList();
    showTranscribeError(e.message);
  }
}

/* 中断后从已完成的分段继续转写（已完成段不会重跑） */
async function retryTranscribe(){
  if(!curDoc) return;
  const cfg = getCfg();
  if(!cfg || !cfg.baseURL){ showNotConfigured(); return; }
  if(!curDoc.mediaBlob){
    toast("原媒体已清理，无法继续转写，请重新导入该文件");
    return;
  }
  showProcessingUI("继续转写…", "已完成的分段将自动跳过");
  await runRealTranscribe(curDoc.mediaBlob, curDoc, cfg);
}
function doneSegCount(doc){ return doc && doc.segCache ? Object.keys(doc.segCache).length : 0; }
function resumeTip(doc){
  const n = doneSegCount(doc);
  return n ? `已完成 <b>${n}</b> 段，继续时会自动跳过这些分段。` : "";
}
function showAborted(doc){
  stopProcTimer();
  $("pane-transcript").innerHTML = `<div style="text-align:center;color:#8a6d00;padding:60px 0;font-size:14px;line-height:2">
    已中止转写<br>
    <span style="font-size:13px;color:#9aa0a8">${resumeTip(doc)}</span>
    <div style="margin-top:16px"><button class="btn-record" style="height:36px;padding:0 22px;font-size:13px;width:auto" onclick="retryTranscribe()">从中断处继续</button></div>
  </div>`;
}
function showTranscribeError(msg){
  /* 转写失败：不填充假数据，展示失败原因 */
  stopProcTimer();
  $("pane-transcript").innerHTML = `<div style="text-align:center;color:#c0392b;padding:60px 0;font-size:14px;line-height:2">
    转写失败<br>
    <span style="font-size:13px;color:#9aa0a8">${esc(msg||"未知错误")}<br>请确认本地大模型服务已启动（双击 START.bat）后重试</span>
    <div style="margin-top:16px"><button class="btn-record" style="height:36px;padding:0 22px;font-size:13px;width:auto" onclick="retryTranscribe()">重试转写${doneSegCount(curDoc)?"（跳过已完成段）":""}</button></div>
  </div>`;
  renderMinutes();
  $("qaThreads").innerHTML = "";
}
function transcriptFromAPI(result, total){
  const MAX_CHARS = 80;   /* 每段最多字数：超长段在标点处切分，避免话说一半 */
  if(result.segments && result.segments.length){
    const segs = result.segments.filter(s=>(s.text||"").trim());
    if(segs.length){
      const out = [];
      segs.forEach(s=>{
        const c = cleanSpeaker((s.text||"").trim());
        const chunks = splitChunks(c.text, MAX_CHARS);
        const start = Math.max(0, Math.floor(s.start||0));
        const end = Math.max(start+1, Math.floor(s.end||s.start||0));
        const dur = Math.max(1, end - start);
        chunks.forEach((ch, i)=>{
          out.push({ t: start + Math.floor(dur * i / chunks.length), sp:c.speaker, text:ch });
        });
      });
      return out;
    }
  }
  const sents = (result.text||"").split(/[。！？!?]+|\n+/).map(s=>s.trim()).filter(s=>s.length>1);
  if(!sents.length) return [{ t:0, sp:"spk", text:"（未识别到语音内容）" }];
  const out = [];
  sents.forEach((s, i)=>{
    const chunks = splitChunks(s+"。", MAX_CHARS);
    const baseT = Math.max(0, Math.floor(total*(i+0.5)/sents.length));
    chunks.forEach((ch, j)=>{
      out.push({ t: Math.min(total, baseT + j*2), sp:"spk", text:ch });
    });
  });
  return out;
}

/* 按「最多 maxLen 字 + 标点边界」切分长文本，避免一句话被截断；每段结尾缺标点则补句号 */
function splitChunks(text, maxLen){
  maxLen = maxLen || 80;
  const parts = (text||"").split(/([。！？!?；;，,、…])/);   /* 保留标点，切出短句 */
  const chunks = [];
  let cur = "";
  for(const p of parts){
    if(p === undefined || p === "") continue;
    if((cur + p).length <= maxLen){
      cur += p;
    } else {
      if(cur) chunks.push(cur);
      cur = p;
      /* 单片段本身超长（如无标点长句）才硬切 */
      while(cur.length > maxLen){
        chunks.push(cur.slice(0, maxLen));
        cur = cur.slice(maxLen);
      }
    }
  }
  if(cur) chunks.push(cur);
  /* 补标点：每段结尾若缺标点则补句号，让阅读更完整 */
  return chunks.map(c=>{
    const last = c[c.length-1];
    return /[。！？!?；;，,、…]/.test(last) ? c : c + "。";
  });
}

/* ---------- 本地文本分析（真实转写配套） ---------- */
const SPK_COLORS = ["#0089ff","#7b3ff2","#e07b1a","#0aa868","#e5484d","#b840ff","#0090a8","#8a5a00"];
const spkCache = { spk:{ name:"发言人", color:"#6b7280", avatar:"发" } };
let spkIdx = 0;
function spkInfo(id){
  if(spkCache[id]) return spkCache[id];
  const num = (id||"").replace(/[^0-9]/g,"") || "?";
  spkCache[id] = { name:"说话人"+num, color:SPK_COLORS[spkIdx++ % SPK_COLORS.length], avatar:num };
  return spkCache[id];
}
function cleanSpeaker(text){
  const m = text.match(/^\s*\[?(S\d{2,3})\]/);
  if(m) return { speaker:m[1], text:text.replace(/^\s*\[?(S\d{2,3})\]/,"").trim() };
  return { speaker:"spk", text:text.trim() };
}
function splitSents(text){
  return (text||"").split(/[。！？!?；;\n]+/).map(s=>s.trim()).filter(s=>s.length>4);
}
function extractKeywords(text, n){
  const stop = new Set(["我们","这个","那个","然后","但是","因为","所以","可以","他们","一个","什么","就是","还是","已经","现在","其实","可能","大家","如果","一下","没有","这边","今天","觉得","应该","关于","进行","的话","一些","的话","非常","很多","问题","时候","而且","或者","这样","那样","对于","通过","以及"]);
  const freq = {};
  (text.match(/[\u4e00-\u9fa5]{2,4}/g)||[]).forEach(w=>{ if(!stop.has(w)) freq[w]=(freq[w]||0)+1; });
  return Object.entries(freq).sort((a,b)=>b[1]-a[1]).slice(0,n||8).map(e=>e[0]);
}
function finishProcessing(real){
  stopProcTimer();
  renderTranscript(""); renderMinutes();
  $("qaThreads").innerHTML = "";
  addQA("ai", "本篇为真实转写结果 ✓ 可以问我总结要点、查找原文内容（本地检索）。");
  toast("真实转写完成 ✓");
}

/* ============ 初始化：从本地恢复历史记录 + 文件夹 ============ */
(async function init(){
  try {
    await openIDB();
    folders = await loadFoldersDB();
    await ensureDefaultFolder();   /* 保证至少有一个默认文件夹 */
    const saved = await loadAllDocs();
    const mediaIds = new Set(await listMediaIds());
    for(const d of saved){
      let changed = false;
      if(d.mediaBlob){
        /* v2 旧数据：媒体内联在记录里 —— 迁移到 media store，本次会话仍可直接播放 */
        await saveMediaBlob(d.id, d.mediaBlob);
        d.mediaUrl = URL.createObjectURL(d.mediaBlob);
        d.mediaBlob = null;
        d.hasMedia = true;
        d.__mediaSaved = true;
        changed = true;
      } else {
        /* 原媒体不随列表读出：只标记「有没有」，打开详情时再按需加载 */
        d.mediaUrl = null;
        const has = !!(d.hasMedia || mediaIds.has(d.id));
        if(d.hasMedia !== has){ d.hasMedia = has; changed = true; }
      }
      /* 旧未分组记录迁移到默认文件夹 */
      if(!d.folderId){ d.folderId = folders[0].id; changed = true; }
      /* 旧假时间"刚刚"用 id 时间戳反推真实时间 */
      if(d.time === "刚刚" || !d.time){ d.time = nowStr(d.id); changed = true; }
      if(changed) await saveDoc(d);
      docs.push(d);
    }
  } catch(e){ console.error("恢复历史记录失败", e); }
  renderList();
  refreshGear();
  loadWatchConfig();
  /* 手机 App 启动即自动连电脑：先验已存地址/Tailscale，再扫描当前网段；找不到才弹设置 */
  if (isNativeApp()) {
    setTimeout(async () => {
      const ok = await connectToServer(false);
      if (!ok) { openSettings(); toast("未找到电脑：点「自动寻找电脑」，或确认电脑已运行 AI带你看视频", 7000); }
    }, 600);
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => { });
})();
