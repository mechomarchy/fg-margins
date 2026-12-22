/* ==========================================================================
   FINISHED GOODS MARGINS & COST WORKBENCH — MAIN CONTROLLER
   Authentic Gourmet BakeShop · Omarchy White PWA
   ========================================================================== */

import {
  DEFAULT_ACCOUNTS,
  DEFAULT_SETTINGS,
  LABOR_BAKERY_ID,
  LABOR_PACKAGING_ID,
  normalizeCatalog,
  mergeQuickRefresh,
  syncAccountsFromWherefourTiers,
  computeModel,
  resolveFgForAccount,
  computeProductSandbox,
  buildHistoryEntry,
  priceForMargin,
  marginPct,
  roundTo,
  mergeSalesOrders,
  parseWherefourOrdersCsv,
  computeProfitsModel,
  buildAccountCatalogFromSales,
} from './engine.js';

import {
  createEmptyState,
  fetchLocalSeedIfPresent,
  createInitialStateFromSeed,
  loadLocalState,
  saveLocalState,
  loadLocalPrefs,
  saveLocalPrefs,
} from './data.js';

import { MarginsSyncManager, DEFAULT_FIREBASE_URL } from './sync.js';
import { WherefourBridgeClient, exportMarginsCsv, exportProfitsCsv, downloadTextFile } from './bridge.js';

/* ---------- State & Runtime ---------- */

let state = null;      // Shared persisted state (catalog, accounts, accountPrices, accountCatalogs, salesOrders, ignoredIds, notes, settings, history, pushLogs)
let prefs = loadLocalPrefs();
let model = null;      // Derived computeModel(state.catalog, ...)
let profitsModel = null; // Derived computeProfitsModel(state.catalog, model, state.salesOrders, ...)
let whatIfCosts = {};  // Ephemeral global simulation overrides: { [invId]: number }
let whatIfPriceDeltas = {}; // Ephemeral global price overrides: { [fgId]: deltaPerCase }
let whatIfProductSims = {}; // Ephemeral global per-FG recipe/yield/labor/volume overrides: { [fgId]: { batchYield, bakeryHrsBatch, pkgHrsBatch, lineOverrides, simCases } }
let simEnabled = true; // Global ON/OFF toggle so user can A/B compare Baseline vs Simulation without resetting
let openDrawerFgId = null;
let selectedWhereUsedId = null;
let auditWipFilter = 'drifted';
let auditFgFilter = 'drifted';
let whereUsedFilter = 'all';
let whereUsedSortBy = 'fgCount';
let whereUsedSortDir = 'desc';
let drawerExpandedNodes = new Set();
let showInactiveRows = false;
let profitsSearchQuery = '';
let showProfitsGuide = false;
let openInsightsModalMode = null; // null | 'mix' | 'leaders'
let leverPriceSearch = '';
let leverInputSearch = '';
let leversExpanded = false; // Collapsed side-by-side buttons by default; clicking either heading expands/collapses both lists
const pendingScrollTopIds = new Set(); // Scroll lever/sim windows to top when a newly simulated item is promoted
let cachedAffectedProfitFgIds = new Set(); // Preserves affected Profits rows at top when toggling Sim: ON <-> OFF
let cachedAffectedProfitCustIds = new Set();
let activeMetricTipKey = null;
let activeMetricTipAnchor = null;
let catalogEditAccountId = null;
let catalogEditSelectedIds = new Set();
let catalogEditLocked = true;
let catalogEditSearch = '';

const syncManager = new MarginsSyncManager({
  onRemoteState: handleRemoteState,
  onStatusChange: renderSyncPill,
  getLocalSharedState: () => (prefs.editUnlocked && state ? state : null),
});

const bridge = new WherefourBridgeClient({
  onConnectionChange: renderBridgePill,
  onProgress: handleBridgeProgress,
});

/* ---------- PIN Hashing (SHA-256, salted, never stored in plaintext once changed) ---------- */

const PIN_SALT = 'agb-fg-margins-pin-v1:';
// Initial fallback hash only used before the owner sets a custom private PIN
const INITIAL_PIN_HASH = 'sha256:07b29f818d0dffef71cc48c6b25f50bb49838b5a0eb17c534fd14ea99b4df43e';

async function hashPin(pin) {
  const text = PIN_SALT + String(pin).trim();
  const data = new TextEncoder().encode(text);
  if (globalThis.crypto?.subtle) {
    const buf = await crypto.subtle.digest('SHA-256', data);
    return 'sha256:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Pure-JS SHA-256 fallback for non-secure LAN HTTP origins
  const K = [
    0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
    0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
    0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
    0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
    0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
    0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
    0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
    0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
  ];
  let [h0,h1,h2,h3,h4,h5,h6,h7] = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) & ~63);
  const msg = new Uint8Array(padLen);
  msg.set(data);
  msg[data.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(padLen - 4, bitLen >>> 0, false);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  const w = new Int32Array(64);
  const rrot = (x, n) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getInt32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rrot(w[i - 15], 7) ^ rrot(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rrot(w[i - 2], 17) ^ rrot(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a,b,c,d,e,f,g,h] = [h0,h1,h2,h3,h4,h5,h6,h7];
    for (let i = 0; i < 64; i++) {
      const S1 = rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) | 0;
      const S0 = rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
  }
  return 'sha256:' + [h0,h1,h2,h3,h4,h5,h6,h7].map((x) => (x >>> 0).toString(16).padStart(8, '0')).join('');
}

async function verifyPin(entered) {
  const clean = String(entered || '').trim();
  if (!clean) return false;
  if (state.settings?.editPinHash) {
    return (await hashPin(clean)) === state.settings.editPinHash;
  }
  if (state.settings?.editPin) {
    return clean === String(state.settings.editPin);
  }
  return (await hashPin(clean)) === INITIAL_PIN_HASH;
}

/* ---------- Formatting Helpers ---------- */

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtUsd(v, dec = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = v < 0 ? '-' : '';
  return sign + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtSignedUsd(v, dec = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  return sign + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtCompactUsd(v, signed = false) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = signed ? (v > 0 ? '+' : v < 0 ? '-' : '') : (v < 0 ? '-' : '');
  const abs = Math.abs(v);
  if (abs >= 1000000) return `${sign}$${(abs / 1000000).toFixed(2)}M`;
  if (abs >= 10000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return `${sign}$${abs.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function fmtQty(v) {
  if (v == null || !Number.isFinite(v)) return '—';
  const isWhole = Math.abs(v - Math.round(v)) < 0.005;
  return v.toLocaleString('en-US', { minimumFractionDigits: isWhole ? 0 : 1, maximumFractionDigits: isWhole ? 0 : 1 });
}

function periodShortLabel(p) {
  return ({ '30d': '30D', '90d': '90D', ytd: 'YTD', '12m': '12M', all: 'All' }[p] || '12M');
}

function isBridgeVersionAtLeast(verStr, minMaj, minMin) {
  if (!verStr) return false;
  const parts = String(verStr).split('.').map(Number);
  const maj = parts[0] || 0;
  const min = parts[1] || 0;
  return maj > minMaj || (maj === minMaj && min >= minMin);
}

function getOpenOrderIds() {
  return (state?.salesOrders || [])
    .filter((o) => o && o.st !== 'complete' && o.st !== 'archived' && o.st !== 'canceled')
    .map((o) => Number(o.id))
    .filter(Number.isFinite);
}

function fmtPct(v, dec = 1, signed = false) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = signed && v > 0 ? '+' : '';
  return sign + v.toFixed(dec) + '%';
}

function fmtDateShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' +
    d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

function wfItemUrl(id) {
  const base = state?.catalog?.tenantUrl || 'https://authenticgourmet.wherefour.com';
  return `${base}/inventory/${id}`;
}

function wfEditUrl(id) {
  const base = state?.catalog?.tenantUrl || 'https://authenticgourmet.wherefour.com';
  return `${base}/inventory/${id}/edit`;
}

function wfBomUrl(bomId) {
  const base = state?.catalog?.tenantUrl || 'https://authenticgourmet.wherefour.com';
  return `${base}/formulas/boms/${bomId}/edit`;
}

function toast(msg, kind = '') {
  const stack = document.getElementById('toastStack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ` toast-${kind}` : '');
  el.textContent = msg;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

/* ---------- Core Recompute & Persistence ---------- */

function hasSavedSimulations() {
  return (
    Object.keys(whatIfCosts).length > 0 ||
    Object.keys(whatIfPriceDeltas).length > 0 ||
    Object.keys(whatIfProductSims).length > 0
  );
}

function isProfitProductAffectedNow(r) {
  return Boolean(
    r.isPriceOverridden ||
    Math.abs(r.whatIfProfitDelta || 0) >= 0.01 ||
    Math.abs((r.unitCost ?? 0) - (r.baseUnitCost ?? 0)) >= 0.005 ||
    Math.abs((r.casesSold ?? 0) - (r.baseCasesSold ?? 0)) >= 0.05 ||
    Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, r.fgId) ||
    Object.prototype.hasOwnProperty.call(whatIfProductSims, r.fgId)
  );
}

function recompute() {
  // Strictly read-only toward Wherefour: allows ephemeral global simulation overrides, never staged Wherefour writes
  const activeCosts = simEnabled ? whatIfCosts : {};
  const activePriceDeltas = simEnabled ? whatIfPriceDeltas : {};
  const activeProductSims = simEnabled ? whatIfProductSims : {};
  model = computeModel(state.catalog, {
    whatIfCosts: activeCosts,
    whatIfPriceDeltas: activePriceDeltas,
    whatIfProductSims: activeProductSims,
    stagedChanges: {},
    accounts: state.accounts,
    accountPrices: state.accountPrices,
    accountCatalogs: state.accountCatalogs,
    ignoredIds: state.ignoredIds,
    settings: state.settings,
  });
  const hiddenAcctIds = prefs.editUnlocked ? [] : [...getAdminOnlyAccountSet()];
  profitsModel = computeProfitsModel(state.catalog, model, state.salesOrders || [], {
    period: prefs.profitPeriod || '12m',
    includeOpen: Boolean(prefs.profitIncludeOpen),
    accountView: prefs.accountView || 'all',
    hiddenAccountIds: hiddenAcctIds,
    whatIfPriceDeltas: activePriceDeltas,
    whatIfProductSims: activeProductSims,
    settings: state.settings,
  });

  if (!hasSavedSimulations()) {
    cachedAffectedProfitFgIds = new Set();
    cachedAffectedProfitCustIds = new Set();
  } else if (simEnabled && profitsModel) {
    cachedAffectedProfitFgIds = new Set(
      (profitsModel.productRows || []).filter(isProfitProductAffectedNow).map((r) => r.fgId)
    );
    cachedAffectedProfitCustIds = new Set(
      (profitsModel.customerRows || [])
        .filter((c) => Math.abs(c.whatIfProfitDelta || 0) >= 0.01)
        .map((c) => c.accountId)
    );
  }
}

function toggleSimulationEnabled() {
  if (!hasSavedSimulations()) return;
  simEnabled = !simEnabled;
  recompute();
  renderAll();
}

function resetAllSimulations() {
  whatIfCosts = {};
  whatIfPriceDeltas = {};
  whatIfProductSims = {};
  simEnabled = true;
  pendingScrollTopIds.clear();
  cachedAffectedProfitFgIds = new Set();
  cachedAffectedProfitCustIds = new Set();
  recompute();
  renderAll();
  toast('Reset all simulations.');
}

function setGlobalPriceDelta(fgId, delta) {
  const id = Number(fgId);
  const wasSim =
    Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, id) ||
    Object.prototype.hasOwnProperty.call(whatIfProductSims, id);
  const clean = roundTo(Number(delta) || 0, 2);
  if (Math.abs(clean) < 0.005) delete whatIfPriceDeltas[id];
  else whatIfPriceDeltas[id] = clean;
  if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, id)) {
    pendingScrollTopIds.add('leverPriceList');
  }
  simEnabled = true;
  recompute();
  renderAll();
}

function updateGlobalProductSim(fgId, updater) {
  const id = Number(fgId);
  const wasSim =
    Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, id) ||
    Object.prototype.hasOwnProperty.call(whatIfProductSims, id);
  const cur = whatIfProductSims[id]
    ? { ...whatIfProductSims[id], lineOverrides: { ...(whatIfProductSims[id].lineOverrides || {}) } }
    : { batchYield: null, bakeryHrsBatch: null, pkgHrsBatch: null, lineOverrides: {}, simCases: null };
  updater(cur);
  const hasAny =
    cur.batchYield != null ||
    cur.bakeryHrsBatch != null ||
    cur.pkgHrsBatch != null ||
    cur.simCases != null ||
    Object.keys(cur.lineOverrides || {}).length > 0;
  if (hasAny) whatIfProductSims[id] = cur;
  else delete whatIfProductSims[id];
  if (!wasSim && hasAny) {
    pendingScrollTopIds.add('leverPriceList');
  }
  simEnabled = true;
  recompute();
  renderAll();
}

function commitSharedChange(pushRemote = true) {
  saveLocalState(state);
  recompute();
  renderAll();
  if (pushRemote && prefs.editUnlocked) {
    syncManager.schedulePush();
  }
}

function requireEditUnlocked() {
  if (prefs.editUnlocked) return true;
  openPinModal();
  return false;
}

function getAdminOnlyAccountSet() {
  return new Set(Array.isArray(state?.settings?.adminOnlyAccountIds) ? state.settings.adminOnlyAccountIds : []);
}

function getLockedCatalogAccountSet() {
  return new Set(Array.isArray(state?.settings?.lockedCatalogAccountIds) ? state.settings.lockedCatalogAccountIds : []);
}

function isAccountCatalogLocked(accountId) {
  return getLockedCatalogAccountSet().has(accountId);
}

function isAccountVisibleInCurrentMode(accountId) {
  if (prefs.editUnlocked) return true;
  if (!accountId || accountId === 'all' || accountId === model?.defaultAccount?.id) return true;
  return !getAdminOnlyAccountSet().has(accountId);
}

function sanitizeLoadedState(s) {
  if (!s) return s;
  // Auto-remove any legacy bogus "edit" account created before offscreen.js v2.1.1 fix
  if (Array.isArray(s.accounts)) {
    s.accounts = s.accounts.filter((a) => a && !/^(edit|view|show|delete|clone)$/i.test(String(a.name || a.id || '').trim()));
  }
  if (s.accountCatalogs) delete s.accountCatalogs.edit;
  if (s.accountPrices) {
    for (const fid of Object.keys(s.accountPrices)) {
      if (s.accountPrices[fid]?.edit != null) {
        delete s.accountPrices[fid].edit;
        if (Object.keys(s.accountPrices[fid]).length === 0) delete s.accountPrices[fid];
      }
    }
  }
  return s;
}

function handleRemoteState(remote) {
  if (!remote || !remote.catalog) return;
  state = sanitizeLoadedState({
    version: 1,
    catalog: normalizeCatalog(remote.catalog),
    accounts: Array.isArray(remote.accounts) && remote.accounts.length ? remote.accounts : structuredClone(DEFAULT_ACCOUNTS),
    accountPrices: remote.accountPrices || {},
    accountCatalogs: remote.accountCatalogs || {},
    salesOrders: Array.isArray(remote.salesOrders) ? remote.salesOrders : [],
    ignoredIds: Array.isArray(remote.ignoredIds) ? remote.ignoredIds.map(Number).filter(Number.isFinite) : [],
    stagedChanges: {},
    notes: remote.notes || {},
    settings: { ...DEFAULT_SETTINGS, ...(remote.settings || {}) },
    history: Array.isArray(remote.history) ? remote.history : [],
    pushLogs: Array.isArray(remote.pushLogs) ? remote.pushLogs : [],
  });
  saveLocalState(state);
  recompute();
  renderAll();
}

/* ---------- Bootstrap ---------- */

async function init() {
  syncManager.applyParamsFromUrl();
  const cached = loadLocalState();
  if (cached && Object.keys(cached.catalog.items).length > 0) {
    state = sanitizeLoadedState({ ...cached, stagedChanges: {} });
  } else {
    const localSeed = await fetchLocalSeedIfPresent();
    state = sanitizeLoadedState(localSeed ? createInitialStateFromSeed(localSeed) : createEmptyState());
    state.stagedChanges = {};
    if (localSeed) saveLocalState(state);
  }
  if (!['margins', 'profits', 'audit', 'whatif', 'whereused', 'history'].includes(prefs.activeTab)) {
    prefs.activeTab = 'margins';
    saveLocalPrefs(prefs);
  }
  if (!prefs.editUnlocked && (prefs.activeTab === 'audit' || prefs.activeTab === 'history')) {
    prefs.activeTab = 'margins';
    saveLocalPrefs(prefs);
  }
  if (prefs.marginFilter === 'staged') {
    prefs.marginFilter = 'all';
    saveLocalPrefs(prefs);
  }

  recompute();
  bindEvents();
  renderAll();

  // Connect Firebase live sync (read-only pull first!)
  syncManager.connect();

  // Detect Companion Chromium Extension
  bridge.ping();
  setTimeout(() => bridge.ping(), 600);

  // Register offline PWA service worker (skip on localhost dev)
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js?v=7').catch(() => {});
  }
}

/* ---------- Render Master ---------- */

function syncMarginsViewportHeight() {
  const mainEl = document.querySelector('.main-content');
  const vp = document.getElementById('marginsScrollViewport');
  const isLocked = prefs?.activeTab === 'margins' && window.innerWidth > 720;
  mainEl?.classList.toggle('margins-locked', isLocked);
  if (!vp) return;
  if (isLocked) {
    const top = vp.getBoundingClientRect().top;
    const avail = Math.max(260, Math.floor(window.innerHeight - top - 12));
    vp.style.height = `${avail}px`;
  } else {
    vp.style.height = '';
  }
}

function renderAll() {
  renderTopBar();
  renderSimBanner();
  renderKpis();
  renderActiveTab();
  syncMarginsViewportHeight();
  if (openDrawerFgId != null) renderDrawer(openDrawerFgId);
  if (openInsightsModalMode && !document.getElementById('insightsModal')?.hidden) {
    renderInsightsModal();
  }
}

const ADMIN_ONLY_FILTERS = new Set(['stale', 'wodrift', 'redflag', 'unpriced', 'ignored']);

function renderTopBar() {
  const meta = document.getElementById('snapshotMeta');
  if (meta) {
    meta.textContent = `${fmtDateShort(state.catalog.generatedAt)} · ${model.kpis.totalFgs} FGs`;
  }

  // Migrate any stale saved 'whatif' tab preference to 'profits'
  if (prefs.activeTab === 'whatif') {
    prefs.activeTab = 'profits';
    saveLocalPrefs(prefs);
  }

  // Keep admin-only tabs, filters & accounts locked behind PIN
  if (!prefs.editUnlocked) {
    let changed = false;
    if (prefs.activeTab === 'audit' || prefs.activeTab === 'history') {
      prefs.activeTab = 'margins';
      changed = true;
    }
    if (ADMIN_ONLY_FILTERS.has(prefs.marginFilter)) {
      prefs.marginFilter = 'all';
      changed = true;
    }
    if (!isAccountVisibleInCurrentMode(prefs.accountView)) {
      prefs.accountView = 'all';
      changed = true;
    }
    if (changed) {
      saveLocalPrefs(prefs);
      recompute();
    }
  }

  // Show/hide separated Admin controls (Cost Audit, History, Quick Sync, WF Bridge, Live Sync, admin toolbar filters/actions)
  const adminNav = document.getElementById('adminNavTabs');
  if (adminNav) adminNav.hidden = !prefs.editUnlocked;
  const quickBtn = document.getElementById('btnQuickPull');
  if (quickBtn) quickBtn.hidden = !(bridge.connected && prefs.editUnlocked);
  const bridgeBtn = document.getElementById('btnBridge');
  if (bridgeBtn) bridgeBtn.hidden = !prefs.editUnlocked;
  const syncBtn = document.getElementById('btnSync');
  if (syncBtn) syncBtn.hidden = !prefs.editUnlocked;
  document.querySelectorAll('[data-admin-only]').forEach((el) => {
    el.hidden = !prefs.editUnlocked;
  });

  // Tabs active state (both primary nav & admin nav)
  document.querySelectorAll('#navTabs .nav-tab, #adminNavTabs .nav-tab').forEach((btn) => {
    const active = btn.dataset.tab === prefs.activeTab;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    const active = panel.id === `panel-${prefs.activeTab}`;
    panel.hidden = !active;
    panel.classList.toggle('active', active);
  });

  // Stale badge on Cost Audit tab
  const staleTotal = model.kpis.staleWipCleanCount + model.kpis.staleFgCleanCount;
  const auditBadge = document.getElementById('auditTabBadge');
  auditBadge.hidden = staleTotal === 0;
  auditBadge.textContent = String(staleTotal);

  // Lock button
  const lockBtn = document.getElementById('btnLock');
  const lockLbl = document.getElementById('lockLabel');
  lockBtn.classList.toggle('unlocked', prefs.editUnlocked);
  lockLbl.textContent = prefs.editUnlocked ? 'Admin' : 'View';
}

function renderSyncPill({ status, message }) {
  const dot = document.getElementById('syncDot');
  const lbl = document.getElementById('syncLabel');
  if (!dot || !lbl) return;
  dot.className = 'dot ' + (
    status === 'live' ? 'dot-green' :
    status === 'connecting' ? 'dot-amber' :
    status === 'permission' || status === 'error' ? 'dot-red' : 'dot-muted'
  );
  lbl.textContent = status === 'live' ? 'Live' : status === 'permission' ? 'Setup Sync' : message || 'Sync';
}

function renderBridgePill({ connected, loggedIn }) {
  const dot = document.getElementById('bridgeDot');
  const lbl = document.getElementById('bridgeLabel');
  const quickBtn = document.getElementById('btnQuickPull');
  if (quickBtn) quickBtn.hidden = !(connected && prefs.editUnlocked);
  if (dot && lbl) {
    if (connected) {
      dot.className = 'dot ' + (loggedIn === false ? 'dot-amber' : 'dot-green');
      lbl.textContent = loggedIn === false ? 'WF Sign-In' : 'WF Bridge';
    } else {
      dot.className = 'dot dot-muted';
      lbl.textContent = 'Wherefour';
    }
  }
  if (prefs.activeTab === 'profits' && model) {
    renderProfitsTab();
  }
}

function handleBridgeProgress(p) {
  const banner = document.getElementById('progressBanner');
  const text = document.getElementById('progressText');
  const fill = document.getElementById('progressFill');
  if (!banner) return;
  if (p.done) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  text.textContent = p.message || 'Communicating with Wherefour…';
  const pct = p.total > 0 ? Math.min(100, Math.round((p.current / p.total) * 100)) : 12;
  fill.style.width = `${pct}%`;
}

function renderSimBanner() {
  const banner = document.getElementById('simBanner');
  const text = document.getElementById('simBannerText');
  const dot = document.getElementById('simBannerDot');
  const label = document.getElementById('simBannerLabel');
  const toggleBtn = document.getElementById('btnToggleSimBanner');
  const topbarSimWrap = document.getElementById('topbarSimControls');
  const topbarSimToggle = document.getElementById('btnTopbarSimToggle');
  const editBtn = document.getElementById('btnJumpWhatIf');
  const topbar = document.querySelector('.topbar');
  const costKeys = Object.keys(whatIfCosts);
  const priceKeys = Object.keys(whatIfPriceDeltas);
  const prodSimKeys = Object.keys(whatIfProductSims);
  const totalSaved = costKeys.length + priceKeys.length + prodSimKeys.length;

  if (topbarSimWrap) topbarSimWrap.hidden = totalSaved === 0;
  if (topbarSimToggle) {
    topbarSimToggle.textContent = simEnabled ? 'Sim: ON' : 'Sim: OFF';
    topbarSimToggle.classList.toggle('on', simEnabled);
    topbarSimToggle.classList.toggle('off', !simEnabled);
  }

  if (!totalSaved) {
    banner.hidden = true;
    banner.classList.remove('sim-paused');
    topbar?.classList.remove('sim-active');
    return;
  }
  banner.hidden = false;
  banner.classList.toggle('sim-paused', !simEnabled);
  topbar?.classList.toggle('sim-active', simEnabled);
  if (dot) dot.className = simEnabled ? 'dot dot-amber' : 'dot dot-muted';
  if (label) label.textContent = simEnabled ? 'Simulation:' : 'Sim Paused (Baseline):';
  if (toggleBtn) {
    toggleBtn.textContent = simEnabled ? 'Sim: ON' : 'Sim: OFF';
    toggleBtn.classList.toggle('on', simEnabled);
    toggleBtn.classList.toggle('off', !simEnabled);
  }
  if (editBtn) {
    editBtn.hidden = prefs.activeTab === 'profits' && leversExpanded;
    editBtn.textContent = 'Levers';
  }

  const parts = [];
  const totalKinds = (priceKeys.length ? 1 : 0) + (costKeys.length ? 1 : 0) + (prodSimKeys.length ? 1 : 0);
  if (totalKinds > 1) {
    const segs = [];
    if (priceKeys.length) segs.push(`${priceKeys.length} price`);
    if (costKeys.length) segs.push(`${costKeys.length} cost`);
    if (prodSimKeys.length) segs.push(`${prodSimKeys.length} recipe`);
    parts.push(`${segs.join(' + ')} levers`);
  } else if (priceKeys.length) {
    if (priceKeys.length <= 2) {
      for (const k of priceKeys) {
        const it = state.catalog.items[Number(k)];
        parts.push(`${it?.name || '#' + k} ${fmtSignedUsd(whatIfPriceDeltas[k], 2)}/cs`);
      }
    } else {
      parts.push(`${priceKeys.length} price levers saved`);
    }
  } else if (costKeys.length) {
    for (const k of costKeys.slice(0, 2)) {
      const it = state.catalog.items[Number(k)];
      parts.push(`${it?.name || '#' + k} ${fmtUsd(it?.stdCost, 2)} → ${fmtUsd(whatIfCosts[k], 2)}`);
    }
    if (costKeys.length > 2) parts.push(`+${costKeys.length - 2} more`);
  } else {
    for (const k of prodSimKeys.slice(0, 2)) {
      const it = state.catalog.items[Number(k)];
      parts.push(`${it?.name || '#' + k} recipe sim`);
    }
    if (prodSimKeys.length > 2) parts.push(`+${prodSimKeys.length - 2} more`);
  }

  if (simEnabled && profitsModel?.hasFilteredSales && Math.abs(profitsModel.whatIfProfitDelta) >= 1) {
    const ptStr =
      profitsModel.whatIfMarginDeltaPts != null
        ? ` (${profitsModel.whatIfMarginDeltaPts >= 0 ? '+' : ''}${profitsModel.whatIfMarginDeltaPts.toFixed(1)} pt)`
        : '';
    parts.push(`Real ${periodShortLabel(profitsModel.period)} Profit: ${fmtSignedUsd(profitsModel.whatIfProfitDelta, 0)}${ptStr}`);
  } else if (!simEnabled) {
    parts.push('click Sim: OFF to re-apply');
  }
  text.textContent = parts.join(' · ');
}

function getVisibleActiveMarginRowsForCurrentAccount() {
  const isAllMode = prefs.accountView === 'all';
  if (isAllMode) {
    return model.accountMarginRows
      .filter((ar) => !ar.fg.isIgnored && !isInactiveDraftFg(ar.fg) && isAccountVisibleInCurrentMode(ar.accountId))
      .map((ar) => ({ margin: ar.margin, laborPctCost: ar.fg.laborPctCost, isCustom: ar.isCustomPrice, fg: ar.fg }));
  }
  const activeAcc = state.accounts.find((a) => a.id === prefs.accountView) || model.defaultAccount;
  const boughtSet = activeAcc.isDefault ? null : getAccountItemIdSet(activeAcc.id);
  const out = [];
  for (const fg of model.fgRows) {
    if (fg.isIgnored || isInactiveDraftFg(fg)) continue;
    if (boughtSet && !boughtSet.has(fg.id)) continue;
    const res = resolveFgForAccount(fg, activeAcc.id, state.settings);
    out.push({ margin: res.margin, laborPctCost: fg.laborPctCost, isCustom: res.isCustom, fg });
  }
  return out;
}

function renderKpis() {
  const k = model.kpis;
  const rows = getVisibleActiveMarginRowsForCurrentAccount();
  const priced = rows.filter((r) => r.margin != null);
  const avgMargin = priced.length
    ? priced.reduce((acc, r) => acc + r.margin, 0) / priced.length
    : null;
  const withLabor = priced.filter((r) => r.laborPctCost != null);
  const avgLabor = withLabor.length
    ? withLabor.reduce((acc, r) => acc + r.laborPctCost, 0) / withLabor.length
    : null;
  const redTh = state.settings.redThreshold;
  const yelTh = state.settings.yellowThreshold;
  const negCnt = priced.filter((r) => r.margin < 0).length;
  const lowCnt = priced.filter((r) => r.margin < redTh).length;
  const watchCnt = priced.filter((r) => r.margin >= redTh && r.margin < yelTh).length;
  const healthyCnt = priced.filter((r) => r.margin >= yelTh).length;

  const lblEl = document.getElementById('kpiAvgLabel');
  const valEl = document.getElementById('kpiAvgMargin');
  const subEl = document.getElementById('kpiAvgSub');
  const avgCard = lblEl?.closest('.kpi-card');
  const acctScope =
    prefs.accountView === 'all'
      ? 'All'
      : state.accounts.find((a) => a.id === prefs.accountView)?.shortName ||
        state.accounts.find((a) => a.id === prefs.accountView)?.name ||
        'All';

  if (profitsModel?.hasFilteredSales && profitsModel.blendedMargin != null) {
    const pShort = periodShortLabel(profitsModel.period);
    const bm = profitsModel.blendedMargin;
    if (lblEl) lblEl.innerHTML = `Real Margin (${esc(acctScope)} · ${esc(pShort)})${helpDotHtml('realMargin')}`;
    if (valEl) {
      valEl.textContent = fmtPct(bm, 1);
      valEl.className = 'kpi-value ' + (bm >= yelTh ? 'kpi-val-green' : bm >= redTh ? 'kpi-val-amber' : 'kpi-val-red');
    }
    if (subEl) {
      subEl.textContent = `Catalog Avg ${fmtPct(avgMargin, 1)} · ${fmtCompactUsd(profitsModel.totalProfit)} profit`;
    }
    if (avgCard) {
      avgCard.title = `Volume-weighted Gross Margin (${fmtUsd(profitsModel.totalProfit, 0)} profit ÷ ${fmtUsd(profitsModel.totalRevenue, 0)} revenue across ${profitsModel.orderCount} orders) vs unweighted Catalog Avg ${fmtPct(avgMargin, 1)}`;
    }
  } else {
    if (lblEl) lblEl.textContent = `Catalog Avg (${acctScope})`;
    if (valEl) {
      valEl.textContent = fmtPct(avgMargin, 1);
      valEl.className = 'kpi-value' + (avgMargin != null ? (avgMargin >= yelTh ? ' kpi-val-green' : avgMargin >= redTh ? ' kpi-val-amber' : ' kpi-val-red') : '');
    }
    if (subEl) {
      subEl.textContent = `${priced.length} products · Avg Labor ${fmtPct(avgLabor, 0)}`;
    }
    if (avgCard) {
      avgCard.title = 'Unweighted average margin across priced catalog items. Sync Sales Orders on the Profits tab for real revenue-weighted margin.';
    }
  }

  document.getElementById('kpiLowCount').textContent = String(lowCnt);
  document.getElementById('kpiLowSub').textContent = negCnt > 0
    ? `${negCnt} selling BELOW cost!`
    : '0 selling below cost';

  document.getElementById('kpiWatchCount').textContent = String(watchCnt);
  document.getElementById('kpiHealthyCount').textContent = String(healthyCnt);
  document.getElementById('kpiHealthySub').textContent = priced.length > 0
    ? `${Math.round((healthyCnt / priced.length) * 100)}% of priced items`
    : 'Target met';

  const stale = k.staleWipCleanCount + k.staleFgCleanCount;
  document.getElementById('kpiStaleCount').textContent = String(stale);
  document.getElementById('kpiStaleSub').textContent = stale === 0
    ? 'All clean WIPs & FGs synced!'
    : `${k.staleWipCleanCount} WIP + ${k.staleFgCleanCount} FG · ${k.redFlagFgCount} red flags`;

  const visibleMultiAcctCount = model.accountMarginRows.filter(
    (ar) => !ar.isDefaultAccount && !ar.fg.isIgnored && isAccountVisibleInCurrentMode(ar.accountId)
  ).length;
  document.getElementById('kpiAccountCount').textContent = String(visibleMultiAcctCount);

  // Active highlight on whichever KPI card matches the current tab/filter
  document.querySelectorAll('#kpiStrip .kpi-card').forEach((card) => {
    const act = card.dataset.kpiAction;
    const isActive =
      (act === 'audit' && prefs.activeTab === 'audit') ||
      (prefs.activeTab === 'margins' && act === prefs.marginFilter);
    card.classList.toggle('active', isActive);
    card.setAttribute('aria-pressed', String(isActive));
  });
}

function renderActiveTab() {
  if (prefs.activeTab === 'margins') renderMarginsTab();
  else if (prefs.activeTab === 'profits') renderProfitsTab();
  else if (prefs.activeTab === 'audit') renderAuditTab();
  else if (prefs.activeTab === 'whereused') renderWhereUsedTab();
  else if (prefs.activeTab === 'history') renderHistoryTab();
}

/* ==========================================================================
   TAB 1: MARGINS WORKBENCH (MULTI-ACCOUNT + INLINE PRICING)
   ========================================================================== */

function getAccountItemIdSet(accountId) {
  const set = new Set((state.accountCatalogs?.[accountId] || []).map(Number).filter(Number.isFinite));
  if (isAccountCatalogLocked(accountId)) {
    return set;
  }
  for (const [fgIdStr, accMap] of Object.entries(state.accountPrices || {})) {
    if (accMap && accMap[accountId] != null && Number(accMap[accountId]) > 0) {
      set.add(Number(fgIdStr));
    }
  }
  return set;
}

function isInactiveDraftFg(fg) {
  return (
    !(fg.effectivePrice > 0) ||
    !fg.bomId ||
    fg.bucket === 'NO_ACTIVE_BOM_FG' ||
    fg.flags.includes('NO_INGREDIENTS')
  );
}

function renderAccountBar() {
  const wrap = document.getElementById('accountPills');

  const pills = [];
  const defAcc = model.defaultAccount;
  const adminOnlySet = getAdminOnlyAccountSet();
  const activeAllAcctCount = model.accountMarginRows.filter(
    (ar) => !ar.fg.isIgnored && !isInactiveDraftFg(ar.fg) && isAccountVisibleInCurrentMode(ar.accountId)
  ).length;
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === 'all' ? 'active' : ''}" data-acct="all" title="Show all active finished goods and customer-specific prices">
      <span>All Accounts</span>
      <span class="acct-cnt">${activeAllAcctCount}</span>
    </button>
  `);
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === defAcc.id ? 'active' : ''}" data-acct="${esc(defAcc.id)}">
      <span class="acct-dot" style="background:${esc(defAcc.color)}"></span>
      <span>${esc(defAcc.name)}</span>
    </button>
  `);

  const ignoredList = state.ignoredIds || [];
  const fgById = new Map(model.fgRows.map((f) => [f.id, f]));
  for (const acc of state.accounts) {
    if (acc.isDefault) continue;
    const isAdminOnly = adminOnlySet.has(acc.id);
    if (isAdminOnly && !prefs.editUnlocked) continue;
    const itemSet = getAccountItemIdSet(acc.id);
    const activeCnt = [...itemSet].filter((id) => {
      const f = fgById.get(id);
      return f && !ignoredList.includes(id) && !isInactiveDraftFg(f);
    }).length;
    pills.push(`
      <button type="button" class="acct-pill ${isAdminOnly ? 'acct-pill-admin' : ''} ${prefs.accountView === acc.id ? 'active' : ''}" data-acct="${esc(acc.id)}" title="${isAdminOnly ? '[Admin only] ' : ''}Show the ${activeCnt} products ${esc(acc.name)} buys">
        <span class="acct-dot" style="background:${esc(acc.color || '#334155')}"></span>
        <span>${esc(acc.shortName || acc.name)}</span>
        <span class="acct-cnt">${activeCnt}</span>
      </button>
    `);
  }

  wrap.innerHTML = pills.join('');

  // Show Admin-only Edit Catalog button when viewing any non-default customer
  const editCatBtn = document.getElementById('btnEditAccountCatalog');
  if (editCatBtn) {
    const selAcc = state.accounts.find((a) => a.id === prefs.accountView && !a.isDefault);
    editCatBtn.hidden = !(prefs.editUnlocked && selAcc);
    if (selAcc) {
      const locked = isAccountCatalogLocked(selAcc.id);
      editCatBtn.textContent = locked ? 'Edit Catalog (Locked)' : 'Edit Catalog';
    }
  }

  // Table headers
  const thAcct = document.getElementById('thAccount');
  const thPrice = document.getElementById('thPrice');
  const thInactAcct = document.getElementById('thInactiveAccount');
  const thInactPrice = document.getElementById('thInactivePrice');
  thAcct.hidden = prefs.accountView !== 'all';
  if (thInactAcct) thInactAcct.hidden = prefs.accountView !== 'all';
  if (thPrice) thPrice.textContent = 'Price';
  if (thInactPrice) thInactPrice.textContent = 'Price';
}

function buildMixBarHtml(fg) {
  const c = fg.components;
  const total = fg.whatIfUnit || fg.cascadedUnit || 0;
  if (!(total > 0)) return '<span class="muted">—</span>';
  const pct = (v) => Math.max(0, Math.min(100, (v / total) * 100));
  const ing = pct(c.ingredients + c.unresolved);
  const pkg = pct(c.packaging);
  const lb = pct(c.laborBakery);
  const lp = pct(c.laborPackaging);
  const oh = pct(c.overhead);
  return `
    <div class="mix-cell" data-mix-fg="${fg.id}">
      <div class="mix-bar">
        <div class="mix-seg mix-ing" style="width:${ing.toFixed(1)}%"></div>
        <div class="mix-seg mix-pkg" style="width:${pkg.toFixed(1)}%"></div>
        <div class="mix-seg mix-lb" style="width:${lb.toFixed(1)}%"></div>
        <div class="mix-seg mix-lp" style="width:${lp.toFixed(1)}%"></div>
        <div class="mix-seg mix-oh" style="width:${oh.toFixed(1)}%"></div>
      </div>
    </div>
  `;
}

let activePopoverFgId = null;

function showCostPopover(fgId, anchorEl) {
  const pop = document.getElementById('costPopover');
  if (!pop || !model) return;
  const fg = model.fgRows.find((f) => f.id === Number(fgId));
  if (!fg) return;

  const total = fg.whatIfUnit || fg.cascadedUnit || 0;
  if (!(total > 0)) return;

  const c = fg.components;
  const segments = [
    { label: 'Ingredients', value: c.ingredients + c.unresolved, color: 'var(--mix-ing)' },
    { label: 'Packaging', value: c.packaging, color: 'var(--mix-pkg)' },
    {
      label: fg.laborBakeryHrs > 0 ? `Bakery Labor (${fg.laborBakeryHrs.toFixed(2)}h)` : 'Bakery Labor',
      value: c.laborBakery,
      color: 'var(--mix-lb)',
    },
    {
      label: fg.laborPackagingHrs > 0 ? `Pkg Labor (${fg.laborPackagingHrs.toFixed(2)}h)` : 'Pkg Labor',
      value: c.laborPackaging,
      color: 'var(--mix-lp)',
    },
  ];
  if (c.overhead > 0.004) {
    segments.push({ label: 'Overhead', value: c.overhead, color: 'var(--mix-oh)' });
  }

  const totalLabor = c.laborBakery + c.laborPackaging;
  const laborPct = total > 0 ? (totalLabor / total) * 100 : 0;

  if (activePopoverFgId !== fg.id) {
    activePopoverFgId = fg.id;
    pop.innerHTML = `
      <div class="cp-head">
        <span class="cp-title">${esc(fg.name)}</span>
        <span class="cp-total">${fmtUsd(total)} / ${esc(fg.uom || 'unit')}</span>
      </div>
      <div class="cp-rows">
        ${segments.map((s) => {
          const p = (s.value / total) * 100;
          return `
            <div class="cp-row">
              <div class="cp-row-top">
                <span class="cp-row-lbl"><i class="cp-dot" style="background:${s.color}"></i>${esc(s.label)}</span>
                <span class="cp-row-vals">${fmtUsd(s.value)}<span class="cp-row-pct">(${p.toFixed(1)}%)</span></span>
              </div>
              <div class="cp-bar-track">
                <div class="cp-bar-fill" style="width:${Math.max(0, Math.min(100, p)).toFixed(1)}%;background:${s.color}"></div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
      <div class="cp-foot">
        <span>Total Labor: <strong>${fmtUsd(totalLabor)} (${laborPct.toFixed(1)}%)</strong></span>
        <span>Click row for BOM</span>
      </div>
    `;
  }

  pop.hidden = false;
  pop.setAttribute('aria-hidden', 'false');

  // Position cleanly near the hovered bar without overflowing viewport edges
  const rect = anchorEl.getBoundingClientRect();
  const pw = pop.offsetWidth || 288;
  const ph = pop.offsetHeight || 195;
  const margin = 12;

  let left = rect.right - pw;
  if (left < margin) left = Math.min(rect.left, window.innerWidth - pw - margin);
  left = Math.max(margin, Math.min(left, window.innerWidth - pw - margin));

  let top = rect.bottom + 8;
  if (top + ph > window.innerHeight - margin) {
    top = rect.top - ph - 8;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - ph - margin));

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function hideCostPopover() {
  const pop = document.getElementById('costPopover');
  if (!pop) return;
  pop.hidden = true;
  pop.setAttribute('aria-hidden', 'true');
  activePopoverFgId = null;
}

function renderMarginsTab() {
  renderAccountBar();

  // Hidden / ignored pill badge (Admin only)
  const ignPill = document.getElementById('pillIgnoredFilter');
  if (ignPill) {
    const ignCnt = model.kpis.ignoredCount || 0;
    ignPill.hidden = !prefs.editUnlocked || (ignCnt === 0 && prefs.marginFilter !== 'ignored');
    ignPill.textContent = `Hidden (${ignCnt})`;
  }

  // Sync filter pills active state
  document.querySelectorAll('#marginFilters .fpill').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === prefs.marginFilter);
  });

  // Sync sort header indicators
  document.querySelectorAll('#marginsTable th.sortable').forEach((th) => {
    const active = th.dataset.sort === prefs.sortBy;
    th.classList.toggle('active-sort', active);
    th.classList.toggle('desc', active && prefs.sortDir === 'desc');
  });

  const q = (document.getElementById('marginsSearch')?.value || '').trim().toLowerCase();
  const isAllMode = prefs.accountView === 'all';
  const defId = model.defaultAccount.id;
  const mf = prefs.marginFilter;

  // Build normalized row list for current account view (respecting View-mode account visibility)
  let rows = [];
  if (isAllMode) {
    rows = model.accountMarginRows
      .filter((ar) => isAccountVisibleInCurrentMode(ar.accountId))
      .map((ar) => ({
      rowKey: ar.rowKey,
      fg: ar.fg,
      accountId: ar.accountId,
      accountName: ar.accountName,
      accountShort: ar.accountShort,
      accountColor: ar.accountColor,
      isDefaultAccount: ar.isDefaultAccount,
      isCustom: ar.isCustomPrice,
      isFallback: false,
      price: ar.price,
      cost: ar.cost,
      margin: ar.margin,
      profit: ar.profit,
      band: ar.band,
      vsDefault: ar.vsDefault,
    }));
  } else {
    const activeAcc = state.accounts.find((a) => a.id === prefs.accountView) || model.defaultAccount;
    const boughtSet = activeAcc.isDefault ? null : getAccountItemIdSet(activeAcc.id);
    for (const fg of model.fgRows) {
      if (boughtSet && !boughtSet.has(fg.id)) continue;
      const res = resolveFgForAccount(fg, activeAcc.id, state.settings);
      rows.push({
        rowKey: `${fg.id}:${activeAcc.id}`,
        fg,
        accountId: activeAcc.id,
        accountName: activeAcc.name,
        accountShort: activeAcc.shortName || activeAcc.name,
        accountColor: activeAcc.color,
        isDefaultAccount: activeAcc.isDefault,
        isCustom: res.isCustom,
        isFallback: res.isFallback,
        price: res.price,
        cost: fg.whatIfUnit,
        margin: res.margin,
        profit: res.profit,
        band: res.band,
        vsDefault: res.vsDefault,
      });
    }
  }

  // Exclude ignored experimental items unless viewing Hidden filter
  if (mf === 'ignored') {
    rows = rows.filter((r) => r.fg.isIgnored);
  } else {
    rows = rows.filter((r) => !r.fg.isIgnored);
  }

  // Search filter (matches name, sku, account name, OR pull ingredient names!)
  if (q) {
    rows = rows.filter((r) => {
      const fg = r.fg;
      if (fg.name.toLowerCase().includes(q)) return true;
      if (fg.sku.toLowerCase().includes(q)) return true;
      if (r.accountName.toLowerCase().includes(q)) return true;
      const bom = model.activeBomForItem.get(fg.id);
      if (bom) {
        for (const p of bom.pulls) {
          const pName = state.catalog.items[p.invId]?.name || '';
          if (pName.toLowerCase().includes(q)) return true;
        }
      }
      return false;
    });
  }

  // Margin / status filter
  if (mf === 'negative') rows = rows.filter((r) => r.margin != null && r.margin < 0);
  else if (mf === 'low') rows = rows.filter((r) => r.margin != null && r.margin < state.settings.redThreshold);
  else if (mf === 'watch') rows = rows.filter((r) => r.margin != null && r.margin >= state.settings.redThreshold && r.margin < state.settings.yellowThreshold);
  else if (mf === 'healthy') rows = rows.filter((r) => r.margin != null && r.margin >= state.settings.yellowThreshold);
  else if (mf === 'multi') rows = rows.filter((r) => r.fg.customAccounts.some((ca) => isAccountVisibleInCurrentMode(ca.accountId)));
  else if (mf === 'stale') rows = rows.filter((r) => r.fg.isStale);
  else if (mf === 'wodrift') rows = rows.filter((r) => r.fg.woDiffPct != null && Math.abs(r.fg.woDiffPct) >= 15);
  else if (mf === 'redflag') rows = rows.filter((r) => r.fg.bucket === 'RED_FLAG_REVIEW_FG' || r.fg.flags.includes('NO_LABOR'));
  else if (mf === 'unpriced') rows = rows.filter((r) => !(r.price > 0));
  else if (mf === 'staged') rows = rows.filter((r) => r.fg.isStaged);

  // Sort (in All Accounts mode, group by customer order first, then sort within each customer)
  const dir = prefs.sortDir === 'desc' ? -1 : 1;
  const acctOrderMap = new Map();
  state.accounts.forEach((acc, idx) => {
    acctOrderMap.set(acc.id, acc.isDefault ? -1 : idx);
  });
  rows.sort((a, b) => {
    if (isAllMode) {
      const oa = acctOrderMap.get(a.accountId) ?? 999;
      const ob = acctOrderMap.get(b.accountId) ?? 999;
      if (oa !== ob) return oa - ob;
    }
    let va, vb;
    switch (prefs.sortBy) {
      case 'name':
        return a.fg.name.localeCompare(b.fg.name) * dir;
      case 'price':
        va = a.price || -1; vb = b.price || -1; break;
      case 'cost':
        va = a.cost || -1; vb = b.cost || -1; break;
      case 'profit':
        va = a.profit ?? -9999; vb = b.profit ?? -9999; break;
      case 'labor':
        va = a.fg.laborPctCost ?? -1; vb = b.fg.laborPctCost ?? -1; break;
      case 'margin':
      default:
        va = a.margin ?? (dir === 1 ? 9999 : -9999);
        vb = b.margin ?? (dir === 1 ? 9999 : -9999);
        break;
    }
    return (va - vb) * dir;
  });

  // Split inactive/unpriced/no-BOM/draft items out of the main list into the Admin-only collapsible bottom section
  let mainRows = rows;
  let inactiveRows = [];
  const shouldSeparateDrafts = !prefs.editUnlocked || (mf === 'all' && !q);
  if (shouldSeparateDrafts) {
    mainRows = [];
    for (const r of rows) {
      if (isInactiveDraftFg(r.fg)) inactiveRows.push(r);
      else mainRows.push(r);
    }
  }

  document.getElementById('marginsCountNote').textContent =
    `Showing ${mainRows.length} ${isAllMode ? 'active account-margin lines' : 'active finished goods'}` +
    (prefs.editUnlocked && inactiveRows.length ? ` (+ ${inactiveRows.length} unpriced/draft below)` : '') +
    ' · Click any row for full recipe & customer pricing';

  const tbody = document.getElementById('marginsTbody');
  const tableCard = document.getElementById('marginsTableCard');
  const multiList = document.getElementById('multiGroupList');
  const inactiveSec = document.getElementById('inactiveSection');
  const inactiveTbody = document.getElementById('inactiveTbody');
  const inactiveWrap = document.getElementById('inactiveTableWrap');
  const btnTogInact = document.getElementById('btnToggleInactive');

  // Grouped cards modes on All Accounts:
  //   1) Multi-Account filter -> grouped by Product card
  //   2) All other All Accounts views -> grouped by Customer card in account order
  const hasCatalog = Object.keys(state.catalog.items).length > 0;
  const useGroupedMultiView = mf === 'multi' && isAllMode && hasCatalog;
  const useGroupedAcctView = !useGroupedMultiView && isAllMode && hasCatalog;
  if (tableCard) tableCard.hidden = useGroupedMultiView || useGroupedAcctView;
  if (multiList) multiList.hidden = !(useGroupedMultiView || useGroupedAcctView);

  if (useGroupedMultiView) {
    if (inactiveSec) inactiveSec.hidden = true;
    const byFg = new Map();
    for (const r of mainRows) {
      if (!byFg.has(r.fg.id)) byFg.set(r.fg.id, { fg: r.fg, entries: [] });
      byFg.get(r.fg.id).entries.push(r);
    }
    const groups = [...byFg.values()];
    for (const g of groups) {
      // Keep default account first, then follow the configured customer order
      g.entries.sort((a, b) => {
        const oa = acctOrderMap.get(a.accountId) ?? 999;
        const ob = acctOrderMap.get(b.accountId) ?? 999;
        if (oa !== ob) return oa - ob;
        return (a.margin ?? 9999) - (b.margin ?? 9999);
      });
      g.minMargin = Math.min(...g.entries.map((e) => e.margin ?? 9999));
    }
    groups.sort((a, b) => {
      if (prefs.sortBy === 'name') return a.fg.name.localeCompare(b.fg.name) * dir;
      if (prefs.sortBy === 'cost') return ((a.fg.whatIfUnit || 0) - (b.fg.whatIfUnit || 0)) * dir;
      return (a.minMargin - b.minMargin) * dir;
    });

    document.getElementById('marginsCountNote').textContent =
      `Showing ${groups.length} multi-account products (${mainRows.length} account-price rows) · Click any card for full recipe`;

    if (!groups.length) {
      multiList.innerHTML = '<div class="table-card" style="padding:28px;text-align:center" class="muted">No multi-account products match your search.</div>';
      return;
    }

    multiList.innerHTML = groups.map(({ fg, entries }) => `
      <div class="multi-group-card" data-fg-id="${fg.id}">
        <div class="mg-head">
          <div class="mg-head-left">
            <span class="mg-title">${esc(fg.name)}</span>
            ${fg.sku ? `<span class="sku-tag">${esc(fg.sku)}</span>` : ''}
            <span class="count-chip">${entries.length} accounts</span>
          </div>
          <div class="mg-head-right">
            <span class="mg-cost-tag">Shared Cost: <strong>${fmtUsd(fg.whatIfUnit)}</strong> / ${esc(fg.uom || 'unit')}</span>
            ${buildMixBarHtml(fg)}
          </div>
        </div>
        <div class="table-scroll">
          <table class="mg-table">
            <thead>
              <tr>
                <th>Account</th>
                <th class="ctr">Price</th>
                <th class="ctr">vs US Foods</th>
                <th class="ctr">Margin</th>
                <th class="ctr">Profit</th>
              </tr>
            </thead>
            <tbody>
              ${entries.map((r) => `
                <tr>
                  <td>
                    <span class="acct-badge">
                      <span class="acct-dot" style="background:${esc(r.accountColor)}"></span>
                      ${esc(r.accountName)}
                    </span>
                  </td>
                  <td class="ctr"><strong>${r.price > 0 ? fmtUsd(r.price) : '—'}</strong></td>
                  <td class="ctr">${r.isDefaultAccount ? '<span class="muted">Base price</span>' : `<span class="${r.vsDefault > 0 ? 'sub-val down' : 'sub-val up'}" style="display:inline;font-size:12px">${fmtSignedUsd(r.vsDefault)}</span>`}</td>
                  <td class="ctr"><span class="margin-pill mp-${r.band}">${fmtPct(r.margin)}</span></td>
                  <td class="ctr"><strong>${r.profit != null ? fmtSignedUsd(r.profit) : '—'}</strong></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `).join('');
    return;
  }

  if (Object.keys(state.catalog.items).length === 0) {
    if (inactiveSec) inactiveSec.hidden = true;
    tbody.innerHTML = `
      <tr>
        <td colspan="${isAllMode ? 7 : 6}" style="text-align:center;padding:34px 18px;">
          <div style="max-width:480px;margin:0 auto">
            <h3 style="margin:0 0 6px;font-size:16px">Connect Your Wherefour Catalog</h3>
            <p class="muted" style="margin:0 0 14px">
              For privacy, live recipes and pricing are kept out of public GitHub source code and sync privately through your Firebase database or local Wherefour bridge.
            </p>
            <div style="display:flex;gap:8px;justify-content:center;flex-wrap:wrap">
              <button type="button" class="btn-primary" id="btnEmptyPull">Pull Live from Wherefour</button>
              <label class="btn-outline file-btn">
                Import Snapshot / Seed JSON
                <input type="file" id="fileEmptyImport" accept=".json,application/json" hidden />
              </label>
            </div>
          </div>
        </td>
      </tr>`;
    return;
  }

  const renderRowHtml = (r, showAcctCol = isAllMode) => {
    const f = r.fg;
    const isStagedPrice = r.isDefaultAccount && f.stagedPrice != null;
    const trClass = [
      'clickable',
      f.isStaged ? 'row-staged' : '',
      r.band === 'negative' ? 'row-negative' : '',
      openDrawerFgId === f.id ? 'row-selected' : '',
    ].filter(Boolean).join(' ');

    // Badges on product name (technical BOM / audit flags appear only in Admin Mode)
    const badges = [];
    if (f.sku) badges.push(`<span class="sku-tag">${esc(f.sku)}</span>`);
    if (prefs.editUnlocked) {
      if (f.bucket === 'RED_FLAG_REVIEW_FG') badges.push(`<span class="flag-pill fp-red" title="${esc(f.flags.join(', '))}">BOM Flag</span>`);
      else if (f.bucket === 'NO_ACTIVE_BOM_FG') badges.push(`<span class="flag-pill fp-gray">No BOM</span>`);
      else if (f.flags.includes('NO_LABOR')) badges.push(`<span class="flag-pill fp-amber">0 Labor</span>`);
      if (f.hasHigherNonDefaultPrice && r.isDefaultAccount && isAccountVisibleInCurrentMode(f.highestPriceEntry?.accountId)) {
        badges.push(`<span class="flag-pill fp-indigo" title="${esc(f.highestPriceEntry.accountName)} pays ${fmtUsd(f.highestPriceEntry.price)} vs USF ${fmtUsd(f.effectivePrice)}">Higher Acct</span>`);
      }
    }

    // Inline mini-chips for OTHER visible custom account margins when viewing US Foods
    let acctChips = '';
    const visCustom = f.customAccounts.filter((ca) => isAccountVisibleInCurrentMode(ca.accountId));
    if (prefs.accountView === defId && visCustom.length > 0) {
      acctChips = `<div class="acct-chip-row">${visCustom.map((ca) =>
        `<span class="acct-mini" style="border-left:3px solid ${esc(ca.color)}" title="${esc(ca.accountName)}: ${fmtUsd(ca.price)} → ${fmtPct(ca.margin)} margin (${fmtSignedUsd(ca.vsDefault)} vs USF)">${esc(ca.shortName)} ${fmtUsd(ca.price)} · <strong>${fmtPct(ca.margin)}</strong></span>`
      ).join('')}</div>`;
    }

    // Price subtitle
    let priceSub = '';
    if (isStagedPrice) {
      priceSub = `<span class="sub-val indigo">was ${fmtUsd(f.basePrice)}</span>`;
    } else if (r.isCustom) {
      priceSub = `<span class="sub-val">${fmtSignedUsd(r.vsDefault)} vs USF</span>`;
    } else if (r.isFallback) {
      priceSub = `<span class="sub-val">USF default</span>`;
    }

    // Cost subtitle (WF stored drift & WO avg notes appear only in Admin Mode; What-If sim delta always shows when active)
    let costSub = '';
    if (model.hasWhatIf && Math.abs(f.whatIfDelta) >= 0.005) {
      costSub = `<span class="sub-val amber">sim ${fmtSignedUsd(f.whatIfDelta)}</span>`;
    } else if (prefs.editUnlocked && f.isStale) {
      const cls = f.deltaVsStored > 0 ? 'up' : 'down';
      costSub = `<span class="sub-val ${cls}">WF ${fmtUsd(f.storedStd)} (${fmtSignedUsd(f.deltaVsStored)})</span>`;
    } else if (prefs.editUnlocked && f.woDiffPct != null && Math.abs(f.woDiffPct) >= 15) {
      costSub = `<span class="sub-val amber">WO avg ${fmtUsd(f.wavgCost)}</span>`;
    }

    // Margin delta subtitle (Admin Mode only)
    let marginSub = '';
    if (prefs.editUnlocked && r.isDefaultAccount && f.isStale && f.marginDrift != null && Math.abs(f.marginDrift) >= 0.2) {
      const cls = f.marginDrift < 0 ? 'up' : 'down';
      marginSub = `<span class="sub-val ${cls}">was ${fmtPct(f.marginStored)}</span>`;
    }

    return `
      <tr class="${trClass}" data-fg-id="${f.id}">
        <td>
          <div class="prod-name">
            <span>${esc(f.name)}</span>
            ${badges.join('')}
          </div>
          ${acctChips}
        </td>
        ${showAcctCol ? `
          <td>
            <span class="acct-badge">
              <span class="acct-dot" style="background:${esc(r.accountColor)}"></span>
              ${esc(r.accountShort)}
            </span>
          </td>` : ''}
        <td class="ctr">
          <strong class="num ${isStagedPrice ? 'sub-val indigo' : ''}" style="${isStagedPrice ? 'display:inline;font-size:inherit;margin:0' : ''}">${r.price > 0 ? fmtUsd(r.price) : '—'}</strong>
          ${priceSub}
        </td>
        <td class="ctr">
          <strong>${r.cost > 0 ? fmtUsd(r.cost) : '—'}</strong>
          ${costSub}
        </td>
        <td class="ctr">
          <span class="margin-pill mp-${r.band}">${fmtPct(r.margin)}</span>
          ${marginSub}
        </td>
        <td class="ctr">
          <strong>${r.profit != null ? fmtSignedUsd(r.profit) : '—'}</strong>
        </td>
        <td class="ctr">${buildMixBarHtml(f)}</td>
      </tr>
    `;
  };

  if (useGroupedAcctView) {
    if (!mainRows.length) {
      multiList.innerHTML = '<div class="table-card" style="padding:28px;text-align:center"><span class="muted">No finished goods match your current filters.</span></div>';
    } else {
      const groups = [];
      const groupByAcct = new Map();
      for (const r of mainRows) {
        let g = groupByAcct.get(r.accountId);
        if (!g) {
          g = {
            accountId: r.accountId,
            accountName: r.accountName,
            accountColor: r.accountColor,
            rows: [],
            marginSum: 0,
            marginCount: 0,
          };
          groupByAcct.set(r.accountId, g);
          groups.push(g);
        }
        g.rows.push(r);
        if (r.margin != null) {
          g.marginSum += r.margin;
          g.marginCount += 1;
        }
      }

      document.getElementById('marginsCountNote').textContent =
        `Showing ${mainRows.length} active lines across ${groups.length} ${groups.length === 1 ? 'account' : 'accounts'}` +
        (prefs.editUnlocked && inactiveRows.length ? ` (+ ${inactiveRows.length} unpriced/draft below)` : '') +
        ' · Click any row for full recipe & customer pricing';

      const sortCls = (key) => {
        if (prefs.sortBy !== key) return 'sortable';
        return prefs.sortDir === 'desc' ? 'sortable active-sort desc' : 'sortable active-sort';
      };

      multiList.innerHTML = groups.map((g) => {
        const avgStr = g.marginCount > 0 ? fmtPct(g.marginSum / g.marginCount) : null;
        return `
          <div class="acct-group-card" data-acct-group="${esc(g.accountId)}">
            <div class="mg-head">
              <div class="mg-head-left">
                <span class="acct-dot" style="background:${esc(g.accountColor)}"></span>
                <span class="mg-title">${esc(g.accountName)}</span>
                <span class="count-chip">${g.rows.length} ${g.rows.length === 1 ? 'item' : 'items'}</span>
              </div>
              <div class="mg-head-right">
                ${avgStr ? `<span class="mg-cost-tag">Avg Margin: <strong>${avgStr}</strong></span>` : ''}
              </div>
            </div>
            <div class="table-scroll">
              <table class="data-table ag-table">
                <thead>
                  <tr>
                    <th class="${sortCls('name')}" data-sort="name">Finished Good / SKU</th>
                    <th class="ctr ${sortCls('price')}" data-sort="price">Price</th>
                    <th class="ctr ${sortCls('cost')}" data-sort="cost">Cost</th>
                    <th class="ctr ${sortCls('margin')}" data-sort="margin">Margin</th>
                    <th class="ctr ${sortCls('profit')}" data-sort="profit">Profit</th>
                    <th class="ctr ${sortCls('labor')}" data-sort="labor">Breakdown</th>
                  </tr>
                </thead>
                <tbody>
                  ${g.rows.map((r) => renderRowHtml(r, false)).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `;
      }).join('');
    }
  } else if (!mainRows.length) {
    tbody.innerHTML = `<tr><td colspan="${isAllMode ? 7 : 6}" class="muted" style="text-align:center;padding:28px;">No finished goods match your current filters.</td></tr>`;
  } else {
    tbody.innerHTML = mainRows.map((r) => renderRowHtml(r, isAllMode)).join('');
  }

  // Collapsible Unpriced / Draft / No-BOM section below the main table (Admin Mode only!)
  if (inactiveSec && inactiveTbody && inactiveWrap && btnTogInact) {
    if (prefs.editUnlocked && inactiveRows.length > 0) {
      inactiveSec.hidden = false;
      document.getElementById('inactiveCountChip').textContent = String(inactiveRows.length);
      document.getElementById('inactiveChevron').textContent = showInactiveRows ? '▾' : '▸';
      document.getElementById('inactiveActionLbl').textContent = showInactiveRows ? 'Hide items' : `Show ${inactiveRows.length} items`;
      btnTogInact.setAttribute('aria-expanded', String(showInactiveRows));
      inactiveWrap.hidden = !showInactiveRows;
      inactiveTbody.innerHTML = showInactiveRows ? inactiveRows.map((r) => renderRowHtml(r, isAllMode)).join('') : '';
    } else {
      inactiveSec.hidden = true;
      inactiveTbody.innerHTML = '';
    }
  }
}

/* ==========================================================================
   TAB: PROFITS & REAL VOLUME-WEIGHTED MARGIN ANALYTICS
   ========================================================================== */

const METRIC_TIPS = {
  realMargin: {
    title: 'Real Blended Margin vs. Catalog Avg',
    body: 'Weighted by actual sales dollars: Total Gross Profit ÷ Total Revenue. High-volume sellers have a much bigger impact here than slow movers.',
    ex: 'Catalog Avg gives every SKU 1 equal vote, so a few high-volume low-margin items can pull Real Margin well below Catalog Avg.',
  },
  grossProfit: {
    title: 'Gross Profit ($)',
    body: 'Actual billed revenue minus current BOM cost (ingredients, packaging, and direct labor). This is what pays rent, utilities, equipment, delivery, and net profit.',
    ex: 'High volume × small $/case can produce big Gross Profit dollars even at a thin margin %.',
  },
  profitPerHr: {
    title: 'Profit / Labor Hour ($/hr)',
    body: 'Gross profit earned for every hour of Bakery + Packaging labor on the BOM — your return on staff and oven time after direct wages are already paid.',
    ex: 'Higher $/hr = more money toward overhead per hour worked. Note: ~2,080 hrs ≈ 1 full-time employee/yr (verify BOM labor hours match floor speed).',
  },
  marginImpact: {
    title: 'Margin Impact (+pt / −pt) & +$1/cs',
    body: 'Shows how many percentage points this single item pulls the entire bakery’s Real Margin up (+) or down (−) compared to the rest of your sales.',
    ex: 'The +$1/cs line below shows pure extra profit gained if you raise this product’s price by just $1/case at current volume.',
  },
  biggestDrains: {
    title: 'Biggest Drains & Margin Drag',
    body: 'Ranks products by the biggest real percentage-point drag on your bakery’s overall Real Margin — combining volume and low/negative margin so tiny one-off special orders don’t crowd out real high-impact items.',
    ex: 'Focus here first for small price bumps or recipe/labor tightening — small changes move huge dollars.',
  },
  revenueMix: {
    title: 'Where Your Revenue & Margin Live',
    body: 'Breaks your actual sales dollars into margin bands so you can see whether most revenue comes from healthy items or thin-margin volume drivers.',
    ex: 'If a big slice of revenue sits under 30%, Real Blended Margin will trail Catalog Avg.',
  },
  levers: {
    title: 'Levers & Profit Simulator',
    body: 'Browse and simulate price changes across all Finished Goods (sold items ranked first by volume & margin, followed by remaining catalog items) alongside Labor and Raw Material costs ranked by real spend.',
    ex: 'Read-only sandbox: test ±$1/cs price changes, ±$1/hr labor rates, or ±10% ingredient & packaging cost shifts live without changing Wherefour.',
  },
  batchYield: {
    title: 'Batch Yield Physics',
    body: 'Simulates getting more (or fewer) cases out of the same batch. Ingredients, labor, and overhead spread across the new yield, while per-case packaging (boxes, bags, labels) stays constant.',
    ex: 'Example: cutting scrap so a batch yields 16 cases instead of 14.5 trims ingredient & labor cost per case immediately.',
  },
  breakevenVol: {
    title: 'Volume Break-Even Cushion',
    body: 'Shows how much sales volume you could afford to lose on a price increase (or how much extra volume you would need on a discount) to make the exact same total gross profit dollars.',
    ex: 'If raising price lifts profit/case from $4 to $6 (+50%), you could lose up to 33% of cases and still earn identical profit.',
  },
};

function helpDotHtml(tipKey) {
  const title = METRIC_TIPS[tipKey]?.title || 'Metric explanation';
  return `&nbsp;<span class="help-dot" data-tip="${esc(tipKey)}" tabindex="0" role="button" aria-label="Explain ${esc(title)}">?</span>`;
}

function getDrawerBreakevenTip() {
  const sb = getCurrentDrawerSandbox();
  if (!sb) return METRIC_TIPS.breakevenVol;

  if (sb.isDirty && sb.basePrimaryProfit != null && sb.basePrimaryProfit > 0.01 && (sb.simPrimaryProfit == null || sb.simPrimaryProfit <= 0.01)) {
    return {
      title: 'Below Cost Warning',
      body: `At ${fmtUsd(sb.simPrimaryPrice)}, this product sells at or below simulated cost (${fmtUsd(sb.simCost)}) — every case loses money.`,
      ex: `Raise price above ${fmtUsd(sb.simCost)} or reduce recipe/labor costs to return to positive profit.`,
      tone: 'amber',
    };
  }

  if (sb.breakevenVolPct != null && Math.abs(sb.breakevenVolPct) >= 0.5) {
    if (sb.breakevenVolPct < 0) {
      const pct = Math.abs(sb.breakevenVolPct).toFixed(0);
      const csNote = sb.breakevenCasesDelta != null ? ` (${fmtQty(Math.abs(sb.breakevenCasesDelta))} cs)` : '';
      return {
        title: `Volume Cushion: up to ${pct}%`,
        body: `You could lose up to ${pct}% of volume${csNote} and still earn the exact same gross profit${sb.basePeriodProfit > 0 ? ` (${fmtUsd(sb.basePeriodProfit, 0)})` : ''}.`,
        ex: `Profit per ${sb.fg.uom} rose from ${fmtUsd(sb.basePrimaryProfit)} → ${fmtUsd(sb.simPrimaryProfit)}, giving you room to absorb volume drops.`,
        tone: 'green',
      };
    }
    const pct = sb.breakevenVolPct.toFixed(0);
    const csNote = sb.breakevenCasesDelta != null ? ` (+${fmtQty(sb.breakevenCasesDelta)} cs)` : '';
    return {
      title: `Break-Even Needed: +${pct}%`,
      body: `You would need +${pct}% more volume${csNote} just to earn the same gross profit${sb.basePeriodProfit > 0 ? ` (${fmtUsd(sb.basePeriodProfit, 0)})` : ''}.`,
      ex: `Profit per ${sb.fg.uom} dropped from ${fmtUsd(sb.basePrimaryProfit)} → ${fmtUsd(sb.simPrimaryProfit)}, so extra volume is required to stay even.`,
      tone: 'amber',
    };
  }

  return {
    title: 'Margin & Volume Cushion',
    body: 'Adjust Test Price, Margin, or recipe/labor levers to see your live Volume Cushion — how much volume you could afford to lose (or would need to gain) to hold your current gross profit.',
    ex: 'Tip: tap 30% or +$1 above, then hover this ? badge to see your exact break-even cushion.',
    tone: '',
  };
}

function showMetricTip(tipKey, anchorEl) {
  const pop = document.getElementById('metricTip');
  const info = tipKey === 'drawerBreakeven' ? getDrawerBreakevenTip() : METRIC_TIPS[tipKey];
  if (!pop || !info || !anchorEl) return;

  activeMetricTipKey = tipKey;
  activeMetricTipAnchor = anchorEl;
  pop.className = 'metric-tip' + (info.tone ? ` mt-${info.tone}` : '');
  pop.innerHTML = `
    <div class="mt-title">${esc(info.title)}</div>
    <div class="mt-body">${esc(info.body)}</div>
    ${info.ex ? `<div class="mt-ex">${esc(info.ex)}</div>` : ''}
  `;
  pop.hidden = false;
  pop.setAttribute('aria-hidden', 'false');

  const rect = anchorEl.getBoundingClientRect();
  const pw = pop.offsetWidth || 300;
  const ph = pop.offsetHeight || 130;
  const margin = 12;

  let left = rect.left + rect.width / 2 - pw / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - pw - margin));

  let top = rect.bottom + 8;
  if (top + ph > window.innerHeight - margin) {
    top = rect.top - ph - 8;
  }
  top = Math.max(margin, Math.min(top, window.innerHeight - ph - margin));

  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

function hideMetricTip() {
  const pop = document.getElementById('metricTip');
  if (!pop) return;
  pop.hidden = true;
  pop.setAttribute('aria-hidden', 'true');
  activeMetricTipKey = null;
  activeMetricTipAnchor = null;
}

function renderProfitsGuide() {
  const panel = document.getElementById('profitsGuidePanel');
  const btn = document.getElementById('btnToggleProfitsGuide');
  if (btn) {
    btn.classList.toggle('active', showProfitsGuide);
    btn.setAttribute('aria-expanded', String(showProfitsGuide));
  }
  if (!panel) return;
  panel.hidden = !showProfitsGuide;
  if (!showProfitsGuide) {
    panel.innerHTML = '';
    return;
  }
  panel.innerHTML = `
    <div class="pg-head">
      <div class="pg-head-title">
        <span>How to Read the Profits Tab</span>
        <span class="muted" style="font-size:11.5px;font-weight:600">Hover or tap any <strong>?</strong> badge for quick reminders</span>
      </div>
      <button type="button" class="btn-xs" id="btnCloseProfitsGuide">Hide Guide</button>
    </div>
    <div class="pg-grid">
      <div class="pg-card">
        <div class="pg-card-title">Real Margin vs. Catalog Avg</div>
        <div class="pg-card-body"><strong>Real Blended Margin</strong> weights every product by actual sales dollars (Total Profit &divide; Total Revenue). Catalog Avg gives every SKU one equal vote regardless of volume.</div>
        <div class="pg-card-ex">If high-volume sellers sit under 30%, Real Margin will be much lower than Catalog Avg.</div>
      </div>
      <div class="pg-card">
        <div class="pg-card-title">High Profit $ + Low Margin %</div>
        <div class="pg-card-body">Thin profit per case times massive case volume still brings in big gross profit dollars &mdash; while taking a large share of revenue to earn a smaller share of profit.</div>
        <div class="pg-card-ex">Look at <strong>+$1/cs</strong>: on 10,000 cases, a $1 price bump adds +$10,000 straight to profit.</div>
      </div>
      <div class="pg-card">
        <div class="pg-card-title">Margin Impact (+pt / &minus;pt)</div>
        <div class="pg-card-body">Shows how many percentage points one product pulls the whole bakery&rsquo;s Real Margin <strong>up (+)</strong> or <strong>down (&minus;)</strong> compared to all other sales.</div>
        <div class="pg-card-ex">&minus;2.5 pt means without that item, the rest of the bakery&rsquo;s margin would be 2.5% higher.</div>
      </div>
      <div class="pg-card">
        <div class="pg-card-title">Profit / Labor Hour ($/hr)</div>
        <div class="pg-card-body">Gross profit left over per hour of Bakery + Packaging labor (after ingredients, packaging &amp; direct wages) to cover rent, utilities, delivery, and net profit.</div>
        <div class="pg-card-ex">Compare $/hr across items (~2,080h &asymp; 1 full-time worker/yr). Always check BOM labor speed too.</div>
      </div>
    </div>
  `;
}

function buildLeverSimDividerHtml(simCount, remainingLabel = 'Remaining') {
  return `
    <div class="lever-sim-divider">
      <span>&#8593; ${simEnabled ? 'Simulated' : 'Paused Sim'} (${simCount})</span>
      <span class="lever-sim-divider-line" aria-hidden="true"></span>
      <span>${esc(remainingLabel)}</span>
    </div>
  `;
}

function buildProfitsLeversHtml(pm) {
  const pq = leverPriceSearch.trim().toLowerCase();
  const iq = leverInputSearch.trim().toLowerCase();
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // Left column: ALL Pricing Levers — consolidate simulated items (price or product sim) to the top
  let priceRows = pm.topPriceLevers || [];
  if (pq) {
    priceRows = priceRows.filter((r) => r.name.toLowerCase().includes(pq) || r.sku.toLowerCase().includes(pq));
  }
  const isPriceRowSim = (r) => hasOwn(whatIfPriceDeltas, r.fgId) || hasOwn(whatIfProductSims, r.fgId);
  const simPriceRows = priceRows.filter(isPriceRowSim);
  const otherPriceRows = priceRows.filter((r) => !isPriceRowSim(r));

  // Right column: Labor + ALL Real-Spend Raw Materials / Packaging — consolidate simulated inputs to the top
  const laborRows = (pm.laborLevers || []).filter((l) => !iq || l.name.toLowerCase().includes(iq));
  let rmRows = pm.topInputLevers || [];
  if (iq) {
    rmRows = rmRows.filter((r) =>
      r.name.toLowerCase().includes(iq) ||
      (r.category || '').toLowerCase().includes(iq) ||
      (r.sku || '').toLowerCase().includes(iq)
    );
  }
  const simLaborRows = laborRows.filter((l) => hasOwn(whatIfCosts, l.id));
  const otherLaborRows = laborRows.filter((l) => !hasOwn(whatIfCosts, l.id));
  const simRmRows = rmRows.filter((rm) => hasOwn(whatIfCosts, rm.id));
  const otherRmRows = rmRows.filter((rm) => !hasOwn(whatIfCosts, rm.id));
  const simInputCount = simLaborRows.length + simRmRows.length;
  const otherInputCount = otherLaborRows.length + otherRmRows.length;
  const totalInputCount = laborRows.length + rmRows.length;

  const hasPriceOverrides = Object.keys(whatIfPriceDeltas).length > 0 || Object.keys(whatIfProductSims).length > 0;
  const hasCostOverrides = Object.keys(whatIfCosts).length > 0;
  const hasAnySaved = hasSavedSimulations();
  const simTogglePillHtml = hasAnySaved
    ? `<button type="button" class="sim-toggle-btn ${simEnabled ? 'on' : 'off'}" data-toggle-sim="1" style="padding:2px 8px;font-size:11px;text-transform:none;letter-spacing:0" title="Toggle simulation ON/OFF to compare against baseline without resetting">${simEnabled ? 'Sim: ON' : 'Sim: OFF'}</button>`
    : '';
  const activeAcct = prefs.accountView !== 'all' ? state.accounts.find((a) => a.id === prefs.accountView) : null;
  const acctScopePrefix = activeAcct ? `${activeAcct.shortName || activeAcct.name} · ` : '';

  const renderPriceRow = (r) => {
    const hasPriceSim = hasOwn(whatIfPriceDeltas, r.fgId);
    const hasProdSim = hasOwn(whatIfProductSims, r.fgId);
    const isSavedSim = hasPriceSim || hasProdSim;
    const rowCls = isSavedSim ? (simEnabled ? 'overridden' : 'sim-paused') : '';
    const priceImpact = r.priceDelta * r.casesSold;
    const hasVol = r.casesSold > 0;

    let impactHtml = '';
    if (isSavedSim && !simEnabled) {
      const savedDelta = hasPriceSim ? Number(whatIfPriceDeltas[r.fgId]) : 0;
      impactHtml = `<strong class="muted">Paused</strong><span>${hasPriceSim ? `${fmtSignedUsd(savedDelta, 2)}/cs` : 'product sim'}</span>`;
    } else if (r.isPriceOverridden && hasProdSim) {
      const totalDelta = r.whatIfProfitDelta ?? priceImpact;
      impactHtml = hasVol
        ? `<strong style="color:${totalDelta >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(totalDelta, 0)}</strong><span>${fmtSignedUsd(r.priceDelta, 2)}/cs + sim</span>`
        : `<strong style="color:var(--accent)">${fmtSignedUsd(r.priceDelta, 2)}/cs</strong><span>+ product sim</span>`;
    } else if (r.isPriceOverridden) {
      impactHtml = hasVol
        ? `<strong style="color:${priceImpact >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(priceImpact, 0)}</strong><span>${fmtSignedUsd(r.priceDelta, 2)}/cs</span>`
        : `<strong style="color:var(--accent)">${fmtSignedUsd(r.priceDelta, 2)}/cs</strong><span>0 cs in period</span>`;
    } else if (hasProdSim && simEnabled) {
      const totalDelta = r.whatIfProfitDelta ?? 0;
      impactHtml = hasVol && Math.abs(totalDelta) >= 1
        ? `<strong style="color:${totalDelta >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(totalDelta, 0)}</strong><span>product sim</span>`
        : `<strong style="color:var(--accent)">Active</strong><span>product sim</span>`;
    } else if (hasVol) {
      impactHtml = `<strong style="color:var(--fg-secondary)">+${fmtCompactUsd(r.plusOneDollarImpact)}</strong><span>per +$1/cs</span>`;
    } else {
      impactHtml = `<strong class="muted">—</strong><span>0 cs in period</span>`;
    }

    return `
      <div class="lever-row ${rowCls}" data-lever-fg-id="${r.fgId}">
        <div class="lever-meta">
          <div class="lever-name">
            <span class="lever-name-txt" title="${esc(r.name)}">${esc(r.name)}</span>
            <span class="margin-pill mp-${r.band}" style="font-size:11px;padding:0 4px">${fmtPct(r.margin, 1)}</span>
            ${hasProdSim ? `<span class="flag-pill ${simEnabled ? 'fp-amber' : 'fp-gray'}">Sim</span>` : ''}
          </div>
          <div class="lever-sub">${hasVol ? `${fmtQty(r.casesSold)} cs · avg` : '0 cs · list'} ${fmtUsd(r.baseAvgBilledPrice)} · cost ${fmtUsd(r.unitCost)}</div>
        </div>
        <div class="lever-ctrl">
          <button type="button" class="btn-lstep" data-lever-pstep="${r.fgId}:-1" title="Subtract $1/case">&minus;$1</button>
          <input type="number" step="0.25" min="0" class="inline-input lever-in" value="${r.avgBilledPrice.toFixed(2)}" data-lever-price="${r.fgId}" title="Simulated price per case" />
          <button type="button" class="btn-lstep" data-lever-pstep="${r.fgId}:1" title="Add $1/case">+$1</button>
        </div>
        <div class="lever-impact">${impactHtml}</div>
      </div>
    `;
  };

  const renderLaborRow = (l) => {
    const isSavedSim = hasOwn(whatIfCosts, l.id);
    const rowCls = isSavedSim ? (simEnabled ? 'overridden' : 'sim-paused') : '';
    const savedCost = isSavedSim ? Number(whatIfCosts[l.id]) : l.stdCost;
    const impactHtml = isSavedSim && !simEnabled
      ? `<strong class="muted">Paused</strong><span>${fmtSignedUsd(savedCost - l.stdCost, 2)}/hr</span>`
      : l.isOverridden
        ? `<strong style="color:${l.profitImpact >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(l.profitImpact, 0)}</strong><span>${fmtSignedUsd(l.simCost - l.stdCost, 2)}/hr</span>`
        : `<strong style="color:var(--fg-secondary)">&plusmn;${fmtCompactUsd(l.oneDollarImpact)}</strong><span>per $1/hr</span>`;

    return `
      <div class="lever-row ${rowCls}" data-lever-input-id="${l.id}">
        <div class="lever-meta">
          <div class="lever-name">
            <span class="lever-name-txt">${esc(l.name)}</span>
            <span class="flag-pill fp-amber">Labor</span>
          </div>
          <div class="lever-sub">${l.totalQty.toLocaleString('en-US', { maximumFractionDigits: 0 })} hrs · ${fmtCompactUsd(l.baseSpend)} spend</div>
        </div>
        <div class="lever-ctrl">
          <button type="button" class="btn-lstep" data-lever-cstep="${l.id}:-1" title="Subtract $1/hr">&minus;$1</button>
          <input type="number" step="0.25" min="0" class="inline-input lever-in" value="${l.simCost.toFixed(2)}" data-lever-cost="${l.id}" title="Simulated hourly rate" />
          <button type="button" class="btn-lstep" data-lever-cstep="${l.id}:1" title="Add $1/hr">+$1</button>
        </div>
        <div class="lever-impact">${impactHtml}</div>
      </div>
    `;
  };

  const renderRmRow = (rm) => {
    const isSavedSim = hasOwn(whatIfCosts, rm.id);
    const rowCls = isSavedSim ? (simEnabled ? 'overridden' : 'sim-paused') : '';
    const dec = rm.stdCost < 0.1 ? 4 : 2;
    const savedCost = isSavedSim ? Number(whatIfCosts[rm.id]) : rm.stdCost;
    const savedPctDiff = rm.stdCost > 0 ? ((savedCost - rm.stdCost) / rm.stdCost) * 100 : 0;
    const pctDiff = rm.stdCost > 0 ? ((rm.simCost - rm.stdCost) / rm.stdCost) * 100 : 0;
    const hasSpend = rm.baseSpend > 0;
    const impactHtml = isSavedSim && !simEnabled
      ? `<strong class="muted">Paused</strong><span>${savedPctDiff >= 0 ? '+' : ''}${savedPctDiff.toFixed(1)}%</span>`
      : rm.isOverridden
        ? hasSpend
          ? `<strong style="color:${rm.profitImpact >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(rm.profitImpact, 0)}</strong><span>${pctDiff >= 0 ? '+' : ''}${pctDiff.toFixed(1)}%</span>`
          : `<strong style="color:var(--accent)">${pctDiff >= 0 ? '+' : ''}${pctDiff.toFixed(1)}%</strong><span>$0 in period</span>`
        : hasSpend
          ? `<strong style="color:var(--fg-secondary)">+${fmtCompactUsd(rm.tenPctSavings)}</strong><span>per &minus;10%</span>`
          : `<strong class="muted">—</strong><span>$0 in period</span>`;

    return `
      <div class="lever-row ${rowCls}" data-lever-input-id="${rm.id}">
        <div class="lever-meta">
          <div class="lever-name">
            <span class="lever-name-txt" title="${esc(rm.name)}">${esc(rm.name)}</span>
          </div>
          <div class="lever-sub">${hasSpend ? `${fmtCompactUsd(rm.baseSpend)} spend · ${fmtQty(rm.totalQty)} ${esc(rm.uom)}` : `Now ${fmtUsd(rm.stdCost, dec)}/${esc(rm.uom)} · $0 in period`} · ${rm.fgCount} ${rm.fgCount === 1 ? 'SKU' : 'SKUs'}</div>
        </div>
        <div class="lever-ctrl">
          <button type="button" class="btn-lstep" data-lever-cpct="${rm.id}:-10" title="Simulate 10% lower cost">&minus;10%</button>
          <input type="number" step="${rm.stdCost < 0.1 ? '0.005' : '0.05'}" min="0" class="inline-input lever-in" value="${rm.simCost.toFixed(dec)}" data-lever-cost="${rm.id}" title="Simulated cost per ${esc(rm.uom)}" />
          <button type="button" class="btn-lstep" data-lever-cpct="${rm.id}:10" title="Simulate 10% higher cost">+10%</button>
        </div>
        <div class="lever-impact">${impactHtml}</div>
      </div>
    `;
  };

  return `
    <div class="levers-section">
      <div class="levers-grid">
        <!-- Window 1: Pricing Levers (button when collapsed, scrollable list when expanded) -->
        <div class="lever-pane ${leversExpanded ? 'is-expanded' : 'is-collapsed'} ${simEnabled && hasPriceOverrides ? 'sim-active' : ''}">
          <div class="lever-pane-head lever-pane-toggle" data-toggle-levers="1" role="button" tabindex="0" aria-expanded="${leversExpanded}" title="${leversExpanded ? 'Click heading to collapse levers' : 'Click to expand Pricing & Cost Levers'}">
            <span class="lever-col-title">
              Pricing Levers
              <span class="count-chip">${esc(acctScopePrefix)}${priceRows.length} ${priceRows.length === 1 ? 'FG' : 'FGs'}</span>
              ${activeAcct ? `<button type="button" class="btn-xs" id="btnLeversShowAllAccts" style="text-transform:none;letter-spacing:0">All FGs</button>` : ''}
              ${hasPriceOverrides ? `${simTogglePillHtml}<button type="button" class="btn-danger-soft" id="btnResetPriceLevers" style="padding:2px 8px;font-size:11px;text-transform:none;letter-spacing:0">Reset</button>` : ''}
            </span>
            <span class="lever-head-right">
              ${leversExpanded ? `<input type="search" id="leverPriceSearch" class="lever-search" placeholder="Filter FGs or SKUs…" value="${esc(leverPriceSearch)}" autocomplete="off" />` : ''}
              <span class="lever-chevron" aria-hidden="true">&#9662;</span>
            </span>
          </div>
          ${leversExpanded ? `
            <div class="lever-list" id="leverPriceList">
              ${priceRows.length ? `
                ${simPriceRows.map(renderPriceRow).join('')}
                ${simPriceRows.length && otherPriceRows.length ? buildLeverSimDividerHtml(simPriceRows.length, 'Other FGs') : ''}
                ${otherPriceRows.map(renderPriceRow).join('')}
              ` : '<div class="muted" style="font-size:12px;padding:8px 4px">No Finished Goods match your search.</div>'}
            </div>
          ` : ''}
        </div>

        <!-- Window 2: Cost & Labor Levers (button when collapsed, scrollable list when expanded) -->
        <div class="lever-pane ${leversExpanded ? 'is-expanded' : 'is-collapsed'} ${simEnabled && hasCostOverrides ? 'sim-active' : ''}">
          <div class="lever-pane-head lever-pane-toggle" data-toggle-levers="1" role="button" tabindex="0" aria-expanded="${leversExpanded}" title="${leversExpanded ? 'Click heading to collapse levers' : 'Click to expand Pricing & Cost Levers'}">
            <span class="lever-col-title">
              Cost &amp; Labor Levers
              <span class="count-chip">${totalInputCount} Inputs</span>
              ${hasCostOverrides ? `${simTogglePillHtml}<button type="button" class="btn-danger-soft" id="btnResetCostLevers" style="padding:2px 8px;font-size:11px;text-transform:none;letter-spacing:0">Reset</button>` : ''}
            </span>
            <span class="lever-head-right">
              ${leversExpanded ? `<input type="search" id="leverInputSearch" class="lever-search" placeholder="Filter labor or RMs…" value="${esc(leverInputSearch)}" autocomplete="off" />` : ''}
              <span class="lever-chevron" aria-hidden="true">&#9662;</span>
            </span>
          </div>
          ${leversExpanded ? `
            <div class="lever-list" id="leverInputList">
              ${totalInputCount ? `
                ${simLaborRows.map(renderLaborRow).join('')}
                ${simRmRows.map(renderRmRow).join('')}
                ${simInputCount && otherInputCount ? buildLeverSimDividerHtml(simInputCount, 'Other Inputs') : ''}
                ${otherLaborRows.map(renderLaborRow).join('')}
                ${otherRmRows.map(renderRmRow).join('')}
              ` : '<div class="muted" style="font-size:12px;padding:8px 4px">No inputs match your search.</div>'}
            </div>
          ` : ''}
        </div>
      </div>
    </div>
  `;
}

function openInsightsModal(mode = 'mix') {
  openInsightsModalMode = mode === 'leaders' ? 'leaders' : 'mix';
  renderInsightsModal();
  document.getElementById('insightsModal').hidden = false;
}

function renderInsightsModal() {
  const pm = profitsModel;
  const titleEl = document.getElementById('insightsModalTitle');
  const subEl = document.getElementById('insightsModalSub');
  const bodyEl = document.getElementById('insightsModalBody');
  const switchBtn = document.getElementById('btnInsightsModalSwitch');
  if (!pm || !pm.hasFilteredSales || !bodyEl) return;

  const redTh = state.settings.redThreshold;
  const yelTh = state.settings.yellowThreshold;
  const lowAndNegRevPct = pm.bands.negative.revSharePct + pm.bands.low.revSharePct;
  const rangeStr = pm.dateRange.minDate && pm.dateRange.maxDate ? `${pm.dateRange.minDate} → ${pm.dateRange.maxDate}` : periodShortLabel(pm.period);

  if (openInsightsModalMode === 'mix') {
    titleEl.textContent = 'Where Your Revenue & Margin Live';
    subEl.textContent = `${rangeStr} · ${pm.orderCount} ${pm.includeOpen ? 'orders' : 'completed orders'} · Real Blended Margin ${fmtPct(pm.blendedMargin, 1)}`;
    if (switchBtn) switchBtn.textContent = 'View Top Money Makers & Drains';

    const bandRows = [
      { key: 'healthy', label: `Healthy (≥ ${yelTh}%)`, color: 'var(--green)', data: pm.bands.healthy },
      { key: 'watch', label: `Watch (${redTh}–${yelTh}%)`, color: '#d97706', data: pm.bands.watch },
      { key: 'low', label: `Under ${redTh}%`, color: 'var(--red)', data: pm.bands.low },
      { key: 'negative', label: 'Below Cost (< 0%)', color: '#991b1b', data: pm.bands.negative },
    ];

    bodyEl.innerHTML = `
      <div class="muted" style="font-size:12.5px;margin-bottom:4px">
        <strong>${lowAndNegRevPct.toFixed(1)}%</strong> of revenue comes from Under-${redTh}% items${pm.losingSkuCount > 0 ? ` · <span style="color:var(--red);font-weight:700">${pm.losingSkuCount} ${pm.losingSkuCount === 1 ? 'SKU' : 'SKUs'} losing ${fmtUsd(Math.abs(pm.losingDollars), 0)}</span>` : ''}.
      </div>
      <div class="band-mix-bar" title="Share of revenue by product margin band">
        <div class="bm-seg bm-healthy" style="width:${pm.bands.healthy.revSharePct.toFixed(1)}%"></div>
        <div class="bm-seg bm-watch" style="width:${pm.bands.watch.revSharePct.toFixed(1)}%"></div>
        <div class="bm-seg bm-low" style="width:${pm.bands.low.revSharePct.toFixed(1)}%"></div>
        <div class="bm-seg bm-neg" style="width:${pm.bands.negative.revSharePct.toFixed(1)}%"></div>
      </div>
      <div class="band-mix-rows">
        ${bandRows.map((b) => `
          <div class="band-mix-item">
            <div class="band-mix-head">
              <span class="band-mix-lbl"><i class="band-mix-dot" style="background:${b.color}"></i>${esc(b.label)}</span>
              <span class="muted">${b.data.skuCount} ${b.data.skuCount === 1 ? 'SKU' : 'SKUs'}</span>
            </div>
            <div class="band-mix-nums">
              <strong>${b.data.revSharePct.toFixed(1)}% rev</strong>
              <span>${fmtCompactUsd(b.data.revenue)}</span>
            </div>
            <div class="band-mix-sub">Profit: <strong style="color:${b.data.profit < 0 ? 'var(--red)' : 'var(--fg-secondary)'}">${fmtSignedUsd(b.data.profit, 0)}</strong> · ${fmtQty(b.data.cases)} cs</div>
          </div>
        `).join('')}
      </div>
      ${buildMonthlyProfitSvg(pm.monthlySeries)}
    `;
  } else {
    titleEl.textContent = 'Top Money Makers & Biggest Drains';
    subEl.textContent = `${rangeStr} · Ranked by Gross Profit $ and highest percentage-point Margin Impact · Click any item to inspect BOM`;
    if (switchBtn) switchBtn.textContent = 'View Revenue & Margin Mix';

    bodyEl.innerHTML = `
      <div class="leader-split">
        <div class="leader-col leader-col-green">
          <h4><span>Top ${pm.topProfitGenerators.length} Money Makers</span><span>Profit $</span></h4>
          <div class="leader-list">
            ${pm.topProfitGenerators.length ? pm.topProfitGenerators.map((r, idx) => `
              <button type="button" class="leader-row" data-fg-id="${r.fgId}">
                <div class="leader-top">
                  <span class="leader-name" title="${esc(r.name)}"><span class="leader-rank">#${idx + 1}</span>${esc(r.name)}</span>
                  <span class="leader-val" style="color:var(--green)">${fmtSignedUsd(r.profit, 0)}</span>
                </div>
                <div class="leader-sub">
                  <span>${fmtQty(r.casesSold)} cs · ${fmtPct(r.margin, 1)}</span>
                  <span>${r.profitSharePct != null ? r.profitSharePct.toFixed(1) + '% share' : ''}</span>
                </div>
              </button>
            `).join('') : '<div class="muted" style="font-size:12px;padding:8px 4px">No positive-profit SKUs in this window.</div>'}
          </div>
        </div>

        <div class="leader-col leader-col-red">
          <h4><span>Top ${pm.topMarginDrags.length} Biggest Drains ${helpDotHtml('biggestDrains')}</span><span>Impact</span></h4>
          <div class="leader-list">
            ${pm.topMarginDrags.length ? pm.topMarginDrags.map((r, idx) => `
              <button type="button" class="leader-row" data-fg-id="${r.fgId}">
                <div class="leader-top">
                  <span class="leader-name" title="${esc(r.name)}"><span class="leader-rank">#${idx + 1}</span>${esc(r.name)}</span>
                  <span class="leader-val" style="color:var(--red)">${r.profit < 0 ? (Math.abs(r.marginDragPts) >= 0.05 ? `${fmtSignedUsd(r.profit, 0)} · ${r.marginDragPts.toFixed(1)} pt` : fmtSignedUsd(r.profit, 0)) : `${r.marginDragPts.toFixed(1)} pt`}</span>
                </div>
                <div class="leader-sub">
                  <span>${fmtQty(r.casesSold)} cs · ${fmtPct(r.margin, 1)}</span>
                  <span>+$1/cs = +${fmtCompactUsd(r.plusOneDollarImpact)}</span>
                </div>
              </button>
            `).join('') : `<div class="muted" style="font-size:12px;padding:8px 4px">No under-${redTh}% margin drags in this window!</div>`}
          </div>
        </div>
      </div>
    `;
  }
}

function buildMonthlyProfitSvg(monthlySeries) {
  if (!Array.isArray(monthlySeries) || monthlySeries.length < 2) return '';
  const data = monthlySeries.slice(-12);
  const w = 520;
  const h = 112;
  const padL = 8;
  const padR = 8;
  const padT = 16;
  const padB = 22;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const maxVal = Math.max(1, ...data.map((d) => Math.max(d.revenue, Math.abs(d.profit))));
  const slotW = plotW / data.length;
  const barW = Math.max(8, Math.min(28, slotW * 0.62));

  const bars = data.map((d, idx) => {
    const cx = padL + idx * slotW + slotW / 2;
    const x = cx - barW / 2;
    const revH = Math.max(2, (d.revenue / maxVal) * plotH);
    const revY = padT + (plotH - revH);
    const profH = Math.max(2, (Math.max(0, d.profit) / maxVal) * plotH);
    const profY = padT + (plotH - profH);
    const isNeg = d.profit < 0;
    const tip = `${d.label}: ${fmtUsd(d.revenue, 0)} rev · ${fmtSignedUsd(d.profit, 0)} profit (${fmtPct(d.margin, 1)}) · ${fmtQty(d.cases)} cases (${d.orderCount} orders)`;
    return `
      <g>
        <title>${esc(tip)}</title>
        <rect x="${x.toFixed(1)}" y="${revY.toFixed(1)}" width="${barW.toFixed(1)}" height="${revH.toFixed(1)}" rx="3" fill="#dbe2ee" />
        <rect x="${x.toFixed(1)}" y="${profY.toFixed(1)}" width="${barW.toFixed(1)}" height="${profH.toFixed(1)}" rx="3" fill="${isNeg ? '#c81e1e' : '#157a3c'}" opacity="0.88" />
        ${d.margin != null ? `<text x="${cx.toFixed(1)}" y="${Math.max(11, revY - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="${d.margin < state.settings.redThreshold ? '#c81e1e' : d.margin < state.settings.yellowThreshold ? '#b45309' : '#157a3c'}">${Math.round(d.margin)}%</text>` : ''}
        <text x="${cx.toFixed(1)}" y="${(h - 6).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#5b6474">${esc(d.label.replace(/\s'\d{2}$/, ''))}</text>
      </g>
    `;
  }).join('');

  return `
    <div class="monthly-chart-wrap">
      <div class="monthly-chart-head">
        <span>Monthly Revenue vs. Gross Profit &amp; Margin %</span>
        <span style="display:inline-flex;gap:10px;font-weight:600">
          <span><i class="sw" style="background:#dbe2ee"></i> Revenue</span>
          <span><i class="sw" style="background:#157a3c"></i> Profit</span>
        </span>
      </div>
      <svg class="monthly-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Monthly revenue and gross profit chart">
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#dfe3eb" stroke-width="1" />
        ${bars}
      </svg>
    </div>
  `;
}

function renderProfitsAccountBar() {
  const wrap = document.getElementById('profitsAccountPills');
  if (!wrap) return;
  const defAcc = model.defaultAccount;
  const adminOnlySet = getAdminOnlyAccountSet();

  const pills = [];
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === 'all' ? 'active' : ''}" data-pacct="all">
      <span>All Accounts</span>
    </button>
  `);
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === defAcc.id ? 'active' : ''}" data-pacct="${esc(defAcc.id)}">
      <span class="acct-dot" style="background:${esc(defAcc.color)}"></span>
      <span>${esc(defAcc.name)}</span>
    </button>
  `);

  for (const acc of state.accounts) {
    if (acc.isDefault) continue;
    const isAdminOnly = adminOnlySet.has(acc.id);
    if (isAdminOnly && !prefs.editUnlocked) continue;
    pills.push(`
      <button type="button" class="acct-pill ${isAdminOnly ? 'acct-pill-admin' : ''} ${prefs.accountView === acc.id ? 'active' : ''}" data-pacct="${esc(acc.id)}">
        <span class="acct-dot" style="background:${esc(acc.color || '#334155')}"></span>
        <span>${esc(acc.shortName || acc.name)}</span>
      </button>
    `);
  }
  // If user drilled into an ad-hoc historical customer not yet in state.accounts, keep an active pill visible
  if (prefs.accountView !== 'all' && !state.accounts.some((a) => a.id === prefs.accountView)) {
    const adHoc = profitsModel?.customerRows?.find((c) => c.accountId === prefs.accountView);
    const label = adHoc?.accountName || prefs.accountView.replace(/^cust-/, '');
    pills.push(`
      <button type="button" class="acct-pill active" data-pacct="${esc(prefs.accountView)}">
        <span class="acct-dot" style="background:${esc(adHoc?.accountColor || '#64748b')}"></span>
        <span>${esc(label)}</span>
      </button>
    `);
  }
  wrap.innerHTML = pills.join('');

  // Period pills & Open/Pending toggle state
  document.querySelectorAll('#profitPeriodPills .fpill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.pperiod === (prefs.profitPeriod || '12m'));
  });
  const openBtn = document.getElementById('btnToggleOpenOrders');
  if (openBtn) {
    const openCnt = profitsModel?.openOrderCountInWindow || 0;
    openBtn.classList.toggle('active', Boolean(prefs.profitIncludeOpen));
    openBtn.textContent = openCnt > 0 ? `+ Open/Pending (${openCnt})` : '+ Open/Pending';
  }
}

function renderProfitsTab() {
  renderProfitsAccountBar();
  renderProfitsGuide();
  const body = document.getElementById('profitsBody');
  const kpiMount = document.getElementById('profitsKpiMount');
  if (!body || !profitsModel) return;

  // Preserve scroll position inside both scrollable Levers lists across live re-renders
  const prevPriceScroll = document.getElementById('leverPriceList')?.scrollTop || 0;
  const prevInputScroll = document.getElementById('leverInputList')?.scrollTop || 0;

  const pm = profitsModel;
  const needsExtUpgrade = bridge.connected && !isBridgeVersionAtLeast(bridge.extensionVersion, 2, 2);

  // Empty state: no sales orders synced yet
  if (!pm.hasSalesData) {
    if (kpiMount) kpiMount.innerHTML = '';
    body.innerHTML = `
      <div class="profits-empty-card">
        <h2>Unlock Real Blended Margin &amp; Profit Generators</h2>
        <p class="muted">
          Sync your Wherefour Sales Orders (read-only) to weight every Finished Good by real cases sold and actual billed prices &mdash; showing what actually generates your profits, what drags margin down, and live dollar impact in Simulations.
        </p>
        ${prefs.editUnlocked ? `
          <div class="profits-empty-actions">
            <button type="button" class="btn-primary" id="btnProfitsSyncNow" ${bridge.connected && !needsExtUpgrade ? '' : 'disabled'}>
              &#8635; Sync 12-Month Sales Orders from Wherefour
            </button>
            <label class="btn-outline file-btn">
              Import Wherefour Orders CSV
              <input type="file" id="fileProfitsCsvImport" accept=".csv,text/csv" hidden />
            </label>
          </div>
          ${needsExtUpgrade ? `
            <p class="muted" style="margin-top:12px;font-size:12px;color:var(--amber)">
              Your browser is running Wherefour Bridge <strong>v${esc(bridge.extensionVersion)}</strong>. Open <code>chrome://extensions</code> and click <strong>Reload</strong> on Wherefour Margins Bridge to activate <strong>v2.2.0</strong> Sales Order Sync (or import a Wherefour Orders CSV above).
            </p>` : !bridge.connected ? `
            <p class="muted" style="margin-top:12px;font-size:12px">
              Open this app in Chromium with the Wherefour Bridge extension active to sync directly, or import a Wherefour Orders report CSV above.
            </p>` : ''}
        ` : `
          <p class="muted" style="font-size:12.5px">
            Unlock <strong>Admin Mode</strong> (top right) to sync Wherefour Sales Orders once &mdash; then real profits &amp; blended margins sync live to all View-mode devices.
          </p>
        `}
      </div>
    `;
    return;
  }

  // Has sales data overall, but 0 matching orders for current period/account/status filter
  if (!pm.hasFilteredSales) {
    if (kpiMount) kpiMount.innerHTML = '';
    body.innerHTML = `
      <div class="profits-empty-card">
        <h2>No Matching Orders in This Window</h2>
        <p class="muted">
          ${pm.openOrderCountInWindow > 0 && !pm.includeOpen
            ? `Found <strong>${pm.openOrderCountInWindow}</strong> Open/Pending orders in this period, but Complete orders only is selected.`
            : `No completed orders found for this customer and ${periodShortLabel(pm.period)} window.`}
        </p>
        <div class="profits-empty-actions">
          ${pm.openOrderCountInWindow > 0 && !pm.includeOpen ? `<button type="button" class="btn-primary" id="btnProfitsEnableOpen">Include Open/Pending (${pm.openOrderCountInWindow})</button>` : ''}
          ${prefs.profitPeriod !== 'all' ? `<button type="button" class="btn-outline" id="btnProfitsShowAllTime">Switch to All Synced Orders</button>` : ''}
          ${prefs.accountView !== 'all' ? `<button type="button" class="btn-outline" id="btnProfitsShowAllAccts">Show All Accounts</button>` : ''}
        </div>
      </div>
    `;
    return;
  }

  // Compute unweighted catalog avg for side-by-side comparison
  const visibleCatalogRows = getVisibleActiveMarginRowsForCurrentAccount().filter((r) => r.margin != null);
  const catalogAvg = visibleCatalogRows.length
    ? visibleCatalogRows.reduce((s, r) => s + r.margin, 0) / visibleCatalogRows.length
    : null;
  const gapPts = pm.blendedMargin != null && catalogAvg != null ? pm.blendedMargin - catalogAvg : null;

  const redTh = state.settings.redThreshold;
  const yelTh = state.settings.yellowThreshold;
  const marginToneCls =
    pm.blendedMargin == null ? '' :
    pm.blendedMargin < redTh ? 'pkpi-red' :
    pm.blendedMargin < yelTh ? 'pkpi-amber' : 'pkpi-green';

  const lowAndNegRevPct = pm.bands.negative.revSharePct + pm.bands.low.revSharePct;
  const laborShareOfCogs = pm.totalCogs > 0 ? (pm.totalLaborCost / pm.totalCogs) * 100 : null;

  // Sub-view & table rows
  const subView = prefs.profitSubView || 'products';
  const q = profitsSearchQuery.trim().toLowerCase();
  const sortBy = prefs.profitSortBy || 'profit';
  const sortDir = prefs.profitSortDir === 'asc' ? 1 : -1;

  const sortCls = (key) => {
    if (sortBy !== key) return 'sortable';
    return sortDir === -1 ? 'sortable active-sort desc' : 'sortable active-sort';
  };

  let tableHtml = '';
  let countNote = '';

  const buildTableSimDividerRow = (affectedCount, otherCount, colSpan = 8) => `
    <tr class="table-sim-divider">
      <td colspan="${colSpan}">
        <div class="table-sim-divider-inner">
          <span>&#8593; ${simEnabled ? 'Affected by Simulation' : 'Paused Simulation'} (${affectedCount})</span>
          <span class="table-sim-divider-line" aria-hidden="true"></span>
          <span>Unaffected (${otherCount})</span>
        </div>
      </td>
    </tr>
  `;

  if (subView === 'customers') {
    let custs = pm.customerRows.slice();
    if (q) {
      custs = custs.filter((c) =>
        c.accountName.toLowerCase().includes(q) ||
        (c.topProduct?.name || '').toLowerCase().includes(q)
      );
    }
    custs.sort((a, b) => {
      switch (sortBy) {
        case 'name': return a.accountName.localeCompare(b.accountName) * sortDir;
        case 'cases': return (a.casesSold - b.casesSold) * sortDir;
        case 'revenue': return (a.revenue - b.revenue) * sortDir;
        case 'margin': return ((a.blendedMargin ?? -9999) - (b.blendedMargin ?? -9999)) * sortDir;
        case 'profit':
        default: return (a.profit - b.profit) * sortDir;
      }
    });
    const isCustAffected = (c) =>
      hasSavedSimulations() && (
        simEnabled ? Math.abs(c.whatIfProfitDelta || 0) >= 0.01 : cachedAffectedProfitCustIds.has(c.accountId)
      );
    const affectedCusts = custs.filter(isCustAffected);
    const otherCusts = custs.filter((c) => !isCustAffected(c));

    const renderCustRow = (c, affected) => {
      const simCls = affected ? (simEnabled ? 'row-sim-affected' : 'row-sim-paused') : '';
      return `
        <tr class="clickable ${simCls}" data-profit-cust="${esc(c.accountId)}">
          <td>
            <span class="acct-badge">
              <span class="acct-dot" style="background:${esc(c.accountColor)}"></span>
              ${esc(c.accountName)}
            </span>
            <span class="sub-val">${c.skuCount} active SKUs bought</span>
          </td>
          <td class="ctr num">${c.orderCount}</td>
          <td class="ctr num"><strong>${fmtQty(c.casesSold)}</strong></td>
          <td class="ctr num">
            <strong>${fmtUsd(c.revenue, 0)}</strong>
            <span class="sub-val">${fmtPct(c.revSharePct, 1)} of rev</span>
          </td>
          <td class="ctr num">${fmtUsd(c.cogs, 0)}</td>
          <td class="ctr num">
            <strong style="color:${c.profit < 0 ? 'var(--red)' : 'var(--green)'}">${fmtSignedUsd(c.profit, 0)}</strong>
            ${pm.hasAnyWhatIf && Math.abs(c.whatIfProfitDelta) >= 0.01
              ? `<span class="sub-val amber">sim ${fmtSignedUsd(c.whatIfProfitDelta, Math.abs(c.whatIfProfitDelta) < 1 ? 2 : 0)}</span>`
              : `<span class="sub-val">${fmtPct(c.profitSharePct, 1)} of profit</span>`}
          </td>
          <td class="ctr"><span class="margin-pill mp-${c.band}">${fmtPct(c.blendedMargin, 1)}</span></td>
          <td>
            ${c.topProduct
              ? `<div style="font-weight:700;font-size:12.5px">${esc(c.topProduct.name)}</div><span class="sub-val">${fmtSignedUsd(c.topProduct.profit, 0)} profit</span>`
              : '<span class="muted">—</span>'}
          </td>
        </tr>
      `;
    };

    countNote =
      `Showing ${custs.length} customers` +
      (affectedCusts.length ? ` (${affectedCusts.length} affected by simulation pinned at top)` : '') +
      ' · Click any customer row to drill down into their products';
    tableHtml = `
      <div class="table-card">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th class="${sortCls('name')}" data-psort="name">Customer Account</th>
                <th class="ctr">Orders</th>
                <th class="ctr ${sortCls('cases')}" data-psort="cases">Cases</th>
                <th class="ctr ${sortCls('revenue')}" data-psort="revenue">Revenue</th>
                <th class="ctr">COGS</th>
                <th class="ctr ${sortCls('profit')}" data-psort="profit">Gross Profit ${helpDotHtml('grossProfit')}</th>
                <th class="ctr ${sortCls('margin')}" data-psort="margin">Real Margin ${helpDotHtml('realMargin')}</th>
                <th>Top Profit Item</th>
              </tr>
            </thead>
            <tbody>
              ${custs.length ? `
                ${affectedCusts.map((c) => renderCustRow(c, true)).join('')}
                ${affectedCusts.length && otherCusts.length ? buildTableSimDividerRow(affectedCusts.length, otherCusts.length, 8) : ''}
                ${otherCusts.map((c) => renderCustRow(c, false)).join('')}
              ` : '<tr><td colspan="8" class="muted" style="text-align:center;padding:24px">No customers match your search.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;
  } else {
    let prods = pm.productRows.slice();
    if (subView === 'drains') {
      prods = prods.filter((r) => r.profit < 0 || r.marginDragPts < -0.05 || (r.margin != null && r.margin < redTh));
    }
    if (q) {
      prods = prods.filter((r) =>
        r.name.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.accountBreakdown.some((a) => a.accountName.toLowerCase().includes(q))
      );
    }
    prods.sort((a, b) => {
      if (subView === 'drains' && sortBy === 'profit' && sortDir === -1) {
        // Default sort in Drains tab: highest real percentage-point margin drag first
        return a.marginDragPts - b.marginDragPts || a.profit - b.profit;
      }
      switch (sortBy) {
        case 'name': return a.name.localeCompare(b.name) * sortDir;
        case 'cases': return (a.casesSold - b.casesSold) * sortDir;
        case 'avgPrice': return (a.avgBilledPrice - b.avgBilledPrice) * sortDir;
        case 'revenue': return (a.revenue - b.revenue) * sortDir;
        case 'margin': return ((a.margin ?? -9999) - (b.margin ?? -9999)) * sortDir;
        case 'marginDrag': return (a.marginDragPts - b.marginDragPts) * sortDir;
        case 'profitPerHr': return ((a.profitPerLaborHr ?? -9999) - (b.profitPerLaborHr ?? -9999)) * sortDir;
        case 'profit':
        default: return (a.profit - b.profit) * sortDir;
      }
    });

    const isProdAffected = (r) =>
      hasSavedSimulations() && (
        simEnabled ? isProfitProductAffectedNow(r) : cachedAffectedProfitFgIds.has(r.fgId)
      );
    const affectedProds = prods.filter(isProdAffected);
    const otherProds = prods.filter((r) => !isProdAffected(r));

    const maxAbsShare = Math.max(1, ...prods.map((r) => Math.abs(r.profitSharePct || 0)));
    countNote =
      `Showing ${prods.length} ${subView === 'drains' ? 'low-margin / money-losing items' : 'sold finished goods'}` +
      (affectedProds.length ? ` · ${affectedProds.length} affected by simulation pinned at top` : '') +
      (pm.zeroSalesFgCount > 0 && subView === 'products' ? ` (${pm.zeroSalesFgCount} catalog items had 0 orders in window)` : '') +
      ' · Click any row for full recipe & pricing';

    const renderProdRow = (r, affected) => {
      const shareW = Math.min(100, (Math.abs(r.profitSharePct || 0) / maxAbsShare) * 100);
      const dragCls = r.marginDragPts < -0.1 ? 'up' : r.marginDragPts > 0.1 ? 'down' : '';
      const unitCostDelta = (r.unitCost ?? 0) - (r.baseUnitCost ?? 0);
      const casesDelta = (r.casesSold ?? 0) - (r.baseCasesSold ?? 0);
      const simRowCls = affected ? (simEnabled ? 'row-sim-affected' : 'row-sim-paused') : '';
      const priceDiffNote = r.isPriceOverridden
        ? `<span class="sub-val amber">sim ${fmtSignedUsd(r.priceDelta, 2)}/cs (was ${fmtUsd(r.baseAvgBilledPrice)})</span>`
        : pm.hasAnyWhatIf && Math.abs(unitCostDelta) >= 0.005
          ? `<span class="sub-val amber">cost ${fmtUsd(r.unitCost)} (${fmtSignedUsd(unitCostDelta, 2)})</span>`
          : r.priceVsCatalog != null && Math.abs(r.priceVsCatalog) >= 0.25
            ? `<span class="sub-val">${fmtSignedUsd(r.priceVsCatalog)} vs list</span>`
            : `<span class="sub-val">cost ${fmtUsd(r.unitCost)}</span>`;
      const casesSubNote = pm.hasAnyWhatIf && Math.abs(casesDelta) >= 0.05
        ? `<span class="sub-val amber">sim ${casesDelta > 0 ? '+' : ''}${fmtQty(casesDelta)} (was ${fmtQty(r.baseCasesSold)})</span>`
        : `<span class="sub-val">${r.orderCount} ${r.orderCount === 1 ? 'order' : 'orders'}</span>`;
      return `
        <tr class="clickable ${r.profit < 0 ? 'row-negative' : ''} ${simRowCls}" data-fg-id="${r.fgId}">
          <td>
            <div class="prod-name">
              <span>${esc(r.name)}</span>
              ${r.sku ? `<span class="sku-tag">${esc(r.sku)}</span>` : ''}
            </div>
            <div class="profit-share-bar" title="${fmtPct(r.profitSharePct, 1)} share of positive gross profit">
              <div class="profit-share-fill ${r.profit < 0 ? 'loss' : ''}" style="width:${shareW.toFixed(1)}%"></div>
            </div>
          </td>
          <td class="ctr num">
            <strong>${fmtQty(r.casesSold)}</strong>
            ${casesSubNote}
          </td>
          <td class="ctr num">
            <strong>${fmtUsd(r.avgBilledPrice)}</strong>
            ${priceDiffNote}
          </td>
          <td class="ctr num">
            <strong>${fmtUsd(r.revenue, 0)}</strong>
            <span class="sub-val">${fmtPct(r.revSharePct, 1)} rev</span>
          </td>
          <td class="ctr num">
            <strong style="color:${r.profit < 0 ? 'var(--red)' : 'var(--green)'}">${fmtSignedUsd(r.profit, 0)}</strong>
            ${pm.hasAnyWhatIf && Math.abs(r.whatIfProfitDelta) >= 0.01
              ? `<span class="sub-val amber">sim ${fmtSignedUsd(r.whatIfProfitDelta, Math.abs(r.whatIfProfitDelta) < 1 ? 2 : 0)}</span>`
              : `<span class="sub-val">${r.profitSharePct != null ? fmtPct(r.profitSharePct, 1) + ' share' : '—'}</span>`}
          </td>
          <td class="ctr">
            <span class="margin-pill mp-${r.band}">${fmtPct(r.margin, 1)}</span>
          </td>
          <td class="ctr num">
            <span class="sub-val ${dragCls}" style="display:inline;font-size:12px;font-weight:800">${r.marginDragPts >= 0 ? '+' : ''}${r.marginDragPts.toFixed(2)} pt</span>
            <span class="sub-val">+$1/cs = +${fmtCompactUsd(r.plusOneDollarImpact)}</span>
          </td>
          <td class="ctr num">
            <strong>${r.profitPerLaborHr != null ? fmtUsd(r.profitPerLaborHr, 0) + '/hr' : '—'}</strong>
            <span class="sub-val">${r.laborHours > 0 ? r.laborHours.toFixed(1) + 'h' : '0 labor'}</span>
          </td>
        </tr>
      `;
    };

    tableHtml = `
      <div class="table-card">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th class="${sortCls('name')}" data-psort="name">Finished Good / SKU</th>
                <th class="ctr ${sortCls('cases')}" data-psort="cases">Cases Sold</th>
                <th class="ctr ${sortCls('avgPrice')}" data-psort="avgPrice">Avg Price</th>
                <th class="ctr ${sortCls('revenue')}" data-psort="revenue">Revenue</th>
                <th class="ctr ${sortCls('profit')}" data-psort="profit">Gross Profit ${helpDotHtml('grossProfit')}</th>
                <th class="ctr ${sortCls('margin')}" data-psort="margin">Real Margin</th>
                <th class="ctr ${sortCls('marginDrag')}" data-psort="marginDrag">Margin Impact ${helpDotHtml('marginImpact')}</th>
                <th class="ctr ${sortCls('profitPerHr')}" data-psort="profitPerHr">Profit / Hr ${helpDotHtml('profitPerHr')}</th>
              </tr>
            </thead>
            <tbody>
              ${prods.length ? `
                ${affectedProds.map((r) => renderProdRow(r, true)).join('')}
                ${affectedProds.length && otherProds.length ? buildTableSimDividerRow(affectedProds.length, otherProds.length, 8) : ''}
                ${otherProds.map((r) => renderProdRow(r, false)).join('')}
              ` : `<tr><td colspan="8" class="muted" style="text-align:center;padding:24px">${subView === 'drains' ? 'No money-losing or margin-dragging SKUs in this view!' : 'No products match your search.'}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  const topMaker = pm.topProfitGenerators[0] || null;
  const topDrag = pm.topMarginDrags[0] || null;

  const kpiGridHtml = `
    <!-- Profit Summary KPI Row (mounted inside sticky header) -->
    <div class="profits-kpi-grid">
      <div class="pkpi-card ${marginToneCls}">
        <span class="pkpi-label">Real Blended Margin ${helpDotHtml('realMargin')}</span>
        <span class="pkpi-value">${fmtPct(pm.blendedMargin, 1)}</span>
        <span class="pkpi-sub">
          ${pm.hasAnyWhatIf && pm.whatIfMarginDeltaPts != null && Math.abs(pm.whatIfMarginDeltaPts) >= 0.05
            ? `Sim: ${pm.whatIfMarginDeltaPts >= 0 ? '+' : ''}${pm.whatIfMarginDeltaPts.toFixed(1)} pts (was ${fmtPct(pm.baseBlendedMargin, 1)})`
            : catalogAvg != null
              ? `Catalog Avg ${fmtPct(catalogAvg, 1)} (${gapPts >= 0 ? '+' : ''}${gapPts.toFixed(1)} pt gap)`
              : `${pm.orderCount} orders`}
        </span>
      </div>

      <div class="pkpi-card ${pm.totalProfit < 0 ? 'pkpi-red' : 'pkpi-green'}">
        <span class="pkpi-label">Total Gross Profit ${helpDotHtml('grossProfit')}</span>
        <span class="pkpi-value">${fmtCompactUsd(pm.totalProfit, pm.totalProfit < 0)}</span>
        <span class="pkpi-sub">
          ${pm.hasAnyWhatIf && Math.abs(pm.whatIfProfitDelta) >= 1
            ? `Sim impact: ${fmtSignedUsd(pm.whatIfProfitDelta, 0)}`
            : pm.top10ProfitSharePct != null
              ? `Top 10 SKUs = ${pm.top10ProfitSharePct.toFixed(0)}% of profit`
              : `${pm.productRows.length} SKUs sold`}
        </span>
      </div>

      <div class="pkpi-card">
        <span class="pkpi-label">Total Revenue</span>
        <span class="pkpi-value">${fmtCompactUsd(pm.totalRevenue)}</span>
        <span class="pkpi-sub">
          ${Math.abs(pm.whatIfRevenueDelta) >= 1
            ? `Revenue sim: ${fmtSignedUsd(pm.whatIfRevenueDelta, 0)}`
            : `${fmtQty(pm.totalCases)} cases · ${pm.orderCount} ${pm.includeOpen ? 'orders' : 'completed orders'}`}
        </span>
      </div>

      <div class="pkpi-card">
        <span class="pkpi-label">Total BOM COGS</span>
        <span class="pkpi-value">${fmtCompactUsd(pm.totalCogs)}</span>
        <span class="pkpi-sub">
          ${Math.abs(pm.whatIfCogsDelta) >= 1
            ? `Cost sim: ${fmtSignedUsd(pm.whatIfCogsDelta, 0)}`
            : `Labor ${fmtCompactUsd(pm.totalLaborCost)}${laborShareOfCogs != null ? ` (${laborShareOfCogs.toFixed(0)}% of COGS)` : ''}`}
        </span>
      </div>

      <div class="pkpi-card pkpi-indigo">
        <span class="pkpi-label">Profit / Labor Hour ${helpDotHtml('profitPerHr')}</span>
        <span class="pkpi-value">${pm.profitPerLaborHour != null ? fmtUsd(pm.profitPerLaborHour, 2) : '—'}</span>
        <span class="pkpi-sub">${pm.totalLaborHours > 0 ? `${pm.totalLaborHours.toLocaleString('en-US', { maximumFractionDigits: 0 })} total labor hrs` : 'No labor hours logged'}</span>
      </div>
    </div>
  `;

  if (kpiMount) kpiMount.innerHTML = kpiGridHtml;

  body.innerHTML = `
    <!-- Two Side-by-Side Insight Pop-up Buttons (above Levers & Profit Simulator) -->
    <div class="insights-launch-row">
      <button type="button" class="insight-launch-btn" data-open-insight="mix">
        <span class="insight-launch-left">
          <span class="insight-launch-title">Where Your Revenue &amp; Margin Live</span>
          <span class="insight-launch-sub">${pm.bands.healthy.revSharePct.toFixed(0)}% healthy · ${lowAndNegRevPct.toFixed(0)}% under ${redTh}% · ${pm.monthlySeries.length} ${pm.monthlySeries.length === 1 ? 'month' : 'months'}</span>
        </span>
        <span class="insight-launch-right">
          <span class="insight-mini-bar" aria-hidden="true">
            <span class="bm-seg bm-healthy" style="width:${pm.bands.healthy.revSharePct.toFixed(1)}%"></span>
            <span class="bm-seg bm-watch" style="width:${pm.bands.watch.revSharePct.toFixed(1)}%"></span>
            <span class="bm-seg bm-low" style="width:${pm.bands.low.revSharePct.toFixed(1)}%"></span>
            <span class="bm-seg bm-neg" style="width:${pm.bands.negative.revSharePct.toFixed(1)}%"></span>
          </span>
          <span class="insight-launch-caret" aria-hidden="true">↗</span>
        </span>
      </button>

      <button type="button" class="insight-launch-btn" data-open-insight="leaders">
        <span class="insight-launch-left">
          <span class="insight-launch-title">Top Money Makers &amp; Biggest Drains</span>
          <span class="insight-launch-sub">${topMaker ? `#1 ${esc(topMaker.name)} (${fmtSignedUsd(topMaker.profit, 0)})` : 'Top contributors'}${topDrag ? ` · Drag: ${esc(topDrag.name)} (${topDrag.marginDragPts.toFixed(1)} pt)` : ''}</span>
        </span>
        <span class="insight-launch-right">
          <span class="insight-launch-caret" aria-hidden="true">↗</span>
        </span>
      </button>
    </div>

    ${buildProfitsLeversHtml(pm)}

    <!-- Table Toolbar & Sub-view Switcher -->
    <div class="profits-table-toolbar">
      <div class="filter-pills" id="profitSubViewPills">
        <button type="button" class="fpill ${subView === 'products' ? 'active' : ''}" data-psub="products">By Product (${pm.productRows.length})</button>
        <button type="button" class="fpill ${subView === 'customers' ? 'active' : ''}" data-psub="customers">By Customer (${pm.customerRows.length})</button>
        <button type="button" class="fpill fpill-red ${subView === 'drains' ? 'active' : ''}" data-psub="drains">Money Losers &amp; Drags</button>
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;justify-content:flex-end">
        <div class="search-wrap" style="max-width:270px;min-width:180px">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="profitsSearch" class="search-input" placeholder="Search product, SKU, customer…" value="${esc(profitsSearchQuery)}" autocomplete="off" />
        </div>
        ${prefs.editUnlocked ? `
          <button type="button" class="btn-sm btn-outline" id="btnExportProfitsCsv" title="Download Excel-ready Profits CSV">CSV</button>
        ` : ''}
      </div>
    </div>

    <div class="table-meta-bar">
      <span>${esc(countNote)}</span>
      <span>${pm.fallbackPriceLines > 0 ? `Note: ${pm.fallbackPriceLines} order lines used catalog price fallback` : 'Actual billed order prices vs current BOM cost'}</span>
    </div>

    ${tableHtml}
  `;

  const pl = document.getElementById('leverPriceList');
  if (pl) {
    if (pendingScrollTopIds.has('leverPriceList')) {
      pl.scrollTop = 0;
      pendingScrollTopIds.delete('leverPriceList');
    } else if (prevPriceScroll > 0) {
      pl.scrollTop = prevPriceScroll;
    }
  }
  const il = document.getElementById('leverInputList');
  if (il) {
    if (pendingScrollTopIds.has('leverInputList')) {
      il.scrollTop = 0;
      pendingScrollTopIds.delete('leverInputList');
    } else if (prevInputScroll > 0) {
      il.scrollTop = prevInputScroll;
    }
  }
}

/* ==========================================================================
   TAB 2: STANDARD COST AUDIT & SYNC
   ========================================================================== */

function renderAuditTab() {
  // Red Flags & BOM Health cards
  const rfCards = [];

  // HTTP 502 WIP
  const wip502 = model.wipRows.find((w) => w.bucket === 'BLOCKED_HTTP_502_WIP');
  if (wip502) {
    rfCards.push({
      tone: 'red',
      title: `${wip502.name} (WIP #${wip502.id})`,
      badge: 'HTTP 502',
      desc: `Wherefour returns a server HTTP 502 on /inventory/${wip502.id}/edit. Stored ${fmtUsd(wip502.storedStd, 4)} vs BOM ${fmtUsd(wip502.cascadedUnit, 4)}. Contact Wherefour Support.`,
      invId: wip502.id,
      bomId: wip502.bomId,
    });
  }

  // Review WIPs (e.g. Granola with retired Dates)
  for (const w of model.wipRows.filter((x) => x.bucket === 'REVIEW_WIP')) {
    rfCards.push({
      tone: 'amber',
      title: `${w.name} (WIP)`,
      badge: w.flags.join(' · '),
      desc: `Stored ${fmtUsd(w.storedStd, 4)} vs BOM ${fmtUsd(w.cascadedUnit, 4)}. Used in: ${w.usedInNames.join(', ') || 'None'}.`,
      invId: w.id,
      bomId: w.bomId,
    });
  }

  // Red Flag FGs (skip ignored experimental items)
  for (const f of model.fgRows.filter((x) => !x.isIgnored && x.bucket === 'RED_FLAG_REVIEW_FG')) {
    const reasons = [];
    if (f.flags.includes('BOM_OVERRIDE')) reasons.push(`Manual override ${fmtUsd(f.overrideUnit)} vs natural BOM ${fmtUsd(f.cascadedUnit)}`);
    if (f.flags.includes('NO_INGREDIENTS')) reasons.push('Packaging only (0 ingredients, 0 labor)');
    if (f.flags.includes('NO_PACKAGING_OR_LABOR')) reasons.push('Missing packaging & labor');
    if (f.flags.includes('ZERO_COST_PULL')) reasons.push('Pulls $0.00 raw material');
    const lblMismatch = f.flags.find((fl) => fl.startsWith('LABEL_YIELD_MISMATCH'));
    if (lblMismatch) reasons.push(`Yield/label mismatch: ${lblMismatch}`);
    rfCards.push({
      tone: 'red',
      title: `${f.name}${f.sku ? ' (' + f.sku + ')' : ''}`,
      badge: 'BOM Review',
      desc: `${reasons.join('; ')}. Stored ${fmtUsd(f.storedStd)} · BOM ${fmtUsd(f.cascadedUnit)}.`,
      invId: f.id,
      bomId: f.bomId,
      canIgnore: true,
    });
  }

  // 0-Labor callout
  for (const f of model.fgRows.filter((x) => !x.isIgnored && x.bucket !== 'RED_FLAG_REVIEW_FG' && x.flags.includes('NO_LABOR'))) {
    rfCards.push({
      tone: 'amber',
      title: `${f.name}${f.sku ? ' (' + f.sku + ')' : ''}`,
      badge: '0 Labor Hours',
      desc: `BOM + sub-WIPs currently contain 0 Bakery/Packaging labor hours (cost ${fmtUsd(f.cascadedUnit)}). Verify if labor should be added.`,
      invId: f.id,
      bomId: f.bomId,
      canIgnore: true,
    });
  }

  document.getElementById('redFlagsCount').textContent = String(rfCards.length);
  document.getElementById('redFlagsGrid').innerHTML = rfCards.map((c) => `
    <div class="rf-card ${c.tone === 'amber' ? 'rf-amber' : ''}">
      <div class="rf-top">
        <span class="rf-title">${esc(c.title)}</span>
        <span class="flag-pill ${c.tone === 'amber' ? 'fp-amber' : 'fp-red'}">${esc(c.badge)}</span>
      </div>
      <div class="rf-desc">${esc(c.desc)}</div>
      <div class="rf-foot">
        <div style="display:flex;gap:5px">
          <button type="button" class="btn-xs" data-inspect-id="${c.invId}">Inspect</button>
          ${c.canIgnore ? `<button type="button" class="btn-xs" data-toggle-ignore="${c.invId}" title="Hide experimental/inactive item from Margins &amp; Audit">Hide</button>` : ''}
        </div>
        <div>
          <a class="ext-link" href="${wfEditUrl(c.invId)}" target="_blank" rel="noopener">Item ↗</a>
          ${c.bomId ? ` · <a class="ext-link" href="${wfBomUrl(c.bomId)}" target="_blank" rel="noopener">BOM ↗</a>` : ''}
        </div>
      </div>
    </div>
  `).join('');

  // Phase 1 WIPs table
  const wipFiltered = model.wipRows
    .filter((w) => auditWipFilter === 'all' || w.bucket !== 'ALIGNED_WIP')
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));

  document.getElementById('auditWipCount').textContent = `${model.kpis.staleWipCleanCount} drifted`;
  document.getElementById('auditWipTbody').innerHTML = wipFiltered.map((w) => {
    const badge = w.bucket === 'UPDATE_WIP_CLEAN' ? '<span class="flag-pill fp-indigo">Drifted</span>' :
                  w.bucket === 'ALIGNED_WIP' ? '<span class="flag-pill fp-green">Aligned</span>' :
                  w.bucket === 'BLOCKED_HTTP_502_WIP' ? '<span class="flag-pill fp-red">HTTP 502</span>' :
                  w.bucket === 'NO_ACTIVE_BOM_WIP' ? '<span class="flag-pill fp-gray">No BOM</span>' :
                  '<span class="flag-pill fp-amber">Review</span>';
    return `
      <tr>
        <td>
          <strong>${esc(w.name)}</strong>
          <span class="sub-val">${esc(w.uom)} · depth ${w.depth}${w.bomId ? ` · BOM #${w.bomId}` : ''}</span>
        </td>
        <td>${badge}</td>
        <td class="num">${fmtUsd(w.storedStd, 4)}</td>
        <td class="num"><strong>${w.proposedStd != null ? fmtUsd(w.proposedStd, 4) : '—'}</strong></td>
        <td class="num"><span class="${w.delta > 0 ? 'sub-val up' : w.delta < 0 ? 'sub-val down' : ''}">${fmtSignedUsd(w.delta, 4)}</span></td>
        <td class="num" title="${esc(w.usedInNames.join(', '))}">${w.usedInCount} BOMs</td>
        <td class="num">
          <a class="ext-link" href="${wfEditUrl(w.id)}" target="_blank" rel="noopener">Open ↗</a>
        </td>
      </tr>
    `;
  }).join('');

  // Phase 2 FGs table
  const fgFiltered = model.fgRows
    .filter((f) => {
      if (f.isIgnored) return false;
      if (auditFgFilter === 'wipcascade') return Math.abs(f.deltaVs1Lvl) >= 0.05;
      if (auditFgFilter === 'drifted') return f.isStale || f.bucket === 'RED_FLAG_REVIEW_FG';
      return true;
    })
    .sort((a, b) => Math.abs(b.deltaVsStored) - Math.abs(a.deltaVsStored));

  document.getElementById('auditFgCount').textContent = `${model.kpis.staleFgCleanCount} drifted`;
  document.getElementById('auditFgTbody').innerHTML = fgFiltered.map((f) => {
    const badge = f.bucket === 'UPDATE_FG_CLEAN' ? '<span class="flag-pill fp-indigo">Drifted</span>' :
                  f.bucket === 'ALIGNED_FG' ? '<span class="flag-pill fp-green">Aligned</span>' :
                  f.bucket === 'RED_FLAG_REVIEW_FG' ? '<span class="flag-pill fp-red">Red Flag</span>' :
                  f.bucket === 'AFFECTED_BY_502_WIP_FG' ? '<span class="flag-pill fp-amber">502 WIP</span>' :
                  '<span class="flag-pill fp-gray">No BOM</span>';
    return `
      <tr class="clickable" data-fg-id="${f.id}">
        <td>
          <div class="prod-name"><span>${esc(f.name)}</span>${f.sku ? `<span class="sku-tag">${esc(f.sku)}</span>` : ''}</div>
          ${f.staleWipNames.length ? `<span class="sub-val indigo">WIP cascade (${fmtSignedUsd(f.deltaVs1Lvl)}): ${esc(f.staleWipNames.slice(0, 2).join(', '))}</span>` : ''}
        </td>
        <td>${badge}</td>
        <td class="num">${fmtUsd(f.storedStd)}</td>
        <td class="num">${fmtUsd(f.wf1LvlUnit)}</td>
        <td class="num"><strong>${fmtUsd(f.cascadedUnit)}</strong></td>
        <td class="num"><span class="${f.deltaVsStored > 0 ? 'sub-val up' : f.deltaVsStored < 0 ? 'sub-val down' : ''}">${fmtSignedUsd(f.deltaVsStored)}</span></td>
        <td class="num">${f.marginStored != null ? `${fmtPct(f.marginStored)} → <strong>${fmtPct(f.marginTrue)}</strong>` : '—'}</td>
        <td class="num" data-stop-drawer="1">
          <a class="ext-link" href="${wfEditUrl(f.id)}" target="_blank" rel="noopener">Open ↗</a>
        </td>
      </tr>
    `;
  }).join('');
}

/* ==========================================================================
   TAB 3: INVENTORY USE EXPLORER
   ========================================================================== */

function renderWhereUsedTab() {
  document.querySelectorAll('#whereUsedFilter .fpill').forEach((b) => {
    b.classList.toggle('active', b.dataset.wu === whereUsedFilter);
  });

  const q = (document.getElementById('whereUsedSearch')?.value || '').trim().toLowerCase();
  const list = [];

  for (const li of model.leafItems) {
    const isPkg = (li.category || '').toLowerCase() === 'packaging';
    if (whereUsedFilter === 'raw_material' && (li.property !== 'raw_material' || isPkg)) continue;
    if (whereUsedFilter === 'packaging' && !isPkg) continue;
    if (whereUsedFilter === 'work_in_progress') continue;
    if (q && !li.name.toLowerCase().includes(q) && !li.sku.toLowerCase().includes(q)) continue;
    list.push({
      id: li.id,
      name: li.name,
      sku: li.sku,
      category: li.category || li.property,
      uom: li.uom,
      cost: li.stdCost,
      fgCount: li.usedInFgCount,
      impactedFgs: li.impactedFgs,
      isWip: false,
    });
  }

  if (whereUsedFilter === 'all' || whereUsedFilter === 'work_in_progress') {
    for (const w of model.wipRows) {
      if (q && !w.name.toLowerCase().includes(q) && !w.sku.toLowerCase().includes(q)) continue;
      list.push({
        id: w.id,
        name: w.name,
        sku: w.sku,
        category: 'WIP',
        uom: w.uom,
        cost: w.cascadedUnit,
        fgCount: w.usedInCount,
        impactedFgs: (model.directUsedBy.get(w.id) || [])
          .filter((u) => state.catalog.items[u.resultId] && !state.catalog.items[u.resultId].retired)
          .map((u) => {
            const pItem = state.catalog.items[u.resultId];
            const bom = model.activeBomForItem.get(u.resultId);
            const qtyPerCase = bom?.yieldQty > 0 ? u.qty / bom.yieldQty : u.qty;
            return {
              fgId: u.resultId,
              name: pItem.name,
              sku: pItem.sku,
              qtyPerCase,
              costPerCase: qtyPerCase * w.cascadedUnit,
            };
          }),
        isWip: true,
      });
    }
  }

  document.querySelectorAll('#panel-whereused th.sortable[data-wusort]').forEach((th) => {
    const active = th.dataset.wusort === whereUsedSortBy;
    th.classList.toggle('active-sort', active);
    th.classList.toggle('desc', active && whereUsedSortDir === 'desc');
  });

  const wuDir = whereUsedSortDir === 'asc' ? 1 : -1;
  list.sort((a, b) => {
    if (whereUsedSortBy === 'name') return a.name.localeCompare(b.name) * wuDir;
    if (whereUsedSortBy === 'category') return String(a.category || '').localeCompare(String(b.category || '')) * wuDir || a.name.localeCompare(b.name);
    if (whereUsedSortBy === 'cost') return ((a.cost || 0) - (b.cost || 0)) * wuDir || a.name.localeCompare(b.name);
    return (a.fgCount - b.fgCount) * wuDir || a.name.localeCompare(b.name);
  });

  const countNote = document.getElementById('whereUsedCountNote');
  if (countNote) {
    countNote.textContent = `Showing ${list.length} inputs · Click any row to expand every Finished Good using it (including indirect WIP usage)`;
  }

  document.getElementById('whereUsedTbody').innerHTML = list.length ? list.map((it) => {
    const isOpen = selectedWhereUsedId === it.id;
    const expandHtml = isOpen ? `
      <tr class="wu-expand-row">
        <td colspan="4">
          <div class="wu-expand-box">
            <div class="wu-expand-head">
              <div>
                <strong>${esc(it.name)}</strong>
                <span class="muted"> · Standard Cost: <strong>${fmtUsd(it.cost, it.cost < 0.1 ? 4 : 2)} / ${esc(it.uom)}</strong> · Used in <strong>${it.impactedFgs.length}</strong> active formulas</span>
              </div>
              <div class="wu-expand-actions">
                ${prefs.editUnlocked ? `<a class="ext-link" href="${wfItemUrl(it.id)}" target="_blank" rel="noopener">Open in Wherefour ↗</a>` : ''}
                <button type="button" class="btn-xs" data-wu-close="1">Hide</button>
              </div>
            </div>
            <div class="table-scroll">
              <table class="data-table wu-sub-table">
                <thead>
                  <tr>
                    <th>Finished Good / Parent</th>
                    <th class="num">Qty / Unit</th>
                    <th class="num">Cost / Unit</th>
                  </tr>
                </thead>
                <tbody>
                  ${it.impactedFgs.length ? it.impactedFgs.map((u) => `
                    <tr class="clickable" data-fg-id="${u.fgId}">
                      <td><strong>${esc(u.name)}</strong> ${u.sku ? `<span class="sku-tag">${esc(u.sku)}</span>` : ''}</td>
                      <td class="num">${u.qtyPerCase.toFixed(3)} ${esc(it.uom)}</td>
                      <td class="num"><strong>${fmtUsd(u.costPerCase)}</strong></td>
                    </tr>
                  `).join('') : '<tr><td colspan="3" class="muted">Not pulled by any active BOM.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </td>
      </tr>
    ` : '';
    return `
      <tr class="clickable ${isOpen ? 'row-selected' : ''}" data-wu-select="${it.id}">
        <td>
          <span class="wu-chev">${isOpen ? '▾' : '▸'}</span>
          <strong>${esc(it.name)}</strong> ${it.sku ? `<span class="sku-tag">${esc(it.sku)}</span>` : ''}
        </td>
        <td><span class="flag-pill fp-gray">${esc(it.category)}</span></td>
        <td class="num">${fmtUsd(it.cost, it.cost < 0.1 ? 4 : 2)}/${esc(it.uom)}</td>
        <td class="num"><strong>${it.fgCount}</strong></td>
      </tr>
      ${expandHtml}
    `;
  }).join('') : '<tr><td colspan="4" class="muted" style="text-align:center;padding:28px;">No inputs match your search.</td></tr>';
}

/* ==========================================================================
   TAB 5: SNAPSHOT HISTORY & PUSH LOG
   ========================================================================== */

function renderHistoryTab() {
  const hist = state.history || [];
  document.getElementById('snapshotList').innerHTML = hist.length
    ? hist.slice().reverse().map((s) => `
      <div class="snap-item">
        <div class="snap-item-top">
          <span>${esc(s.label || 'Snapshot')}</span>
          <span class="muted">${fmtDateShort(s.at)}</span>
        </div>
        <div class="snap-item-kpis">
          <span>Avg Margin: <strong>${fmtPct(s.kpis?.avgMargin)}</strong></span>
          <span>&lt;30%: <strong>${s.kpis?.lowCount ?? '—'}</strong></span>
          <span>Stale: <strong>${(s.kpis?.staleWips || 0) + (s.kpis?.staleFgs || 0)}</strong></span>
        </div>
      </div>
    `).join('')
    : '<p class="muted">No snapshots recorded yet.</p>';

  // Comparison selectors
  const selFrom = document.getElementById('selCompareFrom');
  const selTo = document.getElementById('selCompareTo');
  const opts = hist.map((s, idx) => `<option value="${idx}">${esc(s.label)} (${fmtDateShort(s.at)})</option>`).join('');
  const prevFrom = selFrom.value;
  const prevTo = selTo.value;
  selFrom.innerHTML = opts;
  selTo.innerHTML = opts;
  if (hist.length >= 2) {
    selFrom.value = prevFrom !== '' && hist[prevFrom] ? prevFrom : '0';
    selTo.value = prevTo !== '' && hist[prevTo] ? prevTo : String(hist.length - 1);
  }
  renderSnapshotComparison();

  // Push log
  const logs = state.pushLogs || [];
  document.getElementById('pushLogList').innerHTML = logs.length
    ? logs.slice().reverse().map((lg) => `
      <div class="snap-item">
        <div class="snap-item-top">
          <span>${esc(lg.summary || 'Wherefour Update')}</span>
          <span class="muted">${fmtDateShort(lg.at)}</span>
        </div>
        <div class="snap-item-kpis">
          <span>Updated: <strong>${lg.updatedCount ?? 0}</strong></span>
          <span>Verified: <strong>${lg.verifiedCount ?? 0}</strong></span>
          ${lg.failedCount ? `<span style="color:var(--red)">Failed: <strong>${lg.failedCount}</strong></span>` : ''}
        </div>
      </div>
    `).join('')
    : '<p class="muted">No Wherefour pushes logged from this workbench yet.</p>';
}

function renderSnapshotComparison() {
  const hist = state.history || [];
  const tbody = document.getElementById('compareTbody');
  if (hist.length < 2) {
    tbody.innerHTML = '<tr><td colspan="4" class="muted" style="text-align:center;padding:20px;">Pull or import a second snapshot to compare cost & margin drift over time.</td></tr>';
    return;
  }
  const sA = hist[Number(document.getElementById('selCompareFrom').value) || 0];
  const sB = hist[Number(document.getElementById('selCompareTo').value) || hist.length - 1];
  if (!sA || !sB) return;

  const diffs = [];
  for (const fg of model.fgRows) {
    const a = sA.items?.[fg.id];
    const b = sB.items?.[fg.id];
    if (!a || !b) continue;
    const dc = (b.tc ?? 0) - (a.tc ?? 0);
    const dp = (b.p ?? 0) - (a.p ?? 0);
    const dm = a.m != null && b.m != null ? b.m - a.m : null;
    if (Math.abs(dc) >= 0.01 || Math.abs(dp) >= 0.01) {
      diffs.push({ name: fg.name, sku: fg.sku, id: fg.id, a, b, dc, dp, dm });
    }
  }
  diffs.sort((x, y) => Math.abs(y.dm || 0) - Math.abs(x.dm || 0));

  tbody.innerHTML = diffs.length ? diffs.map((d) => `
    <tr class="clickable" data-fg-id="${d.id}">
      <td><strong>${esc(d.name)}</strong> ${d.sku ? `<span class="sku-tag">${esc(d.sku)}</span>` : ''}</td>
      <td class="num">${fmtUsd(d.a.tc)} → ${fmtUsd(d.b.tc)} <span class="${d.dc > 0 ? 'sub-val up' : 'sub-val down'}">${fmtSignedUsd(d.dc)}</span></td>
      <td class="num">${fmtUsd(d.a.p)} → ${fmtUsd(d.b.p)}</td>
      <td class="num">${d.dm != null ? `${fmtPct(d.a.m)} → <strong>${fmtPct(d.b.m)}</strong> (${d.dm >= 0 ? '+' : ''}${d.dm.toFixed(1)}pt)` : '—'}</td>
    </tr>
  `).join('') : '<tr><td colspan="4" class="muted" style="text-align:center;padding:20px;">No cost or price changes between these two snapshots.</td></tr>';
}

/* ==========================================================================
   SLIDE-OVER INSPECTOR DRAWER (MULTI-ACCOUNT PRICING + BOM TREE + WO LOTS)
   ========================================================================== */

function getDrawerSimForFg(fgId) {
  if (!simEnabled) {
    return {
      batchYield: null,
      bakeryHrsBatch: null,
      pkgHrsBatch: null,
      lineOverrides: {},
      simCases: null,
      priceDelta: 0,
    };
  }
  const id = Number(fgId);
  const ps = whatIfProductSims[id] || {};
  return {
    batchYield: ps.batchYield ?? null,
    bakeryHrsBatch: ps.bakeryHrsBatch ?? null,
    pkgHrsBatch: ps.pkgHrsBatch ?? null,
    lineOverrides: ps.lineOverrides || {},
    simCases: ps.simCases ?? null,
    priceDelta: Number(whatIfPriceDeltas[id]) || 0,
  };
}

function getCurrentDrawerSandbox() {
  if (openDrawerFgId == null || !model) return null;
  const pr = profitsModel?.hasFilteredSales ? profitsModel.productById.get(openDrawerFgId) : null;
  return computeProductSandbox(state.catalog, model, openDrawerFgId, getDrawerSimForFg(openDrawerFgId), pr, state.settings);
}

function findSandboxTreeNode(nodes, targetPath) {
  for (const n of nodes || []) {
    if (n.nodePath === targetPath) return n;
    if (n.children && n.children.length) {
      const hit = findSandboxTreeNode(n.children, targetPath);
      if (hit) return hit;
    }
  }
  return null;
}

function buildDrawerPlanText(sb) {
  if (!sb) return '';
  const f = sb.fg;
  const lines = [
    `Simulation Plan: ${f.name}${f.sku ? ` (SKU ${f.sku})` : ''}`,
    `----------------------------------------`,
    `Unit Cost:   ${fmtUsd(sb.baseCost)} -> ${fmtUsd(sb.simCost)} (${fmtSignedUsd(sb.costDelta)})`,
    `Price / ${f.uom}: ${fmtUsd(sb.basePrimaryPrice)} -> ${fmtUsd(sb.simPrimaryPrice)} (${fmtSignedUsd(sb.priceDelta)})`,
    `Margin:      ${fmtPct(sb.basePrimaryMargin, 1)} -> ${fmtPct(sb.simPrimaryMargin, 1)}`,
  ];
  if (sb.simPrimaryProfit != null) {
    lines.push(`Profit / ${f.uom}: ${sb.basePrimaryProfit != null ? fmtSignedUsd(sb.basePrimaryProfit) : '—'} -> ${fmtSignedUsd(sb.simPrimaryProfit)}`);
  }
  if (sb.simCases > 0 || sb.baseCases > 0) {
    lines.push(
      `Volume (${periodShortLabel(profitsModel?.period || '12m')}): ${fmtQty(sb.baseCases)} -> ${fmtQty(sb.simCases)} cs | Profit: ${fmtSignedUsd(sb.basePeriodProfit, 0)} -> ${fmtSignedUsd(sb.simPeriodProfit, 0)} (${fmtSignedUsd(sb.periodProfitDelta, 0)})`
    );
  }
  if (sb.breakevenVolPct != null && Math.abs(sb.breakevenVolPct) >= 0.5) {
    if (sb.breakevenVolPct < 0) {
      lines.push(`Volume Cushion: can lose up to ${Math.abs(sb.breakevenVolPct).toFixed(0)}% volume${sb.breakevenCasesDelta != null ? ` (${fmtQty(Math.abs(sb.breakevenCasesDelta))} cs)` : ''} and hold profit.`);
    } else {
      lines.push(`Break-Even Needed: +${sb.breakevenVolPct.toFixed(0)}% volume${sb.breakevenCasesDelta != null ? ` (+${fmtQty(sb.breakevenCasesDelta)} cs)` : ''} to hold profit.`);
    }
  }

  const changes = [];
  if (sb.priceOverridden) changes.push(`- Price adjustment: ${fmtSignedUsd(sb.priceDelta)} / ${f.uom}`);
  if (sb.yieldOverridden) changes.push(`- Batch yield: ${fmtQty(sb.baseYield)} -> ${fmtQty(sb.simYield)} ${f.resultUom}`);
  if (sb.bakeryHrsBatchOverridden) changes.push(`- Bakery labor / batch: ${sb.baseBakeryHrsBatch.toFixed(2)}h -> ${sb.simBakeryHrsBatch.toFixed(2)}h`);
  if (sb.pkgHrsBatchOverridden) changes.push(`- Packaging labor / batch: ${sb.basePkgHrsBatch.toFixed(2)}h -> ${sb.simPkgHrsBatch.toFixed(2)}h`);
  if (sb.casesOverridden) changes.push(`- Forecast volume: ${fmtQty(sb.baseCases)} -> ${fmtQty(sb.simCases)} cs`);

  const collectLineChanges = (nodes) => {
    for (const n of nodes || []) {
      if (n.isModified) {
        const parts = [];
        if (n.qtyModified) parts.push(`qty ${n.baseQty.toFixed(3)} -> ${n.simQty.toFixed(3)} ${n.pullUom}`);
        if (n.costModified) {
          const dec = n.baseUnitCost < 0.1 ? 4 : 2;
          parts.push(`cost ${fmtUsd(n.baseUnitCost, dec)} -> ${fmtUsd(n.simUnitCost, dec)}`);
        }
        changes.push(`- BOM [${n.name}]: ${parts.join(', ')} (${fmtSignedUsd(n.lineCostDelta)}/cs)`);
      }
      if (n.children?.length) collectLineChanges(n.children);
    }
  };
  collectLineChanges(sb.treeChildren);

  if (changes.length) {
    lines.push('', 'Simulated Changes:', ...changes);
  }
  return lines.join('\n');
}

function openDrawer(fgId) {
  hideCostPopover();
  openDrawerFgId = Number(fgId);
  drawerExpandedNodes = new Set();
  renderDrawer(openDrawerFgId);
  document.getElementById('drawerBackdrop').hidden = false;
  const drawer = document.getElementById('inspectorDrawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
}

function closeDrawer() {
  openDrawerFgId = null;
  hideMetricTip();
  const dock = document.getElementById('drawerSandboxDock');
  if (dock) {
    dock.classList.remove('active');
    dock.innerHTML = '';
  }
  document.getElementById('drawerBackdrop').hidden = true;
  const drawer = document.getElementById('inspectorDrawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  renderActiveTab();
}

function renderBomTreeNodes(nodes, nested = false) {
  return nodes.map((n) => {
    const expandable = n.children && n.children.length > 0;
    const isExpanded = drawerExpandedNodes.has(n.nodePath);
    const badgeCls = n.property === 'work_in_progress' ? 'bb-wip' :
                     n.property === 'overhead' ? 'bb-oh' :
                     n.property === 'finished_good' ? 'bb-fg' :
                     (n.category || '').toLowerCase() === 'packaging' ? 'bb-pkg' : 'bb-rm';
    const badgeLbl = n.property === 'work_in_progress' ? 'WIP' :
                     n.property === 'overhead' ? 'OH' :
                     n.property === 'finished_good' ? 'FG' :
                     (n.category || '').toLowerCase() === 'packaging' ? 'PKG' : 'RM';
    const costDec = n.baseUnitCost < 0.1 ? 4 : 2;
    const diffHtml = n.isModified && Math.abs(n.lineCostDelta) >= 0.005
      ? `<div class="bom-price-diff" style="color:${n.lineCostDelta < 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(n.lineCostDelta)}</div>`
      : '';

    return `
      <div class="bom-node ${nested ? 'nested' : ''} ${n.isModified ? 'modified' : ''}">
        <div class="bom-node-row">
          <div class="bom-node-left">
            ${expandable ? `<button type="button" class="bom-toggle" data-toggle-bom-node="${esc(n.nodePath)}" title="Expand sub-recipe">${isExpanded ? '−' : '+'}</button>` : '<span style="width:20px;display:inline-block"></span>'}
            <span class="bom-badge ${badgeCls}">${badgeLbl}</span>
            <div style="min-width:0">
              <div style="font-weight:700;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(n.name)}">${esc(n.name)}</div>
              <div style="font-size:11px;color:var(--fg-muted)">
                ${n.simQty.toFixed(3)} ${esc(n.pullUom)}/unit @ ${fmtUsd(n.simUnitCost, costDec)}
                ${n.isModified ? `<span style="color:#b45309;font-weight:700"> · edited</span>` : ''}
                ${prefs.editUnlocked && n.isStaleWip ? `<span style="color:var(--amber);font-weight:700"> · WIP stored ${fmtUsd(n.storedStd, 4)}</span>` : ''}
                ${prefs.editUnlocked && n.retired ? `<span style="color:var(--red);font-weight:700"> · RETIRED</span>` : ''}
              </div>
            </div>
          </div>
          <div class="bom-price-edit">
            <div class="bom-price-wrap">
              <span class="bom-price-prefix">$</span>
              <input type="number" step="0.05" min="0" class="inline-input bom-line-in" value="${n.simLineCost.toFixed(2)}" data-bom-line-cost="${esc(n.nodePath)}" aria-label="Simulated cost for ${esc(n.name)}" title="Edit simulated cost (Enter or click outside to apply)" />
            </div>
            ${diffHtml}
          </div>
        </div>
        ${expandable && isExpanded ? `<div class="bom-tree-list" style="margin-top:5px">${renderBomTreeNodes(n.children, true)}</div>` : ''}
      </div>
    `;
  }).join('');
}

function buildSparklineSvg(fgId) {
  const pts = (state.history || [])
    .map((h) => ({ at: h.at, m: h.items?.[fgId]?.m, tc: h.items?.[fgId]?.tc }))
    .filter((p) => p.m != null);
  if (pts.length < 2) {
    return '<span class="muted" style="font-size:12px">Record 2+ snapshots to view margin trend sparkline.</span>';
  }
  const w = 260, h = 44, pad = 6;
  const vals = pts.map((p) => p.m);
  const minV = Math.min(...vals, 0);
  const maxV = Math.max(...vals, 50);
  const span = Math.max(1, maxV - minV);
  const coords = pts.map((p, i) => {
    const x = pad + (i / (pts.length - 1)) * (w - pad * 2);
    const y = h - pad - ((p.m - minV) / span) * (h - pad * 2);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return `
    <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block">
      <polyline fill="none" stroke="var(--accent)" stroke-width="2.2" points="${coords.join(' ')}" />
      ${pts.map((p, i) => {
        const [x, y] = coords[i].split(',');
        return `<circle cx="${x}" cy="${y}" r="3" fill="var(--accent)"><title>${fmtDateShort(p.at)}: ${p.m}% margin (${fmtUsd(p.tc)} cost)</title></circle>`;
      }).join('')}
    </svg>
  `;
}

function renderDrawer(fgId) {
  const f = model.fgRows.find((x) => x.id === fgId);
  if (!f) return;

  const pr = profitsModel?.hasFilteredSales ? profitsModel.productById.get(f.id) : null;
  const sb = computeProductSandbox(state.catalog, model, f.id, getDrawerSimForFg(f.id), pr, state.settings);
  if (!sb) return;

  document.getElementById('drawerEyebrow').textContent = `Finished Good · SKU ${f.sku || '—'} · Unit: ${f.uom}`;
  document.getElementById('drawerTitle').textContent = f.name;

  const cost = sb.simCost;
  const c = sb.simComponents;
  const baseC = sb.baseComponents || {};
  const costShare = (v) => (cost > 0 ? `<span class="stat-pct">(${((v / cost) * 100).toFixed(1)}%)</span>` : '');
  const compDeltaTag = (simV, baseV) => {
    const d = simV - (baseV || 0);
    if (Math.abs(d) < 0.005) return '<span class="delta-slot">&nbsp;</span>';
    return `<span class="delta-slot" style="color:${d < 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(d)}</span>`;
  };
  const woDiffTag = (f.wavgCost != null && sb.baseCost > 0)
    ? (() => {
        const dp = ((f.wavgCost - sb.baseCost) / sb.baseCost) * 100;
        const cls = dp > 5 ? 'pct-up' : dp < -5 ? 'pct-down' : '';
        return `<span class="stat-pct ${cls}">(${dp >= 0 ? '+' : ''}${dp.toFixed(1)}%)</span>`;
      })()
    : '';

  const sliderInit = sb.simPrimaryMargin != null ? Math.max(10, Math.min(75, Math.round(sb.simPrimaryMargin))) : 45;
  const noteVal = state.notes?.[f.id] || '';
  const disabledAttr = prefs.editUnlocked ? '' : 'disabled';
  const marginChips = [30, 35, 40, 45, 50];
  const marginShiftPt = sb.simPrimaryMargin != null && sb.basePrimaryMargin != null
    ? sb.simPrimaryMargin - sb.basePrimaryMargin
    : null;
  const profitCaseDelta = sb.simPrimaryProfit != null && sb.basePrimaryProfit != null
    ? sb.simPrimaryProfit - sb.basePrimaryProfit
    : null;
  const showPeriodCell = sb.simCases > 0 || sb.baseCases > 0;
  const countModifiedNodes = (nodes) =>
    (nodes || []).reduce(
      (acc, n) => acc + (n.isModified && !(n.children?.length && !n.qtyModified && n.anyChildModified) ? 1 : 0) + countModifiedNodes(n.children),
      0
    );
  const activeEditCount =
    (sb.priceOverridden ? 1 : 0) +
    (sb.yieldOverridden ? 1 : 0) +
    (sb.bakeryHrsBatchOverridden ? 1 : 0) +
    (sb.pkgHrsBatchOverridden ? 1 : 0) +
    (sb.casesOverridden ? 1 : 0) +
    countModifiedNodes(sb.treeChildren);
  const hasAnyGlobalSim =
    Object.keys(whatIfCosts).length > 0 ||
    Object.keys(whatIfPriceDeltas).length > 0 ||
    Object.keys(whatIfProductSims).length > 0;

  let cushionDotCls = '';
  if (sb.isDirty && sb.basePrimaryProfit != null && sb.basePrimaryProfit > 0.01 && (sb.simPrimaryProfit == null || sb.simPrimaryProfit <= 0.01)) {
    cushionDotCls = 'hd-amber';
  } else if (sb.breakevenVolPct != null && Math.abs(sb.breakevenVolPct) >= 0.5) {
    cushionDotCls = sb.breakevenVolPct < 0 ? 'hd-green' : 'hd-amber';
  }

  // Always render the Pinned Zero-Jump Sandbox Dock directly below the drawer header
  const dock = document.getElementById('drawerSandboxDock');
  if (dock) {
    dock.classList.toggle('active', sb.isDirty);
    dock.innerHTML = `
      <div class="dsb-top">
        <span class="dsb-title">
          ${sb.isDirty
            ? `&#9889; Sim Active <span class="count-chip" style="background:#fff;border-color:#fcd34d;color:#92400e">${activeEditCount} ${activeEditCount === 1 ? 'edit' : 'edits'}</span>`
            : hasAnyGlobalSim && !simEnabled
              ? `Cost Sim <span class="muted" style="font-weight:600">· Paused (Baseline)</span>`
              : `Cost Sim <span class="muted" style="font-weight:600">· Baseline</span>`}
        </span>
        <div class="dsb-actions">
          ${hasAnyGlobalSim ? `<button type="button" class="sim-toggle-btn ${simEnabled ? 'on' : 'off'}" data-toggle-sim="1" title="Toggle simulation ON/OFF to compare against baseline without resetting">${simEnabled ? 'Sim: ON' : 'Sim: OFF'}</button>` : ''}
          <button type="button" class="btn-xs" id="btnDrawerCopyPlan" title="Copy summary of current product metrics &amp; edits">Copy Plan</button>
          <button type="button" class="btn-danger-soft" id="btnDrawerResetSim" style="padding:3px 9px;font-size:11px" ${sb.isDirty || hasAnyGlobalSim ? '' : 'disabled'} title="Reset all simulations globally">Reset</button>
        </div>
      </div>
      <div class="dsb-metrics">
        <div class="dsb-cell">
          <span>Unit Cost</span>
          <strong>${fmtUsd(sb.simCost)}</strong>
          <small style="color:${sb.costDelta < -0.005 ? 'var(--green)' : sb.costDelta > 0.005 ? 'var(--red)' : 'var(--fg-muted)'}">
            ${Math.abs(sb.costDelta) >= 0.005 ? fmtSignedUsd(sb.costDelta) : (sb.isDirty ? 'unchanged' : 'baseline')}
          </small>
        </div>
        <div class="dsb-cell">
          <span>Price / ${esc(f.uom)}</span>
          <strong>${fmtUsd(sb.simPrimaryPrice)}</strong>
          <small style="color:${sb.priceDelta > 0.005 ? 'var(--green)' : sb.priceDelta < -0.005 ? 'var(--red)' : 'var(--fg-muted)'}">
            ${sb.priceOverridden ? fmtSignedUsd(sb.priceDelta) : (sb.isDirty ? 'unchanged' : 'baseline')}
          </small>
        </div>
        <div class="dsb-cell">
          <span>Margin</span>
          <strong>${fmtPct(sb.simPrimaryMargin, 1)}</strong>
          <small style="color:${marginShiftPt != null && marginShiftPt > 0.05 ? 'var(--green)' : marginShiftPt != null && marginShiftPt < -0.05 ? 'var(--red)' : 'var(--fg-muted)'}">
            ${marginShiftPt != null && Math.abs(marginShiftPt) >= 0.05 ? `${marginShiftPt >= 0 ? '+' : ''}${marginShiftPt.toFixed(1)} pt` : (sb.isDirty ? 'unchanged' : 'baseline')}
          </small>
        </div>
        ${showPeriodCell ? `
          <div class="dsb-cell">
            <span>${periodShortLabel(profitsModel?.period || '12m')} Profit</span>
            <strong>${fmtSignedUsd(sb.simPeriodProfit, 0)}</strong>
            <small style="color:${sb.periodProfitDelta >= 1 ? 'var(--green)' : sb.periodProfitDelta <= -1 ? 'var(--red)' : 'var(--fg-muted)'}">
              ${Math.abs(sb.periodProfitDelta) >= 1 ? fmtSignedUsd(sb.periodProfitDelta, 0) : `${fmtQty(sb.simCases)} cs`}
            </small>
          </div>
        ` : `
          <div class="dsb-cell">
            <span>Profit / ${esc(f.uom)}</span>
            <strong>${sb.simPrimaryProfit != null ? fmtSignedUsd(sb.simPrimaryProfit) : '—'}</strong>
            <small style="color:${profitCaseDelta != null && profitCaseDelta > 0.005 ? 'var(--green)' : profitCaseDelta != null && profitCaseDelta < -0.005 ? 'var(--red)' : 'var(--fg-muted)'}">
              ${profitCaseDelta != null && Math.abs(profitCaseDelta) >= 0.005 ? fmtSignedUsd(profitCaseDelta) : (sb.isDirty ? 'unchanged' : 'baseline')}
            </small>
          </div>
        `}
      </div>
    `;
  }

  const body = document.getElementById('drawerBody');
  const prevScroll = body.scrollTop;
  body.innerHTML = `
    ${prefs.editUnlocked ? `
      <!-- Quick Wherefour Links & Admin Controls -->
      <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <a class="btn-xs" href="${wfItemUrl(f.id)}" target="_blank" rel="noopener">Wherefour Item ↗</a>
          <a class="btn-xs" href="${wfEditUrl(f.id)}" target="_blank" rel="noopener">Edit in Wherefour ↗</a>
          ${f.bomId ? `<a class="btn-xs" href="${wfBomUrl(f.bomId)}" target="_blank" rel="noopener">Formula BOM #${f.bomId} ↗</a>` : ''}
        </div>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button type="button" class="btn-xs" data-toggle-ignore="${f.id}">${f.isIgnored ? 'Restore Item' : 'Hide Item'}</button>
        </div>
      </div>

      ${f.flags.length ? `
        <div style="display:flex;gap:5px;flex-wrap:wrap">
          ${f.flags.map((fl) => `<span class="flag-pill ${f.healthIssues.includes(fl) || fl === 'BOM_OVERRIDE' ? 'fp-red' : 'fp-amber'}">${esc(fl)}</span>`).join('')}
        </div>` : ''}
    ` : ''}

    <!-- Section 1: Customer / Account Prices & Unified Pricing/Margin Workbench -->
    <div class="drawer-card">
      <h4>
        <span>Customer Prices &amp; Pricing Workbench</span>
        <span style="font-weight:700;color:var(--fg-primary);text-transform:none;white-space:nowrap">
          ${Math.abs(sb.costDelta) >= 0.005
            ? `Sim Cost: ${fmtUsd(sb.simCost)} <span class="muted" style="font-weight:600">(was ${fmtUsd(sb.baseCost)})</span>`
            : `Shared Std Cost: ${fmtUsd(sb.simCost)}`}
        </span>
      </h4>
      <table class="data-table">
        <thead>
          <tr>
            <th>Account</th>
            <th class="ctr">Price</th>
            <th class="ctr">Profit</th>
            <th class="ctr">Margin</th>
          </tr>
        </thead>
        <tbody>
          ${sb.accountEntries.filter((ae) => isAccountVisibleInCurrentMode(ae.accountId)).map((ae) => {
            const pChanged = sb.priceOverridden && ae.price > 0;
            const profChanged = sb.isDirty && ae.profit != null && ae.simProfit != null && Math.abs(ae.simProfit - ae.profit) >= 0.005;
            const mChanged = sb.isDirty && ae.margin != null && ae.simMargin != null && Math.abs(ae.simMargin - ae.margin) >= 0.05;
            return `
              <tr>
                <td>
                  <span class="acct-badge">
                    <span class="acct-dot" style="background:${esc(ae.color)}"></span>
                    ${esc(ae.accountName)}
                  </span>
                  <span class="delta-slot muted" style="font-weight:600">${ae.isDefault ? '&nbsp;' : `${fmtSignedUsd(ae.vsDefault)} vs USF`}</span>
                </td>
                <td class="ctr">
                  <strong class="num">${ae.simPrice > 0 ? fmtUsd(ae.simPrice) : '—'}</strong>
                  <span class="delta-slot muted" style="font-weight:600">${pChanged ? `was ${fmtUsd(ae.price)}` : '&nbsp;'}</span>
                </td>
                <td class="ctr">
                  <strong>${ae.simProfit != null ? fmtSignedUsd(ae.simProfit) : '—'}</strong>
                  <span class="delta-slot" style="color:${profChanged ? (ae.simProfit > ae.profit ? 'var(--green)' : 'var(--red)') : 'transparent'}">${profChanged ? fmtSignedUsd(ae.simProfit - ae.profit) : '&nbsp;'}</span>
                </td>
                <td class="ctr">
                  <span class="margin-pill mp-${ae.simBand}">${fmtPct(ae.simMargin)}</span>
                  <span class="delta-slot muted" style="font-weight:600">${mChanged ? `was ${fmtPct(ae.margin)}` : '&nbsp;'}</span>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>

      ${prefs.editUnlocked && f.tierOverrides.length ? `
        <div class="sub-val" style="margin-top:7px;white-space:normal;line-height:1.45">
          Wherefour Price Tiers: ${f.tierOverrides.map((t) => `${esc(t.tierName)} (${esc(t.text)})`).join(' · ')}
        </div>` : ''}

      ${(cost > 0 || sb.basePrimaryPrice > 0) ? `
        <div class="pricing-wb">
          <!-- Row 1: Test Price -->
          <div class="pwb-row">
            <span class="pwb-label">Test Price</span>
            <div class="pwb-stepper-group">
              <button type="button" class="btn-lstep" data-drawer-price-step="-1" title="Subtract $1/case">&minus;$1</button>
              <span class="pwb-input-wrap has-prefix">
                <span class="pwb-affix pwb-affix-left">$</span>
                <input type="number" step="0.25" min="0" id="drawerSimPriceInput" class="inline-input" value="${sb.simPrimaryPrice.toFixed(2)}" aria-label="Simulated selling price" />
              </span>
              <button type="button" class="btn-lstep" data-drawer-price-step="1" title="Add $1/case">+$1</button>
            </div>
          </div>

          ${cost > 0 ? `
            <!-- Row 2: Margin (matching Test Price format + integrated slider, targets & live Volume Cushion ?) -->
            <div class="pwb-row pwb-row-margin">
              <span class="pwb-label">
                Margin<span class="help-dot ${cushionDotCls}" data-tip="drawerBreakeven" tabindex="0" role="button" aria-label="Volume Cushion and Break-Even info">?</span>
              </span>
              <div class="pwb-ctrl-stack">
                <div class="pwb-stepper-group">
                  <button type="button" class="btn-lstep" data-drawer-margin-step="-1" title="Lower target margin by 1%">&minus;1%</button>
                  <span class="pwb-input-wrap has-suffix">
                    <input type="number" step="0.5" min="0" max="95" id="drawerSimMarginInput" class="inline-input" value="${sb.simPrimaryMargin != null ? sb.simPrimaryMargin.toFixed(1) : ''}" placeholder="—" aria-label="Simulated target margin percent" />
                    <span class="pwb-affix pwb-affix-right">%</span>
                  </span>
                  <button type="button" class="btn-lstep" data-drawer-margin-step="1" title="Raise target margin by 1%">+1%</button>
                </div>
                <div class="pwb-slider-bar">
                  <input type="range" id="drawerMarginSlider" min="10" max="75" step="1" value="${sliderInit}" aria-label="Target margin slider" />
                  <div class="pwb-chips">
                    ${marginChips.map((pct) => `
                      <button type="button" class="btn-mchip ${sb.simPrimaryMargin != null && Math.abs(sb.simPrimaryMargin - pct) < 0.6 ? 'active' : ''}" data-drawer-target-margin="${pct}" title="Solve price for ${pct}% margin at ${fmtUsd(cost)} cost">${pct}%</button>
                    `).join('')}
                  </div>
                </div>
              </div>
            </div>
          ` : ''}
        </div>
      ` : ''}
    </div>

    <!-- Section 2: Cost Composition & Production Levers -->
    <div class="drawer-card">
      <h4>
        <span>Cost Breakdown &amp; Production Levers</span>
        <span style="white-space:nowrap">${f.bomId ? `Yield: ${fmtQty(sb.simYield)} ${esc(f.resultUom)}${sb.yieldOverridden ? ` (was ${fmtQty(sb.baseYield)})` : ''}` : 'No Active BOM'}</span>
      </h4>
      <div class="stat-row">
        <div class="stat-mini"><span>Ingredients</span><strong>${fmtUsd(c.ingredients)}${costShare(c.ingredients)}</strong>${compDeltaTag(c.ingredients, baseC.ingredients)}</div>
        <div class="stat-mini"><span>Packaging</span><strong>${fmtUsd(c.packaging)}${costShare(c.packaging)}</strong>${compDeltaTag(c.packaging, baseC.packaging)}</div>
        <div class="stat-mini"><span>Bakery Labor (${sb.simBakeryHrsPerCase.toFixed(2)}h)</span><strong>${fmtUsd(c.laborBakery)}${costShare(c.laborBakery)}</strong>${compDeltaTag(c.laborBakery, baseC.laborBakery)}</div>
        <div class="stat-mini"><span>Pkg Labor (${sb.simPkgHrsPerCase.toFixed(2)}h)</span><strong>${fmtUsd(c.laborPackaging)}${costShare(c.laborPackaging)}</strong>${compDeltaTag(c.laborPackaging, baseC.laborPackaging)}</div>
      </div>

      ${f.bomId ? `
        <div class="prod-levers-grid">
          <div class="prod-lever-box ${sb.yieldOverridden ? 'overridden' : ''}">
            <div class="prod-lever-head">
              <span>Batch Yield${helpDotHtml('batchYield')}</span>
              <span>base ${fmtQty(sb.baseYield)}</span>
            </div>
            <div class="prod-lever-ctrl">
              <button type="button" class="btn-lstep" data-drawer-yield-step="-0.5" title="Decrease batch yield by 0.5">&minus;.5</button>
              <input type="number" step="0.5" min="0.5" id="drawerYieldInput" class="inline-input" value="${Number(sb.simYield.toFixed(2))}" aria-label="Simulated batch yield" />
              <button type="button" class="btn-lstep" data-drawer-yield-step="0.5" title="Increase batch yield by 0.5">+.5</button>
            </div>
          </div>

          <div class="prod-lever-box ${sb.bakeryHrsBatchOverridden ? 'overridden' : ''}">
            <div class="prod-lever-head">
              <span>Bakery Hrs</span>
              <span>base ${sb.baseBakeryHrsBatch.toFixed(2)}h</span>
            </div>
            <div class="prod-lever-ctrl">
              <button type="button" class="btn-lstep" data-drawer-labor-step="bakery:-0.25" title="Cut 15 min bakery labor per batch">&minus;.25</button>
              <input type="number" step="0.1" min="0" id="drawerBakeryHrsInput" class="inline-input" value="${sb.simBakeryHrsBatch.toFixed(2)}" aria-label="Simulated bakery labor hours per batch" />
              <button type="button" class="btn-lstep" data-drawer-labor-step="bakery:0.25" title="Add 15 min bakery labor per batch">+.25</button>
            </div>
          </div>

          <div class="prod-lever-box ${sb.pkgHrsBatchOverridden ? 'overridden' : ''}">
            <div class="prod-lever-head">
              <span>Pkg Hrs</span>
              <span>base ${sb.basePkgHrsBatch.toFixed(2)}h</span>
            </div>
            <div class="prod-lever-ctrl">
              <button type="button" class="btn-lstep" data-drawer-labor-step="pkg:-0.25" title="Cut 15 min packaging labor per batch">&minus;.25</button>
              <input type="number" step="0.1" min="0" id="drawerPkgHrsInput" class="inline-input" value="${sb.simPkgHrsBatch.toFixed(2)}" aria-label="Simulated packaging labor hours per batch" />
              <button type="button" class="btn-lstep" data-drawer-labor-step="pkg:0.25" title="Add 15 min packaging labor per batch">+.25</button>
            </div>
          </div>
        </div>
      ` : ''}

      ${prefs.editUnlocked ? `
        <div class="stat-row" style="margin-top:8px">
          <div class="stat-mini"><span>Stored WF Cost</span><strong>${fmtUsd(f.storedStd)}</strong></div>
          <div class="stat-mini"><span>WF 1-Lvl BOM</span><strong>${fmtUsd(f.wf1LvlUnit)}</strong></div>
          <div class="stat-mini"><span>True Cascaded</span><strong style="color:var(--accent)">${fmtUsd(f.cascadedUnit)}</strong></div>
          <div class="stat-mini"><span>Actual WO Avg</span><strong>${f.wavgCost != null ? fmtUsd(f.wavgCost) + woDiffTag : '—'}</strong></div>
        </div>` : ''}
    </div>

    <!-- Section 3: Sales, Profit & Volume Forecast -->
    <div class="drawer-card">
      <h4>
        <span>${pr ? `Sales, Profit &amp; Forecast (${periodShortLabel(profitsModel.period)}${profitsModel.includeOpen ? ' · Incl. Open' : ''})` : 'Volume &amp; Profit Forecast'}</span>
        <span style="white-space:nowrap">${pr ? `${pr.orderCount} ${pr.orderCount === 1 ? 'Order' : 'Orders'}` : (sb.simCases > 0 ? 'Simulated Volume' : '0 Sales in Window')}${sb.simProfitPerLaborHr != null ? ` · ${fmtUsd(sb.simProfitPerLaborHr, 0)}/hr` : ''}</span>
      </h4>
      <div class="stat-row">
        <div class="stat-mini">
          <span>Cases</span>
          <strong>${fmtQty(sb.simCases)}</strong>
          <span class="delta-slot muted" style="font-weight:600">${sb.casesOverridden ? `was ${fmtQty(sb.baseCases)}` : '&nbsp;'}</span>
        </div>
        <div class="stat-mini">
          <span>Revenue</span>
          <strong>${fmtCompactUsd(sb.simPeriodRevenue)}</strong>
          <span class="delta-slot">&nbsp;</span>
        </div>
        <div class="stat-mini">
          <span>Gross Profit</span>
          <strong style="color:${sb.simPeriodProfit < 0 ? 'var(--red)' : 'var(--green)'}">${fmtSignedUsd(sb.simPeriodProfit, 0)}</strong>
          <span class="delta-slot" style="color:${sb.isDirty && Math.abs(sb.periodProfitDelta) >= 1 ? (sb.periodProfitDelta > 0 ? 'var(--green)' : 'var(--red)') : 'transparent'}">${sb.isDirty && Math.abs(sb.periodProfitDelta) >= 1 ? fmtSignedUsd(sb.periodProfitDelta, 0) : '&nbsp;'}</span>
        </div>
        <div class="stat-mini">
          <span>Real Margin</span>
          <strong>${fmtPct(sb.simPeriodMargin, 1)}</strong>
          <span class="delta-slot">&nbsp;</span>
        </div>
      </div>

      <div class="forecast-row">
        <span>Test Volume (Cases):</span>
        <div class="pricing-steppers">
          <button type="button" class="btn-lstep" data-drawer-cases-step="-50">&minus;50</button>
          <input type="number" step="10" min="0" id="drawerSimCasesInput" class="inline-input" style="width:74px" value="${Math.round(sb.simCases)}" aria-label="Simulated case volume" />
          <button type="button" class="btn-lstep" data-drawer-cases-step="50">+50</button>
          <button type="button" class="btn-lstep" data-drawer-cases-step="250">+250</button>
          <button type="button" class="btn-xs" data-drawer-cases-reset="1" style="visibility:${sb.casesOverridden ? 'visible' : 'hidden'}" ${sb.casesOverridden ? '' : 'tabindex="-1" aria-hidden="true"'}>Actual</button>
        </div>
      </div>

      ${pr && pr.accountBreakdown.length > 1 ? `
        <div class="sub-val" style="margin-top:8px;white-space:normal;line-height:1.5">
          By Account: ${pr.accountBreakdown.map((ab) => `${esc(ab.accountShort)} ${fmtQty(ab.cases)} cs (${fmtSignedUsd(ab.profit, 0)} · ${fmtPct(ab.margin, 0)})`).join(' · ')}
        </div>` : ''}
    </div>

    <!-- Section 4: Interactive Multi-Level BOM Explorer -->
    ${sb.treeChildren.length ? `
      <div class="drawer-card">
        <h4>
          <span>Interactive Formula Tree</span>
          <span style="text-transform:none;font-weight:600">${sb.treeChildren.length} Pulls · Edit any cost on the right</span>
        </h4>
        <div class="bom-tree-list">
          ${renderBomTreeNodes(sb.treeChildren, false)}
        </div>
      </div>` : ''}

    <!-- Section 5: Margin Sparkline & Persistent Notes -->
    <div class="drawer-card">
      <h4><span>Margin Trend &amp; Notes</span></h4>
      <div style="margin-bottom:10px">${buildSparklineSvg(f.id)}</div>
      <textarea id="drawerNoteInput" class="note-textarea" placeholder="Add pricing notes (e.g., customer contract lock, seasonal item, effective date)…" ${disabledAttr}>${esc(noteVal)}</textarea>
    </div>
  `;
  if (prevScroll > 0) body.scrollTop = prevScroll;
}

/* ==========================================================================
   MODALS: BRIDGE, SYNC, PIN (STRICTLY READ-ONLY TOWARD WHEREFOUR)
   ========================================================================== */

function openBridgeModal() {
  const body = document.getElementById('bridgeModalBody');
  const statusBadge = bridge.connected
    ? `<span class="flag-pill fp-green">Connected (v${esc(bridge.extensionVersion)})</span>`
    : `<span class="flag-pill fp-amber">Not Detected on This Browser</span>`;
  const salesCount = (state.salesOrders || []).length;
  const needsExtUpgrade = bridge.connected && !isBridgeVersionAtLeast(bridge.extensionVersion, 2, 2);

  body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
      <strong>Companion Chromium Extension (Read-Only)</strong>
      ${statusBadge}
    </div>
    <p class="muted" style="margin-top:0">
      Pulls live inventory prices, standard costs, formulas, Price Tiers, and Sales Orders from your logged-in Wherefour tab.
      <strong>Read-only:</strong> this tool never writes to or modifies Wherefour.
    </p>
    ${needsExtUpgrade ? `
      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:9px;padding:8px 11px;font-size:12px;margin-bottom:10px">
        Extension v${esc(bridge.extensionVersion)} detected &mdash; reload the unpacked extension in <code>chrome://extensions</code> to activate <strong>v2.2.0</strong> full Sales Order Sync (with US Foods quantities &amp; billed prices).
      </div>` : ''}
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">
      <button type="button" class="btn-primary" id="btnModalQuickRefresh" ${bridge.connected ? '' : 'disabled'}>&#9889; Quick Sync (~10s · Prices, Costs, Tiers &amp; Orders)</button>
      <button type="button" class="btn-outline" id="btnModalPullSales" ${bridge.connected && !needsExtUpgrade ? '' : 'disabled'}>&#8635; ${salesCount > 0 ? `Sync New Sales Orders (${salesCount} cached)` : 'Sync 12-Month Sales Orders (~15s)'}</button>
      ${salesCount > 0 ? `<button type="button" class="btn-outline" id="btnModalBackfillSales" ${bridge.connected && !needsExtUpgrade ? '' : 'disabled'}>Re-sync Full 12M Sales</button>` : ''}
      <button type="button" class="btn-outline" id="btnModalPullLive" ${bridge.connected ? '' : 'disabled'}>Full Pull (~25s · Incl. All BOMs &amp; WO Avg)</button>
      <button type="button" class="btn-outline" id="btnModalCheckSession" ${bridge.connected ? '' : 'disabled'}>Check Wherefour Login</button>
    </div>
    <hr style="border:0;border-top:1px solid var(--border-card);margin:14px 0" />
    <h3 style="margin:0 0 8px;font-size:13.5px">Import / Export</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <label class="btn-outline file-btn">
        Import Snapshot JSON
        <input type="file" id="fileModalImport" accept=".json,application/json" hidden />
      </label>
      <label class="btn-outline file-btn">
        Import Wherefour Orders CSV
        <input type="file" id="fileModalSalesCsv" accept=".csv,text/csv" hidden />
      </label>
      <button type="button" class="btn-outline" id="btnModalExportCsv">Export Margins CSV</button>
      ${salesCount > 0 ? `<button type="button" class="btn-outline" id="btnModalExportProfitsCsv">Export Profits CSV</button>` : ''}
    </div>
  `;
  document.getElementById('bridgeModal').hidden = false;
}

function openSyncModal() {
  const body = document.getElementById('syncModalBody');
  const cfg = syncManager.config;
  const rulesSnippet = `{
  "rules": {
    "fg_margins": {
      ".read": true,
      ".write": true
    }
  }
}`;
  body.innerHTML = `
    <p class="muted" style="margin-top:0">
      Syncs catalog snapshots, customer pricing, notes, and history across desktop &amp; phone via Firebase Realtime Database.
      Status: <strong>${esc(syncManager.statusMessage)}</strong>
    </p>
    <div style="display:flex;flex-direction:column;gap:9px;margin:12px 0">
      <label style="font-size:12px;font-weight:700">Firebase Database URL
        <input type="url" id="inpSyncUrl" class="search-input" style="padding-left:10px;margin-top:3px" value="${esc(cfg.dbUrl || DEFAULT_FIREBASE_URL)}" />
      </label>
      <label style="font-size:12px;font-weight:700">Board ID
        <input type="text" id="inpSyncBoard" class="search-input" style="padding-left:10px;margin-top:3px" value="${esc(cfg.boardId)}" />
      </label>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button type="button" class="btn-primary" id="btnSaveSync">Connect &amp; Sync</button>
        <button type="button" class="btn-outline" id="btnPushSyncNow">Push Local State Now</button>
        <button type="button" class="btn-outline" id="btnCopyShareLink">Copy Mobile Link</button>
      </div>
    </div>
    ${syncManager.status === 'permission' ? `
      <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:9px;padding:10px 12px;font-size:12px">
        <strong>One-time Firebase rule needed:</strong> Add <code>"fg_margins"</code> inside your Firebase Console Realtime Database &rarr; Rules alongside <code>mixed_pallets</code>:
        <pre class="code-block">${esc(rulesSnippet)}</pre>
      </div>` : ''}
    <hr style="border:0;border-top:1px solid var(--border-card);margin:14px 0" />
    <h3 style="margin:0 0 8px;font-size:13.5px">Margin Thresholds &amp; Private Edit PIN</h3>
    ${prefs.editUnlocked ? `
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <label style="font-size:11.5px;font-weight:700">Red Under %
          <input type="number" id="inpRedThresh" class="search-input" style="padding-left:10px;margin-top:3px" value="${state.settings.redThreshold}" />
        </label>
        <label style="font-size:11.5px;font-weight:700">Green From %
          <input type="number" id="inpGreenThresh" class="search-input" style="padding-left:10px;margin-top:3px" value="${state.settings.yellowThreshold}" />
        </label>
      </div>
      <button type="button" class="btn-outline" id="btnSaveSettings" style="margin-top:9px">Save Thresholds</button>

      <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border-card)">
        <div style="font-size:12px;font-weight:700;margin-bottom:6px">Customers Visible in View Mode</div>
        <p class="muted" style="margin:0 0 8px;font-size:11.5px">Unchecked accounts stay hidden in View Mode and appear only when Admin Mode is unlocked.</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 12px">
          ${state.accounts.filter((a) => !a.isDefault).map((a) => {
            const visibleInView = !getAdminOnlyAccountSet().has(a.id);
            return `
              <label class="toggle-inline" style="font-size:12px">
                <input type="checkbox" data-vis-acct="${esc(a.id)}" ${visibleInView ? 'checked' : ''} />
                <span class="acct-dot" style="background:${esc(a.color || '#334155')}"></span>
                <span>${esc(a.name)}</span>
              </label>
            `;
          }).join('')}
        </div>
      </div>

      <div style="margin-top:14px;padding-top:12px;border-top:1px solid var(--border-card)">
        <div style="font-size:12px;font-weight:700;margin-bottom:6px">
          Change Edit PIN ${state.settings.editPinHash ? '<span class="flag-pill fp-green" style="margin-left:6px">Custom PIN Set</span>' : ''}
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
          <input type="password" inputmode="numeric" id="inpNewPin" class="search-input" style="padding-left:10px" placeholder="New PIN (4+ digits)" autocomplete="new-password" />
          <input type="password" inputmode="numeric" id="inpConfirmPin" class="search-input" style="padding-left:10px" placeholder="Confirm new PIN" autocomplete="new-password" />
        </div>
        <button type="button" class="btn-primary" id="btnChangePin" style="margin-top:9px">Save New PIN</button>
      </div>
    ` : `
      <p class="muted" style="margin:0">Unlock Edit Mode (Lock button in top right) to adjust margin thresholds or change your private PIN.</p>
    `}
  `;
  document.getElementById('syncModal').hidden = false;
}

function openCatalogModal(accountId) {
  if (!requireEditUnlocked()) return;
  const acc = state.accounts.find((a) => a.id === accountId && !a.isDefault);
  if (!acc) return;

  catalogEditAccountId = acc.id;
  catalogEditSelectedIds = new Set(getAccountItemIdSet(acc.id));
  catalogEditLocked = true;
  catalogEditSearch = '';

  document.getElementById('catalogModalTitle').textContent = `Edit Catalog — ${acc.name}`;
  document.getElementById('catalogModalSub').textContent =
    'Check the exact Finished Goods this customer buys, or paste SKUs from their Order Guide.';
  renderCatalogModalBody();
  document.getElementById('catalogModal').hidden = false;
}

function renderCatalogModalBody() {
  const body = document.getElementById('catalogModalBody');
  const countEl = document.getElementById('catalogModalCount');
  if (!body || !catalogEditAccountId) return;

  const q = catalogEditSearch.trim().toLowerCase();
  const activeFgs = model.fgRows
    .filter((f) => !f.isIgnored && !isInactiveDraftFg(f))
    .filter((f) => !q || f.name.toLowerCase().includes(q) || (f.sku || '').toLowerCase().includes(q))
    .slice()
    .sort((a, b) => {
      const ca = catalogEditSelectedIds.has(a.id) ? 0 : 1;
      const cb = catalogEditSelectedIds.has(b.id) ? 0 : 1;
      if (!q && ca !== cb) return ca - cb;
      return a.name.localeCompare(b.name);
    });

  if (countEl) {
    const n = catalogEditSelectedIds.size;
    countEl.textContent = `${n} ${n === 1 ? 'item' : 'items'} selected`;
  }

  body.innerHTML = `
    <div class="catalog-sku-bar">
      <input type="text" id="inpCatalogSkus" class="search-input" placeholder="Paste SKUs (e.g. 1100, 1101, 1171, 1176…)" autocomplete="off" />
      <button type="button" class="btn-outline" id="btnApplyCatalogSkus" style="padding:6px 11px;font-size:12px">Replace with SKUs</button>
    </div>

    <div class="catalog-tools-row">
      <input type="search" id="inpCatalogSearch" class="search-input" placeholder="Filter Finished Goods by name or SKU…" value="${esc(catalogEditSearch)}" autocomplete="off" />
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${(state.salesOrders || []).length > 0 ? `<button type="button" class="btn-xs" id="btnRebuildCatFromSales">From Synced Orders</button>` : ''}
        <button type="button" class="btn-xs" id="btnClearCatSelection">Clear All</button>
      </div>
    </div>

    <div class="catalog-checklist" id="catalogChecklist">
      ${activeFgs.length ? activeFgs.map((f) => {
        const checked = catalogEditSelectedIds.has(f.id);
        const customP = state.accountPrices?.[f.id]?.[catalogEditAccountId];
        return `
          <label class="cat-item-row ${checked ? 'checked' : ''}">
            <span class="cat-item-left">
              <input type="checkbox" data-cat-fg="${f.id}" ${checked ? 'checked' : ''} />
              <span class="cat-item-name" title="${esc(f.name)}">${esc(f.name)}</span>
              ${f.sku ? `<span class="sku-tag">${esc(f.sku)}</span>` : ''}
            </span>
            <span class="muted num" style="font-size:11.5px;white-space:nowrap">
              ${customP != null ? `<strong>${fmtUsd(customP)}</strong> tier` : fmtUsd(f.basePrice)}
            </span>
          </label>
        `;
      }).join('') : '<div class="muted" style="text-align:center;padding:18px">No active Finished Goods match your search.</div>'}
    </div>

    <div class="catalog-lock-row">
      <label class="toggle-inline">
        <input type="checkbox" id="chkCatalogLock" ${catalogEditLocked ? 'checked' : ''} />
        <span><strong>Lock this list</strong> &mdash; keep this exact selection during future Wherefour syncs (won&rsquo;t auto-add old tier or stray order items).</span>
      </label>
    </div>
  `;
}

function openPinModal() {
  document.getElementById('pinInput').value = '';
  document.getElementById('pinError').hidden = true;
  document.getElementById('pinModal').hidden = false;
  setTimeout(() => document.getElementById('pinInput').focus(), 40);
}

/* ==========================================================================
   ACTIONS: LIVE READ-ONLY PULL & IMPORT
   ========================================================================== */

async function runSalesSync(fullBackfill = false) {
  if (!requireEditUnlocked()) return;
  if (!bridge.connected) {
    openBridgeModal();
    return;
  }
  if (!isBridgeVersionAtLeast(bridge.extensionVersion, 2, 2)) {
    toast('Reload the Wherefour Bridge extension in chrome://extensions to enable v2.2.0 Sales Sync.', 'red');
    openBridgeModal();
    return;
  }
  try {
    handleBridgeProgress({
      current: 2,
      total: 100,
      message: fullBackfill || !state.catalog.salesSyncedOrderId
        ? 'Syncing 12-month Wherefour Sales Orders (incl. US Foods)…'
        : 'Checking new & open Wherefour Sales Orders…',
    });
    const raw = await bridge.pullSalesOrders({
      salesSyncedOrderId: fullBackfill ? null : (state.catalog.salesSyncedOrderId || null),
      openOrderIds: fullBackfill ? [] : getOpenOrderIds(),
      monthsBack: 12,
      fullBackfill,
    });
    if (Array.isArray(raw.sales_orders)) {
      state.salesOrders = mergeSalesOrders(fullBackfill ? [] : state.salesOrders, raw.sales_orders);
    }
    if (raw.sales_synced_order_id) {
      state.catalog.salesSyncedOrderId = Math.max(
        Number(state.catalog.salesSyncedOrderId) || 0,
        Number(raw.sales_synced_order_id) || 0
      ) || null;
    }
    if (raw.last_order_id) {
      state.catalog.lastOrderId = Math.max(Number(state.catalog.lastOrderId) || 0, Number(raw.last_order_id) || 0) || null;
    }
    if (Array.isArray(raw.recent_order_items) && raw.recent_order_items.length) {
      const synced = syncAccountsFromWherefourTiers(
        state.catalog,
        state.accounts,
        state.accountPrices,
        state.accountCatalogs,
        raw.recent_order_items,
        { lockedCatalogAccountIds: state.settings?.lockedCatalogAccountIds || [] }
      );
      state.accounts = synced.accounts;
      state.accountPrices = synced.accountPrices;
      state.accountCatalogs = synced.accountCatalogs;
    }
    commitSharedChange(true);
    toast(`Sales Sync complete — ${(state.salesOrders || []).length} orders loaded!`, 'green');
  } catch (err) {
    toast('Sales Sync failed: ' + err.message, 'red');
  } finally {
    handleBridgeProgress({ done: true });
  }
}

async function runQuickRefresh() {
  if (!requireEditUnlocked()) return;
  if (!bridge.connected) {
    openBridgeModal();
    return;
  }
  const existingIds = Object.keys(state.catalog.items || {}).map(Number);
  if (!existingIds.length) {
    return runLivePull();
  }
  try {
    handleBridgeProgress({ current: 2, total: 100, message: 'Quick Sync: refreshing prices, standard costs, Price Tiers & orders…' });
    const raw = await bridge.quickRefresh(existingIds, {
      salesSyncedOrderId: state.catalog.salesSyncedOrderId || null,
      openOrderIds: getOpenOrderIds(),
    });
    const merged = mergeQuickRefresh(state.catalog, raw);
    applyCatalogUpdate(merged, 'Quick Sync from Wherefour', raw.recent_order_items || [], raw.sales_orders || null);
    toast('Quick Sync complete — prices, costs, Price Tiers & orders refreshed!', 'green');
  } catch (err) {
    toast('Quick Sync failed: ' + err.message, 'red');
  } finally {
    handleBridgeProgress({ done: true });
  }
}

async function runLivePull() {
  if (!requireEditUnlocked()) return;
  if (!bridge.connected) {
    openBridgeModal();
    return;
  }
  try {
    handleBridgeProgress({ current: 1, total: 100, message: 'Full Pull (5x concurrent): connecting to Wherefour…' });
    const raw = await bridge.pullSnapshot({
      salesSyncedOrderId: state.catalog.salesSyncedOrderId || null,
      openOrderIds: getOpenOrderIds(),
    });
    applyImportedSnapshot(raw, 'Live Wherefour Full Pull');
    toast('Full Wherefour pull imported & recalculated!', 'green');
  } catch (err) {
    toast('Pull failed: ' + err.message, 'red');
  } finally {
    handleBridgeProgress({ done: true });
  }
}

function applyCatalogUpdate(newCatalog, label, recentOrderItems = [], incomingSalesOrders = null) {
  const prevLastOrd = Number(state.catalog?.lastOrderId) || 0;
  const nextLastOrd = Number(newCatalog.lastOrderId) || 0;
  newCatalog.lastOrderId = Math.max(prevLastOrd, nextLastOrd) || null;

  const prevSalesOrd = Number(state.catalog?.salesSyncedOrderId) || 0;
  const nextSalesOrd = Number(newCatalog.salesSyncedOrderId) || 0;
  newCatalog.salesSyncedOrderId = Math.max(prevSalesOrd, nextSalesOrd) || null;
  state.catalog = newCatalog;

  if (Array.isArray(incomingSalesOrders)) {
    state.salesOrders = mergeSalesOrders(state.salesOrders || [], incomingSalesOrders);
  }

  // Auto-sync all Wherefour Price Tiers, Customer tier attachments & incremental Customer Orders
  const synced = syncAccountsFromWherefourTiers(
    newCatalog,
    state.accounts,
    state.accountPrices,
    state.accountCatalogs,
    recentOrderItems,
    { lockedCatalogAccountIds: state.settings?.lockedCatalogAccountIds || [] }
  );
  state.accounts = synced.accounts;
  state.accountPrices = synced.accountPrices;
  state.accountCatalogs = synced.accountCatalogs;
  state.stagedChanges = {};

  recompute();
  const entry = buildHistoryEntry(newCatalog, model, label);
  state.history = [...(state.history || []).slice(-51), entry];
  commitSharedChange(true);
}

function applyImportedSnapshot(raw, label = 'Imported Wherefour Snapshot') {
  applyCatalogUpdate(
    normalizeCatalog(raw),
    label,
    raw?.recent_order_items || [],
    Array.isArray(raw?.sales_orders) ? raw.sales_orders : null
  );
}

function handleSalesCsvImport(file) {
  if (!file) return;
  if (!requireEditUnlocked()) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const res = parseWherefourOrdersCsv(String(reader.result || ''), state.catalog);
      if (!res.orders.length) {
        toast('No matching Finished Good lines found in that CSV.', 'red');
        return;
      }
      state.salesOrders = mergeSalesOrders(state.salesOrders || [], res.orders);
      commitSharedChange(true);
      document.getElementById('bridgeModal').hidden = true;
      toast(`Imported ${res.orders.length} orders (${res.matchedLines} FG lines)!`, 'green');
    } catch (err) {
      toast('CSV import failed: ' + err.message, 'red');
    }
  };
  reader.readAsText(file);
}

function toggleIgnoreItem(invId) {
  if (!requireEditUnlocked()) return;
  const id = Number(invId);
  const set = new Set((state.ignoredIds || []).map(Number));
  const wasIgnored = set.has(id);
  if (wasIgnored) set.delete(id);
  else set.add(id);
  state.ignoredIds = [...set];
  commitSharedChange(true);
  toast(wasIgnored ? 'Restored item to Margins & Audit.' : 'Hidden item from Margins & Audit (find under Hidden filter).');
}

function handleFileImport(file) {
  if (!file) return;
  if (!requireEditUnlocked()) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      // Lightweight customer accounts / catalogs merge bundle (preserves live Wherefour catalog, BOMs, notes & history)
      if (parsed && parsed.format === 'fg-margins-accounts-merge-v1') {
        if (Array.isArray(parsed.accounts) && parsed.accounts.length) {
          state.accounts = parsed.accounts;
        }
        if (parsed.accountCatalogs && typeof parsed.accountCatalogs === 'object') {
          state.accountCatalogs = { ...(state.accountCatalogs || {}), ...parsed.accountCatalogs };
        }
        if (parsed.accountPrices && typeof parsed.accountPrices === 'object') {
          state.accountPrices = parsed.accountPrices;
        }
        if (Array.isArray(parsed.ignoredIds)) {
          state.ignoredIds = [...new Set([...(state.ignoredIds || []), ...parsed.ignoredIds.map(Number).filter(Number.isFinite)])];
        }
        if (Array.isArray(parsed.priceTiers) && state.catalog) {
          state.catalog.priceTiers = parsed.priceTiers;
        }
        if (Array.isArray(parsed.customers) && state.catalog) {
          state.catalog.customers = parsed.customers;
        }
        if (parsed.lastOrderId && state.catalog) {
          state.catalog.lastOrderId = Math.max(Number(state.catalog.lastOrderId) || 0, Number(parsed.lastOrderId) || 0);
        }
        if (Array.isArray(parsed.adminOnlyAccountIds)) {
          state.settings.adminOnlyAccountIds = [...parsed.adminOnlyAccountIds];
        }
        sanitizeLoadedState(state);
        commitSharedChange(true);
      } else if (parsed && parsed.catalog && parsed.catalog.items && Array.isArray(parsed.accounts)) {
        // Full workbench bundle (e.g. local-seed-bundle.json or exported backup)
        const imported = createInitialStateFromSeed(parsed);
        state = {
          ...imported,
          salesOrders: imported.salesOrders.length ? imported.salesOrders : (state.salesOrders || []),
          notes: { ...(state.notes || {}), ...(imported.notes || {}) },
        };
        commitSharedChange(true);
      } else {
        applyImportedSnapshot(parsed.catalog || parsed, `Imported ${file.name}`);
      }
      document.getElementById('bridgeModal').hidden = true;
      toast(`Imported ${file.name} successfully!`, 'green');
    } catch (err) {
      toast('Invalid JSON snapshot: ' + err.message, 'red');
    }
  };
  reader.readAsText(file);
}

/* ==========================================================================
   EVENT BINDINGS
   ========================================================================== */

function bindEvents() {
  // Navigation tabs (public + PIN-gated admin tabs)
  const onNavClick = (e) => {
    const btn = e.target.closest('.nav-tab');
    if (!btn) return;
    const tab = btn.dataset.tab;
    if ((tab === 'audit' || tab === 'history') && !requireEditUnlocked()) return;
    prefs.activeTab = tab;
    saveLocalPrefs(prefs);
    if (tab === 'margins') window.scrollTo(0, 0);
    renderAll();
  };
  document.getElementById('navTabs').addEventListener('click', onNavClick);
  document.getElementById('adminNavTabs')?.addEventListener('click', onNavClick);

  // Top bar utility buttons
  document.getElementById('btnQuickPull').addEventListener('click', runQuickRefresh);
  document.getElementById('btnBridge').addEventListener('click', openBridgeModal);
  document.getElementById('btnSync').addEventListener('click', openSyncModal);
  document.getElementById('btnLock').addEventListener('click', () => {
    if (prefs.editUnlocked) {
      prefs.editUnlocked = false;
      if (prefs.activeTab === 'audit' || prefs.activeTab === 'history') {
        prefs.activeTab = 'margins';
      }
      if (!isAccountVisibleInCurrentMode(prefs.accountView)) {
        prefs.accountView = 'all';
      }
      saveLocalPrefs(prefs);
      recompute();
      renderAll();
      toast('Locked back into View-only mode.');
    } else {
      openPinModal();
    }
  });

  // KPI cards click shortcuts (merged primary filter buttons!)
  document.getElementById('kpiStrip').addEventListener('click', (e) => {
    const card = e.target.closest('.kpi-card');
    if (!card) return;
    const act = card.dataset.kpiAction;
    if (act === 'audit') {
      if (!prefs.editUnlocked) return;
      prefs.activeTab = 'audit';
    } else if (act === 'multi') {
      prefs.activeTab = 'margins';
      if (prefs.marginFilter === 'multi') {
        prefs.marginFilter = 'all';
      } else {
        prefs.accountView = 'all';
        prefs.marginFilter = 'multi';
      }
    } else if (act === 'all') {
      prefs.activeTab = 'margins';
      prefs.marginFilter = 'all';
    } else {
      prefs.activeTab = 'margins';
      prefs.marginFilter = prefs.marginFilter === act ? 'all' : act;
    }
    saveLocalPrefs(prefs);
    recompute();
    renderAll();
  });

  // Account bar clicks (Margins)
  document.getElementById('accountPills').addEventListener('click', (e) => {
    const btn = e.target.closest('.acct-pill');
    if (!btn) return;
    prefs.accountView = btn.dataset.acct;
    saveLocalPrefs(prefs);
    recompute();
    renderKpis();
    renderMarginsTab();
  });

  document.getElementById('btnEditAccountCatalog')?.addEventListener('click', () => {
    if (prefs.accountView && prefs.accountView !== 'all') {
      openCatalogModal(prefs.accountView);
    }
  });

  // Edit Customer Catalog Modal events
  const catalogModalBody = document.getElementById('catalogModalBody');
  catalogModalBody?.addEventListener('input', (e) => {
    if (e.target.id === 'inpCatalogSearch') {
      const pos = e.target.selectionStart;
      catalogEditSearch = e.target.value;
      renderCatalogModalBody();
      const next = document.getElementById('inpCatalogSearch');
      if (next) {
        next.focus();
        try { next.setSelectionRange(pos, pos); } catch {}
      }
    }
  });
  catalogModalBody?.addEventListener('change', (e) => {
    if (e.target.id === 'chkCatalogLock') {
      catalogEditLocked = Boolean(e.target.checked);
      return;
    }
    const cb = e.target.closest('input[data-cat-fg]');
    if (!cb) return;
    const fid = Number(cb.dataset.catFg);
    if (cb.checked) catalogEditSelectedIds.add(fid);
    else catalogEditSelectedIds.delete(fid);
    cb.closest('.cat-item-row')?.classList.toggle('checked', cb.checked);
    const countEl = document.getElementById('catalogModalCount');
    if (countEl) {
      const n = catalogEditSelectedIds.size;
      countEl.textContent = `${n} ${n === 1 ? 'item' : 'items'} selected`;
    }
  });
  catalogModalBody?.addEventListener('click', (e) => {
    if (e.target.id === 'btnClearCatSelection') {
      catalogEditSelectedIds.clear();
      renderCatalogModalBody();
    } else if (e.target.id === 'btnRebuildCatFromSales' && catalogEditAccountId) {
      const rebuilt = buildAccountCatalogFromSales(state.catalog, state.accounts, state.salesOrders || [], catalogEditAccountId);
      catalogEditSelectedIds = new Set(rebuilt);
      renderCatalogModalBody();
      toast(`Loaded ${rebuilt.length} items from synced sales orders.`);
    } else if (e.target.id === 'btnApplyCatalogSkus') {
      const raw = document.getElementById('inpCatalogSkus')?.value || '';
      const tokens = [...new Set(raw.split(/[\s,;|]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))];
      if (!tokens.length) {
        toast('Paste one or more SKUs first.', 'red');
        return;
      }
      const skuToIds = new Map();
      for (const f of model.fgRows) {
        if (f.isIgnored) continue;
        const sk = String(f.sku || '').trim().toLowerCase();
        if (!sk) continue;
        if (!skuToIds.has(sk)) skuToIds.set(sk, []);
        skuToIds.get(sk).push(f.id);
      }
      const nextSet = new Set();
      const missing = [];
      for (const tok of tokens) {
        const hits = skuToIds.get(tok);
        if (hits && hits.length) hits.forEach((id) => nextSet.add(id));
        else missing.push(tok);
      }
      if (!nextSet.size) {
        toast('No active Finished Goods matched those SKUs.', 'red');
        return;
      }
      catalogEditSelectedIds = nextSet;
      catalogEditLocked = true;
      renderCatalogModalBody();
      toast(
        missing.length
          ? `Matched ${nextSet.size} items (${missing.length} SKU not found: ${missing.slice(0, 4).join(', ')}).`
          : `Matched all ${nextSet.size} items — click Save Catalog!`,
        missing.length ? '' : 'green'
      );
    }
  });

  document.getElementById('btnSaveAccountCatalog')?.addEventListener('click', () => {
    if (!requireEditUnlocked() || !catalogEditAccountId) return;
    state.accountCatalogs = { ...(state.accountCatalogs || {}), [catalogEditAccountId]: [...catalogEditSelectedIds] };
    const lockSet = getLockedCatalogAccountSet();
    if (catalogEditLocked) lockSet.add(catalogEditAccountId);
    else lockSet.delete(catalogEditAccountId);
    state.settings.lockedCatalogAccountIds = [...lockSet];
    document.getElementById('catalogModal').hidden = true;
    commitSharedChange(true);
    toast(`Saved ${catalogEditSelectedIds.size}-item catalog${catalogEditLocked ? ' (locked from auto-sync)' : ''}!`, 'green');
  });

  // Profits Tab controls & delegated events
  document.getElementById('profitsAccountPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.acct-pill[data-pacct]');
    if (!btn) return;
    prefs.accountView = btn.dataset.pacct;
    saveLocalPrefs(prefs);
    recompute();
    renderKpis();
    renderProfitsTab();
  });

  document.getElementById('profitPeriodPills')?.addEventListener('click', (e) => {
    const btn = e.target.closest('.fpill[data-pperiod]');
    if (!btn) return;
    prefs.profitPeriod = btn.dataset.pperiod;
    saveLocalPrefs(prefs);
    recompute();
    renderKpis();
    renderProfitsTab();
  });

  document.getElementById('btnToggleOpenOrders')?.addEventListener('click', () => {
    prefs.profitIncludeOpen = !prefs.profitIncludeOpen;
    saveLocalPrefs(prefs);
    recompute();
    renderKpis();
    renderProfitsTab();
  });

  document.getElementById('btnToggleProfitsGuide')?.addEventListener('click', () => {
    showProfitsGuide = !showProfitsGuide;
    renderProfitsGuide();
  });

  document.getElementById('profitsGuidePanel')?.addEventListener('click', (e) => {
    if (e.target.id === 'btnCloseProfitsGuide') {
      showProfitsGuide = false;
      renderProfitsGuide();
    }
  });

  // Clean hover & tap tooltips for any ? help badge
  document.addEventListener('mouseover', (e) => {
    const dot = e.target.closest('.help-dot[data-tip]');
    if (dot) showMetricTip(dot.dataset.tip, dot);
  });
  document.addEventListener('mouseout', (e) => {
    const dot = e.target.closest('.help-dot[data-tip]');
    if (dot && !dot.contains(e.relatedTarget)) hideMetricTip();
  });
  document.addEventListener('focusin', (e) => {
    const dot = e.target.closest('.help-dot[data-tip]');
    if (dot) showMetricTip(dot.dataset.tip, dot);
  });
  document.addEventListener('focusout', (e) => {
    if (e.target.closest('.help-dot[data-tip]')) hideMetricTip();
  });
  document.addEventListener('click', (e) => {
    const dot = e.target.closest('.help-dot[data-tip]');
    if (dot) {
      e.preventDefault();
      e.stopPropagation();
      if (activeMetricTipKey === dot.dataset.tip && activeMetricTipAnchor === dot) hideMetricTip();
      else showMetricTip(dot.dataset.tip, dot);
      return;
    }
    if (activeMetricTipKey) hideMetricTip();
  }, true);
  window.addEventListener('scroll', hideMetricTip, { passive: true });

  document.getElementById('btnSyncSalesTab')?.addEventListener('click', () => runSalesSync(false));

  const profitsBody = document.getElementById('profitsBody');
  profitsBody?.addEventListener('click', (e) => {
    const subBtn = e.target.closest('.fpill[data-psub]');
    if (subBtn) {
      prefs.profitSubView = subBtn.dataset.psub;
      saveLocalPrefs(prefs);
      renderProfitsTab();
      return;
    }

    // Insight pop-up launcher buttons (Revenue Mix / Top Money Makers & Drains)
    const insightBtn = e.target.closest('[data-open-insight]');
    if (insightBtn) {
      openInsightsModal(insightBtn.dataset.openInsight);
      return;
    }

    // Global reset buttons inside Pricing Levers and Cost & Labor Levers headers
    if (e.target.id === 'btnResetPriceLevers' || e.target.id === 'btnResetCostLevers') {
      resetAllSimulations();
      return;
    }

    // Expand / collapse both Pricing Levers & Cost & Labor Levers when clicking either heading button
    const toggleLeversHead = e.target.closest('[data-toggle-levers]');
    if (toggleLeversHead && !e.target.closest('input, button, a')) {
      leversExpanded = !leversExpanded;
      renderProfitsTab();
      return;
    }

    const pStepBtn = e.target.closest('[data-lever-pstep]');
    if (pStepBtn) {
      const [idStr, deltaStr] = pStepBtn.dataset.leverPstep.split(':');
      const fgId = Number(idStr);
      const step = Number(deltaStr);
      const wasSim =
        Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, fgId) ||
        Object.prototype.hasOwnProperty.call(whatIfProductSims, fgId);
      const next = roundTo((Number(whatIfPriceDeltas[fgId]) || 0) + step, 2);
      if (Math.abs(next) < 0.005) delete whatIfPriceDeltas[fgId];
      else whatIfPriceDeltas[fgId] = next;
      if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, fgId)) {
        pendingScrollTopIds.add('leverPriceList');
      }
      simEnabled = true;
      recompute();
      renderAll();
      return;
    }

    if (e.target.id === 'btnLeversShowAllAccts') {
      prefs.accountView = 'all';
      saveLocalPrefs(prefs);
      recompute();
      renderKpis();
      renderProfitsTab();
      return;
    }

    const cStepBtn = e.target.closest('[data-lever-cstep]');
    if (cStepBtn) {
      const [idStr, deltaStr] = cStepBtn.dataset.leverCstep.split(':');
      const id = Number(idStr);
      const step = Number(deltaStr);
      const wasSim = Object.prototype.hasOwnProperty.call(whatIfCosts, id);
      const orig = state.catalog.items[id]?.stdCost ?? 0;
      const cur = whatIfCosts[id] ?? orig;
      const next = Math.max(0, roundTo(cur + step, 2));
      if (Math.abs(next - orig) < 0.005) delete whatIfCosts[id];
      else whatIfCosts[id] = next;
      if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfCosts, id)) {
        pendingScrollTopIds.add('leverInputList');
      }
      simEnabled = true;
      recompute();
      renderAll();
      return;
    }

    const cPctBtn = e.target.closest('[data-lever-cpct]');
    if (cPctBtn) {
      const [idStr, pctStr] = cPctBtn.dataset.leverCpct.split(':');
      const id = Number(idStr);
      const pct = Number(pctStr);
      const wasSim = Object.prototype.hasOwnProperty.call(whatIfCosts, id);
      const orig = state.catalog.items[id]?.stdCost ?? 0;
      const cur = whatIfCosts[id] ?? orig;
      const dec = orig < 0.1 ? 4 : 2;
      const next = Math.max(0, roundTo(cur * (1 + pct / 100), dec));
      if (Math.abs(next - orig) < 0.0005) delete whatIfCosts[id];
      else whatIfCosts[id] = next;
      if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfCosts, id)) {
        pendingScrollTopIds.add('leverInputList');
      }
      simEnabled = true;
      recompute();
      renderAll();
      return;
    }
    const th = e.target.closest('th.sortable[data-psort]');
    if (th) {
      const s = th.dataset.psort;
      if (prefs.profitSortBy === s) {
        prefs.profitSortDir = prefs.profitSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        prefs.profitSortBy = s;
        prefs.profitSortDir = s === 'name' ? 'asc' : 'desc';
      }
      saveLocalPrefs(prefs);
      renderProfitsTab();
      return;
    }
    const leaderBtn = e.target.closest('.leader-row[data-fg-id]');
    if (leaderBtn) {
      openDrawer(Number(leaderBtn.dataset.fgId));
      return;
    }
    const custRow = e.target.closest('tr[data-profit-cust]');
    if (custRow) {
      prefs.accountView = custRow.dataset.profitCust;
      prefs.profitSubView = 'products';
      saveLocalPrefs(prefs);
      recompute();
      renderKpis();
      renderProfitsTab();
      return;
    }
    if (e.target.id === 'btnProfitsSyncNow') {
      runSalesSync(false);
    } else if (e.target.id === 'btnProfitsEnableOpen') {
      prefs.profitIncludeOpen = true;
      saveLocalPrefs(prefs);
      recompute();
      renderKpis();
      renderProfitsTab();
    } else if (e.target.id === 'btnProfitsShowAllTime') {
      prefs.profitPeriod = 'all';
      saveLocalPrefs(prefs);
      recompute();
      renderKpis();
      renderProfitsTab();
    } else if (e.target.id === 'btnProfitsShowAllAccts') {
      prefs.accountView = 'all';
      saveLocalPrefs(prefs);
      recompute();
      renderKpis();
      renderProfitsTab();
    } else if (e.target.id === 'btnExportProfitsCsv') {
      exportProfitsCsv(profitsModel, prefs.profitSubView === 'customers' ? 'customers' : 'products');
      toast('Downloaded profits CSV.', 'green');
    }
  });

  profitsBody?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const toggleLeversHead = e.target.closest('[data-toggle-levers]');
    if (toggleLeversHead && !e.target.closest('input, button, a')) {
      e.preventDefault();
      leversExpanded = !leversExpanded;
      renderProfitsTab();
    }
  });

  profitsBody?.addEventListener('input', (e) => {
    if (e.target.id === 'profitsSearch' || e.target.id === 'leverPriceSearch' || e.target.id === 'leverInputSearch') {
      const targetId = e.target.id;
      const pos = e.target.selectionStart;
      if (targetId === 'profitsSearch') profitsSearchQuery = e.target.value;
      else if (targetId === 'leverPriceSearch') leverPriceSearch = e.target.value;
      else if (targetId === 'leverInputSearch') leverInputSearch = e.target.value;
      renderProfitsTab();
      const nextInp = document.getElementById(targetId);
      if (nextInp) {
        nextInp.focus();
        try { nextInp.setSelectionRange(pos, pos); } catch {}
      }
    }
  });

  profitsBody?.addEventListener('change', (e) => {
    if (e.target.id === 'fileProfitsCsvImport') {
      handleSalesCsvImport(e.target.files?.[0]);
      e.target.value = '';
      return;
    }
    const priceInp = e.target.closest('input[data-lever-price]');
    if (priceInp) {
      const fgId = Number(priceInp.dataset.leverPrice);
      const val = Number(priceInp.value);
      const r = profitsModel?.priceLeverById?.get(fgId) || profitsModel?.productById?.get(fgId);
      if (r && Number.isFinite(val) && val >= 0) {
        const wasSim =
          Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, fgId) ||
          Object.prototype.hasOwnProperty.call(whatIfProductSims, fgId);
        const delta = roundTo(val - r.baseAvgBilledPrice, 2);
        if (Math.abs(delta) < 0.005) delete whatIfPriceDeltas[fgId];
        else whatIfPriceDeltas[fgId] = delta;
        if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, fgId)) {
          pendingScrollTopIds.add('leverPriceList');
        }
        simEnabled = true;
        recompute();
        renderAll();
      }
      return;
    }
    const costInp = e.target.closest('input[data-lever-cost]');
    if (costInp) {
      const id = Number(costInp.dataset.leverCost);
      const val = Number(costInp.value);
      const orig = state.catalog.items[id]?.stdCost ?? 0;
      const wasSim = Object.prototype.hasOwnProperty.call(whatIfCosts, id);
      if (!Number.isFinite(val) || Math.abs(val - orig) < 0.0001) delete whatIfCosts[id];
      else whatIfCosts[id] = Math.max(0, val);
      if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfCosts, id)) {
        pendingScrollTopIds.add('leverInputList');
      }
      simEnabled = true;
      recompute();
      renderAll();
    }
  });

  // Margins toolbar
  document.getElementById('marginsSearch').addEventListener('input', renderMarginsTab);
  document.getElementById('marginFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('.fpill');
    if (!btn) return;
    const f = btn.dataset.filter;
    prefs.marginFilter = prefs.marginFilter === f ? 'all' : f;
    saveLocalPrefs(prefs);
    renderKpis();
    renderMarginsTab();
  });
  document.getElementById('panel-margins').addEventListener('click', (e) => {
    const th = e.target.closest('th.sortable[data-sort]');
    if (!th) return;
    const s = th.dataset.sort;
    if (prefs.sortBy === s) {
      prefs.sortDir = prefs.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      prefs.sortBy = s;
      prefs.sortDir = s === 'name' || s === 'margin' ? 'asc' : 'desc';
    }
    saveLocalPrefs(prefs);
    renderMarginsTab();
  });

  document.getElementById('btnExportCsv').addEventListener('click', () => {
    exportMarginsCsv(model, prefs.accountView);
    toast('Downloaded margins CSV.', 'green');
  });
  document.getElementById('btnPrint').addEventListener('click', () => window.print());

  // Hover chart popover & empty-state import inside Margins Table (main, grouped multi-account cards & inactive table)
  const marginsTbody = document.getElementById('marginsTbody');
  const inactiveTbody = document.getElementById('inactiveTbody');
  const multiGroupList = document.getElementById('multiGroupList');
  const handleMixHover = (e) => {
    const cell = e.target.closest('.mix-cell[data-mix-fg]');
    if (cell) showCostPopover(cell.dataset.mixFg, cell);
    else if (activePopoverFgId != null) hideCostPopover();
  };

  for (const tb of [marginsTbody, inactiveTbody, multiGroupList]) {
    if (!tb) continue;
    tb.addEventListener('mouseover', handleMixHover);
    tb.addEventListener('mouseleave', hideCostPopover);
  }
  marginsTbody.addEventListener('change', (e) => {
    if (e.target.id === 'fileEmptyImport') {
      handleFileImport(e.target.files?.[0]);
      e.target.value = '';
    }
  });
  window.addEventListener('scroll', hideCostPopover, { passive: true });
  marginsTbody.addEventListener('click', (e) => {
    if (e.target.id === 'btnEmptyPull') runLivePull();
  });
  document.getElementById('btnToggleInactive')?.addEventListener('click', () => {
    showInactiveRows = !showInactiveRows;
    renderMarginsTab();
  });

  // Global delegated click handlers for rows, drawer controls, and modals
  document.addEventListener('click', (e) => {
    // Global Simulation ON/OFF toggle button (anywhere: bottom dock, lever headers, drawer dock, Run Simulations hero)
    if (e.target.closest('[data-toggle-sim]')) {
      e.stopPropagation();
      toggleSimulationEnabled();
      return;
    }

    // Close modal button
    const closeM = e.target.closest('[data-close-modal]');
    if (closeM) {
      document.getElementById(closeM.dataset.closeModal).hidden = true;
      return;
    }

    // Inspect button (from Red Flags)
    const inspBtn = e.target.closest('[data-inspect-id]');
    if (inspBtn) {
      const id = Number(inspBtn.dataset.inspectId);
      if (model.fgRows.some((f) => f.id === id)) openDrawer(id);
      else window.open(wfItemUrl(id), '_blank');
      return;
    }

    // Ignore / Restore experimental item toggle
    const ignBtn = e.target.closest('[data-toggle-ignore]');
    if (ignBtn) {
      e.stopPropagation();
      toggleIgnoreItem(ignBtn.dataset.toggleIgnore);
      return;
    }

    // Toggle BOM tree node inside drawer
    const bomTog = e.target.closest('[data-toggle-bom-node]');
    if (bomTog) {
      e.stopPropagation();
      const nPath = bomTog.dataset.toggleBomNode;
      if (drawerExpandedNodes.has(nPath)) drawerExpandedNodes.delete(nPath);
      else drawerExpandedNodes.add(nPath);
      if (openDrawerFgId != null) renderDrawer(openDrawerFgId);
      return;
    }

    // Close inline Where-Used expansion
    if (e.target.closest('[data-wu-close]')) {
      selectedWhereUsedId = null;
      renderWhereUsedTab();
      return;
    }

    // Select / toggle item in Where-Used list
    const wuRow = e.target.closest('tr[data-wu-select]');
    if (wuRow) {
      const id = Number(wuRow.dataset.wuSelect);
      selectedWhereUsedId = selectedWhereUsedId === id ? null : id;
      renderWhereUsedTab();
      return;
    }

    // Open FG Inspector Drawer on table row OR grouped multi-account card click
    if (!e.target.closest('[data-stop-drawer]') && !e.target.closest('input') && !e.target.closest('button') && !e.target.closest('a')) {
      const fgTarget = e.target.closest('tr[data-fg-id], .multi-group-card[data-fg-id]');
      if (fgTarget) {
        openDrawer(Number(fgTarget.dataset.fgId));
      }
    }
  });

  // Drawer interactions (Interactive Product What-If Workspace)
  document.getElementById('btnCloseDrawer').addEventListener('click', closeDrawer);
  document.getElementById('drawerBackdrop').addEventListener('click', closeDrawer);

  // Pinned Sandbox Dock actions (Global Reset & Copy Plan)
  document.getElementById('drawerSandboxDock')?.addEventListener('click', (e) => {
    if (openDrawerFgId == null) return;
    if (e.target.id === 'btnDrawerResetSim') {
      resetAllSimulations();
      return;
    }
    if (e.target.id === 'btnDrawerCopyPlan') {
      const sb = getCurrentDrawerSandbox();
      const txt = buildDrawerPlanText(sb);
      if (txt) {
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast('Copied simulation plan to clipboard!', 'green');
      }
    }
  });

  const drawerBody = document.getElementById('drawerBody');
  drawerBody.addEventListener('click', (e) => {
    if (openDrawerFgId == null) return;

    // Price steppers (-$1, +$1) — applies globally immediately
    const pStepBtn = e.target.closest('[data-drawer-price-step]');
    if (pStepBtn) {
      const step = Number(pStepBtn.dataset.drawerPriceStep);
      const sb = getCurrentDrawerSandbox();
      if (sb && Number.isFinite(step)) {
        const nextPrice = Math.max(0, roundTo(sb.simPrimaryPrice + step, 2));
        setGlobalPriceDelta(openDrawerFgId, nextPrice - sb.basePrimaryPrice);
      }
      return;
    }

    // Margin steppers (-1%, +1%) — applies globally immediately
    const mStepBtn = e.target.closest('[data-drawer-margin-step]');
    if (mStepBtn) {
      const step = Number(mStepBtn.dataset.drawerMarginStep);
      const sb = getCurrentDrawerSandbox();
      if (sb && sb.simCost > 0 && Number.isFinite(step)) {
        const curM = sb.simPrimaryMargin != null ? sb.simPrimaryMargin : 30;
        const nextM = Math.max(1, Math.min(95, roundTo(curM + step, 1)));
        const targetPrice = roundTo(priceForMargin(sb.simCost, nextM), 2);
        setGlobalPriceDelta(openDrawerFgId, targetPrice - sb.basePrimaryPrice);
      }
      return;
    }

    // Target margin preset chips (30%, 35%, 40%, 45%, 50%) — applies globally immediately
    const mChip = e.target.closest('[data-drawer-target-margin]');
    if (mChip) {
      const pct = Number(mChip.dataset.drawerTargetMargin);
      const sb = getCurrentDrawerSandbox();
      if (sb && sb.simCost > 0 && Number.isFinite(pct)) {
        const targetPrice = roundTo(priceForMargin(sb.simCost, pct), 2);
        setGlobalPriceDelta(openDrawerFgId, targetPrice - sb.basePrimaryPrice);
      }
      return;
    }

    // Batch Yield steppers — applies globally immediately
    const yStepBtn = e.target.closest('[data-drawer-yield-step]');
    if (yStepBtn) {
      const step = Number(yStepBtn.dataset.drawerYieldStep);
      const sb = getCurrentDrawerSandbox();
      if (sb && Number.isFinite(step)) {
        const next = Math.max(0.5, roundTo(sb.simYield + step, 2));
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          ps.batchYield = Math.abs(next - sb.baseYield) < 0.01 ? null : next;
        });
      }
      return;
    }

    // Batch Labor Hours steppers — applies globally immediately
    const lStepBtn = e.target.closest('[data-drawer-labor-step]');
    if (lStepBtn) {
      const [kind, stepStr] = lStepBtn.dataset.drawerLaborStep.split(':');
      const step = Number(stepStr);
      const sb = getCurrentDrawerSandbox();
      if (sb && Number.isFinite(step)) {
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          if (kind === 'bakery') {
            const next = Math.max(0, roundTo(sb.simBakeryHrsBatch + step, 2));
            ps.bakeryHrsBatch = Math.abs(next - sb.baseBakeryHrsBatch) < 0.005 ? null : next;
          } else if (kind === 'pkg') {
            const next = Math.max(0, roundTo(sb.simPkgHrsBatch + step, 2));
            ps.pkgHrsBatch = Math.abs(next - sb.basePkgHrsBatch) < 0.005 ? null : next;
          }
        });
      }
      return;
    }

    // Forecast Volume (Cases) steppers & reset
    const cStepBtn = e.target.closest('[data-drawer-cases-step]');
    if (cStepBtn) {
      const step = Number(cStepBtn.dataset.drawerCasesStep);
      const sb = getCurrentDrawerSandbox();
      if (sb && Number.isFinite(step)) {
        const next = Math.max(0, Math.round(sb.simCases + step));
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          ps.simCases = Math.abs(next - sb.baseCases) < 0.5 ? null : next;
        });
      }
      return;
    }
    if (e.target.closest('[data-drawer-cases-reset]')) {
      updateGlobalProductSim(openDrawerFgId, (ps) => {
        ps.simCases = null;
      });
      return;
    }
  });

  drawerBody.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('input[data-bom-line-cost]')) {
      e.preventDefault();
      e.target.blur();
    }
  });

  drawerBody.addEventListener('change', (e) => {
    if (openDrawerFgId == null) return;

    if (e.target.id === 'drawerNoteInput') {
      if (!requireEditUnlocked()) return;
      state.notes[openDrawerFgId] = e.target.value;
      commitSharedChange(true);
      return;
    }
    if (e.target.id === 'drawerMarginSlider') {
      const sb = getCurrentDrawerSandbox();
      const pct = Number(e.target.value);
      if (sb && sb.simCost > 0 && Number.isFinite(pct)) {
        const targetPrice = roundTo(priceForMargin(sb.simCost, pct), 2);
        setGlobalPriceDelta(openDrawerFgId, targetPrice - sb.basePrimaryPrice);
      }
      return;
    }
    if (e.target.id === 'drawerSimPriceInput') {
      const sb = getCurrentDrawerSandbox();
      const val = Number(e.target.value);
      if (sb && Number.isFinite(val) && val >= 0) {
        setGlobalPriceDelta(openDrawerFgId, val - sb.basePrimaryPrice);
      }
      return;
    }
    if (e.target.id === 'drawerSimMarginInput') {
      const sb = getCurrentDrawerSandbox();
      const val = Number(e.target.value);
      if (sb && sb.simCost > 0 && Number.isFinite(val)) {
        const clamped = Math.max(0, Math.min(95, val));
        const targetPrice = roundTo(priceForMargin(sb.simCost, clamped), 2);
        setGlobalPriceDelta(openDrawerFgId, targetPrice - sb.basePrimaryPrice);
      }
      return;
    }
    if (e.target.id === 'drawerYieldInput') {
      const sb = getCurrentDrawerSandbox();
      const val = Number(e.target.value);
      if (sb && Number.isFinite(val) && val > 0) {
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          ps.batchYield = Math.abs(val - sb.baseYield) < 0.01 ? null : roundTo(val, 2);
        });
      }
      return;
    }
    if (e.target.id === 'drawerBakeryHrsInput') {
      const sb = getCurrentDrawerSandbox();
      const val = Number(e.target.value);
      if (sb && Number.isFinite(val) && val >= 0) {
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          ps.bakeryHrsBatch = Math.abs(val - sb.baseBakeryHrsBatch) < 0.005 ? null : roundTo(val, 2);
        });
      }
      return;
    }
    if (e.target.id === 'drawerPkgHrsInput') {
      const sb = getCurrentDrawerSandbox();
      const val = Number(e.target.value);
      if (sb && Number.isFinite(val) && val >= 0) {
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          ps.pkgHrsBatch = Math.abs(val - sb.basePkgHrsBatch) < 0.005 ? null : roundTo(val, 2);
        });
      }
      return;
    }
    if (e.target.id === 'drawerSimCasesInput') {
      const sb = getCurrentDrawerSandbox();
      const val = Number(e.target.value);
      if (sb && Number.isFinite(val) && val >= 0) {
        updateGlobalProductSim(openDrawerFgId, (ps) => {
          ps.simCases = Math.abs(val - sb.baseCases) < 0.5 ? null : Math.round(val);
        });
      }
      return;
    }

    const bomLineInp = e.target.closest('input[data-bom-line-cost]');
    if (bomLineInp) {
      const nPath = bomLineInp.dataset.bomLineCost;
      const val = Number(bomLineInp.value);
      const sb = getCurrentDrawerSandbox();
      const node = findSandboxTreeNode(sb?.treeChildren, nPath);
      if (node && node.simQty > 0 && Number.isFinite(val) && val >= 0) {
        const newUnitCost = roundTo(val / node.simQty, 4);
        const backToBase = Math.abs(val - node.baseLineCost) < 0.005;
        if (node.property !== 'work_in_progress') {
          // Leaf RM / PKG / OH cost applies globally immediately across all recipes
          const wasSim = Object.prototype.hasOwnProperty.call(whatIfCosts, node.id);
          const orig = state.catalog.items[node.id]?.stdCost ?? node.baseUnitCost;
          if (backToBase || Math.abs(newUnitCost - orig) < 0.0005) delete whatIfCosts[node.id];
          else whatIfCosts[node.id] = newUnitCost;
          if (!wasSim && Object.prototype.hasOwnProperty.call(whatIfCosts, node.id)) {
            pendingScrollTopIds.add('leverInputList');
          }
          updateGlobalProductSim(openDrawerFgId, (ps) => {
            if (ps.lineOverrides?.[nPath]) {
              delete ps.lineOverrides[nPath].unitCost;
              if (!Object.keys(ps.lineOverrides[nPath]).length) delete ps.lineOverrides[nPath];
            }
          });
        } else {
          updateGlobalProductSim(openDrawerFgId, (ps) => {
            const ov = { ...(ps.lineOverrides[nPath] || {}) };
            if (backToBase || Math.abs(newUnitCost - node.baseUnitCost) < 0.0005) delete ov.unitCost;
            else ov.unitCost = newUnitCost;
            if (Object.keys(ov).length) ps.lineOverrides[nPath] = ov;
            else delete ps.lineOverrides[nPath];
          });
        }
      }
      return;
    }
  });

  drawerBody.addEventListener('input', (e) => {
    if (e.target.id === 'drawerMarginSlider' && openDrawerFgId != null) {
      const sb = getCurrentDrawerSandbox();
      const pct = Number(e.target.value);
      if (sb && sb.simCost > 0 && Number.isFinite(pct)) {
        const p = roundTo(priceForMargin(sb.simCost, pct), 2);
        const marginInp = document.getElementById('drawerSimMarginInput');
        if (marginInp) marginInp.value = pct.toFixed(1);
        const priceInp = document.getElementById('drawerSimPriceInput');
        if (priceInp) priceInp.value = p.toFixed(2);
      }
    }
  });

  // Cost Audit filters
  document.getElementById('auditWipFilter').addEventListener('click', (e) => {
    const b = e.target.closest('.fpill');
    if (!b) return;
    auditWipFilter = b.dataset.wfilter;
    document.querySelectorAll('#auditWipFilter .fpill').forEach((x) => x.classList.toggle('active', x === b));
    renderAuditTab();
  });
  document.getElementById('auditFgFilter').addEventListener('click', (e) => {
    const b = e.target.closest('.fpill');
    if (!b) return;
    auditFgFilter = b.dataset.ffilter;
    document.querySelectorAll('#auditFgFilter .fpill').forEach((x) => x.classList.toggle('active', x === b));
    renderAuditTab();
  });

  document.getElementById('btnResetWhatIf').addEventListener('click', resetAllSimulations);
  document.getElementById('btnTopbarSimReset')?.addEventListener('click', resetAllSimulations);
  document.getElementById('btnJumpWhatIf').addEventListener('click', () => {
    prefs.activeTab = 'profits';
    leversExpanded = true;
    saveLocalPrefs(prefs);
    renderAll();
  });

  // Where-Used events
  document.getElementById('whereUsedSearch').addEventListener('input', renderWhereUsedTab);
  document.getElementById('whereUsedFilter').addEventListener('click', (e) => {
    const b = e.target.closest('.fpill');
    if (!b) return;
    whereUsedFilter = b.dataset.wu;
    renderWhereUsedTab();
  });
  document.getElementById('panel-whereused').addEventListener('click', (e) => {
    const th = e.target.closest('th.sortable[data-wusort]');
    if (!th) return;
    const s = th.dataset.wusort;
    if (whereUsedSortBy === s) {
      whereUsedSortDir = whereUsedSortDir === 'desc' ? 'asc' : 'desc';
    } else {
      whereUsedSortBy = s;
      whereUsedSortDir = s === 'name' || s === 'category' ? 'asc' : 'desc';
    }
    renderWhereUsedTab();
  });

  // History events
  document.getElementById('btnHistPull').addEventListener('click', runLivePull);
  document.getElementById('fileImportSnapshot').addEventListener('change', (e) => {
    handleFileImport(e.target.files?.[0]);
    e.target.value = '';
  });
  document.getElementById('btnDownloadCatalog').addEventListener('click', () => {
    downloadTextFile(
      `fg-margins-backup-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(state, null, 2),
      'application/json;charset=utf-8'
    );
    toast('Exported full workbench backup JSON.', 'green');
  });
  document.getElementById('selCompareFrom').addEventListener('change', renderSnapshotComparison);
  document.getElementById('selCompareTo').addEventListener('change', renderSnapshotComparison);

  // Bridge Modal delegated events
  document.getElementById('bridgeModalBody').addEventListener('click', async (e) => {
    if (e.target.id === 'btnModalQuickRefresh') {
      document.getElementById('bridgeModal').hidden = true;
      runQuickRefresh();
    } else if (e.target.id === 'btnModalPullSales') {
      document.getElementById('bridgeModal').hidden = true;
      runSalesSync(false);
    } else if (e.target.id === 'btnModalBackfillSales') {
      document.getElementById('bridgeModal').hidden = true;
      runSalesSync(true);
    } else if (e.target.id === 'btnModalPullLive') {
      document.getElementById('bridgeModal').hidden = true;
      runLivePull();
    } else if (e.target.id === 'btnModalCheckSession') {
      try {
        const s = await bridge.checkSession();
        toast(s.loggedIn ? 'Signed in to Wherefour!' : 'Not signed in — open authenticgourmet.wherefour.com first.', s.loggedIn ? 'green' : 'red');
        openBridgeModal();
      } catch (err) {
        toast(err.message, 'red');
      }
    } else if (e.target.id === 'btnModalExportCsv') {
      exportMarginsCsv(model, 'all');
      toast('Exported All-Accounts Margins CSV.', 'green');
    } else if (e.target.id === 'btnModalExportProfitsCsv') {
      exportProfitsCsv(profitsModel, 'products');
      toast('Exported Product Profits CSV.', 'green');
    }
  });
  document.getElementById('bridgeModalBody').addEventListener('change', (e) => {
    if (e.target.id === 'fileModalImport') {
      handleFileImport(e.target.files?.[0]);
      e.target.value = '';
    } else if (e.target.id === 'fileModalSalesCsv') {
      handleSalesCsvImport(e.target.files?.[0]);
      e.target.value = '';
    }
  });

  // Sync Modal delegated events
  document.getElementById('syncModalBody').addEventListener('click', async (e) => {
    if (e.target.id === 'btnSaveSync') {
      const dbUrl = document.getElementById('inpSyncUrl').value;
      const boardId = document.getElementById('inpSyncBoard').value;
      const res = await syncManager.configure({ dbUrl, boardId, enabled: true });
      toast(res.ok ? 'Connected to Firebase sync!' : res.error || 'Sync failed', res.ok ? 'green' : 'red');
      openSyncModal();
    } else if (e.target.id === 'btnPushSyncNow') {
      if (!requireEditUnlocked()) return;
      const res = await syncManager.pushNow();
      toast(res.ok ? 'Pushed state to Firebase!' : res.error || 'Push failed', res.ok ? 'green' : 'red');
    } else if (e.target.id === 'btnCopyShareLink') {
      navigator.clipboard?.writeText(syncManager.getShareUrl());
      toast('Copied live mobile link!', 'green');
    } else if (e.target.id === 'btnSaveSettings') {
      if (!requireEditUnlocked()) return;
      state.settings.redThreshold = Number(document.getElementById('inpRedThresh').value) || 30;
      state.settings.yellowThreshold = Number(document.getElementById('inpGreenThresh').value) || 45;
      commitSharedChange(true);
      toast('Saved margin thresholds!', 'green');
    } else if (e.target.id === 'btnChangePin') {
      if (!requireEditUnlocked()) return;
      const p1 = (document.getElementById('inpNewPin')?.value || '').trim();
      const p2 = (document.getElementById('inpConfirmPin')?.value || '').trim();
      if (p1.length < 4) {
        toast('New PIN must be at least 4 characters.', 'red');
        return;
      }
      if (p1 !== p2) {
        toast('PINs do not match — please re-enter.', 'red');
        return;
      }
      state.settings.editPinHash = await hashPin(p1);
      delete state.settings.editPin;
      commitSharedChange(true);
      openSyncModal();
      toast('Private PIN updated & synced across devices!', 'green');
    }
  });
  document.getElementById('syncModalBody').addEventListener('change', (e) => {
    const chk = e.target.closest('input[data-vis-acct]');
    if (!chk) return;
    if (!requireEditUnlocked()) return;
    const aid = chk.dataset.visAcct;
    const set = getAdminOnlyAccountSet();
    if (chk.checked) set.delete(aid);
    else set.add(aid);
    state.settings.adminOnlyAccountIds = [...set];
    commitSharedChange(true);
    toast(chk.checked ? 'Shown in View Mode.' : 'Hidden from View Mode (Admin only).');
  });

  // PIN Form
  document.getElementById('pinForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const entered = document.getElementById('pinInput').value.trim();
    if (await verifyPin(entered)) {
      prefs.editUnlocked = true;
      saveLocalPrefs(prefs);
      document.getElementById('pinModal').hidden = true;
      recompute();
      renderAll();
      toast('Admin mode unlocked!', 'green');
    } else {
      document.getElementById('pinError').hidden = false;
    }
  });

  // Insights Pop-up Modal delegated events
  const insightsModal = document.getElementById('insightsModal');
  insightsModal?.addEventListener('click', (e) => {
    if (e.target === insightsModal) {
      insightsModal.hidden = true;
      return;
    }
    if (e.target.id === 'btnInsightsModalSwitch') {
      openInsightsModalMode = openInsightsModalMode === 'mix' ? 'leaders' : 'mix';
      renderInsightsModal();
      return;
    }
    const leaderBtn = e.target.closest('.leader-row[data-fg-id]');
    if (leaderBtn) {
      insightsModal.hidden = true;
      openDrawer(Number(leaderBtn.dataset.fgId));
    }
  });

  // Keep sticky Profits header pinned cleanly right under .topbar & size fixed Margins scroll window
  const appShell = document.querySelector('.app-shell');
  const topbarEl = document.querySelector('.topbar');
  const marginsDockEl = document.getElementById('marginsHeaderDock');
  const syncStickyMetrics = () => {
    if (appShell && topbarEl) {
      appShell.style.setProperty('--topbar-h', `${Math.round(topbarEl.getBoundingClientRect().height)}px`);
    }
    syncMarginsViewportHeight();
  };
  syncStickyMetrics();
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(syncStickyMetrics);
    if (topbarEl) ro.observe(topbarEl);
    if (marginsDockEl) ro.observe(marginsDockEl);
  }
  window.addEventListener('resize', syncStickyMetrics, { passive: true });
  document.getElementById('marginsScrollViewport')?.addEventListener('scroll', () => {
    hideCostPopover();
    hideMetricTip();
  }, { passive: true });
  const updateStickyShadow = () => {
    const sh = document.getElementById('profitsStickyHeader');
    if (sh) sh.classList.toggle('is-stuck', window.scrollY > 4);
  };
  window.addEventListener('scroll', updateStickyShadow, { passive: true });
  updateStickyShadow();

  // Escape closes drawer, tooltips, or open modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    hideMetricTip();
    hideCostPopover();
    document.querySelectorAll('.modal-backdrop').forEach((m) => { m.hidden = true; });
    if (openDrawerFgId != null) closeDrawer();
  });
}

init();
