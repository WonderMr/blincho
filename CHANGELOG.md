# Changelog

Release notes are curated here before a version tag is pushed. The website keeps published GitHub release history and links to the full notes for each version.

## [Unreleased]

### Fixed

- On macOS, detect a call in Safari while Safari records from the microphone. Recording in another app that shows web pages is not reported as a Safari call.

## [1.11.0]

### Added

- On macOS, install later versions from within Blincho. The app downloads an update automatically or after you agree, depending on your update setting. It checks the file size, SHA-256, signature and notarization, then replaces itself when you quit. Install 1.11.0 manually once, because earlier versions have no installer.

### Changed

- Sign macOS packages with a Developer ID certificate and have them notarized by Apple. macOS treats the signed app as a new application identity and can ask for its permissions once more.

### Fixed

- On macOS, detect a call in Google Chrome, Chromium, Firefox, Microsoft Edge or Vivaldi while the browser records from the microphone. A voice message or voice input in a browser also counts as a call during that time.

### Security

- Update the rustls and cookie libraries to versions without the published advisories.

## [1.10.8]

### Fixed

- Stop repeated desktop statistics writes from growing the WebKit localStorage SQLite journal. Store statistics in a private native file with atomic replacement and coalesced saves.
- Migrate existing statistics only after the native file is durably saved, preserving settings and history. Flush the latest timer and input totals before quitting, with retry, cancel and explicit discard controls when saving fails.

## [1.10.7]

### Fixed

- Start a fresh desktop work cycle after a long screen lock or sleep, even while the interface is inactive. Preserve manual pauses and exclude locked or suspended time from work totals.
- Keep time already counted after unlocking when the interface returns, including during an interrupted break. Restore the pre-reset countdown when undoing the automatic reset and clear stale meeting-postponement status.

## [1.10.6]

### Added

- On macOS, resume break reminders after a detected meeting stops using the camera and microphone for five minutes. Show a 30-second warning before a strict automatic meeting break, with controls to keep working, continue the meeting or undo the change.
- Keep manual pauses intact and restore the previous countdown when undoing a meeting action. Cancel stale warning actions when the meeting, settings or camera state changes.

### Changed

- Document Local MCP setup for Claude Code and Cursor.

## [1.10.5]

### Changed

- Download the camera person-detection model from a pinned commit in WonderMr/blincho on GitHub when a camera feature is enabled, instead of including its weights in every desktop and browser build.
- Verify file sizes and SHA-256 before atomically caching the model on the device. Reuse the cache offline, show download progress in all 30 languages and leave camera options off after a failed or cancelled download.
- Prepare the model for previously enabled camera options after an app upgrade. Keep frame processing local and skip locking when preparation is unavailable.

## [1.10.4]

### Changed

- Remove the legacy Electron desktop runtime, dependencies, development scripts and packaging tools. Desktop builds now use only Rust and Tauri.
- Keep migration from existing Electron profiles and compatible update feeds for previously published releases.

## [1.10.3]

### Fixed

- Recognize active WebRTC calls in Vivaldi, including Preply lessons while waiting for the teacher, so enabled call postponement defers breaks. Keep ordinary audio and video playback excluded.
- Preserve the canonical Vivaldi application name in optional local call history and capture detection.

## [1.10.2]

### Fixed

- Skip automatic camera checks during detected calls, including post-break checks when call postponement and call history are disabled. Require a fresh supported call check before opening the camera and before locking after a break.
- Stop an automatic camera capture when a call is detected or its native presence evidence becomes stale. Release the camera stream and tray badge without locking or applying a canceled result.
- Disable the camera-lock setting when call detection is unavailable, including legacy Electron on Windows and Linux, and explain the unavailable detector in Settings.
- Bypass the legacy Electron call cache for automatic camera safety checks and treat probe failures as unknown.

## [1.10.1]

### Added

- Blinchiborg adapts to six optional features with 64 portraits, compact names in all 30 languages and matching desktop shortcuts. macOS .blincho documents change independently of the signed app bundle.

- Show a camera badge on Blincho's tray icon while the app holds a live camera stream, with an explicit camera label in all 30 interface languages. Camera and call badges compose with the current Blinchiborg portrait.
- Track camera ownership across presence checks and permission probes, including overlapping streams, cancellation, late acquisition and ended tracks. Restore the current portrait when the final capture ends.

### Fixed

- Reject stale camera reports after main-window navigation and preserve camera indication when the window is hidden in the tray. macOS and Electron also clear it after renderer termination.

## [1.10.0]

### Added

- Blinchiborg grows with six optional features, with 64 portraits and compact build names in all 30 interface languages. The same selected character appears in the app, tray preview, supported desktop surfaces and browser tab.
- Create an optional desktop shortcut from the build card in Settings. Its localized name and icon follow the enabled features on macOS, Windows and Linux. macOS uses a separate .blincho document and preserves the signed application bundle.
- Safely recover interrupted shortcut updates, preserve unrelated files and respect shortcut deletion. Windows portable shortcuts target the stable outer executable.

### Changed

- Place the daily tip and its action in one compact row, with translated text adapting to the available width.
- Open .blincho documents from Finder in an existing window or after a cold start, including documents delivered before the interface is ready.

## [1.9.0]

### Added

- Optional enhanced presence checks after one minute without input. Fresh call checks and local camera observations distinguish reading from absence, with a separate option to lock the session after confirmed absence.
- Optional anonymous input-event statistics for keyboard presses, clicks, scrolling and mouse movement. Five-minute local totals include a daily profile, CSV export and independent deletion, without text, key identities, app names, coordinates or individual event timestamps.
- Native input collectors for macOS with Input Monitoring permission, Windows and supported X11 sessions. Unsupported environments and permission failures remain explicit. All options are off by default and detailed input history stays outside Local MCP.

### Fixed

- Preserve active breaks and exercises while enhanced presence observations are renewed. Cancel stale camera decisions after new input, calls, power changes or settings changes.
- Preserve final input totals when collection stops, prevent cumulative snapshot replays from inflating counts, and clear native replay buffers when collection is disabled.
- Credit completed breaks after confirmed input in enhanced presence mode, without accepting stale or delayed samples.
- Recover macOS input monitoring after transient tap disablement and process Windows hook messages without polling delays. Keep native timer and power handling responsive while confirming a session lock.

## [1.8.15]

### Added

- Query local MCP statistics for individual days, calendar weeks or inclusive date ranges. Paginated daily and weekly summaries include focus, breaks, exercises and observed work, absence, pause and rest time.
- Read the first and last saved statistics dates, the device time zone and the start of detailed activity observations. Missing dates remain visible as gaps, and totals cover the full requested range.

### Fixed

- Preserve the exact window position and size after a lock, sleep or break when the display is unchanged, including windows placed partly outside the work area or across screens.
- Keep local MCP snapshots available for long daily histories while retaining bounded HTTP requests and excluding detailed activity, call names, journal answers and camera frames.

## [1.8.14]

### Added

- Connect local AI clients through an optional MCP server in desktop settings. Read timer status, settings and daily totals, or request normal timer actions. The server is off by default, listens only on this computer and requires a rotating access token.
- Copy connection settings from the app. Disabling MCP closes the listener and cancels pending commands. Commands preserve timer and break identity, respect strict mode and presence checks, and cannot affect a replacement break.

### Fixed

- Check camera presence only when a timed break ends. Keep the native deadline authoritative and preserve fresh-input safeguards before locking the computer.

## [1.8.13]

### Fixed

- Honor enabled call postponement in strict mode. Detected calls delay automatic breaks by five minutes and are checked again at the next deadline. After the call ends, the next break keeps the strict-mode behavior.
- Wait for the native break deadline before completing the break or checking camera presence when native command processing is delayed. Keep strict controls active until the native countdown finishes.

## [1.8.12]

This version was not published.

### Fixed

- Honor enabled call postponement in strict mode. Detected calls delay automatic breaks by five minutes and are checked again at the next deadline. After the call ends, the next break keeps the strict-mode behavior.

## [1.8.11]

This version was not published.

### Fixed

- Honor enabled call postponement in strict mode. Detected calls delay automatic breaks by five minutes and are checked again at the next deadline. After the call ends, the next break keeps the strict-mode behavior.

## [1.8.10]

This version was not published.

### Fixed

- Honor enabled call postponement in strict mode. Detected calls delay automatic breaks by five minutes and are checked again at the next deadline. After the call ends, the next break keeps the strict-mode behavior.

## [1.8.9]

This version was not published.

### Fixed

- Honor enabled call postponement in strict mode. Detected calls delay automatic breaks by five minutes and are checked again at the next deadline. After the call ends, the next break keeps the strict-mode behavior.

## [1.8.8]

### Fixed

- Check camera presence after timed breaks as well as before them, including strict mode. Ignore stationary mouse events generated when the fullscreen break closes and recheck system input before locking, so returning in another app cancels a stale absence decision.

## [1.8.7]

### Fixed

- Check camera presence when a timed break finishes as well as before it starts. With camera locking enabled, lock the computer if the user left during the break. Cancel pending checks on fresh input, pause, settings changes, a new break, exercise, lock or sleep. Keep unavailable-camera checks from locking the computer.

## [1.8.6]

### Fixed

- Detect background Chrome calls on macOS when WebRTC keeps the system awake without preventing display sleep, including calls with a muted microphone. Continue postponing breaks while the call is active.

## [1.8.5]

### Fixed

- Keep activity history date choices inside the app window so they remain visible and usable on macOS. Preserve older saved dates, keyboard selection, focus restoration and dismissal.
- Let Space open activity and source details without pausing the main timer.
- Allow exercise sound to be enabled for that exercise while keeping the saved global sound preference unchanged.
- Start an exercise or full routine from the first click after inactivity by waiting for fresh presence confirmation.
- Request notification permission when reminders are enabled and keep denied or canceled requests inactive.

## [1.8.4]

### Fixed

- Play the break completion sound exactly once when either the native timer or the visible countdown finishes first. Keep cancelled breaks silent and respect the existing sound settings.

## [1.8.3]

### Fixed

- Show one tray hover summary on macOS and Windows. Keep the system tooltip disabled while the preview window is available, including after timer and language updates, and retain the text fallback when the preview cannot be created.

## [1.8.2]

### Fixed

- Keep Settings and sound together on one sidebar row whenever their full controls fit. Wrap only when the translated label needs more room, without clipping text or reducing button sizes.
- Keep the instant-break action on its own full-width row across the exercise library, comfort journal, ergonomics and statistics screens.
- Size the statistics date selector to its translated content on wide layouts, so longer dates remain visible instead of being clipped by a fixed width.

## [1.8.1]

### Improved

- Use a narrower sidebar and tighter, consistent spacing across the main views. Keep navigation controls fully visible, including settings and sound at the minimum desktop window size.
- Adapt statistics to the available content width, with readable metric columns and a date selector that stays inside the page. Preserve translated labels and comfortable control sizes.
- Drag the native desktop window from empty areas of the sidebar, page margins and cards. Keep controls, text selection, scrolling and modal interactions available.

## [1.8.0]

### Added

- Check for a person with the camera at the end of a work interval and lock the desktop session after three distinct healthy frames without a detected person. The new setting is disabled by default. Manually enabling it immediately checks camera access and requests permission when needed; denied or unavailable access leaves it off.
- Process camera frames locally with a bundled person-detection model. Frames are not saved or uploaded; camera access ends after each check. Missing cameras, denied permission, unusable frames and failed checks skip locking and preserve the ordinary reminder.
- Expose session locking on macOS, Windows and Linux, verify the lock state, and translate the new controls into all 30 languages. Browser-only use does not lock the operating system.

## [1.7.3]

### Added

- Mark a currently detected call with a phone badge on the tray icon and show its application in the macOS and Windows hover preview. Linux shows the same call status in its tray menu. Restore the usual icon when the call ends or detection becomes unavailable.
- Show translated active, inactive, unavailable and disabled call states in all 30 languages. Keep the call row separate from the next-break countdown and pause, break and exercise phases.
- Refresh transient call status while break postponement or voluntary call history is enabled, including input-idle and manual pauses. Keep history off by default, reject stale detector results and clear the indicator on screen lock or sleep.

## [1.7.2]

### Added

- Show detected calls in daily statistics with their application, observed start and end, duration, per-app timelines and totals, average and longest call, and weekly call time.
- Record calls in the native background timer while the window is hidden, the timer is manually paused or strict mode is enabled. Keep call history locally across restarts and local midnight, and count overlapping calls only once in total elapsed time.
- Attribute detected calls to normalized desktop or browser application names on macOS, Windows and Linux. Localize call statistics in all 30 supported languages. Call detection uses approximate system signals and does not record conversation contents.
- Keep call history off by default with a separate opt-in switch, independent from postponing breaks during calls. Explain which local data is stored and provide call-history deletion without removing work, break, exercise or journal history.

## [1.7.1]

### Added

- Hover over the macOS or Windows tray icon to see the next break countdown and today's recorded work time and completed breaks, without interrupting the foreground application. Linux tray menus show the same live summary.
- Explore daily activity timelines with recorded work, inactivity, screen lock, sleep, manual pause, breaks and exercises. Select previous days and inspect exact intervals, first and last work, and average and longest work sessions.
- Compare weekly averages per calendar day and per day of use. Preserve older totals and explicitly identify hours without detailed records.
- Keep activity history locally, split observations and focus across local midnight, and distinguish unconfirmed time and future hours. Localize the new statistics in all 30 supported languages.

### Fixed

- Retry macOS strict-break focus while native window deminiaturization is pending, and stop requests at the real break deadline or an absence.
- Restore a minimized macOS main window when reopening from the Dock, including while its tray preview is visible.

## [1.6.4]

### Fixed

- macOS removes the Dock icon when Blincho is hidden in the tray and restores it when its window opens, including break completion and hidden startup. Native minimized windows retain their Dock entry.
- Rapid reopen and hide transitions preserve tray state, window placement and the working application focus.

## [1.6.3]

- Return to the previous tray-hidden, minimized or visible window state when a screen break ends or is cancelled.
- Restore the previous work application's focus on macOS, Windows and supported Linux X11 desktops when Blincho still owns the foreground.
- Preserve a newly chosen application or an explicitly started exercise and check real 20-second breaks with native focus fixtures.

## [1.6.2]

- Restore the previous monitor, window position and size after screen lock or sleep on macOS, Windows and Linux.
- Keep tray-hidden and minimized windows in the background after returning, without stealing focus.
- Preserve normal and maximized window placement across overlapping lock and sleep, display scale changes and interrupted fullscreen breaks.
- Use an accessible screen when the original monitor is disconnected and check window restoration in native desktop tests.

## [1.6.1]

- Keep strict macOS breaks above other applications' fullscreen Spaces and consume fresh scroll input with temporary native shield panels.
- Restore window presentation after the break deadline or cancellation and refresh shields when display geometry changes.
- Give downloads descriptive product, platform, architecture and package names while retaining compatibility links for existing update clients.
- Add Linux Debian and RPM installers for x64 and ARM64, with verified receipts, checksums and manual installation.

## [1.6.0]

- Move Windows and Linux desktop packages to Tauri and Rust, alongside macOS, on x64 and ARM64.
- Run the shared work and break timer in Rust while the window is hidden or minimized, with native activity, session lock and sleep integration.
- Preserve existing Electron settings and history through a private, one-time import into the system WebView.
- Keep localized tray controls, notifications, strict breaks and login startup on all supported operating systems.
- Publish verified native packages and checksums. Current Tauri packages are unsigned and use manual update installation.
- Preserve compatible historical Electron update feeds for already installed packages.

## [1.5.3]

- Keep the macOS titlebar and document fixed to the native viewport, removing the small whole-window scrollbar when opening the Timer.
- Resize the sidebar with the window and retain scrolling for long pages, short windows and sidebar controls.
- Check native viewport sizing, resize/restore, all five pages and reopening with an isolated WKWebView profile.

## [1.5.2]

- Make macOS package fixtures portable on Windows without relaxing real bundle permission checks.
- Validate the full Node suite and React build on Windows before merging.

## [1.5.1]

- Recover from failed Electron history imports with localized Retry and Continue without history actions, preserving original data and keeping app defaults out of failed imports.
- Preserve manual skipped-version checks when they join a background update request.
- Avoid timer-triggered compatibility exports, clean stale local bundles and bind macOS packages to their explicit Rust architecture.
- Accept an existing release tag after a concurrent creation only when it resolves to the expected commit.

## [1.5.0]

- Make Tauri the primary macOS app with a Rust timer and the system WKWebView. Windows and Linux continue to use Electron with the same React interface and 30 languages.
- Keep timing active while the macOS window is hidden, minimized or closed to the tray, with native idle, screen lock, sleep and meeting handling.
- Import existing Electron settings, journal answers and statistics once from a private copy of its Chromium database. Preserve the original profile and any existing Tauri data.
- Preserve the application identity, native menus, notifications, strict breaks and login startup behavior on macOS.
- Build macOS packages for Apple silicon and Intel with verified bundle metadata and checksums. Current macOS packages remain unsigned and install updates through manual website downloads.
- Keep verified historical Electron macOS feeds and the existing Windows and Linux release and update behavior.

## [1.4.2]

- Notify macOS users about newer releases without requiring Apple Developer signing. The notification opens the Blincho download page; installation remains manual.
- Remember the choice to stop update notifications and background checks across app restarts, while keeping manual checks available.
- Check release metadata with request cancellation, time and size limits, numeric version comparison and architecture matching.
- Clarify update settings and notifications in all 30 interface languages.

## [1.4.1]

- Launch the Blincho website and desktop app in 30 languages, including Armenian, with automatic detection and a saved manual language choice.
- Add Bengali, Indonesian, Vietnamese, Thai, Persian, Urdu, Hebrew, Dutch, Swedish, Czech, Romanian, Greek, Tamil and Telugu alongside the original 15 languages.
- Support right-to-left pages and app layouts for Arabic, Persian, Urdu and Hebrew, including native menus and notifications.
- Include the compact desktop interface, light/dark/system themes, localized settings and brief activity notifications.
- Ask before downloading updates, with explicit opt-in for automatic downloads and installation at the next app quit. Users can skip a version or disable background checks and prompts, while keeping manual checks available.
- Cancel pending checks, downloads and installation consent when updates are disabled. Keep unsupported packages on the manual download path.
- Publish native macOS, Windows and Linux downloads for Intel/AMD and ARM computers, with SHA-256 checksums and localized release history.
- Show verified signing and update support per download. macOS in-app updates require Developer ID signing and notarization. Windows and Linux lock/sleep behavior has automated coverage but has not been verified on physical hardware.

## Earlier development versions

Earlier versions were developed before this public release process. Their local validation records are not a public release archive. Future published releases remain available in the [GitHub release history](https://github.com/WonderMr/blincho/releases).

Release preparation note: the v1.3.2 build stopped before publication because the Linux AppImage architecture filename differed. The packaging script now normalizes that filename. The v1.3.3 attempt was cancelled before publication to include the expanded language set. Neither tag has public release files.

The v1.4.0 preparation build stopped before publication because a test fixture compared Windows paths with Unix separators. The fixture now uses portable path handling; the existing tag remains unchanged.

The v1.5.0 release was cancelled before publication to handle review findings. Its tag remains unchanged; the corrected release is v1.5.1.

The v1.5.1 release stopped before publication because synthetic macOS package tests assumed POSIX file mode bits on Windows. Its tag remains unchanged; v1.5.2 contains the portable fixtures.
