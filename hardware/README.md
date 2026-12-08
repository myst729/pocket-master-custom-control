# 固件与硬件资料

本目录存放硬件相关的交付物：预编译固件、烧录脚本，以及硬件原理图。

## 目录内容

| 文件                            | 说明                       |
| ------------------------------- | -------------------------- |
| `_flash.sh`                     | 一键烧录脚本               |
| `esp32c3-sketch.ino.merged.bin` | 预编译固件，见下方「烧录」 |
| `schematic.pdf`                 | 硬件原理图                 |

## 预编译固件

`esp32c3-sketch.ino.merged.bin` 是 ESP32-C3 控制端的预编译固件（**v0.2.4**），随上位机仓库附带，便于不搭 Arduino 环境也能直接烧录。上位机通过 USB 串口配置按键时，设备必须运行这份固件。

## 原理图

`schematic.pdf` 是控制板的原理图，涵盖 ESP32-C3 核心板接口、8 个脚踏键与 FUNCTION 键、三颗 LED、3.7V 锂离子电池（600mAh 软包）+ MCP73831 充电电路和电池分压采样。引脚分配与元件参数也可在[固件 README 的硬件章节](../esp32c3-sketch/README.md#1-硬件与板型)查到。

PCB layout 与 3D 外壳不入库——这部分后续调整空间较大，目前以原理图为准。

## 烧录

本目录已备好一键脚本 `_flash.sh`，使用前请先安装 `esptool` 并确保已将其**加入系统 PATH**：

```bash
sh _flash.sh
```

脚本会先切到自身所在目录，所以从任何位置调用都可以。它实际执行的是：

```bash
esptool --chip esp32c3 --baud 921600 write-flash 0x0 esp32c3-sketch.ino.merged.bin
```

### 关于 esptool

`esptool` 是 Espressif 官方的 Python 工具，不是 Arduino IDE 里直接可用的命令，需要单独装：

- 官方安装文档：[esptool — How to Install](https://docs.espressif.com/projects/esptool/en/latest/esp32/installation.html#how-to-install)
- 需要 Python **3.10 或更新**版本：[python.org/downloads](https://www.python.org/downloads/)
- 装好 Python 后执行：

  ```bash
  pip install esptool
  ```

  若 `pip` 不在 PATH，可改用 `python -m pip install esptool` 或 `pip3 install esptool`。装完用 `esptool version` 验证。

Windows 常见坑：如果提示找不到 `esptool` 命令，把 Python 安装目录下的 `Scripts\` 加进 PATH；微软商店版 Python 可能只有 `python -m esptool` 可用，这种情况下需要手敲完整烧录命令（把 `esptool` 换成 `python -m esptool`），`_flash.sh` 本身仍调用 `esptool`。

不想装 Python 的话，也可以用官方 [GitHub Releases](https://github.com/espressif/esptool/releases) 提供的预编译包，下载后把所在目录加进 PATH；注意预编译包只覆盖部分系统/架构，且可能被杀毒软件误报。

烧录前注意：

1. 装好沁恒（WCH）CH343/CH340 驱动，设备管理器里确认 COM 口。
2. **先在上位机点顶栏“断开设备”释放串口**——页面打开会自动连接已授权端口，端口被占用会导致烧录失败；烧完再点“连接设备”恢复。Arduino 串口监视器同样要关掉。
3. 若一直卡在 `Connecting...`，按住板上 BOOT 键，出现连接信息后松开。

> 不要勾选 `Erase All Flash Before Sketch Upload`，否则会清掉 NVS 里保存的按键配置和蓝牙配对地址。

## 烧录后验证

打开串口监视器（115200 8N1），应看到类似：

```
[固件] pocket-master-custom-control v0.2.4 by Leo DENG
[存储] 已从 NVS 读取按键配置
[蓝牙] 按名称搜索 Pocket Master BLE
```

也可直接打开上位机：顶栏状态变绿、显示“设备已连接”，表格能读出 8 行配置，说明固件正常工作。若提示“设备标识不匹配”或“设备未回应 ping”，检查 **USB CDC On Boot 是否为 Disabled**——本板 USB 走 CH343P 转 UART0，GPIO18/19 悬空。

## 从源码重新编译

改动固件逻辑或协议后需重新编译生成 bin。环境搭建、板型设置和编译步骤见[固件 README](../esp32c3-sketch/README.md)，烧录用固件取编译产物中的 `esp32c3-sketch.ino.merged.bin`，覆盖本目录同名文件即可。

命令行最短写法（把 `arduino-cli` 加入 PATH 后，在 [`esp32c3-sketch/`](../esp32c3-sketch/) 目录里执行）：

```bash
arduino-cli compile --fqbn "esp32:esp32:AirM2M_CORE_ESP32C3:UploadSpeed=921600,CDCOnBoot=default,CPUFreq=160,FlashFreq=80,PartitionScheme=default,DebugLevel=none,EraseFlash=none" -e
```

板型选项写全，产物才和 IDE 编译的等价；`-e` 导出到 `esp32c3-sketch/build/esp32.esp32.AirM2M_CORE_ESP32C3/`。

---

## 相关文档

- 固件源码（Arduino sketch）：[`esp32c3-sketch/`](../esp32c3-sketch/)
- 源码侧文档（硬件、依赖、协议、目录结构）：[`esp32c3-sketch/README.md`](../esp32c3-sketch/README.md)
- 上位机 / 协议文档：[项目 README](../README.md)
- 使用者说明书：[USAGE.md](../USAGE.md)
- 上位机在线版：<https://myst729.github.io/pocket-master-custom-control/>
