#include "ble_app.h"

// 本模块只用 NimBLEDevice 的静态方法（取已配对客户端、deinit 关射频）。
// 必须与 ble_midi_client.h 一样直接包含 NimBLEDevice.h：
// BLEMIDI_Transport.h 是纯模板、不会引入 NimBLE 声明。
#include <NimBLEDevice.h>

#include "ble_peer.h"
#include "keys.h"
#include "led.h"
#include "live_mode.h"
#include "power.h"

namespace BleApp
{

  namespace
  {

    bool sConnected = false;
    bool sEmulate = false;
    bool (*sSendCc)(uint8_t, uint8_t, uint8_t) = nullptr;

    uint8_t sConnectionLedIndex = 2;
    const uint8_t *sWakePins = nullptr;
    uint8_t sWakeCount = 0;

    // FUNCTION 长按渐亮：三颗灯的下标（红/黄/蓝）与长按阈值
    const uint8_t *sHoldLedIndices = nullptr;
    uint32_t sFunctionHoldMs = 3000;
    bool sHoldBegun = false;     // 本次按住是否已接管 LED
    uint8_t sLastHoldSecond = 0; // 已打过日志的整秒数

    uint32_t sPeerFallbackMs = 30000;
    bool sPeerArmed = false;
    unsigned long sPeerDeadlineMs = 0;
    bool sPendingPeerLearn = false;

    // 把按住时长换算成三灯各自的渐亮进度（线性 0~255，gamma 由 Leds 内部处理）。
    // 第 i 颗灯在第 i 个 1/3 时段内从 0 亮到 255，之后保持满亮，形成“累积到全亮”。
    void updateHoldLeds(uint32_t heldMs)
    {
      if (sHoldLedIndices == nullptr)
      {
        return;
      }
      const uint32_t step = sFunctionHoldMs / 3;
      for (uint8_t i = 0; i < 3; i++)
      {
        const uint32_t start = i * step;
        uint8_t progress;
        if (heldMs <= start)
        {
          progress = 0;
        }
        else if (heldMs >= start + step)
        {
          progress = 255;
        }
        else
        {
          progress = (uint8_t)((heldMs - start) * 255 / step);
        }
        Leds::setHoldProgress(sHoldLedIndices[i], progress);
      }

      // 每跨过一个整秒打一条进度日志，提示继续按住的后果
      const uint8_t second = (uint8_t)(heldMs / step);
      if (second > sLastHoldSecond && second < 3)
      {
        sLastHoldSecond = second;
        Serial.printf("[按键] FUNCTION 长按 %u 秒：继续按住至 %u 秒将清除配对信息\n",
                      second, sFunctionHoldMs / 1000);
      }
    }

  } // namespace

  void begin(bool (*sendCc)(uint8_t cc, uint8_t value, uint8_t channel),
             uint8_t connectionLedIndex,
             const uint8_t *wakePins, uint8_t wakeCount,
             uint32_t peerFallbackMs)
  {
    sSendCc = sendCc;
    sConnectionLedIndex = connectionLedIndex;
    sWakePins = wakePins;
    sWakeCount = wakeCount;
    sPeerFallbackMs = peerFallbackMs;
  }

  // 供 .ino 注入 FUNCTION 长按参数（发光二极管下标 + 阈值）
  void configureFunction(uint32_t holdMs, const uint8_t *holdLedIndices)
  {
    sFunctionHoldMs = holdMs;
    sHoldLedIndices = holdLedIndices;
  }

  bool isConnected()
  {
    return sConnected;
  }

  void setEmulate(bool on)
  {
    sEmulate = on;
  }

  bool isEmulate()
  {
    return sEmulate;
  }

  bool onKeyControlChange(uint8_t key, uint8_t cc, uint8_t value, uint8_t channel)
  {
    // 禁用键：不发送 MIDI（配对与否都不发），但两种情况下都打一条日志供核对。
    // 禁用键是按键日志的唯一例外：普通键配对时正常发送、不打日志。
    // 返回 false 让 Keys 回滚——禁用键本就没有推进状态，这里仅保持回调语义一致。
    if (cc == Keys::kDisabledCc)
    {
      Serial.printf("[按键] KEY%u → 禁用，未发送\n", key);
      return false;
    }

    if (!sConnected || !sSendCc)
    {
      // 未配对：按键效果只在上位机日志里可见（不占用蓝牙发送）。
      Serial.printf("[按键] KEY%u → CC%u = %u (CH%u)\n", key, cc, value, channel);
      // 模拟模式放行状态推进，未开启则让 Keys 回滚，保证与对端所见一致。
      return sEmulate;
    }
    return sSendCc(cc, value, channel);
  }

  void refreshConnectionLed()
  {
    // 优先级：未配对慢闪 > live 呼吸 > 已配对熄灭。
    // 未配对是异常状态，必须盖过 live；hold 期间 setMode 会被 Leds 忽略，不影响进度条。
    if (!sConnected)
    {
      Leds::setSlowBlink(sConnectionLedIndex, true);
    }
    else if (LiveMode::isLive())
    {
      Leds::setBreath(sConnectionLedIndex, true);
    }
    else
    {
      Leds::setSlowBlink(sConnectionLedIndex, false);
    }
  }

  void onConnected()
  {
    sConnected = true;
    refreshConnectionLed();
    sPendingPeerLearn = true; // 交给 poll() 写 NVS，回调里不做重活
  }

  void onDisconnected()
  {
    sConnected = false;
    refreshConnectionLed();
  }

  void startPeerWatchdog()
  {
    sPeerArmed = true;
    sPeerDeadlineMs = millis() + sPeerFallbackMs;
  }

  void poll()
  {
    // 配对成功：把对端 MAC 记到 NVS，下次启动即可按地址精确回配
    if (sPendingPeerLearn)
    {
      sPendingPeerLearn = false;
      auto clients = NimBLEDevice::getConnectedClients();
      if (!clients.empty())
      {
        String addr = clients[0]->getPeerAddress().toString().c_str();
        if (addr.length() > 0 && addr != BlePeer::loadAddress())
        {
          BlePeer::saveAddress(addr);
          Serial.printf("[蓝牙] 已学习对端地址 %s\n", addr.c_str());
        }
      }
    }

    // 已配对则解除超时监控
    if (sPeerArmed && sConnected)
    {
      sPeerArmed = false;
    }

    // FUNCTION 键：短按切演出模式、按住渐亮、达阈值清配对地址并重启
    uint32_t heldMs = 0;
    const BlePeer::FunctionEvent evt = BlePeer::pollFunction(heldMs);

    if (evt == BlePeer::FunctionEvent::kLongPress)
    {
      // 三灯全亮后触发：清地址（BlePeer 已完成），这里只打日志并重启。
      if (sHoldLedIndices != nullptr)
      {
        for (uint8_t i = 0; i < 3; i++)
        {
          Leds::setHoldProgress(sHoldLedIndices[i], 255);
        }
      }
      sHoldBegun = false;
      Serial.println("[按键] FUNCTION 长按：已清除配对信息，即将重启");

      // 设计演化备注（2026-12）：
      //   早期长按 FUNCTION 等价于 factory，会一并恢复默认按键表，
      //   现改为只清配对地址。理由：演出/排练现场按键表是精心编排的核心资产，
      //   误恢复默认的代价远高于重新配对；需要完整恢复时用日志区命令框或 DevTools 的 factory。
      //   保留此行注释以便追溯设计思路。
      // Keys::resetStored();

      ESP.restart();
      return;
    }

    if (evt == BlePeer::FunctionEvent::kShortPress)
    {
      if (sHoldBegun)
      {
        Leds::endHold(); // 松手恢复各灯原模式
        sHoldBegun = false;
      }
      sLastHoldSecond = 0;
      const bool on = LiveMode::toggle();
      Serial.printf("[按键] FUNCTION 短按：演出模式已%s\n", on ? "开启" : "关闭");
      refreshConnectionLed(); // live 变化后蓝灯模式随之更新
    }
    else if (heldMs > 0)
    {
      if (!sHoldBegun)
      {
        Leds::beginHold(); // 首次进入按住状态，接管三灯
        sHoldBegun = true;
        sLastHoldSecond = 0;
        Serial.println("[按键] FUNCTION 按住：开始渐亮进度提示");
      }
      updateHoldLeds(heldMs);
    }

    // 按地址回配超时：地址可能已失效，清除后重启，退回按名称搜索
    if (sPeerArmed && !sConnected && (long)(millis() - sPeerDeadlineMs) >= 0)
    {
      Serial.println("[蓝牙] 按地址回配超时，清除地址并重启");
      BlePeer::clearAddress();
      ESP.restart();
    }
  }

  void enterIdleSleep(const char *reason)
  {
    Serial.printf("[电源] %s，进入休眠，按任意键唤醒\n", reason);
    Serial.flush();

    Leds::allOff();                                   // 休眠期间 GPIO 电平保持，先熄灯避免耗电
    NimBLEDevice::deinit(true);                       // 休眠会切断射频，配对本就保不住；显式关闭更省电
    Power::sleepUntilKeyPress(sWakePins, sWakeCount); // 阻塞直到按键，唤醒后重启（不返回）
  }

} // namespace BleApp
