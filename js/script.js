/* ==========================================================================
   GIRO — Mapbox GL JS 3D, Real Geolocation & Step-by-Step Auth (Vanilla JS)
   ========================================================================== */

const MAPBOX_TOKEN = (window.GIRO_CONFIG && window.GIRO_CONFIG.mapboxToken) || '';

// Tabela progressiva GIRO para entregas locais de bicicleta (100% direto ao ciclista, sem taxas)
const BIKE_PRICING = {
  baseFare: 5.0,       // Tarifa mínima (até 1,0 km)
  includedKm: 1.0,     // Franquia inicial
  midLimitKm: 4.0,     // Limite da faixa intermediária (1 km a 4 km)
  perKmMid: 2.0,       // R$ 2,00/km entre 1 km e 4 km (acessível no bairro)
  perKmLong: 2.5,      // R$ 2,50/km acima de 4 km (compensa esforço físico extra)
  maxBikeKm: 8.0       // Raio padrão recomendado para entregas de bicicleta
};

function calculateBikeFare(distanceKm) {
  let raw = BIKE_PRICING.baseFare;
  if (distanceKm > BIKE_PRICING.includedKm) {
    const midKm = Math.min(distanceKm, BIKE_PRICING.midLimitKm) - BIKE_PRICING.includedKm;
    const longKm = Math.max(0, distanceKm - BIKE_PRICING.midLimitKm);
    raw += midKm * BIKE_PRICING.perKmMid + longKm * BIKE_PRICING.perKmLong;
  }
  // Arredonda para múltiplos de R$ 0,50 (facilita Pix e troco)
  return Math.round(raw * 2) / 2;
}

function getRouteTierLabel(distanceKm) {
  if (distanceKm <= 1.5) return 'Giro curto';
  if (distanceKm <= 4.0) return 'Giro médio';
  if (distanceKm <= BIKE_PRICING.maxBikeKm) return 'Giro longo';
  return 'Fora do raio local';
}

function formatDuration(mins) {
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m} min` : `${h}h`;
}

function formatBRL(value) {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

// Fallback cities when geolocation is denied or when user clicks "Alterar região"
const REGIONS = [
  {
    name: 'São Paulo · Bela Vista',
    pickupLabel: 'Av. Paulista, 1374 — Bela Vista, São Paulo',
    pickup: [-46.6559, -23.5614]
  },
  {
    name: 'Fortaleza · Aldeota',
    pickupLabel: 'Av. Dom Luís, 500 — Aldeota, Fortaleza',
    pickup: [-38.5048, -3.7332]
  },
  {
    name: 'Curitiba · Batel',
    pickupLabel: 'Av. do Batel, 1550 — Batel, Curitiba',
    pickup: [-49.2869, -25.4425]
  }
];

let currentRegionIndex = 0;
let currentMode = 'enviar';
let mapInstance = null;
let mapLoaded = false;
let pickupCoords = REGIONS[0].pickup;
let dropoffCoords = null; // Starts empty/unmarked as requested
let pickupMarker = null;
let dropoffMarker = null;
let routeAnimFrame = null;
let activeRouteMetrics = null;

document.addEventListener('DOMContentLoaded', () => {
  if (window.lucide) {
    window.lucide.createIcons();
  }

  const yearEl = document.getElementById('currentYear');
  if (yearEl) {
    yearEl.textContent = new Date().getFullYear();
  }

  initRealMap3D();
  initRouteControls();
  initPartnerView();
  initAuthFlow();
  initModal();

  // If redirected from admin.html without session, open unified login directly
  if (new URLSearchParams(window.location.search).get('login') === '1') {
    openAuthScreen('login');
  }
});

/**
 * Initializes Mapbox GL JS in 3D with automatic flyTo zoom and real user geolocation.
 */
function initRealMap3D() {
  const mapEl = document.getElementById('giroRealMap');
  if (!mapEl || typeof mapboxgl === 'undefined') return;

  mapboxgl.accessToken = MAPBOX_TOKEN;

  // Start slightly zoomed out so the automatic 3D zoom-in feels smooth & cinematic
  mapInstance = new mapboxgl.Map({
    container: mapEl,
    style: 'mapbox://styles/mapbox/navigation-night-v1',
    center: pickupCoords,
    zoom: 12.2,
    pitch: 0,
    bearing: 0,
    antialias: true,
    attributionControl: true
  });

  mapInstance.scrollZoom.disable();

  mapInstance.on('load', () => {
    mapLoaded = true;

    // Add 3D extruded buildings layer
    const layers = mapInstance.getStyle().layers;
    const labelLayerId = layers.find(
      (layer) => layer.type === 'symbol' && layer.layout && layer.layout['text-field']
    )?.id;

    if (!mapInstance.getLayer('giro-3d-buildings')) {
      mapInstance.addLayer(
        {
          id: 'giro-3d-buildings',
          source: 'composite',
          'source-layer': 'building',
          filter: ['==', 'extrude', 'true'],
          type: 'fill-extrusion',
          minzoom: 13,
          paint: {
            'fill-extrusion-color': '#202938',
            'fill-extrusion-height': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13,
              0,
              14.5,
              ['get', 'height']
            ],
            'fill-extrusion-base': [
              'interpolate',
              ['linear'],
              ['zoom'],
              13,
              0,
              14.5,
              ['get', 'min_height']
            ],
            'fill-extrusion-opacity': 0.82
          }
        },
        labelLayerId
      );
    }

    // Prepare empty GeoJSON route source (only drawn when user enters a destination)
    mapInstance.addSource('giro-route', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });

    // Subtle green outer glow along real streets
    mapInstance.addLayer({
      id: 'giro-route-glow',
      type: 'line',
      source: 'giro-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#A8F22A',
        'line-width': 13,
        'line-opacity': 0.24,
        'line-blur': 5
      }
    });

    // Crisp main cycling route line
    mapInstance.addLayer({
      id: 'giro-route-line',
      type: 'line',
      source: 'giro-route',
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': '#A8F22A',
        'line-width': 5,
        'line-opacity': 0.85
      }
    });

    // Register bold aerodynamic GPS arrow icon for animated route flow
    registerRouteArrowIcon();

    mapInstance.addSource('giro-route-arrows', {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });

    mapInstance.addLayer({
      id: 'giro-route-arrows-layer',
      type: 'symbol',
      source: 'giro-route-arrows',
      layout: {
        'icon-image': 'giro-route-arrow',
        'icon-size': [
          'interpolate',
          ['linear'],
          ['zoom'],
          10,
          0.46,
          13,
          0.62,
          16,
          0.84
        ],
        'icon-rotate': ['get', 'bearing'],
        'icon-rotation-alignment': 'map',
        'icon-pitch-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true
      },
      paint: {
        'icon-opacity': ['get', 'opacity']
      }
    });

    // Keep map properly framed on orientation/window resize
    window.addEventListener('resize', () => {
      if (mapInstance) mapInstance.resize();
    });

    // Try real browser geolocation immediately
    locateRealUser();
  });

  // Custom map control buttons
  document.getElementById('mapZoomIn')?.addEventListener('click', () => {
    mapInstance.zoomIn({ duration: 350 });
  });

  document.getElementById('mapZoomOut')?.addEventListener('click', () => {
    mapInstance.zoomOut({ duration: 350 });
  });

  document.getElementById('mapRecenter')?.addEventListener('click', () => {
    locateRealUser(true);
  });
}

/**
 * Fetches real browser GPS coordinates + reverse geocodes via Mapbox API.
 */
function locateRealUser(forcePrompt = false) {
  if (!navigator.geolocation) {
    applyPickupLocation(REGIONS[currentRegionIndex].pickup, REGIONS[currentRegionIndex].pickupLabel, REGIONS[currentRegionIndex].name);
    return;
  }

  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const coords = [pos.coords.longitude, pos.coords.latitude];
      const geo = await reverseGeocode(coords);
      applyPickupLocation(coords, geo.fullAddress, geo.shortRegion);
    },
    () => {
      // Fallback gracefully if user denies geolocation or unavailable
      const fallback = REGIONS[currentRegionIndex];
      if (forcePrompt) {
        flyToPickup3D(pickupCoords);
      } else {
        applyPickupLocation(fallback.pickup, fallback.pickupLabel, fallback.name);
      }
    },
    { enableHighAccuracy: true, timeout: 6500, maximumAge: 60000 }
  );
}

async function reverseGeocode([lng, lat]) {
  try {
    const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${lng},${lat}.json?access_token=${MAPBOX_TOKEN}&language=pt-BR&types=address,neighborhood,place&limit=1`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('Geocode failed');
    const data = await res.json();
    const feature = data.features?.[0];
    if (feature) {
      const context = feature.context || [];
      const neighborhood = context.find((c) => c.id.startsWith('neighborhood'))?.text;
      const place = context.find((c) => c.id.startsWith('place'))?.text;
      const shortRegion = [place, neighborhood].filter(Boolean).join(' · ') || feature.text;
      return {
        fullAddress: feature.place_name.replace(/, Brazil$|, Brasil$/i, ''),
        shortRegion
      };
    }
  } catch {
    // Fallback below
  }
  return {
    fullAddress: `Sua localização (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
    shortRegion: 'Sua localização atual'
  };
}

async function fetchAddressSuggestions(query, proximity) {
  const runQuery = async (useLocalBbox) => {
    try {
      const prox = proximity ? `&proximity=${proximity[0]},${proximity[1]}` : '';
      const bbox =
        useLocalBbox && proximity
          ? `&bbox=${proximity[0] - 0.35},${proximity[1] - 0.35},${proximity[0] + 0.35},${proximity[1] + 0.35}`
          : '';
      const url = `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json?access_token=${MAPBOX_TOKEN}&autocomplete=true&language=pt-BR&country=BR&types=address,poi,neighborhood,place&limit=5${prox}${bbox}`;
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = await res.json();
      return (data.features || [])
        .filter((f) => f && f.center)
        .map((f) => {
          const full = f.place_name.replace(/, Brazil$|, Brasil$/i, '');
          const parts = full.split(',');
          const main = parts[0]?.trim() || f.text;
          const sub = parts.slice(1).join(',').trim();
          return {
            coords: f.center,
            label: full,
            main,
            sub
          };
        });
    } catch {
      return [];
    }
  };

  // Prioritize matches in the user's local city/region, then fall back to broader search
  const localResults = await runQuery(true);
  if (localResults.length > 0) return localResults;
  return runQuery(false);
}

async function forwardGeocode(query, proximity) {
  const suggestions = await fetchAddressSuggestions(query, proximity);
  return suggestions[0] || null;
}

function createMarkerElement(label, isDest = false) {
  const el = document.createElement('div');
  el.className = 'giro-map-marker';
  el.setAttribute('aria-label', label);

  // Ultra-clean Uber-inspired GPS dot (origin) & sleek pin (destination)
  const iconSvg = isDest
    ? `
      <svg class="giro-marker-svg giro-marker-dest-svg" viewBox="0 0 28 36" fill="none" xmlns="http://www.w3.org/2000/svg">
        <line x1="14" y1="22" x2="14" y2="34" stroke="#FFFFFF" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="14" cy="13" r="10" fill="#080A08" stroke="#FFFFFF" stroke-width="2.6"/>
        <rect x="10.5" y="9.5" width="7" height="7" rx="1.5" fill="#A8F22A"/>
      </svg>
    `
    : `
      <svg class="giro-marker-svg giro-marker-origin-svg" viewBox="0 0 28 28" fill="none" xmlns="http://www.w3.org/2000/svg">
        <circle cx="14" cy="14" r="10" fill="#A8F22A" stroke="#FFFFFF" stroke-width="3"/>
        <circle cx="14" cy="14" r="3.5" fill="#080A08"/>
      </svg>
    `;

  el.innerHTML = `
    <span class="giro-marker-pin-wrap">
      ${isDest ? '' : '<span class="giro-marker-pulse"></span>'}
      ${iconSvg}
    </span>
  `;
  return el;
}

/**
 * Fetches real street-by-street route via Mapbox Directions API (cycling -> driving fallback).
 */
async function fetchRealRoute(origin, destination) {
  const profiles = ['cycling', 'driving'];
  for (const profile of profiles) {
    try {
      const url = `https://api.mapbox.com/directions/v5/mapbox/${profile}/${origin[0]},${origin[1]};${destination[0]},${destination[1]}?geometries=geojson&overview=full&access_token=${MAPBOX_TOKEN}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      const route = data.routes?.[0];
      if (route && route.geometry) {
        return {
          geometry: route.geometry,
          distanceKm: route.distance / 1000,
          durationMin: Math.max(2, Math.round(route.duration / 60))
        };
      }
    } catch {
      // Try next profile
    }
  }
  return null;
}

function applyPickupLocation(coords, addressText, regionText) {
  pickupCoords = coords;

  const pickupInput = document.getElementById('pickupInput');
  const regionLabel = document.getElementById('mapRegionLabel');
  if (pickupInput) pickupInput.value = addressText;
  if (regionLabel) regionLabel.textContent = regionText;

  updateMarkersAndRoute();
  if (!dropoffCoords) {
    flyToPickup3D(coords);
  }
}

function flyToPickup3D(coords) {
  if (!mapInstance) return;
  mapInstance.flyTo({
    center: coords,
    zoom: 17.2,
    pitch: 58,
    bearing: -20,
    speed: 1.05,
    curve: 1.4,
    essential: true
  });
}

async function updateMarkersAndRoute() {
  if (!mapInstance) return;

  if (pickupMarker) pickupMarker.remove();
  if (dropoffMarker) dropoffMarker.remove();

  const startTag = currentMode === 'enviar' ? 'Retirada' : 'Buscar aqui';
  const endTag = currentMode === 'enviar' ? 'Entrega' : 'Seu endereço';

  pickupMarker = new mapboxgl.Marker({
    element: createMarkerElement(startTag, false),
    anchor: 'center'
  })
    .setLngLat(pickupCoords)
    .addTo(mapInstance);

  const etaBadge = document.getElementById('mapEtaBadge');

  if (dropoffCoords) {
    dropoffMarker = new mapboxgl.Marker({
      element: createMarkerElement(endTag, true),
      anchor: 'bottom'
    })
      .setLngLat(dropoffCoords)
      .addTo(mapInstance);

    const realRoute = await fetchRealRoute(pickupCoords, dropoffCoords);

    if (mapLoaded && mapInstance.getSource('giro-route')) {
      // Anchor route directly to exact pickup house & exact dropoff pin (no gap to the street)
      const rawCoords = realRoute ? realRoute.geometry.coordinates : [];
      const fullCoords =
        rawCoords.length >= 2
          ? [pickupCoords, ...rawCoords, dropoffCoords]
          : [pickupCoords, dropoffCoords];

      const geometry = { type: 'LineString', coordinates: fullCoords };

      mapInstance.getSource('giro-route').setData({
        type: 'Feature',
        geometry
      });

      startRouteArrowAnimation(geometry.coordinates);

      const kmForCamera = realRoute
        ? realRoute.distanceKm
        : estimateDistanceKm(pickupCoords, dropoffCoords);

      const bounds = new mapboxgl.LngLatBounds();
      geometry.coordinates.forEach((coord) => bounds.extend(coord));
      const routeBearing = computeBearing(pickupCoords, dropoffCoords);
      const isMobile = window.innerWidth <= 768;

      // Adaptive pitch & padding so both 500m and 10km+ routes frame cleanly on every screen
      const targetPitch = kmForCamera > 5 ? 24 : kmForCamera > 1.8 ? 42 : 56;
      const targetBearing = kmForCamera > 5 ? 0 : routeBearing * 0.22;
      const targetPadding = isMobile
        ? { top: 48, bottom: 36, left: 32, right: 46 }
        : { top: 62, bottom: 54, left: 56, right: 68 };

      mapInstance.fitBounds(bounds, {
        padding: targetPadding,
        maxZoom: kmForCamera < 0.8 ? 17.6 : 16.8,
        pitch: targetPitch,
        bearing: targetBearing,
        duration: 1350,
        essential: true
      });
    }

    const km = realRoute ? realRoute.distanceKm : estimateDistanceKm(pickupCoords, dropoffCoords);
    const mins = realRoute ? realRoute.durationMin : Math.max(4, Math.round(km * 4.2));
    const fare = calculateBikeFare(km);
    const fareFormatted = formatBRL(fare);
    const kmFormatted = `${km.toFixed(1).replace('.', ',')} km`;
    const timeFormatted = formatDuration(mins);
    const tierLabel = getRouteTierLabel(km);

    if (etaBadge) {
      etaBadge.textContent = `${timeFormatted} · ${kmFormatted} · ${fareFormatted}`;
      etaBadge.hidden = false;
    }

    const priceBar = document.getElementById('routePriceBar');
    const priceValue = document.getElementById('routePriceValue');
    const priceMeta = document.getElementById('routePriceMeta');
    const priceNote = document.getElementById('routePriceNote');

    if (priceBar && priceValue && priceMeta && priceNote) {
      priceValue.textContent = fareFormatted;
      priceMeta.textContent = `${tierLabel} · ${kmFormatted} · ~${timeFormatted}`;
      if (km > BIKE_PRICING.maxBikeKm) {
        priceNote.textContent = `Acima de ${BIKE_PRICING.maxBikeKm} km: trajeto longo para bike, confirme com o ciclista.`;
        priceNote.classList.add('is-warning');
      } else {
        priceNote.textContent = '100% pago direto ao ciclista · sem taxas';
        priceNote.classList.remove('is-warning');
      }
      priceBar.hidden = false;
    }
  } else {
    stopRouteArrowAnimation();
    if (mapLoaded && mapInstance.getSource('giro-route')) {
      mapInstance.getSource('giro-route').setData({
        type: 'FeatureCollection',
        features: []
      });
    }
    if (etaBadge) {
      etaBadge.hidden = true;
    }
    const priceBar = document.getElementById('routePriceBar');
    if (priceBar) {
      priceBar.hidden = true;
    }
  }
}

/**
 * Draws a sleek filled GPS navigation arrow onto an offscreen canvas for Mapbox.
 */
function registerRouteArrowIcon() {
  if (!mapInstance || mapInstance.hasImage('giro-route-arrow')) return;
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Aerodynamic filled arrowhead pointing North (0 deg bearing)
  ctx.beginPath();
  ctx.moveTo(32, 10);
  ctx.lineTo(50, 48);
  ctx.lineTo(32, 39);
  ctx.lineTo(14, 48);
  ctx.closePath();

  // Crisp dark border for high contrast over the green route
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#080A08';
  ctx.lineWidth = 7;
  ctx.stroke();

  // Bright pure white fill
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();

  const imgData = ctx.getImageData(0, 0, size, size);
  mapInstance.addImage('giro-route-arrow', imgData, { pixelRatio: 2 });
}

/**
 * Precomputes cumulative segment lengths & bearings along the real street polyline.
 */
function buildRouteMetrics(coords) {
  const segments = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const len = estimateDistanceKm(a, b);
    if (len <= 0) continue;
    const bearing = computeCompassBearing(a, b);
    segments.push({ a, b, start: total, end: total + len, len, bearing });
    total += len;
  }
  return { segments, total };
}

function sampleRouteAt(metrics, fraction) {
  const target = Math.max(0, Math.min(1, fraction)) * metrics.total;
  for (let i = 0; i < metrics.segments.length; i++) {
    const seg = metrics.segments[i];
    if (target <= seg.end || i === metrics.segments.length - 1) {
      const t = seg.len > 0 ? Math.max(0, Math.min(1, (target - seg.start) / seg.len)) : 0;
      return {
        coord: [
          seg.a[0] + (seg.b[0] - seg.a[0]) * t,
          seg.a[1] + (seg.b[1] - seg.a[1]) * t
        ],
        bearing: seg.bearing
      };
    }
  }
  return null;
}

function computeCompassBearing([lng1, lat1], [lng2, lat2]) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function stopRouteArrowAnimation() {
  if (routeAnimFrame) {
    cancelAnimationFrame(routeAnimFrame);
    routeAnimFrame = null;
  }
  activeRouteMetrics = null;
  if (mapInstance && mapLoaded && mapInstance.getSource('giro-route-arrows')) {
    mapInstance.getSource('giro-route-arrows').setData({
      type: 'FeatureCollection',
      features: []
    });
  }
}

/**
 * Animates a continuous stream of directional arrows flowing from pickup to dropoff.
 */
function startRouteArrowAnimation(coords) {
  stopRouteArrowAnimation();
  if (!coords || coords.length < 2) return;

  activeRouteMetrics = buildRouteMetrics(coords);
  if (!activeRouteMetrics.total || !activeRouteMetrics.segments.length) return;

  // Adaptive arrow spacing & speed so long routes stay smooth and never look crowded
  const dist = activeRouteMetrics.total;
  const arrowCount = dist > 6 ? 10 : Math.max(6, Math.min(12, Math.round(dist * 7)));
  const cycleMs = Math.min(7200, Math.max(2600, Math.round(dist * 1700)));
  let startTime = null;

  const tick = (now) => {
    if (!activeRouteMetrics || !mapInstance || !mapLoaded) return;
    if (!startTime) startTime = now;
    const progress = ((now - startTime) % cycleMs) / cycleMs;

    const features = [];
    for (let i = 0; i < arrowCount; i++) {
      const f = (progress + i / arrowCount) % 1;
      // Smooth fade-in at pickup and fade-out near dropoff
      const edgeFade = Math.min(1, f * 10, (1 - f) * 10);
      const sample = sampleRouteAt(activeRouteMetrics, f);
      if (sample) {
        features.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: sample.coord },
          properties: {
            bearing: sample.bearing,
            opacity: Number((edgeFade * 0.96).toFixed(2))
          }
        });
      }
    }

    const src = mapInstance.getSource('giro-route-arrows');
    if (src) {
      src.setData({ type: 'FeatureCollection', features });
    }

    routeAnimFrame = requestAnimationFrame(tick);
  };

  routeAnimFrame = requestAnimationFrame(tick);
}

function computeBearing([lng1, lat1], [lng2, lat2]) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLng = toRad(lng2 - lng1);
  const y = Math.sin(dLng) * Math.cos(toRad(lat2));
  const x =
    Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
    Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 - 180;
}

function estimateDistanceKm([lng1, lat1], [lng2, lat2]) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Mode tabs, region switcher, destination geocoding, and "Solicitar entregador" -> Auth view.
 */
function initRouteControls() {
  const modeTabs = document.querySelectorAll('.mode-tab');
  const routeCtaLabel = document.getElementById('routeCtaLabel');
  modeTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      currentMode = tab.getAttribute('data-mode');
      modeTabs.forEach((t) => {
        const active = t === tab;
        t.classList.toggle('is-active', active);
        t.setAttribute('aria-selected', String(active));
      });
      if (routeCtaLabel) {
        routeCtaLabel.textContent =
          currentMode === 'enviar'
            ? 'Solicitar entregador (lojas)'
            : 'Pedir em comércios cadastrados';
      }
      updateMarkersAndRoute();
    });
  });

  document.getElementById('citySwitchBtn')?.addEventListener('click', () => {
    currentRegionIndex = (currentRegionIndex + 1) % REGIONS.length;
    dropoffCoords = null;
    const dropoffInput = document.getElementById('dropoffInput');
    if (dropoffInput) dropoffInput.value = '';
    const reg = REGIONS[currentRegionIndex];
    applyPickupLocation(reg.pickup, reg.pickupLabel, reg.name);
  });

  // Real-time address autocomplete for both Pickup and Dropoff inputs
  const pickupInput = document.getElementById('pickupInput');
  const dropoffInput = document.getElementById('dropoffInput');
  const suggestionsEl = document.getElementById('addressSuggestions');

  let activeField = null; // 'pickup' | 'dropoff'
  let currentSuggestions = [];
  let highlightedIndex = -1;
  let debounceTimer = null;
  let requestSeq = 0;

  const hideSuggestions = () => {
    if (!suggestionsEl) return;
    suggestionsEl.hidden = true;
    suggestionsEl.innerHTML = '';
    currentSuggestions = [];
    highlightedIndex = -1;
  };

  const applySuggestion = (item) => {
    if (!item) return;
    if (activeField === 'pickup') {
      pickupCoords = item.coords;
      if (pickupInput) pickupInput.value = item.label;
      const regionLabel = document.getElementById('mapRegionLabel');
      if (regionLabel && item.sub) {
        regionLabel.textContent = item.sub.split(',')[0].trim();
      }
      updateMarkersAndRoute();
      if (!dropoffCoords) flyToPickup3D(pickupCoords);
    } else if (activeField === 'dropoff') {
      dropoffCoords = item.coords;
      if (dropoffInput) dropoffInput.value = item.label;
      updateMarkersAndRoute();
    }
    hideSuggestions();
  };

  const renderSuggestions = (items) => {
    if (!suggestionsEl) return;
    currentSuggestions = items;
    highlightedIndex = -1;

    if (!items.length) {
      hideSuggestions();
      return;
    }

    suggestionsEl.innerHTML = items
      .map(
        (item, idx) => `
          <li class="suggestion-item" role="option" data-suggestion-idx="${idx}">
            <svg class="suggestion-pin" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"></path>
              <circle cx="12" cy="10" r="3"></circle>
            </svg>
            <div class="suggestion-text">
              <span class="suggestion-main">${escapeHtml(item.main)}</span>
              ${item.sub ? `<span class="suggestion-sub">${escapeHtml(item.sub)}</span>` : ''}
            </div>
          </li>
        `
      )
      .join('');

    suggestionsEl.hidden = false;

    suggestionsEl.querySelectorAll('.suggestion-item').forEach((li) => {
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const idx = Number(li.getAttribute('data-suggestion-idx'));
        applySuggestion(currentSuggestions[idx]);
      });
    });
  };

  const updateHighlight = () => {
    if (!suggestionsEl) return;
    suggestionsEl.querySelectorAll('.suggestion-item').forEach((li, idx) => {
      li.classList.toggle('is-active', idx === highlightedIndex);
    });
  };

  const bindAutocomplete = (inputEl, fieldKey) => {
    if (!inputEl) return;

    inputEl.addEventListener('focus', () => {
      activeField = fieldKey;
    });

    inputEl.addEventListener('input', () => {
      activeField = fieldKey;
      const query = inputEl.value.trim();

      if (debounceTimer) clearTimeout(debounceTimer);

      if (query.length < 2) {
        hideSuggestions();
        if (fieldKey === 'dropoff' && query.length === 0) {
          dropoffCoords = null;
          updateMarkersAndRoute();
          flyToPickup3D(pickupCoords);
        }
        return;
      }

      const seq = ++requestSeq;
      debounceTimer = setTimeout(async () => {
        const results = await fetchAddressSuggestions(query, pickupCoords);
        if (seq !== requestSeq) return;
        renderSuggestions(results);
      }, 220);
    });

    inputEl.addEventListener('keydown', async (e) => {
      if (e.key === 'ArrowDown' && currentSuggestions.length) {
        e.preventDefault();
        highlightedIndex = (highlightedIndex + 1) % currentSuggestions.length;
        updateHighlight();
      } else if (e.key === 'ArrowUp' && currentSuggestions.length) {
        e.preventDefault();
        highlightedIndex =
          (highlightedIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
        updateHighlight();
      } else if (e.key === 'Escape') {
        hideSuggestions();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (highlightedIndex >= 0 && currentSuggestions[highlightedIndex]) {
          applySuggestion(currentSuggestions[highlightedIndex]);
        } else if (currentSuggestions[0]) {
          applySuggestion(currentSuggestions[0]);
        } else {
          const query = inputEl.value.trim();
          if (query.length >= 2) {
            const first = await forwardGeocode(query, pickupCoords);
            if (first) applySuggestion(first);
          }
        }
      }
    });

    inputEl.addEventListener('blur', () => {
      setTimeout(hideSuggestions, 150);
    });
  };

  bindAutocomplete(pickupInput, 'pickup');
  bindAutocomplete(dropoffInput, 'dropoff');

  // Clicking "Solicitar entregador" opens the clean Login / Register flow
  document.getElementById('requestDeliveryBtn')?.addEventListener('click', () => {
    openAuthScreen('login');
  });
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Clicking a category card selects that item type and scrolls to top.
 */
function initCategoryPresets() {
  const cards = document.querySelectorAll('.category-card[data-preset-item]');
  const select = document.getElementById('itemTypeSelect');
  if (!cards.length || !select) return;

  cards.forEach((card) => {
    card.addEventListener('click', () => {
      const value = card.getAttribute('data-preset-item');
      select.value = value;
      cards.forEach((c) => c.classList.remove('is-selected'));
      card.classList.add('is-selected');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

/**
 * Dedicated "Trabalhe conosco" overlay view (Ciclistas, Donos de mercados, Como funciona).
 */
function initPartnerView() {
  const partnerView = document.getElementById('partnerView');
  if (!partnerView) return;

  const tabs = partnerView.querySelectorAll('[data-partner-tab]');
  const panels = partnerView.querySelectorAll('[data-partner-panel]');

  const activateTab = (tabName) => {
    tabs.forEach((t) => {
      const active = t.getAttribute('data-partner-tab') === tabName;
      t.classList.toggle('is-active', active);
      t.setAttribute('aria-selected', String(active));
    });
    panels.forEach((p) => {
      p.classList.toggle('is-active', p.getAttribute('data-partner-panel') === tabName);
    });
    const scrollBox = partnerView.querySelector('.partner-scroll');
    if (scrollBox) scrollBox.scrollTop = 0;
  };

  const openPartner = (tabName = 'ciclistas') => {
    activateTab(tabName);
    partnerView.classList.add('is-open');
    partnerView.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
  };

  const closePartner = () => {
    partnerView.classList.remove('is-open');
    partnerView.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('no-scroll');
  };

  document.querySelectorAll('[data-open-partner]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openPartner(btn.getAttribute('data-open-partner') || 'ciclistas');
    });
  });

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      activateTab(tab.getAttribute('data-partner-tab'));
    });
  });

  document.getElementById('closePartnerView')?.addEventListener('click', closePartner);
  document.getElementById('partnerLogoBack')?.addEventListener('click', closePartner);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && partnerView.classList.contains('is-open')) {
      const authView = document.getElementById('authView');
      const modal = document.getElementById('giroModal');
      if (
        (!authView || !authView.classList.contains('is-open')) &&
        (!modal || !modal.classList.contains('is-open'))
      ) {
        closePartner();
      }
    }
  });
}

/**
 * Clean Step-by-Step Login, Registration (Client / Bike / Store), Live Camera & Persistent Analysis.
 */
const ANALYSIS_STORAGE_KEY = 'giro_pending_analysis_v1';
const REGISTRATIONS_KEY = 'giro_registrations_v1';
const BLOCKED_CPFS_KEY = 'giro_blocked_cpfs_v1';
const ACCOUNTS_KEY = 'giro_accounts_v1';
let openAuthScreen = () => {};

function saveLocalAccount(account) {
  try {
    const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    const next = Array.isArray(list) ? list : [];
    const key = String(account.contact || '').trim().toLowerCase();
    const filtered = next.filter((a) => String(a.contact || '').trim().toLowerCase() !== key);
    filtered.unshift(account);
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(filtered));
  } catch {
    // Ignore
  }
}

function findLocalAccount(contact, password) {
  try {
    const list = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || '[]');
    if (!Array.isArray(list)) return null;
    const key = String(contact || '').trim().toLowerCase();
    return list.find(
      (a) => String(a.contact || '').trim().toLowerCase() === key && String(a.password) === String(password)
    );
  } catch {
    return null;
  }
}

function findLatestRegistration(account) {
  try {
    const list = JSON.parse(localStorage.getItem(REGISTRATIONS_KEY) || '[]');
    if (!Array.isArray(list)) return null;
    const cpfDigits = String(account.cpf || '').replace(/\D/g, '');
    return list.find(
      (r) =>
        (account.regId && r.id === account.regId) ||
        (cpfDigits && String(r.cpf || '').replace(/\D/g, '') === cpfDigits)
    );
  } catch {
    return null;
  }
}

function getBlockedCpfInfo(cpfRaw) {
  try {
    const digits = String(cpfRaw || '').replace(/\D/g, '');
    if (!digits) return null;
    const map = JSON.parse(localStorage.getItem(BLOCKED_CPFS_KEY) || '{}');
    const info = map[digits];
    if (info && info.blockedUntil && info.blockedUntil > Date.now()) {
      return info;
    }
  } catch {
    // Ignore
  }
  return null;
}

function appendRegistrationToAdmin(record) {
  try {
    const list = JSON.parse(localStorage.getItem(REGISTRATIONS_KEY) || '[]');
    const next = Array.isArray(list) ? list : [];
    next.unshift(record);
    localStorage.setItem(REGISTRATIONS_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function initAuthFlow() {
  const authView = document.getElementById('authView');
  const authForm = document.getElementById('authForm');
  if (!authView || !authForm) return;

  const steps = Array.from(authView.querySelectorAll('[data-auth-step]'));
  const capturedPhotos = { bike: null, rider: null, store: null };
  let activeStream = null;
  let activeCameraKey = null;

  const stopCamera = () => {
    if (activeStream) {
      activeStream.getTracks().forEach((t) => t.stop());
      activeStream = null;
    }
    activeCameraKey = null;
  };

  const getPendingAnalysis = () => {
    try {
      const raw = localStorage.getItem(ANALYSIS_STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  };

  const savePendingAnalysis = (payload) => {
    try {
      localStorage.setItem(ANALYSIS_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  };

  const clearPendingAnalysis = () => {
    try {
      localStorage.removeItem(ANALYSIS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const populateAnalysisScreen = (record) => {
    const titleEl = document.getElementById('analysisTitle');
    const subEl = document.getElementById('analysisSubtitle');
    const profileMetaEl = document.getElementById('analysisProfileMeta');
    const photoMetaEl = document.getElementById('analysisPhotoMeta');
    const thirdIconEl = document.getElementById('analysisThirdIcon');
    const thirdTitleEl = document.getElementById('analysisThirdTitle');
    const appMetaEl = document.getElementById('analysisAppMeta');
    const downloadRow = document.getElementById('appDownloadRow');
    const appNotice = document.getElementById('appDownloadNotice');
    if (appNotice) appNotice.hidden = true;

    if (record.status === 'aprovado') {
      if (titleEl) titleEl.textContent = 'Cadastro aprovado!';
      if (subEl) {
        subEl.textContent =
          record.role === 'bike'
            ? 'Sua bike e seus documentos foram verificados. Agora você já pode baixar o aplicativo GIRO e começar a pedalar.'
            : 'Sua loja foi aprovada. Baixe o aplicativo GIRO para receber pedidos e chamar ciclistas.';
      }
      if (thirdIconEl) thirdIconEl.src = 'assets/icons/illo-phone.svg';
      if (thirdTitleEl) thirdTitleEl.textContent = 'Baixe o aplicativo GIRO';
      if (appMetaEl) {
        appMetaEl.textContent = 'Seu acesso no aplicativo está liberado';
      }
      if (downloadRow) downloadRow.hidden = false;
      return;
    }

    if (record.status === 'reprovado') {
      const untilStr = record.blockedUntil
        ? new Date(record.blockedUntil).toLocaleDateString('pt-BR')
        : '90 dias';
      if (titleEl) titleEl.textContent = 'Cadastro reprovado';
      if (subEl) {
        subEl.textContent = `Motivo: ${record.rejectionReason || 'Não aprovado na verificação'}. O CPF informado ficará retido por 90 dias (até ${untilStr}).`;
      }
      if (thirdIconEl) thirdIconEl.src = 'assets/icons/illo-shield.svg';
      if (thirdTitleEl) thirdTitleEl.textContent = 'CPF retido por 90 dias';
      if (appMetaEl) {
        appMetaEl.textContent = `Novo cadastro liberado somente após ${untilStr}`;
      }
      if (downloadRow) downloadRow.hidden = true;
      return;
    }

    if (record.role === 'bike') {
      if (titleEl) titleEl.textContent = 'Cadastro da bike em análise';
      if (subEl) {
        subEl.textContent =
          'Estamos verificando seus dados, a foto da bicicleta e a foto do condutor. O acesso ao aplicativo será liberado apenas após a verificação.';
      }
      if (profileMetaEl) {
        const minorTag = record.age && Number(record.age) < 18 ? ' · Menor com validação de responsável' : '';
        profileMetaEl.textContent = `${record.name} · ${record.age} anos${minorTag}`;
      }
      if (photoMetaEl) {
        photoMetaEl.textContent = 'Foto da bike e foto do condutor capturadas pela câmera';
      }
      if (thirdIconEl) thirdIconEl.src = 'assets/icons/illo-shield.svg';
      if (thirdTitleEl) thirdTitleEl.textContent = 'Aplicativo liberado após verificação';
      if (appMetaEl) {
        appMetaEl.textContent = 'Não há funções no site. Assim que sua bike for aprovada, o link para baixar o app será liberado';
      }
      if (downloadRow) downloadRow.hidden = true;
    } else {
      if (titleEl) titleEl.textContent = 'Cadastro da loja em análise';
      if (subEl) {
        subEl.textContent =
          'Estamos conferindo o responsável, o endereço e a foto do seu negócio. A loja não possui funções no site — baixe o app GIRO para receber pedidos e chamar ciclistas.';
      }
      if (profileMetaEl) {
        profileMetaEl.textContent = `${record.storeName} · Resp.: ${record.ownerName}`;
      }
      if (photoMetaEl) {
        photoMetaEl.textContent = `${record.address} · Foto capturada pela câmera`;
      }
      if (thirdIconEl) thirdIconEl.src = 'assets/icons/illo-phone.svg';
      if (thirdTitleEl) thirdTitleEl.textContent = 'Baixe o aplicativo GIRO';
      if (appMetaEl) {
        appMetaEl.textContent = 'Pelo app GIRO você recebe pedidos dos clientes (valor e endereço) e solicita o ciclista';
      }
      if (downloadRow) downloadRow.hidden = false;
    }
  };

  const startLiveCamera = async (cameraKey, facingMode) => {
    stopCamera();
    const videoEl = authView.querySelector(`[data-camera-video="${cameraKey}"]`);
    const previewEl = authView.querySelector(`[data-camera-preview="${cameraKey}"]`);
    const placeholderEl = authView.querySelector(`[data-camera-placeholder="${cameraKey}"]`);
    const captureBtn = authView.querySelector(`[data-camera-capture="${cameraKey}"]`);
    const retakeBtn = authView.querySelector(`[data-camera-retake="${cameraKey}"]`);

    // If photo was already captured, show preview
    if (capturedPhotos[cameraKey]) {
      if (videoEl) videoEl.hidden = true;
      if (placeholderEl) placeholderEl.hidden = true;
      if (previewEl) {
        previewEl.src = capturedPhotos[cameraKey];
        previewEl.hidden = false;
      }
      if (captureBtn) captureBtn.hidden = true;
      if (retakeBtn) retakeBtn.hidden = false;
      return;
    }

    if (previewEl) previewEl.hidden = true;
    if (captureBtn) captureBtn.hidden = false;
    if (retakeBtn) retakeBtn.hidden = true;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (placeholderEl) {
        placeholderEl.hidden = false;
        placeholderEl.querySelector('span').textContent = 'Toque em "Tirar foto" para abrir a câmera';
      }
      return;
    }

    try {
      activeStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: facingMode || 'environment' } },
        audio: false
      });
      activeCameraKey = cameraKey;
      if (videoEl) {
        videoEl.srcObject = activeStream;
        videoEl.hidden = false;
      }
      if (placeholderEl) placeholderEl.hidden = true;
    } catch {
      if (videoEl) videoEl.hidden = true;
      if (placeholderEl) {
        placeholderEl.hidden = false;
        placeholderEl.querySelector('span').textContent =
          'Permita a câmera ou toque em "Tirar foto"';
      }
    }
  };

  const clearErrors = () => {
    authView.querySelectorAll('.auth-error').forEach((el) => {
      el.textContent = '';
    });
  };

  const setError = (stepKey, message) => {
    const err = authView.querySelector(`[data-error-for="${stepKey}"]`);
    if (err) err.textContent = message;
  };

  const showStep = (stepName) => {
    clearErrors();
    stopCamera();

    steps.forEach((step) => {
      const active = step.getAttribute('data-auth-step') === stepName;
      step.classList.toggle('is-active', active);
      if (active) {
        // Auto-fill store address from detected user location
        if (stepName === 'store-address') {
          const storeAddr = document.getElementById('storeAddressInput');
          const mainPickup = document.getElementById('pickupInput')?.value.trim();
          if (storeAddr && !storeAddr.value.trim() && mainPickup && !mainPickup.startsWith('Localizando')) {
            storeAddr.value = mainPickup;
          }
        }

        // Auto-start live camera on camera steps
        const camKey = step.getAttribute('data-camera-step');
        if (camKey) {
          startLiveCamera(camKey, step.getAttribute('data-facing'));
        } else {
          const input = step.querySelector('input:not([type="file"])');
          if (input) setTimeout(() => input.focus(), 60);
        }
      }
    });
  };

  openAuthScreen = (initialMode = 'login') => {
    const pending = getPendingAnalysis();
    if (pending && (pending.status === 'em_analise' || pending.status === 'aprovado' || pending.status === 'reprovado')) {
      populateAnalysisScreen(pending);
      showStep('analysis-pending');
    } else {
      authForm.reset();
      capturedPhotos.bike = null;
      capturedPhotos.rider = null;
      capturedPhotos.store = null;

      const stepMap = {
        login: 'login-contact',
        register: 'register-role',
        'register-bike': 'bike-name',
        'register-store': 'store-name',
        'register-client': 'client-name'
      };
      showStep(stepMap[initialMode] || 'login-contact');
    }

    authView.classList.add('is-open');
    authView.setAttribute('aria-hidden', 'false');
    document.body.classList.add('no-scroll');
  };

  const closeAuth = () => {
    stopCamera();
    authView.classList.remove('is-open');
    authView.setAttribute('aria-hidden', 'true');
    const partnerOpen = document.getElementById('partnerView')?.classList.contains('is-open');
    if (!partnerOpen) {
      document.body.classList.remove('no-scroll');
    }
  };

  // CPF input mask (000.000.000-00)
  authView.querySelectorAll('[data-mask="cpf"]').forEach((input) => {
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '').slice(0, 11);
      let formatted = digits;
      if (digits.length > 9) {
        formatted = `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`;
      } else if (digits.length > 6) {
        formatted = `${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6)}`;
      } else if (digits.length > 3) {
        formatted = `${digits.slice(0, 3)}.${digits.slice(3)}`;
      }
      input.value = formatted;
    });
  });

  // Minor age friendly hint (permits minors >= 14)
  const bikeAgeInput = document.getElementById('bikeAgeInput');
  const bikeMinorHint = document.getElementById('bikeMinorHint');
  bikeAgeInput?.addEventListener('input', () => {
    const age = Number(bikeAgeInput.value);
    if (bikeMinorHint) {
      bikeMinorHint.hidden = !(age >= 14 && age < 18);
    }
  });

  // Store GPS auto-pull button
  document.getElementById('storeUseGpsBtn')?.addEventListener('click', () => {
    const storeAddr = document.getElementById('storeAddressInput');
    if (!navigator.geolocation) return;
    if (storeAddr) storeAddr.value = 'Localizando sua rua...';
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        const geo = await reverseGeocode([pos.coords.longitude, pos.coords.latitude]);
        if (storeAddr) storeAddr.value = geo.fullAddress;
      },
      () => {
        if (storeAddr) storeAddr.value = document.getElementById('pickupInput')?.value || '';
      },
      { enableHighAccuracy: true, timeout: 6500 }
    );
  });

  // Camera capture & retake controls (camera only, never gallery)
  authView.querySelectorAll('[data-camera-capture]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-camera-capture');
      const videoEl = authView.querySelector(`[data-camera-video="${key}"]`);
      const previewEl = authView.querySelector(`[data-camera-preview="${key}"]`);
      const placeholderEl = authView.querySelector(`[data-camera-placeholder="${key}"]`);
      const retakeBtn = authView.querySelector(`[data-camera-retake="${key}"]`);
      const fallbackInput = authView.querySelector(`[data-camera-fallback="${key}"]`);

      if (activeStream && activeCameraKey === key && videoEl && videoEl.videoWidth > 0) {
        const canvas = document.createElement('canvas');
        canvas.width = videoEl.videoWidth;
        canvas.height = videoEl.videoHeight;
        canvas.getContext('2d').drawImage(videoEl, 0, 0);
        capturedPhotos[key] = canvas.toDataURL('image/jpeg', 0.82);

        stopCamera();
        videoEl.hidden = true;
        if (placeholderEl) placeholderEl.hidden = true;
        if (previewEl) {
          previewEl.src = capturedPhotos[key];
          previewEl.hidden = false;
        }
        btn.hidden = true;
        if (retakeBtn) retakeBtn.hidden = false;
        clearErrors();
      } else if (fallbackInput) {
        fallbackInput.click();
      }
    });
  });

  authView.querySelectorAll('[data-camera-fallback]').forEach((fileInput) => {
    fileInput.addEventListener('change', () => {
      const key = fileInput.getAttribute('data-camera-fallback');
      const file = fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        capturedPhotos[key] = reader.result;
        const previewEl = authView.querySelector(`[data-camera-preview="${key}"]`);
        const placeholderEl = authView.querySelector(`[data-camera-placeholder="${key}"]`);
        const captureBtn = authView.querySelector(`[data-camera-capture="${key}"]`);
        const retakeBtn = authView.querySelector(`[data-camera-retake="${key}"]`);
        if (placeholderEl) placeholderEl.hidden = true;
        if (previewEl) {
          previewEl.src = capturedPhotos[key];
          previewEl.hidden = false;
        }
        if (captureBtn) captureBtn.hidden = true;
        if (retakeBtn) retakeBtn.hidden = false;
        clearErrors();
      };
      reader.readAsDataURL(file);
    });
  });

  authView.querySelectorAll('[data-camera-retake]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-camera-retake');
      const step = btn.closest('[data-camera-step]');
      capturedPhotos[key] = null;
      startLiveCamera(key, step?.getAttribute('data-facing'));
    });
  });

  // Role selection buttons
  authView.querySelectorAll('[data-start-role]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const role = btn.getAttribute('data-start-role');
      if (role === 'bike') showStep('bike-name');
      else if (role === 'store') showStep('store-name');
      else showStep('client-name');
    });
  });

  // Triggers across the page
  document.querySelectorAll('[data-open-auth]').forEach((btn) => {
    btn.addEventListener('click', () => {
      openAuthScreen(btn.getAttribute('data-open-auth') || 'login');
    });
  });

  // Direct navigation links (Back / Switch)
  authView.querySelectorAll('[data-auth-goto]').forEach((btn) => {
    btn.addEventListener('click', () => {
      showStep(btn.getAttribute('data-auth-goto'));
    });
  });

  // Validated next-step buttons
  authView.querySelectorAll('[data-auth-next]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const currentStepEl = btn.closest('[data-auth-step]');
      const currentKey = currentStepEl?.getAttribute('data-auth-step');
      const nextKey = btn.getAttribute('data-auth-next');

      // Camera step validation
      const camKey = currentStepEl?.getAttribute('data-camera-step');
      if (camKey) {
        if (!capturedPhotos[camKey]) {
          setError(currentKey, 'Tire a foto usando a câmera para continuar.');
          return;
        }
        showStep(nextKey);
        return;
      }

      const input = currentStepEl?.querySelector('input:not([type="file"])');
      const value = input?.value.trim() || '';

      if (!value) {
        setError(currentKey, 'Preencha este campo para continuar.');
        input?.focus();
        return;
      }

      if (input?.getAttribute('data-mask') === 'cpf') {
        const digits = value.replace(/\D/g, '');
        if (digits.length !== 11) {
          setError(currentKey, 'Informe um CPF válido com 11 números.');
          input?.focus();
          return;
        }
        const blocked = getBlockedCpfInfo(digits);
        if (blocked) {
          const untilDate = new Date(blocked.blockedUntil).toLocaleDateString('pt-BR');
          setError(
            currentKey,
            `CPF retido por 90 dias até ${untilDate}. Motivo: ${blocked.reason}`
          );
          input?.focus();
          return;
        }
      }

      if (currentKey === 'bike-age') {
        const age = Number(value);
        if (!Number.isFinite(age) || age < 14 || age > 90) {
          setError(currentKey, 'Informe uma idade válida (a partir de 14 anos).');
          input?.focus();
          return;
        }
      }

      if (currentKey === 'login-contact') {
        const echo = document.getElementById('loginContactEcho');
        if (echo) echo.textContent = `Entrando como ${value}`;
      }

      showStep(nextKey);
    });
  });

  // Final step submit
  authView.querySelectorAll('[data-auth-finish]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-auth-finish');
      const currentStepEl = btn.closest('[data-auth-step]');
      const currentKey = currentStepEl?.getAttribute('data-auth-step');
      const input = currentStepEl?.querySelector('input');
      const password = input?.value || '';

      if (mode !== 'login' && password.length < 8) {
        setError(currentKey, 'A senha precisa ter pelo menos 8 caracteres.');
        input?.focus();
        return;
      }

      if (mode === 'login' && !password.trim()) {
        setError(currentKey, 'Digite sua senha para entrar.');
        input?.focus();
        return;
      }

      // Unified login routing by user role (Admin, Ciclista, Loja, Cliente)
      if (mode === 'login') {
        const cfg = window.GIRO_CONFIG || {};
        const typedContact = (document.getElementById('loginContactInput')?.value || '')
          .trim()
          .toLowerCase();

        // 1. Admin -> Painel Admin
        if (
          cfg.adminEmail &&
          cfg.adminPassword &&
          typedContact === String(cfg.adminEmail).trim().toLowerCase() &&
          password === String(cfg.adminPassword)
        ) {
          sessionStorage.setItem('giro_admin_session_v1', 'ok');
          window.location.href = 'admin.html';
          return;
        }

        // 1b. Configured demo Store -> Painel do Lojista
        if (
          cfg.storeEmail &&
          cfg.storePassword &&
          typedContact === String(cfg.storeEmail).trim().toLowerCase() &&
          password === String(cfg.storePassword)
        ) {
          sessionStorage.setItem(
            'giro_store_session_v1',
            JSON.stringify({ storeName: cfg.storeName || 'Padaria Central' })
          );
          window.location.href = 'loja.html';
          return;
        }

        // 2. Registered local accounts -> Route to each role's screen
        const acc = findLocalAccount(typedContact, password);
        if (acc) {
          if (acc.role === 'bike') {
            const latest = findLatestRegistration(acc) || acc;
            savePendingAnalysis(latest);
            populateAnalysisScreen(latest);
            showStep('analysis-pending');
            return;
          }
          if (acc.role === 'store') {
            sessionStorage.setItem(
              'giro_store_session_v1',
              JSON.stringify({
                storeName: acc.storeName || 'Sua Loja',
                address: acc.address || ''
              })
            );
            window.location.href = 'loja.html';
            return;
          }
          const doneTitle = document.getElementById('authDoneTitle');
          const doneDesc = document.getElementById('authDoneDesc');
          const firstName = (acc.name || 'você').split(/\s+/)[0];
          if (doneTitle) doneTitle.textContent = `Olá, ${firstName}.`;
          if (doneDesc) {
            doneDesc.textContent =
              'Como cliente, você pede produtos diretamente dos comércios cadastrados da cidade e o comércio aciona um ciclista do GIRO.';
          }
          showStep('auth-done');
          return;
        }

        setError(currentKey, 'Telefone/e-mail ou senha não encontrados.');
        input?.focus();
        return;
      }

      if (mode === 'bike') {
        const record = {
          id: `reg-bike-${Date.now()}`,
          role: 'bike',
          status: 'em_analise',
          name: document.getElementById('bikeNameInput')?.value.trim() || 'Ciclista',
          cpf: document.getElementById('bikeCpfInput')?.value.trim() || '',
          age: document.getElementById('bikeAgeInput')?.value.trim() || '',
          contact: document.getElementById('bikeContactInput')?.value.trim() || '',
          photos: [
            { label: 'Foto da bicicleta (câmera)', src: capturedPhotos.bike || 'assets/icons/illo-bike.svg' },
            { label: 'Foto do condutor (câmera)', src: capturedPhotos.rider || 'assets/icons/illo-user.svg' }
          ],
          createdAt: Date.now()
        };
        appendRegistrationToAdmin(record);
        saveLocalAccount({
          role: 'bike',
          regId: record.id,
          name: record.name,
          cpf: record.cpf,
          age: record.age,
          contact: record.contact,
          password
        });
        savePendingAnalysis(record);
        populateAnalysisScreen(record);
        showStep('analysis-pending');
        return;
      }

      if (mode === 'store') {
        const record = {
          id: `reg-store-${Date.now()}`,
          role: 'store',
          status: 'ativo',
          storeName: document.getElementById('storeNameInput')?.value.trim() || 'Sua loja',
          ownerName: document.getElementById('storeOwnerInput')?.value.trim() || 'Responsável',
          cpf: document.getElementById('storeCpfInput')?.value.trim() || '',
          address: document.getElementById('storeAddressInput')?.value.trim() || '',
          photos: [
            { label: 'Foto da loja (câmera)', src: capturedPhotos.store || 'assets/images/store-padaria.jpg' }
          ],
          createdAt: Date.now()
        };
        appendRegistrationToAdmin(record);
        saveLocalAccount({
          role: 'store',
          regId: record.id,
          storeName: record.storeName,
          ownerName: record.ownerName,
          cpf: record.cpf,
          address: record.address,
          contact: record.cpf,
          password
        });

        sessionStorage.setItem(
          'giro_store_session_v1',
          JSON.stringify({ storeName: record.storeName, address: record.address })
        );
        window.location.href = 'loja.html';
        return;
      }

      const doneTitle = document.getElementById('authDoneTitle');
      const doneDesc = document.getElementById('authDoneDesc');

      if (mode === 'client') {
        const name = document.getElementById('clientNameInput')?.value.trim() || 'você';
        const contact = document.getElementById('clientContactInput')?.value.trim() || '';
        saveLocalAccount({ role: 'client', name, contact, password });
        const firstName = name.split(/\s+/)[0];
        if (doneTitle) doneTitle.textContent = `Bem-vindo ao GIRO, ${firstName}.`;
        if (doneDesc) {
          doneDesc.textContent =
            'Como cliente, você solicita produtos diretamente dos comércios cadastrados da cidade. O dono da loja recebe seu pedido com valor e endereço e chama um ciclista do GIRO para entregar.';
        }
      }

      showStep('auth-done');
    });
  });

  // Allow pressing Enter inside text inputs to trigger that step's primary button
  authForm.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const activeStep = authView.querySelector('.auth-step.is-active');
      const primaryBtn = activeStep?.querySelector('.auth-btn-primary');
      primaryBtn?.click();
    }
  });

  // Honest feedback for App Download buttons (no fake external link)
  authView.querySelectorAll('[data-app-store]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const platform = btn.getAttribute('data-app-store') === 'ios' ? 'App Store (iOS)' : 'Google Play (Android)';
      const notice = document.getElementById('appDownloadNotice');
      if (notice) {
        notice.textContent = `O aplicativo GIRO para ${platform} estará disponível para download no lançamento oficial da sua região.`;
        notice.hidden = false;
      }
    });
  });

  document.getElementById('closeAuthView')?.addEventListener('click', closeAuth);
  document.getElementById('authLogoBack')?.addEventListener('click', closeAuth);
  document.getElementById('authDoneClose')?.addEventListener('click', closeAuth);
  document.getElementById('analysisBackHome')?.addEventListener('click', closeAuth);

  document.getElementById('analysisResetBtn')?.addEventListener('click', () => {
    clearPendingAnalysis();
    authForm.reset();
    showStep('login-contact');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && authView.classList.contains('is-open')) {
      closeAuth();
    }
  });
}

/**
 * Clean informational modal for Legal links (Termos de uso / Privacidade).
 */
function initModal() {
  const modal = document.getElementById('giroModal');
  if (!modal) return;

  const badgeEl = document.getElementById('modalBadge');
  const titleEl = document.getElementById('modalTitle');
  const descEl = document.getElementById('modalDesc');
  const detailsEl = document.getElementById('modalDetails');
  const closeBtn = document.getElementById('modalClose');
  const dismissBtn = document.getElementById('modalDismiss');

  const content = {
    termos: {
      badge: 'Institucional',
      title: 'Termos de uso',
      desc: 'O GIRO conecta ciclistas independentes, comércios locais de volumes leves e usuários finais para entregas urbanas rápidas.',
      rows: [
        { label: 'Autonomia e ganho real', text: 'Ciclistas decidem livremente quais entregas realizar e recebem 100% do valor direto do cliente, sem taxas.' },
        { label: 'Clareza', text: 'Informações de rota e valores são apresentadas antes de cada confirmação.' }
      ]
    },
    privacidade: {
      badge: 'Institucional',
      title: 'Política de privacidade',
      desc: 'Seus dados são utilizados exclusivamente para roteirização, segurança das entregas e conformidade com a LGPD.',
      rows: [
        { label: 'Localização', text: 'Usada somente durante trajetos ativos para acompanhamento da entrega.' },
        { label: 'Proteção', text: 'Não comercializamos dados pessoais de usuários, ciclistas ou estabelecimentos.' }
      ]
    }
  };

  const openModal = (mode) => {
    const data = content[mode] || content.termos;
    badgeEl.textContent = data.badge;
    titleEl.textContent = data.title;
    descEl.textContent = data.desc;

    detailsEl.innerHTML = (data.rows || [])
      .map(
        (r) =>
          `<div class="modal-detail-row"><strong>${r.label}</strong><span>${r.text}</span></div>`
      )
      .join('');

    modal.classList.add('is-open');
    modal.setAttribute('aria-hidden', 'false');
    closeBtn.focus();
  };

  const closeModal = () => {
    modal.classList.remove('is-open');
    modal.setAttribute('aria-hidden', 'true');
  };

  document.querySelectorAll('[data-open-modal]').forEach((trigger) => {
    trigger.addEventListener('click', () => {
      openModal(trigger.getAttribute('data-open-modal'));
    });
  });

  closeBtn.addEventListener('click', closeModal);
  dismissBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', (e) => {
    if (e.target === modal) closeModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal.classList.contains('is-open')) {
      closeModal();
    }
  });
}
