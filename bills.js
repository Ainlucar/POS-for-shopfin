/* Shopfin POS — 3 หน้าเกี่ยวกับบิล (แอดมินเท่านั้น)
   bills  = จัดการบิลขาย: ค้น แก้ไข ยกเลิก พิมพ์ซ้ำ
   detail = รายละเอียดการขาย: สินค้าทีละบิล
   daily  = ยอดขายรายวัน: ตารางบิล/รายการ ตามช่วงวัน */
'use strict';

const MAX_DAYS = 92; // อ่านบิลย้อนหลังครั้งละไม่เกิน ~3 เดือน (โควตาอ่านฟรีของ Firebase 50,000 ครั้ง/วัน)
const PAGE_ROWS = 100;
const PRESETS = { today: 'วันนี้', yesterday: 'เมื่อวาน', week: '7 วันล่าสุด', month: 'เดือนนี้', custom: 'เลือกวันเอง' };
const addDays = (day, n) => { const d = new Date(day + 'T00:00'); d.setDate(d.getDate() + n); return dayKey(d); };
function presetRange(p) {
  const t = dayKey(Date.now());
  return { yesterday: [addDays(t, -1), addDays(t, -1)], week: [addDays(t, -6), t], month: [t.slice(0, 8) + '01', t] }[p] || [t, t];
}
const staffOf = b => b.staff || window.CLOUD?.nameOf(b.by) || '–';
const stamp = t => new Date(t).toLocaleString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const pcs = b => r2(b.items.reduce((s, i) => s + i.qty, 0));
const codeOf = i => i.code || (String(i.pid).startsWith('price-') ? String(i.price) : S.products.find(p => p.id === i.pid)?.barcode) || '–';
const statusOf = b => b.void ? ['void', 'ยกเลิก'] : b.pay.method === 'debt' && !b.pay.paidAt ? ['debt', 'ค้างจ่าย'] : ['cash', 'ชำระแล้ว'];
const sumTotal = list => r2(list.reduce((s, b) => s + b.total, 0));
const has = (text, q) => norm(text || '').includes(q);

/* ---------- แก้/ยกเลิกบิล (ใช้ร่วมกับหน้าภาพรวมร้าน) ---------- */
function moveStock(shop, delta) { // delta: Map รหัสสินค้า -> จำนวนที่คืนเข้าสต็อก (ติดลบ = ตัดเพิ่ม)
  delta.forEach((n, pid) => {
    n = r2(n); if (!n || String(pid).startsWith('price-')) return;
    if (shop && shop !== SHOP) return window.CLOUD.bumpStock(shop, pid, n);
    const p = S.products.find(x => x.id === pid); if (p) p.stock = r2(p.stock + n);
  });
}
function saveBill(b) {
  const live = S.bills.find(x => x.id === b.id);
  if (live && live !== b) Object.assign(live, JSON.parse(JSON.stringify(b)));
  if (!live) window.CLOUD?.putBill(b);
  save(); // ส่งบิลที่อยู่ใน S.bills และสต็อกที่เปลี่ยน
}
const countBy = (items, sign, m = new Map()) => { items.forEach(i => m.set(i.pid, (m.get(i.pid) || 0) + sign * i.qty)); return m; };
function doVoid(b, reason) {
  if (b.void) return;
  b.void = { time: Date.now(), reason, staff: window.CLOUD?.user || '' };
  moveStock(b.shop, countBy(b.items, 1)); saveBill(b);
}
function refreshView() { RENDER[view](); updateDebtPill(); }

function editBill(b) {
  if (b.void) return toast('บิลนี้ยกเลิกแล้ว แก้ไม่ได้');
  if (b.pay.part || b.pay.paidAt) return toast('บิลนี้รับชำระหนี้ไปแล้ว แก้ไม่ได้');
  openDlg(`${head('แก้ไขบิล ' + b.no)}
    <div class="ed"><div class="ed-h"><span>รายการ</span><span class="r">จำนวน</span><span class="r">ราคา</span></div>
      ${b.items.map(i => `<div class="ed-r"><span>${esc(i.name)}${i.note ? ` <small>${esc(i.note)}</small>` : ''}</span><input inputmode="decimal" data-q value="${i.qty}" aria-label="จำนวน ${esc(i.name)}"><input inputmode="decimal" data-p value="${i.price}" aria-label="ราคา ${esc(i.name)}"></div>`).join('')}</div>
    <p class="hint">ใส่จำนวน 0 เพื่อเอารายการออก สต็อกจะปรับให้เอง</p>
    <div class="row2"><label>ส่วนลด (บาท)<input id="edDisc" inputmode="decimal" value="${b.disc || 0}"></label>
      <label>จ่ายด้วย<select id="edPay">${opts(PAY, b.pay.method)}</select></label></div>
    <label>ชื่อสมาชิก<input id="edCust" value="${esc(b.pay.customer || '')}"></label>
    <div class="due"><div class="k">ยอดใหม่ (เดิม ${baht(b.total)})</div><div class="v" id="edTotal"></div></div>
    <div class="foot"><button type="button" class="btn" id="edOk" data-primary>บันทึกการแก้ไข</button></div>`, f => {
    const num = i => i.value.trim() === '' ? NaN : +i.value.replace(/,/g, '');
    const rows = [...f.querySelectorAll('.ed-r')], discIn = f.querySelector('#edDisc');
    const calc = () => {
      const items = rows.map((r, n) => ({ ...b.items[n], qty: r2(num(r.querySelector('[data-q]'))), price: r2(num(r.querySelector('[data-p]'))) })).filter(i => i.qty > 0);
      const sub = r2(items.reduce((s, i) => s + i.qty * i.price, 0)), disc = Math.min(sub, r2(num(discIn) || 0));
      return { items, sub, disc, total: r2(sub - disc) };
    };
    const upd = () => { const t = calc().total; f.querySelector('#edTotal').textContent = isNaN(t) ? '–' : baht(t); };
    f.querySelectorAll('input').forEach(i => i.addEventListener('input', () => { i.removeAttribute('aria-invalid'); upd(); })); upd();
    f.querySelector('#edOk').onclick = () => {
      const bad = [...rows.flatMap(r => [...r.querySelectorAll('input')]), discIn].find(i => !(num(i) >= 0));
      if (bad) { bad.setAttribute('aria-invalid', 'true'); bad.focus(); return toast('ใส่เป็นตัวเลข 0 ขึ้นไป'); }
      const c = calc(), method = f.querySelector('#edPay').value, cust = f.querySelector('#edCust');
      if (!c.items.length) return toast('ไม่เหลือรายการแล้ว ให้ใช้ “ยกเลิกบิล” แทน');
      if (method === 'debt' && !cust.value.trim()) return fieldErr(cust, 'ค้างจ่ายต้องใส่ชื่อ');
      moveStock(b.shop, countBy(c.items, -1, countBy(b.items, 1)));
      const received = method === 'cash' && b.pay.method === 'cash' ? Math.max(b.pay.received || 0, c.total) : c.total;
      b.edits = [...(b.edits || []), { time: Date.now(), staff: window.CLOUD?.user || '', total: b.total }]; // เก็บยอดเดิมไว้ตรวจย้อนหลัง
      Object.assign(b, c, { pay: { method, received, change: r2(received - c.total), customer: cust.value.trim() } });
      saveBill(b); closeDlg(); refreshView(); toast('แก้บิลแล้ว');
    };
  });
}

/* ---------- โครงร่วมของทั้ง 3 หน้า ---------- */
const PG = {};
const fld = (label, control) => `<label class="f"><span class="lb">${label}</span>${control}</label>`;
const opts = (o, sel) => Object.entries(o).map(([k, n]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${n}</option>`).join('');

function page(name, extra, paint) {
  const root = $('#view-' + name), form = root.querySelector('.filters'), out = root.querySelector('.out');
  const P = PG[name] = { root, form, out, run: 0, q: null, list: [], limit: PAGE_ROWS, owner: '' };
  form.innerHTML = fld('สาขา', '<select name="shop"></select>') + fld('วันที่', `<select name="preset">${opts(PRESETS)}</select>`)
    + `<div class="f-range" hidden>${fld('ตั้งแต่', '<input type="date" name="from">')}${fld('ถึง', '<input type="date" name="to">')}</div>`
    + extra + `<button class="btn">${ico('check')}แสดงรายงาน</button>`;
  const days = () => { const [a, b] = presetRange(form.preset.value); form.from.value = a; form.to.value = b; };
  form.preset.onchange = () => { const c = form.preset.value === 'custom'; form.querySelector('.f-range').hidden = !c; if (!c) { days(); P.load(); } };
  form.shop.onchange = () => P.load();
  form.onsubmit = e => { e.preventDefault(); if (form.preset.value !== 'custom') days(); P.load(); };
  // ตัวกรองอื่นกรองจากบิลที่โหลดมาแล้ว ไม่ต้องอ่านใหม่
  form.addEventListener('input', e => { if (!['shop', 'preset', 'from', 'to'].includes(e.target.name)) { P.limit = PAGE_ROWS; P.draw(); } });
  P.reset = () => { form.reset(); form.shop.innerHTML = opts(window.CLOUD.shops, SHOP); form.querySelector('.f-range').hidden = true; days(); };
  P.load = async () => {
    const from = form.from.value, to = form.to.value, shop = form.shop.value, run = ++P.run;
    P.q = null; P.list = []; P.shown = []; P.limit = PAGE_ROWS; P.sel?.clear(); P.after?.();
    const err = !from || !to ? 'เลือกวันที่ให้ครบ' : from > to ? 'วันเริ่มต้องไม่เกินวันสิ้นสุด' : addDays(from, MAX_DAYS) <= to ? `เลือกได้ครั้งละไม่เกิน ${MAX_DAYS} วัน` : '';
    if (err) { out.innerHTML = `<p class="empty">${err}</p>`; return; }
    out.innerHTML = '<p class="empty">กำลังโหลด…</p>';
    try {
      const [r] = await Promise.all([window.CLOUD.range(shop, from, to), window.CLOUD.staffNames()]);
      if (run !== P.run) return;
      Object.assign(P, { q: { shop, from, to }, live: r.live, list: r.list, stale: r.stale }); P.draw();
    } catch (e) {
      console.error(e); if (run !== P.run) return;
      out.innerHTML = `<p class="empty">โหลดบิลไม่ได้ (${esc(e.code || e.message)}) ตรวจเน็ตแล้วกด แสดงรายงาน อีกครั้ง</p>`;
    }
  };
  P.rows = () => (P.live ? S.bills.filter(b => { const d = dayKey(b.time); return d >= P.q.from && d <= P.q.to; }) : P.list).slice().sort((a, b) => b.time - a.time);
  P.title = () => `ร้าน${window.CLOUD.shops[P.q.shop]} · ${thaiDate(P.q.from)}${P.q.from === P.q.to ? '' : ' – ' + thaiDate(P.q.to)}`;
  P.draw = () => {
    if (!P.q) return;
    out.innerHTML = (P.stale ? `<p class="low">${ico('warn')}ตอนนี้ออฟไลน์ ข้อมูลอาจไม่ครบ</p>` : '') + paint(P, form);
    P.after?.();
  };
  P.more = n => n > P.limit ? `<button type="button" class="btn ghost more" data-more>แสดงเพิ่ม (เหลือ ${n - P.limit} บิล)</button>` : '';
  out.addEventListener('click', e => { if (e.target.closest('[data-more]')) { P.limit += PAGE_ROWS; P.draw(); } });
}
function renderPage(name) {
  const P = PG[name]; if (!SHOP || !window.CLOUD) return;
  const owner = SHOP + window.CLOUD.user + dayKey(Date.now());
  if (P.owner !== owner) { P.owner = owner; P.reset(); P.load(); } // เปิดครั้งแรก สลับร้าน หรือข้ามวัน
  else P.draw();
}

/* ---------- จัดการบิลขาย ---------- */
page('bills', fld('พนักงาน', '<select name="staff"><option value="">ทุกคน</option></select>') + fld('สถานะ', `<select name="st">${opts({ '': 'ทั้งหมด', cash: 'ชำระแล้ว', debt: 'ค้างจ่าย', void: 'ยกเลิก' })}</select>`), (P, f) => {
  const all = P.rows(), staff = [...new Set(all.map(staffOf))].sort(), cur = f.staff.value, q = norm($('#billSearch').value);
  f.staff.innerHTML = '<option value="">ทุกคน</option>' + staff.map(n => `<option value="${esc(n)}"${n === cur ? ' selected' : ''}>${esc(n)}</option>`).join('');
  const who = f.staff.value;
  const list = P.shown = all.filter(b => (!who || staffOf(b) === who) && (!f.st.value || statusOf(b)[0] === f.st.value) && (!q || has(b.no, q) || has(b.pay.customer, q)));
  const ids = new Set(list.map(b => b.id)); P.sel.forEach(id => { if (!ids.has(id)) P.sel.delete(id); }); // ที่กรองออกไปแล้วไม่นับว่าเลือก
  const ok = list.filter(b => !b.void), vis = list.slice(0, P.limit);
  if (!list.length) return `<p class="empty">ไม่พบบิล · ${P.title()}</p>`;
  return `<p class="sumline">${P.title()} · <b>${ok.length}</b> บิล · <b>${baht(sumTotal(ok))}</b> · ไม่นับบิลที่ยกเลิก</p>
    <div class="card tbl"><table><thead><tr><th><input type="checkbox" data-all aria-label="เลือกทุกบิลที่แสดง"${vis.every(b => P.sel.has(b.id)) ? ' checked' : ''}></th><th>เลขบิล</th><th>วันที่</th><th>ชื่อลูกค้า</th><th>พนักงานขาย</th><th class="r">ยอดบิล</th><th>สถานะ</th><th class="r">จัดการ</th></tr></thead><tbody>
    ${vis.map(b => { const [c, t] = statusOf(b); return `<tr data-id="${b.id}" class="${b.void ? 'voided' : ''}">
      <td><input type="checkbox" data-sel aria-label="เลือกบิล ${b.no}"${P.sel.has(b.id) ? ' checked' : ''}></td>
      <td><button type="button" class="link" data-v>${b.no}</button>${b.edits ? ' <span class="tag">แก้แล้ว</span>' : ''}</td><td>${stamp(b.time)}</td><td>${esc(b.pay.customer || '–')}</td><td>${esc(staffOf(b))}</td><td class="r">${baht(b.total)}</td>
      <td><span class="tag ${c}">${t}</span></td>
      <td class="r">${b.void ? '' : `<button type="button" class="icon-btn" data-ed aria-label="แก้ไขบิล ${b.no}" title="แก้ไข">${ico('edit')}</button><button type="button" class="icon-btn danger-t" data-vd aria-label="ยกเลิกบิล ${b.no}" title="ยกเลิกบิล">${ico('trash')}</button>`}</td></tr>`; }).join('')}
    </tbody></table></div>${P.more(list.length)}`;
});
{
  const P = PG.bills; P.sel = new Set(); P.shown = [];
  const picked = () => P.shown.filter(b => P.sel.has(b.id));
  P.after = () => { // ปุ่มด้านบนตามจำนวนที่เลือก
    const n = P.sel.size, live = picked().filter(b => !b.void).length;
    $('#bulkPrint').disabled = !n; $('#bulkVoid').disabled = !live;
    $('#bulkPrint').lastChild.textContent = 'พิมพ์ใบเสร็จ' + (n ? ` (${n})` : '');
    $('#bulkVoid').lastChild.textContent = 'ยกเลิกบิลที่เลือก' + (live ? ` (${live})` : '');
  };
  $('#billSearch').oninput = () => { P.limit = PAGE_ROWS; P.draw(); };
  P.out.addEventListener('change', e => {
    const vis = P.shown.slice(0, P.limit), put = id => P.sel[e.target.checked ? 'add' : 'delete'](id);
    if (e.target.matches('[data-all]')) vis.forEach(b => put(b.id));
    else if (e.target.matches('[data-sel]')) put(e.target.closest('tr').dataset.id);
    else return;
    P.out.querySelectorAll('[data-sel]').forEach(c => { c.checked = P.sel.has(c.closest('tr').dataset.id); });
    P.out.querySelector('[data-all]').checked = vis.every(b => P.sel.has(b.id));
    P.after();
  });
  P.out.addEventListener('click', e => {
    const tr = e.target.closest('tr[data-id]'), b = tr && P.shown.find(x => x.id === tr.dataset.id); if (!b) return;
    if (e.target.closest('[data-v]')) showBill(b);
    else if (e.target.closest('[data-ed]')) editBill(b);
    else if (e.target.closest('[data-vd]')) voidBill(b);
  });
  $('#bulkPrint').onclick = () => printHtml(picked().map(b => receiptHtml(b)).join(''));
  $('#bulkVoid').onclick = () => {
    const list = picked().filter(b => !b.void); if (!list.length) return;
    if (list.length === 1) return voidBill(list[0]);
    openDlg(`${head(`ยกเลิก ${list.length} บิล`)}<p class="hint">รวม ${baht(sumTotal(list))} · สินค้าจะคืนเข้าสต็อก บิลยังอยู่แต่ขีดฆ่าไว้ และไม่นับในยอดขาย ยกเลิกแล้วย้อนกลับไม่ได้</p>
      <label>เหตุผล (จำเป็น)<input id="vr" placeholder="เช่น คิดเงินซ้ำ"></label>
      <div class="foot"><button type="button" class="btn danger" id="vok" data-primary>ยืนยันยกเลิก ${list.length} บิล</button></div>`, f => {
      const vr = f.querySelector('#vr'); vr.focus();
      f.querySelector('#vok').onclick = () => {
        const reason = vr.value.trim(); if (!reason) return fieldErr(vr, 'ใส่เหตุผลก่อน เช่น คิดเงินซ้ำ');
        list.forEach(b => doVoid(b, reason)); P.sel.clear(); closeDlg(); refreshView(); toast(`ยกเลิก ${list.length} บิลแล้ว`);
      };
    });
  };
}

/* ---------- รายละเอียดการขาย ---------- */
page('detail', fld('ชื่อสินค้า', '<input name="item" placeholder="ชื่อหรือรหัส">') + fld('ลูกค้า', '<input name="cust">') + fld('หมายเหตุ', '<input name="note">'), (P, f) => {
  const qi = norm(f.item.value), qc = norm(f.cust.value), qn = norm(f.note.value);
  const list = P.rows().filter(b => !b.void && (!qi || b.items.some(i => has(i.name, qi) || has(codeOf(i), qi))) && (!qc || has(b.pay.customer, qc)) && (!qn || b.items.some(i => has(i.note, qn))));
  if (!list.length) return `<p class="empty">ไม่พบบิล · ${P.title()}</p>`;
  return `<p class="sumline">${P.title()} · <b>${list.length}</b> บิล · <b>${r2(list.reduce((s, b) => s + pcs(b), 0))}</b> ชิ้น · <b>${baht(sumTotal(list))}</b> · ไม่นับบิลที่ยกเลิก</p>
    ${list.slice(0, P.limit).map(b => `<article class="card bill-d">
      <header><h3>${b.no}</h3><span>${stamp(b.time)}</span><span>พนักงานขาย ${esc(staffOf(b))}</span>${b.pay.customer ? `<span>ลูกค้า ${esc(b.pay.customer)}</span>` : ''}<span class="tag ${b.pay.method}">${PAY[b.pay.method]}</span></header>
      <div class="tbl"><table><thead><tr><th>รหัสสินค้า</th><th>สินค้า</th><th>หมายเหตุ</th><th class="r">จำนวน</th><th class="r">ราคาต่อหน่วย</th><th class="r">ราคารวม</th></tr></thead>
        <tbody>${b.items.map(i => `<tr><td>${esc(codeOf(i))}</td><td>${esc(i.name)}</td><td>${esc(i.note || '–')}</td><td class="r">${i.qty}</td><td class="r">${baht(i.price)}</td><td class="r">${baht(i.price * i.qty)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th colspan="3">รวม</th><th class="r">${pcs(b)}</th><th></th><th class="r">${baht(b.sub)}</th></tr></tfoot></table></div>
      <footer>${b.disc ? `<span>ส่วนลด ${baht(b.disc)}</span>` : ''}${b.pay.method === 'cash' ? `<span>รับเงิน ${baht(b.pay.received)}</span><span>เงินทอน ${baht(b.pay.change)}</span>` : ''}<span class="net-t">ยอดสุทธิ <b>${baht(b.total)}</b></span></footer>
    </article>`).join('')}${P.more(list.length)}`;
});

/* ---------- ยอดขายรายวัน ---------- */
let dayMode = 'bill';
// ตารางเดียวกันใช้ทั้งบนจอ พิมพ์ และ CSV   r = ชิดขวา, m = เงิน
function dayTable(list) {
  if (dayMode === 'bill') return {
    cols: [['วันที่ออกบิล'], ['เลขบิล'], ['พนักงาน'], ['การชำระเงิน'], ['ก่อนลด', 'm'], ['ส่วนลดท้ายบิล', 'm'], ['ยอดสุทธิ', 'm']],
    rows: list.map(b => [stamp(b.time), b.no, staffOf(b), PAY[b.pay.method], b.sub, b.disc || 0, b.total]),
    foot: ['รวม', '', '', '', r2(list.reduce((s, b) => s + b.sub, 0)), r2(list.reduce((s, b) => s + (b.disc || 0), 0)), sumTotal(list)]
  };
  const m = new Map();
  list.forEach(b => b.items.forEach(i => { const k = i.pid + '|' + i.price, o = m.get(k) || { code: codeOf(i), name: i.name, price: i.price, q: 0, n: 0 }; o.q += i.qty; o.n++; m.set(k, o); }));
  const it = [...m.values()].sort((a, b) => b.q * b.price - a.q * a.price);
  return {
    cols: [['รหัสสินค้า'], ['สินค้า'], ['ราคาต่อหน่วย', 'm'], ['ขายไปกี่ครั้ง', 'r'], ['จำนวน', 'r'], ['ราคารวม', 'm']],
    rows: it.map(o => [o.code, o.name, o.price, o.n, r2(o.q), r2(o.q * o.price)]),
    foot: ['รวมก่อนหักส่วนลด', '', '', '', r2(it.reduce((s, o) => s + o.q, 0)), r2(it.reduce((s, o) => s + o.q * o.price, 0))]
  };
}
const dayHtml = (t, n = Infinity) => {
  const td = (v, i, tag) => `<${tag}${t.cols[i][1] ? ' class="r"' : ''}>${t.cols[i][1] === 'm' && v !== '' ? baht(v) : esc(v)}</${tag}>`;
  return `<table><thead><tr><th class="r">#</th>${t.cols.map(([h, c]) => `<th${c ? ' class="r"' : ''}>${h}</th>`).join('')}</tr></thead>
    <tbody>${t.rows.slice(0, n).map((r, k) => `<tr><td class="r">${k + 1}</td>${r.map((v, i) => td(v, i, 'td')).join('')}</tr>`).join('')}</tbody>
    <tfoot><tr><th></th>${t.foot.map((v, i) => td(v, i, 'th')).join('')}</tr></tfoot></table>`;
};
page('daily', fld('เงินสด/เงินเชื่อ', `<select name="pay">${opts({ '': 'ทั้งหมด', ...PAY })}</select>`) + fld('ส่วนลด', `<select name="disc">${opts({ '': 'มีและไม่มีส่วนลด', y: 'มีส่วนลด', n: 'ไม่มีส่วนลด' })}</select>`), (P, f) => {
  const list = P.shown = P.rows().filter(b => !b.void && (!f.pay.value || b.pay.method === f.pay.value) && (!f.disc.value || !!b.disc === (f.disc.value === 'y')));
  if (!list.length) return `<p class="empty">ไม่มีการขาย · ${P.title()}</p>`;
  return `<p class="sumline">${P.title()} · ไม่นับบิลที่ยกเลิก</p>
    <div class="tiles"><div class="tile hot"><div class="k">ยอดสุทธิ</div><div class="v">${baht(sumTotal(list))}</div></div><div class="tile"><div class="k">จำนวนบิล</div><div class="v">${list.length}</div></div><div class="tile"><div class="k">เฉลี่ยต่อบิล</div><div class="v">${baht(sumTotal(list) / list.length)}</div></div></div>
    <div class="card tbl">${dayHtml(dayTable(list), dayMode === 'bill' ? P.limit : Infinity)}</div>${dayMode === 'bill' ? P.more(list.length) : ''}`;
});
{
  const P = PG.daily;
  P.root.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => {
    dayMode = b.dataset.mode;
    P.root.querySelectorAll('[data-mode]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', x === b); });
    P.draw();
  });
  const ready = () => P.q && P.shown?.length ? true : (toast('ยังไม่มีข้อมูลให้ส่งออก'), false);
  $('#dayPdf').onclick = () => ready() && printHtml(`<h1>ยอดขายรายวัน</h1><p>${P.title()} · ${P.shown.length} บิล · ยอดสุทธิ ${baht(sumTotal(P.shown))}</p>${dayHtml(dayTable(P.shown))}`, true);
  $('#dayCsv').onclick = () => {
    if (!ready()) return;
    const t = dayTable(P.shown);
    download(`shopfin-ยอดขาย-${P.q.shop}-${P.q.from}-${P.q.to}.csv`, toCsv([t.cols.map(c => c[0]), ...t.rows, t.foot]));
  };
}
