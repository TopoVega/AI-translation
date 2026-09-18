# AI带你看视频

> 手机或电脑粘贴视频链接 → 由这台电脑下载视频 → 本机 MOSS 大模型真实转写 → 手机直接观看与查看结果。
> 电脑是唯一的模型主机，手机不安装 Python、模型或 CUDA，只作为远程客户端使用。

---

## 一键启动

双击 **`START.bat`**：

1. 自动杀掉旧的残留进程
2. 重新启动本地大模型服务（端口 8000）+ Web 服务（端口 3210）
3. 等待模型加载（约 20-40 秒）
4. 自动打开电脑浏览器 `http://localhost:3210`

> 每次使用双击一次即可，从根源避免服务长时间运行后「假死」。

### 手机访问

先在电脑命令行设置访问令牌，再双击 `START-LAN.bat`：

```bat
set AI_TINGJI_TOKEN=请替换为随机长字符串
```

然后：

- 家庭局域网：手机打开 `http://电脑局域网IP:3210`
- 外出访问：推荐电脑和手机安装 Tailscale，手机打开 `http://电脑TailscaleIP:3210`
- 首次打开后进入「设置」，填入同一个「代理访问令牌」
- 手机点击「从链接导入」，粘贴视频链接；电脑负责 yt-dlp 下载、MOSS GPU 转写，手机直接播放结果

**不要把 3210 端口直接映射到公网。** 互联网访问请使用 Tailscale；若必须公网部署，需要 HTTPS 反向代理、固定 `ALLOWED_ORIGINS` 和 `AI_TINGJI_TOKEN`。

---

## 首次配置（只需一次）

浏览器打开后 → 右上角 **⚙** 设置：

| 字段 | 值 |
|------|-----|
| 接口地址 | `http://127.0.0.1:8000/v1` |
| API Key | 留空（本地服务不校验） |
| 模型 | 留空或随便填 |

保存后齿轮变绿 = 配置成功。之后导入音视频即走**本地真实转写**（含说话人分离）。

---

## 功能清单

- **真实转写**：本地 MOSS 大模型（909M 参数，RTX 4060 8GB 实测占用 1.7GB 显存）
- **说话人分离**：自动标注 `说话人1/2/3…` 并分色显示
- **图文时间轴**：视频自动抓取关键帧，转写页 + 纪要页按时间轴穿插截图
- **任意时长视频**：电脑提取音轨 → 16kHz 压缩 → 服务端分段转写 → 时间戳拼接
- **手机链接导入**：手机不需要内置浏览器，由电脑上的 yt-dlp 下载后自动转写
- **服务端任务队列**：手机切后台、息屏或离开页面，电脑仍继续转写
- **电脑与手机播放**：下载媒体保留在电脑临时目录，手机通过受保护的 `/media/` 流式播放
- **AI 纪要 / 待办 / 问答**：基于真实转写文本生成
- 可安装为桌面或手机 PWA（浏览器地址栏「安装」图标）

---

## 目录结构

```
AI translation/
├── START.bat               # 一键重启式启动器（双击这个）
├── web/                    # Web 应用（前端 + Node 代理）
│   ├── index.html          #   单文件前端
│   ├── server.js           #   本地代理（3210 → 8000）
│   ├── manifest.json / sw.js / icons/   # PWA 资源
│   └── gen-icons.js
├── model/                  # 大模型
│   ├── moss_model/         #   模型权重（1.79GB）
│   ├── MOSS-Transcribe-Diarize/   #   模型源码
│   └── moss_api_server.py  #   OpenAI 兼容服务（8000）
└── .venv/                  # Python 虚拟环境（torch + transformers，约 5GB）
```

---

## 常见问题

**Q: 双击 START.bat 后浏览器空白/打不开？**
A: 模型加载需要 20-40 秒，窗口会显示进度，稍等。若超过 75 秒仍未弹出，检查任务栏的「MOSS Model Server」窗口是否有报错。

**Q: 转写报「未识别到语音内容」？**
A: 视频里确实没有语音（如游戏画面、纯音乐）。换一个有人说话的视频。

**Q: 转写接口 500 报错？**
A: 查看 `model/moss_server.log`，或重新双击 START.bat 重启服务。

**Q: 想用云端转写（硅基流动 / OpenAI）？**
A: 设置里把「接口地址」改成云端地址并填 API Key 即可，本地大模型和云端可随时切换。

---

## 技术说明

- 模型：OpenMOSS 团队 MOSS-Transcribe-Diarize 0.9B（INTERSPEECH 2026 MLC-SLM Challenge 第一名，50+ 语言）
- 框架：transformers 5.x + PyTorch 2.13 (CUDA 13) + FastAPI + uvicorn
- 前端：纯 HTML/CSS/JS，零 npm 依赖；代理：Node 原生 http，零依赖
- 转写格式：`[时间戳][说话人标签]内容`，OpenAI 兼容 `/v1/audio/transcriptions`

---

## 从零重建（克隆仓库后）

仓库里**不包含**大体积依赖，克隆后需补齐以下三样：

| 依赖 | 体积 | 说明 |
|------|------|------|
| `.venv/` | 约 5GB | `python -m venv .venv` → `.venv\Scripts\pip install -r requirements.txt` |
| `model/moss-model/` | 1.8GB | 模型权重，从 ModelScope 下载 `OpenMOSS/MOSS-Transcribe-Diarize` 后放到该目录 |
| `model/MOSS-Transcribe-Diarize/` | — | 上游源码，自带 `.git`，不要提交进本仓库：<br>`git clone https://github.com/OpenMOSS/MOSS-Transcribe-Diarize.git model/MOSS-Transcribe-Diarize`<br>（已验证可用提交：`f864bf3`），随后 `pip install -e model/MOSS-Transcribe-Diarize` |
| `tools/*.exe` | 220MB | ffmpeg / ffprobe / yt-dlp，见 [`tools/README.md`](tools/README.md) |
