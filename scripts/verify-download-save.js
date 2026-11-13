#!/usr/bin/env node
/**
 * 「仅下载（不转写）」的端到端验证：npm run test:download
 *
 * 不依赖外网：用本地 ffmpeg 造一个 1 秒 mp4，起一个回环 HTTP 服务当"视频站点"，
 * 再让真实的 yt-dlp.exe 走完整条 /api/download 链路。
 * 断言重点是「文件真的落在用户指定的文件夹」以及「没有泄漏进转写链路」。
 *
 * 需要 tools/ffmpeg.exe 与 tools/yt-dlp.exe（项目自带）。
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
const tools = path.join(root, 'tools');
const ffmpeg = path.join(tools, 'ffmpeg.exe');
const ytdlpExe = path.join(tools, 'yt-dlp.exe');
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}${extra ? '  → ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  for (const f of [ffmpeg, ytdlpExe]) {
    if (!fs.existsSync(f)) {
      console.error(`缺少 ${f}\n这个验证需要项目自带的 tools/ 工具，请先确认 tools 目录完整。`);
      process.exit(1);
    }
  }

  const tmp = path.join(os.tmpdir(), 'aitj-download-verify-' + Date.now());
  const saveDir = path.join(tmp, '我的保存位置');        // 故意用中文路径
  const clipName = `aitj-verify-${process.pid}-${Date.now().toString(36)}.mp4`;
  const clip = path.join(tmp, clipName);
  fs.mkdirSync(saveDir, { recursive: true });
  let mediaSrv = null, srv = null;

  try {
    console.log('\n生成 1 秒本地测试视频…');
    execFileSync(ffmpeg, [
      '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x240:rate=15',
      '-pix_fmt', 'yuv420p', '-c:v', 'mpeg4', '-t', '1', clip,
    ], { stdio: 'ignore', timeout: 60000 });
    check('测试视频已生成', fs.existsSync(clip) && fs.statSync(clip).size > 1000);
    const buf = fs.readFileSync(clip);

    const MEDIA_PORT = 39600 + Math.floor(Math.random() * 100);
    mediaSrv = http.createServer((req, res) => {
      const h = { 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' };
      if (req.method === 'HEAD') {
        res.writeHead(200, Object.assign({ 'Content-Length': buf.length }, h));
        return res.end();
      }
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
    await new Promise(r => mediaSrv.listen(MEDIA_PORT, '127.0.0.1', r));

    const PORT = 39500 + Math.floor(Math.random() * 100);
    const env = Object.assign({}, process.env, {
      PORT: String(PORT),
      AI_TINGJI_SERVER_STATE: path.join(tmp, 'state.json'),
      AI_TINGJI_LLM_CONFIG: path.join(tmp, 'absent-llm.json'),
      AI_TINGJI_AI_STATE: path.join(tmp, 'ai-state.json'),
      AI_TINGJI_YTDLP_PROXY: '',
      AI_TINGJI_YTDLP_PROXY_FILE: path.join(tmp, 'proxy.txt'),
      AI_TINGJI_WATCH_FILE: path.join(tmp, 'watch.json'),
    });
    srv = spawn(process.execPath, [path.join(root, 'web', 'server.js')], { cwd: root, env, stdio: 'ignore' });
    const BASE = `http://127.0.0.1:${PORT}`;
    let up = false;
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/api/watch/config')).ok) { up = true; break; } } catch (e) {}
      await sleep(200);
    }
    check('被测服务启动成功', up);
    if (!up) throw new Error('服务未能启动');

    const videoUrl = `http://127.0.0.1:${MEDIA_PORT}/${clipName}`;
    const runDownload = async (extra) => {
      const r = await fetch(BASE + '/api/download', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ url: videoUrl }, extra)),
      });
      const j = await r.json();
      if (!r.ok) return { start: j, status: r.status };
      let last = null;
      for (let i = 0; i < 120; i++) {
        await sleep(400);
        last = await (await fetch(BASE + '/api/download/status?job=' + encodeURIComponent(j.job))).json();
        if (last.status === 'done' || last.status === 'error') break;
      }
      return { start: j, last };
    };

    console.log('\n[1] 贴链接 → 只保存到指定文件夹');
    const r1 = await runDownload({ mode: 'save', dir: saveDir });
    check('服务端进入 mode=save', r1.start && r1.start.mode === 'save', JSON.stringify(r1.start));
    check('回显的目录就是我选的文件夹', r1.start && r1.start.dir === saveDir);
    const s1 = r1.last || {};
    check('任务成功完成', s1.status === 'done', JSON.stringify(s1));
    check('status 回传 mode=save', s1.mode === 'save');
    check('savedPath 落在指定文件夹内', !!s1.savedPath && path.dirname(s1.savedPath) === saveDir, String(s1.savedPath));
    check('成品文件真实存在且非空',
      !!s1.savedPath && fs.existsSync(s1.savedPath) && fs.statSync(s1.savedPath).size > 1000, String(s1.savedPath));
    check('文件名带视频标题（不是裸 id）', !!s1.savedName && s1.savedName.includes('-'), String(s1.savedName));
    check('没有登记 /media（file 为空）', !s1.file, String(s1.file));
    check('没有把视频暴露成 /media/m1', (await fetch(BASE + '/media/m1')).status === 404);

    const jobs = await (await fetch(BASE + '/api/jobs/list')).json();
    check('没有创建任何转写任务', !jobs.jobs.some(j => j.kind === '转写'), JSON.stringify(jobs.jobs.map(j => j.kind)));
    check('任务总览标成「仅下载」', jobs.jobs.some(j => j.kind === '仅下载'));
    check('任务总览显示「已保存到文件夹」', jobs.jobs.some(j => j.stage === '已保存到文件夹'));

    console.log('\n[2] 重复下载同一链接');
    const r2 = await runDownload({ mode: 'save', dir: saveDir });
    check('第二次下载同样成功', r2.last && r2.last.status === 'done', JSON.stringify(r2.last));
    const mediaCount = fs.readdirSync(saveDir).filter(n => /\.(mp4|mkv|webm)$/i.test(n)).length;
    check('文件夹里只有一份成品（覆盖而非堆积）', mediaCount === 1, 'count=' + mediaCount);

    console.log('\n[3] 回归：原来的「下载并转写」链路');
    const r3 = await runDownload({});
    check('不带 mode 时仍按 import 处理', r3.start && r3.start.mode === 'import', JSON.stringify(r3.start));
    check('原链路下载成功', r3.last && r3.last.status === 'done', JSON.stringify(r3.last));
    check('原链路仍登记 /media/<key>（供抽帧转写）',
      !!(r3.last && r3.last.file && /^\/media\/m\d+/.test(r3.last.file)), String(r3.last && r3.last.file));
    check('原链路没有 savedPath', !(r3.last && r3.last.savedPath));
  } catch (e) {
    fail++;
    console.error('  ✗ 验证异常：' + (e && e.message));
  } finally {
    if (srv) srv.kill();
    if (mediaSrv) mediaSrv.close();
    /* 原链路会把 clipName 下载到系统临时目录，只清这一个明确的文件，不碰别的 */
    try { fs.unlinkSync(path.join(os.tmpdir(), 'ai-translation-downloads', clipName)); } catch (e) {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
  }
  console.log(`\n结果：${pass} 通过，${fail} 失败\n`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('验证异常：', e); process.exit(1); });
