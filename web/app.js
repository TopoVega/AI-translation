/* ============ 数据 ============ */
const docs = [];   /* 听记列表：仅保存用户导入的真实文件 */
const srcMap = { ai:["src-ai","AI带你看视频"], upload:["src-upload","上传文件"], live:["src-live","钉钉直播"] };
const DEFAULT_CFG = { baseURL:"http://127.0.0.1:8000/v1", apiKey:"", model:"" };  /* 默认：本地大模型 */

/* ============ 二维码生成（无依赖、SVG 输出，手机扫“AI带你看视频”自动填入地址令牌） ============ */
function makeQrSvg(text){
  /* qrcode-generator 库：完整纠错/掩码，屏幕拍照可识别 */
  const qr = window.qrcode(0, "M");
  qr.addData(String(text || ""));
  qr.make();
  const n = qr.getModuleCount();
  const cell = 4, padCells = 2, w = (n + padCells * 2) * cell;
  let rects = "";
  for(let r = 0; r < n; r++) for(let c = 0; c < n; c++)
    if(qr.isDark(r, c)) rects += '<rect x="' + ((c + padCells) * cell) + '" y="' + ((r + padCells) * cell) + '" width="' + cell + '" height="' + cell + '"/>';
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + w + '" width="' + Math.min(w, 180) + '" height="' + Math.min(w, 180) + '" style="display:block">' +
    '<rect width="' + w + '" height="' + w + '" fill="#fff"/><g fill="#000">' + rects + '</g></svg>';
}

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
  if(curDoc.jobLost && !curDoc.realResult){ showJobLostPanel(curDoc); return; }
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
/* ---------- AI 纪要（生成在服务端，这里只渲染）---------- */
function aiBadge(text, color, bg){
  return `<span style="font-size:11px;color:${color};background:${bg};padding:2px 8px;border-radius:6px;margin-left:6px">${esc(text)}</span>`;
}
function minutesCard(m){
  const jump = s => `<b class="tx-time" style="cursor:pointer;color:#0089ff" onclick="seekTo(${s.at})">${fmtShort(s.at)}</b>`;
  return `<div class="minutes-card">
    <h3>📋 智能纪要 ${aiBadge("AI 生成 · " + (m.model || ""), "#0089ff", "#e6f2ff")}${m.cached ? aiBadge("缓存", "#28a745", "#eef7ee") : ""}</h3>
    <div class="m-meta">
      <span>主题<b>${esc(m.title || (curDoc && curDoc.name) || "")}</b></span>
      <span>时长<b>${fmtShort(curTotal)}</b></span>
    </div>
    <div class="m-sec"><h4>💬 摘要</h4><p>${esc(m.summary || "")}</p></div>
    <div class="m-sec"><h4>🗂️ 要点</h4><p style="line-height:2">${(m.points || []).map(p => "· " + esc(p)).join("<br>") || "—"}</p></div>
    <div class="m-sec"><h4>⏱️ 时间轴</h4><p style="line-height:2">${(m.sections || []).map(s => jump(s) + " <b>" + esc(s.heading || "") + "</b> " + esc(s.text || "")).join("<br>") || "—"}</p></div>
    <div class="m-sec"><h4>🔑 关键词</h4><p style="line-height:2">${(m.keywords || []).map(k => '<span style="display:inline-block;background:#e6f2ff;color:#0089ff;border-radius:6px;padding:2px 10px;margin:2px 4px 2px 0"># ' + esc(k) + '</span>').join("") || "—"}</p></div>
    <div class="m-sec"><p style="font-size:12px;color:#9aa0a8">由大模型基于真实转写生成，可能不准确；点击时间轴可跳到原文位置。
      <button style="color:#0089ff;font-size:12px;margin-left:6px" onclick="genMinutes(true)">重新生成 ›</button></p></div>
  </div>`;
}
function localMinutesCard(){
  const text = (curDoc.realResult && curDoc.realResult.text) || "";
  const sents = splitSents(text), kws = extractKeywords(text, 10);
  return `<div class="minutes-card">
    <h3>📋 内容纪要 ${aiBadge("本地简版", "#d97706", "#fff7e6")}</h3>
    <div class="m-sec"><h4>摘要</h4><p>${sents.slice(0, 4).join("。")}。</p></div>
    <div class="m-sec"><h4>全文概览</h4><p>共 <b>${sents.length}</b> 个句子 · <b>${text.length}</b> 字 · <b>${curTranscript.length}</b> 段转写</p></div>
    <div class="m-sec"><h4>关键词</h4><p style="line-height:2">${kws.map(k => '<span style="display:inline-block;background:#e6f2ff;color:#0089ff;border-radius:6px;padding:2px 10px;margin:2px 4px 2px 0"># ' + esc(k) + '</span>').join("") || "—"}</p></div>
    <div class="m-sec"><p style="font-size:12px;color:#9aa0a8">这只是本地词频摘要。
      ${_aiStatus && _aiStatus.enabled
        ? '<button style="color:#0089ff;font-size:12px" onclick="genMinutes(true)">生成 AI 纪要 ›</button>'
        : '在「设置 → AI 纪要 / 问答」填好大模型接口后，可生成结构化纪要。<button style="color:#0089ff;font-size:12px" onclick="openSettings()">去设置 ›</button>'}
    </p></div>
  </div>`;
}
function renderMinutes(){
  if(!(curDoc && curDoc.realResult)){
    $("pane-minutes").innerHTML = `<div style="text-align:center;color:#9aa0a8;padding:60px 0;font-size:13px">暂无纪要<br><br>导入音视频并完成真实转写后，此处生成智能纪要</div>`;
    return;
  }
  if(minutesBusy){
    $("pane-minutes").innerHTML = `<div class="processing"><div class="proc-spinner"></div>
      <div class="proc-step">${esc(minutesStage)}</div>
      <div class="proc-hint">大模型正在通读全文转写，长视频会分多段处理</div></div>`;
    return;
  }
  const head = curDoc.minutes ? minutesCard(curDoc.minutes) : localMinutesCard();
  $("pane-minutes").innerHTML = head + (buildGalleryHTML() || "");
  if(!curDoc.minutes && !_aiStatusKnown) aiStatus().then(() => { if(!minutesBusy && curDoc && !curDoc.minutes) renderMinutes(); });
}
let minutesBusy = false, minutesStage = "";
async function pollAiMinutes(job){
  for(;;){
    const s = await (await fetch(withToken("/api/ai/minutes/status?job=" + encodeURIComponent(job)))).json();
    if(s.status === "done") return s.result;
    if(s.status === "error") throw new Error(s.error || "纪要生成失败");
    minutesStage = (s.stage || "生成中…") + " " + (s.percent || 0) + "%";
    renderMinutes();
    await sleep(1200);
  }
}
async function genMinutes(force){
  if(!curDoc || !(curDoc.realResult || {}).text){ toast("还没有转写内容"); return; }
  const st = await aiStatus();
  if(!st.enabled) return;                       // 没配大模型就安静地留着本地简版，别打扰
  minutesBusy = true; minutesStage = "正在生成纪要…"; renderMinutes();
  try {
    const body = {
      transcript: curDoc.realResult.text,
      segments: (curDoc.realResult.segments || []).map(s => ({ start: s.start, end: s.end, text: s.text })),
      durationSec: curTotal || 0, force: !!force,
    };
    let j = await fetch(apiUrl("/api/ai/minutes"), {
      method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body),
    }).then(async r => { const x = await r.json().catch(() => ({})); if(!r.ok) throw new Error(x.error || ("HTTP " + r.status)); return x; });
    if(j.job) j = await pollAiMinutes(j.job);
    curDoc.minutes = j; curDoc.minutesAt = Date.now();
    await saveDoc(curDoc);
  } catch(e){
    toast("AI 纪要失败：" + e.message);
  } finally {
    minutesBusy = false; renderMinutes();
  }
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
  return d;
}
/* 模型输出的 [mm:ss] 引用渲染成可点击跳转；先 esc 再替换，标签本身不可能带 HTML */
/* 只把服务端认可过的时间戳变成可点击的跳转。模型偶发地编一个时间，
   后端吸附不上会保留原文但不进 cites —— 前端要是照旧全部加链接，点了就会跳到片段之外。 */
function qaHTML(text, cites){
  const ok = new Set((cites || []).map(c => Number(c && c.at)).filter(n => isFinite(n)));
  return esc(String(text || "")).replace(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g,
    (m, a, b, c) => {
      const at = c ? (+a * 3600 + +b * 60 + +c) : (+a * 60 + +b);
      if (!ok.has(at)) return m;
      return `<a href="javascript:;" onclick="seekTo(${at})" style="color:#0089ff;cursor:pointer">[${m.slice(1, -1)}]</a>`;
    }).replace(/\n/g, "<br>");
}
async function askAI(preset){
  const q = preset || $("qaInput").value.trim(); if(!q) return;
  if(!preset) $("qaInput").value="";
  addQA("user",q);
  const bubble = addQA("ai","…");
  const span = bubble.firstChild;
  const st = await aiStatus();
  if(st.enabled && curDoc && curDoc.realResult){
    try {
      const j = await fetch(apiUrl("/api/ai/ask"), {
        method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }),
        body: JSON.stringify({
          question: q, transcript: curDoc.realResult.text,
          segments: (curDoc.realResult.segments || []).map(s => ({ start: s.start, end: s.end, text: s.text })),
          minutes: curDoc.minutes || null, durationSec: curTotal || 0,
        }),
      }).then(async r => { const x = await r.json().catch(() => ({})); if(!r.ok) throw new Error(x.error || ("HTTP "+r.status)); return x; });
      span.innerHTML = qaHTML(j.answer, j.cites) + (j.global ? "" : " <span style=\"opacity:.55;font-size:11px\">· 依据相关片段</span>");
      $("qaThreads").scrollTop = 99999;
      return;
    } catch(e){
      span.textContent = "AI 问答失败：" + e.message + "（下面改用本地检索）\n" + aiAnswer(q);
      return;
    }
  }
  span.textContent = aiAnswer(q);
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

/* 模板套用 / 实时录音入口已移除：页面无对应 DOM，原函数也没有任何调用者，属于悬空死代码。 */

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
      /* 链接 / 监听目录导入时，服务端磁盘上已有这份文件：记下 /media/<key>，转写直接复用，不再回传 */
      serverMedia: opts.serverMedia || null,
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
/* 贴入整段分享文案时立即替换成识别出的纯链接，所见即所得 */
function normalizeUrlInput(id){
  const el = $(id); if(!el) return;
  const raw = el.value;
  if(raw === (el.__shownUrl || "")) { updateSiteHint(id); return; }   /* 自己替换触发的 input 事件，跳过 */
  const u = extractUrl(raw);
  if(u && u !== raw.trim()){
    el.value = u; el.__shownUrl = u;
    toast("已识别链接：" + u, 3000);
  }
  updateSiteHint(id);
}
function onUrlInput(){ normalizeUrlInput("urlInput"); }
function onSaveUrlInput(){ normalizeUrlInput("saveUrlInput"); }

/* ---------- 三类站点提示：与服务端共用 web/sites.js 的识别规则 ---------- */
let _proxyConfigured = null;
async function refreshProxyState(){
  try{
    const r = await fetch(apiUrl("/api/ytdlp/proxy"), { headers: apiHeaders() });
    if(r.ok){ const j = await r.json(); _proxyConfigured = !!j.configured; }
  }catch(e){}
  updateSiteHint("urlInput"); updateSiteHint("saveUrlInput");
}
function updateSiteHint(id){
  const el = $(id);
  const hint = $(id === "urlInput" ? "urlSiteHint" : "saveSiteHint");
  if(!hint) return;
  const raw = (el && el.value) || "";
  const u = extractUrl(raw) || raw.trim();
  const S = window.AITJ_SITES;
  if(!u || !/^https?:\/\//i.test(u) || !S){ hint.style.display="none"; hint.textContent=""; return; }
  const s = S.detectSite(u);
  if(s.key === "other"){ hint.style.display="none"; hint.textContent=""; return; }
  let text = "【" + s.label + "】" + S.tip(s.key);
  let warn = false;
  if(s.key === "youtube"){
    if(_proxyConfigured !== null){
      text += _proxyConfigured ? "\n当前：已配置下载代理" : "\n当前：尚未配置下载代理，请先在「设置 → 下载代理」填写";
      warn = !_proxyConfigured;
    }
  }
  if(s.key === "douyin" && !IS_ELECTRON){
    text += "\n当前是网页版，没有内置浏览器，请确认上方 Cookie 来源已配置。";
    warn = true;
  }
  hint.textContent = text;
  hint.className = "site-hint" + (warn ? " warn" : "");
  hint.style.whiteSpace = "pre-line";
  hint.style.display = "block";
}
function openUrlImport(){ $("urlInput").value=""; $("urlInput").__shownUrl=""; try { const s = localStorage.getItem("dlCookieSource")||""; if($("urlCookie")) $("urlCookie").value = s; } catch(e){} const bb=$("btnOpenBrowser"); if(bb) bb.style.display = IS_ELECTRON ? "inline-block" : "none"; $("maskUrl").classList.remove("hidden"); setTimeout(()=>$("urlInput").focus(),50); updateSiteHint("urlInput"); refreshProxyState(); }
function closeUrlImport(){ $("maskUrl").classList.add("hidden"); }
async function confirmUrlImport(){
  const raw = $("urlInput").value.trim();
  const url = extractUrl(raw) || raw;
  if(!url || !/^https?:\/\//i.test(url)){ toast("请输入视频链接（可直接粘贴整段分享文案）"); return; }
  const browser = ($("urlCookie") && $("urlCookie").value) || "";
  try { localStorage.setItem("dlCookieSource", browser); } catch(e) {}
  /* 手机端：没连上电脑前不发起下载，先自动寻找（点太快也不会打到 App 自身页面） */
  if (isNativeApp() && !getServerAddr()) {
    const ok = await connectToServer(true);
    if (!ok) { openSettings(); return; }
  }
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
    const ct = r.headers.get("content-type") || "";
    if(ct.indexOf("json") < 0) throw new Error(isNativeApp() ? "未连接到电脑：点右上角设置 → 「自动寻找电脑」" : "服务返回异常");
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
  addDocFromMedia(file, { name: filename, isVideo:true, desc:"来自在线链接 · AI 转写中…", serverMedia: s.file });
}

/* ============ 仅下载：贴链接 → 保存到指定文件夹，不建记录、不转写 ============ */
const SAVE_DIR_KEY = "saveOnlyDir";

function closeSaveOnly(){ const m=$("maskSaveOnly"); if(m) m.classList.add("hidden"); }

function openSaveOnly(){
  const uEl=$("saveUrlInput"); if(uEl){ uEl.value=""; uEl.__shownUrl=""; }
  const dir=$("saveDirInput");
  let saved=""; try { saved=localStorage.getItem(SAVE_DIR_KEY)||""; } catch(e){}
  if(dir) dir.value=saved;
  try { const c=localStorage.getItem("dlCookieSource")||""; if($("saveCookie")) $("saveCookie").value=c; } catch(e){}
  /* 浏览器拿不到本地绝对路径，只有桌面版的 preload 暴露了原生目录框 */
  const nativePicker = !!(window.api && typeof window.api.chooseDownloadDir === "function");
  const browse=$("btnChooseSaveDir"); if(browse) browse.style.display = nativePicker ? "" : "none";
  const hint=$("saveDirHint");
  if(hint){
    hint.style.color="#8a9099";
    hint.textContent = nativePicker
      ? "点「浏览…」选文件夹，或直接粘贴绝对路径；上次的位置会自动记住。"
      : "浏览器模式：请粘贴电脑上的绝对路径（例 C:\\Users\\你的名字\\Videos）；上次的位置会自动记住。";
  }
  $("maskSaveOnly").classList.remove("hidden");
  setTimeout(()=>{ if(uEl) uEl.focus(); },50);
  updateSiteHint("saveUrlInput"); refreshProxyState();
  (async ()=>{
    try{
      const r=await fetch(withToken("/api/download/dir"));
      if(!r.ok) return;
      const j=await r.json();
      if(dir && !dir.value.trim() && j.defaultDir) dir.value=j.defaultDir;
      checkSaveDir(true);
    }catch(e){
      if(hint){ hint.style.color="#e5484d"; hint.textContent="无法连接本机服务，请确认程序已启动"; }
    }
  })();
}

/* silent=true 用于初始化 / 提交前静默校验，避免一打开弹窗就弹一串 toast */
async function checkSaveDir(silent){
  const dir=$("saveDirInput"), hint=$("saveDirHint");
  if(!dir || !hint) return false;
  try{
    const r=await fetch(apiUrl("/api/download/dir"), {
      method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }),
      body: JSON.stringify({ dir: dir.value.trim() }),
    });
    const j=await r.json().catch(()=>({}));
    if(r.ok && j.ok){
      dir.value=j.dir;
      hint.style.color="#28a745";
      hint.textContent="✓ 位置可用：" + j.dir + (j.isDefault ? "（系统默认下载文件夹）" : "");
      return true;
    }
    hint.style.color="#e5484d";
    hint.textContent="✕ " + (j.error || "这个位置不可用");
    if(!silent) toast("保存位置不可用：" + (j.error||""), 4000);
    return false;
  }catch(e){
    hint.style.color="#e5484d";
    hint.textContent="✕ 无法连接本机服务，请确认程序已启动";
    if(!silent) toast("无法校验保存位置：" + e.message, 4000);
    return false;
  }
}

async function chooseSaveDir(){
  if(!(window.api && typeof window.api.chooseDownloadDir === "function")){
    toast("浏览器模式请在输入框里粘贴绝对路径", 4000); return;
  }
  try{
    const picked=await window.api.chooseDownloadDir(($("saveDirInput") && $("saveDirInput").value) || "");
    if(picked){ $("saveDirInput").value=picked; await checkSaveDir(); }
  }catch(e){ toast("打开文件夹选择框失败：" + e.message, 5000); }
}

async function confirmSaveOnly(){
  const raw=(($("saveUrlInput") && $("saveUrlInput").value) || "").trim();
  const url=extractUrl(raw) || raw;
  if(!url || !/^https?:\/\//i.test(url)){ toast("请输入视频链接（可直接粘贴整段分享文案）"); return; }
  if(!(await checkSaveDir(true))){ toast("保存位置不可用，请先修改文件夹"); return; }
  const dir=(($("saveDirInput") && $("saveDirInput").value) || "").trim();
  const browser=(($("saveCookie") && $("saveCookie").value) || "");
  try{ localStorage.setItem("dlCookieSource", browser); localStorage.setItem(SAVE_DIR_KEY, dir); }catch(e){}
  closeSaveOnly();
  saveOnlyFromUrl(url, browser, dir);
}

async function saveOnlyFromUrl(url, browser, dir){
  showDlProg("正在解析链接…");
  let j;
  try{
    const r=await fetch(apiUrl("/api/download"), {
      method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }),
      body: JSON.stringify({ url, browser: browser || "", mode:"save", dir }),
    });
    const ct=r.headers.get("content-type") || "";
    if(ct.indexOf("json") < 0) throw new Error(isNativeApp() ? "未连接到电脑：点右上角设置 → 「自动寻找电脑」" : "服务返回异常");
    j=await r.json();
    if(!r.ok) throw new Error(j.error || ("HTTP " + r.status));
    if(j.mode !== "save") throw new Error("服务端未进入仅下载模式，请重启程序后重试");
  }catch(e){ hideDlProg(); toast("无法开始下载：" + e.message, 5000); return; }
  setDlProg("准备保存到：" + (j.dir || dir), 2);
  const s=await pollDownload(j.job);
  if(s.status==="error"){ hideDlProg(); toast("下载失败：" + (s.error || "未知错误"), 6000); return; }
  hideDlProg();
  /* 这里刻意不 fetch /media、不 addDocFromMedia、不抽关键帧、不创建转写任务 */
  try{ localStorage.setItem(SAVE_DIR_KEY, s.dir || dir); }catch(e){}
  showSaveDone(s.savedName || "视频", s.savedPath || s.dir || dir);
}

function showSaveDone(name, fullPath){
  if($("saveDoneName")) $("saveDoneName").textContent=name;
  if($("saveDonePath")) $("saveDonePath").textContent=fullPath;
  const m=$("maskSaveDone"); if(m) m.classList.remove("hidden");
}
function closeSaveDone(){ const m=$("maskSaveDone"); if(m) m.classList.add("hidden"); }
async function copySavePath(){
  const el=$("saveDonePath"); const t=(el && el.textContent) || "";
  if(!t) return;
  try{ await navigator.clipboard.writeText(t); toast("路径已复制"); return; }catch(e){}
  try{
    const r=document.createRange(); r.selectNodeContents(el);
    const sel=window.getSelection(); sel.removeAllRanges(); sel.addRange(r);
    document.execCommand("copy"); toast("路径已复制");
  }catch(e){ toast("复制失败，请手动选中路径复制"); }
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
  /* getCfg() 总会回退到本地大模型默认配置，「未配置」分支不可达，已移除 */
  await runRealTranscribe(file, doc, getCfg());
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
  /* 原生插件拿本机 IP。带超时竞速：插件卡死/未注册时也能继续走扫描兜底 */
  return new Promise((resolve) => {
    let done = false;
    const finish = (ips) => { if(done) return; done = true; resolve(ips); };
    setTimeout(() => finish([]), 1500);
    const ni = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.NetInfo;
    if (!ni) { finish([]); return; }
    try {
      Promise.resolve(ni.getIPs()).then(r => finish((r && r.ips) || [])).catch(() => finish([]));
    } catch(e){ finish([]); }
  });
}
/* XHR 兜底探测：WebView 对 fetch 有限制时用它，避免扫描一个都打不通 */
function probeServer(url, timeoutMs){
  const ms = timeoutMs || 700;
  let ctl = null;
  try { ctl = new AbortController(); } catch(e){}
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if(done) return; done = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => { try { if (ctl) ctl.abort(); } catch(e){} finish(null); }, ms);
    const onJson = (j) => finish(j && j.app === "ai-tingji-video" && j.lan ? j : null);
    try {
      fetch(url + "/api/lan/info", ctl ? { signal: ctl.signal } : undefined)
        .then(r => (r.ok ? r.json() : null)).then(onJson)
        .catch(() => xhrProbe(url, ms, onJson));
    } catch(e){ xhrProbe(url, ms, onJson); }
  });
}
function xhrProbe(url, ms, onJson){
  try {
    const x = new XMLHttpRequest();
    x.open("GET", url + "/api/lan/info", true);
    x.timeout = ms;
    x.onload = () => {
      let j = null;
      try { j = JSON.parse(x.responseText || "null"); } catch(e){}
      onJson(j);
    };
    x.onerror = () => onJson(null);
    x.ontimeout = () => onJson(null);
    x.onabort = () => onJson(null);
    x.send();
  } catch(e){ onJson(null); }
}
/* 连接日志：手机端自动发现全程留痕，设置页可见，定位问题不再靠猜 */
let scanLogLines = [];
try { scanLogLines = JSON.parse(localStorage.getItem("aiScanLog") || "[]"); if(!Array.isArray(scanLogLines)) scanLogLines = []; } catch(e){ scanLogLines = []; }
function pushScanLog(line){
  const t = new Date();
  const ts = String(t.getHours()).padStart(2,"0") + ":" + String(t.getMinutes()).padStart(2,"0") + ":" + String(t.getSeconds()).padStart(2,"0");
  scanLogLines.push(ts + " " + line);
  if(scanLogLines.length > 60) scanLogLines = scanLogLines.slice(-60);
  try { localStorage.setItem("aiScanLog", JSON.stringify(scanLogLines)); } catch(e){}
  const el = $("srvScanLog");
  if(el) el.textContent = scanLogLines.join("\n");
}
async function autoDiscoverServer(){
  if(!isNativeApp()) return null;
  const ips = await getDeviceIPs();
  const subnets = new Set();
  ips.forEach(ip => {
    const p = ip.split(".");
    if(p.length === 4) subnets.add(p[0] + "." + p[1] + "." + p[2]);
  });
  /* 拿不到手机 IP（插件卡死/无权限）时，改为扫描常见家庭网段兜底，不轻易放弃 */
  if(!subnets.size){
    pushScanLog("未能获取手机 IP，改为扫描常见网段（192.168.x / 10.0.0.x）");
    ["192.168.1", "192.168.0", "192.168.3", "10.0.0"].forEach(s => subnets.add(s));
  } else {
    pushScanLog("手机IP：" + ips.join("、"));
  }
  const self = new Set(ips);
  const candidates = [];
  subnets.forEach(s => {
    for(let i = 1; i < 255; i++){
      const ip = s + "." + i;
      if(!self.has(ip)) candidates.push("http://" + ip + ":3210");
    }
  });
  pushScanLog("扫描网段：" + Array.from(subnets).join("、") + "，共 " + candidates.length + " 个地址");
  const DEADLINE = Date.now() + 25000;   /* 整体截止：即使极端情况也不无限等 */
  const BATCH = 32;
  for(let i = 0; i < candidates.length; i += BATCH){
    if(Date.now() > DEADLINE) { pushScanLog("扫描超时截止"); break; }
    const batch = candidates.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(u => probeServer(u, 900)));
    pushScanLog("已探测 " + Math.min(i + BATCH, candidates.length) + " / " + candidates.length);
    for(let j = 0; j < results.length; j++){
      if(results[j]){
        pushScanLog("找到电脑：" + batch[j]);
        return { url: batch[j], info: results[j] };
      }
    }
  }
  pushScanLog("扫描完成，未发现电脑");
  return null;
}
/* 手机连接入口：先验已存地址（含出门时存的 Tailscale），失败则扫描当前网段 */
async function connectToServer(verbose){
  if(!isNativeApp()){ pushScanLog("非App原生环境，无法自动寻找（此页面在浏览器里打开）"); return false; }
  pushScanLog("开始连接电脑…");
  const saved = getServerAddr();
  if(saved){
    pushScanLog("验证已保存地址 " + saved + " …");
    const info = await probeServer(saved, 2500);
    if(info){ pushScanLog("已连接：" + saved); if(verbose) toast("已连接电脑：" + saved); await rememberServer(saved, info); return true; }
    pushScanLog("已保存地址无响应，继续寻找");
  }
  const savedTS = [];
  try { (JSON.parse(localStorage.getItem("aiServerTS") || "[]")).forEach(u => savedTS.push(u)); } catch(e){}
  for(const u of savedTS){
    if(u === saved) continue;
    pushScanLog("尝试 Tailscale 地址 " + u + " …");
    const info = await probeServer(u, 2500);
    if(info){
      try { localStorage.setItem("aiServerAddr", u); } catch(e){}
      pushScanLog("已通过 Tailscale 连接：" + u);
      if(verbose) toast("已通过 Tailscale 连接电脑：" + u);
      await rememberServer(u, info);
      return true;
    }
    pushScanLog("Tailscale 地址无响应");
  }
  if(verbose) toast("正在寻找电脑（约10秒，请稍候）…", 15000);
  pushScanLog("开始扫描当前 Wi-Fi 网段…");
  const found = await autoDiscoverServer();
  if(!found){
    if(verbose) toast("未找到电脑：请确认手机和电脑连着同一个 Wi-Fi，且电脑已打开 AI带你看视频。也可在设置里手动填 http://192.168.3.10:3210", 12000);
    return false;
  }
  try { localStorage.setItem("aiServerAddr", found.url); } catch(e){}
  await rememberServer(found.url, found.info);
  pushScanLog("连接成功：" + found.url);
  toast("已自动连接电脑：" + found.url, 5000);
  return true;
}
async function rememberServer(url, info){
  if(!info || !Array.isArray(info.tailscaleIPs)) return;
  const ts = info.tailscaleIPs.map(ip => "http://" + ip + ":" + (info.port || 3210));
  try { localStorage.setItem("aiServerTS", JSON.stringify(ts)); } catch(e){}
}
/* 手机端：检测剪贴板里是否有本 App 的配对二维码（aitj://addr?t=token），自动填入 */
async function applyQrFromClipboard(){
  if(!isNativeApp()) return false;
  try {
    const clip = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.Clipboard;
    if(!clip) return false;
    const r = await Promise.resolve(clip.read()).catch(() => null);
    const txt = (r && (r.value || r.text)) || "";
    const m = String(txt).match(/^aitj:\/\/([^?]+)\?t=(.+)$/);
    if(!m) return false;
    const addr = "http://" + m[1];
    const token = decodeURIComponent(m[2] || "");
    try { localStorage.setItem("aiServerAddr", addr); localStorage.setItem("aiProxyToken", token); } catch(e){}
    pushScanLog("扫码填入：" + addr + "（令牌已保存）");
    toast("已扫码填入服务器地址和令牌", 3000);
    /* 立即测试连接 */
    setTimeout(() => { const ok = connectToServer(true); }, 300);
    return true;
  } catch(e){ return false; }
}
/* 手机端扫码配对：用系统相机拍照，再用 jsQR 本地识别，不依赖 Google 服务 */
async function scanQrAndConnect(){
  if(!isNativeApp()){ toast("仅手机 App 支持扫码配对"); return; }
  pushScanLog("打开相机拍照…");
  try {
    /* 调起系统相机拍照 */
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.capture = "environment";   /* 后置摄像头 */
    input.style.display = "none";
    document.body.appendChild(input);
    const file = await new Promise((resolve) => {
      input.onchange = () => resolve(input.files[0] || null);
      input.click();
      setTimeout(() => resolve(null), 30000);   /* 30秒超时 */
    });
    document.body.removeChild(input);
    if(!file){ pushScanLog("拍照取消或超时"); return; }
    pushScanLog("照片已拍，正在识别二维码…");
    /* 读照片为 ImageData，交给 jsQR 识别 */
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = (typeof window.jsQR !== "undefined") ? window.jsQR(imageData.data, imageData.width, imageData.height) : null;
    if(!code){ pushScanLog("照片里没有识别到二维码"); toast("没识别到二维码，请对准电脑屏幕再拍一次", 5000); return; }
    const content = code.data;
    const m = String(content).match(/^aitj:\/\/([^?]+)\?t=(.+)$/);
    if(!m){ pushScanLog("二维码内容不是本 App 的配对码"); toast("这不是本 App 的配对二维码，请对准电脑设置页的二维码", 5000); return; }
    const addr = "http://" + m[1];
    const token = decodeURIComponent(m[2] || "");
    try { localStorage.setItem("aiServerAddr", addr); localStorage.setItem("aiProxyToken", token); } catch(e){}
    pushScanLog("扫码成功：" + addr);
    toast("扫码成功，正在连接…", 3000);
    setTimeout(() => { connectToServer(true); }, 300);
  } catch(e){ pushScanLog("扫码失败：" + e.message); toast("扫码失败：" + e.message, 4000); }
}
async function testServerAddr(){
  const addr = ($("cfgServerAddr").value || "").trim().replace(/\/+$/, "");
  if(!/^https?:\/\/.+/i.test(addr)){ toast("请先填写以 http:// 开头的服务器地址"); return; }
  pushScanLog("手动测试 " + addr + " …");
  toast("正在连接 " + addr + " …");
  try {
    const r = await fetch(addr + "/api/watch/config", { headers: apiHeaders() });
    if(!r.ok) throw new Error("HTTP " + r.status);
    try { localStorage.setItem("aiServerAddr", addr); } catch(e){}
    pushScanLog("手动测试成功，已保存：" + addr);
    toast("连接成功，手机可以使用了");
  } catch(e) {
    pushScanLog("手动测试失败：" + e.message);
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
  /* 生成扫码二维码：优先第一个局域网地址（在家场景），手机扫一下自动填入地址和令牌 */
  const qrBox = $("lanQrBox");
  if(qrBox && urls.length){
    const payload = "aitj://" + urls[0].u.replace(/^https?:\/\//, "") + "?t=" + (info.token || "");
    try { qrBox.innerHTML = makeQrSvg(payload); } catch(e){ qrBox.innerHTML = '<div style="font-size:12px;color:#999">二维码生成失败，请手动复制上方地址</div>'; }
  }
  refreshPhoneCache();
}
function fmtBytes(b){
  b = Number(b) || 0;
  return b >= 1073741824 ? (b/1073741824).toFixed(2)+" GB" : (b >= 1048576 ? (b/1048576).toFixed(1)+" MB" : Math.round(b/1024)+" KB");
}
async function refreshPhoneCache(){
  const box = $("phoneCacheBox"); if(!box) return;
  box.textContent = "检测中…";
  let s = null;
  try { const r = await fetch(withToken("/api/phone/cache")); if(r.ok) s = await r.json(); } catch(e){}
  if(!s){ box.innerHTML = '<span style="color:#999">读取失败</span>'; return; }
  box.innerHTML = s.count
    ? ('<b>' + s.count + '</b> 个文件 · 占用 <b>' + fmtBytes(s.bytes) + '</b><br>'
       + '<span style="opacity:.6">手机缓存完成后，电脑这份可以直接清掉；电脑自己导入的不受影响。</span>')
    : '<span style="opacity:.6">暂无手机端下载的文件。</span>';
}
async function clearPhoneCache(){
  if(!window.confirm("清空电脑上的手机端下载文件？\n\n只删手机发起的下载（已缓存在手机上的那些），\n电脑自己导入的视频不会被动到。")) return;
  try {
    const r = await fetch(withToken("/api/phone/cache/clear"), { method:"POST" });
    const j = await r.json().catch(() => ({}));
    if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
    if(!j.removed && j.skipped) toast(j.skipped + " 个文件正在下载/播放或刚下完，暂未删除，请稍后再试");
    else toast("已清空 " + (j.removed||0) + " 个文件，释放 " + fmtBytes(j.bytes) + (j.skipped ? ("；" + j.skipped + " 个在用已跳过") : ""));
  } catch(e){ toast("清理失败：" + e.message); }
  refreshPhoneCache();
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
  const slog = $("srvScanLog");
  if(slog) slog.textContent = scanLogLines.length ? scanLogLines.join("\n") : "（连接日志：点「自动寻找电脑」后这里会逐步显示过程和结果）";
  loadLanInfo();
  loadWatchConfig();
  loadAiSettings();
  loadDlProxy();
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
/* ---------- AI 能力配置：Key 只存电脑，永不下发手机 ---------- */
let _aiStatus = null, _aiStatusKnown = false;
async function aiStatus(force){
  if(_aiStatus && !force) return _aiStatus;
  try {
    const r = await fetch(withToken("/api/ai/status"));
    if(r.ok){ _aiStatus = await r.json(); _aiStatusKnown = true; applyAiBadge(_aiStatus); }
  } catch(e){ applyAiBadge(null); }
  return _aiStatus || { enabled:false };
}
/* AI 问答区的标签只显示服务端返回的真实模型名；未配置 / 服务不可达时如实说明 */
function applyAiBadge(st){
  const b = $("qaModelBadge"); if(!b) return;
  b.classList.add("local");
  if(!st){ b.textContent = "AI 服务未连接"; return; }
  if(st.enabled){ b.textContent = st.model || "已配置大模型"; b.classList.remove("local"); }
  else b.textContent = "本地关键词检索";
}
/* 版本号以 package.json 为单一事实来源，不再在页面里硬编码 */
async function loadAppVersion(){
  const el = $("appVersionText"); if(!el) return;
  try {
    const r = await fetch(apiUrl("/api/version"), { headers: apiHeaders() });
    const j = await r.json().catch(() => ({}));
    el.textContent = r.ok && j.version ? ("App 版本 v" + j.version) : "App 版本未知";
  } catch(e){ el.textContent = "App 版本未知（服务未连接）"; }
}
async function loadAiSettings(){
  const row = $("aiCfgRow"); if(!row) return;
  const st = await aiStatus(true);
  if($("aiBase")) $("aiBase").value = st.base || "";
  if($("aiModel")) $("aiModel").value = st.model || "";
  if($("aiKey")){ $("aiKey").value = ""; $("aiKey").placeholder = st.hasKey ? "已保存（留空表示不修改）" : "API Key"; }
  const state = $("aiStateText");
  if(state) state.textContent = st.enabled
    ? ("已启用 · " + st.host + " · 本月 " + st.monthTokens + " token" + (st.monthEstCny != null ? (" / 估算 ¥" + st.monthEstCny) : ""))
    : "未启用（三端使用本地词频摘要）";
  const hint = $("aiHint");
  if(hint) hint.innerHTML = st.envOverridden
    ? "⚠ 检测到环境变量已设置大模型地址或 Key，环境变量优先于这里保存的内容。"
    : "保存后即刻生效，无需重启。Key 只写进电脑本机的 <code>.llm-config.json</code>（已被 git 忽略），不会下发到手机。";
}
/* ---------- 下载代理 ----------
   服务端只回掩码后的地址（代理 URL 可能带账号密码），所以这里不回显原文，
   输入框留空表示"不改动"，与 API Key 同一套习惯。 */
async function loadDlProxy(){
  if(!$("proxyCfgRow")) return;
  try {
    const j = await (await fetch(apiUrl("/api/ytdlp/proxy"), { headers: apiHeaders() })).json();
    const t = $("dlProxyText");
    if(t) t.textContent = j.configured
      ? ("当前：" + j.display + (j.fromEnv ? "（来自环境变量，优先于这里保存的值）" : ""))
      : "未配置（直连）";
  } catch(e){ /* 设置页读不到代理状态不该拦住其他设置 */ }
}
async function saveDlProxy(){
  const v = $("dlProxy").value.trim();
  const t = $("dlProxyText");
  if(!v){ if(t) t.textContent = "请输入地址，或用「清除」回到直连"; return; }
  try {
    const r = await fetch(apiUrl("/api/ytdlp/proxy"), {
      method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }), body: JSON.stringify({ proxy: v }),
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
    $("dlProxy").value = "";
    if(t) t.textContent = "已保存：" + j.display;
  } catch(e){ if(t) t.textContent = "保存失败：" + e.message; }
}
async function clearDlProxy(){
  const t = $("dlProxyText");
  try {
    const r = await fetch(apiUrl("/api/ytdlp/proxy"), {
      method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }), body: JSON.stringify({ proxy: "" }),
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
    if(t) t.textContent = "已清除，回到直连";
  } catch(e){ if(t) t.textContent = "清除失败：" + e.message; }
}
async function saveAiConfig(){
  const body = { base: $("aiBase").value.trim(), model: $("aiModel").value.trim(), key: $("aiKey").value.trim() };
  /* 空串不提交：否则单价会被意外清零 */
  const num = (id, key) => { const v = $(id).value.trim(); if(v !== "") body[key] = v; };
  num("aiPriceIn", "priceInCnyPerM"); num("aiPriceOut", "priceOutCnyPerM"); num("aiBudget", "monthlyBudgetCny");
  try {
    const r = await fetch(apiUrl("/api/ai/config"), {
      method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body),
    });
    const j = await r.json().catch(() => ({}));
    if(!r.ok) throw new Error(j.error || ("HTTP " + r.status));
    toast(j.enabled ? "AI 配置已保存并生效" : "已保存，但地址或 Key 未填全，暂不启用");
    await loadAiSettings();
  } catch(e){ toast("保存失败：" + e.message); }
}
async function testAiConfig(){
  const t = $("aiStateText");
  if(t) t.textContent = "测试中…";
  try {
    const r = await fetch(apiUrl("/api/ai/test"), { method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }) });
    const j = await r.json().catch(() => ({}));
    if(!r.ok) throw new Error(j.error || ("HTTP " + r.status));
    if(t) t.textContent = "连接正常 · " + j.ms + "ms · " + j.model;
    toast("测试通过：" + j.sample);
  } catch(e){
    if(t) t.textContent = "测试失败";
    toast("测试失败：" + e.message);
  }
}
function saveSettings(){
  const cfg = { baseURL:$("cfgBase").value.trim(), apiKey:$("cfgKey").value.trim(), model:$("cfgModel").value.trim() };
  localStorage.setItem("asrConfig", JSON.stringify(cfg));
  try { localStorage.setItem("proxyToken", ($("cfgProxyToken").value || "").trim()); } catch(e){}
  try { localStorage.setItem("aiServerAddr", ($("cfgServerAddr") && $("cfgServerAddr").value || "").trim().replace(/\/+$/, "")); } catch(e){}
  refreshGear(); refreshModelChip(); closeSettings();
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

/* ---------- 本机模型状态灯 ----------
   模型服务是独立进程，挂了/没起来/还在加载在网页上原本毫无痕迹，
   用户只能等第一次转写报 500 才知道。状态由服务端 /api/model/status 转述。 */
let modelTimer = null;
function setModelChip(cls, text, title){
  const chip = $("modelChip"); if(!chip) return;
  chip.className = "model-chip " + cls;
  const t = $("modelChipText"); if(t) t.textContent = text;
  chip.title = title || text;
}
async function refreshModelChip(){
  /* 配了云端接口时，本机模型是死是活与转写无关，不该报一条红色告警 */
  const cfg = getCfg();
  if (cfg && cfg.baseURL && !/127\.0\.0\.1|localhost/i.test(cfg.baseURL)) {
    return setModelChip("ok", "云端转写", "转写走已配置的云端接口：" + cfg.baseURL);
  }
  let s = null;
  try {
    const r = await fetch(withToken("/api/model/status"));
    if(r.ok) s = await r.json();
  } catch(e){ /* 代理不可达，落到下面的分支 */ }
  if(!s) return setModelChip("bad", "服务不可达", "网页代理没有响应，请重新双击 START.bat");
  if(!s.reachable) return setModelChip("bad", "模型未启动", "本机模型服务（端口 8000）未运行：转写会失败，可重新双击 START.bat");
  if(s.failed) return setModelChip("bad", "模型加载失败", s.error || s.msg || "模型加载失败");
  if(s.degraded) return setModelChip("bad", "模型推理异常",
    "最近一次转写推理失败（累计 " + (s.failCount || 0) + " 次）：" + (s.error || "未知原因") + "\n重新双击 START.bat 可重启模型服务");
  if(s.ready) return setModelChip("ok", "模型就绪", "本机 MOSS 模型已就绪，导入即可真实转写");
  setModelChip("busy", "模型加载中 " + (s.percent || 0) + "%", s.msg || "模型正在加载");
}
function startModelChip(){
  refreshModelChip();
  if(!modelTimer) modelTimer = setInterval(refreshModelChip, 8000);
}

/* ---------- 电脑端任务条 ----------
   手机把"下载 + 转写"派到电脑上之后，电脑这边原本是个盲盒：显卡跑了二十几分钟，
   屏幕上的列表一动不动。这里轮询 /api/jobs/list，把在跑的、在排队的、刚完成的都摊开。 */
let taskTimer = null, taskOpen = true, taskRows = [];
/* 页面内自己跑的活（小音频直传、服务端不可用时的回退循环、抓关键帧）不在服务端队列里，
   任务条本来看不见。这里补一条本地行；页面一关它就消失——活儿确实随页面一起停了，不算谎报。 */
let pageTask = null;
function markPageTask(label, stage){
  pageTask = { label: String(label || "页面内处理").slice(0, 120), stage: stage || "页面内处理中…",
    percent: 0, startedAt: Date.now() };
  renderTaskBar();
}
function clearPageTask(){ if(!pageTask) return; pageTask = null; renderTaskBar(); }
function pageTaskRows(){
  if(!pageTask) return [];
  return [{ kind: "页面内", id: "page", label: pageTask.label, src: "pc", status: "running",
    stage: pageTask.stage, percent: Math.round(pageTask.percent || 0), step: "", error: null,
    elapsedSec: Math.max(0, Math.round((Date.now() - pageTask.startedAt) / 1000)) }];
}
function fmtElapsed(s){
  s = Math.round(s || 0);
  return s < 60 ? s + " 秒" : Math.floor(s/60) + " 分 " + (s%60) + " 秒";
}
async function pollTasks(){
  let j = null;
  try {
    const r = await fetch(withToken("/api/jobs/list"));
    if(r.ok) j = await r.json();
  } catch(e){ /* 服务重启的一瞬间读不到，下一轮再来 */ }
  if(!j) return;
  /* 结束的任务再留 90 秒，好让人看到"跑完了"而不是凭空消失 */
  taskRows = (j.jobs || []).filter(x =>
    x.status === "running" || x.status === "queued" || x.status === "downloading" || x.status === "probing"
    || x.elapsedSec < 90);
  renderTaskBar();
}
function renderTaskBar(){
  const bar = $("taskBar"); if(!bar) return;
  const all = pageTaskRows().concat(taskRows);
  if(!all.length){ bar.classList.add("hidden"); return; }
  bar.classList.remove("hidden");
  const run = all.filter(x => x.status === "running" || x.status === "downloading");
  const wait = all.filter(x => x.status === "queued" || x.status === "probing");
  const fromPhone = all.some(x => x.src === "phone");
  $("taskBarSummary").textContent = (run.length || wait.length)
    ? `电脑正在处理 ${run.length + wait.length} 个任务` + (wait.length ? ` · ${wait.length} 个在排队` : "")
    : "电脑任务已完成";
  $("taskBarHint").textContent = fromPhone ? "含手机派来的活" : "";
  $("taskBarDot").className = "taskbar-dot" + ((run.length || wait.length) ? "" : " idle");
  $("taskBarToggle").textContent = taskOpen ? "收起 ▴" : "展开 ▾";
  const list = $("taskBarList");
  list.style.display = taskOpen ? "" : "none";
  list.innerHTML = all.map(x => {
    const bad = x.status === "error";
    const pct = bad ? 100 : Math.max(0, Math.min(100, x.percent || 0));
    return `<div class="task-row${bad ? " bad" : ""}">
      <div class="task-line">
        <span class="task-src ${esc(x.src)}">${x.src === "phone" ? "手机" : "本机"}</span>
        <span class="task-kind">${esc(x.kind)}</span>
        <span class="task-name" title="${esc(x.label)}">${esc(x.label)}</span>
        <span class="task-pct">${bad ? "失败" : (x.status === "done" ? "完成" : pct + "%")}</span>
      </div>
      <span class="task-bar"><i style="width:${pct}%"></i></span>
      <div class="task-meta">${esc(x.error || x.stage || "")} · 已用 ${fmtElapsed(x.elapsedSec)}</div>
    </div>`;
  }).join("");
}
function toggleTaskBar(){ taskOpen = !taskOpen; renderTaskBar(); }
function startTaskBar(){
  pollTasks();
  if(!taskTimer) taskTimer = setInterval(pollTasks, 2500);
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
    addDocFromMedia(file, { name, isVideo, desc:"📥 自动导入 · AI 转写中…", serverMedia: url });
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
let procStartTime = 0, procTimer = null, procShownPct = 0;
function showProcessingUI(stepText, hintHTML){
  procStartTime = Date.now();
  procShownPct = 0;
  $("pane-transcript").innerHTML = `<div class="processing">
    <div class="proc-spinner"></div>
    <div class="proc-step" id="procStep">${stepText}</div>
    <div id="procBar" style="display:none;margin:16px auto 0;width:280px;max-width:80vw">
      <div style="height:8px;background:#eef0f3;border-radius:6px;overflow:hidden"><i id="procBarFill" style="display:block;height:100%;width:0%;background:linear-gradient(90deg,#0089ff,#37b24d);transition:width .5s ease"></i></div>
      <div id="procPct" style="margin-top:8px;font-size:12px;color:#0089ff;font-variant-numeric:tabular-nums">0%</div>
    </div>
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
/* 服务端已经把段内耗时插值算好了，这里只做单调显示 */
function setProcPct(p){
  if(typeof p !== "number") return;
  procShownPct = Math.max(procShownPct, Math.min(100, p));
  if(pageTask){ pageTask.percent = procShownPct; renderTaskBar(); }
  const w = $("procBar"); if(!w) return;
  w.style.display = "block";
  const f = $("procBarFill"); if(f) f.style.width = procShownPct + "%";
  const t = $("procPct"); if(t) t.textContent = procShownPct + "%";
}
function stopProcTimer(){
  clearInterval(procTimer);
  const el = $("procElapsed"); if(el) el.remove();
  /* 四条收尾路径（完成 / 中止 / 失败 / 未配置）都会经过这里，
     页面内那一行任务也就跟着撤掉，不会留一条永远在跑的假任务 */
  clearPageTask();
}
function setProcStep(txt, hint){
  const s = $("procStep"); if(s) s.textContent = txt;
  const h = document.querySelector("#pane-transcript .proc-hint"); if(h && hint) h.innerHTML = hint;
  if(pageTask && txt){ pageTask.stage = txt; renderTaskBar(); }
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
  markPageTask(doc.name || file.name, "浏览器内提取音轨…");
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
async function createServerJob(doc, media, cfg, file){
  const r = await fetch(apiUrl("/api/jobs/transcribe"), {
    method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ media, config: cfg, title: doc.name || file.name }),
  });
  const j = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error || ("创建任务失败 HTTP " + r.status));
  return j.job;
}
async function runServerJob(doc, file, cfg){
  clearPageTask();          /* 交给服务端跑，任务条用服务端那一行，别重复显示 */
  let jobId = null;
  /* 链接 / 监听目录导入：文件本来就在服务端磁盘上，直接用 /media/<key> 提交任务，
     省掉「浏览器 Blob → /api/upload → 再落一份磁盘」的整段回传（对齐 Android 原生版）。 */
  if(doc.serverMedia){
    try { jobId = await createServerJob(doc, doc.serverMedia, cfg, file); }
    catch(e){ toast("服务端媒体登记已失效，改用本地副本提交…"); }
  }
  if(!jobId){
    const key = await uploadForJob(file);   /* 本地选文件，或媒体 key 过期时的回退 */
    jobId = await createServerJob(doc, key, cfg, file);
  }
  doc.jobId = jobId;
  await saveDoc(doc);       /* jobId 落盘，刷新后可恢复任务 */
  for(;;){
    const resp = await fetch(withToken("/api/jobs/status?job=" + encodeURIComponent(jobId)));
    const st = await resp.json().catch(()=>({}));
    /* 任务表是进程内的：电脑重启后服务端回 404，原来会一直空转轮询，这里明确报错 */
    if(!resp.ok) throw new Error(st.error || "服务端任务已丢失（电脑可能已重启）");
    if(st.status === "done") return st.result;
    if(st.status === "error") throw new Error(st.error || "服务端转写失败");
    setProcStep(st.stage || "服务端转写中…",
      "服务端异步处理 · " + (st.total ? "已转写 " + st.done + "/" + st.total + " 段" : "正在准备音频…")
      + "<br>任务在服务端执行，切换页面或最小化不会中断");
    setProcPct(st.percent);
    if(transcribeAbort){
      try { await fetch(apiUrl("/api/jobs/cancel"), { method:"POST", headers: apiHeaders({"Content-Type":"application/json"}), body: JSON.stringify({ job: jobId }) }); } catch(e){}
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
      markPageTask(file.name, "音频直传转写…");
      setProcStep("正在上传音频…", "通过本地代理转发，Key 不经过外部页面");
      const dataBase64 = await fileToBase64(file);
      setProcStep("AI 转写中（真实调用）…",
        `模型：<b>${esc(cfg.model||"whisper-1")}</b> · 端点：${esc(cfg.baseURL)}<br>时长越长转写越久，请勿关闭页面`);
      const j = await callTranscribe(cfg, file.name, file.type, dataBase64);
      doc.realResult = { text:j.text||"", segments:j.segments||null };
    }
    curTranscript = transcriptFromAPI(doc.realResult, doc.dur);
    renderSpeakerTrack();
    doc.jobLost = false;   /* 本轮已成功转写，清掉重启恢复时的中断标记 */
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
        markPageTask(file.name, "改走音频直传…");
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
  if(!curDoc.mediaBlob){
    toast("原媒体已清理，无法继续转写，请重新导入该文件");
    return;
  }
  curDoc.jobLost = false;   /* 用户主动重试，清掉中断标记 */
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
  addQA("ai", "本篇为真实转写结果 ✓ 可以问我总结要点、查找原文内容。");
  toast("真实转写完成 ✓");
  genMinutes();     /* 配了大模型就顺手生成纪要；没配则安静地留本地简版 */
}

/* ============ 重启恢复：把服务端任务状态同步回本地记录 ============
   服务端已把任务结果落盘；PC 端以前只存 jobId，刷新后既不查也不显示，
   于是「任务其实跑完了，界面还停在 AI 转写中」。这里补上这一环。 */
const resumedJobs = new Set();
let resumeTicker = null, resumeBusy = false;
function trackJob(doc){
  if(!doc || !doc.jobId || doc.realResult || resumedJobs.has(doc.jobId)) return;
  resumedJobs.add(doc.jobId);
  if(!resumeTicker) resumeTicker = setInterval(pollResumedJobs, 1500);
}
function resumeInterruptedJobs(){
  docs.filter(d => d.jobId && !d.realResult).forEach(trackJob);
  if(resumedJobs.size) pollResumedJobs();   /* 立刻查一次，不必等 1.5 秒 */
}
async function pollResumedJobs(){
  if(resumeBusy) return;
  resumeBusy = true;
  try {
    for(const id of Array.from(resumedJobs)){
      const d = docs.find(x => x.jobId === id);
      if(!d || d.realResult){ resumedJobs.delete(id); continue; }
      try {
        const r = await fetch(withToken("/api/jobs/status?job=" + encodeURIComponent(id)));
        const st = await r.json().catch(()=>({}));
        if(r.ok && st.status === "done" && st.result){
          applyRecoveredResult(d, st.result);
          resumedJobs.delete(id);
        } else if(!r.ok || st.status === "error"){
          markJobLost(d, st.error || "服务端任务已丢失（电脑可能已重启）");
          resumedJobs.delete(id);
        }
      } catch(e){ /* 服务尚未启动：保留在集合里，下次继续查 */ }
    }
  } finally { resumeBusy = false; }
  if(!resumedJobs.size && resumeTicker){ clearInterval(resumeTicker); resumeTicker = null; }
}
function applyRecoveredResult(d, result){
  d.realResult = result;
  d.desc = "真实转写完成 · " + ((result.text||"").slice(0,42)) + "…";
  d.jobLost = false;
  saveDoc(d);
  renderList();
  if(curDoc && curDoc.id === d.id){
    curTranscript = transcriptFromAPI(result, d.dur);
    renderSpeakerTrack();
    renderTranscript(""); renderMinutes();
    toast("已取回上次未同步的转写结果");
  }
}
function markJobLost(d, msg){
  if(d.jobLost) return;
  d.jobLost = true;
  d.jobLostMsg = msg;
  d.desc = "转写未完成 · " + String(msg).slice(0, 40);
  saveDoc(d);
  renderList();
  if(curDoc && curDoc.id === d.id) showJobLostPanel(d);
}
function showJobLostPanel(d){
  stopProcTimer();
  $("pane-transcript").innerHTML = `<div style="text-align:center;color:#8a6d00;padding:60px 0;font-size:14px;line-height:2">
    上次的转写任务未完成<br>
    <span style="font-size:13px;color:#9aa0a8">${esc(d.jobLostMsg || "电脑可能在转写途中重启过")}<br>结果没有保留，也不会填充演示数据</span>
    <div style="margin-top:16px"><button class="btn-record" style="height:36px;padding:0 22px;font-size:13px;width:auto" onclick="retryTranscribe()">重新转写</button></div>
  </div>`;
  renderMinutes();
  $("qaThreads").innerHTML = "";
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
  startModelChip();
  startTaskBar();
  loadWatchConfig();
  aiStatus(true);       /* 刷新 AI 问答区模型标签：真实模型名 / 本地检索 / 服务未连接 */
  loadAppVersion();     /* 版本号取自服务端 package.json */
  resumeInterruptedJobs();  /* 按 jobId 回查服务端：取回已完成结果 / 标记中断任务 */
  /* 手机 App 启动即自动连电脑：先验已存地址/Tailscale，再扫描当前网段；找不到才弹设置 */
  if (isNativeApp()) {
    setTimeout(async () => {
      /* 优先：剪贴板里有配对二维码内容时直接填入，跳过扫描 */
      const fromQr = await applyQrFromClipboard();
      if (fromQr) return;
      const ok = await connectToServer(false);
      if (!ok) { openSettings(); toast("未找到电脑：点「自动寻找电脑」，或确认电脑已运行 AI带你看视频", 7000); }
    }, 600);
  }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => { });
})();
