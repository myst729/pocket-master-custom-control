#include "led.h"

#include <Ticker.h>
#include <math.h>

namespace Leds
{

  namespace
  {

    // ---- LEDC 参数 ----
    const uint8_t kPwmBits = 8;               // 8 位分辨率
    const uint32_t kPwmFull = 1u << kPwmBits; // 4.0.x 满占空比 = 256（不是 255）
    const uint32_t kPwmFreqHz = 1000;         // 1kHz，远高于人眼可察觉的闪烁频率
    const uint32_t kRefreshMs = 20;           // 刷新节拍 20ms（50Hz），渐亮/呼吸足够平滑

    const uint8_t kMaxLeds = 8;        // 引脚表容量上限
    const uint8_t kSlowBlinkRatio = 3; // 慢闪半周期 = 快闪(blink)半周期 × 此系数

    const uint8_t *sPins = nullptr;
    uint8_t sCount = 0;
    uint32_t sBlinkHalfMs = 160;                       // 快闪(blink)半周期，由 begin() 注入
    uint32_t sSlowBlinkHalfMs = 160 * kSlowBlinkRatio; // 慢闪半周期 = 快闪 × 3
    uint16_t sBreathMax = 128;                         // 呼吸峰值 0~255（内部按 256 满量程算，不打满）
    uint32_t sBreathPeriodMs = 2000;                   // 呼吸周期

    enum class Mode : uint8_t
    {
      kOff,
      kBlink,     // 快闪（基础 blink）
      kSlowBlink, // 慢闪 = 快闪 × 3
      kBreath,
      kHold,
    };

    Mode sMode[kMaxLeds] = {Mode::kOff};
    Mode sSavedMode[kMaxLeds] = {Mode::kOff}; // hold 前的模式，松手恢复
    uint8_t sHoldProgress[kMaxLeds] = {0};    // 线性进度 0~255
    bool sHoldActive = false;

    Ticker sRefreshTicker;
    portMUX_TYPE sLedMux = portMUX_INITIALIZER_UNLOCKED;

    // 长按渐亮的进度是 0~255 的百分比语义，换算成 LEDC 占空比（0~256）
    uint32_t toDuty(uint8_t progress)
    {
      return (uint32_t)progress * kPwmFull / 255;
    }

    // 人眼对亮度是非线性的：t² 校正让渐亮看起来均匀，而不是最后突然窜亮。
    // 输入 progress 为线性 0~255，返回同样 0~255 的校正后亮度。
    uint8_t gammaCorrect(uint8_t progress)
    {
      const uint32_t t = progress;
      return (uint8_t)(t * t / 255);
    }

    // 计算某颗灯此刻应有的占空比（只读参数，不碰共享状态，可在临界区外调用）
    uint32_t dutyFor(Mode mode, uint8_t holdProgress, uint32_t now)
    {
      switch (mode)
      {
      case Mode::kBlink:
        // 快闪：所有灯共用 millis 推导的相位，天然同步（无累积漂移）
        return ((now / sBlinkHalfMs) & 1) ? kPwmFull : 0;
      case Mode::kSlowBlink:
        return ((now / sSlowBlinkHalfMs) & 1) ? kPwmFull : 0;
      case Mode::kBreath:
      {
        // 余弦呼吸：0 -> 峰值 -> 0，周期 sBreathPeriodMs。
        // sBreathMax 是 0~255 的峰值（内部按 256 满量程算），直接乘比例，无 mapping。
        const float phase = 2.0f * PI * (float)(now % sBreathPeriodMs) / (float)sBreathPeriodMs;
        const float level = (1.0f - cosf(phase)) / 2.0f;
        return (uint32_t)(sBreathMax * level);
      }
      case Mode::kHold:
        // 长按渐亮：满亮保持，直到三灯全亮触发清地址重启
        return toDuty(gammaCorrect(holdProgress));
      case Mode::kOff:
      default:
        return 0;
      }
    }

    // esp_timer 任务回调：一次性算出所有灯占空比并写入 LEDC，保证相对同步。
    // 临界区内只做状态快照（极短），浮点计算与 LEDC 写都在区外，避免长时间关中断。
    void onRefresh()
    {
      Mode modes[kMaxLeds];
      uint8_t progresses[kMaxLeds];

      portENTER_CRITICAL(&sLedMux);
      for (uint8_t i = 0; i < sCount; i++)
      {
        modes[i] = sMode[i];
        progresses[i] = sHoldProgress[i];
      }
      portEXIT_CRITICAL(&sLedMux);

      const uint32_t now = millis();
      for (uint8_t i = 0; i < sCount; i++)
      {
        ledcWrite(sPins[i], dutyFor(modes[i], progresses[i], now));
      }
    }

    void setMode(uint8_t index, Mode mode)
    {
      // hold 期间外部（电量/充电/BLE 回调）的设置一律忽略，避免和进度条打架
      if (index >= sCount || sHoldActive)
      {
        return;
      }
      portENTER_CRITICAL(&sLedMux);
      sMode[index] = mode;
      portEXIT_CRITICAL(&sLedMux);
    }

  } // namespace

  void begin(const uint8_t *pins, uint8_t count, uint32_t blinkIntervalMs,
             uint16_t breathMax, uint32_t breathPeriodMs)
  {
    sRefreshTicker.detach(); // 防止重复 begin() 时旧定时器仍在跑

    sPins = pins;
    sCount = (count > kMaxLeds) ? kMaxLeds : count;
    sBlinkHalfMs = blinkIntervalMs;                       // 快闪半周期（用户定义）
    sSlowBlinkHalfMs = blinkIntervalMs * kSlowBlinkRatio; // 慢闪 = 快闪 × 3，纯乘法
    sBreathMax = breathMax;
    sBreathPeriodMs = breathPeriodMs;
    sHoldActive = false;

    portENTER_CRITICAL(&sLedMux);
    for (uint8_t i = 0; i < sCount; i++)
    {
      sMode[i] = Mode::kOff;
      sSavedMode[i] = Mode::kOff;
      sHoldProgress[i] = 0;
    }
    portEXIT_CRITICAL(&sLedMux);

    // LEDC 绑定/写不放在临界区（其内部有自己的锁）；begin 仅在启动时调用，无并发
    for (uint8_t i = 0; i < sCount; i++)
    {
      ledcAttach(sPins[i], kPwmFreqHz, kPwmBits);
      ledcWrite(sPins[i], 0); // 初始熄灭
    }

    sRefreshTicker.attach_ms(kRefreshMs, onRefresh);
  }

  void setBlink(uint8_t index, bool on)
  {
    setMode(index, on ? Mode::kBlink : Mode::kOff);
  }

  void setSlowBlink(uint8_t index, bool on)
  {
    setMode(index, on ? Mode::kSlowBlink : Mode::kOff);
  }

  void setBreath(uint8_t index, bool on)
  {
    setMode(index, on ? Mode::kBreath : Mode::kOff);
  }

  void beginHold()
  {
    if (sHoldActive)
    {
      return;
    }
    portENTER_CRITICAL(&sLedMux);
    for (uint8_t i = 0; i < sCount; i++)
    {
      sSavedMode[i] = sMode[i];
      sMode[i] = Mode::kHold;
      sHoldProgress[i] = 0;
    }
    sHoldActive = true;
    portEXIT_CRITICAL(&sLedMux);
  }

  void setHoldProgress(uint8_t index, uint8_t progress)
  {
    if (index >= sCount)
    {
      return;
    }
    portENTER_CRITICAL(&sLedMux);
    sHoldProgress[index] = (sMode[index] == Mode::kHold) ? progress : 0;
    portEXIT_CRITICAL(&sLedMux);
  }

  void endHold()
  {
    if (!sHoldActive)
    {
      return;
    }
    portENTER_CRITICAL(&sLedMux);
    for (uint8_t i = 0; i < sCount; i++)
    {
      sMode[i] = sSavedMode[i];
      sHoldProgress[i] = 0;
    }
    sHoldActive = false;
    portEXIT_CRITICAL(&sLedMux);
  }

  void allOff()
  {
    sRefreshTicker.detach(); // 浅睡前停掉定时器，避免唤醒后补触发

    portENTER_CRITICAL(&sLedMux);
    sHoldActive = false;
    for (uint8_t i = 0; i < sCount; i++)
    {
      sMode[i] = Mode::kOff;
    }
    portEXIT_CRITICAL(&sLedMux);

    for (uint8_t i = 0; i < sCount; i++)
    {
      ledcWrite(sPins[i], 0);
    }
  }

} // namespace Leds
