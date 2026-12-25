import {
  getBerlinDateInfo,
  getDailyChallenge,
  mulberry32,
  pickOptions,
  seededShuffle,
} from './daily.js';
import { loadWorldGeoJson, renderSilhouette } from './silhouette.js';

const STORAGE_KEY = 'flagquiz_v1';
const CONTINENTS = ['Alle', 'Europa', 'Asien', 'Afrika', 'Nordamerika', 'Südamerika', 'Ozeanien'];
const MODE_META = {
  flag: { title: 'Klassik', sub: 'Flagge → Land' },
  reverse: { title: 'Reverse', sub: 'Land → Flagge' },
  silhouette: { title: 'Umrisse', sub: 'Form → Land' },
  zoom: { title: 'Zoom', sub: 'Ausschnitt → Land' },
};
const FORMAT_META = {
  normal: 'Normal (10)',
  sudden1: 'Sudden Death (1)',
  sudden3: '3 Leben',
  time: 'Time Attack (60s)',
};

const HIT_LINES = [
  'Sitzt wie angegossen.',
  'Geografie-Lehrer nickt anerkennend.',
  'Sauber abgeräumt.',
  'Kein Wackler.',
  'Reine Routine.',
  'Atlas im Kopf installiert.',
];
const MISS_LINES = [
  'Knapp daneben – also komplett vorbei.',
  'Der Atlas schüttelt leise den Kopf.',
  'Passiert den Besten. Heute eben dir.',
  'Fast… also geografisch gesehen.',
  'Merken, abhaken, weitermachen.',
  'Plot Twist: war das andere.',
];
const STREAK_LINES = {
  5: '5er-Serie! Warmgelaufen.',
  10: '10er-Serie! Kompass-Legende.',
};

const appEl = document.getElementById('app');
const confettiEl = document.getElementById('confetti-layer');
const toastEl = document.getElementById('toast');

let countries = [];
let countryByCode = new Map();
let worldMap = new Map();
let store = loadStore();

const cfg = {
  mode: 'flag',
  format: 'normal',
  difficulty: 'easy',
  filter: 'Alle',
};

let activeSession = null;
let duelState = null;
let dexState = { filter: 'Alle', query: '', selected: null };
let toastTimer = null;

function defaultStore() {
  return {
    highscores: {},
    dex: {},
    daily: { streak: 0, bestStreak: 0, lastDate: '', history: {} },
  };
}

function loadStore() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultStore();
    const parsed = JSON.parse(raw);
    return {
      highscores: parsed.highscores || {},
      dex: parsed.dex || {},
      daily: {
        streak: Number(parsed.daily?.streak || 0),
        bestStreak: Number(parsed.daily?.bestStreak || 0),
        lastDate: String(parsed.daily?.lastDate || ''),
        history: parsed.daily?.history || {},
      },
    };
  } catch {
    return defaultStore();
  }
}

function saveStore() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function flagUrl(code) {
  return `https://flagcdn.com/${String(code || '').toLowerCase()}.svg`;
}

function flagHtml(code, alt, className = 'flag-img', extraAttrs = '') {
  const iso = esc(String(code || '').toUpperCase());
  const safeAlt = esc(alt || iso);
  return `<img class="${esc(className)}" src="${flagUrl(code)}" alt="${safeAlt}" loading="eager" decoding="async" data-iso="${iso}" ${extraAttrs}>`;
}

function bindFlagFallbacks(root = appEl) {
  root.querySelectorAll('img[data-iso]').forEach((img) => {
    const toFallback = () => {
      if (!img.parentElement) return;
      const box = document.createElement('div');
      box.className = 'flag-fallback';
      box.setAttribute('role', 'img');
      const label = img.dataset.hideIso ? '?' : img.dataset.iso;
      box.setAttribute('aria-label', img.dataset.hideIso ? 'Flaggenbild nicht verfügbar' : (img.alt || img.dataset.iso));
      box.innerHTML = `<span>${esc(label)}</span><small>Bild fehlt</small>`;
      img.replaceWith(box);
    };
    if (img.complete && img.naturalWidth === 0) {
      toFallback();
    } else {
      img.addEventListener('error', toFallback, { once: true });
    }
  });
}

function randomItem(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

function fireConfetti(count = 26) {
  const colors = ['#38bdf8', '#22c55e', '#f59e0b', '#f1f5f9', '#fb7185'];
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i++) {
    const el = document.createElement('span');
    el.className = 'confetti-piece';
    el.style.left = `${Math.random() * 100}%`;
    el.style.background = colors[i % colors.length];
    el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 140)}px`);
    el.style.setProperty('--rot', `${Math.round(320 + Math.random() * 520)}deg`);
    el.style.animationDelay = `${(Math.random() * 0.25).toFixed(2)}s`;
    el.style.animationDuration = `${(1.0 + Math.random() * 0.55).toFixed(2)}s`;
    frag.appendChild(el);
    setTimeout(() => el.remove(), 1900);
  }
  confettiEl.appendChild(frag);
}

function recordDex(code, ok) {
  const cur = store.dex[code] || { right: 0, wrong: 0 };
  if (ok) cur.right += 1;
  else cur.wrong += 1;
  store.dex[code] = cur;
  saveStore();
}

function getDexStatus(code) {
  const d = store.dex[code];
  if (!d || d.right === 0) return 'open';
  const total = d.right + d.wrong;
  if ((d.right >= 3 && d.right / total >= 0.75) || (d.right >= 2 && d.wrong === 0)) {
    return 'mastered';
  }
  return 'known';
}

function getMistakeCountries() {
  return countries
    .filter((c) => (store.dex[c.code]?.wrong || 0) > 0)
    .sort((a, b) => {
      const da = store.dex[a.code];
      const db = store.dex[b.code];
      const ra = da.wrong / (da.right + da.wrong);
      const rb = db.wrong / (db.right + db.wrong);
      if (rb !== ra) return rb - ra;
      return db.wrong - da.wrong;
    });
}

function getPool() {
  if (cfg.filter === 'Fehler') return getMistakeCountries();
  if (cfg.filter === 'Alle') return countries;
  return countries.filter((c) => c.continent === cfg.filter);
}

function scoreKey() {
  return `${cfg.mode}:${cfg.format}:${cfg.difficulty}`;
}

function stopTimers() {
  if (activeSession?.tickId) {
    clearInterval(activeSession.tickId);
    activeSession.tickId = null;
  }
  if (activeSession?.nextTimer) {
    clearTimeout(activeSession.nextTimer);
    activeSession.nextTimer = null;
  }
  if (duelState?.roundTimer) {
    clearTimeout(duelState.roundTimer);
    duelState.roundTimer = null;
  }
  if (duelState?.lockTimers) {
    duelState.lockTimers.forEach((t) => clearTimeout(t));
    duelState.lockTimers = [null, null];
  }
}

function computeSummaryLine(correct, total) {
  const pct = total > 0 ? correct / total : 0;
  if (pct === 1) return 'Makellos. Verdächtig gut.';
  if (pct >= 0.8) return 'Starkes Kartenwissen – kaum aus der Ruhe zu bringen.';
  if (pct >= 0.5) return 'Solide Runde. Die Zwillinge kriegen wir auch noch.';
  return 'Die Weltkarte bleibt spannend. Noch eine Runde?';
}

function formatDailyShare(dateStr, entry) {
  const boxes = (entry.results || []).map((ok) => (ok ? '🟩' : '🟥')).join('');
  const streakPart = store.daily.streak > 1 ? ` | Streak: ${store.daily.streak}` : '';
  return `GeoQuiz ${dateStr} | ${entry.score}/${entry.total}${streakPart}\n${boxes}`;
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

function renderHome() {
  stopTimers();
  activeSession = null;
  duelState = null;
  appEl.classList.remove('duel-mode');

  const { dateStr } = getBerlinDateInfo();
  const dailyDone = store.daily.history[dateStr];
  const mistakeCount = getMistakeCountries().length;
  const knownCount = countries.filter((c) => getDexStatus(c.code) !== 'open').length;
  const masteredCount = countries.filter((c) => getDexStatus(c.code) === 'mastered').length;
  const dexPct = countries.length ? Math.round((knownCount / countries.length) * 100) : 0;
  const best = store.highscores[scoreKey()] || 0;

  appEl.innerHTML = `
    <div class="home">
      <header class="home-header">
        <div class="brand">
          <h1>GeoQuiz</h1>
          <p>${countries.length} Länder · Flaggen &amp; Umrisse · stumm</p>
        </div>
        <div class="streak-chip" title="Daily-Streak">Streak ${store.daily.streak}</div>
      </header>

      <section class="card daily-banner ${dailyDone ? 'done' : ''}">
        <div>
          <h2>Daily Challenge · <span style="white-space:nowrap;">${esc(dateStr)}</span></h2>
          <p>${dailyDone ? `Heute erledigt: ${dailyDone.score}/${dailyDone.total}` : '10 gemischte Fragen · einmal pro Tag'}</p>
        </div>
        <button id="btn-daily" class="btn ${dailyDone ? 'btn-secondary' : 'btn-good'} btn-sm" type="button">
          ${dailyDone ? 'Ergebnis' : 'Spielen'}
        </button>
      </section>

      <section class="card">
        <p class="section-label">Modus</p>
        <div class="mode-grid">
          ${Object.entries(MODE_META).map(([id, m]) => `
            <button type="button" class="mode-btn ${cfg.mode === id ? 'active' : ''}" data-mode="${id}">
              <span class="mode-title">${m.title}</span>
              <span class="mode-sub">${m.sub}</span>
            </button>
          `).join('')}
        </div>
      </section>

      <section class="card">
        <div class="split-row">
          <div>
            <p class="section-label">Schwierigkeit</p>
            <div class="chip-row">
              <button type="button" class="chip ${cfg.difficulty === 'easy' ? 'active' : ''}" data-diff="easy">Leicht</button>
              <button type="button" class="chip ${cfg.difficulty === 'hard' ? 'active' : ''}" data-diff="hard">Schwer</button>
            </div>
          </div>
          <div>
            <p class="section-label">Format</p>
            <div class="chip-row">
              <button type="button" class="chip ${cfg.format === 'normal' ? 'active' : ''}" data-format="normal">10</button>
              <button type="button" class="chip ${cfg.format === 'sudden1' ? 'active' : ''}" data-format="sudden1">1 Leben</button>
              <button type="button" class="chip ${cfg.format === 'sudden3' ? 'active' : ''}" data-format="sudden3">3 Leben</button>
              <button type="button" class="chip ${cfg.format === 'time' ? 'active' : ''}" data-format="time">60s</button>
            </div>
          </div>
        </div>
        <p class="section-label" style="margin-top:12px;">Filter</p>
        <div class="chip-row scroll">
          ${CONTINENTS.map((c) => `
            <button type="button" class="chip ${cfg.filter === c ? 'active' : ''}" data-filter="${esc(c)}">${esc(c)}</button>
          `).join('')}
          <button type="button" class="chip warn ${cfg.filter === 'Fehler' ? 'active' : ''}" data-filter="Fehler">
            Deine größten Fehler (${mistakeCount})
          </button>
        </div>
        <div class="meta-line" style="margin-top:10px;">
          <span>Bestwert (${esc(FORMAT_META[cfg.format])})</span>
          <strong>${best} Pkt</strong>
        </div>
      </section>

      <div class="home-actions">
        <button id="btn-start" class="btn btn-primary" type="button">Runde starten</button>
        <div class="quick-links">
          <button id="btn-duel" class="btn btn-secondary" type="button" style="white-space:nowrap;font-size:0.88rem;">1v1-Duell</button>
          <button id="btn-dex" class="btn btn-secondary" type="button" style="white-space:nowrap;font-size:0.88rem;">Flaggen-Dex (${knownCount})</button>
        </div>
      </div>

      <section class="card" style="padding:10px 13px;">
        <div class="meta-line" style="margin:0 0 6px;">
          <span>Dex-Fortschritt</span>
          <span>${dexPct}% · ${masteredCount} gemeistert</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${dexPct}%"></div></div>
      </section>
    </div>
  `;

  appEl.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.mode = btn.dataset.mode;
      renderHome();
    });
  });
  appEl.querySelectorAll('[data-diff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.difficulty = btn.dataset.diff;
      renderHome();
    });
  });
  appEl.querySelectorAll('[data-format]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.format = btn.dataset.format;
      renderHome();
    });
  });
  appEl.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cfg.filter = btn.dataset.filter;
      renderHome();
    });
  });
  document.getElementById('btn-start').addEventListener('click', startStandardQuiz);
  document.getElementById('btn-daily').addEventListener('click', openDaily);
  document.getElementById('btn-duel').addEventListener('click', startDuel);
  document.getElementById('btn-dex').addEventListener('click', renderDex);
}

function makeRand() {
  return mulberry32((Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0);
}

function startStandardQuiz() {
  const pool = getPool();
  if (pool.length === 0) {
    showToast('Noch keine Fehler gespeichert – erst eine Runde spielen.');
    return;
  }

  const rand = makeRand();
  const isNormal = cfg.format === 'normal';
  const isSudden = cfg.format === 'sudden1' || cfg.format === 'sudden3';
  const isTime = cfg.format === 'time';

  activeSession = {
    kind: 'standard',
    mode: cfg.mode,
    format: cfg.format,
    difficulty: cfg.difficulty,
    pool,
    queue: seededShuffle(pool, rand),
    queuePos: 0,
    index: 0,
    total: isNormal ? Math.min(10, Math.max(pool.length, 10)) : Infinity,
    score: 0,
    correctCount: 0,
    wrongCount: 0,
    streak: 0,
    bestStreak: 0,
    lives: cfg.format === 'sudden1' ? 1 : cfg.format === 'sudden3' ? 3 : null,
    maxLives: cfg.format === 'sudden1' ? 1 : cfg.format === 'sudden3' ? 3 : null,
    timeLeftMs: isTime ? 60000 : null,
    paused: false,
    results: [],
    current: null,
    answered: false,
    zoomLevel: 0,
    zoomElapsedMs: 0,
    zoomOrigin: '50% 50%',
    tickId: null,
    nextTimer: null,
    isSudden,
    isTime,
    rand,
    lastTick: performance.now(),
  };

  if (isTime || activeSession.mode === 'zoom') {
    startSessionTicker();
  }
  nextQuestion();
}

function openDaily() {
  const daily = getDailyChallenge(countries, 10);
  const existing = store.daily.history[daily.dateStr];
  if (existing) {
    renderDailyResult(daily.dateStr, existing);
    return;
  }

  activeSession = {
    kind: 'daily',
    dateStr: daily.dateStr,
    dayNumber: daily.dayNumber,
    questions: daily.questions,
    index: 0,
    total: daily.questions.length,
    score: 0,
    correctCount: 0,
    wrongCount: 0,
    streak: 0,
    bestStreak: 0,
    lives: null,
    timeLeftMs: null,
    paused: false,
    results: [],
    current: null,
    answered: false,
    zoomLevel: 0,
    zoomElapsedMs: 0,
    zoomOrigin: '50% 50%',
    tickId: null,
    nextTimer: null,
    rand: makeRand(),
    lastTick: performance.now(),
  };

  startSessionTicker();
  nextQuestion();
}

function startSessionTicker() {
  if (!activeSession || activeSession.tickId) return;
  activeSession.lastTick = performance.now();
  activeSession.tickId = setInterval(() => {
    const s = activeSession;
    if (!s) return;
    const now = performance.now();
    const dt = now - s.lastTick;
    s.lastTick = now;
    if (s.paused) return;

    if (s.isTime && s.timeLeftMs !== null) {
      s.timeLeftMs = Math.max(0, s.timeLeftMs - dt);
      const timerEl = document.getElementById('hud-timer');
      if (timerEl) timerEl.textContent = `${Math.ceil(s.timeLeftMs / 1000)}s`;
      const barEl = document.getElementById('quiz-progress-fill');
      if (barEl) barEl.style.width = `${(s.timeLeftMs / 60000) * 100}%`;
      if (s.timeLeftMs <= 0) {
        finishSession();
        return;
      }
    }

    if (s.current?.mode === 'zoom' && !s.answered) {
      s.zoomElapsedMs += dt;
      updateZoomVisual();
    }
  }, 120);
}

function currentZoomScale(s) {
  // Starts at 4.5x (~22% visible), slowly opens over 10s plus manual reveals
  const progress = Math.min(1, s.zoomElapsedMs / 10000 + s.zoomLevel * 0.25);
  return { scale: 4.5 - 3.5 * progress, progress };
}

function currentZoomPoints(s) {
  const { progress } = currentZoomScale(s);
  return Math.max(20, Math.round(100 - progress * 80));
}

function updateZoomVisual() {
  const s = activeSession;
  if (!s) return;
  const img = document.getElementById('zoom-flag-img');
  const pts = document.getElementById('zoom-points');
  const { scale } = currentZoomScale(s);
  if (img) img.style.transform = `scale(${scale.toFixed(2)})`;
  if (pts) pts.textContent = `${currentZoomPoints(s)} Pkt`;
}

function drawNextCountry(s) {
  if (s.queuePos >= s.queue.length) {
    s.queue = seededShuffle(s.pool, s.rand);
    s.queuePos = 0;
  }
  return s.queue[s.queuePos++];
}

function nextQuestion() {
  const s = activeSession;
  if (!s) return;

  if (s.kind === 'daily') {
    if (s.index >= s.questions.length) {
      finishSession();
      return;
    }
    const q = s.questions[s.index];
    s.current = { country: q.country, mode: q.mode, options: q.options };
  } else {
    if (s.format === 'normal' && s.index >= s.total) {
      finishSession();
      return;
    }
    const target = drawNextCountry(s);
    const optionPool = s.pool.length >= 4 ? s.pool : countries;
    const hardMode = s.difficulty === 'hard';
    s.current = {
      country: target,
      mode: s.mode,
      options: pickOptions(target, optionPool, s.rand, 4, hardMode),
    };
  }

  s.answered = false;
  s.paused = false;
  s.zoomLevel = 0;
  s.zoomElapsedMs = 0;
  s.lastTick = performance.now();
  const ox = 25 + Math.floor(Math.random() * 50);
  const oy = 25 + Math.floor(Math.random() * 50);
  s.zoomOrigin = `${ox}% ${oy}%`;

  renderQuestion();
}

function renderQuestion(feedbackText = '', feedbackKind = '') {
  const s = activeSession;
  const q = s.current;
  const isDaily = s.kind === 'daily';
  const comboMult = s.isTime ? Math.min(5, 1 + Math.floor(s.streak / 3)) : 1;

  let progressPct = 0;
  if (s.isTime && s.timeLeftMs !== null) {
    progressPct = (s.timeLeftMs / 60000) * 100;
  } else if (Number.isFinite(s.total)) {
    progressPct = (s.index / s.total) * 100;
  } else {
    progressPct = Math.min(100, s.streak * 10);
  }

  const labelText = isDaily
    ? `Daily ${s.index + 1}/${s.total}`
    : Number.isFinite(s.total)
      ? `${s.index + 1}/${s.total}`
      : `Serie ${s.streak}`;

  const promptHtml = (() => {
    if (q.mode === 'reverse') {
      return `
        <span class="prompt-kicker">Finde die passende Flagge</span>
        <div class="prompt-country-name">${esc(q.country.name)}</div>
      `;
    }
    if (q.mode === 'silhouette') {
      return `
        <span class="prompt-kicker">Welches Land hat diesen Umriss?</span>
        <div class="silhouette-stage">
          ${renderSilhouette(q.country.code, worldMap, { label: 'Länderumriss' })}
        </div>
      `;
    }
    if (q.mode === 'zoom') {
      const { scale } = currentZoomScale(s);
      return `
        <span class="prompt-kicker">Flaggen-Ausschnitt</span>
        <div class="flag-frame">
          ${flagHtml(
            q.country.code,
            'Gezoomte Flagge',
            'flag-img zoomed',
            `id="zoom-flag-img" data-hide-iso="1" style="transform-origin:${s.zoomOrigin};transform:scale(${s.answered ? 1 : scale.toFixed(2)});"`
          )}
        </div>
        <div class="zoom-bar">
          <span id="zoom-points" class="zoom-points">${currentZoomPoints(s)} Pkt</span>
          <button id="btn-zoom-more" class="btn btn-secondary btn-sm" type="button" ${s.answered ? 'disabled' : ''}>Mehr zeigen</button>
        </div>
      `;
    }
    return `
      <span class="prompt-kicker">Welches Land ist das?</span>
      <div class="flag-frame">
        ${flagHtml(q.country.code, 'Flagge erraten', 'flag-img', 'data-hide-iso="1"')}
      </div>
    `;
  })();

  const optionsHtml = q.mode === 'reverse'
    ? `<div class="options-flags">
        ${q.options.map((opt) => `
          <button type="button" class="flag-option-btn" data-opt="${esc(opt.code)}" aria-label="${esc(opt.name)}">
            ${flagHtml(opt.code, opt.name)}
          </button>
        `).join('')}
      </div>`
    : `<div class="options-list">
        ${q.options.map((opt) => `
          <button type="button" class="option-btn" data-opt="${esc(opt.code)}">
            <span>${esc(opt.name)}</span>
          </button>
        `).join('')}
      </div>`;

  appEl.innerHTML = `
    <div class="quiz-view">
      <div class="topbar">
        <button id="btn-quit" class="icon-btn" type="button" aria-label="Zurück">←</button>
        <div class="hud">
          <span class="hud-pill">${esc(labelText)}</span>
          ${s.lives !== null ? `<span class="hud-pill bad">♥ ${s.lives}</span>` : ''}
          ${s.isTime ? `<span id="hud-timer" class="hud-pill gold">${Math.ceil(s.timeLeftMs / 1000)}s</span>` : ''}
          ${s.isTime ? `<span class="hud-pill good">x${comboMult}</span>` : ''}
          <span class="hud-pill gold">${s.score} Pkt</span>
        </div>
      </div>

      <div class="quiz-progress ${s.isTime && s.timeLeftMs < 12000 ? 'danger' : ''}">
        <div id="quiz-progress-fill" style="width:${progressPct}%"></div>
      </div>

      <section id="prompt-card" class="card prompt-card">
        ${promptHtml}
      </section>

      <div id="feedback-line" class="feedback-line ${esc(feedbackKind)}">${esc(feedbackText)}</div>

      ${optionsHtml}
    </div>
  `;

  bindFlagFallbacks(appEl);

  document.getElementById('btn-quit').addEventListener('click', renderHome);
  const zoomBtn = document.getElementById('btn-zoom-more');
  if (zoomBtn) {
    zoomBtn.addEventListener('click', () => {
      if (!activeSession || activeSession.answered) return;
      activeSession.zoomLevel += 1;
      updateZoomVisual();
      if (currentZoomScale(activeSession).scale <= 1.05) {
        zoomBtn.disabled = true;
      }
    });
  }

  appEl.querySelectorAll('[data-opt]').forEach((btn) => {
    btn.addEventListener('click', () => handleAnswer(btn.dataset.opt, btn));
  });
}

function handleAnswer(chosenCode, btnEl) {
  const s = activeSession;
  if (!s || s.answered) return;
  s.answered = true;

  const q = s.current;
  const isRight = chosenCode === q.country.code;
  const chosenCountry = countryByCode.get(chosenCode);

  appEl.querySelectorAll('[data-opt]').forEach((el) => {
    el.disabled = true;
    if (el.dataset.opt === q.country.code) el.classList.add('correct');
    else if (el.dataset.opt === chosenCode && !isRight) el.classList.add('wrong');
  });

  if (q.mode === 'zoom') {
    const img = document.getElementById('zoom-flag-img');
    if (img) img.style.transform = 'scale(1)';
  }

  recordDex(q.country.code, isRight);
  s.results.push(isRight);
  s.index += 1;

  const promptCard = document.getElementById('prompt-card');
  const fb = document.getElementById('feedback-line');

  if (isRight) {
    s.correctCount += 1;
    s.streak += 1;
    s.bestStreak = Math.max(s.bestStreak, s.streak);
    const basePts = q.mode === 'zoom' ? currentZoomPoints(s) : 10;
    const mult = s.isTime ? Math.min(5, 1 + Math.floor((s.streak - 1) / 3)) : 1;
    s.score += s.kind === 'daily' ? 1 : basePts * mult;

    const streakMsg = STREAK_LINES[s.streak];
    if (fb) {
      fb.className = 'feedback-line good';
      fb.textContent = streakMsg || `${randomItem(HIT_LINES)} (${q.country.capital})`;
    }
    if (promptCard && (s.streak % 5 === 0 || s.streak >= 3)) {
      promptCard.classList.add('pulse-good');
    }
    if (s.streak === 5 || s.streak === 10 || (s.streak > 10 && s.streak % 10 === 0)) {
      fireConfetti(30);
    }

    s.nextTimer = setTimeout(() => {
      if (!activeSession) return;
      nextQuestion();
    }, 680);
  } else {
    s.wrongCount += 1;
    s.streak = 0;
    if (s.lives !== null) s.lives -= 1;
    if (promptCard) promptCard.classList.add('shake');
    if (btnEl) btnEl.classList.add('shake');
    if (fb) {
      fb.className = 'feedback-line bad';
      fb.textContent = randomItem(MISS_LINES);
    }

    s.paused = true;
    showErrorOverlay(q, chosenCountry, () => {
      if (!activeSession) return;
      activeSession.paused = false;
      activeSession.lastTick = performance.now();
      if (activeSession.lives !== null && activeSession.lives <= 0) {
        finishSession();
      } else {
        nextQuestion();
      }
    });
  }
}

function showErrorOverlay(q, chosenCountry, onNext) {
  const isSil = q.mode === 'silhouette';
  const media = (country, cls) =>
    isSil
      ? renderSilhouette(country.code, worldMap, { label: country.name, className: `silhouette-svg mini ${cls}` })
      : flagHtml(country.code, country.name);

  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>${esc(randomItem(MISS_LINES))}</h3>
      <div class="compare-grid">
        <div class="compare-box wrong">
          <span class="compare-label">Dein Tipp</span>
          <div class="compare-media">${chosenCountry ? media(chosenCountry, 'compare-wrong') : '–'}</div>
          <span class="compare-name">${esc(chosenCountry?.name || '—')}</span>
        </div>
        <div class="compare-box right">
          <span class="compare-label">Richtig</span>
          <div class="compare-media">${media(q.country, 'compare-right')}</div>
          <span class="compare-name">${esc(q.country.name)}</span>
        </div>
      </div>
      <div class="fact-box">
        <strong>${esc(q.country.capital)}</strong> · ${esc(q.country.continent)}<br>
        ${esc(q.country.fact)}
      </div>
      <button id="btn-overlay-next" class="btn btn-primary" type="button">Weiter</button>
    </div>
  `;
  document.body.appendChild(overlay);
  bindFlagFallbacks(overlay);

  const nextBtn = overlay.querySelector('#btn-overlay-next');
  nextBtn.addEventListener('click', () => {
    overlay.remove();
    onNext();
  });
  nextBtn.focus();
}

function finishSession() {
  const s = activeSession;
  if (!s) return;
  stopTimers();

  if (s.kind === 'daily') {
    const yesterdayInfo = getBerlinDateInfo(new Date(Date.now() - 86400000));
    const entry = {
      score: s.correctCount,
      total: s.total,
      results: s.results,
    };
    store.daily.history[s.dateStr] = entry;
    if (store.daily.lastDate === yesterdayInfo.dateStr) {
      store.daily.streak += 1;
    } else if (store.daily.lastDate !== s.dateStr) {
      store.daily.streak = 1;
    }
    store.daily.bestStreak = Math.max(store.daily.bestStreak, store.daily.streak);
    store.daily.lastDate = s.dateStr;
    saveStore();
    if (s.correctCount >= 8) fireConfetti(32);
    renderDailyResult(s.dateStr, entry);
    return;
  }

  const key = `${s.mode}:${s.format}:${s.difficulty}`;
  const prevBest = store.highscores[key] || 0;
  const isNewBest = s.score > prevBest;
  if (isNewBest) {
    store.highscores[key] = s.score;
    saveStore();
    fireConfetti(32);
  }

  const answeredTotal = s.correctCount + s.wrongCount;
  const pct = answeredTotal ? Math.round((s.correctCount / answeredTotal) * 100) : 0;

  appEl.innerHTML = `
    <div class="summary-view">
      <section class="card summary-hero">
        <p class="section-label">${esc(MODE_META[s.mode].title)} · ${esc(FORMAT_META[s.format])}</p>
        <div class="summary-score">${s.score} Pkt</div>
        <p class="summary-line">${isNewBest ? 'Neuer Rekord! ' : ''}${esc(computeSummaryLine(s.correctCount, answeredTotal))}</p>
      </section>

      <div class="stat-grid">
        <div class="stat-cell"><div class="stat-val">${s.correctCount}/${answeredTotal}</div><div class="stat-lbl">Treffer (${pct}%)</div></div>
        <div class="stat-cell"><div class="stat-val">${s.bestStreak}</div><div class="stat-lbl">Beste Serie</div></div>
        <div class="stat-cell"><div class="stat-val">${Math.max(prevBest, s.score)}</div><div class="stat-lbl">Rekord</div></div>
      </div>

      <button id="btn-again" class="btn btn-primary" type="button">Nochmal</button>
      <button id="btn-home" class="btn btn-secondary" type="button">Zur Übersicht</button>
    </div>
  `;

  document.getElementById('btn-again').addEventListener('click', startStandardQuiz);
  document.getElementById('btn-home').addEventListener('click', renderHome);
}

function renderDailyResult(dateStr, entry) {
  stopTimers();
  activeSession = null;
  appEl.classList.remove('duel-mode');

  const boxes = (entry.results || []).map((ok) => (ok ? '🟩' : '🟥')).join('');
  appEl.innerHTML = `
    <div class="summary-view">
      <section class="card summary-hero">
        <p class="section-label">Daily Challenge · ${esc(dateStr)}</p>
        <div class="summary-score">${entry.score}/${entry.total}</div>
        <p class="summary-line">${esc(computeSummaryLine(entry.score, entry.total))}</p>
        <div class="emoji-grid" aria-label="Ergebnis">${boxes}</div>
      </section>

      <div class="stat-grid">
        <div class="stat-cell"><div class="stat-val">${store.daily.streak}</div><div class="stat-lbl">Streak</div></div>
        <div class="stat-cell"><div class="stat-val">${store.daily.bestStreak}</div><div class="stat-lbl">Bester Streak</div></div>
        <div class="stat-cell"><div class="stat-val">Morgen</div><div class="stat-lbl">Nächste Runde</div></div>
      </div>

      <button id="btn-copy-daily" class="btn btn-good" type="button">Ergebnis kopieren</button>
      <button id="btn-home" class="btn btn-secondary" type="button">Zur Übersicht</button>
    </div>
  `;

  document.getElementById('btn-copy-daily').addEventListener('click', async () => {
    const ok = await copyText(formatDailyShare(dateStr, entry));
    showToast(ok ? 'Ergebnis kopiert!' : 'Kopieren nicht möglich');
  });
  document.getElementById('btn-home').addEventListener('click', renderHome);
}

/* 1v1 local duel */
function startDuel() {
  stopTimers();
  activeSession = null;
  appEl.classList.add('duel-mode');

  const rand = makeRand();
  const pool = countries;
  const targets = seededShuffle(pool, rand).slice(0, 10);
  const questions = targets.map((country) => ({
    country,
    options: pickOptions(country, pool, rand, 4, cfg.difficulty === 'hard'),
  }));

  duelState = {
    questions,
    index: 0,
    scores: [0, 0],
    locked: [false, false],
    roundWinner: null,
    roundTimer: null,
    lockTimers: [null, null],
  };

  renderDuelRound();
}

function renderDuelRound() {
  const d = duelState;
  if (!d) return;
  if (d.index >= d.questions.length) {
    renderDuelResult();
    return;
  }

  const q = d.questions[d.index];
  const halfHtml = (playerIdx, rotated) => `
    <section id="duel-p${playerIdx}" class="duel-half ${rotated ? 'rotated' : ''} ${d.locked[playerIdx] ? 'locked' : ''} ${d.roundWinner === playerIdx ? 'scored' : ''}">
      <div class="duel-head">
        <span>Spieler ${playerIdx + 1}</span>
        <span>${d.scores[playerIdx]} Pkt</span>
      </div>
      ${d.locked[playerIdx] ? '<span class="duel-lock-badge">Gesperrt</span>' : ''}
      <div class="duel-flag-wrap">
        <div class="duel-flag">${flagHtml(q.country.code, 'Duell-Flagge', 'flag-img', 'data-hide-iso="1"')}</div>
      </div>
      <div class="duel-opts">
        ${q.options.map((opt) => `
          <button type="button" class="duel-opt" data-p="${playerIdx}" data-opt="${esc(opt.code)}" ${d.locked[playerIdx] || d.roundWinner !== null ? 'disabled' : ''}>
            ${esc(opt.name)}
          </button>
        `).join('')}
      </div>
    </section>
  `;

  appEl.innerHTML = `
    <div class="duel-shell">
      ${halfHtml(1, true)}
      <div class="duel-center">
        <button id="btn-duel-exit" class="btn btn-secondary btn-sm" style="min-height:28px;padding:0 10px;font-size:0.74rem;" type="button">Ende</button>
        <span>Runde ${d.index + 1}/${d.questions.length}</span>
        <span>${d.scores[1]} : ${d.scores[0]}</span>
      </div>
      ${halfHtml(0, false)}
    </div>
  `;

  bindFlagFallbacks(appEl);
  document.getElementById('btn-duel-exit').addEventListener('click', renderHome);

  appEl.querySelectorAll('.duel-opt').forEach((btn) => {
    btn.addEventListener('click', () => handleDuelTap(Number(btn.dataset.p), btn.dataset.opt, btn));
  });
}

function handleDuelTap(playerIdx, optCode, btnEl) {
  const d = duelState;
  if (!d || d.roundWinner !== null || d.locked[playerIdx]) return;
  const q = d.questions[d.index];

  if (optCode === q.country.code) {
    d.roundWinner = playerIdx;
    d.scores[playerIdx] += 1;
    recordDex(q.country.code, true);
    appEl.querySelectorAll('.duel-opt').forEach((el) => {
      el.disabled = true;
      if (el.dataset.opt === q.country.code) el.classList.add('correct');
    });
    const half = document.getElementById(`duel-p${playerIdx}`);
    if (half) half.classList.add('scored', 'pulse-good');

    d.roundTimer = setTimeout(() => {
      if (!duelState) return;
      d.index += 1;
      d.roundWinner = null;
      d.locked = [false, false];
      d.lockTimers.forEach((t) => clearTimeout(t));
      d.lockTimers = [null, null];
      renderDuelRound();
    }, 850);
  } else {
    d.locked[playerIdx] = true;
    btnEl.classList.add('wrong');
    const half = document.getElementById(`duel-p${playerIdx}`);
    if (half) {
      half.classList.add('locked', 'shake');
      half.querySelectorAll('.duel-opt').forEach((el) => { el.disabled = true; });
      if (!half.querySelector('.duel-lock-badge')) {
        const badge = document.createElement('span');
        badge.className = 'duel-lock-badge';
        badge.textContent = 'Gesperrt';
        half.appendChild(badge);
      }
    }
    d.lockTimers[playerIdx] = setTimeout(() => {
      if (!duelState || duelState.roundWinner !== null) return;
      duelState.locked[playerIdx] = false;
      const curHalf = document.getElementById(`duel-p${playerIdx}`);
      if (curHalf) {
        curHalf.classList.remove('locked', 'shake');
        curHalf.querySelector('.duel-lock-badge')?.remove();
        curHalf.querySelectorAll('.duel-opt').forEach((el) => { el.disabled = false; });
      }
    }, 1500);
  }
}

function renderDuelResult() {
  const d = duelState;
  stopTimers();
  appEl.classList.remove('duel-mode');
  const [p1, p2] = d.scores;
  const title = p1 > p2 ? 'Spieler 1 gewinnt!' : p2 > p1 ? 'Spieler 2 gewinnt!' : 'Unentschieden!';
  if (p1 !== p2) fireConfetti(28);

  appEl.innerHTML = `
    <div class="summary-view">
      <section class="card summary-hero">
        <p class="section-label">1v1-Duell</p>
        <div class="summary-score">${p1} : ${p2}</div>
        <p class="summary-line">${title}</p>
      </section>
      <button id="btn-duel-rematch" class="btn btn-primary" type="button">Revanche</button>
      <button id="btn-home" class="btn btn-secondary" type="button">Zur Übersicht</button>
    </div>
  `;
  document.getElementById('btn-duel-rematch').addEventListener('click', startDuel);
  document.getElementById('btn-home').addEventListener('click', renderHome);
}

/* Flaggen-Dex */
function renderDex() {
  stopTimers();
  appEl.classList.remove('duel-mode');

  const knownCount = countries.filter((c) => getDexStatus(c.code) !== 'open').length;
  const masteredCount = countries.filter((c) => getDexStatus(c.code) === 'mastered').length;
  const pct = countries.length ? Math.round((knownCount / countries.length) * 100) : 0;

  const filters = ['Alle', 'Offen', 'Gemeistert', 'Fehler', ...CONTINENTS.slice(1)];
  const query = dexState.query.trim().toLowerCase();

  const filtered = countries.filter((c) => {
    if (query && !c.name.toLowerCase().includes(query) && !c.capital.toLowerCase().includes(query) && !c.code.includes(query)) {
      return false;
    }
    const st = getDexStatus(c.code);
    if (dexState.filter === 'Offen') return st === 'open';
    if (dexState.filter === 'Gemeistert') return st === 'mastered';
    if (dexState.filter === 'Fehler') return (store.dex[c.code]?.wrong || 0) > 0;
    if (CONTINENTS.slice(1).includes(dexState.filter)) return c.continent === dexState.filter;
    return true;
  });

  appEl.innerHTML = `
    <div class="dex-view">
      <div class="topbar">
        <button id="btn-dex-back" class="icon-btn" type="button" aria-label="Zurück">←</button>
        <div class="hud">
          <span class="hud-pill good">${knownCount}/${countries.length}</span>
          <span class="hud-pill gold">${masteredCount} ★</span>
        </div>
      </div>

      <section class="card" style="padding:11px 13px;">
        <div class="meta-line" style="margin:0 0 6px;">
          <strong>Flaggen-Dex</strong>
          <span>${pct}% entdeckt</span>
        </div>
        <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
      </section>

      <input id="dex-search" class="search-input" type="search" placeholder="Land, Hauptstadt oder ISO suchen…" value="${esc(dexState.query)}">

      <div class="chip-row scroll">
        ${filters.map((f) => `
          <button type="button" class="chip ${dexState.filter === f ? 'active' : ''}" data-dex-filter="${esc(f)}">${esc(f)}</button>
        `).join('')}
      </div>

      <div class="dex-grid">
        ${filtered.map((c) => {
          const st = getDexStatus(c.code);
          const stat = store.dex[c.code] || { right: 0, wrong: 0 };
          return `
            <button type="button" class="dex-tile ${st}" data-dex-code="${esc(c.code)}">
              <div class="dex-thumb">${flagHtml(c.code, c.name)}</div>
              <span class="dex-name">${esc(c.name)}</span>
              <span class="dex-badge">${st === 'mastered' ? 'Gemeistert' : st === 'known' ? `${stat.right}✓ ${stat.wrong}✗` : 'Offen'}</span>
            </button>
          `;
        }).join('')}
      </div>
    </div>
  `;

  bindFlagFallbacks(appEl);
  document.getElementById('btn-dex-back').addEventListener('click', renderHome);
  const search = document.getElementById('dex-search');
  search.addEventListener('input', () => {
    dexState.query = search.value;
    renderDex();
    const nextSearch = document.getElementById('dex-search');
    if (nextSearch) {
      nextSearch.focus();
      nextSearch.setSelectionRange(dexState.query.length, dexState.query.length);
    }
  });
  appEl.querySelectorAll('[data-dex-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      dexState.filter = btn.dataset.dexFilter;
      renderDex();
    });
  });
  appEl.querySelectorAll('[data-dex-code]').forEach((btn) => {
    btn.addEventListener('click', () => openDexModal(btn.dataset.dexCode));
  });
}

function openDexModal(code) {
  const c = countryByCode.get(code);
  if (!c) return;
  const stat = store.dex[code] || { right: 0, wrong: 0 };
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="modal">
      <h3>${esc(c.name)}</h3>
      <div class="compare-grid">
        <div class="compare-box">
          <span class="compare-label" style="color:var(--muted);">Flagge</span>
          <div class="compare-media">${flagHtml(c.code, c.name)}</div>
        </div>
        <div class="compare-box">
          <span class="compare-label" style="color:var(--muted);">Umriss</span>
          <div class="compare-media">${renderSilhouette(c.code, worldMap, { label: c.name, className: 'silhouette-svg mini' })}</div>
        </div>
      </div>
      <div class="fact-box">
        <strong>${esc(c.capital)}</strong> · ${esc(c.continent)} · ISO <code>${esc(c.code.toUpperCase())}</code><br>
        ${esc(c.fact)}
      </div>
      <div class="meta-line">
        <span>Statistik: ${stat.right} richtig · ${stat.wrong} falsch</span>
        <span>Schwierigkeit ${c.difficulty}/3</span>
      </div>
      <button id="btn-dex-close" class="btn btn-primary" type="button">Schließen</button>
    </div>
  `;
  document.body.appendChild(overlay);
  bindFlagFallbacks(overlay);
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) overlay.remove();
  });
  overlay.querySelector('#btn-dex-close').addEventListener('click', () => overlay.remove());
}

async function init() {
  try {
    const [countriesRes, loadedWorld] = await Promise.all([
      fetch('./data/countries.json').then((r) => {
        if (!r.ok) throw new Error(`countries.json (${r.status})`);
        return r.json();
      }),
      loadWorldGeoJson('./data/world.geojson'),
    ]);
    countries = countriesRes;
    countryByCode = new Map(countries.map((c) => [c.code, c]));
    worldMap = loadedWorld;
    renderHome();
  } catch (err) {
    appEl.innerHTML = `
      <div class="boot-screen">
        <h2>Ladefehler</h2>
        <p>${esc(err.message || 'Daten konnten nicht geladen werden.')}</p>
        <button class="btn btn-primary btn-sm" type="button" onclick="location.reload()">Neu laden</button>
      </div>
    `;
  }
}

init();
