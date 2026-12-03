/**
 * Texas Hold'em 7-card Hand Evaluator
 * Evaluates best 5-card hand from 5..7 cards with exact tie-breaking.
 * Card format: { rank: 2..14 (14=Ace), suit: 's'|'h'|'d'|'c' }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PokerEvaluator = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  const SUITS = ['s', 'h', 'd', 'c'];
  const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
    9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };

  const HAND_NAMES = {
    0: 'Mậu thầu (High Card)',
    1: 'Một đôi (One Pair)',
    2: 'Hai đôi (Two Pair)',
    3: 'Sám cô (Three of a Kind)',
    4: 'Sảnh (Straight)',
    5: 'Thùng (Flush)',
    6: 'Cù lũ (Full House)',
    7: 'Tứ quý (Four of a Kind)',
    8: 'Thùng phá sảnh (Straight Flush)',
    9: 'Sảnh rồng (Royal Flush)'
  };

  function cardId(card) {
    return `${card.rank}${card.suit}`;
  }

  function formatRank(r) {
    return RANK_LABELS[r] || String(r);
  }

  function createDeck() {
    const deck = [];
    for (const suit of SUITS) {
      for (let rank = 2; rank <= 14; rank++) {
        deck.push({ rank, suit });
      }
    }
    return deck;
  }

  function shuffleDeck(deck) {
    const arr = deck.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  /**
   * Encode category + tie-breaker ranks (base 15) into a comparable integer.
   * ranks array length <= 5, each in 0..14.
   */
  function encodeScore(category, ranks) {
    let score = category;
    for (let i = 0; i < 5; i++) {
      score = score * 15 + (ranks[i] || 0);
    }
    return score;
  }

  /**
   * Evaluate exactly 5 cards.
   */
  function evaluate5(cards) {
    const sorted = cards.slice().sort((a, b) => b.rank - a.rank);
    const ranks = sorted.map(c => c.rank);
    const isFlush = sorted.every(c => c.suit === sorted[0].suit);

    // Count occurrences of each rank
    const counts = new Map();
    for (const r of ranks) {
      counts.set(r, (counts.get(r) || 0) + 1);
    }

    // Check straight (all 5 ranks distinct)
    let isStraight = false;
    let straightHigh = 0;
    if (counts.size === 5) {
      if (ranks[0] - ranks[4] === 4) {
        isStraight = true;
        straightHigh = ranks[0];
      } else if (
        ranks[0] === 14 &&
        ranks[1] === 5 &&
        ranks[2] === 4 &&
        ranks[3] === 3 &&
        ranks[4] === 2
      ) {
        // Wheel straight A-2-3-4-5
        isStraight = true;
        straightHigh = 5;
      }
    }

    // Group entries sorted by count desc, then rank desc
    const groups = Array.from(counts.entries()).sort((a, b) => {
      if (b[1] !== a[1]) return b[1] - a[1];
      return b[0] - a[0];
    });

    let category = 0;
    let tieBreakers = [];
    let detail = '';

    if (isFlush && isStraight) {
      if (straightHigh === 14) {
        category = 9;
        tieBreakers = [14];
        detail = 'Sảnh rồng (Royal Flush)';
      } else {
        category = 8;
        tieBreakers = [straightHigh];
        detail = `Thùng phá sảnh tới ${formatRank(straightHigh)}`;
      }
    } else if (groups[0][1] === 4) {
      category = 7;
      tieBreakers = [groups[0][0], groups[1][0]];
      detail = `Tứ quý ${formatRank(groups[0][0])}`;
    } else if (groups[0][1] === 3 && groups[1][1] === 2) {
      category = 6;
      tieBreakers = [groups[0][0], groups[1][0]];
      detail = `Cù lũ ${formatRank(groups[0][0])} & ${formatRank(groups[1][0])}`;
    } else if (isFlush) {
      category = 5;
      tieBreakers = ranks;
      detail = `Thùng ${formatRank(ranks[0])} cao`;
    } else if (isStraight) {
      category = 4;
      tieBreakers = [straightHigh];
      detail = `Sảnh tới ${formatRank(straightHigh)}`;
    } else if (groups[0][1] === 3) {
      category = 3;
      tieBreakers = [groups[0][0], groups[1][0], groups[2][0]];
      detail = `Sám cô ${formatRank(groups[0][0])}`;
    } else if (groups[0][1] === 2 && groups[1][1] === 2) {
      category = 2;
      tieBreakers = [groups[0][0], groups[1][0], groups[2][0]];
      detail = `Hai đôi ${formatRank(groups[0][0])} & ${formatRank(groups[1][0])}`;
    } else if (groups[0][1] === 2) {
      category = 1;
      tieBreakers = [groups[0][0], groups[1][0], groups[2][0], groups[3][0]];
      detail = `Đôi ${formatRank(groups[0][0])}`;
    } else {
      category = 0;
      tieBreakers = ranks;
      detail = `Mậu thầu ${formatRank(ranks[0])}`;
    }

    return {
      category,
      name: HAND_NAMES[category],
      detail,
      score: encodeScore(category, tieBreakers),
      tieBreakers,
      bestCards: sorted
    };
  }

  /**
   * Evaluate best 5-card hand from 5, 6, or 7 cards.
   * Also supports 2..4 cards (for live pre-flop / partial display).
   */
  function evaluateBestHand(cards) {
    if (!cards || cards.length === 0) return null;

    if (cards.length < 5) {
      // Partial evaluation (2..4 cards, e.g. Pre-Flop)
      const sorted = cards.slice().sort((a, b) => b.rank - a.rank);
      const counts = new Map();
      for (const c of sorted) counts.set(c.rank, (counts.get(c.rank) || 0) + 1);
      const groups = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
      if (groups[0][1] === 2) {
        return {
          category: 1,
          name: HAND_NAMES[1],
          detail: `Đôi ${formatRank(groups[0][0])}`,
          score: encodeScore(1, [groups[0][0]]),
          tieBreakers: [groups[0][0]],
          bestCards: sorted
        };
      }
      return {
        category: 0,
        name: HAND_NAMES[0],
        detail: `Bài cao ${formatRank(sorted[0].rank)}`,
        score: encodeScore(0, sorted.map(c => c.rank)),
        tieBreakers: sorted.map(c => c.rank),
        bestCards: sorted
      };
    }

    if (cards.length === 5) {
      return evaluate5(cards);
    }

    // Generate all C(n, 5) combinations (n=6 -> 6, n=7 -> 21)
    let best = null;
    const n = cards.length;
    for (let a = 0; a < n - 4; a++) {
      for (let b = a + 1; b < n - 3; b++) {
        for (let c = b + 1; c < n - 2; c++) {
          for (let d = c + 1; d < n - 1; d++) {
            for (let e = d + 1; e < n; e++) {
              const res = evaluate5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
              if (!best || res.score > best.score) {
                best = res;
              }
            }
          }
        }
      }
    }
    return best;
  }

  return {
    SUITS,
    SUIT_SYMBOLS,
    RANK_LABELS,
    HAND_NAMES,
    cardId,
    formatRank,
    createDeck,
    shuffleDeck,
    evaluate5,
    evaluateBestHand
  };
});
