# AI带你看视频 · 本地模型视频转写 App

> ⚠️ **历史文档，已停止维护**：本文写于早期版本，其中 `START-AI-TINGJI.bat`、根目录 `node server.js`、
> 「默认硅基流动」「8 分钟分段」等描述与当前代码不一致（当前为 `START.bat` / `web/server.js`、
> 默认本地 MOSS、180 秒分段）。请以仓库根目录 [`README.md`](../README.md) 为唯一事实来源。

> 基于浏览器 + Node 的零依赖音视频转写应用。导入任意音视频，AI 真实转写 + 关键帧截图自动生成图文时间轴，纪要 / 待办 / 问答一体化。

---

## 项目简介

本项目「AI带你看视频」模拟并扩展了钉钉 AI 听记的核心功能：

- **AI 真实转写**：支持任意时长视频（浏览器本地提取音轨 → 16kHz 压缩 → 8 分钟分段 → 拼接）
- **图文时间轴**：视频自动抓取关键帧，转写页与纪要页按时间轴穿插「截图 + 文字」
- **可安装为桌面 App**：浏览器「安装应用」后获得独立窗口、桌面图标、任务栏入口
- **零依赖**：服务器端仅需 Node.js 18+，前端纯 HTML/CSS/JS，不依赖任何 npm 包

---

## 快速开始

### 方法一：双击启动（推荐）

1. 解压源码包到任意目录
2. 双击 `START-AI-TINGJI.bat`
3. 浏览器自动打开 `http://localhost:3210`

启动器会自动：

- 查找 Node（PATH 优先，其次退回到 WorkBuddy 自带的 Node）
- 后台启动本地代理服务器
- 自动打开浏览器到应用首页

### 方法二：手动启动（命令行）

```bash
cd <解压目录>
node server.js
```

然后浏览器访问 `http://localhost:3210`。

> 需要 Node.js 18+。未安装请到 https://nodejs.org 下载。

---

## 安装为桌面应用

应用实现了 PWA（渐进式 Web 应用），可「安装」到 Windows / Mac：

1. 在浏览器中打开应用（推荐使用 Edge 或 Chrome）
2. 地址栏右侧会出现「安装应用」图标（⊕ 或电脑图标）
3. 点击安装 → 一路确认

安装后：

- 桌面 / 开始菜单出现「AI带你看视频」图标
- 双击图标直接打开独立窗口（无地址栏、无标签栏）
- 体验与原生 App 几乎一致

> 注意：PWA 图标启动时不会自动启动本地服务器，须先双击 `START-AI-TINGJI.bat` 跑服务。

---

## 配置 AI 转写（真实转写）

默认配置为硅基流动的 SenseVoiceSmall（中文效果好、免费、国内直连），其他接口亦可。

### 步骤

1. 打开应用 → 点击右上角 ⚙
2. 填入三项：
   - **接口地址（Base URL）**：默认 `https://api.siliconflow.cn/v1`
   - **API Key**：你的服务密钥
   - **模型**：默认 `FunAudioLLM/SenseVoiceSmall`
3. 保存（齿轮变绿 = 已配置）

### 推荐服务

| 服务 | 优势 | 备注 |
|------|------|------|
| **硅基流动** | 入门免费、国内直连、注册即送额度 | 默认推荐 |
| OpenAI | whisper-1 / gpt-4o-transcribe | 需海外访问 |
| **MOSS-Transcribe-Diarize（本地）** | 说话人分离 + 时间戳，本地运行 | 见下方专章 |
| 自建 whisper.cpp / faster-whisper | 完全本地、无 Key | 部署 OpenAI 兼容端点 |

任何实现「`/v1/audio/transcriptions` OpenAI 兼容协议」的服务都可填入。

### 接入 MOSS-Transcribe-Diarize（本地说话人分离）

[MOSS-Transcribe-Diarize](https://github.com/OpenMOSS/MOSS-Transcribe-Diarize) 是开源 0.9B 端到端音频理解模型：**一次推理同时完成转写 + 说话人分离 + 时间戳**（输出 `[S01]`/`[S02]` 标签），支持 50+ 语言，中文会议场景表现优秀（INTERSPEECH 2026 MLC-SLM Challenge 第一名）。它提供 OpenAI 兼容接口，可直接接入本应用。

**部署（Windows 原生，需 NVIDIA GPU，8GB 显存可跑 0.9B）**：

```bash
# 1. 安装 Python 3.12 + uv（https://docs.astral.sh/uv/）

# 2. 准备部署目录
git clone https://github.com/OpenMOSS/MOSS-Transcribe-Diarize.git
uv venv --python 3.12 .venv
uv pip install -e "./MOSS-Transcribe-Diarize[torch-runtime]" --torch-backend=auto
# （国内建议加 --index-url https://mirrors.aliyun.com/pypi/simple/）
uv pip install modelscope

# 3. 从 ModelScope 下载模型（国内直连，约 2GB；HuggingFace 直连国内不稳）
python -c "from modelscope import snapshot_download; snapshot_download('OpenMOSS/MOSS-Transcribe-Diarize', local_dir='./moss-model')"

# 4. 启动服务（首次加载约 20 秒）
python moss_api_server.py --port 8000
```

**接入配置**（AI带你看视频右上角 ⚙）：

| 字段 | 值 |
|------|-----|
| 接口地址 | `http://127.0.0.1:8000/v1` |
| API Key | 任意字符串（本地不校验） |
| 模型 | `./moss-model`（或任意字符串） |

接入后自动获得**说话人分离**：转写按说话人着色（说话人1/2/3…，8 色调色板循环），顶部时间轴也按说话人分色显示。

> 实测（RTX 4060 8GB）：0.9B 模型加载占用 1.7GB 显存，中文会议语音转写准确率高，带 `[S01]` 说话人标签与秒级时间戳。长音频建议 `--max-tokens 16384`。

### 如何获取硅基流动 Key

1. https://siliconflow.cn 注册
2. 实名认证后送大量免费额度
3. 控制台 → API Keys → 新建 → 复制 `sk-...`

---

## 功能清单

### 听记列表主页
- 发起录音 / 导入文件 / 模板选择
- 搜索 + 筛选（全部 / 我创建的 / 与我分享）
- 文件标签（AI带你看视频 / 上传文件 / 钉钉直播）

### 听记详情页
- 视频播放器（视频文件显示画面，音频走声波 UI）
- 三大 Tab：
  - **转写**：点击句子跳转视频 / 搜索高亮
  - **AI 纪要**：摘要 + 全文统计 + 关键词云 + 图文纪要
  - **待办**：关键词提取 / 内置示例
- 右侧 AI 问答面板（本地检索）
- 顶部操作：分享 / 导出 / 面对面翻译

### 转写特性
- 任意格式视频（mp4 / mov / mkv / webm 等）
- 自动提取音轨并压缩为 16kHz 单声道
- 自动按 8 分钟切段（每段约 14.7MB，稳过 25MB 接口限制）
- 时间戳自动拼接偏移

### 图文转写
- 视频自动抓取 4-36 个关键帧（自适应间隔）
- 转写页：帧卡片按时间穿插，点击跳转
- AI 纪要页：左侧真实关键帧 + 右侧该时段文字摘要

### 演示模式
- 未配置 Key 时也可使用：导入视频得到真实帧 + 演示文字
- 完整界面交互可用于产品演示

---

## 源码结构

```
ai-tingji-app/
├── index.html              # 主应用（HTML + CSS + JS 单文件）
├── server.js               # 零依赖 Node 代理服务器
├── manifest.json           # PWA 清单
├── sw.js                   # Service Worker
├── gen-icons.js            # 应用图标生成脚本（手写 PNG 编码）
├── icons/
│   ├── icon-192.png        # 192×192 应用图标
│   └── icon-512.png        # 512×512 应用图标（maskable）
├── moss_api_server.py      # MOSS 本地模型 OpenAI 兼容服务（可选，说话人分离）
├── START-AI-TINGJI.bat     # Windows 一键启动器
└── README.md               # 本文件
```

| 文件 | 说明 |
|------|------|
| `index.html` | 单文件应用，包含 UI 与所有交互逻辑 |
| `server.js` | 静态托管 + 转发 `/api/transcribe` 到任意 OpenAI 兼容 ASR 端点 |
| `moss_api_server.py` | 本地部署 MOSS 转写+说话人分离模型的 OpenAI 兼容服务（FastAPI） |
| `gen-icons.js` | 用 Node `zlib` 手写 PNG 编码器生成图标，零依赖 |
| `sw.js` | 网络优先、离线回退缓存核心资源 |
| `manifest.json` | PWA 元信息（名称、图标、主题色、启动方式） |

> **核心代码量**：约 900 行 HTML + 150 行 server.js + 90 行 gen-icons.js

---

## 技术说明

### 音轨提取（Web Audio API）

```js
const audioBuf = await ctx.decodeAudioData(file.arrayBuffer());
const mono = await new OfflineAudioContext(1, dur*16000, 16000)
  .startRendering();
```

### 关键帧抓取

```js
video.currentTime = t;
video.onseeked = () => {
  canvas.drawImage(video, 0, 0, w, h);
  frames.push({ t, src: canvas.toDataURL('image/jpeg', 0.72) });
};
```

### 代理转发

```js
const fd = new FormData();
fd.append('file', blob, filename);
fd.append('model', model);
fd.append('response_format', 'verbose_json');
await fetch(cfg.baseURL + '/audio/transcriptions', {
  headers: { 'Authorization': 'Bearer ' + cfg.apiKey },
  body: fd,
});
```

### 设计权衡

- **不用 `captureStream` + 快放**：会变声毁转写
- **不用 `MediaRecorder` 离线录音**：浏览器未支持
- **16kHz 单声道 WAV**：体积最小且通用
- **8 分钟分段**：稳过 25MB 接口限制
- **重复 stripper**：WAV 编码器手写 44 字节头 + Int16LE

---

## 常见问题

### Q: 启动器找不到 Node 怎么办？

A: 需手动安装 Node.js 18+：https://nodejs.org。安装后重启电脑再双击启动器。

### Q: 端口 3210 被占用？

A: 启动器会自动检测端口并在已运行时直接打开浏览器。如需更换端口：编辑 `server.js` 顶部的 `PORT = 3210` 改为其他端口。

### Q: 配置了 Key 但转写失败？

1. 浏览器开发者工具 → Console 查看错误
2. 大多数接口限制单文件 25MB（视频已自动提取+切段规避）
3. 检查 Key 余额（控制台）
4. 验证 baseURL：`curl https://api.siliconflow.cn/v1/models` 应能返回

### Q: 视频太长导致内存不足？

- 1 小时视频全量 `decodeAudioData` 约 1.4GB 内存（48kHz 双声道）
- 浏览器对单标签页内存有限制（Chrome 通常 2-4GB）
- 超过 2 小时视频建议先用视频编辑器提取音频，或本地压缩后导入

### Q: 关键帧抓取失败？

通常是因为该视频的编码格式不被浏览器解码（罕见）。回退方案：仍可获得纯文字转写。

### Q: 能导出为 Word / PDF 吗？

`分享 / 导出` 按钮当前为占位（提示）。如果你需要这个功能，可继续开发。

---

## 许可证

MIT

---

## 致谢

- 钉钉 AI 听记（产品原型参照）
- 硅基流动（默认 ASR 服务）
- Web Audio API / Canvas / Service Worker 等浏览器原生能力
