import { normalizePhone, shopDateTime } from '../domain/membership.mjs';
import { canApproveFinance, canViewFinance } from '../domain/finance.mjs';
import { ensureOpenBusinessDay } from '../domain/cash-closing.mjs';
import { fetchGuideGames, guideLibraryUrl } from '../domain/rental-catalog.mjs';
import {
  RENTAL_DAY, rentalDateTime, rentalCatalog, rentalMaster, importRentalCatalog, syncRentalGuide, configureRentalGame, saveRentalCopy,
  findRentalCopy, rentalConflict, quoteRental, createRentalOrder, rentalStatus, rentalHistory, rentalMetrics, rentalLateQuote, rentalReturnQuote,
  preparePickup, changeReservedCopy, inspectBeforeRental, handoverRental, proposeRentalExtension, cancelRentalExtension, returnRentalItems,
  requestRentalRefund, decideRentalRefund, completeRentalRefund, completeDepositRefundNow, cancelRentalOrder, saveRentalSettings, saveRentalPromotion,
  recognizePendingRental, reportRentalNoShow, rentalReports
} from '../domain/rental.mjs';
import { html } from './membership.mjs';
import { drawBarcode } from './barcode.mjs';
import { readImport } from './tabular-files.mjs';

const tabNames={active:'รายการเช่า',games:'เกมที่ให้เช่า',history:'ประวัติการเช่า'};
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
const isoToDmy=iso=>{const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso||'').trim());return m?`${m[3]}/${m[2]}/${m[1]}`:String(iso||'');};
const dmyToIso=input=>{
  const s=String(input||'').trim();
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (!m) return null;
  const [d,mo,y]=[Number(m[1]),Number(m[2]),Number(m[3])];
  const dt=new Date(Date.UTC(y,mo-1,d));
  if (dt.getUTCFullYear()!==y||dt.getUTCMonth()!==mo-1||dt.getUTCDate()!==d) return null;
  return `${String(y).padStart(4,'0')}-${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
};
const stampDmy=value=>{const local=shopDateTime(value);return `${isoToDmy(local.date)} ${local.time.slice(0,5)}`;};
const dmyTimeToIso=input=>{
  const s=String(input||'').trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) return s;
  const m=/^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) throw new Error('รูปแบบวันและเวลาไม่ถูกต้อง ใช้ dd/mm/yyyy HH:MM (เช่น 31/12/2026 11:30)');
  const dateIso=dmyToIso(`${m[1]}/${m[2]}/${m[3]}`);
  const hh=Number(m[4]),mm=Number(m[5]);
  if (!dateIso||hh>23||mm>59) throw new Error('วันหรือเวลาไม่ถูกต้อง (เช่น 31/12/2026 11:30)');
  return `${dateIso}T${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
};
const today=()=>shopDateTime(Date.now()).date;
const todayDmy=()=>isoToDmy(today());
const button=(action,label,id='',css='btn-ghost')=>`<button type="button" class="${css}" data-rental-action="${action}" data-id="${html(id)}">${label}</button>`;
const option=(id,name,selected='')=>`<option value="${html(id)}"${id===selected?' selected':''}>${html(name)}</option>`;
const options=(items,selected)=>Object.entries(items).map(([id,caption])=>option(id,caption,selected)).join('');
const field=(name,label,value='',attrs='')=>`<label class="field-label">${label}<input name="${name}" value="${html(value)}" ${attrs}></label>`;
const check=(name,label,set=false)=>`<label class="rental-check"><input type="checkbox" name="${name}"${set?' checked':''}> ${label}</label>`;
const select=(name,label,choices)=>`<label class="field-label">${label}<select name="${name}">${choices}</select></label>`;
const cost=(name,label,value=null,required=false)=>field(name,label,value===null?'':value/100,`type="number" min="0" step="0.01" inputmode="decimal" ${required?'required':''}`);
const note=(name,label,value='',required=false)=>field(name,label,value,`type="text" maxlength="240" ${required?'required':''}`);
const local=(name,label,value)=>field(name,label,value,'type="text" inputmode="numeric" placeholder="31/12/2026 11:30" maxlength="16" autocomplete="off" required');
const dateInput=(name,label,value,extra='')=>field(name,label,isoToDmy(value),`type="text" inputmode="numeric" placeholder="31/12/2026" maxlength="10" autocomplete="off" ${extra}`);
const grid=fields=>`<div class="rental-fields">${fields}</div>`;
const table=(columns,rows)=>`<div class="table-wrap rental-table" tabindex="0"><table><thead><tr>${columns.map(value=>`<th scope="col">${value}</th>`).join('')}</tr></thead>
  <tbody>${rows.length?rows.map(row=>`<tr>${row.map(value=>`<td>${value}</td>`).join('')}</tr>`).join(''):`<tr><td colspan="${columns.length}">ไม่มีรายการ</td></tr>`}</tbody></table></div>`;
const status=key=>`<span class="finance-status" data-status="${html(key)}">${html(statusNames[key]||key)}</span>`;
const submit=label=>`<button type="submit" class="btn-green">${label}</button>`;
const value=(form,key)=>form.elements.namedItem(key)?.value||'';
const searchText=(value='')=>value.normalize('NFKC').trim().toLocaleLowerCase('th');
const number=value=>Number(value||0);
const checked=(form,key)=>Boolean(form.elements.namedItem(key)?.checked);
const canConfigure=role=>['owner','mee','manager'].includes(role);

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
  let syncingGuide=false;

  function render() {
    const {available,rented,dueToday,overdue,inspection,damaged}=rentalMetrics(getState(),Date.now());
    const counters=[['ready','กล่องพร้อมให้เช่า',available],['out','กล่องกำลังเช่า',rented],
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
    return transact(state=>{
      ensureOpenBusinessDay(state,getRole(),Date.now());
      return handler(state,getRole(),Date.now());
    });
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
          dateInput('from','ตั้งแต่',filters.from,'data-rental-filter')+dateInput('to','ถึง',filters.to,'data-rental-filter'):''))}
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
      ${canConfigure(getRole())?button('bulk-games','จัดการเกม','','btn-primary'):''}
      <a class="btn-ghost" href="${guideLibraryUrl}" target="_blank" rel="noopener noreferrer">เปิดคลัง WAROX Guide</a>
      ${canConfigure(getRole())?button('sync-guide','ซิงก์จาก Guide')+button('settings','นโยบายและโปรโมชั่น'):''}</div></div>
      <div class="rental-scroll">${field('gameQuery','ค้นหาคลังเกม',filters.query,'type="search" autocomplete="off" data-game-filter placeholder="ชื่อเกม / Game ID / รหัสกล่อง / บาร์โค้ด"')}
      <div id="rental-game-rows"></div></div>`;
  }

  async function syncGuide(control) {
    if (syncingGuide) return;
    syncingGuide=true;
    control.disabled=true;
    control.textContent='กำลังซิงก์…';
    try {
      const games=await fetchGuideGames();
      const count=await mutate((state,actor,at)=>syncRentalGuide(state,games,actor,at));
      if (tab==='games') renderPanel();
      showToast('ซิงก์ WAROX Guide แล้ว '+count+' เกมในร้าน');
    } catch (error) {
      showToast(error.name==='TypeError'||error.name==='TimeoutError' ? 'ติดต่อ WAROX Guide ไม่สำเร็จ ลองซิงก์ใหม่ได้' : error.message);
    } finally {
      syncingGuide=false;
      control.disabled=false;
      control.textContent='ซิงก์จาก Guide';
    }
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
      </div><div class="rental-actions">${button('configure','ตั้งค่าการเช่า',gameId,'btn-primary')}</div>
      ${table(['รหัสกล่อง','บาร์โค้ด','สถานะ','จัดการ'],records().copies.filter(copy=>copy.gameId===gameId).map(copy=>[
        html(copy.id),html(copy.barcode),status(copy.status),button('print-barcode','ฉลาก',copy.id,'row-btn')+' '+button('copy-edit','แก้ไข',copy.id,'row-btn')
      ]))}<div class="modal-actions">${close}</div>`);
  }

  function bulkGamesForm() {
    const allGames=rentalCatalog(getState()).slice().sort((a,b)=>a.id.localeCompare(b.id));
    const configured=records().configs;
    const selected=new Set();
    let q='';
    const form=formDialog('จัดการเกม · ตั้งราคาหลายเกมพร้อมกัน',
      field('bulkSearch','ค้นหาเกม','','type="search" autocomplete="off" placeholder="พิมพ์ชื่อเกมไทย / อังกฤษ / Game ID"')+
      `<div class="rental-actions" style="justify-content:space-between">
        <div class="rental-actions">
          <button type="button" class="row-btn" data-bulk-pick="visible">เลือกทั้งหมดที่แสดง</button>
          <button type="button" class="row-btn" data-bulk-pick="unset">เฉพาะยังไม่ตั้งราคา</button>
          <button type="button" class="row-btn" data-bulk-pick="none">ล้างที่เลือก</button>
          <button type="button" class="row-btn" data-bulk-print>พิมพ์ฉลาก A4</button>
        </div>
        <strong data-bulk-count style="font-size:13px;color:var(--blue-dark)">เลือกแล้ว 0 เกม</strong>
      </div>`+
      '<div class="rental-bulk-list" data-bulk-list></div>'+
      grid(cost('rate','ค่าเช่าต่อวัน (บาท)',null,true)+cost('deposit','เงินมัดจำ (บาท)',0,true)+
        cost('late','ค่าปรับล่าช้าต่อวัน (บาท)')+cost('lost','ชดเชยเมื่อสูญหาย (บาท)'))+
      check('enabled','เปิดให้เช่า (สร้างกล่องเกมให้อัตโนมัติหากยังไม่มี)',true),
      'บันทึกให้เกมที่เลือกทั้งหมด',
      form=>mutate((state,actor,now)=>{
        if (!selected.size) throw new Error('กรุณาเลือกอย่างน้อย 1 เกม');
        const rate=value(form,'rate');
        const deposit=value(form,'deposit');
        const late=value(form,'late');
        const lost=value(form,'lost');
        const enabled=checked(form,'enabled');
        for (const gameId of selected) {
          const prev=state.rental.configs[gameId];
          configureRentalGame(state,gameId,{
            rate,deposit,late:late===''?(prev?.late==null?'':prev.late/100):late,
            lost:lost===''?(prev?.lost==null?'':prev.lost/100):lost,
            components:prev?.components||'',enabled,reason:'ตั้งราคาหลายเกมพร้อมกัน'
          },actor,now);
          if (enabled && !state.rental.copies.some(copy=>copy.gameId===gameId)) {
            saveRentalCopy(state,{gameId,status:'available'},actor,now);
          }
        }
        return selected.size;
      }),
      count=>showToast(`ตั้งราคาและบันทึกแล้ว ${count} เกม`),'');

    const listEl=form.querySelector('[data-bulk-list]');
    const countEl=form.querySelector('[data-bulk-count]');
    const visibleGames=()=>allGames.filter(g=>{
      if (!q) return true;
      return [g.id,g.name,g.thaiName].some(v=>searchText(v||'').includes(q));
    });
    const renderList=()=>{
      const shown=visibleGames();
      countEl.textContent=`เลือกแล้ว ${selected.size} เกม`;
      listEl.innerHTML=shown.length?shown.map(g=>{
        const cfg=configured[g.id];
        const rateText=cfg?.rate==null?'ยังไม่ตั้งราคา':money(cfg.rate)+'/วัน';
        return `<div class="rental-bulk-item">
          <label><input type="checkbox" data-bulk-game="${html(g.id)}"${selected.has(g.id)?' checked':''}>
            <strong>${html(g.name)}</strong></label>
          <small>${html(g.id)} · ${rateText}</small>
        </div>`;
      }).join(''):'<p style="margin:10px;text-align:center;color:var(--muted);font-size:13px">ไม่พบเกมที่ค้นหา</p>';
    };
    form.elements.bulkSearch.addEventListener('input',event=>{
      q=searchText(event.target.value);
      renderList();
    });
    listEl.addEventListener('change',event=>{
      const id=event.target.dataset.bulkGame;
      if (!id) return;
      if (event.target.checked) selected.add(id); else selected.delete(id);
      countEl.textContent=`เลือกแล้ว ${selected.size} เกม`;
    });
    form.addEventListener('click',event=>{
      if (event.target.closest('[data-bulk-print]')) {
        printBulkLabels([...selected]);
        return;
      }
      const pick=event.target.closest('[data-bulk-pick]')?.dataset.bulkPick;
      if (!pick) return;
      if (pick==='visible') visibleGames().forEach(g=>selected.add(g.id));
      if (pick==='unset') visibleGames().filter(g=>configured[g.id]?.rate==null).forEach(g=>selected.add(g.id));
      if (pick==='none') selected.clear();
      renderList();
    });
    renderList();
  }

  function gameForm(gameId) {
    const item=records().configs[gameId]||{};
    formDialog('ค่าเช่าและมัดจำ',grid(cost('rate','ค่าเช่าต่อวัน',item.rate)+cost('deposit','เงินมัดจำ',item.deposit??0,true)+
      cost('late','ค่าปรับล่าช้าต่อวัน',item.late)+cost('lost','ชดเชยเมื่อสูญหาย',item.lost))+
      `<label class="field-label">รายละเอียดอุปกรณ์<textarea name="components" rows="3" placeholder="เช่น การ์ด 40 ใบ ลูกเต๋า 2 ลูก">${html(item.components||'')}</textarea></label>`+
      check('enabled','เปิดให้เช่า',item.enabled),'บันทึก',
      form=>mutate((state,actor,now)=>{
        const enabled=checked(form,'enabled');
        configureRentalGame(state,gameId,{
          ...Object.fromEntries(new FormData(form)),enabled,reason:'บันทึกจากหน้าตั้งค่าการเช่า'
        },actor,now);
        if (enabled && !state.rental.copies.some(copy=>copy.gameId===gameId)) {
          saveRentalCopy(state,{gameId,status:'available'},actor,now);
        }
      }),()=>gameDialog(gameId));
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

  function copyChoices(selected='',gameId='') {
    return option('','เลือกกล่อง')+records().copies.filter(copy=>(!gameId||copy.gameId===gameId)&&
      ['available','rented'].includes(copy.status)&&records().configs[copy.gameId]?.enabled)
      .map(copy=>option(copy.id,rentalMaster(getState(),copy.gameId).name+' · '+copy.id,selected)).join('');
  }

  function rentalForm(reserved) {
    const now=Date.now();
    const rounded=reserved?Math.ceil((now+60000)/60000)*60000:Math.floor(now/60000)*60000;
    const promotions=records().promotions.filter(promo=>promo.active);
    const form=formDialog(reserved?'จองเกมล่วงหน้า':'สร้างรายการเช่า',
      `<div class="rental-order-details">${grid(field('name','ชื่อ-สกุล','','type="text" maxlength="120" autocomplete="name" required')+
        field('phone','เบอร์โทร','','type="tel" autocomplete="tel" required'))+
        grid(local('start','วันเริ่มเช่า',stampDmy(rounded))+local('due','กำหนดคืน',stampDmy(rounded+RENTAL_DAY)))}</div>`+
      field('copyScan','ค้นหาชื่อเกมหรือสแกนบาร์โค้ด','','type="search" autocomplete="off" spellcheck="false" placeholder="พิมพ์ชื่อเกมไทย / อังกฤษ หรือสแกนบาร์โค้ดกล่อง" aria-controls="rental-copy-results"')+
      '<div id="rental-copy-results" class="rental-copy-results" hidden><p data-copy-status role="status"></p><ul data-copy-choices aria-label="กล่องเกมที่ค้นพบ"></ul></div>'+
      '<ul data-rental-lines class="rental-selected-games" aria-label="เกมที่เลือก" hidden></ul>'+
      '<button type="button" class="btn-ghost rental-add-game" data-rental-add-game hidden>+ เพิ่มเกม</button>'+
      (promotions.length ? `<details class="rental-promotion"><summary>ใช้โปรโมชั่น</summary>${
        select('promotionId','โปรโมชั่น',option('','ไม่ใช้โปรโมชั่น')+promotions.map(promo=>option(promo.id,promo.name)).join(''))}</details>` : '')+
      (!reserved ? '<label class="rental-check"><input type="checkbox" name="photoChecked" required> ถ่ายรูปกล่องและเช็กอุปกรณ์เรียบร้อยแล้ว</label>' : '')+
      '<div class="rental-quote" data-rental-quote aria-live="polite" hidden></div>',
      reserved?'บันทึกจอง':'บันทึกเช่า',form=>mutate((state,actor,at)=>createRentalOrder(state,rentalInput(form,reserved),actor,at)),
      order=>orderDialog(order.id));
    const scanner=form.elements.copyScan;
    const lines=form.querySelector('[data-rental-lines]');
    const add=form.querySelector('[data-rental-add-game]');
    let browse=false;
    let dueEdited=false;
    const matches=()=>showCopyMatches(form,reserved,browse);
    const update=()=>{
      lines.hidden=add.hidden=!lines.childElementCount;
      previewQuote(form,reserved);
      matches();
    };
    const choose=copy=>{
      const game=rentalMaster(getState(),copy.gameId);
      lines.insertAdjacentHTML('beforeend',`<li data-copy-id="${html(copy.id)}">
        <div><strong>${html(game.name)}</strong><span>${html(copy.id)}</span></div>
        <button type="button" class="row-btn" data-rental-remove aria-label="เอากล่อง ${html(copy.id)} ออก">เอาออก</button>
      </li>`);
      scanner.value='';
      browse=false;
      update();
      scanner.focus();
    };
    form.addEventListener('input',event=>{
      if (event.target===scanner) {
        browse=false;
        matches();
      } else if (['start','due','promotionId'].includes(event.target.name)) {
        if (event.target.name==='due') dueEdited=true;
        if (event.target.name==='start' && !dueEdited && form.elements.start.value) {
          try { form.elements.due.value=stampDmy(rentalDateTime(dmyTimeToIso(form.elements.start.value))+RENTAL_DAY); }
          catch { /* The form validates both dates before saving. */ }
        }
        update();
      }
    });
    scanner.onkeydown=event=>{
      if (event.key!=='Enter' || event.isComposing) return;
      event.preventDefault();
      if (!scanner.value.trim()) return;
      const {exact,choices}=matches();
      const copy=exact ?? (choices.length===1 ? choices[0] : null);
      if (copy && choices.includes(copy)) choose(copy);
    };
    form.querySelector('[data-copy-choices]').onclick=event=>{
      const choice=event.target.closest('[data-pick-copy]');
      if (!choice) return;
      const copy=matches().choices.find(item=>item.id===choice.dataset.pickCopy);
      if (copy) choose(copy);
    };
    add.onclick=()=>{
      scanner.value='';
      browse=true;
      matches();
      scanner.focus();
    };
    lines.onclick=event=>{
      const remove=event.target.closest('[data-rental-remove]');
      if (!remove) return;
      remove.closest('li').remove();
      update();
      scanner.focus();
    };
  }

  function rentalInput(form,reserved) {
    const start=rentalDateTime(dmyTimeToIso(value(form,'start')));
    const due=rentalDateTime(dmyTimeToIso(value(form,'due')));
    if (due<=start) throw new Error('กำหนดคืนต้องอยู่หลังวันเริ่มเช่า');
    const days=Math.ceil((due-start)/RENTAL_DAY);
    const name=value(form,'name');
    const phone=normalizePhone(value(form,'phone'));
    const member=phone && getState().members?.find(person=>normalizePhone(person.phone)===phone && searchText(person.name)===searchText(name));
    const customer=member ? {memberId:member.memberId} : {name,phone};
    const items=[...form.querySelectorAll('[data-rental-lines] > li')].map(line=>({copyId:line.dataset.copyId}));
    const durationNote=due-start===days*RENTAL_DAY ? '' : 'คำนวณจากช่วงเวลาเช่า เศษวันคิดเป็น 1 วัน';
    const photoChecked=!reserved&&checked(form,'photoChecked');
    return {customer,reserved,items,start,due,days,durationNote,promotionId:value(form,'promotionId'),photoChecked};
  }

  function showCopyMatches(form,reserved,browse) {
    const scanner=form.elements.copyScan;
    const host=form.querySelector('#rental-copy-results');
    const status=host.querySelector('[data-copy-status]');
    const list=host.querySelector('[data-copy-choices]');
    const query=searchText(scanner.value);
    if (!query && !browse) {
      host.hidden=true;
      return {exact:null,choices:[]};
    }

    const state=getState();
    const exact=query ? findRentalCopy(state,normalizeBarcode(scanner.value.trim())) : null;
    const games=exact ? [rentalMaster(state,exact.gameId)] : rentalCatalog(state).filter(game=>
      [game.name,game.thaiName,game.id].some(label=>searchText(label ?? '').includes(query)));
    const matchingIds=new Set(games.map(game=>game.id));
    const matching=exact ? [exact] : state.rental.copies.filter(copy=>matchingIds.has(copy.gameId));
    const selected=new Set([...form.querySelectorAll('[data-rental-lines] > li')].map(line=>line.dataset.copyId));
    let interval=null;
    try {
      const start=rentalDateTime(dmyTimeToIso(value(form,'start')));
      const due=rentalDateTime(dmyTimeToIso(value(form,'due')));
      if (due>start) interval=[start,due];
    } catch { /* The form validates both dates before saving. */ }
    const choices=matching.filter(copy=>!selected.has(copy.id) && state.rental.configs[copy.gameId]?.enabled &&
      (copy.status==='available'||(reserved&&copy.status==='rented')) &&
      (!interval||!rentalConflict(state,copy.id,...interval)));

    const results=choices.slice(0,8);
    let message='ไม่พบชื่อเกมหรือบาร์โค้ดกล่องนี้';
    if (exact&&selected.has(exact.id)) message='กล่องนี้อยู่ในรายการแล้ว';
    else if (!choices.length&&(games.length||browse)) {
      const name=games.length===1 ? games[0].name+' · ' : '';
      message=name+'ไม่มีกล่องพร้อมให้เช่าในช่วงนี้';
    } else if (choices.length>results.length) message='พิมพ์ชื่อเพิ่มเพื่อจำกัดผลค้นหา';
    else if (results.length) message='เลือกกล่องเกม';
    host.hidden=false;
    if (status.textContent!==message) status.textContent=message;
    list.innerHTML=results.map(copy=>{
      const game=rentalMaster(state,copy.gameId);
      return `<li><button type="button" data-pick-copy="${html(copy.id)}">
        <strong>${html(game.name)}</strong><span>${html(game.thaiName ? game.thaiName+' · '+copy.id : copy.id)}</span>
      </button></li>`;
    }).join('');
    return {exact,choices};
  }

  function previewQuote(form,reserved) {
    const host=form.querySelector('[data-rental-quote]');
    host.hidden=!form.querySelector('[data-rental-lines] > li');
    if (host.hidden) return;
    try {
      const input=rentalInput(form,reserved);
      const quote=quoteRental(getState(),input,Date.now());
      host.innerHTML=`<p>คิดค่าเช่า <strong>${input.days} วัน</strong>${input.durationNote ? ' (เศษวันคิดเป็น 1 วัน)' : ''}</p>
        ค่าเช่า ${money(quote.fee)}${quote.discount ? ` · ส่วนลด ${money(quote.discount)}` : ''} · มัดจำ ${money(quote.deposit)}
        <strong> · รวม ${money(quote.total)}</strong>`;
    } catch(error) { host.textContent=error.message; }
  }

  function itemActions(order,item) {
    const key=order.id+'|'+item.id;
    if (!order.handoverAt && order.state==='open'&&!order.cancellation) {
      return button('inspect','ตรวจสภาพ',key,'row-btn')+(order.reserved?button('swap','เปลี่ยนกล่อง',key,'row-btn'):'');
    }
    if (item.status==='out') {
      if (item.extension?.active) return button('pay-extension','ชำระค่าต่ออายุ',key,'row-btn')+button('cancel-extension','ยกเลิกต่ออายุ',key,'row-btn');
      return button('return','รับคืน',key,'row-btn')+button('extend','ต่ออายุ',key,'row-btn')+button('lost','แจ้งสูญหาย',key,'row-btn');
    }
    if (!item.balance) return '';
    const request=records().refunds.find(ref=>ref.id===item.refundRequest);
    return (item.balance.extraDue?button('pay-extra','รับเงินส่วนต่าง',key,'row-btn'):'')+
      (item.balance.refundDue&&['pending','approved'].includes(request?.status)?button('refund-detail',statusNames[request.status],request.id,'row-btn'):
        item.balance.refundDue?button('refund','คืนมัดจำ',key,'btn-green'):'')+
      (tab==='history'?button('settlement-print','ใบรับคืน',key,'row-btn'):'');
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
    const awaitingWalkIn=order.state==='open'&&!order.cancellation&&!order.handoverAt&&!order.reserved;
    const buttons=order.state==='open'&&!order.cancellation&&!order.handoverAt ? [
      order.reserved&&!order.pickupAt?button('pickup','เตรียมรับเกม',order.id):'',
      order.reserved&&remaining?button('advance','รับเงินจอง',order.id):'',
      awaitingWalkIn&&remaining?button('pay-order','ยืนยันชำระเงิน',order.id,'btn-green'):'',
      order.reserved&&remaining&&allReady&&now>=order.start?button('pay-order','รับยอดคงเหลือก่อนส่งมอบ',order.id,'btn-primary'):'',
      !remaining&&allReady?button('handover','ยืนยันส่งมอบเกม',order.id,'btn-green'):'',
      order.paid?button('refund-order','ขอคืนเงินและยกเลิก',order.id):button('cancel','ยกเลิกรายการ',order.id),
      order.paid&&order.reserved&&!order.noShowAt&&now>=order.start?button('no-show','บันทึกว่าลูกค้าไม่มารับ',order.id):''
    ].join('') : refund&&['pending','approved'].includes(refund.status)?button('refund-detail','ดูการคืนเงิน',refund.id):'';
    const itemsTable=awaitingWalkIn
      ? table(['เกม / กล่อง','กำหนดคืน'],order.items.map(item=>[
          html(item.name)+'<br><small>'+html(item.copyId)+'</small>',
          time(item.due)
        ]))
      : table(['เกม / กล่อง','คืน','สภาพ / การเงิน','จัดการ'],order.items.map(item=>[
          html(item.name)+'<br><small>'+html(item.copyId)+'</small>',time(item.due)+(item.returnedAt?'<br>รับคืน '+time(item.returnedAt):''),
          (item.inspection?.ready?'ตรวจสภาพก่อนเช่าแล้ว':item.inspection?'ยังไม่พร้อม':'รอตรวจสภาพ')+
          (item.balance?`<br><small>หักมัดจำ ${money(item.balance.applied)} · คืนค้าง ${money(item.balance.refundDue)} · ค้างรับ ${money(item.balance.extraDue)}</small>`:''),
          `<div class="rental-actions">${itemActions(order,item)}</div>`
        ]));
    openDialog(html(order.rentalId||order.id),`<p><strong>${html(order.customer.name)}</strong> · ${status(statusKey)}
      ${order.customer.memberId?' · '+html(order.customer.memberId):''}</p>
      <p>${senior()?html(order.customer.phone):'เบอร์ลงท้าย '+html(order.customer.phone.slice(-4))} · เริ่ม ${time(order.start)} · ${html(employee(order.actor))}</p>
      <div class="rental-quote">ค่าเช่า ${money(order.fee)} · ส่วนลด ${money(order.discount)} · มัดจำ ${money(order.deposit)}
      · ชำระแล้ว ${money(order.paid)} · เหลือ ${money(remaining)}</div>
      ${alerts}
      ${itemsTable}
      ${active&&order.items.filter(item=>item.status==='out').length>1?button('batch-return','รับคืนหลายกล่อง',order.id):''}
      ${!awaitingWalkIn&&senior()?auditDetails(order):''}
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
      (item.components?`<p class="rental-component-note">รายละเอียดอุปกรณ์ ${html(item.components)}</p>`:'')+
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
    const baseDue=Math.max(item.due,Date.now());
    const form=formDialog('ต่ออายุ · '+html(item.copyId),
      `<p style="margin:0;color:#475569;font-size:13.5px">กำหนดเดิม ${time(item.due)} · ราคาเดิม ${money(item.rate)} / วัน${quote.elapsed?` · เกินแล้ว ${Math.floor(quote.elapsed/60000)} นาที`:''}</p>`+
      grid(field('days','จำนวนวันที่เพิ่ม',1,'type="number" min="1" max="365" required')+
        local('due','กำหนดคืนใหม่',stampDmy(baseDue+RENTAL_DAY)))+
      '<div data-extend-reason-wrap hidden>'+note('note','เหตุผลที่กำหนดคืนไม่ตรงกับจำนวนวัน')+'</div>'+
      '<div class="rental-quote" data-extend-quote aria-live="polite"></div>',
      'บันทึกยอดต่ออายุ',
      form=>mutate((state,actor,now)=>proposeRentalExtension(state,order.id,item.id,{
        ...Object.fromEntries(new FormData(form)),due:dmyTimeToIso(value(form,'due'))
      },actor,now)),
      ()=>orderDialog(order.id));
    const daysInput=form.elements.days;
    const dueInput=form.elements.due;
    const reasonWrap=form.querySelector('[data-extend-reason-wrap]');
    const quoteHost=form.querySelector('[data-extend-quote]');
    const refresh=()=>{
      const days=Math.max(1,Number(daysInput.value)||1);
      const expectedDue=stampDmy(item.due+days*RENTAL_DAY);
      const matchesExpected=dueInput.value===expectedDue;
      reasonWrap.hidden=matchesExpected;
      const total=(item.rate||0)*days;
      quoteHost.innerHTML=`ค่าต่ออายุเพิ่ม <strong>${money(total)}</strong> (${days} วัน)`;
    };
    daysInput.addEventListener('input',()=>{
      const days=Math.max(1,Number(daysInput.value)||1);
      dueInput.value=stampDmy(item.due+days*RENTAL_DAY);
      refresh();
    });
    dueInput.addEventListener('input',refresh);
    dueInput.value=stampDmy(item.due+RENTAL_DAY);
    refresh();
  }

  function damageFields(index) {
    return `<div class="rental-damage-row" data-damage>
      ${grid(field('damageName','อุปกรณ์ / ความเสียหาย','',`type="text" list="rental-damage-${index}"`)+
        field('damageQty','จำนวน',1,'type="number" min="1" step="1"')+
        cost('damageAmount','ชดเชย (เว้นว่างใช้ราคามาตรฐาน)')+note('damageReason','เหตุผล'))}
      <button type="button" class="row-btn" data-remove-damage>เอารายการออก</button></div>`;
  }

  function returnFields(item,index,lost) {
    const s='-'+index;
    const existing=item.inspection?.existing;
    const lateRule=records().settings.lateRule;
    const lateInfo=rentalLateQuote(getState(),item,Date.now());
    const showManualLate=lateRule==='manual'&&(lateInfo.elapsed>records().settings.graceMinutes*60000);
    return `<fieldset class="rental-line" data-return-line="${html(item.id)}"><legend>${html(item.name)} · ${html(item.copyId)}</legend>
      <p>ครบกำหนด ${time(item.due)} · มัดจำ ${money(item.deposit)} · ค่าปรับเดิม ${money(item.late)} / วัน
      ${existing?' · ตำหนิเดิม '+html(existing):''}</p>
      <input type="hidden" name="at${s}" value="${stamp(Date.now())}">
      ${showManualLate?grid(field('lateDays'+s,'จำนวนวันที่คิดค่าปรับ',0,'type="number" min="0" max="3650" required')+
        note('lateNote'+s,'เหตุผลสำหรับวันที่กำหนดเอง','ตรวจสอบเวลาคืนแล้ว',true)):
        `<input type="hidden" name="lateDays${s}" value="0"><input type="hidden" name="lateNote${s}" value="คืนตรงเวลา / ไม่เกินผ่อนผัน">`}
      ${lost?cost('lostAmount'+s,'ชดเชยทั้งกล่อง (บาท)',item.lost)+note('note'+s,'สาเหตุ / รายละเอียดที่สูญหาย','',true):
        check('normal'+s,'สภาพปกติ / อุปกรณ์ครบ',true)+
        `<div class="rental-issue-box" data-issue-fields="${index}" hidden>
          ${grid(note('box'+s,'สภาพกล่องหลังคืน','')+select('condition'+s,'สถานะหลังคืน',
            options({inspection:'รอตรวจสอบ',maintenance:'ส่งซ่อม',unavailable:'ไม่พร้อม'})))}
          <datalist id="rental-damage-${index}">${Object.keys(item.standardDamage).map(label=>option(label,label)).join('')}</datalist>
          <div data-damage-list></div>
          <button type="button" class="row-btn" data-add-damage="${index}" style="justify-self:start">+ เพิ่มรายการเสียหาย</button>
          ${note('note'+s,'หมายเหตุ','')}
        </div>`}
      <p class="rental-quote" data-settlement="${index}" aria-live="polite"></p></fieldset>`;
  }

  function returnForm(order,items,lost) {
    const form=formDialog(lost?'แจ้งเกมสูญหาย':'รับคืนเกม',
      items.map((item,index)=>returnFields(item,index,lost)).join(''),lost?'บันทึกเกมสูญหาย':'ยืนยันรับคืนเกม',
      form=>mutate((state,actor,now)=>returnRentalItems(state,order.id,returnInput(form,items,lost),actor,now,{lost})),()=>orderDialog(order.id));
    const fill=()=>{
      items.forEach((item,index)=>{
        if (!lost) {
          const isNormal=checked(form,'normal-'+index);
          const issueHost=form.querySelector(`[data-issue-fields="${index}"]`);
          if (issueHost) issueHost.hidden=isNormal;
        }
      });
      returnInput(form,items,lost).forEach((values,index)=>{
        const host=form.querySelector(`[data-settlement="${index}"]`);
        const late=rentalLateQuote(getState(),items[index],Date.now());
        const duration=late.elapsed?('เกิน '+Math.floor(late.elapsed/60000)+' นาที · '):'';
        try {
          const quote=rentalReturnQuote(getState(),order.id,values.id,values,Date.now(),lost);
          host.classList.remove('warn');
          host.textContent=duration+`ยอดเรียกเก็บ ${money(quote.balance.total)} · หักมัดจำ ${money(quote.balance.applied)} · คืนมัดจำ ${money(quote.balance.refundDue)} · ลูกค้าจ่ายเพิ่ม ${money(quote.balance.extraDue)}`;
        } catch(error) {
          host.classList.add('warn');
          host.textContent=duration+error.message;
        }
      });
    };
    form.addEventListener('input',fill);
    form.addEventListener('change',fill);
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
      const isNormal=!lost&&checked(form,'normal'+s);
      return {id:item.id,at:value(form,'at'+s),lateDays:value(form,'lateDays'+s),lateNote:value(form,'lateNote'+s),
        condition:isNormal?'available':value(form,'condition'+s),
        box:isNormal?'ปกติ':value(form,'box'+s),
        complete:isNormal,
        note:isNormal?'':value(form,'note'+s),
        lostAmount:value(form,'lostAmount'+s),
        damage:(lost||isNormal)?[]:
          [...form.querySelectorAll('[data-return-line]')[index].querySelectorAll('[data-damage]')].map(line=>({
            name:line.querySelector('[name=damageName]').value,qty:line.querySelector('[name=damageQty]').value,
            amount:line.querySelector('[name=damageAmount]').value,reason:line.querySelector('[name=damageReason]').value
          }))};
    });
  }

  function refundForm(order,item) {
    if (item) {
      const amountDue=item.balance?.refundDue||0;
      formDialog('คืนเงินมัดจำ · '+html(item.copyId),
        `<p style="margin:0;font-size:15px">ยอดมัดจำที่ต้องคืน <strong style="color:var(--green)">${money(amountDue)}</strong></p>`+
        select('account','ช่องทางที่คืนเงิน',options({'cash-a':'เงินสด (บอร์ดเกมและการ์ด)','bank-a':'เงินโอน (บอร์ดเกมและการ์ด)'}))+
        note('reason','หมายเหตุ (ไม่บังคับ)','คืนมัดจำหลังรับคืนเกม'),
        'ยืนยันคืนมัดจำ '+money(amountDue),
        form=>mutate((state,actor,now)=>completeDepositRefundNow(state,order.id,item.id,Object.fromEntries(new FormData(form)),actor,now)),
        ()=>orderDialog(order.id),'คืนมัดจำเรียบร้อยแล้ว');
      return;
    }
    formDialog('ขอคืนเงินและยกเลิก',
      `<p>ยอดต้องคืน <strong>${money(order.paid)}</strong> · จ่ายเงินจริงหลังอนุมัติ</p>`+
      select('account','บัญชีที่ใช้คืน',options({'cash-a':'เงินสดบอร์ดเกมและการ์ด','bank-a':'ธนาคารบอร์ดเกมและการ์ด'}))+
      note('reason','เหตุผล','',true),'ส่งขออนุมัติ',
      form=>mutate((state,actor,now)=>requestRentalRefund(state,order.id,null,Object.fromEntries(new FormData(form)),actor,now)),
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

  function printBulkLabels(gameIds) {
    if (!gameIds.length) {
      showToast('กรุณาเลือกอย่างน้อย 1 เกมก่อนพิมพ์ฉลาก');
      return;
    }
    const items=[];
    for (const gameId of gameIds) {
      const game=rentalMaster(getState(),gameId);
      const copy=records().copies.find(row=>row.gameId===gameId);
      if (!game||!copy) continue;
      const cfg=records().configs[gameId];
      items.push({name:game.name,id:copy.id,barcode:copy.barcode,rate:cfg?.rate});
    }
    if (!items.length) {
      showToast('เกมที่เลือกยังไม่มีกล่องเกม กรุณาตั้งราคาและเปิดให้เช่าก่อนครับ');
      return;
    }
    const paper=document.createElement('section');
    document.getElementById('finance-print-report')?.remove();
    paper.id='finance-print-report';
    paper.innerHTML=`<div class="rental-label-sheet">${items.map((item,idx)=>`
      <div class="rental-label-card">
        <h4>${html(item.name)}</h4>
        <p>${html(item.id)}${item.rate!=null?' · '+money(item.rate)+'/วัน':''}</p>
        <canvas data-label-idx="${idx}"></canvas>
      </div>`).join('')}</div>`;
    items.forEach((item,idx)=>{
      drawBarcode(paper.querySelector(`[data-label-idx="${idx}"]`),item.barcode);
    });
    document.body.append(paper);
    document.body.classList.add('finance-printing');
    window.addEventListener('afterprint',()=>{paper.remove();document.body.classList.remove('finance-printing');},{once:true});
    window.print();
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
    formDialog('นโยบายและโปรโมชั่น',
      `<input type="hidden" name="recognition" value="${html(settings.rentRecognition)}">`+
      `<input type="hidden" name="reason" value="อัปเดตนโยบายระบบเช่า">`+
      grid(select('lateRule','วิธีคิดวันล่าช้า',options({manual:'ให้พนักงานยืนยันจำนวนวัน',ceil:'ปัดขึ้นหลังพ้นผ่อนผัน',floor:'ครบวันหลังพ้นผ่อนผัน'},settings.lateRule))+
        field('grace','ผ่อนผันก่อนคิดค่าปรับ (นาที)',settings.graceMinutes,'type="number" min="0" max="1440" required'))+
      note('terms','เงื่อนไขท้ายใบเช่า (ไม่บังคับ)',settings.terms)+
      `<div style="border-top:1px solid var(--border);padding-top:10px;display:grid;gap:8px">
        <strong style="font-size:14px">โปรโมชั่นค่าเช่า</strong>
        <div class="rental-actions">${button('promotion','+ เพิ่มโปรโมชั่น','','btn-primary')}${records().promotions.map(row=>button('promotion',html(row.name),row.id,'row-btn')).join('')}</div>
      </div>`,
      'บันทึกนโยบาย',form=>mutate((state,actor,now)=>saveRentalSettings(state,Object.fromEntries(new FormData(form)),actor,now)));
  }

  function promotionForm(id) {
    const row=records().promotions.find(item=>item.id===id)||{};
    formDialog('ตั้งโปรโมชั่นค่าเช่า',
      `<input type="hidden" name="reason" value="อัปเดตโปรโมชั่น">`+
      grid(note('name','ชื่อโปรโมชั่น',row.name,true)+note('games','ใช้กับเกม (รหัส Game ID, เว้นว่าง = ทุกเกม)',row.games?.join(', '))+
        field('days','เช่าขั้นต่ำ (วัน)',row.days??1,'type="number" min="1" required')+
        select('kind','ประเภทส่วนลด',options({fixed:'ลดเป็นบาท',percent:'ลดเปอร์เซ็นต์',price:'ราคาเช่าพิเศษ'},row.kind))+
        field('value','มูลค่า',row.value==null?'':row.kind==='percent'?row.value:row.value/100,'type="number" min="0" step="0.01" required')+
        dateInput('from','เริ่มวันที่',row.from||today(),'required')+
        dateInput('to','สิ้นสุดวันที่',row.to||today(),'required'))+
      check('active','เปิดใช้งานโปรโมชั่นนี้',row.active??true),'บันทึกโปรโมชั่น',
      form=>mutate((state,actor,now)=>{
        const fromIso=dmyToIso(value(form,'from'));
        const toIso=dmyToIso(value(form,'to'));
        if (!fromIso||!toIso) throw new Error('รูปแบบวันที่ไม่ถูกต้อง ใช้ dd/mm/yyyy (เช่น 31/12/2026)');
        return saveRentalPromotion(state,{...Object.fromEntries(new FormData(form)),from:fromIso,to:toIso,id,active:checked(form,'active')},actor,now);
      }));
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
        tab=['ready','inspection','damaged'].includes(id)?'games':'active';render();
      }
      if (action==='create'||action==='reserve') rentalForm(action==='reserve');
      if (action==='bulk-games'&&canConfigure(getRole())) bulkGamesForm();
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
      if (action==='pay-order') {
        const currentOrder=orderFor(id);
        if (currentOrder&&!currentOrder.reserved&&!currentOrder.handoverAt) {
          const pending=currentOrder.items.filter(row=>!row.inspection?.ready||!row.inspection?.complete);
          if (pending.length) {
            act((state,actor,now)=>{
              for (const row of pending) {
                inspectBeforeRental(state,id,row.id,{condition:'ถ่ายรูปกล่องและเช็กอุปกรณ์เรียบร้อยแล้ว',complete:true,ready:true},actor,now);
              }
            },()=>openPayment({orderId:id,kind:'order',forPickup:true}));
            return;
          }
        }
        openPayment({orderId:id,kind:'order',forPickup:true});
      }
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
      if (action==='sync-guide'&&canConfigure(getRole())) syncGuide(control);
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
    if (field.name==='from'||field.name==='to') {
      const iso=dmyToIso(field.value);
      if (field.value.trim()&&!iso) return;
      filters[field.name]=iso||'';
    } else {
      filters[field.name==='gameQuery'?'query':field.name]=field.value;
    }
    if (tab==='games') {page=0;renderGamesRows();}
    else renderOrderRows();
  });
  const showPaymentResult=orderId=>{render();orderDialog(orderId);};
  return {render,showPaymentResult};
}
