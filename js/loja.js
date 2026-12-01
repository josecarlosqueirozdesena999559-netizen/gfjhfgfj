/* ==========================================================================
   GIRO Lojista — Uber-Style Live Map, Online Cyclists & Delivery Lifecycle
   ========================================================================== */

const MAPBOX_TOKEN = (window.GIRO_CONFIG && window.GIRO_CONFIG.mapboxToken) || '';
const STORE_SESSION_KEY = 'giro_store_session_v1';
const ORDERS_STORAGE_KEY = 'giro_store_orders_v1';
const VITRINE_STORAGE_KEY = 'giro_store_vitrine_v1';

const BIKE_PRICING = {
  baseFare: 5.0,
  includedKm: 1.0,
  midLimitKm: 4.0,
  perKmMid: 2.0,
  perKmLong: 2.5
};

const ONLINE_RIDERS_POOL = [
  { name: 'Mateus Silva', initials: 'MS', rating: '4,9', offset: [0.0022, 0.0014] },
  { name: 'Lucas Ferreira', initials: 'LF', rating: '4,8', offset: [-0.0026, -0.0012] },
  { name: 'Pedro Henrique', initials: 'PH', rating: '5,0', offset: [0.0015, -0.0024] }
];

let mapInstance = null;
let mapLoaded = false;
let pickupCoords = [-38.4586, -6.0462];
let dropoffCoords = null;
let pickupMarker = null;
let dropoffMarker = null;
let onlineRiderMarkers = [];
let activeRiderMarker = null;
let routeAnimFrame = null;
let riderMoveFrame = null;
let searchTimeout = null;
let activeRouteMetrics = null;
let selectedPayment = 'Pix';
let currentTrip = null; // { client, address, priceText, kmText, mins, etaClock, payment, code, routeCoords, rider }

document.addEventListener('DOMContentLoaded', () => {
  const sessionRaw = sessionStorage.getItem(STORE_SESSION_KEY);
  if (!sessionRaw) {
    window.location.replace('index.html?login=1');
    return;
  }

  const storeProfile = safeJsonParse(sessionRaw, { storeName: 'Padaria Central' });
  const nameEl = document.getElementById('topStoreName');
  if (nameEl) nameEl.textContent = storeProfile.storeName || 'Sua Loja';

  ensureSeedData();

  if (window.lucide) {
    window.lucide.createIcons();
  }

  initBottomNav();
  initMap3D(storeProfile);
  initUberFlowControls();
  initVitrineControls();
  renderOrders();
  renderVitrine();
});

function safeJsonParse(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function ensureSeedData() {
  if (!localStorage.getItem(ORDERS_STORAGE_KEY)) {
    const seedOrders = [
      {
        code: '#GR-2041',
        client: 'Fernanda Oliveira',
        address: 'Rua Coronel Porto, 140 — Pereiro',
        payment: 'Pix',
        value: 'R$ 5,00',
        distance: '0,8 km',
        status: 'novo'
      },
      {
        code: '#GR-2040',
        client: 'Camila Rodrigues',
        address: 'Rua Cosme Carlos do Nascimento, 88',
        payment: 'Pix',
        value: 'R$ 6,00',
        distance: '1,4 km',
        status: 'entregue'
      }
    ];
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(seedOrders));
  }

  if (!localStorage.getItem(VITRINE_STORAGE_KEY)) {
    const seedVitrine = [
      { id: 'p1', name: 'Pão artesanal fresco', cat: 'Padaria', price: '12,00', active: true },
      { id: 'p2', name: 'Combo café da manhã', cat: 'Combos', price: '24,90', active: true },
      { id: 'p3', name: 'Bolo caseiro de milho', cat: 'Confeitaria', price: '18,00', active: true },
      { id: 'p4', name: 'Suco natural 500 ml', cat: 'Bebidas', price: '9,50', active: true }
    ];
    localStorage.setItem(VITRINE_STORAGE_KEY, JSON.stringify(seedVitrine));
  }
}

/* ==========================================================================
   Bottom Navigation
   ========================================================================== */
function initBottomNav() {
  document.querySelectorAll('[data-app-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.getAttribute('data-app-tab'));
    });
  });

  document.getElementById('lojaLogoutBtn')?.addEventListener('click', () => {
    sessionStorage.removeItem(STORE_SESSION_KEY);
    window.location.href = 'index.html';
  });
}

function switchTab(tabKey) {
  document.querySelectorAll('[data-app-tab]').forEach((b) =>
    b.classList.toggle('is-active', b.getAttribute('data-app-tab') === tabKey)
  );
  document.querySelectorAll('.app-tab-view').forEach((v) =>
    v.classList.toggle('is-active', v.id === `tab-${tabKey}`)
  );
  if (tabKey === 'inicio' && mapInstance) {
    setTimeout(() => mapInstance.resize(), 80);
  }
}

function showSheetStage(stageId) {
  document.querySelectorAll('.sheet-stage').forEach((s) =>
    s.classList.toggle('is-active', s.id === stageId)
  );
}

/* ==========================================================================
   Pricing & Helpers
   ========================================================================== */
function calculateBikeFare(distanceKm) {
  let raw = BIKE_PRICING.baseFare;
  if (distanceKm > BIKE_PRICING.includedKm) {
    const midKm = Math.min(distanceKm, BIKE_PRICING.midLimitKm) - BIKE_PRICING.includedKm;
    const longKm = Math.max(0, distanceKm - BIKE_PRICING.midLimitKm);
    raw += midKm * BIKE_PRICING.perKmMid + longKm * BIKE_PRICING.perKmLong;
  }
  return Math.round(raw * 2) / 2;
}

function formatBRL(v) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatEtaClock(mins) {
  const d = new Date(Date.now() + (mins + 3) * 60 * 1000);
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function estimateKm([lng1, lat1], [lng2, lat2]) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function compassBearing([lng1, lat1], [lng2, lat2]) {
  const r = (d) => (d * Math.PI) / 180;
  const dLng = r(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(r(lat2));
  const x = Math.cos(r(lat1)) * Math.sin(r(lat2)) - Math.sin(r(lat1)) * Math.cos(r(lat2)) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/* ==========================================================================
   Mapbox 3D Map + Live Online Cyclists + Animated Route
   ========================================================================== */
function initMap3D(storeProfile) {
  const mapEl = document.getElementById('lojaRealMap');
  if (!mapEl || typeof mapboxgl === 'undefined' || !MAPBOX_TOKEN) return;

  mapboxgl.accessToken = MAPBOX_TOKEN;
  mapInstance = new mapboxgl.Map({
    container: mapEl,
    style: 'mapbox://styles/mapbox/navigation-night-v1',
    center: pickupCoords,
    zoom: 12.6,
    pitch: 0,
    bearing: 0,
    antialias: true
  });

  mapInstance.on('load', () => {
    mapLoaded = true;

    const layers = mapInstance.getStyle().layers;
    const labelLayerId = layers.find(
      (l) => l.type === 'symbol' && l.layout && l.layout['text-field']
    )?.id;

    mapInstance.addLayer(
      {
        id: 'loja-3d-buildings',
        source: 'composite',
        'source-layer': 'building',
        filter: ['==', 'extrude', 'true'],
        type: 'fill-extrusion',
        minzoom: 13,
        paint: {
          'fill-extrusion-color': '#202938',
          'fill-extrusion-height': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, ['get', 'height']],
          'fill-extrusion-base': ['interpolate', ['linear'], ['zoom'], 13, 0, 14.5, ['get', 'min_height']],
          'fill-extrusion-opacity': 0.82
        }
      },
      labelLayerId
    );

    mapInstance.addSource('loja-route', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });

    mapInstance.addLayer({
      id: 'loja-route-glow',
      type: 'line',
      source: 'loja-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#A8F22A', 'line-width': 13, 'line-opacity': 0.24, 'line-blur': 5 }
    });

    mapInstance.addLayer({
      id: 'loja-route-line',
      type: 'line',
      source: 'loja-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': '#A8F22A', 'line-width': 5, 'line-opacity': 0.86 }
    });

    registerArrowIcon();

    mapInstance.addSource('loja-route-arrows', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });

    mapInstance.addLayer({
      id: 'loja-route-arrows-layer',
      type: 'symbol',
      source: 'loja-route-arrows',
      layout: {
        'icon-image': 'giro-route-arrow',
        'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.46, 13, 0.62, 16, 0.84],
        'icon-rotate': ['get', 'bearing'],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true
      },
      paint: { 'icon-opacity': ['get', 'opacity'] }
    });

    window.addEventListener('resize', () => mapInstance?.resize());
    locateStore(storeProfile);
  });

  document.getElementById('lojaZoomIn')?.addEventListener('click', () => mapInstance.zoomIn({ duration: 300 }));
  document.getElementById('lojaZoomOut')?.addEventListener('click', () => mapInstance.zoomOut({ duration: 300 }));
  document.getElementById('lojaRecenter')?.addEventListener('click', () => {
    mapInstance.flyTo({ center: pickupCoords, zoom: 16.8, pitch: 54, bearing: -16, duration: 900 });
  });
}

function locateStore(storeProfile) {
  const apply = (coords, address) => {
    pickupCoords = coords;
    const addrEl = document.getElementById('storeAddressDisplay');
    if (addrEl) addrEl.textContent = address;
    renderStoreAndOnlineBikes();
    mapInstance?.flyTo({ center: coords, zoom: 16.6, pitch: 54, bearing: -16, speed: 1.05, essential: true });
  };

  if (!navigator.geolocation) {
    apply(pickupCoords, storeProfile?.address || 'Rua São Vicente 298, Pereiro - Ceará');
    return;
  }

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const coords = [pos.coords.longitude, pos.coords.latitude];
      const addr = await reverseGeocode(coords);
      apply(coords, addr);
    },
    () => {
      apply(pickupCoords, storeProfile?.address || 'Rua São Vicente 298, Pereiro - Ceará');
    },
    { enableHighAccuracy: true, timeout: 6500, maximumAge: 60000 }
  );
}

function createBikeBadgeEl(isActive = false) {
  const el = document.createElement('div');
  el.className = `online-bike-marker ${isActive ? 'is-active-rider' : ''}`;
  el.innerHTML = `
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="5.5" cy="17.5" r="3.5"></circle>
      <circle cx="18.5" cy="17.5" r="3.5"></circle>
      <path d="M15 6a1 1 0 1 0 0-2 1 1 0 0 0 0 2zm-3 11.5V14l-3-3 4-3 2 3h2"></path>
    </svg>
  `;
  return el;
}

function createPinEl(isDest = false) {
  const el = document.createElement('div');
  el.className = 'giro-map-marker';
  const svg = isDest
    ? `<svg class="giro-marker-svg giro-marker-dest-svg" viewBox="0 0 28 36" fill="none"><line x1="14" y1="22" x2="14" y2="34" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round"/><circle cx="14" cy="13" r="10" fill="#080A08" stroke="#FFFFFF" stroke-width="2.6"/><rect x="10.5" y="9.5" width="7" height="7" rx="1.5" fill="#A8F22A"/></svg>`
    : `<svg class="giro-marker-svg giro-marker-origin-svg" viewBox="0 0 28 28" fill="none"><circle cx="14" cy="14" r="10" fill="#A8F22A" stroke="#FFFFFF" stroke-width="3"/><circle cx="14" cy="14" r="3.5" fill="#080A08"/></svg>`;
  el.innerHTML = `<span class="giro-marker-pin-wrap">${isDest ? '' : '<span class="giro-marker-pulse"></span>'}${svg}</span>`;
  return el;
}

function renderStoreAndOnlineBikes() {
  if (!mapInstance) return;

  if (pickupMarker) pickupMarker.remove();
  pickupMarker = new mapboxgl.Marker({ element: createPinEl(false), anchor: 'center' })
    .setLngLat(pickupCoords)
    .addTo(mapInstance);

  // Place nearby online cyclists on the map around the store
  onlineRiderMarkers.forEach((m) => m.remove());
  onlineRiderMarkers = ONLINE_RIDERS_POOL.map((r) => {
    const pos = [pickupCoords[0] + r.offset[0], pickupCoords[1] + r.offset[1]];
    return new mapboxgl.Marker({ element: createBikeBadgeEl(false), anchor: 'center' })
      .setLngLat(pos)
      .addTo(mapInstance);
  });

  const pill = document.getElementById('onlineRidersText');
  if (pill) pill.textContent = `${ONLINE_RIDERS_POOL.length} bikes online`;
}

async function reverseGeocode([lng, lat]) {
  try {
    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?access_token=${MAPBOX_TOKEN}&language=pt-BR&types=address,neighborhood,place&limit=1`;
    const res = await fetch(url);
    const data = await res.json();
    const f = data.features?.[0];
    if (f) return f.place_name.replace(/, Brazil$|, Brasil$/i, '');
  } catch {
    // Fallback
  }
  return 'Localização atual da loja';
}

async function fetchSuggestions(query) {
  const run = async (useBbox) => {
    try {
      const prox = `&proximity=${pickupCoords[0]},${pickupCoords[1]}`;
      const bbox = useBbox
        ? `&bbox=${pickupCoords[0] - 0.35},${pickupCoords[1] - 0.35},${pickupCoords[0] + 0.35},${pickupCoords[1] + 0.35}`
        : '';
      const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${MAPBOX_TOKEN}&autocomplete=true&language=pt-BR&country=BR&types=address,poi,neighborhood,place&limit=5${prox}${bbox}`;
      const res = await fetch(url);
      const data = await res.json();
      return (data.features || [])
        .filter((f) => f?.center)
        .map((f) => {
          const full = f.place_name.replace(/, Brazil$|, Brasil$/i, '');
          const parts = full.split(',');
          return { coords: f.center, label: full, main: parts[0]?.trim() || f.text, sub: parts.slice(1).join(',').trim() };
        });
    } catch {
      return [];
    }
  };
  const local = await run(true);
  return local.length ? local : run(false);
}

async function fetchRealRoute(origin, dest) {
  for (const profile of ['cycling', 'driving']) {
    try {
      const url = `https://api.mapbox.com/directions/v5/mapbox/${profile}/${origin[0]},${origin[1]};${dest[0]},${dest[1]}?geometries=geojson&overview=full&access_token=${MAPBOX_TOKEN}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      const route = data.routes?.[0];
      if (route?.geometry) {
        return {
          geometry: route.geometry,
          distanceKm: route.distance / 1000,
          durationMin: Math.max(2, Math.round(route.duration / 60))
        };
      }
    } catch {
      // Next profile
    }
  }
  return null;
}

async function previewDeliveryRoute() {
  if (!mapInstance || !dropoffCoords) return;

  if (dropoffMarker) dropoffMarker.remove();
  dropoffMarker = new mapboxgl.Marker({ element: createPinEl(true), anchor: 'bottom' })
    .setLngLat(dropoffCoords)
    .addTo(mapInstance);

  const realRoute = await fetchRealRoute(pickupCoords, dropoffCoords);
  const raw = realRoute ? realRoute.geometry.coordinates : [];
  const fullCoords = raw.length >= 2 ? [pickupCoords, ...raw, dropoffCoords] : [pickupCoords, dropoffCoords];

  drawRouteOnMap(fullCoords);

  const km = realRoute ? realRoute.distanceKm : estimateKm(pickupCoords, dropoffCoords);
  const mins = realRoute ? realRoute.durationMin : Math.max(4, Math.round(km * 4.2));
  const fare = calculateBikeFare(km);
  const etaClock = formatEtaClock(mins);
  const kmText = `${km.toFixed(1).replace('.', ',')} km`;
  const priceText = formatBRL(fare);

  currentTrip = {
    ...(currentTrip || {}),
    km,
    kmText,
    mins,
    priceText,
    etaClock,
    routeCoords: fullCoords
  };

  document.getElementById('tripPriceVal').textContent = priceText;
  document.getElementById('tripMetaVal').textContent = `${kmText} · Chegada às ${etaClock}`;
  document.getElementById('tripSummaryBox').hidden = false;
}

function drawRouteOnMap(coords) {
  if (!mapInstance || !mapLoaded) return;
  mapInstance.getSource('loja-route')?.setData({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords }
  });
  startArrowAnim(coords);

  const bounds = new mapboxgl.LngLatBounds();
  coords.forEach((c) => bounds.extend(c));
  const isMobile = window.innerWidth <= 768;
  mapInstance.fitBounds(bounds, {
    padding: isMobile
      ? { top: 84, bottom: 290, left: 36, right: 36 }
      : { top: 80, bottom: 80, left: 440, right: 64 },
    maxZoom: 16.8,
    pitch: 44,
    duration: 1100
  });
}

function clearRouteOnMap() {
  stopArrowAnim();
  stopRiderAnimation();
  if (dropoffMarker) {
    dropoffMarker.remove();
    dropoffMarker = null;
  }
  if (activeRiderMarker) {
    activeRiderMarker.remove();
    activeRiderMarker = null;
  }
  mapInstance?.getSource('loja-route')?.setData({ type: 'FeatureCollection', features: [] });
}

function registerArrowIcon() {
  if (!mapInstance || mapInstance.hasImage('giro-route-arrow')) return;
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  ctx.beginPath();
  ctx.moveTo(32, 10);
  ctx.lineTo(50, 48);
  ctx.lineTo(32, 39);
  ctx.lineTo(14, 48);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#080A08';
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  mapInstance.addImage('giro-route-arrow', ctx.getImageData(0, 0, 64, 64), { pixelRatio: 2 });
}

function stopArrowAnim() {
  if (routeAnimFrame) {
    cancelAnimationFrame(routeAnimFrame);
    routeAnimFrame = null;
  }
  activeRouteMetrics = null;
  mapInstance?.getSource('loja-route-arrows')?.setData({ type: 'FeatureCollection', features: [] });
}

function startArrowAnim(coords) {
  stopArrowAnim();
  const segments = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const len = estimateKm(coords[i], coords[i + 1]);
    if (len <= 0) continue;
    segments.push({ a: coords[i], b: coords[i + 1], start: total, end: total + len, len, bearing: compassBearing(coords[i], coords[i + 1]) });
    total += len;
  }
  if (!total) return;
  activeRouteMetrics = { segments, total };

  const count = total > 6 ? 10 : Math.max(6, Math.min(12, Math.round(total * 7)));
  const cycleMs = Math.min(7000, Math.max(2600, Math.round(total * 1700)));
  let t0 = null;

  const tick = (now) => {
    if (!activeRouteMetrics || !mapLoaded) return;
    if (!t0) t0 = now;
    const progress = ((now - t0) % cycleMs) / cycleMs;
    const features = [];
    for (let i = 0; i < count; i++) {
      const f = (progress + i / count) % 1;
      const target = f * activeRouteMetrics.total;
      const seg = activeRouteMetrics.segments.find((s, idx) => target <= s.end || idx === activeRouteMetrics.segments.length - 1);
      if (seg) {
        const u = seg.len > 0 ? Math.max(0, Math.min(1, (target - seg.start) / seg.len)) : 0;
        const fade = Math.min(1, f * 10, (1 - f) * 10);
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [seg.a[0] + (seg.b[0] - seg.a[0]) * u, seg.a[1] + (seg.b[1] - seg.a[1]) * u] },
          properties: { bearing: seg.bearing, opacity: Number((fade * 0.96).toFixed(2)) }
        });
      }
    }
    mapInstance?.getSource('loja-route-arrows')?.setData({ type: 'FeatureCollection', features });
    routeAnimFrame = requestAnimationFrame(tick);
  };
  routeAnimFrame = requestAnimationFrame(tick);
}

/* ==========================================================================
   Live Cyclist Movement Along Real Route
   ========================================================================== */
function stopRiderAnimation() {
  if (riderMoveFrame) {
    cancelAnimationFrame(riderMoveFrame);
    riderMoveFrame = null;
  }
}

function animateRiderAlongCoords(coords, durationMs, onArrive) {
  stopRiderAnimation();
  if (!mapInstance || !coords || coords.length < 2) {
    onArrive?.();
    return;
  }

  if (activeRiderMarker) activeRiderMarker.remove();
  activeRiderMarker = new mapboxgl.Marker({ element: createBikeBadgeEl(true), anchor: 'center' })
    .setLngLat(coords[0])
    .addTo(mapInstance);

  const segments = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const len = estimateKm(coords[i], coords[i + 1]);
    if (len <= 0) continue;
    segments.push({ a: coords[i], b: coords[i + 1], start: total, end: total + len, len });
    total += len;
  }
  if (!total) {
    onArrive?.();
    return;
  }

  let start = null;
  const step = (now) => {
    if (!start) start = now;
    const f = Math.min(1, (now - start) / durationMs);
    const target = f * total;
    const seg = segments.find((s, idx) => target <= s.end || idx === segments.length - 1);
    if (seg && activeRiderMarker) {
      const u = seg.len > 0 ? Math.max(0, Math.min(1, (target - seg.start) / seg.len)) : 1;
      activeRiderMarker.setLngLat([
        seg.a[0] + (seg.b[0] - seg.a[0]) * u,
        seg.a[1] + (seg.b[1] - seg.a[1]) * u
      ]);
    }
    if (f < 1) {
      riderMoveFrame = requestAnimationFrame(step);
    } else {
      riderMoveFrame = null;
      onArrive?.();
    }
  };
  riderMoveFrame = requestAnimationFrame(step);
}

/* ==========================================================================
   Full Uber Flow Controls (Home -> Compose -> Searching -> Accepted -> Arrived -> Out -> Done)
   ========================================================================== */
function initUberFlowControls() {
  const dropInput = document.getElementById('lojaDropoffInput');
  const listEl = document.getElementById('lojaSuggestions');
  const errEl = document.getElementById('dispatchError');
  let timer = null;
  let seq = 0;

  document.getElementById('openDestinationBtn')?.addEventListener('click', () => {
    showSheetStage('stage-compose');
    setTimeout(() => document.getElementById('clientNameInput')?.focus(), 60);
  });

  document.getElementById('backToHomeStage')?.addEventListener('click', () => {
    showSheetStage('stage-home');
  });

  // Payment pills
  document.querySelectorAll('[data-pay-method]').forEach((pill) => {
    pill.addEventListener('click', () => {
      selectedPayment = pill.getAttribute('data-pay-method');
      document.querySelectorAll('[data-pay-method]').forEach((p) =>
        p.classList.toggle('is-active', p === pill)
      );
    });
  });

  const hideList = () => {
    if (!listEl) return;
    listEl.hidden = true;
    listEl.innerHTML = '';
  };

  dropInput?.addEventListener('input', () => {
    const q = dropInput.value.trim();
    if (timer) clearTimeout(timer);
    if (q.length < 2) {
      hideList();
      return;
    }
    const id = ++seq;
    timer = setTimeout(async () => {
      const items = await fetchSuggestions(q);
      if (id !== seq) return;
      if (!items.length) {
        hideList();
        return;
      }
      listEl.innerHTML = items
        .map(
          (it, idx) => `
            <li class="suggestion-item" data-idx="${idx}">
              <span class="suggestion-main">${escapeHtml(it.main)}</span>
              ${it.sub ? `<span class="suggestion-sub">${escapeHtml(it.sub)}</span>` : ''}
            </li>
          `
        )
        .join('');
      listEl.hidden = false;
      listEl.querySelectorAll('.suggestion-item').forEach((li) => {
        li.addEventListener('mousedown', (e) => {
          e.preventDefault();
          const chosen = items[Number(li.getAttribute('data-idx'))];
          if (chosen) {
            dropInput.value = chosen.label;
            dropoffCoords = chosen.coords;
            hideList();
            previewDeliveryRoute();
          }
        });
      });
    }, 220);
  });

  dropInput?.addEventListener('blur', () => setTimeout(hideList, 150));

  // Call Cyclist -> Single Uber Running Line -> Cyclist Accepts
  document.getElementById('callDriverBtn')?.addEventListener('click', () => {
    const client = document.getElementById('clientNameInput')?.value.trim() || '';
    const address = dropInput?.value.trim() || '';

    if (!client) {
      if (errEl) errEl.textContent = 'Informe o nome da cliente.';
      document.getElementById('clientNameInput')?.focus();
      return;
    }
    if (!dropoffCoords || !address || !currentTrip) {
      if (errEl) errEl.textContent = 'Escolha o endereço da cliente na lista.';
      dropInput?.focus();
      return;
    }
    if (errEl) errEl.textContent = '';

    const rider = ONLINE_RIDERS_POOL[0];
    const code = String(Math.floor(1000 + Math.random() * 9000));
    currentTrip = {
      ...currentTrip,
      client,
      address,
      payment: selectedPayment,
      code,
      rider,
      orderCode: `#GR-${Math.floor(2042 + Math.random() * 900)}`
    };

    document.getElementById('searchingSummaryText').textContent =
      `${client} · ${currentTrip.priceText} (${selectedPayment})`;

    showSheetStage('stage-searching');

    // Simulate nearby online cyclist accepting the request
    if (searchTimeout) clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      startPhaseComingToStore();
    }, 3200);
  });

  document.getElementById('cancelSearchBtn')?.addEventListener('click', () => {
    if (searchTimeout) clearTimeout(searchTimeout);
    showSheetStage('stage-compose');
  });
}

async function startPhaseComingToStore() {
  if (!currentTrip) return;
  const rider = currentTrip.rider;
  const riderStart = [pickupCoords[0] + rider.offset[0], pickupCoords[1] + rider.offset[1]];

  // Save active order
  const orders = safeJsonParse(localStorage.getItem(ORDERS_STORAGE_KEY), []);
  orders.unshift({
    code: currentTrip.orderCode,
    client: currentTrip.client,
    address: currentTrip.address,
    payment: currentTrip.payment,
    value: currentTrip.priceText,
    distance: currentTrip.kmText,
    status: 'em_rota'
  });
  localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(orders));
  renderOrders();

  // Populate rider info
  document.getElementById('riderAvatar').textContent = rider.initials;
  document.getElementById('riderName').textContent = rider.name;
  document.getElementById('riderSub').textContent = `${rider.rating} ★ · Bicicleta urbana`;
  document.getElementById('trackingPrice').textContent = currentTrip.priceText;
  document.getElementById('trackingPay').textContent = currentTrip.payment;
  document.getElementById('deliveryCodeTag').textContent = `Cód. ${currentTrip.code}`;
  document.getElementById('trackingClientAddress').textContent = `${currentTrip.client} · ${currentTrip.address}`;

  document.getElementById('tripProgressFill').style.width = '30%';
  document.getElementById('trackingEyebrow').textContent = 'Ciclista aceitou · Indo para a loja';
  document.getElementById('trackingHeadline').textContent = 'Chega na loja em 2 min';
  document.getElementById('trackingActions').innerHTML = `
    <button type="button" class="btn-uber-ghost" id="skipToArrivedBtn">
      Confirmar que o ciclista chegou
    </button>
  `;

  showSheetStage('stage-tracking');

  document.getElementById('skipToArrivedBtn')?.addEventListener('click', () => {
    stopRiderAnimation();
    startPhaseArrivedAtStore();
  });

  // Fetch real street path from rider -> store and animate rider moving to store
  const approach = await fetchRealRoute(riderStart, pickupCoords);
  const approachCoords = approach?.geometry?.coordinates?.length >= 2
    ? [riderStart, ...approach.geometry.coordinates, pickupCoords]
    : [riderStart, pickupCoords];

  animateRiderAlongCoords(approachCoords, 6500, () => {
    startPhaseArrivedAtStore();
  });
}

function startPhaseArrivedAtStore() {
  if (!currentTrip) return;
  activeRiderMarker?.setLngLat(pickupCoords);
  document.getElementById('tripProgressFill').style.width = '55%';
  document.getElementById('trackingEyebrow').textContent = 'Na porta da loja';
  document.getElementById('trackingHeadline').textContent = `${currentTrip.rider.name.split(' ')[0]} chegou para retirar`;
  document.getElementById('trackingActions').innerHTML = `
    <button type="button" class="btn-uber-primary" id="confirmHandoverBtn">
      <span>Pegou o produto · Sair para entrega</span>
      <i data-lucide="arrow-right"></i>
    </button>
  `;
  if (window.lucide) window.lucide.createIcons();

  document.getElementById('confirmHandoverBtn')?.addEventListener('click', () => {
    startPhaseOutForDelivery();
  });
}

function startPhaseOutForDelivery() {
  if (!currentTrip) return;
  document.getElementById('tripProgressFill').style.width = '82%';
  document.getElementById('trackingEyebrow').textContent = 'Saiu para entrega';
  document.getElementById('trackingHeadline').textContent = `Chega na cliente às ${currentTrip.etaClock}`;
  document.getElementById('trackingActions').innerHTML = `
    <button type="button" class="btn-uber-ghost" id="finishNowBtn">
      Acompanhando entrega em tempo real...
    </button>
  `;

  drawRouteOnMap(currentTrip.routeCoords);
  animateRiderAlongCoords(currentTrip.routeCoords, 8000, () => {
    startPhaseDelivered();
  });
}

function startPhaseDelivered() {
  if (!currentTrip) return;
  document.getElementById('tripProgressFill').style.width = '100%';
  document.getElementById('trackingEyebrow').textContent = 'Entrega concluída';
  document.getElementById('trackingHeadline').textContent = `${currentTrip.client} recebeu o pedido`;
  document.getElementById('trackingActions').innerHTML = `
    <button type="button" class="btn-uber-primary" id="newDeliveryResetBtn">
      <span>Nova entrega</span>
      <i data-lucide="plus"></i>
    </button>
  `;
  if (window.lucide) window.lucide.createIcons();

  // Update order status to entregue
  const orders = safeJsonParse(localStorage.getItem(ORDERS_STORAGE_KEY), []);
  const target = orders.find((o) => o.code === currentTrip.orderCode);
  if (target) {
    target.status = 'entregue';
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(orders));
    renderOrders();
  }

  document.getElementById('newDeliveryResetBtn')?.addEventListener('click', () => {
    clearRouteOnMap();
    dropoffCoords = null;
    currentTrip = null;
    document.getElementById('clientNameInput').value = '';
    document.getElementById('lojaDropoffInput').value = '';
    document.getElementById('tripSummaryBox').hidden = true;
    renderStoreAndOnlineBikes();
    mapInstance?.flyTo({ center: pickupCoords, zoom: 16.6, pitch: 54, bearing: -16, duration: 900 });
    showSheetStage('stage-home');
  });
}

/* ==========================================================================
   Orders & Vitrine (Clean App Cards, Zero Tables)
   ========================================================================== */
function renderOrders() {
  const list = document.getElementById('lojaOrdersList');
  const dot = document.getElementById('ordersDot');
  const orders = safeJsonParse(localStorage.getItem(ORDERS_STORAGE_KEY), []);

  const hasOpen = orders.some((o) => o.status !== 'entregue');
  if (dot) dot.hidden = !hasOpen;

  if (!list) return;
  list.innerHTML = orders
    .map((o, idx) => {
      const pill =
        o.status === 'entregue'
          ? '<span class="status-pill is-done">Entregue</span>'
          : o.status === 'em_rota'
          ? '<span class="status-pill is-live">Em andamento</span>'
          : '<span class="status-pill is-live">Novo pedido</span>';

      const action =
        o.status === 'novo'
          ? `<button type="button" class="btn-dispatch-mini" data-dispatch-order="${idx}">Chamar ciclista</button>`
          : `<span class="order-price-tag">${escapeHtml(o.value)} · ${escapeHtml(o.payment)}</span>`;

      return `
        <article class="order-app-card">
          <div class="order-card-top">
            <strong class="order-client">${escapeHtml(o.client)}</strong>
            ${pill}
          </div>
          <p class="order-addr">${escapeHtml(o.address)}</p>
          <div class="order-card-foot">
            <span>${escapeHtml(o.code)} · ${escapeHtml(o.distance)}</span>
            ${action}
          </div>
        </article>
      `;
    })
    .join('');

  list.querySelectorAll('[data-dispatch-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const order = orders[Number(btn.getAttribute('data-dispatch-order'))];
      if (!order) return;
      switchTab('inicio');
      showSheetStage('stage-compose');
      document.getElementById('clientNameInput').value = order.client;
      document.getElementById('lojaDropoffInput').value = order.address;
      const results = await fetchSuggestions(order.address);
      if (results[0]) {
        dropoffCoords = results[0].coords;
        previewDeliveryRoute();
      }
    });
  });
}

function initVitrineControls() {
  const form = document.getElementById('addProductForm');
  document.getElementById('toggleAddProductBtn')?.addEventListener('click', () => {
    if (form) form.hidden = !form.hidden;
  });

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('prodNameInput')?.value.trim();
    const cat = document.getElementById('prodCatInput')?.value.trim();
    const price = document.getElementById('prodPriceInput')?.value.trim();
    if (!name || !cat || !price) return;

    const items = safeJsonParse(localStorage.getItem(VITRINE_STORAGE_KEY), []);
    items.unshift({ id: `p-${Date.now()}`, name, cat, price, active: true });
    localStorage.setItem(VITRINE_STORAGE_KEY, JSON.stringify(items));
    form.reset();
    form.hidden = true;
    renderVitrine();
  });
}

function renderVitrine() {
  const grid = document.getElementById('vitrineGrid');
  if (!grid) return;
  const items = safeJsonParse(localStorage.getItem(VITRINE_STORAGE_KEY), []);

  grid.innerHTML = items
    .map(
      (p, idx) => `
        <article class="prod-app-card ${p.active ? '' : 'is-paused'}">
          <div class="prod-app-left">
            <strong>${escapeHtml(p.name)}</strong>
            <span>${escapeHtml(p.cat)} · ${p.active ? 'Ativo na vitrine' : 'Pausado'}</span>
          </div>
          <div class="prod-app-right">
            <span class="prod-price">R$ ${escapeHtml(p.price)}</span>
            <button type="button" class="prod-toggle-link" data-toggle-prod="${idx}">
              ${p.active ? 'Pausar' : 'Ativar'}
            </button>
          </div>
        </article>
      `
    )
    .join('');

  grid.querySelectorAll('[data-toggle-prod]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-toggle-prod'));
      if (!items[idx]) return;
      items[idx].active = !items[idx].active;
      localStorage.setItem(VITRINE_STORAGE_KEY, JSON.stringify(items));
      renderVitrine();
    });
  });
}
