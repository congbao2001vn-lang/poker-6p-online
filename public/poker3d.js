/**
 * Poker 6P Online — 3D Casino Scene (Three.js)
 * Renders an oval casino table, up to 6 stylized 3D characters seated holding cards,
 * animated arm gestures (coin toss on bet/call/raise/all-in, table tap on check,
 * card push on fold, celebration on win), 3D community cards, and 3D chip stacks.
 */
(function (root) {
  const SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  const RANK_LABELS = {
    2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8',
    9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };

  // 6 seat positions around the oval table (clockwise from bottom = viewer)
  const SEAT_TRANSFORMS = {
    bottom:         { x: 0,     z: 3.75 },
    'bottom-left':  { x: -4.45, z: 1.85 },
    'top-left':     { x: -4.15, z: -2.05 },
    top:            { x: 0,     z: -3.65 },
    'top-right':    { x: 4.15,  z: -2.05 },
    'bottom-right': { x: 4.45,  z: 1.85 }
  };

  const SLOT_MAP = {
    2: ['bottom', 'top'],
    3: ['bottom', 'top-left', 'top-right'],
    4: ['bottom', 'bottom-left', 'top', 'bottom-right'],
    5: ['bottom', 'bottom-left', 'top-left', 'top-right', 'bottom-right'],
    6: ['bottom', 'bottom-left', 'top-left', 'top', 'top-right', 'bottom-right']
  };

  const CHARACTER_PALETTES = [
    { suit: 0x1e3a5f, tie: 0xd9383a, skin: 0xf1c29b, hair: 0x1c1917, hat: false, glasses: true },
    { suit: 0x5b2135, tie: 0xe8b954, skin: 0xe6b48a, hair: 0x3b2314, hat: true,  glasses: false },
    { suit: 0x1c4a3e, tie: 0xf59e0b, skin: 0xf5cfa8, hair: 0x111827, hat: false, glasses: false },
    { suit: 0x3b2f63, tie: 0x38bdf8, skin: 0xd9a074, hair: 0x291c12, hat: false, glasses: true },
    { suit: 0x5c3a21, tie: 0xef4444, skin: 0xf2c6a0, hair: 0x4a2c16, hat: true,  glasses: false },
    { suit: 0x273444, tie: 0x22c55e, skin: 0xe0ad82, hair: 0x171717, hat: false, glasses: false }
  ];

  const CHIP_COLORS = [0xf5c542, 0xd9383a, 0x2563eb, 0x16a34a, 0x1f2937];

  class Poker3DScene {
    constructor() {
      this.container = null;
      this.enabled = true;
      this.initialized = false;
      this.scene = null;
      this.camera = null;
      this.renderer = null;
      this.clock = null;
      this.rafId = null;

      this.seatActors = {};       // slotName -> actor object
      this.playerIdToSlot = {};   // engine playerId -> slotName
      this.communityMeshes = [];  // 5 card meshes
      this.potChipGroup = null;
      this.flyingCoins = [];      // active parabolic flying coins
      this.cardTextureCache = new Map();
      this.cardBackTexture = null;
      this.sharedChipGeo = null;
      this.sharedStackMats = [];
      this.sharedTossMats = [];
      this.tableVisible = false;
      this.reducedMotion = false;
      this._tempCamTarget = null;

      // Subtle camera orbit offset controlled by mouse drag
      this.camYaw = 0;
      this.camPitch = 0;
      this.isDragging = false;
      this.lastPointerX = 0;
      this.lastPointerY = 0;

      this.lastPotCount = -1;
      this.lastCommunityKeys = ['', '', '', '', ''];
    }

    init(containerEl) {
      if (this.initialized || !containerEl || typeof window.THREE === 'undefined') {
        return false;
      }
      this.container = containerEl;
      const THREE = window.THREE;

      this.scene = new THREE.Scene();
      this.scene.background = new THREE.Color(0x090f17);
      this.scene.fog = new THREE.FogExp2(0x090f17, 0.032);

      const width = containerEl.clientWidth || 800;
      const height = containerEl.clientHeight || 500;

      this.camera = new THREE.PerspectiveCamera(44, width / height, 0.1, 60);
      this.camera.position.set(0, 6.4, 8.9);
      this.camera.lookAt(0, 0.35, -0.35);

      this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
      this.renderer.setSize(width, height);
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.shadowMap.enabled = true;
      this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.12;

      containerEl.innerHTML = '';
      containerEl.appendChild(this.renderer.domElement);

      this.clock = new THREE.Clock();
      this._tempCamTarget = new THREE.Vector3();
      this.reducedMotion = Boolean(
        window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
      );
      this.cardBackTexture = this._createCardBackTexture();

      // Shared GPU pool for chips & tossed coins (zero per-bet WebGL leaks)
      this.sharedChipGeo = new THREE.CylinderGeometry(0.145, 0.145, 0.045, 16);
      this.sharedStackMats = CHIP_COLORS.map(color => new THREE.MeshStandardMaterial({
        color,
        roughness: 0.32,
        metalness: 0.35
      }));
      this.sharedTossMats = CHIP_COLORS.map((color, idx) => new THREE.MeshStandardMaterial({
        color: idx === 0 ? 0xf5c542 : color,
        roughness: 0.22,
        metalness: 0.65,
        emissive: 0x3a2600,
        emissiveIntensity: 0.25
      }));

      this._setupLights();
      this._buildRoomAndTable();
      this._buildCommunityCardSlots();
      this._buildPotGroup();
      this._setupPointerOrbit();

      window.addEventListener('resize', () => this.resize());
      this.initialized = true;
      this._animate();
      return true;
    }

    setEnabled(flag) {
      this.enabled = Boolean(flag);
      if (this.container) {
        this.container.classList.toggle('hidden', !this.enabled);
      }
      if (this.enabled && this.initialized) {
        this.resize();
      }
    }

    setTableVisible(visible) {
      this.tableVisible = Boolean(visible);
      if (this.tableVisible && this.enabled && this.initialized) {
        this.clock.getDelta(); // reset delta spike after resume
        this.resize();
      }
    }

    resize() {
      if (!this.initialized || !this.container) return;
      const w = this.container.clientWidth;
      const h = this.container.clientHeight;
      if (w < 10 || h < 10) return;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    }

    _setupLights() {
      const THREE = window.THREE;
      const ambient = new THREE.AmbientLight(0xdce8f7, 0.55);
      this.scene.add(ambient);

      const hemi = new THREE.HemisphereLight(0xffe9c2, 0x0b1a14, 0.5);
      this.scene.add(hemi);

      // Warm overhead casino chandelier spotlight
      const spot = new THREE.SpotLight(0xfff1d6, 2.6, 28, Math.PI / 3.1, 0.48, 1.1);
      spot.position.set(0, 10.5, 0.5);
      spot.castShadow = true;
      spot.shadow.mapSize.width = 1024;
      spot.shadow.mapSize.height = 1024;
      spot.shadow.bias = -0.0005;
      this.scene.add(spot);

      // Soft rim light from front-top so characters look crisp
      const fill = new THREE.DirectionalLight(0x8bb8ff, 0.55);
      fill.position.set(5, 6, 7);
      this.scene.add(fill);
    }

    _buildRoomAndTable() {
      const THREE = window.THREE;

      // Dark carpet floor
      const floorGeo = new THREE.PlaneGeometry(40, 40);
      const floorMat = new THREE.MeshStandardMaterial({ color: 0x0b1018, roughness: 0.95 });
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -1.65;
      floor.receiveShadow = true;
      this.scene.add(floor);

      // Table pedestal
      const baseMat = new THREE.MeshStandardMaterial({ color: 0x24140c, roughness: 0.6, metalness: 0.15 });
      const leg1 = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.72, 1.65, 20), baseMat);
      leg1.position.set(-1.6, -0.85, 0);
      this.scene.add(leg1);
      const leg2 = leg1.clone();
      leg2.position.set(1.6, -0.85, 0);
      this.scene.add(leg2);

      // Oval poker table group (scaled along X and Z)
      const tableGroup = new THREE.Group();

      // Outer mahogany wooden rail
      const railGeo = new THREE.CylinderGeometry(3.45, 3.52, 0.42, 48);
      const railMat = new THREE.MeshStandardMaterial({
        color: 0x3b2013,
        roughness: 0.38,
        metalness: 0.18
      });
      const rail = new THREE.Mesh(railGeo, railMat);
      rail.scale.set(1.22, 1, 0.78);
      rail.position.y = -0.06;
      rail.receiveShadow = true;
      rail.castShadow = true;
      tableGroup.add(rail);

      // Padded leather cushion rim
      const rimGeo = new THREE.TorusGeometry(3.15, 0.24, 16, 64);
      const rimMat = new THREE.MeshStandardMaterial({
        color: 0x18191e,
        roughness: 0.5,
        metalness: 0.1
      });
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.rotation.x = Math.PI / 2;
      rim.scale.set(1.22, 0.78, 1);
      rim.position.y = 0.18;
      rim.castShadow = true;
      rim.receiveShadow = true;
      tableGroup.add(rim);

      // Emerald green felt surface
      const feltGeo = new THREE.CylinderGeometry(3.05, 3.05, 0.14, 48);
      const feltMat = new THREE.MeshStandardMaterial({
        color: 0x0f5c3a,
        roughness: 0.88,
        metalness: 0.04
      });
      const felt = new THREE.Mesh(feltGeo, feltMat);
      felt.scale.set(1.22, 1, 0.78);
      felt.position.y = 0.09;
      felt.receiveShadow = true;
      tableGroup.add(felt);

      // Gold inner betting line
      const lineGeo = new THREE.RingGeometry(2.38, 2.43, 64);
      const lineMat = new THREE.MeshBasicMaterial({
        color: 0xe8b954,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide
      });
      const line = new THREE.Mesh(lineGeo, lineMat);
      line.rotation.x = -Math.PI / 2;
      line.scale.set(1.22, 0.78, 1);
      line.position.y = 0.165;
      tableGroup.add(line);

      this.scene.add(tableGroup);
    }

    _buildCommunityCardSlots() {
      const THREE = window.THREE;
      this.communityMeshes = [];
      const cardGeo = new THREE.BoxGeometry(0.66, 0.025, 0.94);

      for (let i = 0; i < 5; i++) {
        const x = (i - 2) * 0.78;
        const sideMat = new THREE.MeshStandardMaterial({ color: 0xf4f4f6, roughness: 0.4 });
        const backMat = new THREE.MeshStandardMaterial({ map: this.cardBackTexture, roughness: 0.45 });
        const topMat = new THREE.MeshStandardMaterial({ map: this.cardBackTexture, roughness: 0.35 });

        const mesh = new THREE.Mesh(cardGeo, [sideMat, sideMat, topMat, backMat, sideMat, sideMat]);
        mesh.position.set(x, 0.18, -0.35);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.visible = false;
        mesh.userData = { targetFlip: 0, currentFlip: 0 };
        this.scene.add(mesh);
        this.communityMeshes.push(mesh);
      }
    }

    _buildPotGroup() {
      const THREE = window.THREE;
      this.potChipGroup = new THREE.Group();
      this.potChipGroup.position.set(0, 0.17, 0.65);
      this.scene.add(this.potChipGroup);
    }

    _createCardBackTexture() {
      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, 128, 180);
      ctx.fillStyle = '#173763';
      ctx.fillRect(8, 8, 112, 164);
      ctx.strokeStyle = '#e8b954';
      ctx.lineWidth = 3;
      ctx.strokeRect(14, 14, 100, 152);
      ctx.fillStyle = '#e8b954';
      ctx.font = 'bold 42px serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('♠', 64, 90);
      const tex = new window.THREE.CanvasTexture(canvas);
      tex.colorSpace = window.THREE.SRGBColorSpace;
      return tex;
    }

    _getCardFaceTexture(card, highlight = false) {
      if (!card || card.hidden) return this.cardBackTexture;
      const key = `${card.rank}${card.suit}${highlight ? '_w' : ''}`;
      if (this.cardTextureCache.has(key)) return this.cardTextureCache.get(key);

      const canvas = document.createElement('canvas');
      canvas.width = 128;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 128, 180);
      ctx.strokeStyle = highlight ? '#f59e0b' : '#cbd5e1';
      ctx.lineWidth = highlight ? 10 : 4;
      ctx.strokeRect(4, 4, 120, 172);

      const isRed = card.suit === 'h' || card.suit === 'd';
      const rankStr = RANK_LABELS[card.rank] || String(card.rank);
      const suitStr = SUIT_SYMBOLS[card.suit] || '';

      ctx.fillStyle = isRed ? '#d11f35' : '#111827';
      ctx.font = 'bold 34px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(rankStr, 14, 12);
      ctx.font = '28px serif';
      ctx.fillText(suitStr, 16, 48);

      ctx.font = 'bold 64px serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(suitStr, 64, 108);

      const tex = new window.THREE.CanvasTexture(canvas);
      tex.colorSpace = window.THREE.SRGBColorSpace;
      this.cardTextureCache.set(key, tex);
      return tex;
    }

    /**
     * Build a seated stylized 3D poker player with articulated arms & 2 held cards.
     */
    _createSeatActor(slotName, paletteIndex) {
      const THREE = window.THREE;
      const pos = SEAT_TRANSFORMS[slotName];
      const pal = CHARACTER_PALETTES[paletteIndex % CHARACTER_PALETTES.length];

      const rootGroup = new THREE.Group();
      rootGroup.position.set(pos.x, 0, pos.z);
      // Face towards table center (0, 0, 0)
      rootGroup.lookAt(0, 0, 0);

      // Active turn glowing ring on floor
      const ringGeo = new THREE.RingGeometry(0.75, 0.92, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xe8b954,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.85
      });
      const turnRing = new THREE.Mesh(ringGeo, ringMat);
      turnRing.rotation.x = -Math.PI / 2;
      turnRing.position.set(0, -1.6, 0);
      turnRing.visible = false;
      rootGroup.add(turnRing);

      // Casino Chair
      const chairMat = new THREE.MeshStandardMaterial({ color: 0x1b1f27, roughness: 0.65 });
      const seatCushion = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.16, 0.95), chairMat);
      seatCushion.position.set(0, -0.52, -0.15);
      rootGroup.add(seatCushion);
      const chairBack = new THREE.Mesh(new THREE.BoxGeometry(1.02, 1.25, 0.16), chairMat);
      chairBack.position.set(0, 0.12, -0.58);
      chairBack.castShadow = true;
      rootGroup.add(chairBack);

      // Character Upper Body (animated for breathing / leaning / fold)
      const bodyGroup = new THREE.Group();
      bodyGroup.position.set(0, -0.4, -0.1);
      rootGroup.add(bodyGroup);

      // Torso (Suit jacket)
      const suitMat = new THREE.MeshStandardMaterial({ color: pal.suit, roughness: 0.6 });
      const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.44, 0.98, 16), suitMat);
      torso.position.y = 0.55;
      torso.castShadow = true;
      bodyGroup.add(torso);

      // White shirt V-collar & tie
      const shirt = new THREE.Mesh(
        new THREE.BoxGeometry(0.22, 0.34, 0.08),
        new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.5 })
      );
      shirt.position.set(0, 0.82, 0.35);
      bodyGroup.add(shirt);

      const tie = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.34, 0.1),
        new THREE.MeshStandardMaterial({ color: pal.tie, roughness: 0.4 })
      );
      tie.position.set(0, 0.72, 0.37);
      bodyGroup.add(tie);

      // Head Group
      const headGroup = new THREE.Group();
      headGroup.position.set(0, 1.32, 0.02);
      bodyGroup.add(headGroup);

      const skinMat = new THREE.MeshStandardMaterial({ color: pal.skin, roughness: 0.65 });
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.32, 20, 20), skinMat);
      head.castShadow = true;
      headGroup.add(head);

      // Hair cap
      const hairMat = new THREE.MeshStandardMaterial({ color: pal.hair, roughness: 0.8 });
      const hair = new THREE.Mesh(
        new THREE.SphereGeometry(0.335, 18, 14, 0, Math.PI * 2, 0, Math.PI * 0.56),
        hairMat
      );
      hair.position.y = 0.03;
      headGroup.add(hair);

      // Optional stylish fedora hat
      if (pal.hat) {
        const hatMat = new THREE.MeshStandardMaterial({ color: 0x1e1b18, roughness: 0.7 });
        const brim = new THREE.Mesh(new THREE.CylinderGeometry(0.48, 0.48, 0.04, 20), hatMat);
        brim.position.y = 0.25;
        headGroup.add(brim);
        const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.3, 0.24, 18), hatMat);
        crown.position.y = 0.38;
        headGroup.add(crown);
      }

      // Eyes (or cool sunglasses)
      if (pal.glasses) {
        const glassMat = new THREE.MeshStandardMaterial({ color: 0x09090b, roughness: 0.15, metalness: 0.7 });
        const lensL = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.08, 0.06), glassMat);
        lensL.position.set(-0.1, 0.03, 0.3);
        const lensR = lensL.clone();
        lensR.position.x = 0.1;
        const bridge = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.025, 0.05), glassMat);
        bridge.position.set(0, 0.04, 0.3);
        headGroup.add(lensL, lensR, bridge);
      } else {
        const eyeMat = new THREE.MeshBasicMaterial({ color: 0x111827 });
        const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 10), eyeMat);
        eyeL.position.set(-0.1, 0.04, 0.295);
        const eyeR = eyeL.clone();
        eyeR.position.x = 0.1;
        headGroup.add(eyeL, eyeR);
      }

      // LEFT ARM (holds the 2 hole cards in front of chest/table)
      const leftArmPivot = new THREE.Group();
      leftArmPivot.position.set(-0.42, 0.92, 0.05);
      bodyGroup.add(leftArmPivot);

      const armGeo = new THREE.CylinderGeometry(0.1, 0.09, 0.62, 12);
      const leftSleeve = new THREE.Mesh(armGeo, suitMat);
      leftSleeve.rotation.x = Math.PI / 2.6;
      leftSleeve.rotation.z = -0.25;
      leftSleeve.position.set(0.08, -0.18, 0.26);
      leftSleeve.castShadow = true;
      leftArmPivot.add(leftSleeve);

      const leftHand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), skinMat);
      leftHand.position.set(0.18, -0.26, 0.56);
      leftArmPivot.add(leftHand);

      // 2 Held Cards attached to left hand
      const heldCardsGroup = new THREE.Group();
      heldCardsGroup.position.set(0.24, -0.16, 0.65);
      leftArmPivot.add(heldCardsGroup);

      const holeCardGeo = new THREE.BoxGeometry(0.36, 0.52, 0.018);
      const holeCards = [];
      for (let c = 0; c < 2; c++) {
        const edgeMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.4 });
        const frontMat = new THREE.MeshStandardMaterial({ map: this.cardBackTexture, roughness: 0.4 });
        const backMat = new THREE.MeshStandardMaterial({ map: this.cardBackTexture, roughness: 0.45 });
        const cardMesh = new THREE.Mesh(holeCardGeo, [edgeMat, edgeMat, edgeMat, edgeMat, backMat, frontMat]);
        cardMesh.position.set(c === 0 ? -0.11 : 0.11, 0.05, c === 0 ? 0 : 0.025);
        cardMesh.rotation.z = c === 0 ? 0.16 : -0.16;
        cardMesh.rotation.x = -0.22;
        cardMesh.castShadow = true;
        heldCardsGroup.add(cardMesh);
        holeCards.push(cardMesh);
      }

      // RIGHT ARM (animated to toss coins, tap table on check, or wave on win)
      const rightArmPivot = new THREE.Group();
      rightArmPivot.position.set(0.42, 0.92, 0.05);
      bodyGroup.add(rightArmPivot);

      const rightSleeve = new THREE.Mesh(armGeo, suitMat);
      rightSleeve.rotation.x = Math.PI / 2.6;
      rightSleeve.rotation.z = 0.25;
      rightSleeve.position.set(-0.08, -0.18, 0.26);
      rightSleeve.castShadow = true;
      rightArmPivot.add(rightSleeve);

      const rightHand = new THREE.Mesh(new THREE.SphereGeometry(0.1, 12, 12), skinMat);
      rightHand.position.set(-0.16, -0.26, 0.56);
      rightArmPivot.add(rightHand);

      // Player's bet chip stack resting on the table in front of them
      const betChipsGroup = new THREE.Group();
      betChipsGroup.position.set(0.35, 0.17, 1.18);
      rootGroup.add(betChipsGroup);

      this.scene.add(rootGroup);

      return {
        slotName,
        rootGroup,
        bodyGroup,
        headGroup,
        leftArmPivot,
        rightArmPivot,
        rightHand,
        heldCardsGroup,
        holeCards,
        turnRing,
        betChipsGroup,
        isActiveTurn: false,
        isFolded: false,
        isWinner: false,
        lastBetChipsCount: -1,
        anim: { type: 'idle', t: 0, duration: 0 },
        phaseOffset: Math.random() * Math.PI * 2
      };
    }

    _rebuildChipStack(group, amount, maxStacks = 3) {
      const THREE = window.THREE;
      while (group.children.length > 0) {
        group.remove(group.children[0]);
      }
      if (!amount || amount <= 0) return;

      const totalChips = Math.min(maxStacks * 8, Math.max(1, Math.ceil(amount / 20)));

      for (let i = 0; i < totalChips; i++) {
        const stackIdx = Math.floor(i / 8);
        const heightIdx = i % 8;
        const mat = this.sharedStackMats[(stackIdx + Math.floor(heightIdx / 3)) % this.sharedStackMats.length];
        const chip = new THREE.Mesh(this.sharedChipGeo, mat);
        const angle = stackIdx * 2.1;
        const radius = stackIdx === 0 ? 0 : 0.33;
        chip.position.set(
          Math.cos(angle) * radius,
          0.025 + heightIdx * 0.047,
          Math.sin(angle) * radius
        );
        chip.castShadow = true;
        chip.receiveShadow = true;
        group.add(chip);
      }
    }

    /**
     * Spawn multiple 3D golden/casino coins tossed in a parabolic arc from a player's hand to target!
     */
    _spawnTossedCoins(fromWorldPos, toWorldPos, count = 6) {
      const THREE = window.THREE;
      const actualCount = this.reducedMotion ? Math.min(3, count) : count;

      for (let i = 0; i < actualCount; i++) {
        const mat = i % 2 === 0
          ? this.sharedTossMats[0]
          : this.sharedTossMats[(i + 1) % this.sharedTossMats.length];
        const mesh = new THREE.Mesh(this.sharedChipGeo, mat);
        mesh.castShadow = true;

        const start = fromWorldPos.clone();
        const end = toWorldPos.clone();
        end.x += (Math.random() - 0.5) * 0.75;
        end.z += (Math.random() - 0.5) * 0.55;
        end.y = 0.19;

        mesh.position.copy(start);
        this.scene.add(mesh);

        this.flyingCoins.push({
          mesh,
          start,
          end,
          delay: i * 0.045,
          elapsed: 0,
          duration: 0.55 + Math.random() * 0.18,
          arcHeight: 1.15 + Math.random() * 0.65,
          spinX: (Math.random() - 0.5) * 16,
          spinZ: (Math.random() - 0.5) * 16,
          settleTime: 0.55
        });
      }
    }

    /**
     * Trigger character gesture + 3D coin toss animation for a game action.
     */
    triggerAction(fx) {
      if (!this.initialized || !fx) return;
      const THREE = window.THREE;

      if (fx.action === 'win' && Array.isArray(fx.winnerIds)) {
        const potWorld = new THREE.Vector3(0, 0.28, 0.65);
        for (const wId of fx.winnerIds) {
          const slot = this.playerIdToSlot[wId];
          const actor = this.seatActors[slot];
          if (!actor) continue;
          actor.anim = { type: 'win', t: 0, duration: 2.2 };
          const targetWorld = new THREE.Vector3();
          actor.betChipsGroup.getWorldPosition(targetWorld);
          this._spawnTossedCoins(potWorld, targetWorld, 10);
        }
        return;
      }

      const slot = this.playerIdToSlot[fx.playerId];
      const actor = this.seatActors[slot];
      if (!actor) return;

      const act = String(fx.action || '').toLowerCase();
      if (act === 'call' || act === 'bet' || act === 'raise' || act === 'allin') {
        actor.anim = { type: 'toss', t: 0, duration: 0.65 };
        const handWorld = new THREE.Vector3();
        actor.rightHand.getWorldPosition(handWorld);
        const targetWorld = new THREE.Vector3(0, 0.2, 0.55);
        const coinCount = act === 'allin' ? 14 : Math.min(10, Math.max(4, Math.ceil((fx.amount || 40) / 35)));
        this._spawnTossedCoins(handWorld, targetWorld, coinCount);
      } else if (act === 'check') {
        actor.anim = { type: 'check', t: 0, duration: 0.55 };
      } else if (act === 'fold') {
        actor.anim = { type: 'fold', t: 0, duration: 0.6 };
      }
    }

    /**
     * Synchronize 3D characters, cards, and chip stacks with the latest room state.
     */
    updateState(room) {
      if (!this.initialized || !room || !room.game) return;
      const g = room.game;
      const n = g.players.length;
      const myIdx = g.myEngineIndex >= 0 ? g.myEngineIndex : 0;
      const slotOrder = SLOT_MAP[n] || SLOT_MAP[6];
      const activeSlots = new Set(slotOrder);
      const winCardSet = new Set(g.winningCardIds || []);
      const winnerIds = new Set((g.winners || []).map(w => w.playerId));

      // Hide unused seats
      for (const [slotName, actor] of Object.entries(this.seatActors)) {
        if (!activeSlots.has(slotName)) {
          actor.rootGroup.visible = false;
        }
      }

      this.playerIdToSlot = {};

      for (let offset = 0; offset < n; offset++) {
        const pIdx = (myIdx + offset) % n;
        const p = g.players[pIdx];
        const slotName = slotOrder[offset];
        this.playerIdToSlot[p.id] = slotName;

        if (!this.seatActors[slotName]) {
          this.seatActors[slotName] = this._createSeatActor(slotName, p.id);
        }

        const actor = this.seatActors[slotName];
        actor.rootGroup.visible = !p.out;
        actor.isActiveTurn = g.currentTurn === p.id;
        actor.isFolded = Boolean(p.folded || p.out);
        actor.isWinner = winnerIds.has(p.id);
        actor.turnRing.visible = actor.isActiveTurn && !actor.isFolded;

        // Update 2 held hole cards
        const hasCards = p.cards && p.cards.length === 2 && !p.out;
        actor.heldCardsGroup.visible = hasCards && !p.folded;
        if (hasCards) {
          for (let c = 0; c < 2; c++) {
            const card = p.cards[c];
            const cardMesh = actor.holeCards[c];
            const isWin = card && !card.hidden && winCardSet.has(`${card.rank}${card.suit}`);
            const faceTex = this._getCardFaceTexture(card, isWin);
            // Index 5 faces the player (and viewer for bottom seat); index 4 faces outward
            if (p.isMe) {
              cardMesh.material[5].map = faceTex;
              cardMesh.material[4].map = this.cardBackTexture;
            } else {
              cardMesh.material[4].map = faceTex;
              cardMesh.material[5].map = this.cardBackTexture;
            }
            cardMesh.material[4].needsUpdate = true;
            cardMesh.material[5].needsUpdate = true;
          }
        }

        // Update bet chips in front of player
        if (actor.lastBetChipsCount !== p.bet) {
          actor.lastBetChipsCount = p.bet;
          this._rebuildChipStack(actor.betChipsGroup, p.bet, 2);
        }
      }

      // Update 5 Community Cards on the table
      for (let i = 0; i < 5; i++) {
        const mesh = this.communityMeshes[i];
        const card = g.communityCards[i];
        if (card) {
          const isWin = winCardSet.has(`${card.rank}${card.suit}`);
          const key = `${card.rank}${card.suit}${isWin ? '_w' : ''}`;
          if (this.lastCommunityKeys[i] !== key) {
            this.lastCommunityKeys[i] = key;
            mesh.material[2].map = this._getCardFaceTexture(card, isWin);
            mesh.material[2].needsUpdate = true;
            if (!mesh.visible) {
              mesh.visible = true;
              mesh.position.y = 0.55; // drop in smoothly
            }
          }
          mesh.userData.targetY = isWin ? 0.28 : 0.18;
        } else {
          mesh.visible = false;
          this.lastCommunityKeys[i] = '';
        }
      }

      // Update central Pot chips
      if (this.lastPotCount !== g.totalPot) {
        this.lastPotCount = g.totalPot;
        this._rebuildChipStack(this.potChipGroup, g.totalPot, 5);
      }
    }

    _setupPointerOrbit() {
      const dom = this.renderer.domElement;
      dom.addEventListener('pointerdown', e => {
        this.isDragging = true;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
      });
      window.addEventListener('pointerup', () => { this.isDragging = false; });
      window.addEventListener('pointermove', e => {
        if (!this.isDragging) return;
        const dx = e.clientX - this.lastPointerX;
        const dy = e.clientY - this.lastPointerY;
        this.lastPointerX = e.clientX;
        this.lastPointerY = e.clientY;
        this.camYaw = Math.max(-0.55, Math.min(0.55, this.camYaw - dx * 0.004));
        this.camPitch = Math.max(-0.25, Math.min(0.28, this.camPitch + dy * 0.003));
      });
    }

    _animate() {
      this.rafId = requestAnimationFrame(() => this._animate());
      if (!this.enabled || !this.tableVisible || document.hidden) return;

      const dt = Math.min(0.05, this.clock.getDelta());
      const now = this.clock.elapsedTime;

      // Subtle camera orbit positioning (reuse vector to avoid GC pressure)
      const radius = 8.9;
      const camX = Math.sin(this.camYaw) * radius;
      const camZ = Math.cos(this.camYaw) * radius;
      const camY = 6.3 + this.camPitch * 4.5;
      this._tempCamTarget.set(camX, camY, camZ);
      this.camera.position.lerp(this._tempCamTarget, 0.1);
      this.camera.lookAt(0, 0.32, -0.3);

      // Animate seated characters
      for (const actor of Object.values(this.seatActors)) {
        if (!actor.rootGroup.visible) continue;

        // Idle breathing & subtle head look
        const breath = Math.sin(now * 2.1 + actor.phaseOffset) * 0.025;
        actor.bodyGroup.position.y = -0.4 + breath;

        // Lean forward when active turn, lean back when folded
        const targetLean = actor.isFolded ? -0.16 : (actor.isActiveTurn ? 0.14 : 0.02);
        actor.bodyGroup.rotation.x += (targetLean - actor.bodyGroup.rotation.x) * 0.1;

        actor.headGroup.rotation.y = Math.sin(now * 0.9 + actor.phaseOffset) * 0.12;

        if (actor.turnRing.visible) {
          actor.turnRing.rotation.z = now * 1.4;
          const pulse = 1 + Math.sin(now * 5) * 0.06;
          actor.turnRing.scale.set(pulse, pulse, 1);
        }

        // Action gesture animations
        if (actor.anim.type !== 'idle') {
          actor.anim.t += dt;
          const p = Math.min(1, actor.anim.t / Math.max(0.01, actor.anim.duration));

          if (actor.anim.type === 'toss') {
            // Right arm swings forward & up to toss chips!
            const swing = Math.sin(p * Math.PI);
            actor.rightArmPivot.rotation.x = -swing * 1.15;
            actor.rightArmPivot.rotation.z = swing * 0.25;
          } else if (actor.anim.type === 'check') {
            // Double tap on table
            const tap = Math.abs(Math.sin(p * Math.PI * 2));
            actor.rightArmPivot.rotation.x = -tap * 0.45;
          } else if (actor.anim.type === 'fold') {
            const push = Math.sin(p * Math.PI);
            actor.leftArmPivot.rotation.x = -push * 0.55;
          } else if (actor.anim.type === 'win') {
            // Both arms raised cheering!
            const wave = Math.sin(p * Math.PI * 6) * 0.22;
            actor.rightArmPivot.rotation.x = -2.2 + wave;
            actor.leftArmPivot.rotation.x = -2.2 - wave;
          }

          if (p >= 1) {
            actor.anim.type = 'idle';
          }
        } else {
          // Smoothly return arms to resting pose
          actor.rightArmPivot.rotation.x *= 0.85;
          actor.rightArmPivot.rotation.z *= 0.85;
          actor.leftArmPivot.rotation.x *= 0.85;
        }
      }

      // Smoothly drop/elevate community cards
      for (const mesh of this.communityMeshes) {
        if (!mesh.visible) continue;
        const targetY = mesh.userData.targetY || 0.18;
        mesh.position.y += (targetY - mesh.position.y) * 0.18;
      }

      // Animate parabolic flying coins
      for (let i = this.flyingCoins.length - 1; i >= 0; i--) {
        const c = this.flyingCoins[i];
        c.elapsed += dt;
        const activeTime = c.elapsed - c.delay;
        if (activeTime < 0) continue;

        if (activeTime <= c.duration) {
          const u = activeTime / c.duration;
          c.mesh.position.lerpVectors(c.start, c.end, u);
          // Parabolic arc + slight bounce near landing
          const arc = Math.sin(u * Math.PI) * c.arcHeight;
          c.mesh.position.y += arc;
          c.mesh.rotation.x += c.spinX * dt;
          c.mesh.rotation.z += c.spinZ * dt;
        } else {
          // Settle flat on table with brief bounce before merging into pot stack
          const settleProgress = (activeTime - c.duration) / c.settleTime;
          c.mesh.position.copy(c.end);
          c.mesh.position.y += Math.abs(Math.sin(settleProgress * Math.PI * 2)) * 0.12 * (1 - settleProgress);
          c.mesh.rotation.x *= 0.7;
          c.mesh.rotation.z *= 0.7;
          if (settleProgress >= 1) {
            this.scene.remove(c.mesh);
            this.flyingCoins.splice(i, 1);
          }
        }
      }

      this.renderer.render(this.scene, this.camera);
    }
  }

  root.Poker3D = new Poker3DScene();
})(typeof self !== 'undefined' ? self : this);
