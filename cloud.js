/* Shopfin POS — ต่อ Firebase: login, สิทธิ์แอดมิน/ลูกน้อง, ข้อมูล 2 สาขา
   - login ด้วยชื่อผู้ใช้ + รหัสผ่าน (Firebase ใช้อีเมล เลยต่อท้ายชื่อด้วยโดเมนของโปรเจกต์ ไม่มีการส่งเมลจริง)
   - users/{uid}: role 'admin' = เห็นทุกอย่างทั้งสองสาขา | 'staff' = หน้าขายของสาขาตัวเองอย่างเดียว
   - ข้อมูลแต่ละสาขาอยู่ใต้ shops/{tsh|dmk}  กฎสิทธิ์จริงอยู่ใน firestore.rules
   - บิลใหม่เข้า "กล่องรอส่ง" ในเครื่องก่อน ส่งถึงแล้วค่อยเอาออก เน็ตหลุดก็ขายต่อได้
   - เครื่องลูกน้องไม่โหลดยอดขาย และไม่เก็บบิลที่ส่งแล้วไว้ในเครื่อง */
(() => {
  const SHOPS = { tsh: 'ทุ่งสองห้อง', dmk: 'ดอนเมือง' };
  const CDN = 'https://www.gstatic.com/firebasejs/13.5.0/';
  const MAIL = '@pos-for-shopfin.firebaseapp.com';
  // ทดสอบในเครื่อง: เปิด http://localhost:8765/?emu แล้วจะต่อ Firebase Emulator แทนของจริง
  const EMU = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('emu');
  const DAY = 864e5;

  let M, A, F, app, auth, db; // โมดูล app/auth/firestore
  let me = null;               // { uid, role, shop?, user, name }
  let outbox = [];             // บิลที่ยังส่งไม่ถึง
  let mine = [];               // บิลที่ขายจากเครื่องนี้วันนี้ (ไว้ให้ลูกน้องดู/พิมพ์ซ้ำ ไม่ต้องอ่านบิลจากคลาวด์)
  const inflight = new Set();
  const subs = new Map();      // key -> unsubscribe
  const base = { products: new Map(), bills: new Map(), shifts: new Map(), debtPays: new Map() }; // สิ่งที่รู้ว่าอยู่บนคลาวด์แล้ว
  let baseSettings = '';
  const billSrc = new Map();   // บิลร้านที่เปิดอยู่ แยกตามที่มา: 'recent' | 'debt' | 'day:YYYY-MM-DD'
  const side = new Map();      // บิลวันหนึ่งของอีกร้าน (ไว้รวมยอดสองร้าน) 'shop:day' -> Map

  const admin = () => me?.role === 'admin';
  const email = u => u + MAIL;
  const okUser = u => /^[a-z0-9][a-z0-9._-]{2,19}$/.test(u);
  // แปลงเป็นข้อความแบบเรียงชื่อช่อง ไว้เทียบว่าของเปลี่ยนไหม
  const stable = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x)
    ? Object.keys(x).sort().reduce((o, key) => (o[key] = x[key], o), {}) : x);
  const plain = x => JSON.parse(JSON.stringify(x));
  // สินค้ามีเป็นพันและถูกเทียบทุกครั้งที่บันทึก: เทียบทีละช่องตรงๆ เร็วกว่าแปลงเป็นข้อความมาก
  const same = (a, b) => Object.keys(a).every(k => Object.is(a[k], b[k])) && Object.keys(b).every(k => k in a);
  const startOf = day => new Date(day + 'T00:00').getTime();
  const sdoc = (...p) => F.doc(db, 'shops', SHOP, ...p);
  const scol = (shop, name) => F.collection(db, 'shops', shop, name);
  const withTimeout = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'unavailable' })), ms))]);

  /* ---------- หน้า login ---------- */
  const gateEl = $('#gate'), form = $('#loginForm'), msg = $('#gateMsg');
  function gate(state, text = '') {
    const on = !!state;
    gateEl.hidden = !on;
    $('header.top').inert = $('main').inert = on;
    document.body.classList.toggle('gated', on);
    if (!on) return;
    form.hidden = state !== 'login';
    $('#pickShop').hidden = state !== 'pick';
    $('#gateActs').hidden = !['noaccess', 'error'].includes(state);
    $('#gateOut').hidden = state === 'error' && !auth?.currentUser;
    $('#gateSpin').hidden = state !== 'load';
    msg.className = 'gate-msg' + (['noaccess', 'error'].includes(state) ? ' bad' : '');
    msg.textContent = text || {
      load: 'กำลังเชื่อมต่อ…',
      login: 'เข้าสู่ระบบด้วยบัญชีที่แอดมินให้มา',
      pick: 'เลือกร้านที่จะเปิด (เปลี่ยนได้ทีหลังที่แถบด้านบน)',
      noaccess: 'บัญชีนี้ยังไม่มีสิทธิ์ใช้งาน ให้แอดมินเพิ่มสิทธิ์ให้ก่อน'
    }[state] || '';
    if (state === 'login') setTimeout(() => (form.user.value ? form.pass : form.user).focus(), 30);
  }
  const ERR = {
    'auth/invalid-credential': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูก', 'auth/wrong-password': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูก',
    'auth/user-not-found': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูก', 'auth/invalid-email': 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูก',
    'auth/too-many-requests': 'ลองผิดหลายครั้งเกินไป รอสักครู่แล้วลองใหม่',
    'auth/network-request-failed': 'ต่อเน็ตไม่ได้ ตรวจเน็ตแล้วลองใหม่',
    'auth/email-already-in-use': 'ชื่อผู้ใช้นี้มีอยู่แล้ว ใช้ชื่ออื่น',
    'auth/weak-password': 'รหัสผ่านต้องยาวอย่างน้อย 6 ตัว',
    'permission-denied': 'ไม่มีสิทธิ์ทำรายการนี้',
    'unavailable': 'ต่อเน็ตไม่ได้ ตรวจเน็ตแล้วลองใหม่'
  };
  const errText = e => ERR[e?.code] || 'เกิดข้อผิดพลาด ลองใหม่อีกครั้ง (' + (e?.code || e?.message || e) + ')';
  const checkUser = inp => {
    const u = inp.value.trim().toLowerCase();
    if (!okUser(u)) { fieldErr(inp, 'ชื่อผู้ใช้: a–z ตัวเลข . _ - ยาว 3–20 ตัว (ภาษาอังกฤษ)'); return ''; }
    return u;
  };

  form.onsubmit = async e => {
    e.preventDefault();
    const u = checkUser(form.user); if (!u) return;
    const p = form.pass.value;
    if (!p) return fieldErr(form.pass, 'ใส่รหัสผ่าน');
    const btn = $('#loginBtn'); btn.disabled = true; msg.textContent = 'กำลังเข้าสู่ระบบ…'; msg.className = 'gate-msg';
    try {
      await A.signInWithEmailAndPassword(auth, email(u), p);
      form.pass.value = '';
    } catch (err) { msg.textContent = errText(err); msg.className = 'gate-msg bad'; form.pass.focus(); }
    finally { btn.disabled = false; }
  };
  $('#pickShop').addEventListener('click', e => { const b = e.target.closest('[data-shop]'); if (b) openShop(b.dataset.shop); });
  $('#gateRetry').onclick = () => location.reload();
  $('#gateOut').onclick = () => A.signOut(auth);

  /* ---------- เริ่มระบบ ---------- */
  async function init() {
    gate('load');
    try {
      [M, A, F] = await Promise.all(['app', 'auth', 'firestore'].map(n => import(CDN + `firebase-${n}.js`)));
    } catch { return gate('error', 'โหลดระบบไม่ได้ ตรวจเน็ตแล้วกด ลองใหม่'); }
    app = M.initializeApp(window.FIREBASE_CONFIG);
    auth = A.getAuth(app);
    // เก็บของที่รอส่ง (เช่น ตัดสต็อก) ลงเครื่อง ปิด/รีโหลดหน้าตอนเน็ตหลุดก็ไม่หาย
    // เครื่องที่ใช้ IndexedDB ไม่ได้ จะใช้แบบเก็บใน memory แทน
    let cache;
    try { cache = F.persistentLocalCache({ tabManager: F.persistentMultipleTabManager() }); } catch { cache = undefined; }
    db = F.initializeFirestore(app, { ignoreUndefinedProperties: true, ...(cache && { localCache: cache }) });
    if (EMU) { A.connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true }); F.connectFirestoreEmulator(db, '127.0.0.1', 8080); }
    A.onAuthStateChanged(auth, onUser);
  }

  async function onUser(u) {
    stopAll();
    if (!u) { me = null; ROLE = null; SHOP = null; S = blankData(); outbox = []; mine = []; paintRole(); return gate('login'); }
    gate('load', 'กำลังตรวจสิทธิ์…');
    const ck = 'shopfin-me:' + u.uid;
    let prof = null;
    try {
      if (!navigator.onLine) throw Object.assign(new Error('offline'), { code: 'unavailable' });
      const s = await withTimeout(F.getDoc(F.doc(db, 'users', u.uid)), 8000);
      prof = s.exists() ? s.data() : null;
      if (prof) localStorage.setItem(ck, JSON.stringify(prof)); else localStorage.removeItem(ck);
    } catch (e) {
      prof = JSON.parse(localStorage.getItem(ck) || 'null'); // ไม่มีเน็ต: ใช้สิทธิ์ที่จำไว้ครั้งก่อน
      if (!prof) return gate('error', errText(e));
    }
    if (!prof) return gate('noaccess');
    me = { uid: u.uid, ...prof }; ROLE = prof.role;
    const shop = prof.role === 'staff' ? prof.shop : localStorage.getItem('shopfin-shop');
    if (!SHOPS[shop]) return gate('pick');
    openShop(shop);
  }

  /* ---------- เปิดร้าน ---------- */
  const lkey = () => `shopfin-cloud:${me.uid}:${SHOP}`;
  // ไม่เก็บสินค้าที่นี่: Firestore จำไว้ในเครื่องให้อยู่แล้ว (ออฟไลน์ก็มี) เขียนซ้ำทุกครั้งที่สแกนทำให้ช้า
  function persist() {
    if (!me || !SHOP) return;
    try { localStorage.setItem(lkey(), JSON.stringify({ cart: S.cart, held: S.held, seq: S.seq, outbox, mine, settings: S.settings })); } catch { /* เต็ม */ }
  }
  function stopAll() {
    subs.forEach(f => f()); subs.clear(); billSrc.clear(); side.clear();
  }
  function openShop(shop) {
    if (setDirty) markDirty(false);
    stopAll();
    SHOP = shop;
    if (admin()) localStorage.setItem('shopfin-shop', shop);
    let L = {};
    try { L = JSON.parse(localStorage.getItem(lkey())) || {}; } catch { L = {}; }
    S = blankData();
    S.settings = { ...S.settings, shop: 'Shopfin ' + SHOPS[shop], ...(L.settings || {}) };
    prodReady = false;
    if (L.cart) S.cart = L.cart;
    S.held = L.held || []; S.seq = L.seq || 0;
    outbox = L.outbox || [];
    mine = (L.mine || []).filter(b => dayKey(b.time) === dayKey(Date.now()));
    S.bills = [...outbox];
    base.products = new Map();
    base.bills = new Map(); base.shifts = new Map(); base.debtPays = new Map();
    baseSettings = stable(S.settings);
    listenShop();
    paintRole(); paintAccount();
    gate(null);
    applySettings(); go('sell');
    flush(); netState();
  }

  /* ---------- ฟังข้อมูลจากคลาวด์ ---------- */
  function listen(key, target, onData) {
    if (subs.has(key)) return;
    subs.set(key, F.onSnapshot(target, onData, e => {
      console.error('listen', key, e);
      // ลูกน้องกับกฎชุดเก่าที่ยังไม่ให้ดูค้างจ่าย: แค่บอกในหน้า ไม่ใช่โดนถอดสิทธิ์ (เช็กซ้ำแล้วจะวนไม่จบ)
      if (key === 'bills:debt' && !admin()) { debtErr = true; return later(); }
      if (e.code === 'permission-denied') recheck();
    }));
  }
  let recheckT, debtErr = false, prodReady = false;
  function recheck() { // โดนปฏิเสธสิทธิ์: อาจถูกลบสิทธิ์ ลองโหลดสิทธิ์ใหม่
    clearTimeout(recheckT);
    recheckT = setTimeout(() => auth.currentUser && onUser(auth.currentUser), 1500);
  }
  // ใช้ object เดิม (dialog ที่เปิดค้างอยู่ยังแก้ของจริงได้)
  function adopt(list, docs) {
    const cur = new Map(list.map(x => [x.id, x]));
    return docs.map(d => {
      const o = cur.get(d.id);
      if (!o || o === d) return d; // o === d: ตัวเดียวกันอยู่แล้ว (ถ้าล้างก่อนจะหายหมด)
      const v = { ...d }; Object.keys(o).forEach(k => delete o[k]); return Object.assign(o, v);
    });
  }
  const rows = snap => snap.docs.map(d => ({ ...d.data(), id: d.id }));

  function listenShop() {
    const shop = SHOP;
    listen('settings', F.doc(db, 'shops', shop), s => {
      if (!s.exists()) {
        if (!s.metadata.fromCache && admin()) { baseSettings = ''; save(); } // ร้านใหม่: แอดมินเขียนค่าเริ่มต้นขึ้นไป
        return;
      }
      S.settings = { ...blankData().settings, shop: 'Shopfin ' + SHOPS[shop], ...s.data().settings };
      baseSettings = stable(S.settings);
      later();
    });
    listen('products', scol(shop, 'products'), snap => {
      // แตะเฉพาะตัวที่เปลี่ยน ขายหนึ่งชิ้นไม่ต้องสร้างรายการทั้งร้านใหม่  ใช้ object เดิมเหมือน adopt()
      const cur = new Map(S.products.map(p => [p.id, p])), gone = new Set();
      for (const { type, doc } of snap.docChanges()) {
        if (type === 'removed') { gone.add(doc.id); base.products.delete(doc.id); continue; }
        const d = { ...doc.data(), id: doc.id }, o = cur.get(doc.id);
        base.products.set(doc.id, d);
        if (!o) { S.products.push({ ...d }); continue; }
        for (const k of Object.keys(o)) if (!(k in d)) delete o[k];
        Object.assign(o, d);
      }
      if (gone.size) S.products = S.products.filter(p => !gone.has(p.id));
      prodReady = true;
      later();
    });
    debtErr = false;
    listenBills('debt', F.query(scol(shop, 'bills'), F.where('pay.method', '==', 'debt')));
    if (!admin()) return; // ลูกน้อง: เห็นแค่บิลค้างจ่าย ไม่โหลดบิลอื่นหรือกะ
    const y = startOf(dayKey(Date.now() - DAY));
    listenBills('recent', F.query(scol(shop, 'bills'), F.where('time', '>=', y)));
    listen('shifts', F.query(scol(shop, 'shifts'), F.orderBy('openedAt', 'desc'), F.limit(20)), snap => {
      const docs = rows(snap).sort((a, b) => a.openedAt - b.openedAt);
      S.shifts = adopt(S.shifts, docs); base.shifts = new Map(docs.map(d => [d.id, stable(d)])); later();
    });
    listen('debtPays', F.query(scol(shop, 'debtPays'), F.where('time', '>=', Date.now() - 7 * DAY)), snap => {
      const docs = rows(snap).sort((a, b) => a.time - b.time);
      S.debtPays = adopt(S.debtPays, docs); base.debtPays = new Map(docs.map(d => [d.id, stable(d)])); later();
    });
  }
  function listenBills(key, q) {
    billSrc.set(key, billSrc.get(key) || null);
    listen('bills:' + key, q, snap => { billSrc.set(key, new Map(rows(snap).map(b => [b.id, b]))); mergeBills(); });
  }
  function mergeBills() {
    const all = new Map();
    for (const m of billSrc.values()) if (m) for (const [id, b] of m) all.set(id, b);
    base.bills = new Map([...all].map(([id, b]) => [id, stable(b)]));
    for (const b of outbox) if (!all.has(b.id)) all.set(b.id, b);
    for (const id of inflight) { const b = outbox.find(x => x.id === id); if (b && !base.bills.has(id)) base.bills.set(id, stable(b)); }
    S.bills = adopt(S.bills, [...all.values()].sort((a, b) => a.time - b.time));
    later();
  }
  // หน้ารายงานเลือกวันที่เก่ากว่าเมื่อวาน: โหลดบิลวันนั้นเพิ่ม
  function needDay(day) {
    if (!admin() || !SHOP) return;
    if (startOf(day) >= startOf(dayKey(Date.now() - DAY))) return; // มีอยู่แล้วใน 'recent'
    if (billSrc.has('day:' + day)) return;
    const t = startOf(day);
    listenBills('day:' + day, F.query(scol(SHOP, 'bills'), F.where('time', '>=', t), F.where('time', '<', t + DAY)));
  }
  // ยอดขายวันหนึ่งของทั้งสองร้าน (null = กำลังโหลด)
  function totals(day) {
    if (!admin() || !SHOP) return null;
    const out = {};
    for (const sh of Object.keys(SHOPS)) {
      let list;
      if (sh === SHOP) list = S.bills.filter(b => dayKey(b.time) === day);
      else {
        const k = sh + ':' + day;
        if (!side.has(k)) {
          side.set(k, null);
          const t = startOf(day);
          listen('side:' + k, F.query(scol(sh, 'bills'), F.where('time', '>=', t), F.where('time', '<', t + DAY)),
            snap => { side.set(k, rows(snap)); later(); });
        }
        list = side.get(k);
      }
      out[sh] = list && { sum: r2(list.filter(b => !b.void).reduce((s, b) => s + b.total, 0)), n: list.filter(b => !b.void).length };
    }
    return out;
  }

  // รวมการวาดจอใหม่ไว้ครั้งเดียวต่อเฟรม
  let rT = 0;
  function later() {
    if (rT) return;
    rT = requestAnimationFrame(() => {
      rT = 0; persist(); applySettings(); updateDebtPill();
      if (view === 'settings' && setDirty) return;
      // กำลังพิมพ์จำนวนในตารางขาย: ไม่วาดทับ ตัวที่พิมพ์ค้างอยู่จะหาย
      if (view === 'sell' && document.activeElement?.matches('#lines input')) return renderPicker();
      RENDER[view]();
    });
  }

  /* ---------- ส่งของที่แก้ในเครื่องขึ้นคลาวด์ (เรียกจาก save()) ---------- */
  function fail(what) {
    return e => {
      console.error(what, e);
      toast(e.code === 'permission-denied' ? `ไม่มีสิทธิ์บันทึก${what}` : `บันทึก${what}ไม่สำเร็จ: ${errText(e)}`);
      if (e.code === 'permission-denied') recheck();
    };
  }
  // ขายปกติ: ส่งทีละตัว ตัวหนึ่งพลาดตัวอื่นยังไปได้  นำเข้าทีละมาก: ส่งเป็นชุด ไม่งั้นจอค้างเพราะวาดใหม่ทุกตัว
  function sendProducts(ops) {
    const one = { set: F.setDoc, update: F.updateDoc, delete: F.deleteDoc };
    if (ops.length <= 50) return ops.forEach(([k, id, what, ...a]) => one[k](sdoc('products', id), ...a).catch(fail(what)));
    for (let i = 0; i < ops.length; i += 400) {
      const bt = F.writeBatch(db);
      ops.slice(i, i + 400).forEach(([k, id, , ...a]) => bt[k](sdoc('products', id), ...a));
      bt.commit().catch(fail('สินค้า'));
    }
  }
  function push() {
    // สินค้า: สต็อกส่งเป็น "บวก/ลบเท่าไร" สองเครื่องขายพร้อมกันยอดจะไม่ทับกัน
    const ops = []; // [คำสั่ง, รหัสสินค้า, ชื่อไว้บอกตอนพลาด, ข้อมูล, ตัวเลือก]
    for (const p of S.products) {
      const old = base.products.get(p.id);
      if (old && same(p, old)) continue;
      if (!old) {
        if (admin()) { ops.push(['set', p.id, 'สินค้า', plain(p), {}]); base.products.set(p.id, { ...p }); }
        continue;
      }
      const d = r2((+p.stock || 0) - (+old.stock || 0));
      if (same({ ...p, stock: 0 }, { ...old, stock: 0 })) {
        if (d) ops.push(['update', p.id, 'สต็อก', { stock: F.increment(d) }]);
      } else if (admin()) ops.push(['set', p.id, 'สินค้า', { ...plain(p), stock: F.increment(d) }, { merge: true }]);
      base.products.set(p.id, { ...p });
    }
    if (admin() && base.products.size !== S.products.length) {
      const seen = new Set(S.products.map(p => p.id));
      for (const id of [...base.products.keys()]) if (!seen.has(id)) { ops.push(['delete', id, 'การลบสินค้า']); base.products.delete(id); }
    }
    sendProducts(ops);

    // บิล: ของใหม่เข้ากล่องรอส่ง  ของเดิมที่แก้ (ยกเลิกบิล รับชำระหนี้) แอดมินเท่านั้น
    for (const b of S.bills) {
      const old = base.bills.get(b.id);
      if (!old) {
        if (!outbox.some(x => x.id === b.id)) {
          b.shop = SHOP; b.by = me.uid; b.staff = me.user; outbox.push(b);
          const today = dayKey(Date.now());
          mine = [...mine.filter(x => dayKey(x.time) === today), plain(b)].slice(-50);
        }
        continue;
      }
      const j = stable(b);
      if (old !== j && admin()) { F.setDoc(F.doc(db, 'shops', b.shop || SHOP, 'bills', b.id), plain(b)).catch(fail('บิล')); base.bills.set(b.id, j); }
    }

    if (!admin()) return;
    for (const k of ['shifts', 'debtPays']) {
      const ids = new Set();
      for (const x of S[k]) { ids.add(x.id); const j = stable(x); if (base[k].get(x.id) !== j) { F.setDoc(sdoc(k, x.id), plain(x)).catch(fail(k === 'shifts' ? 'กะ' : 'การรับชำระ')); base[k].set(x.id, j); } }
      for (const id of [...base[k].keys()]) if (!ids.has(id)) { F.deleteDoc(sdoc(k, id)).catch(fail('การย้อนกลับ')); base[k].delete(id); }
    }
    const js = stable(S.settings);
    if (js !== baseSettings) { F.setDoc(F.doc(db, 'shops', SHOP), { settings: plain(S.settings) }, { merge: true }).catch(fail('การตั้งค่า')); baseSettings = js; }
  }
  function save() {
    if (!me || !SHOP) return;
    try { push(); } catch (e) { console.error(e); }
    persist(); flush();
  }

  // ส่งบิลในกล่องรอส่ง ส่งถึงแล้วค่อยเอาออก (ส่งซ้ำได้ ไม่เกิดบิลซ้ำ เพราะใช้รหัสบิลเดิม)
  function flush() {
    if (!me) return;
    for (const b of outbox) {
      if (inflight.has(b.id)) continue;
      inflight.add(b.id);
      const data = plain(b), ref = F.doc(db, 'shops', b.shop, 'bills', b.id);
      base.bills.set(b.id, stable(data));
      F.setDoc(ref, data).then(() => sent(b.id)).catch(async e => {
        if (e.code === 'permission-denied') { // อาจส่งถึงไปแล้วรอบก่อน (ลูกน้องเขียนทับไม่ได้)
          try { const s = await F.getDoc(ref); if (s.exists() && s.data().by === me?.uid) return sent(b.id); } catch { /* ยังไม่มีเน็ต */ }
        }
        console.error('ส่งบิลไม่สำเร็จ', b.no, e);
        inflight.delete(b.id); netState();
        setTimeout(flush, 30000);
      });
    }
    netState();
  }
  function sent(id) {
    inflight.delete(id);
    outbox = outbox.filter(x => x.id !== id);
    if (!admin()) mergeBills(); // เครื่องลูกน้องเหลือแค่บิลค้างจ่าย
    persist(); netState();
  }
  function netState() {
    const el = $('#net'); if (!el) return;
    const n = outbox.length;
    el.textContent = n ? `รอส่ง ${n} บิล` : navigator.onLine ? 'ออนไลน์' : 'ออฟไลน์';
    el.title = n ? 'บิลเก็บไว้ในเครื่องนี้แล้ว จะส่งเองเมื่อมีเน็ต อย่าล้างข้อมูลเบราว์เซอร์' : '';
    el.classList.toggle('wait', !!n || !navigator.onLine);
  }
  addEventListener('online', () => { flush(); netState(); });
  addEventListener('offline', netState);

  /* ---------- แถบบัญชีด้านบน ---------- */
  function paintAccount() {
    $('#acct').hidden = !me;
    if (!me) return;
    const sel = $('#shopSel');
    sel.hidden = !admin();
    sel.innerHTML = Object.entries(SHOPS).map(([k, n]) => `<option value="${k}"${k === SHOP ? ' selected' : ''}>${n}</option>`).join('');
    $('#staffName').textContent = me.user; $('#branchName').textContent = SHOPS[SHOP];
    $('#acctName').textContent = admin() ? `${me.user} · แอดมิน` : `${SHOPS[SHOP]} · ${me.user}`;
  }
  $('#shopSel').onchange = e => {
    const v = e.target.value;
    if (setDirty && !confirm('การตั้งค่ายังไม่ได้บันทึก เปลี่ยนร้านแล้วจะหายไป เปลี่ยนเลยไหม?')) { e.target.value = SHOP; return; }
    openShop(v); toast('เปิดร้าน' + SHOPS[v] + 'แล้ว');
  };
  $('#logoutBtn').onclick = () => {
    const n = outbox.length;
    openDlg(`${head('ออกจากระบบ')}<p class="hint">${n ? `ยังมี ${n} บิลที่รอส่ง บิลเก็บไว้ในเครื่องนี้ จะส่งต่อเมื่อเข้าสู่ระบบด้วยบัญชีเดิมบนเครื่องนี้` : 'ออกแล้วต้องใส่ชื่อผู้ใช้และรหัสผ่านใหม่'}</p>
      <div class="foot"><button type="button" class="btn" id="outOk" data-primary>ออกจากระบบ</button></div>`, f => {
      f.querySelector('#outOk').onclick = async () => { closeDlg(); await logout(); };
      f.querySelector('#outOk').focus();
    });
  };

  // แอดมินออกจากระบบ: ลบข้อมูลร้านที่ Firebase จำไว้ในเครื่อง (มีบิล/ยอดขาย) ลูกน้องที่ใช้เครื่องต่อจะได้ไม่เห็น
  // ถ้ายังมีของรอส่ง (เน็ตหลุด) จะไม่ลบ กันของหาย ไว้ลบตอนออกครั้งหน้า
  async function logout() {
    const wasAdmin = admin();
    let synced = true;
    if (wasAdmin) synced = await withTimeout(F.waitForPendingWrites(db), 5000).then(() => true, () => false);
    await A.signOut(auth);
    if (!wasAdmin || !synced) return;
    try { await F.terminate(db); await F.clearIndexedDbPersistence(db); } catch (e) { console.warn('ล้างข้อมูลในเครื่องไม่ได้', e); }
    location.reload();
  }

  /* ---------- บัญชีผู้ใช้ (แอดมิน) ---------- */
  let ownerUid = null;
  async function renderUsers() {
    const box = $('#userList'); if (!box || !admin()) return;
    box.innerHTML = '<p class="hint">กำลังโหลด…</p>';
    try {
      if (!ownerUid) ownerUid = (await F.getDoc(F.doc(db, 'meta', 'owner'))).data()?.uid;
      const list = rows(await F.getDocs(F.collection(db, 'users'))).sort((a, b) => a.role.localeCompare(b.role) || a.user.localeCompare(b.user));
      box.innerHTML = list.map(u => {
        const self = u.id === me.uid, owner = u.id === ownerUid;
        return `<div class="user-row" data-uid="${u.id}">
          <div><b>${esc(u.user)}</b>${self ? ' <span class="tag">คุณ</span>' : ''}${owner ? ' <span class="tag">เจ้าของ</span>' : ''}<br>
          <span class="hint">${u.role === 'admin' ? 'แอดมิน · เห็นทุกอย่างทั้งสองร้าน' : 'ลูกน้อง · ขายอย่างเดียว'}</span></div>
          ${u.role === 'staff' ? `<label class="sr-only" for="us-${u.id}">ร้านของ ${esc(u.user)}</label><select id="us-${u.id}" data-shop>${Object.entries(SHOPS).map(([k, n]) => `<option value="${k}"${k === u.shop ? ' selected' : ''}>${n}</option>`).join('')}</select>` : '<span></span>'}
          ${self || owner ? '<span></span>' : `<button type="button" class="btn sm ghost danger-t" data-del>ลบสิทธิ์</button>`}
        </div>`;
      }).join('');
    } catch (e) { box.innerHTML = `<p class="err">โหลดรายชื่อไม่ได้: ${esc(errText(e))}</p>`; }
  }
  $('#userList').addEventListener('change', async e => {
    const s = e.target.closest('[data-shop]'); if (!s) return;
    const uid = s.closest('[data-uid]').dataset.uid;
    try { await F.updateDoc(F.doc(db, 'users', uid), { shop: s.value }); toast('ย้ายไปร้าน' + SHOPS[s.value] + 'แล้ว (มีผลตอนเปิดหน้าใหม่)'); }
    catch (err) { toast(errText(err)); renderUsers(); }
  });
  $('#userList').addEventListener('click', e => {
    const b = e.target.closest('[data-del]'); if (!b) return;
    const row = b.closest('[data-uid]'), name = row.querySelector('b').textContent;
    openDlg(`${head('ลบสิทธิ์ ' + esc(name))}<p class="hint">บัญชีนี้จะเข้าใช้งานไม่ได้ทันที (ถ้าเปิดค้างอยู่จะเด้งออก) ชื่อผู้ใช้นี้จะใช้ซ้ำไม่ได้ ถ้าจะให้กลับมาใช้ ให้สร้างบัญชีชื่อใหม่</p>
      <div class="foot"><button type="button" class="btn danger" id="udOk" data-primary>ลบสิทธิ์</button></div>`, f => {
      f.querySelector('#udOk').onclick = async () => {
        try { await F.deleteDoc(F.doc(db, 'users', row.dataset.uid)); closeDlg(); toast('ลบสิทธิ์ ' + name + ' แล้ว'); renderUsers(); }
        catch (err) { closeDlg(); toast(errText(err)); }
      };
    });
  });
  $('#userForm').onsubmit = async e => {
    e.preventDefault();
    const f = e.target, u = checkUser(f.user); if (!u) return;
    const p = f.pass.value, role = f.role.value, shop = f.shop.value;
    if (p.length < 6) return fieldErr(f.pass, 'รหัสผ่านต้องยาวอย่างน้อย 6 ตัว');
    const btn = f.querySelector('button'); btn.disabled = true;
    // สร้างบัญชีด้วยแอปตัวที่สอง แอดมินจะได้ไม่ถูก login ทับ
    const tmp = M.initializeApp(window.FIREBASE_CONFIG, 'add-' + Date.now());
    try {
      const a2 = A.initializeAuth(tmp, { persistence: A.inMemoryPersistence });
      if (EMU) A.connectAuthEmulator(a2, 'http://127.0.0.1:9099', { disableWarnings: true });
      const c = await A.createUserWithEmailAndPassword(a2, email(u), p);
      await A.signOut(a2);
      await F.setDoc(F.doc(db, 'users', c.user.uid), role === 'admin' ? { role, user: u, name: u } : { role, shop, user: u, name: u });
      f.reset(); f.role.onchange();
      toast(`สร้างบัญชี ${u} แล้ว (${role === 'admin' ? 'แอดมิน' : 'ลูกน้อง ร้าน' + SHOPS[shop]})`);
      renderUsers();
    } catch (err) { fieldErr(err.code === 'auth/weak-password' ? f.pass : f.user, errText(err)); }
    finally { btn.disabled = false; M.deleteApp(tmp).catch(() => {}); }
  };
  $('#userForm').role.onchange = () => { $('#userForm').shop.closest('label').hidden = $('#userForm').role.value === 'admin'; };

  /* ---------- สำรอง / นำเข้า ---------- */
  async function exportData() {
    const get = async k => rows(await F.getDocs(scol(SHOP, k)));
    const [products, bills, shifts, debtPays] = await Promise.all(['products', 'bills', 'shifts', 'debtPays'].map(get));
    return { shopId: SHOP, settings: S.settings, products, bills: bills.sort((a, b) => a.time - b.time), shifts, debtPays, seq: S.seq, held: [], cart: { items: [], disc: null } };
  }
  async function importData(d) {
    const ops = [];
    for (const p of d.products || []) if (p?.id) ops.push([sdoc('products', String(p.id)), p]);
    for (const b of d.bills || []) if (b?.id) ops.push([sdoc('bills', String(b.id)), { ...b, shop: SHOP, by: b.by || me.uid, void: b.void ?? null }]);
    for (const k of ['shifts', 'debtPays']) for (const x of d[k] || []) if (x?.id) ops.push([sdoc(k, String(x.id)), x]);
    if (d.settings) { const { shop: _s, pinHash: _p, ...st } = d.settings; ops.push([F.doc(db, 'shops', SHOP), { settings: { ...S.settings, ...st } }, true]); }
    for (let i = 0; i < ops.length; i += 400) {
      const bt = F.writeBatch(db);
      ops.slice(i, i + 400).forEach(([r, v, merge]) => bt.set(r, plain(v), merge ? { merge: true } : {}));
      await bt.commit();
    }
    return { products: (d.products || []).length, bills: (d.bills || []).length };
  }

  // บิลล่าสุดวันนี้: แอดมินเห็นทั้งร้าน ลูกน้องเห็นแค่บิลที่ขายจากเครื่องตัวเอง
  function recent() {
    const today = dayKey(Date.now());
    const list = admin() ? S.bills : mine;
    return list.filter(b => dayKey(b.time) === today).sort((a, b) => b.time - a.time).slice(0, 30);
  }

  // บิลทั้งเดือนของทั้งสองร้าน (อ่านครั้งเดียว ไม่ฟังต่อเนื่อง) เก็บไว้ในหน่วยความจำ กดโหลดใหม่ได้
  const monthCache = new Map();
  async function month(ym, fresh = false) {
    if (!admin()) return null;
    if (!fresh && monthCache.has(ym)) return monthCache.get(ym);
    const [y, m] = ym.split('-').map(Number);
    const t0 = new Date(y, m - 1, 1).getTime(), t1 = new Date(y, m, 1).getTime();
    const out = {};
    await Promise.all(Object.keys(SHOPS).map(async sh => {
      out[sh] = rows(await F.getDocs(F.query(scol(sh, 'bills'), F.where('time', '>=', t0), F.where('time', '<', t1))));
    }));
    for (const b of outbox) if (b.time >= t0 && b.time < t1 && out[b.shop] && !out[b.shop].some(x => x.id === b.id)) out[b.shop].push(b); // ยังไม่ได้ส่ง
    monthCache.set(ym, out);
    return out;
  }

  /* ---------- หน้าบิล/รายงาน (bills.js): บิลตามช่วงวันของร้านไหนก็ได้ ----------
     ร้านที่เปิดอยู่ ตั้งแต่เมื่อวาน: ใช้ S.bills ที่ฟังอยู่แล้ว (ไม่อ่านซ้ำ)  นอกนั้นอ่านครั้งเดียวตอนกดแสดง */
  const DAYS = (day, n) => { const d = new Date(day + 'T00:00'); d.setDate(d.getDate() + n); return d.getTime(); };
  const shopSet = new Map(); // ตั้งค่าของอีกร้าน ไว้พิมพ์หัวใบเสร็จให้ถูกร้าน
  async function range(shop, from, to) {
    if (!admin()) return { live: false, list: [], stale: false };
    const t0 = startOf(from), t1 = DAYS(to, 1);
    if (shop === SHOP && billSrc.get('recent') && t0 >= startOf(dayKey(Date.now() - DAY))) return { live: true, list: [], stale: !navigator.onLine };
    if (shop !== SHOP && !shopSet.has(shop)) {
      const d = await F.getDoc(F.doc(db, 'shops', shop)).catch(() => null);
      shopSet.set(shop, { ...blankData().settings, shop: 'Shopfin ' + SHOPS[shop], ...d?.data()?.settings });
    }
    const snap = await F.getDocs(F.query(scol(shop, 'bills'), F.where('time', '>=', t0), F.where('time', '<', t1)));
    const list = rows(snap);
    for (const b of outbox) if (b.shop === shop && b.time >= t0 && b.time < t1 && !list.some(x => x.id === b.id)) list.push(b);
    return { live: false, list, stale: snap.metadata.fromCache };
  }
  // ชื่อพนักงานของบิลเก่าที่มีแต่รหัสบัญชี
  let names = null;
  async function staffNames() {
    if (!names && admin()) try { names = new Map(rows(await F.getDocs(F.collection(db, 'users'))).map(u => [u.id, u.user])); } catch { /* ไม่มีเน็ต: แสดงขีดแทน */ }
    return names;
  }
  // แก้บิลที่ไม่ได้อยู่ใน S.bills (วันเก่า หรืออีกร้าน)
  const putBill = b => F.setDoc(F.doc(db, 'shops', b.shop || SHOP, 'bills', b.id), plain(b)).catch(fail('บิล'));
  const bumpStock = (shop, pid, n) => F.updateDoc(F.doc(db, 'shops', shop, 'products', pid), { stock: F.increment(n) })
    .catch(e => { if (e.code !== 'not-found') fail('สต็อก')(e); }); // สินค้าถูกลบไปแล้ว: ไม่ต้องคืนสต็อก

  // รหัสเครื่อง 2 ตัว (สุ่มครั้งแรกแล้วจำไว้) ใส่ในเลขบิล
  // login เครื่องใหม่หรือล้างข้อมูลเบราว์เซอร์ ลำดับบิลจะเริ่ม 0001 ใหม่ แต่ได้รหัสเครื่องใหม่ เลขบิลจึงไม่ซ้ำของเดิม
  function deviceTag() {
    let t = localStorage.getItem('shopfin-device');
    if (!/^[A-Z0-9]{2}$/.test(t || '')) {
      const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ไม่มี I O 0 1 กันอ่านสับสน
      const r = crypto.getRandomValues(new Uint8Array(2));
      t = A[r[0] % A.length] + A[r[1] % A.length];
      try { localStorage.setItem('shopfin-device', t); } catch { /* เต็ม */ }
    }
    return t;
  }

  window.CLOUD = { save, get debtErr() { return debtErr; }, get ready() { return prodReady; }, range, staffNames, putBill, bumpStock, nameOf: uid => names?.get(uid), settingsOf: sh => sh && sh !== SHOP ? shopSet.get(sh) : null, get user() { return me?.user || ''; }, recent, month, needDay, totals, renderUsers, exportData, importData, shops: SHOPS, get shopName() { return SHOPS[SHOP] || ''; }, get tag() { return me ? me.uid.slice(0, 2).toUpperCase() + deviceTag() : ''; } };
  init();
})();
