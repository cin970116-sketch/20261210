// 攝影機與滑鼠互動狀態
let viewSize = 46;
let camAngleH = Math.PI / 4;
let camAngleV = Math.PI / 4;
let prevMouseX = 0;
let prevMouseY = 0;
let downMouseX = 0;
let downMouseY = 0;
let isDraggingLeft = false;
let movedDuringDrag = false;
let currentCursorY = 0;
let eventsBound = false;

// 關閉數學考題視窗
function closeMathQuizModal(cooldownMs = 1200) {
  const modal = document.getElementById('math-quiz-modal');
  if (modal) modal.remove();
  activeStampId = null;
  quizCooldownUntil = performance.now() + cooldownMs;
}

// 開啟數學四選一考題視窗
function openMathQuizModal(stampObj) {
  const existing = document.getElementById('math-quiz-modal');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'math-quiz-modal';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:60;display:flex;align-items:center;justify-content:center;background:rgba(58,30,72,0.42);font-family:sans-serif;';

  const card = document.createElement('div');
  card.style.cssText = 'width:360px;max-width:92vw;background:#FFFDF9;border:2px solid #FBCFE8;border-radius:18px;padding:22px 24px;box-shadow:0 14px 36px rgba(0,0,0,0.22);color:#4A154B;';

  const header = document.createElement('div');
  header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;';

  const badge = document.createElement('span');
  badge.textContent = `公主集章點 #${stampObj.id}｜數學選擇題`;
  badge.style.cssText = 'font-size:13px;font-weight:700;color:#DB2777;background:#FCE7F3;padding:4px 10px;border-radius:999px;';

  const closeBtn = document.createElement('button');
  closeBtn.textContent = '✕';
  closeBtn.style.cssText = 'border:none;background:transparent;font-size:18px;color:#831843;cursor:pointer;';
  closeBtn.addEventListener('click', () => closeMathQuizModal(1500));

  header.appendChild(badge);
  header.appendChild(closeBtn);
  card.appendChild(header);

  const qEl = document.createElement('div');
  qEl.textContent = stampObj.question;
  qEl.style.cssText = 'font-size:22px;font-weight:800;margin:10px 0 16px 0;text-align:center;color:#4A154B;';
  card.appendChild(qEl);

  const feedbackEl = document.createElement('div');
  feedbackEl.style.cssText = 'min-height:28px;margin-top:12px;text-align:center;font-size:15px;font-weight:700;';

  const optGrid = document.createElement('div');
  optGrid.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:10px;';

  stampObj.options.forEach((optText, idx) => {
    const btn = document.createElement('button');
    btn.textContent = optText;
    btn.style.cssText = 'padding:12px 10px;border:2px solid #F9A8D4;border-radius:12px;background:#FDF2F8;color:#4A154B;font-size:16px;font-weight:700;cursor:pointer;';

    btn.addEventListener('click', () => {
      if (idx === stampObj.answerIndex) {
        markStampSolved(stampObj.id);
        btn.style.background = '#FF7A00';
        btn.style.borderColor = '#FF7A00';
        btn.style.color = '#FFFFFF';
        feedbackEl.style.color = '#16A34A';
        feedbackEl.textContent = '✓ 答對了！集章點已變為實心橘圈';
        setTimeout(() => closeMathQuizModal(600), 650);
      } else {
        btn.style.background = '#FEF2F2';
        btn.style.borderColor = '#EF4444';
        btn.style.color = '#DC2626';
        feedbackEl.style.color = '#DC2626';
        feedbackEl.textContent = '✕ 答錯了，再試一次看看！';
      }
    });

    optGrid.appendChild(btn);
  });

  card.appendChild(optGrid);
  card.appendChild(feedbackEl);

  overlay.addEventListener('mousedown', (e) => e.stopPropagation());
  overlay.addEventListener('mousemove', (e) => e.stopPropagation());
  overlay.addEventListener('mouseup', (e) => e.stopPropagation());

  overlay.appendChild(card);
  document.body.appendChild(overlay);
}

// 建立開始遊戲設定視窗（含三麗鷗寵物選擇）
function createStartSetupUI() {
  if (document.getElementById('player-setup-modal')) return;

  const overlay = document.createElement('div');
  overlay.id = 'player-setup-modal';
  overlay.style.cssText = 'position:fixed;inset:0;z-index:50;display:flex;align-items:center;justify-content:center;background:rgba(58,30,72,0.42);font-family:sans-serif;';

  const card = document.createElement('div');
  card.style.cssText = 'width:348px;max-width:92vw;background:#FFFDF9;border:2px solid #FBCFE8;border-radius:18px;padding:22px 24px;box-shadow:0 12px 32px rgba(0,0,0,0.22);color:#4A154B;';

  const title = document.createElement('h2');
  title.textContent = '公主小島＆三麗鷗寵物';
  title.style.cssText = 'margin:0 0 14px 0;font-size:19px;text-align:center;';
  card.appendChild(title);

  function makeRow(labelText) {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;font-size:14px;';
    const lbl = document.createElement('label');
    lbl.textContent = labelText;
    lbl.style.fontWeight = '600';
    row.appendChild(lbl);
    return { row, lbl };
  }

  const nickRow = makeRow('玩家暱稱');
  const nickInput = document.createElement('input');
  nickInput.type = 'text';
  nickInput.value = '小公主';
  nickInput.maxLength = 12;
  nickInput.style.cssText = 'width:155px;padding:6px 10px;border:1px solid #F9A8D4;border-radius:8px;font-size:14px;';
  nickRow.row.appendChild(nickInput);
  card.appendChild(nickRow.row);

  const petRow = makeRow('選擇三麗鷗寵物');
  const petSelect = document.createElement('select');
  petSelect.style.cssText = 'width:155px;padding:6px 8px;border:1px solid #F9A8D4;border-radius:8px;font-size:13px;background:#FFF;';
  [
    { value: 'cinnamoroll', label: '大耳狗（白藍垂耳）' },
    { value: 'melody', label: '美樂蒂（粉白花帽）' },
    { value: 'kuromi', label: '酷洛米（黑粉小惡魔）' },
    { value: 'pompom', label: '布丁狗（黃棕貝雷帽）' },
    { value: 'pochacco', label: '帕恰狗（白黑紅領巾）' },
    { value: 'none', label: '不帶寵物' }
  ].forEach((p) => {
    const opt = document.createElement('option');
    opt.value = p.value;
    opt.textContent = p.label;
    petSelect.appendChild(opt);
  });
  petRow.row.appendChild(petSelect);
  card.appendChild(petRow.row);

  const shirtRow = makeRow('禮服顏色');
  const shirtInput = document.createElement('input');
  shirtInput.type = 'color';
  shirtInput.value = '#F472B6';
  shirtInput.style.cssText = 'width:52px;height:32px;border:none;background:none;cursor:pointer;';
  shirtRow.row.appendChild(shirtInput);
  card.appendChild(shirtRow.row);

  const hairRow = makeRow('頭髮顏色');
  const hairInput = document.createElement('input');
  hairInput.type = 'color';
  hairInput.value = '#5D4037';
  hairInput.style.cssText = 'width:52px;height:32px;border:none;background:none;cursor:pointer;';
  hairRow.row.appendChild(hairInput);
  card.appendChild(hairRow.row);

  function makeCheckRow(text, checkedDefault) {
    const row = makeRow(text);
    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = checkedDefault;
    chk.style.cssText = 'width:18px;height:18px;cursor:pointer;accent-color:#EC4899;';
    row.row.appendChild(chk);
    card.appendChild(row.row);
    return chk;
  }

  const hatCheck = makeCheckRow('戴上小皇冠', true);
  const packCheck = makeCheckRow('背上粉紅小包', true);

  const startBtn = document.createElement('button');
  startBtn.textContent = '開始遊戲';
  startBtn.style.cssText = 'width:100%;margin-top:8px;padding:10px 0;border:none;border-radius:12px;background:#EC4899;color:#FFFFFF;font-size:15px;font-weight:700;cursor:pointer;';

  startBtn.addEventListener('click', () => {
    spawnPlayer({
      nickname: (nickInput.value || '小公主').trim() || '小公主',
      shirtColor: parseInt(shirtInput.value.replace('#', ''), 16),
      hairColor: parseInt(hairInput.value.replace('#', ''), 16),
      hasHat: hatCheck.checked,
      hatColor: 0xFACC15,
      hasBackpack: packCheck.checked,
      petType: petSelect.value
    });
    overlay.remove();
  });

  overlay.addEventListener('mousedown', (e) => e.stopPropagation());
  overlay.addEventListener('mousemove', (e) => e.stopPropagation());
  overlay.addEventListener('mouseup', (e) => e.stopPropagation());

  card.appendChild(startBtn);
  overlay.appendChild(card);
  document.body.appendChild(overlay);
}

// 綁定滑鼠左鍵點擊移動與拖曳旋轉視角
function bindCameraControls() {
  if (eventsBound) return;
  eventsBound = true;

  document.addEventListener('mousedown', function (e) {
    if (document.getElementById('player-setup-modal')) return;
    if (document.getElementById('math-quiz-modal')) return;
    if (e.button === 0) {
      isDraggingLeft = true;
      movedDuringDrag = false;
      downMouseX = e.clientX;
      downMouseY = e.clientY;
      prevMouseX = e.clientX;
      prevMouseY = e.clientY;
    }
  }, true);

  document.addEventListener('mousemove', function (e) {
    currentCursorY = e.clientY;
    if (document.getElementById('player-setup-modal')) return;
    if (document.getElementById('math-quiz-modal')) return;

    if (isDraggingLeft && (e.buttons & 1) === 1) {
      if (Math.hypot(e.clientX - downMouseX, e.clientY - downMouseY) > 6) {
        movedDuringDrag = true;
      }
      camAngleH -= (e.clientX - prevMouseX) * 0.008;
      camAngleV += (e.clientY - prevMouseY) * 0.008;
      camAngleV = Math.max(0.25, Math.min(1.4, camAngleV));
      prevMouseX = e.clientX;
      prevMouseY = e.clientY;
    } else if ((e.buttons & 1) === 0) {
      isDraggingLeft = false;
    }
  }, true);

  document.addEventListener('mouseup', function (e) {
    if (document.getElementById('player-setup-modal')) return;
    if (document.getElementById('math-quiz-modal')) return;
    if (e.button === 0) {
      if (isDraggingLeft && !movedDuringDrag && playerStarted) {
        const w = window.innerWidth || 800;
        const h = window.innerHeight || 600;
        setPlayerTargetFromScreen((e.clientX / w) * 2 - 1, -(e.clientY / h) * 2 + 1);
      }
      isDraggingLeft = false;
      movedDuringDrag = false;
    }
  }, true);
}

// 繪製左上角集章進度面板
function drawHudOverlay(fov) {
  const solvedCount = Array.isArray(stampPoints) ? stampPoints.filter((s) => s.solved).length : 0;
  const progressStr = Array.isArray(stampPoints)
    ? stampPoints.map((s) => `#${s.id}:${s.solved ? '✓' : '○'}`).join(' ')
    : '';

  const boxH = allStampsCompleted ? 160 : 138;
  fill(58, 30, 72, 195);
  noStroke();
  rect(14, 14, 390, boxH, 10);

  fill(255, 248, 251);
  textSize(13);
  text(`${playerStarted ? playerNickname : '尚未開始'}｜點擊地面移動，左鍵拖曳旋轉`, 24, 36);

  fill(253, 224, 71);
  text(`集章進度 (${solvedCount}/5): ${progressStr}`, 24, 60);

  fill(244, 114, 182);
  text(`水平: ${degrees(camAngleH).toFixed(0)}° 俯角: ${degrees(camAngleV).toFixed(0)}°`, 24, 84);
  text(`游標上下視角 (FOV 50°~20°): ${fov.toFixed(1)}°｜縮放: ${viewSize.toFixed(1)}`, 24, 108);

  if (allStampsCompleted) {
    fill(134, 239, 172);
    textSize(14);
    text('✓ 恭喜！公主集章全部答對完成！', 24, 134);
  }
}

// p5.js 初始化
function setup() {
  const cnv = createCanvas(windowWidth, windowHeight);
  cnv.style('position', 'fixed');
  cnv.style('top', '0px');
  cnv.style('left', '0px');
  cnv.style('background', 'transparent');
  cnv.style('pointer-events', 'none');
  cnv.style('z-index', '10');

  bindCameraControls();
  initThreeScene();
  createStartSetupUI();
}

// p5.js 每幀更新
function draw() {
  clear();
  if (!camera || !renderer || !scene) return;

  const h = window.innerHeight || 600;
  const fov = map(currentCursorY, 0, h, 50, 20, true);
  camera.fov = fov;
  camera.updateProjectionMatrix();

  const horizDist = viewSize * Math.cos(camAngleV);
  camera.position.x = horizDist * Math.sin(camAngleH);
  camera.position.y = viewSize * Math.sin(camAngleV);
  camera.position.z = horizDist * Math.cos(camAngleH);
  camera.lookAt(0, 1.2, 0);

  updateWaterAnimation();
  updateMovers();
  updatePlayer();

  renderer.render(scene, camera);
  drawHudOverlay(fov);
}

// 滾輪縮放
function mouseWheel(event) {
  if (document.getElementById('player-setup-modal')) return true;
  if (document.getElementById('math-quiz-modal')) return true;
  viewSize += event.delta * 0.025;
  viewSize = constrain(viewSize, 12, 100);
  return false;
}

// 視窗縮放
function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
  if (!camera || !renderer) return;
  const w = window.innerWidth || 800;
  const h = window.innerHeight || 600;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
}