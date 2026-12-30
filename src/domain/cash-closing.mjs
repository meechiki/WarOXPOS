import {
  accounts, financeRows, financeBalances, satang, postCashOperation, canViewFinance, canApproveFinance, completeFinancePayment
} from './finance.mjs';
import { shopDateTime } from './membership.mjs';

export const cashBoxes = Object.keys(accounts).filter(id => accounts[id].method === 'cash');
export const bankAccounts = Object.keys(accounts).filter(id => accounts[id].method === 'transfer');
// Business day rolls over at 05:00 Asia/Bangkok so late-night Poker (until 04:00) stays in the same shift.
export const BUSINESS_CUTOFF_HOURS = 5;
export const businessDate = now => shopDateTime(now - BUSINESS_CUTOFF_HOURS * 3600000).date;
export const businessHours = state => ({
  opening: state.storeSettings?.openingTime ?? '08:00',
  closing: state.storeSettings?.closingTime ?? '24:00'
});
const operators = ['owner','manager','mee','staff'];
const text = value => String(value ?? '').trim();
const sum = values => values.reduce((total,value)=>total+value,0);
const byAccount = (ids, map) => Object.fromEntries(ids.map(id=>[id,map(id)]));
const idFor = prefix => prefix + '-' + crypto.randomUUID();
const dateOptions = {timeZone:'Asia/Bangkok',hour:'2-digit',minute:'2-digit',hourCycle:'h23'};
const timeLabel = new Intl.DateTimeFormat('th-TH',dateOptions);
const dayLabel = new Intl.DateTimeFormat('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium'});
const amountLabel = new Intl.NumberFormat('th-TH',{minimumFractionDigits:2,maximumFractionDigits:2});
const noteFor = (value,message) => {
  if (!text(value)) throw new Error(message);
  return text(value);
};

function requireOperator(actor) {
  if (!operators.includes(actor)) throw new Error('กรุณาเข้าสู่ระบบก่อนทำรายการ');
}

function minuteOfDay(time) {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
}

function requireOpeningHours(state, now) {
  const { opening, closing } = businessHours(state);
  const minute = minuteOfDay(shopDateTime(now).time);
  if (minute < minuteOfDay(opening) || minute >= minuteOfDay(closing)) {
    throw new Error(`เปิดยอดได้ตั้งแต่ ${opening} ถึง ${closing} น. ตามเวลาไทย`);
  }
}

export function initializeCashClosing(state) {
  state.cashClosing ??= {};
  state.cashClosing.days ??= [];
  state.cashClosing.closedDates ??= [];
  state.cashClosing.corrections ??= [];
  state.cashClosing.reminderMinutes ??= 30;
  return state;
}

export function activeBusinessDay(state) {
  return state.cashClosing?.days.findLast(day=>day.status!=='closed' && day.status!=='cancelled');
}

export function businessDayStatus(state,now) {
  const date = businessDate(now);
  const active = activeBusinessDay(state);
  const day = active ?? state.cashClosing.days.findLast(day=>day.date===date && day.status==='closed');
  const status = !day || day.status==='opening' ? 'notOpened' : day.status;
  return { day,status,overdue:!!active && active.date<date && active.status!=='opening' };
}

export function requireOpenBusinessDay(state, now, { settle = false } = {}) {
  const day = activeBusinessDay(state);
  if (day?.status === 'closing') throw new Error('กำลังปิดยอด กรุณายกเลิกการตรวจนับก่อนทำรายการใหม่');
  if (day?.status !== 'open') throw new Error('ยังไม่ได้เปิดยอดประจำวัน กรุณาเปิดยอดก่อนเริ่มขาย');
  if (!settle && day.date !== businessDate(now)) throw new Error('มีรอบวันก่อนที่ยังไม่ปิด กรุณาจัดการรอบเดิมก่อนเริ่มขายวันใหม่');
  return day;
}

export function ensureOpenBusinessDay(state, actor, now) {
  initializeCashClosing(state);
  const existing = activeBusinessDay(state);
  if (existing?.status === 'closing') throw new Error('กำลังปิดยอด กรุณายกเลิกการตรวจนับก่อนทำรายการใหม่');
  if (existing?.status === 'open') return existing;
  const date = businessDate(now);
  const basis = cashBasis(state, date);
  const expected = byAccount(cashBoxes, id => basis[id].expected);
  const actual = byAccount(cashBoxes, id => basis[id].expected ?? 0);
  const day = {
    id: 'DAY-' + date + '-' + crypto.randomUUID(),
    date,
    status: 'open',
    autoOpened: true,
    openedAt: now,
    openedBy: actor || 'system',
    participants: actor ? [actor] : [],
    opening: {
      id: idFor('OPEN'),
      countedAt: now,
      countedBy: actor || 'system',
      actual,
      expected,
      delta: byAccount(cashBoxes, () => 0),
      note: 'เปิดรอบวันอัตโนมัติเมื่อเริ่มมีรายการ',
      evidence: null
    },
    attempts: [],
    events: [],
    pendingDeposits: []
  };
  state.cashClosing.days.push(day);
  return day;
}

function requireDay(state, id, status, actor) {
  requireOperator(actor);
  const day = activeBusinessDay(state);
  if (!day || day.id !== id || day.status !== status) throw new Error('รอบเปิด–ปิดยอดเปลี่ยนแล้ว กรุณาตรวจสอบอีกครั้ง');
  return day;
}

function evidenceFile(value) {
  if (!value) return null;
  if (typeof value.data !== 'string' || value.data.length > 275000 ||
      !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value.data)) throw new Error('เลือกรูป PNG, JPEG หรือ WebP ขนาดไม่เกิน 200 KB');
  return { name:text(value.name).slice(0,150),data:value.data };
}

const countAmounts = (ids, values) => byAccount(ids,id=>satang(values[id],{zero:true}));
const differences = (ids,actual,expected) => byAccount(ids,id=>expected[id]===null ? null : actual[id]-expected[id]);
const reasonsFor = (ids,actualReasons,delta) => byAccount(ids,id=>delta[id] ? noteFor(actualReasons[id], 'ระบุเหตุผลผลต่างของ '+accounts[id].name) : '');

function cashBasis(state,date) {
  const previous = state.cashClosing.days.findLast(day=>day.status==='closed' && day.date<date);
  const balances = financeBalances(state,date,'owner');
  return byAccount(cashBoxes,id=>{
    const account=balances.find(item=>item.id===id);
    return { amount:account.amount, expected:previous || account.opening ? account.amount : null };
  });
}

export function countOpening(state, input, actor, now) {
  requireOperator(actor);
  const date = businessDate(now);
  if (activeBusinessDay(state)) throw new Error('มีรอบเปิดยอดหรือรอบตรวจนับค้างอยู่');
  if (state.cashClosing.closedDates.includes(date)) throw new Error('ปิดยอดวันทำการนี้แล้ว เปิดซ้ำไม่ได้');
  requireOpeningHours(state,now);
  const actual = countAmounts(cashBoxes,input.cash);
  const basis = cashBasis(state,date);
  const expected = byAccount(cashBoxes,id=>basis[id].expected);
  const day = {
    id:'DAY-'+date+'-'+crypto.randomUUID(),date,status:'opening',participants:[actor],opening:{
      id:idFor('OPEN'),countedAt:now,countedBy:actor,actual,expected,delta:differences(cashBoxes,actual,expected),
      note:text(input.note),evidence:evidenceFile(input.evidence)
    }, attempts:[],events:[],pendingDeposits:[]
  };
  state.cashClosing.days.push(day);
  return day.id;
}

function addParticipant(day,actor) {
  if (!day.participants.includes(actor)) day.participants.push(actor);
}

export function cancelOpening(state,id,actor,now) {
  const day = requireDay(state,id,'opening',actor);
  day.status='cancelled';
  day.events.push({type:'ยกเลิกผลตรวจนับเปิดยอด',actor,at:now});
}

export function confirmOpening(state,id,reasons,actor,now) {
  const day = requireDay(state,id,'opening',actor);
  if (day.date !== businessDate(now)) throw new Error('วันทำการเปลี่ยนแล้ว กรุณายกเลิกและตรวจนับใหม่');
  requireOpeningHours(state,now);
  const {opening}=day;
  const basis=cashBasis(state,day.date);
  if (cashBoxes.some(key=>opening.expected[key]!==basis[key].expected)) throw new Error('ยอดการเงินเปลี่ยนแล้ว กรุณายกเลิกและตรวจนับใหม่');
  const notes=reasonsFor(cashBoxes,reasons,opening.delta);
  for (const key of cashBoxes) {
    const delta=opening.actual[key]-basis[key].amount;
    if (delta) postCashOperation(state,day,{id:opening.id+'-'+key, type:opening.expected[key]===null?'cashCountOpening':'cashDiscrepancy',
      account:key,amount:delta,note:notes[key]||'เงินสดตรวจนับตั้งต้น'},actor,now);
  }
  opening.reasons=notes;
  Object.assign(day,{ status:'open',openedAt:now,openedBy:actor });
  addParticipant(day,actor);
}

export function closingBlockers(state, drafts = []) {
  return {
    sessions:Object.values(state.sessions ?? {}).map(session=>({tag:session.tag,table:session.table})),
    held:(state.heldBills ?? []).map(bill=>bill.name || bill.id || 'บิลพัก'),
    carts:sum(drafts.map(draft=>draft.cart?1:0)),
    payments:sum(drafts.map(draft=>draft.payment?1:0))
  };
}

function requireClear(state,drafts) {
  const {sessions,held,carts,payments}=closingBlockers(state,drafts);
  if (sessions.length || held.length || carts || payments) throw new Error('ยังมีลูกค้าหรือรายการขายค้าง กรุณาจัดการก่อนปิดยอด');
}

function closingExpected(state,day) {
  const rows=financeRows(state,'owner').filter(row=>row.businessDayId===day.id ||
    (!row.businessDayId && (row.postedAt ?? row.at)>day.openedAt &&
      row.date>=day.date)).filter(row=>!row.id.startsWith(day.opening.id+'-') &&
        !['opening','openingAdjustment'].includes(row.kind));
  const sales = row=>['sale','pass'].includes(row.kind);
  const cash = byAccount(cashBoxes,key=>{
    const entries=rows.filter(row=>row.account===key);
    const cashSales=sum(entries.filter(sales).map(row=>row.amount));
    const otherIn=sum(entries.filter(row=>!sales(row)&&row.amount>0).map(row=>row.amount));
    const out=sum(entries.filter(row=>row.amount<0).map(row=>-row.amount));
    const opening=day.opening.actual[key];
    return {opening,sales:cashSales,otherIn,out,expected:opening+cashSales+otherIn-out};
  });
  const rentalBankIn=byAccount(bankAccounts,key=>sum(rows.filter(row=>row.account===key&&
    row.kind.startsWith('rental')&&row.amount>0).map(row=>row.amount)));
  const rentalBankOut=byAccount(bankAccounts,key=>sum(rows.filter(row=>row.account===key&&
    row.kind==='rentalRefund').map(row=>-row.amount)));
  const bank=byAccount(bankAccounts,key=>sum(rows.filter(row=>row.account===key&&sales(row)).map(row=>row.amount))+rentalBankIn[key]);
  const unknown=sum(rows.filter(row=>!row.account&&sales(row)).map(row=>row.amount));
  return {cash,bank,unknown,rentalBankIn,rentalBankOut};
}

export function startClosing(state,id,drafts,actor,now) {
  const day=requireDay(state,id,'open',actor);
  requireClear(state,drafts);
  const expected=closingExpected(state,day);
  if (expected.unknown) throw new Error('มีใบเสร็จที่ยังไม่ได้จัดสรรบัญชี กรุณาตรวจสอบในหน้าการเงิน');
  day.closingId=idFor('CLOSE');
  day.work={expected,startedAt:now,startedBy:actor,latest:null};
  day.status='closing';
  addParticipant(day,actor);
}

export function cancelClosing(state,id,reason,actor,now) {
  const day=requireDay(state,id,'closing',actor);
  day.events.push({type:'ยกเลิกการปิดยอด',ref:day.closingId,reason:noteFor(reason,'ระบุเหตุผลที่กลับไปทำรายการ'),actor,at:now});
  day.work=null;
  day.closingId=null;
  day.status='open';
}

export function countClosing(state,id,input,actor,now) {
  const day=requireDay(state,id,'closing',actor);
  if ((input.previous || null)!==day.work.latest) throw new Error('มีผลตรวจนับใหม่แล้ว กรุณาเปิดหน้าปิดยอดอีกครั้ง');
  const actual=countAmounts(cashBoxes,input.cash);
  const actualBank=countAmounts(bankAccounts,input.bank);
  const {expected}=day.work;
  const actualBankOut=byAccount(bankAccounts,key=>satang(input.bankOut?.[key] || '0',{zero:true}));
  const expectedBankOut=expected.rentalBankOut ?? byAccount(bankAccounts,()=>0);
  const attempt={
    id:idFor('COUNT'),number:day.attempts.length+1,closingId:day.closingId,actual,actualBank,expected,
    cashDelta:differences(cashBoxes,actual,byAccount(cashBoxes,key=>expected.cash[key].expected)),
    bankDelta:differences(bankAccounts,actualBank,expected.bank), actualBankOut,
    bankOutDelta:differences(bankAccounts,actualBankOut,expectedBankOut),
    recount:day.attempts.length>0, reason:day.attempts.length>0 ? noteFor(input.reason,'ระบุเหตุผลที่ตรวจนับใหม่'):'',
    evidence:evidenceFile(input.evidence),countedAt:now,countedBy:actor
  };
  day.attempts.push(attempt);
  day.work.latest=attempt.id;
  addParticipant(day,actor);
  return attempt.id;
}

export function expensesForClosing(state,account,actor) {
  return state.finance.records.filter(row=>row.kind==='expense' && row.account===account && row.approval==='approved' &&
    !row.paidAt && (row.actor===actor || canApproveFinance(actor)));
}

export function closingPlan(state,id,input,actor) {
  const day=requireDay(state,id,'closing',actor);
  const attempt=day.attempts.find(item=>item.id===input.attempt && item.id===day.work.latest);
  if (!attempt) throw new Error('กรุณายืนยันการตรวจนับล่าสุดก่อน');
  const cashReasons=reasonsFor(cashBoxes,input.cashReasons,attempt.cashDelta);
  const bankReasons=reasonsFor(bankAccounts,input.bankReasons,attempt.bankDelta);
  const bankOutReasons=reasonsFor(bankAccounts,input.bankOutReasons || {},attempt.bankOutDelta || {});
  const handling=byAccount(cashBoxes,key=>{
    const settings=input.handling[key] ?? {};
    const items=[];
    const deposit=text(settings.deposit)?satang(settings.deposit,{zero:true}):0;
    const type=settings.withdrawType;
    const expense=type==='expense' && text(settings.expense)
      ? expensesForClosing(state,key,actor).find(row=>row.id===settings.expense) : null;
    if (type==='expense' && !expense) throw new Error('เลือกรายจ่ายที่อนุมัติแล้วของกล่องนี้');
    const withdraw=expense ? -expense.amount : text(settings.withdraw)?satang(settings.withdraw,{zero:true}):0;
    if (deposit+withdraw>attempt.actual[key]) throw new Error('ยอดนำออกหรือนำฝากเกินเงินนับจริงใน '+accounts[key].name);
    if (deposit) {
      if (!bankAccounts.includes(settings.bank)) throw new Error('เลือกบัญชีธนาคารสำหรับฝากเงิน');
      items.push({type:settings.confirmed?'deposit':'cashTransit',destination:settings.bank,amount:deposit,
        note:text(settings.depositNote),evidence:evidenceFile(settings.depositEvidence)});
    }
    if (withdraw) {
      if (!['cashCustody','drawings','expense'].includes(type)) throw new Error('เลือกวัตถุประสงค์ของเงินที่นำออก');
      if (type==='drawings'&&actor!=='owner') throw new Error('เฉพาะ Owner ที่บันทึกถอนทุนได้');
      items.push({type, amount:withdraw, expenseId:expense?.id,
        note:expense?.note || noteFor(settings.withdrawNote,'ระบุปลายทางและเหตุผลของเงินที่นำออก')});
    }
    return {items,remaining:attempt.actual[key]-deposit-withdraw};
  });
  return {attempt,cashReasons,bankReasons,bankOutReasons,handling,note:text(input.note)};
}

export function finishClosing(state,id,input,drafts,actor,now) {
  const day=requireDay(state,id,'closing',actor);
  requireClear(state,drafts);
  const plan=closingPlan(state,id,input,actor);
  const expected=closingExpected(state,day);
  const captured=day.work.expected;
  if (JSON.stringify(expected)!==JSON.stringify({cash:captured.cash,bank:captured.bank,unknown:captured.unknown,
    rentalBankIn:captured.rentalBankIn ?? byAccount(bankAccounts,()=>0),
    rentalBankOut:captured.rentalBankOut ?? byAccount(bankAccounts,()=>0)})) {
    throw new Error('ยอดการเงินเปลี่ยน กรุณายกเลิกการปิดยอดแล้วตรวจนับใหม่');
  }
  for (const key of cashBoxes) {
    const delta=plan.attempt.cashDelta[key];
    if (delta) postCashOperation(state,day,{id:day.closingId+'-DIFF-'+key,type:'cashDiscrepancy',
      account:key,amount:delta,note:plan.cashReasons[key]},actor,now);
    for (const item of plan.handling[key].items) {
      item.id=day.closingId+'-'+key+'-'+item.type;
      if (item.type==='cashTransit') day.pendingDeposits.push({...item,account:key,createdAt:now,createdBy:actor});
      if (item.type==='expense') {
        completeFinancePayment(state,item.expenseId,{date:businessDate(now)},actor,now);
        const expense=state.finance.records.find(row=>row.id===item.expenseId);
        Object.assign(expense,{businessDayId:day.id,closingRef:day.closingId,businessDate:day.date});
        continue;
      }
      postCashOperation(state,day,{...item,account:key,amount:item.type==='deposit'||item.type==='drawings'?item.amount:-item.amount},actor,now);
    }
  }
  day.closing={id:day.closingId,...plan,closedAt:now,closedBy:actor};
  day.status='closed';
  day.work=null;
  addParticipant(day,actor);
  state.cashClosing.closedDates.push(day.date);
  return day.closing.id;
}

export function recordClosingException(state,id,reason,actor,now) {
  if (!canViewFinance(actor)) throw new Error('เฉพาะผู้ดูแลที่บันทึกข้อยกเว้นได้');
  const day=activeBusinessDay(state);
  if (!day || day.id!==id || day.status==='opening') throw new Error('ไม่พบรอบที่เปิดอยู่');
  day.events.push({type:'ไม่สามารถตรวจสอบยอดจริง',reason:noteFor(reason,'ระบุเหตุผลที่ตรวจยอดจริงไม่ได้'),actor,at:now});
}

export function closingHistory(state,actor) {
  requireOperator(actor);
  return state.cashClosing.days.filter(day=>(canViewFinance(actor)||day.participants.includes(actor)) && day.status!=='opening').slice().reverse();
}

export function verifyDeposit(state,id,depositId,note,actor,now) {
  const day=closingHistory(state,actor).find(item=>item.id===id && item.status==='closed');
  const deposit=day?.pendingDeposits.find(item=>item.id===depositId);
  if (!deposit || deposit.confirmedAt) throw new Error('ไม่พบเงินรอนำฝากหรือรายการนี้ยืนยันแล้ว');
  if (activeBusinessDay(state)?.status==='closing') throw new Error('กำลังปิดยอด กรุณารอยืนยันฝากเงินหลังปิดยอด');
  postCashOperation(state,day,{id:deposit.id+'-CONFIRM',type:'depositConfirmed',ref:deposit.id,
    account:deposit.destination,amount:deposit.amount,note:noteFor(note,'ระบุหลักฐานอ้างอิงการฝาก')},actor,now);
  Object.assign(deposit,{confirmedAt:now,confirmedBy:actor,confirmation:text(note)});
}

export function requestClosingCorrection(state,id,input,actor,now) {
  const day=closingHistory(state,actor).find(item=>item.id===id&&item.status==='closed');
  if (!day || !cashBoxes.includes(input.account)) throw new Error('ไม่พบรอบปิดยอดหรือกล่องเงินสด');
  const prior=state.cashClosing.corrections.filter(item=>item.dayId===id&&item.account===input.account);
  if (prior.some(item=>item.status==='pending')) throw new Error('กล่องนี้มีรายการรออนุมัติ');
  const original=day.closing.handling[input.account].remaining;
  const before=prior.findLast(item=>item.status==='approved')?.after ?? original;
  const after=satang(input.amount,{zero:true});
  if (before===after) throw new Error('ยอดแก้ไขเท่ากับยอดเดิม');
  const correction={id:idFor('COR'),dayId:id,closingId:day.closing.id,original,before,after,account:input.account,
    reason:noteFor(input.note,'ระบุเหตุผลของการแก้ไข'),actor,at:now,status:'pending'};
  state.cashClosing.corrections.push(correction);
  return correction.id;
}

export function decideClosingCorrection(state,id,approve,note,actor,now) {
  if (!canApproveFinance(actor)) throw new Error('บัญชีนี้ไม่มีสิทธิ์อนุมัติรายการย้อนหลัง');
  if (activeBusinessDay(state)?.status==='closing') throw new Error('กำลังปิดยอด กรุณารอจบการตรวจนับ');
  const item=state.cashClosing.corrections.find(row=>row.id===id&&row.status==='pending');
  if (!item) throw new Error('ไม่พบรายการที่รออนุมัติ');
  const reason=approve?text(note):noteFor(note,'ระบุเหตุผลที่ปฏิเสธ');
  const day=state.cashClosing.days.find(row=>row.id===item.dayId);
  // Historical correction is posted on its approval date and never overwrites the closed snapshot.
  if (approve) postCashOperation(state,day,{id:item.id,type:'correction',ref:day.closing.id,account:item.account,
    amount:item.after-item.before,note:item.reason},actor,now);
  Object.assign(item,{status:approve?'approved':'rejected',decidedAt:now,decidedBy:actor,decisionNote:reason,
    effectiveDate:approve?businessDate(now):null});
}

export function setClosingReminder(state,minutes,actor) {
  if (!['owner','mee','manager'].includes(actor)) throw new Error('บัญชีนี้ไม่มีสิทธิ์ตั้งแจ้งเตือน');
  const number=Number(minutes);
  if (!Number.isInteger(number)||number<0||number>180||!text(minutes)) throw new Error('กรอกจำนวน 0 ถึง 180 นาที');
  state.cashClosing.reminderMinutes=number;
}

export function closingReminder(state,now) {
  const {day,status,overdue}=businessDayStatus(state,now);
  if (overdue) return 'ยังไม่ได้ปิดยอดของวันที่ '+day.date;
  if (status!=='open'&&status!=='closing') return '';
  const remaining=minuteOfDay(businessHours(state).closing)-minuteOfDay(shopDateTime(now).time);
  if (remaining<=0) return 'ถึงเวลาปิดร้าน กรุณาตรวจสอบลูกค้าและปิดยอด';
  if (remaining<=state.cashClosing.reminderMinutes) return 'ใกล้ปิดร้าน · อีก '+remaining+' นาที';
  return '';
}

export function lineClosingSummary(day,roles) {
  if (!day?.closing) throw new Error('ยังไม่มีสรุปปิดยอด');
  const {closing}=day;
  const {attempt}=closing;
  const money=value=>amountLabel.format(value/100)+' บาท';
  const employee=actor=>roles[actor]?.name ?? actor;
  const sections=cashBoxes.map(key=>{
    const data=attempt.expected.cash[key];
    const bank=bankAccounts.find(id=>accounts[id].unit===accounts[key].unit);
    const handling=closing.handling[key];
    const deposit=sum(handling.items.filter(item=>['deposit','cashTransit'].includes(item.type)).map(item=>item.amount));
    const withdrawal=sum(handling.items.filter(item=>['cashCustody','drawings','expense'].includes(item.type)).map(item=>item.amount));
    const rentalIn=attempt.expected.rentalBankIn?.[bank]||0;
    const rentalOut=attempt.expected.rentalBankOut?.[bank]||0;
    return [accounts[key].name,'เงินสดตั้งต้น '+money(data.opening),'ขายรับเงินสด '+money(data.sales),
      'ขายรับเงินโอน '+money(attempt.expected.bank[bank]-rentalIn),'เงินสดเข้าอื่น '+money(data.otherIn),'เงินสดออก '+money(data.out),
      ...(rentalIn||rentalOut||attempt.actualBankOut?.[bank] ? ['โอนเข้าจากการเช่า '+money(rentalIn),
        'โอนคืนจากการเช่า '+money(rentalOut)+' · ตรวจจริง '+money(attempt.actualBankOut?.[bank]||0)] : []),
      'เงินสดตามระบบ '+money(data.expected),'นับได้ '+money(attempt.actual[key]),'ผลต่างเงินสด '+money(attempt.cashDelta[key]),
      'ยอดโอนจริง '+money(attempt.actualBank[bank]),'ผลต่างเงินโอน '+money(attempt.bankDelta[bank]),
      'เงินนำออก '+money(withdrawal),'เงินนำฝาก/รอนำฝาก '+money(deposit),'เงินสดเหลือในกล่อง '+money(handling.remaining)].join('\n');
  });
  const cashSales=sum(cashBoxes.map(id=>attempt.expected.cash[id].sales));
  const transfers=sum(bankAccounts.map(id=>attempt.expected.bank[id]-(attempt.expected.rentalBankIn?.[id]||0)));
  return ['━━━━━━━━━━━━━━━━','WAROX · สรุปปิดยอดประจำวัน',dayLabel.format(new Date(day.date+'T00:00:00Z')),
    'เปิดยอด '+timeLabel.format(day.openedAt)+' · '+employee(day.openedBy),
    'ปิดยอด '+timeLabel.format(closing.closedAt)+' · '+employee(closing.closedBy),'',
    sections.join('\n\n'),'━━━━━━━━━━━━━━━━','ยอดขายรวม '+money(cashSales+transfers),
    'ขายรับเงินสด '+money(cashSales),'ขายรับเงินโอน '+money(transfers),
    'เงินสดคงเหลือรวม '+money(sum(cashBoxes.map(id=>closing.handling[id].remaining))),
    'สถานะ ปิดยอดแล้ว','หมายเหตุ '+([closing.note,...Object.values(closing.cashReasons),...Object.values(closing.bankReasons),...Object.values(closing.bankOutReasons||{})].filter(Boolean).join(' · ')||'—'),
    'รหัสปิดยอด '+closing.id].join('\n');
}
