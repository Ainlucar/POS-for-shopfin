/* Shopfin POS
   ข้อมูลอยู่บน Firebase (ดู cloud.js) แยกตามสาขา  ในเครื่องเก็บแค่ตะกร้า บิลพัก และบิลที่รอส่ง */
'use strict';

const KEY = 'shopfin-pos-v2';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const r2 = n => Math.round(n * 100) / 100;
const baht = n => '฿' + r2(n).toLocaleString('th-TH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const hm = t => new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
const PAY = { cash: 'เงินสด', qr: 'พร้อมเพย์', transfer: 'โอน/บัตร', debt: 'ค้างจ่าย' };
const DEFAULT_QUICK = [20, 25, 29, 35, 39, 45, 49, 59, 69, 79, 89, 99];
const isTouch = matchMedia('(pointer:coarse)').matches;

/* ---------- โครงข้อมูลของร้านที่เปิดอยู่ (cloud.js เติมของจริงหลัง login) ---------- */
function blankData() {
  return {
    settings: { shop: 'Shopfin', promptpay: '', footer: 'ขอบคุณที่อุดหนุนนะคะ 🎀', rcHead: '', rcQr: false, wake: false, sound: true, quick: DEFAULT_QUICK, maxPrice: 300 },
    products: [], bills: [], held: [], shifts: [], debtPays: [], seq: 0, cart: { items: [], disc: null }
  };
}
let S = blankData();
let SHOP = null;  // 'tsh' | 'dmk' ร้านที่เปิดอยู่
// บันทึก = เก็บในเครื่อง + ส่งขึ้นคลาวด์ (cloud.js)
const save = () => window.CLOUD?.save();

/* ---------- เสียง / toast ---------- */
let actx;
function beep(f = 880, ms = 60) {
  if (!S.settings.sound) return;
  try {
    actx ??= new (window.AudioContext || window.webkitAudioContext)();
    const o = actx.createOscillator(), g = actx.createGain();
    o.frequency.value = f; g.gain.value = .08; o.connect(g).connect(actx.destination);
    o.start(); o.stop(actx.currentTime + ms / 1000);
  } catch { /* ไม่มีเสียงก็ไม่เป็นไร */ }
}
let toastT;
function toast(msg, undo) {
  const t = $('#toast');
  t.innerHTML = '<span>' + esc(msg) + '</span>' + (undo ? '<button type="button">ย้อนกลับ</button>' : '');
  if (undo) t.querySelector('button').onclick = () => { undo(); t.classList.remove('show'); };
  t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), undo ? 5000 : 2400);
}
// ประกาศให้โปรแกรมอ่านหน้าจอ (ไม่เห็นบนจอ)
function say(text) { const s = $('#sr'); s.textContent = ''; setTimeout(() => { s.textContent = text; }, 30); }
// ข้อความผิดพลาดใต้ช่องกรอก: บอกว่าผิดอะไร แล้วโฟกัสกลับไปที่ช่อง
function fieldErr(inp, msg) {
  inp.setAttribute('aria-invalid', 'true');
  let m = inp.parentElement.querySelector('.err');
  if (!m) {
    m = document.createElement('small'); m.className = 'err'; m.setAttribute('role', 'alert');
    m.id = (inp.id || inp.name || 'f') + '-err'; inp.after(m); inp.setAttribute('aria-describedby', m.id);
  }
  m.textContent = msg; inp.focus();
  inp.addEventListener('input', () => { inp.removeAttribute('aria-invalid'); inp.removeAttribute('aria-describedby'); m.remove(); }, { once: true });
  return false;
}
const thaiDate = day => new Date(day + 'T00:00').toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/* ---------- สิทธิ์: แอดมินเห็นทุกอย่าง ลูกน้องเห็นแค่หน้าขาย ----------
   หน้าเว็บแค่ซ่อนเมนู ที่กันข้อมูลจริงคือ firestore.rules (ลูกน้องอ่านบิล/ยอดขายไม่ได้เลย) */
let ROLE = null; // 'admin' | 'staff' ตั้งโดย cloud.js หลัง login
const isAdmin = () => ROLE === 'admin';
function paintRole() {
  document.body.classList.toggle('role-admin', isAdmin());
  document.body.classList.toggle('role-staff', ROLE === 'staff');
  $$('.tab').forEach(b => { b.hidden = !isAdmin() && b.dataset.view !== 'sell'; });
  $('.tabs').hidden = !isAdmin();
}
function ownerGate(then) { if (isAdmin()) return then(); toast('ทำได้เฉพาะแอดมิน'); }

/* ---------- เมนู ---------- */
let view = 'sell';
function go(v) {
  if (v !== 'sell' && !isAdmin()) v = 'sell'; // ลูกน้อง: หน้าขายอย่างเดียว
  if (view === 'settings' && v !== 'settings' && setDirty) return confirmLeave(v);
  view = v;
  $$('.tab').forEach(b => b.classList.toggle('on', b.dataset.view === v));
  $$('.view').forEach(s => s.classList.toggle('on', s.id === 'view-' + v));
  ({ sell: renderSell, products: renderProducts, report: renderReport, debt: renderDebt, settings: renderSettings })[v]();
  if (v === 'sell') focusEntry();
}
$$('.tab').forEach(b => b.onclick = () => go(b.dataset.view));

/* ---------- หน้าขาย ---------- */
const entry = $('#entry');
// มือถือ/แท็บเล็ต: ไม่โฟกัสเอง จะได้ไม่เด้งคีย์บอร์ดบังจอ  คอม: โฟกัสค้างไว้ให้เครื่องยิงบาร์โค้ดใช้ได้ตลอด
const focusEntry = () => { if (!isTouch && !dlg.open && view === 'sell') entry.focus(); };

function renderSell() { renderQuick(); renderCats(); renderGrid(); renderCart(); updateEntryLabel(); renderDash(); }

/* แถบทักทายบนหน้าขาย */
function renderDash() {
  const h = new Date().getHours();
  $('#helloT').textContent = (h < 11 ? 'อรุณสวัสดิ์ค่ะ' : h < 16 ? 'สวัสดีตอนบ่ายค่ะ' : h < 19 ? 'สวัสดีตอนเย็นค่ะ' : 'สวัสดีตอนค่ำค่ะ') + ' 🎀';
  if (!$('#helloS').dataset.on) cheer();
}
/* ข้อความให้กำลังใจ (ไม่บอกยอดขาย) เปลี่ยนทุก 25 วินาที หรือแตะเพื่อเปลี่ยน */
const CHEERS = [
  'ยิ้มหน่อยค่ะ ลูกค้าเห็นแล้วจะซื้อเพิ่มอีกชิ้น 😊',
  'ทอนเงินถูก = เทพ ✨ วันนี้เทพแน่นอน',
  'ของ 20 บาท แต่ความน่ารักของเรา priceless 💖',
  'เหนื่อยก็พักดื่มน้ำนะ เมโลดี้เป็นห่วง 🥤',
  'สแกนไว ทอนไว เลิกงานไว 🏃‍♀️💨',
  'ลูกค้าถามว่ามีอะไรใหม่ ตอบว่า “มีหนูไงคะ” 🎀',
  'วันนี้เป็นวันที่ดี เพราะเรามาทำงานแล้ว 🌼',
  'ถ้าลูกค้าต่อราคา ให้ส่งยิ้มแทนส่วนลด 😁',
  'เก็บของเข้าที่ = บุญ เก็บไม่เข้าที่ = หาไม่เจอ 🙈',
  'ทุกบิลที่ขายได้ เมโลดี้ได้สตรอว์เบอร์รี่ 1 ลูก 🍓',
  'อย่าลืมถาม “รับถุงไหมคะ” ช่วยโลกได้นิดนึง 🌏',
  'ขี้เกียจนิดหน่อยได้ แต่ห้ามขี้เกียจทอนเงิน 💸',
  'ลูกค้าเยอะ = ร้านปัง ลูกค้าน้อย = ได้จัดชั้น 🧹',
  'มือไวเหมือนแคชเชียร์ระดับโลก 🏆',
  'ข้าวกินยัง? ท้องว่างแล้วคิดเลขผิดนะ 🍚',
  'ปุ่มเยอะแต่ไม่ต้องกลัว เมโลดี้อยู่ข้างๆ 🐰',
  'ลูกค้าคนต่อไปอาจเป็นลูกค้าประจำของเรา ✌️',
  'ยืดเส้นยืดสายหน่อย ไหล่จะได้ไม่ร้องไห้ 🙆‍♀️',
  'ใจเย็นๆ เครื่องคิดเลขไม่หนีไปไหน 😌',
  'ยิ้มแล้วโลกสดใส ไม่ยิ้มโลกก็สดใสอยู่ดี แต่ยิ้มดีกว่า 😄',
  'วันนี้ทำดีแล้ว พรุ่งนี้ทำดีอีก เดี๋ยวก็ชินเอง 💪',
  'ของหมดไม่ใช่ความผิดเรา แต่ต้องบอกเจ้าของนะ 📝',
  'คนที่สแกนบาร์โค้ดติดตั้งแต่ครั้งแรก คือคนพิเศษ 🔫✨',
  'ทำงานเหนื่อยไหม? เหนื่อย แต่เราน่ารักไหม? น่ารัก 💗',
];
const CHEERS_TIME = [
  [h => h < 11, 'เช้านี้สดใส กาแฟแก้วแรกอยู่ไหนนะ ☕'],
  [h => h >= 11 && h < 14, 'ใกล้เที่ยงแล้ว ท้องร้องเพลงยัง 🍜'],
  [h => h >= 14 && h < 17, 'บ่ายแก่ๆ ง่วงได้ แต่อย่าหลับหน้าเครื่องนะ 😴'],
  [h => h >= 17, 'อีกนิดเดียวก็ได้กลับบ้านแล้ว สู้ๆ 🌙'],
];
let lastCheer = -1, cheerT;
// เปลี่ยนข้อความแบบนุ่มๆ: ของเก่าจางลอยขึ้น ของใหม่จางลอยเข้ามาจากข้างล่าง กล่องยืด/หดตามความสูงข้อความ
function swapText(el, text) {
  if (!el.textContent.trim() || matchMedia('(prefers-reduced-motion:reduce)').matches || !el.animate) { el.textContent = text; return; }
  const ease = 'cubic-bezier(.22,.8,.3,1)', from = el.offsetHeight;
  el.getAnimations().forEach(a => a.cancel());
  el.animate([{ opacity: 1, transform: 'none', filter: 'blur(0)' }, { opacity: 0, transform: 'translateY(-10px)', filter: 'blur(3px)' }], { duration: 280, easing: 'ease-in', fill: 'forwards' })
    .finished.then(() => {
      el.textContent = text;
      const to = el.offsetHeight;
      el.getAnimations().forEach(a => a.cancel());
      el.animate([{ opacity: 0, transform: 'translateY(12px)', filter: 'blur(3px)', height: from + 'px' }, { opacity: 1, transform: 'none', filter: 'blur(0)', height: to + 'px' }], { duration: 520, easing: ease });
    }).catch(() => {});
}
function cheer() {
  const el = $('#helloS'); el.dataset.on = '1';
  const h = new Date().getHours(), pool = [...CHEERS, ...CHEERS_TIME.filter(([f]) => f(h)).map(([, t]) => t)];
  let i; do { i = Math.floor(Math.random() * pool.length); } while (i === lastCheer && pool.length > 1);
  lastCheer = i;
  swapText(el, pool[i]);
  clearTimeout(cheerT); cheerT = setTimeout(cheer, 25000);
}
$('#hello').addEventListener('click', () => { cheer(); focusEntry(); });
document.addEventListener('click', e => { const g = e.target.closest('[data-go]'); if (g) go(g.dataset.go); });

/* โหมด คีย์ราคา / เลือกสินค้า */
let mode = 'keys';
function setMode(m) {
  mode = m;
  $$('.mode-btn').forEach(b => { const on = b.dataset.mode === m; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); b.tabIndex = on ? 0 : -1; });
  $('#pane-keys').classList.toggle('on', m === 'keys');
  $('#pane-items').classList.toggle('on', m === 'items');
  if (m === 'items') renderGrid();
}
$$('.mode-btn').forEach(b => b.onclick = () => { setMode(b.dataset.mode); if (b.dataset.mode === 'items' && !isTouch) $('#search').focus(); });
// ลูกศรซ้าย/ขวาสลับแท็บ ตามแบบแผนของ tablist
$('.mode-tabs').addEventListener('keydown', e => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const next = mode === 'keys' ? 'items' : 'keys'; setMode(next); $(`#tab-${next}`).focus();
});

/* ปุ่มราคาด่วน: แตะครั้งเดียวใส่ตะกร้า  คอม: Alt+1 … Alt+0 = ปุ่มที่ 1–10 */
const hotkey = i => i < 9 ? String(i + 1) : i === 9 ? '0' : '';
function renderQuick() {
  $('#quick').innerHTML = S.settings.quick.map((p, i) => `<button type="button" class="qp" data-p="${p}"${hotkey(i) ? ` aria-keyshortcuts="Alt+${hotkey(i)}"` : ''}>฿${p}${hotkey(i) ? `<span class="hk" aria-hidden="true">Alt+${hotkey(i)}</span>` : ''}</button>`).join('');
}
function quickAdd(price) {
  // พิมพ์จำนวนแล้วกด x ไว้ก่อน เช่น "3x" แล้วแตะ ฿20 = 3 ชิ้น (ต้องมี x กันแตะพลาดแล้วได้ 20 ชิ้น)
  const m = entry.value.trim().match(/^(\d+(?:\.\d+)?)\s*[×x*]$/i);
  const qty = m && +m[1] > 0 ? +m[1] : 1;
  addKeyed(price, qty);
  entry.value = ''; updateEntryLabel(); focusEntry();
}
$('#quick').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) quickAdd(+b.dataset.p); });


/* อ่านสิ่งที่พิมพ์: "25" = ราคา, "3×25" = 3 ชิ้น ชิ้นละ 25, ตัวเลขยาว = บาร์โค้ด, ตัวหนังสือ = ค้นหา */
function parseEntry(raw) {
  const v = raw.trim().replace(/,/g, '');
  if (!v) return { kind: 'empty' };
  let qty = 1, body = v;
  const q = v.match(/^(\d+(?:\.\d+)?)\s*[×x*]$/i); // "3×" = ใส่จำนวนแล้ว รอสแกน/ราคา
  if (q) return +q[1] > 0 ? { kind: 'partial', qty: +q[1] } : { kind: 'empty' };
  const m = v.match(/^(\d+(?:\.\d+)?)\s*[×x*]\s*(.+)$/i);
  if (m) { qty = parseFloat(m[1]); body = m[2].trim(); }
  if (!body) return { kind: 'partial', qty };
  const prod = S.products.find(p => p.barcode && p.barcode === body);
  if (prod) return { kind: 'product', prod, qty };
  if (/^\d{7,}$/.test(body)) return { kind: 'unknown', code: body, qty };
  if (/^\d+(\.\d+)?$/.test(body)) { const price = parseFloat(body); return price > 0 ? { kind: 'price', price, qty } : { kind: 'empty' }; }
  return { kind: 'text', text: v };
}
/* F4 = จำนวน (แบบระบบเดิม): กด F4 พิมพ์จำนวน แล้ว Enter/F8 แล้วสแกน  หรือพิมพ์จำนวนก่อนแล้วกด F4
   รับแค่เลขไม่เกิน 4 หลัก กันลืมแล้วยิงบาร์โค้ดเข้ามากลายเป็นจำนวน */
let qtyMode = false;
const qtyOk = v => /^\d{1,4}(\.\d+)?$/.test(v) && +v > 0;
function qtyKey() {
  go('sell'); entry.focus();
  const v = entry.value.trim();
  if (qtyOk(v)) { entry.value = v + '×'; qtyMode = false; }
  else { entry.value = ''; qtyMode = true; }
  updateEntryLabel();
}
function qtyDone() { // จบการใส่จำนวน: "3" -> "3×" รอสแกน/พิมพ์ราคา
  const v = entry.value.trim();
  qtyMode = false;
  if (qtyOk(v)) { entry.value = v + '×'; updateEntryLabel(); return true; }
  updateEntryLabel(); return false;
}
function updateEntryLabel() {
  const p = parseEntry(entry.value), L = $('#entryLabel');
  if (qtyMode) { L.innerHTML = '<b>จำนวน:</b> พิมพ์ตัวเลข แล้วกด Enter หรือ F8 แล้วสแกน'; return; }
  L.innerHTML = ({
    empty: () => 'สแกนบาร์โค้ด หรือพิมพ์ราคา',
    partial: () => `${p.qty} ชิ้น × <b>สแกนบาร์โค้ด</b> หรือพิมพ์ราคา หรือแตะปุ่มราคา`,
    product: () => `<b>${esc(p.prod.emoji)} ${esc(p.prod.name)}</b> ${p.qty > 1 ? p.qty + ' × ' : ''}${baht(p.prod.price)}`,
    unknown: () => 'บาร์โค้ดนี้ยังไม่มีในระบบ กด Enter เพื่อเพิ่ม',
    price: () => p.qty > 1 ? `${p.qty} ชิ้น × ${baht(p.price)} = <b>${baht(p.qty * p.price)}</b>` : `ราคา <b>${baht(p.price)}</b> กด Enter ใส่ตะกร้า`,
    text: () => 'กด Enter เพื่อค้นหาสินค้า',
  })[p.kind]();
}
entry.addEventListener('input', updateEntryLabel);
$('#entryForm').addEventListener('submit', e => { e.preventDefault(); submitEntry(); });

function submitEntry() {
  if (qtyMode && qtyOk(entry.value.trim())) { qtyDone(); return focusEntry(); }
  qtyMode = false;
  const p = parseEntry(entry.value);
  if (p.kind === 'empty' || p.kind === 'partial') return focusEntry();
  if (p.kind === 'product') addToCart(p.prod.id, p.qty);
  else if (p.kind === 'price') {
    if (S.settings.maxPrice > 0 && p.price > S.settings.maxPrice) { const raw = entry.value; entry.value = ''; updateEntryLabel(); return confirmBigPrice(p, raw); }
    addKeyed(p.price, p.qty);
  }
  else if (p.kind === 'unknown') { entry.value = ''; updateEntryLabel(); return unknownBarcode(p.code, p.qty); }
  else { $('#search').value = p.text; setMode('items'); }
  entry.value = ''; updateEntryLabel(); focusEntry();
}

// ราคาสูงผิดปกติ (เช่นพิมพ์ 250 แทน 25) ถามก่อนใส่ตะกร้า
function confirmBigPrice(p, raw) {
  openDlg(`${head('ราคานี้ถูกไหม?')}<div class="due"><div class="k">${p.qty > 1 ? p.qty + ' ชิ้น × ' : ''}ราคาที่คีย์</div><div class="v">${baht(p.price)}</div></div>
    <p class="hint">สูงกว่า ${baht(S.settings.maxPrice)} ที่ตั้งไว้ (เปลี่ยนได้ในตั้งค่า)</p>
    <div class="foot"><button type="button" class="btn ghost" id="bpFix">แก้ราคา</button><button type="button" class="btn" id="bpOk" data-primary>ใช่ ใส่ตะกร้า</button></div>`, f => {
    f.querySelector('#bpOk').onclick = () => { closeDlg(); addKeyed(p.price, p.qty); };
    f.querySelector('#bpFix').onclick = () => { closeDlg(); entry.value = raw; updateEntryLabel(); setTimeout(() => entry.focus(), 0); };
    f.querySelector('#bpOk').focus();
  });
}

function addKeyed(price, qty = 1) {
  price = r2(price); qty = r2(qty);
  const pid = 'price-' + price;
  const line = S.cart.items.find(i => i.pid === pid);
  if (line) line.qty = r2(line.qty + qty);
  else S.cart.items.push({ pid, name: 'สินค้า ' + baht(price), price, qty });
  save(); renderCart(pid);
}

function unknownBarcode(code, qty) {
  if (!isAdmin()) return openDlg(`${head('ไม่พบบาร์โค้ดนี้')}<p class="hint">รหัส <b>${esc(code)}</b> ยังไม่มีในระบบ ใส่ราคาเพื่อขายครั้งนี้ได้ (บอกแอดมินให้เพิ่มสินค้า)</p>
    <label>ราคา (บาท)<input class="big-input" id="ubp" inputmode="decimal" placeholder="20"></label>
    <div class="foot"><button type="button" class="btn" id="ubonce" data-primary>ใส่ตะกร้า</button></div>`, f => {
    const pi = f.querySelector('#ubp'); pi.focus();
    f.querySelector('#ubonce').onclick = () => { const v = parseFloat(pi.value); if (!(v > 0)) return fieldErr(pi, 'ใส่ราคามากกว่า 0 บาท'); addKeyed(r2(v), qty); closeDlg(); };
  });
  openDlg(`${head('บาร์โค้ดใหม่')}<p class="hint">รหัส <b>${esc(code)}</b> ยังไม่มีในระบบ ใส่ชื่อกับราคาครั้งเดียว ครั้งหน้าสแกนแล้วขึ้นเลย</p>
    <label>ราคา (บาท)<input class="big-input" id="ubp" inputmode="decimal" placeholder="20"></label>
    <label>ชื่อสินค้า (ไม่ใส่ก็ได้)<input id="ubn" placeholder="เช่น แก้วลายหมี"></label>
    <div class="foot"><button type="button" class="btn ghost" id="ubonce">ขายครั้งนี้ ไม่บันทึก</button><button type="button" class="btn" id="ubsave">บันทึก + ใส่ตะกร้า</button></div>`, f => {
    const pi = f.querySelector('#ubp'); pi.focus();
    const price = () => { const v = parseFloat(pi.value); if (!(v > 0)) { fieldErr(pi, 'ใส่ราคามากกว่า 0 บาท'); return 0; } return r2(v); };
    f.querySelector('#ubonce').onclick = () => { const v = price(); if (v) { addKeyed(v, qty); closeDlg(); } };
    const ok = () => {
      const v = price(); if (!v) return;
      const p = { id: uid(), name: f.querySelector('#ubn').value.trim() || 'สินค้า ' + code.slice(-4), price: v, cat: 'อื่นๆ', emoji: '🛍️', stock: 0, low: 0, barcode: code, fav: false };
      S.products.push(p); save(); closeDlg(); addToCart(p.id, qty); toast('บันทึกบาร์โค้ดแล้ว');
    };
    f.querySelector('#ubsave').onclick = ok;
    f.querySelector('#ubn').onkeydown = pi.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  });
}

/* เลือกสินค้า */
let cat = 'ทั้งหมด';
const norm = s => String(s).toLowerCase().replace(/\s+/g, '');
function renderCats() {
  const list = ['ทั้งหมด', ...new Set(S.products.map(p => p.cat).filter(Boolean))];
  if (!list.includes(cat)) cat = 'ทั้งหมด';
  $('#cats').innerHTML = list.map(c => `<button class="chip${c === cat ? ' on' : ''}" data-c="${esc(c)}">${esc(c)}</button>`).join('');
}
$('#cats').addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (!b) return; cat = b.dataset.c; $('#search').value = ''; renderCats(); renderGrid(); });
function renderGrid() {
  const q = norm($('#search').value);
  let list = S.products;
  if (q) list = list.filter(p => norm(p.name + p.cat).includes(q) || (p.barcode && p.barcode.includes(q)));
  else if (cat !== 'ทั้งหมด') list = list.filter(p => p.cat === cat);
  list = [...list].sort((a, b) => b.fav - a.fav);
  const inCart = Object.fromEntries(S.cart.items.map(i => [i.pid, i.qty]));
  $('#grid').innerHTML = list.length ? list.map(p => {
    const cls = p.stock <= 0 ? ' out' : p.stock <= p.low ? ' low' : '';
    const st = p.stock <= 0 ? 'หมด' : `เหลือ ${p.stock}`;
    return `<button class="item${cls}" data-id="${p.id}">
      ${inCart[p.id] ? `<span class="incart">${inCart[p.id]}</span>` : ''}
      <span class="emo">${esc(p.emoji || '🛍️')}</span><span class="nm">${p.fav ? '⭐ ' : ''}${esc(p.name)}</span>
      <span class="pr">${baht(p.price)}</span><span class="st">${st}</span></button>`;
  }).join('') : `<div class="nores">ไม่พบ “${esc($('#search').value)}”${isAdmin() ? '<button class="btn sm" id="quickAdd">+ เพิ่มเป็นสินค้าใหม่</button>' : ''}</div>`;
  const qa = $('#quickAdd'); if (qa) qa.onclick = () => editProduct(null, { name: $('#search').value });
}
$('#grid').addEventListener('click', e => { const b = e.target.closest('.item'); if (b) addToCart(b.dataset.id); });
$('#search').addEventListener('input', renderGrid);
$('#search').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  const shown = $$('#grid .item');
  if (shown.length === 1) { addToCart(shown[0].dataset.id); e.target.value = ''; renderGrid(); }
});

function addToCart(pid, qty = 1) {
  const p = S.products.find(x => x.id === pid); if (!p) return;
  const line = S.cart.items.find(i => i.pid === pid);
  const want = (line?.qty || 0) + qty;
  if (isAdmin() && p.stock < want && p.low > 0) toast(p.stock <= 0 ? `${p.name} สต็อกหมดแล้ว (ขายต่อได้)` : `${p.name} เหลือแค่ ${p.stock}`);
  if (line) line.qty = r2(line.qty + qty);
  else S.cart.items.push({ pid, name: p.name, price: p.price, qty });
  beep(); save(); renderCart(pid); if (mode === 'items') renderGrid();
}

/* ตะกร้า */
function discAmount(sub) {
  const d = S.cart.disc; if (!d || !d.value) return 0;
  return Math.min(sub, r2(d.type === '%' ? sub * d.value / 100 : d.value));
}
const cartSub = () => r2(S.cart.items.reduce((s, i) => s + i.price * i.qty, 0));
const cartTotal = () => { const sub = cartSub(); return Math.max(0, r2(sub - discAmount(sub))); };

let lastPid = null; // บรรทัดที่เพิ่งใส่ล่าสุด: ปุ่ม + / - / Delete บนคีย์บอร์ดจะทำกับบรรทัดนี้
function renderCart(flashId) {
  const items = S.cart.items, sub = cartSub(), disc = discAmount(sub), total = cartTotal();
  const qty = r2(items.reduce((s, i) => s + i.qty, 0));
  if (flashId) lastPid = flashId;
  $('#lines').innerHTML = items.map((i, n) => `<li class="line${i.pid === flashId ? ' flash' : ''}" data-n="${n}">
      <div><div class="nm">${esc(i.name)}</div><div class="unit">${baht(i.price)} × ${i.qty}</div></div>
      <div class="amt">${baht(i.price * i.qty)}</div>
      <div class="qty"><button type="button" data-a="-" aria-label="ลดจำนวน ${esc(i.name)}">−</button><input class="n" value="${i.qty}" inputmode="decimal" aria-label="จำนวน ${esc(i.name)}"><button type="button" data-a="+" aria-label="เพิ่มจำนวน ${esc(i.name)}">+</button>
      <button type="button" class="del" data-a="x" aria-label="ลบ ${esc(i.name)}">✕</button></div></li>`).join('');
  $('#cartEmpty').hidden = items.length > 0;
  $('#lines').hidden = !items.length;
  $('#sub').textContent = baht(sub);
  $('#discRow').hidden = !disc;
  $('#discShow').textContent = disc ? '−' + baht(disc) + (S.cart.disc.type === '%' ? ` (${S.cart.disc.value}%)` : '') : '';
  $('#total').textContent = baht(total);
  $('#cartHeadTotal').textContent = baht(total);
  $('#cartQty').textContent = qty; $('#cartQtyM').textContent = qty;
  $('#payBtn').disabled = $('#payMini').disabled = !items.length;
  $('#heldCount').textContent = S.held.length;
  const fl = $('#lines .flash'); if (fl) fl.scrollIntoView({ block: 'nearest' });
  const added = flashId && items.find(i => i.pid === flashId);
  if (added) {
    $('#cartLast').textContent = `+ ${added.name} (${added.qty})`;
    const h = $('#cartHead'); h.classList.remove('bump'); void h.offsetWidth; h.classList.add('bump'); // มือถือ: แถบล่างเด้งให้เห็นว่าเข้าแล้ว
    say(`เพิ่ม ${added.name} จำนวน ${added.qty} รวม ${baht(total)}`);
  } else if (!items.length) $('#cartLast').textContent = '';
}

// a: '+' | '-' | 'x'
function lineAct(n, a) {
  const line = S.cart.items[n]; if (!line) return;
  if (a === '+') line.qty = r2(line.qty + 1);
  if (a === '-') line.qty = r2(line.qty - 1);
  if (a === 'x' || line.qty <= 0) {
    const removed = S.cart.items.splice(n, 1)[0];
    if (a === '-') removed.qty = 1; // ย้อนกลับแล้วได้ 1 ชิ้นคืน ไม่ใช่ 0
    toast(`ลบ ${removed.name} แล้ว`, () => { S.cart.items.splice(n, 0, removed); save(); renderCart(); if (mode === 'items') renderGrid(); });
    save(); renderCart(); say(`ลบ ${removed.name} แล้ว`);
  } else if (a === '+') { save(); renderCart(line.pid); }
  else { save(); renderCart(); say(`${line.name} เหลือ ${line.qty}`); }
  if (mode === 'items') renderGrid();
}
$('#lines').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  lineAct(+b.closest('.line').dataset.n, b.dataset.a);
});
$('#lines').addEventListener('change', e => {
  if (!e.target.classList.contains('n')) return;
  const n = +e.target.closest('.line').dataset.n, v = parseFloat(e.target.value);
  if (v > 0) S.cart.items[n].qty = r2(v); else S.cart.items.splice(n, 1);
  save(); renderCart(); if (mode === 'items') renderGrid();
});
// มือถือ: ตะกร้าเป็นแผ่นเลื่อนขึ้นจากล่าง มีพื้นมืดด้านหลัง แตะพื้นมืดหรือกด Esc เพื่อปิด
function setCartOpen(o) { $('#cart').classList.toggle('open', o); $('#cartToggle').setAttribute('aria-expanded', o); $('#scrim').hidden = !o; }
$('#cartToggle').onclick = () => setCartOpen(!$('#cart').classList.contains('open'));
$('#scrim').onclick = () => setCartOpen(false);
$('#payMini').onclick = () => openPay();

$('#clearBtn').onclick = () => {
  if (!S.cart.items.length) return;
  const old = S.cart; S.cart = { items: [], disc: null };
  save(); renderCart(); if (mode === 'items') renderGrid();
  toast('ล้างตะกร้าแล้ว', () => { S.cart = old; save(); renderCart(); if (mode === 'items') renderGrid(); });
};

/* ---------- dialog helper ---------- */
const dlg = $('#dlg');
// ปุ่มปิด ✕ อยู่ท้ายสุดของ dialog (ลำดับ Tab สุดท้าย) จะได้ไม่ถูกโฟกัสก่อนแล้วโดน Enter ปิดทิ้ง
function openDlg(html, onReady, wide = false) {
  $('#dlgBody').innerHTML = html + '<button class="x" value="close" aria-label="ปิด">✕</button>';
  dlg.classList.toggle('wide', wide);
  const t = $('#dlgBody').querySelector('h3, [data-title]');
  if (t) { t.id ||= 'dlgT'; dlg.setAttribute('aria-labelledby', t.id); } else dlg.removeAttribute('aria-labelledby');
  if (!dlg.open) dlg.showModal();
  onReady?.($('#dlgBody'));
}
const closeDlg = () => dlg.close();
dlg.addEventListener('click', e => { if (e.target === dlg) closeDlg(); });
dlg.addEventListener('close', () => setTimeout(focusEntry, 0));
// Enter ในช่องกรอก = กดปุ่มหลักของ dialog (ไม่ใช่ปิด dialog)
$('#dlgBody').addEventListener('keydown', e => {
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT' || e.defaultPrevented) return;
  e.preventDefault(); $('#dlgBody').querySelector('[data-primary]:not(:disabled)')?.click();
});
const head = t => `<h3>${t}</h3>`;

/* ---------- ส่วนลด ---------- */
$('#discBtn').onclick = () => {
  if (!S.cart.items.length) return toast('ตะกร้าว่าง');
  const d = S.cart.disc || { type: '฿', value: '' };
  openDlg(`${head('ส่วนลดท้ายบิล')}
    <div class="methods" style="grid-template-columns:1fr 1fr">
      <button type="button" data-t="฿" class="${d.type === '฿' ? 'on' : ''}" aria-pressed="${d.type === '฿'}"><span>฿</span>ลดเป็นบาท</button>
      <button type="button" data-t="%" class="${d.type === '%' ? 'on' : ''}" aria-pressed="${d.type === '%'}"><span>%</span>ลดเป็นเปอร์เซ็นต์</button></div>
    <input class="big-input" id="dv" inputmode="decimal" value="${d.value}" placeholder="0" aria-label="ส่วนลด">
    <div class="foot"><button type="button" class="btn ghost" id="dclr">ไม่ลด</button><button type="button" class="btn" id="dok">ตกลง</button></div>`, f => {
    let t = d.type;
    f.querySelectorAll('[data-t]').forEach(b => b.onclick = () => { t = b.dataset.t; f.querySelectorAll('[data-t]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); });
    const dv = f.querySelector('#dv'); dv.focus();
    f.querySelector('#dclr').onclick = () => { S.cart.disc = null; save(); renderCart(); closeDlg(); };
    const ok = () => { const v = parseFloat(dv.value) || 0; S.cart.disc = v > 0 ? { type: t, value: t === '%' ? Math.min(v, 100) : v } : null; save(); renderCart(); closeDlg(); };
    f.querySelector('#dok').onclick = ok;
    dv.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  });
};

/* ---------- พักบิล ---------- */
$('#holdBtn').onclick = () => {
  if (!S.cart.items.length) return toast('ตะกร้าว่าง');
  openDlg(`${head('พักบิล')}<label>ชื่อเรียก (ไม่ใส่ก็ได้)<input id="hn" placeholder="เช่น ลุงเสื้อแดง"></label>
    <div class="foot"><button type="button" class="btn" id="hok">พักไว้</button></div>`, f => {
    f.querySelector('#hn').focus();
    const ok = () => {
      S.held.push({ id: uid(), time: Date.now(), name: f.querySelector('#hn').value.trim(), cart: S.cart });
      S.cart = { items: [], disc: null }; save(); renderCart(); renderGrid(); closeDlg(); toast('พักบิลแล้ว เปิดบิลใหม่ได้เลย');
    };
    f.querySelector('#hok').onclick = ok;
    f.querySelector('#hn').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  });
};
$('#heldBtn').onclick = () => {
  openDlg(`${head('บิลที่พักไว้')}${S.held.length ? S.held.map(h => {
    const t = h.cart.items.reduce((s, i) => s + i.price * i.qty, 0);
    return `<div class="held"><div><b>${esc(h.name || 'บิลพัก')}</b> · ${hm(h.time)}<br><span class="hint">${h.cart.items.length} รายการ · ${baht(t)}</span></div>
      <div class="actions"><button type="button" class="btn sm" data-r="${h.id}">เรียกคืน</button><button type="button" class="btn sm danger" data-d="${h.id}">ทิ้ง</button></div></div>`;
  }).join('') : '<p class="empty">ไม่มีบิลที่พักไว้</p>'}`, f => {
    f.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
      const i = S.held.findIndex(h => h.id === b.dataset.r), h = S.held[i];
      if (S.cart.items.length) S.held.push({ id: uid(), time: Date.now(), name: 'สลับมาจากตะกร้า', cart: S.cart });
      S.held.splice(i, 1); S.cart = h.cart; save(); renderCart(); renderGrid(); closeDlg();
    });
    f.querySelectorAll('[data-d]').forEach(b => b.onclick = () => { S.held = S.held.filter(h => h.id !== b.dataset.d); save(); renderCart(); closeDlg(); $('#heldBtn').click(); });
  });
};

/* ---------- บิลล่าสุด (วันนี้) ดู/พิมพ์ซ้ำ ----------
   แอดมิน: ทุกบิลของร้านที่เปิดอยู่  ลูกน้อง: เฉพาะบิลที่ขายจากเครื่องนี้ */
$('#lastBtn').onclick = () => {
  const list = window.CLOUD?.recent() || [];
  openDlg(`${head('บิลล่าสุดวันนี้')}<p class="hint">${isAdmin() ? 'ทุกบิลของร้านนี้' : 'บิลที่ขายจากเครื่องนี้'} · แตะ "ดู" เพื่อดูใบเสร็จ/พิมพ์ซ้ำ</p>
    ${list.length ? `<div class="tbl"><table><thead><tr><th>เลขบิล</th><th>เวลา</th><th>จ่ายด้วย</th><th class="r">ยอด</th><th></th></tr></thead><tbody>${list.map(b => `<tr class="${b.void ? 'voided' : ''}" data-id="${b.id}">
      <td>${b.no}</td><td>${hm(b.time)}</td><td>${PAY[b.pay.method]}${b.void ? ' <span class="tag void">ยกเลิก</span>' : ''}</td><td class="r">${baht(b.total)}</td>
      <td class="r"><button type="button" class="btn sm ghost">ดู</button></td></tr>`).join('')}</tbody></table></div>` : '<p class="empty">วันนี้ยังไม่มีบิล</p>'}`, f => {
    f.querySelector('tbody')?.addEventListener('click', e => { const tr = e.target.closest('tr[data-id]'); if (tr) showBill(list.find(b => b.id === tr.dataset.id)); });
    f.querySelector('tbody button')?.focus();
  });
};

/* ---------- รับเงิน ---------- */
$('#payBtn').onclick = openPay;
function openPay() {
  if (!S.cart.items.length) return;
  const total = cartTotal();
  let method = 'cash';
  // ปุ่มเงินที่ลูกค้าน่าจะยื่นมา: พอดี + ปัดขึ้นเป็นหลัก 10/50/100/500/1000 (เช่น ยอด 516 = 520, 550, 600, 1000)
  const up = n => Math.ceil(total / n) * n;
  const notes = [...new Set([total, up(10), up(20), up(50), up(100), up(500), up(1000)])].filter(n => n >= total).sort((a, b) => a - b).slice(0, 6);
  openDlg(`${head('รับเงิน')}
    <div class="due"><div class="k">ยอดที่ต้องจ่าย</div><div class="v">${baht(total)}</div></div>
    <div class="methods" role="group" aria-label="จ่ายด้วย">${Object.entries({ cash: '💵', qr: '📱', transfer: '💳', debt: '📒' }).map(([k, i]) => `<button type="button" data-m="${k}" class="${k === method ? 'on' : ''}" aria-pressed="${k === method}"><span aria-hidden="true">${i}</span>${PAY[k]}</button>`).join('')}</div>
    <div id="pm"></div>
    <div class="foot"><button type="button" class="btn good" id="confirmPay" style="flex:1;min-height:56px;font-size:1.15rem">✔ ยืนยันรับเงิน</button></div>`, f => {
    const pm = f.querySelector('#pm'), ok = f.querySelector('#confirmPay');
    // ไม่ใส่ยอดพอดีไว้ให้ก่อน: ต้องแตะแบงค์ที่ลูกค้าให้ หรือพิมพ์จำนวน (กันกด Enter ผ่านแล้วทอนผิด)
    let cash = null, customer = '';
    const paint = () => {
      f.querySelectorAll('[data-m]').forEach(b => { b.classList.toggle('on', b.dataset.m === method); b.setAttribute('aria-pressed', b.dataset.m === method); });
      if (method === 'cash') {
        pm.innerHTML = `<div class="cashpad" role="group" aria-label="ลูกค้าให้เงินมา">${notes.map((n, i) => `<button type="button" data-c="${n}" aria-pressed="false">${i === 0 ? `พอดี <small>${baht(n)}</small>` : baht(n)}</button>`).join('')}</div>
          <label>รับเงินมา (แตะแบงค์ หรือพิมพ์จำนวน)<input class="big-input" id="cashIn" inputmode="decimal" placeholder="0" value="${cash ?? ''}"></label>
          <div class="change" id="chg" aria-live="polite"><span>เงินทอน</span><span class="v"></span></div>`;
        const inp = pm.querySelector('#cashIn');
        const upd = () => {
          const raw = inp.value.trim(); cash = raw ? parseFloat(raw.replace(/,/g, '')) || 0 : null;
          pm.querySelectorAll('[data-c]').forEach(b => { const on = cash !== null && +b.dataset.c === cash; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); });
          const box = pm.querySelector('#chg');
          if (cash === null) { box.className = 'change wait'; box.firstElementChild.textContent = 'ลูกค้าให้เงินมาเท่าไร?'; box.lastElementChild.textContent = '—'; ok.disabled = true; return; }
          const ch = r2(cash - total); box.className = 'change' + (ch < 0 ? ' short' : '');
          box.firstElementChild.textContent = ch < 0 ? 'ยังขาดอีก' : 'เงินทอน'; box.lastElementChild.textContent = baht(Math.abs(ch)); ok.disabled = ch < 0;
        };
        // แตะแบงค์แล้วย้ายไปปุ่มยืนยัน กด Enter ต่อได้เลย
        pm.querySelectorAll('[data-c]').forEach(b => b.onclick = () => { inp.value = b.dataset.c; upd(); ok.focus(); });
        inp.oninput = upd; inp.onfocus = () => inp.select(); inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!ok.disabled) ok.click(); } };
        upd(); if (!isTouch) inp.focus(); // มือถือ/แท็บเล็ต: ไม่เด้งคีย์บอร์ดบังปุ่มแบงค์
      } else if (method === 'qr') {
        const id = S.settings.promptpay;
        pm.innerHTML = id ? `<div class="qrbox">${qrSvg(promptPayPayload(id, total))}<div class="pp">PromptPay · ${esc(id)}</div><div class="amt">${baht(total)}</div></div><p class="hint">ให้ลูกค้าสแกน แล้วดูสลิปให้ยอดตรงก่อนกดยืนยัน</p>`
          : `<p class="empty">ยังไม่ได้ใส่เบอร์พร้อมเพย์ ไปที่ ⚙️ ตั้งค่า</p>`;
        ok.disabled = false;
      } else if (method === 'transfer') {
        pm.innerHTML = `<p class="hint">รับโอนเข้าบัญชีหรือรูดบัตรด้วยเครื่องของธนาคาร แล้วกดยืนยัน</p>`; ok.disabled = false;
      } else {
        const names = [...new Set(debts().map(b => b.pay.customer))];
        pm.innerHTML = `<label>ชื่อลูกค้าที่ค้าง<input id="cust" list="custList" value="${esc(customer)}" placeholder="เช่น ป้าแดง ซอย 3"></label><datalist id="custList">${names.map(n => `<option value="${esc(n)}">`).join('')}</datalist>
          ${names.length ? `<div class="name-chips" role="group" aria-label="ลูกค้าที่ค้างอยู่ แตะเพื่อเลือก">${names.slice(0, 8).map(n => `<button type="button" class="chip" data-n="${esc(n)}">${esc(n)}</button>`).join('')}</div>` : ''}
          <p class="name-warn" id="custWarn" hidden></p>`;
        const c = pm.querySelector('#cust'), warn = pm.querySelector('#custWarn');
        const pick = n => { c.value = n; check(); };
        // ชื่อคล้ายคนที่ค้างอยู่แล้ว (พิมพ์ผิด/เว้นวรรคต่าง) ถามก่อน จะได้ไม่แยกเป็นสองบัญชี
        const check = () => {
          customer = c.value.trim(); ok.disabled = !customer;
          const same = customer && names.find(n => n !== customer && similarName(n, customer));
          warn.hidden = !same;
          if (same) { warn.innerHTML = `มีชื่อ <b>${esc(same)}</b> ค้างอยู่แล้ว คนเดียวกันไหม? <button type="button" class="link" data-n="${esc(same)}">ใช้ชื่อนี้</button>`; }
        };
        pm.onclick = e => { const b = e.target.closest('[data-n]'); if (b) pick(b.dataset.n); };
        c.oninput = check; check(); if (!isTouch) c.focus();
        c.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); if (!ok.disabled) ok.click(); } };
      }
    };
    f.querySelectorAll('[data-m]').forEach(b => b.onclick = () => { method = b.dataset.m; paint(); });
    paint();
    ok.onclick = () => {
      if (ok.dataset.busy) return; // กันกดซ้ำ = กันบิลเบิ้ล
      if (method === 'cash' && (cash === null || cash < total)) return;
      ok.dataset.busy = '1'; ok.disabled = true;
      const bill = checkout(method, method === 'cash' ? cash : total, customer);
      showDone(bill);
    };
  });
}

const lev = (a, b) => { // ระยะแก้ไขของสองคำ (พิมพ์ผิด 1 ตัว = 1)
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] !== b[j - 1]));
  return d[a.length][b.length];
};
function similarName(a, b) {
  a = norm(a); b = norm(b);
  return a === b || (Math.min(a.length, b.length) >= 3 && (a.includes(b) || b.includes(a))) || (a.length >= 3 && lev(a, b) <= 1);
}

function checkout(method, received, customer) {
  if (method === 'debt') { const ex = debts().map(b => b.pay.customer).find(n => norm(n) === norm(customer)); if (ex) customer = ex; }
  const items = S.cart.items.map(i => ({ ...i }));
  const sub = r2(items.reduce((s, i) => s + i.price * i.qty, 0));
  const disc = discAmount(sub), total = Math.max(0, r2(sub - disc));
  S.seq += 1;
  const bill = {
    id: uid(), no: (SHOP === 'dmk' ? 'D' : 'T') + dayKey(Date.now()).replace(/-/g, '').slice(2) + '-' + (window.CLOUD?.tag || '') + '-' + String(S.seq).padStart(4, '0'), time: Date.now(), // เลขบิล: สาขา+วันที่-รหัสบัญชี 2 ตัว+รหัสเครื่อง 2 ตัว (กันเลขซ้ำระหว่างเครื่อง)-ลำดับ
    items, sub, disc, total,
    pay: { method, received: r2(received), change: method === 'cash' ? r2(received - total) : 0, customer: method === 'debt' ? customer : '' },
    void: null
  };
  items.forEach(i => { const p = S.products.find(x => x.id === i.pid); if (p) p.stock = r2(p.stock - i.qty); });
  S.bills.push(bill);
  S.cart = { items: [], disc: null };
  save(); renderCart(); renderGrid(); renderQuick(); renderDash(); setCartOpen(false); updateDebtPill();
  return bill;
}

function showDone(bill) {
  const cash = bill.pay.method === 'cash';
  openDlg(`<div class="done-wrap">
    <div class="done">
      <div class="done-t" data-title><span class="mel" aria-hidden="true"></span><span><b>ขายสำเร็จ</b><br><span class="hint">บิล ${bill.no}</span></span></div>
      ${cash ? `<div class="k">ทอนเงิน</div><div class="v">${baht(bill.pay.change)}</div><div class="meta"><span class="tag">รับมา ${baht(bill.pay.received)}</span><span class="tag">ยอด ${baht(bill.total)}</span></div>`
        : `<div class="k">${PAY[bill.pay.method]}${bill.pay.customer ? ' · ' + esc(bill.pay.customer) : ''}</div><div class="v">${baht(bill.total)}</div>`}
      <div class="acts">
        <button type="button" class="btn" id="nxt">บิลถัดไป ➜</button>
        <button type="button" class="btn ghost" id="prt">🖨️ พิมพ์ใบเสร็จ</button>
        ${isAdmin() ? '<button type="button" class="link danger" id="undoBill">คิดเงินผิด? ยกเลิกบิลนี้</button>' : '<p class="hint">คิดเงินผิด? แจ้งแอดมินให้ยกเลิกบิล ' + bill.no + '</p>'}
      </div>
    </div>
    <div class="rc-col"><div class="rc-h"><span>ตัวอย่างใบเสร็จ</span>${isAdmin() ? '<button type="button" class="link" id="rcEdit">✏️ แก้ข้อความ</button>' : ''}</div>
      <div class="paper">${receiptHtml(bill)}</div></div>
  </div>`, f => {
    f.querySelector('#prt').onclick = () => printReceipt(bill);
    f.querySelector('#nxt').onclick = closeDlg;
    if (!isAdmin()) return f.querySelector('#nxt').focus();
    f.querySelector('#undoBill').onclick = () => ownerGate(() => voidBill(bill));
    f.querySelector('#rcEdit').onclick = () => { closeDlg(); go('settings'); setTimeout(() => $('#setForm').rcHead.focus(), 50); };
    f.querySelector('#nxt').focus();
  }, true);
}

/* ---------- PromptPay QR (มาตรฐาน EMVCo) ---------- */
function promptPayPayload(id, amount) {
  const f = (t, v) => t + String(v.length).padStart(2, '0') + v;
  const digits = id.replace(/\D/g, '');
  const acc = digits.length >= 13 ? f('02', digits) : f('01', ('0000000000000' + digits.replace(/^0/, '66')).slice(-13));
  let s = f('00', '01') + f('01', amount ? '12' : '11') + f('29', f('00', 'A000000677010111') + acc) + f('53', '764') + f('58', 'TH');
  if (amount) s += f('54', amount.toFixed(2));
  s += '6304';
  return s + crc16(s);
}
function crc16(s) {
  let crc = 0xFFFF;
  for (let i = 0; i < s.length; i++) {
    crc ^= s.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1;
  }
  return (crc & 0xFFFF).toString(16).toUpperCase().padStart(4, '0');
}
function qrSvg(text) {
  if (typeof qrcode !== 'function') return '<p>โหลดตัวสร้าง QR ไม่ได้ (ต้องต่อเน็ตครั้งแรก)</p>';
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

/* ---------- ใบเสร็จ ---------- */
const fx = n => r2(n).toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function receiptHtml(bill, st = S.settings) {
  const lines = t => String(t || '').split('\n').filter(x => x.trim()).map(x => `<div class="c sm">${esc(x)}</div>`).join('');
  const qty = bill.items.reduce((a, i) => a + i.qty, 0);
  return `<div class="receipt">
    <div class="c shop">${esc(st.shop)}</div>${lines(st.rcHead)}<hr>
    <div class="rr sm"><span>บิล ${bill.no}</span><span>${new Date(bill.time).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' })}</span></div><hr>
    ${bill.items.map(i => `<div>${esc(i.name)}</div><div class="rr sm"><span>&nbsp; ${i.qty} × ${fx(i.price)}</span><span>${fx(i.price * i.qty)}</span></div>`).join('')}<hr>
    <div class="rr"><span>รวม ${r2(qty)} ชิ้น</span><span>${fx(bill.sub)}</span></div>
    ${bill.disc ? `<div class="rr"><span>ส่วนลด</span><span>-${fx(bill.disc)}</span></div>` : ''}
    <div class="rr tt"><span>สุทธิ</span><span>${fx(bill.total)}</span></div>
    <div class="rr"><span>${PAY[bill.pay.method]}${bill.pay.customer ? ' (' + esc(bill.pay.customer) + ')' : ''}</span><span>${fx(bill.pay.method === 'cash' ? bill.pay.received : bill.total)}</span></div>
    ${bill.pay.method === 'cash' ? `<div class="rr"><span>เงินทอน</span><span>${fx(bill.pay.change)}</span></div>` : ''}
    ${bill.void ? '<div class="void">*** ยกเลิกแล้ว ***</div>' : ''}<hr>
    ${lines(st.footer)}
    ${st.rcQr && st.promptpay ? `<div class="qr">${qrSvg(promptPayPayload(st.promptpay, 0))}<div class="sm">พร้อมเพย์ ${esc(st.promptpay)}</div></div>` : ''}
  </div>`;
}
function printReceipt(bill) {
  $('#printArea').innerHTML = receiptHtml(bill);
  window.print();
}

/* ---------- สแกนด้วยกล้อง ---------- */
$('#scanBtn').onclick = async () => {
  if (!('BarcodeDetector' in window)) return toast('เบราว์เซอร์นี้สแกนด้วยกล้องไม่ได้ ใช้ Chrome บน Android หรือเครื่องยิงบาร์โค้ดแทน');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
  catch { return toast('เปิดกล้องไม่ได้ ลองกด “อนุญาต” กล้องที่แถบที่อยู่เว็บ หรือใช้เครื่องยิงบาร์โค้ดแทน'); }
  const det = new BarcodeDetector();
  let on = true;
  openDlg(`${head('สแกนบาร์โค้ด')}<video class="scan" autoplay playsinline muted></video><p class="hint">เล็งบาร์โค้ดให้อยู่กลางจอ สแกนได้ต่อเนื่อง</p>`, f => {
    const v = f.querySelector('video'); v.srcObject = stream;
    let last = '', lastT = 0;
    const tick = async () => {
      if (!on) return;
      try {
        const [c] = await det.detect(v);
        if (c && (c.rawValue !== last || Date.now() - lastT > 1500)) {
          last = c.rawValue; lastT = Date.now();
          const p = S.products.find(x => x.barcode === c.rawValue);
          if (p) { addToCart(p.id); toast('+ ' + p.name); } else toast('ไม่พบรหัส ' + c.rawValue);
        }
      } catch { /* เฟรมยังไม่พร้อม */ }
      requestAnimationFrame(tick);
    };
    v.onloadeddata = tick;
  });
  dlg.addEventListener('close', () => { on = false; stream.getTracks().forEach(t => t.stop()); }, { once: true });
};

/* ---------- สินค้า ---------- */
function renderProducts() {
  const q = norm($('#prodSearch').value);
  const list = S.products.filter(p => !q || norm(p.name + p.cat + p.barcode).includes(q));
  $('#prodRows').innerHTML = list.map(p => `<tr data-id="${p.id}">
      <td><button class="star-btn${p.fav ? ' on' : ''}" data-fav title="ปักไว้หน้าขาย" aria-pressed="${!!p.fav}" aria-label="ปักไว้หน้าขาย: ${esc(p.name)}">⭐</button></td>
      <td>${esc(p.emoji)} <b>${esc(p.name)}</b>${p.barcode ? `<br><span class="hint">${esc(p.barcode)}</span>` : ''}</td>
      <td>${esc(p.cat)}</td><td class="r">${baht(p.price)}</td>
      <td class="r ${p.stock <= 0 ? 'stock-out' : p.stock <= p.low ? 'stock-low' : ''}">${p.stock}${p.stock <= 0 ? ' <span class="tag void">หมด</span>' : p.stock <= p.low ? ' <span class="tag debt">ใกล้หมด</span>' : ''}</td>
      <td class="r"><button class="btn sm ghost" data-in>+ รับของ</button> <button class="btn sm ghost" data-ed>แก้ไข</button></td></tr>`).join('')
    || '<tr><td colspan="6" class="empty">ไม่มีสินค้า</td></tr>';
  const low = S.products.filter(p => p.stock <= p.low);
  $('#lowBox').hidden = !low.length;
  $('#lowBox').innerHTML = `⚠️ ใกล้หมด / หมดแล้ว ${low.length} รายการ: ` + low.map(p => `${esc(p.name)} (${p.stock})`).join(', ');
}
$('#prodSearch').addEventListener('input', renderProducts);
$('#prodRows').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-id]'); if (!tr) return;
  const p = S.products.find(x => x.id === tr.dataset.id);
  if (e.target.closest('[data-fav]')) { p.fav = !p.fav; save(); return renderProducts(); }
  if (e.target.closest('[data-in]')) return receiveStock(p);
  editProduct(p);
});
$('#addProd').onclick = () => editProduct(null);

function editProduct(p, preset = {}) {
  const isNew = !p; p = p || { id: uid(), name: '', price: '', cat: cat !== '⭐ ขายบ่อย' && cat !== 'ทั้งหมด' ? cat : '', emoji: '🛍️', stock: 0, low: 5, barcode: '', fav: false, ...preset };
  const catList = [...new Set(S.products.map(x => x.cat).filter(Boolean))];
  openDlg(`${head(isNew ? 'เพิ่มสินค้า' : 'แก้ไขสินค้า')}
    <div class="row2"><label>อีโมจิ/ไอคอน<input id="pe" value="${esc(p.emoji)}" maxlength="4"></label><label>ราคาขาย (บาท)<input id="pp" inputmode="decimal" value="${p.price}" required></label></div>
    <label>ชื่อสินค้า<input id="pn" value="${esc(p.name)}" required></label>
    <div class="row2"><label>หมวด<input id="pc" list="catList" value="${esc(p.cat)}"></label><label>บาร์โค้ด<input id="pb" value="${esc(p.barcode)}" inputmode="numeric"></label></div>
    <datalist id="catList">${catList.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
    <div class="row2"><label>สต็อกตอนนี้<input id="ps" inputmode="decimal" value="${p.stock}"></label><label>เตือนเมื่อเหลือ ≤<input id="pl" inputmode="numeric" value="${p.low}"></label></div>
    <div class="foot">${isNew ? '' : '<button type="button" class="btn danger" id="pdel">ลบ</button>'}<button type="button" class="btn" id="pok" data-primary>บันทึก</button></div>`, f => {
    f.querySelector(isNew && !p.name ? '#pn' : '#pp').focus();
    f.querySelector('#pok').onclick = () => {
      const name = f.querySelector('#pn').value.trim(), price = parseFloat(f.querySelector('#pp').value);
      if (!name) return fieldErr(f.querySelector('#pn'), 'ใส่ชื่อสินค้า');
      if (!(price >= 0)) return fieldErr(f.querySelector('#pp'), 'ใส่ราคาเป็นตัวเลข เช่น 20');
      Object.assign(p, { name, price: r2(price), emoji: f.querySelector('#pe').value.trim() || '🛍️', cat: f.querySelector('#pc').value.trim() || 'อื่นๆ',
        barcode: f.querySelector('#pb').value.trim(), stock: parseFloat(f.querySelector('#ps').value) || 0, low: parseFloat(f.querySelector('#pl').value) || 0 });
      if (isNew) S.products.push(p);
      save(); closeDlg(); toast('บันทึกแล้ว'); view === 'sell' ? renderSell() : renderProducts();
    };
    const del = f.querySelector('#pdel');
    if (del) del.onclick = () => {
      const i = S.products.indexOf(p); S.products.splice(i, 1); save(); closeDlg(); renderProducts();
      toast(`ลบ ${p.name} แล้ว`, () => { S.products.splice(i, 0, p); save(); renderProducts(); });
    };
  });
}

function receiveStock(p) {
  openDlg(`${head('รับของเข้า: ' + esc(p.name))}<p class="hint">ตอนนี้มี ${p.stock}</p>
    <label>จำนวนที่รับเข้า<input class="big-input" id="rq" inputmode="decimal" placeholder="0"></label>
    <div class="foot"><button type="button" class="btn" id="rok">เพิ่มสต็อก</button></div>`, f => {
    const i = f.querySelector('#rq'); i.focus();
    const ok = () => { const n = parseFloat(i.value); if (!n) return fieldErr(i, 'ใส่จำนวนที่รับเข้า เช่น 12'); p.stock = r2(p.stock + n); save(); closeDlg(); renderProducts(); toast(`${p.name} มี ${p.stock} แล้ว`); };
    f.querySelector('#rok').onclick = ok; i.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); ok(); } };
  });
}

/* CSV */
function download(name, text, type = 'text/csv') {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: type + ';charset=utf-8' }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const csvCell = v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v);
const toCsv = rows => rows.map(r => r.map(csvCell).join(',')).join('\n');
function parseCsv(text) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
$('#exportProd').onclick = () => download('shopfin-สินค้า.csv', toCsv([['ชื่อ', 'ราคา', 'หมวด', 'สต็อก', 'บาร์โค้ด', 'อีโมจิ'], ...S.products.map(p => [p.name, p.price, p.cat, p.stock, p.barcode, p.emoji])]));
$('#importCsv').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  const rows = parseCsv((await file.text()).replace(/^﻿/, ''));
  if (rows.length && isNaN(parseFloat(rows[0][1]))) rows.shift(); // ข้ามหัวตาราง
  let add = 0, upd = 0;
  rows.forEach(([name, price, c, stock, barcode, emoji]) => {
    name = (name || '').trim(); if (!name || isNaN(parseFloat(price))) return;
    const ex = S.products.find(p => (barcode && p.barcode === barcode.trim()) || p.name === name);
    const data = { name, price: r2(parseFloat(price)), cat: (c || 'อื่นๆ').trim(), stock: parseFloat(stock) || 0, barcode: (barcode || '').trim(), emoji: (emoji || '🛍️').trim() };
    if (ex) { Object.assign(ex, data); upd++; } else { S.products.push({ id: uid(), low: 5, fav: false, ...data }); add++; }
  });
  save(); renderProducts(); e.target.value = '';
  toast(add + upd ? `นำเข้าแล้ว: เพิ่ม ${add} แก้ ${upd}` : 'ไม่พบสินค้าในไฟล์ ต้องมีคอลัมน์ ชื่อ, ราคา เรียงตามนี้ (ส่งออก CSV ดูเป็นตัวอย่างได้)');
};

/* ---------- รายงาน ---------- */
$('#repDate').value = dayKey(Date.now());
$('#repDate').onchange = renderReport;
function renderReport() {
  const day = $('#repDate').value || dayKey(Date.now());
  $('#repDateTh').textContent = thaiDate(day);
  window.CLOUD?.needDay(day);
  const T = window.CLOUD?.totals(day);
  if (T) {
    const names = window.CLOUD.shops, all = Object.values(T).every(Boolean);
    $('#both').innerHTML = Object.entries(T).map(([k, v]) => `<div class="tile${k === SHOP ? ' cur' : ''}"><div class="k">${names[k]}${k === SHOP ? ' (เปิดอยู่)' : ''}</div><div class="v">${v ? baht(v.sum) : '…'}</div><div class="hint">${v ? v.n + ' บิล' : 'กำลังโหลด'}</div></div>`).join('')
      + `<div class="tile hot"><div class="k">รวมสองร้าน</div><div class="v">${all ? baht(Object.values(T).reduce((s, v) => s + v.sum, 0)) : '…'}</div><div class="hint">${all ? Object.values(T).reduce((s, v) => s + v.n, 0) + ' บิล' : ''}</div></div>`;
  }
  const bills = S.bills.filter(b => dayKey(b.time) === day);
  const ok = bills.filter(b => !b.void);
  const sum = ok.reduce((s, b) => s + b.total, 0);
  const debt = ok.filter(b => b.pay.method === 'debt').reduce((s, b) => s + b.total, 0);
  const items = ok.reduce((s, b) => s + b.items.reduce((a, i) => a + i.qty, 0), 0);
  $('#tiles').innerHTML = [
    ['ยอดขาย', baht(sum), 'hot'], ['จำนวนบิล', ok.length], ['เฉลี่ยต่อบิล', baht(ok.length ? sum / ok.length : 0)],
    ['ชิ้นที่ขาย', r2(items)], ['ค้างจ่ายวันนี้', baht(debt)], ['บิลยกเลิก', bills.length - ok.length]
  ].map(([k, v, c]) => `<div class="tile ${c || ''}"><div class="k">${k}</div><div class="v">${v}</div></div>`).join('');

  const top = {};
  ok.forEach(b => b.items.forEach(i => { top[i.name] ??= { q: 0, t: 0 }; top[i.name].q += i.qty; top[i.name].t += i.qty * i.price; }));
  const tl = Object.entries(top).sort((a, b) => b[1].t - a[1].t).slice(0, 8);
  $('#topList').innerHTML = tl.length ? tl.map(([n, v]) => `<li>${esc(n)} <span>${r2(v.q)} ชิ้น · ${baht(v.t)}</span></li>`).join('') : '<p class="hint">ยังไม่มีการขาย</p>';

  const byPay = Object.keys(PAY).map(k => [k, ok.filter(b => b.pay.method === k).reduce((s, b) => s + b.total, 0)]);
  const max = Math.max(1, ...byPay.map(x => x[1]));
  $('#byPay').innerHTML = byPay.map(([k, v]) => `<div class="bar-row"><span>${PAY[k]}</span><span class="b"><i style="width:${v / max * 100}%"></i></span><b>${baht(v)}</b></div>`).join('');

  $('#billRows').innerHTML = bills.slice().reverse().map(b => `<tr class="${b.void ? 'voided' : ''}" data-id="${b.id}">
      <td>${b.no}</td><td>${hm(b.time)}</td><td>${b.items.length} รายการ</td>
      <td><span class="tag ${b.pay.method}">${PAY[b.pay.method]}${b.pay.customer ? ' · ' + esc(b.pay.customer) : ''}</span>${b.void ? ' <span class="tag void">ยกเลิก</span>' : ''}</td>
      <td class="r">${baht(b.total)}</td>
      <td class="r"><button class="btn sm ghost" data-v>ดู</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">ไม่มีบิลในวันนี้</td></tr>';
  renderShift();
  if ($('#dupOut').dataset.src === 'pos' && !$('#dupOut').hidden) checkOwnBills();
}
$('#billRows').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-id]'); if (tr) showBill(S.bills.find(x => x.id === tr.dataset.id));
});
function showBill(b) {
  openDlg(`${head('บิล ' + b.no)}
    <p class="hint">${new Date(b.time).toLocaleString('th-TH')} · ${PAY[b.pay.method]}${b.pay.customer ? ' · ' + esc(b.pay.customer) : ''}</p>
    <div class="rc-col"><div class="paper">${receiptHtml(b)}</div></div>
    ${b.void ? `<p class="low">ยกเลิกเมื่อ ${new Date(b.void.time).toLocaleString('th-TH')} — เหตุผล: ${esc(b.void.reason)}</p>` : ''}
    <div class="foot"><button type="button" class="btn ghost" id="rp">🧾 พิมพ์ซ้ำ</button>${b.void || !isAdmin() ? '' : '<button type="button" class="btn danger" id="vd">ยกเลิกบิล</button>'}</div>
    ${!b.void && !isAdmin() ? '<p class="hint">คิดเงินผิด? แจ้งแอดมินให้ยกเลิกบิล ' + b.no + '</p>' : ''}`, f => {
    f.querySelector('#rp').onclick = () => printReceipt(b);
    const vd = f.querySelector('#vd');
    if (vd) vd.onclick = () => ownerGate(() => voidBill(b));
  });
}
function voidBill(b) {
  openDlg(`${head('ยกเลิกบิล ' + b.no)}<p class="hint">ยอด ${baht(b.total)} · สินค้าจะคืนเข้าสต็อก บิลจะยังอยู่ในรายงานแต่ขีดฆ่าไว้ (ลบทิ้งไม่ได้)</p>
    <label>เหตุผล (จำเป็น)<input id="vr" placeholder="เช่น คิดเงินผิด, ลูกค้าคืนของ"></label>
    <div class="foot"><button type="button" class="btn danger" id="vok" data-primary>ยืนยันยกเลิก</button></div>`, g => {
    const vr = g.querySelector('#vr'); vr.focus();
    g.querySelector('#vok').onclick = () => {
      const reason = vr.value.trim(); if (!reason) return fieldErr(vr, 'ใส่เหตุผลก่อน เช่น คิดเงินผิด');
      b.void = { time: Date.now(), reason };
      b.items.forEach(i => { const p = S.products.find(x => x.id === i.pid); if (p) p.stock = r2(p.stock + i.qty); });
      save(); closeDlg(); if (view === 'report') renderReport(); updateDebtPill(); toast('ยกเลิกบิลแล้ว');
    };
  });
}
$('#exportBills').onclick = () => download(`shopfin-บิล-${$('#repDate').value}.csv`, toCsv([['เลขบิล', 'เวลา', 'สินค้า', 'ส่วนลด', 'ยอดสุทธิ', 'จ่ายด้วย', 'ลูกค้า', 'สถานะ'],
  ...S.bills.filter(b => dayKey(b.time) === $('#repDate').value).map(b => [b.no, new Date(b.time).toLocaleString('th-TH'), b.items.map(i => `${i.name} x${i.qty}`).join('; '), b.disc, b.total, PAY[b.pay.method], b.pay.customer, b.void ? 'ยกเลิก: ' + b.void.reason : 'ปกติ'])]));

/* ---------- สรุปยอดรายเดือน (ทั้งสองร้าน) ---------- */
$('#repMonth').value = dayKey(Date.now()).slice(0, 7);
let monthRows = null;
async function loadMonth(fresh) {
  const ym = $('#repMonth').value; if (!ym) return;
  const out = $('#monthOut'), btn = $('#monthLoad');
  out.innerHTML = '<p class="hint">กำลังโหลด…</p>'; btn.disabled = true;
  try {
    const data = await window.CLOUD.month(ym, fresh);
    const shops = Object.keys(window.CLOUD.shops), names = window.CLOUD.shops;
    const [y, m] = ym.split('-').map(Number), days = new Date(y, m, 0).getDate();
    const blank = () => ({ sum: 0, n: 0 });
    const per = Array.from({ length: days }, () => Object.fromEntries(shops.map(k => [k, blank()])));
    const tot = Object.fromEntries(shops.map(k => [k, blank()]));
    for (const k of shops) for (const b of data[k] || []) {
      if (b.void) continue;
      const d = new Date(b.time).getDate() - 1;
      per[d][k].sum += b.total; per[d][k].n++; tot[k].sum += b.total; tot[k].n++;
    }
    const all = o => shops.reduce((s, k) => s + o[k].sum, 0), allN = o => shops.reduce((s, k) => s + o[k].n, 0);
    const today = dayKey(Date.now());
    monthRows = [['วันที่', ...shops.flatMap(k => [names[k] + ' (บาท)', names[k] + ' (บิล)']), 'รวม (บาท)']];
    const rowsHtml = per.map((o, i) => {
      const day = `${ym}-${String(i + 1).padStart(2, '0')}`;
      if (day > today) return '';
      monthRows.push([day, ...shops.flatMap(k => [r2(o[k].sum), o[k].n]), r2(all(o))]);
      return `<tr class="${allN(o) ? '' : 'zero'}"><td>${new Date(y, m - 1, i + 1).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric' })}</td>${shops.map(k => `<td class="r">${o[k].n ? baht(o[k].sum) : '–'}</td>`).join('')}<td class="r"><b>${allN(o) ? baht(all(o)) : '–'}</b></td></tr>`;
    }).join('');
    monthRows.push(['รวมทั้งเดือน', ...shops.flatMap(k => [r2(tot[k].sum), tot[k].n]), r2(all(tot))]);
    out.innerHTML = `<div class="tiles">${shops.map(k => `<div class="tile"><div class="k">${names[k]}</div><div class="v">${baht(tot[k].sum)}</div><div class="hint">${tot[k].n} บิล</div></div>`).join('')}
        <div class="tile hot"><div class="k">รวมสองร้าน</div><div class="v">${baht(all(tot))}</div><div class="hint">${allN(tot)} บิล</div></div></div>
      <div class="tbl"><table><thead><tr><th>วันที่</th>${shops.map(k => `<th class="r">${names[k]}</th>`).join('')}<th class="r">รวม</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
      <tfoot><tr><th>รวมทั้งเดือน</th>${shops.map(k => `<th class="r">${baht(tot[k].sum)}</th>`).join('')}<th class="r">${baht(all(tot))}</th></tr></tfoot></table></div>`;
    $('#monthCsv').hidden = false;
  } catch (e) {
    console.error(e); monthRows = null; $('#monthCsv').hidden = true;
    out.innerHTML = `<p class="err">โหลดยอดไม่ได้ (${esc(e.code || e.message || e)}) ตรวจเน็ตแล้วกด ดูยอด อีกครั้ง</p>`;
  } finally { btn.disabled = false; }
}
$('#monthLoad').onclick = () => loadMonth(true);
$('#repMonth').onchange = () => { $('#monthOut').innerHTML = ''; $('#monthCsv').hidden = true; };
$('#monthCsv').onclick = () => monthRows && download(`shopfin-สรุป-${$('#repMonth').value}.csv`, toCsv(monthRows));

/* ---------- ตรวจบิลเบิ้ล ----------
   1) บิลในระบบนี้ (วันที่เลือกในรายงาน)
   2) PDF รายงานยอดขายรายวันจากระบบเดิม (ย้ายมาจากหน้าเว็บเช็คบิลเบิ้ลเดิม) */
const hms = t => new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const NEAR_MS = 60 * 1000;

function dupStatus(cls, text) {
  const out = $('#dupOut'); out.hidden = false;
  let s = out.querySelector('.dup-status');
  if (!s) { out.innerHTML = '<div class="dup-status" role="status"></div>'; s = out.querySelector('.dup-status'); }
  s.className = 'dup-status ' + cls; s.textContent = text;
}

/* groups: [{ title, why, extra, head: [..], rows: [{ cells: [..], id? }] }] */
function renderDup({ src, status, cls, read, groups, warns = [] }) {
  const out = $('#dupOut'); out.hidden = false; out.dataset.src = src;
  const extra = groups.reduce((s, g) => s + g.extra, 0);
  out.innerHTML = `<div class="dup-status ${cls}" role="status">${esc(status)}</div>
    <p class="dup-stats">ตรวจ <b>${read}</b> บิล · น่าสงสัย <b class="${groups.length ? 'bad' : ''}">${groups.length}</b> ชุด · อาจนับเกิน <b class="${extra ? 'bad' : ''}">${baht(extra)}</b></p>
    ${warns.length ? `<div class="dup-warn">${warns.map(w => `<p>${esc(w)}</p>`).join('')}</div>` : ''}
    ${groups.map(g => `<article class="dup-group"><header><h4>${esc(g.title)}</h4><span class="badge">${g.rows.length} บิล</span><span class="why">${esc(g.why)}</span><span class="extra">เกิน ${baht(g.extra)}</span></header>
      <div class="tbl"><table><thead><tr>${g.head.map((h, i) => `<th class="${i === g.head.length - 1 ? 'r' : ''}">${esc(h)}</th>`).join('')}${g.rows[0].id ? '<th></th>' : ''}</tr></thead>
      <tbody>${g.rows.map(r => `<tr>${r.cells.map((c, i) => `<td class="${i === r.cells.length - 1 ? 'r' : ''}">${esc(c)}</td>`).join('')}${r.id ? `<td class="r"><button type="button" class="btn sm ghost" data-bill="${r.id}">ดู / ยกเลิก</button></td>` : ''}</tr>`).join('')}</tbody></table></div></article>`).join('')}`;
}
$('#dupOut').addEventListener('click', e => { const b = e.target.closest('[data-bill]'); if (b) showBill(S.bills.find(x => x.id === b.dataset.bill)); });

/* 1) บิลในระบบนี้ */
function checkOwnBills() {
  const day = $('#repDate').value || dayKey(Date.now());
  const bills = S.bills.filter(b => !b.void && dayKey(b.time) === day).sort((a, b) => a.time - b.time);
  const sig = b => b.total + '|' + b.items.map(i => `${i.name}:${i.qty}:${i.price}`).sort().join(',');
  const groups = [], used = new Set();
  // ก) เวลาเดียวกันถึงวินาที + ยอดเท่ากัน (กฎเดียวกับเว็บเช็คบิลเบิ้ลเดิม)
  const bySec = new Map();
  bills.forEach(b => { const k = Math.floor(b.time / 1000) + '|' + b.total; bySec.set(k, [...(bySec.get(k) || []), b]); });
  bySec.forEach(g => { if (g.length > 1) { g.forEach(b => used.add(b.id)); groups.push({ g, why: 'เวลาเดียวกัน (ถึงวินาที) และยอดเท่ากัน' }); } });
  // ข) รายการ + ยอดเหมือนกันทุกอย่าง ห่างจากบิลก่อนหน้าไม่ถึง 1 นาที
  let run = [];
  const flush = () => { const g = run.filter(b => !used.has(b.id)); if (g.length > 1) { g.forEach(b => used.add(b.id)); groups.push({ g, why: 'รายการและยอดเหมือนกันทุกอย่าง ห่างกันไม่ถึง 1 นาที' }); } };
  bills.forEach(b => {
    const last = run.at(-1);
    if (last && sig(last) === sig(b) && b.time - last.time < NEAR_MS) run.push(b); else { flush(); run = [b]; }
  });
  flush();
  const dateTh = new Date(day + 'T00:00').toLocaleDateString('th-TH', { dateStyle: 'medium' });
  renderDup({
    src: 'pos', read: bills.length,
    cls: groups.length ? 'bad' : 'ok',
    status: !bills.length ? `ไม่มีบิลวันที่ ${dateTh}` : groups.length ? `วันที่ ${dateTh}: พบบิลที่น่าสงสัย ${groups.length} ชุด ตรวจกับลูกค้า/ลิ้นชักก่อนยกเลิก` : `วันที่ ${dateTh}: ไม่พบบิลเบิ้ล ✔`,
    groups: groups.map(({ g, why }) => ({
      title: `${hms(g[0].time)} · ${baht(g[0].total)}`, why, extra: (g.length - 1) * g[0].total,
      head: ['เลขบิล', 'เวลา', 'รายการ', 'จ่ายด้วย', 'ยอด'],
      rows: g.map(b => ({ id: b.id, cells: [b.no, hms(b.time), b.items.map(i => `${i.name} ×${i.qty}`).join(', '), PAY[b.pay.method], baht(b.total)] }))
    }))
  });
}
$('#dupRun').onclick = checkOwnBills;

/* 2) PDF จากระบบเดิม: แถวรูปแบบ  # วันที่ เวลา เลขบิล Invoice ... ยอด */
const PDF_ROW = /^\s*(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+(\d+)\s+(\S+)\s+(.*?)\s*(-?[\d,]+(?:\.\d+)?)\s*$/;
const PDF_DATE = /\d{4}-\d{2}-\d{2}/;
const PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
let pdfReady;
function loadPdfJs() { // โหลดตัวอ่าน PDF เฉพาะตอนใช้ หน้าขายจะได้เปิดไว
  const add = src => new Promise((ok, bad) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => bad(new Error('โหลดตัวอ่าน PDF ไม่ได้ (ต้องต่อเน็ต)')); document.head.append(s); });
  pdfReady ??= add(PDFJS + 'pdf.min.js').then(() => add(PDFJS + 'pdf.worker.min.js')).catch(e => { pdfReady = null; throw e; });
  return pdfReady;
}
async function pdfLines(data) {
  const task = pdfjsLib.getDocument({ data, isEvalSupported: false });
  const pdf = await task.promise, lines = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    dupStatus('busy', `กำลังอ่านหน้า ${n}/${pdf.numPages}`);
    const page = await pdf.getPage(n), view = page.getViewport({ scale: 1 });
    const items = (await page.getTextContent()).items.filter(i => i.str.trim()).map(i => {
      const [x, y] = view.convertToViewportPoint(i.transform[4], i.transform[5]);
      return { s: i.str, x, y };
    }).sort((a, b) => a.y - b.y);
    let row = [];
    const flush = () => { if (row.length) lines.push(row.sort((a, b) => a.x - b.x).map(i => i.s).join(' ')); row = []; };
    for (const it of items) { if (row.length && it.y - row[0].y > 4) flush(); row.push(it); }
    flush();
  }
  const pages = pdf.numPages;
  await task.destroy();
  return { lines, pages };
}
let pdfRun = 0;
async function checkPdf(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return toast('เลือกไฟล์ PDF เท่านั้น');
  const id = ++pdfRun;
  dupStatus('busy', `กำลังเปิด ${file.name}`);
  try {
    await loadPdfJs();
    const { lines, pages } = await pdfLines(new Uint8Array(await file.arrayBuffer()));
    if (id !== pdfRun) return;
    const bills = [], failed = [];
    for (const line of lines) {
      const m = line.match(PDF_ROW);
      if (m) bills.push({ seq: +m[1], datetime: `${m[2]} ${m[3]}`, no: m[4], invoice: m[5], total: Number(m[7].replace(/,/g, '')) });
      else if (PDF_DATE.test(line) && /\d{2}:\d{2}/.test(line)) failed.push(line);
    }
    if (!bills.length) return dupStatus('bad', `${file.name}: อ่านไม่พบรายการบิล ต้องเป็น PDF รายงานยอดขายรายวันต้นฉบับ (ไม่ใช่รูปถ่ายหรือสแกน)`);
    const seen = new Set(bills.map(b => b.seq)), missing = [], max = bills.reduce((m, b) => Math.max(m, b.seq), 0);
    for (let i = 1; i <= max && missing.length < 20; i++) if (!seen.has(i)) missing.push(i);
    const warns = [];
    if (missing.length) warns.push(`ลำดับ # ที่อ่านไม่ได้: ${missing.join(', ')}`);
    if (failed.length) { warns.push(`มี ${failed.length} บรรทัดที่อ่านไม่ได้ ให้ตรวจเอง:`); failed.slice(0, 10).forEach(f => warns.push(f)); }
    const map = new Map();
    bills.forEach(b => { const k = b.datetime + '|' + b.total; map.set(k, [...(map.get(k) || []), b]); });
    const dups = [...map.values()].filter(g => g.length > 1);
    renderDup({
      src: 'pdf', read: bills.length, warns, cls: dups.length || warns.length ? 'bad' : 'ok',
      status: `${file.name} (${pages} หน้า): ` + (dups.length ? `พบบิลเบิ้ล ${dups.length} ชุด` : warns.length ? 'ไม่พบบิลเบิ้ลในรายการที่อ่านได้ (อ่านไม่ครบ)' : 'ไม่พบบิลเบิ้ล ✔'),
      groups: dups.map(g => ({
        title: `${g[0].datetime} · ${baht(g[0].total)}`, why: 'เวลาเดียวกัน (ถึงวินาที) และยอดเท่ากัน', extra: (g.length - 1) * g[0].total,
        head: ['#', 'เลขบิล', 'Invoice', 'ยอด'], rows: g.map(b => ({ cells: [b.seq, b.no, b.invoice, baht(b.total)] }))
      }))
    });
  } catch (e) {
    if (id === pdfRun) dupStatus('bad', 'เปิดไฟล์ไม่ได้: ' + e.message);
  }
}
$('#dupPdf').addEventListener('change', e => { checkPdf(e.target.files[0]); e.target.value = ''; });
// ลากไฟล์ PDF มาวางบนกล่องตรวจบิลเบิ้ลได้
const dupCard = $('#dupCard');
['dragenter', 'dragover'].forEach(t => dupCard.addEventListener(t, e => { e.preventDefault(); dupCard.open = true; dupCard.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => dupCard.addEventListener(t, e => { e.preventDefault(); dupCard.classList.remove('over'); }));
dupCard.addEventListener('drop', e => checkPdf(e.dataTransfer.files[0]));

/* ---------- กะ ---------- */
const openShift = () => S.shifts.find(s => !s.closedAt);
function shiftCash(sh) {
  return S.bills.filter(b => !b.void && b.time >= sh.openedAt && b.pay.method === 'cash').reduce((s, b) => s + b.total, 0)
    + S.bills.filter(b => b.pay.paidAt >= sh.openedAt && b.pay.paidWith === 'cash' && !b.pay.viaPay).reduce((s, b) => s + b.total, 0) // แบบเก่า
    + S.debtPays.filter(p => p.time >= sh.openedAt && p.with === 'cash').reduce((s, p) => s + p.amount, 0);
}
function renderShift() {
  const sh = openShift(), box = $('#shiftBox'), btn = $('#shiftBtn');
  const last = S.shifts.filter(s => s.closedAt).at(-1);
  if (sh) {
    const exp = sh.startCash + shiftCash(sh);
    box.className = 'shift open';
    box.innerHTML = `<b>🟢 เปิดกะอยู่</b><span>เริ่ม ${new Date(sh.openedAt).toLocaleString('th-TH')}</span><span>เงินทอนตั้งต้น ${baht(sh.startCash)}</span><span>เงินสดที่ควรมีในลิ้นชัก <b>${baht(exp)}</b></span>`;
    btn.textContent = 'ปิดกะ / นับเงิน';
  } else {
    box.className = 'shift';
    box.innerHTML = `<b>⚪ ยังไม่เปิดกะ</b>${last ? `<span>กะล่าสุดปิด ${new Date(last.closedAt).toLocaleString('th-TH')} · ${last.diff === 0 ? 'เงินตรง ✔' : (last.diff > 0 ? 'เงินเกิน ' : 'เงินขาด ') + baht(Math.abs(last.diff))}</span>` : '<span class="hint">เปิดกะตอนเริ่มขาย เพื่อเทียบเงินในลิ้นชักตอนปิดร้าน</span>'}`;
    btn.textContent = 'เปิดกะ';
  }
}
$('#shiftBtn').onclick = () => {
  const sh = openShift();
  if (!sh) return openDlg(`${head('เปิดกะ')}<label>เงินทอนตั้งต้นในลิ้นชัก<input class="big-input" id="sc" inputmode="decimal" value="500"></label>
    <div class="foot"><button type="button" class="btn" id="sok">เปิดกะ</button></div>`, f => {
    f.querySelector('#sc').select(); f.querySelector('#sok').dataset.primary = '';
    f.querySelector('#sok').onclick = () => { S.shifts.push({ id: uid(), openedAt: Date.now(), startCash: parseFloat(f.querySelector('#sc').value) || 0 }); save(); closeDlg(); renderReport(); toast('เปิดกะแล้ว ขายได้เลย'); };
  });
  const exp = r2(sh.startCash + shiftCash(sh));
  openDlg(`${head('ปิดกะ / นับเงิน')}<div class="due"><div class="k">เงินสดที่ควรมีในลิ้นชัก</div><div class="v">${baht(exp)}</div></div>
    <label>นับได้จริง<input class="big-input" id="cc" inputmode="decimal" placeholder="0"></label>
    <div class="change" id="cd"><span>ส่วนต่าง</span><span class="v">—</span></div>
    <div class="foot"><button type="button" class="btn" id="cok">ปิดกะ</button></div>`, f => {
    const i = f.querySelector('#cc'), d = f.querySelector('#cd'); i.focus();
    f.querySelector('#cok').dataset.primary = '';
    i.oninput = () => { const df = r2((parseFloat(i.value) || 0) - exp); d.classList.toggle('short', df !== 0); d.firstElementChild.textContent = df === 0 ? 'เงินตรง ✔' : df > 0 ? 'เงินเกิน' : 'เงินขาด'; d.lastElementChild.textContent = baht(Math.abs(df)); };
    f.querySelector('#cok').onclick = () => {
      const counted = parseFloat(i.value); if (isNaN(counted)) return fieldErr(i, 'ใส่จำนวนเงินที่นับได้ (ไม่มีเลยใส่ 0)');
      Object.assign(sh, { closedAt: Date.now(), expected: exp, counted, diff: r2(counted - exp) }); save(); closeDlg(); renderReport(); toast('ปิดกะแล้ว');
    };
  });
};

/* ---------- ค้างจ่าย ---------- */
const debts = () => S.bills.filter(b => b.pay.method === 'debt' && !b.void && !b.pay.paidAt);
const owe = b => r2(b.total - (b.pay.part || 0)); // ยอดที่ยังค้างของบิลนี้ (หักที่จ่ายมาบางส่วนแล้ว)
function updateDebtPill() { const n = new Set(debts().map(b => b.pay.customer)).size; const p = $('#debtCount'); p.hidden = !n; p.textContent = n; }
function renderDebt() {
  const by = {};
  debts().forEach(b => (by[b.pay.customer] ??= []).push(b));
  const sumOf = n => by[n].reduce((s, x) => s + owe(x), 0);
  const names = Object.keys(by).sort((a, b) => sumOf(b) - sumOf(a));
  $('#debtList').innerHTML = names.length ? names.map(n => {
    const part = by[n].reduce((s, x) => s + (x.pay.part || 0), 0);
    return `<div class="card debt-card"><div><div class="who">${esc(n)}</div><div class="hint">${by[n].length} บิล · เก่าสุด ${new Date(by[n][0].time).toLocaleDateString('th-TH')}${part ? ` · จ่ายมาแล้วบางส่วน ${baht(part)}` : ''}</div></div>
      <div class="amt">${baht(sumOf(n))}</div>
      <div class="actions"><button class="btn sm good" data-pay="${esc(n)}">รับชำระ…</button></div></div>`;
  }).join('') : '<div class="empty"><div class="mel-sit" style="margin:0 auto 8px"></div>ไม่มีใครค้างจ่าย 🎉</div>';
}
$('#debtList').addEventListener('click', e => { const b = e.target.closest('[data-pay]'); if (b) payDebt(b.dataset.pay); });
// รับชำระหนี้: เห็นยอดก่อน จ่ายบางส่วนได้ (หักบิลเก่าสุดก่อน)
function payDebt(name) {
  const list = debts().filter(x => x.pay.customer === name).sort((a, b) => a.time - b.time);
  const due = r2(list.reduce((s, x) => s + owe(x), 0));
  let w = 'cash';
  openDlg(`${head('รับชำระ: ' + esc(name))}
    <div class="due"><div class="k">ค้างทั้งหมด ${list.length} บิล</div><div class="v">${baht(due)}</div></div>
    <div class="methods m2" role="group" aria-label="รับเป็น"><button type="button" data-w="cash" class="on" aria-pressed="true"><span aria-hidden="true">💵</span>เงินสด</button><button type="button" data-w="qr" aria-pressed="false"><span aria-hidden="true">📱</span>โอน/พร้อมเพย์</button></div>
    <label>รับมา (บาท) จ่ายบางส่วนก็ได้<input class="big-input" id="dAmt" inputmode="decimal" placeholder="${due}"></label>
    <div class="actions"><button type="button" class="btn ghost sm" id="dAll">จ่ายครบ ${baht(due)}</button></div>
    <p class="hint" id="dLeft" aria-live="polite"></p>
    <div class="foot"><button type="button" class="btn good" id="dOk" data-primary disabled>✔ บันทึกรับชำระ</button></div>`, f => {
    const inp = f.querySelector('#dAmt'), left = f.querySelector('#dLeft'), ok = f.querySelector('#dOk');
    const amt = () => r2(parseFloat(inp.value.replace(/,/g, '')) || 0);
    const upd = () => {
      const a = amt(); ok.disabled = !(a > 0);
      left.textContent = !(a > 0) ? '' : a >= due ? (a > due ? `ครบแล้ว ทอน ${baht(a - due)}` : 'ครบแล้ว ปิดหนี้ทั้งหมด') : `ยังค้างอีก ${baht(due - a)}`;
    };
    f.querySelectorAll('[data-w]').forEach(b => b.onclick = () => { w = b.dataset.w; f.querySelectorAll('[data-w]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); }); });
    f.querySelector('#dAll').onclick = () => { inp.value = due; upd(); ok.focus(); };
    inp.oninput = upd; if (!isTouch) inp.focus();
    ok.onclick = () => {
      const paid = Math.min(amt(), due); if (!(paid > 0)) return fieldErr(inp, 'ใส่จำนวนเงินที่รับมา');
      const now = Date.now(), snap = list.map(x => [x, { ...x.pay }]), pid = uid();
      let rest = paid;
      for (const x of list) {
        if (rest <= 0) break;
        const o = owe(x);
        if (rest >= o) { x.pay.paidAt = now; x.pay.paidWith = w; x.pay.viaPay = true; delete x.pay.part; rest = r2(rest - o); }
        else { x.pay.part = r2((x.pay.part || 0) + rest); rest = 0; }
      }
      S.debtPays.push({ id: pid, time: now, customer: name, amount: paid, with: w });
      save(); closeDlg(); renderDebt(); updateDebtPill();
      toast(paid >= due ? `${name} จ่ายครบแล้ว` : `รับ ${baht(paid)} จาก ${name} ยังค้าง ${baht(due - paid)}`, () => {
        snap.forEach(([x, pay]) => { x.pay = pay; }); S.debtPays = S.debtPays.filter(p => p.id !== pid); save(); renderDebt(); updateDebtPill();
      });
    };
  });
}

/* ---------- ตั้งค่า ---------- */
let setDirty = false;
function markDirty(d) { setDirty = d; $('#setState').textContent = d ? 'ยังไม่ได้บันทึก' : ''; }
function renderSettings() {
  const f = $('#setForm');
  ['shop', 'promptpay', 'footer', 'rcHead'].forEach(k => f[k].value = S.settings[k] || '');
  f.rcQr.checked = !!S.settings.rcQr;
  f.quick.value = S.settings.quick.join(', ');
  f.maxPrice.value = S.settings.maxPrice ?? 300;
  f.wake.checked = !!S.settings.wake; f.sound.checked = !!S.settings.sound;
  markDirty(false);
  previewReceipt();
  $('#dataShop').textContent = window.CLOUD?.shopName || '';
  const old = oldLocal(); $('#migrateBtn').hidden = !old;
  if (old) $('#migrateBtn').textContent = `📦 ย้ายข้อมูลเดิมในเครื่องนี้ขึ้นร้านนี้ (สินค้า ${old.products.length} · บิล ${(old.bills || []).length})`;
  window.CLOUD?.renderUsers();
}
// ออกจากหน้าตั้งค่าตอนยังไม่บันทึก: ถามก่อน
function confirmLeave(v) {
  openDlg(`${head('ยังไม่ได้บันทึกการตั้งค่า')}<p class="hint">มีช่องที่แก้ไว้แต่ยังไม่ได้กดบันทึก</p>
    <div class="foot"><button type="button" class="btn ghost" id="lvDrop">ไม่บันทึก</button><button type="button" class="btn" id="lvSave">บันทึกแล้วไปต่อ</button></div>`, f => {
    f.querySelector('#lvDrop').onclick = () => { markDirty(false); closeDlg(); go(v); };
    f.querySelector('#lvSave').onclick = () => { closeDlg(); $('#setForm').requestSubmit(); if (!setDirty) go(v); };
    f.querySelector('#lvSave').focus();
  });
}
// ตัวอย่างใบเสร็จในหน้าตั้งค่า: ใช้บิลล่าสุด ถ้ายังไม่มีใช้บิลสมมติ
function previewReceipt() {
  const f = $('#setForm');
  const st = { ...S.settings, shop: f.shop.value || 'Shopfin', rcHead: f.rcHead.value, footer: f.footer.value, rcQr: f.rcQr.checked, promptpay: f.promptpay.value.replace(/\D/g, '') };
  const sample = S.bills.at(-1) || { no: '000000-0001', time: Date.now(), sub: 94, disc: 0, total: 94, void: null,
    items: [{ name: 'ฟองน้ำล้างจาน (แพ็ค 3)', price: 20, qty: 2 }, { name: 'ไม้แขวนเสื้อ (แพ็ค 6)', price: 29, qty: 1 }, { name: 'สินค้า ฿25', price: 25, qty: 1 }],
    pay: { method: 'cash', received: 100, change: 6, customer: '' } };
  $('#rcPreview').innerHTML = receiptHtml(sample, st);
}
$('#setForm').addEventListener('input', () => { previewReceipt(); markDirty(true); });
$('#setForm').onsubmit = e => {
  e.preventDefault(); const f = e.target;
  Object.assign(S.settings, { shop: f.shop.value.trim() || 'Shopfin', promptpay: f.promptpay.value.replace(/\D/g, ''), footer: f.footer.value, rcHead: f.rcHead.value, rcQr: f.rcQr.checked, wake: f.wake.checked, sound: f.sound.checked,
    maxPrice: Math.max(0, parseFloat(f.maxPrice.value) || 0) });
  const q = [...new Set(f.quick.value.split(/[,\s]+/).map(parseFloat).filter(n => n > 0).map(r2))];
  S.settings.quick = q.length ? q : DEFAULT_QUICK;
  save(); applySettings(); renderSettings(); toast('บันทึกแล้ว');
};
$('#backupBtn').onclick = async e => {
  const b = e.currentTarget; b.disabled = true;
  try { const d = await window.CLOUD.exportData(); download(`shopfin-backup-${SHOP}-${dayKey(Date.now())}.json`, JSON.stringify(d), 'application/json'); }
  catch (err) { toast('สำรองไม่สำเร็จ ตรวจเน็ตแล้วลองใหม่'); console.error(err); }
  b.disabled = false;
};
// นำเข้า = เพิ่ม/ทับ ของที่รหัสตรงกัน ไม่ลบของที่มีอยู่
function importInto(d, done) {
  openDlg(`${head('นำเข้าข้อมูลเข้าร้าน' + esc(window.CLOUD.shopName))}<p class="hint">สินค้า ${(d.products || []).length} รายการ · บิล ${(d.bills || []).length} บิล จะถูกเพิ่มเข้าร้านนี้ (ของที่รหัสซ้ำจะถูกทับ ของเดิมไม่ถูกลบ)</p>
    <div class="foot"><button type="button" class="btn" id="imOk" data-primary>นำเข้า</button></div>`, f => {
    const ok = f.querySelector('#imOk'); ok.focus();
    ok.onclick = async () => {
      ok.disabled = true; ok.textContent = 'กำลังนำเข้า…';
      try { const r = await window.CLOUD.importData(d); closeDlg(); toast(`นำเข้าแล้ว: สินค้า ${r.products} · บิล ${r.bills}`); done?.(); }
      catch (err) { console.error(err); ok.disabled = false; ok.textContent = 'ลองอีกครั้ง'; toast('นำเข้าไม่สำเร็จ ตรวจเน็ตแล้วลองใหม่'); }
    };
  });
}
$('#restoreFile').onchange = async e => {
  const file = e.target.files[0]; if (!file) return;
  try { const d = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); if (!Array.isArray(d.products)) throw 0; importInto(d); }
  catch { toast('ไฟล์นี้ไม่ใช่ไฟล์สำรองของ Shopfin ใช้ไฟล์ shopfin-backup-….json ที่ได้จากปุ่ม 💾 สำรองข้อมูล'); }
  e.target.value = '';
};
// ข้อมูลจากรุ่นก่อนที่ยังไม่มีระบบ login (เก็บในเบราว์เซอร์เครื่องนี้)
function oldLocal() { if (!isAdmin()) return null; try { const d = JSON.parse(localStorage.getItem(KEY)); return Array.isArray(d?.products) ? d : null; } catch { return null; } }
$('#migrateBtn').onclick = () => {
  const d = oldLocal(); if (!d) return;
  importInto(d, () => { localStorage.setItem(KEY + '-moved', localStorage.getItem(KEY)); localStorage.removeItem(KEY); renderSettings(); });
};

let wakeLock = null;
async function applySettings() {
  $('#shopName').textContent = S.settings.shop;
  document.title = S.settings.shop + ' POS';
  updateDebtPill();
  try {
    if (S.settings.wake && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.onrelease = () => { wakeLock = null; }; }
    if (!S.settings.wake && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { /* บางเบราว์เซอร์ไม่รองรับ */ }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') applySettings(); });

/* ---------- คีย์ลัด ---------- */
const KEYS = [
  ['Ctrl (กดปุ่มเดียวแล้วปล่อย)', 'จบการขาย: เปิดหน้ารับเงิน'],
  ['F4', 'ใส่จำนวน แล้วกด Enter/F8 แล้วสแกน (หรือพิมพ์ 3 แล้วกด F4)'],
  ['F8 หรือ F2', 'ไปช่องบาร์โค้ด/พิมพ์ราคา'],
  ['F9', 'ค้นหาสินค้า'],
  ['F10', 'บันทึกรายการ (ใส่ตะกร้า)'],
  ['Ctrl+Enter', 'รับเงิน (อีกวิธี)'],
  ['Enter', 'ใส่ตะกร้า / ยืนยัน'],
  ['Esc', 'ล้างช่องที่พิมพ์ / ปิดหน้าต่าง'],
  ['3x25', '3 ชิ้น ชิ้นละ 25 บาท'],
  ['3x แล้วแตะปุ่มราคา', '3 ชิ้น ราคาตามปุ่ม'],
  ['Alt+1 … Alt+0', 'ปุ่มราคาด่วนที่ 1–10'],
  ['+ / −', 'เพิ่ม/ลดจำนวนรายการล่าสุด (ตอนช่องว่าง)'],
  ['Delete', 'ลบรายการล่าสุด (ย้อนกลับได้)'],
  ['พิมพ์ตรงไหนก็ได้', 'ตัวเลขวิ่งเข้าช่องหลักเอง'],
  ['?', 'เปิดหน้านี้'],
];
function showKeys() {
  openDlg(`${head('คีย์ลัด')}<table class="keys-t"><tbody>${KEYS.map(([k, d]) => `<tr><td><kbd>${esc(k)}</kbd></td><td>${esc(d)}</td></tr>`).join('')}</tbody></table>`);
}
$('#keysBtn').onclick = showKeys;
document.addEventListener('keydown', e => {
  if (!ROLE) return; // ยังไม่ได้ login
  if (e.key === 'Escape' && $('#cart').classList.contains('open') && !dlg.open) { setCartOpen(false); return; }
  if (dlg.open) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
  if (e.key === 'F2' || e.key === 'F8') { e.preventDefault(); if (qtyMode && view === 'sell') qtyDone(); go('sell'); entry.focus(); return; }
  if (e.key === 'F4') { e.preventDefault(); qtyKey(); return; }
  if (e.key === 'F9') { e.preventDefault(); const t = view === 'sell' && !/^[\d.,×x*\s]*$/i.test(entry.value) ? entry.value.trim() : ''; go('sell'); setMode('items'); if (t) { $('#search').value = t; entry.value = ''; updateEntryLabel(); renderGrid(); } $('#search').focus(); $('#search').select(); return; }
  if (e.key === 'F10' && view === 'sell') { e.preventDefault(); submitEntry(); return; }
  if (e.key === 'Enter' && e.ctrlKey && view === 'sell') { e.preventDefault(); openPay(); return; }
  if (e.key === 'Escape' && view === 'sell' && document.activeElement === entry) { entry.value = ''; qtyMode = false; updateEntryLabel(); return; }
  if (view === 'sell' && e.altKey && /^[0-9]$/.test(e.key)) {
    const p = S.settings.quick[e.key === '0' ? 9 : +e.key - 1];
    if (p) { e.preventDefault(); quickAdd(p); } return;
  }
  // ช่องหลักว่างอยู่: + / − / Delete ทำกับรายการล่าสุดในตะกร้า
  if (view === 'sell' && !entry.value.trim() && (document.activeElement === entry || !typing) && S.cart.items.length && ['+', '-', 'Delete'].includes(e.key)) {
    e.preventDefault();
    const n = Math.max(0, S.cart.items.findIndex(i => i.pid === lastPid)), i = lastPid && S.cart.items.some(x => x.pid === lastPid) ? n : S.cart.items.length - 1;
    return lineAct(i, e.key === 'Delete' ? 'x' : e.key);
  }
  if (e.key === '?' && (!typing || (document.activeElement === entry && !entry.value))) { e.preventDefault(); return showKeys(); }
  // หน้าขาย: พิมพ์ตัวเลข/สแกน ตอนที่ไม่ได้อยู่ในช่องไหน ให้วิ่งเข้าช่องหลักเอง (ตัวแรกไม่หาย)
  if (view === 'sell' && !typing && e.key.length === 1 && e.key !== ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault(); entry.focus(); entry.value += e.key; updateEntryLabel();
  }
});

// กด Ctrl ปุ่มเดียวแล้วปล่อย = จบการขาย (เปิดหน้ารับเงิน) เหมือนระบบเดิม
// กด Ctrl คู่กับปุ่มอื่น (Ctrl+C, Ctrl+Shift ฯลฯ) หรือคลิกเมาส์ระหว่างกด จะไม่นับ
let ctrlSolo = false;
document.addEventListener('keydown', e => { if (e.key !== 'Control') ctrlSolo = false; else if (!e.repeat) ctrlSolo = !e.shiftKey && !e.altKey && !e.metaKey; }, true);
document.addEventListener('mousedown', () => { ctrlSolo = false; }, true);
document.addEventListener('keyup', e => {
  if (e.key !== 'Control' || !ctrlSolo) return;
  ctrlSolo = false;
  if (!ROLE || dlg.open || view !== 'sell') return;
  openPay();
});

/* ---------- นาฬิกา ---------- */
const tickClock = () => { $('#clock').textContent = new Date().toLocaleString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); };
setInterval(tickClock, 30000); tickClock();

paintRole();
applySettings();
go('sell');
