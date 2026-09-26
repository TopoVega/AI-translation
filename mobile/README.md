# AI带你看视频 · Android App

## 产品定位

Android App 不运行 MOSS 模型。电脑继续负责 yt-dlp 下载、ffmpeg 处理和 MOSS GPU 转写；手机负责粘贴链接、查看任务、下载视频、播放视频和删除缓存。

## 移动端专属 UI（v2.1 起）

App 不再套用桌面网页，而是加载独立入口 `web/mobile.html`（配 `mobile.css` + `mobile-app.js`）：

- 底部导航：记录 / 缓存 / 设置；右下角 FAB 粘贴链接（底部弹窗）
- 详情页全屏：原生 `<video>` 播放器 + 吸顶分段标签（转写 / AI纪要 / AI问答），说话人分色、点击转写块跳转播放
- 卡片式记录列表：关键帧缩略图、转写状态徽章（排队/进度条/失败/完成）
- 缓存管理独立成页：占用统计、逐条删除、一键清理
- hash 路由（#/home #/detail…），安卓返回手势可直接用
- 中央任务轮询：App 重启后自动恢复"转写中"记录的进度并收结果（服务端任务还在跑时）
- 桌面版 `index.html` 保留原样；手机浏览器 / PWA 窄屏触摸访问会自动跳转到 mobile.html（移动端设置里可切回桌面版）

数据与桌面版完全互通：同一个 IndexedDB（ai-translation-db）、同一套后端 API、同一个原生缓存桥（mobile-cache.js）。

## 手机怎么连电脑

### 全自动，两边都不用填任何东西

**电脑端**：启动 `AI带你看视频.exe` 即可（自动监听 `0.0.0.0:3210`，令牌自动生成并永久保存；电脑本机访问免令牌；设置页「手机连接」卡片显示地址，可一键复制）。

**手机端**：打开 App **自动寻找电脑**：
1. 先试上次连过的地址（秒连）
2. 出门时自动试记住的 Tailscale 地址（100.x）
3. 都不通则扫描当前 Wi-Fi 网段（约 5-10 秒），找到即连
4. 连上后 toast 提示「已自动连接电脑 http://…」

只有全都找不到才弹设置页（有「自动寻找电脑」按钮 + 手动地址兜底）。

### 信任模型（免令牌的范围）

| 来源 | 鉴权 |
|---|---|
| 电脑本机 | 免令牌 |
| 家庭 Wi-Fi / 局域网（192.168.x、10.x、172.16-31.x） | 免令牌 —— 连进即用 |
| Tailscale 组网（100.64-127.x） | 免令牌 —— 连进即用 |
| 公网 | 必须携带令牌（防扫描滥用） |

### 出门在外（Tailscale，免费）

1. 电脑：安装 Tailscale 并登录（开始菜单 → Tailscale → Log in，浏览器里完成）
2. 手机：Play 商店或 https://tailscale.com/download 装 Tailscale App，登录**同一账号**，保持开启
3. 在家时 App 首次自动连上电脑的瞬间，会顺手记住电脑的 Tailscale 地址——**出门后 App 自动切换走 Tailscale，无感**
4. 任何网络（4G/公司 Wi-Fi）都能访问家里的电脑，流量端到端加密，无需公网端口映射

注意：v1.3+ APK 支持自动发现，请勿使用更早版本。

## 本地视频缓存

- Android 使用 Capacitor Filesystem，视频保存到 App 私有数据目录的 `videos/` 下。
- 每条记录在 Preferences 中保存缓存索引、大小、类型和时间。
- 删除当前缓存或清理全部缓存只影响手机副本，不删除电脑端视频与转写结果。
- 桌面浏览器仍回退到 IndexedDB，不影响现有桌面功能。

## 构建方法

前置（本机已装好）：

- Android SDK：`C:\Users\<user>\AppData\Local\Android\Sdk`（build-tools 35.0.0、platform-tools、platforms）
- JDK 21：`C:\Program Files\Microsoft\jdk-21.0.12.101-hotspot`
- Gradle 8.11.1（wrapper 自动下载，走腾讯镜像）
- 注意：系统 JAVA_HOME 若指向 Android Studio 的 JBR 25 会导致 Gradle 报「Unsupported class file major version 69」，构建前需指向 JDK 21

```bash
cd mobile
npm install            # 首次
npx cap sync android   # web/ 前端有改动后重新同步
cd android
set JAVA_HOME=C:\Program Files\Microsoft\jdk-21.0.12.101-hotspot
gradlew.bat assembleDebug --no-daemon
```

产物：`android/app/build/outputs/apk/debug/app-debug.apk`

## 工程结构

- `../web/mobile.html|mobile.css|mobile-app.js`：移动端专属界面（App 入口，`capacitor.config.ts` 的 `server.url` 指向它）
- `../web/`：桌面版前端（index.html + app.js）与共享库（jsQR / qrcode-generator / mobile-cache.js）
- `../web/mobile-cache.js`：原生文件缓存桥，桌面端安全降级
- `capacitor.config.ts`：App 名「AI带你看视频」，包名 `com.local.ai.take.you.to.watch.videos`；`server.androidScheme` 是生命线，`server.url` 指定移动端入口
- `android/`：Capacitor Android 工程（manifest 已开启 `usesCleartextTraffic` 以支持局域网 http 访问）
- 产物 APK：`AI带你看视频-v2.1-mobile-ui.apk`（v2.0 及更早版本为旧桌面套壳 UI，已被取代）
