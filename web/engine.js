/* Pardon — rules engine.
 *
 * Pure game logic with no DOM access. The whole game is one JSON-serialisable
 * state object that only changes through apply(state, action). That makes it
 * usable for bots, for save/resume, and later for multiplayer: clients can
 * send the same actions to a shared copy of the state.
 *
 * Card:   { id, r, s }   r = rank 2..14 (11 J, 12 Q, 13 K, 14 A), s = 0..3
 * Player: { name, bot, level, hand[], up[], down[], ready }
 * State:  { v, players[], deck[], pile[], burned, turn, phase, winner, turns }
 * phase:  'setup' (choose 3 face-up cards) -> 'play' -> 'over'
 *
 * Actions:
 *   { type:'chooseUp', p, ids:[3 card ids] }
 *   { type:'play',     p, ids:[card ids of one rank, from hand] }
 *   { type:'flip',     p, id }      blind play of a face-down card
 *   { type:'pickup',   p }          take the whole pile
 */
(function (root) {
  'use strict';

  var VERSION = 1;
  var HAND_SIZE = 4;      // players draw back up to this while the deck lasts
  var DEAL = 7;           // cards dealt to the hand before choosing face-up cards
  var TABLE = 3;          // face-down (and face-up) cards per player

  function makeDeck() {
    var d = [], id = 0;
    for (var s = 0; s < 4; s++) for (var r = 2; r <= 14; r++) d.push({ id: id++, r: r, s: s });
    return d;
  }

  function shuffle(a, rnd) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rnd() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }

  /* opts.players: [{ name, bot, level }], 2 to 4 of them. opts.rnd: optional RNG. */
  function newGame(opts) {
    var rnd = opts.rnd || Math.random;
    var deck = shuffle(makeDeck(), rnd);
    var players = opts.players.map(function (p) {
      return { name: p.name, bot: !!p.bot, level: p.level || 'normal', hand: [], up: [], down: [], ready: false };
    });
    players.forEach(function (p) {
      for (var i = 0; i < TABLE; i++) p.down.push(deck.pop());
      for (var k = 0; k < DEAL; k++) p.hand.push(deck.pop());
    });
    return {
      v: VERSION, players: players, deck: deck, pile: [], burned: 0,
      turn: Math.floor(rnd() * players.length), phase: 'setup', winner: null, turns: 0
    };
  }

  /* What the next card has to do.
   *   { type:'any' }              empty pile, a 2, or only 3s
   *   { type:'above', rank }      must be higher than rank
   *   { type:'below7' }           a 7 is showing: must be lower than 7
   * 3s are see-through, so look at the first card under them. */
  function constraint(state) {
    for (var i = state.pile.length - 1; i >= 0; i--) {
      var r = state.pile[i].r;
      if (r === 3) continue;
      if (r === 2) return { type: 'any' };
      if (r === 7) return { type: 'below7' };
      return { type: 'above', rank: r };
    }
    return { type: 'any' };
  }

  function canPlayRank(state, r) {
    if (r === 2 || r === 3 || r === 10) return true;      // playable on anything
    var c = constraint(state);
    if (c.type === 'any') return true;
    if (c.type === 'below7') return r < 7;
    return r > c.rank;                                     // also covers "7 only on lower"
  }

  function cardCount(p) { return p.hand.length + p.up.length + p.down.length; }

  /* True when the player has to turn over a face-down card. */
  function mustFlip(state, pi) {
    var p = state.players[pi];
    return state.phase === 'play' && p.hand.length === 0 && p.up.length === 0 && p.down.length > 0;
  }

  /* Ranks in hand that can be played now: [{ rank, ids }] */
  function playable(state, pi) {
    var groups = {}, out = [];
    state.players[pi].hand.forEach(function (c) { (groups[c.r] = groups[c.r] || []).push(c.id); });
    Object.keys(groups).forEach(function (k) {
      var r = +k;
      if (canPlayRank(state, r)) out.push({ rank: r, ids: groups[k] });
    });
    return out;
  }

  function fail(msg) { return { ok: false, error: msg, steps: [] }; }

  /* quiet = true skips the per-step snapshots (used by bots when simulating). */
  function apply(state, action, quiet) {
    var steps = [];
    function step(ev) { if (!quiet) steps.push({ ev: ev, snap: clone(state) }); }
    var pi = action.p, p = state.players[pi];
    if (!p) return fail('No such player.');

    if (action.type === 'chooseUp') {
      if (state.phase !== 'setup') return fail('Face-up cards are already chosen.');
      if (p.ready) return fail('Already chosen.');
      var ids = action.ids || [];
      if (ids.length !== TABLE || new Set(ids).size !== TABLE) return fail('Choose exactly 3 cards.');
      var chosen = [];
      for (var i = 0; i < ids.length; i++) {
        var idx = p.hand.findIndex(function (c) { return c.id === ids[i]; });
        if (idx < 0) return fail('That card is not in the hand.');
        chosen.push(p.hand.splice(idx, 1)[0]);
      }
      p.up = chosen; p.ready = true;
      step({ t: 'chooseUp', p: pi });
      if (state.players.every(function (q) { return q.ready; })) {
        state.phase = 'play';
        step({ t: 'turn', p: state.turn, first: true });
      }
      return { ok: true, steps: steps };
    }

    if (state.phase !== 'play') return fail('The game is not in play.');
    if (state.turn !== pi) return fail('It is not this player\'s turn.');

    function nextIndex(i) { return (i + 1) % state.players.length; }

    function refill() {
      var n = 0;
      while (p.hand.length < HAND_SIZE && state.deck.length) { p.hand.push(state.deck.pop()); n++; }
      if (n) step({ t: 'draw', p: pi, n: n });
      if (!p.hand.length && !state.deck.length && p.up.length) {
        p.hand = p.up; p.up = [];
        step({ t: 'takeUp', p: pi });
      }
    }

    /* Everything that happens after cards of `rank` land on the pile. */
    function resolve(rank) {
      var top = state.pile.slice(-4);
      var four = top.length === 4 && top.every(function (c) { return c.r === top[0].r; });
      var burn = rank === 10 || four;
      if (burn) {
        var n = state.pile.length;
        state.burned += n; state.pile = [];
        step({ t: 'burn', p: pi, by: rank === 10 ? 'ten' : 'four', n: n });
      }
      refill();
      state.turns++;
      if (cardCount(p) === 0) {
        state.phase = 'over'; state.winner = pi;
        step({ t: 'win', p: pi });
        return;
      }
      if (burn) { step({ t: 'again', p: pi }); return; }
      var nx = nextIndex(pi);
      if (rank === 8) { step({ t: 'skip', p: nx, by: pi }); nx = nextIndex(nx); }
      state.turn = nx;
      step({ t: nx === pi ? 'again' : 'turn', p: nx });
    }

    if (action.type === 'play') {
      var pids = action.ids || [];
      if (!pids.length || new Set(pids).size !== pids.length) return fail('Choose a card to play.');
      var cards = [];
      for (var a = 0; a < pids.length; a++) {
        var card = p.hand.find(function (c) { return c.id === pids[a]; });
        if (!card) return fail('That card is not in the hand.');
        cards.push(card);
      }
      var rank = cards[0].r;
      if (!cards.every(function (c) { return c.r === rank; })) return fail('Cards played together must have the same value.');
      if (!canPlayRank(state, rank)) return fail('That card cannot be played on the pile.');
      p.hand = p.hand.filter(function (c) { return pids.indexOf(c.id) < 0; });
      cards.forEach(function (c) { state.pile.push(c); });
      step({ t: 'play', p: pi, rank: rank, n: cards.length });
      resolve(rank);
      return { ok: true, steps: steps };
    }

    if (action.type === 'flip') {
      if (!mustFlip(state, pi)) return fail('Face-down cards come last.');
      var di = p.down.findIndex(function (c) { return c.id === action.id; });
      if (di < 0) return fail('That is not one of the face-down cards.');
      var fc = p.down.splice(di, 1)[0];
      var ok = canPlayRank(state, fc.r);
      state.pile.push(fc);
      step({ t: 'flip', p: pi, rank: fc.r, ok: ok });
      if (ok) { resolve(fc.r); return { ok: true, steps: steps }; }
      var took = state.pile.length;
      p.hand = p.hand.concat(state.pile); state.pile = [];
      state.turns++;
      step({ t: 'pickup', p: pi, n: took, forced: true });
      state.turn = nextIndex(pi);
      step({ t: 'turn', p: state.turn });
      return { ok: true, steps: steps };
    }

    if (action.type === 'pickup') {
      if (!state.pile.length) return fail('There is nothing to pick up.');
      var n2 = state.pile.length;
      p.hand = p.hand.concat(state.pile); state.pile = [];
      state.turns++;
      step({ t: 'pickup', p: pi, n: n2 });
      state.turn = nextIndex(pi);
      step({ t: 'turn', p: state.turn });
      return { ok: true, steps: steps };
    }

    return fail('Unknown action.');
  }

  var api = {
    VERSION: VERSION, HAND_SIZE: HAND_SIZE,
    newGame: newGame, apply: apply, constraint: constraint, canPlayRank: canPlayRank,
    playable: playable, mustFlip: mustFlip, cardCount: cardCount, clone: clone
  };
  root.PardonEngine = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
