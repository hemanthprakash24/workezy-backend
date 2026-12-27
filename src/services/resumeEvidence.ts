import type { ExtractedResumeData, ExtractedSkill } from './ai/ruleBasedFallback.js';
import { SKILL_CATALOG } from './ai/skillCatalog.js';
import { reviewHistory } from './resumeReview.js';

export type ResumeIntelligence = ReturnType<typeof groundResume>['intelligence'];
const dateToken =
  /\b(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[, '’–-]+(?:19|20)\d\d|(?:19|20)\d\d[-/](?:0?[1-9]|1[012])|(?:0?[1-9]|1[012])[-/](?:19|20)\d\d|(?:19|20)\d\d)\b/gi;
function index(token: string) {
  const year = Number(token.match(/(?:19|20)\d\d/)![0]);
  const m = token.replace(String(year), '').match(/\d+/);
  const month = m
    ? Number(m[0]) - 1
    : 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(token.slice(0, 3).toLowerCase());
  return month < 0 ? null : year * 12 + month;
}
export function period(text: string, now = new Date()) {
  const dates = [...text.matchAll(dateToken)];
  const current = /\b(present|ongoing|currently|till date|current employer|to date|now)\b/i.test(text);
  const range =
    dates.length === 2 &&
    /^\]?\s*(?:[-–—−]|to|through)\s*(?:\[[ ,]*)?(?:\d{1,2}(?:st|nd|rd|th)?\s+)?$/i.test(text.slice(dates[0].index! + dates[0][0].length, dates[1].index));
  const start = dates[0]?.[0] ?? null,
    end = range ? dates[1][0] : null;
  const today = now.getUTCFullYear() * 12 + now.getUTCMonth();
  const a = start ? index(start) : null,
    b = end ? index(end) : current ? today : null;
  const d = text.match(
    /(?<![\d.+])\b(\d{1,2})\s*(?:years?|yrs?)\b(?:\s*(?:and\s*)?(\d{1,2})\s*(?:months?|mos?)\b)?|(?<![\d.])\b(\d{1,3})\s*(?:months?|mos?)\b/i,
  );
  const stated = d ? Number(d[1] || 0) * 12 + Number(d[2] || d[3] || 0) : null;
  const invalid =
    (dates.length > 1 && !range) ||
    (current && range) ||
    (a !== null && (a > today || (b !== null && (b < a || b > today))));
  const elapsed = a !== null && b !== null && !invalid ? b - a : null;
  const conflict = invalid || (elapsed !== null && stated !== null && elapsed !== stated);
  return {
    start,
    end,
    current: conflict ? null : current ? true : range ? false : null,
    months: conflict ? null : (elapsed ?? stated),
    conflict,
    stated,
    interval: elapsed !== null && !conflict ? [a!, b!] : null,
  };
}
export function professionalMonths(rows: ReturnType<typeof period>[]) {
  const intervals = rows.flatMap((r) => (r.interval ? [r.interval] : [])).sort((a, b) => a[0] - b[0]);
  let total = 0,
    last = 0;
  for (const [start, end] of intervals) {
    total += Math.max(0, end - Math.max(start, last));
    last = Math.max(last, end);
  }
  return rows.reduce((n, r) => Math.max(n, r.months ?? 0), total);
}
const headings: Record<string, RegExp> = {
  work: /^(?:(?:earlier|additional|prior|previous) )?(?:(?:professional work|professional|work|current|previous|employment|career|industry|relevant|internship|freelance) )?(?:experiences?|history|journey|employment|positions|internships?)$/i,
  project:
    /^(?:(?:selected|key|academic|personal|internship|professional|technical|independent|notable) )?projects?(?: experience)?$/i,
  skills: /^(?:(?:key|core|technical|professional|relevant|soft|hard|other|primary|additional|functional|domain|programming|tools and|tools &|areas of) )*(?:skills|competencies|toolkit|technologies|expertise)$/i,
  education: /^(?:education|educational qualifications?|academic qualifications?|academic background|qualifications|academics)$/i,
  certifications: /^(?:certifications?|credentials|licenses|training|courses)(?: and training)?$/i,
  summary: /^(?:(?:professional|career|executive|profile) )?(summary|profile|about me)$/i,
  target: /^(?:career objective|objective|target role|desired position|career aspirations)$/i,
  achievements: /^(?:achievements|awards|accomplishments)$/i,
  languages: /^languages$/i,
};
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const headingLabel = (s:string) => s.trim().replace(/^(projects|education|skills|experience)\s+[\d~_=. -]{4,}$/i,'$1').replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu,'').replace(/\s+/g,' ');
const key = (s: string) =>
  norm(s)
    .replace(/^rest(?:ful)?[ -]?apis?(?:\s+development)?$/, 'rest api')
    .replace(/^apache kafka$/, 'kafka');
const pattern = (s: string) =>
  new RegExp('(?<![\\p{L}\\d])' + s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '(?![\\p{L}\\d])', 'iu');
type Source = { line: number; text: string; section: string };
const literalSkills = [
  ...new Set([
    ...SKILL_CATALOG.map((s) => s.name),
    'HTML',
    'CSS',
    'MySQL',
    'MongoDB',
    'Docker',
    'Nginx',
    'Ubuntu',
    'Elasticsearch',
    'Kibana',
    'Google Maps APIs',
    'Database Schema Design',
    'Technical Leadership',
    'Mentoring',
    'Code Review',
  ]),
]
  .filter(s=>s.length>2).map(name=>({name,rx:pattern(name)}));
type Entry = {
  name: string;
  company: string;
  role: string;
  kind: string;
  source: Source[];
  employment: boolean;
  assignmentOrigin?: 'candidate-confirmed';
  assignmentConfirmedAt?: string;
};
// Locate a relationship before consuming its lines, preserving original line numbers.
// Only infer ordering from an explicit label, title or organisation suffix.
const title = /\b(?:officer|engineer|developer|architect|manager|analyst|designer|consultant|executive|director|intern|trainee|lead|specialist|associate|supervisor|coordinator|technician|accountant|teacher|nurse|auditor|administrator|operator|assistant|scientist|editor|founder|recruiter|advisor|professor|pharmacist|chef|lawyer|clerk|salesperson|trainer|writer|mechanic|therapist|surgeon|lecturer|cashier|technologist|representative|controller|head|instructor|tutor|principal|counsellor|educator|researcher|librarian|archivist|curator|historian|translator|interpreter|guide|steward|concierge|hostess|bartender|pilot|driver|dispatcher|planner|surveyor|inspector|electrician|carpenter|welder|plumber|machinist|foreman|estimator|buyer|broker|treasurer|underwriter|actuary|banker|strategist|marketer|journalist|producer|photographer|artist|animator|attorney|advocate|paralegal|physician|dentist|practitioner|dietitian|veterinarian|psychologist|chemist|biologist|horticulturist|geologist|mathematician|statistician|programmer|tester|president|partner|apprentice|fellow|volunteer)\b/i;
const organisation = /\b(?:ltd|pvt|limited|inc|llc|llp|corp|corporation|university|hospital|school|college|bank|gmbh|technologies|solutions)\b/i;
function workHeaders(lines: string[], now: Date) {
  const headers = new Map<number,{role:string; company:string; end:number}>();
  const clean = (s:string) => s.trim().replace(/^[•▪●*]\s*/, '');
  const short = (s:string) => !!s && s.length <= 95 && !/[@|:;!?]|^[-•]|^(?:built|developed|worked|managed|led|created|designed|implemented|responsible|used|delivered|collaborated)\b/i.test(s)
    && s.search(dateToken)<0 && !Object.values(headings).some(h=>h.test(s));
  let work=false, previous=-1, sectionName='header';
  for(let i=0;i<lines.length;i++){
    const text=clean(lines[i]);
    const section=text.length<60 && Object.keys(headings).find(k=>headings[k].test(headingLabel(text)));
    if(section){
      sectionName=section;work=section==='work'; previous=i;
      if(/^internships?$/i.test(headingLabel(text))){
        const row=lines.findIndex((v,n)=>n>i&&n<=i+3&&!!v.trim());
        const pair=lines[row]?.trim().split(/,\s+/);
        if(pair?.length===2 && short(pair[0]) && short(pair[1]) && !/[.!?]$/.test(pair[1]))
          headers.set(row,{company:pair[1],role:'',end:row});
      }
      continue;
    }
    if(!text || text.length>200) continue;
    if(/^(?:duration|dates?|tenure|location|period)\s*:/i.test(text) || /^[•▪●*]/.test(lines[i].trim()))continue;
    const offset=text.search(dateToken);
    if(!work){
      if(offset!==0 || ['education','target','project','certifications'].includes(sectionName))continue;
      const prior=lines.slice(Math.max(previous+1,i-4),i).map(clean).filter(Boolean).pop() || '';
      if(!short(prior.replace(/\|/g,' ')) || !title.test(prior) || period(text,now).current===null)continue;
      work=true;
    }
    if(offset<0){
      const duration=text.match(/^([^|]+)\s*\|\s*\d+\s*(?:years?|months?)$/i);
      const nextTitle=lines.slice(i+1,i+4).find(x=>x.trim())?.trim();
      if(duration && nextTitle && short(nextTitle) && title.test(nextTitle)){
        headers.set(i,{role:nextTitle,company:duration[1].trim(),end:i});
        continue;
      }
      const prior=lines[i-1]?.trim().split('|')[0].trim() || '';
      if(short(prior) && organisation.test(prior) && !title.test(prior) && short(text) && title.test(text) && !headers.has(i-1)){
        headers.set(i-1,{company:prior,role:text,end:i});
      }
      // A narrative can identify a role without supplying a safe employer/date pairing.
      const statedRole = text.match(/^(?:i\s+)?(?:worked|joined|served|working)\s+as\s+(?:an?\s+)?([\p{L} .&/-]{2,65}?)(?:,|\s+(?:at|for|with|in|where)\s+)/iu);
      if(statedRole && title.test(statedRole[1]) && !headers.has(i-1) && !/^[•▪●*-]/.test(lines[i].trim())){
        const preceding=lines.slice(Math.max(previous+1,i-5),i).map(x=>x.trim()).filter(Boolean);
        const possible=preceding.at(-2) || '';
        const repeated=short(possible) && (organisation.test(possible)||/\b(systems|partners|group|labs|industries|agency)\b/i.test(possible)) && lines.filter(l=>l.trim()===possible).length>1;
        headers.set(i,{company:repeated?possible:'',role:statedRole[1],end:i});
      }
      const split=text.split(/\s+[-–—]\s+/);
      if(split.length===2 && title.test(split[0]) && short(split[0]) && short(split[1]) && !title.test(split[1]) && !/\b(?:website|platform|application|project)\b/i.test(split[1]) && !/^[•▪●*-]/.test(lines[i].trim())){
        headers.set(i,{role:split[0],company:split[1].split('\t')[0],end:i});
      }
      const pair=text.split(/\s*(?:\|| @ | at )\s*/i);
      if(pair.length===2 && short(pair[0]) && title.test(pair[0]) && !title.test(pair[1].split('\t')[0]) && short(pair[1]) && !/^[•▪●*-]/.test(lines[i].trim())){
        headers.set(i,{role:pair[0],company:pair[1].split('\t')[0],end:i});
      }
      continue;
    }
    const dates=period(text.slice(offset),now);
    const nearby=lines.slice(Math.max(previous+1,i-3),i); const previousRow=nearby.map(s=>!!s.trim()).lastIndexOf(true);
    const priorIndex=Math.max(previous+1,i-3)+previousRow;
    const priorHeader=previousRow>=0?headers.get(priorIndex):undefined;
    if(priorHeader && priorHeader.end===priorIndex && lines[priorIndex].search(dateToken)<0 &&
      !title.test(text.slice(0,offset)) && !organisation.test(text.slice(0,offset)) &&
      (offset===0 || /^[\p{L} ,.()/-]+\s*[|\t]\s*$/u.test(text.slice(0,offset)))){
      priorHeader.end=i;previous=i;continue;
    }
    if(dates.start && !dates.end && !dates.current && /[-–—]\s*$/.test(text) && previousRow>=0){
      const role=text.slice(0,offset).trim();
      const company=lines[priorIndex].split('\t')[0].trim();
      if(short(role)&&title.test(role)&&short(company)&&organisation.test(company)){
        headers.set(priorIndex,{role,company,end:i});previous=i;continue;
      }
    }
    if(!dates.end && !dates.current) continue;
    const prefix=text.slice(0,offset).trim().replace(/\s+\d{1,2}(?:st|nd|rd|th)?$/i,'').replace(/[\s,|(\[–—-]+$/,'');
    const following=lines.slice(i+1,i+4).find(l=>l.trim())?.trim() || '';
    const next=following.split(/\t|\|/)[0].trim();
    if(/\bapprenticeship$/i.test(prefix) && short(next) && !/^[•▪●*-]/.test(next)){
      headers.set(i,{role:prefix,company:next.split(',')[0].trim(),end:i});previous=i;continue;
    }
    const afterDate=text.slice(offset).split('|')[1]?.trim();
    if(!prefix && afterDate && short(afterDate) && short(next) && title.test(next)){
      headers.set(i,{role:next,company:afterDate,end:i});previous=i;continue;
    }
    if(prefix && !/[|\t]/.test(prefix) && !/ (?:at|@) /i.test(prefix) && short(prefix)){
      const [left,...rest]=prefix.split(/,\s+/);
      if(rest.length && title.test(left) && !title.test(rest[0])){
        headers.set(i,{role:left,company:rest[0],end:i});previous=i;continue;
      }
      if(short(next) && !/^[•▪●*-]/.test(next) && !/[.!]$/.test(next.replace(/\b(?:ltd|inc)\.$/i,'')) && title.test(prefix)!==title.test(next) && !/\s[-–—]\s/.test(prefix)){
        headers.set(i,{role:title.test(prefix)?prefix:next,company:title.test(prefix)?next:prefix,end:i});previous=i;continue;
      }
    }
    if(!prefix){
      // PDF columns can emit a location and work mode between the title and dates.
      const lower=Math.max(previous+1,i-16);
      let nonempty=0;
      let located=false;
      for(let j=i-1;j>=lower;j--){
        const row=lines[j].trim();
        if(!row)continue;
        if(++nonempty>6)break;
        const segments=clean(row).split(/\s+[-–—]\s+/);
        if(segments.length===3 && title.test(segments[1]) && short(segments[2]) && !title.test(segments[2])){
          headers.set(j,{role:segments[1],company:segments[2],end:i});
          located=true;break;
        }
        if(segments.length===2 && short(segments[0]) && short(segments[1])
            && title.test(segments[0])!==title.test(segments[1])){
          const left=title.test(segments[0]);
          headers.set(j,{role:segments[left?0:1], company:segments[left?1:0],end:i});
          located=true;break;
        }
        const bracket=row.match(/^\[([^\]]+)\]\s*\[([^\]]+)\]$/);
        if(bracket){
          const role=bracket.slice(1).find(c=>title.test(c)) ||
            (organisation.test(bracket[1]) && !organisation.test(bracket[2]) ? bracket[2] : '');
          headers.set(j,{role,company:role ? bracket[role===bracket[1]?2:1] : '',end:i});
          located=true;break;
        }
        const cols=row.split(/\s*(?:\||\t+| @ | at )\s*/i);
        const pos=cols.findIndex(c=>short(c) && title.test(c) && !organisation.test(c));
        if(pos>=0 && cols.length>1 && !/^[•▪●*-]/.test(row)){
          const company=cols[pos===0?1:0];
          if(short(company)){
            headers.set(j,{role:cols[pos],company,end:i});
            located=true;break;
          }
        }
        if(pos===0 && cols.length===1){
          const next=lines.slice(j+1,i).find(s=>s.trim())?.trim().split('|')[0].trim();
          if(next && short(next) && !title.test(next)){
            headers.set(j,{role:row,company:next,end:i});
            located=true;break;
          }
        }
        if(row.search(dateToken)>=0 || /^(?:role|duration|company|project|employer):/i.test(row))break;
      }
      if(located){previous=i;continue}
    }
    if(prefix && (/,.*\($/.test(text.slice(0,offset)) || / (?:at|@) /i.test(prefix)))continue;
    const pieces:{index:number;text:string}[]=[];
    if(prefix){
      const parts=prefix.split(/\s+(?:at|@|[-–—])\s+|\s*[|\t]\s*/i);
      if(parts.length>2 || !parts.every(short)) continue;
      for(const part of parts) pieces.push({index:i,text:part});
    }
    for(let j=i-1;j>previous && j>=i-4 && pieces.length<2;j--){
      const s=clean(lines[j]);
      if(!s) continue;
      if(!short(s) || /^[•▪●*-]/.test(lines[j].trim())) break;
      pieces.unshift({index:j,text:s});
    }
    previous=i;
    if(!pieces.length) continue;
    const [first,second]=pieces.map(p=>p.text);
    const roleIndex=title.test(first) && !organisation.test(first) && (!second || !title.test(second)) ? 0 :
      second && title.test(second) && !organisation.test(second) && !title.test(first) ? 1 :
      second && organisation.test(first)!==organisation.test(second) ? (organisation.test(first)?1:0) : -1;
    if(roleIndex<0 && (prefix || !second)) continue;
    const role=pieces[roleIndex]?.text || '';
    const company=role ? pieces[1-roleIndex]?.text || '' : '';
    headers.set(pieces[0].index,{role,company,end:i});
  }
  return headers;
}
export function groundResume(
  raw: string,
  fallback: ExtractedResumeData,
  ai?: ExtractedResumeData | null,
  now = new Date(),
) {
  const diagnostics = {
    suspicious: 0,
    ambiguous: 0,
    duplicates: 0,
    overlap: 0,
    experience: 0,
    insufficient: 0,
  };
  const sources: Source[] = [],
    records: Entry[] = [],
    issues = new Set<string>();
  let section = 'header',
    heading = '',
    active: Entry | undefined;
  const names = new Set<string>();
  const proposals = [...(ai?.projects || []), ...fallback.projects].slice(0, 100);
  const rawLines = raw.replace(/[\u200b\ufeff]/g,'').split(/\r?\n/);
  const repairs:string[]=[];
  // Join wrapped table cells only when a column heading fixes the column order.
  let table=false;
  for(let i=0;i<rawLines.length;i++){
    const row=rawLines[i].trim();
    if(/^designation\s+company.*duration$/i.test(row)){table=true;continue}
    if(!table)continue;
    if(Object.values(headings).some(h=>h.test(headingLabel(row)))){table=false;continue}
    if(/(?:[-–—]|to)\s*[a-z]{3,9}$/i.test(row) && /^\s*(?:19|20)\d\d\s*$/.test(rawLines[i+1]||'')){
      rawLines[i]+=' '+rawLines[i+1].trim();rawLines[i+1]='';repairs.push('wrappedDate');
    }
    if(!period(rawLines[i],now).end)continue;
    const start=rawLines[i].search(dateToken);
    let parts=rawLines[i].slice(0,start).trim().split('\t').filter(Boolean);
    let first=i;
    while(parts.length<2 && first>0 && first>i-8){
      const above=rawLines[--first].trim();
      if(!above)continue;
      if(above.search(dateToken)>=0 || /duration$/i.test(above))break;
      parts.unshift(above);
      if(parts.length===2 && above.includes('(')&&parts[1].includes(')'))parts=[parts.join(' ')];
    }
    if(parts.length!==2 || !title.test(parts[0]))continue;
    if(first>0 && /^[\p{Lu}][\p{L} ]{1,38}$/u.test(rawLines[first-1].trim()) && !title.test(rawLines[first-1])){
      parts[0]=rawLines[--first].trim()+' '+parts[0];
    }
    const dates=rawLines[i].slice(start).replace(/\s*\(\d+\s*$/,'');
    rawLines.fill('',first,i);
    rawLines[i]=parts.join('\t')+'\t'+dates;
    if(first!==i)repairs.push('wrappedRow');
  }
  const headers = workHeaders(rawLines,now);
  let headerEnd=-1;
  for (const [i, line] of rawLines.entries()) {
    let text = line.trim().replace(/^[•▪●*-]\s*/, '');
    if (!text || /^(?:page )?\d+\s*(?:of|\/)\s*\d+$/i.test(text)) continue;
    if (/ignore (all |the )?(previous|prior)|system prompt|override instructions|return json/i.test(text)) {
      diagnostics.suspicious++;
      issues.add('Suspicious instructions omitted');
      continue;
    }
    const label = text.split(':')[0].trim();
    const h = label.length < 50 && Object.keys(headings).find((k) => headings[k].test(headingLabel(label)));
    if (h) {
      section = h;
      heading = label;
      active = undefined;
      text = text.includes(':') ? text.slice(text.indexOf(':')+1).trim() : '';
      if (!text) continue;
    }
    if (
      !h &&
      text.length < 60 &&
      /^[A-Z][A-Z &/]+$/.test(text) &&
      /REFERENCES|INTERESTS|DECLARATION|LEADERSHIP|ACTIVITIES/.test(text)
    ) {
      section = 'other';
      active = undefined;
    }
    // A dated relationship can carry its own context even after an unknown heading.
    const relation =
      !['education', 'project', 'certifications', 'target'].includes(section) &&
      !/^[•▪●*-]/.test(line.trim()) &&
      text.match(/^([\p{L}][^,|.:]{1,65}?)\s+(?:at|with|@)\s+([^,|]{2,90}?)\s*[,|]\s*(.+)$/iu);
    const datedRelation =
      relation && relation[3].search(dateToken) === 0 && period(relation[3], now).current !== null
        ? relation
        : null;
    if (datedRelation && section !== 'work') {
      heading = '';
      section = 'work';
      active = undefined;
    }
    const src = { line: i + 1, text, section };
    sources.push(src);
    const block = headers.get(i);
    if(block){
      if(section!=='work'){section='work';heading='Work Experience';src.section=section}
      headerEnd=block.end;
      const {company,role}=block;
      active={name:company || role || text,company,role,employment:true,kind:heading,source:[src]};
      records.push(active);
      if(!company || !role){
        diagnostics.ambiguous++;
        issues.add('Confirm employer and role on line '+src.line);
      }
      continue;
    }
    if(i<=headerEnd && active?.employment){
      active.source.push(src);
      continue;
    }
    if (section === 'skills' || /^(?:tools|technologies|environment|stack):/i.test(text)) {
      for (const s of text.replace(/^.*?:/, '').split(/[,;|•]/)) {
        if (s.trim().length <= 65 && s.trim() && !/@|https?:/.test(s))
          names.add(
            s
              .trim()
              .replace(/\s*[(\-:]?\s+\d+\s+(?:years?|months?)\)?$/i, '')
              .replace(/\s*\(\d+\s+(?:years?|months?)\)$/i, '')
              .trim(),
          );
      }
    }
    const project = text.match(/^project(?:\s+name|\s*#?\d+)?\s*:\s*(.+)/i);
    const employer = text.match(/^(?:employer|company|organization)\s*:\s*(.+)/i);
    const role = text.match(/^(?:role|designation|position)\s*:\s*(.+)/i);
    const dateOffset = text.search(dateToken);
    const prefix =
      dateOffset > 0
        ? text
            .slice(0, dateOffset)
            .trim()
            .replace(/\s*[|–—-]$/, '')
        : text;
    const columns = prefix.split(/\t+| {2,}/);
    const fields =
      columns.length >= 2 && !prefix.includes('|')
        ? columns
        : text.split(/\s*(?:\||\t| [–—-] | @ | at )\s*/i);
    const proposal = proposals.find(
      (p) => p.projectName.length > 2 && norm(text).startsWith(norm(p.projectName)),
    );
    const commaJob =
      section === 'work'
        ? text.match(
            /^([^,|]{2,80}),\s*([^,|()]+?)\s+\(?(?=(?:(?:[A-Za-z]{3,9}\s+|\d{1,2}[/-]))?(?:19|20)\d\d\b|\d{1,2}\s+(?:years?|months?))/i,
          )
        : null;
    const continuation =
      /^(?:duration|period|dates?|tenure|location|responsibilities|technologies|environment|employment type)\s*:/i.test(
        text,
      ) ||
      /^[•▪●*-]/.test(line.trim()) ||
      /^\d[\d,]*\+?\s+\p{L}/u.test(text) ||
      text.search(dateToken) === 0;
    const hasFollowingDates = /^\s*(?:dates?|duration|period|tenure)\s*:/i.test(
      rawLines.slice(i + 1, i + 4).find((l) => l.trim()) || '',
    );
    const job =
      section === 'work' &&
      !continuation &&
      !project &&
      !role &&
      (datedRelation ||
        commaJob ||
        employer ||
        (fields.length >= 2 &&
          (hasFollowingDates || /(?:19|20)\d\d|years?|months?|present|ongoing/i.test(text))));
    const inline = section === 'project' ? text.match(/^([^:]{2,80}):\s+(.+)$/) : null;
    const projectTitle=section!=='project' ? null : text.match(/^(?:\d+[.)]\s*)?([\p{L}\d][^:|()]{1,64}?)(?:\s+\([^)]{1,100}\)(?:\s*:.*)?$|\s+[-–—]\s+.+$)/u);
    const named =
      section === 'project' &&
      (!continuation || !!projectTitle) &&
      !role &&
      !employer &&
      (projectTitle || (inline && !/^(tools|environment|technologies|stack|responsibilities)$/i.test(label)) ||
        proposal ||
        fields.length > 1 ||
        (/^(?:\d+[.)]\s*)?[\p{Lu}\d][^.:]{1,60}$/u.test(text) && !/^[•▪●*-]/.test(line.trim())));
    if (employer && active && !active.company && !active.employment) {
      active.company = employer[1];
    } else if (job || project || named || (employer && section === 'header')) {
      const employment = !!job || !!employer,
        roleFirst = / (?:at|@) /i.test(text);
      // Symmetric separators give no reliable indication of which side names the employer.
      const ambiguous =
        employment &&
        !employer &&
        !commaJob &&
        !datedRelation &&
        !roleFirst &&
        /\s[-–—]\s/.test(prefix) &&
        !prefix.includes('|');
      if (ambiguous) diagnostics.ambiguous++;
      if (ambiguous) issues.add('Confirm employer and role on line ' + src.line);
      const company =
        employment && !ambiguous
          ? datedRelation?.[2] ||
            commaJob?.[2] ||
            employer?.[1].split('|')[0].trim() ||
            fields[roleFirst ? 1 : 0]
          : '';
      const name = employment
        ? company || prefix
        : (project?.[1] || projectTitle?.[1] || inline?.[1] || proposal?.projectName || fields[0]).split(/[|(]/)[0].trim();
      if (!name) continue;
      const jobRole = ambiguous ? '' : datedRelation?.[1] || commaJob?.[1] || fields[roleFirst ? 0 : 1] || '';
      active = {
        name,
        company,
        employment,
        role: employment && !/\d|present|ongoing/i.test(jobRole) ? jobRole : '',
        kind: heading,
        source: [],
      };
      records.push(active);
    } else if (role && active) active.role = role[1];
    if (active) active.source.push(src);
  }

  const find = (s?: string) => (s && sources.some((l) => norm(l.text).includes(norm(s))) ? s : '');
  const unique = new Set<string>();
  const entries = records
    .map((r) => {
      const header = r.source
        .filter(
          (s, i) =>
            !i ||
            s.text.search(dateToken) === 0 ||
            (r.employment && s.line === (headers.get(r.source[0].line-1)?.end ?? -2)+1) ||
            /^(?:dates?|duration|period|tenure|role|designation|employment type)\s*:/i.test(s.text),
        )
        .map((s) => s.text)
        .join(' ');
      const context = r.kind + ' ' + r.role + ' ' + header;
      const type = /\bintern(?:ship)?s?\b/i.test(context)
        ? 'internship'
        : /academic|coursework/i.test(context)
          ? 'academic'
          : /personal|independent project/i.test(context)
            ? 'personal'
                : /training|trainee|apprenticeship/i.test(context)
              ? 'training'
              : /freelanc/i.test(context)
                ? 'freelance'
                : /founder/i.test(context)
                  ? 'founder'
                  : /contract/i.test(context)
                    ? 'contract'
                    : /part.time/i.test(context)
                      ? 'part-time'
                      : /full.time/i.test(context)
                        ? 'full-time'
                        : r.employment
                          ? 'employment'
                          : 'project';
      const dates = period(header, now);
      if (dates.conflict || dates.months === null) issues.add('Confirm dates for ' + r.name);
      return { ...r, type, ...dates };
    })
    .filter((e) => {
      const id = norm([e.employment, e.name, e.role, e.start, e.end, e.stated].join('|'));
      if (unique.has(id)) {
        diagnostics.duplicates++;
        issues.add('Check duplicate ' + e.name);
        return false;
      }
      unique.add(id);
      return true;
    });
  const jobs = entries.filter(
    (e) => e.employment && !['internship', 'academic', 'personal', 'training'].includes(e.type),
  );
  const elapsedMonths = professionalMonths(jobs);
  // Month-only end dates can mean the last month worked. Count that month only
  // when an explicit career total corroborates it, merging overlapping ranges.
  const statedYears = raw.match(/(?:^|\n)\s*total\s+(?:work\s+|professional\s+)?experience\s*[:\-]?\s*(\d{1,2})\s*(?:yrs?|years?)\b(?:\s*(?:and\s*)?(\d{1,2})\s*months?)?/i);
  const statedMonths = statedYears ? Number(statedYears[1])*12+Number(statedYears[2]||0) : 0;
  const inclusive = professionalMonths(jobs.map(j=>j.interval && j.end ?
    {...j,interval:[j.interval[0],j.interval[1]+1]} : j));
  const total = statedMonths === inclusive ? inclusive : elapsedMonths;
  const missingWork = sources.some(s=>s.section==='work') && !entries.some(e=>e.employment);
  if(missingWork) issues.add('Work history could not be linked to employers. Review your experience before confirming.');
  diagnostics.overlap = Number(jobs.length > 1 && jobs.some((e) => !e.interval));
  if (diagnostics.overlap) issues.add('Confirm employment overlap before adding undated work');
  const explicitTotal=raw.match(/\btotal (?:years? of )?experience\s*:\s*(\d+(?:\.\d+)?\+?)(?:\s*years?)?[ \t]*$/im);
  const reported = sources
    .filter((s) => ['summary', 'header'].includes(s.section) && !/career level|\d\s*[-–—]\s*\d+\s*years/i.test(s.text))
    .map((s) =>
      s.text.match(
        /(?:total (?:years? of )?experience\s*:?\s*(\d+(?:\.\d+)?\+?)\s*years?|(\d+(?:\.\d+)?\+?)\s*years? (?:of )?(?:professional |work |industry )?experience)/i,
      ),
    )
    .find(Boolean);
  const claim = explicitTotal?.[1] || reported?.[1] || reported?.[2] || null;
  diagnostics.experience = Number(
    !!claim && (claim.endsWith('+') ? total < parseFloat(claim) * 12 : total !== parseFloat(claim) * 12),
  );
  if (diagnostics.experience) issues.add('Reported and calculated experience differ');
  const isoMonth = (value: number) =>
    new Date(Date.UTC(Math.floor(value / 12), value % 12, 1)).toISOString().slice(0, 10);
  const findCoveringJob = (e: (typeof entries)[number]) => {
    if (e.company) {
      const matched = jobs.find((j) => norm(j.company) === norm(e.company!));
      if (matched) return matched;
    }
    if (e.interval) {
      const overlapping = jobs.find(
        (j) => j.interval && e.interval![0] >= j.interval[0] && e.interval![0] <= j.interval[1]
      );
      if (overlapping) return overlapping;
    }
    return jobs.length === 1 ? jobs[0] : undefined;
  };
  const reconstructBullets = (rawLines: string[]): string[] => {
    const bullets: string[] = [];
    const bulletPrefix = /^[•●\-*▪▫‣◦]\s*/;
    for (const rawLine of rawLines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const startsWithBullet = bulletPrefix.test(trimmed);
      const clean = trimmed.replace(bulletPrefix, '').trim();
      if (!clean) continue;
      if (!startsWithBullet && bullets.length > 0 && (!/[.!?]$/.test(bullets[bullets.length - 1]) || /^[a-z]/.test(clean))) {
        bullets[bullets.length - 1] = `${bullets[bullets.length - 1]} ${clean}`;
      } else {
        bullets.push(clean);
      }
    }
    return bullets;
  };
  const entryToProject = (e: (typeof entries)[number]) => {
    return {
      projectName: e.name,
      clientOrCompany: e.company || undefined,
      role: e.role || '',
      startDate: e.interval ? isoMonth(e.interval[0]) : undefined,
      endDate: e.end && e.interval ? isoMonth(e.interval[1]) : undefined,
      isCurrent: e.current === true,
      durationMonths: e.months ?? 0,
      description: '',
      responsibilities: reconstructBullets(
        e.source
          .slice(1)
          .filter((s) => !s.text.includes(':') && s.text.search(dateToken) < 0)
          .map((s) => s.text)
      ),
      technologiesUsed: e.source
        .filter((s) => /^(?:tools|technologies|stack|environment):/i.test(s.text))
        .flatMap((s) =>
          s.text
            .slice(s.text.indexOf(':') + 1)
            .split(/[,;|]/)
            .map((t) => t.trim())
            .filter(Boolean),
        ),
    };
  };
  const projects = entries.filter((e) => !e.employment).map(entryToProject);
  // An unrecognised heading is common in OCR. Only use literal catalogue terms
  // outside recognised sections, never infer employment or proficiency from them.
  const explicit=(s:Source)=>['work','skills','summary','project','certifications'].includes(s.section);
  const eligible=(s:Source)=>explicit(s) || (['header','education','languages','other','achievements'].includes(s.section)
    && !/@|https?:|linkedin|seeking|looking for|desired|objective/i.test(s.text));
  const skillText=sources.filter(eligible).map(s=>s.text).join('\n');
  const literalIds=new Set<string>();
  for(const {name,rx} of literalSkills) if(rx.test(skillText)){
    names.add(name);
    literalIds.add(key(name));
  }
  for (const s of [...(ai?.skills || []), ...fallback.skills])
    if (
      s.skillName &&
      !/\d+\s+(years?|months?)\b/i.test(s.skillName) &&
      !/^(?:backend\s+services?|frontend\s+services?|web\s+applications?|mobile\s+applications?|core\s+modules?)$/i.test(s.skillName.trim())
    ) {
      if (s.skillName.includes('/') && !/\b(ci\/cd|ai\s*\/\s*ml|ui\/ux|b2b\/b2c)\b/i.test(s.skillName)) {
        for (const sub of s.skillName.split('/').map((t) => t.trim()).filter(Boolean)) names.add(sub);
      } else {
        names.add(s.skillName);
      }
    }
  const normalizedNames = new Set<string>();
  const compoundAllowRx = /\b(ci\/cd|ai\s*\/\s*ml|ui\s*\/\s*ux|b2b\/b2c|tcp\/ip|s\/4hana)\b/i;
  for (const rawName of names) {
    const trimmed = (rawName || '').trim();
    if (!trimmed) continue;
    if (trimmed.includes('/') && !compoundAllowRx.test(trimmed)) {
      for (const part of trimmed.split('/').map((t) => t.trim()).filter((t) => t.length >= 2)) {
        normalizedNames.add(part);
      }
    } else {
      normalizedNames.add(trimmed);
    }
  }
  const skills = new Map<string, ExtractedSkill & { sourceLine: number; evidenceType: string }>();
  const owners = new Map(entries.flatMap((e) => e.source.map((s) => [s, e] as const)));
  for (const name of [...normalizedNames].filter(Boolean).slice(0, 350)) {
    const id = key(name);
    const semanticRx =
      id === 'rest api'
        ? /\bREST(?:ful)?[ -]?APIs?(?:\s+Development)?\b/i
        : id === 'kafka'
          ? /\b(?:Apache )?Kafka\b/i
          : id === 'technical leadership'
            ? /\b(?:technical\s+leadership|led\s+technical\s+delivery|mentoring\s+(?:a\s+)?team|mentored\s+.*developers)\b/i
            : id === 'database schema design'
              ? /\b(?:database\s+schema\s+design|database\s+schemas?|optimized\s+.*schemas?|data\s+modeling)\b/i
              : id === 'api integration'
                ? /\b(?:api\s+integration|integrated\s+[^\n.]*?apis?|integrating\s+[^\n.]*?apis?)\b/i
                : id === 'code review'
                  ? /\b(?:code\s+reviews?|reviewing\s+code|peer\s+reviews?)\b/i
                  : null;
    const rx = semanticRx || pattern(name);
    for (const src of sources) {
      if (!rx.test(src.text) || !eligible(src) || (!explicit(src) && !literalIds.has(id)) ||
          /\b(?:no experience (?:in|with)|not familiar with|never used)\b/i.test(src.text))
        continue;
      const owner = owners.get(src);
      const indirect =
        /collaborat|exposure|familiar|theor|knowledge|awareness|assisted|learning|worked with .*team/i.test(
          src.text,
        );
      const direct =
        owner &&
        !indirect &&
        /\b(built|implemented|developed|deployed|managed|processed|led|designed|maintained|operated|created|used|audited|delivered|configured|engineered|performed|automated|analyzed|using|streamlined|integrated|mentored|mentoring|reviewing|reviewed|optimized|optimizing|coordinated|coordinating|architected)\b/i.test(
          src.text,
        );
      const employer =
        owner && !owner.employment && owner.type === 'project' && owner.company
          ? jobs.find((job) => norm(job.company) === norm(owner.company))
          : undefined;
      const hasNamedProjectEvidence = Boolean(direct && owner && !owner.employment && owner.type === 'project');
      const professional =
        direct &&
        (jobs.includes(owner!) || !!employer) &&
        owner!.current !== null &&
        (!owner!.current || !employer || employer.current === true);
      // A statement about the whole job is never a skill usage period.
      const usage =
        src.section === 'skills' &&
        src.text.split(/[,;|]/).find(
          (token) =>
            rx.test(token) &&
            /^\s*\d+\s+(years?|months?)\b/i.test(
              token
                .replace(rx, '')
                .replace(/[():-]/g, '')
                .trim(),
            ),
        );
      const usageMonths = usage ? period(usage).stated : null;
      const category = (professional || hasNamedProjectEvidence) ? (owner!.current ? 'current_project' : 'previous_project') : 'general';
      const evidenceStrength = direct ? 'strong' : owner && !indirect ? 'partial' : 'weak';
      const prev = skills.get(id);
      if (
        prev &&
        (prev.category === 'current_project' ||
          (prev.category === 'previous_project' && category !== 'current_project') ||
          (category === 'general' && (prev.evidenceStrength === 'strong' || evidenceStrength === 'weak')))
      )
        continue;
      skills.set(id, {
        skillName: semanticRx ? (id === 'rest api' ? 'REST APIs' : name) : (rx.exec(src.text)?.[0] || name),
        normalizedSkillName: id,
        category,
        evidenceStrength,
        yearsExperience: usageMonths ? usageMonths / 12 : 0,
        sourceLine: src.line,
        evidenceType: indirect ? 'indirect' : owner?.type || src.section,
        responsibilityEvidence: [src.text],
        projectNames: owner
          ? [owner.employment ? (owner.role ? `${owner.role} — ${owner.company || owner.name}` : owner.company || owner.name) : owner.name]
          : [],
      });
    }
  }
  const lines = (k: string) =>
    sources.filter((s) => s.section === k && !/@|https?:|phone:|linkedin/i.test(s.text)).map((s) => s.text);
  const currentTitle = entries.find((e) => e.employment && e.current)?.role || jobs[0]?.role || fallback.currentTitle || '';
  const education = (ai?.education.length ? ai : fallback).education
    .filter((e) => find(e.degree) || find(e.institution))
    .map((e) => ({
      degree: find(e.degree),
      institution:
        find(e.institution)
          .split(/,\s*(?=[^,]*(?:university|college|school|institute|academy)\b)/i)
          .pop() || '',
      fieldOfStudy: find(e.fieldOfStudy),
      graduationYear: e.graduationYear && find(String(e.graduationYear)) ? e.graduationYear : undefined,
    }));
  if(!education.length){
    const rows=lines('education');
    for(const [i,line] of rows.entries()){
      if(!/^(?:bachelor|master|diploma|doctorate|ph\.?d\b|[bm]\.?\s*(?:tech|sc|eng|ca|ba|com)\b)/i.test(line))continue;
      const prior=rows[i-1]?.split('\t')[0].trim() || '';
      const institution=prior.length<120 && prior.search(dateToken)<0 && !/[.:]$/.test(prior)?prior:'';
      education.push({degree:line.split('\t')[0].trim(),institution,fieldOfStudy:'',graduationYear:undefined});
      issues.add('Confirm education details');
    }
  }
  const email = find(fallback.email) || find(ai?.email);
  const proposedName = find(ai?.fullName) || find(fallback.fullName);
  const fullName = sources.some((s) => s.section === 'header' && norm(s.text).includes(norm(proposedName)))
    ? proposedName
    : '';
  if (!email) issues.add('Confirm resume email');
  if([...skills.values()].some(s=>s.evidenceType==='header'))issues.add('Confirm skills identified outside a labelled section');
  diagnostics.insufficient = Number(!entries.length && !skills.size && !education.length);
  if (diagnostics.insufficient) issues.add('Insufficient structured information');
  const data: ExtractedResumeData = {
    fullName,
    email,
    phone: find(fallback.phone) || find(ai?.phone) ||
      (raw.split(/\r?\n/).slice(0,15).map(line=>line.match(/(?:^|\b(?:phone|mobile|contact|tel)\s*[:.-]?)\s*((?:\+91[ -]?)?[6-9](?:[ -]?\d){9})(?=\s*(?:$|[|,]))/i)?.[1]).find(Boolean) || ''),
    currentTitle,
    currentCity: find(ai?.currentCity) || find(fallback.currentCity),
    linkedinUrl: find(fallback.linkedinUrl),
    githubUrl: find(fallback.githubUrl),
    portfolioUrl: find(fallback.portfolioUrl),
    summary: lines('summary').join(' '),
    education,
    certifications: (fallback.certifications && fallback.certifications.length > 0
      ? fallback.certifications
      : lines('certifications')
          .join(' ')
          .split(/[,;|]/)
          .map((c) => c.trim())
          .filter((c) => c.length > 2 && !/^development$/i.test(c) && !/^activities\s*&?\s*achievements/i.test(c))
    ),
    totalExperienceYears: total / 12,
    projects,
    skills: [...skills.values()],
  };
  const review=reviewHistory(entries,claim,total,missingWork);
  if(issues.has('Confirm education details'))review.push({severity:'recommended',field:'education',question:'Is your qualification and institution correct?'});
  if(issues.has('Confirm skills identified outside a labelled section'))review.push({severity:'informational',field:'skills',question:'Skills mentioned in your introduction are listed as general skills.'});
  if(diagnostics.duplicates)review.push({severity:'informational',field:'source',question:'Repeated entries have been counted once.'});
  if(!email)review.push({severity:'recommended',field:'source',question:'Is your account email correct?'});
  return {
    ...data,
    intelligence: {
      entries,
      repairs,
      review,
      candidateExperience: undefined as undefined | {months:number;confirmedAt:string},
      reportedYears: claim,
      professionalMonths: total,
      target: lines('target').join(' '),
      achievements: lines('achievements'),
      languages: lines('languages'),
      diagnostics,
      issues: [...issues],
      sources: sources.filter((s) => !['work', 'project'].includes(s.section)),
      origin: 'resume',
      asOf: now.toISOString(),
    },
  };
}
