/**
 * AI带你看视频 · 本地代理服务器（零依赖，Node 18+）
 * 作用：
 *   1) 静态托管 index.html
 *   2) 代理 /api/transcribe -> 任意 OpenAI 兼容 /v1/audio/transcriptions 端点
 *      （解决浏览器 CORS 与 API Key 暴露问题）
 *   3) /api/download        -> 调用本地 yt-dlp 把链接视频下载到可写目录
 *      mode=import（默认）：下载到临时目录并登记 /media/<key>，前端接着转写
 *      mode=save（仅本机）：下载到用户指定的文件夹，只保存文件，不登记、不转写
 *      /api/download/dir    -> 默认保存位置 / 目录可写校验
 *      /api/download/status -> 查询某个下载任务的进度
 *      /media/<file>        -> 流式回传给前端，供抽关键帧 / 转写复用
 * 启动：node server.js   然后访问 http://localhost:3210
 */
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { guardProxyURL, redirectBlocked } = require("./net-guard");
const { appRoot, writableFallback } = require("./paths");
const ai = require("./ai");
const ytdlp = require("./ytdlp");
const dlDir = require("./download-dir");
const sites = require("./sites");

const PORT = process.env.PORT || 3210;
/* Node 独立运行（START.bat / node web/server.js）默认只监听回环。
   Electron 桌面壳为了手机连接会在启动时显式设置 HOST=0.0.0.0 + 令牌，
   可用 AI_TINGJI_LAN=0 关闭；公网访问仍需 Tailscale / 反向代理，不要直接映射端口。 */
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = __dirname;
/* 版本号单一事实来源：package.json。页面不再硬编码 v2.0 之类的假版本。
   打包后 __dirname 位于 app.asar/web，package.json 在上一级，读不到就如实返回 unknown。 */
let APP_VERSION = "unknown";
try {
  APP_VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).version || "unknown";
} catch (e) { /* 保持 unknown，不猜 */ }
/* 转写上游超时：长音频单段可达数分钟，默认给足 20 分钟（可用 ASR_TIMEOUT_MS 覆盖） */
const TRANSCRIBE_TIMEOUT_MS = Number(process.env.ASR_TIMEOUT_MS) || 20 * 60 * 1000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".ico": "image/x-icon",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav",
};

/* ---------- 可写目录与工具目录（兼容 dev / node 独立运行 / Electron 打包） ---------- */
// 下载目录必须可写：Electron 打包后 __dirname 在只读的 app.asar 内，故统一放系统临时目录。
const DL_DIR = path.join(os.tmpdir(), "ai-translation-downloads");
/* 手机发起的下载单独归到 phone/ 子目录：电脑只是替手机跑腿，
   手机缓存完成后这份就是纯负担，要能一键丢掉且不碰电脑自己导入的东西。 */
const PHONE_DIR = path.join(DL_DIR, "phone");
function ensureDLDir(dir) {
  try { fs.mkdirSync(dir || DL_DIR, { recursive: true }); } catch (e) {}
}

/* ---------- 监听目录白名单 ----------
   /api/watch 可以指定任意目录，配合 /api/watch/pending + /media/<key> 会把该目录下的媒体文件
   登记并提供下载 —— 若无限制，等于给外部开了一个「任意目录读文件」的口子。
   这里把可选目录收敛到：家目录子树 + 本应用的下载缓存目录（可用环境变量额外放开）。 */
function isAllowedWatchDir(dir) {
  if (!dir || String(dir).indexOf("\0") >= 0) return false;
  let p;
  try { p = path.resolve(String(dir)); } catch (e) { return false; }
  const roots = [os.homedir(), DL_DIR];
  if (process.env.AI_TINGJI_WATCH_ALLOW) {
    for (const r of String(process.env.AI_TINGJI_WATCH_ALLOW).split(path.delimiter)) {
      if (r) roots.push(r);
    }
  }
  return roots.some((r) => {
    let rr;
    try { rr = path.resolve(r); } catch (e) { return false; }
    return p === rr || p.startsWith(rr + path.sep);
  });
}

/* ---------- 同源守卫 ----------
   服务本身无任何鉴权，因此除「只监听回环」外，还要挡住来自任意网站的跨站请求
   （DNS-rebinding / CSRF）：带 Origin 头且非本机来源的请求一律 403。 */
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
/* 手机 App 的 WebView 源是 http://localhost，跨源访问本机服务时必须回显 CORS 头，
   否则 API 之外的流式媒体响应会被浏览器拦截 */
function corsHeaders(origin) {
  if (origin && (LOCAL_ORIGIN.test(origin) || ALLOWED_ORIGINS.has(origin))) {
    return { "Access-Control-Allow-Origin": origin, "Vary": "Origin" };
  }
  return {};
}
const ALLOWED_ORIGINS = new Set(String(process.env.ALLOWED_ORIGINS || "")
  .split(",").map(s => s.trim()).filter(Boolean));
function allowedOrigin(origin, requestHost) {
  if (!origin) return true;
  if (LOCAL_ORIGIN.test(origin) || ALLOWED_ORIGINS.has(origin)) return true;
  /* 手机通过局域网 IP 打开本服务时，Origin 应与当前 Host 完全一致。
     远程反向代理则应显式配置 ALLOWED_ORIGINS。 */
  try {
    const u = new URL(origin);
    return String(u.host || "").toLowerCase() === String(requestHost || "").toLowerCase();
  } catch (e) { return false; }
}

/* ---------- 可选访问令牌 ----------
   默认关闭：仅监听回环 + 同源守卫已经足够。
   需要局域网 / 远程访问（如手机端）时设置环境变量 AI_TINGJI_TOKEN，
   客户端须在 x-ai-tingji-token 请求头、Authorization: Bearer 或 ?token= 中携带。
   注意：开启令牌并不意味着可以直接改绑 0.0.0.0 暴露到公网，仍建议走内网穿透/组网。 */
const AUTH_TOKEN = process.env.AI_TINGJI_TOKEN || "";
function tokenFrom(req) {
  const h = req.headers["x-ai-tingji-token"];
  if (h) return String(h);
  const a = req.headers.authorization || "";
  if (/^Bearer\s+/i.test(a)) return a.replace(/^Bearer\s+/i, "").trim();
  try { return new URL(req.url, "http://localhost").searchParams.get("token") || ""; } catch (e) { return ""; }
}
/* 本机请求免令牌：exe 内置手机连接后默认启用令牌，
   电脑上的浏览器 / Electron 同源访问不应被自己挡住 */
function isLocalReq(req) {
  const ra = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  return ra === "127.0.0.1" || ra === "::1";
}
/* 私有网段（RFC1918 + CGNAT/Tailscale 100.64/10 + 链路本地）免令牌：
   手机 App 连进家里 Wi-Fi 或 Tailscale 后自动发现、直接使用，无需抄令牌；
   公网来源仍然必须携带令牌（防公网扫描滥用）。 */
const PRIVATE_NET = /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
function isPrivateReq(req) {
  const ra = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  return PRIVATE_NET.test(ra);
}
function authorized(req) {
  if (!AUTH_TOKEN) return true;
  if (isLocalReq(req) || isPrivateReq(req)) return true;
  return tokenFrom(req) === AUTH_TOKEN;
}

/* ---------- 转发地址安全（SSRF 防护）----------
   实现抽到 net-guard.js，转写上游与 AI 上游共用同一道守卫（两处都拿客户端传来的地址发请求）。 */

/* ---------- 手机连接信息（电脑端设置页显示，供抄到手机） ----------
   令牌只回给本机请求——远端拿到令牌就失去了令牌的意义 */
const TAILSCALE_V4 = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./;
function lanInfo(req) {
  const lanIPs = [];
  const tailscaleIPs = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const it of (list || [])) {
      if (it.family !== "IPv4" || it.internal) continue;
      if (/^(169\.254|0\.)/.test(it.address)) continue; /* 链路本地/未指定地址无意义 */
      (TAILSCALE_V4.test(it.address) ? tailscaleIPs : lanIPs).push(it.address);
    }
  }
  return {
    app: "ai-tingji-video",   /* 手机端扫描时凭此识别本服务 */
    host: HOST, port: PORT,
    lan: HOST === "0.0.0.0" || HOST === "::",
    tokenRequired: !!AUTH_TOKEN,
    token: isLocalReq(req) ? AUTH_TOKEN : "",
    lanIPs, tailscaleIPs
  };
}

/* ---------- 模型服务状态灯 ----------
   浏览器模式（START.bat）打开页面时完全看不见模型是死是活：加载失败页面照样能用，
   用户只能等第一次转写报 500。这里把本机模型服务的 /progress 转述给前端。
   地址固定取自环境变量，不接受请求里传来的 URL —— 否则就是一个内网 SSRF 入口。 */
const MOSS_URL = String(process.env.AI_TINGJI_MOSS_URL || "http://127.0.0.1:8000").replace(/\/+$/, "");
async function modelStatus() {
  try {
    const r = await fetch(MOSS_URL + "/progress", { signal: AbortSignal.timeout(1500) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { reachable: true, ready: false, failed: true, degraded: false, failCount: 0, percent: 0, msg: "模型服务响应异常 (HTTP " + r.status + ")" };
    return {
      reachable: true,
      ready: !!j.ready,
      failed: !!j.failed,
      degraded: !!j.degraded,
      failCount: Number(j.fail_count) || 0,
      lastFailAt: Number(j.last_fail_at) || 0,
      percent: Number(j.percent) || 0,
      phase: j.phase || "",
      msg: j.msg || "",
      error: j.error || "",
    };
  } catch (e) {
    return {
      reachable: false, ready: false, failed: false, degraded: false, failCount: 0, percent: 0,
      msg: "模型服务未启动",
      error: (e && e.name === "TimeoutError") ? "探测超时" : "",
    };
  }
}

/* ---------- 媒体登记表：不透明 key -> 绝对路径（下载文件 与 监听目录文件统一走 /media/<key>） ---------- */
const MEDIA = {};
let MEDIA_SEQ = 0;
function registerMedia(absPath) {
  const k = "m" + (++MEDIA_SEQ);
  MEDIA[k] = absPath;
  // 回收：只保留最近 200 个
  const keys = Object.keys(MEDIA);
  if (keys.length > 200) { for (const old of keys.slice(0, keys.length - 200)) delete MEDIA[old]; }
  persistState();
  return k;
}
/* 「仅下载」用内置浏览器截流时，截流器会顺手登记 /media。
   搬运到用户文件夹后要把这条登记撤掉：仅下载不向播放链路暴露任何媒体。 */
function unregisterMedia(m) {
  if (!m) return;
  let k = String(m);
  if (k.startsWith("/media/")) k = k.slice("/media/".length).split("?")[0];
  delete MEDIA[k];
  persistState();
}

const IS_WIN = process.platform === "win32";
function exe(name) { return path.join(getToolsDir(), IS_WIN ? name + ".exe" : name); }
function toolsExist(dir) {
  return fs.existsSync(path.join(dir, IS_WIN ? "yt-dlp.exe" : "yt-dlp"));
}
function getToolsDir() {
  /* 允许显式指定工具目录（换机分发 / 自动化验证时用），不设则按打包 / 开发两种布局自动找 */
  if (process.env.AI_TINGJI_TOOLS_DIR) return process.env.AI_TINGJI_TOOLS_DIR;
  const cands = [];
  // 打包：electron-builder extraResources 把 tools/ 复制到 process.resourcesPath/tools
  if (process.resourcesPath) cands.push(path.join(process.resourcesPath, "tools"));
  // 开发 / node 独立运行：tools/ 在 web 的上一级
  cands.push(path.join(__dirname, "..", "tools"));
  /* 瘦身版（dist:slim）不带 tools，产物里根本没有 resources/tools。
     这时从 resourcesPath 一路向上找项目根——打包后的 exe 放在
     <项目根>/dist/win-unpacked 时，向上几层就能撞上源码树里的 tools/。
     与 electron/main.js 的 getRoot() 同一思路，否则瘦身版会静默找不到 ffmpeg。 */
  if (process.resourcesPath) {
    let dir = process.resourcesPath;
    for (let i = 0; i < 8; i++) {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      cands.push(path.join(parent, "tools"));
      dir = parent;
    }
  }
  for (const c of cands) if (toolsExist(c)) return c;
  return path.join(appRoot(), "tools");
}

/* ---------- cookies.txt（抖音等需要 cookies 的站点用；Netscape 格式） ---------- */
function cookiesPath() {
  const cands = [];
  if (process.env.AI_TINGJI_COOKIES) cands.push(process.env.AI_TINGJI_COOKIES);
  cands.push(path.join(appRoot(), "cookies.txt"));   // 项目根目录
  cands.push(path.join(getToolsDir(), "cookies.txt"));      // tools 目录
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  return null;
}
function cookieArgs() {
  const p = cookiesPath();
  return p ? ["--cookies", p] : [];
}

/* ---------- 下载代理（YouTube 等境外站点用） ----------
   地址可能带账号密码，所以落在被 gitignore 的文件里，且日志与状态回显一律走 maskProxy。
   测试时可用 AI_TINGJI_YTDLP_PROXY 指向别处，避免冒烟测试碰到开发机真配置。 */
const PROXY_FILE = process.env.AI_TINGJI_YTDLP_PROXY_FILE || path.join(appRoot(), ".ytdlp-proxy.txt");
function currentProxy() {
  return ytdlp.readProxy(process.env.AI_TINGJI_YTDLP_PROXY, PROXY_FILE);
}
/* 传给 yt-dlp 的公共参数：代理策略 + JS 运行时。
   本服务就跑在 node 上，process.execPath 即现成的运行时，不必额外探测或要求用户装东西。
   代理按站点决定：B站 / 抖音等境内站点强制直连，YouTube 等境外站点用配置好的代理，
   避免本机失效的 HTTP(S)_PROXY 环境变量把境内请求也带走（实测会报 "Unable to connect to proxy"）。 */
function ytdlpCommon(url) {
  const s = sites.detectSite(url);
  return { proxy: currentProxy(), proxyPolicy: sites.proxyPolicy(s), nodePath: process.execPath };
}
/* 报错归类要带上站点：抖音的 cookie 提示与 YouTube 的代理提示不一样，
   境内站点也不该让用户去配代理。 */
function errorCtx(url) {
  const s = sites.detectSite(url);
  return { hasProxy: !s.domestic && !!currentProxy(), site: s.key };
}

/* ---------- 下载目录监听：自动接入浏览器下载插件（如"抖音下载大师"）产出的视频 ---------- */
/* 状态文件位置：打包后代码位于只读的 app.asar 内，必须落到用户可写目录，否则写入静默失败 */
const WATCH_FILE = (function () {
  if (process.env.AI_TINGJI_WATCH_FILE) return process.env.AI_TINGJI_WATCH_FILE;
  if (process.resourcesPath && __dirname.includes("app.asar")) return path.join(writableFallback(), "watch.json");
  return path.join(__dirname, "watch.json");
})();
let WATCH = { enabled: false, dir: "", since: 0, ingested: [] };
try { if (fs.existsSync(WATCH_FILE)) WATCH = Object.assign(WATCH, JSON.parse(fs.readFileSync(WATCH_FILE, "utf8"))); } catch (e) {}
function saveWatchConfig() {
  try { fs.mkdirSync(path.dirname(WATCH_FILE), { recursive: true }); } catch (e) {}
  try { fs.writeFileSync(WATCH_FILE, JSON.stringify(WATCH, null, 2)); } catch (e) {}
}
function defaultDownloadDir() { return dlDir.defaultDownloadDir(); }
/* 探测日志：手机 App 自动发现电脑时每个候选地址都会请求 /api/lan/info，
   落盘记录可以判断"手机的扫描到底有没有到达这台电脑"（网络层 vs 应用层问题） */
const PROBE_LOG = path.join(path.dirname(WATCH_FILE), "lan-probes.log");
function logProbe(req) {
  try {
    const ra = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    const ua = String(req.headers["user-agent"] || "").slice(0, 60).replace(/\s+/g, " ");
    const line = new Date().toISOString() + "  from=" + ra + "  ua=" + ua + "\n";
    let txt = "";
    try { txt = fs.readFileSync(PROBE_LOG, "utf8"); } catch (e) {}
    txt = (txt + line).split("\n").filter(Boolean).slice(-300).join("\n") + "\n";
    fs.mkdirSync(path.dirname(PROBE_LOG), { recursive: true });
    fs.writeFileSync(PROBE_LOG, txt);
  } catch (e) { /* 诊断日志失败不影响服务 */ }
}
const WATCH_EXT = new Set(["mp4", "m4v", "mov", "mkv", "webm", "avi", "flv", "wmv", "m4a", "mp3", "wav", "aac", "flac", "ogg"]);
const INGESTED = new Set(Array.isArray(WATCH.ingested) ? WATCH.ingested : []);   // 已导入标记（持久化，避免重启重复导入）
function rememberIngested(tag) {
  INGESTED.add(tag);
  if (!Array.isArray(WATCH.ingested)) WATCH.ingested = [];
  WATCH.ingested.push(tag);
  if (WATCH.ingested.length > 500) WATCH.ingested = WATCH.ingested.slice(-500);
  saveWatchConfig();
}
function scanWatch() {
  const out = [];
  if (!WATCH.enabled || !WATCH.dir || !fs.existsSync(WATCH.dir)) return out;
  let names;
  try { names = fs.readdirSync(WATCH.dir); } catch (e) { return out; }
  const now = Date.now();
  for (const name of names) {
    const ext = path.extname(name).slice(1).toLowerCase();
    if (!WATCH_EXT.has(ext)) continue;
    const abs = path.join(WATCH.dir, name);
    let st; try { st = fs.statSync(abs); } catch (e) { continue; }
    if (!st.isFile()) continue;
    if (st.mtimeMs < WATCH.since) continue;          // 只认开启监听之后出现的新文件
    if (now - st.mtimeMs < 3000) continue;           // 3 秒内仍在写，等稳定（下载未完成）
    const tag = WATCH.dir + "|" + name + "|" + Math.round(st.mtimeMs);
    if (INGESTED.has(tag)) continue;                  // 已导入过
    rememberIngested(tag);
    out.push({ name, size: st.size, url: "/media/" + registerMedia(abs) });
  }
  return out;
}

/* ---------- 内存任务表：jobId -> 下载状态 ---------- */
const JOBS = {};
function newJob() {
  const id = "dl_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  JOBS[id] = { id, status: "probing", percent: 0, stage: "", title: "", duration: 0, file: null, error: null, src: "pc", startedAt: Date.now() };
  // 简单回收：保留最近 50 个任务
  const keys = Object.keys(JOBS);
  if (keys.length > 50) { for (const k of keys.slice(0, keys.length - 50)) delete JOBS[k]; }
  return JOBS[id];
}

function sendJSON(res, status, obj) {
  const body = JSON.stringify(obj);
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  };
  /* 仅对本机来源回显 Origin；不再使用通配 "*"，避免任意站点读取响应 */
  Object.assign(headers, corsHeaders(res.__origin));
  res.writeHead(status, headers);
  res.end(body);
}

async function readBody(req, limitMB = 200) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limitMB * 1024 * 1024) throw new Error(`请求体超过 ${limitMB}MB 限制`);
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

/* ---------- 流式回传媒体文件（支持大视频，避免整块读入内存） ---------- */
function streamMedia(req, res, key) {
  let file = MEDIA[key];
  if (!file) {                            // 兼容旧链接：/media/<filename> -> DL_DIR
    const guess = path.join(DL_DIR, path.basename(key));
    if (guess.startsWith(DL_DIR) && fs.existsSync(guess)) file = guess;
  }
  if (!file || !fs.existsSync(file)) {
    res.writeHead(404, corsHeaders(res.__origin));
    return res.end("Not Found");
  }
  const total = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    /* 非法 / 越界 Range 以前会算出负的 Content-Length，直接挂掉响应，这里统一回 416 */
    const bad = () => {
      res.writeHead(416, Object.assign({ "Content-Range": `bytes */${total}` }, corsHeaders(res.__origin)));
      res.end("Range Not Satisfiable");
    };
    if (!m) return bad();
    let start = m[1] ? parseInt(m[1], 10) : 0;
    let end = m[2] ? parseInt(m[2], 10) : total - 1;
    if (isNaN(start) || start < 0) start = 0;
    if (isNaN(end) || end >= total) end = total - 1;
    if (start >= total || start > end) return bad();
    res.writeHead(206, Object.assign({
      "Content-Type": type, "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": end - start + 1,
    }, corsHeaders(res.__origin)));
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, Object.assign({ "Content-Type": type, "Content-Length": total, "Accept-Ranges": "bytes" }, corsHeaders(res.__origin)));
    fs.createReadStream(file).pipe(res);
  }
}

/* 「解析元信息 → 下载 → 收尾」封成一步：正常链路与「抖音截流失败回退」共用。
   job 已经建立并回给前端，这里只负责把它驱动到终态，不重复创建任务。 */
function runYtdlpFlow(job, url, cargs, destDir, saveOnly) {
  job.engine = "ytdlp";
  if (!toolsExist(getToolsDir())) {
    job.status = "error";
    job.error = "未找到 tools/yt-dlp.exe，请先将 yt-dlp / ffmpeg 放入项目 tools 目录";
    job.stage = "";
    return;
  }
  job.stage = "正在解析视频信息…";
  (async () => {
    try {
      const meta = await probeMeta(url, cargs);
      job.title = meta.title; job.duration = meta.duration;
      startDownload(url, meta, job, cargs, destDir, { saveOnly });
    } catch (e) {
      job.status = "error"; job.error = e.message; job.stage = "";
    }
  })();
}

/* ---------- 运行 yt-dlp：先探测元信息，再下载 ---------- */
function probeMeta(url, cargs) {
  cargs = cargs || [];
  return new Promise((resolve, reject) => {
    /* 标题走文件回读，不走 stdout——见 web/ytdlp.js 里那段 GBK 的说明 */
    const printFile = path.join(os.tmpdir(), `ai-tingji-probe-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.txt`);
    const args = ytdlp.buildArgs(Object.assign({ mode: "probe", url, printFile, extraArgs: cargs }, ytdlpCommon(url)));
    const p = spawn(exe("yt-dlp"), args, { windowsHide: true });
    let err = "";
    p.stderr.on("data", d => err += d.toString("utf8"));
    p.on("error", e => {
      try { fs.unlinkSync(printFile); } catch (e2) {}
      reject(new Error("无法启动 yt-dlp：" + e.message + "（请确认 tools/yt-dlp.exe 存在）"));
    });
    p.on("close", code => {
      let info = null;
      try { info = ytdlp.parseProbeFile(fs.readFileSync(printFile, "utf8")); } catch (e) { info = null; }
      try { fs.unlinkSync(printFile); } catch (e) {}
      if (code !== 0 || !info || !info.id) {
        /* 归类而不是原样抛英文：用户看到 "timed out" 不知道该干什么，
           但"这台机器连不上该站点，去设置里填代理"是能行动的 */
        const c = ytdlp.classifyError(err, errorCtx(url));
        return reject(new Error(c.message));
      }
      resolve(info);
    });
  });
}

function startDownload(url, meta, job, cargs, dir, opts) {
  cargs = cargs || [];
  opts = opts || {};
  const saveOnly = !!opts.saveOnly;
  const base = dir || DL_DIR;
  job.dir = base;
  job.mode = saveOnly ? "save" : "import";
  ensureDLDir(base);
  /* 用户自己的文件夹里可能早就有几十个视频：先拍快照，收尾只认本次新增的那一个 */
  const before = saveOnly ? dlDir.snapshot(base) : null;
  const outTpl = dlDir.outputTemplate(base, saveOnly);
  /* 重复下载同一条链接时 yt-dlp 默认"已存在就跳过"，退出码仍是 0，
     收尾就会找不到新文件而误报失败。仅下载模式显式覆盖自己上次那份。 */
  const extra = saveOnly ? cargs.concat(["--force-overwrites"]) : cargs;
  const args = ytdlp.buildArgs(Object.assign(
    { mode: "download", url, outTpl, noRestrict: saveOnly, ffmpegDir: getToolsDir(), extraArgs: extra },
    ytdlpCommon(url)
  ));
  const p = spawn(exe("yt-dlp"), args, { windowsHide: true });
  job.status = "downloading";

  let buf = "";
  p.stdout.on("data", d => {
    buf += d.toString("utf8");
    let idx;
    while ((idx = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      const m = /\[download\]\s+([\d.]+)%/.exec(line);
      if (m) { job.percent = Math.max(job.percent, Math.min(99, parseFloat(m[1]))); }
      if (/\[Merger\]|\[ffmpeg\]|Destination:/.test(line)) { /* 合并阶段保持进度 */ }
    }
  });
  let errtail = "";
  p.stderr.on("data", d => { errtail += d.toString("utf8"); });

  p.on("error", e => { job.status = "error"; job.error = "无法启动 yt-dlp：" + e.message; job.stage = ""; });
  p.on("close", async code => {
    if (code !== 0) {
      job.status = "error";
      job.error = ytdlp.classifyError(errtail, errorCtx(url)).message;
      job.stage = "";
      return;
    }
    /* 优先取预期的 id.mp4；站点改了 id 时兜底取本任务目录里最新的 mp4
       （必须限定在 base，否则手机任务失败时可能捡到电脑导入的片子）。
       仅下载模式不能这么干——用户目录里的旧视频会被误认成下载成果，只认快照里没有的新文件。 */
    let abs = "";
    if (saveOnly) {
      abs = dlDir.findSavedFile(base, before);
    } else {
      abs = path.join(base, (meta.id || "").replace(/[^\w.-]/g, "_") + ".mp4");
      if (!fs.existsSync(abs)) {
        try {
          const cands = fs.readdirSync(base).filter(f => f.toLowerCase().endsWith(".mp4"))
            .map(f => ({ f, t: fs.statSync(path.join(base, f)).mtimeMs }))
            .sort((a, b) => b.t - a.t);
          abs = cands[0] ? path.join(base, cands[0].f) : "";
        } catch (e) { abs = ""; }
      }
    }
    if (!abs || !fs.existsSync(abs)) { job.status = "error"; job.error = "下载结束但找不到成品文件"; job.stage = ""; return; }
    const bad = await checkComplete(abs, meta.duration);
    if (bad) { job.status = "error"; job.error = bad; job.stage = ""; return; }
    job.percent = 100; job.status = "done";
    if (saveOnly) {
      /* 纯下载：不登记 /media、不返回给前端 fetch、不创建转写记录 */
      job.savedPath = abs;
      job.savedName = path.basename(abs);
      job.dir = path.dirname(abs);
      job.file = null;
      job.stage = "已保存到文件夹";   /* 覆盖掉探测阶段的残留文案，任务总览要显示终态 */
    } else {
      job.file = "/media/" + registerMedia(abs);
      job.stage = "";   /* 清掉残留，让任务总览落到「下载完成」 */
    }
  });
}

/* 从任意分享文案里抠出第一个 http(s) 链接 */
function extractUrl(t) {
  const m = (t || "").match(/https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/);
  return m ? m[0] : "";
}

/* 解析分享短链的最终落地地址（只跟着跳转拿 URL，不下载内容）。
   抖音短链会落到 ixigua 镜像等 yt-dlp 认不出的落地页，需要先归一化。
   失败或超时原样返回，让 yt-dlp 按旧行为自己处理。 */
async function resolveFinalUrl(url) {
  try {
    const r = await fetch(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(8000) });
    try { if (r.body && typeof r.body.cancel === "function") r.body.cancel(); } catch (e) { /* 取不取消无所谓 */ }
    return r.url || url;
  } catch (e) { return url; }
}

/* ---------- 服务端转写任务队列 ----------
   浏览器里做「提取音轨 → 分段 → 逐段调用」，页面一切到后台就会被冻结，手机上直接中断。
   这里把整条链路搬到服务端：前端只负责上传与轮询，切页面、最小化、息屏都不影响。 */
const TRANSCRIBE_JOBS = {};
/* 任务是谁发起的：电脑端要能一眼看出"这是手机派来的活" */
function jobSrc(destDir) { return destDir === PHONE_DIR ? "phone" : "pc"; }
function newTranscribeJob(meta) {
  const m = meta || {};
  const id = "tr_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  TRANSCRIBE_JOBS[id] = {
    id, status: "queued", phase: "queued", stage: "排队中", percent: 0,
    done: 0, total: 0, result: null, error: null, cancel: false,
    label: String(m.label || "").slice(0, 120),
    title: String(m.title || "").slice(0, 120),
    src: m.src === "phone" ? "phone" : "pc",
    startedAt: Date.now(), phaseStartedAt: Date.now(), segStartedAt: 0,
    segRateMsPerSec: segRateHistory, segSec: 0,
  };
  const keys = Object.keys(TRANSCRIBE_JOBS);
  if (keys.length > 20) { for (const k of keys.slice(0, keys.length - 20)) delete TRANSCRIBE_JOBS[k]; }
  persistState();
  return TRANSCRIBE_JOBS[id];
}
/* 全部转写任务串行执行：同一块显卡同时跑两个 0.9B 推理极易 OOM，
   而转写搬到服务端后，多个页面/多次提交可能同时到达，这里统一排队。 */
const JOB_QUEUE = [];
let jobRunning = false;
function enqueueTranscribeJob(job, file, cfg) {
  job.inputFile = file;        /* 清理缓存时要靠它判断文件是否正在被转写 */
  JOB_QUEUE.push({ job, file, cfg });
  pumpJobs();
}
function pumpJobs() {
  if (jobRunning) return;
  const next = JOB_QUEUE.shift();
  if (!next) return;
  jobRunning = true;
  next.job.stage = "开始处理…";
  runTranscribeJob(next.job, next.file, next.cfg).finally(() => {
    jobRunning = false;
    persistState();       /* 任务终态（结果 / 失败原因）落盘 */
    pumpJobs();
  });
}
function queuePosition(id) {
  const i = JOB_QUEUE.findIndex(x => x.job.id === id);
  return i < 0 ? 0 : i + 1;
}
function runningJob() {
  for (const k in TRANSCRIBE_JOBS) { const j = TRANSCRIBE_JOBS[k]; if (j.status === "running") return j; }
  return null;
}
function jobLabel(j) { return j.title || j.label || j.id; }
/* 排队不能只甩一句"排队中"：手机上看到这句话只会以为卡死了。
   把在跑的是哪个任务、跑到多少百分比一起说清楚。 */
function queueStage(job, pos) {
  const run = runningJob();
  return `排队中 · 第 ${pos} 位 · ` + (run ? `正在处理「${jobLabel(run)}」${jobPercent(run)}%` : "即将开始");
}
function ffmpegBin() { return path.join(getToolsDir(), IS_WIN ? "ffmpeg.exe" : "ffmpeg"); }
function ffprobeBin() { return path.join(getToolsDir(), IS_WIN ? "ffprobe.exe" : "ffprobe"); }
function toolsReady() { return fs.existsSync(ffmpegBin()) && fs.existsSync(ffprobeBin()); }
function resolveMedia(m) {
  if (!m) return null;
  if (MEDIA[m]) return MEDIA[m];
  let k = String(m);
  if (k.startsWith("/media/")) k = k.slice("/media/".length).split("?")[0];
  try { k = decodeURIComponent(k); } catch (e) {}
  if (MEDIA[k]) return MEDIA[k];
  /* 登记表是内存的，服务一重启就清空：手机上老记录点「重试转写」会报"媒体不存在"，
     而同一文件用 /media/<文件名> 播放却是通的（streamMedia 有这条兜底）。
     两边口径对齐，暴露面没有扩大——播放本来就能按文件名取下载目录里的文件。
     仍然只认 basename、仍然要求落在 DL_DIR 内，不给 ../ 留口子。 */
  const guess = path.join(DL_DIR, path.basename(k));
  if (guess.startsWith(DL_DIR) && fs.existsSync(guess)) return guess;
  return null;
}
function runBin(bin, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", d => { out += d.toString("utf8"); });
    p.stderr.on("data", d => { err += d.toString("utf8"); });
    p.on("error", e => reject(new Error("无法启动 " + path.basename(bin) + "：" + e.message)));
    p.on("close", code => code === 0
      ? resolve(out)
      : reject(new Error(path.basename(bin) + " 失败：" + ((err.split(/\r?\n/).filter(Boolean).slice(-1)[0]) || code))));
  });
}
const JOB_SEG_SEC = 180;   /* 与前端保持一致的 3 分钟分段 */
async function probeDuration(file) {
  const out = await runBin(ffprobeBin(), ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file]);
  const d = parseFloat(String(out).trim());
  return isFinite(d) && d > 0 ? d : 0;
}
/* 下载完整性校验：yt-dlp 退出码 0 + 文件存在，并不等于内容完整。
   CDN 掐线、分片丢失都会留下一个能创建但缺尾巴的文件；实测截断的 mp4 会让
   ffprobe 直接以 "moov atom not found" 非零退出，所以「解析失败」本身就是残缺信号，
   不能当成「无法判断」放过去——否则手机缓存到的永远是源头就残缺的片子。 */
const DUR_TOL_SEC = 3, DUR_TOL_RATIO = 0.02;
async function checkComplete(abs, declaredSec) {
  if (!abs || !fs.existsSync(abs)) return "下载结束但没有成品文件";
  if (!fs.existsSync(ffprobeBin())) return "";        /* 工具缺失不该判文件死刑，交给后续步骤暴露 */
  let actual = 0;
  try { actual = await probeDuration(abs); }
  catch (e) { return "视频文件无法解析（下载被截断或已损坏），请重试"; }
  if (!actual) return "视频时长解析为 0，疑似下载不完整，请重试";
  if (!(declaredSec > 0)) return "";                   /* 站点没给标称时长，无从比对 */
  const tol = Math.max(DUR_TOL_SEC, declaredSec * DUR_TOL_RATIO);
  if (actual < declaredSec - tol) {
    return `下载不完整（实际 ${Math.round(actual)} 秒 / 页面标称 ${Math.round(declaredSec)} 秒），请重试`;
  }
  return "";
}
async function transcribeWav(cfg, wavPath) {
  const buf = fs.readFileSync(wavPath);
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type: "audio/wav" }), path.basename(wavPath));
  fd.append("model", cfg.model || "whisper-1");
  fd.append("response_format", "verbose_json");
  if (cfg.language) fd.append("language", cfg.language);
  const headers = {};
  if (cfg.apiKey) headers.Authorization = "Bearer " + cfg.apiKey;
  const r = await fetch(cfg.baseURL + "/audio/transcriptions", {
    method: "POST", headers, body: fd, redirect: "manual",
    signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  });
  if (redirectBlocked(r.status)) throw new Error("接口返回重定向，已按安全策略拒绝（否则可以借 302 跳进内网）");
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!r.ok) throw new Error(json.error?.message || json.message || json.raw || ("HTTP " + r.status));
  return json;
}
/* ---------- 转写进度：骨架按已完成段数，段内只用本任务实测值平滑 ----------
   算术本身挪到 web/progress.js，好让冒烟测试能直接断言"第一段不许超前"
   "封顶不得越过下一段锚点"这类不变量，而不是靠跑一次真转写肉眼看曲线。 */
const { PCT, jobPercent, liveStage } = require("./progress");
/* 实测速率跨任务、跨重启保留：新任务的第一段仍按最近的历史速率给个粗估计。 */
let segRateHistory = Number(ai.metric("segRateMsPerSec")) || 0;

/* ---------- 进程内状态的轻量持久化 ----------
   MEDIA / TRANSCRIBE_JOBS 原本只在内存里，电脑一重启媒体 key 与任务结果全丢：
   手机上重试报「媒体不存在」，PC 上存了 jobId 也查不到任何状态。
   这里把「媒体登记 + 任务结果」写到可写目录，重启后恢复：
   · 已完成的转写结果仍能被三端取回
   · 未跑完的任务明确标成「已中断」，不假装还在跑
   · 媒体 key 继续有效，链接导入的转写不必重新上传
   不恢复 GPU 执行现场（进程都没了），只恢复状态与结果。 */
/* 冒烟测试通过 AI_TINGJI_SERVER_STATE 指到临时独占文件，避免写脏开发机状态 */
const STATE_FILE = process.env.AI_TINGJI_SERVER_STATE || path.join(appRoot(), ".server-state.json");
function isSafeMediaPath(p) {
  if (typeof p !== "string" || !path.isAbsolute(p) || p.indexOf("\0") >= 0) return false;
  const roots = [os.homedir(), DL_DIR, appRoot()];
  return roots.some(r => {
    try {
      const rr = path.resolve(r);
      return p === rr || p.startsWith(rr + path.sep);
    } catch (e) { return false; }
  });
}
function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) || {}; }
  catch (e) { return {}; }
}
function writeStateNow() {
  try {
    const media = {};
    for (const k of Object.keys(MEDIA)) {
      const p = MEDIA[k];
      if (!isSafeMediaPath(p)) continue;
      try { if (fs.existsSync(p)) media[k] = p; } catch (e) {}
    }
    const jobs = {};
    for (const id of Object.keys(TRANSCRIBE_JOBS)) {
      const j = TRANSCRIBE_JOBS[id];
      jobs[id] = {
        id, status: j.status, phase: j.phase, stage: j.stage, percent: j.percent,
        done: j.done, total: j.total, label: j.label, title: j.title, src: j.src,
        startedAt: j.startedAt, error: j.error || null,
        result: j.status === "done" ? (j.result || null) : null,
      };
    }
    const data = JSON.stringify({ savedAt: Date.now(), media, jobs });
    const tmp = STATE_FILE + ".tmp";
    fs.writeFileSync(tmp, data, "utf8");
    try { fs.renameSync(tmp, STATE_FILE); }
    catch (e) { fs.writeFileSync(STATE_FILE, data, "utf8"); }
  } catch (e) { /* 状态写失败不能影响转写主流程 */ }
}
let stateTimer = null;
function persistState() {
  if (stateTimer) clearTimeout(stateTimer);
  stateTimer = setTimeout(() => { stateTimer = null; writeStateNow(); }, 500);
}
process.on("exit", () => {
  if (stateTimer) { clearTimeout(stateTimer); stateTimer = null; writeStateNow(); }
});
/* 启动时恢复：只认仍存在、且落在允许目录内的媒体文件 */
(function restoreState() {
  const s = readState();
  for (const [k, p] of Object.entries(s.media || {})) {
    if (!isSafeMediaPath(p)) continue;
    try { if (!fs.existsSync(p)) continue; } catch (e) { continue; }
    MEDIA[k] = p;
    const n = Number(String(k).replace(/^m/, ""));
    if (Number.isFinite(n) && n > MEDIA_SEQ) MEDIA_SEQ = n;
  }
  for (const [id, j] of Object.entries(s.jobs || {})) {
    if (!j || typeof j !== "object") continue;
    const wasRunning = j.status === "queued" || j.status === "running";
    TRANSCRIBE_JOBS[id] = {
      id, status: wasRunning ? "error" : (j.status || "error"),
      phase: wasRunning ? "interrupted" : (j.phase || ""),
      stage: wasRunning ? "已中断（电脑重启）" : (j.stage || ""),
      percent: wasRunning ? 0 : (j.percent || 0),
      done: j.done || 0, total: j.total || 0,
      label: j.label || "", title: j.title || "", src: j.src === "phone" ? "phone" : "pc",
      startedAt: j.startedAt || Date.now(),
      error: wasRunning ? "电脑重启，任务已中断；请重新发起转写" : (j.error || null),
      result: j.status === "done" ? (j.result || null) : null,
      cancel: false, inputFile: null,
      phaseStartedAt: Date.now(), segStartedAt: 0,
      segRateMsPerSec: segRateHistory, segSec: 0,
    };
  }
  const nm = Object.keys(MEDIA).length, nj = Object.keys(TRANSCRIBE_JOBS).length;
  if (nm || nj) console.log(`[state] 恢复 ${nm} 个媒体登记 / ${nj} 条任务状态`);
})();
function setJobPhase(job, phase, stage) {
  job.phase = phase;
  if (stage) job.stage = stage;
  job.phaseStartedAt = Date.now();
  if (phase === "audio") job.percent = PCT.audio;
  /* 段内时钟单独一个字段：重试和「段刚完成、下一段还没开始」都不该让进度倒退 */
  if (phase === "segment") { job.percent = PCT.seg; job.segStartedAt = Date.now(); }
}
/* 第一段没有任何实测速率，进度条会停着不动几分钟——那就让文案自己说话。
   三端显示的都是 stage 字段，所以在这里补就够了，不用改任何界面。 */
/* 分段转写时模型每段都返回"本段内从 0 开始"的相对时间戳。下面拼 segments 加了
   i*JOB_SEG_SEC 偏移，但拼 text 早期漏了，于是 3 分钟以上的视频里 result.text 会出现
   多次时间戳回退——末句"我们下个视频见"标着 149 秒，AI 纪要的时间轴只能跟着错。
   这里把每段的 [数字] 时间标记统一平移到全片绝对时间。 */
function offsetTsText(text, offSec) {
  if (!text || !offSec) return text || "";
  return text.replace(/\[(\d+(?:\.\d+)?)\]/g,
    (m, n) => "[" + (Math.round((parseFloat(n) + offSec) * 100) / 100) + "]");
}

async function runTranscribeJob(job, inputFile, cfg) {
  ensureDLDir();
  const tmpDir = fs.mkdtempSync(path.join(DL_DIR, "job_"));
  try {
    if (job.cancel) throw new Error("已中止");
    job.status = "running";
    setJobPhase(job, "audio", "提取音轨…");
    const full = path.join(tmpDir, "full.wav");
    await runBin(ffmpegBin(), ["-y", "-i", inputFile, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", full]);
    const dur = await probeDuration(full);
    if (!dur) throw new Error("无法获取音频时长（文件可能没有音轨）");
    const total = Math.max(1, Math.ceil(dur / JOB_SEG_SEC));
    job.total = total;
    let textAll = "", segsAll = [], anySeg = false;
    for (let i = 0; i < total; i++) {
      if (job.cancel) throw new Error("已中止");
      /* 最后一段通常不足 180 秒，按本段真实长度估时间，否则短视频的进度会一路低估 */
      job.segSec = Math.max(1, Math.min(JOB_SEG_SEC, dur - i * JOB_SEG_SEC));
      setJobPhase(job, "segment", `AI 转写中 · 第 ${i + 1}/${total} 段…`);
      const seg = path.join(tmpDir, `seg${i + 1}.wav`);
      await runBin(ffmpegBin(), ["-y", "-i", full, "-ss", String(i * JOB_SEG_SEC), "-t", String(JOB_SEG_SEC), "-f", "wav", seg]);
      let j = null, lastErr = null;
      const segT0 = Date.now();
      for (let a = 1; a <= 3; a++) {
        if (job.cancel) throw new Error("已中止");
        try { j = await transcribeWav(cfg, seg); break; }
        catch (e) {
          lastErr = e;
          if (a < 3) { job.stage = `第 ${i + 1}/${total} 段失败，重试 ${a}/3…`; await new Promise(r => setTimeout(r, 3000 * a)); }
        }
      }
      if (!j) throw lastErr || new Error("转写失败");
      const rate = (Date.now() - segT0) / job.segSec;
      job.segRateMsPerSec = job.segRateMsPerSec ? Math.round(job.segRateMsPerSec * 0.6 + rate * 0.4) : Math.round(rate);
      /* 记下这一段的真实墙钟耗时：段内平滑只认这个，不认跨任务的历史值 */
      (job.segTimes || (job.segTimes = [])).push(Date.now() - segT0);
      segRateHistory = job.segRateMsPerSec;
      ai.metric("segRateMsPerSec", segRateHistory);
      textAll += offsetTsText(j.text || "", i * JOB_SEG_SEC) + (j.text ? "\n" : "");
      if (j.segments && j.segments.length) {
        anySeg = true;
        for (const s of j.segments) {
          if (!(s.text || "").trim()) continue;
          segsAll.push({ start: (s.start || 0) + i * JOB_SEG_SEC, end: (s.end || 0) + i * JOB_SEG_SEC, text: (s.text || "").trim() });
        }
      }
      job.done = i + 1;
      job.segStartedAt = 0;
      job.percent = PCT.seg + Math.floor((PCT.segEnd - PCT.seg) * job.done / job.total);
    }
    job.result = { text: textAll.trim(), segments: anySeg ? segsAll : null };
    job.status = "done"; job.phase = "done"; job.percent = 100; job.stage = "完成";
    console.log(`[job ${job.id}] 完成 ${total} 段，${(job.result.text || "").length} 字符`);
  } catch (e) {
    job.status = "error"; job.error = e.message; job.stage = "失败";
    console.log(`[job ${job.id}] 失败：${e.message}`);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
}

/* ---------- 手机端下载分目录管理 ----------
   手机只是借电脑跑腿：视频最终会缓存到手机本地，电脑这份留着纯属负担。
   所以手机来源的下载单独放 DL_DIR/phone，电脑自己导入的留在根目录，
   互不影响，电脑侧可以一键清空。 */
const PHONE_KEEP_MS = 180000;      /* 3 分钟内动过的文件视为正在用 */
const MEDIA_EXT = /\.(mp4|m4v|mov|webm|mkv)$/i;
function inUsePaths() {
  const s = new Set();
  for (const j of Object.values(JOBS)) {
    if (j.status !== "probing" && j.status !== "downloading") continue;
    const p = j.file ? resolveMedia(j.file) : null;
    if (p) s.add(p);
  }
  for (const j of Object.values(TRANSCRIBE_JOBS)) {
    if (j.status !== "queued" && j.status !== "running") continue;
    if (j.inputFile) s.add(j.inputFile);
  }
  return s;
}
function phoneCacheStat() {
  let files = [];
  try {
    files = fs.readdirSync(PHONE_DIR).filter(f => MEDIA_EXT.test(f)).map(f => {
      const p = path.join(PHONE_DIR, f);
      let size = 0, mtime = 0;
      try { const st = fs.statSync(p); size = st.size; mtime = st.mtimeMs; } catch (e) {}
      return { name: f, path: p, size, mtime };
    });
  } catch (e) {}
  return { dir: PHONE_DIR, count: files.length, bytes: files.reduce((a, x) => a + x.size, 0), files };
}
function clearPhoneCache() {
  const busy = inUsePaths(), now = Date.now();
  const st = phoneCacheStat();
  let removed = 0, bytes = 0, skipped = 0;
  const skipDetail = [];
  for (const x of st.files) {
    if (busy.has(x.path)) { skipped++; skipDetail.push({ name: x.name, why: "in-use" }); continue; }
    if (now - x.mtime < PHONE_KEEP_MS) { skipped++; skipDetail.push({ name: x.name, why: "too-recent" }); continue; }
    try { fs.unlinkSync(x.path); removed++; bytes += x.size; }
    catch (e) { skipped++; skipDetail.push({ name: x.name, why: e.code || "error" }); }
  }
  for (const k of Object.keys(MEDIA)) {        /* 登记表里的死链顺手清掉 */
    try { if (!fs.existsSync(MEDIA[k])) delete MEDIA[k]; } catch (e) {}
  }
  console.log(`[phone-cache] 清理 ${removed} 个 / 释放 ${(bytes / 1048576).toFixed(1)}MB，跳过 ${skipped} 个`,
    skipDetail.length ? JSON.stringify(skipDetail) : '');
  persistState();       /* 登记表里的死链被清掉，落盘状态也要跟着更新 */
  return { removed, bytes, skipped, skipDetail };
}
/* 上次进程被强杀会留下 job_ 转写临时目录；新进程里不可能有在跑的任务，直接回收 */
function purgeStaleJobDirs() {
  try {
    const now = Date.now();
    const dirs = fs.readdirSync(DL_DIR).filter(d => d.startsWith("job_"));
    let n = 0;
    for (const d of dirs) {
      const p = path.join(DL_DIR, d);
      try { if (now - fs.statSync(p).mtimeMs > 600000) { fs.rmSync(p, { recursive: true, force: true }); n++; } } catch (e) {}
    }
    if (n) console.log(`[cleanup] 回收 ${n} 个残留转写目录`);
  } catch (e) {}
}

/* ---------- AI 纪要异步任务 ----------
   长视频要走分段 map-reduce，几十秒到几分钟，不能占着一次 HTTP 请求不放，
   所以沿用转写任务那套「提交 → 轮询 → 段内进度」的形状。 */
const AI_JOBS = {};
function newAiJob() {
  const id = "ai_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  AI_JOBS[id] = { id, status: "running", stage: "准备中…", percent: 1, done: 0, total: 0, result: null, error: null, startedAt: Date.now() };
  const keys = Object.keys(AI_JOBS);
  if (keys.length > 20) { for (const k of keys.slice(0, keys.length - 20)) delete AI_JOBS[k]; }
  return AI_JOBS[id];
}
async function runAiMinutesJob(job, cfg, input, ip) {
  try {
    const minutes = await ai.generateMinutes(cfg, input, (done, total, stage) => {
      job.done = done; job.total = total;
      if (stage) job.stage = stage;
      if (total > 0) job.percent = Math.min(96, Math.round(done / total * 96));
    });
    ai.quotaCommit("minutes", ip);
    job.result = minutes; job.status = "done"; job.percent = 100; job.stage = "完成";
    console.log(`[ai minutes ${job.id}] 完成：${(minutes.points || []).length} 要点 / ${(minutes.sections || []).length} 段`);
  } catch (e) {
    /* 失败不写 100%，percent 停在最后一个真实进度 */
    job.status = "error"; job.error = e.message || "纪要生成失败"; job.stage = "失败";
    console.log(`[ai minutes ${job.id}] 失败：${job.error}`);
  }
}

const server = http.createServer(async (req, res) => {
  /* 同源守卫：所有请求（含静态文件）统一在此拦截跨站来源 */
  res.__origin = req.headers.origin || "";
  if (res.__origin && !allowedOrigin(res.__origin, req.headers.host)) {
    return sendJSON(res, 403, { error: "跨站请求已被拒绝：请配置 ALLOWED_ORIGINS" });
  }
  /* OPTIONS 预检不携带凭据且不执行任何操作，先放行，避免公网场景 CORS 预检被 401 卡死 */
  if (req.method === "OPTIONS") return sendJSON(res, 200, { ok: true });
  /* 静态页面必须先允许打开，否则用户无法进入设置页填写令牌；
     API 与媒体资源仍强制令牌（本机/私有网段免）。 */
  const protectedPath = req.url.startsWith("/api/") || req.url.startsWith("/media/");
  if (protectedPath && !authorized(req)) {
    return sendJSON(res, 401, { error: "需要访问令牌" });
  }

  /* ---------- 发起下载 ---------- */
  if (req.method === "POST" && req.url === "/api/download") {
    try {
      const raw = await readBody(req, 2);
      const body = JSON.parse(raw.toString("utf8"));
      const { url, browser } = body;
      let cleanUrl = extractUrl(url) || (url || "").trim();
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
        return sendJSON(res, 400, { error: "请输入合法的视频链接（可直接粘贴整段分享文案）" });
      }
      /* 抖音分享短链先解析真实落地地址：可能跳到 ixigua 镜像页（yt-dlp 认不出），
         归一化成 /video/<id> 形式后才能进到正确的识别与 Cookie 提示阶段。 */
      if (/^https?:\/\/v\.douyin\.com\//i.test(cleanUrl)) {
        cleanUrl = sites.normalizeUrl(await resolveFinalUrl(cleanUrl));
      } else {
        cleanUrl = sites.normalizeUrl(cleanUrl);
      }
      /* 仅下载只认本机请求：手机 / 远程不能把文件写到电脑上的任意目录。
         远程即使传 mode=save 也按原来的导入流程处理，行为不变。 */
      const saveOnly = body.mode === "save" && isLocalReq(req);
      let destDir;
      if (saveOnly) {
        const v = dlDir.resolveDir(body.dir);
        if (!v.ok) return sendJSON(res, 400, { error: "保存位置不可用：" + v.error });
        destDir = v.dir;
      } else {
        /* 非本机来源 = 手机（或远程）请求，落到 phone/ 子目录，便于电脑一键卸负担 */
        destDir = isLocalReq(req) ? DL_DIR : PHONE_DIR;
      }
      ensureDLDir(destDir);

      const site = sites.detectSite(cleanUrl);
      const ALLOWED_BROWSER = ["chrome", "edge", "firefox", "brave", "chromium", "opera", "vivaldi", "safari"];
      const br = String(browser || "").toLowerCase();
      const cargs = ALLOWED_BROWSER.includes(br) ? ["--cookies-from-browser", br] : cookieArgs();

      /* 抖音网页版没有 fresh cookies 时 yt-dlp 必定失败（实测），
         所以桌面 Electron 的内置浏览器截流是它的主路径。
         两条链路都允许截流：仅下载把成品搬到用户目录、不登记 /media、不转写；
         截流失败自动回退 yt-dlp + Cookie，不再一次失败就终止。 */
      const canCapture = site.key === "douyin" && typeof global.__douyinFetcher === "function";
      if (!canCapture && !toolsExist(getToolsDir())) {
        return sendJSON(res, 500, { error: "未找到 tools/yt-dlp.exe，请先将 yt-dlp / ffmpeg 放入项目 tools 目录" });
      }

      const job = newJob();
      job.dir = destDir; job.src = jobSrc(destDir);
      job.mode = saveOnly ? "save" : "import";
      job.site = site.key; job.engine = canCapture ? "capture" : "ytdlp";
      sendJSON(res, 200, { job: job.id, mode: job.mode, dir: destDir, site: site.key, engine: job.engine });

      const onProg = (pct, note) => {
        if (typeof pct === "number") job.percent = Math.max(2, Math.min(99, pct));
        if (note) job.stage = note;
      };

      if (canCapture) {
        job.status = "downloading"; job.percent = 2; job.stage = "正在打开视频页面…";
        (async () => {
          try {
            const r = await global.__douyinFetcher(cleanUrl, onProg, destDir);
            job.capturedMedia = r.file || "";
            const abs = resolveMedia(r.file);
            if (!abs || !fs.existsSync(abs)) throw new Error("内置浏览器没拿到成品文件");
            const bad = await checkComplete(abs, r.duration);
            if (bad) throw new Error(bad);
            job.title = r.title || ""; job.duration = r.duration || 0;
            if (saveOnly) {
              /* 截流器写死 dy_xxx.mp4 并登记 /media；仅下载要搬到用户文件夹、
                 用可读标题命名，且把 /media 登记撤掉，绝不进入转写链路。 */
              const saved = dlDir.placeCapturedFile(abs, destDir, r.title);
              unregisterMedia(r.file);
              job.savedPath = saved; job.savedName = path.basename(saved);
              job.dir = destDir; job.file = null; job.stage = "已保存到文件夹";
            } else {
              job.file = r.file; job.stage = "";
            }
            job.percent = 100; job.status = "done";
          } catch (e) {
            job.captureError = e && e.message ? e.message : String(e);
            job.stage = "内置浏览器截流未成功，正在改用 yt-dlp…";
            job.percent = 2;
            runYtdlpFlow(job, cleanUrl, cargs, destDir, saveOnly);
          }
        })();
        return;
      }
      runYtdlpFlow(job, cleanUrl, cargs, destDir, saveOnly);
    } catch (e) {
      return sendJSON(res, 500, { error: "下载请求失败：" + e.message });
    }
    return;
  }

  /* ---------- 仅下载：默认保存位置 / 目录可写校验 ----------
     GET 只回显系统「下载」文件夹，不含任何隐私；POST 会真写一次探针文件确认可写，
     所以只许电脑本机调用，手机不能拿来探测这台机器的目录结构。 */
  if (req.url.split("?")[0] === "/api/download/dir") {
    if (req.method === "GET") {
      return sendJSON(res, 200, { defaultDir: defaultDownloadDir(), tempDir: DL_DIR });
    }
    if (req.method === "POST") {
      if (!isLocalReq(req)) return sendJSON(res, 403, { error: "保存位置只能在电脑本机校验" });
      try {
        const raw = await readBody(req, 1);
        let body = {};
        try { body = JSON.parse(raw.toString("utf8")); } catch (e) { /* 空体也当默认目录 */ }
        const v = dlDir.resolveDir(body.dir);
        if (!v.ok) return sendJSON(res, 400, { ok: false, error: v.error });
        return sendJSON(res, 200, { ok: true, dir: v.dir, isDefault: !body.dir });
      } catch (e) {
        return sendJSON(res, 500, { error: "目录校验失败：" + e.message });
      }
    }
  }

  /* ---------- 查询下载进度 ---------- */
  if (req.method === "GET" && req.url.startsWith("/api/download/status")) {
    const q = new URL(req.url, "http://localhost").searchParams;
    const job = JOBS[q.get("job")];
    if (!job) return sendJSON(res, 404, { error: "任务不存在或已过期" });
    return sendJSON(res, 200, {
      status: job.status, percent: Math.round(job.percent), title: job.title,
      duration: job.duration, file: job.file, error: job.error, stage: job.stage || "",
      phone: job.dir === PHONE_DIR,
      mode: job.mode || "import", savedPath: job.savedPath || "", savedName: job.savedName || "", dir: job.dir || "",
      site: job.site || "other", engine: job.engine || "ytdlp", captureError: job.captureError || "",
      capturedMedia: job.capturedMedia || "",
    });
  }

  /* ---------- 监听目录：配置读写 & 拉取待导入 ---------- */
  if (req.method === "GET" && req.url.startsWith("/api/lan/info")) {
    logProbe(req);   /* 诊断：记录谁在探测本服务（手机自动发现是否到达电脑） */
    return sendJSON(res, 200, lanInfo(req));
  }

  if (req.method === "GET" && req.url.startsWith("/api/watch/config")) {
    return sendJSON(res, 200, { enabled: !!WATCH.enabled, dir: WATCH.dir || "", defaultDir: defaultDownloadDir() });
  }
  /* ---------- 本机模型服务状态（供 PC 端状态灯轮询） ---------- */
  if (req.method === "GET" && req.url.startsWith("/api/model/status")) {
    return sendJSON(res, 200, await modelStatus());
  }

  /* ---------- 手机端下载占用 / 一键清理 ---------- */
  if (req.method === "GET" && req.url.startsWith("/api/phone/cache")) {
    const st = phoneCacheStat();
    return sendJSON(res, 200, { dir: st.dir, count: st.count, bytes: st.bytes });
  }
  /* 路由比较要剥掉查询串：withToken() 会把令牌拼在 ?token= 上，精确匹配会 404 */
  if (req.method === "POST" && req.url.split("?")[0] === "/api/phone/cache/clear") {
    /* 删除类操作不给局域网免令牌：私有网段免令牌是为了省抄令牌的麻烦，不该顺手能清库 */
    if (AUTH_TOKEN && !isLocalReq(req)) return sendJSON(res, 401, { error: "清空手机端下载需在电脑本机操作" });
    return sendJSON(res, 200, clearPhoneCache());
  }

  /* ---------- 版本信息（页面显示用，不含任何敏感配置）---------- */
  if (req.method === "GET" && req.url.split("?")[0] === "/api/version") {
    return sendJSON(res, 200, { ok: true, version: APP_VERSION });
  }

  /* ---------- AI 纪要 / 问答（生成只在服务端一处，三端只渲染）---------- */
  if (req.method === "GET" && req.url.startsWith("/api/ai/status")) {
    return sendJSON(res, 200, ai.status());
  }
  /* 手机直连要填 Key，五十多个字符在手机上敲不现实，所以给一次同步机会。
     Key 是凭据：不能靠「私有网段免令牌」就把它交给同一 Wi-Fi 里的任意设备。
     规则 = 电脑本机免令牌可用；手机必须带着配对时拿到的有效令牌
     （Android 端 Api.url() 会自动附上 prefs.token，功能不受影响）。 */
  if (req.method === "GET" && req.url.split("?")[0] === "/api/ai/key") {
    const allowKey = isLocalReq(req) || (!!AUTH_TOKEN && tokenFrom(req) === AUTH_TOKEN);
    if (!allowKey) return sendJSON(res, 403, { error: "大模型 Key 只向电脑本机或已配对的手机下发" });
    const c = ai.config();
    if (!c.enabled) return sendJSON(res, 409, { error: "电脑端尚未配置大模型" });
    console.log("[ai] 已向 " + (req.socket.remoteAddress || "?") + " 下发大模型 Key（令牌校验通过）");
    return sendJSON(res, 200, { ok: true, base: c.base, model: c.model, key: c.key });
  }

  /* ---------- 下载代理 ----------
     读只回掩码后的地址：代理 URL 可能带账号密码，那玩意儿和 API Key 同级。
     写沿用 AI 配置那条边界——只许本机，局域网即使有令牌也不能改。 */
  if (req.method === "GET" && req.url.split("?")[0] === "/api/ytdlp/proxy") {
    const p = currentProxy();
    return sendJSON(res, 200, {
      ok: true, configured: !!p, display: ytdlp.maskProxy(p),
      fromEnv: !!(process.env.AI_TINGJI_YTDLP_PROXY || "").trim(),
    });
  }
  if (req.method === "POST" && req.url.split("?")[0] === "/api/ytdlp/proxy") {
    if (!isLocalReq(req)) return sendJSON(res, 403, { error: "下载代理只能在电脑本机修改" });
    try {
      const raw = await readBody(req, 1);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      const saved = ytdlp.saveProxy(PROXY_FILE, body.proxy);
      return sendJSON(res, 200, { ok: true, configured: !!saved, display: ytdlp.maskProxy(saved) });
    } catch (e) { return sendJSON(res, 400, { error: e.message }); }
  }
  if (req.method === "POST" && req.url.split("?")[0] === "/api/ai/config") {
    /* 写 Key 只允许本机：局域网能改配置就等于能拿走/换掉大模型账号 */
    if (!isLocalReq(req)) return sendJSON(res, 403, { error: "AI 配置只能在电脑本机修改" });
    try {
      const raw = await readBody(req, 1);
      return sendJSON(res, 200, ai.saveConfig(JSON.parse(raw.toString("utf8"))));
    } catch (e) { return sendJSON(res, e.status || 500, { error: e.message }); }
  }
  if (req.method === "POST" && req.url.split("?")[0] === "/api/ai/test") {
    if (!isLocalReq(req)) return sendJSON(res, 403, { error: "连接测试只能在电脑本机发起" });
    try {
      return sendJSON(res, 200, await ai.testConnection());
    } catch (e) { return sendJSON(res, e.status || 502, { error: e.message }); }
  }
  if (req.method === "POST" && req.url.split("?")[0] === "/api/ai/minutes") {
    const cfg = ai.config();
    try {
      if (!cfg.enabled) return sendJSON(res, 503, { error: "尚未配置大模型：请在电脑端「设置 → AI 纪要 / 问答」填写接口地址与 Key" });
      const raw = await readBody(req, 1);
      const input = JSON.parse(raw.toString("utf8"));
      const ip = String(req.socket.remoteAddress || "?");
      /* 先查缓存：命中不花钱，也就不该吃掉日配额（否则反复翻看会把额度耗光） */
      const cached = ai.cachedMinutes(cfg, input);
      if (cached) return sendJSON(res, 200, Object.assign({ ok: true, cached: true }, cached));
      const denied = ai.quotaGuard(cfg, "minutes", ip);
      if (denied) return sendJSON(res, 429, { error: denied });
      if (String(input.transcript || "").length <= cfg.maxInChars) {
        const minutes = await ai.generateMinutes(cfg, input);
        ai.quotaCommit("minutes", ip);
        return sendJSON(res, 200, Object.assign({ ok: true }, minutes));
      }
      const job = newAiJob();
      sendJSON(res, 200, { job: job.id, async: true });
      runAiMinutesJob(job, cfg, input, ip);
      return;
    } catch (e) {
      return sendJSON(res, e.status || 500, { error: e.message || "纪要生成失败" });
    }
  }
  if (req.method === "GET" && req.url.startsWith("/api/ai/minutes/status")) {
    const q = new URL(req.url, "http://localhost").searchParams;
    const job = AI_JOBS[q.get("job")];
    if (!job) return sendJSON(res, 404, { error: "任务不存在或已过期" });
    return sendJSON(res, 200, { status: job.status, stage: job.stage, percent: job.percent, done: job.done, total: job.total, result: job.result, error: job.error });
  }
  if (req.method === "POST" && req.url.split("?")[0] === "/api/ai/ask") {
    const cfg = ai.config();
    try {
      if (!cfg.enabled) return sendJSON(res, 503, { error: "尚未配置大模型：请在电脑端「设置 → AI 纪要 / 问答」填写接口地址与 Key" });
      const raw = await readBody(req, 1);
      const input = JSON.parse(raw.toString("utf8"));
      const ip = String(req.socket.remoteAddress || "?");
      const denied = ai.quotaGuard(cfg, "ask", ip);
      if (denied) return sendJSON(res, 429, { error: denied });
      const r = await ai.ask(cfg, input);
      ai.quotaCommit("ask", ip);
      return sendJSON(res, 200, Object.assign({ ok: true }, r));
    } catch (e) {
      return sendJSON(res, e.status || 500, { error: e.message || "问答失败" });
    }
  }
  if (req.method === "POST" && req.url === "/api/watch") {
    try {
      const raw = await readBody(req, 2);
      const body = JSON.parse(raw.toString("utf8") || "{}");
      const enabled = !!body.enabled;
      let dir = (body.dir || "").trim();
      if (enabled && !dir) dir = defaultDownloadDir();
      /* 目录白名单：拒绝家目录 / 下载缓存目录之外的路径，防止任意目录穿越读取 */
      if (enabled && !isAllowedWatchDir(dir)) {
        return sendJSON(res, 400, {
          error: "该目录不允许监听（仅允许家目录下的子目录，如 Downloads）。" +
                 "如确需放开，请设置环境变量 AI_TINGJI_WATCH_ALLOW 指向允许的父目录后重启服务。",
        });
      }
      const dirChanged = dir !== WATCH.dir;
      const wasEnabled = WATCH.enabled;
      WATCH.enabled = enabled;
      WATCH.dir = dir;
      if (enabled && (!wasEnabled || dirChanged || !WATCH.since)) WATCH.since = Date.now(); // 仅在首次开启/换目录时重置基线
      saveWatchConfig();
      return sendJSON(res, 200, { enabled: WATCH.enabled, dir: WATCH.dir, defaultDir: defaultDownloadDir() });
    } catch (e) { return sendJSON(res, 500, { error: "保存监听配置失败：" + e.message }); }
  }
  if (req.method === "GET" && req.url.startsWith("/api/watch/pending")) {
    return sendJSON(res, 200, { items: scanWatch() });
  }

  /* ---------- 流式回传下载好的媒体 ---------- */
  if (req.method === "GET" && req.url.startsWith("/media/")) {
    const name = decodeURIComponent(req.url.slice("/media/".length).split("?")[0]);
    return streamMedia(req, res, name);
  }

  /* ---------- 转写代理 ---------- */
  if (req.method === "POST" && req.url === "/api/transcribe") {
    try {
      const raw = await readBody(req);
      const { filename, mime, dataBase64, config } = JSON.parse(raw.toString("utf8"));
      const cfg = config || {};
      const baseURL = (cfg.baseURL || "").replace(/\/+$/, "");
      const apiKey = cfg.apiKey || "";
      const model = cfg.model || "whisper-1";

      if (!baseURL) {
        return sendJSON(res, 400, { error: "缺少 baseURL，请先在页面右上角「设置」中配置接口地址" });
      }
      /* baseURL 由前端传入，服务端会照直发起请求 —— 光挡协议挡不住打内网，见 guardProxyURL */
      const guard = await guardProxyURL(baseURL);
      if (!guard.ok) return sendJSON(res, 400, { error: guard.reason });
      if (!dataBase64) {
        return sendJSON(res, 400, { error: "缺少音频数据" });
      }

      const buf = Buffer.from(dataBase64, "base64");
      const fd = new FormData();
      fd.append("file", new Blob([buf], { type: mime || "application/octet-stream" }), filename || "audio.mp3");
      fd.append("model", model);
      fd.append("response_format", "verbose_json");
      if (cfg.language) fd.append("language", cfg.language);

      const url = baseURL + "/audio/transcriptions";
      const started = Date.now();
      const headers = {};
      if (apiKey) headers.Authorization = "Bearer " + apiKey;   // 本地服务无需 Key
      const r = await fetch(url, {
        method: "POST",
        headers,
        body: fd,
        redirect: "manual",
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });
      if (redirectBlocked(r.status)) {
        return sendJSON(res, 400, { error: "接口返回重定向，已按安全策略拒绝（否则可以借 302 跳进内网）" });
      }

      const text = await r.text();
      let json;
      try { json = JSON.parse(text); } catch { json = { raw: text }; }

      if (!r.ok) {
        const msg = json.error?.message || json.message || json.raw || `HTTP ${r.status}`;
        return sendJSON(res, r.status, { error: `转写接口返回错误：${msg}` });
      }
      console.log(`[transcribe] ${filename} -> ${model} (${buf.length / 1048576}MB, ${((Date.now() - started) / 1000).toFixed(1)}s)`);
      return sendJSON(res, 200, json);
    } catch (e) {
      return sendJSON(res, 502, { error: "代理请求失败：" + e.message });
    }
  }

  /* ---------- 上传原文件（二进制流式落盘，绕开 base64 与 JSON 请求体限制） ---------- */
  if (req.method === "POST" && req.url === "/api/upload") {
    ensureDLDir();
    const rawName = String(req.headers["x-filename"] || "upload.bin");
    let name; try { name = decodeURIComponent(rawName); } catch (e) { name = rawName; }
    const safe = path.basename(name).replace(/[^\w.\-]+/g, "_").slice(0, 120) || "upload.bin";
    const dest = path.join(DL_DIR, "up_" + Date.now().toString(36) + "_" + safe);
    const limit = (Number(process.env.AI_TINGJI_MAX_UPLOAD_MB) || 4096) * 1048576;
    try {
      await new Promise((resolve, reject) => {
        const ws = fs.createWriteStream(dest);
        let size = 0, settled = false;
        const fail = (e) => { if (settled) return; settled = true; try { ws.destroy(); } catch (_) {} reject(e); };
        req.on("data", (c) => {
          size += c.length;
          if (size > limit) return fail(new Error(`文件超过 ${Math.round(limit / 1048576)}MB 上限`));
        });
        req.on("error", fail);
        req.on("aborted", () => fail(new Error("上传中断")));
        ws.on("error", fail);
        ws.on("finish", () => { if (!settled) { settled = true; resolve(); } });
        req.pipe(ws);
      });
      return sendJSON(res, 200, { key: registerMedia(dest), name: safe, size: fs.statSync(dest).size });
    } catch (e) {
      try { fs.unlinkSync(dest); } catch (_) {}
      return sendJSON(res, 400, { error: "上传失败：" + e.message });
    }
  }

  /* ---------- 服务端转写任务 ---------- */
  if (req.method === "POST" && req.url === "/api/jobs/transcribe") {
    try {
      const raw = await readBody(req, 2);
      const { media, config, title } = JSON.parse(raw.toString("utf8"));
      const cfg = config || {};
      const baseURL = (cfg.baseURL || "").replace(/\/+$/, "");
      if (!baseURL) return sendJSON(res, 400, { error: "缺少 baseURL" });
      const guard = await guardProxyURL(baseURL);
      if (!guard.ok) return sendJSON(res, 400, { error: guard.reason });
      const file = resolveMedia(media);
      if (!file || !fs.existsSync(file)) return sendJSON(res, 404, { error: "媒体不存在或已过期，请重新导入" });
      if (!toolsReady()) return sendJSON(res, 500, { error: "未找到 tools/ 下的 ffmpeg 与 ffprobe，无法在服务端处理" });
      const job = newTranscribeJob({ label: path.basename(file), title, src: isLocalReq(req) ? "pc" : "phone" });
      sendJSON(res, 200, { job: job.id });
      enqueueTranscribeJob(job, file, cfg);   /* 入队串行执行，前端轮询状态 */
    } catch (e) {
      return sendJSON(res, 500, { error: "创建任务失败：" + e.message });
    }
    return;
  }
  if (req.method === "POST" && req.url === "/api/jobs/cancel") {
    try {
      const raw = await readBody(req, 2);
      const { job: id } = JSON.parse(raw.toString("utf8"));
      const job = TRANSCRIBE_JOBS[id];
      if (!job) return sendJSON(res, 404, { error: "任务不存在或已过期" });
      job.cancel = true;
      persistState();
      /* 还在排队里的直接出队，不必等它跑起来 */
      const qi = JOB_QUEUE.findIndex(x => x.job.id === id);
      if (qi >= 0) { JOB_QUEUE.splice(qi, 1); job.status = "error"; job.error = "已中止"; job.stage = "已中止"; }
      return sendJSON(res, 200, { ok: true });
    } catch (e) { return sendJSON(res, 500, { error: "取消失败：" + e.message }); }
  }
  if (req.method === "GET" && req.url.startsWith("/api/jobs/status")) {
    const q = new URL(req.url, "http://localhost").searchParams;
    const job = TRANSCRIBE_JOBS[q.get("job")];
    if (!job) return sendJSON(res, 404, { error: "任务不存在或已过期" });
    const pos = queuePosition(job.id);
    return sendJSON(res, 200, {
      status: job.status,
      stage: pos ? queueStage(job, pos) : liveStage(job),
      queued: pos > 0,
      phase: pos ? "queued" : job.phase,
      percent: pos ? PCT.queued : jobPercent(job),
      done: job.done, total: job.total, result: job.result, error: job.error,
    });
  }

  /* ---------- 电脑端任务总览 ----------
     手机把活派到电脑上之后，电脑这边原本什么都看不到：任务在显卡上跑了二十几分钟，
     屏幕上还是一个静止的列表，人自然以为卡死了。这里把下载 + 转写两类任务合成一份
     清单给电脑端页面轮询，排队的那条还要说清"在等谁、它跑到哪了"。 */
  if (req.method === "GET" && req.url.split("?")[0] === "/api/jobs/list") {
    const now = Date.now();
    const rows = [];
    for (const k in TRANSCRIBE_JOBS) {
      const j = TRANSCRIBE_JOBS[k], pos = queuePosition(j.id);
      rows.push({
        kind: "转写", id: j.id, label: jobLabel(j), src: j.src, status: j.status,
        phase: pos ? "queued" : j.phase,
        stage: pos ? queueStage(j, pos) : liveStage(j),
        percent: pos ? PCT.queued : jobPercent(j),
        step: j.total ? `${j.done}/${j.total} 段` : "",
        error: j.error, startedAt: j.startedAt, elapsedSec: Math.round((now - j.startedAt) / 1000),
      });
    }
    const DL_STAGE = { probing: "解析链接中…", downloading: "电脑上下载中…", done: "下载完成", error: "下载失败" };
    for (const k in JOBS) {
      const j = JOBS[k];
      const isSave = j.mode === "save";
      rows.push({
        kind: isSave ? "仅下载" : "下载", id: j.id,
        label: j.title || j.savedName || (j.file ? path.basename(String(j.file)) : "") || j.id,
        src: j.src || "pc", status: j.status, phase: j.status,
        stage: j.stage || (isSave && j.status === "done" ? "已保存到文件夹" : DL_STAGE[j.status]) || j.status,
        percent: Math.round(j.percent || 0), step: "",
        error: j.error, startedAt: j.startedAt, elapsedSec: Math.round((now - j.startedAt) / 1000),
      });
    }
    const rank = r => (r.status === "running" || r.status === "downloading") ? 0
      : (r.status === "queued" || r.status === "probing") ? 1 : 2;
    rows.sort((a, b) => rank(a) - rank(b) || a.elapsedSec - b.elapsedSec);
    return sendJSON(res, 200, { running: !!runningJob(), now, jobs: rows.slice(0, 24) });
  }

  /* ---------- 静态文件 ---------- */
  let urlPath = decodeURIComponent((req.url || "/").split("?")[0]);
  if (urlPath === "/") urlPath = "/index.html";
  const file = path.join(ROOT, path.normalize(urlPath));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end("Forbidden"); }

  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("Not Found"); }
    const headers = { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" };
    /* 关键：不缓存，确保刷新总是拿到最新代码（否则 Service Worker 会缓存旧版 HTML） */
    if (path.extname(file) === ".html" || path.extname(file) === ".js") {
      headers["Cache-Control"] = "no-cache, no-store, must-revalidate";
    }
    res.writeHead(200, headers);
    res.end(data);
  });
});

server.listen(PORT, HOST, () => {
  ensureDLDir(PHONE_DIR);
  purgeStaleJobDirs();
  console.log("");
  console.log("  AI带你看视频（真转写版）已启动");
  console.log("  ➜  http://" + HOST + ":" + PORT + "（仅本机可访问）");
  console.log("  工具目录：" + getToolsDir());
  console.log("  下载目录：" + DL_DIR + "（手机发起的下载在 " + PHONE_DIR + "）");
  console.log("");
});

/* 供 Electron 主进程复用（同进程 require）：统一可写下载目录 + 媒体登记表 */
module.exports = { registerMedia, DL_DIR, PHONE_DIR, ensureDLDir };
