import { shopDateTime } from './membership.mjs';

export const locations = { front: 'หน้าร้าน', reserve: 'คลังสำรอง' };
export const movementLabels = {
  opening: 'ยอดเปิดคลัง', consolidate: 'รวมยอดหน้าร้านและคลังสำรอง', receiving: 'รับสินค้าเข้า', sale: 'ขายสินค้า', transferIn: 'ย้ายเข้า',
  transferOut: 'ย้ายออก', damage: 'สินค้าเสียหาย', expired: 'สินค้าหมดอายุ', free: 'แจกฟรี',
  lost: 'สินค้าสูญหาย', count: 'ปรับจากการตรวจนับ', return: 'รับคืนสินค้า', correction: 'แก้ไขรายการ'
};
export const adjustmentTypes = ['damage', 'expired', 'free', 'lost', 'count', 'correction', 'return'];
const roles = ['staff', 'manager', 'owner', 'mee'];
export const mayConfigure = role => ['owner', 'mee'].includes(role);
export const mayApprove = role => role === 'manager' || mayConfigure(role);
const field = { front: 'stock', reserve: 'reserveStock' };
const scale = (value, digits = 6) => Number(value.toFixed(digits));
const id = prefix => prefix + '-' + crypto.randomUUID();

function requireOperator(actor) {
  if (!roles.includes(actor)) throw new Error('บัญชีนี้ไม่มีสิทธิ์ทำรายการ');
}
function requireLocation(location) {
  if (!Object.hasOwn(locations, location)) throw new Error('กรุณาเลือกคลังสินค้า');
}
function text(value) {
  return String(value ?? '').trim();
}
function categoryFor(state, categoryId) {
  const category = state.categories.find(item => item.id === categoryId);
  if (!category) throw new Error('ไม่พบหมวดหมู่');
  return category;
}
export function getInventoryProduct(state, productId) {
  const product = state.products.find(item => item.id === productId);
  if (!product) throw new Error('ไม่พบสินค้า');
  return product;
}
export function isSellable(state, product) {
  return Boolean(product?.isActive && !product.isArchived && state.categories.find(item => item.id === product.category)?.isActive);
}
function number(value, label, min = 0, integer = true) {
  const result = Number(value);
  if (!text(value) || !Number.isFinite(result) || result < min || result > 1e9 ||
      (integer && !Number.isSafeInteger(result))) throw new Error(label + ' ไม่ถูกต้อง');
  return result;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}
function unique(state, entries, reference) {
  if (!reference || entries.some(entry => entry.id === reference) ||
      state.stockMovements.some(entry => entry.referenceId === reference)) throw new Error('เอกสารนี้ถูกบันทึกแล้ว');
}

function movement(state, product, location, change, type, context) {
  const before = product[field[location]];
  const after = before + change;
  if (!Number.isSafeInteger(after)) throw new Error('จำนวนคงเหลือเกินขีดจำกัด');
  product[field[location]] = after;
  product.stockVersions[location]++;
  const entry = {
    id: context.movementId ?? id('MOV'), productId: product.id, productName: product.name, location, type,
    before, change, after, unitCost: Object.hasOwn(context, 'unitCost') ? context.unitCost : product.averageCost,
    unit: state.categories.find(category => category.id === product.category)?.account,
    costKnown: product.costKnown ?? product.averageCost > 0,
    referenceId: context.reference, relatedId: context.relatedId || null, reason: context.reason || '',
    actor: context.actor, at: context.now, lots: context.lots ?? []
  };
  state.stockMovements.push(entry);
  if (after < 0) discrepancy(state, product, location, context, 'ยอดคงเหลือติดลบ', entry.id);
  return entry;
}

function discrepancy(state, product, location, context, reason, movementId = null) {
  state.stockDiscrepancies.push({
    id: id('DISC'), productId: product.id, location, quantity: product[field[location]], movementId,
    referenceId: context.reference, actor: context.actor, at: context.now, reason
  });
}

function addLot(state, product, location, quantity, context, source = {}) {
  // Receipts and transfers first cover units previously sold with a negative balance.
  const available = quantity - Math.min(quantity, Math.max(0, -product[field[location]]));
  if (!available) return;
  state.stockLots.push({
    id: id('LOT'), productId: product.id, location, quantity: available, expiryDate: source.expiryDate || '',
    receivedAt: source.receivedAt ?? context.now, referenceId: source.referenceId ?? context.reference,
    originLotId: source.originLotId ?? source.id ?? null
  });
}

function lotsAt(state, productId, location) {
  return state.stockLots.filter(lot => lot.productId === productId && lot.location === location && lot.quantity > 0);
}
function fefo(first, second) {
  return (first.expiryDate || '9999-12-31').localeCompare(second.expiryDate || '9999-12-31') ||
    first.receivedAt - second.receivedAt;
}
function takeLots(lots, quantity) {
  const taken = [];
  for (const lot of lots.sort(fefo)) {
    if (quantity <= 0) break;
    const used = Math.min(quantity, lot.quantity);
    lot.quantity -= used;
    quantity -= used;
    taken.push({ ...lot, quantity: used });
  }
  return taken;
}
function putLots(state, product, location, lots) {
  let debt = Math.max(0, -product[field[location]]);
  for (const lot of lots) {
    const covered = Math.min(debt, lot.quantity);
    debt -= covered;
    if (lot.quantity > covered) {
      state.stockLots.push({ ...lot, id: id('LOT'), location, quantity: lot.quantity - covered, originLotId: lot.originLotId ?? lot.id });
    }
  }
}

export function initializeInventory(state) {
  if (state.inventoryVersion === 1) return state;
  state.inventoryVersion = 1;
  state.stockLots = [];
  state.stockMovements = [];
  state.stockReceivings = [];
  state.stockTransfers = [];
  state.stockAdjustments = [];
  state.stockCounts = [];
  state.stockDiscrepancies = [];
  state.inventoryAudit = [];
  state.inventoryImports = [];
  state.suppliers = [];
  state.inventorySettings = { adjustmentThreshold: null };
  state.categories.forEach((category, index) => Object.assign(category, { sortOrder: index + 1, isActive: true }));
  for (const product of state.products) {
    const opening = Number.isSafeInteger(product.stock) ? product.stock : 0;
    Object.assign(product, {
      sku: product.id, stock: 0, reserveStock: 0, averageCost: 0, costKnown: false, baseUnit: 'ชิ้น',
      conversions: [], expiryAlertDays: 7, isActive: true, image: '', createdAt: null, updatedAt: null,
      stockVersions: { front: 0, reserve: 0 }
    });
    if (opening) {
      // Stable IDs across reads until the first post-migration write persists the snapshot.
      const context = { reference: 'OPEN-' + product.id, actor: 'migration', now: null, reason: 'ยอดสต็อกเดิม' };
      if (opening > 0) {
        addLot(state, product, 'front', opening, context);
        state.stockLots.at(-1).id = 'LOT-' + context.reference;
      }
      const entry = movement(state, product, 'front', opening, 'opening', context);
      if (opening < 0) {
        Object.assign(state.stockDiscrepancies.at(-1), { id: 'DISC-' + context.reference, movementId: context.reference });
      }
      entry.id = context.reference;
    }
  }
  return state;
}

// Keep the existing stock field and receipt format. Historical movements retain their location.
export function consolidateInventory(state) {
  state.inventorySettings.consolidated = true;
  for (const product of state.products) {
    if (!product.reserveStock) continue;
    const reserve = product.reserveStock;
    const total = product.stock + reserve;
    const reference = `POOL-${product.id}-${product.stockVersions.reserve}`;
    const context = { reference, actor: 'migration', now: null, reason: 'รวมยอดหน้าร้านและคลังสำรอง' };
    for (const lot of lotsAt(state, product.id, 'reserve')) lot.location = 'front';
    const lots = lotsAt(state, product.id, 'front');
    const excess = lots.reduce((sum, lot) => sum + lot.quantity, 0) - Math.max(0, total);
    if (excess > 0) takeLots(lots, excess);
    movement(state, product, 'reserve', -reserve, 'consolidate', { ...context, movementId: reference + '-OUT' });
    movement(state, product, 'front', reserve, 'consolidate', { ...context, movementId: reference + '-IN' });
  }
  return state;
}

function audit(state, entity, identifier, before, after, actor, now) {
  state.inventoryAudit.push({
    id: id('AUD'), entity, identifier, before: before ? structuredClone(before) : null,
    after: structuredClone(after), actor, at: now
  });
}

export function saveCategory(state, input, actor, now) {
  requireOperator(actor);
  const original = input.id ? categoryFor(state, input.id) : null;
  const label = text(input.label);
  if (!label || state.categories.some(cat => cat.id !== input.id && cat.label.toLowerCase() === label.toLowerCase())) {
    throw new Error('กรุณากรอกชื่อหมวดหมู่ใหม่ที่ไม่ซ้ำ');
  }
  const sortOrder = number(input.sortOrder, 'ลำดับหมวดหมู่');
  const account = input.account;
  if (!['food', 'boardgame'].includes(account)) throw new Error('กรุณาเลือกฝั่งรายได้');
  const changes = { label, sortOrder, account, isActive: input.isActive !== false };
  const result = original ?? { id: id('CAT'), icon: '📦' };
  audit(state, 'category', result.id, original, { ...result, ...changes }, actor, now);
  Object.assign(result, changes);
  if (!original) state.categories.push(result);
  return result;
}

function productValues(state, input, productId) {
  const sku = text(input.sku);
  const name = text(input.name);
  const barcode = text(input.barcode);
  const baseUnit = text(input.baseUnit);
  if (!sku || !name || !baseUnit) throw new Error('กรุณากรอก SKU ชื่อสินค้า และหน่วยหลัก');
  if (barcode && !/^[\x20-\x7e]{1,48}$/.test(barcode)) throw new Error('บาร์โค้ดรองรับอักขระ ASCII ไม่เกิน 48 ตัว');
  for (const [key, value] of [['sku', sku], ['barcode', barcode]]) {
    if (value && state.products.some(p => p.id !== productId && p[key]?.toLowerCase() === value.toLowerCase())) {
      throw new Error(key === 'sku' ? 'SKU ซ้ำ' : 'บาร์โค้ดซ้ำ');
    }
  }
  categoryFor(state, input.category);
  const price = scale(number(input.price, 'ราคาขาย', 0, false), 2);
  const lowThreshold = number(input.lowThreshold, 'จำนวนขั้นต่ำ');
  const expiryAlertDays = number(input.expiryAlertDays, 'วันแจ้งเตือน');
  const conversions = (input.conversions ?? []).map(unit => ({
    unit: text(unit.unit), factor: number(unit.factor, 'อัตราแปลงหน่วย', 2)
  }));
  const unitNames = [baseUnit, ...conversions.map(unit => unit.unit)].map(unit => unit.toLowerCase());
  if (unitNames.some(unit => !unit) || new Set(unitNames).size !== unitNames.length) throw new Error('ชื่อหน่วยแปลงต้องไม่ซ้ำ');
  const image = text(input.image);
  if (image && !/^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(image)) {
    throw new Error('กรุณาเลือกรูป JPEG, PNG, WebP หรือ GIF');
  }
  return { sku, name, barcode, baseUnit, category: input.category, price, lowThreshold, expiryAlertDays,
    conversions, isActive: input.isActive !== false, image };
}

function auditProductValue(product) {
  if (!product) return null;
  const { image, stock, reserveStock, stockVersions, averageCost, ...data } = product;
  return { ...data, image: image ? 'มีรูปภาพ' : 'ไม่มีรูปภาพ' };
}

export function saveProduct(state, input, actor, now) {
  requireOperator(actor);
  const original = input.editId ? getInventoryProduct(state, input.editId) : null;
  const productId = original?.id || text(input.id) || id('P');
  if (!original && state.products.some(product => product.id.toLowerCase() === productId.toLowerCase())) {
    throw new Error('รหัสสินค้าซ้ำ');
  }
  const values = productValues(state, input, original?.id);
  const product = original ?? {
    id: productId, stock: 0, reserveStock: 0, averageCost: 0, costKnown: false, createdAt: now, stockVersions: { front: 0, reserve: 0 }
  };
  const before = auditProductValue(original);
  const previousImage = original?.image || '';
  Object.assign(product, values, { updatedAt: now });
  const after = auditProductValue(product);
  // Preserve image changes in the audit without repeating the same data on every price edit.
  if (previousImage !== product.image || !original) {
    if (before) before.image = previousImage;
    after.image = product.image;
  }
  audit(state, 'product', product.id, before, after, actor, now);
  if (!original) state.products.unshift(product);
  return product;
}

export function setProductArchived(state, productId, archived, actor, now) {
  requireOperator(actor);
  const product = getInventoryProduct(state, productId);
  if (Boolean(product.isArchived) === archived) return product;
  const before = { isArchived: Boolean(product.isArchived) };
  Object.assign(product, { isArchived: archived, updatedAt: now });
  audit(state, 'product', product.id, before, { isArchived: archived }, actor, now);
  return product;
}

export function makeBarcode(state) {
  let candidate;
  do { candidate = 'WO' + crypto.randomUUID().slice(0, 8).toUpperCase(); }
  while (state.products.some(product => product.barcode?.toUpperCase() === candidate));
  return candidate;
}

function supplierFor(state, supplier, actor, now) {
  if (supplier.id) {
    const found = state.suppliers.find(item => item.id === supplier.id);
    if (!found) throw new Error('ไม่พบ Supplier');
    return found;
  }
  const name = text(supplier.name);
  if (!name) throw new Error('กรุณาระบุ Supplier');
  if (state.suppliers.some(item => item.name.toLowerCase() === name.toLowerCase())) throw new Error('Supplier มีอยู่แล้ว กรุณาเลือกรายการเดิม');
  const result = { id: id('SUP'), name, phone: text(supplier.phone), contact: text(supplier.contact), note: text(supplier.note) };
  state.suppliers.push(result);
  audit(state, 'supplier', result.id, null, result, actor, now);
  return result;
}

export function receiveStock(state, input, actor, now) {
  requireOperator(actor);
  unique(state, state.stockReceivings, input.id);
  if (!input.items.length) throw new Error('กรุณาเพิ่มรายการรับสินค้า');
  const receivedDate = text(input.receivedDate) || shopDateTime(now).date;
  if (!validDate(receivedDate) || receivedDate > shopDateTime(now).date) throw new Error('วันที่รับสินค้าไม่ถูกต้อง');
  const entries = input.items.map(item => {
    const product = getInventoryProduct(state, item.productId);
    requireLocation(item.location);
    const conversion = [{ unit: product.baseUnit, factor: 1 }, ...product.conversions].find(unit => unit.unit === item.unit);
    if (!conversion || conversion.factor !== item.factor) throw new Error('หน่วยรับสินค้าเปลี่ยนแล้ว กรุณาเลือกใหม่');
    const quantity = number(item.quantity, 'จำนวนรับ', 1);
    const baseQuantity = number(quantity * conversion.factor, 'จำนวนหน่วยหลัก', 1);
    const packageCost = text(item.packageCost) ? number(item.packageCost, 'ราคาทุนต่อหน่วยรับ', 0, false) : null;
    const expiryDate = text(item.expiryDate);
    if (expiryDate && !validDate(expiryDate)) throw new Error('วันหมดอายุไม่ถูกต้อง');
    return { productId: product.id, productName: product.name, location: item.location, unit: conversion.unit,
      factor: conversion.factor, quantity, baseQuantity, packageCost, totalCost: packageCost === null ? null : scale(quantity * packageCost, 2), expiryDate };
  });
  const supplier = supplierFor(state, input.supplier, actor, now);
  const context = { actor, now, reference: input.id, reason: text(input.note) };
  const starting = new Map();
  for (const item of entries) {
    const product = getInventoryProduct(state, item.productId);
    if (!starting.has(product.id)) {
      starting.set(product.id, { total: product.stock + product.reserveStock, cost: product.averageCost,
        negative: product.stock < 0 || product.reserveStock < 0, received: 0, value: 0,
        known: product.stock + product.reserveStock === 0 || (product.costKnown ?? product.averageCost > 0) });
    }
    const basis = starting.get(product.id);
    if (item.totalCost !== null) {
      basis.received += item.baseQuantity;
      basis.value += item.totalCost;
    } else basis.known = false;
  }
  for (const [productId, basis] of starting) {
    const product = getInventoryProduct(state, productId);
    product.costKnown = !basis.negative && basis.known;
    if (basis.negative) {
      for (const location of Object.keys(locations)) {
        if (product[field[location]] < 0) discrepancy(state, product, location, context, 'รับเข้าขณะยอดเดิมติดลบ คงราคาทุนเดิมรอตรวจนับ');
      }
    } else if (basis.received) {
      product.averageCost = scale((basis.total * basis.cost + basis.value) / (basis.total + basis.received));
    }
  }
  for (const item of entries) {
    const product = getInventoryProduct(state, item.productId);
    const basis = starting.get(product.id);
    Object.assign(item, { averageCostBefore: basis.cost, averageCostAfter: product.averageCost, costDeferred: basis.negative });
    const lotCount = state.stockLots.length;
    addLot(state, product, item.location, item.baseQuantity, context, { expiryDate: item.expiryDate });
    movement(state, product, item.location, item.baseQuantity, 'receiving', {
      ...context, unitCost: item.totalCost === null ? null : scale(item.totalCost / item.baseQuantity), lots: state.stockLots.slice(lotCount).map(lot => ({ ...lot }))
    });
  }
  const receipt = { id: input.id, supplierId: supplier.id, supplierName: supplier.name, items: entries, receivedDate,
    totalCost: entries.some(item => item.totalCost !== null) ? scale(entries.reduce((sum, item) => sum + (item.totalCost ?? 0), 0), 2) : null,
    evidence: input.evidence || null,
    note: context.reason, receivedAt: now, receivedBy: actor };
  state.stockReceivings.push(receipt);
  return receipt;
}

export function receiveCombinedStock(state, input, actor, now) {
  const name = text(input.source);
  const supplier = state.suppliers.find(entry => entry.name.toLowerCase() === name.toLowerCase());
  const items = input.items.map(item => {
    const product = getInventoryProduct(state, item.productId);
    return { ...item, location: 'front', ...(item.unit ? {} : { unit: product.baseUnit, factor: 1 }) };
  });
  return receiveStock(state, { ...input, items, supplier: supplier ? { id: supplier.id } : { name } }, actor, now);
}

export function transferStock(state, input, actor, now) {
  requireOperator(actor);
  unique(state, state.stockTransfers, input.id);
  requireLocation(input.from);
  requireLocation(input.to);
  if (input.from === input.to || !input.items.length) throw new Error('กรุณาเลือกคลังปลายทางต่างจากต้นทางและเพิ่มสินค้า');
  const planned = new Map();
  for (const item of input.items) {
    const product = getInventoryProduct(state, item.productId);
    const qty = number(item.quantity, 'จำนวนย้าย', 1) + (planned.get(product.id) || 0);
    if (qty > product[field[input.from]]) throw new Error('ยอดต้นทางไม่พอสำหรับ ' + product.name);
    planned.set(product.id, qty);
  }
  const context = { actor, now, reference: input.id, reason: text(input.note) };
  for (const [productId, quantity] of planned) {
    const product = getInventoryProduct(state, productId);
    const moved = takeLots(lotsAt(state, productId, input.from), quantity);
    putLots(state, product, input.to, moved);
    movement(state, product, input.from, -quantity, 'transferOut', { ...context, lots: moved });
    movement(state, product, input.to, quantity, 'transferIn', { ...context, lots: moved });
  }
  const record = { id: input.id, from: input.from, to: input.to, items: [...planned].map(([productId, quantity]) => ({ productId, quantity })),
    note: context.reason, actor, at: now };
  state.stockTransfers.push(record);
  return record;
}

export function productStockStatus(state, product, date) {
  const total = product.stock + product.reserveStock;
  const lots = state.stockLots.filter(lot => lot.productId === product.id && lot.quantity > 0 && lot.expiryDate);
  const days = expiry => (Date.parse(expiry) - Date.parse(date)) / 86400000;
  return {
    total, negative: product.stock < 0 || product.reserveStock < 0, out: total <= 0,
    low: total > 0 && total <= product.lowThreshold, refill: product.stock <= 0 && product.reserveStock > 0,
    expiring: lots.some(lot => days(lot.expiryDate) >= 0 && days(lot.expiryDate) <= product.expiryAlertDays),
    expired: lots.some(lot => lot.expiryDate < date)
  };
}

export function inventorySummary(state, date) {
  const result = { all: 0, low: 0, out: 0, negative: 0, refill: 0, expiring: 0, expired: 0, value: 0,
    pending: state.stockAdjustments.filter(item => item.status === 'pending').length };
  for (const product of state.products) {
    const status = productStockStatus(state, product, date);
    if (!product.isArchived) {
      result.all++;
      for (const key of ['low', 'out', 'negative', 'refill', 'expiring', 'expired']) result[key] += Number(status[key]);
    }
    result.value += (Math.max(0, product.stock) + Math.max(0, product.reserveStock)) * product.averageCost;
  }
  result.value = scale(result.value, 2);
  return result;
}

export function saleAvailability(state, product, quantity, date) {
  const lots = lotsAt(state, product.id, 'front');
  const expired = lots.filter(lot => lot.expiryDate && lot.expiryDate < date).reduce((sum, lot) => sum + lot.quantity, 0);
  const eligible = product.stock - expired;
  return { eligible, expired, short: quantity > eligible, blocked: expired > 0 && quantity > eligible };
}

export function recordInventorySale(state, lines, receipt, actor, allowShort) {
  requireOperator(actor);
  const products = lines.filter(line => line.kind === 'product');
  if (!products.length) return;
  unique(state, state.salesHistory, receipt.id);
  if (new Set(products.map(line => line.id)).size !== products.length) throw new Error('มีสินค้าซ้ำในบิล');
  const date = shopDateTime(receipt.at).date;
  const planned = products.map(line => {
    const product = getInventoryProduct(state, line.id);
    if (!isSellable(state, product)) throw new Error(product.name + ' ถูกปิดการขาย');
    const quantity = number(line.qty, 'จำนวนขาย', 1);
    const available = saleAvailability(state, product, quantity, date);
    if (available.blocked) throw new Error(product.name + ' มีล็อตหมดอายุและจำนวนที่ขายได้ไม่พอ');
    if (available.short && !allowShort) throw new Error('กรุณายืนยันคำเตือนสต็อกไม่เพียงพอก่อนรับเงิน');
    return { line, product, quantity, available };
  });
  for (const { line, product, quantity, available } of planned) {
    const lots = takeLots(lotsAt(state, product.id, 'front').filter(lot => !lot.expiryDate || lot.expiryDate >= date), quantity);
    const entry = movement(state, product, 'front', -quantity, 'sale', {
      actor, now: receipt.at, reference: receipt.id, lots, reason: available.short ? 'ยืนยันขายเมื่อสต็อกไม่พอ' : ''
    });
    line.unitCost = entry.unitCost;
    line.costKnown = entry.costKnown;
    line.stockMovementId = entry.id;
  }
}

export function setAdjustmentThreshold(state, value, actor, now) {
  if (!mayConfigure(actor)) throw new Error('เฉพาะ Owner และ IT Administrator ที่ตั้งเกณฑ์ได้');
  const threshold = text(value) ? scale(number(value, 'เกณฑ์อนุมัติ', 0, false), 2) : null;
  const before = { ...state.inventorySettings };
  state.inventorySettings.adjustmentThreshold = threshold;
  audit(state, 'settings', 'adjustment-threshold', before, state.inventorySettings, actor, now);
}

function checkSnapshots(state, items) {
  for (const item of items) {
    const product = getInventoryProduct(state, item.productId);
    if (product.stockVersions[item.location] !== item.version || product[field[item.location]] !== item.before) {
      throw new Error(`${product.name} มียอดเคลื่อนไหวหลังเริ่มรายการ กรุณาตรวจนับหรือสร้างรายการใหม่`);
    }
  }
}

function adjustmentItem(state, input, type, relatedId) {
  const product = getInventoryProduct(state, input.productId);
  requireLocation(input.location);
  const before = product[field[input.location]];
  const raw = Number(input.change);
  if (!Number.isSafeInteger(raw) || raw === 0 || Math.abs(raw) > 1e9) throw new Error('กรุณาระบุจำนวนที่ปรับ');
  if (input.version !== undefined && (input.version !== product.stockVersions[input.location] || input.before !== before)) {
    throw new Error(product.name + ' มียอดเคลื่อนไหวหลังเปิดรายการ กรุณาโหลดข้อมูลใหม่');
  }
  const loss = ['damage', 'expired', 'free', 'lost'].includes(type);
  if ((loss && raw > 0) || (raw < 0 && before + raw < 0)) throw new Error('จำนวนปรับลดเกินยอดหรือขัดกับประเภทที่เลือก');

  const lot = input.lotId && lotsAt(state, product.id, input.location).find(entry => entry.id === input.lotId);
  if (input.lotId && (!lot || raw >= 0 || -raw > lot.quantity)) throw new Error('จำนวนล็อตไม่พอสำหรับการปรับ');
  if (type === 'expired' && (!lot?.expiryDate || lot.expiryDate >= input.today)) throw new Error('กรุณาเลือกล็อตที่หมดอายุแล้ว');
  if (type === 'free') {
    const candidates = lot ? [lot] : lotsAt(state, product.id, input.location);
    const valid = candidates.filter(item => !item.expiryDate || item.expiryDate >= input.today);
    if (valid.reduce((sum, item) => sum + item.quantity, 0) < -raw) throw new Error('สินค้าในล็อตที่ยังไม่หมดอายุไม่พอสำหรับแจก');
  }

  const related = relatedId && state.stockMovements.find(entry => entry.id === relatedId);
  if (relatedId && related?.productId !== product.id) throw new Error('ไม่พบรายการอ้างอิงของสินค้านี้');
  if (type === 'return') {
    if (!related || related.type !== 'sale' || raw < 1) throw new Error('กรุณาอ้างอิงรายการขายและระบุจำนวนสินค้าที่รับคืนจริง');
    const returned = state.stockMovements.filter(entry => entry.type === 'return' && entry.relatedId === related.id)
      .reduce((sum, entry) => sum + entry.change, 0);
    if (returned + raw > -related.change) throw new Error('จำนวนคืนเกินจำนวนที่ขาย');
  }
  const originalExpiry = type === 'return' ? related.lots.map(entry => entry.expiryDate).filter(Boolean).sort()[0] : '';
  return { productId: product.id, location: input.location, before, change: raw, after: before + raw,
    version: product.stockVersions[input.location], unitCost: type === 'return' ? related.unitCost : product.averageCost,
    lotId: lot?.id || '', expiryDate: originalExpiry || '', relatedId: related?.id || '' };
}

function applyAdjustment(state, record, actor, now) {
  checkSnapshots(state, record.items);
  const entries = record.items.map(item => {
    if (state.inventorySettings.consolidated && item.location === 'reserve') {
      throw new Error('รวมคลังแล้ว กรุณาปฏิเสธรายการนี้และตรวจนับยอดรวมใหม่');
    }
    const current = adjustmentItem(state, { ...item, today: shopDateTime(now).date }, record.type, item.relatedId);
    if (current.unitCost !== item.unitCost) throw new Error('ราคาทุนเปลี่ยนหลังส่งอนุมัติ กรุณาสร้างรายการใหม่');
    return current;
  });
  for (const item of entries) {
    const product = getInventoryProduct(state, item.productId);
    const context = { reference: record.id, relatedId: item.relatedId, reason: record.reason, actor, now, unitCost: item.unitCost };
    let lots;
    if (item.change > 0) {
      addLot(state, product, item.location, item.change, context, { expiryDate: item.expiryDate });
    } else {
      const date = shopDateTime(now).date;
      const candidates = lotsAt(state, product.id, item.location).filter(lot =>
        (record.type !== 'free' || !lot.expiryDate || lot.expiryDate >= date) &&
        (!item.lotId || lot.id === item.lotId));
      lots = takeLots(candidates, -item.change);
    }
    movement(state, product, item.location, item.change, record.type, { ...context, lots });
  }
  record.status = 'completed';
  record.completedAt = now;
  if (record.countId) {
    const count = state.stockCounts.find(entry => entry.id === record.countId);
    Object.assign(count, { status: 'completed', completedAt: now });
  }
}

export function requestAdjustment(state, input, actor, now) {
  requireOperator(actor);
  unique(state, state.stockAdjustments, input.id);
  const reason = text(input.reason);
  if (!reason || !adjustmentTypes.includes(input.type) || !input.items.length) throw new Error('กรุณาระบุประเภท รายการ และเหตุผล');
  const items = input.items.map(entry =>
    adjustmentItem(state, { ...entry, today: shopDateTime(now).date }, input.type, text(input.relatedId)));
  if (new Set(items.map(entry => entry.productId + ':' + entry.location)).size !== items.length) throw new Error('กรุณารวมยอดของสินค้าในคลังเดียวกัน');
  const totalCost = scale(items.reduce((sum, item) => sum + Math.abs(item.change) * item.unitCost, 0));
  const threshold = state.inventorySettings.adjustmentThreshold;
  const auto = threshold !== null && totalCost <= threshold;
  const record = { id: input.id, countId: input.countId || null, type: input.type, reason, items, totalCost,
    threshold, evidence: input.evidence || null, status: 'pending', requestedBy: actor, createdAt: now };
  if (auto) applyAdjustment(state, record, actor, now);
  state.stockAdjustments.push(record);
  audit(state, 'adjustment', record.id, null, { status: record.status, totalCost }, actor, now);
  return record;
}

export function decideAdjustment(state, adjustmentId, approved, note, actor, now) {
  if (!mayApprove(actor)) throw new Error('บัญชีนี้ไม่มีสิทธิ์อนุมัติ');
  const entry = state.stockAdjustments.find(record => record.id === adjustmentId);
  if (!entry || entry.status !== 'pending') throw new Error('รายการนี้ถูกดำเนินการแล้ว');
  if (!approved && !text(note)) throw new Error('กรุณาระบุเหตุผลที่ปฏิเสธ');
  if (approved) {
    applyAdjustment(state, entry, actor, now);
  } else {
    entry.status = 'rejected';
    if (entry.countId) state.stockCounts.find(count => count.id === entry.countId).status = 'rejected';
  }
  Object.assign(entry, { decision: approved ? 'approved' : 'rejected', decidedBy: actor, decidedAt: now, decisionNote: text(note) });
  if (approved) Object.assign(entry, { approvedBy: actor, approvedAt: now });
  audit(state, 'adjustment', entry.id, { status: 'pending' }, { status: entry.status, decision: entry.decision, note: entry.decisionNote }, actor, now);
  return entry;
}

export function startStockCount(state, input, actor, now) {
  requireOperator(actor);
  unique(state, state.stockCounts, input.id);
  const selectedLocations = input.location === 'all' ? Object.keys(locations) : [input.location];
  selectedLocations.forEach(requireLocation);
  const selectedProducts = input.productIds && new Set(input.productIds);
  const products = state.products.filter(product =>
    (!input.category || product.category === input.category) && (!input.productId || product.id === input.productId) &&
    (!selectedProducts || selectedProducts.has(product.id)));
  if (!products.length) throw new Error('ไม่พบสินค้าที่จะตรวจนับ');
  const items = products.flatMap(product => selectedLocations.map(location => ({
    productId: product.id, location, before: product[field[location]], version: product.stockVersions[location]
  })));
  const result = { id: input.id, items, status: 'draft', createdAt: now, countedBy: actor };
  state.stockCounts.push(result);
  return result;
}

export function finishStockCount(state, reference, quantities, reason, actor, now) {
  requireOperator(actor);
  const count = state.stockCounts.find(item => item.id === reference);
  if (!count || count.status !== 'draft') throw new Error('ปิดรายการตรวจนับนี้แล้ว');
  checkSnapshots(state, count.items);
  if (quantities.length !== count.items.length) throw new Error('กรุณากรอกจำนวนจริงทุกรายการ');
  const results = count.items.map((item, index) => {
    const counted = number(quantities[index], 'จำนวนตรวจนับ');
    return { ...item, counted, change: counted - item.before };
  });
  const items = results.filter(item => item.change);
  if (items.length) {
    const adjustment = requestAdjustment(state, { id: 'ADJ-' + count.id, countId: count.id, type: 'count', items, reason }, actor, now);
    count.status = adjustment.status;
    count.adjustmentId = adjustment.id;
  } else {
    count.status = 'completed';
    count.completedAt = now;
  }
  count.items = results;
  count.countedBy = actor;
  count.submittedAt = now;
  return count;
}

export function discardStockCount(state, reference, actor, now) {
  requireOperator(actor);
  const count = state.stockCounts.find(item => item.id === reference);
  if (!count || count.status !== 'draft') throw new Error('ปิดรายการตรวจนับนี้แล้ว');
  Object.assign(count, { status: 'cancelled', cancelledBy: actor, cancelledAt: now });
  return count;
}

export function recordCombinedCount(state, input, actor, now) {
  const items = input.items ?? [input];
  const quantities = new Map(items.map(item => [item.productId, number(item.counted, 'จำนวนตรวจนับ')]));
  if (!items.length || quantities.size !== items.length) throw new Error('กรุณาระบุสินค้าแต่ละรายการเพียงครั้งเดียว');
  checkSnapshots(state, items.map(item => ({ ...item, location: 'front' })));
  if (items.some(item => getInventoryProduct(state, item.productId).isArchived)) {
    throw new Error('มีสินค้าที่ถูกลบออกจากรายการ กรุณาเอาออกก่อนบันทึกยอดตรวจนับ');
  }
  const count = startStockCount(state, { id: input.id, location: 'front', productIds: [...quantities.keys()] }, actor, now);
  finishStockCount(state, count.id, count.items.map(item => quantities.get(item.productId)), text(input.reason) || 'ตรวจนับยอดรวม', actor, now);
  if (count.status === 'pending' && mayApprove(actor)) {
    decideAdjustment(state, count.adjustmentId, true, 'ยืนยันยอดตรวจนับ', actor, now);
  }
  return count;
}

export const productImportFields = {
  id: ['รหัสสินค้า', 'productid', 'product id', 'id'],
  sku: ['SKU', 'sku'],
  barcode: ['บาร์โค้ด', 'barcode'],
  name: ['ชื่อสินค้า', 'name', 'product name'],
  category: ['หมวดหมู่', 'category', 'categoryid', 'category id'],
  price: ['ราคาขาย', 'price', 'sellingprice', 'selling price'],
  averageCost: ['ราคาทุน', 'averagecost', 'cost', 'average cost'],
  stock: ['จำนวนหน้าร้าน', 'stock', 'front', 'front stock'],
  reserveStock: ['จำนวนคลังสำรอง', 'reservestock', 'reserve stock'],
  baseUnit: ['หน่วยหลัก', 'baseunit', 'base unit', 'unit', 'หน่วยสินค้า'],
  conversions: ['อัตราแปลงหน่วย', 'conversions', 'conversion rate', 'conversionrate'],
  lowThreshold: ['จำนวนขั้นต่ำ', 'lowthreshold', 'low stock threshold', 'lowstockthreshold'],
  expiryAlertDays: ['วันแจ้งเตือน', 'expiryalertdays', 'expiry alert days'],
  isActive: ['เปิดขาย', 'isactive', 'active']
};

export function parseConversions(value) {
  return text(value).split(/[\n;]+/).filter(part => part.trim()).map(part => {
    const [unit, factor, extra] = part.split('=');
    if (!unit?.trim() || !factor?.trim() || extra !== undefined) throw new Error('ระบุหน่วยแปลงในรูปแบบ ลัง=24');
    return { unit: unit.trim(), factor: factor.trim() };
  });
}

export function previewProductImport(state, rows, mapping) {
  const used = Object.values(mapping).filter(index => index >= 0);
  if (new Set(used).size !== used.length) throw new Error('แต่ละช่องต้องจับคู่คนละคอลัมน์');
  for (const key of ['sku', 'name', 'category', 'price', 'baseUnit']) if (!(mapping[key] >= 0)) {
    throw new Error('กรุณาจับคู่คอลัมน์ SKU ชื่อสินค้า หมวดหมู่ ราคาขาย และหน่วยหลัก');
  }
  const scoped = { products: [...state.products], categories: state.categories };
  return rows.flatMap((row, index) => {
    if (!row.some(value => text(value))) return [];
    const read = key => text(row[mapping[key]]);
    const result = { row: index + 2, name: read('name'), sku: read('sku') };
    try {
      const productId = read('id');
      const category = state.categories.find(item => item.id.toLowerCase() === read('category').toLowerCase() ||
        item.label.toLowerCase() === read('category').toLowerCase());
      if (!category) throw new Error('ไม่พบหมวดหมู่ในระบบ');
      if (productId && scoped.products.some(product => product.id?.toLowerCase() === productId.toLowerCase())) throw new Error('รหัสสินค้าซ้ำ');
      const active = read('isActive').toLowerCase();
      if (active && !['true', 'false', '1', '0'].includes(active)) throw new Error('สถานะเปิดขายรองรับ true/false หรือ 1/0');
      const values = productValues(scoped, {
        name: result.name, sku: result.sku, category: category.id, baseUnit: read('baseUnit'), barcode: read('barcode'),
        price: read('price'), conversions: parseConversions(read('conversions')), lowThreshold: read('lowThreshold') || '0',
        expiryAlertDays: read('expiryAlertDays') || '7', isActive: !['false', '0'].includes(active)
      });
      const product = { id: productId, ...values, stock: number(read('stock') || '0', 'จำนวนหน้าร้าน'),
        reserveStock: number(read('reserveStock') || '0', 'จำนวนคลังสำรอง'),
        averageCost: scale(number(read('averageCost') || '0', 'ราคาทุน', 0, false)), costKnown: Boolean(read('averageCost')) };
      scoped.products.push(product);
      return { ...result, product };
    } catch (error) {
      return { ...result, error: error.message };
    }
  });
}

export function importProducts(state, reference, rows, mapping, actor, now, expected) {
  requireOperator(actor);
  unique(state, state.inventoryImports, reference);
  const preview = previewProductImport(state, rows, mapping);
  if (expected && JSON.stringify(expected) !== JSON.stringify(preview)) throw new Error('ข้อมูลคลังเปลี่ยนแล้ว กรุณาตรวจตัวอย่างใหม่');
  const accepted = preview.filter(row => row.product);
  if (!accepted.length) throw new Error('ไม่มีรายการที่นำเข้าได้');
  for (const { product: input } of accepted) {
    const product = saveProduct(state, input, actor, now);
    product.averageCost = input.averageCost;
    product.costKnown = input.costKnown;
    const consolidated = state.inventorySettings.consolidated;
    for (const location of consolidated ? ['front'] : Object.keys(locations)) {
      const quantity = consolidated ? input.stock + input.reserveStock : input[field[location]];
      if (!quantity) continue;
      const context = { actor, now, reference, reason: 'นำเข้ายอดเปิดคลัง' };
      addLot(state, product, location, quantity, context);
      movement(state, product, location, quantity, 'opening', context);
    }
  }
  state.inventoryImports.push({ id: reference, count: accepted.length, rejected: preview.length - accepted.length, actor, at: now });
  return preview;
}
