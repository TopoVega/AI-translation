"use strict";
/* yt-dlp 参数拼装与报错归类，单独成模块是为了能被冒烟测试直接调用
   （和 net-guard 同样的理由：这些判断是纯逻辑，不该靠"跑一次下载"来验）。 */

const fs = require("fs");

/* 代理地址来源：环境变量优先，其次本机配置文件。
   配置文件里可能带账号密码（http://user:pass@host:port），所以它必须被 gitignore，
   而且任何日志/接口回显都不许原样带出——只回"有没有配、是什么协议"。 */
function readProxy(envValue, filePath) {
  if (envValue && String(envValue).trim()) return String(envValue).trim();
  if (!filePath) return "";
  try {
    if (fs.existsSync(filePath)) return fs.readFileSync(filePath, "utf8").trim();
  } catch (e) { /* 读不到就当没配 */ }
  return "";
}

function saveProxy(filePath, value) {
  const v = String(value || "").trim();
  if (!v) { try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch (e) {} return ""; }
  if (!/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(v) && !/^[\w.-]+:\d+$/.test(v)) {
    throw new Error("代理地址格式不对，形如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080");
  }
  const normalized = /^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : "http://" + v;
  fs.writeFileSync(filePath, normalized);
  return normalized;
}

/* 把 http://user:pass@host:port 里的凭据抹掉，供日志与状态回显使用 */
function maskProxy(p) {
  if (!p) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(p) ? p : "http://" + p);
    if (u.username) u.username = u.username.replace(/./g, "*");
    if (u.password) u.password = "***";
    return u.protocol + "//" + u.host;
  } catch (e) {
    return String(p).replace(/\/\/[^@/]*@/, "//***@");
  }
}

/* yt-dlp 2026.x 解 YouTube 的签名挑战需要一个 JS 运行时；找不到时报
   "JS Challenge Providers: ... (unavailable)" 并退回受限格式。
   本服务本身就跑在 node 上，process.execPath 就是现成的绝对路径，无需探测。 */
function runtimeArgs(nodePath) {
  if (!nodePath) return [];
  return ["--js-runtimes", "node:" + nodePath];
}

const PROBE_PRINT = ["--print", "%(id)s", "--print", "%(title)s", "--print", "%(duration)s"];
/* 探测结果写文件而不是走管道：Windows 上 yt-dlp 往 stdout 写的是 GBK/cp936，
   Node 按 UTF-8 解会得到一堆 U+FFFD（实测 41 字节里 16 个替换符），
   且 PYTHONIOENCODING=utf-8 对它无效——那是它自己的控制台编码路径。
   --print-to-file 落的是 UTF-8，与系统代码页无关。
   用换行分隔，调用方按"首行=id、末行=时长、中间全部=标题"解析：标题里可能有 | 甚至换行。 */
const PROBE_TEMPLATE = "%(id)s\n%(title)s\n%(duration)s";

/* 清晰度上限：YouTube 会给到 4K/8K，抖音基本不会。手机看片不需要，
   而 4K 一条就是几个 GB，还会把转写前的抽音频拖成瓶颈。默认夹到 1080p。
   编码优先 H.264(avc1)——YouTube 1080p 常首推 AV1，而 AV1 硬解只在较新的手机 SoC 上有，
   "看视频"的应用里打不开比体积大更糟。
   四级排序是实测逼出来的：无条件优先 H.264 时，me at the zoo（最高只有 240p）
   会为了 H.264 放弃别的编码；而只认"≥720p 的 H.264"又会放走 240p 的 H.264 去选 240p 的 AV1
   ——兼容性变差、清晰度一点收益都没有。所以：清晰且兼容 → 清晰 → 兼容 → 任意。 */
const MAX_H = Number(process.env.AI_TINGJI_MAX_HEIGHT) || 1080;
const FORMAT = [
  `bv*[height<=${MAX_H}][height>=720][vcodec^=avc1]+ba[ext=m4a]`,   // 又清晰又好解
  `bv*[height<=${MAX_H}][height>=720]+ba[ext=m4a]`,                 // 清晰度优先
  `bv*[height<=${MAX_H}][vcodec^=avc1]+ba[ext=m4a]`,                // 退而求兼容
  `bv*[height<=${MAX_H}]+ba/b`,                                     // 有什么给什么
].join("/");

/* YouTube 的媒体 URL 现在要求 PO token：默认 web 客户端拿不到 token 时，
   元信息能解析、一到下载就 HTTP 403。android 客户端不要求 token。
   用回退链而不是写死 android——web 客户端能通时画质更好，
   且这条 extractor-args 只对 YouTube 生效，抖音等站点完全不受影响。
   实测：vtR7cgYATdk 用 default 在 6% 处 403，加这条后正常下载。 */
const PLAYER_CLIENTS = process.env.AI_TINGJI_YT_CLIENTS || "default,android";
function extractorArgs() {
  return ["--extractor-args", "youtube:player_client=" + PLAYER_CLIENTS];
}

function buildArgs(o) {
  const proxy = (o.proxy || "").trim();
  const common = [...extractorArgs()];
  /* proxyPolicy 由 sites.js 按站点给出（见 web/sites.js 的说明）：
     direct = 境内站点强制直连；auto = 有代理用代理、没代理也显式直连。
     两种都显式传 --proxy，才能盖掉 yt-dlp 默认继承的系统 HTTP(S)_PROXY 环境变量。
     不传 proxyPolicy 时保持旧行为，兼容已有调用方与测试。 */
  if (o.proxyPolicy === "direct" || o.proxyPolicy === "auto") {
    common.push("--proxy", o.proxyPolicy === "direct" ? "" : proxy);
  } else if (proxy) {
    common.push("--proxy", proxy);
  }
  common.push(...runtimeArgs(o.nodePath));
  if (o.cookiesArgs && o.cookiesArgs.length) common.push(...o.cookiesArgs);
  if (o.mode === "probe") {
    const out = ["--simulate", "--no-warnings"];
    if (o.printFile) out.push("--print-to-file", PROBE_TEMPLATE, o.printFile);
    else out.push(...PROBE_PRINT);
    return [...out, ...common, ...(o.extraArgs || []), "--", o.url];
  }
  const out = [
    "--no-playlist",
    "-f", FORMAT,
    "--merge-output-format", "mp4",
    "--remux-video", "mp4",
    "--ffmpeg-location", o.ffmpegDir,
  ];
  /* 「仅下载」要拿中文标题当文件名：--restrict-filenames 会把非 ASCII 全洗成下划线，
     《三分钟学会…》会变成一堆 _____。Windows 上 yt-dlp 本来就会替掉非法字符，
     不需要这道 ASCII 化；转写导入仍保持原样，文件名规则不变。 */
  if (o.noRestrict !== true) out.push("--restrict-filenames");
  return [
    ...out,
    "--newline", "--no-mtime",
    "-o", o.outTpl,
    ...common,
    ...(o.extraArgs || []),
    "--", o.url,
  ];
}

/* yt-dlp 的原始报错是一行英文，用户看不懂也做不了什么。
   归类顺序有意为之：先判"登录/风控"这类需要换 Cookie 或换出口的，
   再判网络不可达——没配代理时这条最常被命中，提示要指向日志里那个真正的开关。 */
const RULES = [
  {
    kind: "bot",
    /* 实测踩过：媒体流被拒时 yt-dlp 回的是 "HTTP Error 403: Forbidden"（带冒号），
       只写 "403 forbidden" 匹配不到，会掉进 unknown 让用户看到一行英文 */
    test: /sign in to confirm|not a bot|captcha|prove you'?re? (a )?human|403[: ]*(forbidden|denied)|po token/i,
    fix: has => "被站点风控了（要求登录或验证身份）。" + (has
      ? "当前已走代理，多半是这个出口 IP 被标记：换个代理节点，或配合浏览器 Cookie 再试。"
      : "试试在设置里配置下载代理换个出口 IP，或导出浏览器 Cookie 放到项目根目录 cookies.txt。"),
  },
  {
    kind: "login",
    test: /private video|members.only|age[ -]?restrict|login to age|account to be age/i,
    fix: () => "这个视频需要登录才能看（私密/会员/年龄限制）。用你自己已登录的浏览器导出一份 cookies.txt 放到项目根目录或 tools/ 目录。",
  },
  {
    kind: "cookies",
    test: /cookies?/i,
    fix: (has, site) => site === "douyin"
      ? "抖音网页版要求 fresh cookies（不登录也行，但必须是新鲜的）。桌面版会自动改用内置浏览器截流；网页版请完全退出 Chrome/Edge 后在导入框选『用浏览器 Cookie』，或用插件导出 cookies.txt 放到项目根目录 / tools/ 目录。"
      : "该站点需要真实浏览器 Cookie。两种办法：① 完全退出 Chrome/Edge 后，在导入框选『使用浏览器Cookie』；② 用浏览器插件导出一份 cookies.txt（Netscape 格式）放到项目根目录或 tools/ 目录。",
  },
  {
    kind: "network",
    test: /timed out|unable to connect|connection refused|getaddrinfo|network is unreachable|couldn'?t connect|connecterror|sslcertverifyfailed|read error|broken pipe/i,
    fix: (has, site) => has
      ? "配好的代理连不上（" + "请确认代理客户端在运行、端口没写错）。"
      : (site === "youtube"
        ? "这台机器连不上 YouTube。国内访问需要在「设置 → 下载代理」里填一个可用代理，例如 http://127.0.0.1:7890。"
        : "这台机器连不上该站点，请检查网络；如果设置里填了代理，可清空后重试。"),
  },
  {
    kind: "format",
    test: /requested format is not available|no formats|format.*not found/i,
    fix: () => "找不到可下载的格式（站点改了流，或这个视频只有特殊编码）。可以把链接换一条试试，或等 yt-dlp 更新。",
  },
  {
    kind: "unsupported",
    test: /douyin\.com\/note\//i,
    fix: () => "这是抖音「图文」（图集）内容，不是视频，暂不支持下载。请换一条视频类的分享链接。",
  },
  {
    kind: "unsupported",
    test: /unsupported url|is not a valid url|unable to extract/i,
    fix: () => "这个链接我认不出来。支持视频页地址和分享短链；主页、直播间、图文内容暂不支持，换条视频链接试试。",
  },
  {
    kind: "unavailable",
    test: /video unavailable|has been removed|does not exist/i,
    fix: () => "视频不存在或已被删除。",
  },
];

/* 解析 --print-to-file 写出的三行；标题可能含换行，所以首行是 id、末行是时长，
   中间全部归标题，不能简单 split 取 [1]。 */
function parseProbeFile(content) {
  /* 用 charCode 剥 BOM，源码里不留裸 BOM 字符（ESLint 的 no-irregular-whitespace 会拦） */
  let c = String(content || "");
  if (c.charCodeAt(0) === 0xFEFF) c = c.slice(1);
  const lines = c.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (lines.length < 2) return { id: "", title: "", duration: 0 };
  const id = lines[0].trim();
  const duration = parseFloat(lines[lines.length - 1]) || 0;
  return { id, title: lines.slice(1, -1).join("\n").trim(), duration };
}

function classifyError(raw, ctx) {
  const text = String(raw || "");
  ctx = ctx || {};
  const last = text.split(/\r?\n/).filter(Boolean).slice(-1)[0] || "yt-dlp 退出码非 0";
  for (const r of RULES) {
    if (r.test.test(text)) return { kind: r.kind, message: r.fix(!!ctx.hasProxy, ctx.site), raw: last.slice(0, 300) };
  }
  return { kind: "unknown", message: "下载失败：" + last, raw: last.slice(0, 300) };
}

module.exports = { readProxy, saveProxy, maskProxy, runtimeArgs, extractorArgs, buildArgs, parseProbeFile, classifyError };
