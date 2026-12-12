/* Bribe the Keeper — canonical game engine (JS mirror of ENGINE-SPEC.md v1).
   Pure integer arithmetic, no randomness, no I/O. Runs in the browser
   (window.BribeEngine) and in Node (module.exports) for tests.
   The Gno realm replays the same transcript with the same tables, so a
   score produced here is exactly the score the realm will record. */
'use strict';

var BribeEngine = (function () {

  /* ---------------- constants (ENGINE-SPEC.md) ---------------- */
  var TURNS_PER_RUN = 8;
  var STARTING_PURSE = 200;
  var FULL_CLEAR_BONUS = 100;
  var UNUSED_TURN_BONUS = 25;
  var FORGETFUL_DECAY = 4;
  var TELL_BONUS_PCT = 150;
  var REPEAT_PCT = [100, 70, 45, 25]; // 1st, 2nd, 3rd, 4th+ use of a move

  var LOCKS = [
    { name: 'Copper',       threshold: 30, loot: 100 },
    { name: 'Silver',       threshold: 60, loot: 250 },
    { name: 'Golden Relic', threshold: 90, loot: 600 },
  ];
  var TOTAL_LOOT = 950; // 100 + 250 + 600

  /* Move order: Listen, Flatter, Bribe(25g base), Bluff, Name-drop, Threaten */
  var MOVES = [
    { key: 'listen',    token: 'L', name: 'Listen' },
    { key: 'flatter',   token: 'F', name: 'Flatter' },
    { key: 'bribe',     token: 'B', name: 'Bribe' },
    { key: 'bluff',     token: 'X', name: 'Bluff' },
    { key: 'namedrop',  token: 'N', name: 'Name-drop' },
    { key: 'threaten',  token: 'T', name: 'Threaten' },
  ];
  var MOVE_INDEX = { listen: 0, flatter: 1, bribe: 2, bluff: 3, namedrop: 4, threaten: 5 };

  var KEEPERS = [
    { id: 0, name: 'Greedy',        trust: [3, 4, 16, 8, 7, 10],   suspicion: [0, 2, 2, 8, 4, 14] },
    { id: 1, name: 'Paranoid',      trust: [14, 10, 12, 6, 0, 2],  suspicion: [-6, 2, 6, 10, 16, 18] },
    { id: 2, name: 'Romantic Poet', trust: [10, 18, 6, 10, 12, 0], suspicion: [-2, 0, 4, 6, 2, 20] },
    { id: 3, name: 'Forgetful',     trust: [6, 10, 12, 24, 10, 8], suspicion: [0, 2, 3, 4, 5, 10] },
  ];

  /* Bribe tiers: gold -> trust pct + suspicion delta adjustment vs table. */
  var BRIBE_TIERS = {
    10: { pct: 50,  suspicionAdj: -1 },
    25: { pct: 100, suspicionAdj: 0 },
    50: { pct: 160, suspicionAdj: 3 },
  };

  function clamp100(v) { return v < 0 ? 0 : (v > 100 ? 100 : v); }
  function lootForLocks(n) {
    var s = 0;
    for (var i = 0; i < n && i < LOCKS.length; i++) s += LOCKS[i].loot;
    return s;
  }
  function keeperOfDayGuest(unixSeconds) {
    var t = (typeof unixSeconds === 'number') ? unixSeconds : Math.floor(Date.now() / 1000);
    return Math.floor(t / 86400) % 4;
  }

  /* ---------------- transcript encode / decode ---------------- */
  var TOKEN_RE = /^(L|F|X|N|T|G|B10|B25|B50)$/;

  function decodeTranscript(str) {
    if (typeof str !== 'string' || str.trim() === '') {
      throw new Error('empty transcript');
    }
    var tokens = str.split(',').map(function (s) { return s.trim(); });
    if (tokens.length > 9) throw new Error('transcript has more than 9 tokens');
    for (var i = 0; i < tokens.length; i++) {
      if (!TOKEN_RE.test(tokens[i])) throw new Error('unknown token: ' + tokens[i]);
      if (tokens[i] === 'G' && i !== tokens.length - 1) {
        throw new Error('G (Grab & Run) is only valid as the final token');
      }
    }
    var moves = tokens.filter(function (t) { return t !== 'G'; });
    if (moves.length > TURNS_PER_RUN) throw new Error('more than 8 move tokens');
    return tokens;
  }

  function encodeTranscript(tokens) {
    // Validate shape (not game legality) and return the canonical string.
    var joined = (tokens || []).join(',');
    return decodeTranscript(joined).join(',');
  }

  function tokenToMove(token) {
    switch (token) {
      case 'L': return { key: 'listen' };
      case 'F': return { key: 'flatter' };
      case 'X': return { key: 'bluff' };
      case 'N': return { key: 'namedrop' };
      case 'T': return { key: 'threaten' };
      case 'B10': return { key: 'bribe', tier: 10 };
      case 'B25': return { key: 'bribe', tier: 25 };
      case 'B50': return { key: 'bribe', tier: 50 };
      case 'G': return { key: 'grab' };
      default: throw new Error('unknown token: ' + token);
    }
  }
  function moveToToken(key, tier) {
    if (key === 'bribe') {
      if (!BRIBE_TIERS[tier]) throw new Error('invalid bribe tier: ' + tier);
      return 'B' + tier;
    }
    if (key === 'grab') return 'G';
    var idx = MOVE_INDEX[key];
    if (idx === undefined) throw new Error('unknown move: ' + key);
    return MOVES[idx].token;
  }

  /* ---------------- run state ---------------- */
  function createRun(keeperId) {
    if (!KEEPERS[keeperId]) throw new Error('invalid keeperId: ' + keeperId);
    return {
      keeperId: keeperId,
      turnsUsed: 0,
      trust: 0,
      suspicion: 0,
      purse: STARTING_PURSE,
      bribesSpent: 0,
      locksOpened: 0,
      counts: { listen: 0, flatter: 0, bribe: 0, bluff: 0, namedrop: 0, threaten: 0 },
      tellBonus: false,
      tokens: [],
      over: false,
      ending: null, // 'grab' | 'fullClear' | 'thrownOut' | 'lastCall'
      bankedLoot: 0,
      score: null,
    };
  }

  function finishRun(state, ending) {
    state.over = true;
    state.ending = ending;
    if (ending === 'grab') {
      state.bankedLoot = lootForLocks(state.locksOpened);
      state.score = Math.max(0, state.bankedLoot - state.bribesSpent);
    } else if (ending === 'fullClear') {
      state.bankedLoot = TOTAL_LOOT;
      var unused = TURNS_PER_RUN - state.turnsUsed;
      state.score = Math.max(0, TOTAL_LOOT - state.bribesSpent +
        FULL_CLEAR_BONUS + UNUSED_TURN_BONUS * unused);
    } else { // thrownOut / lastCall: unbanked loot lost
      state.bankedLoot = 0;
      state.score = 0;
    }
    return state;
  }

  /* Apply one token ('L','F','B25','X','N','T','G') to a run state.
     Mutates and returns { state, event } where event describes what
     happened (for dialogue / animation). Throws Error on an illegal move.
     Order of operations follows ENGINE-SPEC.md exactly:
       Forgetful decay (start of turns 2..8) -> bribe tier pct ->
       repeat decay pct -> tell bonus pct (floor at every step);
       suspicion delta is never decayed, then clamped 0..100.
     Precedence when one move both opens the 3rd lock and pushes
     Suspicion to 100: thrown out wins (fullClear=false, score 0).
     The spec does not state this case; the realm must match this choice.
     Listen never consumes a pending tell bonus and is not itself boosted
     by one; it (re)arms the bonus for the next non-Listen move. */
  function applyToken(state, token) {
    if (state.over) throw new Error('run is already over (' + state.ending + ')');
    if (!TOKEN_RE.test(token)) throw new Error('unknown token: ' + token);
    var keeper = KEEPERS[state.keeperId];
    var move = tokenToMove(token);
    var event = {
      token: token, key: move.key, tier: move.tier || null,
      decayApplied: 0, trustGain: 0, suspicionDelta: 0,
      tellBonusUsed: false, tellBonusArmed: false,
      newLocks: [], ending: null,
    };

    if (move.key === 'grab') {
      if (state.locksOpened < 1) {
        throw new Error('Grab & Run needs at least one open lock');
      }
      state.tokens.push(token);
      finishRun(state, 'grab');
      event.ending = 'grab';
      return { state: state, event: event };
    }

    if (state.turnsUsed >= TURNS_PER_RUN) throw new Error('no turns left');

    // Forgetful: Trust -= 4 at the START of turns 2..8, before the move.
    if (state.keeperId === 3 && state.turnsUsed >= 1) {
      var before = state.trust;
      state.trust = Math.max(0, state.trust - FORGETFUL_DECAY);
      event.decayApplied = before - state.trust;
    }

    var idx = MOVE_INDEX[move.key];
    var baseTrust = keeper.trust[idx];
    var suspicionDelta = keeper.suspicion[idx];
    var t = baseTrust;

    if (move.key === 'bribe') {
      var tier = BRIBE_TIERS[move.tier];
      if (state.purse < move.tier) {
        throw new Error('unaffordable bribe: purse ' + state.purse + ' < ' + move.tier);
      }
      state.purse -= move.tier;
      state.bribesSpent += move.tier;
      t = Math.floor(t * tier.pct / 100);
      suspicionDelta += tier.suspicionAdj;
      if (keeper.suspicion[idx] >= 0 && suspicionDelta < 0) suspicionDelta = 0;
    }

    var useCount = state.counts[move.key]; // 0-based: 0 = first use
    var repeatPct = REPEAT_PCT[Math.min(useCount, REPEAT_PCT.length - 1)];
    t = Math.floor(t * repeatPct / 100);
    event.repeatPct = repeatPct;

    if (move.key === 'listen') {
      // Does not consume (and is not boosted by) a pending tell bonus.
      state.tellBonus = true;
      event.tellBonusArmed = true;
    } else if (state.tellBonus) {
      t = Math.floor(t * TELL_BONUS_PCT / 100);
      state.tellBonus = false;
      event.tellBonusUsed = true;
    }

    state.counts[move.key] += 1;
    state.turnsUsed += 1;
    state.tokens.push(token);
    state.trust = clamp100(state.trust + t);
    state.suspicion = clamp100(state.suspicion + suspicionDelta);
    event.trustGain = t;
    event.suspicionDelta = suspicionDelta;

    while (state.locksOpened < LOCKS.length &&
           state.trust >= LOCKS[state.locksOpened].threshold) {
      event.newLocks.push(state.locksOpened);
      state.locksOpened += 1;
    }

    if (state.suspicion >= 100) {
      finishRun(state, 'thrownOut');
    } else if (state.locksOpened >= LOCKS.length) {
      finishRun(state, 'fullClear');
    }
    // Note: turn 8 ending without grab/full-clear is NOT auto-finished here,
    // because a final G token is still legal (8 moves + G = 9 tokens).
    // replay() and the UI close the run as 'lastCall' when no G follows.
    event.ending = state.ending;
    return { state: state, event: event };
  }

  /* Close a run that used all 8 turns without grabbing / clearing. */
  function closeLastCall(state) {
    if (state.over) return state;
    if (state.turnsUsed < TURNS_PER_RUN) {
      throw new Error('run ended early without Grab, full clear, or thrown out');
    }
    return finishRun(state, 'lastCall');
  }

  function resultOf(state) {
    return {
      score: state.score,
      locksOpened: state.locksOpened,
      fullClear: state.ending === 'fullClear',
      thrownOut: state.ending === 'thrownOut',
      ending: state.ending,
      bribesSpent: state.bribesSpent,
      bankedLoot: state.bankedLoot,
      turnsUsed: state.turnsUsed,
      finalTrust: state.trust,
      finalSuspicion: state.suspicion,
    };
  }

  /* Replay a transcript against a keeper. Returns the spec fields:
     score, locksOpened, fullClear, thrownOut, bribesSpent, turnsUsed,
     finalTrust, finalSuspicion (plus ending/bankedLoot conveniences).
     Throws Error with a plain reason on any invalid transcript. */
  function replay(keeperId, transcript) {
    var tokens = decodeTranscript(transcript);
    var state = createRun(keeperId);
    for (var i = 0; i < tokens.length; i++) {
      // applyToken throws on moves after thrown out / full clear / grab,
      // unaffordable bribes, and G with no lock open.
      applyToken(state, tokens[i]);
    }
    if (!state.over) closeLastCall(state); // throws if it ended early illegally
    return resultOf(state);
  }

  function validateTranscript(keeperId, transcript) {
    try {
      return { ok: true, result: replay(keeperId, transcript) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  /* Score breakdown for the result screen. */
  function scoreBreakdown(state) {
    var unused = TURNS_PER_RUN - state.turnsUsed;
    var bonus = state.ending === 'fullClear'
      ? FULL_CLEAR_BONUS + UNUSED_TURN_BONUS * unused : 0;
    return {
      ending: state.ending,
      bankedLoot: state.bankedLoot,
      unbankedLoot: lootForLocks(state.locksOpened) - state.bankedLoot,
      bribesSpent: state.bribesSpent,
      fullClearBonus: state.ending === 'fullClear' ? FULL_CLEAR_BONUS : 0,
      unusedTurns: state.ending === 'fullClear' ? unused : 0,
      unusedTurnBonus: state.ending === 'fullClear' ? UNUSED_TURN_BONUS * unused : 0,
      bonus: bonus,
      score: state.score,
    };
  }

  return {
    TURNS_PER_RUN: TURNS_PER_RUN,
    STARTING_PURSE: STARTING_PURSE,
    FULL_CLEAR_BONUS: FULL_CLEAR_BONUS,
    UNUSED_TURN_BONUS: UNUSED_TURN_BONUS,
    FORGETFUL_DECAY: FORGETFUL_DECAY,
    REPEAT_PCT: REPEAT_PCT,
    LOCKS: LOCKS,
    TOTAL_LOOT: TOTAL_LOOT,
    MOVES: MOVES,
    KEEPERS: KEEPERS,
    BRIBE_TIERS: BRIBE_TIERS,
    lootForLocks: lootForLocks,
    keeperOfDayGuest: keeperOfDayGuest,
    decodeTranscript: decodeTranscript,
    encodeTranscript: encodeTranscript,
    tokenToMove: tokenToMove,
    moveToToken: moveToToken,
    createRun: createRun,
    applyToken: applyToken,
    closeLastCall: closeLastCall,
    resultOf: resultOf,
    replay: replay,
    validateTranscript: validateTranscript,
    scoreBreakdown: scoreBreakdown,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = BribeEngine;
}
if (typeof window !== 'undefined') {
  window.BribeEngine = BribeEngine;
}
