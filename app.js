/* ==========================================================================
   FINISHED GOODS MARGINS & COST WORKBENCH — MAIN CONTROLLER
   Authentic Gourmet BakeShop · Omarchy White PWA
   ========================================================================== */

import {
  DEFAULT_ACCOUNTS,
  DEFAULT_SETTINGS,
  DEFAULT_FORECAST_ASSUMPTIONS,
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
  minPriceForMargin,
  minPriceForProfitPerHr,
  computeOptimalPriceForItem,
  capUpperPrice,
  marginPct,
  roundTo,
  mergeSalesOrders,
  parseWherefourOrdersCsv,
  computeProfitsModel,
  buildAccountCatalogFromSales,
  computeForecastPlan,
  generatePricePlaybook,
  applyCustomPlanningRule,
  previewCustomPlanningRule,
  applyCustomRulesStack,
  solveStrategyDial,
  solveGoalSeekPlan,
  computeMultiAccountDispersion,
  selectDispersionRows,
  buildMultiAccountFixDeltas,
} from './engine.js';

import {
  buildMultiAccountDispersionSvg,
  buildMiniDispersionBarSvg,
  buildDispersionTooltipHtml,
  buildPriceFixChecklistText,
  priceSourceLabel,
} from './dispersion-chart.js';

import {
  COST_BUCKET_META,
  METRIC_META as EXPLORE_METRIC_META,
  EXPLORE_METRIC_OPTIONS,
  EXPLORE_PRESETS,
  fmtMetricVal as fmtExploreVal,
  pointInPolygon as explorePointInPolygon,
  buildExploreSkus,
  summarizeExploreCohort,
  buildExploreScatterSvg,
  buildExploreTooltipHtml,
  exportExploreSvgToPng,
} from './explore-studio.js';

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
import { WherefourBridgeClient, exportMarginsCsv, exportProfitsCsv, exportPlanningCsv, downloadTextFile } from './bridge.js';

/* ---------- State & Runtime ---------- */

let state = null;      // Shared persisted state (catalog, accounts, accountPrices, accountCatalogs, salesOrders, ignoredIds, notes, settings, history, pushLogs)
let prefs = loadLocalPrefs();
let model = null;      // Derived computeModel(state.catalog, ...)
let profitsModel = null; // Derived computeProfitsModel(state.catalog, model, state.salesOrders, ...)
let planModel = null;  // Derived computeForecastPlan(state.catalog, model, profitsModel, ...)
let dispersionModel = null; // Derived computeMultiAccountDispersion(state.catalog, model, profitsModel, ...)
let whatIfCosts = {};  // Ephemeral global simulation overrides: { [invId]: number }
let whatIfPriceDeltas = {}; // Ephemeral global price overrides: { [fgId]: deltaPerCase }
let whatIfAccountPriceDeltas = {}; // Ephemeral per-account price overrides: { [fgId]: { [accountId]: deltaPerCase } }
let whatIfProductSims = {}; // Ephemeral global per-FG recipe/yield/labor/volume overrides: { [fgId]: { batchYield, bakeryHrsBatch, pkgHrsBatch, lineOverrides, simCases } }
let forecastAssumptions = structuredClone(DEFAULT_FORECAST_ASSUMPTIONS); // Global "Assume That" volume sensitivity & per-SKU stop/elasticity overrides
let simEnabled = true; // Global ON/OFF toggle so user can A/B compare Baseline vs Simulation without resetting
let openDrawerFgId = null;
let drawerHighlightAccountId = null;
let expandedMultiAcctKeys = new Set();
let dispUi = {
  metric: 'margin',        // 'margin' | 'price'
  filterMode: 'gaps',      // 'gaps' | 'shared' | 'below_floor'
  sortMode: 'spread_pts',  // 'spread_pts' | 'spread_usd' | 'lowest_margin' | 'lift' | 'volume' | 'name'
  showAll: false,
};
let selectedWhereUsedId = null;
let auditWipFilter = 'drifted';
let auditFgFilter = 'drifted';
let whereUsedFilter = 'all';
let whereUsedSortBy = 'spend';
let whereUsedSortDir = 'desc';
let drawerExpandedNodes = new Set();
let showInactiveRows = false;
let profitsSearchQuery = '';
let showProfitsGuide = false;
let planningSearchQuery = '';
let showPlanningGuide = false;
let planningSelectedIds = new Set();
let planningModalTab = 'stress'; // 'stress' | 'spread' | 'customers' | 'compare'
let planningHistMetric = 'rev';  // 'rev' | 'skus'
let labExploreState = {
  presetId: 'vol_margin',
  xMetric: 'cases',
  yMetric: 'margin',
  sizeMetric: 'revenue',
  colorBy: 'band',
  xLog: true,
  yLog: false,
  clampOutliers: true,
  brushMode: 'box', // 'box' | 'lasso'
  showIsoCurves: true,
  showGhostVectors: true,
  showLabels: true,
  quickCohort: '', // '' | 'under_floor' | 'losers' | 'high_vol_thin' | 'multi_gap' | 'changed'
  search: '',
  brushedFgIds: null,
  selectedFgId: null,
};
let lastExploreRenderMeta = null;
let lastExploreSkusById = new Map();
let lastExploreCanvasSize = { w: 0, h: 0 };
let exploreResizeObserver = null;
let exploreResizeRaf = 0;
let activePlaybookId = '';
let activePlaybookLabel = '';
let optState = {
  mode: 'margin',           // 'margin' | 'profit' | 'fairness'
  dialPct: 0,               // 0..100 (% strength along active Strategy Dial mode)
  accountScope: 'all',      // 'all' | specific accountId
  profitScope: 'red',       // 'red' | 'all'
  fairnessProtect: true,    // Protect Profit ON/OFF in Fairness mode
};
let showSavedPlansDrawer = false;
let compareUseLiveElasticity = false;
let labShockState = {
  ingPkgPct: 0,             // -15..+25 (% blanket RM/PKG cost test shock)
  wageDeltaHr: 0,           // -2..+6 ($/hr Bakery/Pkg wage test shock)
  baseCostSnapshot: null,   // Preserves manual Inventory Use edits while testing shocks
  goalMode: 'margin',       // 'margin' | 'profit_lift'
  goalMarginPct: 45,
  goalProfitLift: 25000,
};
let pausedSimFgIds = new Set(); // Per-SKU ON/OFF pause toggles inside Modified/Stopped section
let pausedSimCostIds = new Set(); // Per-input ON/OFF pause toggles inside Inventory Use
let pinnedTopFgIds = new Set(); // Individual rows pushed to top when Auto-Pin Top is OFF (Planning)
let unpinnedTopFgIds = new Set(); // Individual rows restored back to natural row when Auto-Pin Top is ON (Planning)
let planningFrozenOrder = null; // Map<fgId, index> — keeps row positions static during edits until user explicitly sorts
let planningOrderContextKey = '';
let wuPinnedTopIds = new Set();
let wuUnpinnedTopIds = new Set();
let wuFrozenOrder = null;
let wuOrderContextKey = '';
let profitsPinnedIds = new Set();
let profitsUnpinnedIds = new Set();
let profitsFrozenOrder = null;
let profitsOrderContextKey = '';
let marginsPinnedKeys = new Set();
let marginsUnpinnedKeys = new Set();
let marginsFrozenOrder = null;
let marginsOrderContextKey = '';
let playbookBaseDeltas = {};
let playbookBaseOverrides = {};
let manualPriceDeltas = {};
let manualItemOverrides = {};
let excludedRuleFgIds = new Set();
let customRuleSeq = 0;
function makeDraftCustomRule(floorVal = 40) {
  return {
    id: 'cr_' + (++customRuleSeq),
    applied: false,
    enabled: true,
    accountScope: 'all',
    target: 'margin_below',
    targetValue: floorVal,
    action: 'floor_margin',
    value: floorVal,
    selectedIds: [],
    matchedCount: 0,
  };
}
function normalizeCustomRule(rule, floorVal = 40, ceilVal = 65) {
  const r = { ...rule };
  r.accountScope = r.accountScope || 'all';
  if (r.target === 'negative') {
    r.target = 'margin_below';
    r.targetValue = 0;
  } else if (r.target === 'top10_drags') {
    r.target = 'top_drags';
    if (r.targetValue == null) r.targetValue = 10;
  } else if (r.target === 'red') {
    r.target = 'margin_below';
    if (r.targetValue == null) r.targetValue = floorVal;
  } else if (r.target === 'high') {
    r.target = 'margin_above';
    if (r.targetValue == null) r.targetValue = 60;
  } else if (r.target === 'extreme') {
    r.target = 'margin_above';
    if (r.targetValue == null) r.targetValue = 70;
  } else if (r.target === 'low_profit_hr') {
    r.target = 'profit_hr_below';
    if (r.targetValue == null) r.targetValue = 25;
  } else if (r.target === 'watch') {
    r.target = 'margin_below';
    if (r.targetValue == null) r.targetValue = Math.max(floorVal + 5, 45);
  }
  if (r.target === 'margin_below' && r.targetValue == null) r.targetValue = floorVal;
  if (r.target === 'margin_above' && r.targetValue == null) r.targetValue = ceilVal;
  if (r.target === 'profit_hr_below' && r.targetValue == null) r.targetValue = 35;
  if (r.target === 'top_drags' && (r.targetValue == null || Number(r.targetValue) <= 0)) r.targetValue = 5;
  if (r.action === 'optimize') {
    r.action = 'floor_margin';
    if (r.value == null || Number(r.value) <= 0) r.value = floorVal;
  } else if (r.action === 'pct') {
    const v = Number(r.value) || 0;
    r.action = v < 0 ? 'pct_down' : 'pct_up';
    r.value = Math.abs(v);
  } else if (r.action === 'dollar') {
    const v = Number(r.value) || 0;
    r.action = v < 0 ? 'dollar_down' : 'dollar_up';
    r.value = Math.abs(v);
  }
  if (r.action === 'floor_profit_hr' && (r.value == null || Number(r.value) < 0)) r.value = 35;
  return r;
}
let customRules = [makeDraftCustomRule(40)];
let openInsightsModalMode = null; // null | 'mix' | 'leaders'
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

function accountDisplayLabel(acc) {
  if (!acc) return '';
  const sn = String(acc.shortName || '').trim();
  const nm = String(acc.name || '').trim();
  if (sn && /\./.test(sn) && nm && nm.length <= 15) return nm;
  return sn || nm;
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

function getPlanningFloorMargin() {
  const custom = Number(prefs?.planningFloorMargin);
  if (Number.isFinite(custom) && custom >= 5 && custom <= 80) return custom;
  return state?.settings?.redThreshold || 40;
}

function getPlanningCeilingMargin() {
  const floor = getPlanningFloorMargin();
  const v = Number(prefs?.planningMaxMargin);
  if (Number.isFinite(v) && v >= 20 && v <= 90) return Math.max(floor, v);
  return Math.max(floor, 45);
}

function getActiveMaxMargin() {
  if (prefs?.planningMaxMarginEnabled === false) return 0;
  return getPlanningCeilingMargin();
}

function hasSavedAccountPriceSims() {
  return Object.values(whatIfAccountPriceDeltas).some(
    (m) => m && Object.values(m).some((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005)
  );
}

function hasSavedSimulations() {
  return (
    Object.keys(whatIfCosts).length > 0 ||
    Object.keys(whatIfPriceDeltas).length > 0 ||
    hasSavedAccountPriceSims() ||
    Object.keys(whatIfProductSims).length > 0 ||
    Object.keys(forecastAssumptions.itemOverrides || {}).length > 0 ||
    customRules.some((r) => r.applied)
  );
}

function isProfitProductAffectedNow(r) {
  return Boolean(
    r.isPriceOverridden ||
    r.volumeSource === 'drop' ||
    r.volumeSource === 'elasticity' ||
    Math.abs(r.whatIfProfitDelta || 0) >= 0.01 ||
    Math.abs((r.unitCost ?? 0) - (r.baseUnitCost ?? 0)) >= 0.005 ||
    Math.abs((r.casesSold ?? 0) - (r.baseCasesSold ?? 0)) >= 0.05 ||
    Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, r.fgId) ||
    Boolean(whatIfAccountPriceDeltas[r.fgId] && Object.keys(whatIfAccountPriceDeltas[r.fgId]).length > 0) ||
    Object.prototype.hasOwnProperty.call(whatIfProductSims, r.fgId) ||
    Object.prototype.hasOwnProperty.call(forecastAssumptions.itemOverrides || {}, r.fgId)
  );
}

function recompute() {
  // Normalize abbreviated shortNames containing a period when the full name is already concise
  for (const acc of state?.accounts || []) {
    if (acc && !acc.isDefault && acc.shortName && /\./.test(acc.shortName) && acc.name && acc.name.length <= 15) {
      acc.shortName = acc.name;
    }
  }
  // Strictly read-only toward Wherefour: allows ephemeral global simulation overrides, never staged Wherefour writes
  const activeCosts = {};
  const activePriceDeltas = {};
  const activeAccountPriceDeltas = {};
  const activeProductSims = {};
  const activeItemOverrides = {};
  if (simEnabled) {
    for (const [k, v] of Object.entries(whatIfCosts)) {
      if (!pausedSimCostIds.has(Number(k))) activeCosts[k] = v;
    }
    for (const [k, v] of Object.entries(whatIfPriceDeltas)) {
      if (!pausedSimFgIds.has(Number(k))) activePriceDeltas[k] = v;
    }
    for (const [k, accMap] of Object.entries(whatIfAccountPriceDeltas)) {
      if (!pausedSimFgIds.has(Number(k)) && accMap && Object.keys(accMap).length > 0) {
        activeAccountPriceDeltas[k] = { ...accMap };
      }
    }
    for (const [k, v] of Object.entries(whatIfProductSims)) {
      if (!pausedSimFgIds.has(Number(k))) activeProductSims[k] = v;
    }
    for (const [k, v] of Object.entries(forecastAssumptions.itemOverrides || {})) {
      if (!pausedSimFgIds.has(Number(k))) activeItemOverrides[k] = v;
    }
  }
  forecastAssumptions.maxMarginPct = getActiveMaxMargin();
  const activeForecast = simEnabled ? { ...forecastAssumptions, itemOverrides: activeItemOverrides } : null;
  model = computeModel(state.catalog, {
    whatIfCosts: activeCosts,
    whatIfPriceDeltas: activePriceDeltas,
    whatIfAccountPriceDeltas: activeAccountPriceDeltas,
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
    whatIfAccountPriceDeltas: activeAccountPriceDeltas,
    whatIfProductSims: activeProductSims,
    forecastAssumptions: activeForecast,
    settings: state.settings,
  });
  // Always compute full-account sales breakdown for dispersion so viewing a single account pill
  // still knows what OTHER accounts buy each product!
  const allAccountsProfitsForDisp =
    (prefs.accountView || 'all') === 'all'
      ? profitsModel
      : computeProfitsModel(state.catalog, model, state.salesOrders || [], {
          period: prefs.profitPeriod || '12m',
          includeOpen: Boolean(prefs.profitIncludeOpen),
          accountView: 'all',
          hiddenAccountIds: hiddenAcctIds,
          whatIfPriceDeltas: activePriceDeltas,
          whatIfAccountPriceDeltas: activeAccountPriceDeltas,
          whatIfProductSims: activeProductSims,
          forecastAssumptions: activeForecast,
          settings: state.settings,
        });
  dispersionModel = computeMultiAccountDispersion(state.catalog, model, allAccountsProfitsForDisp, {
    settings: state.settings,
    redThreshold: state.settings.redThreshold,
    hiddenAccountIds: hiddenAcctIds,
    simEnabled,
    whatIfPriceDeltas: activePriceDeltas,
    whatIfAccountPriceDeltas: activeAccountPriceDeltas,
    pausedFgIds: pausedSimFgIds,
    salesOrders: state.salesOrders || [],
  });
  planModel = computeForecastPlan(state.catalog, model, profitsModel, {
    settings: state.settings,
    floorMargin: getPlanningFloorMargin(),
    assumptions: forecastAssumptions,
    whatIfCosts,
    whatIfPriceDeltas,
    whatIfProductSims,
    pausedFgIds: pausedSimFgIds,
    simEnabled,
    ceilingMargin: getPlanningCeilingMargin(),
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
  whatIfAccountPriceDeltas = {};
  whatIfProductSims = {};
  forecastAssumptions.itemOverrides = {};
  pausedSimFgIds = new Set();
  pausedSimCostIds = new Set();
  pinnedTopFgIds = new Set();
  unpinnedTopFgIds = new Set();
  planningFrozenOrder = null;
  wuPinnedTopIds = new Set();
  wuUnpinnedTopIds = new Set();
  wuFrozenOrder = null;
  profitsPinnedIds = new Set();
  profitsUnpinnedIds = new Set();
  profitsFrozenOrder = null;
  marginsPinnedKeys = new Set();
  marginsUnpinnedKeys = new Set();
  marginsFrozenOrder = null;
  playbookBaseDeltas = {};
  playbookBaseOverrides = {};
  manualPriceDeltas = {};
  manualItemOverrides = {};
  excludedRuleFgIds = new Set();
  customRules = [makeDraftCustomRule(getPlanningFloorMargin())];
  activePlaybookId = '';
  activePlaybookLabel = '';
  optState = {
    mode: optState.mode || 'margin',
    dialPct: 0,
    accountScope: 'all',
    profitScope: optState.profitScope || 'red',
    fairnessProtect: optState.fairnessProtect !== false,
  };
  labShockState.ingPkgPct = 0;
  labShockState.wageDeltaHr = 0;
  labShockState.baseCostSnapshot = null;
  simEnabled = true;
  if (prefs.planningFilter === 'stopped' || prefs.planningFilter === 'changed') {
    prefs.planningFilter = 'all';
    saveLocalPrefs(prefs);
  }
  cachedAffectedProfitFgIds = new Set();
  cachedAffectedProfitCustIds = new Set();
  recompute();
  renderAll();
  toast('Reset all simulations.');
}

function setGlobalPriceDelta(fgId, delta) {
  const id = Number(fgId);
  const clean = roundTo(Number(delta) || 0, 2);
  if (Math.abs(clean) < 0.005) delete whatIfPriceDeltas[id];
  else whatIfPriceDeltas[id] = clean;
  simEnabled = true;
  recompute();
  renderAll();
}

function setAccountPriceDelta(fgId, accountId, delta) {
  const id = Number(fgId);
  const aid = String(accountId || '');
  if (!Number.isFinite(id) || !aid) return;
  const clean = roundTo(Number(delta) || 0, 2);
  if (!whatIfAccountPriceDeltas[id]) whatIfAccountPriceDeltas[id] = {};
  if (Math.abs(clean) < 0.005) {
    delete whatIfAccountPriceDeltas[id][aid];
    if (Object.keys(whatIfAccountPriceDeltas[id]).length === 0) delete whatIfAccountPriceDeltas[id];
  } else {
    whatIfAccountPriceDeltas[id][aid] = clean;
  }
  simEnabled = true;
  recompute();
  renderAll();
}

function setAccountTargetPrice(fgId, accountId, targetPrice) {
  const id = Number(fgId);
  const item = dispersionModel?.byFgId?.get(id);
  const tier = item?.tiers?.find((t) => t.accountId === accountId);
  if (!tier || !Number.isFinite(targetPrice)) return;
  const cleanPrice = Math.max(0, roundTo(targetPrice, 2));
  const gDelta = Number(whatIfPriceDeltas[id]) || 0;
  setAccountPriceDelta(id, accountId, cleanPrice - tier.basePrice - gDelta);
}

function applyMultiAccountFix(items, mode = 'align_highest', label = '') {
  const { patch, updatedSkus, updatedAccounts } = buildMultiAccountFixDeltas(items, mode, {
    redThreshold: state.settings.redThreshold,
    whatIfPriceDeltas,
  });
  if (updatedAccounts === 0) {
    toast(
      mode === 'lift_floor'
        ? `No multi-account tiers are currently under ${state.settings.redThreshold}%.`
        : 'All accounts in this list are already aligned at the top price!',
      ''
    );
    return;
  }
  for (const [fgIdStr, accMap] of Object.entries(patch)) {
    const fid = Number(fgIdStr);
    whatIfAccountPriceDeltas[fid] = { ...(whatIfAccountPriceDeltas[fid] || {}), ...accMap };
  }
  simEnabled = true;
  recompute();
  renderAll();
  const profDelta = profitsModel?.hasFilteredSales ? profitsModel.whatIfProfitDelta : 0;
  const profStr = Math.abs(profDelta) >= 1 ? ` · Profit ${fmtSignedUsd(profDelta, 0)}` : '';
  toast(`${label || 'Multi-account sim applied'}: ${updatedAccounts} account ${updatedAccounts === 1 ? 'price' : 'prices'} across ${updatedSkus} ${updatedSkus === 1 ? 'product' : 'products'}${profStr}`, 'green');
}

function updateGlobalProductSim(fgId, updater) {
  const id = Number(fgId);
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
  // Migrate legacy un-customized 30% default redThreshold to the new 40% minimum margin default
  if (s.settings && s.settings.redThreshold === 30 && !s.settings.redThresholdCustomized) {
    s.settings.redThreshold = 40;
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
  if (!['margins', 'profits', 'audit', 'whatif', 'whereused', 'planning', 'history'].includes(prefs.activeTab)) {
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
    navigator.serviceWorker.register('./sw.js?v=15').catch(() => {});
  }
}

/* ---------- Render Master ---------- */

function syncViewportHeights() {
  const mainEl = document.querySelector('.main-content');
  const tab = prefs?.activeTab;
  const isDesktop = window.innerWidth > 720;
  const isLockedTab = isDesktop && (tab === 'margins' || tab === 'profits' || tab === 'whereused' || tab === 'planning');
  mainEl?.classList.toggle('viewport-locked', isLockedTab);

  // 1. Margins scroll viewport
  const marginsVp = document.getElementById('marginsScrollViewport');
  const marginsCard = document.getElementById('marginsTableCard');
  const multiList = document.getElementById('multiGroupList');
  const inactiveSec = document.getElementById('inactiveSection');
  if (marginsVp) {
    const isMarginsLocked = isDesktop && tab === 'margins';
    const isSingleCardMode =
      isMarginsLocked &&
      Boolean(marginsCard && !marginsCard.hidden) &&
      Boolean(!multiList || multiList.hidden) &&
      Boolean(!inactiveSec || inactiveSec.hidden);
    const isGroupedMode =
      isMarginsLocked &&
      Boolean(multiList && !multiList.hidden);
    marginsVp.classList.toggle('single-card-mode', isSingleCardMode);
    marginsVp.classList.toggle('grouped-mode', isGroupedMode);
    if (isMarginsLocked) {
      const top = marginsVp.getBoundingClientRect().top;
      const avail = Math.max(260, Math.floor(window.innerHeight - top - 12));
      marginsVp.style.height = `${avail}px`;
      if (marginsCard) {
        marginsCard.style.height = isSingleCardMode ? `${avail}px` : '';
      }
    } else {
      marginsVp.style.height = '';
      if (marginsCard) marginsCard.style.height = '';
    }
  }

  // 2. Profits fixed-window table card
  const profitsCard = document.getElementById('profitsTableCard');
  if (profitsCard) {
    if (isDesktop && tab === 'profits') {
      const top = profitsCard.getBoundingClientRect().top;
      const avail = Math.max(240, Math.floor(window.innerHeight - top - 12));
      profitsCard.style.height = `${avail}px`;
    } else {
      profitsCard.style.height = '';
    }
  }

  // 3. Inventory Use fixed-window table card
  const wuCard = document.getElementById('wuTableCard');
  if (wuCard) {
    if (isDesktop && tab === 'whereused') {
      const top = wuCard.getBoundingClientRect().top;
      const avail = Math.max(240, Math.floor(window.innerHeight - top - 12));
      wuCard.style.height = `${avail}px`;
    } else {
      wuCard.style.height = '';
    }
  }

  // 4. Forecasting & Planning fixed-window table card
  const planCard = document.getElementById('planningTableCard');
  if (planCard) {
    if (isDesktop && tab === 'planning') {
      const top = planCard.getBoundingClientRect().top;
      const avail = Math.max(195, Math.floor(window.innerHeight - top - 12));
      planCard.style.height = `${avail}px`;
    } else {
      planCard.style.height = '';
    }
  }
}

function renderAll() {
  renderTopBar();
  renderSimBanner();
  renderKpis();
  renderActiveTab();
  syncViewportHeights();
  if (openDrawerFgId != null) renderDrawer(openDrawerFgId);
  if (openInsightsModalMode && !document.getElementById('insightsModal')?.hidden) {
    renderInsightsModal();
  }
  if (!document.getElementById('planningModal')?.hidden) {
    renderPlanningModal();
  }
  if (!document.getElementById('exploreModal')?.hidden) {
    if (document.getElementById('exCanvasMount')) refreshExploreModalLive();
    else renderExploreModal();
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
  document.getElementById('appTopbar')?.classList.toggle('admin-mode', Boolean(prefs.editUnlocked));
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
  const topbarSimWrap = document.getElementById('topbarSimControls');
  const topbarSimToggle = document.getElementById('btnTopbarSimToggle');
  const modalSimToggle = document.getElementById('btnModalSimToggle');
  const modalSimReset = document.getElementById('btnModalSimReset');
  const exploreSimToggle = document.getElementById('btnExploreSimToggle');
  const exploreSimReset = document.getElementById('btnExploreSimReset');
  const topbar = document.querySelector('.topbar');
  const hasSaved = hasSavedSimulations();

  if (topbarSimWrap) topbarSimWrap.hidden = !hasSaved;
  if (topbarSimToggle) {
    topbarSimToggle.textContent = simEnabled ? 'Sim: ON' : 'Sim: OFF';
    topbarSimToggle.classList.toggle('on', simEnabled);
    topbarSimToggle.classList.toggle('off', !simEnabled);
  }
  if (modalSimToggle) {
    modalSimToggle.hidden = !hasSaved;
    modalSimToggle.textContent = simEnabled ? 'Sim: ON' : 'Sim: OFF';
    modalSimToggle.classList.toggle('on', simEnabled);
    modalSimToggle.classList.toggle('off', !simEnabled);
  }
  if (modalSimReset) {
    modalSimReset.hidden = !hasSaved;
  }
  if (exploreSimToggle) {
    exploreSimToggle.hidden = !hasSaved;
    exploreSimToggle.textContent = simEnabled ? 'Sim: ON' : 'Sim: OFF';
    exploreSimToggle.classList.toggle('on', simEnabled);
    exploreSimToggle.classList.toggle('off', !simEnabled);
  }
  if (exploreSimReset) {
    exploreSimReset.hidden = !hasSaved;
  }
  topbar?.classList.toggle('sim-active', hasSaved && simEnabled);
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
      : accountDisplayLabel(state.accounts.find((a) => a.id === prefs.accountView)) || 'All';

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

  const lowLblEl = document.getElementById('kpiLowLabel');
  if (lowLblEl) lowLblEl.textContent = `Under ${redTh}% Alert`;
  const watchLblEl = document.getElementById('kpiWatchLabel');
  if (watchLblEl) watchLblEl.textContent = `Watch (${redTh}–${yelTh}%)`;
  const healthyLblEl = document.getElementById('kpiHealthyLabel');
  if (healthyLblEl) healthyLblEl.textContent = `Healthy (≥ ${yelTh}%)`;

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

  const dispSum = dispersionModel?.summary;
  const visibleMultiAcctCount = dispSum
    ? dispSum.multiCount
    : model.accountMarginRows.filter(
        (ar) => !ar.isDefaultAccount && !ar.fg.isIgnored && isAccountVisibleInCurrentMode(ar.accountId)
      ).length;
  document.getElementById('kpiAccountCount').textContent = String(visibleMultiAcctCount);
  const kpiAcctSub = document.getElementById('kpiAccountSub');
  if (kpiAcctSub && dispSum) {
    if (dispSum.discrepancyCount > 0) {
      kpiAcctSub.textContent = `${dispSum.discrepancyCount} w/ price gap · up to Δ ${dispSum.maxSpreadPts.toFixed(1)} pt`;
    } else if (dispSum.multiCount > 0) {
      kpiAcctSub.textContent = `${dispSum.multiCount} shared · all priced evenly`;
    } else {
      kpiAcctSub.textContent = 'Same std cost · own margin';
    }
  }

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
  else if (prefs.activeTab === 'planning') renderPlanningTab();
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
        <span>${esc(accountDisplayLabel(acc))}</span>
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

/* ---------- Multi-Account Price Dispersion UI Builders & Tooltip ---------- */

function showDispTooltip(fgId, accountId, clientX, clientY) {
  const tip = document.getElementById('dispTooltip');
  const item = dispersionModel?.byFgId?.get(Number(fgId));
  if (!tip || !item) return;
  tip.innerHTML = buildDispersionTooltipHtml(item, accountId || null, state.settings);
  tip.hidden = false;
  tip.setAttribute('aria-hidden', 'false');
  const pad = 14;
  const rect = tip.getBoundingClientRect();
  let left = clientX + 14;
  let top = clientY + 14;
  if (left + rect.width > window.innerWidth - pad) left = Math.max(pad, clientX - rect.width - 14);
  if (top + rect.height > window.innerHeight - pad) top = Math.max(pad, clientY - rect.height - 14);
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(top)}px`;
}

function hideDispTooltip() {
  const tip = document.getElementById('dispTooltip');
  if (!tip) return;
  tip.hidden = true;
  tip.setAttribute('aria-hidden', 'true');
}

function buildMultiAccountBadgeHtml(fgId, expandKey = null) {
  const item = dispersionModel?.byFgId?.get(Number(fgId));
  if (!item || !item.isMultiAccount) return '';
  const key = expandKey || `fg:${item.fgId}`;
  const isOpen = expandedMultiAcctKeys.has(key);
  const summaryTip = item.tiers
    .map((t) => `${t.accountShort}: ${fmtUsd(t.simPrice)} (${t.simMargin != null ? fmtPct(t.simMargin, 1) : '—'})`)
    .join(' · ');
  const chevron = `<span class="ma-chev" aria-hidden="true">${isOpen ? '▴' : '▾'}</span>`;
  if (item.hasPriceGap) {
    return `<button type="button" class="ma-badge ma-btn ma-red${isOpen ? ' is-open' : ''}" data-toggle-ma="${esc(key)}" aria-expanded="${isOpen}" title="Click to ${isOpen ? 'hide' : 'show'} all ${item.tierCount} accounts &amp; prices (${esc(summaryTip)}) · Gap: Δ ${fmtUsd(item.spreadUsd)} / ${item.spreadPts.toFixed(1)} pt">${item.tierCount} accts · Δ ${item.spreadPts.toFixed(1)} pt ${chevron}</button>`;
  }
  return `<button type="button" class="ma-badge ma-btn ma-blue${isOpen ? ' is-open' : ''}" data-toggle-ma="${esc(key)}" aria-expanded="${isOpen}" title="Click to ${isOpen ? 'hide' : 'show'} all ${item.tierCount} accounts &amp; prices — all at ${fmtUsd(item.maxPrice)} (${esc(summaryTip)})">${item.tierCount} accts ${chevron}</button>`;
}

function buildMultiAccountMiniChipsHtml(fgId, expandKey = null, activeAccountId = null) {
  const item = dispersionModel?.byFgId?.get(Number(fgId));
  if (!item || !item.isMultiAccount) return '';
  const key = expandKey || `fg:${item.fgId}`;
  const isOpen = expandedMultiAcctKeys.has(key);
  const redTh = state.settings.redThreshold;
  return `<div class="acct-chip-row ma-expand-tray" data-ma-tray="${esc(key)}"${isOpen ? '' : ' hidden'}>${item.tiers.map((t) => {
    const lowCls = t.simMargin != null && t.simMargin < redTh ? ' ma-chip-low' : '';
    const curCls = activeAccountId && t.accountId === activeAccountId ? ' ma-chip-current' : '';
    const casesStr = t.cases > 0 ? ` · ${fmtQty(t.cases)}cs` : '';
    const tip = `${t.accountName} (${priceSourceLabel(t.priceSource)}): ${fmtUsd(t.simPrice)}/cs → ${fmtPct(t.simMargin, 1)} margin${t.cases > 0 ? ` · ${fmtQty(t.cases)} cases` : ''}${t.vsHighestUsd < -0.04 ? ` · ${fmtSignedUsd(t.vsHighestUsd)} vs ${item.highestTier.accountShort}` : ''} · Click to inspect & adjust`;
    return `<button type="button" class="acct-mini ma-chip-btn${lowCls}${curCls}" data-open-ma-acct="${item.fgId}:${esc(t.accountId)}" style="border-left:3px solid ${esc(t.accountColor)}" title="${esc(tip)}">${esc(t.accountShort)} ${fmtUsd(t.simPrice)} · <strong>${fmtPct(t.simMargin, 0)}</strong>${casesStr}</button>`;
  }).join('')}</div>`;
}

function buildDispersionWorkspaceHtml(context = 'margins', rows = []) {
  const disp = dispersionModel;
  if (!disp) return '';
  const redTh = state.settings.redThreshold;
  const yelTh = state.settings.yellowThreshold;
  const allMulti = disp.multiRows || [];
  const gapsAll = allMulti.filter((r) => r.hasPriceGap || r.hadBasePriceGap);
  const belowFloorAll = allMulti.filter((r) => r.hasBelowFloor);
  const shownGaps = rows.filter((r) => r.hasPriceGap);
  const shownBelowFloor = rows.filter((r) => r.hasBelowFloor);
  const totalLift = rows.reduce((s, r) => s + (r.alignToHighestProfitLift || 0), 0);
  const floorLift = rows.reduce((s, r) => s + (r.liftFloorProfitLift || 0), 0);
  const hasAnySales = rows.some((r) => r.simCases > 0);
  const chartLimit = dispUi.showAll ? Math.max(rows.length, 24) : 24;
  const chartWidth = Math.min(1120, Math.max(660, (document.getElementById('marginsScrollViewport')?.clientWidth || document.getElementById('profitsBody')?.clientWidth || 980) - 36));

  const svgHtml = buildMultiAccountDispersionSvg(rows, {
    width: chartWidth,
    metric: dispUi.metric,
    redThreshold: redTh,
    yellowThreshold: yelTh,
    limit: chartLimit,
    selectedFgId: openDrawerFgId,
    showLiftCol: hasAnySales,
  });

  const visibleAccounts = disp.visibleAccounts || [];

  const cardsHtml = rows.length
    ? rows.map((item) => {
        const fg = item.fg;
        const simCls = item.hasAccountPriceSim ? ' mg-sim-active' : '';
        const gapPill = item.hasPriceGap
          ? `<span class="ma-badge ${item.hasBelowFloor ? 'ma-red' : 'ma-amber'}">Gap Δ ${fmtUsd(item.spreadUsd)} · ${item.spreadPts.toFixed(1)} pt</span>`
          : `<span class="ma-badge ma-even">Aligned (Δ $0.00)</span>`;
        const oppBadge = item.alignToHighestProfitLift >= 1
          ? `<span class="disp-opp-pill" title="Estimated profit gain over current sales window if lower-priced accounts are raised to ${fmtUsd(item.maxPrice)}">+${fmtCompactUsd(item.alignToHighestProfitLift)} if aligned</span>`
          : '';
        return `
          <div class="multi-group-card disp-item-card${simCls}" data-fg-id="${item.fgId}">
            <div class="mg-head">
              <div class="mg-head-left">
                <span class="mg-title">${esc(item.name)}</span>
                ${item.sku ? `<span class="sku-tag">${esc(item.sku)}</span>` : ''}
                <span class="count-chip">${item.tierCount} accounts</span>
                ${gapPill}
                ${oppBadge}
              </div>
              <div class="mg-head-right" data-stop-drawer="1">
                <span class="mg-cost-tag">Shared Cost: <strong>${fmtUsd(item.simCost)}</strong> / ${esc(item.uom)}</span>
                ${item.hasPriceGap ? `<button type="button" class="btn-xs disp-fix-btn" data-disp-fix-one="${item.fgId}:align_highest" title="Simulate raising lower-priced accounts to match ${esc(item.highestTier.accountShort)} (${fmtUsd(item.maxPrice)})">Align &rarr; ${fmtUsd(item.maxPrice)}</button>` : ''}
                ${item.hasBelowFloor && item.floorPrice ? `<button type="button" class="btn-xs disp-fix-btn disp-fix-red" data-disp-fix-one="${item.fgId}:lift_floor" title="Simulate lifting under-${redTh}% accounts to ${fmtUsd(item.floorPrice)}">Lift &lt;${redTh}%</button>` : ''}
                <button type="button" class="btn-xs" data-inspect-id="${item.fgId}" title="Open full BOM &amp; multi-account inspector">Inspect &amp; BOM</button>
              </div>
            </div>
            <div class="table-scroll">
              <table class="mg-table disp-card-table">
                <thead>
                  <tr>
                    <th>Account &amp; Source</th>
                    ${hasAnySales ? '<th class="ctr">Cases</th>' : ''}
                    <th class="ctr">Price (Test Sim)</th>
                    <th class="ctr">vs Highest</th>
                    <th class="ctr">Margin</th>
                    <th class="ctr">Profit / cs</th>
                  </tr>
                </thead>
                <tbody>
                  ${item.tiers.map((t) => {
                    const isModified = Math.abs(t.totalPriceDelta || 0) >= 0.005;
                    const driftNote = Math.abs(t.billedVsCatalog || 0) >= 0.25
                      ? `<span class="sub-val amber" title="Actual billed avg differs from Wherefour catalog/tier price (${fmtUsd(t.catalogPrice)})">${fmtSignedUsd(t.billedVsCatalog)} vs list ${fmtUsd(t.catalogPrice)}</span>`
                      : '';
                    const simSub = isModified
                      ? `<span class="sub-val amber">was ${fmtUsd(t.basePrice)} (${fmtSignedUsd(t.totalPriceDelta)})</span>`
                      : '';
                    const mSub = isModified && t.baseMargin != null && Math.abs((t.simMargin ?? 0) - t.baseMargin) >= 0.1
                      ? `<span class="sub-val">was ${fmtPct(t.baseMargin, 1)}</span>`
                      : '';
                    return `
                      <tr class="${isModified ? 'row-sim-affected' : ''}">
                        <td>
                          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
                            <span class="acct-badge">
                              <span class="acct-dot" style="background:${esc(t.accountColor)}"></span>
                              ${esc(t.accountName)}
                            </span>
                            <span class="src-tag src-${esc(t.priceSource)}">${esc(priceSourceLabel(t.priceSource))}</span>
                          </div>
                          ${driftNote}
                        </td>
                        ${hasAnySales ? `<td class="ctr num"><strong>${t.cases > 0 ? fmtQty(t.cases) : '—'}</strong>${t.cases > 0 ? `<span class="sub-val">${fmtCompactUsd(t.revenue)}</span>` : '<span class="sub-val">0 in window</span>'}</td>` : ''}
                        <td class="ctr" data-stop-drawer="1">
                          <div class="pl-price-ctrl disp-price-ctrl">
                            <button type="button" class="btn-lstep" data-acct-pstep="${item.fgId}:${esc(t.accountId)}:-1" title="Subtract $1/cs for ${esc(t.accountName)}">&minus;$1</button>
                            <input type="number" step="0.01" min="0" class="inline-input lever-in ${isModified ? 'modified' : ''}" data-acct-price="${item.fgId}:${esc(t.accountId)}" value="${t.simPrice.toFixed(2)}" aria-label="Simulated price for ${esc(item.name)} on ${esc(t.accountName)}" />
                            <button type="button" class="btn-lstep" data-acct-pstep="${item.fgId}:${esc(t.accountId)}:1" title="Add $1/cs for ${esc(t.accountName)}">+$1</button>
                          </div>
                          ${simSub}
                        </td>
                        <td class="ctr">
                          ${t.vsHighestUsd < -0.04
                            ? `<span class="sub-val up" style="display:inline;font-size:12px;font-weight:800">${fmtSignedUsd(t.vsHighestUsd)}</span><span class="sub-val up">${t.vsHighestPts.toFixed(1)} pt${t.alignToHighestLift >= 1 ? ` · +${fmtCompactUsd(t.alignToHighestLift)}` : ''}</span>`
                            : `<span class="sub-val down" style="display:inline;font-size:11.5px;font-weight:700">Top price</span>`}
                        </td>
                        <td class="ctr">
                          <span class="margin-pill mp-${t.simBand}">${fmtPct(t.simMargin, 1)}</span>
                          ${mSub}
                        </td>
                        <td class="ctr num">
                          <strong>${t.simProfit != null ? fmtSignedUsd(t.simProfit) : '—'}</strong>
                          ${t.cases > 0 ? `<span class="sub-val">${fmtSignedUsd(t.profit, 0)} tot</span>` : ''}
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `;
      }).join('')
    : '<div class="table-card" style="padding:28px;text-align:center"><span class="muted">No multi-account items match this filter or search.</span></div>';

  return `
    <div class="disp-workspace" data-disp-ctx="${esc(context)}">
      <section class="disp-chart-card">
        <div class="disp-chart-head">
          <div class="disp-chart-title-wrap">
            <h3>Multi-Account Price Dispersion ${helpDotHtml('multiAccountDispersion')}</h3>
            <span class="muted" style="font-size:12px">
              <strong>${shownGaps.length}</strong> with price gaps ·
              <strong style="color:${shownBelowFloor.length > 0 ? 'var(--red)' : 'var(--green)'}">${shownBelowFloor.length}</strong> under ${redTh}% floor
              ${totalLift >= 1 ? ` · Aligning lower accounts adds <strong style="color:var(--green)">+${fmtCompactUsd(totalLift)}</strong> profit` : ''}
            </span>
          </div>
          <div class="disp-chart-actions" data-stop-drawer="1">
            ${shownGaps.length > 0 ? `<button type="button" class="btn-sm btn-primary" data-disp-bulk-fix="align_highest" data-disp-ctx="${esc(context)}" title="Test raising every lower-priced account in this view to match each item's highest account price (read-only sandbox)">Test: Align All to Highest${totalLift >= 1 ? ` (+${fmtCompactUsd(totalLift)})` : ''}</button>` : ''}
            ${shownBelowFloor.length > 0 ? `<button type="button" class="btn-sm btn-outline" data-disp-bulk-fix="lift_floor" data-disp-ctx="${esc(context)}" title="Test lifting only accounts below ${redTh}% up to the ${redTh}% margin floor">Test: Lift &lt;${redTh}% Tiers${floorLift >= 1 ? ` (+${fmtCompactUsd(floorLift)})` : ''}</button>` : ''}
            <button type="button" class="btn-sm btn-outline" data-disp-copy-plan="${esc(context)}" title="Copy a Wherefour price-update action checklist to clipboard">Copy Fix List</button>
          </div>
        </div>

        <div class="disp-controls-bar" data-stop-drawer="1">
          <div class="disp-ctrl-left">
            <div class="disp-seg" role="group" aria-label="Dispersion chart axis">
              <button type="button" class="disp-seg-btn ${dispUi.metric === 'margin' ? 'active' : ''}" data-disp-metric="margin">Margin % Spread</button>
              <button type="button" class="disp-seg-btn ${dispUi.metric === 'price' ? 'active' : ''}" data-disp-metric="price">Price $/cs Spread</button>
            </div>
            <div class="filter-pills">
              <button type="button" class="fpill ${dispUi.filterMode === 'gaps' ? 'active' : ''}" data-disp-filter="gaps">Price Gaps (${gapsAll.length})</button>
              <button type="button" class="fpill ${dispUi.filterMode === 'shared' ? 'active' : ''}" data-disp-filter="shared">All Multi-Account (${allMulti.length})</button>
              <button type="button" class="fpill fpill-red ${dispUi.filterMode === 'below_floor' ? 'active' : ''}" data-disp-filter="below_floor">Any Tier &lt;${redTh}% (${belowFloorAll.length})</button>
            </div>
          </div>

          <div class="disp-ctrl-right">
            <label class="disp-sort-lbl">
              Sort
              <select class="select-sm" data-disp-sort="1" aria-label="Sort multi-account dispersion">
                <option value="spread_pts" ${dispUi.sortMode === 'spread_pts' ? 'selected' : ''}>Widest Margin Gap</option>
                <option value="spread_usd" ${dispUi.sortMode === 'spread_usd' ? 'selected' : ''}>Widest $ Spread</option>
                <option value="lowest_margin" ${dispUi.sortMode === 'lowest_margin' ? 'selected' : ''}>Lowest Tier Margin</option>
                ${hasAnySales ? `<option value="lift" ${dispUi.sortMode === 'lift' ? 'selected' : ''}>Highest Profit Upside</option>` : ''}
                ${hasAnySales ? `<option value="volume" ${dispUi.sortMode === 'volume' ? 'selected' : ''}>Highest Case Volume</option>` : ''}
                <option value="name" ${dispUi.sortMode === 'name' ? 'selected' : ''}>Product Name</option>
              </select>
            </label>
          </div>
        </div>

        <div class="disp-chart-mount">${svgHtml}</div>

        <div class="disp-legend-bar">
          <div class="disp-legend-accts">
            ${visibleAccounts.map((a) => `<span><i class="acct-dot" style="background:${esc(a.color || '#334155')}"></i>${esc(accountDisplayLabel(a))}</span>`).join('')}
          </div>
          <div class="disp-legend-right">
            <span>Showing ${Math.min(rows.length, chartLimit)} of ${rows.length} products · Click any dot or row to inspect</span>
            ${rows.length > 24 ? `<button type="button" class="btn-xs" data-disp-toggle-all="1">${dispUi.showAll ? 'Show Top 24' : `Show All (${rows.length})`}</button>` : ''}
          </div>
        </div>
      </section>

      <div class="disp-cards-stack">
        ${cardsHtml}
      </div>
    </div>
  `;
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
        accountShort: accountDisplayLabel(activeAcc),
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
  else if (mf === 'multi') rows = rows.filter((r) => Boolean(dispersionModel?.byFgId?.get(r.fg.id)?.isMultiAccount));
  else if (mf === 'stale') rows = rows.filter((r) => r.fg.isStale);
  else if (mf === 'wodrift') rows = rows.filter((r) => r.fg.woDiffPct != null && Math.abs(r.fg.woDiffPct) >= 15);
  else if (mf === 'redflag') rows = rows.filter((r) => r.fg.bucket === 'RED_FLAG_REVIEW_FG' || r.fg.flags.includes('NO_LABOR'));
  else if (mf === 'unpriced') rows = rows.filter((r) => !(r.price > 0));
  else if (mf === 'staged') rows = rows.filter((r) => r.fg.isStaged);

  // Sort (frozen static order across simulation edits; re-sorts only on explicit column click or Re-sort)
  const dir = prefs.sortDir === 'desc' ? -1 : 1;
  const acctOrderMap = new Map();
  state.accounts.forEach((acc, idx) => {
    acctOrderMap.set(acc.id, acc.isDefault ? -1 : idx);
  });
  const sortMarginRowsList = (list) => list.slice().sort((a, b) => {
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

  const marginsOrderCtx = `${prefs.accountView}|${mf}|${prefs.sortBy}|${prefs.sortDir}`;
  if (!marginsFrozenOrder || marginsOrderContextKey !== marginsOrderCtx || rows.some((r) => !marginsFrozenOrder.has(r.rowKey))) {
    const initialSorted = sortMarginRowsList(rows);
    marginsFrozenOrder = new Map(initialSorted.map((r, idx) => [r.rowKey, idx]));
    marginsOrderContextKey = marginsOrderCtx;
  }
  rows.sort((a, b) => (marginsFrozenOrder.get(a.rowKey) ?? 999999) - (marginsFrozenOrder.get(b.rowKey) ?? 999999));

  const isMarginRowSimAffected = (r) => {
    if (!hasSavedSimulations()) return false;
    const f = r.fg;
    return Boolean(
      Math.abs(f.whatIfDelta || 0) >= 0.005 ||
      Math.abs(f.whatIfPriceDelta || 0) >= 0.005 ||
      f.hasProductSim ||
      Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, f.id) ||
      Boolean(whatIfAccountPriceDeltas[f.id] && Object.keys(whatIfAccountPriceDeltas[f.id]).length > 0) ||
      Object.prototype.hasOwnProperty.call(whatIfProductSims, f.id) ||
      Object.prototype.hasOwnProperty.call(forecastAssumptions.itemOverrides || {}, f.id) ||
      cachedAffectedProfitFgIds.has(f.id)
    );
  };
  const marginsAutoPinTop = prefs.marginsAutoPinTop !== false;
  const isMarginRowPinned = (r) => {
    if (!isMarginRowSimAffected(r)) return false;
    return marginsAutoPinTop ? !marginsUnpinnedKeys.has(r.rowKey) : marginsPinnedKeys.has(r.rowKey);
  };

  // Sync Auto-Pin Top pill & reserved Re-sort button
  const btnMarginsPin = document.getElementById('btnMarginsAutoPin');
  if (btnMarginsPin) {
    btnMarginsPin.classList.toggle('active', marginsAutoPinTop);
    btnMarginsPin.textContent = `Auto-Pin Top: ${marginsAutoPinTop ? 'ON' : 'OFF'}`;
  }
  const hasAnyMarginAffected = rows.some(isMarginRowSimAffected);
  const btnMarginsResort = document.getElementById('btnMarginsResort');
  if (btnMarginsResort) {
    const showRes = hasAnyMarginAffected && prefs.sortBy !== 'name';
    btnMarginsResort.style.visibility = showRes ? '' : 'hidden';
    btnMarginsResort.style.pointerEvents = showRes ? '' : 'none';
    btnMarginsResort.tabIndex = showRes ? 0 : -1;
    btnMarginsResort.setAttribute('aria-hidden', String(!showRes));
  }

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
  const useGroupedMultiView = mf === 'multi' && hasCatalog;
  const useGroupedAcctView = !useGroupedMultiView && isAllMode && hasCatalog;
  if (tableCard) tableCard.hidden = useGroupedMultiView || useGroupedAcctView;
  if (multiList) multiList.hidden = !(useGroupedMultiView || useGroupedAcctView);

  if (useGroupedMultiView) {
    if (inactiveSec) inactiveSec.hidden = true;
    const dispRows = selectDispersionRows(dispersionModel, {
      filterMode: dispUi.filterMode,
      sortMode: dispUi.sortMode,
      search: q,
      salesOnly: false,
    });
    const scopedRows = !isAllMode
      ? dispRows.filter((item) => item.tiers.some((t) => t.accountId === prefs.accountView))
      : dispRows;
    const gapsCnt = scopedRows.filter((r) => r.hasPriceGap).length;
    document.getElementById('marginsCountNote').textContent =
      `Showing ${scopedRows.length} multi-account products` +
      (gapsCnt > 0 ? ` (${gapsCnt} with price/margin gaps)` : ' (all priced evenly)') +
      ' · Adjust any account price inline or click any dot/card to inspect BOM';
    multiList.innerHTML = buildDispersionWorkspaceHtml('margins', scopedRows);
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

  const renderRowHtml = (r, showAcctCol = isAllMode, isPinned = false) => {
    const f = r.fg;
    const isStagedPrice = r.isDefaultAccount && f.stagedPrice != null;
    const affected = isMarginRowSimAffected(r);
    const rowPaused = pausedSimFgIds.has(f.id) || !simEnabled;
    const trClass = [
      'clickable',
      f.isStaged ? 'row-staged' : '',
      r.band === 'negative' ? 'row-negative' : '',
      affected ? (rowPaused ? 'row-sim-paused' : 'row-sim-affected') : '',
      openDrawerFgId === f.id ? 'row-selected' : '',
    ].filter(Boolean).join(' ');

    // Badges on product name (clickable multi-account button always visible; technical BOM flags Admin only)
    const maKey = `m:${r.rowKey}`;
    const badges = [];
    if (f.sku) badges.push(`<span class="sku-tag">${esc(f.sku)}</span>`);
    const maBadge = buildMultiAccountBadgeHtml(f.id, maKey);
    if (maBadge) badges.push(maBadge);
    if (prefs.editUnlocked) {
      if (f.bucket === 'RED_FLAG_REVIEW_FG') badges.push(`<span class="flag-pill fp-red" title="${esc(f.flags.join(', '))}">BOM Flag</span>`);
      else if (f.bucket === 'NO_ACTIVE_BOM_FG') badges.push(`<span class="flag-pill fp-gray">No BOM</span>`);
      else if (f.flags.includes('NO_LABOR')) badges.push(`<span class="flag-pill fp-amber">0 Labor</span>`);
      if (f.hasHigherNonDefaultPrice && r.isDefaultAccount && isAccountVisibleInCurrentMode(f.highestPriceEntry?.accountId)) {
        badges.push(`<span class="flag-pill fp-indigo" title="${esc(f.highestPriceEntry.accountName)} pays ${fmtUsd(f.highestPriceEntry.price)} vs USF ${fmtUsd(f.effectivePrice)}">Higher Acct</span>`);
      }
    }

    // Collapsible tray of ALL visible accounts carrying/buying this item (toggled by clicking the N accts button!)
    const acctChips = buildMultiAccountMiniChipsHtml(f.id, maKey, r.accountId);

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
          <div class="pl-prod-wrap">
            <div class="pl-prod-info">
              <div class="prod-name" title="${esc(f.name)}">
                <span class="pl-prod-title">${esc(f.name)}</span>
                ${badges.join('')}
              </div>
              ${acctChips}
            </div>
            <div class="pl-row-actions pl-row-actions-sm" data-stop-drawer="1">
              ${affected ? `
                <button type="button" class="btn-lstep pl-pin-btn ${isPinned ? 'pinned' : ''}" data-m-toggle-pin="${esc(r.rowKey)}" title="${isPinned ? 'Return this simulated item to its original row' : 'Pin this simulated item to the top'}">${isPinned ? '&darr; Row' : '&uarr; Top'}</button>
              ` : ''}
            </div>
          </div>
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
                  ${(() => {
                    const gPinned = g.rows.filter(isMarginRowPinned);
                    const gBody = g.rows.filter((r) => !isMarginRowPinned(r));
                    const gDiv = gPinned.length && gBody.length ? `
                      <tr class="table-sim-divider">
                        <td colspan="6">
                          <div class="table-sim-divider-inner">
                            <span>&#8593; Pinned at Top (${gPinned.length})</span>
                            <span class="table-sim-divider-line" aria-hidden="true"></span>
                            <span>List (${gBody.length})</span>
                          </div>
                        </td>
                      </tr>
                    ` : '';
                    return `${gPinned.map((r) => renderRowHtml(r, false, true)).join('')}${gDiv}${gBody.map((r) => renderRowHtml(r, false, false)).join('')}`;
                  })()}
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
    const mPinned = mainRows.filter(isMarginRowPinned);
    const mBody = mainRows.filter((r) => !isMarginRowPinned(r));
    const mInPlace = mBody.filter(isMarginRowSimAffected).length;
    const mDiv = mPinned.length && mBody.length ? `
      <tr class="table-sim-divider">
        <td colspan="${isAllMode ? 7 : 6}">
          <div class="table-sim-divider-inner">
            <span>&#8593; Pinned at Top (${mPinned.length})</span>
            <span class="table-sim-divider-line" aria-hidden="true"></span>
            <span>${mInPlace > 0 ? `List (${mBody.length} · ${mInPlace} simulated in place)` : `Unchanged (${mBody.length})`}</span>
          </div>
        </td>
      </tr>
    ` : '';
    tbody.innerHTML = `${mPinned.map((r) => renderRowHtml(r, isAllMode, true)).join('')}${mDiv}${mBody.map((r) => renderRowHtml(r, isAllMode, false)).join('')}`;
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
  syncViewportHeights();
}

/* ==========================================================================
   TAB: PROFITS & REAL VOLUME-WEIGHTED MARGIN ANALYTICS
   ========================================================================== */

const METRIC_TIPS = {
  multiAccountDispersion: {
    title: 'Multi-Account Price Dispersion',
    body: 'Shows every Finished Good carried or ordered by 2+ customer accounts — combining actual billed Wherefour Sales Orders, Wherefour Price Tiers, and customer catalogs against the exact same shared BOM cost.',
    ex: 'Longer bars mean wider price and margin gaps between accounts. Adjust any account price inline or use 1-click Align to Highest / Lift Under-Floor to test closing the gap (read-only sandbox; Wherefour is never changed).',
  },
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
    ex: 'If a big slice of revenue sits under your minimum margin threshold (40%), Real Blended Margin will trail Catalog Avg.',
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
  plElasticity: {
    title: 'Assume That: Volume Sensitivity',
    body: 'Projects how much volume you might lose proportionally when you raise prices. For example, −5% / +10% means a +10% price hike assumes a −5% drop in cases sold (and +20% assumes −10%).',
    ex: 'You can also override sensitivity on any individual product (Sticky, Sensitive, Hold 0%) or click Stop to test discontinuing it altogether.',
  },
  plRealMargin: {
    title: 'Projected Real Margin (%)',
    body: 'Your bakery’s projected company-wide gross margin (Total Gross Profit ÷ Total Revenue) after applying your planned price changes and assumed volume shifts.',
    ex: 'Weighted by real sales dollars — fixing high-volume thin-margin items lifts this number much faster than tweaking slow movers. Click this card to open the full Analysis pop-up.',
  },
  plGrossProfit: {
    title: 'Projected Gross Profit ($)',
    body: 'Total gross profit dollars left after ingredients, packaging, and direct bakery/packaging labor — already factoring in any volume you assume is lost from raising prices.',
    ex: '“If no vol lost” shows the upside profit if customers keep buying the exact same number of cases after your price changes.',
  },
  plRevenue: {
    title: 'Projected Revenue ($)',
    body: 'Total projected sales dollars across all active products in this period, combining your new planned prices and projected case volumes.',
    ex: 'Tip for owners: Revenue can dip while Gross Profit climbs! That happens when shedding unprofitable cases cuts top-line sales but leaves more actual profit in the bank.',
  },
  plRedArea: {
    title: 'Area in the Red (Under Min Margin)',
    body: 'The share of your total sales dollars coming from products below your Minimum Margin floor (default 40%, including below-cost money losers). Shrinking the red area first builds healthier profits with less risk.',
    ex: 'Click this card to filter the product list below straight to your under-floor items.',
  },
  plWorkload: {
    title: 'Profit / Labor Hour & Workload',
    body: 'Headline ($/hr) shows gross profit earned per bakery + packaging labor hour worked. The line underneath shows how many production labor hours this plan frees up ("less work") or adds ("more work").',
    ex: 'Example: jumping from $49/hr to $69/hr with "5,345 hrs less work (2.6 FTE)" means you make MORE total profit while freeing ~2.6 full-time workers’ worth of production time (1 FTE = 2,080 hrs/yr).',
  },
  plPlanCushion: {
    title: 'Plan Safety Cushion (Break-Even Sensitivity)',
    body: 'Measures how much customer volume drop your entire plan can absorb and still beat your current baseline profit.',
    ex: 'Example: "Safe to −24% / +10%" means even if every +10% price hike lost 24% of cases (far steeper than typical wholesale churn), your total profit would still come out ahead.',
  },
  plStrategyDial: {
    title: 'Strategy Dial: Margin · Profit · Fairness',
    body: 'One smooth 0%→100% slider with three clear modes: Margin lifts items below your Min Margin floor; Profit gently nudges underperforming items where volume holds best (strictly respecting Max Margin & Max Hike); Fairness tightens the spread between under-floor and extreme high-margin items.',
    ex: 'You can also scope the Strategy Dial to one specific Customer Account (or All Accounts) and layer Targeted Rules right on top.',
  },
  plTargetedRules: {
    title: 'Targeted Account & Product Rules',
    body: 'Build intentional, stackable pricing rules for a specific Customer Account or product group — including Margin Under %, Profit / Hr Under $/hr, Top N Margin Drags, or Checked Items — and raise to a target Margin %, a target $/Labor Hr floor, ±%, ±$/case, or Stop Making.',
    ex: 'Watch the live preview badge ("14 SKUs · +$18k profit") before you even click + Apply Rule. Toggle any applied rule ON/OFF anytime.',
  },
  plLabShocks: {
    title: 'Business Cost Shocks & Goal Seeker',
    body: 'Test real-world ingredient/packaging inflation (%) and crew wage increases (±$/hr) through the full multi-level recipe BOM engine, then use Goal Seek to solve the gentlest pricing adjustment needed to protect or grow your profit.',
    ex: 'Returning the shock sliders to 0 (or clicking Clear Shocks) restores your baseline ingredient and labor costs cleanly.',
  },
  plCutsLiftVol: {
    title: 'Cuts Lift Volume (ON / OFF)',
    body: 'Controls whether lowering a product’s price (for example, trimming high-margin items) assumes customers will buy more cases.',
    ex: 'OFF (conservative): price cuts assume 0% extra volume so you never count unproven sales. ON: a −10% price cut lifts volume using your Assume That ratio (e.g. +5% cases at −5%/+10%).',
  },
  plMaxHike: {
    title: 'Max Hike Cap (Optional Guardrail)',
    body: 'Optional cap on the maximum % price increase that floor Shortcuts and "Raise to Margin %" rules will propose on a single item. Defaults to No Cap so items reach your exact target margin.',
    ex: 'Turn on +20% to prevent sticker shock — any item needing more than +20% to reach your Min Margin will stop at +20% and display "capped".',
  },
  plMinMargin: {
    title: 'Minimum Margin Floor (%)',
    body: 'Sets the target minimum margin threshold used across Forecasting & Planning — defining what counts as "Area in the Red", powering your Floor shortcuts, quick →% lift buttons, and Custom Rules.',
    ex: 'Defaults to 40%. Change to 30%, 35%, or 45% anytime to test softer or stricter margin floors without modifying Wherefour.',
  },
  plMaxMargin: {
    title: 'Max Margin Cap (%)',
    body: 'Caps how high bulk simulations, shortcuts, and broad raise rules can push any item’s margin (defaults to 45%). Items already above 45% are left completely untouched unless you edit that row directly or apply a Checked Items / Lower rule.',
    ex: 'Stacks with Max Hike: e.g. Min 40% / Max 45% lifts low-margin items into the 40%–45% band while leaving every already-healthy item alone. Click ON/OFF to uncap.',
  },
  plRowVol: {
    title: 'Per-Item Volume Sensitivity & Stop Making',
    body: 'Not every product reacts the same to a price hike. Leave on "Auto" to follow your top Assume That bar, or override one item: e.g. "No Drop (0%)" for a custom signature item customers can’t replace, or "−15% / +10%" for a commodity item buyers can easily swap.',
    ex: 'Click "Stop" to test discontinuing that SKU completely (0 cases) and see how much margin and labor time you gain back.',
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
    ex: 'Tip: tap 40% or +$1 above, then hover this ? badge to see your exact break-even cushion.',
    tone: '',
  };
}

function getLiveMaxMarginTip() {
  const enabled = prefs?.planningMaxMarginEnabled !== false;
  const ceilM = getPlanningCeilingMargin();
  const floorM = getPlanningFloorMargin();
  if (!enabled) {
    return {
      title: 'Max Margin Cap (Currently OFF)',
      body: `Uncapped — bulk simulations, shortcuts, and broad raise rules can push any item’s margin past ${ceilM}%. Click "Max Margin: OFF" to turn the ${ceilM}% cap back on.`,
      ex: `When ON at 45%, low-margin items lift into the ${floorM}%–45% band while every item already above 45% stays completely untouched.`,
      tone: 'amber',
    };
  }
  return {
    title: `Max Margin Cap (Currently ${ceilM}%)`,
    body: `Caps how high bulk simulations, shortcuts, and broad raise rules can push any item’s margin. Right now it is set to ${ceilM}%, so items below ${ceilM}% can be raised up to ${ceilM}% and items already above ${ceilM}% are left completely untouched (unless you edit a row directly or apply a Checked Items / Lower rule).`,
    ex: `Change the box next to Max Margin to 45% to keep raises inside ${floorM}%–45% and leave all >45% items alone. Click "Max Margin" to toggle ON/OFF.`,
  };
}

function showMetricTip(tipKey, anchorEl) {
  const pop = document.getElementById('metricTip');
  const info = tipKey === 'drawerBreakeven'
    ? getDrawerBreakevenTip()
    : tipKey === 'plMaxMargin'
      ? getLiveMaxMarginTip()
      : METRIC_TIPS[tipKey];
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
    syncViewportHeights();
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
        <div class="pg-card-ex">If high-volume sellers sit under 40%, Real Margin will be much lower than Catalog Avg.</div>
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
  syncViewportHeights();
}

function openInsightsModal() {
  openInsightsModalMode = 'mix';
  renderInsightsModal();
  document.getElementById('insightsModal').hidden = false;
}

function renderInsightsModal() {
  const pm = profitsModel;
  const titleEl = document.getElementById('insightsModalTitle');
  const subEl = document.getElementById('insightsModalSub');
  const bodyEl = document.getElementById('insightsModalBody');
  if (!pm || !pm.hasFilteredSales || !bodyEl) return;

  const redTh = state.settings.redThreshold;
  const yelTh = state.settings.yellowThreshold;
  const lowAndNegRevPct = pm.bands.negative.revSharePct + pm.bands.low.revSharePct;
  const rangeStr = pm.dateRange.minDate && pm.dateRange.maxDate ? `${pm.dateRange.minDate} → ${pm.dateRange.maxDate}` : periodShortLabel(pm.period);

  titleEl.textContent = 'Where Your Revenue & Margin Live';
  subEl.textContent = `${rangeStr} · ${pm.orderCount} ${pm.includeOpen ? 'orders' : 'completed orders'} · Real Blended Margin ${fmtPct(pm.blendedMargin, 1)}`;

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
        <span>${esc(accountDisplayLabel(acc))}</span>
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
  const prevProfitsScroll = document.getElementById('profitsTableScroll')?.scrollTop || 0;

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

  const profitsAutoPinTop = prefs.profitsAutoPinTop !== false;
  const profitsOrderCtx = `${subView}|${prefs.accountView || 'all'}|${prefs.profitPeriod || '12m'}|${Boolean(prefs.profitIncludeOpen)}|${sortBy}|${sortDir}`;

  let tableHtml = '';
  let countNote = '';
  let hasAffectedProfits = false;

  const buildTableSimDividerRow = (pinnedCount, bodyCount, inPlaceCount = 0, colSpan = 8) => `
    <tr class="table-sim-divider">
      <td colspan="${colSpan}">
        <div class="table-sim-divider-inner">
          <span>&#8593; ${simEnabled ? 'Pinned at Top' : 'Paused Simulation'} (${pinnedCount})</span>
          <span class="table-sim-divider-line" aria-hidden="true"></span>
          <span>${inPlaceCount > 0 ? `List (${bodyCount} · ${inPlaceCount} simulated in place)` : `Unaffected (${bodyCount})`}</span>
        </div>
      </td>
    </tr>
  `;

  if (subView === 'multi') {
    const dispRows = selectDispersionRows(dispersionModel, {
      filterMode: dispUi.filterMode,
      sortMode: dispUi.sortMode,
      search: q,
      salesOnly: false,
    });
    const scopedRows = prefs.accountView && prefs.accountView !== 'all'
      ? dispRows.filter((item) => item.tiers.some((t) => t.accountId === prefs.accountView))
      : dispRows;
    const gapsCnt = scopedRows.filter((r) => r.hasPriceGap).length;
    countNote =
      `Showing ${scopedRows.length} multi-account products` +
      (gapsCnt > 0 ? ` (${gapsCnt} with price/margin gaps)` : ' (all priced evenly)') +
      ' · Adjust any account price inline or click a dot/card to inspect';
    tableHtml = `<div class="disp-scroll-viewport" id="profitsTableCard">${buildDispersionWorkspaceHtml('profits', scopedRows)}</div>`;
  } else if (subView === 'customers') {
    let custs = pm.customerRows.slice();
    if (q) {
      custs = custs.filter((c) =>
        c.accountName.toLowerCase().includes(q) ||
        (c.topProduct?.name || '').toLowerCase().includes(q)
      );
    }
    const sortCustsList = (list) => list.slice().sort((a, b) => {
      switch (sortBy) {
        case 'name': return a.accountName.localeCompare(b.accountName) * sortDir;
        case 'cases': return (a.casesSold - b.casesSold) * sortDir;
        case 'revenue': return (a.revenue - b.revenue) * sortDir;
        case 'margin': return ((a.blendedMargin ?? -9999) - (b.blendedMargin ?? -9999)) * sortDir;
        case 'profit':
        default: return (a.profit - b.profit) * sortDir;
      }
    });
    if (!profitsFrozenOrder || profitsOrderContextKey !== profitsOrderCtx || custs.some((c) => !profitsFrozenOrder.has(`c:${c.accountId}`))) {
      const sortedAll = sortCustsList(pm.customerRows);
      profitsFrozenOrder = new Map(sortedAll.map((c, idx) => [`c:${c.accountId}`, idx]));
      profitsOrderContextKey = profitsOrderCtx;
    }
    custs.sort((a, b) => (profitsFrozenOrder.get(`c:${a.accountId}`) ?? 999999) - (profitsFrozenOrder.get(`c:${b.accountId}`) ?? 999999));

    const isCustAffected = (c) =>
      hasSavedSimulations() && (
        simEnabled ? Math.abs(c.whatIfProfitDelta || 0) >= 0.01 : cachedAffectedProfitCustIds.has(c.accountId)
      );
    const isCustPinned = (c) => {
      if (!isCustAffected(c)) return false;
      const k = `c:${c.accountId}`;
      return profitsAutoPinTop ? !profitsUnpinnedIds.has(k) : profitsPinnedIds.has(k);
    };
    const pinnedCusts = custs.filter(isCustPinned);
    const bodyCusts = custs.filter((c) => !isCustPinned(c));
    const custInPlace = bodyCusts.filter(isCustAffected).length;
    hasAffectedProfits = pinnedCusts.length + custInPlace > 0;

    const renderCustRow = (c, isPinned) => {
      const affected = isCustAffected(c);
      const simCls = affected ? (simEnabled ? 'row-sim-affected' : 'row-sim-paused') : '';
      return `
        <tr class="clickable ${simCls}" data-profit-cust="${esc(c.accountId)}">
          <td>
            <div class="pl-prod-wrap">
              <div class="pl-prod-info">
                <span class="acct-badge">
                  <span class="acct-dot" style="background:${esc(c.accountColor)}"></span>
                  ${esc(c.accountName)}
                </span>
                <span class="sub-val">${c.skuCount} active SKUs bought</span>
              </div>
              <div class="pl-row-actions pl-row-actions-sm" data-stop-drawer="1">
                ${affected ? `
                  <button type="button" class="btn-lstep pl-pin-btn ${isPinned ? 'pinned' : ''}" data-p-toggle-pin="c:${esc(c.accountId)}" title="${isPinned ? 'Return this customer to its original row' : 'Pin this affected customer to the top'}">${isPinned ? '&darr; Row' : '&uarr; Top'}</button>
                ` : ''}
              </div>
            </div>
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
              ? `<div class="pl-prod-title" style="font-weight:700;font-size:12.5px" title="${esc(c.topProduct.name)}">${esc(c.topProduct.name)}</div><span class="sub-val">${fmtSignedUsd(c.topProduct.profit, 0)} profit</span>`
              : '<span class="muted">—</span>'}
          </td>
        </tr>
      `;
    };

    countNote =
      `Showing ${custs.length} customers` +
      (pinnedCusts.length ? ` · ${pinnedCusts.length} pinned at top` : '') +
      (custInPlace ? ` · ${custInPlace} simulated in place` : '') +
      ' · Click any customer row to drill down into their products';
    tableHtml = `
      <div class="table-card scroll-table-card" id="profitsTableCard">
        <div class="table-scroll" id="profitsTableScroll">
          <table class="data-table profits-cust-table">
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
                ${pinnedCusts.map((c) => renderCustRow(c, true)).join('')}
                ${pinnedCusts.length && bodyCusts.length ? buildTableSimDividerRow(pinnedCusts.length, bodyCusts.length, custInPlace, 8) : ''}
                ${bodyCusts.map((c) => renderCustRow(c, false)).join('')}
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
    const sortProdsList = (list) => list.slice().sort((a, b) => {
      if (subView === 'drains' && sortBy === 'profit' && sortDir === -1) {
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
    if (!profitsFrozenOrder || profitsOrderContextKey !== profitsOrderCtx || prods.some((r) => !profitsFrozenOrder.has(`p:${r.fgId}`))) {
      const sortedAll = sortProdsList(pm.productRows);
      profitsFrozenOrder = new Map(sortedAll.map((r, idx) => [`p:${r.fgId}`, idx]));
      profitsOrderContextKey = profitsOrderCtx;
    }
    prods.sort((a, b) => (profitsFrozenOrder.get(`p:${a.fgId}`) ?? 999999) - (profitsFrozenOrder.get(`p:${b.fgId}`) ?? 999999));

    const isProdAffected = (r) =>
      hasSavedSimulations() && (
        simEnabled ? isProfitProductAffectedNow(r) : cachedAffectedProfitFgIds.has(r.fgId)
      );
    const isProdPinned = (r) => {
      if (!isProdAffected(r)) return false;
      const k = `p:${r.fgId}`;
      return profitsAutoPinTop ? !profitsUnpinnedIds.has(k) : profitsPinnedIds.has(k);
    };
    const pinnedProds = prods.filter(isProdPinned);
    const bodyProds = prods.filter((r) => !isProdPinned(r));
    const prodInPlace = bodyProds.filter(isProdAffected).length;
    hasAffectedProfits = pinnedProds.length + prodInPlace > 0;

    const maxAbsShare = Math.max(1, ...prods.map((r) => Math.abs(r.profitSharePct || 0)));
    countNote =
      `Showing ${prods.length} ${subView === 'drains' ? 'low-margin / money-losing items' : 'sold finished goods'}` +
      (pinnedProds.length ? ` · ${pinnedProds.length} pinned at top` : '') +
      (prodInPlace ? ` · ${prodInPlace} simulated in place` : '') +
      (pm.zeroSalesFgCount > 0 && subView === 'products' ? ` (${pm.zeroSalesFgCount} catalog items had 0 orders in window)` : '') +
      ' · Click any row for full recipe & pricing';

    const renderProdRow = (r, isPinned) => {
      const affected = isProdAffected(r);
      const isRowPaused = pausedSimFgIds.has(r.fgId) || !simEnabled;
      const hasDirectSkuSim =
        Object.prototype.hasOwnProperty.call(whatIfPriceDeltas, r.fgId) ||
        Boolean(whatIfAccountPriceDeltas[r.fgId] && Object.keys(whatIfAccountPriceDeltas[r.fgId]).length > 0) ||
        Object.prototype.hasOwnProperty.call(whatIfProductSims, r.fgId) ||
        Object.prototype.hasOwnProperty.call(forecastAssumptions.itemOverrides || {}, r.fgId);
      const dispItem = dispersionModel?.byFgId?.get(r.fgId) || null;
      const maKey = `p:${r.fgId}`;
      const maBadgeHtml = buildMultiAccountBadgeHtml(r.fgId, maKey);
      const maChipsHtml = buildMultiAccountMiniChipsHtml(r.fgId, maKey, prefs.accountView !== 'all' ? prefs.accountView : null);
      const shareW = Math.min(100, (Math.abs(r.profitSharePct || 0) / maxAbsShare) * 100);
      const dragCls = r.marginDragPts < -0.1 ? 'up' : r.marginDragPts > 0.1 ? 'down' : '';
      const unitCostDelta = (r.unitCost ?? 0) - (r.baseUnitCost ?? 0);
      const casesDelta = (r.casesSold ?? 0) - (r.baseCasesSold ?? 0);
      const simRowCls = affected ? (isRowPaused ? 'row-sim-paused' : 'row-sim-affected') : '';
      const priceDiffNote = r.isPriceOverridden
        ? `<span class="sub-val amber">sim ${fmtSignedUsd(r.priceDelta, 2)}/cs (was ${fmtUsd(r.baseAvgBilledPrice)})</span>`
        : dispItem?.hasPriceGap
          ? `<span class="sub-val ${dispItem.hasBelowFloor ? 'up' : 'amber'}" title="Different prices across ${dispItem.tierCount} accounts">${fmtUsd(dispItem.minPrice)}–${fmtUsd(dispItem.maxPrice)} (${dispItem.tierCount} accts)</span>`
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
            <div class="pl-prod-wrap">
              <div class="pl-prod-info">
                <div class="prod-name" title="${esc(r.name)}">
                  <span class="pl-prod-title">${esc(r.name)}</span>
                  ${r.sku ? `<span class="sku-tag">${esc(r.sku)}</span>` : ''}
                  ${maBadgeHtml}
                </div>
                ${maChipsHtml}
                <div class="profit-share-bar" title="${fmtPct(r.profitSharePct, 1)} share of positive gross profit">
                  <div class="profit-share-fill ${r.profit < 0 ? 'loss' : ''}" style="width:${shareW.toFixed(1)}%"></div>
                </div>
              </div>
              <div class="pl-row-actions pl-row-actions-md" data-stop-drawer="1">
                ${hasDirectSkuSim ? `
                  <button type="button" class="btn-row-toggle ${pausedSimFgIds.has(r.fgId) ? 'off' : 'on'}" data-p-toggle-pause="${r.fgId}" title="${pausedSimFgIds.has(r.fgId) ? 'Turn this item’s sim back ON' : 'Pause this item’s sim in place'}">${pausedSimFgIds.has(r.fgId) ? 'OFF' : 'ON'}</button>
                ` : ''}
                ${affected ? `
                  <button type="button" class="btn-lstep pl-pin-btn ${isPinned ? 'pinned' : ''}" data-p-toggle-pin="p:${r.fgId}" title="${isPinned ? 'Return this item to its original row' : 'Pin this simulated item to the top'}">${isPinned ? '&darr; Row' : '&uarr; Top'}</button>
                ` : ''}
              </div>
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
      <div class="table-card scroll-table-card" id="profitsTableCard">
        <div class="table-scroll" id="profitsTableScroll">
          <table class="data-table profits-prod-table">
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
                ${pinnedProds.map((r) => renderProdRow(r, true)).join('')}
                ${pinnedProds.length && bodyProds.length ? buildTableSimDividerRow(pinnedProds.length, bodyProds.length, prodInPlace, 8) : ''}
                ${bodyProds.map((r) => renderProdRow(r, false)).join('')}
              ` : `<tr><td colspan="8" class="muted" style="text-align:center;padding:24px">${subView === 'drains' ? 'No money-losing or margin-dragging SKUs in this view!' : 'No products match your search.'}</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  const kpiGridHtml = `
    <!-- Profit Summary KPI Row (mounted inside sticky header) -->
    <div class="profits-kpi-grid">
      <button type="button" class="pkpi-card pkpi-clickable ${marginToneCls}" data-open-insight="mix" title="Click to view Where Your Revenue &amp; Margin Live and monthly trend">
        <span class="pkpi-label pkpi-label-row">
          <span>Real Blended Margin ${helpDotHtml('realMargin')}</span>
          <span class="pkpi-link-cue" aria-hidden="true">&#8599;</span>
        </span>
        <span class="pkpi-value">${fmtPct(pm.blendedMargin, 1)}</span>
        <span class="pkpi-sub">
          ${pm.hasAnyWhatIf && pm.whatIfMarginDeltaPts != null && Math.abs(pm.whatIfMarginDeltaPts) >= 0.05
            ? `Sim: ${pm.whatIfMarginDeltaPts >= 0 ? '+' : ''}${pm.whatIfMarginDeltaPts.toFixed(1)} pts (was ${fmtPct(pm.baseBlendedMargin, 1)})`
            : catalogAvg != null
              ? `Catalog Avg ${fmtPct(catalogAvg, 1)} (${gapPts >= 0 ? '+' : ''}${gapPts.toFixed(1)} pt gap)`
              : `${pm.orderCount} orders`}
        </span>
        <span class="pkpi-mix-bar" aria-hidden="true">
          <span class="bm-seg bm-healthy" style="width:${pm.bands.healthy.revSharePct.toFixed(1)}%"></span>
          <span class="bm-seg bm-watch" style="width:${pm.bands.watch.revSharePct.toFixed(1)}%"></span>
          <span class="bm-seg bm-low" style="width:${pm.bands.low.revSharePct.toFixed(1)}%"></span>
          <span class="bm-seg bm-neg" style="width:${pm.bands.negative.revSharePct.toFixed(1)}%"></span>
        </span>
      </button>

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
    <!-- Table Toolbar & Sub-view Switcher -->
    <div class="profits-table-toolbar">
      <div class="filter-pills" id="profitSubViewPills">
        <button type="button" class="fpill ${subView === 'products' ? 'active' : ''}" data-psub="products">By Product (${pm.productRows.length})</button>
        <button type="button" class="fpill ${subView === 'customers' ? 'active' : ''}" data-psub="customers">By Customer (${pm.customerRows.length})</button>
        <button type="button" class="fpill fpill-red ${subView === 'drains' ? 'active' : ''}" data-psub="drains">Money Losers &amp; Drags</button>
        <button type="button" class="fpill fpill-cyan ${subView === 'multi' ? 'active' : ''}" data-psub="multi">Multi-Account Spread (${dispersionModel?.summary?.discrepancyCount || dispersionModel?.summary?.multiCount || 0})</button>
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;justify-content:flex-end">
        <button type="button" class="fpill ${profitsAutoPinTop ? 'active' : ''}" id="btnProfitsAutoPin" title="ON: automatically pin simulated rows to the top. OFF: keep simulated rows in place unless you click ↑ Top on a row.">
          Auto-Pin Top: ${profitsAutoPinTop ? 'ON' : 'OFF'}
        </button>
        <div class="search-wrap" style="max-width:250px;min-width:170px">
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
      <span style="display:inline-flex;align-items:center;gap:6px">
        <span>${pm.fallbackPriceLines > 0 ? `Note: ${pm.fallbackPriceLines} order lines used catalog price fallback` : 'Actual billed order prices vs current BOM cost'}</span>
        <button type="button" class="btn-xs" id="btnProfitsResort" title="Re-sort rows now using updated simulated values" style="${hasAffectedProfits && sortBy !== 'name' ? '' : 'visibility:hidden;pointer-events:none'}" ${hasAffectedProfits && sortBy !== 'name' ? '' : 'tabindex="-1" aria-hidden="true"'}>&#8635; Re-sort</button>
      </span>
    </div>

    ${tableHtml}
  `;
  syncViewportHeights();
  const nextProfitsScroll = document.getElementById('profitsTableScroll');
  if (nextProfitsScroll && prevProfitsScroll > 0) nextProfitsScroll.scrollTop = prevProfitsScroll;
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
   TAB 3: INVENTORY USE & COST LEVERS (Unified Input Command Center)
   ========================================================================== */

function renderWhereUsedTab() {
  document.querySelectorAll('#whereUsedFilter .fpill').forEach((b) => {
    b.classList.toggle('active', b.dataset.wu === whereUsedFilter);
  });

  const pm = profitsModel;
  const hasSales = Boolean(pm?.hasFilteredSales);
  const periodLbl = periodShortLabel(pm?.period || prefs.profitPeriod || '12m');
  const leverById = pm?.inputLeverById || new Map();
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // Update dynamic Spend header & KPI Strip
  const thSpend = document.getElementById('thWuSpend');
  if (thSpend) {
    thSpend.hidden = !hasSales;
    thSpend.textContent = `${periodLbl} Spend`;
  }
  if (!hasSales && (whereUsedSortBy === 'spend' || whereUsedSortBy === 'impact')) {
    whereUsedSortBy = 'fgCount';
    whereUsedSortDir = 'desc';
  }

  const kpiStrip = document.getElementById('wuKpiStrip');
  if (kpiStrip) {
    if (hasSales) {
      const laborSpend = (pm.laborLevers || []).reduce((s, l) => s + (l.baseSpend || 0), 0);
      const laborHrs = (pm.laborLevers || []).reduce((s, l) => s + (l.totalQty || 0), 0);
      const rmPkgSpend = (pm.topInputLevers || []).reduce((s, r) => s + (r.baseSpend || 0), 0);
      const activeRmPkgCnt = (pm.topInputLevers || []).filter((r) => r.baseSpend > 0).length;
      const top5Save = (pm.topInputLevers || []).slice(0, 5).reduce((s, r) => s + (r.tenPctSavings || 0), 0);
      const costSimCount = Object.keys(whatIfCosts).length;
      const simCogsDelta = pm.whatIfCogsDelta || 0;
      const simProfitDelta = pm.whatIfProfitDelta || 0;
      const simMarginPts = pm.whatIfMarginDeltaPts || 0;

      kpiStrip.innerHTML = `
        <div class="pkpi-card">
          <span class="pkpi-label">Total BOM COGS (${esc(periodLbl)})</span>
          <span class="pkpi-value">${fmtCompactUsd(pm.totalCogs)}</span>
          <span class="pkpi-sub">${Math.abs(simCogsDelta) >= 1 ? `Cost sim: ${fmtSignedUsd(simCogsDelta, 0)}` : `${pm.orderCount} ${pm.includeOpen ? 'orders' : 'completed orders'}`}</span>
        </div>
        <div class="pkpi-card">
          <span class="pkpi-label">Direct Labor Spend</span>
          <span class="pkpi-value">${fmtCompactUsd(laborSpend)}</span>
          <span class="pkpi-sub">${laborHrs.toLocaleString('en-US', { maximumFractionDigits: 0 })} total hrs (${pm.totalCogs > 0 ? Math.round((laborSpend / pm.totalCogs) * 100) : 0}% of COGS)</span>
        </div>
        <div class="pkpi-card">
          <span class="pkpi-label">Ingredients &amp; Packaging</span>
          <span class="pkpi-value">${fmtCompactUsd(rmPkgSpend)}</span>
          <span class="pkpi-sub">${activeRmPkgCnt} active inputs with ${esc(periodLbl)} spend</span>
        </div>
        <div class="pkpi-card ${simEnabled && Math.abs(simProfitDelta) >= 1 ? (simProfitDelta >= 0 ? 'pkpi-green' : 'pkpi-red') : 'pkpi-indigo'}">
          <span class="pkpi-label">${costSimCount > 0 ? (simEnabled ? 'Active Sim Impact' : 'Paused Sim') : 'Top-5 Lever Potential'}</span>
          <span class="pkpi-value">${costSimCount > 0 ? (simEnabled ? fmtSignedUsd(simProfitDelta, 0) : 'Baseline') : `+${fmtCompactUsd(top5Save)}`}</span>
          <span class="pkpi-sub">${costSimCount > 0 ? (simEnabled ? `Real Margin ${fmtPct(pm.blendedMargin, 1)} (${simMarginPts >= 0 ? '+' : ''}${simMarginPts.toFixed(1)} pt)` : `${costSimCount} ${costSimCount === 1 ? 'input' : 'inputs'} saved · toggle Sim: ON`) : 'Saving 10% on top 5 raw materials'}</span>
        </div>
      `;
    } else {
      kpiStrip.innerHTML = '';
    }
  }

  const q = (document.getElementById('whereUsedSearch')?.value || '').trim().toLowerCase();
  const list = [];

  for (const li of model.leafItems) {
    const isLabor = li.id === LABOR_BAKERY_ID || li.id === LABOR_PACKAGING_ID;
    const isPkg = !isLabor && (li.category || '').toLowerCase() === 'packaging';
    const isRm = !isLabor && !isPkg && li.property === 'raw_material';

    if (whereUsedFilter === 'labor' && !isLabor) continue;
    if (whereUsedFilter === 'raw_material' && !isRm) continue;
    if (whereUsedFilter === 'packaging' && !isPkg) continue;
    if (whereUsedFilter === 'work_in_progress') continue;
    if (q && !li.name.toLowerCase().includes(q) && !li.sku.toLowerCase().includes(q) && !(li.category || '').toLowerCase().includes(q)) continue;

    const lev = leverById.get(li.id) || null;
    const baseSpend = lev?.baseSpend || 0;
    const totalQty = lev?.totalQty || 0;
    const profitImpact = lev?.profitImpact || 0;
    const baselinePotential = isLabor ? (lev?.oneDollarImpact || 0) : (lev?.tenPctSavings || 0);
    const isSavedSim = hasOwn(whatIfCosts, li.id);

    list.push({
      id: li.id,
      name: li.name,
      sku: li.sku,
      category: isLabor ? 'Labor' : isPkg ? 'Packaging' : (li.category || li.property),
      uom: li.uom,
      stdCost: li.stdCost,
      simCost: li.simCost,
      cost: li.simCost,
      isOverridden: li.isOverridden,
      isSavedSim,
      isLabor,
      isPkg,
      isWip: false,
      fgCount: li.usedInFgCount,
      baseSpend,
      totalQty,
      profitImpact,
      baselinePotential,
      impactSortVal: isSavedSim && simEnabled ? Math.abs(profitImpact) : baselinePotential,
      impactedFgs: li.impactedFgs,
    });
  }

  if (whereUsedFilter === 'all' || whereUsedFilter === 'work_in_progress') {
    for (const w of model.wipRows) {
      if (q && !w.name.toLowerCase().includes(q) && !w.sku.toLowerCase().includes(q)) continue;
      const wipSimUnit = w.whatIfUnit ?? w.cascadedUnit;
      list.push({
        id: w.id,
        name: w.name,
        sku: w.sku,
        category: 'WIP',
        uom: w.uom,
        stdCost: w.cascadedUnit,
        simCost: wipSimUnit,
        cost: wipSimUnit,
        isOverridden: Math.abs(wipSimUnit - w.cascadedUnit) >= 0.0005,
        isSavedSim: false,
        isLabor: false,
        isPkg: false,
        isWip: true,
        fgCount: w.usedInCount,
        baseSpend: 0,
        totalQty: 0,
        profitImpact: 0,
        baselinePotential: 0,
        impactSortVal: 0,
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
              simCostPerCase: qtyPerCase * wipSimUnit,
            };
          }),
      });
    }
  }

  document.querySelectorAll('#panel-whereused th.sortable[data-wusort]').forEach((th) => {
    const active = th.dataset.wusort === whereUsedSortBy;
    th.classList.toggle('active-sort', active);
    th.classList.toggle('desc', active && whereUsedSortDir === 'desc');
  });

  const prevWuScroll = document.getElementById('wuTableScroll')?.scrollTop || 0;
  const wuDir = whereUsedSortDir === 'asc' ? 1 : -1;
  const sortWuList = (arr) => arr.slice().sort((a, b) => {
    if (whereUsedSortBy === 'name') return a.name.localeCompare(b.name) * wuDir;
    if (whereUsedSortBy === 'category') return String(a.category || '').localeCompare(String(b.category || '')) * wuDir || a.name.localeCompare(b.name);
    if (whereUsedSortBy === 'cost') return ((a.simCost || 0) - (b.simCost || 0)) * wuDir || a.name.localeCompare(b.name);
    if (whereUsedSortBy === 'spend') {
      if (a.baseSpend !== b.baseSpend) return (a.baseSpend - b.baseSpend) * wuDir;
      return (b.fgCount - a.fgCount) || a.name.localeCompare(b.name);
    }
    if (whereUsedSortBy === 'impact') {
      if (a.impactSortVal !== b.impactSortVal) return (a.impactSortVal - b.impactSortVal) * wuDir;
      return (b.baseSpend - a.baseSpend) || a.name.localeCompare(b.name);
    }
    return (a.fgCount - b.fgCount) * wuDir || a.name.localeCompare(b.name);
  });

  // Frozen static row order across inline edits (only re-sorts on column click or Re-sort button!)
  const wuOrderCtx = `${whereUsedFilter}|${whereUsedSortBy}|${whereUsedSortDir}|${hasSales}`;
  if (!wuFrozenOrder || wuOrderContextKey !== wuOrderCtx || list.some((it) => !wuFrozenOrder.has(it.id))) {
    const initialSorted = sortWuList(list);
    wuFrozenOrder = new Map(initialSorted.map((it, idx) => [it.id, idx]));
    wuOrderContextKey = wuOrderCtx;
  }
  list.sort((a, b) => (wuFrozenOrder.get(a.id) ?? 999999) - (wuFrozenOrder.get(b.id) ?? 999999));

  const wuAutoPinTop = prefs.wuAutoPinTop !== false;
  const isWuPinned = (it) => {
    if (!it.isSavedSim) return false;
    return wuAutoPinTop ? !wuUnpinnedTopIds.has(it.id) : wuPinnedTopIds.has(it.id);
  };
  const pinnedItems = list.filter(isWuPinned);
  const bodyItems = list.filter((it) => !isWuPinned(it));
  const simInPlaceCount = bodyItems.filter((it) => it.isSavedSim).length;
  const colSpan = hasSales ? 6 : 5;

  const btnWuAutoPin = document.getElementById('btnWuAutoPin');
  if (btnWuAutoPin) {
    btnWuAutoPin.classList.toggle('active', wuAutoPinTop);
    btnWuAutoPin.textContent = `Auto-Pin Top: ${wuAutoPinTop ? 'ON' : 'OFF'}`;
  }
  const wuSortNote = document.getElementById('wuSortNote');
  if (wuSortNote) {
    const sortNames = { name: 'Name', category: 'Category', fgCount: 'Used In', spend: `${periodLbl} Spend`, cost: 'Unit Cost', impact: 'Sim Impact' };
    wuSortNote.textContent = `Sorted by ${sortNames[whereUsedSortBy] || whereUsedSortBy} (locked while editing)`;
  }
  const btnWuResort = document.getElementById('btnWuResort');
  if (btnWuResort) {
    const showRes = (pinnedItems.length + simInPlaceCount > 0) && (whereUsedSortBy === 'cost' || whereUsedSortBy === 'impact');
    btnWuResort.style.visibility = showRes ? '' : 'hidden';
    btnWuResort.style.pointerEvents = showRes ? '' : 'none';
    btnWuResort.tabIndex = showRes ? 0 : -1;
    btnWuResort.setAttribute('aria-hidden', String(!showRes));
  }

  const countNote = document.getElementById('whereUsedCountNote');
  if (countNote) {
    countNote.textContent =
      `Showing ${list.length} inputs` +
      (pinnedItems.length ? ` · ${pinnedItems.length} pinned at top` : '') +
      (simInPlaceCount ? ` · ${simInPlaceCount} simulated in place` : '') +
      ' · Edit any cost inline · Click a row to expand impacted Finished Goods';
  }

  const renderWuRow = (it, isPinned) => {
    const isOpen = selectedWhereUsedId === it.id;
    const dec = it.stdCost < 0.1 ? 4 : 2;
    const step = it.isLabor ? '0.25' : (it.stdCost < 0.1 ? '0.005' : '0.05');
    const isItemPaused = pausedSimCostIds.has(it.id) || !simEnabled;
    const rowSimCls = it.isSavedSim ? (isItemPaused ? 'row-sim-paused' : 'row-sim-affected') : '';
    const catCls = it.isLabor ? 'fp-amber' : it.isPkg ? 'fp-indigo' : it.isWip ? 'fp-wip' : 'fp-gray';
    const savedVal = it.isSavedSim ? Number(whatIfCosts[it.id]) : it.stdCost;
    const displayCostVal = it.isSavedSim ? savedVal : it.simCost;
    const savedPctDiff = it.stdCost > 0 ? ((savedVal - it.stdCost) / it.stdCost) * 100 : 0;
    const pctDiff = it.stdCost > 0 ? ((it.simCost - it.stdCost) / it.stdCost) * 100 : 0;
    const hasSpend = hasSales && it.baseSpend > 0;

    let costCellHtml = '';
    if (it.isWip) {
      const wipDelta = it.simCost - it.stdCost;
      costCellHtml = `
        <div class="wu-cost-cell">
          <div><strong>${fmtUsd(it.simCost, 4)}</strong><span class="muted">/${esc(it.uom)}</span></div>
          ${Math.abs(wipDelta) >= 0.0005
            ? `<span class="wu-unit-sub amber">sim ${fmtSignedUsd(wipDelta, 4)} (base ${fmtUsd(it.stdCost, 4)})</span>`
            : `<span class="wu-unit-sub">derived from BOM</span>`}
        </div>
      `;
    } else if (it.isLabor) {
      costCellHtml = `
        <div class="wu-cost-cell" data-stop-wu="1">
          <div class="lever-ctrl">
            <button type="button" class="btn-lstep" data-wu-cstep="${it.id}:-1" title="Subtract $1/hr">&minus;$1</button>
            <input type="number" step="0.25" min="0" class="inline-input lever-in ${it.isSavedSim ? 'modified' : ''}" name="wu-cost-${it.id}" value="${displayCostVal.toFixed(2)}" data-wu-cost="${it.id}" aria-label="Simulated hourly rate for ${esc(it.name)}" title="Simulated hourly rate" />
            <button type="button" class="btn-lstep" data-wu-cstep="${it.id}:1" title="Add $1/hr">+$1</button>
          </div>
          <span class="wu-unit-sub ${it.isSavedSim && !isItemPaused ? 'amber' : ''}">${it.isSavedSim ? (isItemPaused ? `paused (base ${fmtUsd(it.stdCost, 2)}/hr)` : `base ${fmtUsd(it.stdCost, 2)}/hr`) : 'per hour'}</span>
        </div>
      `;
    } else {
      costCellHtml = `
        <div class="wu-cost-cell" data-stop-wu="1">
          <div class="lever-ctrl">
            <button type="button" class="btn-lstep" data-wu-cpct="${it.id}:-10" title="Simulate 10% lower cost">&minus;10%</button>
            <input type="number" step="${step}" min="0" class="inline-input lever-in ${it.isSavedSim ? 'modified' : ''}" name="wu-cost-${it.id}" value="${displayCostVal.toFixed(dec)}" data-wu-cost="${it.id}" aria-label="Simulated cost for ${esc(it.name)}" title="Simulated cost per ${esc(it.uom)}" />
            <button type="button" class="btn-lstep" data-wu-cpct="${it.id}:10" title="Simulate 10% higher cost">+10%</button>
          </div>
          <span class="wu-unit-sub ${it.isSavedSim && !isItemPaused ? 'amber' : ''}">${it.isSavedSim ? (isItemPaused ? `paused (base ${fmtUsd(it.stdCost, dec)})` : `base ${fmtUsd(it.stdCost, dec)}/${esc(it.uom)}`) : `per ${esc(it.uom)}`}</span>
        </div>
      `;
    }

    let impactHtml = '<strong class="muted">—</strong>';
    if (it.isWip) {
      impactHtml = '<strong class="muted">—</strong><span class="sub-val">edit ingredients</span>';
    } else if (it.isSavedSim && isItemPaused) {
      impactHtml = it.isLabor
        ? `<strong class="muted">Paused</strong><span class="sub-val">${fmtSignedUsd(savedVal - it.stdCost, 2)}/hr</span>`
        : `<strong class="muted">Paused</strong><span class="sub-val">${savedPctDiff >= 0 ? '+' : ''}${savedPctDiff.toFixed(1)}%</span>`;
    } else if (it.isOverridden) {
      if (hasSpend) {
        const sub = it.isLabor ? `${fmtSignedUsd(it.simCost - it.stdCost, 2)}/hr` : `${pctDiff >= 0 ? '+' : ''}${pctDiff.toFixed(1)}%`;
        impactHtml = `<strong style="color:${it.profitImpact >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(it.profitImpact, 0)}</strong><span class="sub-val">${sub}</span>`;
      } else {
        const lbl = it.isLabor ? `${fmtSignedUsd(it.simCost - it.stdCost, 2)}/hr` : `${pctDiff >= 0 ? '+' : ''}${pctDiff.toFixed(1)}%`;
        impactHtml = `<strong style="color:var(--accent)">${lbl}</strong><span class="sub-val">${hasSales ? '$0 in period' : 'active sim'}</span>`;
      }
    } else if (hasSpend) {
      impactHtml = it.isLabor
        ? `<strong style="color:var(--fg-secondary)">&plusmn;${fmtCompactUsd(it.baselinePotential)}</strong><span class="sub-val">per $1/hr</span>`
        : `<strong style="color:var(--fg-secondary)">+${fmtCompactUsd(it.baselinePotential)}</strong><span class="sub-val">per &minus;10%</span>`;
    } else if (hasSales) {
      impactHtml = '<strong class="muted">—</strong><span class="sub-val">$0 in period</span>';
    }

    const expandHtml = isOpen ? `
      <tr class="wu-expand-row">
        <td colspan="${colSpan}">
          <div class="wu-expand-box">
            <div class="wu-expand-head">
              <div>
                <strong>${esc(it.name)}</strong>
                <span class="muted"> · ${it.isOverridden ? `Sim Cost: <strong>${fmtUsd(it.simCost, dec)}/${esc(it.uom)}</strong> (base ${fmtUsd(it.stdCost, dec)})` : `Standard Cost: <strong>${fmtUsd(it.stdCost, dec)}/${esc(it.uom)}</strong>`} · Used in <strong>${it.impactedFgs.length}</strong> active formulas</span>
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
                  ${it.impactedFgs.length ? it.impactedFgs.map((u) => {
                    const simLine = u.simCostPerCase != null ? u.simCostPerCase : u.qtyPerCase * it.simCost;
                    const deltaLine = simLine - u.costPerCase;
                    return `
                      <tr class="clickable" data-fg-id="${u.fgId}">
                        <td><strong>${esc(u.name)}</strong> ${u.sku ? `<span class="sku-tag">${esc(u.sku)}</span>` : ''}</td>
                        <td class="num">${u.qtyPerCase.toFixed(3)} ${esc(it.uom)}</td>
                        <td class="num">
                          <strong>${fmtUsd(simLine)}</strong>
                          ${Math.abs(deltaLine) >= 0.005 ? `<span class="sub-val ${deltaLine > 0 ? 'up' : 'down'}">${fmtSignedUsd(deltaLine)}</span>` : ''}
                        </td>
                      </tr>
                    `;
                  }).join('') : '<tr><td colspan="3" class="muted">Not pulled by any active BOM.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </td>
      </tr>
    ` : '';

    return `
      <tr class="clickable ${isOpen ? 'row-selected' : ''} ${rowSimCls}" data-wu-select="${it.id}">
        <td>
          <div class="pl-prod-wrap">
            <div class="wu-input-cell" style="min-width:0;flex:1">
              <span class="wu-chev">${isOpen ? '▾' : '▸'}</span>
              <div style="min-width:0;flex:1">
                <div class="prod-name" title="${esc(it.name)}">
                  <span class="pl-prod-title">${esc(it.name)}</span>
                  ${it.sku ? `<span class="sku-tag">${esc(it.sku)}</span>` : ''}
                </div>
                ${hasSpend ? `<span class="sub-val">${it.isLabor ? `${it.totalQty.toLocaleString('en-US', { maximumFractionDigits: 0 })} hrs` : `${fmtQty(it.totalQty)} ${esc(it.uom)}`} used in ${esc(periodLbl)}</span>` : ''}
              </div>
            </div>
            <div class="pl-row-actions" data-stop-wu="1">
              ${it.isSavedSim ? `
                <button type="button" class="btn-row-toggle ${pausedSimCostIds.has(it.id) ? 'off' : 'on'}" data-wu-toggle-pause="${it.id}" title="${pausedSimCostIds.has(it.id) ? 'Turn this input simulation back ON' : 'Pause this input simulation in place'}">${pausedSimCostIds.has(it.id) ? 'OFF' : 'ON'}</button>
                <button type="button" class="btn-lstep pl-pin-btn ${isPinned ? 'pinned' : ''}" data-wu-toggle-pin="${it.id}" title="${isPinned ? 'Return this edited input to its original row (keeps your edit)' : 'Push this edited input to the top'}">${isPinned ? '&darr; Row' : '&uarr; Top'}</button>
                <button type="button" class="btn-lstep pl-reset-one" data-wu-reset-one="${it.id}" title="Reset this input to baseline">&times;</button>
              ` : ''}
            </div>
          </div>
        </td>
        <td><span class="flag-pill ${catCls}">${esc(it.category)}</span></td>
        <td class="ctr num">
          <strong>${it.fgCount}</strong>
          <span class="sub-val">${it.isWip ? (it.fgCount === 1 ? 'BOM' : 'BOMs') : (it.fgCount === 1 ? 'SKU' : 'SKUs')}</span>
        </td>
        ${hasSales ? `
          <td class="num">
            ${hasSpend
              ? `<strong>${fmtCompactUsd(it.baseSpend)}</strong><span class="sub-val">${it.isLabor ? `${it.totalQty.toLocaleString('en-US', { maximumFractionDigits: 0 })} hrs` : `${fmtQty(it.totalQty)} ${esc(it.uom)}`}</span>`
              : `<span class="muted">${it.isWip ? '—' : '$0'}</span>`}
          </td>
        ` : ''}
        <td class="ctr" data-stop-wu="1">${costCellHtml}</td>
        <td class="num">${impactHtml}</td>
      </tr>
      ${expandHtml}
    `;
  };

  const dividerHtml = pinnedItems.length && bodyItems.length
    ? `
      <tr class="table-sim-divider">
        <td colspan="${colSpan}">
          <div class="table-sim-divider-inner">
            <span>&#8593; ${simEnabled ? 'Pinned at Top' : 'Paused Sim'} (${pinnedItems.length})</span>
            <span class="table-sim-divider-line" aria-hidden="true"></span>
            <span>${simInPlaceCount > 0 ? `List (${bodyItems.length} · ${simInPlaceCount} simulated in place)` : `Other Inputs (${bodyItems.length})`}</span>
          </div>
        </td>
      </tr>
    `
    : '';

  document.getElementById('whereUsedTbody').innerHTML = list.length
    ? `${pinnedItems.map((it) => renderWuRow(it, true)).join('')}${dividerHtml}${bodyItems.map((it) => renderWuRow(it, false)).join('')}`
    : `<tr><td colspan="${colSpan}" class="muted" style="text-align:center;padding:28px;">No inputs match your search.</td></tr>`;
  syncViewportHeights();
  const nextWuScroll = document.getElementById('wuTableScroll');
  if (nextWuScroll && prevWuScroll > 0) nextWuScroll.scrollTop = prevWuScroll;
}

/* ==========================================================================
   TAB 4: FORECASTING & PLANNING (PRICE ARCHITECTURE, ELASTICITY & PRUNING)
   ========================================================================== */

function renderPlanningAccountBar() {
  const wrap = document.getElementById('planningAccountPills');
  if (!wrap) return;
  const defAcc = model.defaultAccount;
  const adminOnlySet = getAdminOnlyAccountSet();

  const pills = [];
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === 'all' ? 'active' : ''}" data-placct="all">
      <span>All Accounts</span>
    </button>
  `);
  pills.push(`
    <button type="button" class="acct-pill ${prefs.accountView === defAcc.id ? 'active' : ''}" data-placct="${esc(defAcc.id)}">
      <span class="acct-dot" style="background:${esc(defAcc.color)}"></span>
      <span>${esc(defAcc.name)}</span>
    </button>
  `);

  for (const acc of state.accounts) {
    if (acc.isDefault) continue;
    const isAdminOnly = adminOnlySet.has(acc.id);
    if (isAdminOnly && !prefs.editUnlocked) continue;
    pills.push(`
      <button type="button" class="acct-pill ${isAdminOnly ? 'acct-pill-admin' : ''} ${prefs.accountView === acc.id ? 'active' : ''}" data-placct="${esc(acc.id)}">
        <span class="acct-dot" style="background:${esc(acc.color || '#334155')}"></span>
        <span>${esc(accountDisplayLabel(acc))}</span>
      </button>
    `);
  }
  wrap.innerHTML = pills.join('');

  document.querySelectorAll('#planningPeriodPills .fpill').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.plperiod === (prefs.profitPeriod || '12m'));
  });
  const openBtn = document.getElementById('btnPlanningToggleOpen');
  if (openBtn) {
    const openCnt = profitsModel?.openOrderCountInWindow || 0;
    openBtn.classList.toggle('active', Boolean(prefs.profitIncludeOpen));
    openBtn.textContent = openCnt > 0 ? `+ Open/Pending (${openCnt})` : '+ Open/Pending';
  }
}

function renderPlanningGuide() {
  const panel = document.getElementById('planningGuidePanel');
  const btn = document.getElementById('btnTogglePlanningGuide');
  if (btn) {
    btn.classList.toggle('active', showPlanningGuide);
    btn.setAttribute('aria-expanded', String(showPlanningGuide));
  }
  if (!panel) return;
  panel.hidden = !showPlanningGuide;
  if (!showPlanningGuide) {
    panel.innerHTML = '';
    syncViewportHeights();
    return;
  }
  panel.innerHTML = `
    <div class="pg-head">
      <div class="pg-head-title">
        <span>How to Use Forecasting &amp; Planning</span>
        <span class="muted" style="font-size:11.5px;font-weight:600">Everything here is a live read-only sandbox &mdash; Wherefour is never altered.</span>
      </div>
      <button type="button" class="btn-xs" id="btnClosePlanningGuide">Hide Guide</button>
    </div>
    <div class="pg-grid">
      <div class="pg-card">
        <div class="pg-card-title">1. Set &ldquo;Assume That&rdquo; &amp; Guardrails</div>
        <div class="pg-card-body">Choose how much volume you assume drops per +10% price hike (default <strong>&minus;5% / +10%</strong>) and set your <strong>Min Margin</strong> floor and <strong>Max Margin</strong> cap.</div>
        <div class="pg-card-ex">Items already above Max Margin stay untouched during bulk adjustments.</div>
      </div>
      <div class="pg-card">
        <div class="pg-card-title">2. Use the Strategy Dial</div>
        <div class="pg-card-body">Toggle the single slider between <strong>Margin</strong> (lift red items toward floor), <strong>Profit</strong> (nudge underperformers where volume holds), or <strong>Fairness</strong> (tighten spread).</div>
        <div class="pg-card-ex">Scope the dial to All Accounts or one specific Customer Account.</div>
      </div>
      <div class="pg-card">
        <div class="pg-card-title">3. Stack Targeted Rules</div>
        <div class="pg-card-body">Target specific accounts, items under a <strong>Margin %</strong> or <strong>$/Labor Hr</strong>, <strong>Top Margin Drags</strong>, or <strong>Checked Items</strong> &mdash; including raising to a target <strong>$/Hr</strong> floor.</div>
        <div class="pg-card-ex">Every draft rule previews matched SKUs and estimated profit impact before you apply.</div>
      </div>
      <div class="pg-card">
        <div class="pg-card-title">4. Open Interactive Lab &#8599;</div>
        <div class="pg-card-body">Stress-test ingredient inflation &amp; wage raises, solve Goal-Seek targets, watch the Margin Spread chart shift live, and compare saved snapshots side by side.</div>
        <div class="pg-card-ex">Toggle <strong>Sim: ON / OFF</strong> anytime to compare against baseline.</div>
      </div>
    </div>
  `;
  syncViewportHeights();
}

function buildRedCompareHtml(s) {
  const redDelta = s.redRevDeltaPts;
  const redDeltaTxt = Math.abs(redDelta) >= 0.05
    ? `${redDelta > 0 ? '+' : ''}${redDelta.toFixed(1)} pts`
    : 'No change';
  const redDeltaCls = redDelta < -0.05 ? 'down' : redDelta > 0.05 ? 'up' : '';
  const mkSegs = (b) => `
    <span class="bm-seg bm-healthy" style="width:${b.healthy.revSharePct.toFixed(1)}%"></span>
    <span class="bm-seg bm-watch" style="width:${b.watch.revSharePct.toFixed(1)}%"></span>
    <span class="bm-seg bm-low" style="width:${b.low.revSharePct.toFixed(1)}%"></span>
    <span class="bm-seg bm-neg" style="width:${b.negative.revSharePct.toFixed(1)}%"></span>
  `;
  return `
    <div class="pl-red-compare">
      <div class="pl-rc-row">
        <span class="pl-rc-lbl">Now</span>
        <div class="pl-rc-bar">${mkSegs(s.baseBands)}</div>
        <span class="pl-rc-num num">${s.baseRedRevPct.toFixed(1)}% red</span>
      </div>
      <div class="pl-rc-row">
        <span class="pl-rc-lbl">Plan</span>
        <div class="pl-rc-bar">${mkSegs(s.bands)}</div>
        <span class="pl-rc-num num ${redDeltaCls}"><strong>${s.redRevPct.toFixed(1)}%</strong> (${redDeltaTxt})</span>
      </div>
    </div>
  `;
}

function renderPlanningKpis() {
  const mount = document.getElementById('planningKpiMount');
  if (!mount || !planModel) return;
  const s = planModel.summary;
  const redTh = getPlanningFloorMargin();
  const yelTh = Math.max(state.settings.yellowThreshold, redTh + 5);
  const marginTone =
    s.blendedMargin == null ? '' :
    s.blendedMargin < redTh ? 'pkpi-red' :
    s.blendedMargin < yelTh ? 'pkpi-amber' : 'pkpi-green';
  const profDeltaCls = s.profitDelta > 1 ? 'pkpi-green' : s.profitDelta < -1 ? 'pkpi-red' : (s.profit < 0 ? 'pkpi-red' : 'pkpi-green');
  const redTone = s.redRevPct >= 30 ? 'pkpi-red' : s.redRevPct >= 15 ? 'pkpi-amber' : 'pkpi-green';
  const hrsFreed = -s.laborHoursDelta; // positive = hours saved!
  const fteFreed = Math.abs(hrsFreed) / 2080;
  const hasEdits = s.changedSkuCount > 0 || Math.abs(s.profitDelta) >= 1;

  const pphNow = s.simProfitPerLaborHr != null ? fmtUsd(s.simProfitPerLaborHr, 0) + '/hr' : '—';
  const pphDelta = s.simProfitPerLaborHr != null && s.baseProfitPerLaborHr != null
    ? Math.round(s.simProfitPerLaborHr - s.baseProfitPerLaborHr)
    : 0;
  const pphDeltaTag = Math.abs(pphDelta) >= 1
    ? `<span class="pkpi-inline-delta ${pphDelta > 0 ? 'up-good' : 'down-bad'}">${pphDelta > 0 ? '+' : '−'}$${Math.abs(pphDelta)}</span>`
    : '';

  const workloadSubHtml = hrsFreed >= 0.5
    ? `${Math.round(hrsFreed).toLocaleString('en-US')} hrs saved${fteFreed >= 0.05 ? ` (${fteFreed.toFixed(1)} FTE)` : ''} · ${s.droppedSkus > 0 ? `${s.droppedSkus} stopped` : `${s.casesDeltaPct.toFixed(0)}% cs`}`
    : hrsFreed <= -0.5
      ? `+${Math.round(-hrsFreed).toLocaleString('en-US')} hrs added · +${Math.abs(s.casesDeltaPct).toFixed(1)}% cs`
      : `${Math.round(s.baseLaborHours).toLocaleString('en-US')} labor hrs · ${hasEdits ? '0% vol change' : `${s.activeSkuCount} active items`}`;

  mount.innerHTML = `
    <div class="profits-kpi-grid">
      <button type="button" class="pkpi-card pkpi-clickable ${marginTone}" data-open-plmodal="stress" title="Click for Stress-Test Matrix, Margin Spread Chart &amp; Customer Impact">
        <span class="pkpi-label pkpi-label-row">
          <span>Projected Real Margin ${helpDotHtml('plRealMargin')}</span>
          <span class="pkpi-link-cue" aria-hidden="true">&#8599;</span>
        </span>
        <span class="pkpi-value">${fmtPct(s.blendedMargin, 1)}</span>
        <span class="pkpi-sub">
          ${Math.abs(s.marginDeltaPts) >= 0.05
            ? `${s.marginDeltaPts >= 0 ? 'Up +' : 'Down −'}${Math.abs(s.marginDeltaPts).toFixed(1)} pts from ${fmtPct(s.baseMargin, 1)}${planModel.isCatalogPreview ? ' (preview)' : ''}`
            : planModel.isCatalogPreview
              ? `Catalog preview (${s.activeSkuCount} items · 100 cs/ea)`
              : `Baseline ${fmtPct(s.baseMargin, 1)} · Click for Analysis`}
        </span>
        <span class="pkpi-mix-bar" aria-hidden="true">
          <span class="bm-seg bm-healthy" style="width:${s.bands.healthy.revSharePct.toFixed(1)}%"></span>
          <span class="bm-seg bm-watch" style="width:${s.bands.watch.revSharePct.toFixed(1)}%"></span>
          <span class="bm-seg bm-low" style="width:${s.bands.low.revSharePct.toFixed(1)}%"></span>
          <span class="bm-seg bm-neg" style="width:${s.bands.negative.revSharePct.toFixed(1)}%"></span>
        </span>
      </button>

      <div class="pkpi-card ${profDeltaCls}">
        <span class="pkpi-label">Projected Gross Profit ${helpDotHtml('plGrossProfit')}</span>
        <span class="pkpi-value">${fmtCompactUsd(s.profit, s.profit < 0)}</span>
        <span class="pkpi-sub">
          ${Math.abs(s.profitDelta) >= 1
            ? `${fmtCompactUsd(s.profitDelta, true)} (${s.profitDeltaPct >= 0 ? '+' : ''}${s.profitDeltaPct.toFixed(1)}%)${Math.abs(s.elasticityDragDollars) >= 10 ? ` · if held: ${fmtCompactUsd(s.volumeHoldProfitDelta, true)}` : ''}`
            : `Baseline ${fmtCompactUsd(s.baseProfit, s.baseProfit < 0)} · ${s.changedSkuCount} items adjusted`}
        </span>
      </div>

      <div class="pkpi-card">
        <span class="pkpi-label">Projected Revenue ${helpDotHtml('plRevenue')}</span>
        <span class="pkpi-value">${fmtCompactUsd(s.revenue)}</span>
        <span class="pkpi-sub">
          ${Math.abs(s.revenueDelta) >= 1
            ? `${fmtCompactUsd(s.revenueDelta, true)} (${s.revenueDeltaPct >= 0 ? '+' : ''}${s.revenueDeltaPct.toFixed(1)}%) · avg price ${s.avgPriceChangePct >= 0 ? '+' : ''}${s.avgPriceChangePct.toFixed(1)}%`
            : `Baseline ${fmtCompactUsd(s.baseRevenue)} · ${fmtQty(s.baseCases)} cases`}
        </span>
      </div>

      <button type="button" class="pkpi-card pkpi-clickable ${redTone}" data-pl-quickfilter="red" title="Click to filter table to Under-${redTh}% Red items">
        <span class="pkpi-label pkpi-label-row">
          <span>Area in the Red (&lt;${redTh}%) ${helpDotHtml('plRedArea')}</span>
          <span class="pkpi-link-cue" aria-hidden="true">&#8595;</span>
        </span>
        <span class="pkpi-value">${s.redRevPct.toFixed(1)}% <span style="font-size:12px;font-weight:700;color:var(--fg-muted)">of sales</span></span>
        <span class="pkpi-sub">
          ${Math.abs(s.redRevDeltaPts) >= 0.05
            ? `${s.redRevDeltaPts <= 0 ? 'Down ' : 'Up +'}${Math.abs(s.redRevDeltaPts).toFixed(1)} pts from ${s.baseRedRevPct.toFixed(1)}% · ${s.redSkus} left`
            : `${s.baseRedSkus} items under ${redTh}%${s.baseLosingSkus > 0 ? ` · ${s.baseLosingSkus} losing ${fmtCompactUsd(Math.abs(s.baseLosingDollars))}` : ''}`}
        </span>
      </button>

      <button type="button" class="pkpi-card pkpi-clickable pkpi-indigo" data-open-plmodal="stress" title="Click to open Analysis and inspect labor hours saved and profit per hour">
        <span class="pkpi-label pkpi-label-row">
          <span>Profit / Hr &amp; Workload ${helpDotHtml('plWorkload')}</span>
          <span class="pkpi-link-cue" aria-hidden="true">&#8599;</span>
        </span>
        <span class="pkpi-value">${pphNow} ${pphDeltaTag}</span>
        <span class="pkpi-sub">${workloadSubHtml}</span>
      </button>
    </div>
  `;
}

function getVisiblePlanningAccounts() {
  if (!state?.accounts || !model?.defaultAccount) return [];
  const adminOnlySet = getAdminOnlyAccountSet();
  const list = [model.defaultAccount];
  for (const acc of state.accounts) {
    if (acc.isDefault) continue;
    if (adminOnlySet.has(acc.id) && !prefs.editUnlocked) continue;
    list.push(acc);
  }
  return list;
}

function getPlanningRuleParams() {
  return {
    settings: state.settings,
    floorMargin: getPlanningFloorMargin(),
    ceilingMargin: getPlanningCeilingMargin(),
    elasticity: forecastAssumptions.elasticity,
    applyToCuts: forecastAssumptions.applyToCuts,
    maxHikePct: forecastAssumptions.maxHikePct,
    maxMarginPct: getActiveMaxMargin(),
    accountCatalogs: state.accountCatalogs,
    defaultAccountId: model?.defaultAccount?.id || 'usf',
  };
}

function formatStrategyDialReadout() {
  const pct = Math.round(Number(optState.dialPct) || 0);
  const redTh = getPlanningFloorMargin();
  const ceilM = Math.max(redTh, getPlanningCeilingMargin());
  if (pct <= 0) return '0% (Off)';
  if (optState.mode === 'profit') {
    const t = pct / 100;
    const gain = Math.round((2 * t - t * t) * 100);
    return `${pct}% (~${gain}% gain)`;
  }
  if (optState.mode === 'fairness') {
    return `${pct}% (${redTh}%–${ceilM}%)`;
  }
  if (pct >= 100) return `100% (Floor ${redTh}%)`;
  if (pct === 50) return `50% (Halfway)`;
  return `${pct}% → ${redTh}%`;
}

function renderPlanningStudio() {
  const mount = document.getElementById('planningStudioMount');
  if (!mount || !planModel) return;
  const s = planModel.summary;
  const eVal = Number(forecastAssumptions.elasticity) || 0;
  const volDropPer10 = Math.round(eVal * 10);
  const capVal = Number(forecastAssumptions.maxHikePct) || 0;
  const collapsed = Boolean(prefs.planningStudioCollapsed);
  const savedList = Array.isArray(prefs.savedScenarios) ? prefs.savedScenarios : [];
  const redTh = getPlanningFloorMargin();
  const ceilM = getPlanningCeilingMargin();
  const effCeilM = Math.max(redTh, ceilM);
  const selCount = planningSelectedIds.size;
  const activeCostSims = Object.keys(whatIfCosts).length;
  const hasLabCostShock = Math.abs(labShockState.ingPkgPct) >= 0.1 || Math.abs(labShockState.wageDeltaHr) >= 0.05;
  const appliedRulesCount = customRules.filter((r) => r.applied).length;
  const visibleAccts = getVisiblePlanningAccounts();
  const isAllAcctsView = !prefs.accountView || prefs.accountView === 'all';
  const activeViewAcct = !isAllAcctsView ? visibleAccts.find((a) => a.id === prefs.accountView) : null;

  const presets = [
    { e: 0, lbl: '0% Hold', shortLbl: '0%' },
    { e: 0.5, lbl: '−5%', shortLbl: '−5%' },
    { e: 1.0, lbl: '−10%', shortLbl: '−10%' },
    { e: 1.5, lbl: '−15%', shortLbl: '−15%' },
    { e: 2.0, lbl: '−20%', shortLbl: '−20%' },
  ];

  const defaultSaveName = activePlaybookLabel
    ? `${activePlaybookLabel.slice(0, 26)} (e=${eVal.toFixed(1)})`
    : `Plan ${savedList.length + 1} (${volDropPer10 === 0 ? '0% drop' : `-${volDropPer10}%/+10%`})`;

  const savedDrawerHtml = showSavedPlansDrawer ? `
    <div class="pl-saved-drawer">
      <div class="pl-save-form">
        <span class="pl-wb-eyebrow">Saved Plans</span>
        <input type="text" id="plScenarioNameInput" class="search-input compact pl-save-input" placeholder="Scenario name…" value="${esc(defaultSaveName)}" />
        <button type="button" class="btn-sm btn-primary" id="btnSaveScenarioNow">+ Save Current Plan</button>
        ${savedList.length > 0 ? `<button type="button" class="btn-sm btn-outline" data-open-plmodal="compare">Compare All (${savedList.length + 1}) &#8599;</button>` : ''}
      </div>
      <div class="pl-saved-chips">
        ${savedList.length ? savedList.map((sc) => `
          <span class="pl-sc-chip">
            <button type="button" class="pl-sc-load" data-load-scenario="${esc(sc.id)}" title="Load scenario saved ${fmtDateShort(sc.savedAt)}">
              <strong>${esc(sc.name)}</strong>
              <span class="muted">${Object.keys(sc.priceDeltas || {}).length} prices${Object.keys(sc.itemOverrides || {}).length ? ` · ${Object.keys(sc.itemOverrides).length} vol` : ''}</span>
            </button>
            <button type="button" class="pl-sc-del" data-del-scenario="${esc(sc.id)}" aria-label="Delete ${esc(sc.name)}">&times;</button>
          </span>
        `).join('') : '<span class="muted" style="font-size:12px">No saved snapshots yet &mdash; dial in a strategy or rule stack and click + Save Current Plan.</span>'}
      </div>
    </div>
  ` : '';

  const dialSnaps = optState.mode === 'profit'
    ? [{ v: 0, lbl: 'Off' }, { v: 25, lbl: '25%' }, { v: 50, lbl: '50%' }]
    : [{ v: 0, lbl: 'Off' }, { v: 50, lbl: '50%' }, { v: 100, lbl: '100%' }];

  let dialHelperHtml = '';
  if (optState.mode === 'profit') {
    dialHelperHtml = `
      <button type="button" class="btn-opt-tog ${optState.profitScope === 'all' ? 'on' : ''}" id="btnDialProfitScope" title="Switch between nudging only Under-${redTh}% Red items vs. All Active Items (respects Max Margin)">
        Scope: ${optState.profitScope === 'all' ? 'All Items' : `Under ${redTh}%`}
      </button>
      <span class="pl-dial-hint">Nudges prices where volume holds</span>
    `;
  } else if (optState.mode === 'fairness') {
    dialHelperHtml = `
      <button type="button" class="btn-opt-tog ${optState.fairnessProtect ? 'on' : ''}" id="btnDialFairProtect" title="ON: bounds high-margin trims to 65% of floor gains so total profit keeps growing">
        Protect Profit: ${optState.fairnessProtect ? 'ON' : 'OFF'}
      </button>
      <span class="pl-dial-hint">Corridor ${redTh}%–${effCeilM}%</span>
    `;
  } else {
    dialHelperHtml = `<span class="pl-dial-hint">Lifts under-${redTh}% items toward ${redTh}% floor</span>`;
  }

  let appliedIdx = 0;
  const ruleParams = getPlanningRuleParams();
  const renderRuleLine = (rawRule) => {
    const rule = normalizeCustomRule(rawRule, redTh, effCeilM);
    const isApplied = Boolean(rule.applied);
    if (isApplied) appliedIdx++;

    const needsTargetVal = ['margin_below', 'margin_above', 'profit_hr_below', 'top_drags'].includes(rule.target);
    const targetIsDollar = rule.target === 'profit_hr_below';
    const targetSuffix = rule.target === 'profit_hr_below' ? '/hr' : rule.target === 'top_drags' ? 'SKUs' : '%';
    const needsVal = !['drop', 'reset'].includes(rule.action);
    const valIsDollar = ['dollar_up', 'dollar_down', 'dollar', 'floor_profit_hr'].includes(rule.action);
    const valSuffix = rule.action === 'floor_profit_hr' ? '/hr' : (rule.action === 'dollar_up' || rule.action === 'dollar_down' || rule.action === 'dollar') ? '/cs' : '%';
    const rowSelCnt = isApplied && rule.target === 'selected' ? (rule.selectedIds?.length || 0) : selCount;

    let previewBadgeHtml = '';
    if (!isApplied) {
      if (rule.target === 'selected' && selCount === 0) {
        previewBadgeHtml = `<span class="pl-rule-preview muted">Check items below</span>`;
      } else {
        const draftRuleForPreview = rule.target === 'selected' ? { ...rule, selectedIds: [...planningSelectedIds] } : rule;
        const prev = previewCustomPlanningRule(
          draftRuleForPreview,
          planModel.rows,
          whatIfPriceDeltas,
          forecastAssumptions.itemOverrides,
          ruleParams
        );
        if (prev.matchedCount === 0) {
          previewBadgeHtml = `<span class="pl-rule-preview muted">0 SKUs match</span>`;
        } else {
          const pTone = prev.estProfitDelta > 0.5 ? 'pos' : prev.estProfitDelta < -0.5 ? 'neg' : '';
          previewBadgeHtml = `<span class="pl-rule-preview ${pTone}">${prev.matchedCount} ${prev.matchedCount === 1 ? 'SKU' : 'SKUs'} &middot; ${fmtSignedUsd(prev.estProfitDelta, 0)}</span>`;
        }
      }
    }

    return `
      <div class="pl-rule-row ${isApplied ? (rule.enabled ? 'applied' : 'paused') : 'draft'}" data-rule-id="${esc(rule.id)}">
        <div class="pl-rule-seg pl-rule-seg-if">
          <span class="pl-rule-idx">${isApplied ? `#${appliedIdx}` : 'NEW'}</span>
          ${isApplied ? `
            <button type="button" class="btn-row-toggle ${rule.enabled ? 'on' : 'off'}" data-rule-toggle="${esc(rule.id)}" title="${rule.enabled ? 'Pause this rule without deleting it' : 'Turn this rule back ON'}">
              ${rule.enabled ? 'ON' : 'OFF'}
            </button>
          ` : ''}
          ${isAllAcctsView && visibleAccts.length > 1 ? `
            <select class="select-sm pl-rule-acct-sel" name="pl-ras-${esc(rule.id)}" data-rule-field="accountScope" data-rule-id="${esc(rule.id)}" aria-label="Rule customer account scope">
              <option value="all" ${rule.accountScope === 'all' ? 'selected' : ''}>All Accounts</option>
              ${visibleAccts.map((acc) => `
                <option value="${esc(acc.id)}" ${rule.accountScope === acc.id ? 'selected' : ''}>${esc(accountDisplayLabel(acc))}</option>
              `).join('')}
            </select>
          ` : activeViewAcct ? `
            <span class="pl-rule-acct-tag" title="Filtered to ${esc(activeViewAcct.name)}">${esc(accountDisplayLabel(activeViewAcct))}</span>
          ` : ''}

          <span class="pl-rule-word">If</span>
          <select class="select-sm pl-rule-target-sel" name="pl-rt-${esc(rule.id)}" data-rule-field="target" data-rule-id="${esc(rule.id)}" aria-label="Rule target condition">
            <option value="margin_below" ${rule.target === 'margin_below' ? 'selected' : ''}>Margin Under</option>
            <option value="profit_hr_below" ${rule.target === 'profit_hr_below' ? 'selected' : ''}>Profit / Hr Under</option>
            <option value="top_drags" ${rule.target === 'top_drags' ? 'selected' : ''}>Top Margin Drags</option>
            <option value="margin_above" ${rule.target === 'margin_above' ? 'selected' : ''}>Margin Above</option>
            <option value="selected" ${rule.target === 'selected' ? 'selected' : ''}>Checked Items (${rowSelCnt})</option>
            <option value="all" ${rule.target === 'all' ? 'selected' : ''}>All Active Items</option>
          </select>

          ${needsTargetVal ? `
            <div class="pwb-input-wrap ${targetIsDollar ? 'has-prefix has-suffix' : 'has-suffix'} pl-rule-val-wrap ${rule.target === 'top_drags' ? 'wide-suffix' : ''}">
              ${targetIsDollar ? '<span class="pwb-affix pwb-affix-left">$</span>' : ''}
              <input type="number" class="inline-input pl-rule-num" name="pl-rtv-${esc(rule.id)}" data-rule-field="targetValue" data-rule-id="${esc(rule.id)}" min="${rule.target === 'top_drags' ? '1' : '-50'}" step="1" value="${esc(rule.targetValue ?? redTh)}" aria-label="Rule target threshold" />
              <span class="pwb-affix pwb-affix-right">${targetSuffix}</span>
            </div>
          ` : ''}
        </div>

        <div class="pl-rule-seg pl-rule-seg-then">
          <span class="pl-rule-arrow" aria-hidden="true">&rarr;</span>
          <select class="select-sm pl-rule-action-sel" name="pl-ra-${esc(rule.id)}" data-rule-field="action" data-rule-id="${esc(rule.id)}" aria-label="Rule pricing action">
            <option value="floor_margin" ${rule.action === 'floor_margin' ? 'selected' : ''}>Raise to Margin %</option>
            <option value="floor_profit_hr" ${rule.action === 'floor_profit_hr' ? 'selected' : ''}>Raise to Profit / Hr</option>
            <option value="pct_up" ${rule.action === 'pct_up' ? 'selected' : ''}>Raise Price by %</option>
            <option value="dollar_up" ${rule.action === 'dollar_up' ? 'selected' : ''}>Raise Price by $/cs</option>
            <option value="cap_margin" ${rule.action === 'cap_margin' ? 'selected' : ''}>Lower to Margin %</option>
            <option value="pct_down" ${rule.action === 'pct_down' ? 'selected' : ''}>Lower Price by %</option>
            <option value="dollar_down" ${rule.action === 'dollar_down' ? 'selected' : ''}>Lower Price by $/cs</option>
            <option value="target_margin" ${rule.action === 'target_margin' ? 'selected' : ''}>Set Exact Margin %</option>
            <option value="drop" ${rule.action === 'drop' ? 'selected' : ''}>Stop Making (0 cs)</option>
            <option value="reset" ${rule.action === 'reset' ? 'selected' : ''}>Reset to Baseline</option>
          </select>

          ${needsVal ? `
            <div class="pwb-input-wrap ${valIsDollar ? 'has-prefix has-suffix' : 'has-suffix'} pl-rule-val-wrap">
              ${valIsDollar ? '<span class="pwb-affix pwb-affix-left">$</span>' : ''}
              <input type="number" class="inline-input pl-rule-num" name="pl-rv-${esc(rule.id)}" data-rule-field="value" data-rule-id="${esc(rule.id)}" min="0" step="${rule.action === 'dollar_up' || rule.action === 'dollar_down' ? '0.25' : '1'}" value="${esc(rule.value)}" aria-label="Rule action value" />
              <span class="pwb-affix pwb-affix-right">${valSuffix}</span>
            </div>
          ` : ''}
        </div>

        <div class="pl-rule-seg pl-rule-seg-end">
          ${isApplied ? `
            <span class="flag-pill ${rule.enabled ? 'fp-indigo' : 'fp-gray'}">${rule.enabled ? `${rule.matchedCount || 0} ${rule.matchedCount === 1 ? 'SKU' : 'SKUs'}` : 'Paused'}</span>
            <button type="button" class="btn-lstep pl-reset-one" data-rule-del="${esc(rule.id)}" title="Remove this rule">&times;</button>
          ` : `
            ${previewBadgeHtml}
            <button type="button" class="btn-sm btn-primary pl-apply-rule-btn" data-rule-apply="${esc(rule.id)}">+ Apply Rule</button>
          `}
        </div>
      </div>
    `;
  };

  mount.innerHTML = `
    <div class="pl-studio-card ${collapsed ? 'collapsed' : ''}">
      <div class="pl-studio-head">
        <div class="pl-studio-title-group">
          <span class="pl-studio-title">Price Strategy &amp; &ldquo;Assume That&rdquo; Workbench</span>
          ${activePlaybookLabel ? `<span class="flag-pill fp-indigo">${esc(activePlaybookLabel)}</span>` : ''}
          ${appliedRulesCount > 0 ? `<span class="flag-pill fp-indigo">${appliedRulesCount} ${appliedRulesCount === 1 ? 'Rule' : 'Rules'}</span>` : ''}
          ${activeCostSims > 0 ? `<span class="flag-pill fp-amber">${hasLabCostShock ? 'Cost Shock Active' : `+${activeCostSims} Cost ${activeCostSims === 1 ? 'Sim' : 'Sims'}`}</span>` : ''}
          ${collapsed ? `<span class="flag-pill fp-gray">Assume ${volDropPer10 === 0 ? '0% drop' : `−${volDropPer10}%/+10%`}</span>` : ''}
        </div>

        <div class="pl-studio-head-right">
          <div id="planningRedCompareMount">${buildRedCompareHtml(s)}</div>
          <div class="pl-studio-head-actions">
            <button type="button" class="btn-xs pl-head-btn ${showSavedPlansDrawer ? 'active' : ''}" id="btnToggleSavedPlans" aria-expanded="${String(showSavedPlansDrawer)}">
              Saved Plans (${savedList.length})
            </button>
            <button type="button" class="btn-xs pl-head-btn pl-head-btn-accent" data-open-explore="1" title="Open full-screen Explore Studio scatter map">
              Explore Map &#8599;
            </button>
            <button type="button" class="btn-xs pl-head-btn pl-head-btn-accent" data-open-plmodal="stress" title="Open interactive Forecasting &amp; Planning Test Lab">
              Test Lab &#8599;
            </button>
            <button type="button" class="btn-xs pl-head-btn" id="btnTogglePlanningStudio" aria-expanded="${String(!collapsed)}">
              ${collapsed ? 'Expand ▾' : 'Compact ▴'}
            </button>
          </div>
        </div>
      </div>

      ${collapsed ? '' : `
        <div class="pl-studio-body">
          ${savedDrawerHtml}

          <div class="pl-workbench-grid">
            <!-- Panel 1: Market Assumptions & Guardrails -->
            <div class="pl-wb-box">
              <div class="pl-wb-box-head">
                <span class="pl-wb-eyebrow">1. Assume That (Vol Drop per +10% Hike)${helpDotHtml('plElasticity')}</span>
                <span class="pl-e-badge num" id="plElasticityVal">${volDropPer10 === 0 ? '0% vol loss' : `−${volDropPer10}% vol / +10%`}</span>
              </div>

              <div class="pl-e-controls">
                <div class="pl-e-presets" role="group" aria-label="Volume drop presets">
                  ${presets.map((p) => `
                    <button type="button" class="pl-preset-btn ${Math.abs(eVal - p.e) < 0.04 ? 'active' : ''}" data-pl-elasticity="${p.e}" title="${p.e === 0 ? 'Assume 0% volume loss' : `Assume −${Math.round(p.e * 10)}% volume per +10% price increase`}">
                      <span class="pl-preset-full">${p.lbl}</span>
                      <span class="pl-preset-short">${p.shortLbl}</span>
                    </button>
                  `).join('')}
                </div>
                <input type="range" id="plElasticitySlider" class="pl-range-slider" min="0" max="2.5" step="0.1" value="${eVal.toFixed(1)}" aria-label="Volume loss sensitivity per 10% price increase" />
              </div>

              <div class="pl-guardrails-grid">
                <div class="pl-gr-item">
                  <span class="pl-gr-lbl">Min Floor${helpDotHtml('plMinMargin')}</span>
                  <span class="pwb-input-wrap has-suffix">
                    <input type="number" id="plFloorMarginInput" class="inline-input pl-gr-num" min="5" max="80" step="1" value="${redTh}" aria-label="Minimum target margin floor percent" />
                    <span class="pwb-affix pwb-affix-right">%</span>
                  </span>
                </div>

                <div class="pl-gr-item">
                  <span class="pl-gr-lbl">Max Cap${helpDotHtml('plMaxMargin')}</span>
                  <div class="pl-combo-ctrl">
                    <button type="button" class="pl-combo-tog ${prefs.planningMaxMarginEnabled !== false ? 'on' : 'off'}" id="btnToggleMaxMargin" title="Toggle Max Margin cap ON/OFF across bulk dials and raise rules">
                      ${prefs.planningMaxMarginEnabled === false ? 'OFF' : 'ON'}
                    </button>
                    <span class="pwb-input-wrap has-suffix" style="${prefs.planningMaxMarginEnabled === false ? 'opacity:0.45' : ''}">
                      <input type="number" id="plCeilingInput" class="inline-input pl-gr-num" min="20" max="90" step="1" value="${ceilM}" ${prefs.planningMaxMarginEnabled === false ? 'disabled' : ''} aria-label="Maximum margin cap percent" />
                      <span class="pwb-affix pwb-affix-right">%</span>
                    </span>
                  </div>
                </div>

                <div class="pl-gr-item">
                  <span class="pl-gr-lbl">Max Hike${helpDotHtml('plMaxHike')}</span>
                  <select id="plMaxHikeSelect" class="select-sm pl-gr-sel" aria-label="Max price hike guardrail">
                    <option value="0" ${capVal === 0 ? 'selected' : ''}>No Cap</option>
                    <option value="10" ${capVal === 10 ? 'selected' : ''}>+10%</option>
                    <option value="15" ${capVal === 15 ? 'selected' : ''}>+15%</option>
                    <option value="20" ${capVal === 20 ? 'selected' : ''}>+20%</option>
                    <option value="30" ${capVal === 30 ? 'selected' : ''}>+30%</option>
                  </select>
                </div>

                <div class="pl-gr-item">
                  <span class="pl-gr-lbl">Cuts Lift Vol${helpDotHtml('plCutsLiftVol')}</span>
                  <button type="button" class="btn-opt-tog ${forecastAssumptions.applyToCuts ? 'on' : ''}" id="btnToggleApplyToCuts" title="Toggle whether price cuts assume extra sales volume">
                    ${forecastAssumptions.applyToCuts ? 'ON' : 'OFF'}
                  </button>
                </div>
              </div>
            </div>

            <!-- Panel 2: Unified Single-Slider Strategy Dial (Margin · Profit · Fairness) -->
            <div class="pl-wb-box ${optState.dialPct > 0 ? 'dial-active' : ''}">
              <div class="pl-wb-box-head">
                <span class="pl-wb-eyebrow">2. Strategy Dial${helpDotHtml('plStrategyDial')}</span>
                <div class="pl-dial-modes" role="tablist" aria-label="Strategy dial goal mode">
                  <button type="button" class="pl-mode-btn ${optState.mode === 'margin' ? 'active' : ''}" data-dial-mode="margin">Margin</button>
                  <button type="button" class="pl-mode-btn ${optState.mode === 'profit' ? 'active' : ''}" data-dial-mode="profit">Profit</button>
                  <button type="button" class="pl-mode-btn ${optState.mode === 'fairness' ? 'active' : ''}" data-dial-mode="fairness">Fairness</button>
                </div>
              </div>

              <div class="pl-dial-slider-row">
                <input type="range" id="plStrategyDialSlider" class="pl-range-slider" min="0" max="100" step="1" value="${optState.dialPct}" aria-label="Strategy dial percentage" />
                <span class="pl-dial-readout num" id="plStrategyDialVal">${formatStrategyDialReadout()}</span>
              </div>

              <div class="pl-dial-foot">
                <div class="pl-dial-foot-left">
                  ${isAllAcctsView && visibleAccts.length > 1 ? `
                    <select id="plDialAccountSelect" class="select-xs pl-dial-acct" aria-label="Account scope for Strategy Dial" title="Target All Accounts or one specific Customer Account">
                      <option value="all" ${optState.accountScope === 'all' ? 'selected' : ''}>All Accounts</option>
                      ${visibleAccts.map((acc) => `
                        <option value="${esc(acc.id)}" ${optState.accountScope === acc.id ? 'selected' : ''}>${esc(accountDisplayLabel(acc))}</option>
                      `).join('')}
                    </select>
                  ` : ''}
                  ${dialHelperHtml}
                </div>
                <div class="pl-dial-snaps">
                  ${dialSnaps.map((sn) => `
                    <button type="button" class="pl-snap-btn ${optState.dialPct === sn.v ? 'active' : ''}" data-dial-snap="${sn.v}">${sn.lbl}</button>
                  `).join('')}
                </div>
              </div>
            </div>
          </div>

          <!-- Panel 3: Targeted Account & Product Rules -->
          <div class="pl-rules-box">
            <div class="pl-rules-head">
              <div class="pl-rules-head-left">
                <span class="pl-wb-eyebrow">3. Targeted Rules${helpDotHtml('plTargetedRules')}</span>
                <span class="pl-rules-sub">Target specific accounts, margin or $/hr floors, top drags, or checked rows</span>
              </div>
              <div class="pl-rules-head-right">
                ${selCount > 0 ? `
                  <button type="button" class="btn-xs pl-use-checked-btn" id="btnTargetCheckedNow" title="Set draft rule target to your ${selCount} checked items">Target ${selCount} Checked</button>
                  <button type="button" class="btn-xs" id="btnClearPlanningSelection">Clear Checked</button>
                ` : ''}
                ${s.breakevenElasticity != null ? `
                  <span class="pl-be-pill" title="Highest volume-loss ratio where this entire plan stays net profit-positive">
                    Cushion: <strong>${s.breakevenElasticity === Infinity ? 'Any vol drop' : `Safe to −${Math.round(s.breakevenElasticity * 10)}%/+10%`}</strong>${helpDotHtml('plPlanCushion')}
                  </span>
                ` : ''}
                ${appliedRulesCount > 0 ? `
                  <button type="button" class="btn-xs" id="btnClearAllRules">Clear Rules (${appliedRulesCount})</button>
                ` : ''}
              </div>
            </div>

            <div class="pl-rules-stack">
              ${customRules.map(renderRuleLine).join('')}
            </div>
          </div>
        </div>
      `}
    </div>
  `;
}

function renderPlanningTable() {
  const body = document.getElementById('planningBody');
  if (!body || !planModel) return;
  const prevScroll = document.getElementById('planningTableScroll')?.scrollTop || 0;

  const redTh = getPlanningFloorMargin();
  const ceilM = getPlanningCeilingMargin();
  const sortBy = prefs.planningSortBy || 'priority';
  const sortDir = prefs.planningSortDir === 'asc' ? 1 : -1;
  const q = planningSearchQuery.trim().toLowerCase();

  const allRows = planModel.rows || [];
  const counts = {
    all: allRows.length,
    red: allRows.filter((r) => r.baseMargin != null && r.baseMargin < redTh).length,
    mid: allRows.filter((r) => r.baseMargin != null && r.baseMargin >= redTh && r.baseMargin < 60).length,
    high: allRows.filter((r) => r.baseMargin != null && r.baseMargin >= 60).length,
    changed: allRows.filter((r) => r.isSavedChanged).length,
    stopped: allRows.filter((r) => r.savedOverride?.mode === 'drop').length,
  };

  let filter = prefs.planningFilter || 'all';
  if (filter === 'negative') filter = 'red';
  if (filter === 'watch') filter = 'mid';
  if (
    (filter === 'mid' && redTh >= 60) ||
    (filter === 'stopped' && counts.stopped === 0) ||
    (filter === 'changed' && counts.changed === 0 && !hasSavedSimulations())
  ) {
    filter = 'all';
    prefs.planningFilter = 'all';
    saveLocalPrefs(prefs);
  }

  let filtered = allRows.filter((r) => {
    if (filter === 'red' && !(r.baseMargin != null && r.baseMargin < redTh)) return false;
    if (filter === 'mid' && !(r.baseMargin != null && r.baseMargin >= redTh && r.baseMargin < 60)) return false;
    if (filter === 'high' && !(r.baseMargin != null && r.baseMargin >= 60)) return false;
    if (filter === 'changed' && !r.isSavedChanged) return false;
    if (filter === 'stopped' && r.savedOverride?.mode !== 'drop') return false;
    if (q) {
      const hit =
        r.name.toLowerCase().includes(q) ||
        (r.sku || '').toLowerCase().includes(q) ||
        (r.accountBreakdown || []).some((a) => a.accountName.toLowerCase().includes(q));
      if (!hit) return false;
    }
    return true;
  });

  const sortPlanningRowsList = (list) => list.slice().sort((a, b) => {
    switch (sortBy) {
      case 'name': return a.name.localeCompare(b.name) * sortDir;
      case 'baseMargin': return ((a.baseMargin ?? -9999) - (b.baseMargin ?? -9999)) * sortDir;
      case 'priceDelta': return (a.priceChangePct - b.priceChangePct) * sortDir;
      case 'cases': return (a.baseCases - b.baseCases) * sortDir;
      case 'simMargin': return ((a.simMargin ?? -9999) - (b.simMargin ?? -9999)) * sortDir;
      case 'profitDelta': return (a.profitDelta - b.profitDelta) * sortDir;
      case 'laborDelta': return (a.laborHoursDelta - b.laborHoursDelta) * sortDir;
      case 'profitPerHr': return ((a.baseProfitPerLaborHr ?? 999999) - (b.baseProfitPerLaborHr ?? 999999)) * sortDir;
      case 'priority':
      default: return (a.priorityScore - b.priorityScore) * sortDir;
    }
  });

  // Freeze row order across edits so rows never jump out from under your mouse when tweaked/toggled/unpinned!
  const orderCtxKey = `${prefs.accountView || 'all'}|${prefs.profitPeriod || '12m'}|${Boolean(prefs.profitIncludeOpen)}`;
  if (!planningFrozenOrder || planningOrderContextKey !== orderCtxKey || allRows.some((r) => !planningFrozenOrder.has(r.fgId))) {
    const initialSorted = sortPlanningRowsList(allRows);
    planningFrozenOrder = new Map(initialSorted.map((r, idx) => [r.fgId, idx]));
    planningOrderContextKey = orderCtxKey;
  }

  filtered.sort((a, b) => (planningFrozenOrder.get(a.fgId) ?? 999999) - (planningFrozenOrder.get(b.fgId) ?? 999999));

  // Detect if edits made the current dynamic sort column order stale (offer 1-click Re-sort)
  const isDynamicSortCol = sortBy === 'simMargin' || sortBy === 'profitDelta' || sortBy === 'priceDelta' || sortBy === 'laborDelta';
  const showResortBtn = isDynamicSortCol && counts.changed > 0;
  const sortFriendlyName = ({
    priority: 'Priority (Losers & Red Drags First)',
    name: 'Name',
    baseMargin: 'Baseline Margin',
    priceDelta: 'Planned Price Δ',
    cases: 'Volume',
    simMargin: 'New Margin',
    profitDelta: 'Profit Δ',
    profitPerHr: 'Profit / Labor Hr',
  }[sortBy] || sortBy);

  const autoPinTop = prefs.planningAutoPinTop !== false;
  const isRowPinnedTop = (r) => {
    if (!r.isSavedChanged) return false;
    return autoPinTop ? !unpinnedTopFgIds.has(r.fgId) : pinnedTopFgIds.has(r.fgId);
  };
  const pinnedRows = filtered.filter(isRowPinnedTop);
  const bodyRows = filtered.filter((r) => !isRowPinnedTop(r));
  const changedInPlaceCount = bodyRows.filter((r) => r.isSavedChanged).length;
  const sortCls = (key) => (sortBy !== key ? 'sortable' : sortDir === -1 ? 'sortable active-sort desc' : 'sortable active-sort');

  const allVisibleChecked = filtered.length > 0 && filtered.every((r) => planningSelectedIds.has(r.fgId));

  const renderRow = (r, isPinned) => {
    const isStopped = r.savedOverride?.mode === 'drop';
    const isRowPaused = Boolean(r.isSavedChanged && (r.isPaused || !simEnabled));
    const isActiveStopped = isStopped && !isRowPaused;
    const isChecked = planningSelectedIds.has(r.fgId);
    const simCls = r.isSavedChanged
      ? (isRowPaused ? 'row-sim-paused' : isActiveStopped ? 'row-pl-stopped' : 'row-sim-affected')
      : (r.baseProfit < -0.005 ? 'row-negative' : '');
    const savedPrice = roundTo(Math.max(0, r.basePrice + r.savedPriceDelta), 2);
    const displayPrice = isRowPaused ? savedPrice : r.simPrice;
    const savedPct = r.basePrice > 0 ? roundTo(((savedPrice - r.basePrice) / r.basePrice) * 100, 1) : 0;
    const ovMode = r.savedOverride?.mode || 'auto';
    const ovE = r.savedOverride?.elasticity;
    const sensVal = ovMode === 'keep' ? 'keep' : ovE != null ? `e:${ovE}` : 'auto';

    // Quick target chip: ->floor% for red items, ->ceiling% for extreme (>65%) outliers (fixed-width slot for zero horizontal shift!)
    let quickBtnHtml = '<span class="pl-quick-slot" aria-hidden="true"></span>';
    if (r.baseMargin != null && r.baseMargin < redTh && r.priceToFloor != null && r.priceToFloor > r.basePrice) {
      let fp = r.priceToFloor;
      if (marginPct(fp, r.simCost) < redTh) fp = roundTo(fp + 0.01, 2);
      quickBtnHtml = `<button type="button" class="btn-lstep pl-quick-tgt" data-pl-setprice="${r.fgId}:${fp.toFixed(2)}" title="Lift to ${redTh}% margin floor (${fmtUsd(fp)})">&rarr;${redTh}%</button>`;
    } else if (ceilM >= 60 && r.baseMargin != null && r.baseMargin > ceilM && r.priceToCeiling != null && r.priceToCeiling < r.basePrice) {
      quickBtnHtml = `<button type="button" class="btn-lstep pl-quick-tgt" data-pl-setprice="${r.fgId}:${r.priceToCeiling.toFixed(2)}" title="Trim to ${ceilM}% ceiling (${fmtUsd(r.priceToCeiling)})">&rarr;${ceilM}%</button>`;
    }

    // Break-even cushion badge
    let cushionHtml = '';
    if (isActiveStopped) {
      cushionHtml = `<span class="sub-val down">Stopped (0 cs)</span>`;
    } else if (r.priceDelta > 0.004 && r.breakevenVolDropPct != null) {
      const actualDrop = Math.max(0, -r.volumeChangePct);
      const safe = r.profitDelta >= -0.01;
      cushionHtml = r.breakevenVolDropPct >= 99.5
        ? `<span class="sub-val down">Any vol beats loss</span>`
        : `<span class="sub-val ${safe ? 'down' : 'up'}" title="You can lose up to ${r.breakevenVolDropPct.toFixed(0)}% of volume and still beat baseline profit (projected drop: ${actualDrop.toFixed(1)}%)">Safe to −${r.breakevenVolDropPct.toFixed(0)}% vol</span>`;
    } else if (r.priceDelta < -0.004 && r.breakevenVolDropPct != null) {
      cushionHtml = `<span class="sub-val amber">Needs +${r.breakevenVolDropPct.toFixed(0)}% vol</span>`;
    } else {
      cushionHtml = `<span class="sub-val">${r.baseMargin != null ? `Base ${fmtPct(r.baseMargin, 1)}` : '—'}</span>`;
    }

    const displayMargin = isRowPaused ? marginPct(savedPrice, r.simCost) : r.simMargin;
    const marginCellHtml = isActiveStopped
      ? `<span class="margin-pill mp-unpriced">Stopped</span>${cushionHtml}`
      : r.simCost > 0
        ? `
          <div class="pl-price-ctrl pl-margin-ctrl">
            <button type="button" class="btn-lstep" data-pl-mstep="${r.fgId}:-1" title="Lower margin by 1%">−1%</button>
            <span class="pwb-input-wrap has-suffix pl-tbl-input-wrap">
              <input type="number" class="inline-input lever-in pl-m-in mp-in-${r.simBand} ${Math.abs(r.savedPriceDelta) >= 0.005 ? 'modified' : ''}" name="pl-margin-${r.fgId}" data-pl-margin="${r.fgId}" step="0.5" min="-50" max="95" value="${displayMargin != null ? displayMargin.toFixed(1) : ''}" aria-label="Planned margin percent for ${esc(r.name)}" />
              <span class="pwb-affix pwb-affix-right">%</span>
            </span>
            <button type="button" class="btn-lstep" data-pl-mstep="${r.fgId}:1" title="Raise margin by 1%">+1%</button>
          </div>
          ${cushionHtml}
        `
        : `<span class="margin-pill mp-${r.simBand}">${fmtPct(r.simMargin, 1)}</span>${cushionHtml}`;

    const hrsFreed = -r.laborHoursDelta;
    const labPerCase = r.simLaborHours > 0 && r.simCases > 0
      ? r.simLaborHours / r.simCases
      : (r.baseCases > 0 && r.baseLaborHours > 0 ? r.baseLaborHours / r.baseCases : (r.fg?.totalLaborHrs || 0));
    const savedPph = labPerCase > 1e-9 ? (savedPrice - r.simCost) / labPerCase : null;
    const displayPph = isRowPaused ? savedPph : r.simProfitPerLaborHr;

    let workloadHtml = '';
    if (isActiveStopped) {
      workloadHtml = `<strong style="color:var(--green)">${Math.abs(hrsFreed).toFixed(1)}h saved</strong><span class="sub-val">stopped</span>`;
    } else if (labPerCase > 1e-9) {
      const hrsLine = Math.abs(hrsFreed) >= 0.1
        ? `<span class="sub-val ${hrsFreed > 0 ? 'down' : 'amber'}">${hrsFreed > 0 ? `${Math.abs(hrsFreed).toFixed(1)}h saved` : `+${Math.abs(hrsFreed).toFixed(1)}h added`} · $/hr</span>`
        : `<span class="sub-val">${r.baseLaborHours > 0 ? r.baseLaborHours.toFixed(1) + 'h' : '—'} · $/hr</span>`;
      workloadHtml = `
        <div class="pl-price-ctrl pl-pph-ctrl">
          <button type="button" class="btn-lstep" data-pl-pphstep="${r.fgId}:-1" title="Lower profit per labor hour by $1/hr">−$1</button>
          <span class="pwb-input-wrap has-prefix pl-tbl-input-wrap">
            <span class="pwb-affix pwb-affix-left">$</span>
            <input type="number" class="inline-input lever-in pl-pph-in ${Math.abs(r.savedPriceDelta) >= 0.005 ? 'modified' : ''}" name="pl-pph-${r.fgId}" data-pl-pph="${r.fgId}" step="1" value="${displayPph != null ? Math.round(displayPph) : ''}" aria-label="Planned profit per labor hour for ${esc(r.name)}" />
          </span>
          <button type="button" class="btn-lstep" data-pl-pphstep="${r.fgId}:1" title="Raise profit per labor hour by $1/hr">+$1</button>
        </div>
        ${hrsLine}
      `;
    } else {
      workloadHtml = `<span class="muted">—</span><span class="sub-val">0 labor</span>`;
    }

    const fmtCasesClean = (v) => (Math.abs(v) >= 100 ? Math.round(v).toLocaleString('en-US') : fmtQty(v));

    return `
      <tr class="${simCls}" data-pl-row="${r.fgId}">
        <td class="pl-chk-cell" data-stop-drawer="1">
          <input type="checkbox" class="pl-row-chk" name="pl-chk-${r.fgId}" data-pl-chk="${r.fgId}" ${isChecked ? 'checked' : ''} aria-label="Select ${esc(r.name)}" />
        </td>
        <td class="clickable pl-prod-td" data-fg-id="${r.fgId}">
          <div class="pl-prod-wrap">
            <div class="pl-prod-info">
              <div class="prod-name" title="${esc(r.name)}">
                <span class="pl-prod-title ${isActiveStopped ? 'pl-struck' : ''}">${esc(r.name)}</span>
                ${r.sku ? `<span class="sku-tag">${esc(r.sku)}</span>` : ''}
                ${buildMultiAccountBadgeHtml(r.fgId, `pl:${r.fgId}`)}
                ${isActiveStopped ? '<span class="flag-pill fp-red">STOPPED</span>' : ''}
              </div>
              ${buildMultiAccountMiniChipsHtml(r.fgId, `pl:${r.fgId}`, prefs.accountView !== 'all' ? prefs.accountView : null)}
              <span class="sub-val">
                Cost ${fmtUsd(r.simCost)}${Math.abs(r.costDelta || 0) >= 0.005 ? ` <span class="${r.costDelta < 0 ? 'down' : 'up'}">(${fmtSignedUsd(r.costDelta, 2)})</span>` : ''} · ${r.baseProfitPerLaborHr != null ? `${fmtUsd(r.baseProfitPerLaborHr, 0)}/hr` : '0 labor'}${r.marginDragPts < -0.1 ? ` · <span class="up">${r.marginDragPts.toFixed(2)} pt drag</span>` : ''}
              </span>
            </div>
            <div class="pl-row-actions" data-stop-drawer="1">
              ${r.isSavedChanged ? `
                <button type="button" class="btn-row-toggle ${r.isPaused ? 'off' : 'on'}" data-pl-toggle-pause="${r.fgId}" title="${r.isPaused ? 'Turn this item’s change back ON' : 'Pause this item’s change (keeps it in place so you can compare)'}">${r.isPaused ? 'OFF' : 'ON'}</button>
                <button type="button" class="btn-lstep pl-pin-btn ${isPinned ? 'pinned' : ''}" data-pl-toggle-pin="${r.fgId}" title="${isPinned ? 'Return this edited item back to its original row (keeps your edit)' : 'Push this edited item to the top of the list'}">${isPinned ? '&darr; Row' : '&uarr; Top'}</button>
                <button type="button" class="btn-lstep pl-reset-one" data-pl-reset-one="${r.fgId}" title="Reset this SKU to baseline">&times;</button>
              ` : ''}
            </div>
          </div>
        </td>
        <td class="ctr num">
          <strong>${fmtUsd(r.basePrice)}</strong>
          <span class="sub-val">
            <span class="margin-pill mp-${r.baseBand}" style="padding:1px 6px;font-size:10.5px">${fmtPct(r.baseMargin, 1)}</span>
          </span>
        </td>
        <td class="ctr" data-stop-drawer="1">
          <div class="pl-price-ctrl">
            <button type="button" class="btn-lstep" data-pl-pstep="${r.fgId}:-1" ${isActiveStopped ? 'disabled' : ''}>−$1</button>
            <input type="number" class="inline-input lever-in ${Math.abs(r.savedPriceDelta) >= 0.005 ? 'modified' : ''}" name="pl-price-${r.fgId}" data-pl-price="${r.fgId}" step="0.25" min="0" value="${displayPrice.toFixed(2)}" ${isActiveStopped ? 'disabled' : ''} aria-label="Planned price for ${esc(r.name)}" />
            <button type="button" class="btn-lstep" data-pl-pstep="${r.fgId}:1" ${isActiveStopped ? 'disabled' : ''}>+$1</button>
            ${quickBtnHtml}
          </div>
          <span class="sub-val ${isRowPaused ? '' : (r.exceedsCap || r.isCapped || r.exceedsMarginCap) ? 'up' : Math.abs(r.priceDelta) >= 0.005 ? 'amber' : ''}" ${r.isCapped ? `title="Stopped at your +${Number(forecastAssumptions.maxHikePct) || 0}% Max Hike cap — change Max Hike to No Cap above to lift higher"` : r.isMarginCapped ? `title="Stopped at your ${getActiveMaxMargin()}% Max Margin cap"` : ''}>
            ${isRowPaused
              ? (isStopped ? 'Paused (saved Stop)' : Math.abs(r.savedPriceDelta) >= 0.005 ? `Paused (${fmtSignedUsd(r.savedPriceDelta, 2)} / ${savedPct >= 0 ? '+' : ''}${savedPct.toFixed(1)}%)` : 'Paused')
              : Math.abs(r.priceDelta) >= 0.005
                ? `${fmtSignedUsd(r.priceDelta, 2)} (${r.priceChangePct >= 0 ? '+' : ''}${r.priceChangePct.toFixed(1)}%)${r.exceedsCap ? ' · over cap' : r.isCapped ? ' · capped' : r.isMarginCapped ? ' · max margin' : ''}`
                : 'Unchanged'}
          </span>
        </td>
        <td class="ctr" data-stop-drawer="1">
          <div class="pl-vol-ctrl">
            <button type="button" class="btn-stop-sku ${isStopped ? 'stopped' : ''}" data-pl-toggle-stop="${r.fgId}" title="${isStopped ? 'Restore this SKU to production' : 'Test stopping production of this SKU altogether (0 cases)'}">
              ${isStopped ? 'Restore' : 'Stop'}
            </button>
            <select class="select-xs pl-sens-sel" name="pl-sens-${r.fgId}" data-pl-sens="${r.fgId}" ${isStopped ? 'disabled' : ''} title="Per-item volume drop override (leave on Auto to follow your top Assume That bar)">
              <option value="auto" ${sensVal === 'auto' ? 'selected' : ''}>Auto (Global)</option>
              <option value="keep" ${sensVal === 'keep' ? 'selected' : ''}>No Drop (0%)</option>
              <option value="e:0.3" ${sensVal === 'e:0.3' ? 'selected' : ''}>Sticky (−3%/+10%)</option>
              <option value="e:0.5" ${sensVal === 'e:0.5' ? 'selected' : ''}>Low (−5%/+10%)</option>
              <option value="e:1" ${sensVal === 'e:1' ? 'selected' : ''}>1:1 (−10%/+10%)</option>
              <option value="e:1.5" ${sensVal === 'e:1.5' ? 'selected' : ''}>High (−15%/+10%)</option>
              <option value="e:2" ${sensVal === 'e:2' ? 'selected' : ''}>Severe (−20%/+10%)</option>
            </select>
          </div>
          <span class="sub-val num ${r.casesDelta < -0.5 ? 'amber' : r.casesDelta > 0.5 ? 'down' : ''}">
            ${Math.abs(r.casesDelta) >= 0.5
              ? `${fmtCasesClean(r.baseCases)} &rarr; <strong>${fmtCasesClean(r.simCases)}</strong> (${r.volumeChangePct >= 0 ? '+' : ''}${r.volumeChangePct.toFixed(0)}%)`
              : `${fmtCasesClean(r.baseCases)} cs`}
          </span>
        </td>
        <td class="ctr" data-stop-drawer="1">
          ${marginCellHtml}
        </td>
        <td class="ctr num">
          <strong style="color:${r.profitDelta > 0.5 ? 'var(--green)' : r.profitDelta < -0.5 ? 'var(--red)' : 'var(--fg-secondary)'}">
            ${Math.abs(r.profitDelta) >= 0.5 ? fmtSignedUsd(r.profitDelta, 0) : '—'}
          </strong>
          <span class="sub-val">Now ${fmtSignedUsd(r.simProfit, 0)}</span>
        </td>
        <td class="ctr num" data-stop-drawer="1">
          ${workloadHtml}
        </td>
      </tr>
    `;
  };

  const pausedPinnedCount = pinnedRows.filter((r) => r.isPaused).length;
  const dividerRow = pinnedRows.length && bodyRows.length
    ? `
      <tr class="table-sim-divider">
        <td colspan="8">
          <div class="table-sim-divider-inner">
            <span>&#8593; ${simEnabled ? 'Pinned at Top' : 'Paused Plan Items'} (${pinnedRows.length}${pausedPinnedCount > 0 && simEnabled ? ` · ${pausedPinnedCount} off` : ''})</span>
            <span class="table-sim-divider-line" aria-hidden="true"></span>
            <span>${changedInPlaceCount > 0 ? `List (${bodyRows.length} · ${changedInPlaceCount} edited in place)` : `Unchanged (${bodyRows.length})`}</span>
          </div>
        </td>
      </tr>
    `
    : '';

  const previewBanner = planModel.isCatalogPreview
    ? `<div class="pl-preview-notice">Showing <strong>Catalog Preview</strong> (100 cases/SKU baseline) because no Wherefour Sales Orders are loaded in this window. Sync Sales Orders on the Profits tab for real volume weighting.</div>`
    : '';

  body.innerHTML = `
    ${previewBanner}
    <div class="profits-table-toolbar">
      <div class="filter-pills" id="planningFilterPills">
        <button type="button" class="fpill ${filter === 'all' ? 'active' : ''}" data-plfilter="all">All (${counts.all})</button>
        <button type="button" class="fpill fpill-red ${filter === 'red' ? 'active' : ''}" data-plfilter="red">Under ${redTh}% (${counts.red})</button>
        ${redTh < 60 ? `<button type="button" class="fpill ${filter === 'mid' ? 'active' : ''}" data-plfilter="mid">${redTh}–60% (${counts.mid})</button>` : ''}
        <button type="button" class="fpill ${filter === 'high' ? 'active' : ''}" data-plfilter="high">High &ge;60% (${counts.high})</button>
        <button type="button" class="fpill ${filter === 'changed' ? 'active' : ''}" data-plfilter="changed">Changed (${counts.changed})</button>
        ${counts.stopped > 0 ? `<button type="button" class="fpill fpill-red ${filter === 'stopped' ? 'active' : ''}" data-plfilter="stopped">Stopped (${counts.stopped})</button>` : ''}
      </div>

      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;flex:1;justify-content:flex-end">
        <button type="button" class="fpill ${autoPinTop ? 'active' : ''}" id="btnPlanningAutoPin" title="ON: automatically pin edited/stopped rows to the top. OFF: keep edited rows right in place unless you click ↑ Top on a row.">
          Auto-Pin Top: ${autoPinTop ? 'ON' : 'OFF'}
        </button>
        <div class="search-wrap" style="max-width:265px;min-width:190px">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <input type="search" id="planningSearch" class="search-input" placeholder="Search product, SKU, account…" value="${esc(planningSearchQuery)}" autocomplete="off" />
        </div>
        <button type="button" class="btn-sm btn-outline" id="btnCopyPlanningSummary" title="Copy plain-English forecast summary &amp; action list to clipboard">Copy Plan</button>
        <button type="button" class="btn-sm btn-outline" id="btnExportPlanningCsv" title="Export Excel-ready forecast pricing plan CSV">CSV</button>
      </div>
    </div>

    <div class="table-meta-bar">
      <span>
        Showing ${filtered.length} SKUs${pinnedRows.length ? ` · ${pinnedRows.length} pinned at top` : ''}${changedInPlaceCount ? ` · ${changedInPlaceCount} edited in place` : ''}${planningSelectedIds.size ? ` · ${planningSelectedIds.size} checked` : ''} · Click any product name to open full recipe drawer
      </span>
      <span class="muted" style="display:inline-flex;align-items:center;gap:6px">
        <span>Sorted by ${esc(sortFriendlyName)} (locked while editing)</span>
        <button type="button" class="btn-xs" id="btnPlanningResort" title="Re-sort rows now using updated ${esc(sortFriendlyName)} values" style="${showResortBtn ? '' : 'visibility:hidden;pointer-events:none'}" ${showResortBtn ? '' : 'tabindex="-1" aria-hidden="true"'}>&#8635; Re-sort</button>
      </span>
    </div>

    <div class="table-card scroll-table-card" id="planningTableCard">
      <div class="table-scroll" id="planningTableScroll">
        <table class="data-table pl-table">
          <thead>
            <tr>
              <th class="pl-chk-cell"><input type="checkbox" id="plCheckAll" ${allVisibleChecked ? 'checked' : ''} aria-label="Select all visible rows" /></th>
              <th class="${sortCls('priority')}" data-plsort="priority">Finished Good / Priority</th>
              <th class="ctr ${sortCls('baseMargin')}" data-plsort="baseMargin">Baseline</th>
              <th class="ctr ${sortCls('priceDelta')}" data-plsort="priceDelta">Planned Price</th>
              <th class="ctr ${sortCls('cases')}" data-plsort="cases">Volume / Stop Making ${helpDotHtml('plRowVol')}</th>
              <th class="ctr ${sortCls('simMargin')}" data-plsort="simMargin">New Margin</th>
              <th class="ctr ${sortCls('profitDelta')}" data-plsort="profitDelta">Profit &Delta;</th>
              <th class="ctr ${sortCls('profitPerHr')}" data-plsort="profitPerHr">Workload / $/Hr</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.length ? `
              ${pinnedRows.map((r) => renderRow(r, true)).join('')}
              ${dividerRow}
              ${bodyRows.map((r) => renderRow(r, false)).join('')}
            ` : `<tr><td colspan="8" class="muted" style="text-align:center;padding:28px">No products match this filter.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  syncViewportHeights();
  const nextScroll = document.getElementById('planningTableScroll');
  if (nextScroll && prevScroll > 0) nextScroll.scrollTop = prevScroll;
}

function renderPlanningTab() {
  renderPlanningAccountBar();
  renderPlanningGuide();
  renderPlanningKpis();
  renderPlanningStudio();
  renderPlanningTable();
}

function solveActiveOptimizer(rows) {
  const dialPct = Math.max(0, Math.min(100, Number(optState.dialPct) || 0));
  if (dialPct <= 0) return null;
  const isAllAcctsView = !prefs.accountView || prefs.accountView === 'all';
  const accountScope = isAllAcctsView ? (optState.accountScope || 'all') : prefs.accountView;
  const acctObj = accountScope !== 'all' ? getVisiblePlanningAccounts().find((a) => a.id === accountScope) : null;
  return solveStrategyDial(rows, {
    ...getPlanningRuleParams(),
    mode: optState.mode,
    dialPct,
    accountScope,
    accountLabel: acctObj ? accountDisplayLabel(acctObj) : '',
    profitScope: optState.profitScope,
    protectProfit: optState.fairnessProtect,
  });
}

function runStrategyDial({ liveDrag = false, fromModal = false, fromExplore = false } = {}) {
  if (!planModel?.rows) return;
  const isOff = (Number(optState.dialPct) || 0) <= 0;

  activePlaybookId = '';
  manualPriceDeltas = {};
  manualItemOverrides = {};
  excludedRuleFgIds = new Set();
  pausedSimFgIds = new Set();

  if (isOff) {
    playbookBaseDeltas = {};
    playbookBaseOverrides = {};
    activePlaybookLabel = '';
  } else {
    const res = solveActiveOptimizer(planModel.rows);
    playbookBaseDeltas = { ...(res?.priceDeltas || {}) };
    playbookBaseOverrides = structuredClone(res?.itemOverrides || {});
    activePlaybookLabel = res?.label || '';
  }

  const stackRes = applyCustomRulesStack(
    customRules,
    planModel.rows,
    playbookBaseDeltas,
    playbookBaseOverrides,
    getPlanningRuleParams()
  );
  for (const r of customRules) {
    if (r.applied) r.matchedCount = stackRes.matchedCounts[r.id] || 0;
  }
  whatIfPriceDeltas = { ...stackRes.priceDeltas };
  forecastAssumptions.itemOverrides = structuredClone(stackRes.itemOverrides);
  simEnabled = true;
  recompute();

  if (liveDrag) {
    const dialTxt = formatStrategyDialReadout();
    const dialValEl = document.getElementById('plStrategyDialVal');
    if (dialValEl) dialValEl.textContent = dialTxt;
    const modalDialValEl = document.getElementById('modalDialVal');
    if (modalDialValEl) modalDialValEl.textContent = dialTxt;
    const exDialValEl = document.getElementById('exDialVal');
    if (exDialValEl) exDialValEl.textContent = dialTxt;
    const mainSlider = document.getElementById('plStrategyDialSlider');
    if (mainSlider && (fromModal || fromExplore)) mainSlider.value = String(optState.dialPct);
    const modalSlider = document.getElementById('modalDialSlider');
    if (modalSlider && !fromModal) modalSlider.value = String(optState.dialPct);
    const exSlider = document.getElementById('exDialSlider');
    if (exSlider && !fromExplore) exSlider.value = String(optState.dialPct);

    document.querySelectorAll('[data-dial-snap]').forEach((b) => {
      b.classList.toggle('active', Number(b.dataset.dialSnap) === optState.dialPct);
    });
    const rcMount = document.getElementById('planningRedCompareMount');
    if (rcMount && planModel) rcMount.innerHTML = buildRedCompareHtml(planModel.summary);
    renderTopBar();
    renderSimBanner();
    renderKpis();
    renderPlanningKpis();
    renderPlanningTable();
    if (!document.getElementById('planningModal')?.hidden) {
      refreshPlanningModalLive({ keepShockSliders: false });
    }
    if (!document.getElementById('exploreModal')?.hidden) {
      refreshExploreModalLive({ keepSliders: Boolean(fromExplore) });
    }
  } else {
    renderAll();
  }
}

function applyLabCostShocks({ liveDrag = false } = {}) {
  if (!state?.catalog || !model) return;
  const ingPct = Number(labShockState.ingPkgPct) || 0;
  const wageDelta = Number(labShockState.wageDeltaHr) || 0;

  if (labShockState.baseCostSnapshot == null) {
    labShockState.baseCostSnapshot = { ...whatIfCosts };
  }

  if (Math.abs(ingPct) < 0.05 && Math.abs(wageDelta) < 0.02) {
    whatIfCosts = { ...(labShockState.baseCostSnapshot || {}) };
    labShockState.baseCostSnapshot = null;
    labShockState.ingPkgPct = 0;
    labShockState.wageDeltaHr = 0;
  } else {
    const nextCosts = { ...(labShockState.baseCostSnapshot || {}) };
    if (Math.abs(wageDelta) >= 0.02) {
      for (const lid of [LABOR_BAKERY_ID, LABOR_PACKAGING_ID]) {
        const baseRate = labShockState.baseCostSnapshot[lid] ?? state.catalog.items[lid]?.stdCost ?? 0;
        if (baseRate > 0) nextCosts[lid] = Math.max(0, roundTo(baseRate + wageDelta, 2));
      }
    }
    if (Math.abs(ingPct) >= 0.05) {
      for (const leaf of model.leafItems || []) {
        if (leaf.id === LABOR_BAKERY_ID || leaf.id === LABOR_PACKAGING_ID) continue;
        if (leaf.property !== 'raw_material') continue;
        const baseC = labShockState.baseCostSnapshot[leaf.id] ?? leaf.stdCost ?? 0;
        if (baseC > 0) {
          const dec = baseC < 0.1 ? 4 : 3;
          nextCosts[leaf.id] = Math.max(0, roundTo(baseC * (1 + ingPct / 100), dec));
        }
      }
    }
    whatIfCosts = nextCosts;
  }

  simEnabled = true;
  recompute();

  if (liveDrag) {
    const ingValEl = document.getElementById('modalIngShockVal');
    if (ingValEl) ingValEl.textContent = ingPct === 0 ? '0% (Baseline)' : `${ingPct > 0 ? '+' : '−'}${Math.abs(ingPct)}%`;
    const wageValEl = document.getElementById('modalWageShockVal');
    if (wageValEl) wageValEl.textContent = Math.abs(wageDelta) < 0.02 ? '$0.00/hr' : `${wageDelta > 0 ? '+' : '−'}$${Math.abs(wageDelta).toFixed(2)}/hr`;
    renderTopBar();
    renderSimBanner();
    renderKpis();
    renderPlanningKpis();
    renderPlanningTable();
    if (!document.getElementById('planningModal')?.hidden) {
      refreshPlanningModalLive({ keepShockSliders: true });
    }
  } else {
    renderAll();
  }
}

function runLabGoalSeek(goalMode = 'restore') {
  if (!planModel?.rows) return;
  let goalType = 'profit';
  let targetValue = planModel.summary.baseProfit;
  if (goalMode === 'margin') {
    goalType = 'margin';
    targetValue = Math.max(10, Math.min(85, Number(labShockState.goalMarginPct) || 45));
  } else if (goalMode === 'profit_lift') {
    goalType = 'profit';
    targetValue = planModel.summary.baseProfit + (Number(labShockState.goalProfitLift) || 25000);
  }

  const sol = solveGoalSeekPlan(planModel.rows, {
    goalType,
    targetValue,
    floorMargin: getPlanningFloorMargin(),
    maxMarginPct: getActiveMaxMargin(),
    maxHikePct: forecastAssumptions.maxHikePct,
    elasticity: forecastAssumptions.elasticity,
    applyToCuts: forecastAssumptions.applyToCuts,
  });

  optState.dialPct = 0;
  activePlaybookId = '';
  activePlaybookLabel = sol.label;
  playbookBaseDeltas = { ...sol.priceDeltas };
  playbookBaseOverrides = {};
  manualPriceDeltas = {};
  manualItemOverrides = {};
  excludedRuleFgIds = new Set();
  pausedSimFgIds = new Set();

  const stackRes = applyCustomRulesStack(
    customRules,
    planModel.rows,
    playbookBaseDeltas,
    playbookBaseOverrides,
    getPlanningRuleParams()
  );
  whatIfPriceDeltas = { ...stackRes.priceDeltas };
  forecastAssumptions.itemOverrides = structuredClone(stackRes.itemOverrides);
  simEnabled = true;
  recompute();
  renderAll();

  if (sol.achievable) {
    toast(`${sol.label} (${sol.changedCount} SKUs adjusted)`, 'green');
  } else {
    toast(`Reached max achievable under current caps/elasticity: ${fmtPct(sol.achievedMargin, 1)} margin (${fmtCompactUsd(sol.achievedProfit)}). Raise Max Margin or loosen Max Hike to push higher.`, 'amber');
  }
}

function hasActivePlanningLayers() {
  return Boolean(
    (Number(optState.dialPct) || 0) > 0 ||
    activePlaybookId ||
    customRules.some((r) => r.applied && r.enabled)
  );
}

function recomputePlanningLayers() {
  const ruleParams = getPlanningRuleParams();
  if ((Number(optState.dialPct) || 0) > 0 && planModel?.rows) {
    const res = solveActiveOptimizer(planModel.rows);
    playbookBaseDeltas = { ...(res?.priceDeltas || {}) };
    playbookBaseOverrides = structuredClone(res?.itemOverrides || {});
    activePlaybookLabel = res?.label || '';
  } else if (activePlaybookId && planModel?.rows) {
    const res = generatePricePlaybook(activePlaybookId, planModel.rows, ruleParams);
    playbookBaseDeltas = { ...res.priceDeltas };
    playbookBaseOverrides = structuredClone(res.itemOverrides);
    activePlaybookLabel = res.label;
  }
  const stackRes = applyCustomRulesStack(
    customRules,
    planModel?.rows || [],
    playbookBaseDeltas,
    playbookBaseOverrides,
    ruleParams
  );
  for (const r of customRules) {
    if (r.applied) r.matchedCount = stackRes.matchedCounts[r.id] || 0;
  }

  const nextDeltas = { ...stackRes.priceDeltas, ...manualPriceDeltas };
  const nextOverrides = structuredClone(stackRes.itemOverrides);
  for (const [k, v] of Object.entries(manualItemOverrides)) {
    nextOverrides[k] = structuredClone(v);
  }
  for (const exId of excludedRuleFgIds) {
    delete nextDeltas[exId];
    delete nextOverrides[exId];
  }

  whatIfPriceDeltas = nextDeltas;
  forecastAssumptions.itemOverrides = nextOverrides;
  simEnabled = true;
  recompute();
  renderAll();
}

function applyPlanningPlaybook(playbookId, layerOnCurrent = false) {
  if (!planModel) return;
  const res = generatePricePlaybook(playbookId, planModel.rows, {
    ...getPlanningRuleParams(),
    layerOnCurrent,
    currentPriceDeltas: whatIfPriceDeltas,
    currentItemOverrides: forecastAssumptions.itemOverrides,
  });
  playbookBaseDeltas = { ...res.priceDeltas };
  playbookBaseOverrides = structuredClone(res.itemOverrides);
  manualPriceDeltas = {};
  manualItemOverrides = {};
  excludedRuleFgIds = new Set();
  pausedSimFgIds = new Set();
  if (!layerOnCurrent) {
    customRules = [makeDraftCustomRule(getPlanningFloorMargin())];
  }
  whatIfPriceDeltas = { ...res.priceDeltas };
  forecastAssumptions.itemOverrides = structuredClone(res.itemOverrides);
  optState.dialPct = 0;
  activePlaybookId = playbookId;
  activePlaybookLabel = res.label;
  simEnabled = true;
  recompute();
  renderAll();
  const capPct = Number(forecastAssumptions.maxHikePct) || 0;
  const cappedCnt = capPct > 0 ? (planModel?.rows || []).filter((r) => r.isCapped).length : 0;
  toast(`${res.label} (${res.changedCount} SKUs${cappedCnt > 0 ? ` · ${cappedCnt} capped at +${capPct}%` : ''})`, 'green');
}

function setPlanningSkuPrice(fgId, targetPrice) {
  const id = Number(fgId);
  const row = planModel?.rows?.find((r) => r.fgId === id);
  if (!row || !Number.isFinite(targetPrice)) return;
  const cleanPrice = Math.max(0, roundTo(targetPrice, 2));
  const delta = roundTo(cleanPrice - row.basePrice, 2);
  excludedRuleFgIds.delete(id);
  pausedSimFgIds.delete(id);
  if (Math.abs(delta) < 0.005) {
    delete whatIfPriceDeltas[id];
    delete manualPriceDeltas[id];
  } else {
    whatIfPriceDeltas[id] = delta;
    manualPriceDeltas[id] = delta;
  }
  // Clear stop mode if user actively sets a price
  if (forecastAssumptions.itemOverrides[id]?.mode === 'drop') {
    delete forecastAssumptions.itemOverrides[id].mode;
    if (!Object.keys(forecastAssumptions.itemOverrides[id]).length) delete forecastAssumptions.itemOverrides[id];
  }
  if (manualItemOverrides[id]?.mode === 'drop') {
    delete manualItemOverrides[id].mode;
    if (!Object.keys(manualItemOverrides[id]).length) delete manualItemOverrides[id];
  }
  activePlaybookId = '';
  activePlaybookLabel = '';
  optState = {
    mode: optState.mode || 'margin',
    dialPct: 0,
    accountScope: 'all',
    profitScope: optState.profitScope || 'red',
    fairnessProtect: optState.fairnessProtect !== false,
  };
  labShockState.ingPkgPct = 0;
  labShockState.wageDeltaHr = 0;
  labShockState.baseCostSnapshot = null;
  simEnabled = true;
  recompute();
  renderAll();
}

function togglePlanningStopSku(fgId) {
  const id = Number(fgId);
  excludedRuleFgIds.delete(id);
  pausedSimFgIds.delete(id);
  const cur = { ...(forecastAssumptions.itemOverrides[id] || {}) };
  if (cur.mode === 'drop') {
    delete cur.mode;
    if (Object.keys(cur).length) {
      forecastAssumptions.itemOverrides[id] = cur;
      manualItemOverrides[id] = structuredClone(cur);
    } else {
      delete forecastAssumptions.itemOverrides[id];
      delete manualItemOverrides[id];
    }
  } else {
    const nextOv = { ...cur, mode: 'drop' };
    forecastAssumptions.itemOverrides[id] = nextOv;
    manualItemOverrides[id] = structuredClone(nextOv);
  }
  activePlaybookId = '';
  activePlaybookLabel = '';
  optState = {
    mode: optState.mode || 'margin',
    dialPct: 0,
    accountScope: 'all',
    profitScope: optState.profitScope || 'red',
    fairnessProtect: optState.fairnessProtect !== false,
  };
  labShockState.ingPkgPct = 0;
  labShockState.wageDeltaHr = 0;
  labShockState.baseCostSnapshot = null;
  simEnabled = true;
  recompute();
  renderAll();
}

function togglePlanningPauseSku(fgId) {
  const id = Number(fgId);
  if (pausedSimFgIds.has(id)) pausedSimFgIds.delete(id);
  else pausedSimFgIds.add(id);
  recompute();
  renderAll();
}

function togglePlanningPinSku(fgId) {
  const id = Number(fgId);
  const autoPinTop = prefs.planningAutoPinTop !== false;
  if (autoPinTop) {
    if (unpinnedTopFgIds.has(id)) unpinnedTopFgIds.delete(id);
    else unpinnedTopFgIds.add(id);
  } else {
    if (pinnedTopFgIds.has(id)) pinnedTopFgIds.delete(id);
    else pinnedTopFgIds.add(id);
  }
  renderPlanningTable();
}

function setPlanningSkuSensitivity(fgId, val) {
  const id = Number(fgId);
  excludedRuleFgIds.delete(id);
  pausedSimFgIds.delete(id);
  const cur = { ...(forecastAssumptions.itemOverrides[id] || {}) };
  if (val === 'auto') {
    delete cur.mode;
    delete cur.elasticity;
  } else if (val === 'keep') {
    cur.mode = 'keep';
    delete cur.elasticity;
  } else if (val.startsWith('e:')) {
    delete cur.mode;
    cur.elasticity = Number(val.slice(2));
  }
  if (Object.keys(cur).length) {
    forecastAssumptions.itemOverrides[id] = cur;
    manualItemOverrides[id] = structuredClone(cur);
  } else {
    delete forecastAssumptions.itemOverrides[id];
    delete manualItemOverrides[id];
  }
  simEnabled = true;
  recompute();
  renderAll();
}

function resetPlanningOneSku(fgId) {
  const id = Number(fgId);
  delete whatIfPriceDeltas[id];
  delete forecastAssumptions.itemOverrides[id];
  delete manualPriceDeltas[id];
  delete manualItemOverrides[id];
  delete playbookBaseDeltas[id];
  delete playbookBaseOverrides[id];
  pausedSimFgIds.delete(id);
  pinnedTopFgIds.delete(id);
  unpinnedTopFgIds.delete(id);
  if (customRules.some((r) => r.applied && r.enabled)) {
    excludedRuleFgIds.add(id);
  }
  if (whatIfProductSims[id]?.simCases != null) {
    delete whatIfProductSims[id].simCases;
    const ps = whatIfProductSims[id];
    if (ps.batchYield == null && ps.bakeryHrsBatch == null && ps.pkgHrsBatch == null && !Object.keys(ps.lineOverrides || {}).length) {
      delete whatIfProductSims[id];
    }
  }
  activePlaybookId = '';
  activePlaybookLabel = '';
  recompute();
  renderAll();
}

function saveCurrentScenario(nameInput) {
  const cleanName = String(nameInput || '').trim() || `Plan ${(prefs.savedScenarios?.length || 0) + 1}`;
  const list = Array.isArray(prefs.savedScenarios) ? prefs.savedScenarios.slice() : [];
  list.unshift({
    id: 'sc_' + Date.now().toString(36),
    name: cleanName,
    savedAt: new Date().toISOString(),
    priceDeltas: { ...whatIfPriceDeltas },
    itemOverrides: structuredClone(forecastAssumptions.itemOverrides || {}),
    pausedFgIds: [...pausedSimFgIds],
    floorMargin: getPlanningFloorMargin(),
    maxMargin: getPlanningCeilingMargin(),
    maxMarginEnabled: prefs.planningMaxMarginEnabled !== false,
    optState: structuredClone(optState),
    customRules: structuredClone(customRules),
    playbookBaseDeltas: { ...playbookBaseDeltas },
    playbookBaseOverrides: structuredClone(playbookBaseOverrides),
    manualPriceDeltas: { ...manualPriceDeltas },
    manualItemOverrides: structuredClone(manualItemOverrides),
    elasticity: forecastAssumptions.elasticity,
    applyToCuts: forecastAssumptions.applyToCuts,
    maxHikePct: forecastAssumptions.maxHikePct,
    whatIfCosts: { ...whatIfCosts },
  });
  prefs.savedScenarios = list.slice(0, 12);
  saveLocalPrefs(prefs);
  renderAll();
  toast(`Saved plan "${cleanName}"!`, 'green');
}

function loadSavedScenario(scId) {
  const sc = (prefs.savedScenarios || []).find((x) => x.id === scId);
  if (!sc) return;
  whatIfPriceDeltas = { ...(sc.priceDeltas || {}) };
  whatIfCosts = { ...(sc.whatIfCosts || {}) };
  labShockState.ingPkgPct = 0;
  labShockState.wageDeltaHr = 0;
  labShockState.baseCostSnapshot = null;
  pausedSimFgIds = new Set((sc.pausedFgIds || []).map(Number).filter(Number.isFinite));
  if (sc.floorMargin != null && Number(sc.floorMargin) > 0) {
    prefs.planningFloorMargin = Number(sc.floorMargin);
  }
  if (sc.maxMargin != null && Number(sc.maxMargin) >= 20) {
    prefs.planningMaxMargin = Number(sc.maxMargin);
  }
  if (typeof sc.maxMarginEnabled === 'boolean') {
    prefs.planningMaxMarginEnabled = sc.maxMarginEnabled;
  }
  saveLocalPrefs(prefs);
  if (sc.optState && typeof sc.optState === 'object') {
    optState = {
      mode: sc.optState.mode || 'margin',
      dialPct: Number(sc.optState.dialPct) || 0,
      accountScope: sc.optState.accountScope || 'all',
      profitScope: sc.optState.profitScope || 'red',
      fairnessProtect: sc.optState.fairnessProtect !== false,
    };
  } else {
    optState.dialPct = 0;
  }
  playbookBaseDeltas = { ...(sc.playbookBaseDeltas || {}) };
  playbookBaseOverrides = structuredClone(sc.playbookBaseOverrides || {});
  manualPriceDeltas = { ...(sc.manualPriceDeltas || sc.priceDeltas || {}) };
  manualItemOverrides = structuredClone(sc.manualItemOverrides || sc.itemOverrides || {});
  excludedRuleFgIds = new Set();
  customRules = Array.isArray(sc.customRules) && sc.customRules.length
    ? structuredClone(sc.customRules).map((r) => normalizeCustomRule(r, getPlanningFloorMargin(), getPlanningCeilingMargin()))
    : [makeDraftCustomRule(getPlanningFloorMargin())];
  if (!customRules.some((r) => !r.applied)) {
    customRules.push(makeDraftCustomRule(getPlanningFloorMargin()));
  }
  forecastAssumptions = {
    ...DEFAULT_FORECAST_ASSUMPTIONS,
    elasticity: sc.elasticity ?? 0.5,
    applyToCuts: Boolean(sc.applyToCuts),
    maxHikePct: sc.maxHikePct ?? 0,
    itemOverrides: structuredClone(sc.itemOverrides || {}),
  };
  activePlaybookId = '';
  activePlaybookLabel = sc.name;
  simEnabled = true;
  recompute();
  renderAll();
  toast(`Loaded "${sc.name}"`, 'green');
}

function buildPlanningSummaryText() {
  if (!planModel) return '';
  const s = planModel.summary;
  const eVal = Number(forecastAssumptions.elasticity) || 0;
  const lines = [
    `The Calculator — Forecasting & Planning Summary (${periodShortLabel(prefs.profitPeriod || '12m')})`,
    `Assume That: ${eVal === 0 ? '0% volume loss' : `-${Math.round(eVal * 10)}% volume per +10% price increase`}${forecastAssumptions.applyToCuts ? ' (cuts lift vol ON)' : ''}`,
    `Real Blended Margin: ${fmtPct(s.baseMargin, 1)} -> ${fmtPct(s.blendedMargin, 1)} (${s.marginDeltaPts >= 0 ? '+' : ''}${s.marginDeltaPts.toFixed(1)} pts)`,
    `Projected Gross Profit: ${fmtUsd(s.baseProfit, 0)} -> ${fmtUsd(s.profit, 0)} (${fmtSignedUsd(s.profitDelta, 0)}, ${s.profitDeltaPct >= 0 ? '+' : ''}${s.profitDeltaPct.toFixed(1)}%)`,
    `Projected Revenue: ${fmtUsd(s.baseRevenue, 0)} -> ${fmtUsd(s.revenue, 0)} (${fmtSignedUsd(s.revenueDelta, 0)}, ${s.revenueDeltaPct >= 0 ? '+' : ''}${s.revenueDeltaPct.toFixed(1)}%)`,
    `Area in the Red (<${getPlanningFloorMargin()}%): ${s.baseRedRevPct.toFixed(1)}% -> ${s.redRevPct.toFixed(1)}% of rev`,
    `Workload & Capacity: ${fmtQty(s.baseCases)} -> ${fmtQty(s.cases)} cases · Labor ${s.laborHoursDelta <= 0 ? '-' : '+'}${Math.abs(s.laborHoursDelta).toFixed(0)} hrs · Profit/Hr ${s.baseProfitPerLaborHr != null ? fmtUsd(s.baseProfitPerLaborHr, 0) : '—'} -> ${s.simProfitPerLaborHr != null ? fmtUsd(s.simProfitPerLaborHr, 0) : '—'}`,
    '',
    `Planned SKU Actions (${s.changedSkuCount}):`,
  ];
  const changed = planModel.rows.filter((r) => r.isChanged).sort((a, b) => b.profitDelta - a.profitDelta);
  for (const r of changed.slice(0, 40)) {
    if (r.volumeSource === 'drop') {
      lines.push(`- STOP MAKING ${r.name}${r.sku ? ` (${r.sku})` : ''}: ${fmtQty(r.baseCases)} cs -> 0 cs | Profit ${fmtSignedUsd(r.profitDelta, 0)} | Labor -${Math.abs(r.laborHoursDelta).toFixed(1)}h`);
    } else {
      lines.push(`- ${r.name}${r.sku ? ` (${r.sku})` : ''}: ${fmtUsd(r.basePrice)} -> ${fmtUsd(r.simPrice)} (${r.priceChangePct >= 0 ? '+' : ''}${r.priceChangePct.toFixed(1)}%) | Margin ${fmtPct(r.baseMargin, 1)} -> ${fmtPct(r.simMargin, 1)} | Profit ${fmtSignedUsd(r.profitDelta, 0)}`);
    }
  }
  return lines.join('\n');
}

function buildMarginHistogramSvg(histogram, metric = 'rev') {
  if (!Array.isArray(histogram) || !histogram.length) return '';
  const w = 680;
  const h = 195;
  const padL = 16;
  const padR = 16;
  const padT = 22;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const vals = histogram.flatMap((b) => metric === 'rev' ? [b.baseRevPct, b.simRevPct] : [b.baseSkus, b.simSkus]);
  const maxVal = Math.max(1, ...vals);
  const slotW = plotW / histogram.length;
  const barW = Math.max(12, Math.min(26, slotW * 0.34));
  const toneColors = {
    neg: '#991b1b',
    low: '#dc2626',
    watch: '#d97706',
    healthy: '#15803d',
    high: '#0891b2',
    extreme: '#7e22ce',
  };

  const groups = histogram.map((b, i) => {
    const cx = padL + i * slotW + slotW / 2;
    const bVal = metric === 'rev' ? b.baseRevPct : b.baseSkus;
    const sVal = metric === 'rev' ? b.simRevPct : b.simSkus;
    const bH = bVal > 0 ? Math.max(3, (bVal / maxVal) * plotH) : 0;
    const sH = sVal > 0 ? Math.max(3, (sVal / maxVal) * plotH) : 0;
    const bY = padT + (plotH - bH);
    const sY = padT + (plotH - sH);
    const x1 = cx - barW - 2;
    const x2 = cx + 2;
    const fill = toneColors[b.tone] || '#2744b8';
    const bLbl = metric === 'rev' ? `${bVal.toFixed(0)}%` : String(bVal);
    const sLbl = metric === 'rev' ? `${sVal.toFixed(0)}%` : String(sVal);
    return `
      <g>
        <title>${esc(b.label)}: Now ${b.baseSkus} SKUs (${b.baseRevPct.toFixed(1)}% rev) → Plan ${b.simSkus} SKUs (${b.simRevPct.toFixed(1)}% rev)</title>
        ${bH > 0 ? `<rect x="${x1.toFixed(1)}" y="${bY.toFixed(1)}" width="${barW.toFixed(1)}" height="${bH.toFixed(1)}" rx="3" fill="#cbd5e1" />` : ''}
        ${sH > 0 ? `<rect x="${x2.toFixed(1)}" y="${sY.toFixed(1)}" width="${barW.toFixed(1)}" height="${sH.toFixed(1)}" rx="3" fill="${fill}" opacity="0.92" />` : ''}
        ${bVal > 0 ? `<text x="${(x1 + barW / 2).toFixed(1)}" y="${Math.max(12, bY - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" fill="#64748b">${bLbl}</text>` : ''}
        ${sVal > 0 ? `<text x="${(x2 + barW / 2).toFixed(1)}" y="${Math.max(12, sY - 4).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="800" fill="${fill}">${sLbl}</text>` : ''}
        <text x="${cx.toFixed(1)}" y="${(h - 10).toFixed(1)}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#334155">${esc(b.label)}</text>
      </g>
    `;
  }).join('');

  return `
    <svg class="pl-hist-svg" viewBox="0 0 ${w} ${h}" role="img" aria-label="Before vs after margin distribution chart">
      <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#cbd5e1" stroke-width="1" />
      ${groups}
    </svg>
  `;
}

function openPlanningModal(tab = 'stress') {
  planningModalTab = (tab === 'frontier' || tab === 'explore') ? 'stress' : tab;
  renderPlanningModal();
  document.getElementById('planningModal').hidden = false;
}

function buildModalSubtitleText() {
  if (!planModel) return '';
  const s = planModel.summary;
  if (!simEnabled && hasSavedSimulations()) {
    return `${periodShortLabel(prefs.profitPeriod || '12m')} · Sim Paused (Showing Baseline) · Real Margin ${fmtPct(s.baseMargin, 1)}`;
  }
  const hasLabCostShock = Math.abs(labShockState.ingPkgPct) >= 0.1 || Math.abs(labShockState.wageDeltaHr) >= 0.05;
  return `${periodShortLabel(prefs.profitPeriod || '12m')} · ${s.changedSkuCount} SKUs adjusted (${s.droppedSkus} stopped)${hasLabCostShock ? ' · Cost Shock Active' : ''} · Real Margin ${fmtPct(s.baseMargin, 1)} → ${fmtPct(s.blendedMargin, 1)}`;
}

function buildModalScoreboardHtml() {
  if (!planModel) return '';
  const s = planModel.summary;
  const redTh = getPlanningFloorMargin();
  const profCls = s.profitDelta > 1 ? 'pos' : s.profitDelta < -1 ? 'neg' : '';
  const mCls = s.marginDeltaPts > 0.05 ? 'pos' : s.marginDeltaPts < -0.05 ? 'neg' : '';
  const redCls = s.redRevDeltaPts < -0.05 ? 'pos' : s.redRevDeltaPts > 0.05 ? 'neg' : '';
  const pphBase = s.baseProfitPerLaborHr != null ? fmtUsd(s.baseProfitPerLaborHr, 0) : '—';
  const pphSim = s.simProfitPerLaborHr != null ? fmtUsd(s.simProfitPerLaborHr, 0) + '/hr' : '—';
  const pphDiff = s.simProfitPerLaborHr != null && s.baseProfitPerLaborHr != null
    ? Math.round(s.simProfitPerLaborHr - s.baseProfitPerLaborHr)
    : 0;
  return `
    <div class="pl-lab-scoreboard">
      <div class="pl-lab-kpi">
        <span class="pl-lab-kpi-lbl">Real Margin</span>
        <strong class="pl-lab-kpi-val num ${mCls}">${fmtPct(s.blendedMargin, 1)}</strong>
        <small class="pl-lab-kpi-sub num">Base ${fmtPct(s.baseMargin, 1)} (${s.marginDeltaPts >= 0 ? '+' : ''}${s.marginDeltaPts.toFixed(1)} pt)</small>
      </div>
      <div class="pl-lab-kpi">
        <span class="pl-lab-kpi-lbl">Gross Profit</span>
        <strong class="pl-lab-kpi-val num ${profCls}">${fmtCompactUsd(s.profit, s.profit < 0)}</strong>
        <small class="pl-lab-kpi-sub num">${Math.abs(s.profitDelta) >= 1 ? `${fmtSignedUsd(s.profitDelta, 0)} (${s.profitDeltaPct >= 0 ? '+' : ''}${s.profitDeltaPct.toFixed(1)}%)` : `Base ${fmtCompactUsd(s.baseProfit, s.baseProfit < 0)}`}</small>
      </div>
      <div class="pl-lab-kpi">
        <span class="pl-lab-kpi-lbl">Area in Red (&lt;${redTh}%)</span>
        <strong class="pl-lab-kpi-val num ${redCls}">${s.redRevPct.toFixed(1)}%</strong>
        <small class="pl-lab-kpi-sub num">Base ${s.baseRedRevPct.toFixed(1)}% &middot; ${s.redSkus} SKUs left</small>
      </div>
      <div class="pl-lab-kpi">
        <span class="pl-lab-kpi-lbl">Profit / Labor Hr</span>
        <strong class="pl-lab-kpi-val num ${pphDiff > 0 ? 'pos' : pphDiff < 0 ? 'neg' : ''}">${pphSim}</strong>
        <small class="pl-lab-kpi-sub num">Base ${pphBase}/hr${Math.abs(s.laborHoursDelta) >= 0.5 ? ` · ${s.laborHoursDelta < 0 ? '−' : '+'}${Math.abs(Math.round(s.laborHoursDelta)).toLocaleString('en-US')}h` : ''}</small>
      </div>
    </div>
  `;
}

function buildModalLabControlsHtml() {
  const eVal = Number(forecastAssumptions.elasticity) || 0;
  const volDropPer10 = Math.round(eVal * 10);
  const redTh = getPlanningFloorMargin();
  const ceilM = getPlanningCeilingMargin();
  return `
    <div class="pl-lab-controls-bar">
      <div class="pl-lab-ctrl-group">
        <div class="pl-lab-ctrl-top">
          <span class="pl-wb-eyebrow">Assume That</span>
          <span class="pl-e-badge num" id="modalElasticityVal">${volDropPer10 === 0 ? '0% drop' : `−${volDropPer10}% / +10%`}</span>
        </div>
        <input type="range" id="modalElasticitySlider" class="pl-range-slider" min="0" max="2.5" step="0.1" value="${eVal.toFixed(1)}" aria-label="Test Lab volume sensitivity slider" />
      </div>

      <div class="pl-lab-ctrl-group pl-lab-ctrl-dial">
        <div class="pl-lab-ctrl-top">
          <div class="pl-dial-modes pl-dial-modes-sm" role="tablist" aria-label="Test Lab strategy dial mode">
            <button type="button" class="pl-mode-btn ${optState.mode === 'margin' ? 'active' : ''}" data-modal-dial-mode="margin">Margin</button>
            <button type="button" class="pl-mode-btn ${optState.mode === 'profit' ? 'active' : ''}" data-modal-dial-mode="profit">Profit</button>
            <button type="button" class="pl-mode-btn ${optState.mode === 'fairness' ? 'active' : ''}" data-modal-dial-mode="fairness">Fairness</button>
          </div>
          <span class="pl-dial-readout num" id="modalDialVal">${formatStrategyDialReadout()}</span>
        </div>
        <input type="range" id="modalDialSlider" class="pl-range-slider" min="0" max="100" step="1" value="${optState.dialPct}" aria-label="Test Lab strategy dial slider" />
      </div>

      <div class="pl-lab-ctrl-bounds">
        <label class="pl-lab-bound-item">
          <span>Min</span>
          <span class="pwb-input-wrap has-suffix">
            <input type="number" id="modalFloorInput" class="inline-input pl-gr-num" min="5" max="80" step="1" value="${redTh}" aria-label="Minimum margin percent" />
            <span class="pwb-affix pwb-affix-right">%</span>
          </span>
        </label>
        <div class="pl-lab-bound-item">
          <span>Max</span>
          <div class="pl-combo-ctrl">
            <button type="button" class="pl-combo-tog ${prefs.planningMaxMarginEnabled !== false ? 'on' : 'off'}" id="btnModalToggleMaxMargin">
              ${prefs.planningMaxMarginEnabled === false ? 'OFF' : 'ON'}
            </button>
            <span class="pwb-input-wrap has-suffix" style="${prefs.planningMaxMarginEnabled === false ? 'opacity:0.45' : ''}">
              <input type="number" id="modalCeilingInput" class="inline-input pl-gr-num" min="20" max="90" step="1" value="${ceilM}" ${prefs.planningMaxMarginEnabled === false ? 'disabled' : ''} aria-label="Maximum margin percent" />
              <span class="pwb-affix pwb-affix-right">%</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function buildModalTabsHtml() {
  if (!planModel) return '';
  const savedList = Array.isArray(prefs.savedScenarios) ? prefs.savedScenarios : [];
  return `
    <div class="filter-pills pl-modal-tabs">
      <button type="button" class="fpill ${planningModalTab === 'stress' ? 'active' : ''}" data-plmodal-tab="stress">Stress &amp; Cost Lab</button>
      <button type="button" class="fpill ${planningModalTab === 'spread' ? 'active' : ''}" data-plmodal-tab="spread">Margin Distribution</button>
      <button type="button" class="fpill ${planningModalTab === 'customers' ? 'active' : ''}" data-plmodal-tab="customers">Customer Impact (${planModel.customerImpacts.length})</button>
      <button type="button" class="fpill ${planningModalTab === 'compare' ? 'active' : ''}" data-plmodal-tab="compare">Compare &amp; Save (${savedList.length + 1})</button>
    </div>
  `;
}

function buildStressDynamicResultsHtml() {
  if (!planModel) return '';
  const s = planModel.summary;
  const hrsFreed = -s.laborHoursDelta;
  const fte = Math.abs(hrsFreed) / 2080;
  const hasLabCostShock = Math.abs(labShockState.ingPkgPct) >= 0.1 || Math.abs(labShockState.wageDeltaHr) >= 0.05;
  const beTxt = s.breakevenElasticity == null
    ? 'Move the Strategy Dial, apply a rule, or test a Goal Seek target to calculate your portfolio Break-Even Volume Cushion.'
    : s.breakevenElasticity === Infinity
      ? 'Net profit-positive at <strong>ANY volume drop</strong> (shedding below-cost losses beats baseline even under extreme churn).'
      : `Stays net profit-positive as long as volume drop stays under <strong>−${Math.round(s.breakevenElasticity * 10)}% per +10% price hike</strong> (e = ${s.breakevenElasticity.toFixed(2)}).`;

  return `
    <div class="pl-modal-callout ${s.profitDelta >= -0.5 ? 'callout-green' : 'callout-amber'}" style="margin-top:10px">
      <div class="pl-callout-top">
        <div><strong>Break-Even Volume Cushion:</strong> ${beTxt}</div>
        ${hasLabCostShock && s.profitDelta < -1 ? `
          <button type="button" class="btn-xs btn-primary" id="btnLabOffsetShock" title="Solve the gentlest price plan that restores 100% of baseline Gross Profit under this cost/wage shock">
            Offset Cost Shock (${fmtSignedUsd(-s.profitDelta, 0)})
          </button>
        ` : ''}
      </div>
      <div class="pl-callout-metrics">
        <span>Workload Impact: <strong>${hrsFreed >= 0 ? '−' : '+'}${Math.abs(hrsFreed).toFixed(0)} hrs</strong>${fte >= 0.05 ? ` (${fte.toFixed(2)} FTE)` : ''}</span>
        <span>Profit / Labor Hr: <strong>${s.baseProfitPerLaborHr != null ? fmtUsd(s.baseProfitPerLaborHr, 2) : '—'} &rarr; ${s.simProfitPerLaborHr != null ? fmtUsd(s.simProfitPerLaborHr, 2) : '—'}</strong></span>
        <span>Avg Price Move: <strong>${s.avgPriceChangePct >= 0 ? '+' : ''}${s.avgPriceChangePct.toFixed(1)}%</strong> (${s.changedSkuCount} SKUs)</span>
      </div>
    </div>

    <div class="section-head" style="margin:12px 0 7px">
      <h3 style="margin:0;font-size:13px;font-weight:800">6-Scenario Elasticity Stress Matrix <span class="muted" style="font-weight:600;font-size:11.5px">(Click any row to test that volume assumption live)</span></h3>
    </div>
    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table pl-stress-table">
          <thead>
            <tr>
              <th>&ldquo;Assume That&rdquo; Scenario</th>
              <th class="ctr">Cases (&Delta;%)</th>
              <th class="ctr">Revenue</th>
              <th class="ctr">Gross Profit</th>
              <th class="ctr">Profit &Delta;</th>
              <th class="ctr">Real Margin</th>
              <th class="ctr">Red Rev %</th>
              <th class="ctr">Use</th>
            </tr>
          </thead>
          <tbody>
            ${planModel.stressTests.map((st) => `
              <tr class="clickable ${st.isCurrent ? 'row-sim-affected' : ''}" data-pick-elasticity="${st.elasticity}">
                <td>
                  <strong>${esc(st.label)}</strong>
                  <span class="sub-val">${esc(st.desc)}</span>
                </td>
                <td class="ctr num"><strong>${fmtQty(st.cases)}</strong><span class="sub-val">${st.casesDeltaPct >= 0 ? '+' : ''}${st.casesDeltaPct.toFixed(1)}%</span></td>
                <td class="ctr num"><strong>${fmtCompactUsd(st.revenue)}</strong><span class="sub-val">${fmtSignedUsd(st.revenueDelta, 0)}</span></td>
                <td class="ctr num"><strong>${fmtCompactUsd(st.profit, st.profit < 0)}</strong></td>
                <td class="ctr num"><strong style="color:${st.profitDelta >= 0 ? 'var(--green)' : 'var(--red)'}">${fmtSignedUsd(st.profitDelta, 0)}</strong></td>
                <td class="ctr num"><strong>${fmtPct(st.blendedMargin, 1)}</strong><span class="sub-val">${st.marginDeltaPts >= 0 ? '+' : ''}${st.marginDeltaPts.toFixed(1)} pt</span></td>
                <td class="ctr num">${st.redRevPct.toFixed(1)}%</td>
                <td class="ctr">
                  ${st.isCurrent
                    ? '<span class="flag-pill fp-indigo">Active</span>'
                    : `<button type="button" class="btn-xs" data-pick-elasticity="${st.elasticity}">Test</button>`}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function computeExploreFilteredCohort(allSkus, redTh) {
  const q = labExploreState.search.trim().toLowerCase();
  const brushSet = Array.isArray(labExploreState.brushedFgIds) && labExploreState.brushedFgIds.length
    ? new Set(labExploreState.brushedFgIds.map(Number))
    : null;
  const qc = labExploreState.quickCohort;
  const sortedCases = allSkus.map((s) => s.baseCases).filter((v) => v > 0).sort((a, b) => a - b);
  const medianCases = sortedCases.length ? sortedCases[Math.floor(sortedCases.length / 2)] : 100;

  const matched = allSkus.filter((s) => {
    if (brushSet && !brushSet.has(s.fgId)) return false;
    if (qc === 'under_floor' && !(s.simMargin < redTh)) return false;
    if (qc === 'losers' && !(s.simMargin < 0 || s.simProfit < -0.01)) return false;
    if (qc === 'high_vol_thin' && !(s.simCases >= medianCases && s.simMargin < redTh)) return false;
    if (qc === 'multi_gap' && !s.hasPriceGap) return false;
    if (qc === 'changed' && !s.isSimulated) return false;
    if (q) {
      const hit =
        s.name.toLowerCase().includes(q) ||
        s.sku.toLowerCase().includes(q) ||
        s.topAccountName.toLowerCase().includes(q) ||
        s.leafNamesLower.some((ln) => ln.includes(q));
      if (!hit) return false;
    }
    return true;
  });

  const isFiltered = Boolean(brushSet || qc || q);
  return {
    matchedSkus: matched,
    matchedIds: isFiltered ? new Set(matched.map((s) => s.fgId)) : null,
    isFiltered,
    brushCount: brushSet ? brushSet.size : 0,
    summary: summarizeExploreCohort(matched, allSkus),
  };
}

function buildExploreLegendStripHtml(colorBy, redTh, yelTh, clampedCount = 0) {
  let items = '';
  if (colorBy === 'customer') {
    const visAccts = getVisiblePlanningAccounts();
    items = visAccts.slice(0, 7).map((a) => `<span><i class="pg-leg-dot" style="background:${esc(a.color || '#2744b8')}"></i>${esc(accountDisplayLabel(a))}</span>`).join('');
  } else if (colorBy === 'costBucket') {
    items = Object.values(COST_BUCKET_META).slice(0, 4).map((b) => `<span><i class="pg-leg-dot" style="background:${b.color}"></i>${esc(b.label)}</span>`).join('');
  } else if (colorBy === 'abc') {
    items = `
      <span><i class="pg-leg-dot" style="background:#157a3c"></i>Class A (Top 80% Profit)</span>
      <span><i class="pg-leg-dot" style="background:#2744b8"></i>Class B (Next 15%)</span>
      <span><i class="pg-leg-dot" style="background:#b45309"></i>Class C (Tail 5% &amp; Losers)</span>
    `;
  } else if (colorBy === 'sim') {
    items = `
      <span><i class="pg-leg-dot" style="background:#157a3c"></i>Planned Profit Gain</span>
      <span><i class="pg-leg-dot" style="background:#c81e1e"></i>Planned Profit Hit</span>
      <span><i class="pg-leg-dot" style="background:#94a3b8"></i>Unchanged</span>
    `;
  } else {
    items = `
      <span><i class="pg-leg-dot" style="background:#157a3c"></i>Healthy (&ge;${yelTh}%)</span>
      <span><i class="pg-leg-dot" style="background:#b45309"></i>Watch (${redTh}&ndash;${yelTh}%)</span>
      <span><i class="pg-leg-dot" style="background:#c81e1e"></i>Low (&lt;${redTh}%)</span>
      <span><i class="pg-leg-dot" style="background:#7f1d1d"></i>Below Cost (&lt;0%)</span>
    `;
  }
  const clampNote = clampedCount > 0 ? ` · ${clampedCount} extreme ${clampedCount === 1 ? 'outlier' : 'outliers'} pinned to -50% rail` : '';
  return `
    <div class="pg-pane-legend">
      <div class="pg-leg-items">${items}</div>
      <span>Drag on plot to brush cohort (Shift+Drag adds) · Click bubble to adjust inline${esc(clampNote)}</span>
    </div>
  `;
}

function buildExplorePlanningDockHtml(allSkus, cohort, redTh) {
  const selId = labExploreState.selectedFgId;
  const selectedSku = selId != null ? allSkus.find((s) => s.fgId === selId) : null;

  if (selectedSku) {
    const s = selectedSku;
    const pr = s.planRow;
    const isStopped = pr.savedOverride?.mode === 'drop';
    const ovMode = pr.savedOverride?.mode || 'auto';
    const ovE = pr.savedOverride?.elasticity;
    const sensVal = ovMode === 'keep' ? 'keep' : ovE != null ? `e:${ovE}` : 'auto';
    const floorPrice = s.priceToFloor;
    const optPrice = s.optimalPrice;
    return `
      <div class="ex-plan-dock ex-plan-dock-sku">
        <div class="ex-dock-sku-left">
          <div class="ex-dock-sku-title">
            <strong>${esc(s.name)}</strong>
            ${s.sku ? `<span class="sku-tag">${esc(s.sku)}</span>` : ''}
            <span class="flag-pill fp-indigo">Class ${esc(s.abcClass)}</span>
            ${s.tierCount >= 2 ? `<span class="ma-badge ${s.hasPriceGap ? 'ma-red' : 'ma-blue'}">${s.tierCount} accts${s.hasPriceGap ? ` · Δ ${s.tierSpreadPts.toFixed(1)} pt` : ''}</span>` : ''}
            ${isStopped ? '<span class="flag-pill fp-red">STOPPED</span>' : ''}
          </div>
          <div class="ex-dock-sku-stats num">
            <span>Cost <strong>${fmtUsd(s.simCost)}</strong></span>
            <span>&middot;</span>
            <span>Cases <strong>${fmtQty(s.simCases)}</strong>${Math.abs(s.casesDelta) >= 0.5 ? ` (${s.volumeChangePct >= 0 ? '+' : ''}${s.volumeChangePct.toFixed(0)}%)` : ''}</span>
            <span>&middot;</span>
            <span>Rev <strong>${fmtCompactUsd(s.simRevenue)}</strong></span>
            <span>&middot;</span>
            <span>Profit <strong style="color:${s.simProfit < 0 ? 'var(--red)' : 'var(--green)'}">${fmtSignedUsd(s.simProfit, 0)}</strong>${Math.abs(s.profitDelta) >= 1 ? ` (${fmtSignedUsd(s.profitDelta, 0)})` : ''}</span>
            <span>&middot;</span>
            <span>$/Hr <strong>${s.simProfitPerHr != null ? `$${Math.round(s.simProfitPerHr)}/hr` : '—'}</strong></span>
          </div>
        </div>

        <div class="ex-dock-sku-ctrls">
          <div class="pl-price-ctrl">
            <button type="button" class="btn-lstep" data-ex-sku-pstep="${s.fgId}:-1" ${isStopped ? 'disabled' : ''}>&minus;$1</button>
            <span class="pwb-input-wrap has-prefix pl-tbl-input-wrap">
              <span class="pwb-affix pwb-affix-left">$</span>
              <input type="number" step="0.25" min="0" class="inline-input lever-in ${Math.abs(s.priceDelta) >= 0.01 ? 'modified' : ''}" data-ex-sku-price="${s.fgId}" value="${s.simPrice.toFixed(2)}" ${isStopped ? 'disabled' : ''} aria-label="Planned price for ${esc(s.name)}" />
            </span>
            <button type="button" class="btn-lstep" data-ex-sku-pstep="${s.fgId}:1" ${isStopped ? 'disabled' : ''}>+$1</button>
          </div>

          <div class="pl-price-ctrl">
            <button type="button" class="btn-lstep" data-ex-sku-mstep="${s.fgId}:-1" ${isStopped ? 'disabled' : ''}>&minus;1%</button>
            <span class="pwb-input-wrap has-suffix pl-tbl-input-wrap">
              <input type="number" step="0.5" min="-50" max="95" class="inline-input lever-in pl-m-in mp-in-${s.simBand}" data-ex-sku-margin="${s.fgId}" value="${s.simMargin.toFixed(1)}" ${isStopped ? 'disabled' : ''} aria-label="Planned margin for ${esc(s.name)}" />
              <span class="pwb-affix pwb-affix-right">%</span>
            </span>
            <button type="button" class="btn-lstep" data-ex-sku-mstep="${s.fgId}:1" ${isStopped ? 'disabled' : ''}>+1%</button>
          </div>

          ${s.simMargin < redTh && floorPrice != null && floorPrice > s.simPrice ? `
            <button type="button" class="btn-xs btn-primary" data-ex-sku-setprice="${s.fgId}:${floorPrice.toFixed(2)}" title="Lift to ${redTh}% Min Floor (${fmtUsd(floorPrice)})">&rarr;${redTh}%</button>
          ` : ''}
          ${optPrice != null && Math.abs(optPrice - s.simPrice) >= 0.25 ? `
            <button type="button" class="btn-xs btn-outline" data-ex-sku-setprice="${s.fgId}:${optPrice.toFixed(2)}" title="Set profit-maximizing price P* (${fmtUsd(optPrice)}) under active elasticity">P* ${fmtUsd(optPrice)}</button>
          ` : ''}

          <select class="select-xs pl-sens-sel" data-ex-sku-sens="${s.fgId}" ${isStopped ? 'disabled' : ''} title="Volume elasticity override for this item">
            <option value="auto" ${sensVal === 'auto' ? 'selected' : ''}>Auto Vol</option>
            <option value="keep" ${sensVal === 'keep' ? 'selected' : ''}>Hold 0%</option>
            <option value="e:0.3" ${sensVal === 'e:0.3' ? 'selected' : ''}>Sticky (−3%)</option>
            <option value="e:0.5" ${sensVal === 'e:0.5' ? 'selected' : ''}>Low (−5%)</option>
            <option value="e:1" ${sensVal === 'e:1' ? 'selected' : ''}>1:1 (−10%)</option>
            <option value="e:1.5" ${sensVal === 'e:1.5' ? 'selected' : ''}>High (−15%)</option>
          </select>

          <button type="button" class="btn-stop-sku ${isStopped ? 'stopped' : ''}" data-ex-sku-stop="${s.fgId}">${isStopped ? 'Restore' : 'Stop'}</button>
          ${s.isSimulated ? `<button type="button" class="btn-xs" data-ex-sku-reset="${s.fgId}">Reset</button>` : ''}
          <button type="button" class="btn-xs pl-head-btn-accent" data-ex-open-drawer="${s.fgId}" title="Open full BOM recipe &amp; multi-account pricing drawer">Recipe &amp; BOM &#8599;</button>
          <button type="button" class="btn-lstep" id="btnExCloseSku" title="Back to cohort actions">&times;</button>
        </div>
      </div>
    `;
  }

  const cs = cohort.summary;
  const scopeTitle = cohort.isFiltered
    ? `Selected Cohort: ${cs.skuCount} of ${allSkus.length} SKUs (${cs.revSharePct}% rev)`
    : `All ${cs.skuCount} Active SKUs`;

  return `
    <div class="ex-plan-dock">
      <div class="ex-dock-cohort-stats num">
        <strong style="color:var(--fg-primary)">${esc(scopeTitle)}</strong>
        <span>Rev <strong>${fmtCompactUsd(cs.simRevenue)}</strong></span>
        <span>Profit <strong style="color:${cs.simProfit < 0 ? 'var(--red)' : 'var(--green)'}">${fmtCompactUsd(cs.simProfit)}</strong>${Math.abs(cs.profitDelta) >= 1 ? ` <em class="${cs.profitDelta >= 0 ? 'pos' : 'neg'}">(${fmtSignedUsd(cs.profitDelta, 0)})</em>` : ''}</span>
        <span>Margin <strong>${cs.simMargin != null ? `${cs.simMargin.toFixed(1)}%` : '—'}</strong></span>
        <span>Labor <strong>${Math.round(cs.simLaborHours).toLocaleString('en-US')}h</strong>${cs.simProfitPerHr != null ? ` ($${cs.simProfitPerHr}/hr)` : ''}</span>
        ${cs.redSkuCount > 0 ? `<span style="color:var(--red);font-weight:800">${cs.redSkuCount} under ${redTh}%</span>` : `<span style="color:var(--green);font-weight:800">0 under ${redTh}%</span>`}
      </div>

      <div class="ex-dock-cohort-actions">
        <span class="ex-act-lbl">${cohort.isFiltered ? 'Cohort Actions:' : 'Portfolio Actions:'}</span>
        ${cs.redSkuCount > 0 ? `<button type="button" class="btn-xs btn-primary" data-ex-cohort-act="lift_floor" title="Lift under-${redTh}% items in this selection to ${redTh}%">Lift &lt;${redTh}% &rarr; ${redTh}% (${cs.redSkuCount})</button>` : ''}
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="opt_profit" title="Set profit-maximizing price P* on items in this selection under active elasticity &amp; Max Cap">Optimize Profit (P*)</button>
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="add_1">+$1/cs</button>
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="pct_3">+3%</button>
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="pct_5">+5%</button>
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="pct_neg3">&minus;3%</button>
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="sens_sticky" title="Set selected items' elasticity to Sticky (−3% vol / +10% price)">Assume Sticky (−3%)</button>
        <button type="button" class="btn-xs btn-outline" data-ex-cohort-act="sens_hold" title="Assume 0% volume loss on selected items">Hold Vol (0%)</button>
        ${cs.losingSkuCount > 0 ? `<button type="button" class="btn-xs btn-outline" data-ex-cohort-act="stop_losers" title="Test stopping below-cost money losers in this selection">Stop &lt;0% (${cs.losingSkuCount})</button>` : ''}
        ${cs.simulatedCount > 0 ? `<button type="button" class="btn-xs" data-ex-cohort-act="reset_cohort">Reset (${cs.simulatedCount})</button>` : ''}
        ${cohort.isFiltered && cs.skuCount > 0 ? `<button type="button" class="btn-xs pl-use-checked-btn" data-ex-cohort-act="send_checked" title="Check these ${cs.skuCount} SKUs in the Forecasting &amp; Planning table &amp; Rule Builder">Check in Table (${cs.skuCount}) &#8599;</button>` : ''}
      </div>
    </div>
  `;
}

function buildExploreTopKpisHtml() {
  if (!planModel) return '';
  const s = planModel.summary;
  const redTh = getPlanningFloorMargin();
  const profCls = s.profitDelta > 1 ? 'pos' : s.profitDelta < -1 ? 'neg' : '';
  const mCls = s.marginDeltaPts > 0.05 ? 'pos' : s.marginDeltaPts < -0.05 ? 'neg' : '';
  const redCls = s.redRevDeltaPts < -0.05 ? 'pos' : s.redRevDeltaPts > 0.05 ? 'neg' : '';
  const pphSim = s.simProfitPerLaborHr != null ? fmtUsd(s.simProfitPerLaborHr, 0) + '/hr' : '—';
  const pphDiff = s.simProfitPerLaborHr != null && s.baseProfitPerLaborHr != null
    ? Math.round(s.simProfitPerLaborHr - s.baseProfitPerLaborHr)
    : 0;
  return `
    <div class="ex-kpi-pill">
      <span class="ex-kpi-lbl">Real Margin</span>
      <strong class="ex-kpi-val num ${mCls}">${fmtPct(s.blendedMargin, 1)}</strong>
      <small class="ex-kpi-sub num">${Math.abs(s.marginDeltaPts) >= 0.05 ? `${s.marginDeltaPts >= 0 ? '+' : ''}${s.marginDeltaPts.toFixed(1)} pt` : `Base ${fmtPct(s.baseMargin, 1)}`}</small>
    </div>
    <div class="ex-kpi-pill">
      <span class="ex-kpi-lbl">Gross Profit</span>
      <strong class="ex-kpi-val num ${profCls}">${fmtCompactUsd(s.profit, s.profit < 0)}</strong>
      <small class="ex-kpi-sub num">${Math.abs(s.profitDelta) >= 1 ? fmtSignedUsd(s.profitDelta, 0) : `Base ${fmtCompactUsd(s.baseProfit, s.baseProfit < 0)}`}</small>
    </div>
    <div class="ex-kpi-pill">
      <span class="ex-kpi-lbl">&lt;${redTh}% Red Rev</span>
      <strong class="ex-kpi-val num ${redCls}">${s.redRevPct.toFixed(1)}%</strong>
      <small class="ex-kpi-sub num">${s.redSkus} SKUs</small>
    </div>
    <div class="ex-kpi-pill">
      <span class="ex-kpi-lbl">Profit / Hr</span>
      <strong class="ex-kpi-val num ${pphDiff > 0 ? 'pos' : pphDiff < 0 ? 'neg' : ''}">${pphSim}</strong>
      <small class="ex-kpi-sub num">${Math.abs(s.laborHoursDelta) >= 0.5 ? `${s.laborHoursDelta < 0 ? '−' : '+'}${Math.abs(Math.round(s.laborHoursDelta)).toLocaleString('en-US')}h` : `${Math.round(s.baseLaborHours).toLocaleString('en-US')}h`}</small>
    </div>
  `;
}

function buildExploreControlsBarHtml() {
  const eVal = Number(forecastAssumptions.elasticity) || 0;
  const volDropPer10 = Math.round(eVal * 10);
  const redTh = getPlanningFloorMargin();
  const ceilM = getPlanningCeilingMargin();
  return `
    <div class="pl-lab-controls-bar ex-win-controls-bar">
      <div class="pl-lab-ctrl-group">
        <div class="pl-lab-ctrl-top">
          <span class="pl-wb-eyebrow">Assume That</span>
          <span class="pl-e-badge num" id="exElasticityVal">${volDropPer10 === 0 ? '0% drop' : `−${volDropPer10}% / +10%`}</span>
        </div>
        <input type="range" id="exElasticitySlider" class="pl-range-slider" min="0" max="2.5" step="0.1" value="${eVal.toFixed(1)}" aria-label="Explore Studio volume sensitivity slider" />
      </div>

      <div class="pl-lab-ctrl-group pl-lab-ctrl-dial">
        <div class="pl-lab-ctrl-top">
          <div class="pl-dial-modes pl-dial-modes-sm" role="tablist" aria-label="Explore Studio strategy dial mode">
            <button type="button" class="pl-mode-btn ${optState.mode === 'margin' ? 'active' : ''}" data-ex-dial-mode="margin">Margin</button>
            <button type="button" class="pl-mode-btn ${optState.mode === 'profit' ? 'active' : ''}" data-ex-dial-mode="profit">Profit</button>
            <button type="button" class="pl-mode-btn ${optState.mode === 'fairness' ? 'active' : ''}" data-ex-dial-mode="fairness">Fairness</button>
          </div>
          <span class="pl-dial-readout num" id="exDialVal">${formatStrategyDialReadout()}</span>
        </div>
        <input type="range" id="exDialSlider" class="pl-range-slider" min="0" max="100" step="1" value="${optState.dialPct}" aria-label="Explore Studio strategy dial slider" />
      </div>

      <div class="pl-lab-ctrl-bounds">
        <label class="pl-lab-bound-item">
          <span>Min</span>
          <span class="pwb-input-wrap has-suffix">
            <input type="number" id="exFloorInput" class="inline-input pl-gr-num" min="5" max="80" step="1" value="${redTh}" aria-label="Minimum margin percent" />
            <span class="pwb-affix pwb-affix-right">%</span>
          </span>
        </label>
        <div class="pl-lab-bound-item">
          <span>Max</span>
          <div class="pl-combo-ctrl">
            <button type="button" class="pl-combo-tog ${prefs.planningMaxMarginEnabled !== false ? 'on' : 'off'}" id="btnExToggleMaxMargin">
              ${prefs.planningMaxMarginEnabled === false ? 'OFF' : 'ON'}
            </button>
            <span class="pwb-input-wrap has-suffix" style="${prefs.planningMaxMarginEnabled === false ? 'opacity:0.45' : ''}">
              <input type="number" id="exCeilingInput" class="inline-input pl-gr-num" min="20" max="90" step="1" value="${ceilM}" ${prefs.planningMaxMarginEnabled === false ? 'disabled' : ''} aria-label="Maximum margin percent" />
              <span class="pwb-affix pwb-affix-right">%</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  `;
}

function buildExploreShelfHtml() {
  const ex = labExploreState;
  return `
    <div class="pg-shelf ex-win-shelf">
      <div class="pg-shelf-group">
        ${EXPLORE_PRESETS.map((pr) => `
          <button type="button" class="pg-preset-chip ${ex.presetId === pr.id ? 'active' : ''}" data-ex-preset="${pr.id}">${esc(pr.label)}</button>
        `).join('')}
      </div>
      <div class="pg-shelf-group">
        <label class="pg-ctrl-lbl">X <select class="pg-select" data-ex-enc="xMetric">${EXPLORE_METRIC_OPTIONS.map((m) => `<option value="${m}" ${ex.xMetric === m ? 'selected' : ''}>${esc(EXPLORE_METRIC_META[m].short)}</option>`).join('')}</select></label>
        <label class="pg-ctrl-lbl">Y <select class="pg-select" data-ex-enc="yMetric">${EXPLORE_METRIC_OPTIONS.map((m) => `<option value="${m}" ${ex.yMetric === m ? 'selected' : ''}>${esc(EXPLORE_METRIC_META[m].short)}</option>`).join('')}</select></label>
        <label class="pg-ctrl-lbl">Size <select class="pg-select" data-ex-enc="sizeMetric">${['revenue', 'cases', 'profit', 'laborHours', 'cost'].map((m) => `<option value="${m}" ${ex.sizeMetric === m ? 'selected' : ''}>${esc(EXPLORE_METRIC_META[m].short)}</option>`).join('')}</select></label>
        <label class="pg-ctrl-lbl">Color
          <select class="pg-select" data-ex-enc="colorBy">
            <option value="band" ${ex.colorBy === 'band' ? 'selected' : ''}>Margin Band</option>
            <option value="customer" ${ex.colorBy === 'customer' ? 'selected' : ''}>Top Customer</option>
            <option value="costBucket" ${ex.colorBy === 'costBucket' ? 'selected' : ''}>Cost Driver</option>
            <option value="abc" ${ex.colorBy === 'abc' ? 'selected' : ''}>ABC Class</option>
            <option value="sim" ${ex.colorBy === 'sim' ? 'selected' : ''}>Sim Delta</option>
          </select>
        </label>
        <button type="button" class="pg-preset-chip ${ex.xLog ? 'active' : ''}" data-ex-tog="xLog" title="Toggle logarithmic X scale">Log X</button>
        <button type="button" class="pg-preset-chip ${!ex.clampOutliers ? 'active' : ''}" data-ex-tog="clampOutliers" title="Toggle -50% outlier rail vs full axis range">${ex.clampOutliers ? 'Outlier Rail: ON' : 'Full Y Range'}</button>
        <button type="button" class="pg-preset-chip ${ex.brushMode === 'lasso' ? 'active' : ''}" data-ex-brush="${ex.brushMode === 'lasso' ? 'box' : 'lasso'}" title="Switch between 2D Box Brush and Freehand Lasso">Brush: ${ex.brushMode === 'lasso' ? 'Lasso' : 'Box'}</button>
        <button type="button" class="pg-preset-chip ${ex.showGhostVectors ? 'active' : ''}" data-ex-tog="showGhostVectors" title="Show baseline ghost bubbles &amp; migration arrows when planning changes">Ghost Sim</button>
        <button type="button" class="pg-preset-chip" id="btnExExportPng" title="Download crisp 2x HiDPI PNG chart snapshot">PNG</button>
      </div>
    </div>
  `;
}

function buildExploreQuickPillsHtml(allSkus, cohort, redTh) {
  const ex = labExploreState;
  const quickPills = [
    { id: 'under_floor', lbl: `Under ${redTh}% (${allSkus.filter((s) => s.simMargin < redTh).length})` },
    { id: 'losers', lbl: `Below Cost (${allSkus.filter((s) => s.simMargin < 0 || s.simProfit < -0.01).length})` },
    { id: 'high_vol_thin', lbl: 'High Vol + Thin' },
    { id: 'multi_gap', lbl: `Multi-Acct Gaps (${allSkus.filter((s) => s.hasPriceGap).length})` },
    { id: 'changed', lbl: `Planned (${allSkus.filter((s) => s.isSimulated).length})` },
  ];
  return `
    <span class="ex-quick-lbl">Select:</span>
    ${quickPills.map((qp) => `
      <button type="button" class="pg-preset-chip ${ex.quickCohort === qp.id ? 'active' : ''}" data-ex-qcohort="${qp.id}">${esc(qp.lbl)}</button>
    `).join('')}
    ${cohort.brushCount > 0 ? `
      <span class="pg-filter-chip">
        <span>Brushed (${cohort.brushCount})</span>
        <button type="button" id="btnExClearBrush" aria-label="Clear brushed selection">&times;</button>
      </span>
    ` : ''}
    ${cohort.isFiltered || ex.selectedFgId != null ? `
      <button type="button" class="btn-xs" id="btnExClearAllFilters">Clear Selection</button>
    ` : ''}
  `;
}

function measureExploreCanvasSize(mountEl) {
  const rect = mountEl?.getBoundingClientRect();
  const rawW = rect?.width || (window.innerWidth - 40);
  const rawH = rect?.height || Math.max(300, window.innerHeight - 280);
  return {
    w: Math.max(480, Math.floor(rawW - 12)),
    h: Math.max(220, Math.floor(rawH - 8)),
  };
}

function renderExploreCanvasIntoMount(allSkus, cohort, redTh, yelTh, maxCap) {
  const mountEl = document.getElementById('exCanvasMount');
  if (!mountEl) return null;
  const ex = labExploreState;
  const { w, h } = measureExploreCanvasSize(mountEl);
  lastExploreCanvasSize = { w, h };

  const renderRes = buildExploreScatterSvg({
    width: w,
    height: h,
    allSkus,
    matchedIds: cohort.matchedIds,
    selectedFgId: ex.selectedFgId,
    xMetric: ex.xMetric,
    yMetric: ex.yMetric,
    sizeMetric: ex.sizeMetric,
    colorBy: ex.colorBy,
    xLog: ex.xLog,
    yLog: ex.yLog,
    clampOutliers: ex.clampOutliers,
    showIsoCurves: ex.showIsoCurves,
    showGhostVectors: ex.showGhostVectors,
    showLabels: ex.showLabels,
    redThreshold: redTh,
    yellowThreshold: yelTh,
    maxMarginCap: maxCap,
  });
  lastExploreRenderMeta = { ...renderRes, brushMode: ex.brushMode, allSkus, cohort };
  mountEl.innerHTML = renderRes.svg;
  const legEl = document.getElementById('exLegendMount');
  if (legEl) {
    legEl.innerHTML = buildExploreLegendStripHtml(ex.colorBy, redTh, yelTh, renderRes.clampedCount);
  }
  attachExploreBrushController();
  return renderRes;
}

function resizeExploreCanvasOnly() {
  const modal = document.getElementById('exploreModal');
  const mountEl = document.getElementById('exCanvasMount');
  if (!modal || modal.hidden || !mountEl || !lastExploreRenderMeta?.allSkus) return;
  const { w, h } = measureExploreCanvasSize(mountEl);
  if (Math.abs(w - lastExploreCanvasSize.w) < 3 && Math.abs(h - lastExploreCanvasSize.h) < 3) return;
  const redTh = getPlanningFloorMargin();
  const yelTh = Math.max(state.settings.yellowThreshold || 45, redTh + 5);
  const maxCap = getActiveMaxMargin();
  renderExploreCanvasIntoMount(lastExploreRenderMeta.allSkus, lastExploreRenderMeta.cohort, redTh, yelTh, maxCap);
}

function ensureExploreResizeObserver() {
  if (typeof ResizeObserver === 'undefined') return;
  const mountEl = document.getElementById('exCanvasMount');
  if (!mountEl) return;
  if (exploreResizeObserver) exploreResizeObserver.disconnect();
  exploreResizeObserver = new ResizeObserver(() => {
    if (exploreResizeRaf) cancelAnimationFrame(exploreResizeRaf);
    exploreResizeRaf = requestAnimationFrame(() => {
      exploreResizeRaf = 0;
      resizeExploreCanvasOnly();
    });
  });
  exploreResizeObserver.observe(mountEl);
}

function refreshExploreModalLive({ keepSliders = false } = {}) {
  const modal = document.getElementById('exploreModal');
  if (!modal || modal.hidden || !planModel) return;
  if (!document.getElementById('exCanvasMount')) {
    renderExploreModal();
    return;
  }

  renderSimBanner();
  const subEl = document.getElementById('exploreModalSub');
  if (subEl) subEl.textContent = buildModalSubtitleText();
  const kpiEl = document.getElementById('exploreModalKpis');
  if (kpiEl) kpiEl.innerHTML = buildExploreTopKpisHtml();

  if (!keepSliders) {
    const ctrlEl = document.getElementById('exControlsMount');
    if (ctrlEl) ctrlEl.innerHTML = buildExploreControlsBarHtml();
  }

  const shelfEl = document.getElementById('exShelfMount');
  if (shelfEl) shelfEl.innerHTML = buildExploreShelfHtml();

  const searchInp = document.getElementById('exSearchInput');
  if (searchInp && document.activeElement !== searchInp && searchInp.value !== labExploreState.search) {
    searchInp.value = labExploreState.search;
  }

  const ex = labExploreState;
  const redTh = getPlanningFloorMargin();
  const yelTh = Math.max(state.settings.yellowThreshold || 45, redTh + 5);
  const maxCap = getActiveMaxMargin();
  const hiddenAcctIds = prefs.editUnlocked ? [] : [...getAdminOnlyAccountSet()];

  const allSkus = buildExploreSkus(model, planModel, dispersionModel, {
    simEnabled,
    floorMargin: redTh,
    yellowMargin: yelTh,
    hiddenAccountIds: hiddenAcctIds,
  });
  lastExploreSkusById = new Map(allSkus.map((s) => [s.fgId, s]));
  if (ex.selectedFgId != null && !lastExploreSkusById.has(ex.selectedFgId)) {
    ex.selectedFgId = null;
  }
  const cohort = computeExploreFilteredCohort(allSkus, redTh);

  const qpEl = document.getElementById('exQuickPillsMount');
  if (qpEl) qpEl.innerHTML = buildExploreQuickPillsHtml(allSkus, cohort, redTh);

  // Update dock first so #exCanvasMount flex height settles to exact remaining height before measuring!
  const dockEl = document.getElementById('exDockMount');
  if (dockEl) dockEl.innerHTML = buildExplorePlanningDockHtml(allSkus, cohort, redTh);

  renderExploreCanvasIntoMount(allSkus, cohort, redTh, yelTh, maxCap);
}

function renderExploreModal() {
  const bodyEl = document.getElementById('exploreModalBody');
  if (!bodyEl || !planModel) return;
  bodyEl.innerHTML = `
    <div id="exControlsMount"></div>
    <div class="pg-pane-card ex-studio-card">
      <div id="exShelfMount"></div>
      <div class="ex-filter-bar">
        <div class="ex-filter-left">
          <div class="search-wrap ex-search-wrap">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
            <input type="search" id="exSearchInput" class="search-input compact" placeholder="Filter SKU or ingredient…" value="${esc(labExploreState.search)}" autocomplete="off" />
          </div>
          <div class="ex-quick-pills-wrap" id="exQuickPillsMount"></div>
        </div>
      </div>
      <div class="pg-canvas-mount ex-canvas-mount" id="exCanvasMount"></div>
      <div id="exLegendMount"></div>
      <div id="exDockMount"></div>
    </div>
  `;
  refreshExploreModalLive();
  ensureExploreResizeObserver();
}

function openExploreModal() {
  const modal = document.getElementById('exploreModal');
  if (!modal) return;
  modal.hidden = false;
  renderExploreModal();
}

function attachExploreBrushController() {
  const mount = document.getElementById('exCanvasMount');
  const svg = mount?.querySelector('svg.ex-scatter-svg');
  const hit = svg?.querySelector('.ex-brush-hit');
  const overlay = svg?.querySelector('.ex-brush-overlay');
  if (!svg || !hit || !overlay) return;

  const svgPt = (clientX, clientY) => {
    const rect = svg.getBoundingClientRect();
    const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const vw = vb[2] || rect.width || 1;
    const vh = vb[3] || rect.height || 1;
    return [
      ((clientX - rect.left) / Math.max(1, rect.width)) * vw,
      ((clientY - rect.top) / Math.max(1, rect.height)) * vh,
    ];
  };

  hit.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !lastExploreRenderMeta) return;
    e.preventDefault();
    hit.setPointerCapture(e.pointerId);
    const start = svgPt(e.clientX, e.clientY);
    const isLasso = lastExploreRenderMeta.brushMode === 'lasso';
    const lassoPts = [start];
    let moved = false;

    const onMove = (ev) => {
      const cur = svgPt(ev.clientX, ev.clientY);
      if (Math.hypot(cur[0] - start[0], cur[1] - start[1]) > 4) moved = true;
      if (!moved) return;
      if (isLasso) {
        lassoPts.push(cur);
        const d = lassoPts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ') + ' Z';
        overlay.innerHTML = `<path d="${d}" fill="rgba(39,68,184,0.12)" stroke="#2744b8" stroke-width="1.8" stroke-dasharray="4 3" />`;
      } else {
        const rx = Math.min(start[0], cur[0]);
        const ry = Math.min(start[1], cur[1]);
        const rw = Math.abs(cur[0] - start[0]);
        const rh = Math.abs(cur[1] - start[1]);
        overlay.innerHTML = `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" rx="3" fill="rgba(39,68,184,0.12)" stroke="#2744b8" stroke-width="1.8" stroke-dasharray="4 3" />`;
      }
    };

    const onUp = (ev) => {
      hit.removeEventListener('pointermove', onMove);
      hit.removeEventListener('pointerup', onUp);
      hit.removeEventListener('pointercancel', onUp);
      overlay.innerHTML = '';

      if (!moved) {
        if (labExploreState.brushedFgIds || labExploreState.selectedFgId != null) {
          labExploreState.brushedFgIds = null;
          labExploreState.selectedFgId = null;
          refreshExploreModalLive({ keepSliders: true });
        }
        return;
      }

      const end = svgPt(ev.clientX, ev.clientY);
      const pts = lastExploreRenderMeta?.pointPositions || [];
      const hits = [];
      if (isLasso && lassoPts.length >= 3) {
        for (const pt of pts) {
          if (explorePointInPolygon(pt.cx, pt.cy, lassoPts)) hits.push(pt.fgId);
        }
      } else {
        const xMin = Math.min(start[0], end[0]);
        const xMax = Math.max(start[0], end[0]);
        const yMin = Math.min(start[1], end[1]);
        const yMax = Math.max(start[1], end[1]);
        for (const pt of pts) {
          if (pt.cx >= xMin && pt.cx <= xMax && pt.cy >= yMin && pt.cy <= yMax) hits.push(pt.fgId);
        }
      }

      if (ev.shiftKey && Array.isArray(labExploreState.brushedFgIds)) {
        labExploreState.brushedFgIds = [...new Set([...labExploreState.brushedFgIds, ...hits])];
      } else {
        labExploreState.brushedFgIds = hits.length ? hits : null;
      }
      labExploreState.selectedFgId = hits.length === 1 ? hits[0] : null;
      refreshExploreModalLive({ keepSliders: true });
    };

    hit.addEventListener('pointermove', onMove);
    hit.addEventListener('pointerup', onUp);
    hit.addEventListener('pointercancel', onUp);
  });
}

function applyExploreCohortAction(action) {
  const cohortSkus = lastExploreRenderMeta?.cohort?.matchedSkus || [];
  if (!cohortSkus.length) return;
  const redTh = getPlanningFloorMargin();
  const maxCap = getActiveMaxMargin();
  const maxHike = Number(forecastAssumptions.maxHikePct) || 0;
  const globalE = Number(forecastAssumptions.elasticity) || 0;

  if (action === 'send_checked') {
    planningSelectedIds = new Set(cohortSkus.map((s) => s.fgId));
    let draft = customRules.find((r) => !r.applied);
    if (!draft) {
      draft = makeDraftCustomRule(redTh);
      customRules.push(draft);
    }
    draft.target = 'selected';
    const exModal = document.getElementById('exploreModal');
    if (exModal) exModal.hidden = true;
    renderPlanningStudio();
    renderPlanningTable();
    syncViewportHeights();
    toast(`Checked ${cohortSkus.length} brushed SKUs in Planning Table & Targeted Rules!`, 'green');
    return;
  }

  let touched = 0;
  for (const s of cohortSkus) {
    const id = s.fgId;
    excludedRuleFgIds.delete(id);
    pausedSimFgIds.delete(id);

    if (action === 'reset_cohort') {
      if (s.isSimulated || whatIfPriceDeltas[id] != null || forecastAssumptions.itemOverrides[id] != null) {
        delete whatIfPriceDeltas[id];
        delete manualPriceDeltas[id];
        delete forecastAssumptions.itemOverrides[id];
        delete manualItemOverrides[id];
        delete playbookBaseDeltas[id];
        delete playbookBaseOverrides[id];
        if (customRules.some((r) => r.applied && r.enabled)) excludedRuleFgIds.add(id);
        touched++;
      }
      continue;
    }

    if (action === 'stop_losers') {
      if (s.simMargin < 0 || s.simProfit < -0.01) {
        const nextOv = { ...(forecastAssumptions.itemOverrides[id] || {}), mode: 'drop' };
        forecastAssumptions.itemOverrides[id] = nextOv;
        manualItemOverrides[id] = structuredClone(nextOv);
        touched++;
      }
      continue;
    }

    if (action === 'sens_sticky' || action === 'sens_hold') {
      const cur = { ...(forecastAssumptions.itemOverrides[id] || {}) };
      if (cur.mode === 'drop') continue;
      if (action === 'sens_hold') {
        cur.mode = 'keep';
        delete cur.elasticity;
      } else {
        delete cur.mode;
        cur.elasticity = 0.3;
      }
      forecastAssumptions.itemOverrides[id] = cur;
      manualItemOverrides[id] = structuredClone(cur);
      touched++;
      continue;
    }

    let nextPrice = null;
    if (action === 'lift_floor') {
      if (s.simMargin < redTh && s.simCost > 0) {
        const fp = minPriceForMargin(s.simCost, redTh);
        if (fp != null && fp > s.simPrice + 0.004) {
          nextPrice = maxHike > 0 ? capUpperPrice(s.basePrice, fp, s.simCost, { maxHikePct: maxHike, maxMarginPct: 0 }) : fp;
        }
      }
    } else if (action === 'opt_profit') {
      const effE = s.planRow?.effectiveElasticity ?? globalE;
      const pStar = computeOptimalPriceForItem(s.basePrice, s.simCost, effE, {
        maxHikePct: maxHike || null,
        maxMarginPct: maxCap || null,
        allowCut: false,
      });
      if (pStar != null && Math.abs(pStar - s.simPrice) >= 0.02) nextPrice = pStar;
    } else if (action === 'add_1') {
      nextPrice = roundTo(s.simPrice + 1, 2);
    } else if (action === 'pct_3') {
      nextPrice = roundTo(s.simPrice * 1.03, 2);
    } else if (action === 'pct_5') {
      nextPrice = roundTo(s.simPrice * 1.05, 2);
    } else if (action === 'pct_neg3') {
      nextPrice = Math.max(0, roundTo(s.simPrice * 0.97, 2));
    }

    if (nextPrice != null && Number.isFinite(nextPrice)) {
      const delta = roundTo(nextPrice - s.basePrice, 2);
      if (Math.abs(delta) < 0.005) {
        delete whatIfPriceDeltas[id];
        delete manualPriceDeltas[id];
      } else {
        whatIfPriceDeltas[id] = delta;
        manualPriceDeltas[id] = delta;
      }
      if (forecastAssumptions.itemOverrides[id]?.mode === 'drop') {
        delete forecastAssumptions.itemOverrides[id].mode;
        if (!Object.keys(forecastAssumptions.itemOverrides[id]).length) delete forecastAssumptions.itemOverrides[id];
      }
      touched++;
    }
  }

  if (touched === 0) {
    toast('No items in this selection needed adjustment.');
    return;
  }
  simEnabled = true;
  recompute();
  renderAll();
  toast(`Updated ${touched} ${touched === 1 ? 'SKU' : 'SKUs'} in selection!`, 'green');
}

function buildPlanningAnalysisPaneHtml(activeTab = 'stress') {
  if (!planModel) return '';
  const s = planModel.summary;
  const redTh = getPlanningFloorMargin();
  const eVal = Number(forecastAssumptions.elasticity) || 0;
  const volDropPer10 = Math.round(eVal * 10);
  const savedList = Array.isArray(prefs.savedScenarios) ? prefs.savedScenarios : [];

  if (activeTab === 'stress') {
    const ingPct = Number(labShockState.ingPkgPct) || 0;
    const wageDelta = Number(labShockState.wageDeltaHr) || 0;
    const hasShock = Math.abs(ingPct) >= 0.1 || Math.abs(wageDelta) >= 0.05;
    const isMarginGoal = labShockState.goalMode !== 'profit_lift';

    return `
      <div class="pl-shock-grid" id="plShockSlidersCard">
        <div class="pl-shock-box">
          <div class="pl-wb-box-head">
            <span class="pl-wb-eyebrow">Cost Inflation &amp; Wage Shocks${helpDotHtml('plLabShocks')}</span>
            ${hasShock ? `<button type="button" class="btn-xs" id="btnClearLabShocks">Clear Shocks</button>` : '<span class="muted" style="font-size:11px;font-weight:600">Live multi-level BOM rollup</span>'}
          </div>
          <div class="pl-shock-sliders">
            <div class="pl-shock-row">
              <span class="pl-shock-lbl">Ingredients &amp; Pkg</span>
              <input type="range" id="modalIngShockSlider" class="pl-range-slider" min="-15" max="25" step="1" value="${ingPct}" aria-label="Ingredient and packaging cost inflation percent" />
              <span class="pl-shock-val num" id="modalIngShockVal">${ingPct === 0 ? '0% (Baseline)' : `${ingPct > 0 ? '+' : '−'}${Math.abs(ingPct)}%`}</span>
            </div>
            <div class="pl-shock-row">
              <span class="pl-shock-lbl">Crew Wage Rate</span>
              <input type="range" id="modalWageShockSlider" class="pl-range-slider" min="-2" max="6" step="0.5" value="${wageDelta}" aria-label="Bakery and packaging labor hourly rate delta" />
              <span class="pl-shock-val num" id="modalWageShockVal">${Math.abs(wageDelta) < 0.02 ? '$0.00/hr' : `${wageDelta > 0 ? '+' : '−'}$${Math.abs(wageDelta).toFixed(2)}/hr`}</span>
            </div>
          </div>
        </div>

        <div class="pl-shock-box">
          <div class="pl-wb-box-head">
            <span class="pl-wb-eyebrow">Goal-Seek Price Solver</span>
            <span class="muted" style="font-size:11px;font-weight:600">Fixes red items first</span>
          </div>
          <div class="pl-goalseek-row">
            <select id="modalGoalModeSelect" class="select-sm" aria-label="Goal seek target metric">
              <option value="margin" ${isMarginGoal ? 'selected' : ''}>Target Real Margin %</option>
              <option value="profit_lift" ${!isMarginGoal ? 'selected' : ''}>Target Profit Lift (+$)</option>
            </select>
            ${isMarginGoal ? `
              <div class="pwb-input-wrap has-suffix">
                <input type="number" id="modalGoalValueInput" class="inline-input pl-rule-num" min="15" max="75" step="0.5" value="${labShockState.goalMarginPct}" aria-label="Target blended margin percent" />
                <span class="pwb-affix pwb-affix-right">%</span>
              </div>
            ` : `
              <div class="pwb-input-wrap has-prefix" style="width:104px">
                <span class="pwb-affix pwb-affix-left">$</span>
                <input type="number" id="modalGoalValueInput" class="inline-input" style="width:104px;padding:3px 7px 3px 18px;font-size:12px" min="1000" step="5000" value="${labShockState.goalProfitLift}" aria-label="Target gross profit lift dollars" />
              </div>
            `}
            <button type="button" class="btn-sm btn-primary" id="btnRunLabGoalSeek">Solve Plan</button>
            ${hasShock ? `<button type="button" class="btn-sm btn-outline" id="btnLabRestoreBaseProfit" title="Solve minimum price lift needed to hold original baseline profit">Break Even</button>` : ''}
          </div>
          <div class="pl-goalseek-presets">
            <span class="muted" style="font-size:11px;font-weight:700">Quick Goals:</span>
            <button type="button" class="pl-snap-btn" data-quick-goal="margin:${Math.max(redTh, Math.round((s.baseMargin || 40) + 2))}">+2 pt Margin</button>
            <button type="button" class="pl-snap-btn" data-quick-goal="margin:45">45% Margin</button>
            <button type="button" class="pl-snap-btn" data-quick-goal="profit:25000">+$25k Profit</button>
            <button type="button" class="pl-snap-btn" data-quick-goal="profit:50000">+$50k Profit</button>
          </div>
        </div>
      </div>

      <div id="plStressDynamicMount">
        ${buildStressDynamicResultsHtml()}
      </div>
    `;
  }

  if (activeTab === 'spread') {
    const bs = planModel.baseSpread;
    const ss = planModel.simSpread;
    return `
      <div class="pl-spread-kpis">
        <div class="stat-mini">
          <span>10th–90th Margin Spread</span>
          <strong>${ss.p10 != null ? `${ss.p10}%–${ss.p90}%` : '—'}</strong>
          <small class="pl-spread-was">Now: ${bs.p10 != null ? `${bs.p10}%–${bs.p90}%` : '—'}</small>
        </div>
        <div class="stat-mini">
          <span>Spread Width (Tighter = Fairer)</span>
          <strong>${ss.p10_90Width != null ? `${ss.p10_90Width} pts` : '—'}</strong>
          <small class="pl-spread-was">Now: ${bs.p10_90Width != null ? `${bs.p10_90Width} pts` : '—'}</small>
        </div>
        <div class="stat-mini">
          <span>Median SKU Margin</span>
          <strong>${ss.p50 != null ? `${ss.p50}%` : '—'}</strong>
          <small class="pl-spread-was">Now: ${bs.p50 != null ? `${bs.p50}%` : '—'}</small>
        </div>
        <div class="stat-mini">
          <span>Full Range (Min–Max)</span>
          <strong>${ss.min != null ? `${ss.min}%–${ss.max}%` : '—'}</strong>
          <small class="pl-spread-was">Now: ${bs.min != null ? `${bs.min}%–${bs.max}%` : '—'}</small>
        </div>
      </div>

      <div class="section-head" style="margin-top:12px">
        <div>
          <h3 style="margin:0">Before (Gray) vs. Planned (Color) Margin Distribution</h3>
          <span class="muted" style="font-size:11.5px;font-weight:600">Drag the Strategy Dial above to watch revenue and SKUs shift across margin bands live</span>
        </div>
        <div class="filter-pills">
          <button type="button" class="fpill ${planningHistMetric === 'rev' ? 'active' : ''}" data-pl-hist="rev">% of Revenue</button>
          <button type="button" class="fpill ${planningHistMetric === 'skus' ? 'active' : ''}" data-pl-hist="skus">SKU Count</button>
        </div>
      </div>
      <div class="card-box">
        ${buildMarginHistogramSvg(planModel.histogram, planningHistMetric)}
      </div>
    `;
  }

  if (activeTab === 'customers') {
    const custs = planModel.customerImpacts || [];
    return custs.length ? `
      <div class="section-head" style="margin-bottom:8px">
        <p class="muted" style="margin:0;font-size:12px;font-weight:600">
          Test targeted customer account adjustments right here, or click <strong>Focus &#8599;</strong> to edit an account&rsquo;s individual products.
        </p>
      </div>
      <div class="table-card">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Customer Account</th>
                <th class="ctr">SKUs Changed</th>
                <th class="ctr">Avg Price &Delta;</th>
                <th class="ctr">Revenue (Now &rarr; Plan)</th>
                <th class="ctr">Profit &Delta;</th>
                <th class="ctr">Real Margin</th>
                <th class="ctr">Test Actions</th>
              </tr>
            </thead>
            <tbody>
              ${custs.map((c) => {
                const pDelta = Math.abs(c.profitDelta) < 0.5 ? 0 : c.profitDelta;
                const pColor = pDelta > 0 ? 'var(--green)' : pDelta < 0 ? 'var(--red)' : 'var(--fg-muted)';
                return `
                <tr class="${c.changedSkus > 0 ? 'row-sim-affected' : ''}">
                  <td>
                    <span class="acct-badge">
                      <span class="acct-dot" style="background:${esc(c.accountColor)}"></span>
                      ${esc(c.accountName)}
                    </span>
                  </td>
                  <td class="ctr num"><strong>${c.changedSkus}</strong> / ${c.totalSkus}</td>
                  <td class="ctr num"><strong style="color:${c.avgPriceChangePct > 0.1 ? 'var(--amber)' : c.avgPriceChangePct < -0.1 ? 'var(--cyan)' : 'var(--fg-muted)'}">${c.avgPriceChangePct >= 0 ? '+' : ''}${c.avgPriceChangePct.toFixed(1)}%</strong></td>
                  <td class="ctr num">${fmtCompactUsd(c.baseRevenue)} &rarr; <strong>${fmtCompactUsd(c.simRevenue)}</strong></td>
                  <td class="ctr num"><strong style="color:${pColor}">${pDelta === 0 ? '$0' : fmtSignedUsd(pDelta, 0)}</strong></td>
                  <td class="ctr num">${fmtPct(c.baseMargin, 1)} &rarr; <strong>${fmtPct(c.simMargin, 1)}</strong></td>
                  <td class="ctr">
                    <div style="display:inline-flex;align-items:center;gap:4px">
                      <button type="button" class="btn-xs" data-lab-acct-floor="${esc(c.accountId)}" title="Add a rule lifting ${esc(c.accountName)} items under ${redTh}% to ${redTh}%">&rarr;${redTh}%</button>
                      <button type="button" class="btn-xs" data-lab-focus-acct="${esc(c.accountId)}" title="Filter workbench to ${esc(c.accountName)}">Focus &#8599;</button>
                    </div>
                  </td>
                </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : '<p class="muted">Customer breakdown requires synced sales orders.</p>';
  }

  // Tab 4: Compare & Save Plans
  const defaultSaveName = activePlaybookLabel
    ? `${activePlaybookLabel.slice(0, 26)} (e=${eVal.toFixed(1)})`
    : `Plan ${savedList.length + 1} (${volDropPer10 === 0 ? '0% drop' : `-${volDropPer10}%/+10%`})`;

  const evalRows = [
    {
      id: '__base',
      name: 'Baseline (Current Wherefour)',
      elasticity: 0,
      summary: computeForecastPlan(state.catalog, model, profitsModel, {
        settings: state.settings,
        floorMargin: getPlanningFloorMargin(),
        assumptions: { elasticity: 0, applyToCuts: false, maxHikePct: 0, itemOverrides: {} },
        whatIfPriceDeltas: {},
        whatIfProductSims: {},
        simEnabled: false,
      }).summary,
    },
    {
      id: '__current',
      name: activePlaybookLabel ? `Working: ${activePlaybookLabel}` : 'Current Working Plan',
      elasticity: forecastAssumptions.elasticity,
      summary: planModel.summary,
      isCurrent: true,
    },
    ...savedList.map((sc) => {
      const scModel = computeModel(state.catalog, {
        whatIfCosts: sc.whatIfCosts || {},
        whatIfPriceDeltas: sc.priceDeltas || {},
        accounts: state.accounts,
        accountPrices: state.accountPrices,
        accountCatalogs: state.accountCatalogs,
        ignoredIds: state.ignoredIds,
        settings: state.settings,
      });
      const evalE = compareUseLiveElasticity ? forecastAssumptions.elasticity : (sc.elasticity ?? 0.5);
      const scAssump = {
        elasticity: evalE,
        applyToCuts: compareUseLiveElasticity ? Boolean(forecastAssumptions.applyToCuts) : Boolean(sc.applyToCuts),
        maxHikePct: sc.maxHikePct ?? 0,
        itemOverrides: sc.itemOverrides || {},
      };
      const scProfits = computeProfitsModel(state.catalog, scModel, state.salesOrders || [], {
        period: prefs.profitPeriod || '12m',
        includeOpen: Boolean(prefs.profitIncludeOpen),
        accountView: prefs.accountView || 'all',
        hiddenAccountIds: prefs.editUnlocked ? [] : [...getAdminOnlyAccountSet()],
        whatIfPriceDeltas: sc.priceDeltas || {},
        forecastAssumptions: scAssump,
        settings: state.settings,
      });
      const scPlan = computeForecastPlan(state.catalog, scModel, scProfits, {
        settings: state.settings,
        floorMargin: getPlanningFloorMargin(),
        assumptions: scAssump,
        whatIfPriceDeltas: sc.priceDeltas || {},
        pausedFgIds: sc.pausedFgIds || [],
        simEnabled: true,
        ceilingMargin: getPlanningCeilingMargin(),
      });
      return { id: sc.id, name: sc.name, elasticity: evalE, summary: scPlan.summary, canLoad: true };
    }),
  ];

  return `
    <div class="pl-compare-toolbar">
      <div class="pl-save-form">
        <input type="text" id="modalScenarioNameInput" class="search-input compact pl-save-input" placeholder="Snapshot name…" value="${esc(defaultSaveName)}" />
        <button type="button" class="btn-sm btn-primary" id="btnModalSaveScenario">+ Save Snapshot</button>
      </div>
      ${savedList.length > 0 ? `
        <button type="button" class="btn-opt-tog ${compareUseLiveElasticity ? 'on' : ''}" id="btnToggleCompareLiveE" title="ON: evaluate every saved plan under the live Assume That slider above so you can stress-test all plans together">
          Stress All at ${volDropPer10 === 0 ? '0% Hold' : `−${volDropPer10}%/+10%`}: ${compareUseLiveElasticity ? 'ON' : 'OFF'}
        </button>
      ` : ''}
    </div>

    <div class="table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Scenario</th>
              <th class="ctr">Assume</th>
              <th class="ctr">Real Margin</th>
              <th class="ctr">Gross Profit (&Delta;)</th>
              <th class="ctr">Revenue</th>
              <th class="ctr">Red Rev %</th>
              <th class="ctr">Profit / Hr</th>
              <th class="ctr">Actions</th>
            </tr>
          </thead>
          <tbody>
            ${evalRows.map((row) => {
              const rs = row.summary;
              return `
                <tr class="${row.isCurrent ? 'row-sim-affected' : ''}">
                  <td>
                    <strong>${esc(row.name)}</strong>
                    <span class="sub-val">${rs.changedSkuCount} changed${rs.droppedSkus ? ` · ${rs.droppedSkus} stopped` : ''}</span>
                  </td>
                  <td class="ctr num">${row.id === '__base' ? '—' : `−${Math.round(row.elasticity * 10)}%/+10%`}</td>
                  <td class="ctr num"><strong>${fmtPct(rs.blendedMargin, 1)}</strong></td>
                  <td class="ctr num">
                    <strong>${fmtCompactUsd(rs.profit, rs.profit < 0)}</strong>
                    ${row.id !== '__base' ? `<span class="sub-val ${rs.profitDelta >= 0 ? 'down' : 'up'}">${fmtSignedUsd(rs.profitDelta, 0)}</span>` : ''}
                  </td>
                  <td class="ctr num">${fmtCompactUsd(rs.revenue)}</td>
                  <td class="ctr num">${rs.redRevPct.toFixed(1)}%</td>
                  <td class="ctr num">${rs.simProfitPerLaborHr != null ? fmtUsd(rs.simProfitPerLaborHr, 0) + '/hr' : '—'}</td>
                  <td class="ctr">
                    ${row.canLoad ? `
                      <div style="display:inline-flex;align-items:center;gap:4px">
                        <button type="button" class="btn-xs" data-load-scenario="${esc(row.id)}">Load</button>
                        <button type="button" class="btn-lstep pl-reset-one" data-modal-del-scenario="${esc(row.id)}" title="Delete saved snapshot">&times;</button>
                      </div>
                    ` : '<span class="muted">—</span>'}
                  </td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function refreshPlanningModalLive({ keepShockSliders = false } = {}) {
  const subEl = document.getElementById('planningModalSub');
  if (subEl) subEl.textContent = buildModalSubtitleText();
  const sbEl = document.getElementById('plModalScoreboard');
  if (sbEl) sbEl.innerHTML = buildModalScoreboardHtml();

  if (planningModalTab === 'stress' && keepShockSliders) {
    const dynEl = document.getElementById('plStressDynamicMount');
    if (dynEl) dynEl.innerHTML = buildStressDynamicResultsHtml();
    return;
  }

  const paneEl = document.getElementById('plModalPaneMount');
  if (paneEl) paneEl.innerHTML = buildPlanningAnalysisPaneHtml(planningModalTab);
}

function renderPlanningModal() {
  const bodyEl = document.getElementById('planningModalBody');
  const subEl = document.getElementById('planningModalSub');
  if (!bodyEl || !planModel) return;
  if (planningModalTab === 'frontier' || planningModalTab === 'explore') planningModalTab = 'stress';

  if (subEl) {
    subEl.textContent = buildModalSubtitleText();
  }
  renderSimBanner();

  bodyEl.innerHTML = `
    <div id="plModalScoreboard">${buildModalScoreboardHtml()}</div>
    <div id="plModalControls">${buildModalLabControlsHtml()}</div>
    <div id="plModalTabsMount">${buildModalTabsHtml()}</div>
    <div id="plModalPaneMount">${buildPlanningAnalysisPaneHtml(planningModalTab)}</div>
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
          <span>&lt;${state.settings.redThreshold}%: <strong>${s.kpis?.lowCount ?? '—'}</strong></span>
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
  const id = Number(fgId);
  const dispTiers = dispersionModel?.byFgId?.get(id)?.tiers || null;
  if (!simEnabled) {
    return {
      batchYield: null,
      bakeryHrsBatch: null,
      pkgHrsBatch: null,
      lineOverrides: {},
      simCases: null,
      priceDelta: 0,
      accountPriceDeltas: {},
      dispersionTiers: dispTiers,
    };
  }
  const ps = whatIfProductSims[id] || {};
  return {
    batchYield: ps.batchYield ?? null,
    bakeryHrsBatch: ps.bakeryHrsBatch ?? null,
    pkgHrsBatch: ps.pkgHrsBatch ?? null,
    lineOverrides: ps.lineOverrides || {},
    simCases: ps.simCases ?? null,
    priceDelta: Number(whatIfPriceDeltas[id]) || 0,
    accountPriceDeltas: whatIfAccountPriceDeltas[id] || {},
    dispersionTiers: dispTiers,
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
  if (sb.priceOverridden && Math.abs(sb.priceDelta) >= 0.005) changes.push(`- Uniform price adjustment: ${fmtSignedUsd(sb.priceDelta)} / ${f.uom}`);
  if (sb.hasAnyAccountPriceOverride) {
    for (const ae of sb.accountEntries || []) {
      if (Math.abs(ae.accountPriceDelta || 0) >= 0.005) {
        changes.push(`- Account [${ae.accountName}]: ${fmtUsd(ae.price)} -> ${fmtUsd(ae.simPrice)} (${fmtSignedUsd(ae.totalPriceDelta)}/cs · ${fmtPct(ae.simMargin, 1)} margin)`);
      }
    }
  }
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

function openDrawer(fgId, highlightAccountId = null) {
  hideCostPopover();
  hideDispTooltip();
  openDrawerFgId = Number(fgId);
  drawerHighlightAccountId = highlightAccountId || null;
  drawerExpandedNodes = new Set();
  renderDrawer(openDrawerFgId);
  document.getElementById('drawerBackdrop').hidden = false;
  const drawer = document.getElementById('inspectorDrawer');
  drawer.classList.add('open');
  drawer.setAttribute('aria-hidden', 'false');
}

function closeDrawer() {
  openDrawerFgId = null;
  drawerHighlightAccountId = null;
  hideMetricTip();
  hideDispTooltip();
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
  if (!document.getElementById('planningModal')?.hidden) {
    refreshPlanningModalLive();
  }
  if (!document.getElementById('exploreModal')?.hidden) {
    refreshExploreModalLive();
  }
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
    hasSavedAccountPriceSims() ||
    Object.keys(whatIfProductSims).length > 0;
  const dispItem = dispersionModel?.byFgId?.get(f.id) || null;
  const redTh = state.settings.redThreshold;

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

      ${dispItem?.isMultiAccount ? `
        <div class="drawer-ma-callout ${dispItem.hasBelowFloor ? 'ma-callout-red' : dispItem.hasPriceGap ? 'ma-callout-amber' : 'ma-callout-even'}">
          <div class="drawer-ma-head">
            <span class="drawer-ma-title">
              Multi-Account Product &middot; ${dispItem.tierCount} Accounts
              ${dispItem.hasPriceGap
                ? `<span class="ma-badge ${dispItem.hasBelowFloor ? 'ma-red' : 'ma-amber'}">Δ ${fmtUsd(dispItem.spreadUsd)} / ${dispItem.spreadPts.toFixed(1)} pt</span>`
                : `<span class="ma-badge ma-even">Aligned (Δ $0.00)</span>`}
            </span>
          </div>
          <div class="drawer-ma-desc">
            ${dispItem.hasPriceGap
              ? `<strong>${esc(dispItem.lowestTier.accountName)}</strong> is at <strong>${fmtUsd(dispItem.lowestTier.simPrice)}</strong> (${fmtPct(dispItem.lowestTier.simMargin, 1)}) vs <strong>${esc(dispItem.highestTier.accountName)}</strong> at <strong>${fmtUsd(dispItem.highestTier.simPrice)}</strong> (${fmtPct(dispItem.highestTier.simMargin, 1)}) on the exact same ${fmtUsd(dispItem.simCost)} BOM cost.${dispItem.alignToHighestProfitLift >= 1 ? ` Aligning lower accounts adds <strong>+${fmtCompactUsd(dispItem.alignToHighestProfitLift)}</strong> profit in this window.` : ''}`
              : `All ${dispItem.tierCount} accounts are currently priced evenly at <strong>${fmtUsd(dispItem.maxPrice)}</strong> (${fmtPct(dispItem.maxMargin, 1)} margin).`}
          </div>
          ${buildMiniDispersionBarSvg(dispItem, state.settings)}
          <div class="drawer-ma-actions">
            ${dispItem.hasPriceGap ? `<button type="button" class="btn-xs disp-fix-btn" data-disp-fix-one="${f.id}:align_highest" title="Test raising lower-priced accounts to match ${esc(dispItem.highestTier.accountName)} (${fmtUsd(dispItem.maxPrice)})">Align All &rarr; ${fmtUsd(dispItem.maxPrice)}</button>` : ''}
            ${dispItem.hasBelowFloor && dispItem.floorPrice ? `<button type="button" class="btn-xs disp-fix-btn disp-fix-red" data-disp-fix-one="${f.id}:lift_floor" title="Test lifting under-${redTh}% accounts to ${fmtUsd(dispItem.floorPrice)}">Lift Under ${redTh}%</button>` : ''}
            ${dispItem.hasPriceGap ? `<button type="button" class="btn-xs" data-disp-copy-one="${f.id}" title="Copy exact Wherefour Price Tier / Item Price update checklist for this product">Copy Price Fix</button>` : ''}
          </div>
        </div>
      ` : ''}

      <table class="data-table drawer-acct-table">
        <thead>
          <tr>
            <th>Account</th>
            <th class="ctr">Price (Sim)</th>
            <th class="ctr">Profit</th>
            <th class="ctr">Margin</th>
          </tr>
        </thead>
        <tbody>
          ${sb.accountEntries.filter((ae) => isAccountVisibleInCurrentMode(ae.accountId)).map((ae) => {
            const pChanged = Math.abs(ae.totalPriceDelta || 0) >= 0.005 && ae.price > 0;
            const profChanged = sb.isDirty && ae.profit != null && ae.simProfit != null && Math.abs(ae.simProfit - ae.profit) >= 0.005;
            const mChanged = sb.isDirty && ae.margin != null && ae.simMargin != null && Math.abs(ae.simMargin - ae.margin) >= 0.05;
            const isHighlighted = drawerHighlightAccountId && ae.accountId === drawerHighlightAccountId;
            const srcLbl = ae.priceSource ? priceSourceLabel(ae.priceSource) : (ae.isDefault ? 'Default' : 'Price Tier');
            const casesTag = ae.cases > 0 ? ` · ${fmtQty(ae.cases)} cs` : '';
            const driftTag = Math.abs(ae.billedVsCatalog || 0) >= 0.25
              ? ` · ${fmtSignedUsd(ae.billedVsCatalog)} vs list`
              : (!ae.isDefault && ae.vsDefault != null && Math.abs(ae.vsDefault) >= 0.05 ? ` · ${fmtSignedUsd(ae.vsDefault)} vs USF` : '');
            return `
              <tr class="${pChanged ? 'row-sim-affected' : ''} ${isHighlighted ? 'drawer-acct-focus' : ''}">
                <td>
                  <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap">
                    <span class="acct-badge">
                      <span class="acct-dot" style="background:${esc(ae.color)}"></span>
                      ${esc(ae.accountName)}
                    </span>
                  </div>
                  <span class="delta-slot muted" style="font-weight:600">${esc(srcLbl)}${casesTag}${driftTag}</span>
                </td>
                <td class="ctr">
                  ${dispItem?.isMultiAccount ? `
                    <div class="drawer-acct-pctrl">
                      <button type="button" class="btn-lstep" data-acct-pstep="${f.id}:${esc(ae.accountId)}:-1" title="Subtract $1/cs for ${esc(ae.accountName)}">&minus;</button>
                      <input type="number" step="0.01" min="0" class="inline-input drawer-acct-pin ${pChanged ? 'modified' : ''}" data-acct-price="${f.id}:${esc(ae.accountId)}" value="${ae.simPrice > 0 ? ae.simPrice.toFixed(2) : ''}" aria-label="Simulated price for ${esc(ae.accountName)}" />
                      <button type="button" class="btn-lstep" data-acct-pstep="${f.id}:${esc(ae.accountId)}:1" title="Add $1/cs for ${esc(ae.accountName)}">+</button>
                    </div>
                  ` : `<strong class="num">${ae.simPrice > 0 ? fmtUsd(ae.simPrice) : '—'}</strong>`}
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
      const mvp = document.getElementById('marginsScrollViewport');
      if (mvp) mvp.scrollTop = 0;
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

  // Clickable Real Blended Margin KPI card opens Where Your Revenue & Margin Live modal
  document.getElementById('profitsKpiMount')?.addEventListener('click', (e) => {
    if (e.target.closest('.help-dot')) return;
    if (e.target.closest('[data-open-insight]')) {
      openInsightsModal();
    }
  });

  const profitsBody = document.getElementById('profitsBody');
  profitsBody?.addEventListener('click', (e) => {
    const subBtn = e.target.closest('.fpill[data-psub]');
    if (subBtn) {
      prefs.profitSubView = subBtn.dataset.psub;
      profitsFrozenOrder = null;
      saveLocalPrefs(prefs);
      renderProfitsTab();
      return;
    }

    if (e.target.id === 'btnProfitsAutoPin') {
      prefs.profitsAutoPinTop = prefs.profitsAutoPinTop === false;
      profitsPinnedIds.clear();
      profitsUnpinnedIds.clear();
      saveLocalPrefs(prefs);
      renderProfitsTab();
      return;
    }

    if (e.target.id === 'btnProfitsResort') {
      profitsFrozenOrder = null;
      renderProfitsTab();
      return;
    }

    const pPinBtn = e.target.closest('button[data-p-toggle-pin]');
    if (pPinBtn) {
      e.stopPropagation();
      const key = pPinBtn.dataset.pTogglePin;
      const autoPin = prefs.profitsAutoPinTop !== false;
      if (autoPin) {
        if (profitsUnpinnedIds.has(key)) profitsUnpinnedIds.delete(key);
        else profitsUnpinnedIds.add(key);
      } else {
        if (profitsPinnedIds.has(key)) profitsPinnedIds.delete(key);
        else profitsPinnedIds.add(key);
      }
      renderProfitsTab();
      return;
    }

    const pPauseBtn = e.target.closest('button[data-p-toggle-pause]');
    if (pPauseBtn) {
      e.stopPropagation();
      togglePlanningPauseSku(Number(pPauseBtn.dataset.pTogglePause));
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
      profitsFrozenOrder = null;
      saveLocalPrefs(prefs);
      renderProfitsTab();
      return;
    }
    const custRow = e.target.closest('tr[data-profit-cust]');
    if (custRow && !e.target.closest('[data-stop-drawer], button')) {
      prefs.accountView = custRow.dataset.profitCust;
      prefs.profitSubView = 'products';
      profitsFrozenOrder = null;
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

  profitsBody?.addEventListener('input', (e) => {
    if (e.target.id === 'profitsSearch') {
      const pos = e.target.selectionStart;
      profitsSearchQuery = e.target.value;
      renderProfitsTab();
      const nextInp = document.getElementById('profitsSearch');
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
    if (e.target.id === 'btnMarginsAutoPin') {
      prefs.marginsAutoPinTop = prefs.marginsAutoPinTop === false;
      marginsPinnedKeys.clear();
      marginsUnpinnedKeys.clear();
      saveLocalPrefs(prefs);
      renderMarginsTab();
      return;
    }
    if (e.target.id === 'btnMarginsResort') {
      marginsFrozenOrder = null;
      renderMarginsTab();
      return;
    }
    const mPinBtn = e.target.closest('button[data-m-toggle-pin]');
    if (mPinBtn) {
      e.stopPropagation();
      const key = mPinBtn.dataset.mTogglePin;
      const autoPin = prefs.marginsAutoPinTop !== false;
      if (autoPin) {
        if (marginsUnpinnedKeys.has(key)) marginsUnpinnedKeys.delete(key);
        else marginsUnpinnedKeys.add(key);
      } else {
        if (marginsPinnedKeys.has(key)) marginsPinnedKeys.delete(key);
        else marginsPinnedKeys.add(key);
      }
      renderMarginsTab();
      return;
    }
    const th = e.target.closest('th.sortable[data-sort]');
    if (!th) return;
    const s = th.dataset.sort;
    if (prefs.sortBy === s) {
      prefs.sortDir = prefs.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
      prefs.sortBy = s;
      prefs.sortDir = s === 'name' || s === 'margin' ? 'asc' : 'desc';
    }
    marginsFrozenOrder = null;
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

    // Select / toggle item in Inventory Use list (ignore clicks inside inline cost controls)
    const wuRow = e.target.closest('tr[data-wu-select]');
    if (wuRow && !e.target.closest('[data-stop-wu], input, button, a')) {
      const id = Number(wuRow.dataset.wuSelect);
      selectedWhereUsedId = selectedWhereUsedId === id ? null : id;
      renderWhereUsedTab();
      return;
    }

    // Open FG Inspector Drawer on table row/cell OR grouped multi-account card click
    if (!e.target.closest('[data-stop-drawer]') && !e.target.closest('input') && !e.target.closest('select') && !e.target.closest('button') && !e.target.closest('a')) {
      const dispDot = e.target.closest('.disp-tier-dot[data-disp-fg]');
      if (dispDot) {
        openDrawer(Number(dispDot.dataset.dispFg), dispDot.dataset.dispAcct || null);
        return;
      }
      const dispRow = e.target.closest('.disp-tier-row[data-disp-fg]');
      if (dispRow) {
        openDrawer(Number(dispRow.dataset.dispFg));
        return;
      }
      const fgTarget = e.target.closest('tr[data-fg-id], td[data-fg-id], .multi-group-card[data-fg-id]');
      if (fgTarget) {
        openDrawer(Number(fgTarget.dataset.fgId));
      }
    }
  });

  // Delegated Multi-Account Dispersion chart hover tooltips & interactive controls (Margins, Profits & Drawer)
  document.addEventListener('mousemove', (e) => {
    const dot = e.target.closest('.disp-tier-dot[data-disp-fg]');
    if (dot) {
      showDispTooltip(dot.dataset.dispFg, dot.dataset.dispAcct || null, e.clientX, e.clientY);
      return;
    }
    const row = e.target.closest('.disp-tier-row[data-disp-fg]');
    if (row) {
      showDispTooltip(row.dataset.dispFg, null, e.clientX, e.clientY);
      return;
    }
    const exBubble = e.target.closest('circle.pg-bubble[data-ex-fg]');
    if (exBubble) {
      const sku = lastExploreSkusById.get(Number(exBubble.dataset.exFg));
      const tip = document.getElementById('dispTooltip');
      if (sku && tip) {
        tip.innerHTML = buildExploreTooltipHtml(sku, getPlanningFloorMargin());
        tip.hidden = false;
        tip.setAttribute('aria-hidden', 'false');
        const pad = 14;
        const rect = tip.getBoundingClientRect();
        let left = e.clientX + 14;
        let top = e.clientY + 14;
        if (left + rect.width > window.innerWidth - pad) left = Math.max(pad, e.clientX - rect.width - 14);
        if (top + rect.height > window.innerHeight - pad) top = Math.max(pad, e.clientY - rect.height - 14);
        tip.style.left = `${Math.round(left)}px`;
        tip.style.top = `${Math.round(top)}px`;
        return;
      }
    }
    hideDispTooltip();
  });
  window.addEventListener('scroll', hideDispTooltip, { passive: true });

  document.addEventListener('click', (e) => {
    // Expand/collapse per-row multi-account price chips (keeps table clean until clicked)
    const maToggleBtn = e.target.closest('button[data-toggle-ma]');
    if (maToggleBtn) {
      e.stopPropagation();
      const key = maToggleBtn.dataset.toggleMa;
      const nextOpen = !expandedMultiAcctKeys.has(key);
      if (nextOpen) expandedMultiAcctKeys.add(key);
      else expandedMultiAcctKeys.delete(key);
      maToggleBtn.classList.toggle('is-open', nextOpen);
      maToggleBtn.setAttribute('aria-expanded', String(nextOpen));
      const chev = maToggleBtn.querySelector('.ma-chev');
      if (chev) chev.textContent = nextOpen ? '▴' : '▾';
      const row = maToggleBtn.closest('tr') || maToggleBtn.parentElement?.parentElement;
      const tray = row?.querySelector(`.ma-expand-tray[data-ma-tray="${CSS.escape(key)}"]`);
      if (tray) tray.hidden = !nextOpen;
      return;
    }
    const maChipBtn = e.target.closest('button[data-open-ma-acct]');
    if (maChipBtn) {
      e.stopPropagation();
      const [idStr, accId] = maChipBtn.dataset.openMaAcct.split(':');
      openDrawer(Number(idStr), accId || null);
      return;
    }
    const metricBtn = e.target.closest('[data-disp-metric]');
    if (metricBtn) {
      dispUi.metric = metricBtn.dataset.dispMetric;
      renderActiveTab();
      return;
    }
    const filterBtn = e.target.closest('[data-disp-filter]');
    if (filterBtn) {
      dispUi.filterMode = filterBtn.dataset.dispFilter;
      renderActiveTab();
      return;
    }
    if (e.target.closest('[data-disp-toggle-all]')) {
      dispUi.showAll = !dispUi.showAll;
      renderActiveTab();
      return;
    }
    const bulkBtn = e.target.closest('[data-disp-bulk-fix]');
    if (bulkBtn) {
      const mode = bulkBtn.dataset.dispBulkFix;
      const ctx = bulkBtn.dataset.dispCtx;
      const qStr = ctx === 'profits' ? profitsSearchQuery : (document.getElementById('marginsSearch')?.value || '');
      let rows = selectDispersionRows(dispersionModel, {
        filterMode: dispUi.filterMode,
        sortMode: dispUi.sortMode,
        search: qStr,
      });
      if (prefs.accountView && prefs.accountView !== 'all') {
        rows = rows.filter((item) => item.tiers.some((t) => t.accountId === prefs.accountView));
      }
      applyMultiAccountFix(
        rows,
        mode,
        mode === 'lift_floor' ? `Lifted under-${state.settings.redThreshold}% tiers` : 'Aligned lower accounts to highest price'
      );
      return;
    }
    const copyPlanBtn = e.target.closest('[data-disp-copy-plan]');
    if (copyPlanBtn) {
      const ctx = copyPlanBtn.dataset.dispCopyPlan;
      const qStr = ctx === 'profits' ? profitsSearchQuery : (document.getElementById('marginsSearch')?.value || '');
      let rows = selectDispersionRows(dispersionModel, {
        filterMode: dispUi.filterMode,
        sortMode: dispUi.sortMode,
        search: qStr,
      });
      if (prefs.accountView && prefs.accountView !== 'all') {
        rows = rows.filter((item) => item.tiers.some((t) => t.accountId === prefs.accountView));
      }
      const txt = buildPriceFixChecklistText(rows, {
        redThreshold: state.settings.redThreshold,
        mode: dispUi.filterMode === 'below_floor' ? 'lift_floor' : 'align_highest',
      });
      navigator.clipboard?.writeText(txt).catch(() => {});
      toast('Copied Wherefour multi-account price fix checklist!', 'green');
      return;
    }
    const copyOneBtn = e.target.closest('[data-disp-copy-one]');
    if (copyOneBtn) {
      const item = dispersionModel?.byFgId?.get(Number(copyOneBtn.dataset.dispCopyOne));
      if (item) {
        const txt = buildPriceFixChecklistText([item], { redThreshold: state.settings.redThreshold, mode: 'align_highest' });
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast(`Copied Wherefour price fix checklist for ${item.name}!`, 'green');
      }
      return;
    }
    const fixOneBtn = e.target.closest('[data-disp-fix-one]');
    if (fixOneBtn) {
      e.stopPropagation();
      const [idStr, mode] = fixOneBtn.dataset.dispFixOne.split(':');
      const item = dispersionModel?.byFgId?.get(Number(idStr));
      if (item) {
        applyMultiAccountFix(
          [item],
          mode,
          mode === 'lift_floor' ? `Lifted ${item.name} tiers to ${state.settings.redThreshold}%` : `Aligned ${item.name} accounts to ${fmtUsd(item.maxPrice)}`
        );
      }
      return;
    }
    const acctStepBtn = e.target.closest('[data-acct-pstep]');
    if (acctStepBtn) {
      e.stopPropagation();
      const [idStr, accId, stepStr] = acctStepBtn.dataset.acctPstep.split(':');
      const fid = Number(idStr);
      const step = Number(stepStr);
      const item = dispersionModel?.byFgId?.get(fid);
      const tier = item?.tiers?.find((t) => t.accountId === accId);
      if (tier && Number.isFinite(step)) {
        setAccountTargetPrice(fid, accId, Math.max(0, roundTo(tier.simPrice + step, 2)));
      }
      return;
    }
  });

  document.addEventListener('change', (e) => {
    const sortSel = e.target.closest('select[data-disp-sort]');
    if (sortSel) {
      dispUi.sortMode = sortSel.value;
      renderActiveTab();
      return;
    }
    const acctInp = e.target.closest('input[data-acct-price]');
    if (acctInp) {
      const [idStr, accId] = acctInp.dataset.acctPrice.split(':');
      const val = Number(acctInp.value);
      if (Number.isFinite(val) && val >= 0) {
        setAccountTargetPrice(Number(idStr), accId, val);
      }
      return;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('input[data-acct-price]')) {
      e.preventDefault();
      e.target.blur();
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
        const targetPrice = minPriceForMargin(sb.simCost, nextM);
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
        const targetPrice = minPriceForMargin(sb.simCost, pct);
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
        const targetPrice = minPriceForMargin(sb.simCost, clamped);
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
          const orig = state.catalog.items[node.id]?.stdCost ?? node.baseUnitCost;
          if (backToBase || Math.abs(newUnitCost - orig) < 0.0005) delete whatIfCosts[node.id];
          else whatIfCosts[node.id] = newUnitCost;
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

  document.getElementById('btnTopbarSimReset')?.addEventListener('click', resetAllSimulations);

  // Inventory Use & Cost Lever events
  document.getElementById('whereUsedSearch').addEventListener('input', renderWhereUsedTab);
  document.getElementById('whereUsedFilter').addEventListener('click', (e) => {
    const b = e.target.closest('.fpill');
    if (!b) return;
    whereUsedFilter = b.dataset.wu;
    wuFrozenOrder = null;
    renderWhereUsedTab();
  });
  const wuPanel = document.getElementById('panel-whereused');
  wuPanel.addEventListener('click', (e) => {
    if (e.target.id === 'btnWuAutoPin') {
      prefs.wuAutoPinTop = prefs.wuAutoPinTop === false;
      wuPinnedTopIds.clear();
      wuUnpinnedTopIds.clear();
      saveLocalPrefs(prefs);
      renderWhereUsedTab();
      return;
    }
    if (e.target.id === 'btnWuResort') {
      wuFrozenOrder = null;
      renderWhereUsedTab();
      return;
    }
    const wuPinBtn = e.target.closest('button[data-wu-toggle-pin]');
    if (wuPinBtn) {
      e.stopPropagation();
      const id = Number(wuPinBtn.dataset.wuTogglePin);
      const autoPin = prefs.wuAutoPinTop !== false;
      if (autoPin) {
        if (wuUnpinnedTopIds.has(id)) wuUnpinnedTopIds.delete(id);
        else wuUnpinnedTopIds.add(id);
      } else {
        if (wuPinnedTopIds.has(id)) wuPinnedTopIds.delete(id);
        else wuPinnedTopIds.add(id);
      }
      renderWhereUsedTab();
      return;
    }
    const wuPauseBtn = e.target.closest('button[data-wu-toggle-pause]');
    if (wuPauseBtn) {
      e.stopPropagation();
      const id = Number(wuPauseBtn.dataset.wuTogglePause);
      if (pausedSimCostIds.has(id)) pausedSimCostIds.delete(id);
      else pausedSimCostIds.add(id);
      recompute();
      renderAll();
      return;
    }
    const wuResetBtn = e.target.closest('button[data-wu-reset-one]');
    if (wuResetBtn) {
      e.stopPropagation();
      const id = Number(wuResetBtn.dataset.wuResetOne);
      delete whatIfCosts[id];
      pausedSimCostIds.delete(id);
      wuPinnedTopIds.delete(id);
      wuUnpinnedTopIds.delete(id);
      recompute();
      renderAll();
      return;
    }

    const cStepBtn = e.target.closest('[data-wu-cstep]');
    if (cStepBtn) {
      const [idStr, deltaStr] = cStepBtn.dataset.wuCstep.split(':');
      const id = Number(idStr);
      const step = Number(deltaStr);
      const orig = state.catalog.items[id]?.stdCost ?? 0;
      const cur = whatIfCosts[id] ?? orig;
      const next = Math.max(0, roundTo(cur + step, 2));
      pausedSimCostIds.delete(id);
      if (Math.abs(next - orig) < 0.005) {
        delete whatIfCosts[id];
        wuPinnedTopIds.delete(id);
        wuUnpinnedTopIds.delete(id);
      } else {
        whatIfCosts[id] = next;
      }
      simEnabled = true;
      recompute();
      renderAll();
      return;
    }

    const cPctBtn = e.target.closest('[data-wu-cpct]');
    if (cPctBtn) {
      const [idStr, pctStr] = cPctBtn.dataset.wuCpct.split(':');
      const id = Number(idStr);
      const pct = Number(pctStr);
      const orig = state.catalog.items[id]?.stdCost ?? 0;
      const cur = whatIfCosts[id] ?? orig;
      const dec = orig < 0.1 ? 4 : 2;
      const next = Math.max(0, roundTo(cur * (1 + pct / 100), dec));
      pausedSimCostIds.delete(id);
      if (Math.abs(next - orig) < 0.0005) {
        delete whatIfCosts[id];
        wuPinnedTopIds.delete(id);
        wuUnpinnedTopIds.delete(id);
      } else {
        whatIfCosts[id] = next;
      }
      simEnabled = true;
      recompute();
      renderAll();
      return;
    }

    const th = e.target.closest('th.sortable[data-wusort]');
    if (!th) return;
    const s = th.dataset.wusort;
    if (whereUsedSortBy === s) {
      whereUsedSortDir = whereUsedSortDir === 'desc' ? 'asc' : 'desc';
    } else {
      whereUsedSortBy = s;
      whereUsedSortDir = s === 'name' || s === 'category' ? 'asc' : 'desc';
    }
    wuFrozenOrder = null;
    renderWhereUsedTab();
  });
  wuPanel.addEventListener('change', (e) => {
    const costInp = e.target.closest('input[data-wu-cost]');
    if (!costInp) return;
    const id = Number(costInp.dataset.wuCost);
    const val = Number(costInp.value);
    const orig = state.catalog.items[id]?.stdCost ?? 0;
    pausedSimCostIds.delete(id);
    if (!Number.isFinite(val) || Math.abs(val - orig) < 0.0001) {
      delete whatIfCosts[id];
      wuPinnedTopIds.delete(id);
      wuUnpinnedTopIds.delete(id);
    } else {
      whatIfCosts[id] = Math.max(0, val);
    }
    simEnabled = true;
    recompute();
    renderAll();
  });
  wuPanel.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('input[data-wu-cost]')) {
      e.preventDefault();
      e.target.blur();
    }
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
      state.settings.redThreshold = Number(document.getElementById('inpRedThresh').value) || 40;
      state.settings.yellowThreshold = Number(document.getElementById('inpGreenThresh').value) || 45;
      state.settings.redThresholdCustomized = true;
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
    }
  });

  // Forecasting & Planning tab events
  const planningPanel = document.getElementById('panel-planning');
  planningPanel?.addEventListener('click', (e) => {
    // Let ? help badges open their plain-English explainer without triggering the parent card/button/sort
    if (e.target.closest('.help-dot')) return;
    // Account pills
    const acctBtn = e.target.closest('button[data-placct]');
    if (acctBtn) {
      prefs.accountView = acctBtn.dataset.placct;
      saveLocalPrefs(prefs);
      recompute();
      renderAll();
      return;
    }
    // Period pills
    const perBtn = e.target.closest('button[data-plperiod]');
    if (perBtn) {
      prefs.profitPeriod = perBtn.dataset.plperiod;
      saveLocalPrefs(prefs);
      recompute();
      renderAll();
      return;
    }
    if (e.target.id === 'btnPlanningToggleOpen') {
      prefs.profitIncludeOpen = !prefs.profitIncludeOpen;
      saveLocalPrefs(prefs);
      recompute();
      renderAll();
      return;
    }
    if (e.target.id === 'btnTogglePlanningGuide' || e.target.id === 'btnClosePlanningGuide') {
      showPlanningGuide = !showPlanningGuide;
      renderPlanningGuide();
      return;
    }
    const openExploreBtn = e.target.closest('[data-open-explore]');
    if (openExploreBtn) {
      openExploreModal();
      return;
    }
    const openModalBtn = e.target.closest('[data-open-plmodal]');
    if (openModalBtn) {
      openPlanningModal(openModalBtn.dataset.openPlmodal || 'stress');
      return;
    }
    const quickFilt = e.target.closest('[data-pl-quickfilter]');
    if (quickFilt) {
      const f = quickFilt.dataset.plQuickfilter;
      prefs.planningFilter = prefs.planningFilter === f ? 'all' : f;
      saveLocalPrefs(prefs);
      renderPlanningTable();
      return;
    }
    if (e.target.id === 'btnTogglePlanningStudio') {
      prefs.planningStudioCollapsed = !prefs.planningStudioCollapsed;
      saveLocalPrefs(prefs);
      renderPlanningStudio();
      syncViewportHeights();
      return;
    }
    if (e.target.id === 'btnToggleSavedPlans') {
      showSavedPlansDrawer = !showSavedPlansDrawer;
      renderPlanningStudio();
      syncViewportHeights();
      return;
    }
    // Elasticity quick presets
    const eBtn = e.target.closest('button[data-pl-elasticity]');
    if (eBtn) {
      forecastAssumptions.elasticity = Number(eBtn.dataset.plElasticity) || 0;
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'btnToggleMaxMargin') {
      prefs.planningMaxMarginEnabled = prefs.planningMaxMarginEnabled === false;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'btnToggleApplyToCuts') {
      forecastAssumptions.applyToCuts = !forecastAssumptions.applyToCuts;
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        recompute();
        renderAll();
      }
      return;
    }
    // Unified 3-Mode Strategy Dial controls (Margin | Profit | Fairness)
    const dialModeBtn = e.target.closest('button[data-dial-mode]');
    if (dialModeBtn) {
      optState.mode = dialModeBtn.dataset.dialMode;
      if (optState.dialPct > 0) {
        runStrategyDial();
      } else {
        renderPlanningStudio();
        syncViewportHeights();
      }
      return;
    }
    const dialSnapBtn = e.target.closest('button[data-dial-snap]');
    if (dialSnapBtn) {
      optState.dialPct = Number(dialSnapBtn.dataset.dialSnap) || 0;
      runStrategyDial();
      return;
    }
    if (e.target.id === 'btnDialProfitScope') {
      optState.profitScope = optState.profitScope === 'all' ? 'red' : 'all';
      if (optState.mode === 'profit' && optState.dialPct > 0) runStrategyDial();
      else renderPlanningStudio();
      return;
    }
    if (e.target.id === 'btnDialFairProtect') {
      optState.fairnessProtect = !optState.fairnessProtect;
      if (optState.mode === 'fairness' && optState.dialPct > 0) runStrategyDial();
      else renderPlanningStudio();
      return;
    }
    // 1-click Strategy Playbooks (legacy support)
    const pbBtn = e.target.closest('button[data-playbook]');
    if (pbBtn) {
      applyPlanningPlaybook(pbBtn.dataset.playbook, pbBtn.dataset.playbookLayer === '1');
      return;
    }
    if (e.target.id === 'btnTargetCheckedNow') {
      let draft = customRules.find((r) => !r.applied);
      if (!draft) {
        draft = makeDraftCustomRule(getPlanningFloorMargin());
        customRules.push(draft);
      }
      draft.target = 'selected';
      renderPlanningStudio();
      syncViewportHeights();
      return;
    }
    if (e.target.id === 'btnClearAllRules') {
      customRules = [makeDraftCustomRule(getPlanningFloorMargin())];
      excludedRuleFgIds.clear();
      recomputePlanningLayers();
      toast('Cleared stacked rules.');
      return;
    }
    // Stackable Custom Rules: Apply, Toggle ON/OFF, Delete
    const applyRuleBtn = e.target.closest('button[data-rule-apply]');
    if (applyRuleBtn) {
      const ruleId = applyRuleBtn.dataset.ruleApply;
      const rule = customRules.find((r) => r.id === ruleId);
      if (!rule) return;
      if (rule.target === 'selected' && planningSelectedIds.size === 0) {
        toast('Check one or more product rows first, or pick another Target.', 'amber');
        return;
      }
      if (rule.target === 'selected') {
        rule.selectedIds = [...planningSelectedIds];
      }
      rule.applied = true;
      rule.enabled = true;
      // Ensure a fresh new draft rule line appears right below so the user can stack another rule!
      if (!customRules.some((r) => !r.applied)) {
        customRules.push(makeDraftCustomRule(getPlanningFloorMargin()));
      }
      excludedRuleFgIds.clear();
      recomputePlanningLayers();
      const capPct = Number(forecastAssumptions.maxHikePct) || 0;
      const cappedCnt = capPct > 0 ? (planModel?.rows || []).filter((r) => r.isCapped).length : 0;
      toast(`Applied Rule (${rule.matchedCount || 0} ${rule.matchedCount === 1 ? 'SKU' : 'SKUs'}${cappedCnt > 0 ? ` · ${cappedCnt} capped at +${capPct}%` : ''}) — ready to stack another!`, 'green');
      return;
    }
    const togRuleBtn = e.target.closest('button[data-rule-toggle]');
    if (togRuleBtn) {
      const rule = customRules.find((r) => r.id === togRuleBtn.dataset.ruleToggle);
      if (rule) {
        rule.enabled = !rule.enabled;
        recomputePlanningLayers();
      }
      return;
    }
    const delRuleBtn = e.target.closest('button[data-rule-del]');
    if (delRuleBtn) {
      const rid = delRuleBtn.dataset.ruleDel;
      customRules = customRules.filter((r) => r.id !== rid);
      if (!customRules.some((r) => !r.applied)) {
        customRules.push(makeDraftCustomRule(getPlanningFloorMargin()));
      }
      recomputePlanningLayers();
      toast('Removed custom rule.');
      return;
    }
    if (e.target.id === 'btnClearPlanningSelection') {
      planningSelectedIds.clear();
      renderPlanningStudio();
      renderPlanningTable();
      return;
    }
    // Save / Load / Delete Saved Scenarios
    if (e.target.id === 'btnSaveScenarioNow') {
      const inp = document.getElementById('plScenarioNameInput');
      saveCurrentScenario(inp?.value);
      return;
    }
    const loadScBtn = e.target.closest('[data-load-scenario]');
    if (loadScBtn) {
      loadSavedScenario(loadScBtn.dataset.loadScenario);
      return;
    }
    const delScBtn = e.target.closest('[data-del-scenario]');
    if (delScBtn) {
      const sid = delScBtn.dataset.delScenario;
      prefs.savedScenarios = (prefs.savedScenarios || []).filter((x) => x.id !== sid);
      saveLocalPrefs(prefs);
      renderPlanningStudio();
      toast('Deleted saved plan.');
      return;
    }
    // Auto-Pin Top global toggle (keeps edits in place vs consolidating to top)
    if (e.target.id === 'btnPlanningAutoPin') {
      prefs.planningAutoPinTop = prefs.planningAutoPinTop === false;
      pinnedTopFgIds.clear();
      unpinnedTopFgIds.clear();
      saveLocalPrefs(prefs);
      renderPlanningTable();
      return;
    }
    // Table filter pills
    const filtBtn = e.target.closest('button[data-plfilter]');
    if (filtBtn) {
      prefs.planningFilter = filtBtn.dataset.plfilter;
      saveLocalPrefs(prefs);
      renderPlanningTable();
      return;
    }
    // Re-sort explicitly on current sort column
    if (e.target.id === 'btnPlanningResort') {
      planningFrozenOrder = null;
      renderPlanningTable();
      return;
    }
    // Table column sort
    const sortTh = e.target.closest('th.sortable[data-plsort]');
    if (sortTh) {
      const key = sortTh.dataset.plsort;
      if (prefs.planningSortBy === key) {
        prefs.planningSortDir = prefs.planningSortDir === 'desc' ? 'asc' : 'desc';
      } else {
        prefs.planningSortBy = key;
        prefs.planningSortDir = (key === 'name' || key === 'baseMargin' || key === 'profitPerHr') ? 'asc' : 'desc';
      }
      planningFrozenOrder = null;
      saveLocalPrefs(prefs);
      renderPlanningTable();
      return;
    }
    // Row inline price steppers
    const pStep = e.target.closest('button[data-pl-pstep]');
    if (pStep) {
      const [idStr, deltaStr] = pStep.dataset.plPstep.split(':');
      const id = Number(idStr);
      const step = Number(deltaStr);
      const row = planModel?.rows?.find((r) => r.fgId === id);
      if (row && Number.isFinite(step)) {
        const curPrice = row.isPaused ? roundTo(Math.max(0, row.basePrice + row.savedPriceDelta), 2) : row.simPrice;
        setPlanningSkuPrice(id, curPrice + step);
      }
      return;
    }
    // Row inline margin steppers (-1% / +1%)
    const mStep = e.target.closest('button[data-pl-mstep]');
    if (mStep) {
      const [idStr, deltaStr] = mStep.dataset.plMstep.split(':');
      const id = Number(idStr);
      const step = Number(deltaStr);
      const row = planModel?.rows?.find((r) => r.fgId === id);
      if (row && row.simCost > 0 && Number.isFinite(step)) {
        const savedP = roundTo(Math.max(0, row.basePrice + row.savedPriceDelta), 2);
        const curM = row.isPaused ? marginPct(savedP, row.simCost) : row.simMargin;
        const targetM = Math.max(-50, Math.min(95, roundTo((curM ?? 0) + step, 1)));
        const nextP = step > 0 ? minPriceForMargin(row.simCost, targetM) : priceForMargin(row.simCost, targetM);
        if (nextP != null && nextP >= 0) setPlanningSkuPrice(id, nextP);
      }
      return;
    }
    // Row inline Profit/Hr steppers (-$5 / +$5 per labor hour)
    const pphStep = e.target.closest('button[data-pl-pphstep]');
    if (pphStep) {
      const [idStr, deltaStr] = pphStep.dataset.plPphstep.split(':');
      const id = Number(idStr);
      const step = Number(deltaStr);
      const row = planModel?.rows?.find((r) => r.fgId === id);
      if (row && Number.isFinite(step)) {
        const labPerCase = row.simLaborHours > 0 && row.simCases > 0
          ? row.simLaborHours / row.simCases
          : (row.baseCases > 0 && row.baseLaborHours > 0 ? row.baseLaborHours / row.baseCases : (row.fg?.totalLaborHrs || 0));
        if (labPerCase > 1e-9) {
          const savedP = roundTo(Math.max(0, row.basePrice + row.savedPriceDelta), 2);
          const curPph = row.isPaused ? (savedP - row.simCost) / labPerCase : (row.simProfitPerLaborHr ?? 0);
          const targetPph = step < 0 ? Math.max(0, roundTo(curPph + step, 2)) : roundTo(curPph + step, 2);
          const nextP = step > 0
            ? minPriceForProfitPerHr(row.simCost, labPerCase, Math.max(0, targetPph))
            : roundTo(Math.max(0, row.simCost + targetPph * labPerCase), 2);
          if (nextP != null && nextP >= 0) setPlanningSkuPrice(id, nextP);
        }
      }
      return;
    }
    // Per-SKU ON/OFF pause toggle inside Modified/Stopped section
    const pPause = e.target.closest('button[data-pl-toggle-pause]');
    if (pPause) {
      togglePlanningPauseSku(Number(pPause.dataset.plTogglePause));
      return;
    }
    // Per-SKU Push to Top / Return to Row toggle (retains edit!)
    const pPin = e.target.closest('button[data-pl-toggle-pin]');
    if (pPin) {
      togglePlanningPinSku(Number(pPin.dataset.plTogglePin));
      return;
    }
    // Quick floor/ceiling target button (->30% / ->65%)
    const qTgt = e.target.closest('button[data-pl-setprice]');
    if (qTgt) {
      const [idStr, priceStr] = qTgt.dataset.plSetprice.split(':');
      setPlanningSkuPrice(Number(idStr), Number(priceStr));
      return;
    }
    // Reset single SKU
    const rOne = e.target.closest('button[data-pl-reset-one]');
    if (rOne) {
      resetPlanningOneSku(Number(rOne.dataset.plResetOne));
      return;
    }
    // 1-click Stop Making / Restore toggle
    const stopBtn = e.target.closest('button[data-pl-toggle-stop]');
    if (stopBtn) {
      togglePlanningStopSku(Number(stopBtn.dataset.plToggleStop));
      return;
    }
    // Copy Summary / Export CSV
    if (e.target.id === 'btnCopyPlanningSummary') {
      const txt = buildPlanningSummaryText();
      if (txt) {
        navigator.clipboard?.writeText(txt).catch(() => {});
        toast('Copied Forecast & Planning summary to clipboard!', 'green');
      }
      return;
    }
    if (e.target.id === 'btnExportPlanningCsv') {
      const onlyChanged = (planModel?.summary?.changedSkuCount || 0) > 0;
      exportPlanningCsv(planModel, onlyChanged);
      toast(onlyChanged ? 'Exported planned SKU changes CSV.' : 'Exported full forecast CSV.', 'green');
      return;
    }
  });

  planningPanel?.addEventListener('input', (e) => {
    // Live smooth Strategy Dial slider (60fps in-place updates without recreating slider DOM)
    if (e.target.id === 'plStrategyDialSlider') {
      optState.dialPct = Number(e.target.value) || 0;
      runStrategyDial({ liveDrag: true, fromModal: false });
      return;
    }
    // Live smooth Elasticity slider dragging (updates KPIs & table in-place without recreating slider DOM!)
    if (e.target.id === 'plElasticitySlider') {
      const v = roundTo(Number(e.target.value) || 0, 1);
      forecastAssumptions.elasticity = v;
      recompute();
      const readout = document.getElementById('plElasticityVal');
      if (readout) {
        const drop = Math.round(v * 10);
        readout.textContent = drop === 0 ? '0% vol loss' : `−${drop}% vol / +10%`;
      }
      document.querySelectorAll('.pl-e-presets .pl-preset-btn').forEach((b) => {
        b.classList.toggle('active', Math.abs(Number(b.dataset.plElasticity) - v) < 0.04);
      });
      const rcMount = document.getElementById('planningRedCompareMount');
      if (rcMount && planModel) rcMount.innerHTML = buildRedCompareHtml(planModel.summary);
      renderTopBar();
      renderSimBanner();
      renderKpis();
      renderPlanningKpis();
      renderPlanningTable();
      return;
    }
    if (e.target.id === 'planningSearch') {
      const pos = e.target.selectionStart;
      planningSearchQuery = e.target.value;
      renderPlanningTable();
      const nextInp = document.getElementById('planningSearch');
      if (nextInp) {
        nextInp.focus();
        try { nextInp.setSelectionRange(pos, pos); } catch {}
      }
    }
  });

  planningPanel?.addEventListener('change', (e) => {
    if (e.target.id === 'plStrategyDialSlider') {
      renderPlanningStudio();
      syncViewportHeights();
      return;
    }
    if (e.target.id === 'plDialAccountSelect') {
      optState.accountScope = e.target.value || 'all';
      if (optState.dialPct > 0) runStrategyDial();
      else renderPlanningStudio();
      return;
    }
    if (e.target.id === 'plElasticitySlider') {
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        renderPlanningStudio();
        syncViewportHeights();
      }
      return;
    }
    if (e.target.id === 'plFloorMarginInput') {
      const prevFloor = getPlanningFloorMargin();
      const v = Math.max(5, Math.min(80, Math.round(Number(e.target.value) || 40)));
      prefs.planningFloorMargin = v;
      if (v > getPlanningCeilingMargin()) {
        prefs.planningMaxMargin = v;
      }
      saveLocalPrefs(prefs);
      // Keep unapplied draft rule thresholds/floor values synced to new Min Margin
      for (const r of customRules) {
        if (!r.applied) {
          if (r.target === 'margin_below' && (r.targetValue == null || Number(r.targetValue) === prevFloor)) r.targetValue = v;
          if (r.action === 'floor_margin' && Number(r.value) === prevFloor) r.value = v;
        }
      }
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'plMaxHikeSelect') {
      forecastAssumptions.maxHikePct = Number(e.target.value) || 0;
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'plCeilingInput') {
      const rawV = Math.max(20, Math.min(90, Math.round(Number(e.target.value) || 45)));
      const floorNow = getPlanningFloorMargin();
      const v = Math.max(floorNow, rawV);
      prefs.planningMaxMargin = v;
      saveLocalPrefs(prefs);
      if (rawV < floorNow) {
        toast(`Max Margin clamped to ${v}% so it stays ≥ Min Floor (${floorNow}%).`, 'amber');
      }
      if (hasActivePlanningLayers()) {
        recomputePlanningLayers();
      } else {
        recompute();
        renderAll();
      }
      return;
    }
    // Stackable Custom Rule field edits (live re-evaluate if already applied!)
    const ruleFieldEl = e.target.closest('[data-rule-field]');
    if (ruleFieldEl) {
      const rule = customRules.find((r) => r.id === ruleFieldEl.dataset.ruleId);
      if (!rule) return;
      const fld = ruleFieldEl.dataset.ruleField;
      if (fld === 'accountScope') {
        rule.accountScope = ruleFieldEl.value || 'all';
      } else if (fld === 'target') {
        rule.target = ruleFieldEl.value;
        if (rule.target === 'margin_below') rule.targetValue = getPlanningFloorMargin();
        else if (rule.target === 'margin_above') rule.targetValue = Math.max(getPlanningCeilingMargin(), 60);
        else if (rule.target === 'profit_hr_below') rule.targetValue = 35;
        else if (rule.target === 'top_drags') rule.targetValue = 5;
      } else if (fld === 'targetValue') {
        rule.targetValue = Number(ruleFieldEl.value) || 0;
      } else if (fld === 'action') {
        rule.action = ruleFieldEl.value;
        if (rule.action === 'floor_margin') rule.value = getPlanningFloorMargin();
        else if (rule.action === 'floor_profit_hr') rule.value = 35;
        else if (rule.action === 'cap_margin') rule.value = Math.max(getPlanningCeilingMargin(), 60);
        else if (rule.action === 'target_margin') rule.value = Math.max(getPlanningFloorMargin(), 40);
        else if (rule.action === 'pct_up') rule.value = 5;
        else if (rule.action === 'pct_down') rule.value = 5;
        else if (rule.action === 'dollar_up' || rule.action === 'dollar_down') rule.value = 1;
      } else if (fld === 'value') {
        rule.value = Math.max(0, Number(ruleFieldEl.value) || 0);
      }
      if (rule.applied) {
        recomputePlanningLayers();
      } else {
        renderPlanningStudio();
        syncViewportHeights();
      }
      return;
    }
    // Check/uncheck individual row
    const chk = e.target.closest('input[data-pl-chk]');
    if (chk) {
      const id = Number(chk.dataset.plChk);
      if (chk.checked) planningSelectedIds.add(id);
      else planningSelectedIds.delete(id);
      renderPlanningStudio();
      renderPlanningTable();
      return;
    }
    // Check/uncheck all visible rows
    if (e.target.id === 'plCheckAll') {
      const boxes = document.querySelectorAll('#panel-planning input[data-pl-chk]');
      boxes.forEach((b) => {
        const id = Number(b.dataset.plChk);
        if (e.target.checked) planningSelectedIds.add(id);
        else planningSelectedIds.delete(id);
      });
      renderPlanningStudio();
      renderPlanningTable();
      return;
    }
    // Inline SKU price input
    const pInp = e.target.closest('input[data-pl-price]');
    if (pInp) {
      const val = Number(pInp.value);
      if (Number.isFinite(val) && val >= 0) {
        setPlanningSkuPrice(Number(pInp.dataset.plPrice), val);
      }
      return;
    }
    // Inline SKU target margin % input
    const mInp = e.target.closest('input[data-pl-margin]');
    if (mInp) {
      const id = Number(mInp.dataset.plMargin);
      const val = Number(mInp.value);
      const row = planModel?.rows?.find((r) => r.fgId === id);
      if (row && row.simCost > 0 && Number.isFinite(val) && val >= -50 && val < 99) {
        const nextP = minPriceForMargin(row.simCost, val);
        if (nextP != null && nextP >= 0) setPlanningSkuPrice(id, nextP);
      }
      return;
    }
    // Inline SKU target Profit/Hr ($/hr) input
    const pphInp = e.target.closest('input[data-pl-pph]');
    if (pphInp) {
      const id = Number(pphInp.dataset.plPph);
      const val = Number(pphInp.value);
      const row = planModel?.rows?.find((r) => r.fgId === id);
      if (row && Number.isFinite(val)) {
        const labPerCase = row.simLaborHours > 0 && row.simCases > 0
          ? row.simLaborHours / row.simCases
          : (row.baseCases > 0 && row.baseLaborHours > 0 ? row.baseLaborHours / row.baseCases : (row.fg?.totalLaborHrs || 0));
        if (labPerCase > 1e-9) {
          const nextP = val >= 0
            ? minPriceForProfitPerHr(row.simCost, labPerCase, val)
            : roundTo(Math.max(0, row.simCost + val * labPerCase), 2);
          if (nextP != null && nextP >= 0) setPlanningSkuPrice(id, nextP);
        }
      }
      return;
    }
    // Inline SKU sensitivity select
    const sSel = e.target.closest('select[data-pl-sens]');
    if (sSel) {
      setPlanningSkuSensitivity(Number(sSel.dataset.plSens), sSel.value);
      return;
    }
  });

  planningPanel?.addEventListener('focusin', (e) => {
    if (
      e.target.id === 'plFloorMarginInput' ||
      e.target.id === 'plCeilingInput' ||
      e.target.closest('input[data-pl-price], input[data-pl-margin], input[data-pl-pph]')
    ) {
      e.target.select();
    }
  });

  planningPanel?.addEventListener('keydown', (e) => {
    if (
      e.key === 'Enter' &&
      (e.target.closest('input[data-pl-price], input[data-pl-margin], input[data-pl-pph]') ||
        e.target.id === 'plFloorMarginInput' ||
        e.target.id === 'plCeilingInput')
    ) {
      e.preventDefault();
      e.target.blur();
    }
  });

  // Prevent accidental mouse-wheel / trackpad scroll from silently spinning focused number inputs (e.g. Max Margin 45 -> 90)
  document.addEventListener('wheel', (e) => {
    const ae = document.activeElement;
    if (ae && ae.tagName === 'INPUT' && ae.type === 'number' && (e.target === ae || ae.contains(e.target))) {
      ae.blur();
    }
  }, { passive: true });

  // Forecasting & Planning Interactive Test Lab Modal events
  const planningModal = document.getElementById('planningModal');
  planningModal?.addEventListener('click', (e) => {
    if (e.target.closest('.help-dot')) return;
    if (e.target === planningModal) {
      planningModal.hidden = true;
      return;
    }
    if (e.target.id === 'btnModalSimReset') {
      resetAllSimulations();
      return;
    }
    const tabBtn = e.target.closest('button[data-plmodal-tab]');
    if (tabBtn) {
      planningModalTab = tabBtn.dataset.plmodalTab;
      renderPlanningModal();
      return;
    }
    const mDialMode = e.target.closest('button[data-modal-dial-mode]');
    if (mDialMode) {
      optState.mode = mDialMode.dataset.modalDialMode;
      if (optState.dialPct > 0) runStrategyDial({ fromModal: true });
      else renderPlanningModal();
      return;
    }
    if (e.target.id === 'btnModalToggleMaxMargin') {
      prefs.planningMaxMarginEnabled = prefs.planningMaxMarginEnabled === false;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    const pickE = e.target.closest('[data-pick-elasticity]');
    if (pickE) {
      forecastAssumptions.elasticity = Number(pickE.dataset.pickElasticity) || 0;
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'btnClearLabShocks') {
      labShockState.ingPkgPct = 0;
      labShockState.wageDeltaHr = 0;
      applyLabCostShocks();
      toast('Cleared ingredient & wage test shocks.');
      return;
    }
    if (e.target.id === 'btnLabOffsetShock' || e.target.id === 'btnLabRestoreBaseProfit') {
      runLabGoalSeek('restore');
      return;
    }
    if (e.target.id === 'btnRunLabGoalSeek') {
      runLabGoalSeek(labShockState.goalMode || 'margin');
      return;
    }
    const quickGoal = e.target.closest('button[data-quick-goal]');
    if (quickGoal) {
      const [gType, gVal] = quickGoal.dataset.quickGoal.split(':');
      if (gType === 'margin') {
        labShockState.goalMode = 'margin';
        labShockState.goalMarginPct = Number(gVal) || 45;
        runLabGoalSeek('margin');
      } else {
        labShockState.goalMode = 'profit_lift';
        labShockState.goalProfitLift = Number(gVal) || 25000;
        runLabGoalSeek('profit_lift');
      }
      return;
    }
    const acctFloorBtn = e.target.closest('button[data-lab-acct-floor]');
    if (acctFloorBtn) {
      const aid = acctFloorBtn.dataset.labAcctFloor;
      const floorVal = getPlanningFloorMargin();
      const newRule = {
        id: 'cr_' + (++customRuleSeq),
        applied: true,
        enabled: true,
        accountScope: aid,
        target: 'margin_below',
        targetValue: floorVal,
        action: 'floor_margin',
        value: floorVal,
        selectedIds: [],
        matchedCount: 0,
      };
      // Insert before unapplied draft rule
      const draftIdx = customRules.findIndex((r) => !r.applied);
      if (draftIdx >= 0) customRules.splice(draftIdx, 0, newRule);
      else {
        customRules.push(newRule);
        customRules.push(makeDraftCustomRule(floorVal));
      }
      recomputePlanningLayers();
      const acctObj = getVisiblePlanningAccounts().find((a) => a.id === aid);
      toast(`Applied ${floorVal}% floor rule for ${acctObj ? accountDisplayLabel(acctObj) : aid}!`, 'green');
      return;
    }
    const focusAcctBtn = e.target.closest('button[data-lab-focus-acct]');
    if (focusAcctBtn) {
      prefs.accountView = focusAcctBtn.dataset.labFocusAcct;
      prefs.activeTab = 'planning';
      saveLocalPrefs(prefs);
      planningModal.hidden = true;
      recompute();
      renderAll();
      return;
    }
    const histBtn = e.target.closest('button[data-pl-hist]');
    if (histBtn) {
      planningHistMetric = histBtn.dataset.plHist;
      renderPlanningModal();
      return;
    }
    if (e.target.id === 'btnModalSaveScenario') {
      const inp = document.getElementById('modalScenarioNameInput');
      saveCurrentScenario(inp?.value);
      return;
    }
    if (e.target.id === 'btnToggleCompareLiveE') {
      compareUseLiveElasticity = !compareUseLiveElasticity;
      renderPlanningModal();
      return;
    }
    const delModalSc = e.target.closest('button[data-modal-del-scenario]');
    if (delModalSc) {
      const sid = delModalSc.dataset.modalDelScenario;
      prefs.savedScenarios = (prefs.savedScenarios || []).filter((x) => x.id !== sid);
      saveLocalPrefs(prefs);
      renderAll();
      toast('Deleted saved snapshot.');
      return;
    }
    const loadSc = e.target.closest('button[data-load-scenario]');
    if (loadSc) {
      loadSavedScenario(loadSc.dataset.loadScenario);
      return;
    }
  });

  planningModal?.addEventListener('input', (e) => {
    if (e.target.id === 'modalElasticitySlider') {
      const v = roundTo(Number(e.target.value) || 0, 1);
      forecastAssumptions.elasticity = v;
      recompute();
      const drop = Math.round(v * 10);
      const modalReadout = document.getElementById('modalElasticityVal');
      if (modalReadout) modalReadout.textContent = drop === 0 ? '0% drop' : `−${drop}% / +10%`;
      const mainSlider = document.getElementById('plElasticitySlider');
      if (mainSlider) mainSlider.value = v.toFixed(1);
      const mainReadout = document.getElementById('plElasticityVal');
      if (mainReadout) mainReadout.textContent = drop === 0 ? '0% vol loss' : `−${drop}% vol / +10%`;
      renderTopBar();
      renderSimBanner();
      renderKpis();
      renderPlanningKpis();
      renderPlanningTable();
      refreshPlanningModalLive({ keepShockSliders: true });
      return;
    }
    if (e.target.id === 'modalDialSlider') {
      optState.dialPct = Number(e.target.value) || 0;
      runStrategyDial({ liveDrag: true, fromModal: true });
      return;
    }
    if (e.target.id === 'modalIngShockSlider') {
      labShockState.ingPkgPct = Number(e.target.value) || 0;
      applyLabCostShocks({ liveDrag: true });
      return;
    }
    if (e.target.id === 'modalWageShockSlider') {
      labShockState.wageDeltaHr = Number(e.target.value) || 0;
      applyLabCostShocks({ liveDrag: true });
      return;
    }
  });

  planningModal?.addEventListener('change', (e) => {
    if (e.target.id === 'modalElasticitySlider') {
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else renderAll();
      return;
    }
    if (e.target.id === 'modalDialSlider') {
      renderPlanningStudio();
      syncViewportHeights();
      return;
    }
    if (e.target.id === 'modalIngShockSlider' || e.target.id === 'modalWageShockSlider') {
      renderAll();
      return;
    }
    if (e.target.id === 'modalFloorInput') {
      const v = Math.max(5, Math.min(80, Math.round(Number(e.target.value) || 40)));
      prefs.planningFloorMargin = v;
      if (v > getPlanningCeilingMargin()) prefs.planningMaxMargin = v;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'modalCeilingInput') {
      const floorNow = getPlanningFloorMargin();
      const v = Math.max(floorNow, Math.min(90, Math.round(Number(e.target.value) || 45)));
      prefs.planningMaxMargin = v;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'modalGoalModeSelect') {
      labShockState.goalMode = e.target.value === 'profit_lift' ? 'profit_lift' : 'margin';
      renderPlanningModal();
      return;
    }
    if (e.target.id === 'modalGoalValueInput') {
      const v = Number(e.target.value) || 0;
      if (labShockState.goalMode === 'profit_lift') labShockState.goalProfitLift = Math.max(0, v);
      else labShockState.goalMarginPct = Math.max(5, Math.min(85, v));
      return;
    }
  });

  // Independent Full-Viewport Explore Studio Window events
  const exploreModal = document.getElementById('exploreModal');
  exploreModal?.addEventListener('click', (e) => {
    if (e.target.closest('.help-dot')) return;
    if (e.target === exploreModal) {
      exploreModal.hidden = true;
      return;
    }
    if (e.target.id === 'btnExploreSimReset') {
      resetAllSimulations();
      return;
    }
    const exDialMode = e.target.closest('button[data-ex-dial-mode]');
    if (exDialMode) {
      optState.mode = exDialMode.dataset.exDialMode;
      if (optState.dialPct > 0) runStrategyDial({ fromExplore: true });
      else refreshExploreModalLive();
      return;
    }
    if (e.target.id === 'btnExToggleMaxMargin') {
      prefs.planningMaxMarginEnabled = prefs.planningMaxMarginEnabled === false;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    const exBubble = e.target.closest('circle.pg-bubble[data-ex-fg]');
    if (exBubble) {
      const fid = Number(exBubble.dataset.exFg);
      labExploreState.selectedFgId = labExploreState.selectedFgId === fid ? null : fid;
      hideDispTooltip();
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    const exPresetBtn = e.target.closest('button[data-ex-preset]');
    if (exPresetBtn) {
      const pr = EXPLORE_PRESETS.find((p) => p.id === exPresetBtn.dataset.exPreset);
      if (pr) {
        labExploreState.presetId = pr.id;
        labExploreState.xMetric = pr.x;
        labExploreState.yMetric = pr.y;
        labExploreState.sizeMetric = pr.size;
        labExploreState.colorBy = pr.color;
        labExploreState.xLog = Boolean(pr.xLog);
        labExploreState.yLog = Boolean(pr.yLog);
        labExploreState.showIsoCurves = Boolean(pr.iso);
        refreshExploreModalLive({ keepSliders: true });
      }
      return;
    }
    const exTogBtn = e.target.closest('button[data-ex-tog]');
    if (exTogBtn) {
      const k = exTogBtn.dataset.exTog;
      labExploreState[k] = !labExploreState[k];
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    const exBrushBtn = e.target.closest('button[data-ex-brush]');
    if (exBrushBtn) {
      labExploreState.brushMode = exBrushBtn.dataset.exBrush;
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    if (e.target.id === 'btnExExportPng') {
      const svgEl = document.querySelector('#exCanvasMount svg.ex-scatter-svg');
      const presetLbl = EXPLORE_PRESETS.find((p) => p.id === labExploreState.presetId)?.label || `${EXPLORE_METRIC_META[labExploreState.xMetric]?.short} vs ${EXPLORE_METRIC_META[labExploreState.yMetric]?.short}`;
      exportExploreSvgToPng(svgEl, `The Calculator · Explore Studio (${presetLbl})`).catch(() => {});
      toast('Exporting 2x PNG snapshot…', 'green');
      return;
    }
    const exQuickBtn = e.target.closest('button[data-ex-qcohort]');
    if (exQuickBtn) {
      const qid = exQuickBtn.dataset.exQcohort;
      labExploreState.quickCohort = labExploreState.quickCohort === qid ? '' : qid;
      labExploreState.selectedFgId = null;
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    if (e.target.id === 'btnExClearBrush') {
      labExploreState.brushedFgIds = null;
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    if (e.target.id === 'btnExClearAllFilters') {
      labExploreState.brushedFgIds = null;
      labExploreState.quickCohort = '';
      labExploreState.search = '';
      labExploreState.selectedFgId = null;
      const sInp = document.getElementById('exSearchInput');
      if (sInp) sInp.value = '';
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    if (e.target.id === 'btnExCloseSku') {
      labExploreState.selectedFgId = null;
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    const exCohortAct = e.target.closest('button[data-ex-cohort-act]');
    if (exCohortAct) {
      applyExploreCohortAction(exCohortAct.dataset.exCohortAct);
      return;
    }
    const exPstep = e.target.closest('button[data-ex-sku-pstep]');
    if (exPstep) {
      const [idStr, dStr] = exPstep.dataset.exSkuPstep.split(':');
      const sku = lastExploreSkusById.get(Number(idStr));
      if (sku) setPlanningSkuPrice(sku.fgId, Math.max(0, roundTo(sku.simPrice + Number(dStr), 2)));
      return;
    }
    const exMstep = e.target.closest('button[data-ex-sku-mstep]');
    if (exMstep) {
      const [idStr, dStr] = exMstep.dataset.exSkuMstep.split(':');
      const sku = lastExploreSkusById.get(Number(idStr));
      if (sku && sku.simCost > 0) {
        const nextM = Math.max(-45, Math.min(92, roundTo(sku.simMargin + Number(dStr), 1)));
        const tp = minPriceForMargin(sku.simCost, nextM);
        if (tp != null) setPlanningSkuPrice(sku.fgId, tp);
      }
      return;
    }
    const exSetPrice = e.target.closest('button[data-ex-sku-setprice]');
    if (exSetPrice) {
      const [idStr, pStr] = exSetPrice.dataset.exSkuSetprice.split(':');
      setPlanningSkuPrice(Number(idStr), Number(pStr));
      return;
    }
    const exStop = e.target.closest('button[data-ex-sku-stop]');
    if (exStop) {
      togglePlanningStopSku(Number(exStop.dataset.exSkuStop));
      return;
    }
    const exReset = e.target.closest('button[data-ex-sku-reset]');
    if (exReset) {
      resetPlanningOneSku(Number(exReset.dataset.exSkuReset));
      return;
    }
    const exOpenDrawer = e.target.closest('button[data-ex-open-drawer]');
    if (exOpenDrawer) {
      openDrawer(Number(exOpenDrawer.dataset.exOpenDrawer));
      return;
    }
  });

  exploreModal?.addEventListener('input', (e) => {
    if (e.target.id === 'exElasticitySlider') {
      const v = roundTo(Number(e.target.value) || 0, 1);
      forecastAssumptions.elasticity = v;
      recompute();
      const drop = Math.round(v * 10);
      const exReadout = document.getElementById('exElasticityVal');
      if (exReadout) exReadout.textContent = drop === 0 ? '0% drop' : `−${drop}% / +10%`;
      const mainSlider = document.getElementById('plElasticitySlider');
      if (mainSlider) mainSlider.value = v.toFixed(1);
      const mainReadout = document.getElementById('plElasticityVal');
      if (mainReadout) mainReadout.textContent = drop === 0 ? '0% vol loss' : `−${drop}% vol / +10%`;
      renderTopBar();
      renderSimBanner();
      renderKpis();
      renderPlanningKpis();
      renderPlanningTable();
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    if (e.target.id === 'exDialSlider') {
      optState.dialPct = Number(e.target.value) || 0;
      runStrategyDial({ liveDrag: true, fromExplore: true });
      return;
    }
    if (e.target.id === 'exSearchInput') {
      labExploreState.search = e.target.value;
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
  });

  exploreModal?.addEventListener('change', (e) => {
    if (e.target.id === 'exElasticitySlider') {
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else renderAll();
      return;
    }
    if (e.target.id === 'exDialSlider') {
      renderPlanningStudio();
      syncViewportHeights();
      return;
    }
    if (e.target.id === 'exFloorInput') {
      const v = Math.max(5, Math.min(80, Math.round(Number(e.target.value) || 40)));
      prefs.planningFloorMargin = v;
      if (v > getPlanningCeilingMargin()) prefs.planningMaxMargin = v;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    if (e.target.id === 'exCeilingInput') {
      const floorNow = getPlanningFloorMargin();
      const v = Math.max(floorNow, Math.min(90, Math.round(Number(e.target.value) || 45)));
      prefs.planningMaxMargin = v;
      saveLocalPrefs(prefs);
      if (hasActivePlanningLayers()) recomputePlanningLayers();
      else {
        recompute();
        renderAll();
      }
      return;
    }
    const exEncSel = e.target.closest('select[data-ex-enc]');
    if (exEncSel) {
      const k = exEncSel.dataset.exEnc;
      labExploreState[k] = exEncSel.value;
      labExploreState.presetId = '';
      if (k === 'xMetric') {
        labExploreState.xLog = exEncSel.value === 'cases' || exEncSel.value === 'revenue' || exEncSel.value === 'laborHours';
      }
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    const exPriceInp = e.target.closest('input[data-ex-sku-price]');
    if (exPriceInp) {
      const val = Number(exPriceInp.value);
      if (Number.isFinite(val) && val >= 0) setPlanningSkuPrice(Number(exPriceInp.dataset.exSkuPrice), val);
      return;
    }
    const exMarginInp = e.target.closest('input[data-ex-sku-margin]');
    if (exMarginInp) {
      const sku = lastExploreSkusById.get(Number(exMarginInp.dataset.exSkuMargin));
      const val = Number(exMarginInp.value);
      if (sku && sku.simCost > 0 && Number.isFinite(val)) {
        const tp = minPriceForMargin(sku.simCost, Math.max(-45, Math.min(92, val)));
        if (tp != null) setPlanningSkuPrice(sku.fgId, tp);
      }
      return;
    }
    const exSensSel = e.target.closest('select[data-ex-sku-sens]');
    if (exSensSel) {
      setPlanningSkuSensitivity(Number(exSensSel.dataset.exSkuSens), exSensSel.value);
      return;
    }
  });

  // Keep fixed-viewport scroll windows sized cleanly across Margins, Profits, Inventory Use & Planning
  const appShell = document.querySelector('.app-shell');
  const topbarEl = document.querySelector('.topbar');
  const marginsDockEl = document.getElementById('marginsHeaderDock');
  const profitsStickyEl = document.getElementById('profitsStickyHeader');
  const wuKpiEl = document.getElementById('wuKpiStrip');
  const planHeaderEl = document.getElementById('planningHeaderDock');
  const planStudioEl = document.getElementById('planningStudioMount');
  const syncStickyMetrics = () => {
    if (appShell && topbarEl) {
      appShell.style.setProperty('--topbar-h', `${Math.round(topbarEl.getBoundingClientRect().height)}px`);
    }
    syncViewportHeights();
  };
  syncStickyMetrics();
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(syncStickyMetrics);
    if (topbarEl) ro.observe(topbarEl);
    if (marginsDockEl) ro.observe(marginsDockEl);
    if (profitsStickyEl) ro.observe(profitsStickyEl);
    if (wuKpiEl) ro.observe(wuKpiEl);
    if (planHeaderEl) ro.observe(planHeaderEl);
    if (planStudioEl) ro.observe(planStudioEl);
  }
  window.addEventListener('resize', syncStickyMetrics, { passive: true });
  const marginsVpEl = document.getElementById('marginsScrollViewport');
  marginsVpEl?.addEventListener('scroll', () => {
    hideCostPopover();
    hideMetricTip();
    marginsVpEl.classList.toggle('is-scrolled', marginsVpEl.scrollTop > 2);
  }, { passive: true });
  document.getElementById('wuTableScroll')?.addEventListener('scroll', hideMetricTip, { passive: true });

  // Escape closes drawer first, then clears Explore selection, then closes open modals
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    hideMetricTip();
    hideCostPopover();
    hideDispTooltip();
    if (openDrawerFgId != null) {
      closeDrawer();
      return;
    }
    const exEl = document.getElementById('exploreModal');
    if (
      exEl &&
      !exEl.hidden &&
      (labExploreState.selectedFgId != null || labExploreState.brushedFgIds || labExploreState.quickCohort || labExploreState.search)
    ) {
      labExploreState.selectedFgId = null;
      labExploreState.brushedFgIds = null;
      labExploreState.quickCohort = '';
      labExploreState.search = '';
      const sInp = document.getElementById('exSearchInput');
      if (sInp) sInp.value = '';
      refreshExploreModalLive({ keepSliders: true });
      return;
    }
    document.querySelectorAll('.modal-backdrop').forEach((m) => { m.hidden = true; });
  });
}

init();
