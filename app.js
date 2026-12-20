/* ==========================================================================
   FINISHED GOODS MARGINS & COST WORKBENCH — MAIN CONTROLLER
   Authentic Gourmet BakeShop · Omarchy White PWA
   ========================================================================== */

import {
  DEFAULT_ACCOUNT_ID,
  DEFAULT_ACCOUNTS,
  DEFAULT_SETTINGS,
  LABOR_BAKERY_ID,
  LABOR_PACKAGING_ID,
  normalizeCatalog,
  extractSeedAccountPrices,
  computeModel,
  resolveFgForAccount,
  buildBomTree,
  buildPushPlan,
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
import { WherefourBridgeClient, exportMarginsCsv, exportPushPlanJson, downloadTextFile } from './bridge.js';

/* ---------- State & Runtime ---------- */

let state = null;      // Shared persisted state (catalog, accounts, accountPrices, stagedChanges, notes, settings, history, pushLogs)
let prefs = loadLocalPrefs();
let model = null;      // Derived computeModel(state.catalog, ...)
let whatIfCosts = {};  // Ephemeral simulation overrides: { [invId]: number }
let openDrawerFgId = null;
let selectedWhereUsedId = null;
let auditWipFilter = 'drifted';
let auditFgFilter = 'drifted';
let whereUsedFilter = 'all';
let drawerExpandedNodes = new Set();
let floorPreviewRows = [];

const syncManager = new MarginsSyncManager({
  onRemoteState: handleRemoteState,
  onStatusChange: renderSyncPill,
  getLocalSharedState: () => (prefs.editUnlocked && state ? state : null),
});

const bridge = new WherefourBridgeClient({
  onConnectionChange: renderBridgePill,
  onProgress: handleBridgeProgress,
});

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
  model = computeModel(state.catalog, {
    whatIfCosts,
    stagedChanges: state.stagedChanges,
    accounts: state.accounts,
    accountPrices: state.accountPrices,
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

function handleRemoteState(remote) {
  if (!remote || !remote.catalog) return;
  state = {
    version: 1,
    catalog: normalizeCatalog(remote.catalog),
    accounts: Array.isArray(remote.accounts) && remote.accounts.length ? remote.accounts : structuredClone(DEFAULT_ACCOUNTS),
    accountPrices: remote.accountPrices || {},
    stagedChanges: remote.stagedChanges || {},
    notes: remote.notes || {},
    settings: { ...DEFAULT_SETTINGS, ...(remote.settings || {}) },
    history: Array.isArray(remote.history) ? remote.history : [],
    pushLogs: Array.isArray(remote.pushLogs) ? remote.pushLogs : [],
  };
  saveLocalState(state);
  recompute();
  renderAll();
}

/* ---------- Bootstrap ---------- */

async function init() {
  syncManager.applyParamsFromUrl();
  const cached = loadLocalState();
  if (cached && Object.keys(cached.catalog.items).length > 0) {
    state = cached;
  } else {
    const localSeed = await fetchLocalSeedIfPresent();
    state = localSeed ? createInitialStateFromSeed(localSeed) : createEmptyState();
    if (localSeed) saveLocalState(state);
  }

  recompute();
  bindEvents();
  renderAll();

  // Connect Firebase live sync (read-only pull first!)
  syncManager.connect();

  // Detect Companion Chromium Extension
  bridge.ping();
  setTimeout(() => bridge.ping(), 600);

  // Register offline PWA service worker (skip on localhost dev if desired, safe either way)
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js?v=1').catch(() => {});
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

function renderTopBar() {
  const meta = document.getElementById('snapshotMeta');
  if (meta) {
    meta.textContent = `${fmtDateShort(state.catalog.generatedAt)} · ${model.kpis.totalFgs} FGs`;
  }

  // Tabs active state
  document.querySelectorAll('#navTabs .nav-tab').forEach((btn) => {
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
  wiBadge.hidden = wiCount === 0;
  wiBadge.textContent = `${wiCount} ON`;

  // Queue button
  const plan = buildPushPlan(state.catalog, model, state.stagedChanges, state.settings);
  const qBtn = document.getElementById('btnOpenQueue');
  const qLbl = document.getElementById('queueBtnLabel');
  qBtn.hidden = plan.allSteps.length === 0;
  qLbl.textContent = `${plan.allSteps.length} Staged ↗`;

  // Lock button
  const lockBtn = document.getElementById('btnLock');
  const lockLbl = document.getElementById('lockLabel');
  lockBtn.classList.toggle('unlocked', prefs.editUnlocked);
  lockLbl.textContent = prefs.editUnlocked ? 'Editing' : 'View';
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
  const keys = Object.keys(whatIfCosts);
  if (!keys.length) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  const parts = keys.slice(0, 4).map((k) => {
    const it = state.catalog.items[Number(k)];
    return `${it?.name || '#' + k}: ${fmtUsd(it?.stdCost, 2)} → ${fmtUsd(whatIfCosts[k], 2)}`;
  });
  if (keys.length > 4) parts.push(`+${keys.length - 4} more`);
  text.textContent = parts.join('  ·  ');
}

function renderKpis() {
  const k = model.kpis;
  document.getElementById('kpiAvgMargin').textContent = fmtPct(k.avgMargin, 1);
  document.getElementById('kpiAvgSub').textContent = `${k.pricedFgs} priced · Avg Labor ${fmtPct(k.avgLaborPct, 0)}`;

  document.getElementById('kpiLowCount').textContent = String(k.lowCount);
  document.getElementById('kpiLowSub').textContent = k.negativeCount > 0
    ? `${k.negativeCount} selling BELOW cost!`
    : `0 below cost · ${k.missingPriceCount} unpriced`;

  document.getElementById('kpiWatchCount').textContent = String(k.watchCount);
  document.getElementById('kpiHealthyCount').textContent = String(k.healthyCount);
  document.getElementById('kpiHealthySub').textContent = `On-hand value ${fmtUsd(k.totalOnHandValue, 0)}`;

  const stale = k.staleWipCleanCount + k.staleFgCleanCount;
  document.getElementById('kpiStaleCount').textContent = String(stale);
  document.getElementById('kpiStaleSub').textContent = stale === 0
    ? 'All clean WIPs & FGs synced!'
    : `${k.staleWipCleanCount} WIP + ${k.staleFgCleanCount} FG · ${k.redFlagFgCount} red flags`;

  document.getElementById('kpiAccountCount').textContent = String(k.customAccountPriceCount);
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

function renderAccountBar() {
  const wrap = document.getElementById('accountPills');
  const customOnlyWrap = document.getElementById('customOnlyWrap');
  const chkCustomOnly = document.getElementById('chkCustomOnly');

  // Count custom prices per account
  const counts = {};
  for (const fg of model.fgRows) {
    for (const ca of fg.customAccounts) {
      counts[ca.accountId] = (counts[ca.accountId] || 0) + 1;
    }
  }

  const pills = [];
  const defAcc = model.defaultAccount;
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === defAcc.id ? 'active' : ''}" data-acct="${esc(defAcc.id)}">
      <span class="acct-dot" style="background:${esc(defAcc.color)}"></span>
      <span>${esc(defAcc.name)} (Default)</span>
    </button>
  `);
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === 'all' ? 'active' : ''}" data-acct="all" title="Show each customer-specific price as its own margin row">
      <span>All Accounts</span>
      <span class="acct-cnt">${model.accountMarginRows.length}</span>
    </button>
  `);

  for (const acc of state.accounts) {
    if (acc.isDefault) continue;
    const cnt = counts[acc.id] || 0;
    pills.push(`
      <button type="button" class="acct-pill ${prefs.accountView === acc.id ? 'active' : ''}" data-acct="${esc(acc.id)}">
        <span class="acct-dot" style="background:${esc(acc.color || '#334155')}"></span>
        <span>${esc(acc.shortName || acc.name)}</span>
        ${cnt > 0 ? `<span class="acct-cnt">${cnt}</span>` : ''}
      </button>
    `);
  }

  wrap.innerHTML = pills.join('');
  const isSpecificNonDefault = prefs.accountView !== defAcc.id && prefs.accountView !== 'all';
  customOnlyWrap.hidden = !isSpecificNonDefault;
  chkCustomOnly.checked = Boolean(prefs.customOnlyForAccount);

  // Table headers
  const thAcct = document.getElementById('thAccount');
  const thPrice = document.getElementById('thPrice');
  thAcct.hidden = prefs.accountView !== 'all';
  if (prefs.accountView === 'all') {
    thPrice.textContent = 'Selling Price';
  } else if (prefs.accountView === defAcc.id) {
    thPrice.textContent = 'Price (USF)';
  } else {
    const curAcc = state.accounts.find((a) => a.id === prefs.accountView);
    thPrice.textContent = `Price (${curAcc?.shortName || 'Acct'})`;
  }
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
  const title = `Ing: ${fmtUsd(c.ingredients)} (${ing.toFixed(0)}%) | Pkg: ${fmtUsd(c.packaging)} (${pkg.toFixed(0)}%) | Bakery Labor: ${fmtUsd(c.laborBakery)} (${lb.toFixed(0)}%) | Pkg Labor: ${fmtUsd(c.laborPackaging)} (${lp.toFixed(0)}%)`;
  return `
    <div class="mix-cell" title="${esc(title)}">
      <div class="mix-bar">
        <div class="mix-seg mix-ing" style="width:${ing.toFixed(1)}%"></div>
        <div class="mix-seg mix-pkg" style="width:${pkg.toFixed(1)}%"></div>
        <div class="mix-seg mix-lb" style="width:${lb.toFixed(1)}%"></div>
        <div class="mix-seg mix-lp" style="width:${lp.toFixed(1)}%"></div>
        <div class="mix-seg mix-oh" style="width:${oh.toFixed(1)}%"></div>
      </div>
      <span class="labor-lbl">${fg.laborPctCost != null ? Math.round(fg.laborPctCost) + '%' : '—'}</span>
    </div>
  `;
}

function renderMarginsTab() {
  renderAccountBar();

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

  // Build normalized row list for current account view
  let rows = [];
  if (isAllMode) {
    rows = model.accountMarginRows.map((ar) => ({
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
    for (const fg of model.fgRows) {
      const res = resolveFgForAccount(fg, activeAcc.id, state.settings);
      if (!activeAcc.isDefault && prefs.customOnlyForAccount && !res.isCustom) continue;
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
  const mf = prefs.marginFilter;
  if (mf === 'negative') rows = rows.filter((r) => r.margin != null && r.margin < 0);
  else if (mf === 'low') rows = rows.filter((r) => r.margin != null && r.margin < state.settings.redThreshold);
  else if (mf === 'watch') rows = rows.filter((r) => r.margin != null && r.margin >= state.settings.redThreshold && r.margin < state.settings.yellowThreshold);
  else if (mf === 'healthy') rows = rows.filter((r) => r.margin != null && r.margin >= state.settings.yellowThreshold);
  else if (mf === 'multi') rows = rows.filter((r) => r.fg.customAccounts.length > 0);
  else if (mf === 'stale') rows = rows.filter((r) => r.fg.isStale);
  else if (mf === 'wodrift') rows = rows.filter((r) => r.fg.woDiffPct != null && Math.abs(r.fg.woDiffPct) >= 15);
  else if (mf === 'redflag') rows = rows.filter((r) => r.fg.bucket === 'RED_FLAG_REVIEW_FG' || r.fg.flags.includes('NO_LABOR'));
  else if (mf === 'unpriced') rows = rows.filter((r) => !(r.price > 0));
  else if (mf === 'staged') rows = rows.filter((r) => r.fg.isStaged);

  // Sort
  const dir = prefs.sortDir === 'desc' ? -1 : 1;
  rows.sort((a, b) => {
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
      case 'onhand':
        va = a.fg.onHand || 0; vb = b.fg.onHand || 0; break;
      case 'margin':
      default:
        va = a.margin ?? (dir === 1 ? 9999 : -9999);
        vb = b.margin ?? (dir === 1 ? 9999 : -9999);
        break;
    }
    return (va - vb) * dir;
  });

  document.getElementById('marginsCountNote').textContent =
    `Showing ${rows.length} ${isAllMode ? 'account-margin lines' : 'finished goods'}` +
    (prefs.editUnlocked ? ' · Edit mode active (click any Price or Target % to edit)' : ' · View mode (click Lock to edit)');

  const tbody = document.getElementById('marginsTbody');
  if (Object.keys(state.catalog.items).length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="${isAllMode ? 9 : 8}" style="text-align:center;padding:34px 18px;">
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
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="${isAllMode ? 9 : 8}" class="muted" style="text-align:center;padding:28px;">No finished goods match your current filters.</td></tr>`;
    return;
  }

  const html = rows.map((r) => {
    const f = r.fg;
    const isStagedPrice = r.isDefaultAccount && f.stagedPrice != null;
    const trClass = [
      'clickable',
      f.isStaged ? 'row-staged' : '',
      r.band === 'negative' ? 'row-negative' : '',
      openDrawerFgId === f.id ? 'row-selected' : '',
    ].filter(Boolean).join(' ');

    // Badges on product name
    const badges = [];
    if (f.sku) badges.push(`<span class="sku-tag">${esc(f.sku)}</span>`);
    if (f.bucket === 'RED_FLAG_REVIEW_FG') badges.push(`<span class="flag-pill fp-red" title="${esc(f.flags.join(', '))}">BOM Flag</span>`);
    else if (f.bucket === 'NO_ACTIVE_BOM_FG') badges.push(`<span class="flag-pill fp-gray">No BOM</span>`);
    else if (f.flags.includes('NO_LABOR')) badges.push(`<span class="flag-pill fp-amber">0 Labor</span>`);
    if (f.hasHigherNonDefaultPrice && r.isDefaultAccount) {
      badges.push(`<span class="flag-pill fp-indigo" title="${esc(f.highestPriceEntry.accountName)} pays ${fmtUsd(f.highestPriceEntry.price)} vs USF ${fmtUsd(f.effectivePrice)}">Higher Acct</span>`);
    }

    // Inline mini-chips for OTHER custom account margins when viewing US Foods default
    let acctChips = '';
    if (prefs.accountView === defId && f.customAccounts.length > 0) {
      acctChips = `<div class="acct-chip-row">${f.customAccounts.map((ca) =>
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

    // Cost subtitle
    let costSub = '';
    if (model.hasWhatIf && Math.abs(f.whatIfDelta) >= 0.005) {
      costSub = `<span class="sub-val amber">sim ${fmtSignedUsd(f.whatIfDelta)}</span>`;
    } else if (f.isStale) {
      const cls = f.deltaVsStored > 0 ? 'up' : 'down';
      costSub = `<span class="sub-val ${cls}">WF ${fmtUsd(f.storedStd)} (${fmtSignedUsd(f.deltaVsStored)})</span>`;
    } else if (f.woDiffPct != null && Math.abs(f.woDiffPct) >= 15) {
      costSub = `<span class="sub-val amber">WO avg ${fmtUsd(f.wavgCost)}</span>`;
    }

    // Margin delta subtitle
    let marginSub = '';
    if (isStagedPrice && f.marginTrue != null && r.margin != null) {
      const diff = r.margin - f.marginTrue;
      marginSub = `<span class="sub-val indigo">${diff >= 0 ? '+' : ''}${diff.toFixed(1)}pt</span>`;
    } else if (r.isDefaultAccount && f.isStale && f.marginDrift != null && Math.abs(f.marginDrift) >= 0.2) {
      const cls = f.marginDrift < 0 ? 'up' : 'down';
      marginSub = `<span class="sub-val ${cls}">was ${fmtPct(f.marginStored)}</span>`;
    }

    const priceValStr = r.price > 0 ? r.price.toFixed(2) : '';
    const disabledAttr = prefs.editUnlocked ? '' : 'disabled';

    return `
      <tr class="${trClass}" data-fg-id="${f.id}">
        <td>
          <div class="prod-name">
            <span>${esc(f.name)}</span>
            ${badges.join('')}
          </div>
          ${acctChips}
        </td>
        ${isAllMode ? `
          <td>
            <span class="acct-badge">
              <span class="acct-dot" style="background:${esc(r.accountColor)}"></span>
              ${esc(r.accountShort)}${r.isDefaultAccount ? ' ★' : ''}
            </span>
          </td>` : ''}
        <td class="num">
          ${prefs.editUnlocked ? `
            <input
              type="number"
              step="0.01"
              min="0"
              class="inline-input ${isStagedPrice ? 'is-staged' : ''}"
              value="${priceValStr}"
              placeholder="0.00"
              data-inline-price="${f.id}"
              data-acct-id="${esc(r.accountId)}"
            />` : `<strong class="num">${r.price > 0 ? fmtUsd(r.price) : '—'}</strong>`}
          ${priceSub}
        </td>
        <td class="num col-target">
          ${prefs.editUnlocked ? `
            <input
              type="number"
              step="0.5"
              min="1"
              max="95"
              class="inline-input target-in"
              placeholder="${r.margin != null ? r.margin.toFixed(0) + '%' : '45%'}"
              data-inline-target="${f.id}"
              data-acct-id="${esc(r.accountId)}"
            />` : `<span class="muted">${r.margin != null ? r.margin.toFixed(0) + '%' : '—'}</span>`}
        </td>
        <td class="num">
          <strong>${r.cost > 0 ? fmtUsd(r.cost) : '—'}</strong>
          ${costSub}
        </td>
        <td class="num">
          <span class="margin-pill mp-${r.band}">${fmtPct(r.margin)}</span>
          ${marginSub}
        </td>
        <td class="num">
          <strong>${r.profit != null ? fmtSignedUsd(r.profit) : '—'}</strong>
        </td>
        <td>${buildMixBarHtml(f)}</td>
        <td class="num">
          <span>${f.onHand > 0 ? f.onHand.toLocaleString() : '0'}</span>
          ${f.totalOnHandCost ? `<span class="sub-val">${fmtUsd(f.totalOnHandCost, 0)}</span>` : ''}
        </td>
      </tr>
    `;
  });

  tbody.innerHTML = html.join('');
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

  // Red Flag FGs
  for (const f of model.fgRows.filter((x) => x.bucket === 'RED_FLAG_REVIEW_FG')) {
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
    });
  }

  // 0-Labor callout (e.g. Tiramisu)
  for (const f of model.fgRows.filter((x) => x.bucket !== 'RED_FLAG_REVIEW_FG' && x.flags.includes('NO_LABOR'))) {
    rfCards.push({
      tone: 'amber',
      title: `${f.name}${f.sku ? ' (' + f.sku + ')' : ''}`,
      badge: '0 Labor Hours',
      desc: `BOM + sub-WIPs currently contain 0 Bakery/Packaging labor hours (cost ${fmtUsd(f.cascadedUnit)}). Verify if labor should be added.`,
      invId: f.id,
      bomId: f.bomId,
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
        <button type="button" class="btn-xs" data-inspect-id="${c.invId}">Inspect</button>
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

  document.getElementById('auditWipCount').textContent = `${model.kpis.staleWipCleanCount} clean to update`;
  document.getElementById('auditWipTbody').innerHTML = wipFiltered.map((w) => {
    const staged = state.stagedChanges[w.id]?.stdCost != null;
    const badge = w.bucket === 'UPDATE_WIP_CLEAN' ? '<span class="flag-pill fp-indigo">Clean Update</span>' :
                  w.bucket === 'ALIGNED_WIP' ? '<span class="flag-pill fp-green">Aligned</span>' :
                  w.bucket === 'BLOCKED_HTTP_502_WIP' ? '<span class="flag-pill fp-red">HTTP 502</span>' :
                  w.bucket === 'NO_ACTIVE_BOM_WIP' ? '<span class="flag-pill fp-gray">No BOM</span>' :
                  '<span class="flag-pill fp-amber">Review</span>';
    const canStage = w.bucket === 'UPDATE_WIP_CLEAN' || w.bucket === 'REVIEW_WIP';
    return `
      <tr class="${staged ? 'row-staged' : ''}">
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
          ${canStage ? `<button type="button" class="btn-xs" data-stage-std="${w.id}" data-std-val="${w.proposedStd}">${staged ? '✓ Staged' : 'Stage'}</button>` : '<span class="muted">—</span>'}
        </td>
      </tr>
    `;
  }).join('');

  // Phase 2 FGs table
  const fgFiltered = model.fgRows
    .filter((f) => {
      if (auditFgFilter === 'wipcascade') return Math.abs(f.deltaVs1Lvl) >= 0.05;
      if (auditFgFilter === 'drifted') return f.isStale || f.bucket === 'RED_FLAG_REVIEW_FG';
      return true;
    })
    .sort((a, b) => Math.abs(b.deltaVsStored) - Math.abs(a.deltaVsStored));

  document.getElementById('auditFgCount').textContent = `${model.kpis.staleFgCleanCount} clean to update`;
  document.getElementById('auditFgTbody').innerHTML = fgFiltered.map((f) => {
    const staged = state.stagedChanges[f.id]?.stdCost != null;
    const badge = f.bucket === 'UPDATE_FG_CLEAN' ? '<span class="flag-pill fp-indigo">Clean Update</span>' :
                  f.bucket === 'ALIGNED_FG' ? '<span class="flag-pill fp-green">Aligned</span>' :
                  f.bucket === 'RED_FLAG_REVIEW_FG' ? '<span class="flag-pill fp-red">Red Flag</span>' :
                  f.bucket === 'AFFECTED_BY_502_WIP_FG' ? '<span class="flag-pill fp-amber">502 WIP</span>' :
                  '<span class="flag-pill fp-gray">No BOM</span>';
    const canStage = f.bomId != null && Math.abs(f.deltaVsStored) >= 0.005;
    return `
      <tr class="clickable ${staged ? 'row-staged' : ''}" data-fg-id="${f.id}">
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
          ${canStage ? `<button type="button" class="btn-xs" data-stage-std="${f.id}" data-std-val="${f.proposedStd}">${staged ? '✓ Staged' : 'Stage'}</button>` : '<span class="muted">—</span>'}
        </td>
      </tr>
    `;
  }).join('');
}

/* ==========================================================================
   TAB 3: WHAT-IF SIMULATOR
   ========================================================================== */

function renderWhatIfTab() {
  const lb = state.catalog.items[LABOR_BAKERY_ID];
  const lp = state.catalog.items[LABOR_PACKAGING_ID];
  const lbVal = whatIfCosts[LABOR_BAKERY_ID] ?? lb?.stdCost ?? 23.4;
  const lpVal = whatIfCosts[LABOR_PACKAGING_ID] ?? lp?.stdCost ?? 21.0;

  document.getElementById('laborControls').innerHTML = `
    <div class="labor-box">
      <label>Labor-Bakery ($/hr · now ${fmtUsd(lb?.stdCost)})</label>
      <div class="labor-row">
        <input type="number" step="0.25" min="0" class="inline-input" style="width:92px" value="${lbVal.toFixed(2)}" data-sim-id="${LABOR_BAKERY_ID}" />
        <span class="muted">/hr</span>
      </div>
    </div>
    <div class="labor-box">
      <label>Labor-Packaging ($/hr · now ${fmtUsd(lp?.stdCost)})</label>
      <div class="labor-row">
        <input type="number" step="0.25" min="0" class="inline-input" style="width:92px" value="${lpVal.toFixed(2)}" data-sim-id="${LABOR_PACKAGING_ID}" />
        <span class="muted">/hr</span>
      </div>
    </div>
  `;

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

  // Impact table
  const impacted = model.fgRows
    .filter((f) => f.bomId && Math.abs(f.whatIfDelta) >= 0.005)
    .sort((a, b) => Math.abs(b.whatIfDelta) - Math.abs(a.whatIfDelta));

  const sumLine = document.getElementById('simSummaryLine');
  const tbody = document.getElementById('whatIfImpactTbody');

  if (!impacted.length) {
    sumLine.textContent = 'No simulated overrides active yet.';
    tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center;padding:24px;">Adjust Labor rates or any Raw Material cost on the left to preview live BOM cascades across all 132 Finished Goods.</td></tr>';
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
        <td class="num">${refPrice > 0 ? fmtUsd(refPrice) : '—'}${f.stagedPrice != null ? '<span class="sub-val indigo">staged</span>' : ''}</td>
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
   TAB 4: WHERE-USED EXPLORER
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
    if (whereUsedFilter === 'overhead' && li.property !== 'overhead') continue;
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

  document.getElementById('whereUsedTbody').innerHTML = list.map((it) => `
    <tr class="clickable ${selectedWhereUsedId === it.id ? 'row-selected' : ''}" data-wu-select="${it.id}">
      <td><strong>${esc(it.name)}</strong> ${it.sku ? `<span class="sku-tag">${esc(it.sku)}</span>` : ''}</td>
      <td><span class="flag-pill fp-gray">${esc(it.category)}</span></td>
      <td class="num">${fmtUsd(it.cost, it.cost < 0.1 ? 4 : 2)}/${esc(it.uom)}</td>
      <td class="num"><strong>${it.fgCount}</strong></td>
    </tr>
  `).join('');

  const detailEl = document.getElementById('whereUsedDetail');
  const sel = list.find((x) => x.id === selectedWhereUsedId);
  if (!sel) {
    detailEl.innerHTML = '<p class="muted">Click any Raw Material, Packaging item, Labor rate, or WIP on the left to see every Finished Good using it (including indirect WIP usage).</p>';
    return;
  }

  detailEl.innerHTML = `
    <div class="section-head">
      <h3>${esc(sel.name)}</h3>
      <a class="ext-link" href="${wfItemUrl(sel.id)}" target="_blank" rel="noopener">Open in Wherefour ↗</a>
    </div>
    <p class="muted" style="margin-top:0">
      Standard Cost: <strong>${fmtUsd(sel.cost, sel.cost < 0.1 ? 4 : 2)} / ${esc(sel.uom)}</strong> ·
      Used in <strong>${sel.impactedFgs.length}</strong> active formulas
    </p>
    <div class="table-scroll">
      <table class="data-table">
        <thead>
          <tr>
            <th>Finished Good / Parent</th>
            <th class="num">Qty / Unit</th>
            <th class="num">Cost / Unit</th>
          </tr>
        </thead>
        <tbody>
          ${sel.impactedFgs.length ? sel.impactedFgs.map((u) => `
            <tr class="clickable" data-fg-id="${u.fgId}">
              <td><strong>${esc(u.name)}</strong> ${u.sku ? `<span class="sku-tag">${esc(u.sku)}</span>` : ''}</td>
              <td class="num">${u.qtyPerCase.toFixed(3)} ${esc(sel.uom)}</td>
              <td class="num"><strong>${fmtUsd(u.costPerCase)}</strong></td>
            </tr>
          `).join('') : '<tr><td colspan="3" class="muted">Not pulled by any active BOM.</td></tr>'}
        </tbody>
      </table>
    </div>
  `;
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
                ${n.isStaleWip ? `<span style="color:var(--amber);font-weight:700"> · WIP stored ${fmtUsd(n.storedStd, 4)}</span>` : ''}
                ${n.retired ? `<span style="color:var(--red);font-weight:700"> · RETIRED</span>` : ''}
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
  const sliderInit = f.marginEffective != null ? Math.max(15, Math.min(75, Math.round(f.marginEffective))) : 45;
  const sliderPrice = priceForMargin(cost, sliderInit);
  const availableAddAccounts = state.accounts.filter((a) => !a.isDefault && !f.customAccounts.some((ca) => ca.accountId === a.id));
  const tree = f.bomId ? buildBomTree(state.catalog, model, f.id) : null;
  const noteVal = state.notes?.[f.id] || '';
  const disabledAttr = prefs.editUnlocked ? '' : 'disabled';

  const body = document.getElementById('drawerBody');
  body.innerHTML = `
    <!-- Quick Wherefour Links & Flags -->
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        <a class="btn-xs" href="${wfItemUrl(f.id)}" target="_blank" rel="noopener">Wherefour Item ↗</a>
        <a class="btn-xs" href="${wfEditUrl(f.id)}" target="_blank" rel="noopener">Edit in Wherefour ↗</a>
        ${f.bomId ? `<a class="btn-xs" href="${wfBomUrl(f.bomId)}" target="_blank" rel="noopener">Formula BOM #${f.bomId} ↗</a>` : ''}
      </div>
      ${f.isStale && f.bomId ? `<button type="button" class="btn-xs" style="background:var(--accent-soft);color:var(--accent);border-color:var(--accent-border)" data-stage-std="${f.id}" data-std-val="${f.proposedStd}">${state.stagedChanges[f.id]?.stdCost != null ? '✓ Std Cost Staged' : `Stage Std Cost → ${fmtUsd(f.proposedStd)}`}</button>` : ''}
    </div>

    ${f.flags.length ? `
      <div style="display:flex;gap:5px;flex-wrap:wrap">
        ${f.flags.map((fl) => `<span class="flag-pill ${f.healthIssues.includes(fl) || fl === 'BOM_OVERRIDE' ? 'fp-red' : 'fp-amber'}">${esc(fl)}</span>`).join('')}
      </div>` : ''}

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
            <th class="num">Price</th>
            <th class="num">Profit</th>
            <th class="num">Margin</th>
            <th class="num"></th>
          </tr>
        </thead>
        <tbody>
          ${f.accountEntries.map((ae) => `
            <tr>
              <td>
                <span class="acct-badge">
                  <span class="acct-dot" style="background:${esc(ae.color)}"></span>
                  ${esc(ae.accountName)}${ae.isDefault ? ' (Default)' : ''}
                </span>
                ${ae.isDefault ? '<span class="sub-val">Syncs to Wherefour Base Price</span>' : `<span class="sub-val">${fmtSignedUsd(ae.vsDefault)} vs USF</span>`}
              </td>
              <td class="num">
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  class="inline-input ${ae.isDefault && f.stagedPrice != null ? 'is-staged' : ''}"
                  value="${ae.price > 0 ? ae.price.toFixed(2) : ''}"
                  data-drawer-price="${f.id}"
                  data-acct-id="${esc(ae.accountId)}"
                  ${disabledAttr}
                />
              </td>
              <td class="num"><strong>${ae.profit != null ? fmtSignedUsd(ae.profit) : '—'}</strong></td>
              <td class="num"><span class="margin-pill mp-${ae.band}">${fmtPct(ae.margin)}</span></td>
              <td class="num">
                ${!ae.isDefault && prefs.editUnlocked ? `<button type="button" class="btn-xs" data-remove-acct-price="${f.id}" data-acct-id="${esc(ae.accountId)}" title="Remove custom price (fall back to US Foods)">&times;</button>` : ''}
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>

      ${f.tierOverrides.length ? `
        <div class="sub-val" style="margin-top:7px">
          Wherefour Settings Price Tier note: ${f.tierOverrides.map((t) => `${esc(t.tierName)} (${esc(t.text)})`).join(' · ')}
        </div>` : ''}

      ${prefs.editUnlocked && availableAddAccounts.length ? `
        <div class="add-acct-row">
          <select id="drawerAddAcctSel" class="select-sm">
            ${availableAddAccounts.map((a) => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('')}
          </select>
          <input type="number" step="0.01" min="0" id="drawerAddAcctPrice" class="inline-input" style="width:88px" placeholder="Price $" />
          <button type="button" class="btn-xs" id="btnDrawerAddAcctPrice">+ Add Account Price</button>
        </div>` : ''}

      ${cost > 0 ? `
        <div class="slider-row">
          <span style="font-size:12px;font-weight:700;white-space:nowrap">Target Margin:</span>
          <input type="range" id="drawerMarginSlider" min="15" max="75" step="1" value="${sliderInit}" />
          <strong class="num" id="drawerSliderOut" style="min-width:118px;text-align:right">${sliderInit}% &rarr; ${fmtUsd(sliderPrice)}</strong>
          ${prefs.editUnlocked ? `<button type="button" class="btn-xs" id="btnApplySliderUsf">Set USF</button>` : ''}
        </div>` : ''}
    </div>

    <!-- Section 2: Cost Composition & Actual WO Comparison -->
    <div class="drawer-card">
      <h4>
        <span>Cost Breakdown (Per ${esc(f.uom)})</span>
        <span>${f.yieldQty ? `Batch Yield: ${f.yieldQty} ${esc(f.resultUom)}` : 'No Active BOM'}</span>
      </h4>
      <div class="stat-row">
        <div class="stat-mini"><span>Ingredients</span><strong>${fmtUsd(c.ingredients)}</strong></div>
        <div class="stat-mini"><span>Packaging</span><strong>${fmtUsd(c.packaging)}</strong></div>
        <div class="stat-mini"><span>Bakery Labor (${f.laborBakeryHrs.toFixed(2)}h)</span><strong>${fmtUsd(c.laborBakery)}</strong></div>
        <div class="stat-mini"><span>Pkg Labor (${f.laborPackagingHrs.toFixed(2)}h)</span><strong>${fmtUsd(c.laborPackaging)}</strong></div>
      </div>
      <div class="stat-row" style="margin-top:8px">
        <div class="stat-mini"><span>Stored WF Cost</span><strong>${fmtUsd(f.storedStd)}</strong></div>
        <div class="stat-mini"><span>WF 1-Lvl BOM</span><strong>${fmtUsd(f.wf1LvlUnit)}</strong></div>
        <div class="stat-mini"><span>True Cascaded</span><strong style="color:var(--accent)">${fmtUsd(f.cascadedUnit)}</strong></div>
        <div class="stat-mini"><span>Actual WO Avg</span><strong>${f.wavgCost != null ? fmtUsd(f.wavgCost) : '—'}</strong></div>
      </div>
      ${f.lots.length ? `
        <div style="margin-top:10px">
          <div style="font-size:11.5px;font-weight:700;color:var(--fg-muted);margin-bottom:4px">Recent Work Order Stock Lots (Actual Batch Costs)</div>
          <table class="data-table">
            <thead><tr><th>Lot</th><th>Date</th><th class="num">Actual Unit</th><th class="num">On Hand</th><th>Status</th></tr></thead>
            <tbody>
              ${f.lots.map((l) => `
                <tr>
                  <td class="mono">${esc(l.lotCode)}</td>
                  <td style="font-size:11.5px">${esc(l.date)}</td>
                  <td class="num"><strong>${fmtUsd(l.unitCost)}</strong></td>
                  <td class="num">${l.onHand}</td>
                  <td><span class="flag-pill ${l.status === 'Active' ? 'fp-green' : 'fp-gray'}">${esc(l.status)}</span></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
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
   MODALS: PUSH QUEUE, BRIDGE, SYNC, PIN, BULK FLOOR, ACCOUNTS
   ========================================================================== */

function openQueueModal() {
  const plan = buildPushPlan(state.catalog, model, state.stagedChanges, state.settings);
  const body = document.getElementById('queueModalBody');

  if (!plan.allSteps.length) {
    body.innerHTML = '<p class="muted">No staged Wherefour updates in the queue.</p>';
  } else {
    const renderPhase = (title, rows) => {
      if (!rows.length) return '';
      return `
        <h3 style="margin:12px 0 6px;font-size:13px">${title} (${rows.length})</h3>
        <table class="data-table">
          <thead><tr><th>Item</th><th class="num">Std Cost</th><th class="num">Base Price (USF)</th><th class="num">Remove</th></tr></thead>
          <tbody>
            ${rows.map((s) => `
              <tr>
                <td><strong>${esc(s.name)}</strong> ${s.sku ? `<span class="sku-tag">${esc(s.sku)}</span>` : ''} <span class="sub-val">/inventory/${s.id}/edit</span></td>
                <td class="num">${s.newStdCostStr != null ? `${fmtUsd(s.oldStdCost, s.phase === 1 ? 4 : 2)} → <strong>$${s.newStdCostStr}</strong>` : '<span class="muted">unchanged</span>'}</td>
                <td class="num">${s.newBasePriceStr != null ? `${fmtUsd(s.oldBasePrice)} → <strong>$${s.newBasePriceStr}</strong>` : '<span class="muted">unchanged</span>'}</td>
                <td class="num"><button type="button" class="btn-xs" data-unstage-id="${s.id}">&times;</button></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    };

    body.innerHTML = `
      <div style="background:#eef2ff;border:1px solid #c7d2fe;border-radius:9px;padding:10px 12px;font-size:12.5px;margin-bottom:10px">
        <strong>${plan.allSteps.length} Wherefour items queued</strong> (${plan.phase1WipStd.length} Phase 1 WIPs → ${plan.phase2FgStd.length} Phase 2 FG Std Costs → ${plan.phase3FgPrice.length} Phase 3 FG Base Prices).
        Each item is fetched fresh from <code>/inventory/{id}/edit</code>, updated with its Rails CSRF token preserving all untouched fields, and read back to verify.
      </div>
      ${renderPhase('Phase 1: WIP Standard Costs (4 decimals, topological order)', plan.phase1WipStd)}
      ${renderPhase('Phase 2: Finished Goods Standard Costs (2 decimals)', plan.phase2FgStd)}
      ${renderPhase('Phase 3: Finished Goods Base Prices — US Foods Default (2 decimals)', plan.phase3FgPrice)}
      <div style="margin-top:14px;padding:11px 13px;background:#fef2f2;border:1px solid var(--red-bd);border-radius:9px">
        <label class="toggle-inline">
          <input type="checkbox" id="chkConfirmLiveWrite" />
          <span><strong>I reviewed every row above and confirm writing ${plan.allSteps.length} updates to live Wherefour production.</strong></span>
        </label>
      </div>
    `;
  }

  const pushBtn = document.getElementById('btnExecutePush');
  pushBtn.disabled = !plan.allSteps.length || !bridge.connected;
  pushBtn.title = bridge.connected ? 'Execute confirmed writes via Wherefour Bridge Extension' : 'Install/enable the Wherefour Companion Extension, or use Export Plan JSON';

  document.getElementById('queueModal').hidden = false;
}

function openBridgeModal() {
  const body = document.getElementById('bridgeModalBody');
  const statusBadge = bridge.connected
    ? `<span class="flag-pill fp-green">Connected (v${esc(bridge.extensionVersion)})</span>`
    : `<span class="flag-pill fp-amber">Not Detected on This Browser</span>`;

  body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px">
      <strong>Companion Chromium Extension</strong>
      ${statusBadge}
    </div>
    <p class="muted" style="margin-top:0">
      Authentic Gourmet&rsquo;s Wherefour plan uses browser session access (no REST API). Load the unpacked
      <code>wherefour-bridge-extension</code> folder in Chromium (<code>chrome://extensions</code> &rarr; Developer Mode &rarr; Load Unpacked)
      to enable 1-click Live Pull &amp; Confirmed Push using your logged-in Wherefour tab.
    </p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">
      <button type="button" class="btn-primary" id="btnModalPullLive" ${bridge.connected ? '' : 'disabled'}>Pull Live Snapshot from Wherefour</button>
      <button type="button" class="btn-outline" id="btnModalCheckSession" ${bridge.connected ? '' : 'disabled'}>Check Wherefour Login</button>
    </div>
    <hr style="border:0;border-top:1px solid var(--border-card);margin:14px 0" />
    <h3 style="margin:0 0 8px;font-size:13.5px">Zero-Extension Fallback (Works on Any Device)</h3>
    <div style="display:flex;gap:8px;flex-wrap:wrap">
      <label class="btn-outline file-btn">
        Import Snapshot JSON
        <input type="file" id="fileModalImport" accept=".json,application/json" hidden />
      </label>
      <button type="button" class="btn-outline" id="btnModalExportCsv">Export All-Accounts Margins CSV</button>
      <button type="button" class="btn-outline" id="btnModalExportPlan">Export Staged Push Plan JSON</button>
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
      Syncs catalog snapshots, customer/account prices, staged changes, notes, and history across desktop &amp; phone via Firebase Realtime Database.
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
    <h3 style="margin:0 0 8px;font-size:13.5px">Margin Thresholds &amp; Edit PIN</h3>
    <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px">
      <label style="font-size:11.5px;font-weight:700">Red Under %
        <input type="number" id="inpRedThresh" class="search-input" style="padding-left:10px;margin-top:3px" value="${state.settings.redThreshold}" />
      </label>
      <label style="font-size:11.5px;font-weight:700">Green From %
        <input type="number" id="inpGreenThresh" class="search-input" style="padding-left:10px;margin-top:3px" value="${state.settings.yellowThreshold}" />
      </label>
      <label style="font-size:11.5px;font-weight:700">Edit PIN
        <input type="text" id="inpEditPin" class="search-input" style="padding-left:10px;margin-top:3px" value="${esc(state.settings.editPin)}" />
      </label>
    </div>
    <button type="button" class="btn-outline" id="btnSaveSettings" style="margin-top:9px">Save Thresholds &amp; PIN</button>
  `;
  document.getElementById('syncModal').hidden = false;
}

function openPinModal() {
  document.getElementById('pinInput').value = '';
  document.getElementById('pinError').hidden = true;
  document.getElementById('pinModal').hidden = false;
  setTimeout(() => document.getElementById('pinInput').focus(), 40);
}

function openFloorModal() {
  if (!requireEditUnlocked()) return;
  renderFloorModalBody(35);
  document.getElementById('floorModal').hidden = false;
}

function renderFloorModalBody(targetFloorPct) {
  floorPreviewRows = model.fgRows
    .filter((f) => f.bomId && f.bucket !== 'RED_FLAG_REVIEW_FG' && f.effectivePrice > 0 && f.marginEffective != null && f.marginEffective < targetFloorPct)
    .map((f) => {
      const newPrice = priceForMargin(f.whatIfUnit, targetFloorPct);
      return {
        id: f.id,
        name: f.name,
        sku: f.sku,
        curPrice: f.effectivePrice,
        curMargin: f.marginEffective,
        cost: f.whatIfUnit,
        newPrice,
        delta: newPrice - f.effectivePrice,
      };
    })
    .filter((r) => r.newPrice != null && r.delta >= 0.01);

  document.getElementById('floorModalBody').innerHTML = `
    <div style="display:flex;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap">
      <label style="font-weight:700">Target Minimum Margin (%):</label>
      <input type="number" id="inpFloorPct" min="5" max="80" step="1" class="inline-input" style="width:76px" value="${targetFloorPct}" />
      <span class="muted"><strong>${floorPreviewRows.length}</strong> US Foods items below ${targetFloorPct}%</span>
    </div>
    <table class="data-table">
      <thead><tr><th>Finished Good</th><th class="num">True Cost</th><th class="num">Current Price</th><th class="num">Current Margin</th><th class="num">New Price</th><th class="num">&Delta; Price</th></tr></thead>
      <tbody>
        ${floorPreviewRows.length ? floorPreviewRows.map((r) => `
          <tr>
            <td><strong>${esc(r.name)}</strong> ${r.sku ? `<span class="sku-tag">${esc(r.sku)}</span>` : ''}</td>
            <td class="num">${fmtUsd(r.cost)}</td>
            <td class="num">${fmtUsd(r.curPrice)}</td>
            <td class="num">${fmtPct(r.curMargin)}</td>
            <td class="num"><strong>${fmtUsd(r.newPrice)}</strong></td>
            <td class="num"><span class="sub-val indigo">${fmtSignedUsd(r.delta)}</span></td>
          </tr>
        `).join('') : '<tr><td colspan="6" class="muted" style="text-align:center;padding:18px">All priced items already meet this margin floor!</td></tr>'}
      </tbody>
    </table>
  `;
}

function openAccountsModal() {
  const body = document.getElementById('accountsModalBody');
  const counts = {};
  for (const fg of model.fgRows) {
    for (const ca of fg.customAccounts) counts[ca.accountId] = (counts[ca.accountId] || 0) + 1;
  }

  body.innerHTML = `
    <table class="data-table" style="margin-bottom:14px">
      <thead><tr><th>Account</th><th>Role</th><th class="num">Custom Prices</th><th class="num">Action</th></tr></thead>
      <tbody>
        ${state.accounts.map((a) => `
          <tr>
            <td><span class="acct-badge"><span class="acct-dot" style="background:${esc(a.color)}"></span>${esc(a.name)}</span></td>
            <td>${a.isDefault ? '<span class="flag-pill fp-indigo">Default · Wherefour Base Price</span>' : '<span class="muted">Individual margin calc</span>'}</td>
            <td class="num">${a.isDefault ? model.kpis.pricedFgs : (counts[a.id] || 0)}</td>
            <td class="num">
              ${!a.isDefault && prefs.editUnlocked ? `<button type="button" class="btn-xs" data-del-account="${esc(a.id)}">Remove</button>` : '<span class="muted">—</span>'}
            </td>
          </tr>
        `).join('')}
      </tbody>
    </table>
    <form id="addAccountForm" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
      <input type="text" id="inpNewAcctName" class="search-input" style="padding-left:10px;flex:1" placeholder="New customer/distributor name (e.g., Lunds &amp; Byerlys)" required />
      <input type="color" id="inpNewAcctColor" value="#0d9488" style="width:36px;height:34px;border:1px solid var(--border-card);border-radius:7px;background:#fff;cursor:pointer" />
      <button type="submit" class="btn-primary">Add Account</button>
    </form>
  `;
  document.getElementById('accountsModal').hidden = false;
}

/* ==========================================================================
   ACTIONS: LIVE PULL, CONFIRMED PUSH, IMPORT, INLINE EDITS
   ========================================================================== */

async function runLivePull() {
  if (!bridge.connected) {
    openBridgeModal();
    return;
  }
  try {
    handleBridgeProgress({ current: 1, total: 100, message: 'Connecting to Wherefour via Companion Extension…' });
    const raw = await bridge.pullSnapshot();
    applyImportedSnapshot(raw, 'Live Wherefour Pull');
    toast('Live Wherefour snapshot imported & recalculated!', 'green');
  } catch (err) {
    toast('Pull failed: ' + err.message, 'red');
  } finally {
    handleBridgeProgress({ done: true });
  }
}

function applyImportedSnapshot(raw, label = 'Imported Wherefour Snapshot') {
  const newCatalog = normalizeCatalog(raw);
  state.catalog = newCatalog;
  // Clear any staged changes that already match the newly pulled Wherefour values!
  for (const [k, st] of Object.entries(state.stagedChanges || {})) {
    const it = newCatalog.items[Number(k)];
    if (!it) { delete state.stagedChanges[k]; continue; }
    if (st.stdCost != null && Math.abs(st.stdCost - it.stdCost) < 0.005) delete st.stdCost;
    if (st.basePrice != null && Math.abs(st.basePrice - it.basePrice) < 0.005) delete st.basePrice;
    if (st.stdCost == null && st.basePrice == null) delete state.stagedChanges[k];
  }
  recompute();
  const entry = buildHistoryEntry(newCatalog, model, label);
  state.history = [...(state.history || []).slice(-51), entry];
  commitSharedChange(true);
}

async function runConfirmedPush() {
  const chk = document.getElementById('chkConfirmLiveWrite');
  if (!chk || !chk.checked) {
    toast('Please check the live-write confirmation box first.', 'red');
    return;
  }
  const plan = buildPushPlan(state.catalog, model, state.stagedChanges, state.settings);
  if (!plan.allSteps.length) return;
  if (!bridge.connected) {
    toast('Extension not connected — use Export Plan JSON instead.', 'red');
    return;
  }

  document.getElementById('queueModal').hidden = true;
  try {
    handleBridgeProgress({ current: 1, total: plan.allSteps.length, message: `Pushing ${plan.allSteps.length} verified updates to Wherefour…` });
    const result = await bridge.pushConfirmedPlan(plan);
    const verified = result.verifiedCount || 0;
    const failed = result.failedCount || 0;

    // Apply verified values immediately into local catalog & unstage verified items
    for (const r of result.results || []) {
      if (r.verified && state.catalog.items[r.id]) {
        if (r.newStdCost != null) {
          state.catalog.items[r.id].stdCost = r.newStdCost;
          state.catalog.items[r.id].stdCostRaw = r.newStdCostStr;
        }
        if (r.newBasePrice != null) {
          state.catalog.items[r.id].basePrice = r.newBasePrice;
          state.catalog.items[r.id].basePriceRaw = r.newBasePriceStr;
        }
        delete state.stagedChanges[r.id];
      }
    }

    state.pushLogs = [
      ...(state.pushLogs || []).slice(-39),
      {
        at: new Date().toISOString(),
        summary: `Pushed ${plan.phase1WipStd.length} WIP + ${plan.phase2FgStd.length} FG std cost + ${plan.phase3FgPrice.length} base price`,
        updatedCount: result.updatedCount || 0,
        verifiedCount: verified,
        failedCount: failed,
      },
    ];
    recompute();
    state.history = [...(state.history || []).slice(-51), buildHistoryEntry(state.catalog, model, `After Push (${verified} verified)`)];
    commitSharedChange(true);
    toast(`Wherefour Push complete: ${verified}/${plan.allSteps.length} verified${failed ? `, ${failed} failed` : ''}!`, failed ? 'red' : 'green');
  } catch (err) {
    toast('Wherefour Push failed: ' + err.message, 'red');
  } finally {
    handleBridgeProgress({ done: true });
  }
}

function setItemPriceForAccount(fgId, accountId, newPriceRaw) {
  if (!requireEditUnlocked()) return;
  const id = Number(fgId);
  const it = state.catalog.items[id];
  if (!it) return;
  const val = roundTo(Number(newPriceRaw), 2);
  if (val == null || val < 0) return;

  if (accountId === model.defaultAccount.id) {
    // Default account (US Foods) -> stages a Wherefour base_price update!
    if (Math.abs(val - (it.basePrice || 0)) < 0.005) {
      if (state.stagedChanges[id]) {
        delete state.stagedChanges[id].basePrice;
        if (state.stagedChanges[id].stdCost == null) delete state.stagedChanges[id];
      }
    } else {
      state.stagedChanges[id] = { ...(state.stagedChanges[id] || {}), basePrice: val };
    }
  } else {
    // Customer-specific price -> saved directly in accountPrices (same std cost, individual margin!)
    if (!state.accountPrices[id]) state.accountPrices[id] = {};
    if (val === 0) {
      delete state.accountPrices[id][accountId];
    } else {
      state.accountPrices[id][accountId] = val;
    }
  }
  commitSharedChange(true);
}

function toggleStageStdCost(invId, proposedVal) {
  if (!requireEditUnlocked()) return;
  const id = Number(invId);
  if (state.stagedChanges[id]?.stdCost != null) {
    delete state.stagedChanges[id].stdCost;
    if (state.stagedChanges[id].basePrice == null) delete state.stagedChanges[id];
  } else {
    state.stagedChanges[id] = { ...(state.stagedChanges[id] || {}), stdCost: Number(proposedVal) };
  }
  commitSharedChange(true);
}

function stageAllClean(kind = 'both') {
  if (!requireEditUnlocked()) return;
  let count = 0;
  if (kind === 'both' || kind === 'wip') {
    for (const w of model.wipRows) {
      if (w.bucket === 'UPDATE_WIP_CLEAN' && w.proposedStd != null) {
        state.stagedChanges[w.id] = { ...(state.stagedChanges[w.id] || {}), stdCost: w.proposedStd };
        count++;
      }
    }
  }
  if (kind === 'both' || kind === 'fg') {
    for (const f of model.fgRows) {
      if (f.bucket === 'UPDATE_FG_CLEAN' && f.proposedStd != null) {
        state.stagedChanges[f.id] = { ...(state.stagedChanges[f.id] || {}), stdCost: f.proposedStd };
        count++;
      }
    }
  }
  commitSharedChange(true);
  toast(`Staged ${count} clean standard cost updates (Red Flags & HTTP-502 skipped).`, 'green');
}

function handleFileImport(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      // Full workbench bundle (e.g. local-seed-bundle.json or exported backup)
      if (parsed && parsed.catalog && parsed.catalog.items && Array.isArray(parsed.accounts)) {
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
  // Navigation tabs
  document.getElementById('navTabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.nav-tab');
    if (!btn) return;
    prefs.activeTab = btn.dataset.tab;
    saveLocalPrefs(prefs);
    renderAll();
  });

  // Top bar utility buttons
  document.getElementById('btnOpenQueue').addEventListener('click', openQueueModal);
  document.getElementById('btnBridge').addEventListener('click', openBridgeModal);
  document.getElementById('btnSync').addEventListener('click', openSyncModal);
  document.getElementById('btnLock').addEventListener('click', () => {
    if (prefs.editUnlocked) {
      prefs.editUnlocked = false;
      saveLocalPrefs(prefs);
      renderAll();
      toast('Locked back into View-only mode.');
    } else {
      openPinModal();
    }
  });

  // KPI cards click shortcuts
  document.getElementById('kpiStrip').addEventListener('click', (e) => {
    const card = e.target.closest('.kpi-card');
    if (!card) return;
    const act = card.dataset.kpiAction;
    if (act === 'audit') {
      prefs.activeTab = 'audit';
    } else if (act === 'accounts') {
      prefs.activeTab = 'margins';
      prefs.accountView = 'all';
      prefs.marginFilter = 'all';
    } else {
      prefs.activeTab = 'margins';
      prefs.marginFilter = act;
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
    renderMarginsTab();
  });
  document.getElementById('chkCustomOnly').addEventListener('change', (e) => {
    prefs.customOnlyForAccount = e.target.checked;
    saveLocalPrefs(prefs);
    renderMarginsTab();
  });
  document.getElementById('btnManageAccounts').addEventListener('click', openAccountsModal);

  // Margins toolbar
  document.getElementById('marginsSearch').addEventListener('input', renderMarginsTab);
  document.getElementById('marginFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('.fpill');
    if (!btn) return;
    prefs.marginFilter = btn.dataset.filter;
    saveLocalPrefs(prefs);
    renderMarginsTab();
  });
  document.querySelectorAll('#marginsTable th.sortable').forEach((th) => {
    th.addEventListener('click', () => {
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
  });

  document.getElementById('btnBulkFloor').addEventListener('click', openFloorModal);
  document.getElementById('btnExportCsv').addEventListener('click', () => {
    exportMarginsCsv(model, prefs.accountView);
    toast('Downloaded margins CSV.', 'green');
  });
  document.getElementById('btnPrint').addEventListener('click', () => window.print());

  // Inline edits & row click inside Margins Table
  const marginsTbody = document.getElementById('marginsTbody');
  marginsTbody.addEventListener('click', (e) => {
    if (e.target.id === 'btnEmptyPull') runLivePull();
  });
  marginsTbody.addEventListener('change', (e) => {
    if (e.target.id === 'fileEmptyImport') {
      handleFileImport(e.target.files?.[0]);
      e.target.value = '';
      return;
    }
    const priceIn = e.target.closest('input[data-inline-price]');
    if (priceIn) {
      setItemPriceForAccount(priceIn.dataset.inlinePrice, priceIn.dataset.acctId, priceIn.value);
      return;
    }
    const targetIn = e.target.closest('input[data-inline-target]');
    if (targetIn && targetIn.value !== '') {
      const id = Number(targetIn.dataset.inlineTarget);
      const fg = model.fgRows.find((x) => x.id === id);
      const tPct = Number(targetIn.value);
      if (fg && fg.whatIfUnit > 0 && Number.isFinite(tPct)) {
        const calcPrice = priceForMargin(fg.whatIfUnit, tPct);
        if (calcPrice != null) {
          setItemPriceForAccount(id, targetIn.dataset.acctId, calcPrice);
          toast(`Set ${fg.name} to ${fmtUsd(calcPrice)} for ${tPct}% margin.`, 'green');
        }
      }
    }
  });

  // Global delegated click handlers for rows, stage buttons, drawer controls, modals
  document.addEventListener('click', (e) => {
    // Close modal button
    const closeM = e.target.closest('[data-close-modal]');
    if (closeM) {
      document.getElementById(closeM.dataset.closeModal).hidden = true;
      return;
    }

    // Stage std cost button
    const stageBtn = e.target.closest('[data-stage-std]');
    if (stageBtn) {
      e.stopPropagation();
      toggleStageStdCost(stageBtn.dataset.stageStd, stageBtn.dataset.stdVal);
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

    // Toggle BOM tree node inside drawer
    const bomTog = e.target.closest('[data-toggle-bom-node]');
    if (bomTog) {
      const nid = Number(bomTog.dataset.toggleBomNode);
      if (drawerExpandedNodes.has(nid)) drawerExpandedNodes.delete(nid);
      else drawerExpandedNodes.add(nid);
      if (openDrawerFgId != null) renderDrawer(openDrawerFgId);
      return;
    }

    // Remove custom account price in drawer
    const remAccP = e.target.closest('[data-remove-acct-price]');
    if (remAccP) {
      if (!requireEditUnlocked()) return;
      const fid = Number(remAccP.dataset.removeAcctPrice);
      const aid = remAccP.dataset.acctId;
      if (state.accountPrices[fid]) {
        delete state.accountPrices[fid][aid];
        commitSharedChange(true);
      }
      return;
    }

    // Unstage item from Queue modal
    const unstageBtn = e.target.closest('[data-unstage-id]');
    if (unstageBtn) {
      delete state.stagedChanges[Number(unstageBtn.dataset.unstageId)];
      commitSharedChange(true);
      openQueueModal();
      return;
    }

    // Remove custom account from Accounts modal
    const delAcc = e.target.closest('[data-del-account]');
    if (delAcc) {
      const aid = delAcc.dataset.delAccount;
      state.accounts = state.accounts.filter((a) => a.id !== aid);
      for (const fid of Object.keys(state.accountPrices || {})) {
        delete state.accountPrices[fid][aid];
      }
      if (prefs.accountView === aid) prefs.accountView = DEFAULT_ACCOUNT_ID;
      commitSharedChange(true);
      openAccountsModal();
      return;
    }

    // Select item in Where-Used list
    const wuRow = e.target.closest('tr[data-wu-select]');
    if (wuRow) {
      selectedWhereUsedId = Number(wuRow.dataset.wuSelect);
      renderWhereUsedTab();
      return;
    }

    // Open FG Inspector Drawer on table row click
    if (!e.target.closest('[data-stop-drawer]') && !e.target.closest('input') && !e.target.closest('button') && !e.target.closest('a')) {
      const fgRow = e.target.closest('tr[data-fg-id]');
      if (fgRow) {
        openDrawer(Number(fgRow.dataset.fgId));
      }
    }
  });

  // Drawer interactions
  document.getElementById('btnCloseDrawer').addEventListener('click', closeDrawer);
  document.getElementById('drawerBackdrop').addEventListener('click', closeDrawer);
  document.getElementById('drawerBody').addEventListener('change', (e) => {
    const pIn = e.target.closest('input[data-drawer-price]');
    if (pIn) {
      setItemPriceForAccount(pIn.dataset.drawerPrice, pIn.dataset.acctId, pIn.value);
      return;
    }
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
  document.getElementById('drawerBody').addEventListener('click', (e) => {
    if (e.target.id === 'btnApplySliderUsf' && openDrawerFgId != null) {
      const f = model.fgRows.find((x) => x.id === openDrawerFgId);
      const pct = Number(document.getElementById('drawerMarginSlider').value);
      const p = priceForMargin(f.whatIfUnit, pct);
      if (p != null) {
        setItemPriceForAccount(f.id, model.defaultAccount.id, p);
        toast(`Staged US Foods price ${fmtUsd(p)} (${pct}% margin).`, 'green');
      }
    }
    if (e.target.id === 'btnDrawerAddAcctPrice' && openDrawerFgId != null) {
      if (!requireEditUnlocked()) return;
      const sel = document.getElementById('drawerAddAcctSel');
      const pin = document.getElementById('drawerAddAcctPrice');
      const val = Number(pin.value);
      if (!sel.value || !(val > 0)) {
        toast('Enter a valid price greater than $0.', 'red');
        return;
      }
      setItemPriceForAccount(openDrawerFgId, sel.value, val);
      toast('Added custom account price!', 'green');
    }
  });

  // Cost Audit buttons & filters
  document.getElementById('btnStageAllClean').addEventListener('click', () => stageAllClean('both'));
  document.getElementById('btnStageCleanWips').addEventListener('click', () => stageAllClean('wip'));
  document.getElementById('btnStageCleanFgs').addEventListener('click', () => stageAllClean('fg'));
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

  // What-If Simulator events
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
    const shock = e.target.closest('[data-shock]');
    if (!shock) return;
    const [kind, deltaStr] = shock.dataset.shock.split(':');
    if (kind === 'labor') {
      const add = Number(deltaStr);
      whatIfCosts[LABOR_BAKERY_ID] = roundTo((whatIfCosts[LABOR_BAKERY_ID] ?? state.catalog.items[LABOR_BAKERY_ID].stdCost) + add, 2);
      whatIfCosts[LABOR_PACKAGING_ID] = roundTo((whatIfCosts[LABOR_PACKAGING_ID] ?? state.catalog.items[LABOR_PACKAGING_ID].stdCost) + add, 2);
    } else {
      const mult = 1 + Number(deltaStr) / 100;
      for (const li of model.leafItems) {
        if (li.property !== 'raw_material' || !li.usedInFgCount) continue;
        const cat = (li.category || '').toLowerCase();
        const match =
          (kind === 'dairy' && cat.includes('cooler')) ||
          (kind === 'packaging' && cat === 'packaging') ||
          (kind === 'dry' && cat.includes('dry'));
        if (match) {
          const base = whatIfCosts[li.id] ?? li.stdCost;
          whatIfCosts[li.id] = roundTo(base * mult, base < 0.1 ? 4 : 2);
        }
      }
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
  document.getElementById('btnSimHoldMargins').addEventListener('click', () => {
    if (!requireEditUnlocked()) return;
    let cnt = 0;
    for (const f of model.fgRows) {
      if (f.bomId && f.basePrice > 0 && f.whatIfDelta > 0.01 && f.marginTrue != null && f.marginTrue > 0) {
        const p = priceForMargin(f.whatIfUnit, f.marginTrue);
        if (p != null && p > f.basePrice) {
          state.stagedChanges[f.id] = { ...(state.stagedChanges[f.id] || {}), basePrice: p };
          cnt++;
        }
      }
    }
    commitSharedChange(true);
    toast(`Staged ${cnt} US Foods price updates to hold current margins under simulation.`, 'green');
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

  // Queue Modal events
  document.getElementById('btnClearQueue').addEventListener('click', () => {
    state.stagedChanges = {};
    commitSharedChange(true);
    document.getElementById('queueModal').hidden = true;
    toast('Cleared staged Wherefour queue.');
  });
  document.getElementById('btnDownloadPlan').addEventListener('click', () => {
    const plan = buildPushPlan(state.catalog, model, state.stagedChanges, state.settings);
    exportPushPlanJson(plan);
    toast('Exported wherefour-update-plan.json (ready for Antigravity /browser).', 'green');
  });
  document.getElementById('btnExecutePush').addEventListener('click', runConfirmedPush);

  // Bridge Modal delegated events
  document.getElementById('bridgeModalBody').addEventListener('click', async (e) => {
    if (e.target.id === 'btnModalPullLive') {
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
    } else if (e.target.id === 'btnModalExportPlan') {
      const plan = buildPushPlan(state.catalog, model, state.stagedChanges, state.settings);
      exportPushPlanJson(plan);
      toast('Exported Staged Push Plan JSON.', 'green');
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
      state.settings.editPin = (document.getElementById('inpEditPin').value || '5313').trim();
      commitSharedChange(true);
      toast('Saved thresholds & PIN!', 'green');
    }
  });

  // PIN Form
  document.getElementById('pinForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const entered = document.getElementById('pinInput').value.trim();
    if (entered === String(state.settings.editPin || '5313')) {
      prefs.editUnlocked = true;
      saveLocalPrefs(prefs);
      document.getElementById('pinModal').hidden = true;
      renderAll();
      toast('Edit mode unlocked!', 'green');
    } else {
      document.getElementById('pinError').hidden = false;
    }
  });

  // Bulk Floor Modal
  document.getElementById('floorModalBody').addEventListener('change', (e) => {
    if (e.target.id === 'inpFloorPct') {
      renderFloorModalBody(Math.max(5, Math.min(80, Number(e.target.value) || 35)));
    }
  });
  document.getElementById('btnApplyFloor').addEventListener('click', () => {
    for (const r of floorPreviewRows) {
      state.stagedChanges[r.id] = { ...(state.stagedChanges[r.id] || {}), basePrice: r.newPrice };
    }
    commitSharedChange(true);
    document.getElementById('floorModal').hidden = true;
    toast(`Staged ${floorPreviewRows.length} US Foods price updates to meet margin floor.`, 'green');
  });

  // Add Account Form
  document.getElementById('accountsModalBody').addEventListener('submit', (e) => {
    if (e.target.id !== 'addAccountForm') return;
    e.preventDefault();
    if (!requireEditUnlocked()) return;
    const name = document.getElementById('inpNewAcctName').value.trim();
    const color = document.getElementById('inpNewAcctColor').value || '#0d9488';
    if (!name) return;
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || ('acct-' + Date.now().toString(36));
    if (state.accounts.some((a) => a.id === slug)) {
      toast('An account with that name already exists.', 'red');
      return;
    }
    state.accounts.push({
      id: slug,
      name,
      shortName: name.length > 12 ? name.slice(0, 11) + '…' : name,
      isDefault: false,
      color,
      wfTierId: null,
    });
    commitSharedChange(true);
    openAccountsModal();
    toast(`Added account "${name}"!`, 'green');
  });

  // Escape closes drawer or open modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    document.querySelectorAll('.modal-backdrop').forEach((m) => { m.hidden = true; });
    if (openDrawerFgId != null) closeDrawer();
  });
}

init();
