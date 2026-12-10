// 全班共用多人連線伺服器網址（維持指定主機）
const SERVER_URL = 'https://cfchen58.synology.me:3443';

// 全域變數：Three.js 場景、渲染器與攝影機
let scene, renderer, camera;
// 走路路人與騎腳踏車公仔陣列
let movers = [];
// 靜態障礙物碰撞陣列
let staticObstacles = [];
// 可行走區域陣列（平台與橋樑）
let walkableAreas = [];
// 水面網格與原始頂點座標
let waterMesh = null;
let waterBasePositions = null;
// 平台周圍水波圈陣列
let rippleRings = [];

// 集章點與數學四選一考題變數
let stampPoints = [];
let activeStampId = null;
let quizCooldownUntil = 0;
let allStampsCompleted = false;

// 玩家角色變數
let playerRig = null;
let playerNickname = '小公主';
let playerConfigCache = {
  nickname: '小公主',
  shirtColor: 0xF472B6,
  hairColor: 0x5D4037,
  hasHat: false,
  hatColor: 0xFACC15,
  hasBackpack: false,
  petType: 'cinnamoroll'
};
let playerTarget = null;
let playerMovePhase = 0;
let playerIsMoving = false;
let playerStarted = false;
let targetMarker = null;
let cameraInitialized = false;

// 多人連線狀態與遠端玩家物件表（key: playerId）
let mpClient = null;
let mpConnected = false;
let mpSelfId = null;
let mpInitialized = false;
let mpRetryTimer = null;
let remotePlayers = new Map();
let lastMoveBroadcastAt = 0;
let renderLoopStarted = false;

// 取得全域 MP 物件
function getMP() {
  if (typeof MP !== 'undefined' && MP) return MP;
  if (typeof window !== 'undefined' && window.MP) return window.MP;
  return null;
}

// 更新右上角多人連線狀態提示
function updateMPStatusBadge(text) {
  const el = document.getElementById('mp-status-badge');
  if (el) el.textContent = text;
}

// 更新左上角集章進度文字
function updateStampHUD() {
  const el = document.getElementById('stamp-count-text');
  const solvedCount = stampPoints.filter((item) => item.solved).length;
  if (el) {
    el.textContent = `已集章：${solvedCount} / ${stampPoints.length}`;
  }
}

// 將遠端集章完成清單同步到本地集章圈顯示
function applyRemoteSolvedStamps(solvedIds) {
  if (!Array.isArray(solvedIds)) return;
  solvedIds.forEach((id) => {
    const sp = stampPoints.find((item) => Number(item.id) === Number(id));
    if (sp && !sp.solved) {
      sp.solved = true;
      if (sp.hollowRing) sp.hollowRing.visible = false;
      if (sp.solidCircle) sp.solidCircle.visible = true;
    }
  });
  allStampsCompleted = stampPoints.every((item) => item.solved);
  updateStampHUD();
}

// 建立或更新遠端玩家 3D 模型
function syncRemotePlayers(playersList) {
  if (!scene) return;
  const list = Array.isArray(playersList)
    ? playersList
    : (playersList && typeof playersList === 'object' ? Object.values(playersList) : []);

  const activeIds = new Set();

  list.forEach((p) => {
    if (!p) return;
    const rawId = p.id !== undefined ? p.id : (p.playerId !== undefined ? p.playerId : p.socketId);
    if (rawId === undefined || rawId === null) return;
    const pid = String(rawId);
    if (mpSelfId && pid === String(mpSelfId)) return;

    activeIds.add(pid);

    let entry = remotePlayers.get(pid);
    if (!entry) {
      const rig = createCuteCapsulePerson({
        nickname: p.nickname || p.name || `玩家 ${pid.slice(-4)}`,
        shirtColor: p.shirtColor || 0x93C5FD,
        hairColor: p.hairColor || 0x4A2C2A,
        pantsColor: p.pantsColor || 0xE2E8F0,
        trimColor: 0xFFFFFF,
        clipColor: 0x38BDF8,
        hasHat: Boolean(p.hasHat),
        hatColor: p.hatColor || 0x38BDF8,
        hasBackpack: Boolean(p.hasBackpack),
        backpackColor: 0x60A5FA,
        petType: 'none'
      });
      rig.root.position.set(
        typeof p.x === 'number' ? p.x : 0,
        typeof p.y === 'number' ? p.y : 1.2,
        typeof p.z === 'number' ? p.z : 0
      );
      scene.add(rig.root);
      entry = {
        rig,
        targetPos: rig.root.position.clone(),
        movePhase: 0,
        nickname: p.nickname || p.name || ''
      };
      remotePlayers.set(pid, entry);
    } else {
      const tx = typeof p.x === 'number' ? p.x : entry.targetPos.x;
      const ty = typeof p.y === 'number' ? p.y : 1.2;
      const tz = typeof p.z === 'number' ? p.z : entry.targetPos.z;
      entry.targetPos.set(tx, ty, tz);
    }

    if (Array.isArray(p.solvedStamps)) {
      applyRemoteSolvedStamps(p.solvedStamps);
    }
  });

  remotePlayers.forEach((entry, pid) => {
    if (!activeIds.has(pid)) {
      if (entry.rig && entry.rig.root && entry.rig.root.parent) {
        entry.rig.root.parent.remove(entry.rig.root);
      }
      remotePlayers.delete(pid);
    }
  });
}

// 每幀平滑移動遠端玩家並更新面向與走路擺動
function updateRemotePlayers() {
  remotePlayers.forEach((entry) => {
    const rig = entry.rig;
    if (!rig || !rig.root) return;

    if (rig.nameSprite && camera) {
      rig.nameSprite.quaternion.copy(camera.quaternion);
    }

    const pos = rig.root.position;
    const dx = entry.targetPos.x - pos.x;
    const dz = entry.targetPos.z - pos.z;
    const dist = Math.hypot(dx, dz);

    if (dist > 0.04) {
      const step = Math.min(dist, 0.11);
      pos.x += (dx / dist) * step;
      pos.z += (dz / dist) * step;
      pos.y = entry.targetPos.y;
      rig.root.lookAt(entry.targetPos.x, pos.y, entry.targetPos.z);

      entry.movePhase += 0.18;
      const swing = Math.sin(entry.movePhase) * 0.65;
      rig.leftLegPivot.rotation.x = swing;
      rig.rightLegPivot.rotation.x = -swing;
      rig.leftArmPivot.rotation.x = -swing * 0.85;
      rig.rightArmPivot.rotation.x = swing * 0.85;
    } else {
      pos.x = entry.targetPos.x;
      pos.z = entry.targetPos.z;
      pos.y = entry.targetPos.y;
      rig.leftLegPivot.rotation.x *= 0.75;
      rig.rightLegPivot.rotation.x *= 0.75;
      rig.leftArmPivot.rotation.x *= 0.75;
      rig.rightArmPivot.rotation.x *= 0.75;
    }
  });
}

// 廣播自身位置與外觀給全班共用伺服器
function broadcastPlayerMove(force = false) {
  const mp = getMP();
  if (!mp || !playerRig || !playerStarted) return;

  const now = performance.now();
  if (!force && now - lastMoveBroadcastAt < 80) return;
  lastMoveBroadcastAt = now;

  try {
    if (typeof mp.move === 'function') {
      const pos = playerRig.root.position;
      mp.move({
        x: Number(pos.x.toFixed(3)),
        y: Number(pos.y.toFixed(3)),
        z: Number(pos.z.toFixed(3)),
        nickname: playerNickname,
        shirtColor: playerConfigCache.shirtColor,
        hairColor: playerConfigCache.hairColor,
        hasHat: playerConfigCache.hasHat,
        hatColor: playerConfigCache.hatColor,
        hasBackpack: playerConfigCache.hasBackpack
      });
    }
  } catch (err) {
    console.warn('MP.move 呼叫略過：', err);
  }
}

// 廣播聊天訊息
function sendMultiplayerChat(text) {
  const mp = getMP();
  if (!mp || typeof mp.chat !== 'function') return;
  if (!text || !String(text).trim()) return;
  try {
    mp.chat({
      nickname: playerNickname,
      message: String(text).trim()
    });
  } catch (err) {
    console.warn('MP.chat 呼叫略過：', err);
  }
}

// 廣播自訂多人事件
function sendMultiplayerEvent(eventName, payload = {}) {
  const mp = getMP();
  if (!mp || typeof mp.send !== 'function') return;
  try {
    mp.send(eventName, {
      from: mpSelfId || null,
      nickname: playerNickname,
      ...payload
    });
  } catch (err) {
    console.warn('MP.send 呼叫略過：', err);
  }
}

// 連線至全班共用伺服器並註冊 MP 事件
function initMultiplayerConnection(attempt = 0) {
  if (mpInitialized) return;

  const mp = getMP();
  if (!mp || typeof mp.connect !== 'function') {
    if (attempt < 20) {
      updateMPStatusBadge('連線狀態：等待 mp.js...');
      clearTimeout(mpRetryTimer);
      mpRetryTimer = setTimeout(() => initMultiplayerConnection(attempt + 1), 300);
    } else {
      updateMPStatusBadge('連線狀態：單機模式（mp.js 未就緒）');
    }
    return;
  }

  mpInitialized = true;
  updateMPStatusBadge('連線狀態：正在連線共用伺服器...');

  try {
    mpClient = mp.connect(SERVER_URL, {
      nickname: playerNickname
    });
    if (mpClient && mpClient.id) {
      mpSelfId = mpClient.id;
    } else if (mp.id) {
      mpSelfId = mp.id;
    }
  } catch (err) {
    console.warn('MP.connect 發生例外，改以單機繼續執行：', err);
    updateMPStatusBadge('連線狀態：連線異常（單機模式）');
    return;
  }

  try {
    if (typeof mp.on === 'function') {
      mp.on('players', (playersData) => {
        mpConnected = true;
        if (!mpSelfId && mp.id) mpSelfId = mp.id;
        syncRemotePlayers(playersData);
        const count = remotePlayers.size + (playerStarted ? 1 : 0);
        updateMPStatusBadge(`多人連線中（線上 ${count} 人）`);
      });

      mp.on('connect', () => {
        mpConnected = true;
        if (mp.id) mpSelfId = mp.id;
        updateMPStatusBadge('多人連線中');
        if (playerStarted) {
          broadcastPlayerMove(true);
        }
      });

      mp.on('disconnect', () => {
        mpConnected = false;
        updateMPStatusBadge('連線狀態：已中斷');
      });
    }

    if (typeof mp.onMessage === 'function') {
      mp.onMessage((msg) => {
        if (!msg) return;
        if (msg.type === 'stamp_solved' && Array.isArray(msg.solvedIds)) {
          applyRemoteSolvedStamps(msg.solvedIds);
        }
      });
    }
  } catch (err) {
    console.warn('註冊 MP 監聽器時發生例外：', err);
  }
}

// 建立膠囊幾何體（圓柱 + 上下半球），相容 Three.js r128
function createCapsuleGeometry(radius, length, capSegments = 12, radialSegments = 16) {
  const group = new THREE.Group();
  const cylMesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, radialSegments, 1));
  group.add(cylMesh);

  const topCapMesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, radialSegments, capSegments, 0, Math.PI * 2, 0, Math.PI / 2)
  );
  topCapMesh.position.y = length / 2;
  group.add(topCapMesh);

  const botCapMesh = new THREE.Mesh(
    new THREE.SphereGeometry(radius, radialSegments, capSegments, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2)
  );
  botCapMesh.position.y = -length / 2;
  group.add(botCapMesh);

  return group;
}

// 建立套用材質與陰影的膠囊物件
function buildCapsuleMesh(radius, length, material, castShadow = true, receiveShadow = true) {
  const capGroup = createCapsuleGeometry(radius, length, 12, 16);
  capGroup.traverse((child) => {
    if (child.isMesh) {
      child.material = material;
      child.castShadow = castShadow;
      child.receiveShadow = receiveShadow;
    }
  });
  return capGroup;
}

// 建立正面五官組件
function createFrontFaceFeatures(scale = 1, isPet = false, petType = '') {
  const faceGroup = new THREE.Group();

  const eyeDarkMat = new THREE.MeshStandardMaterial({ color: 0x221324, roughness: 0.25 });
  const whiteMat = new THREE.MeshStandardMaterial({
    color: 0xFFFFFF,
    emissive: 0xFFFFFF,
    emissiveIntensity: 0.35,
    roughness: 0.2
  });
  const blushMat = new THREE.MeshStandardMaterial({
    color: 0xFF7EB3,
    transparent: true,
    opacity: 0.65,
    roughness: 0.6
  });
  const mouthMat = new THREE.MeshStandardMaterial({ color: 0xC94A6A, roughness: 0.4 });

  const eyeX = isPet ? 0.068 * scale : 0.112 * scale;
  const eyeY = isPet ? -0.015 * scale : -0.02 * scale;
  const zFront = isPet ? 0.188 * scale : 0.348 * scale;

  [-1, 1].forEach((dir) => {
    const eyeUnit = new THREE.Group();
    eyeUnit.position.set(dir * eyeX, eyeY, zFront);
    eyeUnit.rotation.y = dir * (isPet ? 0.28 : 0.25);

    const iris = new THREE.Mesh(
      new THREE.SphereGeometry(isPet ? 0.036 * scale : 0.055 * scale, 16, 16),
      eyeDarkMat
    );
    iris.scale.set(1, isPet ? 1.15 : 1.25, 0.35);
    eyeUnit.add(iris);

    const hiMain = new THREE.Mesh(
      new THREE.SphereGeometry(isPet ? 0.013 * scale : 0.02 * scale, 10, 10),
      whiteMat
    );
    hiMain.position.set(-0.014 * scale, 0.018 * scale, 0.016 * scale);
    eyeUnit.add(hiMain);

    const hiSub = new THREE.Mesh(
      new THREE.SphereGeometry(isPet ? 0.007 * scale : 0.011 * scale, 8, 8),
      whiteMat
    );
    hiSub.position.set(0.014 * scale, -0.014 * scale, 0.016 * scale);
    eyeUnit.add(hiSub);

    const blush = new THREE.Mesh(
      new THREE.SphereGeometry(isPet ? 0.035 * scale : 0.052 * scale, 12, 12),
      blushMat
    );
    blush.scale.set(1.25, 0.65, 0.25);
    blush.position.set(dir * (isPet ? 0.028 * scale : 0.04 * scale), -0.042 * scale, -0.006 * scale);
    eyeUnit.add(blush);

    faceGroup.add(eyeUnit);
  });

  if (isPet && petType === 'pompom') {
    const noseMat = new THREE.MeshStandardMaterial({ color: 0x6D4C41, roughness: 0.5 });
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.022 * scale, 12, 12), noseMat);
    nose.scale.set(1.2, 0.8, 0.5);
    nose.position.set(0, -0.032 * scale, zFront + 0.004 * scale);
    faceGroup.add(nose);
  }

  const mouthCurve = new THREE.TorusGeometry(
    isPet ? 0.024 * scale : 0.034 * scale,
    isPet ? 0.006 * scale : 0.0085 * scale,
    8,
    16,
    Math.PI * 0.85
  );
  const mouth = new THREE.Mesh(mouthCurve, mouthMat);
  mouth.rotation.z = Math.PI + Math.PI * 0.075;
  mouth.position.set(0, isPet ? -0.058 * scale : -0.086 * scale, zFront - 0.004 * scale);
  faceGroup.add(mouth);

  return faceGroup;
}

// 建立精緻立體髮型
function createRefinedHairGroup(headRadius, hairColor, accentColor = 0xFFFFFF) {
  const hairGroup = new THREE.Group();
  const hairMat = new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.55 });
  const clipMat = new THREE.MeshStandardMaterial({ color: accentColor, roughness: 0.35 });

  const crownCap = new THREE.Mesh(
    new THREE.SphereGeometry(headRadius * 1.045, 28, 22, 0, Math.PI * 2, 0, Math.PI * 0.56),
    hairMat
  );
  crownCap.rotation.x = -0.22;
  crownCap.castShadow = true;
  hairGroup.add(crownCap);

  const bangs = new THREE.Mesh(
    new THREE.CylinderGeometry(
      headRadius * 1.03,
      headRadius * 1.04,
      0.13,
      24,
      1,
      false,
      -Math.PI * 0.42,
      Math.PI * 0.84
    ),
    hairMat
  );
  bangs.position.set(0, headRadius * 0.34, 0.01);
  bangs.castShadow = true;
  hairGroup.add(bangs);

  [-1, 1].forEach((side) => {
    const sideLock = buildCapsuleMesh(0.068, 0.24, hairMat);
    sideLock.position.set(side * (headRadius * 0.96), -0.03, 0.04);
    sideLock.rotation.z = side * 0.14;
    hairGroup.add(sideLock);

    const hairPin = new THREE.Mesh(new THREE.SphereGeometry(0.032, 10, 10), clipMat);
    hairPin.position.set(side * (headRadius * 0.88), headRadius * 0.42, 0.16);
    hairGroup.add(hairPin);
  });

  return hairGroup;
}

// 建立精緻人物服裝組件
function createRefinedOutfitGroup(bodyRadius, bodyCylLen, hipY, shirtColor, trimColor = 0xFFFFFF) {
  const outfitGroup = new THREE.Group();
  const shirtMat = new THREE.MeshStandardMaterial({ color: shirtColor, roughness: 0.48 });
  const trimMat = new THREE.MeshStandardMaterial({ color: trimColor, roughness: 0.35 });

  const torso = buildCapsuleMesh(bodyRadius, bodyCylLen, shirtMat);
  torso.position.set(0, hipY + 0.24, 0);
  outfitGroup.add(torso);

  const collar = new THREE.Mesh(
    new THREE.TorusGeometry(bodyRadius * 0.72, 0.028, 10, 20),
    trimMat
  );
  collar.rotation.x = Math.PI / 2;
  collar.position.set(0, hipY + 0.49, 0.01);
  outfitGroup.add(collar);

  const waistBelt = new THREE.Mesh(
    new THREE.CylinderGeometry(bodyRadius * 1.03, bodyRadius * 1.03, 0.065, 20),
    trimMat
  );
  waistBelt.position.set(0, hipY + 0.12, 0);
  outfitGroup.add(waistBelt);

  const bowL = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 10), trimMat);
  bowL.scale.set(1.2, 0.8, 0.6);
  bowL.position.set(-0.042, hipY + 0.34, bodyRadius + 0.015);
  outfitGroup.add(bowL);

  const bowR = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 10), trimMat);
  bowR.scale.set(1.2, 0.8, 0.6);
  bowR.position.set(0.042, hipY + 0.34, bodyRadius + 0.015);
  outfitGroup.add(bowR);

  const bowKnot = new THREE.Mesh(new THREE.SphereGeometry(0.025, 10, 10), shirtMat);
  bowKnot.position.set(0, hipY + 0.34, bodyRadius + 0.025);
  outfitGroup.add(bowKnot);

  return { outfitGroup, shirtMat, trimMat };
}

// 建立頭頂暱稱 Sprite 牌
function createNicknameSprite(nickname) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 56;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = 'rgba(74, 28, 82, 0.78)';
  ctx.fillRect(28, 8, canvas.width - 56, canvas.height - 16);

  ctx.fillStyle = '#FFF9FC';
  ctx.font = 'bold 22px sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText((nickname && nickname.trim()) ? nickname.trim() : '小公主', canvas.width / 2, canvas.height / 2);

  const tex = new THREE.CanvasTexture(canvas);
  tex.encoding = THREE.sRGBEncoding;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(1.45, 0.34, 1);
  return sprite;
}

// 建立公主風粉金斜條紋畫布貼圖
function createPrincessBorderTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FCD34D';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#EC4899';
  for (let i = -128; i < canvas.width + 128; i += 32) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 16, 0);
    ctx.lineTo(i - 112, canvas.height);
    ctx.lineTo(i - 128, canvas.height);
    ctx.closePath();
    ctx.fill();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(8, 1);
  texture.encoding = THREE.sRGBEncoding;
  return texture;
}

// 建立五隻三麗鷗立體寵物
function createSanrioPetMesh(petType = 'cinnamoroll') {
  const petGroup = new THREE.Group();

  const configs = {
    cinnamoroll: { body: 0xFFFFFF, ear: 0xFFFFFF, accent: 0x3B82F6, mode: 'cinnamoroll' },
    melody: { body: 0xFFFFFF, ear: 0xF472B6, accent: 0xDB2777, mode: 'melody' },
    kuromi: { body: 0xFCE7F3, ear: 0x1E162B, accent: 0xEC4899, mode: 'kuromi' },
    pompom: { body: 0xFFD95A, ear: 0xF5B82E, accent: 0x6D4C41, mode: 'pompom' },
    pochacco: { body: 0xFFFFFF, ear: 0x1E293B, accent: 0xEF4444, mode: 'pochacco' }
  };

  const cfg = configs[petType] || configs.cinnamoroll;
  const bodyMat = new THREE.MeshStandardMaterial({ color: cfg.body, roughness: 0.42 });
  const earMat = new THREE.MeshStandardMaterial({ color: cfg.ear, roughness: 0.45 });
  const accentMat = new THREE.MeshStandardMaterial({ color: cfg.accent, roughness: 0.35 });

  const body = buildCapsuleMesh(0.135, 0.18, bodyMat);
  body.rotation.x = Math.PI / 2;
  body.position.set(0, 0.15, -0.02);
  petGroup.add(body);

  [[-0.08, 0.05], [0.08, 0.05], [-0.08, -0.08], [0.08, -0.08]].forEach(([lx, lz]) => {
    const paw = buildCapsuleMesh(0.042, 0.065, bodyMat);
    paw.position.set(lx, 0.06, lz);
    petGroup.add(paw);
  });

  const petHeadGroup = new THREE.Group();
  petHeadGroup.position.set(0, 0.34, 0.11);

  const headSphere = new THREE.Mesh(new THREE.SphereGeometry(0.195, 28, 28), bodyMat);
  headSphere.castShadow = true;
  petHeadGroup.add(headSphere);

  petHeadGroup.add(createFrontFaceFeatures(1.0, true, cfg.mode));

  if (cfg.mode === 'cinnamoroll') {
    [-1, 1].forEach((side) => {
      const ear = buildCapsuleMesh(0.052, 0.28, earMat);
      ear.position.set(side * 0.25, -0.04, 0.0);
      ear.rotation.z = side * 1.18;
      ear.castShadow = true;
      petHeadGroup.add(ear);
    });
    const tail = new THREE.Mesh(new THREE.TorusGeometry(0.058, 0.022, 10, 16), accentMat);
    tail.position.set(0, -0.13, -0.29);
    petGroup.add(tail);
  } else if (cfg.mode === 'melody') {
    const hood = new THREE.Mesh(
      new THREE.SphereGeometry(0.203, 24, 20, 0, Math.PI * 2, 0, Math.PI * 0.48),
      earMat
    );
    hood.rotation.x = -0.14;
    hood.position.set(0, 0.035, -0.01);
    petHeadGroup.add(hood);

    [-1, 1].forEach((side) => {
      const ear = buildCapsuleMesh(0.048, 0.215, earMat);
      ear.position.set(side * 0.215, -0.06, 0.0);
      ear.rotation.z = side * 0.42;
      ear.castShadow = true;
      petHeadGroup.add(ear);
    });

    const bowLeft = new THREE.Mesh(new THREE.SphereGeometry(0.044, 12, 12), accentMat);
    bowLeft.position.set(0.095, 0.17, 0.09);
    petHeadGroup.add(bowLeft);

    const bowRight = new THREE.Mesh(new THREE.SphereGeometry(0.044, 12, 12), accentMat);
    bowRight.position.set(0.15, 0.15, 0.08);
    petHeadGroup.add(bowRight);
  } else if (cfg.mode === 'kuromi') {
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(0.204, 24, 20, 0, Math.PI * 2, 0, Math.PI * 0.48),
      earMat
    );
    cap.rotation.x = -0.14;
    cap.position.set(0, 0.03, -0.01);
    petHeadGroup.add(cap);

    [-1, 1].forEach((side) => {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.06, 0.24, 12), earMat);
      ear.position.set(side * 0.15, 0.16, -0.01);
      ear.rotation.z = side * -0.42;
      ear.rotation.x = -0.2;
      ear.castShadow = true;
      petHeadGroup.add(ear);
    });

    const badge = new THREE.Mesh(new THREE.SphereGeometry(0.044, 12, 12), accentMat);
    badge.position.set(0, 0.165, 0.11);
    petHeadGroup.add(badge);
  } else if (cfg.mode === 'pompom') {
    const beret = new THREE.Mesh(new THREE.CylinderGeometry(0.095, 0.115, 0.055, 18), accentMat);
    beret.position.set(0.015, 0.2, 0.01);
    beret.rotation.z = -0.14;
    petHeadGroup.add(beret);

    [-1, 1].forEach((side) => {
      const ear = buildCapsuleMesh(0.048, 0.16, earMat);
      ear.position.set(side * 0.21, -0.02, 0.0);
      ear.rotation.z = side * 0.6;
      ear.castShadow = true;
      petHeadGroup.add(ear);
    });
  } else if (cfg.mode === 'pochacco') {
    [-1, 1].forEach((side) => {
      const ear = buildCapsuleMesh(0.048, 0.17, earMat);
      ear.position.set(side * 0.22, -0.02, 0.0);
      ear.rotation.z = side * 0.56;
      ear.castShadow = true;
      petHeadGroup.add(ear);
    });

    const scarf = new THREE.Mesh(new THREE.CylinderGeometry(0.142, 0.152, 0.05, 18), accentMat);
    scarf.position.set(0, 0.21, 0.04);
    petGroup.add(scarf);
  }

  petGroup.add(petHeadGroup);
  petGroup.scale.set(1.32, 1.32, 1.32);
  petGroup.position.set(-0.95, 1.2, -0.75);
  return petGroup;
}

// 初始化 Three.js 場景、攝影機與渲染器
function initThreeScene() {
  if (typeof THREE === 'undefined') {
    console.error('THREE 未載入');
    updateMPStatusBadge('錯誤：Three.js 未載入');
    return;
  }

  if (renderer && renderer.domElement && renderer.domElement.parentNode) {
    renderer.domElement.parentNode.removeChild(renderer.domElement);
  }

  movers = [];
  staticObstacles = [];
  walkableAreas = [];
  rippleRings = [];
  stampPoints = [];
  activeStampId = null;
  quizCooldownUntil = 0;
  allStampsCompleted = false;
  playerRig = null;
  playerTarget = null;
  playerIsMoving = false;
  targetMarker = null;
  cameraInitialized = false;
  remotePlayers.clear();

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xCFE8FA);
  scene.fog = new THREE.Fog(0xCFE8FA, 80, 250);

  const w = window.innerWidth || 800;
  const h = window.innerHeight || 600;
  camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 1000);
  camera.position.set(11, 13, 14);
  camera.lookAt(0, 1.2, 0);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.outputEncoding = THREE.sRGBEncoding;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.style.position = 'fixed';
  renderer.domElement.style.top = '0px';
  renderer.domElement.style.left = '0px';
  renderer.domElement.style.zIndex = '0';
  document.body.appendChild(renderer.domElement);

  setupLights();
  createWater();
  createPlatformsAndBridges();
  populateProps();
  createStampPoints();
  createTargetMarker();
  createMovers();
  updateStampHUD();

  startMainRenderLoop();
  initMultiplayerConnection(0);
}

// 主渲染迴圈
function startMainRenderLoop() {
  if (renderLoopStarted) return;
  renderLoopStarted = true;

  function animateFrame() {
    requestAnimationFrame(animateFrame);
    updateWaterAnimation();
    updateMovers();
    updatePlayer();
    if (renderer && scene && camera) {
      renderer.render(scene, camera);
    }
  }
  animateFrame();
}

// 設定環境光與平行光
function setupLights() {
  const hemiLight = new THREE.HemisphereLight(0xFFF0F6, 0x7DD3FC, 0.72);
  hemiLight.position.set(0, 65, 0);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xFFFBEB, 0.82);
  dirLight.position.set(34, 52, 34);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.width = 2048;
  dirLight.shadow.mapSize.height = 2048;
  dirLight.shadow.camera.left = -45;
  dirLight.shadow.camera.right = 45;
  dirLight.shadow.camera.top = 45;
  dirLight.shadow.camera.bottom = -45;
  dirLight.shadow.camera.near = 5;
  dirLight.shadow.camera.far = 140;
  dirLight.shadow.bias = -0.0005;
  scene.add(dirLight);
}

// 建立波浪水面
function createWater() {
  const waterGeo = new THREE.PlaneGeometry(450, 450, 90, 90);
  waterBasePositions = waterGeo.attributes.position.array.slice();
  const waterMat = new THREE.MeshStandardMaterial({
    color: 0x6CC3FA,
    roughness: 0.28,
    metalness: 0.08
  });
  waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.rotation.x = -Math.PI / 2;
  waterMesh.position.y = 0;
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);
}

// 每幀更新水面波浪、平台水波圈與空心橘圈呼吸效果
function updateWaterAnimation() {
  const t = performance.now() * 0.0022;

  if (waterMesh && waterBasePositions) {
    const posAttr = waterMesh.geometry.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const bx = waterBasePositions[i * 3];
      const by = waterBasePositions[i * 3 + 1];
      if (bx * bx + by * by < 3600) {
        const wave = Math.sin(bx * 0.22 + t) * 0.05 + Math.cos(by * 0.22 + t * 0.85) * 0.05;
        posAttr.setZ(i, wave);
      }
    }
    posAttr.needsUpdate = true;
    waterMesh.geometry.computeVertexNormals();
  }

  rippleRings.forEach((ring, idx) => {
    const pulse = (Math.sin(t * 1.4 + idx * 1.2) + 1) * 0.5;
    const scale = 1.0 + pulse * 0.04;
    ring.scale.set(scale, scale, 1);
    ring.material.opacity = 0.45 - pulse * 0.22;
  });

  stampPoints.forEach((sp) => {
    if (!sp.solved && sp.hollowRing) {
      const p = 1 + Math.sin(t * 2.2 + sp.id) * 0.06;
      sp.hollowRing.scale.set(p, p, 1);
    }
  });
}

// 建立單一方形公主風小島平台
function buildPlatform(x, z, width, depth) {
  const height = 1.2;
  const geo = new THREE.BoxGeometry(width, height, depth);
  const borderTex = createPrincessBorderTexture();

  const topMat = new THREE.MeshStandardMaterial({ color: 0xF5E6EE, roughness: 0.78 });
  const bottomMat = new THREE.MeshStandardMaterial({ color: 0x5B3A6B, roughness: 0.85 });
  const sideMat = new THREE.MeshStandardMaterial({ map: borderTex, roughness: 0.55 });

  const platform = new THREE.Mesh(geo, [sideMat, sideMat, topMat, bottomMat, sideMat, sideMat]);
  platform.position.set(x, height / 2, z);
  platform.receiveShadow = true;
  platform.castShadow = true;
  scene.add(platform);

  const lawnMat = new THREE.MeshStandardMaterial({ color: 0xF7CFE3, roughness: 0.82 });
  const lawnPatch = new THREE.Mesh(new THREE.BoxGeometry(width - 1.4, 0.03, depth - 1.4), lawnMat);
  lawnPatch.position.set(x, height + 0.015, z);
  lawnPatch.receiveShadow = true;
  scene.add(lawnPatch);

  const pathMat = new THREE.MeshStandardMaterial({ color: 0xFCD34D, roughness: 0.65 });
  const pathDiag = new THREE.Mesh(new THREE.BoxGeometry(width * 0.78, 0.04, 1.7), pathMat);
  pathDiag.position.set(x, height + 0.02, z);
  pathDiag.rotation.y = Math.PI / 4;
  pathDiag.receiveShadow = true;
  scene.add(pathDiag);

  const plazaMat = new THREE.MeshStandardMaterial({ color: 0xF4A8CC, roughness: 0.6 });
  const plaza = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 2.1, 0.05, 28), plazaMat);
  plaza.position.set(x, height + 0.025, z);
  plaza.receiveShadow = true;
  scene.add(plaza);

  const flowerColors = [0xFF69A5, 0xFACC15, 0xD8B4FE, 0xFB7185];
  const flowerOffsets = [
    [-width * 0.34, -depth * 0.16],
    [-width * 0.16, -depth * 0.34],
    [width * 0.34, depth * 0.16],
    [width * 0.16, depth * 0.34],
    [-width * 0.32, depth * 0.24],
    [width * 0.32, -depth * 0.24]
  ];
  flowerOffsets.forEach(([ox, oz], idx) => {
    const fGroup = new THREE.Group();
    fGroup.position.set(x + ox, height + 0.04, z + oz);
    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.03, 0.22, 6),
      new THREE.MeshStandardMaterial({ color: 0x6EE7B7, roughness: 0.8 })
    );
    stem.position.y = 0.11;
    fGroup.add(stem);

    const petal = new THREE.Mesh(
      new THREE.SphereGeometry(0.13, 12, 12),
      new THREE.MeshStandardMaterial({ color: flowerColors[idx % flowerColors.length], roughness: 0.45 })
    );
    petal.position.y = 0.24;
    petal.castShadow = true;
    fGroup.add(petal);
    scene.add(fGroup);
  });

  const ringGeo = new THREE.RingGeometry(width * 0.495, width * 0.535, 4);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xFFFFFF,
    transparent: true,
    opacity: 0.35,
    side: THREE.DoubleSide
  });
  const ringMesh = new THREE.Mesh(ringGeo, ringMat);
  ringMesh.rotation.x = -Math.PI / 2;
  ringMesh.rotation.z = Math.PI / 4;
  ringMesh.position.set(x, 0.03, z);
  scene.add(ringMesh);
  rippleRings.push(ringMesh);

  walkableAreas.push({
    type: 'box',
    cx: x,
    cz: z,
    halfW: width / 2 - 0.35,
    halfD: depth / 2 - 0.35
  });
}

// 建立連接橋與金黃欄杆
function buildBridge(x1, z1, x2, z2, width) {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const length = Math.hypot(dx, dz) + 1.2;
  const angle = Math.atan2(dx, dz);

  const bridgeGroup = new THREE.Group();
  const midX = (x1 + x2) / 2;
  const midZ = (z1 + z2) / 2;
  bridgeGroup.position.set(midX, 1.15, midZ);
  bridgeGroup.rotation.y = angle;

  const deck = new THREE.Mesh(
    new THREE.BoxGeometry(width, 0.24, length),
    new THREE.MeshStandardMaterial({ color: 0xE9B5F5, roughness: 0.65 })
  );
  deck.receiveShadow = true;
  deck.castShadow = true;
  bridgeGroup.add(deck);

  const railMat = new THREE.MeshStandardMaterial({ color: 0xFACC15, roughness: 0.35 });
  const sideOffset = width / 2 - 0.12;

  [-1, 1].forEach((side) => {
    const topRail = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, length), railMat);
    topRail.position.set(side * sideOffset, 0.92, 0);
    topRail.castShadow = true;
    bridgeGroup.add(topRail);

    const midRail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, length), railMat);
    midRail.position.set(side * sideOffset, 0.5, 0);
    midRail.castShadow = true;
    bridgeGroup.add(midRail);

    const postCount = Math.max(2, Math.floor(length / 1.4));
    for (let i = 0; i <= postCount; i++) {
      const pz = -length / 2 + (length / postCount) * i;
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.94, 8), railMat);
      post.position.set(side * sideOffset, 0.47, pz);
      post.castShadow = true;
      bridgeGroup.add(post);
    }
  });

  scene.add(bridgeGroup);

  const dirX = Math.sin(angle);
  const dirZ = Math.cos(angle);
  const rightX = Math.cos(angle);
  const rightZ = -Math.sin(angle);
  walkableAreas.push({
    type: 'orientedBox',
    cx: midX,
    cz: midZ,
    dirX,
    dirZ,
    rightX,
    rightZ,
    halfLen: length / 2 + 1.2,
    halfWid: width / 2 - 0.25
  });
}

// 建立 3 座公主小島與 2 座橋
function createPlatformsAndBridges() {
  buildPlatform(-15, -15, 16, 16);
  buildPlatform(0, 0, 16, 16);
  buildPlatform(15, 15, 16, 16);

  buildBridge(-9.4, -9.4, -5.6, -5.6, 3.2);
  buildBridge(5.6, 5.6, 9.4, 9.4, 3.2);
}

// 建立公主風櫻花樹與紫夢幻樹
function createTree(x, z, isPurple = false) {
  const treeGroup = new THREE.Group();
  treeGroup.position.set(x, 1.2, z);

  const trunk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.24, 0.38, 2.4, 8),
    new THREE.MeshStandardMaterial({ color: 0x8D6E63, roughness: 0.85 })
  );
  trunk.position.y = 1.2;
  trunk.castShadow = true;
  trunk.receiveShadow = true;
  treeGroup.add(trunk);

  const palette = isPurple ? [0xC084FC, 0xA855F7, 0xE9D5FF] : [0xF472B6, 0xEC4899, 0xFBCFE8];
  const spheres = [
    { radius: 1.48, x: 0, y: 2.95, z: 0, color: palette[0] },
    { radius: 1.12, x: 0.82, y: 2.5, z: 0.45, color: palette[1] },
    { radius: 0.92, x: -0.75, y: 2.65, z: -0.48, color: palette[2] }
  ];

  spheres.forEach((s) => {
    const leaf = new THREE.Mesh(
      new THREE.IcosahedronGeometry(s.radius, 0),
      new THREE.MeshStandardMaterial({ color: s.color, roughness: 0.65, flatShading: true })
    );
    leaf.position.set(s.x, s.y, s.z);
    leaf.rotation.set(s.x * 0.5, s.z * 0.5, 0);
    leaf.castShadow = true;
    leaf.receiveShadow = true;
    treeGroup.add(leaf);
  });

  scene.add(treeGroup);
  staticObstacles.push({ x, z, radius: 0.85 });
}

// 建立公主風長椅
function createBench(x, z, rotY = 0) {
  const benchGroup = new THREE.Group();
  benchGroup.position.set(x, 1.2, z);
  benchGroup.rotation.y = rotY;

  const woodMat = new THREE.MeshStandardMaterial({ color: 0xEC4899, roughness: 0.65 });
  const legMat = new THREE.MeshStandardMaterial({ color: 0xFACC15, roughness: 0.4 });

  const seat = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.14, 0.78), woodMat);
  seat.position.set(0, 0.5, 0);
  seat.castShadow = true;
  seat.receiveShadow = true;
  benchGroup.add(seat);

  const back = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.68, 0.12), woodMat);
  back.position.set(0, 0.86, -0.34);
  back.rotation.x = -0.18;
  back.castShadow = true;
  benchGroup.add(back);

  [-1.0, 1.0].forEach((ax) => {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.08, 0.74), legMat);
    arm.position.set(ax, 0.72, 0);
    arm.castShadow = true;
    benchGroup.add(arm);
  });

  [[-0.85, -0.26], [0.85, -0.26], [-0.85, 0.26], [0.85, 0.26]].forEach(([lx, lz]) => {
    const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.5, 8), legMat);
    leg.position.set(lx, 0.25, lz);
    leg.castShadow = true;
    benchGroup.add(leg);
  });

  scene.add(benchGroup);
  staticObstacles.push({ x, z, radius: 0.9 });
}

// 建立公主風路燈
function createStreetLamp(x, z) {
  const lampGroup = new THREE.Group();
  lampGroup.position.set(x, 1.2, z);

  const metalMat = new THREE.MeshStandardMaterial({ color: 0x9333EA, roughness: 0.4 });
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.38, 0.32, 12), metalMat);
  base.position.y = 0.16;
  base.castShadow = true;
  lampGroup.add(base);

  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.125, 3.7, 12), metalMat);
  pole.position.y = 1.85;
  pole.castShadow = true;
  lampGroup.add(pole);

  const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.5, 0.16, 14), metalMat);
  cap.position.y = 4.12;
  cap.castShadow = true;
  lampGroup.add(cap);

  const bulb = new THREE.Mesh(
    new THREE.SphereGeometry(0.38, 16, 16),
    new THREE.MeshStandardMaterial({ color: 0xFFF9C4, emissive: 0xFACC15, emissiveIntensity: 0.85 })
  );
  bulb.position.y = 3.85;
  lampGroup.add(bulb);

  scene.add(lampGroup);
  staticObstacles.push({ x, z, radius: 0.45 });
}

// 建立灌木與粉晶裝飾
function createIslandDecor(x, z, isRock = false) {
  if (isRock) {
    const rock = new THREE.Mesh(
      new THREE.DodecahedronGeometry(0.42, 0),
      new THREE.MeshStandardMaterial({ color: 0xF472B6, roughness: 0.6, flatShading: true })
    );
    rock.position.set(x, 1.2 + 0.24, z);
    rock.castShadow = true;
    rock.receiveShadow = true;
    scene.add(rock);
    staticObstacles.push({ x, z, radius: 0.42 });
  } else {
    const bushMat = new THREE.MeshStandardMaterial({ color: 0xF9A8D4, roughness: 0.7 });
    const bush1 = new THREE.Mesh(new THREE.SphereGeometry(0.36, 12, 12), bushMat);
    bush1.position.set(x, 1.2 + 0.25, z);
    bush1.castShadow = true;
    bush1.receiveShadow = true;
    scene.add(bush1);

    const bush2 = new THREE.Mesh(new THREE.SphereGeometry(0.26, 10, 10), bushMat);
    bush2.position.set(x + 0.26, 1.2 + 0.18, z + 0.12);
    bush2.castShadow = true;
    scene.add(bush2);
    staticObstacles.push({ x, z, radius: 0.45 });
  }
}

// 配置島嶼裝飾物
function populateProps() {
  createTree(-20.4, -19.8, false);
  createTree(-9.6, -20.4, true);
  createTree(-20.4, -9.6, true);
  createBench(-19.8, -14.8, Math.PI / 2);
  createStreetLamp(-10.4, -10.4);
  createIslandDecor(-13.8, -20.4, false);
  createIslandDecor(-10.2, -21.0, true);

  createTree(-5.8, 5.8, true);
  createTree(5.8, -5.8, false);
  createBench(-5.4, 2.2, Math.PI / 2);
  createStreetLamp(5.4, -2.2);
  createIslandDecor(6.2, 6.2, true);
  createIslandDecor(-6.2, -6.2, false);

  createTree(20.4, 9.6, false);
  createTree(20.4, 20.4, true);
  createTree(9.6, 20.4, false);
  createBench(14.8, 19.8, 0);
  createStreetLamp(10.4, 10.4);
  createIslandDecor(20.8, 13.8, false);
  createIslandDecor(13.8, 20.8, true);
}

// 建立 5 個集章點與數學四選一考題
function createStampPoints() {
  const configs = [
    { id: 1, x: -14.5, z: -14.5, question: '14 + 28 = ？', options: ['32', '42', '46', '52'], answerIndex: 1 },
    { id: 2, x: -3.2, z: -2.8, question: '9 × 7 = ？', options: ['56', '61', '63', '72'], answerIndex: 2 },
    { id: 3, x: 3.4, z: -2.2, question: '84 ÷ 4 = ？', options: ['18', '21', '24', '26'], answerIndex: 1 },
    { id: 4, x: 13.5, z: 13.5, question: '50 − 17 × 2 = ？', options: ['16', '24', '33', '66'], answerIndex: 0 },
    { id: 5, x: 17.5, z: 14.5, question: '12 × 5 + 15 = ？', options: ['65', '70', '75', '85'], answerIndex: 2 }
  ];

  const orangeColor = 0xFF7A00;

  configs.forEach((cfg) => {
    const group = new THREE.Group();
    group.position.set(cfg.x, 1.23, cfg.z);

    const hollowRing = new THREE.Mesh(
      new THREE.RingGeometry(0.52, 0.74, 32),
      new THREE.MeshBasicMaterial({ color: orangeColor, side: THREE.DoubleSide })
    );
    hollowRing.rotation.x = -Math.PI / 2;
    group.add(hollowRing);

    const solidCircle = new THREE.Mesh(
      new THREE.CircleGeometry(0.74, 32),
      new THREE.MeshBasicMaterial({ color: orangeColor, side: THREE.DoubleSide })
    );
    solidCircle.rotation.x = -Math.PI / 2;
    solidCircle.position.y = 0.01;
    solidCircle.visible = false;
    group.add(solidCircle);

    scene.add(group);

    stampPoints.push({
      id: cfg.id,
      x: cfg.x,
      z: cfg.z,
      question: cfg.question,
      options: cfg.options,
      answerIndex: cfg.answerIndex,
      solved: false,
      group,
      hollowRing,
      solidCircle
    });
  });
}

// 開啟數學選擇題視窗
function openMathQuizModal(sp) {
  const modal = document.getElementById('quiz-modal');
  const titleEl = document.getElementById('quiz-title');
  const qEl = document.getElementById('quiz-question');
  const optsEl = document.getElementById('quiz-options');
  const fbEl = document.getElementById('quiz-feedback');
  if (!modal || !qEl || !optsEl) return;

  if (titleEl) titleEl.textContent = `集章點 #${sp.id}`;
  qEl.textContent = sp.question;
  if (fbEl) {
    fbEl.textContent = '';
    fbEl.style.color = '#4A1C52';
  }
  optsEl.innerHTML = '';

  sp.options.forEach((optText, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiz-opt-btn';
    btn.textContent = optText;
    btn.addEventListener('click', () => {
      if (idx === sp.answerIndex) {
        if (fbEl) {
          fbEl.textContent = '答對了！印章已蓋下 ✨';
          fbEl.style.color = '#15803D';
        }
        markStampSolved(sp.id);
        setTimeout(() => {
          closeMathQuizModal(1200);
        }, 550);
      } else {
        if (fbEl) {
          fbEl.textContent = '再算算看喔！';
          fbEl.style.color = '#DC2626';
        }
      }
    });
    optsEl.appendChild(btn);
  });

  modal.classList.add('show');
}

// 關閉數學選擇題視窗並設定短暫冷卻避免立刻重複彈出
function closeMathQuizModal(cooldownMs = 1500) {
  const modal = document.getElementById('quiz-modal');
  if (modal) modal.classList.remove('show');
  activeStampId = null;
  quizCooldownUntil = performance.now() + cooldownMs;
}

// 答對時將空心橘圈改為實心橘圈，並透過 MP.progress 同步進度
function markStampSolved(stampId) {
  const sp = stampPoints.find((item) => item.id === stampId);
  if (!sp) return;
  sp.solved = true;
  if (sp.hollowRing) sp.hollowRing.visible = false;
  if (sp.solidCircle) sp.solidCircle.visible = true;
  updateStampHUD();

  const solvedIds = stampPoints.filter((item) => item.solved).map((item) => item.id);
  allStampsCompleted = solvedIds.length === stampPoints.length;

  const mp = getMP();
  if (mp && typeof mp.progress === 'function') {
    try {
      mp.progress({
        stampId,
        solvedIds,
        solvedCount: solvedIds.length,
        totalCount: stampPoints.length,
        completed: allStampsCompleted
      });
    } catch (err) {
      console.warn('MP.progress 呼叫略過：', err);
    }
  }
  sendMultiplayerEvent('stamp_solved', {
    stampId,
    solvedIds,
    completed: allStampsCompleted
  });
}

// 建立玩家點擊地面時的 3D 光圈標記
function createTargetMarker() {
  targetMarker = new THREE.Mesh(
    new THREE.RingGeometry(0.28, 0.5, 24),
    new THREE.MeshBasicMaterial({ color: 0xEC4899, transparent: true, opacity: 0.85, side: THREE.DoubleSide })
  );
  targetMarker.rotation.x = -Math.PI / 2;
  targetMarker.position.set(0, 1.25, 0);
  targetMarker.visible = false;
  scene.add(targetMarker);
}

// 建立角色
function createCuteCapsulePerson(opts) {
  const shirtColor = opts.shirtColor || 0xF472B6;
  const hairColor = opts.hairColor || 0x5D4037;
  const skinColor = opts.skinColor || 0xF5D5C3;
  const pantsColor = opts.pantsColor || 0xF9A8D4;
  const trimColor = opts.trimColor || 0xFFF9FC;
  const clipColor = opts.clipColor || 0xFACC15;
  const hasHat = Boolean(opts.hasHat);
  const hatColor = opts.hatColor || 0xFACC15;
  const hasBackpack = Boolean(opts.hasBackpack);
  const backpackColor = opts.backpackColor || 0xF472B6;
  const petType = opts.petType || 'none';

  const root = new THREE.Group();

  const headRadius = 0.35;
  const bodyRadius = 0.2;
  const bodyCylLen = 0.52;
  const legRadius = 0.092;
  const legCylLen = 0.24;
  const armRadius = 0.078;
  const armCylLen = 0.24;

  const hipY = 0.44;
  const shoulderY = hipY + 0.52;
  const headY = shoulderY + 0.46;

  const skinMat = new THREE.MeshStandardMaterial({ color: skinColor, roughness: 0.5 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: pantsColor, roughness: 0.7 });
  const shoeMat = new THREE.MeshStandardMaterial({ color: 0xFFFFFF, roughness: 0.35 });
  const soleMat = new THREE.MeshStandardMaterial({ color: 0xEC4899, roughness: 0.5 });

  const { outfitGroup, shirtMat } = createRefinedOutfitGroup(
    bodyRadius,
    bodyCylLen,
    hipY,
    shirtColor,
    trimColor
  );
  root.add(outfitGroup);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, headY, 0);

  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(headRadius, 32, 32), skinMat);
  headMesh.castShadow = true;
  headGroup.add(headMesh);

  headGroup.add(createFrontFaceFeatures(1.0, false));
  headGroup.add(createRefinedHairGroup(headRadius, hairColor, clipColor));

  if (hasHat) {
    const hatMat = new THREE.MeshStandardMaterial({ color: hatColor, roughness: 0.35 });
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.2, 0.14, 12), hatMat);
    crown.position.set(0, headRadius * 1.05, 0.01);
    crown.castShadow = true;
    headGroup.add(crown);
  }

  let nameSprite = null;
  if (opts.nickname) {
    nameSprite = createNicknameSprite(opts.nickname);
    nameSprite.position.set(0, headRadius + 0.44, 0);
    headGroup.add(nameSprite);
  }

  root.add(headGroup);

  if (hasBackpack) {
    const packMat = new THREE.MeshStandardMaterial({ color: backpackColor, roughness: 0.7 });
    const packBody = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.44, 0.19), packMat);
    packBody.position.set(0, shoulderY - 0.22, -bodyRadius - 0.08);
    packBody.castShadow = true;
    root.add(packBody);
  }

  const leftArmPivot = new THREE.Group();
  leftArmPivot.position.set(-bodyRadius - 0.04, shoulderY - 0.05, 0);
  const leftArmMesh = buildCapsuleMesh(armRadius, armCylLen, shirtMat);
  leftArmMesh.position.set(0, -(armCylLen / 2 + armRadius * 0.6), 0);
  leftArmPivot.add(leftArmMesh);
  root.add(leftArmPivot);

  const rightArmPivot = new THREE.Group();
  rightArmPivot.position.set(bodyRadius + 0.04, shoulderY - 0.05, 0);
  const rightArmMesh = buildCapsuleMesh(armRadius, armCylLen, shirtMat);
  rightArmMesh.position.set(0, -(armCylLen / 2 + armRadius * 0.6), 0);
  rightArmPivot.add(rightArmMesh);
  root.add(rightArmPivot);

  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(-0.1, hipY, 0);
  const leftLegMesh = buildCapsuleMesh(legRadius, legCylLen, pantsMat);
  leftLegMesh.position.set(0, -(legCylLen / 2 + legRadius * 0.5), 0);
  leftLegPivot.add(leftLegMesh);
  const leftShoe = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 0.26), shoeMat);
  leftShoe.position.set(0, -(legCylLen + legRadius * 0.75), 0.04);
  leftLegPivot.add(leftShoe);
  const leftSole = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.03, 0.27), soleMat);
  leftSole.position.set(0, -(legCylLen + legRadius * 0.75) - 0.045, 0.04);
  leftLegPivot.add(leftSole);
  root.add(leftLegPivot);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(0.1, hipY, 0);
  const rightLegMesh = buildCapsuleMesh(legRadius, legCylLen, pantsMat);
  rightLegMesh.position.set(0, -(legCylLen / 2 + legRadius * 0.5), 0);
  rightLegPivot.add(rightLegMesh);
  const rightShoe = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 0.26), shoeMat);
  rightShoe.position.set(0, -(legCylLen + legRadius * 0.75), 0.04);
  rightLegPivot.add(rightShoe);
  const rightSole = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.03, 0.27), soleMat);
  rightSole.position.set(0, -(legCylLen + legRadius * 0.75) - 0.045, 0.04);
  rightLegPivot.add(rightSole);
  root.add(rightLegPivot);

  let petGroup = null;
  if (petType && petType !== 'none') {
    petGroup = createSanrioPetMesh(petType);
    scene.add(petGroup);
  }

  return {
    root,
    headGroup,
    leftArmPivot,
    rightArmPivot,
    leftLegPivot,
    rightLegPivot,
    petGroup,
    nameSprite
  };
}

// 生成或更新玩家角色（保留原本位置，避免中途改造型被傳回原點）
function spawnPlayer(config, keepCurrentPos = false) {
  if (!scene) return;

  const prevPos = (keepCurrentPos && playerRig && playerRig.root)
    ? playerRig.root.position.clone()
    : new THREE.Vector3(0, 1.2, 0);

  if (playerRig) {
    if (playerRig.root && playerRig.root.parent) playerRig.root.parent.remove(playerRig.root);
    if (playerRig.petGroup && playerRig.petGroup.parent) playerRig.petGroup.parent.remove(playerRig.petGroup);
  }

  playerNickname = (config && config.nickname && config.nickname.trim())
    ? config.nickname.trim()
    : '小公主';

  playerConfigCache = {
    nickname: playerNickname,
    shirtColor: (config && config.shirtColor) || 0xF472B6,
    hairColor: (config && config.hairColor) || 0x5D4037,
    hasHat: Boolean(config && config.hasHat),
    hatColor: (config && config.hatColor) || 0xFACC15,
    hasBackpack: Boolean(config && config.hasBackpack),
    petType: (config && config.petType) || 'cinnamoroll'
  };

  playerRig = createCuteCapsulePerson({
    nickname: playerConfigCache.nickname,
    shirtColor: playerConfigCache.shirtColor,
    hairColor: playerConfigCache.hairColor,
    hasHat: playerConfigCache.hasHat,
    hatColor: playerConfigCache.hatColor,
    hasBackpack: playerConfigCache.hasBackpack,
    backpackColor: 0xF472B6,
    petType: playerConfigCache.petType
  });

  playerRig.root.position.set(prevPos.x, 1.2, prevPos.z);
  scene.add(playerRig.root);

  if (!keepCurrentPos) {
    playerTarget = null;
    playerIsMoving = false;
    if (targetMarker) targetMarker.visible = false;
  }
  playerStarted = true;

  if (camera && !cameraInitialized) {
    camera.position.set(prevPos.x + 11, 13, prevPos.z + 14);
    camera.lookAt(prevPos.x, 1.2, prevPos.z);
    cameraInitialized = true;
  }

  const hud = document.getElementById('stamp-hud');
  if (hud) hud.style.display = 'flex';

  broadcastPlayerMove(true);
}

// 判斷座標是否在可行走區域（平台或橋）
function isPositionWalkable(x, z) {
  for (let i = 0; i < walkableAreas.length; i++) {
    const area = walkableAreas[i];
    if (area.type === 'box') {
      if (Math.abs(x - area.cx) <= area.halfW && Math.abs(z - area.cz) <= area.halfD) return true;
    } else if (area.type === 'orientedBox') {
      const relX = x - area.cx;
      const relZ = z - area.cz;
      const along = Math.abs(relX * area.dirX + relZ * area.dirZ);
      const across = Math.abs(relX * area.rightX + relZ * area.rightZ);
      if (along <= area.halfLen && across <= area.halfWid) return true;
    }
  }
  return false;
}

// 將任意點投影到最近的可行走區域內，確保點擊邊緣也能走過去
function clampToWalkableArea(targetX, targetZ, currentX, currentZ) {
  if (isPositionWalkable(targetX, targetZ)) {
    return new THREE.Vector3(targetX, 1.2, targetZ);
  }

  for (let i = 1; i <= 30; i++) {
    const t = i / 30;
    const ix = targetX + (currentX - targetX) * t;
    const iz = targetZ + (currentZ - targetZ) * t;
    if (isPositionWalkable(ix, iz)) {
      return new THREE.Vector3(ix, 1.2, iz);
    }
  }
  return null;
}

// 點擊畫面設定玩家移動目標
function setPlayerTargetFromScreen(ndcX, ndcY) {
  if (!playerStarted || !camera || !scene || !playerRig) return;
  if (activeStampId !== null) return;

  const raycaster = new THREE.Raycaster();
  raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);

  const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -1.2);
  const hitPoint = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(groundPlane, hitPoint)) return;

  const curPos = playerRig.root.position;
  const clamped = clampToWalkableArea(hitPoint.x, hitPoint.z, curPos.x, curPos.z);
  if (!clamped) return;

  playerTarget = clamped;

  const playerRadius = 0.35;
  for (let i = 0; i < staticObstacles.length; i++) {
    const obs = staticObstacles[i];
    const dx = playerTarget.x - obs.x;
    const dz = playerTarget.z - obs.z;
    const dist = Math.hypot(dx, dz);
    const minDist = obs.radius + playerRadius;
    if (dist < minDist) {
      const nx = dist > 0.001 ? dx / dist : 1;
      const nz = dist > 0.001 ? dz / dist : 0;
      const candidateX = obs.x + nx * minDist;
      const candidateZ = obs.z + nz * minDist;
      if (isPositionWalkable(candidateX, candidateZ)) {
        playerTarget.x = candidateX;
        playerTarget.z = candidateZ;
      }
    }
  }

  playerIsMoving = true;
  if (targetMarker) {
    targetMarker.position.set(playerTarget.x, 1.25, playerTarget.z);
    targetMarker.visible = true;
  }
}

// 靠近集章點時觸發數學選擇題
function checkStampProximity() {
  if (!playerStarted || !playerRig || activeStampId !== null) return;
  if (performance.now() < quizCooldownUntil) return;

  const pos = playerRig.root.position;
  for (let i = 0; i < stampPoints.length; i++) {
    const sp = stampPoints[i];
    if (!sp.solved && Math.hypot(pos.x - sp.x, pos.z - sp.z) <= 1.2) {
      playerIsMoving = false;
      playerTarget = null;
      if (targetMarker) targetMarker.visible = false;
      activeStampId = sp.id;
      openMathQuizModal(sp);
      break;
    }
  }
}

// 更新玩家位置、碰撞阻擋、走路擺動、攝影機跟隨與多人位置廣播
function updatePlayer() {
  if (!playerStarted || !playerRig) return;

  if (playerRig.nameSprite && camera) {
    playerRig.nameSprite.quaternion.copy(camera.quaternion);
  }

  const pos = playerRig.root.position;
  const speed = 0.11;
  const playerRadius = 0.32;
  let movedThisFrame = false;

  if (playerIsMoving && playerTarget && activeStampId === null) {
    const dx = playerTarget.x - pos.x;
    const dz = playerTarget.z - pos.z;
    const dist = Math.hypot(dx, dz);

    if (dist < 0.15) {
      playerIsMoving = false;
      playerTarget = null;
      if (targetMarker) targetMarker.visible = false;
      broadcastPlayerMove(true);
    } else {
      const step = Math.min(dist, speed);
      const nextX = pos.x + (dx / dist) * step;
      const nextZ = pos.z + (dz / dist) * step;

      if (isPositionWalkable(nextX, nextZ)) {
        pos.x = nextX;
        pos.z = nextZ;
        playerRig.root.lookAt(playerTarget.x, pos.y, playerTarget.z);
        movedThisFrame = true;
      } else if (isPositionWalkable(nextX, pos.z)) {
        pos.x = nextX;
        playerRig.root.lookAt(nextX, pos.y, pos.z);
        movedThisFrame = true;
      } else if (isPositionWalkable(pos.x, nextZ)) {
        pos.z = nextZ;
        playerRig.root.lookAt(pos.x, pos.y, nextZ);
        movedThisFrame = true;
      } else {
        playerIsMoving = false;
        playerTarget = null;
        if (targetMarker) targetMarker.visible = false;
      }
    }
  }

  for (let i = 0; i < staticObstacles.length; i++) {
    const obs = staticObstacles[i];
    const ox = pos.x - obs.x;
    const oz = pos.z - obs.z;
    const oDist = Math.hypot(ox, oz);
    const minDist = obs.radius + playerRadius;
    if (oDist < minDist && oDist > 0.0001) {
      const push = (minDist - oDist) * 0.6;
      const pushX = pos.x + (ox / oDist) * push;
      const pushZ = pos.z + (oz / oDist) * push;
      if (isPositionWalkable(pushX, pushZ)) {
        pos.x = pushX;
        pos.z = pushZ;
        movedThisFrame = true;
      }
    }
  }

  if (playerIsMoving && activeStampId === null) {
    playerMovePhase += 0.2;
    const swing = Math.sin(playerMovePhase) * 0.65;
    playerRig.leftLegPivot.rotation.x = swing;
    playerRig.rightLegPivot.rotation.x = -swing;
    playerRig.leftArmPivot.rotation.x = -swing * 0.85;
    playerRig.rightArmPivot.rotation.x = swing * 0.85;
    pos.y = 1.2 + Math.abs(Math.cos(playerMovePhase)) * 0.04;
  } else {
    playerRig.leftLegPivot.rotation.x *= 0.75;
    playerRig.rightLegPivot.rotation.x *= 0.75;
    playerRig.leftArmPivot.rotation.x *= 0.75;
    playerRig.rightArmPivot.rotation.x *= 0.75;
    pos.y = 1.2;
  }

  if (playerRig.petGroup) {
    const backOffset = new THREE.Vector3(-0.95, 0, -0.75).applyQuaternion(playerRig.root.quaternion);
    const petX = pos.x + backOffset.x;
    const petZ = pos.z + backOffset.z;
    if (isPositionWalkable(petX, petZ)) {
      playerRig.petGroup.position.x = petX;
      playerRig.petGroup.position.z = petZ;
    }
    playerRig.petGroup.position.y = 1.2 + Math.abs(Math.sin(performance.now() * 0.008 * 2)) * 0.07;
    playerRig.petGroup.rotation.y = playerRig.root.rotation.y;
  }

  if (camera) {
    const desiredCamX = pos.x + 11;
    const desiredCamY = 13;
    const desiredCamZ = pos.z + 14;
    camera.position.x += (desiredCamX - camera.position.x) * 0.1;
    camera.position.y += (desiredCamY - camera.position.y) * 0.1;
    camera.position.z += (desiredCamZ - camera.position.z) * 0.1;
    camera.lookAt(pos.x, 1.2, pos.z);
  }

  if (movedThisFrame) {
    broadcastPlayerMove(false);
  }

  updateRemotePlayers();
  checkStampProximity();
}

// 建立騎腳踏車公仔
function createCyclistFigure(shirtColor, hairColor, hasHat, hatColor) {
  const bikeGroup = new THREE.Group();
  const frameMat = new THREE.MeshStandardMaterial({ color: 0x60A5FA, roughness: 0.38 });
  const tireMat = new THREE.MeshStandardMaterial({ color: 0x263238, roughness: 0.85 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0xFACC15, roughness: 0.32 });
  const seatMat = new THREE.MeshStandardMaterial({ color: 0x6D28D9, roughness: 0.7 });

  const wheelRadius = 0.36;
  const frontWheel = new THREE.Mesh(new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.09, 18), tireMat);
  frontWheel.rotation.z = Math.PI / 2;
  frontWheel.position.set(0, wheelRadius, 0.68);
  frontWheel.castShadow = true;
  bikeGroup.add(frontWheel);

  const backWheel = new THREE.Mesh(new THREE.CylinderGeometry(wheelRadius, wheelRadius, 0.09, 18), tireMat);
  backWheel.rotation.z = Math.PI / 2;
  backWheel.position.set(0, wheelRadius, -0.68);
  backWheel.castShadow = true;
  bikeGroup.add(backWheel);

  const mainBeam = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 1.35), frameMat);
  mainBeam.position.set(0, 0.56, 0);
  mainBeam.castShadow = true;
  bikeGroup.add(mainBeam);

  const saddle = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.08, 0.3), seatMat);
  saddle.position.set(0, 0.68, -0.14);
  bikeGroup.add(saddle);

  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.45, 8), metalMat);
  stem.position.set(0, 0.78, 0.52);
  bikeGroup.add(stem);

  const handleBar = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.06, 0.06), metalMat);
  handleBar.position.set(0, 0.98, 0.52);
  bikeGroup.add(handleBar);

  const riderRoot = new THREE.Group();
  riderRoot.position.set(0, 0.68, -0.12);

  const hairMat = new THREE.MeshStandardMaterial({ color: hairColor, roughness: 0.65 });
  const skinMat = new THREE.MeshStandardMaterial({ color: 0xF5D5C3, roughness: 0.5 });
  const pantsMat = new THREE.MeshStandardMaterial({ color: 0x93C5FD, roughness: 0.7 });

  const { outfitGroup, shirtMat } = createRefinedOutfitGroup(0.19, 0.54, 0.0, shirtColor, 0xFEF08A);
  outfitGroup.position.set(0, 0.25, 0.05);
  outfitGroup.rotation.x = 0.25;
  riderRoot.add(outfitGroup);

  const headGroup = new THREE.Group();
  headGroup.position.set(0, 0.92, 0.14);

  const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.35, 24, 24), skinMat);
  headMesh.castShadow = true;
  headGroup.add(headMesh);

  headGroup.add(createFrontFaceFeatures(1.0, false));
  headGroup.add(createRefinedHairGroup(0.35, hairColor, 0x38BDF8));

  if (hasHat) {
    const crown = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.22, 0.15, 12),
      new THREE.MeshStandardMaterial({ color: hatColor, roughness: 0.4 })
    );
    crown.position.set(0, 0.36, 0.01);
    headGroup.add(crown);
  }

  riderRoot.add(headGroup);

  [-0.23, 0.23].forEach((sx) => {
    const armPivot = new THREE.Group();
    armPivot.position.set(sx, 0.54, 0.14);
    const armCap = buildCapsuleMesh(0.072, 0.38, shirtMat);
    armCap.rotation.x = Math.PI / 2;
    armCap.position.set(0, -0.04, 0.22);
    armPivot.add(armCap);
    riderRoot.add(armPivot);
  });

  const leftLegPivot = new THREE.Group();
  leftLegPivot.position.set(-0.11, 0.02, 0.02);
  const leftLegCap = buildCapsuleMesh(0.08, 0.32, pantsMat);
  leftLegCap.position.set(0, -0.18, 0.06);
  leftLegPivot.add(leftLegCap);
  riderRoot.add(leftLegPivot);

  const rightLegPivot = new THREE.Group();
  rightLegPivot.position.set(0.11, 0.02, 0.02);
  const rightLegCap = buildCapsuleMesh(0.08, 0.32, pantsMat);
  rightLegCap.position.set(0, -0.18, 0.06);
  rightLegPivot.add(rightLegCap);
  riderRoot.add(rightLegPivot);

  bikeGroup.add(riderRoot);
  return { root: bikeGroup, leftLegPivot, rightLegPivot };
}

// 建立巡邏路人與腳踏車公仔
function createMovers() {
  const walkerA = createCuteCapsulePerson({
    shirtColor: 0x7DD3FC,
    hairColor: 0x1E293B,
    pantsColor: 0xCBD5E1,
    trimColor: 0xE0F2FE,
    clipColor: 0x38BDF8,
    hasHat: true,
    hatColor: 0x38BDF8,
    hasBackpack: false,
    petType: 'melody'
  });
  const wpA = [new THREE.Vector3(-17, 1.2, -16), new THREE.Vector3(-8, 1.2, -8), new THREE.Vector3(3, 1.2, 3)];
  walkerA.root.position.copy(wpA[0]);
  scene.add(walkerA.root);
  movers.push({ type: 'walker', rig: walkerA, waypoints: wpA, waypointIndex: 1, speed: 0.036, phase: 0 });

  const cyclist1 = createCyclistFigure(0xA78BFA, 0x78350F, true, 0x34D399);
  const wpB = [new THREE.Vector3(-15, 1.2, -15), new THREE.Vector3(0, 1.2, 0), new THREE.Vector3(15, 1.2, 15)];
  cyclist1.root.position.copy(wpB[0]);
  scene.add(cyclist1.root);
  movers.push({ type: 'cyclist', rig: cyclist1, waypoints: wpB, waypointIndex: 1, speed: 0.075, phase: 0 });
}

// 更新巡邏路人與腳踏車動畫
function updateMovers() {
  const t = performance.now() * 0.008;
  movers.forEach((m) => {
    const target = m.waypoints[m.waypointIndex];
    const dir = new THREE.Vector3().subVectors(target, m.rig.root.position);
    if (dir.length() < 0.2) {
      m.waypointIndex = (m.waypointIndex + 1) % m.waypoints.length;
    } else {
      dir.normalize();
      m.rig.root.position.addScaledVector(dir, m.speed);
      m.rig.root.lookAt(target.x, m.rig.root.position.y, target.z);
    }

    if (m.type === 'walker') {
      const swing = Math.sin(t * 1.3 + m.phase) * 0.65;
      m.rig.leftLegPivot.rotation.x = swing;
      m.rig.rightLegPivot.rotation.x = -swing;
      m.rig.leftArmPivot.rotation.x = -swing * 0.85;
      m.rig.rightArmPivot.rotation.x = swing * 0.85;

      if (m.rig.petGroup) {
        const backOffset = new THREE.Vector3(-0.95, 0, -0.75).applyQuaternion(m.rig.root.quaternion);
        m.rig.petGroup.position.x = m.rig.root.position.x + backOffset.x;
        m.rig.petGroup.position.z = m.rig.root.position.z + backOffset.z;
        m.rig.petGroup.position.y = 1.2 + Math.abs(Math.sin(t * 2.0 + m.phase)) * 0.07;
        m.rig.petGroup.rotation.y = m.rig.root.rotation.y;
      }
    } else if (m.type === 'cyclist') {
      const pedal = t * 2.0 + m.phase;
      m.rig.leftLegPivot.rotation.x = Math.sin(pedal) * 0.55;
      m.rig.rightLegPivot.rotation.x = Math.sin(pedal + Math.PI) * 0.55;
    }
  });
}

// 綁定選名字與角色造型面板事件
function bindSetupUI() {
  const overlay = document.getElementById('setup-overlay');
  const startBtn = document.getElementById('start-game-btn');
  const reopenBtn = document.getElementById('reopen-setup-btn');
  const nickInput = document.getElementById('nickname-input');
  const hatCheckbox = document.getElementById('opt-hat');
  const packCheckbox = document.getElementById('opt-backpack');

  let selectedShirt = 0xF472B6;
  let selectedHair = 0x5D4037;
  let selectedPet = 'cinnamoroll';

  function setupSwatchGroup(containerId, onSelect) {
    const box = document.getElementById(containerId);
    if (!box) return;
    box.querySelectorAll('.swatch-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        box.querySelectorAll('.swatch-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        const val = Number(btn.getAttribute('data-color'));
        if (!Number.isNaN(val)) onSelect(val);
      });
    });
  }

  setupSwatchGroup('shirt-swatches', (val) => { selectedShirt = val; });
  setupSwatchGroup('hair-swatches', (val) => { selectedHair = val; });

  const petBox = document.getElementById('pet-choices');
  if (petBox) {
    petBox.querySelectorAll('.pet-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        petBox.querySelectorAll('.pet-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        selectedPet = btn.getAttribute('data-pet') || 'cinnamoroll';
      });
    });
  }

  if (reopenBtn && overlay) {
    reopenBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      playerIsMoving = false;
      playerTarget = null;
      if (targetMarker) targetMarker.visible = false;
      overlay.style.display = 'flex';
    });
  }

  if (startBtn && overlay) {
    startBtn.addEventListener('click', () => {
      const nameVal = (nickInput && nickInput.value.trim())
        ? nickInput.value.trim()
        : (playerNickname || '小公主');
      const isAlreadyPlaying = playerStarted;

      spawnPlayer({
        nickname: nameVal,
        shirtColor: selectedShirt,
        hairColor: selectedHair,
        hasHat: Boolean(hatCheckbox && hatCheckbox.checked),
        hatColor: 0xFACC15,
        hasBackpack: Boolean(packCheckbox && packCheckbox.checked),
        petType: selectedPet
      }, isAlreadyPlaying);

      overlay.style.display = 'none';
    });
  }
}

// 頁面載入完成後初始化場景與選單
window.addEventListener('DOMContentLoaded', () => {
  initThreeScene();
  bindSetupUI();
});

// 視窗大小改變時同步更新攝影機與畫布尺寸
window.addEventListener('resize', () => {
  if (!camera || !renderer) return;
  const w = window.innerWidth || 800;
  const h = window.innerHeight || 600;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
});

// 點擊畫布設定移動目標
window.addEventListener('pointerdown', (e) => {
  const overlay = document.getElementById('setup-overlay');
  const quizModal = document.getElementById('quiz-modal');
  if (overlay && overlay.style.display !== 'none') return;
  if (quizModal && quizModal.classList.contains('show')) return;

  if (!renderer || !renderer.domElement) return;
  if (e.target !== renderer.domElement) return;

  const rect = renderer.domElement.getBoundingClientRect();
  const ndcX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  const ndcY = -((e.clientY - rect.top) / rect.height) * 2 + 1;
  setPlayerTargetFromScreen(ndcX, ndcY);
});