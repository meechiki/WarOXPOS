import { accounts, canViewFinance, canApproveFinance } from '../domain/finance.mjs';
import {
  cashBoxes, bankAccounts, businessDayStatus, businessHours, closingBlockers, businessDate, countOpening, confirmOpening, cancelOpening,
  startClosing, cancelClosing, countClosing, closingPlan, finishClosing, closingHistory, verifyDeposit, lineClosingSummary,
  requestClosingCorrection, decideClosingCorrection, setClosingReminder, recordClosingException, expensesForClosing
} from '../domain/cash-closing.mjs';
import { html } from './membership.mjs';
import { getExcelLibrary } from './tabular-files.mjs';

export const businessStatusLabel = {
  notOpened:'ยังไม่เปิดยอด', opening:'ตรวจนับก่อนเปิดยอด', open:'เปิดยอดแล้ว',
  closing:'กำลังปิดยอด', closed:'ปิดยอดแล้ว', cancelled:'ยกเลิกการเปิดยอด'
};
const labels={open:'เปิดยอดประจำวัน',close:'ปิดยอดประจำวัน',history:'ประวัติเปิด–ปิดยอด',issues:'แก้ไขและรายการผิดปกติ'};
const handlingNames={deposit:'นำฝากแล้ว',cashTransit:'เงินรอนำฝาก',cashCustody:'นำออกไปดูแล',drawings:'ถอนทุน',expense:'จ่ายรายจ่ายที่อนุมัติแล้ว'};
const number = new Intl.NumberFormat('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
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
const money = value => value===null || value===undefined ? '—' : number.format(value/100)+' บาท';
const labelDate = value => value ? new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium'}).format(new Date(value+'T00:00:00Z')) : '—';
const timestamp = value => value ? new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'}).format(value) : '—';
const moneyField = (name,label,required=true) => `<label>${html(label)}<input name="${name}" type="number" min="0" step="0.01" inputmode="decimal" ${required?'required':''}></label>`;
const noteField = (name,label,required=false) => `<label>${html(label)}<input name="${name}" maxlength="250" ${required?'required':''}></label>`;
const option = (value,caption) => `<option value="${html(value)}">${html(caption)}</option>`;
const selectField = (name,label,options) => `<label>${html(label)}<select name="${name}">${options}</select></label>`;
const action = (name,label,value='',kind='btn-ghost') => `<button type="button" class="${kind}" data-close-action="${name}" data-id="${html(value)}">${label}</button>`;
const submit = label => `<button type="submit" class="btn-green">${label}</button>`;
const evidenceField = (name='evidence') => `<label>รูปหลักฐาน (ถ้ามี)<input type="file" name="${name}" data-evidence accept="image/jpeg,image/png,image/webp"></label><div class="closing-evidence-preview" hidden><img alt="ตัวอย่างหลักฐาน"><button type="button" class="row-btn" data-remove-evidence>นำรูปออก</button></div>`;
const accountFields = (ids,prefix) => ids.map(id=>moneyField(prefix+id,accounts[id].name)).join('');
const table = (head,rows) => `<div class="closing-table" tabindex="0"><table><thead><tr>${head.map(column=>`<th>${column}</th>`).join('')}</tr></thead><tbody>
  ${rows.length ? rows.map(row=>`<tr>${row.map(cell=>`<td>${cell}</td>`).join('')}</tr>`).join('') : `<tr><td colspan="${head.length}">ไม่มีรายการ</td></tr>`}</tbody></table></div>`;
const words = value => value===null ? 'ยังไม่มียอดอ้างอิง' : value<0 ? 'ขาด '+money(-value) : value>0 ? 'เกิน '+money(value) : 'ยอดตรง';
const evidencePreview = file => file ? `<details class="closing-proof"><summary>ดูรูปหลักฐาน</summary><img src="${html(file.data)}" alt="${html(file.name)}"></details>` : '';
const readEvidence = async file => {
  if (!file?.size) return null;
  if (file.size>200*1024 || !['image/jpeg','image/png','image/webp'].includes(file.type)) throw new Error('เลือกรูป JPEG, PNG หรือ WebP ขนาดไม่เกิน 200 KB');
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve({name:file.name,data:reader.result});
    reader.onerror=()=>reject(new Error('อ่านรูปหลักฐานไม่ได้'));
    reader.readAsDataURL(file);
  });
};
const getValues = (ids,data,prefix='') => Object.fromEntries(ids.map(id=>[id,data.get(prefix+id)]));
const comparison = (ids,expected,actual,delta) => table(['บัญชี','ตามระบบ','ตรวจนับจริง','ผลต่าง'],ids.map(id=>[
  html(accounts[id].name),money(expected[id]),money(actual[id]),
  `<span class="${delta[id] ? 'closing-warning-text' : ''}">${words(delta[id])}</span>`
]));
const reasonLabel='ยังไม่ทราบ ขอเช็กภายหลัง';
function reasonFields(ids,prefix,delta) {
  return ids.filter(id=>delta[id]).map(id=>{
    const presets=accounts[id].method==='cash'
      ? ['เงินสดเข้า–ออกยังไม่บันทึก','ยอดรับหรือเงินทอนคลาดเคลื่อน']
      : ['ยอดโอนไม่ตรงวันทำการ','รายการโอนยังไม่บันทึก'];
    return `<div class="closing-reason"><label>${prefix==='reason-out-'?'โอนคืน · ':''}${html(accounts[id].name)} · ${words(delta[id])}
      <select name="${prefix+id}" required data-variance-reason>
        ${option('','เลือกเหตุผล')}${[reasonLabel,...presets].map(reason=>option(reason,reason)).join('')}${option('other','ระบุสาเหตุอื่น')}
      </select></label>
      <label hidden>ระบุสาเหตุ<input name="${prefix}note-${id}" maxlength="250"></label></div>`;
  }).join('');
}

const readReasons = (ids,data,prefix) => Object.fromEntries(ids.map(id=>{
  const selected=data.get(prefix+id);
  return [id,selected==='other'?data.get(prefix+'note-'+id):selected];
}));

export function createCashClosingUI({ getState,getRole,transact,roles,showToast,getDrafts,navigate }) {
  const root=document.getElementById('closing-view');
  const user = actor => roles[actor]?.name || actor || '—';
  let tab='open';
  let recount=false;
  let preview=null;
  let selected='';
  let issueDetail=null;
  let lastState='';
  let historyFilters={from:'',to:'',actor:'',status:''};
  const senior = ()=>canViewFinance(getRole());
  const stateOf = ()=>businessDayStatus(getState(),Date.now());
  const history = ()=>closingHistory(getState(),getRole());
  const form=(name,body,label)=>`<form data-close-form="${name}">${body}<p class="finance-error" role="alert" hidden></p>
    <div class="closing-actions">${submit(label)}</div></form>`;
  const message=(title,copy)=>`<div class="closing-note"><strong>${title}</strong><p>${copy}</p></div>`;
  const boxGroup=(title,fields)=>`<fieldset class="closing-fieldset"><legend>${title}</legend><div class="closing-fields">${fields}</div></fieldset>`;
  const varianceSection = fields => fields ? boxGroup('สาเหตุที่ยอดต่างกัน',fields) : '';
  const main = content => `<div class="closing-content">${content}</div>`;

  function select(name) {
    if (labels[name]) tab=name;
    recount=false;
    preview=null;
    selected='';
    issueDetail=null;
  }

  function render() {
    const {day,status,overdue}=stateOf();
    const heading=overdue?'มีรอบวันก่อนที่ยังไม่ปิด':businessStatusLabel[status];
    root.innerHTML=`<div class="closing-tabs inventory-tabs" role="group" aria-label="เมนูเปิด–ปิดยอด">
      ${Object.entries(labels).map(([key,value])=>`<button type="button" data-close-action="tab" data-id="${key}" aria-pressed="${key===tab}">${value}</button>`).join('')}
    </div><section class="card closing-panel">
      <header class="closing-heading"><div><h3>${labels[tab]}</h3><p>${day ? labelDate(day.date) : labelDate(businessDate(Date.now()))} · ${heading} · รอบวันตัดเวลา 05:00 น. (รองรับรอบดึก Poker)</p></div></header>
      ${({open:openView,close:closeView,history:historyView,issues:issuesView}[tab])()}
    </section>`;
  }

  function openView() {
    const {day,status,overdue}=stateOf();
    if (status==='closed') return main(message('ปิดยอดวันนี้แล้ว','ประวัติรอบนี้เปิดดูได้ทุกเมื่อ')+action('history-detail','ดูสรุปปิดยอด',day.id,'btn-primary'));
    if (status==='open'||status==='closing') return main(message(overdue?'กรุณาปิดยอดรอบเดิมก่อน':'รอบนี้เปิดยอดแล้ว',
      'เปิดโดย '+html(user(day.openedBy))+' · '+timestamp(day.openedAt))+action('tab','ไปหน้าปิดยอด','close','btn-primary'));
    if (day?.status==='opening') {
      const opening=day.opening;
      return main(comparison(cashBoxes,opening.expected,opening.actual,opening.delta)+evidencePreview(opening.evidence)+
        form('confirm-opening',`${varianceSection(reasonFields(cashBoxes,'reason-',opening.delta))}
          <input type="hidden" name="day" value="${html(day.id)}">
          ${action('cancel-opening','ยกเลิกและตรวจนับใหม่',day.id)}`,'ยืนยันเปิดยอด'));
    }
    const {opening,closing}=businessHours(getState());
    return main(form('count-opening',message('ตรวจนับเงินสดทั้งสองกล่อง',`เปิดยอดได้ตั้งแต่ ${html(opening)} น. · ปิดร้าน ${html(closing)} น. กรอกยอดที่นับได้จริงเพื่อเปรียบเทียบกับยอดอ้างอิง`)+
      boxGroup('เงินสดที่นับได้',accountFields(cashBoxes,'cash-'))+
      `<div class="closing-fields">${noteField('note','หมายเหตุ (ถ้ามี)')}${evidenceField()}</div>`,'ยืนยันผลตรวจนับ'));
  }

  function blockerView() {
    const blockers=closingBlockers(getState(),getDrafts());
    const {sessions,held,carts,payments}=blockers;
    if (!(sessions.length||held.length||carts||payments)) return message('ไม่มีรายการขายค้าง','เริ่มตรวจนับเงินสดและยอดโอนได้');
    return `<div class="closing-note closing-warning"><strong>จัดการรายการค้างก่อนปิดยอด</strong><ul>
      ${sessions.length ? `<li>ลูกค้าค้าง ${sessions.length} คน · ${sessions.map(member=>html(member.table)+' / ป้าย '+String(member.tag).padStart(2,'0')).join(', ')} ${action('navigate','ไปโต๊ะและลูกค้า','checkin','row-btn')}</li>` : ''}
      ${held.length ? `<li>บิลพัก ${held.length} ใบ · ${held.map(html).join(', ')} ${action('navigate','ไปหน้าขายสินค้า','sales','row-btn')}</li>` : ''}
      ${carts ? `<li>ตะกร้าค้าง ${carts} รายการ ${action('navigate','ไปหน้าขายสินค้า','sales','row-btn')}</li>` : ''}
      ${payments ? `<li>กำลังชำระเงิน ${payments} รายการ · กรุณากลับไปยังแท็บที่เริ่มชำระเงิน</li>` : ''}
      </ul></div>`;
  }

  function refreshBlockers() {
    const element=root.querySelector('[data-blockers]');
    if (element) element.innerHTML=blockerView();
  }

  function closeView() {
    const {day,status,overdue}=stateOf();
    const justClosed=selected && history().find(row=>row.id===selected && row.status==='closed');
    if (justClosed) return main(closeDetail(justClosed));
    if (status==='notOpened') return main(message('ยังไม่เปิดยอดประจำวัน','เริ่มที่หน้าตรวจนับเงินสดก่อนเปิดร้าน')+action('tab','ไปหน้าเปิดยอด','open','btn-primary'));
    if (status==='closed') return main(closeDetail(day));
    if (status==='open') return main(
      (overdue ? message('กำลังจัดการรอบวันก่อน',labelDate(day.date)) : '')+
      `<div data-blockers>${blockerView()}</div>`+
      `<div class="closing-actions">${action('start','เริ่มปิดยอด',day.id,'btn-primary')}
        ${senior() ? action('exception','บันทึกว่าตรวจสอบยอดจริงไม่ได้',day.id) : ''}</div>`);
    const attempt=day.attempts.find(item=>item.id===day.work.latest);
    if (preview?.day===day.id && preview?.input.attempt===attempt?.id) {
      return main(`<h4>ตรวจสอบสรุปก่อนยืนยันปิดยอด</h4><p>เปิดโดย ${html(user(day.openedBy))} · ${timestamp(day.openedAt)} | ผู้ปิดยอด ${html(user(getRole()))}</p>
        ${planView(preview.plan)}${form('finish','<p>เมื่อยืนยัน ระบบจะบันทึกสรุปประจำวันและยอดเงินคงเหลือในแต่ละกล่อง</p>'+
          action('edit-plan','กลับไปแก้ข้อมูล'),'ยืนยันปิดยอด')}`);
    }
    if (!attempt || recount) {
      const title=day.attempts.length?'ตรวจนับใหม่หลังเห็นยอดระบบ':'ตรวจนับจริงก่อนดูยอดระบบ';
      return main(form('count-closing',message(title,'กรอกยอดเงินสดที่นับได้และยอดโอนรับตามรายการของรอบนี้จากแอปธนาคาร หากรอบนี้ไม่มีเงินโอนรับจากรายการในร้าน ให้กรอก 0 บาท')+
        `<input type="hidden" name="day" value="${html(day.id)}"><input type="hidden" name="previous" value="${html(day.work.latest||'')}">`+
        boxGroup('นับเงินสด',accountFields(cashBoxes,'cash-'))+boxGroup('ตรวจยอดเงินโอนเข้าจากการขายและการเช่า',accountFields(bankAccounts,'bank-'))+
        `<details class="closing-handling"><summary>ตรวจยอดโอนคืนจากการเช่า (ถ้ามี)</summary>
          <div class="closing-fields">${bankAccounts.map(id=>moneyField('bank-out-'+id,accounts[id].name,false)).join('')}</div></details>`+
        `<div class="closing-fields">${day.attempts.length?noteField('reason','เหตุผลที่ตรวจนับใหม่',true):''}${evidenceField()}</div>`+
        action('cancel-closing','ยกเลิกการปิดยอด',day.id),'ยืนยันผลตรวจนับ'));
    }
    return main(`<h4>ผลตรวจนับครั้งที่ ${attempt.number}${attempt.recount?' · ตรวจใหม่หลังเห็นยอดระบบ':''}</h4>${countView(attempt)}
      <div class="closing-actions">${action('recount','ตรวจนับใหม่')}${action('cancel-closing','ยกเลิกการปิดยอด',day.id)}</div>
      ${form('plan',`<input type="hidden" name="day" value="${html(day.id)}"><input type="hidden" name="attempt" value="${html(attempt.id)}">
        ${varianceSection(reasonFields(cashBoxes,'reason-',attempt.cashDelta)+reasonFields(bankAccounts,'reason-',attempt.bankDelta)+reasonFields(bankAccounts,'reason-out-',attempt.bankOutDelta || {}))}
        <h4>จัดการเงินสดหลังตรวจนับ</h4><p>เว้นช่องยอดเงินว่างเพื่อเก็บเงินไว้ในกล่อง</p>
        ${cashBoxes.map(id=>handlingFields(id)).join('')}${noteField('note','หมายเหตุปิดยอด (ถ้ามี)')}`,'ตรวจสอบสรุป')}`);
  }

  function handlingFields(id) {
    const expenses=expensesForClosing(getState(),id,getRole());
    return `<details class="closing-handling"><summary>${html(accounts[id].name)}</summary>
      <div class="closing-fields">
        ${moneyField('deposit-'+id,'ยอดนำฝาก',false)}
        ${selectField('destination-'+id,'บัญชีปลายทาง',option('','เลือกบัญชี')+bankAccounts.map(key=>option(key,accounts[key].name)).join(''))}
        ${selectField('confirmation-'+id,'สถานะนำฝาก',option('pending','รอนำฝาก')+option('confirmed','ฝากสำเร็จแล้ว'))}
        ${noteField('depositNote-'+id,'หมายเหตุนำฝาก')}${evidenceField('depositEvidence-'+id)}
        ${moneyField('withdraw-'+id,'ยอดนำออก',false)}
        ${selectField('type-'+id,'วัตถุประสงค์',option('cashCustody','นำไปดูแลหรือเก็บรักษา')+(getRole()==='owner'?option('drawings','ถอนทุนจริง'):'')+
          (expenses.length?option('expense','จ่ายรายจ่ายที่อนุมัติแล้ว'):''))}
        ${expenses.length?selectField('expense-'+id,'รายจ่ายที่อนุมัติแล้ว',option('','เลือกรายจ่าย')+expenses.map(row=>option(row.id,row.note+' · '+money(-row.amount))).join('')):''}
        ${noteField('withdrawNote-'+id,'นำไปที่ไหน / เพื่ออะไร')}
      </div></details>`;
  }

  function countView(attempt) {
    const showRefund=bankAccounts.some(key=>attempt.actualBankOut?.[key]||attempt.expected.rentalBankOut?.[key]);
    return comparison(cashBoxes,Object.fromEntries(cashBoxes.map(key=>[key,attempt.expected.cash[key].expected])),attempt.actual,attempt.cashDelta)+
      comparison(bankAccounts,attempt.expected.bank,attempt.actualBank,attempt.bankDelta)+
      (showRefund?'<h4>ตรวจยอดโอนคืนจากการเช่า</h4>'+comparison(bankAccounts,attempt.expected.rentalBankOut,attempt.actualBankOut,attempt.bankOutDelta):'')+
      evidencePreview(attempt.evidence);
  }

  function planView(plan) {
    return table(['กล่องเงินสด','ตั้งต้น','ขายเงินสด','เงินเข้าอื่น','เงินออก','เหลือในกล่อง'],cashBoxes.map(id=>{
      const cash=plan.attempt.expected.cash[id];
      const handling=plan.handling[id];
      return [html(accounts[id].name),money(cash.opening),money(cash.sales),money(cash.otherIn),money(cash.out),
        `<strong>${money(handling.remaining)}</strong>${handling.items.map(item=>'<br>'+html(handlingNames[item.type])+' '+money(item.amount)+
          (item.destination?' · '+html(accounts[item.destination].name):'')+evidencePreview(item.evidence)).join('')}`];
    }))+countView(plan.attempt)+
      [...Object.entries(plan.cashReasons),...Object.entries(plan.bankReasons),...Object.entries(plan.bankOutReasons||{})]
        .filter(([,value])=>value).map(([key,value])=>`<p>${html(accounts[key].name)} · ${html(value)}</p>`).join('')+
      (plan.note?`<p>หมายเหตุ ${html(plan.note)}</p>`:'');
  }

  function closeDetail(day) {
    if (!day) return '';
    const events=day.events.map(event=>`<p>${html(event.type)} · ${html(event.reason||'')} · ${html(user(event.actor))} · ${timestamp(event.at)}</p>`).join('');
    if (!day.closing) return `<section class="closing-summary"><h4>${labelDate(day.date)} · ${businessStatusLabel[day.status]}</h4>
      <p>เปิดโดย ${html(user(day.openedBy))} · ${timestamp(day.openedAt)}</p>${events}</section>`;
    const stored=day.closing;
    return `<div class="closing-summary"><h4>ปิดยอดแล้ว · ${labelDate(day.date)}</h4>
      <p>เปิด ${timestamp(day.openedAt)} · ${html(user(day.openedBy))} | ปิด ${timestamp(stored.closedAt)} · ${html(user(stored.closedBy))}</p>
      ${planView(stored)}
      ${day.pendingDeposits.filter(item=>!item.confirmedAt).map(item=>`<p>${html(accounts[item.account].name)} · รอนำฝาก ${money(item.amount)} ${action('verify-deposit','ยืนยันว่าฝากแล้ว',day.id+'|'+item.id)}</p>`).join('')}
      <details class="closing-handling"><summary>ประวัติการตรวจนับและหลักฐาน (${day.attempts.length} ครั้ง)</summary>
      ${evidencePreview(day.opening.evidence)}
      ${day.attempts.map(attempt=>`<h4>ครั้งที่ ${attempt.number} · ${timestamp(attempt.countedAt)} · ${html(user(attempt.countedBy))}</h4>
        ${attempt.recount?`<p>ตรวจใหม่หลังเห็นยอดระบบ · ${html(attempt.reason)}</p>`:''}${countView(attempt)}`).join('')}
      ${events}
      </details>
      <details class="closing-handling"><summary>ข้อความสรุปสำหรับ LINE</summary>
        <textarea readonly rows="9" aria-label="ข้อความสรุปสำหรับ LINE">${html(lineClosingSummary(day,roles))}</textarea>
        ${action('copy-line','คัดลอกข้อความ',day.id,'btn-primary')}
      </details>
      ${action('correction','ขอแก้ยอดเงินคงเหลือ',day.id)}
    </div>`;
  }

  const anyDifference = day => [day.opening.delta,day.closing?.attempt.cashDelta,day.closing?.attempt.bankDelta,day.closing?.attempt.bankOutDelta]
    .some(group=>Object.values(group??{}).some(value=>value));
  function filteredHistory() {
    const {from,to,actor,status}=historyFilters;
    return history().filter(day=>(!from||day.date>=from)&&(!to||day.date<=to)&&
      (!actor||day.participants.includes(actor))&&
      (!status || (status==='matched'&&day.status==='closed'&&!anyDifference(day)) || (status==='difference'&&anyDifference(day)) ||
        (status==='exception'&&day.events.length>0)));
  }

  function historyView() {
    const entries=filteredHistory();
    const day=history().find(item=>item.id===selected);
    return main(`<div class="closing-fields" data-close-filters>
      ${['from','to'].map(key=>`<label>${key==='from'?'ตั้งแต่วันที่':'ถึงวันที่'}<input type="text" inputmode="numeric" placeholder="31/12/2026" maxlength="10" autocomplete="off" data-dmy-date name="${key}" value="${html(isoToDmy(historyFilters[key]))}"></label>`).join('')}
      ${selectField('actor','พนักงาน',option('','ทุกคน')+Object.keys(roles).map(key=>option(key,user(key))).join(''))}
      ${selectField('status','สถานะ',option('','ทุกสถานะ')+option('matched','ยอดตรง')+option('difference','มีผลต่าง')+option('exception','ผิดปกติ'))}
    </div>${senior()?`<div class="closing-actions">${action('export','CSV','csv')}${action('export','Excel','xlsx')}${action('export','พิมพ์ / PDF','pdf')}</div>`:''}
    ${table(['วันทำการ','ผู้เปิด / ผู้ปิด','สถานะ','ผลต่าง','รายละเอียด'],entries.map(row=>[labelDate(row.date),
      html(user(row.openedBy))+' / '+html(user(row.closing?.closedBy)),businessStatusLabel[row.status],anyDifference(row)?'มีผลต่าง':'—',
      action('history-detail','ดูรายละเอียด',row.id,'row-btn')]))}
    ${day?closeDetail(day):''}`);
  }

  function issuesView() {
    const entries=history();
    const allowed=new Set(entries.map(day=>day.id));
    const corrections=getState().cashClosing.corrections.filter(item=>allowed.has(item.dayId));
    return main(`<h4>รายการที่ต้องตรวจสอบ</h4>
      ${table(['วันทำการ','เหตุการณ์','รายละเอียด'],entries.filter(day=>anyDifference(day)||day.events.length||day.pendingDeposits.some(item=>!item.confirmedAt))
        .map(day=>[labelDate(day.date),[
          anyDifference(day)?'ยอดนับหรือยอดโอนต่างจากระบบ':'',
          day.events.length?'มีเหตุการณ์ผิดปกติ':'',
          day.pendingDeposits.some(item=>!item.confirmedAt)?'มีเงินรอนำฝาก':''
        ].filter(Boolean).join(' · '),action('history-detail','ดูรายละเอียด',day.id,'row-btn')]))}
      <h4>ประวัติการแก้ยอดเงินคงเหลือ</h4>
      ${table(['กล่อง / รอบปิดยอด','ยอดปิดเดิม','ยอดก่อนแก้','ยอดที่ขอแก้','เหตุผล / ผู้ขอ','ผลพิจารณา'],corrections.slice().reverse().map(item=>[
        html(accounts[item.account].name)+'<br>'+html(item.closingId),money(item.original),money(item.before),money(item.after),
        html(item.reason)+' · '+html(user(item.actor)),item.status==='pending' ? (canApproveFinance(getRole())?action('decide','พิจารณา',item.id,'row-btn'):'รออนุมัติ') :
          `${item.status==='approved'?'อนุมัติแล้ว':'ปฏิเสธ'} · ${html(user(item.decidedBy))} · ${timestamp(item.decidedAt)} ${html(item.decisionNote||'')}`
      ]))}
      ${['owner','mee','manager'].includes(getRole())?form('reminder',`<div class="closing-fields"><label>แจ้งก่อนปิดร้าน (นาที)<input name="minutes" type="number" min="0" max="180"
        value="${getState().cashClosing.reminderMinutes}" required></label></div><p>การแจ้งเตือนปรากฏขณะเปิดระบบ</p>`,'บันทึกแจ้งเตือน'):''}`);
  }

  function issueForm(name,id) {
    issueDetail=name;
    const panel=root.querySelector('.closing-content');
    const cancel=action('dismiss','กลับ');
    const note=noteField('note','เหตุผล / รายละเอียด',true);
    const hidden=`<input type="hidden" name="id" value="${html(id)}">`;
    const forms={
      'cancel-closing':()=>form(name,hidden+note+cancel,'ยืนยันยกเลิกการปิดยอด'),
      exception:()=>form(name,hidden+note+cancel,'บันทึกเหตุการณ์ผิดปกติ'),
      'verify-deposit':()=>form(name,hidden+noteField('note','เลขที่ใบนำฝากหรือหลักฐานอ้างอิง',true)+cancel,'ยืนยันการฝาก'),
      correction:()=>form(name,hidden+selectField('account','กล่องเงินสด',cashBoxes.map(key=>option(key,accounts[key].name)).join(''))+
        moneyField('amount','ยอดเงินคงเหลือที่ถูกต้อง')+note+cancel,'ส่งคำขอแก้ไข'),
      decide:()=>form(name,hidden+selectField('decision','ผลพิจารณา',option('approve','อนุมัติ')+option('reject','ปฏิเสธ'))+
        noteField('note','หมายเหตุ (จำเป็นเมื่อปฏิเสธ)')+cancel,'บันทึกผลพิจารณา')
    };
    panel.innerHTML=forms[name]();
    panel.querySelector('input:not([type=hidden]),select')?.focus();
  }

  async function parsePlan(data) {
    const handling=Object.fromEntries(await Promise.all(cashBoxes.map(async id=>[id,{
      deposit:data.get('deposit-'+id), withdraw:data.get('withdraw-'+id), bank:data.get('destination-'+id), confirmed:data.get('confirmation-'+id)==='confirmed',
      withdrawType:data.get('type-'+id), withdrawNote:data.get('withdrawNote-'+id), expense:data.get('expense-'+id), depositNote:data.get('depositNote-'+id),
      depositEvidence:await readEvidence(data.get('depositEvidence-'+id))
    }])));
    return {attempt:data.get('attempt'), handling, note:data.get('note'), cashReasons:readReasons(cashBoxes,data,'reason-'),
      bankReasons:readReasons(bankAccounts,data,'reason-'),bankOutReasons:readReasons(bankAccounts,data,'reason-out-')};
  }

  async function onSubmit(event) {
    const form=event.target.closest('[data-close-form]');
    if (!form) return;
    event.preventDefault();
    const data=new FormData(form);
    const actor=getRole(), now=Date.now(), day=data.get('day'), id=data.get('id');
    const error=form.querySelector('.finance-error');
    const button=form.querySelector('[type=submit]');
    if (button.disabled) return;
    button.disabled=true;
    error.hidden=true;
    try {
      switch(form.dataset.closeForm) {
        case 'count-opening': {
          const input={cash:getValues(cashBoxes,data,'cash-'),note:data.get('note'),evidence:await readEvidence(data.get('evidence'))};
          await transact(state=>countOpening(state,input,actor,now));
          break;
        }
        case 'confirm-opening':
          await transact(state=>confirmOpening(state,day,readReasons(cashBoxes,data,'reason-'),actor,now));
          showToast('เปิดยอดประจำวันแล้ว');
          break;
        case 'count-closing': {
          const input={cash:getValues(cashBoxes,data,'cash-'),bank:getValues(bankAccounts,data,'bank-'),bankOut:getValues(bankAccounts,data,'bank-out-'),
            reason:data.get('reason'),previous:data.get('previous'),evidence:await readEvidence(data.get('evidence'))};
          await transact(state=>countClosing(state,day,input,actor,now));
          recount=false;
          break;
        }
        case 'plan': {
          const input=await parsePlan(data);
          preview={day,input,plan:closingPlan(getState(),day,input,actor)};
          break;
        }
        case 'finish':
          if (!preview) throw new Error('กรุณาตรวจสอบสรุปก่อนยืนยัน');
          await transact(state=>finishClosing(state,preview.day,preview.input,getDrafts(),actor,now));
          selected=preview.day;
          preview=null;
          showToast('ปิดยอดประจำวันแล้ว');
          break;
        case 'cancel-closing':
          await transact(state=>cancelClosing(state,id,data.get('note'),actor,now));
          break;
        case 'exception':
          await transact(state=>recordClosingException(state,id,data.get('note'),actor,now));
          showToast('บันทึกเหตุการณ์ผิดปกติแล้ว');
          break;
        case 'verify-deposit': {
          const [dayId,depositId]=id.split('|');
          await transact(state=>verifyDeposit(state,dayId,depositId,data.get('note'),actor,now));
          break;
        }
        case 'correction':
          await transact(state=>requestClosingCorrection(state,id,Object.fromEntries(data),actor,now));
          select('issues');
          showToast('ส่งแก้ไขให้ผู้มีสิทธิ์พิจารณาแล้ว');
          break;
        case 'decide':
          await transact(state=>decideClosingCorrection(state,id,data.get('decision')==='approve',data.get('note'),actor,now));
          break;
        case 'reminder':
          await transact(state=>setClosingReminder(state,data.get('minutes'),actor));
          break;
      }
      issueDetail=null;
      draw();
    } catch(failure) {
      error.textContent=failure.message;
      error.hidden=false;
    } finally { button.disabled=false; }
  }

  async function exportHistory(kind) {
    if (!senior()) return;
    const rows=[['วันทำการ','เปิดโดย','เวลาที่เปิด','ปิดโดย','เวลาที่ปิด','บัญชี','เงินสดตั้งต้น','เงินคงเหลือ','ผลต่างเงินสด','ผลต่างเงินโอน','สถานะ','รหัสปิดยอด']];
    for (const day of filteredHistory()) {
      for (const key of cashBoxes) {
        const bank=bankAccounts.find(id=>accounts[id].unit===accounts[key].unit);
        const closing=day.closing;
        rows.push([day.date,user(day.openedBy),timestamp(day.openedAt),user(closing?.closedBy),timestamp(closing?.closedAt),accounts[key].name,
          day.opening.actual[key]/100,closing?closing.handling[key].remaining/100:'',closing?closing.attempt.cashDelta[key]/100:'',
          closing?closing.attempt.bankDelta[bank]/100:'',businessStatusLabel[day.status],closing?.id||'']);
      }
    }
    if (kind==='pdf') {
      document.getElementById('finance-print-report')?.remove();
      const page=document.createElement('section');
      page.id='finance-print-report';
      page.innerHTML='<h1>WAROX POS · สรุปเปิด–ปิดยอด</h1>'+table(rows[0].map(html),rows.slice(1).map(row=>row.map(html)));
      document.body.append(page);
      document.body.classList.add('finance-printing');
      window.addEventListener('afterprint',()=>{page.remove();document.body.classList.remove('finance-printing');},{once:true});
      window.print();
      return;
    }
    let file;
    if (kind==='xlsx') {
      const excel=await getExcelLibrary();
      const book=excel.utils.book_new();
      excel.utils.book_append_sheet(book,excel.utils.aoa_to_sheet(rows),'Cash Closing');
      file=new Blob([excel.write(book,{type:'array',bookType:'xlsx'})],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    } else {
      const safe=value=>typeof value==='string'&&/^\s*[=+@-]/.test(value)?"'"+value:value;
      const content=rows.map(row=>row.map(value=>'"'+String(safe(value)).replaceAll('"','""')+'"').join(',')).join('\r\n');
      file=new Blob(['\uFEFF'+content],{type:'text/csv;charset=utf-8'});
    }
    const url=URL.createObjectURL(file);
    const link=document.createElement('a');
    link.href=url;
    link.download='warox-cash-closing-'+businessDate(Date.now())+'.'+kind;
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }

  async function onClick(event) {
    const remove=event.target.closest('[data-remove-evidence]');
    if (remove) {
      const preview=remove.parentElement;
      preview.previousElementSibling.querySelector('input').value='';
      preview.querySelector('img').removeAttribute('src');
      preview.hidden=true;
      return;
    }
    const button=event.target.closest('[data-close-action]');
    if (!button || button.disabled) return;
    const {closeAction:name,id}=button.dataset;
    const actor=getRole();
    button.disabled=true;
    try {
      if (name==='tab') { select(id);draw(); }
      else if (name==='navigate') navigate(id);
      else if (name==='history-detail') { select('history');selected=id;draw();root.querySelector('.closing-summary')?.scrollIntoView({block:'nearest'}); }
      else if (name==='cancel-opening') { await transact(state=>cancelOpening(state,id,actor,Date.now()));draw(); }
      else if (name==='start') { await transact(state=>startClosing(state,id,getDrafts(),actor,Date.now()));draw(); }
      else if (name==='recount') { recount=true;draw(); }
      else if (name==='edit-plan') { preview=null;draw(); }
      else if (name==='dismiss') { issueDetail=null;draw(); }
      else if (name==='copy-line') {
        const day=history().find(row=>row.id===id);
        await navigator.clipboard.writeText(lineClosingSummary(day,roles));
        showToast('คัดลอกข้อความแล้ว');
      }
      else if (name==='export') await exportHistory(id);
      else issueForm(name,id);
    } catch (failure) { showToast(failure.message); }
    finally { button.disabled=false; }
  }

  function draw() {
    lastState=JSON.stringify(getState().cashClosing);
    render();
    const filters=root.querySelector('[data-close-filters]');
    if (filters) for (const select of filters.querySelectorAll('select')) select.value=historyFilters[select.name];
  }
  function refresh() {
    if (!issueDetail && lastState!==JSON.stringify(getState().cashClosing)) draw();
    else refreshBlockers();
  }

  root.addEventListener('submit',onSubmit);
  root.addEventListener('click',onClick);
  root.addEventListener('change',async event=>{
    const target=event.target;
    if (target.matches('[data-variance-reason]')) {
      const detail=target.parentElement.nextElementSibling;
      const input=detail.querySelector('input');
      detail.hidden=target.value!=='other';
      input.required=!detail.hidden;
      if (!detail.hidden) input.focus();
    } else if (target.closest('[data-close-filters]')) {
      let nextVal = target.value;
      if (target.dataset.dmyDate !== undefined) {
        const iso = dmyToIso(target.value);
        if (target.value.trim() && !iso) return;
        nextVal = iso || '';
      }
      historyFilters={...historyFilters,[target.name]:nextVal};
      draw();
      root.querySelector(`[data-close-filters] [name="${target.name}"]`)?.focus();
    } else if (target.matches('[data-evidence]')) {
      const preview=target.parentElement.nextElementSibling;
      try {
        const file=target.files[0];
        const data=await readEvidence(file);
        if (target.files[0]!==file || !target.isConnected) return;
        preview.hidden=!data;
        if (data) preview.querySelector('img').src=data.data;
      } catch(error) { target.value='';preview.hidden=true;showToast(error.message); }
    }
  });
  return { render:()=>{ if (!issueDetail) draw(); },select,refreshBlockers,refresh };
}
