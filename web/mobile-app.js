/* ============================================================
   AI带你看视频 · 移动端 App 逻辑（mobile.html 专用）
   与桌面版（index.html + app.js）共用：
     · 同一个 IndexedDB（ai-translation-db v3）—— 数据互通
     · 同一个后端 API（web/server.js）
     · 同一个原生缓存桥（mobile-cache.js）
   本文件刻意不依赖 app.js / index.html 的 DOM，独立成壳。
   ============================================================ */
"use strict";

const APP_VERSION = "v2.1";

/* ============ 基础工具 ============ */
const $ = id => document.getElementById(id);
function esc(s){ return String(s||"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;"); }
function hl(kw,text){
  const t = esc(text);
  if(!kw) return t;
  const k = esc(kw);
  return t.split(k).join("<mark>"+k+"</mark>");
}
function fmt(s){ s=Math.floor(s); const h=String(Math.floor(s/3600)).padStart(2,"0"), m=String(Math.floor(s%3600/60)).padStart(2,"0"), sec=String(s%60).padStart(2,"0"); return h+":"+m+":"+sec; }
function fmtShort(s){ s=Math.floor(s); return String(Math.floor(s/60)).padStart(2,"0")+":"+String(s%60).padStart(2,"0"); }
function nowStr(ts){ const d = ts ? new Date(ts) : new Date(), p=n=>String(n).padStart(2,"0"); return d.getFullYear()+"-"+p(d.getMonth()+1)+"-"+p(d.getDate())+" "+p(d.getHours())+":"+p(d.getMinutes()); }
let toastTimer;
function toast(msg, ms){ const t=$("toastEl"); if(!t) return; t.textContent=msg; t.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>t.classList.remove("show"), ms||2400); }
function fmtSize(bytes){ return bytes >= 1073741824 ? (bytes/1073741824).toFixed(2)+" GB" : Math.round(bytes/1048576)+" MB"; }

/* ============ 本地持久化（与桌面版同一 IndexedDB） ============ */
const docs = [];
const DEFAULT_CFG = { baseURL:"http://127.0.0.1:8000/v1", apiKey:"", model:"" };
let _idb = null;
function openIDB(){
  return new Promise((resolve, reject)=>{
    if(_idb){ resolve(_idb); return; }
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
async function saveDoc(doc){
  if(!_idb){ try { await openIDB(); } catch(e){ return; } }
  const blob = doc.mediaBlob || null;
  if(blob && !doc.__mediaSaved){
    await saveMediaBlob(doc.id, blob);
    doc.__mediaSaved = true;
  }
  const lean = Object.assign({}, doc);
  delete lean.mediaBlob; delete lean.__mediaSaved; delete lean.__job;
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

/* ---------- 原媒体存取：Android 用 Filesystem，PWA 用 IndexedDB ---------- */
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
async function purgeAllMedia(){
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
    if(nativeCache && nativeCache.enabled) return fmtSize(await nativeCache.usage());
    if(navigator.storage && navigator.storage.estimate){
      const est = await navigator.storage.estimate();
      if(est && est.usage) return fmtSize(est.usage);
    }
  } catch(e){}
  return "未知";
}
function isNativeApp(){ return !!(window.AITingjiNativeCache && window.AITingjiNativeCache.enabled); }

/* ============ 连接电脑（与桌面版同一套发现逻辑） ============ */
const conn = { ok:false, url:"" };
function getServerAddr(){
  try { return (localStorage.getItem("aiServerAddr") || "").trim().replace(/\/+$/, ""); } catch(e){ return ""; }
}
function apiUrl(u){
  const base = getServerAddr();
  if(!base) return u;
  return base + (String(u).charAt(0) === "/" ? u : "/" + u);
}
/* 令牌：注意扫码配对历史版本曾写到 aiProxyToken，读取时做兼容 */
function getProxyToken(){
  try { return localStorage.getItem("proxyToken") || localStorage.getItem("aiProxyToken") || ""; } catch(e){ return ""; }
}
function apiHeaders(extra){
  const h = Object.assign({}, extra || {});
  const t = getProxyToken();
  if(t) h["x-ai-tingji-token"] = t;
  return h;
}
function withToken(url){
  const t = getProxyToken();
  const full = apiUrl(url);
  if(!t) return full;
  return full + (full.indexOf("?") >= 0 ? "&" : "?") + "token=" + encodeURIComponent(t);
}
/* XHR 兜底探测：部分安卓 WebView 对 fetch+abort 支持不全，会悬挂 */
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
function getDeviceIPs(){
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
  const DEADLINE = Date.now() + 25000;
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
async function rememberServer(url, info){
  if(!info || !Array.isArray(info.tailscaleIPs)) return;
  const ts = info.tailscaleIPs.map(ip => "http://" + ip + ":" + (info.port || 3210));
  try { localStorage.setItem("aiServerTS", JSON.stringify(ts)); } catch(e){}
}
async function connectToServer(verbose){
  if(!isNativeApp()){
    /* PWA/浏览器：同源即电脑本机，或用户已手动填过地址 */
    const addr = getServerAddr();
    if(addr){
      const info = await probeServer(addr, 2500);
      if(info){ conn.ok = true; conn.url = addr; await rememberServer(addr, info); renderConn(); return true; }
    }
    conn.ok = true; conn.url = "本机页面"; renderConn();
    return true;
  }
  pushScanLog("开始连接电脑…");
  const saved = getServerAddr();
  if(saved){
    pushScanLog("验证已保存地址 " + saved + " …");
    const info = await probeServer(saved, 2500);
    if(info){
      conn.ok = true; conn.url = saved; renderConn();
      pushScanLog("已连接：" + saved);
      if(verbose) toast("已连接电脑：" + saved);
      await rememberServer(saved, info);
      return true;
    }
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
      conn.ok = true; conn.url = u; renderConn();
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
    conn.ok = false; conn.url = ""; renderConn();
    if(verbose) toast("未找到电脑：请确认手机和电脑连着同一个 Wi-Fi，且电脑已打开 AI带你看视频", 12000);
    return false;
  }
  try { localStorage.setItem("aiServerAddr", found.url); } catch(e){}
  conn.ok = true; conn.url = found.url; renderConn();
  await rememberServer(found.url, found.info);
  pushScanLog("连接成功：" + found.url);
  toast("已自动连接电脑：" + found.url, 5000);
  return true;
}
let _lastConnOk = null;
function renderConn(){
  /* 刚连上电脑时刷新一次真实 AI 状态，问答框提示才不会一直停在中性文案 */
  if(conn.ok && _lastConnOk !== true) aiStatus(true);
  _lastConnOk = conn.ok;
  const chip = $("connChip");
  if(chip){
    chip.classList.toggle("on", conn.ok);
    chip.classList.toggle("off", !conn.ok);
    chip.innerHTML = conn.ok ? "● <span>" + esc(shortAddr(conn.url)) + "</span>" : "● 未连接";
  }
  const st = $("setConnState");
  if(st){
    st.className = "conn-state " + (conn.ok ? "ok" : "bad");
    st.textContent = conn.ok ? ("已连接 " + (conn.url || "")) : "未连接电脑";
  }
}
function shortAddr(u){ return String(u||"").replace(/^https?:\/\//, ""); }
/* 扫码配对：调系统相机拍照 → jsQR 本地识别（不依赖 Google 服务） */
async function scanQrAndConnect(){
  if(!isNativeApp()){ toast("仅手机 App 支持扫码配对"); return; }
  pushScanLog("打开相机拍照…");
  try {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.capture = "environment";
    input.style.display = "none";
    document.body.appendChild(input);
    const file = await new Promise((resolve) => {
      input.onchange = () => resolve(input.files[0] || null);
      input.click();
      setTimeout(() => resolve(null), 30000);
    });
    document.body.removeChild(input);
    if(!file){ pushScanLog("拍照取消或超时"); return; }
    pushScanLog("照片已拍，正在识别二维码…");
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const code = (typeof window.jsQR !== "undefined") ? window.jsQR(imageData.data, imageData.width, imageData.height) : null;
    if(!code){ pushScanLog("照片里没有识别到二维码"); toast("没识别到二维码，请对准电脑屏幕再拍一次", 5000); return; }
    const m = String(code.data).match(/^aitj:\/\/([^?]+)\?t=(.+)$/);
    if(!m){ pushScanLog("二维码内容不是本 App 的配对码"); toast("这不是本 App 的配对二维码，请对准电脑设置页的二维码", 5000); return; }
    const addr = "http://" + m[1];
    const token = decodeURIComponent(m[2] || "");
    try {
      /* 修复：此前写到 aiProxyToken，而请求头读的是 proxyToken，令牌从未生效 */
      localStorage.setItem("aiServerAddr", addr);
      localStorage.setItem("proxyToken", token);
      localStorage.setItem("aiProxyToken", token);
    } catch(e){}
    pushScanLog("扫码成功：" + addr);
    toast("扫码成功，正在连接…", 3000);
    setTimeout(() => { connectToServer(true); }, 300);
  } catch(e){ pushScanLog("扫码失败：" + e.message); toast("扫码失败：" + e.message, 4000); }
}
/* 剪贴板配对：电脑端复制配对链接后，打开 App 自动识别 */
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
    try {
      localStorage.setItem("aiServerAddr", addr);
      localStorage.setItem("proxyToken", token);
      localStorage.setItem("aiProxyToken", token);
    } catch(e){}
    pushScanLog("扫码填入：" + addr + "（令牌已保存）");
    toast("已填入服务器地址和令牌", 3000);
    setTimeout(() => { connectToServer(true); }, 300);
    return true;
  } catch(e){ return false; }
}
async function testServerAddr(){
  const el = $("cfgServerAddr");
  const addr = ((el && el.value) || "").trim().replace(/\/+$/, "");
  if(!/^https?:\/\/.+/i.test(addr)){ toast("请先填写以 http:// 开头的服务器地址"); return; }
  pushScanLog("手动测试 " + addr + " …");
  toast("正在连接 " + addr + " …");
  try {
    const r = await fetch(addr + "/api/watch/config", { headers: apiHeaders() });
    if(!r.ok) throw new Error("HTTP " + r.status);
    try { localStorage.setItem("aiServerAddr", addr); } catch(e){}
    const info = await probeServer(addr, 2500);
    if(info) await rememberServer(addr, info);
    conn.ok = true; conn.url = addr; renderConn();
    pushScanLog("手动测试成功，已保存：" + addr);
    toast("连接成功，手机可以使用了");
  } catch(e) {
    pushScanLog("手动测试失败：" + e.message);
    toast("连接失败：" + e.message + "，请确认手机与电脑同一网络、电脑已运行 AI带你看视频", 6000);
  }
}

/* ============ 视图路由（hash 路由：安卓返回手势可用） ============ */
const VIEWS = ["home", "detail", "cache", "settings"];
function currentHashView(){
  const h = (location.hash || "").replace(/^#\/?/, "");
  return VIEWS.indexOf(h) >= 0 ? h : "home";
}
function switchView(name){
  if(currentHashView() === name) renderView(name);
  else location.hash = "#/" + name;
}
function renderView(name){
  VIEWS.forEach(v => {
    const el = $("view-" + v);
    if(el) el.classList.toggle("hidden", v !== name);
  });
  const isDetail = name === "detail";
  const nav = $("bottomNav");
  if(nav) nav.classList.toggle("hidden", isDetail);
  document.body.classList.toggle("nav-hidden", isDetail);
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  if(name === "home") renderHome();
  if(name === "cache") renderCache();
  if(name === "settings") refreshSettings();
  if(name === "detail" && !curDoc){
    /* 会话中途刷新页面：恢复最后打开的记录 */
    const lastId = parseInt((function(){ try { return localStorage.getItem("aiLastDoc"); } catch(e){ return ""; } })() || "0", 10);
    if(lastId && findDoc(lastId)){ openDetail(lastId); return; }
    switchView("home");
    return;
  }
  window.scrollTo(0, 0);
}
window.addEventListener("hashchange", () => renderView(currentHashView()));
function gotoSettings(){ switchView("settings"); }
function gotoCache(){ switchView("cache"); }

/* ============ 首页：记录列表 ============ */
function docStatus(d){
  if(d.realResult) return { cls:"st-ok", label:"转写完成" };
  if(d.jobId){
    if(d.__jobLost) return { cls:"st-err", label:"任务中断，请重新导入" };
    const st = d.__job;
    if(st && st.status === "running"){
      const seg = (st.done != null && st.total) ? " · " + st.done + "/" + st.total + " 段" : "";
      return { cls:"st-run", label:(st.stage || "转写中") + seg, pct: st.percent };
    }
    if(st && st.status === "queued") return { cls:"st-queue", label: st.stage || "排队中…" };
    return { cls:"st-run", label:"转写中…" };
  }
  if(d.segCache && Object.keys(d.segCache).length) return { cls:"st-warn", label:"转写中断 · 已完成 " + Object.keys(d.segCache).length + " 段" };
  if((d.desc || "").indexOf("转写失败") >= 0) return { cls:"st-err", label:"转写失败" };
  if((d.desc || "").indexOf("AI 转写中") >= 0) return { cls:"st-run", label:"准备中…" };
  return { cls:"st-queue", label:"已导入" };
}
function thumbHTML(d){
  if(d.frames && d.frames.length && d.frames[0].src) return '<img src="' + d.frames[0].src + '" alt="">';
  return d.isVideo ? "🎬" : "🎵";
}
function renderHome(){
  const box = $("homeList");
  if(!box) return;
  const kw = (($("homeSearch") && $("homeSearch").value) || "").trim();
  const rows = docs.filter(d => {
    if(kw && !((d.name || "") + (d.desc || "") + ((d.realResult && d.realResult.text) || "")).includes(kw)) return false;
    return true;
  }).sort((a, b) => (b.id || 0) - (a.id || 0));
  if(!rows.length){
    box.innerHTML = kw
      ? '<div class="empty"><div class="big">🔍</div>没有找到与「' + esc(kw) + '」相关的记录</div>'
      : '<div class="empty"><div class="big">📺</div><b>还没有记录</b><br>点右下角 <b>＋</b> 粘贴视频链接<br>电脑会自动下载并转写，完成后在这里播放</div>';
    return;
  }
  box.innerHTML = rows.map(d => {
    const s = docStatus(d);
    const pct = (typeof s.pct === "number")
      ? '<span class="bar"><div style="width:' + Math.max(3, Math.min(100, s.pct)) + '%"></div></span>'
      : "";
    return '<div class="doc-card" onclick="openDetail(' + d.id + ')">' +
      '<div class="doc-thumb">' + thumbHTML(d) + '</div>' +
      '<div class="doc-main">' +
        '<div class="doc-name">' + hl(kw, d.name) + '</div>' +
        '<div class="doc-status ' + s.cls + '">' + esc(s.label) + pct + '</div>' +
        '<div class="doc-meta">' + esc(String(d.time || "").replace(/^\d{4}-/, "")) + " · " + fmtShort(d.dur || 0) + " · " + esc(d.size || "") + '</div>' +
      '</div>' +
      '<button class="doc-more" onclick="event.stopPropagation();openDocActions(' + d.id + ')" aria-label="更多操作">' +
        '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>' +
      '</button></div>';
  }).join("");
}
if($("homeSearch")) $("homeSearch").addEventListener("input", renderHome);

/* ============ 操作菜单（底部弹窗） ============ */
function openActionSheet(title, items){
  const sheet = $("sheetActions");
  if(!sheet) return;
  sheet.innerHTML = '<div class="sheet-grab"></div><div class="sheet-title">' + esc(title) + '</div>' +
    items.map((it, i) =>
      '<button class="act-item ' + (it.danger ? "danger" : "") + '" data-i="' + i + '"><span class="ic">' + (it.icon || "•") + '</span>' + esc(it.label) + '</button>'
    ).join("") +
    '<button class="act-item" data-i="-1">取消</button>';
  sheet.querySelectorAll(".act-item").forEach(btn => {
    btn.addEventListener("click", () => {
      const i = parseInt(btn.dataset.i, 10);
      closeActionSheet();
      if(i >= 0 && items[i] && items[i].fn) setTimeout(items[i].fn, 60);
    });
  });
  $("maskActions").classList.remove("hidden");
}
function closeActionSheet(){ const m = $("maskActions"); if(m) m.classList.add("hidden"); }
function findDoc(id){ return docs.find(d => d.id === id) || null; }
function openDocActions(id){
  const d = findDoc(id);
  if(!d) return;
  const items = [
    { icon:"▶", label:"打开", fn:()=>openDetail(id) },
  ];
  if(d.hasMedia) items.push({ icon:"⤫", label:"删除手机视频缓存（保留转写）", fn:()=>clearMediaCache(id) });
  items.push({ icon:"🗑", label:"删除记录", danger:true, fn:()=>deleteRecord(id) });
  openActionSheet(d.name || "记录", items);
}
function openDetailActions(){
  if(!curDoc) return;
  const items = [];
  if(curDoc.hasMedia) items.push({ icon:"⤫", label:"删除手机视频缓存（保留转写）", fn:()=>clearMediaCache(curDoc.id) });
  items.push({ icon:"🗑", label:"删除记录", danger:true, fn:()=>deleteRecord(curDoc.id) });
  openActionSheet(curDoc.name || "记录", items);
}
async function clearMediaCache(id){
  const d = findDoc(id);
  if(!d || !d.hasMedia){ toast("该记录没有视频缓存"); return; }
  if(!confirm("删除这个视频的手机缓存？\n转写文本和关键帧会保留，电脑端不受影响。")) return;
  await deleteMediaBlob(d.id);
  if(d.mediaUrl){ try { URL.revokeObjectURL(d.mediaUrl); } catch(e){} }
  d.mediaUrl = null; d.mediaBlob = null; d.hasMedia = false; d.__mediaSaved = false;
  await saveDoc(d);
  if(curDoc && curDoc.id === d.id){ curDoc.mediaUrl = null; curDoc.mediaBlob = null; curDoc.hasMedia = false; setupMedia(); }
  renderHome(); renderCache();
  toast("已删除手机缓存，转写内容保留");
}
async function deleteRecord(id){
  const d = findDoc(id);
  if(!d) return;
  if(!confirm("确定删除「" + (d.name || "") + "」？\n转写记录（含手机缓存）将永久删除，电脑端不受影响。")) return;
  if(d.mediaUrl){ try { URL.revokeObjectURL(d.mediaUrl); } catch(e){} }
  await deleteDoc(d.id);
  await deleteMediaBlob(d.id);
  const idx = docs.findIndex(x => x.id === id);
  if(idx >= 0) docs.splice(idx, 1);
  if(curDoc && curDoc.id === id){ curDoc = null; location.replace("#/home"); renderView("home"); }
  renderHome(); renderCache();
  toast("已删除记录");
}

/* ============ 从链接导入（底部弹窗 + 下载进度） ============ */
function extractUrl(t){
  const m = (t || "").match(/https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/);
  return m ? m[0] : "";
}
function onUrlInput(){
  const el = $("urlInput"); if(!el) return;
  const raw = el.value;
  if(raw === (el.__shownUrl || "")) return;
  const u = extractUrl(raw);
  if(u && u !== raw.trim()){
    el.value = u; el.__shownUrl = u;
    toast("已识别链接");
  }
}
function openAddSheet(){
  $("urlInput").value = ""; $("urlInput").__shownUrl = "";
  try { $("urlCookie").value = localStorage.getItem("dlCookieSource") || ""; } catch(e){}
  $("addProg").classList.add("hidden");
  $("btnSubmitUrl").disabled = false;
  $("maskAdd").classList.remove("hidden");
}
function closeAddSheet(){ $("maskAdd").classList.add("hidden"); }
function setDlProg(text, pct){
  const bar = $("dlBar");
  if(bar){
    bar.classList.toggle("hidden", !text);
    if(text != null) $("dlBarText").textContent = text;
    if(pct != null) $("dlBarFill").style.width = Math.max(0, Math.min(100, pct)) + "%";
  }
  const ap = $("addProg");
  if(ap && !$("maskAdd").classList.contains("hidden")){
    ap.classList.remove("hidden");
    if(text != null) $("addProgText").textContent = text;
    if(pct != null) $("addProgFill").style.width = Math.max(0, Math.min(100, pct)) + "%";
  }
}
function hideDlProg(){
  setDlProg("", null);
  $("addProg").classList.add("hidden");
}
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
          const label = s.stage ? s.stage : (s.title?("下载中："+s.title):"电脑下载中…");
          setDlProg(label+"  "+pct+"%", pct);
        }
        if(s.status==="done" || s.status==="error"){ clearInterval(urlPollTimer); resolve(s); }
      }catch(e){ /* 轮询瞬时失败忽略，下次再试 */ }
    }, 700);
  });
}
async function confirmUrlImport(){
  const raw = $("urlInput").value.trim();
  const url = extractUrl(raw) || raw;
  if(!url || !/^https?:\/\//i.test(url)){ toast("请输入视频链接（可直接粘贴整段分享文案）"); return; }
  const browser = $("urlCookie").value || "";
  try { localStorage.setItem("dlCookieSource", browser); } catch(e){}
  /* 没连上电脑前不发起下载，先自动寻找 */
  if(!conn.ok && !getServerAddr()){
    const ok = await connectToServer(true);
    if(!ok){ closeAddSheet(); switchView("settings"); return; }
  }
  $("btnSubmitUrl").disabled = true;
  importFromUrl(url, browser);
}
async function importFromUrl(url, browser){
  setDlProg("正在解析链接…", 3);
  let jobId;
  try{
    const r = await fetch(apiUrl("/api/download"), { method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }), body: JSON.stringify({ url, browser: browser || "" }) });
    const ct = r.headers.get("content-type") || "";
    if(ct.indexOf("json") < 0) throw new Error("未连接到电脑：请在设置里先连接电脑");
    const j = await r.json();
    if(!r.ok) throw new Error(j.error || ("HTTP "+r.status));
    jobId = j.job;
  }catch(e){ $("btnSubmitUrl").disabled = false; hideDlProg(); toast("解析失败："+e.message, 6000); return; }

  const s = await pollDownload(jobId);
  if(s.status==="error"){ $("btnSubmitUrl").disabled = false; hideDlProg(); toast("下载失败："+(s.error||"未知错误"), 7000); return; }

  setDlProg("下载完成，正在读取…", 100);
  let blob;
  try{
    const fr = await fetch(withToken(s.file));
    if(!fr.ok) throw new Error("HTTP "+fr.status);
    blob = await fr.blob();
  }catch(e){ $("btnSubmitUrl").disabled = false; hideDlProg(); toast("读取视频失败："+e.message, 7000); return; }
  hideDlProg();
  closeAddSheet();

  const filename = (s.title || "在线视频") + ".mp4";
  const file = new File([blob], filename, { type:"video/mp4" });
  toast("下载完成，开始转写…");
  addDocFromMedia(file, { name: filename, isVideo:true, desc:"来自在线链接 · AI 转写中…", serverMedia: s.file });
}

/* ============ 导入入口：建记录 → 抓关键帧 → 转写 ============ */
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
      desc: opts.desc || ("已导入"+(isVideo?"视频":"音频")+" · AI 转写中…"),
      time:nowStr(), dur, size:(file.size/1048576).toFixed(1)+" MB",
      src:"upload", by:"我", me:true, shared:false,
      mediaUrl:url, mediaBlob:file, hasMedia:true, isVideo, realResult:null, frames:null, folderId:null,
      /* 链接导入时文件已在服务端磁盘上：转写直接用 /media/<key>，不再回传同一份文件 */
      serverMedia: opts.serverMedia || null,
    };
    docs.unshift(doc); renderHome();
    saveDoc(doc);
    openDetail(doc.id, true);
    processImported(file, doc);
  };
  probe.onerror = ()=>toast("无法读取该媒体，可能格式不支持");
}

/* ---------- 关键帧抓取（与桌面版相同算法） ---------- */
const CAPTURE_INTERVAL = 10;
const SIMILAR_THRESHOLD = 10;
const MAX_FRAMES = 60;
function grayscaleSignature(ctx){
  const d = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
  const g = [];
  for(let i=0;i<d.length;i+=4) g.push(0.299*d[i] + 0.587*d[i+1] + 0.114*d[i+2]);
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
    const tiny = document.createElement("canvas");
    tiny.width = 32; tiny.height = 18;
    const tinyCtx = tiny.getContext("2d");
    const total = Math.max(1, Math.floor(duration / CAPTURE_INTERVAL));
    const frames = [];
    let prevSig = null;
    for(let i=0;i<total;i++){
      const t = Math.min(duration - 0.2, CAPTURE_INTERVAL*(i+0.5));
      await new Promise(res=>{ video.onseeked = res; video.currentTime = t; });
      try {
        tinyCtx.drawImage(video, 0, 0, tiny.width, tiny.height);
        const sig = grayscaleSignature(tinyCtx);
        if(prevSig && avgDiff(prevSig, sig) < SIMILAR_THRESHOLD){
          if(onProgress) onProgress(i+1, total);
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
      setProcStep("正在抓取视频关键帧…", "在手机本地完成，不消耗流量");
      doc.frames = await captureFrames(doc.mediaUrl, doc.dur, (i,n)=>setProcStep("正在抓取视频关键帧 "+i+"/"+n+"…"));
      saveDoc(doc);
    } catch(e){ doc.frames = null; toast("关键帧抓取失败（"+e.message+"），仅做纯文字转写"); }
  }
  /* getCfg() 总会回退到本地大模型默认配置，「未配置」分支不可达，已移除 */
  await runRealTranscribe(file, doc, getCfg());
}

/* ============ 详情页 ============ */
let curDoc=null, curMedia=null, curSec=0, curPane="transcript";
async function openDetail(id, processing){
  curDoc = findDoc(id);
  if(!curDoc){ switchView("home"); return; }
  try { localStorage.setItem("aiLastDoc", String(id)); } catch(e){}
  if(location.hash.indexOf("detail") < 0) location.hash = "#/detail";
  renderView("detail");
  $("dTitle").textContent = curDoc.name || "—";
  /* 原媒体懒加载 */
  if(curDoc.hasMedia && !curDoc.mediaUrl && !curDoc.mediaBlob){
    const blob = await loadMediaBlob(id);
    if(blob){
      curDoc.mediaBlob = blob;
      curDoc.__mediaSaved = true;
      curDoc.mediaUrl = URL.createObjectURL(blob);
    } else {
      curDoc.hasMedia = false;
    }
  }
  setupMedia();
  renderDetailMeta();
  switchPane(document.querySelector('.seg-btn[data-pane="transcript"]'));
  $("txSearch").value = "";
  $("qaThreads").innerHTML = "";
  addQA("ai", "我是本条记录的 AI 助手，可以帮你总结要点、查找原文（基于转写文本本地检索）。");
  renderTranscript(""); renderMinutes();
  if(processing && !curDoc.realResult){
    showProcessingUI("准备处理…");
  }
  if(processing && curDoc.realResult) renderTranscript("");
}
function backToHome(){
  stopMedia();
  location.replace("#/home");
  renderView("home");
}
function renderDetailMeta(){
  if(!curDoc) return;
  const s = docStatus(curDoc);
  $("dMeta").innerHTML =
    '<span>' + esc(curDoc.time || "") + '</span>' +
    '<span>' + fmtShort(curDoc.dur || 0) + '</span>' +
    '<span>' + esc(curDoc.size || "") + '</span>' +
    '<span class="' + s.cls + '">' + esc(s.label) + '</span>';
}
function stopMedia(){
  if(curMedia){ try { curMedia.pause(); } catch(e){} }
}
function setupMedia(){
  stopMedia(); curMedia = null;
  const wrap = $("playerWrap");
  wrap.innerHTML = "";
  wrap.classList.remove("is-audio");
  if(curDoc && curDoc.mediaUrl){
    const m = document.createElement(curDoc.isVideo ? "video" : "audio");
    m.src = curDoc.mediaUrl;
    m.controls = true;
    m.preload = "metadata";
    m.setAttribute("playsinline", "");
    m.setAttribute("webkit-playsinline", "");
    m.ontimeupdate = ()=>{ curSec = m.currentTime; highlightAt(curSec); };
    wrap.appendChild(m);
    if(!curDoc.isVideo) wrap.classList.add("is-audio");
    curMedia = m;
  } else {
    wrap.innerHTML = '<div class="player-empty"><div class="big">🎬</div>视频未缓存到手机或已清理<br>转写内容仍可正常查看</div>';
  }
}
let lastAutoIdx = -1, autoFollow = true, isProgramScroll = false;
function highlightAt(sec){
  if(!curDoc) return;
  const list = curTranscript();
  let idx = -1;
  list.forEach((seg,i)=>{ if(sec >= seg.t) idx = i; });
  const blocks = document.querySelectorAll("#txList .tx-block");
  blocks.forEach((b,i)=>b.classList.toggle("playing", i === idx && curPane === "transcript"));
  if(idx !== lastAutoIdx && autoFollow && curPane === "transcript"){
    lastAutoIdx = idx;
    const el = document.getElementById("tx-" + idx);
    if(el && el.scrollIntoView){
      isProgramScroll = true;
      el.scrollIntoView({ block:"center", behavior:"smooth" });
      setTimeout(()=>{ isProgramScroll = false; }, 500);
    }
  }
}
function pauseFollow(e){
  if(isProgramScroll) return;
  if(e.target && e.target.closest && e.target.closest(".pane")) autoFollow = false;
}
document.addEventListener("touchmove", pauseFollow, {passive:true});
document.addEventListener("scroll", pauseFollow, {passive:true, capture:true});
function seekTo(t){
  autoFollow = true;
  if(curMedia){
    try { curMedia.currentTime = t; curMedia.play(); } catch(e){}
    return;
  }
  curSec = t;
  toast("已定位至 " + fmtShort(t));
}
function switchPane(el){
  if(!el) return;
  document.querySelectorAll(".seg-btn").forEach(b=>b.classList.remove("active"));
  el.classList.add("active");
  curPane = el.dataset.pane;
  ["transcript","minutes","qa"].forEach(p=>{
    const pane = $("pane-"+p);
    if(pane) pane.classList.toggle("hidden", p !== curPane);
  });
}

/* ---------- 转写渲染 ---------- */
const SPK_COLORS = ["#0089ff","#7b3ff2","#e07b1a","#0aa868","#e5484d","#b840ff","#0090a8","#8a5a00"];
const spkCache = {};
let spkIdx = 0;
function spkInfo(id){
  if(spkCache[id]) return spkCache[id];
  const num = (id||"").replace(/[^0-9]/g,"") || "?";
  spkCache[id] = { name:"说话人"+num, color:SPK_COLORS[spkIdx++ % SPK_COLORS.length] };
  return spkCache[id];
}
function cleanSpeaker(text){
  const m = text.match(/^\s*\[?(S\d{2,3})\]/);
  if(m) return { speaker:m[1], text:text.replace(/^\s*\[?(S\d{2,3})\]/,"").trim() };
  return { speaker:"spk", text:text.trim() };
}
function curTranscript(){
  if(!curDoc) return [];
  return curDoc.__tx || (curDoc.__tx = (curDoc.realResult ? transcriptFromAPI(curDoc.realResult, curDoc.dur) : []));
}
function renderTranscript(kw){
  const list = curTranscript();
  const txList = $("txList");
  if(!txList) return;
  if(!list.length && !(curDoc && curDoc.frames && curDoc.frames.length)){
    txList.innerHTML = '<div class="empty"><div class="big">📝</div>暂无转写内容</div>';
    return;
  }
  const items = [];
  list.forEach(seg=>items.push({ type:"text", t:seg.t, seg }));
  const frames = (curDoc && curDoc.frames) || [];
  frames.forEach(f=>items.push({ type:"frame", t:f.t, f }));
  items.sort((a,b)=>a.t-b.t);
  let lastSpk = null;
  txList.innerHTML = items.map(it=>{
    if(it.type==="frame"){
      return '<div class="frame-card" onclick="seekTo(' + it.f.t + ')">' +
        '<img src="' + it.f.src + '" alt="关键帧">' +
        '<span class="frame-tag">▶ ' + fmtShort(it.f.t) + '</span></div>';
    }
    const seg = it.seg, i = list.indexOf(seg);
    const sp = spkInfo(seg.sp);
    const showSpk = seg.sp !== "spk" && seg.sp !== lastSpk;
    lastSpk = seg.sp;
    return '<div class="tx-block" id="tx-' + i + '" onclick="seekTo(' + seg.t + ')">' +
      '<span class="tx-time">' + fmtShort(seg.t) + '</span>' +
      '<div class="tx-body">' +
        (showSpk ? '<span class="tx-spk" style="color:' + sp.color + '">' + esc(sp.name) + '</span>' : "") +
        '<span class="tx-text">' + hl(kw, seg.text) + '</span>' +
      '</div></div>';
  }).join("");
}
function doHighlight(v){ renderTranscript((v||"").trim()); }

/* ---------- AI 纪要 ---------- */
function splitSents(text){ return (text||"").split(/[。！？!?；;\n]+/).map(s=>s.trim()).filter(s=>s.length>4); }
function extractKeywords(text, n){
  const stop = new Set(["我们","这个","那个","然后","但是","因为","所以","可以","他们","一个","什么","就是","还是","已经","现在","其实","可能","大家","如果","一下","没有","这边","今天","觉得","应该","关于","进行","的话","一些","非常","很多","问题","时候","而且","或者","这样","那样","对于","通过","以及"]);
  const freq = {};
  (text.match(/[\u4e00-\u9fa5]{2,4}/g)||[]).forEach(w=>{ if(!stop.has(w)) freq[w]=(freq[w]||0)+1; });
  return Object.entries(freq).sort((a,b)=>b[1]-a[1]).slice(0,n||8).map(e=>e[0]);
}
/* ---------- AI 纪要（生成在服务端，这里只渲染；本地词频版留作未配置时的兜底）---------- */
let minutesBusy = false, minutesStage = "", _aiStatus = null, _aiStatusKnown = false;
async function aiStatus(force){
  if(_aiStatus && !force) return _aiStatus;
  try {
    const r = await fetch(withToken("/api/ai/status"));
    if(r.ok){ _aiStatus = await r.json(); _aiStatusKnown = true; applyQaPlaceholder(_aiStatus); }
  } catch(e){ applyQaPlaceholder(null); }
  return _aiStatus || { enabled:false };
}
/* 问答框提示随真实 AI 状态变化：配了大模型报模型名，没配就明说是本地检索 */
function applyQaPlaceholder(st){
  const el = $("qaInput"); if(!el) return;
  if(!st){ el.placeholder = "向 AI 提问（AI 服务未连接，暂用本地检索）"; return; }
  el.placeholder = st.enabled
    ? ("向 AI 提问（" + (st.model || "已配置大模型") + "）")
    : "向 AI 提问（本地关键词检索）";
}
function mobileGallery(){
  const frames = (curDoc && curDoc.frames) || [];
  if(!frames.length) return "";
  const rows = frames.map((f, i) => {
    const nextT = (i + 1 < frames.length) ? frames[i + 1].t : (curDoc.dur || 0);
    const brief = curTranscript().filter(s => s.t >= f.t && s.t < nextT).map(s => s.text).slice(0, 3).join(" ");
    return '<div class="gf-row"><div class="gf-img" onclick="seekTo(' + f.t + ')"><img src="' + f.src + '" alt=""><span>' + fmtShort(f.t) + '</span></div>' +
      '<div class="gf-text"><b>' + fmtShort(f.t) + '</b>' + (esc(brief) || "（该时段无语音内容）") + '</div></div>';
  }).join("");
  return '<div class="m-card"><h3>🖼️ 图文时间轴</h3>' + rows + '</div>';
}
function mobileMinutesCard(m){
  return '<div class="m-card"><h3>📋 智能纪要 <span style="font-size:11px;color:#0089ff;background:#e6f2ff;padding:2px 8px;border-radius:6px">AI 生成 · ' + esc(m.model || "") + '</span></h3>' +
    '<div class="m-meta"><span>主题<b>' + esc(m.title || (curDoc && curDoc.name) || "") + '</b></span><span>时长<b>' + fmtShort(curDoc.dur || 0) + '</b></span></div>' +
    '<div class="m-sec"><h4>摘要</h4><p>' + esc(m.summary || "") + '</p></div>' +
    '<div class="m-sec"><h4>要点</h4><p>' + ((m.points || []).map(p => "· " + esc(p)).join("<br>") || "—") + '</p></div>' +
    '<div class="m-sec"><h4>时间轴</h4><p>' + ((m.sections || []).map(s =>
      '<b style="color:#0089ff" onclick="seekTo(' + s.at + ')">' + fmtShort(s.at) + '</b> <b>' + esc(s.heading || "") + '</b> ' + esc(s.text || "")).join("<br>") || "—") + '</p></div>' +
    '<div class="m-sec"><h4>关键词</h4><p>' + ((m.keywords || []).map(k => '<span class="kw-chip"># ' + esc(k) + '</span>').join("") || "—") + '</p></div>' +
    '<div class="m-sec"><p style="font-size:12px;color:#9aa0a8">由大模型基于真实转写生成，可能不准确；点时间轴可跳到原文。' +
      '<button style="color:#0089ff;font-size:12px" onclick="genMinutes(true)">重新生成 ›</button></p></div>' +
  '</div>';
}
function mobileLocalCard(){
  const text = (curDoc.realResult && curDoc.realResult.text) || "";
  const sents = splitSents(text), kws = extractKeywords(text, 10);
  return '<div class="m-card"><h3>📋 内容纪要 <span style="font-size:11px;color:#d97706;background:#fff7e6;padding:2px 8px;border-radius:6px">本地简版</span></h3>' +
    '<div class="m-meta"><span>时长<b>' + fmtShort(curDoc.dur || 0) + '</b></span><span>来源<b>' + (curDoc.isVideo ? "视频" : "音频") + '</b></span></div>' +
    '<div class="m-sec"><h4>摘要</h4><p>' + (sents.slice(0, 4).join("。") || "（内容过短）") + '。</p></div>' +
    '<div class="m-sec"><h4>全文概览</h4><p>共 <b>' + sents.length + '</b> 个句子 · <b>' + text.length + '</b> 字 · <b>' + curTranscript().length + '</b> 段转写</p></div>' +
    '<div class="m-sec"><h4>关键词</h4><p>' + (kws.length ? kws.map(k => '<span class="kw-chip"># ' + esc(k) + '</span>').join("") : "—") + '</p></div>' +
    '<div class="m-sec"><p style="font-size:12px;color:#9aa0a8">这只是本地词频摘要。' +
      (_aiStatus && _aiStatus.enabled
        ? '<button style="color:#0089ff;font-size:12px" onclick="genMinutes(true)">生成 AI 纪要 ›</button>'
        : '需在电脑端「设置 → AI 纪要 / 问答」填好大模型接口后才能生成结构化纪要。') +
    '</p></div>' +
  '</div>';
}
async function pollAiMinutes(job){
  for(;;){
    const s = await (await fetch(withToken("/api/ai/minutes/status?job=" + encodeURIComponent(job)))).json();
    if(s.status === "done") return s.result;
    if(s.status === "error") throw new Error(s.error || "纪要生成失败");
    minutesStage = (s.stage || "生成中…") + " " + (s.percent || 0) + "%";
    renderMinutes();
    await new Promise(r => setTimeout(r, 1200));
  }
}
async function genMinutes(force){
  if(!curDoc || !(curDoc.realResult || {}).text){ toast("还没有转写内容"); return; }
  if(!(await aiStatus()).enabled) return;
  minutesBusy = true; minutesStage = "正在生成纪要…"; renderMinutes();
  try {
    const body = {
      transcript: curDoc.realResult.text,
      segments: (curDoc.realResult.segments || []).map(s => ({ start: s.start, end: s.end, text: s.text })),
      durationSec: curDoc.dur || 0, force: !!force,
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
function renderMinutes(){
  const pane = $("pane-minutes");
  if(!pane) return;
  if(!(curDoc && curDoc.realResult)){
    pane.innerHTML = '<div class="empty"><div class="big">📋</div>转写完成后，这里会生成内容纪要</div>';
    return;
  }
  if(minutesBusy){
    pane.innerHTML = '<div class="m-card" style="text-align:center;padding:34px 16px"><p style="font-weight:600">' + esc(minutesStage) + '</p>' +
      '<p style="font-size:12px;color:#9aa0a8;margin-top:8px">大模型正在通读全文转写，长视频会分多段处理</p></div>';
    return;
  }
  pane.innerHTML = (curDoc.minutes ? mobileMinutesCard(curDoc.minutes) : mobileLocalCard()) + mobileGallery();
  if(!curDoc.minutes && !_aiStatusKnown) aiStatus().then(() => { if(!minutesBusy && curDoc && !curDoc.minutes) renderMinutes(); });
}

/* ---------- AI 问答 ---------- */
function addQA(role,text){
  const d=document.createElement("div"); d.className="qa-msg "+role; d.innerHTML="<span></span>";
  d.firstChild.textContent=text;
  const th=$("qaThreads"); th.appendChild(d); th.scrollTop=99999;
  return d;
}
function aiAnswer(q){
  if(curDoc && curDoc.realResult){
    const sents = splitSents(curDoc.realResult.text);
    /* 判定词表与桌面版对齐：多一个"什么"会把"这是什么意思"误判成要总结 */
    if(q.includes("总结")||q.includes("要点")||q.includes("摘要")||q.includes("讲了什么")){
      return "本篇要点：\n"+sents.slice(0,5).map(s=>"· "+s).join("\n");
    }
    const keys = (q.match(/[\u4e00-\u9fa5]{2,3}/g)||[]).slice(0,5);
    const hits = sents.filter(s=>keys.some(k=>s.includes(k))).slice(0,3);
    if(hits.length) return "根据转写原文找到相关内容：\n"+hits.map(s=>"· "+s).join("\n");
    return "未在转写原文中找到直接相关内容。当前问答为本地关键词检索。";
  }
  return "暂无转写内容。等转写完成后再来提问。";
}
function askAI(preset){
  const q = preset || $("qaInput").value.trim(); if(!q) return;
  if(!preset) $("qaInput").value="";
  addQA("user",q);
  const bubble = addQA("ai","…");
  askViaAI(q, bubble.firstChild);
}
async function askViaAI(q, span){
  const st = await aiStatus();
  if(st.enabled && curDoc && curDoc.realResult){
    try {
      const j = await fetch(apiUrl("/api/ai/ask"), {
        method:"POST", headers: apiHeaders({ "Content-Type":"application/json" }),
        body: JSON.stringify({
          question: q, transcript: curDoc.realResult.text,
          segments: (curDoc.realResult.segments || []).map(s => ({ start: s.start, end: s.end, text: s.text })),
          minutes: curDoc.minutes || null, durationSec: curDoc.dur || 0,
        }),
      }).then(async r => { const x = await r.json().catch(() => ({})); if(!r.ok) throw new Error(x.error || ("HTTP "+r.status)); return x; });
      span.innerHTML = qaHTML(j.answer, j.cites);
      const th = $("qaThreads"); if(th) th.scrollTop = 99999;
      return;
    } catch(e){
      span.textContent = "AI 问答失败：" + e.message + "（下面改用本地检索）\n" + aiAnswer(q);
      return;
    }
  }
  span.textContent = aiAnswer(q);
}
/* 模型输出的 [mm:ss] 引用渲染成可点击跳转；先 esc 再替换 */
/* 同 PC 端：只链接服务端吸附过的时间戳，模型编出来的假时间保持纯文本 */
function qaHTML(text, cites){
  const ok = new Set((cites || []).map(c => Number(c && c.at)).filter(n => isFinite(n)));
  return esc(String(text || "")).replace(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g,
    (m, a, b, c) => {
      const at = c ? (+a * 3600 + +b * 60 + +c) : (+a * 60 + +b);
      if (!ok.has(at)) return m;
      return '<a href="javascript:;" onclick="seekTo(' + at + ')" style="color:#0089ff">[' + m.slice(1, -1) + ']</a>';
    }).replace(/\n/g, "<br>");
}

/* ---------- 处理中 / 失败 / 中止 UI ---------- */
let procStartTime = 0, procTimer = null;
function showProcessingUI(stepText, hintHTML){
  procStartTime = Date.now();
  $("txList").innerHTML = '<div class="processing">' +
    '<div class="proc-spinner"></div>' +
    '<div class="proc-step" id="procStep">' + esc(stepText) + '</div>' +
    '<div class="proc-hint" id="procHint">' + (hintHTML||"服务端异步处理 · 锁屏或切换 App 都不会中断") + '</div>' +
    '<div class="proc-elapsed" id="procElapsed">已用时 0 秒</div>' +
    '<button class="proc-abort" onclick="abortTranscribe()">中止转写</button></div>';
  clearInterval(procTimer);
  procTimer = setInterval(()=>{
    const el = $("procElapsed");
    if(el) el.textContent = "已用时 " + Math.floor((Date.now()-procStartTime)/1000) + " 秒";
    else clearInterval(procTimer);
  }, 1000);
}
function setProcStep(txt, hint){
  const s = $("procStep"); if(s) s.textContent = txt;
  const h = $("procHint"); if(h && hint) h.textContent = hint;
}
function showTranscribeError(msg){
  clearInterval(procTimer);
  const n = curDoc && curDoc.segCache ? Object.keys(curDoc.segCache).length : 0;
  $("txList").innerHTML = '<div class="proc-fail">' +
    '<div class="t">转写失败</div>' +
    '<div class="m">' + esc(msg||"未知错误") + '<br>请确认电脑已打开 AI带你看视频，然后重试' +
      (n ? "（已完成 "+n+" 段，重试会自动跳过）" : "") + '</div>' +
    '<button class="retry" onclick="retryTranscribe()">重试转写</button></div>';
  renderDetailMeta();
}
function showJobLost(){
  clearInterval(procTimer);
  $("txList").innerHTML = '<div class="proc-fail">' +
    '<div class="t">转写任务已中断</div>' +
    '<div class="m">电脑可能重启过，任务状态没有保留。<br>如视频还在手机缓存里，可直接重试转写。</div>' +
    (curDoc && (curDoc.hasMedia || curDoc.mediaBlob) ? '<button class="retry" onclick="retryTranscribe()">重新转写</button>' : "") +
    '</div>';
  renderDetailMeta();
}
let transcribeAbort = false;
function abortTranscribe(){
  transcribeAbort = true;
  setProcStep("正在中止…", "已完成的段落会保留");
  if(curDoc && curDoc.jobId){
    try {
      fetch(apiUrl("/api/jobs/cancel"), { method:"POST", headers: apiHeaders({"Content-Type":"application/json"}), body: JSON.stringify({ job: curDoc.jobId }) });
    } catch(e){}
  }
}
async function retryTranscribe(){
  if(!curDoc) return;
  const cfg = getCfg();
  if(!curDoc.mediaBlob){
    if(curDoc.hasMedia){
      const blob = await loadMediaBlob(curDoc.id);
      if(blob){ curDoc.mediaBlob = blob; curDoc.__mediaSaved = true; if(!curDoc.mediaUrl) curDoc.mediaUrl = URL.createObjectURL(blob); }
    }
  }
  if(!curDoc.mediaBlob){
    toast("原视频已清理，无法继续转写，请重新导入该链接");
    return;
  }
  /* 注意：保留 segCache —— 断点续传靠它跳过已完成的分段 */
  showProcessingUI("继续转写…", "已完成的分段将自动跳过");
  runRealTranscribe(curDoc.mediaBlob, curDoc, cfg);
}

/* ============ 真实转写链路（与桌面版一致：服务端任务优先） ============ */
function getCfg(){
  try {
    const c = JSON.parse(localStorage.getItem("asrConfig")||"null");
    if(c && c.baseURL) return c;
  } catch(e){}
  return DEFAULT_CFG;
}
function fileToBase64(file){
  return new Promise((resolve,reject)=>{
    const r = new FileReader();
    r.onload = ()=>resolve(r.result.split(",")[1]);
    r.onerror = ()=>reject(new Error("读取文件失败"));
    r.readAsDataURL(file);
  });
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
async function extractAudioBuffer(file){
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
const SEG_SEC = 180;
const SEG_MAX_RETRY = 3;
const SEG_RETRY_WAIT = 3000;
const sleep = ms => new Promise(r=>setTimeout(r, ms));

/* 浏览器本地处理（回退路径） */
async function localTranscribe(file, doc, cfg){
  setProcStep("正在提取音轨…", "在手机本地处理，仅上传压缩后的音频");
  const audioBuf = await extractAudioBuffer(file);
  const mono = await resampleTo16kMono(audioBuf);
  const parts = Math.max(1, Math.ceil(mono.duration/SEG_SEC));
  let textAll = "", segsAll = [], anySeg = false;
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
  if(doneCount) setProcStep("继续转写 · 已完成 "+doneCount+"/"+parts+" 段…", "已完成的分段将自动跳过");
  for(let i=0;i<parts;i++){
    if(transcribeAbort) throw new Error("已中止");
    if(cache[i]){ applySeg(cache[i], i*SEG_SEC); continue; }
    setProcStep("AI 转写中 · 第 "+(i+1)+"/"+parts+" 段…", "单段约需 15-30 秒");
    const wav = audioBufferToWav(mono, i*SEG_SEC, (i+1)*SEG_SEC);
    const b64 = await blobToBase64(wav);
    let j = null, lastErr = null;
    for(let a=1; a<=SEG_MAX_RETRY && !transcribeAbort; a++){
      try { j = await callTranscribe(cfg, "part"+(i+1)+".wav", "audio/wav", b64); break; }
      catch(e){
        lastErr = e;
        if(a < SEG_MAX_RETRY){
          setProcStep("第 "+(i+1)+"/"+parts+" 段失败，"+(SEG_RETRY_WAIT/1000*a)+" 秒后重试…", String(e.message||""));
          await sleep(SEG_RETRY_WAIT * a);
        }
      }
    }
    if(!j){
      if(transcribeAbort) throw new Error("已中止");
      throw lastErr || new Error("转写失败");
    }
    cache[i] = { text:j.text||"", segments:j.segments||null };
    saveDoc(doc);
    applySeg(j, i*SEG_SEC);
  }
  delete doc.segCache;
  return { text:textAll.trim(), segments: anySeg ? segsAll : null };
}

/* ---------- 中央任务轮询：所有 jobId 的状态都从这里走 ----------
   好处：App 重启后（转写还在电脑上跑），重新打开记录也能看到进度并自动收结果 */
const jobListeners = new Map();
function onJob(jobId, fn){
  if(!jobListeners.has(jobId)) jobListeners.set(jobId, new Set());
  jobListeners.get(jobId).add(fn);
  return { off(){ const s = jobListeners.get(jobId); if(s) s.delete(fn); } };
}
function notifyJob(jobId, st){
  const s = jobListeners.get(jobId);
  if(s) s.forEach(fn => { try { fn(st); } catch(e){} });
}
let jobTicker = null;
function startJobTicker(){
  if(jobTicker) return;
  jobTicker = setInterval(tickJobs, 1500);
}
let ticking = false;
async function tickJobs(){
  if(ticking) return;
  const ids = [];
  docs.forEach(d => { if(d.jobId && !d.realResult && !d.__jobLost && ids.indexOf(d.jobId) < 0) ids.push(d.jobId); });
  if(!ids.length) return;
  ticking = true;
  try {
    for(const id of ids){
      let st = null;
      let gone = false;
      try {
        const r = await fetch(withToken("/api/jobs/status?job="+encodeURIComponent(id)));
        if(r.status === 404){ gone = true; }
        else st = await r.json();
      } catch(e){ continue; }   /* 网络瞬断：下次再问 */
      if(gone){
        docs.forEach(d => { if(d.jobId === id && !d.realResult && !d.__jobLost){ d.__jobLost = true; saveDoc(d); } });
        notifyJob(id, { status:"gone" });
        continue;
      }
      if(!st) continue;
      docs.forEach(d => { if(d.jobId === id) d.__job = st; });
      if(st.status === "done"){
        docs.forEach(async d => {
          if(d.jobId === id && !d.realResult){
            d.realResult = st.result;
            d.desc = "真实转写完成 · " + ((st.result && st.result.text || "").slice(0, 42)) + "…";
            delete d.__job; delete d.__jobLost;
            await saveDoc(d);
            if(curDoc && curDoc.id === d.id){
              delete d.__tx;
              renderTranscript(""); renderMinutes(); renderDetailMeta();
              genMinutes();
              toast("转写完成 ✓");
            }
          }
        });
      } else if(st.status === "error"){
        docs.forEach(async d => {
          if(d.jobId === id && !d.realResult){
            d.desc = "转写失败";
            await saveDoc(d);
          }
        });
      }
      notifyJob(id, st);
    }
    if(currentHashView() === "home") renderHome();
    if(curDoc) renderDetailMeta();
  } finally { ticking = false; }
}
async function createServerJob(media, cfg){
  const r = await fetch(apiUrl("/api/jobs/transcribe"), {
    method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ media, config: cfg }),
  });
  const j = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(j.error || ("创建任务失败 HTTP " + r.status));
  return j.job;
}
async function runServerJob(doc, file, cfg){
  let jobId = null;
  /* 链接导入：文件已在服务端磁盘上，直接复用 /media/<key>，省掉整段回传上传 */
  if(doc.serverMedia){
    try { jobId = await createServerJob(doc.serverMedia, cfg); }
    catch(e){ toast("服务端媒体登记已失效，改用本地副本提交…"); }
  }
  if(!jobId){
    const key = await uploadForJob(file);
    jobId = await createServerJob(key, cfg);
  }
  doc.jobId = jobId;
  await saveDoc(doc);
  startJobTicker();
  return await new Promise((resolve, reject)=>{
    const sub = onJob(jobId, (st)=>{
      if(st.status === "done"){ sub.off(); resolve(st.result); }
      else if(st.status === "error"){ sub.off(); reject(new Error(st.error || "服务端转写失败")); }
      else if(st.status === "gone"){ sub.off(); reject(new Error("服务端任务已丢失（电脑可能已重启）")); }
      else {
        const pos = st.queued ? "排队中（前面还有任务）" : "服务端转写中";
        setProcStep(st.stage || pos, "服务端异步处理 · " + (st.done != null && st.total ? st.done + "/" + st.total + " 段 · " : "") + "锁屏或切换 App 都不会中断");
      }
    });
  });
}
async function runRealTranscribe(file, doc, cfg){
  const needExtract = doc.isVideo || file.size > 25*1048576;
  transcribeAbort = false;
  try {
    if(needExtract){
      try {
        setProcStep("正在提交到服务端…", "服务端异步转写 · 锁屏或切换 App 都不会中断");
        doc.realResult = await runServerJob(doc, file, cfg);
      } catch(e){
        if(transcribeAbort) throw new Error("已中止");
        toast("服务端转写不可用（" + e.message + "），改用手机本地处理…", 6000);
        doc.realResult = await localTranscribe(file, doc, cfg);
      }
    } else {
      setProcStep("正在上传音频…", "通过电脑代理转发");
      const dataBase64 = await fileToBase64(file);
      setProcStep("AI 转写中…", "时长越长转写越久");
      const j = await callTranscribe(cfg, file.name, file.type, dataBase64);
      doc.realResult = { text:j.text||"", segments:j.segments||null };
    }
    delete doc.__tx;
    doc.desc = "真实转写完成 · " + ((doc.realResult.text||"").slice(0,42)) + "…";
    saveDoc(doc);
    clearInterval(procTimer);
    renderTranscript(""); renderMinutes(); renderDetailMeta(); renderHome();
    genMinutes();
    toast("真实转写完成 ✓");
  } catch(err){
    if(transcribeAbort){
      clearInterval(procTimer);
      const n = doc.segCache ? Object.keys(doc.segCache).length : 0;
      $("txList").innerHTML = '<div class="proc-fail proc-aborted">' +
        '<div class="t">已中止转写</div>' +
        (n ? '<div class="m">已完成 '+n+' 段，重试会自动跳过</div>' : "") +
        ((doc.hasMedia || doc.mediaBlob) ? '<button class="retry" onclick="retryTranscribe()">从中断处继续</button>' : "") +
        '</div>';
      renderDetailMeta();
      return;
    }
    toast("转写失败："+err.message, 6000);
    doc.desc = "转写失败";
    saveDoc(doc);
    renderHome();
    showTranscribeError(err.message);
  }
}
/* ---------- 转写结果解析（与桌面版一致） ---------- */
function splitChunks(text, maxLen){
  maxLen = maxLen || 80;
  const parts = (text||"").split(/([。！？!?；;，,、…])/);
  const chunks = [];
  let cur = "";
  for(const p of parts){
    if(p === undefined || p === "") continue;
    if((cur + p).length <= maxLen){
      cur += p;
    } else {
      if(cur) chunks.push(cur);
      cur = p;
      while(cur.length > maxLen){
        chunks.push(cur.slice(0, maxLen));
        cur = cur.slice(maxLen);
      }
    }
  }
  if(cur) chunks.push(cur);
  return chunks.map(c=>{
    const last = c[c.length-1];
    return /[。！？!?；;，,、…]/.test(last) ? c : c + "。";
  });
}
function transcriptFromAPI(result, total){
  const MAX_CHARS = 80;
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

/* ============ 缓存页 ============ */
async function renderCache(){
  const usage = await mediaUsageText();
  const cu = $("cacheUsage");
  if(cu) cu.textContent = usage;
  const su = $("setCacheUsage");
  if(su) su.textContent = "占用 " + usage;
  const cached = docs.filter(d => d.hasMedia).sort((a,b)=>(b.id||0)-(a.id||0));
  const box = $("cacheList");
  if(!box) return;
  if(!cached.length){
    box.innerHTML = '<div class="empty"><div class="big">📦</div>还没有视频缓存<br>导入的视频会自动保存到这里，方便离线回放</div>';
  } else {
    box.innerHTML = cached.map(d => {
      let sizeText = d.size || "";
      return '<div class="doc-card" onclick="openDetail(' + d.id + ')">' +
        '<div class="doc-thumb">' + thumbHTML(d) + '</div>' +
        '<div class="doc-main">' +
          '<div class="doc-name">' + esc(d.name) + '</div>' +
          '<div class="doc-status st-queue">已缓存 · ' + esc(sizeText) + '</div>' +
          '<div class="doc-meta">' + esc(d.time || "") + '</div>' +
        '</div>' +
        '<button class="doc-more" onclick="event.stopPropagation();clearMediaCache(' + d.id + ')" aria-label="删除缓存">' +
          '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>' +
        '</button></div>';
    }).join("");
  }
  $("btnPurge").classList.toggle("hidden", !cached.length);
}
async function purgeMedia(){
  const cached = docs.filter(d => d.hasMedia);
  if(!cached.length){ toast("没有可清理的缓存"); return; }
  if(!confirm("将删除全部 " + cached.length + " 个视频的手机缓存。\n转写文本与关键帧会完整保留，电脑端不受影响。\n\n确定继续吗？")) return;
  await purgeAllMedia();
  for(const d of docs){
    if(d.mediaUrl){ try { URL.revokeObjectURL(d.mediaUrl); } catch(e){} }
    d.mediaUrl = null; d.mediaBlob = null; d.hasMedia = false; d.__mediaSaved = false;
    await saveDoc(d);
  }
  if(curDoc){ curDoc.mediaUrl = null; curDoc.mediaBlob = null; curDoc.hasMedia = false; setupMedia(); }
  renderCache(); renderHome();
  toast("已清理全部视频缓存，转写内容保留");
}

/* ============ 设置页 ============ */
async function refreshSettings(){
  $("cfgServerAddr").value = getServerAddr();
  $("cfgProxyToken").value = getProxyToken();
  const c = getCfg();
  $("cfgBase").value = (c && c.baseURL) || "";
  $("cfgKey").value = (c && c.apiKey) || "";
  $("cfgModel").value = (c && c.model) || "";
  $("srvScanLog").textContent = scanLogLines.length ? scanLogLines.join("\n") : "（点「自动寻找电脑」后，这里会逐步显示过程和结果）";
  $("rowDesktop").classList.toggle("hidden", isNativeApp());
  $("appVer").textContent = APP_VERSION + (isNativeApp() ? " · App" : " · 浏览器");
  mediaUsageText().then(u => { $("setCacheUsage").textContent = "占用 " + u; });
  if(!conn.ok && isNativeApp()){ renderConn(); return; }
  if(!conn.ok && getServerAddr()){
    const info = await probeServer(getServerAddr(), 2500);
    if(info){ conn.ok = true; conn.url = getServerAddr(); await rememberServer(getServerAddr(), info); }
  }
  renderConn();
}
function saveTranscribeCfg(){
  const cfg = { baseURL:$("cfgBase").value.trim(), apiKey:$("cfgKey").value.trim(), model:$("cfgModel").value.trim() };
  try {
    localStorage.setItem("asrConfig", JSON.stringify(cfg));
    localStorage.setItem("proxyToken", ($("cfgProxyToken").value || "").trim());
  } catch(e){}
  toast("已保存转写配置");
}
function useDesktopUI(){
  try { localStorage.setItem("aiDesktopMode", "1"); } catch(e){}
  location.href = "/index.html";
}

/* ============ 初始化 ============ */
(async function init(){
  try {
    await openIDB();
    const saved = await loadAllDocs();
    const mediaIds = new Set(await listMediaIds());
    for(const d of saved){
      if(d.mediaBlob){
        await saveMediaBlob(d.id, d.mediaBlob);
        d.mediaUrl = URL.createObjectURL(d.mediaBlob);
        d.mediaBlob = null;
        d.hasMedia = true;
        d.__mediaSaved = true;
        await saveDoc(d);
      } else {
        d.mediaUrl = null;
        const has = !!(d.hasMedia || mediaIds.has(d.id));
        d.hasMedia = has;
      }
      if(d.time === "刚刚" || !d.time) d.time = nowStr(d.id);
      docs.push(d);
    }
  } catch(e){ console.error("恢复历史记录失败", e); }
  renderConn();
  renderView(currentHashView());
  startJobTicker();
  /* 手机 App：启动即自动连电脑；剪贴板里有配对码则直接填入 */
  if(isNativeApp()){
    setTimeout(async () => {
      const fromQr = await applyQrFromClipboard();
      if(fromQr) return;
      const ok = await connectToServer(false);
      if(!ok) toast("未找到电脑：点右上角「未连接」去连接，或确认电脑已打开 AI带你看视频", 8000);
    }, 600);
  }
  /* 回到前台时重验连接并刷新列表 */
  document.addEventListener("visibilitychange", () => {
    if(document.visibilityState !== "visible") return;
    if(isNativeApp() && !conn.ok) connectToServer(false);
    renderHome();
  });
})();
