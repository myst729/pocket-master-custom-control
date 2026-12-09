// 传输层：Electron 与浏览器共用同一套 Web Serial（navigator.serial），供 src/client.js 使用。
// 仅桌面版 Chrome / Edge 支持，且要求安全上下文（https / localhost；Electron 里 file:// 也算安全上下文）。
//
// 统一接口（契约见 src/client.js 顶部注释）：
//   list()             -> Promise<[{ id, label, vendorId, manufacturer, pnpId }]>
//   open(id)           -> Promise<void>
//   write(text)        -> void
//   close()            -> Promise<void>
//   onData(cb) / onError(cb) / onClose(cb)
//   requestPort?()     -> Promise<{ id, label } | null>
//   requiresUserGesture
//
// 包一层 IIFE，避免与其他以 <script> 方式共存的模块发生顶层名字冲突。
(function () {
  // 硬件标识（VID / 芯片名 / 波特率）统一由协议层提供，改硬件只改 src/protocol.js 的 DEVICE
  const { BAUD_RATE, VENDORS } = window.__pocketProtocol.DEVICE;
  const OPEN_TIMEOUT_MS = 3000; // 打开端口本身的超时

  // Electron 主进程已在 session 上用 setDevicePermissionHandler 对所有 serial 设备
  // 无条件放行（见 src/electron.js），getPorts() 能直接列出串口并打开，
  // 不需要用户手势点“选择设备”。浏览器版则必须手势授权，保持 true。
  const isElectron =
    typeof navigator !== "undefined" && /Electron\//.test(navigator.userAgent);

  function makeEmitter() {
    const cbs = { data: [], error: [], close: [] };
    return {
      onData: (cb) => cbs.data.push(cb),
      onError: (cb) => cbs.error.push(cb),
      onClose: (cb) => cbs.close.push(cb),
      emit: (name, payload) => {
        for (const cb of cbs[name]) cb(payload);
      },
    };
  }

  // ---------------- Web Serial ----------------

  function createWebSerialTransport() {
    const bus = makeEmitter();
    const hex = (n) => Number(n).toString(16).padStart(4, "0");

    // navigator.serial 给的是 SerialPort 对象而不是路径，这里自己维护 id <-> 对象映射
    const idOf = new Map();
    const portOf = new Map();
    let seq = 0;

    let port = null;
    let reader = null;
    let closing = false;
    let decoder = null;
    let writeChain = Promise.resolve();

    // 用 DEVICE.VENDORS 匹配 VID 生成标签；未收录的 VID 仍按通用串口显示
    function labelOf(p) {
      const info = (p && p.getInfo && p.getInfo()) || {};
      if (!info.usbVendorId) return "串口设备";
      const vendor = VENDORS.find((v) => v.vid === info.usbVendorId);
      const name = vendor ? vendor.label : "串口";
      return `${name} (${hex(info.usbVendorId)}:${hex(info.usbProductId)})`;
    }

    function ensureId(p) {
      if (!idOf.has(p)) {
        const id = "p" + ++seq;
        idOf.set(p, id);
        portOf.set(id, p);
      }
      return idOf.get(p);
    }

    function onDisconnect() {
      if (closing) return;
      port = null;
      bus.emit("close");
    }

    // 持续读：数据块可能在任何位置被切开，交给 core 的分行器去拼
    async function readLoop(p) {
      while (port === p && p.readable) {
        reader = p.readable.getReader();
        try {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) bus.emit("data", decoder.decode(value, { stream: true }));
        } catch (e) {
          if (!closing) bus.emit("error", e.message || String(e));
          break;
        } finally {
          reader.releaseLock();
        }
      }
    }

    return {
      // Electron 权限已由主进程放行，无需手势；浏览器必须用户手势授权
      requiresUserGesture: !isElectron,

      async list() {
        if (!navigator.serial) return [];
        const ports = await navigator.serial.getPorts(); // 已授权过的端口，无需用户手势
        return ports.map((p) => {
          const info = (p.getInfo && p.getInfo()) || {};
          return {
            id: ensureId(p),
            label: labelOf(p),
            vendorId: info.usbVendorId ? hex(info.usbVendorId) : "",
            manufacturer: "",
            pnpId: "",
          };
        });
      },

      async open(id) {
        const p = portOf.get(id);
        if (!p) throw new Error("未找到该串口");

        await Promise.race([
          p.open({
            baudRate: BAUD_RATE,
            dataBits: 8,
            stopBits: 1,
            parity: "none",
            flowControl: "none",
          }),
          new Promise((_, reject) =>
            setTimeout(
              () => reject(new Error("打开串口超时")),
              OPEN_TIMEOUT_MS,
            ),
          ),
        ]);

        port = p;
        closing = false;
        decoder = new TextDecoder();
        p.addEventListener("disconnect", onDisconnect);
        // 尽量避免主机侧 DTR/RTS 抖动影响芯片
        try {
          await p.setSignals({
            dataTerminalReady: false,
            requestToSend: false,
          });
        } catch (_) {
          /* 部分平台不支持设置信号线，忽略 */
        }
        readLoop(p);
      },

      // 返回 Promise：写失败要让上层 request() 立刻知道，而不是等响应超时。
      // 链头先 catch，避免一次写失败毒化后续所有写操作。
      write(text) {
        writeChain = writeChain
          .catch(() => {})
          .then(async () => {
            if (!port) throw new Error("串口未打开");
            const w = port.writable.getWriter();
            try {
              await w.write(new TextEncoder().encode(text));
            } finally {
              w.releaseLock();
            }
          });
        return writeChain;
      },

      async close() {
        closing = true;
        const p = port;
        port = null;
        if (!p) return;
        p.removeEventListener("disconnect", onDisconnect);
        try {
          if (reader) await reader.cancel();
        } catch (_) {
          /* 忽略 */
        }
        reader = null;
        try {
          await p.close();
        } catch (_) {
          /* 忽略关闭失败 */
        }
      },

      // 必须在用户手势（click）中直接调用，否则浏览器会拒绝
      async requestPort() {
        if (!navigator.serial) return null;
        const p = await navigator.serial.requestPort();
        return { id: ensureId(p), label: labelOf(p) };
      },

      onData: bus.onData,
      onError: bus.onError,
      onClose: bus.onClose,
    };
  }

  // ---------------- Tauri ----------------
  // Tauri 不暴露 navigator.serial，串口由 Rust 侧 serialport-rs 直接管理
  // （打开后 RTS 复位脉冲，复刻 Web Serial 的硬件时序，见 src-tauri/src/serial.rs）。
  // 这里只做薄封装：invoke 调命令，setInterval 轮询事件，契约与 Web Serial 版一致。
  function createTauriTransport() {
    const bus = makeEmitter();
    const invoke = window.__TAURI_INTERNALS__.invoke;
    let pollTimer = null;

    // 事件轮询：Rust worker 把字节/状态/错误排进队列，这里定期取走分发。
    // 20ms 足够跟上固件 banner 与心跳，开销可忽略。
    async function poll() {
      try {
        const events = await invoke("serial_drain");
        for (const e of events) {
          switch (e.type) {
            case "data":
              bus.emit("data", e.text);
              break;
            case "status":
              // 状态提示走日志：前端 client 只认 data/error/close，这里借用 error 通道的
              // 静默级别不合适，故直接忽略；真正需要展示的启动信息固件已自己打印。
              break;
            case "error":
              bus.emit("error", e.text);
              break;
            case "closed":
              bus.emit("close");
              break;
          }
        }
      } catch (_) {
        /* 轮询期间窗口卸载/命令未就绪，忽略 */
      }
    }

    function startPoll() {
      if (!pollTimer) pollTimer = setInterval(poll, 20);
    }
    function stopPoll() {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }

    return {
      requiresUserGesture: false,

      async list() {
        const ports = await invoke("serial_list");
        return ports.map((p) => ({
          id: p.id,
          label: p.label,
          vendorId: p.vendor_id,
          manufacturer: p.manufacturer,
          pnpId: p.pnp_id,
        }));
      },

      async open(id) {
        await invoke("serial_open", { path: id });
        startPoll();
      },

      write(text) {
        return invoke("serial_write", { text });
      },

      async close() {
        await invoke("serial_close");
        stopPoll();
      },

      onData: bus.onData,
      onError: bus.onError,
      onClose: bus.onClose,
    };
  }

  // Tauri 下所有 target="_blank" 的 <a> 交给系统默认浏览器（对齐 Electron）。
  // Web 版浏览器 / Electron 版由各自处理，这里只在 Tauri 下拦截。
  function isTauri() {
    return !!(window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke);
  }
  if (isTauri()) {
    document.addEventListener("click", (ev) => {
      const a =
        ev.target &&
        ev.target.closest &&
        ev.target.closest("a[target='_blank']");
      if (!a || !a.href) return;
      ev.preventDefault();
      window.__TAURI_INTERNALS__
        .invoke("open_external", { url: a.href })
        .catch(() => {});
    });
  }

  // 环境检测：Tauri > Web Serial > null
  function createTransport() {
    if (isTauri()) {
      return createTauriTransport();
    }
    if (typeof navigator !== "undefined" && navigator.serial) {
      return createWebSerialTransport();
    }
    return null;
  }

  Object.defineProperty(window, "__pocketTransport", {
    value: Object.freeze({ createTransport }),
    enumerable: false,
    writable: false,
    configurable: false,
  });
})();
