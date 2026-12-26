fn main() {
    // The speech runtime ships as shared libraries beside the binary (dev and
    // portable builds) or in the package's library folder (deb, rpm).
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("linux") => println!("cargo:rustc-link-arg=-Wl,-rpath,$ORIGIN:$ORIGIN/../lib/cortex"),
        // The macOS linker takes one folder per -rpath; a colon-joined list is
        // read as a single path that never exists, and the app fails to start.
        Ok("macos") => {
            println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path");
            println!("cargo:rustc-link-arg=-Wl,-rpath,@executable_path/../Frameworks");
        }
        _ => {}
    }
    tauri_build::build()
}
