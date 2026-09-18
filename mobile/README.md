# AI带你看视频 Android App

## 产品定位

Android App 不运行 MOSS 模型。电脑继续负责 yt-dlp 下载、ffmpeg 处理和 MOSS GPU 转写；手机负责粘贴链接、查看任务、下载视频、播放视频和删除缓存。

## 本地视频缓存

- Android 使用 Capacitor Filesystem，视频保存到 App 私有数据目录的 `videos/` 下。
- 每条记录在 Preferences 中保存缓存索引、大小、类型和时间。
- 删除当前缓存或清理全部缓存只影响手机副本，不删除电脑端视频与转写结果。
- 桌面浏览器仍回退到 IndexedDB，不影响现有桌面功能。

## 当前工程状态

已完成：

- `package.json`：Capacitor Android / Filesystem / Preferences 依赖与脚本
- `capacitor.config.ts`：正式 App 名称和包名
- `../web/mobile-cache.js`：原生文件缓存桥，桌面端安全降级
- `../web/app.js`：缓存读写、单条删除、全部清理统一走原生桥
- `../web/index.html`：设置页显示缓存占用，支持删除当前/全部缓存

构建前提：安装 Android Studio、Android SDK、JDK 17+，然后在本目录执行：

```bash
npm install
npx cap add android
npm run build
npx cap open android
```

如果只使用现有电脑开发环境，当前尚未检测到 Java / adb / Gradle，因此暂时不能在这里直接生成 APK；源码工程与 Web 缓存层已先完成。
