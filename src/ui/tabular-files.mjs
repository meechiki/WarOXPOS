function parseCsv(text) {
  const delimiter = text.match(/^[^\r\n]*/)?.[0].includes('\t') ? '\t' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closed = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') { quoted = false; closed = true; }
      else field += char;
    } else if (char === delimiter || char === '\r' || char === '\n') {
      row.push(field);
      field = '';
      closed = false;
      if (char !== delimiter) {
        if (char === '\r' && text[index + 1] === '\n') index++;
        rows.push(row);
        row = [];
      }
    } else if (char === '"' && !field && !closed) {
      quoted = true;
    } else if (closed || char === '"') {
      throw new Error('เครื่องหมายคำพูดใน CSV ไม่ถูกต้อง');
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error('เครื่องหมายคำพูดใน CSV ปิดไม่ครบ');
  if (field || row.length || closed) rows.push([...row, field]);
  return rows;
}

let excelLibrary;
export function getExcelLibrary() {
  excelLibrary ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('../vendor/xlsx.full.min.js', import.meta.url);
    script.onload = () => resolve(globalThis.XLSX);
    script.onerror = () => {
      excelLibrary = undefined;
      script.remove();
      reject(new Error('โหลดตัวอ่าน Excel ไม่สำเร็จ'));
    };
    document.head.append(script);
  });
  return excelLibrary;
}

export async function readImport(file) {
  if (!file || file.size > 5 * 1024 * 1024) throw new Error('กรุณาเลือกไฟล์ขนาดไม่เกิน 5 MB');
  const data = await file.arrayBuffer();
  if (/\.(csv|tsv)$/i.test(file.name)) {
    let decoded;
    try { decoded = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { decoded = new TextDecoder('windows-874').decode(data); }
    return parseCsv(decoded);
  }
  if (!/\.xlsx?$/i.test(file.name)) throw new Error('รองรับ CSV, TSV, XLSX และ XLS');
  const excel = await getExcelLibrary();
  const book = excel.read(data, { cellNF: true, sheets: 0, sheetRows: 5002 });
  const sheet = book.Sheets[book.SheetNames[0]];
  if (!sheet?.['!ref']) return [];
  const range = excel.utils.decode_range(sheet['!ref']);
  if (range.e.c > 99) throw new Error('รองรับไม่เกิน 100 คอลัมน์');
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  const result = [];
  for (let row = range.s.r; row <= range.e.r; row++) {
    const values = [];
    for (let column = range.s.c; column <= range.e.c; column++) {
      const cell = sheet[excel.utils.encode_cell({ r: row, c: column })];
      if (cell?.t === 'n' && excel.SSF.is_date(cell.z ?? '')) {
        const parsed = excel.SSF.parse_date_code(cell.v, { date1904 });
        values.push(parsed ? `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}` : '');
      } else {
        values.push(cell?.v ?? '');
      }
    }
    result.push(values);
  }
  return result;
}
