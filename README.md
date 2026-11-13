# AI带你看视频

> 本地优先的音视频转写应用：这台 Windows 电脑跑模型重活，PC 网页 / PWA / Android App 只做展示与操作。
> 版本：`3.8.4`（`package.json`，页面版本号由此读取，与 `mobile-native` 主线对齐）。
> 本文档是当前代码的**唯一事实来源**；`web/README.md`、`PROJECT_REVIEW.md` 已标注为历史归档。

---

## 一、一键启动

| 入口 | 命令 / 动作 | 行为 |
|---|---|---|
| Web 版（常用） | 双击 `START.bat` | 杀掉 8000 / 3210 旧进程 → 起 `.venv\Scripts\python.exe model\moss_api_server.py --port 8000` → 起 `node web\server.js`（3210）→ 轮询 `/health/plain` → 就绪后打开 `http://localhost:3210`；**加载失败直接报错并退出，不再空等 75 秒还照常开浏览器** |
| 桌面壳 | 双击 `START-APP.bat` 或 `npm start` | 启动 Electron：起 MOSS 子进程、在同进程 `require web/server.js`、先显示 `electron/loading.html` 加载进度，就绪后跳 3210 |
| 仅前端调试 | `node web/server.js` | 只起 3210；需自行先起 8000 模型服务 |

端口：

- `127.0.0.1:8000` — MOSS FastAPI，OpenAI 兼容 `/v1/audio/transcriptions`，**仅回环**，无需 API Key
- `127.0.0.1:3210` — Node 代理默认只绑回环，静态托管 + `/api/*` + `/media/*`

**桌面壳与局域网**：`electron/main.js` 启动时会显式设置 `HOST=0.0.0.0` 并自动生成 `.lan-token.txt` 令牌，这样手机才能连进来。
只想本机使用、不对局域网开放时，启动前设置环境变量 `AI_TINGJI_LAN=0`，此时不改 HOST、不生成令牌。
`AI_TINGJI_TOKEN` / `HOST` 若已显式设置，优先级更高。

关闭方式：关掉启动器弹出的「MOSS Model Server」与「AI Translation Web」两个最小化窗口。

---

## 二、首次使用（零配置）

转写接口**默认就是本机 MOSS**（`http://127.0.0.1:8000/v1`，API Key 留空），`web/app.js` 的 `getCfg()` 在未配置时自动回退到该默认值，不需要先去设置里填任何东西。

右上角 ⚙ 设置里可改的项目：

| 分组 | 字段 | 说明 |
|---|---|---|
| 转写接口 | Base URL / API Key / 模型名 | 支持任意 OpenAI 兼容 `/v1/audio/transcriptions`；留空即回退本地 MOSS |
| AI 纪要 / 问答 | Base URL / API Key / 模型名 / 单价 / 月预算 | 写入本机 `.llm-config.json`（已 gitignore）；未配置时三端使用本地词频摘要 + 关键词检索 |
| 下载代理 | 代理地址 | 写入 `.ytdlp-proxy.txt`，只作用于 yt-dlp；界面与日志只显示掩码后的地址 |
| 手机连接 | 地址 / 令牌 / 二维码 | 电脑端显示，供手机抄写或扫码 |
| 下载目录自动导入 | 开关 + 监听目录 | 状态写 `web/watch.json` |

---

## 三、真实能力清单

| 能力 | 实现位置 | 说明 |
|---|---|---|
| MOSS 转写 + 说话人分离 | `model/moss_api_server.py` | 本地权重 `model/moss-model/`，CUDA 自动选择设备；输出 `[Sxx]` 标签 |
| 任意时长视频 | `web/server.js` 的 `runTranscribeJob` | ffmpeg 转 16 kHz 单声道 → 180 秒分段 → 每段最多 3 次重试 → 时间戳平移拼接 |
| 服务端串行任务队列 | `JOB_QUEUE` | GPU 只跑一个任务，切后台不中断；`/api/jobs/status` 轮询进度 |
| 导入去重 | `web/app.js` 的 `serverMedia` | 链接 / 监听目录导入的文件本来就在电脑磁盘上，转写直接提交 `/media/<key>`，**不再把浏览器 Blob 回传上传一遍**；本地选文件仍走 `/api/upload` |
| 重启恢复 | `.server-state.json` + `resumeInterruptedJobs()` | 媒体登记与任务结果落盘；重启后已完成的结果自动取回，未跑完的明确标成「已中断」，不假装还在跑 |
| 模型健康状态 | `/health` `/progress` `/api/model/status` | 推理失败回写 `degraded`，状态灯显示「模型推理异常」而不是继续报「模型就绪」；一次成功推理自动恢复 |
| 关键帧时间轴 | `web/app.js` 的 `captureFrames()` | 每 10 秒采一帧，与上一帧灰度差 < ~10 跳过，单视频最多 60 帧 |
| 转写文本切分 | `transcriptFromAPI()` | 单段最长 ~80 字，只在标点处切分，段尾补句号 |
| 文件夹管理 | `web/app.js` | 默认文件夹自动创建，导入按钮在文件夹内可见，支持跨文件夹移动 |
| AI 纪要 / 问答 | `web/ai.js` | 真实云端 LLM（分块 map-reduce、缓存、日配额、引用时间戳校正）；失败或未配置降级本地检索 |
| 链接导入（下载并转写） | `/api/download` 默认 `mode=import` + `web/ytdlp.js` | yt-dlp 下载到 `%TEMP%\ai-translation-downloads`，ffprobe 校验完整性后登记 `/media/<key>`，前端接着抽帧与转写 |
| 仅下载（不转写） | 左侧「⬇ 仅下载（不转写）」+ `/api/download` 的 `mode=save` | 贴链接 → 选/填保存文件夹 → yt-dlp 把成品直接写到该文件夹；**不登记 `/media`、不建听记记录、不抽帧、不转写、不占 IndexedDB**；完成弹窗显示完整路径，可一键复制 |
| 抖音链接 | `electron/main.js` + `web/server.js` | Electron 下优先隐藏窗口截流（视频/音频轨嗅探 + ffmpeg 合并，无需 Cookie），失败自动回退 yt-dlp |
| 三类站点识别 | `web/sites.js` | B站 / YouTube / 抖音（含 b23.tv、youtu.be、v.douyin.com 等短链）统一识别；服务端定分支与代理、前端出提示、测试做断言共用一份逻辑 |
| 内置浏览器截流 | `electron/main.js` | 逛到视频时点「导入」截获媒体 |
| 手机连接 | `/api/lan/info` + `aitj://` 扫码 | 手机先试已存地址 / Tailscale，再 /24 网段并发探测 |

**仅下载的保存位置**：桌面版点「浏览…」调系统原生目录选择框（`electron/preload.js` 的 `chooseDownloadDir` → `ipcMain.handle('choose-download-dir')`）；浏览器 / PWA 里直接粘贴电脑上的绝对路径。
路径由 `web/download-dir.js` 统一校验：只收绝对路径、拒绝盘符根与系统目录、真写一次探针文件确认可写、目录不存在自动创建；上次用的位置记在浏览器 `localStorage`。
成品命名为「视频标题-视频ID.mp4」（仅下载时关掉 `--restrict-filenames`，中文标题才不会被洗成下划线）；收尾靠下载前的文件快照定位新文件，绝不会把用户文件夹里的旧视频误认成下载成果。
只有**电脑本机**请求能使用 `mode=save` 与 `POST /api/download/dir`；手机 / 远程即使传了也按原来的导入流程处理，不能往电脑上任意目录写文件。

**三类站点链路**（`web/sites.js` 统一识别，下载与转写共用）：
- **B站**：直连下载，通常无需 Cookie；多 P 视频只取当前这一 P。
- **YouTube**：走「设置 → 下载代理」里配置的代理（写入 `.ytdlp-proxy.txt`）；没配代理会明确提示连不上并指导配置。
- **抖音**：桌面版优先内置浏览器截流（无需 Cookie），仅下载模式会把成品搬到用户文件夹并撤掉 `/media` 登记；截流失败自动回退 yt-dlp。网页版 yt-dlp 需要新鲜的浏览器 Cookie 或 `cookies.txt`，缺 Cookie 时给出专属提示。App 分享短链会先解析真实落地页，ixigua 镜像 / `share/video` 等形式自动归一到 `/video/<id>` 再交给 yt-dlp；`/note/` 图文（图集）内容不是视频，明确提示暂不支持。

**代理策略**：境内站点（B站/抖音）强制直连传 `--proxy ""`，境外站点用配置代理——每类站点都显式给 `--proxy`，不受本机 `HTTP_PROXY` 环境变量污染影响。

**明确未实现**（界面已不再承诺）：实时录音转写、模板一键套用、待办、智能章节、会员权益、假模型标签。

---

## 四、三端客户端

| 端 | 入口 | 存储 / 特点 |
|---|---|---|
| PC 网页 | `web/index.html` + `web/app.js` | IndexedDB `ai-translation-db` v3（`docs` / `folders` / `media`），媒体 Blob 前端持久化 |
| PWA / Capacitor 备用 | `web/mobile.html` + `mobile-app.js`；`mobile/`（Capacitor 7） | `manifest.json` + `sw.js`（缓存名 `ai-tingji-v4`）；`web/mobile-cache.js` 桥接 Filesystem / IndexedDB |
| Android 主线 | `mobile-native/`（Kotlin + Compose，v3.8.4） | 原生 OkHttp + Media3 + ZXing；`GET /media/<key>` 直接提交转写任务，不落浏览器 Blob |

鉴权模型：Node 独立运行默认只监听回环、无需令牌；局域网 / 远程时设置 `AI_TINGJI_TOKEN` 与 `HOST`（桌面壳自动完成）。本机请求免令牌，RFC1918 / CGNAT / Tailscale `100.64/10` 私有网段免令牌（手机自动发现需要），公网来源必须携带令牌。

**例外（敏感接口）**：
- `POST /api/ai/config`、`POST /api/ai/test`、`POST /api/download/dir`、下载代理写入 —— 只许电脑本机（目录校验会读本机文件系统，不给手机探测）
- `mode=save` 的 `/api/download` —— 只认本机请求；远程一律回落到 `mode=import`
- `GET /api/ai/key` —— 电脑本机免令牌可用；手机必须带配对时拿到的有效令牌（Android 的 `Api.url()` 会自动附加），同网段陌生设备取不到大模型 Key

---

## 五、目录结构（当前真实）

```text
AI translation/
├── START.bat / START-APP.bat        # 两个启动入口
├── package.json                    # 版本 3.8.4、devDeps、构建与脚本
├── .eslintrc.json / .gitignore
├── electron/                       # main.js（891 行）、preload.js、loading.html
├── web/                            # server.js、ai.js、app.js、index.html、mobile*、sw.js、manifest.json
│   ├── net-guard.js / paths.js / progress.js / ytdlp.js / download-dir.js / mobile-cache.js
│   └── jsQR.js / qrcode-generator.js   # 本地二维码库，不走 CDN
├── model/                          # moss_api_server.py、warmup.py、moss-model/、MOSS-Transcribe-Diarize/
├── mobile-native/                  # Android 主线（Kotlin）
├── mobile/                         # Capacitor 备用版
├── tools/                          # ffmpeg.exe / ffprobe.exe / yt-dlp.exe（约 220 MB，不入库）
├── scripts/                        # build.js、smoke-test.js、verify-download-save.js
├── project-notes/                  # 策划与方案记录
└── dist/                           # electron-builder 产物（不入库）
```

本机私有、已 gitignore：`.venv/`、`.llm-config.json`、`.ai-state.json`、`.server-state.json`、`.lan-token.txt`、`.ytdlp-proxy.txt`、`web/watch.json`、各类 `*.log`。
冒烟测试通过 `AI_TINGJI_SERVER_STATE` 把状态文件指向临时目录，不会写脏上面这份真实状态。

---

## 六、构建与分发

| 命令 | 附带资源 | 适用 |
|---|---|---|
| `npm run dist:slim` | 无（`extraResources: []`） | 只在本机源码树旁调试，几十秒构完，**不能分发** |
| `npm run dist` | `tools/*.exe` + `model/`（权重与推理源码） | 可分发，但目标机器仍需 `.venv` 或 `AI_TINGJI_PYTHON` |
| `npm run dist:full` | 上述 + `.venv`（约 +5 GB） | 完全自包含 |

> **2026-11-13 已用 `npm run dist` 重新打包**：`dist/win-unpacked/` 约 2.2 GB，含 `app.asar` + `resources/tools/`（ffmpeg / ffprobe / yt-dlp 三个 exe）+ `resources/model/`（1.8 GB 权重与推理源码），**不含 `.venv`**。旧的 `dist:slim` 产物已从项目移除。
> 验收用 `npm run test:package`（42 项）：包内 `web/` 18 个文件与源码 hash 一致；从 `app.asar` 提取代码真实起 Node 服务打 HTTP 接口；包内三个 exe 均可执行。
> 换机器仍需 Python 环境（目标机自建 `.venv` 或设 `AI_TINGJI_PYTHON`）；要完全自包含执行 `npm run dist:full`（约 +5 GB）。

---

## 七、验证与工程约定

```bat
npm run lint           :: ESLint：web/*.js + scripts/*.js + electron/*.js（排除两个第三方二维码库）
npm test               :: scripts/smoke-test.js，162 项检查
npm run test:download  :: scripts/verify-download-save.js，真实 yt-dlp 端到端 20 项（不依赖外网）
npm run test:sites     :: scripts/verify-sites.js，三类站点 × 下载/转写双链路 77 项（零外网依赖）
npm run test:package   :: scripts/verify-package.js，打包产物 42 项（需先 npm run dist）
```

2026-11-13 实测：`npm test` **162 通过 / 0 失败**、`npm run test:download` **20 通过 / 0 失败**、`npm run test:sites` **77 通过 / 0 失败**、`npm run test:package` **42 通过 / 0 失败**；`npm run lint` **0 error / 10 warning**（3 条 Electron 未引用函数 + 7 条正则冗余转义，均为既有项，不影响运行）。
`test:download` 用本地 ffmpeg 造 1 秒 mp4、起回环 HTTP 当"视频站点"，让真实 yt-dlp 完整跑一遍下载：断言文件落在指定中文路径、未登记 `/media`、未创建转写任务，并回归原来的「下载并转写」链路。需要 `tools/ffmpeg.exe` 与 `tools/yt-dlp.exe`。
`test:sites` 断言三类站点的识别（含短链）、代理策略（direct/auto 与 `--proxy` 参数拼装）、抖音分享落地页归一化、抖音截流优先与回退、仅下载落点与 `/media` 撤销、错误归类提示（Cookie / 网络 / 代理 / 图文）。
`test:package` 不启动 GUI、不加载 GPU 模型：核对 `app.asar` 内代码是否为最新、包内工具能否执行、权重是否完整，再把 asar 提取到临时目录真实起一个 Node 服务打 10 个 HTTP 接口，跑完即删临时目录。

- `web/app.js`、`web/mobile-app.js` 的顶层函数由 HTML 内联 `onclick` 调用，静态分析看不到引用，`.eslintrc.json` 对这两个文件关闭 `no-unused-vars`；Node 侧文件仍严格检查。
- 新增回归覆盖：非法 Range 返回 416、版本号来自 `package.json`、局域网无令牌取不到 Key / 带令牌可取回 Key、仅下载的目录校验 / 原生目录框 / 参数守卫 / 不触发转写。
- `AI_TINGJI_TOOLS_DIR` 可显式指定 ffmpeg / ffprobe / yt-dlp 所在目录（换机分发或自动化验证时用），不设则按打包 / 开发两种布局自动查找。
- Node 服务零运行时 npm 依赖；devDependencies 只有 electron / electron-builder / eslint。
- 前端纯 HTML / CSS / ES2022，无框架、无构建步骤。
- 根目录 `app.js` 是 `web/app.js` 的旧副本（未被任何入口引用），归属待确认，暂未删除、也未加入 gitignore。

---

## 八、常见问题

**Q：双击 `START.bat` 后浏览器空白？**
A：模型加载需要 20–40 秒；启动器最多等 75 秒后仍会打开浏览器。检查最小化的「MOSS Model Server」窗口报错，或看 `model/moss_server.log`。

**Q：状态灯显示「模型推理异常」？**
A：说明最近一次 MOSS 推理失败了（旧的「假死」：接口活着但一直 500，状态灯却仍报「模型就绪」）。
现在 `/health`、`/progress` 与状态灯都会如实显示失败原因和累计次数；看 `model/moss_server.log` 的 Traceback，重新双击 `START.bat` 重启服务。下一次推理成功会自动恢复绿灯。

**Q：电脑重启后，没跑完的转写还在吗？**
A：GPU 任务不会续跑，但已完成的转写结果会保留并能自动取回；未完成的记录会显示「上次的转写任务未完成」，不会填充演示数据，可点「重新转写」重来。媒体登记也一并恢复，链接导入的文件不必重新上传。

**Q：转写报「未识别到语音内容」？**
A：视频里确实没有语音（纯音乐 / 游戏画面）。换有人说话的素材。

**Q：AI 纪要 / 问答没反应？**
A：⚙ 设置里的 AI 配置留空是正常状态，此时用本地词频摘要与关键词检索；要开放问答需自行配置 OpenAI 兼容大模型。问答区标签会显示真实模型名或「本地关键词检索」。

**Q：想用云端转写？**
A：设置里把「接口地址」改成云端地址并填 API Key；本地 MOSS 与云端可随时切换。

**Q：只想把视频存到电脑，不要转写？**
A：用左侧「⬇ 仅下载（不转写）」，贴链接后选保存文件夹（桌面版可点「浏览…」，浏览器版粘贴绝对路径），点「开始下载」。
文件会直接写进那个文件夹，不会出现在听记列表里，也不会抽帧、转写或占用本地存储；完成后弹窗给出完整路径，可复制。
目录不存在会自动创建，重复下载同一条链接会覆盖上一次那份。若提示「位置不可用」，检查路径是不是绝对路径、是否有写权限（系统目录与盘符根会被拒绝）。

---

## 九、从零重建（克隆仓库后）

仓库不含大体积依赖，需补齐：

| 依赖 | 说明 |
|---|---|
| `.venv/` | Python 环境：torch cu130、transformers、fastapi、uvicorn 等 |
| `model/moss-model/` | 模型权重（约 1.8 GB），从 ModelScope `OpenMOSS/MOSS-Transcribe-Diarize` 下载 |
| `model/MOSS-Transcribe-Diarize/` | 上游源码，自带 `.git`，`pip install -e` 安装，不纳入本仓库 |
| `tools/*.exe` | ffmpeg / ffprobe / yt-dlp，见 `tools/README.md` |

Node 侧执行 `npm install` 只装开发依赖（electron / electron-builder / eslint）。
