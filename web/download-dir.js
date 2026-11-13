"use strict";
/* 「仅下载」的保存位置：路径解析、可写校验、成品文件定位。
   抽成纯模块是为了能直接单测，不必真跑一次 yt-dlp（与 ytdlp.js / net-guard.js 同一思路）。
   这里不做任何网络操作，也不认识 jobId。 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const MEDIA_EXT = new Set(["mp4", "m4v", "mov", "mkv", "webm", "avi", "flv", "wmv", "m4a", "mp3", "wav", "aac", "flac", "ogg"]);

function isMedia(name) {
  return MEDIA_EXT.has(path.extname(String(name || "")).slice(1).toLowerCase());
}

function defaultDownloadDir() {
  return path.join(os.homedir(), "Downloads");
}

/* 系统目录不能当保存位置：手滑填成 C:\Windows 时，
   与其让 yt-dlp 抛一串英文，不如在这里讲人话拒绝。 */
function isProtectedDir(p) {
  if (path.parse(p).root === p) return true;                 // 盘符根 C:\ 或 /
  if (process.platform !== "win32") {
    return ["/etc", "/usr", "/bin", "/sbin", "/System", "/Library", "/dev", "/proc"].includes(p);
  }
  const low = p.toLowerCase().replace(/[\\/]+$/, "");
  const drive = (process.env.SystemDrive || "C:").toLowerCase();
  return [
    drive + "\\windows",
    drive + "\\program files",
    drive + "\\program files (x86)",
    drive + "\\programdata",
    drive + "\\$recycle.bin",
    drive + "\\system volume information",
  ].includes(low);
}

/* 返回 {ok, dir, error}。空路径 = 系统「下载」文件夹。
   Windows 上 fs.access(W_OK) 对只读/受控目录会说谎，所以真写一个探针文件再删掉。 */
function resolveDir(raw) {
  let s = String(raw == null ? "" : raw).trim();
  if (!s) s = defaultDownloadDir();
  if (s.indexOf("\0") >= 0) return { ok: false, error: "路径含有非法字符" };
  if (!path.isAbsolute(s)) {
    return { ok: false, error: "请填写绝对路径（例如 C:\\Users\\你的名字\\Videos）" };
  }
  let p;
  try { p = path.resolve(s); } catch (e) { return { ok: false, error: "路径无法解析" }; }
  if (isProtectedDir(p)) return { ok: false, error: "系统目录不能作为保存位置，请换一个文件夹" };
  try { fs.mkdirSync(p, { recursive: true }); }
  catch (e) { return { ok: false, error: "无法创建该目录：" + e.message }; }
  if (!fs.statSync(p).isDirectory()) return { ok: false, error: "这个路径不是文件夹" };
  const probe = path.join(p, ".ai-tingji-write-test-" + process.pid + "-" + Math.random().toString(36).slice(2, 8));
  try {
    fs.writeFileSync(probe, "ok");
    fs.unlinkSync(probe);
  } catch (e) { return { ok: false, error: "该目录不可写：" + e.message }; }
  return { ok: true, dir: p };
}

/* 输出模板：转写导入沿用 id 命名（收尾靠 id.mp4 精确取文件）；
   仅下载要给人看，用「标题-id」，并关掉 --restrict-filenames 才不会把中文标题洗成下划线。 */
function outputTemplate(dir, saveOnly) {
  return path.join(dir, saveOnly ? "%(title)s-%(id)s.%(ext)s" : "%(id)s.%(ext)s");
}

/* 下载前先给目录里的媒体文件拍个快照。
   用户选的文件夹里可能本来就有几十个视频，收尾时绝不能"取最新一个"误认成自己的成果。 */
function snapshot(dir) {
  const out = new Map();
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!isMedia(n)) continue;
      try { out.set(n, fs.statSync(path.join(dir, n)).mtimeMs); } catch (e) {}
    }
  } catch (e) {}
  return out;
}

/* 内置浏览器截流拿到的成品叫 dy_xxx.mp4，落在临时目录。
   「仅下载」要把它搬到用户选的文件夹、用可读的标题命名。
    刻意不覆盖同名文件：用户目录里可能早就有同名视频，加序号而不是毁掉它。 */
function placeCapturedFile(src, dir, title) {
  const safe = String(title || "抖音视频")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "抖音视频";
  const ext = path.extname(src) || ".mp4";
  let abs = path.join(dir, safe + ext);
  let n = 2;
  while (fs.existsSync(abs)) { abs = path.join(dir, safe + " (" + n + ")" + ext); n++; }
  fs.copyFileSync(src, abs);          // 先复制成功，再删临时文件，避免搬运失败丢成品
  try { fs.unlinkSync(src); } catch (e) { /* 临时文件删不掉不影响交付 */ }
  return abs;
}

/* 只认「本次新增或 mtime 变大」的媒体文件；找不到就报错，不猜。 */
function findSavedFile(dir, before) {
  let best = "", bestT = 0;
  try {
    for (const n of fs.readdirSync(dir)) {
      if (!isMedia(n)) continue;
      const abs = path.join(dir, n);
      let t;
      try { t = fs.statSync(abs).mtimeMs; } catch (e) { continue; }
      const prev = before && before.get(n);
      if (prev !== undefined && t <= prev + 1) continue;
      if (t > bestT) { bestT = t; best = abs; }
    }
  } catch (e) {}
  return best;
}

module.exports = { isMedia, defaultDownloadDir, isProtectedDir, resolveDir, outputTemplate, snapshot, findSavedFile, placeCapturedFile };
