/* Pardon — sound effects, synthesised with the Web Audio API (no audio files).
 * Browsers only allow sound after the first tap or click, so the audio context
 * is created lazily by unlock(). */
(function (root) {
  'use strict';
  var ctx = null, master = null, muted = false, noiseBuf = null;

  function unlock() {
    if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
    var AC = root.AudioContext || root.webkitAudioContext;
    if (!AC) return;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = muted ? 0 : 0.5;
      master.connect(ctx.destination);
      var len = ctx.sampleRate;                       // one second of white noise
      noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
      var d = noiseBuf.getChannelData(0);
      for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) { ctx = null; }
  }

  function setMuted(m) {
    muted = !!m;
    if (master) master.gain.value = muted ? 0 : 0.5;
  }

  /* A filtered burst of noise: the papery part of every card sound. */
  function noise(at, dur, freq, q, vol, type, sweepTo) {
    var src = ctx.createBufferSource(); src.buffer = noiseBuf;
    var f = ctx.createBiquadFilter(); f.type = type || 'bandpass'; f.Q.value = q;
    f.frequency.setValueAtTime(freq, at);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, at + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.006);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(at, Math.random() * 0.5, dur + 0.02);
  }

  function tone(at, dur, freq, vol, type, slideTo) {
    var o = ctx.createOscillator(); o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, at);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, at + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g); g.connect(master);
    o.start(at); o.stop(at + dur + 0.02);
  }

  function slap(at, vol) {                 // a card landing on the table
    noise(at, 0.07, 2600, 0.8, vol, 'bandpass');
    tone(at, 0.06, 170, vol * 0.5, 'sine', 90);
  }

  var FX = {
    select: function (t) { noise(t, 0.03, 4200, 1.2, 0.25); },
    card:   function (t) { slap(t, 0.7); },
    cards:  function (t) { slap(t, 0.6); slap(t + 0.07, 0.7); },
    deal:   function (t) { for (var i = 0; i < 6; i++) noise(t + i * 0.06, 0.05, 3400, 1, 0.3); },
    draw:   function (t) { noise(t, 0.09, 1800, 0.7, 0.35, 'bandpass', 3600); },
    flip:   function (t) { noise(t, 0.1, 1200, 0.9, 0.4, 'bandpass', 4200); slap(t + 0.12, 0.6); },
    pickup: function (t) { for (var i = 0; i < 5; i++) noise(t + i * 0.055, 0.06, 2400 - i * 250, 0.9, 0.4); tone(t, 0.3, 220, 0.12, 'triangle', 130); },
    burn:   function (t) { noise(t, 0.7, 5000, 0.6, 0.8, 'lowpass', 180); tone(t, 0.5, 110, 0.5, 'sine', 45); tone(t + 0.02, 0.25, 660, 0.08, 'triangle', 1320); },
    skip:   function (t) { tone(t, 0.09, 660, 0.25, 'square', 660); tone(t + 0.1, 0.12, 440, 0.25, 'square', 440); },
    turn:   function (t) { tone(t, 0.25, 880, 0.22, 'sine'); tone(t + 0.09, 0.3, 1320, 0.16, 'sine'); },
    error:  function (t) { tone(t, 0.14, 150, 0.3, 'sawtooth', 110); },
    win:    function (t) { [523, 659, 784, 1047, 1319].forEach(function (f, i) { tone(t + i * 0.11, 0.35, f, 0.28, 'triangle'); }); },
    lose:   function (t) { [392, 349, 311, 262].forEach(function (f, i) { tone(t + i * 0.16, 0.4, f, 0.24, 'triangle'); }); }
  };

  function play(name) {
    if (!ctx || muted || !FX[name]) return;
    try { FX[name](ctx.currentTime + 0.005); } catch (e) { /* sound is optional */ }
  }

  root.PardonSound = { unlock: unlock, play: play, setMuted: setMuted, isMuted: function () { return muted; } };
})(typeof self !== 'undefined' ? self : this);
