// 把根目录的 USAGE.md（面向使用者的用户手册，唯一内容源）转成上位机内置帮助页。
// 产物 src/help.js 定义 window.__pocketHelp（HTML 字符串），由 renderer.js
// 注入帮助弹窗。更新用户手册只需编辑 USAGE.md，dev / build / pub 各入口都会自动重新生成。
//
// 这里只实现本项目 USAGE.md 用到的 Markdown 子集（标题/段落/列表/表格/引用/
// 代码块/分隔线/粗体/行内代码/链接），不引入第三方依赖。所有文本先做 HTML 转义，
// 再拼接允许的标记，链接只允许 http(s)，避免用户手册内容引入可执行脚本。
// 生成的 HTML 不含内联 style/script：站点 CSP 限定 script-src/style-src 'self'，
// 样式全部走 style.css 里 .help-body 作用域下的类。

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const SRC = path.join(ROOT, "USAGE.md");
const OUT = path.join(ROOT, "src/help.js");

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// 只放行 http/https，杜绝 javascript: 之类的协议
function safeUrl(raw) {
  const url = String(raw).trim();
  return /^https?:\/\//i.test(url) ? escapeHtml(url) : "#";
}

// 行内标记：先转义，再依次处理行内代码、粗体、Markdown 链接与自动链接
function inline(s) {
  let out = escapeHtml(s)
    .replace(/`([^`]+)`/g, (_, code) => `<code>${code}</code>`)
    .replace(/\*\*([^*]+)\*\*/g, (_, text) => `<strong>${text}</strong>`)
    .replace(
      /\[([^\]]+)\]\(([^)]+)\)/g,
      (_, text, url) =>
        `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${text}</a>`,
    )
    .replace(
      /&lt;(https?:\/\/[^&]+)&gt;/g,
      (_, url) =>
        `<a href="${safeUrl(url)}" target="_blank" rel="noopener noreferrer">${url}</a>`,
    );
  return out;
}

function isTableDivider(line) {
  return /^\|[\s|:-]+\|$/.test(line.trim());
}

function splitCells(line) {
  return line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());
}

function renderMarkdown(md) {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 空行
    if (!line.trim()) {
      i++;
      continue;
    }

    // 代码块
    if (/^```/.test(line.trim())) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      i++; // 跳过收尾 ```
      out.push(`<pre>${escapeHtml(buf.join("\n"))}</pre>`);
      continue;
    }

    // 标题（# / ## / ###）
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i++;
      continue;
    }

    // 分隔线
    if (/^---+\s*$/.test(line.trim())) {
      out.push("<hr />");
      i++;
      continue;
    }

    // 表格：当前行是 |...| 且下一行是分隔行
    if (
      /^\|.*\|\s*$/.test(line.trim()) &&
      i + 1 < lines.length &&
      isTableDivider(lines[i + 1])
    ) {
      const head = splitCells(line);
      i += 2; // 跳过表头与分隔行
      const body = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i].trim())) {
        body.push(splitCells(lines[i]));
        i++;
      }
      const thead = head.map((c) => `<th>${inline(c)}</th>`).join("");
      const tbody = body
        .map(
          (row) =>
            `<tr>${row.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`,
        )
        .join("");
      out.push(
        `<table><thead><tr>${thead}</tr></thead><tbody>${tbody}</tbody></table>`,
      );
      continue;
    }

    // 引用：合并连续 > 行
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        buf.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      out.push(`<blockquote>${inline(buf.join(" "))}</blockquote>`);
      continue;
    }

    // 无序列表
    if (/^[-*]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^[-*]\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    // 有序列表
    if (/^\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${inline(lines[i].replace(/^\d+\.\s+/, ""))}</li>`);
        i++;
      }
      out.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    // 普通段落：合并到下一个空行或块级标记之前
    const para = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,3}\s|```|---+\s*$|\||>\s?|[-*]\s+|\d+\.\s+)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }

  return out.join("\n");
}

const md = fs.readFileSync(SRC, "utf8");
const html = renderMarkdown(md);
const banner = [
  "// 本文件由 scripts/build-help.js 从 USAGE.md 自动生成，请勿手动修改。",
  "// 更新用户手册请编辑根目录的 USAGE.md，然后执行 npm run build:help。",
  "",
].join("\n");
fs.writeFileSync(
  OUT,
  banner +
    `Object.defineProperty(window, "__pocketHelp", {\n` +
    `  value: Object.freeze({ content: ${JSON.stringify(html)} }),\n` +
    `  enumerable: false,\n` +
    `  writable: false,\n` +
    `  configurable: false,\n` +
    `});\n`,
  "utf8",
);

console.log(
  `内置帮助已生成：src/help.js（来自 USAGE.md，HTML ${Buffer.byteLength(html)} 字节）`,
);
