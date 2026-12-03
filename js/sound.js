/**
 * Lightweight Web Audio API sound effects (no external audio assets required).
 */
(function (root) {
  let ctx = null;
  let muted = false;

  function ensureContext() {
    if (muted) return null;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) ctx = new AudioCtx();
    }
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  }

  function playTone(freq, duration, type = 'sine', volume = 0.08, delay = 0) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  const Sound = {
    isMuted() {
      return muted;
    },
    toggleMute() {
      muted = !muted;
      return muted;
    },
    deal() {
      playTone(520, 0.06, 'triangle', 0.05, 0);
      playTone(640, 0.05, 'triangle', 0.04, 0.05);
    },
    chip() {
      playTone(1450, 0.05, 'sine', 0.06, 0);
      playTone(2100, 0.06, 'sine', 0.05, 0.03);
    },
    check() {
      playTone(220, 0.07, 'sine', 0.07, 0);
      playTone(180, 0.06, 'sine', 0.05, 0.06);
    },
    fold() {
      playTone(260, 0.08, 'triangle', 0.05, 0);
      playTone(170, 0.10, 'triangle', 0.04, 0.05);
    },
    win() {
      playTone(523.25, 0.14, 'triangle', 0.08, 0);
      playTone(659.25, 0.14, 'triangle', 0.08, 0.11);
      playTone(783.99, 0.22, 'triangle', 0.09, 0.22);
      playTone(1046.5, 0.30, 'triangle', 0.08, 0.34);
    }
  };

  root.PokerSound = Sound;
})(typeof self !== 'undefined' ? self : this);
