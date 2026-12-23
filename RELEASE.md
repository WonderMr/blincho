# Desktop releases and update feeds

The release pipeline builds native macOS, Windows and Linux packages for x64 and arm64. All six targets use Rust/Tauri from version 1.6.0. Historical versions 1.5.0 through 1.5.3 used Tauri on macOS and Electron on Windows and Linux. Older releases used Electron. The current source tree only builds Tauri packages; historical receipts and feeds remain readable. `com.myeyes.app` remains the application ID. The package version, npm lockfile, Cargo package version, Tauri configuration and `vX.Y.Z` tag must match. Curated release notes come from that version's `CHANGELOG.md` section.

The publication jobs also launch the exact Windows portable executable, Linux AppImage and extracted macOS archive in isolated profiles before uploading them. These checks verify real packaged WebView startup, history import, hidden timer progression, break expiry and persistence after restart. They still model idle and unlocked presence; physical lock/sleep and notification display remain separate checks.

Native jobs also exercise the local MCP settings switch, authenticated initialization, public aggregate data, timer actions and immediate listener shutdown in an isolated profile. MCP remains off by default in user profiles.

## Vulnerability gate

`Vulnerability scan` checks the complete npm and Cargo lockfiles on pull requests,
merge queues, pushes to `main`, manual runs and a daily schedule. A separate npm
registry audit covers advisories beyond Trivy's database. It sends the public
npm package inventory to the public npm advisory API without installing packages
or running scripts. Trivy 0.76.1
includes development and platform-specific locked packages, all severities, and
issues without a known fix. Scanner/database errors and missing or unparsed
lockfiles fail the check. Repository ignore policies are disabled.

The inventory follows the exact commit: historical Electron-only releases require
the npm lock; commits declaring the Rust app also require its Cargo lock.
The release workflow scans the exact commit resolved by `prepare` before validation,
packaging, publication or website deployment. A scan failure stops that chain.
Require `Vulnerability scan` in the `main` branch rules after this workflow lands;
workflow failure alone does not prevent a merge into an unprotected branch.
When dependency remediation changes source or locks, create a new release version
and tag. The original immutable tag still points to its original dependencies;
retrying that tag does not pick up later fixes. An advisory database correction
can be rechecked against the same unchanged tag. Rolling back this policy requires reverting
the workflow change and updating its required-check rule together.

## Publication

After reviewing and merging the version and changelog, create and push its version tag or dispatch the release workflow on main with that tag. A retry accepts an existing immutable version tag. Never move or recreate an existing tag.

1. Validate versions, the pinned Tauri CLI, changelog, tests and frontend build.
2. Build on six native OS and architecture runners. Each installs Rust 1.92.0 and CMake 3.31.10, checks formatting, and runs locked Cargo checks and tests for its explicit target. Linux installs WebKitGTK 4.1, GTK/tray dependencies, packaging tools and GStreamer. Windows runners must include the matching Visual Studio C++ tools and 7-Zip. Each native job also launches the real renderer with isolated history, checks the hidden timer and break, and verifies restart persistence. Linux smoke uses Xvfb, DBus and Openbox. Its isolated presence state models idle and unlocked status, so this check does not establish physical idle, lock or suspend behavior. All six jobs must succeed.
3. Verify the fourteen distinct packages, six compatibility aliases and six receipts against their actual bytes. Generate `SHA256SUMS.txt` over all twenty-six files, upload a draft with twenty-seven assets including the checksum document, compare GitHub digests and sizes, validate the complete metadata, then publish the beta prerelease. Releases through 1.6.0 retain sixteen files.
4. Read published release history, verify checksums and receipts, generate the website manifest and compatible historical Electron feeds, build the localized website, validate the Worker bundle and deploy them together.

A failed build or verification stops publication. A failed upload leaves a draft. Only a matching draft can be resumed. Published assets are never replaced on retry, and their existing checksums, receipts and signing information are verified again. The highest numeric version is latest. Retrying an older tag cannot replace a newer website. Workflow concurrency serializes releases and deployment.

The manual retry for immutable `v1.4.2` repairs one Windows-only test fixture import. Its commit must remain `c77cca3653171ecf84818039ca95913573709b9e`. The `--import` argument changes to a file URL; packaged application sources remain those of the tag. Newer tags do not use this repair.

## Windows CI notification area

Windows desktop preparation normally requires `Shell_NotifyIconW` add, tooltip update and delete operations to succeed. The GitHub Actions ARM64 Windows image can reject `NIM_ADD` even with Explorer and its responsive taskbar in the runner's session. `scripts/prepare-windows-desktop.ps1` permits `-AllowUnavailableNotificationArea` only on that ARM64 CI environment. Before accepting the exception, it compiles and runs the independent native Windows SDK probe on the same VM. The probe must confirm the expected 976-byte ARM64 `NOTIFYICONDATAW` layout, a responsive taskbar, and rejection of all four add variants both initially and after message pumping. Missing evidence or any other desktop preparation failure stops the job. The probe results do not establish the cause of the rejection.

The same script makes sure that the smoke tests can check window focus. The ARM64 image signs in with the Windows first-run privacy page open, and that page keeps every other window out of the foreground. So does the Start menu, which Windows opens when the page closes. In CI the script closes both before it restarts Explorer, because the page can survive that restart, and checks again when the desktop is ready. If either of them stays in front, preparation stops the job and names its process. With the page closed first, the notification area accepted icons on all 14 ARM64 machines checked on 2026-12-23, so neither the restart nor the exception above was needed there. Both stay as a fallback.

Preparation passes a SHA-256-bound JSON proof in `RUNNER_TEMP` through `GITHUB_ENV`. Both actual call smoke tests validate its machine, runner session, workflow job, run, attempt, commit, timestamp and probe source hashes, then recheck the SDK layout, responsive taskbar and all four failures. A platform or environment flag alone cannot relax icon assertions. If native icon updates succeed after preparation, their successful active and restored transitions remain required. If they return the observed Windows error `-2147467259`, the tests require failed attempt counters, zero successful updates, cleared errors after call end or detection disable, and cooldown behavior. The result reports unavailable native display separately from passing call logic.

Tooltip checks accept only that same native error with the same independently verified SDK proof, and report their native display state as unverified. On working notification areas they require successful tooltip suppression while the hover window exists, text fallback when it is unavailable, and suppression again after recovery.

This exception leaves notification-area display unverified. Live calls with history off, inactive and disabled detection, native hover popups and focus guards, real renderer, history, hidden timer, break expiry, restart persistence, autostart and release-package launch checks must still pass. CI presence is simulated, so physical idle, lock and suspend behavior and visible tray/notification behavior require separate desktop verification.

## Packages and verification

| Current package | Build and verification | Updates |
| --- | --- | --- |
| macOS zip | Locked Cargo build, custom `.app` bundle, plist, native architecture and signature checks | In-app when signed and notarized, otherwise manual |
| Windows setup exe | Tauri NSIS bundler, unpack with 7-Zip, verify embedded native executable and unsigned PE headers | Manual |
| Windows portable exe | The same verified native Rust executable, without an installer | Manual |
| Linux AppImage | Tauri bundler, extract AppDir, verify native executable, AppRun and runtime libraries | Manual |
| Linux tar.gz | Archive the verified AppDir, then extract and verify the final archive's executable | Manual |
| Linux deb | Tauri Debian installer, inspect with dpkg-deb, extract and verify the native executable, desktop entry, icons and dependencies | Manual |
| Linux rpm | Tauri RPM installer, inspect RPM metadata and requirements, extract with bsdtar and verify the native executable, desktop entry, icons and dependencies | Manual |

From 1.6.1, downloads use `Blincho-Screen-Breaks-X.Y.Z-{macOS|Windows|Linux}-{x64|ARM64}-{Setup|Portable}`. Windows installers end in `-Setup.exe`; Windows standalone applications end in `-Portable.exe`. macOS archives end in `-Portable.zip`; portable Linux packages end in `-Portable.AppImage` or `-Portable.tar.gz`. Linux installers end in `-Setup.deb` or `-Setup.rpm`, for example `Blincho-Screen-Breaks-1.6.1-Linux-ARM64-Setup.deb`. Both installer formats are available for x64 and ARM64 and require manual installation. Names contain only ASCII letters, digits, periods and hyphens, so they remain safe in download folders, checksum documents and URLs.

Published releases through 1.6.0 retain their exact `Blincho-X.Y.Z-{macos|windows|linux}-{x64|arm64}` filenames. From 1.6.1, the manifest and receipt validators require the complete descriptive package set, including Debian/RPM installers and six compatibility aliases. New releases include identical legacy aliases for the macOS ZIP, Windows setup EXE and Linux AppImage on each architecture, because published native clients check for those exact names. Debian and RPM installers have only their descriptive filenames. The website shows fourteen distinct descriptive downloads. Receipts keep their existing JSON filenames, record both package names where an alias exists and require matching alias hashes and sizes. Historical packages and update feeds are never renamed.

Windows and Linux invoke the npm-locked `@tauri-apps/cli` 2.12.2 with `build --target TARGET --bundles BUNDLES --ci --no-sign --no-binary-patching -- --locked`. Windows uses `nsis`; Linux uses `appimage,deb,rpm` from 1.6.1 and `appimage` on 1.6.0. Linux CI installs `rpm` and `libarchive-tools` for package inspection and extraction. The bundler output directory is removed before building to prevent stale packages from entering the release. `--no-binary-patching` disables Tauri bundle-type mutation; Linux deployment can still adjust ELF library paths. No Tauri updater artifacts or updater plugin are configured. macOS updates use the native installer described below.

The build injects a `BLINCHO_RELEASE_METADATA` JSON string. `get_runtime_metadata` returns that compile-time string, keeping the identity, version, OS, architecture and manual update status in the executable. Packaging checks this exact string and native PE/ELF architecture. Windows verifies there is no PE certificate table and compares the extracted NSIS executable with the portable executable. Linux verifies the bundler's deployed AppDir executable and compares extracted AppImage/archive payloads with it. linuxdeploy may adjust ELF library paths during deployment; `NO_STRIP=1` avoids its stripping step and related Ubuntu 24.04 tool incompatibilities.

The Windows NSIS installer itself is x86 even when its application is native arm64. It uses Tauri's WebView2 `downloadBootstrapper` mode when the runtime is absent. The portable executable requires an installed WebView2 runtime. Linux packages are built on Ubuntu 24.04 with WebKitGTK 4.1. AppImage and tar.gz include the bundler's AppDir libraries and media framework; run `AppRun` from the extracted tar.gz directory. Debian and RPM install the native executable under `usr/bin/blincho`, with a desktop entry and icons. They depend on the distribution's WebKitGTK, GTK, tray libraries and GStreamer base/good plugins instead of bundling the AppDir library set. Compatibility with older distributions needs separate testing; packaging does not claim a lower Linux baseline.

macOS runs `cargo build --manifest-path src-tauri/Cargo.toml --release --locked --target TARGET`, then `scripts/bundle-tauri-macos.cjs`. The custom bundle retains the native `blincho` executable and existing application identity. Its plist, `lipo` architecture, and `codesign` integrity checks must pass before `ditto` creates the public ZIP. `Contents/Resources/blincho-runtime.json` must identify the correct release and `runtime: "tauri"`. A manual package also carries `packageType: "manual"`, `signed: false`, `notarized: false`, and `updaterConfig: false`; a signed one carries `packageType: "tauri-mac-signed"` with all three set to `true`.

Without signing credentials the bundle gets an ad hoc signature, which checks integrity without establishing a publisher. Such a package is updated manually, and Gatekeeper may block its first launch. Windows and Linux packages are unsigned beta releases and are always updated manually. Windows SmartScreen may warn about them.

## macOS signing and notarization

The release workflow signs macOS packages when the repository variable `APPLE_TEAM_ID` is set. From then on signing is mandatory: a missing, expired or rejected credential stops the release and never produces an unsigned package. The exception is a retry of a tag that predates signing: it receives no credentials and keeps its original unsigned packages. Pull requests and `ci.yml` receive no signing credentials.

| Name | Kind | Value |
| --- | --- | --- |
| `APPLE_TEAM_ID` | Actions variable | Ten-character team ID. It is public in every signature |
| `APPLE_CERTIFICATE_P12_BASE64` | Actions secret | Base64 of a `.p12` with the Developer ID Application certificate and its private key |
| `APPLE_CERTIFICATE_PASSWORD` | Actions secret | Password chosen when exporting the `.p12` |
| `APPLE_API_KEY_P8` | Actions secret | Text of the `.p8` file of an App Store Connect team key with the Developer role. Individual keys cannot notarize |
| `APPLE_API_KEY_ID` | Actions secret | Key ID shown next to that key |
| `APPLE_API_ISSUER_ID` | Actions secret | Issuer ID shown above the list of team keys |

Set them from the directory that holds the two files. The commands without input ask for the value without printing it:

```sh
base64 -i DeveloperID.p12 | gh secret set APPLE_CERTIFICATE_P12_BASE64
gh secret set APPLE_CERTIFICATE_PASSWORD
gh secret set APPLE_API_KEY_P8 < AuthKey_KEYID.p8
gh secret set APPLE_API_KEY_ID
gh secret set APPLE_API_ISSUER_ID
gh variable set APPLE_TEAM_ID
```

Set the variable last. Keep the `.p12` and `.p8` files outside the repository.

`scripts/macos-signing.mjs` imports the certificate into a temporary keychain, which is deleted after signing. The credentials are removed from the environment of the Cargo build, so dependency build scripts do not receive them. The bundler signs with the hardened runtime, a secure timestamp and the single camera entitlement from `src-tauri/entitlements/developer-id.plist`. The bundle is then submitted with `notarytool`, and its ticket is stapled. Packaging continues only when the team, hardened runtime, timestamp, entitlements, stapled ticket and Gatekeeper assessment all match. A notarization that takes longer than 30 minutes fails the job; retry the same tag.

Never change the team ID after the first signed release. Installed copies accept updates only from the team that signed them, so a different team requires every user to install manually again.

## macOS in-app updates

`src-tauri/src/updates.rs` offers a download only when the running copy carries a valid Developer ID signature, its folder is writable and its volume supports an atomic exchange, as APFS does. Every other copy keeps manual updates, including ad hoc builds, copies started from a read-only translocated path and Windows and Linux packages.

1. A check reads `releases.json` and considers only packages with `signing: "signed-notarized"` and `updateSupport: "tauri-mac-signed"`.
2. After consent, or with the automatic policy, the archive is downloaded from GitHub into `update-staging` in the application data directory. Its size and SHA-256 must match the manifest.
3. The extracted application must be notarized, carry the running copy's team ID and the identifier `com.myeyes.app`, match the announced version and support the installed macOS version.
4. On Quit the signature is checked again, then the old and new bundles are exchanged in one atomic rename. A failure keeps the installed copy.

The manifest selects a package but cannot authorize one: a changed manifest or release asset fails the signature check. Versions through 1.10.8 have no installer, so their users install the first signed version manually. macOS treats that version as a new application identity and can ask for its permissions once more.

A bad release is withdrawn by publishing a higher version. Clients never downgrade.

To compare the client's signature check with a real notarized application on a Mac, pass any installed one:

```sh
BLINCHO_SIGNED_APP=/Applications/Example.app BLINCHO_SIGNED_IDENTITY=TEAMID:bundle.identifier:1.2.3 \
  cargo test --manifest-path src-tauri/Cargo.toml --locked -- --ignored notarized_application
```

## App Store edition

The Mac App Store carries a second edition of the same version. The website edition stays signed with Developer ID and updates itself; the App Store edition is updated only by the App Store. Both use the identifier `com.myeyes.app`, so starting one while the other runs shows the running copy.

| | Website edition | App Store edition |
| --- | --- | --- |
| Build | Default | Cargo feature `app-store` |
| Computer lock | Available | Removed from the binary, because it needs private API |
| Updates | Built-in installer | App Store |
| Login start | LaunchAgent, offered on first start | `SMAppService`, only after the user turns it on |
| Camera model | Downloaded after consent | Included in the application |
| Data | `~/Library/Application Support` | Sandbox container |

Statistics and settings do not move between editions. Before switching, turn off login start in the website edition; otherwise it keeps starting that copy.

`npm run tauri:test:app-store` builds an ad hoc signed copy in `release/tauri-macos-app-store/`, then runs it inside the real sandbox under a separate identity. The build stops if the binary contains the private lock API. The `network.client` entitlement is required even though the interface makes no external requests: without it the sandboxed WebView does not load.

### Apple account

1. In Certificates, Identifiers & Profiles, register the App ID `com.myeyes.app` for macOS.
2. Create an **Apple Distribution** and a **Mac Installer Distribution** certificate, then export both with their private keys into one `.p12`.
3. Create a **Mac App Store Connect** distribution profile for this App ID and the Apple Distribution certificate.
4. In App Store Connect, create the macOS app record. Fill in the description, screenshots, privacy policy URL (`https://blincho.app/#privacy`), privacy answers, age rating and export compliance.

The team key for notarization can also upload builds. The workflow uses `APPLE_TEAM_ID` and the three `APPLE_API_*` secrets described above, and adds:

| Name | Kind | Value |
| --- | --- | --- |
| `APPLE_APP_STORE_P12_BASE64` | Actions secret | Base64 of the `.p12` with both certificates |
| `APPLE_APP_STORE_P12_PASSWORD` | Actions secret | Password chosen when exporting it |
| `APPLE_APP_STORE_PROFILE_BASE64` | Actions secret | Base64 of the `.provisionprofile` file |

### Upload

Run the [App Store workflow](.github/workflows/app-store.yml) by hand from an existing release tag. It tests the edition, builds a universal package for Apple silicon and Intel, signs it and keeps it as an artifact. With **upload** selected it also validates the package and sends it to App Store Connect. The build number is the workflow run number, so it grows with every run.

```sh
gh workflow run app-store.yml --ref vX.Y.Z -f upload=true
```

An upload is not a release. Select the build in App Store Connect and submit it for review there. Review can reject a build; the website edition is not affected. An accepted version is withdrawn by removing it from sale or by releasing a higher version.

## Receipts and manifest

Each job writes `Blincho-X.Y.Z-updates-{darwin|win32|linux}-{x64|arm64}.json`. It identifies version, platform, architecture, application runtime and only that target's packages. Every package record carries its public filename, size, SHA-256, SHA-512, signing and notarization status, and update support.

Tauri receipts require `runtime: "tauri"` and `bundleVerified: true`. Manual packages have `updaterConfig: false`, `packageType: "manual"`, `signed: false`, and `notarized: false`. Only macOS packages may instead have `packageType: "tauri-mac-signed"` with all three flags `true`. These requirements apply to macOS from 1.5.0 and every platform from 1.6.0. Earlier Windows/Linux receipts retain their original Electron semantics. The gate requires exactly six receipts, verifies both hashes against package bytes, and includes the receipt bytes in `SHA256SUMS.txt`.

The manifest accepts canonical GitHub asset URLs for `WonderMr/blincho`. Releases from 1.4.0 require all receipt files. Receipt bytes must match both the checksum list and GitHub asset digests; referenced package sizes and SHA-256 must match GitHub metadata. SHA-512 comes from the publication gate's verified package bytes.

`site/releases.json` retains `schemaVersion: 1`, `generatedAt`, `repository`, `latest`, and the descending `releases` array. Each download carries verified `signing`, `updateSupport`, `runtime`, and SHA-512 when a receipt exists. The website uses each download's own status. Older releases remain visible with their actual downloads; missing historical metadata does not invent signing or update support.

## Historical Electron feeds

Each feed selects the highest compatible verified Electron release for its own platform and architecture. Tauri packages never enter these feeds. Windows/Linux feeds can therefore remain on 1.5.3 after 1.6.0, while a signed historical Electron macOS release remains the macOS feed if available. Electron refuses version downgrades. Portable Windows packages, Linux archives and Debian/RPM installers never enter feeds.

| Runtime target | Canonical channel path |
| --- | --- |
| macOS x64 / arm64 | `/updates/darwin/{arch}/latest-mac.yml` |
| Windows x64 / arm64 | `/updates/win32/{arch}/latest.yml` |
| Linux x64 | `/updates/linux/x64/latest-linux.yml` |
| Linux arm64 | `/updates/linux/arm64/latest-linux-arm64.yml` |

These filenames preserve compatibility with the electron-updater 6.8.9 parser shipped in historical releases. JSON feed documents are accepted by its YAML parser and carry the exact architecture's URL, size and SHA-512. No blockmap is required or advertised. Keeping these compatible feeds avoids offering a Tauri package to an installed Electron updater. Migration to Tauri is a manual installation.

## Local validation

```sh
node --test tests/release-pipeline.test.cjs tests/update-feed.test.cjs tests/tauri-release.test.cjs tests/tauri-desktop-release.test.cjs tests/release-tag.test.cjs
RELEASE_TAG=v1.6.1 node scripts/release-check.mjs
npm run build
node site/build.mjs
```

Release tests use synthetic executable/package bytes, real archive creation, receipt hashing, and historical feed schema checks. They cover all architectures, native build command selection, signing and notarization failures, PE/ELF and metadata failures, payload tampering, complete Debian/RPM receipt and checksum coverage, historical feed fallback, fourteen canonical website downloads, signing labels and CI dependencies. Tauri bundling, Apple signing tools, installer extraction and AppImage extraction are stubbed. Native installer and launch checks on Windows/Linux and real six-runner builds remain required before publishing; local tests cannot establish those outcomes.

The manifest command reads real published releases and can use `GH_TOKEN` for read-only GitHub requests. Never commit credentials. Network, schema and digest failures stop generation.

## Optional camera model

Only the small TensorFlow.js WASM runtime is included in public/camera and release packages.
Model sources remain in camera-model, outside public and dist. The immutable download URL,
byte sizes and SHA-256 hashes live in src/data/cameraModelManifest.json. Preserve the referenced
Git commit and upstream Apache-2.0 license. Changing model bytes requires updating that pinned
manifest and the independent camera asset tests together.

The native camera smoke test explicitly downloads the model through camera opt-in, reloads
the WebView and verifies real inference with external fetching blocked. Completion smoke tests
prepare the model cache for their isolated saved opt-in profiles. No physical camera or system
lock is used by those fixtures. These integration checks require access to raw.githubusercontent.com.
