/* ==========================================================================
   GIRO Lojista — 3D Mapbox Dispatch, Uber Running Lines, Orders & Showcase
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

const SECTION_META = {
  inicio: {
    title: 'Solicitar corrida',
    sub: 'Chame um ciclista próximo para entregar o pedido da sua cliente.'
  },
  pedidos: {
    title: 'Pedidos',
    sub: 'Pedidos recebidos dos clientes e entregas solicitadas pela loja.'
  },
  vitrine: {
    title: 'Vitrine da loja',
    sub: 'Gerencie os produtos leves disponíveis para pedido na sua região.'
  }
};

let mapInstance = null;
let mapLoaded = false;
let pickupCoords = [-38.4586, -6.0462]; // Fallback
let dropoffCoords = null;
let pickupMarker = null;
let dropoffMarker = null;
let routeAnimFrame = null;
let activeRouteMetrics = null;
let selectedPayment = 'Pix';
let currentTripMetrics = null; // { km, mins, fare, etaClock }

document.addEventListener('DOMContentLoaded', () => {
  // Unified login lives on index.html
  const sessionRaw = sessionStorage.getItem(STORE_SESSION_KEY);
  if (!sessionRaw) {
    window.location.replace('index.html?login=1');
    return;
  }

  const storeProfile = safeJsonParse(sessionRaw, { storeName: 'Padaria Central' });
  applyStoreProfile(storeProfile);
  ensureSeedData();

  if (window.lucide) {
    window.lucide.createIcons();
  }

  initNavigation();
  initMap3D(storeProfile);
  initDispatchControls();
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

function applyStoreProfile(profile) {
  const name = profile.storeName || 'Sua Loja';
  const parts = name.trim().split(/\s+/);
  const initials = ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'LJ';
  const nameEl = document.getElementById('sidebarStoreName');
  const avatarEl = document.getElementById('storeAvatarInitials');
  if (nameEl) nameEl.textContent = name;
  if (avatarEl) avatarEl.textContent = initials;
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
   Navigation
   ========================================================================== */
function initNavigation() {
  const sidebar = document.getElementById('lojaSidebar');
  const backdrop = document.getElementById('lojaSidebarBackdrop');

  const closeSidebar = () => {
    sidebar?.classList.remove('is-open');
    backdrop?.classList.remove('is-open');
  };

  document.getElementById('lojaMobileMenuBtn')?.addEventListener('click', () => {
    sidebar?.classList.add('is-open');
    backdrop?.classList.add('is-open');
  });
  document.getElementById('lojaSidebarClose')?.addEventListener('click', closeSidebar);
  backdrop?.addEventListener('click', closeSidebar);

  document.querySelectorAll('[data-loja-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchLojaSection(btn.getAttribute('data-loja-section'));
      closeSidebar();
    });
  });

  document.getElementById('lojaLogoutBtn')?.addEventListener('click', () => {
    sessionStorage.removeItem(STORE_SESSION_KEY);
    window.location.href = 'index.html';
  });
}

function switchLojaSection(key) {
  document.querySelectorAll('[data-loja-section]').forEach((b) =>
    b.classList.toggle('is-active', b.getAttribute('data-loja-section') === key)
  );
  document.querySelectorAll('.loja-section').forEach((sec) =>
    sec.classList.toggle('is-active', sec.id === `sec-${key}`)
  );

  const meta = SECTION_META[key];
  if (meta) {
    document.getElementById('lojaTopbarTitle').textContent = meta.title;
    document.getElementById('lojaTopbarSub').textContent = meta.sub;
  }

  if (key === 'inicio' && mapInstance) {
    setTimeout(() => mapInstance.resize(), 80);
  }
}

/* ==========================================================================
   Pricing & Formatting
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

function formatEtaClock(durationMin) {
  const arrival = new Date(Date.now() + (durationMin + 3) * 60 * 1000);
  return arrival.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==========================================================================
   Mapbox 3D Map + Animated Arrows
   ========================================================================== */
function initMap3D(storeProfile) {
  const mapEl = document.getElementById('lojaRealMap');
  if (!mapEl || typeof mapboxgl === 'undefined' || !MAPBOX_TOKEN) return;

  mapboxgl.accessToken = MAPBOX_TOKEN;
  mapInstance = new mapboxgl.Map({
    container: mapEl,
    style: 'mapbox://styles/mapbox/navigation-night-v1',
    center: pickupCoords,
    zoom: 12.5,
    pitch: 0,
    bearing: 0,
    antialias: true
  });

  mapInstance.scrollZoom.disable();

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
      paint: { 'line-color': '#A8F22A', 'line-width': 5, 'line-opacity': 0.85 }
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

    locateStoreAutomatically(storeProfile);
  });

  document.getElementById('lojaZoomIn')?.addEventListener('click', () => mapInstance.zoomIn({ duration: 350 }));
  document.getElementById('lojaZoomOut')?.addEventListener('click', () => mapInstance.zoomOut({ duration: 350 }));
  document.getElementById('lojaRecenter')?.addEventListener('click', () => locateStoreAutomatically(storeProfile));
  document.getElementById('lojaGpsBtn')?.addEventListener('click', () => locateStoreAutomatically(storeProfile));
}

function locateStoreAutomatically(storeProfile) {
  if (!navigator.geolocation) {
    applyPickup(pickupCoords, storeProfile?.address || 'Rua São Vicente 298, Pereiro - Ceará', 'Sua loja');
    return;
  }

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const coords = [pos.coords.longitude, pos.coords.latitude];
      const geo = await reverseGeocode(coords);
      applyPickup(coords, geo.fullAddress, geo.shortRegion);
    },
    () => {
      applyPickup(pickupCoords, storeProfile?.address || 'Rua São Vicente 298, Pereiro - Ceará', 'Sua loja');
    },
    { enableHighAccuracy: true, timeout: 6500, maximumAge: 60000 }
  );
}

function applyPickup(coords, address, region) {
  pickupCoords = coords;
  const input = document.getElementById('lojaPickupInput');
  const label = document.getElementById('lojaRegionLabel');
  if (input) input.value = address;
  if (label) label.textContent = region;
  updateMapRoute();
  if (!dropoffCoords) {
    mapInstance?.flyTo({ center: coords, zoom: 17.0, pitch: 56, bearing: -18, speed: 1.1, essential: true });
  }
}

async function reverseGeocode([lng, lat]) {
  try {
    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?access_token=${MAPBOX_TOKEN}&language=pt-BR&types=address,neighborhood,place&limit=1`;
    const res = await fetch(url);
    const data = await res.json();
    const f = data.features?.[0];
    if (f) {
      const ctx = f.context || [];
      const place = ctx.find((c) => c.id.startsWith('place'))?.text || f.text;
      return {
        fullAddress: f.place_name.replace(/, Brazil$|, Brasil$/i, ''),
        shortRegion: place
      };
    }
  } catch {
    // Fallback
  }
  return { fullAddress: 'Localização atual da loja', shortRegion: 'Sua cidade' };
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
        .filter((f) => f && f.center)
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

function createMarkerEl(isDest = false) {
  const el = document.createElement('div');
  el.className = 'giro-map-marker';
  const svg = isDest
    ? `<svg class="giro-marker-svg giro-marker-dest-svg" viewBox="0 0 28 36" fill="none"><line x1="14" y1="22" x2="14" y2="34" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round"/><circle cx="14" cy="13" r="10" fill="#080A08" stroke="#FFFFFF" stroke-width="2.6"/><rect x="10.5" y="9.5" width="7" height="7" rx="1.5" fill="#A8F22A"/></svg>`
    : `<svg class="giro-marker-svg giro-marker-origin-svg" viewBox="0 0 28 28" fill="none"><circle cx="14" cy="14" r="10" fill="#A8F22A" stroke="#FFFFFF" stroke-width="3"/><circle cx="14" cy="14" r="3.5" fill="#080A08"/></svg>`;
  el.innerHTML = `<span class="giro-marker-pin-wrap">${isDest ? '' : '<span class="giro-marker-pulse"></span>'}${svg}</span>`;
  return el;
}

async function updateMapRoute() {
  if (!mapInstance) return;
  if (pickupMarker) pickupMarker.remove();
  if (dropoffMarker) dropoffMarker.remove();

  pickupMarker = new mapboxgl.Marker({ element: createMarkerEl(false), anchor: 'center' })
    .setLngLat(pickupCoords)
    .addTo(mapInstance);

  const etaBadge = document.getElementById('lojaEtaBadge');
  const summaryBox = document.getElementById('tripSummaryBox');

  if (!dropoffCoords) {
    stopArrowAnim();
    if (mapLoaded) {
      mapInstance.getSource('loja-route')?.setData({ type: 'FeatureCollection', features: [] });
    }
    if (etaBadge) etaBadge.hidden = true;
    if (summaryBox) summaryBox.hidden = true;
    currentTripMetrics = null;
    return;
  }

  dropoffMarker = new mapboxgl.Marker({ element: createMarkerEl(true), anchor: 'bottom' })
    .setLngLat(dropoffCoords)
    .addTo(mapInstance);

  const realRoute = await fetchRealRoute(pickupCoords, dropoffCoords);
  const rawCoords = realRoute ? realRoute.geometry.coordinates : [];
  const fullCoords = rawCoords.length >= 2 ? [pickupCoords, ...rawCoords, dropoffCoords] : [pickupCoords, dropoffCoords];

  if (mapLoaded) {
    mapInstance.getSource('loja-route')?.setData({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: fullCoords }
    });
    startArrowAnim(fullCoords);

    const kmCam = realRoute ? realRoute.distanceKm : estimateKm(pickupCoords, dropoffCoords);
    const bounds = new mapboxgl.LngLatBounds();
    fullCoords.forEach((c) => bounds.extend(c));
    const isMobile = window.innerWidth <= 768;
    mapInstance.fitBounds(bounds, {
      padding: isMobile ? { top: 48, bottom: 36, left: 32, right: 44 } : { top: 64, bottom: 56, left: 56, right: 64 },
      maxZoom: kmCam < 0.8 ? 17.5 : 16.6,
      pitch: kmCam > 5 ? 24 : kmCam > 1.8 ? 42 : 54,
      duration: 1200
    });
  }

  const km = realRoute ? realRoute.distanceKm : estimateKm(pickupCoords, dropoffCoords);
  const mins = realRoute ? realRoute.durationMin : Math.max(4, Math.round(km * 4.2));
  const fare = calculateBikeFare(km);
  const etaClock = formatEtaClock(mins);
  const kmText = `${km.toFixed(1).replace('.', ',')} km`;
  const priceText = formatBRL(fare);

  currentTripMetrics = { kmText, mins, priceText, etaClock };

  if (etaBadge) {
    etaBadge.textContent = `${mins} min · ${kmText} · ${priceText}`;
    etaBadge.hidden = false;
  }

  if (summaryBox) {
    document.getElementById('tripPriceVal').textContent = priceText;
    document.getElementById('tripDistVal').textContent = kmText;
    document.getElementById('tripEtaVal').textContent = `${etaClock} (~${mins} min)`;
    summaryBox.hidden = false;
  }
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
   Dispatch Controls (Autocomplete, Pix, Calling Drivers Animation)
   ========================================================================== */
function initDispatchControls() {
  const dropInput = document.getElementById('lojaDropoffInput');
  const listEl = document.getElementById('lojaSuggestions');
  let timer = null;
  let seq = 0;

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
      if (!q) {
        dropoffCoords = null;
        updateMapRoute();
      }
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
              <div>
                <span class="suggestion-main">${escapeHtml(it.main)}</span>
                ${it.sub ? `<span class="suggestion-sub">${escapeHtml(it.sub)}</span>` : ''}
              </div>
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
            updateMapRoute();
          }
        });
      });
    }, 220);
  });

  dropInput?.addEventListener('blur', () => setTimeout(hideList, 150));

  // Payment chips
  document.querySelectorAll('[data-pay-method]').forEach((chip) => {
    chip.addEventListener('click', () => {
      selectedPayment = chip.getAttribute('data-pay-method');
      document.querySelectorAll('[data-pay-method]').forEach((c) =>
        c.classList.toggle('is-active', c === chip)
      );
    });
  });

  // Call Driver -> Uber-style running lines & radar
  const formBox = document.getElementById('dispatchFormBox');
  const callingBox = document.getElementById('callingDriverBox');
  const mapCard = document.getElementById('lojaMapCard');
  const radarBadge = document.getElementById('mapRadarBadge');
  const errEl = document.getElementById('dispatchError');

  document.getElementById('callDriverBtn')?.addEventListener('click', () => {
    const clientName = document.getElementById('clientNameInput')?.value.trim() || '';
    const dropAddress = dropInput?.value.trim() || '';

    if (!clientName) {
      if (errEl) errEl.textContent = 'Informe o nome da cliente para solicitar a corrida.';
      document.getElementById('clientNameInput')?.focus();
      return;
    }
    if (!dropoffCoords || !dropAddress) {
      if (errEl) errEl.textContent = 'Selecione a localização de entrega na lista de endereços.';
      dropInput?.focus();
      return;
    }
    if (errEl) errEl.textContent = '';

    const m = currentTripMetrics || { priceText: 'R$ 5,00', kmText: '0,8 km', etaClock: formatEtaClock(4), mins: 4 };

    document.getElementById('callingDetailsList').innerHTML = `
      <div class="calling-detail-row"><dt>Cliente</dt><dd>${escapeHtml(clientName)}</dd></div>
      <div class="calling-detail-row"><dt>Entrega</dt><dd>${escapeHtml(dropAddress)}</dd></div>
      <div class="calling-detail-row"><dt>Valor (direto ao ciclista)</dt><dd class="is-accent">${escapeHtml(m.priceText)}</dd></div>
      <div class="calling-detail-row"><dt>Distância e chegada</dt><dd>${escapeHtml(m.kmText)} · ${escapeHtml(m.etaClock)}</dd></div>
      <div class="calling-detail-row"><dt>Pagamento</dt><dd>${escapeHtml(selectedPayment)}</dd></div>
    `;

    // Save order to Orders list
    const orders = safeJsonParse(localStorage.getItem(ORDERS_STORAGE_KEY), []);
    orders.unshift({
      code: `#GR-${Math.floor(2042 + Math.random() * 900)}`,
      client: clientName,
      address: dropAddress,
      payment: selectedPayment,
      value: m.priceText,
      distance: m.kmText,
      status: 'chamando'
    });
    localStorage.setItem(ORDERS_STORAGE_KEY, JSON.stringify(orders));
    renderOrders();

    if (formBox) formBox.hidden = true;
    if (callingBox) callingBox.hidden = false;
    if (radarBadge) radarBadge.hidden = false;
    mapCard?.classList.add('is-searching');
  });

  document.getElementById('cancelCallBtn')?.addEventListener('click', () => {
    if (callingBox) callingBox.hidden = true;
    if (formBox) formBox.hidden = false;
    if (radarBadge) radarBadge.hidden = true;
    mapCard?.classList.remove('is-searching');
  });
}

/* ==========================================================================
   Orders & Vitrine
   ========================================================================== */
function renderOrders() {
  const tbody = document.getElementById('lojaOrdersBody');
  const badge = document.getElementById('ordersBadge');
  const orders = safeJsonParse(localStorage.getItem(ORDERS_STORAGE_KEY), []);

  const openCount = orders.filter((o) => o.status === 'novo' || o.status === 'chamando').length;
  if (badge) {
    badge.textContent = String(openCount);
    badge.classList.toggle('is-zero', openCount === 0);
  }

  if (!tbody) return;
  tbody.innerHTML = orders
    .map((o, idx) => {
      const pill =
        o.status === 'entregue'
          ? '<span class="status-pill is-approved">Entregue</span>'
          : o.status === 'chamando'
          ? '<span class="status-pill is-pending">Chamando bike</span>'
          : '<span class="status-pill is-pending">Novo pedido</span>';

      const actionBtn =
        o.status === 'novo'
          ? `<button type="button" class="btn-table-action" data-dispatch-order="${idx}">Chamar bike</button>`
          : '<span class="cell-muted">—</span>';

      return `
        <tr>
          <td><span class="cell-strong">${escapeHtml(o.code)}</span></td>
          <td>${escapeHtml(o.client)}</td>
          <td>${escapeHtml(o.address)}</td>
          <td>${escapeHtml(o.payment)}</td>
          <td>
            <span class="cell-strong">${escapeHtml(o.value)}</span>
            <span class="cell-muted">${escapeHtml(o.distance)}</span>
          </td>
          <td>${pill}</td>
          <td class="col-right">${actionBtn}</td>
        </tr>
      `;
    })
    .join('');

  tbody.querySelectorAll('[data-dispatch-order]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const order = orders[Number(btn.getAttribute('data-dispatch-order'))];
      if (!order) return;
      switchLojaSection('inicio');
      const nameInput = document.getElementById('clientNameInput');
      const dropInput = document.getElementById('lojaDropoffInput');
      if (nameInput) nameInput.value = order.client;
      if (dropInput) dropInput.value = order.address;
      const results = await fetchSuggestions(order.address);
      if (results[0]) {
        dropoffCoords = results[0].coords;
        updateMapRoute();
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
        <article class="prod-card ${p.active ? '' : 'is-paused'}">
          <div class="prod-top">
            <span class="prod-cat">${escapeHtml(p.cat)}</span>
            <span class="status-pill ${p.active ? 'is-approved' : 'is-pending'}">${p.active ? 'Ativo' : 'Pausado'}</span>
          </div>
          <h3 class="prod-name">${escapeHtml(p.name)}</h3>
          <div class="prod-price">R$ ${escapeHtml(p.price)}</div>
          <button type="button" class="prod-toggle-btn" data-toggle-prod="${idx}">
            ${p.active ? 'Pausar na vitrine' : 'Ativar na vitrine'}
          </button>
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
