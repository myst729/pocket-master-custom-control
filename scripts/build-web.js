// 打包纯静态的 Web 版，可整体丢到任意静态托管（GitHub Pages / Netlify / nginx）。
// 输出扁平结构：index.html + 带内容 hash 的静态资源，不再保留 src 目录层级。
// 四个脚本按依赖顺序拼成一个 app.js：前三个是 IIFE（走 window.* 通信），
// renderer.js 是顶层脚本且只在最后引用它们，因此合并后作用域互不干扰。
//
// JS/CSS 文件名带内容 hash（app.<hash>.js / style.<hash>.css）：
// 内容一变文件名就变，CDN 与浏览器缓存自然失效，避免部署后拿到旧 JS/CSS 造成版本错配。
// 图标是 SVG 文本，直接在构建时内联进 HTML（data URI），不单独产出文件，自然不需要 hash。
// OUT 每次构建都会整体删除重建，不会残留旧 hash 文件。

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const esbuild = require("esbuild");

const dist = process.argv.slice(2)[0] || "dist-web";

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, dist.trim());

// 按依赖顺序合并：protocol 定义 MidiProtocol，client 定义 MidiCore，
// transport 定义 createTransport，renderer 最后消费它们。
const JS_FILES = [
  "src/core/protocol.js",
  "src/core/client.js",
  "src/transport/index.js",
  "src/renderer/renderer.js",
];

const hash8 = (buf) =>
  crypto.createHash("sha256").update(buf).digest("hex").slice(0, 8);

// HTML：轻量压缩。这份页面没有内联 script/style，只需删注释、折叠空白、
// 清理标签内多余空格；<pre>/<textarea> 的原文空白用占位符保护后再恢复。
function minifyHtml(input) {
  const preserved = [];
  let out = input.replace(
    /<(pre|textarea)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi,
    (m, tag, attrs, content) => {
      const i = preserved.length;
      preserved.push(content);
      return `<${tag}${attrs || ""}>\u0000${i}\u0000</${tag}>`;
    },
  );

  out = out
    .replace(/<!--(?!\[if)[\s\S]*?-->/g, "") // 删普通注释，保留 IE 条件注释
    .replace(/>\s+</g, "><") // 标签之间的空白无语义
    .replace(/[ \t\r\n\f]+/g, " ") // 连续空白折叠为一个
    .replace(/<\s+/g, "<") // "<" 后的空白
    .replace(/\s+>/g, ">") // ">" 前的空白
    .replace(/\s+\/>/g, "/>"); // 自闭合标签的 "/>"

  out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => preserved[Number(i)]);
  return out.trim();
}

function write(rel, content) {
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// JS：按依赖顺序拼接后整体压缩为一个文件
const jsSources = JS_FILES.map((rel) =>
  fs.readFileSync(path.join(ROOT, rel), "utf8"),
);
const jsBefore = jsSources.reduce((n, s) => n + Buffer.byteLength(s), 0);
const jsBundle = jsSources.join("\n\n");
const jsBuf = Buffer.from(
  esbuild.transformSync(jsBundle, {
    loader: "js",
    minify: true,
    legalComments: "none",
  }).code,
);

// CSS：单独压缩
const cssSrc = fs.readFileSync(
  path.join(ROOT, "src/renderer/style.css"),
  "utf8",
);
const cssBuf = Buffer.from(
  esbuild.transformSync(cssSrc, {
    loader: "css",
    minify: true,
    legalComments: "none",
  }).code,
);

// 图标：构建时内联进 HTML。SVG 本身就是文本，data URI 比单独发一个带 hash 的文件
// 更省事（少一个请求，图标改了随 index.html 一起更新，无需维护 hash 文件名）。
// Electron 走 file:// 时仍直接读 ../assets/icon.svg；窗口图标另由主进程的 icon.png 决定。
const iconSvg = fs
  .readFileSync(path.join(ROOT, "src/assets/icon.svg"), "utf8")
  .trim();
const iconDataUri = `data:image/svg+xml;base64,${Buffer.from(iconSvg).toString("base64")}`;

const appFile = `app.${hash8(jsBuf)}.js`;
const cssFile = `style.${hash8(cssBuf)}.css`;

write(appFile, jsBuf);
write(cssFile, cssBuf);

// HTML：把图标换成内联 data URI，其余资源引用改为带 hash 的扁平路径，
// 四个 script 合并为一个 app.<hash>.js
let html = fs.readFileSync(path.join(ROOT, "src/renderer/index.html"), "utf8");
html = html
  .replace(
    /<link rel="icon"[^>]*\/>/,
    () => `<link rel="icon" type="image/svg+xml" href="${iconDataUri}" />`,
  )
  .replace('href="style.css"', `href="./${cssFile}"`)
  .replace(
    /(\s*)<script src="\.\.\/core\/protocol\.js"><\/script>\s*<script src="\.\.\/core\/client\.js"><\/script>\s*<script src="\.\.\/transport\/index\.js"><\/script>\s*<script src="renderer\.js"><\/script>/,
    `$1<script src="./${appFile}"></script>`,
  );
const htmlBefore = Buffer.byteLength(html);
const htmlOut = minifyHtml(html);
write("index.html", htmlOut);

const kb = (n) => (n / 1024).toFixed(1);
console.log(
  `Web 产物已生成：${dist.trim()}/（index.html + ${appFile} + ${cssFile}；` +
    `HTML ${kb(htmlBefore)} -> ${kb(Buffer.byteLength(htmlOut))} KB，` +
    `JS ${kb(jsBefore)} -> ${kb(jsBuf.length)} KB）`,
);
