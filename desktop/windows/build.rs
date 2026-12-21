use std::path::PathBuf;

fn main() {
    println!("cargo:rerun-if-changed=Resources/app.manifest");
    println!("cargo:rerun-if-changed=Resources/Folio.ico");
    println!("cargo:rerun-if-changed=Cargo.toml");

    // Only embed Win32 resources & manifest when actually compiling on a Windows host.
    // Cross-checking (`cargo check --target x86_64-pc-windows-msvc`) from macOS/Linux skips rc.exe.
    #[cfg(windows)]
    {
        if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
            let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
            let resources = manifest_dir.join("Resources");
            let ico = resources.join("Folio.ico");
            let manifest = resources.join("app.manifest");

            let mut res = winresource::WindowsResource::new();
            res.set("ProductName", "Folio");
            res.set("FileDescription", "Folio Paper Reader");
            res.set("CompanyName", "Folio Contributors");
            res.set("LegalCopyright", "MIT License");
            res.set("OriginalFilename", "Folio.exe");
            res.set("InternalName", "Folio");
            if ico.is_file() {
                res.set_icon(ico.to_str().unwrap());
            }
            if manifest.is_file() {
                if let Ok(xml) = std::fs::read_to_string(&manifest) {
                    res.set_manifest(&xml);
                }
            }
            res.compile().expect("failed to compile Windows resources");
        }
    }

    #[cfg(not(windows))]
    {
        let _ = PathBuf::new();
    }
}
