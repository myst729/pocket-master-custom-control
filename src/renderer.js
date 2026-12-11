const KEY_COUNT = 8;
const FIXED_CHANNEL = 1; // UI 不展示通道，统一使用通道 1
const SCAN_INTERVAL_MS = 1000; // 查找设备的扫描间隔（会话层心跳另有 2s 间隔）
const NOT_FOUND_MS = 10000; // 超过这个时间还没找到就提示“未找到设备”（但继续重试）
const PORT_WATCH_MS = 400; // 暂停态检测“重新插拔”的间隔：只枚举端口，不打开端口
const LOG_SWITCH_DEFAULT = false; // 日志默认开关
const MAX_LOG_LINES = 300; // 日志环形缓冲上限，DOM 与内存都按这个数量裁剪

// 设备 CC 数据与“切换”标记由协议层统一提供（见 src/protocol.js）
const {
  DISABLED_CC,
  CYCLE_VALUE,
  TOGGLE_VALUE,
  CC_TABLE,
  CC_BY_NUMBER,
  ccControlKind,
} = window.__pocketProtocol;
const { VENDORS } = window.__pocketProtocol.DEVICE;

// 传输层走 Web Serial（navigator.serial）。
// 不支持（非桌面 Chrome/Edge、非安全上下文）时为 null。
const { createTransport } = window.__pocketTransport;
const transport = createTransport();
const api = transport ? window.__pocketClient.createClient(transport) : null;

const el = {
  statusDot: document.getElementById("statusDot"),
  statusText: document.getElementById("statusText"),
  connBtn: document.getElementById("connBtn"),
  portBtn: document.getElementById("portBtn"),
  pingBtn: document.getElementById("pingBtn"),
  getBtn: document.getElementById("getBtn"),
  resetBtn: document.getElementById("resetBtn"),
  forgetBtn: document.getElementById("forgetBtn"),
  saveBtn: document.getElementById("saveBtn"),
  dirtyHint: document.getElementById("dirtyHint"),
  keyBody: document.getElementById("keyBody"),
  keyMapTpl: document.getElementById("keyMapTpl"),
  log: document.getElementById("log"),
  logCard: document.getElementById("logCard"),
  logTitle: document.getElementById("logTitle"),
  logBtn: document.getElementById("logBtn"),
  clearLogBtn: document.getElementById("clearLogBtn"),
  cmdForm: document.getElementById("cmdForm"),
  cmdInput: document.getElementById("cmdInput"),
  cmdSendBtn: document.getElementById("cmdSendBtn"),
  verboseBtn: document.getElementById("verboseBtn"),
  helpBtn: document.getElementById("helpBtn"),
  helpModal: document.getElementById("helpModal"),
  helpCloseBtn: document.getElementById("helpCloseBtn"),
  helpBody: document.getElementById("helpBody"),
  helpToc: document.getElementById("helpToc"),
  startTip: document.getElementById("startTip"),
  tipTrigger: document.querySelector(".tip-trigger"),
  guide: document.getElementById("guide"),
  guideHole: document.getElementById("guideHole"),
  guideCard: document.getElementById("guideCard"),
  guideStep: document.getElementById("guideStep"),
  guideTitle: document.getElementById("guideTitle"),
  guideDesc: document.getElementById("guideDesc"),
  guidePrev: document.getElementById("guidePrev"),
  guideNext: document.getElementById("guideNext"),
  guideSkip: document.getElementById("guideSkip"),
  modal: document.getElementById("modal"),
  modalTitle: document.getElementById("modalTitle"),
  modalText: document.getElementById("modalText"),
  modalOk: document.getElementById("modalOk"),
  modalCancel: document.getElementById("modalCancel"),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let busy = false;
let connecting = false; // 是否正在跑“查找设备”循环
let picking = false; // 用户正在系统设备选择框里操作
let connected = false; // 当前是否已连上设备
let manualDisconnect = false; // 暂停态：主动释放串口或设备休眠后，暂停打开端口，等手动连接或重新插拔
let disconnecting = false; // 正在关闭端口，期间按钮不可用
let portWatchTimer = null; // 暂停态下只枚举端口的定时器句柄
let portBaseline = null; // 进入暂停态时的目标端口 id 集合（Set）
let deviceKeys = []; // 设备当前配置；未连接时为空
let searchStartedAt = 0; // 本轮查找的起始时间
let statusHoldUntil = 0; // 手动连接失败后，保留错误提示一小段时间不被扫描覆盖

// 握手期固件日志缓冲：打开串口会触发 ESP32 复位，固件的启动日志（固件信息/NVS/配置）
// 必然早于上位机 ping 校验成功才打印的“已连接”。为让日志按“连接→校验→固件信息→配置”
// 的顺序呈现，探测期间先把纯文本固件日志暂存，校验通过后再统一冲刷。
// 只在探测阶段缓冲：已连接后的日志（按键、verbose 等）仍实时输出。
let handshakeLines = [];
let bufferingHandshake = false;

const rows = [];

// ---------------- 模态确认框 ----------------

function confirmModal(
  text,
  { title = "确认操作", okText = "确定", danger = false } = {},
) {
  return new Promise((resolve) => {
    el.modalTitle.textContent = title;
    el.modalText.textContent = text;
    el.modalOk.textContent = okText;
    el.modalOk.className = danger ? "danger" : "primary";
    el.modal.hidden = false;
    el.modalOk.focus();

    const done = (value) => {
      el.modal.hidden = true;
      el.modalOk.removeEventListener("click", onOk);
      el.modalCancel.removeEventListener("click", onCancel);
      resolve(value);
    };
    const onOk = () => done(true);
    const onCancel = () => done(false);

    el.modalOk.addEventListener("click", onOk);
    el.modalCancel.addEventListener("click", onCancel);
  });
}

// ---------------- 日志 ----------------

// 日志开关：右上角“日志”按钮切换，默认关闭
let logOn = LOG_SWITCH_DEFAULT;

// 无论日志面板是否展开，都在内存里保留最近 MAX_LOG_LINES 行。
// 面板只控制“是否渲染到 DOM”：关闭时不碰 DOM，打开时一次性回填历史。
const logLines = [];

function createLogElement(entry) {
  const line = document.createElement("div");
  line.className = "log-line" + (entry.cls ? " " + entry.cls : "");
  line.textContent = `[${entry.ts}] ${entry.text}`;
  return line;
}

function renderLogBuffer() {
  const frag = document.createDocumentFragment();
  for (const entry of logLines) frag.appendChild(createLogElement(entry));
  el.log.replaceChildren(frag);
  el.log.scrollTop = el.log.scrollHeight;
}

function setLogEnabled(value) {
  const wasOn = logOn;
  logOn = !!value;
  el.logCard.hidden = !logOn;
  el.logBtn.classList.toggle("active", logOn);
  if (logOn && !wasOn) renderLogBuffer();
  if (!logOn) el.log.replaceChildren(); // 隐藏时释放 DOM，历史仍在 logLines 里
}

// 固件扫描开关：由日志区按钮通过串口命令切换，默认关闭。
// 设备重启后固件会回到默认状态，断连时这里同步复位。
let verboseOn = false;

function setVerboseState(value) {
  verboseOn = !!value;
  el.verboseBtn.textContent = `详细日志：${verboseOn ? "开" : "关"}`;
  el.verboseBtn.classList.toggle("active", verboseOn);
  el.verboseBtn.setAttribute("aria-pressed", String(verboseOn));
}

setVerboseState(false);

// 命令框底层入口：只挂一个对象，且不可枚举、不可覆写、自身冻结。
// 日志区的命令输入框调用这里的 send()，sleep 成功后的暂停逻辑也集中在此。
// 也可以通过 DevTools 调用：
//   await window.__pocketDebug.send('factory')
//   await window.__pocketDebug.send('verbose', { on: true })
//   await window.__pocketDebug.send('emulate')             // 切换按键模拟（未配对时打日志+推进状态）
//   await window.__pocketDebug.send('emulate', { on: true })
//   await window.__pocketDebug.send('live')                // 切换演出模式（禁止空闲休眠，蓝灯呼吸）
//   await window.__pocketDebug.send('live', { on: true })
//   await window.__pocketDebug.send('power')               // 读取电池电压（mV）与电量百分比
//   await window.__pocketDebug.send('sleep')               // 强制立即进入休眠（按实体键唤醒）
//   await window.__pocketDebug.send('help')                // 列出全部命令的用法与用途
//   await window.__pocketDebug.send({ cmd: 'set', key: 1, cc: 24, value: 0, channel: 1 })
// 不暴露 api 实例本身，避免外部误操作连接状态。
Object.defineProperty(window, "__pocketDebug", {
  value: Object.freeze({
    send(cmdOrReq, extra, timeoutMs) {
      if (!api) throw new Error("串口不可用，无法发送命令");
      const req =
        typeof cmdOrReq === "string"
          ? { cmd: cmdOrReq, ...(extra || {}) }
          : cmdOrReq;
      if (!req || typeof req.cmd !== "string") {
        throw new TypeError(
          '用法：send("cmd", {额外字段}) 或 send({cmd:"cmd", ...})',
        );
      }
      const run = async () => {
        const res =
          timeoutMs === undefined
            ? await api.request(req)
            : await api.request(req, timeoutMs);
        // sleep 成功回包后设备立即休眠。此时必须停掉心跳并暂停扫描，
        // 否则扫到同一端口会抖动 DTR/RTS 把刚休眠的设备唤醒。
        if (req.cmd === "sleep" && res && res.ok) {
          await enterPausedState("设备已进入休眠，等待重新插拔 USB 或手动连接");
        }
        return res;
      };
      return run();
    },
  }),
  enumerable: false,
  writable: false,
  configurable: false,
});

// ---------------- 日志区命令框 ----------------
// 三种写法：命令名（help）、命令名 + on/off（verbose on）、JSON（含完整请求对象）。
// 解析后统一走 __pocketDebug.send()；收发的原始行由会话层写入日志，这里只补错误提示。
const cmdHistory = [];
const CMD_HISTORY_MAX = 50;
let cmdHistoryIndex = 0;

function parseCommand(raw) {
  const text = raw.trim();
  if (!text) throw new Error("请输入命令");
  if (text.startsWith("{")) {
    const req = JSON.parse(text);
    if (!req || typeof req !== "object" || typeof req.cmd !== "string")
      throw new Error('JSON 请求必须包含字符串 "cmd" 字段');
    return [req];
  }
  const match = text.match(/^([a-zA-Z][\w-]*)\s*(.*)$/s);
  if (!match) throw new Error("无法识别命令，输入 help 查看全部命令");
  const cmd = match[1];
  const rest = match[2].trim();
  if (!rest) return [cmd];
  if (/^(on|off|true|false)$/i.test(rest))
    return [cmd, { on: /^(on|true)$/i.test(rest) }];
  if (rest.startsWith("{")) {
    const extra = JSON.parse(rest);
    if (!extra || typeof extra !== "object" || Array.isArray(extra))
      throw new Error("附加字段必须是 JSON 对象");
    return [cmd, extra];
  }
  throw new Error("附加参数只支持 on/off 或 JSON 对象");
}

// 命令框默认隐藏，2 秒内连点日志标题五次才显形（见底部 logTitle 监听）。
// 显形后即可发命令；DevTools 调 __pocketDebug.send() 始终可用。
async function sendCommand() {
  const raw = el.cmdInput.value;
  let args;
  try {
    args = parseCommand(raw);
  } catch (err) {
    log(`命令格式错误：${err.message}`, "err");
    return;
  }

  const line = raw.trim();
  if (cmdHistory[cmdHistory.length - 1] !== line) {
    cmdHistory.push(line);
    if (cmdHistory.length > CMD_HISTORY_MAX) cmdHistory.shift();
  }
  cmdHistoryIndex = cmdHistory.length;
  el.cmdInput.value = "";

  el.cmdSendBtn.disabled = true;
  try {
    const res = await window.__pocketDebug.send(...args);
    if (res && res.ok === false)
      log(`命令失败：${res.error || "未知错误"}`, "err");
  } catch (err) {
    log(`命令发送失败：${err.message || err}`, "err");
  } finally {
    setConfigEnabled(connected);
  }
}

setLogEnabled(logOn);
renderLogBuffer();

function log(text, cls) {
  const entry = {
    ts: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    text,
    cls,
  };
  logLines.push(entry);
  if (logLines.length > MAX_LOG_LINES) logLines.shift();

  // 面板关闭时不碰 DOM：固件刷屏日志不会拖慢页面，历史已经进上面的环形缓冲。
  if (!logOn) return;
  el.log.appendChild(createLogElement(entry));
  while (el.log.childElementCount > MAX_LOG_LINES)
    el.log.removeChild(el.log.firstChild);
  el.log.scrollTop = el.log.scrollHeight;
}

// 探测开始：清空并开启固件日志缓冲。放弃探测时直接丢弃即可。
function beginHandshakeLog() {
  handshakeLines = [];
  bufferingHandshake = true;
}

// 校验通过：先输出“已连接”，再按到达顺序补上握手中暂存的固件日志。
function flushHandshakeLog() {
  bufferingHandshake = false;
  const lines = handshakeLines;
  handshakeLines = [];
  for (const line of lines) log(line, classifyLogLine(line) || "info");
}

// 固件日志按来源着色，重要信息一眼可见。返回 null 表示用默认色。
// 标签统一为两字中文：[固件]/[存储]/[蓝牙]/[按键]/[电源]/[串口]。
function classifyLogLine(text) {
  if (/\[固件\]/.test(text)) return "fw";
  if (/错误|失败|超时|error|Error|ERROR|invalid|unknown cmd/.test(text))
    return "err";
  if (/\[存储\]/.test(text)) return "cfg";
  if (/\[按键\]/.test(text)) return "key";
  if (/\[电源\]/.test(text)) return "pwr";
  if (/\[蓝牙\]|Connected to:|Found MIDI Service/.test(text)) return "ble";
  if (/\[串口\]/.test(text)) return "tx";
  return null;
}

if (api) {
  api.onTx((line) => log("[串口] 发送 " + line, "tx"));
  api.onLine((line) => {
    const isProtocol = line.startsWith("{") && line.includes('"ok"');
    if (isProtocol) {
      // help 回包的 text 是给人读的多行文本：串口行里换行是 JSON 转义的 \n（字面两字符），
      // 直接回显整行会挤成一条。解析后取 text 单独打印，JSON.parse 会把它还原成真换行，
      // 日志面板的 pre + white-space:pre-wrap 就能分行显示。其余协议行仍原样回显。
      let obj = null;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        /* 解析失败则按原样回显 */
      }
      if (obj && obj.cmd === "help" && typeof obj.text === "string") {
        log("[串口] 接收 help", "rx");
        log(obj.text, "rx");
      } else {
        log("[串口] 接收 " + line, "rx");
      }
      return;
    }
    // 纯文本固件日志：按来源/关键字着色；收发行由上面的回调单独着色
    if (bufferingHandshake) handshakeLines.push(line);
    else log(line, classifyLogLine(line) || "info");
  });
  api.onError((msg) => log("串口错误: " + msg, "err"));
  api.onClosed(() => {
    if (connecting) return; // 查找循环里的探测会反复开关端口，忽略这些中间事件
    if (manualDisconnect) {
      // 用户主动释放串口：保持暂停，不再把端口占回来
      setDisconnected("", "连接已断开");
      return;
    }
    log("设备已断开，正在重新查找设备…", "err");
    setDisconnected();
    connectLoop();
  });
  api.onStatus((s) => {
    if (!connecting || Date.now() - searchStartedAt >= NOT_FOUND_MS) return;
    if (s && s.phase === "trying") {
      el.statusText.textContent = `正在尝试连接…`;
    }
  });
}

// ---------------- 下拉框构建 ----------------

function ensureOption(select, value, labelBuilder) {
  const found = Array.from(select.options).find(
    (o) => Number(o.value) === value,
  );
  if (found) return;
  const opt = document.createElement("option");
  opt.value = String(value);
  opt.textContent = labelBuilder(value);
  select.appendChild(opt);
}

function ccLabel(cc) {
  const item = CC_BY_NUMBER.get(cc);
  return item ? `${cc} · ${item.name}` : `${cc} · 未在对照表中`;
}

function fillValueSelect(select, cc, keepValue) {
  const item = CC_BY_NUMBER.get(cc);
  select.replaceChildren();
  if (!item || !Array.isArray(item.values)) return; // 取值无意义的 CC 不填选项
  for (const v of item.values) {
    const opt = document.createElement("option");
    opt.value = String(v.value);
    opt.textContent = v.label;
    select.appendChild(opt);
  }
  if (keepValue !== undefined && keepValue !== null) {
    ensureOption(select, keepValue, (v) => `${v} · 表中无此项`);
    select.value = String(keepValue);
  }
  if (select.selectedIndex < 0 && select.options.length > 0) {
    select.selectedIndex = 0;
  }
}

// 滑块：设置范围并把值夹到范围内
function fillRangeInput(input, cc, value) {
  const item = CC_BY_NUMBER.get(cc);
  if (!item || !Array.isArray(item.range)) return;
  const [min, max] = item.range;
  input.min = String(min);
  input.max = String(max);
  const v = value === undefined || value === null ? min : value;
  input.value = String(Math.min(max, Math.max(min, v)));
}

// 按 CC 的取值控件类型切换 下拉 / 滑块 / 占位符
function syncValueControl(row, cc) {
  const kind = ccControlKind(cc);
  row.valueSelect.hidden = kind !== "select";
  row.valueRangeWrap.hidden = kind !== "range";
  row.valueNA.hidden = kind !== "none";
  if (kind === "range") row.valueRangeNum.textContent = row.valueRange.value;
}

function buildRows() {
  el.keyBody.replaceChildren();
  for (let i = 0; i < KEY_COUNT; i++) {
    const tr = document.createElement("tr");

    const tdKey = document.createElement("td");
    const keyLabel = document.createElement("span");
    keyLabel.textContent = "KEY" + (i + 1);
    const help = document.createElement("span");
    help.className = "key-help";
    help.tabIndex = 0;
    help.setAttribute("role", "img");
    help.setAttribute("aria-label", `KEY${i + 1} 在实物上的位置`);
    help.textContent = "?";
    const tip = document.createElement("span");
    tip.className = "key-help-tip";
    tip.appendChild(el.keyMapTpl.content.cloneNode(true));
    const keyNum = i + 1;
    tip.querySelector(`.k${keyNum}`).classList.add("active");
    tip.querySelector(`.n${keyNum}`).classList.add("active");
    help.appendChild(tip);
    tdKey.append(keyLabel, help);
    tr.appendChild(tdKey);

    const tdCc = document.createElement("td");
    const ccSelect = document.createElement("select");
    ccSelect.className = "cc-select";
    for (const item of CC_TABLE) {
      const opt = document.createElement("option");
      opt.value = String(item.cc);
      opt.textContent = `[${item.cc}] ${item.name}`;
      ccSelect.appendChild(opt);
    }
    tdCc.appendChild(ccSelect);
    tr.appendChild(tdCc);

    const tdValue = document.createElement("td");
    const valueSelect = document.createElement("select");
    const valueRangeWrap = document.createElement("span");
    valueRangeWrap.className = "range-wrap";
    const valueRange = document.createElement("input");
    valueRange.type = "range";
    const valueRangeNum = document.createElement("span");
    valueRangeNum.className = "range-num";
    valueRangeWrap.append(valueRange, valueRangeNum);
    const valueNA = document.createElement("span");
    valueNA.className = "na";
    valueNA.textContent = "";
    tdValue.append(valueSelect, valueRangeWrap, valueNA);
    tr.appendChild(tdValue);

    ccSelect.addEventListener("change", () => {
      const cc = Number(ccSelect.value);
      fillValueSelect(valueSelect, cc, undefined);
      fillRangeInput(valueRange, cc, undefined);
      syncValueControl(
        { valueSelect, valueRangeWrap, valueRange, valueRangeNum, valueNA },
        cc,
      );
      refreshDirty();
    });
    valueSelect.addEventListener("change", refreshDirty);
    valueRange.addEventListener("input", () => {
      valueRangeNum.textContent = valueRange.value;
      refreshDirty();
    });

    el.keyBody.appendChild(tr);
    rows.push({
      cc: ccSelect,
      valueSelect,
      valueRangeWrap,
      valueRange,
      valueRangeNum,
      valueNA,
    });
  }
}

function setRow(i, key) {
  const row = rows[i];
  ensureOption(row.cc, key.cc, ccLabel);
  row.cc.value = String(key.cc);
  fillValueSelect(row.valueSelect, key.cc, key.value);
  fillRangeInput(row.valueRange, key.cc, key.value);
  syncValueControl(row, key.cc);
}

function readRow(i) {
  const row = rows[i];
  const cc = Number(row.cc.value);
  const kind = ccControlKind(cc);
  let value = 0;
  if (kind === "select") value = Number(row.valueSelect.value);
  else if (kind === "range") value = Number(row.valueRange.value);
  return { cc, value, channel: FIXED_CHANNEL };
}

function isRowValid(row) {
  return (
    Number.isInteger(row.cc) &&
    row.cc >= 0 &&
    (row.cc <= 127 || row.cc === DISABLED_CC) &&
    Number.isInteger(row.value) &&
    row.value >= 0 &&
    (row.value <= 127 ||
      row.value === CYCLE_VALUE ||
      row.value === TOGGLE_VALUE)
  );
}

function isRowChanged(i) {
  const dev = deviceKeys[i];
  if (!dev) return false; // 未读到设备配置前不算修改
  const row = readRow(i);
  return row.cc !== dev.cc || row.value !== dev.value;
}

function refreshDirty() {
  let count = 0;
  for (let i = 0; i < KEY_COUNT; i++) {
    const changed = connected && isRowChanged(i);
    if (changed) count++;
    el.keyBody.children[i].classList.toggle("changed", changed);
  }
  el.dirtyHint.textContent = count > 0 ? `${count} 个按键有未保存修改` : "";
  return count;
}

function applyKeysToInputs(keys) {
  for (let i = 0; i < KEY_COUNT && i < keys.length; i++) {
    setRow(i, keys[i]);
  }
  refreshDirty();
}

function storeDeviceKeys(keys) {
  deviceKeys = keys.map((k) => ({
    cc: k.cc,
    value: k.value,
    channel: k.channel,
  }));
}

// ---------------- 连接 ----------------

function setStatus(kind, text) {
  el.statusDot.className = "dot" + (kind ? " " + kind : "");
  el.statusText.textContent = text;
}

// 未连接时不展示任何配置：清空下拉、隐藏取值控件
function blankRows() {
  for (const row of rows) {
    row.cc.selectedIndex = -1;
    row.valueSelect.replaceChildren();
    row.valueSelect.hidden = true;
    row.valueRangeWrap.hidden = true;
    row.valueNA.hidden = true;
  }
}

function setConfigEnabled(value) {
  for (const b of [
    el.pingBtn,
    el.getBtn,
    el.resetBtn,
    el.forgetBtn,
    el.saveBtn,
    el.verboseBtn,
    el.cmdInput,
    el.cmdSendBtn,
  ])
    b.disabled = !value;
  for (const row of rows) {
    row.cc.disabled = !value;
    row.valueSelect.disabled = !value;
    row.valueRange.disabled = !value;
  }
}

// 顶栏连接按钮：状态完全由 connected / manualDisconnect / disconnecting 推导。
// 主动断开与休眠等待同属“暂停态”，不区分文案：都显示“连接设备”，
// 提示中说明休眠中的设备会被唤醒，让用户自行决定是否重新连接。
function syncConnectionButton() {
  el.connBtn.textContent = connected ? "断开设备" : "连接设备";
  el.connBtn.disabled =
    !api || disconnecting || (!connected && !manualDisconnect);
  el.connBtn.title = connected
    ? "释放被配置工具占用的串口，不会收回授权"
    : manualDisconnect
      ? "重新连接设备，休眠的设备将被唤醒"
      : "正在查找设备…";
}

// 未连接状态：顶部与表格都禁用，表格内容清空
function setDisconnected(statusKind = "busy", statusText = "正在查找设备…") {
  connected = false;
  deviceKeys = [];
  el.startTip.hidden = false; // 未连接时显示上手引导图标
  setStatus(statusKind, statusText);
  setConfigEnabled(false);
  setVerboseState(false); // 固件重启后会回到默认关闭，按钮状态跟着复位
  blankRows();
  refreshDirty();
  syncConnectionButton();
}

// 连接成功后的统一状态更新：自动扫描与手选设备两条路径共用。
function markConnected(res) {
  connected = true;
  manualDisconnect = false;
  el.startTip.hidden = true; // 连上后收起上手引导图标
  stopPortWatch(); // 连上后不再需要端口变化监听
  el.portBtn.classList.remove("attention");
  setStatus("on", "设备已连接");
  setConfigEnabled(true);
  syncConnectionButton();
  if (typeof res.verbose === "boolean") setVerboseState(res.verbose);
  log(`已连接 ${res.path} · 已校验设备标识 ${res.product}`);
  flushHandshakeLog(); // 固件启动日志补在“已连接”之后，呈现顺序符合“先连接校验、再读设备信息”
}

// 暂停态：不打开任何端口（避免 DTR/RTS 抖动唤醒休眠设备），只定时枚举端口。
// 休眠中的设备仍插在 USB 上，端口 id 不变；拔掉再插会产生新的 SerialPort 对象 → 新 id，
// 据此判定“重新插拔”，自动恢复扫描连接。
function isTargetPort(p) {
  return VENDORS.some((v) => String(p.vendorId || "").toLowerCase() === v.hex);
}

async function startPortWatch() {
  stopPortWatch();
  if (!api || typeof api.list !== "function") return;
  let ports = [];
  try {
    ports = await api.list();
  } catch (_) {
    return;
  }
  portBaseline = new Set(ports.filter(isTargetPort).map((p) => p.id));
  portWatchTimer = setInterval(async () => {
    if (!manualDisconnect || connecting || picking) return;
    let current = [];
    try {
      current = await api.list();
    } catch (_) {
      return;
    }
    if (!manualDisconnect) return; // 等待期间用户已手动恢复
    const ids = current.filter(isTargetPort).map((p) => p.id);
    if (!ids.some((id) => !portBaseline.has(id))) return;
    log("检测到设备重新插入，正在连接…");
    stopPortWatch();
    manualDisconnect = false;
    statusHoldUntil = 0;
    syncConnectionButton();
    setStatus("busy", "正在查找设备…");
    connectLoop();
  }, PORT_WATCH_MS);
}

function stopPortWatch() {
  if (portWatchTimer !== null) {
    clearInterval(portWatchTimer);
    portWatchTimer = null;
  }
  portBaseline = null;
}

// 进入暂停态的统一入口：主动断开与 sleep 命令共用。
// 先置 manualDisconnect 再关闭端口，onClosed 因此不会触发自动重连。
async function enterPausedState(logText) {
  manualDisconnect = true;
  stopPortWatch();
  syncConnectionButton();
  setDisconnected("", "连接已断开");
  try {
    await api.disconnect();
  } catch (e) {
    log("释放串口失败: " + e.message, "err");
  }
  startPortWatch();
  if (logText) log(logText);
}

// 持续查找设备：每 1 秒扫描一次串口，连上即停止；断开后由 onClosed 重新启动。
async function connectLoop() {
  if (connecting || !api) return;
  connecting = true;
  searchStartedAt = Date.now();
  setConfigEnabled(false);
  try {
    while (!connected && !manualDisconnect) {
      // Web Serial 的系统选择框必须保持前台，期间暂停后台扫描与状态刷新
      if (picking || Date.now() < statusHoldUntil) {
        await sleep(SCAN_INTERVAL_MS);
        continue;
      }
      if (Date.now() - searchStartedAt < NOT_FOUND_MS) {
        setStatus("busy", "正在查找设备…");
      } else if (api.requiresUserGesture) {
        // Web Serial 只能自动连“已授权过”的设备，首次需要用户手动选择。
        setStatus("err", "未找到设备，请点击右上角“选择设备”");
      } else {
        setStatus("err", "未找到设备");
      }

      let res = null;
      beginHandshakeLog(); // 暂存本次探测触发的固件启动日志，成功后由 markConnected 冲刷
      try {
        res = await api.autoconnect();
      } catch (e) {
        bufferingHandshake = false; // 探测失败：丢弃暂存日志，下一轮重新收集
        log("查找设备异常: " + e.message, "err");
      }

      if (res && res.ok) {
        // 探测期间用户点了“断开设备”：立刻释放刚打开的端口，不进入已连接状态
        if (manualDisconnect) {
          await api.disconnect();
          break;
        }
        markConnected(res);
        await doGet(true);
        break;
      }

      await sleep(SCAN_INTERVAL_MS);
    }
  } finally {
    connecting = false;
  }
}

// Web 版选择设备：必须由点击事件直接触发（浏览器要求用户手势）。
// 已连接时同样可用——电脑上插了多个设备时，用它手动切换到另一台。
async function connectByUserGesture() {
  if (!api || picking) return;
  picking = true;
  setStatus("busy", "等待选择设备…");
  beginHandshakeLog();
  try {
    const res = await api.choosePort();
    if (res && res.ok) {
      markConnected(res);
      await doGet(true);
      connectLoop(); // 若查找循环已退出，这里重新启动（connected=true 会立刻结束）
      return;
    }
    const reason = res && res.reason;
    if (reason === "canceled") {
      // 取消选择框时会话层没动过端口，保持原来的连接状态
      if (manualDisconnect) setStatus("", "连接已断开");
      else
        setStatus(
          connected ? "on" : "err",
          connected ? "设备已连接" : "已取消选择",
        );
      return;
    }
    // 以前任何探测失败都被报成“不是本项目的固件”，实际还包括串口打不开、
    // 设备没回应 ping 等情况。现在按会话层返回的具体原因提示。
    const messages = {
      "non-target": "设备标识不匹配，可能不是本项目固件",
      timeout:
        "设备未回应 ping，请确认选中的是 CH343P 的 COM 口，且 USB CDC On Boot 为 Disabled",
      "open-failed": "串口打开失败，请确认设备未被其他程序占用",
      "picker-failed": "设备选择失败",
      unsupported: "当前环境不支持选择设备",
    };
    const detail = res && res.error ? res.error : "";
    log(
      `连接失败（${reason || "unknown"}）${detail ? "：" + detail : ""}`,
      "err",
    );
    // 只有真正关闭了旧会话才让 UI 进入未连接；取消、选到同一台、
    // 选择框阶段失败、以及探测前就失败（会话层保住连接）都要维持原连接。
    const sessionClosed =
      !res.keptConnection && !["unsupported", "picker-failed"].includes(reason);
    if (sessionClosed) {
      if (manualDisconnect) {
        setDisconnected("", "连接已断开"); // 用户已释放串口，不再启动后台扫描
      } else {
        setDisconnected();
        connectLoop(); // 旧会话已关闭，恢复后台扫描（statusHoldUntil 过后开始）
      }
    }
    setStatus("err", messages[reason] || "连接失败，请重试");
    statusHoldUntil = Date.now() + 4000;
  } catch (e) {
    log("选择设备失败: " + e.message, "err");
    if (manualDisconnect) {
      setDisconnected("", "连接已断开");
    } else {
      setDisconnected();
      connectLoop();
    }
    setStatus("err", "选择设备失败");
    statusHoldUntil = Date.now() + 4000;
  } finally {
    bufferingHandshake = false; // 取消或失败：丢弃暂存日志；成功时 markConnected 已冲刷
    picking = false;
  }
}

// 顶栏“断开/连接设备”：主动释放串口用于刷固件，释放后暂停后台扫描，
// 避免刚让出的端口立刻又被自动连接占回；再次点击才恢复查找。
async function toggleConnection() {
  if (!api || disconnecting) return;

  if (manualDisconnect) {
    log("正在重新连接设备…");
    stopPortWatch(); // 恢复扫描前停掉端口监听，避免与 connectLoop 并发
    manualDisconnect = false;
    statusHoldUntil = 0; // 用户主动恢复，不必再等上次失败提示的保留时间
    syncConnectionButton();
    setStatus("busy", "正在查找设备…");
    connectLoop();
    return;
  }

  if (!connected) return;
  disconnecting = true;
  syncConnectionButton();
  log("正在断开设备，释放串口…");
  await enterPausedState("已断开设备，串口已释放");
  disconnecting = false;
  syncConnectionButton();
}

// ---------------- 命令 ----------------

async function run(label, fn) {
  if (busy) {
    log("上一条命令还在处理中，请稍候", "err");
    return null;
  }
  busy = true;
  try {
    return await fn();
  } catch (e) {
    log(`${label} 失败: ${e.message}`, "err");
    return null;
  } finally {
    busy = false;
  }
}

async function doPing(quiet) {
  return run("ping", async () => {
    const res = await api.request({ cmd: "ping" });
    if (res && res.ok) {
      if (typeof res.verbose === "boolean") setVerboseState(res.verbose);
      if (!quiet) log(`设备在线: ${res.product}`);
      return res;
    }
    log("ping 无有效响应", "err");
    return null;
  });
}

// 切换固件扫描详细日志：只改运行时标志，不写 NVS、不重启设备。
async function doSetVerbose() {
  await run("verbose", async () => {
    const next = !verboseOn;
    const res = await api.request({ cmd: "verbose", on: next });
    if (res && res.ok && typeof res.on === "boolean") {
      setVerboseState(res.on);
      log(`蓝牙扫描详细日志已${res.on ? "打开" : "关闭"}`);
      return res;
    }
    log(
      "详细日志切换失败: " + (res && res.error ? res.error : "无有效响应"),
      "err",
    );
    return null;
  });
}

async function doGet(quiet) {
  return run("get", async () => {
    const res = await api.request({ cmd: "get" });
    if (res && res.ok && Array.isArray(res.keys)) {
      storeDeviceKeys(res.keys);
      applyKeysToInputs(res.keys);
      if (!quiet) log("已读取当前配置");
      return res;
    }
    log("get 失败: " + (res && res.error ? res.error : "无有效响应"), "err");
    return null;
  });
}

async function doReset() {
  const ok = await confirmModal(
    "确定要恢复默认的按键配置？该操作会重置设备内已保存的按键功能，新配置将立即生效。",
    { title: "恢复默认配置", okText: "恢复默认", danger: true },
  );
  if (!ok) return;
  return run("reset", async () => {
    const res = await api.request({ cmd: "reset" });
    if (!res || !res.ok || !Array.isArray(res.keys)) {
      log(
        "reset 失败: " + (res && res.error ? res.error : "无有效响应"),
        "err",
      );
      return null;
    }
    storeDeviceKeys(res.keys);
    applyKeysToInputs(res.keys);
    log("已恢复默认配置，正在使配置生效…");

    // 固件 reload 会把 NVS 里的默认表重新载入运行时表，立即生效；
    // 串口保持连接，不需要等重启重连。reboot 命令保留但这里不再使用。
    const reloadRes = await api.request({ cmd: "reload" }, 3000);
    if (!reloadRes || !reloadRes.ok) {
      log(
        "默认配置即时生效失败: " +
          (reloadRes && reloadRes.error ? reloadRes.error : "无有效响应") +
          "（配置已写入设备，重启后仍会生效）",
        "err",
      );
      return null;
    }
    log("已恢复默认配置，新配置已立即生效");
    return true;
  });
}

// 清除配对信息：发 forget，只清固件 NVS 里的已学习蓝牙配对地址，不碰按键配置。
// 固件回包后会立即重启，因此主动断开端口，让查找循环接管并重连。
// 如需连按键配置一起恢复默认，固件侧另有 factory 命令（当前 UI 未暴露）。
async function doClearDeviceInfo() {
  const ok = await confirmModal(
    "确定要清除配对信息？该操作会删除设备已配对的 Pocket Master 蓝牙地址，设备将自动重启并重新搜索附近的 Pocket Master 蓝牙信号。已保存的按键配置不受影响。",
    { title: "清除配对信息", okText: "清除", danger: true },
  );
  if (!ok) return;

  return run("forget", async () => {
    const res = await api.request({ cmd: "forget" }, 3000);
    if (!res || !res.ok) {
      log(
        "清除配对信息失败: " + (res && res.error ? res.error : "无有效响应"),
        "err",
      );
      return null;
    }
    log("已删除学习地址，设备正在重启…");
    setStatus("busy", "设备正在重启，正在重新查找…");
    setConfigEnabled(false);
    await api.disconnect();
    return true;
  });
}

async function doSave() {
  const changed = [];
  for (let i = 0; i < KEY_COUNT; i++) {
    if (!isRowChanged(i)) continue;
    const row = readRow(i);
    if (!isRowValid(row)) {
      log(`KEY${i + 1} 取值越界，未发送（CC/值 0–127）`, "err");
      return;
    }
    changed.push({ key: i + 1, ...row });
  }

  if (changed.length === 0) {
    log("没有需要保存的修改");
    return;
  }

  return run("set", async () => {
    for (const item of changed) {
      const res = await api.request({ cmd: "set", ...item });
      if (!res || !res.ok) {
        log(
          `KEY${item.key} 保存失败: ${res && res.error ? res.error : "无有效响应"}`,
          "err",
        );
        return null;
      }
      if (Array.isArray(res.keys)) {
        storeDeviceKeys(res.keys);
      }
    }
    applyKeysToInputs(deviceKeys);
    log(`已保存 ${changed.length} 个按键，正在使配置生效…`);

    // 固件 reload 会把 NVS 里的新表重新载入运行时表，立即生效；
    // 串口保持连接，不需要等重启重连。reboot 命令保留但这里不再使用。
    const reloadRes = await api.request({ cmd: "reload" }, 3000);
    if (!reloadRes || !reloadRes.ok) {
      log(
        "新配置即时生效失败: " +
          (reloadRes && reloadRes.error ? reloadRes.error : "无有效响应") +
          "（配置已写入设备，重启后仍会生效）",
        "err",
      );
      return null;
    }
    log(`已保存 ${changed.length} 个按键，新配置已立即生效`);
    return true;
  });
}

// ---------------- 用户手册 ----------------

// 内容来自 USAGE.md 生成的 window.__pocketHelp，只维护那一份 Markdown。
el.helpBody.innerHTML =
  window.__pocketHelp.content ||
  "<p>用户手册内容未生成，请执行 npm run build:help。</p>";

// 目录锚点：直接取已渲染内容里的 h2（USAGE.md 的九个章节），不另维护一份标题列表。
// 给每个 h2 编号后用按钮跳转，滚动容器是 help-body，所以滚动位置按 h2 的 offsetTop 计算。
let helpTocButtons = [];
let helpHeadings = [];
function buildHelpToc() {
  helpHeadings = [...el.helpBody.querySelectorAll("h2")];
  if (!helpHeadings.length) {
    el.helpToc.hidden = true;
    return;
  }
  helpTocButtons = helpHeadings.map((h, idx) => {
    h.id = `help-sec-${idx}`;
    const btn = document.createElement("button");
    btn.className = "toc-btn";
    btn.type = "button";
    btn.textContent = h.textContent;
    btn.addEventListener("click", () => {
      const body = el.helpBody;
      // 末节内容短，标题顶不到判定线；直接滚到底，交给滚动逻辑高亮它
      if (idx === helpHeadings.length - 1) {
        body.scrollTop = body.scrollHeight;
      } else {
        const top =
          h.getBoundingClientRect().top -
          body.getBoundingClientRect().top +
          body.scrollTop;
        body.scrollTop = top - 8;
      }
      markTocActive(idx);
    });
    el.helpToc.appendChild(btn);
    return btn;
  });
}
function markTocActive(idx) {
  helpTocButtons.forEach((btn, i) => btn.classList.toggle("active", i === idx));
}
// 滚动时高亮当前章节：以容器顶部下方一点为判定线，取最后一个越过判定线的 h2。
// 末尾特例：滚到容器底部时，最后一节可能太短、标题始终越不过判定线，
// 这时直接高亮末节，否则点第 9 节会被滚动事件改回第 8 节。
el.helpBody.addEventListener("scroll", () => {
  if (!helpHeadings.length) return;
  const body = el.helpBody;
  if (body.scrollTop + body.clientHeight >= body.scrollHeight - 2) {
    markTocActive(helpHeadings.length - 1);
    return;
  }
  const line = body.getBoundingClientRect().top + 24;
  let active = 0;
  helpHeadings.forEach((h, i) => {
    if (h.getBoundingClientRect().top <= line) active = i;
  });
  markTocActive(active);
});
buildHelpToc();

el.helpBtn.addEventListener("click", () => {
  el.helpModal.hidden = false;
  el.helpBody.scrollTop = 0;
  markTocActive(0);
});
el.helpCloseBtn.addEventListener("click", () => {
  el.helpModal.hidden = true;
});
// 点遮罩空白处关闭（内容区点击不冒泡到此处）
el.helpModal.addEventListener("click", (e) => {
  if (e.target === el.helpModal) el.helpModal.hidden = true;
});
// Esc 关闭；与确认弹窗同时出现时优先关确认框（它更靠上层、更紧急）
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (!el.modal.hidden) return;
  if (!el.helpModal.hidden) el.helpModal.hidden = true;
});

// ---------------- 分步上手引导 ----------------
// 依次高亮：连接按钮 → 读取配置 → 保存修改 → 阅读用户手册。首次进入自动弹出，
// 完成或跳过后写 localStorage，以后不再自动弹；标题旁的“?”可随时重看。

const GUIDE_DONE_KEY = "pocket-master-guide-done";
const GUIDE_STEPS = [
  {
    target: () => (api && api.requiresUserGesture ? el.portBtn : el.connBtn),
    title: "连接设备",
    desc: () =>
      api && api.requiresUserGesture
        ? "授权端口访问，选中已接上 USB 的控制器即可完成授权。"
        : "连接控制器，首次使用请确认 USB 线已接好。",
  },
  {
    target: () => el.getBtn,
    title: "读取配置",
    desc: () => "配置工具会从设备读取当前保存的按键功能。",
  },
  {
    target: () => el.saveBtn,
    title: "保存改动",
    desc: () => "调整好每个按键的功能和取值，保存后立刻生效。",
  },
  {
    target: () => el.helpBtn,
    title: "阅读用户手册",
    desc: () => "了解更详细的用法和常见问题的解决办法。",
  },
];

let guideStep = -1; // -1 表示引导未显示

function guideDone() {
  try {
    localStorage.setItem(GUIDE_DONE_KEY, "1");
  } catch {
    // 隐私模式等禁写 localStorage 时忽略，下次仍会弹，不影响功能
  }
}

// 把高亮圈和气泡摆到目标按钮附近：气泡优先放下方，空间不够放上方；水平居中并夹在视口内。
function placeGuide() {
  const step = GUIDE_STEPS[guideStep];
  if (!step) return;
  const target = step.target();
  if (!target || target.hidden) return;
  const r = target.getBoundingClientRect();
  const pad = 5;
  el.guideHole.style.top = r.top - pad + "px";
  el.guideHole.style.left = r.left - pad + "px";
  el.guideHole.style.width = r.width + pad * 2 + "px";
  el.guideHole.style.height = r.height + pad * 2 + "px";

  const card = el.guideCard;
  const cw = card.offsetWidth;
  const ch = card.offsetHeight;
  let left = r.left + r.width / 2 - cw / 2;
  left = Math.max(8, Math.min(left, window.innerWidth - cw - 8));
  let top = r.bottom + 12;
  if (top + ch > window.innerHeight - 8) top = r.top - ch - 12;
  top = Math.max(8, top);
  card.style.left = left + "px";
  card.style.top = top + "px";
}

function renderGuide() {
  const step = GUIDE_STEPS[guideStep];
  el.guideStep.textContent = `${guideStep + 1} / ${GUIDE_STEPS.length}`;
  el.guideTitle.textContent = step.title;
  el.guideDesc.textContent = step.desc();
  el.guidePrev.disabled = guideStep === 0;
  el.guideNext.textContent =
    guideStep === GUIDE_STEPS.length - 1 ? "完成" : "下一步";
  placeGuide();
}

function openGuide() {
  if (!GUIDE_STEPS.some((s) => s.target() && !s.target().hidden)) return;
  guideStep = 0;
  el.guide.hidden = false;
  renderGuide();
}

function closeGuide() {
  guideStep = -1;
  el.guide.hidden = true;
}

// 首次自动弹出：由初始化末尾的 maybeAutoOpenGuide() 调用，那时 portBtn 的显隐已确定。
function maybeAutoOpenGuide() {
  let seen = false;
  try {
    seen = localStorage.getItem(GUIDE_DONE_KEY) === "1";
  } catch {
    seen = false;
  }
  if (!seen) openGuide();
}

el.tipTrigger.addEventListener("click", openGuide);
el.guidePrev.addEventListener("click", () => {
  if (guideStep > 0) {
    guideStep--;
    renderGuide();
  }
});
el.guideNext.addEventListener("click", () => {
  if (guideStep < GUIDE_STEPS.length - 1) {
    guideStep++;
    renderGuide();
  } else {
    guideDone();
    closeGuide();
  }
});
el.guideSkip.addEventListener("click", () => {
  guideDone();
  closeGuide();
});
// 页面滚动或窗口缩放时，目标按钮位置会变，重新定位浮层。
window.addEventListener("scroll", () => {
  if (guideStep >= 0) placeGuide();
});
window.addEventListener("resize", () => {
  if (guideStep >= 0) placeGuide();
});

// ---------------- 事件绑定 ----------------

el.pingBtn.addEventListener("click", () => doPing(false));
el.getBtn.addEventListener("click", () => doGet(false));
el.resetBtn.addEventListener("click", doReset);
el.forgetBtn.addEventListener("click", doClearDeviceInfo);
el.saveBtn.addEventListener("click", doSave);
el.clearLogBtn.addEventListener("click", () => {
  logLines.length = 0;
  el.log.replaceChildren();
});
el.verboseBtn.addEventListener("click", doSetVerbose);
// 命令框是隐藏的高级入口：2 秒内连点日志标题五次才显形，避免普通用户误触。
// 只在显形前计数；显形后标题恢复普通标题行为，不再隐藏。
const LOG_TITLE_CLICK_WINDOW_MS = 2000;
let logTitleClicks = [];
el.logTitle.addEventListener("click", () => {
  if (!el.cmdForm.hidden) return;
  const now = Date.now();
  logTitleClicks = logTitleClicks.filter((t) => now - t < LOG_TITLE_CLICK_WINDOW_MS);
  logTitleClicks.push(now);
  if (logTitleClicks.length >= 5) {
    el.cmdForm.hidden = false;
    log("命令工具已开启", "info");
  }
});
el.cmdForm.addEventListener("submit", (e) => {
  e.preventDefault();
  sendCommand();
});
el.cmdInput.addEventListener("keydown", (e) => {
  if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
  e.preventDefault();
  if (!cmdHistory.length) return;
  if (e.key === "ArrowUp" && cmdHistoryIndex > 0) {
    cmdHistoryIndex--;
  } else if (e.key === "ArrowDown" && cmdHistoryIndex < cmdHistory.length - 1) {
    cmdHistoryIndex++;
  } else if (e.key === "ArrowDown") {
    cmdHistoryIndex = cmdHistory.length;
  }
  el.cmdInput.value = cmdHistory[cmdHistoryIndex] || "";
});
el.logBtn.addEventListener("click", () => setLogEnabled(!logOn));
el.connBtn.addEventListener("click", toggleConnection);
el.portBtn.addEventListener("click", connectByUserGesture);

buildRows();

// Web Serial 的三个前置条件：安全上下文、浏览器支持、用户授权。这里把前两个的失败原因分开讲清楚。
function unsupportedReason() {
  if (window.isSecureContext === false) {
    return "当前页面不是安全上下文：Web Serial 只在 https:// 或 localhost 下可用";
  }
  if (typeof navigator === "undefined" || !navigator.serial) {
    return "当前浏览器不支持 Web Serial，请改用桌面版 Chrome / Edge";
  }
  return "未检测到可用的串口通道";
}

if (!api) {
  // 环境不支持（非桌面版 Chrome / Edge，或非 HTTPS / localhost）
  setDisconnected();
  setStatus("err", "当前环境无法访问串口");
  log("无法使用串口：" + unsupportedReason(), "err");
  maybeAutoOpenGuide();
} else {
  // 首次必须由用户手势点“选择设备”授权，未授权时保持按钮可见
  el.portBtn.hidden = !api.requiresUserGesture;
  if (api.requiresUserGesture) el.portBtn.classList.add("attention");
  setDisconnected();
  log(
    api.requiresUserGesture
      ? "就绪：正在查找设备；首次使用请点击右上角“选择设备”授权"
      : "就绪：正在查找设备",
  );
  connectLoop();
  maybeAutoOpenGuide();
}
