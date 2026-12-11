// 桌面端串口传输层：把原生模块包装成 src/client.js 约定的 transport 接口。
// 不修改既有业务逻辑；Web 目标不会创建这个对象，仍用 src/transport.js 的 Web Serial。
import { PocketSerial } from "pocket-serial";

const BAUD_RATE = 115200;
const POLL_MS = 20;

type Callback = (payload?: any) => void;

export function createDesktopTransport() {
  const cbs: Record<string, Callback[]> = { data: [], error: [], close: [] };
  const emit = (name: string, payload?: any) => {
    for (const cb of cbs[name] || []) cb(payload);
  };
  let decoder = new TextDecoder("utf-8");

  const timer = setInterval(() => {
    const bytes = JSON.parse(PocketSerial.readBytes()) as number[];
    if (bytes.length) {
      emit("data", decoder.decode(new Uint8Array(bytes), { stream: true }));
    }
    const events = JSON.parse(PocketSerial.takeEvents()) as string[];
    for (const event of events) {
      if (event.startsWith("close:")) emit("close");
      else if (event.startsWith("error:")) emit("error", event.slice(6));
    }
  }, POLL_MS);

  return {
    requiresUserGesture: false,
    async list() {
      return JSON.parse(PocketSerial.list()) as Array<{
        id: string;
        label: string;
        vendorId: string;
        productId: string;
        manufacturer: string;
        pnpId: string;
      }>;
    },
    async open(id: string) {
      PocketSerial.open(id, BAUD_RATE);
      decoder = new TextDecoder("utf-8");
    },
    write(text: string) {
      PocketSerial.write(text);
    },
    async close() {
      PocketSerial.close();
    },
    onData(cb: Callback) {
      cbs.data.push(cb);
    },
    onError(cb: Callback) {
      cbs.error.push(cb);
    },
    onClose(cb: Callback) {
      cbs.close.push(cb);
    },
    dispose() {
      clearInterval(timer);
    },
  };
}
