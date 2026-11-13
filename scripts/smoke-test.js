#!/usr/bin/env node
/**
 * 冒烟测试：把 P0 安全修复与新增接口固化成回归测试
 *   npm test
 *
 * 覆盖范围：
 *   1. 回环绑定（不应监听 0.0.0.0）
 *   2. 同源守卫（跨站 Origin 应 403）
 *   3. 令牌鉴权（AI_TINGJI_TOKEN 开启后无令牌 401）
 *   4. /api/watch 目录白名单（家目录之外应拒绝）
 *   5. /api/transcribe 的 baseURL 校验（协议 + SSRF：内网/元数据/CGNAT 拒绝、302 不跟随、白名单逃生阀）
 *   6. 上传 + 转写任务全链路（含串行排队）
 */
const { spawn, execFileSync } = require('child_process');
const os = require('os');
const net = require('net');
const path = require('path');
const fs = require('fs');

const root = path.join(__dirname, '..');
const PORT = 3400 + Math.floor(Math.random() * 200);
const UPSTREAM = 3900 + Math.floor(Math.random() * 200);
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? '  → ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* 生成一段 0.2 秒静音 WAV，避免测试依赖 ffmpeg */
function tinyWav() {
  const sr = 16000, n = sr * 0.2;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  return buf;
}

/* 假上游：冒充 OpenAI 兼容转写接口 */
function startUpstream() {
  return new Promise((resolve) => {
    let n = 0;
    const srv = net.createServer(() => {});
    const http = require('http');
    const s = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', c => chunks.push(c));
      req.on('end', () => {
        n++;
        setTimeout(() => {                 // 延迟 600ms，便于观察排队
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            text: `[0.0][S01]第${n}段[1.0]`,
            segments: [{ start: 0, end: 1, text: `[S01]第${n}段` }],
          }));
        }, 600);
      });
    });
    s.listen(UPSTREAM, '127.0.0.1', () => { srv.close(); resolve(s); });
  });
}

function startServer(env) {
  /* 关键隔离：LLM 配置指向一个不存在的路径，否则测试会读到开发者本机
     .llm-config.json 里的真 Key，拿真实账号发请求、花真钱。
     状态文件每次独占，配额与缓存才不会跨运行互相污染。 */
  const home = path.join(os.tmpdir(), 'ai-tingji-smoke');
  try { fs.mkdirSync(home, { recursive: true }); } catch (e) {}
  const uniq = `${PORT}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const base = {
    PORT: String(PORT),
    /* 每次独占一份配置与状态：既不读开发者本机真 Key，也不会被上一次运行写脏 */
    AI_TINGJI_LLM_CONFIG: path.join(home, `absent-${uniq}.json`),
    AI_TINGJI_AI_STATE: path.join(home, `state-${uniq}.json`),
    /* 下载代理同理：不隔离就会读写到开发机那份真代理配置上 */
    AI_TINGJI_YTDLP_PROXY_FILE: path.join(home, `proxy-${uniq}.txt`),
    AI_TINGJI_YTDLP_PROXY: '',
    /* 服务端媒体登记 / 任务状态也独占一份，测试不会写脏开发机的 .server-state.json */
    AI_TINGJI_SERVER_STATE: path.join(home, `server-state-${uniq}.json`),
  };
  const p = spawn(process.execPath, [path.join(root, 'web', 'server.js')], {
    cwd: root, env: Object.assign({}, process.env, base, env), stdio: 'ignore',
  });
  return p;
}
async function waitUp(ms = 8000, headers = {}) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const r = await fetch(`${BASE}/api/watch/config`, { headers });
      if (r.ok || r.status === 401) return true;
    } catch (e) {}
    await sleep(200);
  }
  return false;
}
/* 监听在非回环地址上应连不通 —— 证明只绑了 127.0.0.1 */
function lanIp() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.family === 'IPv4' && !i.internal) return i.address;
    }
  }
  return null;
}
function notBoundOnLan(ip) {
  return new Promise((resolve) => {
    const s = net.connect({ host: ip, port: PORT });
    const done = (v) => { s.destroy(); resolve(v); };
    s.setTimeout(1200);
    s.on('connect', () => done(false));
    s.on('timeout', () => done(true));
    s.on('error', () => done(true));
  });
}

(async () => {
  console.log(`\n冒烟测试  代理 :${PORT}   假上游 :${UPSTREAM}\n`);
  const upstream = await startUpstream();
  let srv = startServer({});
  if (!(await waitUp())) { console.error('代理未能启动'); upstream.close(); srv.kill(); process.exit(1); }

  /* 1. 回环绑定 */
  console.log('[1] 网络暴露面');
  const ip = lanIp();
  if (ip) check(`只监听回环（${ip}:${PORT} 不可达）`, await notBoundOnLan(ip));
  else console.log('  - 无外部网卡，跳过绑定检查');

  /* 2. 同源守卫 */
  console.log('[2] 同源守卫');
  let r = await fetch(`${BASE}/api/watch/config`, { headers: { Origin: 'http://evil.example.com' } });
  check('跨站 Origin → 403', r.status === 403, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/watch/config`, { headers: { Origin: `http://localhost:${PORT}` } });
  check('本机 Origin → 200', r.status === 200, `实际 ${r.status}`);
  r = await fetch(`${BASE}/`);
  check('首页可访问', r.status === 200, `实际 ${r.status}`);

  /* 3. 目录白名单 */
  console.log('[3] 监听目录白名单');
  r = await fetch(`${BASE}/api/watch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${PORT}` },
    body: JSON.stringify({ enabled: true, dir: process.platform === 'win32' ? 'C:\\Windows' : '/etc' }),
  });
  check('系统目录被拒绝', r.status === 400, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/watch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${PORT}` },
    body: JSON.stringify({ enabled: true, dir: path.join(os.homedir(), 'Downloads') }),
  });
  check('家目录下允许', r.status === 200, `实际 ${r.status}`);

  /* 4. baseURL 协议校验 */
  console.log('[4] 转写接口校验');
  r = await fetch(`${BASE}/api/transcribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${PORT}` },
    body: JSON.stringify({ filename: 'a.wav', dataBase64: 'AAAA', config: { baseURL: 'file:///etc/passwd' } }),
  });
  check('非 http(s) baseURL 被拒绝', r.status === 400, `实际 ${r.status}`);

  /* 5. 上传 + 任务队列 */
  console.log('[5] 上传与转写任务');
  const wav = tinyWav();
  r = await fetch(`${BASE}/api/upload`, {
    method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-filename': 'smoke.wav' }, body: wav,
  });
  const up = await r.json().catch(() => ({}));
  check('上传成功并返回 key', r.status === 200 && !!up.key, JSON.stringify(up));
  /* 媒体流 Range：异常区间以前会算出负 Content-Length，直接把响应挂掉 */
  const badRange = await fetch(`${BASE}/media/${up.key}`, { headers: { Range: 'bytes=99999-1' } });
  check('非法 Range（start>end）返回 416', badRange.status === 416, String(badRange.status));
  const okRange = await fetch(`${BASE}/media/${up.key}`, { headers: { Range: 'bytes=0-9' } });
  check('合法 Range 仍返回 206 且 Content-Range 正确',
    okRange.status === 206 && okRange.headers.get('content-range') === `bytes 0-9/${wav.length}`,
    `${okRange.status} ${okRange.headers.get('content-range')}`);
  const ver = await (await fetch(`${BASE}/api/version`)).json();
  check('版本号取自 package.json，不再是页面硬编码的 v2.0',
    ver.ok === true && ver.version === require(path.join(root, 'package.json')).version, JSON.stringify(ver));
  const cfg = { baseURL: `http://127.0.0.1:${UPSTREAM}/v1`, model: 'fake' };
  const mk = (title) => fetch(`${BASE}/api/jobs/transcribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ media: up.key, config: cfg, title: title || '' }),
  }).then(x => x.json());
  const j1 = await mk(), j2 = await mk('手机派来的那条');
  check('两个任务均已创建', !!j1.job && !!j2.job, JSON.stringify([j1, j2]));
  await sleep(300);
  const s2 = await (await fetch(`${BASE}/api/jobs/status?job=${j2.job}`)).json();
  check('第二个任务进入排队', s2.queued === true || s2.status === 'queued', JSON.stringify(s2));
  /* 排队不能只说"排队中"：手机/电脑看到这句话都会以为卡死 */
  check('排队文案说清第几位、在等谁',
    /排队中 · 第 1 位/.test(s2.stage) && /正在处理/.test(s2.stage), s2.stage);

  /* 电脑端任务条的数据源：下载 + 转写合成一份清单，谁发起的、跑到哪都要在 */
  const ls = await (await fetch(`${BASE}/api/jobs/list`)).json();
  check('任务总览列出两个任务并标记正在跑',
    Array.isArray(ls.jobs) && ls.jobs.length >= 2 && ls.running === true,
    JSON.stringify(ls).slice(0, 160));
  const row1 = (ls.jobs || []).find(x => x.id === j1.job);
  const row2 = (ls.jobs || []).find(x => x.id === j2.job);
  check('总览里在跑的任务有百分比，排队的有位次',
    !!row1 && row1.status === 'running' && typeof row1.percent === 'number'
    && !!row2 && /第 1 位/.test(row2.stage), JSON.stringify([row1, row2]).slice(0, 240));
  check('任务带来源与可读名字（本机回退到文件名，手机可带标题）',
    !!row1 && row1.src === 'pc' && /\.wav$/.test(row1.label) && !!row2 && row2.label === '手机派来的那条',
    JSON.stringify([row1 && row1.label, row2 && row2.label, row1 && row1.src]));
  let s1 = null;
  for (let i = 0; i < 40; i++) {
    s1 = await (await fetch(`${BASE}/api/jobs/status?job=${j1.job}`)).json();
    if (s1.status === 'done' || s1.status === 'error') break;
    await sleep(400);
  }
  check('第一个任务完成', s1 && s1.status === 'done', JSON.stringify(s1));
  check('结果含分段', !!(s1 && s1.result && s1.result.segments && s1.result.segments.length));
  r = await fetch(`${BASE}/api/jobs/status?job=tr_notexist`);
  check('未知任务 → 404', r.status === 404, `实际 ${r.status}`);

  /* 5.5 模型状态灯：模型服务在不在这台机器上、就绪没有，前端必须能判断 */
  console.log('[5.5] 模型状态端点');
  r = await fetch(`${BASE}/api/model/status`);
  const ms = await r.json().catch(() => ({}));
  check('GET /api/model/status → 200', r.status === 200, `实际 ${r.status}`);
  check('返回布尔 reachable / ready', typeof ms.reachable === 'boolean' && typeof ms.ready === 'boolean', JSON.stringify(ms).slice(0, 90));
  /* 把探针指到一个必定无人监听的端口，验证「模型没起来」是一种正常状态而非 500 */
  srv.kill(); await sleep(500);
  srv = startServer({ AI_TINGJI_MOSS_URL: 'http://127.0.0.1:9' });
  await waitUp();
  const down = await (await fetch(`${BASE}/api/model/status`)).json();
  check('模型未启动 → reachable=false 且不是 500', down.reachable === false && down.ready === false, JSON.stringify(down).slice(0, 90));
  srv.kill(); await sleep(500);
  srv = startServer({});
  await waitUp();

  /* 5.6 SSRF 防护：baseURL 由客户端传入，服务端不得被指挥去摸内网 */
  console.log('[5.6] 转发地址 SSRF 防护');
  const postTranscribe = async (baseURL) => {
    const r = await fetch(`${BASE}/api/transcribe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'a.wav', dataBase64: 'AAAA', config: { baseURL } }),
    });
    return { code: r.status, body: await r.json().catch(() => ({})) };
  };
  for (const [label, url] of [
    ['路由器后台', 'http://192.168.1.1/v1'],
    ['云主机元数据', 'http://169.254.169.254/latest/meta-data/'],
    ['内网 10 段', 'http://10.0.0.5/v1'],
    ['CGNAT/Tailscale 段', 'http://100.64.0.1/v1'],
    ['IPv6 唯一本地地址', 'http://[fd00::1]/v1'],
  ]) {
    const r = await postTranscribe(url);
    check(`${label} → 400 拒绝`, r.code === 400 && /内网|必须|解析/.test(r.body.error || ''), `${r.code} ${JSON.stringify(r.body).slice(0, 70)}`);
  }
  const loop = await postTranscribe(`http://127.0.0.1:${UPSTREAM}/v1`);
  check('回环地址仍放行（本机模型服务靠它）', loop.code === 200, `${loop.code} ${JSON.stringify(loop.body).slice(0, 60)}`);

  /* 302 是最容易漏的绕法：白名单挡住直连，挡不住「先跳一下再进内网」 */
  const redir = await new Promise((resolve) => {
    const s = require('http').createServer((req, res) => {
      req.resume();
      req.on('end', () => { res.writeHead(302, { Location: 'http://127.0.0.1:9/v1' }); res.end(); });
    });
    s.listen(3977, '127.0.0.1', () => resolve(s));
  });
  const r302 = await postTranscribe('http://127.0.0.1:3977/v1');
  check('接口返回 302 时不跟随、直接拒绝', r302.code === 400 && /重定向/.test(r302.body.error || ''), `${r302.code} ${JSON.stringify(r302.body).slice(0, 70)}`);
  redir.close();

  /* 白名单逃生阀：显式登记的地址不再被挡 */
  srv.kill(); await sleep(500);
  srv = startServer({ AI_TINGJI_PROXY_ALLOW: 'internal.test' });
  await waitUp();
  const hatch = await postTranscribe('http://internal.test:9/v1');
  check('AI_TINGJI_PROXY_ALLOW 登记的地址不再被挡', hatch.code !== 400, `${hatch.code} ${JSON.stringify(hatch.body).slice(0, 70)}`);
  srv.kill(); await sleep(500);
  srv = startServer({});
  await waitUp();

  /* 6. 令牌模式 */
  console.log('[6] 令牌鉴权');
  srv.kill(); await sleep(600);
  srv = startServer({ AI_TINGJI_TOKEN: 'tok-123' });
  if (!(await waitUp(8000, { 'x-ai-tingji-token': 'tok-123' }))) { console.error('令牌模式代理未能启动'); upstream.close(); srv.kill(); process.exit(1); }
  r = await fetch(`${BASE}/api/watch/config`);
  check('本机无令牌 → 200（本机免令牌）', r.status === 200, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/watch/config`, { headers: { 'x-ai-tingji-token': 'tok-123' } });
  check('带令牌头 → 200', r.status === 200, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/watch/config?token=tok-123`);
  check('查询串令牌 → 200', r.status === 200, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/lan/info`);
  const li = await r.json();
  check('lan/info 返回本机令牌', r.status === 200 && li.token === 'tok-123', `实际 ${JSON.stringify(li).slice(0, 80)}`);

  upstream.close(); srv.kill();

  /* ================= AI 内核 ================= */
  const aiMod = require(path.join(root, 'web', 'ai.js'));
  console.log('\n[6.9] 转写进度算术（进度不许说谎）');
  const pg = require(path.join(root, 'web', 'progress.js'));
  const T0 = 1000000;
  const segJob = (done, total, segTimes, elapsedMs) => ({
    status: 'running', phase: 'segment', percent: pg.PCT.seg,
    segStartedAt: T0, done, total, segTimes, phaseStartedAt: T0,
  });
  /* 这就是那条 33 分钟视频踩过的坑：历史速率 220 毫秒/音频秒，实测要 840，
     旧实现第一段就冲到 19% 然后封顶冻住五分钟 */
  const firstSeg = segJob(0, 11, [], 5 * 60 * 1000);
  check('第一段没有实测值时进度不得超前锚点',
    pg.jobPercent(firstSeg, T0 + 5 * 60 * 1000) === pg.PCT.seg,
    String(pg.jobPercent(firstSeg, T0 + 5 * 60 * 1000)));
  check('段内封顶不得越过下一段锚点', (() => {
    const j = segJob(3, 10, [40000, 41000, 39000], 10 * 60 * 1000);   // 远超单段实测耗时
    const p = pg.jobPercent(j, T0 + 10 * 60 * 1000);
    const nextAnchor = pg.PCT.seg + Math.floor((pg.PCT.segEnd - pg.PCT.seg) * 4 / 10);
    return p < nextAnchor;
  })());
  check('段数推进时进度单调上升且末段收敛到 segEnd', (() => {
    const ts = [40000, 40000, 40000];
    let prev = -1;
    for (let d = 0; d <= 6; d++) {
      const p = pg.jobPercent(segJob(d, 6, ts.slice(0, Math.min(d, 3)), 0), T0);
      if (p < prev) return false;
      prev = p;
    }
    return prev === pg.PCT.seg + Math.floor((pg.PCT.segEnd - pg.PCT.seg) * 0.999);
  })());
  check('完成即 100，失败停在真实锚点而不是写 100', (() => {
    const ok = pg.jobPercent({ status: 'done', phase: 'done', percent: 55 }, T0) === 100;
    const bad = pg.jobPercent({ status: 'error', phase: 'segment', percent: pg.PCT.seg, total: 0 }, T0) === pg.PCT.seg;
    return ok && bad;
  })());
  check('阶段文案：无实测时只报已用时间，不编 ETA', (() => {
    const s = pg.liveStage(segJob(0, 11, [], 3 * 60 * 1000), T0 + 3 * 60 * 1000);
    return s.includes('本段已 3 分') && !s.includes('约需');
  })());
  check('阶段文案：有实测后给出本任务的段均预估', (() => {
    const s = pg.liveStage(segJob(2, 11, [600000], 60 * 1000), T0 + 60 * 1000);
    return /约需 10 分 00 秒/.test(s);
  })());
  check('单段视频（total=1）也不会从 12% 直接跳 96%', (() => {
    const mid = pg.jobPercent(segJob(0, 1, [40000], 20000), T0 + 20000);
    return mid > pg.PCT.seg && mid < pg.PCT.segEnd;
  })());

  console.log('\n[7] AI 内核纯函数（解析实测踩过的坑）');
  const fenced = aiMod.extractJSON('```json\n{"title":"甲","points":["a","b"]}\n```');
  check('剥掉 markdown 围栏后能解析（模型不听"不要代码块"）', !!fenced && fenced.title === '甲', JSON.stringify(fenced));
  check('裸 JSON 也能解析', aiMod.extractJSON('{"a":1}').a === 1);
  check('前后有废话时取首个 {...}', aiMod.extractJSON('好的，结果如下：{"a":2} 以上。').a === 2);
  check('彻底不是 JSON 时返回 null', aiMod.extractJSON('我不会') === null);
  check('toSeconds 吃 "00:12" / "1:02:03" / 12 / "12"',
    aiMod.toSeconds('00:12') === 12 && aiMod.toSeconds('1:02:03') === 3723 && aiMod.toSeconds(12) === 12 && aiMod.toSeconds('12') === 12);
  const norm = aiMod.normalizeMinutes({
    title: '标题', summary: '摘要', points: ['要点1', null, ''],
    sections: [{ at: '00:12', heading: '甲', text: '内容甲' }, { at: '99:99', heading: '编的', text: '越界段落' }, { at: 30, text: '内容乙' }],
    keywords: ['k1'], extraGarbage: '模型多吐的东西不该被带出去',
  }, 120);
  check('at 字符串时间戳归一化为秒', norm.sections[0].at === 12, JSON.stringify(norm.sections[0]));
  check('超出视频时长的段落被丢弃（不画到不存在的位置）',
    norm.sections.length === 2 && !JSON.stringify(norm.sections).includes('越界'), JSON.stringify(norm.sections.map(s => s.at)));
  check('sections 按时间升序', norm.sections.every((s, i) => i === 0 || s.at >= norm.sections[i - 1].at));
  check('未知字段被白名单挡掉', !('extraGarbage' in norm));
  check('全空结果判为失败而非空纪要', aiMod.normalizeMinutes({ title: '', summary: '', points: [], sections: [], keywords: [] }, 0) === null);
  check('全局问题判定', aiMod.isGlobalQuestion('整体讲了什么') && !aiMod.isGlobalQuestion('小惠姐姐是谁'));
  const segs = [{ start: 0, text: '开场白' }, { start: 10, text: '讲交越失真怎么产生' }, { start: 20, text: '解决办法是加偏置' }, { start: 30, text: '闲聊' }];
  const hits = aiMod.recall(segs, '交越失真', 3);
  check('召回命中相关段并前后扩一段', hits.some(h => h.start === 10) && hits.some(h => h.start === 20), JSON.stringify(hits.map(h => h.start)));
  const manyLines = aiMod.chunkTranscript(Array.from({ length: 40 }, (_, i) => `第${i}行内容内容`).join('\n'), 200);
  check('分块数>1 且每块严格不超上限', manyLines.length > 1 && manyLines.every(c => c.length <= 200),
    `${manyLines.length} 块 / 最长 ${Math.max(...manyLines.map(c => c.length))}`);
  const oneLine = aiMod.chunkTranscript('这是一句没有换行的转写内容，一直写下去。'.repeat(40), 200);
  check('整段无换行时也能拆开且不超上限', oneLine.length > 1 && oneLine.every(c => c.length <= 200),
    `${oneLine.length} 块 / 最长 ${Math.max(...oneLine.map(c => c.length))}`);
  const noLoss = aiMod.chunkTranscript(Array.from({ length: 30 }, (_, i) => `第${i}句。`).join('\n'), 120);
  check('分块不丢内容（块数×容量足够覆盖原文）',
    noLoss.reduce((a, c) => a + c.length, 0) >= Array.from({ length: 30 }, (_, i) => `第${i}句。`).join('\n').length,
    `${noLoss.length} 块`);
  const rep = aiMod.repairCites('原因是门槛电压 [20:00]，偏置见 [00:30]。', [0, 6, 14, 20, 30, 40], 48);
  check('模型把 20 秒写成 [20:00] 时吸附到真实段起点', rep.text.includes('[00:20]') && rep.cites.some(c => c.at === 20), rep.text);
  check('校正后的引用都落在视频时长内', rep.cites.every(c => c.at >= 0 && c.at <= 48), JSON.stringify(rep.cites));
  const rep2 = aiMod.repairCites('没有段落信息时 [99:99] 保持原样', [], 0);
  check('无段落可比对时不硬造时间点', rep2.text.includes('[99:99]'));

  console.log('\n[8] AI 端点（假上游可切换返回形态）');
  let aiMode = 'fenced', aiCalls = 0, lastPrompt = '';
  const LLM = 3988;
  const llmSrv = require('http').createServer((req, res) => {
    if (req.url.startsWith('/mode')) {
      aiMode = new URL(req.url, 'http://x').searchParams.get('m') || 'fenced';
      res.writeHead(200); return res.end('ok');
    }
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      aiCalls++;
      lastPrompt = String(chunks.join(''));
      const reply = (message, usage) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message }], usage: usage || { prompt_tokens: 100, completion_tokens: 50 } }));
      };
      const minutes = {
        title: '乙类功放课', summary: '讲了交越失真与偏置。', points: ['静态电流近零', '过零两边截止', '加偏置解决'],
        sections: [{ at: '00:12', heading: '特点', text: '静态工作点在截止点附近' }, { at: '00:38', heading: '成因', text: '门槛电压导致交越失真' }],
        keywords: ['交越失真', '偏置'],
      };
      if (aiMode === 'badjson') return reply({ content: '抱歉，我做不到' });
      if (aiMode === 'qa') return reply({ content: '因为晶体管有导通门槛电压，信号过零附近两边都截止 [20:00]。' });
      if (aiMode === 'qamixed') return reply({ content: '门槛电压导致过零失真 [13:37]。字段写反的 [20:00]。越界但可读成秒的 [05:00]。' });
      if (aiMode === 'empty') return reply({ content: '', reasoning_content: '思考中' }, { prompt_tokens: 10, completion_tokens: 1200, completion_tokens_details: { reasoning_tokens: 1190 } });
      if (aiMode === 'fenced') return reply({ content: '```json\n' + JSON.stringify(minutes) + '\n```' });
      return reply({ content: JSON.stringify(minutes) });
    });
  });
  await new Promise(r => llmSrv.listen(LLM, '127.0.0.1', r));
  const llmCtl = m => fetch(`http://127.0.0.1:${LLM}/mode?m=${m}`).then(x => x.text());
  const TR = '同学们注意今天我们讲乙类互补推挽功率放大电路。它的核心特点是静态工作点设置在截止点附近。交越失真因为门槛电压。解决办法是加偏置。作业是第三题第七题。';

  console.log('  —— 未配置');
  srv.kill(); await sleep(500);
  srv = startServer({});
  await waitUp();
  const st0 = await (await fetch(`${BASE}/api/ai/status`)).json();
  check('未配置时 enabled=false 且响应里没有 key 字段', st0.enabled === false && !('key' in st0), JSON.stringify(st0).slice(0, 70));
  const noCfg = await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript: TR }) });
  const noCfgBody = await noCfg.json().catch(() => ({}));
  check('未配置时纪要请求 → 503 且提示去哪配', noCfg.status === 503 && /设置/.test(noCfgBody.error || ''), `${noCfg.status} ${JSON.stringify(noCfgBody).slice(0, 60)}`);
  const noKey = await fetch(`${BASE}/api/ai/key`);
  check('未配置大模型时 /api/ai/key 返回 409 而不是空对象', noKey.status === 409, String(noKey.status));

  console.log('  —— 配好假上游');
  srv.kill(); await sleep(500);
  srv = startServer({
    AI_TINGJI_LLM_BASE: `http://127.0.0.1:${LLM}`, AI_TINGJI_LLM_KEY: 'test-key', AI_TINGJI_LLM_MODEL: 'glm-test',
    AI_TINGJI_LLM_DAY_MINUTES: '20', AI_TINGJI_LLM_DAY_ASK: '20',
  });
  await waitUp();
  const mkBody = extra => JSON.stringify(Object.assign({ transcript: TR, durationSec: 120, segments: segs }, extra));
  const m1 = await (await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody() })).json();
  check('短文本一次成稿', m1.ok === true && (m1.points || []).length === 3, JSON.stringify(m1).slice(0, 80));
  check('围栏 JSON 解析 + 时间戳归一化贯通到端点', !!m1.sections && m1.sections[0].at === 12, JSON.stringify(m1.sections && m1.sections[0]));
  const before = aiCalls;
  const m2 = await (await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody() })).json();
  check('第二次命中缓存，不再打上游', m2.cached === true && aiCalls === before, `cached=${m2.cached} 新增调用 ${aiCalls - before}`);
  const m3 = await (await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody({ force: true }) })).json();
  check('force=true 会重算', m3.cached === false && aiCalls === before + 1, `新增调用 ${aiCalls - before}`);

  await llmCtl('badjson');
  const bad = await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody({ transcript: TR + TR + TR, force: true }) });
  const badj = await bad.json();
  check('模型返回非 JSON → 502 且提示可诊断', bad.status === 502 && /JSON/.test(badj.error || ''), `${bad.status} ${JSON.stringify(badj).slice(0, 70)}`);
  await llmCtl('empty');
  const emp = await (await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody({ force: true }) })).json();
  check('推理模型空正文 → 报出 reasoning token 而非"返回空"', /reasoning/i.test(emp.error || ''), JSON.stringify(emp).slice(0, 100));
  await llmCtl('ok');

  console.log('\n[8.5] 问答双路');
  await llmCtl('qa');
  const q1 = await (await fetch(`${BASE}/api/ai/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: '整体讲了什么', transcript: TR, segments: segs }) })).json();
  check('全局问题走「整片纪要」上下文', q1.ok === true && q1.global === true && /整片纪要/.test(lastPrompt), JSON.stringify(q1).slice(0, 60));
  const q2 = await (await fetch(`${BASE}/api/ai/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: '交越失真怎么解决', transcript: TR, segments: segs, durationSec: 120 }) })).json();
  check('局部问题走「相关原文片段」召回', q2.global === false && /相关原文片段/.test(lastPrompt) && /门槛电压|偏置/.test(lastPrompt), JSON.stringify(q2).slice(0, 60));
  check('端点回来的引用已被校正到真实段起点', /\[00:20\]/.test(q2.answer) && q2.cites[0].at === 20, q2.answer);
  await llmCtl('qamixed');
  const q3 = await (await fetch(`${BASE}/api/ai/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: '交越失真怎么解决', transcript: TR, segments: segs, durationSec: 120 }) })).json();
  check('吸附不上的假时间戳保留文字但不进 cites（前端就不给加链接）',
    /\[13:37\]/.test(q3.answer) && !q3.cites.some(c => c.at > 125), q3.answer + ' ' + JSON.stringify(q3.cites));
  check('秒位 00 且字面值超出片长 → 按"秒被敲进分位"换位救援', q3.cites.some(c => c.at === 20), JSON.stringify(q3.cites));
  check('cites 全部落在真实段起点上', q3.cites.length > 0 && q3.cites.every(c => segs.some(s => s.start === c.at)), JSON.stringify(q3.cites));
  await llmCtl('ok');

  console.log('\n[8.6] 长文本走异步 job（map-reduce 路径）');
  srv.kill(); await sleep(500);
  srv = startServer({
    AI_TINGJI_LLM_BASE: `http://127.0.0.1:${LLM}`, AI_TINGJI_LLM_KEY: 'test-key',
    AI_TINGJI_LLM_MODEL: 'glm-test', AI_TINGJI_LLM_MAX_IN_CHARS: '120',
  });
  await waitUp();
  const LONG = Array.from({ length: 14 }, (_, i) => `第${i}句话说明一个课堂要点，需要展开讲讲。`).join('\n');
  const start = await (await fetch(`${BASE}/api/ai/minutes`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ transcript: LONG, durationSec: 697 }),
  })).json();
  check('超上限时返回 job 而不是同步死等', !!start.job && start.async === true, JSON.stringify(start).slice(0, 70));
  const curve = [];
  let mj = null;
  for (let i = 0; i < 40; i++) {
    const s = await (await fetch(`${BASE}/api/ai/minutes/status?job=${encodeURIComponent(start.job)}`)).json();
    curve.push(s.percent);
    if (s.status === 'done') { mj = s; break; }
    if (s.status === 'error') { check('异步纪要不应失败', false, s.error); break; }
    await sleep(300);
  }
  check('异步任务完成并给出纪要', !!mj && mj.result && (mj.result.points || []).length === 3, JSON.stringify(mj && mj.percent));
  const back = curve.filter((p, i) => i > 0 && p < curve[i - 1]).length;
  check('进度单调不回退', back === 0, curve.join(','));
  check('进度最终到 100%', curve[curve.length - 1] === 100, String(curve[curve.length - 1]));
  check('分段数被记录（chunked>1 说明走了 map-reduce）', mj && mj.result.chunked > 1, 'chunked=' + (mj && mj.result.chunked));
  /* 时间轴合并的不变量：去重、升序、超限时均匀抽样且必须留末段。
     之前正是"取前 N 段"让 33 分钟视频的时间轴停在前 3 分钟 */
  const many = [];
  for (let i = 0; i <= 40; i++) many.push({ at: i * 60, heading: 'h' + i, text: 't' + i });
  many.push({ at: 60, heading: '重复', text: '应被去掉' });
  const merged = aiMod.mergeSections(many, 10);
  check('时间轴合并不超上限且升序无重复',
    merged.length <= 10 && merged.every((s, i, a) => i === 0 || a[i - 1].at < s.at), JSON.stringify(merged.map(s => s.at)));
  check('时间轴保留全片末段（不是只取前 10 段）',
    merged[merged.length - 1].at === 2400, '末段=' + merged[merged.length - 1].at);
  check('时间轴起点仍在全片开头', merged[0].at === 0, String(merged[0].at));
  check('段数不超过上限时原样保留', aiMod.mergeSections([{ at: 5 }, { at: 1 }], 10).map(s => s.at).join(',') === '1,5');
  check('空输入不炸', aiMod.mergeSections([], 10).length === 0 && aiMod.mergeSections(null, 10).length === 0);

  console.log('\n[8.7] 日配额（上限=1）与 SSRF');
  srv.kill(); await sleep(500);
  srv = startServer({
    AI_TINGJI_LLM_BASE: `http://127.0.0.1:${LLM}`, AI_TINGJI_LLM_KEY: 'test-key',
    AI_TINGJI_LLM_MODEL: 'glm-test', AI_TINGJI_LLM_DAY_MINUTES: '1',
  });
  await waitUp();
  const q1r = await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody({ force: true }) });
  check('上限=1：第 1 次真实生成放行', q1r.status === 200, String(q1r.status));
  const q2r = await (await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody() })).json();
  check('命中缓存不扣配额（第 2 次仍 200，不是 429）', q2r.ok === true && q2r.cached === true, JSON.stringify(q2r).slice(0, 70));
  const q3r = await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody({ force: true }) });
  check('第 3 次真实生成被 429 拦住', q3r.status === 429, String(q3r.status));

  srv.kill(); await sleep(500);
  srv = startServer({ AI_TINGJI_LLM_BASE: 'http://192.168.1.1/v1', AI_TINGJI_LLM_KEY: 'k' });
  await waitUp();
  const ssrf = await fetch(`${BASE}/api/ai/minutes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody() });
  check('大模型地址指向内网 → 400 拒绝（与转写同一道守卫）', ssrf.status === 400, String(ssrf.status));

  console.log('\n[8.8] AI 配置写入与「仅本机」限制');
  srv.kill(); await sleep(500);
  /* 开一个令牌，才能验证 Key 同步端点不再对「同网段任意设备」敞开 */
  srv = startServer({ HOST: '0.0.0.0', AI_TINGJI_TOKEN: 'smoke-lan-token' });
  await waitUp();
  const cfgRes = await fetch(`${BASE}/api/ai/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ base: `http://127.0.0.1:${LLM}`, key: 'k1', model: 'glm-x' }),
  });
  const cfgJson = await cfgRes.json();
  check('本机可写入 AI 配置且即刻生效', cfgRes.status === 200 && cfgJson.enabled === true, JSON.stringify(cfgJson).slice(0, 80));
  const stAfter = await (await fetch(`${BASE}/api/ai/status`)).json();
  check('status 只回 hasKey，绝不回传 Key', !('key' in stAfter) && stAfter.hasKey === true, JSON.stringify(stAfter).slice(0, 80));
  const tst = await fetch(`${BASE}/api/ai/test`, { method: 'POST' });
  check('本机测试连接可用', tst.status === 200, String(tst.status));
  if (ip) {
    const lanCfg = await fetch(`http://${ip}:${PORT}/api/ai/config`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'evil' }),
    });
    check('局域网不得改 AI 配置 → 403（免令牌网段也不能换掉你的账号）', lanCfg.status === 403, String(lanCfg.status));
    const lanTest = await fetch(`http://${ip}:${PORT}/api/ai/test`, { method: 'POST' });
    check('局域网不得发起连接测试 → 403', lanTest.status === 403, String(lanTest.status));

    /* 上面两条守住了写入口，这三条要保证手机真的能用：App 只调 status/minutes/ask */
    const lanStatus = await (await fetch(`http://${ip}:${PORT}/api/ai/status`)).json();
    check('手机可读 /api/ai/status 判断能不能用 AI，且拿不到 Key',
      lanStatus.enabled === true && lanStatus.hasKey === true && !('key' in lanStatus), JSON.stringify(lanStatus).slice(0, 70));
    await llmCtl('fenced');
    const lanMin = await fetch(`http://${ip}:${PORT}/api/ai/minutes`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: mkBody(),
    });
    const lanMinJ = await lanMin.json();
    check('手机可生成纪要（长文本会返回 job，短文本直接出结果）',
      lanMin.status === 200 && (lanMinJ.async === true || (lanMinJ.points || []).length === 3), `${lanMin.status} ${JSON.stringify(lanMinJ).slice(0, 60)}`);
    await llmCtl('qa');
    const lanAsk = await fetch(`http://${ip}:${PORT}/api/ai/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: '交越失真怎么解决', transcript: TR, segments: segs, durationSec: 120 }),
    });
    const lanAskJ = await lanAsk.json();
    check('手机可问答，且引用同样被校正到真实段起点',
      lanAsk.status === 200 && /\[00:20\]/.test(lanAskJ.answer || '') && lanAskJ.cites[0].at === 20,
      `${lanAsk.status} ${JSON.stringify(lanAskJ).slice(0, 70)}`);
    /* Key 同步端点会下发凭据：无令牌的局域网设备必须被挡住，已配对手机才拿得到 */
    const lanKeyNoToken = await fetch(`http://${ip}:${PORT}/api/ai/key`);
    check('局域网无令牌不得取走大模型 Key → 403', lanKeyNoToken.status === 403, String(lanKeyNoToken.status));
    const lanKey = await (await fetch(`http://${ip}:${PORT}/api/ai/key?token=smoke-lan-token`)).json();
    check('已配对手机（带有效令牌）可取回直连所需的地址与 Key（就是本机写入的那一份）',
      lanKey.ok === true && lanKey.key === 'k1' && lanKey.base.includes(String(LLM)),
      `base=${lanKey.base} keyLen=${(lanKey.key || '').length}`);
  }

  console.log('\n[8.9] 下载代理与 yt-dlp 参数（YouTube 支持的地基）');
  const ytdlp = require(path.join(root, 'web', 'ytdlp.js'));
  /* 标题乱码的根因：yt-dlp 往 stdout 写 GBK，Node 按 UTF-8 解出 U+FFFD。
     改成 --print-to-file 落 UTF-8，所以解析函数得扛住 BOM 和标题里的换行 */
  const pf = ytdlp.parseProbeFile("abc123\n【白TV】新手必看·自組電腦教學 2025~2027\n1967\n");
  check('探测文件解析出正确的中文标题', pf.title === '【白TV】新手必看·自組電腦教學 2025~2027'
    && pf.id === 'abc123' && pf.duration === 1967, JSON.stringify(pf));
  const bom = ytdlp.parseProbeFile('x\n"含引号|和竖线的标题"\n42\n');
  check('标题里的竖线不影响解析', bom.title === '"含引号|和竖线的标题"' && bom.duration === 42, JSON.stringify(bom));
  const multi = ytdlp.parseProbeFile('x\n第一行\n第二行\n42\n');
  check('标题含换行时归并回原样', multi.title === '第一行\n第二行' && multi.duration === 42, JSON.stringify(multi));
  check('探测模式可切到写文件（不再走管道）', (() => {
    const a = ytdlp.buildArgs({ mode: 'probe', url: 'u', printFile: '/tmp/p.txt' });
    return a.includes('--print-to-file') && a[a.indexOf('--print-to-file') + 2] === '/tmp/p.txt';
  })());
  check('未给文件路径时仍退回 --print（不破坏既有调用）',
    ytdlp.buildArgs({ mode: 'probe', url: 'u' }).includes('--print'));

  const dl = ytdlp.buildArgs({
    mode: 'download', url: 'https://youtu.be/x', outTpl: '/tmp/%(id)s.%(ext)s',
    ffmpegDir: '/tools', proxy: 'http://127.0.0.1:7890', nodePath: 'C:\\node\\node.exe',
  });
  check('代理与 JS 运行时都进了参数', dl.includes('--proxy') && dl.includes('http://127.0.0.1:7890')
    && dl.includes('--js-runtimes') && dl.some(a => a.startsWith('node:')), JSON.stringify(dl.slice(0, 6)));
  check('URL 永远是最后一个参数且在 -- 之后（防被当成选项注入）',
    dl[dl.length - 1] === 'https://youtu.be/x' && dl[dl.length - 2] === '--', JSON.stringify(dl.slice(-3)));
  check('未配代理时不强加 --proxy', !ytdlp.buildArgs({ mode: 'download', url: 'u', outTpl: 't', ffmpegDir: 'f' }).includes('--proxy'));
  check('探测模式不下载、只出元信息', (() => {
    const a = ytdlp.buildArgs({ mode: 'probe', url: 'u', proxy: 'http://p:1' });
    return a.includes('--simulate') && !a.includes('--merge-output-format');
  })());
  /* 实测踩过：web 客户端能解析元信息，一到下载就 403（缺 PO token）。
     回退链是这条链能跑起来的前提，所以钉住它，别让"优化"顺手删掉 */
  check('YouTube 播放器客户端带回退链（403 的成因）', (() => {
    const a = ytdlp.buildArgs({ mode: 'download', url: 'u', outTpl: 't', ffmpegDir: 'f' });
    const i = a.indexOf('--extractor-args');
    return i >= 0 && /youtube:player_client=default,android/.test(a[i + 1]);
  })());
  check('清晰度上限进选择器（默认 1080p）', (() => {
    const a = ytdlp.buildArgs({ mode: 'download', url: 'u', outTpl: 't', ffmpegDir: 'f' });
    return a[a.indexOf('-f') + 1].includes('height<=1080');
  })());
  /* 实测两条 YouTube 视频原本首推 AV1（399），改成优先 avc1 后选中 299/137。
     老手机没 AV1 硬解就是黑屏，"看视频"的应用里打不开比体积大更糟 */
  check('编码按「清晰且兼容 → 清晰 → 兼容 → 任意」四级排序', (() => {
    const f = ytdlp.buildArgs({ mode: 'download', url: 'u', outTpl: 't', ffmpegDir: 'f' });
    const sel = f[f.indexOf('-f') + 1];
    /* 不能按 '/' 切档：yt-dlp 的 "bv*+ba/b" 本身就含斜杠（合并流 或 单流） */
    const t1 = sel.indexOf('bv*[height<=1080][height>=720][vcodec^=avc1]');
    const t2 = sel.indexOf('bv*[height<=1080][height>=720]+ba');
    const t3 = sel.indexOf('bv*[height<=1080][vcodec^=avc1]+ba');
    return t1 === 0 && t2 > t1 && t3 > t2 && sel.endsWith('bv*[height<=1080]+ba/b');
  })());

  /* 报错归类：用户看得懂的中文，而不是 "timed out" */
  const cls = t => ytdlp.classifyError(t, { hasProxy: false });
  check('连不上 YouTube 时指向"去设置里填代理"',
    /代理/.test(cls('Connection to www.youtube.com timed out.').message),
    cls('Connection to www.youtube.com timed out.').message.slice(0, 40));
  check('风控类单独可辨（换出口或配 Cookie）',
    cls('Sign in to confirm you\'re not a bot').kind === 'bot', cls('Sign in to confirm you\'re not a bot').kind);
  /* 实测原文是 "HTTP Error 403: Forbidden"（带冒号），只写 "403 forbidden" 会漏 */
  check('媒体流 403 归到风控而不是 unknown',
    cls('ERROR: unable to download video data: HTTP Error 403: Forbidden').kind === 'bot',
    cls('ERROR: unable to download video data: HTTP Error 403: Forbidden').kind);
  check('私密/年龄限制归到需要登录', cls('Private video').kind === 'login');
  check('需要 Cookie 的旧文案仍归到 cookies', cls('account: Cookies are required').kind === 'cookies');
  check('格式不可用与不支持的链接分别成类',
    cls('Requested format is not available').kind === 'format' && cls('Unsupported URL').kind === 'unsupported');
  check('认不出的错误保留原文而不是编一个原因',
    cls('某种没见过的失败').kind === 'unknown' && /没见过的失败/.test(cls('某种没见过的失败').message));
  check('已配代理时网络类提示不再教用户去配代理',
    !/设置里配置下载代理/.test(ytdlp.classifyError('unable to connect', { hasProxy: true }).message),
    ytdlp.classifyError('unable to connect', { hasProxy: true }).message.slice(0, 40));

  /* 带凭据的代理地址绝不能被回显出去 */
  check('掩码只留协议与主机端口，凭据被抹掉',
    ytdlp.maskProxy('http://user:secretpw@127.0.0.1:7890') === 'http://127.0.0.1:7890',
    ytdlp.maskProxy('http://user:secretpw@127.0.0.1:7890'));
  check('无凭据地址原样保留主机端口', ytdlp.maskProxy('socks5://10.0.0.1:1080') === 'socks5://10.0.0.1:1080');
  check('裸 host:port 也能补全协议', ytdlp.maskProxy('127.0.0.1:7890') === 'http://127.0.0.1:7890');

  const proxyGet0 = await (await fetch(`${BASE}/api/ytdlp/proxy`)).json();
  check('未配置时读到的 configured=false 且没有原文字段',
    proxyGet0.configured === false && !('proxy' in proxyGet0), JSON.stringify(proxyGet0));
  const pSave = await fetch(`${BASE}/api/ytdlp/proxy`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ proxy: 'http://u:p@127.0.0.1:9' }),
  });
  const pSaveJ = await pSave.json();
  check('本机可写入代理，且回显是掩码后的',
    pSave.status === 200 && pSaveJ.configured === true && pSaveJ.display === 'http://127.0.0.1:9',
    JSON.stringify(pSaveJ));
  const pBad = await (await fetch(`${BASE}/api/ytdlp/proxy`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proxy: 'not a proxy' }),
  }));
  check('格式不对的代理地址被拒（400）', pBad.status === 400, String(pBad.status));
  if (ip) {
    const lanProxy = await fetch(`http://${ip}:${PORT}/api/ytdlp/proxy`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proxy: 'http://evil:1' }),
    });
    check('局域网不得改下载代理 → 403（与 AI 配置同一道闸）', lanProxy.status === 403, String(lanProxy.status));
    const lanGet = await (await fetch(`http://${ip}:${PORT}/api/ytdlp/proxy`)).json();
    check('局域网可读到的也只有掩码', lanGet.configured === true && !JSON.stringify(lanGet).includes('p@'), JSON.stringify(lanGet));
  }
  const cleared = await fetch(`${BASE}/api/ytdlp/proxy`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ proxy: '' }),
  });
  check('传空即清除并回到直连', (await cleared.json()).configured === false);

  console.log('\n[12] 应用根解析（打包后不能去只读的 asar 里找配置）');
  /* exe 版一度显示"未配置"：__dirname 落在 app.asar 内，
     拼出来的 Key 路径永远不存在，用户却看不出任何异常。 */
  const paths = require(path.join(root, 'web', 'paths.js'));
  check('开发态应用根就是项目根', paths.appRoot() === root && !paths.appRoot().includes('app.asar'), paths.appRoot());
  check('可写回退目录真的存在', fs.existsSync(paths.writableFallback()), paths.writableFallback());
  const asarFix = path.join(os.tmpdir(), `aitj-asar-${PORT}`);
  const asarProj = path.join(asarFix, 'proj');
  const asarDir = path.join(asarFix, 'app.asar', 'web');
  const asarRes = path.join(asarProj, 'dist', 'win-unpacked', 'resources');
  fs.mkdirSync(path.join(asarProj, 'tools'), { recursive: true });
  fs.mkdirSync(asarRes, { recursive: true });
  fs.mkdirSync(asarDir, { recursive: true });
  fs.copyFileSync(path.join(root, 'web', 'paths.js'), path.join(asarDir, 'paths.js'));
  const evalRoot = (resourcesPath) => execFileSync(process.execPath, ['-e',
    `process.resourcesPath=${JSON.stringify(resourcesPath)};` +
    `process.stdout.write(require(${JSON.stringify(path.join(asarDir, 'paths.js'))}).appRoot());`,
  ], { encoding: 'utf8' });
  check('打包后从 resources 向上认到项目根', evalRoot(asarRes) === asarProj, evalRoot(asarRes));
  const orphan = execFileSync(process.execPath, ['-e',
    `process.resourcesPath=${JSON.stringify(path.join(asarFix, 'bare', 'resources'))};` +
    `process.stdout.write(require(${JSON.stringify(path.join(asarDir, 'paths.js'))}).appRoot());`,
  ], { encoding: 'utf8' });
  /* 不断言具体落点：没有源码树时按机器情况可能撞上别的根，
     但只要保证绝不返回 asar 内的只读路径、且目录真实可建即可。 */
  check('找不到源码树时也不返回 asar 内的只读路径',
    !/app\.asar/.test(orphan) && fs.existsSync(orphan), orphan);
  fs.rmSync(asarFix, { recursive: true, force: true });

  console.log('\n[13] 仅下载（不转写）：保存位置校验与桌面版目录框');
  const dd = require(path.join(root, 'web', 'download-dir.js'));
  const yt2 = require(path.join(root, 'web', 'ytdlp.js'));
  const vm = require('vm');
  const tmpDir = path.join(os.tmpdir(), `aitj-save-${PORT}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  const customDir = path.join(tmpDir, '视频');

  check('默认保存位置是系统 Downloads', dd.defaultDownloadDir() === path.join(os.homedir(), 'Downloads'));
  const okDir = dd.resolveDir(customDir);
  check('自定义目录自动创建且探针文件已清理',
    okDir.ok && okDir.dir === customDir && fs.readdirSync(customDir).length === 0, JSON.stringify(okDir));
  check('相对路径被拒绝', !dd.resolveDir('Videos').ok);
  check('系统目录被拒绝', !dd.resolveDir(path.join((process.env.SystemDrive || 'C:') + '\\', 'Windows')).ok);
  fs.writeFileSync(path.join(customDir, '旧片.mp4'), 'x');
  const snap2 = dd.snapshot(customDir);
  fs.writeFileSync(path.join(customDir, '新片.mp4'), 'y');
  check('只认本次新增的成品，不误认用户旧文件', path.basename(dd.findSavedFile(customDir, snap2)) === '新片.mp4');
  check('没有新增时返回空（不猜）', dd.findSavedFile(customDir, dd.snapshot(customDir)) === '');
  check('仅下载输出模板带视频标题', dd.outputTemplate(customDir, true).endsWith('%(title)s-%(id)s.%(ext)s'));
  check('原导入链路仍用 id 命名', dd.outputTemplate(customDir, false).endsWith('%(id)s.%(ext)s'));
  check('仅下载去掉 --restrict-filenames（保留中文名）',
    !yt2.buildArgs({ mode: 'download', url: 'u', outTpl: 't', ffmpegDir: 'f', noRestrict: true }).includes('--restrict-filenames'));
  check('原转写流程仍带 --restrict-filenames',
    yt2.buildArgs({ mode: 'download', url: 'u', outTpl: 't', ffmpegDir: 'f' }).includes('--restrict-filenames'));

  /* preload 直接用 vm 加载，注入假的 electron，验证目录框真的能被调用 */
  let api = null;
  vm.runInNewContext(fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8'), {
    check,
    require(n) {
      if (n !== 'electron') throw new Error('unexpected require: ' + n);
      return {
        contextBridge: { exposeInMainWorld: (_k, v) => { api = v; } },
        ipcRenderer: {
          on() {}, send() {},
          invoke: async (ch, arg) => {
            check('目录框 IPC 通道名与当前路径', ch === 'choose-download-dir' && arg === customDir);
            return 'D:\\视频';
          },
        },
      };
    },
  });
  check('桌面版暴露 chooseDownloadDir', typeof api.chooseDownloadDir === 'function');
  check('原生目录框返回绝对路径', (await api.chooseDownloadDir(customDir)) === 'D:\\视频');
  const mainSrc = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  check('主进程注册了同名 handle', /ipcMain\.handle\(\s*['"]choose-download-dir['"]/.test(mainSrc));

  srv.kill(); await sleep(400);
  srv = startServer({});
  check('重启干净服务用于目录接口验证', await waitUp());
  const gd = await (await fetch(`${BASE}/api/download/dir`)).json();
  check('GET /api/download/dir 返回系统下载目录',
    gd.defaultDir === path.join(os.homedir(), 'Downloads'), JSON.stringify(gd));
  const pd = await fetch(`${BASE}/api/download/dir`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: customDir }),
  });
  const pdj = await pd.json();
  check('POST 合法目录返回 ok + 绝对路径', pd.status === 200 && pdj.ok === true && pdj.dir === customDir, JSON.stringify(pdj));
  const pr = await fetch(`${BASE}/api/download/dir`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: '相对路径' }),
  });
  check('POST 相对路径返回 400', pr.status === 400);
  const bs = await fetch(`${BASE}/api/download`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: 'https://example.com/v', mode: 'save', dir: '相对路径' }),
  });
  const bsj = await bs.json();
  check('仅下载 + 非法目录在启动 yt-dlp 之前就拒绝',
    bs.status === 400 && /保存位置不可用/.test(bsj.error), JSON.stringify(bsj));
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log('\n[14] 三类站点：识别 / 代理策略 / 报错归类');
  const siteMod = require(path.join(root, 'web', 'sites'));
  const ytdlpMod = require(path.join(root, 'web', 'ytdlp'));
  check('B站 + b23.tv 短链归为境内',
    siteMod.detectSite('https://www.bilibili.com/video/BV1').key === 'bilibili' &&
    siteMod.detectSite('https://b23.tv/abc').domestic === true);
  check('YouTube + youtu.be 短链归为境外',
    siteMod.detectSite('https://www.youtube.com/watch?v=x').key === 'youtube' &&
    siteMod.detectSite('https://youtu.be/x').domestic === false);
  check('抖音 + v.douyin.com / iesdouyin.com 短链归为境内',
    ['https://www.douyin.com/video/1', 'https://v.douyin.com/a/', 'https://www.iesdouyin.com/share/video/1/']
      .every(u => siteMod.detectSite(u).key === 'douyin' && siteMod.detectSite(u).domestic === true));
  check('形似域名不误判', siteMod.detectSite('https://evil-bilibili.com/v').key === 'other');
  check('境内 → direct / 境外 → auto',
    siteMod.proxyPolicy(siteMod.detectSite('https://b23.tv/x')) === 'direct' &&
    siteMod.proxyPolicy(siteMod.detectSite('https://youtu.be/x')) === 'auto');
  const pArgs = ytdlpMod.buildArgs({ mode: 'probe', url: 'https://b23.tv/x', nodePath: process.execPath,
    proxyPolicy: 'direct', proxy: 'http://127.0.0.1:9' });
  check('direct 显式传 --proxy ""（不被系统代理变量带偏）',
    pArgs[pArgs.indexOf('--proxy') + 1] === '');
  check('auto 使用配置好的代理',
    ytdlpMod.buildArgs({ mode: 'probe', url: 'https://youtu.be/x', nodePath: process.execPath,
      proxyPolicy: 'auto', proxy: 'http://127.0.0.1:9' }).includes('http://127.0.0.1:9'));
  check('抖音 cookie 错误给专属提示',
    /内置浏览器/.test(ytdlpMod.classifyError('Fresh cookies are needed', { site: 'douyin' }).message));
  check('YouTube 网络错误提示配代理',
    /YouTube/.test(ytdlpMod.classifyError('Unable to connect to proxy', { site: 'youtube' }).message));
  const htmlSrc = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
  const srvSrc = fs.readFileSync(path.join(root, 'web', 'server.js'), 'utf8');
  check('首页引入 /sites.js，两弹窗都有站点提示容器',
    /<script src="\/sites\.js">/.test(htmlSrc) && htmlSrc.includes('id="urlSiteHint"') && htmlSrc.includes('id="saveSiteHint"'));
  check('服务端改用统一站点识别，不再硬编码抖音正则',
    /sites\.detectSite\(cleanUrl\)/.test(srvSrc) && !/douyin\\\.com\|iesdouyin/.test(srvSrc));

  srv.kill(); llmSrv.close();
  console.log(`\n结果：${pass} 通过，${fail} 失败\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
