/* Pardon — the screen. Draws the engine state, turns taps into engine actions,
 * runs the bots, and plays each action back step by step with animation and sound.
 * The human is always player 0. */
(function () {
  'use strict';
  var E = window.PardonEngine, AI = window.PardonAI, S = window.PardonSound;
  var $ = function (id) { return document.getElementById(id); };

  var BOT_NAMES = ['Ada', 'Bora', 'Cem'];
  var SAVE_KEY = 'pardon.game.v' + E.VERSION, SETTINGS_KEY = 'pardon.settings', RECORD_KEY = 'pardon.record';
  var RANK = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
  var ORDER = { 2: 15, 3: 16, 10: 17 };                 // specials sit at the right of the hand
  var reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var state = null;             // the live game
  var shown = null;             // the snapshot currently on screen
  var settings = { opps: 2, level: 'normal', sound: true };
  var record = { won: 0, lost: 0 };
  var selected = new Set();     // card ids selected in my hand
  var cardEls = new Map();      // card id -> slot element
  var oppEls = [];              // per opponent: { root, count, hand, stacks[] }
  var busy = false;             // true while an action is being played back or a bot is moving
  var token = 0;                // bumped on every new game so old loops stop
  var lines = [];               // sentences describing the action being played back

  var el = {
    opps: $('opps'), deck: $('deck'), deckCount: $('deckCount'), pile: $('pile'), rule: $('rule'),
    burned: $('burned'), log: $('log'), hint: $('hint'), me: $('me'), myStacks: $('myStacks'),
    hand: $('hand'), btnPlay: $('btnPlay'), btnPickup: $('btnPickup'), btnSound: $('btnSound'),
    table: $('table'), title: $('title'), flash: $('flash'), btnTitleSound: $('btnTitleSound')
  };
  var myStackEls = Array.prototype.slice.call(el.myStacks.children);

  /* ---------- small helpers ---------- */
  function label(r) { return RANK[r] || String(r); }
  function sleep(ms) { return new Promise(function (res) { setTimeout(res, reduceMotion ? Math.min(ms, 120) : ms); }); }
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function store(key, val) { try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* optional */ } }
  function who(snap, p) { return p === 0 ? 'You' : snap.players[p].name; }
  function sortKey(c) { return (ORDER[c.r] || c.r) * 4 + c.s; }
  function findInHand(id) { return state.players[0].hand.find(function (c) { return c.id === id; }); }

  /* ---------- drawing ---------- */
  function slotFor(card) {
    var s = cardEls.get(card.id);
    if (!s) {
      s = document.createElement('div');
      s.dataset.cid = card.id;
      var f = document.createElement('div');
      f.className = 'face';
      f.style.setProperty('--c', card.r - 2);
      f.style.setProperty('--r', card.s);
      s.appendChild(f);
      cardEls.set(card.id, s);
    }
    return s;
  }

  function setPose(s, a, x, y) {
    s._a = a;
    s.style.setProperty('--a', a + 'deg');
    s.style.setProperty('--x', x + 'px');
    s.style.setProperty('--y', y + 'px');
  }

  /* Spread the cards of a row into a fan. dir = 1 for my hand, -1 for a hand across the table. */
  function fan(items, perCard, maxSpread, arc, dir) {
    var n = items.length, spread = Math.min(maxSpread, perCard * n);
    items.forEach(function (it, i) {
      var t = n > 1 ? (i / (n - 1)) * 2 - 1 : 0;      // -1 .. 1 across the row
      it.a = dir * t * spread / 2;
      it.y = dir * t * t * arc;
    });
    return items;
  }

  /* Put cards into a container in order. item: { card, back, cls, zone, name } */
  function place(container, items, used) {
    items.forEach(function (it, i) {
      var s = slotFor(it.card);
      var reveal = s._back === true && !it.back;        // was face down, now face up
      s._back = !!it.back;
      s.className = 'slot' + (it.back ? ' back' : '') + (it.cls ? ' ' + it.cls : '') + (reveal ? ' reveal' : '');
      setPose(s, it.a || 0, it.x || 0, it.y || 0);
      s.dataset.zone = it.zone;
      if (it.name) { s.tabIndex = 0; s.setAttribute('role', 'button'); s.setAttribute('aria-label', it.name); }
      else { s.removeAttribute('tabindex'); s.removeAttribute('role'); s.removeAttribute('aria-label'); }
      if (container.children[i] !== s) container.insertBefore(s, container.children[i] || null);
      used.add(it.card.id);
    });
  }

  function buildOpponents() {
    el.opps.textContent = '';
    el.opps.classList.toggle('three', state.players.length === 4);
    oppEls = [];
    for (var i = 1; i < state.players.length; i++) {
      var root = document.createElement('div'); root.className = 'opp';
      var head = document.createElement('div'); head.className = 'seat';
      var coin = document.createElement('span'); coin.className = 'coin'; coin.textContent = state.players[i].name.charAt(0);
      var name = document.createElement('span'); name.className = 'opp-name'; name.textContent = state.players[i].name;
      var count = document.createElement('span'); count.className = 'opp-count';
      head.appendChild(coin); head.appendChild(name); head.appendChild(count);
      var hand = document.createElement('div'); hand.className = 'row';
      var stacks = document.createElement('div'); stacks.className = 'stacks';
      var st = [];
      for (var k = 0; k < 3; k++) { var d = document.createElement('div'); d.className = 'stack'; stacks.appendChild(d); st.push(d); }
      root.appendChild(head); root.appendChild(hand); root.appendChild(stacks);
      el.opps.appendChild(root);
      oppEls[i] = { root: root, count: count, hand: hand, stacks: st };
    }
  }

  function placeStacks(stackEls, p, used, mine, canFlip) {
    for (var k = 0; k < 3; k++) {
      var items = [];
      if (p.down[k]) items.push({ card: p.down[k], back: true, zone: mine ? 'mydown' : 'table', name: mine && canFlip ? 'Face-down card' : null });
      if (p.up[k]) items.push({ card: p.up[k], cls: 'up', zone: 'table' });
      place(stackEls[k], items, used);
    }
  }

  /* Where a card is on screen: centre point, width and angle. */
  function pose(s) {
    var r = s.firstChild.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: s.firstChild.offsetWidth, a: s._a || 0 };
  }
  function spotPose(node) {
    var r = node.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: node.offsetWidth, a: 0 };
  }

  function render(snap, animate) {
    // 1. remember where every card is now
    var old = new Map();
    cardEls.forEach(function (s, id) {
      if (!s.isConnected) return;
      old.set(id, pose(s));
      s.firstChild.getAnimations().forEach(function (a) { a.cancel(); });
      s.classList.remove('reveal');
    });
    var prevPile = new Set(shown ? shown.pile.map(function (c) { return c.id; }) : []);

    // 2. move every card to where the snapshot says it is
    var used = new Set();
    var me = snap.players[0];
    var live = snap === state || !busy;
    var myTurn = snap.phase === 'play' && snap.turn === 0;
    var flipping = E.mustFlip(snap, 0) && myTurn;

    for (var i = 1; i < snap.players.length; i++) {
      var p = snap.players[i], o = oppEls[i];
      place(o.hand, fan(p.hand.map(function (c) { return { card: c, back: true, zone: 'opp' }; }), 7, 34, 5, -1), used);
      placeStacks(o.stacks, p, used, false, false);
      o.count.textContent = p.hand.length + (p.hand.length === 1 ? ' card' : ' cards');
      o.root.classList.toggle('active', snap.phase === 'play' && snap.turn === i);
    }
    placeStacks(myStackEls, me, used, true, flipping);
    el.myStacks.classList.toggle('pickable', flipping && live);

    var hand = me.hand.slice().sort(function (a, b) { return sortKey(a) - sortKey(b); });
    place(el.hand, fan(hand.map(function (c) {
      var cls = selected.has(c.id) ? 'sel' : '';
      if (myTurn && !E.canPlayRank(snap, c.r)) cls += ' dim';
      return { card: c, cls: cls, zone: 'hand', name: label(c.r) };
    }), 4.5, 24, 12, 1), used);

    place(el.pile, snap.pile.slice(-5).map(function (c) {
      return { card: c, zone: 'pile', a: (c.id * 37) % 23 - 11, x: (c.id * 13) % 9 - 4, y: (c.id * 29) % 9 - 4 };
    }), used);

    cardEls.forEach(function (s, id) { if (!used.has(id)) { s.remove(); cardEls.delete(id); } });

    // 3. labels
    el.deck.classList.toggle('empty', !snap.deck.length);
    el.deck.classList.toggle('low', snap.deck.length > 0 && snap.deck.length < 6);
    el.burned.classList.toggle('hot', snap.burned > 0);
    el.deckCount.textContent = snap.deck.length;
    el.burned.textContent = snap.burned;
    var c = E.constraint(snap);
    el.rule.textContent = !snap.pile.length ? 'Pile is empty'
      : c.type === 'any' ? 'Any card'
      : c.type === 'below7' ? 'Lower than 7'
      : 'Higher than ' + label(c.rank);

    // 4. slide every card from its old place to its new one
    if (animate !== false && !reduceMotion) {
      var deckPose = spotPose(el.deck), pilePose = spotPose(el.pile), fresh = 0;
      cardEls.forEach(function (s, id) {
        var face = s.firstChild, now = pose(s), from = old.get(id), delay = 0;
        if (!from) { from = prevPile.has(id) ? pilePose : deckPose; delay = Math.min(fresh++ * 30, 600); }
        if (!now.w || !from.w) return;
        var dx = from.cx - now.cx, dy = from.cy - now.cy, turn = s.classList.contains('reveal');
        if (!turn && Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(from.w - now.w) < 1 && Math.abs(from.a - now.a) < 0.5) return;
        // the face lives inside a rotated slot, so turn the offset into the slot's own axes
        var rad = -now.a * Math.PI / 180;
        var lx = dx * Math.cos(rad) - dy * Math.sin(rad), ly = dx * Math.sin(rad) + dy * Math.cos(rad);
        var sc = from.w / now.w;
        var start = 'translate(' + lx + 'px,' + ly + 'px) rotate(' + (from.a - now.a) + 'deg) scale(' + sc + ')';
        var frames = [{ transform: start }, { transform: 'none' }];
        if (turn) {     // squash through the middle so it reads as the card turning over
          var m = 0.42, ms = sc + (1 - sc) * m;
          frames = [{ transform: start },
            { offset: m, transform: 'translate(' + lx * (1 - m) + 'px,' + ly * (1 - m) + 'px) rotate(' + (from.a - now.a) * (1 - m) + 'deg) scale(0.04,' + ms * 1.06 + ')' },
            { transform: 'none' }];
          s.style.setProperty('--d', delay + 'ms');
        }
        s.classList.add('fly');
        var an = face.animate(frames, { duration: turn ? 380 : 340, delay: delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
        an.onfinish = an.oncancel = function () { s.classList.remove('fly'); };
      });
    }
    shown = snap;
  }

  function syncControls() {
    if (!state) return;
    var me = state.players[0];
    if (state.phase === 'setup') {
      el.btnPickup.hidden = true;
      el.btnPlay.textContent = 'Place face up (' + selected.size + '/3)';
      el.btnPlay.disabled = busy || me.ready || selected.size !== 3;
      el.hint.textContent = 'Choose 3 cards to place face up. You play them near the end, so save strong ones.';
      return;
    }
    el.btnPickup.hidden = false;
    var myTurn = state.phase === 'play' && state.turn === 0 && !busy;
    var flip = myTurn && E.mustFlip(state, 0);
    el.btnPlay.textContent = selected.size > 1 ? 'Play ' + selected.size + ' cards' : 'Play card';
    el.btnPlay.disabled = !myTurn || flip || !selected.size;
    el.btnPickup.textContent = state.pile.length ? 'Pick up (' + state.pile.length + ')' : 'Pick up';
    el.btnPickup.disabled = !myTurn || !state.pile.length;
    el.me.classList.toggle('active', myTurn);

    el.hint.textContent = hintText();
  }

  function hintText() {
    if (busy) {      // an action is still being played back: describe what is on screen
      var t = shown && shown.phase === 'play' ? shown.turn : 0;
      return t !== 0 ? shown.players[t].name + ' is playing…' : '';
    }
    if (state.phase === 'over') return state.winner === 0 ? 'You won.' : state.players[state.winner].name + ' won.';
    if (state.turn !== 0) return state.players[state.turn].name + ' is playing…';
    if (E.mustFlip(state, 0)) return 'Your hand is empty. Turn over one of your face-down cards.';
    var c = E.constraint(state);
    var need = c.type === 'any' ? 'play any card' : c.type === 'below7' ? 'play lower than 7' : 'beat ' + label(c.rank);
    return E.playable(state, 0).length ? 'Your turn: ' + need + '.' : 'Nothing in your hand works. Pick up the pile.';
  }

  /* ---------- playing an action back ---------- */
  function describe(ev, snap) {
    var w = who(snap, ev.p), you = ev.p === 0;
    switch (ev.t) {
      case 'play':   return w + ' played ' + (ev.n > 1 ? ev.n + ' × ' : '') + label(ev.rank) + '.';
      case 'burn':   return ev.by === 'ten' ? 'The 10 clears the pile.' : 'Four of a kind clears the pile.';
      case 'again':  return you ? 'You play again.' : w + ' plays again.';
      case 'skip':   return you ? 'You are skipped.' : w + ' is skipped.';
      case 'takeUp': return you ? 'You take your face-up cards into your hand.' : w + ' takes their face-up cards.';
      case 'flip':   return w + ' turned over ' + label(ev.rank) + (ev.ok ? '.' : '. It can\'t be played.');
      case 'pickup': return w + (you ? ' pick' : ' picks') + ' up the pile (' + ev.n + (ev.n === 1 ? ' card).' : ' cards).');
      case 'turn':   return ev.first ? (you ? 'You start.' : w + ' starts.') : '';
      case 'win':    return you ? 'You are out of cards!' : w + ' is out of cards.';
    }
    return '';
  }

  var SOUND = { draw: 'draw', takeUp: 'draw', flip: 'flip', pickup: 'pickup', chooseUp: 'cards' };
  var WAIT = { play: 460, burn: 220, again: 260, skip: 800, draw: 290, takeUp: 460, flip: 650, pickup: 540, turn: 100, chooseUp: 320, win: 350 };

  var flashTimer = 0;
  function flash(text, hot) {
    el.flash.textContent = text;
    el.flash.className = 'flash' + (hot ? ' hot' : '');
    void el.flash.offsetWidth;
    el.flash.classList.add('show');
    clearTimeout(flashTimer);
    flashTimer = setTimeout(function () { el.flash.classList.remove('show'); }, 1050);
  }

  async function showStep(st, my) {
    var ev = st.ev;
    if (ev.t === 'burn' && !reduceMotion) {
      el.pile.classList.add('burning');
      S.play('burn');
      flash(ev.by === 'ten' ? 'Burned!' : 'Four of a kind!', true);
      await sleep(520);
      if (my !== token) return;
      el.pile.classList.remove('burning');
    }
    render(st.snap);
    el.hint.textContent = hintText();
    var text = describe(ev, st.snap);
    if (text) { lines.push(text); el.log.textContent = lines.join(' '); }
    if (ev.t === 'play') {
      S.play(ev.n > 1 ? 'cards' : 'card');
      if (ev.rank === 7) { S.play('seven'); flash('Go lower'); }
    }
    else if (ev.t === 'skip') { S.play('skip'); flash(ev.p === 0 ? 'You\'re skipped' : st.snap.players[ev.p].name + ' skipped'); }
    else if (ev.t === 'flip' && !ev.ok) { S.play('flip'); flash('No luck'); }
    else if (ev.t === 'turn') { if (ev.p === 0) S.play('turn'); }
    else if (ev.t === 'win') S.play(ev.p === 0 ? 'win' : 'lose');
    else if (ev.t === 'burn') { if (reduceMotion) { S.play('burn'); flash('Burned!', true); } }
    else if (SOUND[ev.t]) S.play(SOUND[ev.t]);
    await sleep(ev.t === 'flip' && !ev.ok ? 950 : (WAIT[ev.t] || 200));
  }

  async function run(action) {
    var my = token;
    var res = E.apply(state, action);
    if (!res.ok) { el.log.textContent = res.error; S.play('error'); return false; }
    busy = true; selected.clear(); lines = [];
    syncControls();
    for (var i = 0; i < res.steps.length; i++) {
      await showStep(res.steps[i], my);
      if (my !== token) return false;
    }
    save();
    return true;
  }

  /* Let the bots move until it is the human's turn again or the game ends. */
  async function continueGame() {
    var my = token;
    while (state.phase === 'play' && state.players[state.turn].bot) {
      busy = true; syncControls();
      await sleep(620);
      if (my !== token) return;
      var ok = await run(AI.chooseMove(state, state.turn));
      if (my !== token) return;
      if (!ok) break;
    }
    busy = false;
    render(state, false);
    syncControls();
    if (state.phase === 'over') finish();
  }

  async function act(action) {
    if (busy) return;
    var my = token;
    var ok = await run(action);
    if (my !== token) return;
    if (!ok) { busy = false; syncControls(); return; }
    await continueGame();
  }

  function finish() {
    var won = state.winner === 0;
    if (!state.counted) {
      state.counted = true;
      if (won) record.won++; else record.lost++;
      store(RECORD_KEY, record); save();
    }
    $('endTitle').textContent = won ? 'You won!' : state.players[state.winner].name + ' won';
    if (won) confetti();
    $('endText').textContent = (won ? 'Every card gone in ' : 'The game took ') + state.turns + ' turns. ' + recordText();
    openDialog($('dlgEnd'));
  }
  function recordText() {
    return 'Your record: ' + record.won + (record.won === 1 ? ' win, ' : ' wins, ') + record.lost + (record.lost === 1 ? ' loss.' : ' losses.');
  }

  /* ---------- games ---------- */
  function save() { store(SAVE_KEY, state); }

  function resetTable() {
    token++; busy = false; selected.clear(); lines = [];
    cardEls.forEach(function (s) { s.remove(); });
    cardEls.clear(); shown = null;
    el.log.textContent = '';
    el.pile.classList.remove('burning');
  }

  function newGame() {
    resetTable();
    var players = [{ name: 'You', bot: false }];
    for (var i = 0; i < settings.opps; i++) players.push({ name: BOT_NAMES[i], bot: true, level: settings.level });
    state = E.newGame({ players: players });
    el.table.classList.remove('idle');
    for (var b = 1; b < state.players.length; b++) E.apply(state, AI.chooseUp(state, b), true);
    buildOpponents();
    render(state);
    S.play('deal');
    syncControls();
    save();
  }

  function resume(saved) {
    resetTable();
    state = saved;
    el.table.classList.remove('idle');
    buildOpponents();
    render(state, false);
    syncControls();
    continueGame();
  }

  /* ---------- input ---------- */
  function shake(s) {
    s.classList.remove('shake'); void s.offsetWidth; s.classList.add('shake');
    setTimeout(function () { s.classList.remove('shake'); }, 320);
  }

  function tapHand(s, id) {
    var me = state.players[0], card = findInHand(id);
    if (!card || busy) return;
    if (state.phase === 'setup') {
      if (me.ready) return;
      if (selected.has(id)) selected.delete(id);
      else if (selected.size >= 3) { shake(s); S.play('error'); return; }
      else selected.add(id);
    } else if (state.phase === 'play' && state.turn === 0) {
      if (!E.canPlayRank(state, card.r)) {
        shake(s); S.play('error');
        el.log.textContent = label(card.r) + ' can\'t be played on this pile.';
        return;
      }
      if (selected.has(id)) selected.delete(id);
      else {
        selected.forEach(function (sid) { var c = findInHand(sid); if (!c || c.r !== card.r) selected.delete(sid); });
        selected.add(id);
      }
    } else return;
    S.play('select');
    cardEls.forEach(function (node, cid) { if (node.dataset.zone === 'hand') node.classList.toggle('sel', selected.has(cid)); });
    syncControls();
  }

  function playSelected() {
    if (busy || !selected.size) return;
    var ids = Array.from(selected);
    if (state.phase === 'setup') act({ type: 'chooseUp', p: 0, ids: ids });
    else act({ type: 'play', p: 0, ids: ids });
  }

  function onTableClick(e) {
    var s = e.target.closest('.slot');
    if (!s || !state) return;
    var id = +s.dataset.cid, zone = s.dataset.zone;
    if (zone === 'hand') tapHand(s, id);
    else if (zone === 'mydown' && !busy && state.turn === 0 && E.mustFlip(state, 0)) act({ type: 'flip', p: 0, id: id });
  }

  function onTableDblClick(e) {
    var s = e.target.closest('.slot');
    if (!s || busy || !state || s.dataset.zone !== 'hand') return;
    if (state.phase !== 'play' || state.turn !== 0) return;
    var card = findInHand(+s.dataset.cid);
    if (!card || !E.canPlayRank(state, card.r)) return;
    selected.forEach(function (sid) { var c = findInHand(sid); if (!c || c.r !== card.r) selected.delete(sid); });
    selected.add(card.id);
    playSelected();
  }

  function openDialog(d) {
    if (d.open) return;
    try { d.showModal(); } catch (e) { d.setAttribute('open', ''); }
    d.scrollTop = 0;
  }
  function closeDialog(d) { if (d.open) d.close(); }

  function applySound() {
    S.setMuted(!settings.sound);
    [el.btnSound, el.btnTitleSound].forEach(function (b) {
      b.textContent = settings.sound ? 'Sound on' : 'Sound off';
      b.setAttribute('aria-pressed', settings.sound ? 'true' : 'false');
    });
  }
  function toggleSound() {
    settings.sound = !settings.sound; store(SETTINGS_KEY, settings);
    S.unlock(); applySound(); S.play('card');
  }

  /* ---------- title screen ---------- */
  function buildTitleFan() {
    var fanEl = $('titleFan');
    // the five special cards, one from each painting set
    [[7, 0], [2, 1], [10, 2], [3, 3], [8, 1]].forEach(function (c, i) {
      var f = document.createElement('div');
      f.className = 'face';
      f.style.setProperty('--c', c[0] - 2);
      f.style.setProperty('--r', c[1]);
      f.style.setProperty('--a', (i - 2) * 13 + 'deg');
      f.style.animationDelay = i * 60 + 'ms';
      fanEl.appendChild(f);
    });
  }

  function showTitle() {
    var f = $('formNew');
    f.elements.opps.value = String(settings.opps);
    f.elements.level.value = settings.level;
    var playing = !!state && state.phase !== 'over';
    $('btnBack').hidden = !playing;
    $('btnDeal').textContent = playing ? 'Deal a new game' : 'Deal the cards';
    $('record').textContent = (record.won + record.lost) ? recordText() : '';
    el.title.hidden = false;
  }
  function hideTitle() { el.title.hidden = true; }

  /* ---------- confetti for a win ---------- */
  function confetti() {
    if (reduceMotion) return;
    var cv = $('confetti'), g = cv.getContext('2d');
    var W = cv.width = window.innerWidth, H = cv.height = window.innerHeight;
    var colors = ['#E6B65C', '#F6F1E4', '#E4572E', '#3AA6B9', '#F28FAD', '#8BC34A'];
    var bits = [];
    for (var i = 0; i < 140; i++) {
      bits.push({ x: W / 2 + (Math.random() - 0.5) * W * 0.3, y: H * 0.45, vx: (Math.random() - 0.5) * 14, vy: -6 - Math.random() * 11,
        w: 5 + Math.random() * 7, h: 8 + Math.random() * 8, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.5, c: colors[i % colors.length] });
    }
    cv.hidden = false;
    var t0 = performance.now();
    (function frame(t) {
      var age = t - t0;
      g.clearRect(0, 0, W, H);
      bits.forEach(function (b) {
        b.vy += 0.32; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.r += b.vr;
        g.save(); g.translate(b.x, b.y); g.rotate(b.r);
        g.globalAlpha = Math.max(0, 1 - age / 3200);
        g.fillStyle = b.c; g.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.r * 2)));
        g.restore();
      });
      if (age < 3200) requestAnimationFrame(frame); else { cv.hidden = true; g.clearRect(0, 0, W, H); }
    })(t0);
  }

  function wire() {
    el.table.addEventListener('click', onTableClick);
    el.table.addEventListener('dblclick', onTableDblClick);
    el.table.addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('slot')) { e.preventDefault(); e.target.click(); }
    });
    el.btnPlay.addEventListener('click', playSelected);
    el.btnPickup.addEventListener('click', function () { if (state && state.phase === 'play' && state.turn === 0) act({ type: 'pickup', p: 0 }); });
    $('btnRules').addEventListener('click', function () { openDialog($('dlgRules')); });
    $('btnTitleRules').addEventListener('click', function () { openDialog($('dlgRules')); });
    $('btnMenu').addEventListener('click', showTitle);
    $('btnBack').addEventListener('click', hideTitle);
    el.btnSound.addEventListener('click', toggleSound);
    el.btnTitleSound.addEventListener('click', toggleSound);
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { closeDialog(b.closest('dialog')); });
    });
    $('formNew').addEventListener('submit', function (e) {
      e.preventDefault(); S.unlock();
      var f = e.target;
      settings.opps = +f.elements.opps.value || 2;
      settings.level = f.elements.level.value || 'normal';
      store(SETTINGS_KEY, settings);
      hideTitle();
      newGame();
    });
    $('btnAgain').addEventListener('click', function () { closeDialog($('dlgEnd')); newGame(); });
    $('btnEndMenu').addEventListener('click', function () { closeDialog($('dlgEnd')); showTitle(); });
  }

  function validSave(s) {
    return s && s.v === E.VERSION && Array.isArray(s.players) && s.players.length >= 2 && !s.players[0].bot;
  }

  function start(data) {
    var st = (data && data.settings) || load(SETTINGS_KEY);
    if (st) Object.keys(settings).forEach(function (k) { if (st[k] !== undefined) settings[k] = st[k]; });
    var rec = load(RECORD_KEY);
    if (rec && typeof rec.won === 'number') record = rec;
    applySound(); buildTitleFan(); wire();
    var saved = (data && data.state) || load(SAVE_KEY);
    if (validSave(saved) && saved.phase !== 'over') { hideTitle(); resume(saved); }
    else showTitle();
  }

  // Keep the game going when the page is updated while someone has it open.
  var hot = window.claude && window.claude.hot;
  try { if (hot && hot.snapshot) hot.snapshot(function () { return { state: state, settings: settings }; }); } catch (e) { /* optional */ }
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});

  window.PardonGame = { get state() { return state; }, newGame: newGame };   // handy for debugging
})();
