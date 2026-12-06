#!/usr/bin/env sh

set -e
cd "$(dirname "$0")"
arduino-cli compile -e --fqbn "esp32:esp32:AirM2M_CORE_ESP32C3:UploadSpeed=921600,CDCOnBoot=default,CPUFreq=160,FlashFreq=80,PartitionScheme=default,DebugLevel=none,EraseFlash=none"
