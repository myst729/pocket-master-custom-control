//! 串口 worker：后台线程独占串口句柄，命令从 channel 收，事件经回调推给前端。
//!
//! 复位策略与 native 版实机验证结论一致（2026-12-09）：
//!   A 打开(dtr低) / B 打开时DTR高 / C 打开后DTR脉冲 都拿不到 banner，
//!   只有 D「打开后 RTS 脉冲」拿到完整 [固件]/[存储]/[按键]/[蓝牙] 日志。
//! 这里 open 后先等读线程就位，再制造一次干净的 RTS 高→保持→低脉冲。
use serde::Serialize;
use serialport::{DataBits, FlowControl, Parity, SerialPort, StopBits};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::time::Duration;

pub const BAUD: u32 = 115200;
const VID_WCH: u16 = 0x1a86;
const VID_ESPRESSIF: u16 = 0x303a;

#[derive(Debug, Clone, Serialize)]
pub struct PortInfo {
    pub id: String,
    pub label: String,
    pub vendor_id: String,
    pub manufacturer: String,
    pub pnp_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SerialEvent {
    /// 收到字节（已转字符串，交给前端分行器）
    Data { text: String },
    /// 打开/关闭/RTS 等状态提示
    Status { text: String },
    /// 错误信息
    Error { text: String },
    /// 端口被关闭
    Closed,
}

#[derive(Debug)]
pub enum Cmd {
    Open { path: String },
    Write(String),
    Close,
}

pub struct SerialWorker {
    cmd_tx: Sender<Cmd>,
    evt_rx: Receiver<SerialEvent>,
}

impl SerialWorker {
    pub fn new() -> Self {
        let (cmd_tx, cmd_rx) = channel();
        let (evt_tx, evt_rx) = channel();
        std::thread::spawn(move || run(cmd_rx, evt_tx));
        Self { cmd_tx, evt_rx }
    }

    pub fn send(&self, cmd: Cmd) {
        let _ = self.cmd_tx.send(cmd);
    }

    /// 排空当前已到达的事件（不阻塞）。前端轮询调用。
    pub fn drain(&self) -> Vec<SerialEvent> {
        let mut out = Vec::new();
        while let Ok(e) = self.evt_rx.try_recv() {
            out.push(e);
        }
        out
    }
}

fn hex4(n: u16) -> String {
    format!("{:04x}", n)
}

fn label_of(vid: u16, path: &str) -> String {
    let name = match vid {
        VID_WCH => "WCH 串口",
        VID_ESPRESSIF => "ESP32 串口",
        _ => "串口",
    };
    format!("{} ({})", name, path)
}

/// 同步枚举端口（不经 worker 事件队列，避免与数据轮询竞争）。
pub fn enumerate() -> Result<Vec<PortInfo>, String> {
    let list = serialport::available_ports().map_err(|e| format!("枚举串口失败: {}", e))?;
    let mut ports = Vec::new();
    for p in list {
        let (vid, manufacturer, serial) = match &p.port_type {
            serialport::SerialPortType::UsbPort(u) => (
                u.vid,
                u.manufacturer.clone().unwrap_or_default(),
                u.serial_number.clone().unwrap_or_default(),
            ),
            _ => (0, String::new(), String::new()),
        };
        ports.push(PortInfo {
            id: p.port_name.clone(),
            label: label_of(vid, &p.port_name),
            vendor_id: if vid == 0 { String::new() } else { hex4(vid) },
            manufacturer,
            pnp_id: serial,
        });
    }
    Ok(ports)
}

/// RTS 高 → 保持 → 低，触发核心板复位电路（D 策略，实机验证有效）。
/// DTR 全程保持低，避免把芯片按进下载模式。
fn reset_rts(port: &mut Box<dyn SerialPort>) {
    let _ = port.write_data_terminal_ready(false);
    let _ = port.write_request_to_send(true);
    std::thread::sleep(Duration::from_millis(80));
    let _ = port.write_request_to_send(false);
}

/// 跨读取块的 UTF-8 流式解码器：对齐浏览器 TextDecoder(stream:true) 的行为。
/// 单个汉字是 3 字节，若 read() 恰好切在字符中间，from_utf8_lossy 按块解码会
/// 产出 U+FFFD 替换符（截图里的「切◆◆◆」）。这里保留不完整尾字节到下一块。
#[derive(Default)]
struct Utf8Stream {
    pending: Vec<u8>,
}

impl Utf8Stream {
    fn reset(&mut self) {
        self.pending.clear();
    }

    fn decode(&mut self, bytes: &[u8]) -> String {
        self.pending.extend_from_slice(bytes);
        let mut out = String::new();
        loop {
            if self.pending.is_empty() {
                break;
            }
            match std::str::from_utf8(&self.pending) {
                Ok(s) => {
                    out.push_str(s);
                    self.pending.clear();
                    break;
                }
                Err(e) => {
                    let n = e.valid_up_to();
                    if n > 0 {
                        out.push_str(std::str::from_utf8(&self.pending[..n]).unwrap());
                        self.pending.drain(..n);
                    }
                    match e.error_len() {
                        Some(k) => {
                            // 真正的非法字节：输出替换符后丢弃，避免卡住队列
                            out.push('\u{FFFD}');
                            self.pending.drain(..k);
                        }
                        None => break, // 尾部是不完整的多字节序列，留到下次
                    }
                }
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::Utf8Stream;

    #[test]
    fn split_chinese_char_across_reads() {
        // 「切换」= E5 88 87 / E6 8D A2，故意按 1 字节一块喂进去
        let bytes = "[存储] KEY3: CC 92 = 切换 (CH 1)\n".as_bytes();
        let mut d = Utf8Stream::default();
        let mut out = String::new();
        for &b in bytes {
            out.push_str(&d.decode(&[b]));
        }
        assert_eq!(out, "[存储] KEY3: CC 92 = 切换 (CH 1)\n");
        assert!(d.pending.is_empty());
    }

    #[test]
    fn split_at_every_boundary() {
        let full = "[存储] KEY4: CC 93 = 循环 (CH 1)\n";
        let bytes = full.as_bytes();
        for cut in 1..bytes.len() {
            let mut d = Utf8Stream::default();
            let mut out = d.decode(&bytes[..cut]);
            out.push_str(&d.decode(&bytes[cut..]));
            assert_eq!(out, full, "在字节 {} 处切分应还原原文", cut);
        }
    }

    #[test]
    fn invalid_byte_becomes_replacement_without_stalling() {
        let mut d = Utf8Stream::default();
        let mut out = d.decode(&[0xE5, 0xFF, 0x88]); // 合法引导字节 + 非法字节
        out.push_str(&d.decode(&[0x41])); // 后续 ASCII 必须能继续输出
        assert!(out.contains('\u{FFFD}'));
        assert!(out.ends_with('A'));
        assert!(d.pending.is_empty());
    }
}

fn run(cmd_rx: Receiver<Cmd>, evt_tx: Sender<SerialEvent>) {
    let mut port: Option<Box<dyn SerialPort>> = None;
    let mut decoder = Utf8Stream::default();
    loop {
        match cmd_rx.recv_timeout(Duration::from_millis(10)) {
            Ok(Cmd::Open { path }) => {
                match serialport::new(&path, BAUD)
                    .data_bits(DataBits::Eight)
                    .parity(Parity::None)
                    .stop_bits(StopBits::One)
                    .flow_control(FlowControl::None)
                    .timeout(Duration::from_millis(20))
                    .dtr_on_open(false)
                    .open()
                {
                    Ok(p) => {
                        decoder.reset();
                        let _ = evt_tx.send(SerialEvent::Status {
                            text: format!("已打开 {}", path),
                        });
                        port = Some(p);
                        // 让读线程就位后再制造复位沿，确保 banner 走已建立的读取路径
                        std::thread::sleep(Duration::from_millis(250));
                        if let Some(pp) = port.as_mut() {
                            reset_rts(pp);
                            let _ = evt_tx.send(SerialEvent::Status {
                                text: "RTS 复位完成".into(),
                            });
                        }
                    }
                    Err(e) => {
                        let _ = evt_tx.send(SerialEvent::Error {
                            text: format!("打开串口失败: {}", e),
                        });
                    }
                }
            }
            Ok(Cmd::Write(text)) => {
                if let Some(p) = port.as_mut() {
                    use std::io::Write;
                    if let Err(e) = p.write_all(text.as_bytes()) {
                        let _ = evt_tx.send(SerialEvent::Error {
                            text: format!("写串口失败: {}", e),
                        });
                    }
                } else {
                    let _ = evt_tx.send(SerialEvent::Error {
                        text: "串口未打开，无法写入".into(),
                    });
                }
            }
            Ok(Cmd::Close) => {
                if port.take().is_some() {
                    decoder.reset();
                    let _ = evt_tx.send(SerialEvent::Closed);
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => break,
        }

        // 读线程一直在，banner 只要打印出来就必然被这里接住
        if let Some(p) = port.as_mut() {
            let mut buf = [0u8; 4096];
            match p.read(&mut buf) {
                Ok(n) if n > 0 => {
                    let text = decoder.decode(&buf[..n]);
                    if !text.is_empty() {
                        let _ = evt_tx.send(SerialEvent::Data { text });
                    }
                }
                _ => {}
            }
        }
    }
}
