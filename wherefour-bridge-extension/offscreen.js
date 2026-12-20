/* ==========================================================================
   OFFSCREEN DOM PARSER FOR WHEREFOUR v16.0 HTML PAGES
   Runs inside MV3 chrome.offscreen (`DOM_PARSER` reason) — zero visible tabs.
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

  // Pull items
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

  // On hand & total on hand cost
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

  // Recent stock lots
  const lots = [];
  doc.querySelectorAll('table tbody tr').forEach((tr) => {
    const tds = [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
    if (tds.length >= 10 && /\d{2}\/\d{2}\/\d{4}/.test(tds[0])) {
      lots.push({
        created_at: tds[0],
        lot_code: tds[1],
        lot_cost: parseMoney(tds[7]),
        on_hand: parseMoney(tds[8]) || 0,
        unit_cost: parseMoney(tds[9]),
        status: tds[tds.length - 2] || tds[tds.length - 1] || '',
      });
    }
  });

  // Fallback inventory metadata (used if /edit returned HTTP 502)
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

function parsePriceTierPage(html, tierId) {
  const doc = parseDoc(html);
  const name = doc.querySelector('#price_tier_name, input[name="price_tier[name]"]')?.value?.trim() || `Tier ${tierId}`;
  const active = Boolean(doc.querySelector('#price_tier_active[type="checkbox"]')?.checked ?? true);
  const items = [];
  doc.querySelectorAll('table tbody tr').forEach((tr) => {
    const tds = [...tr.querySelectorAll('td')].map((td) => td.textContent.replace(/\s+/g, ' ').trim());
    if (tds.length < 3) return;
    const itemName = tds[0];
    const adjText = tds[1] || '';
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
      adjustment_text: adjText,
    });
  });
  return { id: Number(tierId), name, active, maxPage: getMaxPage(doc), items };
}

function buildPatchFormEntries(html, { newStdCostStr, newBasePriceStr }) {
  const doc = parseDoc(html);
  const form = doc.querySelector('form#inventory_form');
  if (!form) throw new Error('Could not find form#inventory_form');

  const stdEl = form.querySelector('#inventory_standard_cost');
  const bpEl = form.querySelector('input[name="inventory[base_prices_attributes][][price]"]');
  const skuEl = form.querySelector('#inventory_sku');
  const retEl = form.querySelector('input#inventory_retired[type="checkbox"]');

  const before = {
    standard_cost_raw: stdEl?.value ?? '',
    base_price_raw: bpEl?.value ?? '',
    sku: skuEl?.value ?? '',
    retired: Boolean(retEl?.checked),
  };

  if (newStdCostStr != null) {
    if (!stdEl) throw new Error('Missing #inventory_standard_cost input');
    stdEl.value = String(newStdCostStr);
    stdEl.setAttribute('value', String(newStdCostStr));
  }
  if (newBasePriceStr != null) {
    if (!bpEl) throw new Error('Missing inventory[base_prices_attributes][][price] input');
    bpEl.value = String(newBasePriceStr);
    bpEl.setAttribute('value', String(newBasePriceStr));
  }

  const fd = new FormData(form);
  const entries = [];
  for (const [k, v] of fd.entries()) {
    if (typeof v === 'string') entries.push([k, v]);
  }
  return {
    action: form.getAttribute('action') || '',
    before,
    entries,
  };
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
      case 'parsePriceTierPage':
        sendResponse({ ok: true, data: parsePriceTierPage(msg.html, msg.tierId) }); break;
      case 'buildPatchFormEntries':
        sendResponse({ ok: true, data: buildPatchFormEntries(msg.html, msg.updates) }); break;
      default:
        sendResponse({ ok: false, error: 'Unknown offscreen op: ' + msg.op });
    }
  } catch (err) {
    sendResponse({ ok: false, error: err?.message || String(err) });
  }
  return true;
});
