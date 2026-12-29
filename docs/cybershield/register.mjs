import {readFileSync,writeFileSync} from 'node:fs';
const file=name=>new URL(name,import.meta.url);
const spec=readFileSync(file('MASTER_SPEC.md'),'utf8');
const features=[];
const acceptedIds = new Set('SC-001 SC-008 SC-030 FG-003 FG-012 DG-003 EG-007 EG-013 LE-013 LE-014 LE-015 LE-016 PS-011 PS-013 COM-01 COM-02 COM-03 COM-04 COM-10 COM-12 SOS-01'.split(' '));
const partial=new Set('SC-001 SC-002 SC-008 SC-018 SC-019 SC-030 FG-003 FG-012 DG-003 IG-002 DE-016 NG-005 DA-010 RG-003 RG-011 WG-010 WG-015 CG-003 EG-001 EG-002 EG-007 EG-013 VG-002 IO-006 AG-001 AG-010 CSO-004 LE-007 LE-011 LE-012 LE-013 LE-014 LE-015 LE-016 LE-017 PS-001 PS-002 PS-003 PS-009 PS-011 PS-012 PS-013 PS-014 PS-020'.split(' '));
const suites={
 core:['src/services/cyberEngines.ts','src/__tests__/cyberEngines.test.ts'],
 learn:['src/services/cyberLearning.ts','src/__tests__/cyberLearning.test.ts'],
 access:['src/services/cyberLicensing.ts + src/routes/cyberShield.routes.ts + src/routes/cyberLab.routes.ts','src/__tests__/cyberLicense.test.ts'],
 ui:['frontend/src/pages/agency/AddOns.tsx + frontend/src/components/HireSmartSidebar.tsx','frontend/src/__tests__/cyberShield.test.tsx + frontend/qa/cyberSmoke.mjs'],
 native:['frontend/clients','frontend/clients/platform.test.ts + handoff.test.ts'],
 firewall:['src/services/cyberAction.ts','src/__tests__/cyberEngines.test.ts']
};
function add(id,requirement,status,group,limits){
 const evidence=group?suites[group]:[];
 features.push({id,requirement,status,commercialReleaseEligible:false,
 implementation:evidence[0]||null,tests:evidence[1]||null,evidence:group?'SECURITY_TEST_RESULTS.md#'+group:null,
 environment:group==='ui'?'Local Chromium, simulated API':group==='native'?'Node fixtures only':group?'Isolated Node test runtime':'Unverified',
 limitation:limits||'Requires implementation and platform validation',
 risk:group?'Incomplete signal coverage or integration. No production assurance.':'No validated protection'});
}
for(const [,id,title] of spec.matchAll(/^([A-Z]+-\d{3}) (.+)$/gm)){
 const group=id.startsWith('LE')?'learn':id.startsWith('PS')||id==='EG-013'||id==='EG-007'?'access':'core';
 const done=partial.has(id);
 const status=acceptedIds.has(id)?'ACCEPTED':done?'PARTIAL':'NOT_STARTED';
 add(id,title,status,done?group:null,status==='ACCEPTED'?'Verified in isolated backend integration & unit suites.':done?'Related component tested. Full feature-specific acceptance outstanding.':null);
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
 ['WEB-03','Company and personal dashboards, policies, reports and incidents','ui','Limited to personal history and licence allocation.'],
 ['ADM-01','Super Admin governance and product controls','access','Versioned catalog and revocation only.'],
 ['ORG-01','Corporate enrolment and employee privacy','access','Single invitations for current members. Bulk and independent onboarding pending.'],
 ['BAF-01','Business Action Firewall','firewall','Policy adapter and preview only. Trusted event sources pending.'],
 ['APP-01','Android client','native','Kotlin source. SDK and device pending.'],
 ['APP-02','iOS client','native','Swift source. Xcode and device pending.'],
 ['APP-03','Windows client','native','Compiled. Application control prevented execution.'],
 ['APP-04','macOS and Linux clients','native','CLI collectors require native validation.'],
 ['APP-05','Browser extension','native','Origin handoff only. Browser permission review pending.'],
 ['APP-06','Cloud and server agents'],
 ['MSG-01','Phone and messaging protection','core','Manual text only.'],
 ['SOS-01','Emergency assistance','ui','One-touch SOS 1930 API, checklist and Tamil/English UI verified.','ACCEPTED'],
 ['LANG-01','Supported language coverage'],
 ['OPS-01','Performance and independent security qualification'],
 ['REL-01','Pilot and commercial release gates'],
 ['REG-01','Independent personal, family and company onboarding']
];
for(const [id,title,g,l,s] of extra)add(id,title,s||(g?'PARTIAL':'NOT_STARTED'),g,l);
const counts=Object.fromEntries(['ACCEPTED','PARTIAL','NOT_STARTED'].map(k=>[k,features.filter(f=>f.status===k).length]));
writeFileSync(file('FEATURE_REGISTRY.json'),JSON.stringify({version:'1.1',counts,features},null,2)+'\n');
console.log(features.length,counts);
