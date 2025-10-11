(function () {
  'use strict';

  // DOM
  const playfieldCanvas = document.getElementById('playfield');
  const holdCanvas = document.getElementById('hold');
  const nextCanvas = document.getElementById('next');
  const scoreEl = document.getElementById('score');
  const levelEl = document.getElementById('level');
  const linesEl = document.getElementById('lines');
  const statusEl = document.getElementById('status');
  const pauseBtn = document.getElementById('btn-pause');
  const restartBtn = document.getElementById('btn-restart');

  const pfCtx = playfieldCanvas.getContext('2d');
  const holdCtx = holdCanvas.getContext('2d');
  const nextCtx = nextCanvas.getContext('2d');

  // Constants
  const COLS = 10;
  const VISIBLE_ROWS = 20;
  const HIDDEN_ROWS = 2; // spawn buffer rows above the visible area
  const ROWS = VISIBLE_ROWS + HIDDEN_ROWS;
  const CELL_SIZE = Math.floor(playfieldCanvas.height / VISIBLE_ROWS); // 30 with 600px height
  const BOARD_WIDTH = COLS * CELL_SIZE; // 300

  const LOCK_DELAY_MS = 500;

  const COLORS = {
    I: '#29b6f6',
    J: '#5c6bc0',
    L: '#ff9800',
    O: '#fdd835',
    S: '#66bb6a',
    T: '#ab47bc',
    Z: '#ef5350',
    GHOST: 'rgba(255,255,255,0.15)'
  };

  const PIECES = ['I','J','L','O','S','T','Z'];

  // Base relative blocks for spawn orientation (0), pivot at (0,0)
  const BASE_SHAPES = {
    I: [ {x:-1,y:0},{x:0,y:0},{x:1,y:0},{x:2,y:0} ],
    J: [ {x:-1,y:0},{x:0,y:0},{x:1,y:0},{x:-1,y:1} ],
    L: [ {x:-1,y:0},{x:0,y:0},{x:1,y:0},{x:1,y:1} ],
    O: [ {x:0,y:0},{x:1,y:0},{x:0,y:1},{x:1,y:1} ],
    S: [ {x:-1,y:1},{x:0,y:1},{x:0,y:0},{x:1,y:0} ],
    T: [ {x:-1,y:0},{x:0,y:0},{x:1,y:0},{x:0,y:1} ],
    Z: [ {x:-1,y:0},{x:0,y:0},{x:0,y:1},{x:1,y:1} ],
  };

  // Simple wall kick tests (SRS-like but simplified)
  const KICK_TESTS = [
    {x:0,y:0}, {x:-1,y:0}, {x:1,y:0}, {x:0,y:-1}, {x:-2,y:0}, {x:2,y:0}, {x:0,y:-2}
  ];

  // State
  let grid; // ROWS x COLS, 0 for empty or piece letter
  let currentPiece;
  let nextQueue;
  let holdPieceType = null;
  let canHold = true;

  let lastTime = 0;
  let dropAccumulator = 0;
  let lockStartTime = null; // ms since piece became grounded
  let isPaused = false;
  let isGameOver = false;

  let score = 0;
  let lines = 0;
  let level = 1; // starts at 1 for display

  let softDropActive = false;

  function createEmptyGrid() {
    return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => 0));
  }

  function getDropIntervalMs() {
    // Simple speed curve: faster with level
    const base = 1000; // level 1
    const decrement = Math.min(level - 1, 10) * 75; // up to -750ms by level 11
    const interval = Math.max(60, base - decrement);
    return softDropActive ? Math.max(15, interval * 0.08) : interval;
  }

  function rotatePointCW(p) { return { x: p.y, y: -p.x }; }
  function rotatePointCCW(p) { return { x: -p.y, y: p.x }; }

  function cloneBlocks(blocks) { return blocks.map(b => ({x: b.x, y: b.y})); }

  function createPiece(type) {
    return {
      type,
      rotation: 0,
      // pivot position in grid coordinates (x across, y down). Spawn near top center.
      x: Math.floor(COLS / 2),
      y: -1, // start slightly above visible
      blocks: cloneBlocks(BASE_SHAPES[type])
    };
  }

  function rotatePiece(piece, dir) {
    if (piece.type === 'O') return false; // O does not change
    const rotated = cloneBlocks(piece.blocks).map(p => dir > 0 ? rotatePointCW(p) : rotatePointCCW(p));
    const original = { x: piece.x, y: piece.y };

    // Try kicks
    for (const kick of KICK_TESTS) {
      piece.blocks = rotated;
      piece.x = original.x + kick.x;
      piece.y = original.y + kick.y;
      if (!collides(piece)) {
        piece.rotation = (piece.rotation + (dir > 0 ? 1 : 3)) % 4;
        resetLockIfFloating();
        return true;
      }
    }
    // Revert
    piece.blocks = cloneBlocks(BASE_SHAPES[piece.type]); // will be overwritten below to original orientation
    piece.blocks = cloneBlocks(rotated).map(p => dir > 0 ? rotatePointCCW(p) : rotatePointCW(p));
    piece.x = original.x; piece.y = original.y;
    return false;
  }

  function collides(piece) {
    for (const b of piece.blocks) {
      const x = piece.x + b.x;
      const y = piece.y + b.y;
      if (x < 0 || x >= COLS) return true;
      if (y >= ROWS) return true;
      if (y >= 0 && grid[y][x]) return true;
    }
    return false;
  }

  function move(piece, dx, dy) {
    const original = { x: piece.x, y: piece.y };
    piece.x += dx; piece.y += dy;
    if (collides(piece)) {
      piece.x = original.x; piece.y = original.y;
      return false;
    }
    if (dy !== 0) resetLockIfFloating();
    return true;
  }

  function hardDrop() {
    if (isPaused || isGameOver) return;
    let distance = 0;
    while (move(currentPiece, 0, 1)) {
      distance += 1;
    }
    // scoring: 2 points per cell
    if (distance > 0) addScore(distance * 2);
    lockCurrentPiece();
  }

  function softDropTick() {
    if (!softDropActive) return;
    if (move(currentPiece, 0, 1)) {
      addScore(1); // 1 point per cell for soft drop
    }
  }

  function resetLockIfFloating() {
    if (!isGrounded(currentPiece)) {
      lockStartTime = null;
    }
  }

  function isGrounded(piece) {
    const test = { ...piece, y: piece.y + 1 };
    return collides(test);
  }

  function mergePieceToGrid(piece) {
    for (const b of piece.blocks) {
      const x = piece.x + b.x;
      const y = piece.y + b.y;
      if (y >= 0) grid[y][x] = piece.type; // ignore blocks above visible area
    }
  }

  function clearLines() {
    let cleared = 0;
    for (let y = ROWS - 1; y >= 0; y--) {
      if (grid[y].every(cell => cell)) {
        cleared++;
        // move all rows above down
        for (let yy = y; yy > 0; yy--) {
          grid[yy] = grid[yy - 1].slice();
        }
        grid[0] = Array.from({ length: COLS }, () => 0);
        y++; // re-check same row index after collapsing
      }
    }
    if (cleared > 0) {
      lines += cleared;
      const base = [0, 100, 300, 500, 800][cleared];
      addScore(base * level);
      // Increase level every 10 lines
      level = 1 + Math.floor(lines / 10);
      updateHUD();
    }
  }

  function addScore(points) {
    score += points;
    updateHUD();
  }

  function updateHUD() {
    scoreEl.textContent = String(score);
    levelEl.textContent = String(level);
    linesEl.textContent = String(lines);
  }

  function drawCell(ctx, x, y, color, size) {
    const px = x * size;
    const py = y * size;
    // body
    ctx.fillStyle = color;
    ctx.fillRect(px, py, size, size);
    // bevel
    const g = ctx.createLinearGradient(px, py, px, py + size);
    g.addColorStop(0, 'rgba(255,255,255,0.25)');
    g.addColorStop(1, 'rgba(0,0,0,0.25)');
    ctx.fillStyle = g;
    ctx.fillRect(px, py, size, size);
    // inner
    ctx.strokeStyle = 'rgba(0,0,0,0.35)';
    ctx.strokeRect(px + 0.5, py + 0.5, size - 1, size - 1);
  }

  function renderBoard() {
    pfCtx.clearRect(0, 0, playfieldCanvas.width, playfieldCanvas.height);

    // Draw well background grid
    pfCtx.save();
    pfCtx.strokeStyle = 'rgba(255,255,255,0.06)';
    pfCtx.lineWidth = 1;
    for (let x = 0; x <= COLS; x++) {
      const px = x * CELL_SIZE + 0.5;
      pfCtx.beginPath(); pfCtx.moveTo(px, 0); pfCtx.lineTo(px, VISIBLE_ROWS * CELL_SIZE); pfCtx.stroke();
    }
    for (let y = 0; y <= VISIBLE_ROWS; y++) {
      const py = y * CELL_SIZE + 0.5;
      pfCtx.beginPath(); pfCtx.moveTo(0, py); pfCtx.lineTo(COLS * CELL_SIZE, py); pfCtx.stroke();
    }
    pfCtx.restore();

    // Draw placed blocks (skip hidden rows)
    for (let y = HIDDEN_ROWS; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const cell = grid[y][x];
        if (cell) drawCell(pfCtx, x, (y - HIDDEN_ROWS), COLORS[cell], CELL_SIZE);
      }
    }

    // Draw ghost
    const ghostY = computeGhostY();
    for (const b of currentPiece.blocks) {
      const x = currentPiece.x + b.x;
      const y = currentPiece.y + b.y + ghostY - currentPiece.y;
      if (y >= HIDDEN_ROWS) drawCell(pfCtx, x, y - HIDDEN_ROWS, COLORS.GHOST, CELL_SIZE);
    }

    // Draw active piece
    for (const b of currentPiece.blocks) {
      const x = currentPiece.x + b.x;
      const y = currentPiece.y + b.y;
      if (y >= HIDDEN_ROWS) drawCell(pfCtx, x, y - HIDDEN_ROWS, COLORS[currentPiece.type], CELL_SIZE);
    }
  }

  function computeGhostY() {
    // clone
    const ghost = { x: currentPiece.x, y: currentPiece.y, blocks: cloneBlocks(currentPiece.blocks) };
    while (true) {
      const test = { ...ghost, y: ghost.y + 1 };
      if (collides(test)) break;
      ghost.y += 1;
    }
    return ghost.y;
  }

  function renderHold() {
    holdCtx.clearRect(0, 0, holdCanvas.width, holdCanvas.height);
    if (!holdPieceType) return;
    drawMiniPiece(holdCtx, holdPieceType, holdCanvas.width, holdCanvas.height);
  }

  function renderNext() {
    nextCtx.clearRect(0, 0, nextCanvas.width, nextCanvas.height);
    const spacing = 90;
    for (let i = 0; i < Math.min(nextQueue.length, 3); i++) {
      const type = nextQueue[i];
      drawMiniPiece(nextCtx, type, nextCanvas.width, 80, 8, i * spacing);
    }
  }

  function drawMiniPiece(ctx, type, areaW, areaH, cell = 20, offsetY = 0) {
    const shape = BASE_SHAPES[type];
    // center horizontally
    const xs = shape.map(b => b.x);
    const ys = shape.map(b => b.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const width = (maxX - minX + 1) * cell;
    const height = (maxY - minY + 1) * cell;
    const startX = Math.floor((areaW - width) / 2) - minX * cell;
    const startY = Math.floor((areaH - height) / 2) - minY * cell + offsetY;
    for (const b of shape) {
      const px = startX + b.x * cell;
      const py = startY + b.y * cell;
      drawCell(ctx, Math.floor(px / cell), Math.floor(py / cell), COLORS[type], cell);
    }
  }

  function newBag() {
    const bag = PIECES.slice();
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    return bag;
  }

  function refillQueueIfNeeded() {
    while (nextQueue.length < 7) {
      nextQueue.push(...newBag());
    }
  }

  function spawnNextPiece() {
    refillQueueIfNeeded();
    currentPiece = createPiece(nextQueue.shift());
    canHold = true;
    // Adjust spawn Y so most pieces start slightly above hidden rows
    currentPiece.y = -1; // general spawn
    // If immediately colliding, game over
    if (collides(currentPiece)) {
      endGame();
      return;
    }
    lockStartTime = null;
  }

  function holdAction() {
    if (!canHold || isPaused || isGameOver) return;
    const currentType = currentPiece.type;
    if (holdPieceType == null) {
      holdPieceType = currentType;
      spawnNextPiece();
    } else {
      const swapType = holdPieceType;
      holdPieceType = currentType;
      currentPiece = createPiece(swapType);
      currentPiece.y = -1;
      if (collides(currentPiece)) { endGame(); return; }
    }
    canHold = false;
    renderHold();
  }

  function lockCurrentPiece() {
    mergePieceToGrid(currentPiece);
    clearLines();
    spawnNextPiece();
  }

  function endGame() {
    isGameOver = true;
    statusEl.textContent = '游戏结束 (R 重新开始)';
  }

  function togglePause() {
    if (isGameOver) return;
    isPaused = !isPaused;
    statusEl.textContent = isPaused ? '已暂停' : '游戏中';
  }

  function restart() {
    grid = createEmptyGrid();
    score = 0; lines = 0; level = 1;
    isPaused = false; isGameOver = false;
    nextQueue = [];
    holdPieceType = null; canHold = true;
    refillQueueIfNeeded();
    spawnNextPiece();
    updateHUD();
    statusEl.textContent = '游戏中';
  }

  function update(timeMs) {
    if (!lastTime) lastTime = timeMs;
    const dt = timeMs - lastTime;
    lastTime = timeMs;

    if (!isPaused && !isGameOver) {
      dropAccumulator += dt;
      const interval = getDropIntervalMs();
      while (dropAccumulator >= interval) {
        dropAccumulator -= interval;
        if (!move(currentPiece, 0, 1)) {
          if (lockStartTime === null) lockStartTime = performance.now();
        }
        softDropTick();
      }

      // Lock delay handling
      if (lockStartTime !== null) {
        const elapsed = performance.now() - lockStartTime;
        if (elapsed >= LOCK_DELAY_MS) {
          lockCurrentPiece();
          lockStartTime = null;
        }
      }

      renderBoard();
      renderHold();
      renderNext();
    }

    requestAnimationFrame(update);
  }

  function onKeyDown(e) {
    const k = e.key;
    if (["ArrowLeft","ArrowRight","ArrowDown","ArrowUp"," "].includes(k)) e.preventDefault();
    if (isGameOver) {
      if (k === 'r' || k === 'R') restart();
      return;
    }
    switch (k) {
      case 'ArrowLeft': move(currentPiece, -1, 0); break;
      case 'ArrowRight': move(currentPiece, 1, 0); break;
      case 'ArrowDown': softDropActive = true; break;
      case 'ArrowUp': rotatePiece(currentPiece, +1); break;
      case 'x': case 'X': rotatePiece(currentPiece, +1); break;
      case 'z': case 'Z': rotatePiece(currentPiece, -1); break;
      case ' ': hardDrop(); break;
      case 'c': case 'C': holdAction(); break;
      case 'p': case 'P': togglePause(); break;
      case 'r': case 'R': restart(); break;
    }
  }

  function onKeyUp(e) {
    if (e.key === 'ArrowDown') softDropActive = false;
  }

  function attachUI() {
    pauseBtn.addEventListener('click', togglePause);
    restartBtn.addEventListener('click', restart);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
  }

  function init() {
    // Set canvas size precisely to cell metrics
    playfieldCanvas.width = BOARD_WIDTH;
    playfieldCanvas.height = VISIBLE_ROWS * CELL_SIZE;

    grid = createEmptyGrid();
    nextQueue = [];
    refillQueueIfNeeded();
    spawnNextPiece();
    updateHUD();
    attachUI();
    requestAnimationFrame(update);
  }

  // bootstrap
  window.addEventListener('load', init);
})();
