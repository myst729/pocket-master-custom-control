// BLE 对端（Pocket Master）地址学习与持久化 + FUNCTION_PIN 按键检测
//
// 背景：这两项功能原先是通过直接修改第三方库 BLE-MIDI
//       （src/hardware/BLEMIDI_Client_ESP32.h）实现的，库升级后改动被覆盖。
//       现改为全部实现于本目录，不再改动任何第三方库文件。
//
// 地址学习流程：
//   1) 首次启动：NVS 中没有地址 -> 按名称 "Pocket Master BLE" 搜索；
//      配对成功后把对端 MAC 记进 NVS。
//   2) 之后启动：NVS 中有地址 -> 直接按地址回配（比按名扫描更精确）。
//   3) 按地址回配超时（见 PEER_FALLBACK_MS）：认为地址已失效，
//      清除 NVS 中的地址并重启，退回按名称搜索。
//   4) FUNCTION_PIN 短按：切换演出模式（由 BleApp 处理）。
//   5) FUNCTION_PIN 长按：本模块清地址并上报，BleApp 打日志并重启。
//      按键表不再重置——演出/排练中误恢复默认配置的代价远高于重配对。
//
// 本模块只负责 NVS 持久化与按键检测，不依赖 BLE-MIDI 库；
// 若要在 MIDI.begin() 之前指定配对目标，请配合 BLEMIDI.setName() 使用。
#pragma once

#include <Arduino.h>

namespace BlePeer
{

  // FUNCTION 键本次 poll 的事件
  enum class FunctionEvent : uint8_t
  {
    kNone = 0,    // 未按 / 按住中（heldMs 会给出实时时长）
    kShortPress,  // 短按松开（时长 < holdMs）：切换演出模式
    kLongPress,   // 按住达到 holdMs：已清地址，调用方重启
  };

  // 读取已学习的对端地址（形如 "aa:bb:cc:dd:ee:ff"）；未学习时返回空串
  String loadAddress();

  // 保存 / 清除已学习的对端地址
  void saveAddress(const String &addr);
  void clearAddress();

  // 配置 FUNCTION 引脚（替代原先库里的 BLEMIDI.configErasePin()）
  void setFunctionPin(uint8_t pin, uint32_t holdMs);

  // 每轮 loop() 调用一次。heldMs 输出按住时长（未按下为 0），供 LED 渐亮进度使用。
  // 短按可反复触发；长按每次上电只触发一次（触发后调用方会重启）。
  FunctionEvent pollFunction(uint32_t &heldMs);

} // namespace BlePeer
