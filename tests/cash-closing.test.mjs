import assert from 'node:assert/strict';
import test from 'node:test';
import {
  initializeCashClosing, activeBusinessDay, requireOpenBusinessDay, businessDayStatus, countOpening, confirmOpening, startClosing,
  closingBlockers, countClosing, cancelClosing, finishClosing, closingPlan, closingHistory, lineClosingSummary, closingReminder,
  setClosingReminder, verifyDeposit, requestClosingCorrection, decideClosingCorrection
} from '../src/domain/cash-closing.mjs';
import { initializeFinance, financeBalances, financeSummary, recordOpening, recordTransfer, recordIncome, requestExpense, decideFinance } from '../src/domain/finance.mjs';

const date='2026-12-29';
const now=Date.parse('2026-12-29T10:00:00+07:00');
const afterMidnight=Date.parse('2026-12-30T05:15:00+07:00');
const pokerLate=Date.parse('2026-12-30T03:30:00+07:00');
const nextOpening=Date.parse('2026-12-30T08:00:00+07:00');
const cash=(a,b)=>({'cash-a':a,'cash-b':b});
const bank=(a,b)=>({'bank-a':a,'bank-b':b});
const empty=()=>initializeCashClosing(initializeFinance({salesHistory:[],stockReceivings:[],stockMovements:[],sessions:{},heldBills:[]}));
function open(state,a='500.00',b='200.00',actor='staff') {
  const day=countOpening(state,{cash:cash(a,b)},actor,now);
  confirmOpening(state,day,{},actor,now);
  return activeBusinessDay(state);
}
function count(state,day,a,b,transferA='0',transferB='0',overrides={}) {
  return countClosing(state,day.id,{cash:cash(a,b),bank:bank(transferA,transferB),previous:day.work.latest,...overrides},'staff',now+300);
}
function closeInput(attempt,overrides={}) {
  return {attempt,cashReasons:{},bankReasons:{},handling:{},...overrides};
}
const balance=(state,account,day=date)=>financeBalances(state,day,'owner').find(row=>row.id===account).amount;
const sales=(state,day,method,account,total,parts={})=>state.salesHistory.push({
  id:'POS-'+state.salesHistory.length,at:now+200,method,account,total,items:[],businessDayId:day.id,businessDate:day.date,...parts
});

test('strict opening locks selling, accepts zero, rejects double open and preserves the old round across midnight',()=>{
  const state=empty();
  assert.throws(()=>requireOpenBusinessDay(state,now),/ยังไม่ได้เปิดยอด/);
  assert.throws(()=>countOpening(state,{cash:cash(0,0)},'staff',Date.parse('2026-12-29T07:59:59+07:00')),/08:00 ถึง 24:00/);
  assert.throws(()=>countOpening(state,{cash:cash(-1,0)},'staff',now),/จำนวนเงิน/);
  const openingTime=Date.parse('2026-12-29T08:00:00+07:00');
  const id=countOpening(state,{cash:cash(0,'0.00')},'staff',openingTime);
  assert.equal(activeBusinessDay(state).opening.expected['cash-a'],null);
  assert.throws(()=>countOpening(state,{cash:cash(0,0)},'owner',now),/ค้าง/);
  confirmOpening(state,id,{},'staff',openingTime);
  const refreshed=initializeCashClosing(JSON.parse(JSON.stringify(state)));
  assert.equal(requireOpenBusinessDay(refreshed,now).id,id);
  assert.equal(requireOpenBusinessDay(refreshed,pokerLate).date,date);
  assert.equal(businessDayStatus(refreshed,pokerLate).overdue,false);
  assert.equal(businessDayStatus(refreshed,afterMidnight).overdue,true);
  assert.throws(()=>requireOpenBusinessDay(refreshed,afterMidnight),/รอบวันก่อน/);
  assert.equal(requireOpenBusinessDay(refreshed,afterMidnight,{settle:true}).date,date);
});

test('opening comparison uses Finance opening balances and books an auditable delta rather than doubling cash',()=>{
  const state=empty();
  for (const [account,amount] of [['cash-a',500],['cash-b',200]]) {
    recordOpening(state,{account,amount,date,note:'ยอดฐาน'},'owner',now);
  }
  const id=countOpening(state,{cash:cash(490,210)},'staff',now);
  const day=activeBusinessDay(state);
  assert.deepEqual(day.opening.delta,cash(-1000,1000));
  assert.throws(()=>confirmOpening(state,id,{'cash-a':'ทดสอบ'},'staff',now),/กล่องเงินสดขนม/);
  confirmOpening(state,id,cash('ขาดก่อนเปิด','เกินก่อนเปิด'),'staff',now);
  assert.deepEqual([balance(state,'cash-a'),balance(state,'cash-b')],[49000,21000]);
  const {kpi}=financeSummary(state,{from:date,to:date},'owner');
  assert.deepEqual([kpi.received,kpi.paid,kpi.recognized],[0,0,0]);
  startClosing(state,id,[],'staff',now+250);
  const attempt=count(state,day,490,210);
  assert.deepEqual(day.attempts[0].cashDelta,cash(0,0));
  finishClosing(state,id,closeInput(attempt),[],'staff',now+400);
});

test('closing freezes cash and transfer sales separately, includes other cash movements and blocks unfinished work',()=>{
  const state=empty(), day=open(state);
  sales(state,day,'cash','boardgame',100);
  sales(state,day,'mixed','food',40,{cashPart:15,transferPart:25});
  sales(state,day,'transfer','boardgame',20);
  sales(state,day,'cash','food',50,{category:'Membership / Save Pass'});
  recordTransfer(state,{from:'cash-a',to:'bank-a',amount:20,date},'owner',now+150);
  recordIncome(state,{account:'cash-b',amount:5,date,category:'other-income',note:'เงินเข้า'},'staff',now+180);
  requestExpense(state,{account:'cash-b',amount:10,date,category:'rent',note:'จ่ายแล้ว',alreadyPaid:true},'staff',now+190);
  state.sessions={1:{tag:1,table:'T01'}};
  state.heldBills=[{name:'บิลที่พัก'}];
  state.finance.payables.push({id:'AP-x', actor:'staff', date, dueDate:date, amount:1000});
  const blockers=closingBlockers(state,[{cart:true,payment:true}]);
  assert.deepEqual([blockers.sessions.length,blockers.held.length,blockers.carts,blockers.payments],[1,1,1,1]);
  assert.throws(()=>startClosing(state,day.id,[],'staff',now+250),/รายการขายค้าง/);
  state.sessions={}; state.heldBills=[];
  assert.throws(()=>startClosing(state,day.id,[{payment:true}],'staff',now+250),/รายการขายค้าง/);
  startClosing(state,day.id,[],'staff',now+250);
  assert.throws(()=>requireOpenBusinessDay(state,now+260),/กำลังปิดยอด/);
  const attempt=count(state,day,580,260,20,25);
  assert.equal(day.attempts[0].expected.cash['cash-a'].expected,58000);
  assert.equal(day.attempts[0].expected.cash['cash-b'].expected,26000);
  assert.deepEqual(day.attempts[0].bankDelta,bank(0,0));
  finishClosing(state,day.id,closeInput(attempt),[],'staff',now+400);
  assert.equal(day.status,'closed');
});

test('recount and cancel preserve earlier attempts and require separate cash and bank variance reasons',()=>{
  const state=empty(), day=open(state);
  startClosing(state,day.id,[],'staff',now+250);
  const stale=count(state,day,497,203,1,2);
  cancelClosing(state,day.id,'กลับไปจัดการบิล','staff',now+350);
  assert.equal(day.attempts.length,1);
  startClosing(state,day.id,[],'staff',now+400);
  assert.throws(()=>count(state,day,490,210,1,2,{previous:stale}),/ตรวจนับใหม่/);
  const chosen=count(state,day,490,210,1,2,{reason:'นับจริงซ้ำ'});
  assert.equal(day.attempts[1].recount,true);
  assert.throws(()=>closingPlan(state,day.id,closeInput(chosen),'staff'),/ระบุเหตุผลผลต่าง/);
  const input=closeInput(chosen,{cashReasons:cash('เงินขาด','เงินเกิน'), bankReasons:bank('เกิน A','เกิน B')});
  finishClosing(state,day.id,input,[],'staff',afterMidnight);
  assert.equal(day.date,date);
  assert.equal(day.closing.closedAt,afterMidnight);
  assert.equal(state.cashClosing.closedDates[0],date);
  assert.throws(()=>finishClosing(state,day.id,input,[],'staff',afterMidnight),/รอบเปิด–ปิดยอดเปลี่ยน/);
  assert.throws(()=>countOpening(state,{cash:cash(0,0)},'staff',now),/เปิดซ้ำ/);
  const result=lineClosingSummary(day,{staff:{name:'Staff A'}});
  assert.match(result,/กล่องเงินสดบอร์ดเกมและการ์ด/);
  assert.match(result,/ผลต่างเงินโอน 2\.00 บาท/);
  assert.match(result,/Staff A/);
});

test('partial cash custody, immediate deposit and pending deposit affect one drawer once',()=>{
  const state=empty(), day=open(state);
  startClosing(state,day.id,[],'staff',now+250);
  const attempt=count(state,day,500,200);
  const input=closeInput(attempt,{handling:cash(
    {deposit:200,bank:'bank-a',confirmed:true,withdraw:25,withdrawType:'cashCustody',withdrawNote:'เก็บในตู้'},
    {deposit:100,bank:'bank-b',confirmed:false}
  )});
  assert.throws(()=>closingPlan(state,day.id,{...input,handling:cash({deposit:700,bank:'bank-a'}, {})},'staff'),/เกินเงินนับจริง/);
  finishClosing(state,day.id,input,[],'staff',now+400);
  assert.deepEqual([balance(state,'cash-a'),balance(state,'cash-b'),balance(state,'bank-a'),balance(state,'bank-b')],[27500,10000,20000,0]);
  verifyDeposit(state,day.id,day.pendingDeposits[0].id,'ใบนำฝาก','staff',afterMidnight);
  assert.equal(balance(state,'bank-b','2026-12-30'),10000);
  assert.throws(()=>verifyDeposit(state,day.id,day.pendingDeposits[0].id,'ใบนำฝาก','staff',afterMidnight),/ยืนยันแล้ว/);
  assert.throws(()=>countOpening(state,{cash:cash(275,100)},'staff',afterMidnight),/08:00 ถึง 24:00/);
  const id=countOpening(state,{cash:cash(275,100)},'staff',nextOpening);
  assert.deepEqual(activeBusinessDay(state).opening.delta,cash(0,0));
  confirmOpening(state,id,{},'staff',nextOpening);
});

test('closing uses the normal approval for expenses, prohibits Staff drawings, and keeps the original snapshot after correction',()=>{
  const state=empty(), day=open(state);
  const expense=requestExpense(state,{account:'cash-a',amount:40,date,category:'rent',note:'จ่ายค่าเช่า'},'staff',now+100);
  startClosing(state,day.id,[],'staff',now+250);
  const attempt=count(state,day,500,200);
  const input=closeInput(attempt,{handling:cash({withdrawType:'expense',expense:expense.id},{})});
  assert.throws(()=>closingPlan(state,day.id,input,'staff'),/อนุมัติแล้ว/);
  assert.throws(()=>closingPlan(state,day.id,{...input,handling:cash({withdraw:20,withdrawType:'drawings'}, {})},'staff'),/Owner/);
  decideFinance(state,expense.id,true,'อนุมัติ','manager',now+350);
  finishClosing(state,day.id,input,[],'staff',now+400);
  assert.equal(balance(state,'cash-a'),46000);
  assert.equal(expense.paidAt,now+400);
  const original=JSON.stringify(day.closing);
  const request=requestClosingCorrection(state,day.id,{account:'cash-a',amount:459,note:'พบยอดจริงภายหลัง'},'staff',afterMidnight);
  assert.throws(()=>decideClosingCorrection(state,request,true,'','staff',afterMidnight),/ไม่มีสิทธิ์/);
  decideClosingCorrection(state,request,true,'เอกสารครบ','manager',afterMidnight);
  assert.equal(JSON.stringify(day.closing),original);
  assert.equal(balance(state,'cash-a','2026-12-30'),45900);
  assert.equal(closingHistory(state,'staff').length,1);
  assert.equal(closingHistory(state,'manager').length,1);
  assert.throws(()=>closingHistory(state,null),/เข้าสู่ระบบ/);
});

test('reminders follow local store time and preserve the Business Date after midnight',()=>{
  const state=empty();
  open(state);
  assert.throws(()=>setClosingReminder(state,15,'staff'),/ไม่มีสิทธิ์/);
  setClosingReminder(state,15,'mee');
  assert.equal(closingReminder(state,Date.parse('2026-12-29T23:44:59+07:00')),'');
  assert.match(closingReminder(state,Date.parse('2026-12-29T23:50:00+07:00')),/10 นาที/);
  assert.match(closingReminder(state,afterMidnight),/2026-12-29/);
});
