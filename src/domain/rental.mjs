import { satang, canApproveFinance, canViewFinance } from './finance.mjs';
import { requireOpenBusinessDay } from './cash-closing.mjs';
import { normalizePhone, shopDateTime } from './membership.mjs';
import { guideGames } from './rental-catalog.mjs';

export const RENTAL_DAY = 86400000;
const roles = ['owner','mee','manager','staff'];
const closedStates = ['returned','lost'];
const copyStates = ['available','rented','inspection','maintenance','unavailable','lost'];
const text = input => String(input ?? '').trim();
const sum = values => values.reduce((total,value)=>total+value,0);
const id = (prefix = 'RE') => prefix + '-' + crypto.randomUUID();
const dateAt = at => shopDateTime(at).date;
const fail = message => { throw new Error(message); };
const required = (value, label, max = 240) => {
  const result=text(value);
  if (!result || result.length>max) fail('กรุณาระบุ'+label+' ไม่เกิน '+max+' ตัวอักษร');
  return result;
};
const amount = (value, allowZero = true) => satang(value,{zero:allowZero});
const checkedTotal = value => {
  if (!Number.isSafeInteger(value)||value<0) fail('ยอดรวมอยู่นอกช่วงที่ระบบรองรับ');
  return value;
};
const priceInput = value => text(value) === '' ? null : amount(value);
const integer = (value,label,min=0,max=3650) => {
  const n=Number(value);
  if (!text(value)||!Number.isSafeInteger(n)||n<min||n>max) fail(label+'ไม่ถูกต้อง');
  return n;
};
const overlap = (a,b,c,d) => a<d && c<b;
const master = new Map(guideGames.map(([id,name,thaiName,category,cover,listed=true])=>[id,{id,name,thaiName,category,cover,listed}]));
const journalLabels = {
  rentalFee:'ค่าเช่าเกม', rentalDeposit:'เงินมัดจำเกม', rentalAdvance:'เงินจองล่วงหน้า',
  rentalExtension:'ค่าเช่าเพิ่มเติม', rentalLate:'ค่าปรับล่าช้า', rentalDamage:'ค่าชดเชยความเสียหาย',
  rentalLost:'ค่าชดเชยเกมสูญหาย', rentalRefund:'คืนเงินจากการเช่า'
};
const requireOperator = actor => { if (!roles.includes(actor)) fail('บัญชีนี้ไม่มีสิทธิ์ใช้ระบบเช่า'); };
const requireSettings = actor => { if (!['owner','mee','manager'].includes(actor)) fail('บัญชีนี้ไม่มีสิทธิ์ตั้งค่า'); };

export function initializeRental(state) {
  state.rental ??= {
    catalog:{},configs:{},copies:[],customers:[],orders:[],payments:[],cashJournal:[],earnings:[],
    refunds:[],promotions:[],audit:[],counter:0,settings:{rentRecognition:'pending',lateRule:'manual',graceMinutes:0,terms:''}
  };
  return state;
}

export function rentalDateTime(value) {
  if (Number.isSafeInteger(value) && value>0) return value;
  const input=text(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input)) fail('วันและเวลาไม่ถูกต้อง');
  const timestamp=Date.parse(input+':00+07:00');
  if (!Number.isFinite(timestamp)) fail('วันและเวลาไม่ถูกต้อง');
  const local=shopDateTime(timestamp);
  if (local.date+'T'+local.time.slice(0,5)!==input) fail('วันและเวลาไม่ถูกต้อง');
  return timestamp;
}

function audit(state, action, ref, before, after, reason, actor, at) {
  state.rental.audit.push({id:id('AUD'),action,ref,before:structuredClone(before),after:structuredClone(after),reason,actor,at});
}

export function rentalMaster(state, gameId) {
  if (Object.hasOwn(state.rental.catalog,gameId)) return state.rental.catalog[gameId];
  const guide=state.rental.guideCatalog;
  return guide && Object.hasOwn(guide,gameId) ? guide[gameId] : master.get(gameId);
}

export function rentalCatalog(state) {
  const guide=new Map([...master,...Object.entries(state.rental.guideCatalog||{})]);
  const catalog=new Map([...guide,...Object.entries(state.rental.catalog)]);
  return [...catalog.values()].filter(game=>guide.get(game.id)?.listed!==false);
}

export function syncRentalGuide(state, games, actor, now) {
  requireSettings(actor);
  const catalog=Object.fromEntries(games.map(game=>[game.id,{...game,cover:master.get(game.id)?.cover||''}]));
  const count=games.filter(game=>game.listed).length;
  state.rental.guideCatalog=catalog;
  audit(state,'ซิงก์คลัง WAROX Guide','WAROX Guide',null,{count},'',actor,now);
  return count;
}

export function importRentalCatalog(state, rows, actor, now) {
  requireSettings(actor);
  if (!rows.length) fail('ไม่พบเกมในไฟล์');
  const incoming=rows.map(row=>{
    const gameId=required(row.id,'รหัสเกม',36).toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9_-]{0,35}$/.test(gameId)) fail('รหัสเกมไม่ถูกต้อง');
    const cover=text(row.cover);
    if (cover && !/^https:\/\/[^\s]+$/i.test(cover)) fail('รูปปกต้องเป็นลิงก์ HTTPS');
    return {id:gameId,name:required(row.name,'ชื่อเกม',120),thaiName:text(row.thaiName),category:text(row.category),cover};
  });
  if (new Set(incoming.map(game=>game.id)).size!==incoming.length) fail('พบรหัสเกมซ้ำในไฟล์');
  for (const game of incoming) {
    audit(state,'นำเข้าข้อมูลเกม',game.id,rentalMaster(state,game.id)||null,game,'',actor,now);
    state.rental.catalog[game.id]=game;
  }
  return incoming.length;
}

export function configureRentalGame(state, gameId, input, actor, now) {
  requireOperator(actor);
  if (!rentalMaster(state,gameId)) fail('ไม่พบเกมในคลัง');
  const reason=required(input.reason,'เหตุผลการตั้งราคา');
  const previous=state.rental.configs[gameId];
  const config={gameId,rate:priceInput(input.rate),deposit:amount(input.deposit),late:priceInput(input.late),
    lost:priceInput(input.lost), enabled:input.enabled===true, components:text(input.components),
    damage:input.damage===undefined ? structuredClone(previous?.damage||{}) : {}};
  for (const line of text(input.damage).split('\n').map(text).filter(Boolean)) {
    const [label,price,extra]=line.split('=');
    if (extra!==undefined) fail('ใช้รูปแบบ อุปกรณ์=ราคา');
    const component=required(label,'ชื่ออุปกรณ์',60);
    if (Object.hasOwn(config.damage,component)) fail('ค่าเสียหายมาตรฐานซ้ำ');
    Object.defineProperty(config.damage,component,{value:amount(price),enumerable:true});
  }
  if (config.enabled && config.rate===null) fail('กรุณาตั้งราคาเช่าก่อนเปิดให้เช่า');
  audit(state,'แก้ไขราคาและค่าเช่า',gameId,previous||null,config,reason,actor,now);
  state.rental.configs[gameId]=config;
  return config;
}

function copyFor(state, copyId) {
  const copy=state.rental.copies.find(copy=>copy.id===copyId);
  if (!copy) fail('ไม่พบกล่องเกม');
  return copy;
}

export function saveRentalCopy(state, input, actor, now) {
  requireOperator(actor);
  const previous=input.id?copyFor(state,input.id):null;
  const gameId=previous?.gameId ?? input.gameId;
  if (!rentalMaster(state,gameId)) fail('ไม่พบเกม');
  const sequence=state.rental.copies.filter(copy=>copy.gameId===gameId).length+1;
  const copyId=previous?.id ?? gameId+'-'+String(sequence).padStart(2,'0');
  const barcode=required(input.barcode||copyId,'บาร์โค้ด',48);
  if (!/^[ -~]+$/.test(barcode)) fail('ใช้ตัวอักษรภาษาอังกฤษหรือตัวเลขในบาร์โค้ด');
  if (state.rental.copies.some(copy=>copy!==previous&&copy.barcode.toLowerCase()===barcode.toLowerCase()) ||
      state.products?.some(product=>product.barcode?.toLowerCase()===barcode.toLowerCase())) fail('บาร์โค้ดซ้ำ');
  const status=input.status || 'available';
  if (!copyStates.includes(status) || ['rented','lost'].includes(status) || previous?.status==='rented') fail('สถานะกล่องนี้เปลี่ยนจากรายการเช่าเท่านั้น');
  const reason=previous?required(input.reason,'เหตุผลการแก้ไข'):'';
  if (previous?.status==='lost' && (!canApproveFinance(actor)||linkedOpenItem(state,copyId)?.item.status==='lost')) {
    fail('ให้ผู้มีสิทธิ์ตรวจสอบรายการสูญหายและปิดยอดค้างก่อนนำกล่องกลับมา');
  }
  const next={id:copyId,gameId,barcode,status,condition:text(input.condition),components:text(input.components),
    note:text(input.note),createdAt:previous?.createdAt??now};
  audit(state,previous?'เปลี่ยนสภาพหรือข้อมูลกล่อง':'เพิ่มกล่อง',copyId,previous,next,reason,actor,now);
  if (previous) Object.assign(previous,next);
  else state.rental.copies.push(next);
  return next;
}

export function findRentalCopy(state, input) {
  const query=text(input).toLowerCase();
  return state.rental.copies.find(copy=>[copy.id,copy.barcode].some(code=>code.toLowerCase()===query));
}

function customerFor(state,input) {
  if (input.memberId) {
    const member=state.members?.find(item=>item.memberId===input.memberId);
    if (!member) fail('ไม่พบสมาชิก');
    return {id:member.memberId,memberId:member.memberId,name:member.name,phone:member.phone,contact:text(input.contact)};
  }
  if (input.customerId) {
    const customer=state.rental.customers.find(item=>item.id===input.customerId);
    if (!customer) fail('ไม่พบลูกค้า');
    return customer;
  }
  const phone=normalizePhone(input.phone);
  if (!/^0\d{8,9}$/.test(phone)) fail('กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก');
  const existing=state.rental.customers.find(item=>item.phone===phone);
  return existing || {id:id('RC'),name:required(input.name,'ชื่อลูกค้า',120),phone,contact:text(input.contact)};
}

function orderFor(state, orderId) {
  const order=state.rental.orders.find(order=>order.id===orderId);
  if (!order) fail('ไม่พบรายการเช่า');
  return order;
}

function itemFor(order,itemId) {
  const item=order.items.find(item=>item.id===itemId);
  if (!item) fail('ไม่พบกล่องในรายการนี้');
  return item;
}

export function rentalStatus(order) {
  if (['cancelled','noShow'].includes(order.state)) return order.state;
  if (order.handoverAt) {
    const returned=order.items.filter(item=>closedStates.includes(item.status));
    if (!returned.length) return 'active';
    if (returned.length<order.items.length) return 'partial';
    if (returned.some(item=>item.balance?.extraDue || item.balance?.refundDue)) {
      return returned.some(item=>item.status==='lost')?'lost':'settlement';
    }
    return 'completed';
  }
  if (order.cancellation) return 'cancelPending';
  if (order.noShowAt) return 'noShowReview';
  if (order.pickupAt) return 'pickup';
  if (order.paid>=order.total) return 'ready';
  return 'awaitingPayment';
}

function linkedOpenItem(state,copyId) {
  for (const order of state.rental.orders) {
    if (!order.handoverAt) continue;
    const item=order.items.find(item=>item.copyId===copyId &&
      (item.status==='out' || (item.status==='lost' && (item.balance.extraDue||item.balance.refundDue))));
    if (item) return {order,item};
  }
}

export function rentalConflict(state,copyId,start,end,exceptOrder) {
  return state.rental.orders.find(order=>order.id!==exceptOrder && !['cancelled','noShow'].includes(order.state) &&
    order.items.some(item=>item.copyId===copyId && !closedStates.includes(item.status) &&
      overlap(start,end,order.start,item.extension?.active ? item.extension.due : item.due)));
}

function requireBookable(state,copy,start,end,exceptOrder) {
  if (!['available','rented'].includes(copy.status)) fail('กล่อง '+copy.id+' ยังไม่พร้อมให้เช่า');
  const conflict=rentalConflict(state,copy.id,start,end,exceptOrder);
  if (conflict) fail('ช่วงเวลาเช่าทับกับ '+conflict.id+' ของกล่อง '+copy.id);
}

function promotionFor(state,promotionId,gameId,days,start,fee) {
  if (!promotionId) return {discount:0,promotion:null};
  const item=state.rental.promotions.find(promo=>promo.id===promotionId && promo.active && promo.days<=days &&
    promo.from<=dateAt(start) && promo.to>=dateAt(start) && (!promo.games.length||promo.games.includes(gameId)));
  if (!item) fail('โปรโมชั่นใช้กับกล่องหรือช่วงเวลานี้ไม่ได้');
  const discount=item.kind==='fixed'?item.value:item.kind==='percent'?Math.round(fee*item.value/100):Math.max(0,fee-item.value);
  return {discount:Math.min(fee,discount),promotion:structuredClone(item)};
}

export function quoteRental(state,input,now) {
  const start=rentalDateTime(input.start);
  if (input.reserved && start<now) fail('เวลาเริ่มจองต้องอยู่ในอนาคต');
  if (!input.reserved && start>now) fail('เวลาเริ่มเช่าล่วงหน้าให้ใช้รายการจอง');
  if (!input.items.length||new Set(input.items.map(item=>item.copyId)).size!==input.items.length) fail('เลือกกล่องเกมอย่างน้อยหนึ่งกล่องและห้ามซ้ำ');
  const items=input.items.map(selection=>{
    const copy=copyFor(state,selection.copyId);
    const config=state.rental.configs[copy.gameId];
    if (!config?.enabled||config.rate===null) fail('ยังไม่ได้เปิดให้เช่าหรือตั้งราคาเกมนี้');
    const game=rentalMaster(state,copy.gameId);
    const days=integer(selection.days||input.days,'จำนวนวันเช่า',1,365);
    const due=selection.due ? rentalDateTime(selection.due) : input.due ? rentalDateTime(input.due) : start+days*RENTAL_DAY;
    if (due<=start||due<=now) fail('กำหนดคืนต้องอยู่หลังเวลาเริ่มและเวลาปัจจุบัน');
    const durationNote=due!==start+days*RENTAL_DAY?required(input.durationNote,'เหตุผลที่จำนวนวันคิดเงินต่างจากกำหนดคืน'):'';
    requireBookable(state,copy,start,due);
    const fee=checkedTotal(config.rate*days);
    const {discount,promotion}=promotionFor(state,text(input.promotionId),game.id,days,start,fee);
    return {copyId:copy.id,gameId:game.id,name:game.name,barcode:copy.barcode,days,due,durationNote,
      fee,discount,promotion,deposit:config.deposit,rate:config.rate,late:config.late,lost:config.lost,
      components:copy.components||config.components,standardDamage:structuredClone(config.damage)};
  });
  return {start,items,fee:sum(items.map(item=>item.fee)),discount:sum(items.map(item=>item.discount)),
    deposit:sum(items.map(item=>item.deposit)),total:checkedTotal(sum(items.map(item=>item.fee-item.discount+item.deposit)))};
}

export function createRentalOrder(state,input,actor,now) {
  requireOperator(actor);
  const quote=quoteRental(state,input,now);
  const customer=customerFor(state,input.customer||{});
  if (!customer.memberId && !state.rental.customers.includes(customer)) state.rental.customers.push(customer);
  const orderId=(input.reserved?'RS':'RT')+String(++state.rental.counter).padStart(6,'0');
  const preInspected=!input.reserved&&input.photoChecked===true;
  const order={...quote,id:orderId,reserved:!!input.reserved,createdAt:now,actor,paid:0,state:'open',
    customer:structuredClone(customer),items:quote.items.map((item,index)=>({...item,id:orderId+'-'+(index+1),status:'planned',
      inspection:preInspected?{condition:'ถ่ายรูปกล่องและเช็กอุปกรณ์เรียบร้อยแล้ว',complete:true,ready:true,existing:'',note:'',actor,at:now}:null,
      extensions:[],lateSegments:[]})),paymentIds:[],terms:state.rental.settings.terms};
  state.rental.orders.push(order);
  audit(state,order.reserved?'สร้างรายการจอง':'สร้างรายการเช่า',order.id,null,{copyIds:order.items.map(item=>item.copyId),total:order.total,photoChecked:preInspected},'',actor,now);
  return order;
}

export function preparePickup(state,orderId,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  if (order.state!=='open'||order.handoverAt||order.cancellation||!order.reserved) fail('รายการนี้เตรียมส่งมอบไม่ได้');
  if (order.pickupAt) return;
  order.pickupAt=now;
  audit(state,'เตรียมกล่องให้ลูกค้ามารับ',order.id,null,now,'',actor,now);
}

export function changeReservedCopy(state,orderId,itemId,copyId,reason,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  const item=itemFor(order,itemId);
  const copy=copyFor(state,copyId);
  if (!order.reserved||order.handoverAt||order.state!=='open'||order.cancellation||copy.gameId!==item.gameId) fail('เปลี่ยนได้เฉพาะกล่องของเกมเดียวกันในรายการจอง');
  if (order.items.some(row=>row.copyId===copy.id)) fail('กล่องนี้อยู่ในรายการแล้ว');
  const note=required(reason,'เหตุผลที่เปลี่ยนกล่อง');
  requireBookable(state,copy,order.start,item.due,order.id);
  audit(state,'เปลี่ยนกล่องที่จอง',item.id,item.copyId,copy.id,note,actor,now);
  Object.assign(item,{copyId:copy.id,barcode:copy.barcode,inspection:null});
}

export function inspectBeforeRental(state,orderId,itemId,input,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  const item=itemFor(order,itemId);
  if (order.handoverAt||order.state!=='open'||order.cancellation) fail('รายการนี้ตรวจสภาพก่อนเช่าไม่ได้แล้ว');
  const inspection={condition:required(input.condition,'สภาพกล่อง'),complete:input.complete===true,
    ready:input.ready===true,existing:text(input.existing),note:text(input.note),actor,at:now};
  audit(state,'ตรวจสภาพก่อนเช่า',item.id,item.inspection,inspection,'',actor,now);
  item.inspection=inspection;
}

function requireHandover(state,order,now) {
  if (order.handoverAt||order.state!=='open'||order.cancellation) fail('รายการนี้ส่งมอบไม่ได้');
  if (now<order.start||order.items.some(item=>now>=item.due)) fail('ยังไม่ถึงช่วงรับเกมหรือเลยกำหนดคืนแล้ว');
  for (const item of order.items) {
    const copy=copyFor(state,item.copyId);
    if (copy.status!=='available'||linkedOpenItem(state,copy.id)) fail('กล่อง '+copy.id+' ยังไม่พร้อมส่งมอบ');
    if (!item.inspection?.ready||!item.inspection.complete) fail('ตรวจสภาพและอุปกรณ์กล่อง '+copy.id+' ให้พร้อมก่อนส่งมอบ');
    requireBookable(state,copy,now,item.due,order.id);
  }
}

function handoverEarnings(state,order,day,actor,now) {
  if (state.rental.settings.rentRecognition!=='handover') return;
  for (const item of order.items) {
    if (item.fee>item.discount) earn(state,item.id,'rentalFee',item.fee-item.discount,day.date,actor,now);
  }
}

export function handoverRental(state,orderId,actor,now) {
  requireOperator(actor);
  const day=requireOpenBusinessDay(state,now);
  const order=orderFor(state,orderId);
  requireHandover(state,order,now);
  if (order.paid!==order.total) fail('ยังชำระเงินไม่ครบ');
  if (order.reserved) {
    order.reservationId=order.id;
    order.rentalId='RT'+String(++state.rental.counter).padStart(6,'0');
  } else order.rentalId=order.id;
  order.handoverAt=now;
  order.handoverBy=actor;
  order.policy=state.rental.settings.rentRecognition;
  for (const item of order.items) {
    item.status='out';
    copyFor(state,item.copyId).status='rented';
  }
  handoverEarnings(state,order,day,actor,now);
  audit(state,'ส่งมอบเกม',order.id,null,order.rentalId,'',actor,now);
  return order;
}

export function proposeRentalExtension(state,orderId,itemId,input,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  const item=itemFor(order,itemId);
  if (item.status!=='out'||item.extension?.active) fail('กล่องนี้ต่ออายุไม่ได้หรือมีรายการรอชำระ');
  const days=integer(input.days,'จำนวนวันเพิ่ม',1,365);
  const due=rentalDateTime(input.due);
  if (due<=item.due||due<=now) fail('กำหนดคืนใหม่ต้องอยู่หลังกำหนดเดิมและเวลาปัจจุบัน');
  if (rentalConflict(state,item.copyId,item.due,due,order.id)) fail('กำหนดคืนใหม่ทับกับรายการจองอื่น');
  const note=due!==item.due+days*RENTAL_DAY?required(input.note,'เหตุผลที่จำนวนวันคิดเงินต่างจากกำหนดคืน'):text(input.note);
  item.extension={id:id('EXT'),active:true,oldDue:item.due,due,days,total:checkedTotal(item.rate*days),note,createdAt:now,actor};
  audit(state,'เตรียมต่ออายุ',item.id,null,item.extension,note,actor,now);
  return item.extension;
}

export function cancelRentalExtension(state,orderId,itemId,reason,actor,now) {
  requireOperator(actor);
  const item=itemFor(orderFor(state,orderId),itemId);
  if (!item.extension?.active) fail('ไม่มีการต่ออายุที่รอชำระ');
  const note=required(reason,'เหตุผลยกเลิก');
  audit(state,'ยกเลิกการต่ออายุ',item.id,item.extension,null,note,actor,now);
  item.extension=null;
}

function lateTime(item,at) {
  return sum([...item.lateSegments.map(segment=>segment.duration),Math.max(0,at-item.due)]);
}

export function rentalLateQuote(state,item,at) {
  const elapsed=lateTime(item,at);
  const {lateRule,graceMinutes}=state.rental.settings;
  const afterGrace=Math.max(0,elapsed-graceMinutes*60000);
  const days=!afterGrace?0:lateRule==='ceil'?Math.ceil(afterGrace/RENTAL_DAY):lateRule==='floor'?Math.floor(afterGrace/RENTAL_DAY):null;
  return {elapsed,days,lateRate:item.late};
}

function chargeAmounts(balance) {
  let funds=balance.applied;
  return balance.charges.map(charge=>{
    const covered=Math.min(funds,charge.amount);
    funds-=covered;
    return {...charge,covered};
  });
}

function prepareReturn(state,order,item,input,now,lost) {
  if (item.status!=='out'||!order.handoverAt) fail('กล่องนี้รับคืนหรือแจ้งสูญหายแล้ว');
  const at=rentalDateTime(input.at || now);
  if (at<order.handoverAt||at>now) fail('เวลารับคืนต้องอยู่ระหว่างเวลาส่งมอบและปัจจุบัน');
  const rule=rentalLateQuote(state,item,at);
  const days=rule.days===null?integer(input.lateDays,'จำนวนวันที่คิดค่าปรับ'):rule.days;
  const lateNote=rule.days===null?required(input.lateNote,'เหตุผลที่กำหนดวันคิดค่าปรับ'):'';
  if (days && item.late===null) fail('รายการนี้ยังไม่มีอัตราค่าปรับในประวัติ กรุณายืนยันเป็น 0 วันพร้อมเหตุผลหรือให้ผู้ดูแลตรวจสอบ');
  const late=days*(item.late||0);
  const damageRows=(input.damage||[]).filter(entry=>text(entry.name)).map(entry=>{
    const label=required(entry.name,'รายการเสียหาย',100);
    const known=item.inspection.existing.toLowerCase().split(/[,;\n]+/).map(text);
    if (known.includes(label.toLowerCase())) fail('ตำหนินี้บันทึกไว้ก่อนส่งมอบแล้ว');
    const qty=integer(entry.qty,'จำนวนอุปกรณ์',1,1000);
    const standard=Object.hasOwn(item.standardDamage,label)?item.standardDamage[label]:null;
    const compensation=text(entry.amount)?amount(entry.amount):standard===null?0:standard*qty;
    const note=required(entry.reason,'เหตุผลของค่าเสียหาย');
    return {label,qty,standard,amount:compensation,note};
  });
  if (new Set(damageRows.map(row=>row.label.toLowerCase())).size!==damageRows.length) fail('รายการเสียหายซ้ำ');
  const condition=lost?'lost':input.condition;
  if (!['available','inspection','maintenance','unavailable','lost'].includes(condition) || (!lost&&condition==='lost')) fail('เลือกสถานะกล่องหลังรับคืน');
  if (condition==='available' && (damageRows.length||input.complete!==true)) fail('กล่องเสียหายหรืออุปกรณ์ไม่ครบยังเปิดให้เช่าไม่ได้');
  const loss=lost ? (text(input.lostAmount)?amount(input.lostAmount):item.lost) : 0;
  if (loss===null) fail('กรุณาระบุยอดชดเชยกรณีสูญหาย');
  if (lost && damageRows.some(row=>row.amount)) fail('รายการสูญหายทั้งกล่องให้ใช้ยอดชดเชยรวมของกล่อง');
  const note=lost?required(input.note,'เหตุผลที่แจ้งสูญหาย'):text(input.note);
  const charges=[{kind:'rentalLate',amount:late},{kind:'rentalDamage',amount:sum(damageRows.map(row=>row.amount))},
    {kind:'rentalLost',amount:loss}].filter(charge=>charge.amount);
  const total=checkedTotal(sum(charges.map(charge=>charge.amount)));
  const applied=Math.min(item.deposit,total);
  return {at,condition,damageRows,days,lateNote,elapsed:rule.elapsed,note,complete:input.complete===true,
    box:lost?'สูญหาย':required(input.box,'สภาพกล่อง'),balance:{charges,total,applied,refundDue:item.deposit-applied,extraDue:total-applied}};
}

export function rentalReturnQuote(state,orderId,itemId,input,now,lost=false) {
  const order=orderFor(state,orderId);
  return prepareReturn(state,order,itemFor(order,itemId),input,now,lost);
}

function earn(state,ref,kind,amount,date,actor,at) {
  if (amount) state.rental.earnings.push({id:id('REV'),ref,kind,category:journalLabels[kind],amount,date,actor,at});
}

export function returnRentalItems(state,orderId,selections,actor,now,{lost=false}={}) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  if (!selections.length||new Set(selections.map(item=>item.id)).size!==selections.length) fail('เลือกกล่องที่จะรับคืนและห้ามซ้ำ');
  const plans=selections.map(input=>{
    const item=itemFor(order,input.id);
    return {item,plan:prepareReturn(state,order,item,input,now,lost)};
  });
  if (plans.some(({plan})=>plan.balance.applied)) requireOpenBusinessDay(state,now);
  for (const {item,plan} of plans) {
    item.returnedAt=plan.at;
    item.status=lost?'lost':'returned';
    item.extension=null;
    item.returnInspection={...plan,loggedAt:now,actor};
    item.balance=structuredClone(plan.balance);
    item.refundRequest=null;
    Object.assign(copyFor(state,item.copyId),{status:plan.condition,condition:plan.box});
    if (order.policy==='return') {
      earn(state,item.id,'rentalFee',item.fee-item.discount,dateAt(now),actor,now);
      for (const extension of item.extensions) earn(state,extension.id,'rentalExtension',extension.total,dateAt(now),actor,now);
    }
    const day=plan.balance.applied?requireOpenBusinessDay(state,now):null;
    for (const charge of chargeAmounts(plan.balance)) {
      if (charge.covered) earn(state,item.id,charge.kind,charge.covered,day.date,actor,now);
    }
    audit(state,lost?'แจ้งสูญหาย':'รับคืนและตรวจสภาพ',item.id,null,plan,plan.note,actor,now);
  }
  return order;
}

function allocationLines(state,request,now) {
  const order=orderFor(state,request.orderId);
  if (order.state!=='open'||order.cancellation) fail('รายการนี้รับเงินไม่ได้');
  let lines;
  if (request.kind==='order') {
    if (order.handoverAt) fail('ส่งมอบไปแล้ว');
    const remaining=order.total-order.paid;
    if (!remaining) fail('ชำระครบแล้ว');
    const paying=request.amount===undefined?remaining:request.amount;
    if (!Number.isSafeInteger(paying)||paying<=0||paying>remaining||(!order.reserved&&paying!==remaining)) fail('ยอดรับเงินไม่ถูกต้อง');
    if (order.reserved && now>=Math.max(...order.items.map(item=>item.due))) fail('เลยช่วงจองแล้ว กรุณาตรวจสอบรายการ');
    if (request.forPickup||!order.reserved) requireHandover(state,order,now);
    for (const item of order.items) requireBookable(state,copyFor(state,item.copyId),order.start,item.due,order.id);
    if (paying!==remaining||order.reserved&&!request.forPickup) lines=[{kind:'rentalAdvance',amount:paying}];
    else {
      const rental=order.fee-order.discount;
      const rentDue=Math.max(0,rental-order.paid);
      lines=[{kind:'rentalFee',amount:rentDue},{kind:'rentalDeposit',amount:paying-rentDue}];
    }
  } else {
    const item=itemFor(order,request.itemId);
    if (request.kind==='extension' && item.status==='out' && item.extension?.active && item.extension.id===request.extensionId) {
      if (now>=item.extension.due || rentalConflict(state,item.copyId,item.due,item.extension.due,order.id)) fail('กำหนดคืนใหม่ใช้ไม่ได้แล้ว');
      lines=[{kind:'rentalExtension',amount:item.extension.total}];
    } else if (request.kind==='extra' && item.balance?.extraDue>0) {
      lines=chargeAmounts(item.balance).map(charge=>({kind:charge.kind,amount:charge.amount-charge.covered}));
    } else fail('รายการนี้ไม่มียอดรับเงินค้าง');
  }
  return {order,lines:lines.filter(line=>line.amount),total:sum(lines.map(line=>line.amount))};
}

export function rentalPaymentQuote(state,request,now) {
  const { order,lines,total }=allocationLines(state,request,now);
  return {orderId:order.id,total,lines:lines.map(line=>({...line,name:journalLabels[line.kind]}))};
}

function paymentParts(confirmation,total) {
  if (!total && confirmation.method==='none') return [];
  if (total<=0) fail('ยอดรับเงินไม่ถูกต้อง');
  if (confirmation.method==='cash') {
    if (amount(confirmation.cashReceived)<total) fail('ยอดเงินสดไม่เพียงพอ');
    return [['cash-a',total]];
  }
  if (confirmation.method==='transfer') return [['bank-a',total]];
  if (confirmation.method!=='mixed') fail('เลือกช่องทางชำระเงิน');
  const cash=amount(confirmation.cashPart),bank=amount(confirmation.transferPart);
  if (cash+bank!==total) fail('ยอดชำระรวมไม่ตรง');
  return [['cash-a',cash],['bank-a',bank]].filter(([,value])=>value);
}

function journal(state,day,payment,lines,parts) {
  let index=0, remainder=parts[0]?.[1]||0;
  for (const line of lines) {
    let value=line.amount;
    while (value) {
      const allocated=Math.min(value,remainder);
      state.rental.cashJournal.push({id:payment.id+'-'+(state.rental.cashJournal.length+1),ref:payment.orderId,
        kind:line.kind,category:journalLabels[line.kind],account:parts[index][0],amount:allocated,
        date:day.date,businessDayId:day.id,at:payment.at,actor:payment.actor,note:payment.id});
      value-=allocated; remainder-=allocated;
      if (!remainder) remainder=parts[++index]?.[1]||0;
    }
  }
}

export function recordRentalPayment(state,request,paymentId,expected,confirmation,actor,now) {
  requireOperator(actor);
  const day=requireOpenBusinessDay(state,now);
  if (!text(paymentId)||state.rental.payments.some(item=>item.id===paymentId)) fail('บันทึกรายการรับเงินนี้แล้ว');
  const {order,lines,total}=allocationLines(state,request,now);
  if (total!==expected) fail('ยอดเปลี่ยนแล้ว กรุณาตรวจสอบก่อนรับเงินใหม่');
  const parts=paymentParts(confirmation,total);
  const payment={id:paymentId,orderId:order.id,itemId:request.itemId||null,kind:request.kind,total,method:confirmation.method,
    parts,lines,date:day.date,businessDayId:day.id,actor,at:now};
  journal(state,day,payment,lines,parts);
  state.rental.payments.push(payment);
  order.paymentIds.push(payment.id);
  if (!day.participants.includes(actor)) day.participants.push(actor);
  if (request.kind==='order') order.paid+=total;
  else {
    const item=itemFor(order,request.itemId);
    if (request.kind==='extension') {
      const ext=item.extension;
      if (now>item.due) item.lateSegments.push({duration:now-item.due,due:item.due,through:now});
      item.extensions.push({...ext,paymentId,paidAt:now});
      item.days+=ext.days;
      item.due=ext.due;
      item.extension=null;
      if (order.policy==='handover') earn(state,ext.id,'rentalExtension',total,day.date,actor,now);
    } else {
      item.balance.extraDue=0;
      for (const line of lines) earn(state,item.id,line.kind,line.amount,day.date,actor,now);
    }
  }
  audit(state,request.kind==='extension'?'ยืนยันต่ออายุ':'รับเงินเช่า',order.id,null,payment,'',actor,now);
  return payment;
}

export function requestRentalRefund(state,orderId,itemId,input,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  const item=itemId?itemFor(order,itemId):null;
  const reason=required(input.reason,'เหตุผลคืนเงิน');
  if (!['cash-a','bank-a'].includes(input.account)) fail('เลือกบัญชีที่ใช้คืนเงิน');
  const available=item?item.balance?.refundDue:(!order.handoverAt && order.state==='open' && order.paid);
  if (!available || state.rental.refunds.some(ref=>ref.orderId===order.id&&ref.itemId===(item?.id??null)&&['pending','approved'].includes(ref.status))) {
    fail('รายการนี้ไม่มีเงินต้องคืนหรือกำลังดำเนินการ');
  }
  if (!item && input.noShow) fail('ต้องยืนยันแนวทางคืนเงินก่อนยกเลิกการจองที่รับเงินแล้ว');
  const refund={id:id('RF'),orderId,itemId:item?.id??null,amount:available,account:input.account,reason,actor,at:now,status:'pending'};
  state.rental.refunds.push(refund);
  if (item) item.refundRequest=refund.id;
  else order.cancellation=refund.id;
  audit(state,'ขอคืนเงิน',orderId,null,refund,reason,actor,now);
  return refund;
}

export function decideRentalRefund(state,refundId,approved,note,actor,now) {
  if (!canApproveFinance(actor)) fail('เฉพาะผู้มีสิทธิ์อนุมัติคืนเงิน');
  const refund=state.rental.refunds.find(ref=>ref.id===refundId);
  if (!refund||refund.status!=='pending') fail('รายการคืนเงินนี้พิจารณาไปแล้ว');
  const reason=approved?text(note):required(note,'เหตุผลปฏิเสธ');
  Object.assign(refund,{status:approved?'approved':'rejected',decisionBy:actor,decisionAt:now,decisionNote:reason});
  if (!approved&&!refund.itemId) orderFor(state,refund.orderId).cancellation=null;
  audit(state,approved?'อนุมัติคืนเงิน':'ปฏิเสธคืนเงิน',refund.id,'pending',refund.status,reason,actor,now);
}

export function completeRentalRefund(state,refundId,actor,now) {
  requireOperator(actor);
  const day=requireOpenBusinessDay(state,now);
  const refund=state.rental.refunds.find(ref=>ref.id===refundId);
  if (!refund||refund.status!=='approved'||(refund.actor!==actor&&!canApproveFinance(actor))) fail('ยังไม่ได้อนุมัติคืนเงินหรือคืนเงินแล้ว');
  const order=orderFor(state,refund.orderId);
  const item=refund.itemId?itemFor(order,refund.itemId):null;
  if (item) {
    if (item.balance.refundDue!==refund.amount) fail('ยอดคืนเปลี่ยนไปแล้ว');
    item.balance.refundDue=0;
  } else {
    if (order.handoverAt||order.paid!==refund.amount) fail('ยอดยกเลิกเปลี่ยนไปแล้ว');
    order.state='cancelled';
    order.endedAt=now;
  }
  state.rental.cashJournal.push({id:refund.id,ref:order.id,kind:'rentalRefund',category:journalLabels.rentalRefund,
    date:day.date,businessDayId:day.id,at:now,actor,account:refund.account,amount:-refund.amount,note:refund.reason});
  Object.assign(refund,{status:'paid',paidAt:now,paidBy:actor});
  if (!day.participants.includes(actor)) day.participants.push(actor);
  audit(state,'จ่ายคืนเงินจริง',refund.id,'approved',refund.status,refund.reason,actor,now);
}

export function completeDepositRefundNow(state,orderId,itemId,input,actor,now) {
  requireOperator(actor);
  const day=requireOpenBusinessDay(state,now);
  const order=orderFor(state,orderId);
  const item=itemFor(order,itemId);
  const amountDue=item.balance?.refundDue||0;
  if (!amountDue) fail('รายการนี้ไม่มียอดมัดจำที่ต้องคืน');
  if (!['cash-a','bank-a'].includes(input.account)) fail('เลือกบัญชีที่ใช้คืนเงิน');
  const reason=text(input.reason)||'คืนมัดจำหลังรับคืนเกม';
  const refund={id:id('RF'),orderId,itemId,amount:amountDue,account:input.account,reason,
    actor,at:now,status:'paid',decisionBy:actor,decisionAt:now,decisionNote:'คืนมัดจำทันที',paidAt:now,paidBy:actor};
  state.rental.refunds.push(refund);
  item.refundRequest=refund.id;
  item.balance.refundDue=0;
  state.rental.cashJournal.push({id:refund.id,ref:order.id,kind:'rentalRefund',category:journalLabels.rentalRefund,
    date:day.date,businessDayId:day.id,at:now,actor,account:refund.account,amount:-amountDue,note:reason});
  if (!day.participants.includes(actor)) day.participants.push(actor);
  audit(state,'คืนมัดจำทันที',orderId,null,refund,reason,actor,now);
  return refund;
}

export function cancelRentalOrder(state,orderId,input,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  if (order.handoverAt||order.state!=='open'||order.paid) fail('รายการที่ชำระแล้วต้องใช้ขั้นตอนขอคืนเงิน');
  const reason=required(input.reason,'เหตุผลที่ยกเลิก');
  if (input.noShow && (!order.reserved||now<order.start)) fail('ลงว่าไม่มารับได้หลังถึงเวลารับเกมเท่านั้น');
  order.state=input.noShow?'noShow':'cancelled';
  order.endedAt=now;
  audit(state,input.noShow?'บันทึกไม่มารับ':'ยกเลิกรายการ',orderId,null,order.state,reason,actor,now);
}

export function reportRentalNoShow(state,orderId,reason,actor,now) {
  requireOperator(actor);
  const order=orderFor(state,orderId);
  if (order.handoverAt||order.state!=='open'||!order.reserved||order.noShowAt||now<order.start) {
    fail('บันทึกไม่มารับได้เมื่อถึงเวลาและยังไม่ได้ส่งมอบ');
  }
  const note=required(reason,'เหตุผลที่บันทึกไม่มารับ');
  order.noShowAt=now;
  audit(state,'ลูกค้าไม่มารับ · รอพิจารณา',orderId,null,now,note,actor,now);
}

export function saveRentalSettings(state,input,actor,now) {
  requireSettings(actor);
  if (input.recognition!==state.rental.settings.rentRecognition && actor!=='owner') fail('เฉพาะ Owner ที่ยืนยันนโยบายรับรู้รายได้');
  if (!['pending','handover','return'].includes(input.recognition)||!['manual','ceil','floor'].includes(input.lateRule)) fail('เลือกนโยบายที่รองรับ');
  const next={rentRecognition:input.recognition,lateRule:input.lateRule,graceMinutes:integer(input.grace,'เวลาผ่อนผัน',0,1440),terms:text(input.terms)};
  audit(state,'กำหนดนโยบายเช่า','settings',state.rental.settings,next,required(input.reason,'เหตุผลการตั้งค่า'),actor,now);
  state.rental.settings=next;
}

export function recognizePendingRental(state,orderId,reason,actor,now) {
  if (actor!=='owner') fail('เฉพาะ Owner ที่รับรองรายการรอรับรู้รายได้');
  const order=orderFor(state,orderId);
  const policy=state.rental.settings.rentRecognition;
  if (!order.handoverAt||order.policy!=='pending'||policy==='pending') fail('ยืนยันนโยบายรับรู้รายได้ก่อนดำเนินการ');
  const note=required(reason,'เหตุผลที่รับรองรายได้');
  if (policy==='return'&&!order.items.some(item=>item.returnedAt)) fail('รอรับเกมคืนก่อนรับรู้รายได้ตามนโยบาย');
  for (const item of order.items) {
    if (policy==='return'&&!item.returnedAt) continue;
    earn(state,item.id,'rentalFee',item.fee-item.discount,dateAt(now),actor,now);
    for (const extension of item.extensions) earn(state,extension.id,'rentalExtension',extension.total,dateAt(now),actor,now);
  }
  order.policy=policy;
  audit(state,'รับรองรายได้ค่าเช่าที่รอรับรู้',order.id,'pending',policy,note,actor,now);
}

export function saveRentalPromotion(state,input,actor,now) {
  requireSettings(actor);
  const from=dateAt(rentalDateTime(text(input.from)+'T00:00'));
  const to=dateAt(rentalDateTime(text(input.to)+'T00:00'));
  const name=required(input.name,'ชื่อโปรโมชั่น');
  const games=text(input.games).split(/[\s,]+/).filter(Boolean).map(code=>code.toUpperCase());
  if (games.some(code=>!rentalMaster(state,code))) fail('ไม่พบรหัสเกมที่เข้าร่วม');
  if (from>to||!['fixed','percent','price'].includes(input.kind)) fail('ช่วงเวลาหรือประเภทส่วนลดไม่ถูกต้อง');
  const value=input.kind==='percent'?integer(input.value,'เปอร์เซ็นต์ส่วนลด',1,100):amount(input.value);
  const before=input.id?state.rental.promotions.find(promo=>promo.id===input.id):null;
  const next={id:before?.id??id('PR'),name,games,from,to,kind:input.kind,value,days:integer(input.days,'วันเช่าขั้นต่ำ',1,365),active:input.active===true};
  audit(state,'ตั้งโปรโมชั่น',next.id,before,next,required(input.reason,'เหตุผลการตั้งโปรโมชั่น'),actor,now);
  if (before) Object.assign(before,next);
  else state.rental.promotions.push(next);
}

export function rentalHistory(state,filters,actor) {
  requireOperator(actor);
  const query=text(filters.query).toLowerCase();
  return state.rental.orders.filter(order=>{
    const status=rentalStatus(order);
    const day=dateAt(order.start);
    const related=[order.id,order.rentalId,order.customer.id,order.customer.name,order.customer.phone,
      ...order.items.flatMap(item=>[item.name,item.copyId,item.barcode,item.gameId])];
    return (!filters.from||day>=filters.from)&&(!filters.to||day<=filters.to)&&
      (!filters.status||filters.status===status)&&(!query||related.some(value=>value?.toLowerCase().includes(query)));
  }).slice().reverse();
}

export function rentalMetrics(state,now) {
  const today=dateAt(now);
  const out=state.rental.orders.flatMap(order=>order.items.filter(item=>item.status==='out').map(item=>({order,item})));
  const activeReservations=state.rental.orders.filter(order=>order.reserved&&!order.handoverAt&&order.state==='open');
  return {
    available:state.rental.copies.filter(copy=>copy.status==='available'&&state.rental.configs[copy.gameId]?.enabled).length,
    rented:out.length,reservations:activeReservations.length,dueToday:out.filter(({item})=>item.due>=now&&dateAt(item.due)===today).length,
    overdue:out.filter(({item})=>item.due<now).length,inspection:state.rental.copies.filter(copy=>copy.status==='inspection').length,
    damaged:state.rental.copies.filter(copy=>['lost','maintenance','unavailable'].includes(copy.status)).length,
    due:out.sort((a,b)=>a.item.due-b.item.due),
    pickups:activeReservations.filter(order=>dateAt(order.start)<=today).sort((a,b)=>a.start-b.start)
  };
}

export function rentalReports(state,actor,now) {
  if (!canViewFinance(actor)) fail('บัญชีนี้ไม่มีสิทธิ์ดูรายงานการเงิน');
  const metrics=rentalMetrics(state,now);
  let deposits=0,advances=0,outstanding=0,deferredRent=0;
  const byGame=new Map();
  for (const order of state.rental.orders) {
    if (order.state!=='open') continue;
    if (!order.handoverAt) {
      advances+=order.paid;
      continue;
    }
    for (const item of order.items) {
      if (item.status==='out') deposits+=item.deposit;
      else if (item.balance) {
        deposits+=item.balance.refundDue;
        outstanding+=item.balance.extraDue;
      }
      const refs=[item.id,...item.extensions.map(extension=>extension.id)];
      const collected=item.fee-item.discount+sum(item.extensions.map(extension=>extension.total));
      const recognized=sum(state.rental.earnings.filter(row=>refs.includes(row.ref)&&['rentalFee','rentalExtension'].includes(row.kind)).map(row=>row.amount));
      deferredRent+=collected-recognized;
      const entry=byGame.get(item.gameId)||{gameId:item.gameId,name:item.name,rentals:0,revenue:0,lateReturns:0,lost:0};
      entry.rentals++;
      entry.revenue+=recognized;
      if (item.returnInspection?.elapsed) entry.lateReturns++;
      if (item.status==='lost') entry.lost++;
      byGame.set(item.gameId,entry);
    }
  }
  return {deposits,advances,outstanding,deferredRent,byGame:[...byGame.values()],
    utilization:state.rental.copies.length?metrics.rented/state.rental.copies.length:0};
}
