export type Review = {
  severity: 'informational' | 'recommended' | 'critical';
  field: 'employment' | 'dates' | 'experience' | 'education' | 'skills' | 'source';
  question: string;
  line?: number;
  source?: string;
};
type Job = {employment:boolean; company:string; role:string; type:string; months:number|null;
  conflict:boolean; start:string|null; end:string|null; source:{line:number;text:string}[]};

// Distinguish claims in summaries from dated employment.
export function reviewHistory(entries:Job[],reported:string|null,total:number,missing:boolean){
  const review:Review[]=[];
  for(const row of entries){
    if(!row.employment) continue;
    const line=row.source[0].line;
    const source=row.source[0].text;
    if(row.conflict || row.months===null && (row.start||row.end)){
      review.push({severity:row.conflict?'critical':'recommended',field:'dates',line,source,
        question:'When did you start and finish this position?'});
    } else if(row.months===null && !['training','internship','academic'].includes(row.type)){
      review.push({severity:'recommended',field:'dates',line,source,question:'Can you add the dates for this position?'});
    }
    if(!row.role || !row.company)review.push({severity:'recommended',field:'employment',line,source,
      question:'Which organisation did you work for, and what was your job title?'});
  }
  const stated=Number.parseFloat(reported||'0')*12;
  const difference=stated-total;
  const trainingOnly=entries.some(e=>e.employment) && entries.every(e=>!e.employment||['internship','training','academic'].includes(e.type));
  if(trainingOnly && stated>0 && !total){
    review.push({severity:'recommended',field:'experience',question:'We found only internships or training. Have you also held a professional position?'});
  }else if(missing || stated>0 && !total){
    review.push({severity:'critical',field:'experience',question:'We could not establish your work history. Please enter your total professional experience.'});
  }else if(reported && (reported.endsWith('+')?difference>0:Math.abs(difference)>0.001)){
    const rounded=Math.abs(difference)<=(reported.includes('.')?1:6);
    review.push({severity:rounded || difference<0?'informational':'recommended',field:'experience',
      question:'Your summary reports '+reported+' years. Dated roles cover '+total+' months without counting overlaps. Does your total need updating?'});
  }
  return review;
}

export function independentlyCount(rows:(Job & {interval:number[]|null})[]){
  const months=new Set<number>();
  let lower=0;
  for(const r of rows){
    if(!r.employment || ['internship','training','personal','academic'].includes(r.type) || r.conflict)continue;
    if(!r.interval){lower=Math.max(lower,r.months||0);continue}
    const [start,end]=r.interval;
    if(!Number.isInteger(start)||!Number.isInteger(end)||end-start>2400||end<start)throw Error('Invalid employment span');
    for(let i=start;i<end;i++)months.add(i);
  }
  return Math.max(months.size,lower);
}
