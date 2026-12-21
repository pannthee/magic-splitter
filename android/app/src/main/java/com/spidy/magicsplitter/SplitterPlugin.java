package com.spidy.magicsplitter;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.database.Cursor;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;

import androidx.activity.result.ActivityResult;

import com.arthenica.ffmpegkit.FFmpegKit;
import com.arthenica.ffmpegkit.FFmpegKitConfig;
import com.arthenica.ffmpegkit.FFmpegSession;
import com.arthenica.ffmpegkit.Log;
import com.arthenica.ffmpegkit.ReturnCode;
import com.arthenica.ffmpegkit.Statistics;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import org.json.JSONObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * Spidy Splitter — native video splitting for GB-size files.
 *
 * Why native: the web preview splits in the browser, which loads the whole
 * video into memory and fails on GB files. This plugin runs ffmpeg-kit on
 * the phone with `-c copy` (no re-encode) and `-ss` before `-i` (keyframe
 * seek), so ffmpeg streams from disk and memory stays flat no matter how
 * big the file is.
 *
 * Picking: ACTION_OPEN_DOCUMENT (Storage Access Framework). The picked
 * video is used DIRECTLY by path when a real filesystem path can be
 * resolved (MediaStore videos: /storage/emulated/0/...). When no real
 * path exists (e.g. a cloud / Downloads provider URI) the file is
 * stream-copied to the app cache in 64 KB chunks (disk, not memory)
 * and that copy is split instead.
 *
 * Cutting with `-c copy` lands on keyframes, so a part boundary can shift
 * by a few seconds from the requested minute mark. Part boundaries come
 * from the web UI as explicit {startMs, durationMs} pairs (minute mode,
 * optionally merging a short last part into the previous one, or count
 * mode with N equal parts). This is the price of not re-encoding — a GB
 * re-encode would take far longer and need far more battery.
 */
@CapacitorPlugin(name = "Splitter")
public class SplitterPlugin extends Plugin {

    private static final String SAVE_DIR = "SpidySplitter";

    // Picked video (set by pickVideo, used by splitVideo).
    private String inputPath;
    private String inputName = "video.mp4";
    private long inputDurationMs;
    private long inputSizeBytes;

    private final AtomicBoolean cancelRequested = new AtomicBoolean(false);
    private final List<String> lastLogs = new ArrayList<>();

    /** ffmpeg progress lines look like "frame= 1234 fps=.. time=00:01:23.45
     *  bitrate=..". FFmpegKit's StatisticsCallback does NOT deliver advancing
     *  timeMs for a `-c copy` pass on the phone (proven in the Dhamma app:
     *  a copy mux sat at a fixed % for minutes while it ran), so per-part
     *  progress is derived from these log lines instead. */
    private static final java.util.regex.Pattern LOG_TIME_PATTERN =
            java.util.regex.Pattern.compile("time=(\\d+):(\\d+):(\\d+(?:\\.\\d+)?)");

    private static long parseLogTimeMs(String msg) {
        if (msg == null) return -1;
        java.util.regex.Matcher m = LOG_TIME_PATTERN.matcher(msg);
        if (!m.find()) return -1;
        try {
            long h = Long.parseLong(m.group(1));
            long min = Long.parseLong(m.group(2));
            double sec = Double.parseDouble(m.group(3));
            return (long) ((h * 3600 + min * 60 + sec) * 1000);
        } catch (NumberFormatException ignored) {
            return -1;
        }
    }

    // ---------------------------------------------------------------- pick

    @PluginMethod
    public void pickVideo(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("video/*");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        try {
            startActivityForResult(call, intent, "pickVideoResult");
        } catch (Exception e) {
            call.reject("file picker could not open: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void pickVideoResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null
                || result.getData().getData() == null) {
            call.reject("cancelled");
            return;
        }
        Uri uri = result.getData().getData();
        try {
            ContentResolver resolver = getContext().getContentResolver();
            try {
                resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) { /* not all providers grant persistable access */ }

            String name = queryName(resolver, uri);
            long size = querySize(resolver, uri);
            long durationMs = probeDuration(uri);

            String realPath = resolveRealPath(resolver, uri);
            boolean copied = false;
            if (realPath != null && new File(realPath).canRead()) {
                inputPath = realPath;
            } else {
                // Fallback: stream-copy to cache (64 KB chunks, disk only).
                File dst = new File(getContext().getCacheDir(), "spidy-split-input.mp4");
                copyUriToFileWithProgress(resolver, uri, dst, size);
                inputPath = dst.getAbsolutePath();
                copied = true;
            }
            inputName = name != null ? name : "video.mp4";
            inputDurationMs = durationMs;
            inputSizeBytes = size;

            JSObject ret = new JSObject();
            ret.put("name", inputName);
            ret.put("durationMs", durationMs);
            ret.put("sizeBytes", size);
            ret.put("directPath", !copied);
            ret.put("copied", copied);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("pickVideo failed: " + e.getMessage());
        }
    }

    private String queryName(ContentResolver resolver, Uri uri) {
        try (Cursor c = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME},
                null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0) return c.getString(i);
            }
        } catch (Exception ignored) { }
        String last = uri.getLastPathSegment();
        return last != null ? last : null;
    }

    private long querySize(ContentResolver resolver, Uri uri) {
        try (Cursor c = resolver.query(uri, new String[]{OpenableColumns.SIZE},
                null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.SIZE);
                if (i >= 0) return c.getLong(i);
            }
        } catch (Exception ignored) { }
        return 0;
    }

    private long probeDuration(Uri uri) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(getContext(), uri);
            String d = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return d != null ? Long.parseLong(d) : 0;
        } catch (Exception e) {
            return 0;
        } finally {
            try { r.release(); } catch (Exception ignored) { }
        }
    }

    /** Duration of a finished part file on disk, 0 if unreadable/empty. */
    private long probeFileDuration(File f) {
        MediaMetadataRetriever r = new MediaMetadataRetriever();
        try {
            r.setDataSource(f.getAbsolutePath());
            String d = r.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            return d != null ? Long.parseLong(d) : 0;
        } catch (Exception e) {
            return 0;
        } finally {
            try { r.release(); } catch (Exception ignored) { }
        }
    }

    /** Best-effort real-path resolution for MediaStore / file URIs. */
    private String resolveRealPath(ContentResolver resolver, Uri uri) {
        if ("file".equals(uri.getScheme())) return uri.getPath();
        // MediaStore DATA column (deprecated on Android 10+ but still
        // populated for media files the picker returns on most devices).
        try (Cursor c = resolver.query(uri,
                new String[]{MediaStore.MediaColumns.DATA}, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(MediaStore.MediaColumns.DATA);
                if (i >= 0) {
                    String p = c.getString(i);
                    if (p != null && new File(p).exists()) return p;
                }
            }
        } catch (Exception ignored) { }
        return null;
    }

    private void copyUriToFileWithProgress(ContentResolver resolver, Uri uri,
                                           File dst, long totalBytes) throws Exception {
        long copied = 0;
        try (InputStream in = resolver.openInputStream(uri);
             OutputStream out = new FileOutputStream(dst)) {
            if (in == null) throw new Exception("could not open picked file");
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) != -1) {
                out.write(buf, 0, n);
                copied += n;
                if (totalBytes > 0) {
                    JSObject ev = new JSObject();
                    ev.put("progress", (double) copied * 100.0 / totalBytes);
                    notifyListeners("pickProgress", ev);
                }
            }
        }
        // A stream that ends early would silently leave a truncated cache
        // file: splitting it yields empty parts past the truncation point
        // while the metadata duration still looks full. Fail loudly here.
        if (totalBytes > 0 && copied != totalBytes) {
            dst.delete();
            throw new Exception("ဖိုင်ကူးတာ မပြည့်စုံဘူး (" + copied + "/" + totalBytes
                    + " bytes) — ဖိုင်ကို ပြန်ရွေးကြည့်ပါ");
        }
    }

    // ---------------------------------------------------------------- split

    @PluginMethod
    public void splitVideo(PluginCall call) {
        if (inputPath == null || inputDurationMs <= 0) {
            call.reject("no video picked (or its duration is unknown)");
            return;
        }
        // Explicit boundaries from the web UI (preferred): each part is
        // {startMs, durationMs}, computed by the split-plan logic so web
        // and native agree exactly (minute mode with merge-last, or
        // count mode with N equal parts). Falls back to the old uniform
        // chunkMinutes mode when no parts array is supplied.
        final long[][] bounds = parseBounds(call);
        final String base = stripExtension(inputName);
        if (bounds != null && bounds.length > 0) {
            splitWithBounds(call, bounds, base);
            return;
        }
        {
            int chunkMinutes = call.getInt("chunkMinutes", 1);
            if (chunkMinutes < 1) chunkMinutes = 1;
            if (chunkMinutes > 60) chunkMinutes = 60;
            final long chunkMs = chunkMinutes * 60000L;
            int totalParts = (int) Math.max(1,
                    Math.ceil((double) inputDurationMs / chunkMs));
            // Rebuild as explicit bounds so the loop below is uniform.
            final long[][] fb = new long[totalParts][2];
            for (int i = 0; i < totalParts; i++) {
                long startMs = (long) i * chunkMs;
                fb[i][0] = startMs;
                fb[i][1] = Math.min(chunkMs, inputDurationMs - startMs);
            }
            splitWithBounds(call, fb, base);
        }
    }

    /** Parse an optional "parts" JSArray of {startMs, durationMs}. */
    private long[][] parseBounds(PluginCall call) {
        try {
            JSArray arr = call.getArray("parts");
            if (arr == null || arr.length() == 0) return null;
            long[][] out = new long[arr.length()][2];
            for (int i = 0; i < arr.length(); i++) {
                JSONObject o = arr.getJSONObject(i);
                long start = (long) o.optDouble("startMs", -1);
                long dur = (long) o.optDouble("durationMs", -1);
                if (start < 0 || dur <= 0) return null;
                out[i][0] = start;
                out[i][1] = dur;
            }
            return out;
        } catch (Exception ignored) {
            return null;
        }
    }

    private void splitWithBounds(PluginCall call, final long[][] bounds, final String base) {
        final int totalParts = bounds.length;

        cancelRequested.set(false);
        lastLogs.clear();

        new Thread(() -> {
            JSArray parts = new JSArray();
            File workDir = new File(getContext().getCacheDir(), "spidy-split");
            if (!workDir.exists()) workDir.mkdirs();
            try {
                for (int i = 0; i < totalParts; i++) {
                    if (cancelRequested.get()) {
                        call.reject("cancelled");
                        return;
                    }
                    final int partIndex = i;
                    long startMs = bounds[i][0];
                    long durMs = bounds[i][1];
                    String outName = String.format(Locale.US, "%s_part%02d.mp4", base, i + 1);
                    File outTmp = new File(workDir, outName);

                    String[] args = {
                            "-y",
                            "-ss", formatSeconds(startMs),
                            "-t", formatSeconds(durMs),
                            "-i", inputPath,
                            "-map", "0",
                            "-c", "copy",
                            "-avoid_negative_ts", "make_zero",
                            "-movflags", "+faststart",
                            outTmp.getAbsolutePath()
                    };
                    final CountDownLatch latch = new CountDownLatch(1);
                    final AtomicBoolean ok = new AtomicBoolean(false);
                    FFmpegKit.executeWithArgumentsAsync(args,
                            session -> {
                                ok.set(ReturnCode.isSuccess(session.getReturnCode()));
                                latch.countDown();
                            },
                            log -> {
                                synchronized (lastLogs) {
                                    lastLogs.add(log.getMessage());
                                    if (lastLogs.size() > 30) lastLogs.remove(0);
                                }
                                // Log-derived progress (see LOG_TIME_PATTERN):
                                // with -ss before -i, time= restarts at 0
                                // for each part, so it maps directly onto
                                // this part's duration.
                                long t = parseLogTimeMs(log.getMessage());
                                if (t >= 0) emitPartProgress(partIndex, totalParts, t, durMs);
                            },
                            stats -> {
                                // Secondary source only — StatisticsCallback
                                // often stalls on -c copy (see above), so
                                // the log line above is the real progress.
                                emitPartProgress(partIndex, totalParts,
                                        (long) stats.getTime(), durMs);
                            });
                    latch.await();
                    if (cancelRequested.get()) {
                        outTmp.delete();
                        call.reject("cancelled");
                        return;
                    }
                    if (!ok.get() || !outTmp.exists() || outTmp.length() == 0) {
                        String tail;
                        synchronized (lastLogs) {
                            tail = lastLogs.isEmpty() ? ""
                                    : String.join(" | ", lastLogs.subList(
                                            Math.max(0, lastLogs.size() - 5), lastLogs.size()));
                        }
                        call.reject("ffmpeg failed on part " + (i + 1) + "/" + totalParts
                                + (tail.isEmpty() ? "" : " — " + tail));
                        return;
                    }
                    // ffmpeg returns SUCCESS with a ~262-byte header-only mp4
                    // when -ss seeks past the actual content (truncated source
                    // whose metadata duration still looks full). Never save
                    // such an empty part: stop and say so plainly. A genuine
                    // partial tail (real content, just shorter than planned)
                    // has both real size and real duration, so it is kept —
                    // both conditions must hold to call a part empty, which
                    // also protects legitimately tiny parts of small files.
                    if (outTmp.length() < 1048576L && probeFileDuration(outTmp) < 2000) {
                        outTmp.delete();
                        call.reject("အပိုင်း " + (i + 1) + "/" + totalParts
                                + " ကနေစပြီး အကြောင်းအရာ မရှိတော့ဘူး — မူရင်းဖိုင် မပြည့်စုံနိုင်တယ်"
                                + (i > 0
                                    ? " (ရှေ့အပိုင်း " + i + " ပိုင်း Documents/SpidySplitter/ ထဲမှာ သိမ်းပြီးသား)"
                                    : ""));
                        return;
                    }
                    try {
                        String savedPath = saveToDocuments(outTmp, outName);
                        JSObject p = new JSObject();
                        p.put("name", outName);
                        p.put("sizeBytes", outTmp.length());
                        p.put("savedPath", savedPath);
                        p.put("range", fmtDuration(startMs) + "-" + fmtDuration(startMs + durMs));
                        p.put("uri", findSavedUri(outName));
                        parts.put(p);
                    } finally {
                        outTmp.delete();
                    }
                    JSObject ev = new JSObject();
                    ev.put("part", i + 1);
                    ev.put("totalParts", totalParts);
                    ev.put("partProgress", 100.0);
                    ev.put("overallProgress", (double) (i + 1) / totalParts * 100.0);
                    notifyListeners("splitProgress", ev);
                }
                JSObject ret = new JSObject();
                ret.put("parts", parts);
                ret.put("totalParts", totalParts);
                call.resolve(ret);
            } catch (Exception e) {
                call.reject("split failed: " + e.getMessage());
            }
        }).start();
    }

    @PluginMethod
    public void cancelSplit(PluginCall call) {
        cancelRequested.set(true);
        FFmpegKit.cancel();
        call.resolve();
    }

    // ------------------------------------------------------------ save/list

    /** Save a finished part to Documents/SpidySplitter/ via MediaStore
     *  (Android 10+ needs no storage permission for this). */
    private String saveToDocuments(File src, String name) throws Exception {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver resolver = getContext().getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, "Documents/" + SAVE_DIR + "/");
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Files.getContentUri("external"), v);
            if (uri == null) throw new Exception("MediaStore insert failed");
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new Exception("MediaStore openOutputStream failed");
                copy(in, out);
            }
            ContentValues done = new ContentValues();
            done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(uri, done, null, null);
            return "Documents/" + SAVE_DIR + "/" + name;
        } else {
            File dir = new File(Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOCUMENTS), SAVE_DIR);
            if (!dir.exists() && !dir.mkdirs()) throw new Exception("cannot create " + dir);
            File dst = new File(dir, name);
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = new FileOutputStream(dst)) {
                copy(in, out);
            }
            return "Documents/" + SAVE_DIR + "/" + name;
        }
    }

    private void copy(InputStream in, OutputStream out) throws Exception {
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) != -1) out.write(buf, 0, n);
    }

    /** Content URI of a just-saved part, so the web app can open/share it. */
    private String findSavedUri(String name) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return "";
        try {
            ContentResolver resolver = getContext().getContentResolver();
            Uri filesUri = MediaStore.Files.getContentUri("external");
            String sel = MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
                    + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
            String[] args = {"Documents/" + SAVE_DIR + "/", name};
            try (Cursor c = resolver.query(filesUri,
                    new String[]{MediaStore.MediaColumns._ID}, sel, args, null)) {
                if (c != null && c.moveToFirst()) {
                    long id = c.getLong(0);
                    return Uri.withAppendedPath(filesUri, String.valueOf(id)).toString();
                }
            }
        } catch (Exception ignored) { }
        return "";
    }

    /** List past parts in Documents/SpidySplitter/ (newest first). */
    @PluginMethod
    public void listParts(PluginCall call) {
        JSArray out = new JSArray();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentResolver resolver = getContext().getContentResolver();
                String[] proj = new String[]{
                        MediaStore.MediaColumns._ID,
                        MediaStore.MediaColumns.DISPLAY_NAME,
                        MediaStore.MediaColumns.SIZE,
                        MediaStore.MediaColumns.DATE_MODIFIED
                };
                String sel = MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
                        + MediaStore.MediaColumns.MIME_TYPE + "=?";
                String[] args = {"Documents/" + SAVE_DIR + "/", "video/mp4"};
                Uri filesUri = MediaStore.Files.getContentUri("external");
                try (Cursor c = resolver.query(filesUri, proj, sel, args,
                        MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
                    if (c != null) {
                        int idCol = c.getColumnIndex(MediaStore.MediaColumns._ID);
                        int nameCol = c.getColumnIndex(MediaStore.MediaColumns.DISPLAY_NAME);
                        int sizeCol = c.getColumnIndex(MediaStore.MediaColumns.SIZE);
                        int dateCol = c.getColumnIndex(MediaStore.MediaColumns.DATE_MODIFIED);
                        while (c.moveToNext()) {
                            JSObject e = new JSObject();
                            long id = idCol >= 0 ? c.getLong(idCol) : -1;
                            e.put("name", nameCol >= 0 ? c.getString(nameCol) : "video.mp4");
                            e.put("sizeBytes", sizeCol >= 0 ? c.getLong(sizeCol) : 0);
                            e.put("dateMs", dateCol >= 0 ? c.getLong(dateCol) * 1000L : 0);
                            e.put("uri", id >= 0
                                    ? Uri.withAppendedPath(filesUri, String.valueOf(id)).toString()
                                    : "");
                            out.put(e);
                        }
                    }
                }
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(
                        Environment.DIRECTORY_DOCUMENTS), SAVE_DIR);
                File[] files = dir.listFiles();
                if (files != null) {
                    java.util.Arrays.sort(files,
                            (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                    for (File f : files) {
                        if (!f.isFile() || !f.getName().toLowerCase().endsWith(".mp4")) continue;
                        JSObject e = new JSObject();
                        e.put("name", f.getName());
                        e.put("sizeBytes", f.length());
                        e.put("dateMs", f.lastModified());
                        e.put("uri", androidx.core.content.FileProvider.getUriForFile(
                                getContext(),
                                getContext().getPackageName() + ".fileprovider", f).toString());
                        out.put(e);
                    }
                }
            }
            JSObject ret = new JSObject();
            ret.put("parts", out);
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("listParts failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void sharePart(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.isEmpty()) { call.reject("uri missing"); return; }
        try {
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("video/mp4");
            intent.putExtra(Intent.EXTRA_STREAM, Uri.parse(uriStr));
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(intent, "အပိုင်း မျှဝေမယ်");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(chooser);
            call.resolve();
        } catch (Exception e) {
            call.reject("sharePart failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openPart(PluginCall call) {
        String uriStr = call.getString("uri");
        if (uriStr == null || uriStr.isEmpty()) { call.reject("uri missing"); return; }
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(Uri.parse(uriStr), "video/mp4");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                    | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("openPart failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void getStorageInfo(PluginCall call) {
        try {
            File dir = Environment.getExternalStoragePublicDirectory(
                    Environment.DIRECTORY_DOCUMENTS);
            android.os.StatFs sf = new android.os.StatFs(dir.getAbsolutePath());
            JSObject ret = new JSObject();
            ret.put("freeBytes", sf.getAvailableBytes());
            ret.put("totalBytes", sf.getTotalBytes());
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("getStorageInfo failed: " + e.getMessage());
        }
    }

    // ------------------------------------------------------------ helpers

    private void emitPartProgress(int partIndex, int totalParts, long timeMs, long durMs) {
        double partProgress = durMs > 0 ? Math.min(1.0, (double) timeMs / durMs) : 0;
        double overall = (partIndex + partProgress) / totalParts * 100.0;
        JSObject ev = new JSObject();
        ev.put("part", partIndex + 1);
        ev.put("totalParts", totalParts);
        ev.put("partProgress", partProgress * 100.0);
        ev.put("overallProgress", overall);
        notifyListeners("splitProgress", ev);
    }

    private static String stripExtension(String name) {
        int dot = name.lastIndexOf('.');
        return dot > 0 ? name.substring(0, dot) : name;
    }

    private static String formatSeconds(long ms) {
        return String.format(Locale.US, "%.3f", ms / 1000.0);
    }

    private static String fmtDuration(long ms) {
        long s = ms / 1000;
        long h = s / 3600, m = (s % 3600) / 60, sec = s % 60;
        return h > 0
                ? String.format(Locale.US, "%d:%02d:%02d", h, m, sec)
                : String.format(Locale.US, "%02d:%02d", m, sec);
    }
}
