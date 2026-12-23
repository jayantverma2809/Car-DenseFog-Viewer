import { Dehazer } from './dehaze.js';
import { UNIT, speedLimit, speedFromFixes, MotionLock, DriverAlerts } from './speed.js';

const $ = id => document.getElementById(id);
const pick = n => document.querySelector(`input[name=${n}]:checked`).value;
let stop = () => {};   // ends whatever is running

function show(id) { for (const s of ['home', 'setup', 'driving', 'view']) $(s).hidden = s !== id; }
function goHome() { stop(); stop = () => {}; show('home'); }

/** Keeps the screen on; the browser drops the lock whenever the page is hidden. */
function keepAwake() {
  let lock = null, ended = false;
  const get = async () => {
    if (document.visibilityState !== 'visible') return;
    try { const l = await navigator.wakeLock.request('screen'); if (ended) l.release(); else lock = l; } catch { /* unsupported or battery saver */ }
  };
  get(); document.addEventListener('visibilitychange', get);
  return () => { ended = true; document.removeEventListener('visibilitychange', get); lock?.release(); };
}

function watchSpeed(onSpeed, onError) {
  if (!navigator.geolocation) { onError(); return () => {}; }
  let prev = null;
  const id = navigator.geolocation.watchPosition(
    f => { const s = speedFromFixes(prev, f); prev = f; onSpeed(s); },
    onError, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
  return () => navigator.geolocation.clearWatch(id);
}

/* ---------- Driver: voice only ---------- */
function say(text) {
  const u = new SpeechSynthesisUtterance(text); u.lang = 'en'; u.rate = .95;
  speechSynthesis.cancel(); speechSynthesis.speak(u);
}
function updateAdvice() {
  const m = +pick('vis'), unit = pick('unit'), ok = 'speechSynthesis' in window;
  $('start-driver').disabled = !m || !ok;
  $('advice').textContent = !ok ? 'This browser has no voice output, so alerts can\'t work here.'
    : !m ? 'Don\'t set off. Wait somewhere off the road until it lifts.'
    : `Alerts above ${speedLimit(m, pick('road'), unit)} ${UNIT[unit].label}. Go slower if the road, traffic or posted limit calls for it.`;
}
function startDriver() {
  const metres = +pick('vis'), road = pick('road'), unit = pick('unit');
  const shown = speedLimit(metres, road, unit), limit = shown / UNIT[unit].k;
  stop(); show('driving');
  let speed = null, fixAt = null, alerts = new DriverAlerts(limit, Date.now());
  const lines = {
    slow: `Slow down. Stay below ${shown}.`,
    recheck: 'Fog check. If you see less than before, slow down more, or leave the road and stop.',
    'gps-lost': 'GPS lost. Speed alerts are off.',
    'gps-back': 'GPS is back. Speed alerts are on.'
  };
  say(`Voice alerts on. I will warn you above ${shown} ${UNIT[unit].say}.`);
  const unwatch = watchSpeed(s => { speed = s; if (s !== null) fixAt = Date.now(); }, () => {});
  const timer = setInterval(() => { const e = alerts.tick(speed, fixAt, Date.now()); if (e) say(lines[e]); }, 1000);
  const vis = () => { if (document.visibilityState === 'visible') say('Alerts were paused. They are on again.'); };
  document.addEventListener('visibilitychange', vis);
  const sleep = keepAwake();
  stop = () => { unwatch(); clearInterval(timer); document.removeEventListener('visibilitychange', vis); sleep(); speechSynthesis.cancel(); };
}

/* ---------- Enhanced view ---------- */
let dehazer = null;
async function startView(kind, file) {
  stop(); show('view');
  const ends = [], cover = {}; let ended = false;
  const paint = () => { $('cover').textContent = cover.error || cover.lock || cover.feed || ''; };
  stop = () => { ended = true; ends.forEach(f => f()); };
  cover.feed = 'Starting…'; cover.error = cover.lock = ''; paint();
  try { dehazer ??= new Dehazer($('canvas')); } catch (e) { cover.error = e.message; return paint(); }

  if (kind === 'parked') {
    const lock = new MotionLock(); cover.lock = 'Checking that the car is parked…'; paint();
    ends.push(watchSpeed(s => {
      cover.lock = lock.update(s, Date.now()) ? (s === null ? 'Checking that the car is parked…' : 'Hidden while the car is moving.\nIt returns 10 seconds after you stop.') : ''; paint();
    }, () => { lock.update(null, Date.now()); cover.lock = 'Can\'t confirm the car is parked.\nAllow location for this site, then try again.'; paint(); }));
  }

  let source, size, video = null;
  try {
    if (file?.type.startsWith('image/')) {
      const img = await createImageBitmap(file);
      ends.push(() => img.close()); source = img; size = () => [img.width, img.height];
    } else {
      video = document.createElement('video'); video.muted = video.playsInline = true;
      const v = video;
      if (file) { const u = URL.createObjectURL(file); v.src = u; v.loop = true; ends.push(() => { v.pause(); v.removeAttribute('src'); URL.revokeObjectURL(u); }); }
      else {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('The camera needs a secure (https) address and a current browser.');
        const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } });
        ends.push(() => s.getTracks().forEach(t => t.stop()));
        s.getVideoTracks()[0].addEventListener('ended', () => { cover.error = 'The camera stopped. Close and start again.'; paint(); });
        v.srcObject = s;
      }
      if (ended) return ends.forEach(f => f());
      await v.play(); source = v; size = () => [v.videoWidth, v.videoHeight];
    }
  } catch (e) {
    cover.error = e.name === 'NotAllowedError' ? 'Camera access is blocked.\nAllow it for this site in your browser settings.'
      : e.name === 'NotFoundError' ? 'No camera found.' : file ? 'This file can\'t be opened.' : e.message;
    return paint();
  }
  if (ended) return ends.forEach(f => f());
  ends.push(keepAwake());

  let lastFrame = performance.now(), lastTime = -1, prev = 0, avg = 16, settled = lastFrame, raf;
  const loop = now => {
    raf = requestAnimationFrame(loop);
    const fresh = !video || video.currentTime !== lastTime;
    if (video && fresh) { lastTime = video.currentTime; lastFrame = now; }
    // A frozen picture looks live, so hide it.
    const feed = now - lastFrame > 1000 && video ? 'Picture frozen. Waiting for the camera…' : '';
    if (feed !== cover.feed) { cover.feed = feed; paint(); }
    if ($('cover').textContent) { prev = 0; return; }
    try {
      dehazer.render(source, ...size(), $('strength').value / 100, $('split').getAttribute('aria-pressed') === 'true' ? .5 : 0, now, $('mode').value);
      if (dehazer.gl.isContextLost()) throw new Error();
    } catch { cover.error = 'The picture stopped. Reload the page.'; paint(); }
    // Drop resolution if the device can't keep up.
    if (prev) avg += (Math.min(now - prev, 200) - avg) * .05; prev = now;
    if (avg > 45 && now - settled > 3000 && dehazer.maxW > 480) { dehazer.maxW = Math.round(dehazer.maxW * .75); settled = now; }
  };
  raf = requestAnimationFrame(loop); ends.push(() => cancelAnimationFrame(raf));
}

$('go-driver').onclick = () => { show('setup'); updateAdvice(); };
$('go-passenger').onclick = () => startView('passenger');
$('go-parked').onclick = () => startView('parked');
$('file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) startView('file', f); };
$('setup').onchange = updateAdvice;
$('start-driver').onclick = startDriver; $('end-driver').onclick = goHome;
for (const b of document.querySelectorAll('.back')) b.onclick = goHome;
$('split').onclick = e => e.currentTarget.setAttribute('aria-pressed', e.currentTarget.getAttribute('aria-pressed') !== 'true');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
