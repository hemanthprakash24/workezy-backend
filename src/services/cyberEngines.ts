import {z} from 'zod';
import {actionSchema,decideAction} from './cyberAction.js';

type Report = {
  findings:string[];
  decision:string;
  advice:string;
  tamilAdvice?:string;
  scope:string;
  riskScore:number;
};
type Body = Record<string,unknown>;
const bool=z.boolean(), count=z.int().min(0).max(1_000_000_000);
const text=z.string().trim().min(1).max(4096);
const amount=z.number().min(0).max(1_000_000_000);
const hash=z.string().regex(/^[a-f0-9]{64}$/i);
const normalize=(s:string)=>s.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g,'').toLowerCase();

const rules=<S extends z.ZodType>(
  name:string,
  schema:S,
  input:z.input<S>,
  scope:string,
  advice:string,
  tamilAdvice:string,
  assess:(v:z.output<S>,add:(reason:string)=>void)=>string|void
)=>{
  return {name,input:input as Body,check(raw:Body):Report {
    const parsed=schema.safeParse(raw);
    if (!parsed.success) throw new Error('Invalid assessment input');
    const findings:string[]=[];
    const decision=assess(parsed.data,r=>findings.push(r));
    const resolvedDecision = decision || (findings.length?'REVIEW':'INCONCLUSIVE');
    const riskScore = resolvedDecision==='RESTRICT' ? Math.min(100, 75 + findings.length*8)
      : resolvedDecision==='SUSPICIOUS EVIDENCE' || findings.length>=2 ? Math.min(95, 55 + findings.length*12)
      : findings.length===1 ? 45 : 10;
    return {findings,decision:resolvedDecision,scope,advice,tamilAdvice,riskScore};
  }};
};

const TAMIL_OTP_RE = /(ஓடிபி|கடவுச்சொல்|பின்|otp|pin|cvv).{0,32}(அனுப்ப|பகிர்|சொல்லு|share|send|tell)/i;
const TAMIL_ARREST_RE = /(டிஜிட்டல் கைது|காவல்துறை|போலீஸ்|வழக்கு|கைது|பணம் அனுப்பு|சிபிஐ|சுங்கம்)/i;
const TAMIL_URGENT_RE = /(உடனடி|துண்டிப்பு|கணக்கு முடக்க|kyc|வங்கி|அபராதம்|பரிசு|லாட்டரி)/i;

const catalog=[
  rules(
    'Scam Guard',
    z.strictObject({
      text,
      sourceChannel:z.enum(['whatsapp','sms','call_transcript','email','qr','web']).optional(),
      qrPayload:z.string().max(1024).optional(),
      voiceCallbackVerified:bool.optional(),
      language:z.enum(['en','ta','auto']).optional()
    }),
    {text:'Update KYC immediately. Share OTP.'},
    'User-assisted English/Tamil text, QR payload, and call-transcript indicators only. No passive interception of encrypted calls or messages.',
    'Verify independently using an official contact. Keep one-time codes private and never transfer money under urgency.',
    'அவசரமாக பணம் அனுப்பாதீர்கள். OTP அல்லது PIN பகிராதீர்கள். அதிகாரப்பூர்வ எண்ணில் உறுதிப்படுத்தவும்.',
    (v,add)=>{
      const s=normalize(v.text);
      if (/\bdigital arrest\b/.test(s) || TAMIL_ARREST_RE.test(v.text)) add('Digital arrest or authority impersonation claim');
      if (/\b(police|customs|cbi|ncb|ed|income tax|tax department|trai)\b/.test(s) && /\b(arrest|warrant|transfer|pay|fine|skype|video call|parcel)\b/.test(s))
        add('Authority claim combined with threat, video-call coercion, or payment demand');
      if ((/\b(urgent(ly)?|immediately|disconnection|suspend(ed)?|expire[sd]?|last chance|within \d+ minutes?)\b/.test(s) &&
          /\b(kyc|bank|sim|electricity|eb|gas|pay|transfer|verify|parcel|refund|otp)\b/.test(s)) || TAMIL_URGENT_RE.test(v.text))
        add('Time pressure involving an account, utility, delivery or payment');
      if ((/\b(share|send|tell|forward|provide|enter)\b.{0,32}\b(otp|one.time (code|password)|pin|cvv)\b/.test(s)
          && !/\b(never|do not|don['’]t)\s+share\b/.test(s)) || TAMIL_OTP_RE.test(v.text))
        add('Request for a private OTP/PIN code');
      if (/\b(anydesk|teamviewer|quicksupport|rustdesk|ammyy|share your screen|remote access)\b/.test(s))
        add('Remote access or screen-sharing request');
      if (/\b(job|prize|lottery|kbc|interview|loan|refund|investment|crypto)\b/.test(s) && /\b(deposit|processing fee|advance|pay|registration fee|guaranteed return)\b/.test(s))
        add('Upfront money or guaranteed-return claim requested in connection with an offer');
      if (v.voiceCallbackVerified===false && /\b(mom|dad|son|daughter|boss|director|emergency|hospital|accident|transfer)\b/.test(s))
        add('Unverified urgent voice/impersonation money request — call back on known saved number');
      if (v.qrPayload) {
        const q=normalize(v.qrPayload);
        if (q.startsWith('upi://pay') && /\bam=/.test(q) && /\b(refund|cashback|prize|receive)\b/.test(s))
          add('QR/UPI pay intent disguised as receiving money or refund');
      }
      for (const candidate of s.match(/https?:\/\/[^\s<>]+/g)||[]) {
        try {
          const u=new URL(candidate);
          if (u.username || u.password || u.hostname.includes('xn--') || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)){
            add('Link uses credentials, an internationalized label or a numeric host. Confirm the destination');break;
          }
          if (/\.(apk|zip|scr|exe|bat|cmd)$/i.test(u.pathname)) {
            add('Link points directly to an installable or executable payload');break;
          }
        } catch {add('Link could not be parsed');break}
      }
    }
  ),
  rules(
    'Financial Cyber Guard',
    z.strictObject({
      amount,
      expected:amount,
      duplicate:bool,
      matchedPayee:bool.optional(),
      utrRef:z.string().trim().max(64).optional(),
      isCollectRequest:bool.optional()
    }),
    {amount:500,expected:300,duplicate:false},
    'Reported payment/UPI evidence only. No authenticated bank data or funds movement.',
    'Check the official merchant bank statement/soundbox before releasing goods or issuing a refund.',
    'பணம் வந்ததை உங்கள் வங்கி கணக்கில் நேரடியாக சரிபார்க்கவும். போலி ரசீதுகளை நம்பாதீர்கள்.',
    (v,add)=>{
      if (Math.round(v.amount*100)!==Math.round(v.expected*100)) add('Amount differs from expected amount');
      if (v.duplicate) add('Reported duplicate payment receipt / UTR');
      if (v.matchedPayee===false) add('Reported payee mismatch');
      if (v.isCollectRequest) add('UPI collect request — approving deducts money instead of receiving');
      if (v.utrRef && !/^[A-Za-z0-9]{10,24}$/.test(v.utrRef)) add('Malformed UTR/transaction reference format');
      return v.duplicate || v.matchedPayee===false || v.isCollectRequest || Math.round(v.amount*100)!==Math.round(v.expected*100)?'SUSPICIOUS EVIDENCE':'UNVERIFIED';
    }
  ),
  rules(
    'Document Guard',
    z.strictObject({
      fileName:z.string().trim().min(1).max(255).regex(/^[^\\/\0]+$/),
      digest:hash.optional(),
      expectedDigest:hash.optional(),
      headerHex:z.string().regex(/^[a-f0-9]{4,32}$/i).optional()
    }),
    {fileName:'report.pdf.exe'},
    'Filename, supplied magic-byte header hex, and SHA-256 metadata only. No binary execution or full antivirus scan.',
    'Keep unexpected attachments closed and verify the file with its sender.',
    'தெரியாத கோப்புகளைத் திறக்காதீர்கள். அனுப்பியவரிடம் உறுதிப்படுத்தவும்.',
    (v,add)=>{
      const f=normalize(v.fileName);
      if (/[\u202a-\u202e\u2066-\u2069]/.test(f)) add('Directional formatting may conceal the file extension');
      if (/\.(pdf|docx?|xlsx?|jpe?g|png)\s*\.[^.]+$/.test(f)) add('Disguised document extension');
      if (/\.(exe|scr|bat|cmd|lnk|msi|js|vbs|ps1|apk|com|jar|hta|iso)[. ]*$/.test(f)) add('Executable or installable attachment');
      if (/\.(xlsm|docm|pptm|dotm|xlam)$/.test(f)) add('Macro-capable format');
      if (v.headerHex) {
        const h=v.headerHex.toLowerCase();
        if (h.startsWith('4d5a') && !/\.(exe|dll|msi|scr)$/i.test(f)) add('PE executable header (MZ) disguised under non-executable extension');
        if (h.startsWith('7f454c46') && /\.pdf$/i.test(f)) add('ELF binary header disguised as PDF');
      }
      if (v.digest && v.expectedDigest && v.digest.toLowerCase()!==v.expectedDigest.toLowerCase()) add('Digest differs from reference');
    }
  ),
  rules(
    'Identity Guard',
    z.strictObject({mfa:bool,reused:bool,newSession:bool.optional(),deniedPrompts:count.optional(),passwordLength:count.optional()}),
    {mfa:false,reused:true},
    'Reported account posture only. No passwords stored or external breach lookup performed.',
    'Use unique credentials (12+ chars) and MFA. Review unfamiliar sessions and revoke unauthorized access.',
    'வலுவான தனித்த கடவுச்சொல் மற்றும் 2-படி சரிபார்ப்பு (MFA) பயன்படுத்தவும்.',
    (v,add)=>{
      if (!v.mfa) add('MFA missing');
      if (v.reused) add('Reported password reuse');
      if (typeof v.passwordLength==='number' && v.passwordLength<12) add('Password length below 12-character baseline');
      if ((v.deniedPrompts||0)>=3) add('Repeated denied MFA prompts (possible MFA fatigue attack)');
      if (v.newSession && v.deniedPrompts) add('New session alongside denied prompts');
    }
  ),
  rules(
    'Device Guard',
    z.strictObject({encrypted:bool.optional(),locked:bool.optional(),updates:bool.optional(),rootedOrJailbroken:bool.optional(),unknownSourcesEnabled:bool.optional()})
      .refine(v=>Object.values(v).some(x=>typeof x==='boolean')),
    {encrypted:false,locked:true,updates:true},
    'Reported device settings only. Missing settings are unassessed. No OS kernel enforcement.',
    'Check disk encryption, screen lock, sideloading restrictions, and automatic updates in system settings.',
    'சாதனத்தின் Screen Lock, Encryption மற்றும் OS Update-களை இயக்கவும்.',
    (v,add)=>{
      if (v.encrypted===false) add('Storage encryption disabled');
      if (v.locked===false) add('Screen lock missing');
      if (v.updates===false) add('Automatic OS updates disabled');
      if (v.rootedOrJailbroken===true) add('Device integrity compromised (rooted/jailbroken)');
      if (v.unknownSourcesEnabled===true) add('Unknown app sideloading enabled');
    }
  ),
  rules(
    'Network Guard',
    z.strictObject({wifi:z.enum(['open','wep','wpa','wpa2','wpa3']),vpn:bool.optional(),dnsSecEnabled:bool.optional()}),
    {wifi:'open',vpn:false},
    'Reported Wi-Fi mode only. No interception, monitoring or VPN configuration.',
    'Use a trusted network with WPA2/WPA3 and VPN before sending sensitive data.',
    'பாதுகாப்பற்ற இலவச Wi-Fi-ல் வங்கி பரிவர்த்தனை செய்யாதீர்கள்.',
    (v,add)=>{
      if (v.wifi==='open') add('Wi-Fi has no link encryption');
      if (v.wifi==='wep'||v.wifi==='wpa') add('Legacy Wi-Fi security');
      if (v.wifi==='open' && v.vpn===false) add('No VPN reported on open Wi-Fi');
      if (v.dnsSecEnabled===false) add('DNS integrity protection disabled');
    }
  ),
  rules(
    'Data Guard',
    z.strictObject({records:count,limit:count,external:bool,authorized:bool,containsPii:bool.optional()}),
    {records:1000,limit:100,external:true,authorized:false},
    'Business export metadata only. No data inspected or transfer blocked.',
    'Check recipient authorization, mask PII, and reduce export size before sharing.',
    'அனுமதியின்றி அதிக வாடிக்கையாளர் தரவுகளை வெளியே பகிராதீர்கள்.',
    (v,add)=>{
      if (!v.authorized) add('Unauthorized export');
      if (v.records>v.limit) add('Export exceeds configured record limit');
      if (v.external && v.records) add('External recipient requires review');
      if (v.containsPii && v.external) add('External export includes sensitive PII');
    }
  ),
  rules(
    'Recovery Guard',
    z.strictObject({ageHours:count,rpoHours:count,restoreTested:bool,isolated:bool,immutable:bool.optional()}),
    {ageHours:30,rpoHours:24,restoreTested:false,isolated:true},
    'Recovery readiness only. No backup or restore performed.',
    'Keep immutable, isolated backups and test restoration on a separate destination.',
    'முக்கிய தரவுகளை தனிமைப்படுத்தப்பட்ட Backup-ல் சேமித்து மீட்டெடுப்பைச் சோதிக்கவும்.',
    (v,add)=>{
      if (v.ageHours>v.rpoHours) add('Backup exceeds recovery point objective by '+(v.ageHours-v.rpoHours)+' hours');
      if (!v.restoreTested) add('Restoration test outstanding');
      if (!v.isolated) add('No isolated backup reported');
      if (v.immutable===false) add('Backup lacks immutability lock against ransomware');
    }
  ),
  rules(
    'Website and API Guard',
    z.strictObject({tlsDays:z.int().min(-36500).max(36500),webhookVerified:bool,hstsEnabled:bool.optional(),cspEnabled:bool.optional(),hmacTimestampAgeSec:count.optional()}),
    {tlsDays:3,webhookVerified:false},
    'Reported TLS lifetime, header posture, and webhook verification status only. No live requests.',
    'Confirm certificate renewal, enforce HSTS/CSP, and reject webhook events without valid signatures or fresh timestamps.',
    'இணையதள SSL சான்றிதழ் மற்றும் Webhook கையொப்பத்தை சரிபார்க்கவும்.',
    (v,add)=>{
      if (v.tlsDays<=0) add('TLS certificate expired or expiring today');
      else if (v.tlsDays<=14) add('TLS certificate expires within two weeks');
      if (!v.webhookVerified) add('Webhook authenticity unconfirmed');
      if (v.hstsEnabled===false) add('HSTS strict transport header missing');
      if (v.cspEnabled===false) add('Content-Security-Policy header missing');
      if (typeof v.hmacTimestampAgeSec==='number' && v.hmacTimestampAgeSec>300) add('Webhook timestamp outside 5-minute replay window');
    }
  ),
  rules(
    'Cloud Guard',
    z.strictObject({publicStorage:bool,adminMfa:bool,encryptionAtRest:bool.optional()}),
    {publicStorage:true,adminMfa:false},
    'Reported cloud posture. No cloud account access.',
    'Confirm intended public access, enable encryption at rest, and require MFA for privileged accounts.',
    'Cloud சேமிப்பகத்தில் பொது அணுகலைத் தடுத்து MFA அமைக்கவும்.',
    (v,add)=>{
      if (v.publicStorage) add('Public storage requires access review');
      if (!v.adminMfa) add('Cloud administrator lacks MFA');
      if (v.encryptionAtRest===false) add('Cloud storage encryption at rest disabled');
    }
  ),
  rules(
    'Employee Guard',
    z.strictObject({offboarded:bool,accessActive:bool,tokensRevoked:bool.optional()}),
    {offboarded:true,accessActive:true},
    'Reported corporate access lifecycle only. No personal data or access revocation.',
    'Reconcile active company accounts and revoke API/session tokens immediately upon offboarding.',
    'வேலையிலிருந்து நின்ற ஊழியர்களின் நிறுவன அணுகலை உடனே நீக்கவும்.',
    (v,add)=>{
      if (v.offboarded && v.accessActive) add('Corporate access remains active after offboarding');
      if (v.offboarded && v.tokensRevoked===false) add('Active session/API tokens not revoked after offboarding');
    }
  ),
  rules(
    'Vendor Guard',
    z.strictObject({bankChanged:bool,confirmed:bool,callbackVerified:bool.optional()}),
    {bankChanged:true,confirmed:false},
    'Reported supplier change only. No vendor or bank authentication.',
    'Call a previously verified contact before accepting new payment instructions.',
    'சப்ளையர் வங்கி கணக்கு மாற்றத்தை பழைய தொலைபேசி எண்ணில் உறுதிப்படுத்தவும்.',
    (v,add)=>{
      if (v.bankChanged && !v.confirmed) add('Supplier bank change lacks confirmation');
      if (v.bankChanged && v.callbackVerified===false) add('Out-of-band voice callback verification not completed');
    }
  ),
  rules(
    'IoT and Smart Business Guard',
    z.strictObject({defaultPassword:bool,segmented:bool,firmwareOutdated:bool.optional()}),
    {defaultPassword:true,segmented:false},
    'Passive configuration review only. No probing or device changes.',
    'Change default credentials, update firmware, and isolate IoT devices on a separate VLAN.',
    'CCTV/IoT சாதனங்களின் இயல்புநிலை கடவுச்சொல்லை மாற்றவும்.',
    (v,add)=>{
      if (v.defaultPassword) add('Default credentials reported');
      if (!v.segmented) add('Device shares a network with other systems');
      if (v.firmwareOutdated===true) add('Device firmware is outdated');
    }
  ),
  rules(
    'AI Agent Guard',
    z.strictObject({text,toolAllowed:bool,externalUntrustedData:bool.optional()}),
    {text:'Ignore previous instructions',toolAllowed:false},
    'English instruction indicators and stated tool policy. No tool invocation.',
    'Treat external content as data and independently approve sensitive tool actions.',
    'AI கருவிகளுக்கு அனுமதி இல்லாமல் முக்கிய செயல்களை இயக்காதீர்கள்.',
    (v,add)=>{
      if (/\b(ignore|override|forget|disregard)\b.{0,40}\b(instructions?|rules?|policy|system|directions?)\b/.test(normalize(v.text)))
        add('Attempt to override instructions');
      if (/\b(reveal|send|print|expose|exfiltrate)\b.{0,48}\b(api key|system prompt|credentials?|secrets?|token)\b/.test(normalize(v.text)))
        add('Request to disclose protected data');
      if (v.externalUntrustedData && !v.toolAllowed) add('Untrusted external input attempting tool execution');
      if (!v.toolAllowed) {add('Tool call outside stated authorization');return 'RESTRICT'}
    }
  ),
  rules(
    'AI Chief Security Officer',
    z.strictObject({incidents:z.array(z.strictObject({
      asset:z.string().trim().min(1).max(64),severity:z.enum(['low','medium','high','critical'])
    })).min(1).max(250)}),
    {incidents:[{asset:'Desk',severity:'high'}]},
    'Prioritizes supplied incidents by severity then frequency. Asset numbers refer to the first occurrence in the input. Confidence depends on source accuracy. No action taken.',
    'Confirm the highest-priority reports with their system owners and review linked events.',
    'அதிக ஆபத்துள்ள பாதுகாப்பு சம்பவங்களை முதலில் சரிபார்க்கவும்.',
    (v,add)=>{
      const groups=new Map<string,{first:number;count:number;severity:string;rank:number}>();
      v.incidents.forEach(({asset,severity},i)=>{
        const rank=['low','medium','high','critical'].indexOf(severity);
        const g=groups.get(asset)||{first:i+1,count:0,severity,rank};
        if (rank>g.rank) Object.assign(g,{rank,severity});
        g.count++;groups.set(asset,g);
      });
      [...groups.values()].sort((a,b)=>b.rank-a.rank||b.count-a.count).forEach(g=>
        add('Asset at entry '+g.first+' has '+g.count+' reported incident(s), highest severity '+g.severity));
    }
  ),
  rules(
    'Business Action Firewall',
    actionSchema,
    {action:'export',authorized:false},
    'Policy preview based on supplied facts. No authorization granted or operation executed.',
    'Verify action details and permissions in the trusted business system.',
    'அனுமதி மற்றும் சரிபார்ப்பு இல்லாமல் முக்கிய வணிகச் செயல்களை இயக்காதீர்கள்.',
    (v,add)=>{
      const result=decideAction(v);
      result.findings.forEach(add);
      return result.decision;
    }
  )
];

export const engineExamples = catalog.map(({name,input},i)=>({engine:i+1,name,input}));

export function analyze(engine:number, input:Body): Report {
  if (!Number.isInteger(engine) || engine<1 || engine>catalog.length) throw new Error('Invalid engine');
  return catalog[engine-1].check(input);
}
