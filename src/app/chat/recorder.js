// Voice recording with a live level meter. Tap to start, then send or cancel.
export function canRecord() { return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder); }

export async function startRecording(onLevel) {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const type = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };

  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser(); an.fftSize = 512;
  src.connect(an);
  const buf = new Uint8Array(an.fftSize);
  const levels = [];
  const t0 = performance.now();
  const timer = setInterval(() => {
    an.getByteTimeDomainData(buf);
    let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
    const lv = Math.min(1, peak / 90);
    levels.push(lv);
    onLevel?.(lv, (performance.now() - t0) / 1000);
  }, 70);

  rec.start(250);
  const cleanup = () => { clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); try { ctx.close(); } catch {} };

  return {
    cancel() { cleanup(); try { rec.state !== 'inactive' && rec.stop(); } catch {} },
    stop() {
      return new Promise((resolve) => {
        const duration = (performance.now() - t0) / 1000;
        rec.onstop = () => {
          cleanup();
          const blob = new Blob(chunks, { type: rec.mimeType || type || 'audio/webm' });
          resolve({ blob, duration, wave: downsample(levels, 48) });
        };
        try { rec.stop(); } catch { cleanup(); resolve({ blob: new Blob(chunks), duration, wave: downsample(levels, 48) }); }
      });
    },
  };
}

/** Reduce the level history to `n` bars (0-100), with a floor so silence still draws. */
export function downsample(levels, n) {
  if (!levels.length) return Array(n).fill(8);
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = Math.floor((i * levels.length) / n), b = Math.max(a + 1, Math.floor(((i + 1) * levels.length) / n));
    let mx = 0; for (let j = a; j < b && j < levels.length; j++) mx = Math.max(mx, levels[j]);
    out.push(Math.max(8, Math.round(mx * 100)));
  }
  return out;
}
