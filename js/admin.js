/* ==========================================================================
   GIRO Admin — Folders, Approval/Rejection & 90-Day CPF Retention (Vanilla JS)
   ========================================================================== */

const REGISTRATIONS_KEY = 'giro_registrations_v1';
const BLOCKED_CPFS_KEY = 'giro_blocked_cpfs_v1';
const ANALYSIS_STORAGE_KEY = 'giro_pending_analysis_v1';
const ADMIN_SESSION_KEY = 'giro_admin_session_v1';
const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

function getAdminCredentials() {
  const cfg = window.GIRO_CONFIG || {};
  return {
    email: String(cfg.adminEmail || '').trim().toLowerCase(),
    password: String(cfg.adminPassword || '')
  };
}

const SECTION_META = {
  dashboard: {
    title: 'Dashboard',
    sub: 'Visão geral da operação GIRO, ciclistas em análise e entregas.'
  },
  cadastros: {
    title: 'Cadastros',
    sub: 'Pastas individuais de ciclistas (bike) para análise de fotos e validação de CPF.'
  },
  usuarios: {
    title: 'Usuários',
    sub: 'Lojas, comércios locais e clientes ativos na plataforma GIRO (sem fila de análise).'
  },
  motoristas: {
    title: 'Motoristas',
    sub: 'Ciclistas entregadores, status de verificação e CPFs retidos.'
  },
  entregas: {
    title: 'Entregas',
    sub: 'Pedidos solicitados pelos comércios com pagamento 100% direto ao ciclista.'
  }
};

// Initial sample deliveries & clients so the admin panel is immediately rich and inspectable
const SAMPLE_CLIENTS = [
  {
    id: 'cli-1',
    name: 'Fernanda Oliveira',
    role: 'cliente',
    cpf: '412.889.301-20',
    contact: '(88) 99812-4410',
    status: 'aprovado'
  },
  {
    id: 'cli-2',
    name: 'Rafael Mendes',
    role: 'cliente',
    cpf: '098.441.220-55',
    contact: 'rafael.mendes@email.com',
    status: 'aprovado'
  }
];

const SAMPLE_DELIVERIES = [
  {
    code: '#GR-1042',
    store: 'Padaria Central',
    destination: 'Rua Coronel Porto, 140 — Pereiro',
    driver: 'Lucas Ferreira',
    distance: '0,9 km',
    value: 'R$ 5,00',
    status: 'em_rota'
  },
  {
    code: '#GR-1041',
    store: 'Farmácia Vida',
    destination: 'Rua Cosme Carlos do Nascimento, 88',
    driver: 'Mateus Silva',
    distance: '1,4 km',
    value: 'R$ 6,00',
    status: 'entregue'
  },
  {
    code: '#GR-1040',
    store: 'Café da Praça',
    destination: 'Rua São Judas Tadeu, 210',
    driver: 'Aguardando ciclista',
    distance: '1,1 km',
    value: 'R$ 5,50',
    status: 'pendente'
  }
];

let activeSection = 'dashboard';
let cadFilter = 'todos';
let userFilter = 'todos';
let driverFilter = 'todos';
let searchTerm = '';
let openedFolderId = null;

document.addEventListener('DOMContentLoaded', () => {
  ensureSeedRegistrations();

  if (window.lucide) {
    window.lucide.createIcons();
  }

  initAdminAuthGate();
  initNavigation();
  initFiltersAndSearch();
  initDossierActions();
  initLightbox();
  renderAll();
});

function initAdminAuthGate() {
  const gate = document.getElementById('adminAuthGate');
  const shell = document.getElementById('adminShell');
  const form = document.getElementById('adminLoginForm');
  const emailInput = document.getElementById('adminEmailInput');
  const passInput = document.getElementById('adminPasswordInput');
  const errorEl = document.getElementById('adminLoginError');
  const logoutBtn = document.getElementById('adminLogoutBtn');

  const setAuthenticated = (isAuth) => {
    if (gate) gate.hidden = isAuth;
    if (shell) shell.hidden = !isAuth;
    if (isAuth) {
      renderAll();
    } else if (emailInput) {
      setTimeout(() => emailInput.focus(), 40);
    }
  };

  const isLoggedIn = sessionStorage.getItem(ADMIN_SESSION_KEY) === 'ok';
  setAuthenticated(isLoggedIn);

  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    const creds = getAdminCredentials();
    const typedEmail = (emailInput?.value || '').trim().toLowerCase();
    const typedPass = passInput?.value || '';

    if (!creds.email || !creds.password) {
      if (errorEl) {
        errorEl.textContent = 'Credenciais locais não configuradas em js/config.js.';
      }
      return;
    }

    if (typedEmail === creds.email && typedPass === creds.password) {
      if (errorEl) errorEl.textContent = '';
      sessionStorage.setItem(ADMIN_SESSION_KEY, 'ok');
      setAuthenticated(true);
    } else {
      if (errorEl) errorEl.textContent = 'E-mail ou senha de administrador inválidos.';
      passInput?.focus();
    }
  });

  logoutBtn?.addEventListener('click', () => {
    sessionStorage.removeItem(ADMIN_SESSION_KEY);
    if (form) form.reset();
    setAuthenticated(false);
  });
}

/**
 * Seeds realistic sample folders only if none exist yet in localStorage.
 */
function ensureSeedRegistrations() {
  const existing = loadRegistrations();
  if (existing.length > 0) return;

  const now = Date.now();
  const seeds = [
    {
      id: 'reg-bike-demo-1',
      role: 'bike',
      name: 'Lucas Ferreira',
      cpf: '384.912.604-18',
      age: '17',
      contact: '(88) 99741-2088',
      status: 'em_analise',
      createdAt: now - 1000 * 60 * 35,
      photos: [
        { label: 'Foto da bicicleta (câmera)', src: 'assets/icons/illo-bike.svg' },
        { label: 'Foto do condutor (câmera)', src: 'assets/icons/illo-user.svg' }
      ]
    },
    {
      id: 'reg-store-demo-1',
      role: 'store',
      storeName: 'Padaria Central',
      ownerName: 'Maria das Graças Lima',
      cpf: '529.104.773-40',
      address: 'Rua São Vicente 298, Pereiro - Ceará',
      contact: '(88) 99610-3321',
      status: 'ativo',
      createdAt: now - 1000 * 60 * 90,
      photos: [
        { label: 'Foto da fachada da loja (câmera)', src: 'assets/images/store-padaria.jpg' }
      ]
    },
    {
      id: 'reg-bike-demo-2',
      role: 'bike',
      name: 'Mateus Silva',
      cpf: '612.440.198-09',
      age: '22',
      contact: '(88) 99904-1122',
      status: 'aprovado',
      decidedAt: now - 1000 * 60 * 60 * 24,
      createdAt: now - 1000 * 60 * 60 * 26,
      photos: [
        { label: 'Foto da bicicleta (câmera)', src: 'assets/icons/illo-bike.svg' },
        { label: 'Foto do condutor (câmera)', src: 'assets/icons/illo-user.svg' }
      ]
    }
  ];

  saveRegistrations(seeds);
}

function loadRegistrations() {
  try {
    const raw = localStorage.getItem(REGISTRATIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRegistrations(list) {
  try {
    localStorage.setItem(REGISTRATIONS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage error
  }
}

function loadBlockedCpfs() {
  try {
    const raw = localStorage.getItem(BLOCKED_CPFS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveBlockedCpfs(map) {
  try {
    localStorage.setItem(BLOCKED_CPFS_KEY, JSON.stringify(map));
  } catch {
    // Ignore
  }
}

function normalizeCpf(cpf) {
  return String(cpf || '').replace(/\D/g, '');
}

function formatDateBR(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleDateString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  });
}

function formatDateTimeBR(ts) {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('pt-BR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function daysRemaining(untilTs) {
  if (!untilTs) return 0;
  return Math.max(0, Math.ceil((untilTs - Date.now()) / (24 * 60 * 60 * 1000)));
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function statusPillHtml(status, blockedUntil) {
  if (status === 'ativo') {
    return '<span class="status-pill is-approved">Ativo</span>';
  }
  if (status === 'aprovado') {
    return '<span class="status-pill is-approved">Aprovado</span>';
  }
  if (status === 'reprovado') {
    const days = daysRemaining(blockedUntil);
    const suffix = days > 0 ? ` · ${days}d retido` : '';
    return `<span class="status-pill is-rejected">Reprovado${suffix}</span>`;
  }
  return '<span class="status-pill is-pending">Em análise</span>';
}

/* ==========================================================================
   Navigation & Mobile Drawer
   ========================================================================== */
function initNavigation() {
  const sidebar = document.getElementById('adminSidebar');
  const backdrop = document.getElementById('sidebarBackdrop');

  const closeSidebar = () => {
    sidebar?.classList.remove('is-open');
    backdrop?.classList.remove('is-open');
  };

  document.getElementById('mobileMenuBtn')?.addEventListener('click', () => {
    sidebar?.classList.add('is-open');
    backdrop?.classList.add('is-open');
  });

  document.getElementById('sidebarCloseBtn')?.addEventListener('click', closeSidebar);
  backdrop?.addEventListener('click', closeSidebar);

  document.querySelectorAll('.side-link[data-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchSection(btn.getAttribute('data-section'));
      closeSidebar();
    });
  });
}

function switchSection(sectionKey) {
  activeSection = sectionKey;
  openedFolderId = null;

  document.querySelectorAll('.side-link[data-section]').forEach((btn) => {
    btn.classList.toggle('is-active', btn.getAttribute('data-section') === sectionKey);
  });

  document.querySelectorAll('.admin-section').forEach((sec) => {
    sec.classList.toggle('is-active', sec.id === `sec-${sectionKey}`);
  });

  const meta = SECTION_META[sectionKey];
  if (meta) {
    document.getElementById('topbarTitle').textContent = meta.title;
    document.getElementById('topbarSub').textContent = meta.sub;
  }

  // Hide search bar on Dashboard, show on list views
  const searchWrap = document.getElementById('topbarSearchWrap');
  if (searchWrap) {
    searchWrap.hidden = sectionKey === 'dashboard';
  }

  renderAll();
}

function initFiltersAndSearch() {
  document.querySelectorAll('[data-cad-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      cadFilter = btn.getAttribute('data-cad-filter');
      document.querySelectorAll('[data-cad-filter]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      openedFolderId = null;
      renderCadastros();
    });
  });

  document.querySelectorAll('[data-user-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      userFilter = btn.getAttribute('data-user-filter');
      document.querySelectorAll('[data-user-filter]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      renderUsers();
    });
  });

  document.querySelectorAll('[data-driver-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      driverFilter = btn.getAttribute('data-driver-filter');
      document.querySelectorAll('[data-driver-filter]').forEach((b) =>
        b.classList.toggle('is-active', b === btn)
      );
      renderDrivers();
    });
  });

  document.getElementById('adminSearchInput')?.addEventListener('input', (e) => {
    searchTerm = e.target.value.trim().toLowerCase();
    renderAll();
  });
}

/* ==========================================================================
   Rendering All Sections
   ========================================================================== */
function renderAll() {
  updatePendingBadge();
  renderDashboard();
  renderCadastros();
  renderUsers();
  renderDrivers();
  renderDeliveries();
  if (window.lucide) window.lucide.createIcons();
}

function updatePendingBadge() {
  // Only cyclists (bike) require analysis
  const bikeRegs = loadRegistrations().filter((r) => r.role === 'bike');
  const pendingCount = bikeRegs.filter((r) => r.status === 'em_analise').length;
  const badge = document.getElementById('pendingBadge');
  if (badge) {
    badge.textContent = String(pendingCount);
    badge.classList.toggle('is-zero', pendingCount === 0);
  }
}

function getInitials(name) {
  const parts = String(name || 'G').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts[1]?.[0] || '')).toUpperCase() || 'G';
}

function renderDashboard() {
  const regs = loadRegistrations();
  const bikes = regs.filter((r) => r.role === 'bike');
  const stores = regs.filter((r) => r.role === 'store');
  const pendingBikes = bikes.filter((r) => r.status === 'em_analise').length;
  const approvedBikes = bikes.filter((r) => r.status === 'aprovado').length;
  const rejectedBikes = bikes.filter((r) => r.status === 'reprovado').length;
  const totalUsers = stores.length + SAMPLE_CLIENTS.length;
  const activeDeliveries = SAMPLE_DELIVERIES.filter((d) => d.status !== 'entregue').length;
  const doneDeliveries = SAMPLE_DELIVERIES.filter((d) => d.status === 'entregue').length;

  const kpiEl = document.getElementById('dashboardKpis');
  if (kpiEl) {
    kpiEl.innerHTML = `
      <div class="kpi-box">
        <span class="kpi-label">Ciclistas em análise</span>
        <strong class="kpi-val">${pendingBikes}</strong>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">Ciclistas aprovados</span>
        <strong class="kpi-val is-accent">${approvedBikes}</strong>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">Usuários e lojas ativos</span>
        <strong class="kpi-val">${totalUsers}</strong>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">CPFs retidos (90 dias)</span>
        <strong class="kpi-val is-danger">${rejectedBikes}</strong>
      </div>
    `;
  }

  const summaryBody = document.getElementById('dashSummaryBody');
  if (summaryBody) {
    const rows = [
      {
        title: 'Cadastros de ciclistas',
        sub: 'Pastas com fotos da câmera e validação de CPF',
        active: approvedBikes,
        pending: pendingBikes,
        blocked: rejectedBikes,
        target: 'cadastros',
        cta: 'Abrir pastas'
      },
      {
        title: 'Lojas e usuários',
        sub: `${stores.length} ${stores.length === 1 ? 'loja' : 'lojas'} e ${SAMPLE_CLIENTS.length} clientes (sem análise)`,
        active: totalUsers,
        pending: 0,
        blocked: 0,
        target: 'usuarios',
        cta: 'Ver usuários'
      },
      {
        title: 'Motoristas (Bikes)',
        sub: 'Entregadores cadastrados na cidade',
        active: approvedBikes,
        pending: pendingBikes,
        blocked: rejectedBikes,
        target: 'motoristas',
        cta: 'Ver motoristas'
      },
      {
        title: 'Entregas locais',
        sub: `${activeDeliveries} em andamento · ${doneDeliveries} concluída`,
        active: SAMPLE_DELIVERIES.length,
        pending: activeDeliveries,
        blocked: 0,
        target: 'entregas',
        cta: 'Ver entregas'
      }
    ];

    summaryBody.innerHTML = rows
      .map(
        (r) => `
          <tr>
            <td>
              <span class="cell-strong">${escapeHtml(r.title)}</span>
              <span class="cell-muted">${escapeHtml(r.sub)}</span>
            </td>
            <td class="cell-mono"><strong>${r.active}</strong></td>
            <td class="cell-mono">${r.pending > 0 ? `<span class="status-pill is-pending">${r.pending}</span>` : '—'}</td>
            <td class="cell-mono">${r.blocked > 0 ? `<span class="status-pill is-rejected">${r.blocked}</span>` : '—'}</td>
            <td class="col-right">
              <button type="button" class="btn-open-folder-sm" data-jump-section="${r.target}">
                ${r.cta}
              </button>
            </td>
          </tr>
        `
      )
      .join('');

    summaryBody.querySelectorAll('[data-jump-section]').forEach((btn) => {
      btn.addEventListener('click', () => switchSection(btn.getAttribute('data-jump-section')));
    });
  }
}

function matchesSearch(fields) {
  if (!searchTerm) return true;
  return fields.some((val) => String(val || '').toLowerCase().includes(searchTerm));
}

function renderCadastros() {
  // Only cyclists (bike) appear as review folders — stores and clients have no analysis
  const regs = loadRegistrations().filter((r) => r.role === 'bike');
  const filterRow = document.getElementById('cadastrosFilterRow');
  const grid = document.getElementById('foldersGrid');
  const dossier = document.getElementById('folderDossier');

  if (openedFolderId) {
    const rec = regs.find((r) => r.id === openedFolderId);
    if (rec) {
      if (grid) grid.hidden = true;
      if (filterRow) filterRow.hidden = true;
      if (dossier) dossier.hidden = false;
      renderDossier(rec);
      return;
    }
    openedFolderId = null;
  }

  if (dossier) dossier.hidden = true;
  if (grid) grid.hidden = false;
  if (filterRow) filterRow.hidden = false;

  const filtered = regs.filter((r) => {
    if (cadFilter !== 'todos' && r.status !== cadFilter) return false;
    return matchesSearch([r.name, r.storeName, r.ownerName, r.cpf, r.contact, r.address]);
  });

  if (!filtered.length) {
    grid.innerHTML = '<div class="empty-state">Nenhuma pasta encontrada neste filtro.</div>';
    return;
  }

  grid.innerHTML = filtered
    .map((r) => {
      const displayName = r.role === 'store' ? r.storeName : r.name;
      const roleLabel = r.role === 'store' ? 'Loja / Comércio' : 'Ciclista (Bike)';
      const photoCount = (r.photos || []).length;
      return `
        <button type="button" class="folder-card" data-open-folder="${escapeHtml(r.id)}">
          <div class="folder-card-top">
            <span class="folder-icon-wrap">
              <i data-lucide="folder"></i>
            </span>
            ${statusPillHtml(r.status, r.blockedUntil)}
          </div>
          <div>
            <h3 class="folder-name">${escapeHtml(displayName)}</h3>
            <p class="folder-sub">${roleLabel} · CPF ${escapeHtml(r.cpf || '—')}</p>
          </div>
          <div class="folder-foot">
            <span><strong>${photoCount}</strong> ${photoCount === 1 ? 'imagem' : 'imagens'}</span>
            <span>${formatDateBR(r.createdAt)}</span>
          </div>
        </button>
      `;
    })
    .join('');

  grid.querySelectorAll('[data-open-folder]').forEach((card) => {
    card.addEventListener('click', () => {
      openedFolderId = card.getAttribute('data-open-folder');
      renderCadastros();
      if (window.lucide) window.lucide.createIcons();
    });
  });
}

function renderDossier(rec) {
  const isStore = rec.role === 'store';
  const displayName = isStore ? rec.storeName : rec.name;

  document.getElementById('dossierRoleTag').textContent = isStore
    ? 'Pasta de Loja / Comércio'
    : 'Pasta de Ciclista (Bike)';
  document.getElementById('dossierName').textContent = displayName || '—';
  document.getElementById('dossierDate').textContent = `Enviado em ${formatDateTimeBR(rec.createdAt)}`;

  const statusPill = document.getElementById('dossierStatusPill');
  statusPill.className = 'status-pill';
  if (rec.status === 'aprovado') {
    statusPill.classList.add('is-approved');
    statusPill.textContent = 'Aprovado';
  } else if (rec.status === 'reprovado') {
    statusPill.classList.add('is-rejected');
    statusPill.textContent = `Reprovado · CPF retido (${daysRemaining(rec.blockedUntil)}d)`;
  } else {
    statusPill.classList.add('is-pending');
    statusPill.textContent = 'Em análise';
  }

  // Metadata fields
  const metaEntries = isStore
    ? [
        { label: 'Nome da loja', value: rec.storeName },
        { label: 'Responsável', value: rec.ownerName },
        { label: 'CPF do responsável', value: rec.cpf },
        { label: 'Contato', value: rec.contact || 'Informado no cadastro' },
        { label: 'Endereço da loja', value: rec.address, full: true }
      ]
    : [
        { label: 'Nome completo', value: rec.name },
        { label: 'CPF', value: rec.cpf },
        {
          label: 'Idade',
          value: rec.age
            ? `${rec.age} anos${Number(rec.age) < 18 ? ' (Menor c/ responsável)' : ''}`
            : '—'
        },
        { label: 'Telefone / E-mail', value: rec.contact || '—' }
      ];

  document.getElementById('dossierMetaList').innerHTML = metaEntries
    .map(
      (m) => `
        <div class="meta-entry ${m.full ? 'is-full' : ''}">
          <dt>${escapeHtml(m.label)}</dt>
          <dd>${escapeHtml(m.value || '—')}</dd>
        </div>
      `
    )
    .join('');

  // Decision Notice & Controls
  const noticeEl = document.getElementById('dossierDecisionNotice');
  const actionsEl = document.getElementById('dossierDecisionActions');
  const rejectBox = document.getElementById('rejectFormBox');
  const rejectInput = document.getElementById('rejectReasonInput');
  const rejectErr = document.getElementById('rejectErrorMsg');

  if (rejectBox) rejectBox.hidden = true;
  if (rejectInput) rejectInput.value = '';
  if (rejectErr) rejectErr.textContent = '';

  if (rec.status === 'aprovado') {
    noticeEl.hidden = false;
    noticeEl.className = 'decision-notice is-approved';
    noticeEl.innerHTML = `
      <strong>Cadastro aprovado em ${formatDateTimeBR(rec.decidedAt)}</strong>
      <span>${
        isStore
          ? 'A loja está liberada para receber pedidos e solicitar ciclistas pelo app GIRO.'
          : 'O ciclista está liberado para baixar o aplicativo GIRO e aceitar entregas.'
      }</span>
    `;
    actionsEl.hidden = true;
  } else if (rec.status === 'reprovado') {
    noticeEl.hidden = false;
    noticeEl.className = 'decision-notice is-rejected';
    noticeEl.innerHTML = `
      <strong>Reprovado · CPF retido por 90 dias (até ${formatDateBR(rec.blockedUntil)})</strong>
      <span>Motivo: ${escapeHtml(rec.rejectionReason || 'Não informado')}</span>
    `;
    actionsEl.hidden = true;
  } else {
    noticeEl.hidden = true;
    actionsEl.hidden = false;
  }

  // Photos
  const photosGrid = document.getElementById('dossierPhotosGrid');
  const photos = rec.photos || [];
  if (!photos.length) {
    photosGrid.innerHTML = '<div class="empty-state">Nenhuma imagem anexada nesta pasta.</div>';
  } else {
    photosGrid.innerHTML = photos
      .map(
        (p, idx) => `
          <button type="button" class="photo-card" data-photo-idx="${idx}">
            <img src="${escapeHtml(p.src)}" alt="${escapeHtml(p.label)}">
            <div class="photo-card-caption">${escapeHtml(p.label)}</div>
          </button>
        `
      )
      .join('');

    photosGrid.querySelectorAll('.photo-card').forEach((card) => {
      card.addEventListener('click', () => {
        const idx = Number(card.getAttribute('data-photo-idx'));
        const photo = photos[idx];
        if (photo) openLightbox(photo.src, photo.label);
      });
    });
  }
}

/* ==========================================================================
   Approve / Reject (+ 90-Day CPF Retention)
   ========================================================================== */
function initDossierActions() {
  document.getElementById('backToFoldersBtn')?.addEventListener('click', () => {
    openedFolderId = null;
    renderCadastros();
    if (window.lucide) window.lucide.createIcons();
  });

  document.getElementById('approveRegBtn')?.addEventListener('click', () => {
    if (!openedFolderId) return;
    const regs = loadRegistrations();
    const rec = regs.find((r) => r.id === openedFolderId);
    if (!rec) return;

    rec.status = 'aprovado';
    rec.decidedAt = Date.now();
    delete rec.rejectionReason;
    delete rec.blockedUntil;
    saveRegistrations(regs);

    // Sync pending analysis screen on the main site if it belongs to this CPF
    syncSiteAnalysisStatus(rec);
    renderAll();
  });

  document.getElementById('openRejectFormBtn')?.addEventListener('click', () => {
    const rejectBox = document.getElementById('rejectFormBox');
    if (rejectBox) {
      rejectBox.hidden = false;
      document.getElementById('rejectReasonInput')?.focus();
    }
  });

  document.getElementById('cancelRejectBtn')?.addEventListener('click', () => {
    const rejectBox = document.getElementById('rejectFormBox');
    if (rejectBox) rejectBox.hidden = true;
  });

  document.getElementById('confirmRejectBtn')?.addEventListener('click', () => {
    if (!openedFolderId) return;
    const reasonEl = document.getElementById('rejectReasonInput');
    const errEl = document.getElementById('rejectErrorMsg');
    const reason = reasonEl?.value.trim() || '';

    if (reason.length < 5) {
      if (errEl) errEl.textContent = 'Informe o motivo da reprovação para registrar a retenção.';
      reasonEl?.focus();
      return;
    }

    const regs = loadRegistrations();
    const rec = regs.find((r) => r.id === openedFolderId);
    if (!rec) return;

    const now = Date.now();
    const blockedUntil = now + NINETY_DAYS_MS;

    rec.status = 'reprovado';
    rec.decidedAt = now;
    rec.rejectionReason = reason;
    rec.blockedUntil = blockedUntil;
    saveRegistrations(regs);

    // Store 90-day CPF retention block so index.html enforces it
    const cpfKey = normalizeCpf(rec.cpf);
    if (cpfKey) {
      const blocked = loadBlockedCpfs();
      blocked[cpfKey] = {
        cpf: rec.cpf,
        reason,
        rejectedAt: now,
        blockedUntil
      };
      saveBlockedCpfs(blocked);
    }

    syncSiteAnalysisStatus(rec);
    renderAll();
  });
}

function syncSiteAnalysisStatus(rec) {
  try {
    const raw = localStorage.getItem(ANALYSIS_STORAGE_KEY);
    if (!raw) return;
    const pending = JSON.parse(raw);
    if (
      pending.id === rec.id ||
      (pending.cpf && normalizeCpf(pending.cpf) === normalizeCpf(rec.cpf))
    ) {
      pending.status = rec.status;
      if (rec.rejectionReason) pending.rejectionReason = rec.rejectionReason;
      if (rec.blockedUntil) pending.blockedUntil = rec.blockedUntil;
      localStorage.setItem(ANALYSIS_STORAGE_KEY, JSON.stringify(pending));
    }
  } catch {
    // Ignore
  }
}

/* ==========================================================================
   Users, Drivers & Deliveries Tables
   ========================================================================== */
function renderUsers() {
  const tbody = document.getElementById('usersTableBody');
  if (!tbody) return;

  const stores = loadRegistrations()
    .filter((r) => r.role === 'store')
    .map((r) => ({
      name: r.storeName,
      sub: `Resp.: ${r.ownerName}`,
      role: 'loja',
      cpf: r.cpf,
      contact: r.address || r.contact || '—',
      status: 'ativo'
    }));

  const clients = SAMPLE_CLIENTS.map((c) => ({
    name: c.name,
    sub: 'Conta cliente',
    role: 'cliente',
    cpf: c.cpf,
    contact: c.contact,
    status: 'ativo'
  }));

  const rows = [...stores, ...clients].filter((u) => {
    if (userFilter !== 'todos' && u.role !== userFilter) return false;
    return matchesSearch([u.name, u.sub, u.cpf, u.contact]);
  });

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="5">Nenhum usuário encontrado.</td></tr>';
    return;
  }

  tbody.innerHTML = rows
    .map(
      (u) => `
        <tr>
          <td>
            <div class="cell-user">
              <span class="cell-avatar">${escapeHtml(getInitials(u.name))}</span>
              <div>
                <span class="cell-strong">${escapeHtml(u.name)}</span>
                <span class="cell-muted">${escapeHtml(u.sub)}</span>
              </div>
            </div>
          </td>
          <td>${u.role === 'loja' ? 'Loja / Comércio' : 'Cliente'}</td>
          <td class="cell-mono">${escapeHtml(u.cpf || '—')}</td>
          <td>${escapeHtml(u.contact)}</td>
          <td>${statusPillHtml(u.status, u.blockedUntil)}</td>
        </tr>
      `
    )
    .join('');
}

function renderDrivers() {
  const tbody = document.getElementById('driversTableBody');
  if (!tbody) return;

  const drivers = loadRegistrations().filter((r) => {
    if (r.role !== 'bike') return false;
    if (driverFilter !== 'todos' && r.status !== driverFilter) return false;
    return matchesSearch([r.name, r.cpf, r.contact, r.age]);
  });

  if (!drivers.length) {
    tbody.innerHTML = '<tr><td colspan="6">Nenhum ciclista encontrado.</td></tr>';
    return;
  }

  tbody.innerHTML = drivers
    .map(
      (d) => `
        <tr>
          <td>
            <div class="cell-user">
              <span class="cell-avatar">${escapeHtml(getInitials(d.name))}</span>
              <div>
                <span class="cell-strong">${escapeHtml(d.name)}</span>
                <span class="cell-muted">${formatDateBR(d.createdAt)}</span>
              </div>
            </div>
          </td>
          <td class="cell-mono">${escapeHtml(d.cpf || '—')}</td>
          <td>${escapeHtml(d.age ? `${d.age} anos` : '—')}</td>
          <td>${escapeHtml(d.contact || '—')}</td>
          <td>${statusPillHtml(d.status, d.blockedUntil)}</td>
          <td>
            <button type="button" class="btn-open-folder-sm" data-jump-folder="${escapeHtml(d.id)}">
              Abrir pasta
            </button>
          </td>
        </tr>
      `
    )
    .join('');

  tbody.querySelectorAll('[data-jump-folder]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-jump-folder');
      switchSection('cadastros');
      openedFolderId = id;
      renderCadastros();
      if (window.lucide) window.lucide.createIcons();
    });
  });
}

function renderDeliveries() {
  const tbody = document.getElementById('deliveriesTableBody');
  if (!tbody) return;

  const rows = SAMPLE_DELIVERIES.filter((d) =>
    matchesSearch([d.code, d.store, d.destination, d.driver])
  );

  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="6">Nenhuma entrega encontrada.</td></tr>';
    return;
  }

  const badgeForDelivery = (st) => {
    if (st === 'entregue') return '<span class="status-pill is-approved">Entregue</span>';
    if (st === 'em_rota') return '<span class="status-pill is-pending">Em rota</span>';
    return '<span class="status-pill is-pending">Aguardando bike</span>';
  };

  tbody.innerHTML = rows
    .map(
      (d) => `
        <tr>
          <td><span class="cell-strong">${escapeHtml(d.code)}</span></td>
          <td>${escapeHtml(d.store)}</td>
          <td>${escapeHtml(d.destination)}</td>
          <td>${escapeHtml(d.driver)}</td>
          <td>
            <span class="cell-strong">${escapeHtml(d.value)}</span>
            <span class="cell-muted">${escapeHtml(d.distance)} · 100% ciclista</span>
          </td>
          <td>${badgeForDelivery(d.status)}</td>
        </tr>
      `
    )
    .join('');
}

/* ==========================================================================
   Photo Lightbox
   ========================================================================== */
function initLightbox() {
  const lb = document.getElementById('photoLightbox');
  const closeBtn = document.getElementById('lightboxClose');
  const close = () => {
    lb?.classList.remove('is-open');
    lb?.setAttribute('aria-hidden', 'true');
  };

  closeBtn?.addEventListener('click', close);
  lb?.addEventListener('click', (e) => {
    if (e.target === lb) close();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && lb?.classList.contains('is-open')) close();
  });
}

function openLightbox(src, caption) {
  const lb = document.getElementById('photoLightbox');
  const img = document.getElementById('lightboxImg');
  const cap = document.getElementById('lightboxCaption');
  if (!lb || !img || !cap) return;
  img.src = src;
  cap.textContent = caption || '';
  lb.classList.add('is-open');
  lb.setAttribute('aria-hidden', 'false');
}
