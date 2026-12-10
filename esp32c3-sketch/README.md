# ESP32-C3 Pocket Master 自定义控制端固件

跑在合宙 AirM2M ESP32-C3 核心板上的 BLE-MIDI 客户端：主动配对 `Pocket Master BLE`，把 8 个按键映射为可配置的 MIDI CC，通过 USB 串口接收行式 JSON 配置。本 README 说明如何在 Arduino IDE 里从零搭建环境、编译烧录，以及烧录后怎么确认它在正常工作。

- 上位机在线地址：[https://myst729.github.io/pocket-master-custom-control/](https://myst729.github.io/pocket-master-custom-control/)

## 目录

- [1. 硬件与板型](#1-硬件与板型)
  - [引脚定义（都在 `.ino` 顶部，按实际硬件改宏即可）](#引脚定义都在-ino-顶部按实际硬件改宏即可)
- [2. 开发环境依赖](#2-开发环境依赖)
  - [2.1 开发板支持包](#21-开发板支持包)
  - [2.2 库（`工具 → 管理库`）](#22-库工具--管理库)
- [3. 开发板设置（Arduino IDE 的"工具"菜单）](#3-开发板设置arduino-ide-的工具菜单)
- [4. 编译与烧录](#4-编译与烧录)
- [5. 串口配置协议（手动调试用）](#5-串口配置协议手动调试用)
- [6. 配对与运行状态](#6-配对与运行状态)
- [7. 常见问题](#7-常见问题)
- [8. 目录结构](#8-目录结构)

---

## 1. 硬件与板型

| 项目         | 说明                                                                               |
| ------------ | ---------------------------------------------------------------------------------- |
| 开发板       | 合宙 AirM2M ESP32-C3 核心板（4 MB Flash，ESP32-C3 RISC-V）                         |
| Arduino 板型 | `AirM2M Core ESP32C3`，FQBN 为 `esp32:esp32:AirM2M_CORE_ESP32C3`                   |
| USB 转串口   | 板载 CH343P，接 ESP32-C3 的 UART0（GPIO20/21）                                     |
| 串口波特率   | 115200                                                                             |
| 供电 / 电池  | 3.7V 锂离子电池（600mAh 软包）+ MCP73831 充电管理；电池电压经 820K/820K 分压进 ADC |

> 这块板的 GPIO18/19（ESP32-C3 原生 USB 引脚）在板上是悬空的，USB 走的是 CH343P。因此 **"USB CDC On Boot" 必须保持 Disabled**，开了也没用。
>
> Windows 下如果设备管理器里看不到 COM 口，先安装沁恒（WCH）CH343/CH340 系列 USB 转串口驱动。

### 引脚定义（都在 `.ino` 顶部，按实际硬件改宏即可）

| 功能                             | GPIO             | 备注                                                                                    |
| -------------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| KEY1 / KEY2 / KEY3 / KEY4        | 7 / 6 / 8 / 13   | 按下为低电平，内部上拉                                                                  |
| KEY5 / KEY6 / KEY7 / KEY8        | 10 / 3 / 19 / 18 | 同上                                                                                    |
| FUNCTION                         | 5                | 藏在外壳小孔里，需牙签触发：短按切演出模式；长按 3 秒清配对地址并重启（**按键表不变**） |
| 电池分压 ADC                     | 2                | 分压比由 `BATTERY_ADC_RESISTOR_V/G` 配置                                                |
| 充电检测（MCP73831 STAT）        | 4                | 低电平表示正在充电                                                                      |
| 低电量 LED / 充电 LED / 配对 LED | 0 / 1 / 12       | 高电平点亮、LEDC PWM 驱动；灭/慢闪/快闪/呼吸四态 + 长按渐亮进度条                       |

如果你的按键、LED 或分压电阻和上面不一致，直接改 `esp32c3-sketch.ino` 顶部的宏后重新编译烧录，其他模块不用动。

---

## 2. 开发环境依赖

### 2.1 开发板支持包

1. Arduino IDE 2.x（本机验证版本对应的 IDE 自带 arduino-cli 即可）。
2. `文件 → 首选项 → 附加开发板管理器网址`，加入：

   ```
   https://espressif.github.io/arduino-esp32/package_esp32_index.json
   ```

3. `工具 → 开发板 → 开发板管理器`，搜索 `esp32`，安装 **esp32 by Espressif Systems**。本工程验证过的版本是 **4.0.0**（更老版本可能没有这块板型，更新版本未逐一验证）。

### 2.2 库（`工具 → 管理库`）

| 库名（库管理器里的名字）               | 验证版本 | 用途                                |
| -------------------------------------- | -------- | ----------------------------------- |
| BLE-MIDI（作者 lathoub）               | 2.2      | BLE-MIDI 传输层模板与 `MIDI.h` 对接 |
| NimBLE-Arduino（作者 h2zero）          | 2.6.0    | 蓝牙协议栈                          |
| Arduino_JSON（作者 Arduino）           | 0.2.2    | 串口配置协议的 JSON 解析 / 生成     |
| MIDI Library（作者 FortySevenEffects） | 5.0.2    | BLE-MIDI 的依赖                     |

BLE-MIDI 2.2 的库元数据把 `ArduinoBLE` 列为依赖，库管理器可能会提示安装；本工程走 NimBLE 分支，源码从未 include ArduinoBLE、它也不参与编译，所以可装可不装（CI 不显式安装它，由 `lib install` 自动处理依赖）。

注意两个容易踩的坑：

- **是 `Arduino_JSON`，不是 `ArduinoJson`**（bblanchon 那个）。包名写错会导致 `#include <Arduino_JSON.h>` 找不到。
- **不要删除或改写项目目录里的 `ble_midi_client.h`**。BLE-MIDI 2.2 自带的 ESP32 客户端头是按 NimBLE 1.x API 写的，和 NimBLE 2.x 不兼容；这个本地副本已适配 2.6.0，并由 `.ino` 直接引用，不修改已安装的库文件。如果以后升级 NimBLE 大版本，可能需要按同样方式重新适配这个副本。

---

## 3. 开发板设置（Arduino IDE 的"工具"菜单）

| 菜单项                               | 选择                        | 说明                             |
| ------------------------------------ | --------------------------- | -------------------------------- |
| 开发板                               | esp32 → AirM2M Core ESP32C3 | 找不到就检查支持包版本和附加网址 |
| Upload Speed                         | 921600                      | 上传不稳定时降到 115200          |
| USB CDC On Boot                      | **Disabled**                | 必须；本板 USB 是 CH343P 转 UART |
| CPU Frequency                        | 160 MHz (WiFi)              | 默认                             |
| Flash Frequency                      | 80 MHz                      | 默认                             |
| Partition Scheme                     | Default 4MB with spiffs     | 默认，固件远小于 1.2 MB APP 分区 |
| Core Debug Level                     | None                        | 排障时可临时改                   |
| Erase All Flash Before Sketch Upload | Disabled                    | 不要随便开，会清掉 NVS 配置      |
| Port                                 | CH343P 对应的 COM 口        | 装好驱动后才会出现               |

命令行编译见第 4 节。

---

## 4. 编译与烧录

1. 用 Arduino IDE 打开本目录的 `esp32c3-sketch.ino`。**文件夹名要和 `.ino` 文件名保持一致**，Arduino IDE 对此有硬性要求；改名时两者一起改。本 sketch 随上位机仓库放在 `esp32c3-sketch/`，不依赖默认 sketches 目录。
2. 按第 2、3 节装好支持包和库，选好板型与端口。
3. 打开 `esp32c3-sketch.ino`，点"验证"编译，再点"上传"。
4. 合宙板一般能自动进入下载模式；如果一直卡在 `Connecting...`，按住板上 BOOT 键，等日志出现连接信息后松开。
5. 打开串口监视器，波特率设 **115200**。正常启动会看到类似：

   ```
   [蓝牙] 按名称搜索 Pocket Master BLE
   ```

   如果之前连过，会显示：

   ```
   [蓝牙] 按已学习地址回配 aa:bb:cc:dd:ee:ff
   ```

   配对/断开时也会输出相应事件。扫描细节默认不打印，按第 2 节打开 `BLEMIDI_SCAN_DEBUG` 可看到广播设备。

也可以用命令行编译，等价于 IDE 里的"导出编译的二进制"。

- Linux / macOS / Windows Git Bash：`sh _build.sh`
- 已装 Node 的话，也可在上位机项目根执行 `npm run build:firmware`（等价于直接执行本目录的 `sh _build.sh`，需要环境里有 `sh`）

脚本假定 `arduino-cli` 已在 PATH 中，不依赖固定安装路径；完整 FQBN 直接写在 `_build.sh` 里，不依赖额外板型配置文件。

想在命令行手敲也可以（把 `arduino-cli` 加入 PATH 后，在本目录执行）：

```bash
arduino-cli compile --fqbn "esp32:esp32:AirM2M_CORE_ESP32C3:UploadSpeed=921600,CDCOnBoot=default,CPUFreq=160,FlashFreq=80,PartitionScheme=default,DebugLevel=none,EraseFlash=none" -e
```

板型选项写全，产物才和 IDE 编译的等价（只写裸 FQBN 也能编译，但固件里嵌的 FQBN 字符串不同）。`-e` 把产物导出到本目录下的 `build/esp32.esp32.AirM2M_CORE_ESP32C3/`，其中的 `esp32c3-sketch.ino.merged.bin` 即烧录用固件。

---

## 5. 串口配置协议（手动调试用）

USB 串口为 115200 8N1，每行一个 JSON，以 `\n` 结束。配置通常由配套上位机（Web / Electron 版）自动完成，手动调试可直接在串口监视器里发：

```json
{"cmd":"ping"}
{"cmd":"get"}
{"cmd":"set","key":1,"cc":24,"value":0,"channel":1}
```

完整的 14 条命令、字段取值范围、应答格式与错误码见[主 README 第 4 节（命令一览）](../README.md#4-命令一览)与[第 5 节（请求 / 响应示例）](../README.md#5-请求--响应示例)；默认按键表与 `254` / `255` 特殊值语义见[第 2 节（数据模型）](../README.md#2-数据模型)。下面只补充固件侧特有的行为。

`power` 应答形如 `{"ok":true,"cmd":"power","milliVolts":4000,"percent":80}`：`milliVolts` 是即时采样的电池电压（单位 mV），`percent` 是按 3.7V 锂离子电池电压曲线换算的电量百分比（0～100，仅供参考）。它只用于调试，上位机没有独立按钮，可在日志区命令框输入 `power`，开发者也可用 DevTools 的 `window.__pocketDebug.send("power")`，或用串口监视器发送。注意电池开关断开时 VBAT 母线无电压，读到的是母线残压（约 150 mV），**不代表电池电压**。

`sleep` 回包形如 `{"ok":true,"cmd":"sleep"}`，设备先回包再进入休眠，走的是与空闲超时相同的路径（熄灯 → 关蓝牙 → `esp_light_sleep_start()`），但**绕过**充电/串口活动判断。串口不能唤醒，需按任一实体键；唤醒后 `esp_restart()` 重新初始化并重新蓝牙配对。同样只用于调试，上位机无独立按钮，在日志区命令框输入 `sleep` 即可，开发者也可用 DevTools 的 `window.__pocketDebug.send("sleep")`。

`help` 由设备返回一份按「查询 / 按键配置 / 运行时开关 / 维护」分组的多行文本清单，每条命令都带完整 JSON 示例。清单写在 `config_serial.cpp`，新增 / 调整命令时改那里即可；用法见[主 README 的 help 小节](../README.md#514-help命令帮助)。

解析日志时注意：BLE-MIDI 库自身的调试文本也打在同一个串口上，只认以 `{` 开头且含 `ok` 字段的行。

CC 22/23/24/25 支持长按连发（500 ms 后开始，每 200 ms 一次）；时间参数在 `.ino` 顶部改。

**未配对时的按键日志 / 模拟模式**：设备没和 Pocket Master 配对时，按键按下去本来不会发 MIDI。现在这种情况会在串口打印一行 `[按键] KEYn → CCx = v (CHc)`（上位机日志面板显示为青色），方便不接 PM 也能核对配置；禁用键打印 `[按键] KEYn → 禁用，未发送`。`emulate` 命令控制未配对时是否**推进状态**：

- 默认（关闭）：按键照常打日志，但“切换 / 循环”状态回滚，循环键每次都显示第一个值——反映真实未配对行为。
- 打开（`{"cmd":"emulate","on":true}`）：未配对也放行状态推进，连续按循环键能看到 `0 → 1 → 2 → …`，切换键照常翻转，便于验证序列。

已配对时普通键正常发给 PM、不打按键日志（禁用键除外，它配对时也打日志），`emulate` 不生效。该开关是运行时变量，不写 NVS，重启后复位为关闭。

---

## 6. 配对与运行状态

- **首次启动**：NVS 里没有对端地址，按固定名称 `Pocket Master BLE` 扫描配对。这个名字在 `.ino` 里写死，不要改。
- **之后启动**：配对成功后把对端 MAC 存进 NVS，下次按地址精确回配；30 秒配不上就清掉地址并重启，退回按名称搜索。
- **清除配对地址**：上位机点“清除配对信息”（发 `forget`，只清地址，按键配置不变，重启后重新按名称搜索）；或长按 FUNCTION 键（GPIO5）3 秒，效果相同。
- **FUNCTION 键**（GPIO5，藏在外壳小孔内，需牙签/回形针触发，正常踩踏不会误触）：
  - **短按**（< 3 秒）：切换演出模式（`live`），打日志 `[按键] FUNCTION 短按：演出模式已开启/关闭`，蓝灯呼吸提示。
  - **长按**（3 秒）：红→黄→蓝三灯逐秒渐亮作为进度提示（每秒点亮一盏、到顶保持，gamma 校正让亮度看起来均匀），每满一秒打一条日志；三灯全亮时清除配对地址并重启，**按键表不变**。
  - 设计取舍：演出/排练现场按键表是精心编排的核心资产，误恢复默认代价远高于重新配对，所以长按不再等价于 `factory`；需要同时恢复默认时在上位机日志区命令框输入 `factory`，或用 DevTools 的 `window.__pocketDebug.send("factory")`。
- **演出模式（live）**：舞台演出时避免中途休眠，FUNCTION 短按或 `{"cmd":"live"}` 打开后持续刷新空闲计时，不进入休眠；蓝灯呼吸提示（未配对慢闪优先）。状态写 NVS、掉电保持。
- **空闲休眠**：演出模式关闭 + 电池供电 + 不在充电 + 最近 10 秒无串口数据时，30 分钟无按键操作进入休眠；任意按键唤醒后重启（配置保留）。充电中或上位机正在配置时不会休眠。
- **扫描日志**：配对过程日志默认关闭（避免刷屏）。排障时**不用重刷固件**：打开上位机日志区、点“清空”左侧的“详细日志”按钮即可切换；也可以手动发 `{"cmd":"verbose","on":true}`。这个开关只控制蓝牙扫描高频日志，配对成功 / 失败等关键事件始终输出。如需改开机默认值，仍可在编译期定义 `BLEMIDI_SCAN_DEBUG=1`（运行时仍可再关掉）。

---

## 7. 常见问题

| 现象                                                         | 排查方向                                                                                                     |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| 板型菜单里没有 AirM2M Core ESP32C3                           | 检查附加开发板网址与 esp32 支持包版本（4.0.0 已验证）                                                        |
| 编译报 `NimBLEDevice has not been declared` 或回调签名不匹配 | 确认 NimBLE-Arduino 为 2.6.0 附近版本，且项目内的 `ble_midi_client.h` 没被删改                               |
| 编译报找不到 `Arduino_JSON.h`                                | 装的是 `Arduino_JSON`（Arduino），不是 `ArduinoJson`（bblanchon）                                            |
| 串口乱码 / 没有日志                                          | 波特率 115200；确认选的是 CH343P 的 COM 口，且 USB CDC On Boot 为 Disabled                                   |
| 搜不到 Pocket Master BLE                                     | 确认对端正在广播且名称完全一致；用上位机“详细日志”按钮打开扫描日志看广播；地址过期时发 `forget` 退回按名搜索 |
| 改完配置没生效                                               | `set`/`reset` 只写 NVS，需发 `reload`；上位机正常会自动发                                                    |
| 上传一直 `Connecting...`                                     | 按住 BOOT 再上传，出现连接信息后松开                                                                         |

---

## 8. 目录结构

```
esp32c3-sketch/
├── README.md                                 # 本文件：协议说明、编译烧录、常见问题
├── _build.sh                                 # 跨平台一键编译脚本（Windows / Linux+macOS+Git Bash）
├── esp32c3-sketch.ino                        # 引脚/常量/默认按键表 + setup/loop + 蓝牙胶水逻辑
├── ble_midi_client.h                         # BLE-MIDI 客户端本地副本（适配 NimBLE 2.x）
├── ble_app.h/.cpp                            # 配对状态、地址学习、回配超时、休眠、FUNCTION 键、指示灯决策
├── ble_peer.h/.cpp                           # 对端地址 NVS 持久化 + FUNCTION_PIN 短按/长按检测
├── config_serial.h/.cpp                      # 行式 JSON 配置协议
├── keys.h/.cpp                               # 按键映射 NVS 读写/reload、去抖、长按连发
├── led.h/.cpp                                # LED 控制（LEDC PWM：灭/慢闪/快闪/呼吸/长按渐亮，Ticker 统一刷新）
├── live_mode.h/.cpp                          # 演出模式 NVS 持久化（禁止空闲休眠）
├── power.h/.cpp                              # 电量检测、充电状态、空闲休眠
└── scan_log.h/.cpp                           # 扫描详细日志运行时开关
```

各模块通过 `.ino` 顶部的宏和 `begin()` 注入参数配置，改硬件时优先改 `.ino`，通常不需要动模块内部。
