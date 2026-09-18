/**
 * AI带你看视频 · 本地代理服务器（零依赖，Node 18+）
 * 作用：
 *   1) 静态托管 index.html
 *   2) 代理 /api/transcribe -> 任意 OpenAI 兼容 /v1/audio/transcriptions 端点
 *      （解决浏览器 CORS 与 API Key 暴露问题）
 *   3) /api/download        -> 调用本地 yt-dlp 把链接视频下载到可写目录
 *      /api/download/status -> 查询某个下载任务的进度
 *      /media/<file>        -> 流式回传给前端，供抽关键帧 / 转写复用
 * 启动：node server.js   然后访问 http://localhost:3210
 */
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const PORT = process.env.PORT || 3210;
/* 只监听回环地址：禁止局域网 / 公网直连本服务（此前默认绑定 0.0.0.0，属于配置失误） */
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = __dirname;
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
function ensureDLDir() {
  try { fs.mkdirSync(DL_DIR, { recursive: true }); } catch (e) {}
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
function authorized(req) {
  if (!AUTH_TOKEN) return true;
  return tokenFrom(req) === AUTH_TOKEN;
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
  return k;
}

const IS_WIN = process.platform === "win32";
function exe(name) { return path.join(getToolsDir(), IS_WIN ? name + ".exe" : name); }
function toolsExist(dir) {
  return fs.existsSync(path.join(dir, IS_WIN ? "yt-dlp.exe" : "yt-dlp"));
}
function getToolsDir() {
  const cands = [];
  // 打包：electron-builder extraResources 把 tools/ 复制到 process.resourcesPath/tools
  if (process.resourcesPath) cands.push(path.join(process.resourcesPath, "tools"));
  // 开发 / node 独立运行：tools/ 在 web 的上一级
  cands.push(path.join(__dirname, "..", "tools"));
  for (const c of cands) if (toolsExist(c)) return c;
  return cands[cands.length - 1];
}

/* ---------- cookies.txt（抖音等需要 cookies 的站点用；Netscape 格式） ---------- */
function cookiesPath() {
  const cands = [];
  if (process.env.AI_TINGJI_COOKIES) cands.push(process.env.AI_TINGJI_COOKIES);
  cands.push(path.join(__dirname, "..", "cookies.txt"));   // 项目根目录
  cands.push(path.join(getToolsDir(), "cookies.txt"));      // tools 目录
  for (const c of cands) if (c && fs.existsSync(c)) return c;
  return null;
}
function cookieArgs() {
  const p = cookiesPath();
  return p ? ["--cookies", p] : [];
}

/* ---------- 下载目录监听：自动接入浏览器下载插件（如"抖音下载大师"）产出的视频 ---------- */
/* 状态文件位置：打包后代码位于只读的 app.asar 内，必须落到用户可写目录，否则写入静默失败 */
const WATCH_FILE = (function () {
  if (process.env.AI_TINGJI_WATCH_FILE) return process.env.AI_TINGJI_WATCH_FILE;
  if (process.resourcesPath && __dirname.includes("app.asar")) {
    let base;
    if (process.platform === "win32") base = process.env.APPDATA || os.tmpdir();
    else if (process.platform === "darwin") base = path.join(os.homedir(), "Library", "Application Support");
    else base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
    return path.join(base, "ai-translation", "watch.json");
  }
  return path.join(__dirname, "watch.json");
})();
let WATCH = { enabled: false, dir: "", since: 0, ingested: [] };
try { if (fs.existsSync(WATCH_FILE)) WATCH = Object.assign(WATCH, JSON.parse(fs.readFileSync(WATCH_FILE, "utf8"))); } catch (e) {}
function saveWatchConfig() {
  try { fs.mkdirSync(path.dirname(WATCH_FILE), { recursive: true }); } catch (e) {}
  try { fs.writeFileSync(WATCH_FILE, JSON.stringify(WATCH, null, 2)); } catch (e) {}
}
function defaultDownloadDir() { return path.join(os.homedir(), "Downloads"); }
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
  JOBS[id] = { id, status: "probing", percent: 0, title: "", duration: 0, file: null, error: null, startedAt: Date.now() };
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
  if (res.__origin && LOCAL_ORIGIN.test(res.__origin)) {
    headers["Access-Control-Allow-Origin"] = res.__origin;
    headers["Vary"] = "Origin";
  }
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
  if (!file || !fs.existsSync(file)) { res.writeHead(404); return res.end("Not Found"); }
  const total = fs.statSync(file).size;
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : total - 1;
    if (isNaN(start) || start < 0) start = 0;
    if (isNaN(end) || end >= total) end = total - 1;
    res.writeHead(206, {
      "Content-Type": type, "Accept-Ranges": "bytes",
      "Content-Range": `bytes ${start}-${end}/${total}`,
      "Content-Length": end - start + 1,
    });
    fs.createReadStream(file, { start, end }).pipe(res);
  } else {
    res.writeHead(200, { "Content-Type": type, "Content-Length": total, "Accept-Ranges": "bytes" });
    fs.createReadStream(file).pipe(res);
  }
}

/* ---------- 运行 yt-dlp：先探测元信息，再下载 ---------- */
function probeMeta(url, cargs) {
  cargs = cargs || [];
  return new Promise((resolve, reject) => {
    const args = ["--simulate", "--no-warnings", "--print", "%(id)s", "--print", "%(title)s", "--print", "%(duration)s", ...cargs, "--", url];
    const p = spawn(exe("yt-dlp"), args, { windowsHide: true });
    let out = "", err = "";
    p.stdout.on("data", d => out += d.toString("utf8"));
    p.stderr.on("data", d => err += d.toString("utf8"));
    p.on("error", e => reject(new Error("无法启动 yt-dlp：" + e.message + "（请确认 tools/yt-dlp.exe 存在）")));
    p.on("close", code => {
      if (code !== 0) {
        const last = err.split(/\r?\n/).filter(Boolean).slice(-1)[0] || ("yt-dlp 退出码 " + code);
        const needCookies = /cookies?/i.test(last) && !cargs.length;
        const friendly = needCookies
          ? "该站点（如抖音）需要真实浏览器 Cookie。两种办法：① 完全退出 Chrome/Edge 后，在导入框选『使用浏览器Cookie』；② 用浏览器插件导出一份 cookies.txt（Netscape 格式）放到项目根目录或 tools/ 目录。"
          : ("解析链接失败：" + last);
        return reject(new Error(friendly));
      }
      const lines = out.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      resolve({ id: lines[0] || "", title: lines[1] || "", duration: parseFloat(lines[2]) || 0 });
    });
  });
}

function startDownload(url, meta, job, cargs) {
  cargs = cargs || [];
  ensureDLDir();
  const outTpl = path.join(DL_DIR, "%(id)s.%(ext)s");
  const args = [
    "--no-playlist",
    "-f", "bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b",
    "--merge-output-format", "mp4",
    "--remux-video", "mp4",
    "--ffmpeg-location", getToolsDir(),
    "--restrict-filenames",
    "--newline", "--no-mtime",
    "-o", outTpl,
    ...cargs,
    "--", url,
  ];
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

  p.on("error", e => { job.status = "error"; job.error = "无法启动 yt-dlp：" + e.message; });
  p.on("close", code => {
    const finalFile = (meta.id || "").replace(/[^\w.-]/g, "_") + ".mp4";
    const abs = path.join(DL_DIR, finalFile);
    if (code === 0 && fs.existsSync(abs)) {
      job.percent = 100;
      job.status = "done";
      job.file = "/media/" + registerMedia(abs);
    } else {
      job.status = "error";
      // 若标准 id.mp4 未命中，兜底找目录里最新的 mp4
      try {
        const cands = fs.readdirSync(DL_DIR).filter(f => f.toLowerCase().endsWith(".mp4"))
          .map(f => ({ f, t: fs.statSync(path.join(DL_DIR, f)).mtimeMs }))
          .sort((a, b) => b.t - a.t);
        if (cands[0] && code === 0) {
          job.percent = 100; job.status = "done"; job.file = "/media/" + registerMedia(path.join(DL_DIR, cands[0].f));
          return;
        }
      } catch (e) {}
      const last = errtail.split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(-1)[0];
      job.error = last || ("yt-dlp 退出码 " + code);
    }
  });
}

/* 从任意分享文案里抠出第一个 http(s) 链接 */
function extractUrl(t) {
  const m = (t || "").match(/https?:\/\/[A-Za-z0-9\-._~:\/?#\[\]@!$&'()*+,;=%]+/);
  return m ? m[0] : "";
}

/* ---------- 服务端转写任务队列 ----------
   浏览器里做「提取音轨 → 分段 → 逐段调用」，页面一切到后台就会被冻结，手机上直接中断。
   这里把整条链路搬到服务端：前端只负责上传与轮询，切页面、最小化、息屏都不影响。 */
const TRANSCRIBE_JOBS = {};
function newTranscribeJob() {
  const id = "tr_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  TRANSCRIBE_JOBS[id] = {
    id, status: "queued", stage: "排队中", percent: 0,
    done: 0, total: 0, result: null, error: null, cancel: false, startedAt: Date.now(),
  };
  const keys = Object.keys(TRANSCRIBE_JOBS);
  if (keys.length > 20) { for (const k of keys.slice(0, keys.length - 20)) delete TRANSCRIBE_JOBS[k]; }
  return TRANSCRIBE_JOBS[id];
}
/* 全部转写任务串行执行：同一块显卡同时跑两个 0.9B 推理极易 OOM，
   而转写搬到服务端后，多个页面/多次提交可能同时到达，这里统一排队。 */
const JOB_QUEUE = [];
let jobRunning = false;
function enqueueTranscribeJob(job, file, cfg) {
  JOB_QUEUE.push({ job, file, cfg });
  pumpJobs();
}
function pumpJobs() {
  if (jobRunning) return;
  const next = JOB_QUEUE.shift();
  if (!next) return;
  jobRunning = true;
  next.job.stage = JOB_QUEUE.length ? "开始处理…" : "开始处理…";
  runTranscribeJob(next.job, next.file, next.cfg).finally(() => {
    jobRunning = false;
    pumpJobs();
  });
}
function queuePosition(id) {
  const i = JOB_QUEUE.findIndex(x => x.job.id === id);
  return i < 0 ? 0 : i + 1;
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
  return MEDIA[k] || null;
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
    method: "POST", headers, body: fd, signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
  });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!r.ok) throw new Error(json.error?.message || json.message || json.raw || ("HTTP " + r.status));
  return json;
}
async function runTranscribeJob(job, inputFile, cfg) {
  ensureDLDir();
  const tmpDir = fs.mkdtempSync(path.join(DL_DIR, "job_"));
  try {
    if (job.cancel) throw new Error("已中止");
    job.status = "running"; job.stage = "提取音轨…"; job.percent = 2;
    const full = path.join(tmpDir, "full.wav");
    await runBin(ffmpegBin(), ["-y", "-i", inputFile, "-vn", "-ac", "1", "-ar", "16000", "-f", "wav", full]);
    const dur = await probeDuration(full);
    if (!dur) throw new Error("无法获取音频时长（文件可能没有音轨）");
    const total = Math.max(1, Math.ceil(dur / JOB_SEG_SEC));
    job.total = total;
    let textAll = "", segsAll = [], anySeg = false;
    for (let i = 0; i < total; i++) {
      if (job.cancel) throw new Error("已中止");
      job.stage = `AI 转写中 · 第 ${i + 1}/${total} 段…`;
      const seg = path.join(tmpDir, `seg${i + 1}.wav`);
      await runBin(ffmpegBin(), ["-y", "-i", full, "-ss", String(i * JOB_SEG_SEC), "-t", String(JOB_SEG_SEC), "-f", "wav", seg]);
      let j = null, lastErr = null;
      for (let a = 1; a <= 3; a++) {
        if (job.cancel) throw new Error("已中止");
        try { j = await transcribeWav(cfg, seg); break; }
        catch (e) {
          lastErr = e;
          if (a < 3) { job.stage = `第 ${i + 1}/${total} 段失败，重试 ${a}/3…`; await new Promise(r => setTimeout(r, 3000 * a)); }
        }
      }
      if (!j) throw lastErr || new Error("转写失败");
      textAll += (j.text || "") + (j.text ? "\n" : "");
      if (j.segments && j.segments.length) {
        anySeg = true;
        for (const s of j.segments) {
          if (!(s.text || "").trim()) continue;
          segsAll.push({ start: (s.start || 0) + i * JOB_SEG_SEC, end: (s.end || 0) + i * JOB_SEG_SEC, text: (s.text || "").trim() });
        }
      }
      job.done = i + 1;
      job.percent = Math.round((i + 1) / total * 100);
    }
    job.result = { text: textAll.trim(), segments: anySeg ? segsAll : null };
    job.status = "done"; job.percent = 100; job.stage = "完成";
    console.log(`[job ${job.id}] 完成 ${total} 段，${(job.result.text || "").length} 字符`);
  } catch (e) {
    job.status = "error"; job.error = e.message; job.stage = "失败";
    console.log(`[job ${job.id}] 失败：${e.message}`);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
}

const server = http.createServer(async (req, res) => {
  /* 同源守卫：所有请求（含静态文件）统一在此拦截跨站来源 */
  res.__origin = req.headers.origin || "";
  if (res.__origin && !allowedOrigin(res.__origin, req.headers.host)) {
    return sendJSON(res, 403, { error: "跨站请求已被拒绝：请配置 ALLOWED_ORIGINS" });
  }
  /* 静态页面必须先允许打开，否则用户无法进入设置页填写令牌；
     API 与媒体资源仍强制令牌。 */
  const protectedPath = req.url.startsWith("/api/") || req.url.startsWith("/media/");
  if (protectedPath && !authorized(req)) {
    return sendJSON(res, 401, { error: "需要访问令牌" });
  }
  if (req.method === "OPTIONS") return sendJSON(res, 200, { ok: true });

  /* ---------- 发起下载 ---------- */
  if (req.method === "POST" && req.url === "/api/download") {
    try {
      const raw = await readBody(req, 2);
      const { url, browser } = JSON.parse(raw.toString("utf8"));
      const cleanUrl = extractUrl(url) || (url || "").trim();
      if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
        return sendJSON(res, 400, { error: "请输入合法的视频链接（可直接粘贴整段分享文案）" });
      }

      /* 桌面 Electron 优先使用内置浏览器抓抖音；手机/PWA 没有内置浏览器时，
         直接回退到 yt-dlp + cookies.txt / 浏览器 Cookie，手机只需粘贴链接即可。 */
      if (/douyin\.com|iesdouyin\.com/i.test(cleanUrl) && typeof global.__douyinFetcher === "function") {
        const job = newJob(); job.status = "downloading"; job.percent = 2; job.stage = "正在打开视频页面…";
        sendJSON(res, 200, { job: job.id });
        const onProg = (pct, note) => {
          if (typeof pct === "number") job.percent = Math.max(2, Math.min(99, pct));
          if (note) job.stage = note;
        };
        (async () => {
          try {
            const r = await global.__douyinFetcher(cleanUrl, onProg);
            job.title = r.title || ""; job.duration = r.duration || 0;
            job.percent = 100; job.status = "done"; job.file = r.file; job.stage = "";
          } catch (e) { job.status = "error"; job.error = e.message; }
        })();
        return;
      }

      if (!toolsExist(getToolsDir())) {
        return sendJSON(res, 500, { error: "未找到 tools/yt-dlp.exe，请先将 yt-dlp / ffmpeg 放入项目 tools 目录" });
      }
      const ALLOWED_BROWSER = ["chrome", "edge", "firefox", "brave", "chromium", "opera", "vivaldi", "safari"];
      const br = String(browser || "").toLowerCase();
      const cargs = ALLOWED_BROWSER.includes(br) ? ["--cookies-from-browser", br] : cookieArgs();
      const job = newJob();
      sendJSON(res, 200, { job: job.id });
      // 异步执行：先探测元信息再下载，前端通过 status 轮询进度
      (async () => {
        try {
          const meta = await probeMeta(cleanUrl, cargs);
          job.title = meta.title; job.duration = meta.duration;
          startDownload(cleanUrl, meta, job, cargs);
        } catch (e) {
          job.status = "error"; job.error = e.message;
        }
      })();
    } catch (e) {
      return sendJSON(res, 500, { error: "下载请求失败：" + e.message });
    }
    return;
  }

  /* ---------- 查询下载进度 ---------- */
  if (req.method === "GET" && req.url.startsWith("/api/download/status")) {
    const q = new URL(req.url, "http://localhost").searchParams;
    const job = JOBS[q.get("job")];
    if (!job) return sendJSON(res, 404, { error: "任务不存在或已过期" });
    return sendJSON(res, 200, { status: job.status, percent: Math.round(job.percent), title: job.title, duration: job.duration, file: job.file, error: job.error, stage: job.stage || "" });
  }

  /* ---------- 监听目录：配置读写 & 拉取待导入 ---------- */
  if (req.method === "GET" && req.url.startsWith("/api/watch/config")) {
    return sendJSON(res, 200, { enabled: !!WATCH.enabled, dir: WATCH.dir || "", defaultDir: defaultDownloadDir() });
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
      /* baseURL 由前端传入，服务端会照直发起请求 —— 这里限定协议，挡掉 file:// 等非 http 方案 */
      if (!/^https?:\/\/[^\s]+$/i.test(baseURL)) {
        return sendJSON(res, 400, { error: "接口地址必须是 http:// 或 https:// 开头的合法地址" });
      }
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
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });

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
      const { media, config } = JSON.parse(raw.toString("utf8"));
      const cfg = config || {};
      const baseURL = (cfg.baseURL || "").replace(/\/+$/, "");
      if (!baseURL) return sendJSON(res, 400, { error: "缺少 baseURL" });
      if (!/^https?:\/\/[^\s]+$/i.test(baseURL)) return sendJSON(res, 400, { error: "接口地址必须是 http(s)" });
      const file = resolveMedia(media);
      if (!file || !fs.existsSync(file)) return sendJSON(res, 404, { error: "媒体不存在或已过期，请重新导入" });
      if (!toolsReady()) return sendJSON(res, 500, { error: "未找到 tools/ 下的 ffmpeg 与 ffprobe，无法在服务端处理" });
      const job = newTranscribeJob();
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
      stage: pos ? `排队中（前面还有 ${pos} 个任务）` : job.stage,
      queued: pos > 0,
      percent: job.percent,
      done: job.done, total: job.total, result: job.result, error: job.error,
    });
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
  console.log("");
  console.log("  AI带你看视频（真转写版）已启动");
  console.log("  ➜  http://" + HOST + ":" + PORT + "（仅本机可访问）");
  console.log("  工具目录：" + getToolsDir());
  console.log("  下载目录：" + DL_DIR);
  console.log("");
});

/* 供 Electron 主进程复用（同进程 require）：统一可写下载目录 + 媒体登记表 */
module.exports = { registerMedia, DL_DIR, ensureDLDir };
