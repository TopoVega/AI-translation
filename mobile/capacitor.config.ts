import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.local.ai.take.you.to.watch.videos',
  appName: 'AI带你看视频',
  webDir: '../web',
  bundledWebRuntime: false,
  /* 页面以 http 承载：否则 https://localhost 页面请求 http://192.168.x.x:3210 会被 WebView 按混合内容拦截 */
  server: {
    androidScheme: 'http',
    cleartext: true,
    /* 移动端专属界面（底部导航 + 全屏视图），桌面版 index.html 不再进手机 */
    url: 'http://localhost/mobile.html'
  },
  plugins: {
    SplashScreen: {
      launchAutoHide: true,
      backgroundColor: '#f0f2f5',
      showSpinner: false
    },
    Filesystem: {
      appendWarning: false
    }
  }
};

export default config;
