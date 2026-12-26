/* ==========================================================================
   FINISHED GOODS MARGINS & MULTI-LEVEL BOM ROLLUP ENGINE
   Pure, deterministic JavaScript module (works in Browser + Node.js tests).

   - Verifies 1-level BOM standard costs against Wherefour UI values.
   - Solves multi-level BOM graphs (RM/OH -> WIP -> WIP -> FG) bottom-up
     via Kahn's topological sort, detecting cycles, overrides, and BOM anomalies.
   - Decomposes every WIP and FG cost into exact additive buckets:
     Ingredients, Packaging, Labor-Bakery, Labor-Packaging, Overhead, Unresolved.
   - Supports multi-account / per-customer selling prices (US Foods = Default
     linked to Wherefour `base_price`, plus per-account custom prices sharing
     the exact same Standard Cost and computing individual margins per account).
   - Supports live What-If overrides on ANY Raw Material or Overhead rate
     (recalculates all 189 BOMs in < 2ms) + staged Price & Cost edits.
   ========================================================================== */

export const LABOR_BAKERY_ID = 1238702;
export const LABOR_PACKAGING_ID = 1238704;
export const OVERHEAD_EXPENSES_ID = 1238752;
export const WATER_ID = 1238847;
export const KNOWN_502_ITEM_ID = 1238949;

export const DEFAULT_ACCOUNT_ID = 'usf';

export const DEFAULT_ACCOUNTS = [
  { id: 'usf', name: 'US Foods', shortName: 'USF', isDefault: true, color: '#1d4ed8', wfTierId: 31680 },
  { id: 'sysco', name: 'Sysco', shortName: 'Sysco', isDefault: false, color: '#0891b2', wfTierId: 31682 },
  { id: 'pfg', name: 'PFG', shortName: 'PFG', isDefault: false, color: '#7e22ce', wfTierId: null },
  { id: 'distributor-a', name: 'Local Retail / Direct', shortName: 'Direct', isDefault: false, color: '#157a3c', wfTierId: 31681 },
];

export const DEFAULT_SETTINGS = {
  redThreshold: 40,
  yellowThreshold: 45,
  defaultTargetMargin: 45,
  editPinHash: '',
  adminOnlyAccountIds: [],
  lockedCatalogAccountIds: [],
  wipDecimals: 4,
  fgDecimals: 2,
};

export const DEFAULT_FORECAST_ASSUMPTIONS = {
  elasticity: 0.5,      // Volume drop ratio per +100% price rise (0.5 => -5% vol per +10% price)
  applyToCuts: false,   // Conservative default: price cuts do NOT assume automatic volume gains
  maxHikePct: 0,        // Bulk playbook guardrail max price increase % (0 = No Cap so floor targets reach exact %)
  maxMarginPct: 45,     // Upper margin cap % on bulk raises (0 = No Cap; items already above cap stay untouched)
  itemOverrides: {},    // { [fgId]: { mode: 'auto' | 'keep' | 'drop', elasticity?: number } }
};

/**
 * Project volume change for a single SKU given a baseline & simulated price
 * under linear proportional price sensitivity ("Assume That" function).
 */
export function projectElasticityVolume(baseCases, basePrice, simPrice, elasticity = 0.5, options = {}) {
  const bCases = Math.max(0, Number(baseCases) || 0);
  const bPrice = Math.max(0, Number(basePrice) || 0);
  const sPrice = Math.max(0, Number(simPrice) || 0);
  const ov = options.override || null;
  const applyToCuts = Boolean(options.applyToCuts);
  const globalE = Math.max(0, Number(elasticity) || 0);
  const effE = ov && ov.elasticity != null && Number.isFinite(Number(ov.elasticity))
    ? Math.max(0, Number(ov.elasticity))
    : globalE;

  const priceChangePct = bPrice > 0 ? ((sPrice - bPrice) / bPrice) * 100 : 0;

  if (ov && ov.mode === 'drop') {
    return {
      projectedCases: 0,
      volumeChangePct: bCases > 0 ? -100 : 0,
      priceChangePct,
      mode: 'drop',
      effectiveElasticity: effE,
    };
  }
  if (ov && ov.mode === 'keep') {
    return {
      projectedCases: bCases,
      volumeChangePct: 0,
      priceChangePct,
      mode: 'keep',
      effectiveElasticity: 0,
    };
  }
  if (bCases <= 0 || bPrice <= 0 || Math.abs(sPrice - bPrice) < 0.005 || effE <= 0) {
    return {
      projectedCases: bCases,
      volumeChangePct: 0,
      priceChangePct,
      mode: 'auto',
      effectiveElasticity: effE,
    };
  }

  let volChangePct = 0;
  if (priceChangePct > 0) {
    volChangePct = -Math.min(100, effE * priceChangePct);
  } else if (priceChangePct < 0 && applyToCuts) {
    volChangePct = Math.min(150, effE * Math.abs(priceChangePct));
  }

  const projectedCases = Math.max(0, roundTo(bCases * (1 + volChangePct / 100), 2));
  return {
    projectedCases,
    volumeChangePct: roundTo(volChangePct, 2),
    priceChangePct: roundTo(priceChangePct, 2),
    mode: 'auto',
    effectiveElasticity: effE,
  };
}

/**
 * Compute theoretical profit-maximizing price P* under linear volume sensitivity:
 *   Q(P) = Q0 * (1 - e * (P - P0) / P0)
 *   Pi(P) = (P - C) * Q(P)  =>  P* = 0.5 * (C + P0 * (1 + 1 / e))
 * Clamped to optional maxHikePct / maxCutPct guardrails and never below cost.
 */
export function computeOptimalPriceForItem(basePrice, unitCost, elasticity = 0.5, options = {}) {
  const p0 = Number(basePrice) || 0;
  const c = Math.max(0, Number(unitCost) || 0);
  const e = Math.max(0, Number(elasticity) || 0);
  const maxHikePct = options.maxHikePct != null && Number(options.maxHikePct) > 0 ? Number(options.maxHikePct) : null;
  const maxMarginPct = options.maxMarginPct != null && Number(options.maxMarginPct) > 0 && Number(options.maxMarginPct) < 95 ? Number(options.maxMarginPct) : null;
  const allowCut = Boolean(options.allowCut);
  const maxCutPct = options.maxCutPct != null && Number(options.maxCutPct) > 0 ? Number(options.maxCutPct) : 15;

  if (p0 <= 0) return null;

  let pStar;
  if (e <= 0.0001) {
    // Zero volume loss => highest price allowed by cap (or +20% if uncapped)
    const fallbackPct = maxHikePct ?? 20;
    pStar = p0 * (1 + fallbackPct / 100);
  } else {
    pStar = 0.5 * (c + p0 * (1 + 1 / e));
  }

  // Never suggest a price below cost (would lose money per case)
  if (c > 0 && pStar < c * 1.02) {
    pStar = c * 1.05;
  }

  if (!allowCut && pStar < p0) {
    pStar = p0;
  }
  if (allowCut && pStar < p0) {
    const minP = Math.max(c * 1.05, p0 * (1 - maxCutPct / 100));
    if (pStar < minP) pStar = minP;
  }
  if (pStar > p0) {
    pStar = capUpperPrice(p0, pStar, c, { maxHikePct: maxHikePct || 0, maxMarginPct: maxMarginPct || 0 });
  }

  return roundTo(pStar, 2);
}

export function roundTo(val, decimals = 2) {
  if (val == null || !Number.isFinite(val)) return null;
  const factor = Math.pow(10, decimals);
  return Math.round((val + Math.sign(val) * 1e-12) * factor) / factor;
}

export function priceForMargin(cost, targetMarginPct) {
  if (cost == null || !Number.isFinite(cost) || cost <= 0) return null;
  if (targetMarginPct == null || !Number.isFinite(targetMarginPct) || targetMarginPct >= 99.5) return null;
  const p = cost / (1 - targetMarginPct / 100);
  return roundTo(p, 2);
}

/**
 * Penny-exact minimum selling price that guarantees `marginPct(price, cost) >= targetMarginPct`.
 * Avoids 2-decimal rounding landing at e.g. 39.99% (still red) when targeting 40%.
 */
export function minPriceForMargin(cost, targetMarginPct) {
  const p = priceForMargin(cost, targetMarginPct);
  if (p == null) return null;
  const m = marginPct(p, cost);
  return m != null && m < targetMarginPct ? roundTo(p + 0.01, 2) : p;
}

/**
 * Penny-exact minimum selling price that guarantees `((price - cost) / laborHrsPerCase) >= targetProfitPerHr`.
 * Returns null when `laborHrsPerCase <= 0` or inputs are non-finite.
 */
export function minPriceForProfitPerHr(cost, laborHrsPerCase, targetProfitPerHr) {
  const c = Number(cost);
  const h = Number(laborHrsPerCase);
  const t = Number(targetProfitPerHr);
  if (!Number.isFinite(c) || c < 0 || !Number.isFinite(h) || h <= 1e-9 || !Number.isFinite(t) || t < 0) {
    return null;
  }
  const p = roundTo(c + t * h, 2);
  if (p == null) return null;
  const pph = (p - c) / h;
  return pph + 1e-9 < t ? roundTo(p + 0.01, 2) : p;
}

/**
 * Penny-exact maximum selling price whose margin stays <= maxMarginPct.
 */
export function maxPriceForMargin(cost, maxMarginPct) {
  const p = priceForMargin(cost, maxMarginPct);
  if (p == null) return null;
  const m = marginPct(p, cost);
  return m != null && m > maxMarginPct && p - 0.01 > cost ? roundTo(p - 0.01, 2) : p;
}

/**
 * Apply both upper guardrails (`maxHikePct` and `maxMarginPct`) to a proposed price hike.
 * Items ALREADY at or above `maxMarginPct` at baseline are left untouched (never raised higher,
 * and never cut unless an explicit leveling / lower-margin rule is requested).
 */
export function capUpperPrice(basePrice, targetPrice, cost, options = {}) {
  const bP = Number(basePrice) || 0;
  const tP = Number(targetPrice);
  const c = Math.max(0, Number(cost) || 0);
  if (!Number.isFinite(tP) || bP <= 0 || tP <= bP) return tP;

  let out = tP;
  const maxHikePct = options.maxHikePct != null && Number(options.maxHikePct) > 0 ? Number(options.maxHikePct) : 0;
  const maxMarginPct = options.maxMarginPct != null && Number(options.maxMarginPct) > 0 && Number(options.maxMarginPct) < 95 ? Number(options.maxMarginPct) : 0;

  if (maxMarginPct > 0 && c > 0) {
    const ceilP = maxPriceForMargin(c, maxMarginPct);
    if (ceilP != null) {
      if (bP >= ceilP) return bP; // Already above Max Margin -> leave untouched!
      out = Math.min(out, ceilP);
    }
  }
  if (maxHikePct > 0) {
    out = Math.min(out, bP * (1 + maxHikePct / 100));
  }
  return Math.max(bP, out);
}

export function marginPct(price, cost) {
  if (price == null || cost == null || !Number.isFinite(price) || !Number.isFinite(cost) || price <= 0) {
    return null;
  }
  return ((price - cost) / price) * 100;
}

export function classifyMarginBand(margin, price, settings = DEFAULT_SETTINGS) {
  if (!(price > 0) || margin == null || !Number.isFinite(margin)) return 'unpriced';
  if (margin < 0) return 'negative';
  if (margin < settings.redThreshold) return 'low';
  if (margin < settings.yellowThreshold) return 'watch';
  return 'healthy';
}

/**
 * Synchronize accounts, per-account prices, and per-account purchased catalogs
 * from live Wherefour Price Tiers, Customer tier attachments, and incremental
 * Customer Orders (`recentOrderItems`).
 * Leaves US Foods (default account) linked directly to inventory `base_price`.
 */
export function syncAccountsFromWherefourTiers(
  catalog,
  existingAccounts = DEFAULT_ACCOUNTS,
  existingAccountPrices = {},
  existingAccountCatalogs = {},
  recentOrderItems = [],
  options = {}
) {
  const lockedCatalogSet = new Set(Array.isArray(options?.lockedCatalogAccountIds) ? options.lockedCatalogAccountIds : []);
  const isBogusAccount = (a) => !a || /^(edit|view|show|delete|clone)$/i.test(String(a.name || a.id || '').trim());
  const accounts = structuredClone(existingAccounts && existingAccounts.length ? existingAccounts : DEFAULT_ACCOUNTS)
    .filter((a) => !isBogusAccount(a));
  const accountPrices = structuredClone(existingAccountPrices || {});
  for (const fid of Object.keys(accountPrices)) {
    delete accountPrices[fid]?.edit;
    if (accountPrices[fid] && Object.keys(accountPrices[fid]).length === 0) delete accountPrices[fid];
  }
  const accountCatalogs = {};
  for (const [k, list] of Object.entries(existingAccountCatalogs || {})) {
    if (/^(edit|view|show|delete|clone)$/i.test(k)) continue;
    accountCatalogs[k] = Array.isArray(list) ? [...new Set(list.map(Number).filter(Number.isFinite))] : [];
  }

  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const makeShortName = (full) => {
    const cleaned = String(full || '')
      .replace(/\s+(catering|restaurants?|supper club|food service|wholesale)\s*$/i, '')
      .replace(/\s*-\s*[A-Z][a-z]{3,}$/, '')
      .trim() || String(full || '').trim();
    return cleaned.length > 12 ? cleaned.slice(0, 11) + '…' : cleaned;
  };
  const palette = ['#0891b2', '#7e22ce', '#157a3c', '#ea580c', '#b45309', '#c4185a', '#334155', '#0d9488', '#4f46e5'];

  // Map tierName -> attached customer from catalog.customers (ignoring bogus action labels)
  const tierNameToCustomer = new Map();
  for (const c of catalog.customers || []) {
    if (!c.name || /^(edit|view|show|delete|clone)$/i.test(c.name.trim())) continue;
    for (const tn of c.priceTierNames || []) {
      tierNameToCustomer.set(norm(tn), c);
    }
  }

  const matchOrCreateCustomerAccount = ({ customerId = null, customerName = '', tierId = null, fallbackName = '' }) => {
    const cleanCustName = /^(edit|view|show|delete|clone)$/i.test(String(customerName || '').trim()) ? '' : String(customerName || '').trim();
    const rawName = (cleanCustName || fallbackName || '').trim();
    const searchNorm = norm(rawName);
    if (!searchNorm || searchNorm === 'us foods' || searchNorm === 'usf' || /^(edit|view|show|delete|clone)$/.test(searchNorm)) return null;

    // 1. Direct wfTierId or wfCustomerId match
    let acc = null;
    if (tierId != null) {
      acc = accounts.find((a) => !a.isDefault && Number(a.wfTierId) === Number(tierId));
    }
    if (!acc && customerId != null) {
      acc = accounts.find((a) => !a.isDefault && Number(a.wfCustomerId) === Number(customerId));
    }
    // 2. Name / shortName / initials match
    if (!acc) {
      const initials = searchNorm.split(' ').filter(Boolean).map((w) => w[0]).join('');
      acc = accounts.find((a) => {
        if (a.isDefault) return false;
        const an = norm(a.name);
        const sn = norm(a.shortName);
        return (
          an === searchNorm ||
          sn === searchNorm ||
          (initials.length >= 2 && (sn === initials || norm(a.id) === initials)) ||
          an.includes(searchNorm) ||
          searchNorm.includes(an)
        );
      });
    }

    if (acc) {
      if (tierId != null) acc.wfTierId = Number(tierId);
      if (customerId != null) acc.wfCustomerId = Number(customerId);
      if (acc.name.includes('/') && cleanCustName) {
        acc.name = cleanCustName;
      }
      return acc;
    }

    // 3. Auto-create account for a newly discovered Wherefour Customer / Price Tier
    const slug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || `acct-${tierId || customerId || accounts.length}`;
    const newAcc = {
      id: slug,
      name: rawName,
      shortName: makeShortName(rawName),
      isDefault: false,
      color: palette[accounts.length % palette.length],
      wfTierId: tierId != null ? Number(tierId) : null,
      wfCustomerId: customerId != null ? Number(customerId) : null,
    };
    accounts.push(newAcc);
    return newAcc;
  };

  const findAccountForTier = (tier) => {
    const tId = Number(tier.id);
    const tNorm = norm(tier.name);
    if (tId === 31680 || tNorm === 'usf pricing' || tNorm === 'us foods pricing') return null;
    const attachedCust = tierNameToCustomer.get(tNorm);
    const fallbackName = tier.name.replace(/\s*pricing\s*$/i, '').trim() || tier.name;
    return matchOrCreateCustomerAccount({
      customerId: attachedCust?.id || null,
      customerName: attachedCust?.name || '',
      tierId: tId,
      fallbackName,
    });
  };

  for (const t of catalog.priceTiers || []) {
    if (t.active === false) continue;
    const acc = findAccountForTier(t);
    if (!acc) continue;
    if (!accountCatalogs[acc.id]) accountCatalogs[acc.id] = [];
    const isLockedCatalog = lockedCatalogSet.has(acc.id);
    const catSet = new Set(accountCatalogs[acc.id]);

    // Replace stale synced tier overrides for this live-managed account so removed Wherefour adjustments clear cleanly
    for (const fid of Object.keys(accountPrices)) {
      if (accountPrices[fid] && Object.prototype.hasOwnProperty.call(accountPrices[fid], acc.id)) {
        delete accountPrices[fid][acc.id];
        if (Object.keys(accountPrices[fid]).length === 0) delete accountPrices[fid];
      }
    }

    for (const ov of t.overrides || []) {
      const it = catalog.items?.[ov.invId];
      if (!it || it.retired || it.property !== 'finished_good') continue;
      if (!isLockedCatalog) catSet.add(it.id);
      const bp = Number(it.basePrice) || 0;
      if (bp <= 0) continue;
      let eff = bp;
      if (ov.action === 'subtract') eff = bp - (Number(ov.flat) || 0);
      else if (ov.action === 'add') eff = bp + (Number(ov.flat) || 0);
      if (ov.pct) eff = eff * (1 + Number(ov.pct) / 100);
      eff = roundTo(eff, 2);
      if (eff != null && Math.abs(eff - bp) >= 0.005) {
        if (!accountPrices[it.id]) accountPrices[it.id] = {};
        accountPrices[it.id][acc.id] = eff;
      }
    }
    accountCatalogs[acc.id] = [...catSet];
  }

  // Merge incremental Wherefour Customer Orders into customer accounts & purchased catalogs (skipping manually locked catalogs)
  for (const ord of recentOrderItems || []) {
    const acc = matchOrCreateCustomerAccount({
      customerId: ord.customer_id || null,
      customerName: ord.customer_name || '',
    });
    if (!acc) continue;
    if (!accountCatalogs[acc.id]) accountCatalogs[acc.id] = [];
    if (lockedCatalogSet.has(acc.id)) continue;
    const catSet = new Set(accountCatalogs[acc.id]);
    for (const rawId of ord.item_ids || []) {
      const iid = Number(rawId);
      const it = catalog.items?.[iid];
      if (it && !it.retired && it.property === 'finished_good') {
        catSet.add(iid);
      }
    }
    accountCatalogs[acc.id] = [...catSet];
  }

  return { accounts, accountPrices, accountCatalogs };
}

/**
 * Rebuild a single customer's purchased item IDs strictly from synced salesOrders
 * (ignoring any previously cross-contaminated entries).
 */
export function buildAccountCatalogFromSales(catalog, accounts, salesOrders = [], accountId) {
  const defAcc = accounts.find((a) => a.isDefault) || accounts[0];
  const ids = new Set();
  for (const rawOrd of salesOrders || []) {
    const ord = normalizeSalesOrder(rawOrd);
    if (!ord || ord.st === 'canceled' || !ord.lines.length) continue;
    const acc = resolveOrderAccount(ord, accounts, defAcc);
    if (acc.id !== accountId) continue;
    for (const ln of ord.lines) {
      const it = catalog?.items?.[ln.i];
      if (it && !it.retired && it.property === 'finished_good') {
        ids.add(it.id);
      }
    }
  }
  return [...ids];
}

/**
 * Extract initial non-default per-account prices from Wherefour Price Tiers
 * (non-zero adjustments), leaving US Foods linked directly to inventory `base_price`.
 */
export function extractSeedAccountPrices(catalog, accounts = DEFAULT_ACCOUNTS) {
  return syncAccountsFromWherefourTiers(catalog, accounts, {}, {}).accountPrices;
}

/**
 * Normalize either a raw Wherefour snapshot JSON (`wherefour-fg-margins-snapshot.json`)
 * OR an already-normalized compact catalog object into the canonical catalog format.
 */
export function normalizeCatalog(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid snapshot payload');
  }
  if (raw.format === 'fg-margins-catalog-v1' && raw.items && raw.boms) {
    return raw;
  }

  if (!Array.isArray(raw.inventory_items) || !Array.isArray(raw.boms_detail)) {
    throw new Error('Snapshot missing inventory_items or boms_detail arrays');
  }

  const items = {};
  for (const it of raw.inventory_items) {
    const id = Number(it.id);
    if (!Number.isFinite(id)) continue;
    items[id] = {
      id,
      name: (it.name || '').trim(),
      sku: (it.sku || '').trim(),
      skuRaw: it.sku || '',
      category: it.category_name || it.list_category || '',
      property: it.property || 'raw_material',
      retired: Boolean(it.retired),
      uom: it.unit_of_use || '',
      purchaseUom: it.unit_of_purchase || '',
      purchaseConv: Number(it.purchase_conversion) || 1,
      stdCost: it.standard_cost != null ? Number(it.standard_cost) : 0,
      stdCostRaw: it.standard_cost_raw != null ? String(it.standard_cost_raw) : String(it.standard_cost ?? ''),
      basePrice: it.base_price != null ? Number(it.base_price) : 0,
      basePriceRaw: it.base_price_raw != null ? String(it.base_price_raw) : '',
      rate: it.rate != null ? Number(it.rate) : null,
      http502: it.source === 'detail_page_fallback_edit_502' || id === KNOWN_502_ITEM_ID,
    };
  }

  const boms = {};
  for (const b of raw.boms_detail) {
    const bomId = Number(b.bom_id);
    const resId = Number(b.result_inventory_id);
    if (!Number.isFinite(bomId) || !Number.isFinite(resId)) continue;
    boms[bomId] = {
      bomId,
      versionId: Number(b.bom_version_id) || null,
      name: (b.bom_name || '').trim(),
      resultId: resId,
      yieldQty: Number(b.result_yield_expected) || 0,
      resultUom: b.result_uom || '',
      overrideCost: b.override_standard_cost != null && b.override_standard_cost !== ''
        ? Number(b.override_standard_cost)
        : null,
      uiUnitCost: b.ui_unit_standard_cost != null ? Number(b.ui_unit_standard_cost) : null,
      uiBatchCost: b.ui_batch_standard_cost != null ? Number(b.ui_batch_standard_cost) : null,
      updatedAt: b.versions_history?.[0]?.updated_at || '',
      pulls: (b.pulls || []).map((p) => ({
        invId: Number(p.inventory_id),
        qty: Number(p.count) || 0,
        uom: p.uom || '',
        badge: p.property_badge || '',
      })),
    };
  }

  const details = {};
  const rawDetails = raw.fg_wip_details || {};
  for (const [k, d] of Object.entries(rawDetails)) {
    const id = Number(k);
    if (!Number.isFinite(id) || !d) continue;
    const lots = (d.recent_stock_lots || []).slice(0, 6).map((l) => ({
      date: l.created_at || '',
      lotCode: l.lot_code || '',
      lotCost: l.lot_cost != null ? Number(l.lot_cost) : null,
      onHand: l.on_hand != null ? Number(l.on_hand) : 0,
      unitCost: l.unit_cost != null ? Number(l.unit_cost) : null,
      status: l.status || '',
    }));
    details[id] = {
      onHand: d.on_hand_qty != null ? Number(d.on_hand_qty) : 0,
      onHandUom: d.on_hand_uom || '',
      totalOnHandCost: d.total_on_hand_cost != null ? Number(d.total_on_hand_cost) : null,
      wavgCost: d.weighted_avg_cost != null ? Number(d.weighted_avg_cost) : null,
      lots,
    };
  }

  const nameToId = new Map();
  for (const it of Object.values(items)) {
    if (!it.retired && it.name) nameToId.set(it.name.toLowerCase(), it.id);
  }

  const priceTiers = (raw.price_tiers || []).map((t) => ({
    id: Number(t.id),
    name: t.name || '',
    active: Boolean(t.active),
    totalItems: (t.items || []).length,
    overrides: (t.items || [])
      .map((ti) => ({
        ...ti,
        resolvedId:
          ti.inventory_id != null && Number(ti.inventory_id) > 0
            ? Number(ti.inventory_id)
            : nameToId.get((ti.item_name || '').trim().toLowerCase()),
      }))
      .filter((ti) => ti.resolvedId != null && ((Number(ti.flat_amount) || 0) !== 0 || (Number(ti.percentage) || 0) !== 0))
      .map((ti) => ({
        invId: ti.resolvedId,
        action: ti.action || 'add',
        flat: Number(ti.flat_amount) || 0,
        pct: Number(ti.percentage) || 0,
        text: ti.adjustment_text || '',
      })),
  }));

  // Normalize customers list (with attached price tier names)
  const customers = (raw.customers || []).map((c) => ({
    id: Number(c.id),
    name: (c.name || '').trim(),
    priceTierNames: Array.isArray(c.price_tier_names) ? c.price_tier_names : (c.priceTierNames || []),
  }));

  return {
    format: 'fg-margins-catalog-v1',
    generatedAt: raw.generated_at || new Date().toISOString(),
    tenantUrl: raw.tenant_url || 'https://authenticgourmet.wherefour.com',
    items,
    boms,
    details,
    priceTiers,
    customers,
    lastOrderId: raw.last_order_id ? Number(raw.last_order_id) : (raw.lastOrderId ? Number(raw.lastOrderId) : null),
    salesSyncedOrderId: raw.sales_synced_order_id
      ? Number(raw.sales_synced_order_id)
      : (raw.salesSyncedOrderId ? Number(raw.salesSyncedOrderId) : null),
    errors: raw.errors || [],
  };
}

/**
 * Merge a fast Quick Refresh payload (updated items, price_tiers, customers)
 * onto an existing normalized catalog without losing BOMs or stock details.
 */
export function mergeQuickRefresh(existingCatalog, quickRaw) {
  const next = structuredClone(existingCatalog);
  next.generatedAt = quickRaw.generated_at || new Date().toISOString();
  next.errors = quickRaw.errors || [];

  for (const it of quickRaw.inventory_items || []) {
    const id = Number(it.id);
    if (!Number.isFinite(id)) continue;
    next.items[id] = {
      ...(next.items[id] || {}),
      id,
      name: (it.name || next.items[id]?.name || '').trim(),
      sku: (it.sku || '').trim(),
      skuRaw: it.sku || '',
      category: it.category_name || next.items[id]?.category || '',
      property: it.property || next.items[id]?.property || 'raw_material',
      retired: Boolean(it.retired),
      uom: it.unit_of_use || next.items[id]?.uom || '',
      purchaseUom: it.unit_of_purchase || next.items[id]?.purchaseUom || '',
      purchaseConv: Number(it.purchase_conversion) || next.items[id]?.purchaseConv || 1,
      stdCost: it.standard_cost != null ? Number(it.standard_cost) : 0,
      stdCostRaw: it.standard_cost_raw != null ? String(it.standard_cost_raw) : String(it.standard_cost ?? ''),
      basePrice: it.base_price != null ? Number(it.base_price) : 0,
      basePriceRaw: it.base_price_raw != null ? String(it.base_price_raw) : '',
      rate: it.rate != null ? Number(it.rate) : null,
      http502: it.source === 'detail_page_fallback_edit_502' || id === KNOWN_502_ITEM_ID,
    };
  }

  // Resolve any price tier items missing inventory_id by matching item name
  const nameToId = new Map();
  for (const it of Object.values(next.items)) {
    if (!it.retired) nameToId.set(it.name.toLowerCase(), it.id);
  }

  if (Array.isArray(quickRaw.price_tiers)) {
    next.priceTiers = quickRaw.price_tiers.map((t) => ({
      id: Number(t.id),
      name: t.name || '',
      active: Boolean(t.active),
      totalItems: (t.items || []).length,
      overrides: (t.items || [])
        .map((ti) => ({
          ...ti,
          resolvedId: ti.inventory_id != null ? Number(ti.inventory_id) : nameToId.get((ti.item_name || '').trim().toLowerCase()),
        }))
        .filter((ti) => ti.resolvedId != null && ((Number(ti.flat_amount) || 0) !== 0 || (Number(ti.percentage) || 0) !== 0))
        .map((ti) => ({
          invId: ti.resolvedId,
          action: ti.action || 'add',
          flat: Number(ti.flat_amount) || 0,
          pct: Number(ti.percentage) || 0,
          text: ti.adjustment_text || '',
        })),
    }));
  }

  if (Array.isArray(quickRaw.customers)) {
    next.customers = quickRaw.customers.map((c) => ({
      id: Number(c.id),
      name: (c.name || '').trim(),
      priceTierNames: Array.isArray(c.price_tier_names) ? c.price_tier_names : [],
    }));
  }

  if (quickRaw.last_order_id) {
    next.lastOrderId = Math.max(Number(next.lastOrderId) || 0, Number(quickRaw.last_order_id) || 0) || next.lastOrderId || null;
  }
  if (quickRaw.sales_synced_order_id) {
    next.salesSyncedOrderId =
      Math.max(Number(next.salesSyncedOrderId) || 0, Number(quickRaw.sales_synced_order_id) || 0) ||
      next.salesSyncedOrderId ||
      null;
  }

  return next;
}

/**
 * Core multi-level BOM cost & multi-account margin computation.
 *
 * @param {object} catalog - normalized catalog (`fg-margins-catalog-v1`)
 * @param {object} options
 *   - whatIfCosts: { [invId]: number } — temporary What-If override costs for RM/OH items
 *   - stagedChanges: { [invId]: { basePrice?: number, stdCost?: number } } — staged Wherefour edits
 *   - accounts: Array<{ id, name, shortName, isDefault, color, wfTierId }>
 *   - accountPrices: { [fgId]: { [accountId]: number } } — per-account custom selling prices
 *   - settings: threshold settings
 */
export function computeModel(catalog, options = {}) {
  const whatIfCosts = options.whatIfCosts || {};
  const whatIfPriceDeltas = options.whatIfPriceDeltas || {};
  const whatIfAccountPriceDeltas = options.whatIfAccountPriceDeltas || {};
  const whatIfProductSims = options.whatIfProductSims || {};
  const stagedChanges = options.stagedChanges || {};
  const accounts = (options.accounts && options.accounts.length) ? options.accounts : DEFAULT_ACCOUNTS;
  const accountPrices = options.accountPrices || {};
  const accountCatalogs = options.accountCatalogs || {};
  const ignoredSet = new Set((options.ignoredIds || []).map(Number));
  const settings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };
  const lockedCatalogSet = new Set(Array.isArray(settings.lockedCatalogAccountIds) ? settings.lockedCatalogAccountIds : []);
  const lockedCatalogItemSets = new Map();
  for (const aid of lockedCatalogSet) {
    lockedCatalogItemSets.set(aid, new Set((accountCatalogs[aid] || []).map(Number).filter(Number.isFinite)));
  }

  const defaultAccount = accounts.find((a) => a.isDefault) || accounts[0];
  const accountById = new Map(accounts.map((a) => [a.id, a]));

  const itemsMap = catalog.items || {};
  const bomsMap = catalog.boms || {};
  const detailsMap = catalog.details || {};
  const itemIds = Object.keys(itemsMap).map(Number);

  // Map result_inventory_id -> active BOM(s)
  const bomsByResult = new Map();
  for (const b of Object.values(bomsMap)) {
    const rid = Number(b.resultId);
    if (!bomsByResult.has(rid)) bomsByResult.set(rid, []);
    bomsByResult.get(rid).push(b);
  }

  const activeBomForItem = new Map();
  const multiBomResultIds = new Set();
  for (const [rid, list] of bomsByResult.entries()) {
    if (list.length > 1) multiBomResultIds.add(rid);
    activeBomForItem.set(rid, list[0]);
  }

  // Reverse where-used map & DAG adjacency
  const deps = new Map();
  const revDeps = new Map();
  const directUsedBy = new Map();

  for (const id of itemIds) {
    deps.set(id, new Set());
    revDeps.set(id, new Set());
    directUsedBy.set(id, []);
  }

  for (const b of Object.values(bomsMap)) {
    const rid = Number(b.resultId);
    for (const p of b.pulls) {
      const pid = Number(p.invId);
      if (directUsedBy.has(pid)) {
        directUsedBy.get(pid).push({ bomId: b.bomId, resultId: rid, qty: p.qty, uom: p.uom });
      }
    }
  }

  for (const [rid, b] of activeBomForItem.entries()) {
    const pSet = deps.get(rid);
    if (!pSet) continue;
    for (const p of b.pulls) {
      const pid = Number(p.invId);
      if (itemsMap[pid]) {
        pSet.add(pid);
        revDeps.get(pid).add(rid);
      }
    }
  }

  // Kahn's topological sort (leaves first)
  const inDeg = new Map();
  const queue = [];
  for (const id of itemIds) {
    const d = deps.get(id).size;
    inDeg.set(id, d);
    if (d === 0) queue.push(id);
  }
  queue.sort((a, b) => a - b);

  const topoOrder = [];
  const depth = new Map();
  let qIdx = 0;
  while (qIdx < queue.length) {
    const u = queue[qIdx++];
    topoOrder.push(u);
    const uDeps = deps.get(u);
    if (uDeps.size === 0) {
      depth.set(u, 0);
    } else {
      let maxD = 0;
      for (const p of uDeps) {
        const pd = depth.get(p) || 0;
        if (pd > maxD) maxD = pd;
      }
      depth.set(u, maxD + 1);
    }
    for (const parent of revDeps.get(u)) {
      const nextDeg = inDeg.get(parent) - 1;
      inDeg.set(parent, nextDeg);
      if (nextDeg === 0) queue.push(parent);
    }
  }

  const cycleIds = itemIds.filter((id) => (inDeg.get(id) || 0) > 0);

  // Price tiers lookup by inventory_id
  const tierOverridesByItem = new Map();
  for (const t of catalog.priceTiers || []) {
    for (const ov of t.overrides || []) {
      const iid = Number(ov.invId);
      if (!tierOverridesByItem.has(iid)) tierOverridesByItem.set(iid, []);
      tierOverridesByItem.get(iid).push({ tierId: t.id, tierName: t.name, ...ov });
    }
  }

  // Bottom-up rollup
  const rollup = new Map();
  const hasCostWhatIf = Object.keys(whatIfCosts).length > 0;
  const hasAccountPriceWhatIf = Object.values(whatIfAccountPriceDeltas).some(
    (m) => m && Object.values(m).some((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005)
  );
  const hasWhatIf =
    hasCostWhatIf ||
    hasAccountPriceWhatIf ||
    Object.keys(whatIfPriceDeltas).length > 0 ||
    Object.keys(whatIfProductSims).length > 0;
  const leafUsagePerUnit = new Map();

  for (const id of topoOrder) {
    const it = itemsMap[id];
    const prop = it.property;
    const cat = (it.category || '').toLowerCase();
    const storedStd = Number(it.stdCost) || 0;
    const whatIfLeaf = Object.prototype.hasOwnProperty.call(whatIfCosts, id)
      ? Number(whatIfCosts[id])
      : storedStd;

    const bom = activeBomForItem.get(id);

    if (!bom || !(bom.yieldQty > 0)) {
      const baseComps = { ingredients: 0, packaging: 0, laborBakery: 0, laborPackaging: 0, overhead: 0, unresolved: 0 };
      const wiComps = { ...baseComps };
      let lbHrs = 0;
      let lpHrs = 0;

      const assign = (target, val) => {
        if (id === LABOR_BAKERY_ID) target.laborBakery = val;
        else if (id === LABOR_PACKAGING_ID) target.laborPackaging = val;
        else if (id === OVERHEAD_EXPENSES_ID || id === WATER_ID || prop === 'overhead') target.overhead = val;
        else if (cat === 'packaging') target.packaging = val;
        else if (prop === 'raw_material') target.ingredients = val;
        else target.unresolved = val;
      };

      assign(baseComps, storedStd);
      assign(wiComps, whatIfLeaf);
      if (id === LABOR_BAKERY_ID) lbHrs = 1;
      if (id === LABOR_PACKAGING_ID) lpHrs = 1;

      const leafMap = new Map();
      leafMap.set(id, 1);
      leafUsagePerUnit.set(id, leafMap);

      rollup.set(id, {
        hasBom: false,
        depth: depth.get(id) || 0,
        storedStd,
        wf1LvlUnit: null,
        cascadedUnit: storedStd,
        whatIfUnit: whatIfLeaf,
        cascadedUnit502Frozen: storedStd,
        components: baseComps,
        whatIfComponents: wiComps,
        directLaborUnit: 0,
        laborBakeryHrs: lbHrs,
        laborPackagingHrs: lpHrs,
        hasOverride: false,
        overrideUnit: null,
        wipPullIds: [],
        staleWipPullIds: [],
        retiredPulls: [],
        zeroCostPulls: [],
      });
    } else {
      const yld = bom.yieldQty;
      let batch1Lvl = 0;
      let batchCasc = 0;
      let batchWhatIf = 0;
      let batch502Frozen = 0;
      let directLaborBatch = 0;
      let lbHrsBatch = 0;
      let lpHrsBatch = 0;

      const batchComps = { ingredients: 0, packaging: 0, laborBakery: 0, laborPackaging: 0, overhead: 0, unresolved: 0 };
      const batchWiComps = { ingredients: 0, packaging: 0, laborBakery: 0, laborPackaging: 0, overhead: 0, unresolved: 0 };
      const wipPullIds = [];
      const staleWipPullIds = [];
      const retiredPulls = [];
      const zeroCostPulls = [];
      const myLeafMap = new Map();

      for (const p of bom.pulls) {
        const pid = Number(p.invId);
        const qty = Number(p.qty) || 0;
        const pIt = itemsMap[pid];
        const pRoll = rollup.get(pid);
        if (!pIt || !pRoll) continue;

        const pStored = Number(pIt.stdCost) || 0;
        batch1Lvl += qty * pStored;
        batchCasc += qty * pRoll.cascadedUnit;
        batchWhatIf += qty * pRoll.whatIfUnit;

        const pFrozen = pIt.http502 || (pIt.property === 'work_in_progress' && (pRoll.retiredPulls.length > 0 || pRoll.zeroCostPulls.length > 0))
          ? pStored
          : pRoll.hasBom
            ? roundTo(pRoll.cascadedUnit502Frozen, pIt.property === 'work_in_progress' ? settings.wipDecimals : settings.fgDecimals)
            : pStored;
        batch502Frozen += qty * pFrozen;

        for (const ck of Object.keys(batchComps)) {
          batchComps[ck] += qty * pRoll.components[ck];
          batchWiComps[ck] += qty * pRoll.whatIfComponents[ck];
        }

        if (pid === LABOR_BAKERY_ID || pid === LABOR_PACKAGING_ID) {
          directLaborBatch += qty * pStored;
        }
        lbHrsBatch += qty * pRoll.laborBakeryHrs;
        lpHrsBatch += qty * pRoll.laborPackagingHrs;

        if (pIt.property === 'work_in_progress') {
          wipPullIds.push(pid);
          if (Math.abs(pRoll.cascadedUnit - pStored) >= 0.005) {
            staleWipPullIds.push(pid);
          }
        }
        if (pIt.retired) retiredPulls.push({ id: pid, name: pIt.name, qty, uom: p.uom });
        if (pStored === 0 && pid !== WATER_ID) zeroCostPulls.push({ id: pid, name: pIt.name, qty, uom: p.uom });

        const childLeaves = leafUsagePerUnit.get(pid);
        if (childLeaves) {
          for (const [leafId, leafQty] of childLeaves.entries()) {
            myLeafMap.set(leafId, (myLeafMap.get(leafId) || 0) + (qty * leafQty) / yld);
          }
        }
      }

      leafUsagePerUnit.set(id, myLeafMap);

      const unit1Lvl = batch1Lvl / yld;
      const unitCasc = batchCasc / yld;
      const unitWhatIf = batchWhatIf / yld;
      const unit502Frozen = batch502Frozen / yld;

      const unitComps = {};
      const unitWiComps = {};
      for (const ck of Object.keys(batchComps)) {
        unitComps[ck] = batchComps[ck] / yld;
        unitWiComps[ck] = batchWiComps[ck] / yld;
      }

      rollup.set(id, {
        hasBom: true,
        bomId: bom.bomId,
        bomName: bom.name,
        yieldQty: yld,
        resultUom: bom.resultUom,
        updatedAt: bom.updatedAt,
        depth: depth.get(id) || 1,
        storedStd,
        wf1LvlBatch: batch1Lvl,
        wf1LvlUnit: unit1Lvl,
        uiUnitCost: bom.uiUnitCost,
        uiBatchCost: bom.uiBatchCost,
        cascadedBatch: batchCasc,
        cascadedUnit: unitCasc,
        whatIfUnit: unitWhatIf,
        cascadedUnit502Frozen: unit502Frozen,
        components: unitComps,
        whatIfComponents: unitWiComps,
        directLaborUnit: directLaborBatch / yld,
        laborBakeryHrs: lbHrsBatch / yld,
        laborPackagingHrs: lpHrsBatch / yld,
        hasOverride: bom.overrideCost != null,
        overrideBatch: bom.overrideCost,
        overrideUnit: bom.overrideCost != null ? bom.overrideCost / yld : null,
        wipPullIds,
        staleWipPullIds,
        retiredPulls,
        zeroCostPulls,
      });
    }
  }

  // Build WIP rows
  const wipRows = [];
  for (const id of itemIds) {
    const it = itemsMap[id];
    if (it.retired || it.property !== 'work_in_progress') continue;
    const r = rollup.get(id);
    const det = detailsMap[id] || {};
    const staged = stagedChanges[id] || {};
    const stored = r.storedStd;
    const casc = r.cascadedUnit;
    const delta = r.hasBom ? casc - stored : 0;
    const deltaPct = r.hasBom && stored > 0 ? (delta / stored) * 100 : null;
    const activeParents = (directUsedBy.get(id) || []).filter((u) => itemsMap[u.resultId] && !itemsMap[u.resultId].retired);

    const flags = [];
    if (it.http502) flags.push('EDIT_PAGE_HTTP_502');
    if (multiBomResultIds.has(id)) flags.push('MULTI_BOM');
    if (r.hasOverride) flags.push('BOM_OVERRIDE');
    if (r.retiredPulls.length) flags.push('RETIRED_PULL');
    if (r.zeroCostPulls.length) flags.push('ZERO_COST_PULL');

    let bucket = 'ALIGNED_WIP';
    if (!r.hasBom) bucket = 'NO_ACTIVE_BOM_WIP';
    else if (it.http502) bucket = 'BLOCKED_HTTP_502_WIP';
    else if (flags.length > 0) bucket = 'REVIEW_WIP';
    else if (Math.abs(delta) >= 0.005) bucket = 'UPDATE_WIP_CLEAN';

    wipRows.push({
      id,
      name: it.name,
      sku: it.sku,
      uom: it.uom,
      depth: r.depth,
      bomId: r.bomId || null,
      yieldQty: r.yieldQty || null,
      storedStd: stored,
      storedStdRaw: it.stdCostRaw,
      wf1LvlUnit: r.wf1LvlUnit,
      cascadedUnit: casc,
      whatIfUnit: r.whatIfUnit,
      proposedStd: r.hasBom ? roundTo(casc, settings.wipDecimals) : null,
      stagedStd: staged.stdCost != null ? Number(staged.stdCost) : null,
      delta,
      deltaPct,
      onHand: det.onHand || 0,
      wavgCost: det.wavgCost ?? null,
      usedInCount: activeParents.length,
      usedInNames: activeParents.map((u) => itemsMap[u.resultId].name),
      flags,
      bucket,
      components: r.components,
    });
  }
  wipRows.sort((a, b) => a.name.localeCompare(b.name));

  // Build FG rows + Per-Account Pricing & Individual Margin Rows
  const fgRows = [];
  const accountMarginRows = []; // Expanded per-account margin lines (default US Foods + every custom account price)

  for (const id of itemIds) {
    const it = itemsMap[id];
    if (it.retired || it.property !== 'finished_good') continue;
    const r = rollup.get(id);
    const det = detailsMap[id] || {};
    const staged = stagedChanges[id] || {};
    const bom = activeBomForItem.get(id);

    const stored = r.storedStd;
    // Default account (US Foods) price comes from Wherefour inventory base_price (or staged override)
    const basePrice = Number(it.basePrice) || 0;
    const baseEffectivePrice = staged.basePrice != null ? Number(staged.basePrice) : basePrice;
    const priceDelta = Number.isFinite(Number(whatIfPriceDeltas[id])) ? Number(whatIfPriceDeltas[id]) : 0;
    const rawItemAccDeltas = whatIfAccountPriceDeltas[id] || {};
    const defaultAccDelta = Number.isFinite(Number(rawItemAccDeltas[defaultAccount.id]))
      ? Number(rawItemAccDeltas[defaultAccount.id])
      : 0;
    const totalDefaultDelta = priceDelta + defaultAccDelta;
    const hasPriceDelta = Math.abs(totalDefaultDelta) >= 0.005;
    const effectivePrice =
      baseEffectivePrice > 0
        ? Math.max(0, baseEffectivePrice + totalDefaultDelta)
        : hasPriceDelta
          ? Math.max(0, totalDefaultDelta)
          : 0;
    const trueCost = r.hasBom ? r.cascadedUnit : stored;
    const practicalSyncCost = r.hasBom ? r.cascadedUnit502Frozen : stored;
    let activeCost = hasCostWhatIf ? (r.hasBom ? r.whatIfUnit : stored) : trueCost;
    let comps = hasCostWhatIf ? { ...r.whatIfComponents } : { ...r.components };
    let activeBakeryHrs = r.laborBakeryHrs;
    let activePkgHrs = r.laborPackagingHrs;

    // Apply per-product recipe/yield/labor sandbox overrides globally when present
    const prodSim = whatIfProductSims[id] || null;
    if (prodSim && r.hasBom) {
      const miniModel = {
        rollup,
        activeBomForItem,
        fgRows: [{
          id,
          name: it.name,
          sku: it.sku,
          uom: it.uom,
          bomId: r.bomId || null,
          yieldQty: r.yieldQty || 1,
          resultUom: r.resultUom || it.uom,
          cascadedUnit: trueCost,
          whatIfUnit: activeCost,
          baseEffectivePrice,
          effectivePrice: baseEffectivePrice,
          baseComponents: r.components,
          components: comps,
          baseLaborBakeryHrs: r.laborBakeryHrs,
          baseLaborPackagingHrs: r.laborPackagingHrs,
          laborBakeryHrs: r.laborBakeryHrs,
          laborPackagingHrs: r.laborPackagingHrs,
          accountEntries: [],
        }],
      };
      const sb = computeProductSandbox(catalog, miniModel, id, { ...prodSim, priceDelta: 0 }, null, settings);
      if (sb) {
        activeCost = sb.simCost;
        comps = sb.simComponents;
        activeBakeryHrs = sb.simBakeryHrsPerCase;
        activePkgHrs = sb.simPkgHrsPerCase;
      }
    }

    const deltaVsStored = r.hasBom ? practicalSyncCost - stored : 0;
    const deltaVs1Lvl = r.hasBom && r.wf1LvlUnit != null ? trueCost - r.wf1LvlUnit : 0;
    const deltaPct = r.hasBom && stored > 0 ? (deltaVsStored / stored) * 100 : null;
    const whatIfDelta = hasWhatIf && r.hasBom ? activeCost - trueCost : 0;

    const totalLabor = comps.laborBakery + comps.laborPackaging;
    const mStored = marginPct(basePrice, stored);
    const mTrue = marginPct(baseEffectivePrice, trueCost);
    const mEffective = marginPct(effectivePrice, activeCost);
    const mDrift = mTrue != null && mStored != null ? mTrue - mStored : null;
    const profitUnit = effectivePrice > 0 ? effectivePrice - activeCost : null;
    const laborPctCost = activeCost > 0 ? (totalLabor / activeCost) * 100 : null;
    const laborPctPrice = effectivePrice > 0 ? (totalLabor / effectivePrice) * 100 : null;

    // BOM health checks
    const flags = [];
    const healthIssues = [];
    if (r.hasBom && bom) {
      if (r.components.ingredients === 0 && r.components.unresolved === 0) healthIssues.push('NO_INGREDIENTS');
      if (r.components.packaging === 0 && (r.components.laborBakery + r.components.laborPackaging) === 0) {
        healthIssues.push('NO_PACKAGING_OR_LABOR');
      } else if (r.components.packaging === 0) {
        flags.push('NO_PACKAGING');
      } else if ((r.components.laborBakery + r.components.laborPackaging) === 0) {
        flags.push('NO_LABOR');
      }
      for (const p of bom.pulls) {
        const pIt = itemsMap[p.invId];
        if (pIt && pIt.name.toLowerCase().includes('upc sticker label') && bom.yieldQty > 0) {
          const ratio = p.qty / bom.yieldQty;
          if (ratio < 0.8 || ratio > 1.25) {
            healthIssues.push(`LABEL_YIELD_MISMATCH(${Math.round(p.qty)}_vs_${bom.yieldQty})`);
          }
        }
      }
    }
    if (multiBomResultIds.has(id)) flags.push('MULTI_BOM');
    if (r.hasOverride) flags.push('BOM_OVERRIDE');
    if (r.retiredPulls.length) flags.push('RETIRED_PULL');
    if (r.zeroCostPulls.length) flags.push('ZERO_COST_PULL');
    if (r.wipPullIds.includes(KNOWN_502_ITEM_ID)) flags.push('USES_502_WIP');
    if (basePrice <= 0) flags.push('MISSING_BASE_PRICE');
    if (r.staleWipPullIds.length) flags.push(`STALE_WIPS:${r.staleWipPullIds.length}`);
    for (const hi of healthIssues) flags.push(hi);

    let bucket = 'ALIGNED_FG';
    if (!r.hasBom) bucket = 'NO_ACTIVE_BOM_FG';
    else if (
      flags.includes('BOM_OVERRIDE') ||
      flags.includes('MULTI_BOM') ||
      flags.includes('RETIRED_PULL') ||
      flags.includes('ZERO_COST_PULL') ||
      healthIssues.length > 0
    ) {
      bucket = 'RED_FLAG_REVIEW_FG';
    } else if (flags.includes('USES_502_WIP')) {
      bucket = 'AFFECTED_BY_502_WIP_FG';
    } else if (Math.abs(deltaVsStored) >= 0.005) {
      bucket = 'UPDATE_FG_CLEAN';
    }

    const lots = det.lots || [];
    const latestLot = lots.find((l) => l.unitCost != null) || null;
    const wavgCost = det.wavgCost != null && det.wavgCost > 0 ? det.wavgCost : null;
    const woDiffPct = wavgCost != null && trueCost > 0 ? ((wavgCost - trueCost) / trueCost) * 100 : null;
    const band = classifyMarginBand(mEffective, effectivePrice, settings);

    // Build per-account pricing & individual margin entries for this FG (same standard cost!)
    const rawItemAccPrices = accountPrices[id] || {};
    const customAccountEntries = [];
    for (const [accId, accPriceRaw] of Object.entries(rawItemAccPrices)) {
      if (accId === defaultAccount.id) continue;
      if (lockedCatalogItemSets.has(accId) && !lockedCatalogItemSets.get(accId).has(id)) continue;
      const acc = accountById.get(accId);
      const basePVal = Number(accPriceRaw);
      if (!acc || !Number.isFinite(basePVal) || basePVal <= 0) continue;
      const accSpecificDelta = Number.isFinite(Number(rawItemAccDeltas[accId])) ? Number(rawItemAccDeltas[accId]) : 0;
      const pVal = Math.max(0, basePVal + priceDelta + accSpecificDelta);
      const accMargin = marginPct(pVal, activeCost);
      const accMarginTrue = marginPct(basePVal, trueCost);
      const accProfit = pVal - activeCost;
      const vsDefault = baseEffectivePrice > 0 ? basePVal - baseEffectivePrice : null;
      customAccountEntries.push({
        accountId: acc.id,
        accountName: acc.name,
        shortName: acc.shortName || acc.name,
        color: acc.color || '#334155',
        isDefault: false,
        basePrice: basePVal,
        price: pVal,
        accountPriceDelta: accSpecificDelta,
        cost: activeCost,
        trueCost,
        margin: accMargin,
        marginTrue: accMarginTrue,
        profit: accProfit,
        band: classifyMarginBand(accMargin, pVal, settings),
        vsDefault,
      });
    }
    customAccountEntries.sort((a, b) => (a.margin ?? 999) - (b.margin ?? 999));

    // All pricing entries for this FG (Default US Foods first, then any custom accounts)
    const defaultEntry = {
      accountId: defaultAccount.id,
      accountName: defaultAccount.name,
      shortName: defaultAccount.shortName || defaultAccount.name,
      color: defaultAccount.color || '#1d4ed8',
      isDefault: true,
      price: effectivePrice,
      basePrice: baseEffectivePrice,
      stagedPrice: staged.basePrice != null ? Number(staged.basePrice) : null,
      cost: activeCost,
      trueCost,
      margin: mEffective,
      marginTrue: mTrue,
      profit: profitUnit,
      band,
      vsDefault: 0,
    };
    const allAccountEntries = [defaultEntry, ...customAccountEntries];

    // Check highest selling price across all accounts vs US Foods default
    const pricedEntries = allAccountEntries.filter((e) => e.price > 0);
    const highestPriceEntry = pricedEntries.reduce(
      (best, cur) => (!best || cur.price > best.price ? cur : best),
      null
    );
    const lowestMarginEntry = pricedEntries.reduce(
      (worst, cur) => (cur.margin != null && (!worst || cur.margin < worst.margin) ? cur : worst),
      null
    );
    const hasHigherNonDefaultPrice =
      highestPriceEntry != null &&
      !highestPriceEntry.isDefault &&
      effectivePrice > 0 &&
      highestPriceEntry.price - effectivePrice >= 0.01;

    const fgRow = {
      id,
      name: it.name,
      sku: it.sku,
      uom: it.uom,
      depth: r.depth,
      bomId: r.bomId || null,
      yieldQty: r.yieldQty || null,
      resultUom: r.resultUom || it.uom,
      updatedAt: r.updatedAt || '',
      basePrice,
      baseEffectivePrice,
      whatIfPriceDelta: priceDelta,
      whatIfAccountPriceDeltas: rawItemAccDeltas,
      hasAccountPriceSim: Object.values(rawItemAccDeltas).some((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005),
      hasProductSim: Boolean(prodSim),
      stagedPrice: staged.basePrice != null ? Number(staged.basePrice) : null,
      effectivePrice,
      storedStd: stored,
      storedStdRaw: it.stdCostRaw,
      wf1LvlUnit: r.wf1LvlUnit,
      cascadedUnit: trueCost,
      whatIfUnit: activeCost,
      cascadedUnit502Frozen: r.cascadedUnit502Frozen,
      proposedStd: r.hasBom ? roundTo(practicalSyncCost, settings.fgDecimals) : null,
      stagedStd: staged.stdCost != null ? Number(staged.stdCost) : null,
      overrideUnit: r.overrideUnit,
      deltaVsStored,
      deltaVs1Lvl,
      deltaPct,
      whatIfDelta,
      marginStored: mStored,
      marginTrue: mTrue,
      marginEffective: mEffective,
      marginDrift: mDrift,
      profitUnit,
      band,
      baseComponents: r.components,
      components: comps,
      totalLabor,
      laborPctCost,
      laborPctPrice,
      baseLaborBakeryHrs: r.laborBakeryHrs,
      baseLaborPackagingHrs: r.laborPackagingHrs,
      laborBakeryHrs: activeBakeryHrs,
      laborPackagingHrs: activePkgHrs,
      totalLaborHrs: activeBakeryHrs + activePkgHrs,
      onHand: det.onHand || 0,
      totalOnHandCost: det.totalOnHandCost ?? null,
      wavgCost,
      woDiffPct,
      latestLot,
      lots,
      staleWipNames: r.staleWipPullIds.map((wid) => itemsMap[wid]?.name || `#${wid}`),
      tierOverrides: tierOverridesByItem.get(id) || [],
      accountEntries: allAccountEntries,
      customAccounts: customAccountEntries,
      highestPriceEntry,
      lowestMarginEntry,
      hasHigherNonDefaultPrice,
      flags,
      healthIssues,
      bucket,
      isIgnored: ignoredSet.has(id),
      isStale: r.hasBom && Math.abs(deltaVsStored) >= 0.005,
      isStaged: staged.basePrice != null || staged.stdCost != null,
    };
    fgRows.push(fgRow);

    // Emit expanded per-account rows (default account + each custom account price)
    for (const ae of allAccountEntries) {
      accountMarginRows.push({
        rowKey: `${id}:${ae.accountId}`,
        fgId: id,
        fg: fgRow,
        accountId: ae.accountId,
        accountName: ae.accountName,
        accountShort: ae.shortName,
        accountColor: ae.color,
        isDefaultAccount: ae.isDefault,
        isCustomPrice: !ae.isDefault,
        price: ae.price,
        cost: activeCost,
        margin: ae.margin,
        profit: ae.profit,
        band: ae.band,
        vsDefault: ae.vsDefault,
      });
    }
  }

  fgRows.sort((a, b) => {
    const ma = a.marginEffective == null ? 9999 : a.marginEffective;
    const mb = b.marginEffective == null ? 9999 : b.marginEffective;
    return ma - mb;
  });

  accountMarginRows.sort((a, b) => {
    const ma = a.margin == null ? 9999 : a.margin;
    const mb = b.margin == null ? 9999 : b.margin;
    return ma - mb;
  });

  // Compute RM & Overhead exposure index
  const leafItems = [];
  for (const id of itemIds) {
    const it = itemsMap[id];
    if (it.retired) continue;
    if (it.property !== 'raw_material' && it.property !== 'overhead') continue;

    const impactedFgs = [];
    let totalCostExposure = 0;
    for (const fg of fgRows) {
      const lm = leafUsagePerUnit.get(fg.id);
      if (lm && lm.has(id)) {
        const qtyPerCase = lm.get(id);
        const costPerCase = qtyPerCase * (Number(it.stdCost) || 0);
        impactedFgs.push({
          fgId: fg.id,
          name: fg.name,
          sku: fg.sku,
          qtyPerCase,
          costPerCase,
          fgBasePrice: fg.basePrice,
          fgMargin: fg.marginEffective,
        });
        totalCostExposure += costPerCase;
      }
    }
    impactedFgs.sort((a, b) => b.costPerCase - a.costPerCase);

    const currentCost = Number(it.stdCost) || 0;
    const simCost = Object.prototype.hasOwnProperty.call(whatIfCosts, id) ? Number(whatIfCosts[id]) : currentCost;

    leafItems.push({
      id,
      name: it.name,
      sku: it.sku,
      category: it.category,
      property: it.property,
      uom: it.uom,
      purchaseUom: it.purchaseUom,
      purchaseConv: it.purchaseConv,
      stdCost: currentCost,
      simCost,
      isOverridden: Object.prototype.hasOwnProperty.call(whatIfCosts, id),
      usedInFgCount: impactedFgs.length,
      totalCostPerCaseSum: totalCostExposure,
      impactedFgs,
    });
  }
  leafItems.sort((a, b) => b.totalCostPerCaseSum - a.totalCostPerCaseSum);

  // KPIs (exclude ignored experimental/inactive FGs from primary KPIs!)
  const activeFgs = fgRows.filter((f) => !f.isIgnored);
  const pricedFgs = activeFgs.filter((f) => f.effectivePrice > 0 && f.bomId && f.bucket !== 'RED_FLAG_REVIEW_FG');
  const avgMargin = pricedFgs.length
    ? pricedFgs.reduce((acc, f) => acc + (f.marginEffective || 0), 0) / pricedFgs.length
    : null;
  const avgLaborPct = pricedFgs.length
    ? pricedFgs.reduce((acc, f) => acc + (f.laborPctCost || 0), 0) / pricedFgs.length
    : null;

  const customAccountPriceCount = activeFgs.reduce((acc, f) => acc + f.customAccounts.length, 0);

  const kpis = {
    totalFgs: activeFgs.length,
    ignoredCount: fgRows.length - activeFgs.length,
    pricedFgs: pricedFgs.length,
    avgMargin,
    avgLaborPct,
    negativeCount: pricedFgs.filter((f) => f.marginEffective < 0).length,
    lowCount: pricedFgs.filter((f) => f.marginEffective < settings.redThreshold).length,
    watchCount: pricedFgs.filter((f) => f.marginEffective >= settings.redThreshold && f.marginEffective < settings.yellowThreshold).length,
    healthyCount: pricedFgs.filter((f) => f.marginEffective >= settings.yellowThreshold).length,
    missingPriceCount: activeFgs.filter((f) => f.basePrice <= 0).length,
    staleWipCleanCount: wipRows.filter((w) => w.bucket === 'UPDATE_WIP_CLEAN').length,
    staleFgCleanCount: activeFgs.filter((f) => f.bucket === 'UPDATE_FG_CLEAN').length,
    redFlagFgCount: activeFgs.filter((f) => f.bucket === 'RED_FLAG_REVIEW_FG').length,
    noBomFgCount: activeFgs.filter((f) => f.bucket === 'NO_ACTIVE_BOM_FG').length,
    totalOnHandValue: activeFgs.reduce((acc, f) => acc + (f.totalOnHandCost || 0), 0),
    customAccountPriceCount,
    stagedCount: Object.keys(stagedChanges).filter((k) => {
      const s = stagedChanges[k];
      return s && (s.basePrice != null || s.stdCost != null);
    }).length,
  };

  return {
    fgRows,
    accountMarginRows,
    wipRows,
    leafItems,
    leafUsagePerUnit,
    accounts,
    accountCatalogs,
    defaultAccount,
    rollup,
    activeBomForItem,
    directUsedBy,
    kpis,
    cycleIds,
    hasWhatIf,
  };
}

/**
 * Helper: resolve display price & margin for an FG under any account view mode:
 *   - 'usf' (default): uses US Foods / Wherefour base_price
 *   - specific accountId: uses that account's custom price if set, else falls back to US Foods default
 */
export function resolveFgForAccount(fg, accountId, settings = DEFAULT_SETTINGS) {
  if (!accountId || accountId === DEFAULT_ACCOUNT_ID || accountId === 'all') {
    return {
      price: fg.effectivePrice,
      basePrice: fg.baseEffectivePrice ?? fg.effectivePrice,
      isCustom: false,
      isFallback: false,
      margin: fg.marginEffective,
      profit: fg.profitUnit,
      band: fg.band,
      vsDefault: 0,
    };
  }
  const match = fg.customAccounts.find((a) => a.accountId === accountId);
  if (match) {
    return {
      price: match.price,
      basePrice: match.basePrice ?? match.price,
      isCustom: true,
      isFallback: false,
      margin: match.margin,
      profit: match.profit,
      band: match.band,
      vsDefault: match.vsDefault,
    };
  }
  const accDelta = Number(fg.whatIfAccountPriceDeltas?.[accountId]) || 0;
  if (Math.abs(accDelta) >= 0.005) {
    const baseP = fg.baseEffectivePrice ?? fg.effectivePrice ?? 0;
    const simP = Math.max(0, baseP + (Number(fg.whatIfPriceDelta) || 0) + accDelta);
    const c = fg.whatIfUnit ?? fg.cascadedUnit ?? 0;
    const m = marginPct(simP, c);
    return {
      price: simP,
      basePrice: baseP,
      isCustom: false,
      isFallback: true,
      margin: m,
      profit: simP > 0 ? simP - c : null,
      band: classifyMarginBand(m, simP, settings),
      vsDefault: 0,
    };
  }
  return {
    price: fg.effectivePrice,
    basePrice: fg.baseEffectivePrice ?? fg.effectivePrice,
    isCustom: false,
    isFallback: true,
    margin: fg.marginEffective,
    profit: fg.profitUnit,
    band: fg.band,
    vsDefault: 0,
  };
}

/**
 * Build an expandable recursive BOM tree for a given inventory item (FG or WIP).
 */
export function buildBomTree(catalog, model, invId, scaleFactor = 1, visited = new Set()) {
  const id = Number(invId);
  const it = catalog.items[id];
  const r = model.rollup.get(id);
  const bom = model.activeBomForItem.get(id);
  if (!it || !r) return null;

  const node = {
    id,
    name: it.name,
    sku: it.sku,
    property: it.property,
    category: it.category,
    uom: it.uom,
    retired: it.retired,
    http502: Boolean(it.http502),
    storedStd: r.storedStd,
    cascadedUnit: r.cascadedUnit,
    whatIfUnit: r.whatIfUnit,
    hasBom: r.hasBom,
    bomId: r.bomId || null,
    yieldQty: bom?.yieldQty || 1,
    resultUom: bom?.resultUom || it.uom,
    overrideBatch: bom?.overrideCost ?? null,
    children: [],
  };

  if (bom && bom.yieldQty > 0 && !visited.has(id)) {
    const nextVisited = new Set(visited);
    nextVisited.add(id);
    for (const p of bom.pulls) {
      const pid = Number(p.invId);
      const pIt = catalog.items[pid];
      const pRoll = model.rollup.get(pid);
      if (!pIt || !pRoll) continue;
      const qtyPerParentUnit = p.qty / bom.yieldQty;
      const effectiveQty = qtyPerParentUnit * scaleFactor;
      const childNode = buildBomTree(catalog, model, pid, effectiveQty, nextVisited);
      node.children.push({
        ...childNode,
        pullQtyBatch: p.qty,
        pullUom: p.uom,
        pullQtyPerRootUnit: effectiveQty,
        lineCostStoredPerRoot: effectiveQty * pRoll.storedStd,
        lineCostCascadedPerRoot: effectiveQty * pRoll.cascadedUnit,
        lineCostWhatIfPerRoot: effectiveQty * pRoll.whatIfUnit,
        lineCostBatch: p.qty * pRoll.cascadedUnit,
        isStaleWip: pIt.property === 'work_in_progress' && Math.abs(pRoll.cascadedUnit - pRoll.storedStd) >= 0.005,
      });
    }
    node.children.sort((a, b) => b.lineCostWhatIfPerRoot - a.lineCostWhatIfPerRoot);
  }

  return node;
}

/**
 * Build a strictly topologically ordered Wherefour Push Queue from `stagedChanges`:
 *   Phase 1: WIP Standard Costs (depth ascending, 4 decimals)
 *   Phase 2: FG Standard Costs (depth ascending, 2 decimals, combined with base_price if both staged)
 *   Phase 3: FG Base Prices (US Foods default base_price, 2 decimals)
 */
export function buildPushPlan(catalog, model, stagedChanges, settings = DEFAULT_SETTINGS) {
  const phase1WipStd = [];
  const phase2FgStd = [];
  const phase3FgPrice = [];

  const entries = Object.entries(stagedChanges || {})
    .map(([k, v]) => ({ id: Number(k), ...v }))
    .filter((e) => Number.isFinite(e.id) && catalog.items[e.id] && (e.stdCost != null || e.basePrice != null));

  for (const e of entries) {
    const it = catalog.items[e.id];
    const r = model.rollup.get(e.id);
    if (it.http502) continue;

    if (it.property === 'work_in_progress' && e.stdCost != null) {
      const target = roundTo(Number(e.stdCost), settings.wipDecimals);
      if (Math.abs(target - (it.stdCost || 0)) >= 0.0001) {
        phase1WipStd.push({
          phase: 1,
          kind: 'wip_std_cost',
          id: e.id,
          name: it.name,
          sku: it.sku,
          depth: r?.depth || 1,
          oldStdCost: it.stdCost,
          newStdCost: target,
          newStdCostStr: target.toFixed(settings.wipDecimals),
          oldBasePrice: it.basePrice,
          newBasePrice: null,
          newBasePriceStr: null,
        });
      }
    } else if (it.property === 'finished_good') {
      const hasStd = e.stdCost != null && Math.abs(roundTo(Number(e.stdCost), settings.fgDecimals) - (it.stdCost || 0)) >= 0.005;
      const hasPrice = e.basePrice != null && Math.abs(roundTo(Number(e.basePrice), 2) - (it.basePrice || 0)) >= 0.005;
      if (hasStd) {
        const targetStd = roundTo(Number(e.stdCost), settings.fgDecimals);
        const targetPrice = hasPrice ? roundTo(Number(e.basePrice), 2) : null;
        phase2FgStd.push({
          phase: 2,
          kind: hasPrice ? 'fg_std_and_price' : 'fg_std_cost',
          id: e.id,
          name: it.name,
          sku: it.sku,
          depth: r?.depth || 1,
          oldStdCost: it.stdCost,
          newStdCost: targetStd,
          newStdCostStr: targetStd.toFixed(settings.fgDecimals),
          oldBasePrice: it.basePrice,
          newBasePrice: targetPrice,
          newBasePriceStr: targetPrice != null ? targetPrice.toFixed(2) : null,
        });
      } else if (hasPrice) {
        const targetPrice = roundTo(Number(e.basePrice), 2);
        phase3FgPrice.push({
          phase: 3,
          kind: 'fg_base_price',
          id: e.id,
          name: it.name,
          sku: it.sku,
          depth: r?.depth || 1,
          oldStdCost: it.stdCost,
          newStdCost: null,
          newStdCostStr: null,
          oldBasePrice: it.basePrice,
          newBasePrice: targetPrice,
          newBasePriceStr: targetPrice.toFixed(2),
        });
      }
    }
  }

  phase1WipStd.sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name));
  phase2FgStd.sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name));
  phase3FgPrice.sort((a, b) => a.name.localeCompare(b.name));

  return {
    generatedAt: new Date().toISOString(),
    tenantUrl: catalog.tenantUrl || 'https://authenticgourmet.wherefour.com',
    phase1WipStd,
    phase2FgStd,
    phase3FgPrice,
    allSteps: [...phase1WipStd, ...phase2FgStd, ...phase3FgPrice],
  };
}

/**
 * Create a lightweight historical snapshot summary for Firebase RTDB.
 */
export function buildHistoryEntry(catalog, model, label = 'Wherefour Pull') {
  const items = {};
  for (const fg of model.fgRows) {
    items[fg.id] = {
      p: roundTo(fg.basePrice, 2),
      sc: roundTo(fg.storedStd, 2),
      tc: roundTo(fg.cascadedUnit, 2),
      m: fg.marginTrue != null ? roundTo(fg.marginTrue, 1) : null,
      l: fg.laborPctCost != null ? roundTo(fg.laborPctCost, 0) : null,
    };
  }
  return {
    id: 'snap_' + Date.now().toString(36),
    at: catalog.generatedAt || new Date().toISOString(),
    label,
    kpis: {
      avgMargin: model.kpis.avgMargin != null ? roundTo(model.kpis.avgMargin, 1) : null,
      lowCount: model.kpis.lowCount,
      negativeCount: model.kpis.negativeCount,
      staleWips: model.kpis.staleWipCleanCount,
      staleFgs: model.kpis.staleFgCleanCount,
      pricedFgs: model.kpis.pricedFgs,
    },
    items,
  };
}

/* ==========================================================================
   SALES ORDERS NORMALIZATION, CSV IMPORT & PROFIT ANALYTICS ENGINE
   ========================================================================== */

export function normalizeOrderStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'complete';
  if (s.includes('cancel')) return 'canceled';
  if (s.includes('archiv')) return 'archived';
  if (s.includes('complet') || s.includes('ship') || s.includes('deliver') || s.includes('invoic') || s.includes('clos')) return 'complete';
  if (s.includes('open') || s.includes('progress')) return 'open';
  if (s.includes('pend') || s.includes('draft') || s.includes('hold')) return 'pending';
  return s;
}

export function normalizeIsoDate(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '--' || s === '-') return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  if (!m) return '';
  const mm = m[1].padStart(2, '0');
  const dd = m[2].padStart(2, '0');
  const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${yr}-${mm}-${dd}`;
}

export function normalizeSalesOrder(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = Number(raw.id ?? raw.order_id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const st = normalizeOrderStatus(raw.st ?? raw.status);
  const dt = normalizeIsoDate(raw.dt ?? raw.order_date);
  const sd = normalizeIsoDate(raw.sd ?? raw.ship_date);
  const rawLines = Array.isArray(raw.lines) ? raw.lines : [];
  const lines = [];
  for (const ln of rawLines) {
    if (!ln || typeof ln !== 'object') continue;
    const invId = Number(ln.i ?? ln.invId ?? ln.inventory_id);
    const qty = Number(ln.q ?? ln.qty ?? ln.count);
    const priceRaw = ln.p ?? ln.unitPrice ?? ln.unit_price;
    const price = priceRaw != null && priceRaw !== '' && Number.isFinite(Number(priceRaw)) ? Number(priceRaw) : null;
    if (!Number.isFinite(invId) || invId <= 0 || !Number.isFinite(qty) || qty <= 0) continue;
    lines.push({
      i: invId,
      q: roundTo(qty, 3),
      p: price != null ? roundTo(price, 4) : null,
    });
  }
  const out = {
    id,
    no: String(raw.no ?? raw.order_number ?? '').trim(),
    dt,
    st,
    cid: raw.cid != null ? Number(raw.cid) : (raw.customer_id != null ? Number(raw.customer_id) : null),
    cn: String(raw.cn ?? raw.customer_name ?? '').trim(),
    lines,
  };
  if (sd && sd !== dt) out.sd = sd;
  return out;
}

/**
 * Merge incoming Wherefour sales orders into existing stored orders by order ID.
 * Replaces updated statuses/lines (e.g. Pending -> Complete) and drops canceled orders.
 */
export function mergeSalesOrders(existingOrders = [], incomingOrders = []) {
  const byId = new Map();
  for (const raw of existingOrders || []) {
    const o = normalizeSalesOrder(raw);
    if (o && o.st !== 'canceled') byId.set(o.id, o);
  }
  for (const raw of incomingOrders || []) {
    const o = normalizeSalesOrder(raw);
    if (!o) continue;
    if (o.st === 'canceled') {
      byId.delete(o.id);
    } else if (o.lines.length > 0) {
      byId.set(o.id, o);
    }
  }
  return [...byId.values()].sort((a, b) => {
    const da = a.dt || a.sd || '';
    const db = b.dt || b.sd || '';
    if (da !== db) return db.localeCompare(da);
    return b.id - a.id;
  });
}

/**
 * Parse a Wherefour Orders / Invoices / Shipments CSV export into compact salesOrders.
 */
export function parseWherefourOrdersCsv(csvText, catalog) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length) {
    row.push(field);
    if (row.some((c) => c.trim() !== '')) rows.push(row);
  }
  if (rows.length < 2) throw new Error('CSV appears empty or missing header row.');

  const headers = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const findCol = (...patterns) => {
    for (const pat of patterns) {
      const idx = headers.findIndex((h) => (pat instanceof RegExp ? pat.test(h) : h === pat || h.includes(pat)));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const idxOrderNo = findCol(/^order\s*(#|no\.?|number)$/, 'order number', 'order #', 'invoice #', 'invoice number');
  const idxOrderId = findCol('order id', 'id');
  const idxCustomer = findCol('customer name', 'customer', 'company');
  const idxStatus = findCol('order status', 'status');
  const idxDate = findCol('order date', 'invoice date', 'ship date', 'date');
  const idxShipDate = findCol('ship date', 'shipped date');
  const idxSku = findCol('inventory sku', 'item sku', 'sku', 'vendor pn');
  const idxItem = findCol('inventory item', 'item name', 'product', 'item', 'name');
  const idxQty = findCol('quantity', 'qty', 'count', 'ordered', 'shipped', 'cases');
  const idxUnitPrice = findCol('unit price', 'override unit price', 'price per', 'price');
  const idxLineTotal = findCol('line total', 'extended', 'subtotal', 'amount');

  if (idxQty < 0 || (idxSku < 0 && idxItem < 0)) {
    throw new Error('Could not find required Item/SKU and Quantity columns in CSV.');
  }

  const skuMap = new Map();
  const nameMap = new Map();
  for (const it of Object.values(catalog?.items || {})) {
    if (it.retired) continue;
    const sk = String(it.sku || '').trim().toLowerCase();
    if (sk) skuMap.set(sk, it.id);
    const nm = String(it.name || '').trim().toLowerCase();
    if (nm) nameMap.set(nm, it.id);
  }

  const parseNum = (s) => {
    const clean = String(s || '').replace(/[$,\s]/g, '');
    if (!clean) return null;
    const n = Number(clean);
    return Number.isFinite(n) ? n : null;
  };

  const orderMap = new Map();
  let matchedLines = 0;
  let unmatchedLines = 0;

  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r];
    const status = idxStatus >= 0 ? normalizeOrderStatus(cols[idxStatus]) : 'complete';
    if (status === 'canceled') continue;

    const skuKey = idxSku >= 0 ? String(cols[idxSku] || '').trim().toLowerCase() : '';
    const itemKey = idxItem >= 0 ? String(cols[idxItem] || '').trim().toLowerCase() : '';
    const invId = (skuKey && skuMap.get(skuKey)) || (itemKey && nameMap.get(itemKey)) || null;
    const qty = parseNum(cols[idxQty]);
    if (!invId || !(qty > 0)) {
      unmatchedLines++;
      continue;
    }

    let unitPrice = idxUnitPrice >= 0 ? parseNum(cols[idxUnitPrice]) : null;
    if (unitPrice == null && idxLineTotal >= 0) {
      const lt = parseNum(cols[idxLineTotal]);
      if (lt != null && qty > 0) unitPrice = lt / qty;
    }

    const orderNo = idxOrderNo >= 0 ? String(cols[idxOrderNo] || '').trim() : '';
    const custName = idxCustomer >= 0 ? String(cols[idxCustomer] || '').trim() : 'US Foods';
    const dt = idxDate >= 0 ? normalizeIsoDate(cols[idxDate]) : '';
    const sd = idxShipDate >= 0 ? normalizeIsoDate(cols[idxShipDate]) : '';
    const key = orderNo || `${custName}|${dt}|${r}`;

    if (!orderMap.has(key)) {
      const explicitId = idxOrderId >= 0 ? parseNum(cols[idxOrderId]) : null;
      const numericFromNo = orderNo.match(/\d+/) ? Number(orderNo.match(/\d+/)[0]) : null;
      // Offset synthetic CSV IDs into a stable high range only if no real order ID exists
      let id = explicitId && explicitId > 0 ? explicitId : (numericFromNo ? 90000000 + numericFromNo : 95000000 + orderMap.size + 1);
      orderMap.set(key, {
        id,
        no: orderNo,
        dt,
        sd: sd && sd !== dt ? sd : undefined,
        st: status,
        cid: null,
        cn: custName,
        lines: [],
      });
    }
    orderMap.get(key).lines.push({
      i: invId,
      q: roundTo(qty, 3),
      p: unitPrice != null ? roundTo(unitPrice, 4) : null,
    });
    matchedLines++;
  }

  return {
    orders: [...orderMap.values()],
    matchedLines,
    unmatchedLines,
  };
}

function normAcctStr(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function resolveOrderAccount(order, accounts = DEFAULT_ACCOUNTS, defaultAccount = null) {
  const defAcc = defaultAccount || accounts.find((a) => a.isDefault) || accounts[0] || DEFAULT_ACCOUNTS[0];
  const cnNorm = normAcctStr(order?.cn);

  if (cnNorm === 'us foods' || cnNorm === 'usf') return defAcc;

  if (order?.cid != null) {
    const byCid = accounts.find((a) => !a.isDefault && Number(a.wfCustomerId) === Number(order.cid));
    if (byCid) return byCid;
  }

  if (cnNorm) {
    const initials = cnNorm.split(' ').filter(Boolean).map((w) => w[0]).join('');
    const byName = accounts.find((a) => {
      if (a.isDefault) return false;
      const an = normAcctStr(a.name);
      const sn = normAcctStr(a.shortName);
      return (
        an === cnNorm ||
        sn === cnNorm ||
        (initials.length >= 2 && (sn === initials || normAcctStr(a.id) === initials)) ||
        (an && (an.includes(cnNorm) || cnNorm.includes(an)))
      );
    });
    if (byName) return byName;

    const slug = cnNorm.replace(/\s+/g, '-').slice(0, 20) || 'other';
    return {
      id: `cust-${slug}`,
      name: order.cn || 'Other Customer',
      shortName: (order.cn || 'Other').slice(0, 12),
      color: '#64748b',
      isDefault: false,
      isAdHoc: true,
    };
  }

  return defAcc;
}

function computePeriodCutoffIso(period, nowDate = new Date()) {
  if (!period || period === 'all') return '';
  const d = new Date(nowDate.getTime());
  if (period === '30d') {
    d.setDate(d.getDate() - 30);
  } else if (period === '90d') {
    d.setDate(d.getDate() - 90);
  } else if (period === 'ytd') {
    d.setMonth(0, 1);
  } else if (period === '12m') {
    d.setFullYear(d.getFullYear() - 1);
  } else {
    return '';
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatMonthLabel(ym) {
  const [y, m] = String(ym || '').split('-');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const mi = Number(m) - 1;
  if (!y || mi < 0 || mi > 11) return ym;
  return `${months[mi]} '${y.slice(-2)}`;
}

/**
 * Compute real volume-weighted Profits, Blended Gross Margin, Margin Band Mix,
 * Top Money Makers vs Margin Drags, Customer Profitability, and Monthly Trend.
 *
 * Uses actual billed order prices against current True Cascaded BOM Cost
 * (automatically reflecting live What-If overrides!).
 */
export function computeProfitsModel(catalog, model, salesOrders = [], options = {}) {
  const period = options.period || '12m';
  const includeOpen = Boolean(options.includeOpen);
  const accountView = options.accountView || 'all';
  const hiddenAccountSet = new Set(options.hiddenAccountIds || []);
  const whatIfCosts = options.whatIfCosts || {};
  const whatIfPriceDeltas = options.whatIfPriceDeltas || {};
  const whatIfAccountPriceDeltas = options.whatIfAccountPriceDeltas || {};
  const whatIfProductSims = options.whatIfProductSims || {};
  const forecastAssumptions = options.forecastAssumptions || null;
  const hasGlobalPriceWhatIf = Object.values(whatIfPriceDeltas).some((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005);
  const hasAcctPriceWhatIf = Object.values(whatIfAccountPriceDeltas).some(
    (m) => m && Object.values(m).some((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005)
  );
  const hasPriceWhatIf = hasGlobalPriceWhatIf || hasAcctPriceWhatIf;
  const hasDropOverride = Boolean(
    forecastAssumptions?.itemOverrides &&
    Object.values(forecastAssumptions.itemOverrides).some((ov) => ov && ov.mode === 'drop')
  );
  const settings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };
  const nowDate = options.nowDate ? new Date(options.nowDate) : new Date();

  const accounts = model?.accounts || DEFAULT_ACCOUNTS;
  const defaultAccount = model?.defaultAccount || accounts.find((a) => a.isDefault) || accounts[0];
  const fgById = new Map((model?.fgRows || []).map((f) => [f.id, f]));

  const cutoffIso = computePeriodCutoffIso(period, nowDate);
  const ordersList = Array.isArray(salesOrders) ? salesOrders : [];

  let orderCount = 0;
  let openOrderCountInWindow = 0;
  let completeOrderCountInWindow = 0;
  let totalCases = 0;
  let baseTotalCases = 0;
  let totalRevenue = 0;
  let baseTotalRevenue = 0;
  let totalCogs = 0;
  let baseTotalCogs = 0;
  let totalLaborHours = 0;
  let baseTotalLaborHours = 0;
  let totalLaborCost = 0;
  let fallbackPriceLines = 0;
  let skippedNonFgLines = 0;
  let minDate = '';
  let maxDate = '';

  const prodAgg = new Map();
  const custAgg = new Map();
  const monthAgg = new Map();

  for (const rawOrd of ordersList) {
    const ord = normalizeSalesOrder(rawOrd);
    if (!ord || ord.st === 'canceled' || !ord.lines.length) continue;

    const effDate = ord.dt || ord.sd || '';
    if (cutoffIso && effDate && effDate < cutoffIso) continue;

    const acc = resolveOrderAccount(ord, accounts, defaultAccount);
    if (hiddenAccountSet.has(acc.id)) continue;
    if (accountView !== 'all' && acc.id !== accountView) continue;

    const isComplete = ord.st === 'complete' || ord.st === 'archived';
    const isOpenPending = !isComplete;
    if (isComplete) completeOrderCountInWindow++;
    else openOrderCountInWindow++;

    if (!includeOpen && isOpenPending) continue;

    let orderHasValidLine = false;
    const orderFgSeen = new Set();

    for (const ln of ord.lines) {
      const fg = fgById.get(ln.i);
      if (!fg || fg.isIgnored) {
        skippedNonFgLines++;
        continue;
      }

      const qty = ln.q;
      let baseUnitPrice = ln.p;
      if (baseUnitPrice == null || !Number.isFinite(baseUnitPrice)) {
        const resolved = resolveFgForAccount(fg, acc.id, settings);
        baseUnitPrice = resolved.basePrice ?? resolved.price ?? 0;
        fallbackPriceLines++;
      }

      const priceDelta = (Number(whatIfPriceDeltas[fg.id]) || 0) + (Number(whatIfAccountPriceDeltas[fg.id]?.[acc.id]) || 0);
      const simUnitPrice = Math.max(0, baseUnitPrice + priceDelta);

      const unitCost = fg.whatIfUnit ?? fg.cascadedUnit ?? 0;
      const baseUnitCost = fg.cascadedUnit ?? 0;
      const lineBaseRev = qty * baseUnitPrice;
      const lineRev = qty * simUnitPrice;
      const lineCogs = qty * unitCost;
      const lineBaseCogs = qty * baseUnitCost;
      const lineProfit = lineRev - lineCogs;
      const lineBaseProfit = lineBaseRev - lineBaseCogs;
      const lineLaborHrs = qty * (fg.totalLaborHrs || 0);
      const lineBaseLaborHrs = qty * ((fg.baseLaborBakeryHrs ?? fg.laborBakeryHrs ?? 0) + (fg.baseLaborPackagingHrs ?? fg.laborPackagingHrs ?? 0));
      const lineLaborCost = qty * (fg.totalLabor || 0);

      orderHasValidLine = true;
      totalCases += qty;
      baseTotalCases += qty;
      baseTotalRevenue += lineBaseRev;
      totalRevenue += lineRev;
      totalCogs += lineCogs;
      baseTotalCogs += lineBaseCogs;
      totalLaborHours += lineLaborHrs;
      baseTotalLaborHours += lineBaseLaborHrs;
      totalLaborCost += lineLaborCost;

      // Product aggregation
      let pa = prodAgg.get(fg.id);
      if (!pa) {
        pa = {
          fgId: fg.id,
          fg,
          name: fg.name,
          sku: fg.sku,
          uom: fg.uom,
          baseCasesSold: 0,
          casesSold: 0,
          orderCount: 0,
          baseRevenue: 0,
          revenue: 0,
          cogs: 0,
          baseCogs: 0,
          profit: 0,
          baseProfit: 0,
          baseLaborHours: 0,
          laborHours: 0,
          laborCost: 0,
          volumeSource: 'baseline',
          effectiveElasticity: 0,
          byAccount: new Map(),
          byMonth: new Map(),
        };
        prodAgg.set(fg.id, pa);
      }
      pa.baseCasesSold += qty;
      pa.casesSold += qty;
      if (!orderFgSeen.has(fg.id)) {
        pa.orderCount += 1;
        orderFgSeen.add(fg.id);
      }
      pa.baseRevenue += lineBaseRev;
      pa.revenue += lineRev;
      pa.cogs += lineCogs;
      pa.baseCogs += lineBaseCogs;
      pa.profit += lineProfit;
      pa.baseProfit += lineBaseProfit;
      pa.baseLaborHours += lineBaseLaborHrs;
      pa.laborHours += lineLaborHrs;
      pa.laborCost += lineLaborCost;

      let pac = pa.byAccount.get(acc.id);
      if (!pac) {
        pac = {
          accountId: acc.id,
          accountName: acc.name,
          accountShort: acc.shortName || acc.name,
          accountColor: acc.color || '#334155',
          baseCases: 0,
          cases: 0,
          baseRevenue: 0,
          revenue: 0,
          baseCogs: 0,
          cogs: 0,
          baseProfit: 0,
          profit: 0,
        };
        pa.byAccount.set(acc.id, pac);
      }
      pac.baseCases += qty;
      pac.cases += qty;
      pac.baseRevenue += lineBaseRev;
      pac.revenue += lineRev;
      pac.baseCogs += lineBaseCogs;
      pac.cogs += lineCogs;
      pac.baseProfit += lineBaseProfit;
      pac.profit += lineProfit;

      // Customer aggregation
      let ca = custAgg.get(acc.id);
      if (!ca) {
        ca = {
          accountId: acc.id,
          accountName: acc.name,
          accountShort: acc.shortName || acc.name,
          accountColor: acc.color || '#334155',
          isDefault: Boolean(acc.isDefault),
          orderIds: new Set(),
          skuProfitMap: new Map(),
          baseCasesSold: 0,
          casesSold: 0,
          baseRevenue: 0,
          revenue: 0,
          cogs: 0,
          baseCogs: 0,
          profit: 0,
          baseProfit: 0,
        };
        custAgg.set(acc.id, ca);
      }
      ca.orderIds.add(ord.id);
      ca.baseCasesSold += qty;
      ca.casesSold += qty;
      ca.baseRevenue += lineBaseRev;
      ca.revenue += lineRev;
      ca.cogs += lineCogs;
      ca.baseCogs += lineBaseCogs;
      ca.profit += lineProfit;
      ca.baseProfit += lineBaseProfit;
      ca.skuProfitMap.set(fg.id, (ca.skuProfitMap.get(fg.id) || 0) + lineProfit);

      // Monthly bucket
      const ym = effDate ? effDate.slice(0, 7) : '';
      if (ym) {
        let ma = monthAgg.get(ym);
        if (!ma) {
          ma = { month: ym, label: formatMonthLabel(ym), orderIds: new Set(), cases: 0, revenue: 0, cogs: 0, profit: 0 };
          monthAgg.set(ym, ma);
        }
        ma.orderIds.add(ord.id);
        ma.cases += qty;
        ma.revenue += lineRev;
        ma.cogs += lineCogs;
        ma.profit += lineProfit;

        let pam = pa.byMonth.get(ym);
        if (!pam) {
          pam = { cases: 0, revenue: 0, cogs: 0 };
          pa.byMonth.set(ym, pam);
        }
        pam.cases += qty;
        pam.revenue += lineRev;
        pam.cogs += lineCogs;
      }
    }

    if (orderHasValidLine) {
      orderCount++;
      if (effDate) {
        if (!minDate || effDate < minDate) minDate = effDate;
        if (!maxDate || effDate > maxDate) maxDate = effDate;
      }
    }
  }

  // Helper: scale an existing sold product (and its customer shares proportionally) to a new case count
  let hasVolumeWhatIf = false;
  const applyProductCasesChange = (pa, targetCases, source, effElasticity = 0) => {
    const prevCases = pa.casesSold;
    const deltaCases = targetCases - prevCases;
    pa.volumeSource = source;
    pa.effectiveElasticity = effElasticity;
    if (Math.abs(deltaCases) < 0.001) return;

    hasVolumeWhatIf = true;
    const fg = pa.fg;
    const unitCost = fg.whatIfUnit ?? fg.cascadedUnit ?? 0;
    const priceDelta = Number(whatIfPriceDeltas[pa.fgId]) || 0;
    const baseCases = pa.baseCasesSold ?? prevCases;
    const baseAvgPrice = baseCases > 0 ? pa.baseRevenue / baseCases : (fg.baseEffectivePrice ?? fg.effectivePrice ?? 0);
    const simAvgPrice = Math.max(0, baseAvgPrice + priceDelta);
    const ratio = prevCases > 0 ? targetCases / prevCases : 0;

    let addRev = 0;
    let addCogs = 0;
    if (prevCases > 0 && pa.byAccount.size > 0) {
      for (const pac of pa.byAccount.values()) {
        const nextPacCases = pac.cases * ratio;
        const nextPacRev = pac.revenue * ratio;
        const nextPacCogs = pac.cogs * ratio;
        const nextPacProfit = nextPacRev - nextPacCogs;

        const dCases = nextPacCases - pac.cases;
        const dRev = nextPacRev - pac.revenue;
        const dCogs = nextPacCogs - pac.cogs;
        const dProfit = nextPacProfit - pac.profit;

        pac.cases = nextPacCases;
        pac.revenue = nextPacRev;
        pac.cogs = nextPacCogs;
        pac.profit = nextPacProfit;

        addRev += dRev;
        addCogs += dCogs;

        const ca = custAgg.get(pac.accountId);
        if (ca) {
          ca.casesSold = Math.max(0, ca.casesSold + dCases);
          ca.revenue = Math.max(0, ca.revenue + dRev);
          ca.cogs = Math.max(0, ca.cogs + dCogs);
          ca.profit = ca.revenue - ca.cogs;
          ca.skuProfitMap.set(pa.fgId, (ca.skuProfitMap.get(pa.fgId) || 0) + dProfit);
        }
      }
    } else {
      addRev = deltaCases * simAvgPrice;
      addCogs = deltaCases * unitCost;
    }

    // Reconcile monthly trend series proportionally so sum(monthlySeries) === totalRevenue / totalProfit / totalCases
    if (prevCases > 0 && pa.byMonth && pa.byMonth.size > 0) {
      for (const [ym, pam] of pa.byMonth.entries()) {
        const nextCases = pam.cases * ratio;
        const nextRev = pam.revenue * ratio;
        const nextCogs = pam.cogs * ratio;
        const ma = monthAgg.get(ym);
        if (ma) {
          ma.cases = Math.max(0, ma.cases + (nextCases - pam.cases));
          ma.revenue = Math.max(0, ma.revenue + (nextRev - pam.revenue));
          ma.cogs = Math.max(0, ma.cogs + (nextCogs - pam.cogs));
          ma.profit = ma.revenue - ma.cogs;
        }
        pam.cases = nextCases;
        pam.revenue = nextRev;
        pam.cogs = nextCogs;
      }
    }

    const addLaborHrs = deltaCases * (fg.totalLaborHrs || 0);
    const addLaborCost = deltaCases * (fg.totalLabor || 0);

    pa.casesSold = targetCases;
    pa.revenue = Math.max(0, pa.revenue + addRev);
    pa.cogs = Math.max(0, pa.cogs + addCogs);
    pa.profit = pa.revenue - pa.cogs;
    pa.laborHours = Math.max(0, pa.laborHours + addLaborHrs);
    pa.laborCost = Math.max(0, pa.laborCost + addLaborCost);

    totalCases = Math.max(0, totalCases + deltaCases);
    totalRevenue = Math.max(0, totalRevenue + addRev);
    totalCogs = Math.max(0, totalCogs + addCogs);
    totalLaborHours = Math.max(0, totalLaborHours + addLaborHrs);
    totalLaborCost = Math.max(0, totalLaborCost + addLaborCost);
  };

  // 1. Apply explicit manual case volume overrides (from Product Drawer Test Volume)
  const manuallyOverriddenVolumeIds = new Set();
  for (const [fgIdStr, ps] of Object.entries(whatIfProductSims)) {
    if (!ps || ps.simCases == null || !Number.isFinite(Number(ps.simCases))) continue;
    const fgId = Number(fgIdStr);
    const fg = fgById.get(fgId);
    if (!fg || fg.isIgnored) continue;
    const targetCases = Math.max(0, Number(ps.simCases));
    manuallyOverriddenVolumeIds.add(fgId);

    let pa = prodAgg.get(fgId);
    if (pa) {
      applyProductCasesChange(pa, targetCases, 'manual', 0);
    } else if (targetCases > 0) {
      hasVolumeWhatIf = true;
      const unitCost = fg.whatIfUnit ?? fg.cascadedUnit ?? 0;
      const priceDelta = Number(whatIfPriceDeltas[fgId]) || 0;
      const resolved = resolveFgForAccount(fg, accountView === 'all' ? defaultAccount.id : accountView, settings);
      const baseUnitPrice = resolved.basePrice ?? resolved.price ?? fg.baseEffectivePrice ?? 0;
      const simUnitPrice = Math.max(0, baseUnitPrice + priceDelta);
      const addRev = targetCases * simUnitPrice;
      const addCogs = targetCases * unitCost;
      const addLaborHrs = targetCases * (fg.totalLaborHrs || 0);
      const addLaborCost = targetCases * (fg.totalLabor || 0);
      pa = {
        fgId,
        fg,
        name: fg.name,
        sku: fg.sku,
        uom: fg.uom,
        baseCasesSold: 0,
        casesSold: targetCases,
        orderCount: 0,
        baseRevenue: 0,
        revenue: addRev,
        cogs: addCogs,
        baseCogs: 0,
        profit: addRev - addCogs,
        baseProfit: 0,
        baseLaborHours: 0,
        laborHours: addLaborHrs,
        laborCost: addLaborCost,
        volumeSource: 'manual',
        effectiveElasticity: 0,
        byAccount: new Map(),
        byMonth: new Map(),
      };
      prodAgg.set(fgId, pa);
      totalCases += targetCases;
      totalRevenue += addRev;
      totalCogs += addCogs;
      totalLaborHours += addLaborHrs;
      totalLaborCost += addLaborCost;
    }
  }

  // 2. Apply Forecasting & Planning volume sensitivity ("Assume That" elasticity & Drop SKU overrides)
  if (forecastAssumptions) {
    const globalE = Math.max(0, Number(forecastAssumptions.elasticity) || 0);
    const applyToCuts = Boolean(forecastAssumptions.applyToCuts);
    const itemOverrides = forecastAssumptions.itemOverrides || {};
    for (const pa of prodAgg.values()) {
      if (manuallyOverriddenVolumeIds.has(pa.fgId)) continue;
      const ov = itemOverrides[pa.fgId] || null;
      const baseCases = pa.baseCasesSold ?? pa.casesSold;
      const baseAvgPrice = baseCases > 0 ? pa.baseRevenue / baseCases : (pa.fg.baseEffectivePrice ?? pa.fg.effectivePrice ?? 0);
      const currentSimAvgPrice = pa.casesSold > 0 ? pa.revenue / pa.casesSold : Math.max(0, baseAvgPrice + (Number(whatIfPriceDeltas[pa.fgId]) || 0));
      const effectiveAvgPriceDelta = currentSimAvgPrice - baseAvgPrice;
      const hasPriceChange = Math.abs(effectiveAvgPriceDelta) >= 0.005;
      if (!hasPriceChange && (!ov || ov.mode !== 'drop')) continue;

      const simAvgPrice = Math.max(0, currentSimAvgPrice);
      const proj = projectElasticityVolume(baseCases, baseAvgPrice, simAvgPrice, globalE, {
        applyToCuts,
        override: ov,
      });
      if (proj.mode === 'drop') {
        applyProductCasesChange(pa, 0, 'drop', proj.effectiveElasticity);
      } else if (Math.abs(proj.projectedCases - pa.casesSold) >= 0.001) {
        applyProductCasesChange(pa, proj.projectedCases, 'elasticity', proj.effectiveElasticity);
      } else if (ov && ov.mode === 'keep') {
        pa.volumeSource = 'keep';
        pa.effectiveElasticity = 0;
      }
    }
  }

  const totalProfit = totalRevenue - totalCogs;
  const baseTotalProfit = baseTotalRevenue - baseTotalCogs;
  const whatIfProfitDelta = totalProfit - baseTotalProfit;
  const whatIfRevenueDelta = totalRevenue - baseTotalRevenue;
  const whatIfCogsDelta = totalCogs - baseTotalCogs;
  const casesDelta = totalCases - baseTotalCases;
  const casesDeltaPct = baseTotalCases > 0 ? (casesDelta / baseTotalCases) * 100 : 0;
  const laborHoursDelta = totalLaborHours - baseTotalLaborHours;
  const hasAnyWhatIf = Boolean(model?.hasWhatIf || hasPriceWhatIf || hasVolumeWhatIf || hasDropOverride);
  const blendedMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : null;
  const baseBlendedMargin = baseTotalRevenue > 0 ? (baseTotalProfit / baseTotalRevenue) * 100 : null;
  const whatIfMarginDeltaPts =
    blendedMargin != null && baseBlendedMargin != null ? blendedMargin - baseBlendedMargin : null;
  const profitPerLaborHour = totalLaborHours > 0 ? totalProfit / totalLaborHours : null;

  // Compute total positive profit for clean Pareto contribution shares
  let totalPositiveProfit = 0;
  for (const pa of prodAgg.values()) {
    if (pa.profit > 0) totalPositiveProfit += pa.profit;
  }

  // Margin band breakdown (both baseline and simulated revenue/profit mix)
  const makeEmptyBands = () => ({
    negative: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
    low: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
    watch: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
    healthy: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
  });
  const bands = makeEmptyBands();
  const baseBands = makeEmptyBands();

  const productRows = [];
  for (const pa of prodAgg.values()) {
    const baseCases = pa.baseCasesSold ?? pa.casesSold;
    const baseAvgBilledPrice =
      baseCases > 0 ? pa.baseRevenue / baseCases : (pa.fg.baseEffectivePrice ?? pa.fg.effectivePrice ?? 0);
    const avgBilledPrice = pa.casesSold > 0 ? pa.revenue / pa.casesSold : Math.max(0, baseAvgBilledPrice + (Number(whatIfPriceDeltas[pa.fgId]) || 0));
    const priceDelta = roundTo(avgBilledPrice - baseAvgBilledPrice, 2) ?? 0;
    const unitCost = pa.fg.whatIfUnit;
    const margin = pa.casesSold > 0
      ? (pa.revenue > 0 ? (pa.profit / pa.revenue) * 100 : null)
      : marginPct(avgBilledPrice, unitCost);
    const baseMargin = pa.baseRevenue > 0 ? (pa.baseProfit / pa.baseRevenue) * 100 : null;
    const band = classifyMarginBand(margin, avgBilledPrice, settings);
    const baseBand = classifyMarginBand(baseMargin, baseAvgBilledPrice, settings);
    const revWithout = totalRevenue - pa.revenue;
    const profWithout = totalProfit - pa.profit;
    const marginWithout = revWithout > 0 ? (profWithout / revWithout) * 100 : null;
    const marginDragPts = blendedMargin != null && marginWithout != null ? blendedMargin - marginWithout : 0;
    const profitSharePct = totalPositiveProfit > 0 ? (pa.profit / totalPositiveProfit) * 100 : null;
    const revSharePct = totalRevenue > 0 ? (pa.revenue / totalRevenue) * 100 : null;
    const profitPerLaborHr = pa.laborHours > 0 ? pa.profit / pa.laborHours : null;
    const whatIfDelta = pa.profit - pa.baseProfit;
    const priceToFloor = minPriceForMargin(unitCost, settings.redThreshold);
    const liftToFloorDelta =
      priceToFloor != null && priceToFloor > baseAvgBilledPrice ? roundTo(priceToFloor - baseAvgBilledPrice, 2) : 0;
    const liftToFloorProfit = liftToFloorDelta * pa.casesSold;
    const priceChangePct = baseAvgBilledPrice > 0 ? ((avgBilledPrice - baseAvgBilledPrice) / baseAvgBilledPrice) * 100 : 0;
    const volumeChangePct = baseCases > 0 ? ((pa.casesSold - baseCases) / baseCases) * 100 : 0;

    // Break-even volume cushion & max safe elasticity for price increases
    const baseUnitProfit = baseAvgBilledPrice - pa.fg.cascadedUnit;
    const simUnitProfit = avgBilledPrice - unitCost;
    let breakevenVolDropPct = null;
    let maxSafeElasticity = null;
    if (priceDelta > 0.004) {
      if (baseUnitProfit <= 0.005) {
        // Was losing money or breaking even => ANY volume drop (up to 100%) still improves profit if simUnitProfit >= 0
        breakevenVolDropPct = simUnitProfit >= 0 ? 100 : 0;
        maxSafeElasticity = simUnitProfit >= 0 ? Infinity : 0;
      } else if (simUnitProfit > baseUnitProfit) {
        const volDropFrac = 1 - baseUnitProfit / simUnitProfit;
        const pricePctFrac = baseAvgBilledPrice > 0 ? (avgBilledPrice - baseAvgBilledPrice) / baseAvgBilledPrice : 0;
        breakevenVolDropPct = volDropFrac * 100;
        maxSafeElasticity = pricePctFrac > 1e-6 ? volDropFrac / pricePctFrac : null;
      }
    }

    if (bands[band] && pa.casesSold > 0) {
      bands[band].revenue += pa.revenue;
      bands[band].profit += pa.profit;
      bands[band].cases += pa.casesSold;
      bands[band].skuCount += 1;
    }
    if (baseBands[baseBand] && baseCases > 0) {
      baseBands[baseBand].revenue += pa.baseRevenue;
      baseBands[baseBand].profit += pa.baseProfit;
      baseBands[baseBand].cases += baseCases;
      baseBands[baseBand].skuCount += 1;
    }

    const accountBreakdown = [...pa.byAccount.values()]
      .map((ab) => ({
        ...ab,
        margin: ab.revenue > 0 ? (ab.profit / ab.revenue) * 100 : null,
        baseMargin: ab.baseRevenue > 0 ? (ab.baseProfit / ab.baseRevenue) * 100 : null,
        avgPrice: ab.cases > 0 ? ab.revenue / ab.cases : 0,
        baseAvgPrice: ab.baseCases > 0 ? ab.baseRevenue / ab.baseCases : 0,
        priceDelta: (Number(whatIfPriceDeltas[pa.fgId]) || 0) + (Number(whatIfAccountPriceDeltas[pa.fgId]?.[ab.accountId]) || 0),
      }))
      .sort((a, b) => b.profit - a.profit);

    productRows.push({
      fgId: pa.fgId,
      fg: pa.fg,
      name: pa.name,
      sku: pa.sku,
      uom: pa.uom,
      casesSold: roundTo(pa.casesSold, 2),
      baseCasesSold: roundTo(baseCases, 2),
      baseCasesSoldRaw: baseCases,
      volumeChangePct: roundTo(volumeChangePct, 1),
      volumeSource: pa.volumeSource || 'baseline',
      effectiveElasticity: pa.effectiveElasticity || 0,
      orderCount: pa.orderCount,
      baseAvgBilledPrice,
      avgBilledPrice,
      priceDelta,
      priceChangePct: roundTo(priceChangePct, 1),
      isPriceOverridden: Math.abs(priceDelta) >= 0.005,
      unitCost,
      baseUnitCost: pa.fg.cascadedUnit,
      baseRevenue: pa.baseRevenue,
      revenue: pa.revenue,
      cogs: pa.cogs,
      baseCogs: pa.baseCogs,
      profit: pa.profit,
      baseProfit: pa.baseProfit,
      whatIfProfitDelta: whatIfDelta,
      margin,
      baseMargin,
      band,
      baseBand,
      profitSharePct,
      revSharePct,
      marginDragPts,
      baseLaborHours: pa.baseLaborHours,
      laborHours: pa.laborHours,
      laborHoursDelta: pa.laborHours - pa.baseLaborHours,
      laborCost: pa.laborCost,
      profitPerLaborHr,
      plusOneDollarImpact: pa.casesSold,
      priceToFloor,
      liftToFloorDelta,
      liftToFloorProfit,
      breakevenVolDropPct,
      maxSafeElasticity,
      priceVsCatalog: pa.fg.effectivePrice > 0 ? avgBilledPrice - pa.fg.effectivePrice : null,
      accountBreakdown,
    });
  }

  for (const bk of Object.keys(bands)) {
    bands[bk].revSharePct = totalRevenue > 0 ? (bands[bk].revenue / totalRevenue) * 100 : 0;
    baseBands[bk].revSharePct = baseTotalRevenue > 0 ? (baseBands[bk].revenue / baseTotalRevenue) * 100 : 0;
  }

  productRows.sort((a, b) => b.profit - a.profit);

  // Volume-weighted Real Spend Levers across Labor, Raw Materials & Packaging
  const leafById = new Map((model?.leafItems || []).map((li) => [li.id, li]));
  const leafUsageMap = model?.leafUsagePerUnit;
  const inputSpendAgg = new Map();
  if (leafUsageMap) {
    for (const pr of productRows) {
      const lm = leafUsageMap.get(pr.fgId);
      if (!lm) continue;
      for (const [leafId, qtyPerCase] of lm.entries()) {
        const li = leafById.get(leafId);
        if (!li) continue;
        const usedQty = pr.casesSold * qtyPerCase;
        if (!(usedQty > 0)) continue;
        let agg = inputSpendAgg.get(leafId);
        if (!agg) {
          agg = {
            id: li.id,
            name: li.name,
            sku: li.sku,
            category: li.category,
            property: li.property,
            uom: li.uom,
            stdCost: li.stdCost,
            simCost: li.simCost,
            isOverridden: li.isOverridden,
            totalQty: 0,
            baseSpend: 0,
            simSpend: 0,
            fgCount: 0,
          };
          inputSpendAgg.set(leafId, agg);
        }
        agg.totalQty += usedQty;
        agg.baseSpend += usedQty * li.stdCost;
        agg.simSpend += usedQty * li.simCost;
        agg.fgCount += 1;
      }
    }
  }

  // Include remaining active BOM raw materials/packaging ($0 spend in current window) alphabetically so every RM is searchable/scrollable
  for (const li of model?.leafItems || []) {
    if (li.id === LABOR_BAKERY_ID || li.id === LABOR_PACKAGING_ID) continue;
    if (li.property !== 'raw_material' || !(li.usedInFgCount > 0)) continue;
    if (inputSpendAgg.has(li.id)) continue;
    inputSpendAgg.set(li.id, {
      id: li.id,
      name: li.name,
      sku: li.sku,
      category: li.category,
      property: li.property,
      uom: li.uom,
      stdCost: li.stdCost,
      simCost: li.simCost,
      isOverridden: li.isOverridden,
      totalQty: 0,
      baseSpend: 0,
      simSpend: 0,
      fgCount: li.usedInFgCount,
    });
  }

  const allInputLevers = [...inputSpendAgg.values()].map((a) => ({
    ...a,
    spendDelta: a.simSpend - a.baseSpend,
    profitImpact: a.baseSpend - a.simSpend, // Lower cost = positive profit impact
    tenPctSavings: a.baseSpend * 0.1,
    oneDollarImpact: a.totalQty,
  }));

  const laborLevers = [LABOR_BAKERY_ID, LABOR_PACKAGING_ID]
    .map((lid) => allInputLevers.find((x) => x.id === lid))
    .filter(Boolean);

  const topInputLevers = allInputLevers
    .filter((x) => x.id !== LABOR_BAKERY_ID && x.id !== LABOR_PACKAGING_ID && x.property === 'raw_material')
    .sort((a, b) => {
      if (b.baseSpend !== a.baseSpend) return b.baseSpend - a.baseSpend;
      return a.name.localeCompare(b.name);
    });

  // Build complete Pricing Levers list: all sold items (ranked by low-margin + volume) PLUS all remaining active catalog FGs for the active account scope
  const soldLeverById = new Map(productRows.map((r) => [r.fgId, r]));
  const activeAccObj = accountView === 'all' ? null : accounts.find((a) => a.id === accountView);
  const lockedCatSet = new Set(Array.isArray(settings.lockedCatalogAccountIds) ? settings.lockedCatalogAccountIds : []);
  let scopedAccountFgSet = null;
  if (activeAccObj && !activeAccObj.isDefault) {
    scopedAccountFgSet = new Set((model?.accountCatalogs?.[activeAccObj.id] || []).map(Number).filter(Number.isFinite));
    if (!lockedCatSet.has(activeAccObj.id)) {
      for (const fg of model?.fgRows || []) {
        if (fg.customAccounts.some((ca) => ca.accountId === activeAccObj.id)) {
          scopedAccountFgSet.add(fg.id);
        }
      }
    }
  }

  const unsoldPriceLevers = [];
  for (const fg of model?.fgRows || []) {
    if (fg.isIgnored || !fg.bomId || !(fg.effectivePrice > 0)) continue;
    if (soldLeverById.has(fg.id)) continue;
    if (scopedAccountFgSet && !scopedAccountFgSet.has(fg.id)) continue;

    const resolved = resolveFgForAccount(fg, accountView === 'all' ? defaultAccount.id : accountView, settings);
    const baseAvgBilledPrice = resolved.basePrice ?? resolved.price ?? fg.baseEffectivePrice ?? fg.effectivePrice ?? 0;
    const priceDelta = Number(whatIfPriceDeltas[fg.id]) || 0;
    const avgBilledPrice = Math.max(0, baseAvgBilledPrice + priceDelta);
    const unitCost = fg.whatIfUnit ?? fg.cascadedUnit ?? 0;
    const baseMargin = marginPct(baseAvgBilledPrice, fg.cascadedUnit);
    const margin = marginPct(avgBilledPrice, unitCost);
    const band = classifyMarginBand(margin, avgBilledPrice, settings);
    const priceToFloor = minPriceForMargin(unitCost, settings.redThreshold);
    const liftToFloorDelta =
      priceToFloor != null && priceToFloor > baseAvgBilledPrice ? roundTo(priceToFloor - baseAvgBilledPrice, 2) : 0;

    unsoldPriceLevers.push({
      fgId: fg.id,
      fg,
      name: fg.name,
      sku: fg.sku,
      uom: fg.uom,
      casesSold: 0,
      orderCount: 0,
      baseAvgBilledPrice,
      avgBilledPrice,
      priceDelta,
      isPriceOverridden: Math.abs(priceDelta) >= 0.005,
      unitCost,
      baseUnitCost: fg.cascadedUnit,
      baseRevenue: 0,
      revenue: 0,
      cogs: 0,
      profit: 0,
      baseProfit: 0,
      whatIfProfitDelta: 0,
      margin,
      baseMargin,
      band,
      profitSharePct: null,
      revSharePct: 0,
      marginDragPts: 0,
      laborHours: 0,
      laborCost: 0,
      profitPerLaborHr: null,
      plusOneDollarImpact: 0,
      priceToFloor,
      liftToFloorDelta,
      liftToFloorProfit: 0,
      priceVsCatalog: 0,
      accountBreakdown: [],
    });
  }
  unsoldPriceLevers.sort((a, b) => a.name.localeCompare(b.name));

  const soldPriceLevers = productRows
    .slice()
    .sort((a, b) => {
      const aLow = (a.baseMargin != null && a.baseMargin < settings.redThreshold) || a.baseProfit < 0 ? 1 : 0;
      const bLow = (b.baseMargin != null && b.baseMargin < settings.redThreshold) || b.baseProfit < 0 ? 1 : 0;
      if (aLow !== bLow) return bLow - aLow;
      return b.casesSold - a.casesSold;
    });

  const topPriceLevers = [...soldPriceLevers, ...unsoldPriceLevers];
  const priceLeverById = new Map(topPriceLevers.map((r) => [r.fgId, r]));

  // Aggregate potential of fixing losers / lifting under-threshold items to floor
  const fixLosersPotential = productRows.reduce((s, r) => s + (r.baseProfit < 0 ? Math.abs(r.baseProfit) : 0), 0);
  const liftToFloorPotential = productRows.reduce((s, r) => s + r.liftToFloorProfit, 0);

  const positiveRows = productRows.filter((r) => r.profit > 0);
  const top10Profit = positiveRows.slice(0, 10).reduce((s, r) => s + r.profit, 0);
  const top10ProfitSharePct = totalPositiveProfit > 0 ? (top10Profit / totalPositiveProfit) * 100 : null;
  const losingRows = productRows.filter((r) => r.profit < -0.005);
  const losingSkuCount = losingRows.length;
  const losingDollars = losingRows.reduce((s, r) => s + r.profit, 0);

  const topProfitGenerators = positiveRows.slice(0, 15);
  const topMarginDrags = productRows
    .filter((r) => r.marginDragPts < -0.02 || (r.profit < 0 && r.marginDragPts < -0.001))
    .sort((a, b) => a.marginDragPts - b.marginDragPts || a.profit - b.profit)
    .slice(0, 15);

  const customerRows = [...custAgg.values()]
    .map((ca) => {
      let topFgId = null;
      let topFgProfit = -Infinity;
      for (const [fid, pr] of ca.skuProfitMap.entries()) {
        if (pr > topFgProfit) {
          topFgProfit = pr;
          topFgId = fid;
        }
      }
      const topFg = topFgId != null ? fgById.get(topFgId) : null;
      const margin = ca.revenue > 0 ? (ca.profit / ca.revenue) * 100 : null;
      const baseMargin = ca.baseRevenue > 0 ? (ca.baseProfit / ca.baseRevenue) * 100 : null;
      return {
        accountId: ca.accountId,
        accountName: ca.accountName,
        accountShort: ca.accountShort,
        accountColor: ca.accountColor,
        isDefault: ca.isDefault,
        orderCount: ca.orderIds.size,
        skuCount: ca.skuProfitMap.size,
        baseCasesSold: roundTo(ca.baseCasesSold, 2),
        casesSold: roundTo(ca.casesSold, 2),
        baseRevenue: ca.baseRevenue,
        revenue: ca.revenue,
        baseCogs: ca.baseCogs,
        cogs: ca.cogs,
        baseProfit: ca.baseProfit,
        profit: ca.profit,
        whatIfProfitDelta: ca.profit - ca.baseProfit,
        baseBlendedMargin: baseMargin,
        blendedMargin: margin,
        band: classifyMarginBand(margin, ca.revenue > 0 ? 1 : 0, settings),
        profitSharePct: totalPositiveProfit > 0 ? (ca.profit / totalPositiveProfit) * 100 : null,
        revSharePct: totalRevenue > 0 ? (ca.revenue / totalRevenue) * 100 : null,
        topProduct: topFg ? { id: topFg.id, name: topFg.name, profit: topFgProfit } : null,
      };
    })
    .sort((a, b) => b.profit - a.profit);

  const monthlySeries = [...monthAgg.values()]
    .sort((a, b) => a.month.localeCompare(b.month))
    .map((ma) => ({
      month: ma.month,
      label: ma.label,
      orderCount: ma.orderIds.size,
      cases: roundTo(ma.cases, 2),
      revenue: ma.revenue,
      cogs: ma.cogs,
      profit: ma.profit,
      margin: ma.revenue > 0 ? (ma.profit / ma.revenue) * 100 : null,
    }));

  const activeCatalogCount = (model?.fgRows || []).filter((f) => !f.isIgnored && f.effectivePrice > 0 && f.bomId).length;
  const zeroSalesFgCount = Math.max(0, activeCatalogCount - productRows.length);

  return {
    hasSalesData: ordersList.length > 0,
    hasFilteredSales: orderCount > 0 && (totalRevenue > 0 || baseTotalRevenue > 0),
    hasPriceWhatIf,
    hasAnyWhatIf,
    period,
    includeOpen,
    accountView,
    orderCount,
    completeOrderCountInWindow,
    openOrderCountInWindow,
    baseTotalCases: roundTo(baseTotalCases, 2),
    totalCases: roundTo(totalCases, 2),
    casesDelta: roundTo(casesDelta, 2),
    casesDeltaPct: roundTo(casesDeltaPct, 1),
    baseTotalRevenue,
    totalRevenue,
    whatIfRevenueDelta,
    totalCogs,
    baseTotalCogs,
    whatIfCogsDelta,
    totalProfit,
    baseTotalProfit,
    whatIfProfitDelta,
    blendedMargin,
    baseBlendedMargin,
    whatIfMarginDeltaPts,
    baseTotalLaborHours,
    totalLaborHours,
    laborHoursDelta,
    totalLaborCost,
    profitPerLaborHour,
    baseBands,
    bands,
    baseRedRevPct: baseBands.negative.revSharePct + baseBands.low.revSharePct,
    redRevPct: bands.negative.revSharePct + bands.low.revSharePct,
    productRows,
    productById: new Map(productRows.map((r) => [r.fgId, r])),
    priceLeverById,
    topProfitGenerators,
    topMarginDrags,
    topPriceLevers,
    laborLevers,
    topInputLevers,
    inputLeverById: new Map(allInputLevers.map((x) => [x.id, x])),
    fixLosersPotential,
    liftToFloorPotential,
    top10ProfitSharePct,
    losingSkuCount,
    losingDollars,
    zeroSalesFgCount,
    customerRows,
    monthlySeries,
    dateRange: { minDate, maxDate },
    fallbackPriceLines,
    skippedNonFgLines,
  };
}

/**
 * Compute an isolated per-product interactive What-If sandbox for the Inspector Drawer.
 * Supports simultaneous simulation of:
 *   - Selling price adjustment (`priceDelta` per case)
 *   - Batch yield (`batchYield` — spreads ingredients & labor across new yield while keeping per-case packaging constant)
 *   - Direct/total Bakery & Packaging labor batch hours (`bakeryHrsBatch`, `pkgHrsBatch`)
 *   - Inline BOM line overrides (`lineOverrides[path] = { unitCost?, qtyPerUnit? }`) at any depth
 *   - Forecast volume (`simCases`)
 */
export function computeProductSandbox(catalog, model, fgId, sim = {}, salesRow = null, settings = DEFAULT_SETTINGS) {
  const id = Number(fgId);
  const fg = (model?.fgRows || []).find((f) => f.id === id);
  if (!fg) return null;

  const baseCost = fg.cascadedUnit ?? fg.whatIfUnit ?? 0;
  const baseComponents = fg.baseComponents || fg.components || {};
  const baseBakeryHrs = fg.baseLaborBakeryHrs ?? fg.laborBakeryHrs ?? 0;
  const basePkgHrs = fg.baseLaborPackagingHrs ?? fg.laborPackagingHrs ?? 0;
  const baseYield = fg.yieldQty > 0 ? fg.yieldQty : 1;
  const tree = fg.bomId ? buildBomTree(catalog, model, id) : null;
  const lineOverrides = sim.lineOverrides || {};

  const bucketKeyForLeaf = (node) => {
    if (node.id === LABOR_BAKERY_ID) return 'laborBakery';
    if (node.id === LABOR_PACKAGING_ID) return 'laborPackaging';
    if (node.id === OVERHEAD_EXPENSES_ID || node.id === WATER_ID || node.property === 'overhead') return 'overhead';
    if ((node.category || '').toLowerCase() === 'packaging') return 'packaging';
    if (node.property === 'raw_material') return 'ingredients';
    return 'unresolved';
  };

  let hasLineOverrides = false;

  const evalNode = (node, parentPath, qtyScaleFromParent = 1) => {
    const nodePath = parentPath ? `${parentPath}>${node.id}` : String(node.id);
    const ov = lineOverrides[nodePath] || null;
    const baseQty = node.pullQtyPerRootUnit * qtyScaleFromParent;
    const simQty = ov && ov.qtyPerUnit != null && Number.isFinite(Number(ov.qtyPerUnit))
      ? Math.max(0, Number(ov.qtyPerUnit))
      : baseQty;
    const qtyModified = ov && ov.qtyPerUnit != null && Math.abs(simQty - baseQty) >= 0.0001;

    // Anchor baseline to true un-simulated cascaded cost; reflect any global whatIfCosts automatically
    const baseUnitCost = node.cascadedUnit;
    let simUnitCost = node.whatIfUnit;
    let costModified = Math.abs(simUnitCost - baseUnitCost) >= 0.0001;
    const comps = { ingredients: 0, packaging: 0, laborBakery: 0, laborPackaging: 0, overhead: 0, unresolved: 0 };
    let simChildren = [];
    let anyChildModified = false;

    const hasExplicitCostOv = ov && ov.unitCost != null && Number.isFinite(Number(ov.unitCost));
    if (hasExplicitCostOv) {
      simUnitCost = Math.max(0, Number(ov.unitCost));
      costModified = Math.abs(simUnitCost - baseUnitCost) >= 0.0001;
    }

    if (node.children && node.children.length > 0 && !hasExplicitCostOv) {
      const childRatio = baseQty > 0 ? simQty / baseQty : 0;
      let sumChildrenLineCost = 0;
      for (const ch of node.children) {
        const res = evalNode(ch, nodePath, childRatio * qtyScaleFromParent);
        simChildren.push(res);
        sumChildrenLineCost += res.simLineCost;
        for (const k of Object.keys(comps)) comps[k] += res.comps[k];
        if (res.isModified || res.anyChildModified) anyChildModified = true;
      }
      if (simQty > 0) {
        simUnitCost = sumChildrenLineCost / simQty;
      }
      if (anyChildModified) costModified = Math.abs(simUnitCost - baseUnitCost) >= 0.0001;
    } else {
      const lineCost = simQty * simUnitCost;
      if (node.property === 'work_in_progress' && model?.rollup?.get(node.id)) {
        // Scale WIP component breakdown proportionally when WIP unit cost is overridden directly
        const wComps = model.rollup.get(node.id).whatIfComponents || model.rollup.get(node.id).components;
        const wSum = Object.values(wComps).reduce((s, v) => s + v, 0);
        if (wSum > 0) {
          for (const k of Object.keys(comps)) comps[k] = lineCost * (wComps[k] / wSum);
        } else {
          comps.ingredients = lineCost;
        }
      } else {
        comps[bucketKeyForLeaf(node)] = lineCost;
      }
      if (node.children && node.children.length > 0) {
        // Still attach children for display when WIP cost itself was overridden
        simChildren = node.children.map((ch) => evalNode(ch, nodePath, 1));
      }
    }

    const isModified = Boolean(qtyModified || costModified);
    if (isModified) hasLineOverrides = true;
    const baseLineCost = node.lineCostCascadedPerRoot ?? node.lineCostWhatIfPerRoot;
    const simLineCost = simQty * simUnitCost;

    return {
      ...node,
      nodePath,
      baseQty,
      simQty,
      baseUnitCost,
      simUnitCost,
      baseLineCost,
      simLineCost,
      lineCostDelta: simLineCost - baseLineCost,
      qtyModified,
      costModified,
      isModified,
      anyChildModified,
      comps,
      children: simChildren,
    };
  };

  let simTreeChildren = [];
  const simComps = { ingredients: 0, packaging: 0, laborBakery: 0, laborPackaging: 0, overhead: 0, unresolved: 0 };

  if (tree && tree.children.length) {
    for (const ch of tree.children) {
      const evaluated = evalNode(ch, '', 1);
      simTreeChildren.push(evaluated);
      for (const k of Object.keys(simComps)) simComps[k] += evaluated.comps[k];
    }
  } else {
    for (const k of Object.keys(simComps)) simComps[k] = baseComponents[k] || 0;
  }

  // Bakery & Packaging labor batch-hour overrides
  const bakeryRate = model?.rollup?.get(LABOR_BAKERY_ID)?.whatIfUnit ?? catalog?.items?.[LABOR_BAKERY_ID]?.stdCost ?? 23.4;
  const pkgRate = model?.rollup?.get(LABOR_PACKAGING_ID)?.whatIfUnit ?? catalog?.items?.[LABOR_PACKAGING_ID]?.stdCost ?? 21.0;

  // Derive current per-case labor hours after any line-level edits
  const lineBakeryHrsPerCase = bakeryRate > 0 ? simComps.laborBakery / bakeryRate : baseBakeryHrs;
  const linePkgHrsPerCase = pkgRate > 0 ? simComps.laborPackaging / pkgRate : basePkgHrs;
  const baseBakeryHrsBatch = roundTo(baseBakeryHrs * baseYield, 3);
  const basePkgHrsBatch = roundTo(basePkgHrs * baseYield, 3);

  const bakeryHrsBatchOverridden =
    sim.bakeryHrsBatch != null && Number.isFinite(Number(sim.bakeryHrsBatch)) && Math.abs(Number(sim.bakeryHrsBatch) - baseBakeryHrsBatch) >= 0.005;
  const pkgHrsBatchOverridden =
    sim.pkgHrsBatch != null && Number.isFinite(Number(sim.pkgHrsBatch)) && Math.abs(Number(sim.pkgHrsBatch) - basePkgHrsBatch) >= 0.005;

  let simBakeryHrsPerCase = lineBakeryHrsPerCase;
  let simPkgHrsPerCase = linePkgHrsPerCase;
  if (bakeryHrsBatchOverridden) {
    simBakeryHrsPerCase = Math.max(0, Number(sim.bakeryHrsBatch)) / baseYield;
    simComps.laborBakery = simBakeryHrsPerCase * bakeryRate;
  }
  if (pkgHrsBatchOverridden) {
    simPkgHrsPerCase = Math.max(0, Number(sim.pkgHrsBatch)) / baseYield;
    simComps.laborPackaging = simPkgHrsPerCase * pkgRate;
  }

  // Batch Yield override: spreads ingredients, labor & overhead across new yield while keeping packaging per-case constant
  const simYield =
    sim.batchYield != null && Number.isFinite(Number(sim.batchYield)) && Number(sim.batchYield) > 0
      ? Number(sim.batchYield)
      : baseYield;
  const yieldOverridden = Math.abs(simYield - baseYield) >= 0.01;
  if (yieldOverridden) {
    const scale = baseYield / simYield;
    simComps.ingredients *= scale;
    simComps.laborBakery *= scale;
    simComps.laborPackaging *= scale;
    simComps.overhead *= scale;
    simComps.unresolved *= scale;
    simBakeryHrsPerCase *= scale;
    simPkgHrsPerCase *= scale;
  }

  const simCost =
    simComps.ingredients +
    simComps.packaging +
    simComps.laborBakery +
    simComps.laborPackaging +
    simComps.overhead +
    simComps.unresolved;
  const costDelta = simCost - baseCost;

  // Selling Price simulation across all customer accounts (anchored to true un-simulated basePrice)
  const priceDelta = Number.isFinite(Number(sim.priceDelta)) ? Number(sim.priceDelta) : 0;
  const accountPriceDeltas = sim.accountPriceDeltas || {};
  const hasAnyAccountPriceOverride = Object.values(accountPriceDeltas).some(
    (v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005
  );
  const defaultAccountId = model?.defaultAccount?.id || DEFAULT_ACCOUNT_ID;
  const primaryAccDelta = Number.isFinite(Number(accountPriceDeltas[defaultAccountId]))
    ? Number(accountPriceDeltas[defaultAccountId])
    : 0;
  const totalPrimaryDelta = priceDelta + primaryAccDelta;
  const priceOverridden = Math.abs(totalPrimaryDelta) >= 0.005 || hasAnyAccountPriceOverride;

  const basePrimaryPrice = fg.baseEffectivePrice ?? fg.effectivePrice ?? 0;
  const simPrimaryPrice = Math.max(0, basePrimaryPrice + totalPrimaryDelta);
  const basePrimaryProfit = basePrimaryPrice > 0 ? basePrimaryPrice - baseCost : null;
  const simPrimaryProfit = simPrimaryPrice > 0 ? simPrimaryPrice - simCost : null;
  const basePrimaryMargin = marginPct(basePrimaryPrice, baseCost);
  const simPrimaryMargin = marginPct(simPrimaryPrice, simCost);

  // Merge all known accounts for this FG (dispersion tiers if passed, else fg.accountEntries + salesRow.accountBreakdown)
  const sourceEntries = Array.isArray(sim.dispersionTiers) && sim.dispersionTiers.length > 0
    ? sim.dispersionTiers
    : fg.accountEntries;

  const accountEntries = sourceEntries.map((ae) => {
    const bp = ae.basePrice ?? ae.price ?? 0;
    const accDelta = Number.isFinite(Number(accountPriceDeltas[ae.accountId])) ? Number(accountPriceDeltas[ae.accountId]) : 0;
    const totDelta = priceDelta + accDelta;
    const sp = bp > 0 ? Math.max(0, bp + totDelta) : (priceOverridden && ae.isDefault ? simPrimaryPrice : 0);
    const bProfit = bp > 0 ? bp - baseCost : null;
    const sProfit = sp > 0 ? sp - simCost : null;
    const bMargin = marginPct(bp, baseCost);
    const sMargin = marginPct(sp, simCost);
    return {
      ...ae,
      color: ae.color || ae.accountColor || '#334155',
      price: bp,
      profit: bProfit,
      margin: bMargin,
      accountPriceDelta: accDelta,
      totalPriceDelta: totDelta,
      simPrice: sp,
      simProfit: sProfit,
      simMargin: sMargin,
      simBand: classifyMarginBand(sMargin, sp, settings),
      vsDefault: ae.isDefault ? 0 : (basePrimaryPrice > 0 && bp > 0 ? roundTo(bp - basePrimaryPrice, 2) : ae.vsDefault),
    };
  });

  // Volume Break-Even analysis (how much volume could drop on a price rise, or must grow on a discount/cost hike)
  let breakevenVolPct = null;
  let breakevenCasesDelta = null;
  const baseCases = salesRow?.baseCasesSold ?? salesRow?.casesSold ?? 0;
  if (
    (priceOverridden || Math.abs(costDelta) >= 0.005) &&
    basePrimaryProfit != null &&
    basePrimaryProfit > 0.01 &&
    simPrimaryProfit != null &&
    simPrimaryProfit > 0.01
  ) {
    breakevenVolPct = (basePrimaryProfit / simPrimaryProfit - 1) * 100;
    if (baseCases > 0) {
      breakevenCasesDelta = baseCases * (breakevenVolPct / 100);
    }
  }

  // Period / Forecast Sales & Profit projection (anchored to un-simulated baseAvgBilledPrice to avoid double-counting global price levers)
  const casesOverridden =
    sim.simCases != null && Number.isFinite(Number(sim.simCases)) && Math.abs(Number(sim.simCases) - baseCases) >= 0.5;
  const salesProjectedCases =
    (salesRow?.volumeSource === 'elasticity' || salesRow?.volumeSource === 'drop') && salesRow?.casesSold != null
      ? Math.max(0, Number(salesRow.casesSold))
      : baseCases;
  const simCases = casesOverridden ? Math.max(0, Number(sim.simCases)) : salesProjectedCases;
  const baseAvgPrice =
    salesRow?.baseAvgBilledPrice > 0
      ? salesRow.baseAvgBilledPrice
      : salesRow?.avgBilledPrice > 0
        ? salesRow.avgBilledPrice
        : basePrimaryPrice;
  const simAvgPrice =
    salesRow && salesRow.casesSold > 0 && hasAnyAccountPriceOverride
      ? salesRow.avgBilledPrice
      : Math.max(0, baseAvgPrice + totalPrimaryDelta);
  const basePeriodRevenue =
    salesRow?.baseRevenue != null
      ? salesRow.baseRevenue
      : salesRow?.revenue != null
        ? salesRow.revenue
        : baseCases * baseAvgPrice;
  const simPeriodRevenue = simCases * simAvgPrice;
  const basePeriodProfit = basePeriodRevenue - baseCases * baseCost;
  const simPeriodProfit = simCases * (simAvgPrice - simCost);
  const periodProfitDelta = simPeriodProfit - basePeriodProfit;
  const simPeriodMargin = simPeriodRevenue > 0 ? (simPeriodProfit / simPeriodRevenue) * 100 : simPrimaryMargin;
  const simTotalLaborHrs = simCases * (simBakeryHrsPerCase + simPkgHrsPerCase);
  const simProfitPerLaborHr = simTotalLaborHrs > 0 ? simPeriodProfit / simTotalLaborHrs : null;

  const isDirty = Boolean(
    priceOverridden ||
    hasAnyAccountPriceOverride ||
    yieldOverridden ||
    bakeryHrsBatchOverridden ||
    pkgHrsBatchOverridden ||
    hasLineOverrides ||
    casesOverridden ||
    Math.abs(costDelta) >= 0.005
  );

  return {
    fg,
    isDirty,
    hasAnyAccountPriceOverride,
    accountPriceDeltas,
    baseCost,
    simCost,
    costDelta,
    baseComponents,
    simComponents: simComps,
    baseYield,
    simYield,
    yieldOverridden,
    baseBakeryHrsBatch,
    simBakeryHrsBatch: bakeryHrsBatchOverridden ? Math.max(0, Number(sim.bakeryHrsBatch)) : roundTo(lineBakeryHrsPerCase * baseYield, 3),
    bakeryHrsBatchOverridden,
    basePkgHrsBatch,
    simPkgHrsBatch: pkgHrsBatchOverridden ? Math.max(0, Number(sim.pkgHrsBatch)) : roundTo(linePkgHrsPerCase * baseYield, 3),
    pkgHrsBatchOverridden,
    simBakeryHrsPerCase,
    simPkgHrsPerCase,
    priceDelta,
    priceOverridden,
    basePrimaryPrice,
    simPrimaryPrice,
    basePrimaryProfit,
    simPrimaryProfit,
    basePrimaryMargin,
    simPrimaryMargin,
    simPrimaryBand: classifyMarginBand(simPrimaryMargin, simPrimaryPrice, settings),
    accountEntries,
    breakevenVolPct,
    breakevenCasesDelta,
    baseCases,
    simCases,
    casesOverridden,
    basePeriodRevenue,
    simPeriodRevenue,
    basePeriodProfit,
    simPeriodProfit,
    periodProfitDelta,
    simPeriodMargin,
    simProfitPerLaborHr,
    hasLineOverrides,
    treeChildren: simTreeChildren,
  };
}

/* ==========================================================================
   FORECASTING & PLANNING ENGINE
   Price-structure experimentation, proportional volume sensitivity ("Assume That"),
   Phase 1 (Fix the Red) & Phase 2 (Level the Playing Field) playbooks,
   Custom Rule Builder, Margin Spread Histogram, Customer Impact & Stress Tests.
   ========================================================================== */

const HISTOGRAM_BUCKETS = [
  { key: 'neg', label: '<0%', min: -Infinity, max: 0, tone: 'neg' },
  { key: 'm0_15', label: '0–15%', min: 0, max: 15, tone: 'low' },
  { key: 'm15_30', label: '15–30%', min: 15, max: 30, tone: 'low' },
  { key: 'm30_40', label: '30–40%', min: 30, max: 40, tone: 'watch' },
  { key: 'm40_50', label: '40–50%', min: 40, max: 50, tone: 'healthy' },
  { key: 'm50_60', label: '50–60%', min: 50, max: 60, tone: 'healthy' },
  { key: 'm60_75', label: '60–75%', min: 60, max: 75, tone: 'high' },
  { key: 'm75p', label: '75%+', min: 75, max: Infinity, tone: 'extreme' },
];

function computeMarginSpreadStats(marginsList) {
  const vals = marginsList.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  if (!vals.length) return { min: null, max: null, p10: null, p50: null, p90: null, iqrWidth: null, stdDev: null };
  const pct = (q) => {
    const idx = (vals.length - 1) * q;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return lo === hi ? vals[lo] : vals[lo] + (vals[hi] - vals[lo]) * (idx - lo);
  };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length;
  const p10 = pct(0.1);
  const p90 = pct(0.9);
  return {
    min: roundTo(vals[0], 1),
    max: roundTo(vals[vals.length - 1], 1),
    p10: roundTo(p10, 1),
    p50: roundTo(pct(0.5), 1),
    p90: roundTo(p90, 1),
    p10_90Width: roundTo(p90 - p10, 1),
    stdDev: roundTo(Math.sqrt(variance), 1),
  };
}

/**
 * Compute full Forecasting & Planning model from the current catalog, BOM model,
 * profits model, global simulation state, and "Assume That" elasticity settings.
 */
export function computeForecastPlan(catalog, model, profitsModel, options = {}) {
  const baseSettings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };
  const floorMargin =
    options.floorMargin != null && Number.isFinite(Number(options.floorMargin)) && Number(options.floorMargin) > 0
      ? Number(options.floorMargin)
      : baseSettings.redThreshold;
  const settings = {
    ...baseSettings,
    redThreshold: floorMargin,
    yellowThreshold: Math.max(baseSettings.yellowThreshold, floorMargin + 5),
  };
  const assumptions = {
    ...DEFAULT_FORECAST_ASSUMPTIONS,
    ...(options.assumptions || {}),
    itemOverrides: { ...(options.assumptions?.itemOverrides || {}) },
  };
  const whatIfCosts = options.whatIfCosts || {};
  const whatIfPriceDeltas = options.whatIfPriceDeltas || {};
  const whatIfProductSims = options.whatIfProductSims || {};
  const pausedSet = new Set(
    options.pausedFgIds instanceof Set
      ? [...options.pausedFgIds].map(Number)
      : Array.isArray(options.pausedFgIds)
        ? options.pausedFgIds.map(Number)
        : []
  );
  const simEnabled = options.simEnabled !== false;
  const ceilingMargin = Number(options.ceilingMargin) > 0 ? Number(options.ceilingMargin) : 65;

  const activePriceDeltas = {};
  const activeItemOverrides = {};
  if (simEnabled) {
    for (const [k, v] of Object.entries(whatIfPriceDeltas)) {
      if (!pausedSet.has(Number(k))) activePriceDeltas[k] = v;
    }
    for (const [k, v] of Object.entries(assumptions.itemOverrides)) {
      if (!pausedSet.has(Number(k))) activeItemOverrides[k] = v;
    }
  }
  const globalE = Math.max(0, Number(assumptions.elasticity) || 0);
  const applyToCuts = Boolean(assumptions.applyToCuts);
  const maxHikePct = assumptions.maxHikePct != null && Number(assumptions.maxHikePct) > 0 ? Number(assumptions.maxHikePct) : 0;
  const maxMarginPct = assumptions.maxMarginPct != null && Number(assumptions.maxMarginPct) > 0 && Number(assumptions.maxMarginPct) < 95 ? Number(assumptions.maxMarginPct) : 0;

  const hasRealSales = Boolean(profitsModel?.hasFilteredSales && profitsModel.productRows?.length > 0);
  const redTh = floorMargin;

  // Build canonical base SKU items (either real sold items from profitsModel, or active priced catalog preview)
  const rawEntries = [];
  if (hasRealSales) {
    for (const pr of profitsModel.productRows) {
      const baseCases = pr.baseCasesSoldRaw ?? pr.baseCasesSold ?? pr.casesSold ?? 0;
      if (baseCases <= 0 && !(pr.casesSold > 0)) continue;
      const basePrice = pr.baseAvgBilledPrice > 0 ? pr.baseAvgBilledPrice : (pr.fg?.baseEffectivePrice ?? 0);
      const baseCost = pr.baseUnitCost ?? pr.fg?.cascadedUnit ?? 0;
      const simCost = simEnabled ? (pr.unitCost ?? pr.fg?.whatIfUnit ?? baseCost) : baseCost;
      rawEntries.push({
        fgId: pr.fgId,
        fg: pr.fg,
        name: pr.name,
        sku: pr.sku,
        uom: pr.uom,
        hasRealSales: true,
        orderCount: pr.orderCount,
        baseCases,
        basePrice,
        baseCost,
        simCost,
        baseLaborHrsPerCase: baseCases > 0 ? (pr.baseLaborHours ?? pr.laborHours) / baseCases : (pr.fg?.baseLaborBakeryHrs ?? 0) + (pr.fg?.baseLaborPackagingHrs ?? 0),
        simLaborHrsPerCase: pr.fg?.totalLaborHrs ?? 0,
        marginDragPts: pr.marginDragPts || 0,
        accountBreakdown: pr.accountBreakdown || [],
      });
    }
  } else {
    // Graceful catalog preview fallback (100 preview cases per active priced FG so all tools work without synced sales orders)
    for (const fg of model?.fgRows || []) {
      if (fg.isIgnored || !fg.bomId || !(fg.baseEffectivePrice > 0)) continue;
      const baseCost = fg.cascadedUnit ?? 0;
      const simCost = simEnabled ? (fg.whatIfUnit ?? baseCost) : baseCost;
      rawEntries.push({
        fgId: fg.id,
        fg,
        name: fg.name,
        sku: fg.sku,
        uom: fg.uom,
        hasRealSales: false,
        orderCount: 0,
        baseCases: 100,
        basePrice: fg.baseEffectivePrice,
        baseCost,
        simCost,
        baseLaborHrsPerCase: (fg.baseLaborBakeryHrs ?? 0) + (fg.baseLaborPackagingHrs ?? 0),
        simLaborHrsPerCase: fg.totalLaborHrs ?? 0,
        marginDragPts: 0,
        accountBreakdown: [],
      });
    }
  }

  // Helper to evaluate the full portfolio at any chosen elasticity `evalE` (used for main plan + stress-test matrix)
  const evaluatePortfolio = (evalE, { useCurrentSim = true, ignoreOverrides = false } = {}) => {
    let baseRev = 0;
    let simRev = 0;
    let baseCogs = 0;
    let simCogs = 0;
    let baseCasesTot = 0;
    let simCasesTot = 0;
    let baseLabHrs = 0;
    let simLabHrs = 0;
    let baseRedRev = 0;
    let simRedRev = 0;
    let baseRedSkus = 0;
    let simRedSkus = 0;
    let baseLosingSkus = 0;
    let simLosingSkus = 0;
    let baseLosingDollars = 0;
    let simLosingDollars = 0;
    let droppedSkus = 0;

    const makeBands = () => ({
      negative: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
      low: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
      watch: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
      healthy: { revenue: 0, profit: 0, cases: 0, skuCount: 0, revSharePct: 0 },
    });
    const baseBands = makeBands();
    const simBands = makeBands();

    const evalRows = [];

    for (const item of rawEntries) {
      const bCases = item.baseCases;
      const bPrice = item.basePrice;
      const bCost = item.baseCost;
      const sCost = useCurrentSim ? item.simCost : bCost;
      const pDelta = useCurrentSim ? (Number(activePriceDeltas[item.fgId]) || 0) : 0;
      const sPrice = Math.abs(pDelta) >= 0.0001 ? Math.max(0, bPrice + pDelta) : bPrice;
      const ov = useCurrentSim && !ignoreOverrides ? (activeItemOverrides[item.fgId] || null) : null;
      const manualCases = simEnabled && useCurrentSim && !pausedSet.has(item.fgId) && whatIfProductSims[item.fgId]?.simCases != null
        ? Math.max(0, Number(whatIfProductSims[item.fgId].simCases))
        : null;

      let sCases = bCases;
      let volChangePct = 0;
      let volSource = 'baseline';
      let effE = evalE;

      if (manualCases != null) {
        sCases = manualCases;
        volChangePct = bCases > 0 ? roundTo(((sCases - bCases) / bCases) * 100, 1) : 0;
        volSource = 'manual';
        effE = 0;
      } else {
        const proj = projectElasticityVolume(bCases, bPrice, sPrice, evalE, { applyToCuts, override: ov });
        sCases = proj.projectedCases;
        volChangePct = proj.volumeChangePct;
        effE = proj.effectiveElasticity;
        if (proj.mode === 'drop') volSource = 'drop';
        else if (proj.mode === 'keep') volSource = 'keep';
        else if (Math.abs(sCases - bCases) >= 0.001) volSource = 'elasticity';
      }

      const bRowRev = bCases * bPrice;
      const sRowRev = sCases * sPrice;
      const bRowCogs = bCases * bCost;
      const sRowCogs = sCases * sCost;
      const bRowProf = bRowRev - bRowCogs;
      const sRowProf = sRowRev - sRowCogs;
      const bMargin = marginPct(bPrice, bCost);
      const sMargin = marginPct(sPrice, sCost);
      const bBand = classifyMarginBand(bMargin, bPrice, settings);
      const sBand = classifyMarginBand(sMargin, sPrice, settings);
      const bRowLab = bCases * item.baseLaborHrsPerCase;
      const sRowLab = sCases * (useCurrentSim ? item.simLaborHrsPerCase : item.baseLaborHrsPerCase);

      baseRev += bRowRev;
      simRev += sRowRev;
      baseCogs += bRowCogs;
      simCogs += sRowCogs;
      baseCasesTot += bCases;
      simCasesTot += sCases;
      baseLabHrs += bRowLab;
      simLabHrs += sRowLab;

      if (baseBands[bBand] && bCases > 0) {
        baseBands[bBand].revenue += bRowRev;
        baseBands[bBand].profit += bRowProf;
        baseBands[bBand].cases += bCases;
        baseBands[bBand].skuCount += 1;
      }
      if (simBands[sBand] && sCases > 0) {
        simBands[sBand].revenue += sRowRev;
        simBands[sBand].profit += sRowProf;
        simBands[sBand].cases += sCases;
        simBands[sBand].skuCount += 1;
      }

      if (bBand === 'negative' || bBand === 'low') {
        baseRedRev += bRowRev;
        baseRedSkus += 1;
      }
      if (bRowProf < -0.005) {
        baseLosingSkus += 1;
        baseLosingDollars += bRowProf;
      }
      if (sCases > 0) {
        if (sBand === 'negative' || sBand === 'low') {
          simRedRev += sRowRev;
          simRedSkus += 1;
        }
        if (sRowProf < -0.005) {
          simLosingSkus += 1;
          simLosingDollars += sRowProf;
        }
      } else if (volSource === 'drop' || (bCases > 0 && sCases === 0)) {
        droppedSkus += 1;
      }

      evalRows.push({
        item,
        bCases,
        sCases,
        bPrice,
        sPrice,
        pDelta,
        bCost,
        sCost,
        bRowRev,
        sRowRev,
        bRowCogs,
        sRowCogs,
        bRowProf,
        sRowProf,
        bMargin,
        sMargin,
        bBand,
        sBand,
        bRowLab,
        sRowLab,
        volChangePct,
        volSource,
        effE,
        ov,
      });
    }

    for (const bk of Object.keys(baseBands)) {
      baseBands[bk].revSharePct = baseRev > 0 ? (baseBands[bk].revenue / baseRev) * 100 : 0;
      simBands[bk].revSharePct = simRev > 0 ? (simBands[bk].revenue / simRev) * 100 : 0;
    }

    const baseProfit = baseRev - baseCogs;
    const simProfit = simRev - simCogs;
    const baseMargin = baseRev > 0 ? (baseProfit / baseRev) * 100 : null;
    const simMargin = simRev > 0 ? (simProfit / simRev) * 100 : null;
    const baseRedRevPct = baseRev > 0 ? (baseRedRev / baseRev) * 100 : 0;
    const simRedRevPct = simRev > 0 ? (simRedRev / simRev) * 100 : 0;

    return {
      elasticity: evalE,
      baseRevenue: baseRev,
      revenue: simRev,
      revenueDelta: simRev - baseRev,
      revenueDeltaPct: baseRev > 0 ? ((simRev - baseRev) / baseRev) * 100 : 0,
      baseCogs,
      cogs: simCogs,
      cogsDelta: simCogs - baseCogs,
      baseProfit,
      profit: simProfit,
      profitDelta: simProfit - baseProfit,
      profitDeltaPct: Math.abs(baseProfit) > 1 ? ((simProfit - baseProfit) / Math.abs(baseProfit)) * 100 : 0,
      baseMargin,
      blendedMargin: simMargin,
      marginDeltaPts: baseMargin != null && simMargin != null ? simMargin - baseMargin : 0,
      baseCases: roundTo(baseCasesTot, 2),
      cases: roundTo(simCasesTot, 2),
      casesDelta: roundTo(simCasesTot - baseCasesTot, 2),
      casesDeltaPct: baseCasesTot > 0 ? ((simCasesTot - baseCasesTot) / baseCasesTot) * 100 : 0,
      baseLaborHours: baseLabHrs,
      laborHours: simLabHrs,
      laborHoursDelta: simLabHrs - baseLabHrs,
      baseBands,
      bands: simBands,
      baseRedRevPct,
      redRevPct: simRedRevPct,
      redRevDeltaPts: simRedRevPct - baseRedRevPct,
      baseRedSkus,
      redSkus: simRedSkus,
      baseLosingSkus,
      losingSkus: simLosingSkus,
      baseLosingDollars,
      losingDollars: simLosingDollars,
      droppedSkus,
      evalRows,
    };
  };

  const mainEval = evaluatePortfolio(globalE, { useCurrentSim: true });
  const holdVolEval = evaluatePortfolio(0, { useCurrentSim: true });

  // Build rich per-SKU planning rows
  const rows = [];
  let changedSkuCount = 0;
  let raisedSkuCount = 0;
  let loweredSkuCount = 0;
  let weightedPriceDeltaSum = 0;
  let maxPriceHikePct = 0;

  // Customer impact aggregation
  const custMap = new Map();

  // Margin histogram (tone dynamically reflects active floor/watch thresholds)
  const histogram = HISTOGRAM_BUCKETS.map((b) => {
    let tone = b.tone;
    if (b.max <= 0) tone = 'neg';
    else if (b.max <= redTh) tone = 'low';
    else if (b.min < settings.yellowThreshold) tone = 'watch';
    else if (b.min < 60) tone = 'healthy';
    else if (b.min < 75) tone = 'high';
    else tone = 'extreme';
    return {
      ...b,
      tone,
      baseSkus: 0,
      simSkus: 0,
      baseRev: 0,
      simRev: 0,
      baseRevPct: 0,
      simRevPct: 0,
    };
  });

  const findHistBucket = (m) => {
    if (m == null || !Number.isFinite(m)) return null;
    return histogram.find((b) => m >= b.min && m < b.max) || histogram[histogram.length - 1];
  };

  for (const er of mainEval.evalRows) {
    const it = er.item;
    const priceChangePct = er.bPrice > 0 ? roundTo(((er.sPrice - er.bPrice) / er.bPrice) * 100, 1) : 0;
    const profitDelta = er.sRowProf - er.bRowProf;
    const volHoldProfit = er.bCases * (er.sPrice - er.sCost);
    const volHoldProfitDelta = volHoldProfit - er.bRowProf;
    const priceToFloor = minPriceForMargin(er.sCost, redTh);
    const priceToCeiling = priceForMargin(er.sCost, ceilingMargin);
    const optimalPrice = computeOptimalPriceForItem(er.bPrice, er.sCost, er.effE, {
      maxHikePct: maxHikePct || null,
      maxMarginPct: maxMarginPct || null,
      allowCut: false,
    });

    // Break-even volume cushion & max safe elasticity
    const bUnitProf = er.bPrice - er.bCost;
    const sUnitProf = er.sPrice - er.sCost;
    let breakevenVolDropPct = null;
    let maxSafeElasticity = null;
    if (er.pDelta > 0.004) {
      if (bUnitProf <= 0.005) {
        breakevenVolDropPct = sUnitProf >= 0 ? 100 : 0;
        maxSafeElasticity = sUnitProf >= 0 ? Infinity : 0;
      } else if (sUnitProf > bUnitProf) {
        const volDropFrac = 1 - bUnitProf / sUnitProf;
        const pricePctFrac = er.bPrice > 0 ? (er.sPrice - er.bPrice) / er.bPrice : 0;
        breakevenVolDropPct = roundTo(volDropFrac * 100, 1);
        maxSafeElasticity = pricePctFrac > 1e-6 ? roundTo(volDropFrac / pricePctFrac, 2) : null;
      } else if (sUnitProf > 0.005) {
        // Cost hike outweighed the price rise: report negative cushion / needed gain
        breakevenVolDropPct = null;
        maxSafeElasticity = 0;
      }
    } else if (er.pDelta < -0.004 && bUnitProf > 0.005 && sUnitProf > 0.005) {
      // Price cut: positive % volume GAIN needed to break even
      breakevenVolDropPct = roundTo((bUnitProf / sUnitProf - 1) * 100, 1);
    }

    const savedPriceDelta = Number(whatIfPriceDeltas[it.fgId]) || 0;
    const savedOv = assumptions.itemOverrides[it.fgId] || null;
    const costDelta = er.sCost - er.bCost;
    const hasActiveCostChange = Math.abs(costDelta) >= 0.005;
    const leafMap = model?.leafUsagePerUnit?.get(it.fgId);
    let hasSavedLeafCostSim = false;
    if (leafMap && Object.keys(whatIfCosts).length > 0) {
      for (const cidStr of Object.keys(whatIfCosts)) {
        if (leafMap.has(Number(cidStr))) {
          hasSavedLeafCostSim = true;
          break;
        }
      }
    }
    const prodSimEntry = whatIfProductSims[it.fgId] || null;
    const hasSavedRecipeSim = Boolean(
      prodSimEntry && (
        prodSimEntry.batchYield != null ||
        prodSimEntry.bakeryHrsBatch != null ||
        prodSimEntry.pkgHrsBatch != null ||
        (prodSimEntry.lineOverrides && Object.keys(prodSimEntry.lineOverrides).length > 0)
      )
    );
    const isCostAffected = Boolean(hasActiveCostChange || hasSavedLeafCostSim || hasSavedRecipeSim);
    const hasDirectPlanEdit = Boolean(
      Math.abs(savedPriceDelta) >= 0.005 ||
      savedOv?.mode === 'drop' ||
      savedOv?.mode === 'keep' ||
      savedOv?.elasticity != null ||
      prodSimEntry?.simCases != null
    );
    const isSavedChanged = hasDirectPlanEdit;
    const isChanged = Boolean(
      Math.abs(er.pDelta) >= 0.005 ||
      er.volSource === 'drop' ||
      er.volSource === 'keep' ||
      er.volSource === 'manual' ||
      er.ov?.elasticity != null
    );
    if (isChanged) changedSkuCount++;
    if (er.pDelta > 0.004) {
      raisedSkuCount++;
      if (priceChangePct > maxPriceHikePct) maxPriceHikePct = priceChangePct;
    } else if (er.pDelta < -0.004) {
      loweredSkuCount++;
    }
    weightedPriceDeltaSum += er.bCases * (er.sPrice - er.bPrice);

    // Priority score: money losers first, then severe red high-volume drags, then watch, then extreme high-margin outliers
    const gapToFloor = er.bMargin != null && er.bMargin < redTh ? (redTh - er.bMargin) : 0;
    const lossBoost = er.bRowProf < 0 ? 1000000 + Math.abs(er.bRowProf) * 10 : 0;
    const redBoost = er.bMargin != null && er.bMargin < redTh ? 100000 + gapToFloor * Math.max(1, er.bRowRev / 500) : 0;
    const priorityScore = lossBoost + redBoost + Math.max(0, -it.marginDragPts) * 10000 + (er.bRowRev / 1000);

    // Histogram accumulation
    const bHist = findHistBucket(er.bMargin);
    if (bHist && er.bCases > 0) {
      bHist.baseSkus += 1;
      bHist.baseRev += er.bRowRev;
    }
    const sHist = findHistBucket(er.sMargin);
    if (sHist && er.sCases > 0) {
      sHist.simSkus += 1;
      sHist.simRev += er.sRowRev;
    }

    // Customer impact aggregation (proportional scaling per account)
    const caseScale = er.bCases > 0 ? er.sCases / er.bCases : 0;
    for (const ab of it.accountBreakdown || []) {
      const accBaseCases = ab.baseCases ?? ab.cases ?? 0;
      const accBaseRev = ab.baseRevenue ?? ab.revenue ?? 0;
      const accBaseCogs = ab.baseCogs ?? ab.cogs ?? 0;
      const accBaseProf = accBaseRev - accBaseCogs;
      const accBasePrice = accBaseCases > 0 ? accBaseRev / accBaseCases : er.bPrice;
      const accSimCases = accBaseCases * caseScale;
      const accSimPrice = Math.max(0, accBasePrice + er.pDelta);
      const accSimRev = accSimCases * accSimPrice;
      const accSimCogs = accSimCases * er.sCost;
      const accSimProf = accSimRev - accSimCogs;

      let cm = custMap.get(ab.accountId);
      if (!cm) {
        cm = {
          accountId: ab.accountId,
          accountName: ab.accountName,
          accountShort: ab.accountShort || ab.accountName,
          accountColor: ab.accountColor || '#334155',
          totalSkus: 0,
          changedSkus: 0,
          baseCases: 0,
          simCases: 0,
          baseRevenue: 0,
          simRevenue: 0,
          baseCogs: 0,
          simCogs: 0,
          baseProfit: 0,
          simProfit: 0,
          weightedPriceChangeNum: 0,
        };
        custMap.set(ab.accountId, cm);
      }
      cm.totalSkus += 1;
      if (isChanged) cm.changedSkus += 1;
      cm.baseCases += accBaseCases;
      cm.simCases += accSimCases;
      cm.baseRevenue += accBaseRev;
      cm.simRevenue += accSimRev;
      cm.baseCogs += accBaseCogs;
      cm.simCogs += accSimCogs;
      cm.baseProfit += accBaseProf;
      cm.simProfit += accSimProf;
      const accPct = accBasePrice > 0 ? ((accSimPrice - accBasePrice) / accBasePrice) * 100 : 0;
      cm.weightedPriceChangeNum += accBaseRev * accPct;
    }

    rows.push({
      fgId: it.fgId,
      fg: it.fg,
      name: it.name,
      sku: it.sku,
      uom: it.uom,
      hasRealSales: it.hasRealSales,
      orderCount: it.orderCount,
      basePrice: er.bPrice,
      simPrice: er.sPrice,
      priceDelta: er.pDelta,
      savedPriceDelta,
      priceChangePct,
      baseCost: er.bCost,
      simCost: er.sCost,
      costDelta,
      isCostAffected,
      hasDirectPlanEdit,
      baseMargin: er.bMargin,
      simMargin: er.sMargin,
      marginDeltaPts: er.bMargin != null && er.sMargin != null ? roundTo(er.sMargin - er.bMargin, 1) : 0,
      baseBand: er.bBand,
      simBand: er.sBand,
      baseCases: roundTo(er.bCases, 2),
      simCases: roundTo(er.sCases, 2),
      casesDelta: roundTo(er.sCases - er.bCases, 2),
      volumeChangePct: er.volChangePct,
      volumeSource: er.volSource,
      effectiveElasticity: er.effE,
      itemOverride: er.ov,
      savedOverride: savedOv,
      baseRevenue: er.bRowRev,
      simRevenue: er.sRowRev,
      revenueDelta: er.sRowRev - er.bRowRev,
      baseProfit: er.bRowProf,
      simProfit: er.sRowProf,
      profitDelta,
      volHoldProfitDelta,
      baseLaborHours: er.bRowLab,
      simLaborHours: er.sRowLab,
      laborHoursDelta: er.sRowLab - er.bRowLab,
      baseProfitPerLaborHr: er.bRowLab > 0 ? er.bRowProf / er.bRowLab : null,
      simProfitPerLaborHr: er.sRowLab > 0 ? er.sRowProf / er.sRowLab : null,
      marginDragPts: it.marginDragPts,
      priceToFloor,
      priceToCeiling,
      optimalPrice,
      breakevenVolDropPct,
      maxSafeElasticity,
      isCapped: Boolean(maxHikePct > 0 && er.pDelta > 0.004 && Math.abs(priceChangePct - maxHikePct) <= 0.15),
      exceedsCap: maxHikePct > 0 && priceChangePct > maxHikePct + 0.15,
      isMarginCapped: Boolean(maxMarginPct > 0 && er.pDelta > 0.004 && er.sMargin != null && Math.abs(er.sMargin - maxMarginPct) <= 0.18),
      exceedsMarginCap: Boolean(maxMarginPct > 0 && er.pDelta > 0.004 && er.sMargin != null && er.sMargin > maxMarginPct + 0.18),
      isChanged,
      isSavedChanged,
      isPaused: pausedSet.has(it.fgId),
      priorityScore,
      accountBreakdown: it.accountBreakdown,
    });
  }

  for (const hb of histogram) {
    hb.baseRevPct = mainEval.baseRevenue > 0 ? roundTo((hb.baseRev / mainEval.baseRevenue) * 100, 1) : 0;
    hb.simRevPct = mainEval.revenue > 0 ? roundTo((hb.simRev / mainEval.revenue) * 100, 1) : 0;
  }

  const baseSpread = computeMarginSpreadStats(rows.filter((r) => r.baseCases > 0).map((r) => r.baseMargin));
  const simSpread = computeMarginSpreadStats(rows.filter((r) => r.simCases > 0).map((r) => r.simMargin));

  const customerImpacts = [...custMap.values()]
    .map((c) => {
      const bM = c.baseRevenue > 0 ? (c.baseProfit / c.baseRevenue) * 100 : null;
      const sM = c.simRevenue > 0 ? (c.simProfit / c.simRevenue) * 100 : null;
      return {
        ...c,
        avgPriceChangePct: c.baseRevenue > 0 ? roundTo(c.weightedPriceChangeNum / c.baseRevenue, 1) : 0,
        revenueDelta: c.simRevenue - c.baseRevenue,
        profitDelta: c.simProfit - c.baseProfit,
        baseMargin: bM,
        simMargin: sM,
        marginDeltaPts: bM != null && sM != null ? roundTo(sM - bM, 1) : 0,
      };
    })
    .sort((a, b) => b.baseRevenue - a.baseRevenue);

  // Elasticity Stress-Test Matrix across standard assumptions
  const stressLevels = [
    { e: 0.0, label: '0% (Hold Vol)', desc: 'Best case — no volume loss' },
    { e: 0.3, label: '−3% / +10%', desc: 'Very sticky specialty items' },
    { e: 0.5, label: '−5% / +10%', desc: 'Sticky wholesale baseline' },
    { e: 1.0, label: '−10% / +10%', desc: '1-for-1 proportional drop' },
    { e: 1.5, label: '−15% / +10%', desc: 'Price-sensitive buyers' },
    { e: 2.0, label: '−20% / +10%', desc: 'Severe churn stress test' },
  ];
  const stressTests = stressLevels.map((lvl) => {
    const ev = evaluatePortfolio(lvl.e, { useCurrentSim: true, ignoreOverrides: false });
    return {
      elasticity: lvl.e,
      label: lvl.label,
      desc: lvl.desc,
      isCurrent: Math.abs(lvl.e - globalE) < 0.025,
      revenue: ev.revenue,
      revenueDelta: ev.revenueDelta,
      profit: ev.profit,
      profitDelta: ev.profitDelta,
      blendedMargin: ev.blendedMargin,
      marginDeltaPts: ev.marginDeltaPts,
      cases: ev.cases,
      casesDeltaPct: ev.casesDeltaPct,
      laborHoursDelta: ev.laborHoursDelta,
      redRevPct: ev.redRevPct,
    };
  });

  // Portfolio Break-Even Elasticity: highest e where net profit delta stays >= 0
  let breakevenElasticity = null;
  if (changedSkuCount > 0 && holdVolEval.profitDelta > 0.5) {
    const atHigh = evaluatePortfolio(10, { useCurrentSim: true });
    if (atHigh.profitDelta >= 0) {
      breakevenElasticity = Infinity;
    } else {
      let lo = 0;
      let hi = 10;
      for (let i = 0; i < 28; i++) {
        const mid = (lo + hi) / 2;
        if (evaluatePortfolio(mid, { useCurrentSim: true }).profitDelta >= 0) lo = mid;
        else hi = mid;
      }
      breakevenElasticity = roundTo(lo, 2);
    }
  }

  return {
    hasRealSales,
    isCatalogPreview: !hasRealSales,
    assumptions,
    floorMargin: redTh,
    ceilingMargin,
    summary: {
      ...mainEval,
      evalRows: undefined,
      baseActiveSkuCount: rows.filter((r) => r.baseCases > 0).length,
      activeSkuCount: rows.filter((r) => r.simCases > 0).length,
      baseProfitPerLaborHr: mainEval.baseLaborHours > 0 ? mainEval.baseProfit / mainEval.baseLaborHours : null,
      simProfitPerLaborHr: mainEval.laborHours > 0 ? mainEval.profit / mainEval.laborHours : null,
      laborHoursDeltaPct: mainEval.baseLaborHours > 0 ? roundTo((mainEval.laborHoursDelta / mainEval.baseLaborHours) * 100, 1) : 0,
      volumeHoldProfit: holdVolEval.profit,
      volumeHoldProfitDelta: holdVolEval.profitDelta,
      volumeHoldRevenue: holdVolEval.revenue,
      elasticityDragDollars: mainEval.profit - holdVolEval.profit,
      changedSkuCount,
      raisedSkuCount,
      loweredSkuCount,
      avgPriceChangePct: mainEval.baseRevenue > 0 ? roundTo((weightedPriceDeltaSum / mainEval.baseRevenue) * 100, 1) : 0,
      maxPriceHikePct: roundTo(maxPriceHikePct, 1),
      breakevenElasticity,
    },
    rows,
    histogram,
    baseSpread,
    simSpread,
    customerImpacts,
    stressTests,
  };
}

/**
 * Generate a 1-click Phase 1 (Fix the Red) or Phase 2 (Level the Playing Field)
 * pricing strategy playbook. Returns `{ priceDeltas, itemOverrides, label, phase, changedCount }`.
 */
export function generatePricePlaybook(playbookId, planRows, params = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...(params.settings || {}) };
  const redTh = params.floorMargin != null ? Number(params.floorMargin) : settings.redThreshold;
  const ceilingMargin = params.ceilingMargin != null ? Number(params.ceilingMargin) : 65;
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const applyToCuts = Boolean(params.applyToCuts);
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;
  const maxMarginPct = params.maxMarginPct != null && Number(params.maxMarginPct) > 0 && Number(params.maxMarginPct) < 95 ? Number(params.maxMarginPct) : 0;
  const maxCutPct = params.maxCutPct != null && Number(params.maxCutPct) > 0
    ? Number(params.maxCutPct)
    : (maxHikePct > 0 ? Math.min(15, maxHikePct) : 0);
  const baseDeltas = params.layerOnCurrent ? { ...(params.currentPriceDeltas || {}) } : {};
  const baseOverrides = params.layerOnCurrent ? structuredClone(params.currentItemOverrides || {}) : {};

  const priceDeltas = { ...baseDeltas };
  const itemOverrides = { ...baseOverrides };

  const clampHike = (basePrice, targetPrice, cost = 0) => {
    if (basePrice <= 0) return targetPrice;
    if (targetPrice > basePrice) {
      return capUpperPrice(basePrice, targetPrice, cost, { maxHikePct, maxMarginPct });
    }
    return targetPrice;
  };

  const clampCut = (basePrice, targetPrice, cost) => {
    if (basePrice <= 0) return targetPrice;
    let out = targetPrice;
    if (maxCutPct > 0 && out < basePrice) {
      out = Math.max(out, basePrice * (1 - maxCutPct / 100));
    }
    if (cost > 0) out = Math.max(out, cost * 1.1);
    return out;
  };

  const setTargetPrice = (row, targetPrice, minMarginGuarantee = null) => {
    let delta = roundTo(targetPrice - row.basePrice, 2);
    const uncappedFloor = maxHikePct === 0 && (maxMarginPct === 0 || (minMarginGuarantee != null && minMarginGuarantee <= maxMarginPct));
    if (minMarginGuarantee != null && uncappedFloor) {
      const m = marginPct(row.basePrice + delta, row.simCost);
      if (m != null && m < minMarginGuarantee) delta = roundTo(delta + 0.01, 2);
    }
    if (maxMarginPct > 0 && delta > 0) {
      const m = marginPct(row.basePrice + delta, row.simCost);
      if (m != null && m > maxMarginPct && row.basePrice + delta - 0.01 >= row.basePrice) {
        delta = roundTo(delta - 0.01, 2);
      }
    }
    if (Math.abs(delta) >= 0.01) priceDeltas[row.fgId] = delta;
    else delete priceDeltas[row.fgId];
  };

  const floorPrice = (cost, pct) => minPriceForMargin(cost, pct);

  const rows = Array.isArray(planRows) ? planRows : [];
  let label = 'Custom Playbook';
  let phase = 1;

  if (playbookId === 'stop_bleeding') {
    label = 'Stop the Bleeding (10% Safety Floor)';
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < 10 && r.basePrice > 0) {
        const target = floorPrice(r.simCost, 10);
        if (target && target > r.basePrice) {
          setTargetPrice(r, clampHike(r.basePrice, target, r.simCost), 10);
        }
      }
    }
  } else if (playbookId === 'gentle_red') {
    label = `Gentle Red Rescue (+5% on Under-${redTh}%)`;
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < redTh && r.basePrice > 0) {
        setTargetPrice(r, clampHike(r.basePrice, r.basePrice * 1.05, r.simCost));
      }
    }
  } else if (playbookId === 'medium_red') {
    label = `Medium Red Rescue (+10% on Under-${redTh}%)`;
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < redTh && r.basePrice > 0) {
        setTargetPrice(r, clampHike(r.basePrice, r.basePrice * 1.1, r.simCost));
      }
    }
  } else if (playbookId === 'halfway_floor') {
    label = `Halfway to ${redTh}% Floor`;
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < redTh && r.basePrice > 0) {
        const floorP = floorPrice(r.simCost, redTh);
        if (floorP && floorP > r.basePrice) {
          const midP = r.basePrice + (floorP - r.basePrice) * 0.5;
          setTargetPrice(r, clampHike(r.basePrice, midP, r.simCost));
        }
      }
    }
  } else if (playbookId === 'floor_30') {
    label = `Lift All Red to ${redTh}% Floor`;
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < redTh && r.basePrice > 0) {
        const floorP = floorPrice(r.simCost, redTh);
        if (floorP && floorP > r.basePrice) {
          setTargetPrice(r, clampHike(r.basePrice, floorP, r.simCost), redTh);
        }
      }
    }
  } else if (playbookId === 'top5_drags') {
    label = `Fix Top 5 Margin Drags Only`;
    const candidates = rows
      .filter((r) => (r.baseMargin != null && r.baseMargin < redTh) || r.baseProfit < 0)
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, 5);
    for (const r of candidates) {
      const floorP = floorPrice(r.simCost, redTh);
      if (floorP && floorP > r.basePrice) {
        setTargetPrice(r, clampHike(r.basePrice, floorP, r.simCost), redTh);
      }
    }
  } else if (playbookId === 'optimize_red') {
    label = 'Max-Profit Solver (Red Items Only)';
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < redTh && r.basePrice > 0) {
        const opt = computeOptimalPriceForItem(r.basePrice, r.simCost, elasticity, {
          maxHikePct: maxHikePct || null,
          maxMarginPct: maxMarginPct || null,
          allowCut: false,
        });
        if (opt && opt > r.basePrice) setTargetPrice(r, opt);
      }
    }
  } else if (playbookId === 'drop_losers') {
    label = 'Stop Below-Cost SKUs (<0%)';
    for (const r of rows) {
      if (r.baseProfit < -0.005 || (r.baseMargin != null && r.baseMargin < 0)) {
        itemOverrides[r.fgId] = { ...(itemOverrides[r.fgId] || {}), mode: 'drop' };
      }
    }
  } else if (playbookId === 'prune_under_20') {
    label = 'Stop Severe Red SKUs (<20% Margin)';
    for (const r of rows) {
      if (r.baseMargin != null && r.baseMargin < 20) {
        itemOverrides[r.fgId] = { ...(itemOverrides[r.fgId] || {}), mode: 'drop' };
      }
    }
  } else if (playbookId === 'prune_low_profit_hr') {
    const minPph = params.minProfitPerHr != null ? Number(params.minProfitPerHr) : 25;
    label = `Stop Low $/Hr Work Hogs (<$${minPph}/hr)`;
    for (const r of rows) {
      if (r.baseProfit < 0 || (r.baseProfitPerLaborHr != null && r.baseProfitPerLaborHr < minPph)) {
        itemOverrides[r.fgId] = { ...(itemOverrides[r.fgId] || {}), mode: 'drop' };
      }
    }
  } else if (playbookId === 'pareto_focus') {
    const keepShare = params.keepProfitShare != null ? Number(params.keepProfitShare) : 0.85;
    label = `80/20 Focus (Keep Top ${Math.round(keepShare * 100)}% Profit, Stop Tail)`;
    const sorted = rows.slice().sort((a, b) => b.baseProfit - a.baseProfit);
    const totalPos = sorted.reduce((s, r) => s + (r.baseProfit > 0 ? r.baseProfit : 0), 0);
    let cum = 0;
    let keepDone = false;
    for (const r of sorted) {
      if (r.baseProfit <= 0) {
        itemOverrides[r.fgId] = { ...(itemOverrides[r.fgId] || {}), mode: 'drop' };
      } else if (keepDone) {
        itemOverrides[r.fgId] = { ...(itemOverrides[r.fgId] || {}), mode: 'drop' };
      } else {
        cum += r.baseProfit;
        if (totalPos > 0 && cum / totalPos >= keepShare) keepDone = true;
      }
    }
  } else if (playbookId === 'level_corridor') {
    phase = 2;
    label = `Corridor Leveling (${redTh}%–${ceilingMargin}%)`;
    for (const r of rows) {
      if (r.basePrice <= 0 || r.baseMargin == null) continue;
      if (r.baseMargin < redTh) {
        const floorP = floorPrice(r.simCost, redTh);
        if (floorP && floorP > r.basePrice) setTargetPrice(r, clampHike(r.basePrice, floorP, r.simCost), redTh);
      } else if (r.baseMargin > ceilingMargin) {
        const ceilP = priceForMargin(r.simCost, ceilingMargin);
        if (ceilP && ceilP < r.basePrice) setTargetPrice(r, clampCut(r.basePrice, ceilP, r.simCost));
      }
    }
  } else if (playbookId === 'self_funded_level') {
    phase = 2;
    label = `Self-Funded Rebalance (${redTh}% Floor + Funded Trim >${ceilingMargin}%)`;
    const reinvestShare = params.reinvestShare != null ? Number(params.reinvestShare) : 0.35;
    let phase1ProfitGain = 0;

    // Step 1: Raise Red items to floor (capped) & measure realistic profit gain under current elasticity
    for (const r of rows) {
      if (r.basePrice <= 0 || r.baseMargin == null || r.baseMargin >= redTh) continue;
      const floorP = floorPrice(r.simCost, redTh);
      if (!floorP || floorP <= r.basePrice) continue;
      const targetP = clampHike(r.basePrice, floorP, r.simCost);
      setTargetPrice(r, targetP, redTh);
      const proj = projectElasticityVolume(r.baseCases, r.basePrice, targetP, elasticity, { applyToCuts });
      const newProf = proj.projectedCases * (targetP - r.simCost);
      phase1ProfitGain += newProf - r.baseProfit;
    }

    // Step 2: Reinvest a bounded share (default 35%) of Phase 1 profit gain to lower extreme >ceiling outliers
    let budgetLeft = Math.max(0, phase1ProfitGain * reinvestShare);
    const extremeRows = rows
      .filter((r) => r.basePrice > 0 && r.baseMargin != null && r.baseMargin > ceilingMargin && r.baseCases > 0)
      .sort((a, b) => (b.baseMargin || 0) - (a.baseMargin || 0));

    for (const r of extremeRows) {
      if (budgetLeft <= 1) break;
      const ceilP = priceForMargin(r.simCost, ceilingMargin);
      if (!ceilP || ceilP >= r.basePrice) continue;
      const maxTargetP = clampCut(r.basePrice, ceilP, r.simCost);
      const fullProj = projectElasticityVolume(r.baseCases, r.basePrice, maxTargetP, elasticity, { applyToCuts });
      const fullCost = r.baseProfit - fullProj.projectedCases * (maxTargetP - r.simCost);
      if (fullCost <= 0) {
        // If volume gain makes the cut profit-neutral/positive, apply full trim for free!
        setTargetPrice(r, maxTargetP);
      } else if (fullCost <= budgetLeft) {
        setTargetPrice(r, maxTargetP);
        budgetLeft -= fullCost;
      } else {
        // Apply partial trim proportional to remaining budget
        const frac = Math.max(0, Math.min(1, budgetLeft / fullCost));
        const partialP = roundTo(r.basePrice - (r.basePrice - maxTargetP) * frac, 2);
        if (partialP < r.basePrice - 0.01) {
          setTargetPrice(r, partialP);
        }
        budgetLeft = 0;
      }
    }
  } else if (playbookId === 'soften_extremes') {
    phase = 2;
    label = `Soften Extreme Outliers (> ${ceilingMargin}% by −5%)`;
    for (const r of rows) {
      if (r.basePrice > 0 && r.baseMargin != null && r.baseMargin > ceilingMargin) {
        setTargetPrice(r, clampCut(r.basePrice, r.basePrice * 0.95, r.simCost));
      }
    }
  } else if (playbookId === 'optimize_all') {
    phase = 2;
    label = 'Max-Profit Solver (Full Catalog)';
    for (const r of rows) {
      if (r.basePrice <= 0) continue;
      const opt = computeOptimalPriceForItem(r.basePrice, r.simCost, elasticity, {
        maxHikePct: maxHikePct || null,
        maxMarginPct: maxMarginPct || null,
        allowCut: false,
      });
      if (opt && Math.abs(opt - r.basePrice) >= 0.01) setTargetPrice(r, opt);
    }
  }

  const changedIds = new Set([...Object.keys(priceDeltas), ...Object.keys(itemOverrides)]);
  return {
    playbookId,
    label,
    phase,
    priceDeltas,
    itemOverrides,
    changedCount: changedIds.size,
  };
}

/**
 * Check whether a forecast planning row belongs to a targeted customer account.
 */
export function doesPlanRowMatchAccount(row, accountScope, params = {}) {
  if (!accountScope || accountScope === 'all') return true;
  if (!row) return false;
  if (Array.isArray(row.accountBreakdown) && row.accountBreakdown.length > 0) {
    return row.accountBreakdown.some(
      (ab) => ab.accountId === accountScope && ((ab.baseCases ?? ab.cases ?? 0) > 0 || (ab.baseRevenue ?? ab.revenue ?? 0) > 0)
    );
  }
  const catList = params.accountCatalogs?.[accountScope];
  if (Array.isArray(catList) && catList.length > 0) {
    return catList.includes(row.fgId);
  }
  if (Array.isArray(row.fg?.customAccounts) && row.fg.customAccounts.some((ca) => ca.accountId === accountScope)) {
    return true;
  }
  const defId = params.defaultAccountId || DEFAULT_ACCOUNT_ID;
  return accountScope === defId;
}

function resolveRowLaborHrsPerCase(r) {
  if (!r) return 0;
  if (r.simLaborHours > 0 && r.simCases > 0) return r.simLaborHours / r.simCases;
  if (r.baseLaborHours > 0 && r.baseCases > 0) return r.baseLaborHours / r.baseCases;
  return Number(r.fg?.totalLaborHrs) || 0;
}

/**
 * Apply a user-built Custom Rule ("Account Scope -> Target -> Action -> Value") layered cleanly
 * onto current price deltas and item overrides.
 */
export function applyCustomPlanningRule(rule, planRows, currentPriceDeltas = {}, currentItemOverrides = {}, params = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...(params.settings || {}) };
  const redTh = params.floorMargin != null && Number(params.floorMargin) > 0 ? Number(params.floorMargin) : settings.redThreshold;
  const yelTh = Math.max(settings.yellowThreshold, redTh + 5);
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;
  const maxMarginPct = params.maxMarginPct != null && Number(params.maxMarginPct) > 0 && Number(params.maxMarginPct) < 95 ? Number(params.maxMarginPct) : 0;
  const selectedIds = new Set((rule.selectedIds || params.selectedIds || []).map(Number));
  const accountScope = rule.accountScope || 'all';

  const priceDeltas = { ...currentPriceDeltas };
  const itemOverrides = structuredClone(currentItemOverrides || {});

  const rows = Array.isArray(planRows) ? planRows : [];
  const tVal = Number(rule.targetValue);

  // Evaluate each SKU's running state (price, margin, profit/hr, drop) after prior stacked rules
  const getRunningState = (r) => {
    const curDelta = Number(priceDeltas[r.fgId]) || 0;
    const curPrice = Math.abs(curDelta) >= 0.0001 ? Math.max(0, r.basePrice + curDelta) : r.basePrice;
    const curMargin = marginPct(curPrice, r.simCost);
    const curDropped = itemOverrides[r.fgId]?.mode === 'drop';
    const curUnitProf = curPrice - r.simCost;
    const labPerCase = resolveRowLaborHrsPerCase(r);
    const curProfitPerHr = labPerCase > 1e-9 ? curUnitProf / labPerCase : r.baseProfitPerLaborHr;
    return { curPrice, curMargin, curDropped, curUnitProf, curProfitPerHr, labPerCase };
  };

  const allowDropped = rule.target === 'selected' || rule.action === 'reset';
  const accountFiltered = accountScope !== 'all'
    ? rows.filter((r) => doesPlanRowMatchAccount(r, accountScope, params))
    : rows;
  const eligible = allowDropped
    ? accountFiltered
    : accountFiltered.filter((r) => itemOverrides[r.fgId]?.mode !== 'drop');

  let targets = [];
  switch (rule.target) {
    case 'selected':
      targets = eligible.filter((r) => selectedIds.has(r.fgId));
      break;
    case 'negative':
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curUnitProf < -0.005 || (st.curMargin != null && st.curMargin < 0);
      });
      break;
    case 'margin_below': {
      const thresh = Number.isFinite(tVal) ? tVal : redTh;
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curMargin != null && st.curMargin < thresh;
      });
      break;
    }
    case 'margin_above': {
      const thresh = Number.isFinite(tVal) ? tVal : 65;
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curMargin != null && st.curMargin > thresh;
      });
      break;
    }
    case 'profit_hr_below': {
      const thresh = Number.isFinite(tVal) ? tVal : (params.minProfitPerHr != null ? Number(params.minProfitPerHr) : 25);
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curUnitProf < 0 || (st.curProfitPerHr != null && st.curProfitPerHr < thresh);
      });
      break;
    }
    case 'top_drags': {
      const limit = Math.max(1, Math.min(200, Math.round(Number.isFinite(tVal) && tVal > 0 ? tVal : 5)));
      targets = eligible
        .filter((r) => {
          const st = getRunningState(r);
          return st.curUnitProf < -0.005 || (st.curMargin != null && st.curMargin < redTh);
        })
        .sort((a, b) => (b.priorityScore || 0) - (a.priorityScore || 0))
        .slice(0, limit);
      break;
    }
    // Legacy targets kept for backward compatibility with saved plans & tests
    case 'red':
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curMargin != null && st.curMargin < redTh;
      });
      break;
    case 'watch':
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curMargin != null && st.curMargin >= redTh && st.curMargin < yelTh;
      });
      break;
    case 'high':
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curMargin != null && st.curMargin >= 60;
      });
      break;
    case 'extreme':
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curMargin != null && st.curMargin >= 70;
      });
      break;
    case 'top10_drags':
      targets = eligible
        .filter((r) => {
          const st = getRunningState(r);
          return st.curMargin != null && st.curMargin < redTh;
        })
        .sort((a, b) => b.priorityScore - a.priorityScore)
        .slice(0, 10);
      break;
    case 'low_profit_hr': {
      const thresh = params.minProfitPerHr != null ? Number(params.minProfitPerHr) : 25;
      targets = eligible.filter((r) => {
        const st = getRunningState(r);
        return st.curUnitProf < 0 || (st.curProfitPerHr != null && st.curProfitPerHr < thresh);
      });
      break;
    }
    case 'all':
    default:
      targets = eligible.slice();
      break;
  }

  const val = Number(rule.value);
  let touched = 0;

  for (const r of targets) {
    if (rule.action === 'reset') {
      delete priceDeltas[r.fgId];
      delete itemOverrides[r.fgId];
      touched++;
      continue;
    }
    if (rule.action === 'drop') {
      itemOverrides[r.fgId] = { ...(itemOverrides[r.fgId] || {}), mode: 'drop' };
      touched++;
      continue;
    }
    if (r.basePrice <= 0) continue;

    // Clear drop mode when an explicit checked-row rule sets a new price
    if (itemOverrides[r.fgId]?.mode === 'drop') {
      delete itemOverrides[r.fgId].mode;
      if (!Object.keys(itemOverrides[r.fgId]).length) delete itemOverrides[r.fgId];
    }

    const { curPrice, labPerCase } = getRunningState(r);
    let nextPrice = curPrice;
    let isUpwardRule = false;
    if (rule.action === 'pct_up' && Number.isFinite(val)) {
      nextPrice = curPrice * (1 + Math.abs(val) / 100);
      isUpwardRule = true;
    } else if (rule.action === 'pct_down' && Number.isFinite(val)) {
      nextPrice = Math.max(0, curPrice * (1 - Math.abs(val) / 100));
    } else if (rule.action === 'dollar_up' && Number.isFinite(val)) {
      nextPrice = curPrice + Math.abs(val);
      isUpwardRule = true;
    } else if (rule.action === 'dollar_down' && Number.isFinite(val)) {
      nextPrice = Math.max(0, curPrice - Math.abs(val));
    } else if (rule.action === 'pct' && Number.isFinite(val)) {
      nextPrice = curPrice * (1 + val / 100);
      isUpwardRule = val > 0;
    } else if (rule.action === 'dollar' && Number.isFinite(val)) {
      nextPrice = Math.max(0, curPrice + val);
      isUpwardRule = val > 0;
    } else if (rule.action === 'floor_margin' && Number.isFinite(val) && val > 0 && val < 95) {
      const floorP = minPriceForMargin(r.simCost, val);
      if (!floorP || floorP <= curPrice) continue;
      nextPrice = floorP;
      isUpwardRule = true;
    } else if (rule.action === 'floor_profit_hr' && Number.isFinite(val) && val >= 0) {
      const floorP = minPriceForProfitPerHr(r.simCost, labPerCase, val);
      if (!floorP || floorP <= curPrice) continue;
      nextPrice = floorP;
      isUpwardRule = true;
    } else if (rule.action === 'cap_margin' && Number.isFinite(val) && val > 0 && val < 95) {
      const ceilP = maxPriceForMargin(r.simCost, val);
      if (!ceilP || ceilP >= curPrice) continue;
      nextPrice = ceilP;
    } else if (rule.action === 'target_margin' && Number.isFinite(val) && val > 0 && val < 95) {
      const tP = minPriceForMargin(r.simCost, val);
      if (!tP) continue;
      nextPrice = tP;
    } else if (rule.action === 'optimize') {
      const opt = computeOptimalPriceForItem(r.basePrice, r.simCost, elasticity, {
        maxHikePct: maxHikePct || null,
        maxMarginPct: maxMarginPct || null,
        allowCut: false,
      });
      if (!opt) continue;
      nextPrice = opt;
    } else {
      continue;
    }

    const effectiveMaxMargin = rule.target === 'selected' ? 0 : maxMarginPct;
    if (isUpwardRule && nextPrice > r.basePrice) {
      nextPrice = capUpperPrice(r.basePrice, nextPrice, r.simCost, { maxHikePct, maxMarginPct: effectiveMaxMargin });
    }

    let delta = roundTo(nextPrice - r.basePrice, 2);
    const floorUncapped = maxHikePct === 0 && (effectiveMaxMargin === 0 || val <= effectiveMaxMargin);
    if ((rule.action === 'floor_margin' && floorUncapped) || rule.action === 'target_margin') {
      const m = marginPct(r.basePrice + delta, r.simCost);
      if (m != null && m < val) delta = roundTo(delta + 0.01, 2);
    } else if (rule.action === 'floor_profit_hr' && labPerCase > 1e-9) {
      const pph = (r.basePrice + delta - r.simCost) / labPerCase;
      if (pph + 1e-6 < val) {
        const bumped = roundTo(delta + 0.01, 2);
        const bumpedM = marginPct(r.basePrice + bumped, r.simCost);
        if (maxHikePct === 0 && (effectiveMaxMargin === 0 || bumpedM == null || bumpedM <= effectiveMaxMargin)) {
          delta = bumped;
        }
      }
    } else if (rule.action === 'cap_margin') {
      const m = marginPct(r.basePrice + delta, r.simCost);
      if (m != null && m > val && r.basePrice + delta - 0.01 > r.simCost) delta = roundTo(delta - 0.01, 2);
    } else if (isUpwardRule && effectiveMaxMargin > 0 && delta > 0) {
      const m = marginPct(r.basePrice + delta, r.simCost);
      if (m != null && m > effectiveMaxMargin && r.basePrice + delta - 0.01 >= r.basePrice) delta = roundTo(delta - 0.01, 2);
    }
    if (Math.abs(delta) >= 0.01) priceDeltas[r.fgId] = delta;
    else delete priceDeltas[r.fgId];
    touched++;
  }

  return { priceDeltas, itemOverrides, touched };
}

/**
 * Preview a draft rule's matched SKU count and incremental profit/revenue effect
 * on top of the current active plan state without mutating state.
 */
export function previewCustomPlanningRule(rule, planRows = [], currentPriceDeltas = {}, currentItemOverrides = {}, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  if (!rule || !rows.length) {
    return { matchedCount: 0, changedCount: 0, estProfitDelta: 0, estRevenueDelta: 0 };
  }
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const applyToCuts = Boolean(params.applyToCuts);

  const evalTotals = (deltas, overrides) => {
    let rev = 0;
    let prof = 0;
    for (const r of rows) {
      const bCases = r.baseCases || 0;
      const bPrice = r.basePrice || 0;
      const cost = r.simCost ?? r.baseCost ?? 0;
      if (bCases <= 0) continue;
      const d = Number(deltas[r.fgId]) || 0;
      const p = Math.abs(d) >= 0.0001 ? Math.max(0, bPrice + d) : bPrice;
      const ov = overrides[r.fgId] || null;
      const proj = projectElasticityVolume(bCases, bPrice, p, elasticity, { applyToCuts, override: ov });
      const q = proj.projectedCases;
      rev += q * p;
      prof += q * (p - cost);
    }
    return { rev, prof };
  };

  const before = evalTotals(currentPriceDeltas, currentItemOverrides);
  const res = applyCustomPlanningRule(rule, rows, currentPriceDeltas, currentItemOverrides, params);
  const after = evalTotals(res.priceDeltas, res.itemOverrides);
  let changedCount = 0;
  for (const r of rows) {
    const prevD = Number(currentPriceDeltas[r.fgId]) || 0;
    const nextD = Number(res.priceDeltas[r.fgId]) || 0;
    const prevDrop = currentItemOverrides[r.fgId]?.mode === 'drop';
    const nextDrop = res.itemOverrides[r.fgId]?.mode === 'drop';
    if (Math.abs(nextD - prevD) >= 0.005 || prevDrop !== nextDrop) changedCount++;
  }

  return {
    matchedCount: res.touched,
    changedCount,
    estProfitDelta: roundTo(after.prof - before.prof, 2),
    estRevenueDelta: roundTo(after.rev - before.rev, 2),
  };
}

/**
 * Evaluate an ordered stack of custom rules top-to-bottom on top of optional base
 * deltas/overrides. Each enabled & applied rule layers onto the previous rules and
 * reports its individual matched SKU count.
 */
export function applyCustomRulesStack(rules = [], planRows = [], baseDeltas = {}, baseOverrides = {}, params = {}) {
  let priceDeltas = { ...(baseDeltas || {}) };
  let itemOverrides = structuredClone(baseOverrides || {});
  const matchedCounts = {};

  for (const rule of rules || []) {
    if (!rule || rule.applied === false || rule.enabled === false) {
      if (rule?.id != null) matchedCounts[rule.id] = 0;
      continue;
    }
    const res = applyCustomPlanningRule(rule, planRows, priceDeltas, itemOverrides, params);
    priceDeltas = res.priceDeltas;
    itemOverrides = res.itemOverrides;
    if (rule.id != null) matchedCounts[rule.id] = res.touched;
  }

  return { priceDeltas, itemOverrides, matchedCounts };
}

/* ==========================================================================
   MULTI-AXIS PARETO OPTIMIZATION SOLVERS
   1. optimizeLaborVsProfit (Lagrangian shadow-price solver: shave X% labor hours
      while keeping the mathematically highest possible Gross Profit)
   2. findMaxWorkCutKeepingProfit ("Sweet Spot": max hours shaved at >=100% profit)
   3. optimizeProfitAggressiveness (0%->100% push toward P* peak profit curve)
   4. optimizeMenuPruning (100%->25% 80/20 menu focus ranked by $/Hr or Profit)
   5. optimizeFairLeveling (0%->100% margin spread leveling + profit protection)
   6. computeLaborProfitFrontier (Pareto curve for Profit vs. Work chart)
   ========================================================================== */

/**
 * Solve the exact Profit-vs-Labor Pareto frontier for a target % labor-hour reduction.
 * Uses Lagrange multiplier `lambda` ($/hr opportunity value of freed labor):
 *   Maximize sum_i [ (P_i - (C_i + lambda * h_i)) * Q_i(P_i) ]
 * Optionally stops items whose best achievable Profit/Labor Hour < lambda (`allowStop`).
 */
export function optimizeLaborVsProfit(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const targetCutPct = Math.max(0, Math.min(85, Number(params.targetCutPct) || 0));
  const allowStop = params.allowStop !== false;
  const scope = params.scope === 'red' ? 'red' : 'all';
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const applyToCuts = Boolean(params.applyToCuts);
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;
  const maxMarginPct = params.maxMarginPct != null && Number(params.maxMarginPct) > 0 && Number(params.maxMarginPct) < 95 ? Number(params.maxMarginPct) : 0;
  const floorMargin = params.floorMargin != null && Number(params.floorMargin) > 0 ? Number(params.floorMargin) : DEFAULT_SETTINGS.redThreshold;

  const baseLabor = rows.reduce((s, r) => s + (r.baseLaborHours || 0), 0);
  const baseProfit = rows.reduce((s, r) => s + (r.baseProfit || 0), 0);
  const baseRevenue = rows.reduce((s, r) => s + (r.baseRevenue || 0), 0);

  if (targetCutPct <= 0.01 || baseLabor <= 0) {
    return {
      priceDeltas: {},
      itemOverrides: {},
      label: 'Baseline (0% Work Cut)',
      targetCutPct: 0,
      achievedCutPct: 0,
      laborHoursSaved: 0,
      profit: baseProfit,
      profitDelta: 0,
      revenue: baseRevenue,
      profitPerHr: baseLabor > 0 ? baseProfit / baseLabor : null,
      stoppedCount: 0,
      changedCount: 0,
      shadowRate: 0,
    };
  }

  const targetLab = baseLabor * (1 - targetCutPct / 100);

  // Per-row optimal action at a given labor shadow price `lambda` ($/hr)
  const solveRowAtLambda = (r, lambda) => {
    const bCases = r.baseCases || 0;
    const bPrice = r.basePrice || 0;
    const cost = r.simCost ?? r.baseCost ?? 0;
    const bLab = r.baseLaborHours || 0;
    const h = bCases > 0 ? bLab / bCases : 0;
    const bProf = r.baseProfit || 0;
    const bRev = r.baseRevenue || 0;

    if (bCases <= 0 || bPrice <= 0) {
      return { price: bPrice, delta: 0, drop: false, cases: bCases, profit: bProf, revenue: bRev, labor: bLab };
    }
    if (scope === 'red' && !(r.baseMargin != null && r.baseMargin < floorMargin)) {
      return { price: bPrice, delta: 0, drop: false, cases: bCases, profit: bProf, revenue: bRev, labor: bLab };
    }

    const effE = r.itemOverride?.mode === 'keep'
      ? 0
      : (r.itemOverride?.elasticity != null ? Math.max(0, Number(r.itemOverride.elasticity)) : elasticity);

    const effCost = cost + lambda * h;
    let p = bPrice;
    if (effE > 0.0001) {
      p = 0.5 * (effCost + bPrice * (1 + 1 / effE));
      if (p < bPrice) p = bPrice;
      if (p > bPrice) p = capUpperPrice(bPrice, p, cost, { maxHikePct, maxMarginPct });
      p = roundTo(p, 2);
    } else if (bPrice < cost) {
      const fp = minPriceForMargin(cost, floorMargin);
      if (fp && fp > bPrice) {
        p = roundTo(capUpperPrice(bPrice, fp, cost, { maxHikePct, maxMarginPct }), 2);
      }
    }
    let delta = roundTo(p - bPrice, 2);
    if (maxMarginPct > 0 && delta > 0) {
      const m = marginPct(bPrice + delta, cost);
      if (m != null && m > maxMarginPct && bPrice + delta - 0.01 >= bPrice) {
        delta = roundTo(delta - 0.01, 2);
        p = roundTo(bPrice + delta, 2);
      }
    }

    const proj = projectElasticityVolume(bCases, bPrice, p, effE, { applyToCuts });
    const q = proj.projectedCases;
    const prof = q * (p - cost);
    const rev = q * p;
    const lab = q * h;
    const lagrangian = prof - lambda * lab;

    if (allowStop && (lagrangian < -0.005 || prof < -0.005)) {
      return { price: bPrice, delta: 0, drop: true, cases: 0, profit: 0, revenue: 0, labor: 0 };
    }

    return {
      price: Math.abs(delta) >= 0.01 ? bPrice + delta : bPrice,
      delta: Math.abs(delta) >= 0.01 ? delta : 0,
      drop: false,
      cases: q,
      profit: prof,
      revenue: rev,
      labor: lab,
    };
  };

  const evalLambda = (lambda) => {
    let lab = 0;
    let prof = 0;
    let rev = 0;
    const perRow = rows.map((r) => {
      const res = solveRowAtLambda(r, lambda);
      lab += res.labor;
      prof += res.profit;
      rev += res.revenue;
      return { r, res };
    });
    return { lambda, lab, prof, rev, perRow };
  };

  const atZero = evalLambda(0);
  const priceDeltas = {};
  const itemOverrides = {};
  let finalLab = baseLabor;
  let finalProf = baseProfit;
  let finalRev = baseRevenue;
  let shadowRate = 0;

  if (atZero.lab <= targetLab) {
    // Pure profit-maximizing moves ALREADY shave more than targetCutPct!
    // Fix the WORST-PAYING labor hours first (lowest Profit/Labor Hr — money-losers & severe red drags first,
    // before already-healthy near-cap items). Matches the lambda > 0 branch's lowest-$/hr priority for smooth monotonic sliding!
    const candidates = atZero.perRow
      .map(({ r, res }) => {
        const labSaved = (r.baseLaborHours || 0) - res.labor;
        const profGain = res.profit - (r.baseProfit || 0);
        const basePerHr = (r.baseLaborHours || 0) > 0.001
          ? (r.baseProfit || 0) / r.baseLaborHours
          : (r.baseProfitPerLaborHr ?? 999999);
        const baseM = r.baseMargin ?? 999;
        return { r, res, labSaved, profGain, basePerHr, baseM };
      })
      .filter((c) => c.labSaved > 0.001 && (c.res.drop || Math.abs(c.res.delta) >= 0.01))
      .sort((a, b) => {
        if (Math.abs(a.basePerHr - b.basePerHr) > 0.05) return a.basePerHr - b.basePerHr;
        if (Math.abs(a.baseM - b.baseM) > 0.05) return a.baseM - b.baseM;
        return (b.profGain / b.labSaved) - (a.profGain / a.labSaved);
      });

    for (const c of candidates) {
      if (finalLab <= targetLab + 0.05) break;
      const needLab = finalLab - targetLab;
      if (!c.res.drop && c.labSaved > needLab * 1.15 && Math.abs(c.res.delta) >= 0.05) {
        // Interpolate the final boundary SKU's price smoothly to hit targetLab closely
        const frac = Math.max(0.05, Math.min(1, needLab / c.labSaved));
        const partialDelta = roundTo(c.res.delta * frac, 2);
        if (Math.abs(partialDelta) >= 0.01) {
          const bPrice = c.r.basePrice;
          const effE = c.r.itemOverride?.mode === 'keep'
            ? 0
            : (c.r.itemOverride?.elasticity != null ? Math.max(0, Number(c.r.itemOverride.elasticity)) : elasticity);
          const p = bPrice + partialDelta;
          const q = projectElasticityVolume(c.r.baseCases, bPrice, p, effE, { applyToCuts }).projectedCases;
          const h = c.r.baseCases > 0 ? (c.r.baseLaborHours || 0) / c.r.baseCases : 0;
          const nextLab = q * h;
          const nextProf = q * (p - (c.r.simCost ?? c.r.baseCost ?? 0));
          const nextRev = q * p;
          priceDeltas[c.r.fgId] = partialDelta;
          finalLab += nextLab - (c.r.baseLaborHours || 0);
          finalProf += nextProf - (c.r.baseProfit || 0);
          finalRev += nextRev - (c.r.baseRevenue || 0);
          continue;
        }
      }
      if (c.res.drop) itemOverrides[c.r.fgId] = { mode: 'drop' };
      else if (Math.abs(c.res.delta) >= 0.01) priceDeltas[c.r.fgId] = c.res.delta;
      finalLab -= c.labSaved;
      finalProf += c.profGain;
      finalRev += c.res.revenue - (c.r.baseRevenue || 0);
    }
  } else {
    // Binary search exact shadow labor rate `lambda` ($/hr) where totalLab <= targetLab
    let lo = 0;
    let hi = 40;
    while (hi < 5000 && evalLambda(hi).lab > targetLab) hi *= 2;
    for (let iter = 0; iter < 30; iter++) {
      const mid = (lo + hi) / 2;
      if (evalLambda(mid).lab > targetLab) lo = mid;
      else hi = mid;
    }

    const loSol = evalLambda(lo);
    const hiSol = evalLambda(hi);
    shadowRate = roundTo(hi, 2);

    // Start from `loSol` (just above targetLab) and step through SKUs that change between lo -> hi
    // sorted by lowest profit cost per hour saved, so we hit targetLab cleanly without overshooting!
    const chosen = new Map(loSol.perRow.map((x) => [x.r.fgId, x.res]));
    finalLab = loSol.lab;
    finalProf = loSol.prof;
    finalRev = loSol.rev;

    const diffs = [];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const a = loSol.perRow[i].res;
      const b = hiSol.perRow[i].res;
      const labSaved = a.labor - b.labor;
      if (labSaved > 0.001) {
        const profChange = b.profit - a.profit; // usually <= 0
        diffs.push({ r, a, b, labSaved, profChange, efficiency: profChange / labSaved });
      }
    }
    diffs.sort((x, y) => y.efficiency - x.efficiency);

    for (const d of diffs) {
      if (finalLab <= targetLab + 0.05) break;
      chosen.set(d.r.fgId, d.b);
      finalLab -= d.labSaved;
      finalProf += d.profChange;
      finalRev += d.b.revenue - d.a.revenue;
    }

    for (const [fgId, res] of chosen.entries()) {
      if (res.drop) itemOverrides[fgId] = { mode: 'drop' };
      else if (Math.abs(res.delta) >= 0.01) priceDeltas[fgId] = res.delta;
    }
  }

  const laborHoursSaved = Math.max(0, baseLabor - finalLab);
  const achievedCutPct = baseLabor > 0 ? roundTo((laborHoursSaved / baseLabor) * 100, 1) : 0;
  const stoppedCount = Object.values(itemOverrides).filter((v) => v?.mode === 'drop').length;
  const changedCount = new Set([...Object.keys(priceDeltas), ...Object.keys(itemOverrides)]).size;

  return {
    priceDeltas,
    itemOverrides,
    label: `Shave Labor −${Math.round(achievedCutPct)}% (${scope === 'red' ? `Red <${floorMargin}%, ` : ''}${allowStop ? 'Price + Stop' : 'Price Only'}${maxMarginPct > 0 ? `, Max ${maxMarginPct}%` : ''})`,
    targetCutPct,
    achievedCutPct,
    laborHoursSaved,
    fteSaved: laborHoursSaved / 2080,
    profit: finalProf,
    profitDelta: finalProf - baseProfit,
    revenue: finalRev,
    profitPerHr: finalLab > 0 ? finalProf / finalLab : null,
    stoppedCount,
    changedCount,
    shadowRate,
  };
}

/**
 * Find the "Sweet Spot": maximum % of bakery labor hours you can shave off
 * while STILL keeping Projected Gross Profit >= Baseline Gross Profit!
 */
export function findMaxWorkCutKeepingProfit(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  if (!rows.length) return { targetCutPct: 0, achievedCutPct: 0, profitDelta: 0, laborHoursSaved: 0 };

  let best = optimizeLaborVsProfit(rows, { ...params, targetCutPct: 0 });
  for (let pct = 5; pct <= 75; pct += 5) {
    const res = optimizeLaborVsProfit(rows, { ...params, targetCutPct: pct });
    if (res.profitDelta >= -1) {
      best = res;
    } else {
      // Refine 1% step between pct - 5 and pct
      for (let fine = Math.max(1, pct - 4); fine < pct; fine++) {
        const fRes = optimizeLaborVsProfit(rows, { ...params, targetCutPct: fine });
        if (fRes.profitDelta >= -1) best = fRes;
        else break;
      }
      break;
    }
  }
  return best;
}

/**
 * Smooth 0% -> 100% slider pushing targeted items along the concave quadratic curve
 * from current Baseline Price toward their exact profit-maximizing peak P*.
 * (50% of the price move captures ~75% of the max possible profit gain!)
 */
export function optimizeProfitAggressiveness(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const pct = Math.max(0, Math.min(100, Number(params.aggressivenessPct) || 0));
  const scope = params.scope === 'all' ? 'all' : 'red';
  const floorMargin = params.floorMargin != null && Number(params.floorMargin) > 0 ? Number(params.floorMargin) : DEFAULT_SETTINGS.redThreshold;
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;
  const maxMarginPct = params.maxMarginPct != null && Number(params.maxMarginPct) > 0 && Number(params.maxMarginPct) < 95 ? Number(params.maxMarginPct) : 0;

  const priceDeltas = {};
  if (pct <= 0) {
    return { priceDeltas, itemOverrides: {}, label: 'Peak Profit Slider (0%)', changedCount: 0, theoreticalGainCapturePct: 0 };
  }

  const t = pct / 100;
  for (const r of rows) {
    if (r.basePrice <= 0) continue;
    if (scope === 'red' && !(r.baseMargin != null && r.baseMargin < floorMargin)) continue;
    const effE = r.itemOverride?.mode === 'keep'
      ? 0
      : (r.itemOverride?.elasticity != null ? Math.max(0, Number(r.itemOverride.elasticity)) : elasticity);
    const opt = computeOptimalPriceForItem(r.basePrice, r.simCost ?? r.baseCost ?? 0, effE, {
      maxHikePct: maxHikePct || null,
      maxMarginPct: maxMarginPct || null,
      allowCut: false,
    });
    if (!opt || opt <= r.basePrice) continue;
    const targetP = r.basePrice + (opt - r.basePrice) * t;
    let delta = roundTo(targetP - r.basePrice, 2);
    if (maxMarginPct > 0 && delta > 0) {
      const m = marginPct(r.basePrice + delta, r.simCost ?? r.baseCost ?? 0);
      if (m != null && m > maxMarginPct && r.basePrice + delta - 0.01 >= r.basePrice) delta = roundTo(delta - 0.01, 2);
    }
    if (Math.abs(delta) >= 0.01) priceDeltas[r.fgId] = delta;
  }

  return {
    priceDeltas,
    itemOverrides: {},
    label: `Peak Profit ${pct}% (${scope === 'all' ? 'All Items' : `Under ${floorMargin}%`})`,
    changedCount: Object.keys(priceDeltas).length,
    theoreticalGainCapturePct: Math.round((2 * t - t * t) * 100),
  };
}

/**
 * 80/20 Menu Simplification slider: Keep the top `keepSkuPct`% of products ranked by
 * Profit / Labor Hour (or Total Profit), stopping the lowest-performing tail first.
 */
export function optimizeMenuPruning(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const keepSkuPct = Math.max(15, Math.min(100, Number(params.keepSkuPct ?? 100)));
  const rankBy = params.rankBy === 'profit' ? 'profit' : 'profit_per_hr';
  const active = rows.filter((r) => (r.baseCases || 0) > 0);
  const itemOverrides = {};

  if (keepSkuPct >= 100 || !active.length) {
    return { priceDeltas: {}, itemOverrides, label: 'Full Menu (100%)', keptCount: active.length, droppedCount: 0, profitKeptPct: 100 };
  }

  const ranked = active.slice().sort((a, b) => {
    const aPos = (a.baseProfit || 0) > 0 ? 1 : 0;
    const bPos = (b.baseProfit || 0) > 0 ? 1 : 0;
    if (aPos !== bPos) return bPos - aPos; // Money losers always dropped first
    if (rankBy === 'profit_per_hr') {
      const ap = a.baseProfitPerLaborHr ?? ((a.baseProfit || 0) > 0 ? 1e6 : -1e6);
      const bp = b.baseProfitPerLaborHr ?? ((b.baseProfit || 0) > 0 ? 1e6 : -1e6);
      if (bp !== ap) return bp - ap;
    }
    return (b.baseProfit || 0) - (a.baseProfit || 0);
  });

  const keepTarget = Math.max(1, Math.round(active.length * (keepSkuPct / 100)));
  const totalBaseProfit = active.reduce((s, r) => s + (r.baseProfit || 0), 0);
  let keptProfit = 0;
  let keptCount = 0;
  let droppedCount = 0;

  for (let i = 0; i < ranked.length; i++) {
    const r = ranked[i];
    if (i < keepTarget && (r.baseProfit || 0) > 0) {
      keptProfit += r.baseProfit || 0;
      keptCount++;
    } else {
      itemOverrides[r.fgId] = { mode: 'drop' };
      droppedCount++;
    }
  }

  const profitKeptPct = totalBaseProfit > 0 ? roundTo((keptProfit / totalBaseProfit) * 100, 1) : 100;
  return {
    priceDeltas: {},
    itemOverrides,
    label: `Menu Focus: Top ${keepSkuPct}% by ${rankBy === 'profit' ? 'Profit' : '$/Hr'} (${keptCount} kept)`,
    keptCount,
    droppedCount,
    profitKeptPct,
  };
}

/**
 * Smooth 0% -> 100% Fairness / Margin Leveling slider:
 * Pulls under-floor items up toward `floorMargin` and trims over-ceiling items down
 * toward `ceilingMargin`. With `protectProfit: true`, bounds high-margin trims to
 * 65% of the projected profit gain from floor lifts so total profit always climbs.
 */
export function optimizeFairLeveling(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const levelPct = Math.max(0, Math.min(100, Number(params.levelPct) || 0));
  const floorMargin = params.floorMargin != null && Number(params.floorMargin) > 0 ? Number(params.floorMargin) : DEFAULT_SETTINGS.redThreshold;
  const rawCeiling = params.ceilingMargin != null && Number(params.ceilingMargin) > 0 ? Number(params.ceilingMargin) : 65;
  const ceilingMargin = Math.max(floorMargin, rawCeiling);
  const protectProfit = params.protectProfit !== false;
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const applyToCuts = Boolean(params.applyToCuts);
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;

  const priceDeltas = {};
  if (levelPct <= 0) {
    return { priceDeltas, itemOverrides: {}, label: 'Fairness Dial (0%)', changedCount: 0 };
  }

  const t = levelPct / 100;
  let floorGain = 0;

  // Step 1: Move under-floor items t% of the way to floorMargin
  for (const r of rows) {
    if (r.basePrice <= 0) continue;
    const cost = r.simCost ?? r.baseCost ?? 0;
    const curBaseM = marginPct(r.basePrice, cost);
    if (curBaseM == null || curBaseM >= floorMargin) continue;
    const floorP = minPriceForMargin(cost, floorMargin);
    if (!floorP || floorP <= r.basePrice) continue;
    let targetP = r.basePrice + (floorP - r.basePrice) * t;
    if (maxHikePct > 0) targetP = Math.min(targetP, r.basePrice * (1 + maxHikePct / 100));
    let delta = roundTo(targetP - r.basePrice, 2);
    if (levelPct >= 100 && maxHikePct === 0) {
      const m = marginPct(r.basePrice + delta, cost);
      if (m != null && m < floorMargin) delta = roundTo(delta + 0.01, 2);
    }
    if (Math.abs(delta) >= 0.01) {
      priceDeltas[r.fgId] = delta;
      const effP = r.basePrice + delta;
      const q = projectElasticityVolume(r.baseCases, r.basePrice, effP, elasticity, { applyToCuts }).projectedCases;
      floorGain += q * (effP - cost) - ((r.baseCases || 0) * (r.basePrice - cost));
    }
  }

  // Step 2: Trim over-ceiling items t% of the way down to ceilingMargin (optionally profit-protected)
  const trimPlans = [];
  let totalTrimCost = 0;
  for (const r of rows) {
    if (r.basePrice <= 0) continue;
    const cost = r.simCost ?? r.baseCost ?? 0;
    const curBaseM = marginPct(r.basePrice, cost);
    if (curBaseM == null || curBaseM <= ceilingMargin) continue;
    const ceilP = priceForMargin(cost, ceilingMargin);
    if (!ceilP || ceilP >= r.basePrice) continue;
    const targetP = Math.max(cost * 1.1, r.basePrice - (r.basePrice - ceilP) * t);
    const delta = roundTo(targetP - r.basePrice, 2);
    if (delta >= -0.01) continue;
    const effP = r.basePrice + delta;
    const q = projectElasticityVolume(r.baseCases, r.basePrice, effP, elasticity, { applyToCuts }).projectedCases;
    const baseAtSimCost = (r.baseCases || 0) * (r.basePrice - cost);
    const profCost = Math.max(0, baseAtSimCost - q * (effP - cost));
    trimPlans.push({ r, delta, profCost });
    totalTrimCost += profCost;
  }

  const budget = protectProfit ? Math.max(0, floorGain * 0.65) : Infinity;
  const trimScale = totalTrimCost > budget && totalTrimCost > 0 ? budget / totalTrimCost : 1;

  for (const tp of trimPlans) {
    const scaledDelta = roundTo(tp.delta * trimScale, 2);
    if (scaledDelta <= -0.01) priceDeltas[tp.r.fgId] = scaledDelta;
  }

  return {
    priceDeltas,
    itemOverrides: {},
    label: `Fairness Dial ${levelPct}% (${floorMargin}%–${ceilingMargin}%${protectProfit ? ', Profit Protected' : ''})`,
    changedCount: Object.keys(priceDeltas).length,
    trimScale: roundTo(trimScale, 2),
  };
}

/**
 * Smooth 0% -> 100% Margin Floor Dial:
 * Interpolates every under-floor item smoothly from current baseline price (0%)
 * to its exact Min Margin floor price (100%), respecting Max Hike & Max Margin caps.
 */
export function optimizeMarginFloorDial(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const dialPct = Math.max(0, Math.min(100, Number(params.dialPct ?? params.levelPct ?? 0)));
  const floorMargin = params.floorMargin != null && Number(params.floorMargin) > 0 ? Number(params.floorMargin) : DEFAULT_SETTINGS.redThreshold;
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;
  const maxMarginPct = params.maxMarginPct != null && Number(params.maxMarginPct) > 0 && Number(params.maxMarginPct) < 95 ? Number(params.maxMarginPct) : 0;

  const priceDeltas = {};
  if (dialPct <= 0) {
    return { priceDeltas, itemOverrides: {}, label: 'Margin Dial (0%)', changedCount: 0 };
  }

  const t = dialPct / 100;
  for (const r of rows) {
    if (r.basePrice <= 0) continue;
    const cost = r.simCost ?? r.baseCost ?? 0;
    const curM = marginPct(r.basePrice, cost);
    if (curM == null || curM >= floorMargin) continue;
    const floorP = minPriceForMargin(cost, floorMargin);
    if (!floorP || floorP <= r.basePrice) continue;
    const rawTarget = r.basePrice + (floorP - r.basePrice) * t;
    const cappedTarget = capUpperPrice(r.basePrice, rawTarget, cost, { maxHikePct, maxMarginPct });
    let delta = roundTo(cappedTarget - r.basePrice, 2);

    const uncappedFloor = maxHikePct === 0 && (maxMarginPct === 0 || floorMargin <= maxMarginPct);
    if (dialPct >= 100 && uncappedFloor) {
      const m = marginPct(r.basePrice + delta, cost);
      if (m != null && m < floorMargin) delta = roundTo(delta + 0.01, 2);
    }
    if (maxMarginPct > 0 && delta > 0) {
      const m = marginPct(r.basePrice + delta, cost);
      if (m != null && m > maxMarginPct && r.basePrice + delta - 0.01 >= r.basePrice) {
        delta = roundTo(delta - 0.01, 2);
      }
    }
    if (Math.abs(delta) >= 0.01) {
      priceDeltas[r.fgId] = delta;
    }
  }

  const label = dialPct >= 100
    ? `Raise Floor to ${floorMargin}%`
    : dialPct === 50
      ? `Halfway to ${floorMargin}% Floor`
      : `Margin Dial ${dialPct}% (toward ${floorMargin}%)`;

  return {
    priceDeltas,
    itemOverrides: {},
    label,
    changedCount: Object.keys(priceDeltas).length,
  };
}

/**
 * Unified 3-Mode Strategy Dial (`mode`: 'margin' | 'profit' | 'fairness'),
 * optionally scoped to a specific customer `accountScope`.
 */
export function solveStrategyDial(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const mode = params.mode === 'profit' || params.mode === 'fairness' ? params.mode : 'margin';
  const dialPct = Math.max(0, Math.min(100, Number(params.dialPct) || 0));
  const accountScope = params.accountScope || 'all';
  const scopedRows = accountScope !== 'all'
    ? rows.filter((r) => doesPlanRowMatchAccount(r, accountScope, params))
    : rows;

  let res;
  if (mode === 'profit') {
    res = optimizeProfitAggressiveness(scopedRows, {
      ...params,
      aggressivenessPct: dialPct,
      scope: params.profitScope === 'all' ? 'all' : 'red',
    });
  } else if (mode === 'fairness') {
    res = optimizeFairLeveling(scopedRows, {
      ...params,
      levelPct: dialPct,
      protectProfit: params.protectProfit !== false,
    });
  } else {
    res = optimizeMarginFloorDial(scopedRows, {
      ...params,
      dialPct,
    });
  }

  if (accountScope !== 'all' && params.accountLabel && dialPct > 0) {
    res = { ...res, label: `${params.accountLabel}: ${res.label}` };
  }
  return res;
}

/**
 * Interactive Goal-Seek Solver for the Analysis Test Lab:
 * Finds the gentlest price plan (fixing under-floor items first, then gentle across-the-board
 * lift only if required) to hit a target total Gross Profit or target Real Blended Margin
 * under active cost shocks, elasticity, and optional caps.
 */
export function solveGoalSeekPlan(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const goalType = params.goalType === 'margin' ? 'margin' : 'profit';
  const targetValue = Number(params.targetValue) || 0;
  const floorMargin = params.floorMargin != null && Number(params.floorMargin) > 0 ? Number(params.floorMargin) : DEFAULT_SETTINGS.redThreshold;
  const elasticity = Math.max(0, Number(params.elasticity ?? DEFAULT_FORECAST_ASSUMPTIONS.elasticity) || 0);
  const applyToCuts = Boolean(params.applyToCuts);
  const maxHikePct = params.maxHikePct != null && Number(params.maxHikePct) > 0 ? Number(params.maxHikePct) : 0;
  const maxMarginPct = params.maxMarginPct != null && Number(params.maxMarginPct) > 0 && Number(params.maxMarginPct) < 95 ? Number(params.maxMarginPct) : 0;

  // Build candidate deltas along smooth aggressiveness u in [0, 2]:
  //   u in [0, 1]: lift under-floor items 0%..100% toward floorMargin
  //   u in (1, 2]: lift floor up toward max(floorMargin, 62%) + up to +25% uniform lift
  const buildCandidateAtU = (u) => {
    const deltas = {};
    if (u <= 1) {
      return optimizeMarginFloorDial(rows, {
        dialPct: roundTo(u * 100, 2),
        floorMargin,
        maxHikePct,
        maxMarginPct,
      }).priceDeltas;
    }
    const extra = u - 1; // 0..1
    const effFloor = floorMargin + (Math.max(floorMargin, 62) - floorMargin) * extra;
    const uniformPct = 25 * extra;
    for (const r of rows) {
      if (r.basePrice <= 0) continue;
      const cost = r.simCost ?? r.baseCost ?? 0;
      const floorP = minPriceForMargin(cost, effFloor) || r.basePrice;
      const pctP = r.basePrice * (1 + uniformPct / 100);
      const rawTarget = Math.max(r.basePrice, floorP, pctP);
      const capped = capUpperPrice(r.basePrice, rawTarget, cost, { maxHikePct, maxMarginPct });
      const d = roundTo(capped - r.basePrice, 2);
      if (Math.abs(d) >= 0.01) deltas[r.fgId] = d;
    }
    return deltas;
  };

  const evalCandidate = (deltas) => {
    let rev = 0;
    let prof = 0;
    for (const r of rows) {
      const bCases = r.baseCases || 0;
      const bPrice = r.basePrice || 0;
      const cost = r.simCost ?? r.baseCost ?? 0;
      if (bCases <= 0) continue;
      const d = Number(deltas[r.fgId]) || 0;
      const p = Math.abs(d) >= 0.0001 ? Math.max(0, bPrice + d) : bPrice;
      const proj = projectElasticityVolume(bCases, bPrice, p, elasticity, { applyToCuts, override: r.itemOverride || null });
      const q = proj.projectedCases;
      rev += q * p;
      prof += q * (p - cost);
    }
    const margin = rev > 0 ? (prof / rev) * 100 : 0;
    return { rev, prof, margin };
  };

  const metricOf = (ev) => (goalType === 'margin' ? ev.margin : ev.prof);

  let bestU = 0;
  let bestDeltas = {};
  let bestEval = evalCandidate({});
  let hitLo = null;
  let hitHi = null;
  let prevU = 0;

  const steps = 80;
  for (let i = 0; i <= steps; i++) {
    const u = (i / steps) * 2;
    const d = buildCandidateAtU(u);
    const ev = evalCandidate(d);
    if (metricOf(ev) > metricOf(bestEval)) {
      bestU = u;
      bestDeltas = d;
      bestEval = ev;
    }
    if (metricOf(ev) + 1e-6 >= targetValue) {
      hitLo = prevU;
      hitHi = u;
      bestU = u;
      bestDeltas = d;
      bestEval = ev;
      break;
    }
    prevU = u;
  }

  let achievable = false;
  if (hitHi != null) {
    achievable = true;
    let lo = hitLo;
    let hi = hitHi;
    for (let iter = 0; iter < 18; iter++) {
      const mid = (lo + hi) / 2;
      const d = buildCandidateAtU(mid);
      const ev = evalCandidate(d);
      if (metricOf(ev) + 1e-6 >= targetValue) {
        hi = mid;
        bestU = mid;
        bestDeltas = d;
        bestEval = ev;
      } else {
        lo = mid;
      }
    }
  }

  return {
    achievable,
    u: roundTo(bestU, 3),
    priceDeltas: bestDeltas,
    changedCount: Object.keys(bestDeltas).length,
    achievedProfit: roundTo(bestEval.prof, 2),
    achievedMargin: roundTo(bestEval.margin, 2),
    achievedRevenue: roundTo(bestEval.rev, 2),
    label: goalType === 'margin'
      ? `Goal Seek: ${roundTo(bestEval.margin, 1)}% Real Margin`
      : `Goal Seek: $${Math.round(bestEval.prof).toLocaleString('en-US')} Gross Profit`,
  };
}

/**
 * Compute 11 points along the Profit-vs-Labor Pareto Frontier (0% to 50% labor shaved)
 * for the Analysis pop-up chart & 1-click apply table.
 */
export function computeLaborProfitFrontier(planRows, params = {}) {
  const rows = Array.isArray(planRows) ? planRows : [];
  const baseLabor = rows.reduce((s, r) => s + (r.baseLaborHours || 0), 0);
  const baseProfit = rows.reduce((s, r) => s + (r.baseProfit || 0), 0);
  const points = [];
  for (let pct = 0; pct <= 50; pct += 5) {
    const sol = optimizeLaborVsProfit(rows, { ...params, targetCutPct: pct });
    points.push({
      targetCutPct: pct,
      achievedCutPct: sol.achievedCutPct,
      laborHoursSaved: roundTo(sol.laborHoursSaved, 0),
      fteSaved: roundTo((sol.laborHoursSaved || 0) / 2080, 2),
      profit: sol.profit,
      profitDelta: sol.profitDelta,
      profitPerHr: sol.profitPerHr,
      stoppedCount: sol.stoppedCount,
      changedCount: sol.changedCount,
      shadowRate: sol.shadowRate,
    });
  }
  return { baseLabor, baseProfit, points };
}

/* ==========================================================================
   MULTI-ACCOUNT PRICE DISPERSION ENGINE
   Unifies Wherefour Price Tiers, Customer Catalogs, and Actual Billed Sales
   Orders across all visible accounts so every shared product and price/margin
   discrepancy surfaces consistently on Margins, Profits, Planning & Drawer.
   ========================================================================== */

export function computeMultiAccountDispersion(catalog, model, profitsModel, options = {}) {
  const settings = { ...DEFAULT_SETTINGS, ...(options.settings || {}) };
  const redThreshold = Number(options.redThreshold ?? settings.redThreshold) || 40;
  const hiddenSet = new Set(options.hiddenAccountIds || []);
  const simEnabled = options.simEnabled !== false;
  const whatIfPriceDeltas = options.whatIfPriceDeltas || {};
  const whatIfAccountPriceDeltas = options.whatIfAccountPriceDeltas || {};
  const pausedSet = new Set(
    options.pausedFgIds instanceof Set
      ? [...options.pausedFgIds].map(Number)
      : Array.isArray(options.pausedFgIds)
        ? options.pausedFgIds.map(Number)
        : []
  );
  const salesOrders = Array.isArray(options.salesOrders) ? options.salesOrders : [];

  const allAccounts = Array.isArray(model?.accounts) && model.accounts.length ? model.accounts : DEFAULT_ACCOUNTS;
  const visibleAccounts = allAccounts.filter((a) => !hiddenSet.has(a.id));
  const defaultAccount = visibleAccounts.find((a) => a.isDefault) || visibleAccounts[0] || DEFAULT_ACCOUNTS[0];
  const lockedCatSet = new Set(Array.isArray(settings.lockedCatalogAccountIds) ? settings.lockedCatalogAccountIds : []);

  // Build catalog membership map per visible account
  const catalogSetByAcc = new Map();
  for (const acc of visibleAccounts) {
    const set = new Set((model?.accountCatalogs?.[acc.id] || []).map(Number).filter(Number.isFinite));
    if (!acc.isDefault && !lockedCatSet.has(acc.id)) {
      for (const fg of model?.fgRows || []) {
        if (fg.customAccounts?.some((ca) => ca.accountId === acc.id)) {
          set.add(fg.id);
        }
      }
    }
    catalogSetByAcc.set(acc.id, set);
  }

  // Also scan all synced salesOrders (all-time) to catch billed price & account membership
  // even when the active Profits window is short (e.g., 30D) or unfiltered.
  const allTimeSalesByFgAcc = new Map();
  for (const rawOrd of salesOrders) {
    const ord = normalizeSalesOrder(rawOrd);
    if (!ord || ord.st === 'canceled' || !ord.lines.length) continue;
    const acc = resolveOrderAccount(ord, allAccounts, defaultAccount);
    if (hiddenSet.has(acc.id)) continue;
    for (const ln of ord.lines) {
      if (!(ln.q > 0)) continue;
      let fMap = allTimeSalesByFgAcc.get(ln.i);
      if (!fMap) {
        fMap = new Map();
        allTimeSalesByFgAcc.set(ln.i, fMap);
      }
      let entry = fMap.get(acc.id);
      if (!entry) {
        entry = {
          account: acc,
          cases: 0,
          pricedCases: 0,
          pricedRevenue: 0,
        };
        fMap.set(acc.id, entry);
      }
      entry.cases += ln.q;
      if (ln.p != null && Number.isFinite(ln.p) && ln.p > 0) {
        entry.pricedCases += ln.q;
        entry.pricedRevenue += ln.q * ln.p;
      }
    }
  }

  const pmRowById = new Map((profitsModel?.productRows || []).map((r) => [r.fgId, r]));
  const byFgId = new Map();
  const allItems = [];

  for (const fg of model?.fgRows || []) {
    if (!fg || fg.isIgnored || !fg.bomId || fg.bucket === 'NO_ACTIVE_BOM_FG') continue;
    const baseCost = Number(fg.cascadedUnit) || 0;
    const simCost = simEnabled ? (Number(fg.whatIfUnit ?? baseCost) || 0) : baseCost;
    const baseDefaultPrice = Number(fg.baseEffectivePrice ?? fg.effectivePrice) || 0;
    if (!(baseDefaultPrice > 0) && !(fg.customAccounts?.length > 0)) continue;

    const pmRow = pmRowById.get(fg.id) || null;
    const windowBreakdown = Array.isArray(pmRow?.accountBreakdown)
      ? pmRow.accountBreakdown.filter((ab) => ab && !hiddenSet.has(ab.accountId))
      : [];
    const windowByAcc = new Map(windowBreakdown.map((ab) => [ab.accountId, ab]));
    const allTimeMap = allTimeSalesByFgAcc.get(fg.id) || new Map();

    // Candidate accounts: all visible configured accounts + any ad-hoc sales accounts
    const candidateAccounts = [...visibleAccounts];
    const seenIds = new Set(candidateAccounts.map((a) => a.id));
    for (const ab of windowBreakdown) {
      if (!seenIds.has(ab.accountId)) {
        seenIds.add(ab.accountId);
        candidateAccounts.push({
          id: ab.accountId,
          name: ab.accountName,
          shortName: ab.accountShort || ab.accountName,
          color: ab.accountColor || '#64748b',
          isDefault: false,
          isAdHoc: true,
        });
      }
    }
    for (const [aid, at] of allTimeMap.entries()) {
      if (!seenIds.has(aid) && at.account) {
        seenIds.add(aid);
        candidateAccounts.push(at.account);
      }
    }

    const globalDelta = simEnabled && !pausedSet.has(fg.id) ? (Number(whatIfPriceDeltas[fg.id]) || 0) : 0;
    const itemAccDeltas = simEnabled && !pausedSet.has(fg.id) ? (whatIfAccountPriceDeltas[fg.id] || {}) : {};

    // First evaluate all non-default accounts
    const nonDefaultTiers = [];
    let anyNonDefaultBilledDiffersFromDefault = false;
    let anyNonDefaultCustomTier = false;

    for (const acc of candidateAccounts) {
      if (acc.isDefault) continue;
      const winAb = windowByAcc.get(acc.id) || null;
      const allTimeAb = allTimeMap.get(acc.id) || null;
      const inCat = catalogSetByAcc.get(acc.id)?.has(fg.id) || false;
      const customEntry = fg.customAccounts?.find((ca) => ca.accountId === acc.id) || null;
      const isBought = Boolean((winAb && winAb.baseCases > 0) || (allTimeAb && allTimeAb.cases > 0) || inCat || customEntry);
      if (!isBought) continue;

      const resolved = resolveFgForAccount(fg, acc.id, settings);
      const catalogPrice = resolved.basePrice ?? resolved.price ?? baseDefaultPrice;
      const hasWindowBilled = Boolean(winAb && winAb.baseCases > 0 && winAb.baseRevenue > 0);
      const hasAllTimeBilled = Boolean(allTimeAb && allTimeAb.pricedCases > 0 && allTimeAb.pricedRevenue > 0);
      const basePrice = hasWindowBilled
        ? winAb.baseRevenue / winAb.baseCases
        : hasAllTimeBilled
          ? allTimeAb.pricedRevenue / allTimeAb.pricedCases
          : catalogPrice;
      if (!(basePrice > 0)) continue;

      if (customEntry) anyNonDefaultCustomTier = true;
      if (baseDefaultPrice > 0 && Math.abs(basePrice - baseDefaultPrice) >= 0.05) {
        anyNonDefaultBilledDiffersFromDefault = true;
      }

      const accDelta = Number(itemAccDeltas[acc.id]) || 0;
      const totalDelta = globalDelta + accDelta;
      const simPrice = Math.max(0, basePrice + totalDelta);
      const baseMargin = marginPct(basePrice, baseCost);
      const simMargin = marginPct(simPrice, simCost);
      const cases = winAb ? roundTo(winAb.cases, 2) : 0;
      const baseCases = winAb ? roundTo(winAb.baseCases, 2) : 0;
      const revenue = winAb ? roundTo(winAb.revenue, 2) : 0;
      const profit = winAb ? roundTo(winAb.profit, 2) : 0;
      const priceSource = hasWindowBilled
        ? 'billed'
        : hasAllTimeBilled
          ? 'billed_hist'
          : customEntry
            ? 'tier'
            : 'catalog';

      nonDefaultTiers.push({
        accountId: acc.id,
        accountName: acc.name,
        accountShort: acc.shortName || acc.name,
        accountColor: acc.color || '#334155',
        color: acc.color || '#334155',
        isDefault: false,
        isCustomTier: Boolean(customEntry),
        inCatalog: inCat,
        hasWindowSales: Boolean(winAb && winAb.baseCases > 0),
        hasAnySales: Boolean((winAb && winAb.baseCases > 0) || (allTimeAb && allTimeAb.cases > 0)),
        priceSource,
        catalogPrice: roundTo(catalogPrice, 2),
        basePrice: roundTo(basePrice, 2),
        simPrice: roundTo(simPrice, 2),
        accountPriceDelta: roundTo(accDelta, 2),
        totalPriceDelta: roundTo(totalDelta, 2),
        baseMargin: baseMargin != null ? roundTo(baseMargin, 2) : null,
        simMargin: simMargin != null ? roundTo(simMargin, 2) : null,
        baseProfit: roundTo(basePrice - baseCost, 2),
        simProfit: roundTo(simPrice - simCost, 2),
        simBand: classifyMarginBand(simMargin, simPrice, settings),
        billedVsCatalog: (hasWindowBilled || hasAllTimeBilled) && catalogPrice > 0 ? roundTo(basePrice - catalogPrice, 2) : 0,
        cases,
        baseCases,
        allTimeCases: allTimeAb ? roundTo(allTimeAb.cases, 2) : 0,
        revenue,
        profit,
        vsDefault: baseDefaultPrice > 0 ? roundTo(basePrice - baseDefaultPrice, 2) : null,
      });
    }

    // Evaluate default account (US Foods)
    const defWinAb = windowByAcc.get(defaultAccount.id) || null;
    const defAllTimeAb = allTimeMap.get(defaultAccount.id) || null;
    const defInCat = catalogSetByAcc.get(defaultAccount.id)?.has(fg.id) || false;
    const defHasSales = Boolean((defWinAb && defWinAb.baseCases > 0) || (defAllTimeAb && defAllTimeAb.cases > 0));
    const includeDefault =
      baseDefaultPrice > 0 && (
        defHasSales ||
        defInCat ||
        anyNonDefaultCustomTier ||
        anyNonDefaultBilledDiffersFromDefault ||
        nonDefaultTiers.length === 0
      );

    const tiers = [];
    if (includeDefault) {
      const hasWindowBilled = Boolean(defWinAb && defWinAb.baseCases > 0 && defWinAb.baseRevenue > 0);
      const hasAllTimeBilled = Boolean(defAllTimeAb && defAllTimeAb.pricedCases > 0 && defAllTimeAb.pricedRevenue > 0);
      const defBasePrice = hasWindowBilled
        ? defWinAb.baseRevenue / defWinAb.baseCases
        : hasAllTimeBilled
          ? defAllTimeAb.pricedRevenue / defAllTimeAb.pricedCases
          : baseDefaultPrice;
      const defAccDelta = Number(itemAccDeltas[defaultAccount.id]) || 0;
      const defTotDelta = globalDelta + defAccDelta;
      const defSimPrice = Math.max(0, defBasePrice + defTotDelta);
      const defBaseMargin = marginPct(defBasePrice, baseCost);
      const defSimMargin = marginPct(defSimPrice, simCost);
      const defPriceSource = hasWindowBilled
        ? 'billed'
        : hasAllTimeBilled
          ? 'billed_hist'
          : defInCat
            ? 'catalog'
            : 'list';

      tiers.push({
        accountId: defaultAccount.id,
        accountName: defaultAccount.name,
        accountShort: defaultAccount.shortName || defaultAccount.name,
        accountColor: defaultAccount.color || '#1d4ed8',
        color: defaultAccount.color || '#1d4ed8',
        isDefault: true,
        isCustomTier: false,
        inCatalog: defInCat,
        hasWindowSales: Boolean(defWinAb && defWinAb.baseCases > 0),
        hasAnySales: defHasSales,
        priceSource: defPriceSource,
        catalogPrice: roundTo(baseDefaultPrice, 2),
        basePrice: roundTo(defBasePrice, 2),
        simPrice: roundTo(defSimPrice, 2),
        accountPriceDelta: roundTo(defAccDelta, 2),
        totalPriceDelta: roundTo(defTotDelta, 2),
        baseMargin: defBaseMargin != null ? roundTo(defBaseMargin, 2) : null,
        simMargin: defSimMargin != null ? roundTo(defSimMargin, 2) : null,
        baseProfit: roundTo(defBasePrice - baseCost, 2),
        simProfit: roundTo(defSimPrice - simCost, 2),
        simBand: classifyMarginBand(defSimMargin, defSimPrice, settings),
        billedVsCatalog: (hasWindowBilled || hasAllTimeBilled) && baseDefaultPrice > 0 ? roundTo(defBasePrice - baseDefaultPrice, 2) : 0,
        cases: defWinAb ? roundTo(defWinAb.cases, 2) : 0,
        baseCases: defWinAb ? roundTo(defWinAb.baseCases, 2) : 0,
        allTimeCases: defAllTimeAb ? roundTo(defAllTimeAb.cases, 2) : 0,
        revenue: defWinAb ? roundTo(defWinAb.revenue, 2) : 0,
        profit: defWinAb ? roundTo(defWinAb.profit, 2) : 0,
        vsDefault: 0,
      });
    }

    tiers.push(...nonDefaultTiers);
    if (!tiers.length) continue;

    // Sort tiers ascending by simMargin (worst/lowest first for clear visual reading)
    tiers.sort((a, b) => (a.simMargin ?? 999) - (b.simMargin ?? 999) || a.simPrice - b.simPrice);

    const prices = tiers.map((t) => t.simPrice);
    const basePrices = tiers.map((t) => t.basePrice);
    const margins = tiers.map((t) => t.simMargin).filter((v) => v != null && Number.isFinite(v));
    const baseMargins = tiers.map((t) => t.baseMargin).filter((v) => v != null && Number.isFinite(v));

    const minPrice = Math.min(...prices);
    const maxPrice = Math.max(...prices);
    const baseMinPrice = Math.min(...basePrices);
    const baseMaxPrice = Math.max(...basePrices);
    const minMargin = margins.length ? Math.min(...margins) : 0;
    const maxMargin = margins.length ? Math.max(...margins) : 0;
    const baseMinMargin = baseMargins.length ? Math.min(...baseMargins) : minMargin;
    const baseMaxMargin = baseMargins.length ? Math.max(...baseMargins) : maxMargin;

    const spreadUsd = tiers.length >= 2 ? roundTo(maxPrice - minPrice, 2) : 0;
    const spreadPts = tiers.length >= 2 ? roundTo(maxMargin - minMargin, 2) : 0;
    const baseSpreadUsd = tiers.length >= 2 ? roundTo(baseMaxPrice - baseMinPrice, 2) : 0;
    const baseSpreadPts = tiers.length >= 2 ? roundTo(baseMaxMargin - baseMinMargin, 2) : 0;
    const hasPriceGap = tiers.length >= 2 && (spreadUsd >= 0.05 || spreadPts >= 0.2);
    const hadBasePriceGap = tiers.length >= 2 && (baseSpreadUsd >= 0.05 || baseSpreadPts >= 0.2);
    const hasBelowFloor = tiers.some((t) => t.simMargin != null && t.simMargin < redThreshold);
    const hasBilledDrift = tiers.some((t) => Math.abs(t.billedVsCatalog || 0) >= 0.25);

    const lowestTier = tiers[0];
    const highestTier = tiers[tiers.length - 1];
    const floorPrice = minPriceForMargin(simCost, redThreshold);

    // Annotate each tier with exact gap vs highest account & opportunity dollars
    let alignToHighestProfitLift = 0;
    let liftFloorProfitLift = 0;
    for (const t of tiers) {
      t.vsHighestUsd = roundTo(t.simPrice - highestTier.simPrice, 2);
      t.vsHighestPts = t.simMargin != null && highestTier.simMargin != null ? roundTo(t.simMargin - highestTier.simMargin, 2) : 0;
      const effCases = t.cases > 0 ? t.cases : 0;
      const gapToTop = Math.max(0, highestTier.simPrice - t.simPrice);
      t.alignToHighestLift = roundTo(gapToTop * effCases, 2);
      alignToHighestProfitLift += gapToTop * effCases;
      if (floorPrice != null && t.simPrice < floorPrice) {
        const gapToFloor = floorPrice - t.simPrice;
        t.liftFloorLift = roundTo(gapToFloor * effCases, 2);
        liftFloorProfitLift += gapToFloor * effCases;
      } else {
        t.liftFloorLift = 0;
      }
    }

    const simCases = pmRow ? roundTo(pmRow.casesSold, 2) : 0;
    const simRevenue = pmRow ? roundTo(pmRow.revenue, 2) : 0;
    const simProfit = pmRow ? roundTo(pmRow.profit, 2) : 0;
    const windowAccountCount = tiers.filter((t) => t.hasWindowSales).length;

    const item = {
      fgId: fg.id,
      fg,
      name: fg.name,
      sku: fg.sku || '',
      uom: fg.uom || 'cs',
      baseCost: roundTo(baseCost, 4),
      simCost: roundTo(simCost, 4),
      simCases,
      simRevenue,
      simProfit,
      tiers,
      tierCount: tiers.length,
      windowAccountCount,
      isMultiAccount: tiers.length >= 2,
      minPrice: roundTo(minPrice, 2),
      maxPrice: roundTo(maxPrice, 2),
      baseMinPrice: roundTo(baseMinPrice, 2),
      baseMaxPrice: roundTo(baseMaxPrice, 2),
      minMargin: roundTo(minMargin, 2),
      maxMargin: roundTo(maxMargin, 2),
      baseMinMargin: roundTo(baseMinMargin, 2),
      baseMaxMargin: roundTo(baseMaxMargin, 2),
      spreadUsd,
      spreadPts,
      baseSpreadUsd,
      baseSpreadPts,
      hasPriceGap,
      hadBasePriceGap,
      hasBelowFloor,
      hasBilledDrift,
      lowestTier,
      highestTier,
      floorPrice,
      alignToHighestProfitLift: roundTo(alignToHighestProfitLift, 2),
      liftFloorProfitLift: roundTo(liftFloorProfitLift, 2),
      hasAccountPriceSim: Object.values(itemAccDeltas).some((v) => Number.isFinite(Number(v)) && Math.abs(Number(v)) >= 0.005),
    };

    byFgId.set(fg.id, item);
    allItems.push(item);
  }

  const multiRows = allItems.filter((x) => x.isMultiAccount);
  const discrepancyRows = multiRows.filter((x) => x.hasPriceGap || x.hadBasePriceGap);
  const activeGapRows = multiRows.filter((x) => x.hasPriceGap);
  const belowFloorRows = multiRows.filter((x) => x.hasBelowFloor);

  const summary = {
    multiCount: multiRows.length,
    discrepancyCount: activeGapRows.length,
    baseDiscrepancyCount: discrepancyRows.length,
    belowFloorCount: belowFloorRows.length,
    maxSpreadPts: activeGapRows.length ? roundTo(Math.max(...activeGapRows.map((x) => x.spreadPts)), 1) : 0,
    maxSpreadUsd: activeGapRows.length ? roundTo(Math.max(...activeGapRows.map((x) => x.spreadUsd)), 2) : 0,
    totalAlignToHighestLift: roundTo(multiRows.reduce((s, x) => s + (x.alignToHighestProfitLift || 0), 0), 2),
    totalLiftFloorLift: roundTo(multiRows.reduce((s, x) => s + (x.liftFloorProfitLift || 0), 0), 2),
    affectedCases: roundTo(activeGapRows.reduce((s, x) => s + (x.simCases || 0), 0), 1),
    affectedRevenue: roundTo(activeGapRows.reduce((s, x) => s + (x.simRevenue || 0), 0), 2),
  };

  return {
    visibleAccounts,
    defaultAccount,
    redThreshold,
    byFgId,
    allItems,
    multiRows,
    discrepancyRows,
    activeGapRows,
    belowFloorRows,
    summary,
  };
}

/**
 * Filter & sort dispersion rows for the interactive Multi-Account Price Dispersion
 * chart and card/table lists.
 */
export function selectDispersionRows(dispersion, options = {}) {
  const filterMode = options.filterMode || 'gaps'; // 'gaps' | 'shared' | 'below_floor' | 'all'
  const sortMode = options.sortMode || 'spread_pts'; // 'spread_pts' | 'spread_usd' | 'lowest_margin' | 'lift' | 'volume' | 'name'
  const search = String(options.search || '').trim().toLowerCase();
  const salesOnly = Boolean(options.salesOnly);

  let rows = (dispersion?.allItems || []).filter((item) => {
    if (salesOnly && !(item.simCases > 0)) return false;
    if (filterMode === 'gaps') return item.isMultiAccount && (item.hasPriceGap || item.hadBasePriceGap);
    if (filterMode === 'shared') return item.isMultiAccount;
    if (filterMode === 'below_floor') return item.isMultiAccount && item.hasBelowFloor;
    return true;
  });

  if (search) {
    rows = rows.filter((r) =>
      r.name.toLowerCase().includes(search) ||
      r.sku.toLowerCase().includes(search) ||
      r.tiers.some((t) => t.accountName.toLowerCase().includes(search) || t.accountShort.toLowerCase().includes(search))
    );
  }

  rows.sort((a, b) => {
    if (sortMode === 'spread_usd') return b.spreadUsd - a.spreadUsd || b.spreadPts - a.spreadPts || b.simCases - a.simCases;
    if (sortMode === 'lowest_margin') return a.minMargin - b.minMargin || b.spreadPts - a.spreadPts;
    if (sortMode === 'lift') return b.alignToHighestProfitLift - a.alignToHighestProfitLift || b.spreadPts - a.spreadPts;
    if (sortMode === 'volume') return b.simCases - a.simCases || b.spreadPts - a.spreadPts;
    if (sortMode === 'name') return a.name.localeCompare(b.name);
    return b.spreadPts - a.spreadPts || b.spreadUsd - a.spreadUsd || b.simCases - a.simCases;
  });

  return rows;
}

/**
 * Compute per-account price delta patches to correct multi-account price dispersion
 * (pure sandbox simulation — never mutates Wherefour).
 * mode: 'align_highest' | 'lift_floor' | 'align_default'
 */
export function buildMultiAccountFixDeltas(items, mode = 'align_highest', options = {}) {
  const redThreshold = Number(options.redThreshold) || 40;
  const globalPriceDeltas = options.whatIfPriceDeltas || {};
  const patch = {}; // { [fgId]: { [accountId]: delta } }
  let updatedAccounts = 0;
  let updatedSkus = 0;

  for (const item of items || []) {
    if (!item || !item.tiers || item.tiers.length < 2) continue;
    const gDelta = Number(globalPriceDeltas[item.fgId]) || 0;
    const highestTarget = item.highestTier?.simPrice ?? item.maxPrice;
    const defaultTier = item.tiers.find((t) => t.isDefault);
    const defaultTarget = defaultTier ? defaultTier.simPrice : item.fg?.baseEffectivePrice ?? highestTarget;
    const floorTarget = minPriceForMargin(item.simCost, redThreshold);

    const perAcc = {};
    for (const t of item.tiers) {
      let targetPrice = null;
      if (mode === 'align_highest') {
        if (highestTarget > t.simPrice + 0.004) targetPrice = highestTarget;
      } else if (mode === 'lift_floor') {
        if (floorTarget != null && floorTarget > t.simPrice + 0.004) targetPrice = floorTarget;
      } else if (mode === 'align_default') {
        if (!t.isDefault && defaultTarget > 0 && Math.abs(defaultTarget - t.simPrice) >= 0.005) targetPrice = defaultTarget;
      }
      if (targetPrice != null) {
        const neededAccDelta = roundTo(targetPrice - t.basePrice - gDelta, 2);
        if (Math.abs(neededAccDelta) >= 0.005) {
          perAcc[t.accountId] = neededAccDelta;
          updatedAccounts++;
        }
      }
    }
    if (Object.keys(perAcc).length > 0) {
      patch[item.fgId] = perAcc;
      updatedSkus++;
    }
  }

  return { patch, updatedSkus, updatedAccounts };
}
