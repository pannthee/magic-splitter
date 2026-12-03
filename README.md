# Spidy Splitter — Android APK

Splits large (GB-size) videos into parts by minutes, on the phone, with
native FFmpeg. No server, no upload, no re-encode.

- App name: **Spidy Splitter** — appId `com.spidy.magicsplitter` — v1.0.0
- Repo: `pannthee/magic-splitter` (public, branch `main`)
- Theme: Spider-Man red `#E8262D` + Suit Blue `#2451E6` + Web Black `#0A0A10`,
  Burmese UI, footer `Create By B.B.M.M`

## Why this works on GB files (the bon site does not)

The bon-magic-splitter site splits in the browser, which loads the whole
video into memory — a GB file exhausts phone-browser memory and fails.
This APK runs **ffmpeg-kit natively** with `-c copy` (no re-encode) and
`-ss` before `-i` (keyframe seek), so ffmpeg streams from disk and memory
stays flat no matter how big the file is.

## How it works

1. **ဗီဒီယိုရွေးပါ** — native file picker (Storage Access Framework).
   The picked video is used **directly by path** when a real filesystem
   path can be resolved (MediaStore videos). Otherwise it is stream-copied
   to the app cache in 64 KB chunks (disk, not memory) and that copy is split.
2. **Split length** — presets 1 / 2 / 5 / 10 / 30 min, `- / +` buttons,
   slider 1–60 min. Part count = `ceil(duration / chunk)` on the Split button.
3. **Split** — one ffmpeg `-c copy` pass per part, progress % + current
   part + elapsed time. Progress comes from ffmpeg **log lines**
   (`time=HH:MM:SS`) because `StatisticsCallback` stalls on `-c copy`
   (proven in the Dhamma app). Real ffmpeg errors are shown in the UI.
4. **Output** — parts saved to `Documents/SpidySplitter/` as
   `<name>_part01.mp4` etc., listed after the split with **ဖွင့်မယ်** /
   **မျှဝေမယ်**. Past parts are listed on launch too.

## Project layout

- `index.html`, `src/main.js`, `src/style.css` — web UI (Vite → `dist/`)
- `capacitor.config.json` — appId / appName / webDir
- `android/app/src/main/java/com/spidy/magicsplitter/`
  - `MainActivity.java` — registers `SplitterPlugin`
  - `SplitterPlugin.java` — pickVideo / splitVideo / cancelSplit /
    listParts / sharePart / openPart / getStorageInfo (ffmpeg-kit
    `dev.ffmpegkit-maintained:ffmpeg-kit-full-gpl:6.0.4`)
- `android/app/build.gradle` — `buildToolsVersion = "36.0.0"` pinned,
  ffmpeg-kit dependency (maintained fork; `com.arthenica` is gone from Maven)
- `android-res-images.tar.gz.b64` — launcher icons / splash PNGs + the
  `icon-512.png` Spidy scissors icon, stored as a base64 tarball because
  the GitHub App cannot push binary files; the workflow restores them
  with `base64 -d … | tar -xz` before the build. Do not delete it.

## Build (GitHub Actions only — never a local Gradle build)

Local Gradle builds cannot finish on this machine (JVM TCP connects are
blackholed, so the Gradle client↔daemon handshake never completes).

1. Push this project to `pannthee/magic-splitter` in batches of ~5 files
   (parallel pushes race with 409; one huge push can fail with 413).
   Do NOT include `android/gradle/wrapper/gradle-wrapper.jar` — it is a
   binary (already removed); the workflow installs Gradle 8.14.3 itself.
   Note: `npx cap sync` regenerates
   `android/capacitor-cordova-android-plugins/build.gradle` and wipes its
   `buildToolsVersion` pin — re-apply the pin after any sync (the workflow
   does this automatically in CI).
2. Paste the workflow: `WORKFLOW_FOR_USER_TO_PASTE.yml` →
   GitHub web UI → `.github/workflows/build-apk.yml` (the GitHub App gets
   403 on workflow files, so the user must create it in the web UI).
3. Actions → Run workflow → download the `spidy-splitter-apk` artifact.

## Phone test checklist

- [ ] Pick a small video first (a few MB): name / duration / size show
- [ ] 1-min split on a ~3-min video → 3 parts, correct time ranges
- [ ] Parts play correctly (ဖွင့်မယ်) and share works (မျှဝေမယ်)
- [ ] Pick a GB video: no crash, progress % keeps moving (not stuck)
- [ ] GB split finishes; parts appear in `Documents/SpidySplitter/`
- [ ] Cancel mid-split stops cleanly, no half part left behind
- [ ] Re-open app: past parts list shows previous splits

## Known limits (test on phone)

- `-c copy` cuts land on **keyframes**, so a part boundary can shift a
  few seconds from the requested minute mark. Last part is the remainder.
- Videos picked from a cloud / non-MediaStore provider (no real path)
  are **copied to cache first** — needs that much free space temporarily,
  and the copy takes time (progress is shown).
- No video preview in the app (the picked file is native-side only);
  metadata (name / duration / size) is shown instead.
- Duration comes from `MediaMetadataRetriever`; an exotic container it
  cannot read will be rejected with "duration is unknown".
