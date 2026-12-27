import {it,expect} from 'vitest';
import {monthlyPlan} from '../services/revenuePlan.js';
const start=new Date('2026-01-01T00:00:00+05:30');
const cash=(amountRupees:number,date:string)=>({amountRupees,collectedAt:new Date(date)});
it('shares a January shortfall across eleven months, then recalculates after February',()=>{
  const deposits=[cash(890000,'2026-01-24'),cash(810000,'2026-02-14')];
  const feb=monthlyPlan(start,'2026-12',12000000,0,deposits,new Date('2026-02-20'));
  expect(feb.rows.slice(1).every(r=>r.goal===1010000)).toBe(true);
  const march=monthlyPlan(start,'2026-12',12000000,0,deposits,new Date('2026-03-02'));
  expect(march.rows[1].goal).toBe(1010000);
  expect(march.rows.slice(2).every(r=>r.goal===1030000)).toBe(true);
});
it('keeps rounding in paise, respects IST cutoff and freezes year-end totals',()=>{
  const deposits=[cash(2,'2026-01-31T18:30:00Z'),cash(100,'2026-04-01')];
  const plan=monthlyPlan(start,'2026-03',101,1,deposits,new Date('2026-04-05'));
  expect(plan.rows.map(r=>r.actual)).toEqual([0,2,0]);
  expect(plan.rows.map(r=>r.goal)).toEqual([33.34,50,98]);
  expect(plan.closed).toBe(true);
  expect(plan.achieved).toBe(3);
});
it('credits a surplus and stops allocating once the target is met',()=>{
  const plan=monthlyPlan(start,'2026-03',300,0,[cash(160,'2026-01-19'),cash(150,'2026-02-03')],new Date('2026-03-05'));
  expect(plan.rows.map(r=>r.goal)).toEqual([100,70,0]);
  expect(plan.gap).toBe(0);
});
