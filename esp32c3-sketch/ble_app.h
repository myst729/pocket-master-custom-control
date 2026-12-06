// BLE 配对管理与胶水逻辑
//
// 从 .ino 抽出的部分：配对状态、对端地址学习、按地址回配超时、FUNCTION 键、
// 演出模式（live）指示灯决策，以及空闲睡眠的进入流程。
// 这样 .ino 只保留“硬件配置 + setup/loop 骨架”。
//
// 本模块不直接依赖 BLE-MIDI 实例，发送 CC / 配对指示灯 / 唤醒按键都通过
// begin() 注入，便于单独测试，也避免在 .ino 与各模块间传来传去。
#pragma once

#include <Arduino.h>

namespace BleApp
{

  // 注入依赖：
  //   sendCc             —— 已配对时发送一个 CC（由 .ino 调 MIDI.sendControlChange）
  //   connectionLedIndex —— 配对状态指示灯下标（未配对慢闪 / live 呼吸 / 已配对熄灭）
  //   wakePins/wakeCount —— 空闲睡眠的唤醒按键表
  //   peerFallbackMs     —— 按地址回配超时，超时清除地址并重启
  void begin(bool (*sendCc)(uint8_t cc, uint8_t value, uint8_t channel),
             uint8_t connectionLedIndex,
             const uint8_t *wakePins, uint8_t wakeCount,
             uint32_t peerFallbackMs);

  // 注入 FUNCTION 长按渐亮所需参数：阈值毫秒 + 红/黄/蓝三灯下标（顺序固定为 3 个）。
  // 与 begin() 分开，因为 LED 下标与长按阈值属于 .ino 的灵活配置区。
  void configureFunction(uint32_t holdMs, const uint8_t *holdLedIndices);

  // 供 BLEMIDI 注册的配对/断开回调；也供 Keys 注册按键触发回调
  void onConnected();
  void onDisconnected();
  bool onKeyControlChange(uint8_t key, uint8_t cc, uint8_t value, uint8_t channel);

  // 刷新演出模式指示灯：由 config_serial 在 live 命令改变状态后调用。
  // 优先级：未配对慢闪 > live 呼吸 > 已配对熄灭。
  void refreshConnectionLed();

  // 模拟模式（运行时开关，重启复位）：未配对时按键照常打印日志，
  // 且让“切换/循环”状态继续推进，便于未接 PM 时在上位机验证按键效果。
  void setEmulate(bool on);
  bool isEmulate();

  // 每轮 loop() 调用一次：地址学习 / 回配超时 / FUNCTION 键短按切 live、长按渐亮
  void poll();

  // 在 setup() 里根据是否读到已学习地址，启动回配超时监控
  void startPeerWatchdog();

  // 进入浅睡眠（阻塞，唤醒后重启，不返回）。
  // reason 用于日志区分触发来源：空闲超时 / 调试命令。
  void enterIdleSleep(const char *reason = "长时间无操作");

  bool isConnected(); // BLE 是否已配对

} // namespace BleApp
