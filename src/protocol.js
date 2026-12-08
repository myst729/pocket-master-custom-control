// 与固件约定的串口协议：115200 8N1，每行一个 JSON，以 '\n' 结束。
// 本文件与平台无关（浏览器 / Node 均可加载），只做“字节流 -> 行 -> 响应对象”的转换。
// 包一层 IIFE，避免与其他以 <script> 方式共存的模块发生顶层名字冲突。
(function () {
  // ---------- 硬件识别配置 ----------
  // 换 USB-UART 芯片、改产品标识或串口参数时只改这一处：
  // 传输层的端口标签（labelOf）与会话层的端口评分（portScore）共用 VENDORS，
  // 避免两边各写一份 VID 后在硬件改版时漏改其中一处。
  const BAUD_RATE = 115200; // 8N1，见文件头协议说明
  const PRODUCT_ID = "pocket-master-custom-control"; // 固件 ping 应答里的 product

  // Web Serial 的 getInfo() 返回数字 VID；端口评分拿到的是小写 hex 字符串，两种形式都列在这里。
  const USB_VID = Object.freeze({
    WCH: 0x1a86, // CH343P / CH340（本板载 CH343P）
    ESPRESSIF: 0x303a, // ESP32-C3 原生 USB CDC
  });

  const VENDORS = Object.freeze([
    {
      vid: USB_VID.WCH,
      hex: "1a86",
      label: "WCH 串口",
      hints: ["ch343", "ch340"],
      vidScore: 20, // 本设备走这块芯片，扫描时优先尝试
      hintScore: 5,
    },
    {
      vid: USB_VID.ESPRESSIF,
      hex: "303a",
      label: "ESP32 串口",
      hints: ["espressif"],
      vidScore: 2,
      hintScore: 2,
    },
  ]);

  const DEVICE = Object.freeze({ BAUD_RATE, PRODUCT_ID, USB_VID, VENDORS });

  // ---------- Pocket Master 的 CC 映射数据 ----------
  // 与具体设备绑定、与 UI 无关，放在协议层供界面消费；换设备时只改这一份表。
  const DISABLED_CC = 255; // 与固件约定的“禁用”标记：作为 CC 号写入时该键按下不发送任何 MIDI（超出合法 CC 0–127）
  const CYCLE_VALUE = 254; // 与固件约定的“循环”标记：仅 cc=94 鼓机节奏型支持，触发时依次生效 values 列表里的节奏型
  const TOGGLE_VALUE = 255; // 与固件约定的“切换”标记：每次触发在 0 / 127 之间翻转
  const onOff = (off = "关", on = "开") => [
    { value: 0, label: off },
    { value: 127, label: on },
    { value: TOGGLE_VALUE, label: "切换" },
  ];

  // 没有 values/range 的 CC 表示“取值无意义”（范围内任意值效果相同），UI 不展示取值控件，统一发送 0
  const CC_TABLE = Object.freeze([
    {
      cc: 1,
      name: "预设选择",
      values: [
        ...Array.from({ length: 50 }, (_, i) => ({
          value: i + 1,
          label: `P${String(i + 1).padStart(2, "0")}`,
        })),
        ...Array.from({ length: 50 }, (_, i) => ({
          value: i + 51,
          label: `F${String(i + 1).padStart(2, "0")}`,
        })),
      ],
    },
    { cc: 6, name: "总音量", range: [0, 100] },
    { cc: 7, name: "预设音量", range: [0, 100] },
    { cc: 22, name: "预设组 -" },
    { cc: 23, name: "预设组 +" },
    { cc: 24, name: "预设 -" },
    { cc: 25, name: "预设 +" },
    { cc: 43, name: "NR 模块开关", values: onOff() },
    { cc: 44, name: "FX1 模块开关", values: onOff() },
    { cc: 45, name: "DRV 模块开关", values: onOff() },
    { cc: 46, name: "AMP 模块开关", values: onOff() },
    { cc: 47, name: "IR 模块开关", values: onOff() },
    { cc: 48, name: "EQ 模块开关", values: onOff() },
    { cc: 49, name: "FX2 模块开关", values: onOff() },
    { cc: 50, name: "DLY 模块开关", values: onOff() },
    { cc: 51, name: "RVB 模块开关", values: onOff() },
    { cc: 58, name: "调音表开关", values: onOff() },
    { cc: 59, name: "乐句循环器开关", values: onOff() },
    { cc: 60, name: "乐句循环器录制" },
    { cc: 62, name: "乐句循环器播放 / 停止", values: onOff("停止", "播放") },
    { cc: 64, name: "清空乐句" },
    { cc: 65, name: "乐句循环器录制音量", range: [0, 100] },
    { cc: 66, name: "乐句循环器播放音量", range: [0, 100] },
    { cc: 67, name: "乐句循环器位置", values: onOff("后置", "前置") },
    { cc: 92, name: "鼓机界面开关", values: onOff() },
    { cc: 93, name: "鼓机播放 / 停止", values: onOff("停止", "播放") },
    {
      cc: 94,
      name: "鼓机节奏型",
      values: [
        ...[
          "1/4",
          "2/4",
          "3/4",
          "4/4",
          "5/4",
          "6/4",
          "7/4",
          "6/8",
          "7/8",
          "9/8",
        ].map((label, i) => ({ value: i, label })),
        { value: CYCLE_VALUE, label: "循环" }, // 循环发上面 10 个节奏型，不写入 NVS
      ],
    },
    { cc: 95, name: "鼓机音量", range: [0, 100] },
    // 禁用：cc 取 255 时固件按下不发送；无 values/range，UI 不展示取值控件，统一发 value=0
    { cc: DISABLED_CC, name: "禁用" },
  ]);

  const CC_BY_NUMBER = new Map(CC_TABLE.map((item) => [item.cc, item]));

  // 每个 CC 的取值控件类型：'select' 下拉 / 'range' 滑块 / 'none' 无控件（固定发 0）
  function ccControlKind(cc) {
    const item = CC_BY_NUMBER.get(cc);
    if (!item) return "none";
    if (Array.isArray(item.range)) return "range";
    if (Array.isArray(item.values)) return "select";
    return "none";
  }

  // 增量分行器：数据块可能在任何位置被切开，这里缓存不完整的尾巴
  function createLineReader() {
    let buf = "";
    return {
      push(chunk) {
        buf += chunk;
        const lines = [];
        let idx;
        while ((idx = buf.indexOf("\n")) >= 0) {
          // 固件串口偶发带 NUL(\u0000) 前缀；trim() 不处理 NUL，先剥离再 trim，
          // 否则既会污染日志显示，也会让带 NUL 的 JSON 响应被误判为普通日志
          const line = buf
            .slice(0, idx)
            .replace(/\r$/, "")
            .replace(/\u0000/g, "")
            .trim();
          buf = buf.slice(idx + 1);
          if (line) lines.push(line);
        }
        return lines;
      },
      reset() {
        buf = "";
      },
    };
  }

  // 只接受“以 { 开头且含 "ok"”的行作为协议响应，其余是设备的纯文本日志
  function parseResponseLine(line) {
    if (!line.startsWith("{") || !line.includes('"ok"')) return null;
    try {
      return JSON.parse(line);
    } catch (_) {
      return null;
    }
  }

  // 是否为本站固件：ok 为真且设备标识吻合
  function isTargetDevice(res) {
    return !!res && res.ok === true && res.product === PRODUCT_ID;
  }

  Object.defineProperty(window, "__pocketProtocol", {
    value: Object.freeze({
      PRODUCT_ID,
      DEVICE,
      DISABLED_CC,
      CYCLE_VALUE,
      TOGGLE_VALUE,
      CC_TABLE,
      CC_BY_NUMBER,
      ccControlKind,
      createLineReader,
      parseResponseLine,
      isTargetDevice,
    }),
    enumerable: false,
    writable: false,
    configurable: false,
  });
})();
