/**
 * Texas Hold'em No-Limit Poker Engine (4 Players)
 * Handles blinds, betting rounds, min-raise, all-in, side pots, split pots, and showdown.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const evaluator = require('./evaluator');
    module.exports = factory(evaluator);
  } else {
    root.PokerEngine = factory(root.PokerEvaluator);
  }
})(typeof self !== 'undefined' ? self : this, function (Evaluator) {
  const STAGES = {
    IDLE: 'idle',
    PREFLOP: 'preflop',
    FLOP: 'flop',
    TURN: 'turn',
    RIVER: 'river',
    SHOWDOWN: 'showdown',
    GAME_OVER: 'game_over'
  };

  const STAGE_LABELS = {
    idle: 'Chờ bắt đầu',
    preflop: 'Pre-Flop',
    flop: 'Flop',
    turn: 'Turn',
    river: 'River',
    showdown: 'Lật bài (Showdown)',
    game_over: 'Kết thúc giải đấu'
  };

  class PokerGame {
    constructor(options = {}) {
      this.smallBlind = options.smallBlind || 10;
      this.bigBlind = options.bigBlind || 20;
      this.startingChips = options.startingChips || 1000;
      this.mode = options.mode || 'bots'; // 'bots' | 'passplay'

      const defaultPlayers = options.players || [
        { id: 0, name: 'Bạn', isBot: false, style: 'human', avatar: '😎' },
        { id: 1, name: 'Minh (Chắc tay)', isBot: true, style: 'tight', avatar: '🦊' },
        { id: 2, name: 'Linh (Hổ báo)', isBot: true, style: 'aggressive', avatar: '🦁' },
        { id: 3, name: 'Khánh (Lì đòn)', isBot: true, style: 'loose', avatar: '🐼' }
      ];

      this.players = defaultPlayers.map((p, idx) => ({
        id: idx,
        name: p.name,
        isBot: this.mode === 'passplay' ? false : Boolean(p.isBot),
        style: p.style || 'balanced',
        avatar: p.avatar || '🃏',
        chips: this.startingChips,
        cards: [],
        bet: 0,
        totalContribution: 0,
        folded: false,
        allIn: false,
        out: false,
        hasActed: false,
        lastAction: '',
        handResult: null
      }));

      this.deck = [];
      this.communityCards = [];
      this.stage = STAGES.IDLE;
      this.handNumber = 0;
      this.dealerIndex = -1;
      this.sbIndex = -1;
      this.bbIndex = -1;
      this.currentTurn = -1;
      this.currentBet = 0;
      this.minRaiseDelta = this.bigBlind;
      this.pots = [];
      this.winners = [];
      this.winningCardIds = new Set();
      this.logs = [];
    }

    getTotalPot() {
      return this.players.reduce((sum, p) => sum + p.totalContribution, 0);
    }

    getAlivePlayers() {
      return this.players.filter(p => !p.out);
    }

    getInHandPlayers() {
      return this.players.filter(p => !p.out && !p.folded);
    }

    getActionablePlayers() {
      return this.players.filter(p => !p.out && !p.folded && !p.allIn);
    }

    nextAliveIndex(fromIndex) {
      const n = this.players.length;
      for (let step = 1; step <= n; step++) {
        const idx = (fromIndex + step) % n;
        if (!this.players[idx].out) return idx;
      }
      return -1;
    }

    nextInHandIndex(fromIndex) {
      const n = this.players.length;
      for (let step = 1; step <= n; step++) {
        const idx = (fromIndex + step) % n;
        const p = this.players[idx];
        if (!p.out && !p.folded) return idx;
      }
      return -1;
    }

    nextActionableIndex(fromIndex) {
      const n = this.players.length;
      for (let step = 1; step <= n; step++) {
        const idx = (fromIndex + step) % n;
        const p = this.players[idx];
        if (!p.out && !p.folded && !p.allIn) return idx;
      }
      return -1;
    }

    addLog(text, type = 'info') {
      this.logs.unshift({
        hand: this.handNumber,
        stage: this.stage,
        text,
        type
      });
      if (this.logs.length > 80) this.logs.pop();
    }

    startNewHand(customDeck = null) {
      // Mark busted players as out
      for (const p of this.players) {
        if (p.chips <= 0) {
          p.out = true;
          p.chips = 0;
        }
      }

      const alive = this.getAlivePlayers();
      if (alive.length < 2) {
        this.stage = STAGES.GAME_OVER;
        this.currentTurn = -1;
        return { started: false, reason: 'game_over', champion: alive[0] || null };
      }

      this.handNumber += 1;
      this.deck = customDeck ? customDeck.slice() : Evaluator.shuffleDeck(Evaluator.createDeck());
      this.communityCards = [];
      this.winners = [];
      this.winningCardIds = new Set();
      this.pots = [];

      // Reset per-hand player fields
      for (const p of this.players) {
        p.cards = [];
        p.bet = 0;
        p.totalContribution = 0;
        p.folded = p.out;
        p.allIn = false;
        p.hasActed = false;
        p.lastAction = '';
        p.handResult = null;
      }

      // Advance dealer button
      if (this.dealerIndex === -1) {
        this.dealerIndex = alive[0].id;
      } else {
        this.dealerIndex = this.nextAliveIndex(this.dealerIndex);
      }

      // Heads-up rule: Dealer posts SB, other posts BB
      if (alive.length === 2) {
        this.sbIndex = this.dealerIndex;
        this.bbIndex = this.nextAliveIndex(this.dealerIndex);
      } else {
        this.sbIndex = this.nextAliveIndex(this.dealerIndex);
        this.bbIndex = this.nextAliveIndex(this.sbIndex);
      }

      // Deal 2 hole cards to each alive player
      for (let r = 0; r < 2; r++) {
        let idx = this.sbIndex;
        for (let i = 0; i < alive.length; i++) {
          this.players[idx].cards.push(this.deck.pop());
          idx = this.nextAliveIndex(idx);
        }
      }

      this.stage = STAGES.PREFLOP;
      this.currentBet = 0;
      this.minRaiseDelta = this.bigBlind;

      this.addLog(`--- Ván #${this.handNumber} bắt đầu ---`, 'hand');

      // Post blinds
      this._postBlind(this.sbIndex, this.smallBlind, 'SB');
      this._postBlind(this.bbIndex, this.bigBlind, 'BB');

      // Ensure currentBet is at least bigBlind for min-raise logic if BB posted less than BB
      this.currentBet = Math.max(this.players[this.sbIndex].bet, this.players[this.bbIndex].bet);
      this.minRaiseDelta = this.bigBlind;

      // Determine first player to act pre-flop
      if (this.getActionablePlayers().length <= 1) {
        // Everyone (or all but one) is all-in from blinds
        this.currentTurn = -1;
        this._runoutToShowdown();
      } else {
        // First to act pre-flop is left of BB (in heads-up, that's SB/Dealer)
        this.currentTurn = this.nextActionableIndex(this.bbIndex);
      }

      this.pots = this.calculatePots();
      return { started: true };
    }

    _postBlind(playerIndex, amount, label) {
      const p = this.players[playerIndex];
      const posted = Math.min(amount, p.chips);
      p.chips -= posted;
      p.bet += posted;
      p.totalContribution += posted;
      if (p.chips === 0) {
        p.allIn = true;
        p.lastAction = `${label} All-in ${posted}`;
      } else {
        p.lastAction = `${label} ${posted}`;
      }
      this.addLog(`${p.name} đặt ${label} (${posted})`, 'blind');
    }

    /**
     * Get legal actions and raise bounds for the current player.
     */
    getLegalActions(playerIndex = this.currentTurn) {
      if (playerIndex < 0 || playerIndex !== this.currentTurn) return null;
      const p = this.players[playerIndex];
      if (!p || p.out || p.folded || p.allIn) return null;

      const toCall = Math.max(0, this.currentBet - p.bet);
      const canCheck = toCall === 0;
      const canCall = toCall > 0;
      const callAmount = Math.min(toCall, p.chips);

      // Can raise if player has more chips than needed to call
      const maxTotalBet = p.bet + p.chips;
      const minRaiseTotal = this.currentBet === 0
        ? Math.min(this.bigBlind, maxTotalBet)
        : Math.min(this.currentBet + this.minRaiseDelta, maxTotalBet);
      const canRaise = p.chips > toCall;

      return {
        canFold: true,
        canCheck,
        canCall,
        callAmount,
        canRaise,
        minBetTo: minRaiseTotal,
        maxBetTo: maxTotalBet,
        isBet: this.currentBet === 0,
        pot: this.getTotalPot()
      };
    }

    /**
     * Apply a player's action:
     * type: 'fold' | 'check' | 'call' | 'bet' | 'raise' | 'allin'
     * amount: total bet amount in this round (for 'bet' / 'raise')
     */
    performAction(playerIndex, actionType, amount = 0) {
      if (this.stage === STAGES.SHOWDOWN || this.stage === STAGES.GAME_OVER || this.stage === STAGES.IDLE) {
        return { ok: false, error: 'Ván đấu không ở trạng thái đặt cược.' };
      }
      if (playerIndex !== this.currentTurn) {
        return { ok: false, error: 'Chưa tới lượt người chơi này.' };
      }

      const p = this.players[playerIndex];
      const legal = this.getLegalActions(playerIndex);
      if (!legal) return { ok: false, error: 'Không có hành động hợp lệ.' };

      const type = actionType.toLowerCase();

      if (type === 'fold') {
        p.folded = true;
        p.hasActed = true;
        p.lastAction = 'Bỏ bài (Fold)';
        this.addLog(`${p.name} bỏ bài (Fold)`, 'fold');
      } else if (type === 'check') {
        if (!legal.canCheck) return { ok: false, error: 'Không thể Check khi đang có mức cược.' };
        p.hasActed = true;
        p.lastAction = 'Xem bài (Check)';
        this.addLog(`${p.name} xem bài (Check)`, 'check');
      } else if (type === 'call') {
        if (!legal.canCall) return { ok: false, error: 'Không có mức cược để Theo.' };
        const paid = Math.min(legal.callAmount, p.chips);
        p.chips -= paid;
        p.bet += paid;
        p.totalContribution += paid;
        p.hasActed = true;
        if (p.chips === 0) {
          p.allIn = true;
          p.lastAction = `All-in ${p.bet}`;
          this.addLog(`${p.name} All-in theo (${paid})`, 'allin');
        } else {
          p.lastAction = `Theo ${paid}`;
          this.addLog(`${p.name} theo (Call ${paid})`, 'call');
        }
      } else if (type === 'bet' || type === 'raise' || type === 'allin') {
        const numericAmount = Number(amount);
        if (type !== 'allin' && (!Number.isFinite(numericAmount) || numericAmount <= 0)) {
          return { ok: false, error: 'Số chip cược không hợp lệ.' };
        }
        let targetTotal = type === 'allin' ? legal.maxBetTo : Math.floor(numericAmount);
        if (targetTotal > legal.maxBetTo) targetTotal = legal.maxBetTo;

        if (targetTotal <= this.currentBet && targetTotal < legal.maxBetTo) {
          return { ok: false, error: 'Mức cược phải cao hơn mức hiện tại.' };
        }
        if (targetTotal < legal.minBetTo && targetTotal < legal.maxBetTo) {
          targetTotal = legal.minBetTo;
        }

        const added = targetTotal - p.bet;
        if (!Number.isFinite(added) || added <= 0) {
          return { ok: false, error: 'Số chip cược không hợp lệ.' };
        }

        const prevBet = this.currentBet;
        p.chips -= added;
        p.bet += added;
        p.totalContribution += added;
        p.hasActed = true;

        const raiseDelta = p.bet - prevBet;
        const isFullRaise = raiseDelta >= this.minRaiseDelta || prevBet === 0;

        if (p.bet > this.currentBet) {
          this.currentBet = p.bet;
          if (isFullRaise) {
            if (raiseDelta > this.minRaiseDelta) {
              this.minRaiseDelta = raiseDelta;
            }
            // Reopen betting for all other actionable players
            for (const other of this.players) {
              if (other.id !== p.id && !other.out && !other.folded && !other.allIn) {
                other.hasActed = false;
              }
            }
          }
        }

        if (p.chips === 0) {
          p.allIn = true;
          p.lastAction = `All-in ${p.bet}`;
          this.addLog(`${p.name} All-in (${p.bet})!`, 'allin');
        } else if (prevBet === 0) {
          p.lastAction = `Cược ${p.bet}`;
          this.addLog(`${p.name} cược (Bet ${p.bet})`, 'raise');
        } else {
          p.lastAction = `Tố lên ${p.bet}`;
          this.addLog(`${p.name} tố lên (Raise ${p.bet})`, 'raise');
        }
      } else {
        return { ok: false, error: `Hành động không hợp lệ: ${actionType}` };
      }

      this.pots = this.calculatePots();
      this._advanceTurnOrStage();
      return { ok: true };
    }

    _advanceTurnOrStage() {
      const inHand = this.getInHandPlayers();

      // Only 1 player left -> wins immediately without showdown
      if (inHand.length === 1) {
        this._awardFoldWinner(inHand[0]);
        return;
      }

      // Check if current betting round is complete
      const actionable = this.getActionablePlayers();
      const roundComplete = actionable.every(p => p.hasActed && p.bet === this.currentBet);

      if (!roundComplete) {
        // Find next actionable player who still needs to act
        let next = this.nextActionableIndex(this.currentTurn);
        this.currentTurn = next;
        return;
      }

      // Betting round is over. If <= 1 actionable player remains, run out remaining board cards
      if (actionable.length <= 1) {
        this._runoutToShowdown();
        return;
      }

      // Move to next stage
      this._advanceStage();
    }

    _resetRoundBets() {
      this.currentBet = 0;
      this.minRaiseDelta = this.bigBlind;
      for (const p of this.players) {
        p.bet = 0;
        p.hasActed = false;
        if (!p.folded && !p.allIn && !p.out) {
          p.lastAction = '';
        }
      }
    }

    _advanceStage() {
      this._resetRoundBets();

      if (this.stage === STAGES.PREFLOP) {
        this.stage = STAGES.FLOP;
        this.deck.pop(); // burn
        this.communityCards.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
        this.addLog('Mở 3 lá Flop', 'stage');
      } else if (this.stage === STAGES.FLOP) {
        this.stage = STAGES.TURN;
        this.deck.pop(); // burn
        this.communityCards.push(this.deck.pop());
        this.addLog('Mở lá Turn', 'stage');
      } else if (this.stage === STAGES.TURN) {
        this.stage = STAGES.RIVER;
        this.deck.pop(); // burn
        this.communityCards.push(this.deck.pop());
        this.addLog('Mở lá River', 'stage');
      } else if (this.stage === STAGES.RIVER) {
        this._resolveShowdown();
        return;
      }

      // Post-flop: first to act is first actionable player left of Dealer
      this.currentTurn = this.nextActionableIndex(this.dealerIndex);
    }

    _runoutToShowdown() {
      this._resetRoundBets();
      while (this.communityCards.length < 5) {
        if (this.communityCards.length === 0) {
          this.deck.pop();
          this.communityCards.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
        } else {
          this.deck.pop();
          this.communityCards.push(this.deck.pop());
        }
      }
      this._resolveShowdown();
    }

    /**
     * Calculate main pot and side pots from players' totalContribution.
     */
    calculatePots() {
      const contributors = this.players.filter(p => p.totalContribution > 0);
      if (contributors.length === 0) return [];

      const levels = Array.from(new Set(contributors.map(p => p.totalContribution))).sort((a, b) => a - b);
      const rawPots = [];
      let prev = 0;

      for (const level of levels) {
        let amount = 0;
        for (const p of contributors) {
          if (p.totalContribution > prev) {
            amount += Math.min(p.totalContribution, level) - prev;
          }
        }
        const eligibleIds = this.players
          .filter(p => !p.out && !p.folded && p.totalContribution >= level)
          .map(p => p.id);

        if (amount > 0) {
          rawPots.push({ amount, eligibleIds });
        }
        prev = level;
      }

      // Merge adjacent pots with identical eligible players
      const merged = [];
      for (const pot of rawPots) {
        const key = pot.eligibleIds.join(',');
        const last = merged[merged.length - 1];
        if (last && last.eligibleIds.join(',') === key) {
          last.amount += pot.amount;
        } else {
          merged.push({
            name: merged.length === 0 ? 'Main Pot' : `Side Pot ${merged.length}`,
            amount: pot.amount,
            eligibleIds: pot.eligibleIds
          });
        }
      }
      return merged;
    }

    _awardFoldWinner(winner) {
      const totalPot = this.getTotalPot();
      winner.chips += totalPot;
      this.stage = STAGES.SHOWDOWN;
      this.currentTurn = -1;
      this.winners = [{
        playerId: winner.id,
        name: winner.name,
        amount: totalPot,
        handDetail: 'Đối thủ bỏ bài'
      }];
      this.addLog(`${winner.name} thắng ${totalPot} chip (đối thủ bỏ bài)!`, 'win');
      this._checkGameOver();
    }

    _resolveShowdown() {
      this.stage = STAGES.SHOWDOWN;
      this.currentTurn = -1;

      const inHand = this.getInHandPlayers();
      for (const p of inHand) {
        p.handResult = Evaluator.evaluateBestHand([...p.cards, ...this.communityCards]);
      }

      this.pots = this.calculatePots();
      const winMap = new Map(); // playerId -> total won
      this.winningCardIds = new Set();

      for (const pot of this.pots) {
        const eligible = pot.eligibleIds
          .map(id => this.players[id])
          .filter(p => p && !p.folded && p.handResult);

        if (eligible.length === 0) continue;

        let bestScore = -1;
        for (const p of eligible) {
          if (p.handResult.score > bestScore) bestScore = p.handResult.score;
        }

        const potWinners = eligible.filter(p => p.handResult.score === bestScore);
        const share = Math.floor(pot.amount / potWinners.length);
        let remainder = pot.amount - share * potWinners.length;

        // Odd chips go to winners closest left of dealer
        const orderedWinners = potWinners.slice().sort((a, b) => {
          const distA = (a.id - this.dealerIndex + this.players.length) % this.players.length || this.players.length;
          const distB = (b.id - this.dealerIndex + this.players.length) % this.players.length || this.players.length;
          return distA - distB;
        });

        for (const w of orderedWinners) {
          const extra = remainder > 0 ? 1 : 0;
          if (remainder > 0) remainder -= 1;
          const payout = share + extra;
          w.chips += payout;
          winMap.set(w.id, (winMap.get(w.id) || 0) + payout);
          for (const c of w.handResult.bestCards) {
            this.winningCardIds.add(Evaluator.cardId(c));
          }
        }
      }

      this.winners = Array.from(winMap.entries()).map(([playerId, amount]) => {
        const p = this.players[playerId];
        return {
          playerId,
          name: p.name,
          amount,
          handDetail: p.handResult ? p.handResult.detail : ''
        };
      });

      for (const w of this.winners) {
        this.addLog(`${w.name} thắng ${w.amount} chip với ${w.handDetail}!`, 'win');
      }

      this._checkGameOver();
    }

    _checkGameOver() {
      const playersWithChips = this.players.filter(p => !p.out && p.chips > 0);
      if (playersWithChips.length <= 1) {
        this.stage = STAGES.GAME_OVER;
      }
    }

    /**
     * Permanently remove a player who leaves mid-match.
     * Safely folds their current hand and advances the turn/stage if needed.
     */
    leavePlayer(playerIndex) {
      const p = this.players[playerIndex];
      if (!p || p.out) return { ok: false };

      p.out = true;
      p.lastAction = 'Đã thoát';
      this.addLog(`${p.name} đã thoát trận đấu`, 'fold');

      if (this.stage === STAGES.SHOWDOWN || this.stage === STAGES.GAME_OVER || this.stage === STAGES.IDLE) {
        this._checkGameOver();
        return { ok: true };
      }

      if (!p.folded) {
        p.folded = true;
        p.hasActed = true;
        this.pots = this.calculatePots();

        const inHand = this.getInHandPlayers();
        if (inHand.length === 1) {
          this._awardFoldWinner(inHand[0]);
          return { ok: true };
        }

        if (this.currentTurn === playerIndex) {
          this._advanceTurnOrStage();
        } else {
          // Check if remaining actionable players have already finished the round
          const actionable = this.getActionablePlayers();
          const roundComplete = actionable.every(pl => pl.hasActed && pl.bet === this.currentBet);
          if (roundComplete) {
            if (actionable.length <= 1) {
              this._runoutToShowdown();
            } else {
              this._advanceStage();
            }
          }
        }
      }

      return { ok: true };
    }
  }

  return {
    STAGES,
    STAGE_LABELS,
    PokerGame
  };
});
