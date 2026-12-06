#!/usr/bin/env sh

set -e
cd "$(dirname "$0")"
esptool --chip esp32c3 --baud 921600 write-flash 0x0 esp32c3-sketch.ino.merged.bin
