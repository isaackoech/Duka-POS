/* All data lives on this phone in IndexedDB. Money is stored in cents. */
const TABLES = ['items', 'sales', 'lines', 'stocklog', 'payments'];
const empty = () => ({items: [], sales: [], lines: [], stocklog: [], payments: []});
class Bad extends Error {}
const opened = new Promise((ok, no) => {
  const r = indexedDB.open('duka-pos', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('data');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
// Read, change and save in one transaction: if anything fails, nothing is saved.
async function run(mode, fn) {
  const db = await opened;
  return new Promise((ok, no) => {
    const t = db.transaction('data', mode), s = t.objectStore('data'), g = s.get('all');
    let out, err;
    g.onsuccess = () => {
      try {
        const data = {...empty(), ...g.result};
        out = fn(data);
        if (mode === 'readwrite') s.put(data, 'all');
      } catch (e) { err = e; t.abort(); }
    };
    t.oncomplete = () => ok(out);
    t.onabort = t.onerror = () => no(err || t.error || new Error('Could not save'));
  });
}
const whole = (v, label, min = 0) => {
  const n = Number(v);
  if (v === '' || v == null || !Number.isInteger(n) || n < min || n > 1e9) throw new Bad(`${label} must be a whole number, ${min} or more`);
  return n;
};
const cents = (v, label) => {
  const n = Math.round(Number(v) * 100);
  if (v === '' || v == null || !Number.isFinite(n) || n < 0 || n > 1e11) throw new Bad(`${label} must be a number, 0 or more`);
  return n;
};
const nextId = rows => rows.reduce((m, r) => Math.max(m, r.id), 0) + 1;
const live = (db, id) => db.items.find(i => i.id === id && i.active);
const log = (db, d, item_id, change, note) => db.stocklog.push({day: d.day, time: d.time, item_id, change, note});

function saveItem(db, d) {
  const name = String(d.name ?? '').trim().slice(0, 80);
  if (!name) throw new Bad('Item name is required');
  const v = {name, cost: cents(d.cost, 'Buying price'), price: cents(d.price, 'Selling price'),
             stock: whole(d.stock, 'Stock'), low: whole(d.low, 'Alert level')};
  if (db.items.some(i => i.active && i.name.toLowerCase() === name.toLowerCase() && i.id !== d.id))
    throw new Bad(`An item called '${name}' already exists`);
  if (d.id) {
    const it = live(db, d.id);
    if (!it) throw new Bad('Item not found');
    if (v.stock !== it.stock) log(db, d, it.id, v.stock - it.stock, 'correction');
    Object.assign(it, v);
  } else {
    const id = nextId(db.items);
    db.items.push({id, ...v, active: 1});
    log(db, d, id, v.stock, 'new item');
  }
}
const paidOn = (db, id) => db.payments.filter(p => p.sale_id === id && !p.voided).reduce((t, p) => t + p.amount, 0);
const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
function addPayment(db, d, sale_id, amount, method) {
  if (!['Cash', 'M-Pesa'].includes(method)) throw new Bad('Choose Cash or M-Pesa');
  db.payments.push({id: nextId(db.payments), sale_id, day: d.day, time: d.time, method, amount, token: d.token, voided: 0});
}
function creditSale(db, id) {
  const s = db.sales.find(s => s.id === id && !s.voided && s.method === 'Credit');
  if (!s) throw new Bad('Debt not found');
  return s;
}
const actions = {
  pay(db, d) {
    if (db.payments.some(p => p.token === d.token)) return;
    const s = creditSale(db, d.id), amount = cents(d.amount, 'Amount paid'), owing = s.total - paidOn(db, s.id);
    if (!amount) throw new Bad('Enter the amount paid');
    if (amount > owing) throw new Bad(`Only KSh ${owing / 100} is owed`);
    addPayment(db, d, s.id, amount, d.method);
  },
  due(db, d) {
    if (!isDate(d.due)) throw new Bad('Choose a due date');
    creditSale(db, d.id).due = d.due;
  },
  unpay(db, d) {
    const p = db.payments.find(p => p.id === d.id && !p.voided);
    if (!p) throw new Bad('Payment not found');
    p.voided = 1;
  },
  item: saveItem,
  sell(db, d) {
    const done = db.sales.find(s => s.token === d.token);
    if (done) return {sale: done.id, total: done.total / 100, low: []};
    if (!['Cash', 'M-Pesa', 'Credit'].includes(d.method)) throw new Bad('Choose Cash, M-Pesa or Credit');
    const customer = String(d.customer ?? '').trim().slice(0, 60);
    if (d.method === 'Credit') {
      if (!customer) throw new Bad('Customer name is required');
      if (!isDate(d.due) || d.due < d.day) throw new Bad('Choose a due date, today or later');
    }
    if (!d.lines?.length) throw new Bad('The cart is empty');
    const id = nextId(db.sales), low = [];
    let total = 0;
    for (const l of d.lines) {
      const it = live(db, l.id), q = whole(l.qty, 'Quantity', 1);
      if (!it) throw new Bad('An item in the cart no longer exists');
      if (q > it.stock) throw new Bad(`Only ${it.stock} of ${it.name} left in stock`);
      it.stock -= q;
      db.lines.push({sale_id: id, item_id: it.id, name: it.name, qty: q, price: it.price, cost: it.cost});
      total += q * it.price;
      if (it.stock <= it.low) low.push(`${it.name}: ${it.stock} left`);
    }
    const sale = {id, token: d.token, day: d.day, time: d.time, method: d.method, total, voided: 0};
    if (d.method === 'Credit') {
      Object.assign(sale, {customer, phone: String(d.phone ?? '').trim().slice(0, 20), due: d.due});
      const deposit = d.deposit ? cents(d.deposit, 'Amount paid now') : 0;
      if (deposit >= total && total) throw new Bad('Amount paid now covers the total. Use Cash or M-Pesa instead.');
      if (deposit) addPayment(db, d, id, deposit, d.depositMethod);
    }
    db.sales.push(sale);
    return {sale: id, total: total / 100, low};
  },
  restock(db, d) {
    const q = whole(d.qty, 'Quantity received', 1), it = live(db, d.id);
    if (!it) throw new Bad('Item not found');
    if (d.cost !== '' && d.cost != null) it.cost = cents(d.cost, 'Buying price');
    it.stock += q;
    log(db, d, it.id, q, 'restock');
  },
  void(db, d) {
    const s = db.sales.find(s => s.id === d.id && !s.voided);
    if (!s) throw new Bad('Sale not found or already cancelled');
    for (const l of db.lines.filter(l => l.sale_id === s.id)) {
      const it = db.items.find(i => i.id === l.item_id);
      if (it) it.stock += l.qty;
      log(db, d, l.item_id, l.qty, `cancelled sale ${s.id}`);
    }
    s.voided = 1;
  },
  delete(db, d) { const it = live(db, d.id); if (it) it.active = 0; },
  bulk(db, d) {
    let added = 0;
    String(d.text).trim().split('\n').forEach((line, n) => {
      if (!line.trim() || (n === 0 && /^name\s*,/i.test(line))) return;
      const p = line.split(',').map(x => x.trim());
      try {
        if (p.length !== 5) throw new Bad('need 5 values: name, buying price, selling price, stock, alert level (no commas inside the name)');
        saveItem(db, {name: p[0], cost: p[1], price: p[2], stock: p[3], low: p[4], day: d.day, time: d.time});
      } catch (e) { throw new Bad(`Line ${n + 1}: ${e.message}`); }
      added++;
    });
    return {added};
  },
  restore(db, d) {
    if (!d.data || !TABLES.every(t => t === 'payments' || Array.isArray(d.data[t]))) throw new Bad('That is not a POS backup file');
    TABLES.forEach(t => db[t] = d.data[t]);
    db.payments = d.data.payments || [];
  }
};
function report(db, day) {
  const ok = new Map(db.sales.filter(s => !s.voided).map(s => [s.id, s]));
  const sold = {}, days = {}, methods = {Cash: 0, 'M-Pesa': 0};
  for (const l of db.lines) {
    const s = ok.get(l.sale_id);
    if (!s) continue;
    const t = l.qty * l.price, p = t - l.qty * l.cost;
    const h = days[s.day] ??= {day: s.day, income: 0, profit: 0};
    h.income += t; h.profit += p;
    if (s.day !== day) continue;
    const r = sold[l.item_id + l.name] ??= {name: l.name, qty: 0, income: 0, profit: 0};
    r.qty += l.qty; r.income += t; r.profit += p;
  }
  for (const s of ok.values()) if (s.day === day && s.method !== 'Credit') methods[s.method] += s.total;
  const paid = db.payments.filter(p => !p.voided && p.day === day && ok.has(p.sale_id));
  for (const p of paid) methods[p.method] += p.amount;
  const credit = [...ok.values()].filter(s => s.day === day && s.method === 'Credit').reduce((a, s) => a + s.total, 0);
  const shillings = r => ({...r, income: r.income / 100, profit: r.profit / 100});
  const rows = Object.values(sold).sort((a, b) => b.income - a.income);
  return {
    income: rows.reduce((a, r) => a + r.income, 0) / 100,
    profit: rows.reduce((a, r) => a + r.profit, 0) / 100,
    methods: {Cash: methods.Cash / 100, 'M-Pesa': methods['M-Pesa'] / 100},
    credit: credit / 100,
    payments: paid.sort((a, b) => b.id - a.id).map(p => ({id: p.id, time: p.time, method: p.method,
      amount: p.amount / 100, customer: ok.get(p.sale_id).customer})),
    sold: rows.map(shillings),
    history: Object.values(days).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 30).map(shillings),
    sales: db.sales.filter(s => s.day === day).sort((a, b) => b.id - a.id).map(s => ({
      id: s.id, time: s.time, method: s.method, customer: s.customer, total: s.total / 100, voided: s.voided,
      what: db.lines.filter(l => l.sale_id === s.id).map(l => `${l.qty} x ${l.name}`).join(', ')}))
  };
}
async function api(path, body) {
  const [name, query] = path.split('?');
  try {
    if (body) return await run('readwrite', db => actions[name](db, body) || {ok: true});
    return await run('readonly', db => {
      if (name === 'items') return db.items.filter(i => i.active).sort((a, b) => a.name.localeCompare(b.name))
        .map(i => ({...i, code: 'DK' + String(i.id).padStart(4, '0'), cost: i.cost / 100, price: i.price / 100}));
      if (name === 'debts') return db.sales.filter(s => s.method === 'Credit' && !s.voided).map(s => ({
        id: s.id, day: s.day, customer: s.customer, phone: s.phone, due: s.due, total: s.total / 100,
        paid: paidOn(db, s.id) / 100, owing: (s.total - paidOn(db, s.id)) / 100,
        what: db.lines.filter(l => l.sale_id === s.id).map(l => `${l.qty} x ${l.name}`).join(', ')
      })).sort((a, b) => a.due.localeCompare(b.due) || a.id - b.id);
      if (name === 'report') return report(db, new URLSearchParams(query).get('day'));
      return db;
    });
  } catch (e) { alert(e.message); throw e; }
}
