import { shopDateTime } from '../domain/membership.mjs';
import {
  locations, movementLabels, adjustmentTypes, mayApprove, mayConfigure, productStockStatus, inventorySummary,
  saveProduct, saveCategory, makeBarcode, receiveStock, transferStock, startStockCount, finishStockCount,
  discardStockCount, requestAdjustment, decideAdjustment, setAdjustmentThreshold, productImportFields,
  previewProductImport, importProducts, parseConversions
} from '../domain/inventory.mjs';
import { html } from './membership.mjs';
import { readImport } from './tabular-files.mjs';
import { drawBarcode } from './barcode.mjs';

const tabs = { catalog: 'รายการสินค้า', receiving: 'รับสินค้าเข้า', transfer: 'ย้ายสต็อก',
  count: 'ตรวจนับและปรับสต็อก', history: 'ประวัติคลังสินค้า' };
const statuses = { low: 'ใกล้หมด', out: 'หมดสต็อก', negative: 'สต็อกติดลบ', refill: 'เติมหน้าร้าน',
  expiring: 'ใกล้หมดอายุ', expired: 'มีล็อตหมดอายุ', inactive: 'ปิดขาย' };
const decisions = { pending: 'รออนุมัติ', completed: 'เสร็จสิ้น', rejected: 'ปฏิเสธ', draft: 'กำลังตรวจนับ', cancelled: 'ยกเลิก' };
const amount = value => Number(value).toLocaleString('th-TH', { maximumFractionDigits: 6 });
const money = value => '฿' + amount(value);
const timestamp = time => time ? new Intl.DateTimeFormat('th-TH', {
  timeZone: 'Asia/Bangkok', dateStyle: 'medium', timeStyle: 'short'
}).format(time) : '—';
const today = () => shopDateTime(Date.now()).date;
const option = (key, label, selected) => `<option value="${html(key)}"${key === selected ? ' selected' : ''}>${html(label)}</option>`;
const options = (entries, selected) => Object.entries(entries).map(([key, label]) => option(key, label, selected)).join('');
const input = (name, label, value = '', attributes = '') => `<label class="field-label">${label}<input name="${name}" value="${html(value)}" ${attributes}></label>`;
const select = (name, label, contents) => `<label class="field-label">${label}<select name="${name}">${contents}</select></label>`;
const button = (id, label, css = 'btn-ghost') => `<button type="button" id="${id}" class="${css}">${label}</button>`;
const submit = label => `<button type="submit" class="btn-green">${label}</button>`;
const field = (form, name) => form.elements.namedItem(name);
const value = (form, name) => field(form, name)?.value ?? '';
const newId = prefix => prefix + '-' + crypto.randomUUID();
const csvCell = value => {
  let string = String(value ?? '');
  if (typeof value === 'string' && /^[\s\uFEFF]*[=+\-@]/.test(string)) string = "'" + string;
  return '"' + string.replaceAll('"', '""') + '"';
};

function downloadCsv(name, rows) {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n')],
    { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function readAttachment(file, imageOnly = false) {
  if (!file) return null;
  const types = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  if (!imageOnly) types.push('application/pdf');
  if (file.size > 400 * 1024 || !types.includes(file.type)) throw new Error('เลือกไฟล์ภาพหรือ PDF ที่รองรับ ขนาดไม่เกิน 400 KB');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, data: reader.result });
    reader.onerror = () => reject(new Error('อ่านไฟล์แนบไม่ได้'));
    reader.readAsDataURL(file);
  });
}

function evidenceLink(evidence) {
  return evidence ? `<a class="inventory-file" href="${html(evidence.data)}" download="${html(evidence.name)}">${html(evidence.name)}</a>` : '—';
}

export function createInventoryUI({ getState, getRole, transact, showToast, closeModal, roles, normalizeBarcode }) {
  const $ = id => document.getElementById(id);
  const root = $('inventory-view');
  const body = $('modal-body');
  const actor = role => roles[role]?.name ?? (role === 'migration' ? 'ย้ายข้อมูลเดิม' : role);
  let activeTab = 'catalog';
  const filters = { q: '', category: '', status: '', sort: 'name' };
  const ledger = { q: '', location: '', type: '', role: '', from: '', to: '', mode: 'movements' };
  let adjustmentFilter = '';

  root.innerHTML = `<div class="kpi-grid" id="inventory-kpis"></div>
    <div class="hub-tabs" id="inventory-tabs" role="group" aria-label="เมนูคลังสินค้า">
      ${Object.entries(tabs).map(([id, label]) => `<button type="button" class="hub-tab" data-stock-tab="${id}">${label}</button>`).join('')}
    </div><div class="card inventory-panel" id="inventory-panel"></div>`;
  const panel = $('inventory-panel');

  function showModal(title, content, wide = true) {
    $('modal-title').textContent = title;
    $('modal-status').textContent = 'คลังสินค้า';
    $('modal-status').className = 'status-badge playing';
    body.innerHTML = content;
    body.closest('.modal').classList.toggle('members-dialog', wide);
    $('tag-modal').hidden = false;
    body.querySelector('[data-inventory-close]').onclick = closeModal;
  }

  const closeButton = '<button type="button" class="btn-ghost" data-inventory-close>ปิด</button>';
  function guardForm(form, action, after, { close = false } = {}) {
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const control = form.querySelector('[type=submit]');
      if (control.disabled) return;
      const error = form.querySelector('[data-form-error]');
      if (error) error.hidden = true;
      control.disabled = true;
      try {
        const result = await action(form);
        if (close && form.isConnected) closeModal();
        after?.(result);
      } catch (failure) {
        if (error) {
          error.hidden = false;
          error.textContent = failure.message;
        }
        showToast(failure.message);
      } finally {
        control.disabled = false;
      }
    });
  }

  const formError = '<p class="inventory-problem" role="alert" data-form-error hidden></p>';
  function modalForm(title, fields, label, save, after) {
    showModal(title, `<form class="inventory-form" id="inventory-dialog-form">${fields}${formError}
      <div class="modal-actions">${submit(label)}${closeButton}</div></form>`);
    const form = $('inventory-dialog-form');
    guardForm(form, save, after, { close: true });
    return form;
  }

  function updateKpis() {
    const summary = inventorySummary(getState(), today());
    $('inventory-kpis').innerHTML = [
      ['all', 'สินค้าทั้งหมด'], ['low', 'สินค้าใกล้หมด'], ['out', 'สินค้าหมด'],
      ['value', 'มูลค่าสต็อก'], ['expiring', 'สินค้าใกล้หมดอายุ']
    ].map(([key, label]) => `<button type="button" class="kpi-card" data-stock-kpi="${key}" aria-pressed="${activeTab === 'catalog' && filters.status === (['all','value'].includes(key) ? '' : key)}">
      <span>${label}</span><strong>${key === 'value' ? money(summary[key]) : amount(summary[key])}</strong></button>`).join('');
  }

  function setTab(tab) {
    activeTab = tab;
    render();
  }

  function jump(filter) {
    filters.q = '';
    filters.category = '';
    filters.status = ['all', 'value'].includes(filter) ? '' : filter;
    adjustmentFilter = filter === 'pending' ? 'pending' : '';
    setTab(filter === 'pending' ? 'count' : 'catalog');
  }

  root.addEventListener('click', event => {
    const tab = event.target.closest('[data-stock-tab]');
    const kpi = event.target.closest('[data-stock-kpi]');
    if (tab) { adjustmentFilter = ''; setTab(tab.dataset.stockTab); }
    if (kpi) jump(kpi.dataset.stockKpi);
  });

  function render() {
    updateKpis();
    root.querySelectorAll('[data-stock-tab]').forEach(button => {
      button.classList.toggle('active', button.dataset.stockTab === activeTab);
      button.setAttribute('aria-pressed', String(button.dataset.stockTab === activeTab));
    });
    const sections = { catalog: renderCatalog, receiving: renderReceiving, transfer: renderTransfer,
      count: renderCounts, history: renderHistory };
    sections[activeTab]();
  }

  function categoryOptions(selected, empty) {
    const categories = [...getState().categories].sort((a, b) => a.sortOrder - b.sortOrder);
    return (empty !== undefined ? option('', empty, selected) : '') + categories.map(category =>
      option(category.id, category.label + (category.isActive ? '' : ' (ปิด)'), selected)).join('');
  }

  function productOptions(selected, empty = 'เลือกสินค้า') {
    return option('', empty, selected) + getState().products.slice().sort((a, b) => a.name.localeCompare(b.name, 'th'))
      .map(product => option(product.id, `${product.name} · ${product.sku}`, selected)).join('');
  }

  function inventoryStatuses(state, product) {
    const status = productStockStatus(state, product, today());
    return { ...status, inactive: !product.isActive || !state.categories.find(cat => cat.id === product.category)?.isActive };
  }
  function badges(status) {
    return Object.entries(statuses).filter(([key]) => status[key]).map(([key, label]) =>
      `<span class="status-badge inventory-badge ${['out','negative','expired','inactive'].includes(key) ? 'checkout' : 'warning'}">${label}</span>`).join('') ||
      '<span class="status-badge free">ปกติ</span>';
  }

  function filteredProducts() {
    const state = getState();
    const query = filters.q.trim().toLowerCase();
    return state.products.filter(product =>
      (!filters.category || product.category === filters.category) &&
      (!filters.status || inventoryStatuses(state, product)[filters.status]) &&
      (!query || [product.name, product.barcode, product.sku, product.id].some(value => value?.toLowerCase().includes(query))))
      .sort((a, b) => filters.sort === 'stock' ? a.stock + a.reserveStock - b.stock - b.reserveStock :
        filters.sort === 'update' ? (b.updatedAt ?? 0) - (a.updatedAt ?? 0) : a.name.localeCompare(b.name, 'th'));
  }

  function renderCatalog() {
    panel.innerHTML = `<div class="inventory-actions">${button('inventory-add','เพิ่มสินค้า','btn-primary')}
      ${button('inventory-categories','จัดการหมวดหมู่')}${button('inventory-import','นำเข้าข้อมูล')}${button('inventory-export','ส่งออก CSV')}</div>
      <div class="inventory-filters">
        ${input('catalog-query', 'ค้นหาสินค้า', filters.q, 'type="search" autocomplete="off" placeholder="ชื่อสินค้า, SKU หรือบาร์โค้ด"')}
        ${select('catalog-category','หมวดหมู่',categoryOptions(filters.category,'ทุกหมวดหมู่'))}
        ${select('catalog-status','สถานะ',options({ '': 'ทุกสถานะ', ...statuses }, filters.status))}
        ${select('catalog-sort','เรียงตาม',options({ name: 'ชื่อสินค้า', stock: 'ยอดคงเหลือน้อยก่อน', update: 'แก้ไขล่าสุด' }, filters.sort))}
      </div><div class="table-wrap" tabindex="0" aria-label="ตารางรายการสินค้า"><table class="inventory-catalog">
      <thead><tr><th>สินค้า / SKU</th><th>บาร์โค้ด / หมวดหมู่</th><th>ราคาขาย</th><th>ทุนเฉลี่ย</th>
      <th>หน้าร้าน</th><th>คลังสำรอง</th><th>รวม</th><th>ขั้นต่ำ</th><th>สถานะ</th><th>จัดการ</th></tr></thead>
      <tbody id="inventory-products"></tbody></table></div>`;
    const controls = { q: 'query', category: 'category', status: 'status', sort: 'sort' };
    for (const [key, name] of Object.entries(controls)) {
      const control = panel.querySelector(`[name="catalog-${name}"]`);
      control.addEventListener(name === 'query' ? 'input' : 'change', () => {
        filters[key] = control.value;
        drawCatalogRows();
        updateKpis();
      });
      if (name === 'query') control.addEventListener('keydown', event => {
        if (event.key !== 'Enter') return;
        const normalized = normalizeBarcode(control.value, getState().products);
        if (normalized !== control.value) { control.value = normalized; filters.q = normalized; drawCatalogRows(); }
      });
    }
    $('inventory-add').onclick = () => productForm();
    $('inventory-categories').onclick = openCategories;
    $('inventory-import').onclick = openImport;
    $('inventory-export').onclick = () => exportCatalog(filteredProducts());
    drawCatalogRows();
  }

  function drawCatalogRows() {
    const state = getState();
    $('inventory-products').innerHTML = filteredProducts().map(product => `<tr>
      <td><strong>${html(product.name)}</strong><br><small>${html(product.sku)}</small></td>
      <td>${html(product.barcode || '—')}<br><small>${html(state.categories.find(cat => cat.id === product.category)?.label)}</small></td>
      <td>${money(product.price)}</td><td>${money(product.averageCost)}</td>
      <td>${amount(product.stock)}</td><td>${amount(product.reserveStock)}</td><td>${amount(product.stock + product.reserveStock)} ${html(product.baseUnit)}</td>
      <td>${amount(product.lowThreshold)}</td><td>${badges(inventoryStatuses(state, product))}</td>
      <td><button type="button" class="row-btn" data-inventory-product="${html(product.id)}">รายละเอียด</button></td></tr>`).join('') ||
      '<tr><td colspan="10">ไม่พบสินค้า</td></tr>';
    $('inventory-products').querySelectorAll('[data-inventory-product]').forEach(button => {
      button.onclick = () => productDetail(button.dataset.inventoryProduct);
    });
  }

  function productDetail(productId) {
    const state = getState();
    const product = state.products.find(entry => entry.id === productId);
    if (!product) return;
    const lots = state.stockLots.filter(lot => lot.productId === productId && lot.quantity > 0).sort((a,b) =>
      (a.expiryDate || '9999').localeCompare(b.expiryDate || '9999'));
    showModal(product.name, `<div class="inventory-details">
      <div>${product.image ? `<img class="inventory-thumb" src="${html(product.image)}" alt="">` : ''}
        ${badges(inventoryStatuses(state, product))}</div>
      <div>${html(product.id)} · SKU ${html(product.sku)} · บาร์โค้ด ${html(product.barcode || '—')}</div>
      <div>ราคาขาย ${money(product.price)} · ทุนเฉลี่ย ${money(product.averageCost)} · หน่วย ${html(product.baseUnit)}</div>
      <div>หน้าร้าน ${amount(product.stock)} · คลังสำรอง ${amount(product.reserveStock)} · รวม ${amount(product.stock + product.reserveStock)}
        · ขั้นต่ำ ${amount(product.lowThreshold)} · แจ้งก่อนหมดอายุ ${amount(product.expiryAlertDays)} วัน</div>
      <div>สร้าง ${timestamp(product.createdAt)} · แก้ไข ${timestamp(product.updatedAt)}</div>
      <div>${product.conversions.map(unit => `1 ${html(unit.unit)} = ${amount(unit.factor)} ${html(product.baseUnit)}`).join(' · ')}</div>
      <strong>ล็อตคงเหลือ · เรียงตามวันหมดอายุ (FEFO)</strong>
      <table><thead><tr><th>ล็อต / อ้างอิง</th><th>คลัง</th><th>จำนวน</th><th>หมดอายุ</th></tr></thead>
        <tbody>${lots.map(lot => `<tr><td>${html(lot.id)}<br><small>${html(lot.referenceId)}</small></td><td>${locations[lot.location]}</td>
          <td>${amount(lot.quantity)}</td><td>${html(lot.expiryDate || '—')} ${lot.expiryDate && lot.expiryDate < today() ? '<span class="status-badge checkout">หมดอายุ</span>' : ''}</td></tr>`).join('') ||
          '<tr><td colspan="4">ไม่มีล็อตคงเหลือ</td></tr>'}</tbody></table>
      </div><div class="modal-actions">${button('inventory-edit','แก้ไขสินค้า','btn-primary')}
      ${product.barcode ? button('inventory-label','ฉลากบาร์โค้ด') : ''}${button('inventory-product-history','ดูประวัติสินค้า')}${closeButton}</div>`);
    $('inventory-edit').onclick = () => productForm(product.id);
    if ($('inventory-label')) $('inventory-label').onclick = () => barcodeLabel(product.name, product.barcode);
    $('inventory-product-history').onclick = () => {
      closeModal();
      ledger.q = product.id;
      ledger.mode = 'movements';
      setTab('history');
    };
  }

  function barcodeLabel(name, code, back) {
    showModal('ฉลากบาร์โค้ด', `<strong>${html(name)}</strong><canvas class="inventory-barcode" id="inventory-label-canvas" aria-label="Code 128 ${html(code)}"></canvas>
      <div class="modal-actions">${button('inventory-print','พิมพ์ฉลาก','btn-primary')}${back ? button('inventory-label-back','กลับ') : ''}${closeButton}</div>`, false);
    drawBarcode($('inventory-label-canvas'), code);
    $('inventory-print').onclick = () => {
      document.body.classList.add('inventory-print');
      const clearPrint = () => document.body.classList.remove('inventory-print');
      window.addEventListener('afterprint', clearPrint, { once: true });
      try { window.print(); }
      catch (error) { clearPrint(); showToast(error.message); }
    };
    if (back) $('inventory-label-back').onclick = back;
  }

  function productForm(productId) {
    const original = getState().products.find(product => product.id === productId);
    const form = modalForm(original ? 'แก้ไขสินค้า' : 'เพิ่มสินค้า', `
      ${input('name','ชื่อสินค้า',original?.name,'type="text" required maxlength="120"')}
      <div class="inventory-row">${input('sku','SKU',original?.sku,'type="text" required maxlength="48"')}
        ${select('category','หมวดหมู่',categoryOptions(original?.category))}</div>
      <div class="inventory-row">${input('barcode','บาร์โค้ด · พิมพ์หรือสแกน',original?.barcode,'type="text" maxlength="48" autocomplete="off"')}
        ${button('inventory-generate','สร้างรหัสร้าน')}${button('inventory-preview-barcode','ดูตัวอย่าง')}</div>
      <canvas class="inventory-barcode" id="inventory-barcode-preview" hidden></canvas>
      <div class="inventory-row">${input('price','ราคาขาย (บาท)',original?.price ?? '0','type="number" required min="0" step="0.01"')}
        ${input('baseUnit','หน่วยหลัก',original?.baseUnit ?? 'ชิ้น','type="text" required maxlength="24"')}</div>
      <div class="inventory-row">${input('lowThreshold','จำนวนขั้นต่ำ',original?.lowThreshold ?? '5','type="number" required min="0"')}
        ${input('expiryAlertDays','แจ้งเตือนก่อนหมดอายุ (วัน)',original?.expiryAlertDays ?? '7','type="number" required min="0"')}</div>
      ${input('conversions','หน่วยแปลง (คั่นด้วย ;)',original?.conversions.map(unit => unit.unit+'='+unit.factor).join('; '),'type="text" placeholder="ลัง=24; แพ็ก=6"')}
      <div class="inventory-row"><label class="field-label">รูปสินค้า<input name="image" type="file" accept="image/jpeg,image/png,image/webp,image/gif"></label>
        ${select('clearImage','รูปเดิม',options({ keep: 'เก็บรูปเดิม', remove: 'เอารูปเดิมออก' }))}</div>
      ${select('isActive','สถานะการขาย',options({ yes:'เปิดขาย', no:'ปิดขาย' }, original?.isActive === false ? 'no' : 'yes'))}
      ${original ? `<p class="inventory-note">ทุนเฉลี่ย ${money(original.averageCost)} · เปลี่ยนจากรายการรับเข้า</p>` : ''}`,
      'บันทึกสินค้า', async form => {
        const picture = await readAttachment(field(form, 'image').files[0], true);
        return transact(state => {
          const current = state.products.find(product => product.id === productId);
          if (original && current?.updatedAt !== original.updatedAt) throw new Error('สินค้าเพิ่งถูกแก้ไข กรุณาเปิดใหม่');
          return saveProduct(state, {
            editId: productId, name: value(form,'name'), sku: value(form,'sku'), category: value(form,'category'),
            barcode: value(form,'barcode'), price: value(form,'price'), baseUnit: value(form,'baseUnit'),
            lowThreshold: value(form,'lowThreshold'), expiryAlertDays: value(form,'expiryAlertDays'),
            conversions: parseConversions(value(form,'conversions')), isActive: value(form,'isActive') === 'yes',
            image: picture?.data ?? (value(form,'clearImage') === 'keep' ? current?.image : '')
          }, getRole(), Date.now());
        });
      }, product => { render(); showToast('บันทึกสินค้า ' + product.name + ' แล้ว'); });
    const barcode = field(form,'barcode');
    $('inventory-generate').onclick = () => { barcode.value = makeBarcode(getState()); $('inventory-preview-barcode').click(); };
    $('inventory-preview-barcode').onclick = () => {
      try { drawBarcode($('inventory-barcode-preview'), barcode.value.trim()); $('inventory-barcode-preview').hidden = false; }
      catch (error) { showToast(error.message); }
    };
    barcode.onkeydown = event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      barcode.value = normalizeBarcode(barcode.value, getState().products);
      $('inventory-preview-barcode').click();
    };
  }

  function openCategories() {
    showModal('หมวดหมู่สินค้า', `<div class="inventory-documents">${getState().categories.slice().sort((a,b) => a.sortOrder-b.sortOrder).map(category =>
      `<div class="inventory-card"><strong>${html(category.label)}</strong> · ลำดับ ${amount(category.sortOrder)}
        · ${category.isActive ? 'เปิด' : 'ปิด'} <button class="row-btn" data-edit-category="${html(category.id)}">แก้ไข</button></div>`).join('')}
      </div><div class="modal-actions">${button('inventory-new-category','เพิ่มหมวดหมู่','btn-primary')}${closeButton}</div>`);
    body.querySelectorAll('[data-edit-category]').forEach(button => button.onclick = () => categoryForm(button.dataset.editCategory));
    $('inventory-new-category').onclick = () => categoryForm();
  }

  function categoryForm(categoryId) {
    const original = getState().categories.find(category => category.id === categoryId);
    modalForm(original ? 'แก้ไขหมวดหมู่' : 'เพิ่มหมวดหมู่', `
      ${input('label','ชื่อหมวดหมู่',original?.label,'type="text" required maxlength="70"')}
      ${input('sortOrder','ลำดับ',original?.sortOrder ?? getState().categories.length + 1,'type="number" min="0" required')}
      ${select('account','ฝั่งรายได้',options({ food:'อาหาร / เครื่องดื่ม', boardgame:'บอร์ดเกม / การ์ด' }, original?.account))}
      ${select('isActive','สถานะ',options({ yes:'เปิด', no:'ปิด' }, original?.isActive === false ? 'no' : 'yes'))}`,
    'บันทึกหมวดหมู่', form => transact(state => {
      if (original && JSON.stringify(state.categories.find(category => category.id === categoryId)) !== JSON.stringify(original)) {
        throw new Error('หมวดหมู่เพิ่งถูกแก้ไข กรุณาเปิดใหม่');
      }
      return saveCategory(state, {
        id: categoryId, label: value(form,'label'), sortOrder: value(form,'sortOrder'), account: value(form,'account'),
        isActive: value(form,'isActive') === 'yes'
      }, getRole(), Date.now());
    }), () => { render(); openCategories(); showToast('บันทึกหมวดหมู่แล้ว'); });
  }

  function lineEditor(form, create, setup) {
    const container = form.querySelector('[data-stock-lines]');
    const add = () => {
      const line = document.createElement('div');
      line.className = 'inventory-card stock-line';
      line.innerHTML = create() + '<button type="button" class="row-btn" data-remove-line>เอารายการออก</button>';
      line.querySelector('[data-remove-line]').onclick = () => { if (container.children.length > 1) line.remove(); };
      container.append(line);
      setup?.(line);
    };
    form.querySelector('[data-add-line]').onclick = add;
    add();
    return () => [...container.children];
  }
  const lineValue = (line, name) => line.querySelector(`[name="${name}"]`).value;

  function renderReceiving() {
    const reference = newId('REC');
    panel.innerHTML = `<div class="card-head"><h3>เอกสารรับสินค้า</h3></div><div class="inventory-flow">
      <form id="inventory-receiving-form" class="inventory-form">
      <div class="inventory-row">
        ${input('receivedDate','วันที่รับ',today(),'type="date" required')}
        ${select('supplier','Supplier',option('','เพิ่ม Supplier ใหม่') + getState().suppliers.map(s => option(s.id,s.name)).join(''))}
      </div><div class="inventory-row" data-new-supplier>
        ${input('supplierName','ชื่อ Supplier','','type="text" required')}
        ${input('phone','เบอร์โทร','','type="tel"')}${input('contact','ช่องทางติดต่อ','','type="text"')}
        ${input('supplierNote','หมายเหตุ Supplier','','type="text"')}
      </div><div data-stock-lines></div><div class="inventory-actions"><button type="button" class="btn-ghost" data-add-line>เพิ่มรายการ</button></div>
      <div class="inventory-row">${input('note','หมายเหตุเอกสาร','','type="text"')}
        <label class="field-label">หลักฐานการซื้อ (ภาพ/PDF ไม่เกิน 400 KB)<input type="file" name="evidence" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"></label></div>
      ${formError}<div>${submit('ยืนยันรับสินค้า')}</div></form></div>`;
    const form = $('inventory-receiving-form');
    field(form,'supplier').onchange = () => {
      const hide = Boolean(value(form,'supplier'));
      form.querySelector('[data-new-supplier]').hidden = hide;
      field(form,'supplierName').required = !hide;
    };
    const list = lineEditor(form, () => `<div class="inventory-row">
      ${select('productId','สินค้า',productOptions())}${select('unit','หน่วยรับ',option('','เลือกสินค้าก่อน'))}
      ${input('quantity','จำนวนรับ',1,'type="number" min="1" required')}
      ${input('packageCost','ทุนต่อหน่วยรับ (บาท)',0,'type="number" min="0" step="0.01" required')}
      </div><div class="inventory-row">${select('location','คลังปลายทาง',options(locations, 'reserve'))}
      ${input('expiryDate','วันหมดอายุ','','type="date"')}<p class="inventory-totals" data-receiving-total aria-live="polite"></p></div>`,
    line => {
      const productControl = line.querySelector('[name=productId]');
      const unit = line.querySelector('[name=unit]');
      productControl.required = true;
      const loadUnits = () => {
        const product = getState().products.find(entry => entry.id === productControl.value);
        unit.innerHTML = product ? [ { unit: product.baseUnit, factor: 1 }, ...product.conversions ]
          .map(item => `<option value="${html(item.unit)}" data-factor="${item.factor}">${html(item.unit)} × ${item.factor}</option>`).join('') :
          option('','เลือกสินค้าก่อน');
      };
      const update = () => {
        const qty = Number(lineValue(line,'quantity'));
        const cost = Number(lineValue(line,'packageCost'));
        const factor = Number(unit.selectedOptions[0]?.dataset.factor || 0);
        line.querySelector('[data-receiving-total]').textContent = `${amount(qty * factor)} หน่วยหลัก · ทุนรวม ${money(qty * cost)}`;
      };
      productControl.addEventListener('change', () => { loadUnits(); update(); });
      line.addEventListener('input', update);
      line.addEventListener('change', update);
      update();
    });
    guardForm(form, async form => {
      const items = list().map(line => ({
        productId: lineValue(line,'productId'), unit: lineValue(line,'unit'),
        factor: Number(line.querySelector('[name=unit]').selectedOptions[0]?.dataset.factor),
        quantity: lineValue(line,'quantity'), packageCost: lineValue(line,'packageCost'),
        location: lineValue(line,'location'), expiryDate: lineValue(line,'expiryDate')
      }));
      const evidence = await readAttachment(field(form,'evidence').files[0]);
      return transact(state => receiveStock(state, {
        id: reference, items, evidence, note: value(form,'note'), receivedDate: value(form,'receivedDate'),
        supplier: { id: value(form,'supplier'), name: value(form,'supplierName'), phone: value(form,'phone'),
          contact: value(form,'contact'), note: value(form,'supplierNote') }
      }, getRole(), Date.now()));
    }, receipt => { render(); showToast('รับสินค้าแล้ว · ' + receipt.id); receivingDetail(receipt); });
  }

  function receivingDetail(receipt) {
    showModal('ใบรับสินค้า', `<p>${html(receipt.id)} · ${html(receipt.supplierName)} · ${html(receipt.receivedDate)} · ${html(actor(receipt.receivedBy))}</p>
      <p class="inventory-note">หลักฐาน ${evidenceLink(receipt.evidence)} · ${html(receipt.note || '—')}</p>
      <div class="inventory-documents">${receipt.items.map(item => `<div class="inventory-card"><strong>${html(item.productName)}</strong>
      · ${amount(item.quantity)} ${html(item.unit)} × ${amount(item.factor)} = ${amount(item.baseQuantity)} หน่วยหลัก
      · ${locations[item.location]} · ${money(item.totalCost)}${item.expiryDate ? ' · หมดอายุ ' + html(item.expiryDate) : ''}
      ${item.averageCostBefore === undefined ? '' : `<br><small>ทุนเฉลี่ย ${money(item.averageCostBefore)} → ${money(item.averageCostAfter)}
        ${item.costDeferred ? '· รอตรวจสอบยอดติดลบ' : ''}</small>`}</div>`).join('')}</div>
      <p>รวม ${money(receipt.totalCost)}</p><div class="modal-actions">${closeButton}</div>`);
  }

  function renderTransfer() {
    const reference = newId('TRF');
    panel.innerHTML = `<div class="card-head"><h3>ย้ายสินค้าระหว่างคลัง</h3></div><div class="inventory-flow">
      <form class="inventory-form" id="inventory-transfer-form"><div class="inventory-row">
        ${select('from','คลังต้นทาง',options(locations,'reserve'))}${select('to','คลังปลายทาง',options(locations,'front'))}
      </div><div data-stock-lines></div><div class="inventory-actions"><button type="button" class="btn-ghost" data-add-line>เพิ่มรายการ</button></div>
      ${input('note','หมายเหตุ','','type="text"')}${formError}<div>${submit('ยืนยันย้ายสต็อก')}</div></form></div>`;
    const form = $('inventory-transfer-form');
    const list = lineEditor(form, () => `<div class="inventory-row">${select('productId','สินค้า',productOptions())}
      ${input('quantity','จำนวนหน่วยหลัก',1,'type="number" min="1" required')}
      <p class="inventory-note" data-transfer-balance></p></div>`, line => {
      const control = line.querySelector('[name=productId]');
      control.required = true;
      control.onchange = () => updateTransferBalance(line);
    });
    function updateTransferBalance(line) {
      const product = getState().products.find(entry => entry.id === lineValue(line,'productId'));
      const qty = value(form,'from') === 'front' ? product?.stock : product?.reserveStock;
      line.querySelector('[data-transfer-balance]').textContent = product ? `ต้นทาง ${amount(qty)} ${product.baseUnit}` : '';
    }
    field(form,'from').onchange = () => {
      field(form,'to').value = value(form,'from') === 'front' ? 'reserve' : 'front';
      list().forEach(updateTransferBalance);
    };
    guardForm(form, form => transact(state => transferStock(state, {
      id: reference, from: value(form,'from'), to: value(form,'to'), note: value(form,'note'),
      items: list().map(line => ({ productId: lineValue(line,'productId'), quantity: lineValue(line,'quantity') }))
    }, getRole(), Date.now())), record => { render(); showToast('ย้ายสต็อกแล้ว · ' + record.id); });
  }

  function renderCounts() {
    const state = getState();
    const counts = state.stockCounts.filter(entry => entry.status === 'draft').slice().reverse();
    const adjustments = state.stockAdjustments.filter(entry => !adjustmentFilter || entry.status === adjustmentFilter).slice().reverse();
    panel.innerHTML = `<div class="inventory-actions">${button('inventory-start-count','สร้างรายการตรวจนับ','btn-primary')}
      ${button('inventory-adjust','ปรับสต็อก')}${mayConfigure(getRole()) ? button('inventory-threshold','ตั้งเกณฑ์อนุมัติ') : ''}</div>
      <div class="inventory-flow"><p class="inventory-note">เกณฑ์ต่อเอกสาร ${state.inventorySettings.adjustmentThreshold === null ?
      'ยังไม่ได้ตั้ง รายการปรับส่งอนุมัติทั้งหมด' : money(state.inventorySettings.adjustmentThreshold)}</p>
      ${counts.length ? `<h3>รายการตรวจนับที่ยังเปิด</h3><div class="inventory-documents">${counts.map(count =>
        `<div class="inventory-card">${html(count.id)} · ${count.items.length} รายการ · ${timestamp(count.createdAt)}
        <button class="row-btn" data-open-count="${html(count.id)}">กรอกผลตรวจนับ</button></div>`).join('')}</div>` : ''}
      <h3>รายการปรับสต็อก</h3>
      <div class="inventory-filters">${select('adjustment-filter','สถานะ',options({ '':'ทั้งหมด', pending:'รออนุมัติ', completed:'เสร็จสิ้น', rejected:'ปฏิเสธ' }, adjustmentFilter))}</div>
      <div class="inventory-documents">${adjustments.map(entry => `<div class="inventory-card">
        <strong>${movementLabels[entry.type]} · ${money(entry.totalCost)}</strong>
        <span class="status-badge ${entry.status === 'completed' ? 'free' : entry.status === 'pending' ? 'warning' : 'checkout'}">${decisions[entry.status]}</span>
        <p class="inventory-note">${html(entry.reason)} · ${html(actor(entry.requestedBy))} · ${timestamp(entry.createdAt)}</p>
        <button class="row-btn" data-adjustment-detail="${html(entry.id)}">รายละเอียด</button>
      </div>`).join('') || '<p class="inventory-note">ไม่พบรายการปรับสต็อก</p>'}</div></div>`;
    $('inventory-start-count').onclick = countSetup;
    $('inventory-adjust').onclick = () => adjustmentForm();
    if ($('inventory-threshold')) $('inventory-threshold').onclick = () => modalForm('เกณฑ์อนุมัติปรับสต็อก',
      `${input('threshold','มูลค่าต่อเอกสาร (บาท)',state.inventorySettings.adjustmentThreshold,'type="number" min="0" step="0.01"')}
      <p class="inventory-note">เว้นว่างเพื่อส่งอนุมัติทุกเอกสาร</p>`, 'บันทึกเกณฑ์', form => transact(next =>
        setAdjustmentThreshold(next, value(form,'threshold'), getRole(), Date.now())),
      () => { render(); showToast('บันทึกเกณฑ์อนุมัติแล้ว'); });
    panel.querySelector('[name=adjustment-filter]').onchange = event => { adjustmentFilter = event.target.value; renderCounts(); };
    panel.querySelectorAll('[data-open-count]').forEach(button => button.onclick = () => countForm(button.dataset.openCount));
    panel.querySelectorAll('[data-adjustment-detail]').forEach(button => button.onclick = () => adjustmentDetail(button.dataset.adjustmentDetail));
  }

  function countSetup() {
    const reference = newId('CNT');
    modalForm('สร้างรายการตรวจนับ', `${select('location','คลัง',options({ all:'ทั้งสองคลัง', ...locations }))}
      ${select('category','หมวดหมู่',categoryOptions('', 'ทุกหมวดหมู่'))}
      ${select('productId','สินค้า',productOptions('', 'ทุกสินค้าในขอบเขต'))}`, 'เริ่มตรวจนับ', form => transact(state =>
        startStockCount(state, { id: reference, location: value(form,'location'), category: value(form,'category'),
          productId: value(form,'productId') }, getRole(), Date.now())), result => { render(); countForm(result.id); });
  }

  function countForm(countId) {
    const state = getState();
    const count = state.stockCounts.find(count => count.id === countId);
    const form = modalForm('กรอกผลตรวจนับ', `<p class="inventory-note">${html(count.id)} · ${timestamp(count.createdAt)}</p>
      <div class="inventory-count-table"><table><thead><tr><th>สินค้า / คลัง</th><th>ยอดก่อนนับ</th><th>นับได้จริง</th><th>ผลต่าง</th></tr></thead>
      <tbody>${count.items.map((item, index) => `<tr><td>${html(state.products.find(p=>p.id===item.productId)?.name)}
        <br><small>${locations[item.location]}</small></td><td>${amount(item.before)}</td>
        <td><input type="number" min="0" required aria-label="จำนวนจริงรายการที่ ${index+1}" data-count-input data-before="${item.before}"></td>
        <td data-count-delta>—</td></tr>`).join('')}</tbody></table></div>
      ${input('reason','เหตุผลเมื่อยอดต่าง','','type="text"')}
      <p class="inventory-note">หากมี Stock Movement หลังเปิดเอกสาร ให้ยกเลิกฉบับนี้แล้วตรวจนับใหม่</p>
      ${button('inventory-cancel-count','ยกเลิกเอกสารตรวจนับ','btn-danger')}`, 'บันทึกผลตรวจนับ',
    form => transact(next => finishStockCount(next,countId,[...form.querySelectorAll('[data-count-input]')].map(control => control.value),
      value(form,'reason'),getRole(),Date.now())), result => {
      render();
      showToast(result.status === 'pending' ? 'ส่งผลตรวจนับให้ผู้อนุมัติแล้ว' : 'บันทึกผลตรวจนับแล้ว');
    });
    form.querySelectorAll('[data-count-input]').forEach(control => {
      control.oninput = () => {
        control.closest('tr').querySelector('[data-count-delta]').textContent = control.value ? amount(Number(control.value)-Number(control.dataset.before)) : '—';
      };
    });
    $('inventory-cancel-count').onclick = async () => {
      try {
        await transact(state => discardStockCount(state, countId, getRole(), Date.now()));
        closeModal();
        render();
        showToast('ยกเลิกเอกสารตรวจนับแล้ว');
      } catch (error) { showToast(error.message); }
    };
  }

  function adjustmentForm(relatedMovement) {
    const reference = newId('ADJ');
    const form = modalForm('ปรับสต็อก', `
      ${select('productId','สินค้า',productOptions(relatedMovement?.productId))}
      ${select('location','คลัง',options(locations,relatedMovement?.location))}
      ${select('type','ประเภท',options(Object.fromEntries(adjustmentTypes.filter(key => key !== 'count').map(key => [key,movementLabels[key]])),
        relatedMovement?.type === 'sale' ? 'return' : relatedMovement ? 'correction' : 'damage'))}
      ${select('lotId','ล็อตที่ปรับลด',option('','เลือกลอตตามลำดับ FEFO'))}
      <div class="inventory-row">${input('change','จำนวนปรับ (+ เพิ่ม / − ลด)','','type="number" step="1" required')}
      <p id="inventory-adjust-calculation" class="inventory-note"></p></div>
      ${input('relatedId','รหัส Movement อ้างอิง (กรณีรับคืน/แก้ไขรายการเดิม)',relatedMovement?.id,'type="text"')}
      ${input('reason','เหตุผล','','type="text" required')}
      <label class="field-label">หลักฐาน (ภาพ/PDF ไม่เกิน 400 KB)<input type="file" name="evidence" accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"></label>`,
    'บันทึกการปรับ', async form => {
      const evidence = await readAttachment(field(form,'evidence').files[0]);
      return transact(state => requestAdjustment(state,{
        id:reference,type:value(form,'type'),reason:value(form,'reason'),relatedId:value(form,'relatedId'),evidence,
        items:[{productId:value(form,'productId'),location:value(form,'location'),change:value(form,'change'),lotId:value(form,'lotId'),...snapshot}]
      },getRole(),Date.now()));
    }, result => {
      closeModal();
      adjustmentFilter = '';
      setTab('count');
      showToast(result.status === 'pending' ? 'ส่งรายการขออนุมัติแล้ว' : 'ปรับสต็อกแล้ว');
    });
    let snapshot;
    field(form,'productId').required = true;
    const compute = () => {
      const delta = Number(value(form,'change')) || 0;
      const related = getState().stockMovements.find(item => item.id === value(form,'relatedId').trim());
      const cost = value(form,'type') === 'return' && related ? related.unitCost : snapshot?.cost ?? 0;
      $('inventory-adjust-calculation').textContent = snapshot ?
        `ก่อน ${amount(snapshot.before)} · หลัง ${amount(snapshot.before + delta)} · มูลค่า ${money(Math.abs(delta) * cost)}` : '';
    };
    const selectStock = () => {
      const product = getState().products.find(p => p.id === value(form,'productId'));
      const location = value(form,'location');
      snapshot = product ? { before: location === 'front' ? product.stock : product.reserveStock,
        version: product.stockVersions[location], cost: product.averageCost } : undefined;
      const lots = getState().stockLots.filter(lot => lot.productId === product?.id && lot.location === location && lot.quantity > 0);
      field(form,'lotId').innerHTML = option('','เลือกลอตตามลำดับ FEFO') + lots.map(lot =>
        option(lot.id, `${lot.id} · ${lot.expiryDate || 'ไม่ระบุวันหมดอายุ'} · ${amount(lot.quantity)}`)).join('');
      compute();
    };
    for (const name of ['location','productId']) field(form,name).onchange = selectStock;
    for (const name of ['change','relatedId','type']) field(form,name).oninput = compute;
    selectStock();
  }

  function adjustmentDetail(reference) {
    const state = getState();
    const entry = state.stockAdjustments.find(item => item.id === reference);
    showModal(movementLabels[entry.type], `<div class="inventory-documents">
      <p>${html(entry.id)} · ${decisions[entry.status]} · ${money(entry.totalCost)}</p>
      <p class="inventory-note">${html(entry.reason)} · ${html(actor(entry.requestedBy))} · ${timestamp(entry.createdAt)}<br>
      หลักฐาน ${evidenceLink(entry.evidence)}${entry.decidedAt ?
      `<br>${entry.decision === 'approved' ? 'อนุมัติ' : 'ปฏิเสธ'}โดย ${html(actor(entry.decidedBy))} · ${timestamp(entry.decidedAt)} · ${html(entry.decisionNote || '—')}` : ''}</p>
      ${entry.items.map(item => `<div class="inventory-card">${html(state.products.find(p=>p.id===item.productId)?.name)} · ${locations[item.location]}
      · ${amount(item.before)} → ${amount(item.after)} (${amount(item.change)}) · ทุน ${money(item.unitCost)}
      ${item.relatedId ? ' · อ้างอิง ' + html(item.relatedId) : ''}</div>`).join('')}
      ${mayApprove(getRole()) && entry.status === 'pending' ? `<form class="inventory-form" id="inventory-decision">
        ${select('decision','ผลตรวจสอบ',options({approve:'อนุมัติและลงสต็อก', reject:'ปฏิเสธ'}))}
        ${input('note','หมายเหตุ (จำเป็นเมื่อปฏิเสธ)','','type="text"')}${formError}
        <div>${submit('บันทึกผลตรวจสอบ')}</div></form>` : ''}</div><div class="modal-actions">${closeButton}</div>`);
    if ($('inventory-decision')) guardForm($('inventory-decision'), form => transact(next => decideAdjustment(next,
      reference,value(form,'decision')==='approve',value(form,'note'),getRole(),Date.now())), result => {
      render();
      adjustmentDetail(reference);
      showToast(result.status === 'completed' ? 'อนุมัติและลงสต็อกแล้ว' : 'ปฏิเสธรายการแล้ว');
    });
  }

  function filteredMovements() {
    const query = ledger.q.toLowerCase().trim();
    return getState().stockMovements.filter(entry => {
      const date = entry.at ? shopDateTime(entry.at).date : '';
      return (!query || [entry.id, entry.productId, entry.productName, entry.referenceId, entry.relatedId].some(item => item?.toLowerCase().includes(query))) &&
        (!ledger.location || entry.location === ledger.location) && (!ledger.type || entry.type === ledger.type) &&
        (!ledger.role || entry.actor === ledger.role) && (!ledger.from || date >= ledger.from) && (!ledger.to || (date && date <= ledger.to));
    }).slice().reverse();
  }

  function renderHistory() {
    panel.innerHTML = `<div class="inventory-filters">${select('history-mode','ประเภทประวัติ',options({
      movements:'Stock Movement',receiving:'เอกสารรับสินค้า',counts:'เอกสารตรวจนับ',audit:'การแก้ไขข้อมูล',discrepancies:'รายการผิดปกติ',imports:'การนำเข้า'
    },ledger.mode))}</div>
    ${ledger.mode === 'movements' ? `<div class="inventory-filters">${input('history-q','สินค้า / อ้างอิง',ledger.q,'type="search"')}
       ${select('history-type','ประเภท Movement',options({'':'ทั้งหมด',...movementLabels},ledger.type))}
       ${select('history-location','คลัง',options({'':'ทุกคลัง',...locations},ledger.location))}
       ${select('history-role','ผู้ดำเนินการ',options({'':'ทุกคน',...Object.fromEntries(Object.keys(roles).map(role=>[role,actor(role)])),
       migration:'ย้ายข้อมูลเดิม'},ledger.role))}
       ${input('history-from','ตั้งแต่',ledger.from,'type="date"')}${input('history-to','ถึง',ledger.to,'type="date"')}
       ${button('inventory-export-movements','ส่งออก CSV')}</div>` : ''}
       <div id="inventory-history-data" class="table-wrap" tabindex="0" aria-label="ประวัติคลังสินค้า"></div>`;
    panel.querySelector('[name=history-mode]').onchange = event => { ledger.mode = event.target.value; renderHistory(); };
    if (ledger.mode === 'movements') {
      for (const key of ['q','type','location','role','from','to']) {
        panel.querySelector(`[name="history-${key}"]`).addEventListener(key === 'q' ? 'input' : 'change', event => {
          ledger[key] = event.target.value;
          drawHistory();
        });
      }
      $('inventory-export-movements').onclick = () => {
        downloadCsv('warox-stock-movements.csv', [
          ['movementId','productId','name','type','location','before','delta','after','unit cost','reference','related','reason','operator','timestamp'],
          ...filteredMovements().map(row => [row.id,row.productId,row.productName,row.type,row.location,row.before,row.change,row.after,row.unitCost,
            row.referenceId,row.relatedId,row.reason,row.actor,row.at ? new Date(row.at).toISOString() : ''])
        ]);
      };
    }
    drawHistory();
  }
  const table = (header, rows, css = '') => `<table class="${css}"><thead><tr>${header.map(label=>`<th>${label}</th>`).join('')}</tr></thead>
    <tbody>${rows.length ? rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('') :
    `<tr><td colspan="${header.length}">ไม่มีรายการ</td></tr>`}</tbody></table>`;
  function drawHistory() {
    const state = getState();
    const node = $('inventory-history-data');
    if (ledger.mode === 'movements') {
      node.innerHTML = table(['เวลา / ผู้ดำเนินการ','สินค้า','ประเภท / คลัง','ก่อน','เปลี่ยน','หลัง','ทุนต่อหน่วย','อ้างอิง / เหตุผล','ดำเนินการ'],
        filteredMovements().map(entry => [
          `${timestamp(entry.at)}<br><small>${html(actor(entry.actor))}</small>`, `${html(entry.productName)}<br><small>${html(entry.productId)}</small>`,
          `${movementLabels[entry.type]}<br><small>${locations[entry.location]}</small>`, amount(entry.before), amount(entry.change),
          amount(entry.after), money(entry.unitCost), `${html(entry.referenceId)}<br><small>${html(entry.id)}${entry.relatedId ? ' · ' + html(entry.relatedId) : ''}</small><br>${html(entry.reason)}`,
          `<button class="row-btn" data-related-movement="${html(entry.id)}">${entry.type==='sale' ? 'รับคืนจริง' : 'ลง Correction'}</button>`
        ]), 'inventory-ledger');
      node.querySelectorAll('[data-related-movement]').forEach(button => {
        button.onclick = () => adjustmentForm(state.stockMovements.find(entry => entry.id === button.dataset.relatedMovement));
      });
    } else if (ledger.mode === 'receiving') {
      node.innerHTML = table(['เอกสาร','Supplier','วันที่รับ','ทุนรวม','เปิดเอกสาร'],state.stockReceivings.slice().reverse().map(record => [
        html(record.id),html(record.supplierName),html(record.receivedDate),money(record.totalCost),
        `<button class="row-btn" data-receiving-doc="${html(record.id)}">รายละเอียด</button>`
      ]));
      node.querySelectorAll('[data-receiving-doc]').forEach(button => {
        button.onclick = () => receivingDetail(state.stockReceivings.find(entry => entry.id === button.dataset.receivingDoc));
      });
    } else if (ledger.mode === 'counts') {
      node.innerHTML = table(['เอกสาร','ผู้ตรวจนับ','สถานะ','วันที่','รายการ'],state.stockCounts.slice().reverse().map(record => [
        html(record.id), html(actor(record.countedBy)), decisions[record.status], timestamp(record.submittedAt || record.createdAt),
        `<button class="row-btn" data-count-document="${html(record.id)}">${record.items.length} รายการ</button>`
      ]));
      node.querySelectorAll('[data-count-document]').forEach(button => {
        button.onclick = () => {
          const record = state.stockCounts.find(entry => entry.id === button.dataset.countDocument);
          showModal('ผลตรวจนับ', `<p>${html(record.id)} · ${decisions[record.status]}</p>` +
            table(['สินค้า','คลัง','ยอดก่อนนับ','นับได้จริง','ผลต่าง'],record.items.map(item => [
              html(state.products.find(p=>p.id===item.productId)?.name),locations[item.location],amount(item.before),
              item.counted===undefined?'—':amount(item.counted),item.change===undefined?'—':amount(item.change)
            ])) + `<div class="modal-actions">${closeButton}</div>`);
        };
      });
    } else if (ledger.mode === 'audit') {
      const names = { product:'สินค้า',category:'หมวดหมู่',supplier:'Supplier',settings:'เกณฑ์อนุมัติ',adjustment:'การปรับสต็อก' };
      const labels = { name:'ชื่อสินค้า', label:'ชื่อหมวดหมู่', price:'ราคาขาย', sku:'SKU', barcode:'บาร์โค้ด', image:'รูปสินค้า',
        category:'หมวดหมู่', baseUnit:'หน่วยหลัก', conversions:'หน่วยแปลง', lowThreshold:'จำนวนขั้นต่ำ', expiryAlertDays:'วันแจ้งเตือน',
        isActive:'เปิดขาย', status:'สถานะ', sortOrder:'ลำดับ', account:'ฝั่งรายได้', adjustmentThreshold:'เกณฑ์อนุมัติ',
        decision:'ผลอนุมัติ', totalCost:'มูลค่ารวม', note:'หมายเหตุ', phone:'เบอร์โทร', contact:'ช่องทางติดต่อ' };
      const formatValue = value => {
        if (typeof value === 'string' && value.startsWith('data:image/')) return `<img class="inventory-thumb" src="${html(value)}" alt="รูปที่บันทึก">`;
        return value === null || value === undefined || value === '' ? '—' : html(typeof value === 'object' ? JSON.stringify(value) : value);
      };
      node.innerHTML = table(['เวลา / ผู้แก้ไข','รายการ','ข้อมูลที่เปลี่ยน'],state.inventoryAudit.slice().reverse().map(entry => [
        `${timestamp(entry.at)}<br>${html(actor(entry.actor))}`,`${names[entry.entity]}<br><small>${html(entry.identifier)}</small>`,
        Object.keys(entry.after).filter(key => labels[key] && JSON.stringify(entry.before?.[key]) !== JSON.stringify(entry.after[key]))
          .map(key => `<div>${labels[key]} · ${formatValue(entry.before?.[key])} → ${formatValue(entry.after[key])}</div>`).join('') || 'บันทึกข้อมูล'
      ]));
    } else if (ledger.mode === 'discrepancies') {
      node.innerHTML = table(['เวลา','สินค้า / คลัง','ยอดขณะเกิด','เหตุผล / อ้างอิง','ตรวจสอบ'],state.stockDiscrepancies.slice().reverse().map(entry => [
        timestamp(entry.at),`${html(state.products.find(p=>p.id===entry.productId)?.name)} · ${locations[entry.location]}`,amount(entry.quantity),
        `${html(entry.reason)}<br><small>${html(entry.referenceId)}</small>`,
        `<button class="row-btn" data-discrepancy-product="${html(entry.productId)}">ดูยอดปัจจุบัน</button>`
      ]));
      node.querySelectorAll('[data-discrepancy-product]').forEach(button => button.onclick = () => productDetail(button.dataset.discrepancyProduct));
    } else {
      node.innerHTML = table(['เอกสาร','เวลานำเข้า','ผู้นำเข้า','นำเข้าแล้ว','ข้ามรายการ'], state.inventoryImports.slice().reverse().map(entry =>
        [html(entry.id),timestamp(entry.at),html(actor(entry.actor)),amount(entry.count),amount(entry.rejected)]));
    }
  }

  function exportCatalog(products) {
    downloadCsv('warox-products.csv', [
      Object.keys(productImportFields),
      ...products.map(product => [
        product.id,product.sku,product.barcode,product.name,product.category,product.price,product.averageCost,
        product.stock,product.reserveStock,product.baseUnit,product.conversions.map(unit => unit.unit+'='+unit.factor).join('; '),
        product.lowThreshold,product.expiryAlertDays,product.isActive ? 'true' : 'false'
      ])
    ]);
  }

  function openImport() {
    showModal('นำเข้าสินค้า', `<label class="field-label">ไฟล์ CSV หรือ Excel<input id="inventory-file" type="file" accept=".csv,.xlsx"></label>
      <p class="inventory-note">ใช้แถวแรกเป็นชื่อคอลัมน์ และเลือกหมวดหมู่ที่มีอยู่ในระบบ เก็บ SKU และบาร์โค้ดเป็นข้อความเพื่อรักษาเลข 0 นำหน้า
      ไฟล์ที่ส่งออกจาก Google Sheets ใช้ได้ในรูป CSV หรือ XLSX</p>
      <div id="inventory-import-body"></div><div class="modal-actions">${closeButton}</div>`);
    const file = $('inventory-file');
    const content = $('inventory-import-body');
    let version = 0;
    file.onchange = async () => {
      const current = ++version;
      content.textContent = 'กำลังอ่านไฟล์…';
      try {
        const [headers,...rows] = await readImport(file.files[0]);
        if (current !== version || !file.isConnected) return;
        if (!headers?.length || !rows.length || rows.length > 5000 || headers.length > 100) {
          throw new Error('ต้องมีข้อมูลและหัวคอลัมน์ รองรับไม่เกิน 5,000 แถว 100 คอลัมน์');
        }
        content.innerHTML = `<div class="members-import-map">${Object.entries(productImportFields).map(([key,labels]) =>
          select(key,labels[0],option(-1,'ไม่ระบุ') + headers.map((header,index)=>option(index,`${index+1}. ${header}`)).join(''))).join('')}</div>
          <div id="inventory-import-preview"></div>`;
        const controls = [...content.querySelectorAll('select')];
        controls.forEach(control => {
          control.value = headers.findIndex(header => productImportFields[control.name].some(label =>
            label.toLowerCase() === String(header).trim().toLowerCase()));
          control.onchange = draw;
        });
        const preview = $('inventory-import-preview');
        const reference = newId('IMP');
        function draw() {
          try {
            const mapping = Object.fromEntries(controls.map(control => [control.name,Number(control.value)]));
            const inspected = previewProductImport(getState(),rows,mapping);
            preview.innerHTML = previewRows(inspected,false);
            $('inventory-import-submit').onclick = async event => {
              const save = event.currentTarget;
              save.disabled = true;
              try {
                const result = await transact(state => {
                  if (version !== current || !preview.isConnected) throw new Error('ปิดไฟล์นำเข้าแล้ว');
                  return importProducts(state,reference,rows,mapping,getRole(),Date.now(),inspected);
                });
                preview.innerHTML = previewRows(result,true);
                controls.forEach(control => control.disabled = true);
                render();
                showToast('นำเข้าสินค้าแล้ว');
              } catch (error) {
                showToast(error.message);
                if (preview.isConnected) draw();
              }
            };
          } catch (error) { preview.textContent = error.message; }
        }
        draw();
      } catch (error) {
        if (current === version && content.isConnected) content.textContent = error.message;
      }
    };
  }

  function previewRows(entries, imported) {
    const accepted = entries.filter(entry=>entry.product).length;
    return `<p class="inventory-note">${imported ? 'นำเข้าแล้ว' : 'นำเข้าได้'} ${accepted} รายการ · มีข้อผิดพลาด ${entries.length-accepted} รายการ</p>
      <div class="members-import-preview">${table(['แถว','สินค้า / SKU','หมวดหมู่ / บาร์โค้ด','ราคาขาย / ราคาทุน','หน้าร้าน / คลังสำรอง','ผลตรวจ'],entries.map(entry =>
        [entry.row,`${html(entry.name)} · ${html(entry.sku)}`,
          entry.product ? `${html(getState().categories.find(category => category.id === entry.product.category)?.label)} · ${html(entry.product.barcode || '—')}` : '—',
          entry.product ? `${money(entry.product.price)} / ${money(entry.product.averageCost)}` : '—',
          entry.product ? `${amount(entry.product.stock)} / ${amount(entry.product.reserveStock)}` : '—',
          html(entry.error || (imported ? 'นำเข้าแล้ว' : 'ผ่าน'))]))}</div>
      ${imported ? '' : `<div class="modal-actions"><button id="inventory-import-submit" class="btn-green"${accepted ? '' : ' disabled'}>นำเข้ารายการที่ผ่าน</button></div>`}`;
  }

  function refresh() {
    updateKpis();
    if (activeTab === 'catalog' && $('inventory-products')) drawCatalogRows();
    if (activeTab === 'history' && $('inventory-history-data')) drawHistory();
    if (activeTab === 'count' && $('inventory-panel').querySelector('[name=adjustment-filter]')) renderCounts();
  }
  return { render, refresh, jump };
}
