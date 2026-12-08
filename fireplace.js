(() => {
  "use strict";

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  // GitHub's dark-theme contribution levels (L0..L4), matched to github.com.
  const LEVEL_COLORS = ["#151b23", "#033a16", "#196c2e", "#2ea043", "#56d364"];
  // Heat thresholds at which a cell steps up to L1..L4 (quantized mode).
  const THRESHOLDS = [0.1, 0.3, 0.52, 0.76];
  // Heat values that map exactly onto L0..L4 in smooth mode; colors blend in between.
  const ANCHORS = [0.04, 0.2, 0.41, 0.64, 0.88];
  const STEPS = 16; // interpolated shades between two neighbouring levels
  const FADE_MS = 80; // short crossfade when a cell changes level (quantized mode)

  /* Tunable parameters (settings overlay) --------------------------------- */
  // geometry: true -> changing it rebuilds the grid.
  const PARAMS = [
    { key: "overlayOpacity", label: "Video overlay opacity", min: 0, max: 1, step: 0.01, def: 1, pct: true },
    { key: "intensity", label: "Heat", min: 0.4, max: 1.6, step: 0.01, def: 0.95 },
    { key: "height", label: "Flame height", min: 0.2, max: 1, step: 0.01, def: 0.72 },
    { key: "width", label: "Flame width", min: 0.08, max: 0.45, step: 0.01, def: 0.27 },
    { key: "roughness", label: "Cooling roughness", min: 0, max: 6, step: 0.1, def: 2 },
    { key: "wind", label: "Wind", min: -1, max: 1, step: 0.05, def: 0 },
    { key: "gusts", label: "Turbulence", min: 0, max: 1, step: 0.01, def: 0.4 },
    { key: "flicker", label: "Flicker speed", min: 0.1, max: 3, step: 0.05, def: 1 },
    { key: "sparks", label: "Sparks", min: 0, max: 1, step: 0.01, def: 0.35 },
    { key: "speed", label: "Animation speed", min: 0.5, max: 60, def: 2, unit: " Hz", log: true },
    { key: "smoothing", label: "Heat smoothing", min: 2, max: 30, step: 0.5, def: 11 },
    { key: "glow", label: "Glow strength", min: 0, max: 1, step: 0.01, def: 0.3 },
    { key: "glowFrom", label: "Glow threshold", min: 0.3, max: 0.98, step: 0.01, def: 0.8 },
    { key: "cellSize", label: "Cell size", min: 0.5, max: 2.5, step: 0.05, def: 1, unit: "×", geometry: true },
    { key: "gap", label: "Cell gap", min: 0, max: 0.8, step: 0.01, def: 0.36, pct: true, geometry: true },
    { key: "radius", label: "Corner radius", min: 0, max: 0.5, step: 0.01, def: 0.18, pct: true, geometry: true },
    { key: "edgeMargin", label: "Edge margin", min: 0, max: 4, step: 0.05, def: 1, pct: true, geometry: true },
    { key: "quantize", label: "Quantize to GitHub levels", type: "bool", min: 0, max: 1, def: 0 },
    { key: "loopBlend", label: "Video loop blend", min: 0, max: 1.5, step: 0.05, def: 0.6, unit: " s" },
  ];
  const STORAGE_KEY = "github-fireplace.settings.v3";
  const PRESETS_KEY = "github-fireplace.presets.v1";
  const PANEL_POS_KEY = "github-fireplace.panel-pos.v1";
  const defaults = Object.fromEntries(PARAMS.map((p) => [p.key, p.def]));
  const cfg = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
    for (const p of PARAMS) if (typeof saved[p.key] === "number") cfg[p.key] = Math.min(p.max, Math.max(p.min, saved[p.key]));
  } catch { /* ignore corrupt storage */ }

  // Reduced motion slows the simulation and color changes and disables sparks.
  const tickHz = () => cfg.speed * (reducedMotion ? 0.35 : 1);
  const ease = () => cfg.smoothing * (reducedMotion ? 0.35 : 1);

  const canvas = document.getElementById("fire");
  const ctx = canvas.getContext("2d");
  const fireside = document.getElementById("fireside");
  const video = document.getElementById("fireside-video");
  const videos = [video, document.getElementById("fireside-video-b")];
  const modeToggle = document.getElementById("mode-toggle");
  const playbackNotice = document.querySelector(".playback-notice");
  const playbackStatus = document.getElementById("playback-status");
  const playButton = document.getElementById("video-play");
  const overlay = document.getElementById("fireside-overlay");
  overlay.style.opacity = cfg.overlayOpacity;
  let videoMode = false;
  const PLAYBACK_RATE = 0.75;
  let playbackAttempt = 0;

  let dpr, pitch, cell, cols, rows, ox, oy;
  let heat, prevHeat, disp, covered, level, prevLevel, fade, sprites, glow, bg, glowSize;

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.ceil(w);
    c.height = Math.ceil(h);
    return c;
  }

  function layout() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vw = innerWidth;
    const vh = innerHeight;
    canvas.width = Math.round(vw * dpr);
    canvas.height = Math.round(vh * dpr);

    // Same proportions as github.com (11px cells, 4px spacing, 2px radius), zoomed in.
    cell = Math.max(6, Math.round(Math.max(16, Math.min(44, Math.min(vw, vh) / 26)) * cfg.cellSize)) * dpr;
    const gap = Math.round(cell * cfg.gap);
    pitch = cell + gap;
    const margin = Math.max(pitch, 24 * dpr) * cfg.edgeMargin;
    // At zero margin, crop the outer cells instead of leaving a leftover gutter.
    const fit = cfg.edgeMargin === 0 ? Math.ceil : Math.floor;
    cols = Math.max(6, fit((canvas.width - 2 * margin + gap) / pitch));
    rows = Math.max(6, fit((canvas.height - 2 * margin + gap) / pitch));
    ox = Math.round((canvas.width - (cols * pitch - gap)) / 2);
    oy = Math.round((canvas.height - (rows * pitch - gap)) / 2);

    heat = new Float32Array(cols * (rows + 1)); // extra hidden source row at the bottom
    prevHeat = new Float32Array(cols * rows);
    disp = new Float32Array(cols * rows);
    level = new Uint8Array(cols * rows);
    prevLevel = new Uint8Array(cols * rows);
    fade = new Float32Array(cols * rows).fill(1);

    const radius = cell * cfg.radius;
    sprites = [];
    const rgb = LEVEL_COLORS.map((c) => [1, 3, 5].map((k) => parseInt(c.slice(k, k + 2), 16)));
    for (let k = 0; k <= 4 * STEPS; k++) {
      const lo = Math.min(3, Math.floor(k / STEPS));
      const f = k / STEPS - lo;
      const [r, g, b] = rgb[lo].map((v, j) => Math.round(v + (rgb[lo + 1][j] - v) * f));
      const s = makeCanvas(cell, cell);
      const sc = s.getContext("2d");
      sc.fillStyle = `rgb(${r},${g},${b})`; // flat fill, like github.com
      sc.beginPath();
      sc.roundRect(0, 0, cell, cell, radius);
      sc.fill();
      sprites.push(s);
    }

    buildGlow();
    placeControls(radius);

    bg = makeCanvas(canvas.width, canvas.height);
    const bc = bg.getContext("2d");
    bc.fillStyle = "#0d1117";
    bc.fillRect(0, 0, bg.width, bg.height);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) if (!covered[y * cols + x]) bc.drawImage(sprites[0], ox + x * pitch, oy + y * pitch);
    }
  }

  // The controls each cover an N×N block of grid cells at the
  // bottom-right, with N the smallest block reaching a comfortable hit size.
  const CONTROL_MIN = 32; // CSS px
  const CONTROL_MAX = 56; // CSS px
  function placeControls(radius) {
    const gap = pitch - cell;
    const cssPitch = pitch / dpr;
    const endCol = Math.min(cols, Math.floor((canvas.width - ox + gap) / pitch));
    const endRow = Math.min(rows, Math.floor((canvas.height - oy + gap) / pitch));
    let n = 1;
    while (n * cssPitch - gap / dpr < CONTROL_MIN && n < 6 && 3 * (n + 1) <= endCol && n < endRow) n++;
    const block = n * cssPitch - gap / dpr;
    const size = Math.min(block, CONTROL_MAX);
    // Use fully visible cells so zero-margin cropping never clips the controls.
    const g = gap / dpr;
    const gridRight = (ox + endCol * pitch - gap) / dpr;
    const gridBottom = (oy + endRow * pitch - gap) / dpr;
    covered = new Uint8Array(cols * rows);
    for (let y = endRow - n; y < endRow; y++) for (let x = endCol - 3 * n; x < endCol; x++) covered[y * cols + x] = 1;
    [["fullscreen", 0], ["settings-toggle", 1], ["mode-toggle", 2]].forEach(([id, k]) => {
      const el = document.getElementById(id);
      Object.assign(el.style, {
        left: `${gridRight - size - k * (size + g)}px`,
        top: `${gridBottom - size}px`,
        width: `${size}px`,
        height: `${size}px`,
        borderRadius: `${Math.max(radius / dpr, size * cfg.radius * 0.6)}px`,
      });
    });
  }

  function buildGlow() {
    glowSize = pitch * 3.2;
    glow = makeCanvas(glowSize, glowSize);
    const gc = glow.getContext("2d");
    const gr = gc.createRadialGradient(glowSize / 2, glowSize / 2, 0, glowSize / 2, glowSize / 2, glowSize / 2);
    gr.addColorStop(0, `rgba(86,211,100,${cfg.glow})`);
    gr.addColorStop(0.4, `rgba(86,211,100,${cfg.glow * 0.3})`);
    gr.addColorStop(1, "rgba(86,211,100,0)");
    gc.fillStyle = gr;
    gc.fillRect(0, 0, glowSize, glowSize);
  }

  /* Doom-fire style heat simulation --------------------------------------- */
  let simTime = 0;
  let acc = 0;
  // Burn-out timer multiplier (1 = full fire, 0 = out). Scales height and width at
  // runtime only, so saved settings and presets are never touched.
  let fireScale = 1;

  function sourceHeat(x, t) {
    if (fireScale <= 0) return 0;
    const center = cols / 2 - 0.5 + Math.sin(t * 0.37) * 0.6;
    const halfW = Math.max(1.5, Math.min(cols * cfg.width, rows * cfg.width * 1.64)) * fireScale;
    const d = Math.abs(x - center) / halfW;
    if (d >= 1) return 0;
    // Travelling gusts along the base give the flame separate, shifting tongues.
    const ft = t * cfg.flicker;
    const gust = 0.5 + 0.5 * Math.sin(ft * 2.1 + x * 0.8) * Math.sin(ft * 0.9 - x * 0.37 + 1.3);
    // The last embers lose heat too, so the fire actually goes out at 0.
    const ember = Math.min(1, fireScale / 0.1);
    return Math.pow(1 - d * d, 0.8) * (cfg.intensity + cfg.gusts * gust) * ember;
  }

  function tick() {
    prevHeat.set(heat.subarray(0, prevHeat.length));
    simTime += 1 / 22; // gust/flicker clock advances per tick, so it slows with the tick rate
    const base = rows * cols;
    for (let x = 0; x < cols; x++) heat[base + x] = sourceHeat(x, simTime);

    // Mean per-row cooling chosen so the tallest tongues reach ~60% of the grid.
    // Squared randomness keeps most cells hot but occasionally drops sharply, carving tongues.
    const cooling = 1.25 / (rows * Math.max(0.02, cfg.height * fireScale));
    const rough = cfg.roughness;
    const windP = Math.abs(cfg.wind);
    const windDir = Math.sign(cfg.wind);
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      const below = row + cols;
      for (let x = 0; x < cols; x++) {
        let drift = ((Math.random() * 3) | 0) - 1;
        if (windP && Math.random() < windP) drift = windDir;
        const dx = Math.min(cols - 1, Math.max(0, x + drift));
        // r^p * (p+1) has mean 1: same average cooling, rougher tongues as p grows.
        heat[row + dx] = Math.max(0, heat[below + x] - Math.pow(Math.random(), rough) * (rough + 1) * cooling);
      }
    }

    // Occasional sparks: a brief hot cell just above the flame that rises and fades.
    if (!reducedMotion && Math.random() < cfg.sparks * fireScale) {
      const x = Math.round(cols / 2 + (Math.random() - 0.5) * cols * 0.3);
      for (let y = rows - 1; y > 1; y--) {
        if (heat[y * cols + x] < 0.25) {
          heat[(y - 1) * cols + x] = 0.45 + Math.random() * 0.25;
          break;
        }
      }
    }
  }

  /* Render ----------------------------------------------------------------- */
  function draw() {
    ctx.drawImage(bg, 0, 0);

    ctx.globalCompositeOperation = "lighter";
    const half = glowSize / 2 - cell / 2;
    for (let i = 0; i < disp.length; i++) {
      const h = disp[i];
      if (h <= cfg.glowFrom || covered[i]) continue;
      ctx.globalAlpha = Math.min(1, (h - cfg.glowFrom) / (1 - cfg.glowFrom));
      const x = i % cols;
      const y = (i / cols) | 0;
      ctx.drawImage(glow, ox + x * pitch - half, oy + y * pitch - half);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    if (!cfg.quantize) {
      for (let i = 0; i < disp.length; i++) {
        if (covered[i]) continue;
        const k = shade(disp[i]);
        if (k === 0) continue;
        ctx.drawImage(sprites[k], ox + (i % cols) * pitch, oy + ((i / cols) | 0) * pitch);
      }
      return;
    }

    // Quantized: only the five GitHub levels are drawn; a changing cell briefly crossfades between two.
    for (let i = 0; i < disp.length; i++) {
      if (covered[i]) continue;
      const l = level[i];
      const f = fade[i];
      if (l === 0 && (f >= 1 || prevLevel[i] === 0)) continue;
      const px = ox + (i % cols) * pitch;
      const py = oy + ((i / cols) | 0) * pitch;
      if (f < 1) {
        if (prevLevel[i]) ctx.drawImage(sprites[prevLevel[i] * STEPS], px, py);
        ctx.globalAlpha = f;
        ctx.drawImage(sprites[l * STEPS], px, py);
        ctx.globalAlpha = 1;
      } else {
        ctx.drawImage(sprites[l * STEPS], px, py);
      }
    }
  }

  // Map heat onto a shade index along the L0..L4 ramp.
  function shade(h) {
    if (h <= ANCHORS[0]) return 0;
    if (h >= ANCHORS[4]) return 4 * STEPS;
    let l = 0;
    while (h > ANCHORS[l + 1]) l++;
    return Math.round((l + (h - ANCHORS[l]) / (ANCHORS[l + 1] - ANCHORS[l])) * STEPS);
  }

  function quantize(h) {
    let l = 0;
    while (l < 4 && h >= THRESHOLDS[l]) l++;
    return l;
  }

  function updateLevels(dt) {
    const df = (dt * 1000) / (reducedMotion ? FADE_MS * 3 : FADE_MS);
    for (let i = 0; i < disp.length; i++) {
      const l = quantize(disp[i]);
      if (l !== level[i]) {
        prevLevel[i] = fade[i] < 0.5 ? prevLevel[i] : level[i];
        level[i] = l;
        fade[i] = 0;
      } else if (fade[i] < 1) {
        fade[i] = Math.min(1, fade[i] + df);
      }
    }
  }

  let last = performance.now();

  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    updateBurnout();
    if (videoMode || document.hidden) {
      requestAnimationFrame(frame);
      return;
    }

    acc += dt;
    let steps = 0;
    const step = 1 / tickHz();
    while (acc >= step && steps++ < 4) {
      tick();
      acc -= step;
    }
    if (steps > 4) acc = 0;

    // Render every frame from heat interpolated between the last two simulation steps,
    // so slow tick rates still move smoothly instead of stepping.
    const t = Math.min(1, acc / step);
    const a = 1 - Math.exp(-dt * ease());
    for (let i = 0; i < disp.length; i++) {
      const target = prevHeat[i] + (heat[i] - prevHeat[i]) * t;
      disp[i] += (target - disp[i]) * a;
    }
    if (cfg.quantize) updateLevels(dt);

    draw();
    requestAnimationFrame(frame);
  }

  // Warm up so the first painted frame already shows a full fire.
  function rebuild() {
    layout();
    for (let i = 0; i < rows * 2; i++) tick();
    disp.set(heat.subarray(0, disp.length));
    for (let i = 0; i < disp.length; i++) level[i] = quantize(disp[i]);
    acc = 0;
  }
  rebuild();
  requestAnimationFrame(frame);

  let resizeTimer;
  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(rebuild, 100);
  });

  // rAF pauses in hidden tabs; reset the clock so the simulation doesn't jump on return.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) pauseVideo();
    else if (videoMode) playVideo();
    if (!document.hidden) {
      last = performance.now();
      acc = 0;
      requestWakeLock();
    }
  });

  /* Fireside video --------------------------------------------------------- */
  function showPlaybackNotice(message, canPlay = false) {
    playbackStatus.textContent = message;
    playButton.hidden = !canPlay;
    playbackNotice.hidden = false;
  }

  // Looping: only the first LOOP_END seconds are used, because the file has hard
  // edits at ~4.07 s and ~8.10 s. Two copies of the video take turns: over the
  // last `loopBlend` seconds before LOOP_END, the other copy plays from 0 and is
  // blended in on a canvas, so the restart has no visible jump.
  // The cropped overlay copies the right part of the visible frames onto a canvas,
  // so it stays in sync. It plays along on every third loop (1, 4, 7, …) and holds
  // the last frame it drew in between, blending the same way at the seam.
  const LOOP_END = 4.0; // media seconds
  // Finish one frame early so a late animation frame can't overshoot LOOP_END.
  const FADE_END = LOOP_END - 1 / 30;
  const OVERLAY_START = 0.6;
  const OVERLAY_EVERY = 3;
  const overlayCtx = overlay.getContext("2d");
  const blendCanvas = document.getElementById("fireside-blend");
  const blendCtx = blendCanvas.getContext("2d");
  const held = document.createElement("canvas");
  const heldCtx = held.getContext("2d");
  let loop = 1;
  let active = 0; // index into `videos` of the copy playing the current loop
  let fading = false;
  let ticking = false;
  let fadeDuration = 0;
  const overlayActive = (n) => (n - 1) % OVERLAY_EVERY === 0;
  const blendSeconds = () => Math.max(0.05, cfg.loopBlend) * PLAYBACK_RATE; // media time

  function rewindStandby() {
    const standby = videos[1 - active];
    if (standby.readyState >= 1 && standby.currentTime !== 0) standby.currentTime = 0;
  }

  function drawOverlay(source, alpha = 1) {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || source.readyState < 2) return;
    const sx = Math.round(w * OVERLAY_START);
    if (overlay.width !== w - sx || overlay.height !== h) {
      overlay.width = held.width = w - sx;
      overlay.height = held.height = h;
    }
    overlayCtx.globalAlpha = alpha;
    if (source === held) overlayCtx.drawImage(held, 0, 0);
    else overlayCtx.drawImage(source, sx, 0, w - sx, h, 0, 0, w - sx, h);
    overlayCtx.globalAlpha = 1;
  }

  function drawBlend(cur, next, p) {
    const w = Math.min(video.videoWidth, Math.round(blendCanvas.clientWidth * devicePixelRatio));
    const h = Math.round((w * video.videoHeight) / video.videoWidth);
    if (!w || !h) return;
    if (blendCanvas.width !== w || blendCanvas.height !== h) {
      blendCanvas.width = w;
      blendCanvas.height = h;
    }
    if (cur.readyState >= 2) blendCtx.drawImage(cur, 0, 0, w, h);
    if (next && p > 0 && next.readyState >= 2) {
      blendCtx.globalAlpha = p;
      blendCtx.drawImage(next, 0, 0, w, h);
      blendCtx.globalAlpha = 1;
    }
  }

  function finishFade() {
    videos[active].pause();
    active = 1 - active;
    fading = false;
    rewindStandby();
  }

  function videoTick() {
    const cur = videos[active], next = videos[1 - active];
    if (!videoMode || cur.paused) {
      ticking = false;
      return;
    }
    const blend = blendSeconds();
    if (!fading && cur.currentTime >= FADE_END - blend && !next.seeking && next.readyState >= 2) {
      fading = true;
      loop++;
      fadeDuration = Math.max(0.01, FADE_END - cur.currentTime);
      if (overlay.width) heldCtx.drawImage(overlay, 0, 0);
      next.playbackRate = PLAYBACK_RATE;
      next.play().catch(() => {});
    }
    if (fading) {
      // Follow the incoming copy's clock, so the fade starts when its first frame shows.
      const p = Math.min(1, next.currentTime / fadeDuration);
      drawBlend(cur, next, p);
      const was = overlayActive(loop - 1), now = overlayActive(loop);
      if (was || now) {
        drawOverlay(was ? cur : held);
        if (now) drawOverlay(next, p);
      }
      if (p >= 1 || cur.currentTime >= FADE_END) finishFade();
    } else {
      drawBlend(cur);
      if (overlayActive(loop)) drawOverlay(cur);
    }
    requestAnimationFrame(videoTick);
  }

  function startTicking() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(videoTick);
  }
  video.addEventListener("play", startTicking);
  videos[1].addEventListener("play", startTicking);

  function pauseVideo() {
    playbackAttempt++;
    videos.forEach((v) => v.pause());
  }

  async function playVideo() {
    if (!videoMode || document.hidden) return;
    const attempt = ++playbackAttempt;
    playbackNotice.hidden = true;
    if (!video.hasAttribute("src")) {
      videos.forEach((v) => { v.src = v.dataset.src; v.preload = "auto"; });
    }
    videos.forEach((v) => { v.playbackRate = PLAYBACK_RATE; });
    try {
      await videos[active].play();
      if (fading) videos[1 - active].play().catch(() => {});
      if (attempt === playbackAttempt) playbackNotice.hidden = true;
    } catch (error) {
      if (attempt !== playbackAttempt) return;
      if (error.name === "NotAllowedError") {
        showPlaybackNotice("Playback is paused by your browser.", true);
      } else {
        showPlaybackNotice("The video could not play. Try reloading the page.");
        console.error("Fireside video playback failed:", error);
      }
    }
  }

  modeToggle.addEventListener("click", () => {
    videoMode = !videoMode;
    fireside.hidden = !videoMode;
    canvas.hidden = videoMode;
    modeToggle.setAttribute("aria-pressed", String(videoMode));
    modeToggle.title = videoMode ? "Return to fireplace" : "Fireside video mode";
    last = performance.now();
    acc = 0;
    if (videoMode) {
      setSettings(false);
      playVideo();
    } else {
      pauseVideo();
    }
    wake();
  });
  playButton.addEventListener("click", playVideo);
  // Loading a source resets playbackRate, so reapply it whenever playback (re)starts.
  for (const v of videos) {
    ["loadedmetadata", "play"].forEach((type) => v.addEventListener(type, () => {
      v.playbackRate = PLAYBACK_RATE;
    }));
    v.addEventListener("error", () => {
      showPlaybackNotice("The video could not load. Check your connection and reload the page.");
      console.error("Fireside video media error:", v.error);
    });
  }

  /* Controls --------------------------------------------------------------- */
  const btn = document.getElementById("fullscreen");
  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.().catch(() => {});
    requestWakeLock();
  }
  btn.addEventListener("click", toggleFullscreen);
  addEventListener("keydown", (e) => {
    if ((e.key === "f" || e.key === "F") && !e.metaKey && !e.ctrlKey && !e.altKey) toggleFullscreen();
  });

  /* Settings overlay ------------------------------------------------------- */
  const panel = document.getElementById("settings");
  const gear = document.getElementById("settings-toggle");
  const list = document.getElementById("settings-list");
  const fmt = (p, v) => (p.pct ? `${Math.round(v * 100)}%` : `${+v.toFixed(2)}${p.unit || ""}`);
  const inputs = {};
  let saveTimer, geoTimer;

  // Log sliders run 0..1000 and map exponentially, so the slow end is easy to adjust.
  const toSlider = (p, v) => (p.log ? Math.round((Math.log(v / p.min) / Math.log(p.max / p.min)) * 1000) : v);
  const fromSlider = (p, v) => (p.log ? +(p.min * Math.pow(p.max / p.min, v / 1000)).toFixed(2) : +v);

  for (const p of PARAMS) {
    const row = document.createElement("label");
    if (p.type === "bool") {
      row.className = "setting setting-bool";
      row.innerHTML = `<input type="checkbox"><span class="setting-name"></span>`;
      row.querySelector(".setting-name").textContent = p.label;
      const input = row.querySelector("input");
      input.checked = !!cfg[p.key];
      input.addEventListener("change", () => { cfg[p.key] = input.checked ? 1 : 0; applyChange(p); });
      inputs[p.key] = { input };
      list.appendChild(row);
      continue;
    }
    row.className = "setting";
    row.innerHTML = `<span class="setting-name"></span><output></output><input type="range">`;
    row.querySelector(".setting-name").textContent = p.label;
    const input = row.querySelector("input");
    const out = row.querySelector("output");
    Object.assign(input, p.log ? { min: 0, max: 1000, step: 1 } : { min: p.min, max: p.max, step: p.step });
    input.value = toSlider(p, cfg[p.key]);
    out.textContent = fmt(p, cfg[p.key]);
    input.addEventListener("input", () => {
      cfg[p.key] = fromSlider(p, input.value);
      out.textContent = fmt(p, cfg[p.key]);
      applyChange(p);
    });
    inputs[p.key] = { input, out };
    list.appendChild(row);
  }

  function syncInputs() {
    for (const p of PARAMS) {
      const { input, out } = inputs[p.key];
      if (p.type === "bool") input.checked = !!cfg[p.key];
      else { input.value = toSlider(p, cfg[p.key]); out.textContent = fmt(p, cfg[p.key]); }
    }
  }

  function applyAll(values) {
    for (const p of PARAMS) {
      const v = values[p.key];
      cfg[p.key] = typeof v === "number" ? Math.min(p.max, Math.max(p.min, v)) : p.def;
    }
    syncInputs();
    overlay.style.opacity = cfg.overlayOpacity;
    saveCfg();
    rebuild();
  }

  function saveCfg() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg)); } catch { /* storage unavailable */ }
  }

  function applyChange(p) {
    if (p.geometry) {
      clearTimeout(geoTimer);
      geoTimer = setTimeout(rebuild, 30);
    } else if (p.key === "glow") {
      buildGlow();
    } else if (p.key === "overlayOpacity") {
      overlay.style.opacity = cfg.overlayOpacity;
    }
    if (p.key === "quantize") for (let i = 0; i < disp.length; i++) { level[i] = quantize(disp[i]); fade[i] = 1; }
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveCfg, 200);
  }

  document.getElementById("settings-reset").addEventListener("click", () => applyAll(defaults));

  /* Presets ---------------------------------------------------------------- */
  const presetSelect = document.getElementById("preset-select");
  const presetName = document.getElementById("preset-name");
  let presets = {};
  try { presets = JSON.parse(localStorage.getItem(PRESETS_KEY) || "{}") || {}; } catch { presets = {}; }
  const storePresets = () => { try { localStorage.setItem(PRESETS_KEY, JSON.stringify(presets)); } catch { /* storage unavailable */ } };

  function renderPresets(selected = "") {
    presetSelect.textContent = "";
    const names = Object.keys(presets).sort((a, b) => a.localeCompare(b));
    presetSelect.add(new Option(names.length ? "Saved presets…" : "No saved presets", ""));
    for (const n of names) presetSelect.add(new Option(n, n));
    presetSelect.value = selected;
    presetSelect.disabled = !names.length;
    document.getElementById("preset-delete").disabled = !selected;
  }
  renderPresets();

  presetSelect.addEventListener("change", () => {
    const n = presetSelect.value;
    if (n && presets[n]) { applyAll(presets[n]); presetName.value = n; }
    document.getElementById("preset-delete").disabled = !n;
  });
  document.getElementById("preset-save").addEventListener("click", (e) => {
    e.preventDefault();
    const n = presetName.value.trim() || presetSelect.value || `Preset ${Object.keys(presets).length + 1}`;
    presets[n] = { ...cfg };
    storePresets();
    renderPresets(n);
    presetName.value = n;
  });
  presetName.addEventListener("keydown", (e) => {
    e.stopPropagation(); // let typing S/F into the name field not trigger shortcuts
    if (e.key === "Enter") document.getElementById("preset-save").click();
    if (e.key === "Escape") presetName.blur();
  });
  document.getElementById("preset-delete").addEventListener("click", () => {
    const n = presetSelect.value;
    if (!n) return;
    delete presets[n];
    storePresets();
    renderPresets();
  });

  /* Burn-out timer ---------------------------------------------------------- */
  // Wall-clock based: the fire keeps dying while the tab is hidden or the video plays.
  const TIMER_KEY = "github-fireplace.timer.v1";
  const RELIGHT_MS = 2000;
  const timerMinutes = document.getElementById("timer-minutes");
  const timerToggle = document.getElementById("timer-toggle");
  const timerLeft = document.getElementById("timer-left");
  const timerBar = document.getElementById("timer-bar");
  const timerRow = timerToggle.closest(".timer");
  let burn = null; // { endsAt, duration, from }
  let relight = null; // { start, from }
  let timerState = "";
  try {
    const m = +JSON.parse(localStorage.getItem(TIMER_KEY) || "{}").minutes;
    if (m >= 1 && m <= 240) timerMinutes.value = m;
  } catch { /* ignore corrupt storage */ }

  const clock = (ms) => {
    const s = Math.ceil(ms / 1000);
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };

  function renderTimer(state) {
    if (state !== timerState) {
      timerState = state;
      timerRow.dataset.state = state;
      timerToggle.textContent = { idle: "Start", running: "Cancel", out: "Relight" }[state];
      timerMinutes.hidden = state !== "idle";
      timerMinutes.nextElementSibling.hidden = state !== "idle";
      timerLeft.hidden = state === "idle";
      if (state === "out") timerLeft.textContent = "Burned out";
    }
    if (state === "running") {
      const left = Math.max(0, burn.endsAt - Date.now());
      const text = clock(left);
      if (timerLeft.textContent !== text) timerLeft.textContent = text;
      timerBar.style.transform = `scaleX(${fireScale})`;
    }
  }

  function updateBurnout() {
    const now = Date.now();
    if (burn) {
      fireScale = burn.from * Math.max(0, (burn.endsAt - now) / burn.duration);
      if (fireScale <= 0) {
        burn = null;
        renderTimer("out");
      } else {
        renderTimer("running");
      }
    } else if (relight) {
      const p = Math.min(1, (now - relight.start) / RELIGHT_MS);
      fireScale = relight.from + (1 - relight.from) * (1 - Math.pow(1 - p, 3));
      if (p >= 1) relight = null;
    }
  }

  function startBurnout() {
    const minutes = Math.min(240, Math.max(1, Math.round(+timerMinutes.value) || 30));
    timerMinutes.value = minutes;
    try { localStorage.setItem(TIMER_KEY, JSON.stringify({ minutes })); } catch { /* storage unavailable */ }
    const duration = minutes * 60000;
    relight = null;
    burn = { endsAt: Date.now() + duration, duration, from: fireScale };
    renderTimer("running");
  }

  function relightFire() {
    burn = null;
    relight = { start: Date.now(), from: fireScale };
    renderTimer("idle");
  }

  timerToggle.addEventListener("click", () => (timerState === "idle" ? startBurnout() : relightFire()));
  timerMinutes.addEventListener("keydown", (e) => {
    e.stopPropagation(); // keep S/F shortcuts out of the minutes field
    if (e.key === "Enter") startBurnout();
    if (e.key === "Escape") timerMinutes.blur();
  });
  renderTimer("idle");

  /* Free-floating, draggable panel ----------------------------------------- */
  const head = panel.querySelector(".settings-head");
  function placePanel(x, y) {
    const r = panel.getBoundingClientRect();
    const px = Math.min(Math.max(8, x), innerWidth - r.width - 8);
    const py = Math.min(Math.max(8, y), innerHeight - Math.min(r.height, 120) - 8);
    Object.assign(panel.style, { left: `${px}px`, top: `${py}px`, right: "auto", bottom: "auto" });
    return [px, py];
  }
  let panelPos = null;
  try { panelPos = JSON.parse(localStorage.getItem(PANEL_POS_KEY) || "null"); } catch { panelPos = null; }
  head.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button")) return;
    const r = panel.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (ev) => { panelPos = placePanel(ev.clientX - dx, ev.clientY - dy); };
    const up = () => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      try { localStorage.setItem(PANEL_POS_KEY, JSON.stringify(panelPos)); } catch { /* storage unavailable */ }
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
  });
  addEventListener("resize", () => { if (!panel.hidden && panelPos) panelPos = placePanel(...panelPos); });

  function setSettings(open) {
    panel.hidden = !open;
    if (open && panelPos) placePanel(...panelPos);
    gear.setAttribute("aria-expanded", String(open));
    document.body.classList.toggle("settings-open", open);
    wake();
  }
  const toggleSettings = () => setSettings(panel.hidden);
  gear.addEventListener("click", (e) => { e.stopPropagation(); toggleSettings(); });
  addEventListener("pointerdown", (e) => {
    if (!panel.hidden && !panel.contains(e.target) && !gear.contains(e.target)) setSettings(false);
  });
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.matches?.("input[type=text], select")) return;
    if (e.key === "Escape" && !panel.hidden) { setSettings(false); gear.focus(); }
    else if (e.key === "s" || e.key === "S") toggleSettings();
  });

  let idleTimer;
  function wake() {
    document.body.classList.remove("idle");
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (panel.hidden) document.body.classList.add("idle");
    }, 3000);
  }
  ["mousemove", "pointerdown", "keydown", "touchstart"].forEach((ev) => addEventListener(ev, wake, { passive: true }));
  wake();

  /* Keep the display awake during the event ------------------------------- */
  let wakeLock = null;
  async function requestWakeLock() {
    if (!("wakeLock" in navigator) || wakeLock || document.hidden) return;
    try {
      wakeLock = await navigator.wakeLock.request("screen");
      wakeLock.addEventListener("release", () => { wakeLock = null; });
    } catch { /* needs a user gesture in some browsers; retried on interaction */ }
  }
  requestWakeLock();
  addEventListener("pointerdown", requestWakeLock);
})();
