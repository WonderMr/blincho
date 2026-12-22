#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
mod parsing;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
use linux as native;
#[cfg(target_os = "macos")]
use macos as native;
use regex::Regex;
#[cfg(target_os = "windows")]
use windows as native;

pub use native::FocusTarget;

/// Capture the external application/window before the break takes foreground focus.
/// Native window operations, including these helpers, run on the UI thread.
pub fn capture_focus() -> Option<FocusTarget> {
    native::capture_focus()
}

/// Return focus only while Blincho still owns it. A user-selected app or a stale
/// target is an intentional no-op. Call before hiding/minimizing our window.
pub fn restore_focus(target: &FocusTarget) -> Result<(), String> {
    native::restore_focus(target)
}

#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn may_restore_focus(
    own_process: u32,
    foreground_process: Option<u32>,
    target_process: u32,
    target_is_original: bool,
) -> bool {
    foreground_process == Some(own_process)
        && target_process != 0
        && target_process != own_process
        && target_is_original
}

/// A failed native probe stays unknown. The timer deliberately pauses while presence
/// cannot be confirmed, rather than counting work based on invented zero idle time.
#[derive(Clone, Copy, Debug, Default)]
pub struct Presence {
    pub idle_seconds: Option<f64>,
    pub locked: Option<bool>,
}
pub fn presence() -> Presence {
    let mut value = native::presence();
    value.idle_seconds = value
        .idle_seconds
        .filter(|seconds| seconds.is_finite() && *seconds >= 0.);
    value
}
pub fn observe_power(callback: extern "C" fn(i32)) -> Result<(), String> {
    native::observe_power(callback)
}
pub fn power_source() -> &'static str {
    native::power_source()
}
pub fn lock_computer(test_profile: bool) -> Result<bool, String> {
    request_computer_lock(test_profile)?;
    confirm_computer_lock(test_profile)
}
pub fn request_computer_lock(test_profile: bool) -> Result<(), String> {
    if test_profile || std::env::var_os("BLINCHO_PROTOTYPE_TEST_DIR").is_some() {
        return Err("Computer locking is disabled in test profiles".into());
    }
    native::request_lock()
}
pub fn confirm_computer_lock(test_profile: bool) -> Result<bool, String> {
    lock_computer_with(
        test_profile || std::env::var_os("BLINCHO_PROTOTYPE_TEST_DIR").is_some(),
        || Ok(()),
        native::lock_confirmed,
        || std::thread::sleep(Duration::from_millis(50)),
    )
}
fn lock_computer_with(
    test_profile: bool,
    request: impl FnOnce() -> Result<(), String>,
    mut confirmed: impl FnMut() -> Option<bool>,
    mut wait: impl FnMut(),
) -> Result<bool, String> {
    if test_profile {
        return Err("Computer locking is disabled in test profiles".into());
    }
    request()?;
    let deadline = Instant::now() + Duration::from_secs(3);
    // A successful native request can be asynchronous or ignored by a desktop
    // without a screen locker. Only confirmed state is reported as success.
    for _ in 0..60 {
        if confirmed() == Some(true) {
            return Ok(true);
        }
        if Instant::now() >= deadline {
            break;
        }
        wait();
    }
    Err("The computer lock could not be confirmed".into())
}
pub fn notifications_initialize(clicked: extern "C" fn()) {
    native::notifications_initialize(clicked);
}
pub async fn notification_permission(app: &tauri::AppHandle) -> Result<bool, String> {
    native::notification_permission(app).await
}
pub async fn notification_send(
    app: &tauri::AppHandle,
    title: String,
    body: String,
) -> Result<bool, String> {
    if title.len() > 1024 || body.len() > 8192 || title.contains('\0') || body.contains('\0') {
        return Err("Invalid notification text".into());
    }
    native::notification_send(app, title, body).await
}
pub fn preferred_languages() -> Vec<String> {
    native::preferred_languages()
}
/// The App Store accepts only public API, and macOS has none for locking.
pub const LOCK_SUPPORTED: bool = !cfg!(feature = "app-store");
pub fn meeting_supported() -> bool {
    native::meeting_supported()
}
#[cfg(target_os = "macos")]
pub unsafe fn window_level(pointer: *mut std::ffi::c_void, strict: bool) {
    macos::window_level(pointer, strict);
}
#[cfg(target_os = "macos")]
pub fn defer_to_running_copy(show: bool) -> bool {
    macos::defer_to_running_copy(show)
}
#[cfg(target_os = "macos")]
pub fn strict_shield_count() -> i32 {
    macos::strict_shield_count()
}
#[cfg(target_os = "macos")]
pub fn activation_policy(app: &tauri::AppHandle) -> Option<i32> {
    macos::activation_policy(app)
}
use serde::Serialize;
use std::{
    io::Read,
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingStatus {
    pub in_meeting: bool,
    pub supported: bool,
    pub applications: Vec<String>,
    /// Passive device-use metadata only. None must never be treated as off.
    pub capture_active: Option<bool>,
    /// Distinguishes a failed sample from a runtime without this probe.
    pub capture_supported: bool,
}
impl MeetingStatus {
    /// Normalize meeting application names and derive activity from detector support, leaving
    /// capture metadata unknown and unsupported.
    pub fn detected(applications: Vec<String>, supported: bool) -> Self {
        let applications = normalize_meeting_applications(&applications);
        Self {
            in_meeting: supported && !applications.is_empty(),
            supported,
            applications,
            capture_active: None,
            capture_supported: false,
        }
    }
    /// Construct an inactive meeting result with explicit detector support and no capture-probe
    /// metadata.
    pub fn inactive(supported: bool) -> Self {
        Self {
            in_meeting: false,
            supported,
            applications: vec![],
            capture_active: None,
            capture_supported: false,
        }
    }
}
pub fn normalize_meeting_applications(values: &[String]) -> Vec<String> {
    parsing::normalize_meeting_applications(values)
}
#[derive(Default)]
struct MeetingCache {
    revision: u64,
    status: Option<(Instant, u64, MeetingStatus)>,
}
pub struct MeetingMonitor {
    cache: Mutex<MeetingCache>,
    test_status: Mutex<Option<MeetingStatus>>,
}
impl MeetingMonitor {
    const BACKGROUND_CACHE_TTL: Duration = Duration::from_secs(3);

    pub fn new() -> Self {
        Self {
            cache: Mutex::new(MeetingCache::default()),
            test_status: Mutex::new(None),
        }
    }
    /// Replace simulated meeting state with normalized application names and invalidate cached
    /// observations.
    pub fn set_test_status(&self, active: bool, applications: Vec<String>) {
        let applications = if active {
            let applications = normalize_meeting_applications(&applications);
            if applications.is_empty() {
                vec!["unknown".into()]
            } else {
                applications
            }
        } else {
            vec![]
        };
        *self.test_status.lock().unwrap() = Some(MeetingStatus {
            in_meeting: active,
            supported: true,
            applications,
            capture_active: None,
            capture_supported: false,
        });
        self.invalidate();
    }
    /// Update capture metadata on an existing simulated meeting result and invalidate the
    /// cache.
    pub fn set_test_capture(&self, active: Option<bool>, supported: bool) {
        if let Some(status) = self.test_status.lock().unwrap().as_mut() {
            status.capture_active = active;
            status.capture_supported = supported;
        }
        self.invalidate();
    }
    pub fn invalidate(&self) {
        let mut cache = self.cache.lock().unwrap();
        cache.revision = cache.revision.wrapping_add(1);
        cache.status = None;
    }
    pub fn inactive_status(&self) -> MeetingStatus {
        let supported = self
            .test_status
            .lock()
            .unwrap()
            .as_ref()
            .map(|status| status.supported)
            .or_else(|| {
                self.cache
                    .lock()
                    .unwrap()
                    .status
                    .as_ref()
                    .map(|(_, _, status)| status.supported)
            })
            .unwrap_or(cfg!(target_os = "macos"));
        self.invalidate();
        MeetingStatus::inactive(supported)
    }
    pub fn check(&self, epoch: u64, absent: bool) -> MeetingStatus {
        if absent {
            return self.inactive_status();
        }
        self.check_with(epoch, false, native::meeting_status)
    }
    pub fn check_fresh(&self, epoch: u64) -> MeetingStatus {
        self.check_with(epoch, true, native::meeting_status)
    }
    fn check_with(
        &self,
        epoch: u64,
        fresh: bool,
        probe: impl FnOnce() -> MeetingStatus,
    ) -> MeetingStatus {
        if let Some(value) = self.test_status.lock().unwrap().as_ref() {
            return value.clone();
        }
        let mut cache = self.cache.lock().unwrap();
        if let Some((at, generation, value)) = &cache.status {
            if !fresh && *generation == epoch && at.elapsed() < Self::BACKGROUND_CACHE_TTL {
                return value.clone();
            }
        }
        cache.revision = cache.revision.wrapping_add(1);
        let revision = cache.revision;
        drop(cache);
        let result = probe();
        let mut cache = self.cache.lock().unwrap();
        // Clearing history or changing the policy may invalidate a slow probe
        // while it runs. Such a result must never restore the old cache.
        if cache.revision == revision {
            cache.status = Some((Instant::now(), epoch, result.clone()));
        }
        result
    }
}
pub(super) fn bounded_probe(program: &str, args: &[&str]) -> Option<String> {
    bounded_probe_with_exit(program, args, None)
}
pub(super) fn bounded_probe_with_exit(
    program: &str,
    args: &[&str],
    no_match_exit: Option<i32>,
) -> Option<String> {
    const LIMIT: u64 = 256 * 1024;
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .spawn()
        .ok()?;
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() as u64 > LIMIT {
            return None;
        }
        String::from_utf8(bytes).ok()
    });
    let deadline = Instant::now() + Duration::from_secs(1);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let output = reader.join().ok().flatten();
    match status {
        Some(value) if value.success() => output,
        Some(value) if no_match_exit.is_some() && value.code() == no_match_exit => {
            output.map(|_| String::new())
        }
        _ => None,
    }
}
/// Lowercase macOS browser process and bundle names whose call signals count as meetings.
const MACOS_BROWSERS: [&str; 6] = [
    "google chrome",
    "chromium",
    "safari",
    "firefox",
    "microsoft edge",
    "vivaldi",
];
pub fn active_meeting_applications(output: &str) -> Vec<String> {
    static SUMMARY: OnceLock<Regex> = OnceLock::new();
    static ASSERTION: OnceLock<Regex> = OnceLock::new();
    let summary = SUMMARY
        .get_or_init(|| Regex::new(r"(?m)^\s*PreventUserIdleDisplaySleep\s+(\d+)\s*$").unwrap());
    let display_sleep_prevented = summary
        .captures(output)
        .is_some_and(|capture| capture[1].parse::<u32>().is_ok_and(|value| value > 0));
    let assertion = ASSERTION.get_or_init(|| {
        Regex::new(r#"(?i)\bpid\s+\d+\((.+?)\):.*?\b\d+:\d+:\d+\s+(\w+)\s+named:\s*"([^"]*)""#)
            .unwrap()
    });
    let applications = output
        .lines()
        .filter_map(|line| assertion.captures(line))
        .filter_map(|capture| {
            let display_assertion =
                display_sleep_prevented && &capture[2] == "PreventUserIdleDisplaySleep";
            let owner = capture[1].trim().to_lowercase();
            let name = capture[3].to_lowercase();
            let known = [
                "zoom",
                "zoom.us",
                "cpthost",
                "microsoft teams",
                "teams",
                "webex",
                "skype",
                "facetime",
            ]
            .contains(&owner.as_str());
            let browser = MACOS_BROWSERS.contains(&owner.as_str());
            let webrtc = name == "webrtc" || name.starts_with("webrtc ");
            // Background Chrome calls can keep the system awake without
            // preventing display sleep, including while the microphone is muted.
            let background_webrtc = browser
                && webrtc
                && matches!(
                    &capture[2],
                    "NoIdleSleepAssertion" | "PreventUserIdleSystemSleep"
                );
            let meeting = background_webrtc
                || display_assertion
                    && (known || browser && (webrtc || name.contains("meet.google.com")));
            meeting
                .then(|| parsing::meeting_application(&owner).map(String::from))
                .flatten()
        })
        .collect::<Vec<_>>();
    normalize_meeting_applications(&applications)
}
#[cfg(any(target_os = "macos", test))]
fn needs_zoom_capture_probe(applications: &[String]) -> bool {
    !applications.iter().any(|application| application == "Zoom")
}
/// Browsers that capture the microphone, from the per-client assertions coreaudiod lists in
/// `pmset -g assertions`. Some browser calls, such as WhatsApp Web, hold no WebRTC assertion,
/// so a browser microphone stream is a meeting heuristic, as on Linux. Playback is excluded.
#[cfg(any(target_os = "macos", test))]
fn audio_input_browser_applications(
    output: &str,
    mut executable_path: impl FnMut(i32) -> Option<String>,
    mut webkit_host_candidates: impl FnMut(i32) -> Vec<RunningApplication>,
) -> Vec<String> {
    let applications = audio_input_client_pids(output)
        .into_iter()
        .filter_map(|pid| {
            let path = executable_path(pid)?;
            if is_system_webkit_media_service(&path) {
                safari_hosts_webkit_service(pid, &webkit_host_candidates(pid)).then_some("Safari")
            } else {
                browser_bundle_application(&path)
            }
        })
        .map(String::from)
        .collect::<Vec<_>>();
    normalize_meeting_applications(&applications)
}
/// An application known to LaunchServices, with the name macOS shows for it.
#[cfg(any(target_os = "macos", test))]
#[derive(Clone, Debug)]
struct RunningApplication {
    pid: i32,
    bundle: String,
    name: String,
}
/// Whether an executable is the system WebKit service that captures and plays media. Every app
/// with a web view has its own instance, so the path alone does not name a browser.
#[cfg(any(target_os = "macos", test))]
fn is_system_webkit_media_service(path: &str) -> bool {
    path.starts_with("/System/")
        && path.ends_with("/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU")
}
/// Whether Safari hosts this WebKit media service. WebKit names each instance after its host's
/// localized name, for example "Safari Graphics and Media". The words around the name depend on
/// the language, so look for Safari's current name. Another app whose own name contains it, such
/// as "Safari Notes", also matches its own service and rules Safari out. A host that macOS does
/// not list as a running application, such as an extension, cannot do that.
#[cfg(any(target_os = "macos", test))]
fn safari_hosts_webkit_service(pid: i32, running: &[RunningApplication]) -> bool {
    let Some(service) = running.iter().find(|application| application.pid == pid) else {
        return false;
    };
    let Some(safari) = running.iter().find(|application| {
        application.bundle == "com.apple.Safari" && !application.name.is_empty()
    }) else {
        return false;
    };
    service.name.contains(&safari.name)
        && !running.iter().any(|application| {
            application.bundle != "com.apple.Safari"
                && !application.bundle.starts_with("com.apple.WebKit.")
                && application.name.contains(&safari.name)
                && service.name.contains(&application.name)
        })
}
/// Client PIDs of coreaudiod assertions whose resources include an audio input device.
#[cfg(any(target_os = "macos", test))]
fn audio_input_client_pids(output: &str) -> Vec<i32> {
    static OWNER: OnceLock<Regex> = OnceLock::new();
    static CLIENT: OnceLock<Regex> = OnceLock::new();
    let owner = OWNER.get_or_init(|| Regex::new(r"^\s*pid\s+\d+\((.+?)\):").unwrap());
    let client = CLIENT.get_or_init(|| Regex::new(r"^\tCreated for PID:\s*(\d+)\b").unwrap());
    let mut pids = Vec::new();
    // (owned by coreaudiod, client PID, audio input resource) for the current assertion.
    let mut current: Option<(bool, Option<i32>, bool)> = None;
    let mut finish = |current: &mut Option<(bool, Option<i32>, bool)>| {
        if let Some((true, Some(pid), true)) = current.take() {
            pids.push(pid);
        }
    };
    for line in output.lines() {
        if !line.starts_with('\t') {
            finish(&mut current);
            current = owner
                .captures(line)
                .map(|capture| (capture[1].trim() == "coreaudiod", None, false));
            continue;
        }
        let Some((_, pid, audio_input)) = current.as_mut() else {
            continue;
        };
        if let Some(capture) = client.captures(line) {
            *pid = capture[1].parse::<i32>().ok().filter(|pid| *pid > 0);
        } else if let Some(resources) = line.trim_start().strip_prefix("Resources:") {
            *audio_input |= resources.split_whitespace().any(|item| item == "audio-in");
        }
    }
    finish(&mut current);
    pids.sort_unstable();
    pids.dedup();
    pids
}
/// The browser whose application bundle contains an executable. Chromium browsers capture audio
/// in a helper app nested inside the browser bundle, so the outermost bundle names the browser.
#[cfg(any(target_os = "macos", test))]
fn browser_bundle_application(path: &str) -> Option<&'static str> {
    let bundle = path
        .split('/')
        .find_map(|component| {
            let (name, extension) = component.rsplit_once('.')?;
            extension.eq_ignore_ascii_case("app").then_some(name)
        })?
        .to_lowercase();
    MACOS_BROWSERS
        .contains(&bundle.as_str())
        .then(|| parsing::meeting_application(&bundle))
        .flatten()
}
#[cfg(test)]
pub fn active_meeting_assertion(output: &str) -> bool {
    !active_meeting_applications(output).is_empty()
}
pub fn open_external(url: &str) -> Result<(), String> {
    if url.len() > 4096 {
        return Err("Invalid external URL".into());
    }
    let parsed = reqwest::Url::parse(url).map_err(|_| "Invalid external URL")?;
    if parsed.scheme() != "https"
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("Only HTTPS links without credentials are supported".into());
    }
    native::open_external(parsed.as_str())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn bounded_process_probe_distinguishes_no_match_from_failures() {
        assert_eq!(
            bounded_probe_with_exit("/bin/sh", &["-c", "printf '123\\n'"], Some(1)),
            Some("123\n".into())
        );
        assert_eq!(
            bounded_probe_with_exit("/bin/sh", &["-c", "exit 1"], Some(1)),
            Some(String::new())
        );
        assert_eq!(
            bounded_probe_with_exit("/bin/sh", &["-c", "exit 2"], Some(1)),
            None
        );
        assert_eq!(bounded_probe("/bin/sh", &["-c", "exit 1"]), None);
        assert_eq!(
            bounded_probe_with_exit("/missing/blincho-probe", &[], Some(1)),
            None
        );
    }
    #[test]
    fn test_profiles_never_issue_a_lock_request() {
        assert!(lock_computer_with(
            true,
            || panic!("Must not lock"),
            || panic!("Must not probe"),
            || panic!("Must not wait")
        )
        .is_err());
    }
    #[test]
    fn lock_request_errors_are_preserved_without_probing() {
        assert_eq!(
            lock_computer_with(
                false,
                || Err("Native failure".into()),
                || panic!("Must not probe"),
                || panic!("Must not wait")
            ),
            Err("Native failure".into())
        );
    }
    #[test]
    fn accepted_lock_request_waits_for_confirmed_state() {
        let mut samples = [Some(false), None, Some(true)].into_iter();
        let mut waits = 0;
        assert_eq!(
            lock_computer_with(false, || Ok(()), || samples.next().unwrap(), || waits += 1),
            Ok(true)
        );
        assert_eq!(waits, 2);
    }
    #[test]
    fn accepted_but_unconfirmed_lock_requests_fail() {
        for state in [Some(false), None] {
            let mut probes = 0;
            assert!(lock_computer_with(
                false,
                || Ok(()),
                || {
                    probes += 1;
                    state
                },
                || {}
            )
            .is_err());
            assert_eq!(probes, 60);
        }
    }
    #[test]
    fn focus_restoration_requires_own_foreground_and_original_external_target() {
        assert!(may_restore_focus(10, Some(10), 20, true));
        assert!(!may_restore_focus(10, Some(30), 20, true));
        assert!(!may_restore_focus(10, None, 20, true));
        assert!(!may_restore_focus(10, Some(10), 10, true));
        assert!(!may_restore_focus(10, Some(10), 0, true));
        assert!(!may_restore_focus(10, Some(10), 20, false));
    }
    #[test]
    fn focus_target_can_be_cloned_and_stored_in_window_session() {
        fn requires_traits<T: Clone + Send + Sync>() {}
        requires_traits::<FocusTarget>();
    }
    fn assertion(owner: &str, kind: &str, name: &str) -> String {
        format!("PreventUserIdleDisplaySleep 1\n pid 42({owner}): [0x1] 00:01:20 {kind} named: \"{name}\"")
    }
    #[test]
    fn meeting_assertion_ignores_media_and_wrong_power_type() {
        assert!(active_meeting_assertion(&assertion(
            "zoom.us",
            "PreventUserIdleDisplaySleep",
            "video meeting"
        )));
        assert!(active_meeting_assertion(&assertion(
            "Google Chrome",
            "PreventUserIdleDisplaySleep",
            "WebRTC call"
        )));
        assert!(!active_meeting_assertion(&assertion(
            "Google Chrome",
            "PreventUserIdleDisplaySleep",
            "Playing video"
        )));
        assert!(!active_meeting_assertion(&assertion(
            "Spotify",
            "PreventUserIdleDisplaySleep",
            "WebRTC"
        )));
        assert!(!active_meeting_assertion(&assertion(
            "zoom.us",
            "PreventUserIdleSystemSleep",
            "video meeting"
        )));
        assert!(!active_meeting_assertion(
            &assertion("zoom.us", "PreventUserIdleDisplaySleep", "meeting")
                .replace("Sleep 1", "Sleep 0")
        ));
    }
    #[test]
    fn background_browser_webrtc_does_not_require_display_sleep_prevention() {
        let output = "PreventUserIdleDisplaySleep 0\nPreventUserIdleSystemSleep 1\n   pid 98974(Google Chrome): [0x000ef28000019b96] 00:17:39 NoIdleSleepAssertion named: \"WebRTC has active PeerConnections\"";
        assert_eq!(active_meeting_applications(output), ["Google Chrome"]);
        for playback in ["Playing audio", "Playing video"] {
            assert!(active_meeting_applications(
                &output.replace("WebRTC has active PeerConnections", playback)
            )
            .is_empty());
        }
        for owner in ["Spotify", "caffeinate", "zoom.us"] {
            assert!(
                active_meeting_applications(&output.replace("Google Chrome", owner)).is_empty()
            );
        }
        for kind in ["BackgroundTask", "InternalPreventDisplaySleep"] {
            assert!(
                active_meeting_applications(&output.replace("NoIdleSleepAssertion", kind))
                    .is_empty()
            );
        }
        assert_eq!(
            active_meeting_applications(
                &output.replace("NoIdleSleepAssertion", "PreventUserIdleSystemSleep")
            ),
            ["Google Chrome"]
        );
    }
    #[test]
    fn browser_microphone_capture_is_a_call_without_webrtc_assertions() {
        let helper = "/Applications/Vivaldi.app/Contents/Frameworks/Vivaldi Framework.framework/Versions/8.3.4191.45/Helpers/Vivaldi Helper.app/Contents/MacOS/Vivaldi Helper";
        let output = "Listed by owning process:\n   pid 676(coreaudiod): [0x00360b5d00018248] 00:00:42 PreventUserIdleSystemSleep named: \"com.apple.audio.BuiltInMicrophoneDevice.context.preventuseridlesleep\"  \n\tCreated for PID: 4242. \n\tResources: audio-in BuiltInMicrophoneDevice \n   pid 13957(Vivaldi): [0x00360b5a000184d7] 00:00:41 NoIdleSleepAssertion named: \"Playing audio\"  \nKernel Assertions: 0x100=MAGICWAKE\n";
        let paths = |pid| (pid == 4242).then(|| helper.to_string());
        // Without the microphone signal, a WhatsApp Web call looks like playback.
        assert!(active_meeting_applications(output).is_empty());
        assert_eq!(
            audio_input_browser_applications(output, paths, |_| vec![]),
            ["Vivaldi"]
        );
        for playback in ["audio-out BuiltInMicrophoneDevice", "BuiltInSpeakerDevice"] {
            let output = output.replace("audio-in BuiltInMicrophoneDevice", playback);
            assert!(audio_input_browser_applications(&output, paths, |_| vec![]).is_empty());
        }
        assert!(audio_input_browser_applications(
            &output.replace("coreaudiod", "Vivaldi"),
            paths,
            |_| vec![]
        )
        .is_empty());
        assert!(audio_input_browser_applications(output, |_| None, |_| vec![]).is_empty());
        for path in [
            "/System/Library/PrivateFrameworks/CoreSpeech.framework/corespeechd",
            "/Applications/zoom.us.app/Contents/MacOS/zoom.us",
            "/Applications/NotVivaldi.app/Contents/MacOS/NotVivaldi",
            "/Applications/Vivaldi/Contents/MacOS/Vivaldi",
        ] {
            assert!(
                audio_input_browser_applications(output, |_| Some(path.into()), |_| vec![])
                    .is_empty()
            );
        }
    }
    const WEBKIT_GPU: &str = "/System/Volumes/Preboot/Cryptexes/OS/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU";
    fn application(pid: i32, bundle: &str, name: &str) -> RunningApplication {
        RunningApplication {
            pid,
            bundle: bundle.into(),
            name: name.into(),
        }
    }
    /// Applications detected while the WebKit media service with PID 4242 records.
    fn webkit_capture(path: &str, running: &[RunningApplication]) -> Vec<String> {
        // A WebKit recording on macOS 27.3: echo cancellation adds an output to the same assertion.
        let output = "   pid 676(coreaudiod): [0x1] 00:00:42 PreventUserIdleSystemSleep named: \"com.apple.audio.VPAUAggregateAudioDevice-0x10482fb90.context.preventuseridlesleep\"  \n\tCreated for PID: 4242. \n\tResources: audio-in audio-out BuiltInMicrophoneDevice \n";
        audio_input_browser_applications(
            output,
            |pid| (pid == 4242).then(|| path.to_string()),
            |pid| {
                assert_eq!(pid, 4242);
                running.to_vec()
            },
        )
    }
    #[test]
    fn safari_microphone_capture_is_found_through_its_webkit_service() {
        // Safari and the service use Safari's language, whatever the app names look like there.
        for (safari, service) in [
            ("Safari", "Safari Graphics and Media"),
            ("Safari", "Графика и медиафайлы (Safari)"),
            ("Safari", "Safari-Grafiken und -Medien"),
            ("Safari", "Safariのグラフィックとメディア"),
            ("Safari浏览器", "Safari浏览器图形和媒体"),
            ("سفاري", "رسومات ووسائط سفاري"),
        ] {
            let running = [
                application(2454, "com.myeyes.app", "Blincho"),
                application(2593, "com.apple.WebKit.GPU", "Blincho Graphics and Media"),
                application(900, "com.apple.Safari", safari),
                application(4242, "com.apple.WebKit.GPU", service),
            ];
            assert_eq!(
                webkit_capture(WEBKIT_GPU, &running),
                ["Safari"],
                "{service}"
            );
        }
    }
    #[test]
    fn other_webkit_apps_that_record_are_not_reported_as_safari() {
        let safari = application(900, "com.apple.Safari", "Safari");
        let safari_service = application(901, "com.apple.WebKit.GPU", "Safari Graphics and Media");
        for (bundle, name) in [
            ("com.raycast.macos", "Raycast"),
            ("com.myeyes.app", "Blincho"),
            // Names that contain "Safari" belong to their own app.
            ("com.example.notes", "Safari Notes"),
            ("com.example.notes", "Notes for Safari"),
            ("com.example.copy", "Safari"),
            // A program outside an app bundle has no identifier.
            ("", "SafariRecorder"),
        ] {
            let running = [
                safari.clone(),
                safari_service.clone(),
                application(700, bundle, name),
                application(
                    4242,
                    "com.apple.WebKit.GPU",
                    &format!("{name} Graphics and Media"),
                ),
            ];
            assert!(webkit_capture(WEBKIT_GPU, &running).is_empty(), "{name}");
        }
    }
    #[test]
    fn unattributed_webkit_capture_names_no_browser() {
        let safari = application(900, "com.apple.Safari", "Safari");
        let service = application(4242, "com.apple.WebKit.GPU", "Safari Graphics and Media");
        let running = [safari.clone(), service.clone()];
        assert_eq!(webkit_capture(WEBKIT_GPU, &running), ["Safari"]);
        for running in [
            vec![],
            vec![safari.clone()],
            vec![service.clone()],
            vec![application(900, "com.apple.Safari", ""), service.clone()],
            vec![
                safari.clone(),
                application(4242, "com.apple.WebKit.GPU", ""),
            ],
            vec![
                safari,
                application(4243, "com.apple.WebKit.GPU", &service.name),
            ],
        ] {
            assert!(
                webkit_capture(WEBKIT_GPU, &running).is_empty(),
                "{running:?}"
            );
        }
        for path in [
            WEBKIT_GPU.strip_prefix("/System").unwrap(),
            "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.Networking.xpc/Contents/MacOS/com.apple.WebKit.Networking",
        ] {
            assert!(webkit_capture(path, &running).is_empty(), "{path}");
        }
    }
    #[test]
    fn audio_input_clients_come_only_from_coreaudiod_input_details() {
        let output = "   pid 676(coreaudiod): [0x1] 00:25:15 PreventUserIdleSystemSleep named: \"com.apple.audio.AudioTap-505D.context.preventuseridlesleep\"  \n\tCreated for PID: 999. \n\tResources: audio-in C31471DB \n   pid 676(coreaudiod): [0x2] 00:00:01 PreventUserIdleSystemSleep named: \"com.apple.audio.BuiltInSpeakerDevice.context.preventuseridlesleep\"  \n\tCreated for PID: 78798. \n\tResources: audio-out BuiltInSpeakerDevice \n   pid 676(coreaudiod): [0x3] 00:00:01 PreventUserIdleSystemSleep named: \"com.apple.audio.USBMic.context.preventuseridlesleep\"  \n\tResources: audio-in USBMic \n\tCreated for PID: 501. \n   pid 676(coreaudiod): [0x4] 00:00:01 PreventUserIdleSystemSleep named: \"com.apple.audio.Mic.context.preventuseridlesleep\"  \n\tResources: audio-in Mic \n   pid 70520(Claude): [0x5] 00:21:22 NoIdleSleepAssertion named: \"Electron\"  \n\tCreated for PID: 12. \n\tResources: audio-in Mic \n   pid 676(coreaudiod): [0x6] 00:00:01 PreventUserIdleSystemSleep named: \"com.apple.audio.Mic2.context.preventuseridlesleep\"  \n\tCreated for PID: 999. \n\tResources: audio-in Mic2 \n   id=561  level=255 0x100=MAGICWAKE\n\tCreated for PID: 13. \n\tResources: audio-in Mic \n";
        assert_eq!(audio_input_client_pids(output), [501, 999]);
        assert!(audio_input_client_pids(&output.replace("audio-in", "audio-inx")).is_empty());
        assert!(audio_input_client_pids(&output.replace("PID: ", "PID: -")).is_empty());
    }
    #[test]
    fn browser_bundles_resolve_from_nested_helper_executables() {
        for (path, application) in [
            (
                "/Applications/Google Chrome.app/Contents/Frameworks/Google Chrome Framework.framework/Versions/131.0.6778.86/Helpers/Google Chrome Helper.app/Contents/MacOS/Google Chrome Helper",
                Some("Google Chrome"),
            ),
            (
                "/Applications/Microsoft Edge.app/Contents/Frameworks/Microsoft Edge Framework.framework/Helpers/Microsoft Edge Helper.app/Contents/MacOS/Microsoft Edge Helper",
                Some("Microsoft Edge"),
            ),
            (
                "/Applications/Firefox.app/Contents/MacOS/plugin-container.app/Contents/MacOS/plugin-container",
                Some("Firefox"),
            ),
            (
                "/Users/me/Applications/Chromium.app/Contents/MacOS/Chromium",
                Some("Chromium"),
            ),
            ("/Applications/Safari.app/Contents/MacOS/Safari", Some("Safari")),
            ("/Applications/VIVALDI.APP/Contents/MacOS/Vivaldi", Some("Vivaldi")),
            (
                "/System/Library/Frameworks/WebKit.framework/Versions/A/XPCServices/com.apple.WebKit.GPU.xpc/Contents/MacOS/com.apple.WebKit.GPU",
                None,
            ),
            ("/Applications/Spotify.app/Contents/MacOS/Spotify", None),
            ("/usr/bin/afplay", None),
            ("", None),
        ] {
            assert_eq!(browser_bundle_application(path), application, "{path}");
        }
    }
    #[test]
    fn vivaldi_preply_waiting_room_is_detected_without_remote_audio() {
        let output = "PreventUserIdleDisplaySleep 1\nPreventUserIdleSystemSleep 1\n   pid 13957(Vivaldi): [0x0016b9d90001950b] 00:03:40 NoIdleSleepAssertion named: \"WebRTC has active PeerConnections\"\n   pid 13957(Vivaldi): [0x0016b9da0005950c] 00:03:39 NoDisplaySleepAssertion named: \"Video Wake Lock\"";
        assert_eq!(active_meeting_applications(output), ["Vivaldi"]);
        assert_eq!(
            active_meeting_applications(&output.replace("DisplaySleep 1", "DisplaySleep 0")),
            ["Vivaldi"]
        );
        for kind in ["PreventUserIdleSystemSleep", "PreventUserIdleDisplaySleep"] {
            assert_eq!(
                active_meeting_applications(&output.replace("NoIdleSleepAssertion", kind)),
                ["Vivaldi"]
            );
        }
        for playback in ["Playing audio", "Playing video", "Video Wake Lock"] {
            assert!(active_meeting_applications(
                &output.replace("WebRTC has active PeerConnections", playback)
            )
            .is_empty());
        }
        for owner in ["Vivaldi Helper", "NotVivaldi"] {
            assert!(active_meeting_applications(&output.replace("Vivaldi", owner)).is_empty());
        }
    }
    #[test]
    fn meeting_assertions_attribute_multiple_apps_without_retaining_titles() {
        let output = [
            assertion(
                "CptHost",
                "PreventUserIdleDisplaySleep",
                "Alice's Zoom meeting",
            ),
            assertion("zoom.us", "PreventUserIdleDisplaySleep", "private call"),
            assertion(
                "Google Chrome",
                "PreventUserIdleDisplaySleep",
                "WebRTC https://meet.google.com/private-room",
            ),
            assertion(
                "Microsoft Teams",
                "PreventUserIdleDisplaySleep",
                "private customer",
            ),
            assertion("Firefox", "PreventUserIdleDisplaySleep", "Playing video"),
        ]
        .join("\n");
        assert_eq!(
            active_meeting_applications(&output),
            ["Google Chrome", "Microsoft Teams", "Zoom"]
        );
    }
    #[test]
    fn modeled_meeting_status_keeps_legacy_boolean_and_filters_applications() {
        let monitor = MeetingMonitor::new();
        monitor.set_test_status(true, vec![]);
        let unknown = monitor.check(0, false);
        assert!(unknown.in_meeting && unknown.supported);
        assert_eq!(unknown.applications, ["unknown"]);
        monitor.set_test_status(
            true,
            vec![
                "Zoom.exe".into(),
                "CptHost".into(),
                "private meeting title".into(),
            ],
        );
        assert_eq!(monitor.check(0, false).applications, ["Zoom"]);
        monitor.set_test_status(false, vec!["Zoom".into()]);
        let inactive = monitor.check(0, false);
        assert!(!inactive.in_meeting);
        assert!(inactive.applications.is_empty());
    }
    #[test]
    fn another_assertion_does_not_suppress_the_zoom_capture_fallback() {
        let applications = active_meeting_applications(&assertion(
            "Microsoft Teams",
            "PreventUserIdleDisplaySleep",
            "private call",
        ));
        assert!(needs_zoom_capture_probe(&applications));
        assert!(needs_zoom_capture_probe(&["Google Chrome".into()]));
        assert!(!needs_zoom_capture_probe(&[
            "Zoom".into(),
            "Microsoft Teams".into()
        ]));
    }
    #[test]
    fn expiry_probe_bypasses_cached_positive_and_negative_background_samples() {
        let monitor = MeetingMonitor::new();
        let zoom = || MeetingStatus::detected(vec!["Zoom".into()], true);
        let inactive = || MeetingStatus::inactive(true);
        assert!(monitor.check_with(0, false, zoom).in_meeting);
        assert!(monitor.check_with(0, false, inactive).in_meeting);
        assert!(!monitor.check_with(0, true, inactive).in_meeting);
        assert!(!monitor.check_with(0, false, zoom).in_meeting);
        assert!(monitor.check_with(0, true, zoom).in_meeting);
    }
    #[test]
    fn background_calls_share_a_three_second_cache_and_refresh_after_expiry() {
        let monitor = MeetingMonitor::new();
        assert!(
            monitor
                .check_with(7, false, || MeetingStatus::detected(
                    vec!["Zoom".into()],
                    true
                ))
                .in_meeting
        );
        let mut cache = monitor.cache.lock().unwrap();
        let (at, _, _) = cache.status.as_mut().unwrap();
        *at = Instant::now() - Duration::from_millis(2500);
        drop(cache);
        assert!(
            monitor
                .check_with(7, false, || panic!(
                    "Background heartbeat should reuse its cache"
                ))
                .in_meeting
        );
        let mut cache = monitor.cache.lock().unwrap();
        let (at, _, _) = cache.status.as_mut().unwrap();
        *at = Instant::now() - Duration::from_millis(3100);
        drop(cache);
        assert!(
            !monitor
                .check_with(7, false, || MeetingStatus::inactive(true))
                .in_meeting
        );
        assert!(
            monitor
                .check_with(8, false, || MeetingStatus::detected(
                    vec!["Discord".into()],
                    true
                ))
                .in_meeting
        );
    }
    #[test]
    fn absence_returns_inactive_without_probing_and_invalidates_old_cache() {
        let monitor = MeetingMonitor::new();
        assert!(
            monitor
                .check_with(0, false, || MeetingStatus::detected(
                    vec!["Zoom".into()],
                    true
                ))
                .in_meeting
        );
        let absent = monitor.check(0, true);
        assert!(!absent.in_meeting && absent.supported);
        assert!(absent.applications.is_empty());
        assert!(
            !monitor
                .check_with(0, false, || MeetingStatus::inactive(true))
                .in_meeting
        );
    }
    #[test]
    fn invalidation_during_a_probe_cannot_restore_the_cleared_cache() {
        let monitor = MeetingMonitor::new();
        let result = monitor.check_with(0, false, || {
            monitor.invalidate();
            MeetingStatus::detected(vec!["Zoom".into()], true)
        });
        assert!(result.in_meeting);
        assert!(monitor.cache.lock().unwrap().status.is_none());
        let fresh = monitor.check_with(0, false, || MeetingStatus::inactive(true));
        assert!(!fresh.in_meeting);
    }
    #[test]
    fn an_older_probe_cannot_overwrite_a_newer_fresh_cache_sample() {
        let monitor = MeetingMonitor::new();
        monitor.check_with(0, false, || {
            assert!(
                !monitor
                    .check_with(0, true, || MeetingStatus::inactive(true))
                    .in_meeting
            );
            MeetingStatus::detected(vec!["Zoom".into()], true)
        });
        assert!(
            !monitor
                .check_with(0, false, || panic!("Newest sample should remain cached"))
                .in_meeting
        );
    }
    #[test]
    fn unsafe_external_schemes_do_not_open_any_program() {
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "https://user:secret@example.com",
            "https:///",
            "mailto:user@example.com",
        ] {
            assert!(open_external(url).is_err());
        }
    }
}
