import assert from 'node:assert/strict';
import test from 'node:test';
import { parseReportHistory, prepareReportHistory } from '../src/domain/report-history.mjs';

const excel = {
  SSF:{parse_date_code:()=>null},
  utils:{decode_range:range=>({e:{r:Number(range)-1}}),encode_cell:({r,c})=>`${r}:${c}`}
};

function workbook(tabs) {
  return {SheetNames:Object.keys(tabs),Sheets:Object.fromEntries(Object.entries(tabs).map(([name,rows])=>{
    const sheet={'!ref':rows.length};
    rows.forEach((row,r)=>row.forEach((v,c)=>{sheet[`${r}:${c}`]={v};}));
    return [name,sheet];
  }))};
}

test('history retains Excel cash notes, sets aside ambiguous dates and removes matching cross-sheet game sessions',()=>{
  const session=['1/6/2569',12,'16:00','18:00','02:00','โอน',100,'ปกติ'];
  const parsed=parseReportHistory(workbook({
    'ยอดบอร์ดเกมเดือน พ.ค. 69':[[],session],
    'ยอดบอร์ดเกมเดือน มิ.ย. 69':[[],session],
    'ยอดบอร์ดเกมเดือน ส.ค. 69':[[],['15/8/1969',13,'16:00','18:00','02:00','เงินสด',95]],
    'รวมยอดขนมเดือน ธ.ค. 69':[[],['2026-11-15','ขนม A','ห่อ',2,30,'QRcode'],['2026-12-30','ขนม B','ห่อ',1,10,'CASH']],
    'ยอดบอร์ดเกมเดือน ธ.ค. 68':[[],['2025-12-01',90,'16:00','18:00','02:00','โอน',250]],
    'เงินสด':[[],[],[],[],[null,'2026-12-30','ยอดยก',800,null,null,null,'ค่าส่ง',0,39]]
  }),excel);
  assert.equal(parsed.duplicated,1);
  assert.equal(parsed.sheets[parsed.sales[0][6]],'ยอดบอร์ดเกมเดือน มิ.ย. 69');
  assert.equal(parsed.cash.length,2);
  assert.equal(parsed.cash[1][0],'');
  assert.equal(parsed.held.length,1);

  const receipts=[{at:Date.parse('2026-12-30T10:00:00+07:00')}];
  const dateOf=()=> '2026-12-30';
  const preview=prepareReportHistory(parsed,receipts,dateOf,false);
  assert.deepEqual(preview.totals,[10000,3000]);
  assert.equal(preview.overlap,1);
  assert.equal(preview.breakdown[1].channels[1],3000);
  assert.deepEqual(prepareReportHistory(parsed,receipts,dateOf,true).totals,[19500,3000]);
});
