#!/usr/bin/env node
/**
 * 打包脚本
 *   npm run dist        便携版：打包 tools（ffmpeg/yt-dlp）+ model（权重与推理源码）
 *                       运行时需要本机存在 .venv，或用 AI_TINGJI_PYTHON 指定解释器
 *   npm run dist:full   全量版：额外把 .venv 一起打包（约 +5GB），可脱离本机 Python 运行
 *
 * electron-builder 的 package.json 配置无法按环境变量条件化 extraResources，
 * 因此这里生成一份临时配置再交给 electron-builder。
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const bundleVenv = process.argv.includes('--bundle-venv') || !!process.env.AI_TINGJI_BUNDLE_VENV;
/* 瘦身版：既不塞 tools 也不塞 model 权重（产物 ~180MB，几十秒构完）。
   代价是只能在"源码树还在的这台机器"上跑——运行时会从 exe 往上找到项目根，
   用里面的 tools/ 与 model/。分发到别的机器请用 npm run dist。 */
const slim = process.argv.includes('--slim') || !!process.env.AI_TINGJI_SLIM;

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

const extraResources = slim ? [] : [
  { from: 'tools', to: 'tools', filter: ['**/*.exe'] },
  {
    from: 'model',
    to: 'model',
    filter: [
      'moss_api_server.py',
      'warmup.py',
      'moss-model/**/*',
      'MOSS-Transcribe-Diarize/moss_transcribe_diarize/**/*',
    ],
  },
];

if (bundleVenv) {
  if (!fs.existsSync(path.join(root, '.venv'))) {
    console.error('[x] 未找到 .venv，无法构建全量版。请先创建虚拟环境并安装依赖。');
    process.exit(1);
  }
  extraResources.push({ from: '.venv', to: '.venv' });
}

pkg.build.extraResources = extraResources;

/* 配置文件放项目根目录：extraResources 的 from 是相对配置文件的，放子目录会解析错路径 */
const cfgPath = path.join(root, 'electron-builder.generated.json');
fs.writeFileSync(cfgPath, JSON.stringify(pkg.build, null, 2), 'utf8');

console.log('[*] 构建目标：win x64（dir）');
if (slim) {
  console.log('[*] 瘦身版：不附带 tools / model，运行时从源码树向上找。');
  console.log('    只适用于本机；要分发到别的机器请改用 npm run dist');
} else {
  console.log('[*] 附带资源：tools + model' + (bundleVenv ? ' + .venv（全量，体积较大）' : ''));
}
if (!bundleVenv && !slim) {
  console.log('[*] 提示：本产物不含 Python 环境，运行时需 .venv 或设置 AI_TINGJI_PYTHON；');
  console.log('    需要完全自包含请执行 npm run dist:full');
}

/* 直接用 node 跑 cli.js：避免 .cmd + shell 在项目路径含空格（D:\AI translation）时解析失败 */
const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(cli)) {
  console.error('[x] 未找到 electron-builder，请先执行 npm install');
  process.exit(1);
}

const r = spawnSync(process.execPath, [cli, '--win', '--config', cfgPath], { cwd: root, stdio: 'inherit' });
process.exit(r.status == null ? 1 : r.status);
