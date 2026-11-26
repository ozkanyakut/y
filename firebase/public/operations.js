const state = { data: null, transferDetail: null, bound: false, scannedBobbins: [] };

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const formatKg = (value) => `${Number(value || 0).toLocaleString('tr-TR', { maximumFractionDigits: 3 })} kg`;
const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' }[character]));

async function api(url, method = 'GET', data) { return window.yarnApi(url, method, data); }

function toast(message, isError = false) {
  const element = $('#toast'); element.textContent = message; element.className = `toast show${isError ? ' error' : ''}`;
  window.clearTimeout(toast.timer); toast.timer = window.setTimeout(() => { element.className = 'toast'; }, 4000);
}

async function reload(message) {
  state.data = await api('/api/bootstrap'); render(); if (message) toast(message);
}

function options(records, label, value = 'id', selected = '') {
  return records.map((record) => `<option value="${escapeHtml(record[value])}" ${String(record[value]) === String(selected) ? 'selected' : ''}>${escapeHtml(label(record))}</option>`).join('');
}

function productItems() { return state.data.items.filter((item) => item.category === 'finished_good'); }
function rawItems() { return state.data.items.filter((item) => item.category === 'raw_material'); }
function purchaseItems() { return state.data.items.filter((item) => item.category !== 'finished_good'); }
function supplierPartners() { return (state.data.partners || []).filter((p) => p.active && ['supplier', 'both'].includes(p.partner_type)); }
function customerPartners() { return (state.data.partners || []).filter((p) => p.active && ['customer', 'both'].includes(p.partner_type)); }
function workOrderById(id) { return state.data.workOrders.find((record) => String(record.id) === String(id)); }
function workOrderOptions() { return `<option value="">Seçin</option>${options(state.data.workOrders.filter((wo) => !['closed'].includes(wo.status)), (wo) => `${wo.number} — ${wo.sku} (${wo.finished_lot_code})`)}`; }
function statusClass(status) { return ['cancelled', 'second'].includes(status) ? status : ''; }

function renderSummary() {
  const values = [
    ['Açık iş emirleri', state.data.summary.work_orders, 'Planlama ve üretimde'],
    ['Hazır bobinler', state.data.summary.ready_bobbins, 'Tefrikten geçti, koli bekliyor'],
    ['Açık / kapalı koliler', state.data.summary.open_cartons, 'Sevke kadar izlenir'],
    ['Mamul stok', formatKg(state.data.summary.finished_kg), 'Koli bazlı net miktar'],
  ];
  $('#summaryCards').innerHTML = values.map(([label, value, detail]) => `<article class="metric"><div class="label">${label}</div><div class="value">${value}</div><div class="detail">${detail}</div></article>`).join('');
}

function renderWorkOrders() {
  const productSelect = $('#woProduct'); const previous = productSelect.value;
  productSelect.innerHTML = `<option value="">Seçin</option>${options(productItems(), (item) => `${item.sku} — ${item.name}`, 'sku', previous)}`;
  $('#transferWorkOrder').innerHTML = workOrderOptions();
  $('#teamWorkOrder').innerHTML = workOrderOptions();
  $('#cartonWorkOrder').innerHTML = workOrderOptions();
  const workOrders = state.data.workOrders;
  $('#workOrderList').innerHTML = workOrders.length ? workOrders.map((wo) => `<div class="record"><div><div class="record-title">${wo.number} <span class="status">${wo.status}</span></div><div class="record-subtitle">${wo.sku} · ${wo.machine_code} · ${formatKg(wo.planned_quantity_kg)} · Lot: ${wo.finished_lot_code} · ${wo.team_count} takım / ${wo.bobbin_count} bobin</div></div><div class="record-actions"><button class="mini-button" data-wo-detail="${wo.id}">Malzeme detayı</button></div></div>`).join('') : '<p class="empty">Henüz iş emri yok.</p>';
  renderMaterialAllocations();
  updateTransferMaterials();
}

function renderMaterialAllocations() {
  const product = productItems().find((item) => item.sku === $('#woProduct').value);
  const box = $('#materialAllocations');
  if (!product) { box.innerHTML = '<p class="note">Mamul seçildiğinde reçeteye ait lot seçimleri görünür.</p>'; return; }
  const recipe = state.data.recipes.find((entry) => entry.finished_item_id === product.id && entry.active);
  if (!recipe) { box.innerHTML = '<p class="note">Bu mamulün aktif reçetesi yok.</p>'; return; }
  box.innerHTML = `<strong>Reçete ${recipe.revision} / hammadde lotları</strong>${recipe.lines.map((line) => {
    const lots = state.data.stockLots.filter((lot) => lot.sku === line.sku && lot.warehouse_code === 'HAM');
    return `<div class="allocation-line" data-raw-sku="${line.sku}"><label><small>${line.sku}</small><span>${line.name}</span></label><label><small>Seçilen lot</small><select class="allocation-lot"><option value="">Lot seçin</option>${options(lots, (lot) => `${lot.lot_code} — ${formatKg(lot.quantity)}`, 'id')}</select></label><label><small>Talep (kg)</small><input class="allocation-request" type="number" step="0.001" min="0" data-grams="${line.grams_per_kg}" placeholder="0" /></label></div>`;
  }).join('')}`;
  updateAllocationQuantities();
}

function updateAllocationQuantities() {
  const planned = Number($('#woQuantity').value || 0);
  $$('#materialAllocations .allocation-request').forEach((input) => { input.value = planned ? (planned * Number(input.dataset.grams) / 1000).toFixed(3) : ''; });
}

async function loadWorkOrderDetail() {
  const id = $('#transferWorkOrder').value;
  const select = $('#transferMaterial'); const detail = $('#transferDetail');
  if (!id) { state.transferDetail = null; select.innerHTML = '<option value="">Önce iş emri seçin</option>'; detail.innerHTML = ''; return; }
  const workOrder = await api(`/api/work-orders/${id}`);
  select.innerHTML = options(workOrder.materials, (material) => `${material.sku} · ${material.lot_code}`, 'id');
  state.transferDetail = workOrder;
  updateTransferMaterials();
}

function updateTransferMaterials() {
  const material = state.transferDetail?.materials?.find((record) => String(record.id) === $('#transferMaterial').value);
  $('#transferDetail').innerHTML = material ? `<strong>${material.sku} / ${material.lot_code}</strong><br><span class="note">Teorik: ${formatKg(material.theoretical_qty)} · Talep: ${formatKg(material.requested_qty)} · Transfer: ${formatKg(material.transferred_qty)} · Tüketim: ${formatKg(material.consumed_qty)} · İade: ${formatKg(material.returned_qty)}</span>` : '';
}

function renderProduction() {
  $('#labelLinks').innerHTML = '<p class="note">İş emrini seçip takımları göster düğmesine basın.</p>';
}

function renderQuality() {
  $('#defectCodeList').innerHTML = state.data.defectCodes.map((code) => `<span class="chip">${code.code} · ${code.name}</span>`).join('') || '<span class="note">Hata kodu yok.</span>';
  $('#sockFields').style.display = $('#qualityStage').value === 'sock' ? 'block' : 'none';
  const previous = $('#qualityTeamWorkOrder').value;
  $('#qualityTeamWorkOrder').innerHTML = workOrderOptions();
  $('#qualityTeamWorkOrder').value = previous;
  const defects = state.data.defectCodes.filter((code) => code.stage === $('#qualityStage').value || code.stage === 'both');
  $$('.bobbin-defect').forEach((select) => {
    const selected = select.value;
    select.innerHTML = '<option value="">Hata seçin</option>' + options(defects.filter((code) => code.active), (code) => code.name, 'code', selected);
  });
  $('#qualityTeamDefect').innerHTML = `<option value="">Hata kodu seçin</option>${options(defects, (code) => `${code.code} — ${code.name}`, 'code')}`;
  $('#qualityTeamDefectWrap').style.display = $('#qualityTeamResult').value === 'defect' ? 'block' : 'none';
}

function renderCartons() {
  const open = state.data.cartons.filter((carton) => carton.status === 'open');
  const cartonsOptions = `<option value="">Seçin</option>${options(open, (carton) => `${carton.barcode} — ${carton.sku} / ${carton.finished_lot_code} / ${carton.quality_grade}`)}`;
  $('#openCarton').innerHTML = cartonsOptions; $('#closeCarton').innerHTML = cartonsOptions;
  $('#cartonList').innerHTML = state.data.cartons.length ? state.data.cartons.map((carton) => `<div class="record"><div><div class="record-title">${carton.barcode} <span class="status ${statusClass(carton.status)}">${carton.status}</span></div><div class="record-subtitle">${carton.sku} · ${carton.finished_lot_code} · ${carton.quality_grade === 'first' ? '1. kalite' : '2. kalite'} · ${carton.bobbin_count} bobin · ${carton.net_weight_kg ? formatKg(carton.net_weight_kg) : 'açık / tartım bekliyor'}</div></div><div class="record-actions">${carton.status === 'closed' ? `<a class="mini-button" target="_blank" href="/labels/carton/${carton.barcode}">Etiket</a><button class="mini-button danger" data-cancel-carton="${carton.barcode}">Koli boz</button>` : ''}</div></div>`).join('') : '<p class="empty">Henüz koli yok.</p>';
}

function renderPartners() {
  const types = { customer: 'Müşteri', supplier: 'Tedarikçi', both: 'Müşteri / Tedarikçi' };
  const partners = state.data.partners || [];
  $('#partnerList').innerHTML = partners.length
    ? partners.map((p) => `<tr><td><button class="mini-button" type="button" data-edit-partner="${p.id}">${escapeHtml(p.code)}</button></td><td>${escapeHtml(p.name)}</td><td>${types[p.partner_type] || p.partner_type}</td><td>${escapeHtml(p.tax_number || '—')}</td><td>${escapeHtml(p.phone || '—')}</td></tr>`).join('')
    : '<tr><td colspan="5" class="empty">Henüz cari tanımlanmamış.</td></tr>';
}

function renderPurchaseOrders() {
  const suppliers = supplierPartners();
  const prevPartner = $('#poPartner').value;
  $('#poPartner').innerHTML = suppliers.length
    ? `<option value="">Tedarikçi seçin</option>${options(suppliers, (p) => `${p.code} — ${p.name}`, 'id', prevPartner)}`
    : '<option value="">Önce Cari Tanımları ekranından tedarikçi ekleyin</option>';
  const available = purchaseItems().filter((item) => item.active);
  const prevItem = $('#poItem').value;
  $('#poItem').innerHTML = available.length
    ? `<option value="">Stok kartı seçin</option>${options(available, (item) => `${item.sku} — ${item.name} (${item.uom})`, 'sku', prevItem)}`
    : '<option value="">Hammadde veya ambalaj kartı yok</option>';
  const pos = state.data.purchaseOrders || [];
  $('#purchaseOrderList').innerHTML = pos.length
    ? pos.map((po) => `<div class="record"><div><div class="record-title">${escapeHtml(po.number)} — ${escapeHtml(po.partner_code)} · ${escapeHtml(po.partner_name)} <span class="status">${escapeHtml(po.status)}</span></div><div class="record-subtitle">${po.lines.map((l) => `${escapeHtml(l.sku)} (${escapeHtml(l.item_name)}): ${Number(l.received_qty || 0).toLocaleString('tr-TR', { maximumFractionDigits: 3 })} / ${Number(l.requested_qty).toLocaleString('tr-TR', { maximumFractionDigits: 3 })} ${escapeHtml(l.uom)}`).join(' · ')}${po.note ? ` · Not: ${escapeHtml(po.note)}` : ''}</div></div></div>`).join('')
    : '<p class="empty">Henüz satın alma siparişi yok.</p>';
}

function renderPurchaseReceipts() {
  const suppliers = supplierPartners();
  const prevPartner = $('#receiptPartner').value;
  $('#receiptPartner').innerHTML = suppliers.length
    ? `<option value="">Tedarikçi seçin</option>${options(suppliers, (p) => `${p.code} — ${p.name}`, 'id', prevPartner)}`
    : '<option value="">Önce Cari Tanımları ekranından tedarikçi ekleyin</option>';

  const openPoLines = (state.data.purchaseOrders || [])
    .filter((po) => ['open', 'partially_received'].includes(po.status))
    .flatMap((po) =>
      (po.lines || [])
        .filter((l) => Number(l.received_qty || 0) < Number(l.requested_qty))
        .map((l) => ({
          ...l,
          poNumber: po.number,
          partnerId: po.partner_id,
          partnerName: po.partner_name,
          remaining: Math.round((Number(l.requested_qty) - Number(l.received_qty || 0)) * 1000) / 1000,
        }))
    );
  const prevPoLine = $('#receiptPoLine').value;
  $('#receiptPoLine').innerHTML = `<option value="">Siparişten bağımsız giriş</option>${options(
    openPoLines,
    (l) => `${l.poNumber} · ${l.partnerName} · ${l.sku} · kalan ${l.remaining} ${l.uom}`,
    'id',
    prevPoLine
  )}`;

  const available = purchaseItems().filter((item) => item.active);
  const prevItem = $('#receiptItem').value;
  $('#receiptItem').innerHTML = available.length
    ? `<option value="">Stok kartı seçin</option>${options(available, (item) => `${item.sku} — ${item.name}`, 'sku', prevItem)}`
    : '<option value="">Hammadde veya ambalaj kartı yok — Tanımlar bölümünden ekleyin</option>';

  const receipts = state.data.purchaseReceipts || [];
  $('#purchaseReceiptList').innerHTML = receipts.length
    ? receipts.map((r) => `<div class="record"><div><div class="record-title">${escapeHtml(r.receipt_no)} <span class="status">${escapeHtml(r.warehouse_code)}</span></div><div class="record-subtitle">${escapeHtml(r.partner_code)} · ${escapeHtml(r.partner_name)} · <strong>${escapeHtml(r.sku)}</strong> · Lot: ${escapeHtml(r.lot_code)} · ${Number(r.quantity).toLocaleString('tr-TR', { maximumFractionDigits: 3 })} ${escapeHtml(r.uom)}${r.purchase_order_number ? ` · Sipariş: ${escapeHtml(r.purchase_order_number)}` : ''}</div></div></div>`).join('')
    : '<p class="empty">Henüz satın alma giriş fişi yok.</p>';
}

function renderWarehouseTransfers() {
  const transfers = state.data.warehouseTransfers || [];
  $('#warehouseTransferList').innerHTML = transfers.length
    ? transfers.map((t) => `<div class="record"><div><div class="record-title">${escapeHtml(t.transfer_no)} <span class="status">${t.direction === 'to_production' ? 'Transfer' : 'İade'}</span></div><div class="record-subtitle">${escapeHtml(t.work_order_number)} · ${escapeHtml(t.sku)} · Lot: ${escapeHtml(t.lot_code)} · ${escapeHtml(t.from_warehouse_code)} → ${escapeHtml(t.to_warehouse_code)} · ${formatKg(t.quantity)}</div></div></div>`).join('')
    : '<p class="empty">Henüz depo transfer fişi yok.</p>';
}

function renderInventory() {
  $('#stockTable').innerHTML = state.data.stockLots.map((lot) => `<tr><td>${lot.warehouse_code}</td><td><strong>${lot.sku}</strong><br><span class="note">${lot.item_name}</span></td><td>${lot.lot_code}</td><td>${lot.quality_grade === 'n/a' ? '—' : lot.quality_grade === 'first' ? '1. kalite' : '2. kalite'}</td><td class="right">${Number(lot.quantity).toLocaleString('tr-TR', { maximumFractionDigits: 3 })}</td><td>${state.data.items.find((item) => item.id === lot.item_id)?.uom || 'kg'}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Stok bulunamadı.</td></tr>';
}

function renderShipmentLineOptions() {
  const partnerFilter = $('#shipmentPartnerFilter').value;
  const shipmentLines = state.data.orders
    .filter((order) => !partnerFilter || String(order.partner_id || '') === String(partnerFilter))
    .flatMap((order) => order.lines.map((line) => ({ ...line, orderNumber: order.number, customer: order.customer_name })));
  const prevLine = $('#shipmentLine').value;
  $('#shipmentLine').innerHTML = `<option value="">Seçin</option>${options(
    shipmentLines,
    (line) => `${line.orderNumber} · ${line.customer} · ${line.sku} · ${line.quality_grade === 'first' ? '1. kalite' : '2. kalite'} · kalan ${formatKg(line.requested_kg - line.shipped_kg)}`,
    'id',
    prevLine
  )}`;
}

function renderShipping() {
  const customers = customerPartners();
  const prevOrderPartner = $('#orderPartner').value;
  $('#orderPartner').innerHTML = customers.length
    ? `<option value="">Müşteri seçin</option>${options(customers, (p) => `${p.code} — ${p.name}`, 'id', prevOrderPartner)}`
    : '<option value="">Önce Cari Tanımları ekranından müşteri ekleyin</option>';

  const prevFilter = $('#shipmentPartnerFilter').value;
  $('#shipmentPartnerFilter').innerHTML = `<option value="">Tüm müşteriler</option>${options(customers, (p) => `${p.code} — ${p.name}`, 'id', prevFilter)}`;

  $('#orderProduct').innerHTML = `<option value="">Seçin</option>${options(productItems(), (item) => `${item.sku} — ${item.name}`, 'sku')}`;
  renderShipmentLineOptions();

  $('#orderList').innerHTML = state.data.orders.length ? state.data.orders.map((order) => `<div class="record"><div><div class="record-title">${escapeHtml(order.number)} — ${order.partner_code ? `${escapeHtml(order.partner_code)} · ` : ''}${escapeHtml(order.customer_name)} <span class="status">${escapeHtml(order.status)}</span></div><div class="record-subtitle">${order.lines.map((line) => `${escapeHtml(line.sku)} / ${line.quality_grade === 'first' ? '1. kalite' : '2. kalite'}: ${formatKg(line.shipped_kg)} / ${formatKg(line.requested_kg)}`).join(' · ')}</div></div></div>`).join('') : '<p class="empty">Henüz satış siparişi yok.</p>';

  const shipments = state.data.salesShipments || [];
  $('#salesShipmentList').innerHTML = shipments.length
    ? shipments.map((s) => `<div class="record"><div><div class="record-title">${escapeHtml(s.shipment_no)} <span class="status">${s.carton_count} koli</span></div><div class="record-subtitle">${s.partner_code ? `${escapeHtml(s.partner_code)} · ` : ''}${escapeHtml(s.customer_name)} · Sipariş: ${escapeHtml(s.sales_order_number)} · ${formatKg(s.total_kg)} · Koliler: ${(s.carton_barcodes || []).join(', ')}</div></div></div>`).join('')
    : '<p class="empty">Henüz satış / sevkiyat fişi yok.</p>';
}

function renderDefinitions() {
  const types = { raw_material: 'Hammadde', packaging: 'Ambalaj', finished_good: 'Mamul' };
  $('#itemList').innerHTML = state.data.items.map((item) => `<tr><td><button class="mini-button" type="button" data-edit-item="${item.id}">${escapeHtml(item.sku)}</button></td><td>${escapeHtml(item.name)}</td><td>${types[item.category]}</td><td>${escapeHtml(item.uom)}</td></tr>`).join('');
  const product = $('#recipeProduct').value;
  $('#recipeProduct').innerHTML = `<option value="">Mamul seçin</option>${options(productItems(), (item) => `${item.sku} — ${item.name}`, 'sku')}`;
  if (!$('#recipeLines').children.length) addRecipeLine();
  $('#recipeProduct').value = product;
  $$('.recipe-raw').forEach((select) => {
    const selected = select.value;
    select.innerHTML = '<option value="">Seçin</option>' + options(rawItems(), (item) => `${item.sku} — ${item.name}`, 'sku', selected);
  });
  $('#recipeList').innerHTML = state.data.recipes.map((recipe) => `<div class="record"><div><div class="record-title">${escapeHtml(recipe.sku)} · ${escapeHtml(recipe.revision)} ${recipe.active ? '<span class="status">Aktif</span>' : ''}</div><div class="record-subtitle">${recipe.lines.map((line) => `${escapeHtml(line.sku)}: ${line.grams_per_kg} gr`).join(' + ')}</div></div><button class="mini-button" type="button" data-edit-recipe="${recipe.id}">Düzenle</button></div>`).join('');
}

function render() { renderSummary(); renderPartners(); renderPurchaseOrders(); renderPurchaseReceipts(); renderWarehouseTransfers(); renderWorkOrders(); renderProduction(); renderQuality(); renderCartons(); renderInventory(); renderShipping(); renderDefinitions(); }

function parseLines(value) { return value.split(/\r?\n|,/).map((line) => line.trim()).filter(Boolean); }

function bindEvents() {
  if (state.bound) return;
  state.bound = true;
  bindReports();
  $$('.nav-item').forEach((button) => button.addEventListener('click', () => { $$('.nav-item').forEach((item) => item.classList.remove('active')); $$('.view').forEach((item) => item.classList.remove('active')); button.classList.add('active'); $(`#${button.dataset.view}`).classList.add('active'); }));
  $('#refreshButton').addEventListener('click', () => reload('Veriler yenilendi.').catch(showError));
  $('#woProduct').addEventListener('change', renderMaterialAllocations); $('#woQuantity').addEventListener('input', updateAllocationQuantities);
  $('#transferWorkOrder').addEventListener('change', () => loadWorkOrderDetail().catch(showError)); $('#transferMaterial').addEventListener('change', updateTransferMaterials);
  $('#qualityStage').addEventListener('change', renderQuality); $('#qualityTeamResult').addEventListener('change', renderQuality);
  $('#workOrderForm').addEventListener('submit', createWorkOrder);
  $('#transferOutButton').addEventListener('click', () => transferMaterial('to_production'));
  $('#transferReturnButton').addEventListener('click', () => transferMaterial('return'));
  $('#teamForm').addEventListener('submit', createTeam);
  $('#loadTeamList').addEventListener('click', () => loadTeamList().catch(showError));
  $('[data-view="teamProgress"]').addEventListener('click', () => loadTeamProgress().catch(showError));
  $('#refreshTeamProgress').addEventListener('click', () => loadTeamProgress().catch(showError));
  $('#teamProgressFilter').addEventListener('input', renderTeamProgress);
  $('#qualityTransferForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const result = await api('/api/quality/transfers', 'POST', { barcodes: parseLines($('#qualityTransferBarcodes').value), destination: event.submitter?.value || 'awaiting_tefrik' });
    $('#qualityTransferBarcodes').value = ''; toast(result.message);
  });
  $('#qualityForm').addEventListener('submit', saveQuality);
  $('#addQualityBobbin').addEventListener('click', addQualityBobbin);
  $('#cartonForm').addEventListener('submit', createCarton);
  $('#cartonBobbinForm').addEventListener('submit', addCartonBobbins);
  $('#openCarton').addEventListener('change', () => {
    if (state.scannedBobbins.length) {
      state.scannedBobbins = [];
      renderScannedBobbins();
      toast('Açık koli değiştiği için okutulan bobin listesi temizlendi.');
    }
  });
  $('#addCartonBobbinRow').addEventListener('click', () => queueScannedBobbin().catch(showError));
  $('#clearScannedBobbins').addEventListener('click', () => { state.scannedBobbins = []; renderScannedBobbins(); $('#cartonBobbinInput').focus(); });
  $('#cartonBobbinInput').addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    queueScannedBobbin().catch(showError);
  });
  $('#cartonBobbinInput').addEventListener('paste', (event) => {
    const pasted = event.clipboardData?.getData('text') || '';
    if (pasted.includes('\n') || pasted.includes(',')) {
      event.preventDefault();
      queueScannedBobbin(pasted).catch(showError);
    }
  });
  $('#cartonTare').addEventListener('input', updateCartonNetWeight);
  $('#cartonGross').addEventListener('input', updateCartonNetWeight);
  $('#closeCartonForm').addEventListener('submit', closeCarton);
  $('#partnerForm').addEventListener('submit', savePartner);
  $('#newPartner').addEventListener('click', () => editPartner());
  $('#purchaseOrderForm').addEventListener('submit', createPurchaseOrder);
  $('#receiptPoLine').addEventListener('change', onSelectReceiptPoLine);
  $('#shipmentPartnerFilter').addEventListener('change', renderShipmentLineOptions);
  $('#receiptForm').addEventListener('submit', saveReceipt);
  $('#orderForm').addEventListener('submit', createOrder);
  $('#shipmentForm').addEventListener('submit', shipOrder);
  $('#itemForm').addEventListener('submit', createItem);
  $('#newItem').addEventListener('click', () => editItem());
  $('#newRecipe').addEventListener('click', () => editRecipe());
  $('#defectForm').addEventListener('submit', createDefect);
  $('#recipeForm').addEventListener('submit', saveRecipe);
  $('#addRecipeLine').addEventListener('click', () => addRecipeLine());
  $('#recipeLines').addEventListener('input', updateRecipeTotal);
  document.addEventListener('click', handleDynamicClick);
}

function bindReports() {
  const definitions = {
    stock: [
      ['created_at', 'Tarih'], ['sku', 'Stok kodu'], ['name', 'Stok adı'], ['lot_code', 'Lot'],
      ['warehouse', 'Depo'], ['movement_type', 'Hareket'], ['quantity_delta', 'Miktar'],
      ['uom', 'Birim'], ['reference_id', 'Belge / barkod'], ['actor', 'İşlemi yapan'], ['note', 'Not']
    ],
    quality: [
      ['created_at', 'Tarih'], ['code', 'Seans'], ['stage', 'Aşama'], ['number', 'İş emri'],
      ['team_number', 'Takım'], ['barcode', 'Bobin'], ['cart_code', 'Araba'],
      ['standard_bobbin_barcode', 'Standart bobin'], ['standard_sequence_number', 'Standart sıra'],
      ['sequence_number', 'Bobin sırası'], ['result', 'Sonuç'], ['defect_code', 'Hata kodu'],
      ['defect_name', 'Hata'], ['resulting_grade', 'Seans kalitesi'], ['last_quality_grade', 'Son kalite'],
      ['created_by', 'İşlemi yapan'], ['note', 'Not']
    ]
  };
  const labels = {
    sock: 'Çorap örme', sorting: 'Tefrik', pass: 'Geçer', defect: 'Hatalı',
    first: '1. kalite', second: '2. kalite', purchase_receipt: 'Satın alma kabulü',
    warehouse_transfer_out: 'Depo transfer çıkışı', warehouse_transfer_in: 'Depo transfer girişi',
    warehouse_return_out: 'İade çıkışı', warehouse_return_in: 'İade girişi',
    production_consumption: 'Hammadde tüketimi', packaging_consumption: 'Ambalaj tüketimi',
    finished_receipt: 'Mamul girişi', repack_receipt: 'Yeniden paketleme girişi',
    repack_unpack: 'Koli bozma çıkışı', shipment: 'Sevkiyat'
  };
  const translated = new Set(['stage', 'result', 'resulting_grade', 'last_quality_grade', 'movement_type']);

  // Close open column filter dropdowns when clicking outside
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.col-filter')) {
      $$('.col-filter[open]').forEach((d) => { d.open = false; });
    }
  });

  for (const [type, columns] of Object.entries(definitions)) {
    const panel = $(`[data-report="${type}"]`);
    panel.innerHTML = `<label>Raporda ara <input type="search" data-report-search></label>
      <div class="button-row" style="margin:8px 0">
        <button type="button" class="button secondary" data-refresh-report>Raporu yenile</button>
        <button type="button" class="button secondary" data-clear-filters>Filtreleri temizle</button>
      </div>
      <p class="note" role="status"></p>
      <div class="table-wrap" style="min-height:280px"><table><thead><tr>${columns.map(([, label], idx) => `<th scope="col">${label}<details class="col-filter" data-col-idx="${idx}"><summary>Tümü</summary><div class="col-filter-menu"><input type="search" class="col-filter-search" placeholder="Değer ara…" /><div class="col-filter-actions"><button type="button" data-select-all>Tümünü seç</button><button type="button" data-clear-col>Temizle</button></div><div class="col-filter-options"></div></div></details></th>`).join('')}</tr></thead><tbody></tbody></table></div>`;
    const search = panel.querySelector('[data-report-search]');
    const status = panel.querySelector('[role="status"]');
    const body = panel.querySelector('tbody');
    const filterEls = [...panel.querySelectorAll('.col-filter')];
    const selectedSets = columns.map(() => new Set());
    let records = [];
    let cachedRows = [];

    const computeDisplayRows = () => records.map((record) => columns.map(([key]) => {
      const value = record[key];
      return String(translated.has(key) && Object.hasOwn(labels, value) ? labels[value] : value ?? '');
    }));

    const rowMatchesExcept = (values, query, skipIndex) => {
      if (query && !values.some((v) => v.toLocaleLowerCase('tr').includes(query))) return false;
      for (let i = 0; i < selectedSets.length; i++) {
        if (i === skipIndex) continue;
        if (selectedSets[i].size > 0 && !selectedSets[i].has(values[i])) return false;
      }
      return true;
    };

    const renderFilterOptions = (colIndex) => {
      const details = filterEls[colIndex];
      const summary = details.querySelector('summary');
      const optionsBox = details.querySelector('.col-filter-options');
      const miniQuery = details.querySelector('.col-filter-search').value.trim().toLocaleLowerCase('tr');
      const globalQuery = search.value.trim().toLocaleLowerCase('tr');
      const activeSet = selectedSets[colIndex];

      // Cascading values: only rows matching global search and ALL OTHER column filters
      const available = new Set();
      for (const values of cachedRows) {
        if (rowMatchesExcept(values, globalQuery, colIndex)) available.add(values[colIndex]);
      }
      // Keep currently checked items visible so user can uncheck them
      for (const checked of activeSet) available.add(checked);

      const sorted = [...available].sort((a, b) => a.localeCompare(b, 'tr', { numeric: true }));
      const filtered = miniQuery ? sorted.filter((v) => (v || '(Boş)').toLocaleLowerCase('tr').includes(miniQuery)) : sorted;

      details.classList.toggle('active', activeSet.size > 0);
      summary.textContent = activeSet.size === 0 ? 'Tümü' : activeSet.size === 1 ? ([...activeSet][0] || '(Boş)').slice(0, 18) : `${activeSet.size} seçili`;

      optionsBox.replaceChildren();
      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.className = 'note';
        empty.textContent = 'Değer yok';
        optionsBox.append(empty);
        return;
      }
      for (const val of filtered) {
        const lbl = document.createElement('label');
        lbl.className = 'col-filter-option';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = activeSet.has(val);
        cb.addEventListener('change', () => {
          if (cb.checked) activeSet.add(val);
          else activeSet.delete(val);
          renderAll();
        });
        const span = document.createElement('span');
        span.textContent = val || '(Boş)';
        lbl.append(cb, span);
        optionsBox.append(lbl);
      }
    };

    const renderAll = () => {
      const query = search.value.trim().toLocaleLowerCase('tr');
      const matching = cachedRows.filter((values) => rowMatchesExcept(values, query, -1));
      status.textContent = `${matching.length} / ${records.length} kayıt`;
      body.innerHTML = matching.map((values) => '<tr>' + values.map((value) => `<td>${escapeHtml(value)}</td>`).join('') + '</tr>').join('');
      for (let i = 0; i < columns.length; i++) renderFilterOptions(i);
    };

    const loadReport = async () => {
      records = await api(`/api/reports/${type}`);
      cachedRows = computeDisplayRows();
      // Drop selections that no longer exist in reloaded dataset
      for (let i = 0; i < columns.length; i++) {
        const existing = new Set(cachedRows.map((r) => r[i]));
        for (const val of [...selectedSets[i]]) {
          if (!existing.has(val)) selectedSets[i].delete(val);
        }
      }
      renderAll();
    };

    filterEls.forEach((details, colIndex) => {
      details.addEventListener('toggle', () => {
        if (details.open) {
          filterEls.forEach((other) => { if (other !== details) other.open = false; });
          renderFilterOptions(colIndex);
        }
      });
      details.querySelector('.col-filter-search').addEventListener('input', () => renderFilterOptions(colIndex));
      details.querySelector('[data-select-all]').addEventListener('click', () => {
        const globalQuery = search.value.trim().toLocaleLowerCase('tr');
        const miniQuery = details.querySelector('.col-filter-search').value.trim().toLocaleLowerCase('tr');
        for (const values of cachedRows) {
          if (!rowMatchesExcept(values, globalQuery, colIndex)) continue;
          const v = values[colIndex];
          if (!miniQuery || (v || '(Boş)').toLocaleLowerCase('tr').includes(miniQuery)) selectedSets[colIndex].add(v);
        }
        renderAll();
      });
      details.querySelector('[data-clear-col]').addEventListener('click', () => {
        selectedSets[colIndex].clear();
        details.querySelector('.col-filter-search').value = '';
        renderAll();
      });
    });

    search.addEventListener('input', renderAll);
    panel.querySelector('[data-clear-filters]').addEventListener('click', () => {
      search.value = '';
      selectedSets.forEach((set) => set.clear());
      filterEls.forEach((d) => { d.open = false; d.querySelector('.col-filter-search').value = ''; });
      renderAll();
    });
    panel.querySelector('[data-refresh-report]').addEventListener('click', () => loadReport().catch(showError));
    $(`[data-view="${type}Report"]`).addEventListener('click', () => loadReport().catch(showError));
  }
}

async function createWorkOrder(event) {
  event.preventDefault();
  const materialAllocations = $$('#materialAllocations .allocation-line').map((line) => ({ rawSku: line.dataset.rawSku, stockLotId: Number(line.querySelector('.allocation-lot').value), requestedQty: Number(line.querySelector('.allocation-request').value) }));
  const result = await api('/api/work-orders', 'POST', { productSku: $('#woProduct').value, machineCode: $('#woMachine').value, plannedQtyKg: Number($('#woQuantity').value), materialAllocations, actor: $('#woActor').value });
  event.target.reset(); await reload(`${result.number} oluşturuldu. Mamul lotu: ${result.finishedLot}`);
}

async function transferMaterial(direction) {
  const id = $('#transferWorkOrder').value; if (!id) return toast('Önce iş emri seçin.', true);
  const result = await api(`/api/work-orders/${id}/transfers`, 'POST', { materialId: Number($('#transferMaterial').value), quantity: Number($('#transferQuantity').value), direction });
  $('#transferQuantity').value = ''; await reload(result.message || 'Depo hareketi kaydedildi.'); await loadWorkOrderDetail();
}

async function createTeam(event) {
  event.preventDefault(); const result = await api(`/api/work-orders/${$('#teamWorkOrder').value}/teams`, 'POST', { teamNumber: Number($('#teamNumber').value) }); event.target.reset(); await reload('Takım ve 144 bobin etiketi oluşturuldu.'); window.open(result.labelsUrl, '_blank');
}

function addQualityBobbin() {
  const line = document.createElement('div');
  line.className = 'allocation-line';
  line.innerHTML = '<label>Bobin barkodu<input class="bobbin-barcode" /></label><label>Kalite sonucu<select class="bobbin-result"><option value="pass">Geçer</option><option value="defect">Hatalı</option></select></label><label>Hata kodu<select class="bobbin-defect" disabled></select></label><button class="mini-button" type="button">Satırı kaldır</button>';
  const barcode = line.querySelector('.bobbin-barcode');
  const result = line.querySelector('.bobbin-result');
  const defect = line.querySelector('.bobbin-defect');
  barcode.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    result.focus();
  });
  result.addEventListener('change', () => {
    defect.disabled = result.value !== 'defect';
    if (defect.disabled) defect.value = '';
  });
  line.querySelector('button').addEventListener('click', () => line.remove());
  $('#qualityResults').append(line);
  renderQuality();
  barcode.focus();
}

async function saveQuality(event) {
  event.preventDefault();
  const stage = $('#qualityStage').value;
  const standardPosition = Number($('#qualityStandardSequence').value);
  const input = $$('#qualityResults .allocation-line').map((line) => ({
    barcode: line.querySelector('.bobbin-barcode').value.trim().toUpperCase(),
    result: line.querySelector('.bobbin-result').value,
    defectCode: line.querySelector('.bobbin-defect').value
  })).filter((line) => line.barcode || line.result === 'defect');
  if (input.some((line) => !line.barcode || (line.result === 'defect' && !line.defectCode))) throw new Error('Bobin barkodunu girin ve hatalı bobinler için hata kodunu seçin.');
  if (new Set(input.map((line) => line.barcode)).size !== input.length) throw new Error('Aynı bobin barkodu birden fazla girildi.');
  if (stage === 'sock' && input.length && (standardPosition < 1 || standardPosition > input.length + 1)) throw new Error('Standart bobinin araba sırasını girin.');
  const teamNumber = Number($('#qualityTeamNumber').value);
  const workOrderId = Number($('#qualityTeamWorkOrder').value);
  if (!input.length && (!teamNumber || !workOrderId)) throw new Error('En az bir bobin barkodu okutun veya iş emri ile takım numarası girin.');
  if (input.length && (teamNumber || workOrderId)) throw new Error('Takım sonucu ile tekil bobin sonuçlarını ayrı kalite seanslarında kaydedin.');
  const session = await api('/api/quality/sessions', 'POST', { stage, cartCode: $('#qualityCart').value, standardBobbinBarcode: $('#qualityStandard').value, standardSequenceNumber: Number($('#qualityStandardSequence').value) || null, actor: $('#qualityActor').value });
  let resultMessage = `${session.code} kalite sonuçları kaydedildi.`;
  if (teamNumber && workOrderId) {
    const teamRes = await api(`/api/quality/sessions/${session.sessionId}/team-results`, 'POST', { workOrderId, teamNumber, result: $('#qualityTeamResult').value, defectCode: $('#qualityTeamDefect').value });
    if (teamRes?.message) resultMessage = `${session.code}: ${teamRes.message}`;
  }
  if (input.length) {
    const results = input.map((line, index) => {
      const position = index + 1;
      return { ...line, sequenceNumber: stage === 'sock' && position >= standardPosition ? position + 1 : position };
    });
    await api(`/api/quality/sessions/${session.sessionId}/results`, 'POST', { results });
  }
  event.target.reset(); $('#qualityResults').replaceChildren(); renderQuality(); await reload(resultMessage);
}

function updateCartonNetWeight() {
  const tareRaw = $('#cartonTare').value;
  const grossRaw = $('#cartonGross').value;
  if (tareRaw === '' || grossRaw === '') return;
  const tare = Number(tareRaw);
  const gross = Number(grossRaw);
  if (!Number.isFinite(tare) || !Number.isFinite(gross) || tare < 0 || gross <= 0) return;
  const net = Math.round((gross - tare) * 1000) / 1000;
  $('#cartonNet').value = net > 0 ? net.toFixed(3) : '';
}

function renderScannedBobbins() {
  $('#scannedBobbinCount').textContent = `Okutulan bobinler: ${state.scannedBobbins.length}`;
  $('#scannedCartonBobbins').innerHTML = state.scannedBobbins.length
    ? state.scannedBobbins.map((b, index) => {
        const gradeLabel = b.last_quality_grade === 'first' ? '1. kalite' : '2. kalite';
        return `<tr><td>${index + 1}</td><td><strong>${escapeHtml(b.barcode)}</strong></td><td>${escapeHtml(b.sku)}<br><span class="note">${escapeHtml(b.finished_lot_code)}</span></td><td><span class="status ${statusClass(b.last_quality_grade)}">${gradeLabel}</span></td><td class="right"><button class="mini-button danger" type="button" data-remove-scanned="${escapeHtml(b.barcode)}">Kaldır</button></td></tr>`;
      }).join('')
    : '<tr><td colspan="5" class="empty">Henüz bobin okutulmadı.</td></tr>';
}

async function queueScannedBobbin(rawText) {
  const input = $('#cartonBobbinInput');
  const entries = parseLines(rawText ?? input.value).map((c) => c.toUpperCase());
  if (!entries.length) { input.focus(); return; }

  const cartonId = $('#openCarton').value;
  const carton = state.data.cartons.find((c) => String(c.id) === String(cartonId));
  if (!carton) {
    toast('Önce açık koli seçin.', true);
    $('#openCarton').focus();
    return;
  }

  const statusLabels = {
    produced: 'Üretildi (tefrik yapılmamış)',
    sock_test: 'Çorap örmede',
    awaiting_tefrik: 'Tefrik bekliyor',
    ready_to_pack: 'Paketlemeye hazır',
    packed: 'Başka kolide',
    shipped: 'Sevk edilmiş',
  };

  let added = 0;
  const errors = [];
  for (const code of entries) {
    if (state.scannedBobbins.some((b) => b.barcode === code)) {
      errors.push(`${code}: zaten listede.`);
      continue;
    }
    let bobbin;
    try {
      bobbin = await api(`/api/bobbins/${encodeURIComponent(code)}`);
    } catch (err) {
      errors.push(err.message || `${code} bulunamadı.`);
      continue;
    }
    if (bobbin.carton_id !== null || bobbin.status !== 'ready_to_pack') {
      errors.push(`${code}: koliye uygun değil (${statusLabels[bobbin.status] || bobbin.status}).`);
      continue;
    }
    if (bobbin.product_item_id !== carton.product_item_id) {
      errors.push(`${code}: stok kodu uyuşmuyor (Bobin: ${bobbin.sku}, Koli: ${carton.sku}).`);
      continue;
    }
    if (bobbin.finished_lot_code !== carton.finished_lot_code) {
      errors.push(`${code}: mamul lotu uyuşmuyor (Bobin: ${bobbin.finished_lot_code}, Koli: ${carton.finished_lot_code}).`);
      continue;
    }
    const bobbinGrade = bobbin.last_quality_grade || bobbin.quality_grade;
    if (bobbinGrade !== carton.quality_grade) {
      const bText = bobbinGrade === 'first' ? '1. kalite' : '2. kalite';
      const cText = carton.quality_grade === 'first' ? '1. kalite' : '2. kalite';
      errors.push(`${code}: kalite sınıfı uyuşmuyor (Bobin son kalite: ${bText}, Koli: ${cText}).`);
      continue;
    }
    if (state.scannedBobbins.length && state.scannedBobbins[0].output_accounted !== bobbin.output_accounted) {
      errors.push(`${code}: ilk kez tartılacak ve daha önce tartılmış bobinler aynı koliye karıştırılamaz.`);
      continue;
    }
    state.scannedBobbins.push({
      barcode: bobbin.barcode,
      sku: bobbin.sku,
      finished_lot_code: bobbin.finished_lot_code,
      last_quality_grade: bobbinGrade,
      output_accounted: bobbin.output_accounted,
    });
    added += 1;
  }

  input.value = '';
  renderScannedBobbins();
  if (errors.length) {
    toast((added ? `${added} bobin eklendi. ` : '') + errors[0] + (errors.length > 1 ? ` (+${errors.length - 1} hata)` : ''), true);
  }
  input.focus();
}

async function createCarton(event) { event.preventDefault(); const workOrder = workOrderById($('#cartonWorkOrder').value); if (!workOrder) throw new Error('İş emri seçin.'); const result = await api('/api/cartons', 'POST', { productSku: workOrder.sku, finishedLot: workOrder.finished_lot_code, qualityGrade: $('#cartonGrade').value }); await reload(`${result.barcode} açık koli oluşturuldu.`); $('#openCarton').value = result.cartonId; $('#closeCarton').value = result.cartonId; }
async function addCartonBobbins(event) {
  event.preventDefault();
  const carton = $('#openCarton').selectedOptions[0]?.textContent.split(' — ')[0];
  if (!carton) throw new Error('Açık koli seçin.');
  if ($('#cartonBobbinInput').value.trim()) await queueScannedBobbin();
  if (!state.scannedBobbins.length) throw new Error('En az bir uygun bobin barkodu okutun.');
  await api(`/api/cartons/${carton}/bobbins`, 'POST', { barcodes: state.scannedBobbins.map((b) => b.barcode) });
  state.scannedBobbins = [];
  renderScannedBobbins();
  await reload('Bobinler koliye eklendi.');
}
async function closeCarton(event) { event.preventDefault(); const carton = $('#closeCarton').selectedOptions[0]?.textContent.split(' — ')[0]; if (!carton) throw new Error('Açık koli seçin.'); const result = await api(`/api/cartons/${carton}/close`, 'POST', { tareWeightKg: Number($('#cartonTare').value), netWeightKg: Number($('#cartonNet').value), grossWeightKg: Number($('#cartonGross').value) }); event.target.reset(); await reload('Koli kapatıldı ve mamul stok kaydı yapıldı.'); window.open(result.labelUrl, '_blank'); }
function editPartner(partner) {
  const form = $('#partnerForm');
  form.reset();
  form.dataset.partnerId = partner?.id ?? '';
  $('#partnerCode').readOnly = Boolean(partner);
  $('#partnerFormTitle').textContent = partner ? 'Cari kartını düzenle' : 'Yeni cari kartı';
  if (!partner) return;
  $('#partnerCode').value = partner.code;
  $('#partnerName').value = partner.name;
  $('#partnerType').value = partner.partner_type;
  $('#partnerTax').value = partner.tax_number || '';
  $('#partnerPhone').value = partner.phone || '';
  $('#partnerName').focus();
}

async function savePartner(event) {
  event.preventDefault();
  const id = event.currentTarget.dataset.partnerId;
  const result = await api(id ? `/api/partners/${id}` : '/api/partners', id ? 'PATCH' : 'POST', {
    code: $('#partnerCode').value,
    name: $('#partnerName').value,
    partnerType: $('#partnerType').value,
    taxNumber: $('#partnerTax').value,
    phone: $('#partnerPhone').value,
  });
  editPartner();
  await reload(result.message);
}

async function createPurchaseOrder(event) {
  event.preventDefault();
  const result = await api('/api/purchase-orders', 'POST', {
    partnerId: Number($('#poPartner').value),
    note: $('#poNote').value,
    lines: [{ itemSku: $('#poItem').value, requestedQty: Number($('#poQty').value) }],
  });
  event.target.reset();
  await reload(result.message);
}

function onSelectReceiptPoLine() {
  const lineId = Number($('#receiptPoLine').value || 0);
  if (!lineId) return;
  for (const po of state.data.purchaseOrders || []) {
    const line = (po.lines || []).find((l) => l.id === lineId);
    if (line) {
      $('#receiptPartner').value = String(po.partner_id);
      $('#receiptItem').value = line.sku;
      const rem = Math.round((Number(line.requested_qty) - Number(line.received_qty || 0)) * 1000) / 1000;
      if (rem > 0) $('#receiptQty').value = rem;
      break;
    }
  }
}

async function saveReceipt(event) {
  event.preventDefault();
  const result = await api('/api/purchase-receipts', 'POST', {
    partnerId: Number($('#receiptPartner').value),
    purchaseOrderLineId: Number($('#receiptPoLine').value) || null,
    itemSku: $('#receiptItem').value,
    lotCode: $('#receiptLot').value,
    supplierLotCode: $('#receiptSupplierLot').value,
    quantity: Number($('#receiptQty').value),
    note: $('#receiptNote').value,
  });
  event.target.reset();
  await reload(result.message);
}

async function createOrder(event) {
  event.preventDefault();
  const result = await api('/api/sales-orders', 'POST', {
    partnerId: Number($('#orderPartner').value),
    lines: [{ productSku: $('#orderProduct').value, qualityGrade: $('#orderGrade').value, requestedKg: Number($('#orderQty').value) }],
  });
  event.target.reset();
  await reload(result.message);
}

async function shipOrder(event) {
  event.preventDefault();
  const result = await api(`/api/sales-order-lines/${$('#shipmentLine').value}/ship`, 'POST', {
    cartonBarcodes: parseLines($('#shipmentCartons').value),
  });
  event.target.reset();
  await reload(result.message);
}
function editItem(item) {
  const form = $('#itemForm');
  form.reset();
  form.dataset.itemId = item?.id ?? '';
  $('#itemSku').readOnly = Boolean(item);
  $('#itemFormTitle').textContent = item ? 'Stok kartını düzenle' : 'Yeni stok kartı';
  if (!item) return;
  $('#itemSku').value = item.sku;
  $('#itemName').value = item.name;
  $('#itemCategory').value = item.category;
  $('#itemUom').value = item.uom;
  $('#itemName').focus();
}

async function createItem(event) {
  event.preventDefault();
  const id = event.currentTarget.dataset.itemId;
  const result = await api(id ? `/api/items/${id}` : '/api/items', id ? 'PATCH' : 'POST', {
    sku: $('#itemSku').value, name: $('#itemName').value, category: $('#itemCategory').value, uom: $('#itemUom').value
  });
  editItem();
  await reload(result.message);
}
async function createDefect(event) { event.preventDefault(); await api('/api/defect-codes', 'POST', { code: $('#defectCode').value, name: $('#defectName').value, stage: $('#defectStage').value }); event.target.reset(); await reload('Hata kodu eklendi.'); }

async function handleDynamicClick(event) {
  const removeScanned = event.target.closest('[data-remove-scanned]');
  if (removeScanned) {
    state.scannedBobbins = state.scannedBobbins.filter((b) => b.barcode !== removeScanned.dataset.removeScanned);
    renderScannedBobbins();
    $('#cartonBobbinInput').focus();
    return;
  }
  const partner = event.target.closest('[data-edit-partner]');
  if (partner) return editPartner((state.data.partners || []).find((entry) => entry.id === Number(partner.dataset.editPartner)));
  const item = event.target.closest('[data-edit-item]');
  if (item) return editItem(state.data.items.find((entry) => entry.id === Number(item.dataset.editItem)));
  const recipe = event.target.closest('[data-edit-recipe]');
  if (recipe) return editRecipe(state.data.recipes.find((entry) => entry.id === Number(recipe.dataset.editRecipe)));
  const transfer = event.target.closest('[data-transfer-team]');
  if (transfer) {
    const result = await api('/api/quality/transfers', 'POST', {
      teamId: Number(transfer.dataset.transferTeam),
      destination: transfer.dataset.transferDest || 'awaiting_tefrik',
    });
    toast(result.message); return;
  }
  const cancel = event.target.closest('[data-cancel-carton]'); if (cancel) { if (!confirm(`${cancel.dataset.cancelCarton} kolisini bozmak istiyor musunuz? Eski ambalajlar fire olacaktır.`)) return; await api(`/api/cartons/${cancel.dataset.cancelCarton}/cancel`, 'POST', { reason: 'Yeniden paketleme' }); return reload('Koli iptal edildi; bobinler yeniden kolilemeye açıldı.'); }
  const detail = event.target.closest('[data-wo-detail]'); if (detail) { $('#transferWorkOrder').value = detail.dataset.woDetail; await loadWorkOrderDetail(); document.querySelector('[data-view="warehouseTransfers"]').click(); }
  const label = event.target.closest('[data-team-label]'); if (label) { event.preventDefault(); const workOrder = await api(`/api/work-orders/${label.dataset.teamLabel}`); const team = workOrder.teams.find((entry) => Number(entry.team_number) === Number(label.dataset.teamNumber)); if (team) window.open(`/labels/team/${team.id}`, '_blank'); }
}

function showError(error) { console.error(error); toast(error.message || 'Beklenmeyen bir hata oluştu.', true); }

async function loadTeamProgress() {
  state.teamProgress = await api('/api/team-progress');
  renderTeamProgress();
}

function renderTeamProgress() {
  const filter = $('#teamProgressFilter').value.trim().toUpperCase();
  const columns = ['number', 'machine_code', 'team_number', 'total', 'produced', 'sock', 'sorting', 'ready', 'open_carton', 'packed', 'shipped'];
  const matching = (state.teamProgress || []).filter((team) =>
    [team.number, team.machine_code].some((value) => value.toUpperCase().includes(filter))
  );
  $('#teamProgressRows').innerHTML = matching.map((team) =>
    '<tr>' + columns.map((column) => `<td>${escapeHtml(team[column])}</td>`).join('') + '</tr>'
  ).join('') || '<tr><td colspan="11">Takım bulunamadı.</td></tr>';
}

async function loadTeamList() {
  const id = $('#teamWorkOrder').value;
  if (!id) throw new Error('Önce iş emri seçin.');
  const workOrder = await api(`/api/work-orders/${id}`);
  $('#labelLinks').innerHTML = workOrder.teams.map((team) => `<div class="record"><div><div class="record-title">Takım ${team.team_number}</div><div class="record-subtitle">${team.bobbin_count} bobin</div></div><div class="record-actions"><a class="mini-button" target="_blank" href="/labels/team/${team.id}">Barkodları göster / yazdır</a><button class="mini-button" type="button" data-transfer-team="${team.id}" data-transfer-dest="awaiting_tefrik">Tefrike gönder</button><button class="mini-button" type="button" data-transfer-team="${team.id}" data-transfer-dest="sock_test">Çorap örmeye gönder</button></div></div>`).join('') || '<p class="empty">Bu iş emrinde takım yok.</p>';
}

function addRecipeLine(recipeLine) {
  const line = document.createElement('div'); line.className = 'allocation-line';
  line.innerHTML = `<label>Hammadde<select class="recipe-raw" required><option value="">Seçin</option>${options(rawItems(), (item) => `${item.sku} — ${item.name}`, 'sku')}</select></label><label>Gram / 1.000 gr mamul<input class="recipe-grams" type="number" min="0.001" step="0.001" required /></label><button class="mini-button danger" type="button">Satırı kaldır</button>`;
  line.querySelector('button').addEventListener('click', () => { line.remove(); updateRecipeTotal(); });
  if (recipeLine) {
    line.querySelector('.recipe-raw').value = recipeLine.sku;
    line.querySelector('.recipe-grams').value = recipeLine.grams_per_kg;
  }
  $('#recipeLines').append(line); updateRecipeTotal();
}

function editRecipe(recipe) {
  $('#recipeForm').reset();
  $('#recipeProduct').disabled = Boolean(recipe);
  $('#recipeFormTitle').textContent = recipe ? `${recipe.sku} · ${recipe.revision} üzerinden yeni sürüm` : 'Yeni reçete / reçete sürümü';
  $('#recipeLines').replaceChildren();
  if (recipe) {
    $('#recipeProduct').value = recipe.sku;
    recipe.lines.forEach(addRecipeLine);
    $('#recipeRevision').focus();
  } else {
    addRecipeLine();
  }
}

function updateRecipeTotal() {
  const total = $$('.recipe-grams').reduce((sum, input) => sum + Number(input.value || 0), 0);
  $('#recipeTotal').textContent = `Toplam: ${total.toLocaleString('tr-TR', { maximumFractionDigits: 3 })} / 1.000 gr`;
  $('#recipeTotal').style.color = '';
}

async function saveRecipe(event) {
  event.preventDefault();
  const lines = $$('#recipeLines .allocation-line').map((line) => ({ rawSku: line.querySelector('.recipe-raw').value, gramsPerKg: Number(line.querySelector('.recipe-grams').value) }));
  if (!lines.length || Math.abs(lines.reduce((sum, line) => sum + line.gramsPerKg, 0) - 1000) > 0.001) { $('#recipeTotal').textContent = 'Reçete toplamı 1.000 gram olmalıdır.'; $('#recipeTotal').style.color = '#a63131'; $('#recipeTotal').scrollIntoView({ block: 'center' }); return; }
  if (new Set(lines.map((line) => line.rawSku)).size !== lines.length) throw new Error('Aynı hammaddeyi birden fazla satıra eklemeyin.');
  await api('/api/recipes', 'POST', { finishedSku: $('#recipeProduct').value, revision: $('#recipeRevision').value, lines });
  editRecipe();
  await reload('Reçete kaydedildi ve aktif hale getirildi.');
}

window.addEventListener('unhandledrejection', (event) => { event.preventDefault(); showError(event.reason); });

async function startCloudOperations() {
  bindEvents();
  try { await reload(); } catch (error) { showError(error); }
}

if (window.yarnConnected) startCloudOperations();
window.addEventListener('yarn-ready', startCloudOperations);
