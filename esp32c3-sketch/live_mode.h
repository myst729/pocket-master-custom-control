// 演出模式（live）：舞台演出时禁止空闲睡眠，避免演出中途休眠 -> 按键唤醒 -> 重新配对的延迟。
//
// 状态存 NVS（命名空间 syscfg / 键 live），掉电保持；运行时缓存一份供各处快速读取。
// 触发方式二选一：
//   - 实体：FUNCTION 键短按（< FUNCTION_HOLD_MS）
//   - 调试：串口 {"cmd":"live"} 或 {"cmd":"live","on":true}
#pragma once

#include <Arduino.h>

namespace LiveMode
{

  // 从 NVS 读取初始状态；在 setup() 早期调用
  void begin();

  bool isLive();

  // 显式设置并写入 NVS
  void setLive(bool on);

  // 取反并返回新值
  bool toggle();

} // namespace LiveMode
