// Web 目标没有原生串口；nsh.json 的 resolve.alias 只在这个目标用它让动态导入通过编译。
// 真正运行路径不会调用它：App.tsx 只在 windows/macOS/Linux 才加载桌面 transport。
const unavailable = () => {
  throw new Error("Web 目标不支持原生串口，应使用 Web Serial");
};

export const PocketSerial = {
  list: () => "[]",
  open: unavailable,
  write: unavailable,
  readBytes: () => "[]",
  takeEvents: () => "[]",
  close: () => {},
};
