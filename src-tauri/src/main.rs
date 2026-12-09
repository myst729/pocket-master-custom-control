// Pocket Master Custom Control — Tauri 后端
//
// 串口层不依赖 serialplugin：直接在 Rust 侧用 serialport-rs 实现，
// 复刻 native 版实机验证的 RTS 复位策略（见 serial.rs）。
// 前端通过 invoke 调命令，事件用 setInterval 轮询 drain 拉取，零额外 npm 依赖。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod serial;

use serial::{Cmd, PortInfo, SerialEvent, SerialWorker};
use std::sync::Mutex;
use tauri::State;

pub struct AppState {
    worker: Mutex<SerialWorker>,
}

#[tauri::command]
fn serial_list() -> Result<Vec<PortInfo>, String> {
    serial::enumerate()
}

#[tauri::command]
fn serial_open(path: String, state: State<'_, AppState>) -> Result<(), String> {
    let w = state.worker.lock().map_err(|e| e.to_string())?;
    w.send(Cmd::Open { path });
    Ok(())
}

#[tauri::command]
fn serial_write(text: String, state: State<'_, AppState>) -> Result<(), String> {
    let w = state.worker.lock().map_err(|e| e.to_string())?;
    w.send(Cmd::Write(text));
    Ok(())
}

#[tauri::command]
fn serial_close(state: State<'_, AppState>) -> Result<(), String> {
    let w = state.worker.lock().map_err(|e| e.to_string())?;
    w.send(Cmd::Close);
    Ok(())
}

#[tauri::command]
fn serial_drain(state: State<'_, AppState>) -> Result<Vec<SerialEvent>, String> {
    let w = state.worker.lock().map_err(|e| e.to_string())?;
    Ok(w.drain())
}

// 外链交给系统默认浏览器。前端所有 target="_blank" 的 <a> 在 Tauri 下被
// transport 层拦截，改调这个命令（对齐 Electron 的 shell.openExternal）。
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &url])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .manage(AppState {
            worker: Mutex::new(SerialWorker::new()),
        })
        .invoke_handler(tauri::generate_handler![
            serial_list,
            serial_open,
            serial_write,
            serial_close,
            serial_drain,
            open_external,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Tauri 应用失败");
}
