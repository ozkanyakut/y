import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-app.js';
import { getAuth, onAuthStateChanged, connectAuthEmulator } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-auth.js';
import { getFirestore, doc, getDoc, collection, query, where, getDocs, connectFirestoreEmulator } from 'https://www.gstatic.com/firebasejs/12.0.0/firebase-firestore.js';

// ISO/IEC 15417 Code 128 bar/space module width patterns (indices 0..106)
const CODE128_PATTERNS = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_B = 104;
const STOP_CODE = 106;
const SVG_NS = 'http://www.w3.org/2000/svg';

function encodeCode128B(value) {
  const text = String(value);
  if (!text.length) throw new Error('Barkod değeri boş olamaz.');
  const codes = [START_B];
  let checksum = START_B;
  for (let i = 0; i < text.length; i++) {
    const charCode = text.charCodeAt(i);
    if (charCode < 32 || charCode > 126) {
      throw new Error(`Code 128 için desteklenmeyen karakter: ${text[i]}`);
    }
    const symbolValue = charCode - 32;
    codes.push(symbolValue);
    checksum += symbolValue * (i + 1);
  }
  codes.push(checksum % 103);
  codes.push(STOP_CODE);
  return codes;
}

function renderBarcode(value) {
  const codes = encodeCode128B(value);
  const svg = document.createElementNS(SVG_NS, 'svg');
  let x = 10; // 10-module left quiet zone
  for (const code of codes) {
    const pattern = CODE128_PATTERNS[code];
    for (let i = 0; i < pattern.length; i++) {
      const width = Number(pattern[i]);
      if (i % 2 === 0) {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', x);
        rect.setAttribute('y', 4);
        rect.setAttribute('width', width);
        rect.setAttribute('height', 50);
        rect.setAttribute('fill', '#111');
        svg.append(rect);
      }
      x += width;
    }
  }
  const totalWidth = x + 10; // 10-module right quiet zone
  svg.setAttribute('viewBox', `0 0 ${totalWidth} 72`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', String(value));
  const text = document.createElementNS(SVG_NS, 'text');
  text.textContent = String(value);
  text.setAttribute('x', totalWidth / 2);
  text.setAttribute('y', 67);
  text.setAttribute('text-anchor', 'middle');
  text.setAttribute('font-size', '10');
  svg.append(text);
  return svg;
}

async function initFirebase() {
  const response = await fetch('/__/firebase/init.json');
  if (!response.ok) throw new Error('Firebase Hosting yapılandırması bulunamadı.');
  const config = await response.json();
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);
  if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  }
  return { auth, db };
}

const statusEl = document.getElementById('status');
const titleEl = document.getElementById('pageTitle');
const sheetEl = document.getElementById('sheet');

try {
  const { auth, db } = await initFirebase();
  onAuthStateChanged(auth, async (user) => {
    if (!user) {
      statusEl.textContent = 'Etiketleri görmek için önce ana sayfadan giriş yapın.';
      return;
    }
    try {
      const path = new URLSearchParams(location.search).get('path') || '';
      const parts = path.split('/').filter(Boolean);
      const [, kind, identifier] = parts;
      if (!kind || !identifier) throw new Error('Geçersiz etiket adresi.');

      let pageTitle = 'Barkod etiketleri';
      let labels = [];

      if (kind === 'team') {
        const teamSnap = await getDoc(doc(db, 'teams', String(identifier)));
        if (!teamSnap.exists()) throw new Error('Takım bulunamadı.');
        const team = teamSnap.data();
        const woSnap = await getDoc(doc(db, 'work_orders', String(team.work_order_id)));
        if (!woSnap.exists()) throw new Error('İş emri bulunamadı.');
        const wo = woSnap.data();
        const bobbinsSnap = await getDocs(query(collection(db, 'bobbins'), where('team_id', '==', Number(team.id))));
        const bobbins = bobbinsSnap.docs.map((d) => d.data()).sort((a, b) => a.position_number - b.position_number);
        pageTitle = `${wo.number} — Takım ${team.team_number} bobin etiketleri`;
        labels = bobbins.map((b) => ({
          barcode: b.barcode,
          title: `Takım ${team.team_number} / Pozisyon ${b.position_number}`,
          detail: wo.finished_lot_code,
        }));
      } else if (kind === 'carton') {
        const cartonSnap = await getDoc(doc(db, 'cartons', String(identifier).toUpperCase()));
        if (!cartonSnap.exists()) throw new Error('Koli bulunamadı.');
        const carton = cartonSnap.data();
        const itemSnap = await getDoc(doc(db, 'items', String(carton.product_item_id)));
        const item = itemSnap.exists() ? itemSnap.data() : { sku: '', name: '' };
        const gradeText = carton.quality_grade === 'first' ? '1. Kalite' : '2. Kalite';
        const netText = Number(carton.net_weight_kg || 0).toFixed(3);
        pageTitle = 'Koli etiketi';
        labels = [{
          barcode: carton.barcode,
          title: item.name || item.sku,
          detail: `${item.sku} | ${carton.finished_lot_code} | ${gradeText} | Net: ${netText} kg`,
        }];
      } else {
        throw new Error('Desteklenmeyen etiket türü.');
      }

      if (!labels.length) throw new Error('Etiket bulunamadı.');
      document.title = pageTitle;
      titleEl.textContent = pageTitle;
      sheetEl.replaceChildren();
      for (const label of labels) {
        const article = document.createElement('article');
        const h2 = document.createElement('h2');
        h2.textContent = label.title;
        const p = document.createElement('p');
        p.textContent = label.detail;
        article.append(h2, renderBarcode(label.barcode), p);
        sheetEl.append(article);
      }
      statusEl.textContent = `${labels.length} etiket hazır (Code 128)`;
    } catch (error) {
      statusEl.textContent = error.message || 'Etiketler yüklenemedi.';
    }
  });
} catch (error) {
  statusEl.textContent = error.message || 'Başlatma hatası.';
}
