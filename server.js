/**
 * server.js
 * Servidor Node.js autoritativo: Socket.io para estado de jogo + sinalização WebRTC
 * (o áudio em si viaja P2P entre clientes, o servidor só troca as "cartas de visita" SDP/ICE).
 *
 * Responsabilidades:
 *  - Gestão de salas/lobbies (até MAX_PLAYERS por sala)
 *  - Votação de mapa + modo de jogo no lobby
 *  - Temporizador de partida de 5 minutos
 *  - 4 modos: 1 Assassino, 2 Assassinos, Infeção, Caçada Inversa
 *  - Validação de hits (distância + cooldown) -- nunca confia no "acertei" do cliente
 *  - Relay de posições 3D a alta frequência
 *
 * Correr com: npm install express socket.io && node server.js
 */

const express = require("express");
const http = require("http");
const path = require("path");
const { Server } = require("socket.io");
const MonstersDB = require("./monsters.js");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(express.static(path.join(__dirname)));

const PORT = process.env.PORT || 3000;
const MAX_PLAYERS = 8;
const MATCH_DURATION_MS = 5 * 60 * 1000; // 5 minutos, conforme exigido
const LOBBY_COUNTDOWN_MS = 15 * 1000;
const MAPS = ["Supermercado Abandonado", "Floresta Densa", "Caverna Subterrânea", "The Backrooms (Nível 0)", "Laboratório Secreto"];
const MODES = ["1_assassino", "2_assassinos", "infecao", "cacada_inversa"];

/** @type {Map<string, Room>} */
const rooms = new Map();

function makeRoomId() {
  return Math.random().toString(36).slice(2, 7).toUpperCase();
}

class Room {
  constructor(id) {
    this.id = id;
    this.players = new Map(); // socketId -> playerState
    this.phase = "lobby"; // lobby | countdown | playing | ended
    this.votes = { map: {}, mode: {} };
    this.selectedMap = MAPS[0];
    this.selectedMode = MODES[0];
    this.matchEndsAt = null;
    this.timer = null;
  }

  broadcastState() {
    io.to(this.id).emit("room:state", this.publicState());
  }

  publicState() {
    return {
      id: this.id,
      phase: this.phase,
      players: Array.from(this.players.values()).map(p => ({
        id: p.id, name: p.name, ready: p.ready, role: p.role,
        monsterId: p.monsterId, skin: p.skin, lives: p.lives, dead: p.dead
      })),
      selectedMap: this.selectedMap,
      selectedMode: this.selectedMode,
      matchEndsAt: this.matchEndsAt
    };
  }

  tallyVotes(kind, options) {
    const counts = {};
    options.forEach(o => counts[o] = 0);
    Object.values(this.votes[kind]).forEach(v => { if (counts[v] !== undefined) counts[v]++; });
    let best = options[0], bestCount = -1;
    for (const o of options) if (counts[o] > bestCount) { bestCount = counts[o]; best = o; }
    return best;
  }

  assignRoles() {
    const ids = Array.from(this.players.keys());
    shuffle(ids);
    const mode = this.selectedMode;
    this.players.forEach(p => { p.role = "survivor"; p.dead = false; p.lives = 4; p.monsterId = null; });

    if (mode === "1_assassino") {
      const killerId = ids[0];
      this.setKiller(killerId);
    } else if (mode === "2_assassinos") {
      // garante que fica sempre pelo menos 1 sobrevivente, mesmo com poucos jogadores
      const killerCount = Math.min(2, Math.max(1, ids.length - 1));
      for (let i = 0; i < killerCount; i++) this.setKiller(ids[i]);
    } else if (mode === "infecao") {
      this.setKiller(ids[0]); // só um começa infetado; infetados seguintes acontecem ao morrer
    } else if (mode === "cacada_inversa") {
      // todos exceto um são monstros; o escolhido é o super-survivor
      const chosenSurvivorId = ids[0];
      ids.forEach(id => {
        if (id !== chosenSurvivorId) this.setKiller(id);
      });
      const chosen = this.players.get(chosenSurvivorId);
      if (chosen) { chosen.superSpeed = true; chosen.lives = 6; }
    }
  }

  setKiller(id) {
    const p = this.players.get(id);
    if (!p) return;
    p.role = "killer";
    p.monsterId = p.preferredMonsterId || MonstersDB.randomMonster().id;
    p.lastAttackAt = 0;
    p.abilityCooldowns = { Q: 0, R: 0 };
  }

  startCountdown() {
    this.phase = "countdown";
    this.selectedMap = this.tallyVotes("map", MAPS);
    this.selectedMode = this.tallyVotes("mode", MODES);
    this.broadcastState();
    setTimeout(() => this.startMatch(), LOBBY_COUNTDOWN_MS);
  }

  startMatch() {
    this.phase = "playing";
    this.assignRoles();
    this.matchEndsAt = Date.now() + MATCH_DURATION_MS;
    this.broadcastState();
    io.to(this.id).emit("match:start", {
      map: this.selectedMap, mode: this.selectedMode, endsAt: this.matchEndsAt,
      players: this.publicState().players
    });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.endMatch("tempo_esgotado"), MATCH_DURATION_MS);
  }

  endMatch(reason) {
    if (this.phase === "ended") return;
    this.phase = "ended";
    clearTimeout(this.timer);
    const survivorsAlive = Array.from(this.players.values()).filter(p => p.role === "survivor" && !p.dead);
    io.to(this.id).emit("match:end", { reason, survivorsAlive: survivorsAlive.map(p => p.id) });
    setTimeout(() => {
      this.phase = "lobby";
      this.votes = { map: {}, mode: {} };
      this.broadcastState();
    }, 8000);
  }

  checkWinCondition() {
    if (this.phase !== "playing") return;
    const survivors = Array.from(this.players.values()).filter(p => p.role === "survivor");
    const aliveSurvivors = survivors.filter(p => !p.dead);
    if (this.selectedMode === "cacada_inversa") {
      if (aliveSurvivors.length === 0) this.endMatch("sobrevivente_eliminado");
      return;
    }
    if (survivors.length > 0 && aliveSurvivors.length === 0) {
      this.endMatch("todos_eliminados");
    }
  }
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

function findOrCreateRoom() {
  for (const r of rooms.values()) {
    if (r.phase === "lobby" && r.players.size < MAX_PLAYERS) return r;
  }
  const room = new Room(makeRoomId());
  rooms.set(room.id, room);
  return room;
}

io.on("connection", (socket) => {
  let room = null;

  socket.on("lobby:join", ({ name, skin, preferredMonsterId }) => {
    room = findOrCreateRoom();
    socket.join(room.id);
    room.players.set(socket.id, {
      id: socket.id, name: (name || "Jogador").slice(0, 16), skin: skin || null,
      ready: false, role: "survivor", monsterId: null, lives: 4, dead: false,
      preferredMonsterId: preferredMonsterId || null,
      position: { x: 0, y: 0, z: 0 }, rotation: { y: 0 }
    });
    socket.emit("lobby:joined", { roomId: room.id, maps: MAPS, modes: MODES, monsters: MonstersDB.MONSTERS.map(m => ({ id: m.id, name: m.name, universe: m.universe })) });
    room.broadcastState();
  });

  socket.on("lobby:vote", ({ kind, value }) => {
    if (!room || !["map", "mode"].includes(kind)) return;
    room.votes[kind][socket.id] = value;
    room.broadcastState();
  });

  socket.on("lobby:ready", (ready) => {
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p) return;
    p.ready = !!ready;
    room.broadcastState();
    const all = Array.from(room.players.values());
    if (all.length >= 2 && all.every(x => x.ready) && room.phase === "lobby") {
      room.startCountdown();
    }
  });

  // ---- Sincronização de posição em tempo real ----
  socket.on("player:move", (state) => {
    if (!room) return;
    const p = room.players.get(socket.id);
    if (!p || p.dead) return;
    p.position = state.position;
    p.rotation = state.rotation;
    p.moving = !!state.moving;
    socket.to(room.id).emit("player:moved", { id: socket.id, position: p.position, rotation: p.rotation, moving: p.moving });
  });

  // ---- Validação de ataque corpo-a-corpo (assassino) ----
  socket.on("killer:attack", ({ targetId }) => {
    if (!room || room.phase !== "playing") return;
    const killer = room.players.get(socket.id);
    const target = room.players.get(targetId);
    if (!killer || !target || killer.role !== "killer" || target.dead) return;

    const monster = MonstersDB.getMonster(killer.monsterId);
    if (!monster) return;
    const now = Date.now();
    const cooldown = killer.attackCooldownOverride || monster.attackCooldown;
    if (now - (killer.lastAttackAt || 0) < cooldown) return; // cliente a mentir sobre cooldown
    const d = distance(killer.position, target.position);
    if (d > monster.attackRange + 0.5) return; // margem de latência, mas servidor manda

    killer.lastAttackAt = now;
    const dmg = 1 + (killer.nextHitBonusDamage || 0);
    killer.nextHitBonusDamage = 0;
    target.lives -= dmg;
    io.to(room.id).emit("player:hit", { targetId, livesLeft: target.lives, by: socket.id });

    if (target.lives <= 0) {
      target.dead = true;
      target.role === "survivor" && io.to(room.id).emit("player:eliminated", { id: targetId });
      if (room.selectedMode === "infecao") {
        // sobrevivente eliminado torna-se monstro
        room.setKiller(targetId);
        target.dead = false;
        io.to(room.id).emit("player:infected", { id: targetId, monsterId: target.monsterId });
      }
      room.broadcastState();
      room.checkWinCondition();
    } else {
      target.escapeBoostUntil = now + 1000; // speed boost de fuga após levar golpe
      io.to(targetId).emit("player:escapeBoost", { durationMs: 1000 });
    }
  });

  // ---- Habilidades Q/R: servidor valida cooldown, cliente executa o efeito ----
  socket.on("killer:ability", ({ key }) => {
    if (!room || room.phase !== "playing" || !["Q", "R"].includes(key)) return;
    const killer = room.players.get(socket.id);
    if (!killer || killer.role !== "killer") return;
    const monster = MonstersDB.getMonster(killer.monsterId);
    if (!monster) return;
    const ability = monster.abilities[key];
    const now = Date.now();
    killer.abilityCooldowns = killer.abilityCooldowns || { Q: 0, R: 0 };
    if (now - killer.abilityCooldowns[key] < ability.cooldown) return;
    killer.abilityCooldowns[key] = now;
    io.to(room.id).emit("killer:abilityUsed", { by: socket.id, key, monsterId: killer.monsterId });
  });

  // ---- Sinalização WebRTC (voz por proximidade P2P) ----
  socket.on("voice:signal", ({ to, data }) => {
    io.to(to).emit("voice:signal", { from: socket.id, data });
  });

  // ---- Chat de texto do lobby ----
  socket.on("chat:message", (text) => {
    if (!room) return;
    const p = room.players.get(socket.id);
    io.to(room.id).emit("chat:message", { from: p ? p.name : "???", text: String(text).slice(0, 200) });
  });

  socket.on("disconnect", () => {
    if (!room) return;
    room.players.delete(socket.id);
    io.to(room.id).emit("player:left", { id: socket.id });
    if (room.players.size === 0) {
      clearTimeout(room.timer);
      rooms.delete(room.id);
    } else {
      room.broadcastState();
      room.checkWinCondition();
    }
  });
});

function distance(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

server.listen(PORT, () => {
  console.log(`[horror-game] servidor a correr em http://localhost:${PORT}`);
});
