//! Download and install an update for a Developer ID signed macOS application.
//!
//! The release manifest selects a package and bounds its size and hash. Trust
//! comes from Apple's signature: a replacement must carry this running
//! application's own Developer ID team and be notarized before it is offered.

use crate::updates::{Installer, Package, Progress, StagedUpdate};
use reqwest::{redirect, Url};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CStr, CString},
    fs::{self, File},
    io::{Read, Write},
    os::unix::{ffi::OsStrExt, fs::MetadataExt},
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
    time::Duration,
};

const BUNDLE_IDENTIFIER: &str = "com.myeyes.app";
const BUNDLE_NAME: &str = "Blincho.app";
const MAX_PACKAGE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_REDIRECTS: usize = 3;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
// Covers the whole transfer. A slow connection retries at the next check.
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30 * 60);

extern "C" {
    fn blincho_running_team(output: *mut libc::c_char, capacity: usize) -> i32;
    fn blincho_verify_bundle(
        path: *const libc::c_char,
        team: *const libc::c_char,
        identifier: *const libc::c_char,
        version: *const libc::c_char,
        require_notarized: i32,
    ) -> i32;
}

type Verify = dyn Fn(&Path, &str, bool) -> bool + Send + Sync;

/// A verified replacement. Dropping it removes the private staging directory,
/// which holds the previous application after a successful exchange.
struct Staged {
    application: PathBuf,
    version: String,
    bundle: PathBuf,
    verify: Arc<Verify>,
    _directory: tempfile::TempDir,
}

struct MacInstaller {
    application: PathBuf,
    staging: PathBuf,
    verify: Arc<Verify>,
}

fn path_string(path: &Path) -> Result<CString, String> {
    CString::new(path.as_os_str().as_bytes()).map_err(|_| "Invalid update path".to_string())
}

fn running_team() -> Option<String> {
    let mut buffer = [0 as libc::c_char; 32];
    if unsafe { blincho_running_team(buffer.as_mut_ptr(), buffer.len()) } != 1 {
        return None;
    }
    unsafe { CStr::from_ptr(buffer.as_ptr()) }
        .to_str()
        .ok()
        .map(str::to_string)
}

fn verify_bundle(bundle: &Path, team: &str, identifier: &str, version: &str, online: bool) -> bool {
    let (Ok(bundle), Ok(team), Ok(identifier), Ok(version)) = (
        path_string(bundle),
        CString::new(team),
        CString::new(identifier),
        CString::new(version),
    ) else {
        return false;
    };
    unsafe {
        blincho_verify_bundle(
            bundle.as_ptr(),
            team.as_ptr(),
            identifier.as_ptr(),
            version.as_ptr(),
            i32::from(online),
        ) == 1
    }
}

fn writable(path: &Path) -> bool {
    path_string(path).is_ok_and(|path| unsafe { libc::access(path.as_ptr(), libc::W_OK) } == 0)
}

/// The enclosing `.app` of an executable in `Contents/MacOS`. Gatekeeper runs a
/// quarantined download from a read-only translocated copy, which has no
/// stable installed location to replace.
fn application_bundle(executable: &Path) -> Option<PathBuf> {
    let directory = executable.parent()?;
    let bundle = directory.parent()?.parent()?;
    (directory.ends_with("Contents/MacOS")
        && bundle.extension().is_some_and(|value| value == "app")
        && !bundle
            .components()
            .any(|part| part.as_os_str() == "AppTranslocation"))
    .then(|| bundle.to_path_buf())
}

/// Redirects from GitHub release links lead only to GitHub's own asset hosts.
fn allowed_download(url: &Url) -> bool {
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url
            .host_str()
            .is_some_and(|host| host == "github.com" || host.ends_with(".githubusercontent.com"))
}

fn copy_package(
    mut reader: impl Read,
    mut writer: impl Write,
    package: &Package,
    progress: &Progress,
) -> Result<(), String> {
    let mut hash = Sha256::new();
    let mut received = 0_u64;
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let count = reader
            .read(&mut buffer)
            .map_err(|_| "Update download failed".to_string())?;
        if count == 0 {
            break;
        }
        received += count as u64;
        if received > package.size {
            return Err("Update package is larger than published".into());
        }
        hash.update(&buffer[..count]);
        writer
            .write_all(&buffer[..count])
            .map_err(|_| "Update storage failed".to_string())?;
        if !progress(received) {
            return Err("Update download cancelled".into());
        }
    }
    let digest = hash
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    if received != package.size || digest != package.sha256 {
        return Err("Update package does not match its published hash".into());
    }
    writer
        .flush()
        .map_err(|_| "Update storage failed".to_string())
}

fn fetch_package(package: &Package, archive: &Path, progress: &Progress) -> Result<(), String> {
    let url = Url::parse(&package.url).map_err(|_| "Invalid update URL".to_string())?;
    if !allowed_download(&url) || package.size == 0 || package.size > MAX_PACKAGE_BYTES {
        return Err("Invalid update package".into());
    }
    let response = reqwest::blocking::Client::builder()
        .https_only(true)
        .redirect(redirect::Policy::custom(|attempt| {
            if attempt.previous().len() > MAX_REDIRECTS || !allowed_download(attempt.url()) {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .no_proxy()
        .timeout(DOWNLOAD_TIMEOUT)
        .connect_timeout(CONNECT_TIMEOUT)
        .user_agent(concat!(
            "Blincho/",
            env!("CARGO_PKG_VERSION"),
            " (+https://blincho.app)"
        ))
        .build()
        .and_then(|client| client.get(url).send())
        .map_err(|_| "Update download failed".to_string())?;
    if response.status().as_u16() != 200
        || response
            .content_length()
            .is_some_and(|size| size != package.size)
    {
        return Err("Invalid update response".into());
    }
    let file = File::create_new(archive).map_err(|_| "Update storage failed".to_string())?;
    copy_package(response, file, package, progress)
}

fn exchange(replacement: &Path, application: &Path) -> Result<(), String> {
    let (from, to) = (path_string(replacement)?, path_string(application)?);
    // Atomic on APFS: the installed path always holds a complete application.
    if unsafe { libc::renamex_np(from.as_ptr(), to.as_ptr(), libc::RENAME_SWAP) } == 0 {
        return Ok(());
    }
    let error = std::io::Error::last_os_error();
    if error.raw_os_error() != Some(libc::ENOTSUP) {
        return Err(format!("Update installation failed: {error}"));
    }
    let previous = replacement.with_file_name("previous.app");
    fs::rename(application, &previous)
        .map_err(|error| format!("Update installation failed: {error}"))?;
    fs::rename(replacement, application).map_err(|error| {
        let restored = fs::rename(&previous, application);
        format!("Update installation failed: {error}; previous application restored: {restored:?}")
    })
}

/// Available only for an installed Developer ID build in a location this user
/// can replace. Otherwise returns the reason for manual updates.
pub fn for_running_application(data_dir: &Path) -> Result<Arc<dyn Installer>, &'static str> {
    let team = running_team().ok_or("unsigned-mac")?;
    std::env::current_exe()
        .and_then(|path| path.canonicalize())
        .ok()
        .and_then(|executable| application_bundle(&executable))
        .and_then(|application| {
            MacInstaller::new(
                application,
                data_dir.join("update-staging"),
                Arc::new(move |bundle, version, notarized| {
                    verify_bundle(bundle, &team, BUNDLE_IDENTIFIER, version, notarized)
                }),
            )
        })
        .map(|installer| Arc::new(installer) as Arc<dyn Installer>)
        .ok_or("manual-package")
}

impl MacInstaller {
    fn new(application: PathBuf, staging: PathBuf, verify: Arc<Verify>) -> Option<Self> {
        let parent = application.parent()?;
        if !writable(parent) || !writable(&application) {
            return None;
        }
        // A previous process may have ended before it could install or clean up.
        if staging.symlink_metadata().is_ok() {
            fs::remove_dir_all(&staging).ok()?;
        }
        fs::create_dir_all(&staging).ok()?;
        // Exchanging directories works only within one volume.
        (staging.metadata().ok()?.dev() == application.metadata().ok()?.dev()).then_some(Self {
            application,
            staging,
            verify,
        })
    }

    fn stage(&self, directory: tempfile::TempDir, version: &str) -> Result<Staged, String> {
        let archive = directory.path().join("package.zip");
        let extracted = directory.path().join("extracted");
        let status = Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .arg(&archive)
            .arg(&extracted)
            .status()
            .map_err(|_| "Update extraction failed".to_string())?;
        if !status.success() {
            return Err("Update extraction failed".into());
        }
        let _ = fs::remove_file(&archive);
        let bundle = extracted.join(BUNDLE_NAME);
        let entries = fs::read_dir(&extracted)
            .map_err(|_| "Update extraction failed".to_string())?
            .count();
        if entries != 1
            || !bundle
                .symlink_metadata()
                .is_ok_and(|metadata| metadata.is_dir())
        {
            return Err("Unexpected update package contents".into());
        }
        if !(self.verify)(&bundle, version, true) {
            return Err("Update signature was rejected".into());
        }
        Ok(Staged {
            application: self.application.clone(),
            version: version.to_string(),
            bundle,
            verify: self.verify.clone(),
            _directory: directory,
        })
    }
}

impl Installer for MacInstaller {
    fn download(
        &self,
        package: &Package,
        progress: &Progress,
    ) -> Result<Box<dyn StagedUpdate>, String> {
        let directory = tempfile::Builder::new()
            .prefix("update-")
            .tempdir_in(&self.staging)
            .map_err(|_| "Update storage failed".to_string())?;
        fetch_package(package, &directory.path().join("package.zip"), progress)?;
        Ok(Box::new(self.stage(directory, &package.version)?))
    }
}

impl StagedUpdate for Staged {
    fn install(self: Box<Self>) -> Result<(), String> {
        // The bundle may have waited for days. Recheck its bytes without a
        // network request, which could delay logout.
        if !(self.verify)(&self.bundle, &self.version, false) {
            return Err("Update signature was rejected".into());
        }
        exchange(&self.bundle, &self.application)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn package(bytes: &[u8]) -> Package {
        Package {
            version: "1.11.0".into(),
            url: "https://github.com/WonderMr/blincho/releases/download/v1.11.0/a.zip".into(),
            size: bytes.len() as u64,
            sha256: Sha256::digest(bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect(),
        }
    }

    fn application(directory: &Path, content: &str) -> PathBuf {
        let bundle = directory.join(BUNDLE_NAME);
        fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
        fs::write(bundle.join("Contents/MacOS/blincho"), content).unwrap();
        bundle
    }

    fn content(bundle: &Path) -> String {
        fs::read_to_string(bundle.join("Contents/MacOS/blincho")).unwrap()
    }

    fn archive(source: &Path, destination: &Path) {
        assert!(Command::new("/usr/bin/ditto")
            .args(["-c", "-k", "--sequesterRsrc", "--keepParent"])
            .arg(source)
            .arg(destination)
            .status()
            .unwrap()
            .success());
    }

    #[test]
    fn package_bytes_must_match_the_published_size_and_hash() {
        let bytes = vec![7_u8; 200_000];
        let expected = package(&bytes);
        let mut output = Vec::new();
        let seen = Mutex::new(Vec::new());
        copy_package(&bytes[..], &mut output, &expected, &|count| {
            seen.lock().unwrap().push(count);
            true
        })
        .unwrap();
        assert_eq!(output, bytes);
        assert_eq!(seen.lock().unwrap().last(), Some(&200_000));

        let mut changed = bytes.clone();
        changed[199_999] ^= 1;
        assert!(copy_package(&changed[..], std::io::sink(), &expected, &|_| true).is_err());
        assert!(copy_package(&bytes[..199_999], std::io::sink(), &expected, &|_| true).is_err());
        let mut longer = bytes.clone();
        longer.push(7);
        assert!(copy_package(&longer[..], std::io::sink(), &expected, &|_| true).is_err());
        assert_eq!(
            copy_package(&bytes[..], std::io::sink(), &expected, &|_| false).unwrap_err(),
            "Update download cancelled"
        );
    }

    #[test]
    fn downloads_stay_on_github_over_https() {
        for valid in [
            "https://github.com/WonderMr/blincho/releases/download/v1.11.0/a.zip",
            "https://release-assets.githubusercontent.com/a?token=b",
        ] {
            assert!(allowed_download(&Url::parse(valid).unwrap()), "{valid}");
        }
        for invalid in [
            "http://github.com/a.zip",
            "https://github.com:8443/a.zip",
            "https://user@github.com/a.zip",
            "https://github.com.evil.test/a.zip",
            "https://githubusercontent.com.evil.test/a.zip",
            "https://evilgithubusercontent.com/a.zip",
            "https://blincho.app/a.zip",
        ] {
            assert!(
                !allowed_download(&Url::parse(invalid).unwrap()),
                "{invalid}"
            );
        }
        let mut unsafe_package = package(b"a");
        unsafe_package.url = "https://evil.test/a.zip".into();
        let directory = tempfile::tempdir().unwrap();
        let archive = directory.path().join("package.zip");
        assert!(fetch_package(&unsafe_package, &archive, &|_| true).is_err());
        assert!(!archive.exists());
    }

    #[test]
    fn only_a_stable_application_bundle_can_be_replaced() {
        assert_eq!(
            application_bundle(Path::new(
                "/Applications/Blincho.app/Contents/MacOS/blincho"
            )),
            Some(PathBuf::from("/Applications/Blincho.app"))
        );
        for path in [
            "/work/target/release/blincho",
            "/work/Contents/MacOS/blincho",
            "/private/var/folders/x/T/AppTranslocation/UUID/d/Blincho.app/Contents/MacOS/blincho",
        ] {
            assert_eq!(application_bundle(Path::new(path)), None, "{path}");
        }
    }

    #[test]
    fn staged_archive_is_verified_twice_then_replaces_the_application() {
        let root = tempfile::tempdir().unwrap();
        let installed = application(&root.path().join("Applications"), "old");
        let update = application(&root.path().join("build"), "new");
        let staging = root.path().join("profile/update-staging");
        fs::create_dir_all(staging.join("update-abandoned")).unwrap();
        let checks = Arc::new(Mutex::new(Vec::new()));
        let seen = checks.clone();
        let installer = MacInstaller::new(
            installed.clone(),
            staging.clone(),
            Arc::new(move |bundle, version, notarized| {
                seen.lock()
                    .unwrap()
                    .push((content(bundle), version.to_string(), notarized));
                true
            }),
        )
        .unwrap();
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
        let directory = tempfile::tempdir_in(&staging).unwrap();
        archive(&update, &directory.path().join("package.zip"));
        let staged = installer.stage(directory, "1.11.0").unwrap();
        assert_eq!(content(&installed), "old");
        Box::new(staged).install().unwrap();
        assert_eq!(content(&installed), "new");
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
        assert_eq!(
            *checks.lock().unwrap(),
            [
                ("new".into(), "1.11.0".into(), true),
                ("new".into(), "1.11.0".into(), false)
            ]
        );
    }

    #[test]
    fn rejected_signatures_and_unexpected_contents_keep_the_installed_application() {
        let root = tempfile::tempdir().unwrap();
        let installed = application(&root.path().join("Applications"), "old");
        let update = application(&root.path().join("build"), "new");
        let staging = root.path().join("update-staging");
        let accept = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let decision = accept.clone();
        let installer = MacInstaller::new(
            installed.clone(),
            staging.clone(),
            Arc::new(move |_, _, _| decision.load(std::sync::atomic::Ordering::SeqCst)),
        )
        .unwrap();
        let prepare = |source: &Path| {
            let directory = tempfile::tempdir_in(&staging).unwrap();
            archive(source, &directory.path().join("package.zip"));
            directory
        };
        assert!(installer.stage(prepare(&update), "1.11.0").is_err());
        accept.store(true, std::sync::atomic::Ordering::SeqCst);
        let other = root.path().join("build/Other.app");
        fs::create_dir_all(&other).unwrap();
        assert!(installer.stage(prepare(&other), "1.11.0").is_err());
        // The staged bundle is rejected when it changes before Quit.
        let staged = installer.stage(prepare(&update), "1.11.0").unwrap();
        accept.store(false, std::sync::atomic::Ordering::SeqCst);
        assert!(Box::new(staged).install().is_err());
        assert_eq!(content(&installed), "old");
        assert_eq!(fs::read_dir(&staging).unwrap().count(), 0);
    }

    #[test]
    fn unsigned_test_process_and_bundles_are_not_trusted() {
        assert_eq!(running_team(), None);
        let root = tempfile::tempdir().unwrap();
        assert_eq!(
            for_running_application(root.path()).err(),
            Some("unsigned-mac")
        );
        assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
        let bundle = application(root.path(), "unsigned");
        assert!(!verify_bundle(
            &bundle,
            "ABCDE12345",
            BUNDLE_IDENTIFIER,
            "1.11.0",
            false
        ));
        for (team, identifier) in [
            ("ABCDE1234", BUNDLE_IDENTIFIER),
            ("ABCDE12345\" or anchor apple", BUNDLE_IDENTIFIER),
            ("ABCDE12345", "a\" or anchor apple or identifier \"a"),
        ] {
            assert!(!verify_bundle(&bundle, team, identifier, "1.11.0", false));
        }
    }

    /// Checks real Apple signatures, which a build machine may not have:
    /// `BLINCHO_SIGNED_APP=/path/App.app BLINCHO_SIGNED_IDENTITY=TEAM:bundle.id:version`.
    #[test]
    #[ignore = "needs an installed notarized Developer ID application"]
    fn notarized_application_matches_only_its_own_team_identifier_and_version() {
        let application = PathBuf::from(std::env::var("BLINCHO_SIGNED_APP").unwrap());
        let identity = std::env::var("BLINCHO_SIGNED_IDENTITY").unwrap();
        let [team, identifier, version] =
            identity.split(':').collect::<Vec<_>>().try_into().unwrap();
        for online in [false, true] {
            assert!(verify_bundle(
                &application,
                team,
                identifier,
                version,
                online
            ));
            assert!(!verify_bundle(
                &application,
                "ABCDE12345",
                identifier,
                version,
                online
            ));
            assert!(!verify_bundle(
                &application,
                team,
                "com.other.app",
                version,
                online
            ));
            assert!(!verify_bundle(
                &application,
                team,
                identifier,
                "0.0.1",
                online
            ));
        }
    }
}
