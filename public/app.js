(() => {
  const socket = io({
    transports: ['websocket', 'polling'],
    reconnectionDelay: 500,
    reconnectionDelayMax: 3000
  });

  const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
    9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };

  let currentRoom = null;
  let lastRenderedHand = -1;
  let lastCommunityCount = 0;
  let inviteCodeFromUrl = new URLSearchParams(window.location.search).get('room');
  if (inviteCodeFromUrl) inviteCodeFromUrl = inviteCodeFromUrl.trim().toUpperCase();

  // DOM refs
  const viewHome = document.getElementById('view-home');
  const viewLobby = document.getElementById('view-lobby');
  const viewTable = document.getElementById('view-table');

  const inputName = document.getElementById('input-name');
  const inputRoomCode = document.getElementById('input-room-code');
  const homeDefaultActions = document.getElementById('home-default-actions');
  const homeInviteActions = document.getElementById('home-invite-actions');
  const inviteCodeLabel = document.getElementById('invite-code-label');

  const topRoomPill = document.getElementById('room-pill');
  const topRoomCode = document.getElementById('top-room-code');
  const btnCopyLinkTop = document.getElementById('btn-copy-link-top');
  const btnToggle3D = document.getElementById('btn-toggle-3d');
  const btnSound = document.getElementById('btn-sound');
  const iconSoundOn = document.getElementById('icon-sound-on');
  const iconSoundOff = document.getElementById('icon-sound-off');
  const labelToggle3D = document.getElementById('label-toggle-3d');
  const btnRules = document.getElementById('btn-rules');
  const btnLeaveRoom = document.getElementById('btn-leave-room');
  const modalRules = document.getElementById('modal-rules');
  const pokerTableEl = document.getElementById('poker-table');
  const poker3DCanvasEl = document.getElementById('poker-3d-canvas');
  let is3DEnabled = true;

  const lobbyRoomCode = document.getElementById('lobby-room-code');
  const inviteUrlInput = document.getElementById('invite-url-input');
  const lobbySeatsEl = document.getElementById('lobby-seats');
  const hostControlsEl = document.getElementById('host-controls');
  const guestWaitEl = document.getElementById('guest-wait-msg');
  const selectChips = document.getElementById('select-chips');
  const selectBlinds = document.getElementById('select-blinds');

  const metaHand = document.getElementById('meta-hand');
  const metaStage = document.getElementById('meta-stage');
  const metaBlinds = document.getElementById('meta-blinds');
  const potAmountEl = document.getElementById('pot-amount');
  const sidePotsEl = document.getElementById('side-pots');
  const communityCardsEl = document.getElementById('community-cards');
  const winnerBanner = document.getElementById('winner-banner');
  const winnerText = document.getElementById('winner-text');
  const btnNextHand = document.getElementById('btn-next-hand');
  const btnRestartMatch = document.getElementById('btn-restart-match');
  const btnBackLobby = document.getElementById('btn-back-lobby');

  const seatEls = {
    bottom: document.getElementById('seat-bottom'),
    'bottom-left': document.getElementById('seat-bottom-left'),
    'top-left': document.getElementById('seat-top-left'),
    top: document.getElementById('seat-top'),
    'top-right': document.getElementById('seat-top-right'),
    'bottom-right': document.getElementById('seat-bottom-right')
  };

  const turnTimerWrap = document.getElementById('turn-timer-wrap');
  const turnTimerLabel = document.getElementById('turn-timer-label');
  const turnTimerText = document.getElementById('turn-timer-text');
  const turnTimerBar = document.getElementById('turn-timer-bar');
  const waitingTurnBar = document.getElementById('waiting-turn-bar');
  const myActionBar = document.getElementById('my-action-bar');
  const btnFold = document.getElementById('btn-fold');
  const btnCheckCall = document.getElementById('btn-check-call');
  const btnRaise = document.getElementById('btn-raise');
  const raiseControls = document.getElementById('raise-controls');
  const raiseSlider = document.getElementById('raise-slider');
  const raiseValueEl = document.getElementById('raise-value');

  const chatMessagesEl = document.getElementById('chat-messages');
  const chatForm = document.getElementById('chat-form');
  const chatInput = document.getElementById('chat-input');
  const actionLogEl = document.getElementById('action-log');
  const toastEl = document.getElementById('toast');

  let toastTimer = null;
  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), 2600);
  }

  function getInviteUrl(code) {
    return `${window.location.origin}/?room=${code}`;
  }

  function saveSession(code, token, name) {
    sessionStorage.setItem('poker_room_code', code);
    sessionStorage.setItem('poker_player_token', token);
    if (name) localStorage.setItem('poker_player_name', name);
    const url = new URL(window.location.href);
    url.searchParams.set('room', code);
    window.history.replaceState({}, '', url.toString());
  }

  function copyInviteLink(code) {
    const url = getInviteUrl(code);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(() => {
        showToast('✅ Đã sao chép link mời! Gửi cho bạn bè để vào bàn.');
      }).catch(() => fallbackCopy(url));
    } else {
      fallbackCopy(url);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('✅ Đã sao chép link mời!');
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Restore saved name & check invite link
  const savedName = localStorage.getItem('poker_player_name');
  if (savedName) inputName.value = savedName;

  if (inviteCodeFromUrl) {
    homeDefaultActions.classList.add('hidden');
    homeInviteActions.classList.remove('hidden');
    inviteCodeLabel.textContent = inviteCodeFromUrl;
  }

  // Attempt auto-reconnect if returning to same room in sessionStorage
  socket.on('connect', () => {
    const storedCode = sessionStorage.getItem('poker_room_code');
    const storedToken = sessionStorage.getItem('poker_player_token');
    if (storedCode && storedToken && (!inviteCodeFromUrl || inviteCodeFromUrl === storedCode)) {
      socket.emit('join_room', { code: storedCode, token: storedToken }, res => {
        if (!res || !res.ok) {
          sessionStorage.removeItem('poker_room_code');
          sessionStorage.removeItem('poker_player_token');
        }
      });
    }
  });

  // Home screen events
  document.getElementById('btn-create-room').addEventListener('click', () => {
    const name = inputName.value.trim() || 'Chủ phòng';
    socket.emit('create_room', { playerName: name }, res => {
      if (res && res.ok) {
        saveSession(res.code, res.token, name);
        showToast(`🎉 Đã tạo phòng ${res.code}!`);
      } else {
        showToast(res?.error || 'Không thể tạo phòng.');
      }
    });
  });

  function joinByCode(code) {
    const cleanCode = String(code || '').trim().toUpperCase();
    if (!cleanCode) {
      showToast('Vui lòng nhập mã phòng.');
      return;
    }
    const name = inputName.value.trim() || 'Người chơi';
    const storedCode = sessionStorage.getItem('poker_room_code');
    const storedToken = storedCode === cleanCode ? sessionStorage.getItem('poker_player_token') : null;
    socket.emit('join_room', { code: cleanCode, playerName: name, token: storedToken }, res => {
      if (res && res.ok) {
        saveSession(res.code, res.token, name);
      } else {
        showToast(res?.error || 'Không thể vào phòng.');
      }
    });
  }

  document.getElementById('btn-join-room').addEventListener('click', () => {
    joinByCode(inputRoomCode.value);
  });

  document.getElementById('btn-join-invite').addEventListener('click', () => {
    joinByCode(inviteCodeFromUrl);
  });

  document.getElementById('btn-switch-create').addEventListener('click', () => {
    inviteCodeFromUrl = null;
    homeInviteActions.classList.add('hidden');
    homeDefaultActions.classList.remove('hidden');
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  });

  // Topbar & Modal controls
  btnCopyLinkTop.addEventListener('click', () => {
    if (currentRoom) copyInviteLink(currentRoom.code);
  });

  document.getElementById('btn-copy-invite').addEventListener('click', () => {
    if (currentRoom) copyInviteLink(currentRoom.code);
  });

  btnSound.addEventListener('click', () => {
    const muted = window.PokerSound.toggleMute();
    if (iconSoundOn && iconSoundOff) {
      iconSoundOn.classList.toggle('hidden', muted);
      iconSoundOff.classList.toggle('hidden', !muted);
    }
  });

  function apply3DMode() {
    if (!window.Poker3D) return;
    pokerTableEl.classList.toggle('mode-3d', is3DEnabled);
    if (labelToggle3D) labelToggle3D.textContent = is3DEnabled ? '3D: Bật' : '3D: Tắt';
    window.Poker3D.setEnabled(is3DEnabled);
    if (is3DEnabled && currentRoom?.status === 'playing') {
      if (!window.Poker3D.initialized) window.Poker3D.init(poker3DCanvasEl);
      window.Poker3D.setTableVisible(true);
      window.Poker3D.updateState(currentRoom);
    }
  }

  btnToggle3D.addEventListener('click', () => {
    is3DEnabled = !is3DEnabled;
    apply3DMode();
  });

  btnRules.addEventListener('click', () => modalRules.classList.remove('hidden'));
  document.getElementById('btn-close-rules').addEventListener('click', () => modalRules.classList.add('hidden'));
  modalRules.querySelector('.modal-backdrop').addEventListener('click', () => modalRules.classList.add('hidden'));

  btnLeaveRoom.addEventListener('click', () => {
    if (!currentRoom) return;
    if (currentRoom.status === 'playing') {
      const ok = window.confirm('Bạn có chắc muốn thoát trận đấu? Bài hiện tại của bạn sẽ bị bỏ (Fold).');
      if (!ok) return;
    }
    socket.emit('leave_room', {}, () => {
      sessionStorage.removeItem('poker_room_code');
      sessionStorage.removeItem('poker_player_token');
      currentRoom = null;
      inviteCodeFromUrl = null;
      const url = new URL(window.location.href);
      url.searchParams.delete('room');
      window.history.replaceState({}, '', url.toString());
      homeInviteActions.classList.add('hidden');
      homeDefaultActions.classList.remove('hidden');
      renderHome();
      showToast('👋 Bạn đã thoát khỏi trận đấu.');
    });
  });

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }

  function updateTurnTimerUI() {
    const g = currentRoom && currentRoom.status === 'playing' ? currentRoom.game : null;
    if (!g || !g.turnDeadline || g.stage === 'showdown' || g.stage === 'game_over') {
      turnTimerWrap.classList.add('hidden');
      return;
    }

    const totalMs = (g.turnTimeoutSec || 120) * 1000;
    const remainingMs = Math.max(0, g.turnDeadline - Date.now());
    const pct = Math.max(0, Math.min(100, (remainingMs / totalMs) * 100));
    const activePlayer = g.currentTurn >= 0 ? g.players[g.currentTurn] : null;

    turnTimerWrap.classList.remove('hidden');
    turnTimerWrap.classList.toggle('urgent', remainingMs <= 20000);
    turnTimerLabel.textContent = activePlayer
      ? (activePlayer.isMe ? '⏱ Lượt của bạn — còn lại:' : `⏱ Thời gian của ${activePlayer.name}:`)
      : '⏱ Thời gian đặt cược:';
    turnTimerText.textContent = formatCountdown(remainingMs);
    turnTimerBar.style.width = `${pct.toFixed(1)}%`;
  }

  setInterval(updateTurnTimerUI, 250);

  // Lobby controls
  document.getElementById('btn-add-bot').addEventListener('click', () => {
    socket.emit('add_bot', {}, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  document.getElementById('btn-start-game').addEventListener('click', () => {
    socket.emit('start_game', {}, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  function pushSettings() {
    const startingChips = parseInt(selectChips.value, 10);
    const [sb, bb] = selectBlinds.value.split(',').map(Number);
    socket.emit('update_settings', { startingChips, smallBlind: sb, bigBlind: bb });
  }
  selectChips.addEventListener('change', pushSettings);
  selectBlinds.addEventListener('change', pushSettings);

  // Table action controls
  btnFold.addEventListener('click', () => {
    socket.emit('player_action', { type: 'fold' }, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  btnCheckCall.addEventListener('click', () => {
    if (!currentRoom?.game?.legalActions) return;
    const legal = currentRoom.game.legalActions;
    const type = legal.canCheck ? 'check' : 'call';
    socket.emit('player_action', { type }, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  btnRaise.addEventListener('click', () => {
    if (!currentRoom?.game?.legalActions) return;
    const legal = currentRoom.game.legalActions;
    const val = parseInt(raiseSlider.value, 10);
    const type = val >= legal.maxBetTo ? 'allin' : (legal.isBet ? 'bet' : 'raise');
    socket.emit('player_action', { type, amount: val }, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  raiseSlider.addEventListener('input', () => {
    raiseValueEl.textContent = raiseSlider.value;
    updateRaiseButtonLabel();
  });

  document.querySelectorAll('.btn-chip-quick').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!currentRoom?.game?.legalActions) return;
      const legal = currentRoom.game.legalActions;
      const mode = btn.dataset.quick;
      let target = legal.minBetTo;
      if (mode === 'min') {
        target = legal.minBetTo;
      } else if (mode === 'half') {
        target = Math.round((currentRoom.game.currentBet + legal.pot * 0.5) / 5) * 5;
      } else if (mode === 'pot') {
        target = Math.round((currentRoom.game.currentBet + legal.pot) / 5) * 5;
      } else if (mode === 'allin') {
        target = legal.maxBetTo;
      }
      target = Math.max(legal.minBetTo, Math.min(legal.maxBetTo, target));
      raiseSlider.value = target;
      raiseValueEl.textContent = target;
      updateRaiseButtonLabel();
    });
  });

  function updateRaiseButtonLabel() {
    if (!currentRoom?.game?.legalActions) return;
    const legal = currentRoom.game.legalActions;
    const val = parseInt(raiseSlider.value, 10);
    if (val >= legal.maxBetTo) {
      btnRaise.innerHTML = `All-in (${val}) <kbd class="kbd-hint">R</kbd>`;
    } else {
      btnRaise.innerHTML = `${legal.isBet ? 'Cược' : 'Tố lên'} ${val} <kbd class="kbd-hint">R</kbd>`;
    }
  }

  btnNextHand.addEventListener('click', () => {
    socket.emit('next_hand', {}, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  btnRestartMatch.addEventListener('click', () => {
    socket.emit('restart_match', {}, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  btnBackLobby.addEventListener('click', () => {
    socket.emit('back_to_lobby', {}, res => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  // Side tabs
  document.querySelectorAll('.side-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.side-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.getElementById('tab-chat').classList.toggle('hidden', target !== 'chat');
      document.getElementById('tab-log').classList.toggle('hidden', target !== 'log');
    });
  });

  // Chat
  chatForm.addEventListener('submit', e => {
    e.preventDefault();
    const text = chatInput.value.trim();
    if (!text) return;
    socket.emit('send_chat', { text });
    chatInput.value = '';
  });

  document.querySelectorAll('.emoji-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      socket.emit('send_chat', { text: btn.dataset.msg });
    });
  });

  // Socket events
  socket.on('action_fx', fx => {
    if (is3DEnabled && window.Poker3D && window.Poker3D.initialized) {
      window.Poker3D.triggerAction(fx);
    }
  });

  socket.on('sound_event', ({ action }) => {
    if (!window.PokerSound) return;
    if (action === 'deal') window.PokerSound.deal();
    else if (action === 'check') window.PokerSound.check();
    else if (action === 'fold') window.PokerSound.fold();
    else if (action === 'win') window.PokerSound.win();
    else window.PokerSound.chip();
  });

  socket.on('kicked', ({ reason }) => {
    sessionStorage.removeItem('poker_room_code');
    sessionStorage.removeItem('poker_player_token');
    currentRoom = null;
    showToast(reason || 'Bạn đã rời khỏi phòng.');
    renderHome();
  });

  socket.on('chat_update', messages => {
    if (currentRoom) currentRoom.chat = messages;
    renderChat(messages);
  });

  socket.on('room_state', room => {
    currentRoom = room;
    topRoomPill.classList.remove('hidden');
    topRoomCode.textContent = room.code;
    btnCopyLinkTop.classList.remove('hidden');
    btnLeaveRoom.classList.remove('hidden');

    if (room.status === 'lobby') {
      renderLobby(room);
    } else {
      renderTable(room);
    }
    updateTurnTimerUI();
  });

  function renderHome() {
    viewHome.classList.remove('hidden');
    viewLobby.classList.add('hidden');
    viewTable.classList.add('hidden');
    topRoomPill.classList.add('hidden');
    btnCopyLinkTop.classList.add('hidden');
    btnLeaveRoom.classList.add('hidden');
    turnTimerWrap.classList.add('hidden');
    if (window.Poker3D) window.Poker3D.setTableVisible(false);
  }

  function renderLobby(room) {
    viewHome.classList.add('hidden');
    viewLobby.classList.remove('hidden');
    viewTable.classList.add('hidden');
    if (window.Poker3D) window.Poker3D.setTableVisible(false);

    lobbyRoomCode.textContent = room.code;
    inviteUrlInput.value = getInviteUrl(room.code);

    // Sync settings dropdowns
    selectChips.value = String(room.settings.startingChips);
    selectBlinds.value = `${room.settings.smallBlind},${room.settings.bigBlind}`;

    const occupiedCount = room.seats.filter(Boolean).length;
    lobbySeatsEl.innerHTML = room.seats.map((seat, idx) => {
      if (!seat) {
        return `<div class="lobby-seat empty">Ghế #${idx + 1} — Đang chờ người vào...</div>`;
      }
      const tags = [];
      if (seat.isHost) tags.push('👑 Chủ phòng');
      if (seat.isBot) tags.push('🤖 Bot AI');
      else tags.push(seat.connected ? '🟢 Online' : '🟠 Mất kết nối');
      if (seat.isMe) tags.push('(Bạn)');

      const removeBtn = room.isHost && !seat.isHost
        ? `<button class="btn btn-ghost btn-sm btn-remove-seat" data-seat="${idx}" title="Xóa khỏi ghế">✕</button>`
        : '';

      return `
        <div class="lobby-seat">
          <div class="lobby-seat-info">
            <span class="lobby-avatar">${seat.avatar}</span>
            <div>
              <div class="lobby-name">${escapeHtml(seat.name)}</div>
              <div class="lobby-tags">${tags.join(' • ')}</div>
            </div>
          </div>
          ${removeBtn}
        </div>
      `;
    }).join('');

    lobbySeatsEl.querySelectorAll('.btn-remove-seat').forEach(btn => {
      btn.addEventListener('click', () => {
        socket.emit('remove_seat', { seatIndex: Number(btn.dataset.seat) });
      });
    });

    if (room.isHost) {
      hostControlsEl.classList.remove('hidden');
      guestWaitEl.classList.add('hidden');
      document.getElementById('btn-add-bot').disabled = occupiedCount >= 6;
      document.getElementById('btn-start-game').disabled = occupiedCount < 2;
    } else {
      hostControlsEl.classList.add('hidden');
      guestWaitEl.classList.remove('hidden');
    }
  }

  function renderCardHtml(card, sizeClass = '', winningIds = new Set(), animate = false) {
    const animClass = animate ? 'deal-anim' : '';
    if (!card || card.hidden) {
      return `<div class="playing-card ${sizeClass} ${animClass} back"></div>`;
    }
    const isRed = card.suit === 'h' || card.suit === 'd';
    const id = `${card.rank}${card.suit}`;
    const winClass = winningIds.has(id) ? 'win-highlight' : '';
    const rankStr = RANK_LABELS[card.rank] || card.rank;
    const suitStr = SUIT_SYMBOLS[card.suit] || '';
    return `
      <div class="playing-card ${sizeClass} ${animClass} ${isRed ? 'red' : ''} ${winClass}">
        <div class="card-corner">${rankStr}${suitStr}</div>
        <div class="card-center-suit">${suitStr}</div>
      </div>
    `;
  }

  function renderChat(messages) {
    chatMessagesEl.innerHTML = (messages || []).map(m => {
      if (m.system) {
        return `<div class="chat-msg system">${escapeHtml(m.text)}</div>`;
      }
      return `<div class="chat-msg"><strong>${m.avatar || ''} ${escapeHtml(m.sender)}:</strong> ${escapeHtml(m.text)}</div>`;
    }).join('');
    chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
  }

  function renderTable(room) {
    viewHome.classList.add('hidden');
    viewLobby.classList.add('hidden');
    viewTable.classList.remove('hidden');

    const g = room.game;
    if (!g) return;

    // Initialize & sync 3D Casino Scene
    if (is3DEnabled && window.Poker3D) {
      if (!window.Poker3D.initialized) {
        const ok = window.Poker3D.init(poker3DCanvasEl);
        if (!ok) {
          is3DEnabled = false;
          pokerTableEl.classList.remove('mode-3d');
          if (labelToggle3D) labelToggle3D.textContent = '3D: Tắt';
        }
      }
      if (window.Poker3D.initialized) {
        window.Poker3D.setEnabled(true);
        window.Poker3D.setTableVisible(true);
        window.Poker3D.resize();
        window.Poker3D.updateState(room);
      }
    }

    const winCardSet = new Set(g.winningCardIds || []);
    const winnerIds = new Set((g.winners || []).map(w => w.playerId));

    // Table meta & pot
    metaHand.textContent = `Ván #${g.handNumber}`;
    metaStage.textContent = g.stageLabel;
    metaBlinds.textContent = `Blinds ${g.smallBlind}/${g.bigBlind}`;
    potAmountEl.textContent = g.totalPot.toLocaleString('vi-VN');

    if (g.pots && g.pots.length > 1) {
      sidePotsEl.textContent = g.pots.map(p => `${p.name}: ${p.amount}`).join(' • ');
    } else {
      sidePotsEl.textContent = '';
    }

    // Community cards (only animate newly dealt cards to avoid visual stutter)
    const isNewHand = g.handNumber !== lastRenderedHand;
    if (isNewHand) {
      lastRenderedHand = g.handNumber;
      lastCommunityCount = 0;
    }
    let commHtml = '';
    for (let i = 0; i < 5; i++) {
      if (g.communityCards[i]) {
        const isNewlyDealt = i >= lastCommunityCount;
        commHtml += renderCardHtml(g.communityCards[i], '', winCardSet, isNewlyDealt);
      } else {
        commHtml += `<div class="card-slot-empty"></div>`;
      }
    }
    lastCommunityCount = g.communityCards.length;
    communityCardsEl.innerHTML = commHtml;

    // Winner banner
    if (g.stage === 'showdown' || g.stage === 'game_over') {
      winnerBanner.classList.remove('hidden');
      if (g.stage === 'game_over') {
        const champ = g.players.find(p => p.chips > 0);
        winnerText.textContent = champ
          ? `🏆 ${champ.name} vô địch bàn Poker!`
          : '🏆 Trận đấu kết thúc!';
        btnNextHand.classList.add('hidden');
        btnRestartMatch.classList.toggle('hidden', !room.isHost);
        btnBackLobby.classList.toggle('hidden', !room.isHost);
      } else {
        const lines = (g.winners || []).map(
          w => `🎉 ${w.name} thắng +${w.amount} chip (${w.handDetail})`
        );
        winnerText.textContent = lines.join(' | ');
        btnNextHand.classList.remove('hidden');
        btnRestartMatch.classList.add('hidden');
        btnBackLobby.classList.toggle('hidden', !room.isHost);
      }
    } else {
      winnerBanner.classList.add('hidden');
    }

    // Map players clockwise around 6-max table relative to viewer
    const n = g.players.length;
    const myIdx = g.myEngineIndex >= 0 ? g.myEngineIndex : 0;
    const slotMap = {
      2: ['bottom', 'top'],
      3: ['bottom', 'top-left', 'top-right'],
      4: ['bottom', 'bottom-left', 'top', 'bottom-right'],
      5: ['bottom', 'bottom-left', 'top-left', 'top-right', 'bottom-right'],
      6: ['bottom', 'bottom-left', 'top-left', 'top', 'top-right', 'bottom-right']
    };
    const slotOrder = slotMap[n] || slotMap[6];

    Object.values(seatEls).forEach(el => { if (el) el.innerHTML = ''; });

    for (let offset = 0; offset < n; offset++) {
      const pIdx = (myIdx + offset) % n;
      const p = g.players[pIdx];
      const slot = slotOrder[offset];
      const el = seatEls[slot];
      if (!el) continue;

      const isActive = g.currentTurn === p.id;
      const isWinner = winnerIds.has(p.id);
      const podClasses = [
        'player-pod',
        isActive ? 'active-turn' : '',
        p.folded || p.out ? 'folded' : '',
        isWinner ? 'is-winner' : ''
      ].filter(Boolean).join(' ');

      const badges = [];
      if (p.id === g.dealerIndex) badges.push('<span class="role-badge badge-d" title="Dealer">D</span>');
      if (p.id === g.sbIndex) badges.push('<span class="role-badge badge-sb" title="Small Blind">SB</span>');
      if (p.id === g.bbIndex) badges.push('<span class="role-badge badge-bb" title="Big Blind">BB</span>');

      const cardsHtml = p.cards.map(c => renderCardHtml(c, p.isMe ? '' : 'sm', winCardSet)).join('');
      const betHtml = p.bet > 0 ? `<div class="bet-chip-pill">🪙 ${p.bet}</div>` : '';
      const statusText = p.out
        ? 'Hết chip'
        : (p.lastAction || (isActive ? 'Đang suy nghĩ...' : ''));

      const betAbove = slot === 'bottom' || slot === 'bottom-left' || slot === 'bottom-right';
      el.innerHTML = `
        ${betAbove ? betHtml : ''}
        <div class="player-cards">${cardsHtml}</div>
        <div class="${podClasses}">
          <div class="role-badges">${badges.join('')}</div>
          <div class="pod-header">
            <span>${p.avatar}</span>
            <span>${escapeHtml(p.name)}${p.isMe ? ' (Bạn)' : ''}</span>
          </div>
          <div class="pod-chips">🪙 ${p.chips.toLocaleString('vi-VN')}</div>
          <div class="pod-action">${escapeHtml(statusText)}</div>
          ${p.handDetail ? `<div class="pod-hand-detail">${escapeHtml(p.handDetail)}</div>` : ''}
        </div>
        ${!betAbove ? betHtml : ''}
      `;
    }

    // Action dock
    if (g.legalActions) {
      waitingTurnBar.classList.add('hidden');
      myActionBar.classList.remove('hidden');

      const legal = g.legalActions;
      if (legal.canCheck) {
        btnCheckCall.innerHTML = 'Xem bài <kbd class="kbd-hint">C</kbd>';
      } else {
        btnCheckCall.innerHTML = `Theo (${legal.callAmount}) <kbd class="kbd-hint">C</kbd>`;
      }

      if (legal.canRaise) {
        btnRaise.classList.remove('hidden');
        raiseControls.classList.remove('hidden');
        raiseSlider.min = legal.minBetTo;
        raiseSlider.max = legal.maxBetTo;
        raiseSlider.step = Math.min(5, Math.max(1, legal.maxBetTo - legal.minBetTo));
        const currentVal = parseInt(raiseSlider.value, 10);
        const nextVal = (currentVal >= legal.minBetTo && currentVal <= legal.maxBetTo)
          ? currentVal
          : legal.minBetTo;
        raiseSlider.value = nextVal;
        raiseValueEl.textContent = nextVal;
        updateRaiseButtonLabel();
      } else {
        btnRaise.classList.add('hidden');
        raiseControls.classList.add('hidden');
      }
    } else {
      myActionBar.classList.add('hidden');
      waitingTurnBar.classList.remove('hidden');
      if (g.stage === 'showdown') {
        waitingTurnBar.textContent = 'Ván đấu đã kết thúc — bấm "Ván tiếp theo" để chia bài mới.';
      } else if (g.stage === 'game_over') {
        waitingTurnBar.textContent = 'Trận đấu kết thúc!';
      } else if (g.currentTurn >= 0 && g.players[g.currentTurn]) {
        waitingTurnBar.textContent = `⏳ Đang chờ ${g.players[g.currentTurn].name} hành động...`;
      } else {
        waitingTurnBar.textContent = 'Đang chia bài...';
      }
    }

    // Chat
    renderChat(room.chat);

    // Action log
    actionLogEl.innerHTML = (g.logs || []).map(item =>
      `<div class="log-item ${item.type || ''}">${escapeHtml(item.text)}</div>`
    ).join('');
  }

  // Desktop keyboard shortcuts during player's turn (F = Fold, C/Space = Check/Call, R = Raise)
  window.addEventListener('keydown', e => {
    const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    if (!modalRules.classList.contains('hidden')) {
      if (e.key === 'Escape') modalRules.classList.add('hidden');
      return;
    }
    if (!currentRoom?.game?.legalActions) return;

    const key = e.key.toLowerCase();
    if (key === 'f') {
      e.preventDefault();
      btnFold.click();
    } else if (key === 'c' || key === ' ') {
      e.preventDefault();
      btnCheckCall.click();
    } else if (key === 'r' && !btnRaise.classList.contains('hidden')) {
      e.preventDefault();
      btnRaise.click();
    }
  });
})();
