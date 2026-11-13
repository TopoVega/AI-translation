#!/usr/bin/env node
/**
 * 打包产物验收（npm run test:package）
 *   A. 静态验收：app.asar 内容 / 是否为最新代码 / 资源完整性 / 包内工具可执行
 *   B. 运行时验收：从 app.asar 提取代码，真实起一个 Node 服务，打 HTTP 接口
 *
 * 不启动 GUI、不加载 GPU 模型；临时提取目录跑完即删。
 * 需要先执行 npm run dist（或 dist:slim / dist:full）生成 dist/win-unpacked。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { spawn, spawnSync } = require('child_process');
const asar = require('@electron/asar');

const root = path.join(__dirname, '..');
const out = path.join(root, 'dist', 'win-unpacked');
const asarPath = path.join(out, 'resources', 'app.asar');
const res = path.join(out, 'resources');
const PORT = 39210;
const BASE = 'http://127.0.0.1:' + PORT;
let pass = 0, fail = 0;

function ck(name, cond, extra) {
  if (cond) { pass++; console.log('  [OK] ' + name); }
  else { fail++; console.log('  [FAIL] ' + name + (extra ? ' :: ' + extra : '')); }
}
function read(file) { return asar.extractFile(asarPath, file).toString('utf8'); }
function sha(b) { return crypto.createHash('sha256').update(b).digest('hex'); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  console.log('=== A. 静态验收 ===');
  ck('主程序 exe 存在', fs.existsSync(path.join(out, 'AI带你看视频.exe')));
  ck('app.asar 存在', fs.existsSync(asarPath));
  ck('resources/tools 存在', fs.existsSync(path.join(res, 'tools')));
  ck('resources/model 存在', fs.existsSync(path.join(res, 'model')));

  const list = asar.listPackage(asarPath).map(p => p.replace(/\\/g, '/'));
  const has = f => list.includes('/' + f) || list.includes(f);
  ['web/download-dir.js', 'web/server.js', 'web/app.js', 'web/index.html',
    'electron/main.js', 'electron/preload.js', 'web/ytdlp.js', 'web/mobile-app.js',
    'package.json'].forEach(f => ck('asar 含 ' + f, has(f)));

  const pkgSrc = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const pkgOut = JSON.parse(read('package.json'));
  ck('版本号取自 package.json（' + pkgSrc.version + '）', pkgOut.version === pkgSrc.version);
  /* electron-builder 会裁掉 scripts / devDependencies / build，只比较运行时字段 */
  ck('package.json 运行时字段一致',
    ['name', 'version', 'description', 'main', 'author', 'license'].every(k => pkgSrc[k] === pkgOut[k]) &&
    !pkgOut.devDependencies && !pkgOut.scripts && !pkgOut.build);

  const idx = read('web/index.html');
  ck('含「仅下载」入口与保存位置', /仅下载/.test(idx) && /saveDirInput|dlSaveDir/i.test(idx));
  ck('不含旧假标签 / 硬编码 v2.0', !/通义大模型/.test(idx) && !/App 版本 v2\.0/.test(idx));
  const srvSrc = read('web/server.js');
  ck('服务端含纯下载 / 版本号 / degraded / 状态落盘',
    /saveOnly/.test(srvSrc) && /\/api\/version/.test(srvSrc) &&
    /degraded/.test(srvSrc) && /STATE_FILE/.test(srvSrc) && /\/api\/download\/dir/.test(srvSrc));
  const appSrc = read('web/app.js');
  ck('前端含仅下载流程 / jobId 恢复，无死代码',
    /openSaveOnly|startSaveOnly/.test(appSrc) && /showJobLost|resumeJob/.test(appSrc) &&
    !/function showNotConfigured/.test(appSrc));
  ck('Electron 目录选择框已接入',
    /chooseDownloadDir/.test(read('electron/preload.js')) &&
    /choose-download-dir/.test(read('electron/main.js')));
  const py = fs.readFileSync(path.join(res, 'model', 'moss_api_server.py'), 'utf8');
  ck('包内模型服务含 degraded 修复', /_mark_degraded/.test(py) && /degraded/.test(py));

  const jsFiles = list.filter(p => p.endsWith('.js') && !/jsQR|qrcode-generator/.test(p));
  const badJs = [];
  for (const f of jsFiles) {
    try { new vm.Script(asar.extractFile(asarPath, f.replace(/^\//, '')).toString('utf8'), { filename: f }); }
    catch (e) { badJs.push(f + ': ' + e.message); }
  }
  ck('asar 内 ' + jsFiles.length + ' 个 JS 语法通过', badJs.length === 0, badJs.slice(0, 3).join(' | '));

  const srcTools = path.join(root, 'tools');
  for (const e of ['ffmpeg.exe', 'ffprobe.exe', 'yt-dlp.exe']) {
    const a = fs.statSync(path.join(srcTools, e)).size;
    const b = fs.statSync(path.join(res, 'tools', e)).size;
    ck('tools/' + e + ' 大小一致', a === b, a + ' vs ' + b);
  }
  const srcModelDir = path.join(root, 'model', 'moss-model');
  const dstModelDir = path.join(res, 'model', 'moss-model');
  if (fs.existsSync(dstModelDir)) {
    const srcFiles = fs.readdirSync(srcModelDir);
    const dstFiles = fs.readdirSync(dstModelDir);
    ck('moss-model 文件清单一致（' + srcFiles.length + ' 项）',
      srcFiles.length === dstFiles.length && srcFiles.every(f => dstFiles.includes(f)));
    const sizeBad = srcFiles.filter(f =>
      fs.statSync(path.join(srcModelDir, f)).size !== fs.statSync(path.join(dstModelDir, f)).size);
    ck('moss-model 每个文件大小一致', sizeBad.length === 0, sizeBad.join(','));
  }
  ck('便携版未误带 .venv', !fs.existsSync(path.join(res, '.venv')));

  const exes = [
    ['ffmpeg.exe', ['-version'], /ffmpeg version/],
    ['ffprobe.exe', ['-version'], /ffprobe version/],
    ['yt-dlp.exe', ['--version'], /\d{4}\.\d{2}\.\d{2}|\d+\.\d+/],
  ];
  for (const [exe, args, re] of exes) {
    const r = spawnSync(path.join(res, 'tools', exe), args, { encoding: 'utf8', timeout: 30000 });
    ck('包内 ' + exe + ' 可运行', r.status === 0 && re.test(r.stdout || ''), 'exit=' + r.status);
  }

  console.log('=== B. 运行时验收（从 app.asar 提取代码起服务）===');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aitj-pkg-verify-'));
  const extract = path.join(tmp, 'app');
  asar.extractAll(asarPath, extract);
  const webFiles = fs.readdirSync(path.join(root, 'web')).filter(f => /\.(js|html|json)$/.test(f));
  const diff = webFiles.filter(f =>
    sha(fs.readFileSync(path.join(root, 'web', f))) !== sha(fs.readFileSync(path.join(extract, 'web', f))));
  ck('web/ 下 ' + webFiles.length + ' 个文件与源码 hash 一致', diff.length === 0, diff.join(','));

  const env = Object.assign({}, process.env, {
    PORT: String(PORT),
    HOST: '127.0.0.1',
    AI_TINGJI_SERVER_STATE: path.join(tmp, 'state.json'),
    AI_TINGJI_WATCH_FILE: path.join(tmp, 'watch.json'),
    AI_TINGJI_TOOLS_DIR: path.join(res, 'tools'),
    AI_TINGJI_MOSS_URL: 'http://127.0.0.1:1',
    AI_TINGJI_YTDLP_PROXY: '',
    AI_TINGJI_WATCH_ALLOW: '',
  });
  const srv = spawn(process.execPath, [path.join(extract, 'web', 'server.js')], {
    env, cwd: extract, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  srv.stdout.on('data', d => { log += d.toString('utf8'); });
  srv.stderr.on('data', d => { log += d.toString('utf8'); });

  let up = false;
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/version'); if (r.ok) { up = true; break; } } catch (e) { /* 还没起来 */ }
    if (srv.exitCode != null) break;
    await sleep(250);
  }
  ck('服务 10 秒内起来', up, 'exit=' + srv.exitCode + ' log=' + log.slice(0, 300));

  if (up) {
    const ver = await (await fetch(BASE + '/api/version')).json();
    ck('/api/version 返回 ' + pkgSrc.version, ver.ok === true && ver.version === pkgSrc.version, JSON.stringify(ver));
    const html = await (await fetch(BASE + '/')).text();
    ck('首页由包内静态文件提供且含「仅下载」', /AI带你看视频|app\.js/.test(html) && /仅下载/.test(html));
    const dirGet = await (await fetch(BASE + '/api/download/dir')).json();
    ck('GET /api/download/dir 返回绝对默认目录', !!dirGet.defaultDir && path.isAbsolute(dirGet.defaultDir), JSON.stringify(dirGet));
    const bad = await fetch(BASE + '/api/download/dir', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: 'relative/path' }),
    });
    ck('POST 相对路径被拒绝（400）', bad.status === 400);
    const good = await fetch(BASE + '/api/download/dir', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dir: tmp }),
    });
    ck('POST 合法目录可写校验通过（200）', good.status === 200);
    const noUrl = await fetch(BASE + '/api/download', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'save' }),
    });
    ck('/api/download 缺链接返回 400', noUrl.status === 400);
    const ai = await (await fetch(BASE + '/api/ai/status')).json();
    ck('/api/ai/status 可访问', typeof ai === 'object' && ai !== null);
    ck('不存在任务返回 404', (await fetch(BASE + '/api/jobs/status?job=not-exist')).status === 404);
  }

  srv.kill();
  await sleep(400);
  if (srv.exitCode == null) { try { process.kill(srv.pid, 'SIGKILL'); } catch (e) { /* 已退出 */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* 忽略清理异常 */ }
  ck('临时提取目录已删除，项目目录无污染', !fs.existsSync(tmp));

  console.log('\n结果：' + pass + ' 通过，' + fail + ' 失败');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
