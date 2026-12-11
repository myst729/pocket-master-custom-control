//! 桌面端串口原生模块：只暴露端口枚举、打开、读写和事件，
//! 协议/会话逻辑仍由未修改的 src/protocol.js + src/client.js 负责。
//! Web 目标完全不加载这个模块，继续用 Web Serial。

use std::io::Read;
use std::sync::Mutex;
use std::time::Duration;

use nsh_core::prelude::*;
use serialport::{FlowControl, SerialPort, SerialPortInfo, SerialPortType};

static PORT: Mutex<Option<Box<dyn SerialPort>>> = Mutex::new(None);
static EVENTS: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn push_event(kind: &str, text: &str) {
    if let Ok(mut events) = EVENTS.lock() {
        events.push(format!("{kind}:{text}"));
    }
}

/// 桌面串口的原始字节通道。返回 JSON 字符串，避免跨 JS/Rust 边界的类型猜测。
#[module]
pub struct PocketSerial;

#[module]
impl PocketSerial {
    /// 枚举端口；字段与 Web Serial transport 的 list() 对齐。
    pub fn list() -> String {
        let ports = match serialport::available_ports() {
            Ok(ports) => ports,
            Err(e) => {
                push_event("error", &e.to_string());
                return "[]".to_string();
            }
        };
        let items: Vec<serde_json::Value> = ports
            .into_iter()
            .map(
                |SerialPortInfo {
                     port_name,
                     port_type,
                 }| {
                    let (vendor_id, product_id, manufacturer, product, pnp_id) =
                        match &port_type {
                            SerialPortType::UsbPort(info) => (
                                format!("{:04x}", info.vid),
                                format!("{:04x}", info.pid),
                                info.manufacturer.clone().unwrap_or_default(),
                                info.product.clone().unwrap_or_default(),
                                info.serial_number.clone().unwrap_or_default(),
                            ),
                            SerialPortType::PciPort
                            | SerialPortType::BluetoothPort
                            | SerialPortType::Unknown => {
                                (String::new(), String::new(), String::new(), String::new(), String::new())
                            }
                        };
                    let label = if product.is_empty() {
                        port_name.clone()
                    } else {
                        format!("{product} ({port_name})")
                    };
                    serde_json::json!({
                        "id": port_name,
                        "label": label,
                        "vendorId": vendor_id,
                        "productId": product_id,
                        "manufacturer": manufacturer,
                        "pnpId": pnp_id,
                    })
                },
            )
            .collect();
        serde_json::to_string(&items).unwrap_or_else(|_| "[]".to_string())
    }

    /// 打开端口；沿用硬件约定：DTR 全程低，RTS 高 250ms 后拉低 80ms 复位设备。
    pub fn open(id: String, baud_rate: u32) -> Result<(), String> {
        let _ = Self::close();
        let mut port = serialport::new(&id, baud_rate)
            .timeout(Duration::from_millis(30))
            .flow_control(FlowControl::None)
            .dtr_on_open(false)
            .open()
            .map_err(|e| e.to_string())?;
        std::thread::sleep(Duration::from_millis(250));
        let _ = port.write_request_to_send(true);
        std::thread::sleep(Duration::from_millis(80));
        let _ = port.write_request_to_send(false);
        if let Ok(mut guard) = PORT.lock() {
            *guard = Some(port);
        }
        Ok(())
    }

    /// 写出一帧字节。
    pub fn write(text: String) -> Result<(), String> {
        let mut guard = PORT.lock().map_err(|e| e.to_string())?;
        let port = guard.as_mut().ok_or_else(|| "串口未打开".to_string())?;
        use std::io::Write;
        port.write_all(text.as_bytes()).map_err(|e| e.to_string())
    }

    /// 取走自上次调用以来的原始字节，返回 JSON 数字数组。
    /// TSX 侧用 TextDecoder 流式解码，避免中文在分包处乱码。
    pub fn read_bytes() -> String {
        let mut buf = [0u8; 4096];
        let mut bytes = Vec::new();
        if let Ok(mut guard) = PORT.lock() {
            if let Some(port) = guard.as_mut() {
                loop {
                    match port.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => bytes.extend_from_slice(&buf[..n]),
                        Err(e)
                            if e.kind() == std::io::ErrorKind::TimedOut
                                || e.kind() == std::io::ErrorKind::WouldBlock =>
                        {
                            break
                        }
                        Err(e) => {
                            push_event("error", &e.to_string());
                            break;
                        }
                    }
                }
            }
        }
        serde_json::to_string(&bytes).unwrap_or_else(|_| "[]".to_string())
    }

    /// 取走累积的 error / close 事件，返回 JSON 字符串数组。
    pub fn take_events() -> String {
        let events: Vec<String> = EVENTS
            .lock()
            .map(|mut guard| guard.drain(..).collect())
            .unwrap_or_default();
        serde_json::to_string(&events).unwrap_or_else(|_| "[]".to_string())
    }

    /// 关闭并释放端口。
    pub fn close() {
        if let Ok(mut guard) = PORT.lock() {
            if guard.take().is_some() {
                push_event("close", "");
            }
        }
    }
}

#[native_module("pocket-serial")]
fn native(registry: &mut Registry) {
    registry.module::<PocketSerial>();
}
