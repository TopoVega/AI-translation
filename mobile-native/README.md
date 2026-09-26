# AI带你看视频 · Android 原生 App（v3.0）

**这不是网页套壳**：`mobile-native/` 是一个纯 Kotlin + Jetpack Compose 的原生 Android 工程，与 `mobile/`（Capacitor WebView 版）并行存在。v3.0 起日常使用请安装本工程产出的 APK。

## 为什么重写

Capacitor 版（v1.x~v2.1）本质是「电脑网页打包进 WebView」，存在 WebView 加载失败（net::ERR_FAILED）、触控手感差、内存占用高等固有问题。原生版直接用 Kotlin 实现界面与网络，电脑端 HTTP API 不变，两端解耦更干净。

## 架构

```
mobile-native/app/src/main/java/.../
├── App.kt               Application：初始化 Prefs/Api/Store，恢复未完成任务轮询
├── MainActivity.kt      Compose 导航（记录/缓存/设置 + 详情）、系统分享接收（抖音→本App）
├── data/
│   ├── Models.kt        Record/Segment 数据模型 + JSON 持久化
│   ├── Prefs.kt         SharedPreferences：电脑地址、令牌、Tailscale 地址、连接日志
│   └── Store.kt         记录仓库：StateFlow + 下载/转写流水线 + 中央任务轮询 + 本地缓存
├── net/
│   └── Api.kt           OkHttp：/api/download、/api/jobs/*、/media 流式、令牌拦截器、
│                        网段自动发现（/24 并发探测 /api/lan/info）、扫码载荷解析
├── media/
│   └── Frames.kt        MediaMetadataRetriever 抽关键帧、缩略图降采样、ZXing 识二维码
└── ui/
    ├── Theme.kt         品牌蓝 Material3 主题（固定配色，不随厂商动态色）
    ├── TextUtils.kt     转写分行/说话人分色/关键词/本地问答（与桌面版同算法）
    ├── HomeScreen.kt    记录列表：缩略图卡片 + 状态徽章 + 搜索 + 连接状态胶囊
    ├── ImportSheet.kt   底部弹层导入：分享文案自动抠链接、Cookie 来源
    ├── DetailScreen.kt  详情：ExoPlayer 播放（本地优先/流式回退）+ 转写高亮跟随 +
    │                    关键帧廊 + AI纪要 + AI问答 + 中止/重试
    ├── CacheScreen.kt   缓存管理：占用统计、逐条删除、一键清理
    └── SettingsScreen.kt 设置：自动发现/扫码配对/手动地址 + 令牌 + 连接日志
```

## 与电脑端的接口（同桌面网页，无新增服务端改动）

| 接口 | 用途 |
|---|---|
| `GET /api/lan/info` | 自动发现与识别（`app == "ai-tingji-video"`）、取 Tailscale 地址 |
| `POST /api/download` + `GET /api/download/status` | 电脑 yt-dlp 下载，轮询进度 |
| `POST /api/jobs/transcribe`（`media: "/media/<key>"`） | **直接转写电脑上已下载的文件**——比 Capacitor 版少两次视频传输 |
| `GET /api/jobs/status` / `POST /api/jobs/cancel` | 转写进度与中止 |
| `GET /media/<key>?token=` | 流式播放 / 缓存到手机 |

鉴权沿用服务端信任模型：本机免令牌、私有网段免令牌、公网必须令牌。

## 相比 Capacitor 版的原生能力

- **系统分享接收**：在抖音点「分享 → AI带你看视频」，自动带出链接并打开导入弹层
- **ExoPlayer 原生播放**：硬解、后台手势、进度条拖动都是系统级体验；未缓存时直接流式播放电脑上的视频
- **转写联动**：播放中当前句高亮并自动滚动，点击任意句子跳转播放
- **本地关键帧**：缓存视频时用 MediaMetadataRetriever 抽帧存 `filesDir/frames/`
- **中央任务轮询**：App 被杀重启后自动恢复所有进行中任务的进度显示（任务本体在电脑上继续跑）
- **扫码配对**：从相册选照片（系统相机拍照），ZXing 本地解码 `aitj://` 配对码，无需相机权限

## 构建

```bash
cd mobile-native
export JAVA_HOME=C:\Program Files\Microsoft\jdk-21.0.12.101-hotspot
gradlew.bat assembleDebug --no-daemon
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

依赖：AGP 8.7.2 / Kotlin 1.9.24 / Compose BOM 2024.05 / Media3 1.3.1 / OkHttp 4.12 / Gson / ZXing core。Gradle wrapper 复用 8.11.1（腾讯镜像），仓库走阿里云镜像。

## 版本关系

| 版本 | 工程 | 状态 |
|---|---|---|
| v3.0 | `mobile-native/`（Kotlin 原生） | **当前，推荐** |
| v2.1 | `mobile/`（Capacitor + mobile.html） | 保留但不再是主线；web 层三件套仍在 `web/mobile.*` 供 PWA 使用 |
| ≤v2.0 | `mobile/`（Capacitor + 桌面页套壳） | 已淘汰 |
