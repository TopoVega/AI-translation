/**
 * 生成 AI带你看视频 应用图标（Node 原生 PNG 编码，零依赖）
 * 用法：node gen-icons.js
 * 产出：icons/icon-192.png  icons/icon-512.png
 */
const zlib = require("zlib");
const fs = require("fs");
const path = require("path");

/* ---------- 极简 PNG 编码器 ---------- */
const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function makePNG(size, pixelFn) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; /* 8bit RGBA */
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixelFn(x, y, size);
      row[1 + x * 4] = r; row[2 + x * 4] = g; row[3 + x * 4] = b; row[4 + x * 4] = a;
    }
    rows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rows), { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ---------- 图标绘制：钉钉蓝渐变 + 白色麦克风 ---------- */
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const dx = Math.max(x0 + r - x, x - (x1 - r), 0);
  const dy = Math.max(y0 + r - y, y - (y1 - r), 0);
  return dx * dx + dy * dy <= r * r;
}
function iconPixel(x, y, s) {
  const m = 0.045, r = 0.16 * s;
  if (!inRoundRect(x, y, m * s, m * s, (1 - m) * s, (1 - m) * s, r)) return [0, 0, 0, 0];
  /* 垂直渐变 #0089ff -> #0064d6 */
  const t = y / s;
  const rr = Math.round(0x00), gg = Math.round(0x89 + (0x64 - 0x89) * t), bb = Math.round(0xff + (0xd6 - 0xff) * t);
  /* 麦克风：胶囊头 + 左右臂 + 底座 */
  const head = inRoundRect(x, y, 0.385 * s, 0.20 * s, 0.615 * s, 0.56 * s, 0.115 * s);
  const armL = inRoundRect(x, y, 0.345 * s, 0.42 * s, 0.375 * s, 0.66 * s, 0.015 * s);
  const armR = inRoundRect(x, y, 0.625 * s, 0.42 * s, 0.655 * s, 0.66 * s, 0.015 * s);
  const base = inRoundRect(x, y, 0.365 * s, 0.635 * s, 0.635 * s, 0.665 * s, 0.015 * s);
  if (head || armL || armR || base) return [255, 255, 255, 255];
  return [rr, gg, bb, 255];
}

const outDir = path.join(__dirname, "icons");
fs.mkdirSync(outDir, { recursive: true });
for (const size of [192, 512]) {
  fs.writeFileSync(path.join(outDir, `icon-${size}.png`), makePNG(size, iconPixel));
  console.log(`generated icons/icon-${size}.png`);
}
