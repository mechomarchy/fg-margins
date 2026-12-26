/* ==========================================================================
   EXPLORE STUDIO FOR FORECASTING & PLANNING TEST LAB
   - Ported directly from Data Playground Lens 1 (Explore Studio) and enriched
     with Forecasting & Planning metrics, live Min Floor + Max Cap guardrails,
     Iso-Margin curves, Ghost Sim migration vectors, 2D Box/Lasso hit-testing,
     and 2x HiDPI PNG export.
   - Pure layout & SVG generator (Node-testable).
   ========================================================================== */

import {
  LABOR_BAKERY_ID,
  LABOR_PACKAGING_ID,
  OVERHEAD_EXPENSES_ID,
  roundTo,
  marginPct,
  classifyMarginBand,
} from './engine.js';

export const COST_BUCKET_META = {
  ingredients: { id: 'ingredients', label: 'Ingredients', color: '#3b82f6' },
  packaging: { id: 'packaging', label: 'Packaging', color: '#8b5cf6' },
  laborBakery: { id: 'laborBakery', label: 'Bakery Labor', color: '#f59e0b' },
  laborPackaging: { id: 'laborPackaging', label: 'Pkg Labor', color: '#ef4444' },
  overhead: { id: 'overhead', label: 'Overhead', color: '#94a3b8' },
};

export const BAND_META = {
  healthy: { id: 'healthy', label: 'Healthy', color: '#157a3c' },
  watch: { id: 'watch', label: 'Watch', color: '#b45309' },
  low: { id: 'low', label: 'Low Alert', color: '#c81e1e' },
  negative: { id: 'negative', label: 'Below Cost', color: '#7f1d1d' },
  unpriced: { id: 'unpriced', label: 'Unpriced', color: '#94a3b8' },
};

export const METRIC_META = {
  cases: { id: 'cases', label: 'Cases Sold', short: 'Cases', fmt: 'qty' },
  revenue: { id: 'revenue', label: 'Revenue ($)', short: 'Revenue', fmt: 'usd0' },
  profit: { id: 'profit', label: 'Gross Profit ($)', short: 'Profit', fmt: 'usd0' },
  margin: { id: 'margin', label: 'Real Margin (%)', short: 'Margin %', fmt: 'pct1' },
  price: { id: 'price', label: 'Selling Price ($/cs)', short: 'Price $/cs', fmt: 'usd2' },
  cost: { id: 'cost', label: 'BOM Unit Cost ($/cs)', short: 'Cost $/cs', fmt: 'usd2' },
  laborHours: { id: 'laborHours', label: 'Total Labor Hours', short: 'Labor Hrs', fmt: 'hrs1' },
  laborHrsPerCase: { id: 'laborHrsPerCase', label: 'Labor Hrs / Case', short: 'Hrs/cs', fmt: 'hrs2' },
  profitPerHr: { id: 'profitPerHr', label: 'Profit / Labor Hr ($)', short: 'Profit/Hr', fmt: 'usd0' },
  ingPctCost: { id: 'ingPctCost', label: 'Ingredients % of Cost', short: 'Ing % Cost', fmt: 'pct0' },
  pkgPctCost: { id: 'pkgPctCost', label: 'Packaging % of Cost', short: 'Pkg % Cost', fmt: 'pct0' },
  laborPctCost: { id: 'laborPctCost', label: 'Labor % of Cost', short: 'Labor % Cost', fmt: 'pct0' },
  marginDragPts: { id: 'marginDragPts', label: 'Portfolio Margin Lift/Drag (pts)', short: 'Drag pts', fmt: 'pts2' },
  tierSpreadPts: { id: 'tierSpreadPts', label: 'Account Tier Spread (pts)', short: 'Tier Spread', fmt: 'pts1' },
  priceChangePct: { id: 'priceChangePct', label: 'Planned Price Change (%)', short: 'Price Δ %', fmt: 'pct1' },
  profitDelta: { id: 'profitDelta', label: 'Planned Profit Delta ($)', short: 'Profit Δ $', fmt: 'usd0' },
};

export const EXPLORE_METRIC_OPTIONS = [
  'cases',
  'margin',
  'revenue',
  'profit',
  'price',
  'cost',
  'laborHours',
  'laborHrsPerCase',
  'profitPerHr',
  'ingPctCost',
  'pkgPctCost',
  'laborPctCost',
  'marginDragPts',
  'tierSpreadPts',
  'priceChangePct',
  'profitDelta',
];

export const EXPLORE_PRESETS = [
  { id: 'vol_margin', label: 'Vol vs. Margin', x: 'cases', y: 'margin', size: 'revenue', color: 'band', xLog: true, yLog: false, iso: false },
  { id: 'labor_eff', label: 'Labor Hrs vs. $/Hr', x: 'laborHours', y: 'profitPerHr', size: 'profit', color: 'band', xLog: true, yLog: false, iso: false },
  { id: 'iso_price_cost', label: 'Cost vs. Price Curves', x: 'cost', y: 'price', size: 'revenue', color: 'band', xLog: false, yLog: false, iso: true },
  { id: 'plan_payoff', label: 'Price Δ% vs. Profit Δ$', x: 'priceChangePct', y: 'profitDelta', size: 'revenue', color: 'sim', xLog: false, yLog: false, iso: false },
  { id: 'ing_share', label: 'Ing % vs. Margin', x: 'ingPctCost', y: 'margin', size: 'revenue', color: 'costBucket', xLog: false, yLog: false, iso: false },
  { id: 'margin_drag', label: 'Rev vs. Margin Lift/Drag', x: 'revenue', y: 'marginDragPts', size: 'cases', color: 'customer', xLog: true, yLog: false, iso: false },
  { id: 'tier_gap', label: 'Tier Spread vs. Margin', x: 'tierSpreadPts', y: 'margin', size: 'revenue', color: 'abc', xLog: false, yLog: false, iso: false },
];

export function escSvg(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtMetricVal(val, fmt = 'qty') {
  if (val == null || !Number.isFinite(Number(val))) return '—';
  const n = Number(val);
  switch (fmt) {
    case 'usd0': {
      const sign = n < 0 ? '-' : '';
      const a = Math.abs(n);
      if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}M`;
      if (a >= 10_000) return `${sign}$${(a / 1_000).toFixed(1)}k`;
      return `${sign}$${Math.round(a).toLocaleString('en-US')}`;
    }
    case 'usd2':
      return `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;
    case 'pct0':
      return `${Math.round(n)}%`;
    case 'pct1':
      return `${n.toFixed(1)}%`;
    case 'pts1':
      return `${n >= 0 ? '+' : ''}${n.toFixed(1)} pt`;
    case 'pts2':
      return `${n >= 0 ? '+' : ''}${n.toFixed(2)} pt`;
    case 'hrs1':
      return `${n >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1)} hr`;
    case 'hrs2':
      return `${n.toFixed(2)} hr`;
    case 'qty':
    default:
      if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(1)}k`;
      return Math.abs(n) >= 100 ? Math.round(n).toLocaleString('en-US') : n.toFixed(1).replace(/\.0$/, '');
  }
}

export function truncLabel(str, maxLen = 22) {
  const s = String(str || '');
  return s.length > maxLen ? s.slice(0, maxLen - 1).trimEnd() + '…' : s;
}

export function estimateSvgLabelWidth(text, fontSize = 10) {
  const s = String(text || '');
  const scale = fontSize / 10;
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if ("ilI1|!'.,:; ".includes(ch)) w += 4.1;
    else if ('jtfr"()/-'.includes(ch)) w += 5.1;
    else if ('MWmw%@&…—'.includes(ch)) w += 9.2;
    else if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || '$+='.includes(ch)) w += 7.3;
    else w += 6.5;
  }
  return Math.ceil(w * scale + 9);
}

export function niceLinearScale(minVal, maxVal, pixelStart, pixelEnd, tickCount = 6) {
  let lo = Number.isFinite(minVal) ? minVal : 0;
  let hi = Number.isFinite(maxVal) ? maxVal : 100;
  if (lo === hi) {
    lo -= Math.abs(lo) * 0.1 || 1;
    hi += Math.abs(hi) * 0.1 || 1;
  }
  if (lo > hi) [lo, hi] = [hi, lo];
  const span = hi - lo;
  const rawStep = span / Math.max(2, tickCount - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  const mult = norm <= 1.2 ? 1 : norm <= 2.4 ? 2 : norm <= 3 ? 2.5 : norm <= 6 ? 5 : 10;
  const step = mult * mag;
  const niceMin = Math.floor(lo / step) * step;
  const niceMax = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let t = niceMin; t <= niceMax + step * 0.001; t += step) {
    ticks.push(Math.abs(t) < 1e-10 ? 0 : Number(t.toPrecision(10)));
  }
  const denom = niceMax - niceMin || 1;
  const map = (v) => pixelStart + ((v - niceMin) / denom) * (pixelEnd - pixelStart);
  const invert = (px) => niceMin + ((px - pixelStart) / ((pixelEnd - pixelStart) || 1)) * denom;
  return { min: niceMin, max: niceMax, ticks, step, isLog: false, map, invert };
}

export function niceLogScale(values, pixelStart, pixelEnd) {
  const pos = values.filter((v) => Number.isFinite(v) && v > 0);
  if (pos.length < 2) {
    return niceLinearScale(0, Math.max(10, ...values.filter(Number.isFinite)), pixelStart, pixelEnd, 6);
  }
  const minPos = Math.min(...pos);
  const maxPos = Math.max(...pos);
  if (maxPos / minPos < 3) {
    return niceLinearScale(minPos * 0.9, maxPos * 1.05, pixelStart, pixelEnd, 6);
  }
  const expMin = Math.floor(Math.log10(minPos));
  const expMax = Math.ceil(Math.log10(maxPos));
  const lo = Math.pow(10, expMin);
  const hi = Math.pow(10, Math.max(expMin + 1, expMax));
  const logLo = Math.log10(lo);
  const logHi = Math.log10(hi);
  const ticks = [];
  for (let e = expMin; e <= Math.max(expMin + 1, expMax); e++) {
    const base = Math.pow(10, e);
    ticks.push(base);
    if (expMax - expMin <= 3 && e < expMax) {
      ticks.push(base * 2, base * 5);
    }
  }
  const clampV = (v) => Math.max(lo * 0.75, Number(v) > 0 ? Number(v) : lo * 0.75);
  const map = (v) => {
    const lv = Math.log10(clampV(v));
    return pixelStart + ((lv - logLo) / ((logHi - logLo) || 1)) * (pixelEnd - pixelStart);
  };
  const invert = (px) => {
    const lv = logLo + ((px - pixelStart) / ((pixelEnd - pixelStart) || 1)) * (logHi - logLo);
    return Math.pow(10, lv);
  };
  return { min: lo, max: hi, ticks: ticks.filter((t) => t >= lo && t <= hi), isLog: true, map, invert };
}

export function pointInPolygon(px, py, polygon) {
  if (!Array.isArray(polygon) || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i][0], yi = polygon[i][1];
    const xj = polygon[j][0], yj = polygon[j][1];
    const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-9) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function dominantBucketFromComponents(comp) {
  if (!comp) return 'ingredients';
  const pairs = [
    ['ingredients', Number(comp.ingredients) || 0],
    ['packaging', Number(comp.packaging) || 0],
    ['laborBakery', Number(comp.laborBakery) || 0],
    ['laborPackaging', Number(comp.laborPackaging) || 0],
  ];
  pairs.sort((a, b) => b[1] - a[1]);
  return pairs[0][0];
}

export function getExploreMetricValue(sku, metric, useBase = false) {
  switch (metric) {
    case 'cases': return useBase ? sku.baseCases : sku.simCases;
    case 'revenue': return useBase ? sku.baseRevenue : sku.simRevenue;
    case 'profit': return useBase ? sku.baseProfit : sku.simProfit;
    case 'margin': return useBase ? sku.baseMargin : sku.simMargin;
    case 'price': return useBase ? sku.basePrice : sku.simPrice;
    case 'cost': return useBase ? sku.baseCost : sku.simCost;
    case 'laborHours': return useBase ? sku.baseLaborHours : sku.simLaborHours;
    case 'laborHrsPerCase': return useBase ? sku.baseLaborHrsPerCase : sku.simLaborHrsPerCase;
    case 'profitPerHr': return (useBase ? sku.baseProfitPerHr : sku.simProfitPerHr) ?? 0;
    case 'ingPctCost': return sku.ingPctCost;
    case 'pkgPctCost': return sku.pkgPctCost;
    case 'laborPctCost': return sku.laborPctCost;
    case 'marginDragPts': return sku.marginDragPts;
    case 'priceChangePct': return useBase ? 0 : sku.priceChangePct;
    case 'profitDelta': return useBase ? 0 : sku.profitDelta;
    case 'tierSpreadPts': return useBase ? sku.baseTierSpreadPts : sku.tierSpreadPts;
    default: return useBase ? sku.baseMargin : sku.simMargin;
  }
}

export function resolveBubbleColor(sku, colorBy = 'band') {
  if (colorBy === 'customer') return sku.topAccountColor || '#2744b8';
  if (colorBy === 'costBucket') return COST_BUCKET_META[sku.dominantCostBucket]?.color || '#3b82f6';
  if (colorBy === 'abc') {
    if (sku.abcClass === 'A') return '#157a3c';
    if (sku.abcClass === 'B') return '#2744b8';
    return '#b45309';
  }
  if (colorBy === 'sim') {
    if (!sku.isSimulated) return '#94a3b8';
    if (sku.volumeSource === 'drop') return '#7f1d1d';
    return sku.profitDelta >= 0 ? '#157a3c' : '#c81e1e';
  }
  return BAND_META[sku.simBand]?.color || '#2744b8';
}

/**
 * Build Explore SKU vector directly from planModel + model + dispersionModel.
 */
export function buildExploreSkus(model, planModel, dispersionModel, options = {}) {
  const simEnabled = options.simEnabled !== false;
  const floorMargin = Number(options.floorMargin) || 40;
  const yellowMargin = Math.max(Number(options.yellowMargin) || 45, floorMargin + 5);
  const bandSettings = { redThreshold: floorMargin, yellowThreshold: yellowMargin };
  const hiddenSet = new Set(options.hiddenAccountIds || []);

  const fgById = new Map((model?.fgRows || []).map((f) => [f.id, f]));
  const leafById = new Map((model?.leafItems || []).map((li) => [li.id, li]));
  const leafUsageMap = model?.leafUsagePerUnit || new Map();
  const defaultAcc = model?.defaultAccount || { id: 'usf', name: 'US Foods', color: '#1d4ed8' };

  const skus = [];
  for (const pr of planModel?.rows || []) {
    const fg = pr.fg || fgById.get(pr.fgId);
    if (!fg || fg.isIgnored || !fg.bomId) continue;

    const baseCases = Number(pr.baseCases) || 0;
    const simCases = Number(pr.simCases) || 0;
    const basePrice = Number(pr.basePrice) || 0;
    const simPrice = Number(pr.simPrice) || 0;
    if (!(basePrice > 0) && !(simPrice > 0)) continue;

    const baseCost = Number(pr.baseCost ?? fg.cascadedUnit) || 0;
    const simCost = Number(pr.simCost ?? (simEnabled ? fg.whatIfUnit : fg.cascadedUnit) ?? baseCost) || 0;
    const baseRevenue = Number(pr.baseRevenue) || 0;
    const simRevenue = Number(pr.simRevenue) || 0;
    const baseProfit = Number(pr.baseProfit) || 0;
    const simProfit = Number(pr.simProfit) || 0;
    const baseMargin = pr.baseMargin != null ? roundTo(pr.baseMargin, 2) : roundTo(marginPct(basePrice, baseCost) ?? 0, 2);
    const simMargin = pr.simMargin != null ? roundTo(pr.simMargin, 2) : roundTo(marginPct(simPrice, simCost) ?? 0, 2);
    const baseBand = classifyMarginBand(baseMargin, basePrice, bandSettings);
    const simBand = classifyMarginBand(simMargin, simPrice, bandSettings);

    const baseCompSrc = fg.baseComponents || fg.components || {};
    const simCompSrc = simEnabled ? (fg.components || baseCompSrc) : baseCompSrc;
    const simComponents = {
      ingredients: Number(simCompSrc.ingredients) || 0,
      packaging: Number(simCompSrc.packaging) || 0,
      laborBakery: Number(simCompSrc.laborBakery) || 0,
      laborPackaging: Number(simCompSrc.laborPackaging) || 0,
      overhead: Number(simCompSrc.overhead) || 0,
    };

    const baseLaborHours = Number(pr.baseLaborHours) || 0;
    const simLaborHours = Number(pr.simLaborHours) || 0;
    const baseLaborHrsPerCase = baseCases > 0 ? baseLaborHours / baseCases : ((Number(fg.baseLaborBakeryHrs) || 0) + (Number(fg.baseLaborPackagingHrs) || 0));
    const simLaborHrsPerCase = simCases > 0 ? simLaborHours / simCases : (Number(fg.totalLaborHrs) || 0);
    const baseProfitPerHr = baseLaborHours > 0.001 ? roundTo(baseProfit / baseLaborHours, 2) : null;
    const simProfitPerHr = simLaborHours > 0.001 ? roundTo(simProfit / simLaborHours, 2) : null;

    const dispItem = dispersionModel?.byFgId?.get(fg.id) || null;
    const visAb = (pr.accountBreakdown || []).filter((ab) => ab && !hiddenSet.has(ab.accountId));
    const topAcct = visAb[0] || dispItem?.highestTier || {
      accountId: defaultAcc.id,
      accountName: defaultAcc.name,
      accountColor: defaultAcc.color || '#1d4ed8',
    };

    // Leaf BOM inputs & top raw material driver for search + tooltip
    const lm = leafUsageMap.get(fg.id);
    const leafNamesLower = [];
    let topLeafName = '—';
    let topLeafCostPerCase = 0;
    if (lm) {
      for (const [lid, qpc] of lm.entries()) {
        if (!(qpc > 0)) continue;
        const li = leafById.get(lid);
        if (!li) continue;
        leafNamesLower.push(li.name.toLowerCase());
        if (lid === LABOR_BAKERY_ID || lid === LABOR_PACKAGING_ID || lid === OVERHEAD_EXPENSES_ID) continue;
        const effLeafCost = simEnabled ? (li.simCost ?? li.stdCost) : li.stdCost;
        const cpc = qpc * effLeafCost;
        if (cpc > topLeafCostPerCase) {
          topLeafCostPerCase = cpc;
          topLeafName = li.name;
        }
      }
    }

    const isSimulated =
      Math.abs(simPrice - basePrice) >= 0.005 ||
      Math.abs(simCost - baseCost) >= 0.005 ||
      Math.abs(simCases - baseCases) >= 0.05 ||
      pr.volumeSource === 'drop';

    skus.push({
      fgId: fg.id,
      name: fg.name,
      sku: fg.sku || '',
      uom: fg.uom || 'cs',
      planRow: pr,
      baseCases,
      simCases,
      casesDelta: simCases - baseCases,
      volumeChangePct: pr.volumeChangePct || 0,
      volumeSource: pr.volumeSource || 'baseline',
      basePrice: roundTo(basePrice, 2),
      simPrice: roundTo(simPrice, 2),
      priceDelta: roundTo(simPrice - basePrice, 2),
      priceChangePct: pr.priceChangePct || 0,
      baseCost: roundTo(baseCost, 2),
      simCost: roundTo(simCost, 2),
      simComponents,
      dominantCostBucket: dominantBucketFromComponents(simComponents),
      ingPctCost: simCost > 0 ? roundTo((simComponents.ingredients / simCost) * 100, 1) : 0,
      pkgPctCost: simCost > 0 ? roundTo((simComponents.packaging / simCost) * 100, 1) : 0,
      laborPctCost: simCost > 0 ? roundTo(((simComponents.laborBakery + simComponents.laborPackaging) / simCost) * 100, 1) : 0,
      baseRevenue,
      simRevenue,
      revenueDelta: simRevenue - baseRevenue,
      baseProfit,
      simProfit,
      profitDelta: simProfit - baseProfit,
      baseMargin,
      simMargin,
      marginDeltaPts: roundTo(simMargin - baseMargin, 2),
      baseBand,
      simBand,
      baseLaborHrsPerCase: roundTo(baseLaborHrsPerCase, 3),
      simLaborHrsPerCase: roundTo(simLaborHrsPerCase, 3),
      baseLaborHours,
      simLaborHours,
      laborHoursDelta: simLaborHours - baseLaborHours,
      baseProfitPerHr,
      simProfitPerHr,
      marginDragPts: Number(pr.marginDragPts) || 0,
      priceToFloor: pr.priceToFloor,
      optimalPrice: pr.optimalPrice,
      breakevenVolDropPct: pr.breakevenVolDropPct,
      topAccountId: topAcct.accountId,
      topAccountName: topAcct.accountName,
      topAccountColor: topAcct.accountColor || topAcct.color || '#2744b8',
      tierCount: dispItem?.tierCount || 1,
      tierSpreadPts: dispItem?.spreadPts || 0,
      baseTierSpreadPts: dispItem?.baseSpreadPts || 0,
      tierSpreadUsd: dispItem?.spreadUsd || 0,
      hasPriceGap: Boolean(dispItem?.hasPriceGap),
      topLeafName,
      leafNamesLower,
      abcClass: 'C',
      isSimulated,
    });
  }

  // Assign Pareto ABC profit classes (A = top 80% positive profit, B = next 15%, C = remaining 5% & losers)
  const posProfitTotal = skus.reduce((s, r) => s + Math.max(0, r.simProfit), 0);
  const byProfitDesc = skus.slice().sort((a, b) => b.simProfit - a.simProfit);
  let runningPos = 0;
  for (const r of byProfitDesc) {
    if (r.simProfit <= 0 || !(posProfitTotal > 0)) {
      r.abcClass = 'C';
    } else {
      const prevShare = runningPos / posProfitTotal;
      runningPos += r.simProfit;
      r.abcClass = prevShare < 0.80 ? 'A' : prevShare < 0.95 ? 'B' : 'C';
    }
  }

  return skus;
}

export function summarizeExploreCohort(skus, allSkus = null) {
  let baseCases = 0, simCases = 0;
  let baseRevenue = 0, simRevenue = 0;
  let baseProfit = 0, simProfit = 0;
  let baseLaborHours = 0, simLaborHours = 0;
  let redSkuCount = 0, losingSkuCount = 0, simulatedCount = 0;

  for (const r of skus) {
    baseCases += r.baseCases;
    simCases += r.simCases;
    baseRevenue += r.baseRevenue;
    simRevenue += r.simRevenue;
    baseProfit += r.baseProfit;
    simProfit += r.simProfit;
    baseLaborHours += r.baseLaborHours;
    simLaborHours += r.simLaborHours;
    if (r.simCases > 0 && (r.simBand === 'low' || r.simBand === 'negative')) redSkuCount++;
    if (r.simCases > 0 && r.simProfit < -0.01) losingSkuCount++;
    if (r.isSimulated) simulatedCount++;
  }

  const baseMargin = baseRevenue > 0 ? roundTo((baseProfit / baseRevenue) * 100, 1) : null;
  const simMargin = simRevenue > 0 ? roundTo((simProfit / simRevenue) * 100, 1) : null;
  const simProfitPerHr = simLaborHours > 0.01 ? roundTo(simProfit / simLaborHours, 0) : null;
  const totRev = allSkus ? allSkus.reduce((s, r) => s + r.simRevenue, 0) : simRevenue;

  return {
    skuCount: skus.length,
    simulatedCount,
    redSkuCount,
    losingSkuCount,
    baseCases,
    simCases,
    baseRevenue,
    simRevenue,
    baseProfit,
    simProfit,
    profitDelta: simProfit - baseProfit,
    baseMargin,
    simMargin,
    marginDeltaPts: baseMargin != null && simMargin != null ? roundTo(simMargin - baseMargin, 1) : 0,
    simLaborHours,
    laborHoursDelta: simLaborHours - baseLaborHours,
    simProfitPerHr,
    revSharePct: totRev > 0 ? roundTo((simRevenue / totRev) * 100, 1) : 0,
  };
}

/**
 * Render the Explore Studio Cartesian Scatter / Bubble SVG.
 */
export function buildExploreScatterSvg(params) {
  const {
    width = 1120,
    height = 415,
    allSkus = [],
    matchedIds = null,
    selectedFgId = null,
    xMetric = 'cases',
    yMetric = 'margin',
    sizeMetric = 'revenue',
    colorBy = 'band',
    xLog = true,
    yLog = false,
    clampOutliers = true,
    showIsoCurves = true,
    showGhostVectors = true,
    showLabels = true,
    redThreshold = 40,
    yellowThreshold = 45,
    maxMarginCap = 0, // > 0 when Planning Max Cap is ON
  } = params;

  const padL = 72;
  const padR = 24;
  const padT = 22;
  const padB = 44;
  const plotW = Math.max(180, width - padL - padR);
  const plotH = Math.max(160, height - padT - padB);
  const x0 = padL, x1 = padL + plotW;
  const y0 = padT + plotH, y1 = padT;

  const xMeta = METRIC_META[xMetric] || METRIC_META.cases;
  const yMeta = METRIC_META[yMetric] || METRIC_META.margin;
  const sMeta = METRIC_META[sizeMetric] || METRIC_META.revenue;

  const xVals = [];
  const yVals = [];
  const sizeVals = [];
  for (const s of allSkus) {
    const sx = getExploreMetricValue(s, xMetric, false);
    const sy = getExploreMetricValue(s, yMetric, false);
    const bx = getExploreMetricValue(s, xMetric, true);
    const by = getExploreMetricValue(s, yMetric, true);
    const sz = Math.max(0, getExploreMetricValue(s, sizeMetric, false));
    if (Number.isFinite(sx)) xVals.push(sx);
    if (Number.isFinite(sy)) yVals.push(sy);
    if (showGhostVectors && s.isSimulated) {
      if (Number.isFinite(bx)) xVals.push(bx);
      if (Number.isFinite(by)) yVals.push(by);
    }
    sizeVals.push(sz);
  }
  if (yMetric === 'margin') {
    yVals.push(redThreshold, yellowThreshold);
    if (maxMarginCap > 0) yVals.push(maxMarginCap);
  }
  if (xMetric === 'margin') xVals.push(redThreshold, yellowThreshold);

  const xMinRaw = xVals.length ? Math.min(...xVals) : 0;
  const xMaxRaw = xVals.length ? Math.max(...xVals) : 100;
  const xFloorClamp = clampOutliers && !xLog && xMetric === 'margin' && xMinRaw < -50 ? -50 : null;
  const xMinForScale = xFloorClamp != null ? Math.max(xFloorClamp, xMinRaw) : Math.min(0, xMinRaw);

  const xScale = xLog
    ? niceLogScale(xVals, x0, x1)
    : niceLinearScale(xMinForScale, Math.max(xMaxRaw, xMinForScale + 1), x0, x1, 6);

  const yMinRaw = yVals.length ? Math.min(...yVals) : 0;
  const yMaxRaw = yVals.length ? Math.max(...yVals) : 60;
  const yFloorClamp =
    clampOutliers && !yLog
      ? (yMetric === 'margin' && yMinRaw < -50 ? -50 : (yMetric === 'profitPerHr' && yMinRaw < -120 ? -120 : null))
      : null;
  const effYMin = yFloorClamp != null ? Math.max(yFloorClamp, yMinRaw) : yMinRaw;
  const yPad = (yMaxRaw - effYMin) * 0.06 || 5;
  const yScaleLo = effYMin < 0 ? (yFloorClamp != null ? yFloorClamp : effYMin - yPad) : Math.min(0, effYMin);
  const yScaleHi = yMaxRaw + yPad;
  const yScale = yLog
    ? niceLogScale(yVals, y0, y1)
    : niceLinearScale(yScaleLo, yScaleHi, y0, y1, 6);

  const maxSize = Math.max(1, ...sizeVals);
  const radiusFor = (v) => 5.5 + Math.sqrt(Math.max(0, v) / maxSize) * 18.5;

  const clipId = `exClip_${Math.round(width)}`;
  const obstacleBoxes = [];

  let bgZonesSvg = '';
  if (yMetric === 'margin' && !yScale.isLog) {
    const yRed = Math.max(y1, Math.min(y0, yScale.map(redThreshold)));
    const yYel = Math.max(y1, Math.min(y0, yScale.map(yellowThreshold)));
    const floorTxt = `${redThreshold}% Min Floor`;
    const floorY = Math.max(y1 + 11, yRed - 4);
    obstacleBoxes.push(
      { kind: 'floorLabel', x0: x1 - estimateSvgLabelWidth(floorTxt, 10) - 10, y0: floorY - 12, x1, y1: floorY + 4 },
      { kind: 'floorLine', isGuideLine: true, x0, y0: yRed - 2.2, x1, y1: yRed + 2.2 }
    );

    let capSvg = '';
    if (maxMarginCap > 0 && Math.abs(maxMarginCap - redThreshold) >= 1.5) {
      const yCap = Math.max(y1, Math.min(y0, yScale.map(maxMarginCap)));
      const capTxt = `${maxMarginCap}% Max Cap`;
      const capY = Math.max(y1 + 11, yCap - 4);
      obstacleBoxes.push(
        { kind: 'capLabel', x0: x0 + 4, y0: capY - 12, x1: x0 + estimateSvgLabelWidth(capTxt, 10) + 12, y1: capY + 4 },
        { kind: 'capLine', isGuideLine: true, x0, y0: yCap - 2.2, x1, y1: yCap + 2.2 }
      );
      capSvg = `
        <line x1="${x0}" y1="${yCap.toFixed(1)}" x2="${x1}" y2="${yCap.toFixed(1)}" stroke="rgba(39,68,184,0.48)" stroke-width="1.3" stroke-dasharray="5 4" />
        <text x="${x0 + 8}" y="${capY.toFixed(1)}" text-anchor="start" font-size="10" font-weight="700" fill="#2744b8">${escSvg(capTxt)}</text>
      `;
    }

    bgZonesSvg = `
      <rect x="${x0}" y="${y1}" width="${plotW}" height="${Math.max(0, yYel - y1).toFixed(1)}" fill="rgba(21,122,60,0.032)" />
      <rect x="${x0}" y="${yYel.toFixed(1)}" width="${plotW}" height="${Math.max(0, yRed - yYel).toFixed(1)}" fill="rgba(180,83,9,0.038)" />
      <rect x="${x0}" y="${yRed.toFixed(1)}" width="${plotW}" height="${Math.max(0, y0 - yRed).toFixed(1)}" fill="rgba(200,30,30,0.038)" />
      <line x1="${x0}" y1="${yRed.toFixed(1)}" x2="${x1}" y2="${yRed.toFixed(1)}" stroke="rgba(200,30,30,0.45)" stroke-width="1.3" stroke-dasharray="5 4" />
      <text x="${x1 - 6}" y="${floorY.toFixed(1)}" text-anchor="end" font-size="10" font-weight="700" fill="#c81e1e">${escSvg(floorTxt)}</text>
      ${capSvg}
    `;
  }

  // Iso-Margin Curves when plotting Cost vs Price (or Price vs Cost)
  let isoSvg = '';
  const isCostPricePair = (xMetric === 'cost' && yMetric === 'price') || (xMetric === 'price' && yMetric === 'cost');
  if (showIsoCurves && isCostPricePair) {
    const capBand = maxMarginCap > 0 && Math.abs(maxMarginCap - redThreshold) >= 2 && Math.abs(maxMarginCap - yellowThreshold) >= 2
      ? [{ m: maxMarginCap / 100, lbl: `${maxMarginCap}% Max Cap`, stroke: '#2744b8', dash: '5 3' }]
      : [];
    const isoBands = [
      { m: 0.30, lbl: '30% Margin', stroke: '#c81e1e', dash: '3 4' },
      { m: redThreshold / 100, lbl: `${redThreshold}% Floor`, stroke: '#c81e1e', dash: '6 3' },
      { m: yellowThreshold / 100, lbl: `${yellowThreshold}% Healthy`, stroke: '#157a3c', dash: '6 3' },
      ...capBand,
      { m: 0.55, lbl: '55% Margin', stroke: '#0891b2', dash: '3 4' },
    ];
    const curves = [];
    for (const ib of isoBands) {
      if (ib.m <= 0 || ib.m >= 0.92) continue;
      const pts = [];
      const steps = 36;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        if (xMetric === 'cost') {
          const cVal = xScale.min + t * (xScale.max - xScale.min);
          if (cVal < 0) continue;
          const pVal = cVal / (1 - ib.m);
          pts.push([xScale.map(cVal), yScale.map(pVal)]);
        } else {
          const pVal = xScale.min + t * (xScale.max - xScale.min);
          if (pVal < 0) continue;
          const cVal = pVal * (1 - ib.m);
          pts.push([xScale.map(pVal), yScale.map(cVal)]);
        }
      }
      if (pts.length >= 2) {
        const d = pts.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
        const lblPt = pts[Math.floor(pts.length * 0.72)];
        const showIsoLbl = Boolean(lblPt && lblPt[1] > y1 + 10 && lblPt[1] < y0 - 8 && lblPt[0] > x0 + 6 && lblPt[0] < x1 - 48);
        if (showIsoLbl) {
          obstacleBoxes.push({
            kind: 'isoLabel',
            x0: lblPt[0] - 2,
            y0: lblPt[1] - 15,
            x1: lblPt[0] + estimateSvgLabelWidth(ib.lbl, 9.5),
            y1: lblPt[1] - 1,
          });
        }
        curves.push(`
          <path d="${d}" fill="none" stroke="${ib.stroke}" stroke-width="1.35" stroke-dasharray="${ib.dash}" opacity="0.68" />
          ${showIsoLbl ? `<text x="${lblPt[0].toFixed(1)}" y="${(lblPt[1] - 5).toFixed(1)}" font-size="9.5" font-weight="700" fill="${ib.stroke}" opacity="0.9">${escSvg(ib.lbl)}</text>` : ''}
        `);
      }
    }
    isoSvg = `<g clip-path="url(#${clipId})">${curves.join('')}</g>`;
  }

  const xGrid = xScale.ticks.map((t) => {
    const px = xScale.map(t);
    if (px < x0 - 1 || px > x1 + 1) return '';
    const isZero = Math.abs(t) < 1e-8 && !xScale.isLog;
    return `
      <line x1="${px.toFixed(1)}" y1="${y1}" x2="${px.toFixed(1)}" y2="${y0}" stroke="${isZero ? 'rgba(15,23,42,0.22)' : 'rgba(15,23,42,0.07)'}" stroke-width="${isZero ? '1.3' : '1'}" />
      <text x="${px.toFixed(1)}" y="${y0 + 17}" text-anchor="middle" class="pg-axis-tick">${escSvg(fmtMetricVal(t, xMeta.fmt))}</text>
    `;
  }).join('');

  const yGrid = yScale.ticks.map((t) => {
    const py = yScale.map(t);
    if (py < y1 - 1 || py > y0 + 1) return '';
    const isZero = Math.abs(t) < 1e-8;
    return `
      <line x1="${x0}" y1="${py.toFixed(1)}" x2="${x1}" y2="${py.toFixed(1)}" stroke="${isZero ? 'rgba(15,23,42,0.24)' : 'rgba(15,23,42,0.07)'}" stroke-width="${isZero ? '1.3' : '1'}" />
      <text x="${x0 - 8}" y="${(py + 3.5).toFixed(1)}" text-anchor="end" class="pg-axis-tick">${escSvg(fmtMetricVal(t, yMeta.fmt))}</text>
    `;
  }).join('');

  const hasFilter = matchedIds instanceof Set && matchedIds.size < allSkus.length;
  const pointPositions = [];
  const sortedForDraw = allSkus
    .slice()
    .sort((a, b) => getExploreMetricValue(b, sizeMetric, false) - getExploreMetricValue(a, sizeMetric, false));

  const vectorsSvg = [];
  const bubblesSvg = [];
  const labelsSvg = [];
  const placedLabels = [];
  let clampedCount = 0;

  for (const s of sortedForDraw) {
    const xv = getExploreMetricValue(s, xMetric, false);
    const yv = getExploreMetricValue(s, yMetric, false);
    if (!Number.isFinite(xv) || !Number.isFinite(yv)) continue;
    const isClampedPoint = (xFloorClamp != null && xv < xScale.min) || (yFloorClamp != null && yv < yScale.min);
    if (isClampedPoint) clampedCount++;
    const cx = Math.max(x0 + 4, Math.min(x1 - 4, xScale.map(xv)));
    const cy = Math.max(y1 + 4, Math.min(y0 - 5, yScale.map(yv)));
    const r = radiusFor(getExploreMetricValue(s, sizeMetric, false));
    const isMatched = !hasFilter || matchedIds.has(s.fgId);
    const isSelected = selectedFgId === s.fgId;
    const fill = resolveBubbleColor(s, colorBy);

    pointPositions.push({ fgId: s.fgId, cx, cy, r, sku: s, yv, isClamped: isClampedPoint, isMatched, isSelected });

    if (showGhostVectors && s.isSimulated && isMatched) {
      const bxv = getExploreMetricValue(s, xMetric, true);
      const byv = getExploreMetricValue(s, yMetric, true);
      if (Number.isFinite(bxv) && Number.isFinite(byv)) {
        const bcx = Math.max(x0 + 4, Math.min(x1 - 4, xScale.map(bxv)));
        const bcy = Math.max(y1 + 4, Math.min(y0 - 5, yScale.map(byv)));
        if (Math.hypot(cx - bcx, cy - bcy) > 3.5) {
          vectorsSvg.push(`
            <circle cx="${bcx.toFixed(1)}" cy="${bcy.toFixed(1)}" r="${Math.max(3.5, r * 0.72).toFixed(1)}" fill="rgba(148,163,184,0.18)" stroke="#64748b" stroke-width="1.1" stroke-dasharray="2.5 2" />
            <line x1="${bcx.toFixed(1)}" y1="${bcy.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${fill}" stroke-width="1.6" stroke-dasharray="3 2" marker-end="url(#exArrowHead)" opacity="0.82" />
          `);
        }
      }
    }

    const op = isSelected ? 0.96 : (isMatched ? 0.80 : 0.13);
    const stroke = isSelected ? '#0f172a' : (isClampedPoint && isMatched ? '#7f1d1d' : (isMatched ? '#ffffff' : '#94a3b8'));
    const sw = isSelected ? 2.6 : ((s.isSimulated || isClampedPoint) && isMatched ? 1.9 : 1.25);

    bubblesSvg.push(`
      <circle
        class="pg-bubble ${isMatched ? 'matched' : 'ghosted'} ${isSelected ? 'selected' : ''}"
        data-ex-fg="${s.fgId}"
        cx="${cx.toFixed(1)}"
        cy="${cy.toFixed(1)}"
        r="${r.toFixed(1)}"
        fill="${isMatched ? fill : '#cbd5e1'}"
        fill-opacity="${op}"
        stroke="${stroke}"
        stroke-width="${sw}"
        ${isClampedPoint ? 'stroke-dasharray="3 2"' : ''}
      />
    `);
  }

  // Collision-avoiding label placement
  if (showLabels) {
    const rectsOverlap = (a, b, padX = 0, padY = 0) =>
      a.x0 - padX < b.x1 && a.x1 + padX > b.x0 && a.y0 - padY < b.y1 && a.y1 + padY > b.y0;

    const circleHitsRect = (cx, cy, cr, rect) => {
      if (!(cr > 0)) return false;
      const nx = Math.max(rect.x0, Math.min(cx, rect.x1));
      const ny = Math.max(rect.y0, Math.min(cy, rect.y1));
      const dx = cx - nx;
      const dy = cy - ny;
      return dx * dx + dy * dy < cr * cr;
    };

    const matchedPts = pointPositions.filter((p) => p.isMatched);
    const labelCandidates = matchedPts.slice().sort((a, b) => {
      if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
      if (a.sku.isSimulated !== b.sku.isSimulated) return a.sku.isSimulated ? -1 : 1;
      return b.r - a.r || (b.sku.simRevenue || 0) - (a.sku.simRevenue || 0);
    });

    const buildCandidateSlots = (pt, lblW, fontSize) => {
      const halfW = lblW / 2;
      const clampCenterTx = (rawX) => {
        const clamped = Math.max(x0 + 5 + halfW, Math.min(x1 - 5 - halfW, rawX));
        return Math.abs(clamped - rawX) <= pt.r + 22 ? clamped : rawX;
      };
      const makeBox = (tx, ty, anchor) => {
        const bx0 = anchor === 'start' ? tx - 1.5 : anchor === 'end' ? tx - lblW + 1.5 : tx - halfW;
        return { tx, ty, anchor, x0: bx0, y0: ty - fontSize - 2, x1: bx0 + lblW, y1: ty + 3.5 };
      };
      const txAbove = clampCenterTx(pt.cx);
      const baseSlots = [
        makeBox(txAbove, pt.cy - pt.r - 5, 'middle'),
        makeBox(txAbove, pt.cy + pt.r + fontSize + 3.5, 'middle'),
        makeBox(pt.cx + pt.r + 6, pt.cy + 3.5, 'start'),
        makeBox(pt.cx - pt.r - 6, pt.cy + 3.5, 'end'),
      ];
      if (pt.isSelected) {
        baseSlots.push(
          makeBox(Math.max(x0 + 6, pt.cx - pt.r), pt.cy + pt.r + fontSize + 4, 'start'),
          makeBox(Math.min(x1 - 6, pt.cx + pt.r), pt.cy + pt.r + fontSize + 4, 'end'),
          makeBox(Math.max(x0 + 6, pt.cx - pt.r), pt.cy - pt.r - 5, 'start'),
          makeBox(Math.min(x1 - 6, pt.cx + pt.r), pt.cy - pt.r - 5, 'end')
        );
      }
      return baseSlots;
    };

    for (const pt of labelCandidates) {
      if (!pt.isSelected && !(pt.r >= 11.8 || placedLabels.length < 18)) continue;
      const fontSize = pt.isSelected ? 11 : 10;
      const rawTxt = pt.isClamped
        ? `${truncLabel(pt.sku.name, 14)} (${fmtMetricVal(pt.yv, yMeta.fmt)})`
        : truncLabel(pt.sku.name, 19);
      const lblW = estimateSvgLabelWidth(rawTxt, fontSize);
      const slots = buildCandidateSlots(pt, lblW, fontSize);

      const pickSlot = (checkNeighborBubbles, allowGuideLineCross = false) => {
        for (const slot of slots) {
          if (slot.x0 < x0 + 4 || slot.x1 > x1 - 4 || slot.y0 < y1 + 3 || slot.y1 > y0 - 3) continue;
          if (obstacleBoxes.some((ob) => (!allowGuideLineCross || !ob.isGuideLine) && rectsOverlap(slot, ob, 2, 1.5))) continue;
          if (placedLabels.some((pl) => rectsOverlap(slot, pl, 4, 2.5))) continue;
          if (checkNeighborBubbles) {
            const bubbleRect = { x0: slot.x0 + 1, y0: slot.y0 + 1, x1: slot.x1 - 1, y1: slot.y1 - 1 };
            const hitsBubble = matchedPts.some(
              (other) => other.fgId !== pt.fgId && circleHitsRect(other.cx, other.cy, other.r + 1.2, bubbleRect)
            );
            if (hitsBubble) continue;
          }
          return slot;
        }
        return null;
      };

      const chosen = pickSlot(true, false) || (pt.isSelected ? (pickSlot(false, false) || pickSlot(false, true)) : null);
      if (chosen) {
        placedLabels.push({ fgId: pt.fgId, text: rawTxt, ...chosen });
        labelsSvg.push(`
          <text x="${chosen.tx.toFixed(1)}" y="${chosen.ty.toFixed(1)}" text-anchor="${chosen.anchor}" class="pg-bubble-lbl ${pt.isSelected ? 'sel' : ''}" pointer-events="none">${escSvg(rawTxt)}</text>
        `);
      }
    }
  }

  const svg = `
    <svg class="pg-svg pg-cartesian-svg ex-scatter-svg" viewBox="0 0 ${width} ${height}" data-plot-box="${x0},${y1},${plotW},${plotH}" role="img" aria-label="${escSvg(xMeta.label)} vs ${escSvg(yMeta.label)} chart">
      <defs>
        <clipPath id="${clipId}">
          <rect x="${x0}" y="${y1}" width="${plotW}" height="${plotH}" />
        </clipPath>
        <marker id="exArrowHead" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
          <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#334155" />
        </marker>
      </defs>
      <rect x="${x0}" y="${y1}" width="${plotW}" height="${plotH}" fill="#ffffff" stroke="#cbd5e1" stroke-width="1" rx="4" />
      <g clip-path="url(#${clipId})">${bgZonesSvg}</g>
      ${xGrid}
      ${yGrid}
      ${isoSvg}
      <rect class="pg-brush-hit ex-brush-hit" x="${x0}" y="${y1}" width="${plotW}" height="${plotH}" fill="transparent" style="cursor:crosshair" />
      <g class="pg-vectors-layer" clip-path="url(#${clipId})" pointer-events="none">${vectorsSvg.join('')}</g>
      <g class="pg-bubbles-layer">${bubblesSvg.join('')}</g>
      <g class="pg-labels-layer" pointer-events="none">${labelsSvg.join('')}</g>
      <g class="pg-brush-overlay ex-brush-overlay" pointer-events="none"></g>
      <text x="${(x0 + plotW / 2).toFixed(1)}" y="${height - 8}" text-anchor="middle" class="pg-axis-title">${escSvg(xMeta.label)}${xScale.isLog ? ' (Log)' : ''} · Bubble Size = ${escSvg(sMeta.short)}</text>
      <text transform="translate(14, ${(y1 + plotH / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" class="pg-axis-title">${escSvg(yMeta.label)}${yScale.isLog ? ' (Log)' : ''}</text>
    </svg>
  `;

  return {
    svg,
    pointPositions,
    placedLabels,
    xScale,
    yScale,
    plotBox: { x: x0, y: y1, w: plotW, h: plotH },
    clampedCount,
  };
}

export function buildExploreTooltipHtml(s, redThreshold = 40) {
  if (!s) return '';
  const totC = Math.max(0.01, s.simCost);
  const pIng = ((s.simComponents.ingredients / totC) * 100).toFixed(1);
  const pPkg = ((s.simComponents.packaging / totC) * 100).toFixed(1);
  const pLb = ((s.simComponents.laborBakery / totC) * 100).toFixed(1);
  const pLp = ((s.simComponents.laborPackaging / totC) * 100).toFixed(1);
  const profDeltaStr = Math.abs(s.profitDelta) >= 1 ? ` (${s.profitDelta > 0 ? '+' : ''}${fmtMetricVal(s.profitDelta, 'usd0')})` : '';
  return `
    <div class="pg-tip-title">${escSvg(s.name)}${s.sku ? ` <span style="opacity:0.65;font-weight:600">(${escSvg(s.sku)})</span>` : ''}</div>
    <div style="opacity:0.82;font-size:10.5px">${escSvg(s.topAccountName)} · Class <strong>${escSvg(s.abcClass)}</strong>${s.tierCount >= 2 ? ` · ${s.tierCount} accts${s.hasPriceGap ? ` (Δ ${s.tierSpreadPts.toFixed(1)} pt)` : ''}` : ''}${s.isSimulated ? ' · <span style="color:#60a5fa;font-weight:800">PLANNED</span>' : ''}</div>
    <div class="pg-tip-grid">
      <span>Price / BOM Cost:</span><strong>$${s.simPrice.toFixed(2)}${Math.abs(s.priceDelta) >= 0.01 ? ` (${s.priceDelta > 0 ? '+' : ''}$${s.priceDelta.toFixed(2)})` : ''} / $${s.simCost.toFixed(2)}</strong>
      <span>Real Margin:</span><strong style="color:${s.simMargin < redThreshold ? '#fca5a5' : '#86efac'}">${s.simMargin.toFixed(1)}%${Math.abs(s.marginDeltaPts) >= 0.1 ? ` (${s.marginDeltaPts > 0 ? '+' : ''}${s.marginDeltaPts.toFixed(1)} pt)` : ''}</strong>
      <span>Cases / Revenue:</span><strong>${fmtMetricVal(s.simCases, 'qty')} cs · ${fmtMetricVal(s.simRevenue, 'usd0')}</strong>
      <span>Gross Profit:</span><strong>${fmtMetricVal(s.simProfit, 'usd0')}${escSvg(profDeltaStr)}</strong>
      <span>Labor / Profit·Hr:</span><strong>${fmtMetricVal(s.simLaborHours, 'hrs1')} · ${s.simProfitPerHr != null ? `$${Math.round(s.simProfitPerHr)}/hr` : '—'}</strong>
      <span>Top BOM Input:</span><strong>${escSvg(truncLabel(s.topLeafName, 22))}</strong>
    </div>
    <div class="pg-tip-mix">
      <span style="width:${pIng}%;background:#3b82f6"></span>
      <span style="width:${pPkg}%;background:#8b5cf6"></span>
      <span style="width:${pLb}%;background:#f59e0b"></span>
      <span style="width:${pLp}%;background:#ef4444"></span>
    </div>
    <div style="margin-top:5px;font-size:10px;color:#94a3b8">Click bubble to edit price, margin &amp; sensitivity inline</div>
  `;
}

/**
 * 2x HiDPI PNG Exporter for the Explore Studio SVG chart.
 */
export async function exportExploreSvgToPng(svgEl, title = 'Explore Studio — Forecasting & Planning') {
  if (!svgEl) return;
  const vb = (svgEl.getAttribute('viewBox') || '0 0 1120 415').trim().split(/[\s,]+/).map(Number);
  const w = vb[2] || 1120;
  const h = vb[3] || 415;
  const headerH = 42;
  const scale = 2;

  const clone = svgEl.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(w));
  clone.setAttribute('height', String(h));
  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleEl.textContent = `
    text { font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif; }
    .pg-axis-tick { font-size: 10.5px; font-weight: 600; fill: #4b5563; }
    .pg-axis-title { font-size: 11px; font-weight: 700; fill: #334155; }
    .pg-bubble-lbl { font-size: 10px; font-weight: 700; fill: #0f172a; paint-order: stroke; stroke: rgba(255,255,255,0.94); stroke-width: 3px; stroke-linejoin: round; }
    .pg-bubble-lbl.sel { font-size: 11px; font-weight: 800; }
  `;
  clone.insertBefore(styleEl, clone.firstChild);

  const xml = new XMLSerializer().serializeToString(clone);
  const url = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = reject;
    img.src = url;
  });

  const canvas = document.createElement('canvas');
  canvas.width = w * scale;
  canvas.height = (h + headerH) * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h + headerH);
  ctx.fillStyle = '#0f172a';
  ctx.font = '800 14px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.fillText(title, 18, 25);
  ctx.drawImage(img, 0, headerH, w, h);

  const a = document.createElement('a');
  a.download = `calculator-explore-${new Date().toISOString().slice(0, 10)}.png`;
  a.href = canvas.toDataURL('image/png');
  a.click();
}
