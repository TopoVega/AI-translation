/**
 * AI 纪要 / 问答内核
 * ==================
 * 生成逻辑只在这里写一份，PC / PWA / Android 三端只发请求和渲染结果 ——
 * 此前同一套"假 AI"启发式被复制了三份且已经漂移，改一次要改三个地方。
 *
 * API Key 只驻留本机（.llm-config.json，已 gitignore），永不下发手机。
 * 上游地址同样要过 net-guard 的 SSRF 守卫，且不得跟随重定向。
 *
 * 四条实现约束来自 2026-09-21 用真 Key 的实测（见 project-notes 方案第十三节）：
 *   1) 新一代 GLM 是推理模型，max_tokens 给小了 content 会是空的 → 解析要容忍 reasoning_content，
 *      空正文要报可诊断的错，而不是回一句"AI 返回空"；
 *   2) 模型会无视"不要 markdown 代码块" → JSON 提取必须剥围栏、取首个 {...}；
 *   3) 要求 at 为秒数，模型常回 "00:12" → 时间戳要归一化，归一化不了的段落直接丢弃；
 *   4) 中文约 1.5 token/字 → 长视频首要矛盾是成本，超上限走分段 map-reduce。
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { guardProxyURL, redirectBlocked } = require("./net-guard");
const { appRoot } = require("./paths");

/* v2：v1 期间 result.text 的分段时间戳没平移到全片绝对时间，
   且长视频时间轴被合并阶段压成开头几分钟——那批缓存内容是错的，
   靠版本号让它们自然失效，而不是继续被"命中缓存不花钱"复用。 */
const PROMPT_VERSION = "v2";
const CHAT_TIMEOUT_MS = Number(process.env.AI_TINGJI_LLM_TIMEOUT_MS) || 180000;
const CACHE_MAX = 60;
const QUOTA = { minutes: Number(process.env.AI_TINGJI_LLM_DAY_MINUTES) || 30, ask: Number(process.env.AI_TINGJI_LLM_DAY_ASK) || 200 };

class AiError extends Error {
  constructor(message, status) { super(message); this.name = "AiError"; this.status = status || 502; }
}

/* ============================ 配置 ============================ */
/* 打包后 __dirname 落在只读的 app.asar 里，直接拼 "../.llm-config.json"
   会永远读不到项目根的真 Key —— exe 版一度显示"未配置"就是这个原因。 */
function rootDir() { return appRoot(); }
/* 这两个路径可被环境变量改写：冒烟测试必须能指向不存在的路径，
   否则它会读到开发者本机的真 Key、拿真实账号花钱。 */
function configFile() { return process.env.AI_TINGJI_LLM_CONFIG || path.join(rootDir(), ".llm-config.json"); }
function stateFile() { return process.env.AI_TINGJI_AI_STATE || path.join(rootDir(), ".ai-state.json"); }

let _fileCfg = null, _fileCfgMtime = -1;
function fileConfig() {
  try {
    const st = fs.statSync(configFile());
    if (!_fileCfg || st.mtimeMs !== _fileCfgMtime) {
      _fileCfgMtime = st.mtimeMs;
      _fileCfg = JSON.parse(fs.readFileSync(configFile(), "utf8")) || {};
    }
    return _fileCfg || {};
  } catch (e) { return {}; }
}

/* 环境变量优先于文件：方便临时换模型而不改文件 */
function config() {
  const f = fileConfig();
  const pick = (env, file, dft) => String(process.env[env] || f[file] || dft || "").trim();
  const base = pick("AI_TINGJI_LLM_BASE", "base", "").replace(/\/+$/, "");
  const key = pick("AI_TINGJI_LLM_KEY", "key", "");
  const model = pick("AI_TINGJI_LLM_MODEL", "model", "glm-4-air");
  const cfg = {
    enabled: !!(base && key),
    base, key, model,
    fastModel: pick("AI_TINGJI_LLM_FAST_MODEL", "fastModel", model),
    maxInChars: Number(process.env.AI_TINGJI_LLM_MAX_IN_CHARS || f.maxInChars || 18000) || 18000,
    /* 单价留空 = 只统计 token 不折算钱。宁可显示"—"，也不要拿记忆里的牌价编一个数 */
    priceInPerM: Number(f.priceInCnyPerM || process.env.AI_TINGJI_LLM_PRICE_IN || 0) || 0,
    priceOutPerM: Number(f.priceOutCnyPerM || process.env.AI_TINGJI_LLM_PRICE_OUT || 0) || 0,
    budgetCny: Number(process.env.AI_TINGJI_LLM_MONTHLY_BUDGET_CNY || f.monthlyBudgetCny || 0) || 0,
  };
  return cfg;
}

/* ============================ 状态（缓存 + 用量）============================ */
let _state = null, _saveTimer = null;
function state() {
  if (_state) return _state;
  try { _state = JSON.parse(fs.readFileSync(stateFile(), "utf8")) || {}; } catch (e) { _state = {}; }
  _state.cache = _state.cache || {};
  _state.usage = _state.usage || { month: monthKey(), tokensIn: 0, tokensOut: 0, calls: 0 };
  _state.quota = _state.quota || {};
  rollover();
  return _state;
}
function saveState() {
  if (_saveTimer) return;
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    try { fs.writeFileSync(stateFile(), JSON.stringify(state(), null, 1)); } catch (e) {}
  }, 600);
}
function monthKey() { const d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1); }
function rollover() {
  if (_state.usage.month !== monthKey()) _state.usage = { month: monthKey(), tokensIn: 0, tokensOut: 0, calls: 0 };
  const day = new Date().toISOString().slice(0, 10);
  if (_state.quotaDay !== day) { _state.quotaDay = day; _state.quota = {}; }
}
function estCny(cfg, tin, tout) {
  if (!cfg.priceInPerM && !cfg.priceOutPerM) return null;      // 没填单价就不折算
  return (tin / 1e6) * cfg.priceInPerM + (tout / 1e6) * cfg.priceOutPerM;
}
function accountUsage(cfg, usage) {
  const s = state();
  s.usage.tokensIn += Number(usage.prompt_tokens) || 0;
  s.usage.tokensOut += Number(usage.completion_tokens) || 0;
  s.usage.calls += 1;
  saveState();
}
function quotaGuard(cfg, kind, ip) {
  const s = state();
  const limit = QUOTA[kind] || 50;
  const cur = (s.quota[ip] && s.quota[ip][kind]) || 0;
  if (cur >= limit) {
    return `今日该来源的${kind === "minutes" ? "纪要" : "问答"}次数已用完（${cur}/${limit}）。明天自动恢复，或到电脑端调整 AI_TINGJI_LLM_DAY_* 上限。`;
  }
  const spent = estCny(cfg, s.usage.tokensIn, s.usage.tokensOut);
  if (cfg.budgetCny && spent != null && spent >= cfg.budgetCny) {
    return `本月大模型估算花费 ¥${spent.toFixed(2)} 已达预算上限 ¥${cfg.budgetCny}，已暂停调用。可在电脑端 .llm-config.json 里调高 monthlyBudgetCny。`;
  }
  return null;
}
function quotaCommit(kind, ip) {
  const s = state();
  s.quota[ip] = s.quota[ip] || {};
  s.quota[ip][kind] = (s.quota[ip][kind] || 0) + 1;
  saveState();
}

/* ============================ 缓存 ============================ */
function cacheKey(cfg, kind, input) {
  const h = crypto.createHash("sha1").update(String(input.transcript || "")).digest("hex").slice(0, 16);
  return kind + ":" + (cfg.model || "") + ":" + PROMPT_VERSION + ":" + h;
}
/* 命中缓存不花一分钱，所以不该消耗日配额 —— 路由层先查这个再决定要不要计数 */
function cachedMinutes(cfg, input) {
  if (input && input.force) return null;
  return cacheGet(cacheKey(cfg, "minutes", input));
}
function cacheGet(key) {
  const hit = state().cache[key];
  return hit && hit.value ? hit.value : null;
}
function cacheSet(key, value) {
  const s = state();
  s.cache[key] = { at: Date.now(), value };
  const keys = Object.keys(s.cache);
  if (keys.length > CACHE_MAX) {
    keys.sort((a, b) => (s.cache[a].at || 0) - (s.cache[b].at || 0));
    for (const k of keys.slice(0, keys.length - CACHE_MAX)) delete s.cache[k];
  }
  saveState();
}

/* 跨进程重启保留的实测指标（比如 MOSS 的每秒转写耗时）。
   服务一重启就"失忆"的话，每个任务的第一段进度都会按默认值估歪一次。 */
function metric(key, value) {
  const s = state();
  s.metrics = s.metrics || {};
  if (value !== undefined) { s.metrics[key] = value; saveState(); }
  return s.metrics[key];
}

/* 写配置：只允许本机调用（见 server.js 的 /api/ai/config）。
   key 传空串表示"不改动"——否则界面上打码显示、一保存就把真 Key 清了。 */
function saveConfig(patch) {
  const file = configFile();
  let cur = {};
  try { cur = JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch (e) {}
  const next = Object.assign({}, cur);
  const p = patch || {};
  if (p.base !== undefined) next.base = String(p.base).trim().replace(/\/+$/, "");
  if (p.model !== undefined) next.model = String(p.model).trim();
  if (p.fastModel !== undefined) next.fastModel = String(p.fastModel).trim();
  if (p.key !== undefined && String(p.key).trim()) next.key = String(p.key).trim();
  if (p.clearKey) delete next.key;
  if (p.maxInChars !== undefined && Number(p.maxInChars) > 0) next.maxInChars = Number(p.maxInChars);
  if (p.priceInCnyPerM !== undefined) next.priceInCnyPerM = Number(p.priceInCnyPerM) || 0;
  if (p.priceOutCnyPerM !== undefined) next.priceOutCnyPerM = Number(p.priceOutCnyPerM) || 0;
  if (p.monthlyBudgetCny !== undefined) next.monthlyBudgetCny = Number(p.monthlyBudgetCny) || 0;
  _fileCfg = null; _fileCfgMtime = -1;      // 改完立刻生效，不用重启服务
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2));
  } catch (e) {
    throw new AiError("写入配置文件失败：" + e.message, 500);
  }
  const after = config();
  return { ok: true, hasKey: !!after.key, enabled: after.enabled, model: after.model, envOverridden: !!process.env.AI_TINGJI_LLM_KEY };
}

/* ============================ chat ============================ */
async function chat(cfg, messages, opts) {
  opts = opts || {};
  if (!cfg.enabled) throw new AiError("尚未配置大模型接口：请在电脑端「设置 → AI 能力」填写地址与 Key", 503);
  const guard = await guardProxyURL(cfg.base);
  if (!guard.ok) throw new AiError(guard.reason, 400);
  const body = {
    model: opts.model || cfg.model,
    messages,
    temperature: opts.temperature == null ? 0.2 : opts.temperature,
    /* 预算给宽：推理模型会先吃掉一大截 reasoning token 才出正文 */
    max_tokens: opts.maxTokens || 2000,
  };
  if (opts.json) body.response_format = { type: "json_object" };   // 支持就赚，不支持也不依赖
  let r;
  try {
    r = await fetch(cfg.base + "/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.key },
      body: JSON.stringify(body),
      redirect: "manual",                                          // 跟随重定向等于给 SSRF 开后门
      signal: AbortSignal.timeout(CHAT_TIMEOUT_MS),
    });
  } catch (e) {
    const why = (e && e.name === "TimeoutError") ? `超过 ${Math.round(CHAT_TIMEOUT_MS / 1000)} 秒无响应` : (e && e.message) || String(e);
    throw new AiError("大模型接口请求失败：" + why, 502);
  }
  if (redirectBlocked(r.status)) throw new AiError("大模型接口返回重定向，已按安全策略拒绝", 400);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j.error && (j.error.message || j.error.msg)) || j.msg || j.message || j.error || ("HTTP " + r.status);
    throw new AiError("大模型接口返回错误：" + msg, r.status === 401 || r.status === 403 ? 401 : 502);
  }
  const u = j.usage || {};
  accountUsage(cfg, u);
  const message = (j.choices && j.choices[0] && j.choices[0].message) || {};
  const text = String(message.content || "").trim();
  if (!text) {
    const rt = (u.completion_tokens_details && u.completion_tokens_details.reasoning_tokens) || 0;
    throw new AiError(rt
      ? `模型只产出了思考内容（${rt} reasoning token）没有正文。请调大 max_tokens，或改用非推理模型（如 glm-4-air）`
      : "模型返回了空内容，请重试或更换模型", 502);
  }
  return { text, usage: u, model: body.model, reasoning: !!message.reasoning_content };
}

/* ============================ 解析 ============================ */
/* 实测：即使 prompt 里写明"不要 markdown 代码块"，模型仍会回 ```json ... ``` */
function extractJSON(text) {
  const s = String(text || "").trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const body = (fenced ? fenced[1] : s).trim();
  try { return JSON.parse(body); } catch (e) {}
  const a = body.indexOf("{"), b = body.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(body.slice(a, b + 1)); } catch (e) {} }
  return null;
}
/* 实测：要求秒数，模型常回 "00:12"；也见过 "0:12" / 12 / "12"。
   注意这里不能把负数夹成 0：normalizeMinutes 靠 at < 0 丢掉不可信的时间戳，
   一夹就让那道守卫形同虚设，负数会被画到 00:00 这个"看着合法"的位置上。 */
function toSeconds(v) {
  if (typeof v === "number" && isFinite(v)) return Math.round(v);
  const s = String(v == null ? "" : v).trim();
  if (!s) return null;
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s));
  const hms = /^(\d+):(\d{1,2}):(\d{1,2})$/.exec(s);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  const ms = /^(\d+):(\d{1,2})$/.exec(s);
  if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  return null;
}
function clip(x, n) {
  const s = String(x == null ? "" : x).trim();
  return s.length > n ? s.slice(0, n) + "…" : s;
}
function strList(v, max, cap) {
  if (!Array.isArray(v)) return [];
  return v.map(x => clip(typeof x === "string" ? x : (x && (x.text || x.name)), cap)).filter(Boolean).slice(0, max);
}
/* 字段白名单：模型多吐的东西一律不要，免得把任意内容当可信文本渲染出去 */
function normalizeMinutes(obj, durationSec) {
  if (!obj || typeof obj !== "object") return null;
  const out = {
    title: clip(obj.title, 60),
    summary: clip(obj.summary, 800),
    points: strList(obj.points, 10, 300),
    keywords: strList(obj.keywords, 16, 40),
    sections: [],
  };
  if (Array.isArray(obj.sections)) {
    for (const raw of obj.sections) {
      if (!raw || typeof raw !== "object") continue;
      const at = toSeconds(raw.at != null ? raw.at : raw.time);
      const text = clip(raw.text || raw.content, 600);
      const heading = clip(raw.heading || raw.title, 80);
      if (!text && !heading) continue;
      /* 时间戳不可信就丢掉这一段，而不是画到不存在的位置上 */
      if (at == null || at < 0 || (durationSec > 0 && at > durationSec + 5)) continue;
      out.sections.push({ at, heading, text });
    }
    out.sections.sort((a, b) => a.at - b.at);
  }
  if (!out.title && !out.summary && !out.points.length && !out.sections.length) return null;
  return out;
}

/* ============================ Prompt ============================ */
const MINUTES_SYS = [
  "你是视频纪要助手。只依据用户给出的转写文本回答，禁止补充转写里没有的外部知识。",
  "拿不准就留空数组，绝不编造人名、数字、结论。",
  "严格只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。",
  'JSON 结构：{"title":"≤20字主题","summary":"≤120字摘要","points":["要点(3-6条)"],',
  '"sections":[{"at":秒数,"heading":"≤12字小标题","text":"该段内容"}],"keywords":["关键词"]}',
  "sections 的 at 必须取自转写里真实出现过的时间戳，按时间升序，取 4-8 段。",
].join("");
const MAP_SYS = MINUTES_SYS + "这是长视频的一个片段，只总结这个片段本身，title 不要加\"片段\"之类前缀。";

/* ============================ 分块 ============================ */
const CHUNK_OVERLAP_CHARS = 60;   // 块间只回带一小截，够缝合上下文，又不会吃掉整块预算
/* 保证：返回的每一块长度都 ≤ maxChars。
   分块器一旦超限，map-reduce 就等于没做，所以这条不变量比"切得漂亮"更重要。 */
function chunkTranscript(text, maxChars) {
  const lines = [];
  for (const raw of String(text).split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
    if (raw.length <= maxChars) { lines.push(raw); continue; }
    /* 整段没有换行时（有的上游把转写拼成一行）按标点或硬长度强拆 */
    let buf = "";
    for (const ch of raw) {
      buf += ch;
      if (buf.length >= maxChars || "。！？!?；;，,".includes(ch)) { lines.push(buf); buf = ""; }
    }
    if (buf) lines.push(buf);
  }
  const chunks = [];
  let cur = "", tail = "";
  for (const line of lines) {
    if (cur && cur.length + line.length + 1 > maxChars) {
      chunks.push(cur);
      cur = (tail && tail.length + line.length + 1 <= maxChars) ? tail + "\n" + line : line;
    } else {
      cur = cur ? cur + "\n" + line : line;
    }
    tail = (tail + "\n" + line).slice(-CHUNK_OVERLAP_CHARS);
  }
  if (cur) chunks.push(cur);
  return chunks.length ? chunks : [String(text).slice(0, maxChars)];
}

/* 各段小结的时间轴合并：按 at 去重、升序，超过 cap 时均匀抽样。
   关键是"均匀"而不是"取前 N 段"——一条 33 分钟的视频如果取前 10 段，
   时间轴就停在前 3 分钟，和模型编造出来的整齐假象一样没用。 */
function mergeSections(list, cap) {
  const sorted = (list || []).slice().sort((a, b) => a.at - b.at);
  const seen = new Set();
  const uniq = sorted.filter(s => { if (seen.has(s.at)) return false; seen.add(s.at); return true; });
  if (!cap || uniq.length <= cap) return uniq;
  const step = Math.ceil(uniq.length / cap);
  const out = uniq.filter((_, i) => i % step === 0);
  if (out[out.length - 1] !== uniq[uniq.length - 1]) out.push(uniq[uniq.length - 1]);  // 末段必须留
  return out.slice(0, cap);
}

/* ============================ 纪要 ============================ */
async function generateMinutes(cfg, input, onProgress) {
  const transcript = String(input.transcript || "").trim();
  if (transcript.length < 40) throw new AiError("转写内容太短，还不足以生成纪要", 400);
  const durationSec = Number(input.durationSec) || 0;
  const key = cacheKey(cfg, "minutes", input);
  if (!input.force) {
    const hit = cacheGet(key);
    if (hit) return Object.assign({}, hit, { cached: true });
  }
  let minutes, chunked = 0;
  if (transcript.length <= cfg.maxInChars) {
    const r = await chat(cfg, [
      { role: "system", content: MINUTES_SYS },
      { role: "user", content: "转写文本：\n" + transcript },
    ], { maxTokens: 2200, json: true });
    minutes = normalizeMinutes(extractJSON(r.text), durationSec);
    if (!minutes) throw new AiError("模型没有返回可解析的 JSON，请重试或更换模型", 502);
  } else {
    const parts = chunkTranscript(transcript, cfg.maxInChars);
    chunked = parts.length;
    const partials = [];
    for (let i = 0; i < parts.length; i++) {
      if (onProgress) onProgress(i, parts.length, `分段小结 ${i + 1}/${parts.length}…`);
      const r = await chat(cfg, [
        { role: "system", content: MAP_SYS },
        { role: "user", content: `第 ${i + 1}/${parts.length} 段转写：\n` + parts[i] },
      ], { maxTokens: 1200, json: true });
      const p = normalizeMinutes(extractJSON(r.text), 0);
      if (p) partials.push(p);
    }
    if (!partials.length) throw new AiError("分段小结全部失败，未能生成纪要", 502);
    if (onProgress) onProgress(parts.length, parts.length + 1, "正在合并成完整纪要…");
    /* 摘要要点之外，必须把各段小结里已经解析出的真实时间戳一起交给合并阶段。
       早先只喂 title/summary/points，合并阶段没有任何真值可抄，
       于是一条 33 分钟视频的时间轴被编成 0:00~3:30 均匀间隔——看着规整，全是假的。 */
    const digest = partials.map(p =>
      `【${p.title || "片段"}】${p.summary}\n` + (p.points || []).map(x => "· " + x).join("\n") +
      "\n本段真实时间戳：\n" + (p.sections || []).map(s => `[${fmtTs(s.at)}] ${s.heading || ""} ${s.text || ""}`).join("\n")
    ).join("\n\n");
    const r2 = await chat(cfg, [
      { role: "system", content: MINUTES_SYS + "sections 的 at 只能从上面各段已给出的时间戳里选，一个字都不要新编。" },
      { role: "user", content: "下面是一部长视频的分段小结，请合并成一份完整、不重复的纪要：\n\n" + digest },
    ], { maxTokens: 2400, json: true });
    minutes = normalizeMinutes(extractJSON(r2.text), durationSec);
    if (!minutes) throw new AiError("合并阶段没有返回可解析的 JSON", 502);
    /* 时间轴不再让合并阶段重写。实测：各段小结已经交出 16 段带真实时间戳的段落，
       合并阶段"归纳"一次只剩 2 段——33 分钟的视频被压成 0:00 和 0:30。
       各段的 at 是从原文抄来的真值，天然覆盖全片，拼起来比让模型再编一次可靠。
       合并阶段的价值在 title/summary/points/keywords 这些跨段信息上。 */
    minutes.sections = mergeSections(partials.flatMap(p => p.sections), 10);
  }
  const result = Object.assign({}, minutes, { chunked, model: cfg.model, promptVersion: PROMPT_VERSION, generatedAt: Date.now() });
  cacheSet(key, result);
  return Object.assign({}, result, { cached: false });
}

/* ============================ 问答 ============================ */
const STOP_WORDS = new Set(["我们", "这个", "那个", "然后", "但是", "因为", "所以", "可以", "他们", "一个",
  "什么", "就是", "还是", "已经", "现在", "其实", "可能", "大家", "如果", "一下", "没有", "这边", "今天",
  "觉得", "应该", "关于", "进行", "的话", "一些", "非常", "很多", "问题", "时候", "而且", "或者", "这样",
  "那样", "对于", "通过", "以及", "请问", "怎么", "哪些", "有没有", "是不是"]);
const GLOBAL_HINTS = ["整体", "总结", "要点", "摘要", "讲了什么", "说什么", "主要内容", "中心思想", "概括", "想表达", "大概"];

function isGlobalQuestion(q) {
  const s = String(q || "");
  return GLOBAL_HINTS.some(h => s.includes(h));
}
function keysOf(q) {
  const s = String(q || "");
  const cn = (s.match(/[一-龥]{2,4}/g) || []).filter(w => !STOP_WORDS.has(w));
  const en = (s.match(/[A-Za-z]{2,}/g) || []).map(w => w.toLowerCase());
  return Array.from(new Set(cn.concat(en))).slice(0, 8);
}
/* 局部问题的召回：字面命中密度打分，前后各扩一段补语境。够用且零额外成本 */
function recall(segments, question, k) {
  const keys = keysOf(question);
  if (!keys.length || !Array.isArray(segments) || !segments.length) return [];
  const score = segments.map((s, i) => {
    const t = String((s && s.text) || "");
    let hit = 0;
    for (const key of keys) { if (t.includes(key)) hit += key.length; }
    return { i, hit };
  });
  const picked = new Set();
  score.filter(x => x.hit > 0).sort((a, b) => b.hit - a.hit).slice(0, k || 12).forEach(x => {
    for (const j of [x.i - 1, x.i, x.i + 1]) if (j >= 0 && j < segments.length) picked.add(j);
  });
  return Array.from(picked).sort((a, b) => a - b).map(i => segments[i]);
}
function fmtTs(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
}
function askSys(contextLabel) {
  return "你是视频问答助手。只依据下面提供的「" + contextLabel + "」回答问题，禁止编造没出现过的信息。\n" +
    "若所给内容支撑不了答案，直接回答「转写里没有提到」。不要复述问题，不要开场客套。\n" +
    "引用原文时在该句末尾标注时间戳，形如 [03:41]，时间戳必须来自所给内容。回答控制在 300 字内。";
}
/* 模型写时间戳并不老实：让它用 [mm:ss]，它会把 20 秒写成 [20:00]（解析出来是 20 分钟）。
   先按字面值吸附到 ±12 秒内的真实段起点；吸不上且秒位是 00 时，才按"秒被敲进分位"救一次。
   两条都对不上就把超链接拆掉——留个裸文本可以，绝不能编出一个点了会跳到无关内容的假时间点。 */
const CITE_TOL_SEC = 12;
function dropCite(m) { return " " + m.replace(/\s+/g, " ").trim(); }
function repairCites(text, starts, durationSec) {
  if (!Array.isArray(starts) || !starts.length) return { text, cites: [] };
  const nearest = (v) => starts.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), starts[0]);
  const inRange = (at) => !durationSec || at <= durationSec + 5;
  const cites = [];
  const fixed = String(text).replace(/\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]/g, (m, a, b, c) => {
    const use = (at) => {
      if (!cites.some(x => x.at === at)) cites.push({ at });
      return "[" + fmtTs(at) + "]";
    };
    const raw = c ? Number(a) * 3600 + Number(b) * 60 + Number(c) : Number(a) * 60 + Number(b);
    const primary = nearest(raw);
    if (Math.abs(primary - raw) <= CITE_TOL_SEC && inRange(primary)) return use(primary);
    // 字面值落在片长之外、且秒位是 00 —— 这是"把 [00:20] 敲成 [20:00]"的指纹，才做一次换位救援。
    // 字面值本身在片长内却仍然吸不上，说明模型指的是另一个时刻，不能靠换位置猜。
    const swapped = Number(a);
    if (!c && b === "00" && durationSec && raw > durationSec + 5 && swapped < 60) {
      const fallback = nearest(swapped);
      if (Math.abs(fallback - swapped) <= CITE_TOL_SEC && inRange(fallback)) return use(fallback);
    }
    return dropCite(m);
  });
  return { text: fixed, cites: cites.sort((a, b) => a.at - b.at) };
}

async function ask(cfg, input) {
  const question = String(input.question || "").trim();
  if (!question) throw new AiError("请输入问题", 400);
  const global = isGlobalQuestion(question);
  const context = [];
  let label;
  if (global) {
    label = "整片纪要";
    const m = input.minutes;
    if (m && (m.summary || (m.points || []).length)) {
      context.push("摘要：" + (m.summary || ""));
      if ((m.points || []).length) context.push("要点：\n" + m.points.map(p => "· " + p).join("\n"));
      if ((m.sections || []).length) context.push("时间轴：\n" + m.sections.map(s => `[${fmtTs(s.at)}] ${s.heading || ""} ${s.text || ""}`).join("\n"));
    } else if (input.transcript) {
      context.push(String(input.transcript).slice(0, cfg.maxInChars));
    }
  } else {
    label = "相关原文片段";
    const hits = recall(input.segments, question, 12);
    if (hits.length) {
      context.push(hits.map(s => `[${fmtTs(s.start)}] ${String(s.text || "").replace(/^\[?S\d{2,3}\]?/, "")}`).join("\n"));
    } else if (input.transcript) {
      context.push(String(input.transcript).slice(0, 4000));
    }
  }
  if (!context.join("").trim()) throw new AiError("还没有可回答的转写内容", 400);
  const messages = [{ role: "system", content: askSys(label) }];
  const history = Array.isArray(input.history) ? input.history.slice(-4) : [];
  for (const h of history) {
    if (h && (h.role === "user" || h.role === "ai") && h.text) {
      messages.push({ role: h.role === "user" ? "user" : "assistant", content: String(h.text).slice(0, 600) });
    }
  }
  messages.push({ role: "user", content: `【${label}】\n${context.join("\n")}\n\n问题：${question}` });
  const r = await chat(cfg, messages, { model: cfg.fastModel, maxTokens: 900, temperature: 0.2 });
  const starts = (Array.isArray(input.segments) ? input.segments : [])
    .map(s => Math.round(Number(s && s.start))).filter(n => isFinite(n) && n >= 0);
  const repaired = repairCites(r.text, starts, Number(input.durationSec) || 0);
  return { answer: repaired.text, cites: repaired.cites, global, model: r.model };
}

/* ============================ 状态对外 ============================ */
function status(cfg) {
  cfg = cfg || config();
  const s = state();
  const spent = estCny(cfg, s.usage.tokensIn, s.usage.tokensOut);
  let host = "";
  try { host = new URL(cfg.base).host; } catch (e) {}
  return {
    enabled: !!cfg.enabled,
    hasKey: !!cfg.key,
    envOverridden: !!(process.env.AI_TINGJI_LLM_KEY || process.env.AI_TINGJI_LLM_BASE),
    model: cfg.model,
    base: cfg.base,                           // 只有地址，不含 Key；设置页回填要用
    host,                                  // 只回主机名，绝不回 Key、也不回完整 URL
    promptVersion: PROMPT_VERSION,
    maxInChars: cfg.maxInChars,
    monthTokens: s.usage.tokensIn + s.usage.tokensOut,
    monthCalls: s.usage.calls,
    monthEstCny: spent == null ? null : Number(spent.toFixed(4)),
    budgetCny: cfg.budgetCny || 0,
    priced: !!(cfg.priceInPerM || cfg.priceOutPerM),
    cacheEntries: Object.keys(s.cache).length,
  };
}

/* 设置页「测试」：一次极小调用，顺便把推理模型空正文的问题暴露给用户 */
async function testConnection() {
  const cfg = config();
  if (!cfg.enabled) throw new AiError("接口地址或 Key 还没填完整", 503);
  const t0 = Date.now();
  const r = await chat(cfg, [{ role: "user", content: "回复两个字：正常" }], { maxTokens: 300 });
  return { ok: true, ms: Date.now() - t0, model: r.model, sample: r.text.slice(0, 20), reasoning: r.reasoning };
}

module.exports = {
  AiError, config, status, saveConfig, testConnection, metric, chat, extractJSON, toSeconds, normalizeMinutes,
  generateMinutes, ask, isGlobalQuestion, recall, repairCites, cacheKey, cachedMinutes, chunkTranscript,
  mergeSections,
  quotaGuard, quotaCommit, PROMPT_VERSION,
};
