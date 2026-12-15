// "Hey Sensei": always-on ears that stay cheap. The mic is watched with a simple loudness gate;
// only when someone actually speaks is that short clip handed to a tiny whisper model on the PC.
// After Sensei answers, a short follow-up window lets Gabriel reply without saying his name again.
const WAKE = /\b(hey|hi|okay|ok|yo|a)?\s*(sensei|sensay|sense a|sense eye|sen say|sensai|zen say|sense say|sensee|senseh|sens a|sensei's)\b[,.!?]?/i;

export function createWake({ S, onCommand, onWakeOnly, onInterrupt, isTalking, isListening, setRing }) {
  let on = false, stream = null, ac = null, proc = null, followUntil = 0;
  const RATE = 16000;
  let seg = null, pre = [], floor = .008, quiet = 0, loud = 0, n = 0;

  function toWav(f32) { const nS = f32.length, dv = new DataView(new ArrayBuffer(44 + nS * 2)); const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    let pk = 0; for (let i = 0; i < nS; i++) pk = Math.max(pk, Math.abs(f32[i])); const g = pk > 0 ? Math.min(8, .85 / pk) : 1;
    w(0, "RIFF"); dv.setUint32(4, 36 + nS * 2, true); w(8, "WAVE"); w(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, RATE, true); dv.setUint32(28, RATE * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, "data"); dv.setUint32(40, nS * 2, true);
    for (let i = 0; i < nS; i++) { const v = Math.max(-1, Math.min(1, f32[i] * g)); dv.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true); }
    return new Uint8Array(dv.buffer); }
  const join = cs => { const L = cs.reduce((a, c) => a + c.length, 0), o = new Float32Array(L); let p = 0; cs.forEach(c => { o.set(c, p); p += c.length; }); return o; };

  async function handle(chunks) {
    const pcm = join(chunks), secs = pcm.length / RATE; if (secs < .35) return;
    const following = Date.now() < followUntil;
    // during a follow-up anything said is meant for Sensei: use the full ears for accuracy
    if (following && !isTalking()) { followUntil = 0; setRing(false); const t = await S.invoke("ears:transcribe", toWav(pcm), "Sensei"); if (t && t.replace(/\W/g, "").length > 1) onCommand(t); return; }
    const t = await S.invoke("wake:transcribe", toWav(pcm)); if (!t) return;
    const m = t.match(WAKE); if (!m) return;
    if (isTalking()) { onInterrupt(); }
    const rest = t.slice(m.index + m[0].length).replace(/^[\s,.!?]+/, "").trim();
    if (rest.split(/\s+/).filter(w => w.replace(/\W/g, "").length).length >= 2) {
      // the command came in the same breath: transcribe it again with the full ears, they mishear less
      const full = await S.invoke("ears:transcribe", toWav(pcm), "Hey Sensei"); onCommand(full && WAKE.test(full) ? full : t);
    } else onWakeOnly();
  }

  function onAudio(e) {
    if (isListening()) { seg = null; pre = []; return; }
    const src = e.inputBuffer.getChannelData(0), ratio = e.inputBuffer.sampleRate / RATE, nOut = Math.floor(src.length / ratio), d = new Float32Array(nOut);
    for (let i = 0; i < nOut; i++) { const a = Math.floor(i * ratio), b = Math.min(src.length, Math.floor((i + 1) * ratio)); let s = 0; for (let k = a; k < b; k++) s += src[k]; d[i] = s / Math.max(1, b - a); }
    let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i]; const rms = Math.sqrt(sum / d.length), dt = d.length / RATE; n++;
    if (!seg) floor = n < 8 ? Math.max(floor, rms) : floor * .985 + rms * .015;
    const thr = Math.max(.012, floor * 3);
    if (!seg) { pre.push(d); if (pre.length > 3) pre.shift(); if (rms > thr) { loud += dt; if (loud > .15) { seg = [...pre]; quiet = 0; } } else loud = 0; return; }
    seg.push(d); const len = seg.reduce((a, c) => a + c.length, 0) / RATE;
    if (rms > thr * .8) quiet = 0; else quiet += dt;
    if (quiet > .7 || len > 7) { const s = seg; seg = null; pre = []; loud = 0; handle(s).catch(() => {}); }
  }

  async function start() {
    if (on) return; on = true;
    if (!(await S.invoke("wake:ready"))) { const ok = await S.invoke("wake:setup"); if (!ok || !on) { on = false; return; } }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      ac = new AudioContext(); const src = ac.createMediaStreamSource(stream); proc = ac.createScriptProcessor(4096, 1, 1);
      const mute = ac.createGain(); mute.gain.value = 0; proc.onaudioprocess = onAudio; src.connect(proc); proc.connect(mute); mute.connect(ac.destination);
    } catch (e) { on = false; }
  }
  function stop() { on = false; followUntil = 0; try { proc && proc.disconnect(); stream && stream.getTracks().forEach(t => t.stop()); ac && ac.close(); } catch (e) {} proc = stream = ac = null; seg = null; }
  // a short window after Sensei speaks where no "hey Sensei" is needed (needs the always-on ears)
  function follow(ms = 8000) { if (!on) return false; followUntil = Date.now() + ms; setRing(true); setTimeout(() => { if (Date.now() >= followUntil) setRing(false); }, ms + 50); return true; }
  return { start, stop, follow, _feed: onAudio, get on() { return on; } };
}
