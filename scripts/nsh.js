// 让 npm scripts 在没有把 nsh 加入 PATH 的机器上也能运行。
// 优先用 NSH_BIN 指定的路径，其次找 NSH 安装目录，最后回退到 PATH。
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const local = process.env.LOCALAPPDATA
  ? path.join(process.env.LOCALAPPDATA, "nsh", "nsh", "bin", "nsh.exe")
  : "";
const exe =
  process.env.NSH_BIN || (local && fs.existsSync(local) ? local : "nsh");

const result = spawnSync(exe, process.argv.slice(2), { stdio: "inherit" });
if (result.error) {
  console.error(`无法启动 nsh：${result.error.message}`);
  console.error('可设置 NSH_BIN 指向 nsh.exe，或把 %LOCALAPPDATA%\\nsh\\nsh\\bin 加入 PATH。');
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
