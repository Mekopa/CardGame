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
  var settings = { opps: 2, level: 'normal', deck: 'art', sound: true };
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
    hand: $('hand'), btnPlay: $('btnPlay'), btnPickup: $('btnPickup'), btnSound: $('btnSound')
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
      s.style.setProperty('--rot', ((card.id * 37) % 15 - 7) + 'deg');
      s.style.setProperty('--ox', ((card.id * 13) % 7 - 3) + 'px');
      s.style.setProperty('--oy', ((card.id * 29) % 7 - 3) + 'px');
      cardEls.set(card.id, s);
    }
    return s;
  }

  /* Put cards into a container in order. item: { card, back, cls, zone, name } */
  function place(container, items, used) {
    items.forEach(function (it, i) {
      var s = slotFor(it.card);
      s.className = 'slot' + (it.back ? ' back' : '') + (it.cls ? ' ' + it.cls : '');
      s.dataset.zone = it.zone;
      if (it.name) { s.tabIndex = 0; s.setAttribute('role', 'button'); s.setAttribute('aria-label', it.name); }
      else { s.removeAttribute('tabindex'); s.removeAttribute('role'); s.removeAttribute('aria-label'); }
      if (container.children[i] !== s) container.insertBefore(s, container.children[i] || null);
      used.add(it.card.id);
    });
  }

  function buildOpponents() {
    el.opps.textContent = '';
    oppEls = [];
    for (var i = 1; i < state.players.length; i++) {
      var root = document.createElement('div'); root.className = 'opp';
      var head = document.createElement('div'); head.className = 'opp-head';
      var name = document.createElement('span'); name.className = 'opp-name'; name.textContent = state.players[i].name;
      var count = document.createElement('span'); count.className = 'opp-count';
      head.appendChild(name); head.appendChild(count);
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

  function render(snap, animate) {
    // 1. remember where every card is now
    var old = new Map();
    cardEls.forEach(function (s, id) {
      if (!s.isConnected) return;
      old.set(id, s.firstChild.getBoundingClientRect());
      s.firstChild.getAnimations().forEach(function (a) { a.cancel(); });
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
      place(o.hand, p.hand.map(function (c) { return { card: c, back: true, zone: 'opp' }; }), used);
      placeStacks(o.stacks, p, used, false, false);
      o.count.textContent = p.hand.length + ' in hand';
      o.root.classList.toggle('active', snap.phase === 'play' && snap.turn === i);
    }
    placeStacks(myStackEls, me, used, true, flipping);
    el.myStacks.classList.toggle('pickable', flipping && live);

    var hand = me.hand.slice().sort(function (a, b) { return sortKey(a) - sortKey(b); });
    place(el.hand, hand.map(function (c) {
      var cls = selected.has(c.id) ? 'sel' : '';
      if (myTurn && !E.canPlayRank(snap, c.r)) cls += ' dim';
      return { card: c, cls: cls, zone: 'hand', name: label(c.r) };
    }), used);

    place(el.pile, snap.pile.slice(-4).map(function (c) { return { card: c, zone: 'pile' }; }), used);

    cardEls.forEach(function (s, id) { if (!used.has(id)) { s.remove(); cardEls.delete(id); } });

    // 3. labels
    el.deck.classList.toggle('empty', !snap.deck.length);
    el.deckCount.textContent = snap.deck.length;
    el.burned.textContent = snap.burned;
    var c = E.constraint(snap);
    el.rule.textContent = !snap.pile.length ? 'Pile is empty'
      : c.type === 'any' ? 'Any card'
      : c.type === 'below7' ? 'Lower than 7'
      : 'Higher than ' + label(c.rank);

    // 4. slide every card from its old place to its new one
    if (animate !== false && !reduceMotion) {
      var deckRect = el.deck.getBoundingClientRect(), pileRect = el.pile.getBoundingClientRect(), fresh = 0;
      cardEls.forEach(function (s, id) {
        var face = s.firstChild, now = face.getBoundingClientRect(), from = old.get(id), delay = 0;
        if (!from) { from = prevPile.has(id) ? pileRect : deckRect; delay = Math.min(fresh++ * 30, 600); }
        if (!now.width || !from.width) return;
        var dx = from.left - now.left, dy = from.top - now.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(from.width - now.width) < 1) return;
        s.classList.add('fly');
        var an = face.animate(
          [{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + from.width / now.width + ',' + from.height / now.height + ')' }, { transform: 'none' }],
          { duration: 340, delay: delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
        an.onfinish = an.oncancel = function () { s.classList.remove('fly'); };
      });
    }
    shown = snap;
  }

  function syncControls() {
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

  var SOUND = { burn: 'burn', skip: 'skip', draw: 'draw', takeUp: 'draw', flip: 'flip', pickup: 'pickup', chooseUp: 'cards' };
  var WAIT = { play: 430, burn: 180, again: 260, skip: 560, draw: 290, takeUp: 460, flip: 650, pickup: 540, turn: 100, chooseUp: 320, win: 350 };

  async function showStep(st, my) {
    var ev = st.ev;
    if (ev.t === 'burn' && !reduceMotion) {
      el.pile.classList.add('burning');
      S.play('burn');
      await sleep(480);
      if (my !== token) return;
      el.pile.classList.remove('burning');
    }
    render(st.snap);
    el.hint.textContent = hintText();
    var text = describe(ev, st.snap);
    if (text) { lines.push(text); el.log.textContent = lines.join(' '); }
    if (ev.t === 'play') S.play(ev.n > 1 ? 'cards' : 'card');
    else if (ev.t === 'turn') { if (ev.p === 0) S.play('turn'); }
    else if (ev.t === 'win') S.play(ev.p === 0 ? 'win' : 'lose');
    else if (ev.t === 'burn') { if (reduceMotion) S.play('burn'); }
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
    $('endTitle').textContent = won ? 'You won' : state.players[state.winner].name + ' won';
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
    S.unlock();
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

  function applyDeck() { document.documentElement.dataset.deck = settings.deck; }
  function applySound() {
    S.setMuted(!settings.sound);
    el.btnSound.textContent = settings.sound ? 'Sound on' : 'Sound off';
    el.btnSound.setAttribute('aria-pressed', settings.sound ? 'true' : 'false');
  }

  function openNewDialog() {
    var f = $('formNew');
    f.elements.opps.value = String(settings.opps);
    f.elements.level.value = settings.level;
    f.elements.deck.value = settings.deck;
    $('record').textContent = (record.won + record.lost) ? recordText() : '';
    openDialog($('dlgNew'));
  }

  function wire() {
    $('table').addEventListener('click', onTableClick);
    $('table').addEventListener('dblclick', onTableDblClick);
    $('table').addEventListener('keydown', function (e) {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('slot')) { e.preventDefault(); e.target.click(); }
    });
    el.btnPlay.addEventListener('click', function () { S.unlock(); playSelected(); });
    el.btnPickup.addEventListener('click', function () { S.unlock(); if (state.phase === 'play' && state.turn === 0) act({ type: 'pickup', p: 0 }); });
    $('btnRules').addEventListener('click', function () { openDialog($('dlgRules')); });
    $('btnNew').addEventListener('click', openNewDialog);
    el.btnSound.addEventListener('click', function () {
      settings.sound = !settings.sound; store(SETTINGS_KEY, settings);
      S.unlock(); applySound(); S.play('select');
    });
    document.querySelectorAll('[data-close]').forEach(function (b) {
      b.addEventListener('click', function () { closeDialog(b.closest('dialog')); });
    });
    $('formNew').elements.deck.forEach(function (r) {
      r.addEventListener('change', function () { settings.deck = r.value; store(SETTINGS_KEY, settings); applyDeck(); });
    });
    $('formNew').addEventListener('submit', function (e) {
      e.preventDefault(); S.unlock();
      var f = e.target;
      settings.opps = +f.elements.opps.value || 2;
      settings.level = f.elements.level.value || 'normal';
      settings.deck = f.elements.deck.value || 'art';
      store(SETTINGS_KEY, settings); applyDeck();
      closeDialog($('dlgNew'));
      newGame();
    });
    $('btnAgain').addEventListener('click', function () { S.unlock(); closeDialog($('dlgEnd')); newGame(); });
    $('btnEndSettings').addEventListener('click', function () { closeDialog($('dlgEnd')); openNewDialog(); });
  }

  function validSave(s) {
    return s && s.v === E.VERSION && Array.isArray(s.players) && s.players.length >= 2 && !s.players[0].bot;
  }

  function start(data) {
    var st = (data && data.settings) || load(SETTINGS_KEY);
    if (st) Object.keys(settings).forEach(function (k) { if (st[k] !== undefined) settings[k] = st[k]; });
    var rec = load(RECORD_KEY);
    if (rec && typeof rec.won === 'number') record = rec;
    applyDeck(); applySound(); wire();
    var saved = (data && data.state) || load(SAVE_KEY);
    if (validSave(saved) && saved.phase !== 'over') resume(saved); else newGame();
  }

  // Keep the game going when the page is updated while someone has it open.
  var hot = window.claude && window.claude.hot;
  try { if (hot && hot.snapshot) hot.snapshot(function () { return { state: state, settings: settings }; }); } catch (e) { /* optional */ }
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});

  window.PardonGame = { get state() { return state; }, newGame: newGame };   // handy for debugging
})();
