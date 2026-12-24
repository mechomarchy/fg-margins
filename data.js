/* ==========================================================================
   DEFAULT STATE & SEED LOADER FOR FINISHED GOODS MARGINS WORKBENCH
   - Keeps live ERP recipes & pricing out of public GitHub Pages source code.
   - Syncs live catalog via Firebase RTDB, Companion Extension Pull, or local
     Snapshot / Seed Bundle JSON import.
   ========================================================================== */

import {
  DEFAULT_ACCOUNTS,
  DEFAULT_SETTINGS,
  normalizeCatalog,
  extractSeedAccountPrices,
  computeModel,
  buildHistoryEntry,
} from './engine.js';

export const LOCAL_STORAGE_KEY = 'fg-margins:state:v1';
export const LOCAL_PREFS_KEY = 'fg-margins:prefs:v1';

export function createEmptyState() {
  return {
    version: 1,
    catalog: {
      format: 'fg-margins-catalog-v1',
      generatedAt: null,
      tenantUrl: 'https://authenticgourmet.wherefour.com',
      items: {},
      boms: {},
      details: {},
      priceTiers: [],
      customers: [],
      lastOrderId: null,
      salesSyncedOrderId: null,
      errors: [],
    },
    accounts: structuredClone(DEFAULT_ACCOUNTS),
    accountPrices: {},
    accountCatalogs: {},
    salesOrders: [],
    ignoredIds: [],
    stagedChanges: {},
    notes: {},
    settings: { ...DEFAULT_SETTINGS },
    history: [],
    pushLogs: [],
  };
}

export async function fetchLocalSeedIfPresent() {
  // Only attempt optional local seed on localhost (never causes 404 on GitHub Pages)
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!isLocal) return null;
  try {
    const res = await fetch('./local-seed-bundle.json', { cache: 'no-store' });
    if (!res.ok) return null;
    return res.json();
  } catch {
    return null;
  }
}

export function createInitialStateFromSeed(seedBundle) {
  const catalog = normalizeCatalog(seedBundle.catalog || seedBundle);
  const accounts = Array.isArray(seedBundle.accounts) && seedBundle.accounts.length
    ? seedBundle.accounts
    : structuredClone(DEFAULT_ACCOUNTS);
  const accountPrices = seedBundle.accountPrices || extractSeedAccountPrices(catalog, accounts);
  const accountCatalogs = seedBundle.accountCatalogs || {};
  const ignoredIds = Array.isArray(seedBundle.ignoredIds) ? seedBundle.ignoredIds.map(Number).filter(Number.isFinite) : [];
  const settings = { ...DEFAULT_SETTINGS, ...(seedBundle.settings || {}) };

  let history = Array.isArray(seedBundle.history) ? seedBundle.history : [];
  if (!history.length && Object.keys(catalog.items).length > 0) {
    const model = computeModel(catalog, { accounts, accountPrices, accountCatalogs, ignoredIds, settings });
    history = [buildHistoryEntry(catalog, model, 'Initial Wherefour Snapshot')];
  }

  return {
    version: 1,
    catalog,
    accounts,
    accountPrices,
    accountCatalogs,
    salesOrders: Array.isArray(seedBundle.salesOrders) ? seedBundle.salesOrders : [],
    ignoredIds,
    stagedChanges: seedBundle.stagedChanges || {},
    notes: seedBundle.notes || {},
    settings,
    history,
    pushLogs: Array.isArray(seedBundle.pushLogs) ? seedBundle.pushLogs : [],
  };
}

export function loadLocalState() {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.catalog || !parsed.catalog.items) return null;
    return {
      version: 1,
      catalog: normalizeCatalog(parsed.catalog),
      accounts: Array.isArray(parsed.accounts) && parsed.accounts.length ? parsed.accounts : structuredClone(DEFAULT_ACCOUNTS),
      accountPrices: parsed.accountPrices || {},
      accountCatalogs: parsed.accountCatalogs || {},
      salesOrders: Array.isArray(parsed.salesOrders) ? parsed.salesOrders : [],
      ignoredIds: Array.isArray(parsed.ignoredIds) ? parsed.ignoredIds.map(Number).filter(Number.isFinite) : [],
      stagedChanges: parsed.stagedChanges || {},
      notes: parsed.notes || {},
      settings: { ...DEFAULT_SETTINGS, ...(parsed.settings || {}) },
      history: Array.isArray(parsed.history) ? parsed.history : [],
      pushLogs: Array.isArray(parsed.pushLogs) ? parsed.pushLogs : [],
    };
  } catch {
    return null;
  }
}

export function saveLocalState(state) {
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function loadLocalPrefs() {
  const defaults = {
    editUnlocked: false,
    activeTab: 'margins',
    accountView: 'all',
    marginFilter: 'all',
    sortBy: 'margin',
    sortDir: 'asc',
    showUnpriced: true,
    profitPeriod: '12m',
    profitIncludeOpen: false,
    profitSubView: 'products',
    profitSortBy: 'profit',
    profitSortDir: 'desc',
    marginsAutoPinTop: true,
    profitsAutoPinTop: true,
    wuAutoPinTop: true,
    planningFilter: 'all',
    planningSortBy: 'priority',
    planningSortDir: 'desc',
    planningStudioTab: 'rules',
    planningStudioCollapsed: false,
    planningAutoPinTop: true,
    planningFloorMargin: null,
    planningCeilingMargin: 65,
    planningMaxMargin: 45,
    planningMaxMarginEnabled: true,
    savedScenarios: [],
  };
  try {
    const raw = localStorage.getItem(LOCAL_PREFS_KEY);
    if (!raw) return defaults;
    return { ...defaults, ...JSON.parse(raw) };
  } catch {
    return defaults;
  }
}

export function saveLocalPrefs(prefs) {
  try {
    localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}
