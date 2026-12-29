import {quote} from './billing.mjs';
export function dashboard({tags=[],sessions=[],payments=[],now=Date.now(),dayStart=0,dayEnd=Infinity,tableCount=8}) {
 const active=sessions.filter(s=>s.status==='playing'||s.status==='checkout');
 const rows=active.map(s=>{
 const elapsedMs=Math.max(0,now-s.startedAt);
 const bill=quote({kind:s.kind,elapsedMs,promoEndMs:s.promoEndMs,nowMs:now});
 const grace=bill.graceMinutes*60000;
 const base=s.kind==='student-promo'?s.promoEndMs:s.startedAt+3600000;
 const first=base+grace;
 const next=bill.allDay?Infinity:first+Math.max(0,Math.ceil((now-first)/3600000))*3600000;
 const warning=!bill.allDay&&next-now<=grace+300000;
 return {...s,elapsedMs,amount:bill.amount,nextChargeAt:next,status:s.status==='checkout'?'checkout':warning?'warning':'playing'};
 }).sort((a,b)=>a.nextChargeAt-b.nextChargeAt||a.startedAt-b.startedAt);
 const byTag=new Map(rows.map(s=>[s.tag,s]));
 const paid=payments.filter(p=>p.status==='paid'&&p.paidAt>=dayStart&&p.paidAt<dayEnd);
 const total=category=>paid.filter(p=>p.category===category).reduce((n,p)=>n+p.amount,0);
 return {boardgameSales:total('boardgame'),foodSales:total('food'),customerCount:rows.length,freeTables:Math.max(0,tableCount-new Set(rows.map(s=>s.tableId).filter(Boolean)).size),tags:[...tags].sort((a,b)=>Number(a)-Number(b)).map(tag=>({tag,status:byTag.get(tag)?.status||'free',session:byTag.get(tag)||null})),sessions:rows};
}
