#!/usr/bin/env node
/**
 * 三类站点 × 两条链路验证：npm run test:sites
 *
 * 零外网依赖：本地 ffmpeg 造 1 秒 mp4 + 回环 HTTP 当"视频站点" +
 * 注入假的 Electron 内置浏览器截流器，真实起两个服务跑通所有分支。
 *   - 主服务：真实 yt-dlp 跑「下载并转写 / 仅下载」，抖音截流两条链路
 *   - 回退服务：工具目录置空，验证截流失败自动回退与三类站点分支（不会打外网）
 *
 * 加 --live 才额外做真实站点元信息探测（--simulate，不下载视频），
 * 需要本机代理可用；默认关闭，保证测试可重复。
 *
 * 需要 tools/ffmpeg.exe 与 tools/yt-dlp.exe（项目自带）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const http = require('http');
const { spawn, execFileSync, spawnSync } = require('child_process');

const root = path.join(__dirname, '..');
const tools = path.join(root, 'tools');
const sites = require(path.join(root, 'web', 'sites'));
const ytdlp = require(path.join(root, 'web', 'ytdlp'));
const dlDir = require(path.join(root, 'web', 'download-dir'));
const LIVE = process.argv.includes('--live');
let pass = 0, fail = 0;
function ck(name, cond, extra) {
  if (cond) { pass++; console.log('  [OK] ' + name); }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? '  → ' + extra : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* 引导脚本：先注入假截流器，再 require 真正的 server.js。
   与 electron/main.js 里 serverRef 的用法一致，不改任何生产代码。 */
const BOOT = `
const fs = require('fs'), path = require('path');
const root = process.env.AITJ_ROOT, clip = process.env.AITJ_CLIP;
let srv;
global.__douyinFetcher = async (url, onProg, destDir) => {
  let bad = false;
  try { bad = new URL(url).searchParams.get('fail') === '1'; } catch (e) {}
  if (bad) throw new Error('模拟截流失败：页面弹了登录墙');
  const name = 'dy_fake_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '.mp4';
  const dest = path.join(destDir, name);
  fs.copyFileSync(clip, dest);
  if (onProg) onProg(50, '模拟截流中…');
  return { file: '/media/' + srv.registerMedia(dest), title: '抖音测试 · 中文标题/带斜杠', duration: 1 };
};
srv = require(path.join(root, 'web', 'server.js'));
`;

async function startServer(port, tmp, extra) {
  const env = Object.assign({}, process.env, {
    PORT: String(port), HOST: '127.0.0.1',
    AITJ_ROOT: root, AITJ_CLIP: path.join(tmp, 'clip.mp4'),
    AI_TINGJI_SERVER_STATE: path.join(tmp, 'state-' + port + '.json'),
    AI_TINGJI_LLM_CONFIG: path.join(tmp, 'no-llm.json'),
    AI_TINGJI_AI_STATE: path.join(tmp, 'ai-state-' + port + '.json'),
    AI_TINGJI_WATCH_FILE: path.join(tmp, 'watch-' + port + '.json'),
    AI_TINGJI_YTDLP_PROXY: '',
    AI_TINGJI_YTDLP_PROXY_FILE: path.join(tmp, 'empty-proxy.txt'),
  }, extra || {});
  const srv = spawn(process.execPath, ['-e', BOOT], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  srv.stdout.on('data', d => { log += d.toString('utf8'); });
  srv.stderr.on('data', d => { log += d.toString('utf8'); });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(base + '/api/version')).ok) return { srv, base }; } catch (e) { /* 未起 */ }
    await sleep(200);
  }
  srv.kill();
  throw new Error('服务未启动：' + log.slice(0, 300));
}

async function runDownload(base, body, timeoutMs) {
  const r = await fetch(base + '/api/download', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const start = await r.json();
  if (!r.ok) return { start, status: r.status, last: null };
  let last = null;
  const end = Date.now() + (timeoutMs || 60000);
  while (Date.now() < end) {
    await sleep(300);
    last = await (await fetch(base + '/api/download/status?job=' + encodeURIComponent(start.job))).json();
    if (last.status === 'done' || last.status === 'error') break;
    if (timeoutMs === 0) break;
  }
  return { start, last };
}

(async () => {
  for (const f of ['ffmpeg.exe', 'yt-dlp.exe']) {
    if (!fs.existsSync(path.join(tools, f))) {
      console.error('缺少 tools/' + f + '，请先确认 tools 目录完整。');
      process.exit(1);
    }
  }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitj-sites-verify-'));
  const clip = path.join(tmp, 'clip.mp4');
  const saveDir = path.join(tmp, '我的保存位置');
  const emptyTools = path.join(tmp, 'empty-tools');
  const unitDir = path.join(tmp, 'unit');
  fs.mkdirSync(saveDir, { recursive: true });
  fs.mkdirSync(emptyTools, { recursive: true });
  fs.mkdirSync(unitDir, { recursive: true });
  /* 占位 exe：让「工具存在」检查通过，但 spawn 一定失败，
     从而验证回退分支却不发起任何外网请求。 */
  fs.writeFileSync(path.join(emptyTools, 'yt-dlp.exe'), '');
  execFileSync(path.join(tools, 'ffmpeg.exe'), [
    '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=15',
    '-pix_fmt', 'yuv420p', '-c:v', 'mpeg4', '-t', '1', clip,
  ], { stdio: 'ignore', timeout: 60000 });
  const buf = fs.readFileSync(clip);
  ck('本地测试视频已生成', buf.length > 1000);

  const mediaSrv = http.createServer((req, res) => {
    const h = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' };
    if (req.method === 'HEAD') { res.writeHead(200, Object.assign({ 'Content-Length': buf.length }, h)); return res.end(); }
    const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (m) {
      const s = m[1] ? parseInt(m[1], 10) : 0;
      const e = m[2] ? Math.min(parseInt(m[2], 10), buf.length - 1) : buf.length - 1;
      res.writeHead(206, Object.assign({ 'Content-Range': `bytes ${s}-${e}/${buf.length}`, 'Content-Length': e - s + 1 }, h));
      return res.end(buf.slice(s, e + 1));
    }
    res.writeHead(200, Object.assign({ 'Content-Length': buf.length }, h));
    res.end(buf);
  });
  await new Promise(r => mediaSrv.listen(0, '127.0.0.1', r));
  const mediaPort = mediaSrv.address().port;
  const clipUrl = `http://127.0.0.1:${mediaPort}/aitj-sites-${process.pid}.mp4`;

  let main = null, fallback = null;
  try {
    console.log('\n[1] 站点识别 / 代理策略 / 参数拼装（纯逻辑）');
    const cases = [
      ['https://www.bilibili.com/video/BV1kZWX62ENY', 'bilibili', true],
      ['https://b23.tv/abc123', 'bilibili', true],
      ['https://www.youtube.com/watch?v=jNQXAC9IVRw', 'youtube', false],
      ['https://youtu.be/jNQXAC9IVRw?si=x', 'youtube', false],
      ['https://www.douyin.com/video/7604129988555574538', 'douyin', true],
      ['https://v.douyin.com/iP6Uu1Kh/', 'douyin', true],
      ['https://www.iesdouyin.com/share/video/123/', 'douyin', true],
      ['https://evil-bilibili.com/video/1', 'other', false],
      ['not a url', 'other', false],
    ];
    for (const [u, key, domestic] of cases) {
      const s = sites.detectSite(u);
      ck(`${key} ← ${u.slice(0, 50)}`, s.key === key && s.domestic === domestic, JSON.stringify(s));
    }
    ck('B站/抖音 → direct（强制直连）',
      sites.proxyPolicy(sites.detectSite('https://b23.tv/x')) === 'direct' &&
      sites.proxyPolicy(sites.detectSite('https://v.douyin.com/x/')) === 'direct');
    ck('YouTube/其他 → auto（用代理）',
      sites.proxyPolicy(sites.detectSite('https://youtu.be/x')) === 'auto' &&
      sites.proxyPolicy(sites.detectSite('https://example.com')) === 'auto');
    const baseArgs = { mode: 'probe', url: 'https://example.com/v', nodePath: process.execPath, printFile: 'x' };
    const pv = a => { const i = a.indexOf('--proxy'); return i < 0 ? undefined : a[i + 1]; };
    ck('direct 显式传 --proxy ""（盖掉系统代理变量）',
      pv(ytdlp.buildArgs(Object.assign({}, baseArgs, { proxyPolicy: 'direct', proxy: 'http://1.2.3.4:9' }))) === '');
    ck('auto 使用已配置代理',
      pv(ytdlp.buildArgs(Object.assign({}, baseArgs, { proxyPolicy: 'auto', proxy: 'http://1.2.3.4:9' }))) === 'http://1.2.3.4:9');
    ck('auto 未配代理也显式直连',
      pv(ytdlp.buildArgs(Object.assign({}, baseArgs, { proxyPolicy: 'auto', proxy: '' }))) === '');
    ck('不传 policy 保持旧行为',
      pv(ytdlp.buildArgs(Object.assign({}, baseArgs, { proxy: 'http://1.2.3.4:9' }))) === 'http://1.2.3.4:9');
    ck('仍带 YouTube player_client 与 node 运行时',
      ytdlp.buildArgs(baseArgs).includes('youtube:player_client=default,android') &&
      ytdlp.buildArgs(baseArgs).some(x => x.startsWith('node:')));
    ck('仅下载关掉 --restrict-filenames，转写导入保留',
      !ytdlp.buildArgs({ mode: 'download', url: 'x', outTpl: 'o', ffmpegDir: 't', noRestrict: true, nodePath: process.execPath }).includes('--restrict-filenames') &&
      ytdlp.buildArgs({ mode: 'download', url: 'x', outTpl: 'o', ffmpegDir: 't', nodePath: process.execPath }).includes('--restrict-filenames'));
    const c1 = ytdlp.classifyError('Fresh cookies (not necessarily logged in) are needed', { site: 'douyin', hasProxy: false });
    ck('抖音 cookie 错误给专属提示', c1.kind === 'cookies' && /内置浏览器/.test(c1.message));
    const c2 = ytdlp.classifyError('Unable to connect to proxy', { site: 'youtube', hasProxy: false });
    ck('YouTube 网络错误提示配代理', c2.kind === 'network' && /YouTube/.test(c2.message));
    const c3 = ytdlp.classifyError('Unable to connect to proxy', { site: 'bilibili', hasProxy: false });
    ck('B站网络错误不误导向代理', c3.kind === 'network' && !/YouTube/.test(c3.message));
    ck('ixigua 镜像落地页归一到 /video/<id>',
      sites.normalizeUrl('https://m.ixigua.com/douyin/share/video/6460640827424113166?aweme_type=107') === 'https://www.douyin.com/video/6460640827424113166');
    ck('douyin share/video 归一到 /video/<id>',
      sites.normalizeUrl('https://www.douyin.com/share/video/7604129988555574538') === 'https://www.douyin.com/video/7604129988555574538');
    ck('iesdouyin 落地页归一到 /video/<id>',
      sites.normalizeUrl('https://www.iesdouyin.com/share/video/123/?u_code=abc') === 'https://www.douyin.com/video/123');
    ck('图文 note 链接保持原样（交给专属提示）',
      sites.normalizeUrl('https://www.douyin.com/note/7469411074119322899') === 'https://www.douyin.com/note/7469411074119322899');
    ck('正常 video 链接与外站原样返回',
      sites.normalizeUrl('https://www.douyin.com/video/6460640827424113166') === 'https://www.douyin.com/video/6460640827424113166' &&
      sites.normalizeUrl('https://www.bilibili.com/video/BV1kZWX62ENY') === 'https://www.bilibili.com/video/BV1kZWX62ENY');
    const c4 = ytdlp.classifyError('ERROR: Unsupported URL: https://www.douyin.com/note/7469411074119322899', { site: 'douyin', hasProxy: false });
    ck('抖音图文链接给专属提示', c4.kind === 'unsupported' && /图文/.test(c4.message));
    const c5 = ytdlp.classifyError('ERROR: Unsupported URL: https://example.com/x', { site: 'other', hasProxy: false });
    ck('通用认不出提示不再否认短链', c5.kind === 'unsupported' && /短链/.test(c5.message));
    const serverSrc = fs.readFileSync(path.join(root, 'web', 'server.js'), 'utf8');
    ck('下载链路接了短链解析 + 归一化',
      /sites\.normalizeUrl\(await resolveFinalUrl\(cleanUrl\)\)/.test(serverSrc) &&
      /sites\.normalizeUrl\(cleanUrl\)/.test(serverSrc));

    console.log('\n[2] 浏览器端共用模块与提示 UI');
    const html = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
    const app = fs.readFileSync(path.join(root, 'web', 'app.js'), 'utf8');
    const win = {};
    vm.runInNewContext(fs.readFileSync(path.join(root, 'web', 'sites.js'), 'utf8'), { window: win, URL });
    ck('sites.js 浏览器分支挂 window.AITJ_SITES', !!win.AITJ_SITES && !win.SITES);
    ck('首页引入 /sites.js 且有两个提示容器',
      /<script src="\/sites\.js">/.test(html) && html.includes('id="urlSiteHint"') && html.includes('id="saveSiteHint"'));
    const fm = app.match(/function updateSiteHint\(id\)\{[\s\S]*?\n\}/);
    ck('能抽出 updateSiteHint 真实执行', !!fm);
    if (fm) {
      const extractUrl = t => { const x = (t || '').match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/); return x ? x[0] : ''; };
      const hint = (url, isElectron, proxy) => {
        const els = {
          urlInput: { value: url }, saveUrlInput: { value: url },
          urlSiteHint: { style: {}, textContent: '', className: '' },
          saveSiteHint: { style: {}, textContent: '', className: '' },
        };
        const fn = new Function('window', '$', 'extractUrl', 'IS_ELECTRON', '_proxyConfigured',
          fm[0] + '\nreturn updateSiteHint;')({ AITJ_SITES: win.AITJ_SITES }, id => els[id], extractUrl, isElectron, proxy);
        fn('urlInput');
        return els.urlSiteHint;
      };
      ck('B站提示含多 P', /【B站】/.test(hint('https://b23.tv/x', true, true).textContent));
      ck('YouTube 未配代理是警告态', /warn/.test(hint('https://youtu.be/x', true, false).className));
      ck('YouTube 已配代理不是警告态', !/warn/.test(hint('https://youtu.be/x', true, true).className));
      ck('桌面版抖音提示内置浏览器截流', /内置浏览器截流/.test(hint('https://v.douyin.com/x/', true, true).textContent));
      ck('网页版抖音提示配 Cookie', /没有内置浏览器/.test(hint('https://v.douyin.com/x/', false, true).textContent));
      ck('整段分享文案自动抠链接', /【抖音】/.test(hint('复制打开抖音 https://v.douyin.com/x/ 看看', true, true).textContent));
      ck('其他站点诚实不显示', hint('https://example.com/x', true, true).style.display === 'none');
    }

    console.log('\n[3] 真实起服务：两条链路（本地 yt-dlp 端到端）');
    const P1 = 39100 + Math.floor(Math.random() * 100);
    const P2 = 39200 + Math.floor(Math.random() * 100);
    main = await startServer(P1, tmp, {});
    fallback = await startServer(P2, tmp, { AI_TINGJI_TOOLS_DIR: emptyTools });
    ck('主服务与回退服务都启动成功', !!main && !!fallback);

    const g1 = await runDownload(main.base, { url: clipUrl });
    ck('通用链接 · 下载并转写 → 成功', g1.last && g1.last.status === 'done', JSON.stringify(g1.last));
    ck('通用链接 · 登记 /media/<key>', !!(g1.last && /^\/media\/m\d+/.test(g1.last.file || '')), String(g1.last && g1.last.file));
    ck('通用链接 · engine=ytdlp', g1.last && g1.last.engine === 'ytdlp');
    const g2 = await runDownload(main.base, { url: clipUrl, mode: 'save', dir: saveDir });
    ck('通用链接 · 仅下载 → 成功', g2.last && g2.last.status === 'done', JSON.stringify(g2.last));
    ck('通用链接 · 文件落在用户目录', !!(g2.last && g2.last.savedPath && path.dirname(g2.last.savedPath) === saveDir));
    ck('通用链接 · 不登记 /media', !(g2.last && g2.last.file));
    ck('通用链接 · 没有创建转写任务',
      !(await (await fetch(main.base + '/api/jobs/list')).json()).jobs.some(j => j.kind === '转写'));

    console.log('\n[4] B站 / YouTube × 两条链路（分支与策略，工具目录置空故不打外网）');
    const DY = 'https://www.douyin.com/video/7604129988555574538';
    for (const [label, url, key] of [
      ['B站', 'https://www.bilibili.com/video/BV0000000000', 'bilibili'],
      ['B站短链', 'https://b23.tv/abc123', 'bilibili'],
      ['YouTube', 'https://www.youtube.com/watch?v=00000000000', 'youtube'],
      ['YouTube短链', 'https://youtu.be/00000000000', 'youtube'],
      ['抖音', DY, 'douyin'],
      ['抖音短链', 'https://v.douyin.com/abc123/', 'douyin'],
    ]) {
      for (const mode of ['import', 'save']) {
        const r = await runDownload(fallback.base, Object.assign({ url, mode }, mode === 'save' ? { dir: saveDir } : {}), 0);
        ck(`${label} · ${mode === 'save' ? '仅下载' : '下载并转写'} → site/engine/mode 正确`,
          r.start.site === key && r.start.engine === (key === 'douyin' ? 'capture' : 'ytdlp') && r.start.mode === mode,
          JSON.stringify(r.start));
      }
    }

    console.log('\n[5] 抖音 × 两条链路（内置浏览器截流，端到端）');
    const d1 = await runDownload(main.base, { url: DY });
    ck('抖音 · 下载并转写 + 截流成功 → done', d1.last && d1.last.status === 'done', JSON.stringify(d1.last));
    ck('抖音 · 登记 /media 且可流式取到成品', !!(d1.last && d1.last.file) &&
      (await fetch(main.base + d1.last.file)).status === 200);
    ck('抖音 · engine=capture', d1.last && d1.last.engine === 'capture');
    const d2 = await runDownload(main.base, { url: DY, mode: 'save', dir: saveDir });
    ck('抖音 · 仅下载 + 截流成功 → done', d2.last && d2.last.status === 'done', JSON.stringify(d2.last));
    ck('抖音 · 成品落在用户目录且非空', !!(d2.last && d2.last.savedPath &&
      path.dirname(d2.last.savedPath) === saveDir && fs.existsSync(d2.last.savedPath) && fs.statSync(d2.last.savedPath).size > 1000));
    ck('抖音 · 文件名是可读中文标题', !!(d2.last && /抖音测试/.test(d2.last.savedName)), String(d2.last && d2.last.savedName));
    ck('抖音 · 没有登记 /media', !(d2.last && d2.last.file));
    ck('抖音 · 截流登记已注销', !!(d2.last && d2.last.capturedMedia) &&
      (await fetch(main.base + d2.last.capturedMedia)).status === 404);
    ck('抖音 · 没有创建转写任务',
      !(await (await fetch(main.base + '/api/jobs/list')).json()).jobs.some(j => j.kind === '转写'));

    console.log('\n[6] 抖音截流失败 → 自动回退 yt-dlp（两条链路）');
    for (const mode of ['import', 'save']) {
      const r = await runDownload(fallback.base,
        Object.assign({ url: DY + '?fail=1', mode }, mode === 'save' ? { dir: saveDir } : {}), 15000);
      ck(`抖音 · ${mode === 'save' ? '仅下载' : '下载并转写'} 回退后 engine=ytdlp`,
        r.last && r.last.engine === 'ytdlp', JSON.stringify(r.last));
      ck(`抖音 · ${mode === 'save' ? '仅下载' : '下载并转写'} 记录截流失败原因`,
        !!(r.last && /模拟截流失败/.test(r.last.captureError || '')), String(r.last && r.last.captureError));
      ck(`抖音 · ${mode === 'save' ? '仅下载' : '下载并转写'} 有明确终态（不卡死）`,
        !!(r.last && r.last.status === 'error' && r.last.error), JSON.stringify(r.last));
    }

    console.log('\n[7] placeCapturedFile 单元断言');
    const src = path.join(tmp, 'dy_src.mp4');
    fs.copyFileSync(clip, src);
    const p1 = dlDir.placeCapturedFile(src, unitDir, '抖音测试 · 中文标题/带斜杠');
    ck('搬运到用户目录且中文命名', path.dirname(p1) === unitDir && /抖音测试/.test(path.basename(p1)) && fs.existsSync(p1));
    ck('临时源文件已删除', !fs.existsSync(src));
    const src2 = path.join(tmp, 'dy_src2.mp4');
    fs.copyFileSync(clip, src2);
    const p2 = dlDir.placeCapturedFile(src2, unitDir, '抖音测试 · 中文标题 带斜杠');
    ck('同名不覆盖，自动加序号', p2 !== p1 && /\(2\)/.test(path.basename(p2)), path.basename(p2));

    if (LIVE) {
      console.log('\n[8] --live 真实站点元信息探测（--simulate，不下载）');
      let proxy = '';
      try { proxy = fs.readFileSync(path.join(root, '.ytdlp-proxy.txt'), 'utf8').trim(); } catch (e) { /* 没配就直连 */ }
      const live = [
        ['B站（直连）', 'https://www.bilibili.com/video/BV1kZWX62ENY', true],
        ['YouTube（代理）', 'https://www.youtube.com/watch?v=jNQXAC9IVRw', true],
        ['抖音（预期 fresh cookies 报错）', DY, false],
      ];
      for (const [label, url, expectOk] of live) {
        const s = sites.detectSite(url);
        const args = ['--simulate', '--no-warnings', '--no-playlist', '--print', '%(extractor_key)s|%(id)s',
          ...ytdlp.buildArgs({ mode: 'probe', url, nodePath: process.execPath, proxy, proxyPolicy: sites.proxyPolicy(s) })
            .filter(x => x !== '--simulate' && x !== '--print-to-file' && !x.endsWith('.txt') && x !== '--'),
          '--', url];
        const r = spawnSync(path.join(tools, 'yt-dlp.exe'), args, { encoding: 'utf8', timeout: 90000, windowsHide: true });
        const out = (r.stdout || '').trim().split('\n').filter(Boolean).pop() || '';
        ck(label, expectOk ? (r.status === 0 && !!out) : r.status !== 0,
          'exit=' + r.status + ' out=' + out.slice(0, 80) + ' err=' + (r.stderr || '').trim().slice(-120));
      }
    }
  } catch (e) {
    fail++;
    console.error('  [FAIL] 验证异常：' + (e && e.message));
  } finally {
    if (main) main.srv.kill();
    if (fallback) fallback.srv.kill();
    mediaSrv.close();
    await sleep(300);
    try { fs.unlinkSync(path.join(os.tmpdir(), 'ai-translation-downloads', `aitj-sites-${process.pid}.mp4`)); } catch (e) { /* 可能没生成 */ }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略 */ }
  }
  console.log(`\n结果：${pass} 通过，${fail} 失败${LIVE ? '（含 --live 真实探测）' : '（零外网依赖）'}\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验证异常：', e); process.exit(1); });
