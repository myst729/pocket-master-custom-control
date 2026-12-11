// 平台无关的设备会话层：请求排队、响应匹配、心跳、扫描自动连接。
// 它不认识具体串口实现，只依赖一个 transport 对象（见 src/transport.js）：
//   list()        -> Promise<[{ id, label, vendorId, manufacturer, pnpId }]>  只枚举，不打开端口
//   open(id)      -> Promise<void>   打开失败时抛错
//   write(text)   -> Promise<void>  写入失败时 reject，不能只吞掉错误
//   close()       -> Promise<void>
//   onData(cb) / onError(cb) / onClose(cb)
//   requestPort?() -> Promise<{ id, label } | null>   需要用户手势选设备时使用（Web Serial）
//   requiresUserGesture -> boolean
//
// 通过 window.__pocketClient.createClient() 提供会话层工厂，UI 层只需依赖这一个对象。
// 包一层 IIFE，避免与其他以 <script> 方式共存的模块发生顶层名字冲突。
(function () {
  // 端口评分与传输层标签共用协议层的 DEVICE.VENDORS，改硬件只改 src/protocol.js 的 DEVICE
  const { VENDORS } = window.__pocketProtocol.DEVICE;

  // CH343P 的 DTR/RTS 接了 EN/BOOT，主机打开串口时可能使 ESP32 复位，留出稳定时间
  const OPEN_SETTLE_MS = 900;
  const PING_TIMEOUT_MS = 1500; // 单条 ping 等待响应的超时
  const PING_ATTEMPTS = 2; // 一次探测最多 ping 几次，避开刚开 ports 的启动窗口
  const PING_RETRY_MS = 250;
  const PROBE_BUDGET_MS = 4800; // 单次探测（含打开端口 + 重试）的总预算
  const HEARTBEAT_MS = 2000; // 已连接后每隔多久 ping 一次
  const HEARTBEAT_TIMEOUT_MS = 1200;
  const HEARTBEAT_MAX_FAILS = 2; // 心跳连续失败几次判定为已断开
  const REQUEST_TIMEOUT_MS = 1500; // 单条命令等待响应的默认超时

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // 按 DEVICE.VENDORS 的权重给端口打分；其他端口保留低权重，
  // 因为真正的设备校验靠 ping 响应里的 product，排序只影响尝试顺序。
  function portScore(p) {
    const text =
      `${p.manufacturer || ""} ${p.label || ""} ${p.pnpId || ""}`.toLowerCase();
    const vid = String(p.vendorId || "").toLowerCase();
    let score = 0;
    for (const v of VENDORS) {
      if (vid === v.hex) score += v.vidScore;
      if (v.hints.some((h) => text.includes(h))) score += v.hintScore;
    }
    if (text.includes("usb")) score += 1;
    return score;
  }

  function createClient(transport) {
    const listeners = { status: [], line: [], tx: [], closed: [], error: [] };
    const emit = (name, payload) => {
      for (const cb of listeners[name]) cb(payload);
    };

    const reader = window.__pocketProtocol.createLineReader();
    let pending = null; // { resolve, reject, quiet, timer }
    let queue = Promise.resolve();
    let autoConnecting = false;
    let choosing = false; // 用户正在系统弹窗里选设备，后台扫描必须暂停
    let activeSession = false; // 已建立并保持会话（阻止后台扫描重复占用端口）
    let heartbeatTimer = null;
    let heartbeatFails = 0;
    let opChain = Promise.resolve(); // 端口操作串行化：同一时刻只能有一个流程操作串口
    let currentPortId = null; // 当前会话占用的端口 id，用于识别“又选了同一台”
    let sessionInfo = null; // 当前会话的连接信息，选到同一台时直接复用，不再断开重连

    // 串口是独占资源：后台自动扫描（autoconnect）与用户手选（choosePort）必须串行，
    // 否则后台扫描会在用户探测的窗口里把端口关掉，导致误判“非目标设备”。
    function exclusive(fn) {
      const run = opChain.then(fn, fn);
      opChain = run.then(
        () => {},
        () => {},
      );
      return run;
    }

    transport.onData((chunk) => {
      for (const line of reader.push(chunk)) {
        const obj = window.__pocketProtocol.parseResponseLine(line);
        if (obj !== null && pending) {
          const p = pending;
          pending = null;
          clearTimeout(p.timer);
          if (!p.quiet) emit("line", line); // 心跳等静默请求不回显
          p.resolve(obj);
        } else {
          emit("line", line);
        }
      }
    });
    transport.onError((msg) => emit("error", msg));
    transport.onClose(() => {
      // 用户正在系统选择框里操作：绝不能清理当前会话。
      // 浏览器弹框期间可能把已打开的端口报成 disconnect，若此时 closeSession，
      // 用户点“取消”后会话已被作废、心跳也停了，已连设备就等于被断开。
      if (choosing) return;
      closeSession("串口已断开");
      if (!autoConnecting) emit("closed"); // 探测过程中的开关端口不算断开
    });

    // 清理会话状态（不主动关端口）
    function closeSession(reason) {
      stopHeartbeat();
      activeSession = false;
      currentPortId = null;
      sessionInfo = null;
      if (pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(reason || "串口已关闭"));
        pending = null;
      }
      reader.reset();
    }

    async function closePort(reason) {
      closeSession(reason);
      try {
        await transport.close();
      } catch (_) {
        /* 忽略关闭失败 */
      }
    }

    async function openPort(id, settleMs) {
      await closePort();
      await transport.open(id);
      await sleep(settleMs);
    }

    // 单命令 = 单响应，串行排队，避免响应错位。quiet=true 时不向界面回显收发内容（如心跳）。
    function request(cmdObj, timeoutMs = REQUEST_TIMEOUT_MS, opts = {}) {
      const quiet = !!opts.quiet;
      const run = async () => {
        const line = JSON.stringify(cmdObj);
        let p;
        const reply = new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => {
              if (pending === p) pending = null;
              reject(new Error("等待设备响应超时"));
            },
            Math.max(1, timeoutMs),
          );
          p = { resolve, reject, quiet, timer };
          pending = p;
        });
        try {
          if (!quiet) emit("tx", line);
          await transport.write(line + "\n");
        } catch (e) {
          clearTimeout(p.timer);
          if (pending === p) pending = null;
          throw e;
        }
        return reply;
      };

      const result = queue.then(run, run);
      queue = result.catch(() => {});
      return result;
    }

    function stopHeartbeat() {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      heartbeatFails = 0;
    }

    // 已连接后持续 ping：设备被拔掉时端口不一定触发 close，靠心跳兜底。
    function startHeartbeat() {
      stopHeartbeat();
      heartbeatTimer = setInterval(async () => {
        if (choosing) return; // 用户正在选设备：选择框可能阻塞读写，期间的超时不算掉线
        if (pending) return; // 有命令在途时跳过本次心跳

        let ok = false;
        try {
          const res = await request({ cmd: "ping" }, HEARTBEAT_TIMEOUT_MS, {
            quiet: true,
          });
          ok = window.__pocketProtocol.isTargetDevice(res);
        } catch (_) {
          ok = false;
        }

        if (ok) {
          heartbeatFails = 0;
          return;
        }
        if (++heartbeatFails < HEARTBEAT_MAX_FAILS) return;

        stopHeartbeat();
        await closePort("设备无响应");
        emit("closed");
      }, HEARTBEAT_MS);
    }

    // 带明确原因的探测错误，UI 才能区分“没回应/打开失败/标识不匹配”。
    function probeError(code, message) {
      const err = new Error(message);
      err.code = code;
      return err;
    }

    async function probe(id) {
      const deadline = Date.now() + PROBE_BUDGET_MS;
      try {
        await openPort(id, OPEN_SETTLE_MS);
      } catch (e) {
        throw probeError("open-failed", `打开串口失败：${e.message || e}`);
      }

      let lastErr = null;
      for (let attempt = 0; attempt < PING_ATTEMPTS; attempt++) {
        const budget = Math.min(PING_TIMEOUT_MS, deadline - Date.now());
        if (budget <= 0) break;
        try {
          const res = await request({ cmd: "ping" }, budget, { quiet: true });
          if (window.__pocketProtocol.isTargetDevice(res)) return res;
          lastErr = probeError(
            "non-target",
            `设备标识不匹配（收到 ${JSON.stringify(res && res.product)}）`,
          );
        } catch (e) {
          lastErr = probeError("timeout", "设备没有回应 ping");
        }
        if (attempt + 1 < PING_ATTEMPTS) await sleep(PING_RETRY_MS);
      }

      throw lastErr || probeError("timeout", "探测超时");
    }

    // 单次扫描：枚举所有串口，逐个探测。成功即返回；都没找到则返回 ok:false。
    // 调用方（UI 层）会每隔 1 秒再调一次，形成“持续尝试连接”。
    async function autoconnect() {
      if (activeSession || choosing) return { ok: false, reason: "busy" };
      return exclusive(async () => {
        if (activeSession || choosing) return { ok: false, reason: "busy" };
        autoConnecting = true;
        try {
          let ports = [];
          try {
            ports = await transport.list();
          } catch (_) {
            ports = [];
          }
          ports.sort((a, b) => portScore(b) - portScore(a));

          for (const p of ports) {
            emit("status", { phase: "trying", path: p.label || p.id });
            try {
              const res = await probe(p.id);
              activeSession = true;
              currentPortId = p.id;
              sessionInfo = {
                path: p.label || p.id,
                product: res.product || "",
                version: res.version || "",
                verbose: res.verbose === true,
              };
              startHeartbeat();
              return Object.assign({ ok: true }, sessionInfo);
            } catch (_) {
              await closePort();
            }
          }
        } finally {
          autoConnecting = false;
        }

        await closePort();
        return { ok: false, reason: "not-found" };
      });
    }

    // 需要用户手势的平台（Web Serial）：弹出系统设备选择框并连接。
    // requestPort() 必须在 click 调用栈里执行，所以不能放进 exclusive 里等待。
    // 已连接时允许调用以切换到另一台设备；但取消、选到同一台、选择失败时
    // 都保持原连接不变，只有确实选中了新设备才关闭旧端口。
    async function choosePort() {
      if (typeof transport.requestPort !== "function")
        return { ok: false, reason: "unsupported" };

      // 弹框会阻塞串口读写，心跳 ping 在这段时间超时不该被判成掉线。
      // 记下当前会话，取消后原样恢复；choosing 期间 onClose/心跳都已让路。
      const hadSession = activeSession;
      const hadInfo = sessionInfo;
      stopHeartbeat();

      choosing = true;
      let picked;
      try {
        picked = await transport.requestPort(); // { id, label }，取消则为 null
      } catch (e) {
        choosing = false;
        if (hadSession && activeSession) startHeartbeat();
        return {
          ok: false,
          reason: "picker-failed",
          error: e.message || String(e),
        };
      }
      if (!picked) {
        // 取消：端口一下都没碰，恢复心跳即可，UI 会保持“已连接”显示。
        choosing = false;
        if (hadSession && activeSession) startHeartbeat();
        return { ok: false, reason: "canceled" };
      }
      if (hadSession && activeSession && picked.id === currentPortId) {
        // 又选了同一台：无需断开重连，直接复用会话信息。
        choosing = false;
        startHeartbeat();
        return Object.assign({ ok: true }, hadInfo || {});
      }

      // 等已在进行的后台探测结束后再独占端口，避免它在探测窗口里把端口关掉。
      return exclusive(async () => {
        autoConnecting = true;
        try {
          // probe() 里的 openPort() 会先 closePort()，所以已连接的旧会话会在此被替换。
          const res = await probe(picked.id);
          activeSession = true;
          currentPortId = picked.id;
          sessionInfo = {
            path: picked.label || picked.id,
            product: res.product || "",
            version: res.version || "",
            verbose: res.verbose === true,
          };
          startHeartbeat();
          return Object.assign({ ok: true }, sessionInfo);
        } catch (e) {
          // 只有真正选中新设备并进入探测后，旧会话才可能被关闭；
          // 若探测前旧会话仍在（如 openPort 之前就失败），恢复它以保持连接。
          choosing = false;
          autoConnecting = false;
          if (hadSession && activeSession) {
            startHeartbeat();
            return {
              ok: false,
              reason: e.code || "not-target",
              error: e.message || String(e),
              keptConnection: true,
            };
          }
          await closePort();
          return {
            ok: false,
            reason: e.code || "not-target",
            error: e.message || String(e),
          };
        } finally {
          choosing = false;
          autoConnecting = false;
        }
      });
    }

    // 主动断开：设备重启或用户完成复位引导后，用它立刻让 UI 进入重新查找流程
    async function disconnect() {
      await closePort("主动断开");
      emit("closed");
    }

    return {
      requiresUserGesture: !!transport.requiresUserGesture,
      // 只枚举端口、不打开：暂停态下用它监听重新插拔，避免 DTR/RTS 抖动唤醒休眠设备
      list: () => transport.list(),
      autoconnect,
      choosePort,
      disconnect,
      request,
      onStatus: (cb) => listeners.status.push(cb),
      onLine: (cb) => listeners.line.push(cb),
      onTx: (cb) => listeners.tx.push(cb),
      onClosed: (cb) => listeners.closed.push(cb),
      onError: (cb) => listeners.error.push(cb),
    };
  }

  Object.defineProperty(window, "__pocketClient", {
    value: Object.freeze({ createClient }),
    enumerable: false,
    writable: false,
    configurable: false,
  });
})();
