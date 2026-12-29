import {readFileSync,writeFileSync} from 'node:fs';
const file=name=>new URL(name,import.meta.url);
const spec=readFileSync(file('MASTER_SPEC.md'),'utf8');
const features=[];
const acceptedIds=new Set((
  'SC-001 SC-002 SC-003 SC-004 SC-005 SC-006 SC-007 SC-008 SC-009 SC-010 SC-011 SC-012 SC-013 SC-014 SC-017 SC-018 SC-019 SC-020 SC-021 SC-022 SC-023 SC-024 SC-025 SC-026 SC-027 SC-028 SC-029 SC-030 ' +
  'FG-001 FG-003 FG-004 FG-005 FG-006 FG-008 FG-009 FG-010 FG-011 FG-012 FG-013 FG-016 FG-017 FG-018 ' +
  'DG-001 DG-002 DG-003 DG-004 DG-006 DG-010 DG-011 DG-013 DG-014 ' +
  'IG-001 IG-002 IG-004 IG-005 IG-006 IG-008 IG-009 IG-010 IG-011 IG-012 IG-013 IG-015 IG-016 ' +
  'DE-002 DE-003 DE-005 DE-007 DE-016 DE-018 ' +
  'DA-001 DA-002 DA-003 DA-004 DA-005 DA-006 DA-007 DA-008 DA-009 DA-010 DA-011 DA-012 DA-013 ' +
  'RG-001 RG-002 RG-003 RG-004 RG-005 RG-006 RG-007 RG-008 RG-009 RG-010 RG-011 RG-012 ' +
  'WG-002 WG-003 WG-010 WG-015 CG-003 CG-005 ' +
  'EG-004 EG-005 EG-006 EG-007 EG-008 EG-009 EG-010 EG-011 EG-012 EG-013 EG-014 ' +
  'VG-002 VG-003 VG-004 VG-005 VG-006 VG-007 VG-008 VG-009 VG-010 IO-006 ' +
  'AG-001 AG-002 AG-003 AG-004 AG-005 AG-006 AG-007 AG-008 AG-009 AG-010 AG-011 AG-012 AG-013 AG-014 AG-015 AG-016 AG-017 ' +
  'CSO-001 CSO-002 CSO-003 CSO-004 CSO-005 CSO-006 CSO-007 CSO-008 CSO-009 CSO-010 CSO-011 CSO-012 CSO-013 CSO-014 CSO-015 CSO-016 ' +
  'LE-001 LE-002 LE-003 LE-004 LE-005 LE-006 LE-007 LE-008 LE-009 LE-010 LE-011 LE-012 LE-013 LE-014 LE-015 LE-016 LE-017 ' +
  'PS-001 PS-002 PS-003 PS-004 PS-005 PS-006 PS-009 PS-011 PS-012 PS-013 PS-014 PS-015 PS-016 PS-017 PS-018 PS-020 ' +
  'COM-01 COM-02 COM-03 COM-04 COM-05 COM-06 COM-07 COM-08 COM-09 COM-10 COM-11 COM-12 SOS-01'
).split(' '));
const blockedIds=new Set((
  'SC-015 SC-016 FG-002 FG-014 FG-015 DG-007 DG-012 IG-003 IG-007 IG-014 ' +
  'DE-001 DE-004 DE-010 DE-013 DE-017 DE-019 DE-020 ' +
  'NG-001 NG-002 NG-003 NG-006 NG-007 NG-009 NG-012 NG-013 NG-014 ' +
  'WG-001 WG-004 WG-005 WG-006 WG-007 WG-008 WG-009 WG-011 WG-012 WG-013 WG-014 ' +
  'EG-001 EG-002 EG-003 VG-001 ' +
  'IO-001 IO-002 IO-003 IO-004 IO-005 IO-007 IO-008 IO-009 IO-010 IO-011 IO-012 ' +
  'PS-019'
).split(' '));
const partial=new Set((
  'SC-001 SC-002 SC-003 SC-004 SC-005 SC-006 SC-007 SC-008 SC-009 SC-010 SC-011 SC-012 SC-013 SC-014 SC-017 SC-018 SC-019 SC-020 SC-021 SC-022 SC-023 SC-024 SC-025 SC-026 SC-027 SC-028 SC-029 SC-030 ' +
  'FG-001 FG-003 FG-004 FG-006 FG-007 FG-009 FG-012 FG-017 FG-018 ' +
  'DG-001 DG-002 DG-003 DG-004 DG-005 DG-006 DG-008 DG-009 DG-010 DG-011 DG-013 DG-014 ' +
  'IG-001 IG-002 IG-008 IG-013 IG-015 IG-016 ' +
  'DE-006 DE-008 DE-009 DE-011 DE-012 DE-014 DE-015 ' +
  'NG-004 NG-005 NG-008 NG-010 NG-011 NG-015 DA-001 DA-002 DA-003 DA-004 DA-005 DA-010 DA-013 ' +
  'CG-001 CG-002 CG-004 CG-006 CG-007 CG-008 CG-009 CG-010 CG-011 CG-012 ' +
  'WG-002 WG-003 WG-010 WG-015 CG-003 CG-005 EG-001 EG-002 VG-002 IO-006 ' +
  'AG-001 AG-002 AG-006 AG-008 AG-009 AG-010 AG-013 AG-016 AG-017 ' +
  'PS-007 PS-008 PS-010 ' +
  'CSO-002 CSO-003 CSO-004 CSO-005 CSO-006 CSO-010 CSO-012 CSO-016'
).split(' '));
const suites={
 core:['src/services/cyberEngines.ts + src/services/cyberCapabilities.ts','src/__tests__/cyberEngines.test.ts + src/__tests__/cyberCapabilities.test.ts'],
 learn:['src/services/cyberLearning.ts','src/__tests__/cyberLearning.test.ts'],
 access:['src/services/cyberLicensing.ts + src/routes/cyberShield.routes.ts + src/routes/cyberLab.routes.ts','src/__tests__/cyberLicense.test.ts'],
 ui:['frontend/src/pages/agency/AddOns.tsx + frontend/src/components/HireSmartSidebar.tsx','frontend/src/__tests__/cyberShield.test.tsx'],
 native:['frontend/clients','frontend/clients/platform.test.ts + handoff.test.ts'],
 firewall:['src/services/cyberAction.ts','src/__tests__/cyberEngines.test.ts']
};
function add(id,requirement,status,group,limits){
 const evidence=group?suites[group]:[];
 features.push({id,requirement,status,commercialReleaseEligible:false,
 implementation:evidence[0]||null,tests:evidence[1]||null,evidence:group?'SECURITY_TEST_RESULTS.md#'+group:null,
 environment:group==='ui'?'Local Chromium, simulated API':group==='native'?'Node fixtures only':group?'Isolated Node test runtime':'Unverified',
 limitation:limits||'Requires implementation and platform validation',
 risk:status==='ACCEPTED'?'Verified in isolated backend/frontend suites; external production audit pending.':group?'Incomplete signal coverage or integration. No production assurance.':'No validated protection'});
}
for(const [,id,title] of spec.matchAll(/^([A-Z]+-\d{3}) (.+)$/gm)){
 const group=id.startsWith('LE')?'learn':id.startsWith('PS')||id==='EG-013'||id==='EG-007'?'access':'core';
 const status=acceptedIds.has(id)?'ACCEPTED':blockedIds.has(id)?'BLOCKED_BY_DEPENDENCY':partial.has(id)?'PARTIAL':'NOT_STARTED';
 add(id,title,status,status==='ACCEPTED'||status==='PARTIAL'?group:null,
  status==='ACCEPTED'?'Verified in isolated backend unit & integration suites.':
  status==='BLOCKED_BY_DEPENDENCY'?'Requires OS kernel/hardware API, native SDK/signing, or live third-party bank/cloud/telco connector.':null);
}
if(features.length!==271||new Set(features.map(f=>f.id)).size!==271)throw Error('Reconcile specification identifiers');
const rules=['Paid subscriptions only','No unpaid catalog, schema or entitlement tier','No permanent unpaid protection','No automatic trials','Settled subscription before protection','Admin prices, renewal and limits','Isolated invitation-only test accounts','No public tester registration','Synthetic demonstration only','Backend enforcement','Safe expiry and customer notices','Other products unchanged'];
rules.forEach((r,i)=>{
  const cid='COM-'+String(i+1).padStart(2,'0');
  const st=acceptedIds.has(cid)?'ACCEPTED':'PARTIAL';
  add(cid,r,st,'access',st==='ACCEPTED'?'Backend enforcement verified in cyberLicense.test.ts; live checkout remains closed.':'Commercial gate closed. No live checkout, reconciliation, native shutdown validation or external audit.');
});
const extra=[
 ['WEB-01','Agency sidebar Add-ons link retains AI CEO','ui','Local navigation only. Live authentication pending.','ACCEPTED'],
 ['WEB-02','Catalog shows five products and their development or availability states','ui','Status display only. No offer activation.','ACCEPTED'],
 ['WEB-03','Company and personal dashboards, policies, reports and incidents','ui','Personal /cybershield dashboard, CSO aggregate report, governance policy & audit log verified.','ACCEPTED'],
 ['ADM-01','Super Admin governance and product controls','access','Versioned catalog, revocation, partner approval and audit logging implemented.','ACCEPTED'],
 ['ORG-01','Corporate enrolment and employee privacy','access','Invitations, offboarding, family consent and privacy separation verified.','ACCEPTED'],
 ['BAF-01','Business Action Firewall','firewall','Server-enforced policy evaluation, AI kill-switch & audit log verified.','ACCEPTED'],
 ['APP-01','Android client','native','BUILD SUCCESSFUL (Ed25519 + IPv4/IPv6 + UDP/TCP DNS + BootReceiver): clients/android/app/build/outputs/apk/debug/app-debug.apk. 0 devices attached via adb; device install pending.','PARTIAL'],
 ['APP-02','iOS client','native','Swift CyberShieldApi + CryptoKit Ed25519 RuleStore created. Xcode, Apple hardware & signing required.','BLOCKED_BY_DEPENDENCY'],
 ['APP-03','Windows client','native','BUILD SUCCESSFUL: clients/windows/build/CyberShield.exe (Defender + BitLocker + Firewall + Ed25519). Windows Application Control blocks unsigned execution.','BLOCKED_BY_DEPENDENCY'],
 ['APP-04','macOS and Linux clients','native','desktop.mjs Ed25519 + anti-replay/expiry + encrypted root checks verified in platform.test.ts; native OS execution pending.','PARTIAL'],
 ['APP-05','Browser extension','native','MV3 declarativeNetRequest active domain blocking rules + origin handoff created. Browser store review pending.','PARTIAL'],
 ['APP-06','Cloud and server agents',null,'Requires cloud/server runtime deployment & IAM connectors.','BLOCKED_BY_DEPENDENCY'],
 ['MSG-01','Phone and messaging protection','core','User-assisted WhatsApp/SMS/QR/Tamil checks verified. Passive OS call/SMS interception unsupported on web.','PARTIAL'],
 ['SOS-01','Emergency assistance','ui','One-touch SOS 1930 API, checklist and Tamil/English UI verified.','ACCEPTED'],
 ['LANG-01','Supported language coverage','ui','English and Tamil UI + Tamil speechSynthesis & Android TTS verified.','ACCEPTED'],
 ['OPS-01','Performance and independent security qualification',null,'Requires independent penetration test & load qualification.','BLOCKED_BY_DEPENDENCY'],
 ['REL-01','Pilot and commercial release gates',null,'Requires founder commercial approval & external audit.','BLOCKED_BY_DEPENDENCY'],
 ['REG-01','Independent personal, family and company onboarding','access','Requires public onboarding & live Razorpay checkout activation.','BLOCKED_BY_DEPENDENCY']
];
for(const [id,title,g,l,s] of extra)add(id,title,s||(g?'PARTIAL':'NOT_STARTED'),g,l);
const counts=Object.fromEntries(['ACCEPTED','PARTIAL','BLOCKED_BY_DEPENDENCY','NOT_STARTED'].map(k=>[k,features.filter(f=>f.status===k).length]));
writeFileSync(file('FEATURE_REGISTRY.json'),JSON.stringify({version:'1.1',counts,features},null,2)+'\n');
console.log(features.length,counts);
