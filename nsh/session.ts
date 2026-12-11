// 从 src/renderer.js 原样迁移的会话状态与命令逻辑；只把 DOM 操作换成 signal，
// 协议、命令、提示文案、连接流程保持与现有网页版一致。
import { signal } from "nsh";
import { api, protocol } from "./bridge";

const KEY_COUNT = 8;
const FIXED_CHANNEL = 1;
const SCAN_INTERVAL_MS = 1000;
const NOT_FOUND_MS = 10000;
const PORT_WATCH_MS = 400;
const LOG_SWITCH_DEFAULT = false;
const MAX_LOG_LINES = 300;
const CMD_HISTORY_MAX = 50;

const { DISABLED_CC, CYCLE_VALUE, TOGGLE_VALUE, CC_BY_NUMBER, CC_TABLE, ccControlKind } =
  protocol;

export const ccTable = CC_TABLE as Array<{ cc: number; name: string }>;
export function protocolKind(cc: number): string {
  return ccControlKind(cc);
}
const { VENDORS } = protocol.DEVICE;

export interface LogEntry {
  ts: string;
  text: string;
  cls: string;
}
export interface KeyState {
  cc: number;
  value: number;
  channel: number;
}
export interface ConfirmState {
  title: string;
  text: string;
  okText: string;
  danger: boolean;
  resolve: (ok: boolean) => void;
}

export const status = signal<{ kind: string; text: string }>({
  kind: "busy",
  text: "正在查找设备…",
});
export const connected = signal(false);
export const manualDisconnect = signal(false);
export const disconnecting = signal(false);
export const connecting = signal(false);
export const picking = signal(false);
export const busy = signal(false);
export const logOn = signal(LOG_SWITCH_DEFAULT);
export const verboseOn = signal(false);
export const debugEnabled = signal(false);
export const logs = signal<LogEntry[]>([]);
export const keys = signal<KeyState[]>(
  Array.from({ length: KEY_COUNT }, () => ({ cc: -1, value: 0, channel: FIXED_CHANNEL })),
);
export const deviceKeys = signal<KeyState[]>([]);
export const dirtyCount = signal(0);
export const helpOpen = signal(false);
export const confirmState = signal<ConfirmState | null>(null);
export const guideStep = signal(-1);
export const guideSeen = signal(false);
export const cmdText = signal("");
export const cmdHistory: string[] = [];
export let cmdHistoryIndex = 0;

let searchStartedAt = 0;
let statusHoldUntil = 0;
let handshakeLines: string[] = [];
let bufferingHandshake = false;
let portWatchTimer: any = null;
let portBaseline: Set<string> | null = null;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function setStatus(kind: string, text: string) {
  status.set({ kind, text });
}

export function log(text: string, cls = "") {
  const entry: LogEntry = {
    ts: new Date().toLocaleTimeString("zh-CN", { hour12: false }),
    text,
    cls,
  };
  const next = logs().concat(entry);
  if (next.length > MAX_LOG_LINES) next.shift();
  logs.set(next);
}

function beginHandshakeLog() {
  handshakeLines = [];
  bufferingHandshake = true;
}

function flushHandshakeLog() {
  bufferingHandshake = false;
  const lines = handshakeLines;
  handshakeLines = [];
  for (const line of lines) log(line, classifyLogLine(line) || "info");
}

export function classifyLogLine(text: string): string | null {
  if (/\[固件\]/.test(text)) return "fw";
  if (/错误|失败|超时|error|Error|ERROR|invalid|unknown cmd/.test(text)) return "err";
  if (/\[存储\]/.test(text)) return "cfg";
  if (/\[按键\]/.test(text)) return "key";
  if (/\[电源\]/.test(text)) return "pwr";
  if (/\[蓝牙\]|Connected to:|Found MIDI Service/.test(text)) return "ble";
  if (/\[串口\]/.test(text)) return "tx";
  return null;
}

function confirmModal(
  text: string,
  opts: { title?: string; okText?: string; danger?: boolean } = {},
): Promise<boolean> {
  return new Promise((resolve) => {
    confirmState.set({
      title: opts.title || "确认操作",
      text,
      okText: opts.okText || "确定",
      danger: !!opts.danger,
      resolve,
    });
  });
}

export function resolveConfirm(ok: boolean) {
  const c = confirmState();
  if (!c) return;
  confirmState.set(null);
  c.resolve(ok);
}

export function setVerboseState(value: boolean) {
  verboseOn.set(!!value);
}

export function setLogEnabled(value: boolean) {
  logOn.set(!!value);
}

export function ccLabel(cc: number) {
  const item = CC_BY_NUMBER.get(cc);
  return item ? `${cc} · ${item.name}` : `${cc} · 未在对照表中`;
}

export function valueOptions(cc: number): Array<{ value: number; label: string }> {
  const item = CC_BY_NUMBER.get(cc);
  return item && Array.isArray(item.values) ? item.values : [];
}

export function valueRange(cc: number): [number, number] | null {
  const item = CC_BY_NUMBER.get(cc);
  return item && Array.isArray(item.range) ? (item.range as [number, number]) : null;
}

export function setRow(i: number, key: KeyState) {
  const next = keys().slice();
  const item = CC_BY_NUMBER.get(key.cc);
  let value = key.value;
  if (item && Array.isArray(item.values) && !item.values.some((v: any) => v.value === value)) {
    value = item.values[0]?.value ?? 0;
  }
  const r = item && Array.isArray(item.range) ? item.range : null;
  if (r) value = Math.min(r[1], Math.max(r[0], value));
  next[i] = { cc: key.cc, value, channel: FIXED_CHANNEL };
  keys.set(next);
}

export function setRowCc(i: number, cc: number) {
  const next = keys().slice();
  const item = CC_BY_NUMBER.get(cc);
  let value = 0;
  if (item && Array.isArray(item.values)) value = item.values[0]?.value ?? 0;
  if (item && Array.isArray(item.range)) value = item.range[0];
  next[i] = { cc, value, channel: FIXED_CHANNEL };
  keys.set(next);
  refreshDirty();
}

export function setRowValue(i: number, value: number) {
  const next = keys().slice();
  if (!next[i]) return;
  next[i] = { ...next[i], value };
  keys.set(next);
  refreshDirty();
}

export function readRow(i: number): KeyState {
  const row = keys()[i];
  const cc = row ? row.cc : -1;
  const kind = ccControlKind(cc);
  let value = 0;
  if (row && kind !== "none") value = row.value;
  return { cc, value, channel: FIXED_CHANNEL };
}

function isRowValid(row: KeyState) {
  return (
    Number.isInteger(row.cc) &&
    row.cc >= 0 &&
    (row.cc <= 127 || row.cc === DISABLED_CC) &&
    Number.isInteger(row.value) &&
    row.value >= 0 &&
    (row.value <= 127 || row.value === CYCLE_VALUE || row.value === TOGGLE_VALUE)
  );
}

export function isRowChanged(i: number) {
  const dev = deviceKeys()[i];
  if (!dev) return false;
  const row = readRow(i);
  return row.cc !== dev.cc || row.value !== dev.value;
}

export function refreshDirty() {
  let count = 0;
  for (let i = 0; i < KEY_COUNT; i++) if (connected() && isRowChanged(i)) count++;
  dirtyCount.set(count);
  return count;
}

function storeDeviceKeys(list: KeyState[]) {
  deviceKeys.set(list.map((k) => ({ cc: k.cc, value: k.value, channel: k.channel })));
}

function applyKeysToInputs(list: KeyState[]) {
  for (let i = 0; i < KEY_COUNT && i < list.length; i++) setRow(i, list[i]);
  refreshDirty();
}

function blankRows() {
  keys.set(
    Array.from({ length: KEY_COUNT }, () => ({ cc: -1, value: 0, channel: FIXED_CHANNEL })),
  );
}

export function setConfigEnabled(value: boolean) {
  // UI 直接以 connected() / manualDisconnect() 推导禁用态，这里保留入口供逻辑对齐。
  void value;
}

export function syncConnectionButton() {
  // UI 直接推导，保留函数以对齐 renderer.js 的流程。
}

export function setDisconnected(kind = "busy", text = "正在查找设备…") {
  connected.set(false);
  deviceKeys.set([]);
  setStatus(kind, text);
  setVerboseState(false);
  blankRows();
  cmdText.set("");
  refreshDirty();
}

function markConnected(res: any) {
  connected.set(true);
  manualDisconnect.set(false);
  stopPortWatch();
  setStatus("on", "设备已连接");
  if (typeof res.verbose === "boolean") setVerboseState(res.verbose);
  log(`已连接 ${res.path} · 已校验设备标识 ${res.product}`);
  flushHandshakeLog();
}

function isTargetPort(p: any) {
  return VENDORS.some((v: any) => String(p.vendorId || "").toLowerCase() === v.hex);
}

async function startPortWatch() {
  stopPortWatch();
  if (!api || typeof api.list !== "function") return;
  let ports: any[] = [];
  try {
    ports = await api.list();
  } catch (_) {
    return;
  }
  portBaseline = new Set(ports.filter(isTargetPort).map((p) => p.id));
  portWatchTimer = setInterval(async () => {
    if (!manualDisconnect() || connecting() || picking()) return;
    let current: any[] = [];
    try {
      current = await api.list();
    } catch (_) {
      return;
    }
    if (!manualDisconnect()) return;
    const ids = current.filter(isTargetPort).map((p) => p.id);
    if (!ids.some((id) => !portBaseline!.has(id))) return;
    log("检测到设备重新插入，正在连接…");
    stopPortWatch();
    manualDisconnect.set(false);
    statusHoldUntil = 0;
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

export async function enterPausedState(logText?: string) {
  manualDisconnect.set(true);
  stopPortWatch();
  setDisconnected("", "连接已断开");
  try {
    await api.disconnect();
  } catch (e: any) {
    log("释放串口失败: " + e.message, "err");
  }
  startPortWatch();
  if (logText) log(logText);
}

export async function connectLoop() {
  if (connecting() || !api) return;
  connecting.set(true);
  searchStartedAt = Date.now();
  try {
    while (!connected() && !manualDisconnect()) {
      if (picking() || Date.now() < statusHoldUntil) {
        await sleep(SCAN_INTERVAL_MS);
        continue;
      }
      if (Date.now() - searchStartedAt < NOT_FOUND_MS) {
        setStatus("busy", "正在查找设备…");
      } else if (api.requiresUserGesture) {
        setStatus("err", "未找到设备，请点击右上角“选择设备”");
      } else {
        setStatus("err", "未找到设备");
      }

      let res: any = null;
      beginHandshakeLog();
      try {
        res = await api.autoconnect();
      } catch (e: any) {
        bufferingHandshake = false;
        log("查找设备异常: " + e.message, "err");
      }
      if (res && res.ok) {
        if (manualDisconnect()) {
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
    connecting.set(false);
  }
}

export async function connectByUserGesture() {
  if (!api || picking()) return;
  picking.set(true);
  setStatus("busy", "等待选择设备…");
  beginHandshakeLog();
  try {
    const res = await api.choosePort();
    if (res && res.ok) {
      markConnected(res);
      await doGet(true);
      connectLoop();
      return;
    }
    const reason = res && res.reason;
    if (reason === "canceled") {
      if (manualDisconnect()) setStatus("", "连接已断开");
      else setStatus(connected() ? "on" : "err", connected() ? "设备已连接" : "已取消选择");
      return;
    }
    const messages: Record<string, string> = {
      "non-target": "设备标识不匹配，可能不是本项目固件",
      timeout: "设备未回应 ping，请确认选中的是 CH343P 的 COM 口，且 USB CDC On Boot 为 Disabled",
      "open-failed": "串口打开失败，请确认设备未被其他程序占用",
      "picker-failed": "设备选择失败",
      unsupported: "当前环境不支持选择设备",
    };
    const detail = res && res.error ? res.error : "";
    log(`连接失败（${reason || "unknown"}）${detail ? "：" + detail : ""}`, "err");
    const sessionClosed = !["unsupported", "picker-failed"].includes(reason);
    if (sessionClosed) {
      if (manualDisconnect()) setDisconnected("", "连接已断开");
      else {
        setDisconnected();
        connectLoop();
      }
    }
    setStatus("err", messages[reason] || "连接失败，请重试");
    statusHoldUntil = Date.now() + 4000;
  } catch (e: any) {
    log("选择设备失败: " + e.message, "err");
    if (manualDisconnect()) setDisconnected("", "连接已断开");
    else {
      setDisconnected();
      connectLoop();
    }
    setStatus("err", "选择设备失败");
    statusHoldUntil = Date.now() + 4000;
  } finally {
    bufferingHandshake = false;
    picking.set(false);
  }
}

export async function toggleConnection() {
  if (!api || disconnecting()) return;
  if (manualDisconnect()) {
    log("正在重新连接设备…");
    stopPortWatch();
    manualDisconnect.set(false);
    statusHoldUntil = 0;
    setStatus("busy", "正在查找设备…");
    connectLoop();
    return;
  }
  if (!connected()) return;
  disconnecting.set(true);
  log("正在断开设备，释放串口…");
  await enterPausedState("已断开设备，串口已释放");
  disconnecting.set(false);
}

async function run<T>(label: string, fn: () => Promise<T>): Promise<T | null> {
  if (busy()) {
    log("上一条命令还在处理中，请稍候", "err");
    return null;
  }
  busy.set(true);
  try {
    return await fn();
  } catch (e: any) {
    log(`${label} 失败: ${e.message}`, "err");
    return null;
  } finally {
    busy.set(false);
  }
}

export async function doPing(quiet = false) {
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

export async function doSetVerbose() {
  await run("verbose", async () => {
    const next = !verboseOn();
    const res = await api.request({ cmd: "verbose", on: next });
    if (res && res.ok && typeof res.on === "boolean") {
      setVerboseState(res.on);
      log(`蓝牙扫描详细日志已${res.on ? "打开" : "关闭"}`);
      return res;
    }
    log("详细日志切换失败: " + (res && res.error ? res.error : "无有效响应"), "err");
    return null;
  });
}

export async function doGet(quiet = false) {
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

export async function doReset() {
  const ok = await confirmModal(
    "确定要恢复默认的按键配置？该操作会重置设备内已保存的按键功能，新配置将立即生效。",
    { title: "恢复默认配置", okText: "恢复默认", danger: true },
  );
  if (!ok) return;
  return run("reset", async () => {
    const res = await api.request({ cmd: "reset" });
    if (!res || !res.ok || !Array.isArray(res.keys)) {
      log("reset 失败: " + (res && res.error ? res.error : "无有效响应"), "err");
      return null;
    }
    storeDeviceKeys(res.keys);
    applyKeysToInputs(res.keys);
    log("已恢复默认配置，正在使配置生效…");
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

export async function doClearDeviceInfo() {
  const ok = await confirmModal(
    "确定要清除配对信息？该操作会删除设备已配对的 Pocket Master 蓝牙地址，设备将自动重启并重新搜索附近的 Pocket Master 蓝牙信号。已保存的按键配置不受影响。",
    { title: "清除配对信息", okText: "清除", danger: true },
  );
  if (!ok) return;
  return run("forget", async () => {
    const res = await api.request({ cmd: "forget" }, 3000);
    if (!res || !res.ok) {
      log("清除配对信息失败: " + (res && res.error ? res.error : "无有效响应"), "err");
      return null;
    }
    log("已删除学习地址，设备正在重启…");
    setStatus("busy", "设备正在重启，正在重新查找…");
    await api.disconnect();
    return true;
  });
}

export async function doSave() {
  const changed: any[] = [];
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
        log(`KEY${item.key} 保存失败: ${res && res.error ? res.error : "无有效响应"}`, "err");
        return null;
      }
      if (Array.isArray(res.keys)) storeDeviceKeys(res.keys);
    }
    applyKeysToInputs(deviceKeys());
    log(`已保存 ${changed.length} 个按键，正在使配置生效…`);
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

export function parseCommand(raw: string): any[] {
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

async function debugSend(cmdOrReq: any, extra?: any, timeoutMs?: number) {
  const req = typeof cmdOrReq === "string" ? { cmd: cmdOrReq, ...(extra || {}) } : cmdOrReq;
  const res =
    timeoutMs === undefined ? await api.request(req) : await api.request(req, timeoutMs);
  if (req.cmd === "sleep" && res && res.ok) {
    await enterPausedState("设备已进入休眠，等待重新插拔 USB 或手动连接");
  }
  return res;
}

export async function sendCommand() {
  // 命令工具只在设备连接时可用；未连接时即使有残留的回车/点击事件也不处理。
  if (!connected()) return;
  const raw = cmdText();
  let args: any[];
  try {
    args = parseCommand(raw);
  } catch (err: any) {
    log(debugEnabled() ? `命令格式错误：${err.message}` : "无效指令", "err");
    return;
  }
  const line = raw.trim();
  if (cmdHistory[cmdHistory.length - 1] !== line) {
    cmdHistory.push(line);
    if (cmdHistory.length > CMD_HISTORY_MAX) cmdHistory.shift();
  }
  cmdHistoryIndex = cmdHistory.length;
  cmdText.set("");

  const cmd = typeof args[0] === "string" ? args[0] : args[0]?.cmd;
  if (cmd === "debug") {
    const extra = args.length > 1 ? args[1] : null;
    debugEnabled.set(extra && typeof extra.on === "boolean" ? extra.on : !debugEnabled());
    log(debugEnabled() ? "命令工具已开启" : "命令工具已关闭", "info");
    return;
  }
  if (!debugEnabled()) {
    log("无效指令", "err");
    return;
  }
  try {
    const res = await debugSend(...(args as [any, any, number]));
    if (res && res.ok === false) log(`命令失败：${res.error || "未知错误"}`, "err");
  } catch (err: any) {
    log(`命令发送失败：${err.message || err}`, "err");
  }
}

export function historyMove(delta: number) {
  if (!connected() || !cmdHistory.length) return;
  if (delta < 0 && cmdHistoryIndex > 0) cmdHistoryIndex--;
  else if (delta > 0 && cmdHistoryIndex < cmdHistory.length - 1) cmdHistoryIndex++;
  else if (delta > 0) cmdHistoryIndex = cmdHistory.length;
  cmdText.set(cmdHistory[cmdHistoryIndex] || "");
}

export const GUIDE_STEPS = [
  { title: "连接设备", desc: "连接控制器，首次使用请确认 USB 线已接好。" },
  { title: "读取配置", desc: "配置工具会从设备读取当前保存的按键功能。" },
  { title: "保存改动", desc: "调整好每个按键的功能和取值，保存后立刻生效。" },
  { title: "阅读用户手册", desc: "了解更详细的用法和常见问题的解决办法。" },
];

export function openGuide() {
  guideStep.set(0);
}

export function closeGuide() {
  guideStep.set(-1);
}

export function guideDone() {
  guideSeen.set(true);
  closeGuide();
}

export function nextGuide() {
  if (guideStep() < GUIDE_STEPS.length - 1) guideStep.set(guideStep() + 1);
  else guideDone();
}

export function prevGuide() {
  if (guideStep() > 0) guideStep.set(guideStep() - 1);
}

export function initSession() {
  if (!api) {
    setDisconnected();
    setStatus("err", "当前环境无法访问串口");
    log("无法使用串口：当前环境不支持 Web Serial 或原生串口", "err");
    if (!guideSeen()) openGuide();
    return;
  }
  api.onTx((line: string) => log("[串口] 发送 " + line, "tx"));
  api.onLine((line: string) => {
    const isProtocol = line.startsWith("{") && line.includes('"ok"');
    if (isProtocol) {
      let obj: any = null;
      try {
        obj = JSON.parse(line);
      } catch (_) {
        /* ignore */
      }
      if (obj && obj.cmd === "help" && typeof obj.text === "string") {
        log("[串口] 接收 help", "rx");
        log(obj.text, "rx");
      } else {
        log("[串口] 接收 " + line, "rx");
      }
      return;
    }
    if (bufferingHandshake) handshakeLines.push(line);
    else log(line, classifyLogLine(line) || "info");
  });
  api.onError((msg: string) => log("串口错误: " + msg, "err"));
  api.onClosed(() => {
    if (connecting()) return;
    if (manualDisconnect()) {
      setDisconnected("", "连接已断开");
      return;
    }
    log("设备已断开，正在重新查找设备…", "err");
    setDisconnected();
    connectLoop();
  });
  api.onStatus((s: any) => {
    if (!connecting() || Date.now() - searchStartedAt >= NOT_FOUND_MS) return;
    if (s && s.phase === "trying") setStatus("busy", "正在尝试连接…");
  });
  setDisconnected();
  log(api.requiresUserGesture ? "就绪：正在查找设备；首次使用请点击右上角“选择设备”授权" : "就绪：正在查找设备");
  connectLoop();
  if (!guideSeen()) openGuide();
}
