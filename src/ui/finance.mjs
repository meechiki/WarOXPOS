import { shopDateTime } from '../domain/membership.mjs';
import {
  units, accounts, financeKinds, canViewFinance, canConfigureFinance, canPostTransfer, canApproveFinance, financeRows, financeSummary,
  financeBalances, financeRequests, financeReference, financeRefundSources, financeAlerts, receiptAllocationQueue,
  allocateReceipt, allocateSharedExpense, recordOpening, recordIncome, requestExpense, saveFinanceCategory, configureFinance, decideFinance,
  submitFinanceDraft, cancelFinance, completeFinancePayment, recordTransfer, recordOwnerMoney, reverseTransaction, recordReplacement,
  requestRefund, receivingQueue, registerPurchase, visiblePayables, payPayable, cancelPayable, reconciliationPreview,
  saveReconciliation
} from '../domain/finance.mjs';
import { html } from './membership.mjs';
import { readImport, getExcelLibrary } from './tabular-files.mjs';
import { activeBusinessDay } from '../domain/cash-closing.mjs';

const tabNames = {
  overview:'สรุป', ledger:'รายการเงินเข้า–ออก', accounts:'บัญชี / โอนภายใน',
  payables:'เจ้าหนี้ / ค้างชำระ', reconcile:'กระทบยอดบัญชี', approvals:'รออนุมัติ'
};
const statusNames = { draft:'ฉบับร่าง', pending:'รออนุมัติ', approved:'อนุมัติแล้ว', rejected:'ปฏิเสธ',
  cancelled:'ยกเลิก', paid:'จ่ายแล้ว', unpaid:'ยังไม่จ่าย', overdue:'เกินกำหนด', partial:'จ่ายบางส่วน',
  reconciled:'บันทึกผลแล้ว', matched:'ตรงกัน', difference:'พบผลต่าง', unmatched:'ยังจับคู่ไม่ได้' };
const methodNames = { cash:'เงินสด', transfer:'โอน', mixed:'ผสม' };
const amount = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = cents => '฿' + amount.format(cents / 100);
const dateLabel = value => value ? new Intl.DateTimeFormat('th-TH', { dateStyle:'medium', timeZone:'Asia/Bangkok' }).format(new Date(value.length === 10 ? value+'T00:00:00Z' : value)) : '—';
const today = () => shopDateTime(Date.now()).date;
const opt = (value,label,selected) => `<option value="${html(value)}"${value===selected?' selected':''}>${html(label)}</option>`;
const options = (items,selected) => Object.entries(items).map(([value,label])=>opt(value,label,selected)).join('');
const input = (name,label,value='',flags='') => `<label class="field-label">${label}<input name="${name}" value="${html(value)}" ${flags}></label>`;
const select = (name,label,list) => `<label class="field-label">${label}<select name="${name}">${list}</select></label>`;
const moneyInput = (name,label,value='',required=true) => input(name,label,value,`type="number" min="0" step="0.01" inputmode="decimal" ${required?'required':''}`);
const isoToDmy = iso => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '').trim());
  return m ? `${m[3]}/${m[2]}/${m[1]}` : String(iso || '');
};
const dmyToIso = input => {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (!m) return null;
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
};
const dateInput = (name,label,value=today(),required=true) =>
  input(name,label,isoToDmy(value),`type="text" inputmode="numeric" placeholder="31/12/2026" maxlength="10" autocomplete="off" data-dmy-date ${required?'required':''}`);
const field = (form,name) => form.elements.namedItem(name);
const value = (form,name) => field(form,name)?.value ?? '';
const data = form => {
  const entries = Object.fromEntries(new FormData(form));
  for (const el of form.querySelectorAll('[data-dmy-date]')) {
    const raw = String(el.value || '').trim();
    if (!raw) { entries[el.name] = ''; continue; }
    const iso = dmyToIso(raw);
    if (!iso) throw new Error('รูปแบบวันที่ไม่ถูกต้อง ใช้ dd/mm/yyyy (เช่น 31/12/2026)');
    entries[el.name] = iso;
  }
  return entries;
};
const button = (action,label,css='btn-ghost') => `<button type="button" class="${css}" data-finance-action="${action}">${label}</button>`;
const submit = label => `<button type="submit" class="btn-green">${label}</button>`;
const accountOptions = (filter=()=>true) => Object.values(accounts).filter(filter).map(account=>opt(account.id,account.name)).join('');
const dayMonth = date => date.slice(5);
const table = (headers, rows) => `<div class="finance-table-wrap" tabindex="0"><table><thead><tr>${headers.map(text=>`<th>${text}</th>`).join('')}</tr></thead><tbody>
  ${rows.map(cells=>`<tr>${cells.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${headers.length}" class="finance-empty">ไม่มีรายการในช่วงที่เลือก</td></tr>`}</tbody></table></div>`;
const status = value => `<span class="finance-status" data-status="${html(value)}">${html(statusNames[value] || value)}</span>`;
const adjustmentDate = () => dateInput('date','วันที่เกิดรายการ')+input('backdate','เหตุผลเมื่อบันทึกย้อนหลัง');
const DAY_MS = 86_400_000;
const axisNumber = new Intl.NumberFormat('th-TH', { notation:'compact', maximumFractionDigits:2 });
const shortDay = new Intl.DateTimeFormat('th-TH', { day:'numeric', month:'short', timeZone:'Asia/Bangkok' });
const shortMonth = new Intl.DateTimeFormat('th-TH', { month:'short', year:'2-digit', timeZone:'Asia/Bangkok' });
const fullMonth = new Intl.DateTimeFormat('th-TH', { month:'long', year:'numeric', timeZone:'Asia/Bangkok' });
const fullYear = new Intl.DateTimeFormat('th-TH', { year:'numeric', timeZone:'Asia/Bangkok' });
const utcDate = date => new Date(date + 'T00:00:00Z');
function toText(value) { return typeof value === 'string' && /^[\x00-\x20]*[=+@-]/.test(value) ? "'"+value : value; }
function csv(rows) {
  return '\uFEFF' + rows.map(row=>row.map(cell=>'"'+String(toText(cell)).replaceAll('"','""')+'"').join(',')).join('\r\n');
}
function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content],{type}));
  const link = document.createElement('a');
  link.href=url;
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function bucketDate(timestamp) { return new Date(timestamp).toISOString().slice(0,10); }
function rangeFor(preset) {
  const now = today();
  const [year,month] = now.split('-').map(Number);
  const day = Date.parse(now);
  if (preset === 'yesterday') return {from:bucketDate(day-DAY_MS),to:bucketDate(day-DAY_MS)};
  if (preset === 'recent') return {from:bucketDate(day-6*DAY_MS),to:now};
  if (preset === 'week') return {from:bucketDate(day-((new Date(day).getUTCDay()+6)%7)*DAY_MS),to:now};
  if (preset === 'month') return {from:now.slice(0,7)+'-01',to:now};
  if (preset === 'previous') return {from:bucketDate(Date.UTC(year,month-2,1)),to:bucketDate(Date.UTC(year,month-1,0))};
  return {from:now,to:now};
}
function evidence(file) {
  if (!file || !file.size) return Promise.resolve(null);
  if (file.size > 400*1024 || !['application/pdf','image/png','image/jpeg','image/webp'].includes(file.type)) {
    throw new Error('แนบ PDF, PNG, JPEG หรือ WebP ขนาดไม่เกิน 400 KB');
  }
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({name:file.name,data:reader.result});
    reader.onerror=()=>reject(new Error('อ่านไฟล์แนบไม่ได้'));
    reader.readAsDataURL(file);
  });
}

function chart(title, items, series) {
  const max = Math.max(1,...items.flatMap(item=>series.map(([key])=>Math.abs(item[key]||0))));
  const bars = items.slice(-31).map(item=>`<div class="finance-bar-row"><span>${html(item.label||dayMonth(item.date))}</span>
    <div>${series.map(([key,label],index)=>`<div class="finance-bar" title="${html(label)} ${money(item[key]||0)}"
      aria-label="${html(label)} ${money(item[key]||0)}"><i class="series-${index}" style="width:${Math.abs(item[key]||0)/max*100}%"></i><small>${money(item[key]||0)}</small></div>`).join('')}</div></div>`).join('');
  return `<section class="finance-chart"><h4>${title}</h4><div class="finance-chart-key">${series.map(([,label],index)=>`<span class="series-${index}">${label}</span>`).join('')}</div>
    <div class="finance-chart-body">${bars || '<p class="finance-empty">ยังไม่มีข้อมูล</p>'}</div></section>`;
}

function cashFlowPeriods(days, { from, to }) {
  const length = (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;
  const periods = new Map();
  const size = length <= 31 ? 10 : length <= 730 ? 7 : 4;
  const add = date => {
    const period = date.slice(0, size);
    if (!periods.has(period)) periods.set(period, { period, received:0, paid:0 });
    return periods.get(period);
  };
  if (size === 10) {
    for (let offset = 0; offset < length; offset++) add(bucketDate(Date.parse(from) + offset * DAY_MS));
  } else if (size === 7) {
    const month = utcDate(from.slice(0, 7) + '-01');
    while (bucketDate(month) <= to) {
      add(bucketDate(month));
      month.setUTCMonth(month.getUTCMonth() + 1);
    }
  } else {
    add(from);
    add(to);
  }
  for (const day of days) {
    const group = add(day.date);
    group.received += day.received;
    group.paid += day.paid;
  }

  const axisLabel = size === 4 ? fullYear : size === 7 ? shortMonth : shortDay;
  return {
    title: { 10:'เงินเข้า–ออกรายวัน', 7:'เงินเข้า–ออกรายเดือน', 4:'เงินเข้า–ออกรายปี' }[size],
    periods: [...periods.values()].sort((a,b)=>a.period.localeCompare(b.period)).map(row=>{
      const date = row.period + { 4:'-01-01', 7:'-01', 10:'' }[size];
      const label = size === 4 ? fullYear.format(utcDate(date)) : size === 7 ? fullMonth.format(utcDate(date)) : dateLabel(date);
      return { ...row, label, axis: size === 10 && length > 7 ? Number(date.slice(8)) : axisLabel.format(utcDate(date)) };
    })
  };
}

function flowDetail({ label, received, paid }) {
  return `<strong>${html(label)}</strong><div class="finance-flow-detail-values">
    <span>เงินเข้า <b>${money(received)}</b></span>
    <span>เงินออก <b>${money(paid)}</b></span>
    <span>สุทธิ <b class="${received < paid ? 'finance-out' : 'finance-in'}">${money(received - paid)}</b></span>
  </div>`;
}

function cashFlowChart({ title, periods }, summary, selected) {
  const peak = Math.max(0, ...periods.map(day=>Math.max(day.received, day.paid)));
  const ideal = Math.max(100, peak / 4);
  const scale = 10 ** Math.floor(Math.log10(ideal));
  const step = [1,2,2.5,5,10].find(multiplier=>multiplier * scale >= ideal) * scale;
  const ticks = Array.from({length:5}, (_,index)=>step * (4-index));
  return `<section class="finance-flow" aria-labelledby="finance-flow-title">
    <div class="finance-flow-head">
      <div><h4 id="finance-flow-title">${title}</h4>
        <div class="finance-flow-key"><span>เงินเข้า</span><span>เงินออก</span></div>
      </div>
      <div class="finance-flow-net"><span>เงินสุทธิในช่วงที่เลือก</span>
        <strong class="${summary.flow < 0 ? 'finance-out' : 'finance-in'}">${money(summary.flow)}</strong>
      </div>
    </div>
    <div class="finance-flow-frame">
      <div class="finance-flow-axis" aria-hidden="true">${ticks.map(tick=>`<div><span>${axisNumber.format(tick / 100)}</span></div>`).join('')}</div>
      <div class="finance-flow-scroll">
      <div class="finance-flow-plot" id="finance-flow-plot" style="--columns:${periods.length}">
        <div class="finance-flow-grid" aria-hidden="true">${ticks.map(()=>'<div></div>').join('')}</div>
        ${peak ? '' : '<p class="finance-flow-empty">ไม่มีเงินเข้า–ออกในช่วงนี้</p>'}
        ${periods.map(({label, axis, received, paid}, index)=>`<button type="button" class="finance-flow-day" data-flow-period="${index}"
          tabindex="${index===selected ? 0 : -1}" aria-pressed="${index===selected}"
          aria-label="${html(label)} เงินเข้า ${money(received)} เงินออก ${money(paid)}">
          <span class="finance-flow-bars" aria-hidden="true">
            <i style="height:${received/ticks[0]*100}%"></i><i style="height:${paid/ticks[0]*100}%"></i>
          </span><span class="finance-flow-label" aria-hidden="true">${axis}</span></button>`).join('')}
      </div>
      </div>
    </div>
    <div id="finance-flow-detail" class="finance-flow-detail" aria-live="polite">${flowDetail(periods[selected])}</div>
  </section>`;
}

export function createFinanceUI({ getState, getRole, transact, showToast, closeModal, roles }) {
  const $ = id => document.getElementById(id);
  const root = $('finance-view');
  const body = $('modal-body');
  let tab = 'ledger';
  let ledgerDate='';
  let preset;
  const range = { unit:'' };
  const filters = { query:'', account:'', kind:'', actor:'', status:'', sort:'new' };
  const name = actor => roles[actor]?.name || actor || '—';
  let statementRows = [];
  const isSenior=()=>canViewFinance(getRole());
  const ledgerDefaultDate=()=>activeBusinessDay(getState())?.date || today();

  function dialog(title, markup) {
    $('modal-title').textContent=title;
    $('modal-status').className='status-badge playing';
    $('modal-status').textContent='การเงิน';
    body.innerHTML=markup;
    body.closest('.modal').classList.add('members-dialog');
    $('tag-modal').hidden=false;
    body.querySelector('[data-finance-close]').onclick=closeModal;
  }

  const close='<button type="button" class="btn-ghost" data-finance-close>ปิด</button>';
  function formDialog(title, fields, execute, label='บันทึกรายการ') {
    dialog(title,`<form id="finance-dialog-form" class="finance-form">${fields}
      <p class="finance-error" role="alert" hidden></p><div class="modal-actions">${submit(label)}${close}</div></form>`);
    const form=$('finance-dialog-form');
    guard(form,execute);
    return form;
  }
  function guard(form,execute) {
    form.onsubmit=async event=>{
      event.preventDefault();
      const control=form.querySelector('[type=submit]');
      if (control.disabled) return;
      control.disabled=true;
      form.querySelector('.finance-error')?.setAttribute('hidden','');
      try {
        await execute(form);
        if (form.closest('#modal-body')) closeModal();
        render();
        showToast('บันทึกรายการการเงินแล้ว');
      } catch(error) {
        const alert=form.querySelector('.finance-error');
        if (alert) { alert.textContent=error.message; alert.hidden=false; }
        else showToast(error.message);
      } finally { control.disabled=false; }
    };
  }

  function render() {
    preset ??= tab==='overview' ? 'recent' : 'today';
    if (preset!=='custom') Object.assign(range,rangeFor(preset));
    if (range.from > range.to) range.to=range.from;
    if (tab==='ledger') {
      range.from=range.to=ledgerDate || ledgerDefaultDate();
      range.unit='';
    }
    const scopedTabs = canApproveFinance(getRole()) ? tabNames : isSenior() ? {
      overview:tabNames.overview,ledger:tabNames.ledger,accounts:tabNames.accounts,payables:tabNames.payables,approvals:tabNames.approvals
    } : {
      ledger:tabNames.ledger,payables:tabNames.payables,approvals:tabNames.approvals
    };
    if (!Object.hasOwn(scopedTabs,tab)) tab='ledger';
    root.innerHTML=`<details class="finance-more"${tab==='ledger'?'':' open'}>
      <summary>โอนย้าย / อนุมัติ / กระทบยอด</summary><div class="finance-actions" role="group" aria-label="งานการเงินเพิ่มเติม">
      ${Object.entries(scopedTabs).filter(([id])=>id!=='ledger').map(([id,label])=>`<button type="button" class="${id===tab?'btn-primary':'btn-ghost'}" data-finance-action="tab:${id}" aria-pressed="${id===tab}">${label}</button>`).join('')}
      ${button('refund','ขอคืนเงิน')}${!isSenior()&&canPostTransfer(getState(),getRole())?button('transfer','โอนภายใน'):''}
      ${isSenior()?button('categories','หมวดธุรกรรม')+button('export','ส่งออกข้อมูล'):''}
      </div></details>
      ${tab!=='ledger'?`<div>${button('tab:ledger','กลับรายการเงินเข้า–ออก')}</div>`:''}
      ${tab==='ledger'&&isSenior()?'<div id="finance-main-balances" class="finance-main-balances"></div>':''}
      <div class="finance-panel card" id="finance-panel"></div>`;
    const sections={overview,ledger,accountView,payables,reconcile,approvals};
    sections[tab==='accounts'?'accountView':tab]();
  }

  function rangeControls() {
    return `<div class="finance-filters" id="finance-range">
      ${select('preset','ช่วงวันที่',options({recent:'7 วันล่าสุด',month:'เดือนนี้',today:'วันนี้',yesterday:'เมื่อวาน',week:'สัปดาห์นี้',previous:'เดือนก่อน',custom:'กำหนดเอง'},preset))}
      ${preset==='custom' ? dateInput('from','ตั้งแต่วันที่',range.from) + dateInput('to','ถึงวันที่',range.to) : `<span class="finance-range-text">${dateLabel(range.from)}${range.from!==range.to?' – '+dateLabel(range.to):''}</span>`}
      ${select('unit','ฝั่งธุรกิจ',options({'':'รวมทั้งร้าน',boardgame:units.boardgame,food:units.food},range.unit))}
    </div>`;
  }
  function setPanel(content) {
    $('finance-panel').innerHTML=content;
    const controls=$('finance-range');
    if (controls) controls.onchange=event=>{
      const key=event.target.name;
      const selected=event.target.value;
      if (!selected && key!=='unit') return;
      if (key==='preset') {
        preset=selected;
        if (selected!=='custom') Object.assign(range,rangeFor(selected));
      } else {
        let nextVal=selected;
        if (event.target.dataset.dmyDate!==undefined) {
          const iso=dmyToIso(selected);
          if (!iso) return;
          nextVal=iso;
        }
        range[key]=nextVal;
        if (key==='to' && range.to<range.from) range.from=range.to;
      }
      render();
      $('finance-range')?.querySelector(`[name="${key}"]`)?.focus();
    };
  }

  function overview() {
    const state=getState();
    const role=getRole();
    const {kpi,days,income,pass}=financeSummary(state,range,role);
    const flow=cashFlowPeriods(days,range);
    const activePeriod=flow.periods.findLastIndex(period=>period.received || period.paid);
    const selected=activePeriod < 0 ? flow.periods.length - 1 : activePeriod;
    const tiles=(title,entries)=>`<div class="finance-kpi-group"><h3>${title}</h3><div class="finance-kpis">${entries.map(([text,val])=>
      `<div class="finance-kpi"><span>${text}</span><strong>${val}</strong></div>`).join('')}</div></div>`;
    const alerts=financeAlerts(state,role);
    setPanel(`<div class="finance-heading"><h3>ภาพรวมการเงิน</h3>${button('export','ส่งออกข้อมูล')}</div>
      ${rangeControls()}<div class="finance-scroll">
      ${cashFlowChart(flow,kpi,selected)}
      ${tiles('เงินสดและเงินในบัญชี', [['เงินเข้ารวม',money(kpi.received)],['เงินออกรวม',money(kpi.paid)],
        ['ยอดคงเหลือตามระบบ',money(kpi.balance)]])}
      ${tiles('รายได้และกำไร', [['รายได้ที่รับรู้',money(kpi.recognized)],['ต้นทุนขาย',money(kpi.cogs)],
        ['กำไรขั้นต้น',kpi.missingCost?'ข้อมูลต้นทุนไม่ครบ':money(kpi.gross)],['ค่าใช้จ่ายดำเนินงาน',money(kpi.operating)],
        ['ค่าใช้จ่ายส่วนกลาง',money(kpi.shared)],['ความเสียหายจากสต็อก',money(kpi.losses)],
        ['กำไรสุทธิประมาณการ',kpi.missingCost?'ข้อมูลต้นทุนไม่ครบ':money(kpi.profit)]])}
      ${tiles('รายการค้าง', [['เจ้าหนี้ค้างชำระ',money(kpi.payable)],['รายได้รับล่วงหน้า Save Pass',money(kpi.deferred)],
        ['รออนุมัติ',kpi.pending+' รายการ'],['เงินรับรอจัดสรร',money(kpi.unallocated)]])}
      ${!state.finance.policy ? '<p class="finance-note">รอ Owner ยืนยันนโยบายรับรู้รายได้ Save Pass</p>' : ''}
      ${range.unit ? '<p class="finance-note">กำไรแยกฝั่งใช้เฉพาะค่าใช้จ่ายส่วนกลางที่มีการจัดสรรไว้</p>' : ''}
      <div class="finance-charts">
        ${chart('รายได้และค่าใช้จ่าย',days,[['revenue','รายได้'],['cost','ต้นทุนและค่าใช้จ่าย']])}
        ${chart('รายได้ตามประเภท',income.map(([label,total])=>({label,total})),[['total','รายได้']])}
        ${kpi.missingCost?'<section class="finance-chart"><h4>กำไรตามช่วงเวลา</h4><p class="finance-note">ข้อมูลต้นทุนขายไม่ครบ</p></section>':chart('กำไรตามช่วงเวลา',days,[['profit','กำไรประมาณการ']])}
      </div>
      <details class="finance-extra"><summary>รายได้รับล่วงหน้าและแพ็กเกจที่รอจัดการ</summary>
      ${table(['ใบเสร็จ','รหัสแพ็กเกจ','รับแล้ว','รับรู้แล้ว','ยอดล่วงหน้า','สถานะ'],
        pass.balances.map(item=>[html(item.ref),html(item.packageId||'—'),money(item.payment),money(item.recognized),money(item.balance),item.pending?'รอจัดการ':'ตามนโยบาย']))}
      ${pass.entries.length ? table(['วันที่รับรู้','ใบเสร็จ','แพ็กเกจ','จำนวน'],
        pass.entries.filter(item=>item.date>=range.from&&item.date<=range.to).map(item=>[dateLabel(item.date),html(item.ref),html(item.packageId),money(item.amount)])) : ''}</details>
      <details class="finance-extra"><summary>แจ้งเตือน ${alerts.length} รายการ</summary>${table(['อ้างอิง','สถานะ'],alerts.map(item=>[html(item.reference),html(item.label)]))}</details>
      </div>`);
    const plot=$('finance-flow-plot');
    const columns=[...plot.querySelectorAll('[data-flow-period]')];
    const scroll=plot.parentElement;
    scroll.scrollLeft=Math.max(0,columns[selected].offsetLeft + columns[selected].offsetWidth - scroll.clientWidth);
    const selectPeriod=column=>{
      const active=plot.querySelector('[aria-pressed="true"]');
      active.setAttribute('aria-pressed','false');
      active.tabIndex=-1;
      column.setAttribute('aria-pressed','true');
      column.tabIndex=0;
      $('finance-flow-detail').innerHTML=flowDetail(flow.periods[Number(column.dataset.flowPeriod)]);
    };
    plot.onclick=event=>{
      const column=event.target.closest('[data-flow-period]');
      if (column) selectPeriod(column);
    };
    plot.onkeydown=event=>{
      const index=Number(event.target.dataset.flowPeriod);
      const moves={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:columns.length-1};
      if (!Object.hasOwn(moves,event.key)) return;
      event.preventDefault();
      const column=columns[Math.max(0,Math.min(moves[event.key],columns.length-1))];
      if (column) {
        selectPeriod(column);
        column.focus();
      }
    };
  }

  function rowMatches(row) {
    const query=filters.query.trim().toLowerCase();
    return row.date>=range.from && row.date<=range.to && (!range.unit || row.unit===range.unit) &&
      (!filters.status || (filters.status==='allocated'?row.account:!row.account)) &&
      (!filters.account || row.account===filters.account) && (!filters.kind || row.kind===filters.kind) &&
      (!filters.actor || row.actor===filters.actor) &&
      (!query || [row.id,row.ref,row.note,row.category].some(value=>String(value??'').toLowerCase().includes(query)));
  }
  function filteredRows() {
    const rows=financeRows(getState(),getRole()).filter(rowMatches);
    return filters.sort==='old'?rows.reverse():rows;
  }
  function fillBalances() {
    const host=$('finance-main-balances');
    if (!host) return;
    host.innerHTML=financeBalances(getState(),range.to,getRole()).map(row=>
      `<section class="finance-kpi finance-main-account" data-account="${row.id}"><span>${html(accounts[row.id].name)}</span>
        <strong>${money(row.amount)}</strong><small>ยอดตามระบบ</small></section>`).join('');
  }
  function fillLedger() {
    $('finance-ledger-rows').innerHTML=table(['เวลา','รายการ','บัญชี','ช่องทาง','จำนวน','ผู้ทำรายการ','สถานะ'],
      filteredRows().map(row=>{
        const reference=html(row.ref||row.id);
        const detail=html(row.note||row.category||financeKinds[row.kind]);
        return [
          new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',timeStyle:'short'}).format(row.postedAt||row.at),
          `<button type="button" class="finance-row-link" data-finance-action="reference:${html(row.id)}">${detail}</button>
            <br><small>${reference}</small>`,
          isSenior() ? html(accounts[row.account]?.name||'รอจัดสรร') : html(units[row.unit]||'—'),
          methodNames[row.method]||'—',`<strong class="${row.amount<0?'finance-out':'finance-in'}">${row.amount>0?'+ ':''}${money(row.amount)}</strong>`,
          html(name(row.actor)),row.account?'บันทึกแล้ว':'รอจัดสรร'
        ];
      }));
  }
  function ledger() {
    const senior=isSenior();
    setPanel(`<div class="finance-heading"><h3>รายการเงินเข้า–ออก</h3><div class="finance-actions">
      ${button('income','+ รับเงินอื่น ๆ','btn-green')}${button('expense','+ จ่าย / นำเงินออก')}
      ${canApproveFinance(getRole())?button('tab:reconcile','ตรวจยอดโอน','btn-primary'):''}
      </div></div><div id="finance-ledger-filters">
      <div class="finance-filters">
        ${dateInput('ledgerDate','วันที่',range.from)}
        ${select('account','บัญชี',options({'':'ทุกบัญชี',...Object.fromEntries(Object.values(accounts).map(a=>[a.id,a.name]))},filters.account))}
        ${select('kind','ประเภทธุรกรรม',options({'':'ทุกประเภท',...financeKinds},filters.kind))}
      </div>
      <details class="finance-ledger-search"><summary>ค้นหารายการ</summary><div class="finance-filters">
        ${input('query','ค้นหา',filters.query,'type="search" placeholder="เลขอ้างอิง หรือรายละเอียด"')}
        ${senior?select('actor','ผู้ทำรายการ',options({'':'ทุกคน',...Object.fromEntries(Object.keys(roles).map(role=>[role,name(role)]))},filters.actor)) : ''}
        ${select('status','สถานะ',options({'':'ทั้งหมด',allocated:'บันทึกแล้ว',unallocated:'รอจัดสรร'},filters.status))}
        ${select('sort','ลำดับ',options({new:'ใหม่ก่อน',old:'เก่าก่อน'},filters.sort))}
      </div></details></div><div id="finance-ledger-rows" class="finance-table-host"></div>`);
    $('finance-ledger-filters').oninput=event=>{
      const {name,value}=event.target;
      if (name==='ledgerDate') {
        const iso=dmyToIso(value);
        if (!iso) return;
        ledgerDate=range.from=range.to=iso;
        fillBalances();
      } else filters[name]=value;
      fillLedger();
    };
    fillBalances();
    fillLedger();
  }

  function accountView() {
    const role=getRole();
    const state=getState();
    const balances=financeBalances(state,today(),role);
    const queue=receiptAllocationQueue(state,role);
    setPanel(`<div class="finance-heading"><h3>บัญชีเงินและการโอน</h3><div class="finance-actions">
      ${canPostTransfer(state,role)?button('transfer','บันทึกโอนภายใน','btn-primary'):''}
      ${canConfigureFinance(role)?button('opening','ยอดตั้งต้น')+button('owner-money','เติมทุน / ถอนทุน'):''}
      ${button('export','ส่งออกข้อมูล')}</div></div>
      <p class="finance-note">ยอดตามระบบ POS จากรายการที่จัดสรรบัญชีแล้ว</p>
      <div class="finance-scroll"><div class="finance-account-grid">${balances.map(account=>
        `<div class="finance-kpi"><span>${html(account.name)} · ${units[account.unit]}</span><strong>${money(account.amount)}</strong>
          ${account.opening?'':'<small>ยังไม่ได้ตั้งยอดตั้งต้น</small>'}</div>`).join('')}</div>
      <h4>ใบเสร็จรอจัดสรรช่องทางชำระ</h4>${table(['ใบเสร็จ','วันที่','ฝั่ง','ยอดชำระ','จัดสรร'],queue.map(row=>[
        html(row.id),dateLabel(shopDateTime(row.at).date),units[row.account]||'—',money(Math.round(row.total*100)),
        button('allocate:'+row.id,'เลือกบัญชีรับเงิน')
      ]))}</div>`);
  }

  function payables() {
    const state=getState(), role=getRole();
    setPanel(`<div class="finance-heading"><h3>เจ้าหนี้และรายการค้างชำระ</h3>
      ${isSenior()?button('export','ส่งออกข้อมูล'):''}</div>
      <div class="finance-scroll"><h4>ใบรับสินค้าที่ยังไม่ได้ระบุการจ่าย</h4>
      ${table(['ใบรับสินค้า','คู่ค้า','วันที่รับ','ยอดตามใบรับ','บันทึก'],receivingQueue(state,role).map(item=>[
        html(item.id),html(item.supplierName),dateLabel(item.receivedDate),item.totalCost==null?'ยังไม่ระบุทุน':money(Math.round(item.totalCost*100)),
        button('purchase:'+item.id,'ระบุสถานะชำระ')
      ]))}<h4>ทะเบียนเจ้าหนี้</h4>
      ${table(['ใบรับ / คู่ค้า','ฝั่ง','ครบกำหนด','ยอดซื้อ','ชำระแล้ว','คงค้าง','สถานะ','จัดการ'],visiblePayables(state,role,today()).map(item=>[
        `${html(item.receivingId)}<br>${html(item.supplier)}`,units[item.unit],dateLabel(item.dueDate),money(item.amount),
        money(item.paid),money(item.outstanding),status(item.status),
        `<div class="finance-actions">${button('payable-detail:'+item.id,'ดูประวัติ','row-btn')}
        ${item.outstanding>0?button('payable-pay:'+item.id,'ชำระ','row-btn'):''}
        ${item.status!=='cancelled'&&!item.paid&&canApproveFinance(role)?button('payable-cancel:'+item.id,'ยกเลิก','row-btn'):''}</div>`
      ]))}</div>`);
  }

  function reconcile() {
    const state=getState();
    if (!canApproveFinance(getRole())) {
      setPanel('<h3>กระทบยอดบัญชี</h3><p>เฉพาะ Owner และ Manager ที่บันทึกผลได้</p>');
      return;
    }
    setPanel(`<div class="finance-heading"><h3>กระทบยอดบัญชี</h3>${button('export','ส่งออกข้อมูล')}</div>
      <div class="finance-scroll"><form id="finance-reconcile-form" class="finance-form">
        <div class="finance-fields">${select('account','บัญชีธนาคาร',accountOptions(a=>a.method==='transfer'))}
          ${dateInput('from','ตั้งแต่วันที่',range.from)}${dateInput('to','ถึงวันที่',range.to)}
          ${input('balance','ยอดปลายงวดจาก Statement','','type="number" step="0.01" required')}</div>
        <label class="field-label">แนบ CSV / XLSX (ถ้ามี)<input id="finance-statement" type="file" accept=".csv,.xlsx"></label>
        <p class="finance-note">ใช้หัวคอลัมน์ date, amount, reference โดย date เป็น YYYY-MM-DD และ amount ติดลบสำหรับเงินออก</p>
        <p id="finance-statement-info" role="status"></p>
        ${input('note','เหตุผลเมื่อมีผลต่าง')}
        <div class="finance-actions">${button('preview-reconcile','เปรียบเทียบยอด','btn-primary')}${submit('ยืนยันผลกระทบยอด')}</div>
        <p class="finance-error" role="alert" hidden></p><div id="finance-reconcile-result" aria-live="polite"></div>
      </form><h4>ประวัติการกระทบยอด</h4>
      ${table(['บัญชี','ช่วงวันที่','ตามระบบ','Statement','ผลต่าง','สถานะ','ผู้ทำรายการ'],state.finance.reconciliations.slice().reverse().map(row=>[
        accounts[row.account].name,dateLabel(row.from)+' – '+dateLabel(row.to),money(row.system),money(row.statement),money(row.difference),
        button('reconciliation:'+row.id,statusNames[row.result],'row-btn'),html(name(row.actor))
      ]))}</div>`);
    const form=$('finance-reconcile-form');
    statementRows=[];
    let fileVersion=0;
    let reading=false;
    let inspected=null;
    form.oninput=event=>{
      if (event.target.name==='note') return;
      inspected=null;
      $('finance-reconcile-result').innerHTML='';
      form.querySelector('[type=submit]').disabled=true;
    };
    form.querySelector('[type=submit]').disabled=true;
    $('finance-statement').onchange=async event=>{
      const version=++fileVersion;
      statementRows=[];
      inspected=null;
      const info=$('finance-statement-info');
      form.querySelector('[type=submit]').disabled=true;
      if (!event.target.files[0]) {reading=false;info.textContent='';return;}
      reading=true;info.textContent='กำลังอ่านไฟล์…';
      try {
        const [headers,...rows]=await readImport(event.target.files[0]);
        if (version!==fileVersion || !form.isConnected) return;
        const cols=headers?.map(header=>String(header).trim().toLowerCase())||[];
        const date=cols.indexOf('date'), amount=cols.indexOf('amount'), reference=cols.indexOf('reference');
        if (date<0||amount<0||rows.length>5000) throw new Error('ตรวจหัวคอลัมน์และจำนวนรายการในไฟล์');
        statementRows=rows.filter(row=>row.some(cell=>String(cell).trim())).map(row=>({
          date:String(row[date]).trim(),amount:row[amount],reference:row[reference]||''
        }));
        info.textContent='อ่าน Statement '+statementRows.length+' รายการ';
      } catch(error) {
        if (version===fileVersion) {
          info.textContent=error.message;
          reading=true;
          return;
        }
      }
      if (version===fileVersion) reading=false;
    };
    form.querySelector('[data-finance-action=preview-reconcile]').onclick=()=>{
      if (reading) return showToast('กรุณาตรวจไฟล์ Statement ก่อน');
      try {
        const value=data(form);
        inspected=reconciliationPreview(getState(),{...value,rows:statementRows},getRole(),Date.now());
        $('finance-reconcile-result').innerHTML=reconciliationDetails(inspected);
        form.querySelector('[type=submit]').disabled=false;
      } catch(error) { showToast(error.message); }
    };
    guard(form,form=>transact(state=>{
      const params={...data(form),rows:statementRows};
      const current=reconciliationPreview(state,params,getRole(),Date.now());
      if (!inspected || JSON.stringify(current)!==JSON.stringify(inspected)) throw new Error('ข้อมูลเปลี่ยน กรุณาเปรียบเทียบยอดอีกครั้ง');
      return saveReconciliation(state,params,getRole(),Date.now());
    }));
  }

  function reconciliationDetails(row) {
    return `<p class="finance-note">ตามระบบ ${money(row.system)} · Statement ${money(row.statement)} · ผลต่าง ${money(row.difference)}</p>
      <p>${status(row.result||row.status)} ${html(row.note||'')}</p>
      ${row.matches.length ? table(['วันที่','ยอดใน Statement','อ้างอิง','ผลจับคู่'],row.matches.map(item=>[
        dateLabel(item.date),money(item.amount),html(item.ref||'—'),html(item.match || (item.ambiguous?'พบหลายรายการ':'ยังจับคู่ไม่ได้'))
      ])) : ''}${row.unmatched.length?`<p class="finance-note">รายการ POS ที่ยังไม่จับคู่ ${html(row.unmatched.join(', '))}</p>`:''}`;
  }

  function approvals() {
    const items=financeRequests(getState(),getRole());
    setPanel(`<div class="finance-heading"><h3>รายการรออนุมัติและสถานะชำระ</h3>
      ${canConfigureFinance(getRole())?button('configure','ตั้งเกณฑ์และนโยบาย'):''}</div>
      ${table(['วันที่','รายการ / เหตุผล','จำนวน','ผู้ขอ','การอนุมัติ','สถานะเงินจริง','จัดการ'],items.map(item=>[
        dateLabel(item.date),`${financeKinds[item.kind]}<br><small>${html(item.note)}</small>`,money(Math.abs(item.amount)),
        html(name(item.actor)),`${status(item.approval)}${item.approvedBy?'<br><small>'+html(name(item.approvedBy))+'</small>':''}`,
        item.paidAt ? `${status('paid')}${item.review?'<br><small>ต้องตรวจสอบเงินที่เกิดขึ้นจริง</small>':''}` : status('unpaid'),
        button('approval:'+item.id,'รายละเอียด','row-btn')
      ]))}`);
  }

  function showApproval(id) {
    const row=financeRequests(getState(),getRole()).find(item=>item.id===id);
    if (!row) return;
    const role=getRole();
    const split=getState().finance.sharedAllocations?.[id] ?? row.split;
    dialog('รายละเอียดรายการ',`<p><strong>${financeKinds[row.kind]} · ${money(Math.abs(row.amount))}</strong></p>
      <p>${html(row.note)} · ${dateLabel(row.date)} · ${html(name(row.actor))}</p>
      <p>${status(row.approval)} ${status(row.paidAt?'paid':'unpaid')}</p>
      ${row.approvedAt?`<p class="finance-note">${html(name(row.approvedBy))} · ${dateLabel(shopDateTime(row.approvedAt).date)} · ${html(row.decisionNote||'')}</p>`:''}
      ${row.evidence?`<a href="${html(row.evidence.data)}" download="${html(row.evidence.name)}">${html(row.evidence.name)}</a>`:''}
      ${row.review?'<p class="finance-note">มีเงินเคลื่อนไหวจริงแล้ว รายการนี้ยังต้องตรวจสอบ</p>':''}
      ${row.shared?`<p>ค่าใช้จ่ายส่วนกลาง · ${split?`บอร์ดเกม ${money(split.boardgame)} · ขนม / เครื่องดื่ม ${money(split.food)}`:'รอจัดสรร'}</p>`:''}
      <div class="modal-actions">
        ${row.approval==='pending'&&canApproveFinance(role)?button('decide:'+row.id,'พิจารณา','btn-primary'):''}
        ${row.approval==='approved'&&!row.paidAt?button('paid:'+row.id,'บันทึกว่าจ่ายแล้ว','btn-primary'):''}
        ${row.shared&&canApproveFinance(role)&&!['cancelled','rejected'].includes(row.approval)?button('shared:'+row.id,'จัดสรรค่าใช้จ่าย'):''}
        ${row.approval==='draft'?button('submit:'+row.id,'ส่งพิจารณา','btn-primary'):''}
        ${!row.paidAt&&['draft','pending','approved'].includes(row.approval)?button('cancel:'+row.id,'ยกเลิกรายการ'):''}
        ${close}
      </div>`);
  }

  function formPurchase(id) {
    const receipt=receivingQueue(getState(),getRole()).find(item=>item.id===id);
    if (!receipt) return showToast('ใบรับนี้เชื่อมการเงินแล้ว');
    formDialog('สถานะชำระใบรับสินค้า',`<p>${html(receipt.supplierName)} · ${html(receipt.id)} · ${dateLabel(receipt.receivedDate)}</p>
      ${receipt.items.every(item=>Number.isFinite(item.totalCost))?`<p>ยอดตามใบรับ ${money(Math.round(receipt.totalCost*100))}</p>`:''}
      ${purchaseFields({ needsTotal: !receipt.items.every(item=>Number.isFinite(item.totalCost)) })}`, form=>transact(state=>registerPurchase(state,id,data(form),getRole(),Date.now())));
  }

  function showReference(id) {
    try {
      const detail=financeReference(getState(),id,getRole());
      let content='';
      if (detail.type==='receipt') {
        const receipt=detail.receipt;
        content=`<p><strong>${html(receipt.id)} · ${money(Math.round(receipt.total*100))}</strong> · ${dateLabel(shopDateTime(receipt.at).date)}
          ${detail.packageId?' · '+html(detail.packageId):''}</p>
          ${table(['รายการ','จำนวน','ราคาต่อหน่วย'],(receipt.items||[]).map(item=>[html(item.name||item.id),item.qty,money(Math.round((item.price||0)*100))]))}`;
      } else if (detail.type==='receiving') {
        const receipt=detail.receipt;
        content=`<p><strong>${html(receipt.id)} · ${html(receipt.supplierName)}</strong> · ${dateLabel(receipt.receivedDate)}</p>
          ${table(['สินค้า','จำนวน','ต้นทุน'],receipt.items.map(row=>[html(row.productName),row.quantity,row.totalCost==null?'—':money(Math.round(row.totalCost*100))]))}
          ${canApproveFinance(getRole())&&!detail.transaction.reverses?button('reverse:'+detail.transaction.id,'กลับรายการจ่าย'):''}`;
      } else {
        const row=detail.source;
        content=`<p>${financeKinds[row.kind]} · ${money(row.amount)} · ${dateLabel(row.date)}</p>
          <p>${html(row.note||row.category||'')}</p>${row.backdate?`<p>เหตุผลย้อนหลัง ${html(row.backdate)}</p>`:''}
          ${row.reverses?`<p>อ้างอิงรายการเดิม ${html(row.reverses)}</p>`:''}
          ${row.replacementOf?`<p>ทดแทนรายการ ${html(row.replacementOf)}</p>`:''}
          ${canApproveFinance(getRole()) && row.reverses && ['income','expense'].includes(row.originalKind) &&
            !getState().finance.records.some(item=>item.replacementOf===row.reverses)?button('replace:'+row.reverses,'ลงรายการทดแทน'):''}
          ${canApproveFinance(getRole())&&!row.closingRef&&!row.kind.startsWith('rental')&&!['opening','openingAdjustment','reversal','refund'].includes(row.kind)?button('reverse:'+row.id,'กลับรายการ'):''}`;
      }
      dialog('เอกสารอ้างอิง',content+`<div class="modal-actions">${close}</div>`);
    } catch(error) { showToast(error.message); }
  }

  function showPayable(id) {
    const item=visiblePayables(getState(),getRole(),today()).find(row=>row.id===id);
    if (!item) return;
    const rows=financeRows(getState(),getRole()).filter(row=>row.ref===id);
    dialog('ประวัติชำระเจ้าหนี้',`<p>${html(item.receivingId)} · ${html(item.supplier)} · ค้าง ${money(item.outstanding)}</p>
      ${table(['วันที่','รายการ','จำนวนเงิน','บัญชี'],rows.map(row=>[dateLabel(row.date),financeKinds[row.kind],money(row.amount),
        isSenior()?accounts[row.account]?.name||'—':'—']))}<div class="modal-actions">${close}</div>`);
  }

  function categories() {
    dialog('หมวดรายรับและรายจ่าย',`<div class="finance-actions">${button('category-new','เพิ่มหมวด','btn-primary')}</div>
      ${table(['หมวด','ประเภท','สถานะ','แก้ไข'],getState().finance.categories.map(item=>[
        html(item.name),item.type==='expense'?'รายจ่าย':'รายรับ',item.active?'เปิดใช้งาน':'ปิดใช้งาน',button('category:'+item.id,'แก้ไข','row-btn')
      ]))}<div class="modal-actions">${close}</div>`);
  }

  function categoryForm(id) {
    const item=getState().finance.categories.find(category=>category.id===id);
    formDialog(item?'แก้ไขหมวด':'เพิ่มหมวด',`${input('name','ชื่อหมวด',item?.name||'','required')}
      ${select('type','ประเภท',options({expense:'รายจ่าย',income:'รายรับ'},item?.type))}
      ${select('active','สถานะ',options({yes:'เปิดใช้งาน',no:'ปิดใช้งาน'},item?.active===false?'no':'yes'))}`,
    form=>transact(state=>saveFinanceCategory(state,{...data(form),id,active:value(form,'active')==='yes'},getRole(),Date.now())));
  }

  function categoryPicker(type) {
    return select('category','หมวด',options(Object.fromEntries(getState().finance.categories.filter(item=>item.type===type&&item.active).map(item=>[item.id,item.name]))));
  }

  function beginRefund() {
    const sources=financeRefundSources(getState(),getRole()).filter(item=>item.refundable>0);
    if (!sources.length) return showToast('ไม่มีใบเสร็จที่มียอดคืนได้');
    const form=formDialog('ขออนุมัติคืนเงิน',`
      ${select('receiptId','ใบเสร็จ',sources.map(receipt=>opt(receipt.id,receipt.id+' · '+money(receipt.refundable))).join(''))}
      ${select('account','บัญชีที่จะคืนเงิน','')}${moneyInput('amount','ยอดคืนเงิน')}
      <div id="finance-return-stock"></div>${adjustmentDate()}${input('note','เหตุผลคืนเงิน','','required')}`,
    form=>transact(state=>requestRefund(state,{...data(form),returns:[...form.querySelectorAll('[data-return-movement]')]
      .map(control=>({movementId:control.dataset.returnMovement,qty:Number(control.value)})).filter(item=>item.qty>0)},getRole(),Date.now())),
    'ส่งขออนุมัติ');
    const fill=()=>{
      const receipt=sources.find(item=>item.id===value(form,'receiptId'));
      field(form,'account').innerHTML=accountOptions(account=>account.unit===receipt.account);
      field(form,'amount').max=receipt.refundable/100;
      $('finance-return-stock').innerHTML=(receipt.items||[]).filter(item=>item.stockMovementId).map(item=>
        `<label class="field-label">จำนวน ${html(item.name)} ที่รับคืนเข้าสต็อก (ถ้ามี)
        <input type="number" step="1" min="0" max="${item.qty}" data-return-movement="${html(item.stockMovementId)}" value="0"></label>`).join('');
    };
    field(form,'receiptId').onchange=fill;
    fill();
  }

  function configure() {
    const { threshold,policy,staffTransfer }=getState().finance;
    formDialog('เกณฑ์อนุมัติและนโยบาย Save Pass',`${moneyInput('threshold','วงเงินรายจ่าย (บาท)',threshold===null?'':threshold/100,false)}
      <p class="finance-note">เว้นว่างเพื่อส่งรายการให้อนุมัติ</p>
      ${select('staffTransfer','สิทธิ์โอนเงินของ Staff',options({no:'ปิด',yes:'เปิด'},staffTransfer?'yes':'no'))}
      ${policy?`<p>นโยบายเวอร์ชัน ${html(policy.version)} มีผลตั้งแต่ ${dateLabel(policy.from)}</p>`:
        `<div class="finance-note">ข้อเสนอนโยบาย Student และ General รับรู้เมื่อใช้สิทธิ์สำเร็จ Monthly เฉลี่ยตามวันที่แพ็กเกจมีผล ยอดเหลือที่หมดอายุรอ Owner พิจารณา</div>
          ${dateInput('from','วันที่เริ่มใช้นโยบาย')}
          <label class="finance-check"><input type="checkbox" name="policy" value="confirm">ยืนยันใช้นโยบายรับรู้รายได้ข้างต้น</label>`}`,
    form=>transact(state=>configureFinance(state,data(form),getRole(),Date.now())));
  }

  function exportRows(kind) {
    const state=getState(),actor=getRole();
    if (kind==='transactions') return [['วันที่','ประเภท','ฝั่ง','บัญชี','หมวด','ยอดเงิน (บาท)','อ้างอิง','ผู้ดำเนินการ','หมายเหตุ'],
      ...filteredRows().map(row=>[row.date,financeKinds[row.kind],units[row.unit]||'',accounts[row.account]?.name||'รอจัดสรร',
        row.category||'',row.amount/100,row.ref||row.id,name(row.actor),row.note||''])];
    if (kind==='balances') return [['บัญชี','ฝั่ง','ถึงวันที่','ยอดตามระบบ (บาท)','สถานะ'],...financeBalances(state,range.to,actor)
      .filter(row=>!range.unit||row.unit===range.unit)
      .map(row=>[row.name,units[row.unit],range.to,row.amount/100,row.opening?'ตั้งยอดแล้ว':'ยังไม่ตั้งยอดตั้งต้น'])];
    if (kind==='payables') return [['วันที่รับ','ใบรับสินค้า','คู่ค้า','ฝั่ง','ครบกำหนด','ยอดซื้อ (บาท)','ชำระแล้ว (บาท)','ยอดค้าง (บาท)','สถานะ'],
      ...visiblePayables(state,actor,range.to).filter(row=>row.date>=range.from&&(!range.unit||row.unit===range.unit))
        .map(row=>[row.date,row.receivingId,row.supplier,units[row.unit],row.dueDate,row.amount/100,row.paid/100,row.outstanding/100,statusNames[row.status]])];
    if (kind==='reconcile') return [['บัญชี','เริ่ม','สิ้นสุด','ระบบ (บาท)','Statement (บาท)','ผลต่าง (บาท)','ผู้ทำรายการ','เหตุผล'],
      ...state.finance.reconciliations.filter(row=>row.to>=range.from&&row.to<=range.to&&(!range.unit||accounts[row.account].unit===range.unit))
        .map(row=>[accounts[row.account].name,row.from,row.to,row.system/100,row.statement/100,row.difference/100,name(row.actor),row.note])];
    const {kpi,days}=financeSummary(state,range,actor);
    if (kind==='cashflow') return [['วันที่','เงินรับ (บาท)','เงินจ่าย (บาท)','กระแสเงินสดสุทธิ (บาท)'],
      ...days.map(row=>[row.date,row.received/100,row.paid/100,(row.received-row.paid)/100]),
      ['รวม',kpi.received/100,kpi.paid/100,kpi.flow/100]];
    const row=(label,key)=>[label,kpi[key]/100];
    return [['รายการ','จำนวน (บาท)'],['ตั้งแต่',range.from],['ถึง',range.to],['ฝั่ง',units[range.unit]||'รวมทั้งร้าน'],
      ...(kind==='summary'?[row('เงินรับ','received'),row('เงินจ่าย','paid'),row('กระแสเงินสดสุทธิ','flow')]:[]),
      row('รายได้ที่รับรู้','recognized'),row('ต้นทุนขายที่ทราบ','cogs'),row('ค่าใช้จ่ายดำเนินงาน','operating'),
      row('ค่าใช้จ่ายส่วนกลาง','shared'),row('ความเสียหายจากสต็อก','losses'),
      ['กำไรขั้นต้น',kpi.missingCost?'ข้อมูลต้นทุนไม่ครบ':kpi.gross/100],
      ['กำไรสุทธิประมาณการ',kpi.missingCost?'ข้อมูลต้นทุนไม่ครบ':kpi.profit/100],
      row('รายได้รับล่วงหน้า','deferred'),row('เจ้าหนี้','payable')];
  }

  const exportNames={transactions:'รายการเงินเข้า–ออก',summary:'สรุปรายรับรายจ่าย',cashflow:'กระแสเงินสด',
    pAndL:'กำไรขาดทุนประมาณการ',balances:'ยอดบัญชี',payables:'เจ้าหนี้',reconcile:'ผลการกระทบยอด'};
  function showExport() {
    if (!isSenior()) return;
    dialog('ส่งออกข้อมูลการเงิน',`<form id="finance-export" class="finance-form">
      <p class="finance-note">ช่วง ${dateLabel(range.from)} – ${dateLabel(range.to)} · ${units[range.unit]||'รวมทั้งร้าน'}</p>
      ${select('kind','ข้อมูล',options(exportNames,{ledger:'transactions',accounts:'balances',payables:'payables',reconcile:'reconcile'}[tab]||'summary'))}
      <div class="finance-actions">${button('download:csv','ดาวน์โหลด CSV','btn-primary')}
        ${button('download:xlsx','ดาวน์โหลด Excel')}${button('download:pdf','พิมพ์ / บันทึก PDF')}</div>
      <div class="modal-actions">${close}</div></form>`);
  }

  async function doExport(format, control) {
    if (!isSenior()) return;
    const kind=value($('finance-export'),'kind');
    const rows=exportRows(kind);
    const filename='warox-finance-'+kind+'-'+range.to;
    control.disabled=true;
    try {
      if (format==='csv') download(filename+'.csv',csv(rows),'text/csv;charset=utf-8');
      if (format==='xlsx') {
        const excel=await getExcelLibrary();
        const book=excel.utils.book_new();
        excel.utils.book_append_sheet(book,excel.utils.aoa_to_sheet(rows),'Finance');
        download(filename+'.xlsx',excel.write(book,{type:'array',bookType:'xlsx'}),
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      }
      if (format==='pdf') {
        const paper=document.createElement('section');
        paper.id='finance-print-report';
        paper.innerHTML=`<h1>WAROX POS · ${exportNames[kind]}</h1>
          <p>${dateLabel(range.from)} – ${dateLabel(range.to)} · ${units[range.unit]||'รวมทั้งร้าน'}</p>
          ${table(rows[0].map(html),rows.slice(1).map(row=>row.map(html)))}
          <p>รายงานภายในร้าน</p>`;
        document.body.append(paper);
        document.body.classList.add('finance-printing');
        window.addEventListener('afterprint',()=>{
          paper.remove();
          document.body.classList.remove('finance-printing');
        },{once:true});
        window.print();
      }
    } catch(error) { showToast(error.message); }
    finally {control.disabled=false;}
  }

  const handlers = {
    tab: id=>{
      tab=id;
      if (id==='overview') {
        preset='recent';
        range.unit='';
      } else if (id==='reconcile') {
        preset='custom';
        range.from=range.to=ledgerDate || ledgerDefaultDate();
      }
      render();
      root.querySelector(`[data-finance-action="tab:${id}"]`)?.focus();
    },
    income: ()=>formDialog('บันทึกรายรับอื่น',
      `${moneyInput('amount','ยอดรับ')}${categoryPicker('income')}${select('account','บัญชีรับเงิน',accountOptions())}
        ${adjustmentDate()}${input('reference','เอกสารอ้างอิง')}${input('note','รายละเอียดเงินรับ','','required')}`,
      form=>transact(state=>recordIncome(state,data(form),getRole(),Date.now()))),
    expense: ()=>{
      const form=formDialog('บันทึกรายจ่าย',
        `${moneyInput('amount','ยอดรายจ่าย')}${categoryPicker('expense')}${select('account','บัญชีที่จ่าย',accountOptions())}
        ${adjustmentDate()}${dateInput('dueDate','ครบกำหนด (ถ้ามี)','',false)}
        ${input('note','เหตุผล / รายละเอียด','','required')}
        <label class="field-label">หลักฐาน (ถ้ามี)<input type="file" name="evidence" accept="application/pdf,image/png,image/jpeg,image/webp"></label>
        <label class="finance-check"><input type="checkbox" name="shared">ค่าใช้จ่ายส่วนกลาง</label>
        ${canApproveFinance(getRole())?`<div id="finance-shared" hidden>${moneyInput('boardgame','ส่วนบอร์ดเกม (บาท)','','' )}
          ${moneyInput('food','ส่วนขนม / เครื่องดื่ม (บาท)','',false)}
          <p class="finance-note">กรอกทั้งสองฝั่งเมื่อมีการจัดสรร</p></div>`:''}
        <label class="finance-check"><input type="checkbox" name="alreadyPaid">จ่ายเงินจริงไปแล้ว</label>
        <label class="finance-check"><input type="checkbox" name="draft">เก็บเป็นฉบับร่าง</label>`,
      async form=>{
        const values=data(form);
        const attachment=await evidence(field(form,'evidence').files[0]);
        return transact(state=>requestExpense(state,{...values,evidence:attachment},getRole(),Date.now()));
      });
      field(form,'shared').onchange=event=>{if ($('finance-shared')) $('finance-shared').hidden=!event.target.checked;};
    },
    opening: ()=>formDialog('กำหนดหรือปรับยอดตั้งต้น',
      `${select('account','บัญชี',accountOptions())}${input('amount','ยอดตั้งต้น (บาท)','','type="number" step="0.01" required')}
        ${dateInput('date','วันที่เริ่มต้น / วันที่ปรับ')}${input('note','เหตุผล','','required')}`,
      form=>transact(state=>recordOpening(state,data(form),getRole(),Date.now()))),
    transfer: ()=>formDialog('บันทึกโอนเงินภายใน',`${select('from','บัญชีต้นทาง',accountOptions())}
      ${select('to','บัญชีปลายทาง',accountOptions())}${moneyInput('amount','ยอดที่โอน')}${moneyInput('fee','ค่าธรรมเนียม (ถ้ามี)','',false)}
      ${adjustmentDate()}${input('note','หมายเหตุ')}`,
      form=>transact(state=>recordTransfer(state,data(form),getRole(),Date.now()))),
    'owner-money': ()=>formDialog('เงินทุนเจ้าของร้าน',`${select('kind','ประเภท',options({capital:'เติมทุน',drawings:'ถอนทุน'}))}
      ${select('account','บัญชี',accountOptions())}${moneyInput('amount','จำนวนเงิน')}${adjustmentDate()}${input('note','เหตุผล','','required')}`,
      form=>transact(state=>recordOwnerMoney(state,data(form),getRole(),Date.now()))),
    allocate: id=>{
      const receipt=receiptAllocationQueue(getState(),getRole()).find(row=>row.id===id);
      if (!receipt) return;
      formDialog('จัดสรรยอดรับของใบเสร็จ',
        `<p>${html(id)} · ยอดในใบเสร็จ ${money(Math.round(receipt.total*100))}</p>`+Object.values(accounts)
          .filter(account=>!units[receipt.account]||account.unit===receipt.account).map(account=>moneyInput(account.id,account.name,'',false)).join(''),
        form=>transact(state=>allocateReceipt(state,id,data(form),getRole(),Date.now())));
    },
    purchase:formPurchase, 'payable-detail':showPayable, reference:showReference, approval:showApproval, refund:beginRefund, configure,
    categories,'category-new':()=>categoryForm(),category:categoryForm,
    'payable-pay':id=>formDialog('ชำระเจ้าหนี้',`${select('account','บัญชีที่จ่าย',accountOptions())}
      ${moneyInput('amount','ยอดที่ชำระจริง')}${adjustmentDate()}${input('note','หมายเหตุ')}`,
      form=>transact(state=>payPayable(state,id,data(form),getRole(),Date.now()))),
    'payable-cancel':id=>formDialog('ยกเลิกเจ้าหนี้',input('note','เหตุผล','','required'),
      form=>transact(state=>cancelPayable(state,id,value(form,'note'),getRole(),Date.now()))),
    shared:id=>{
      const row=getState().finance.records.find(item=>item.id===id);
      if (!row || !canApproveFinance(getRole())) return;
      const split=getState().finance.sharedAllocations?.[id] ?? row.split;
      formDialog('จัดสรรค่าใช้จ่ายส่วนกลาง',`<p>ยอดค่าใช้จ่าย ${money(-row.amount)}</p>
        ${moneyInput('boardgame',units.boardgame,split?split.boardgame/100:'')}
        ${moneyInput('food',units.food,split?split.food/100:'')}${input('note','เหตุผล','','required')}`,
      form=>transact(state=>allocateSharedExpense(state,id,data(form),getRole(),Date.now())));
    },
    decide:id=>formDialog('ผลการอนุมัติ',`${select('decision','ผล',options({yes:'อนุมัติ',no:'ปฏิเสธ'}))}${input('note','หมายเหตุ (จำเป็นเมื่อปฏิเสธ)')}`,
      form=>transact(state=>decideFinance(state,id,value(form,'decision')==='yes',value(form,'note'),getRole(),Date.now()))),
    paid:id=>formDialog('ยืนยันว่าเงินจ่ายจริงแล้ว',`${dateInput('date','วันที่จ่ายเงินจริง')}${input('backdate','เหตุผลเมื่อบันทึกย้อนหลัง')}`,
      form=>transact(state=>completeFinancePayment(state,id,data(form),getRole(),Date.now()))),
    submit:id=>formDialog('ส่งรายการพิจารณา','<p>ระบบจะตรวจวงเงินและสถานะวันปิดยอด</p>',
      ()=>transact(state=>submitFinanceDraft(state,id,getRole(),Date.now()))),
    cancel:id=>formDialog('ยกเลิกรายการที่ยังไม่จ่าย','<p>ประวัติรายการจะยังคงอยู่</p>',
      ()=>transact(state=>cancelFinance(state,id,getRole(),Date.now()))),
    reverse:id=>formDialog('กลับรายการการเงิน',`<p>ระบบจะลงรายการตรงข้ามที่อ้างอิงต้นฉบับ</p>${adjustmentDate()}${input('note','เหตุผล','','required')}`,
      form=>transact(state=>reverseTransaction(state,id,data(form),getRole(),Date.now()))),
    replace:id=>{
      const original=getState().finance.records.find(row=>row.id===id);
      if (!original || !canApproveFinance(getRole())) return;
      formDialog('ลงรายการทดแทน',`<p>อ้างอิง ${html(id)}</p>${moneyInput('amount','ยอดเงินที่ถูกต้อง')}
        ${categoryPicker(original.kind)}${select('account','บัญชีเงิน',accountOptions())}
        ${adjustmentDate()}${input('note','เหตุผลและรายละเอียด','','required')}`,
      form=>transact(state=>recordReplacement(state,id,data(form),getRole(),Date.now())));
    },
    reconciliation:id=>{
      const row=getState().finance.reconciliations.find(item=>item.id===id);
      if (row&&canApproveFinance(getRole())) dialog('ผลเปรียบเทียบ Statement',reconciliationDetails(row)+`<div class="modal-actions">${close}</div>`);
    },
    export:showExport, download:doExport
  };

  function handle(event) {
    const control=event.target.closest('[data-finance-action]');
    if (!control) return;
    const [action,id]=control.dataset.financeAction.split(':');
    handlers[action]?.(id,control);
  }
  root.addEventListener('click',handle);
  body.addEventListener('click',handle);
  return { render };
}

export function purchaseFields({ optional = false, needsTotal = optional } = {}) {
  return `<div class="finance-fields">
    ${select('status','สถานะชำระ',(optional ? opt('','ระบุภายหลัง') : '') + options({unpaid:'ยังไม่ชำระ',paid:'ชำระแล้ว',partial:'ชำระบางส่วน'}))}
    ${select(optional ? 'purchaseUnit' : 'unit','ฝั่งจัดซื้อ',options({'':'เลือกตามหมวดสินค้า',boardgame:units.boardgame,food:units.food}))}
    ${needsTotal ? moneyInput('total','ยอดซื้อรวม (ถ้ายังไม่ได้กรอกราคาทุน)','',!optional) : ''}
    ${select('account','บัญชีที่ใช้จ่าย (เมื่อจ่ายจริง)',opt('','เลือกบัญชี')+accountOptions())}
    ${moneyInput('paid','ยอดที่จ่าย (เฉพาะชำระบางส่วน)','',false)}
    ${dateInput('date','วันที่จ่ายจริง')}${dateInput('dueDate','ครบกำหนด (ถ้ามี)','',false)}
    ${input('backdate','เหตุผลเมื่อจ่ายย้อนหลัง')}${input('note','หมายเหตุการซื้อ')}
  </div>`;
}
