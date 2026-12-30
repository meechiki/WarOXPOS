import { shopDateTime, packageDefinitions } from './membership.mjs';
import { requestAdjustment, decideAdjustment } from './inventory.mjs';

export const units = { boardgame: 'บอร์ดเกม / การ์ด', food: 'ขนม / เครื่องดื่ม', shared: 'ส่วนกลาง' };
export const accounts = Object.freeze(Object.fromEntries([
  ['cash-a', 'กล่องเงินสดบอร์ดเกมและการ์ด', 'boardgame', 'cash'], ['bank-a', 'บัญชีธนาคารบอร์ดเกมและการ์ด', 'boardgame', 'transfer'],
  ['cash-b', 'กล่องเงินสดขนมและเครื่องดื่ม', 'food', 'cash'], ['bank-b', 'บัญชีธนาคารขนมและเครื่องดื่ม', 'food', 'transfer']
].map(([id, name, unit, method]) => [id, { id, name, unit, method }])));
const staffRoles = ['owner', 'mee', 'manager', 'staff'];
export const canViewFinance = role => ['owner', 'mee', 'manager'].includes(role);
export const canConfigureFinance = role => ['owner', 'mee', 'manager'].includes(role);
export const canApproveFinance = role => role === 'owner' || role === 'manager';
export const canPostTransfer = (state, role) => canViewFinance(role) || (role === 'staff' && state.finance.staffTransfer === true);
const names = { Owner: 'owner', 'Manager A': 'manager', 'Staff A': 'staff', Mee: 'mee' };
const genres = {
  'ค่าเช่า':'rent', 'ค่าไฟฟ้า':'electricity', 'ค่าน้ำ':'water', 'ค่าอินเทอร์เน็ต':'internet', 'เงินเดือน':'salary',
  'ค่าจ้างพนักงาน':'wage', 'ค่าขนส่ง':'delivery', 'ค่าอุปกรณ์':'equipment', 'ค่าซ่อมบำรุง':'repair',
  'ค่าโฆษณา':'ads', 'ค่าใช้จ่ายเบ็ดเตล็ด':'misc', 'ค่าธรรมเนียม':'fee'
};
const defaults = Object.entries(genres).map(([name, id]) => ({ id, name, type: 'expense', active: true }))
  .concat({ id: 'other-income', name: 'รายรับอื่น', type: 'income', active: true });
export const financeKinds = {
  sale: 'รายรับจากการขาย', pass: 'เงินรับจากแพ็กเกจ', income: 'รายรับอื่น', expense: 'ค่าใช้จ่ายดำเนินงาน',
  opening: 'ยอดตั้งต้น', openingAdjustment: 'ปรับยอดตั้งต้น', transfer: 'โอนภายใน', capital: 'เติมทุน',
  drawings: 'ถอนทุน', purchase: 'จ่ายซื้อสินค้า', payablePayment: 'ชำระเจ้าหนี้', refund: 'คืนเงินลูกค้า',
  reversal: 'กลับรายการ', stockLoss: 'ความเสียหายจากสต็อก', recognition: 'รับรู้รายได้ Save Pass',
  cashCountOpening: 'ยอดตรวจนับตั้งต้น', cashDiscrepancy: 'ผลต่างตรวจนับเงินสด',
  cashTransit: 'เงินรอนำฝาก', cashCustody: 'เงินนำออกไปดูแล',
  rentalFee: 'ค่าเช่าเกม', rentalDeposit: 'มัดจำเกม', rentalAdvance: 'เงินจองเกมล่วงหน้า',
  rentalExtension: 'ค่าเช่าเพิ่มเติม', rentalLate: 'ค่าปรับคืนเกมล่าช้า', rentalDamage: 'ค่าชดเชยเกมเสียหาย',
  rentalLost: 'ค่าชดเชยเกมสูญหาย', rentalRefund: 'คืนเงินจากการเช่า'
};
const dateAt = time => shopDateTime(time).date;
const trimmed = value => String(value ?? '').trim();
const key = prefix => prefix + '-' + crypto.randomUUID();
function allow(condition) { if (!condition) throw new Error('บัญชีนี้ไม่มีสิทธิ์ทำรายการการเงิน'); }
function requireOperator(actor) { allow(staffRoles.includes(actor)); }
function requireAccount(id) {
  if (!Object.hasOwn(accounts, id)) throw new Error('กรุณาเลือกบัญชีเงิน');
  return accounts[id];
}
export function satang(value, { zero = false, signed = false } = {}) {
  const raw = trimmed(value);
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error('กรุณากรอกจำนวนเงินทศนิยมไม่เกินสองตำแหน่ง');
  const amount = Math.round(Number(raw) * 100);
  if (!Number.isSafeInteger(amount) || (!signed && amount < 0) || (!zero && !amount)) throw new Error('จำนวนเงินไม่ถูกต้อง');
  return amount;
}
function validDate(value) {
  const time = Date.parse(value + 'T00:00:00Z');
  return /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value;
}
function checkDate(date, now) {
  if (!validDate(date) || date > dateAt(now)) throw new Error('วันที่รายการไม่ถูกต้อง');
}
function checkDue(date) { if (date && !validDate(date)) throw new Error('วันครบกำหนดไม่ถูกต้อง'); }
function closed(state, date) { return state.cashClosing?.closedDates?.includes(date) ?? false; }
function requireReference(value, message) { if (!trimmed(value)) throw new Error(message); }
function checkEffectiveDate(state, date, reason, actor, now, { reviewed = false } = {}) {
  checkDate(date, now);
  if (date < dateAt(now)) requireReference(reason, 'กรุณาระบุเหตุผลของรายการย้อนหลัง');
  if (closed(state, date) && !reviewed) allow(canApproveFinance(actor));
}
function accountOf(unit, method) { return Object.values(accounts).find(account => account.unit === unit && account.method === method)?.id; }

export function initializeFinance(state) {
  state.finance ??= {
    records: [], categories: defaults.map(item => ({ ...item })), payables: [], allocations: {}, reconciliations: [],
    threshold: null, policy: null, audit: []
  };
  return state;
}

function record(state, input, actor, now) {
  const entry = { ...input, id: input.id || key('FIN'), actor, at: now };
  if (state.finance.records.some(item => item.id === entry.id)) throw new Error('รายการการเงินซ้ำ');
  state.finance.records.push(entry);
  return entry;
}
function log(state, type, reference, actor, now, note) { state.finance.audit.push({ type, reference, actor, at: now, note }); }
function recordById(state, id) {
  const entry = state.finance.records.find(item => item.id === id);
  if (!entry) throw new Error('ไม่พบรายการ');
  return entry;
}
function categoryFor(state, id, type) {
  const category = state.finance.categories.find(item => item.id === id && item.type === type && item.active);
  if (!category) throw new Error('กรุณาเลือกหมวดที่เปิดใช้งาน');
  return category;
}

export function saveFinanceCategory(state, input, actor, now) {
  allow(canViewFinance(actor));
  const name = trimmed(input.name);
  const current = state.finance.categories.find(item => item.id === input.id);
  const type = current?.type || input.type;
  if (!name || !['income', 'expense'].includes(type)) throw new Error('กรุณาระบุชื่อและประเภทหมวด');
  if (state.finance.categories.some(item => item.type === type && item.name.toLowerCase() === name.toLowerCase() && item.id !== current?.id)) {
    throw new Error('ชื่อหมวดซ้ำ');
  }
  const result = { id: current?.id || key('CAT'), name, type, active: input.active !== false };
  log(state, 'category', result.id, actor, now, { before: current ? { ...current } : null, after: result });
  if (current) Object.assign(current, result);
  else state.finance.categories.push(result);
  return result;
}

export function configureFinance(state, input, actor, now) {
  allow(canConfigureFinance(actor));
  if (Object.hasOwn(input, 'threshold')) state.finance.threshold = trimmed(input.threshold) ? satang(input.threshold, { zero: true }) : null;
  if (Object.hasOwn(input, 'staffTransfer')) state.finance.staffTransfer = input.staffTransfer === 'yes';
  if (input.policy === 'confirm' && !state.finance.policy) {
    checkDate(input.from, now);
    state.finance.policy = { version: 'v1', from: input.from, actor, at: now };
  }
  log(state, 'configuration', 'finance', actor, now, { ...input });
}

function resolvedPayment(state, receipt) {
  const amount = Math.round(receipt.total * 100);
  if (!Number.isSafeInteger(amount) || amount < 0) return [];
  if (amount === 0) return [];
  const explicit = state.finance.allocations[receipt.id]?.parts;
  if (explicit) return explicit;
  if (!['boardgame', 'food'].includes(receipt.account)) return [];
  if (['cash', 'transfer'].includes(receipt.method)) return [{ account: accountOf(receipt.account, receipt.method), amount }];
  if (receipt.method !== 'mixed' || receipt.cashPart == null || receipt.transferPart == null) return [];
  const cash = Math.round(receipt.cashPart * 100);
  const transfer = Math.round(receipt.transferPart * 100);
  if (!Number.isSafeInteger(cash) || !Number.isSafeInteger(transfer) || cash < 0 || transfer < 0 || cash + transfer !== amount) return [];
  return [['cash', cash], ['transfer', transfer]].filter(([, part]) => part).map(([method, part]) =>
    ({ account: accountOf(receipt.account, method), amount: part }));
}

export function receiptAllocationQueue(state, actor) {
  allow(canViewFinance(actor));
  return state.salesHistory.filter(receipt => receipt.total > 0 && !resolvedPayment(state, receipt).length);
}

export function allocateReceipt(state, receiptId, input, actor, now) {
  allow(canViewFinance(actor));
  const receipt = state.salesHistory.find(item => item.id === receiptId);
  if (!receipt || receipt.total <= 0 || resolvedPayment(state, receipt).length) throw new Error('ใบเสร็จนี้จัดสรรไม่ได้หรือจัดสรรแล้ว');
  const parts = [];
  for (const [account, value] of Object.entries(input)) {
    requireAccount(account);
    const amount = trimmed(value) ? satang(value, { zero: true }) : 0;
    if (!amount) continue;
    if (units[receipt.account] && receipt.account !== accounts[account].unit) throw new Error('บัญชีอยู่คนละฝั่งกับใบเสร็จ');
    parts.push({ account, amount });
  }
  if (parts.reduce((sum, part) => sum + part.amount, 0) !== Math.round(receipt.total * 100)) throw new Error('ยอดจัดสรรต้องเท่ากับยอดใบเสร็จ');
  state.finance.allocations[receiptId] = { parts, actor, at: now };
  log(state, 'allocation', receiptId, actor, now, parts);
}

export function recordOpening(state, input, actor, now) {
  allow(canConfigureFinance(actor));
  const account = requireAccount(input.account);
  if (account.method==='cash' && state.cashClosing?.days.some(day=>['opening','open','closing'].includes(day.status))) {
    throw new Error('กล่องเงินสดอยู่ในรอบประจำวัน กรุณาตรวจนับและจัดการผ่านหน้าเปิด–ปิดยอด');
  }
  checkEffectiveDate(state, input.date, input.note, actor, now);
  requireReference(input.note, 'กรุณาระบุหมายเหตุยอดตั้งต้น');
  const original = state.finance.records.find(item => item.kind === 'opening' && item.account === account.id);
  const amount = satang(input.amount, { zero: true, signed: true });
  if (!original) return record(state, { kind: 'opening', account: account.id, amount, date: input.date, note: trimmed(input.note) }, actor, now);
  const already = state.finance.records.filter(item => item.kind === 'openingAdjustment' && item.ref === original.id)
    .reduce((sum, item) => sum + item.amount, original.amount);
  if (already === amount) throw new Error('ยอดตั้งต้นไม่มีการเปลี่ยนแปลง');
  if (input.date < original.date) throw new Error('วันที่ปรับยอดต้องไม่ก่อนวันที่ตั้งต้น');
  return record(state, { kind: 'openingAdjustment', account: account.id, amount: amount - already, date: input.date, ref: original.id, note: trimmed(input.note) }, actor, now);
}

export function recordIncome(state, input, actor, now) {
  requireOperator(actor);
  const account = requireAccount(input.account);
  const category = categoryFor(state, input.category, 'income');
  const note = trimmed(input.note);
  const reference = trimmed(input.reference);
  requireReference(note, 'กรุณาระบุที่มาของรายรับ');
  if (state.salesHistory.some(receipt => [reference, note].some(value => value.toLowerCase().includes(receipt.id.toLowerCase())))) {
    throw new Error('ใบเสร็จนี้บันทึกรายรับจาก POS แล้ว');
  }
  checkDate(input.date, now);
  if (input.date < dateAt(now)) requireReference(input.backdate, 'กรุณาระบุเหตุผลของรายการย้อนหลัง');
  return record(state, { kind: 'income', account: account.id, amount: satang(input.amount), date: input.date,
    category: category.name, note, ref: reference, backdate: trimmed(input.backdate), paidAt: now,
    approval: closed(state, input.date) ? 'pending' : 'approved', review: closed(state, input.date) }, actor, now);
}

export function requestExpense(state, input, actor, now) {
  requireOperator(actor);
  const account = requireAccount(input.account);
  const category = categoryFor(state, input.category, 'expense');
  const note = trimmed(input.note);
  requireReference(note, 'กรุณาระบุรายละเอียดค่าใช้จ่าย');
  checkDate(input.date, now);
  checkDue(input.dueDate);
  if (input.date < dateAt(now)) requireReference(input.backdate, 'กรุณาระบุเหตุผลของรายการย้อนหลัง');
  const amount = satang(input.amount);
  const threshold = state.finance.threshold;
  let split = null;
  if (input.shared && (trimmed(input.boardgame) || trimmed(input.food))) {
    allow(canApproveFinance(actor));
    const boardgame = satang(input.boardgame, { zero: true });
    const food = satang(input.food, { zero: true });
    if (boardgame + food !== amount) throw new Error('ยอดจัดสรรค่าใช้จ่ายต้องเท่ากับยอดจ่ายจริง');
    split = { boardgame, food };
  }
  const approval = input.draft && !input.alreadyPaid ? 'draft' :
    threshold === null || amount > threshold || closed(state, input.date) ? 'pending' : 'approved';
  return record(state, { kind: 'expense', amount: -amount, account: account.id, date: input.date, category: category.name, note,
    shared: Boolean(input.shared), split, approval, dueDate: input.dueDate, paidAt: input.alreadyPaid ? now : null,
    evidence: input.evidence ?? null, backdate: trimmed(input.backdate), review: !!input.alreadyPaid && approval === 'pending' }, actor, now);
}

export function allocateSharedExpense(state, id, input, actor, now) {
  allow(canApproveFinance(actor));
  const original = recordById(state, id);
  if (original.kind !== 'expense' || !original.shared || ['cancelled','rejected'].includes(original.approval)) {
    throw new Error('กรุณาเลือกค่าใช้จ่ายส่วนกลางที่ยังใช้งาน');
  }
  requireReference(input.note, 'กรุณาระบุเหตุผลการจัดสรร');
  const boardgame = satang(input.boardgame, { zero: true });
  const food = satang(input.food, { zero: true });
  if (boardgame + food !== -original.amount) throw new Error('ยอดจัดสรรต้องเท่ากับค่าใช้จ่าย');
  state.finance.sharedAllocations ??= {};
  const before = state.finance.sharedAllocations[id] ?? original.split;
  const after = { boardgame, food };
  state.finance.sharedAllocations[id] = after;
  log(state, 'shared-allocation', id, actor, now, { before, after, reason: trimmed(input.note) });
  return after;
}

export function submitFinanceDraft(state, id, actor, now) {
  requireOperator(actor);
  const item = recordById(state, id);
  allow(item.actor === actor || canApproveFinance(actor));
  if (item.approval !== 'draft') throw new Error('รายการนี้ไม่ได้เป็นฉบับร่าง');
  item.approval = state.finance.threshold !== null && -item.amount <= state.finance.threshold && !closed(state, item.date) ? 'approved' : 'pending';
  log(state, 'submit', id, actor, now, item.approval);
}

export function decideFinance(state, id, approved, note, actor, now) {
  allow(canApproveFinance(actor));
  const item = recordById(state, id);
  if (item.approval !== 'pending') throw new Error('รายการนี้ไม่ได้รออนุมัติ');
  if (!approved) requireReference(note, 'กรุณาระบุเหตุผลที่ปฏิเสธ');
  Object.assign(item, { approval: approved ? 'approved' : 'rejected', approvedBy: actor, approvedAt: now, decisionNote: trimmed(note) });
  if (item.paidAt) item.review = !approved;
  log(state, 'decision', id, actor, now, item.approval);
}

export function cancelFinance(state, id, actor, now) {
  requireOperator(actor);
  const item = recordById(state, id);
  allow(item.actor === actor || canApproveFinance(actor));
  if (item.paidAt || !['draft', 'pending', 'approved'].includes(item.approval)) throw new Error('รายการนี้ยกเลิกไม่ได้ กรุณาใช้การกลับรายการ');
  item.approval = 'cancelled';
  log(state, 'cancel', id, actor, now, '');
}

export function recordTransfer(state, input, actor, now) {
  allow(canPostTransfer(state, actor));
  return postTransfer(state, input, actor, now);
}

function postTransfer(state, input, actor, now, closing) {
  requireAccount(input.from);
  requireAccount(input.to);
  if (input.from === input.to) throw new Error('บัญชีต้นทางและปลายทางต้องต่างกัน');
  if (!closing) checkEffectiveDate(state, input.date, input.backdate, actor, now);
  const reference = input.id || key('TRF');
  const amount = satang(input.amount);
  const fee = trimmed(input.fee) ? satang(input.fee, { zero: true }) : 0;
  const rows = { kind: 'transfer', date: input.date, note: trimmed(input.note), ref: reference, backdate: trimmed(input.backdate), ...closing };
  if (state.finance.records.some(item => item.ref === reference)) throw new Error('โอนรายการนี้แล้ว');
  record(state, { ...rows, account: input.from, amount: -amount }, actor, now);
  record(state, { ...rows, account: input.to, amount }, actor, now);
  if (fee) record(state, { ...rows, kind: 'expense', account: input.from, category: 'ค่าธรรมเนียม',
    amount: -fee, approval: 'approved', paidAt: now }, actor, now);
}

export function recordOwnerMoney(state, input, actor, now) {
  allow(canConfigureFinance(actor));
  return postOwnerMoney(state, input, actor, now);
}

function postOwnerMoney(state, input, actor, now, closing) {
  const account = requireAccount(input.account);
  if (!['capital', 'drawings'].includes(input.kind)) throw new Error('เลือกประเภทเงินทุน');
  if (!closing) checkEffectiveDate(state, input.date, input.backdate, actor, now);
  requireReference(input.note, 'กรุณาระบุรายละเอียดเงินทุน');
  return record(state, { kind: input.kind, account: account.id, amount: satang(input.amount) * (input.kind === 'capital' ? 1 : -1),
    date: input.date, note: trimmed(input.note), backdate: trimmed(input.backdate), ...closing }, actor, now);
}

export function postCashOperation(state, day, operation, actor, now) {
  requireOperator(actor);
  if (!state.cashClosing?.days.includes(day)) throw new Error('ไม่พบรอบเปิด–ปิดยอด');
  const { id, type, account, destination, amount, note } = operation;
  const codes = ['cashCountOpening','cashDiscrepancy','deposit','cashTransit','cashCustody','drawings','depositConfirmed','correction'];
  if (!codes.includes(type) || !Number.isSafeInteger(amount) || !amount) throw new Error('ข้อมูลเงินสดไม่ถูกต้อง');
  const source = requireAccount(account);
  if (type === 'depositConfirmed' ? source.method !== 'transfer' : source.method !== 'cash') throw new Error('บัญชีเงินไม่ถูกต้อง');
  if (['depositConfirmed','correction'].includes(type) ? day.status !== 'closed' : !['opening','closing'].includes(day.status)) {
    throw new Error('สถานะรอบไม่รองรับการเคลื่อนไหวนี้');
  }
  if (state.finance.records.some(row=>row.id === id || row.ref === id)) throw new Error('บันทึกรายการแล้ว');
  const date = ['depositConfirmed','correction'].includes(type) ? dateAt(now) : day.date;
  const active = state.cashClosing.days.find(item=>item.status==='open');
  const businessDayId=['depositConfirmed','correction'].includes(type) ? active?.id : day.id;
  const metadata = { businessDayId, closingRef:day.closing?.id || day.closingId };
  if (type === 'deposit') {
    if (amount < 0 || requireAccount(destination).method !== 'transfer') throw new Error('ยอดฝากหรือบัญชีไม่ถูกต้อง');
    return postTransfer(state, { id, from:account, to:destination, amount:(amount/100).toFixed(2), date,note }, actor, now, metadata);
  }
  if (type === 'drawings') {
    allow(canConfigureFinance(actor));
    return postOwnerMoney(state, { kind:type, account, amount:(amount/100).toFixed(2), date,note }, actor, now, { id, ref:id, ...metadata });
  }
  if (type === 'correction') allow(canApproveFinance(actor));
  const kind = type === 'correction' ? 'cashDiscrepancy' : type === 'depositConfirmed' ? 'cashTransit' : type;
  return record(state, { id, kind, account, amount, date, ref:operation.ref || id, note, ...metadata }, actor, now);
}

export function receivingQueue(state, actor) {
  requireOperator(actor);
  return state.stockReceivings.filter(item => (canViewFinance(actor) || item.receivedBy === actor) &&
    !state.finance.payables.some(payable => payable.receivingId === item.id));
}

function payableById(state, id) {
  const result = state.finance.payables.find(item => item.id === id);
  if (!result) throw new Error('ไม่พบรายการเจ้าหนี้');
  return result;
}

export function payableStatus(state, item, date) {
  const paid = state.finance.records.filter(transaction =>
    (transaction.kind === 'purchase' || transaction.kind === 'payablePayment' || transaction.originalKind === 'purchase' ||
     transaction.originalKind === 'payablePayment') && transaction.ref === item.id && transaction.date <= date)
    .reduce((sum, transaction) => sum - transaction.amount, 0);
  const cancelled = Boolean(item.cancelledDate && item.cancelledDate <= date);
  const outstanding = cancelled ? 0 : item.amount - paid;
  const status = cancelled ? 'cancelled' : !outstanding ? 'paid' :
    item.dueDate && item.dueDate < date ? 'overdue' : paid ? 'partial' : 'unpaid';
  return { paid, outstanding, status };
}

export function registerPurchase(state, receiptId, input, actor, now) {
  requireOperator(actor);
  const receipt = state.stockReceivings.find(item => item.id === receiptId);
  if (!receipt || state.finance.payables.some(item => item.receivingId === receiptId)) throw new Error('ไม่พบใบรับสินค้าหรือบันทึกการเงินแล้ว');
  allow(canViewFinance(actor) || actor === receipt.receivedBy);
  checkDue(input.dueDate);
  const knownTotal = receipt.items?.length && receipt.items.every(item => Number.isFinite(item.totalCost));
  const amount = knownTotal ? satang(receipt.totalCost.toFixed(2), { zero: true }) : satang(input.total, { zero: true });
  const status = input.status || 'unpaid';
  if (!['paid', 'unpaid', 'partial'].includes(status)) throw new Error('กรุณาระบุสถานะจ่ายเจ้าหนี้');
  const paid = status === 'paid' ? amount : status === 'partial' ? satang(input.paid) : 0;
  if (paid > amount || (status === 'partial' && paid === amount)) throw new Error('ยอดจ่ายบางส่วนต้องต่ำกว่ายอดซื้อ');
  const account = paid ? requireAccount(input.account) : null;
  const receivingUnits = new Set(receipt.items.map(item => {
    const product = state.products.find(entry => entry.id === item.productId);
    return state.categories.find(category => category.id === product?.category)?.account;
  }));
  const inferredUnit = receivingUnits.size === 1 ? [...receivingUnits][0] : null;
  const unit = input.unit || inferredUnit;
  if (!['food', 'boardgame'].includes(unit)) throw new Error('กรุณาเลือกฝั่งจัดซื้อ');
  if (paid) {
    checkEffectiveDate(state, input.date, input.backdate, actor, now);
    if (input.date < receipt.receivedDate) throw new Error('วันที่จ่ายต้องไม่ก่อนวันที่รับสินค้า');
  }
  const payable = { id: 'AP-' + receiptId, receivingId: receiptId, supplier: receipt.supplierName, supplierId: receipt.supplierId,
    amount, date: receipt.receivedDate, dueDate: input.dueDate || '', unit, actor, at: now, note: trimmed(input.note) };
  if (paid) record(state, { kind: 'purchase', unit, account: account.id, amount: -paid, date: input.date, ref: payable.id,
    backdate: trimmed(input.backdate), note: payable.note }, actor, now);
  state.finance.payables.push(payable);
  return payable;
}

export function payPayable(state, id, input, actor, now) {
  requireOperator(actor);
  const payable = payableById(state, id);
  allow(canViewFinance(actor) || actor === payable.actor);
  const amount = satang(input.amount);
  const account = requireAccount(input.account);
  const today = dateAt(now);
  const status = payableStatus(state, payable, today);
  if (status.status === 'cancelled' || amount > status.outstanding) throw new Error('ยอดชำระเกินยอดค้างหรือเอกสารถูกยกเลิก');
  checkEffectiveDate(state, input.date, input.backdate, actor, now);
  if (input.date < payable.date) throw new Error('วันที่จ่ายต้องไม่ก่อนวันที่รับสินค้า');
  return record(state, { kind: 'payablePayment', unit: payable.unit, account: account.id, amount: -amount, date: input.date,
    ref: id, backdate: trimmed(input.backdate), note: trimmed(input.note) }, actor, now);
}

export function cancelPayable(state, id, note, actor, now) {
  allow(canApproveFinance(actor));
  const payable = payableById(state, id);
  requireReference(note, 'กรุณาระบุเหตุผลยกเลิกเจ้าหนี้');
  if (payable.cancelledDate || payableStatus(state, payable, dateAt(now)).paid !== 0) throw new Error('ยกเลิกได้เฉพาะเจ้าหนี้ที่ยังไม่มีเงินจ่าย');
  payable.cancelledDate = dateAt(now);
  log(state, 'cancel-payable', id, actor, now, trimmed(note));
}

export function visiblePayables(state, actor, date) {
  requireOperator(actor);
  return state.finance.payables.filter(item => item.date <= date && (canViewFinance(actor) || actor === item.actor))
    .map(item => ({ ...item, ...payableStatus(state, item, date) }));
}

export function reverseTransaction(state, id, input, actor, now) {
  allow(canApproveFinance(actor));
  const original = recordById(state, id);
  if (original.closingRef) throw new Error('ใช้รายการแก้ไขในหน้าเปิด–ปิดยอดสำหรับธุรกรรมนี้');
  if (['opening', 'openingAdjustment', 'reversal', 'refund'].includes(original.kind) ||
      (['expense', 'income'].includes(original.kind) && !original.paidAt)) throw new Error('รายการนี้กลับยอดโดยตรงไม่ได้');
  requireReference(input.note, 'กรุณาระบุเหตุผลกลับรายการ');
  checkEffectiveDate(state, input.date, input.backdate, actor, now);
  const related = original.kind === 'transfer' ? state.finance.records.filter(item => item.kind === 'transfer' && item.ref === original.ref) : [original];
  if (related.some(item => item.date > input.date || state.finance.records.some(entry => entry.reverses === item.id))) {
    throw new Error('กลับรายการซ้ำหรือวันที่ก่อนรายการเดิม');
  }
  return related.map(item => record(state, {
    kind: 'reversal', amount: -item.amount, account: item.account, unit: item.unit, shared: item.shared,
    split: item.split && Object.fromEntries(Object.entries(item.split).map(([key, value]) => [key, -value])),
    originalKind: item.kind, reverses: item.id, ref: item.ref, date: input.date, category: item.category,
    backdate: trimmed(input.backdate), note: trimmed(input.note), approvedBy: actor
  }, actor, now));
}

export function recordReplacement(state, id, input, actor, now) {
  allow(canApproveFinance(actor));
  const original = recordById(state, id);
  if (!['income', 'expense'].includes(original.kind) ||
      (original.kind === 'expense' && state.finance.records.filter(row => row.ref === original.ref && row.kind === 'transfer').length) ||
      !state.finance.records.some(item => item.reverses === id) ||
      state.finance.records.some(item => item.replacementOf === id)) throw new Error('รายการนี้ลงรายการทดแทนไม่ได้');
  const replacement = original.kind === 'income' ? recordIncome(state, input, actor, now) :
    requestExpense(state, input, actor, now);
  replacement.replacementOf = id;
  log(state, 'replacement', id, actor, now, { replacement: replacement.id, reason: replacement.note });
  return replacement;
}

function refundRemaining(state, receipt) {
  return Math.round(receipt.total * 100) - state.finance.records.filter(item => item.kind === 'refund' && item.ref === receipt.id && item.paidAt)
    .reduce((sum, item) => sum - item.amount, 0);
}

function refundPass(state, receipt) { return state.memberPackages.find(pass => pass.paymentId === receipt.id); }
function validatePassRefund(state, receipt, amount) {
  if (receipt.category !== 'Membership / Save Pass') return null;
  const pass = refundPass(state, receipt);
  if (!pass || pass.refundedAt || amount !== Math.round(receipt.total * 100) ||
    state.passUsage.some(use => use.memberPackageId === pass.memberPackageId && ['completed', 'reserved'].includes(use.status))) {
    throw new Error('คืนเงินแพ็กเกจได้เต็มใบเสร็จเฉพาะแพ็กเกจที่ยังไม่ถูกใช้หรือสำรอง');
  }
  return pass;
}

export function requestRefund(state, input, actor, now) {
  requireOperator(actor);
  const receipt = state.salesHistory.find(item => item.id === input.receiptId);
  if (!receipt) throw new Error('ไม่พบใบเสร็จ');
  allow(canViewFinance(actor) || (receipt.role || names[receipt.by]) === actor);
  const amount = satang(input.amount);
  if (amount > refundRemaining(state, receipt)) throw new Error('ยอดคืนเกินยอดที่ลูกค้าชำระจริง');
  const account = requireAccount(input.account);
  if (receipt.account !== account.unit) throw new Error('บัญชีคืนเงินต้องอยู่ฝั่งเดียวกับใบเสร็จ');
  const note = trimmed(input.note);
  requireReference(note, 'กรุณาระบุเหตุผลคืนเงิน');
  checkDate(input.date, now);
  if (input.date < dateAt(now)) requireReference(input.backdate, 'กรุณาระบุเหตุผลของรายการย้อนหลัง');
  if (Number.isFinite(receipt.at) && input.date < dateAt(receipt.at)) throw new Error('วันที่คืนเงินต้องไม่ก่อนวันชำระ');
  validatePassRefund(state, receipt, amount);
  const returns = (input.returns ?? []).map(item => {
    const line = receipt.items.find(line => line.stockMovementId === item.movementId);
    if (!line || !Number.isSafeInteger(item.qty) || item.qty <= 0 || line.qty < item.qty) throw new Error('จำนวนคืนสินค้าจริงไม่ถูกต้อง');
    return { movementId: item.movementId, productId: line.id, qty: item.qty };
  });
  if (new Set(returns.map(item => item.movementId)).size !== returns.length) throw new Error('รายการคืนสินค้าซ้ำ');
  return record(state, { kind: 'refund', account: account.id, unit: account.unit, amount: -amount, date: input.date,
    note, backdate: trimmed(input.backdate), ref: receipt.id, returns, approval: 'pending', paidAt: null }, actor, now);
}

export function completeFinancePayment(state, id, input, actor, now) {
  requireOperator(actor);
  const item = recordById(state, id);
  allow(item.actor === actor || canApproveFinance(actor));
  if (!['refund', 'expense'].includes(item.kind) || item.paidAt || item.approval !== 'approved') throw new Error('รายการนี้ยังจ่ายไม่ได้หรือจ่ายแล้ว');
  checkEffectiveDate(state, input.date, input.backdate, actor, now, { reviewed: !!item.approvedBy && input.date === item.date });
  if (input.date < item.date) throw new Error('วันที่จ่ายต้องไม่ก่อนวันที่ทำรายการ');
  if (item.kind === 'refund') {
    const receipt = state.salesHistory.find(row => row.id === item.ref);
    if (-item.amount > refundRemaining(state, receipt)) throw new Error('ยอดคืนเกินยอดที่ลูกค้าชำระจริง');
    const pass = validatePassRefund(state, receipt, -item.amount);
    if (pass) Object.assign(pass, { refundedAt: now, refundDate: input.date, refundId: item.id });
    for (const returned of item.returns) {
      const adjustment = requestAdjustment(state, { id: item.id + '-' + returned.movementId, type: 'return',
        reason: item.note, relatedId: returned.movementId,
        items: [{ productId: returned.productId, location: 'front', change: returned.qty }]
      }, actor, now);
      if (adjustment.status === 'pending') decideAdjustment(state, adjustment.id, true, item.note, item.approvedBy, now);
    }
  }
  Object.assign(item, { paidAt: now, paidBy: actor, paidDate: input.date, paymentReason: trimmed(input.backdate) });
  log(state, 'payment', id, actor, now, input.date);
}

function receiptIncomeType(receipt, line) {
  if (line.kind === 'service') return { student_promo: 'โปรนักเรียน', allDay: 'All Day Pass' }[line.promo] || 'ค่าเล่นบอร์ดเกม';
  if (line.kind === 'membership') return 'Membership / Save Pass';
  return line.categoryName || units[receipt.account] || 'ขายสินค้า';
}

function receiptRows(state) {
  return state.salesHistory.flatMap(receipt => {
    const paid = Math.round(receipt.total * 100);
    if (!Number.isFinite(receipt.at) || !Number.isSafeInteger(paid) || paid <= 0) return [];
    const isPass = receipt.category === 'Membership / Save Pass';
    const parts = resolvedPayment(state, receipt);
    return (parts.length ? parts : [{ amount: paid, account: null }]).map((part, i) => ({
      id: 'PAY-' + receipt.id + '-' + (i + 1), ref: receipt.id, date: receipt.businessDate || dateAt(receipt.at), at: receipt.at,
      account: part.account, amount: part.amount, unit: accounts[part.account]?.unit ?? receipt.account, kind: isPass ? 'pass' : 'sale',
      category: [...new Set((receipt.items ?? []).map(line => receiptIncomeType(receipt, line)))].join(' / '),
      actor: receipt.role || names[receipt.by] || receipt.by, method: accounts[part.account]?.method, businessDayId:receipt.businessDayId
    }));
  });
}

function postedRecords(state) {
  return [...state.finance.records, ...(state.rental?.cashJournal ?? [])]
    .filter(item => !['expense', 'refund', 'income'].includes(item.kind) || item.paidAt)
    .map(item => ({ ...item, postedAt:item.paidAt || item.at, effectiveDate: item.date, date: item.businessDate || item.paidDate || item.date, unit: item.unit || accounts[item.account]?.unit,
      method: accounts[item.account]?.method }));
}

export function financeRows(state, actor) {
  requireOperator(actor);
  const rows = [...receiptRows(state), ...postedRecords(state)];
  return rows.filter(row => canViewFinance(actor) || (row.actor === actor && !['opening', 'openingAdjustment', 'capital', 'drawings',
    'cashCountOpening', 'cashDiscrepancy', 'cashCustody', 'cashTransit'].includes(row.kind)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.at - a.at);
}

export function financeRequests(state, actor) {
  requireOperator(actor);
  return state.finance.records.filter(item => item.approval && (canViewFinance(actor) || item.actor === actor))
    .slice().reverse();
}

export function financeReference(state, row, actor) {
  const visible = financeRows(state, actor).find(item => item.id === row);
  if (!visible) throw new Error('ไม่พบรายการการเงินที่เข้าถึงได้');
  if (['sale', 'pass', 'refund'].includes(visible.kind)) {
    const receipt = state.salesHistory.find(item => item.id === visible.ref);
    const pack = visible.kind === 'pass' && refundPass(state, receipt);
    return { type: 'receipt', receipt, packageId: pack?.memberPackageId || '' };
  }
  if (['purchase', 'payablePayment'].includes(visible.originalKind || visible.kind)) {
    const payable = payableById(state, visible.ref);
    const receipt = state.stockReceivings.find(item => item.id === payable.receivingId);
    return { type: 'receiving', payable, receipt, transaction: visible };
  }
  return { type: 'record', source: visible };
}

export function financeRefundSources(state, actor) {
  requireOperator(actor);
  return state.salesHistory.filter(receipt => receipt.total > 0 && (canViewFinance(actor) || (receipt.role || names[receipt.by]) === actor))
    .map(receipt => ({ ...receipt, refundable: refundRemaining(state, receipt) }));
}

export function financeBalances(state, date, actor) {
  allow(canViewFinance(actor));
  const rows = [...receiptRows(state), ...postedRecords(state)].filter(item => item.date <= date);
  return Object.values(accounts).map(account => {
    const entries = rows.filter(item => item.account === account.id);
    return { ...account, amount: entries.reduce((sum, item) => sum + item.amount, 0),
      opening: entries.some(item => ['opening','cashCountOpening'].includes(item.kind)) };
  });
}

export function expectedCash(state, date, actor) {
  allow(canViewFinance(actor));
  const rows = financeRows(state, actor);
  return financeBalances(state, date, actor).filter(account => account.method === 'cash').map(account => {
    const entries = rows.filter(item => item.account === account.id && item.date === date);
    const total = (kind, predicate = () => true) => entries.filter(row => row.kind === kind && predicate(row.amount))
      .reduce((sum, row) => sum + row.amount, 0);
    return { ...account, openingCash: account.amount - entries.reduce((sum, row) => sum + row.amount, 0)
      + total('opening') + total('openingAdjustment') + total('cashCountOpening'),
      sales: total('sale'), passSales: total('pass'), refunds: -total('refund'), expenses: -total('expense'),
      transferIn: total('transfer', amount => amount > 0), transferOut: -total('transfer', amount => amount < 0),
      ownerContributions: total('capital'), ownerWithdrawals: -total('drawings'), expectedClosing: account.amount };
  });
}

function within(date, range) { return date >= range.from && date <= range.to; }
function dayNumber(date) { return Date.parse(date + 'T00:00:00Z') / 86400000; }
function isoDay(number) { return new Date(number * 86400000).toISOString().slice(0, 10); }

export function passRecognition(state, end) {
  const policy = state.finance.policy;
  const entries = [];
  const balances = [];
  for (const receipt of state.salesHistory.filter(item => item.category === 'Membership / Save Pass' && Number.isFinite(item.at) && dateAt(item.at) <= end)) {
    const pass = refundPass(state, receipt);
    const payment = Math.round(receipt.total * 100);
    const rows = [];
    if (policy && pass) {
      if (pass.packageId === 'C') {
        const start = dayNumber(pass.purchaseDate);
        const last = dayNumber(pass.expiryDate);
        const days = last - start + 1;
        if (days >= 1 && days <= 366) {
          const lastRecognized = Math.min(last, dayNumber(end), pass.refundDate ? dayNumber(pass.refundDate) - 1 : Infinity);
          for (let day = Math.max(start, dayNumber(policy.from)); day <= lastRecognized; day++) {
            const index = day - start + 1;
            rows.push({ id: pass.memberPackageId + '-' + isoDay(day), date: isoDay(day),
              amount: Math.floor(payment * index / days) - Math.floor(payment * (index - 1) / days) });
          }
        }
      } else {
        const visits = packageDefinitions[pass.packageId]?.totalVisits;
        if (visits) {
          const usages = state.passUsage.filter(use => use.memberPackageId === pass.memberPackageId && use.status === 'completed' && use.visitsCharged > 0);
          const restored = new Map(state.passAdjustments.map(item => [item.usageId, item]));
          for (const use of usages) {
            const date = dateAt(use.checkOutAt);
            if (date < policy.from || date > end) continue;
            const amount = Math.round(payment * use.visitsCharged / visits);
            rows.push({ id: use.usageId, date, amount });
            const adjustment = restored.get(use.usageId);
            if (adjustment && dateAt(adjustment.adjustedAt) <= end) {
              rows.push({ id: adjustment.adjustmentId, date: dateAt(adjustment.adjustedAt), amount: -amount });
            }
          }
        }
      }
    }
    const refunded = pass?.refundDate && pass.refundDate <= end;
    const recognized = rows.reduce((total, row) => total + row.amount, 0);
    if (refunded && recognized) rows.push({ id: pass.refundId + '-REC', date: pass.refundDate, amount: -recognized });
    entries.push(...rows.map(row => ({ ...row, packageId: pass?.memberPackageId, ref: receipt.id, policyVersion: policy.version })));
    balances.push({ ref: receipt.id, packageId: pass?.memberPackageId, expires: pass?.expiryDate, payment,
      recognized: refunded ? 0 : recognized, balance: refunded ? 0 : payment - recognized,
      pending: !pass || !policy || (pass.expiryDate < end && payment > recognized) });
  }
  return { entries, balances };
}

function costOf(line) {
  return Number.isFinite(line.unitCost) && line.unitCost >= 0 && (line.costKnown === true || (line.costKnown !== false && line.unitCost > 0))
    ? Math.round(line.unitCost * line.qty * 100) : null;
}

export function financeSummary(state, range, actor) {
  allow(canViewFinance(actor));
  const hasUnit = unit => !range.unit || unit === range.unit;
  const allRows = [...receiptRows(state), ...postedRecords(state)];
  const rows = allRows.filter(row => within(row.date, range));
  const beforeEnd = financeBalances(state, range.to, actor).filter(account => hasUnit(account.unit));
  const pass = passRecognition(state, range.to);
  const kpi = {
    received:0, paid:0, recognized:0, deferred:0, cogs:0, operating:0, shared:0, losses:0, gross:0, profit:0,
    missingCost:0, pending:0, balance:beforeEnd.reduce((sum, a) => sum + a.amount, 0), payable:0, flow:0, unallocated:0
  };
  const days = new Map();
  const income = new Map();
  const day = date => {
    if (!days.has(date)) days.set(date,{ date, received:0, paid:0, revenue:0, cost:0, profit:0 });
    return days.get(date);
  };
  const addRevenue = (date, amount, label) => {
    kpi.recognized += amount;
    day(date).revenue += amount;
    if (label) income.set(label, (income.get(label) || 0) + amount);
  };
  const addCost = (date, amount, group, incomplete = false) => {
    kpi[group] += amount;
    if (incomplete) kpi.missingCost++;
    day(date).cost += amount;
  };
  for (const row of rows) {
    const kind = row.originalKind || row.kind;
    if (hasUnit(row.unit) && !['opening','openingAdjustment','transfer','cashCountOpening','cashDiscrepancy','cashTransit','cashCustody'].includes(kind)) {
      if (row.amount > 0) { kpi.received += row.amount; day(row.date).received += row.amount; }
      else { kpi.paid -= row.amount; day(row.date).paid -= row.amount; }
      if (!row.account && row.amount > 0) kpi.unallocated += row.amount;
    }
  }
  for (const row of allRows) {
    const kind = row.originalKind || row.kind;
    const date = row.effectiveDate || row.date;
    if (!within(date, range)) continue;
    if (kind === 'income' && hasUnit(row.unit)) addRevenue(date,row.amount,row.category);
    if (kind === 'expense') {
      if (row.shared) {
        const allocation = state.finance.sharedAllocations?.[row.reverses || row.id];
        const amount = allocation ? allocation[range.unit] * (row.reverses ? -1 : 1) : row.split?.[range.unit];
        if (range.unit && Number.isFinite(amount)) addCost(date,amount,'operating');
        if (!range.unit) addCost(date,-row.amount,'shared');
      } else if (hasUnit(row.unit)) addCost(date,-row.amount,'operating');
    }
  }
  for (const receipt of state.salesHistory) {
    if (!Number.isFinite(receipt.at)) continue;
    const date = receipt.businessDate || dateAt(receipt.at);
    if (!within(date, range) || !hasUnit(receipt.account) || receipt.category === 'Membership / Save Pass') continue;
    let classified = 0;
    for (const line of receipt.items ?? []) {
      const value = Math.round(line.price * line.qty * 100);
      if (Number.isFinite(value)) {
        classified += value;
        addRevenue(date,value,receiptIncomeType(receipt,line));
      }
      if (line.kind === 'product' || (!line.kind && receipt.category !== 'Checkout' && line.id)) {
        const cost = costOf(line);
        addCost(date,cost || 0,'cogs',cost === null);
      }
    }
    const difference = Math.round(receipt.total * 100) - classified;
    if (difference) addRevenue(date,difference,'ขาย / บริการ (ข้อมูลเดิม)');
  }
  const receiptIndex = new Map(state.salesHistory.map(receipt => [receipt.id,receipt]));
  for (const row of rows.filter(item => item.kind === 'refund' && hasUnit(item.unit))) {
    const receipt = receiptIndex.get(row.ref);
    if (receipt?.category !== 'Membership / Save Pass') addRevenue(row.date,row.amount,'คืนเงินลูกค้า');
    for (const returned of row.returns ?? []) {
      const line = receipt?.items.find(item => item.stockMovementId === returned.movementId);
      const cost = line ? costOf({ ...line, qty: returned.qty }) : null;
      addCost(row.date,-(cost || 0),'cogs',cost === null);
    }
  }
  for (const movement of state.stockMovements) {
    if (!['damage','expired','free','lost'].includes(movement.type)) continue;
    const date = dateAt(movement.at);
    const product = state.products.find(item => item.id === movement.productId);
    const unit = movement.unit ?? state.categories.find(category => category.id === product?.category)?.account;
    if (!hasUnit(unit) || !within(date, range)) continue;
    const cost = costOf({ unitCost: movement.unitCost, qty: -movement.change, costKnown: movement.costKnown });
    addCost(date,cost || 0,'losses',cost === null);
  }
  if (hasUnit('boardgame')) {
    for (const entry of pass.entries.filter(item => within(item.date,range))) addRevenue(entry.date,entry.amount,'Save Pass ที่ใช้แล้ว');
    for (const entry of state.rental?.earnings ?? []) {
      if (within(entry.date,range)) addRevenue(entry.date,entry.amount,entry.category);
    }
    kpi.deferred = pass.balances.reduce((sum,item) => sum + item.balance, 0);
  }
  kpi.flow = kpi.received - kpi.paid;
  kpi.gross = kpi.recognized - kpi.cogs;
  kpi.profit = kpi.gross - kpi.operating - kpi.shared - kpi.losses;
  kpi.payable = visiblePayables(state,actor,range.to).filter(item => hasUnit(item.unit)).reduce((sum,item) => sum + item.outstanding,0);
  kpi.pending = state.finance.records.filter(item => item.approval === 'pending' &&
    within(item.date,range) && hasUnit(item.unit || accounts[item.account]?.unit)).length;
  return { kpi, days:[...days.values()].sort((a,b) => a.date.localeCompare(b.date)).map(item => ({ ...item, profit:item.revenue-item.cost })),
    income:[...income.entries()], pass:hasUnit('boardgame') ? pass : { entries:[], balances:[] } };
}

export function reconciliationPreview(state, input, actor, now) {
  allow(canApproveFinance(actor));
  const account = requireAccount(input.account);
  if (account.method !== 'transfer') throw new Error('เลือกบัญชีธนาคารสำหรับกระทบยอด');
  checkDate(input.from, now);
  checkDate(input.to, now);
  if (input.from > input.to) throw new Error('ช่วงวันกระทบยอดไม่ถูกต้อง');
  const statement = satang(input.balance, { zero:true, signed:true });
  const system = financeBalances(state,input.to,actor).find(item => item.id === account.id).amount;
  const source = [...receiptRows(state), ...postedRecords(state)].filter(item => item.account === account.id && within(item.date,input) && item.kind !== 'opening');
  const used = new Set();
  const matches = (input.rows || []).map((row,index) => {
    checkDate(row.date,now);
    if (!within(row.date,input)) throw new Error('แถว ' + (index+1) + ' อยู่นอกช่วงวันที่');
    const amount = satang(row.amount, { signed:true });
    const ref = trimmed(row.reference);
    const candidates = source.filter(item => !used.has(item.id) && item.amount === amount && item.date === row.date &&
      (!ref || [item.ref,item.id].includes(ref)));
    const target = candidates.length === 1 ? candidates[0] : null;
    if (target) used.add(target.id);
    return { date:row.date, amount, ref, match:target?.id || null, ambiguous:candidates.length > 1 };
  });
  return { account:account.id, from:input.from, to:input.to, system, statement, difference:statement-system, matches,
    unmatched: input.rows?.length ? source.filter(item => !used.has(item.id)).map(item => item.id) : [],
    status: (statement !== system || matches.some(item => !item.match) || (input.rows?.length && used.size !== source.length)) ? 'difference' : 'matched' };
}

export function saveReconciliation(state, input, actor, now) {
  const preview = reconciliationPreview(state,input,actor,now);
  if (preview.status === 'difference') requireReference(input.note,'กรุณาระบุสาเหตุของผลต่าง');
  if (state.finance.reconciliations.some(item => item.account === preview.account &&
      item.from === preview.from && item.to === preview.to && item.statement === preview.statement &&
      JSON.stringify(item.matches) === JSON.stringify(preview.matches) && item.system === preview.system)) {
    throw new Error('บันทึกผลนี้แล้ว');
  }
  const result = { ...preview,id:key('REC'),result:preview.status,status:'reconciled',actor,at:now,note:trimmed(input.note) };
  state.finance.reconciliations.push(result);
  return result;
}

export function financeAlerts(state, actor, now) {
  requireOperator(actor);
  const today = dateAt(now);
  const result = [];
  for (const item of financeRequests(state,actor)) {
    if (item.approval === 'pending') result.push({ reference:item.id, label:item.date < dateAt(item.at) ? 'รายการย้อนหลังรออนุมัติ' : 'รออนุมัติ' });
    if (item.review) result.push({ reference:item.id, label:'มีเงินเคลื่อนไหวก่อนอนุมัติหรือถูกปฏิเสธ' });
    if (item.kind === 'expense' && state.finance.threshold !== null && -item.amount > state.finance.threshold && !item.paidAt &&
        !['rejected','cancelled'].includes(item.approval)) result.push({ reference:item.id, label:'ค่าใช้จ่ายเกินวงเงิน' });
    if (item.dueDate && !item.paidAt && !['rejected','cancelled'].includes(item.approval) &&
        dayNumber(item.dueDate)-dayNumber(today) <= 7) result.push({ reference:item.id, label:item.dueDate < today ? 'ค่าใช้จ่ายเกินกำหนด' : 'ค่าใช้จ่ายใกล้ครบกำหนด' });
  }
  for (const item of visiblePayables(state,actor,today)) {
    if (item.outstanding && item.dueDate && dayNumber(item.dueDate)-dayNumber(today) <= 7) {
      result.push({ reference:item.receivingId,label:item.dueDate < today ? 'เจ้าหนี้เกินกำหนด' : 'เจ้าหนี้ใกล้ครบกำหนด' });
    }
  }
  if (canViewFinance(actor)) {
    for (const day of state.cashClosing?.days ?? []) {
      if (['open','closing','closed'].includes(day.status) && Object.values(day.opening.delta).some(Boolean)) {
        result.push({ reference:day.date,label:'ยอดเปิดร้านมีผลต่าง' });
      }
      if (day.closing && Object.values(day.closing.attempt.cashDelta).some(Boolean)) {
        result.push({ reference:day.date,label:'ยอดปิดกล่องเงินสดมีผลต่าง' });
      }
      if (day.closing && Object.values(day.closing.attempt.bankDelta).some(Boolean)) {
        result.push({ reference:day.date,label:'ยอดเงินโอนประจำวันมีผลต่าง' });
      }
      if (day.closing && Object.values(day.closing.attempt.bankOutDelta || {}).some(Boolean)) {
        result.push({ reference:day.date,label:'ยอดโอนคืนจากการเช่ามีผลต่าง' });
      }
    }
    for (const row of receiptAllocationQueue(state,actor)) result.push({ reference:row.id,label:'รอจัดสรรบัญชีรับเงิน' });
    for (const row of financeBalances(state,today,actor)) if (row.amount < 0) result.push({ reference:row.name,label:'ยอดบัญชีติดลบ' });
    for (const row of state.finance.reconciliations) if (row.result === 'difference') result.push({ reference:row.id,label:'กระทบยอดมีผลต่าง' });
    for (const row of state.salesHistory) {
      if (row.items?.some(item=>item.kind === 'product' && costOf(item) === null)) result.push({ reference:row.id,label:'ต้นทุนขายไม่ครบ' });
    }
  }
  return result;
}
