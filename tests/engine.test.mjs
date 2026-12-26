import assert from 'node:assert/strict';
import {
  normalizeCatalog,
  mergeQuickRefresh,
  syncAccountsFromWherefourTiers,
  computeModel,
  buildBomTree,
  buildPushPlan,
  resolveFgForAccount,
  priceForMargin,
  minPriceForMargin,
  minPriceForProfitPerHr,
  marginPct,
  DEFAULT_FORECAST_ASSUMPTIONS,
  mergeSalesOrders,
  parseWherefourOrdersCsv,
  computeProfitsModel,
  buildAccountCatalogFromSales,
  computeProductSandbox,
  projectElasticityVolume,
  computeOptimalPriceForItem,
  computeForecastPlan,
  generatePricePlaybook,
  doesPlanRowMatchAccount,
  applyCustomPlanningRule,
  previewCustomPlanningRule,
  applyCustomRulesStack,
  optimizeLaborVsProfit,
  findMaxWorkCutKeepingProfit,
  optimizeProfitAggressiveness,
  optimizeMenuPruning,
  optimizeFairLeveling,
  optimizeMarginFloorDial,
  solveStrategyDial,
  solveGoalSeekPlan,
  computeLaborProfitFrontier,
  computeMultiAccountDispersion,
  selectDispersionRows,
  buildMultiAccountFixDeltas,
  LABOR_BAKERY_ID,
  LABOR_PACKAGING_ID,
  KNOWN_502_ITEM_ID,
} from '../engine.js';
import {
  buildMultiAccountDispersionSvg,
  buildMiniDispersionBarSvg,
  buildPriceFixChecklistText,
} from '../dispersion-chart.js';
import {
  buildExploreSkus,
  summarizeExploreCohort,
  buildExploreScatterSvg,
  buildExploreTooltipHtml,
} from '../explore-studio.js';

// Clean synthetic 3-level BOM fixture (no proprietary bakery recipes or pricing)
const syntheticRaw = {
  generated_at: '2026-12-20T12:00:00Z',
  tenant_url: 'https://example.wherefour.com',
  inventory_items: [
    { id: 100, name: 'Flour', sku: 'RM-1', category_name: 'dry goods', property: 'raw_material', retired: false, unit_of_use: 'pound', standard_cost: 0.5, standard_cost_raw: '0.5', base_price: 0 },
    { id: 101, name: 'Butter', sku: 'RM-2', category_name: 'cooler/freezer', property: 'raw_material', retired: false, unit_of_use: 'pound', standard_cost: 2.5, standard_cost_raw: '2.5', base_price: 0 },
    { id: 102, name: 'Case Box', sku: 'PKG-1', category_name: 'Packaging', property: 'raw_material', retired: false, unit_of_use: 'each', standard_cost: 1.5, standard_cost_raw: '1.5', base_price: 0 },
    { id: LABOR_BAKERY_ID, name: 'Labor-Bakery', sku: '', category_name: 'Labor-Bakery', property: 'overhead', retired: false, unit_of_use: 'hour', standard_cost: 24.0, standard_cost_raw: '24.0', base_price: 0 },
    { id: LABOR_PACKAGING_ID, name: 'Labor-Packaging', sku: '', category_name: 'Labor-Packaging', property: 'overhead', retired: false, unit_of_use: 'hour', standard_cost: 20.0, standard_cost_raw: '20.0', base_price: 0 },
    // Stale WIP (stored $1.50, true BOM = (10*0.5 + 4*2.5 + 0.5*24) / 10 = $2.70)
    { id: 200, name: 'Dough Base (WIP)', sku: 'WIP-1', category_name: 'WIP', property: 'work_in_progress', retired: false, unit_of_use: 'pound', standard_cost: 1.5, standard_cost_raw: '1.5', base_price: 0 },
    // HTTP-502 WIP (must never enter push plan)
    { id: KNOWN_502_ITEM_ID, name: 'Broken Edit WIP', sku: 'WIP-502', category_name: 'WIP', property: 'work_in_progress', retired: false, unit_of_use: 'pound', standard_cost: 2.0, standard_cost_raw: '2.0', base_price: 0, source: 'detail_page_fallback_edit_502' },
    // FG depth 2 (pulls 20 lb WIP + 10 boxes + 1 hr Pkg labor / yield 10 cases => cascaded = (20*2.70 + 10*1.5 + 20) / 10 = $8.90)
    { id: 300, name: 'Sample Pastry Case', sku: 'FG-100', category_name: 'Finished Goods', property: 'finished_good', retired: false, unit_of_use: 'case', standard_cost: 6.5, standard_cost_raw: '6.5', base_price: 20.0, base_price_raw: '20.0' },
  ],
  boms_detail: [
    {
      bom_id: 901,
      bom_version_id: 1,
      bom_name: 'Dough Base (WIP)',
      result_inventory_id: 200,
      result_yield_expected: 10,
      result_uom: 'pounds',
      override_standard_cost: null,
      ui_unit_standard_cost: 2.7,
      ui_batch_standard_cost: 27.0,
      pulls: [
        { inventory_id: 100, count: 10, uom: 'pounds', property_badge: 'RM' },
        { inventory_id: 101, count: 4, uom: 'pounds', property_badge: 'RM' },
        { inventory_id: LABOR_BAKERY_ID, count: 0.5, uom: 'hours', property_badge: 'OH' },
      ],
    },
    {
      bom_id: 902,
      bom_version_id: 2,
      bom_name: 'Sample Pastry Case',
      result_inventory_id: 300,
      result_yield_expected: 10,
      result_uom: 'cases',
      override_standard_cost: null,
      ui_unit_standard_cost: 6.5, // 1-level with stale WIP $1.50 => (30+15+20)/10 = $6.50
      ui_batch_standard_cost: 65.0,
      pulls: [
        { inventory_id: 200, count: 20, uom: 'pounds', property_badge: 'WIP' },
        { inventory_id: 102, count: 10, uom: 'each', property_badge: 'RM' },
        { inventory_id: LABOR_PACKAGING_ID, count: 1, uom: 'hours', property_badge: 'OH' },
      ],
    },
  ],
  fg_wip_details: {
    300: { on_hand_qty: 12, on_hand_uom: 'cases', total_on_hand_cost: 108.0, weighted_avg_cost: 9.0, recent_stock_lots: [] },
  },
  price_tiers: [],
};

const catalog = normalizeCatalog(syntheticRaw);
const accountPrices = { 300: { sysco: 22.0 } };
const model = computeModel(catalog, { accountPrices });

assert.equal(model.cycleIds.length, 0);
const wip = model.wipRows.find((w) => w.id === 200);
assert.equal(wip.bucket, 'UPDATE_WIP_CLEAN');
assert.ok(Math.abs(wip.cascadedUnit - 2.7) < 1e-6);

const fg = model.fgRows.find((f) => f.id === 300);
assert.equal(fg.bucket, 'UPDATE_FG_CLEAN');
assert.ok(Math.abs(fg.wf1LvlUnit - 6.5) < 1e-6);
assert.ok(Math.abs(fg.cascadedUnit - 8.9) < 1e-6);
assert.ok(Math.abs(fg.components.ingredients - 3.0) < 1e-6);
assert.ok(Math.abs(fg.components.packaging - 1.5) < 1e-6);
assert.ok(Math.abs(fg.components.laborBakery - 2.4) < 1e-6);
assert.ok(Math.abs(fg.components.laborPackaging - 2.0) < 1e-6);

// Multi-account individual margins (identical $8.90 std cost, different prices)
const usf = resolveFgForAccount(fg, 'usf');
const sysco = resolveFgForAccount(fg, 'sysco');
const pfg = resolveFgForAccount(fg, 'pfg'); // fallback to US Foods
assert.equal(usf.price, 20.0);
assert.equal(sysco.price, 22.0);
assert.equal(sysco.isCustom, true);
assert.equal(pfg.price, 20.0);
assert.equal(pfg.isFallback, true);
assert.ok(Math.abs(usf.margin - 55.5) < 0.01);
assert.ok(Math.abs(sysco.margin - ((22 - 8.9) / 22) * 100) < 0.01);

// What-If Labor shock (+$2/hr Bakery labor -> +0.1 hr/case * $2 = +$0.20/case)
const wiModel = computeModel(catalog, { accountPrices, whatIfCosts: { [LABOR_BAKERY_ID]: 26.0 } });
const wiFg = wiModel.fgRows.find((f) => f.id === 300);
assert.ok(Math.abs(wiFg.whatIfUnit - 9.1) < 1e-6);

// BOM Tree depth-2 expansion
const tree = buildBomTree(catalog, model, 300);
assert.equal(tree.children.length, 3);
assert.equal(tree.children.find((c) => c.id === 200).children.length, 3);

// Push Plan topological order & HTTP-502 guard
const plan = buildPushPlan(catalog, model, {
  [KNOWN_502_ITEM_ID]: { stdCost: 1.5 },
  200: { stdCost: 2.7 },
  300: { stdCost: 8.9, basePrice: 21.5 },
});
assert.equal(plan.phase1WipStd.length, 1);
assert.equal(plan.phase2FgStd.length, 1);
assert.equal(plan.allSteps.find((s) => s.id === KNOWN_502_ITEM_ID), undefined);
assert.equal(priceForMargin(8.9, 50), 17.8);

// v2 Tests: mergeQuickRefresh + item-name tier fallback + syncAccountsFromWherefourTiers + ignoredIds
const quickMerged = mergeQuickRefresh(catalog, {
  generated_at: '2026-12-20T15:00:00Z',
  inventory_items: [
    { id: 300, name: 'Sample Pastry Case', sku: 'FG-100', category_name: 'Finished Goods', property: 'finished_good', retired: false, unit_of_use: 'case', standard_cost: 8.9, standard_cost_raw: '8.90', base_price: 20.0, base_price_raw: '20.00' },
  ],
  price_tiers: [
    {
      id: 9901,
      name: 'Alpha Wholesale Pricing',
      active: true,
      items: [
        // Missing inventory_id, resolved by item_name!
        { inventory_id: null, item_name: 'Sample Pastry Case', action: 'add', flat_amount: 3.5, percentage: 0, adjustment_text: 'Add $3.50' },
      ],
    },
    {
      id: 9902,
      name: 'Beta Bistro Pricing',
      active: true,
      items: [
        { inventory_id: 300, item_name: 'Sample Pastry Case', action: 'subtract', flat_amount: 1.5, percentage: 0, adjustment_text: 'Subtract $1.50' },
      ],
    },
  ],
  customers: [
    { id: 5001, name: 'Alpha Wholesale', price_tier_names: ['Alpha Wholesale Pricing'] },
    { id: 5002, name: 'Beta Bistro', price_tier_names: ['Beta Bistro Pricing'] },
  ],
});
assert.equal(quickMerged.items[300].stdCost, 8.9);
assert.ok(quickMerged.boms[902], 'Quick refresh must preserve existing BOMs');
assert.equal(quickMerged.priceTiers[0].overrides[0].invId, 300);

const synced = syncAccountsFromWherefourTiers(
  quickMerged,
  [
    { id: 'usf', name: 'Default Account', shortName: 'DEF', isDefault: true, color: '#1d4ed8', wfTierId: 31680 },
    { id: 'aw', name: 'AW / Legacy', shortName: 'AW', isDefault: false, color: '#ea580c', wfTierId: null },
    { id: 'edit', name: 'edit', shortName: 'edit', isDefault: false, color: '#4f46e5', wfTierId: null },
  ],
  { 300: { aw: 99.99, edit: 12.34 } }, // stale override & bogus 'edit' account must be purged!
  { aw: [300], edit: [300] },
  [
    // Incremental customer order from a brand-new customer buying FG 300 at Base Price!
    { order_id: 900001, customer_id: 7777, customer_name: 'Gamma Cafe', item_ids: [300, 100] },
    // US Foods order should be skipped (already default account)
    { order_id: 900002, customer_id: 1747880, customer_name: 'US Foods', item_ids: [300] },
  ]
);
assert.equal(synced.accounts.find((a) => a.id === 'edit'), undefined, 'Bogus edit account must be purged');
assert.equal(synced.accountPrices[300].edit, undefined);
assert.equal(synced.accountCatalogs.edit, undefined);
const awAcc = synced.accounts.find((a) => a.id === 'aw');
assert.equal(awAcc.wfTierId, 9901, 'Initials AW should match Alpha Wholesale');
assert.equal(synced.accountPrices[300].aw, 23.5, 'Stale price $99.99 should be replaced by live tier $23.50');
const betaAcc = synced.accounts.find((a) => a.wfTierId === 9902);
assert.ok(betaAcc, 'New active tier should auto-create account');
assert.equal(synced.accountPrices[300][betaAcc.id], 18.5);
assert.ok(synced.accountCatalogs[betaAcc.id].includes(300));
const gammaAcc = synced.accounts.find((a) => a.wfCustomerId === 7777);
assert.ok(gammaAcc, 'Incremental order should auto-create new customer account');
assert.deepEqual(synced.accountCatalogs[gammaAcc.id], [300], 'Only active FG items should be added to customer catalog');
assert.equal(synced.accounts.filter((a) => a.name === 'US Foods').length, 0, 'Default US Foods must not be duplicated');

// Ignored IDs excluded from KPIs
const ignModel = computeModel(quickMerged, {
  accounts: synced.accounts,
  accountPrices: synced.accountPrices,
  accountCatalogs: synced.accountCatalogs,
  ignoredIds: [300],
});
assert.equal(ignModel.kpis.totalFgs, 0);
assert.equal(ignModel.kpis.ignoredCount, 1);
assert.equal(ignModel.fgRows[0].isIgnored, true);

// v5 Tests: Sales Orders merge, CSV import, Real Blended Margin vs Catalog Avg,
// Open/Pending toggle, Admin-only View-Mode privacy, Margin Drag, & What-If Profit impact
const twoItemRaw = structuredClone(syntheticRaw);
// Add a second high-volume low-margin FG #301: pulls 10 lb WIP ($27) + 10 boxes ($15) / yield 10 = $4.20 cost, $5.00 base price (16% margin)
twoItemRaw.inventory_items.push({
  id: 301,
  name: 'High-Volume Roll Case',
  sku: 'FG-101',
  category_name: 'Finished Goods',
  property: 'finished_good',
  retired: false,
  unit_of_use: 'case',
  standard_cost: 4.2,
  standard_cost_raw: '4.20',
  base_price: 5.0,
  base_price_raw: '5.00',
});
twoItemRaw.boms_detail.push({
  bom_id: 903,
  bom_version_id: 3,
  bom_name: 'High-Volume Roll Case',
  result_inventory_id: 301,
  result_yield_expected: 10,
  result_uom: 'cases',
  override_standard_cost: null,
  ui_unit_standard_cost: 4.2,
  ui_batch_standard_cost: 42.0,
  pulls: [
    { inventory_id: 200, count: 10, uom: 'pounds', property_badge: 'WIP' },
    { inventory_id: 102, count: 10, uom: 'each', property_badge: 'RM' },
  ],
});

const profitCatalog = normalizeCatalog(twoItemRaw);
const profitModel = computeModel(profitCatalog, { accountPrices: { 300: { sysco: 22.0 } } });
// Unweighted catalog avg across 300 (55.5%) and 301 (16.0%) = 35.75%
assert.ok(Math.abs(profitModel.kpis.avgMargin - 35.75) < 0.1);

const mergedOrders = mergeSalesOrders(
  [
    // Previously pending order #1001 that will be updated to complete
    { id: 1001, no: 'SO1001', dt: '2026-12-01', st: 'pending', cid: 1747880, cn: 'US Foods', lines: [{ i: 301, q: 100, p: 5.0 }] },
    // Previously open order #1002 that will be canceled
    { id: 1002, no: 'SO1002', dt: '2026-12-02', st: 'open', cid: 1747880, cn: 'US Foods', lines: [{ i: 300, q: 10, p: 20.0 }] },
  ],
  [
    // #1001 became complete
    { id: 1001, no: 'SO1001', dt: '2026-12-01', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 301, q: 100, p: 5.0 }] },
    // #1002 was canceled -> must be deleted
    { id: 1002, no: 'SO1002', dt: '2026-12-02', st: 'canceled', cid: 1747880, cn: 'US Foods', lines: [] },
    // #1003 complete Sysco order for 5 cases of #300 at $22
    { id: 1003, no: 'SO1003', dt: '2026-11-15', st: 'complete', cid: 888, cn: 'Sysco', lines: [{ i: 300, q: 5, p: 22.0 }] },
    // #1004 still pending US Foods order for 50 cases of #300 at $20
    { id: 1004, no: 'SO1004', dt: '2026-12-20', st: 'pending', cid: 1747880, cn: 'US Foods', lines: [{ i: 300, q: 50, p: 20.0 }] },
  ]
);
assert.equal(mergedOrders.length, 3, 'Canceled order must be dropped on merge');
assert.equal(mergedOrders.find((o) => o.id === 1001).st, 'complete');

// Complete-only default: #1001 (100 * $5 = $500 rev, $420 cogs, $80 profit) + #1003 (5 * $22 = $110 rev, $44.50 cogs, $65.50 profit)
// Total rev = $610, Total profit = $145.50 => Real Blended Margin = 23.85% (way lower than 35.75% catalog avg!)
const pComplete = computeProfitsModel(profitCatalog, profitModel, mergedOrders, {
  period: '12m',
  includeOpen: false,
  nowDate: '2026-12-21T12:00:00Z',
});
assert.equal(pComplete.orderCount, 2);
assert.equal(pComplete.openOrderCountInWindow, 1);
assert.ok(Math.abs(pComplete.totalRevenue - 610) < 1e-6);
assert.ok(Math.abs(pComplete.totalProfit - 145.5) < 1e-6);
assert.ok(Math.abs(pComplete.blendedMargin - (145.5 / 610) * 100) < 0.01);
assert.equal(pComplete.monthlySeries.length, 2);
// Item 301 drags blended margin DOWN (without 301, margin would be 59.55%, so drag is ~ -35.7 pts!)
const row301 = pComplete.productById.get(301);
assert.ok(row301.marginDragPts < -30, 'High-volume low-margin item must show negative margin drag');

// Toggle Include Open/Pending -> adds #1004 (+$1000 rev, +$555 profit)
const pWithOpen = computeProfitsModel(profitCatalog, profitModel, mergedOrders, {
  period: '12m',
  includeOpen: true,
  nowDate: '2026-12-21T12:00:00Z',
});
assert.equal(pWithOpen.orderCount, 3);
assert.ok(Math.abs(pWithOpen.totalRevenue - 1610) < 1e-6);

// View-Mode Privacy: hiding 'sysco' excludes #1003 completely!
const pHiddenSysco = computeProfitsModel(profitCatalog, profitModel, mergedOrders, {
  period: '12m',
  includeOpen: false,
  hiddenAccountIds: ['sysco'],
  nowDate: '2026-12-21T12:00:00Z',
});
assert.equal(pHiddenSysco.orderCount, 1);
assert.ok(Math.abs(pHiddenSysco.totalRevenue - 500) < 1e-6);
assert.equal(pHiddenSysco.customerRows.find((c) => c.accountId === 'sysco'), undefined);

// Live What-If Integration: +$2/hr Bakery Labor raises #300 by $0.20/cs and #301 by $0.10/cs
// Across 100 cases of #301 (-$10) + 5 cases of #300 (-$1) = -$11.00 total profit delta!
const wiProfitModel = computeModel(profitCatalog, {
  accountPrices: { 300: { sysco: 22.0 } },
  whatIfCosts: { [LABOR_BAKERY_ID]: 26.0 },
});
const pWhatIf = computeProfitsModel(profitCatalog, wiProfitModel, mergedOrders, {
  period: '12m',
  includeOpen: false,
  nowDate: '2026-12-21T12:00:00Z',
});
assert.ok(Math.abs(pWhatIf.whatIfProfitDelta - -11.0) < 1e-6, `Expected -$11.00 What-If profit delta, got ${pWhatIf.whatIfProfitDelta}`);

// High-Impact Levers: Combined Price Lever (+$1/cs on 100 cases of #301 = +$100) + Cost Lever (-$11) = +$89.00 net profit!
const pCombined = computeProfitsModel(profitCatalog, wiProfitModel, mergedOrders, {
  period: '12m',
  includeOpen: false,
  whatIfPriceDeltas: { 301: 1.0 },
  nowDate: '2026-12-21T12:00:00Z',
});
assert.equal(pCombined.hasPriceWhatIf, true);
assert.equal(pCombined.hasAnyWhatIf, true);
assert.ok(Math.abs(pCombined.whatIfRevenueDelta - 100.0) < 1e-6);
assert.ok(Math.abs(pCombined.whatIfProfitDelta - 89.0) < 1e-6, `Expected +$89 combined delta, got ${pCombined.whatIfProfitDelta}`);
assert.equal(pCombined.topPriceLevers[0].fgId, 301, 'Under-30% high-volume item must rank #1 price lever');
assert.ok(pCombined.topInputLevers.length > 0, 'Must rank top raw material spend levers');
assert.ok(pCombined.laborLevers.length > 0, 'Must expose real-volume labor spend levers');
// #301 uses 1 lb WIP/cs (= 0.4 lb Butter/cs) * 100 cs + #300 uses 2 lb WIP/cs (= 0.8 lb Butter/cs) * 5 cs = 44 lb Butter @ $2.50 = $110 real Butter spend!
const butterLever = pCombined.topInputLevers.find((x) => x.id === 101);
assert.ok(butterLever && Math.abs(butterLever.baseSpend - 110) < 1e-6, `Expected $110 real Butter spend, got ${butterLever?.baseSpend}`);

// Unsold active FGs must also appear in topPriceLevers (sorted after sold items) so every FG is scrollable & tweakable
const pOnly301Sold = computeProfitsModel(profitCatalog, profitModel, [mergedOrders[0]], {
  period: '12m',
  includeOpen: false,
  whatIfPriceDeltas: { 300: 2.0 },
  nowDate: '2026-12-21T12:00:00Z',
});
assert.equal(pOnly301Sold.topPriceLevers.length, 2, 'Both sold and unsold active FGs must populate Pricing Levers');
assert.equal(pOnly301Sold.topPriceLevers[1].fgId, 300);
assert.equal(pOnly301Sold.topPriceLevers[1].casesSold, 0);
assert.equal(pOnly301Sold.priceLeverById.get(300).avgBilledPrice, 22.0, 'Price lever simulation should update unsold FG preview price');

// Tiny 1-case negative-profit special order must NOT outrank a high-volume low-margin drag in topMarginDrags
const tinyLossOrders = [
  ...mergedOrders,
  { id: 1099, no: 'SO1099', dt: '2026-12-19', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 300, q: 1, p: 8.0 }] },
];
const pDragRank = computeProfitsModel(profitCatalog, profitModel, tinyLossOrders, {
  period: '12m',
  includeOpen: false,
  nowDate: '2026-12-21T12:00:00Z',
});
assert.equal(pDragRank.topMarginDrags[0].fgId, 301, 'High-volume margin drag must rank #1 over tiny low-volume loss');

// Product Drawer Sandbox Tests: price bump + cheaper box + higher batch yield + faster pkg labor + breakeven volume
// FG #300 baseline: basePrice=$20.00, cost=$8.90 (ingredients $3.00, pkg $1.50, bakery $2.40 [0.10h/cs], pkgLabor $2.00 [0.10h/cs]), yield=10
const sb1 = computeProductSandbox(
  profitCatalog,
  profitModel,
  300,
  {
    priceDelta: 2.0,
    batchYield: 12,
    pkgHrsBatch: 0.5,
    lineOverrides: { '102': { unitCost: 1.0 } },
    simCases: 500,
  },
  { casesSold: 200, avgBilledPrice: 20.0, revenue: 4000, profit: 2220 }
);
assert.equal(sb1.isDirty, true);
assert.ok(Math.abs(sb1.simComponents.packaging - 1.0) < 1e-6, 'Packaging must stay $1.00/cs despite yield increase');
assert.ok(Math.abs(sb1.simComponents.ingredients - 2.5) < 1e-6, 'Ingredients must scale by 10/12 ($3.00 -> $2.50)');
assert.ok(Math.abs(sb1.simComponents.laborBakery - 2.0) < 1e-6, 'Bakery labor must scale by 10/12 ($2.40 -> $2.00)');
assert.ok(Math.abs(sb1.simComponents.laborPackaging - (1.0 * 10) / 12) < 1e-6, 'Pkg labor halved then scaled by 10/12');
assert.equal(sb1.simPrimaryPrice, 22.0);
assert.ok(sb1.breakevenVolPct < 0, 'Higher profit/case should allow negative break-even volume drop');
assert.equal(sb1.simCases, 500);
assert.ok(sb1.simPeriodProfit > sb1.basePeriodProfit);

// Global Auto-Sync Test: leaf cost + price delta + product batchYield propagate globally into computeModel,
// computeProfitsModel, and back into computeProductSandbox with ZERO double-counting
const globalSimModel = computeModel(profitCatalog, {
  whatIfCosts: { 102: 1.0 }, // Box $1.50 -> $1.00 globally
  whatIfPriceDeltas: { 300: 2.0 }, // FG #300 +$2/cs globally
  whatIfProductSims: { 300: { batchYield: 12 } }, // FG #300 yield 10 -> 12 globally
});
const fg300Global = globalSimModel.fgRows.find((f) => f.id === 300);
assert.equal(fg300Global.baseEffectivePrice, 20.0, 'baseEffectivePrice must stay un-simulated');
assert.equal(fg300Global.effectivePrice, 22.0, 'effectivePrice must reflect global price delta');
assert.ok(Math.abs(fg300Global.cascadedUnit - 8.9) < 1e-6, 'cascadedUnit must stay true baseline $8.90');
assert.ok(fg300Global.whatIfUnit < 8.0, 'whatIfUnit must include global box cost AND batchYield override');

const globalProfits = computeProfitsModel(profitCatalog, globalSimModel, mergedOrders, {
  period: '12m',
  includeOpen: false,
  whatIfPriceDeltas: { 300: 2.0 },
  whatIfProductSims: { 300: { batchYield: 12, simCases: 25 } }, // +20 extra cases of #300 at $24/cs = +$480 rev!
  nowDate: '2026-12-21T12:00:00Z',
});
const p300 = globalProfits.productById.get(300);
assert.equal(p300.baseCasesSold, 5, 'baseCasesSold must stay original 5 cases');
assert.equal(p300.casesSold, 25, 'casesSold must reflect simulated 25 cases globally');
assert.equal(p300.baseAvgBilledPrice, 22.0, 'Sysco billed price on #1003 is $22.00');
assert.equal(p300.avgBilledPrice, 24.0, 'Profits avgBilledPrice must apply +$2 once ($22 -> $24, no double-counting)');
assert.equal(p300.revenue, 600, 'Simulated revenue must reflect 25 cases x $24 = $600');
assert.ok(Math.abs(globalProfits.totalRevenue - (500 + 600)) < 1e-6, 'Global Total Revenue must recalculate for both price & volume sims');
assert.ok(Math.abs(globalProfits.whatIfRevenueDelta - (600 - 110)) < 1e-6, 'whatIfRevenueDelta must include price + volume lift (+$490)');
assert.ok(Math.abs(p300.unitCost - fg300Global.whatIfUnit) < 1e-6, 'Profits unitCost must match global product sim cost');

const sbReopened = computeProductSandbox(
  profitCatalog,
  globalSimModel,
  300,
  { priceDelta: 2.0, batchYield: 12, simCases: 25 },
  p300
);
assert.equal(sbReopened.baseCases, 5, 'Reopened drawer baseCases must stay 5');
assert.equal(sbReopened.simCases, 25, 'Reopened drawer simCases must stay 25');
assert.equal(sbReopened.basePrimaryPrice, 20.0, 'Reopened drawer basePrimaryPrice must stay $20.00');
assert.equal(sbReopened.simPrimaryPrice, 22.0, 'Reopened drawer simPrimaryPrice must stay $22.00 (no double-counting)');
assert.ok(Math.abs(sbReopened.baseCost - 8.9) < 1e-6, 'Reopened drawer baseCost must stay $8.90');
assert.ok(Math.abs(sbReopened.simCost - fg300Global.whatIfUnit) < 1e-6, 'Reopened drawer simCost must match global cost');
assert.equal(sbReopened.isDirty, true);

// CSV Import parser test
const csvSample = [
  'Order #,Order Date,Status,Customer,SKU,Item Name,Qty,Unit Price',
  'SO2001,12/10/26,Complete,US Foods,FG-100,Sample Pastry Case,10,$20.00',
  'SO2001,12/10/26,Complete,US Foods,FG-101,High-Volume Roll Case,25,$5.00',
  'SO2002,12/11/26,Canceled,US Foods,FG-100,Sample Pastry Case,99,$20.00',
].join('\n');
const csvParsed = parseWherefourOrdersCsv(csvSample, profitCatalog);
assert.equal(csvParsed.orders.length, 1);
assert.equal(csvParsed.matchedLines, 2);
assert.equal(csvParsed.orders[0].lines.length, 2);

// Curated / locked customer catalog tests
const lockedSync = syncAccountsFromWherefourTiers(
  quickMerged,
  synced.accounts,
  synced.accountPrices,
  { [betaAcc.id]: [301] },
  [{ order_id: 900099, customer_id: 5002, customer_name: 'Beta Bistro', item_ids: [300] }],
  { lockedCatalogAccountIds: [betaAcc.id] }
);
assert.deepEqual(
  lockedSync.accountCatalogs[betaAcc.id],
  [301],
  'Locked customer catalog must not have stray tier or order items auto-added on sync'
);
const lockedModel = computeModel(profitCatalog, {
  accounts: [
    { id: 'usf', name: 'US Foods', shortName: 'USF', isDefault: true, color: '#1d4ed8' },
    { id: 'sysco', name: 'Sysco', shortName: 'Sysco', isDefault: false, color: '#0891b2' },
  ],
  accountPrices: { 300: { sysco: 22.0 }, 301: { sysco: 6.0 } },
  accountCatalogs: { sysco: [301] },
  settings: { lockedCatalogAccountIds: ['sysco'] },
});
assert.equal(
  lockedModel.fgRows.find((f) => f.id === 300).customAccounts.length,
  0,
  'Locked catalog excludes non-curated custom tier prices from All Accounts / Multi-Account rows'
);
assert.equal(lockedModel.fgRows.find((f) => f.id === 301).customAccounts.length, 1);

const rebuiltSysco = buildAccountCatalogFromSales(profitCatalog, profitModel.accounts, mergedOrders, 'sysco');
assert.deepEqual(rebuiltSysco, [300], 'Rebuild from sales must derive exact ordered FGs for customer');

// v10 Tests: Forecasting & Planning Engine (Elasticity, Optimal Price, Stop Making/Pruning, Playbooks, Stress Tests)
// 1. projectElasticityVolume: +10% price rise ($20 -> $22) with e=0.5 loses 5% volume (1000 -> 950)
const ev05 = projectElasticityVolume(1000, 20, 22, 0.5);
assert.equal(ev05.projectedCases, 950);
assert.equal(ev05.volumeChangePct, -5);
// Price cut (-10%): conservative default (applyToCuts=false) keeps volume flat; applyToCuts=true lifts +5%
const evCutOff = projectElasticityVolume(1000, 20, 18, 0.5, { applyToCuts: false });
assert.equal(evCutOff.projectedCases, 1000);
const evCutOn = projectElasticityVolume(1000, 20, 18, 0.5, { applyToCuts: true });
assert.equal(evCutOn.projectedCases, 1050);
// Drop mode -> 0 cases (-100%), Keep mode -> unchanged cases (0%)
assert.equal(projectElasticityVolume(1000, 20, 22, 1.0, { override: { mode: 'drop' } }).projectedCases, 0);
assert.equal(projectElasticityVolume(1000, 20, 25, 1.0, { override: { mode: 'keep' } }).projectedCases, 1000);

// 2. computeOptimalPriceForItem: P0=20, C=16, e=1.0 => P* = 0.5*(16 + 20*(1+1)) = $28.00 (uncapped), or $24.00 with +20% cap
assert.equal(computeOptimalPriceForItem(20, 16, 1.0, { maxHikePct: null }), 28.0);
assert.equal(computeOptimalPriceForItem(20, 16, 1.0, { maxHikePct: 20 }), 24.0);

// 3. Multi-SKU portfolio with: a Below-Cost Loser (#302), a Red low-margin drag (#301), and an Extreme 75%+ Star (#303)
const planRaw = structuredClone(twoItemRaw);
planRaw.inventory_items.push(
  {
    id: 302,
    name: 'Money-Losing Tart Case',
    sku: 'FG-102',
    category_name: 'Finished Goods',
    property: 'finished_good',
    retired: false,
    unit_of_use: 'case',
    standard_cost: 10.0,
    standard_cost_raw: '10.00',
    base_price: 8.5, // Below cost ($8.50 < $8.90)!
    base_price_raw: '8.50',
  },
  {
    id: 303,
    name: 'Extreme Margin Cookie Case',
    sku: 'FG-103',
    category_name: 'Finished Goods',
    property: 'finished_good',
    retired: false,
    unit_of_use: 'case',
    standard_cost: 4.2,
    standard_cost_raw: '4.20',
    base_price: 20.0, // 79% margin!
    base_price_raw: '20.00',
  }
);
planRaw.boms_detail.push(
  {
    bom_id: 904,
    bom_version_id: 4,
    bom_name: 'Money-Losing Tart Case',
    result_inventory_id: 302,
    result_yield_expected: 10,
    result_uom: 'cases',
    override_standard_cost: null,
    ui_unit_standard_cost: 8.9,
    ui_batch_standard_cost: 89.0,
    pulls: [
      { inventory_id: 200, count: 20, uom: 'pounds', property_badge: 'WIP' },
      { inventory_id: 102, count: 10, uom: 'each', property_badge: 'RM' },
      { inventory_id: LABOR_PACKAGING_ID, count: 1, uom: 'hours', property_badge: 'OH' },
    ],
  },
  {
    bom_id: 905,
    bom_version_id: 5,
    bom_name: 'Extreme Margin Cookie Case',
    result_inventory_id: 303,
    result_yield_expected: 10,
    result_uom: 'cases',
    override_standard_cost: null,
    ui_unit_standard_cost: 4.2,
    ui_batch_standard_cost: 42.0,
    pulls: [
      { inventory_id: 200, count: 10, uom: 'pounds', property_badge: 'WIP' },
      { inventory_id: 102, count: 10, uom: 'each', property_badge: 'RM' },
    ],
  }
);
const planCat = normalizeCatalog(planRaw);
const planMod = computeModel(planCat);
const planOrders = [
  {
    id: 2001,
    no: 'SO2001',
    dt: '2026-12-01',
    st: 'complete',
    cid: 1747880,
    cn: 'US Foods',
    lines: [
      { i: 300, q: 40, p: 20.0 },  // 55.5% healthy
      { i: 301, q: 200, p: 5.0 },  // 16.0% red drag
      { i: 302, q: 100, p: 8.5 },  // -4.7% money loser (cost $8.90 -> -$40 profit, 20 labor hrs!)
      { i: 303, q: 50, p: 20.0 },  // 79.0% extreme high margin
    ],
  },
];
const baseProfits = computeProfitsModel(planCat, planMod, planOrders, { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const basePlan = computeForecastPlan(planCat, planMod, baseProfits, {
  assumptions: { elasticity: 0.5, applyToCuts: false, maxHikePct: 20, itemOverrides: {} },
});
assert.equal(basePlan.hasRealSales, true);
assert.equal(basePlan.rows.length, 4);
assert.equal(basePlan.summary.baseLosingSkus, 1);
assert.ok(basePlan.summary.baseRedRevPct > 50, 'Red revenue share must exceed 50% in fixture');

// Test Playbook: Stop Below-Cost SKUs (<0%) => profit rises by +$40, labor hours drop by 20h, blended margin jumps!
const pbDrop = generatePricePlaybook('drop_losers', basePlan.rows);
assert.equal(pbDrop.itemOverrides[302]?.mode, 'drop');
assert.equal(pbDrop.itemOverrides[300], undefined);
const droppedProfits = computeProfitsModel(planCat, planMod, planOrders, {
  period: '12m',
  nowDate: '2026-12-21T12:00:00Z',
  forecastAssumptions: { elasticity: 0.5, itemOverrides: pbDrop.itemOverrides },
});
assert.ok(Math.abs(droppedProfits.whatIfProfitDelta - 40.0) < 0.01, 'Dropping losing SKU #302 must improve profit by +$40');
assert.ok(droppedProfits.laborHoursDelta < -19, 'Dropping SKU #302 must free ~20 labor hours');
assert.ok(droppedProfits.blendedMargin > droppedProfits.baseBlendedMargin, 'Dropping loser must raise Real Blended Margin');
assert.equal(droppedProfits.customerRows[0].profit, droppedProfits.totalProfit, 'Customer aggregate profit must stay synced after drop');

// Test Playbook: Phase 1 Lift All Red to 30% Floor (uncapped) -> shrinks red area to 0%, profit rises even at e=0.5!
const pbFloor = generatePricePlaybook('floor_30', basePlan.rows, { maxHikePct: 0, elasticity: 0.5 });
assert.ok(pbFloor.priceDeltas[301] > 0.9, 'Red SKU #301 should be raised to 30% floor ($6.00)');
assert.ok(pbFloor.priceDeltas[302] > 4.0, 'Losing SKU #302 should be raised to 30% floor ($12.71)');
assert.equal(pbFloor.priceDeltas[303], undefined, 'Phase 1 must NEVER touch healthy/high-margin SKU #303');
const floorPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  whatIfPriceDeltas: pbFloor.priceDeltas,
  assumptions: { elasticity: 0.5, applyToCuts: false, maxHikePct: 0, itemOverrides: {} },
});
assert.equal(floorPlan.summary.redSkus, 0, 'All red SKUs lifted out of red');
assert.ok(floorPlan.summary.profitDelta > 100, 'Floor plan must meaningfully increase profit under e=0.5');
assert.equal(floorPlan.stressTests.length, 6, 'Stress-test matrix must evaluate all 6 elasticity levels');
assert.ok(floorPlan.summary.breakevenElasticity > 1.0, 'Break-even elasticity must show healthy safety margin');
assert.equal(floorPlan.customerImpacts.length, 1);

// Test Playbook: Phase 2 Self-Funded Rebalance -> raises red AND uses a bounded share of gain to trim extreme #303 (>65%) while keeping net profit positive!
const pbSelf = generatePricePlaybook('self_funded_level', basePlan.rows, { maxHikePct: 25, elasticity: 0.5, ceilingMargin: 65 });
assert.ok(pbSelf.priceDeltas[301] > 0 && pbSelf.priceDeltas[302] > 0, 'Self-funded rebalance must raise red items');
assert.ok(pbSelf.priceDeltas[303] < 0, 'Self-funded rebalance must trim extreme >65% SKU #303');
const selfPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  whatIfPriceDeltas: pbSelf.priceDeltas,
  assumptions: { elasticity: 0.5, applyToCuts: false, maxHikePct: 25, itemOverrides: {} },
});
assert.ok(selfPlan.summary.profitDelta > 0, 'Self-funded rebalance must remain net profit-positive');
assert.ok(selfPlan.simSpread.p10_90Width < selfPlan.baseSpread.p10_90Width, 'Rebalancing must tighten margin spread');

// Test Playbook: Pareto 80/20 Focus & Custom Rule Builder
const pbPareto = generatePricePlaybook('pareto_focus', basePlan.rows, { keepProfitShare: 0.8 });
assert.equal(pbPareto.itemOverrides[302]?.mode, 'drop', 'Pareto focus must drop below-cost SKU');
const customRes = applyCustomPlanningRule(
  { target: 'selected', action: 'pct', value: 8 },
  basePlan.rows,
  {},
  {},
  { selectedIds: [301] }
);
assert.equal(customRes.touched, 1);
assert.equal(customRes.priceDeltas[301], 0.4, '+8% on $5.00 = +$0.40');

// Baseline with fractional multi-order average price must have EXACTLY $0.00 revenue/profit delta (no rounding drift!)
const fracOrders = [
  { id: 3001, no: 'SO3001', dt: '2026-12-01', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 300, q: 3, p: 20.0 }] },
  { id: 3002, no: 'SO3002', dt: '2026-12-02', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 300, q: 7, p: 19.99 }] },
];
const fracProfits = computeProfitsModel(planCat, planMod, fracOrders, { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const fracPlan = computeForecastPlan(planCat, planMod, fracProfits, {
  assumptions: { elasticity: 0.5, applyToCuts: false, maxHikePct: 20, itemOverrides: {} },
});
assert.ok(Math.abs(fracPlan.summary.revenueDelta) < 1e-9, 'Baseline revenueDelta must be exactly 0');
assert.ok(Math.abs(fracPlan.summary.profitDelta) < 1e-9, 'Baseline profitDelta must be exactly 0');

// Custom floorMargin (e.g. 35%), per-SKU pausedFgIds toggle, and multi-rule applyCustomRulesStack
const floor35Plan = computeForecastPlan(planCat, planMod, baseProfits, {
  floorMargin: 35,
  whatIfPriceDeltas: pbFloor.priceDeltas,
  pausedFgIds: [302],
  assumptions: { elasticity: 0.5, applyToCuts: false, maxHikePct: 0, itemOverrides: {} },
});
assert.equal(floor35Plan.floorMargin, 35, 'Custom floorMargin must propagate into planModel');
const row302Paused = floor35Plan.rows.find((r) => r.fgId === 302);
assert.equal(row302Paused.isSavedChanged, true, 'Paused SKU must stay marked as saved-changed so it remains pinned');
assert.equal(row302Paused.isPaused, true);
assert.equal(row302Paused.priceDelta, 0, 'Paused SKU must evaluate at baseline price');
assert.equal(row302Paused.profitDelta, 0, 'Paused SKU must contribute $0 active profit delta');
const row301Active = floor35Plan.rows.find((r) => r.fgId === 301);
assert.equal(row301Active.isPaused, false);
assert.ok(row301Active.priceDelta > 0.9, 'Non-paused SKU must remain active');

// Stacked custom rules: Rule 1 stops below-cost (#302), Rule 2 lifts red (#301) to 35%, Rule 3 trims extreme (#303) -5%
const stackRes = applyCustomRulesStack(
  [
    { id: 'r1', applied: true, enabled: true, target: 'negative', action: 'drop', value: 0 },
    { id: 'r2', applied: true, enabled: true, target: 'red', action: 'floor_margin', value: 35 },
    { id: 'r3', applied: true, enabled: false, target: 'extreme', action: 'pct', value: -5 }, // disabled rule!
  ],
  basePlan.rows,
  {},
  {},
  { floorMargin: 35, maxHikePct: 0 }
);
assert.equal(stackRes.matchedCounts.r1, 1);
assert.equal(stackRes.matchedCounts.r2, 1, 'Rule #2 must preserve Rule #1 Stop on #302 and only lift #301');
assert.equal(stackRes.itemOverrides[302]?.mode, 'drop', '#302 must remain stopped after Rule #2');
assert.equal(stackRes.matchedCounts.r3, 0, 'Disabled rule must not apply');
assert.equal(stackRes.priceDeltas[303], undefined, 'Disabled rule #3 must leave #303 untouched');
assert.ok(stackRes.priceDeltas[301] > 1.4, 'Rule #2 must lift #301 to 35% margin');

// Simplified general rule targets (margin_below, margin_above, profit_hr_below) & clear directional actions (pct_up, pct_down, dollar_up, dollar_down)
// Also verifies true sequential stacking: g3 reads running price/margin after g1 and compounds cleanly!
const generalStack = applyCustomRulesStack(
  [
    { id: 'g1', applied: true, enabled: true, target: 'margin_below', targetValue: 20, action: 'pct_up', value: 10 },
    { id: 'g2', applied: true, enabled: true, target: 'margin_above', targetValue: 70, action: 'pct_down', value: 5 },
    { id: 'g3', applied: true, enabled: true, target: 'profit_hr_below', targetValue: 5, action: 'dollar_up', value: 2 },
  ],
  basePlan.rows,
  {},
  {},
  { floorMargin: 40, maxHikePct: 0 }
);
assert.equal(generalStack.matchedCounts.g1, 2, 'margin_below 20% must match #301 (16%) and #302 (-4.7%)');
assert.equal(generalStack.priceDeltas[301], 0.5, 'pct_up +10% on $5.00 = +$0.50');
assert.equal(generalStack.matchedCounts.g2, 1, 'margin_above 70% must match #303 (79%)');
assert.equal(generalStack.priceDeltas[303], -1.0, 'pct_down -5% on $20.00 = -$1.00');
assert.equal(generalStack.matchedCounts.g3, 1, 'profit_hr_below $5 must match #302 ($2.25/hr after g1)');
assert.equal(generalStack.priceDeltas[302], 2.85, 'dollar_up +$2 compounds on top of g1 ($8.50 * 1.10 + $2 = $11.35 => +$2.85)');
const dollarDownRes = applyCustomPlanningRule(
  { target: 'margin_above', targetValue: 70, action: 'dollar_down', value: 1.5 },
  basePlan.rows
);
assert.equal(dollarDownRes.priceDeltas[303], -1.5, 'dollar_down -$1.50 on #303');

// Full Math Audit Regression Checks
// A. Default maxHikePct must be 0 (No Cap) so Raise Floor to 40% & floor_margin 40% reach >= 40.0% on every item!
assert.equal(DEFAULT_FORECAST_ASSUMPTIONS.maxHikePct, 0, 'Default maxHikePct must be 0 (No Cap)');
assert.equal(minPriceForMargin(13.37, 40), 22.29, 'minPriceForMargin must round up to $22.29 so margin >= 40.0% (not $22.28 / 39.99%)');
assert.ok(marginPct(minPriceForMargin(13.37, 40), 13.37) >= 40, 'minPriceForMargin must strictly satisfy >= target margin');

const pbFloor40Default = generatePricePlaybook('floor_30', basePlan.rows, { floorMargin: 40 });
const floor40Plan = computeForecastPlan(planCat, planMod, baseProfits, {
  floorMargin: 40,
  whatIfPriceDeltas: pbFloor40Default.priceDeltas,
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS },
});
assert.equal(floor40Plan.summary.redSkus, 0, 'Default uncapped Raise Floor to 40% must leave 0 SKUs below 40%');
for (const r of floor40Plan.rows) {
  assert.ok(r.simMargin >= 40, `SKU #${r.fgId} must reach >= 40% margin (got ${r.simMargin})`);
}

// B. When Max Hike cap IS explicitly set (e.g. +20%), rows hitting the cap must be flagged `isCapped: true`
const pbFloor40Cap20 = generatePricePlaybook('floor_30', basePlan.rows, { floorMargin: 40, maxHikePct: 20 });
const floor40CapPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  floorMargin: 40,
  whatIfPriceDeltas: pbFloor40Cap20.priceDeltas,
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS, maxHikePct: 20 },
});
assert.equal(floor40CapPlan.rows.find((r) => r.fgId === 302).isCapped, true, 'Below-cost SKU capped at +20% must report isCapped=true');

// C. Uncapped Level Corridor (40%-65%) must bring every SKU strictly inside [40%, 65%]
const pbCorridor = generatePricePlaybook('level_corridor', basePlan.rows, { floorMargin: 40, ceilingMargin: 65, maxHikePct: 0 });
const corridorPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  floorMargin: 40,
  ceilingMargin: 65,
  whatIfPriceDeltas: pbCorridor.priceDeltas,
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS, maxHikePct: 0 },
});
for (const r of corridorPlan.rows) {
  assert.ok(r.simMargin >= 39.99 && r.simMargin <= 65.05, `Corridor SKU #${r.fgId} must lie inside 40%-65% (got ${r.simMargin})`);
}

// D. Profits monthlySeries & customerRows must reconcile to the penny with totalRevenue, totalProfit, totalCases after elasticity & drop
const simProfitsCheck = computeProfitsModel(planCat, planMod, planOrders, {
  period: '12m',
  nowDate: '2026-12-21T12:00:00Z',
  whatIfPriceDeltas: { 301: 1.5 },
  forecastAssumptions: { elasticity: 0.5, applyToCuts: false, itemOverrides: { 302: { mode: 'drop' } } },
});
const sumMonthRev = simProfitsCheck.monthlySeries.reduce((s, m) => s + m.revenue, 0);
const sumMonthProf = simProfitsCheck.monthlySeries.reduce((s, m) => s + m.profit, 0);
const sumMonthCases = simProfitsCheck.monthlySeries.reduce((s, m) => s + m.cases, 0);
assert.ok(Math.abs(sumMonthRev - simProfitsCheck.totalRevenue) < 0.01, 'monthlySeries revenue must reconcile with totalRevenue');
assert.ok(Math.abs(sumMonthProf - simProfitsCheck.totalProfit) < 0.01, 'monthlySeries profit must reconcile with totalProfit');
assert.ok(Math.abs(sumMonthCases - simProfitsCheck.totalCases) < 0.02, 'monthlySeries cases must reconcile with totalCases');

// E. Profits & Forecasting totals must match to the penny even with 3-decimal quantities
const fracQtyOrders = [
  { id: 4001, no: 'SO4001', dt: '2026-12-01', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 300, q: 12.333, p: 19.75 }] },
];
const fqProfits = computeProfitsModel(planCat, planMod, fracQtyOrders, { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const fqPlan = computeForecastPlan(planCat, planMod, fqProfits, { assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS } });
assert.ok(Math.abs(fqPlan.summary.baseRevenue - fqProfits.baseTotalRevenue) < 0.001, 'Planning baseRevenue must match Profits to the penny');
assert.ok(Math.abs(fqPlan.summary.baseProfit - fqProfits.baseTotalProfit) < 0.001, 'Planning baseProfit must match Profits to the penny');

// F. Max-Profit (P*) playbook must match the row.optimalPrice displayed in the table identically
const pbOptRed = generatePricePlaybook('optimize_red', basePlan.rows, { floorMargin: 40, elasticity: 0.5, maxHikePct: 0 });
const row301Base = basePlan.rows.find((r) => r.fgId === 301);
assert.equal(
  Math.round((row301Base.basePrice + pbOptRed.priceDeltas[301]) * 100),
  Math.round(computeOptimalPriceForItem(row301Base.basePrice, row301Base.simCost, 0.5, { maxHikePct: null, allowCut: false }) * 100),
  'optimize_red playbook must match unconstrained P* displayed in table row'
);

// G. Fractional multi-order average basePrice must STILL reach >= 40.0% after 2-decimal delta rounding (0 red SKUs!)
const fracBaseOrders = [
  { id: 5001, no: 'SO5001', dt: '2026-12-01', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 302, q: 1, p: 8.51 }] },
  { id: 5002, no: 'SO5002', dt: '2026-12-02', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 302, q: 2, p: 8.50 }] },
]; // avg basePrice = 8.503333..., cost = 8.90, 40% floor = 14.84, raw delta = 6.3366 -> 6.34; test 8.506667 too!
const fracBaseOrders2 = [
  { id: 5003, no: 'SO5003', dt: '2026-12-01', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 302, q: 2, p: 8.51 }] },
  { id: 5004, no: 'SO5004', dt: '2026-12-02', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 302, q: 1, p: 8.50 }] },
]; // avg basePrice = 8.506667, minPriceForMargin(8.90, 40) = 14.84 (margin 40.027%), raw delta = 6.3333 -> 6.33 => 14.8367 (40.01%), check tighter case with cost 4.20 -> 7.00
const fracTightOrders = [
  { id: 5005, no: 'SO5005', dt: '2026-12-01', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 301, q: 2, p: 5.01 }] },
  { id: 5006, no: 'SO5006', dt: '2026-12-02', st: 'complete', cid: 1747880, cn: 'US Foods', lines: [{ i: 301, q: 1, p: 5.00 }] },
]; // avg basePrice = 5.006667, cost = 4.20, 40% floor = 7.00 EXACT, raw delta = 1.9933 -> 1.99 => 6.9967 (39.97% < 40% without fix!)
const ftProfits = computeProfitsModel(planCat, planMod, [...fracBaseOrders, ...fracBaseOrders2, ...fracTightOrders], { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const ftBasePlan = computeForecastPlan(planCat, planMod, ftProfits, { floorMargin: 40, assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS } });
const ftPb = generatePricePlaybook('floor_30', ftBasePlan.rows, { floorMargin: 40, maxHikePct: 0 });
const ftAfterPb = computeForecastPlan(planCat, planMod, ftProfits, { floorMargin: 40, whatIfPriceDeltas: ftPb.priceDeltas, assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS } });
assert.equal(ftAfterPb.summary.redSkus, 0, 'Fractional basePrice SKUs must strictly clear >= 40% floor under Raise Floor shortcut (0 red)');
const ftRule = applyCustomPlanningRule({ target: 'margin_below', targetValue: 40, action: 'floor_margin', value: 40 }, ftBasePlan.rows, {}, {}, { floorMargin: 40, maxHikePct: 0 });
const ftAfterRule = computeForecastPlan(planCat, planMod, ftProfits, { floorMargin: 40, whatIfPriceDeltas: ftRule.priceDeltas, assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS } });
assert.equal(ftAfterRule.summary.redSkus, 0, 'Fractional basePrice SKUs must strictly clear >= 40% floor under Raise to Margin rule (0 red)');

// H. Multi-Axis Pareto Optimization Solvers (Labor-vs-Profit Lagrangian, Sweet Spot, Peak Profit, Menu Pruning, Fair Leveling, Frontier)
const optLab20 = optimizeLaborVsProfit(basePlan.rows, { targetCutPct: 20, allowStop: true, elasticity: 0.5, maxHikePct: 0 });
assert.ok(optLab20.achievedCutPct >= 18, `Labor optimizer must shave >= ~20% labor (got ${optLab20.achievedCutPct}%)`);
assert.ok(optLab20.profitDelta > 0, 'Shaving worst 20% labor hours (including below-cost #302) must INCREASE total profit');
const optLabPriceOnly = optimizeLaborVsProfit(basePlan.rows, { targetCutPct: 15, allowStop: false, elasticity: 0.5, maxHikePct: 0 });
assert.equal(optLabPriceOnly.stoppedCount, 0, 'allowStop=false must never stop any SKU');
assert.ok(optLabPriceOnly.achievedCutPct >= 10, 'Price-only labor optimizer must reduce hours via targeted hikes');

const sweetSpot = findMaxWorkCutKeepingProfit(basePlan.rows, { allowStop: true, elasticity: 0.5, maxHikePct: 0 });
assert.ok(sweetSpot.achievedCutPct >= 20, 'Sweet Spot must find meaningful labor savings at >=100% baseline profit');
assert.ok(sweetSpot.profitDelta >= -1, 'Sweet Spot must keep profit >= baseline');

const agg50 = optimizeProfitAggressiveness(basePlan.rows, { aggressivenessPct: 50, scope: 'red', floorMargin: 40, elasticity: 0.5 });
assert.equal(agg50.theoreticalGainCapturePct, 75, 'Halfway move to P* on quadratic curve captures 75% of max gain');
assert.ok(agg50.priceDeltas[301] > 0 && agg50.priceDeltas[302] > 0);
assert.equal(agg50.priceDeltas[303], undefined, 'Red-only scope must not alter high-margin #303');

const menu50 = optimizeMenuPruning(basePlan.rows, { keepSkuPct: 50, rankBy: 'profit_per_hr' });
assert.equal(menu50.itemOverrides[302]?.mode, 'drop', 'Menu pruning must always drop below-cost SKU first');
assert.equal(menu50.keptCount, 2);

const lvl50 = optimizeFairLeveling(basePlan.rows, { levelPct: 50, floorMargin: 40, ceilingMargin: 65, protectProfit: true, elasticity: 0.5 });
assert.ok(lvl50.priceDeltas[301] > 0 && lvl50.priceDeltas[303] < 0, 'Fair leveling must lift red and soften >65% outlier');
const lvlPlan = computeForecastPlan(planCat, planMod, baseProfits, { floorMargin: 40, whatIfPriceDeltas: lvl50.priceDeltas, assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS } });
assert.ok(lvlPlan.summary.profitDelta > 0, 'Protect Profit leveling must stay net profit-positive');

const frontier = computeLaborProfitFrontier(basePlan.rows, { allowStop: true, elasticity: 0.5 });
assert.equal(frontier.points.length, 11, 'Frontier must return 11 points (0%..50% in 5% steps)');
assert.ok(frontier.points[4].laborHoursSaved > frontier.points[1].laborHoursSaved, 'Frontier labor saved must increase along axis');

// I. Max Margin Cap Guardrail (default 45%) + Red-Only scope + Checked-item override
assert.equal(DEFAULT_FORECAST_ASSUMPTIONS.maxMarginPct, 45, 'Default maxMarginPct must be 45%');
const optLabCapped = optimizeLaborVsProfit(basePlan.rows, { targetCutPct: 30, allowStop: false, elasticity: 0.5, maxMarginPct: 45 });
assert.equal(optLabCapped.priceDeltas[300], undefined, 'Already-55.5% SKU #300 must be left untouched when maxMarginPct=45');
assert.equal(optLabCapped.priceDeltas[303], undefined, 'Already-79% SKU #303 must be left untouched when maxMarginPct=45');
const labCappedPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  whatIfPriceDeltas: optLabCapped.priceDeltas,
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS, maxMarginPct: 45 },
});
for (const r of labCappedPlan.rows) {
  if (r.priceDelta > 0) {
    assert.ok(r.simMargin <= 45.05, `Raised SKU #${r.fgId} must never exceed Max Margin 45% (got ${r.simMargin})`);
  }
}
const optLabRedOnly = optimizeLaborVsProfit(basePlan.rows, { targetCutPct: 25, allowStop: true, scope: 'red', floorMargin: 40, elasticity: 0.5, maxMarginPct: 45 });
assert.equal(optLabRedOnly.priceDeltas[300], undefined, 'Red-only Shave Labor must not touch healthy 55.5% SKU #300');
assert.equal(optLabRedOnly.priceDeltas[303], undefined, 'Red-only Shave Labor must not touch extreme 79% SKU #303');
assert.equal(optLabRedOnly.itemOverrides[300], undefined);
assert.equal(optLabRedOnly.itemOverrides[303], undefined);

// Bulk Raise rule respects Max Margin 45% + Max Hike +20%, while Checked-item (line-item) rule overrides Max Margin!
const cappedRuleRes = applyCustomPlanningRule(
  { target: 'all', action: 'pct_up', value: 50 },
  basePlan.rows,
  {},
  {},
  { maxHikePct: 20, maxMarginPct: 45 }
);
assert.equal(cappedRuleRes.priceDeltas[300], undefined, 'Bulk raise rule must leave already-55.5% SKU #300 untouched at maxMarginPct=45');
assert.equal(cappedRuleRes.priceDeltas[303], undefined, 'Bulk raise rule must leave already-79% SKU #303 untouched at maxMarginPct=45');
assert.equal(cappedRuleRes.priceDeltas[301], 1.0, 'SKU #301 ($5 -> $6, +20%, 30% margin) hits tighter Max Hike +20% cap');
const marginCapOnlyRule = applyCustomPlanningRule(
  { target: 'all', action: 'pct_up', value: 50 },
  basePlan.rows,
  {},
  {},
  { maxHikePct: 0, maxMarginPct: 65 }
);
assert.equal(marginCapOnlyRule.priceDeltas[303], undefined, 'Already-79% SKU #303 untouched');
const sku300AfterCap = 20.0 + (marginCapOnlyRule.priceDeltas[300] || 0);
assert.ok(marginPct(sku300AfterCap, 8.9) <= 65.01, 'SKU #300 raised by +50% must clamp at <= 65% Max Margin');
const lineItemOverrideRule = applyCustomPlanningRule(
  { target: 'selected', action: 'pct_up', value: 10 },
  basePlan.rows,
  {},
  {},
  { selectedIds: [300], maxHikePct: 0, maxMarginPct: 45 }
);
assert.equal(lineItemOverrideRule.priceDeltas[300], 2.0, 'Explicit Checked Items (line-item) rule must bypass Max Margin 45% cap');

// J. Inventory Use cost simulations report costDelta & isCostAffected in Forecasting & Planning while keeping Changed/Pinned dedicated to price/volume/stop edits
const costSimModel = computeModel(planCat, { whatIfCosts: { 101: 1.5 } }); // Lower butter $2.50 -> $1.50
const costSimProfits = computeProfitsModel(planCat, costSimModel, planOrders, { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const costSimPlan = computeForecastPlan(planCat, costSimModel, costSimProfits, {
  whatIfCosts: { 101: 1.5 },
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS },
});
const row300CostSim = costSimPlan.rows.find((r) => r.fgId === 300);
assert.equal(row300CostSim.isCostAffected, true, 'Inventory Use cost change must mark affected SKU as isCostAffected');
assert.equal(row300CostSim.isSavedChanged, false, 'Cost-only SKU must not flood the Pricing/Stop Plan Changed/Pinned list');
assert.equal(row300CostSim.hasDirectPlanEdit, false, 'Cost-only SKU should not report a direct plan edit');
assert.ok(row300CostSim.costDelta < -0.5, 'Cost-affected SKU must report negative costDelta');
assert.equal(costSimPlan.summary.changedSkuCount, 0, 'Summary changedSkuCount must stay dedicated to direct price/volume/stop plan edits');

// K. Shave Labor Hours must fix worst $/hr money-losers FIRST (never skip a below-cost item to tweak a 44.5% item) and slide monotonically
const shaveRows = [
  { fgId: 901, baseCases: 1000, basePrice: 13.25, baseCost: 13.40, simCost: 13.40, baseMargin: -1.1, baseRevenue: 13250, baseProfit: -150, baseLaborHours: 200, baseProfitPerLaborHr: -0.75 },
  { fgId: 902, baseCases: 400, basePrice: 20.00, baseCost: 18.00, simCost: 18.00, baseMargin: 10.0, baseRevenue: 8000, baseProfit: 800, baseLaborHours: 160, baseProfitPerLaborHr: 5.0 },
  { fgId: 903, baseCases: 200, basePrice: 28.00, baseCost: 15.50, simCost: 15.50, baseMargin: 44.6, baseRevenue: 5600, baseProfit: 2500, baseLaborHours: 30, baseProfitPerLaborHr: 83.3 },
];
const shaveSmall = optimizeLaborVsProfit(shaveRows, { targetCutPct: 10, allowStop: true, elasticity: 0.5, maxMarginPct: 45, floorMargin: 40 });
assert.ok(
  (shaveSmall.priceDeltas[901] || 0) > 0 || shaveSmall.itemOverrides[901]?.mode === 'drop',
  'Below-cost -$0.75/hr loser (#901) MUST be fixed first on small Shave Labor cuts'
);
assert.equal(shaveSmall.priceDeltas[903], undefined, 'Already-44.6% $83/hr item (#903) must NOT be tweaked ahead of below-cost loser');
for (const pct of [10, 15, 25, 35]) {
  const s = optimizeLaborVsProfit(shaveRows, { targetCutPct: pct, allowStop: true, elasticity: 0.5, maxMarginPct: 45, floorMargin: 40 });
  assert.ok(
    (s.priceDeltas[901] || 0) > 0 || s.itemOverrides[901]?.mode === 'drop',
    `Money-loser #901 must stay monotonically fixed at −${pct}% labor cut`
  );
}

// Catalog preview fallback when no sales orders exist yet
const emptyProfits = computeProfitsModel(planCat, planMod, [], { period: '12m' });
const previewPlan = computeForecastPlan(planCat, planMod, emptyProfits, {});
assert.equal(previewPlan.isCatalogPreview, true);
assert.equal(previewPlan.rows.length, 4, 'Catalog preview mode must include all active priced FGs');

// L. New v12 Workbench Capabilities: Profit/Hr Floor Rule, Account-Scoped Rules, Top-N Drags, Live Rule Preview,
//    Unified 3-Mode Strategy Dial (Margin | Profit | Fairness), and Goal-Seek Solver
assert.equal(minPriceForProfitPerHr(8.9, 0, 35), null, 'Zero-labor SKU must return null for $/hr floor');
const pphPrice = minPriceForProfitPerHr(8.9, 0.133333, 35);
assert.ok(((pphPrice - 8.9) / 0.133333) + 1e-9 >= 35, 'minPriceForProfitPerHr must guarantee >= target $/hr');

// Rule: FOR profit_hr_below $35/hr -> Raise to $35/hr (uncapped)
const pphRuleRes = applyCustomPlanningRule(
  { target: 'profit_hr_below', targetValue: 35, action: 'floor_profit_hr', value: 35 },
  basePlan.rows,
  {},
  {},
  { maxHikePct: 0, maxMarginPct: 0 }
);
const pphAfterPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  whatIfPriceDeltas: pphRuleRes.priceDeltas,
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS, maxMarginPct: 0 },
});
for (const r of pphAfterPlan.rows) {
  if (r.baseLaborHours > 0) {
    assert.ok((r.simProfitPerLaborHr || 0) >= 34.99, `SKU #${r.fgId} must reach >= $35/hr after floor_profit_hr rule (got ${r.simProfitPerLaborHr})`);
  }
}

// Account-scoped rule & Top-N Drags targeting
const multiAcctOrders = [
  ...planOrders,
  { id: 2009, no: 'SO2009', dt: '2026-12-05', st: 'complete', cid: 888, cn: 'Sysco', lines: [{ i: 301, q: 50, p: 5.25 }] },
];
const maProfits = computeProfitsModel(planCat, planMod, multiAcctOrders, { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const maPlan = computeForecastPlan(planCat, planMod, maProfits, { assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS } });
assert.equal(doesPlanRowMatchAccount(maPlan.rows.find((r) => r.fgId === 301), 'sysco'), true);
assert.equal(doesPlanRowMatchAccount(maPlan.rows.find((r) => r.fgId === 302), 'sysco'), false);

const syscoScopedRule = applyCustomPlanningRule(
  { accountScope: 'sysco', target: 'margin_below', targetValue: 40, action: 'floor_margin', value: 40 },
  maPlan.rows,
  {},
  {},
  { maxHikePct: 0, maxMarginPct: 45 }
);
assert.ok(syscoScopedRule.priceDeltas[301] > 0, 'Sysco-scoped rule must lift Sysco under-floor SKU #301');
assert.equal(syscoScopedRule.priceDeltas[302], undefined, 'Sysco-scoped rule must NOT touch US-Foods-only SKU #302');

const top1DragRule = applyCustomPlanningRule(
  { target: 'top_drags', targetValue: 1, action: 'floor_margin', value: 40 },
  basePlan.rows,
  {},
  {},
  { floorMargin: 40, maxHikePct: 0, maxMarginPct: 45 }
);
assert.equal(top1DragRule.touched, 1, 'top_drags=1 must touch strictly the single highest-priority drag');
assert.ok(top1DragRule.priceDeltas[302] > 0, 'Money-losing SKU #302 must rank #1 drag');

const draftPreview = previewCustomPlanningRule(
  { target: 'margin_below', targetValue: 40, action: 'floor_margin', value: 40 },
  basePlan.rows,
  {},
  {},
  { floorMargin: 40, elasticity: 0.5, maxMarginPct: 45 }
);
assert.equal(draftPreview.matchedCount, 2, 'Live rule preview must count matching under-40% SKUs');
assert.ok(draftPreview.estProfitDelta > 100, 'Live rule preview must project positive profit gain');

// Unified 3-mode Strategy Dial (Margin | Profit | Fairness)
const dialMargin100 = solveStrategyDial(basePlan.rows, { mode: 'margin', dialPct: 100, floorMargin: 40, maxMarginPct: 45, maxHikePct: 0 });
const dialMarginPlan = computeForecastPlan(planCat, planMod, baseProfits, {
  floorMargin: 40,
  whatIfPriceDeltas: dialMargin100.priceDeltas,
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS },
});
assert.equal(dialMarginPlan.summary.redSkus, 0, 'Margin Dial at 100% must lift every red SKU to >= 40% floor');
assert.equal(dialMargin100.priceDeltas[300], undefined, 'Margin Dial must leave >40% SKUs untouched');

const dialProfit50 = solveStrategyDial(basePlan.rows, { mode: 'profit', dialPct: 50, floorMargin: 40, maxMarginPct: 45, elasticity: 0.5 });
assert.ok(dialProfit50.changedCount > 0);
assert.equal(dialProfit50.priceDeltas[303], undefined, 'Profit Dial must never raise >45% items');

// Inverted ceiling safety: even if ceilingMargin (40) < floorMargin (45), Fairness Dial clamps ceiling >= floor!
const dialFairInverted = solveStrategyDial(basePlan.rows, { mode: 'fairness', dialPct: 100, floorMargin: 45, ceilingMargin: 40, protectProfit: true, elasticity: 0.5 });
assert.ok(dialFairInverted.label.includes('45%–45%'), 'Fairness Dial must clamp ceiling >= floor so range never inverts');

// Goal-Seek Solver: offset an ingredient cost hike back to >= original baseline profit
const shockModel = computeModel(planCat, { whatIfCosts: { 101: 4.0, [LABOR_BAKERY_ID]: 27.0 } });
const shockProfits = computeProfitsModel(planCat, shockModel, planOrders, { period: '12m', nowDate: '2026-12-21T12:00:00Z' });
const shockBasePlan = computeForecastPlan(planCat, shockModel, shockProfits, {
  whatIfCosts: { 101: 4.0, [LABOR_BAKERY_ID]: 27.0 },
  assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS },
});
assert.ok(shockBasePlan.summary.profit < basePlan.summary.baseProfit, 'Cost shock must reduce profit before goal-seek');
const goalRestore = solveGoalSeekPlan(shockBasePlan.rows, {
  goalType: 'profit',
  targetValue: basePlan.summary.baseProfit,
  floorMargin: 40,
  maxMarginPct: 55,
  elasticity: 0.5,
});
assert.equal(goalRestore.achievable, true, 'Goal-Seek must solve a gentle price plan that offsets the cost shock');
assert.ok(goalRestore.achievedProfit >= basePlan.summary.baseProfit - 0.5, 'Goal-Seek achievedProfit must meet target');

// =========================================================================
// MULTI-ACCOUNT PRICE DISPERSION & PER-ACCOUNT SIMULATION TESTS
// =========================================================================
{
  const dispAccounts = [
    { id: 'usf', name: 'US Foods', shortName: 'USF', isDefault: true, color: '#1d4ed8' },
    { id: 'sysco', name: 'Sysco', shortName: 'Sysco', isDefault: false, color: '#0891b2' },
    { id: 'pfg', name: 'PFG', shortName: 'PFG', isDefault: false, color: '#7e22ce' },
    { id: 'secret', name: 'Secret Admin Acct', shortName: 'Secret', isDefault: false, color: '#334155' },
  ];
  // SKU 300: NO custom Price Tier, but sold to BOTH USF ($30) and PFG ($22) in salesOrders!
  // SKU 301: Custom Price Tier on Sysco ($17) AND Secret ($14), catalog-shared with USF ($20)
  // SKU 302: Only USF (single account) -> must NOT be flagged as multi-account
  const dispOrders = [
    { id: 901, dt: '2026-11-10', st: 'complete', cn: 'US Foods', lines: [{ i: 300, q: 100, p: 30.0 }] },
    { id: 902, dt: '2026-11-12', st: 'complete', cn: 'PFG', lines: [{ i: 300, q: 50, p: 22.0 }] },
    { id: 903, dt: '2026-11-15', st: 'complete', cn: 'Sysco', lines: [{ i: 301, q: 40, p: 17.0 }] },
    { id: 904, dt: '2026-11-18', st: 'complete', cn: 'US Foods', lines: [{ i: 301, q: 60, p: 20.0 }] },
    { id: 905, dt: '2026-11-20', st: 'complete', cn: 'Secret Admin Acct', lines: [{ i: 301, q: 30, p: 14.0 }] },
    { id: 906, dt: '2026-11-22', st: 'complete', cn: 'US Foods', lines: [{ i: 302, q: 25, p: 10.0 }] },
  ];
  const dispModel = computeModel(planCat, {
    accounts: dispAccounts,
    accountPrices: { 301: { sysco: 17.0, secret: 14.0 } },
    accountCatalogs: { usf: [300, 301, 302], pfg: [300], sysco: [301], secret: [301] },
  });
  const dispProfitsView = computeProfitsModel(planCat, dispModel, dispOrders, {
    period: '12m',
    hiddenAccountIds: ['secret'],
    nowDate: '2026-12-21T12:00:00Z',
  });
  const dispView = computeMultiAccountDispersion(planCat, dispModel, dispProfitsView, {
    hiddenAccountIds: ['secret'],
    salesOrders: dispOrders,
  });

  // 1) SKU 300 must be detected as multi-account with $8.00 spread even with NO custom Price Tier!
  const d300 = dispView.byFgId.get(300);
  assert.ok(d300 && d300.isMultiAccount, 'SKU 300 sold to USF + PFG at different billed prices must be detected as multi-account');
  assert.equal(d300.tierCount, 2);
  assert.equal(d300.spreadUsd, 8.0);
  assert.equal(d300.hasPriceGap, true);
  assert.equal(d300.alignToHighestProfitLift, 400, 'Raising 50 PFG cases by +$8/cs must project +$400 profit lift');

  // 2) Hidden account ('secret') must NEVER leak into View-mode dispersion!
  const d301 = dispView.byFgId.get(301);
  assert.ok(d301 && d301.isMultiAccount);
  assert.equal(d301.tiers.some((t) => t.accountId === 'secret'), false, 'Hidden admin account must be excluded in View mode');
  assert.equal(d301.spreadUsd, 3.0);

  // 3) Single-account SKU 302 must NOT be marked multi-account
  const d302 = dispView.byFgId.get(302);
  assert.equal(d302.isMultiAccount, false);

  // 4) 1-Click Align to Highest generates per-account delta ONLY for the lower-priced account (PFG +$8, Sysco +$3)
  const gapRows = selectDispersionRows(dispView, { filterMode: 'gaps', sortMode: 'spread_pts' });
  assert.equal(gapRows.length, 2);
  const fix = buildMultiAccountFixDeltas(gapRows, 'align_highest', { redThreshold: 40 });
  assert.equal(fix.patch[300]?.pfg, 8.0, 'PFG on SKU 300 should get +$8.00 per-account delta');
  assert.equal(fix.patch[300]?.usf, undefined, 'US Foods (already top price) must stay untouched');
  assert.equal(fix.patch[301]?.sysco, 3.0, 'Sysco on SKU 301 should get +$3.00 per-account delta');

  // 5) Applying per-account deltas collapses spread to $0 and increases real profit by exact +$520 ($400 + $120)!
  const fixedModel = computeModel(planCat, {
    accounts: dispAccounts,
    accountPrices: { 301: { sysco: 17.0, secret: 14.0 } },
    accountCatalogs: { usf: [300, 301, 302], pfg: [300], sysco: [301], secret: [301] },
    whatIfAccountPriceDeltas: fix.patch,
  });
  const fixedProfits = computeProfitsModel(planCat, fixedModel, dispOrders, {
    period: '12m',
    hiddenAccountIds: ['secret'],
    whatIfAccountPriceDeltas: fix.patch,
    nowDate: '2026-12-21T12:00:00Z',
  });
  assert.equal(Math.round(fixedProfits.whatIfProfitDelta), 520, 'Per-account alignment must add exact +$520 gross profit');

  const fixedDisp = computeMultiAccountDispersion(planCat, fixedModel, fixedProfits, {
    hiddenAccountIds: ['secret'],
    whatIfAccountPriceDeltas: fix.patch,
    salesOrders: dispOrders,
  });
  assert.equal(fixedDisp.byFgId.get(300).spreadUsd, 0, 'Aligned SKU 300 must now have $0.00 spread');
  assert.equal(fixedDisp.byFgId.get(301).spreadUsd, 0, 'Aligned SKU 301 must now have $0.00 spread');

  // 6) Product Sandbox reflects per-account delta accurately
  const sb300 = computeProductSandbox(
    planCat,
    fixedModel,
    300,
    { accountPriceDeltas: fix.patch[300], dispersionTiers: d300.tiers },
    fixedProfits.productById.get(300)
  );
  assert.equal(sb300.isDirty, true);
  assert.equal(sb300.accountEntries.find((a) => a.accountId === 'pfg')?.simPrice, 30.0);
  assert.equal(sb300.accountEntries.find((a) => a.accountId === 'usf')?.simPrice, 30.0);

  // 7) Dispersion SVG & checklist renderers produce valid output with zero NaN coordinates
  assert.ok(Number.isFinite(d300.minMargin) && Number.isFinite(d300.maxMargin), 'Dispersion items must expose minMargin & maxMargin');
  assert.ok(Number.isFinite(d300.baseMinMargin) && Number.isFinite(d300.baseMaxMargin), 'Dispersion items must expose baseMinMargin & baseMaxMargin');
  const chartSvg = buildMultiAccountDispersionSvg(gapRows, { width: 880, metric: 'margin', redThreshold: 40 });
  assert.ok(chartSvg.includes('<svg') && chartSvg.includes('40% Floor') && chartSvg.includes('disp-tier-dot'));
  assert.equal(chartSvg.includes('NaN'), false, 'Dispersion SVG must NEVER contain NaN coordinates');
  const miniSvg = buildMiniDispersionBarSvg(d300, { redThreshold: 40 });
  assert.ok(miniSvg.includes('<svg') && miniSvg.includes('disp-mini-svg'));
  assert.equal(miniSvg.includes('NaN'), false, 'Mini dispersion SVG must NEVER contain NaN coordinates');
  const checklist = buildPriceFixChecklistText(gapRows, { redThreshold: 40 });
  assert.ok(checklist.includes('PFG') && checklist.includes('Sysco'));

  // 8) Explore Studio inside Forecasting & Planning Test Lab
  const simPlanForExplore = computeForecastPlan(planCat, planMod, baseProfits, {
    floorMargin: 40,
    whatIfPriceDeltas: { 301: 4.5, 302: 5.0 },
    assumptions: { ...DEFAULT_FORECAST_ASSUMPTIONS },
  });
  const exSkus = buildExploreSkus(planMod, simPlanForExplore, dispView, {
    simEnabled: true,
    floorMargin: 40,
    yellowMargin: 45,
  });
  assert.ok(exSkus.length >= 3, 'Explore Studio must build SKU vector from planModel');
  const exSummary = summarizeExploreCohort(exSkus, exSkus);
  assert.equal(exSummary.skuCount, exSkus.length);
  assert.ok(exSummary.simulatedCount >= 2, 'Explore cohort summary must track simulated SKUs');

  // Vol vs. Margin (Log X + Min Floor + Max Cap + Ghost Vectors)
  const scatterRes = buildExploreScatterSvg({
    width: 1180,
    height: 390,
    allSkus: exSkus,
    xMetric: 'cases',
    yMetric: 'margin',
    sizeMetric: 'revenue',
    colorBy: 'band',
    xLog: true,
    showGhostVectors: true,
    redThreshold: 40,
    yellowThreshold: 45,
    maxMarginCap: 50,
  });
  assert.ok(scatterRes.svg.includes('ex-scatter-svg') && scatterRes.svg.includes('40% Min Floor') && scatterRes.svg.includes('50% Max Cap'));
  assert.equal(scatterRes.svg.includes('NaN'), false, 'Explore scatter SVG must never emit NaN coordinates');
  assert.equal(scatterRes.pointPositions.length, exSkus.length);

  // Cost vs. Price Iso-Margin curves
  const isoRes = buildExploreScatterSvg({
    width: 1180,
    height: 390,
    allSkus: exSkus,
    xMetric: 'cost',
    yMetric: 'price',
    sizeMetric: 'revenue',
    colorBy: 'band',
    xLog: false,
    showIsoCurves: true,
    redThreshold: 40,
    yellowThreshold: 45,
    maxMarginCap: 50,
  });
  assert.ok(isoRes.svg.includes('40% Floor') && !isoRes.svg.includes('NaN'), 'Iso-margin curves must render cleanly without NaN');
  const exTip = buildExploreTooltipHtml(exSkus[0], 40);
  assert.ok(exTip.includes('pg-tip-title') && exTip.includes('pg-tip-mix'));
}

console.log('ALL SYNTHETIC ENGINE UNIT TESTS PASSED 100%!');
