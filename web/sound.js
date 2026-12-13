/* Pardon — sound effects, synthesised with the Web Audio API (no audio files).
 *
 * Browsers only allow sound after the first tap, click or key press, so this
 * file listens for that first gesture itself and starts the audio engine then.
 * Sounds asked for before that are simply dropped. */
(function (root) {
  'use strict';
  var ctx = null, master = null, muted = false, noiseBuf = null, silent = null;
  var VOLUME = 0.9;

  /* iPhones mute Web Audio when the ring switch is off, unless an <audio> element
     is also playing. A looping silent clip keeps the sound on. */
  var SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';

  function unlock() {
    if (!ctx) {
      var AC = root.AudioContext || root.webkitAudioContext;
      if (!AC) return;
      try {
        ctx = new AC();
        var comp = ctx.createDynamicsCompressor();      // keeps stacked sounds from clipping
        master = ctx.createGain();
        master.gain.value = muted ? 0 : VOLUME;
        master.connect(comp); comp.connect(ctx.destination);
        var len = ctx.sampleRate * 2;                   // two seconds of white noise
        noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
        var d = noiseBuf.getChannelData(0);
        for (var i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      } catch (e) { ctx = null; return; }
      try {
        silent = new Audio(SILENT_WAV);
        silent.loop = true; silent.volume = 0.01;
      } catch (e) { silent = null; }
    }
    if (ctx.state !== 'running' && ctx.resume) { try { ctx.resume(); } catch (e) { /* ignore */ } }
    if (silent && silent.paused && !muted) { try { var p = silent.play(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* ignore */ } }
  }

  function setMuted(m) {
    muted = !!m;
    if (master) master.gain.value = muted ? 0 : VOLUME;
    if (silent && muted) { try { silent.pause(); } catch (e) { /* ignore */ } }
  }

  /* A filtered burst of noise: the papery part of every card sound. */
  function noise(at, dur, type, freq, q, vol, sweepTo) {
    var src = ctx.createBufferSource(); src.buffer = noiseBuf;
    var f = ctx.createBiquadFilter(); f.type = type; f.Q.value = q;
    f.frequency.setValueAtTime(freq, at);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, at + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    src.connect(f); f.connect(g); g.connect(master);
    src.start(at, Math.random(), dur + 0.03);
  }

  function tone(at, dur, type, freq, vol, slideTo) {
    var o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(freq, at);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, at + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(vol, at + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
    o.connect(g); g.connect(master);
    o.start(at); o.stop(at + dur + 0.03);
  }

  function slap(at, vol) {                 // a card landing on the table: snap + thump
    noise(at, 0.05, 'highpass', 1700, 0.7, vol);
    noise(at, 0.09, 'bandpass', 700, 1.2, vol * 0.8);
    tone(at, 0.1, 'sine', 190, vol * 0.9, 70);
  }
  function bell(at, freq, vol, dur) {
    tone(at, dur, 'sine', freq, vol);
    tone(at, dur * 0.6, 'sine', freq * 2.01, vol * 0.4);
    tone(at, dur * 0.35, 'sine', freq * 3.02, vol * 0.2);
  }

  var FX = {
    select: function (t) { noise(t, 0.035, 'highpass', 3000, 0.7, 0.5); tone(t, 0.04, 'sine', 1500, 0.25, 1100); },
    card:   function (t) { slap(t, 1.0); },
    cards:  function (t) { slap(t, 0.85); slap(t + 0.08, 1.0); },
    deal:   function (t) {
      for (var i = 0; i < 16; i++) noise(t + i * 0.022, 0.03, 'highpass', 2600, 0.7, 0.45);   // riffle
      for (var k = 0; k < 6; k++) slap(t + 0.5 + k * 0.085, 0.6);                             // cards going out
    },
    draw:   function (t) { noise(t, 0.14, 'bandpass', 900, 0.7, 1.6, 3400); noise(t + 0.02, 0.1, 'highpass', 2500, 0.7, 0.5); },
    flip:   function (t) { noise(t, 0.12, 'bandpass', 700, 0.9, 0.8, 3600); slap(t + 0.14, 0.9); },
    pickup: function (t) {
      noise(t, 0.38, 'lowpass', 3200, 0.7, 0.8, 500);
      for (var i = 0; i < 4; i++) slap(t + 0.05 + i * 0.07, 0.5);
    },
    burn:   function (t) {
      noise(t, 0.9, 'bandpass', 300, 0.6, 1.0, 2600);
      noise(t + 0.05, 0.8, 'lowpass', 2400, 0.5, 0.8, 160);
      tone(t, 0.7, 'sine', 100, 1.0, 38);
      for (var i = 0; i < 9; i++) noise(t + 0.1 + Math.random() * 0.6, 0.02, 'highpass', 4000, 0.7, 0.5);   // crackle
    },
    skip:   function (t) { tone(t, 0.12, 'triangle', 620, 0.6); tone(t + 0.12, 0.2, 'triangle', 415, 0.6); },
    seven:  function (t) { tone(t, 0.22, 'triangle', 520, 0.5, 300); },
    turn:   function (t) { bell(t, 880, 0.45, 0.5); bell(t + 0.11, 1318, 0.35, 0.6); },
    error:  function (t) { tone(t, 0.16, 'sawtooth', 130, 0.45, 95); tone(t, 0.16, 'square', 98, 0.2); },
    win:    function (t) { [523, 659, 784, 1047, 1319, 1568].forEach(function (f, i) { bell(t + i * 0.11, f, 0.5, 0.7); }); },
    lose:   function (t) { [392, 349, 311, 233].forEach(function (f, i) { tone(t + i * 0.2, 0.5, 'triangle', f, 0.55); }); }
  };

  function play(name) {
    if (!ctx || muted || !FX[name]) return;
    if (ctx.state !== 'running' && ctx.resume) { try { ctx.resume(); } catch (e) { /* ignore */ } }
    try { FX[name](ctx.currentTime + 0.01); } catch (e) { /* sound is optional */ }
  }

  if (root.document) {
    ['pointerdown', 'touchend', 'keydown', 'click'].forEach(function (type) {
      root.document.addEventListener(type, unlock, { capture: true, passive: true });
    });
  }

  root.PardonSound = {
    unlock: unlock, play: play, setMuted: setMuted,
    isMuted: function () { return muted; },
    debug: function () { return { ctx: ctx, master: master }; }
  };
})(typeof self !== 'undefined' ? self : this);
