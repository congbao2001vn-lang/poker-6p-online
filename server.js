const path = require('path');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

const Evaluator = require('./js/evaluator');
const { STAGES, STAGE_LABELS, PokerGame } = require('./js/engine');
const PokerAI = require('./js/ai');

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 6;
const MAX_ROOMS = 200;
const TURN_TIMEOUT_MS = 120 * 1000; // 2 minutes max per betting turn
const app = express();

// Security headers (OWASP baseline)
app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
  pingInterval: 15000,
  pingTimeout: 10000,
  perMessageDeflate: false
});

// Healthcheck endpoint for cloud hosting (Render/Railway/Fly)
app.get('/health', (_req, res) => res.status(200).send('ok'));

// Serve static frontend files
app.use(express.static(path.join(__dirname, 'public')));
app.use('/js', express.static(path.join(__dirname, 'js')));

// Room registry
const rooms = new Map();

const BOT_PRESETS = [
  { name: 'Minh (Bot)', style: 'tight', avatar: '🦊' },
  { name: 'Linh (Bot)', style: 'aggressive', avatar: '🦁' },
  { name: 'Khánh (Bot)', style: 'loose', avatar: '🐼' },
  { name: 'Trang (Bot)', style: 'balanced', avatar: '🐯' },
  { name: 'Đức (Bot)', style: 'aggressive', avatar: '🐺' }
];

const HUMAN_AVATARS = ['😎', '🤠', '🧐', '😈', '🎩', '🃏'];

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return rooms.has(code) ? generateRoomCode() : code;
}

function generateToken() {
  return crypto.randomBytes(12).toString('hex');
}

// Per-socket sliding-window rate limiter
function allowRate(socket, bucket, maxCount, windowMs) {
  if (!socket.data.rate) socket.data.rate = {};
  const now = Date.now();
  const entry = socket.data.rate[bucket];
  if (!entry || now > entry.resetAt) {
    socket.data.rate[bucket] = { count: 1, resetAt: now + windowMs };
    return true;
  }
  if (entry.count >= maxCount) return false;
  entry.count += 1;
  return true;
}

function evictOneAbandonedRoomIfFull() {
  if (rooms.size < MAX_ROOMS) return true;
  for (const [code, room] of rooms.entries()) {
    const anyConnected = room.seats.some(s => s && !s.isBot && s.connected);
    if (!anyConnected) {
      clearRoomTimers(room);
      rooms.delete(code);
      return true;
    }
  }
  return rooms.size < MAX_ROOMS;
}

function createRoomState(hostName, hostToken, hostSocketId) {
  const code = generateRoomCode();
  const room = {
    code,
    hostToken,
    status: 'lobby', // 'lobby' | 'playing'
    settings: {
      startingChips: 1000,
      smallBlind: 10,
      bigBlind: 20
    },
    seats: [
      {
        seatIndex: 0,
        token: hostToken,
        socketId: hostSocketId,
        name: hostName,
        isBot: false,
        style: 'human',
        avatar: HUMAN_AVATARS[0],
        connected: true
      },
      null,
      null,
      null,
      null,
      null
    ],
    game: null,
    botTimer: null,
    turnTimer: null,
    turnDeadline: null,
    chat: [],
    createdAt: Date.now()
  };
  rooms.set(code, room);
  return room;
}

function getSeatByToken(room, token) {
  return room.seats.find(s => s && s.token === token) || null;
}

function serializeRoomForViewer(room, viewerToken) {
  const mySeat = getSeatByToken(room, viewerToken);
  const mySeatIndex = mySeat ? mySeat.seatIndex : -1;

  const lobbySeats = room.seats.map((s, idx) => {
    if (!s) return null;
    return {
      seatIndex: idx,
      name: s.name,
      isBot: s.isBot,
      style: s.style,
      avatar: s.avatar,
      connected: s.isBot ? true : s.connected,
      isHost: s.token === room.hostToken,
      isMe: s.token === viewerToken
    };
  });

  let gameView = null;
  if (room.game) {
    const g = room.game;
    const isShowdown = g.stage === STAGES.SHOWDOWN || g.stage === STAGES.GAME_OVER;
    const wonByFold = isShowdown && g.getInHandPlayers().length === 1;

    // Map engine player id -> seatIndex
    const playersView = g.players.map((p, idx) => {
      const seatInfo = room.seats[p.seatIndex];
      const isMe = seatInfo && seatInfo.token === viewerToken;
      const revealCards = isMe || (isShowdown && !wonByFold && !p.folded && !p.out);

      const cards = p.cards.map(c => (revealCards ? c : { hidden: true }));

      // Live hand label for the viewer's own cards
      let myHandLabel = '';
      if (isMe && !p.folded && !p.out && p.cards.length === 2) {
        const evalRes = Evaluator.evaluateBestHand([...p.cards, ...g.communityCards]);
        if (evalRes) myHandLabel = evalRes.detail;
      }

      return {
        id: idx,
        seatIndex: p.seatIndex,
        name: p.name,
        isBot: p.isBot,
        avatar: p.avatar,
        connected: seatInfo ? (seatInfo.isBot ? true : seatInfo.connected) : false,
        isHost: seatInfo ? seatInfo.token === room.hostToken : false,
        isMe,
        chips: p.chips,
        cards,
        bet: p.bet,
        totalContribution: p.totalContribution,
        folded: p.folded,
        allIn: p.allIn,
        out: p.out,
        lastAction: p.lastAction,
        handDetail: revealCards && p.handResult ? p.handResult.detail : myHandLabel
      };
    });

    const myEngineIdx = playersView.findIndex(p => p.isMe);
    const legalActions =
      myEngineIdx >= 0 && g.currentTurn === myEngineIdx ? g.getLegalActions(myEngineIdx) : null;

    gameView = {
      stage: g.stage,
      stageLabel: STAGE_LABELS[g.stage] || g.stage,
      handNumber: g.handNumber,
      dealerIndex: g.dealerIndex,
      sbIndex: g.sbIndex,
      bbIndex: g.bbIndex,
      currentTurn: g.currentTurn,
      currentBet: g.currentBet,
      smallBlind: g.smallBlind,
      bigBlind: g.bigBlind,
      totalPot: g.getTotalPot(),
      pots: g.pots,
      communityCards: g.communityCards,
      players: playersView,
      myEngineIndex: myEngineIdx,
      legalActions,
      winners: g.winners,
      winningCardIds: Array.from(g.winningCardIds),
      turnDeadline: room.turnDeadline,
      turnTimeoutSec: Math.round(TURN_TIMEOUT_MS / 1000),
      logs: g.logs.slice(0, 30)
    };
  }

  return {
    code: room.code,
    status: room.status,
    settings: room.settings,
    isHost: viewerToken === room.hostToken,
    mySeatIndex,
    seats: lobbySeats,
    game: gameView,
    chat: room.chat.slice(-25)
  };
}

function broadcastRoom(room) {
  // Send personalized state to every connected human in the room (and spectators)
  const roomSockets = io.sockets.adapter.rooms.get(room.code);
  if (!roomSockets) return;
  for (const socketId of roomSockets) {
    const sock = io.sockets.sockets.get(socketId);
    if (!sock) continue;
    const viewerToken = sock.data.playerToken || null;
    sock.emit('room_state', serializeRoomForViewer(room, viewerToken));
  }
}

function clearRoomTimers(room) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
  if (room.turnTimer) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
  }
  room.turnDeadline = null;
}

function scheduleNextTurn(room) {
  clearRoomTimers(room);
  const g = room.game;
  if (!g) return;
  if (g.stage === STAGES.SHOWDOWN || g.stage === STAGES.GAME_OVER || g.stage === STAGES.IDLE) {
    return;
  }
  if (g.currentTurn < 0) return;

  const activePlayer = g.players[g.currentTurn];
  if (!activePlayer) return;

  if (activePlayer.isBot) {
    const delay = 700 + Math.floor(Math.random() * 550);
    room.botTimer = setTimeout(() => {
      room.botTimer = null;
      if (!room.game || room.game.currentTurn !== activePlayer.id) return;

      const decision = PokerAI.decideAction(room.game, activePlayer.id);
      const prevBet = activePlayer.bet;
      const res = room.game.performAction(activePlayer.id, decision.type, decision.amount || 0);
      if (!res.ok) {
        const legal = room.game.getLegalActions(activePlayer.id);
        if (legal && legal.canCheck) {
          room.game.performAction(activePlayer.id, 'check');
        } else {
          room.game.performAction(activePlayer.id, 'fold');
        }
      }
      const deltaChips = Math.max(0, activePlayer.bet - prevBet);
      io.to(room.code).emit('action_fx', {
        playerId: activePlayer.id,
        action: decision.type,
        amount: deltaChips || decision.amount || 0
      });
      io.to(room.code).emit('sound_event', { action: decision.type });
      if (room.game.stage === STAGES.SHOWDOWN || room.game.stage === STAGES.GAME_OVER) {
        io.to(room.code).emit('action_fx', {
          action: 'win',
          winnerIds: (room.game.winners || []).map(w => w.playerId)
        });
        io.to(room.code).emit('sound_event', { action: 'win' });
      }
      scheduleNextTurn(room);
      broadcastRoom(room);
    }, delay);
  } else {
    // Human player: enforce 2-minute turn deadline
    room.turnDeadline = Date.now() + TURN_TIMEOUT_MS;
    const expectedTurn = activePlayer.id;
    const expectedHand = g.handNumber;
    const expectedStage = g.stage;

    room.turnTimer = setTimeout(() => {
      room.turnTimer = null;
      room.turnDeadline = null;
      if (!room.game) return;
      if (
        room.game.currentTurn !== expectedTurn ||
        room.game.handNumber !== expectedHand ||
        room.game.stage !== expectedStage
      ) {
        return;
      }

      const legal = room.game.getLegalActions(expectedTurn);
      const autoAction = legal && legal.canCheck ? 'check' : 'fold';
      room.game.addLog(
        `⏰ ${activePlayer.name} hết giờ (2 phút) — tự động ${autoAction === 'check' ? 'Xem bài' : 'Bỏ bài'}`,
        autoAction
      );
      room.game.performAction(expectedTurn, autoAction);
      io.to(room.code).emit('sound_event', { action: autoAction });
      if (room.game.stage === STAGES.SHOWDOWN || room.game.stage === STAGES.GAME_OVER) {
        io.to(room.code).emit('sound_event', { action: 'win' });
      }
      scheduleNextTurn(room);
      broadcastRoom(room);
    }, TURN_TIMEOUT_MS);
  }
}

function startMatchInRoom(room) {
  const occupied = room.seats.filter(Boolean);
  if (occupied.length < 2) {
    return { ok: false, error: 'Cần ít nhất 2 người chơi (hoặc thêm Bot) để bắt đầu.' };
  }

  const playersConfig = occupied.map(s => ({
    name: s.name,
    isBot: s.isBot,
    style: s.style,
    avatar: s.avatar
  }));

  const game = new PokerGame({
    startingChips: room.settings.startingChips,
    smallBlind: room.settings.smallBlind,
    bigBlind: room.settings.bigBlind,
    mode: 'online',
    players: playersConfig
  });

  // Attach seatIndex to each engine player
  occupied.forEach((s, idx) => {
    game.players[idx].seatIndex = s.seatIndex;
  });

  room.game = game;
  room.status = 'playing';
  game.startNewHand();
  io.to(room.code).emit('sound_event', { action: 'deal' });
  scheduleNextTurn(room);
  broadcastRoom(room);
  return { ok: true };
}

io.on('connection', socket => {
  socket.on('create_room', (payload = {}, cb) => {
    if (!allowRate(socket, 'create_room', 2, 15000)) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Thao tác quá nhanh, vui lòng chờ vài giây.' });
      return;
    }
    if (!evictOneAbandonedRoomIfFull()) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Máy chủ đang đầy phòng, vui lòng thử lại sau.' });
      return;
    }
    const cleanName = String(payload?.playerName || 'Người chơi 1').trim().slice(0, 18) || 'Người chơi 1';
    const token = generateToken();
    const room = createRoomState(cleanName, token, socket.id);

    socket.data.roomCode = room.code;
    socket.data.playerToken = token;
    socket.join(room.code);

    if (typeof cb === 'function') {
      cb({ ok: true, code: room.code, token });
    }
    broadcastRoom(room);
  });

  socket.on('join_room', (payload = {}, cb) => {
    if (!allowRate(socket, 'join_room', 8, 10000)) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Thao tác quá nhanh, vui lòng thử lại sau.' });
      return;
    }
    const { code, playerName, token } = payload || {};
    const roomCode = String(code || '').trim().toUpperCase();
    const room = rooms.get(roomCode);
    if (!room) {
      if (typeof cb === 'function') cb({ ok: false, error: `Không tìm thấy phòng "${roomCode}".` });
      return;
    }

    // Check reconnect by token
    if (token) {
      const existing = getSeatByToken(room, token);
      if (existing) {
        existing.socketId = socket.id;
        existing.connected = true;
        socket.data.roomCode = room.code;
        socket.data.playerToken = token;
        socket.join(room.code);
        if (typeof cb === 'function') cb({ ok: true, code: room.code, token, reconnected: true });
        broadcastRoom(room);
        return;
      }
    }

    if (room.status === 'playing') {
      if (typeof cb === 'function') {
        cb({ ok: false, error: 'Phòng đang trong ván đấu. Hãy chờ chủ phòng mở ván mới!' });
      }
      return;
    }

    const emptyIdx = room.seats.findIndex(s => s === null);
    if (emptyIdx === -1) {
      if (typeof cb === 'function') cb({ ok: false, error: `Phòng đã đủ ${MAX_PLAYERS} người chơi!` });
      return;
    }

    const cleanName = String(playerName || `Người chơi ${emptyIdx + 1}`).trim().slice(0, 18) || `Người chơi ${emptyIdx + 1}`;
    const newToken = generateToken();
    room.seats[emptyIdx] = {
      seatIndex: emptyIdx,
      token: newToken,
      socketId: socket.id,
      name: cleanName,
      isBot: false,
      style: 'human',
      avatar: HUMAN_AVATARS[emptyIdx % HUMAN_AVATARS.length],
      connected: true
    };

    socket.data.roomCode = room.code;
    socket.data.playerToken = newToken;
    socket.join(room.code);

    room.chat.push({
      sender: 'Hệ thống',
      text: `${cleanName} đã vào phòng!`,
      system: true
    });

    if (typeof cb === 'function') cb({ ok: true, code: room.code, token: newToken });
    broadcastRoom(room);
  });

  socket.on('add_bot', (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerToken !== room.hostToken || room.status !== 'lobby') {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chỉ chủ phòng mới thêm được Bot ở sảnh chờ.' });
      return;
    }
    const emptyIdx = room.seats.findIndex(s => s === null);
    if (emptyIdx === -1) {
      if (typeof cb === 'function') cb({ ok: false, error: `Bàn đã đủ ${MAX_PLAYERS} người.` });
      return;
    }
    const existingBotCount = room.seats.filter(s => s && s.isBot).length;
    const preset = BOT_PRESETS[existingBotCount % BOT_PRESETS.length];
    room.seats[emptyIdx] = {
      seatIndex: emptyIdx,
      token: `bot_${generateToken()}`,
      socketId: null,
      name: preset.name,
      isBot: true,
      style: preset.style,
      avatar: preset.avatar,
      connected: true
    };
    if (typeof cb === 'function') cb({ ok: true });
    broadcastRoom(room);
  });

  socket.on('remove_seat', ({ seatIndex }, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerToken !== room.hostToken || room.status !== 'lobby') {
      if (typeof cb === 'function') cb({ ok: false, error: 'Không có quyền thực hiện.' });
      return;
    }
    const seat = room.seats[seatIndex];
    if (!seat || seat.token === room.hostToken) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Không thể xóa chủ phòng.' });
      return;
    }
    if (!seat.isBot && seat.socketId) {
      const targetSocket = io.sockets.sockets.get(seat.socketId);
      if (targetSocket) {
        targetSocket.emit('kicked', { reason: 'Bạn đã được chủ phòng mời khỏi ghế.' });
        targetSocket.leave(room.code);
        targetSocket.data.roomCode = null;
      }
    }
    room.seats[seatIndex] = null;
    if (typeof cb === 'function') cb({ ok: true });
    broadcastRoom(room);
  });

  socket.on('update_settings', (payload = {}, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerToken !== room.hostToken || room.status !== 'lobby') {
      if (typeof cb === 'function') cb({ ok: false });
      return;
    }
    const chips = Number(payload?.startingChips);
    const sb = Number(payload?.smallBlind);
    const bb = Number(payload?.bigBlind);
    if (Number.isInteger(chips) && chips >= 200 && chips <= 10000) {
      room.settings.startingChips = chips;
    }
    if (Number.isInteger(sb) && Number.isInteger(bb) && sb >= 5 && bb >= sb * 2 && bb <= 1000) {
      room.settings.smallBlind = sb;
      room.settings.bigBlind = bb;
    }
    if (typeof cb === 'function') cb({ ok: true });
    broadcastRoom(room);
  });

  socket.on('start_game', (_, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerToken !== room.hostToken) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chỉ chủ phòng mới có thể bắt đầu.' });
      return;
    }
    const res = startMatchInRoom(room);
    if (typeof cb === 'function') cb(res);
  });

  socket.on('player_action', (payload = {}, cb) => {
    if (!allowRate(socket, 'action', 12, 5000)) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Thao tác quá nhanh.' });
      return;
    }
    const type = String(payload?.type || '');
    const amount = payload?.amount !== undefined ? Number(payload.amount) : 0;
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chưa có ván đấu.' });
      return;
    }
    const g = room.game;
    const seat = getSeatByToken(room, socket.data.playerToken);
    if (!seat) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Bạn không ngồi trong bàn.' });
      return;
    }
    const engineIdx = g.players.findIndex(p => p.seatIndex === seat.seatIndex);
    if (engineIdx < 0 || engineIdx !== g.currentTurn) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chưa tới lượt của bạn.' });
      return;
    }

    const prevBet = g.players[engineIdx].bet;
    const res = g.performAction(engineIdx, type, amount || 0);
    if (!res.ok) {
      if (typeof cb === 'function') cb(res);
      return;
    }

    const deltaChips = Math.max(0, g.players[engineIdx].bet - prevBet);
    io.to(room.code).emit('action_fx', {
      playerId: engineIdx,
      action: type,
      amount: deltaChips || amount || 0
    });
    io.to(room.code).emit('sound_event', { action: type });
    if (g.stage === STAGES.SHOWDOWN || g.stage === STAGES.GAME_OVER) {
      io.to(room.code).emit('action_fx', {
        action: 'win',
        winnerIds: (g.winners || []).map(w => w.playerId)
      });
      io.to(room.code).emit('sound_event', { action: 'win' });
    }
    if (typeof cb === 'function') cb({ ok: true });
    scheduleNextTurn(room);
    broadcastRoom(room);
  });

  socket.on('next_hand', (_, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.game) return;
    if (room.game.stage !== STAGES.SHOWDOWN) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Ván hiện tại chưa kết thúc.' });
      return;
    }
    room.game.startNewHand();
    io.to(room.code).emit('sound_event', { action: 'deal' });
    if (typeof cb === 'function') cb({ ok: true });
    scheduleNextTurn(room);
    broadcastRoom(room);
  });

  socket.on('leave_room', (_, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) {
      if (typeof cb === 'function') cb({ ok: true });
      return;
    }

    const token = socket.data.playerToken;
    const seat = getSeatByToken(room, token);
    socket.leave(room.code);
    socket.data.roomCode = null;
    socket.data.playerToken = null;

    if (seat) {
      const leavingName = seat.name;
      if (room.status === 'playing' && room.game) {
        const engineIdx = room.game.players.findIndex(p => p.seatIndex === seat.seatIndex);
        if (engineIdx >= 0) {
          room.game.leavePlayer(engineIdx);
        }
      }

      room.seats[seat.seatIndex] = null;
      room.chat.push({
        sender: 'Hệ thống',
        text: `${leavingName} đã thoát khỏi phòng.`,
        system: true
      });

      // Transfer host if host left
      if (room.hostToken === token) {
        const nextHuman = room.seats.find(s => s && !s.isBot);
        if (nextHuman) {
          room.hostToken = nextHuman.token;
          room.chat.push({
            sender: 'Hệ thống',
            text: `${nextHuman.name} trở thành chủ phòng mới.`,
            system: true
          });
        } else {
          // No human players left -> clean up room
          clearRoomTimers(room);
          rooms.delete(room.code);
          if (typeof cb === 'function') cb({ ok: true });
          return;
        }
      }

      scheduleNextTurn(room);
      broadcastRoom(room);
    }

    if (typeof cb === 'function') cb({ ok: true });
  });

  socket.on('restart_match', (_, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerToken !== room.hostToken) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chỉ chủ phòng mới có thể chơi lại.' });
      return;
    }
    const res = startMatchInRoom(room);
    if (typeof cb === 'function') cb(res);
  });

  socket.on('back_to_lobby', (_, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || socket.data.playerToken !== room.hostToken) {
      if (typeof cb === 'function') cb({ ok: false, error: 'Chỉ chủ phòng mới quay lại sảnh được.' });
      return;
    }
    clearRoomTimers(room);
    room.game = null;
    room.status = 'lobby';
    if (typeof cb === 'function') cb({ ok: true });
    broadcastRoom(room);
  });

  socket.on('send_chat', (payload = {}) => {
    if (!allowRate(socket, 'chat', 5, 5000)) return;
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = getSeatByToken(room, socket.data.playerToken);
    if (!seat) return;
    const clean = String(payload?.text || '').trim().slice(0, 120);
    if (!clean) return;
    const msg = {
      sender: seat.name,
      avatar: seat.avatar,
      text: clean,
      system: false
    };
    room.chat.push(msg);
    if (room.chat.length > 40) room.chat.shift();
    // Emit chat-only event so clients don't re-render the entire poker table
    io.to(room.code).emit('chat_update', room.chat.slice(-25));
  });

  socket.on('disconnect', () => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return;
    const seat = getSeatByToken(room, socket.data.playerToken);
    if (seat) {
      seat.connected = false;
      broadcastRoom(room);
    }
  });
});

// Cleanup idle rooms older than 6 hours
setInterval(() => {
  const cutoff = Date.now() - 6 * 60 * 60 * 1000;
  for (const [code, room] of rooms.entries()) {
    const anyConnected = room.seats.some(s => s && !s.isBot && s.connected);
    if (!anyConnected && room.createdAt < cutoff) {
      clearRoomTimers(room);
      rooms.delete(code);
    }
  }
}, 30 * 60 * 1000);

server.listen(PORT, () => {
  console.log(`Poker 4P Online server running at http://localhost:${PORT}`);
});
