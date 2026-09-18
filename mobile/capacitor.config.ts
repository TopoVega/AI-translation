import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.local.ai.take.you.to.watch.videos',
  appName: 'AI带你看视频',
  webDir: '../web',
  bundledWebRuntime: false,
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
