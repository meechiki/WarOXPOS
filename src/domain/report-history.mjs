export const historyYear = 2026;
export const historyChannels = ['cash', 'transfer', 'mixed', 'unknown'];
export const historyGroups = ['boardgame', 'food'];

const text = value => String(value ?? '').trim();
const iso = (year, month, day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

function sourceDate(value, parseSerial) {
  if (typeof value === 'number') {
    const parsed = parseSerial(value);
    return parsed ? [parsed.y, parsed.m, parsed.d] : null;
  }
  const source = text(value);
  const yearFirst = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(source);
  if (yearFirst) return yearFirst.slice(1).map(Number);
  const dayFirst = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(source);
  return dayFirst ? dayFirst.slice(1).reverse().map(Number) : null;
}

function normalizedDate(parts, override) {
  if (!parts) return '';
  const [rawYear, month, day] = parts;
  const year = override || (rawYear >= 2400 ? rawYear-543 : rawYear);
  const candidate = iso(year, month, day);
  const parsed = new Date(candidate + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0,10) === candidate ? candidate : '';
}

function amount(value) {
  if (!text(value) || !/^-?[\d,]+(?:\.\d{1,2})?$/.test(text(value))) return null;
  const satang = Math.round(Number(text(value).replaceAll(',', '')) * 100);
  return Number.isSafeInteger(satang) ? satang : null;
}

function channel(value) {
  const key = text(value).toLowerCase().replace(/\s/g, '');
  if (/^(cash|เงินสด|สด)$/.test(key)) return 0;
  if (/^(qrcode|qr|โอน|เงินโอน|transfer)$/.test(key)) return 1;
  if (/^(ผสม|mixed|qrcode\/cash|cash\/qrcode)$/.test(key)) return 2;
  return 3;
}

export function parseReportHistory(workbook, excel) {
  const names=[], sheets=[], labels=new Map(), sales=[], held=[], issues=[], cash=[], duplicateCandidates=new Map();
  const date1904=Boolean(workbook.Workbook?.WBProps?.date1904);
  const parseSerial=value=>excel.SSF.parse_date_code(value,{date1904});
  const nameId=value=>{
    const label=text(value);
    if (!labels.has(label)) { labels.set(label,names.length); names.push(label); }
    return labels.get(label);
  };
  workbook.SheetNames.forEach(title=>{
    const tab=title.trim();
    const monthly=/(?:^|[^\d])(?:25)?69$/.test(tab);
    const month=months.findIndex(label=>tab.includes(label))+1 || (tab.includes('ม.ย.')?4:0);
    const group=tab.includes('ขนม') ? 1 : tab.includes('บอร์ดเกม') ? 0 : -1;
    if (tab!=='เงินสด' && (!monthly || !month || group<0)) return;
    const sheet=workbook.Sheets[title];
    if (!sheet?.['!ref']) return;
    const end=excel.utils.decode_range(sheet['!ref']).e.r;
    if (end>20000) throw new Error('ชีต '+tab+' มีแถวเกินขนาดที่รองรับ');
    const index=sheets.push(title)-1;
    const cell=(row,col)=>sheet[excel.utils.encode_cell({r:row,c:col})]?.v;
    for (let row=tab==='เงินสด'?4:1; row<=end; row++) {
      if (tab==='เงินสด') {
        [1,6].forEach((column,unit)=>{
          const name=text(cell(row,column+1));
          if (!name) return;
          const received=amount(cell(row,column+2)) || 0;
          const paid=amount(cell(row,column+3)) || 0;
          if (!received && !paid) return;
          const day=normalizedDate(sourceDate(cell(row,column),parseSerial));
          if (day && !day.startsWith(historyYear+'-')) return;
          cash.push([day,unit,name,received,paid,index,row+1]);
        });
        continue;
      }
      const rawDate=cell(row,0);
      const value=amount(cell(row,group===1?4:6));
      if (!value || !text(rawDate)) continue;
      const parts=sourceDate(rawDate,parseSerial);
      const name=group===1?text(cell(row,1)):'';
      if ((group===1&&!name) || !parts) {
        if (parts || /\d/.test(text(rawDate))) issues.push([index,row+1,text(rawDate),value]);
        continue;
      }
      const candidate=parts[0]===1969 && group===0 && month===8 && parts[1]===8;
      const day=normalizedDate(parts,candidate?historyYear:null);
      if (!day) { issues.push([index,row+1,text(rawDate),value]); continue; }
      if (!day.startsWith(historyYear+'-')) continue;
      const qty=group===1?Number(cell(row,3)):0;
      const entry=[day.slice(5),group,channel(cell(row,5)),value,Number.isFinite(qty)?qty:0,nameId(name),index,row+1];
      if (candidate) { held.push(entry); continue; }
      sales.push(entry);
      // A game session with a tag and both times can be identified across monthly sheets.
      if (group===0 && [1,2,3].every(col=>text(cell(row,col)) && text(cell(row,col))!=='-')) {
        const key=JSON.stringify([day,...[1,2,3,5,6,7].map(col=>text(cell(row,col)).toLowerCase())]);
        if (!duplicateCandidates.has(key)) duplicateCandidates.set(key,new Map());
        const occurrences=duplicateCandidates.get(key);
        if (!occurrences.has(index)) occurrences.set(index,{rows:[],sameMonth:Number(day.slice(5,7))===month});
        occurrences.get(index).rows.push(entry);
      }
    }
  });
  if (!sales.length) throw new Error('ไม่พบชีตยอดขายปี 2569 ในรูปแบบของไฟล์ WAROX');
  const duplicates=new Set();
  for (const sources of duplicateCandidates.values()) {
    if (sources.size<2) continue;
    const grouped=[...sources.values()].sort((a,b)=>Number(b.sameMonth)-Number(a.sameMonth));
    const available=Math.max(...grouped.map(source=>source.rows.length));
    grouped.flatMap(source=>source.rows).slice(available).forEach(row=>duplicates.add(row));
  }
  return {names,sheets,sales:sales.filter(row=>!duplicates.has(row)),held,issues,cash,duplicated:duplicates.size};
}

export function prepareReportHistory(parsed, receipts, dateOf, includeHeld) {
  // An entire day stays with POS as soon as the store has live receipts on that day.
  const firstPosDay=receipts.filter(row=>Number.isFinite(row.at)).map(row=>dateOf(row.at)).sort()[0] || '';
  const candidates=includeHeld ? [...parsed.sales,...parsed.held] : parsed.sales;
  const sales=candidates.filter(row=>!firstPosDay||`${historyYear}-${row[0]}`<firstPosDay);
  const overlap=candidates.length-sales.length;
  const totals=[0,0];
  const breakdown=historyGroups.map(()=>({count:0,channels:historyChannels.map(()=>0)}));
  for (const row of sales) {
    totals[row[1]]+=row[3];
    breakdown[row[1]].count++;
    breakdown[row[1]].channels[row[2]]+=row[3];
  }
  return {sales,firstPosDay,overlap,totals,breakdown};
}
