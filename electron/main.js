const { app, BrowserWindow, Menu, session, net, ipcMain, clipboard, dialog } = require('electron');
const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');

const PORT_PROXY = 3210;
const PORT_MOSS = 8000;

let mossProc = null;
let win = null;
let browserWin = null;   // 内置浏览器（顶层窗口，共享 persist:douyin-scrape 会话）
let serverRef = null;   // web/server.js 的导出（registerMedia / DL_DIR / ensureDLDir）

/* 单实例：重复双击时不再起新进程，而是把已有窗口调到前台 */
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) app.quit();
app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

/* 禁用 GPU 硬件加速：本应用无需 GPU，且可避免无 GPU 环境（远程/虚拟机）下崩溃 */
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-gpu-compositing');

/* 项目根目录：
   · 开发时是 electron 的上级；
   · 打包后优先用 resourcesPath（dist:full 会把 .venv 一并放入），
     否则从 resourcesPath 一路向上找 .venv（便携版放在源码树内的场景）。 */
function getRoot() {
  if (!app.isPackaged) return path.join(__dirname, '..');
  /* 一路向上找到 .venv 为止：便携版放在源码树内（dist/win-unpacked）时，
     resources 距项目根不止 3 层，此前固定 3 层会漏掉项目根的 .venv，
     回退到系统 python（可能无 torch）导致模型服务静默崩溃 */
  let dir = process.resourcesPath;
  for (;;) {
    try { if (fs.existsSync(path.join(dir, '.venv', 'Scripts', 'python.exe'))) return dir; } catch (e) {}
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return process.resourcesPath;
}

/* Python 解释器：优先内置 venv，其次 AI_TINGJI_PYTHON，最后退回系统 python */
function getPython() {
  if (process.env.AI_TINGJI_PYTHON) return process.env.AI_TINGJI_PYTHON;
  const root = getRoot();
  const cands = [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, '.venv', 'bin', 'python')];
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) {} }
  return process.platform === 'win32' ? 'python' : 'python3';
}

/* 按端口杀掉旧进程（Windows） */
function killPort(port) {
  if (process.platform !== 'win32') return;
  try {
    const out = execSync(`netstat -ano | findstr ":${port} " | findstr "LISTENING"`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const pids = new Set();
    out.split(/\r?\n/).forEach(line => {
      const m = line.trim().match(/(\d+)\s*$/);
      if (m) pids.add(m[1]);
    });
    pids.forEach(pid => {
      try { execSync(`taskkill /F /PID ${pid}`, { stdio: 'ignore' }); } catch (e) {}
    });
  } catch (e) {}
}

/* 启动 MOSS 模型服务（Python，隐藏窗口） */
function startMoss() {
  const root = getRoot();
  const python = getPython();
  const script = path.join(root, 'model', 'moss_api_server.py');
  if (!fs.existsSync(script)) {
    console.error('[x] 未找到模型服务脚本：' + script + '（打包时 model/ 未正确附带？）');
    mossFailed('未找到模型服务脚本：' + script);
    return;
  }
  const env = Object.assign({}, process.env);
  /* 让 `import moss_transcribe_diarize` 在打包后也能命中（不依赖 pip 可编辑安装的绝对路径） */
  const srcDir = path.join(root, 'model', 'MOSS-Transcribe-Diarize');
  if (fs.existsSync(srcDir)) {
    env.PYTHONPATH = [srcDir, env.PYTHONPATH].filter(Boolean).join(path.delimiter);
  }
  const child = spawn(python, [script, '--port', String(PORT_MOSS)], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env
  });
  mossProc = child;
  child.stdout.on('data', () => {}); /* 排空管道，防止缓冲写满阻塞 Python */
  child.stderr.on('data', d => {
    try { fs.appendFileSync(path.join(root, 'model', 'moss-stderr.log'), d); } catch (e) {}
  });
  /* 只在自己仍是当前那台进程时才交还 mossProc，避免重试时新进程被误置空 */
  child.on('exit', (code) => {
    if (mossProc === child) mossProc = null;
    if (child._expectedExit || appQuitting || mossReady) return;
    mossFailed('模型服务进程已退出（退出码 ' + code + '）。');
  });
  child.on('error', (e) => {
    console.error('[x] 模型服务启动失败：' + e.message + '。可设置 AI_TINGJI_PYTHON 指定可用的 Python 解释器。');
    mossFailed('模型服务启动失败：' + e.message);
  });
}

/* 手机连接模式（局域网 / Tailscale 远程）——桌面版默认开启，可显式关闭：
   · 启动时自动绑定 0.0.0.0 并启用令牌鉴权（本机访问免令牌，见 server.js）
   · 令牌首次自动生成后持久保存在根目录 .lan-token.txt（已 gitignore），
     重启不变，手机端填一次永久有效
   · 服务器地址与令牌显示在应用设置页「手机连接」卡片，随时可查
   · 显式设置的环境变量 HOST / AI_TINGJI_TOKEN 优先级更高
   · 只想本机使用（不对局域网开放）时，启动前设 AI_TINGJI_LAN=0，
     此时不改 HOST、不生成令牌，Node 服务保持默认 127.0.0.1 */
function applyLanMode() {
  if (String(process.env.AI_TINGJI_LAN || '').trim() === '0') {
    console.log('[LAN] AI_TINGJI_LAN=0：已关闭局域网模式，只监听回环');
    return false;
  }
  try {
    const tokenFile = path.join(getRoot(), '.lan-token.txt');
    let token = '';
    if (fs.existsSync(tokenFile)) {
      token = fs.readFileSync(tokenFile, 'utf8').replace(/\uFEFF|\u200b|\0/g, '').trim();
    }
    if (!token) {
      token = crypto.randomBytes(6).toString('hex');
      fs.writeFileSync(tokenFile, token, 'utf8');
    }
    if (!process.env.AI_TINGJI_TOKEN) process.env.AI_TINGJI_TOKEN = token;
    if (!process.env.HOST) process.env.HOST = '0.0.0.0';
    console.log('[LAN] 手机连接已开启：0.0.0.0:3210，令牌 ' + token);
    return true;
  } catch (e) { console.error('[LAN] 手机连接初始化失败', e); return false; }
}

/* 启动网页代理（直接在 Electron 主进程内运行 server.js，监听 3210）
   开发与打包都走 __dirname/../web —— 打包后 __dirname 在 app.asar/electron 内 */
function startProxy() {
  try {
    serverRef = require(path.join(__dirname, '..', 'web', 'server.js'));
  } catch (e) { console.error('代理启动失败', e); }
}

/* ============ 抖音应用内一键下载（真实浏览器抓取，不依赖第三方插件） ============ */
const DY_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';
const DY_EXTRACT_JS = `(function(){
  try{
    var d = window._ROUTER_DATA || null;
    if(!d){ var el=document.getElementById('RENDER_DATA'); if(el&&el.textContent){ try{ d=JSON.parse(decodeURIComponent(el.textContent)); }catch(e){} } }
    if(!d) return {ok:false, why:'no-data'};
    var item=null;
    (function walk(o,dep){ if(item||dep>9) return; if(o&&typeof o==='object'){ if(o.video&&(o.video.playAddr||o.video.download_addr||o.video.uri)){ item=o; return;} for(var k in o){ walk(o[k],dep+1); if(item) return; } } })(d,0);
    if(!item) return {ok:false, why:'no-item'};
    var v=item.video||{};
    var list=(v.playAddr&&v.playAddr.url_list)||((v.download_addr&&v.download_addr.url_list))||[];
    var play='';
    for(var i=0;i<list.length;i++){ if(typeof list[i]==='string'&&/^https?:/.test(list[i])){ play=list[i]; break; } }
    play=play.replace(/playwm/,'play');
    return {ok:!!play, id:(item.aweme_id||item.awemeId||''), title:(item.desc||''), duration:(v.duration||item.duration||0), play:play};
  }catch(e){ return {ok:false, why:String(e)}; }
})()`;
function sleep(ms){ return new Promise(r => setTimeout(r, ms)); }
/* 抖音 CDN 掐线时 end/finish 事件照样会来，所以必须自己核对字节数：
   此前只等 end 就 resolve，会静默存下一个缺尾的文件，手机缓存到的也就是残片。
   超时按「多久没收到数据」算，不按总时长算——慢 CDN 上下一个大文件本来就要几分钟。 */
const DL_IDLE_MS = 90000, DL_TOTAL_MS = 30 * 60000;
function downloadWithNet(part, url, dest, onBytes){
  return new Promise((resolve, reject) => {
    const req = net.request({ url, session: part, method: 'GET', redirect: 'follow' });
    req.setHeader('Referer', 'https://www.douyin.com/');
    req.setHeader('User-Agent', DY_UA);
    const ws = fs.createWriteStream(dest);
    let settled = false, received = 0, total = 0, idleTimer = null, hardTimer = null;
    const stopTimers = () => { clearTimeout(idleTimer); clearTimeout(hardTimer); };
    const fail = (e) => { if (settled) return; settled = true; stopTimers(); try { ws.destroy(); } catch (_) {} reject(e); };
    const finish = () => {
      if (settled) return;
      if (total > 0 && received < total) {
        return fail(new Error(`视频流下载不完整（${received}/${total} 字节），请重试`));
      }
      settled = true; stopTimers(); resolve();
    };
    const bumpIdle = () => { clearTimeout(idleTimer); idleTimer = setTimeout(() => fail(new Error('下载超时：90 秒没有收到数据')), DL_IDLE_MS); };
    req.on('response', (r) => {
      if (r.statusCode >= 400) return fail(new Error('下载被拒绝 HTTP ' + r.statusCode));
      total = parseInt(r.headers['content-length'] || '0', 10) || 0;
      r.on('data', (c) => { received += c.length; bumpIdle(); if (onBytes) { try { onBytes(received, total); } catch (_) {} } });
      r.on('aborted', () => fail(new Error(`视频流被中断（已收 ${received}${total ? ' / ' + total : ''} 字节），请重试`)));
      r.on('error', fail);
      ws.on('error', (e) => fail(new Error('写入失败：' + e.message)));
      ws.on('finish', finish);
      hardTimer = setTimeout(() => fail(new Error('下载超时（超过 30 分钟）')), DL_TOTAL_MS);
      bumpIdle();
      r.pipe(ws);   /* pipe 负责背压，不再手工 write 忽略 drain */
    });
    req.on('error', fail);
    req.end();
  });
}
async function douyinFetch(url, onProgress){
  const prog = (p, note) => { try { if (onProgress) onProgress(p, note); } catch (_) {} };
  if (!serverRef || !serverRef.registerMedia) throw new Error('服务未就绪');
  serverRef.ensureDLDir();
  const partition = 'persist:douyin-scrape';
  const part = session.fromPartition(partition);
  const bwin = new BrowserWindow({
    show: false, width: 1280, height: 820,
    backgroundColor: '#ffffff',
    webPreferences: { partition, nodeIntegration: false, contextIsolation: true, backgroundThrottling: false }
  });
  bwin.webContents.setUserAgent(DY_UA);
  try {
    prog(5, '正在打开抖音页面…');
    await bwin.loadURL(url);
    prog(15, '页面已打开，正在解析视频信息…');
    let info = await bwin.webContents.executeJavaScript(DY_EXTRACT_JS, true).catch(() => null);
    for (let i = 0; i < 40 && !(info && info.ok); i++){
      prog(15 + Math.round(i / 40 * 10), '正在解析视频信息…');
      await sleep(500);
      info = await bwin.webContents.executeJavaScript(DY_EXTRACT_JS, true).catch(() => null);
    }
    if (!(info && info.ok && info.play)) {
      // 可能需要登录/验证：把窗口显示出来让用户处理，再等最多 3 分钟
      bwin.show(); bwin.focus();
      prog(26, '需要登录/验证抖音：请在弹出的窗口里完成，完成后会自动继续…');
      const end = Date.now() + 180000;
      while (Date.now() < end && !(info && info.ok && info.play)){
        await sleep(1000);
        if (bwin.isDestroyed()) break;
        info = await bwin.webContents.executeJavaScript(DY_EXTRACT_JS, true).catch(() => null);
      }
    }
    if (!(info && info.ok && info.play)) throw new Error('未能解析到抖音视频地址（可能需在该窗口登录/验证后重试）');
    const id = (info.id || String(Date.now())).replace(/[^\w.-]/g, '_');
    const dest = path.join(serverRef.DL_DIR, 'dy_' + id + '.mp4');
    prog(30, '解析成功，开始下载视频…');
    await downloadWithNet(part, info.play, dest, (recv, tot) => {
      if (tot > 0) prog(30 + Math.round((recv / tot) * 68), '下载视频 ' + Math.round(recv / 1048576) + ' / ' + Math.round(tot / 1048576) + ' MB');
    });
    if (!fs.existsSync(dest) || fs.statSync(dest).size < 1024) throw new Error('下载文件为空或过小');
    prog(99, '下载完成，准备导入…');
    return { file: '/media/' + serverRef.registerMedia(dest), title: info.title || ('抖音视频 ' + id), duration: Math.round((info.duration || 0) / 1000) };
  } finally {
    if (bwin && !bwin.isDestroyed()) bwin.destroy();
  }
}

/* 轮询模型加载进度，通过 IPC 发给加载页。
   门禁用 ready 而不是 percent>=100：模型加载失败时服务端不再谎报 100，
   失败要留在加载页上显示原因，让用户能重试，而不是静默跳进一个转写必挂的主界面。 */
let progressPolling = false;
let pollSeq = 0;            /* 每次开新轮询递增，用于作废上一轮的待执行回调 */
let mossReady = false;
let appQuitting = false;

function sendProgress(data) {
  if (!win || win.isDestroyed()) return;
  try { win.webContents.send('progress', data); } catch (e) {}
}

function pollProgress() {
  if (progressPolling) return;
  progressPolling = true;
  const seq = ++pollSeq;
  const startedAt = Date.now();
  const check = () => {
    if (seq !== pollSeq) return;                 /* 已被更新的一轮取代 */
    if (!win || win.isDestroyed()) { progressPolling = false; return; }
    const waited = (Date.now() - startedAt) / 1000;
    let settled = false;                         /* 一次请求只允许有一个结局，否则会派出两个轮询循环 */
    const req = http.get(`http://127.0.0.1:${PORT_MOSS}/progress`, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        if (settled) return;
        settled = true;
        let data = null;
        try { data = JSON.parse(body); } catch (e) {}
        if (!data || typeof data.percent !== 'number') { setTimeout(check, 1000); return; }
        sendProgress(data);
        if (data.ready) {
          mossReady = true;
          setTimeout(() => {
            if (seq !== pollSeq) return;
            progressPolling = false;
            if (win && !win.isDestroyed()) win.loadURL(`http://localhost:${PORT_PROXY}`);
          }, 600);
          return;
        }
        /* 失败态已原样转发给加载页；降频继续探，模型服务可能在下一次请求时被重新拉起 */
        setTimeout(check, data.failed ? 3000 : 500);
      });
    });
    /* 服务端口还没监听上：推进一条可见的启动进度，别让加载页冻在 0% */
    req.on('error', () => {
      if (settled) return;
      settled = true;
      if (waited > 90) {
        mossFailed('模型服务在 90 秒内没有响应。常见原因：Python 环境缺失（.venv 未重建）、'
          + '模型权重 model/moss-model 不完整。');
        progressPolling = false;      /* 停止轮询，等用户点重试 */
        return;
      }
      sendProgress({ percent: Math.min(6, Math.round(1 + waited * 0.7)),
        msg: '正在启动本地模型服务…', ready: false, failed: false });
      setTimeout(check, 800);
    });
    req.setTimeout(5000);
    req.on('timeout', () => { if (!settled) req.destroy(); });
  };
  check();
}

function mossFailed(error) {
  if (appQuitting || mossReady) return;
  sendProgress({ percent: 0, msg: '模型加载失败', ready: false, failed: true,
    error: error || '模型加载失败，可点击重试再次尝试。' });
}

/* 加载页的「重试」：模型从未就绪过，所以重启服务进程是安全的 */
function retryLaunch() {
  if (mossProc) {
    mossProc._expectedExit = true;
    try { mossProc.kill(); } catch (e) {}
    mossProc = null;
  }
  pollSeq++;                    /* 作废上一轮轮询 */
  progressPolling = false;
  sendProgress({ percent: 1, msg: '正在重新启动模型服务…', ready: false, failed: false });
  startMoss();
  pollProgress();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1000,
    minHeight: 640,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js') }
  });
  Menu.setApplicationMenu(null);
  hardenWebContents(win.webContents);   /* 页面里点到自定义协议链接不再弹系统窗 */
  win.loadFile(path.join(__dirname, 'loading.html'));   /* 先显示加载进度页 */
  win.on('closed', () => { win = null; });
}

/* ============ 播放即截流：复刻"抖音下载大师"的网络嗅探技术 ============ */
/* 原理：不解析页面、不调接口、不伪造签名；浏览器自己播放视频时发出的真实媒体请求被我们截获并下载。 */
const BROWSER_PARTITION = 'persist:douyin-scrape';
let snifferAttached = false;
const SNIFFED = [];   // {url, mime, size, wcId, ts}
function isMediaMime(m){ return /^video\//i.test(m || '') || /mpegurl|dash|mp2t/i.test(m || ''); }
function attachSniffer(){
  if (snifferAttached) return; snifferAttached = true;
  try {
    session.fromPartition(BROWSER_PARTITION).webRequest.onResponseStarted((details) => {
      try {
        const headers = details.responseHeaders || {};
        let ct = '', size = 0;
        for (const k in headers) {
          const lk = k.toLowerCase();
          if (lk === 'content-type') ct = String(headers[k][0] || '');
          if (lk === 'content-length') size = parseInt(headers[k][0], 10) || 0;
        }
        const isMedia = details.resourceType === 'media' || isMediaMime(ct) || /\.(mp4|webm|m4v|mov|m3u8|mpd)(\?|$)/i.test(details.url);
        if (!isMedia) return;
        SNIFFED.push({ url: details.url, mime: ct, size, wcId: details.webContentsId, ts: Date.now() });
        if (SNIFFED.length > 150) SNIFFED.splice(0, SNIFFED.length - 150);
      } catch (_) {}
    });
  } catch (e) { console.error('嗅探器挂载失败', e); }
}
/* ---- CDP 录制器：把播放器实际收到的媒体分段原样录下，绕开防盗链 ---- */
const CAPTURED = {};   // wcId -> [ {url, mime, base64, size, ts} ]
function clog(msg){
  try { fs.appendFileSync(path.join(getRoot(), 'capture_debug.log'), '[' + new Date().toISOString() + '] ' + msg + '\n'); } catch (_) {}
}
function sendStatus(text, pct){
  try { if (win && !win.isDestroyed()) win.webContents.send('capture-status', { text, pct }); } catch (_) {}
}
function attachRecorder(wc){
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
  } catch (e) { return; }
  wc.debugger.sendCommand('Network.enable').catch(() => {});
  const pending = new Map();
  wc.debugger.on('message', (event, method, params) => {
    try {
      if (method === 'Network.responseReceived') {
        const r = params.response || {};
        const mt = r.mimeType || '';
        if (/video\/|audio\/|mpegurl|mp2t|octet-stream/.test(mt) || /\.(mp4|m4s|m4v|m4a|ts)(\?|$)/i.test(r.url)) {
          pending.set(params.requestId, { url: r.url, mime: mt });
        }
      } else if (method === 'Network.loadingFinished') {
        const meta = pending.get(params.requestId);
        if (!meta) return;
        pending.delete(params.requestId);
        wc.debugger.sendCommand('Network.getResponseBody', { requestId: params.requestId }).then(body => {
          const arr = CAPTURED[wc.id] || (CAPTURED[wc.id] = []);
          arr.push({
            url: meta.url, mime: meta.mime,
            base64: body.base64Encoded ? body.body : Buffer.from(body.body, 'binary').toString('base64'),
            size: params.encodedDataLength || 0, ts: Date.now()
          });
          if (arr.length > 500) arr.splice(0, arr.length - 500);
        }).catch(() => {});
      }
    } catch (_) {}
  });
}
function classifyInit(buf){
  const s = buf.toString('latin1');
  const vi = s.indexOf('vide'); const au = s.indexOf('soun');
  if (vi >= 0 && (au < 0 || vi < au)) return 'video';
  if (au >= 0) return 'audio';
  return null;
}
function runFfmpeg(args){
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegExe(), args, { windowsHide: true });
    let errbuf = '';
    p.stderr.on('data', d => { errbuf += d.toString(); });
    p.on('error', e => reject(new Error('ffmpeg 启动失败：' + e.message)));
    p.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg 失败：' + ((errbuf.split(/\r?\n/).filter(Boolean).slice(-1)[0]) || code))));
    setTimeout(() => { try { p.kill(); } catch (_) {} }, 300000);
  });
}
async function muxCaptured(list, dest){
  const groups = new Map();
  for (const c of list) {
    let u; try { u = new URL(c.url); } catch (_) { continue; }
    const key = u.host + u.pathname;   // 同一轨的分段共享 path，query 里是字节范围/序号
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(c);
  }
  const lists = [...groups.values()]
    .map(arr => ({ arr, buf: Buffer.concat(arr.map(c => Buffer.from(c.base64, 'base64'))) }))
    .filter(g => g.buf.length > 0)
    .sort((a, b) => b.buf.length - a.buf.length);
  if (!lists.length) throw new Error('没有捕获到媒体分段（请先播放视频）');
  let videoBuf = null, audioBuf = null;
  for (const g of lists) {
    const t = classifyInit(g.buf);
    if (t === 'video' && !videoBuf) videoBuf = g.buf;
    else if (t === 'audio' && !audioBuf) audioBuf = g.buf;
  }
  const tmpV = dest + '.v.mp4', tmpA = dest + '.a.mp4';
  try {
    if (videoBuf && audioBuf) {
      fs.writeFileSync(tmpV, videoBuf); fs.writeFileSync(tmpA, audioBuf);
      await runFfmpeg(['-y', '-i', tmpV, '-i', tmpA, '-c', 'copy', '-shortest', dest]);
    } else if (videoBuf) {
      fs.writeFileSync(tmpV, videoBuf);
      await runFfmpeg(['-y', '-i', tmpV, '-c', 'copy', dest]);
    } else {
      fs.writeFileSync(tmpV, lists[0].buf);
      await runFfmpeg(['-y', '-i', tmpV, '-c', 'copy', dest]);
    }
  } finally {
    for (const f of [tmpV, tmpA]) { try { fs.unlinkSync(f); } catch (_) {} }
  }
}
function scrubToEnd(wc){
  return wc.executeJavaScript(`(function(){
      return new Promise(function(resolve){
        var v=document.querySelector('video'); if(!v) return resolve(false);
        var dur=v.duration||0; if(!dur||!isFinite(dur)) return resolve(false);
        v.muted=true;
        var step=Math.max(2, dur/60);
        var t=0, done=false;
        function fin(){ if(done)return; done=true; setTimeout(function(){resolve(true);},800); }
        function isBuf(x){ try{ for(var i=0;i<v.buffered.length;i++){ if(x>=v.buffered.start(i)&&x<=v.buffered.end(i)) return true; } }catch(e){} return false; }
        function adv(){ t+=step; if(t>=dur){ try{v.currentTime=Math.max(0,dur-0.2);}catch(e){} fin(); return; } try{v.currentTime=t;}catch(e){} wait(); }
        function wait(){ var n=0; (function poll(){ if(done)return; if(isBuf(t)||n>20){ adv(); } else { n++; setTimeout(poll,150); } })(); }
        setTimeout(fin, 90000);  // 总超时兜底
        adv();
      });
    })()`, true).catch(() => false);
}
/* 探测播放器已缓冲的比例（0~1）：1 表示整条视频都已进缓冲，录到的分段才是完整的 */
function bufferedRatio(wc){
  return wc.executeJavaScript(`(function(){
      var v=document.querySelector('video');
      if(!v||!v.duration||!isFinite(v.duration)||!v.buffered||!v.buffered.length) return 0;
      var last=0;
      for(var i=0;i<v.buffered.length;i++){ try{ last=Math.max(last,v.buffered.end(i)); }catch(e){} }
      return Math.min(1, last/v.duration);
    })()`, true).catch(() => 0);
}
function findManifest(wcId){
  const hit = (s) => /mpegurl|dash\+xml|\.m3u8(\?|$)|\.mpd(\?|$)/i.test((s.url || '') + ' ' + (s.mime || ''));
  const fromSniff = SNIFFED.filter(s => s.wcId === wcId && hit(s));
  if (fromSniff.length) return fromSniff[fromSniff.length - 1].url;
  const fromCap = (CAPTURED[wcId] || []).filter(hit);
  if (fromCap.length) return fromCap[fromCap.length - 1].url;
  return null;
}
function grabPlayingSrc(wc){
  return wc.executeJavaScript(`(function(){
      var v=document.querySelector('video'); var src='';
      if(v){ src=v.currentSrc||v.src||''; if(!src){ var s=v.querySelector('source'); if(s) src=s.src||''; } }
      return { src: src||'', title: document.title||'' };
    })()`, true).catch(() => ({ src: '', title: '' }));
}
function ffmpegExe(){ return path.join(getRoot(), 'tools', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'); }
function cookiesHeader(part, urlStr){
  return new Promise((resolve) => {
    try {
      const u = new URL(urlStr);
      part.cookies.get({ url: u.origin }).then(cs => resolve(cs.map(c => c.name + '=' + c.value).join('; '))).catch(() => resolve(''));
    } catch (_) { resolve(''); }
  });
}
function downloadStream(part, url, referer, dest, onProgress){
  return new Promise((resolve, reject) => {
    const req = net.request({ url, session: part, method: 'GET', redirect: 'follow' });
    if (referer) req.setHeader('Referer', referer);
    req.setHeader('User-Agent', DY_UA);
    const ws = fs.createWriteStream(dest);
    let settled = false, received = 0, total = 0;
    const fail = (e) => { if (settled) return; settled = true; try { ws.end(); } catch (_) {} reject(e); };
    req.on('response', (r) => {
      const mime = String(r.headers['content-type'] || '');
      if (r.statusCode >= 400) return fail(new Error('下载被拒绝 HTTP ' + r.statusCode));
      if (/mpegurl/i.test(mime) || /\.m3u8(\?|$)/i.test(url)) { try { ws.end(); } catch (_) {} settled = true; return resolve({ mime: 'hls' }); }
      total = parseInt(r.headers['content-length'] || '0', 10) || 0;
      r.on('data', (c) => { received += c.length; ws.write(c); if (onProgress) { try { onProgress(received, total); } catch (_) {} } });
      r.on('end', () => { if (settled) return; settled = true; ws.end(() => resolve({ mime })); });
      r.on('error', fail);
      r.resume();
    });
    req.on('error', fail);
    req.end();
    setTimeout(() => fail(new Error('下载超时')), 180000);
  });
}
function downloadViaBrowser(wc, part, url, dest, referer){
  return new Promise((resolve, reject) => {
    let settled = false;
    const onWill = (e, item) => {
      if (item.getURL() !== url) return;
      item.setSavePath(dest);
      item.once('done', (ev, state) => {
        if (state === 'completed') finish(resolve);
        else finish(reject, new Error('下载状态：' + state));
      });
    };
    const finish = (fn, val) => {
      try { part.webRequest.onBeforeSendHeaders(null); } catch (_) {}
      part.removeListener('will-download', onWill);
      if (!settled) { settled = true; fn(val); }
    };
    if (referer) {
      part.webRequest.onBeforeSendHeaders((details, callback) => {
        const h = Object.assign({}, details.requestHeaders);
        h['Referer'] = referer; h['User-Agent'] = DY_UA;
        callback({ requestHeaders: h });
      });
    }
    part.on('will-download', onWill);
    wc.downloadURL(url);
    setTimeout(() => finish(reject, new Error('下载超时')), 180000);
  });
}
function ffmpegDownload(url, referer, cookie, dest){
  return new Promise((resolve, reject) => {
    const headers = 'Referer: ' + (referer || '') + '\r\n' + 'User-Agent: ' + DY_UA + '\r\n' + (cookie ? 'Cookie: ' + cookie + '\r\n' : '');
    const args = ['-y', '-headers', headers, '-i', url, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', dest];
    const p = spawn(ffmpegExe(), args, { windowsHide: true });
    let errbuf = '';
    p.stderr.on('data', d => { errbuf += d.toString(); });
    p.on('error', e => reject(new Error('ffmpeg 启动失败：' + e.message)));
    p.on('close', code => code === 0 ? resolve() : reject(new Error('ffmpeg 合成失败：' + ((errbuf.split(/\r?\n/).filter(Boolean).slice(-1)[0]) || code))));
    setTimeout(() => { try { p.kill(); } catch (_) {} }, 300000);
  });
}
async function captureMedia(wc){
  if (!serverRef || !serverRef.registerMedia) throw new Error('服务未就绪');
  serverRef.ensureDLDir();
  const part = session.fromPartition(BROWSER_PARTITION);
  const pageUrl = wc.getURL();
  const wcId = wc.id;
  const playing = await grabPlayingSrc(wc);
  const cands = [];
  const pushCand = (u, mime, size) => { if (u && /^https?:/i.test(u)) cands.push({ url: u, mime: mime || '', size: size || 0 }); };
  pushCand(playing.src, '', 1);
  SNIFFED.filter(s => s.wcId === wcId).forEach(s => pushCand(s.url, s.mime, s.size));
  const score = (c) => {
    const key = (c.url + ' ' + c.mime).toLowerCase();
    let s = c.size || 0;
    if (/video\/mp4|\.mp4|\.m4v/.test(key)) s += 1e12;
    else if (/video\/webm|\.webm/.test(key)) s += 5e11;
    else if (/mpegurl|\.m3u8|\.mpd/.test(key)) s += 1e11;
    return s;
  };
  cands.sort((a, b) => score(b) - score(a));
  const best = cands[0];
  const baseName = ((playing.title || '在线视频').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim() || '在线视频').slice(0, 80);
  if (!best) throw new Error('没抓到可下载的视频流（请先播放一下）');
  const dest = path.join(serverRef.DL_DIR, 'cap_' + Date.now().toString(36) + '.mp4');
  const manifest = findManifest(wcId);
  const looksHls = /mpegurl|\.m3u8(\?|$)/i.test(best.url + ' ' + best.mime);

  /* 关键：只有「录制已缓冲分片」这条路依赖播放器缓冲进度。
     没有清单可整轨下载时，先把播放器拖到结尾逼它缓冲完整条视频，
     否则用户没播完就点导入，拿到的就是残片（且此前不会有任何提示）。 */
  let bufRatio = 0;
  if (!manifest) {
    sendStatus('正在缓冲完整视频…', 20);
    try { await scrubToEnd(wc); } catch (e) {}
    bufRatio = Number(await bufferedRatio(wc)) || 0;
    clog('BUFFER ratio=' + bufRatio.toFixed(3));
  }

  const captured = CAPTURED[wcId] || [];
  const summary = {};
  captured.forEach(c => { const k = (c.mime || 'nomime'); summary[k] = (summary[k] || 0) + 1; });
  clog('IMPORT page=' + pageUrl + ' captured=' + captured.length + ' manifest=' + (manifest || 'NONE') + ' best=' + (best && best.url) + ' mimes=' + JSON.stringify(summary));

  const expectedBytes = best.size || 0;   // 嗅探到的 content-length，0 表示未知
  let ok = false, complete = false, lastErr = '';

  if (manifest) {
    sendStatus('抓到播放清单，正在下载全部分段…', 30);
    clog('PATH=manifest url=' + manifest);
    try {
      const cookie = await cookiesHeader(part, manifest);
      await ffmpegDownload(manifest, pageUrl, cookie, dest);
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) { ok = true; complete = true; }
    } catch (e) { lastErr = '清单：' + e.message; clog('manifest ERR ' + e.message); }
  }
  if (!ok && captured.length) {
    sendStatus('用已录分段合成…', 55);
    clog('PATH=captured-mux n=' + captured.length);
    try {
      await muxCaptured(captured, dest);
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) {
        ok = true;
        const got = fs.statSync(dest).size;
        /* 两个信号判定完整性：实际字节数 vs 已知总长度；以及播放器缓冲比例 */
        const sizeOk = !(expectedBytes > 0 && got < expectedBytes * 0.95);
        const bufOk = bufRatio > 0 ? bufRatio >= 0.98 : true;   // 探测不到时视为未知，不据此判残
        complete = sizeOk && bufOk;
        clog((complete ? 'FULL ' : 'PARTIAL ') + 'mux got=' + got + ' expected=' + expectedBytes + ' bufRatio=' + bufRatio.toFixed(2));
      }
    } catch (e) { lastErr += (lastErr ? '\n' : '') + '合成：' + e.message; clog('mux ERR ' + e.message); }
  }
  if (!complete) {
    /* 残缺（或干脆没拿到）：最后再试一次整轨 / 直链下载，成功则用完整文件替换 */
    sendStatus('尝试整轨下载完整文件…', 70);
    clog('PATH=direct best=' + (best && best.url));
    try {
      if (looksHls) { const cookie = await cookiesHeader(part, best.url); await ffmpegDownload(best.url, pageUrl, cookie, dest); }
      else await downloadViaBrowser(wc, part, best.url, dest, pageUrl);
      if (fs.existsSync(dest) && fs.statSync(dest).size > 1024) {
        ok = true; complete = true;
        clog('FULL direct size=' + fs.statSync(dest).size);
      }
    } catch (e) { lastErr += (lastErr ? '\n' : '') + '下载：' + e.message; clog('direct ERR ' + e.message); }
  }
  if (!ok) throw new Error(lastErr || '截获失败');
  const gotBytes = fs.statSync(dest).size;
  clog('OK dest=' + dest + ' size=' + gotBytes + ' complete=' + complete);
  return { dest, baseName, complete, gotBytes, expectedBytes };
}
async function importCurrentPageMedia(){
  if (!browserWin || browserWin.isDestroyed() || !win || win.isDestroyed()) return;
  win.show(); win.focus();
  try {
    const r = await captureMedia(browserWin.webContents);
    sendStatus(r.complete ? '截获完成，开始导入转写' : '只截获到部分内容，开始导入转写', 100);
    win.webContents.send('import-media', { url: '/media/' + serverRef.registerMedia(r.dest), name: r.baseName + '.mp4' });
    if (!r.complete) {
      /* 明确告知用户这是残片，避免拿到截断视频却当成完整结果去转写 */
      dialog.showMessageBox(win, {
        type: 'warning',
        message: '视频可能不完整',
        detail: '只捕获到已缓冲的部分（约 ' + Math.round((r.gotBytes || 0) / 1048576) + ' MB' +
                (r.expectedBytes ? '，完整约 ' + Math.round(r.expectedBytes / 1048576) + ' MB' : '') +
                '）。\n\n建议：在内置浏览器里把视频完整播放一遍后再导入。',
      });
    }
  } catch (e) {
    sendStatus('截获失败', 0);
    dialog.showMessageBox(browserWin, { type: 'warning', message: '截流下载失败', detail: String(e.message || e) + '\n请确认视频已播放，或换一个视频再试。' });
  }
}
/* ---- 全自动：打开链接→缓冲两秒拿到"整轨URL"→整轨下载+合并（完整音视频） ---- */
async function douyinAutoFetch(url, onProg, destDir){
  const prog = (p, n) => { try { if (onProg) onProg(p, n); } catch (_) {} };
  if (!serverRef || !serverRef.registerMedia) throw new Error('服务未就绪');
  /* destDir 由服务端按来源决定：手机请求落 phone/，电脑自己导入落根目录 */
  const outDir = destDir || serverRef.DL_DIR;
  serverRef.ensureDLDir(outDir);
  attachSniffer();
  const part = session.fromPartition(BROWSER_PARTITION);
  const w = new BrowserWindow({
    show: false, width: 1100, height: 760, backgroundColor: '#fff',
    webPreferences: { partition: BROWSER_PARTITION, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  w.webContents.setUserAgent(DY_UA);
  hardenWebContents(w.webContents);   /* 拦截唤起App/外部应用跳转 */
  try {
    prog(5, '正在打开抖音页面…');
    await w.loadURL(url);
    // 自动静音播放，逼播放器缓冲，从而暴露 视频轨/音频轨 的完整 URL
    await w.webContents.executeJavaScript(`(function(){var v=document.querySelector('video');if(v){v.muted=true;try{v.play();}catch(e){}}return true;})()`, true).catch(() => {});
    const wcId = w.webContents.id;
    let vUrl = null, aUrl = null;
    const sniffFrom = () => {
      const list = SNIFFED.filter(s => s.wcId === wcId);
      if (!vUrl) { const m = list.find(s => /media-video/i.test(s.url)); if (m) vUrl = m.url; }
      if (!aUrl) { const m = list.find(s => /media-audio/i.test(s.url)); if (m) aUrl = m.url; }
    };
    for (let i = 0; i < 40; i++) {
      sniffFrom();
      if (vUrl && aUrl && vUrl !== aUrl) break;
      prog(10 + Math.round(i / 40 * 15), '正在获取视频流地址…');
      await sleep(500);
    }
    /* 嗅探拿不到（抖音弹了登录/风控墙）：先试页面数据解析，不依赖播放 */
    if (!vUrl) {
      let info = null;
      for (let i = 0; i < 8; i++) {
        info = await w.webContents.executeJavaScript(DY_EXTRACT_JS, true).catch(() => null);
        if (info && info.ok && info.play) break;
        await sleep(500);
      }
      if (info && info.ok && info.play) {
        const dest0 = path.join(outDir, 'dy_' + Date.now().toString(36) + '.mp4');
        prog(30, '解析成功，开始下载视频…');
        await downloadWithNet(part, info.play, dest0, (recv, tot) => {
          if (tot > 0) prog(30 + Math.round(recv / tot * 65), '下载视频 ' + Math.round(recv / 1048576) + ' / ' + Math.round(tot / 1048576) + ' MB');
        });
        if (!fs.existsSync(dest0) || fs.statSync(dest0).size < 1024) throw new Error('下载文件为空或过小');
        prog(99, '下载完成，准备导入…');
        const title0 = await w.webContents.executeJavaScript(`document.title||''`, true).catch(() => '');
        clog('AUTO via page-data OK');
        return { file: '/media/' + serverRef.registerMedia(dest0), title: (title0 || '抖音视频').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim(), duration: Math.round((info.duration || 0) / 1000) };
      }
      /* 页面数据也没有：弹窗让用户完成登录/验证，期间持续嗅探，最多等 3 分钟 */
      w.show(); w.focus();
      prog(26, '需要登录/验证抖音：请在弹出的窗口里完成，完成后会自动继续…');
      const end = Date.now() + 180000;
      while (Date.now() < end && !vUrl) {
        if (w.isDestroyed()) break;
        await sleep(1000);
        sniffFrom();
        w.webContents.executeJavaScript(`(function(){var v=document.querySelector('video');if(v){v.muted=true;try{v.play();}catch(e){}}return true;})()`, true).catch(() => {});
      }
    }
    if (aUrl && aUrl === vUrl) aUrl = null;   // 防把同一轨当两轨
    clog('AUTO vUrl=' + (vUrl || 'NONE') + ' aUrl=' + (aUrl || 'NONE'));
    if (!vUrl) throw new Error('没拿到视频流地址（页面可能需要登录/验证）');
    const cookie = await cookiesHeader(part, vUrl);
    const H = 'Referer: https://www.douyin.com/\r\nUser-Agent: ' + DY_UA + '\r\n' + (cookie ? 'Cookie: ' + cookie + '\r\n' : '');
    const dest = path.join(outDir, 'dy_' + Date.now().toString(36) + '.mp4');
    prog(30, '正在下载完整视频+音频…');
    if (aUrl) {
      await runFfmpeg(['-y', '-headers', H, '-i', vUrl, '-headers', H, '-i', aUrl, '-c', 'copy', '-shortest', dest]);
    } else {
      await runFfmpeg(['-y', '-headers', H, '-i', vUrl, '-c', 'copy', dest]);
    }
    if (!fs.existsSync(dest) || fs.statSync(dest).size < 1024) throw new Error('下载文件为空或过小');
    prog(99, '下载完成，准备导入…');
    const title = await w.webContents.executeJavaScript(`document.title||''`, true).catch(() => '');
    return { file: '/media/' + serverRef.registerMedia(dest), title: (title || '抖音视频').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim(), duration: 0 };
  } finally {
    if (w && !w.isDestroyed()) w.destroy();
  }
}
/* ---- 自动截获：点开视频即后台截获，完成后询问是否转写 ---- */
const AUTO_DONE = new Set();
function maybeAutoCapture(wc){
  const pageUrl = wc.getURL();
  const key = wc.id + '|' + pageUrl;
  if (AUTO_DONE.has(key) || !/^https?:/i.test(pageUrl)) return;
  wc.executeJavaScript(`!!(document.querySelector('video') && document.querySelector('video').duration>0)`, true)
    .catch(() => false)
    .then((has) => {
      if (!has || AUTO_DONE.has(key)) return;
      AUTO_DONE.add(key);
      (async () => {
        try {
          sendStatus('正在后台截获视频…', 10);
          const r = await captureMedia(wc);
          sendStatus(r.complete ? '截获完成' : '截获到部分内容', 100);
          if (win && !win.isDestroyed()) win.webContents.send('capture-ready', {
            url: '/media/' + serverRef.registerMedia(r.dest),
            name: r.baseName + '.mp4',
            complete: !!r.complete,
            gotBytes: r.gotBytes || 0,
            expectedBytes: r.expectedBytes || 0,
          });
        } catch (e) { sendStatus('截获失败', 0); clog('auto ERR ' + e.message); }
      })();
    });
}

/* ---------- 窗口加固：拦截"唤起App/外部应用"跳转，只允许 http(s)/file ----------
   页面里点到一个 bitbrowser:// 、snssdk:// 这类自定义协议时，Electron 默认会把它
   交给 Windows，用户就看到"没有能打开该链接的程序"的系统弹窗。
   will-navigate 管不到重定向，所以 will-redirect / will-frame-navigate 也要拦。 */
const SAFE_NAV = /^(https?:|file:|blob:|data:)/i;
function hardenWebContents(wc){
  const block = (e, url) => { if (!SAFE_NAV.test(String(url || ''))) e.preventDefault(); };
  wc.on('will-navigate', block);
  wc.on('will-redirect', block);
  if (typeof wc.on === 'function') { try { wc.on('will-frame-navigate', block); } catch (e) { /* 老版本没这个事件 */ } }
  // 拦截页面开新窗/外部应用；http 弹窗改为在当前窗口打开
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) { wc.loadURL(url); }
    return { action: 'deny' };
  });
}

/* ---------- 内置浏览器（顶层窗口，共享抖音登录会话） ---------- */
function openBrowserWindow(url) {
  if (browserWin && !browserWin.isDestroyed()) {
    if (url && /^https?:\/\//i.test(url)) browserWin.loadURL(url);
    browserWin.show(); browserWin.focus();
    return;
  }
  browserWin = new BrowserWindow({
    width: 1200, height: 820, backgroundColor: '#ffffff',
    title: 'AI带你看视频 · 内置浏览器', autoHideMenuBar: false,
    webPreferences: { partition: BROWSER_PARTITION, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  attachSniffer();   /* 挂载媒体嗅探器（播放即截流） */
  attachRecorder(browserWin.webContents);   /* 挂载 CDP 录制器（录下真实媒体分段） */
  browserWin.webContents.setUserAgent(DY_UA);
  hardenWebContents(browserWin.webContents);   /* 拦截唤起App/外部应用跳转 */
  const menu = Menu.buildFromTemplate([
    { label: '导航', submenu: [
      { label: '← 后退', accelerator: 'Alt+Left', click: () => { if (browserWin && browserWin.webContents.canGoBack()) browserWin.webContents.goBack(); } },
      { label: '前进 →', accelerator: 'Alt+Right', click: () => { if (browserWin && browserWin.webContents.canGoForward()) browserWin.webContents.goForward(); } },
      { label: '刷新', accelerator: 'CmdOrCtrl+R', click: () => { if (browserWin) browserWin.webContents.reload(); } },
      { type: 'separator' },
      { label: '打开抖音首页', click: () => { if (browserWin) browserWin.loadURL('https://www.douyin.com/'); } },
      { label: '打开剪贴板里的链接', click: () => {
          const t = (clipboard.readText() || '').trim().split(/\s+/)[0];
          if (/^https?:\/\//i.test(t) && browserWin) browserWin.loadURL(t);
          else dialog.showMessageBox(browserWin, { type: 'info', message: '剪贴板里没有链接', detail: '请先复制视频链接（如抖音 App「复制链接」），再点这个菜单项。' });
        } },
    ]},
    { label: '导入', submenu: [
      { label: '⬇ 导入当前页面视频（先播放一下）→ 下载并转写', accelerator: 'CmdOrCtrl+I', click: () => { importCurrentPageMedia(); } },
    ]},
  ]);
  browserWin.setMenu(menu);
  browserWin.setMenuBarVisibility(true);
  browserWin.on('closed', () => { browserWin = null; });
  browserWin.loadURL((url && /^https?:\/\//i.test(url)) ? url : 'https://www.douyin.com/');
}

function registerBrowserIpc() {
  ipcMain.on('open-browser', (_e, url) => { openBrowserWindow(url); });
  /* 「仅下载」的保存位置。浏览器拿不到本地绝对路径，桌面版用系统原生目录框；
     返回空串表示用户取消，前端保留原路径不动。 */
  ipcMain.handle('choose-download-dir', async (_e, current) => {
    const opts = {
      title: '选择视频保存位置',
      defaultPath: current || app.getPath('downloads'),
      properties: ['openDirectory', 'createDirectory'],
    };
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? '' : (r.filePaths && r.filePaths[0]) || '';
  });
}

app.whenReady().then(() => {
  if (!gotTheLock) return;   /* 未拿到单实例锁的进程直接退出，不启动服务 */
  killPort(PORT_PROXY);
  killPort(PORT_MOSS);
  applyLanMode();     /* 手机连接模式：读 .lan-token.txt 决定是否开放局域网 */
  startProxy();      /* 网页代理快，先启动 */
  global.__douyinFetcher = douyinAutoFetch;   /* 抖音：全自动 整轨下载+合并 */
  registerBrowserIpc();                    /* 内置浏览器：open-browser IPC */
  createWindow();    /* 立即弹窗（加载页），不等待模型 */
  ipcMain.on('retry-launch', () => retryLaunch());
  startMoss();       /* 模型后台加载 */
  pollProgress();    /* 轮询加载进度，模型就绪后自动切换主界面 */
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    if (mossProc) { try { mossProc.kill(); } catch (e) {} }
    app.quit();
  }
});

app.on('before-quit', () => {
  appQuitting = true;
  if (mossProc) { try { mossProc.kill(); } catch (e) {} }
});
