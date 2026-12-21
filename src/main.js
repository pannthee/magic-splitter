import { Capacitor, registerPlugin } from '@capacitor/core';
import mascotUrl from './assets/spidy-mascot.webp';
import iconUrl from './assets/icon-512.png';

const Splitter = registerPlugin('Splitter', {
  web: {
    async pickVideo() { throw new Error('APK မှာပဲ အလုပ်လုပ်ပါတယ်'); },
    async splitVideo() { throw new Error('APK မှာပဲ အလုပ်လုပ်ပါတယ်'); },
    async cancelSplit() { return {}; },
    async listParts() { return { parts: [] }; },
    async sharePart() { return {}; },
    async openPart() { return {}; },
    async getStorageInfo() { return { freeBytes: 0, totalBytes: 0 }; },
  },
});

const isNative = Capacitor.isNativePlatform();

const $ = (id) => document.getElementById(id);
// Home screen assets.
$('mascotImg').src = mascotUrl;
$('headerIcon').src = iconUrl;

// Minimal sound toggle (localStorage flag, short tap beep via WebAudio).
let soundOn = localStorage.getItem('spidy-sound') !== 'off';
const soundBtn = $('soundBtn');
function refreshSoundBtn() { soundBtn.textContent = soundOn ? '🔊' : '🔇'; }
refreshSoundBtn();
soundBtn.addEventListener('click', () => {
  soundOn = !soundOn;
  localStorage.setItem('spidy-sound', soundOn ? 'on' : 'off');
  refreshSoundBtn();
});
function tapSound() {
  if (!soundOn) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 660;
    g.gain.setValueAtTime(0.15, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.16);
    o.onended = () => ctx.close();
  } catch (e) { /* sound is best-effort */ }
}

const homeScreen = $('homeScreen'), splitterScreen = $('splitterScreen'),
  appFooter = $('appFooter'), mascotBtn = $('mascotBtn'), tapText = $('tapText'),
  pickHintHome = $('pickHintHome');
function showSplitterScreen() {
  homeScreen.hidden = true;
  splitterScreen.hidden = false;
  appFooter.hidden = false;
}
const pickBtn = $('pickBtn'), pickHint = $('pickHint');
const fileCard = $('fileCard'), fileName = $('fileName'), fileDuration = $('fileDuration'),
  fileSize = $('fileSize'), copyNote = $('copyNote');
const splitCard = $('splitCard'), chunkValue = $('chunkValue'), chunkSlider = $('chunkSlider'),
  splitBtn = $('splitBtn');
const progressCard = $('progressCard'), progressLabel = $('progressLabel'),
  progressFill = $('progressFill'), progressPct = $('progressPct'),
  progressPart = $('progressPart'), elapsedEl = $('elapsed');
const resultCard = $('resultCard'), resultList = $('resultList'), savedTo = $('savedTo');
const pastCard = $('pastCard'), pastList = $('pastList');
const toastEl = $('toast');

let picked = null;        // { name, durationMs, sizeBytes, directPath, copied } (+ file in web)
let chunkMin = 1;
let splitMode = 'minutes'; // 'minutes' | 'count'
let mergeLast = false;     // minutes mode: merge a short last part into the previous part
let partCountN = 4;        // count mode: 2–20 equal parts
let splitStartMs = 0;
let elapsedTimer = null;
let toastTimer = null;

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
function fmtSize(bytes) {
  if (!bytes) return '—';
  if (bytes >= 1073741824) return (bytes / 1073741824).toFixed(2) + ' GB';
  if (bytes >= 1048576) return (bytes / 1048576).toFixed(1) + ' MB';
  return (bytes / 1024).toFixed(0) + ' KB';
}
function fmtClock(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
function toast(msg, ms = 4500) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
}
/** Split plan: explicit {startMs, durationMs} boundaries, so web and
 *  native agree exactly. Minutes mode: uniform chunks; if mergeLast is
 *  on and the last part is a short remainder, fold it into the previous
 *  part (e.g. 123 min @ 30 min -> 4 parts, last 33:00). Count mode:
 *  N equal parts (e.g. 123 min / 4 -> 30:45 each). */
function computePlan() {
  if (!picked || !picked.durationMs) return [];
  const dur = picked.durationMs;
  if (splitMode === 'count') {
    const n = Math.max(2, Math.min(20, partCountN));
    const plan = [];
    for (let i = 0; i < n; i++) {
      const start = Math.round((dur * i) / n);
      const end = Math.round((dur * (i + 1)) / n);
      plan.push({ startMs: start, durationMs: end - start });
    }
    return plan;
  }
  const chunkMs = chunkMin * 60000;
  let n = Math.max(1, Math.ceil(dur / chunkMs));
  const remainder = dur % chunkMs;
  if (mergeLast && n > 1 && remainder > 0) n -= 1; // fold tail into previous part
  const plan = [];
  for (let i = 0; i < n; i++) {
    const start = i * chunkMs;
    const end = (i === n - 1) ? dur : Math.min(dur, start + chunkMs);
    plan.push({ startMs: start, durationMs: end - start });
  }
  return plan;
}
function refreshSplitBtn() {
  chunkValue.textContent = `${chunkMin} မိနစ်`;
  chunkSlider.value = String(chunkMin);
  document.querySelectorAll('.preset').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.min) === chunkMin);
  });
  $('countValue').textContent = `${partCountN} ပိုင်း`;
  $('countSlider').value = String(partCountN);
  $('modeMinutesBtn').classList.toggle('active', splitMode === 'minutes');
  $('modeCountBtn').classList.toggle('active', splitMode === 'count');
  $('minutesPane').hidden = splitMode !== 'minutes';
  $('countPane').hidden = splitMode !== 'count';
  if (!picked) return;
  const plan = computePlan();
  const lastDur = plan.length ? plan[plan.length - 1].durationMs : 0;
  if (splitMode === 'count') {
    splitBtn.textContent = `${plan.length} ပိုင်း ဖြတ်မယ် · တစ်ပိုင်း ${fmtDuration(plan.length ? plan[0].durationMs : 0)}`;
    $('planLine').textContent = `အပိုင်း ${plan.length} ပိုင်း · တစ်ပိုင်း ${fmtDuration(plan.length ? plan[0].durationMs : 0)} စီ`;
  } else {
    splitBtn.textContent = `${chunkMin} မိနစ် ဖြတ်မယ် · ${plan.length} ပိုင်း`;
    $('planLine').textContent = mergeLast && plan.length > 1 && (picked.durationMs % (chunkMin * 60000)) > 0
      ? `အပိုင်း ${plan.length} ပိုင်း · နောက်ဆုံးအပိုင်း ${fmtDuration(lastDur)}`
      : `အပိုင်း ${plan.length} ပိုင်း${plan.length ? ` · နောက်ဆုံးအပိုင်း ${fmtDuration(lastDur)}` : ''}`;
  }
}
function partRow(p) {
  const row = document.createElement('div');
  row.className = 'part-row';
  const info = document.createElement('div');
  info.className = 'part-info';
  const nm = document.createElement('div');
  nm.className = 'part-name';
  nm.textContent = p.name;
  const meta = document.createElement('div');
  meta.className = 'part-meta';
  meta.textContent = `${p.range || ''}${p.range ? ' · ' : ''}${fmtSize(p.sizeBytes)}`;
  info.append(nm, meta);
  const openBtn = document.createElement('button');
  openBtn.className = 'mini-btn';
  openBtn.type = 'button';
  openBtn.textContent = 'ဖွင့်မယ်';
  openBtn.onclick = () => {
    if (p.url) { window.open(p.url, '_blank'); return; } // web part (blob URL)
    Splitter.openPart({ uri: p.uri, name: p.name })
      .catch((e) => toast('ဖွင့်မရပါ: ' + (e && e.message ? e.message : e)));
  };
  const actionBtn = document.createElement('button');
  actionBtn.className = 'mini-btn';
  actionBtn.type = 'button';
  if (p.url) {
    // Web part: download the blob directly.
    actionBtn.textContent = 'Download';
    actionBtn.onclick = () => {
      const a = document.createElement('a');
      a.href = p.url;
      a.download = p.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    };
  } else {
    actionBtn.textContent = 'မျှဝေမယ်';
    actionBtn.onclick = async () => {
      try { await Splitter.sharePart({ uri: p.uri, name: p.name }); }
      catch (e) { toast('မျှဝေမရပါ: ' + (e && e.message ? e.message : e)); }
    };
  }
  row.append(info, openBtn, actionBtn);
  return row;
}

async function doPick() {
  tapSound();
  if (!isNative) { $('webFileInput').click(); return; } // web: browser file picker
  pickHint.hidden = false;
  pickHintHome.hidden = false;
  try {
    const r = await Splitter.pickVideo();
    picked = r;
    fileName.textContent = r.name || 'video.mp4';
    fileDuration.textContent = fmtDuration(r.durationMs || 0);
    fileSize.textContent = fmtSize(r.sizeBytes || 0);
    copyNote.hidden = !r.copied;
    fileCard.hidden = false;
    splitCard.hidden = false;
    resultCard.hidden = true;
    resultList.innerHTML = '';
    refreshSplitBtn();
    showSplitterScreen();
  } catch (e) {
    if (e && /cancel/i.test(e.message || '')) { /* user backed out of picker */ }
    else toast('ဗီဒီယို ရွေးမရပါ: ' + (e && e.message ? e.message : e));
  } finally {
    pickHint.hidden = true;
    pickHintHome.hidden = true;
  }
}

// ---- Web pick: browser file input + <video> metadata probe ----
function probeDuration(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.onloadedmetadata = () => { const d = v.duration; URL.revokeObjectURL(url); resolve(d * 1000); };
    v.onerror = () => { URL.revokeObjectURL(url); reject(new Error('metadata')); };
    v.src = url;
  });
}
$('webFileInput').addEventListener('change', async () => {
  const input = $('webFileInput');
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  pickHint.hidden = false;
  pickHintHome.hidden = false;
  try {
    const durationMs = await probeDuration(file);
    if (!durationMs || !Number.isFinite(durationMs)) throw new Error('ဗီဒီယို အချိန် ဖတ်မရပါ');
    picked = { name: file.name, durationMs, sizeBytes: file.size, file };
    fileName.textContent = file.name;
    fileDuration.textContent = fmtDuration(durationMs);
    fileSize.textContent = fmtSize(file.size);
    copyNote.hidden = true;
    const warn = $('webWarn');
    if (file.size > 1073741824) {
      warn.textContent = `ဖိုင်ကြီးတယ် (${fmtSize(file.size)}) — browser မှာ memory မလောက်ရင် ဖြတ်မရနိုင်ပါ။ GB ဖိုင်ကြီးအတွက် APK သုံးပါ။`;
      warn.hidden = false;
    } else warn.hidden = true;
    fileCard.hidden = false;
    splitCard.hidden = false;
    resultCard.hidden = true;
    resultList.innerHTML = '';
    $('zipBtn').hidden = true;
    refreshSplitBtn();
    showSplitterScreen();
  } catch (e) {
    toast('ဗီဒီယို ရွေးမရပါ: ' + (e && e.message ? e.message : e));
  } finally {
    pickHint.hidden = true;
    pickHintHome.hidden = true;
  }
});

// ---- Web splitter (ffmpeg.wasm, browser only; single-threaded core,
//      so no SharedArrayBuffer / COOP+COEP headers are needed) ----
let ffmpeg = null, ffmpegLoading = null, ffmpegUtil = null;
let webCancelled = false, webProgressCtx = null;
let webParts = [];    // current result parts (blob URLs)
let webHistory = [];  // session-only history (blob URLs live until reload)
let webSplitWarning = ''; // set when source content ends before the plan does
const FFMPEG_CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';

function setProgress(overall, part, total) {
  const o = Math.max(0, Math.min(100, Math.round(overall)));
  progressFill.style.width = o + '%';
  progressPct.textContent = o + '%';
  if (part && total) progressPart.textContent = `အပိုင်း ${part}/${total}`;
}

async function ensureFfmpeg() {
  if (ffmpeg) return ffmpeg;
  if (ffmpegLoading) return ffmpegLoading;
  ffmpegLoading = (async () => {
    const [{ FFmpeg }, util] = await Promise.all([import('@ffmpeg/ffmpeg'), import('@ffmpeg/util')]);
    ffmpegUtil = util;
    const ff = new FFmpeg();
    ff.on('progress', ({ time }) => {
      if (!webProgressCtx) return;
      const partProgress = Math.min(1, (time / 1000) / webProgressCtx.durMs);
      setProgress(((webProgressCtx.partIndex + partProgress) / webProgressCtx.total) * 100,
        webProgressCtx.partIndex + 1, webProgressCtx.total);
    });
    await ff.load({
      coreURL: await util.toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await util.toBlobURL(`${FFMPEG_CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
    });
    return ff;
  })();
  try { ffmpeg = await ffmpegLoading; return ffmpeg; }
  catch (e) { ffmpegLoading = null; ffmpeg = null; throw e; }
}

async function webSplit(plan) {
  const total = plan.length;
  progressLabel.textContent = 'ffmpeg ကို ဖွင့်နေသည်…';
  const ff = await ensureFfmpeg();
  if (webCancelled) throw new Error('cancelled');
  progressLabel.textContent = 'ဖြတ်နေသည်…';
  await ff.writeFile('input.mp4', await ffmpegUtil.fetchFile(picked.file));
  const base = (picked.name || 'video').replace(/\.[^.]+$/, '') || 'video';
  const parts = [];
  try {
    for (let i = 0; i < total; i++) {
      if (webCancelled) throw new Error('cancelled');
      const p = plan[i];
      const outName = `part${String(i + 1).padStart(2, '0')}.mp4`;
      webProgressCtx = { partIndex: i, total, durMs: p.durationMs };
      progressPart.textContent = `အပိုင်း ${i + 1}/${total}`;
      const code = await ff.exec(['-ss', (p.startMs / 1000).toFixed(3), '-t', (p.durationMs / 1000).toFixed(3),
        '-i', 'input.mp4', '-map', '0', '-c', 'copy', '-avoid_negative_ts', 'make_zero',
        '-movflags', '+faststart', outName]);
      if (code !== 0) throw new Error('ffmpeg error ' + code);
      if (webCancelled) throw new Error('cancelled');
      const data = await ff.readFile(outName);
      const blob = new Blob([data], { type: 'video/mp4' });
      // ffmpeg returns success with a ~262-byte header-only mp4 when -ss
      // seeks past the actual content (truncated source whose metadata
      // duration still looks full). Never offer such an empty part as a
      // download: stop here and say so plainly, keeping the real parts
      // already made. A genuine partial tail has real size and duration,
      // so both conditions must hold to call a part empty — that also
      // protects legitimately tiny parts of small files. Duration is
      // only probed for small blobs (a browser that cannot decode the
      // codec must not condemn a large, valid part).
      if (blob.size < 1048576) {
        let durMs = 0;
        try { durMs = await probeDuration(blob); } catch (e) { durMs = 0; }
        if (!Number.isFinite(durMs) || durMs < 2000) {
          try { await ff.deleteFile(outName); } catch (e) { /* already gone */ }
          webSplitWarning = `အပိုင်း ${i + 1}/${total} ကနေစပြီး အကြောင်းအရာ မရှိတော့ဘူး — မူရင်းဖိုင် မပြည့်စုံနိုင်တယ်`
            + (parts.length ? ` (ရှေ့အပိုင်း ${parts.length} ပိုင်း Download လုပ်လို့ရပါတယ်)` : '');
          if (!parts.length) throw new Error(webSplitWarning);
          break;
        }
      }
      const url = URL.createObjectURL(blob);
      parts.push({
        name: `${base}_part${String(i + 1).padStart(2, '0')}.mp4`,
        range: `${fmtDuration(p.startMs)}–${fmtDuration(p.startMs + p.durationMs)}`,
        sizeBytes: blob.size, url, blob, dateMs: Date.now(),
      });
      await ff.deleteFile(outName);
      setProgress(((i + 1) / total) * 100, i + 1, total);
    }
  } finally {
    webProgressCtx = null;
    try { await ff.deleteFile('input.mp4'); } catch (e) { /* already gone */ }
  }
  if (webCancelled) { parts.forEach((p) => URL.revokeObjectURL(p.url)); throw new Error('cancelled'); }
  return parts;
}

async function downloadZip(parts) {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  parts.forEach((p) => zip.file(p.name, p.blob));
  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const base = (picked && picked.name ? picked.name.replace(/\.[^.]+$/, '') : 'video') || 'video';
  const a = document.createElement('a');
  a.href = url;
  a.download = `${base}_parts.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

pickBtn.addEventListener('click', doPick);
mascotBtn.addEventListener('click', doPick);
tapText.addEventListener('click', doPick);

$('modeMinutesBtn').addEventListener('click', () => { splitMode = 'minutes'; refreshSplitBtn(); });
$('modeCountBtn').addEventListener('click', () => { splitMode = 'count'; refreshSplitBtn(); });
$('mergeSwitch').addEventListener('change', (e) => { mergeLast = e.target.checked; refreshSplitBtn(); });
$('countMinusBtn').addEventListener('click', () => { partCountN = Math.max(2, partCountN - 1); refreshSplitBtn(); });
$('countPlusBtn').addEventListener('click', () => { partCountN = Math.min(20, partCountN + 1); refreshSplitBtn(); });
$('countSlider').addEventListener('input', () => { partCountN = Number($('countSlider').value); refreshSplitBtn(); });

$('minusBtn').addEventListener('click', () => { chunkMin = Math.max(1, chunkMin - 1); refreshSplitBtn(); });
$('plusBtn').addEventListener('click', () => { chunkMin = Math.min(60, chunkMin + 1); refreshSplitBtn(); });
chunkSlider.addEventListener('input', () => { chunkMin = Number(chunkSlider.value); refreshSplitBtn(); });
document.querySelectorAll('.preset').forEach((b) => {
  b.addEventListener('click', () => { chunkMin = Number(b.dataset.min); refreshSplitBtn(); });
});

splitBtn.addEventListener('click', async () => {
  if (!picked) { toast('အရင် ဗီဒီယို ရွေးပါ'); return; }
  const plan = computePlan();
  if (!plan.length) { toast('ဖြတ်ဖို့ အပိုင်း မရှိပါ'); return; }
  const total = plan.length;
  progressCard.hidden = false;
  resultCard.hidden = true;
  splitBtn.disabled = true;
  pickBtn.disabled = true;
  splitStartMs = Date.now();
  clearInterval(elapsedTimer);
  elapsedTimer = setInterval(() => { elapsedEl.textContent = fmtClock(Date.now() - splitStartMs); }, 500);
  progressFill.style.width = '0%';
  progressPct.textContent = '0%';
  progressPart.textContent = `အပိုင်း 1/${total}`;
  progressLabel.textContent = 'ဖြတ်နေသည်…';
  try {
    if (isNative) {
      // Explicit boundaries: web and native agree exactly on every part.
      const r = await Splitter.splitVideo({ parts: plan });
      clearInterval(elapsedTimer);
      progressCard.hidden = true;
      resultList.innerHTML = '';
      (r.parts || []).forEach((p) => resultList.appendChild(partRow(p)));
      savedTo.textContent = 'Documents/SpidySplitter/ ထဲ သိမ်းပြီးပါပြီ';
      $('zipBtn').hidden = true;
      resultCard.hidden = false;
      loadPast();
      toast(`ပြီးပါပြီ · ${r.parts ? r.parts.length : total} ပိုင်း`);
    } else {
      // Web: split in the browser with ffmpeg.wasm.
      webCancelled = false;
      webSplitWarning = '';
      const parts = await webSplit(plan);
      clearInterval(elapsedTimer);
      progressCard.hidden = true;
      webParts = parts;
      resultList.innerHTML = '';
      parts.forEach((p) => resultList.appendChild(partRow(p)));
      savedTo.textContent = 'Download လုပ်လို့ရပါပြီ · တစ်ခုချင်းစီ (သို့) ZIP နဲ့ ယူပါ';
      $('zipBtn').hidden = false;
      resultCard.hidden = false;
      webHistory.unshift(...parts);
      loadPast();
      if (webSplitWarning) toast(webSplitWarning, 8000);
      else toast(`ပြီးပါပြီ · ${parts.length} ပိုင်း`);
    }
  } catch (e) {
    clearInterval(elapsedTimer);
    if (!isNative && webCancelled) {
      progressLabel.textContent = 'ရပ်လိုက်ပါပြီ။';
      toast('ဖြတ်တာ ရပ်လိုက်ပါပြီ');
    } else {
      progressLabel.textContent = 'ဖြတ်နေရင်း ရပ်သွားတယ်။ ပြန်စမ်းကြည့်ပါ။';
      toast('ဖြတ်မရပါ: ' + (e && e.message ? e.message : e), 8000);
    }
    // Parts finished before the failure are already saved on the phone;
    // refresh History so they are visible without another split.
    if (isNative) loadPast();
  } finally {
    splitBtn.disabled = false;
    pickBtn.disabled = false;
  }
});

$('zipBtn').addEventListener('click', async () => {
  if (!webParts.length) return;
  try { await downloadZip(webParts); }
  catch (e) { toast('ZIP လုပ်မရပါ: ' + (e && e.message ? e.message : e)); }
});

$('cancelBtn').addEventListener('click', async () => {
  if (isNative) {
    try { await Splitter.cancelSplit(); } catch (e) { /* ignore */ }
    return;
  }
  // Web: stop the running ffmpeg command; next split re-loads ffmpeg.
  webCancelled = true;
  if (ffmpeg) {
    try { ffmpeg.terminate(); } catch (e) { /* ignore */ }
    ffmpeg = null;
    ffmpegLoading = null;
  }
});

async function loadPast() {
  if (isNative) {
    try {
      const r = await Splitter.listParts();
      // Parts cleared with "အားလုံး ရှင်းမယ်" stay hidden until a newer
      // split adds fresh parts; the files themselves are never deleted.
      const clearedAt = Number(localStorage.getItem('spidy-history-cleared-at') || 0);
      const parts = (r.parts || []).filter((p) => !clearedAt || !p.dateMs || p.dateMs > clearedAt);
      if (!parts.length) { pastCard.hidden = true; return; }
      pastList.innerHTML = '';
      parts.forEach((p) => pastList.appendChild(partRow(p)));
      pastCard.hidden = false;
    } catch (e) { /* past list is best-effort */ }
    return;
  }
  // Web: session-only history (blob URLs live until the page reloads).
  const clearedAt = Number(localStorage.getItem('spidy-history-cleared-at') || 0);
  const parts = webHistory.filter((p) => !clearedAt || !p.dateMs || p.dateMs > clearedAt);
  if (!parts.length) { pastCard.hidden = true; return; }
  pastList.innerHTML = '';
  parts.forEach((p) => pastList.appendChild(partRow(p)));
  pastCard.hidden = false;
}

$('clearHistoryBtn').addEventListener('click', () => {
  // Display-only clear: the video files stay in Documents/SpidySplitter/.
  localStorage.setItem('spidy-history-cleared-at', String(Date.now()));
  if (!isNative) {
    // Free blob URLs that are history-only (current results keep theirs).
    const currentUrls = new Set(webParts.map((p) => p.url));
    webHistory.forEach((p) => { if (!currentUrls.has(p.url)) URL.revokeObjectURL(p.url); });
    webHistory = [];
  }
  pastList.innerHTML = '';
  pastCard.hidden = true;
  toast('မှတ်တမ်း ရှင်းပြီးပါပြီ · ဖိုင်တွေ မဖျက်ပါ');
});

// Live progress from the native plugin (per-part + overall %).
if (isNative) {
  Splitter.addListener('splitProgress', (ev) => {
    setProgress(ev.overallProgress || 0, ev.part, ev.totalParts);
  });
  Splitter.addListener('pickProgress', (ev) => {
    copyNote.hidden = false;
    copyNote.textContent = `ဖိုင်ကို အသုံးပြုဖို့ ကူးယူနေသည်… ${Math.round(ev.progress || 0)}%`;
  });
  // History lives on the splitter screen only: it is loaded after a
  // successful split, never on the home/mascot screen.
}
refreshSplitBtn();
