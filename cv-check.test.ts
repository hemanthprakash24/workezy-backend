import { it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import { readFileSync, writeFileSync } from 'node:fs';
import request from 'supertest';
import app from './src/index.js';
import { readQuality, compactQuality } from './src/services/resumeQuality.js';
import { Candidate } from './src/models/Candidate.js';
import { generateToken } from './src/utils/jwt.js';
import { AIFactory } from './src/services/ai/aiFactory.js';
import { StorageServiceFactory } from './src/services/storageService.js';

it.runIf(process.env.RESUME_ISOLATED_TEST === '1' && !!process.env.RESUME_BENCHMARK_DIR)(
  'measures authenticated local PDF uploads',
  async () => {
    if (!process.env.RESUME_ISOLATED_TEST) throw Error('Use vitest.resume.ts with disposable MongoDB');
    await mongoose.connect('mongodb://127.0.0.1:1/isolated');
    vi.spyOn(AIFactory, 'getProvider').mockResolvedValue(null);
    vi.spyOn(AIFactory, 'getFallbackProvider').mockResolvedValue(null);
    process.env.RESUME_VISION_ENABLED = 'false';
    StorageServiceFactory.setStorageService({
      uploadFile: async (b: Buffer, n: string) => ({
        storagePath: 'synthetic/' + n,
        fileSize: b.length,
        storageType: 'local',
      }),
      deleteFile: async () => true,
    } as any);
    const {execFileSync}=await import('node:child_process')
    const rows=JSON.parse(execFileSync('python',['-B','-c', "import pymupdf,glob,json,os;ps=sorted(glob.glob(os.path.join(glob.escape(os.environ['RESUME_BENCHMARK_DIR']),'*.pdf')));assert len(ps)==66;print(json.dumps([(p,chr(10).join(x.get_text() for x in pymupdf.open(p))) for p in ps]))"],{encoding:'utf8',maxBuffer:10000000}))
    const baseline=JSON.parse(readFileSync('../cv-check.json','utf8')).results
    expect(rows.map(([,s]:string[])=>s.trim().length||0)).toEqual(baseline.map((x:any)=>x.chars))
    const results=[]
    for(const [path,embedded] of rows){
      let t=embedded
      if(!t.trim()){
        // Independent rendering for account setup. The OCR engine itself is shared.
        const {createWorker}=await import('tesseract.js')
        const {createRequire}=await import('node:module')
        const {langPath}=createRequire(import.meta.url)('@tesseract.js-data/eng')
        const worker=await createWorker('eng',1,{langPath:langPath+'_best_int',cacheMethod:'none'})
        try{
          const img=execFileSync('python',['-B','-c',"import pymupdf,sys;doc=pymupdf.open(sys.argv[1]);sys.stdout.buffer.write(doc[0].get_pixmap(dpi=180).tobytes('png'))",path],{maxBuffer:10000000})
          t=(await worker.recognize(img)).data.text
        } finally {await worker.terminate()}
      }
      const id=results.length+1
      const email=t.match(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/i)?.[0]?.toLowerCase()||'unknown@example.invalid'
      const userId=new mongoose.Types.ObjectId()
      const candidate=await Candidate.create({userId,email,fullName:t.trim().split('\n')[0].trim().slice(0,60)||'Unknown'})
      const token=generateToken({userId:String(userId),email,role:'candidate',candidateId:candidate.id})
      const start=performance.now()
      const res=await request(app).post('/api/candidates/upload-resume').set('Authorization','Bearer '+token).attach('resume',readFileSync(path),id+'.pdf')
      const a=res.body.candidate
      if(a && !results.length){
        const {JobAssistService}=await import('./src/services/jobAssistService.js')
        const {MatchingEngine}=await import('./src/services/matchingEngine.js')
        const {JobRequirement}=await import('./src/models/JobRequirement.js')
        await Candidate.updateOne({_id:candidate._id},{$set:{hasActiveJobAssist:true,jobAssistExpiresAt:new Date(Date.now()+600000),'consent.allowInternalAutoApply':true,'consent.profileVisibility':'public_to_agencies'}})
        expect((await JobAssistService.processAutomatedApplications(candidate.id)).candidatesProcessed).toBe(0)
        const requirement=new mongoose.Types.ObjectId()
        const mock=vi.spyOn(JobRequirement,'findById').mockResolvedValue({_id:requirement} as any)
        try{
          expect((await MatchingEngine.runMatchingForRequirement(String(requirement))).totalEvaluated).toBe(0)
        } finally {mock.mockRestore()}
        const confirm=(body:object)=>request(app).post('/api/candidates/confirm-profile').set('Authorization','Bearer '+token).send(body)
        expect((await confirm({})).status).toBe(409)
        expect((await confirm({asOf:'stale',experienceYears:a.totalExperienceYears,reviewed:true})).status).toBe(409)
        expect((await confirm({asOf:a.resumeIntelligence.asOf,experienceYears:a.totalExperienceYears,reviewed:true})).status).toBe(200)
        expect((await JobAssistService.processAutomatedApplications(candidate.id)).candidatesProcessed).toBe(1)
        const history=(body:object)=>request(app).put('/api/candidates/review-history').set('Authorization','Bearer '+token).send(body)
        const first=a.resumeIntelligence.entries.find((e:any)=>e.employment)
        const correction={asOf:a.resumeIntelligence.asOf,line:first.source[0].line,start:'2020-01',end:'2021-01'}
        expect((await history({...correction,end:'2019-01'})).status).toBe(400)
        expect((await history(correction)).status).toBe(200)
        expect((await history(correction)).status).toBe(409)
        const edited=await Candidate.findById(candidate._id,'+resumeIntelligence')
        expect(edited?.isProfileConfirmed).toBe(false)
        expect(edited?.resumeIntelligence?.entries.find(e=>e.source[0].line===correction.line)?.months).toBe(12)
        expect((await JobAssistService.processAutomatedApplications(candidate.id)).candidatesProcessed).toBe(0)
        const skill=await request(app).post('/api/candidates/skills').set('Authorization','Bearer '+token)
          .send({skillName:'Illustrative skill',category:'general',evidenceStrength:'strong'})
        expect(skill.body.skill.evidenceStrength).toBe('weak')
      }
      const jobs=a?.resumeIntelligence?.entries.filter((e:any)=>e.employment)||[]
      const skills=(res.body.skills||[]).map((s:any)=>s.skillName.toLowerCase().replace(/[^a-z0-9]/g,''))
      const targets=['javascript','typescript','react','node','python','java','mongodb','mysql','docker','aws','angular','html','css'].filter(s=>new RegExp('\\b'+s+'\\b','i').test(t))
      const missing=targets.filter(s=>!skills.some((k:string)=>k===s||k===s+'js'))
      const intel=a?.resumeIntelligence
      const canon=(s:string)=>s.toLowerCase().replace(/[^\p{L}\d]/gu,'')
      const corpus=canon(t)
      const evidence=(value:string)=>!value?'-':corpus.includes(canon(value))?'y':'n'
      const checks:Record<string,string[]>={}
      const check=(field:string,v:string)=>{if(v)(checks[field]??=[]).push(evidence(v))}
      for(const e of jobs){check('company',e.company);check('role',e.role);check('start',e.start);check('end',e.end)}
      for(const e of a?.education||[]){check('institution',e.institution);check('degree',e.degree)}
      for(const p of res.body.projects||[])check('project',p.projectName)
      for(const s of res.body.skills||[])check('skill',s.skillName)
      const audit={checks,reported:intel?.reportedYears,issues:intel?.issues.map((s:string)=>s.split(' ').slice(0,2).join(' ').replace(/[^a-z ]/gi,'')),
        referenceComplete:!!embedded.trim(),
        reviewFields:intel?.review?.map((q:any)=>[q.field,q.severity]),
        repairs:intel?.repairs,
        pairs:jobs.map((e:any)=>[e.company,e.role].map(s=>require('node:crypto').createHash('sha256').update(canon(s||'')).digest('hex').slice(0,20))),
        records:intel?.entries.map((e:any)=>[e.employment?'w':'p',e.type,e.interval,e.months,!!e.conflict,!!e.company,!!e.role,e.source[0].line,!!e.start,!!e.end]),
        severity:intel?.review?.map((v:any)=>v.severity)}
      results.push({id,audit,status:res.status,ms:Math.round(performance.now()-start),chars:t.trim().length,owner:a?._id===candidate.id,
        workHeading:/^\s*(?:(?:professional|work|relevant|industry|employment)\s+)?(?:experience|work history|employment history)\s*:?\s*$/im.test(t),
        jobs:jobs.length,complete:jobs.filter((e:any)=>e.role&&e.company).length,months:a?.resumeIntelligence?.professionalMonths,
        eduHeading:/^\s*(education|academic qualifications)\s*:?\s*$/im.test(t),education:a?.education?.length,
        projectHeading:/^\s*(?:personal |academic |key )?projects?\s*:?\s*$/im.test(t),projects:res.body.projects?.length,skills:skills.length,targets:targets.length,missing})
    }
    writeFileSync(process.env.ACCEPTANCE_BASELINE?'../cv-audit-before.json':'../cv-audit-after.json',JSON.stringify({results,quality:await readQuality()},null,2))
    expect(results).toHaveLength(66)
    expect(results.filter(x=>!x.owner).map(x=>[x.id,x.status])).toEqual([])
    expect(results.filter(x=>x.workHeading&&!x.jobs || x.projectHeading&&!x.projects || x.eduHeading&&!x.education).map(x=>x.id)).toEqual([])
  },240000)


