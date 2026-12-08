/**
 * game.js
 * Motor principal: Three.js em Primeira Pessoa, controlos PC (WASD+Rato+PointerLock)
 * e Mobile (joystick virtual + câmara por toque + botões), sistema de 4 vidas,
 * estamina, lanterna, ataque/interação (E), habilidades (Q/R) e loop de jogo.
 * Liga-se a network_voice.js (Net), monsters.js (MonstersDB) e maps_skins.js (MapsSkins).
 */

(function () {
  const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

  const Game = {
    renderer: null, scene: null, camera: null, clock: new THREE.Clock(),
    map: null,
    isPC: !isMobile,
    role: "survivor", // "survivor" | "killer"
    monster: null,
    lives: 4,
    stamina: 100, maxStamina: 100,
    speedMultiplier: 1,
    flashlightOn: true,
    moveState: { forward: 0, right: 0, sprint: false },
    lookState: { yaw: 0, pitch: 0 },
    playerVelocity: new THREE.Vector3(),
    position: new THREE.Vector3(0, 1.6, 0),
    forward: new THREE.Vector3(0, 0, -1),
    lastAttackTime: 0,
    abilityCooldownEnd: { Q: 0, R: 0 },
    remoteMeshes: new Map(), // id -> THREE.Group
    decoys: [],
    matchEndsAt: null,
    running: false,
    skin: null,

    init(mapName, role, monsterId, skin) {
      this.skin = skin || MapsSkins.DEFAULT_SKIN;
      this.role = role;
      this.monster = monsterId ? MonstersDB.getMonster(monsterId) : null;
      this.lives = this.monster ? 999 : 4;
      this.stamina = this.maxStamina;

      this.scene = new THREE.Scene();
      this.camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 150);
      this.renderer = new THREE.WebGLRenderer({ antialias: true });
      this.renderer.shadowMap.enabled = true;
      this.renderer.setSize(window.innerWidth, window.innerHeight);
      document.getElementById("gameCanvasHolder").appendChild(this.renderer.domElement);

      this.map = new MapsSkins.GameMap(mapName, this.scene);
      this.position.set(0, 1.6, 0);

      // lanterna acoplada à câmara
      this.flashlight = new THREE.SpotLight(0xfff3d6, 1.4, 18, Math.PI / 6, 0.4, 1.4);
      this.flashlight.castShadow = false;
      this.camera.add(this.flashlight);
      this.flashlight.target.position.set(0, 0, -1);
      this.camera.add(this.flashlight.target);
      this.scene.add(this.camera);

      this.setupInput();
      this.setupNetworkHandlers();

      window.addEventListener("resize", () => {
        this.camera.aspect = window.innerWidth / window.innerHeight;
        this.camera.updateProjectionMatrix();
        this.renderer.setSize(window.innerWidth, window.innerHeight);
      });

      this.running = true;
      this.clock.start();
      this.loop();
    },

    // ---------------- INPUT ----------------
    setupInput() {
      if (this.isPC) {
        document.addEventListener("keydown", (e) => this.onKey(e.code, true));
        document.addEventListener("keyup", (e) => this.onKey(e.code, false));
        const canvas = this.renderer.domElement;
        canvas.addEventListener("click", () => canvas.requestPointerLock());
        document.addEventListener("mousemove", (e) => {
          if (document.pointerLockElement !== canvas) return;
          const sens = (window.GameSettings && window.GameSettings.sensitivity) || 0.0022;
          this.lookState.yaw -= e.movementX * sens;
          this.lookState.pitch -= e.movementY * sens;
          this.lookState.pitch = Math.max(-1.3, Math.min(1.3, this.lookState.pitch));
        });
      } else {
        this.setupMobileControls();
      }
    },

    onKey(code, down) {
      switch (code) {
        case "KeyW": this.moveState.forward = down ? 1 : (this.moveState.forward === 1 ? 0 : this.moveState.forward); break;
        case "KeyS": this.moveState.forward = down ? -1 : (this.moveState.forward === -1 ? 0 : this.moveState.forward); break;
        case "KeyA": this.moveState.right = down ? -1 : (this.moveState.right === -1 ? 0 : this.moveState.right); break;
        case "KeyD": this.moveState.right = down ? 1 : (this.moveState.right === 1 ? 0 : this.moveState.right); break;
        case "ShiftLeft": this.moveState.sprint = down; break;
        case "KeyE": if (down) this.onInteractOrAttack(); break;
        case "KeyQ": if (down) this.onAbility("Q"); break;
        case "KeyR": if (down) this.onAbility("R"); break;
        case "KeyV": case "KeyT":
          if (window.Net) window.Net.setPTT(down);
          break;
      }
    },

    setupMobileControls() {
      const joyZone = document.getElementById("joystickZone");
      const joyStick = document.getElementById("joystickStick");
      let joyActive = false, joyOrigin = { x: 0, y: 0 };

      const handleStart = (e) => {
        joyActive = true;
        const t = e.touches ? e.touches[0] : e;
        joyOrigin = { x: t.clientX, y: t.clientY };
      };
      const handleMove = (e) => {
        if (!joyActive) return;
        const t = e.touches ? e.touches[0] : e;
        let dx = t.clientX - joyOrigin.x;
        let dy = t.clientY - joyOrigin.y;
        const maxR = 45;
        const len = Math.hypot(dx, dy);
        if (len > maxR) { dx = dx / len * maxR; dy = dy / len * maxR; }
        joyStick.style.transform = `translate(${dx}px, ${dy}px)`;
        this.moveState.forward = -dy / maxR;
        this.moveState.right = dx / maxR;
      };
      const handleEnd = () => {
        joyActive = false;
        joyStick.style.transform = `translate(0px, 0px)`;
        this.moveState.forward = 0; this.moveState.right = 0;
      };
      joyZone.addEventListener("touchstart", handleStart, { passive: true });
      joyZone.addEventListener("touchmove", handleMove, { passive: true });
      joyZone.addEventListener("touchend", handleEnd);

      // câmara por toque (lado direito do ecrã)
      const lookZone = document.getElementById("lookZone");
      let lookTouchId = null, lastX = 0, lastY = 0;
      lookZone.addEventListener("touchstart", (e) => {
        const t = e.changedTouches[0];
        lookTouchId = t.identifier; lastX = t.clientX; lastY = t.clientY;
      }, { passive: true });
      lookZone.addEventListener("touchmove", (e) => {
        for (const t of e.changedTouches) {
          if (t.identifier !== lookTouchId) continue;
          const dx = t.clientX - lastX, dy = t.clientY - lastY;
          lastX = t.clientX; lastY = t.clientY;
          const sens = 0.0045;
          this.lookState.yaw -= dx * sens;
          this.lookState.pitch -= dy * sens;
          this.lookState.pitch = Math.max(-1.3, Math.min(1.3, this.lookState.pitch));
        }
      }, { passive: true });
      lookZone.addEventListener("touchend", (e) => {
        for (const t of e.changedTouches) if (t.identifier === lookTouchId) lookTouchId = null;
      });

      document.getElementById("btnSprint").addEventListener("touchstart", () => this.moveState.sprint = true);
      document.getElementById("btnSprint").addEventListener("touchend", () => this.moveState.sprint = false);
      document.getElementById("btnAttack").addEventListener("touchstart", () => this.onInteractOrAttack());
      document.getElementById("btnAbilityQ").addEventListener("touchstart", () => this.onAbility("Q"));
      document.getElementById("btnAbilityR").addEventListener("touchstart", () => this.onAbility("R"));
      const micBtn = document.getElementById("btnMic");
      micBtn.addEventListener("touchstart", () => window.Net && window.Net.setPTT(true));
      micBtn.addEventListener("touchend", () => window.Net && window.Net.setPTT(false));
    },

    // ---------------- COMBATE / INTERAÇÃO ----------------
    onInteractOrAttack() {
      if (this.role === "killer") this.tryAttack();
      else this.tryInteract();
    },

    tryAttack() {
      const now = performance.now();
      const cooldown = this._attackCooldownOverride || (this.monster ? this.monster.attackCooldown : 1500);
      if (now - this.lastAttackTime < cooldown) return;
      this.lastAttackTime = now;
      this.playAttackAnim();

      // encontra alvo mais próximo na direção da câmara dentro do alcance
      let bestId = null, bestD = Infinity;
      const range = this.monster ? this.monster.attackRange : 2.2;
      for (const [id, remote] of this.remoteMeshes.entries()) {
        const d = this.position.distanceTo(remote.position);
        if (d <= range + 0.6 && d < bestD) { bestD = d; bestId = id; }
      }
      if (bestId && window.Net) window.Net.sendAttack(bestId);
    },

    tryInteract() {
      // interação genérica: abrir/fechar portas próximas, entrar em esconderijo
      if (!this.map) return;
      for (const door of this.map.doors) {
        if (door.destroyed) continue;
        if (door.position.distanceTo(this.position) < 2.2) { door.open = !door.open; door.mesh.visible = !door.open; return; }
      }
    },

    onAbility(key) {
      if (this.role !== "killer" || !this.monster) return;
      const now = performance.now();
      if (now < (this.abilityCooldownEnd[key] || 0)) return;
      const ability = this.monster.abilities[key];
      this.abilityCooldownEnd[key] = now + ability.cooldown;
      if (window.Net) window.Net.sendAbility(key);
      this.executeAbility(key, this.monster.id);
      this.showAbilityFeedback(key, ability);
    },

    executeAbility(key, monsterId) {
      const monster = MonstersDB.getMonster(monsterId);
      if (!monster) return;
      const ctx = this.buildAbilityContext();
      monster.abilities[key].execute(ctx);
    },

    buildAbilityContext() {
      const self = this;
      const survivors = Array.from(this.remoteMeshes.entries()).map(([id, mesh]) => ({
        id, position: mesh.position, dead: false, forward: new THREE.Vector3(0, 0, -1), moving: true,
        speedMultiplier: 1
      }));
      return {
        killer: { position: this.position, forward: this.forward, speedMultiplier: 1 },
        survivors,
        map: this.map,
        spawnDecoys: (pos, n, ttl) => self.spawnDecoys(pos, n, ttl),
        playFakeSurvivorSound: (pos) => self.playPositionalBeep(pos, 300),
        damageSurvivor: () => {},
        stealthUntil: 0,
        shakeCamera: () => self.shakeScreen(400),
        addStaticEffect: () => {},
        addVHSDistortion: () => self.flashDistortion(),
      };
    },

    spawnDecoys(origin, n, ttl) {
      for (let i = 0; i < n; i++) {
        const mesh = MapsSkins.buildCharacterMesh(MapsSkins.DEFAULT_SKIN);
        mesh.position.copy(origin);
        this.scene.add(mesh);
        const dir = new THREE.Vector3(Math.random() - 0.5, 0, Math.random() - 0.5).normalize();
        const decoy = { mesh, dir, speed: 3.5, until: performance.now() + ttl };
        this.decoys.push(decoy);
        setTimeout(() => { this.scene.remove(mesh); this.decoys = this.decoys.filter(d => d !== decoy); }, ttl);
      }
    },

    playPositionalBeep() { /* feedback sonoro sintetizado opcional */ },
    shakeScreen(ms) {
      const el = this.renderer.domElement;
      el.classList.add("screenShake");
      setTimeout(() => el.classList.remove("screenShake"), ms);
    },
    flashDistortion() {
      const el = document.getElementById("distortionOverlay");
      if (!el) return;
      el.style.opacity = "1";
      setTimeout(() => el.style.opacity = "0", 600);
    },

    playAttackAnim() {
      // pequena animação de braço, puramente cosmética local
    },

    showAbilityFeedback(key, ability) {
      const el = document.getElementById("abilityFeedback");
      if (!el) return;
      el.textContent = `${key}: ${ability.name}`;
      el.style.opacity = "1";
      setTimeout(() => el.style.opacity = "0", 1500);
    },

    // ---------------- REDE ----------------
    setupNetworkHandlers() {
      if (!window.Net) return;
      Net.on("player:moved", (data) => this.updateRemotePlayer(data.id, data.position, data.rotation));
      Net.on("player:left", (data) => {
        const mesh = this.remoteMeshes.get(data.id);
        if (mesh) { this.scene.remove(mesh); this.remoteMeshes.delete(data.id); }
      });
      Net.on("player:hit", (data) => {
        if (data.targetId === Net.selfId) {
          this.lives = data.livesLeft;
          this.updateHUD();
          this.shakeScreen(300);
        }
      });
      Net.on("player:escapeBoost", (data) => {
        this.speedMultiplier = 1.6;
        setTimeout(() => this.speedMultiplier = 1, data.durationMs);
      });
      Net.on("match:end", (data) => this.onMatchEnd(data));
    },

    updateRemotePlayer(id, position, rotation) {
      let mesh = this.remoteMeshes.get(id);
      if (!mesh) {
        mesh = MapsSkins.buildCharacterMesh(MapsSkins.DEFAULT_SKIN);
        this.scene.add(mesh);
        this.remoteMeshes.set(id, mesh);
      }
      mesh.position.set(position.x, position.y, position.z);
      mesh.rotation.y = rotation.y;
    },

    onMatchEnd(data) {
      this.running = false;
      document.dispatchEvent(new CustomEvent("match:ended", { detail: data }));
    },

    // ---------------- LOOP ----------------
    loop() {
      if (!this.running) return;
      requestAnimationFrame(() => this.loop());
      const dt = Math.min(this.clock.getDelta(), 0.1);
      this.update(dt);
      this.renderer.render(this.scene, this.camera);
    },

    update(dt) {
      // orientação
      this.camera.rotation.order = "YXZ";
      this.camera.rotation.y = this.lookState.yaw;
      this.camera.rotation.x = this.lookState.pitch;
      this.forward.set(0, 0, -1).applyEuler(new THREE.Euler(0, this.lookState.yaw, 0));

      // movimento relativo à câmara (yaw apenas, FPS clássico)
      const moveDir = new THREE.Vector3();
      const fwd = new THREE.Vector3(Math.sin(this.lookState.yaw) * -1, 0, Math.cos(this.lookState.yaw) * -1);
      const right = new THREE.Vector3(fwd.z, 0, -fwd.x);
      moveDir.addScaledVector(fwd, this.moveState.forward);
      moveDir.addScaledVector(right, this.moveState.right);
      if (moveDir.lengthSq() > 0) moveDir.normalize();

      const baseSpeed = this.monster ? this.monster.speed : 4.0;
      const sprinting = this.moveState.sprint && this.stamina > 0 && moveDir.lengthSq() > 0;
      let speed = baseSpeed * (sprinting ? 1.6 : 1) * this.speedMultiplier;

      // estamina
      const infinite = this.monster && this.monster.id && (this.monster._infiniteStaminaUntil || 0) > performance.now();
      if (sprinting && !infinite) {
        this.stamina = Math.max(0, this.stamina - dt * 28);
      } else if (!sprinting) {
        this.stamina = Math.min(this.maxStamina, this.stamina + dt * 14);
      }

      const next = this.position.clone().addScaledVector(moveDir, speed * dt);
      if (!this.map || !this.map.collidesWithWalls(next, 0.4)) {
        this.position.copy(next);
      }
      this.camera.position.copy(this.position);

      // decoys (clones ilusórios do Pennywise)
      for (const d of this.decoys) {
        d.mesh.position.addScaledVector(d.dir, d.speed * dt);
      }

      if (window.Net && window.Net.selfId) {
        window.Net.updateSelfPosition(
          { x: this.position.x, y: this.position.y, z: this.position.z },
          { y: this.lookState.yaw },
          moveDir.lengthSq() > 0
        );
      }

      this.updateHUD();
      if (this.matchEndsAt) this.updateTimerHUD();
    },

    updateHUD() {
      const liveBar = document.getElementById("hudLives");
      const stamBar = document.getElementById("hudStaminaFill");
      if (liveBar) {
        liveBar.innerHTML = "";
        if (this.role === "survivor") {
          for (let i = 0; i < 4; i++) {
            const heart = document.createElement("span");
            heart.className = "heart" + (i < this.lives ? "" : " heartLost");
            heart.textContent = "♥";
            liveBar.appendChild(heart);
          }
        } else {
          liveBar.textContent = this.monster ? this.monster.name : "Assassino";
        }
      }
      if (stamBar) stamBar.style.width = `${(this.stamina / this.maxStamina) * 100}%`;
    },

    updateTimerHUD() {
      const el = document.getElementById("hudTimer");
      if (!el) return;
      const remaining = Math.max(0, this.matchEndsAt - Date.now());
      const m = Math.floor(remaining / 60000);
      const s = Math.floor((remaining % 60000) / 1000);
      el.textContent = `${m}:${s.toString().padStart(2, "0")}`;
    }
  };

  window.Game = Game;
  window.isMobileDevice = isMobile;
})();
