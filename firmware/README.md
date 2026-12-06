# 预编译固件

`pocket-master-custom-control.bin` 是 ESP32-C3 控制端的预编译固件（**v0.2.2**），随上位机仓库附带，便于不搭 Arduino 环境也能直接烧录。上位机通过 USB 串口配置按键时，设备必须运行这份固件。

- 固件源码（Arduino sketch）：[esp32c3-pocket-master-custom-control](https://github.com/myst729/arduino-playground/tree/master/src/esp32c3-pocket-master-custom-control)
- 源码侧文档（硬件、依赖、协议、目录结构）：见源码目录的 `README.md`
- 上位机 / 协议文档：[项目 README](../README.md)
- 上位机在线版：<https://myst729.github.io/pocket-master-custom-control/>

## 烧录

需要 Python 版 `esptool`（`pip install esptool`）。

```bash
esptool --chip esp32c3 --baud 921600 write-flash 0x0 pocket-master-custom-control.bin
```

烧录前注意：

1. 装好沁恒（WCH）CH343/CH340 驱动，设备管理器里确认 COM 口。
2. **先在上位机点顶栏“断开设备”释放串口**——页面打开会自动连接已授权端口，端口被占用会导致烧录失败；烧完再点“连接设备”恢复。Arduino 串口监视器同样要关掉。
3. 若一直卡在 `Connecting...`，按住板上 BOOT 键，出现连接信息后松开。

> 不要勾选 `Erase All Flash Before Sketch Upload`，否则会清掉 NVS 里保存的按键配置和 BLE 配对地址。

## 烧录后验证

打开串口监视器（115200 8N1），应看到类似：

```
[固件] pocket-master-custom-control v0.2.2 by Leo DENG
[存储] 已从 NVS 读取按键配置
[蓝牙] 按名称搜索 Pocket Master BLE
```

也可直接打开上位机：顶栏状态变绿、显示“设备已连接”，表格能读出 8 行配置，说明固件正常工作。若提示“设备标识不匹配”或“设备未回应 ping”，检查 **USB CDC On Boot 是否为 Disabled**——本板 USB 走 CH343P 转 UART0，GPIO18/19 悬空。

## 从源码重新编译

改动固件逻辑或协议后需用 Arduino IDE 重新编译生成 bin：板型选 `esp32:esp32:AirM2M_CORE_ESP32C3`，`USB CDC On Boot` 保持 Disabled，其余设置见源码 README。把编译得到的 bin 覆盖本目录同名文件即可；同时更新上面标注的版本号。
