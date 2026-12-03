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

let picked = null;        // { name, durationMs, sizeBytes, directPath, copied }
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
  openBtn.onclick = async () => {
    try { await Splitter.openPart({ uri: p.uri, name: p.name }); }
    catch (e) { toast('ဖွင့်မရပါ: ' + (e && e.message ? e.message : e)); }
  };
  const shareBtn = document.createElement('button');
  shareBtn.className = 'mini-btn';
  shareBtn.type = 'button';
  shareBtn.textContent = 'မျှဝေမယ်';
  shareBtn.onclick = async () => {
    try { await Splitter.sharePart({ uri: p.uri, name: p.name }); }
    catch (e) { toast('မျှဝေမရပါ: ' + (e && e.message ? e.message : e)); }
  };
  row.append(info, openBtn, shareBtn);
  return row;
}

async function doPick() {
  tapSound();
  if (!Capacitor.isNativePlatform()) { toast('APK မှာပဲ အလုပ်လုပ်ပါတယ်'); return; }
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
    // Explicit boundaries: web and native agree exactly on every part.
    const r = await Splitter.splitVideo({ parts: plan });
    clearInterval(elapsedTimer);
    progressCard.hidden = true;
    resultList.innerHTML = '';
    (r.parts || []).forEach((p) => resultList.appendChild(partRow(p)));
    savedTo.textContent = 'Documents/SpidySplitter/ ထဲ သိမ်းပြီးပါပြီ';
    resultCard.hidden = false;
    loadPast();
    toast(`ပြီးပါပြီ · ${r.parts ? r.parts.length : total} ပိုင်း`);
  } catch (e) {
    clearInterval(elapsedTimer);
    progressLabel.textContent = 'ဖြတ်နေရင်း ရပ်သွားတယ်။ ပြန်စမ်းကြည့်ပါ။';
    toast('ဖြတ်မရပါ: ' + (e && e.message ? e.message : e), 8000);
  } finally {
    splitBtn.disabled = false;
    pickBtn.disabled = false;
  }
});

$('cancelBtn').addEventListener('click', async () => {
  try { await Splitter.cancelSplit(); } catch (e) { /* ignore */ }
});

async function loadPast() {
  if (!Capacitor.isNativePlatform()) return;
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
}

$('clearHistoryBtn').addEventListener('click', () => {
  // Display-only clear: the video files stay in Documents/SpidySplitter/.
  localStorage.setItem('spidy-history-cleared-at', String(Date.now()));
  pastList.innerHTML = '';
  pastCard.hidden = true;
  toast('မှတ်တမ်း ရှင်းပြီးပါပြီ · ဖိုင်တွေ မဖျက်ပါ');
});

// Live progress from the native plugin (per-part + overall %).
if (Capacitor.isNativePlatform()) {
  Splitter.addListener('splitProgress', (ev) => {
    const overall = Math.max(0, Math.min(100, Math.round(ev.overallProgress || 0)));
    progressFill.style.width = overall + '%';
    progressPct.textContent = overall + '%';
    if (ev.part && ev.totalParts) progressPart.textContent = `အပိုင်း ${ev.part}/${ev.totalParts}`;
  });
  Splitter.addListener('pickProgress', (ev) => {
    copyNote.hidden = false;
    copyNote.textContent = `ဖိုင်ကို အသုံးပြုဖို့ ကူးယူနေသည်… ${Math.round(ev.progress || 0)}%`;
  });
  // History lives on the splitter screen only: it is loaded after a
  // successful split, never on the home/mascot screen.
}
refreshSplitBtn();
