/**
 * maps_skins.js
 * - Gerador procedural dos 5 mapas (paredes, portas, esconderijos, iluminação/nevoeiro).
 * - Sistema de customização de skins 3D dos sobreviventes (cabelo, rosto, roupa,
 *   calçado, acessórios, cores), construído com primitivas Three.js em camadas
 *   (não é escultura realista — é um boneco modular, como seria de esperar
 *   de um motor web leve e não de um estúdio com 200 artistas 3D).
 */

(function (global) {

  // ---------------- MAPAS ----------------

  const MAP_DEFS = {
    "Supermercado Abandonado": {
      fogColor: 0x1a1a14, fogDensity: 0.035, ambient: 0x332e22, size: 60,
      floorColor: 0x3a3426, wallColor: 0x55503c, lightColor: 0xffcf8f
    },
    "Floresta Densa": {
      fogColor: 0x0a140a, fogDensity: 0.045, ambient: 0x142012, size: 80,
      floorColor: 0x1d2a16, wallColor: 0x24331c, lightColor: 0x9fd1ff
    },
    "Caverna Subterrânea": {
      fogColor: 0x0c0c10, fogDensity: 0.055, ambient: 0x14141c, size: 55,
      floorColor: 0x24242c, wallColor: 0x1a1a22, lightColor: 0xff8f5a
    },
    "The Backrooms (Nível 0)": {
      fogColor: 0x3a3418, fogDensity: 0.02, ambient: 0x4a4420, size: 70,
      floorColor: 0x5c5420, wallColor: 0xcabf6a, lightColor: 0xfff4c0
    },
    "Laboratório Secreto": {
      fogColor: 0x0a1014, fogDensity: 0.03, ambient: 0x122028, size: 55,
      floorColor: 0x1a2428, wallColor: 0x203038, lightColor: 0x6fe0ff
    }
  };

  class GameMap {
    constructor(name, scene) {
      this.name = name;
      this.def = MAP_DEFS[name] || MAP_DEFS["Supermercado Abandonado"];
      this.scene = scene;
      this.doors = [];       // { mesh, position, open, destroyed }
      this.hidingSpots = []; // THREE.Vector3[]
      this.walls = [];       // { mesh, box3 }
      this.lights = [];
      this.slowFields = [];  // { position, radius, factor, until }
      this.fogZones = [];
      this.group = new THREE.Group();
      this.scene.add(this.group);
      this._build();
    }

    _build() {
      const { fogColor, fogDensity, ambient, size, floorColor, wallColor, lightColor } = this.def;
      this.scene.fog = new THREE.FogExp2(fogColor, fogDensity);
      this.scene.background = new THREE.Color(fogColor);

      const ambientLight = new THREE.AmbientLight(ambient, 1.1);
      this.scene.add(ambientLight);
      this.lights.push(ambientLight);

      // chão
      const floorGeo = new THREE.PlaneGeometry(size, size);
      const floorMat = new THREE.MeshStandardMaterial({ color: floorColor, roughness: 0.95 });
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      this.group.add(floor);

      // layout: corredores em grelha com salas, gerado proceduralmente por seed simples
      const cell = 6;
      const cols = Math.floor(size / cell);
      const rows = Math.floor(size / cell);
      const wallMat = new THREE.MeshStandardMaterial({ color: wallColor, roughness: 0.85 });

      const grid = [];
      for (let x = 0; x < cols; x++) {
        grid[x] = [];
        for (let z = 0; z < rows; z++) {
          // "sala" aberta com ~65% de probabilidade, senão parede/obstáculo
          grid[x][z] = Math.random() < 0.72 ? 0 : 1;
        }
      }
      // garante perímetro fechado
      for (let x = 0; x < cols; x++) { grid[x][0] = 1; grid[x][rows - 1] = 1; }
      for (let z = 0; z < rows; z++) { grid[0][z] = 1; grid[cols - 1][z] = 1; }

      for (let x = 0; x < cols; x++) {
        for (let z = 0; z < rows; z++) {
          const wx = (x - cols / 2) * cell;
          const wz = (z - rows / 2) * cell;
          if (grid[x][z] === 1) {
            const h = 3.2 + Math.random() * 0.6;
            const wallGeo = new THREE.BoxGeometry(cell * 0.92, h, cell * 0.92);
            const wall = new THREE.Mesh(wallGeo, wallMat);
            wall.position.set(wx, h / 2, wz);
            wall.castShadow = true;
            this.group.add(wall);
            const box = new THREE.Box3().setFromObject(wall);
            this.walls.push({ mesh: wall, box3: box });
          } else if (Math.random() < 0.08) {
            // esconderijo: armário/caixote simples
            const hideGeo = new THREE.BoxGeometry(1.4, 2.0, 1.0);
            const hideMat = new THREE.MeshStandardMaterial({ color: 0x3a2f20, roughness: 0.9 });
            const hide = new THREE.Mesh(hideGeo, hideMat);
            hide.position.set(wx, 1.0, wz);
            this.group.add(hide);
            this.hidingSpots.push(new THREE.Vector3(wx, 0, wz));
          }
        }
      }

      // algumas portas em paredes interiores aleatórias
      for (let i = 0; i < 10; i++) {
        const x = (Math.random() - 0.5) * size * 0.7;
        const z = (Math.random() - 0.5) * size * 0.7;
        const doorGeo = new THREE.BoxGeometry(1.1, 2.4, 0.15);
        const doorMat = new THREE.MeshStandardMaterial({ color: 0x2a1f14, roughness: 0.6 });
        const door = new THREE.Mesh(doorGeo, doorMat);
        door.position.set(x, 1.2, z);
        this.group.add(door);
        this.doors.push({ mesh: door, position: new THREE.Vector3(x, 1.2, z), open: false, destroyed: false });
      }

      // luzes pontuais atmosféricas
      for (let i = 0; i < 8; i++) {
        const x = (Math.random() - 0.5) * size * 0.8;
        const z = (Math.random() - 0.5) * size * 0.8;
        const point = new THREE.PointLight(lightColor, 0.8, 14, 2);
        point.position.set(x, 2.6, z);
        this.group.add(point);
        this.lights.push(point);
      }
    }

    randomPoint() {
      const half = this.def.size * 0.4;
      return new THREE.Vector3((Math.random() - 0.5) * half * 2, 0, (Math.random() - 0.5) * half * 2);
    }

    getHidingSpots() { return this.hidingSpots.length ? this.hidingSpots : [this.randomPoint()]; }

    hasLineOfSight(fromPos, toPos) {
      const dir = new THREE.Vector3().subVectors(toPos, fromPos);
      const dist = dir.length();
      dir.normalize();
      const raycaster = new THREE.Raycaster(fromPos.clone().setY(1.5), dir, 0, dist);
      const hits = raycaster.intersectObjects(this.walls.map(w => w.mesh));
      return hits.length === 0;
    }

    destroyNearestDoor(pos, maxDist) {
      let best = null, bestD = Infinity;
      for (const d of this.doors) {
        if (d.destroyed) continue;
        const dist = d.position.distanceTo(pos);
        if (dist < bestD) { bestD = dist; best = d; }
      }
      if (best && bestD <= maxDist) {
        best.destroyed = true;
        best.mesh.visible = false;
      }
    }

    killLightsNear(pos, radius, durationMs) {
      const affected = this.lights.filter(l => l.position && l.position.distanceTo(pos) <= radius);
      affected.forEach(l => { l.userData._prevIntensity = l.intensity; l.intensity = 0; });
      setTimeout(() => affected.forEach(l => { l.intensity = l.userData._prevIntensity ?? l.intensity; }), durationMs);
    }

    addFogZone(pos, radius, durationMs) {
      const z = { position: pos.clone(), radius, until: Date.now() + durationMs };
      this.fogZones.push(z);
      setTimeout(() => { this.fogZones = this.fogZones.filter(f => f !== z); }, durationMs);
    }

    spawnSlowField(pos, radius, factor, durationMs) {
      const f = { position: pos.clone(), radius, factor, until: Date.now() + durationMs };
      this.slowFields.push(f);
      setTimeout(() => { this.slowFields = this.slowFields.filter(x => x !== f); }, durationMs);
    }

    collidesWithWalls(position, radius) {
      const sphere = new THREE.Sphere(position, radius);
      for (const w of this.walls) {
        if (w.box3.intersectsSphere(sphere)) return true;
      }
      return false;
    }
  }

  // ---------------- SKIN EDITOR ----------------

  const SKIN_OPTIONS = {
    hair: ["careca", "curto", "longo", "rabo-de-cavalo", "moicano"],
    face: ["neutro", "assustado", "zangado", "sorridente", "cansado"],
    shirt: ["camisola-lisa", "camisola-ás-riscas", "jaqueta", "camisa-xadrez"],
    pants: ["calças-ganga", "calções", "fato-macaco"],
    shoes: ["ténis", "botas", "descalço"],
    accessory: ["nenhum", "mochila", "lanterna-extra", "chapéu", "óculos"]
  };

  const DEFAULT_SKIN = {
    hair: "curto", face: "neutro", shirt: "camisola-lisa", pants: "calças-ganga",
    shoes: "ténis", accessory: "nenhum",
    colors: { hair: "#2b1d12", shirt: "#3a5a7a", pants: "#2a3a55", skin: "#d9a878" }
  };

  function buildCharacterMesh(skin) {
    skin = Object.assign({}, DEFAULT_SKIN, skin || {}, { colors: Object.assign({}, DEFAULT_SKIN.colors, (skin && skin.colors) || {}) });
    const group = new THREE.Group();
    const skinMat = new THREE.MeshStandardMaterial({ color: skin.colors.skin, roughness: 0.8 });
    const shirtMat = new THREE.MeshStandardMaterial({ color: skin.colors.shirt, roughness: 0.7 });
    const pantsMat = new THREE.MeshStandardMaterial({ color: skin.colors.pants, roughness: 0.7 });
    const hairMat = new THREE.MeshStandardMaterial({ color: skin.colors.hair, roughness: 0.6 });
    const shoeMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1a, roughness: 0.6 });

    // tronco
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.7, 0.3), shirtMat);
    torso.position.y = 1.15;
    group.add(torso);

    // cabeça
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 12), skinMat);
    head.position.y = 1.65;
    group.add(head);

    // cabelo (varia por tipo)
    if (skin.hair !== "careca") {
      const hairHeight = skin.hair === "longo" ? 0.5 : skin.hair === "moicano" ? 0.35 : 0.18;
      const hairGeo = skin.hair === "moicano"
        ? new THREE.BoxGeometry(0.08, hairHeight, 0.3)
        : new THREE.SphereGeometry(0.235, 10, 10, 0, Math.PI * 2, 0, Math.PI / 1.6);
      const hair = new THREE.Mesh(hairGeo, hairMat);
      hair.position.y = 1.65 + (skin.hair === "longo" ? -0.1 : 0.08);
      group.add(hair);
      if (skin.hair === "rabo-de-cavalo") {
        const tail = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.3, 6), hairMat);
        tail.position.set(0, 1.55, -0.2);
        tail.rotation.x = Math.PI / 2.4;
        group.add(tail);
      }
    }

    // pernas
    const legGeo = new THREE.BoxGeometry(0.18, 0.7, 0.2);
    const legL = new THREE.Mesh(legGeo, pantsMat); legL.position.set(-0.13, 0.45, 0);
    const legR = new THREE.Mesh(legGeo, pantsMat); legR.position.set(0.13, 0.45, 0);
    group.add(legL, legR);

    // braços
    const armGeo = new THREE.BoxGeometry(0.14, 0.6, 0.14);
    const armL = new THREE.Mesh(armGeo, shirtMat); armL.position.set(-0.33, 1.15, 0);
    const armR = new THREE.Mesh(armGeo, shirtMat); armR.position.set(0.33, 1.15, 0);
    group.add(armL, armR);
    group.userData.armR = armR; // usado por game.js para animação de ataque

    // sapatos
    const shoeGeo = new THREE.BoxGeometry(0.2, 0.12, 0.26);
    const shoeL = new THREE.Mesh(shoeGeo, shoeMat); shoeL.position.set(-0.13, 0.08, 0.03);
    const shoeR = new THREE.Mesh(shoeGeo, shoeMat); shoeR.position.set(0.13, 0.08, 0.03);
    group.add(shoeL, shoeR);

    // acessórios
    if (skin.accessory === "mochila") {
      const bag = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.4, 0.15), new THREE.MeshStandardMaterial({ color: 0x553322 }));
      bag.position.set(0, 1.2, -0.22);
      group.add(bag);
    } else if (skin.accessory === "chapéu") {
      const hat = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.2, 10), new THREE.MeshStandardMaterial({ color: 0x222222 }));
      hat.position.y = 1.85;
      group.add(hat);
    } else if (skin.accessory === "óculos") {
      const glasses = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.05, 0.05), new THREE.MeshStandardMaterial({ color: 0x111111 }));
      glasses.position.set(0, 1.68, 0.2);
      group.add(glasses);
    } else if (skin.accessory === "lanterna-extra") {
      const torch = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.2, 8), new THREE.MeshStandardMaterial({ color: 0x888888 }));
      torch.position.set(0.33, 0.9, 0.1);
      group.add(torch);
    }

    group.traverse(o => { if (o.isMesh) o.castShadow = true; });
    return group;
  }

  // Serializa a skin para enviar pela rede (pequeno JSON)
  function serializeSkin(skin) { return JSON.stringify(skin); }
  function deserializeSkin(json) { try { return JSON.parse(json); } catch (e) { return DEFAULT_SKIN; } }

  global.MapsSkins = {
    MAP_DEFS, GameMap, SKIN_OPTIONS, DEFAULT_SKIN,
    buildCharacterMesh, serializeSkin, deserializeSkin
  };
})(window);
