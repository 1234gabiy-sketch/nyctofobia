/**
 * network_voice.js
 * - Cliente Socket.io: sincronização de posições 3D de todos os jogadores.
 * - Voice chat P2P nativo via WebRTC (getUserMedia + RTCPeerConnection), com
 *   sinalização a passar pelo servidor (voice:signal) e áudio espacial de
 *   proximidade calculado localmente (Web Audio PannerNode/GainNode) a partir
 *   das posições 3D sincronizadas.
 *
 * API pública: window.Net
 */

(function (global) {
  const Net = {
    socket: null,
    roomId: null,
    selfId: null,
    players: new Map(),        // id -> { position, rotation, moving, mesh... (preenchido por game.js) }
    peers: new Map(),          // id -> { pc, audioEl, gainNode, panner, stream }
    localStream: null,
    micMode: "ptt",            // "ptt" | "always"
    pttActive: false,
    audioCtx: null,
    listeners: {},             // event -> [callbacks]

    on(evt, cb) {
      (this.listeners[evt] = this.listeners[evt] || []).push(cb);
    },
    emit(evt, data) {
      (this.listeners[evt] || []).forEach(cb => cb(data));
    },

    connect(serverUrl) {
      this.socket = io(serverUrl || undefined);
      this.selfId = null;

      this.socket.on("connect", () => { this.selfId = this.socket.id; });

      this.socket.on("lobby:joined", (payload) => {
        this.roomId = payload.roomId;
        this.emit("lobby:joined", payload);
      });

      this.socket.on("room:state", (state) => this.emit("room:state", state));
      this.socket.on("match:start", (data) => this.emit("match:start", data));
      this.socket.on("match:end", (data) => this.emit("match:end", data));
      this.socket.on("player:moved", (data) => {
        const p = this.players.get(data.id) || {};
        p.position = data.position; p.rotation = data.rotation; p.moving = data.moving;
        this.players.set(data.id, p);
        this.emit("player:moved", data);
        this.updateVoiceSpatialization(data.id);
      });
      this.socket.on("player:hit", (data) => this.emit("player:hit", data));
      this.socket.on("player:eliminated", (data) => this.emit("player:eliminated", data));
      this.socket.on("player:infected", (data) => this.emit("player:infected", data));
      this.socket.on("player:escapeBoost", (data) => this.emit("player:escapeBoost", data));
      this.socket.on("killer:abilityUsed", (data) => this.emit("killer:abilityUsed", data));
      this.socket.on("chat:message", (data) => this.emit("chat:message", data));
      this.socket.on("player:left", (data) => {
        this.closePeer(data.id);
        this.players.delete(data.id);
        this.emit("player:left", data);
      });

      this.socket.on("voice:signal", async ({ from, data }) => {
        await this.handleSignal(from, data);
      });
    },

    joinLobby(name, skin, preferredMonsterId) {
      this.socket.emit("lobby:join", { name, skin, preferredMonsterId });
    },
    vote(kind, value) { this.socket.emit("lobby:vote", { kind, value }); },
    setReady(ready) { this.socket.emit("lobby:ready", ready); },
    sendMove(position, rotation, moving) { this.socket.emit("player:move", { position, rotation, moving }); },
    sendAttack(targetId) { this.socket.emit("killer:attack", { targetId }); },
    sendAbility(key) { this.socket.emit("killer:ability", { key }); },
    sendChat(text) { this.socket.emit("chat:message", text); },

    // ---------------- Voz por proximidade (WebRTC) ----------------

    async initMic() {
      try {
        this.localStream = await navigator.mediaDevices.getUserMedia({ audio: {
          echoCancellation: true, noiseSuppression: true, autoGainControl: true
        }});
        this.setMicEnabled(this.micMode === "always");
        this.emit("mic:ready", true);
      } catch (err) {
        console.warn("Microfone indisponível:", err);
        this.emit("mic:ready", false);
      }
    },

    setMicMode(mode) {
      this.micMode = mode; // "ptt" | "always"
      if (mode === "always") this.setMicEnabled(true);
      else this.setMicEnabled(this.pttActive);
    },

    setPTT(active) {
      this.pttActive = active;
      if (this.micMode === "ptt") this.setMicEnabled(active);
    },

    setMicEnabled(enabled) {
      if (!this.localStream) return;
      this.localStream.getAudioTracks().forEach(t => t.enabled = enabled);
      this.emit("mic:speaking", { id: this.selfId, speaking: enabled });
    },

    ensureAudioCtx() {
      if (!this.audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        this.audioCtx = new Ctx();
      }
      return this.audioCtx;
    },

    async connectToPeer(peerId) {
      if (this.peers.has(peerId) || peerId === this.selfId) return;
      const pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
      });
      const entry = { pc, audioEl: null, gainNode: null, stream: null };
      this.peers.set(peerId, entry);

      if (this.localStream) {
        this.localStream.getTracks().forEach(track => pc.addTrack(track, this.localStream));
      }

      pc.onicecandidate = (e) => {
        if (e.candidate) this.socket.emit("voice:signal", { to: peerId, data: { candidate: e.candidate } });
      };

      pc.ontrack = (e) => {
        const ctx = this.ensureAudioCtx();
        const source = ctx.createMediaStreamSource(e.streams[0]);
        const gainNode = ctx.createGain();
        gainNode.gain.value = 0; // começa mudo até calcularmos a distância
        source.connect(gainNode).connect(ctx.destination);
        entry.gainNode = gainNode;
        entry.stream = e.streams[0];
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.socket.emit("voice:signal", { to: peerId, data: { sdp: offer } });
    },

    async handleSignal(from, data) {
      let entry = this.peers.get(from);
      if (!entry) {
        const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
        entry = { pc, audioEl: null, gainNode: null, stream: null };
        this.peers.set(from, entry);
        if (this.localStream) this.localStream.getTracks().forEach(track => pc.addTrack(track, this.localStream));
        pc.onicecandidate = (e) => {
          if (e.candidate) this.socket.emit("voice:signal", { to: from, data: { candidate: e.candidate } });
        };
        pc.ontrack = (e) => {
          const ctx = this.ensureAudioCtx();
          const source = ctx.createMediaStreamSource(e.streams[0]);
          const gainNode = ctx.createGain();
          gainNode.gain.value = 0;
          source.connect(gainNode).connect(ctx.destination);
          entry.gainNode = gainNode;
          entry.stream = e.streams[0];
        };
      }
      const pc = entry.pc;
      if (data.sdp) {
        await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
        if (data.sdp.type === "offer") {
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          this.socket.emit("voice:signal", { to: from, data: { sdp: answer } });
        }
      } else if (data.candidate) {
        try { await pc.addIceCandidate(new RTCIceCandidate(data.candidate)); } catch (e) {}
      }
    },

    closePeer(id) {
      const entry = this.peers.get(id);
      if (!entry) return;
      try { entry.pc.close(); } catch (e) {}
      this.peers.delete(id);
    },

    // Volume proporcional à distância 3D entre jogador local e remoto.
    // "quem está longe não ouve; quem está perto ouve claramente"
    updateVoiceSpatialization(peerId) {
      const entry = this.peers.get(peerId);
      if (!entry || !entry.gainNode) return;
      const me = this.players.get(this.selfId);
      const other = this.players.get(peerId);
      if (!me || !other || !me.position || !other.position) return;
      const dx = me.position.x - other.position.x;
      const dy = me.position.y - other.position.y;
      const dz = me.position.z - other.position.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);

      const CLEAR_RANGE = 4;   // dentro disto, ouve-se perfeitamente
      const MAX_RANGE = 22;    // acima disto, silêncio total
      let vol;
      if (d <= CLEAR_RANGE) vol = 1;
      else if (d >= MAX_RANGE) vol = 0;
      else vol = 1 - (d - CLEAR_RANGE) / (MAX_RANGE - CLEAR_RANGE);
      vol = Math.pow(Math.max(0, Math.min(1, vol)), 1.6); // curva não-linear, mais tenso perto do limite

      entry.gainNode.gain.setTargetAtTime(vol, this.ensureAudioCtx().currentTime, 0.08);
      this.emit("voice:volume", { id: peerId, volume: vol, distance: d });
    },

    // Devia ser chamado sempre que a tua própria posição atualiza (game.js)
    updateSelfPosition(position, rotation, moving) {
      this.players.set(this.selfId, { position, rotation, moving });
      this.sendMove(position, rotation, moving);
      for (const id of this.peers.keys()) this.updateVoiceSpatialization(id);
    },

    connectAllKnownPeers() {
      for (const id of this.players.keys()) {
        if (id !== this.selfId) this.connectToPeer(id);
      }
    }
  };

  global.Net = Net;
})(window);
