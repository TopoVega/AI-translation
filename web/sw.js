/* AI带你看视频 · Service Worker：HTML 网络优先不缓存，静态资源缓存 */
const CACHE = "ai-tingji-v4";
/* 注意：不缓存 / 和 index.html，确保每次刷新都拿到最新代码 */
const ASSETS = ["/manifest.json", "/icons/icon-192.png", "/icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  const url = new URL(e.request.url);
  /* 后端接口与媒体流：直接走网络，绝不经过缓存/SW（下载进度轮询、视频流式回传） */
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/media/")) return;
  /* 页面请求（HTML）与脚本：网络优先，绝不缓存旧版本，否则会一直跑旧代码 */
  if (e.request.mode === "navigate" || url.pathname.endsWith(".html") || url.pathname.endsWith(".js") || url.pathname === "/") {
    e.respondWith(fetch(e.request));
    return;
  }
  /* 其他静态资源：缓存优先，回退网络 */
  e.respondWith(
    caches.match(e.request).then((cached) => cached || fetch(e.request))
  );
});
