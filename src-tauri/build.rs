/// Compile macOS native bridges, link their system frameworks, and run Tauri build setup.
fn main() {
    println!("cargo:rerun-if-env-changed=BLINCHO_RELEASE_METADATA");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let app_store = std::env::var_os("CARGO_FEATURE_APP_STORE").is_some();
        // Each edition links only its own services: the App Store rejects
        // private API and self-updating applications.
        let (edition_source, edition_framework) = if app_store {
            ("native/app_store.m", "ServiceManagement")
        } else {
            ("native/updates.m", "Security")
        };
        let mut native = cc::Build::new();
        if app_store {
            native.define("BLINCHO_APP_STORE", None);
        }
        native
            .file("native/macos.m")
            .file("native/notifications.m")
            .file("native/capture.m")
            .file(edition_source)
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("blincho_macos");
        for framework in [
            "AppKit",
            "Foundation",
            "CoreGraphics",
            "UserNotifications",
            "CoreAudio",
            "CoreMediaIO",
            edition_framework,
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
        println!("cargo:rerun-if-changed=native/macos.m");
        println!("cargo:rerun-if-changed=native/notifications.m");
        println!("cargo:rerun-if-changed=native/capture.m");
        println!("cargo:rerun-if-changed=native/updates.m");
        println!("cargo:rerun-if-changed=native/app_store.m");
    }
    tauri_build::build();
}
