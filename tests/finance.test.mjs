import test from 'node:test';
import assert from 'node:assert/strict';
import {
  allocateReceipt, allocateSharedExpense, completeFinancePayment, configureFinance, decideFinance, expectedCash, financeAlerts,
  financeBalances, financeRows, financeSummary, initializeFinance, passRecognition, payableStatus, payPayable,
  receiptAllocationQueue, receivingQueue, reconciliationPreview, recordIncome, recordOpening, recordOwnerMoney,
  recordReplacement, recordTransfer, registerPurchase, requestExpense, requestRefund, reverseTransaction,
  saveFinanceCategory, saveReconciliation, submitFinanceDraft
} from '../src/domain/finance.mjs';
import { initializeInventory, receiveCombinedStock, recordInventorySale } from '../src/domain/inventory.mjs';
import { addMember, completePass, initializeMembership, packageDefinitions, passStatus, reservePass, restorePass, sellPass } from '../src/domain/membership.mjs';

const day = '2026-07-13';
const nextDay = '2026-07-14';
const now = Date.parse(day + 'T12:00:00+07:00');
const later = Date.parse(nextDay + 'T12:00:00+07:00');
const range = { from: day, to: day };
const make = () => initializeFinance(initializeInventory(initializeMembership({
  sessions:{}, salesHistory:[], categories:[{ id:'drink', label:'เครื่องดื่ม', account:'food' }],
  products:[{ id:'water', name:'น้ำดื่ม', category:'drink', price:20, stock:0 }]
})));
const receipt = (id, props) => ({ id, at:now, category:'Checkout', account:'boardgame', total:100, method:'cash', role:'staff', items:[], ...props });
const expense = (props = {}) => ({ date:day, account:'cash-a', category:'rent', amount:'20', note:'ค่าเช่า', ...props });
const receive = (state, id, packageCost = '10') => receiveCombinedStock(state,{
  id, receivedDate:day, source:'Makro', items:[{ productId:'water', quantity:3, packageCost }]
},'staff',now);

test('splits payments in satang by unit, dates them in Bangkok, and leaves historic unknown channels unallocated', () => {
  const state = make();
  const historic = receipt('old',{ method:'quick', total:70 });
  state.salesHistory.push(receipt('cash',{ cashReceived:150, change:50 }),
    receipt('mixed',{ account:'food', method:'mixed', total:18.24, cashPart:3.24, transferPart:15 }),
    receipt('transfer',{ at:Date.parse('2026-07-12T17:10:00Z'), method:'transfer', total:15 }), historic);
  assert.deepEqual(financeBalances(state,day,'owner').map(row=>row.amount),[10000,1500,324,1500]);
  assert.equal(financeSummary(state,range,'owner').kpi.received,20324);
  assert.equal(financeSummary(state,range,'owner').kpi.unallocated,7000);
  assert.deepEqual(receiptAllocationQueue(state,'manager').map(row=>row.id),['old']);
  assert.throws(()=>allocateReceipt(state,'old',{'bank-b':70},'owner',now),/คนละฝั่ง/);
  assert.throws(()=>allocateReceipt(state,'old',{'bank-a':69},'owner',now),/เท่ากับ/);
  allocateReceipt(state,'old',{'cash-a':25,'bank-a':45},'owner',now);
  assert.throws(()=>allocateReceipt(state,'old',{'bank-a':70},'owner',now),/จัดสรรแล้ว/);
  assert.equal(historic.method,'quick');
  assert.equal(financeSummary(state,range,'owner').kpi.unallocated,0);
  assert.equal(financeSummary(state,{...range,unit:'food'},'owner').kpi.received,1824);
});

test('opening changes keep an audit reference and transfer legs leave profit unchanged apart from the fee', () => {
  const state = make();
  const opening = recordOpening(state,{account:'cash-a',date:day,amount:'200',note:'ยอดนับจริง'},'owner',now);
  const change = recordOpening(state,{account:'cash-a',date:day,amount:'250',note:'ตรวจนับใหม่'},'owner',now);
  assert.equal(opening.amount,20000);
  assert.equal(change.ref,opening.id);
  assert.throws(()=>recordTransfer(state,{from:'cash-a',to:'bank-b',amount:80,date:day},'staff',now),/สิทธิ์/);
  configureFinance(state,{staffTransfer:'yes'},'owner',now);
  recordTransfer(state,{from:'cash-a',to:'bank-b',amount:80,fee:2,date:day},'staff',now);
  recordOwnerMoney(state,{kind:'capital',account:'cash-a',date:day,amount:50,note:'เติมทุน'},'owner',now);
  recordOwnerMoney(state,{kind:'drawings',account:'cash-a',date:day,amount:20,note:'ถอนทุน'},'owner',now);
  let summary = financeSummary(state,range,'owner').kpi;
  assert.deepEqual([summary.recognized,summary.operating,summary.flow,summary.profit],[0,200,2800,-200]);
  const closing = expectedCash(state,day,'owner')[0];
  assert.deepEqual([closing.openingCash,closing.transferOut,closing.ownerContributions,closing.ownerWithdrawals,closing.expectedClosing],[25000,8000,5000,2000,19800]);
  assert.throws(()=>expectedCash(state,day,'staff'),/สิทธิ์/);
  const transfer = state.finance.records.find(row=>row.kind==='transfer');
  assert.equal(reverseTransaction(state,transfer.id,{date:day,note:'ยกเลิกการโอน'},'manager',now).length,2);
  assert.throws(()=>reverseTransaction(state,transfer.id,{date:day,note:'ซ้ำ'},'manager',now),/ซ้ำ/);
  assert.equal(financeBalances(state,day,'owner').find(row=>row.id==='bank-b').amount,0);
  assert.equal(financeRows(state,'staff').some(row=>row.kind==='capital'),false);
});

test('an expense needs review separately from payment, including paid in advance and denied items', () => {
  const state = make();
  const draft = requestExpense(state,expense({draft:true}), 'staff',now);
  submitFinanceDraft(state,draft.id,'staff',now);
  assert.equal(draft.approval,'pending');
  assert.throws(()=>completeFinancePayment(state,draft.id,{date:day},'staff',now),/ยังจ่ายไม่ได้/);
  decideFinance(state,draft.id,true,'','manager',now);
  assert.equal(financeSummary(state,range,'owner').kpi.paid,0);
  completeFinancePayment(state,draft.id,{date:nextDay},'staff',later);
  assert.equal(financeSummary(state,range,'owner').kpi.operating,2000);
  assert.equal(financeSummary(state,{from:nextDay,to:nextDay},'owner').kpi.paid,2000);
  const paid = requestExpense(state,expense({amount:22,alreadyPaid:true}), 'staff',now);
  assert.ok(financeAlerts(state,'manager',now).some(item=>item.reference===paid.id&&item.label.includes('ก่อนอนุมัติ')));
  decideFinance(state,paid.id,false,'ขาดใบเสร็จ','owner',now);
  assert.equal(financeSummary(state,range,'owner').kpi.paid,2200);
  configureFinance(state,{threshold:30},'owner',now);
  assert.equal(requestExpense(state,expense(), 'staff',now).approval,'approved');
  assert.equal(requestExpense(state,expense({amount:31}), 'staff',now).approval,'pending');
});

test('shared expenses stay unassigned until explicitly split and backdated closed days require approval', () => {
  const state = make();
  state.cashClosing = {closedDates:[day]};
  assert.throws(()=>recordIncome(state,{date:day,amount:10,account:'cash-a',category:'other-income',note:'รายรับ'},'staff',later),/ย้อนหลัง/);
  const entry = recordIncome(state,{date:day,amount:10,account:'cash-a',category:'other-income',note:'รายรับ',backdate:'ตกหล่น'},'staff',later);
  assert.equal(entry.approval,'pending');
  assert.throws(()=>decideFinance(state,entry.id,true,'','staff',later),/สิทธิ์/);
  decideFinance(state,entry.id,true,'','owner',later);
  const shared = requestExpense(state,expense({date:nextDay,shared:true,alreadyPaid:true}), 'staff',later);
  requestExpense(state,expense({date:nextDay,shared:true,boardgame:8,food:12,alreadyPaid:true}), 'owner',later);
  const today = {from:nextDay,to:nextDay};
  assert.equal(financeSummary(state,today,'owner').kpi.shared,4000);
  assert.equal(financeSummary(state,{...today,unit:'food'},'owner').kpi.operating,1200);
  assert.throws(()=>allocateSharedExpense(state,shared.id,{boardgame:14,food:6,note:'ตามจริง'},'staff',later),/สิทธิ์/);
  allocateSharedExpense(state,shared.id,{boardgame:14,food:6,note:'ตามจริง'},'owner',later);
  assert.equal(financeSummary(state,{...today,unit:'food'},'owner').kpi.operating,1800);
  assert.equal(financeSummary(state,today,'owner').kpi.shared,4000);
});

test('stock receiving creates paid, unpaid and partial purchase records and settlement never reduces stock', () => {
  const state = make();
  for (const status of ['paid','unpaid','partial']) {
    receive(state,status);
    registerPurchase(state,status,{status,unit:'food',account:'bank-b',date:day,paid:'10',dueDate:day},'staff',now);
  }
  assert.equal(state.products[0].stock,9);
  const old = receive(state,'unknown','');
  assert.equal(receivingQueue(state,'owner')[0],old);
  assert.throws(()=>registerPurchase(state,'unknown',{status:'unpaid',unit:'food'},'owner',now),/จำนวนเงิน/);
  const partial = state.finance.payables[2];
  assert.deepEqual(payableStatus(state,partial,day),{paid:1000,outstanding:2000,status:'partial'});
  assert.equal(payableStatus(state,partial,nextDay).status,'overdue');
  assert.throws(()=>payPayable(state,partial.id,{amount:21,account:'bank-b',date:day},'staff',now),/เกิน/);
  payPayable(state,partial.id,{amount:20,account:'bank-b',date:day},'staff',now);
  assert.equal(payableStatus(state,partial,day).status,'paid');
  assert.throws(()=>registerPurchase(state,'paid',{status:'paid'},'staff',now),/บันทึกการเงินแล้ว/);
  const result = financeSummary(state,range,'owner').kpi;
  assert.deepEqual([result.paid,result.cogs,result.payable,state.products[0].stock],[6000,0,3000,12]);
});

test('records the sale cost snapshot, flags missing cost, and returns only approved physical stock', () => {
  const state = make();
  receive(state,'stock');
  const row = receipt('POS-100',{category:'Sales',account:'food',total:40,items:[{id:'water',kind:'product',price:20,qty:2}]});
  recordInventorySale(state,row.items,row,'staff',false);
  state.salesHistory.push(row,receipt('old',{category:'Sales', account:'food', total:20,
    items:[{id:'water',kind:'product',price:20,qty:1,unitCost:0}]}));
  receive(state,'later','30');
  let result = financeSummary(state,range,'owner').kpi;
  assert.deepEqual([result.recognized,result.cogs,result.missingCost],[6000,2000,1]);
  const input = {receiptId:row.id,note:'คืนสินค้าที่รับจริง',date:day,amount:20,account:'cash-b',
    returns:[{movementId:row.items[0].stockMovementId,qty:1}]};
  assert.throws(()=>requestRefund(state,{...input,amount:41},'staff',now),/ยอดคืนเกิน/);
  const request = requestRefund(state,input,'staff',now);
  decideFinance(state,request.id,true,'','manager',now);
  completeFinancePayment(state,request.id,{date:day},'staff',now);
  assert.equal(state.products[0].stock,5);
  result = financeSummary(state,range,'owner').kpi;
  assert.deepEqual([result.recognized,result.cogs,result.paid],[4000,1000,2000]);
});

function sell(state, id, packageId) {
  const member = addMember(state,{name:'สมาชิก '+id,phone:'080000000'+id},'staff',now);
  const bill = receipt('POS-'+id,{total:packageDefinitions[packageId].price,category:'Membership / Save Pass'});
  state.salesHistory.push(bill);
  const pack = sellPass(state,member.memberId,packageId,bill,'staff');
  return {bill,pack,member};
}

test('Save Pass stays deferred before Owner sign-off, recognizes completed visits, and restores previous recognition', () => {
  const state = make();
  const {bill,pack,member} = sell(state,1,'B');
  const session = {sessionId:'first',tag:1,startedAt:now};
  reservePass(state,session,{memberId:member.memberId,memberPackageId:pack.memberPackageId,ownerVerified:true},'staff');
  const usage = completePass(state,session,'staff',now+60000);
  assert.equal(passRecognition(state,day).balances[0].balance,bill.total*100);
  assert.throws(()=>configureFinance(state,{policy:'confirm',from:day},'manager',now),/สิทธิ์/);
  configureFinance(state,{policy:'confirm',from:day},'owner',now);
  assert.equal(passRecognition(state,day).entries.length,1);
  const amount = passRecognition(state,day).entries[0].amount;
  restorePass(state,usage.usageId,'เหตุผลทดสอบ','manager',later);
  assert.deepEqual(passRecognition(state,nextDay).entries.map(row=>row.amount),[amount,-amount]);
  assert.equal(passRecognition(state,nextDay).balances[0].balance,bill.total*100);
});

test('monthly recognition closes its satang remainder and an unused pass refund voids the entitlement', () => {
  const state = make();
  const {bill,pack} = sell(state,2,'C');
  configureFinance(state,{policy:'confirm',from:day},'owner',now);
  assert.equal(passRecognition(state,pack.expiryDate).entries.reduce((sum,row)=>sum+row.amount,0),bill.total*100);
  const request = requestRefund(state,{receiptId:bill.id,note:'ลูกค้าขอคืน',account:'cash-a',amount:bill.total,date:nextDay},'staff',later);
  decideFinance(state,request.id,true,'','owner',later);
  completeFinancePayment(state,request.id,{date:nextDay},'staff',later);
  assert.equal(passStatus(pack,nextDay).status,'refunded');
  assert.equal(passRecognition(state,nextDay).balances[0].balance,0);
  assert.equal(passRecognition(state,nextDay).balances[0].recognized,0);
});

test('bank reconciliation disambiguates identical deposits by reference and rejects duplicate saves', () => {
  const state = make();
  state.salesHistory.push(receipt('POS-X',{method:'transfer'}),receipt('POS-Y',{method:'transfer'}));
  const input = {account:'bank-a',from:day,to:day,balance:'200'};
  const ambiguous = reconciliationPreview(state,{...input,rows:[{date:day,amount:100}]},'manager',now);
  assert.equal(ambiguous.matches[0].ambiguous,true);
  const matched = {...input,rows:['POS-X','POS-Y'].map(reference=>({date:day,amount:100,reference}))};
  assert.equal(reconciliationPreview(state,matched,'manager',now).status,'matched');
  saveReconciliation(state,matched,'manager',now);
  assert.throws(()=>saveReconciliation(state,matched,'manager',now),/บันทึกผลนี้แล้ว/);
  assert.throws(()=>saveReconciliation(state,{...input,balance:190},'manager',now),/ระบุสาเหตุ/);
  assert.throws(()=>reconciliationPreview(state,matched,'staff',now),/สิทธิ์/);
});

test('reversal and replacement keep the original and recompute the shared ledger across reload', () => {
  const state = make();
  const input = {date:day,amount:10,account:'cash-a',category:'other-income',note:'รายรับ'};
  const original = recordIncome(state,input,'owner',now);
  reverseTransaction(state,original.id,{date:day,note:'ยอดไม่ตรง'},'manager',now);
  const replacement = recordReplacement(state,original.id,{...input,amount:11,note:'ยอดตามหลักฐาน'},'manager',now);
  assert.equal(replacement.replacementOf,original.id);
  assert.equal(original.amount,1000);
  assert.throws(()=>recordReplacement(state,original.id,input,'owner',now),/ทดแทนไม่ได้/);
  const reloaded = initializeFinance(JSON.parse(JSON.stringify(state)));
  assert.equal(financeSummary(reloaded,range,'owner').kpi.recognized,1100);
  assert.equal(financeBalances(reloaded,day,'owner')[0].amount,1100);
});

test('category edits preserve past labels and POS receipts cannot be posted again as manual income', () => {
  const state = make();
  state.salesHistory.push(receipt('POS-00123'));
  const category = saveFinanceCategory(state,{type:'income',name:'บริการอื่น'},'manager',now);
  const data = {category:category.id,date:day,amount:12,account:'cash-a',note:'รายรับอื่น'};
  const posted = recordIncome(state,data,'staff',now);
  assert.throws(()=>recordIncome(state,{...data,reference:'POS-00123'},'staff',now),/บันทึกรายรับจาก POS แล้ว/);
  assert.throws(()=>saveFinanceCategory(state,{type:'income',name:'บริการอื่น'},'manager',now),/ชื่อหมวดซ้ำ/);
  saveFinanceCategory(state,{id:category.id,name:'บริการเสริม',active:false},'manager',now);
  assert.equal(posted.category,'บริการอื่น');
  assert.throws(()=>recordIncome(state,data,'staff',now),/หมวดที่เปิดใช้งาน/);
});

test('owner and manager transfer cash-to-cash and bank-to-bank with identical aggregate balances', () => {
  const state = make();
  for (const account of ['cash-a','bank-a']) {
    recordOpening(state,{account,date:day,amount:100,note:'ยอดเงินจริง'},'owner',now);
  }
  recordTransfer(state,{from:'cash-a',to:'cash-b',amount:13,date:day},'owner',now);
  recordTransfer(state,{from:'bank-a',to:'bank-b',amount:26,date:day},'manager',now);
  assert.deepEqual(financeBalances(state,day,'owner').map(account=>account.amount),[8700,7400,1300,2600]);
  const { kpi } = financeSummary(state,range,'manager');
  assert.deepEqual([kpi.balance,kpi.flow,kpi.profit],[20000,0,0]);
});

test('student pass recognizes 80 baht once when returning on the same Bangkok shop date', () => {
  const state = make();
  const {pack,member} = sell(state,3,'A');
  configureFinance(state,{policy:'confirm',from:day},'owner',now);
  const options={memberId:member.memberId,memberPackageId:pack.memberPackageId,ownerVerified:true,studentVerified:true};
  for (const tag of [1,2]) {
    const visit = {sessionId:'student-'+tag,tag,startedAt:now+tag*3600000};
    reservePass(state,visit,options,'staff');
    completePass(state,visit,'staff',visit.startedAt+60000);
  }
  const { entries,balances } = passRecognition(state,day);
  assert.deepEqual(entries.map(row=>row.amount),[8000]);
  assert.equal(balances[0].balance,72000);
});
