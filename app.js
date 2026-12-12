const $ = id => document.getElementById(id);
const ROW = /^\s*(\d+)\s+(\d{4}-\d{2}-\d{2})\s+(\d{2}:\d{2}:\d{2})\s+(\d+)\s+(\S+)\s+(.*?)\s*(-?[\d,]+(?:\.\d+)?)\s*$/;
const DATE = /\d{4}-\d{2}-\d{2}/;
const money = n => n.toLocaleString('en-US', { maximumFractionDigits: 2 });

function setStatus(cls, text) { const s = $('status'); s.className = 'status ' + cls; s.textContent = text; }
function el(tag, text, cls) { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; }

async function readLines(data) {
  const task = pdfjsLib.getDocument({ data, isEvalSupported: false });
  const pdf = await task.promise, lines = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    setStatus('busy', `กำลังอ่านหน้า ${n}/${pdf.numPages}`);
    const page = await pdf.getPage(n);
    const view = page.getViewport({ scale: 1 });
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

function parse(lines) {
  const bills = [], failed = [];
  for (const line of lines) {
    const m = line.match(ROW);
    if (m) bills.push({ seq: +m[1], datetime: `${m[2]} ${m[3]}`, no: m[4], invoice: m[5], total: Number(m[7].replace(/,/g, '')) });
    else if (DATE.test(line) && /\d{2}:\d{2}/.test(line)) failed.push(line);
  }
  return { bills, failed };
}

function findDuplicates(bills) {
  const groups = new Map();
  for (const b of bills) {
    const key = `${b.datetime}|${b.total}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }
  return [...groups.values()].filter(g => g.length > 1);
}

function resetResults(emptyText) {
  $('out').replaceChildren(el('div', emptyText, 'empty'));
  $('warn').replaceChildren(); $('warn').hidden = true;
  $('tBills').textContent = $('tGroups').textContent = $('tExtra').textContent = '–';
}

let run = 0;
async function handle(file) {
  if (!file) return;
  const id = ++run;
  $('fname').textContent = file.name;
  resetResults('กำลังตรวจ…');
  setStatus('busy', 'กำลังอ่านไฟล์');
  try {
    const { lines, pages } = await readLines(new Uint8Array(await file.arrayBuffer()));
    if (id !== run) return;
    const { bills, failed } = parse(lines);
    if (!bills.length) {
      resetResults('อ่านไม่พบรายการบิล');
      setStatus('bad', 'อ่านไม่พบรายการบิล ตรวจว่าเป็น PDF รายงานยอดขายรายวันต้นฉบับ (ไม่ใช่รูปถ่ายหรือสแกน)');
      return;
    }
    const seen = new Set(bills.map(b => b.seq)), missing = [];
    const max = bills.reduce((m, b) => Math.max(m, b.seq), 0);
    for (let i = 1; i <= max && missing.length < 20; i++) if (!seen.has(i)) missing.push(i);
    const warn = $('warn');
    if (missing.length) warn.append(el('p', `ลำดับ # ที่อ่านไม่ได้: ${missing.join(', ')}`));
    if (failed.length) { warn.append(el('p', `มี ${failed.length} บรรทัดที่อ่านไม่ได้ ให้ตรวจเอง:`)); failed.slice(0, 10).forEach(f => warn.append(el('p', f))); }
    warn.hidden = !warn.childNodes.length;

    const dups = findDuplicates(bills);
    const incomplete = missing.length || failed.length;
    const extra = dups.reduce((s, g) => s + (g.length - 1) * g[0].total, 0);
    $('tBills').textContent = bills.length;
    $('tGroups').textContent = dups.length;
    $('tExtra').textContent = money(extra);
    setStatus(dups.length || incomplete ? 'bad' : 'ok',
      `อ่านจาก ${pages} หน้า: ` + (dups.length ? `พบบิลเบิ้ล ${dups.length} ชุด` : incomplete ? 'ไม่พบบิลเบิ้ลในรายการที่อ่านได้ (อ่านไม่ครบ)' : 'ไม่พบบิลเบิ้ล'));

    const out = $('out'); out.replaceChildren();
    if (!dups.length) out.append(el('div', 'ไม่มีบิลที่เวลาและยอดตรงกัน', 'empty'));
    dups.forEach(g => {
      const card = el('article', undefined, 'group'), head = el('header');
      head.append(el('h3', `${g[0].datetime}  ยอด ${money(g[0].total)} บาท`), el('span', `${g.length} บิล`, 'badge'),
        el('span', `เกิน ${money((g.length - 1) * g[0].total)} บาท`, 'extra'));
      const table = el('table'), thead = el('tr');
      ['#', 'เลขบิล', 'Invoice', 'ยอดบิล'].forEach(h => thead.append(el('th', h)));
      table.append(thead);
      g.forEach(b => { const tr = el('tr'); [b.seq, b.no, b.invoice, money(b.total)].forEach(v => tr.append(el('td', v))); table.append(tr); });
      const wrap = el('div', undefined, 'tbl'); wrap.append(table);
      card.append(head, wrap); out.append(card);
    });
  } catch (e) {
    if (id !== run) return;
    resetResults('เปิดไฟล์ไม่ได้');
    setStatus('bad', 'เปิดไฟล์ไม่ได้: ' + e.message);
  }
}
$('file').addEventListener('change', e => { handle(e.target.files[0]); e.target.value = ''; });
const drop = $('drop');
['dragenter', 'dragover'].forEach(t => addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(t => addEventListener(t, e => { e.preventDefault(); drop.classList.remove('over'); }));
addEventListener('drop', e => handle(e.dataTransfer.files[0]));
