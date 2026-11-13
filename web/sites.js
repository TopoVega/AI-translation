"use strict";
/* 三类链接（B站 / YouTube / 抖音）的统一识别与下载策略。
   服务端用它决定分支与代理、前端用它给提示、测试用它做断言，
   避免各处各写一套正则（此前只有抖音在 server.js 里被硬编码识别）。

   同一份文件同时供 Node（require）与浏览器（<script src="/sites.js">）使用：
   浏览器侧挂到 window.AITJ_SITES，不污染其他全局变量。
   这里只做纯逻辑判断，不发任何网络请求。 */
(function () {
  const SITES = {
    bilibili: {
      key: "bilibili", label: "B站", domestic: true,
      hosts: ["bilibili.com", "b23.tv"],
    },
    youtube: {
      key: "youtube", label: "YouTube", domestic: false,
      hosts: ["youtube.com", "youtu.be", "youtube-nocookie.com"],
    },
    douyin: {
      key: "douyin", label: "抖音", domestic: true,
      hosts: ["douyin.com", "iesdouyin.com", "ixigua.com"],
    },
  };

  function hostOf(url) {
    try { return new URL(String(url == null ? "" : url).trim()).hostname.toLowerCase(); }
    catch (e) { return ""; }
  }

  /* 支持分享短链：b23.tv / youtu.be / v.douyin.com / iesdouyin.com。
     子域名用 endsWith("." + host) 覆盖，避免把 evil-bilibili.com 之类的域名算进来。 */
  function detectSite(url) {
    const h = hostOf(url);
    if (h) {
      for (const key of Object.keys(SITES)) {
        const s = SITES[key];
        if (s.hosts.some(d => h === d || h.endsWith("." + d))) {
          return { key: s.key, label: s.label, domestic: s.domestic, host: h };
        }
      }
    }
    return { key: "other", label: "其他站点", domestic: false, host: h };
  }

  /* proxyPolicy：
     - direct：境内站点强制直连，传 --proxy ""（yt-dlp 支持，空串即直连）
     - auto  ：境外站点用配置好的代理；没配也显式传 --proxy ""，行为确定
     之所以每类站点都显式给 --proxy，是因为本机 HTTP_PROXY/HTTPS_PROXY 环境变量
     可能指向一个失效的代理，yt-dlp 默认会继承它，导致境内站点也莫名连不上。 */
  function proxyPolicy(site) {
    return site && site.domestic ? "direct" : "auto";
  }

  /* 是否「建议」走代理（仅用于提示文案与错误归类，不影响实际参数） */
  function wantsProxy(site) {
    return !!(site && !site.domestic);
  }

  /* 抖音分享落地页归一化：
     App 分享出来的短链（v.douyin.com）会跳到各种落地页，其中
     ixigua 镜像 / share/video 形式 yt-dlp 的 DouyinIE 认不出来（Unsupported URL），
     但只要抽出数字视频 ID 改写成 https://www.douyin.com/video/<id> 就能正常识别。
     /note/<id> 是图文（图集）内容、不是视频，保持原样交给错误归类给专门提示。
     其余站点一律原样返回。 */
  function normalizeUrl(url) {
    const u = String(url == null ? "" : url).trim();
    const m = /^(?:https?:\/\/)?(?:[\w-]+\.)*(?:ixigua|iesdouyin|douyin)\.com\/(?:douyin\/)?share\/video\/(\d+)/i.exec(u);
    return m ? ("https://www.douyin.com/video/" + m[1]) : u;
  }

  const TIPS = {
    bilibili: "B站：通常无需 Cookie，直连下载；多 P 视频只取当前这一 P。大会员或高码率内容请在上方选「用浏览器 Cookie」。",
    youtube: "YouTube：国内网络需要代理。请在「设置 → 下载代理」填可用代理（例 http://127.0.0.1:7890），否则会连不上。",
    douyin: "抖音：网页版要求 fresh cookies。桌面版会优先用内置浏览器截流（无需 Cookie）；网页版请在上方选「用浏览器 Cookie」或放 cookies.txt。",
    other: "由 yt-dlp 自动识别；需要登录或代理时请在上方与「设置」里配置。",
  };
  function tip(key) { return TIPS[key] || TIPS.other; }

  const api = { SITES, detectSite, proxyPolicy, wantsProxy, normalizeUrl, tip, hostOf };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else if (typeof window !== "undefined") window.AITJ_SITES = api;
})();
