/* AI带你看视频 · Android 本地视频缓存桥
 * 原则：Android App 使用 Capacitor Filesystem 保存视频；桌面/PWA 继续使用 IndexedDB。
 * 这个文件不直接 import Capacitor，避免桌面浏览器加载时报错。 */
(function () {
  "use strict";
  const root = window.Capacitor;
  const plugins = root && root.Plugins;
  const fs = plugins && plugins.Filesystem;
  const prefs = plugins && plugins.Preferences;
  const native = !!(root && root.isNativePlatform && root.isNativePlatform() && fs);
  const DIR = "videos";
  const META_KEY = "ai-video-cache-index";

  function pathFor(id) { return DIR + "/" + String(id) + ".bin"; }
  function toBase64(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || "").split(",")[1] || "");
      r.onerror = () => reject(new Error("读取视频缓存失败"));
      r.readAsDataURL(blob);
    });
  }
  function fromBase64(value, type) {
    const raw = atob(value || "");
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return new Blob([bytes], { type: type || "video/mp4" });
  }
  async function getIndex() {
    if (!prefs) return {};
    try {
      const r = await prefs.get({ key: META_KEY });
      return r.value ? JSON.parse(r.value) : {};
    } catch (e) { return {}; }
  }
  async function setIndex(index) {
    if (!prefs) return;
    await prefs.set({ key: META_KEY, value: JSON.stringify(index) });
  }

  window.AITingjiNativeCache = {
    enabled: native,
    async save(id, blob, meta) {
      if (!native) return false;
      const index = await getIndex();
      await fs.writeFile({ path: pathFor(id), data: await toBase64(blob), directory: "DATA", recursive: true });
      index[String(id)] = Object.assign({ size: blob.size, type: blob.type || "video/mp4", updatedAt: Date.now() }, meta || {});
      await setIndex(index);
      return true;
    },
    async load(id) {
      if (!native) return null;
      try {
        const index = await getIndex();
        const r = await fs.readFile({ path: pathFor(id), directory: "DATA" });
        return fromBase64(r.data, index[String(id)] && index[String(id)].type);
      } catch (e) { return null; }
    },
    async remove(id) {
      if (!native) return false;
      const index = await getIndex();
      try { await fs.deleteFile({ path: pathFor(id), directory: "DATA" }); } catch (e) {}
      delete index[String(id)];
      await setIndex(index);
      return true;
    },
    async listIds() {
      if (!native) return [];
      return Object.keys(await getIndex());
    },
    async clear() {
      if (!native) return false;
      try { await fs.rmdir({ path: DIR, directory: "DATA", recursive: true }); } catch (e) {}
      await setIndex({});
      return true;
    },
    async usage() {
      if (!native) return 0;
      const index = await getIndex();
      return Object.values(index).reduce((sum, x) => sum + (Number(x.size) || 0), 0);
    }
  };
})();
