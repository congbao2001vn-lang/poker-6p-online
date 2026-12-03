/**
 * Poker AI for 3 distinct bot personalities:
 * - tight: Minh (Chắc tay) - plays premium hands, folds junk, value bets strong hands
 * - aggressive: Linh (Hổ báo) - raises frequently, bluffs occasionally, applies pressure
 * - loose: Khánh (Lì đòn) - calls wider range, chases draws, hard to push off hands
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const evaluator = require('./evaluator');
    module.exports = factory(evaluator);
  } else {
    root.PokerAI = factory(root.PokerEvaluator);
  }
})(typeof self !== 'undefined' ? self : this, function (Evaluator) {
  const PROFILES = {
    tight: {
      vpipBias: -0.10,
      aggression: 0.55,
      bluffRate: 0.08,
      callTolerance: 0.85
    },
    aggressive: {
      vpipBias: 0.06,
      aggression: 0.82,
      bluffRate: 0.24,
      callTolerance: 1.05
    },
    loose: {
      vpipBias: 0.14,
      aggression: 0.42,
      bluffRate: 0.12,
      callTolerance: 1.28
    },
    balanced: {
      vpipBias: 0.0,
      aggression: 0.6,
      bluffRate: 0.14,
      callTolerance: 1.0
    }
  };

  /**
   * Estimate Pre-Flop hand strength on [0, 1] using Chen-inspired heuristics.
   */
  function preflopStrength(cards) {
    if (!cards || cards.length < 2) return 0.3;
    const [c1, c2] = cards[0].rank >= cards[1].rank ? cards : [cards[1], cards[0]];
    const high = c1.rank;
    const low = c2.rank;
    const suited = c1.suit === c2.suit;
    const gap = high - low;

    // Base score from high card
    let score = 0;
    if (high === 14) score = 10;
    else if (high === 13) score = 8;
    else if (high === 12) score = 7;
    else if (high === 11) score = 6;
    else score = high / 2;

    if (high === low) {
      // Pocket pair
      score = Math.max(5, score * 2);
    } else {
      if (suited) score += 2;
      if (gap === 1) score += 0.5;
      else if (gap === 2) score -= 1;
      else if (gap === 3) score -= 2;
      else if (gap === 4) score -= 4;
      else score -= 5;

      if (gap <= 2 && high < 12) score += 1;
    }

    // Normalize roughly from [-2, 20] -> [0.05, 0.99]
    const norm = (score + 2) / 22;
    return Math.max(0.05, Math.min(0.99, norm));
  }

  /**
   * Estimate Post-Flop hand strength on [0, 1], factoring in made hand + flush/straight draws.
   */
  function postflopStrength(holeCards, communityCards) {
    const all = [...holeCards, ...communityCards];
    const evalRes = Evaluator.evaluateBestHand(all);
    const cat = evalRes.category;

    // Map hand category to base strength
    const baseByCategory = {
      0: 0.18 + (Math.max(holeCards[0].rank, holeCards[1].rank) / 14) * 0.14, // High card
      1: 0.44 + (evalRes.tieBreakers[0] / 14) * 0.18, // One pair
      2: 0.68 + (evalRes.tieBreakers[0] / 14) * 0.10, // Two pair
      3: 0.80 + (evalRes.tieBreakers[0] / 14) * 0.08, // Trips
      4: 0.88, // Straight
      5: 0.91, // Flush
      6: 0.95, // Full house
      7: 0.98, // Quads
      8: 0.99, // Straight flush
      9: 1.00  // Royal flush
    };

    let strength = baseByCategory[cat] || 0.2;

    // Check if hole cards actually contribute to a pair/two pair (avoid overvaluing board pair)
    if (cat === 1 && communityCards.length >= 3) {
      const boardCounts = new Map();
      for (const c of communityCards) boardCounts.set(c.rank, (boardCounts.get(c.rank) || 0) + 1);
      const pairRank = evalRes.tieBreakers[0];
      if ((boardCounts.get(pairRank) || 0) >= 2) {
        // Pair is entirely on the board -> weaker
        strength -= 0.16;
      }
    }

    // Add draw equity on Flop / Turn
    if (communityCards.length < 5 && cat < 4) {
      const suitCounts = {};
      for (const c of all) suitCounts[c.suit] = (suitCounts[c.suit] || 0) + 1;
      const hasFlushDraw = Object.values(suitCounts).some(cnt => cnt === 4);
      if (hasFlushDraw) strength += 0.14;

      // Open-ended straight draw check
      const uniqueRanks = Array.from(new Set(all.map(c => c.rank))).sort((a, b) => a - b);
      let consec = 1;
      let maxConsec = 1;
      for (let i = 1; i < uniqueRanks.length; i++) {
        if (uniqueRanks[i] === uniqueRanks[i - 1] + 1) {
          consec++;
          maxConsec = Math.max(maxConsec, consec);
        } else {
          consec = 1;
        }
      }
      if (maxConsec === 4) strength += 0.11;
    }

    return Math.max(0.05, Math.min(0.99, strength));
  }

  /**
   * Choose an action for a bot given the current PokerGame instance.
   */
  function decideAction(game, playerIndex) {
    const p = game.players[playerIndex];
    const legal = game.getLegalActions(playerIndex);
    if (!legal) return { type: 'fold' };

    const profile = PROFILES[p.style] || PROFILES.balanced;
    const rawStrength = game.communityCards.length === 0
      ? preflopStrength(p.cards)
      : postflopStrength(p.cards, game.communityCards);

    // Slight randomness so bots feel human and unpredictable
    const jitter = (Math.random() - 0.5) * 0.10;
    const strength = Math.max(0.02, Math.min(0.99, rawStrength + profile.vpipBias + jitter));

    const pot = Math.max(game.bigBlind, legal.pot);
    const potOdds = legal.callAmount > 0 ? legal.callAmount / (pot + legal.callAmount) : 0;
    const stackRatio = legal.callAmount / Math.max(1, p.chips);

    // Helper to compute a realistic bet/raise size
    function pickRaiseAmount(factor) {
      const target = Math.round((game.currentBet === 0 ? pot * factor : game.currentBet + pot * factor) / 5) * 5;
      const clamped = Math.max(legal.minBetTo, Math.min(legal.maxBetTo, target));
      // If committing >75% of remaining stack, just jam all-in
      if (clamped - p.bet >= p.chips * 0.75) {
        return legal.maxBetTo;
      }
      return clamped;
    }

    // Case 1: Free to Check
    if (legal.canCheck) {
      if (legal.canRaise && strength > 0.66 && Math.random() < profile.aggression) {
        const factor = strength > 0.85 ? 0.75 : 0.5;
        return { type: legal.isBet ? 'bet' : 'raise', amount: pickRaiseAmount(factor) };
      }
      // Occasional bluff bet
      if (legal.canRaise && strength < 0.35 && Math.random() < profile.bluffRate) {
        return { type: legal.isBet ? 'bet' : 'raise', amount: pickRaiseAmount(0.45) };
      }
      return { type: 'check' };
    }

    // Case 2: Facing a bet/raise (must Call, Raise, or Fold)
    // Monster hand -> Raise or slow-play call
    if (strength >= 0.82 && legal.canRaise) {
      if (Math.random() < profile.aggression + 0.15) {
        return { type: 'raise', amount: pickRaiseAmount(0.8) };
      }
      return { type: 'call' };
    }

    // Strong hand -> Raise sometimes, otherwise Call
    if (strength >= 0.62) {
      if (legal.canRaise && Math.random() < profile.aggression * 0.55 && stackRatio < 0.45) {
        return { type: 'raise', amount: pickRaiseAmount(0.6) };
      }
      return { type: 'call' };
    }

    // Medium hand -> compare against pot odds & personality tolerance
    const effectiveThreshold = potOdds / profile.callTolerance;
    if (strength >= effectiveThreshold + 0.14) {
      // Avoid calling huge all-in with weak-medium hand
      if (stackRatio > 0.55 && strength < 0.54) {
        return { type: 'fold' };
      }
      return { type: 'call' };
    }

    // Occasional bluff re-raise if bet isn't huge
    if (legal.canRaise && stackRatio < 0.25 && Math.random() < profile.bluffRate * 0.5) {
      return { type: 'raise', amount: pickRaiseAmount(0.65) };
    }

    // Cheap call (e.g., completing SB or tiny bet)
    if (legal.callAmount <= game.bigBlind && strength > 0.28) {
      return { type: 'call' };
    }

    return { type: 'fold' };
  }

  return {
    PROFILES,
    preflopStrength,
    postflopStrength,
    decideAction
  };
});
