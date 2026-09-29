"use strict";
/* 应用根的解析——打包前后不是同一个地方，而这处判断此前散落在三个文件里各写一遍。
   开发/node 直跑时配置就在源码根；打包后 __dirname 在只读的 app.asar 里，
   拿它当根会得到 "app.asar/.llm-config.json" 这种永远不存在的路径，
   于是 exe 版本读不到 Key，界面显示"未配置"（实测就是这样）。 */
const fs = require("fs");
const os = require("os");
const path = require("path");

function writableFallback() {
  let base;
  if (process.platform === "win32") base = process.env.APPDATA || os.tmpdir();
  else if (process.platform === "darwin") base = path.join(os.homedir(), "Library", "Application Support");
  else base = process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
  const dir = path.join(base, "ai-translation");
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
  return dir;
}

function appRoot() {
  const dev = path.join(__dirname, "..");
  if (!dev.includes("app.asar")) return dev;
  /* 打包版：从 resourcesPath 一路向上找源码树（exe 放在 <项目根>/dist/win-unpacked 时能找到）。
     认 .venv 或 tools 当标志——与 electron/main.js 的 getRoot() 同一思路，
     否则模型服务会退回系统 python（可能没装 torch）而静默崩溃。 */
  let dir = process.resourcesPath;
  for (let i = 0; i < 8 && dir; i++) {
    const parent = path.dirname(dir);
    if (parent === dir) break;
    try {
      if (fs.existsSync(path.join(parent, ".venv")) || fs.existsSync(path.join(parent, "tools"))) return parent;
    } catch (e) {}
    dir = parent;
  }
  /* 纯分发场景（目标机器没有源码树）：落到用户可写目录，
     否则保存配置会静默失败 */
  return writableFallback();
}

module.exports = { appRoot, writableFallback };
