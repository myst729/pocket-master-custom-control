#include "ble_peer.h"

#include <Preferences.h>

namespace BlePeer
{

  namespace
  {

    // 与按键配置的 "midicfg" 分开存，便于单独清除
    const char *const kNvsNamespace = "blecfg";
    const char *const kNvsKey = "addr";

    Preferences sPrefs;

    uint8_t sFunctionPin = 0;
    uint32_t sHoldMs = 3000;
    bool sFunctionReady = false;  // setFunctionPin() 是否已调用
    bool sFunctionDown = false;   // 引脚当前是否处于按下状态
    uint32_t sFunctionDownAt = 0; // 本次按下的起始时间
    bool sLongDone = false;       // 本次上电长按是否已触发，避免重复

  }

  String loadAddress()
  {
    sPrefs.begin(kNvsNamespace, true);
    String addr = sPrefs.getString(kNvsKey, "");
    sPrefs.end();
    return addr;
  }

  void saveAddress(const String &addr)
  {
    if (addr.length() == 0)
    {
      return;
    }
    sPrefs.begin(kNvsNamespace, false);
    sPrefs.putString(kNvsKey, addr);
    sPrefs.end();
  }

  void clearAddress()
  {
    sPrefs.begin(kNvsNamespace, false);
    sPrefs.remove(kNvsKey);
    sPrefs.end();
  }

  void setFunctionPin(uint8_t pin, uint32_t holdMs)
  {
    sFunctionPin = pin;
    sHoldMs = holdMs;
    sFunctionReady = true;
    sFunctionDown = false;
    sLongDone = false;
    pinMode(sFunctionPin, INPUT_PULLUP);
  }

  FunctionEvent pollFunction(uint32_t &heldMs)
  {
    heldMs = 0;
    if (!sFunctionReady)
    {
      return FunctionEvent::kNone;
    }

    const bool down = (digitalRead(sFunctionPin) == LOW);

    if (!down)
    {
      if (sFunctionDown && !sLongDone)
      {
        // 松开沿：未达长按阈值视为短按，可反复触发
        sFunctionDown = false;
        return FunctionEvent::kShortPress;
      }
      sFunctionDown = false;
      return FunctionEvent::kNone;
    }

    if (!sFunctionDown)
    { // 按下沿
      sFunctionDown = true;
      sFunctionDownAt = millis();
      return FunctionEvent::kNone;
    }

    // 按住中：输出实时时长，供 LED 渐亮
    heldMs = millis() - sFunctionDownAt;

    if (!sLongDone && heldMs >= sHoldMs)
    {
      sLongDone = true;
      clearAddress();
      return FunctionEvent::kLongPress;
    }

    return FunctionEvent::kNone;
  }

} // namespace BlePeer
