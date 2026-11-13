# AI带你看视频 · 项目审查报告

> ⚠️ **历史快照（2026-09-17），仅供追溯**：文中的代码行数、行号、
> 「无 .git」等状态均已过时。当前架构与问题清单以仓库根目录 [`README.md`](README.md)
> 及 2026-11-13 的《项目架构分析报告》为准。

> 审查日期：2026-09-17 · 审查范围：`web/`、`electron/`、`model/`、启动脚本、打包配置
> 代码规模：`index.html` 1745 行（89KB）· `main.js` 644 行 · `server.js` 442 行 · `moss_api_server.py` 208 行
> 运行态：审查时 3210（代理）、8000（模型）均在监听，应用可正常启动

## 修复状态（2026-09-17 更新）

| 项 | 状态 | 落地提交 |
|---|---|---|
| P0-1 无版本控制 | ✅ 已修复 | `f9f71db` 建立 git 基线，23 个源码文件 / 8176 行入库 |
| P0-2 服务暴露面 | ✅ 已修复 | `ecee29d` 改绑 127.0.0.1 + 同源守卫 + 目录白名单 + 协议校验 |
| P0-3 截获视频被截断 | ✅ 已修复 | `ecee29d` 接线 `scrubToEnd` + 完整性判定 + 残缺告警 |
| P1-4 IndexedDB 媒体 | ✅ 已修复 | `52923de` media store 分离 + 懒加载 + 清理入口 |
| P1-5 打包配置 | ✅ 已修复 | `52923de` extraResources + 根目录解析 + `npm run dist` 实测通过 |
| P1-6 转写重试续传 | ✅ 已修复 | `52923de` 分段重试 + 检查点 + 中止/继续 |
| P1-7 前端拆分 / lint | ✅ 已处理 | `52923de` 抽出 `web/app.js` + ESLint（0 error） |
| P2-8 XSS 转义 | ✅ 已修复 | `e8b2070` `hl()` 与全部 `innerHTML` 出口统一 `esc()` |
| 服务端转写队列 | ✅ 新增 | `e8b2070` `/api/upload` + `/api/jobs/*`，转写不再依赖前端长驻；`03bbad0` 增加 GPU 串行队列 |
| 可选令牌鉴权 | ✅ 新增 | `e8b2070` `AI_TINGJI_TOKEN`，默认关闭 |
| 回归冒烟测试 | ✅ 新增 | `npm test`：16 项通过，覆盖网络暴露面、目录白名单、任务队列、令牌鉴权 |
| 手机端 Android App | ✅ v3.0 原生版 | **v3.0（2026-09-21）`mobile-native/` Kotlin+Compose 全原生重写**：系统分享接收、ExoPlayer 播放+转写联动、抽帧、直转电脑已下载文件、任务重启恢复、ZXing 扫码；电脑端 API 零改动。历史：v2.x Capacitor WebView 版（含 v2.1 mobile.html 专属 UI）降级为备用；扫码令牌 key bug 已修 |
| 局域网访问 | ✅ 新增 | `START-LAN.bat`（源码模式）+ `手机连接开关.bat`（打包 exe 模式，随 dist 分发）+ electron 读 `.lan-token.txt` 自动开 0.0.0.0 + 令牌；脚本自动显示局域网/Tailscale IP |
| 出门在外 | ✅ 已落地 | 电脑端 Tailscale 已装（登录后生效）；`手机连接开关.bat` / `START-LAN.bat` 自动识别 Tailscale 地址；手机装 Tailscale 登录同账号即可远程访问 |
| 其余 P2 | ⏳ 未处理 | 见第六节 |

> 注意：所有改动需要**重启应用**才生效（当前运行中的 3210 进程仍是旧代码）。
> 重新双击 `START.bat` 或 `START-APP.bat` 即可。

## 打包（已可用）

```bash
npm run dist        # 便携版：tools + model，2.2GB，需本机 .venv 或设置 AI_TINGJI_PYTHON
npm run dist:full   # 全量版：再打包 .venv（约 +5GB），可脱离本机 Python 运行
npm run lint        # ESLint 检查
```

产物在 `dist/win-unpacked/AI听记.exe`，`resources/` 下含 `tools/`、`model/`。
已知限制：运行打包版会主动 kill 掉 3210/8000 端口上的旧进程（与开发模式互斥）。

---

## 一、总体结论

**这是一个"能用、且核心能力是真的"的原型，但工程化程度停留在 demo 阶段，距离可维护、可分发的产物还有明显差距。**

已经做对的部分值得肯定：
- 转写链路**真实可用**（`model/moss_server.log` 有真实耗时与字符数，CUDA 推理，非 mock）
- 说话人分离、时间戳、关键帧抽帧都是真实实现，不是占位
- 零第三方前端依赖，启动链路（START.bat / Electron 双入口）经过多轮打磨，容错较多

主要问题集中在 4 处：**没有版本控制**、**服务暴露面过大**、**媒体数据全量写 IndexedDB**、**打包产物不可分发**。下面按优先级展开。

---

## 二、架构现状

```
┌──────────────────────────────────────────────────────────────┐
│ 启动入口（二选一）                                             │
│   START.bat      → 浏览器访问 localhost:3210                  │
│   START-APP.bat  → Electron 桌面壳（内嵌同两套服务）           │
└───────────────┬──────────────────────────────────────────────┘
                │
   ┌────────────┴────────────┐
   ▼                         ▼
┌──────────────────┐   ┌─────────────────────────────┐
│ web/server.js    │   │ model/moss_api_server.py    │
│ Node 原生 :3210  │──▶│ FastAPI :8000 (127.0.0.1)   │
│ · 静态托管       │   │ · /v1/audio/transcriptions  │
│ · /api/transcribe│   │ · /health  /progress        │
│ · /api/download  │   │ · MOSS 0.9B (safetensors)   │
│ · /api/watch/*   │   └─────────────────────────────┘
│ · /media/<key>   │
│ ⚠ 监听 0.0.0.0   │   外部工具：tools/ffmpeg · yt-dlp
│ ⚠ 无任何鉴权     │   存储：浏览器 IndexedDB（含媒体 Blob）
└────────┬─────────┘
         ▼
┌──────────────────────────────────────────────────────────────┐
│ web/index.html 单文件前端                                     │
│ 导入 → 抽关键帧 → 音轨提取(16k mono) → 3min 分段 → 串行转写   │
│ 纪要 / 问答（本地启发式） · 文件夹 · IndexedDB 持久化          │
└──────────────────────────────────────────────────────────────┘

Electron 侧附加：内置浏览器窗口（partition: persist:douyin-scrape）
  ├ webRequest 嗅探媒体 URL
  ├ CDP Network.getResponseBody 录制真实媒体分片
  └ ffmpeg 合并 → /media 回传前端
```

---

## 三、风险清单

### P0 — 必须尽快处理

#### 1. 项目没有版本控制（无 `.git`）
整个工作区（1.79GB 模型 + 5GB venv + 220MB 工具 + 3000 行业务代码）无任何快照。`.venv`、`model/`、`tools/` 还能重新下载/安装，**但 `web/index.html`、`electron/main.js` 这些手写字节一旦被覆盖就永久丢失**。
→ 立即 `git init`，配 `.gitignore` 排除 `.venv/`、`model/`、`tools/`、`node_modules/`、`dist/`、`*.log`、`web/watch.json`。

#### 2. 代理服务暴露在 `0.0.0.0` 且完全无鉴权（`web/server.js:432`）
```js
server.listen(PORT, () => {...})   // 未指定 host → 绑定所有网卡
```
实测 `netstat`：`TCP 0.0.0.0:3210 LISTENING`。叠加 `Access-Control-Allow-Origin: *`（`server.js:131`），同一局域网内任何设备可：

| 接口 | 风险 |
|---|---|
| `POST /api/watch` | 把监听目录指向主机**任意路径** |
| `GET /api/watch/pending` | 扫描该目录并把命中的媒体文件登记进 `MEDIA` |
| `GET /media/<key>` | **下载主机上任意媒体文件**（跨目录读取） |
| `POST /api/transcribe` | `baseURL` 由客户端传入 → **SSRF**，请求体上限 200MB |
| 静态目录 | 代码与 `watch.json` 对外可读 |

→ 三处修改即可收敛：`server.listen(PORT, "127.0.0.1")`；CORS 去掉通配改为同源；`/api/watch` 的 `dir` 做白名单前缀校验 + 拒绝 `..`。

> 好消息：模型服务 `uvicorn.run(host="127.0.0.1")`（`moss_api_server.py:191`）只监听回环，这一侧是对的。

#### 3. 抖音截获会产出**被截断的视频文件且无任何提示**
`capture_debug.log` 里同一个 URL 连续 5 次导入，产物大小：

```
2.2MB → 9.8MB → 12.5MB → 13.2MB → 17.2MB
```

根因：`muxCaptured()`（`main.js:286`）只合并**已经缓冲过**的 CDP 分片，用户没播完就点导入，就拿不到完整视频，且前端只弹"截获完成"。
→ 至少要做：比对实际时长/分片数与预期，不一致时明确提示"视频不完整，请完整播放后再导入"；更彻底的做法是放弃"录制分片"路径，只走 `ffmpegDownload` 整轨下载。

---

### P1 — 影响稳定性与可交付性

#### 4. 原始媒体文件全量写进 IndexedDB
```js
// index.html:1168
mediaUrl: url, mediaBlob: file, ...
// index.html:1171
saveDoc(doc);   // 立即持久化（含原始媒体文件）
```
- 每导入一个 1 小时视频，就在浏览器存储里**再复制一份**（数百 MB ~ GB），且永不清理
- 启动时 `loadAllDocs()`（`:683`）一次性 `getAll()` 全量拉进内存，记录一多必然 OOM / 白屏
- `deleteRecord` 只删记录，不回收 blob URL

→ 改为：Electron 下只存**文件绝对路径**（走 `/media` 流式回传），浏览器模式下提供"仅保留转写文本，不保留原片"的选项。

#### 5. 打包配置不可用，产物无法分发
`package.json` 的 `build.files` 只有 `electron/**/*` 和 `web/**/*`，**没有 `extraResources`**：
- `server.js:57` 假定 `process.resourcesPath/tools` 存在 → 打包后找不到 ffmpeg / yt-dlp
- `main.js:31 getRoot()` 靠"从 exe 向上找 `.venv`"兜底 → `dist/win-unpacked/AI听记.exe` 只在源码目录旁边能跑
- `web/watch.json` 状态文件在 asar 内只读，写入静默失败

→ 现在的 `dist/win-unpacked` 是**本机开发产物**，不是可安装包。

#### 6. 转写链路无重试、无断点续传、无超时
- `SEG_SEC = 180`（`:1548`）串行请求，日志显示单段耗时 **20~110 秒**
- 1 小时视频 ≈ 20 段 ≈ 15~30 分钟；第 15 段失败 → `runRealTranscribe` 直接抛错，**前面 14 段白跑**
- `fetch("/api/transcribe")` 与代理侧 `fetch(url, ...)` 均无 timeout；前端无"中止"按钮

→ 加：每段重试 2 次 + 已成功段落缓存（按 `docId+segIndex` 存 IDB）+ 前端中止 + 代理侧 AbortController 超时。

#### 7. 单文件前端 1745 行，无构建 / 无 lint / 无测试
HTML + CSS + JS 全部内联在 `web/index.html`。`esc()` 定义了却几乎不用（见下条）。任何改动都是全文件 diff。

---

### P2 — 质量与合规

#### 8. XSS：大量 `innerHTML` 拼接未转义
```js
// index.html:872
function hl(kw,text){ if(!kw) return text; return text.split(kw).join("<mark>"+kw+"</mark>"); }
// index.html:863-869  renderList 直接插入 d.name / d.desc
// index.html:932      renderTranscript 直接插入 seg.text
```
yt-dlp 下载的视频标题、以及模型输出的转写文本都**不完全可控**，可以直接注入 HTML。本地应用危害有限，但配合"服务暴露在 0.0.0.0"这一条，攻击面被放大。
→ 统一走 `esc()`（已存在），`hl()` 改为先转义再高亮。

#### 9. 静默失败太多
`server.js`（`:34, 46, 82, 83, 351`）、`main.js`（大量 `catch(_){}`）里几十处空 catch。真出问题时日志里什么都没有，`moss_server.log` / `capture_debug.log` 是仅有的线索。

#### 10. 日志文件与调试产物污染工作区
- 根目录 `capture_debug.log`（10KB+，内含**完整的抖音 CDN 地址与签名 query 参数**，属于敏感信息）
- `model/moss_server.log`、`web/watch.json` 混在代码目录
→ 移入 `logs/` 并加 `.gitignore`；日志脱敏（至少截断 URL query）。

#### 11. 模型服务细节
- `_fake_progress`（`moss_api_server.py:61`）在模型加载期间**凭空递增**进度数字，是假进度
- `trust_remote_code=True`（加载本地模型，可接受，但需意识到供应链风险）
- 日志写脚本同目录（`moss_api_server.py:26`），若安装到 `Program Files` 会直接失败
- 无并发/队列限制，多个转写请求会同时打满显存

#### 12. 硬编码路径
`START.bat:18-19` 写死 `C:\Users\topol\.workbuddy\binaries\node\versions\22.22.2\node.exe`。换机器即失效。

#### 13. 重复实现
`extractUrl` 在 `server.js:264` 和 `index.html:1181` 各写了一份；下载进度状态机在 JS 主进程 / Node 代理 / 前端三处各有一套。

---

## 四、功能真实性核对

| README 声称 | 实际 | 依据 |
|---|---|---|
| 本地大模型真实转写 | ✅ 真实 | `moss_server.log` 有真实耗时与字符数，CUDA 推理 |
| 说话人分离 | ✅ 真实 | `[S01]` 标签解析 → 分色显示（`:1695 cleanSpeaker`） |
| 图文时间轴 / 关键帧 | ✅ 真实 | `captureFrames`（`:1313`）canvas 抽帧 + 灰度签名去重 |
| 任意时长视频分段转写 | ✅ 真实 | 3 分钟分段 + 时间戳偏移拼接 |
| **AI 纪要** | ⚠️ 本地启发式 | `renderMinutes`（`:956`）＝ 前 4 句 + 词频关键词，无 LLM |
| **AI 问答** | ⚠️ 关键词检索 | `aiAnswer`（`:1075`）＝ 中文 2~3 字分词 + 句子包含匹配 |
| **待办** | ❌ 未实现 | 全文件仅在模板文案里出现"待办"二字 |
| 实时录音转写 | ❌ 假实现 | `openRecord` 只跑计时器，`stopRec` 弹 toast 提示不支持 |
| 模板一键套用 | ❌ 假实现 | `useTpl`（`:1123`）只 `toast` + 打开录音弹窗 |

**结论：README 里"AI 纪要 / 待办 / 问答"的表述偏乐观**，实际是"真实转写 + 本地规则摘要 + 关键词检索"。建议在 README 明确区分，或接一个可选的 LLM 接口把这块坐实。

---

## 五、建议路线图

### 阶段一：止血（1 天内）
1. `git init` + `.gitignore`，立刻提交一份基线
2. `server.js` 改绑 `127.0.0.1`，去掉 CORS 通配，`/api/watch` 目录白名单
3. 统一 `innerHTML` 出口走 `esc()`，修掉 `hl()`
4. 把 `capture_debug.log` / `moss_server.log` 移出根目录并加 `.gitignore`

### 阶段二：补根基（1 周内）
5. IndexedDB 不再存媒体 Blob，改存路径/句柄
6. 转写加分段重试 + 断点续传 + 中止 + 超时
7. `package.json` 补 `extraResources`（`tools/`、`model/`、`electron/`），让打包产物真正可分发
8. 抖音截获：不完整时明确告警，逐步收敛到"整轨下载"单一路径
9. 拆分 `index.html`：至少把 JS 抽成独立 `.js`，配 ESLint

### 阶段三：长出能力（按需）
10. 纪要/待办/问答接可选 LLM（本地或云端），README 同步修正
11. 补最小测试：转写分段偏移、时间戳解析、路径遍历防护
12. 清理 `dist/`、`node_modules/` 的版本管理边界，补 CI（至少 lint + 语法检查）

---

## 需求收敛：AI带你看视频（2026-09-18）

最终目标已明确：

1. 手机粘贴链接，电脑上的 yt-dlp 下载视频并交给本机 MOSS GPU 转写；手机无需内置浏览器，可直接播放下载结果
2. 家里通过局域网访问，外出通过 Tailscale 等私网访问；不直接裸暴露公网
3. 正式名称：**AI带你看视频**

已落地：
- `START-LAN.bat`：局域网 / Tailscale 启动入口，要求 `AI_TINGJI_TOKEN`
- PWA 手机窄屏布局：列表、导入链接、详情播放器、转写内容、设置弹窗均适配 `max-width: 768px`
- 手机非 Electron 链接下载：抖音不再因没有内置浏览器直接 501，而是回退到 yt-dlp + cookies.txt / 浏览器 Cookie
- `ALLOWED_ORIGINS` + 同源 Host 校验，避免恢复 CORS `*`
- 页面可以无令牌打开设置页，API 与媒体接口仍强制令牌
- 全部 UI / PWA / Electron loading / 打包产物已改名为「AI带你看视频」

已验证：
- `npm test`：16 项通过，0 失败
- `npm run dist`：成功生成 `dist/win-unpacked/AI带你看视频.exe`
- 移动 Origin + Token → 200；无令牌 API → 401；页面 → 200

尚未完成：公网 HTTPS 反向代理（当前建议用 Tailscale），以及需要真实手机浏览器进行的视觉与触控验收。

## Android App 第一阶段（2026-09-18）

已新增 `mobile/` Capacitor Android 工程：

- 正式 App 名称：AI带你看视频
- 包名：`com.local.ai.take.you.to.watch.videos`
- 原生依赖：`@capacitor/filesystem` + `@capacitor/preferences`
- 视频缓存：Android App 使用 App 私有 `videos/` 目录，不依赖 IndexedDB
- 缓存管理：设置中支持删除当前缓存、清理全部缓存；保留转写文本和关键帧，不影响电脑端视频库
- 桌面/PWA：继续安全回退到 IndexedDB

已验证 `cap add android`、`cap copy android`、`cap sync android` 成功；`npm test` 16/16 通过。
当前本机没有 Java/JAVA_HOME、Android SDK、adb，因此只生成了可构建源码工程，尚未生成 APK。安装 Android Studio/JDK 后执行：

```bash
cd mobile
npm install
npx cap sync android
android\\gradlew.bat assembleDebug
```


> 重要：`START-LAN.bat` 会将 Web 服务绑定到 `0.0.0.0`，仅用于家庭局域网 / Tailscale 私网。
> 必须设置 `AI_TINGJI_TOKEN`；不要在路由器上直接映射 3210 到公网。

---

## 五点五、手机端可行性评估（④）

**结论：能做，但不该做成"手机本地跑大模型"。**

### 现状约束
- 转写核心是 Python + transformers + torch（CUDA），手机跑不了这套
- 前端是纯 HTML/CSS/JS，已具备 PWA（`manifest.json` + `sw.js`）
- ~~转写流程是前端串行循环，手机切后台页面即被冻结~~ → **已解决**：`e8b2070` 起转写搬到服务端任务队列，
  前端只负责上传与轮询，切页面 / 最小化 / 息屏都不会中断（桌面上同样受益）

### 三条路线

| 路线 | 周期 | 说明 |
|---|---|---|
| **A. 瘦客户端 PWA**（推荐） | 1~2 周 | 手机浏览器打开桌面机服务并装到主屏；只做"提交 + 看结果" |
| B. Capacitor 原生壳 | 2~4 周 | 绕开 iOS Safari 限制，可接系统分享菜单（抖音直接分享到本 App） |
| C. 手机端真离线推理 | 3 个月+ | **不建议**，见下 |

**路线 C 为什么不划算**：MOSS-Transcribe-Diarize 是 transformers 自定义模型（音频编码器 + 0.9B LLM），要端侧跑得先转 ONNX/MNN/GGUF，说话人分离部分还要单独移植；量化后 600MB~1GB，内存、发热、耗电都撑不住长音频。折中方案是 `transformers.js` + Whisper-tiny 做短音频，但**没有说话人分离**——而这恰是本项目的卖点之一。

### 路线 A 的前置条件（与已完成的工作相关）
1. **P1-4 必须先做** —— 手机存储/配额远小于桌面，媒体不落 IndexedDB 是硬前提（已完成 ✅）
2. **暴露方式不能靠直接开 0.0.0.0** —— 与 P0-2 的安全修复冲突。建议 Tailscale / ZeroTier 组网（最省事，无需公网），或 Cloudflare Tunnel / frp + HTTPS；并配合已实现的 `AI_TINGJI_TOKEN`（已完成 ✅）
3. **SW 要求 HTTPS** —— localhost 例外，真机访问必须 HTTPS
4. **UI 响应式改造** —— 现有 1440px 三栏布局要改成单栏，工作量中等（**剩余主要工作**）
5. **转写改服务端异步** —— 已完成 ✅

**剩余工作量**：主要就是第 3、4 两项（HTTPS 通路 + 响应式布局），服务端地基已经打好了。
建议先做 A 把"手机能提交、能看结果"跑通，再视需求决定是否上 B。

---

## 六、审查动作备忘

- 只读探测：`GET /api/watch/config` 正常返回，`GET /` 返回 200，服务健康
- 语法检查：`server.js` / `main.js` / `preload.js` / `gen-icons.js` / `sw.js` 全部 `node --check` 通过
- 未做的动作：未启动/停止任何服务，未修改任何业务代码，未删除任何文件
