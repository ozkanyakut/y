import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  connectAuthEmulator,
} from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js';
import {
  getFirestore,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  runTransaction,
  writeBatch,
  connectFirestoreEmulator,
} from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';

const el = (id) => document.getElementById(id);
const round3 = (n) => Math.round(Number(n) * 1000) / 1000;
const utcNow = () => new Date().toISOString().slice(0, 19) + '+00:00';
const todayStamp = () => {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
};
const lotKey = (itemId, lotCode, qualityGrade, warehouseId) =>
  `${itemId}__${String(lotCode).replaceAll('/', '_')}__${String(qualityGrade).replaceAll('/', '_')}__${warehouseId}`;

function setAuthStatus(message, isError = false) {
  const node = el('authStatus');
  if (!node) return;
  node.textContent = message;
  node.className = `auth-status${isError ? ' error' : ''}`;
}

// Rewrite /labels/... URLs to /labels.html?path=...
const labelUrl = (url) =>
  typeof url === 'string' && url.startsWith('/labels/')
    ? `/labels.html?path=${encodeURIComponent(url)}`
    : url;

const originalOpen = window.open.bind(window);
window.open = (url, ...args) => originalOpen(labelUrl(url), ...args);
document.addEventListener(
  'click',
  (event) => {
    const link = event.target.closest('a[href^="/labels/"]');
    if (link) link.href = labelUrl(link.getAttribute('href'));
  },
  true
);

// Initialize Firebase from Hosting's auto-injected /__/firebase/init.json
const configResponse = await fetch('/__/firebase/init.json');
if (!configResponse.ok) {
  setAuthStatus('Firebase Hosting yapılandırması (/__/firebase/init.json) bulunamadı.', true);
  throw new Error('Firebase Hosting yapılandırması bulunamadı.');
}
const firebaseConfig = await configResponse.json();
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
}

const countersRef = () => doc(db, 'meta', 'counters');

async function getAll(colName) {
  const snap = await getDocs(collection(db, colName));
  return snap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
}

async function queryEq(colName, field, value) {
  const snap = await getDocs(query(collection(db, colName), where(field, '==', value)));
  return snap.docs.map((d) => ({ ...d.data(), _docId: d.id }));
}

async function allocateIds(requests) {
  return runTransaction(db, async (tx) => {
    const snap = await tx.get(countersRef());
    const current = snap.exists() ? { ...snap.data() } : { seeded: true };
    const allocated = {};
    for (const [key, count] of Object.entries(requests)) {
      const prev = Number(current[key] || 0);
      allocated[key] = prev + 1;
      current[key] = prev + count;
    }
    tx.set(countersRef(), current);
    return allocated;
  });
}

async function ensureSeeded() {
  const snap = await getDoc(countersRef());
  if (snap.exists() && snap.data().seeded === true) return;

  const now = utcNow();
  const batch = writeBatch(db);

  const warehouses = [
    { id: 1, code: 'HAM', name: 'Hammadde Deposu', warehouse_type: 'raw', active: 1 },
    { id: 2, code: 'ISL', name: 'İşletme Deposu', warehouse_type: 'production', active: 1 },
    { id: 3, code: 'MAM', name: 'Mamul Deposu', warehouse_type: 'finished', active: 1 },
  ];
  for (const w of warehouses) {
    batch.set(doc(db, 'warehouses', w.code), w);
  }

  const items = [
    { id: 1, sku: 'HAM-001', name: 'POY Ana İplik', category: 'raw_material', uom: 'kg', active: 1, created_at: now },
    { id: 2, sku: 'HAM-002', name: 'PES Ana İplik', category: 'raw_material', uom: 'kg', active: 1, created_at: now },
    { id: 3, sku: 'AMB-BOBIN', name: 'Karton Masura', category: 'packaging', uom: 'adet', active: 1, created_at: now },
    { id: 4, sku: 'AMB-KUTU', name: 'Koli Kutusu', category: 'packaging', uom: 'adet', active: 1, created_at: now },
    { id: 5, sku: 'AMB-POS', name: 'Ambalaj Poşeti', category: 'packaging', uom: 'adet', active: 1, created_at: now },
    { id: 6, sku: 'AMB-ETIKET', name: 'Koli Barkod Etiketi', category: 'packaging', uom: 'adet', active: 1, created_at: now },
    { id: 7, sku: 'IPLIK-001', name: 'Tekstüre İplik 150D', category: 'finished_good', uom: 'kg', active: 1, created_at: now },
  ];
  for (const item of items) {
    batch.set(doc(db, 'items', String(item.id)), item);
  }

  batch.set(doc(db, 'recipes', '1'), {
    id: 1,
    finished_item_id: 7,
    revision: 'R1',
    active: 1,
    lines: [
      { raw_item_id: 1, sku: 'HAM-001', name: 'POY Ana İplik', grams_per_kg: 150 },
      { raw_item_id: 2, sku: 'HAM-002', name: 'PES Ana İplik', grams_per_kg: 850 },
    ],
    created_at: now,
  });

  const packagingRules = [
    { id: 1, finished_item_id: 7, packaging_item_id: 3, consumption_basis: 'per_bobbin', quantity: 1, active: 1 },
    { id: 2, finished_item_id: 7, packaging_item_id: 4, consumption_basis: 'per_carton', quantity: 1, active: 1 },
    { id: 3, finished_item_id: 7, packaging_item_id: 5, consumption_basis: 'per_bobbin', quantity: 1, active: 1 },
    { id: 4, finished_item_id: 7, packaging_item_id: 6, consumption_basis: 'per_carton', quantity: 1, active: 1 },
  ];
  for (const rule of packagingRules) {
    batch.set(doc(db, 'packaging_rules', String(rule.id)), rule);
  }

  const defectCodes = [
    { id: 1, code: 'BOYA_FARKI', name: 'Boya alma farkı', stage: 'sock', default_grade: 'second', active: 1 },
    { id: 2, code: 'TON_FARKI', name: 'Renk tonu farkı', stage: 'both', default_grade: 'second', active: 1 },
    { id: 3, code: 'SARIM_HATASI', name: 'Sarim hatası', stage: 'sorting', default_grade: 'second', active: 1 },
    { id: 4, code: 'GORSEL_KUSUR', name: 'Görsel kusur', stage: 'sorting', default_grade: 'second', active: 1 },
  ];
  for (const d of defectCodes) {
    batch.set(doc(db, 'defect_codes', d.code), d);
  }

  const seedLots = [
    { id: 1, item: items[0], lot: 'LOT-POY-001', qty: 2000, sup: 'SUP-POY-778' },
    { id: 2, item: items[1], lot: 'LOT-PES-001', qty: 12000, sup: 'SUP-PES-334' },
    { id: 3, item: items[2], lot: 'AMB-2026-01', qty: 3000, sup: 'AMB-2026-01' },
    { id: 4, item: items[3], lot: 'AMB-2026-01', qty: 500, sup: 'AMB-2026-01' },
    { id: 5, item: items[4], lot: 'AMB-2026-01', qty: 500, sup: 'AMB-2026-01' },
    { id: 6, item: items[5], lot: 'AMB-2026-01', qty: 1000, sup: 'AMB-2026-01' },
  ];
  for (const s of seedLots) {
    const key = lotKey(s.item.id, s.lot, 'n/a', 1);
    batch.set(doc(db, 'stock_lots', key), {
      id: s.id,
      item_id: s.item.id,
      lot_code: s.lot,
      supplier_lot_code: s.sup,
      quality_grade: 'n/a',
      warehouse_id: 1,
      quantity: s.qty,
      created_at: now,
    });
    batch.set(doc(db, 'stock_movements', String(s.id)), {
      id: s.id,
      stock_lot_id: s.id,
      item_id: s.item.id,
      sku: s.item.sku,
      item_name: s.item.name,
      uom: s.item.uom,
      lot_code: s.lot,
      warehouse_id: 1,
      warehouse_name: 'Hammadde Deposu',
      quantity_delta: s.qty,
      movement_type: 'purchase_receipt',
      reference_type: 'seed',
      reference_id: 'initial-data',
      note: null,
      actor: 'system',
      created_at: now,
    });
  }

  batch.set(countersRef(), {
    seeded: true,
    warehouses: 3,
    items: 7,
    recipes: 1,
    packaging_rules: 4,
    defect_codes: 4,
    stock_lots: 6,
    stock_movements: 6,
    work_orders: 0,
    work_order_materials: 0,
    teams: 0,
    bobbins: 0,
    quality_sessions: 0,
    quality_results: 0,
    cartons: 0,
    sales_orders: 0,
    sales_order_lines: 0,
    shipment_lines: 0,
    packaging_waste: 0,
    partners: 0,
    purchase_orders: 0,
    purchase_order_lines: 0,
    purchase_receipts: 0,
    warehouse_transfers: 0,
    sales_shipments: 0,
  });

  await batch.commit();
}

// Helper: change stock atomically inside a batch or standalone
async function applyStockChange({
  item,
  lotCode,
  warehouse,
  qualityGrade,
  delta,
  movementType,
  referenceType,
  referenceId,
  actor,
  supplierLotCode = null,
  note = null,
}) {
  const key = lotKey(item.id, lotCode, qualityGrade, warehouse.id);
  const ref = doc(db, 'stock_lots', key);
  const now = utcNow();

  return runTransaction(db, async (tx) => {
    const [lotSnap, cntSnap] = await Promise.all([tx.get(ref), tx.get(countersRef())]);
    const counters = cntSnap.exists() ? { ...cntSnap.data() } : { seeded: true };

    let stockLotId;
    let currentQty;
    if (!lotSnap.exists()) {
      if (delta < 0) throw new Error('Stok lotu bulunamadı veya yeterli stok yok.');
      stockLotId = Number(counters.stock_lots || 0) + 1;
      counters.stock_lots = stockLotId;
      currentQty = 0;
    } else {
      stockLotId = lotSnap.data().id;
      currentQty = Number(lotSnap.data().quantity);
    }

    const newQty = round3(currentQty + delta);
    if (newQty < -0.0001) {
      throw new Error('Bu hareket stok miktarını sıfırın altına indirir.');
    }

    const moveId = Number(counters.stock_movements || 0) + 1;
    counters.stock_movements = moveId;

    if (!lotSnap.exists()) {
      tx.set(ref, {
        id: stockLotId,
        item_id: item.id,
        lot_code: lotCode,
        supplier_lot_code: supplierLotCode,
        quality_grade: qualityGrade,
        warehouse_id: warehouse.id,
        quantity: Math.max(0, newQty),
        created_at: now,
      });
    } else {
      tx.update(ref, { quantity: Math.max(0, newQty) });
    }

    tx.set(doc(db, 'stock_movements', String(moveId)), {
      id: moveId,
      stock_lot_id: stockLotId,
      item_id: item.id,
      sku: item.sku,
      item_name: item.name,
      uom: item.uom,
      lot_code: lotCode,
      warehouse_id: warehouse.id,
      warehouse_name: warehouse.name,
      quantity_delta: round3(delta),
      movement_type: movementType,
      reference_type: referenceType,
      reference_id: String(referenceId),
      note: note || null,
      actor: String(actor || 'Sistem'),
      created_at: now,
    });

    tx.set(countersRef(), counters);
    return stockLotId;
  });
}

async function ensurePackagingRulesForProduct(productId) {
  const [items, existingRules] = await Promise.all([
    getAll('items'),
    queryEq('packaging_rules', 'finished_item_id', productId),
  ]);
  const existingPkgIds = new Set(existingRules.map((r) => r.packaging_item_id));
  const standardSkus = new Set(['AMB-BOBIN', 'AMB-POS', 'AMB-KUTU', 'AMB-ETIKET']);
  const missing = items.filter(
    (i) => i.category === 'packaging' && i.active === 1 && standardSkus.has(i.sku) && !existingPkgIds.has(i.id)
  );
  if (!missing.length) return existingRules;

  const { packaging_rules: startId } = await allocateIds({ packaging_rules: missing.length });
  const batch = writeBatch(db);
  const created = [];
  missing.forEach((pkg, idx) => {
    const rule = {
      id: startId + idx,
      finished_item_id: productId,
      packaging_item_id: pkg.id,
      consumption_basis: pkg.sku === 'AMB-BOBIN' || pkg.sku === 'AMB-POS' ? 'per_bobbin' : 'per_carton',
      quantity: 1,
      active: 1,
    };
    batch.set(doc(db, 'packaging_rules', String(rule.id)), rule);
    created.push(rule);
  });
  await batch.commit();
  return [...existingRules, ...created];
}

// =========================================================================
// Route Handlers (100% parity with app/main.py)
// =========================================================================

async function handleBootstrap() {
  const [
    items,
    warehouses,
    stockLots,
    recipes,
    workOrders,
    teams,
    bobbins,
    cartons,
    orders,
    defectCodes,
    partners,
    purchaseOrders,
    purchaseReceipts,
    warehouseTransfers,
    salesShipments,
  ] = await Promise.all([
    getAll('items'),
    getAll('warehouses'),
    getAll('stock_lots'),
    getAll('recipes'),
    getAll('work_orders'),
    getAll('teams'),
    getAll('bobbins'),
    getAll('cartons'),
    getAll('sales_orders'),
    getAll('defect_codes'),
    getAll('partners'),
    getAll('purchase_orders'),
    getAll('purchase_receipts'),
    getAll('warehouse_transfers'),
    getAll('sales_shipments'),
  ]);

  const itemById = new Map(items.map((i) => [i.id, i]));
  const whById = new Map(warehouses.map((w) => [w.id, w]));

  items.sort((a, b) => a.category.localeCompare(b.category) || a.sku.localeCompare(b.sku));
  warehouses.sort((a, b) => a.id - b.id);

  const activeStockLots = stockLots
    .filter((sl) => Number(sl.quantity) > 0)
    .map((sl) => {
      const item = itemById.get(sl.item_id) || {};
      const wh = whById.get(sl.warehouse_id) || {};
      return {
        ...sl,
        sku: item.sku || '',
        item_name: item.name || '',
        category: item.category || '',
        warehouse_code: wh.code || '',
        warehouse_name: wh.name || '',
      };
    })
    .sort((a, b) => a.sku.localeCompare(b.sku) || a.lot_code.localeCompare(b.lot_code));

  const enrichedRecipes = recipes
    .map((r) => {
      const prod = itemById.get(r.finished_item_id) || {};
      return { ...r, sku: prod.sku || '', name: prod.name || '' };
    })
    .sort((a, b) => a.sku.localeCompare(b.sku) || b.id - a.id);

  const teamCountByWo = new Map();
  for (const t of teams) teamCountByWo.set(t.work_order_id, (teamCountByWo.get(t.work_order_id) || 0) + 1);
  const bobbinCountByWo = new Map();
  let readyBobbins = 0;
  for (const b of bobbins) {
    bobbinCountByWo.set(b.work_order_id, (bobbinCountByWo.get(b.work_order_id) || 0) + 1);
    if (b.status === 'ready_to_pack') readyBobbins += 1;
  }

  const enrichedWorkOrders = workOrders
    .map((wo) => {
      const prod = itemById.get(wo.product_item_id) || {};
      return {
        ...wo,
        sku: prod.sku || '',
        product_name: prod.name || '',
        team_count: teamCountByWo.get(wo.id) || 0,
        bobbin_count: bobbinCountByWo.get(wo.id) || 0,
      };
    })
    .sort((a, b) => b.id - a.id);

  const enrichedCartons = cartons
    .map((c) => {
      const prod = itemById.get(c.product_item_id) || {};
      const wh = whById.get(c.warehouse_id) || {};
      return {
        ...c,
        sku: prod.sku || '',
        product_name: prod.name || '',
        warehouse_code: wh.code || '',
        bobbin_count: Array.isArray(c.bobbin_barcodes) ? c.bobbin_barcodes.length : 0,
      };
    })
    .sort((a, b) => b.id - a.id);

  const enrichedOrders = orders
    .map((o) => ({
      ...o,
      lines: (o.lines || []).map((l) => {
        const prod = itemById.get(l.product_item_id) || {};
        return { ...l, sku: prod.sku || '', product_name: prod.name || '' };
      }),
    }))
    .sort((a, b) => b.id - a.id);

  defectCodes.sort((a, b) => a.stage.localeCompare(b.stage) || a.code.localeCompare(b.code));

  const finishedWhIds = new Set(warehouses.filter((w) => w.warehouse_type === 'finished').map((w) => w.id));
  const finishedKg = round3(
    stockLots.filter((sl) => finishedWhIds.has(sl.warehouse_id)).reduce((s, sl) => s + Number(sl.quantity || 0), 0)
  );

  const enrichedPurchaseOrders = purchaseOrders
    .map((po) => ({
      ...po,
      lines: (po.lines || []).map((l) => {
        const item = itemById.get(l.item_id) || {};
        return { ...l, sku: item.sku || '', item_name: item.name || '', uom: item.uom || '' };
      }),
    }))
    .sort((a, b) => b.id - a.id);

  partners.sort((a, b) => a.code.localeCompare(b.code, 'tr'));
  purchaseReceipts.sort((a, b) => b.id - a.id);
  warehouseTransfers.sort((a, b) => b.id - a.id);
  salesShipments.sort((a, b) => b.id - a.id);

  return {
    summary: {
      work_orders: workOrders.filter((wo) => wo.status !== 'closed').length,
      open_cartons: cartons.filter((c) => ['open', 'closed', 'reserved'].includes(c.status)).length,
      ready_bobbins: readyBobbins,
      finished_kg: finishedKg,
    },
    items,
    warehouses,
    stockLots: activeStockLots,
    recipes: enrichedRecipes,
    workOrders: enrichedWorkOrders,
    cartons: enrichedCartons,
    orders: enrichedOrders,
    defectCodes,
    partners,
    purchaseOrders: enrichedPurchaseOrders,
    purchaseReceipts,
    warehouseTransfers,
    salesShipments,
  };
}

async function handleStockReport() {
  const moves = await getAll('stock_movements');
  moves.sort((a, b) => b.id - a.id);
  return moves.map((m) => ({
    created_at: m.created_at,
    sku: m.sku,
    name: m.item_name,
    lot_code: m.lot_code,
    warehouse: m.warehouse_name,
    movement_type: m.movement_type,
    quantity_delta: m.quantity_delta,
    uom: m.uom,
    reference_id: m.reference_id,
    actor: m.actor,
    note: m.note,
  }));
}

async function handleQualityReport() {
  const [results, bobbins] = await Promise.all([
    getAll('quality_results'),
    getAll('bobbins'),
  ]);
  const bobbinByBarcode = new Map(bobbins.map((b) => [b.barcode, b]));
  results.sort((a, b) => b.session_id - a.session_id || (a.sequence_number || a.id) - (b.sequence_number || b.id));
  return results.map((r) => {
    const bob = bobbinByBarcode.get(r.barcode);
    const currentGrade = bob ? (bob.last_quality_grade || bob.quality_grade) : r.resulting_grade;
    return {
      created_at: r.created_at,
      code: r.session_code,
      stage: r.stage,
      number: r.work_order_number,
      team_number: r.team_number,
      barcode: r.barcode,
      cart_code: r.cart_code,
      standard_bobbin_barcode: r.standard_bobbin_barcode,
      standard_sequence_number: r.standard_sequence_number,
      sequence_number: r.sequence_number || null,
      result: r.result,
      defect_code: r.defect_code,
      defect_name: r.defect_name,
      resulting_grade: r.resulting_grade,
      last_quality_grade: currentGrade,
      created_by: r.created_by,
      note: r.note,
    };
  });
}

async function handleGetBobbin(barcode) {
  const code = String(barcode || '').trim().toUpperCase();
  if (!code) throw new Error('Bobin barkodu boş olamaz.');
  const snap = await getDoc(doc(db, 'bobbins', code));
  if (!snap.exists()) throw new Error(`${code} bobini bulunamadı.`);
  const b = snap.data();
  const itemSnap = await getDoc(doc(db, 'items', String(b.product_item_id)));
  const item = itemSnap.exists() ? itemSnap.data() : {};
  return {
    ...b,
    sku: item.sku || '',
    product_name: item.name || '',
    last_quality_grade: b.last_quality_grade || b.quality_grade,
    last_quality_stage: b.last_quality_stage || null,
    last_quality_at: b.last_quality_at || null,
  };
}

async function handleTeamProgress() {
  const [teams, workOrders, bobbins, cartons] = await Promise.all([
    getAll('teams'),
    getAll('work_orders'),
    getAll('bobbins'),
    getAll('cartons'),
  ]);
  const woById = new Map(workOrders.map((w) => [w.id, w]));
  const cartonStatusById = new Map(cartons.map((c) => [c.id, c.status]));
  const statsByTeam = new Map();

  for (const b of bobbins) {
    if (!statsByTeam.has(b.team_id)) {
      statsByTeam.set(b.team_id, { total: 0, produced: 0, sock: 0, sorting: 0, ready: 0, open_carton: 0, packed: 0, shipped: 0 });
    }
    const s = statsByTeam.get(b.team_id);
    s.total += 1;
    if (b.status === 'produced') s.produced += 1;
    else if (b.status === 'sock_test') s.sock += 1;
    else if (b.status === 'awaiting_tefrik') s.sorting += 1;
    else if (b.status === 'ready_to_pack') s.ready += 1;
    else if (b.status === 'packed') {
      const cStatus = cartonStatusById.get(b.carton_id);
      if (cStatus === 'open') s.open_carton += 1;
      else if (cStatus === 'closed' || cStatus === 'reserved') s.packed += 1;
    } else if (b.status === 'shipped') s.shipped += 1;
  }

  return teams
    .map((t) => {
      const wo = woById.get(t.work_order_id) || {};
      const s = statsByTeam.get(t.id) || { total: 0, produced: 0, sock: 0, sorting: 0, ready: 0, open_carton: 0, packed: 0, shipped: 0 };
      return {
        work_order_id: t.work_order_id,
        number: wo.number || '',
        machine_code: wo.machine_code || '',
        team_number: t.team_number,
        ...s,
      };
    })
    .sort((a, b) => b.work_order_id - a.work_order_id || a.team_number - b.team_number);
}

async function handleCreateItem(data) {
  const sku = String(data.sku || '').trim().toUpperCase();
  const name = String(data.name || '').trim();
  const category = data.category;
  const uom = String(data.uom || 'kg').trim();
  if (!sku || !name || !['raw_material', 'packaging', 'finished_good'].includes(category)) {
    throw new Error('Stok kodu, ad ve geçerli stok türü zorunludur.');
  }
  const existing = await queryEq('items', 'sku', sku);
  if (existing.length) throw new Error('Stok kodu zaten kullanılıyor.');

  const { items: id } = await allocateIds({ items: 1 });
  const batch = writeBatch(db);
  batch.set(doc(db, 'items', String(id)), {
    id,
    sku,
    name,
    category,
    uom,
    active: 1,
    created_at: utcNow(),
  });
  await batch.commit();
  return { message: 'Stok kartı oluşturuldu.' };
}

async function handleUpdateItem(itemId, data) {
  const id = Number(itemId);
  const name = String(data.name || '').trim();
  const category = data.category;
  const uom = String(data.uom || '').trim();
  if (!name || !uom || !['raw_material', 'packaging', 'finished_good'].includes(category)) {
    throw new Error('Ad, birim ve geçerli stok türü zorunludur.');
  }
  const ref = doc(db, 'items', String(id));
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Stok kartı bulunamadı.');
  const item = snap.data();
  if (data.sku && String(data.sku).trim().toUpperCase() !== item.sku) {
    throw new Error('Stok kodu değiştirilemez.');
  }
  if (category !== item.category || uom !== item.uom) {
    const [lots, recipes, rules, orders] = await Promise.all([
      queryEq('stock_lots', 'item_id', id),
      getAll('recipes'),
      getAll('packaging_rules'),
      getAll('sales_orders'),
    ]);
    const used =
      lots.length > 0 ||
      recipes.some((r) => r.finished_item_id === id || (r.lines || []).some((l) => l.raw_item_id === id)) ||
      rules.some((r) => r.finished_item_id === id || r.packaging_item_id === id) ||
      orders.some((o) => (o.lines || []).some((l) => l.product_item_id === id));
    if (used) {
      throw new Error('İşlem görmüş kartın türü veya birimi değiştirilemez. Kart adını düzenleyebilirsiniz.');
    }
  }
  const batch = writeBatch(db);
  batch.update(ref, { name, category, uom });
  await batch.commit();
  return { message: 'Stok kartı güncellendi.' };
}

async function handleCreateRecipe(data) {
  const lines = data.lines || [];
  const finishedSku = String(data.finishedSku || '').trim().toUpperCase();
  const items = await getAll('items');
  const itemBySku = new Map(items.filter((i) => i.active === 1).map((i) => [i.sku, i]));
  const product = itemBySku.get(finishedSku);
  if (!product) throw new Error(`'${finishedSku}' stok kartı bulunamadı.`);
  if (product.category !== 'finished_good') throw new Error('Reçete yalnız mamul stok kartı için tanımlanabilir.');
  if (!lines.length) throw new Error('En az bir reçete satırı girilmelidir.');

  const normalized = [];
  for (const l of lines) {
    const rawSku = String(l.rawSku || '').trim().toUpperCase();
    const raw = itemBySku.get(rawSku);
    const grams = Number(l.gramsPerKg || 0);
    if (!raw || raw.category !== 'raw_material' || grams <= 0) {
      throw new Error('Reçete yalnız hammadde satırlarından oluşur.');
    }
    normalized.push({ raw_item_id: raw.id, sku: raw.sku, name: raw.name, grams_per_kg: grams });
  }
  const totalGrams = normalized.reduce((s, l) => s + l.grams_per_kg, 0);
  if (Math.abs(totalGrams - 1000) > 0.01) throw new Error('Reçete satırları toplamı 1.000 gram olmalıdır.');
  const revision = String(data.revision || 'R1').trim().toUpperCase();
  if (!revision) throw new Error('Reçete sürümü zorunludur.');
  if (new Set(normalized.map((l) => l.raw_item_id)).size !== normalized.length) {
    throw new Error('Aynı hammadde reçeteye birden fazla eklenemez.');
  }

  const existing = await queryEq('recipes', 'finished_item_id', product.id);
  if (existing.some((r) => r.revision === revision)) {
    throw new Error('Bu mamul için aynı reçete sürümü mevcut. Yeni bir sürüm girin.');
  }

  const { recipes: recipeId } = await allocateIds({ recipes: 1 });
  const batch = writeBatch(db);
  for (const old of existing) {
    if (old.active === 1) batch.update(doc(db, 'recipes', String(old.id)), { active: 0 });
  }
  batch.set(doc(db, 'recipes', String(recipeId)), {
    id: recipeId,
    finished_item_id: product.id,
    revision,
    active: 1,
    lines: normalized,
    created_at: utcNow(),
  });
  await batch.commit();
  return { message: 'Reçete kaydedildi.' };
}

async function handlePurchaseReceipt(data) {
  const quantity = Number(data.quantity || 0);
  if (quantity <= 0) throw new Error('Miktar sıfırdan büyük olmalıdır.');
  const partnerId = Number(data.partnerId || 0);
  if (!partnerId) throw new Error('Tedarikçi cari seçilmelidir.');

  const itemSku = String(data.itemSku || '').trim().toUpperCase();
  const whCode = String(data.warehouseCode || 'HAM').trim().toUpperCase();
  const lotCode = String(data.lotCode || '').trim().toUpperCase();
  if (!lotCode) throw new Error('Tedarikçi lotu / iç lot numarası zorunludur.');

  const [partnerSnap, matchedItems, whSnap] = await Promise.all([
    getDoc(doc(db, 'partners', String(partnerId))),
    queryEq('items', 'sku', itemSku),
    getDoc(doc(db, 'warehouses', whCode)),
  ]);
  if (!partnerSnap.exists() || partnerSnap.data().active !== 1) throw new Error('Seçilen tedarikçi cari bulunamadı.');
  const partner = partnerSnap.data();
  if (!['supplier', 'both'].includes(partner.partner_type)) {
    throw new Error('Satın alma girişi yalnız tedarikçi carisi ile yapılabilir.');
  }

  const item = matchedItems.find((i) => i.active === 1);
  if (!item) throw new Error(`'${itemSku}' stok kartı bulunamadı.`);
  if (item.category === 'finished_good') throw new Error('Satın alma kabulü mamul için kullanılamaz.');
  if (!whSnap.exists()) throw new Error(`'${whCode}' depo kodu bulunamadı.`);
  const warehouse = whSnap.data();

  let po = null;
  let poLine = null;
  const poLineId = data.purchaseOrderLineId ? Number(data.purchaseOrderLineId) : null;
  if (poLineId) {
    const allPos = await getAll('purchase_orders');
    po = allPos.find((p) => (p.lines || []).some((l) => l.id === poLineId));
    if (!po) throw new Error('Seçilen satın alma sipariş satırı bulunamadı.');
    if (po.status === 'cancelled') throw new Error('İptal edilmiş satın alma siparişine giriş yapılamaz.');
    poLine = po.lines.find((l) => l.id === poLineId);
    if (poLine.item_id !== item.id) throw new Error('Seçilen stok kartı satın alma sipariş satırıyla uyuşmuyor.');
    if (po.partner_id !== partner.id) throw new Error('Seçilen tedarikçi cari satın alma siparişiyle uyuşmuyor.');
  }

  const { purchase_receipts: receiptId } = await allocateIds({ purchase_receipts: 1 });
  const receiptNo = `SG-${todayStamp()}-${String(receiptId).padStart(5, '0')}`;
  const actor = String(data.actor || 'Satın alma');
  const supplierLotCode = String(data.supplierLotCode || lotCode).trim();
  const note = String(data.note || '').trim() || null;

  await applyStockChange({
    item,
    lotCode,
    warehouse,
    qualityGrade: 'n/a',
    delta: quantity,
    movementType: 'purchase_receipt',
    referenceType: 'purchase_receipt',
    referenceId: receiptNo,
    actor,
    supplierLotCode,
    note: note || `${partner.code} - ${partner.name}`,
  });

  const batch = writeBatch(db);
  batch.set(doc(db, 'purchase_receipts', String(receiptId)), {
    id: receiptId,
    receipt_no: receiptNo,
    partner_id: partner.id,
    partner_code: partner.code,
    partner_name: partner.name,
    purchase_order_id: po ? po.id : null,
    purchase_order_number: po ? po.number : null,
    purchase_order_line_id: poLine ? poLine.id : null,
    item_id: item.id,
    sku: item.sku,
    item_name: item.name,
    uom: item.uom,
    lot_code: lotCode,
    supplier_lot_code: supplierLotCode,
    warehouse_id: warehouse.id,
    warehouse_code: warehouse.code,
    quantity,
    note,
    actor,
    created_at: utcNow(),
  });

  if (po && poLine) {
    const updatedLines = po.lines.map((l) =>
      l.id === poLine.id ? { ...l, received_qty: round3(Number(l.received_qty || 0) + quantity) } : l
    );
    const allReceived = updatedLines.every((l) => Number(l.received_qty || 0) >= Number(l.requested_qty));
    batch.update(doc(db, 'purchase_orders', String(po.id)), {
      lines: updatedLines,
      status: allReceived ? 'received' : 'partially_received',
    });
  }
  await batch.commit();
  return { message: `${receiptNo} satın alma giriş fişi kaydedildi.`, receiptNo };
}

async function handleCreateWorkOrder(data) {
  const planned = Number(data.plannedQtyKg || 0);
  const machine = String(data.machineCode || '').trim().toUpperCase();
  const allocations = data.materialAllocations || [];
  if (planned <= 0 || !machine) throw new Error('Makine ve planlanan kg zorunludur.');

  const productSku = String(data.productSku || '').trim().toUpperCase();
  const [items, recipes, stockLots, warehouses] = await Promise.all([
    getAll('items'),
    getAll('recipes'),
    getAll('stock_lots'),
    getAll('warehouses'),
  ]);
  const product = items.find((i) => i.sku === productSku && i.active === 1);
  if (!product) throw new Error(`'${productSku}' stok kartı bulunamadı.`);
  if (product.category !== 'finished_good') throw new Error('İş emri mamul stok kartı için açılmalıdır.');

  const recipe = recipes.filter((r) => r.finished_item_id === product.id && r.active === 1).sort((a, b) => b.id - a.id)[0];
  if (!recipe) throw new Error('Bu mamul için aktif reçete bulunamadı.');

  const allocBySku = new Map(allocations.map((e) => [String(e.rawSku || '').toUpperCase(), e]));
  const recipeSkus = new Set(recipe.lines.map((l) => l.sku));
  if (recipeSkus.size !== allocBySku.size || [...recipeSkus].some((s) => !allocBySku.has(s))) {
    throw new Error('Reçetedeki her hammadde için bir hammadde lotu seçilmelidir.');
  }

  const whById = new Map(warehouses.map((w) => [w.id, w]));
  const lotById = new Map(stockLots.map((sl) => [sl.id, sl]));
  const preparedMaterials = [];
  for (const rl of recipe.lines) {
    const alloc = allocBySku.get(rl.sku);
    const source = lotById.get(Number(alloc.stockLotId || 0));
    if (!source) throw new Error('Seçilen stok lotu bulunamadı.');
    const wh = whById.get(source.warehouse_id);
    if (source.item_id !== rl.raw_item_id || !wh || wh.code !== 'HAM') {
      throw new Error(`${rl.sku} için hammadde deposundaki uygun lot seçilmelidir.`);
    }
    const theoretical = round3((planned * Number(rl.grams_per_kg)) / 1000);
    const requested = Number(alloc.requestedQty ?? theoretical);
    if (requested < theoretical) {
      throw new Error(`${rl.sku} için talep, teorik ihtiyacın altında olamaz.`);
    }
    preparedMaterials.push({
      raw_item_id: rl.raw_item_id,
      source_stock_lot_id: source.id,
      source_lot_key: source._docId,
      lot_code: source.lot_code,
      theoretical_qty: theoretical,
      requested_qty: requested,
      transferred_qty: 0,
      returned_qty: 0,
      consumed_qty: 0,
    });
  }

  const { work_orders: woId, work_order_materials: matStartId } = await allocateIds({
    work_orders: 1,
    work_order_materials: preparedMaterials.length,
  });

  const number = `IE-${todayStamp()}-${String(woId).padStart(5, '0')}`;
  const finishedLot = `ML-${number.replace('IE-', '')}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'work_orders', String(woId)), {
    id: woId,
    number,
    product_item_id: product.id,
    machine_code: machine,
    planned_quantity_kg: planned,
    finished_lot_code: finishedLot,
    recipe_revision: recipe.revision,
    recipe_snapshot: JSON.stringify({ revision: recipe.revision, lines: recipe.lines }),
    status: 'released',
    created_by: String(data.actor || 'Üretim Şefi'),
    created_at: utcNow(),
  });
  preparedMaterials.forEach((m, idx) => {
    const id = matStartId + idx;
    batch.set(doc(db, 'work_order_materials', String(id)), { id, work_order_id: woId, ...m });
  });
  await batch.commit();

  return {
    message: 'İş emri ve hammadde talebi oluşturuldu.',
    workOrderId: woId,
    number,
    finishedLot,
  };
}

async function handleWorkOrderDetail(woId) {
  const id = Number(woId);
  const woSnap = await getDoc(doc(db, 'work_orders', String(id)));
  if (!woSnap.exists()) throw new Error('İş emri bulunamadı.');
  const wo = woSnap.data();

  const [materials, teams, items, stockLots, bobbins] = await Promise.all([
    queryEq('work_order_materials', 'work_order_id', id),
    queryEq('teams', 'work_order_id', id),
    getAll('items'),
    getAll('stock_lots'),
    queryEq('bobbins', 'work_order_id', id),
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const lotById = new Map(stockLots.map((sl) => [sl.id, sl]));
  const bobbinCountByTeam = new Map();
  for (const b of bobbins) bobbinCountByTeam.set(b.team_id, (bobbinCountByTeam.get(b.team_id) || 0) + 1);

  return {
    ...wo,
    materials: materials.map((m) => {
      const item = itemById.get(m.raw_item_id) || {};
      const lot = lotById.get(m.source_stock_lot_id) || {};
      return {
        ...m,
        sku: item.sku || '',
        name: item.name || '',
        lot_code: m.lot_code || lot.lot_code || '',
        raw_remaining: lot.quantity ?? 0,
      };
    }),
    teams: teams
      .map((t) => ({ ...t, bobbin_count: bobbinCountByTeam.get(t.id) || 0 }))
      .sort((a, b) => a.team_number - b.team_number),
  };
}

async function handleWorkOrderTransfer(woId, data) {
  const id = Number(woId);
  const amount = Number(data.quantity || 0);
  const direction = data.direction;
  if (amount <= 0 || !['to_production', 'return'].includes(direction)) {
    throw new Error('Geçerli transfer yönü ve miktarı girilmelidir.');
  }

  const [woSnap, matSnap, rawWhSnap, prodWhSnap] = await Promise.all([
    getDoc(doc(db, 'work_orders', String(id))),
    getDoc(doc(db, 'work_order_materials', String(data.materialId))),
    getDoc(doc(db, 'warehouses', 'HAM')),
    getDoc(doc(db, 'warehouses', 'ISL')),
  ]);
  if (!woSnap.exists()) throw new Error('İş emri bulunamadı.');
  if (!matSnap.exists() || matSnap.data().work_order_id !== id) {
    throw new Error('İş emri malzeme satırı bulunamadı.');
  }
  const mat = matSnap.data();
  const [itemSnap, sourceLotSnap] = await Promise.all([
    getDoc(doc(db, 'items', String(mat.raw_item_id))),
    getDoc(doc(db, 'stock_lots', mat.source_lot_key)),
  ]);
  const item = itemSnap.data();
  const sourceLot = sourceLotSnap.data();
  const rawWh = rawWhSnap.data();
  const prodWh = prodWhSnap.data();
  const wo = woSnap.data();
  const actor = String(data.actor || 'Depo Sorumlusu');

  const { warehouse_transfers: transferId } = await allocateIds({ warehouse_transfers: 1 });
  const transferNo = `DT-${todayStamp()}-${String(transferId).padStart(5, '0')}`;

  if (direction === 'to_production') {
    await applyStockChange({
      item,
      lotCode: sourceLot.lot_code,
      warehouse: rawWh,
      qualityGrade: 'n/a',
      delta: -amount,
      movementType: 'warehouse_transfer_out',
      referenceType: 'warehouse_transfer',
      referenceId: transferNo,
      actor,
      note: wo.number,
    });
    await applyStockChange({
      item,
      lotCode: sourceLot.lot_code,
      warehouse: prodWh,
      qualityGrade: 'n/a',
      delta: amount,
      movementType: 'warehouse_transfer_in',
      referenceType: 'warehouse_transfer',
      referenceId: transferNo,
      actor,
      supplierLotCode: sourceLot.supplier_lot_code,
      note: wo.number,
    });
    const batch = writeBatch(db);
    batch.update(matSnap.ref, { transferred_qty: round3(Number(mat.transferred_qty) + amount) });
    batch.set(doc(db, 'warehouse_transfers', String(transferId)), {
      id: transferId,
      transfer_no: transferNo,
      work_order_id: id,
      work_order_number: wo.number,
      work_order_material_id: mat.id,
      item_id: item.id,
      sku: item.sku,
      item_name: item.name,
      lot_code: sourceLot.lot_code,
      direction,
      from_warehouse_id: rawWh.id,
      from_warehouse_code: rawWh.code,
      to_warehouse_id: prodWh.id,
      to_warehouse_code: prodWh.code,
      quantity: amount,
      actor,
      created_at: utcNow(),
    });
    await batch.commit();
  } else {
    await applyStockChange({
      item,
      lotCode: sourceLot.lot_code,
      warehouse: prodWh,
      qualityGrade: 'n/a',
      delta: -amount,
      movementType: 'warehouse_return_out',
      referenceType: 'warehouse_transfer',
      referenceId: transferNo,
      actor,
      note: wo.number,
    });
    await applyStockChange({
      item,
      lotCode: sourceLot.lot_code,
      warehouse: rawWh,
      qualityGrade: 'n/a',
      delta: amount,
      movementType: 'warehouse_return_in',
      referenceType: 'warehouse_transfer',
      referenceId: transferNo,
      actor,
      supplierLotCode: sourceLot.supplier_lot_code,
      note: wo.number,
    });
    const batch = writeBatch(db);
    batch.update(matSnap.ref, { returned_qty: round3(Number(mat.returned_qty) + amount) });
    batch.set(doc(db, 'warehouse_transfers', String(transferId)), {
      id: transferId,
      transfer_no: transferNo,
      work_order_id: id,
      work_order_number: wo.number,
      work_order_material_id: mat.id,
      item_id: item.id,
      sku: item.sku,
      item_name: item.name,
      lot_code: sourceLot.lot_code,
      direction,
      from_warehouse_id: prodWh.id,
      from_warehouse_code: prodWh.code,
      to_warehouse_id: rawWh.id,
      to_warehouse_code: rawWh.code,
      quantity: amount,
      actor,
      created_at: utcNow(),
    });
    await batch.commit();
  }

  return { message: `${transferNo} depo transfer fişi kaydedildi.`, transferNo };
}

async function handleCreateTeam(woId, data) {
  const id = Number(woId);
  const teamNumber = Number(data.teamNumber || 0);
  if (!Number.isInteger(teamNumber) || teamNumber <= 0) throw new Error('Takım numarası girilmelidir.');

  const [woSnap, existingTeams] = await Promise.all([
    getDoc(doc(db, 'work_orders', String(id))),
    queryEq('teams', 'work_order_id', id),
  ]);
  if (!woSnap.exists()) throw new Error('İş emri bulunamadı.');
  const wo = woSnap.data();
  if (['completed', 'closed'].includes(wo.status)) throw new Error('Kapanmış iş emrine takım eklenemez.');
  if (existingTeams.some((t) => t.team_number === teamNumber)) {
    throw new Error('Bu takım numarası iş emrinde zaten var.');
  }

  const { teams: teamId, bobbins: bobbinStartId } = await allocateIds({ teams: 1, bobbins: 144 });
  const now = utcNow();
  const batch = writeBatch(db);
  batch.set(doc(db, 'teams', String(teamId)), {
    id: teamId,
    work_order_id: id,
    team_number: teamNumber,
    status: 'produced',
    created_at: now,
  });

  const teamPad = String(teamNumber).padStart(3, '0');
  for (let pos = 1; pos <= 144; pos++) {
    const barcode = `B-${wo.number}-${teamPad}-${String(pos).padStart(3, '0')}`;
    batch.set(doc(db, 'bobbins', barcode), {
      id: bobbinStartId + pos - 1,
      barcode,
      work_order_id: id,
      team_id: teamId,
      position_number: pos,
      product_item_id: wo.product_item_id,
      finished_lot_code: wo.finished_lot_code,
      quality_grade: 'first',
      last_quality_grade: null,
      last_quality_stage: null,
      last_quality_at: null,
      status: 'produced',
      output_accounted: 0,
      carton_id: null,
      created_at: now,
    });
  }
  batch.update(woSnap.ref, { status: 'in_production' });
  await batch.commit();

  return {
    message: '144 bobin etiketi oluşturuldu.',
    teamId,
    labelsUrl: `/labels/team/${teamId}`,
  };
}

async function handleQualityTransfer(data) {
  const destination = data.destination || 'awaiting_tefrik';
  if (!['awaiting_tefrik', 'sock_test'].includes(destination)) {
    throw new Error('Geçerli kalite aşaması seçilmelidir.');
  }
  let selected = [];
  if (data.teamId) {
    selected = await queryEq('bobbins', 'team_id', Number(data.teamId));
    selected.sort((a, b) => a.position_number - b.position_number);
  } else {
    const codes = [...new Set((data.barcodes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean))];
    const snaps = await Promise.all(codes.map((c) => getDoc(doc(db, 'bobbins', c))));
    for (let i = 0; i < codes.length; i++) {
      if (!snaps[i].exists()) throw new Error(`Bobin bulunamadı: ${codes[i]}`);
      selected.push(snaps[i].data());
    }
  }
  if (!selected.length) throw new Error('Takım veya bobin seçilmelidir.');

  const eligible = selected.filter((b) => b.carton_id === null && b.status === 'produced');
  if (!data.teamId && selected.some((b) => b.carton_id !== null || !['produced', destination].includes(b.status))) {
    throw new Error('Yalnız üretilmiş veya tefrik bekleyen bobinler bu işlemle transfer edilebilir.');
  }

  if (eligible.length) {
    const batch = writeBatch(db);
    for (const b of eligible) {
      batch.update(doc(db, 'bobbins', b.barcode), { status: destination });
    }
    await batch.commit();
  }
  const target = destination === 'awaiting_tefrik' ? 'tefrike' : 'çorap örmeye';
  return {
    message: `${eligible.length} bobin ${target} gönderildi. ${selected.length - eligible.length} bobin mevcut aşamasında kaldı.`,
  };
}

async function handleCreateQualitySession(data) {
  const stage = data.stage;
  if (!['sock', 'sorting'].includes(stage)) throw new Error('Kalite aşaması seçilmelidir.');
  const cartCode = String(data.cartCode || '').trim().toUpperCase() || null;
  const stdBarcode = String(data.standardBobbinBarcode || '').trim().toUpperCase() || null;
  const stdSeq = data.standardSequenceNumber ? Number(data.standardSequenceNumber) : null;
  if (stage === 'sock' && (!cartCode || !stdBarcode)) {
    throw new Error('Çorap örme için araba ve standart bobin barkodu zorunludur.');
  }

  const { quality_sessions: sessionId } = await allocateIds({ quality_sessions: 1 });
  const code = `QS-${todayStamp()}-${String(sessionId).padStart(5, '0')}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'quality_sessions', String(sessionId)), {
    id: sessionId,
    code,
    stage,
    cart_code: cartCode,
    standard_bobbin_barcode: stdBarcode,
    standard_sequence_number: stdSeq,
    status: 'open',
    created_by: String(data.actor || 'Kalite'),
    created_at: utcNow(),
  });
  await batch.commit();
  return { message: 'Kalite seansı açıldı.', sessionId, code };
}

async function handleQualityResults(sessionId, data) {
  const sid = Number(sessionId);
  const resultLines = data.results || [];
  if (!resultLines.length) throw new Error('En az bir bobin sonucu gereklidir.');

  const sessionSnap = await getDoc(doc(db, 'quality_sessions', String(sid)));
  if (!sessionSnap.exists() || sessionSnap.data().status !== 'open') {
    throw new Error('Açık kalite seansı bulunamadı.');
  }
  const session = sessionSnap.data();

  const [defects, teams, workOrders] = await Promise.all([
    getAll('defect_codes'),
    getAll('teams'),
    getAll('work_orders'),
  ]);
  const defectByCode = new Map(defects.filter((d) => d.active === 1).map((d) => [d.code, d]));
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const woById = new Map(workOrders.map((w) => [w.id, w]));

  const prepared = [];
  for (let i = 0; i < resultLines.length; i++) {
    const line = resultLines[i];
    const barcode = String(line.barcode || '').trim().toUpperCase();
    const bobSnap = await getDoc(doc(db, 'bobbins', barcode));
    if (!bobSnap.exists()) throw new Error(`${barcode} bobini bulunamadı.`);
    const bobbin = bobSnap.data();
    if (['packed', 'shipped'].includes(bobbin.status)) {
      throw new Error(`${barcode} paketlenmiş veya sevk edilmiş; kalite sonucu girilemez.`);
    }
    const outcome = line.result || 'pass';
    if (!['pass', 'defect'].includes(outcome)) throw new Error('Kalite sonucu geçer veya hatalı olmalıdır.');

    let defect = null;
    let resultingGrade = bobbin.quality_grade;
    if (outcome === 'defect') {
      defect = defectByCode.get(String(line.defectCode || '').toUpperCase());
      if (!defect) throw new Error('Hatalı sonuç için aktif hata kodu seçilmelidir.');
      if (![session.stage, 'both'].includes(defect.stage)) {
        throw new Error('Bu hata kodu seçilen kalite aşamasında kullanılamaz.');
      }
      resultingGrade = defect.default_grade;
    }
    const nextStatus = session.stage === 'sock' ? 'awaiting_tefrik' : 'ready_to_pack';
    const team = teamById.get(bobbin.team_id) || {};
    const wo = woById.get(bobbin.work_order_id) || {};
    prepared.push({
      bobbin,
      nextStatus,
      resultingGrade,
      outcome,
      defect,
      sequenceNumber: session.stage === 'sock' ? Number(line.sequenceNumber || i + 1) : 0,
      note: String(line.note || '').trim() || null,
      workOrderNumber: wo.number || '',
      teamNumber: team.team_number || 1,
    });
  }

  const { quality_results: startId } = await allocateIds({ quality_results: prepared.length });
  const now = utcNow();
  const batch = writeBatch(db);
  prepared.forEach((p, idx) => {
    const id = startId + idx;
    batch.set(doc(db, 'quality_results', String(id)), {
      id,
      session_id: sid,
      session_code: session.code,
      stage: session.stage,
      work_order_number: p.workOrderNumber,
      team_number: p.teamNumber,
      bobbin_id: p.bobbin.id,
      barcode: p.bobbin.barcode,
      cart_code: session.cart_code,
      standard_bobbin_barcode: session.standard_bobbin_barcode,
      standard_sequence_number: session.standard_sequence_number,
      sequence_number: p.sequenceNumber,
      result: p.outcome,
      defect_code_id: p.defect ? p.defect.id : null,
      defect_code: p.defect ? p.defect.code : null,
      defect_name: p.defect ? p.defect.name : null,
      note: p.note,
      previous_grade: p.bobbin.quality_grade,
      resulting_grade: p.resultingGrade,
      created_by: session.created_by,
      created_at: now,
    });
    batch.update(doc(db, 'bobbins', p.bobbin.barcode), {
      quality_grade: p.resultingGrade,
      last_quality_grade: p.resultingGrade,
      last_quality_stage: session.stage,
      last_quality_at: now,
      status: p.nextStatus,
    });
  });
  batch.update(sessionSnap.ref, { status: 'completed' });
  await batch.commit();
  return { message: 'Kalite sonuçları kaydedildi.' };
}

async function handleTeamQualityResults(sessionId, data) {
  const sid = Number(sessionId);
  const outcome = data.result || 'pass';
  if (!['pass', 'defect'].includes(outcome)) throw new Error('Takım sonucu geçer veya hatalı olmalıdır.');

  const sessionSnap = await getDoc(doc(db, 'quality_sessions', String(sid)));
  if (!sessionSnap.exists() || sessionSnap.data().status !== 'open') {
    throw new Error('Açık kalite seansı bulunamadı.');
  }
  const session = sessionSnap.data();

  const workOrderId = Number(data.workOrderId || 0);
  const teamNumber = Number(data.teamNumber || 0);
  const [woSnap, teams] = await Promise.all([
    getDoc(doc(db, 'work_orders', String(workOrderId))),
    queryEq('teams', 'work_order_id', workOrderId),
  ]);
  const team = teams.find((t) => t.team_number === teamNumber);
  if (!woSnap.exists() || !team) throw new Error('Seçilen iş emrinde takım bulunamadı.');
  const wo = woSnap.data();

  let defect = null;
  let forcedGrade = null;
  if (outcome === 'defect') {
    const defSnap = await getDoc(doc(db, 'defect_codes', String(data.defectCode || '').toUpperCase()));
    if (!defSnap.exists() || defSnap.data().active !== 1) {
      throw new Error('Hatalı takım sonucu için aktif hata kodu seçilmelidir.');
    }
    defect = defSnap.data();
    if (![session.stage, 'both'].includes(defect.stage)) {
      throw new Error('Bu hata kodu seçilen kalite aşamasında kullanılamaz.');
    }
    forcedGrade = defect.default_grade;
  }

  const bobbins = await queryEq('bobbins', 'team_id', team.id);
  bobbins.sort((a, b) => a.position_number - b.position_number);
  if (!bobbins.length) {
    throw new Error('Bu takımda bobin bulunamadı.');
  }

  // Only process bobbins currently in the exact stage waiting for this quality step
  const requiredStatus = session.stage === 'sock' ? 'sock_test' : 'awaiting_tefrik';
  const stageLabel = session.stage === 'sock' ? 'çorap örmede' : 'tefrik bekleyen';
  const eligible = bobbins.filter((b) => b.carton_id === null && b.status === requiredStatus);
  if (!eligible.length) {
    throw new Error(`Bu takımda ${stageLabel} aşamasında işlem bekleyen bobin bulunamadı.`);
  }

  const nextStatus = session.stage === 'sock' ? 'awaiting_tefrik' : 'ready_to_pack';
  const { quality_results: startId } = await allocateIds({ quality_results: eligible.length });
  const now = utcNow();
  const note = String(data.note || 'Takım bazlı kalite sonucu').trim();

  // Up to 144 creates + 144 updates + 1 session update = 289 writes (within 500-write batch limit)
  const batch = writeBatch(db);
  eligible.forEach((b, idx) => {
    const id = startId + idx;
    const targetGrade = forcedGrade || b.quality_grade;
    batch.set(doc(db, 'quality_results', String(id)), {
      id,
      session_id: sid,
      session_code: session.code,
      stage: session.stage,
      work_order_number: wo.number,
      team_number: team.team_number,
      bobbin_id: b.id,
      barcode: b.barcode,
      cart_code: session.cart_code,
      standard_bobbin_barcode: session.standard_bobbin_barcode,
      standard_sequence_number: session.standard_sequence_number,
      sequence_number: session.stage === 'sock' ? idx + 1 : 0,
      result: outcome,
      defect_code_id: defect ? defect.id : null,
      defect_code: defect ? defect.code : null,
      defect_name: defect ? defect.name : null,
      note,
      previous_grade: b.quality_grade,
      resulting_grade: targetGrade,
      created_by: session.created_by,
      created_at: now,
    });
    batch.update(doc(db, 'bobbins', b.barcode), {
      quality_grade: targetGrade,
      last_quality_grade: targetGrade,
      last_quality_stage: session.stage,
      last_quality_at: now,
      status: nextStatus,
    });
  });
  batch.update(sessionSnap.ref, { status: 'completed' });
  await batch.commit();
  const skipped = bobbins.length - eligible.length;
  return {
    message: `Takımda ${stageLabel} ${eligible.length} bobine kalite sonucu uygulandı.${skipped ? ` Diğer aşamalardaki ${skipped} bobine dokunulmadı.` : ''}`,
  };
}

async function handleCreateCarton(data) {
  const grade = data.qualityGrade;
  if (!['first', 'second'].includes(grade)) throw new Error('Koli kalite sınıfı seçilmelidir.');
  const productSku = String(data.productSku || '').trim().toUpperCase();
  const finishedLot = String(data.finishedLot || '').trim().toUpperCase();
  const whCode = String(data.warehouseCode || 'MAM').trim().toUpperCase();

  const [items, workOrders, whSnap] = await Promise.all([
    queryEq('items', 'sku', productSku),
    queryEq('work_orders', 'finished_lot_code', finishedLot),
    getDoc(doc(db, 'warehouses', whCode)),
  ]);
  const product = items.find((i) => i.active === 1);
  if (!product) throw new Error(`'${productSku}' stok kartı bulunamadı.`);
  if (product.category !== 'finished_good') throw new Error('Koli yalnız mamul için açılabilir.');
  if (!workOrders.some((wo) => wo.product_item_id === product.id)) {
    throw new Error('Mamul lotu seçilen mamule ait değil.');
  }
  if (!whSnap.exists()) throw new Error(`'${whCode}' depo kodu bulunamadı.`);

  let sourceId = null;
  const sourceBarcode = String(data.sourceCartonBarcode || '').trim().toUpperCase();
  if (sourceBarcode) {
    const srcSnap = await getDoc(doc(db, 'cartons', sourceBarcode));
    if (!srcSnap.exists()) throw new Error('Koli bulunamadı.');
    sourceId = srcSnap.data().id;
  }

  const { cartons: cartonId } = await allocateIds({ cartons: 1 });
  const barcode = `C-${todayStamp()}-${String(cartonId).padStart(5, '0')}`;
  const batch = writeBatch(db);
  batch.set(doc(db, 'cartons', barcode), {
    id: cartonId,
    barcode,
    product_item_id: product.id,
    finished_lot_code: finishedLot,
    quality_grade: grade,
    warehouse_id: whSnap.data().id,
    net_weight_kg: null,
    tare_weight_kg: null,
    gross_weight_kg: null,
    status: 'open',
    source_carton_id: sourceId,
    bobbin_barcodes: [],
    created_by: String(data.actor || 'Paketleme'),
    created_at: utcNow(),
    closed_at: null,
  });
  await batch.commit();
  return { message: 'Açık koli oluşturuldu.', cartonId, barcode };
}

async function handleAddCartonBobbins(cartonBarcode, data) {
  const barcodes = [...new Set((data.barcodes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean))];
  if (!barcodes.length) throw new Error('En az bir bobin barkodu okutulmalıdır.');

  const cartonRef = doc(db, 'cartons', String(cartonBarcode).trim().toUpperCase());
  const cartonSnap = await getDoc(cartonRef);
  if (!cartonSnap.exists()) throw new Error('Koli bulunamadı.');
  const carton = cartonSnap.data();
  if (carton.status !== 'open') throw new Error('Yalnız açık kolilere bobin eklenebilir.');

  const bobSnaps = await Promise.all(barcodes.map((b) => getDoc(doc(db, 'bobbins', b))));
  const bobbins = [];
  for (let i = 0; i < barcodes.length; i++) {
    if (!bobSnaps[i].exists()) throw new Error(`${barcodes[i]} bobini bulunamadı.`);
    const b = bobSnaps[i].data();
    if (b.carton_id !== null || b.status !== 'ready_to_pack') {
      throw new Error(`${b.barcode} koliye eklenemez; tefrik sonucu veya koli durumu uygun değil.`);
    }
    const bobbinGrade = b.last_quality_grade || b.quality_grade;
    if (
      b.product_item_id !== carton.product_item_id ||
      b.finished_lot_code !== carton.finished_lot_code ||
      bobbinGrade !== carton.quality_grade
    ) {
      throw new Error('Koliye farklı stok kodu, mamul lotu veya kalite sınıfında bobin eklenemez.');
    }
    bobbins.push(b);
  }

  const nextBarcodes = [...new Set([...(carton.bobbin_barcodes || []), ...barcodes])];
  const batch = writeBatch(db);
  batch.update(cartonRef, { bobbin_barcodes: nextBarcodes });
  for (const b of bobbins) {
    batch.update(doc(db, 'bobbins', b.barcode), { carton_id: carton.id, status: 'packed' });
  }
  await batch.commit();
  return { message: 'Bobinler koliye eklendi.' };
}

async function handleCloseCarton(cartonBarcode, data) {
  const net = Number(data.netWeightKg || 0);
  const tare = Number(data.tareWeightKg || 0);
  const gross = Number(data.grossWeightKg ?? net + tare);
  if (net <= 0 || tare < 0 || gross < net) {
    throw new Error('Geçerli dara, net ve brüt ağırlık girilmelidir.');
  }

  const barcode = String(cartonBarcode).trim().toUpperCase();
  const cartonRef = doc(db, 'cartons', barcode);
  const cartonSnap = await getDoc(cartonRef);
  if (!cartonSnap.exists()) throw new Error('Koli bulunamadı.');
  const carton = cartonSnap.data();
  if (carton.status !== 'open') throw new Error('Yalnız açık koli kapatılabilir.');

  const bobCodes = carton.bobbin_barcodes || [];
  if (!bobCodes.length) throw new Error('Boş koli kapatılamaz.');

  const bobSnaps = await Promise.all(bobCodes.map((c) => getDoc(doc(db, 'bobbins', c))));
  const contents = bobSnaps.filter((s) => s.exists()).map((s) => s.data());
  if (!contents.length) throw new Error('Boş koli kapatılamaz.');

  const accountedSet = new Set(contents.map((b) => b.output_accounted));
  if (accountedSet.size > 1) {
    throw new Error('İlk kez tartılacak ve daha önce tartılmış bobinler aynı koliye karıştırılamaz.');
  }
  const isFirstOutput = accountedSet.has(0);
  const actor = String(data.actor || 'Paketleme');
  const workOrderId = contents[0].work_order_id;

  const [items, warehouses, stockLots, woSnap, woMaterials, pkgRules] = await Promise.all([
    getAll('items'),
    getAll('warehouses'),
    getAll('stock_lots'),
    getDoc(doc(db, 'work_orders', String(workOrderId))),
    queryEq('work_order_materials', 'work_order_id', workOrderId),
    ensurePackagingRulesForProduct(carton.product_item_id),
  ]);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const whById = new Map(warehouses.map((w) => [w.id, w]));
  const whByCode = new Map(warehouses.map((w) => [w.code, w]));
  const prodWh = whByCode.get('ISL');
  const rawWhIds = new Set(warehouses.filter((w) => w.warehouse_type === 'raw').map((w) => w.id));

  // Pre-validate recipe raw material availability if first output
  const recipeDeductions = [];
  if (isFirstOutput) {
    if (!woMaterials.length) throw new Error('İş emrine hammadde lotu bağlanmamış.');
    const wo = woSnap.data();
    for (const mat of woMaterials) {
      const plannedPerKg = Number(mat.theoretical_qty) / Number(wo.planned_quantity_kg);
      const needed = round3(net * plannedPerKg);
      const prodLotKey = lotKey(mat.raw_item_id, mat.lot_code, 'n/a', prodWh.id);
      const prodLotSnap = await getDoc(doc(db, 'stock_lots', prodLotKey));
      if (!prodLotSnap.exists() || Number(prodLotSnap.data().quantity) + 0.0001 < needed) {
        throw new Error('İşletme deposunda reçete tüketimi için yeterli hammadde yok.');
      }
      recipeDeductions.push({ mat, needed, item: itemById.get(mat.raw_item_id) });
    }
  }

  // Pre-validate packaging availability
  const activeRules = pkgRules.filter((r) => r.active === 1);
  if (!activeRules.length) throw new Error('Bu mamul için ambalaj tüketim kuralı bulunamadı.');
  const packagingDeductions = [];
  for (const rule of activeRules) {
    const pkgItem = itemById.get(rule.packaging_item_id);
    if (!pkgItem) continue;
    if (rule.consumption_basis === 'per_bobbin' && !isFirstOutput && pkgItem.sku !== 'AMB-POS') {
      continue;
    }
    const qty = Number(rule.quantity) * (rule.consumption_basis === 'per_bobbin' ? contents.length : 1);
    const sourceLot = stockLots
      .filter((sl) => sl.item_id === rule.packaging_item_id && rawWhIds.has(sl.warehouse_id) && Number(sl.quantity) >= qty)
      .sort((a, b) => a.created_at.localeCompare(b.created_at))[0];
    if (!sourceLot) throw new Error(`${pkgItem.sku} için yeterli ambalaj stoku yok.`);
    packagingDeductions.push({ pkgItem, qty, sourceLot, warehouse: whById.get(sourceLot.warehouse_id) });
  }

  // Apply stock changes
  for (const d of recipeDeductions) {
    await applyStockChange({
      item: d.item,
      lotCode: d.mat.lot_code,
      warehouse: prodWh,
      qualityGrade: 'n/a',
      delta: -d.needed,
      movementType: 'production_consumption',
      referenceType: 'carton',
      referenceId: carton.barcode,
      actor,
    });
  }
  for (const p of packagingDeductions) {
    await applyStockChange({
      item: p.pkgItem,
      lotCode: p.sourceLot.lot_code,
      warehouse: p.warehouse,
      qualityGrade: 'n/a',
      delta: -p.qty,
      movementType: 'packaging_consumption',
      referenceType: 'carton',
      referenceId: carton.barcode,
      actor,
      note: `${p.pkgItem.sku} ambalaj tüketimi`,
    });
  }

  await applyStockChange({
    item: itemById.get(carton.product_item_id),
    lotCode: carton.finished_lot_code,
    warehouse: whById.get(carton.warehouse_id),
    qualityGrade: carton.quality_grade,
    delta: net,
    movementType: isFirstOutput ? 'finished_receipt' : 'repack_receipt',
    referenceType: 'carton',
    referenceId: carton.barcode,
    actor,
  });

  // Update carton, bobbins, work_order_materials, work_order
  const batch = writeBatch(db);
  for (const d of recipeDeductions) {
    batch.update(doc(db, 'work_order_materials', String(d.mat.id)), {
      consumed_qty: round3(Number(d.mat.consumed_qty) + d.needed),
    });
  }
  batch.update(cartonRef, {
    net_weight_kg: net,
    tare_weight_kg: tare,
    gross_weight_kg: gross,
    status: 'closed',
    closed_at: utcNow(),
  });
  for (const b of contents) {
    batch.update(doc(db, 'bobbins', b.barcode), { output_accounted: 1, status: 'packed' });
  }
  batch.update(doc(db, 'work_orders', String(workOrderId)), { status: 'quality' });
  await batch.commit();

  return {
    message: 'Koli kapatıldı, mamul ve ambalaj hareketleri kaydedildi.',
    labelUrl: `/labels/carton/${carton.barcode}`,
  };
}

async function handleCancelCarton(cartonBarcode, data) {
  const barcode = String(cartonBarcode).trim().toUpperCase();
  const cartonRef = doc(db, 'cartons', barcode);
  const cartonSnap = await getDoc(cartonRef);
  if (!cartonSnap.exists()) throw new Error('Koli bulunamadı.');
  const carton = cartonSnap.data();
  if (carton.status !== 'closed') throw new Error('Yalnız kapatılmış ve sevk edilmemiş koli bozulabilir.');

  const actor = String(data.actor || 'Paketleme');
  const reason = String(data.reason || 'Koli bozma');

  const [itemSnap, warehouses, pkgMoves, pkgRules, items] = await Promise.all([
    getDoc(doc(db, 'items', String(carton.product_item_id))),
    getAll('warehouses'),
    queryEq('stock_movements', 'reference_id', carton.barcode),
    queryEq('packaging_rules', 'finished_item_id', carton.product_item_id),
    getAll('items'),
  ]);
  const whById = new Map(warehouses.map((w) => [w.id, w]));
  const itemById = new Map(items.map((i) => [i.id, i]));

  await applyStockChange({
    item: itemSnap.data(),
    lotCode: carton.finished_lot_code,
    warehouse: whById.get(carton.warehouse_id),
    qualityGrade: carton.quality_grade,
    delta: -Number(carton.net_weight_kg),
    movementType: 'repack_unpack',
    referenceType: 'carton',
    referenceId: carton.barcode,
    actor,
    note: `Ambalaj firesi: ${reason}`,
  });

  const wasteCandidates = pkgMoves.filter(
    (m) =>
      m.reference_type === 'carton' &&
      m.movement_type === 'packaging_consumption' &&
      pkgRules.some(
        (r) =>
          r.packaging_item_id === m.item_id &&
          (r.consumption_basis === 'per_carton' || itemById.get(m.item_id)?.sku === 'AMB-POS')
      )
  );

  let wasteStartId = 0;
  if (wasteCandidates.length) {
    ({ packaging_waste: wasteStartId } = await allocateIds({ packaging_waste: wasteCandidates.length }));
  }

  const now = utcNow();
  const batch = writeBatch(db);
  wasteCandidates.forEach((m, idx) => {
    const id = wasteStartId + idx;
    batch.set(doc(db, 'packaging_waste', String(id)), {
      id,
      carton_id: carton.id,
      stock_lot_id: m.stock_lot_id,
      item_id: m.item_id,
      quantity: Math.abs(Number(m.quantity_delta)),
      reason,
      actor,
      created_at: now,
    });
  });

  for (const bCode of carton.bobbin_barcodes || []) {
    batch.update(doc(db, 'bobbins', bCode), { carton_id: null, status: 'ready_to_pack' });
  }
  batch.update(cartonRef, { status: 'cancelled', bobbin_barcodes: [] });
  await batch.commit();

  return {
    message: 'Koli iptal edildi; eski ambalaj ambalaj firesi olarak kayda geçti. Bobinler yeniden kolilemeye açıldı.',
  };
}

async function handleCreatePartner(data) {
  const name = String(data.name || '').trim();
  const partnerType = data.partnerType;
  if (!name || !['customer', 'supplier', 'both'].includes(partnerType)) {
    throw new Error('Cari adı ve geçerli cari türü zorunludur.');
  }
  const { partners: id } = await allocateIds({ partners: 1 });
  const rawCode = String(data.code || '').trim().toUpperCase();
  const code = rawCode || `CR-${String(id).padStart(4, '0')}`;
  if (code.includes('/')) throw new Error('Cari kodunda / kullanılamaz.');

  const existing = await queryEq('partners', 'code', code);
  if (existing.length) throw new Error('Bu cari kodu zaten kullanılıyor.');

  const batch = writeBatch(db);
  batch.set(doc(db, 'partners', String(id)), {
    id,
    code,
    name,
    partner_type: partnerType,
    tax_number: String(data.taxNumber || '').trim() || null,
    phone: String(data.phone || '').trim() || null,
    active: 1,
    created_at: utcNow(),
  });
  await batch.commit();
  return { message: `${code} cari kartı oluşturuldu.`, partnerId: id, code };
}

async function handleUpdatePartner(partnerId, data) {
  const id = Number(partnerId);
  const name = String(data.name || '').trim();
  const partnerType = data.partnerType;
  if (!name || !['customer', 'supplier', 'both'].includes(partnerType)) {
    throw new Error('Cari adı ve geçerli cari türü zorunludur.');
  }
  const ref = doc(db, 'partners', String(id));
  const snap = await getDoc(ref);
  if (!snap.exists()) throw new Error('Cari kartı bulunamadı.');

  const batch = writeBatch(db);
  batch.update(ref, {
    name,
    partner_type: partnerType,
    tax_number: String(data.taxNumber || '').trim() || null,
    phone: String(data.phone || '').trim() || null,
  });
  await batch.commit();
  return { message: 'Cari kartı güncellendi.' };
}

async function handleCreatePurchaseOrder(data) {
  const partnerId = Number(data.partnerId || 0);
  const orderLines = data.lines || [];
  if (!partnerId || !orderLines.length) throw new Error('Tedarikçi cari ve en az bir sipariş satırı zorunludur.');

  const [partnerSnap, items] = await Promise.all([
    getDoc(doc(db, 'partners', String(partnerId))),
    getAll('items'),
  ]);
  if (!partnerSnap.exists() || partnerSnap.data().active !== 1) throw new Error('Seçilen tedarikçi cari bulunamadı.');
  const partner = partnerSnap.data();
  if (!['supplier', 'both'].includes(partner.partner_type)) {
    throw new Error('Satın alma siparişi yalnız tedarikçi carisi ile açılabilir.');
  }

  const itemBySku = new Map(items.filter((i) => i.active === 1).map((i) => [i.sku, i]));
  const preparedLines = [];
  for (const l of orderLines) {
    const item = itemBySku.get(String(l.itemSku || '').trim().toUpperCase());
    const amount = Number(l.requestedQty || 0);
    if (!item || item.category === 'finished_good' || amount <= 0) {
      throw new Error('Sipariş satırında geçerli hammadde/ambalaj ve miktar girilmelidir.');
    }
    preparedLines.push({ item_id: item.id, requested_qty: amount, received_qty: 0 });
  }

  const { purchase_orders: orderId, purchase_order_lines: lineStartId } = await allocateIds({
    purchase_orders: 1,
    purchase_order_lines: preparedLines.length,
  });
  const number = `PO-${todayStamp()}-${String(orderId).padStart(5, '0')}`;
  const linesWithIds = preparedLines.map((l, idx) => ({ id: lineStartId + idx, purchase_order_id: orderId, ...l }));

  const batch = writeBatch(db);
  batch.set(doc(db, 'purchase_orders', String(orderId)), {
    id: orderId,
    number,
    partner_id: partner.id,
    partner_code: partner.code,
    partner_name: partner.name,
    status: 'open',
    note: String(data.note || '').trim() || null,
    lines: linesWithIds,
    created_by: String(data.actor || 'Satın alma'),
    created_at: utcNow(),
  });
  await batch.commit();
  return { message: `${number} satın alma siparişi oluşturuldu.`, orderId, number };
}

async function handleCreateSalesOrder(data) {
  const partnerId = data.partnerId ? Number(data.partnerId) : null;
  let customerName = String(data.customerName || '').trim();
  let partnerCode = null;
  if (partnerId) {
    const partnerSnap = await getDoc(doc(db, 'partners', String(partnerId)));
    if (!partnerSnap.exists() || partnerSnap.data().active !== 1) throw new Error('Seçilen müşteri carisi bulunamadı.');
    const partner = partnerSnap.data();
    if (!['customer', 'both'].includes(partner.partner_type)) {
      throw new Error('Satış siparişi yalnız müşteri carisi ile açılabilir.');
    }
    customerName = partner.name;
    partnerCode = partner.code;
  }
  const orderLines = data.lines || [];
  if (!customerName || !orderLines.length) throw new Error('Müşteri carisi ve en az bir sipariş satırı zorunludur.');

  const items = await getAll('items');
  const itemBySku = new Map(items.filter((i) => i.active === 1).map((i) => [i.sku, i]));
  const preparedLines = [];
  for (const l of orderLines) {
    const product = itemBySku.get(String(l.productSku || '').trim().toUpperCase());
    const grade = l.qualityGrade;
    const amount = Number(l.requestedKg || 0);
    if (!product || product.category !== 'finished_good' || !['first', 'second'].includes(grade) || amount <= 0) {
      throw new Error('Sipariş satırında geçerli mamul, kalite sınıfı ve kg girilmelidir.');
    }
    preparedLines.push({ product_item_id: product.id, quality_grade: grade, requested_kg: amount, shipped_kg: 0 });
  }

  const { sales_orders: orderId, sales_order_lines: lineStartId } = await allocateIds({
    sales_orders: 1,
    sales_order_lines: preparedLines.length,
  });
  const number = `SO-${todayStamp()}-${String(orderId).padStart(5, '0')}`;
  const linesWithIds = preparedLines.map((l, idx) => ({ id: lineStartId + idx, sales_order_id: orderId, ...l }));

  const batch = writeBatch(db);
  batch.set(doc(db, 'sales_orders', String(orderId)), {
    id: orderId,
    number,
    partner_id: partnerId,
    partner_code: partnerCode,
    customer_name: customerName,
    status: 'open',
    lines: linesWithIds,
    created_by: String(data.actor || 'Pazarlama'),
    created_at: utcNow(),
  });
  await batch.commit();
  return { message: `${number} satış siparişi oluşturuldu.`, orderId, number };
}

async function handleShipCartons(lineId, data) {
  const lid = Number(lineId);
  const cartonBarcodes = [...new Set((data.cartonBarcodes || []).map((c) => String(c).trim().toUpperCase()).filter(Boolean))];
  if (!cartonBarcodes.length) throw new Error('En az bir koli barkodu okutulmalıdır.');

  const [orders, items, warehouses] = await Promise.all([
    getAll('sales_orders'),
    getAll('items'),
    getAll('warehouses'),
  ]);
  const order = orders.find((o) => (o.lines || []).some((l) => l.id === lid));
  if (!order) throw new Error('Sipariş satırı bulunamadı.');
  const line = order.lines.find((l) => l.id === lid);
  const itemById = new Map(items.map((i) => [i.id, i]));
  const whById = new Map(warehouses.map((w) => [w.id, w]));

  const cartonSnaps = await Promise.all(cartonBarcodes.map((b) => getDoc(doc(db, 'cartons', b))));
  const cartons = [];
  for (let i = 0; i < cartonBarcodes.length; i++) {
    if (!cartonSnaps[i].exists()) throw new Error(`Koli bulunamadı: ${cartonBarcodes[i]}`);
    const c = cartonSnaps[i].data();
    if (c.status !== 'closed') throw new Error(`${c.barcode} koli sevke uygun değil.`);
    if (c.product_item_id !== line.product_item_id || c.quality_grade !== line.quality_grade) {
      throw new Error('Okutulan koli sipariş satırının stok kodu veya kalite sınıfıyla uyuşmuyor.');
    }
    cartons.push(c);
  }

  const { sales_shipments: shipmentId, shipment_lines: shipStartId } = await allocateIds({
    sales_shipments: 1,
    shipment_lines: cartons.length,
  });
  const shipmentNo = `SF-${todayStamp()}-${String(shipmentId).padStart(5, '0')}`;
  const actor = String(data.actor || 'Sevkiyat');
  let shippedSum = 0;
  for (const c of cartons) {
    await applyStockChange({
      item: itemById.get(c.product_item_id),
      lotCode: c.finished_lot_code,
      warehouse: whById.get(c.warehouse_id),
      qualityGrade: c.quality_grade,
      delta: -Number(c.net_weight_kg),
      movementType: 'shipment',
      referenceType: 'sales_shipment',
      referenceId: shipmentNo,
      actor,
      note: `${order.number} - ${order.customer_name}`,
    });
    shippedSum = round3(shippedSum + Number(c.net_weight_kg));
  }

  const now = utcNow();
  const batch = writeBatch(db);
  batch.set(doc(db, 'sales_shipments', String(shipmentId)), {
    id: shipmentId,
    shipment_no: shipmentNo,
    partner_id: order.partner_id ?? null,
    partner_code: order.partner_code ?? null,
    customer_name: order.customer_name,
    sales_order_id: order.id,
    sales_order_number: order.number,
    sales_order_line_id: lid,
    total_kg: shippedSum,
    carton_count: cartons.length,
    carton_barcodes: cartons.map((c) => c.barcode),
    actor,
    shipped_at: now,
  });

  cartons.forEach((c, idx) => {
    const id = shipStartId + idx;
    batch.set(doc(db, 'shipment_lines', String(id)), {
      id,
      sales_order_line_id: lid,
      carton_id: c.id,
      carton_barcode: c.barcode,
      shipped_kg: Number(c.net_weight_kg),
      actor,
      shipped_at: now,
    });
    batch.update(doc(db, 'cartons', c.barcode), { status: 'shipped' });
    for (const bCode of c.bobbin_barcodes || []) {
      batch.update(doc(db, 'bobbins', bCode), { status: 'shipped' });
    }
  });

  const updatedLines = order.lines.map((l) =>
    l.id === lid ? { ...l, shipped_kg: round3(Number(l.shipped_kg) + shippedSum) } : l
  );
  const totalReq = updatedLines.reduce((s, l) => s + Number(l.requested_kg), 0);
  const totalShip = updatedLines.reduce((s, l) => s + Number(l.shipped_kg), 0);
  const orderStatus = totalShip >= totalReq ? 'shipped' : 'partially_shipped';

  batch.update(doc(db, 'sales_orders', String(order.id)), {
    lines: updatedLines,
    status: orderStatus,
  });
  await batch.commit();
  return { message: `${shipmentNo} sevkiyat fişi kaydedildi.`, shipmentNo };
}

async function handleCreateDefectCode(data) {
  const code = String(data.code || '').trim().toUpperCase();
  const name = String(data.name || '').trim();
  const stage = data.stage;
  if (!code || code.includes('/') || !name || !['sock', 'sorting', 'both'].includes(stage)) {
    throw new Error('Kod (/ içermemeli), ad ve aşama zorunludur.');
  }
  const ref = doc(db, 'defect_codes', code);
  const existing = await getDoc(ref);
  if (existing.exists()) throw new Error('Bu hata kodu zaten var.');

  const { defect_codes: id } = await allocateIds({ defect_codes: 1 });
  const batch = writeBatch(db);
  batch.set(ref, {
    id,
    code,
    name,
    stage,
    default_grade: data.defaultGrade || 'second',
    active: 1,
  });
  await batch.commit();
  return { message: 'Hata kodu eklendi.' };
}

// =========================================================================
// Unified Router (window.yarnApi)
// =========================================================================

window.yarnApi = async (route, verb = 'GET', payload = {}) => {
  const method = String(verb || 'GET').toUpperCase();
  let match;

  if (route === '/api/bootstrap' && method === 'GET') return handleBootstrap();
  if (route === '/api/reports/stock' && method === 'GET') return handleStockReport();
  if (route === '/api/reports/quality' && method === 'GET') return handleQualityReport();
  if (route === '/api/team-progress' && method === 'GET') return handleTeamProgress();
  if ((match = route.match(/^\/api\/bobbins\/([^/]+)$/)) && method === 'GET') return handleGetBobbin(decodeURIComponent(match[1]));
  if (route === '/api/items' && method === 'POST') return handleCreateItem(payload);
  if ((match = route.match(/^\/api\/items\/(\d+)$/)) && method === 'PATCH') return handleUpdateItem(match[1], payload);
  if (route === '/api/recipes' && method === 'POST') return handleCreateRecipe(payload);
  if (route === '/api/purchase-receipts' && method === 'POST') return handlePurchaseReceipt(payload);
  if (route === '/api/work-orders' && method === 'POST') return handleCreateWorkOrder(payload);
  if ((match = route.match(/^\/api\/work-orders\/(\d+)$/)) && method === 'GET') return handleWorkOrderDetail(match[1]);
  if ((match = route.match(/^\/api\/work-orders\/(\d+)\/transfers$/)) && method === 'POST') return handleWorkOrderTransfer(match[1], payload);
  if ((match = route.match(/^\/api\/work-orders\/(\d+)\/teams$/)) && method === 'POST') return handleCreateTeam(match[1], payload);
  if (route === '/api/quality/transfers' && method === 'POST') return handleQualityTransfer(payload);
  if (route === '/api/quality/sessions' && method === 'POST') return handleCreateQualitySession(payload);
  if ((match = route.match(/^\/api\/quality\/sessions\/(\d+)\/results$/)) && method === 'POST') return handleQualityResults(match[1], payload);
  if ((match = route.match(/^\/api\/quality\/sessions\/(\d+)\/team-results$/)) && method === 'POST') return handleTeamQualityResults(match[1], payload);
  if (route === '/api/cartons' && method === 'POST') return handleCreateCarton(payload);
  if ((match = route.match(/^\/api\/cartons\/([^/]+)\/bobbins$/)) && method === 'POST') return handleAddCartonBobbins(decodeURIComponent(match[1]), payload);
  if ((match = route.match(/^\/api\/cartons\/([^/]+)\/close$/)) && method === 'POST') return handleCloseCarton(decodeURIComponent(match[1]), payload);
  if ((match = route.match(/^\/api\/cartons\/([^/]+)\/cancel$/)) && method === 'POST') return handleCancelCarton(decodeURIComponent(match[1]), payload);
  if (route === '/api/partners' && method === 'POST') return handleCreatePartner(payload);
  if ((match = route.match(/^\/api\/partners\/(\d+)$/)) && method === 'PATCH') return handleUpdatePartner(match[1], payload);
  if (route === '/api/purchase-orders' && method === 'POST') return handleCreatePurchaseOrder(payload);
  if (route === '/api/sales-orders' && method === 'POST') return handleCreateSalesOrder(payload);
  if ((match = route.match(/^\/api\/sales-order-lines\/(\d+)\/ship$/)) && method === 'POST') return handleShipCartons(match[1], payload);
  if (route === '/api/defect-codes' && method === 'POST') return handleCreateDefectCode(payload);

  throw new Error(`Desteklenmeyen işlem: ${method} ${route}`);
};

// =========================================================================
// Auth Lifecycle
// =========================================================================

el('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setAuthStatus('Giriş yapılıyor…');
  try {
    await signInWithEmailAndPassword(auth, el('loginEmail').value.trim(), el('loginPassword').value);
    el('loginPassword').value = '';
  } catch (error) {
    setAuthStatus(`Giriş başarısız: ${error.message}`, true);
  }
});

el('logoutButton').addEventListener('click', () => {
  signOut(auth).catch((error) => setAuthStatus(error.message, true));
});

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.yarnConnected = false;
    el('authScreen').hidden = false;
    el('workspace').hidden = true;
    el('topActions').hidden = true;
    setAuthStatus('');
    return;
  }

  setAuthStatus('Yetki kontrol ediliyor…');
  try {
    const authDoc = await getDoc(doc(db, 'authorizedUsers', user.uid));
    if (!authDoc.exists() || authDoc.data().enabled !== true) {
      await signOut(auth);
      setAuthStatus(
        `Bu hesap henüz yetkilendirilmemiş.\nFirebase Console > Firestore > authorizedUsers koleksiyonuna belge kimliği "${user.uid}" ve enabled: true ekleyin.`,
        true
      );
      return;
    }

    setAuthStatus('Başlangıç verileri kontrol ediliyor…');
    await ensureSeeded();

    el('userBadge').textContent = user.email || user.uid;
    el('authScreen').hidden = true;
    el('workspace').hidden = false;
    el('topActions').hidden = false;
    setAuthStatus('');

    window.yarnConnected = true;
    window.dispatchEvent(new Event('yarn-ready'));
  } catch (error) {
    setAuthStatus(`Bağlantı hatası: ${error.message}`, true);
  }
});
