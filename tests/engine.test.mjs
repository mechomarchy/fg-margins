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
  LABOR_BAKERY_ID,
  LABOR_PACKAGING_ID,
  KNOWN_502_ITEM_ID,
} from '../engine.js';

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

console.log('ALL SYNTHETIC ENGINE UNIT TESTS PASSED 100%!');
