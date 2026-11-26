const state = { data: null, transferDetail: null };

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const formatKg = (value) => `${Number(value || 0).toLocaleString('tr-TR', { maximumFractionDigits: 3 })} kg`;
const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#039;', '"': '&quot;' }[character]));

async function api(url, method = 'GET', data) {
  const response = await fetch(url, { method, cache: 'no-store', headers: data ? { 'Content-Type': 'application/json' } : {}, body: data ? JSON.stringify({ data }) : undefined });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.detail || 'İşlem gerçekleştirilemedi.');
  return payload.data;
}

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
  return;
  $('#labelLinks').innerHTML = state.data.workOrders.flatMap((wo) => Array.from({ length: Number(wo.team_count) }, (_, index) => ({ wo, no: index + 1 }))).length
    ? state.data.workOrders.flatMap((wo) => Array.from({ length: Number(wo.team_count) }, (_, index) => ({ wo, no: index + 1 }))).map(({ wo, no }) => `<div class="record"><div><div class="record-title">${wo.number} / Takım ${no}</div><div class="record-subtitle">${wo.finished_lot_code}</div></div><div class="record-actions"><a class="mini-button" href="#" data-team-label="${wo.id}" data-team-number="${no}">Etiketleri aç</a></div></div>`).join('') : '<p class="empty">Takım oluşturulduğunda etiket bağlantıları burada görünür.</p>';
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

function renderInventory() {
  const available = purchaseItems().filter((item) => item.active);
  $('#receiptItem').innerHTML = available.length ? `<option value="">Stok kartı seçin</option>${options(available, (item) => `${item.sku} — ${item.name}`, 'sku')}` : '<option value="">Hammadde veya ambalaj kartı yok — Tanımlar bölümünden ekleyin</option>';
  $('#stockTable').innerHTML = state.data.stockLots.map((lot) => `<tr><td>${lot.warehouse_code}</td><td><strong>${lot.sku}</strong><br><span class="note">${lot.item_name}</span></td><td>${lot.lot_code}</td><td>${lot.quality_grade === 'n/a' ? '—' : lot.quality_grade === 'first' ? '1. kalite' : '2. kalite'}</td><td class="right">${Number(lot.quantity).toLocaleString('tr-TR', { maximumFractionDigits: 3 })}</td><td>${state.data.items.find((item) => item.id === lot.item_id)?.uom || 'kg'}</td></tr>`).join('') || '<tr><td colspan="6" class="empty">Stok bulunamadı.</td></tr>';
}

function renderShipping() {
  $('#orderProduct').innerHTML = `<option value="">Seçin</option>${options(productItems(), (item) => `${item.sku} — ${item.name}`, 'sku')}`;
  const shipmentLines = state.data.orders.flatMap((order) => order.lines.map((line) => ({ ...line, orderNumber: order.number, customer: order.customer_name })));
  $('#shipmentLine').innerHTML = `<option value="">Seçin</option>${options(shipmentLines, (line) => `${line.orderNumber} · ${line.sku} · ${line.quality_grade === 'first' ? '1. kalite' : '2. kalite'} · kalan ${formatKg(line.requested_kg - line.shipped_kg)}`)}`;
  $('#orderList').innerHTML = state.data.orders.length ? state.data.orders.map((order) => `<div class="record"><div><div class="record-title">${order.number} — ${order.customer_name} <span class="status">${order.status}</span></div><div class="record-subtitle">${order.lines.map((line) => `${line.sku} / ${line.quality_grade === 'first' ? '1. kalite' : '2. kalite'}: ${formatKg(line.shipped_kg)} / ${formatKg(line.requested_kg)}`).join(' · ')}</div></div></div>`).join('') : '<p class="empty">Henüz satış siparişi yok.</p>';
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

function render() { renderSummary(); renderWorkOrders(); renderProduction(); renderQuality(); renderCartons(); renderInventory(); renderShipping(); renderDefinitions(); }

function parseLines(value) { return value.split(/\r?\n|,/).map((line) => line.trim()).filter(Boolean); }

function bindEvents() {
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
  $('#closeCartonForm').addEventListener('submit', closeCarton);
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
      ['defect_name', 'Hata'], ['resulting_grade', 'Kalite'], ['created_by', 'İşlemi yapan'], ['note', 'Not']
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
  const translated = new Set(['stage', 'result', 'resulting_grade', 'movement_type']);
  for (const [type, columns] of Object.entries(definitions)) {
    const panel = $(`[data-report="${type}"]`);
    panel.innerHTML = `<label>Raporda ara <input type="search"></label>
      <button type="button" class="button secondary">Raporu yenile</button>
      <p class="note" role="status"></p>
      <button type="button" class="button secondary" data-clear-filters>Filtreleri temizle</button>
      <div class="table-wrap"><table><thead><tr>${columns.map(([, label]) => `<th scope="col">${label}<br><select aria-label="${label} filtresi"><option value="">Tümü</option></select></th>`).join('')}</tr></thead><tbody></tbody></table></div>`;
    const search = panel.querySelector('input');
    const status = panel.querySelector('[role="status"]');
    const body = panel.querySelector('tbody');
    const filters = [...panel.querySelectorAll('thead select')];
    let records = [];
    const displayRows = () => records.map((record) => columns.map(([key]) => {
      const value = record[key];
      return String(translated.has(key) && Object.hasOwn(labels, value) ? labels[value] : value ?? '');
    }));
    const renderRows = () => {
      const query = search.value.trim().toLocaleLowerCase('tr');
      const matching = displayRows().filter((values) =>
        filters.every((filter, index) => !filter.value || filter.value === JSON.stringify(values[index])) &&
        values.some((value) => value.toLocaleLowerCase('tr').includes(query))
      );
      status.textContent = `${matching.length} / ${records.length} kayıt`;
      body.innerHTML = matching.map((values) => '<tr>' + values.map((value) => `<td>${escapeHtml(value)}</td>`).join('') + '</tr>').join('');
    };
    const loadReport = async () => {
      records = await api(`/api/reports/${type}`);
      const values = displayRows();
      filters.forEach((filter, index) => {
        const previous = filter.value;
        const distinct = [...new Set(values.map((entry) => entry[index]))];
        distinct.sort((a, b) => a.localeCompare(b, 'tr', { numeric: true }));
        filter.replaceChildren(new Option('Tümü', ''), ...distinct.map((value) => new Option(value || '(Boş)', JSON.stringify(value))));
        filter.value = distinct.some((value) => JSON.stringify(value) === previous) ? previous : '';
      });
      renderRows();
    };
    search.addEventListener('input', renderRows);
    filters.forEach((filter) => filter.addEventListener('change', renderRows));
    panel.querySelector('[data-clear-filters]').addEventListener('click', () => {
      search.value = '';
      filters.forEach((filter) => { filter.value = ''; });
      renderRows();
    });
    panel.querySelector('button').addEventListener('click', () => loadReport().catch(showError));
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
  await api(`/api/work-orders/${id}/transfers`, 'POST', { materialId: Number($('#transferMaterial').value), quantity: Number($('#transferQuantity').value), direction });
  $('#transferQuantity').value = ''; await reload('Depo hareketi kaydedildi.'); await loadWorkOrderDetail();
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
  if (teamNumber && workOrderId) await api(`/api/quality/sessions/${session.sessionId}/team-results`, 'POST', { workOrderId, teamNumber, result: $('#qualityTeamResult').value, defectCode: $('#qualityTeamDefect').value });
  if (input.length) {
  const results = input.map((line, index) => {
    const position = index + 1;
    return { ...line, sequenceNumber: stage === 'sock' && position >= standardPosition ? position + 1 : position };
  });
  await api(`/api/quality/sessions/${session.sessionId}/results`, 'POST', { results }); }
  event.target.reset(); $('#qualityResults').replaceChildren(); renderQuality(); await reload(`${session.code} kalite sonuçları kaydedildi.`);
}

async function createCarton(event) { event.preventDefault(); const workOrder = workOrderById($('#cartonWorkOrder').value); if (!workOrder) throw new Error('İş emri seçin.'); const result = await api('/api/cartons', 'POST', { productSku: workOrder.sku, finishedLot: workOrder.finished_lot_code, qualityGrade: $('#cartonGrade').value }); await reload(`${result.barcode} açık koli oluşturuldu.`); $('#openCarton').value = result.cartonId; $('#closeCarton').value = result.cartonId; }
async function addCartonBobbins(event) { event.preventDefault(); const carton = $('#openCarton').selectedOptions[0]?.textContent.split(' — ')[0]; if (!carton) throw new Error('Açık koli seçin.'); await api(`/api/cartons/${carton}/bobbins`, 'POST', { barcodes: parseLines($('#cartonBobbins').value) }); $('#cartonBobbins').value = ''; await reload('Bobinler koliye eklendi.'); }
async function closeCarton(event) { event.preventDefault(); const carton = $('#closeCarton').selectedOptions[0]?.textContent.split(' — ')[0]; if (!carton) throw new Error('Açık koli seçin.'); const result = await api(`/api/cartons/${carton}/close`, 'POST', { tareWeightKg: Number($('#cartonTare').value), netWeightKg: Number($('#cartonNet').value), grossWeightKg: Number($('#cartonGross').value) }); event.target.reset(); await reload('Koli kapatıldı ve mamul stok kaydı yapıldı.'); window.open(result.labelUrl, '_blank'); }
async function saveReceipt(event) { event.preventDefault(); await api('/api/purchase-receipts', 'POST', { itemSku: $('#receiptItem').value, lotCode: $('#receiptLot').value, supplierLotCode: $('#receiptSupplierLot').value, quantity: Number($('#receiptQty').value), receiptNo: $('#receiptNo').value }); event.target.reset(); await reload('Satın alma kabulü stoğa işlendi.'); }
async function createOrder(event) { event.preventDefault(); const result = await api('/api/sales-orders', 'POST', { customerName: $('#orderCustomer').value, lines: [{ productSku: $('#orderProduct').value, qualityGrade: $('#orderGrade').value, requestedKg: Number($('#orderQty').value) }] }); event.target.reset(); await reload(`${result.number} siparişi oluşturuldu.`); }
async function shipOrder(event) { event.preventDefault(); await api(`/api/sales-order-lines/${$('#shipmentLine').value}/ship`, 'POST', { cartonBarcodes: parseLines($('#shipmentCartons').value) }); event.target.reset(); await reload('Sevkiyat kaydedildi.'); }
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
  const item = event.target.closest('[data-edit-item]');
  if (item) return editItem(state.data.items.find((entry) => entry.id === Number(item.dataset.editItem)));
  const recipe = event.target.closest('[data-edit-recipe]');
  if (recipe) return editRecipe(state.data.recipes.find((entry) => entry.id === Number(recipe.dataset.editRecipe)));
  const transfer = event.target.closest('[data-transfer-team]');
  if (transfer) {
    const result = await api('/api/quality/transfers', 'POST', { teamId: Number(transfer.dataset.transferTeam) });
    toast(result.message); return;
  }
  const cancel = event.target.closest('[data-cancel-carton]'); if (cancel) { if (!confirm(`${cancel.dataset.cancelCarton} kolisini bozmak istiyor musunuz? Eski ambalajlar fire olacaktır.`)) return; await api(`/api/cartons/${cancel.dataset.cancelCarton}/cancel`, 'POST', { reason: 'Yeniden paketleme' }); return reload('Koli iptal edildi; bobinler yeniden kolilemeye açıldı.'); }
  const detail = event.target.closest('[data-wo-detail]'); if (detail) { $('#transferWorkOrder').value = detail.dataset.woDetail; await loadWorkOrderDetail(); document.querySelector('[data-view="workorders"]').click(); }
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
  $('#labelLinks').innerHTML = workOrder.teams.map((team) => `<div class="record"><div><div class="record-title">Takım ${team.team_number}</div><div class="record-subtitle">${team.bobbin_count} bobin</div></div><div class="record-actions"><a class="mini-button" target="_blank" href="/labels/team/${team.id}">Barkodları göster / yazdır</a><button class="mini-button" type="button" data-transfer-team="${team.id}">Tefrike gönder</button></div></div>`).join('') || '<p class="empty">Bu iş emrinde takım yok.</p>';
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
}

async function saveRecipe(event) {
  event.preventDefault();
  const lines = $$('#recipeLines .allocation-line').map((line) => ({ rawSku: line.querySelector('.recipe-raw').value, gramsPerKg: Number(line.querySelector('.recipe-grams').value) }));
  if (!lines.length || Math.abs(lines.reduce((sum, line) => sum + line.gramsPerKg, 0) - 1000) > 0.001) throw new Error('Reçete toplamı 1.000 gram olmalıdır.');
  if (new Set(lines.map((line) => line.rawSku)).size !== lines.length) throw new Error('Aynı hammaddeyi birden fazla satıra eklemeyin.');
  await api('/api/recipes', 'POST', { finishedSku: $('#recipeProduct').value, revision: $('#recipeRevision').value, lines });
  editRecipe();
  await reload('Reçete kaydedildi ve aktif hale getirildi.');
}
window.addEventListener('unhandledrejection', (event) => { event.preventDefault(); showError(event.reason); });

(async function start() { bindEvents(); try { await reload(); } catch (error) { showError(error); } })();
