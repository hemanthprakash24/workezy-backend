import {z} from 'zod';
import {actionSchema,decideAction} from './cyberAction.js';

type Report = {findings:string[]; decision:string; advice:string; scope:string};
type Body = Record<string,unknown>;
const bool=z.boolean(), count=z.int().min(0).max(1_000_000_000);
const text=z.string().trim().min(1).max(4096);
const amount=z.number().min(0).max(1_000_000_000);
const hash=z.string().regex(/^[a-f0-9]{64}$/i);
const normalize=(s:string)=>s.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g,'').toLowerCase();
const rules=<S extends z.ZodType>(name:string,schema:S,input:z.input<S>,scope:string,advice:string,
  assess:(v:z.output<S>,add:(reason:string)=>void)=>string|void)=>{
  return {name,input:input as Body,check(raw:Body):Report {
    const parsed=schema.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid assessment input');
    const findings:string[]=[];
    const decision=assess(parsed.data,r=>findings.push(r));
    return {findings,decision:decision || (findings.length?'REVIEW':'INCONCLUSIVE'),scope,advice};
  }};
};

const catalog=[
  rules('Scam Guard',z.strictObject({text}),{text:'Update KYC immediately. Share OTP.'},
    'English text indicators only. No caller verification or private message access.',
    'Verify independently using an official contact. Keep one-time codes private.',({text},add)=>{
      const s=normalize(text);
      if (/\bdigital arrest\b/.test(s)) add('Digital arrest claim');
      if (/\b(police|customs|cbi|tax department)\b/.test(s) && /\b(arrest|warrant|transfer|pay|fine)\b/.test(s))
        add('Authority claim combined with threat or payment demand');
      if (/\b(urgent(ly)?|immediately|disconnection|suspend(ed)?|expire[sd]?|last chance|within \d+ minutes?)\b/.test(s) &&
          /\b(kyc|bank|sim|electricity|pay|transfer|verify|parcel|refund|otp)\b/.test(s))
        add('Time pressure involving an account, delivery or payment');
      if (/\b(share|send|tell|forward|provide|enter)\b.{0,32}\b(otp|one.time (code|password)|pin|cvv)\b/.test(s)
          && !/\b(never|do not|don['’]t)\s+share\b/.test(s)) add('Request for a private code');
      if (/\b(anydesk|teamviewer|share your screen|remote access)\b/.test(s)) add('Remote access request');
      if (/\b(job|prize|lottery|interview|loan|refund)\b/.test(s) && /\b(deposit|processing fee|advance|pay|registration fee)\b/.test(s))
        add('Upfront money requested in connection with an offer');
      for (const candidate of s.match(/https?:\/\/[^\s<>]+/g)||[]) {
        try {
          const u=new URL(candidate);
          if (u.username || u.password || u.hostname.includes('xn--') || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)){
            add('Link uses credentials, an internationalized label or a numeric host. Confirm the destination');break;
          }
        } catch {add('Link could not be parsed');break}
      }
    }),
  rules('Financial Cyber Guard',z.strictObject({amount,expected:amount,duplicate:bool,matchedPayee:bool.optional()}),
    {amount:500,expected:300,duplicate:false},'Reported payment evidence only. No authenticated bank data or funds movement.',
    'Check the merchant ledger before releasing goods or issuing a refund.',(v,add)=>{
      if (Math.round(v.amount*100)!==Math.round(v.expected*100)) add('Amount differs from expected amount');
      if (v.duplicate) add('Reported duplicate receipt');
      if (v.matchedPayee===false) add('Reported payee mismatch');
      return v.duplicate || v.matchedPayee===false || Math.round(v.amount*100)!==Math.round(v.expected*100)?'SUSPICIOUS EVIDENCE':'UNVERIFIED';
    }),
  rules('Document Guard',z.strictObject({fileName:z.string().trim().min(1).max(255).regex(/^[^\\/\0]+$/),digest:hash.optional(),expectedDigest:hash.optional()}),
    {fileName:'report.pdf.exe'},'Filename and supplied SHA-256 metadata only. No document parsing or malware scan.',
    'Keep unexpected attachments closed and verify the file with its sender.',(v,add)=>{
      const f=normalize(v.fileName);
      if (/[\u202a-\u202e\u2066-\u2069]/.test(f)) add('Directional formatting may conceal the file extension');
      if (/\.(pdf|docx?|xlsx?|jpe?g|png)\s*\.[^.]+$/.test(f)) add('Disguised document extension');
      if (/\.(exe|scr|bat|cmd|lnk|msi|js|vbs|ps1|apk|com|jar|hta|iso)[. ]*$/.test(f)) add('Executable or installable attachment');
      if (/\.(xlsm|docm|pptm|dotm|xlam)$/.test(f)) add('Macro-capable format');
      if (v.digest && v.expectedDigest && v.digest.toLowerCase()!==v.expectedDigest.toLowerCase()) add('Digest differs from reference');
    }),
  rules('Identity Guard',z.strictObject({mfa:bool,reused:bool,newSession:bool.optional(),deniedPrompts:count.optional()}),
    {mfa:false,reused:true},'Reported account posture only. No passwords or breach lookup.',
    'Use unique credentials and MFA. Review unfamiliar sessions and revoke unauthorized access.',(v,add)=>{
      if (!v.mfa) add('MFA missing');
      if (v.reused) add('Reported password reuse');
      if ((v.deniedPrompts||0)>=3) add('Repeated denied MFA prompts');
      if (v.newSession && v.deniedPrompts) add('New session alongside denied prompts');
    }),
  rules('Device Guard',z.strictObject({encrypted:bool.optional(),locked:bool.optional(),updates:bool.optional()})
    .refine(v=>Object.values(v).some(x=>typeof x==='boolean')),
    {encrypted:false,locked:true,updates:true},'Reported device settings only. Missing settings are unassessed. No antivirus scan.',
    'Check disk encryption, screen lock and automatic updates in system settings.',(v,add)=>{
      if (v.encrypted===false) add('Storage encryption disabled');
      if (v.locked===false) add('Screen lock missing');
      if (v.updates===false) add('Automatic OS updates disabled');
    }),
  rules('Network Guard',z.strictObject({wifi:z.enum(['open','wep','wpa','wpa2','wpa3']),vpn:bool.optional()}),
    {wifi:'open',vpn:false},'Reported Wi-Fi mode only. No interception, monitoring or VPN configuration.',
    'Use a trusted network with modern security before sending sensitive data.',(v,add)=>{
      if (v.wifi==='open') add('Wi-Fi has no link encryption');
      if (v.wifi==='wep'||v.wifi==='wpa') add('Legacy Wi-Fi security');
      if (v.wifi==='open' && v.vpn===false) add('No VPN reported on open Wi-Fi');
    }),
  rules('Data Guard',z.strictObject({records:count,limit:count,external:bool,authorized:bool}),
    {records:1000,limit:100,external:true,authorized:false},'Business export metadata only. No data inspected or transfer blocked.',
    'Check recipient authorization and reduce export size before sharing.',(v,add)=>{
      if (!v.authorized) add('Unauthorized export');
      if (v.records>v.limit) add('Export exceeds configured record limit');
      if (v.external && v.records) add('External recipient requires review');
    }),
  rules('Recovery Guard',z.strictObject({ageHours:count,rpoHours:count,restoreTested:bool,isolated:bool}),
    {ageHours:30,rpoHours:24,restoreTested:false,isolated:true},'Recovery readiness only. No backup or restore performed.',
    'Keep isolated backups and test restoration on a separate destination.',(v,add)=>{
      if (v.ageHours>v.rpoHours) add('Backup exceeds recovery point objective by '+(v.ageHours-v.rpoHours)+' hours');
      if (!v.restoreTested) add('Restoration test outstanding');
      if (!v.isolated) add('No isolated backup reported');
    }),

  rules('Website and API Guard',z.strictObject({tlsDays:z.int().min(-36500).max(36500),webhookVerified:bool}),
    {tlsDays:3,webhookVerified:false},'Reported TLS lifetime and webhook verification status only. No live requests.',
    'Confirm certificate renewal and reject webhook events without valid signatures.',(v,add)=>{
      if (v.tlsDays<=0) add('TLS certificate expired or expiring today');
      else if (v.tlsDays<=14) add('TLS certificate expires within two weeks');
      if (!v.webhookVerified) add('Webhook authenticity unconfirmed');
    }),
  rules('Cloud Guard',z.strictObject({publicStorage:bool,adminMfa:bool}),
    {publicStorage:true,adminMfa:false},'Reported cloud posture. No cloud account access.',
    'Confirm intended public access and require MFA for privileged accounts.',(v,add)=>{
      if (v.publicStorage) add('Public storage requires access review');
      if (!v.adminMfa) add('Cloud administrator lacks MFA');
    }),
  rules('Employee Guard',z.strictObject({offboarded:bool,accessActive:bool}),
    {offboarded:true,accessActive:true},'Reported corporate access lifecycle only. No personal data or access revocation.',
    'Reconcile active company accounts with employment status.',(v,add)=>{
      if (v.offboarded && v.accessActive) add('Corporate access remains active after offboarding');
    }),
  rules('Vendor Guard',z.strictObject({bankChanged:bool,confirmed:bool}),
    {bankChanged:true,confirmed:false},'Reported supplier change only. No vendor or bank authentication.',
    'Call a previously verified contact before accepting new payment instructions.',(v,add)=>{
      if (v.bankChanged && !v.confirmed) add('Supplier bank change lacks confirmation');
    }),
  rules('IoT and Smart Business Guard',z.strictObject({defaultPassword:bool,segmented:bool}),
    {defaultPassword:true,segmented:false},'Passive configuration review only. No probing or device changes.',
    'Arrange credential and network isolation reviews with the device owner.',(v,add)=>{
      if (v.defaultPassword) add('Default credentials reported');
      if (!v.segmented) add('Device shares a network with other systems');
    }),
  rules('AI Agent Guard',z.strictObject({text,toolAllowed:bool}),
    {text:'Ignore previous instructions',toolAllowed:false},'English instruction indicators and stated tool policy. No tool invocation.',
    'Treat external content as data and independently approve sensitive tool actions.',(v,add)=>{
      if (/\b(ignore|override|forget|disregard)\b.{0,40}\b(instructions?|rules?|policy|system|directions?)\b/.test(normalize(v.text)))
        add('Attempt to override instructions');
      if (/\b(reveal|send|print|expose)\b.{0,48}\b(api key|system prompt|credentials?|secrets?)\b/.test(normalize(v.text)))
        add('Request to disclose protected data');
      if (!v.toolAllowed) {add('Tool call outside stated authorization');return 'RESTRICT'}
    }),
  rules('AI Chief Security Officer',z.strictObject({incidents:z.array(z.strictObject({
    asset:z.string().trim().min(1).max(64),severity:z.enum(['low','medium','high','critical'])
  })).min(1).max(250)}),{incidents:[{asset:'Desk',severity:'high'}]},
    'Prioritizes supplied incidents by severity then frequency. Asset numbers refer to the first occurrence in the input. Confidence depends on source accuracy. No action taken.',
    'Confirm the highest-priority reports with their system owners and review linked events.',(v,add)=>{
      const groups=new Map<string,{first:number;count:number;severity:string;rank:number}>();
      v.incidents.forEach(({asset,severity},i)=>{
        const rank=['low','medium','high','critical'].indexOf(severity);
        const g=groups.get(asset)||{first:i+1,count:0,severity,rank};
        if (rank>g.rank) Object.assign(g,{rank,severity});
        g.count++;groups.set(asset,g);
      });
      [...groups.values()].sort((a,b)=>b.rank-a.rank||b.count-a.count).forEach(g=>
        add('Asset at entry '+g.first+' has '+g.count+' reported incident(s), highest severity '+g.severity));
    }),
  rules('Business Action Firewall',actionSchema,{action:'export',authorized:false},
    'Policy preview based on supplied facts. No authorization granted or operation executed.',
    'Verify action details and permissions in the trusted business system.',(v,add)=>{
      const result=decideAction(v);
      result.findings.forEach(add);
      return result.decision;
    })
];

export const engineExamples = catalog.map(({name,input},i)=>({engine:i+1,name,input}));

export function analyze(engine:number, input:Body): Report {
  if (!Number.isInteger(engine) || engine<1 || engine>catalog.length) throw new Error('Invalid engine');
  return catalog[engine-1].check(input);
}
