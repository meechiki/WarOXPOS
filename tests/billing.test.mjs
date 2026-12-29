import test from 'node:test';
import assert from 'node:assert/strict';
import {quote, studentPromoEnd} from '../src/domain/billing.mjs';
for (const [kind, grace] of [['general',10],['student',15]]) {
  test(kind+' hourly boundaries and cap',()=>{
    for(let h=1;h<=3;h++){
      const edge=(h*60+grace)*60000;
      assert.equal(quote({kind,elapsedMs:edge}).amount,h*50);
      assert.equal(quote({kind,elapsedMs:edge+1}).amount,(h+1)*50);
    }
    assert.equal(quote({kind,elapsedMs:13*3600000}).amount,200);
  });
}
test('weekday student promotion',()=>{
  const entry=Date.parse('2026-12-28T16:00:00+07:00');
  const end=studentPromoEnd(entry);
  assert.equal(end,Date.parse('2026-12-28T19:00:00+07:00'));
  for(const [offset,amount] of [[15*60000,100],[15*60000+1,150],[75*60000,150],[75*60000+1,200]]){
    assert.equal(quote({kind:'student-promo',elapsedMs:end+offset-entry,promoEndMs:end,nowMs:end+offset}).amount,amount);
  }
  assert.equal(studentPromoEnd(Date.parse('2026-12-27T16:00:00+07:00')),null);
});
