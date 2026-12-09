const { app, BrowserWindow, dialog, session, shell } = require("electron");
const path = require("path");

// 窗口外观集中在这里，调整时不用翻 createWindow()。
// backgroundColor 必须在此指定（首帧 CSS 还没加载），值需与 style.css 的 --bg 一致。
const WINDOW_CONFIG = Object.freeze({
  WIDTH: 1080,
  HEIGHT: 750,
  TITLE: "Pocket Master Custom Control",
  BACKGROUND: "#14161a",
  ICON: path.join(__dirname, "assets", "icon.png"),
  PAGE: path.join(__dirname, "index.html"),
});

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
    width: WINDOW_CONFIG.WIDTH,
    height: WINDOW_CONFIG.HEIGHT,
    center: true,
    resizable: false,
    autoHideMenuBar: true,
    title: WINDOW_CONFIG.TITLE,
    icon: WINDOW_CONFIG.ICON,
    backgroundColor: WINDOW_CONFIG.BACKGROUND,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // 会话层（心跳等）跑在渲染进程，后台不要被节流
    },
  });
  // 外链交给系统默认浏览器。Electron 默认会在应用内新开窗口加载网页，
  // 这里拦下 target="_blank" 的窗口请求，只放行 http(s)，其余一律拒绝。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // file:// 在 Electron 里属于安全上下文，Web Serial 可直接用
  win.loadFile(WINDOW_CONFIG.PAGE);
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
