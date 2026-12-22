/* ==========================================================================
   OFFSCREEN DOM PARSER FOR WHEREFOUR v16.0 HTML PAGES (v2.0)
   Runs inside MV3 chrome.offscreen (`DOM_PARSER` reason) — zero visible tabs.
   - Dynamic Price Tiers list & item-ID extraction (including edit modals)
   - Dynamic Customer -> Price Tier attachment extraction
   - Header-aware stock lot parsing
   ========================================================================== */

const parser = new DOMParser();

function parseDoc(html) {
  return parser.parseFromString(html, 'text/html');
}

function parseMoney(str) {
  if (str == null) return null;
  const m = String(str).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : null;
}

function getMaxPage(doc) {
  let maxP = 1;
  doc.querySelectorAll('a[href*="page="]').forEach((a) => {
    const m = (a.getAttribute('href') || '').match(/[?&]page=(\d+)/);
    if (m) maxP = Math.max(maxP, Number(m[1]));
  });
  return maxP;
}

function parseInventoryListPage(html) {
  const doc = parseDoc(html);
  const filters = {
    search: doc.querySelector('#search-field, input[name="search"]')?.value ?? '',
    property: doc.querySelector('select#property')?.value ?? '',
    retired: doc.querySelector('select#retired')?.value ?? 'false',
  };
  const ids = [];
  doc.querySelectorAll('table tbody tr a[href^="/inventory/"]').forEach((a) => {
    const m = (a.getAttribute('href') || '').match(/^\/inventory\/(\d+)(?:\/|$)/);
    if (m) {
      const id = Number(m[1]);
      if (!ids.includes(id)) ids.push(id);
    }
  });
  return { ids, maxPage: getMaxPage(doc), filters };
}

function parseBomsListPage(html) {
  const doc = parseDoc(html);
  const filters = {
    search: doc.querySelector('#search-field, input[name="search"]')?.value ?? '',
    active: doc.querySelector('select#active')?.value ?? 'true',
    inventory_type: doc.querySelector('select#inventory_type')?.value ?? '',
  };
  const boms = [];
  doc.querySelectorAll('tr[id^="bom_"]').forEach((tr) => {
    const editBtn = tr.querySelector('[data-bs-target^="#edit-bom-modal-"]');
    const m = (editBtn?.getAttribute('data-bs-target') || '').match(/edit-bom-modal-(\d+)/);
    if (!m) return;
    const bomId = Number(m[1]);
    const modal = doc.querySelector(`#edit-bom-modal-${bomId}`);
    const verInput = modal?.querySelector('input[name="bom_version_id"]');
    const bomVersionId = verInput?.value ? Number(verInput.value) : null;
    boms.push({ bom_id: bomId, bom_version_id: bomVersionId });
  });
  return { boms, maxPage: getMaxPage(doc), filters };
}

function parseBomEditPage(html, bomId, bomVersionId) {
  const doc = parseDoc(html);
  const form = doc.querySelector('form#bom_form');
  if (!form) throw new Error(`Missing form#bom_form on BOM ${bomId}`);

  const bomName = form.querySelector('input[name="bom[name]"]')?.value?.trim() || '';
  const resInvEl = form.querySelector('[name*="[bom_result_item_attributes][inventory_id]"]');
  const resId = resInvEl?.value ? Number(resInvEl.value) : null;
  const yieldEl = form.querySelector('[name*="[bom_result_item_attributes][yield_expected]"]');
  const yieldVal = yieldEl?.value ? Number(yieldEl.value) : 0;
  const resUom = yieldEl?.parentElement?.querySelector('.input-group-text, span')?.textContent?.trim() || '';

  const ovEl = form.querySelector('[name*="[override_standard_cost]"]');
  const ovRaw = ovEl?.value?.trim() || '';
  const ovVal = ovRaw !== '' ? Number(ovRaw) : null;

  const frameText = doc.querySelector('turbo-frame#formula_standard_cost')?.textContent?.replace(/\s+/g, ' ').trim() || '';
  let uiUnit = null;
  let uiBatch = null;
  const fm = frameText.match(/\$([0-9,]+\.\d+)\s+per\s+[^|]+\|\s*\$([0-9,]+\.\d+)/i);
  if (fm) {
    uiUnit = parseMoney(fm[1]);
    uiBatch = parseMoney(fm[2]);
  }

  const pulls = [];
  const seenIdx = new Set();
  form.querySelectorAll('[name*="[bom_pull_items_attributes]"][name$="[inventory_id]"]').forEach((invInput) => {
    const nameAttr = invInput.getAttribute('name') || '';
    if (nameAttr.includes('NEW_RECORD')) return;
    const im = nameAttr.match(/\[bom_pull_items_attributes\]\[(\d+)\]/);
    if (!im) return;
    const idx = im[1];
    if (seenIdx.has(idx)) return;
    seenIdx.add(idx);

    const destroyEl = form.querySelector(`[name*="[bom_pull_items_attributes][${idx}][_destroy]"]`);
    if (destroyEl && (destroyEl.value === '1' || destroyEl.value === 'true' || destroyEl.checked)) return;

    const pid = Number(invInput.value);
    if (!Number.isFinite(pid) || pid <= 0) return;

    const countEl = form.querySelector(`[name*="[bom_pull_items_attributes][${idx}][count]"]`);
    const count = countEl?.value ? Number(countEl.value) : 0;
    const rowEl = invInput.closest('.bom-pull-item, .nested-fields, .row, tr') || invInput.parentElement?.parentElement;
    const uom = countEl?.parentElement?.querySelector('.input-group-text, span')?.textContent?.trim() || '';
    const badge = rowEl?.querySelector('.badge')?.textContent?.trim() || '';

    pulls.push({ inventory_id: pid, count, uom, property_badge: badge });
  });

  return {
    bom_id: Number(bomId),
    bom_version_id: bomVersionId ? Number(bomVersionId) : null,
    bom_name: bomName,
    result_inventory_id: resId,
    result_yield_expected: yieldVal,
    result_uom: resUom,
    override_standard_cost: ovVal,
    ui_unit_standard_cost: uiUnit,
    ui_batch_standard_cost: uiBatch,
    pulls,
  };
}

function parseInventoryEditPage(html, id) {
  const doc = parseDoc(html);
  const form = doc.querySelector('form#inventory_form');
  if (!form) throw new Error(`Missing form#inventory_form on inventory ${id}`);

  const val = (sel) => form.querySelector(sel)?.value ?? '';
  const selText = (sel) => {
    const s = form.querySelector(sel);
    if (!s || s.selectedIndex < 0) return '';
    return s.options[s.selectedIndex]?.textContent?.trim() || '';
  };

  const stdRaw = val('#inventory_standard_cost');
  const bpEl = form.querySelector('input[name="inventory[base_prices_attributes][][price]"]');
  const bpRaw = bpEl?.value ?? '';
  const rateRaw = val('#inventory_rate');
  const retiredChk = form.querySelector('input#inventory_retired[type="checkbox"]');

  return {
    id: Number(id),
    name: val('#inventory_name').trim(),
    sku: val('#inventory_sku'),
    category_name: selText('#inventory_category_id'),
    property: val('#inventory_property'),
    retired: Boolean(retiredChk?.checked),
    standard_cost_raw: stdRaw,
    standard_cost: stdRaw !== '' ? Number(stdRaw) : 0,
    base_price_raw: bpRaw,
    base_price: bpRaw !== '' ? Number(bpRaw) : 0,
    rate_raw: rateRaw,
    rate: rateRaw !== '' ? Number(rateRaw) : null,
    unit_of_use: val('#inventory_unit_of_use'),
    unit_of_purchase: val('#inventory_unit_of_purchase'),
    purchase_conversion: Number(val('#inventory_purchase_conversion')) || 1,
  };
}

function parseInventoryDetailPage(html, id) {
  const doc = parseDoc(html);
  const text = doc.body?.textContent?.replace(/\s+/g, ' ') || '';

  let onHandQty = 0;
  let onHandUom = '';
  let totalOnHandCost = null;
  let wavgCost = null;

  const ohMatch = text.match(/on hand\s+([0-9,]+(?:\.\d+)?)\s+([a-zA-Z]+)/i);
  if (ohMatch) {
    onHandQty = Number(ohMatch[1].replace(/,/g, '')) || 0;
    onHandUom = ohMatch[2];
  }
  const costMatch = text.match(/total on hand cost\s+\$([0-9,]+\.\d+)\s*(?:\(weighted average of \$([0-9,]+\.\d+))?/i);
  if (costMatch) {
    totalOnHandCost = parseMoney(costMatch[1]);
    wavgCost = parseMoney(costMatch[2]);
  }

  // Header-aware Stock Lots parsing
  const lots = [];
  doc.querySelectorAll('table').forEach((tbl) => {
    const ths = [...tbl.querySelectorAll('thead th')].map((th) => th.textContent.replace(/\s+/g, ' ').trim().toLowerCase());
    const idxLot = ths.findIndex((h) => h.includes('lot code'));
    if (idxLot < 0) return;
    const idxCreated = ths.findIndex((h) => h.includes('created'));
    const idxLotCost = ths.findIndex((h) => h === 'lot cost');
    const idxOnHand = ths.findIndex((h) => h === 'on hand');
    const idxUnitCost = ths.findIndex((h) => h === 'unit cost');
    const idxStatus = ths.findIndex((h) => h === 'status');

    tbl.querySelectorAll('tbody tr').forEach((tr) => {
      const tds = [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
      if (tds.length < ths.length - 1) return;
      lots.push({
        created_at: idxCreated >= 0 ? tds[idxCreated] : tds[0],
        lot_code: tds[idxLot] || '',
        lot_cost: idxLotCost >= 0 ? parseMoney(tds[idxLotCost]) : null,
        on_hand: idxOnHand >= 0 ? (parseMoney(tds[idxOnHand]) || 0) : 0,
        unit_cost: idxUnitCost >= 0 ? parseMoney(tds[idxUnitCost]) : null,
        status: idxStatus >= 0 ? tds[idxStatus] : '',
      });
    });
  });

  const fallbackName = doc.querySelector('h1, h2, .page-title')?.textContent?.split('::').pop()?.trim() || '';
  const stdMatch = text.match(/standard cost\s+\$([0-9,]+\.\d+)/i);
  const bpMatch = text.match(/base price\s+\$([0-9,]+\.\d+)/i);
  const skuMatch = text.match(/SKU\s+([^\s]+)/);
  const uomMatch = text.match(/use units\s+([a-zA-Z]+)/i);
  const propMatch = text.match(/property\s+(finished good|work in progress|raw material|overhead)/i);
  const propMap = { 'finished good': 'finished_good', 'work in progress': 'work_in_progress', 'raw material': 'raw_material', 'overhead': 'overhead' };

  return {
    detail: {
      inventory_id: Number(id),
      on_hand_qty: onHandQty,
      on_hand_uom: onHandUom,
      total_on_hand_cost: totalOnHandCost,
      weighted_avg_cost: wavgCost,
      recent_stock_lots: lots.slice(0, 8),
    },
    fallbackItem: {
      id: Number(id),
      source: 'detail_page_fallback_edit_502',
      name: fallbackName,
      sku: skuMatch && skuMatch[1] !== '--' ? skuMatch[1] : '',
      property: propMatch ? propMap[propMatch[1].toLowerCase()] : 'work_in_progress',
      retired: false,
      standard_cost: stdMatch ? parseMoney(stdMatch[1]) : 0,
      standard_cost_raw: stdMatch ? String(parseMoney(stdMatch[1])) : '0',
      base_price: bpMatch ? parseMoney(bpMatch[1]) : 0,
      base_price_raw: bpMatch ? String(parseMoney(bpMatch[1])) : '0',
      unit_of_use: uomMatch ? uomMatch[1].replace(/s$/, '') : '',
    },
  };
}

function parsePriceTiersListPage(html) {
  const doc = parseDoc(html);
  const tiers = [];
  doc.querySelectorAll('a[href*="/settings/price_tiers/"]').forEach((a) => {
    const m = (a.getAttribute('href') || '').match(/\/settings\/price_tiers\/(\d+)\/edit/);
    if (!m) return;
    const id = Number(m[1]);
    if (tiers.some((t) => t.id === id)) return;
    const tr = a.closest('tr');
    const name = tr?.querySelector('td')?.textContent?.trim() || `Tier ${id}`;
    const rowText = tr?.textContent || '';
    const active = !/\bdraft\b|\binactive\b/i.test(rowText);
    tiers.push({ id, name, active });
  });
  return { tiers, maxPage: getMaxPage(doc) };
}

function parsePriceTierPage(html, tierId) {
  const doc = parseDoc(html);
  const name = doc.querySelector('#price_tier_name, input[name="price_tier[name]"]')?.value?.trim() || `Tier ${tierId}`;
  const statusVal = doc.querySelector('#price_tier_status')?.value || 'active';
  const active = statusVal === 'active';

  const items = [];
  const seenInvIds = new Set();

  // Primary structured source: Wherefour embeds a hidden form per price_tier_item with exact inventory_id & inputs
  doc.querySelectorAll('form').forEach((f) => {
    const invIdRaw = f.querySelector('input[type="hidden"][name="price_tier_item[inventory_id]"]')?.value;
    if (!invIdRaw) return;
    const invId = Number(invIdRaw);
    if (!Number.isFinite(invId) || invId <= 0 || seenInvIds.has(invId)) return;
    seenInvIds.add(invId);
    const itemName = f.querySelector('input[type="text"][name="price_tier_item[inventory_id]"]')?.value?.trim() || '';
    const action = f.querySelector('select[name="price_tier_item[action]"]')?.value || 'add';
    const flatAmt = Number(f.querySelector('input[name="price_tier_item[unit_of_use_price]"]')?.value) || 0;
    const pct = Number(f.querySelector('input[name="price_tier_item[percentage]"]')?.value) || 0;
    const signWord = action === 'subtract' ? 'Subtract' : 'Add';
    const adjParts = [];
    if (flatAmt) adjParts.push(`${signWord} $${flatAmt.toFixed(2)}`);
    if (pct) adjParts.push(`${pct}%`);
    items.push({
      inventory_id: invId,
      item_name: itemName,
      action,
      flat_amount: flatAmt,
      percentage: pct,
      adjustment_text: adjParts.join(' / ') || 'Add $0.00',
    });
  });

  // Fallback to table scraping if form structure ever changes
  if (!items.length) {
    doc.querySelectorAll('table tbody tr').forEach((tr) => {
      const tds = [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
      if (tds.length < 2) return;
      const itemName = tds[0];
      if (!itemName || /no matching/i.test(itemName)) return;
      const adjText = tds.slice(1).join(' ');
      const link = tr.querySelector('a[href*="/inventory/"]');
      const idm = (link?.getAttribute('href') || '').match(/\/inventory\/(\d+)/);
      const invId = idm ? Number(idm[1]) : null;
      const action = /subtract/i.test(adjText) ? 'subtract' : 'add';
      const flatM = adjText.match(/\$([0-9,]+\.\d+)/);
      const pctM = adjText.match(/([+-]?\d+(?:\.\d+)?)%/);
      items.push({
        inventory_id: invId,
        item_name: itemName,
        action,
        flat_amount: flatM ? parseMoney(flatM[1]) : 0,
        percentage: pctM ? Number(pctM[1]) : 0,
        adjustment_text: tds[1] || adjText,
      });
    });
  }

  return { id: Number(tierId), name, active, maxPage: getMaxPage(doc), items };
}

function normalizeWfDate(raw) {
  const s = String(raw || '').trim();
  if (!s || s === '--' || s === '-') return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
  if (!m) return '';
  const mm = m[1].padStart(2, '0');
  const dd = m[2].padStart(2, '0');
  const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${yr}-${mm}-${dd}`;
}

function normalizeOrderStatus(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'unknown';
  if (s.includes('cancel')) return 'canceled';
  if (s.includes('archiv')) return 'archived';
  if (s.includes('complet') || s.includes('ship') || s.includes('deliver') || s.includes('invoic') || s.includes('clos')) return 'complete';
  if (s.includes('open') || s.includes('progress')) return 'open';
  if (s.includes('pend') || s.includes('draft') || s.includes('hold')) return 'pending';
  return s;
}

function parseOrdersListPage(html) {
  const doc = parseDoc(html);
  // Capture current filter form inputs so Rails session filters can be restored cleanly
  const filterForm = doc.querySelector('form[action="/customers/orders"]') || doc.querySelector('form');
  const filterParams = [];
  if (filterForm) {
    filterForm.querySelectorAll('input[name], select[name]').forEach((el) => {
      const n = el.getAttribute('name');
      if (!n || n === 'utf8' || n === 'commit' || n === 'authenticity_token') return;
      if (el.type === 'checkbox' && !el.checked) return;
      filterParams.push([n, el.value ?? '']);
    });
  }

  // Header-aware column indexes
  const ths = [...doc.querySelectorAll('table thead th')].map((th) => th.textContent.replace(/\s+/g, ' ').trim().toLowerCase());
  const idxOrderNo = ths.findIndex((h) => h.includes('order #') || h.includes('order no') || h === 'order' || h === 'number');
  const idxCust = ths.findIndex((h) => h.includes('customer'));
  const idxStatus = ths.findIndex((h) => h === 'status');
  const idxDate = ths.findIndex((h) => h.includes('order date'));
  const idxShipDate = ths.findIndex((h) => h.includes('ship date'));
  const idxTotal = ths.findIndex((h) => h === 'total' || h.includes('order total'));

  const orders = [];
  const seenIds = new Set();
  doc.querySelectorAll('table tbody tr').forEach((tr) => {
    const link =
      tr.querySelector('a[href*="/customers/orders/"][href*="/edit"]') ||
      tr.querySelector('a[href*="/customers/orders/"]');
    const href = link?.getAttribute('href') || '';
    const m = href.match(/\/customers\/orders\/(\d+)(?:\/edit)?(?:[?#]|$)/);
    if (!m) return;
    const orderId = Number(m[1]);
    if (!Number.isFinite(orderId) || seenIds.has(orderId)) return;
    seenIds.add(orderId);

    const tds = [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
    const rawOrderNo = idxOrderNo >= 0 ? (tds[idxOrderNo] || '') : '';
    const rawStatus = idxStatus >= 0 ? (tds[idxStatus] || '') : (tds[8] || '');
    const rawDate = idxDate >= 0 ? (tds[idxDate] || '') : (tds[3] || '');
    const rawShip = idxShipDate >= 0 ? (tds[idxShipDate] || '') : '';
    const rawTotal = idxTotal >= 0 ? parseMoney(tds[idxTotal]) : null;
    orders.push({
      order_id: orderId,
      order_number: rawOrderNo,
      customer_name: idxCust >= 0 ? (tds[idxCust] || '') : (tds[7] || ''),
      status: normalizeOrderStatus(rawStatus),
      status_raw: rawStatus,
      order_date: normalizeWfDate(rawDate),
      ship_date: normalizeWfDate(rawShip),
      total: rawTotal,
    });
  });

  return { orders, maxPage: getMaxPage(doc), filterParams };
}

function parseOrderEditPage(html, orderId, listMeta = {}) {
  const doc = parseDoc(html);
  const custEl = doc.querySelector('select[name="order[customer_id]"], input[name="order[customer_id]"]');
  const customerId = custEl?.value ? Number(custEl.value) : null;
  let customerName = '';
  if (custEl && custEl.tagName === 'SELECT' && custEl.selectedIndex >= 0) {
    customerName = custEl.options[custEl.selectedIndex]?.textContent?.trim() || '';
  }
  if (!customerName) {
    customerName = listMeta?.customer_name || '';
  }

  const orderNumber =
    doc.querySelector('input[name="order[order_number]"]')?.value?.trim() ||
    listMeta?.order_number ||
    '';

  const statusSel = doc.querySelector('select[name="order[order_status_id]"]');
  let statusRaw = listMeta?.status_raw || listMeta?.status || '';
  if (statusSel && statusSel.selectedIndex >= 0) {
    const optTxt = statusSel.options[statusSel.selectedIndex]?.textContent?.trim();
    if (optTxt) statusRaw = optTxt;
  } else if (statusSel?.value) {
    const statusIdMap = { '686': 'pending', '687': 'open', '688': 'complete', '689': 'archived', '690': 'canceled' };
    if (statusIdMap[statusSel.value]) statusRaw = statusIdMap[statusSel.value];
  }
  const status = normalizeOrderStatus(statusRaw);

  const orderDate =
    normalizeWfDate(doc.querySelector('input[name="order[order_date]"]')?.value) ||
    normalizeWfDate(listMeta?.order_date) ||
    '';
  const shipDate =
    normalizeWfDate(doc.querySelector('input[name="order[ship_date]"]')?.value) ||
    normalizeWfDate(listMeta?.ship_date) ||
    '';

  const itemIds = [];
  const lines = [];

  doc.querySelectorAll('.document-item').forEach((row) => {
    const invInput = row.querySelector('input[name*="[inventory_id]"], select[name*="[inventory_id]"]');
    const nameAttr = invInput?.getAttribute('name') || '';
    if (nameAttr.includes('NEW_RECORD')) return;

    const destroyEl = row.querySelector('input[name*="[_destroy]"]');
    const destroyVal = destroyEl?.value;
    if (destroyVal === 'true' || destroyVal === '1' || destroyEl?.checked) return;

    let invRaw = invInput?.value || row.dataset?.inventoryId;
    if (!invRaw) {
      const link = row.querySelector('a[href*="/inventory/"]');
      const lm = (link?.getAttribute('href') || '').match(/\/inventory\/(\d+)/);
      if (lm) invRaw = lm[1];
    }
    const invId = Number(invRaw);
    if (!Number.isFinite(invId) || invId <= 0) return;

    if (!itemIds.includes(invId)) itemIds.push(invId);

    // Quantity (count) — works for both editable inputs and disabled/readonly inputs on shipped orders
    const countEl = row.querySelector('input[name*="[count]"]');
    let qty = countEl?.value != null && countEl.value !== '' ? Number(countEl.value) : null;
    if (qty == null || !Number.isFinite(qty)) {
      const dsQty = row.dataset?.count ?? row.dataset?.quantity;
      if (dsQty != null && dsQty !== '') qty = Number(dsQty);
    }

    // Actual billed unit price (override_unit_price takes precedence when populated; else unit_price)
    const ovEl = row.querySelector('input[name*="[override_unit_price]"]');
    const upEl = row.querySelector('input[name*="[unit_price]"]');
    const ovRaw = String(ovEl?.value ?? '').trim();
    const upRaw = String(upEl?.value ?? '').trim();
    let unitPrice = null;
    if (ovRaw !== '' && Number.isFinite(Number(ovRaw)) && Number(ovRaw) > 0) {
      unitPrice = Number(ovRaw);
    } else if (upRaw !== '' && Number.isFinite(Number(upRaw)) && Number(upRaw) > 0) {
      unitPrice = Number(upRaw);
    } else if (ovRaw !== '' && Number.isFinite(Number(ovRaw)) && Number(ovRaw) === 0 && upRaw === '') {
      unitPrice = 0;
    } else if (upRaw !== '' && Number.isFinite(Number(upRaw)) && Number(upRaw) === 0) {
      unitPrice = 0;
    }

    // Fallback: parse price / qty from visible text cells if locked DOM removed input values
    if (unitPrice == null && qty > 0) {
      const totalEl = row.querySelector('input[name*="[total]"], [data-line-total], .line-total');
      const totVal = parseMoney(totalEl?.value ?? totalEl?.textContent);
      if (totVal != null && totVal >= 0) {
        unitPrice = Math.round((totVal / qty) * 10000) / 10000;
      }
    }

    if (qty != null && Number.isFinite(qty) && qty > 0) {
      lines.push({
        i: invId,
        q: Math.round(qty * 1000) / 1000,
        p: unitPrice != null && Number.isFinite(unitPrice) ? Math.round(unitPrice * 10000) / 10000 : null,
      });
    }
  });

  return {
    order_id: Number(orderId),
    order_number: orderNumber,
    order_date: orderDate,
    ship_date: shipDate,
    status,
    customer_id: customerId,
    customer_name: customerName,
    item_ids: itemIds,
    lines,
  };
}

function parseCustomersListPage(html) {
  const doc = parseDoc(html);
  const ths = [...doc.querySelectorAll('table thead th')].map((th) => th.textContent.replace(/\s+/g, ' ').trim().toLowerCase());
  const idxName = ths.findIndex((h) => h === 'name' || h.includes('customer'));
  const idxTier = ths.findIndex((h) => h.includes('price tier'));
  const customers = [];
  doc.querySelectorAll('table tbody tr').forEach((tr) => {
    const link = tr.querySelector('a[href*="/customers/"]');
    const m = (link?.getAttribute('href') || '').match(/\/customers\/(\d+)/);
    if (!m) return;
    const id = Number(m[1]);
    const tds = [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
    const nameCol = idxName >= 0 ? tds[idxName] : tds[0];
    const name = (nameCol || '').trim();
    if (!name || /^(edit|view|show|delete|clone)$/i.test(name)) return;
    const tierCell = idxTier >= 0 ? (tds[idxTier] || '') : '';
    const tierNames = tierCell && tierCell !== '--' && tierCell !== '-'
      ? tierCell.split(/,\s*/).map((s) => s.trim()).filter(Boolean)
      : [];
    customers.push({ id, name, price_tier_names: tierNames });
  });
  return { customers, maxPage: getMaxPage(doc) };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;
  try {
    switch (msg.op) {
      case 'parseInventoryListPage':
        sendResponse({ ok: true, data: parseInventoryListPage(msg.html) }); break;
      case 'parseBomsListPage':
        sendResponse({ ok: true, data: parseBomsListPage(msg.html) }); break;
      case 'parseBomEditPage':
        sendResponse({ ok: true, data: parseBomEditPage(msg.html, msg.bomId, msg.bomVersionId) }); break;
      case 'parseInventoryEditPage':
        sendResponse({ ok: true, data: parseInventoryEditPage(msg.html, msg.id) }); break;
      case 'parseInventoryDetailPage':
        sendResponse({ ok: true, data: parseInventoryDetailPage(msg.html, msg.id) }); break;
      case 'parsePriceTiersListPage':
        sendResponse({ ok: true, data: parsePriceTiersListPage(msg.html) }); break;
      case 'parsePriceTierPage':
        sendResponse({ ok: true, data: parsePriceTierPage(msg.html, msg.tierId) }); break;
      case 'parseCustomersListPage':
        sendResponse({ ok: true, data: parseCustomersListPage(msg.html) }); break;
      case 'parseOrdersListPage':
        sendResponse({ ok: true, data: parseOrdersListPage(msg.html) }); break;
      case 'parseOrderEditPage':
        sendResponse({ ok: true, data: parseOrderEditPage(msg.html, msg.orderId, msg.listMeta) }); break;
      default:
        sendResponse({ ok: false, error: 'Unknown offscreen op: ' + msg.op });
    }
  } catch (err) {
    sendResponse({ ok: false, error: err?.message || String(err) });
  }
  return true;
});
