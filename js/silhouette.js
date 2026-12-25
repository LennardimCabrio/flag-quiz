export async function loadWorldGeoJson(url = './data/world.geojson') {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GeoJSON konnte nicht geladen werden (${res.status})`);
  const data = await res.json();
  const map = new Map();
  for (const feature of data.features || []) {
    const code = String(feature?.properties?.code || '').toLowerCase();
    if (code && feature.geometry) map.set(code, feature);
  }
  return map;
}

export function hasSilhouette(code, worldMap) {
  const feature = worldMap?.get(String(code || '').toLowerCase());
  const geom = feature?.geometry;
  if (!geom || !Array.isArray(geom.coordinates) || geom.coordinates.length === 0) return false;
  return geom.type === 'Polygon' || geom.type === 'MultiPolygon';
}

function escapeAttr(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function collectPolygons(geometry) {
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}

function shouldShiftAntimeridian(polygons) {
  let minRaw = Infinity;
  let maxRaw = -Infinity;
  let minShift = Infinity;
  let maxShift = -Infinity;

  for (const poly of polygons) {
    for (const ring of poly) {
      for (const [lon] of ring) {
        if (lon < minRaw) minRaw = lon;
        if (lon > maxRaw) maxRaw = lon;
        const s = lon < 0 ? lon + 360 : lon;
        if (s < minShift) minShift = s;
        if (s > maxShift) maxShift = s;
      }
    }
  }
  return maxShift - minShift < maxRaw - minRaw;
}

function fallbackSvg(code, label, className) {
  const iso = escapeAttr(String(code || '??').toUpperCase());
  const aria = escapeAttr(label || `Umriss nicht verfügbar (${iso})`);
  return `<svg class="${escapeAttr(className)} silhouette-fallback" viewBox="0 0 120 120" role="img" aria-label="${aria}" preserveAspectRatio="xMidYMid meet">
    <circle cx="60" cy="60" r="46" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="6 5" opacity="0.45"/>
    <path d="M60 28c-12 0-22 10-22 22 0 16 22 40 22 40s22-24 22-40c0-12-10-22-22-22zm0 30a8 8 0 1 1 0-16 8 8 0 0 1 0 16z" fill="currentColor" opacity="0.32"/>
    <text x="60" y="106" text-anchor="middle" fill="currentColor" font-size="14" font-weight="700" font-family="system-ui,sans-serif" letter-spacing="2" opacity="0.85">${iso}</text>
  </svg>`;
}

export function renderSilhouette(code, worldMap, { label = '', className = 'silhouette-svg' } = {}) {
  const key = String(code || '').toLowerCase();
  const feature = worldMap?.get(key);
  if (!feature?.geometry) return fallbackSvg(key, label, className);

  const polygons = collectPolygons(feature.geometry);
  if (!polygons.length) return fallbackSvg(key, label, className);

  const shiftLon = shouldShiftAntimeridian(polygons);

  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const poly of polygons) {
    for (const ring of poly) {
      for (const [, lat] of ring) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  if (!Number.isFinite(minLat) || !Number.isFinite(maxLat)) {
    return fallbackSvg(key, label, className);
  }

  const midLat = (minLat + maxLat) / 2;
  const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const project = ([lon, lat]) => {
    const lonAdj = shiftLon && lon < 0 ? lon + 360 : lon;
    const x = lonAdj * cosLat;
    const y = -lat;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    return [x, y];
  };

  const parts = [];
  for (const poly of polygons) {
    for (const ring of poly) {
      if (!ring || ring.length < 3) continue;
      let d = '';
      for (let i = 0; i < ring.length; i++) {
        const [x, y] = project(ring[i]);
        d += `${i === 0 ? 'M' : 'L'}${x.toFixed(4)} ${y.toFixed(4)}`;
      }
      parts.push(`${d}Z`);
    }
  }

  if (!parts.length || !Number.isFinite(minX)) {
    return fallbackSvg(key, label, className);
  }

  const w = Math.max(maxX - minX, 1e-4);
  const h = Math.max(maxY - minY, 1e-4);
  const maxDim = Math.max(w, h);
  const pad = maxDim * 0.08;
  const vx = minX - pad;
  const vy = minY - pad;
  const vw = w + pad * 2;
  const vh = h + pad * 2;
  const aria = escapeAttr(label || 'Länderumriss');

  return `<svg class="${escapeAttr(className)}" viewBox="${vx.toFixed(4)} ${vy.toFixed(4)} ${vw.toFixed(4)} ${vh.toFixed(4)}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${aria}">
    <path d="${parts.join('')}" fill-rule="evenodd" vector-effect="non-scaling-stroke"/>
  </svg>`;
}
