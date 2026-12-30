import { shopDateTime } from '../domain/membership.mjs';
import { canApproveFinance, canViewFinance } from '../domain/finance.mjs';
import { guideLibraryUrl } from '../domain/rental-catalog.mjs';
import {
  RENTAL_DAY, rentalDateTime, rentalCatalog, rentalMaster, importRentalCatalog, configureRentalGame, saveRentalCopy,
  findRentalCopy, quoteRental, createRentalOrder, rentalStatus, rentalHistory, rentalMetrics, rentalLateQuote, rentalReturnQuote,
  preparePickup, changeReservedCopy, inspectBeforeRental, handoverRental, proposeRentalExtension, cancelRentalExtension, returnRentalItems,
  requestRentalRefund, decideRentalRefund, completeRentalRefund, cancelRentalOrder, saveRentalSettings, saveRentalPromotion,
  recognizePendingRental, reportRentalNoShow, rentalReports
} from '../domain/rental.mjs';
import { html } from './membership.mjs';
import { drawBarcode } from './barcode.mjs';
import { readImport } from './tabular-files.mjs';

const tabNames={active:'รายการเช่า',bookings:'จองล่วงหน้า',returns:'รับคืนเกม',games:'เกมที่ให้เช่า',history:'ประวัติการเช่า'};
const statusNames={awaitingPayment:'รอชำระ',ready:'ชำระครบ',pickup:'พร้อมให้มารับ',active:'กำลังเช่า',
  partial:'คืนบางส่วน',settlement:'รอเคลียร์ยอด',completed:'เสร็จสิ้น',lost:'สูญหาย / ยอดค้าง',cancelled:'ยกเลิก',
  noShow:'ไม่มารับ',noShowReview:'ไม่มารับ · รอพิจารณา',cancelPending:'รอคืนเงินยกเลิก',available:'พร้อมให้เช่า',rented:'กำลังเช่า',
  inspection:'รอตรวจสอบ',maintenance:'ซ่อมแซม',unavailable:'ไม่พร้อมใช้งาน',pending:'รออนุมัติ',
  approved:'อนุมัติแล้ว รอจ่ายจริง',rejected:'ปฏิเสธ',paid:'คืนเงินจริงแล้ว'};
const methods={cash:'เงินสด',transfer:'เงินโอน',mixed:'ผสม',none:'ไม่มีเงินรับเพิ่ม'};
const formatMoney=new Intl.NumberFormat('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const money=value=>value===null||value===undefined?'—':formatMoney.format(value/100)+' บาท';
const thDate=new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
const time=value=>value&&Number.isFinite(value)?thDate.format(value):'—';
const stamp=value=>{const local=shopDateTime(value);return local.date+'T'+local.time.slice(0,5);};
const today=()=>shopDateTime(Date.now()).date;
const button=(action,label,id='',css='btn-ghost')=>`<button type="button" class="${css}" data-rental-action="${action}" data-id="${html(id)}">${label}</button>`;
const option=(id,name,selected='')=>`<option value="${html(id)}"${id===selected?' selected':''}>${html(name)}</option>`;
const options=(items,selected)=>Object.entries(items).map(([id,caption])=>option(id,caption,selected)).join('');
const field=(name,label,value='',attrs='')=>`<label class="field-label">${label}<input name="${name}" value="${html(value)}" ${attrs}></label>`;
const check=(name,label,set=false)=>`<label class="rental-check"><input type="checkbox" name="${name}"${set?' checked':''}> ${label}</label>`;
const select=(name,label,choices)=>`<label class="field-label">${label}<select name="${name}">${choices}</select></label>`;
const cost=(name,label,value=null,required=false)=>field(name,label,value===null?'':value/100,`type="number" min="0" step="0.01" inputmode="decimal" ${required?'required':''}`);
const note=(name,label,value='',required=false)=>field(name,label,value,`maxlength="240" ${required?'required':''}`);
const local=(name,label,value)=>field(name,label,value,'type="datetime-local" required');
const grid=fields=>`<div class="rental-fields">${fields}</div>`;
const table=(columns,rows)=>`<div class="table-wrap rental-table" tabindex="0"><table><thead><tr>${columns.map(value=>`<th scope="col">${value}</th>`).join('')}</tr></thead>
  <tbody>${rows.length?rows.map(row=>`<tr>${row.map(value=>`<td>${value}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${columns.length}">ไม่มีรายการ</td></tr>`}</tbody></table></div>`;
const status=key=>`<span class="finance-status" data-status="${html(key)}">${html(statusNames[key]||key)}</span>`;
const submit=label=>`<button type="submit" class="btn-green">${label}</button>`;
const value=(form,key)=>form.elements.namedItem(key)?.value||'';
const number=value=>Number(value||0);
const checked=(form,key)=>Boolean(form.elements.namedItem(key)?.checked);
const canConfigure=role=>['owner','mee'].includes(role);

export function createRentalUI({ getState,getRole,transact,showToast,closeModal,openPayment,roles,normalizeBarcode,markRefundPending }) {
  const $=id=>document.getElementById(id);
  const root=$('rental-view');
  const modal=$('modal-body');
  const records=()=>getState().rental;
  const employee=role=>roles[role]?.name||role||'—';
  const senior=()=>canViewFinance(getRole());
  const orderFor=id=>records().orders.find(order=>order.id===id);
  let tab='active';
  let filters={query:'',status:'',from:'',to:''};
  let mode='';
  let page=0;

  function render() {
    const {available,rented,reservations,dueToday,overdue,inspection,damaged}=rentalMetrics(getState(),Date.now());
    const counters=[['ready','กล่องพร้อมให้เช่า',available],['out','กล่องกำลังเช่า',rented],['reservations','จองล่วงหน้า',reservations],
      ['today','ครบกำหนดวันนี้',dueToday],['late','เกินกำหนด',overdue],['inspection','รอตรวจสอบ',inspection],['damaged','เสียหายหรือสูญหาย',damaged]];
    root.innerHTML=`<div class="rental-kpis">${counters.map(([key,label,total])=>
      `<button type="button" class="kpi-card" data-rental-action="metric" data-id="${key}" aria-pressed="${key===mode}"><span>${label}</span><strong>${total}</strong></button>`).join('')}</div>
      <div class="rental-top"><div class="inventory-tabs rental-tabs" role="group" aria-label="เมนูเช่าบอร์ดเกม">
      ${Object.entries(tabNames).map(([id,caption])=>`<button type="button" data-rental-action="tab" data-id="${id}" aria-pressed="${tab===id}">${caption}</button>`).join('')}
      </div>${button('create','+ สร้างรายการเช่า','','btn-primary')}</div>
      <section class="card rental-panel" id="rental-panel"></section>`;
    renderPanel();
  }

  function renderPanel() {
    const panel=$('rental-panel');
    if (tab==='games') {
      panel.innerHTML=gamesView();
      renderGamesRows();
    } else {
      panel.innerHTML=ordersView();
      renderOrderRows();
    }
  }

  function openDialog(title,content) {
    $('modal-title').textContent=title;
    $('modal-status').className='status-badge playing';
    $('modal-status').textContent='เช่าบอร์ดเกม';
    modal.innerHTML=`<div class="rental-dialog">${content}</div>`;
    $('tag-modal').hidden=false;
    modal.closest('.modal').classList.add('members-dialog');
  }

  const close=button('close','ปิด');
  function formDialog(title,body,saveLabel,handler,onSaved,savedMessage='บันทึกแล้ว') {
    openDialog(title,`<form class="rental-form">${body}<p class="finance-error" role="alert" hidden></p>
      <div class="modal-actions">${submit(saveLabel)}${close}</div></form>`);
    const form=modal.querySelector('form');
    form.onsubmit=async event=>{
      event.preventDefault();
      const control=form.querySelector('[type=submit]');
      if (control.disabled) return;
      const failure=form.querySelector('.finance-error');
      failure.hidden=true;
      control.disabled=true;
      try {
        const result=await handler(form);
        closeModal();
        render();
        if (savedMessage) showToast(savedMessage);
        onSaved?.(result);
      } catch(error) {
        failure.textContent=error.message;
        failure.hidden=false;
      } finally {control.disabled=false;}
    };
    return form;
  }

  function mutate(handler) {
    return transact(state=>handler(state,getRole(),Date.now()));
  }

  async function act(handler,after) {
    try {
      const result=await mutate(handler);
      closeModal();
      render();
      showToast('บันทึกแล้ว');
      after?.(result);
    } catch(error) { showToast(error.message); }
  }

  function ordersView() {
    return `<div class="rental-heading"><h3>${tabNames[tab]}</h3>
      <div class="rental-actions">
        ${tab==='bookings'?button('reserve','+ จองล่วงหน้า','','btn-primary'):''}
        ${tab==='history'&&senior()?button('report','สรุปรายงานการเช่า'):''}
      </div></div>
      <div class="rental-scroll">
      ${grid(field('query','ค้นหา',filters.query,'type="search" placeholder="ชื่อ / เบอร์ / รหัสเช่า / สแกนบาร์โค้ด" data-rental-filter autocomplete="off"')+
        (tab==='history'?select('status','สถานะ',option('','ทุกสถานะ')+
          options({completed:'เสร็จสิ้น',active:'กำลังเช่า',partial:'คืนบางส่วน',settlement:'รอเคลียร์ยอด',cancelled:'ยกเลิก',lost:'สูญหาย'},filters.status))+
          field('from','ตั้งแต่',filters.from,'type="date" data-rental-filter')+field('to','ถึง',filters.to,'type="date" data-rental-filter'):''))}
      <div id="rental-order-rows"></div></div>`;
  }

  function renderOrderRows() {
    const now=Date.now();
    const all=rentalHistory(getState(),filters,getRole());
    let rows;
    if (tab==='bookings') rows=all.filter(order=>order.reserved&&!order.handoverAt&&order.state==='open')
      .sort((a,b)=>a.start-b.start);
    else if (tab==='returns') rows=all.filter(order=>order.handoverAt && rentalStatus(order)!=='completed');
    else if (tab==='active') rows=all.filter(order=>['awaitingPayment','ready','active','partial','settlement','lost','cancelPending','pickup'].includes(rentalStatus(order))&&
      (order.handoverAt||!order.reserved));
    else rows=all;
    if (mode==='late') rows=rows.filter(order=>order.items.some(item=>item.status==='out'&&item.due<now));
    if (mode==='today') rows=rows.filter(order=>order.items.some(item=>item.status==='out'&&item.due>=now&&shopDateTime(item.due).date===today()));
    if (mode==='out') rows=rows.filter(order=>order.items.some(item=>item.status==='out'));
    const priority=order=>Math.min(...order.items.filter(item=>item.status==='out').map(item=>item.due));
    if (tab==='active'||tab==='returns') rows.sort((a,b)=>priority(a)-priority(b));
    $('rental-order-rows').innerHTML=table(['รหัสและลูกค้า','กล่องเกม','กำหนดรับ / คืน','สถานะ','ดำเนินการ'],rows.map(order=>{
      const isLate=order.items.some(item=>item.status==='out'&&item.due<now);
      const needsDeposit=order.items.some(item=>item.balance?.refundDue);
      const extra=order.items.some(item=>item.balance?.extraDue);
      const due=Math.min(...order.items.filter(item=>item.status==='planned'||item.status==='out').map(item=>item.due));
      const when=order.handoverAt?time(due):time(order.start);
      return [`<strong>${html(order.rentalId||order.id)}</strong><br>${html(order.customer.name)}`,
        order.items.map(item=>html(item.name)+' · '+html(item.copyId)).join('<br>'),when,
        status(rentalStatus(order))+(isLate?' <span class="inventory-count-changed">เกินกำหนด</span>':'')+
        (needsDeposit?'<br><small>มีเงินมัดจำรอคืน</small>':'')+(extra?'<br><small>มีค่าใช้จ่ายค้างรับ</small>':''),
        button('order','เปิดรายการ',order.id,'row-btn')];
    }));
  }

  function gamesView() {
    return `<div class="rental-heading"><h3>เกมที่ให้เช่า</h3><div class="rental-actions">
      <a class="btn-ghost" href="${guideLibraryUrl}" target="_blank" rel="noopener noreferrer">เปิดคลัง WAROX Guide</a>
      ${canConfigure(getRole())?button('import','นำเข้าเกม')+button('settings','นโยบายและโปรโมชั่น'):''}</div></div>
      <div class="rental-scroll">${field('gameQuery','ค้นหาคลังเกม',filters.query,'type="search" autocomplete="off" data-game-filter placeholder="ชื่อเกม / Game ID / รหัสกล่อง / บาร์โค้ด"')}
      <div id="rental-game-rows"></div></div>`;
  }

  function renderGamesRows() {
    const query=filters.query.trim().toLowerCase();
    const configured=records().configs;
    const copies=records().copies;
    const catalog=rentalCatalog(getState()).filter(game=>{
      const boxes=copies.filter(copy=>copy.gameId===game.id);
      if (mode==='ready'&&!boxes.some(copy=>copy.status==='available'&&configured[game.id]?.enabled)) return false;
      if (mode==='inspection'&&!boxes.some(copy=>copy.status==='inspection')) return false;
      if (mode==='damaged'&&!boxes.some(copy=>['lost','maintenance','unavailable'].includes(copy.status))) return false;
      return !query||[game.id,game.name,game.thaiName,...boxes.flatMap(copy=>[copy.id,copy.barcode])].some(value=>value?.toLowerCase().includes(query));
    }).sort((a,b)=>Number(!!configured[b.id])-Number(!!configured[a.id])||a.id.localeCompare(b.id));
    const size=24;
    const last=Math.max(0,Math.ceil(catalog.length/size)-1);
    page=Math.min(page,last);
    $('rental-game-rows').innerHTML=table(['เกม / รหัส','หมวด','ค่าเช่าต่อวัน','เงินมัดจำ','กล่องพร้อม / ทั้งหมด','จัดการ'],
      catalog.slice(page*size,(page+1)*size).map(game=>{
        const config=configured[game.id];
        const all=copies.filter(copy=>copy.gameId===game.id);
        return [`<strong>${html(game.name)}</strong><br><small>${html(game.id)} ${html(game.thaiName||'')}</small>`,
          html(game.category),config?.rate==null?'ยังไม่ตั้งราคา':money(config.rate),money(config?.deposit),
          `${config?.enabled?all.filter(copy=>copy.status==='available').length:0} / ${all.length}`,button('game','จัดการเกม',game.id,'row-btn')];
      }))+ `<div class="rental-actions rental-pages">
        ${page>0?button('page','ก่อนหน้า',String(page-1),'row-btn'):''}
        <span>${catalog.length} เกม · หน้า ${page+1} / ${last+1}</span>
        ${page<last?button('page','ถัดไป',String(page+1),'row-btn'):''}</div>`;
  }

  function gameDialog(gameId) {
    const game=rentalMaster(getState(),gameId);
    if (!game) return;
    const config=records().configs[gameId];
    openDialog(html(game.name),`<div class="rental-game-intro">
      ${game.cover?`<img src="${html(game.cover)}" loading="lazy" alt="ปก ${html(game.name)}">`:''}
      <div><strong>${html(game.id)} · ${html(game.category||'บอร์ดเกม')}</strong>
      <p>${html(game.thaiName||'')}</p><p>${config?.rate==null?'ยังไม่ได้กำหนดราคา':money(config.rate)+' / วัน'} · มัดจำ ${money(config?.deposit)}</p></div>
      </div><div class="rental-actions">${button('configure','แก้ราคาและเงื่อนไข',gameId,'btn-primary')}${button('copy-new','+ เพิ่มกล่องเกม',gameId)}</div>
      ${table(['รหัสกล่อง','บาร์โค้ด','สถานะ','จัดการ'],records().copies.filter(copy=>copy.gameId===gameId).map(copy=>[
        html(copy.id),html(copy.barcode),status(copy.status),button('print-barcode','ฉลาก',copy.id,'row-btn')+' '+button('copy-edit','แก้ไข',copy.id,'row-btn')
      ]))}<div class="modal-actions">${close}</div>`);
  }

  function gameForm(gameId) {
    const item=records().configs[gameId]||{};
    formDialog('ค่าเช่าและมัดจำ',grid(cost('rate','ค่าเช่าต่อวัน',item.rate)+cost('deposit','เงินมัดจำ',item.deposit??0,true)+
      cost('late','ค่าปรับล่าช้าต่อวัน',item.late)+cost('lost','ชดเชยเมื่อสูญหาย',item.lost))+
      note('components','รายการอุปกรณ์ในกล่อง',item.components)+
      `<label class="field-label">ค่าเสียหายมาตรฐาน (อุปกรณ์=บาท แยกบรรทัด)<textarea name="damage" rows="3">${html(Object.entries(item.damage||{}).map(([name,value])=>name+'='+value/100).join('\n'))}</textarea></label>`+
      check('enabled','เปิดให้เช่า',item.enabled)+note('reason','เหตุผลที่ตั้งหรือแก้ไขราคา','',true),'บันทึก',
      form=>mutate((state,actor,now)=>configureRentalGame(state,gameId,{
        ...Object.fromEntries(new FormData(form)),enabled:checked(form,'enabled')
      },actor,now)),()=>gameDialog(gameId));
  }

  function copyForm(gameId,copy) {
    if (copy?.status==='rented') return showToast('กล่องนี้กำลังให้ลูกค้าเช่า');
    formDialog(copy?'แก้ข้อมูลกล่อง':'เพิ่มกล่องเกม',grid(field('barcode','บาร์โค้ด (เว้นว่างเพื่อใช้รหัสกล่อง)',copy?.barcode)+
      select('status','สถานะ',options({available:'พร้อมให้เช่า',inspection:'รอตรวจสอบ',maintenance:'ซ่อมแซม',unavailable:'ไม่พร้อมใช้งาน'},copy?.status)))+
      note('condition','สภาพกล่อง',copy?.condition)+note('components','รายการอุปกรณ์',copy?.components)+note('note','หมายเหตุ',copy?.note)+
      (copy?note('reason','เหตุผลที่แก้ไข','',true):''),'บันทึกกล่อง',
      form=>mutate((state,actor,now)=>saveRentalCopy(state,{...Object.fromEntries(new FormData(form)),gameId,id:copy?.id},actor,now)),
      ()=>gameDialog(gameId));
  }

  function customerChoices(query) {
    const lower=query.toLowerCase();
    const filter=person=>!lower||[person.id,person.memberId,person.name,person.phone].some(value=>value?.toLowerCase().includes(lower));
    const mask=phone=>phone?' · ลงท้าย '+phone.slice(-4):'';
    return option('','ลูกค้าใหม่')+
      (getState().members||[]).filter(filter).slice(0,40).map(member=>option('M:'+member.memberId,member.name+mask(member.phone)+' · '+member.memberId)).join('')+
      records().customers.filter(filter).slice(0,40).map(person=>option('R:'+person.id,person.name+mask(person.phone))).join('');
  }

  function copyChoices(selected='',gameId='') {
    return option('','เลือกกล่อง')+records().copies.filter(copy=>(!gameId||copy.gameId===gameId)&&
      ['available','rented'].includes(copy.status)&&records().configs[copy.gameId]?.enabled)
      .map(copy=>option(copy.id,rentalMaster(getState(),copy.gameId).name+' · '+copy.id,selected)).join('');
  }

  function rentalForm(reserved) {
    const now=Date.now();
    const rounded=reserved?Math.ceil((now+60000)/60000)*60000:Math.floor(now/60000)*60000;
    const form=formDialog(reserved?'จองเกมล่วงหน้า':'สร้างรายการเช่า',
      grid(field('customerQuery','ค้นหาลูกค้า/สมาชิก','','type="search" placeholder="ชื่อ เบอร์ หรือ Member ID" autocomplete="off"')+
        select('customer','ลูกค้าเดิม',customerChoices('')))+
      `<div data-rental-person>${grid(note('name','ชื่อลูกค้า','',true)+field('phone','เบอร์โทร','','type="tel" required')+note('contact','LINE หรือช่องทางติดต่อ (ถ้ามี)'))}</div>`+
      grid(local('start','เริ่มเช่า',stamp(rounded))+select('preset','ระยะเวลา',options({1:'1 วัน',3:'3 วัน',7:'7 วัน',custom:'กำหนดเอง'},'1'))+
        field('days','จำนวนวันที่คิดเงิน',1,'type="number" min="1" max="365" required')+local('due','กำหนดคืนเริ่มต้น',stamp(rounded+RENTAL_DAY)))+
      note('durationNote','เหตุผลเมื่อกำหนดคืนต่างจากจำนวนวันที่คิดเงิน')+
      select('promotionId','โปรโมชั่น',option('','ไม่ใช้โปรโมชั่น')+records().promotions.filter(promo=>promo.active).map(promo=>option(promo.id,promo.name)).join(''))+
      field('copyScan','สแกนบาร์โค้ดกล่อง','','type="search" autocomplete="off" placeholder="สแกนแล้วกด Enter"')+
      '<div data-rental-lines></div>'+button('another','+ เพิ่มกล่อง')+
      '<div class="rental-quote" data-rental-quote aria-live="polite"></div>',
      reserved?'บันทึกจอง':'บันทึกร่างเช่า',form=>mutate((state,actor,at)=>createRentalOrder(state,rentalInput(form,reserved),actor,at)),
      order=>orderDialog(order.id));
    const customer=form.elements.customer;
    const syncCustomer=()=>{
      form.querySelector('[data-rental-person]').hidden=!!customer.value;
      for (const key of ['name','phone']) form.elements[key].required=!customer.value;
    };
    form.elements.customerQuery.oninput=()=>{customer.innerHTML=customerChoices(form.elements.customerQuery.value);syncCustomer();};
    customer.onchange=syncCustomer;
    const update=()=>previewQuote(form,reserved);
    const recommend=()=>{
      try { form.elements.due.value=stamp(rentalDateTime(value(form,'start'))+number(value(form,'days'))*RENTAL_DAY); }
      catch {}
      update();
    };
    form.elements.preset.onchange=()=>{if (value(form,'preset')!=='custom') form.elements.days.value=value(form,'preset');recommend();};
    form.elements.days.onchange=()=>{form.elements.preset.value='custom';recommend();};
    form.elements.start.onchange=recommend;
    form.addEventListener('input',update);
    form.elements.copyScan.onkeydown=event=>{
      if (event.key!=='Enter') return;
      event.preventDefault();
      scanCopyForForm(form,form.elements.copyScan.value);
      form.elements.copyScan.select();
      update();
    };
    form.querySelector('[data-rental-action=another]').onclick=()=>{addRentalLine(form);update();};
    form.querySelector('[data-rental-lines]').onclick=event=>{
      const remove=event.target.closest('[data-rental-remove]');
      if (remove) {remove.closest('fieldset').remove();update();}
    };
    addRentalLine(form);
    update();
  }

  function rentalInput(form,reserved) {
    const choice=value(form,'customer');
    const customer=choice.startsWith('M:')?{memberId:choice.slice(2)}:choice.startsWith('R:')?{customerId:choice.slice(2)}:
      {name:value(form,'name'),phone:value(form,'phone'),contact:value(form,'contact')};
    const items=[...form.querySelectorAll('[data-rental-line]')].map(line=>({
      copyId:line.querySelector('[name=copyId]').value, days:line.querySelector('[name=itemDays]').value,due:line.querySelector('[name=itemDue]').value
    }));
    return {customer,reserved,items,start:value(form,'start'),due:value(form,'due'),days:value(form,'days'),
      durationNote:value(form,'durationNote'),promotionId:value(form,'promotionId')};
  }

  function addRentalLine(form,copyId='') {
    form.querySelector('[data-rental-lines]').insertAdjacentHTML('beforeend',`<fieldset class="rental-line" data-rental-line>
      ${grid(select('copyId','กล่องเกม',copyChoices(copyId))+field('itemDays','วันเฉพาะกล่อง','','type="number" min="1" max="365"')+
        field('itemDue','กำหนดคืนเฉพาะกล่อง','','type="datetime-local"'))}
      <button type="button" class="row-btn" data-rental-remove>เอาออก</button></fieldset>`);
  }

  function scanCopyForForm(form,raw) {
    const copy=findRentalCopy(getState(),normalizeBarcode(raw));
    if (!copy) return showToast('ไม่พบรหัสกล่องเกม');
    const fields=[...form.querySelectorAll('[name=copyId]')];
    if (fields.some(field=>field.value===copy.id)) return showToast('กล่องนี้อยู่ในบิลแล้ว');
    if (!fields.some(field=>[...field.options].some(option=>option.value===copy.id))) return showToast('กล่องนี้ยังไม่พร้อมให้เช่า');
    const empty=fields.find(field=>!field.value);
    if (empty) empty.value=copy.id;
    else addRentalLine(form,copy.id);
    showToast('เลือกกล่อง '+copy.id);
  }

  function previewQuote(form,reserved) {
    const host=form.querySelector('[data-rental-quote]');
    const input=rentalInput(form,reserved);
    if (!input.items.length||input.items.some(item=>!item.copyId)) {
      host.textContent='เลือกกล่องเกมเพื่อดูค่าเช่าและเงินมัดจำ';
      return;
    }
    try {
      const quote=quoteRental(getState(),input,Date.now());
      host.innerHTML=`ค่าเช่า ${money(quote.fee)} · ส่วนลด ${money(quote.discount)} · มัดจำ ${money(quote.deposit)}
        <strong> รวม ${money(quote.total)}</strong><ul>${quote.items.map(item=>`<li>${html(item.name)} · ${item.days} วัน · คืน ${time(item.due)}</li>`).join('')}</ul>`;
    } catch(error) { host.textContent=error.message; }
  }

  function itemActions(order,item) {
    const key=order.id+'|'+item.id;
    if (!order.handoverAt && order.state==='open'&&!order.cancellation) {
      return button('inspect','ตรวจสภาพ',key,'row-btn')+(order.reserved?button('swap','เปลี่ยนกล่อง',key,'row-btn'):'');
    }
    if (item.status==='out') {
      if (item.extension?.active) return button('pay-extension','ชำระค่าต่ออายุ',key,'row-btn')+button('cancel-extension','ยกเลิกต่ออายุ',key,'row-btn');
      return button('return','รับคืน',key,'row-btn')+button('extend','ต่ออายุ',key,'row-btn')+button('lost','แจ้งสูญหาย',key,'row-btn')+
        button('message','ข้อความเตือน',key,'row-btn');
    }
    if (!item.balance) return '';
    const request=records().refunds.find(ref=>ref.id===item.refundRequest);
    return (item.balance.extraDue?button('pay-extra','รับเงินส่วนต่าง',key,'row-btn'):'')+
      (item.balance.refundDue&&['pending','approved'].includes(request?.status)?button('refund-detail',statusNames[request.status],request.id,'row-btn'):
        item.balance.refundDue?button('refund','ขอคืนเงินมัดจำ',key,'row-btn'):'')+
      button('settlement-print','ใบรับคืน',key,'row-btn');
  }

  function orderDialog(orderId) {
    const order=orderFor(orderId);
    if (!order) return;
    const statusKey=rentalStatus(order);
    const remaining=order.total-order.paid;
    const allReady=order.items.every(item=>item.inspection?.ready&&item.inspection.complete);
    const refund=records().refunds.find(row=>row.id===order.cancellation);
    const now=Date.now();
    const active=order.handoverAt && !['cancelled','completed'].includes(statusKey);
    const alerts=order.items.filter(item=>item.status==='out').map(item=>{
      const next=records().orders.find(row=>row.id!==order.id&&row.reserved&&!row.handoverAt&&row.state==='open'&&row.start<=now+RENTAL_DAY&&
        row.items.some(other=>other.copyId===item.copyId));
      return next?`<p class="inventory-count-changed">${html(item.copyId)} ยังอยู่กับลูกค้า · มีกำหนดรับ ${html(next.id)} ${time(next.start)}</p>`:'';
    }).join('');
    const print=order.handoverAt?button('receipt','ใบรายการเช่า',order.id):'';
    const buttons=order.state==='open'&&!order.cancellation&&!order.handoverAt ? [
      order.reserved&&!order.pickupAt?button('pickup','เตรียมรับเกม',order.id):'',
      order.reserved&&remaining?button('advance','รับเงินจอง',order.id):'',
      !order.reserved&&remaining&&allReady?button('pay-order','รับค่าเช่าและมัดจำ',order.id,'btn-primary'):'',
      order.reserved&&remaining&&allReady&&now>=order.start?button('pay-order','รับยอดคงเหลือก่อนส่งมอบ',order.id,'btn-primary'):'',
      !remaining&&allReady?button('handover','ยืนยันส่งมอบเกม',order.id,'btn-green'):'',
      order.paid?button('refund-order','ขอคืนเงินและยกเลิก',order.id):button('cancel','ยกเลิกรายการ',order.id),
      order.paid&&order.reserved&&!order.noShowAt&&now>=order.start?button('no-show','บันทึกว่าลูกค้าไม่มารับ',order.id):''
    ].join('') : refund&&['pending','approved'].includes(refund.status)?button('refund-detail','ดูการคืนเงิน',refund.id):'';
    openDialog(html(order.rentalId||order.id),`<p><strong>${html(order.customer.name)}</strong> · ${status(statusKey)}
      ${order.customer.memberId?' · '+html(order.customer.memberId):''}</p>
      <p>${senior()?html(order.customer.phone):'เบอร์ลงท้าย '+html(order.customer.phone.slice(-4))} · เริ่ม ${time(order.start)} · ${html(employee(order.actor))}</p>
      <div class="rental-quote">ค่าเช่า ${money(order.fee)} · ส่วนลด ${money(order.discount)} · มัดจำ ${money(order.deposit)}
      · ชำระแล้ว ${money(order.paid)} · เหลือ ${money(remaining)}</div>
      ${alerts}
      ${table(['เกม / กล่อง','คืน','สภาพ / การเงิน','จัดการ'],order.items.map(item=>[
        html(item.name)+'<br><small>'+html(item.copyId)+'</small>',time(item.due)+(item.returnedAt?'<br>รับคืน '+time(item.returnedAt):''),
        (item.inspection?.ready?'ตรวจสภาพก่อนเช่าแล้ว':item.inspection?'ยังไม่พร้อม':'รอตรวจสภาพ')+
        (item.balance?`<br><small>หักมัดจำ ${money(item.balance.applied)} · คืนค้าง ${money(item.balance.refundDue)} · ค้างรับ ${money(item.balance.extraDue)}</small>`:''),
        `<div class="rental-actions">${itemActions(order,item)}</div>`
      ]))}
      ${active&&order.items.filter(item=>item.status==='out').length>1?button('batch-return','รับคืนหลายกล่อง',order.id):''}
      ${senior()?auditDetails(order):''}
      <div class="modal-actions">${buttons}${print}
      ${order.policy==='pending'&&getRole()==='owner'&&records().settings.rentRecognition!=='pending'
        ?button('recognize','รับรองรายได้ค่าเช่า',order.id):''}${close}</div>`);
  }

  function auditDetails(order) {
    const refs=new Set([order.id,...order.items.map(item=>item.id),...records().refunds.filter(ref=>ref.orderId===order.id).map(ref=>ref.id)]);
    const changes=records().audit.filter(row=>refs.has(row.ref)).reverse();
    return `<details class="inventory-optional"><summary>ประวัติการดำเนินการและสภาพเกม</summary>
      ${table(['ครั้ง','ผู้ทำ','รายละเอียด'],changes.map(row=>[time(row.at),html(employee(row.actor)),
      html(row.action)+(row.reason?' · '+html(row.reason):'')+
      (row.action.includes('สภาพ')&&row.after?.condition?'<br>'+html(row.after.condition)+' · '+html(row.after.existing||row.after.box||''):'')]))}</details>`;
  }

  function inspectForm(order,item) {
    formDialog('ตรวจสภาพก่อนส่งมอบ · '+html(item.copyId),
      (item.components?`<p>รายการอุปกรณ์ ${html(item.components)}</p>`:'')+
      note('condition','สภาพกล่องและอุปกรณ์',item.inspection?.condition||copyCondition(item),true)+
      note('existing','ตำหนิเดิม (คั่นด้วยจุลภาค)',item.inspection?.existing)+note('note','หมายเหตุ',item.inspection?.note)+
      check('complete','อุปกรณ์ครบ',item.inspection?.complete)+check('ready','ตรวจว่ากล่องว่างในร้านและพร้อมส่งมอบ',item.inspection?.ready),
      'บันทึกผลตรวจ',form=>mutate((state,actor,now)=>inspectBeforeRental(state,order.id,item.id,
        {...Object.fromEntries(new FormData(form)),complete:checked(form,'complete'),ready:checked(form,'ready')},actor,now)),()=>orderDialog(order.id));
  }

  function copyCondition(item) {
    return records().copies.find(copy=>copy.id===item.copyId)?.condition||'';
  }

  function extendForm(order,item) {
    const quote=rentalLateQuote(getState(),item,Date.now());
    formDialog('ต่ออายุ · '+html(item.copyId),
      `<p>กำหนดเดิม ${time(item.due)} · ราคาเดิม ${money(item.rate)} / วัน${quote.elapsed?` · เกินแล้ว ${Math.floor(quote.elapsed/60000)} นาที`:''}</p>`+
      grid(field('days','จำนวนวันที่เพิ่ม',1,'type="number" min="1" max="365" required')+
        local('due','กำหนดคืนใหม่',stamp(Math.max(item.due,Date.now())+RENTAL_DAY)))+
      note('note','เหตุผลเมื่อตั้งกำหนดคืนต่างจากจำนวนวัน'),'ตรวจสอบแล้วบันทึกยอดรอชำระ',
      form=>mutate((state,actor,now)=>proposeRentalExtension(state,order.id,item.id,Object.fromEntries(new FormData(form)),actor,now)),
      ()=>orderDialog(order.id));
  }

  function damageFields(index) {
    return `<div class="rental-damage-row" data-damage>
      ${grid(field('damageName','อุปกรณ์ / ความเสียหาย','',`list="rental-damage-${index}"`)+
        field('damageQty','จำนวน',1,'type="number" min="1" step="1"')+
        cost('damageAmount','ชดเชย (เว้นว่างเพื่อใช้ราคามาตรฐาน)')+note('damageReason','เหตุผล'))}
      <button type="button" class="row-btn" data-remove-damage>เอารายการออก</button></div>`;
  }

  function returnFields(item,index,lost) {
    const s='-'+index;
    const existing=item.inspection?.existing;
    return `<fieldset class="rental-line" data-return-line="${html(item.id)}"><legend>${html(item.name)} · ${html(item.copyId)}</legend>
      <p>ครบกำหนด ${time(item.due)} · มัดจำ ${money(item.deposit)} · ค่าปรับเดิม ${money(item.late)} / วัน
      ${existing?' · ตำหนิเดิม '+html(existing):''}</p>
      ${grid(local('at'+s,'เวลารับคืน / แจ้งสูญหาย',stamp(Date.now()))+
        field('lateDays'+s,'จำนวนวันที่คิดค่าปรับ','','type="number" min="0" max="3650"')+
        note('lateNote'+s,'เหตุผลสำหรับวันที่กำหนดเอง'))}
      ${lost?cost('lostAmount'+s,'ชดเชยทั้งกล่อง',item.lost):
        grid(note('box'+s,'สภาพกล่องหลังคืน','',true)+select('condition'+s,'สถานะหลังคืน',
          options({available:'พร้อมให้เช่า',inspection:'รอตรวจสอบ',maintenance:'ส่งซ่อม',unavailable:'ไม่พร้อม'})))+
        check('complete'+s,'ตรวจแล้ว อุปกรณ์ครบ')+
        `<details class="inventory-optional"><summary>ความเสียหายหรืออุปกรณ์สูญหาย</summary>
          <datalist id="rental-damage-${index}">${Object.keys(item.standardDamage).map(label=>option(label,label)).join('')}</datalist>
          <div data-damage-list>${damageFields(index)}</div><button type="button" class="row-btn" data-add-damage="${index}">+ เพิ่มค่าเสียหาย</button></details>`}
      ${note('note'+s,'หมายเหตุ','',lost)}
      <p class="rental-quote" data-settlement="${index}" aria-live="polite"></p></fieldset>`;
  }

  function returnForm(order,items,lost) {
    const form=formDialog(lost?'แจ้งเกมสูญหาย':'รับคืนและตรวจสภาพ',
      items.map((item,index)=>returnFields(item,index,lost)).join(''),lost?'บันทึกเกมสูญหาย':'ยืนยันรับคืนเกม',
      form=>mutate((state,actor,now)=>returnRentalItems(state,order.id,returnInput(form,items,lost),actor,now,{lost})),()=>orderDialog(order.id));
    const fill=()=>{
      returnInput(form,items,lost).forEach((values,index)=>{
        const host=form.querySelector(`[data-settlement="${index}"]`);
        const late=rentalLateQuote(getState(),items[index],Date.now());
        const duration=late.elapsed?('เกิน '+Math.floor(late.elapsed/60000)+' นาที · '):'';
        try {
          const quote=rentalReturnQuote(getState(),order.id,values.id,values,Date.now(),lost);
          host.textContent=duration+`วันคิดค่าปรับ ${quote.days} · ยอดเรียกเก็บ ${money(quote.balance.total)} · คืนมัดจำ ${money(quote.balance.refundDue)} · รับเพิ่ม ${money(quote.balance.extraDue)}`;
        } catch(error) { host.textContent=duration+error.message; }
      });
    };
    form.addEventListener('input',fill);
    form.onclick=event=>{
      const add=event.target.closest('[data-add-damage]');
      const remove=event.target.closest('[data-remove-damage]');
      if (add) add.previousElementSibling.insertAdjacentHTML('beforeend',damageFields(add.dataset.addDamage));
      if (remove) {remove.closest('[data-damage]').remove();fill();}
    };
    fill();
  }

  function returnInput(form,items,lost) {
    return items.map((item,index)=>{
      const s='-'+index;
      return {id:item.id,at:value(form,'at'+s),lateDays:value(form,'lateDays'+s),lateNote:value(form,'lateNote'+s),
        condition:value(form,'condition'+s),box:value(form,'box'+s),complete:checked(form,'complete'+s),
        note:value(form,'note'+s),lostAmount:value(form,'lostAmount'+s),damage:lost?[]:
          [...form.querySelectorAll('[data-return-line]')[index].querySelectorAll('[data-damage]')].map(line=>({
            name:line.querySelector('[name=damageName]').value,qty:line.querySelector('[name=damageQty]').value,
            amount:line.querySelector('[name=damageAmount]').value,reason:line.querySelector('[name=damageReason]').value
          }))};
    });
  }

  function refundForm(order,item) {
    formDialog(item?'ขอคืนเงินมัดจำ':'ขอคืนเงินและยกเลิก',
      `<p>ยอดต้องคืน <strong>${money(item?.balance?.refundDue??order.paid)}</strong> · จ่ายเงินจริงหลังอนุมัติ</p>`+
      select('account','บัญชีที่ใช้คืน',options({'cash-a':'เงินสดบอร์ดเกมและการ์ด','bank-a':'ธนาคารบอร์ดเกมและการ์ด'}))+
      note('reason','เหตุผล','',true),'ส่งขออนุมัติ',
      form=>mutate((state,actor,now)=>requestRentalRefund(state,order.id,item?.id,Object.fromEntries(new FormData(form)),actor,now)),
      refund=>refundDialog(refund.id));
  }

  function refundDialog(id) {
    const refund=records().refunds.find(item=>item.id===id);
    if (!refund) return;
    const order=orderFor(refund.orderId);
    openDialog('การคืนเงิน',`<p>${html(order.rentalId||order.id)} · ${money(refund.amount)} · ${status(refund.status)}</p>
      <p>${html(refund.reason)} · ${refund.account==='cash-a'?'เงินสด':'โอนเงินคืน'}</p>
      <div class="modal-actions">${refund.status==='pending'&&canApproveFinance(getRole())?button('refund-decision','พิจารณา',id,'btn-primary'):''}
      ${refund.status==='approved'&&(canApproveFinance(getRole())||refund.actor===getRole())?button('refund-paid','ยืนยันว่าจ่ายเงินจริงแล้ว',id,'btn-green'):''}
      ${button('order','กลับรายการ',order.id)}${close}</div>`);
  }

  function documentView(order,item) {
    const lang=item?'ใบรับคืนเกมและสรุปเงินมัดจำ':'ใบรายการเช่าบอร์ดเกม';
    const refunds=records().refunds.filter(ref=>ref.orderId===order.id&&(!item||ref.itemId===item.id));
    const content=`<h2>WAROX · ${lang}</h2><p>${html(order.rentalId||order.id)}${order.reservationId?' · จอง '+html(order.reservationId):''}
      · ${time(order.handoverAt)} · ผู้ส่งมอบ ${html(employee(order.handoverBy))}</p>
      <p>${html(order.customer.name)} · ${senior()?html(order.customer.phone):'เบอร์ลงท้าย '+html(order.customer.phone.slice(-4))}</p>
      ${table(['เกม / กล่อง','วัน','กำหนดคืน','ค่าเช่า','ส่วนลด','มัดจำ','ค่าปรับต่อวัน'],(item?[item]:order.items).map(row=>[
        html(row.name)+' · '+html(row.copyId),row.days,time(row.due),money(row.fee),money(row.discount),money(row.deposit),money(row.late)]))}
      ${item?`<p>รับคืน ${time(item.returnedAt)} · ${html(item.returnInspection?.box||'')} · ค่าปรับ ${money(item.balance.charges.find(row=>row.kind==='rentalLate')?.amount||0)}
      · ค่าเสียหาย/สูญหาย ${money(item.balance.charges.filter(row=>row.kind!=='rentalLate').reduce((sum,row)=>sum+row.amount,0))}</p>
      <p>หักมัดจำ ${money(item.balance.applied)} · ค้างคืน ${money(item.balance.refundDue)} · ค้างรับ ${money(item.balance.extraDue)}</p>`:
      `<p>ค่าเช่า ${money(order.fee)} · ส่วนลด ${money(order.discount)} · มัดจำ ${money(order.deposit)} · ชำระ ${money(order.paid)}</p>`}
      ${table(['วันที่จ่าย','ช่องทาง','ยอด'],records().payments.filter(payment=>payment.orderId===order.id&&(!item||payment.itemId===item.id)).map(payment=>[
        time(payment.at),html(methods[payment.method]||''),money(payment.total)]))}
      ${refunds.map(ref=>`<p>คืนมัดจำ ${money(ref.amount)} · ${html(statusNames[ref.status])}${ref.paidAt?' · '+time(ref.paidAt):''}</p>`).join('')}
      ${order.terms?`<p>เงื่อนไขการเช่า ${html(order.terms)}</p>`:''}`;
    openDialog(lang,`<section data-rental-print>${content}</section><div class="modal-actions">${button('print','พิมพ์ใบรายการ','','btn-primary')}${close}</div>`);
  }

  function printDocument(node,copyId) {
    const paper=document.createElement('section');
    document.getElementById('finance-print-report')?.remove();
    paper.id='finance-print-report';
    if (copyId) {
      const copy=records().copies.find(row=>row.id===copyId);
      paper.innerHTML=`<h2>${html(rentalMaster(getState(),copy.gameId).name)}</h2><p>${html(copy.id)}</p><canvas></canvas>`;
      drawBarcode(paper.querySelector('canvas'),copy.barcode);
    } else paper.append(node.cloneNode(true));
    document.body.append(paper);
    document.body.classList.add('finance-printing');
    window.addEventListener('afterprint',()=>{paper.remove();document.body.classList.remove('finance-printing');},{once:true});
    window.print();
  }

  function settingsForm() {
    const settings=records().settings;
    formDialog('นโยบายระบบเช่า',
      grid(select('recognition','รับรู้รายได้ค่าเช่า',options({pending:'รอ Owner ยืนยัน',handover:'เมื่อส่งมอบ',return:'เมื่อรับคืน'},settings.rentRecognition))+
        select('lateRule','คิดวันล่าช้า',options({manual:'ให้พนักงานยืนยันจำนวนวัน',ceil:'ปัดขึ้นหลังพ้นผ่อนผัน',floor:'ครบวันหลังพ้นผ่อนผัน'},settings.lateRule))+
        field('grace','ระยะผ่อนผันนาที',settings.graceMinutes,'type="number" min="0" max="1440" required'))+
      note('terms','เงื่อนไขสำหรับใบเช่า',settings.terms)+note('reason','เหตุผลที่ตั้งค่า','',true)+
      `<div class="rental-actions">${button('promotion','+ เพิ่มโปรโมชั่น')}${records().promotions.map(row=>button('promotion',html(row.name),row.id,'row-btn')).join('')}</div>`,
      'บันทึกนโยบาย',form=>mutate((state,actor,now)=>saveRentalSettings(state,Object.fromEntries(new FormData(form)),actor,now)));
  }

  function promotionForm(id) {
    const row=records().promotions.find(item=>item.id===id)||{};
    formDialog('ตั้งโปรโมชั่นค่าเช่า',grid(note('name','ชื่อโปรโมชั่น',row.name,true)+note('games','Game ID (ว่าง = ทุกเกม)',row.games?.join(', '))+
      field('days','จำนวนวันขั้นต่ำ',row.days??1,'type="number" min="1" required')+
      select('kind','ประเภท',options({fixed:'ลดเป็นบาท',percent:'ลดเปอร์เซ็นต์',price:'ราคาเช่าพิเศษ'},row.kind))+
      field('value','มูลค่าตามประเภท',row.value==null?'':row.kind==='percent'?row.value:row.value/100,'type="number" min="0" step="0.01" required')+
      field('from','เริ่ม',row.from||today(),'type="date" required')+field('to','สิ้นสุด',row.to||today(),'type="date" required'))+
      check('active','เปิดใช้',row.active)+note('reason','เหตุผล','',true),'บันทึกโปรโมชั่น',
      form=>mutate((state,actor,now)=>saveRentalPromotion(state,{...Object.fromEntries(new FormData(form)),id,active:checked(form,'active')},actor,now)));
  }

  function importGames() {
    formDialog('นำเข้าคลังเกม CSV / Excel',
      '<label class="field-label">ไฟล์<input name="file" type="file" accept=".csv,.xlsx" required></label>'+
      '<p>คอลัมน์ id และ name ต้องมี เพิ่ม thaiName, category และ cover ได้</p>',
      'ตรวจสอบและนำเข้า',async form=>{
        const [header,...lines]=await readImport(form.elements.file.files[0]);
        const keys=header.map(cell=>String(cell).trim().toLowerCase());
        if (!keys.includes('id')||!keys.includes('name')) throw new Error('ต้องมีหัวคอลัมน์ id และ name');
        const rows=lines.map(line=>Object.fromEntries(['id','name','thaiName','category','cover'].map(key=>[key,line[keys.indexOf(key.toLowerCase())]||''])));
        return mutate((state,actor,now)=>importRentalCatalog(state,rows,actor,now));
      });
  }

  function onAction(event) {
    const control=event.target.closest('[data-rental-action]');
    if (!control) return;
    const {rentalAction:action,id}=control.dataset;
    const [orderId,itemId]=id.split('|');
    const order=orderFor(orderId);
    const item=order?.items.find(item=>item.id===itemId);
    const copy=records().copies.find(row=>row.id===id);
    try {
      if (action==='tab') {tab=id;mode='';page=0;filters={query:'',status:'',from:'',to:''};render();}
      if (action==='metric') {
        mode=id; page=0; filters={query:'',status:'',from:'',to:''};
        tab=['ready','inspection','damaged'].includes(id)?'games':id==='reservations'?'bookings':'active';render();
      }
      if (action==='create'||action==='reserve') rentalForm(action==='reserve');
      if (action==='game') gameDialog(id);
      if (action==='configure') gameForm(id);
      if (action==='copy-new') copyForm(id);
      if (action==='copy-edit'&&copy) copyForm(copy.gameId,copy);
      if (action==='page') {page=Number(id);renderGamesRows();}
      if (action==='order') orderDialog(id);
      if (action==='inspect'&&item) inspectForm(order,item);
      if (action==='swap'&&item) formDialog('เปลี่ยนกล่องในรายการจอง',
        select('copy','กล่องใหม่',copyChoices('',item.gameId))+note('reason','เหตุผล','',true),'บันทึก',
        form=>mutate((state,actor,now)=>changeReservedCopy(state,order.id,item.id,value(form,'copy'),value(form,'reason'),actor,now)),()=>orderDialog(order.id));
      if (action==='pickup') act((state,actor,now)=>preparePickup(state,id,actor,now),()=>orderDialog(id));
      if (action==='handover') formDialog('ยืนยันส่งมอบเกม','<p>ยืนยันว่าลูกค้าได้รับกล่องตามรายการแล้ว</p>','ยืนยันส่งมอบ',
        ()=>mutate((state,actor,now)=>handoverRental(state,id,actor,now)),()=>orderDialog(id));
      if (action==='pay-order') openPayment({orderId:id,kind:'order',forPickup:true});
      if (action==='advance') formDialog('รับยอดจองล่วงหน้า',cost('amount','ยอดรับเงิน',order.total-order.paid,true),'ไปหน้าชำระเงิน',
        form=>({orderId:id,kind:'order',amount:Math.round(number(value(form,'amount'))*100)}),openPayment,'');
      if (action==='extend'&&item) extendForm(order,item);
      if (action==='pay-extension'&&item) openPayment({orderId,kind:'extension',itemId,extensionId:item.extension.id});
      if (action==='cancel-extension'&&item) formDialog('ยกเลิกการต่ออายุ',note('reason','เหตุผล','',true),'ยืนยันยกเลิก',
        form=>mutate((state,actor,now)=>cancelRentalExtension(state,orderId,itemId,value(form,'reason'),actor,now)),()=>orderDialog(orderId));
      if (action==='pay-extra'&&item) openPayment({orderId,kind:'extra',itemId});
      if ((action==='return'||action==='lost')&&item) returnForm(order,[item],action==='lost');
      if (action==='batch-return') formDialog('เลือกกล่องที่รับคืน',
        order.items.filter(row=>row.status==='out').map(row=>check('box-'+row.id,html(row.name)+' · '+html(row.copyId),true)).join(''),
        'ตรวจสภาพ',form=>{
          const chosen=order.items.filter(row=>checked(form,'box-'+row.id));
          if (!chosen.length) throw new Error('เลือกกล่องที่จะรับคืน');
          return chosen;
        },chosen=>returnForm(order,chosen,false),'');
      if (action==='cancel') formDialog('ยกเลิกรายการ',note('reason','เหตุผล','',true)+(order.reserved?check('noShow','เลยเวลารับแล้ว ลูกค้าไม่มารับ'):''),
        'ยืนยันยกเลิก',form=>mutate((state,actor,now)=>cancelRentalOrder(state,id,
          {reason:value(form,'reason'),noShow:checked(form,'noShow')},actor,now)),()=>orderDialog(id));
      if (action==='no-show') formDialog('บันทึกลูกค้าไม่มารับ',note('reason','รายละเอียด','',true),'บันทึกเหตุการณ์',
        form=>mutate((state,actor,now)=>reportRentalNoShow(state,id,value(form,'reason'),actor,now)),()=>orderDialog(id));
      if (action==='refund'||action==='refund-order') refundForm(order,item);
      if (action==='refund-detail') refundDialog(id);
      if (action==='refund-decision') formDialog('พิจารณาคืนเงิน',select('decision','ผลการพิจารณา',options({yes:'อนุมัติ',no:'ปฏิเสธ'}))+
        note('note','หมายเหตุ (ระบุเหตุผลเมื่อปฏิเสธ)'),'บันทึกผล',
        form=>mutate((state,actor,now)=>decideRentalRefund(state,id,value(form,'decision')==='yes',value(form,'note'),actor,now)),()=>refundDialog(id));
      if (action==='refund-paid') {
        formDialog('ยืนยันจ่ายเงินจริง','<p>กดยืนยันหลังจ่ายเงินให้ลูกค้าตามบัญชีที่เลือกแล้ว</p>','ยืนยันจ่ายแล้ว',
          ()=>mutate((state,actor,now)=>completeRentalRefund(state,id,actor,now)),()=>refundDialog(id));
        markRefundPending();
      }
      if (action==='recognize') formDialog('รับรองรายได้ค่าเช่า',note('reason','เหตุผลที่รับรอง','',true),'ยืนยัน',
        form=>mutate((state,actor,now)=>recognizePendingRental(state,id,value(form,'reason'),actor,now)),()=>orderDialog(id));
      if (action==='receipt'||action==='settlement-print') documentView(order,item);
      if (action==='print-barcode') printDocument(null,id);
      if (action==='print') printDocument(modal.querySelector('[data-rental-print]'));
      if (action==='message'&&item) {
        const content=`สวัสดีครับ คุณ ${order.customer.name} ทางร้าน WAROX ขอแจ้งเตือนกำหนดคืนเกม ${item.name} กล่อง ${item.copyId} วันที่ ${time(item.due)} ${Date.now()>item.due?'ขณะนี้เลยกำหนดคืนแล้ว กรุณาติดต่อทางร้านครับ':'หากต้องการต่ออายุสามารถติดต่อทางร้านได้ครับ'}`;
        openDialog('ข้อความสำหรับส่งลูกค้า',`<textarea rows="4" readonly data-rental-message aria-label="ข้อความแจ้งเตือน">${html(content)}</textarea>
          <div class="modal-actions">${button('copy-message','คัดลอกข้อความ','','btn-primary')}${close}</div>`);
      }
      if (action==='copy-message') navigator.clipboard.writeText(modal.querySelector('[data-rental-message]').value)
        .then(()=>showToast('คัดลอกแล้ว')).catch(()=>showToast('คัดลอกไม่ได้ กรุณาเลือกข้อความแล้วคัดลอก'));
      if (action==='import'&&canConfigure(getRole())) importGames();
      if (action==='settings'&&canConfigure(getRole())) settingsForm();
      if (action==='promotion'&&canConfigure(getRole())) promotionForm(id);
      if (action==='report'&&senior()) {
        const report=rentalReports(getState(),getRole(),Date.now());
        openDialog('สรุปรายงานการเช่า',`<p>มัดจำคงค้าง ${money(report.deposits)} · จองรับล่วงหน้า ${money(report.advances)}
          · ค่าเช่ารอรับรู้ ${money(report.deferredRent)} · ยอดค้างรับ ${money(report.outstanding)}</p>
          ${table(['เกม','จำนวนครั้ง','รับรู้ค่าเช่า','คืนล่าช้า','สูญหาย'],report.byGame.sort((a,b)=>b.rentals-a.rentals).map(row=>[
            html(row.name),row.rentals,money(row.revenue),row.lateReturns,row.lost]))}<div class="modal-actions">${close}</div>`);
      }
      if (action==='close') closeModal();
    } catch(error) {showToast(error.message);}
  }

  root.addEventListener('click',onAction);
  modal.addEventListener('click',onAction);
  root.addEventListener('input',event=>{
    const field=event.target;
    if (!field.matches('[data-rental-filter],[data-game-filter],[name=status]')) return;
    filters[field.name==='gameQuery'?'query':field.name]=field.value;
    if (tab==='games') {page=0;renderGamesRows();}
    else renderOrderRows();
  });
  const showPaymentResult=orderId=>{render();orderDialog(orderId);};
  return {render,showPaymentResult};
}
