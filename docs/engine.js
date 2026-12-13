/* Bribe the Keeper — canonical game engine (JS mirror of ENGINE-SPEC.md,
   plus the locked assist design of 2026-12-12).
   Pure integer arithmetic, no randomness, no I/O. Runs in the browser
   (window.BribeEngine) and in Node (module.exports) for tests.
   The Gno realm replays the same transcript with the same tables, so a
   score produced here is exactly the score the realm will record.

   Assists (tokens E/U/S/R/I) never consume a turn; each kind may be used
   at most once per transcript. Guest play may combine kinds; the ranked
   realm enforces at most ONE assist token per ranked transcript and
   requires a matching purchased credit. Every assist carries a score
   penalty subtracted in every ending (score floored at 0):
     E extra     +1 Move        50000 ugnot, -150 (turn limit 8 -> 9)
     U undo      Undo           30000 ugnot, -100 (rewind last move;
                                  also the only assist legal immediately
                                  after being thrown out — a rescue)
     S scout     Scout          20000 ugnot, -50  (info only, scouted)
     R round     Round for house 20000 ugnot, -50 (+7 Trust / -10 Suspicion;
                                  +8 tied the Paranoid pure best in the
                                  balance sim, so the amount was tuned to
                                  +7 — see qa/sim.mjs runAssists gate)
     I insurance Insurance      40000 ugnot, -100 (thrown out banks half
                                  the open loot, floored)
   Prices are real GNOT paid into the prize pool on-chain (BuyAssist);
   penalties are gold score points. The two never mix. */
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

  /* Assists: priceUgnot is the on-chain BuyAssist price (feeds the pool);
     penalty is gold score points subtracted in every ending. */
  var ASSISTS = {
    extra:     { token: 'E', kind: 'extra',     name: '+1 Move',
                 priceUgnot: 50000, penalty: 150,
                 description: 'Turn limit 8 -> 9.' },
    undo:      { token: 'U', kind: 'undo',      name: 'Undo',
                 priceUgnot: 30000, penalty: 100,
                 description: 'Rewind to before your last move. Also rescues a thrown-out run.' },
    scout:     { token: 'S', kind: 'scout',     name: 'Scout',
                 priceUgnot: 20000, penalty: 50,
                 description: 'Reveal what every move would do next.' },
    round:     { token: 'R', kind: 'round',     name: 'Round for the house',
                 priceUgnot: 20000, penalty: 50, trustGain: 7, suspicionDelta: -10,
                 description: '+7 Trust, -10 Suspicion. May open locks or full-clear.' },
    insurance: { token: 'I', kind: 'insurance', name: 'Insurance',
                 priceUgnot: 40000, penalty: 100,
                 description: 'If thrown out, bank half the open loot (floored).' },
  };
  var ASSIST_BY_TOKEN = {};
  Object.keys(ASSISTS).forEach(function (kind) {
    ASSIST_BY_TOKEN[ASSISTS[kind].token] = ASSISTS[kind];
  });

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
  function isAssistToken(token) { return !!ASSIST_BY_TOKEN[token]; }

  /* ---------------- transcript encode / decode ---------------- */
  var TOKEN_RE = /^(L|F|X|N|T|G|E|U|S|R|I|B10|B25|B50)$/;

  /* Shape validation only (game legality is applyToken's job), but the
     token budget is assist-aware: raw move tokens <= turn limit (8, or 9
     with E) plus one extra raw move when U is present (the undone move
     stays in the transcript), plus <= 5 distinct assist tokens, plus an
     optional final G. So the absolute maximum is 10 moves + 5 assists
     + G = 16 tokens. */
  function decodeTranscript(str) {
    if (typeof str !== 'string' || str.trim() === '') {
      throw new Error('empty transcript');
    }
    var tokens = str.split(',').map(function (s) { return s.trim(); });
    var i, tok;
    for (i = 0; i < tokens.length; i++) {
      tok = tokens[i];
      if (tok === '') throw new Error('empty token');
      if (!TOKEN_RE.test(tok)) throw new Error('unknown token: ' + tok);
      if (tok === 'G' && i !== tokens.length - 1) {
        throw new Error('G not final token (Grab & Run is only valid as the final token)');
      }
    }
    var assistKinds = {};
    var assistCount = 0;
    var moveCount = 0;
    var hasGrab = false;
    for (i = 0; i < tokens.length; i++) {
      tok = tokens[i];
      if (tok === 'G') { hasGrab = true; continue; }
      if (isAssistToken(tok)) {
        var kind = ASSIST_BY_TOKEN[tok].kind;
        if (assistKinds[kind]) throw new Error('assist already used: ' + kind);
        assistKinds[kind] = true;
        assistCount++;
      } else {
        moveCount++;
      }
    }
    var limit = assistKinds.extra ? TURNS_PER_RUN + 1 : TURNS_PER_RUN;
    var maxMoves = limit + (assistKinds.undo ? 1 : 0);
    var maxTokens = maxMoves + assistCount + (hasGrab ? 1 : 0);
    if (hasGrab && tokens.length > maxTokens) {
      throw new Error('more than ' + maxTokens + ' tokens');
    }
    if (moveCount > maxMoves) {
      throw new Error('more than ' + limit + ' move tokens');
    }
    if (tokens.length > maxTokens) {
      throw new Error('more than ' + maxTokens + ' tokens');
    }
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
      default:
        if (isAssistToken(token)) {
          var a = ASSIST_BY_TOKEN[token];
          return { key: a.kind, kind: a.kind, assist: true };
        }
        throw new Error('unknown token: ' + token);
    }
  }
  function moveToToken(key, tier) {
    if (key === 'bribe') {
      if (!BRIBE_TIERS[tier]) throw new Error('invalid bribe tier: ' + tier);
      return 'B' + tier;
    }
    if (key === 'grab') return 'G';
    if (ASSISTS[key]) return ASSISTS[key].token;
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
      turnLimit: TURNS_PER_RUN, // 9 after the extra (E) assist
      trust: 0,
      suspicion: 0,
      purse: STARTING_PURSE,
      bribesSpent: 0,
      locksOpened: 0,
      counts: { listen: 0, flatter: 0, bribe: 0, bluff: 0, namedrop: 0, threaten: 0 },
      tellBonus: false,
      assistsUsed: [],    // assist kinds, in order of use
      assistPenalty: 0,   // gold points subtracted in every ending
      insured: false,     // insurance (I) armed
      scouted: false,     // scout (S) used
      tokens: [],
      over: false,
      ending: null, // 'grab' | 'fullClear' | 'thrownOut' | 'lastCall'
      bankedLoot: 0,
      score: null,
      _snapshot: null, // state before the last move (for Undo)
    };
  }

  function snapshotOf(state) {
    return {
      turnsUsed: state.turnsUsed,
      trust: state.trust,
      suspicion: state.suspicion,
      purse: state.purse,
      bribesSpent: state.bribesSpent,
      locksOpened: state.locksOpened,
      counts: {
        listen: state.counts.listen, flatter: state.counts.flatter,
        bribe: state.counts.bribe, bluff: state.counts.bluff,
        namedrop: state.counts.namedrop, threaten: state.counts.threaten,
      },
      tellBonus: state.tellBonus,
    };
  }

  function cloneRun(state) {
    var c = createRun(state.keeperId);
    c.turnsUsed = state.turnsUsed;
    c.turnLimit = state.turnLimit;
    c.trust = state.trust;
    c.suspicion = state.suspicion;
    c.purse = state.purse;
    c.bribesSpent = state.bribesSpent;
    c.locksOpened = state.locksOpened;
    c.counts = snapshotOf(state).counts;
    c.tellBonus = state.tellBonus;
    c.assistsUsed = state.assistsUsed.slice();
    c.assistPenalty = state.assistPenalty;
    c.insured = state.insured;
    c.scouted = state.scouted;
    c.tokens = state.tokens.slice();
    c.over = state.over;
    c.ending = state.ending;
    c.bankedLoot = state.bankedLoot;
    c.score = state.score;
    c._snapshot = state._snapshot ? {
      turnsUsed: state._snapshot.turnsUsed,
      trust: state._snapshot.trust,
      suspicion: state._snapshot.suspicion,
      purse: state._snapshot.purse,
      bribesSpent: state._snapshot.bribesSpent,
      locksOpened: state._snapshot.locksOpened,
      counts: {
        listen: state._snapshot.counts.listen, flatter: state._snapshot.counts.flatter,
        bribe: state._snapshot.counts.bribe, bluff: state._snapshot.counts.bluff,
        namedrop: state._snapshot.counts.namedrop, threaten: state._snapshot.counts.threaten,
      },
      tellBonus: state._snapshot.tellBonus,
    } : null;
    return c;
  }

  function finishRun(state, ending) {
    state.over = true;
    state.ending = ending;
    if (ending === 'grab') {
      state.bankedLoot = lootForLocks(state.locksOpened);
      state.score = Math.max(0,
        state.bankedLoot - state.bribesSpent - state.assistPenalty);
    } else if (ending === 'fullClear') {
      state.bankedLoot = TOTAL_LOOT;
      var unused = state.turnLimit - state.turnsUsed;
      state.score = Math.max(0, TOTAL_LOOT - state.bribesSpent +
        FULL_CLEAR_BONUS + UNUSED_TURN_BONUS * unused - state.assistPenalty);
    } else if (ending === 'thrownOut' && state.insured) {
      // Insurance: bank half the open loot (floored). Still thrown out,
      // never a full clear, even if the 3rd lock opened on the same move.
      state.bankedLoot = Math.floor(lootForLocks(state.locksOpened) / 2);
      state.score = Math.max(0,
        state.bankedLoot - state.bribesSpent - state.assistPenalty);
    } else { // thrownOut uninsured / lastCall: unbanked loot lost
      state.bankedLoot = 0;
      state.score = Math.max(0, 0 - state.bribesSpent - state.assistPenalty);
    }
    return state;
  }

  function endingLabel(ending) {
    return ending === 'fullClear' ? 'full clear'
      : ending === 'thrownOut' ? 'thrown out'
      : ending === 'lastCall' ? 'last call'
      : ending; // 'grab'
  }

  /* Apply one assist token. Assists never consume a turn and each kind
     may be used at most once. E/S/R/I are legal only before the run ends
     (a run that has used its last turn but not yet grabbed / closed as
     last call has not ended, so e.g. E after move 8 grants move 9 and
     R after the final move can still full-clear with 0 unused turns).
     U is legal any time a move exists to rewind — including immediately
     after thrownOut (rescue) and after the final move — but never after
     grab / fullClear / lastCall. Undo restores the snapshot taken before
     the last move (trust/suspicion/purse/bribes/counts/tell/turns/locks);
     assist penalties and used-flags always persist, as do turnLimit,
     insured and scouted (so a Round played after the undone move loses
     its Trust/Suspicion effect but stays used and paid for). */
  function applyAssist(state, token, event) {
    var assist = ASSIST_BY_TOKEN[token];
    var kind = assist.kind;
    event.assist = kind;
    event.assistPenalty = assist.penalty;
    if (state.assistsUsed.indexOf(kind) !== -1) {
      throw new Error('assist already used: ' + kind);
    }
    if (state.over && !(kind === 'undo' && state.ending === 'thrownOut')) {
      throw new Error((kind === 'undo' ? 'undo' : 'assist') +
        ' after ' + endingLabel(state.ending));
    }

    if (kind === 'undo') {
      if (!state._snapshot || state.turnsUsed < 1) {
        throw new Error('undo with no moves to undo');
      }
      var snap = state._snapshot;
      state.turnsUsed = snap.turnsUsed;
      state.trust = snap.trust;
      state.suspicion = snap.suspicion;
      state.purse = snap.purse;
      state.bribesSpent = snap.bribesSpent;
      state.locksOpened = snap.locksOpened;
      state.counts = {
        listen: snap.counts.listen, flatter: snap.counts.flatter,
        bribe: snap.counts.bribe, bluff: snap.counts.bluff,
        namedrop: snap.counts.namedrop, threaten: snap.counts.threaten,
      };
      state.tellBonus = snap.tellBonus;
      state._snapshot = null;
      state.over = false;
      state.ending = null;
      state.bankedLoot = 0;
      state.score = null;
      event.undone = true;
    } else if (kind === 'extra') {
      state.turnLimit = TURNS_PER_RUN + 1;
    } else if (kind === 'scout') {
      state.scouted = true;
    } else if (kind === 'insurance') {
      state.insured = true;
    } else if (kind === 'round') {
      // Suspicion first (clamped), then Trust (clamped). Does not
      // consume or arm the tell bonus, and is not repeat-decayed.
      state.suspicion = clamp100(state.suspicion + assist.suspicionDelta);
      state.trust = clamp100(state.trust + assist.trustGain);
      event.trustGain = assist.trustGain;
      event.suspicionDelta = assist.suspicionDelta;
      while (state.locksOpened < LOCKS.length &&
             state.trust >= LOCKS[state.locksOpened].threshold) {
        event.newLocks.push(state.locksOpened);
        state.locksOpened += 1;
      }
    }

    state.assistsUsed.push(kind);
    state.assistPenalty += assist.penalty;
    state.tokens.push(token);

    if (kind === 'round' && state.locksOpened >= LOCKS.length) {
      finishRun(state, 'fullClear');
    }
    event.ending = state.ending;
    return { state: state, event: event };
  }

  /* Apply one token ('L','F','B25','X','N','T','G', assists 'E','U','S',
     'R','I') to a run state. Mutates and returns { state, event } where
     event describes what happened (for dialogue / animation). Throws
     Error on an illegal move.
     Order of operations follows ENGINE-SPEC.md exactly:
       Forgetful decay (start of turns 2..turnLimit) -> bribe tier pct ->
       repeat decay pct -> tell bonus pct (floor at every step);
       suspicion delta is never decayed, then clamped 0..100.
     Precedence when one move both opens the 3rd lock and pushes
     Suspicion to 100: thrown out wins (fullClear=false; insurance, if
     armed, still banks half the open loot).
     Listen never consumes a pending tell bonus and is not itself boosted
     by one; it (re)arms the bonus for the next non-Listen move. */
  function applyToken(state, token) {
    if (!TOKEN_RE.test(token)) throw new Error('unknown token: ' + token);
    var keeper = KEEPERS[state.keeperId];
    var move = tokenToMove(token);
    var event = {
      token: token, key: move.key, tier: move.tier || null,
      decayApplied: 0, trustGain: 0, suspicionDelta: 0,
      tellBonusUsed: false, tellBonusArmed: false,
      assist: null, assistPenalty: 0,
      newLocks: [], ending: null,
    };

    if (move.assist) return applyAssist(state, token, event);

    if (state.over) {
      throw new Error((move.key === 'grab' ? 'grab' : 'move') +
        ' after ' + endingLabel(state.ending));
    }

    if (move.key === 'grab') {
      if (state.locksOpened < 1) {
        throw new Error('grab with no lock open (Grab & Run needs at least one open lock)');
      }
      state.tokens.push(token);
      finishRun(state, 'grab');
      event.ending = 'grab';
      return { state: state, event: event };
    }

    if (state.turnsUsed >= state.turnLimit) throw new Error('no turns left');

    if (move.key === 'bribe' && state.purse < move.tier) {
      throw new Error('unaffordable bribe: purse ' + state.purse + ' < ' + move.tier);
    }

    // Snapshot for Undo: the state before this move, decay included in
    // the move (undoing restores pre-decay Trust).
    var snap = snapshotOf(state);

    // Forgetful: Trust -= 4 at the START of turns 2..turnLimit.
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

    state._snapshot = snap;

    if (state.suspicion >= 100) {
      finishRun(state, 'thrownOut');
    } else if (state.locksOpened >= LOCKS.length) {
      finishRun(state, 'fullClear');
    }
    // Note: using the last turn without grab/full-clear is NOT
    // auto-finished here, because a final G (or an assist, e.g. E/R/U)
    // is still legal. replay() and the UI close the run as 'lastCall'
    // when nothing follows.
    event.ending = state.ending;
    return { state: state, event: event };
  }

  /* Close a run that used all its turns without grabbing / clearing. */
  function closeLastCall(state) {
    if (state.over) return state;
    if (state.turnsUsed < state.turnLimit) {
      throw new Error('transcript ends early without grab, full clear, or thrown out');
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
      turnLimit: state.turnLimit,
      finalTrust: state.trust,
      finalSuspicion: state.suspicion,
      assistsUsed: state.assistsUsed.slice(),
      assistPenalty: state.assistPenalty,
      insured: state.insured,
      scouted: state.scouted,
    };
  }

  /* Replay a transcript against a keeper. Returns the spec fields:
     score, locksOpened, fullClear, thrownOut, bribesSpent, turnsUsed,
     finalTrust, finalSuspicion (plus ending/bankedLoot/assist fields).
     Throws Error with a plain reason on any invalid transcript. */
  function replay(keeperId, transcript) {
    var tokens = decodeTranscript(transcript);
    var state = createRun(keeperId);
    for (var i = 0; i < tokens.length; i++) {
      // applyToken throws on illegal tokens after an ending (Undo after
      // thrownOut excepted), unaffordable bribes, duplicate assists,
      // and G with no lock open.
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
    var unused = state.turnLimit - state.turnsUsed;
    var bonus = state.ending === 'fullClear'
      ? FULL_CLEAR_BONUS + UNUSED_TURN_BONUS * unused : 0;
    return {
      ending: state.ending,
      bankedLoot: state.bankedLoot,
      unbankedLoot: lootForLocks(state.locksOpened) - state.bankedLoot,
      bribesSpent: state.bribesSpent,
      assistPenalty: state.assistPenalty,
      assistsUsed: state.assistsUsed.slice(),
      insured: state.insured,
      fullClearBonus: state.ending === 'fullClear' ? FULL_CLEAR_BONUS : 0,
      unusedTurns: state.ending === 'fullClear' ? unused : 0,
      unusedTurnBonus: state.ending === 'fullClear' ? UNUSED_TURN_BONUS * unused : 0,
      bonus: bonus,
      score: state.score,
    };
  }

  /* Scout preview: what each move would do from this state, without
     mutating it. Returns one entry per move token (L,F,B10,B25,B50,X,N,T)
     plus G when a lock is open:
       { token, key, tier, trustGain, trustDelta (net, incl. Forgetful
         decay), decayApplied, suspicionDelta, trustAfter, suspicionAfter,
         locksOpened, newLocks, ending, score (if the move ends the run,
         else null), error (string if the move is illegal here) } */
  function previewMoves(state) {
    var tokens = ['L', 'F', 'B10', 'B25', 'B50', 'X', 'N', 'T'];
    if (state.locksOpened >= 1 && !state.over) tokens.push('G');
    return tokens.map(function (token) {
      var move = tokenToMove(token);
      var entry = {
        token: token, key: move.key, tier: move.tier || null,
        trustGain: 0, trustDelta: 0, decayApplied: 0, suspicionDelta: 0,
        trustAfter: state.trust, suspicionAfter: state.suspicion,
        locksOpened: state.locksOpened, newLocks: [],
        ending: null, score: null, error: null,
      };
      try {
        var clone = cloneRun(state);
        var res = applyToken(clone, token);
        entry.trustGain = res.event.trustGain;
        entry.trustDelta = clone.trust - state.trust;
        entry.decayApplied = res.event.decayApplied;
        entry.suspicionDelta = res.event.suspicionDelta;
        entry.trustAfter = clone.trust;
        entry.suspicionAfter = clone.suspicion;
        entry.locksOpened = clone.locksOpened;
        entry.newLocks = res.event.newLocks.slice();
        entry.ending = clone.ending;
        entry.score = clone.over ? clone.score : null;
      } catch (e) {
        entry.error = e.message;
      }
      return entry;
    });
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
    ASSISTS: ASSISTS,
    ASSIST_BY_TOKEN: ASSIST_BY_TOKEN,
    isAssistToken: isAssistToken,
    lootForLocks: lootForLocks,
    keeperOfDayGuest: keeperOfDayGuest,
    decodeTranscript: decodeTranscript,
    encodeTranscript: encodeTranscript,
    tokenToMove: tokenToMove,
    moveToToken: moveToToken,
    createRun: createRun,
    cloneRun: cloneRun,
    applyToken: applyToken,
    closeLastCall: closeLastCall,
    resultOf: resultOf,
    replay: replay,
    validateTranscript: validateTranscript,
    scoreBreakdown: scoreBreakdown,
    previewMoves: previewMoves,
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = BribeEngine;
}
if (typeof window !== 'undefined') {
  window.BribeEngine = BribeEngine;
}
