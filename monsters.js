/**
 * monsters.js
 * Roster completo: 10 universos, 2 monstros cada = 20 assassinos jogáveis.
 * Cada monstro tem: stats base, som de proximidade (parametros de áudio sintetizado),
 * e as duas habilidades (Q e R) implementadas como funções puras que recebem o
 * estado do jogo (killer, survivors, map, three.js scene) e aplicam o efeito.
 *
 * Isto corre tanto no cliente (para efeitos visuais/sonoros) como é validado
 * no servidor (server.js) para cooldowns, alcance e dano — nunca confies só no cliente.
 */

// No servidor Node não existe THREE/window (não há motor 3D), mas as habilidades
// só precisam de um Vector3 mínimo com distanceTo/clone para a validação server-side.
// Por isso o stub tem de existir ANTES do IIFE principal correr, não depois.
if (typeof window === "undefined" && typeof THREE === "undefined") {
  global.THREE = {
    Vector3: function (x, y, z) {
      this.x = x || 0; this.y = y || 0; this.z = z || 0;
      this.distanceTo = function (o) {
        const dx = this.x - o.x, dy = this.y - o.y, dz = this.z - o.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
      };
      this.clone = function () { return new THREE.Vector3(this.x, this.y, this.z); };
    }
  };
}

(function (global) {
  const TMP = new THREE.Vector3();

  // ---------- Utilidades partilhadas ----------
  function dist(a, b) {
    return a.distanceTo(b);
  }

  function nearestSurvivor(killerPos, survivors) {
    let best = null, bestD = Infinity;
    for (const s of survivors) {
      if (s.dead) continue;
      const d = dist(killerPos, s.position);
      if (d < bestD) { bestD = d; best = s; }
    }
    return { survivor: best, distance: bestD };
  }

  function applySlow(survivor, factor, durationMs) {
    survivor.speedMultiplier = Math.min(survivor.speedMultiplier || 1, factor);
    clearTimeout(survivor._slowTimer);
    survivor._slowTimer = setTimeout(() => { survivor.speedMultiplier = 1; }, durationMs);
  }

  function applyReveal(survivor, durationMs) {
    survivor.revealed = true;
    clearTimeout(survivor._revealTimer);
    survivor._revealTimer = setTimeout(() => { survivor.revealed = false; }, durationMs);
  }

  // ---------- Base de dados ----------
  // sound: { baseFreq, type, proximityRange } usado por network_voice.js / game.js
  // para gerar um "heartbeat"/dreadsound sintetizado (Web Audio) que fica mais
  // alto/aguçado conforme o monstro se aproxima de um sobrevivente.
  const MONSTERS = [
    // 1. SCP
    {
      id: "scp173", name: "SCP-173", universe: "SCP",
      speed: 5.2, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 55, type: "sawtooth", proximityRange: 14 },
      color: 0x9c9c9c,
      abilities: {
        Q: {
          name: "Teletransporte Cego",
          cooldown: 9000,
          desc: "Teletransporta-se para um ponto fora da linha de visão de todos os sobreviventes.",
          execute(ctx) {
            const { killer, survivors, map } = ctx;
            const candidates = map.getHidingSpots();
            const safe = candidates.filter(p =>
              survivors.every(s => s.dead || !map.hasLineOfSight(s.position, p))
            );
            const pick = (safe.length ? safe : candidates)[Math.floor(Math.random() * (safe.length ? safe.length : candidates.length))];
            if (pick) killer.position.copy(pick);
          }
        },
        R: {
          name: "Avanço Mortal",
          cooldown: 16000,
          desc: "Investida instantânea até ao sobrevivente mais próximo, ignorando colisão por 0.4s.",
          execute(ctx) {
            const { killer } = ctx;
            const { survivor } = nearestSurvivor(killer.position, ctx.survivors);
            if (!survivor) return;
            killer.dash = { target: survivor.position.clone(), speed: 40, duration: 400, noclip: true };
          }
        }
      }
    },
    {
      id: "scp096", name: "SCP-096", universe: "SCP",
      speed: 4.0, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 40, type: "sine", proximityRange: 16 },
      color: 0xd8d8d8,
      abilities: {
        Q: {
          name: "Grito Revelador",
          cooldown: 14000,
          desc: "Grita e revela a posição de todos os sobreviventes durante 4s.",
          execute(ctx) {
            ctx.survivors.forEach(s => { if (!s.dead) applyReveal(s, 4000); });
          }
        },
        R: {
          name: "Fúria",
          cooldown: 20000,
          desc: "10s de fúria: +80% velocidade, estamina infinita, sem poder ser interrompido.",
          execute(ctx) {
            const k = ctx.killer;
            k.rageUntil = Date.now() + 10000;
            k.speedMultiplier = 1.8;
            k.infiniteStamina = true;
            setTimeout(() => { k.speedMultiplier = 1; k.infiniteStamina = false; }, 10000);
          }
        }
      }
    },
    // 2. Stephen King
    {
      id: "pennywise", name: "Pennywise", universe: "Stephen King",
      speed: 4.6, stamina: 100, attackRange: 2.4, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 220, type: "triangle", proximityRange: 13 },
      color: 0xffcc00,
      abilities: {
        Q: {
          name: "Clones Ilusórios",
          cooldown: 15000,
          desc: "Cria 2 clones ilusórios que correm em direções aleatórias para confundir sobreviventes.",
          execute(ctx) {
            ctx.spawnDecoys(ctx.killer.position.clone(), 2, 6000);
          }
        },
        R: {
          name: "Teletransporte nas Sombras",
          cooldown: 11000,
          desc: "Desaparece e reaparece atrás do sobrevivente mais próximo.",
          execute(ctx) {
            const { survivor } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (!survivor) return;
            const behind = survivor.position.clone().add(
              survivor.forward.clone().multiplyScalar(1.8)
            );
            ctx.killer.position.copy(behind);
          }
        }
      }
    },
    {
      id: "jacktorrance", name: "Jack Torrance", universe: "Stephen King",
      speed: 4.2, stamina: 120, attackRange: 2.6, attackCooldown: 1700, attackDamage: 1,
      sound: { baseFreq: 60, type: "square", proximityRange: 12 },
      color: 0x3b2a1a,
      abilities: {
        Q: {
          name: "Destruir Porta",
          cooldown: 6000,
          desc: "Destrói a porta mais próxima com um machado, eliminando aquele esconderijo.",
          execute(ctx) { ctx.map.destroyNearestDoor(ctx.killer.position, 4); }
        },
        R: {
          name: "Golpe Pesado",
          cooldown: 10000,
          desc: "Próximo ataque causa 2 vidas de dano em vez de 1 (cooldown de ataque dobra).",
          execute(ctx) { ctx.killer.nextHitBonusDamage = 1; }
        }
      }
    },
    // 3. Trevor Henderson
    {
      id: "sirenhead", name: "Siren Head", universe: "Trevor Henderson",
      speed: 4.0, stamina: 110, attackRange: 3.2, attackCooldown: 1800, attackDamage: 1,
      sound: { baseFreq: 90, type: "sawtooth", proximityRange: 20 },
      color: 0x1a1a1a,
      abilities: {
        Q: {
          name: "Sirene Falsa",
          cooldown: 12000,
          desc: "Emite um som falso de sobrevivente a chamar socorro numa posição aleatória do mapa.",
          execute(ctx) { ctx.playFakeSurvivorSound(ctx.map.randomPoint()); }
        },
        R: {
          name: "Onda Sonora",
          cooldown: 15000,
          desc: "Atordoa (reduz velocidade a 30%) todos os sobreviventes num raio de 10m por 3s.",
          execute(ctx) {
            ctx.survivors.forEach(s => {
              if (!s.dead && dist(ctx.killer.position, s.position) <= 10) applySlow(s, 0.3, 3000);
            });
          }
        }
      }
    },
    {
      id: "cartooncat", name: "Cartoon Cat", universe: "Trevor Henderson",
      speed: 4.4, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 300, type: "triangle", proximityRange: 11 },
      color: 0x111111,
      abilities: {
        Q: {
          name: "Braço Esticado",
          cooldown: 8000,
          desc: "Ataca à distância (até 7m) esticando o braço; não quebra o cooldown normal de ataque.",
          execute(ctx) {
            const { survivor, distance } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (survivor && distance <= 7) ctx.damageSurvivor(survivor, 1);
          }
        },
        R: {
          name: "Furtividade",
          cooldown: 18000,
          desc: "Fica invisível para sobreviventes a mais de 5m durante 6s.",
          execute(ctx) { ctx.killer.stealthUntil = Date.now() + 6000; }
        }
      }
    },
    // 4. Backrooms
    {
      id: "howler", name: "Bacteria / Howler", universe: "Backrooms",
      speed: 5.6, stamina: 90, attackRange: 2.0, attackCooldown: 1400, attackDamage: 1,
      sound: { baseFreq: 70, type: "sawtooth", proximityRange: 15 },
      color: 0xb8a070,
      abilities: {
        Q: {
          name: "Arrancada Explosiva",
          cooldown: 7000,
          desc: "Ganha +120% velocidade em linha reta durante 1.2s.",
          execute(ctx) {
            ctx.killer.speedMultiplier = 2.2;
            setTimeout(() => { ctx.killer.speedMultiplier = 1; }, 1200);
          }
        },
        R: {
          name: "Grito Tremedor",
          cooldown: 13000,
          desc: "Grito que treme a câmara de todos os sobreviventes num raio de 15m.",
          execute(ctx) {
            ctx.survivors.forEach(s => {
              if (!s.dead && dist(ctx.killer.position, s.position) <= 15) ctx.shakeCamera(s, 1500);
            });
          }
        }
      }
    },
    {
      id: "smiler", name: "Smiler", universe: "Backrooms",
      speed: 4.4, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 500, type: "sine", proximityRange: 9 },
      color: 0xf2f2f2,
      abilities: {
        Q: {
          name: "Invisibilidade no Escuro",
          cooldown: 14000,
          desc: "Fica invisível enquanto estiver em zonas sem luz/lanterna apontada, por 7s.",
          execute(ctx) { ctx.killer.darkInvisibleUntil = Date.now() + 7000; }
        },
        R: {
          name: "Salto Rápido",
          cooldown: 9000,
          desc: "Salto curto de alta velocidade na direção da câmara.",
          execute(ctx) {
            ctx.killer.dash = { direction: ctx.killer.forward.clone(), speed: 22, duration: 350, noclip: false };
          }
        }
      }
    },
    // 5. Creepypastas clássicas
    {
      id: "slenderman", name: "Slenderman", universe: "Creepypasta",
      speed: 3.8, stamina: 100, attackRange: 2.4, attackCooldown: 1600, attackDamage: 1,
      sound: { baseFreq: 30, type: "sine", proximityRange: 18 },
      color: 0x050505,
      abilities: {
        Q: {
          name: "Teletransporte",
          cooldown: 10000,
          desc: "Teletransporta-se para perto (12m) do sobrevivente mais próximo.",
          execute(ctx) {
            const { survivor } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (!survivor) return;
            const dir = ctx.killer.position.clone().sub(survivor.position).normalize();
            ctx.killer.position.copy(survivor.position.clone().add(dir.multiplyScalar(-6)));
          }
        },
        R: {
          name: "Estática",
          cooldown: 16000,
          desc: "Todos os sobreviventes num raio de 12m ficam com estática visual e 50% de velocidade por 4s.",
          execute(ctx) {
            ctx.survivors.forEach(s => {
              if (!s.dead && dist(ctx.killer.position, s.position) <= 12) {
                applySlow(s, 0.5, 4000);
                ctx.addStaticEffect(s, 4000);
              }
            });
          }
        }
      }
    },
    {
      id: "jeffthekiller", name: "Jeff the Killer", universe: "Creepypasta",
      speed: 4.8, stamina: 100, attackRange: 2.0, attackCooldown: 1300, attackDamage: 1,
      sound: { baseFreq: 400, type: "square", proximityRange: 10 },
      color: 0xffffff,
      abilities: {
        Q: {
          name: "Passos Silenciosos",
          cooldown: 12000,
          desc: "Os seus passos deixam de emitir som de proximidade durante 8s.",
          execute(ctx) { ctx.killer.silentUntil = Date.now() + 8000; }
        },
        R: {
          name: "Frenesi",
          cooldown: 17000,
          desc: "+60% velocidade e cooldown de ataque reduzido para 0.8s durante 6s.",
          execute(ctx) {
            const k = ctx.killer;
            k.speedMultiplier = 1.6;
            k.attackCooldownOverride = 800;
            setTimeout(() => { k.speedMultiplier = 1; k.attackCooldownOverride = null; }, 6000);
          }
        }
      }
    },
    // 6. Terror Slope / Analógico
    {
      id: "alternate", name: "Alternate (Mandela Catalogue)", universe: "Analógico",
      speed: 4.5, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 110, type: "sawtooth", proximityRange: 14 },
      color: 0x202040,
      abilities: {
        Q: {
          name: "Distorção",
          cooldown: 13000,
          desc: "Distorce visual/áudio de todos os sobreviventes num raio de 14m durante 5s.",
          execute(ctx) {
            ctx.survivors.forEach(s => {
              if (!s.dead && dist(ctx.killer.position, s.position) <= 14) ctx.addVHSDistortion(s, 5000);
            });
          }
        },
        R: {
          name: "Imitação",
          cooldown: 20000,
          desc: "Copia temporariamente a skin e o som de passos de um sobrevivente próximo para enganar os outros.",
          execute(ctx) {
            const { survivor, distance } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (survivor && distance <= 8) ctx.killer.disguiseAs(survivor, 10000);
          }
        }
      }
    },
    {
      id: "vhsentity", name: "Entidade VHS", universe: "Analógico",
      speed: 4.2, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 150, type: "square", proximityRange: 13 },
      color: 0x444444,
      abilities: {
        Q: {
          name: "Interferência",
          cooldown: 11000,
          desc: "Introduz ruído na imagem do sobrevivente mais próximo durante 4s.",
          execute(ctx) {
            const { survivor, distance } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (survivor && distance <= 20) ctx.addVHSDistortion(survivor, 4000);
          }
        },
        R: {
          name: "Cópia de Identidade",
          cooldown: 20000,
          desc: "Veste a skin e replica passos/voz de um sobrevivente aleatório por 8s.",
          execute(ctx) {
            const alive = ctx.survivors.filter(s => !s.dead);
            const pick = alive[Math.floor(Math.random() * alive.length)];
            if (pick) ctx.killer.disguiseAs(pick, 8000);
          }
        }
      }
    },
    // 7. FNAF
    {
      id: "springtrap", name: "Springtrap", universe: "FNAF",
      speed: 3.6, stamina: 130, attackRange: 2.4, attackCooldown: 1600, attackDamage: 1,
      sound: { baseFreq: 65, type: "square", proximityRange: 12 },
      color: 0x5a5a2a,
      abilities: {
        Q: {
          name: "Sabotagem",
          cooldown: 10000,
          desc: "Apaga todas as lanternas/luzes num raio de 10m durante 6s.",
          execute(ctx) { ctx.map.killLightsNear(ctx.killer.position, 10, 6000); }
        },
        R: {
          name: "Investida",
          cooldown: 9000,
          desc: "Investida rápida em linha reta de 5m.",
          execute(ctx) {
            ctx.killer.dash = { direction: ctx.killer.forward.clone(), speed: 16, duration: 500, noclip: false };
          }
        }
      }
    },
    {
      id: "foxy", name: "Foxy", universe: "FNAF",
      speed: 5.4, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 250, type: "sawtooth", proximityRange: 14 },
      color: 0x8c2f0f,
      abilities: {
        Q: {
          name: "Deteção de Batimentos",
          cooldown: 9000,
          desc: "Revela por 3s a direção de todos os sobreviventes em movimento (ícones no HUD).",
          execute(ctx) { ctx.survivors.forEach(s => { if (!s.dead && s.moving) applyReveal(s, 3000); }); }
        },
        R: {
          name: "Corrida Extrema",
          cooldown: 14000,
          desc: "Corrida em linha reta a velocidade quase 3x durante 1.5s, sem travar.",
          execute(ctx) {
            ctx.killer.dash = { direction: ctx.killer.forward.clone(), speed: 30, duration: 1500, noclip: false };
          }
        }
      }
    },
    // 8. Minecraft Horror
    {
      id: "herobrine", name: "Herobrine", universe: "Minecraft Horror",
      speed: 4.4, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 45, type: "sine", proximityRange: 16 },
      color: 0xffffff,
      abilities: {
        Q: {
          name: "Teletransporte nas Costas",
          cooldown: 11000,
          desc: "Teletransporta-se instantaneamente para trás do sobrevivente mais próximo.",
          execute(ctx) {
            const { survivor } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (!survivor) return;
            const behind = survivor.position.clone().sub(survivor.forward.clone().multiplyScalar(1.6));
            ctx.killer.position.copy(behind);
          }
        },
        R: {
          name: "Nevoeiro Cegante",
          cooldown: 16000,
          desc: "Cria nevoeiro denso num raio de 12m durante 6s, reduzindo a visão de sobreviventes.",
          execute(ctx) { ctx.map.addFogZone(ctx.killer.position, 12, 6000); }
        }
      }
    },
    {
      id: "cavedweller", name: "Cave Dweller / The Knocker", universe: "Minecraft Horror",
      speed: 4.0, stamina: 110, attackRange: 2.4, attackCooldown: 1600, attackDamage: 1,
      sound: { baseFreq: 35, type: "triangle", proximityRange: 17 },
      color: 0x2a2a2a,
      abilities: {
        Q: {
          name: "Escalada Silenciosa",
          cooldown: 8000,
          desc: "Escala/salta obstáculos instantaneamente e fica sem emitir som de passos por 5s.",
          execute(ctx) { ctx.killer.silentUntil = Date.now() + 5000; ctx.killer.canClimb = true; setTimeout(() => ctx.killer.canClimb = false, 5000); }
        },
        R: {
          name: "Grito de Caça",
          cooldown: 15000,
          desc: "Grito que dá +50% velocidade durante 5s a quem o ouvir (o próprio assassino).",
          execute(ctx) {
            ctx.killer.speedMultiplier = 1.5;
            setTimeout(() => ctx.killer.speedMultiplier = 1, 5000);
          }
        }
      }
    },
    // 9. DOORS
    {
      id: "seek", name: "Seek", universe: "DOORS",
      speed: 4.6, stamina: 120, attackRange: 2.4, attackCooldown: 1600, attackDamage: 1,
      sound: { baseFreq: 50, type: "sawtooth", proximityRange: 15 },
      color: 0x0a0a0a,
      abilities: {
        Q: {
          name: "Braços no Chão",
          cooldown: 12000,
          desc: "Cria obstáculos/braços num raio de 6m que abrandam sobreviventes em 40%.",
          execute(ctx) { ctx.map.spawnSlowField(ctx.killer.position, 6, 0.6, 5000); }
        },
        R: {
          name: "Perseguição Imparável",
          cooldown: 22000,
          desc: "Durante 8s ganha +40% velocidade e deixa um rasto escuro que assusta sobreviventes próximos.",
          execute(ctx) {
            ctx.killer.speedMultiplier = 1.4;
            ctx.killer.leavesDarkTrail = true;
            setTimeout(() => { ctx.killer.speedMultiplier = 1; ctx.killer.leavesDarkTrail = false; }, 8000);
          }
        }
      }
    },
    {
      id: "figure", name: "Figure", universe: "DOORS",
      speed: 4.3, stamina: 100, attackRange: 2.6, attackCooldown: 1700, attackDamage: 1,
      sound: { baseFreq: 38, type: "sine", proximityRange: 20 },
      color: 0x111418,
      abilities: {
        Q: {
          name: "Audição Aguçada",
          cooldown: 9000,
          desc: "Durante 6s, qualquer sobrevivente que fale no microfone ou corra é revelado no mapa.",
          execute(ctx) {
            ctx.killer.hearingBoostUntil = Date.now() + 6000;
          }
        },
        R: {
          name: "Rugido Sónico",
          cooldown: 16000,
          desc: "Rugido que atordoa e revela todos os sobreviventes num raio de 18m por 2.5s.",
          execute(ctx) {
            ctx.survivors.forEach(s => {
              if (!s.dead && dist(ctx.killer.position, s.position) <= 18) { applySlow(s, 0.4, 2500); applyReveal(s, 2500); }
            });
          }
        }
      }
    },
    // 10. Roblox Horror
    {
      id: "guest666", name: "Noli / c00lkidd / Guest 666", universe: "Roblox Horror",
      speed: 4.8, stamina: 100, attackRange: 2.2, attackCooldown: 1400, attackDamage: 1,
      sound: { baseFreq: 180, type: "square", proximityRange: 12 },
      color: 0xff3b3b,
      abilities: {
        Q: {
          name: "Glitch",
          cooldown: 9000,
          desc: "Pequeno teletransporte glitch de 5m na direção da câmara.",
          execute(ctx) {
            TMP.copy(ctx.killer.forward).multiplyScalar(5);
            ctx.killer.position.add(TMP);
          }
        },
        R: {
          name: "Sobrecarga",
          cooldown: 15000,
          desc: "+70% velocidade e um salto vertical extra durante 5s.",
          execute(ctx) {
            ctx.killer.speedMultiplier = 1.7;
            ctx.killer.jumpBoost = true;
            setTimeout(() => { ctx.killer.speedMultiplier = 1; ctx.killer.jumpBoost = false; }, 5000);
          }
        }
      }
    },
    {
      id: "rakeroblox", name: "Rake (Roblox)", universe: "Roblox Horror",
      speed: 5.0, stamina: 100, attackRange: 2.2, attackCooldown: 1500, attackDamage: 1,
      sound: { baseFreq: 95, type: "triangle", proximityRange: 13 },
      color: 0x6e6e6e,
      abilities: {
        Q: {
          name: "Visão Térmica",
          cooldown: 11000,
          desc: "Durante 6s, vê o contorno de todos os sobreviventes através de paredes finas.",
          execute(ctx) { ctx.killer.thermalUntil = Date.now() + 6000; }
        },
        R: {
          name: "Salto Predador",
          cooldown: 10000,
          desc: "Salto longo (8m) em direção ao sobrevivente mais próximo.",
          execute(ctx) {
            const { survivor } = nearestSurvivor(ctx.killer.position, ctx.survivors);
            if (!survivor) return;
            ctx.killer.dash = { target: survivor.position.clone(), speed: 18, duration: 600, noclip: false };
          }
        }
      }
    }
  ];

  function getMonster(id) {
    return MONSTERS.find(m => m.id === id);
  }

  function randomMonster() {
    return MONSTERS[Math.floor(Math.random() * MONSTERS.length)];
  }

  function universes() {
    const seen = new Set();
    return MONSTERS.filter(m => (seen.has(m.universe) ? false : seen.add(m.universe)));
  }

  global.MonstersDB = { MONSTERS, getMonster, randomMonster, universes };
})(typeof window !== "undefined" ? window : globalThis);

if (typeof module !== "undefined" && module.exports) {
  module.exports = global.MonstersDB;
}
