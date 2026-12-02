const { app, BrowserWindow, dialog, session } = require("electron");
const path = require("path");

let win = null;

// 渲染进程直接用 Web Serial（navigator.serial），与浏览器版共用同一套传输层，
// 不再需要主进程的 serialport 字节桥。Electron 默认不给串口权限，这里显式放行。
function setupSerialAccess() {
  const ses = session.defaultSession;

  ses.setPermissionCheckHandler((_wc, permission) =>
    permission === "serial" ? true : undefined,
  );

  // 已授权过的串口（navigator.serial.getPorts()）直接放行，省掉每次弹窗。
  // 这同时也让渲染进程的“扫描自动连接”能像桌面版一样枚举全部串口。
  ses.setDevicePermissionHandler((details) => details.deviceType === "serial");

  // navigator.serial.requestPort() 会走到这里，相当于浏览器自带的设备选择框。
  ses.on("select-serial-port", (event, portList, _wc, callback) => {
    event.preventDefault();

    if (portList.length === 0) return callback("");
    if (portList.length === 1) return callback(portList[0].portId);

    const labels = portList.map((p) => p.displayName || p.portName || p.portId);
    dialog
      .showMessageBox(win, {
        type: "question",
        title: "选择串口设备",
        message: "检测到多个串口，请选择要连接的设备",
        buttons: [...labels, "取消"],
        cancelId: labels.length,
        noLink: true,
      })
      .then(({ response }) =>
        callback(response >= labels.length ? "" : portList[response].portId),
      )
      .catch(() => callback(""));
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1080,
    height: 760,
    center: true,
    resizable: false,
    autoHideMenuBar: true,
    title: "Pocket Master Custom Control",
    icon: path.join(__dirname, "..", "assets", "icon.png"),
    backgroundColor: "#14161a",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // 会话层（心跳等）跑在渲染进程，后台不要被节流
    },
  });
  // file:// 在 Electron 里属于安全上下文，Web Serial 可直接用
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
}

app.whenReady().then(() => {
  setupSerialAccess();
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
