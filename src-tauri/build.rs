fn main() {
    // tauri-build 默认只监控 tauri.conf.json 与 capabilities，不监控 icons/。
    // 不补这一行的话，换了 icon.ico 后 Cargo 认为无输入变化，exe 里嵌的还是旧图标。
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
