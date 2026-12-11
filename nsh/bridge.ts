// 把现有 vanilla 源码里的业务逻辑原样接到 TSX 界面层。
// protocol.js / client.js / transport.js / help.js 均不修改。
import "./globals";
// @ts-ignore - 原项目 JS，通过 window.__pocket* 暴露
import "../src/protocol.js";
// @ts-ignore
import "../src/client.js";
// @ts-ignore
import "../src/transport.js";
// @ts-ignore
import "../src/help.js";

const w = (globalThis as any).window;

export const protocol = w.__pocketProtocol as any;
export const helpHtml: string = w.__pocketHelp?.content || "";

export let api: any = null;

const legacyTransport = (w.__pocketTransport as any)?.createTransport?.();
if (legacyTransport) {
  api = (w.__pocketClient as any).createClient(legacyTransport);
}

/** 平台传输层就绪后替换会话对象（桌面端由 Rust nshm 提供串口）。 */
export function attachApi(next: any) {
  api = next;
}

export function createApiFromTransport(transport: any) {
  return (w.__pocketClient as any).createClient(transport);
}

/** Web Serial 需要用户手势授权；桌面原生串口由 nshm 提供时不需要。 */
export function requiresUserGesture(): boolean {
  return !!api?.requiresUserGesture;
}

/** 当前是否已就绪；未就绪时 UI 显示“当前环境无法访问串口”。 */
export function hasApi(): boolean {
  return !!api;
}
