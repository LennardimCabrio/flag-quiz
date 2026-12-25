export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededShuffle(array, rand) {
  const copy = [...array];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function getBerlinDateInfo(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  const y = get('year');
  const m = get('month');
  const d = get('day');
  const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const dayNumber = Math.floor(Date.UTC(y, m - 1, d) / 86400000);
  return { dateStr, dayNumber };
}

export function pickOptions(correct, pool, rand, optionCount = 4, hardMode = false) {
  const byCode = new Map(pool.map((c) => [c.code, c]));
  const chosen = [correct];
  const used = new Set([correct.code]);

  const tryAdd = (candidates) => {
    for (const item of seededShuffle(candidates.filter(Boolean), rand)) {
      if (chosen.length >= optionCount) break;
      if (!used.has(item.code)) {
        chosen.push(item);
        used.add(item.code);
      }
    }
  };

  if (hardMode && Array.isArray(correct.lookalikes)) {
    tryAdd(correct.lookalikes.map((code) => byCode.get(code)));
  }
  if (hardMode) {
    tryAdd(pool.filter((c) => c.continent === correct.continent && !used.has(c.code)));
  }
  tryAdd(pool.filter((c) => !used.has(c.code)));

  return seededShuffle(chosen, rand);
}

const DAILY_MODES = ['flag', 'flag', 'flag', 'flag', 'reverse', 'reverse', 'silhouette', 'silhouette', 'zoom', 'zoom'];

export function getDailyChallenge(countries, count = 10, date = new Date()) {
  const { dateStr, dayNumber } = getBerlinDateInfo(date);
  const sorted = [...countries].sort((a, b) => a.code.localeCompare(b.code));
  const daysPerCycle = Math.max(1, Math.floor(sorted.length / count));
  const cycleIndex = Math.floor(dayNumber / daysPerCycle);
  const slotInCycle = ((dayNumber % daysPerCycle) + daysPerCycle) % daysPerCycle;

  const cycleSeed = (Math.imul(cycleIndex, 2654435761) + 12345) >>> 0;
  const targets = seededShuffle(sorted, mulberry32(cycleSeed))
    .slice(slotInCycle * count, slotInCycle * count + count);

  const dayRand = mulberry32((Math.imul(dayNumber, 2246822519) + 99999) >>> 0);
  const modes = seededShuffle(
    Array.from({ length: targets.length }, (_, i) => DAILY_MODES[i % DAILY_MODES.length]),
    dayRand
  );

  const questions = targets.map((country, i) => {
    const qRand = mulberry32((Math.imul(dayNumber, 40503) + i * 7919 + 1337) >>> 0);
    const hardMode = i >= Math.floor(targets.length / 2);
    return {
      country,
      mode: modes[i],
      options: pickOptions(country, sorted, qRand, 4, hardMode),
    };
  });

  return { dateStr, dayNumber, cycleIndex, slotInCycle, daysPerCycle, questions };
}
