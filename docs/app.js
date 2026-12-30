const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => 'KSh ' + Number(n).toLocaleString('en-KE', {maximumFractionDigits: 2});
const pad = n => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; };
const stamp = () => { const d = new Date(); return {day: today(), time: `${pad(d.getHours())}:${pad(d.getMinutes())}`}; };
const newToken = () => Date.now() + '-' + Math.random().toString(36).slice(2);
let items = [], cart = {}, token = newToken(), busy = false;
const counts = {};

async function load() {
  items = await api('items');
  const low = items.filter(i => i.stock <= i.low);
  $('#alert').hidden = !low.length;
  $('#alert').textContent = 'Running low: ' + low.map(i => `${i.name} (${i.stock})`).join(', ');
  $('#badge').hidden = !low.length;
  $('#badge').textContent = low.length;
  drawCart(); drawStock(); drawFind(); drawPick();
  await loadDebts();
}

/* ---- selling ---- */
function add(id) {
  const it = items.find(i => i.id === id);
  if ((cart[id] || 0) >= it.stock) { alert(`Only ${it.stock} of ${it.name} in stock`); return false; }
  cart[id] = (cart[id] || 0) + 1;
  drawCart(); return true;
}
function cartTotal() {
  return Object.entries(cart).reduce((t, [id, q]) => t + Math.round((items.find(i => i.id == id)?.price || 0) * 100) * q, 0) / 100;
}
function drawCart() {
  for (const id in cart) if (!items.some(i => i.id == id)) delete cart[id];
  $('#cart').innerHTML = Object.entries(cart).map(([id, q]) => {
    const i = items.find(x => x.id == id);
    return `<div class="row"><div>${esc(i.name)}<small>${money(i.price)} each</small></div>
      <button data-less="${id}">−</button><input type="number" inputmode="numeric" min="0" value="${q}" data-qty="${id}"><button data-more="${id}">+</button></div>`;
  }).join('') || '<p>Nothing yet. Scan a sticker or search.</p>';
  $('#total').textContent = money(cartTotal());
  drawChange();
}
function drawChange() {
  const paid = $('#paid').value, diff = Math.round((paid - cartTotal()) * 100) / 100;
  $('#change').textContent = paid === '' ? '' : diff >= 0 ? 'Change: ' + money(diff) : 'Still owing: ' + money(-diff);
}
function drawFind() {
  const q = $('#find').value.trim().toLowerCase();
  $('#results').innerHTML = !q ? '' : items.filter(i => (i.name + ' ' + i.code).toLowerCase().includes(q)).slice(0, 8).map(i =>
    `<div class="row"><div>${esc(i.name)}<small>${money(i.price)} · ${i.stock} left</small></div><button data-add="${i.id}">Add</button></div>`).join('') || '<p>No item found.</p>';
}
async function checkout(method) {
  if (busy || !Object.keys(cart).length) return;
  if (method === 'Cash' && $('#paid').value !== '' && Number($('#paid').value) < cartTotal()) return alert('Cash received is less than the total');
  if (!confirm(`Record ${money(cartTotal())} paid by ${method}?`)) return;
  busy = true;
  try {
    const r = await api('sell', {token, method, lines: Object.entries(cart).map(([id, qty]) => ({id: +id, qty})), ...stamp()});
    cart = {}; token = newToken(); $('#paid').value = '';
    await load();
    alert(`Sale saved: ${money(r.total)}` + (r.low.length ? `\n\nRESTOCK SOON\n${r.low.join('\n')}` : ''));
  } finally { busy = false; }
}

/* ---- camera scanning ---- */
let stream, last = '', lastAt = 0, torch = false;
const canvas = document.createElement('canvas');
async function startScan() {
  stopScan();
  try {
    stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: 'environment', width: {ideal: 1920}, height: {ideal: 1080}}});
  } catch (e) { return alert('Could not open the camera. Allow camera access for this page in Chrome.'); }
  $('#video').srcObject = stream; await $('#video').play();
  $('#camera').hidden = false; $('#scanMsg').textContent = 'Hold the sticker in the middle, about a hand width away';
  const track = stream.getVideoTracks()[0], can = track.getCapabilities?.() || {};
  if (can.focusMode?.includes('continuous')) track.applyConstraints({advanced: [{focusMode: 'continuous'}]}).catch(() => {});
  if (can.zoom) track.applyConstraints({advanced: [{zoom: Math.min(can.zoom.max, 2)}]}).catch(() => {});
  $('#torchBtn').hidden = !can.torch; torch = false;
  tick(stream);
}
function stopScan() { stream?.getTracks().forEach(t => t.stop()); stream = null; $('#camera').hidden = true; }
function tick(mine) {
  if (stream !== mine) return;
  const v = $('#video');
  if (v.videoWidth) {
    const side = Math.min(v.videoWidth, v.videoHeight) * 0.6, out = Math.min(720, Math.round(side));
    canvas.width = canvas.height = out;
    const g = canvas.getContext('2d', {willReadFrequently: true});
    g.drawImage(v, (v.videoWidth - side) / 2, (v.videoHeight - side) / 2, side, side, 0, 0, out, out);
    const hit = jsQR(g.getImageData(0, 0, out, out).data, out, out);
    if (hit) scanned(hit.data);
  }
  setTimeout(() => tick(mine), 120);
}
function scanned(code) {
  const now = Date.now(), same = code === last && now - lastAt < 2000;
  last = code; lastAt = now;
  if (same) return;  // sticker still in view: count it once
  const it = items.find(i => i.code === code);
  if (!it) { $('#scanMsg').textContent = 'Unknown sticker'; return; }
  if (add(it.id)) { $('#scanMsg').textContent = `Added ${it.name} (now ${cart[it.id]})`; navigator.vibrate?.(80); }
}

/* ---- stock ---- */
function drawStock() {
  const q = $('#stockFind').value.toLowerCase();
  $('#stockList').innerHTML = items.filter(i => i.name.toLowerCase().includes(q)).map(i =>
    `<div class="row ${i.stock <= i.low ? 'low' : ''}"><div>${esc(i.name)}<small>${i.stock} in stock · alert at ${i.low}<br>buy ${money(i.cost)} · sell ${money(i.price)}</small></div>
     <button data-restock="${i.id}">Restock</button><button data-edit="${i.id}">Edit</button></div>`).join('') || '<p>No items yet.</p>';
}
const field = (label, name, value, type = 'number') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${type === 'number' ? 'min="0" step="any" inputmode="decimal"' : ''}></label>`;
function dialog(html, onSave) {
  $('#form').innerHTML = html + '<div class="two"><button type="button" id="cancel">Cancel</button><button class="pay">Save</button></div>';
  $('#cancel').onclick = () => $('#dlg').close();
  $('#form').onsubmit = async e => {
    e.preventDefault();
    await onSave(Object.fromEntries(new FormData($('#form'))));
    $('#dlg').close(); load();
  };
  $('#dlg').showModal();
}
function editItem(it) {
  dialog(`<h2>${it ? 'Edit item' : 'New item'}</h2>` + field('Name', 'name', it?.name ?? '', 'text') +
    field('Buying price (each)', 'cost', it?.cost ?? '') + field('Selling price (each)', 'price', it?.price ?? '') +
    field('Quantity in stock', 'stock', it?.stock ?? '') + field('Alert me when stock reaches', 'low', it?.low ?? 5) +
    (it ? '<button type="button" id="del">Remove item</button>' : ''),
    d => {
      for (const k of ['cost', 'price', 'stock']) if (d[k] === '') { alert('Fill in every box'); throw 0; }
      return api('item', {...d, id: it?.id, ...stamp()});
    });
  if (it) $('#del').onclick = async () => {
    if (!confirm(`Remove ${it.name}? Past sales are kept.`)) return;
    await api('delete', {id: it.id}); $('#dlg').close(); load();
  };
}
function restockItem(it) {
  dialog(`<h2>Restock ${esc(it.name)}</h2><p>${it.stock} in stock now</p>` + field('Quantity received', 'qty', '') +
    field('Buying price each', 'cost', it.cost), d => api('restock', {...d, id: it.id, ...stamp()}));
}

/* ---- credit ---- */
let debts = [];
const methodBox = (label, name) => `<label>${label}<select name="${name}"><option>Cash</option><option>M-Pesa</option></select></label>`;
async function loadDebts() {
  debts = await api('debts');
  const due = debts.filter(d => d.owing > 0 && d.due <= today());
  $('#dueAlert').hidden = $('#debtBadge').hidden = !due.length;
  $('#debtBadge').textContent = due.length;
  $('#dueAlert').textContent = 'Payment due: ' + due.map(d => `${d.customer} (${money(d.owing)})`).join(', ');
  drawDebts();
}
function drawDebts() {
  const q = $('#debtFind').value.toLowerCase(), now = today();
  const shown = debts.filter(d => (d.customer + ' ' + d.phone).toLowerCase().includes(q));
  const open = shown.filter(d => d.owing > 0);
  const row = d => `<div class="row debt ${d.owing > 0 && d.due <= now ? 'low' : ''}"><div><b>${esc(d.customer)}</b>${d.phone ? ` · <a href="tel:${esc(d.phone)}">${esc(d.phone)}</a>` : ''}
    <small>${esc(d.what)}<br>Taken ${d.day} · total ${money(d.total)} · paid ${money(d.paid)}<br>${d.owing > 0 ? `Due ${d.due}${d.due < now ? ' · OVERDUE' : d.due === now ? ' · DUE TODAY' : ''}` : 'Fully paid'}</small></div>
    ${d.owing > 0 ? `<div class="acts"><b>${money(d.owing)}</b><button data-pay="${d.id}">Pay</button><button data-due="${d.id}">Due date</button></div>` : ''}</div>`;
  $('#debtList').innerHTML = `<div class="total"><span>Owed to you</span><b>${money(open.reduce((t, d) => t + Math.round(d.owing * 100), 0) / 100)}</b></div>` +
    (open.map(row).join('') || '<p>Nobody owes you anything.</p>') +
    '<h2>Fully paid</h2>' + shown.filter(d => d.owing <= 0).reverse().slice(0, 30).map(row).join('');
}
function giveCredit() {
  if (!Object.keys(cart).length) return alert('The cart is empty');
  const names = [...new Map(debts.map(d => [d.customer, d.phone]))];
  dialog(`<h2>Credit: ${money(cartTotal())}</h2>
    <label>Customer name<input name="customer" list="people" autocomplete="off" required></label>
    <datalist id="people">${names.map(n => `<option value="${esc(n[0])}">`).join('')}</datalist>
    <label>Phone number<input name="phone" type="tel"></label>
    <label>Due date<input name="due" type="date" min="${today()}" required></label>` +
    field('Amount paid now (optional)', 'deposit', '') + methodBox('Paid now by', 'depositMethod'),
    async d => {
      const r = await api('sell', {...d, token, method: 'Credit', lines: Object.entries(cart).map(([id, qty]) => ({id: +id, qty})), ...stamp()});
      cart = {}; token = newToken(); $('#paid').value = '';
      alert(`Credit saved for ${d.customer}` + (r.low.length ? `\n\nRESTOCK SOON\n${r.low.join('\n')}` : ''));
    });
  const who = $('#form [name=customer]');
  who.oninput = () => { const hit = names.find(n => n[0] === who.value); if (hit) $('#form [name=phone]').value = hit[1]; };
}
function payDebt(d) {
  const t = newToken();
  dialog(`<h2>${esc(d.customer)} owes ${money(d.owing)}</h2>` + field('Amount paid', 'amount', d.owing) + methodBox('Paid by', 'method'),
    v => api('pay', {...v, id: d.id, token: t, ...stamp()}));
}
function changeDue(d) {
  dialog(`<h2>Due date for ${esc(d.customer)}</h2><label>Due date<input name="due" type="date" value="${d.due}" required></label>`,
    v => api('due', {...v, id: d.id}));
}

/* ---- income ---- */
async function drawReport() {
  const day = $('#day').value || today(), r = await api('report?day=' + day);
  const card = (l, v) => `<div>${l}<b>${money(v)}</b></div>`;
  $('#report').innerHTML = `<div class="cards">${card('Sales', r.income)}${card('Gross profit', r.profit)}${card('Cash received', r.methods.Cash)}${card('M-Pesa received', r.methods['M-Pesa'])}${card('Sold on credit', r.credit)}${card('Money received', Math.round((r.methods.Cash + r.methods['M-Pesa']) * 100) / 100)}</div>
    ${r.payments.length ? '<h2>Debt payments</h2>' : ''}${r.payments.map(p => `<div class="row"><div>${esc(p.customer)}<small>${p.time} · ${p.method}</small></div><b>${money(p.amount)}</b><button data-unpay="${p.id}">Undo</button></div>`).join('')}
    <h2>Items sold</h2>` + (r.sold.map(s => `<div class="row"><div>${esc(s.name)}<small>${s.qty} sold · profit ${money(s.profit)}</small></div><b>${money(s.income)}</b></div>`).join('') || '<p>No sales on this day.</p>') +
    '<h2>Each sale</h2>' + r.sales.map(s => `<div class="row"><div class="${s.voided ? 'void' : ''}">${s.time} · ${s.method}${s.customer ? ' (' + esc(s.customer) + ')' : ''} · ${money(s.total)}<small>${esc(s.what)}</small></div>${s.voided ? 'Cancelled' : `<button data-void="${s.id}">Cancel</button>`}</div>`).join('') +
    '<h2>Last 30 days with sales</h2>' + r.history.map(h => `<div class="row"><div>${h.day}<small>profit ${money(h.profit)}</small></div><b>${money(h.income)}</b></div>`).join('');
}

/* ---- stickers ---- */
function drawPick() {
  $('#pick').innerHTML = items.map(i => `<div class="row"><div>${esc(i.name)}<small>${i.code}</small></div><input type="number" min="0" max="500" inputmode="numeric" value="${counts[i.id] || 0}" data-count="${i.id}"></div>`).join('');
  drawSheet();
}
function drawSheet() {
  $('#sheet').innerHTML = items.map(i => {
    const n = counts[i.id] || 0;
    if (!n) return '';
    const q = qrcode(1, 'M'); q.addData(i.code, 'Alphanumeric'); q.make();
    const one = `<div class="sticker">${q.createSvgTag({cellSize: 4, margin: 8, scalable: true})}</div>`;
    return `<div class="group"><h3>${esc(i.name)} · ${money(i.price)}</h3><div class="grid">${one.repeat(n)}</div></div>`;
  }).join('');
}

/* ---- wiring ---- */
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset, find = id => items.find(i => i.id == id);
  if (d.tab) {
    stopScan();
    document.querySelectorAll('section').forEach(s => s.hidden = s.id !== d.tab);
    document.querySelectorAll('nav button').forEach(n => n.classList.toggle('on', n === b));
    if (d.tab === 'reports') { $('#day').value = today(); drawReport(); }
  }
  if (d.add) { add(+d.add); $('#find').value = ''; drawFind(); }
  if (d.more) add(+d.more);
  if (d.less) { if (--cart[d.less] <= 0) delete cart[d.less]; drawCart(); }
  if (d.m) checkout(d.m);
  if (d.pay) payDebt(debts.find(x => x.id == d.pay));
  if (d.due) changeDue(debts.find(x => x.id == d.due));
  if (d.unpay && confirm('Remove this payment? The customer will owe it again.')) { await api('unpay', {id: +d.unpay}); await load(); drawReport(); }
  if (d.edit) editItem(find(d.edit));
  if (d.restock) restockItem(find(d.restock));
  if (d.void && confirm('Cancel this sale and return the items to stock? Return any money the customer paid for it.')) { await api('void', {id: +d.void, ...stamp()}); await load(); drawReport(); }
});
document.addEventListener('change', e => {
  const d = e.target.dataset;
  if (d.qty) {
    const it = items.find(i => i.id == d.qty), n = Math.max(0, Math.floor(+e.target.value || 0));
    if (n > it.stock) alert(`Only ${it.stock} of ${it.name} in stock`);
    cart[d.qty] = Math.min(n, it.stock);
    if (!cart[d.qty]) delete cart[d.qty];
    drawCart();
  }
  if (d.count) { counts[d.count] = Math.min(500, Math.max(0, Math.floor(+e.target.value || 0))); drawSheet(); }
});
$('#scanBtn').onclick = startScan;
$('#stopBtn').onclick = stopScan;
document.addEventListener('visibilitychange', () => { if (document.hidden) stopScan(); });
$('#find').oninput = drawFind;
$('#paid').oninput = drawChange;
$('#stockFind').oninput = drawStock;
$('#debtFind').oninput = drawDebts;
$('#creditBtn').onclick = giveCredit;
document.addEventListener('visibilitychange', () => { if (!document.hidden) loadDebts(); });
$('#addBtn').onclick = () => editItem();
$('#day').onchange = drawReport;
$('#torchBtn').onclick = () => { torch = !torch; stream?.getVideoTracks()[0].applyConstraints({advanced: [{torch}]}).catch(() => {}); };
$('#allOne').onclick = () => { items.forEach(i => counts[i.id] = 1); drawPick(); };
$('#allStock').onclick = () => { items.forEach(i => counts[i.id] = Math.min(500, i.stock)); drawPick(); };
$('#printBtn').onclick = () => $('#sheet').children.length ? window.print() : alert('Choose how many stickers first');
$('#bulkBtn').onclick = async () => { const r = await api('bulk', {text: $('#bulk').value, ...stamp()}); $('#bulk').value = ''; await load(); alert(`${r.added} items added`); };
$('#backupBtn').onclick = async () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(await api('backup'))], {type: 'application/json'}));
  a.download = `duka-backup-${today()}.json`; a.click();
  try { localStorage.setItem('duka-backupDay', today()); } catch {}
  showBackup();
};
$('#restore').onchange = async e => {
  const f = e.target.files[0];
  if (f && confirm('Replace ALL current data with this backup?')) {
    let data; try { data = JSON.parse(await f.text()); } catch { return alert('That file cannot be read'); }
    await api('restore', {data}); cart = {}; await load(); alert('Restored');
  }
  e.target.value = '';
};
let shop = 'Duka POS';
try { shop = localStorage.getItem('duka-shop') || shop; } catch {}
$('#shopname').textContent = $('#nameInput').value = shop;
$('#nameInput').oninput = e => { $('#shopname').textContent = e.target.value || 'Duka POS'; try { localStorage.setItem('duka-shop', e.target.value); } catch {} };
$('#today').textContent = new Date().toDateString();
load();

function showBackup() {
  let d; try { d = localStorage.getItem('duka-backupDay'); } catch {}
  $('#lastBackup').textContent = d ? 'Last backup: ' + d : 'No backup downloaded yet.';
}
showBackup();
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
