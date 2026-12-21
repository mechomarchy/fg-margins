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
  buildBomTree,
  buildHistoryEntry,
  priceForMargin,
  marginPct,
  roundTo,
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
import { WherefourBridgeClient, exportMarginsCsv, downloadTextFile } from './bridge.js';

/* ---------- State & Runtime ---------- */

let state = null;      // Shared persisted state (catalog, accounts, accountPrices, accountCatalogs, ignoredIds, notes, settings, history, pushLogs)
let prefs = loadLocalPrefs();
let model = null;      // Derived computeModel(state.catalog, ...)
let whatIfCosts = {};  // Ephemeral simulation overrides: { [invId]: number }
let openDrawerFgId = null;
let selectedWhereUsedId = null;
let auditWipFilter = 'drifted';
let auditFgFilter = 'drifted';
let whereUsedFilter = 'all';
let drawerExpandedNodes = new Set();
let showInactiveRows = false;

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
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

function fmtSignedUsd(v, dec = 2) {
  if (v == null || !Number.isFinite(v)) return '—';
  const sign = v > 0 ? '+' : v < 0 ? '-' : '';
  return sign + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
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

function recompute() {
  // Strictly read-only toward Wherefour: allows ephemeral What-If preview overrides, never staged Wherefour writes
  model = computeModel(state.catalog, {
    whatIfCosts,
    stagedChanges: {},
    accounts: state.accounts,
    accountPrices: state.accountPrices,
    accountCatalogs: state.accountCatalogs,
    ignoredIds: state.ignoredIds,
    settings: state.settings,
  });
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
  if (!['margins', 'audit', 'whatif', 'whereused', 'history'].includes(prefs.activeTab)) {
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
    navigator.serviceWorker.register('./sw.js?v=4').catch(() => {});
  }
}

/* ---------- Render Master ---------- */

function renderAll() {
  renderTopBar();
  renderSimBanner();
  renderKpis();
  renderActiveTab();
  if (openDrawerFgId != null) renderDrawer(openDrawerFgId);
}

const ADMIN_ONLY_FILTERS = new Set(['stale', 'wodrift', 'redflag', 'unpriced', 'ignored']);

function renderTopBar() {
  const meta = document.getElementById('snapshotMeta');
  if (meta) {
    meta.textContent = `${fmtDateShort(state.catalog.generatedAt)} · ${model.kpis.totalFgs} FGs`;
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
    if (changed) saveLocalPrefs(prefs);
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

  // What-If badge
  const wiBadge = document.getElementById('whatIfTabBadge');
  const wiCount = Object.keys(whatIfCosts).length;
  if (wiBadge) {
    wiBadge.hidden = wiCount === 0;
    wiBadge.textContent = `${wiCount} ON`;
  }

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
  if (!dot || !lbl) return;
  if (connected) {
    dot.className = 'dot ' + (loggedIn === false ? 'dot-amber' : 'dot-green');
    lbl.textContent = loggedIn === false ? 'WF Sign-In' : 'WF Bridge';
  } else {
    dot.className = 'dot dot-muted';
    lbl.textContent = 'Wherefour';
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
  const editBtn = document.getElementById('btnJumpWhatIf');
  const topbar = document.querySelector('.topbar');
  const keys = Object.keys(whatIfCosts);
  if (!keys.length) {
    banner.hidden = true;
    topbar?.classList.remove('sim-active');
    return;
  }
  banner.hidden = false;
  topbar?.classList.add('sim-active');
  if (editBtn) editBtn.hidden = prefs.activeTab === 'whatif';
  const parts = keys.slice(0, 3).map((k) => {
    const it = state.catalog.items[Number(k)];
    return `${it?.name || '#' + k} ${fmtUsd(it?.stdCost, 2)} → ${fmtUsd(whatIfCosts[k], 2)}`;
  });
  if (keys.length > 3) parts.push(`+${keys.length - 3} more`);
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
  if (lblEl) {
    if (prefs.accountView === 'all') {
      lblEl.textContent = 'Avg Margin (All)';
    } else {
      const curAcc = state.accounts.find((a) => a.id === prefs.accountView);
      lblEl.textContent = `Avg Margin (${curAcc?.shortName || curAcc?.name || 'All'})`;
    }
  }
  document.getElementById('kpiAvgMargin').textContent = fmtPct(avgMargin, 1);
  document.getElementById('kpiAvgSub').textContent = `${priced.length} products · Avg Labor ${fmtPct(avgLabor, 0)}`;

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
  else if (prefs.activeTab === 'audit') renderAuditTab();
  else if (prefs.activeTab === 'whatif') renderWhatIfTab();
  else if (prefs.activeTab === 'whereused') renderWhereUsedTab();
  else if (prefs.activeTab === 'history') renderHistoryTab();
}

/* ==========================================================================
   TAB 1: MARGINS WORKBENCH (MULTI-ACCOUNT + INLINE PRICING)
   ========================================================================== */

function getAccountItemIdSet(accountId) {
  const set = new Set((state.accountCatalogs?.[accountId] || []).map(Number).filter(Number.isFinite));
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
   TAB: WHAT-IF SIMULATOR (READ-ONLY SANDBOX)
   ========================================================================== */

function renderWhatIfTab() {
  const renderLaborBox = (id, label, fallback) => {
    const orig = state.catalog.items[id]?.stdCost ?? fallback;
    const val = whatIfCosts[id] ?? orig;
    const diff = val - orig;
    const isOver = Math.abs(diff) >= 0.005;
    return `
      <div class="labor-box ${isOver ? 'overridden' : ''}">
        <div class="labor-head">
          <label>${label}</label>
          <span class="labor-now">now ${fmtUsd(orig)}/hr${isOver ? ` · <strong class="${diff > 0 ? 'sub-val up' : 'sub-val down'}" style="display:inline;margin:0">${fmtSignedUsd(diff)}</strong>` : ''}</span>
        </div>
        <div class="labor-row">
          <button type="button" class="btn-step" data-labor-step="${id}:-1" title="Subtract $1/hr">−$1</button>
          <input type="number" step="0.25" min="0" class="inline-input labor-in" value="${val.toFixed(2)}" data-sim-id="${id}" />
          <button type="button" class="btn-step" data-labor-step="${id}:1" title="Add $1/hr">+$1</button>
          <span class="muted">/hr</span>
        </div>
      </div>
    `;
  };

  document.getElementById('laborControls').innerHTML =
    renderLaborBox(LABOR_BAKERY_ID, 'Labor-Bakery', 23.4) +
    renderLaborBox(LABOR_PACKAGING_ID, 'Labor-Packaging', 21.0);

  const q = (document.getElementById('whatIfSearch')?.value || '').trim().toLowerCase();
  const rms = model.leafItems
    .filter((x) => x.property === 'raw_material' && x.usedInFgCount > 0)
    .filter((x) => !q || x.name.toLowerCase().includes(q) || x.sku.toLowerCase().includes(q) || x.category.toLowerCase().includes(q))
    .slice(0, 60);

  document.getElementById('rmSimList').innerHTML = rms.map((rm) => `
    <div class="rm-sim-row ${rm.isOverridden ? 'overridden' : ''}">
      <div class="rm-sim-meta">
        <div class="rm-sim-name" title="${esc(rm.name)}">${esc(rm.name)}</div>
        <div class="rm-sim-sub">Now ${fmtUsd(rm.stdCost, rm.stdCost < 0.1 ? 4 : 2)}/${esc(rm.uom)} · ${rm.usedInFgCount} FGs</div>
      </div>
      <input type="number" step="0.01" min="0" class="inline-input" value="${rm.simCost.toFixed(rm.stdCost < 0.1 ? 4 : 2)}" data-sim-id="${rm.id}" />
    </div>
  `).join('');

  const impacted = model.fgRows
    .filter((f) => !f.isIgnored && !isInactiveDraftFg(f) && f.bomId && Math.abs(f.whatIfDelta) >= 0.005)
    .sort((a, b) => Math.abs(b.whatIfDelta) - Math.abs(a.whatIfDelta));

  const sumLine = document.getElementById('simSummaryLine');
  const tbody = document.getElementById('whatIfImpactTbody');

  if (!impacted.length) {
    sumLine.textContent = 'No simulated overrides active yet.';
    tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:24px;">Adjust Labor rates or any Raw Material cost above to preview live BOM cascades across all active Finished Goods.</td></tr>';
    return;
  }

  const droppedUnder30 = impacted.filter((f) => f.basePrice > 0 && f.marginTrue >= state.settings.redThreshold && f.marginEffective < state.settings.redThreshold).length;
  sumLine.textContent = `${impacted.length} FGs impacted · ${droppedUnder30} newly pushed under ${state.settings.redThreshold}% margin`;

  tbody.innerHTML = impacted.map((f) => {
    const refPrice = f.effectivePrice;
    const baseMargin = marginPct(refPrice, f.cascadedUnit);
    const simMargin = marginPct(refPrice, f.whatIfUnit);
    const holdPrice = baseMargin != null && baseMargin > 0 ? priceForMargin(f.whatIfUnit, baseMargin) : null;
    const mShift = baseMargin != null && simMargin != null ? simMargin - baseMargin : null;
    return `
      <tr class="clickable" data-fg-id="${f.id}">
        <td><strong>${esc(f.name)}</strong> ${f.sku ? `<span class="sku-tag">${esc(f.sku)}</span>` : ''}</td>
        <td class="num">${refPrice > 0 ? fmtUsd(refPrice) : '—'}</td>
        <td class="num">${fmtUsd(f.cascadedUnit)}</td>
        <td class="num"><strong>${fmtUsd(f.whatIfUnit)}</strong></td>
        <td class="num"><span class="${f.whatIfDelta > 0 ? 'sub-val up' : 'sub-val down'}">${fmtSignedUsd(f.whatIfDelta)}</span></td>
        <td class="num">${simMargin != null ? `${fmtPct(baseMargin)} → <strong>${fmtPct(simMargin)}</strong> (${mShift >= 0 ? '+' : ''}${mShift.toFixed(1)}pt)` : '—'}</td>
        <td class="num">${holdPrice != null ? fmtUsd(holdPrice) : '—'}</td>
      </tr>
    `;
  }).join('');
}

/* ==========================================================================
   TAB 3: WHERE-USED EXPLORER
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

  list.sort((a, b) => b.fgCount - a.fgCount || a.name.localeCompare(b.name));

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
  document.getElementById('drawerBackdrop').hidden = true;
  const drawer = document.getElementById('inspectorDrawer');
  drawer.classList.remove('open');
  drawer.setAttribute('aria-hidden', 'true');
  renderActiveTab();
}

function renderBomTreeNodes(nodes, nested = false) {
  return nodes.map((n) => {
    const expandable = n.children && n.children.length > 0;
    const isExpanded = drawerExpandedNodes.has(n.id);
    const badgeCls = n.property === 'work_in_progress' ? 'bb-wip' :
                     n.property === 'overhead' ? 'bb-oh' :
                     n.property === 'finished_good' ? 'bb-fg' :
                     (n.category || '').toLowerCase() === 'packaging' ? 'bb-pkg' : 'bb-rm';
    const badgeLbl = n.property === 'work_in_progress' ? 'WIP' :
                     n.property === 'overhead' ? 'OH' :
                     n.property === 'finished_good' ? 'FG' :
                     (n.category || '').toLowerCase() === 'packaging' ? 'PKG' : 'RM';
    return `
      <div class="bom-node ${nested ? 'nested' : ''}">
        <div class="bom-node-row">
          <div class="bom-node-left">
            ${expandable ? `<button type="button" class="bom-toggle" data-toggle-bom-node="${n.id}">${isExpanded ? '−' : '+'}</button>` : '<span style="width:20px;display:inline-block"></span>'}
            <span class="bom-badge ${badgeCls}">${badgeLbl}</span>
            <div style="min-width:0">
              <div style="font-weight:700;font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(n.name)}">${esc(n.name)}</div>
              <div style="font-size:11px;color:var(--fg-muted)">
                ${n.pullQtyPerRootUnit.toFixed(3)} ${esc(n.pullUom)}/unit @ ${fmtUsd(n.whatIfUnit, n.whatIfUnit < 0.1 ? 4 : 2)}
                ${prefs.editUnlocked && n.isStaleWip ? `<span style="color:var(--amber);font-weight:700"> · WIP stored ${fmtUsd(n.storedStd, 4)}</span>` : ''}
                ${prefs.editUnlocked && n.retired ? `<span style="color:var(--red);font-weight:700"> · RETIRED</span>` : ''}
              </div>
            </div>
          </div>
          <div class="num" style="font-weight:800;font-size:12.5px;white-space:nowrap">${fmtUsd(n.lineCostWhatIfPerRoot)}</div>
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

  document.getElementById('drawerEyebrow').textContent = `Finished Good · SKU ${f.sku || '—'} · Unit: ${f.uom}`;
  document.getElementById('drawerTitle').textContent = f.name;

  const cost = f.whatIfUnit;
  const c = f.components;
  const costShare = (v) => (cost > 0 ? `<span class="stat-pct">(${((v / cost) * 100).toFixed(1)}%)</span>` : '');
  const woDiffTag = (f.wavgCost != null && cost > 0)
    ? (() => {
        const dp = ((f.wavgCost - cost) / cost) * 100;
        const cls = dp > 5 ? 'pct-up' : dp < -5 ? 'pct-down' : '';
        return `<span class="stat-pct ${cls}">(${dp >= 0 ? '+' : ''}${dp.toFixed(1)}%)</span>`;
      })()
    : '';
  const sliderInit = f.marginEffective != null ? Math.max(15, Math.min(75, Math.round(f.marginEffective))) : 45;
  const sliderPrice = priceForMargin(cost, sliderInit);
  const tree = f.bomId ? buildBomTree(state.catalog, model, f.id) : null;
  const noteVal = state.notes?.[f.id] || '';
  const disabledAttr = prefs.editUnlocked ? '' : 'disabled';

  const body = document.getElementById('drawerBody');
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

    <!-- Section 1: Customer / Account Prices & Individual Margins -->
    <div class="drawer-card">
      <h4>
        <span>Customer Prices &amp; Individual Margins</span>
        <span style="font-weight:700;color:var(--fg-primary);text-transform:none">Shared Std Cost: ${fmtUsd(cost)}</span>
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
          ${f.accountEntries.filter((ae) => isAccountVisibleInCurrentMode(ae.accountId)).map((ae) => `
            <tr>
              <td>
                <span class="acct-badge">
                  <span class="acct-dot" style="background:${esc(ae.color)}"></span>
                  ${esc(ae.accountName)}
                </span>
                ${ae.isDefault ? '' : `<span class="sub-val">${fmtSignedUsd(ae.vsDefault)} vs USF</span>`}
              </td>
              <td class="ctr">
                <strong class="num">${ae.price > 0 ? fmtUsd(ae.price) : '—'}</strong>
              </td>
              <td class="ctr"><strong>${ae.profit != null ? fmtSignedUsd(ae.profit) : '—'}</strong></td>
              <td class="ctr"><span class="margin-pill mp-${ae.band}">${fmtPct(ae.margin)}</span></td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      ${prefs.editUnlocked && f.tierOverrides.length ? `
        <div class="sub-val" style="margin-top:7px;white-space:normal;line-height:1.45">
          Wherefour Price Tiers: ${f.tierOverrides.map((t) => `${esc(t.tierName)} (${esc(t.text)})`).join(' · ')}
        </div>` : ''}

      ${cost > 0 ? `
        <div class="slider-row">
          <span style="font-size:12px;font-weight:700;white-space:nowrap">What-If Margin:</span>
          <input type="range" id="drawerMarginSlider" min="15" max="75" step="1" value="${sliderInit}" />
          <strong class="num" id="drawerSliderOut" style="min-width:118px;text-align:right">${sliderInit}% &rarr; ${fmtUsd(sliderPrice)}</strong>
        </div>` : ''}
    </div>

    <!-- Section 2: Cost Composition & Actual WO Comparison -->
    <div class="drawer-card">
      <h4>
        <span>Cost Breakdown (Per ${esc(f.uom)})</span>
        <span>${f.yieldQty ? `Batch Yield: ${f.yieldQty} ${esc(f.resultUom)}` : 'No Active BOM'}</span>
      </h4>
      <div class="stat-row">
        <div class="stat-mini"><span>Ingredients</span><strong>${fmtUsd(c.ingredients)}${costShare(c.ingredients)}</strong></div>
        <div class="stat-mini"><span>Packaging</span><strong>${fmtUsd(c.packaging)}${costShare(c.packaging)}</strong></div>
        <div class="stat-mini"><span>Bakery Labor (${f.laborBakeryHrs.toFixed(2)}h)</span><strong>${fmtUsd(c.laborBakery)}${costShare(c.laborBakery)}</strong></div>
        <div class="stat-mini"><span>Pkg Labor (${f.laborPackagingHrs.toFixed(2)}h)</span><strong>${fmtUsd(c.laborPackaging)}${costShare(c.laborPackaging)}</strong></div>
      </div>
      ${prefs.editUnlocked ? `
        <div class="stat-row" style="margin-top:8px">
          <div class="stat-mini"><span>Stored WF Cost</span><strong>${fmtUsd(f.storedStd)}</strong></div>
          <div class="stat-mini"><span>WF 1-Lvl BOM</span><strong>${fmtUsd(f.wf1LvlUnit)}</strong></div>
          <div class="stat-mini"><span>True Cascaded</span><strong style="color:var(--accent)">${fmtUsd(f.cascadedUnit)}</strong></div>
          <div class="stat-mini"><span>Actual WO Avg</span><strong>${f.wavgCost != null ? fmtUsd(f.wavgCost) + woDiffTag : '—'}</strong></div>
        </div>` : ''}
    </div>

    <!-- Section 3: Multi-Level BOM Explorer -->
    ${tree && tree.children.length ? `
      <div class="drawer-card">
        <h4>
          <span>Multi-Level Formula Tree (Click + to Expand WIPs)</span>
          <span>${tree.children.length} Pulls</span>
        </h4>
        <div class="bom-tree-list">
          ${renderBomTreeNodes(tree.children, false)}
        </div>
      </div>` : ''}

    <!-- Section 4: Margin Sparkline & Persistent Notes -->
    <div class="drawer-card">
      <h4><span>Margin Trend &amp; Notes</span></h4>
      <div style="margin-bottom:10px">${buildSparklineSvg(f.id)}</div>
      <textarea id="drawerNoteInput" class="note-textarea" placeholder="Add pricing notes (e.g., customer contract lock, seasonal item, effective date)…" ${disabledAttr}>${esc(noteVal)}</textarea>
    </div>
  `;
}

/* ==========================================================================
   MODALS: BRIDGE, SYNC, PIN (STRICTLY READ-ONLY TOWARD WHEREFOUR)
   ========================================================================== */

function openBridgeModal() {
  const body = document.getElementById('bridgeModalBody');
  const statusBadge = bridge.connected
    ? `<span class="flag-pill fp-green">Connected (v${esc(bridge.extensionVersion)})</span>`
    : `<span class="flag-pill fp-amber">Not Detected on This Browser</span>`;

  body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
      <strong>Companion Chromium Extension (Read-Only)</strong>
      ${statusBadge}
    </div>
    <p class="muted" style="margin-top:0">
      Pulls live inventory prices, standard costs, formulas, Price Tiers, and new Customer Orders from your logged-in Wherefour tab.
      <strong>Read-only:</strong> this tool never writes to or modifies Wherefour.
    </p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">
      <button type="button" class="btn-primary" id="btnModalQuickRefresh" ${bridge.connected ? '' : 'disabled'}>&#9889; Quick Sync (~10s · Prices, Costs, Tiers &amp; Orders)</button>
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
      <button type="button" class="btn-outline" id="btnModalExportCsv">Export All-Accounts Margins CSV</button>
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

function openPinModal() {
  document.getElementById('pinInput').value = '';
  document.getElementById('pinError').hidden = true;
  document.getElementById('pinModal').hidden = false;
  setTimeout(() => document.getElementById('pinInput').focus(), 40);
}

/* ==========================================================================
   ACTIONS: LIVE READ-ONLY PULL & IMPORT
   ========================================================================== */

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
    handleBridgeProgress({ current: 2, total: 100, message: 'Quick Sync: refreshing prices, standard costs, Price Tiers & new orders…' });
    const raw = await bridge.quickRefresh(existingIds, state.catalog.lastOrderId || null);
    const merged = mergeQuickRefresh(state.catalog, raw);
    applyCatalogUpdate(merged, 'Quick Sync from Wherefour', raw.recent_order_items || []);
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
    const raw = await bridge.pullSnapshot(state.catalog.lastOrderId || null);
    applyImportedSnapshot(raw, 'Live Wherefour Full Pull');
    toast('Full Wherefour pull imported & recalculated!', 'green');
  } catch (err) {
    toast('Pull failed: ' + err.message, 'red');
  } finally {
    handleBridgeProgress({ done: true });
  }
}

function applyCatalogUpdate(newCatalog, label, recentOrderItems = []) {
  const prevLastOrd = Number(state.catalog?.lastOrderId) || 0;
  const nextLastOrd = Number(newCatalog.lastOrderId) || 0;
  newCatalog.lastOrderId = Math.max(prevLastOrd, nextLastOrd) || null;
  state.catalog = newCatalog;

  // Auto-sync all Wherefour Price Tiers, Customer tier attachments & incremental Customer Orders
  const synced = syncAccountsFromWherefourTiers(
    newCatalog,
    state.accounts,
    state.accountPrices,
    state.accountCatalogs,
    recentOrderItems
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
  applyCatalogUpdate(normalizeCatalog(raw), label, raw?.recent_order_items || []);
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
      saveLocalPrefs(prefs);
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
    renderAll();
  });

  // Account bar clicks
  document.getElementById('accountPills').addEventListener('click', (e) => {
    const btn = e.target.closest('.acct-pill');
    if (!btn) return;
    prefs.accountView = btn.dataset.acct;
    saveLocalPrefs(prefs);
    renderKpis();
    renderMarginsTab();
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
      const nid = Number(bomTog.dataset.toggleBomNode);
      if (drawerExpandedNodes.has(nid)) drawerExpandedNodes.delete(nid);
      else drawerExpandedNodes.add(nid);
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

  // Drawer interactions
  document.getElementById('btnCloseDrawer').addEventListener('click', closeDrawer);
  document.getElementById('drawerBackdrop').addEventListener('click', closeDrawer);
  document.getElementById('drawerBody').addEventListener('change', (e) => {
    if (e.target.id === 'drawerNoteInput' && openDrawerFgId != null) {
      if (!requireEditUnlocked()) return;
      state.notes[openDrawerFgId] = e.target.value;
      commitSharedChange(true);
    }
  });
  document.getElementById('drawerBody').addEventListener('input', (e) => {
    if (e.target.id === 'drawerMarginSlider' && openDrawerFgId != null) {
      const f = model.fgRows.find((x) => x.id === openDrawerFgId);
      const pct = Number(e.target.value);
      const p = priceForMargin(f.whatIfUnit, pct);
      document.getElementById('drawerSliderOut').textContent = `${pct}% → ${fmtUsd(p)}`;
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

  // What-If Simulator events (read-only preview only — zero Wherefour writes)
  document.getElementById('panel-whatif').addEventListener('change', (e) => {
    const inp = e.target.closest('input[data-sim-id]');
    if (!inp) return;
    const id = Number(inp.dataset.simId);
    const val = Number(inp.value);
    const orig = state.catalog.items[id]?.stdCost ?? 0;
    if (!Number.isFinite(val) || Math.abs(val - orig) < 0.0001) {
      delete whatIfCosts[id];
    } else {
      whatIfCosts[id] = val;
    }
    recompute();
    renderAll();
  });
  document.getElementById('whatIfSearch').addEventListener('input', renderWhatIfTab);
  document.getElementById('panel-whatif').addEventListener('click', (e) => {
    const stepBtn = e.target.closest('[data-labor-step]');
    if (!stepBtn) return;
    const [idStr, deltaStr] = stepBtn.dataset.laborStep.split(':');
    const id = Number(idStr);
    const delta = Number(deltaStr);
    const orig = state.catalog.items[id]?.stdCost ?? 0;
    const cur = whatIfCosts[id] ?? orig;
    const next = Math.max(0, roundTo(cur + delta, 2));
    if (Math.abs(next - orig) < 0.005) {
      delete whatIfCosts[id];
    } else {
      whatIfCosts[id] = next;
    }
    recompute();
    renderAll();
  });

  const resetWhatIf = () => {
    whatIfCosts = {};
    recompute();
    renderAll();
    toast('What-If simulation reset.');
  };
  document.getElementById('btnSimResetAll').addEventListener('click', resetWhatIf);
  document.getElementById('btnResetWhatIf').addEventListener('click', resetWhatIf);
  document.getElementById('btnJumpWhatIf').addEventListener('click', () => {
    prefs.activeTab = 'whatif';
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
    }
  });
  document.getElementById('bridgeModalBody').addEventListener('change', (e) => {
    if (e.target.id === 'fileModalImport') {
      handleFileImport(e.target.files?.[0]);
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
      renderAll();
      toast('Admin mode unlocked!', 'green');
    } else {
      document.getElementById('pinError').hidden = false;
    }
  });

  // Escape closes drawer or open modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.modal-backdrop').forEach((m) => { m.hidden = true; });
    if (openDrawerFgId != null) closeDrawer();
  });
}

init();
