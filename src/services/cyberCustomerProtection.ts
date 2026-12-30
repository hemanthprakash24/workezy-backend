import {z} from 'zod';
import {CyberCustomerAccount} from './cyberCustomer.js';
import {CyberCheckoutError} from './cyberCustomerBilling.js';
import {requireActiveCyberCustomer} from './cyberCustomerDevices.js';
import {analyze} from './cyberEngines.js';

/** Customer-side, user-assisted checks. Never executes payloads, visits URLs, scans files or sends raw text to external systems. */
export const customerScamSchema=z.strictObject({
  text:z.string().trim().max(4096).optional(),
  qrPayload:z.string().trim().max(1024).optional(),
  sourceChannel:z.enum(['whatsapp','sms','call_transcript','email','qr','web']).optional(),
  voiceCallbackVerified:z.boolean().optional(),
  language:z.enum(['en','ta','auto']).optional(),
}).refine(v=>!!v.text||!!v.qrPayload,'Enter a message or decoded QR text.');
export const healthSettingsSchema=z.strictObject({
  encrypted:z.boolean().optional(), locked:z.boolean().optional(), updates:z.boolean().optional(),
  firewall:z.boolean().optional(), rootedOrJailbroken:z.boolean().optional(), unknownSourcesEnabled:z.boolean().optional(),
}).refine(v=>Object.values(v).some(x=>typeof x==='boolean'),'Report at least one setting.');
export const customerHealthSchema=z.strictObject({deviceId:z.string().uuid(),settings:healthSettingsSchema});

async function activeAccount(customerId:string){
  const account=await CyberCustomerAccount.findById(customerId).lean();
  await requireActiveCyberCustomer(account);
  return account!;
}
export function compileCustomerScamReport(input:z.input<typeof customerScamSchema>){
  const v=customerScamSchema.parse(input);
  const text=v.text||'Decoded QR payload provided for review.';
  const report=analyze(1,{text,sourceChannel:v.sourceChannel,qrPayload:v.qrPayload,voiceCallbackVerified:v.voiceCallbackVerified,language:v.language});
  const findings=new Set(report.findings);
  // Static syntax and payment-intent checks only. No resolving, following or interacting with submitted URLs.
  const combined=(text+' '+(v.qrPayload||'')).normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g,'');
  if(/\bupi:\/\/pay(?:[?\s]|$)/i.test(combined))findings.add('UPI pay intent can send money. Confirm the payee and amount; scanning is not needed to receive a refund.');
  if(/\b(?:javascript|data|file|intent):/i.test(combined))findings.add('Unexpected executable or non-web URI scheme; do not open.');
  for(const candidate of combined.match(/https?:\/\/[^\s<>]{1,2048}/gi)||[]){
    try{
      const url=new URL(candidate);
      if(url.protocol==='http:')findings.add('Unencrypted HTTP link; do not submit credentials or payment details.');
      if(['bit.ly','tinyurl.com','t.co','rb.gy','cutt.ly','is.gd'].includes(url.hostname.toLowerCase()))findings.add('Shortened link hides the final destination.');
      if(url.username||url.password||url.hostname.includes('xn--')||/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname))findings.add('Link uses credentials, an internationalized label or a numeric host. Confirm the destination');
      if(/\.(apk|zip|scr|exe|bat|cmd)$/i.test(url.pathname))findings.add('Link points directly to an installable or executable payload');
    }catch{findings.add('Link could not be parsed');}
  }
  return {
    check:'scam_link_qr' as const, outcome:findings.size?'review':'inconclusive',
    findings:[...findings],advice:report.advice,tamilAdvice:report.tamilAdvice,
    limitation:'Reported text and decoded QR indicators only. No link reputation lookup, malware scan, passive monitoring or safety guarantee.',
    inputStored:false,
  };
}
export async function analyzeCustomerScam(customerId:string,input:z.input<typeof customerScamSchema>){
  await activeAccount(customerId);
  return compileCustomerScamReport(input);
}
export const CUSTOMER_HEALTH_FIELDS=['encrypted','locked','updates','firewall','rootedOrJailbroken','unknownSourcesEnabled'] as const;
export function compileCustomerHealthReport(input:z.input<typeof healthSettingsSchema>){
  const settings=healthSettingsSchema.parse(input);
  const {firewall,...deviceSettings}=settings;
  const report=Object.values(deviceSettings).some(x=>typeof x==='boolean')?analyze(5,deviceSettings):null;
  const findings=new Set(report?.findings||[]);
  if(firewall===false)findings.add('Firewall reported disabled');
  return {
    check:'device_health' as const,source:'user_reported' as const,settings,
    outcome:findings.size?'review':'inconclusive',findings:[...findings],
    unassessed:CUSTOMER_HEALTH_FIELDS.filter(key=>typeof settings[key]!=='boolean'),
    advice:report?.advice||'Confirm firewall and software update settings using the device operating system.',
    tamilAdvice:report?.tamilAdvice,
    limitation:'Self-reported settings only; not a verified OS audit or evidence of malware protection.',
  };
}
export async function saveCustomerHealthReport(customerId:string,input:z.input<typeof customerHealthSchema>){
  const body=customerHealthSchema.parse(input);
  const account=await activeAccount(customerId);
  if(!account.devices.some(device=>device.id===body.deviceId))throw new CyberCheckoutError(404,'Device not found.');
  const report=compileCustomerHealthReport(body.settings);
  const assessedAt=new Date();
  // Atomic account and device ownership check against the paid term. Save only explicitly reported booleans and timestamp.
  const updated=await CyberCustomerAccount.updateOne({_id:account._id,subscriptionStatus:'active',annualExpiresAt:{$gt:assessedAt},'devices.id':body.deviceId},{$set:{
    'devices.$.healthReport':{source:'user_reported',assessedAt,settings:report.settings},
  }});
  if(!updated.matchedCount)throw new CyberCheckoutError(403,'Device or subscription changed.');
  return {...report,deviceId:body.deviceId,assessedAt};
}