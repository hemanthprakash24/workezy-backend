// Calendar boundaries use IST. All allocations are in paise until presentation.
export const localMonth=(date:Date)=>new Date(date.getTime()+19800000).toISOString().slice(0,7);
export function monthsFrom(anchor:Date){
  const date=new Date(anchor.getTime()+19800000);
  return Array.from({length:12},(_,i)=>new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+i,1)).toISOString().slice(0,7));
}
export function monthlyPlan(anchor:Date,end:string,target:number,opening:number,receipts:{amountRupees:number,collectedAt:Date}[],now=new Date()){
  const months=monthsFrom(anchor);
  if(!months.includes(end))throw new Error('Invalid plan end');
  months.splice(months.indexOf(end)+1);
  const current=localMonth(now);
  const totals=new Map<string,number>();
  for(const r of receipts){
    if(r.collectedAt<=anchor||r.collectedAt>now)continue;
    const m=localMonth(r.collectedAt);
    totals.set(m,(totals.get(m)||0)+Math.round(100*r.amountRupees));
  }
  let balance=Math.max(0,(target-opening)*100),received=0;
  const rows=months.map((month,i)=>{
    const left=months.length-i;
    const goal=Math.ceil(balance/left);
    const actual=totals.get(month)||0;
    received+=actual;
    // Only closed months redistribute. Today's receipts reduce the open gap only.
    balance=Math.max(0,balance-(month<current?actual:goal));
    return {month,goal:goal/100,actual:actual/100,variance:(actual-goal)/100,state:month<current?'Closed':month===current?'Current':'Planned'};
  });
  const achieved=opening+received/100;
  return {end,rows,closed:current>end,received:received/100,achieved,target,gap:Math.max(0,Math.round((target-achieved)*100)/100),percent:Math.round(achieved*1000/target)/10};
}
