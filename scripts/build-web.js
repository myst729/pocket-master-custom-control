// 打包纯静态的 Web 版，可整体丢到任意静态托管（GitHub Pages / Netlify / nginx）。
// 输出扁平结构：index.html / app.js / style.css / icon.png，不再保留 src 目录层级。
// 四个脚本按依赖顺序拼成一个 app.js：前三个是 IIFE（走 window.* 通信），
// renderer.js 是顶层脚本且只在最后引用它们，因此合并后作用域互不干扰。

const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const dist = process.argv.slice(2)[0] || 'dist-web';

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, dist.trim());

// 按依赖顺序合并：protocol 定义 MidiProtocol，client 定义 MidiCore，
// transport 定义 createTransport，renderer 最后消费它们。
const JS_FILES = [
  'src/core/protocol.js',
  'src/core/client.js',
  'src/transport/index.js',
  'src/renderer/renderer.js',
];

function write(rel, content) {
  const dest = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// 图标：src/assets/icon.png -> <root>/icon.png
fs.copyFileSync(path.join(ROOT, 'src/assets/icon.png'), path.join(OUT, 'icon.png'));

// HTML：改写资源引用为扁平路径，四个 script 合并为一个 app.js
let html = fs.readFileSync(path.join(ROOT, 'src/renderer/index.html'), 'utf8');
html = html
  .replace('href="../assets/icon.png"', 'href="./icon.png"')
  .replace('href="style.css"', 'href="./style.css"')
  .replace(/(\s*)<script src="\.\.\/core\/protocol\.js"><\/script>\s*<script src="\.\.\/core\/client\.js"><\/script>\s*<script src="\.\.\/transport\/index\.js"><\/script>\s*<script src="renderer\.js"><\/script>/, '$1<script src="./app.js"></script>');
write('index.html', html);

// JS：按依赖顺序拼接后整体压缩为一个文件
const jsSources = JS_FILES.map((rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const jsBefore = jsSources.reduce((n, s) => n + Buffer.byteLength(s), 0);
const jsBundle = jsSources.join('\n\n');
const jsOut = esbuild.transformSync(jsBundle, { loader: 'js', minify: true, legalComments: 'none' }).code;
write('app.js', jsOut);

// CSS：单独压缩
const cssSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/style.css'), 'utf8');
const cssOut = esbuild.transformSync(cssSrc, { loader: 'css', minify: true, legalComments: 'none' }).code;
write('style.css', cssOut);

const kb = (n) => (n / 1024).toFixed(1);
console.log(
  `Web 产物已生成：${dist.trim()}/（index.html + app.js + style.css + icon.png；JS ${kb(jsBefore)} KB -> ${kb(Buffer.byteLength(jsOut))} KB）`
);
