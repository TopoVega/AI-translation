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
 *   5. /api/transcribe 的 baseURL 协议校验
 *   6. 上传 + 转写任务全链路（含串行排队）
 */
const { spawn } = require('child_process');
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
  const p = spawn(process.execPath, [path.join(root, 'web', 'server.js')], {
    cwd: root, env: Object.assign({}, process.env, { PORT: String(PORT) }, env), stdio: 'ignore',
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
  const cfg = { baseURL: `http://127.0.0.1:${UPSTREAM}/v1`, model: 'fake' };
  const mk = () => fetch(`${BASE}/api/jobs/transcribe`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ media: up.key, config: cfg }),
  }).then(x => x.json());
  const j1 = await mk(), j2 = await mk();
  check('两个任务均已创建', !!j1.job && !!j2.job, JSON.stringify([j1, j2]));
  await sleep(300);
  const s2 = await (await fetch(`${BASE}/api/jobs/status?job=${j2.job}`)).json();
  check('第二个任务进入排队', s2.queued === true || s2.status === 'queued', JSON.stringify(s2));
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

  /* 6. 令牌模式 */
  console.log('[6] 令牌鉴权');
  srv.kill(); await sleep(600);
  srv = startServer({ AI_TINGJI_TOKEN: 'tok-123' });
  if (!(await waitUp(8000, { 'x-ai-tingji-token': 'tok-123' }))) { console.error('令牌模式代理未能启动'); upstream.close(); srv.kill(); process.exit(1); }
  r = await fetch(`${BASE}/api/watch/config`);
  check('无令牌 → 401', r.status === 401, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/watch/config`, { headers: { 'x-ai-tingji-token': 'tok-123' } });
  check('带令牌头 → 200', r.status === 200, `实际 ${r.status}`);
  r = await fetch(`${BASE}/api/watch/config?token=tok-123`);
  check('查询串令牌 → 200', r.status === 200, `实际 ${r.status}`);

  upstream.close(); srv.kill();
  console.log(`\n结果：${pass} 通过，${fail} 失败\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常：', e); process.exit(1); });
