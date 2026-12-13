/* Pardon — computer players.
 *
 * Two entry points, both return a ready-to-apply engine action:
 *   chooseUp(state, pi)    which 3 cards to place face up at the start
 *   chooseMove(state, pi)  what to do on a turn
 *
 * Levels
 *   easy    plays a random legal card
 *   normal  plays its cheapest legal card and saves 2s, 3s and 10s for last
 *   hard    tries each legal move in many simulated games and keeps the one
 *           that wins most often
 *
 * The bots read only what a real player could see: their own hand, the pile,
 * face-up cards, the deck size and how many cards the others hold. The hard
 * bot deals the cards it cannot see at random before each simulated game.
 *
 * To make the bots stronger, start with SETTINGS and simulate() below.
 * Ideas not done yet: remember which cards were played, burned or picked up
 * (so the random deals get more accurate), and use a better policy than
 * "normal" inside the simulated games.
 */
(function (root) {
  'use strict';
  var E = root.PardonEngine || (typeof require !== 'undefined' ? require('./engine.js') : null);

  /* How much a card is worth keeping. Higher = hold on to it longer. */
  var KEEP = { 4: 1, 5: 2, 6: 3, 7: 5, 8: 5, 9: 6, 11: 7, 12: 8, 13: 9, 14: 11, 2: 13, 3: 14, 10: 16 };

  var SETTINGS = {
    rollouts: 60,        // simulated games per candidate move (hard)
    margin: 0.05,        // a move must win this much more often to replace the default
    rolloutTurns: 250,   // give up on a simulated game after this many turns
    loopAfter: 300       // after this many real turns, normal bots add some randomness
  };

  function rnd(n) { return Math.floor(Math.random() * n); }
  function pick(a) { return a[rnd(a.length)]; }
  function isSpecial(r) { return r === 2 || r === 3 || r === 10; }
  function shuffle(a) {
    for (var i = a.length - 1; i > 0; i--) { var j = rnd(i + 1), t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }

  function chooseUp(state, pi) {
    var p = state.players[pi];
    var hand = p.hand.slice();
    if (p.level === 'easy') shuffle(hand);
    else hand.sort(function (a, b) { return KEEP[b.r] - KEEP[a.r]; });   // save the best for last
    return { type: 'chooseUp', p: pi, ids: hand.slice(0, 3).map(function (c) { return c.id; }) };
  }

  function randomMove(state, pi) {
    var groups = E.playable(state, pi);
    if (!groups.length) return { type: 'pickup', p: pi };
    return { type: 'play', p: pi, ids: pick(groups).ids.slice(0, 1) };
  }

  /* Cheapest playable rank. All copies of an ordinary card, one special at a time. */
  function cheapestMove(state, pi) {
    var groups = E.playable(state, pi);
    if (!groups.length) return { type: 'pickup', p: pi };
    var best = groups[0];
    for (var i = 1; i < groups.length; i++) if (KEEP[groups[i].rank] < KEEP[best.rank]) best = groups[i];
    return { type: 'play', p: pi, ids: isSpecial(best.rank) ? best.ids.slice(0, 1) : best.ids };
  }

  /* A copy of the game as player `pi` sees it, with every hidden card dealt at random. */
  function imagine(state, pi) {
    var s = E.clone(state), pool = [];
    s.players.forEach(function (p, i) {
      if (i !== pi) pool = pool.concat(p.hand);
      pool = pool.concat(p.down);
    });
    pool = shuffle(pool.concat(s.deck));
    s.players.forEach(function (p, i) {
      if (i !== pi) p.hand = pool.splice(0, p.hand.length);
      p.down = pool.splice(0, p.down.length);
    });
    s.deck = pool;
    return s;
  }

  /* Play one imagined game to the end. Returns 1 for a win, 0 for a loss, 0.5 if it drags on. */
  function simulate(world, pi, firstAction) {
    var s = E.clone(world);
    // A face-down card is unknown to the bot, so flipping any of them is the same move.
    var act = firstAction.type === 'flip' ? { type: 'flip', p: pi, id: s.players[pi].down[0].id } : firstAction;
    E.apply(s, act, true);
    var n = 0;
    while (s.phase === 'play' && n++ < SETTINGS.rolloutTurns) {
      var t = s.turn;
      var a = E.mustFlip(s, t) ? { type: 'flip', p: t, id: s.players[t].down[0].id } : cheapestMove(s, t);
      E.apply(s, a, true);
    }
    if (s.phase !== 'over') return 0.5;
    return s.winner === pi ? 1 : 0;
  }

  function sameMove(a, b) {
    return a.type === b.type && (a.ids || []).join() === (b.ids || []).join();
  }

  function candidates(state, pi) {
    var out = [];
    E.playable(state, pi).forEach(function (g) {
      out.push({ type: 'play', p: pi, ids: g.ids });                         // all copies
      if (g.ids.length > 1) out.push({ type: 'play', p: pi, ids: g.ids.slice(0, 1) });   // just one
    });
    if (state.pile.length) out.push({ type: 'pickup', p: pi });
    return out;
  }

  /* Try every move in the same set of imagined games. Keep the plain "cheapest card"
   * move unless another one wins clearly more often. */
  function bestBySimulation(state, pi) {
    var fallback = cheapestMove(state, pi);
    var moves = candidates(state, pi);
    if (moves.length < 2) return fallback;
    var worlds = [];
    for (var i = 0; i < SETTINGS.rollouts; i++) worlds.push(imagine(state, pi));
    function rate(m) {
      var wins = 0;
      for (var k = 0; k < worlds.length; k++) wins += simulate(worlds[k], pi, m);
      return wins / worlds.length;
    }
    var best = fallback, bestScore = rate(fallback) + SETTINGS.margin;
    moves.forEach(function (m) {
      if (sameMove(m, fallback)) return;
      var sc = rate(m);
      if (sc > bestScore) { bestScore = sc; best = m; }
    });
    return best;
  }

  function chooseMove(state, pi) {
    var p = state.players[pi];
    if (E.mustFlip(state, pi)) return { type: 'flip', p: pi, id: pick(p.down).id };
    if (p.level === 'easy') return randomMove(state, pi);
    if (p.level === 'hard') return bestBySimulation(state, pi);
    // normal; a little randomness late on stops two bots repeating the same loop forever
    if (state.turns > SETTINGS.loopAfter && Math.random() < 0.15) return randomMove(state, pi);
    return cheapestMove(state, pi);
  }

  var api = { chooseUp: chooseUp, chooseMove: chooseMove, SETTINGS: SETTINGS, KEEP: KEEP };
  root.PardonAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this);
