#include "live_mode.h"

#include <Preferences.h>

namespace LiveMode
{

  namespace
  {

    Preferences sPrefs;
    const char *const kNvsNamespace = "syscfg";
    const char *const kNvsKey = "live";

    bool sLive = false; // 运行时缓存，避免每次都读 NVS

  } // namespace

  void begin()
  {
    sPrefs.begin(kNvsNamespace, true);
    sLive = sPrefs.getBool(kNvsKey, false);
    sPrefs.end();
  }

  bool isLive()
  {
    return sLive;
  }

  void setLive(bool on)
  {
    if (sLive == on)
    {
      return;
    }
    sLive = on;
    sPrefs.begin(kNvsNamespace, false);
    sPrefs.putBool(kNvsKey, on);
    sPrefs.end();
  }

  bool toggle()
  {
    setLive(!sLive);
    return sLive;
  }

} // namespace LiveMode
