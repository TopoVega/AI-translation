# tools/ · 外部二进制

本目录的可执行文件体积较大（约 220MB），**不纳入 git 版本控制**。克隆仓库后需按下面的方式补齐。

| 文件 | 用途 | 获取方式 |
|---|---|---|
| `ffmpeg.exe` | 音视频转码、流合并、m3u8 拉流 | https://www.gyan.dev/ffmpeg/builds/ （选 `ffmpeg-release-essentials.zip`，解压后取 `bin/ffmpeg.exe`） |
| `ffprobe.exe` | 探测媒体元信息 | 同上 zip 包内 `bin/ffprobe.exe` |
| `yt-dlp.exe` | 在线视频链接解析与下载 | https://github.com/yt-dlp/yt-dlp/releases （取 `yt-dlp.exe`） |

三个文件直接放在本目录（`tools/`）下即可，程序启动时会按以下顺序查找：

1. `process.resourcesPath/tools`（Electron 打包后）
2. 项目根目录下的 `tools/`（开发模式）

放好后，启动日志会打印「工具目录：...」，若该路径不存在 `yt-dlp.exe`，网页端的链接导入功能会提示未找到工具。

> 说明：这些是第三方 GPL / Unlicense 许可的可执行文件，随仓库分发会有许可与体积问题，因此改为按需下载。
