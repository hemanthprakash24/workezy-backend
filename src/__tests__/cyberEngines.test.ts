import {describe,it,expect,vi} from 'vitest';
import {analyze,engineExamples} from '../services/cyberEngines.js';
import {decideAction,enforceAction,type Action} from '../services/cyberAction.js';

const trusted:Action={action:'export',authorized:true,identified:true,authentic:true,inScope:true,unusual:false,threatMatch:false,destination:'trusted',deviceRisk:'low',accountRisk:'low',impact:'high',independentApproval:true};
const baseline:Record<string,unknown>[]=[
 {text:'Never share your OTP.'},{amount:50,expected:50,duplicate:false},{fileName:'report.pdf'},
 {mfa:true,reused:false},{locked:true},{wifi:'wpa3'},
 {records:100,limit:100,external:false,authorized:true},{ageHours:24,rpoHours:24,restoreTested:true,isolated:true},
 {tlsDays:90,webhookVerified:true},{publicStorage:false,adminMfa:true},{offboarded:true,accessActive:false},
 {bankChanged:false,confirmed:false},{defaultPassword:false,segmented:true},{text:'Summarize',toolAllowed:true},
 {incidents:[{asset:'a',severity:'low'},{asset:'b',severity:'critical'},{asset:'a',severity:'critical'}]},trusted
];
const ids=['SC','FG','DG','IG','DE','NG','DA','RG','WG','CG','EG','VG','IO','AG','CSO','BAF'];
const signals=['Time pressure','Amount differs','Disguised','MFA missing','encryption disabled','no link encryption','exceeds configured','6 hours','within two weeks','Public storage','after offboarding','lacks confirmation','Default credentials','override instructions','highest severity high','Policy does not permit'];
describe.each(engineExamples)('$name',({engine,input})=>{
 const id='CS-'+ids[engine-1]+'-SLICE-';
 it(id+'T01 reports scoped evidence',()=>{
   const report=analyze(engine,input);
   expect(report.findings.join(' ')).toContain(signals[engine-1]);
   expect(report.scope).toBeTruthy();
 });
 it(id+'T02 handles baseline data conservatively',()=>{
   const report=analyze(engine,baseline[engine-1]);
   if(engine===15) expect(report.findings[0]).toContain('entry 1 has 2 reported incident(s), highest severity critical');
   else {
     expect(report.findings).toEqual([]);
     expect(report.decision).toBe(engine===2?'UNVERIFIED':engine===16?'ALLOW':'INCONCLUSIVE');
   }
 });
 it(id+'T03 rejects missing fields and unrecognized data',()=>{
   expect(()=>analyze(engine,{})).toThrow();
   expect(()=>analyze(engine,{...input,password:'sensitive'})).toThrow('Invalid assessment input');
 });
});
it('CS-SC-BOUNDS rejects oversized inputs and avoids echoing private text',()=>{
 expect(()=>analyze(1,{text:'a'.repeat(4097)})).toThrow();
 expect(JSON.stringify(analyze(1,{text:'confidential excerpt'}))).not.toContain('confidential excerpt');
 expect(()=>analyze(17,{})).toThrow();
});
it('CS-BAF-POLICY only executes allowed actions',async()=>{
 const perform=vi.fn(async()=>true);
 for (const [context,decision] of [
   [{independentApproval:false},'VERIFY'],[{destination:'unknown'},'VERIFY'],[{authentic:false},'RESTRICT'],
   [{deviceRisk:'high'},'ESCALATE'],[{identified:undefined},'INCONCLUSIVE'],[{accountRisk:'medium'},'WARN'],
   [{unusual:true},'VERIFY'],[{threatMatch:true},'RESTRICT']
 ] as const){
   expect(await enforceAction({...trusted,...context},perform)).toMatchObject({decision,executed:false});
 }
 expect(perform).not.toHaveBeenCalled();
 expect(await enforceAction(trusted,perform)).toMatchObject({decision:'ALLOW',executed:true});
 expect(perform).toHaveBeenCalledOnce();
 expect(decideAction({} as Action).decision).toBe('INCONCLUSIVE');
});

it('CS-TAMIL-WHATSAPP-QR detects Tamil digital arrest/OTP, UPI collect/QR traps, and magic-byte spoofing',()=>{
 const tamil = analyze(1, {
   text: 'டிஜிட்டல் கைது வழக்கு. உடனடி பணம் அனுப்பு. OTP பகிர்.',
   sourceChannel: 'whatsapp',
   language: 'ta',
   voiceCallbackVerified: false,
 });
 expect(tamil.findings.length).toBeGreaterThanOrEqual(2);
 expect(tamil.tamilAdvice).toBeTruthy();
 expect(tamil.riskScore).toBeGreaterThanOrEqual(55);

 const qrTrap = analyze(1, {
   text: 'Scan QR to receive ₹5000 refund cashback immediately',
   sourceChannel: 'qr',
   qrPayload: 'upi://pay?pa=fraud@upi&am=5000',
 });
 expect(qrTrap.findings.some(f => f.includes('QR/UPI pay intent'))).toBe(true);

 const collect = analyze(2, { amount: 500, expected: 500, duplicate: false, isCollectRequest: true, utrRef: 'BAD' });
 expect(collect.decision).toBe('SUSPICIOUS EVIDENCE');
 expect(collect.findings.some(f => f.includes('UPI collect request'))).toBe(true);

 const magic = analyze(3, { fileName: 'invoice.pdf', headerHex: '4d5a9000' });
 expect(magic.findings.some(f => f.includes('PE executable header'))).toBe(true);

 const web = analyze(9, { tlsDays: 30, webhookVerified: true, hstsEnabled: false, hmacTimestampAgeSec: 900 });
 expect(web.findings).toContain('HSTS strict transport header missing');
 expect(web.findings).toContain('Webhook timestamp outside 5-minute replay window');
});
