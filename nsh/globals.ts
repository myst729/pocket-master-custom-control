// NSH 的 TSX 运行时/无头测试没有 DOM 的 window；现有业务逻辑以 window.__pocket* 暴露。
// Web 目标里 window 已由浏览器提供且是只读属性，不能覆盖；只在缺失时补一个兼容对象。
if (typeof (globalThis as any).window === "undefined") {
  (globalThis as any).window = globalThis;
}
