/* ============================================================
   oursin_nemo — Application principale
   ============================================================ */

const $ = (id) => document.getElementById(id);

const toast = (msg, t = 2500) => {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), t);
};

// ---------- État ----------
const state = {
  canvas: $("main-canvas"),
  ctx: null,
  off: null,              // canvas hors écran
  octx: null,
  width: 0,
  height: 0,
  imageData: null,        // ImageData de l'image chargée
  binary: null,           // Uint8Array (0/1) après seuillage
  scaleMmPerPx: null,     // mm par pixel
  calPts: [],             // [{x,y},{x,y}] points de calibration
  contour: [],            // [{x,y}] pixels du contour externe
  axisX: null,            // px : abscisse de l'axe de symétrie vertical
  originY: null,          // px : ordonnée de l'origine sur l'axe Y
  validated: false,
  idbReady: null
};

// ---------- Initialisation ----------
window.addEventListener("DOMContentLoaded", async () => {
  state.ctx = state.canvas.getContext("2d", { willReadFrequently: true });
  state.off = document.createElement("canvas");
  state.octx = state.off.getContext("2d", { willReadFrequently: true });

  initCamera();
  initFileInput();
  initCanvasClick();
  initSliders();
  initActions();
  initInstallPrompt();

  // IndexedDB
  try {
    const req = indexedDB.open("oursin_nemo_db", 1);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains("fossiles")) {
        db.createObjectStore("fossiles", { keyPath: "id", autoIncrement: true });
      }
    };
    state.idbReady = new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  } catch (e) {
    state.idbReady = Promise.reject(e);
  }
});

// ---------- Caméra ----------
function initCamera() {
  const video = $("cam-video");
  const captureBtn = $("capture-btn");
  const stepImage = $("step-image");
  const stepCalib = $("step-calib");

  if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia) {
    navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } })
      .then((stream) => {
        video.srcObject = stream;
        video.play();
      })
      .catch((err) => {
        console.warn("Caméra indisponible :", err);
        captureBtn.style.display = "none";
      });
  } else {
    captureBtn.style.display = "none";
  }

  captureBtn.addEventListener("click", () => {
    const v = $("cam-video");
    const w = v.videoWidth || 640;
    const h = v.videoHeight || 480;
    state.off.width = w;
    state.off.height = h;
    state.octx.drawImage(v, 0, 0, w, h);
    showImageFromCanvas(state.off);
    stepImage.classList.add("hidden");
    stepCalib.classList.remove("hidden");
    toast("Photo capturée");
  });
}

// ---------- Import fichier ----------
function initFileInput() {
  $("file-input").addEventListener("change", (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      state.off.width = img.width;
      state.off.height = img.height;
      state.octx.drawImage(img, 0, 0);
      showImageFromCanvas(state.off);
      URL.revokeObjectURL(url);
      $("step-image").classList.add("hidden");
      $("step-calib").classList.remove("hidden");
    };
    img.src = url;
  });
}

function showImageFromCanvas(c) {
  state.width = c.width;
  state.height = c.height;
  state.canvas.width = state.width;
  state.canvas.height = state.height;
  state.ctx.drawImage(c, 0, 0);

  // Lecture des pixels pour traitement ultérieur
  state.imageData = state.octx.getImageData(0, 0, state.width, state.height);

  updateAxisSliderRange();
  resetCalibration();
  resetDetection();
  $("step-detect").classList.add("hidden");
  $("step-result").classList.add("hidden");
}

// ---------- Calibration ----------
function resetCalibration() {
  state.calPts = [];
  state.scaleMmPerPx = null;
  $("cal-mm1").value = "";
  $("cal-mm2").value = "";
  $("scale-display").textContent = "—";
  $("cal-hint").textContent = "⏳ Cliquez sur deux points de la règle, puis saisissez les valeurs en mm.";
}

function initCanvasClick() {
  state.canvas.addEventListener("click", (e) => {
    const rect = state.canvas.getBoundingClientRect();
    const scaleX = state.width / rect.width;
    const scaleY = state.height / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);

    // Marqueur visuel temporaire
    state.ctx.fillStyle = "rgba(231,76,60,0.8)";
    state.ctx.beginPath();
    state.ctx.arc(x, y, 6, 0, Math.PI * 2);
    state.ctx.fill();

    state.calPts.push({ x, y });
    if (state.calPts.length === 1) {
      $("cal-hint").textContent = "Point 1 placé. Cliquez sur le deuxième point de la règle.";
    } else if (state.calPts.length === 2) {
      $("cal-hint").textContent = "Deux points placés. Saisissez les valeurs en mm ci-dessus.";
      computeScale();
    } else {
      state.calPts = [{ x, y }];
      $("cal-hint").textContent = "Recalage : cliquez sur un second point.";
    }
  });

  ["cal-mm1", "cal-mm2"].forEach((id) => {
    $(id).addEventListener("input", computeScale);
  });
}

function computeScale() {
  if (state.calPts.length < 2) return;
  const v1 = parseFloat($("cal-mm1").value);
  const v2 = parseFloat($("cal-mm2").value);
  if (isNaN(v1) || isNaN(v2)) return;

  const dx = state.calPts[1].x - state.calPts[0].x;
  const dy = state.calPts[1].y - state.calPts[0].y;
  const dist = Math.hypot(dx, dy);
  if (dist === 0) return;

  state.scaleMmPerPx = Math.abs(v2 - v1) / dist;
  $("scale-display").textContent = state.scaleMmPerPx.toFixed(4) + " mm/px";
  toast("Échelle calibrée : " + state.scaleMmPerPx.toFixed(4) + " mm/px");
}

// ---------- Détection ----------
function resetDetection() {
  state.binary = null;
  state.contour = [];
  state.axisX = null;
  state.originY = null;
  $("axis-x").value = state.width / 2;
  $("origin-y").value = state.height / 2;
  $("axis-val").textContent = "—";
  $("orig-val").textContent = "—";
  redrawOverlay();
}

function initSliders() {
  $("thresh").addEventListener("input", () => {
    if (state.imageData) binarize(parseInt($("thresh").value));
  });
  $("simplify").addEventListener("input", redrawOverlay);
  $("axis-x").addEventListener("input", (e) => {
    state.axisX = parseInt(e.target.value);
    $("axis-val").textContent = state.axisX;
    redrawOverlay();
  });
  $("origin-y").addEventListener("input", (e) => {
    state.originY = parseInt(e.target.value);
    $("orig-val").textContent = state.originY;
    redrawOverlay();
  });
}

function updateAxisSliderRange() {
  $("axis-x").min = 0;
  $("axis-x").max = state.width;
  $("origin-y").min = 0;
  $("origin-y").max = state.height;
}

function initActions() {
  $("btn-detect").addEventListener("click", runDetection);
  $("btn-auto-axis").addEventListener("click", detectAxisAuto);
  $("btn-validate").addEventListener("click", validateContour);
  $("btn-refuse").addEventListener("click", () => {
    state.validated = false;
    $("step-detect").classList.remove("hidden");
    $("step-result").classList.add("hidden");
    toast("Contour refusé. Vous pouvez recommencer.");
  });
  $("btn-export-json").addEventListener("click", exportJSON);
  $("btn-export-csv").addEventListener("click", exportCSV);
  $("btn-save-db").addEventListener("click", saveToIndexedDB);
}

function runDetection() {
  if (!state.imageData) {
    toast("Aucune image chargée.");
    return;
  }
  const thr = parseInt($("thresh").value);
  binarize(thr);
  extractContour();
  autoPlaceOrigin();
  $("step-detect").classList.remove("hidden");
  $("step-result").classList.add("hidden");
  toast("Contour extrait : " + state.contour.length + " points");
}

function binarize(threshold) {
  const { width, height } = state;
  state.binary = new Uint8Array(width * height);
  const data = state.imageData.data;
  let idx = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const gray = 0.299 * r + 0.587 * g + 0.114 * b;
    state.binary[idx++] = gray < threshold ? 1 : 0;
  }
  redrawOverlay();
}

// Suivi de contour 8-connectivité (algorithme de Moore)
function extractContour() {
  const { width, height, binary } = state;
  if (!binary) return;

  let start = null;
  for (let y = 0; y < height && !start; y++) {
    for (let x = 0; x < width; x++) {
      if (binary[y * width + x]) { start = { x, y }; break; }
    }
  }
  if (!start) { state.contour = []; return; }

  const dirs = [
    { dx: 0, dy: -1 }, { dx: 1, dy: -1 }, { dx: 1, dy: 0 }, { dx: 1, dy: 1 },
    { dx: 0, dy: 1 },  { dx: -1, dy: 1 }, { dx: -1, dy: 0 }, { dx: -1, dy: -1 }
  ];

  const contour = [];
  let p = { ...start };
  let dir = 6;
  const startDir = dir;
  const maxIter = width * height * 2;
  let iter = 0;

  do {
    contour.push({ x: p.x, y: p.y });
    let found = false;
    for (let i = 0; i < 8; i++) {
      const nd = (dir + 5 + i) % 8;
      const nx = p.x + dirs[nd].dx;
      const ny = p.y + dirs[nd].dy;
      if (nx >= 0 && nx < width && ny >= 0 && ny < height && binary[ny * width + nx]) {
        p = { x: nx, y: ny };
        dir = nd;
        found = true;
        break;
      }
    }
    if (!found) break;
    iter++;
  } while (!(p.x === start.x && p.y === start.y && dir === startDir) && iter < maxIter);

  state.contour = contour;
  redrawOverlay();
}

// ---------- Axe de symétrie automatique ----------
function detectAxisAuto() {
  if (!state.binary) return;
  const { width, height, binary } = state;
  let bestX = Math.round(width / 2);
  let bestScore = Infinity;

  for (let cx = Math.round(width * 0.25); cx < Math.round(width * 0.75); cx += 2) {
    let score = 0, count = 0;
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < cx; x += 2) {
        const xr = 2 * cx - x;
        if (xr >= 0 && xr < width) {
          const l = binary[y * width + x];
          const r = binary[y * width + xr];
          if (l !== r) score++;
          count++;
        }
      }
    }
    const s = count ? score / count : 1;
    if (s < bestScore) { bestScore = s; bestX = cx; }
  }

  state.axisX = bestX;
  $("axis-x").value = bestX;
  $("axis-val").textContent = bestX;
  redrawOverlay();
  toast("Axe de symétrie détecté à x = " + bestX + " px");
}

// ---------- Origine automatique ----------
function autoPlaceOrigin() {
  if (!state.contour.length || state.axisX == null) return;
  const tol = 2;
  const onAxis = state.contour.filter(pt => Math.abs(pt.x - state.axisX) <= tol);
  if (onAxis.length === 0) return;

  onAxis.sort((a, b) => a.y - b.y);
  state.originY = onAxis[0].y;

  $("origin-y").value = state.originY;
  $("orig-val").textContent = state.originY;
  redrawOverlay();
}

// ---------- Dessin ----------
function redrawOverlay() {
  const { ctx, width, height, contour, axisX, originY, binary } = state;
  ctx.clearRect(0, 0, width, height);

  if (binary) {
    const img = ctx.createImageData(width, height);
    for (let i = 0; i < width * height; i++) {
      const v = binary[i] ? 0 : 255;
      img.data[i * 4] = v;
      img.data[i * 4 + 1] = v;
      img.data[i * 4 + 2] = v;
      img.data[i * 4 + 3] = 60;
    }
    ctx.putImageData(img, 0, 0);
  }

  // Axe Y (rouge)
  if (axisX != null) {
    ctx.strokeStyle = "rgba(231,76,60,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(axisX, 0);
    ctx.lineTo(axisX, height);
    ctx.stroke();
  }

  // Origine (vert)
  if (axisX != null && originY != null) {
    ctx.fillStyle = "rgba(46,204,113,0.9)";
    ctx.beginPath();
    ctx.arc(axisX, originY, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  // Contour (bleu)
  if (contour.length) {
    const simplify = parseFloat($("simplify").value) || 0;
    ctx.strokeStyle = "rgba(52,152,219,0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    let first = true;
    contour.forEach((pt, i) => {
      if (simplify > 0 && i % Math.ceil(simplify) !== 0 && i !== contour.length - 1) return;
      if (first) { ctx.moveTo(pt.x, pt.y); first = false; }
      else ctx.lineTo(pt.x, pt.y);
    });
    ctx.closePath();
    ctx.stroke();
  }
}

// ---------- Coordonnées mm ----------
function computeMMCoords() {
  if (!state.contour.length || state.scaleMmPerPx == null || state.axisX == null || state.originY == null) return [];
  const s = state.scaleMmPerPx;
  const ox = state.axisX;
  const oy = state.originY;
  return state.contour.map((pt, i) => {
    const xMm = (pt.x - ox) * s;
    const yMm = (oy - pt.y) * s; // Y vers le haut
    return { i, x: xMm, y: yMm, px: pt };
  });
}

function showResults() {
  const mmCoords = computeMMCoords();
  const tbody = $("coord-table").querySelector("tbody");
  tbody.innerHTML = "";

  const step = Math.max(1, Math.floor(mmCoords.length / 200));
  for (let i = 0; i < mmCoords.length; i += step) {
    const p = mmCoords[i];
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${p.i}</td><td>${p.x.toFixed(2)}</td><td>${p.y.toFixed(2)}</td>`;
    tbody.appendChild(tr);
  }

  $("nb-points").textContent = mmCoords.length;
  $("scale-result").textContent = state.scaleMmPerPx.toFixed(4) + " mm/px";
  $("ox").textContent = "0,00";
  $("oy").textContent = "0,00";

  $("step-detect").classList.add("hidden");
  $("step-result").classList.remove("hidden");
  toast("Coordonnées calculées en mm.");
}

// ---------- Validation ----------
function validateContour() {
  if (!state.contour.length) {
    toast("Aucun contour à valider.");
    return;
  }
  if (!state.scaleMmPerPx) {
    toast("Veuillez d'abord calibrer la règle (2 clics + valeurs mm).");
    return;
  }
  if (state.axisX == null || state.originY == null) {
    toast("Veuillez positionner l'axe Y et l'origine.");
    return;
  }

  state.validated = true;
  showResults();
  toast("✅ Contour validé.");
}

// ---------- Export ----------
function exportJSON() {
  const mm = computeMMCoords();
  const payload = {
    title: "oursin_nemo",
    date: new Date().toISOString(),
    scaleMmPerPx: state.scaleMmPerPx,
    axisX_px: state.axisX,
    originY_px: state.originY,
    imageSize: { w: state.width, h: state.height },
    contour_mm: mm.map(p => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3) })),
    contour_px: state.contour
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "oursin_nemo_contour.json";
  a.click();
  URL.revokeObjectURL(url);
  toast("JSON exporté.");
}

function exportCSV() {
  const mm = computeMMCoords();
  let csv = "index,x_mm,y_mm,x_px,y_px\n";
  mm.forEach((p) => {
    csv += `${p.i},${p.x.toFixed(3)},${p.y.toFixed(3)},${p.px.x},${p.px.y}\n`;
  });
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "oursin_nemo_contour.csv";
  a.click();
  URL.revokeObjectURL(url);
  toast("CSV exporté.");
}

// ---------- IndexedDB ----------
async function saveToIndexedDB() {
  try {
    const db = await state.idbReady;
    const mm = computeMMCoords();
    const record = {
      title: "oursin_nemo",
      date: new Date().toISOString(),
      scaleMmPerPx: state.scaleMmPerPx,
      axisX_px: state.axisX,
      originY_px: state.originY,
      imageSize: { w: state.width, h: state.height },
      imageDataUrl: state.canvas.toDataURL("image/png"),
      contour_mm: mm.map(p => ({ x: +p.x.toFixed(3), y: +p.y.toFixed(3) })),
      validated: true
    };
    const tx = db.transaction("fossiles", "readwrite");
    const store = tx.objectStore("fossiles");
    await store.add(record);
    tx.oncomplete = () => toast("🗄️ Enregistré dans IndexedDB.");
  } catch (e) {
    console.error(e);
    toast("Échec de l'enregistrement IndexedDB.");
  }
}

// ---------- Install PWA ----------
function initInstallPrompt() {
  let deferredPrompt;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    $("install-bar").classList.remove("hidden");
  });
  $("btn-install").addEventListener("click", async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === "accepted") {
      $("install-bar").classList.add("hidden");
      toast("Application installée !");
    }
    deferredPrompt = null;
  });
}
