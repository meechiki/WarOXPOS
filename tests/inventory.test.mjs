import test from 'node:test';
import assert from 'node:assert/strict';
import {
  initializeInventory, consolidateInventory, saveCategory, saveProduct, setProductArchived, isSellable, makeBarcode, receiveStock, receiveCombinedStock, recordCombinedCount, transferStock, saleAvailability,
  recordInventorySale, requestAdjustment, decideAdjustment, setAdjustmentThreshold, startStockCount, finishStockCount,
  discardStockCount, inventorySummary, productStockStatus, previewProductImport, importProducts
} from '../src/domain/inventory.mjs';
import { code128Symbols } from '../src/ui/barcode.mjs';

const now = Date.parse('2026-07-13T12:00:00+07:00');
const date = '2026-07-13';
function createState() {
  return initializeInventory({
    categories: [{ id:'drink', label:'เครื่องดื่ม', account:'food' }],
    products: [{ id:'water', name:'น้ำดื่ม', barcode:'001234', category:'drink', price:20, stock:0, lowThreshold:5 }],
    salesHistory:[], members:[{memberId:'MB0001'}], sessions:{1:{tag:1}}, todaySales:900
  });
}
const products = (state,id='water') => state.products.find(item=>item.id===id);
const receiptItem = (state, overrides = {}) => ({
  productId:'water', location:'reserve', quantity:1, unit:products(state).baseUnit, factor:1, packageCost:10, ...overrides
});
const receive = (state, reference, items) => receiveStock(state,{
  id:reference, items, receivedDate:date, evidence:{name:'evidence.pdf',data:'data:application/pdf;base64,JVBERg=='},
  supplier: state.suppliers[0] ? {id:state.suppliers[0].id} : {name:'Supplier ทดสอบ',phone:'0800001234',contact:'โทร',note:'ทดสอบ'}
},'staff',now);
function move(state, reference, from,to,quantity) {
  return transferStock(state, {id:reference,from,to,items:[{productId:'water',quantity}]},'staff',now);
}
const adjustment = (state, reference, change, options = {}) => {
  const {type='correction', item = {}, ...fields} = options;
  return requestAdjustment(state,{id:reference,type,reason:'ทดสอบการปรับ',
    items:[{productId:'water',location:'front',change,...item}],...fields},'staff',now);
};
function sale(state, reference, qty, allowShort=false) {
  const line = {id:'water',kind:'product',qty,price:products(state).price};
  recordInventorySale(state,[line],{id:reference,at:now},'staff',allowShort);
  return line;
}

test('migration keeps legacy POS, membership, receipt history and opening balances stable', () => {
  const oldReceipt = {id:'POS-00010',items:[{price:13,qty:2}]};
  const state = initializeInventory({
    categories:[{id:'drink',label:'เครื่องดื่ม',account:'food'}],
    products:[{id:'water',stock:20,price:25},{id:'negative',stock:-3,price:10}],
    memberships:[{id:'MB0001'}], salesHistory:[oldReceipt], sessions:{1:{tag:1}}
  });
  assert.equal(products(state).stock,20);
  assert.equal(products(state).reserveStock,0);
  assert.equal(state.stockLots[0].quantity,20);
  assert.equal(state.stockMovements[0].change,20);
  assert.equal(state.stockDiscrepancies[0].quantity,-3);
  assert.equal(state.stockMovements[1].referenceId,'OPEN-negative');
  assert.equal(state.salesHistory[0],oldReceipt);
  assert.equal(state.sessions[1].tag,1);
  assert.equal(state.memberships[0].id,'MB0001');
  assert.equal(initializeInventory(JSON.parse(JSON.stringify(state))).stockMovements.length,2);
});

test('staff manage catalog, categories, prices, stock units and unique barcodes with an audit trail', () => {
  const state = createState();
  const category = saveCategory(state,{label:'การ์ด',account:'boardgame',sortOrder:0},'staff',now);
  const barcode = makeBarcode(state);
  const data = {sku:'A01', name:'การ์ดทดสอบ', barcode, category:category.id, baseUnit:'ซอง',
    lowThreshold:3, price:'25.50', expiryAlertDays:5, conversions:[{unit:'กล่อง',factor:12}]};
  const product = saveProduct(state,data,'staff',now);
  assert.equal(product.price,25.5);
  assert.equal(product.stock,0);
  assert.match(barcode,/^WO[A-F0-9]{8}$/);
  assert.deepEqual(code128Symbols('AB'),[104,33,34,102,106]);
  assert.throws(()=>saveProduct(state,{...data,sku:'A02',barcode:barcode.toLowerCase()},'staff',now),/บาร์โค้ดซ้ำ/);
  assert.throws(()=>saveProduct(state,{...data,barcode:'X'},'staff',now),/SKU ซ้ำ/);
  saveProduct(state,{...data,editId:product.id,price:'30',isActive:false},'staff',now+1);
  assert.equal(state.inventoryAudit.at(-1).before.price,25.5);
  assert.equal(state.inventoryAudit.at(-1).after.price,30);
  assert.equal(state.inventoryAudit.at(-1).actor,'staff');
  saveCategory(state,{id:category.id,label:'การ์ดเกม',account:'boardgame',sortOrder:2,isActive:false},'staff',now);
  assert.equal(state.categories.at(-1).label,'การ์ดเกม');
  assert.equal(product.category,category.id);
  assert.equal(product.isActive,false);
});

test('multi-line receiving converts cases, stores supplier/evidence and calculates weighted-average cost', () => {
  const state = createState();
  saveProduct(state,{...products(state),editId:'water',conversions:[{unit:'ลัง',factor:24}]},'staff',now);
  receive(state,'REC-one',[receiptItem(state,{quantity:20,packageCost:10,location:'front'})]);
  const second = receive(state,'REC-two',[receiptItem(state,{quantity:24,packageCost:12}),receiptItem(state,{quantity:6,packageCost:12})]);
  assert.equal(second.items.length,2);
  assert.equal(second.totalCost,360);
  assert.equal(products(state).averageCost,11.2);
  assert.equal(products(state).stock+products(state).reserveStock,50);
  assert.equal(second.evidence.name,'evidence.pdf');
  assert.equal(state.suppliers[0].phone,'0800001234');
  const third = receive(state,'REC-three',[receiptItem(state,{quantity:3,unit:'ลัง',factor:24,packageCost:240,expiryDate:'2026-07-20'})]);
  assert.equal(third.items[0].baseQuantity,72);
  assert.equal(products(state).reserveStock,102);
  assert.equal(state.stockLots.at(-1).expiryDate,'2026-07-20');
  assert.throws(()=>receive(state,'REC-three',[receiptItem(state)]),/บันทึกแล้ว/);
  saveProduct(state,{...products(state),editId:'water',conversions:[{unit:'ลัง',factor:12}]},'owner',now+10);
  assert.equal(third.items[0].factor,24);
  assert.throws(()=>receive(state,'REC-stale',[receiptItem(state,{unit:'ลัง',factor:24})]),/หน่วยรับสินค้าเปลี่ยน/);
});

test('transfers maintain total quantity, lot dates, cost and revenue in both directions', () => {
  const state = createState();
  receive(state,'REC',[receiptItem(state,{quantity:14,expiryDate:'2026-07-20'})]);
  move(state,'TRF-1','reserve','front',7);
  assert.equal(products(state).stock,7);
  assert.equal(products(state).reserveStock,7);
  assert.equal(state.stockLots.find(lot=>lot.location==='front').expiryDate,'2026-07-20');
  move(state,'TRF-2','front','reserve',3);
  assert.equal(products(state).stock,4);
  assert.equal(products(state).reserveStock,10);
  assert.equal(products(state).averageCost,10);
  assert.equal(state.todaySales,900);
  assert.throws(()=>move(state,'TRF-3','front','reserve',5),/ต้นทางไม่พอ/);
  assert.equal(products(state).stock + products(state).reserveStock,14);
  assert.deepEqual(state.stockMovements.slice(-2).map(entry=>[entry.type,entry.change]),[['transferOut',-3],['transferIn',3]]);
});

test('only confirmed physical sales create movements, freeze unit cost and allow acknowledged negative stock', () => {
  const state = createState();
  assert.throws(()=>sale(state,'POS-1',2),/คำเตือน/);
  assert.equal(state.stockMovements.length,0);
  for (const kind of ['service','membership']) recordInventorySale(state,[{id:kind,kind,qty:1}],{id:kind,at:now},'staff',false);
  assert.equal(state.stockMovements.length,0);
  const item = sale(state,'POS-1',2,true);
  assert.equal(products(state).stock,-2);
  assert.equal(item.unitCost,0);
  assert.equal(state.stockDiscrepancies.length,1);
  assert.equal(state.stockMovements.at(-1).id,item.stockMovementId);
  assert.throws(()=>sale(state,'POS-1',2,true),/บันทึกแล้ว/);
  receive(state,'REC',[receiptItem(state,{quantity:4,location:'front',packageCost:20})]);
  assert.equal(products(state).stock,2);
  assert.equal(state.stockLots.at(-1).quantity,2);
  assert.equal(products(state).averageCost,0);
  assert.ok(state.stockDiscrepancies.some(entry=>entry.reason.includes('คงราคาทุนเดิม')));
  receive(state,'REC-after',[receiptItem(state,{quantity:2,location:'front',packageCost:20})]);
  assert.equal(products(state).averageCost,10);
  assert.equal(item.unitCost,0);
  assert.equal(item.price,20);
});

test('FEFO consumes the earliest eligible lot and refuses a sale requiring known expired stock', () => {
  const state = createState();
  receive(state,'REC',[
    receiptItem(state,{location:'front',quantity:2,expiryDate:'2026-07-12'}),
    receiptItem(state,{location:'front',quantity:2,expiryDate:'2026-07-18'}),
    receiptItem(state,{location:'front',quantity:1,expiryDate:'2026-07-14'})
  ]);
  assert.equal(inventorySummary(state,date).expiring,1);
  assert.equal(inventorySummary(state,date).expired,1);
  assert.equal(inventorySummary(state,date).low,1);
  assert.equal(saleAvailability(state,products(state),4,date).blocked,true);
  assert.throws(()=>sale(state,'POS-1',4,true),/ล็อตหมดอายุ/);
  sale(state,'POS-2',1);
  assert.equal(state.stockMovements.at(-1).lots[0].expiryDate,'2026-07-14');
  assert.equal(state.stockLots.find(lot=>lot.expiryDate==='2026-07-12').quantity,2);
  move(state,'TRF','front','reserve',4);
  assert.equal(productStockStatus(state,products(state),date).refill,true);
});

test('approval uses configured threshold only, with role gates, rejection and immutable decisions', () => {
  const state = createState();
  receive(state,'REC',[receiptItem(state,{quantity:10,location:'front'})]);
  assert.equal(state.inventorySettings.adjustmentThreshold,null);
  const pending = adjustment(state,'A1',-1,{type:'damage'});
  assert.equal(pending.status,'pending');
  assert.equal(products(state).stock,10);
  assert.throws(()=>decideAdjustment(state,'A1',true,'','staff',now),/ไม่มีสิทธิ์/);
  assert.throws(()=>decideAdjustment(state,'A1',false,'','manager',now),/เหตุผล/);
  decideAdjustment(state,'A1',false,'ยังต้องตรวจสอบ','manager',now);
  assert.equal(products(state).stock,10);
  assert.equal(pending.status,'rejected');
  assert.throws(()=>decideAdjustment(state,'A1',true,'','owner',now),/ดำเนินการแล้ว/);
  assert.throws(()=>setAdjustmentThreshold(state,20,'manager',now),/เฉพาะ/);
  setAdjustmentThreshold(state,20,'mee',now);
  assert.equal(adjustment(state,'A2',-2,{type:'free'}).status,'completed');
  assert.equal(products(state).stock,8);
  assert.equal(adjustment(state,'A3',-3,{type:'lost'}).status,'pending');
  const approved = decideAdjustment(state,'A3',true,'ตรวจแล้ว','manager',now);
  assert.equal(approved.decision,'approved');
  assert.equal(approved.approvedBy,'manager');
  assert.equal(products(state).stock,5);
});

test('count snapshots reject intervening sales/transfers and reconciling never overwrites movement history', () => {
  const state = createState();
  receive(state,'REC',[receiptItem(state,{quantity:10,location:'front'})]);
  const count = startStockCount(state,{id:'CNT-1',location:'all',category:'drink'},'staff',now);
  assert.equal(count.items.length,2);
  sale(state,'POS-1',1);
  assert.throws(()=>finishStockCount(state,'CNT-1',[10,0],'ทดสอบ','staff',now),/ยอดเคลื่อนไหว/);
  assert.equal(products(state).stock,9);
  discardStockCount(state,'CNT-1','staff',now);
  assert.equal(count.status,'cancelled');
  const repeat = startStockCount(state,{id:'CNT-2',location:'front',productId:'water'},'staff',now);
  finishStockCount(state,'CNT-2',[8],'ตรวจนับได้ 8','staff',now);
  assert.equal(repeat.status,'pending');
  assert.equal(products(state).stock,9);
  decideAdjustment(state,repeat.adjustmentId,true,'ตรวจแล้ว','manager',now);
  assert.equal(repeat.status,'completed');
  assert.equal(products(state).stock,8);
  assert.equal(state.stockMovements.at(-1).type,'count');
  assert.equal(state.stockMovements.filter(row=>row.type==='sale').length,1);
});

test('expired adjustments must identify an expired lot and physical returns reference a sale with a quantity cap', () => {
  const state = createState();
  receive(state,'REC',[receiptItem(state,{quantity:2,location:'front',expiryDate:'2026-07-12'}),
    receiptItem(state,{quantity:5,location:'front',expiryDate:'2026-07-18'})]);
  setAdjustmentThreshold(state,100,'owner',now);
  assert.throws(()=>adjustment(state,'A1',-2,{type:'expired'}),/ล็อตที่หมดอายุ/);
  const lot = state.stockLots.find(entry => entry.expiryDate==='2026-07-12');
  assert.equal(adjustment(state,'A1',-2,{type:'expired',item:{lotId:lot.id}}).status,'completed');
  assert.equal(lot.quantity,0);
  const line = sale(state,'POS-1',2);
  assert.equal(adjustment(state,'A2',1,{type:'return',relatedId:line.stockMovementId}).status,'completed');
  assert.equal(products(state).stock,4);
  assert.equal(state.stockLots.at(-1).expiryDate,'2026-07-18');
  assert.throws(()=>adjustment(state,'A3',2,{type:'return',relatedId:line.stockMovementId}),/จำนวนที่ขาย/);
});

test('import previews duplicates and malformed rows, writes opening movements and never overwrites existing data', () => {
  const state = createState();
  const mapping = {id:0,sku:1,barcode:2,name:3,category:4,price:5,averageCost:6,stock:7,reserveStock:8,baseUnit:9,conversions:10,lowThreshold:11};
  const rows = [
    ['soda','S1','009998','โซดาทดสอบ','drink','25','8','2','12','ขวด','ลัง=12','3'],
    ['water','D1','008888','ซ้ำ','drink','20','','','','ขวด','',''],
    ['dup','S2','009998','บาร์โค้ดซ้ำ','drink','25','','','','ขวด','',''],
    ['wrong','W','000001','หมวดผิด','missing','25','','','','ขวด','','']
  ];
  const preview = previewProductImport(state,rows,mapping);
  assert.deepEqual(preview.map(row=>Boolean(row.error)),[false,true,true,true]);
  assert.equal(state.products.length,1);
  importProducts(state,'IMP-1',rows,mapping,'staff',now,preview);
  assert.equal(products(state,'soda').stock,2);
  assert.equal(products(state,'soda').reserveStock,12);
  assert.equal(products(state,'soda').averageCost,8);
  assert.equal(products(state).stock,0);
  assert.equal(state.stockMovements.filter(row=>row.type==='opening').length,2);
  assert.equal(state.inventoryImports[0].rejected,3);
  assert.equal(inventorySummary(state,date).value,112);
  assert.throws(()=>importProducts(state,'IMP-1',rows,mapping,'staff',now),/บันทึกแล้ว/);
});

test('consolidation preserves history, lot expiry and total while allowing a sale from old reserve stock', () => {
  const state = createState();
  sale(state, 'POS-BEFORE', 3, true);
  receive(state, 'REC-RESERVE', [receiptItem(state, { quantity: 8, expiryDate: '2026-07-20' })]);
  const history = structuredClone(state.stockMovements);
  const lotId = state.stockLots[0].id;
  consolidateInventory(state);
  assert.deepEqual(state.stockMovements.slice(0, history.length), history);
  assert.equal(products(state).stock, 5);
  assert.equal(products(state).reserveStock, 0);
  assert.equal(state.stockLots[0].id, lotId);
  assert.equal(state.stockLots[0].expiryDate, '2026-07-20');
  assert.equal(state.stockLots[0].quantity, 5);
  const savedState = JSON.stringify(state);
  consolidateInventory(state);
  assert.equal(JSON.stringify(state), savedState);
  const paid = sale(state, 'POS-COMBINED', 4);
  assert.equal(products(state).stock, 1);
  assert.ok(paid.stockMovementId);
});

test('simple receiving takes an actual date, store, item and quantity without assuming a purchase cost', () => {
  const state = consolidateInventory(createState());
  receive(state, 'REC-KNOWN', [receiptItem(state, { quantity: 4, packageCost: 10, location: 'front' })]);
  const receipt = receiveCombinedStock(state, {
    id: 'REC-SIMPLE', source: 'Makro', receivedDate: '2026-07-12',
    items: [{ productId: 'water', quantity: 3 }]
  }, 'staff', now);
  assert.equal(receipt.receivedDate, '2026-07-12');
  assert.equal(receipt.supplierName, 'Makro');
  assert.equal(receipt.items[0].baseQuantity, 3);
  assert.equal(receipt.totalCost, null);
  assert.equal(products(state).averageCost, 10);
  assert.equal(state.stockMovements.at(-1).unitCost, null);
  assert.equal(products(state).stock, 7);
  receiveCombinedStock(state, { id: 'REC-AGAIN', source: 'makro', items: [{ productId: 'water', quantity: 1 }] }, 'staff', now);
  assert.equal(state.suppliers.filter(supplier => supplier.name === 'Makro').length, 1);
});

test('combined counts reject stale stock, preserve staff approval rules, and let approvers confirm directly', () => {
  const state = consolidateInventory(createState());
  const count = (id, counted, role, before = products(state).stock, version = products(state).stockVersions.front) =>
    recordCombinedCount(state, { id, productId: 'water', counted, before, version }, role, now);
  assert.throws(() => count('STALE', 6, 'owner', 1), /ยอดเคลื่อนไหว/);
  assert.equal(state.stockCounts.length, 0);
  assert.equal(count('DRAFT', 4, 'staff').status, 'pending');
  assert.equal(products(state).stock, 0);
  assert.equal(count('OWNER', 5, 'owner').status, 'completed');
  assert.equal(products(state).stock, 5);
  assert.equal(state.stockAdjustments.at(-1).approvedBy, 'owner');
});

test('archive and restore preserve the product, barcode, movements and sale history', () => {
  const state = createState();
  receive(state, 'REC-ARCHIVE', [receiptItem(state, { quantity: 8, location: 'front' })]);
  const item = products(state);
  setProductArchived(state, item.id, true, 'staff', now);
  assert.equal(isSellable(state, item), false);
  assert.equal(item.stock, 8);
  assert.equal(item.barcode, '001234');
  assert.throws(() => sale(state, 'POS-ARCHIVED', 1), /ปิดการขาย/);
  assert.equal(state.stockMovements.length, 1);
  assert.equal(state.inventoryAudit.at(-1).after.isArchived, true);
  setProductArchived(state, item.id, false, 'manager', now);
  assert.equal(isSellable(state, item), true);
});

test('batch stock counts validate all scanned rows and apply the approval threshold to the whole count', () => {
  const state = createState();
  const second = saveProduct(state, { name:'ชา', sku:'TEA', barcode:'0020', category:'drink',
    price:15, baseUnit:'ชิ้น', lowThreshold:0, expiryAlertDays:7 }, 'owner', now);
  receiveCombinedStock(state, { id:'ITEMS', receivedDate:date, source:'ร้านทดสอบ', items:[
    { productId:'water', quantity:3, unit:products(state).baseUnit, factor:1, packageCost:10 },
    { productId:second.id, quantity:2, unit:second.baseUnit, factor:1, packageCost:10 }
  ] }, 'owner', now);
  setAdjustmentThreshold(state, 15, 'owner', now);
  const row = (product, counted) => ({ productId:product.id, before:product.stock,
    version:product.stockVersions.front, counted });
  const items = [row(second,3), row(products(state),4)];
  assert.throws(() => recordCombinedCount(state,{id:'BAD-DUP',items:[items[0],items[0]]},'staff',now),/เพียงครั้งเดียว/);
  assert.throws(() => recordCombinedCount(state,{id:'BAD-STALE',items:[items[0],{...items[1],version:-1}]},'staff',now),/มียอดเคลื่อนไหว/);
  assert.throws(() => recordCombinedCount(state,{id:'BAD-BLANK',items:[items[0],{...items[1],counted:''}]},'staff',now),/จำนวนตรวจนับ/);
  assert.equal(state.stockCounts.length,0);
  const count = recordCombinedCount(state,{id:'COUNT-BATCH',items},'staff',now);
  assert.equal(count.status,'pending');
  assert.equal(count.items.length,2);
  assert.deepEqual([second.stock, products(state).stock],[2,3]);
  decideAdjustment(state,count.adjustmentId,true,'','manager',now);
  assert.equal(count.status,'completed');
  assert.deepEqual([second.stock, products(state).stock],[3,4]);
});
