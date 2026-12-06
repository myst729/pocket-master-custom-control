// LED 控制：三颗灯统一由 LEDC(PWM) 驱动，共用一条刷新节奏。
//
// 每种灯有独立的模式：常灭 / 慢闪 / 快闪 / 呼吸；FUNCTION 键长按时可由
// hold 覆盖接管三颗灯做“逐秒渐亮”进度提示，松开后自动恢复原模式。
//
// 亮度约定：呼吸峰值 breathMax 对外取值 0~255（uint8_t 感知，255 接近满亮但不打满），
// 内部仍以 LEDC 满占空比 256（Arduino-ESP32 4.0.x 的 2^8）为量程直接换算，少一次映射；
// 长按渐亮进度同样用 0~255 的百分比语义。
#pragma once

#include <Arduino.h>

namespace Leds
{

  // blinkIntervalMs —— 快闪(blink)半周期，来自 .ino 的 LED_BLINK_MS；慢闪(slow blink)自动取 3 倍。
  // breathMax / breathPeriodMs —— 呼吸峰值 0~255（内部按 256 满量程算）与周期，来自 .ino 的两个宏。
  void begin(const uint8_t *pins, uint8_t count, uint32_t blinkIntervalMs,
             uint16_t breathMax, uint32_t breathPeriodMs);

  // 设置单颗灯的模式（立即生效）
  void setSlowBlink(uint8_t index, bool on); // 慢闪 / 常灭（低电量、充电中、蓝牙未配对）
  void setBlink(uint8_t index, bool on);     // 快闪 / 常灭（预留接口，当前未使用）
  void setBreath(uint8_t index, bool on);    // 呼吸 / 常灭（演出模式开启）

  // FUNCTION 长按进度：beginHold() 记住三颗灯当前模式并接管；
  // setHoldProgress(index, 0~255) 逐秒写入线性进度（内部做 gamma 校正）；
  // endHold() 松手后恢复原模式。hold 期间外部 set* 调用会被忽略。
  void beginHold();
  void setHoldProgress(uint8_t index, uint8_t progress);
  void endHold();

  // 立即熄灭全部 LED 并停掉刷新定时器（进入浅睡眠前调用，避免 PWM 持续输出耗电）
  void allOff();

} // namespace Leds
