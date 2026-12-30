import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initializeRental, rentalCatalog, rentalMaster, findRentalCopy, configureRentalGame, saveRentalCopy, createRentalOrder, quoteRental,
  saveRentalPromotion, saveRentalSettings, rentalConflict, changeReservedCopy, rentalPaymentQuote, recordRentalPayment,
  inspectBeforeRental, handoverRental, rentalStatus, proposeRentalExtension, rentalLateQuote, rentalReturnQuote, returnRentalItems,
  requestRentalRefund, decideRentalRefund, completeRentalRefund, rentalMetrics, rentalReports, cancelRentalOrder, recognizePendingRental,
  importRentalCatalog, reportRentalNoShow, syncRentalGuide
} from '../src/domain/rental.mjs';
import { initializeCashClosing, countOpening, confirmOpening, startClosing, countClosing, finishClosing } from '../src/domain/cash-closing.mjs';
import { initializeFinance, financeBalances, financeSummary } from '../src/domain/finance.mjs';

const today='2026-12-30';
const at=(time,date=today)=>Date.parse(date+'T'+time+'+07:00');
const now=at('10:00:00');
const cash=(a,b=0)=>({'cash-a':a,'cash-b':b});
const bank=(a,b=0)=>({'bank-a':a,'bank-b':b});
const defaultConfig={rate:100,deposit:150,late:25,lost:600,damage:'การ์ด=30',enabled:true,reason:'ตั้งเพื่อทดสอบ'};
const make=()=>initializeRental(initializeCashClosing(initializeFinance({salesHistory:[],products:[],members:[
  {memberId:'M001',name:'สมาชิกเดิม',phone:'0812345678'}
],stockReceivings:[],stockMovements:[],sessions:{},heldBills:[]})));
function open(state,time=now) {
  const id=countOpening(state,{cash:cash(0)},'owner',time);
  confirmOpening(state,id,{},'owner',time);
  return id;
}
function copies(state,settings={}) {
  configureRentalGame(state,'BG001',{...defaultConfig,...settings},'staff',now);
  return [saveRentalCopy(state,{gameId:'BG001',status:'available'},'staff',now),
    saveRentalCopy(state,{gameId:'BG001',status:'available',barcode:'00012004'},'staff',now)];
}
function input(ids,options={}) {
  return {customer:{name:'ผู้เช่าทดสอบ',phone:'0823456789'},start:now,days:1,items:ids.map(copyId=>({copyId})),...options};
}
function inspect(state,order,atTime=now,existing='') {
  for (const item of order.items) inspectBeforeRental(state,order.id,item.id,{condition:'ปกติ',complete:true,ready:true,existing},'staff',atTime);
}
function pay(state,order,paymentId,settings={}) {
  const {actor='staff',confirmation,now:time=now,...more}=settings;
  const request={orderId:order.id,kind:'order',...more};
  const quote=rentalPaymentQuote(state,request,time);
  return recordRentalPayment(state,request,paymentId,quote.total,
    confirmation??(quote.total?{method:'cash',cashReceived:quote.total/100}:{method:'none'}),actor,time);
}
function returned(item, overrides={}) {
  return {id:item.id,at:at('17:00:00'),condition:'available',box:'ปกติ',complete:true,...overrides};
}
const daily=state=>financeSummary(state,{from:today,to:today},'owner').kpi;
const ledger=(state,key)=>financeBalances(state,today,'owner').find(row=>row.id===key).amount;

test('Guide IDs and multiple copies remain stable, staff can audit rates, and zero deposit is explicit',()=>{
  const state=make();
  assert.equal(rentalCatalog(state).length,236);
  assert.equal(rentalMaster(state,'BG001').name,'28 DAYS');
  assert.ok(rentalCatalog(state).some(game=>game.id==='BG215'));
  assert.ok(!rentalCatalog(state).some(game=>game.id==='BG024'));
  const [first,second]=copies(state,{deposit:0});
  assert.notEqual(first.id,second.id);
  assert.equal(findRentalCopy(state,'00012004'),second);
  assert.throws(()=>saveRentalCopy(state,{gameId:'BG001',barcode:second.barcode},'staff',now),/บาร์โค้ดซ้ำ/);
  assert.throws(()=>configureRentalGame(state,'BG002',{...defaultConfig,rate:''},'staff',now),/ตั้งราคา/);
  assert.throws(()=>importRentalCatalog(state,[{id:'BG201',name:'Test'}],'staff',now),/ไม่มีสิทธิ์/);
  configureRentalGame(state,'BG001',{...defaultConfig,rate:115,deposit:0,damage:undefined,components:'การ์ด 40 ใบ\nลูกเต๋า 2 ลูก'},'staff',now);
  const last=state.rental.audit.at(-1);
  assert.equal(last.before.rate,10000);
  assert.equal(last.after.rate,11500);
  assert.equal(last.actor,'staff');
  assert.equal(last.after.deposit,0);
  assert.equal(last.after.components,'การ์ด 40 ใบ\nลูกเต๋า 2 ลูก');
  assert.deepEqual(last.after.damage,{'การ์ด':3000});
});

test('Guide sync updates the listed games while keeping box settings and lookup for hidden games',()=>{
  const state=make();
  const [first]=copies(state);
  const updates=[{id:'BG001',name:'28 DAYS',listed:false},{id:'BG250',name:'เกมใหม่',listed:true}];
  assert.throws(()=>syncRentalGuide(state,updates,'staff',now),/ไม่มีสิทธิ์/);
  assert.equal(syncRentalGuide(state,updates,'owner',now),1);
  assert.ok(!rentalCatalog(state).some(game=>game.id==='BG001'));
  assert.ok(rentalCatalog(state).some(game=>game.id==='BG250'));
  assert.equal(rentalMaster(state,'BG001').name,'28 DAYS');
  assert.equal(findRentalCopy(state,first.barcode),first);
  assert.equal(state.rental.configs.BG001.rate,10000);
});

test('price, member data, individual return dates and promotion are snapshotted',()=>{
  const state=make();
  const [first,second]=copies(state);
  saveRentalPromotion(state,{name:'ทดลอง',games:'BG001',days:1,from:today,to:today,kind:'percent',value:20,active:true,reason:'ทดลอง'},'owner',now);
  const order=createRentalOrder(state,input([first.id,second.id],{customer:{memberId:'M001'},
    promotionId:state.rental.promotions[0].id,durationNote:'รับคืนกล่องที่สองเร็วกว่าระยะเวลาเช่า',
    items:[{copyId:first.id,days:3},{copyId:second.id,days:1,due:at('18:00:00')}] }), 'staff',now);
  assert.deepEqual([order.fee,order.discount,order.deposit,order.total],[40000,8000,30000,62000]);
  assert.equal(order.items[1].due,at('18:00:00'));
  assert.equal(order.customer.name,'สมาชิกเดิม');
  assert.equal(state.rental.customers.length,0);
  configureRentalGame(state,'BG001',{...defaultConfig,rate:999},'staff',now);
  assert.equal(order.items[0].rate,10000);
  assert.throws(()=>quoteRental(state,input([first.id],{due:at('09:00:00')}),now),/กำหนดคืน/);
});

test('a reservation can take partial advance, blocks overlaps, swaps a copy and converts with a single remaining balance',()=>{
  const state=make();
  open(state);
  const [first,second]=copies(state);
  const starts=at('18:00:00');
  const order=createRentalOrder(state,input([first.id],{reserved:true,start:starts}), 'staff',now);
  assert.equal(rentalConflict(state,first.id,starts,starts+1000),order);
  assert.throws(()=>createRentalOrder(state,input([first.id],{reserved:true,start:starts+1000}),'staff',now),/ทับ/);
  assert.doesNotThrow(()=>quoteRental(state,input([first.id],{due:starts,durationNote:'คืนก่อนรอบจอง'}),now));
  pay(state,order,'ADV-1',{amount:5000,confirmation:{method:'transfer'}});
  assert.equal(state.rental.cashJournal[0].kind,'rentalAdvance');
  assert.equal(daily(state).recognized,0);
  assert.throws(()=>handoverRental(state,order.id,'staff',now),/ช่วงรับเกม/);
  changeReservedCopy(state,order.id,order.items[0].id,second.id,'เปลี่ยนตามที่ลูกค้ายืนยัน','staff',now);
  assert.equal(rentalConflict(state,first.id,starts,starts+1000),undefined);
  assert.throws(()=>cancelRentalOrder(state,order.id,{reason:'ยกเลิก'},'staff',now),/ขอคืนเงิน/);
  inspect(state,order,starts);
  assert.throws(()=>handoverRental(state,order.id,'staff',starts),/ยังชำระเงินไม่ครบ/);
  pay(state,order,'PICKUP',{forPickup:true,now:starts,confirmation:{method:'mixed',cashPart:75,transferPart:125}});
  assert.equal(order.paid,25000);
  handoverRental(state,order.id,'staff',starts+1);
  assert.equal(rentalStatus(order),'active');
  assert.match(order.rentalId,/^RT/);
  assert.equal(order.reservationId,order.id);
  assert.equal(second.status,'rented');
  assert.deepEqual([ledger(state,'cash-a'),ledger(state,'bank-a'),daily(state).recognized],[7500,17500,0]);
});

test('handover blocks closed cash Day, incomplete inspection and duplicate payments without touching product stock',()=>{
  const state=make();
  const [first]=copies(state);
  const order=createRentalOrder(state,input([first.id]),'staff',now);
  assert.throws(()=>recordRentalPayment(state,{orderId:order.id,kind:'order'},'PAY',25000,{method:'cash',cashReceived:250},'staff',now),/เปิดยอด/);
  open(state);
  assert.throws(()=>pay(state,order,'PAY',{forPickup:true}),/ตรวจสภาพ/);
  inspect(state,order);
  const requested={orderId:order.id,kind:'order',forPickup:true};
  pay(state,order,'PAY',{forPickup:true});
  assert.throws(()=>recordRentalPayment(state,requested,'PAY',25000,{method:'cash',cashReceived:250},'staff',now),/บันทึกรายการรับเงินนี้แล้ว/);
  handoverRental(state,order.id,'staff',now);
  assert.throws(()=>handoverRental(state,order.id,'staff',now),/ส่งมอบไม่ได้/);
  assert.equal(state.salesHistory.length,0);
  assert.deepEqual(state.stockMovements,[]);
  assert.equal(rentalReports(state,'owner',now).deferredRent,10000);
  assert.throws(()=>rentalReports(state,'staff',now),/ไม่มีสิทธิ์/);
  saveRentalSettings(state,{recognition:'handover',lateRule:'manual',grace:0,reason:'ยืนยันตัวอย่าง'},'owner',now);
  recognizePendingRental(state,order.id,'รับรองรายการทดสอบ','owner',now);
  assert.equal(daily(state).recognized,10000);
  assert.equal(rentalReports(state,'owner',now).deposits,15000);
  assert.equal(daily(state).received,25000);
});

test('extension requires payment, rejects reservation conflicts, and preserves elapsed lateness',()=>{
  const state=make();
  open(state);
  const [copy]=copies(state);
  const order=createRentalOrder(state,input([copy.id],{due:at('12:00:00'),durationNote:'ทดลองเช่าระยะสั้น'}),'staff',now);
  inspect(state,order); pay(state,order,'START'); handoverRental(state,order.id,'staff',now);
  createRentalOrder(state,input([copy.id],{reserved:true,start:at('19:00:00')}),'staff',now);
  const item=order.items[0];
  assert.throws(()=>proposeRentalExtension(state,order.id,item.id,{days:1,due:at('21:00:00'),note:'ทดลอง'},'staff',at('13:00:00')),/ทับ/);
  const extension=proposeRentalExtension(state,order.id,item.id,{days:1,due:at('15:00:00'),note:'ทดลอง'},'staff',at('13:00:00'));
  assert.equal(item.due,at('12:00:00'));
  pay(state,order,'EXT',{kind:'extension',itemId:item.id,extensionId:extension.id,now:at('13:10:00')});
  assert.equal(item.due,at('15:00:00'));
  assert.equal(rentalLateQuote(state,item,at('14:00:00')).elapsed,70*60000);
  assert.equal(rentalLateQuote(state,item,at('14:00:00')).days,null);
});

test('partial returns apply deposit once, preserve old condition, and refund only after approval and actual payout',()=>{
  const state=make();
  open(state);
  const [first,second]=copies(state);
  saveRentalSettings(state,{recognition:'handover',lateRule:'manual',grace:0,reason:'ยืนยันตัวอย่าง'},'owner',now);
  const order=createRentalOrder(state,input([first.id,second.id]),'staff',now);
  inspect(state,order,now,'ตำหนิฝา');
  pay(state,order,'BEGIN'); handoverRental(state,order.id,'staff',now);
  const item=order.items[0];
  const returnAt=at('17:00:00');
  const damage={name:'การ์ด',qty:2,reason:'หาไม่พบ'};
  assert.throws(()=>rentalReturnQuote(state,order.id,item.id,returned(item,{damage:[{...damage,name:'ตำหนิฝา'}]}),returnAt),/ตำหนิ/);
  returnRentalItems(state,order.id,[returned(item,{condition:'maintenance',complete:false,damage:[damage]})],'staff',returnAt);
  assert.equal(rentalStatus(order),'partial');
  assert.equal(first.status,'maintenance');
  assert.equal(item.balance.refundDue,9000);
  assert.equal(daily(state).received,50000);
  assert.equal(daily(state).recognized,26000);
  assert.throws(()=>returnRentalItems(state,order.id,[returned(item)],'staff',returnAt),/รับคืนหรือแจ้ง/);
  const refund=requestRentalRefund(state,order.id,item.id,{account:'bank-a',reason:'คืนส่วนที่เหลือ'},'staff',returnAt);
  assert.throws(()=>completeRentalRefund(state,refund.id,'staff',returnAt),/ยังไม่ได้อนุมัติ/);
  assert.throws(()=>decideRentalRefund(state,refund.id,true,'','staff',returnAt),/เฉพาะ/);
  decideRentalRefund(state,refund.id,true,'','manager',returnAt);
  completeRentalRefund(state,refund.id,'staff',returnAt);
  assert.throws(()=>completeRentalRefund(state,refund.id,'staff',returnAt),/คืนเงินแล้ว/);
  assert.equal(daily(state).paid,9000);
  assert.equal(daily(state).operating,0);
  assert.equal(second.status,'rented');
});

test('lost case records an actual receivable and only additional cash at settlement; daily closing accepts checked-out games',()=>{
  const state=make();
  const dayId=open(state);
  const [first,second]=copies(state,{deposit:50});
  const order=createRentalOrder(state,input([first.id,second.id]),'staff',now);
  inspect(state,order); pay(state,order,'START'); handoverRental(state,order.id,'staff',now);
  const item=order.items[0];
  const time=at('17:00:00');
  returnRentalItems(state,order.id,[returned(item,{lostAmount:600,note:'ลูกค้าแจ้งสูญหาย'})],'staff',time,{lost:true});
  assert.equal(first.status,'lost');
  assert.equal(rentalReports(state,'owner',time).outstanding,55000);
  assert.equal(daily(state).received,30000);
  assert.throws(()=>createRentalOrder(state,input([first.id]),'staff',now),/ไม่พร้อม/);
  pay(state,order,'EXTRA',{kind:'extra',itemId:item.id,now:time,confirmation:{method:'transfer'}});
  assert.equal(daily(state).recognized,60000);
  assert.equal(daily(state).received,85000);
  startClosing(state,dayId,[],'owner',at('23:00:00'));
  const count=countClosing(state,dayId,{cash:cash(300),bank:bank(550)},'owner',at('23:01:00'));
  finishClosing(state,dayId,{attempt:count,cashReasons:{},bankReasons:{},handling:{}},[],'owner',at('23:02:00'));
  assert.throws(()=>recordRentalPayment(state,{orderId:order.id,kind:'order'},'AFTER',0,{method:'none'},'staff',at('23:03:00')),/เปิดยอด/);
  assert.equal(second.status,'rented');
  assert.equal(rentalMetrics(state,time).rented,1);
});

test('bank verification includes actual rental inflows and refunds as separately counted directions',()=>{
  const state=make();
  const day=open(state);
  const [copy]=copies(state);
  const order=createRentalOrder(state,input([copy.id]),'staff',now);
  inspect(state,order);
  pay(state,order,'BANK-RENT',{confirmation:{method:'transfer'}});
  handoverRental(state,order.id,'staff',now);
  const after=at('17:00:00');
  const item=order.items[0];
  returnRentalItems(state,order.id,[returned(item)],'staff',after);
  const refund=requestRentalRefund(state,order.id,item.id,{account:'bank-a',reason:'ทดสอบโอนคืน'},'staff',after);
  decideRentalRefund(state,refund.id,true,'','manager',after);
  completeRentalRefund(state,refund.id,'staff',after);
  startClosing(state,day,[],'owner',at('18:00:00'));
  const counted=countClosing(state,day,{cash:cash(0),bank:bank(250),bankOut:bank(149)},'owner',at('18:01:00'));
  const plan={attempt:counted,cashReasons:{},bankReasons:{},handling:{}};
  assert.throws(()=>finishClosing(state,day,plan,[],'owner',at('18:02:00')),/ระบุเหตุผล/);
  finishClosing(state,day,{...plan,bankOutReasons:{'bank-a':'จะตรวจสอบเพิ่ม'}},[],'owner',at('18:03:00'));
  assert.equal(ledger(state,'bank-a'),10000);
  assert.equal(daily(state).recognized,0);
  assert.equal(daily(state).paid,15000);
});

test('paid no-show keeps reservation advance and records a deliberate, separately approved refund',()=>{
  const state=make();
  open(state);
  const [copy]=copies(state);
  const start=at('13:00:00');
  const order=createRentalOrder(state,input([copy.id],{reserved:true,start}),'staff',now);
  pay(state,order,'ADVANCE',{amount:3000});
  assert.throws(()=>reportRentalNoShow(state,order.id,'ยังไม่มา','staff',now),/ถึงเวลา/);
  reportRentalNoShow(state,order.id,'ยังไม่มารับตามเวลานัด','staff',start);
  assert.equal(rentalStatus(order),'noShowReview');
  assert.equal(rentalReports(state,'owner',start).advances,3000);
  const refund=requestRentalRefund(state,order.id,null,{account:'cash-a',reason:'ลูกค้ายืนยันขอยกเลิก'},'staff',start);
  assert.equal(rentalStatus(order),'cancelPending');
  decideRentalRefund(state,refund.id,true,'','manager',start);
  completeRentalRefund(state,refund.id,'staff',start);
  assert.equal(rentalStatus(order),'cancelled');
  assert.equal(rentalReports(state,'owner',start).advances,0);
  assert.equal(ledger(state,'cash-a'),0);
  assert.equal(daily(state).recognized,0);
});
