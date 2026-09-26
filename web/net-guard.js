/**
 * 出站地址守卫（SSRF 防护）
 * --------------------------
 * 本服务有两处会拿「客户端传来的地址」直接发请求：
 *   1) /api/transcribe 与 /api/jobs/transcribe 的转写上游 baseURL
 *   2) /api/ai/* 的大模型接口 base
 * 只校验协议等于没校验：同一 Wi-Fi 里的任何设备都能指挥这台电脑去访问
 * 路由器后台、内网 NAS，或云主机元数据地址 169.254.169.254，再把响应读回去。
 *
 * 规则：
 *   · 只允许 http(s)；
 *   · 回环放行 —— 本机 MOSS 模型服务就在 127.0.0.1:8000，是核心功能；
 *   · 公网放行 —— 云端转写 / 大模型接口；
 *   · 其余内网 / 链路本地 / CGNAT / 组播 / 保留段拒绝，
 *     除非用户在本机用 AI_TINGJI_PROXY_ALLOW 显式登记（逗号分隔主机名或域名后缀）；
 *   · 请求不得跟随重定向，否则「先 302 再跳内网」能绕过以上全部判断。
 *
 * 已知残余风险：DNS 重绑定（域名先解析成公网 IP 通过检查、真正发请求时再解析成内网 IP）。
 * Node 内置 fetch 不支持自定义 lookup，无法在此把 IP 钉死；家用场景按
 * 「挡住默认路径 + 把风险写清楚」处理，不声称已经封死。
 */
const net = require("net");
const dns = require("dns");

const PROXY_ALLOW = String(process.env.AI_TINGJI_PROXY_ALLOW || "")
  .split(",").map(s => s.trim().toLowerCase()).filter(Boolean);

function ipIsInternal(ip) {
  if (net.isIPv4(ip)) {
    const o = String(ip).split(".").map(Number);
    if (o[0] === 127) return false;                              // 回环 = 本机模型服务，放行
    if (o[0] === 0 || o[0] === 10) return true;
    if (o[0] === 100 && o[1] >= 64 && o[1] <= 127) return true;  // CGNAT / Tailscale
    if (o[0] === 169 && o[1] === 254) return true;               // 链路本地 + 云元数据
    if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
    if (o[0] === 192 && o[1] === 168) return true;
    if (o[0] >= 224) return true;                                // 组播 / 保留
    return false;
  }
  const v = String(ip).toLowerCase();
  if (v === "::1") return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
  if (mapped) return ipIsInternal(mapped[1]);
  return /^f[cd]/.test(v) || /^fe8/.test(v) || /^ff/.test(v);    // ULA / 链路本地 / 组播
}

async function guardProxyURL(raw) {
  const s = String(raw || "");
  if (!/^https?:\/\//i.test(s)) {
    return { ok: false, reason: "接口地址必须是 http:// 或 https:// 开头的合法地址" };
  }
  let u;
  try { u = new URL(s); } catch (e) { return { ok: false, reason: "接口地址无法解析" }; }
  const host = String(u.hostname || "").toLowerCase().replace(/^\[(.*)\]$/, "$1");
  if (!host) return { ok: false, reason: "接口地址缺少主机名" };
  if (PROXY_ALLOW.some(a => host === a || host.endsWith("." + a))) return { ok: true };
  let ips = [];
  if (net.isIP(host)) ips = [host];
  else if (host === "localhost") ips = ["127.0.0.1"];
  else {
    try { ips = (await dns.promises.lookup(host, { all: true })).map(x => x.address); }
    catch (e) { return { ok: false, reason: "接口地址解析不到主机：" + host }; }
  }
  if (!ips.length) return { ok: false, reason: "接口地址解析不到主机：" + host };
  const bad = ips.find(ipIsInternal);
  if (bad) {
    return {
      ok: false,
      reason: `出于安全策略，禁止把请求转发到内网地址 ${bad}（${host}）。`
        + `确需转发到本机以外的内网服务时，请在电脑上设置环境变量 AI_TINGJI_PROXY_ALLOW=${host} 后重启。`,
    };
  }
  return { ok: true };
}

/* fetch 传 redirect:"manual" 后，3xx 要自己判 —— 跟随就等于给白名单开后门 */
function redirectBlocked(status) { return status >= 300 && status < 400; }

module.exports = { guardProxyURL, ipIsInternal, redirectBlocked };
