import assert from 'node:assert/strict'
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import mongoose from 'mongoose'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import bcrypt from 'bcryptjs'
Object.assign(process.env,{VITEST:'true',NODE_ENV:'test',APP_ENV:'test',JWT_SECRET:randomUUID()+randomUUID(),VITE_API_URL:'/api'})
const db=await MongoMemoryReplSet.create({replSet:{count:1}})
try {
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const {default:app}=await import('../src/index.ts')
await mongoose.connect(db.getUri())
const {generateToken}=await import('../src/utils/jwt.ts')
const M=(name)=>mongoose.model(name)
await M('SystemSettings').create({workezzy3:{aiCeoEnabled:true,careerAgentEnabled:true,exchangeEnabled:true}})
const a=await M('Agency').create({name:'Sample Agency',officialEmail:'agency@example.com',email:'agency@example.com',phone:'+919800000000',city:'Bengaluru',isVerified:true,verificationStatus:'verified'})
const sessions={}
for(const [portal,role] of Object.entries({staff:'recruiter',agency:'agency_admin',candidate:'candidate',admin:'super_admin'})){
const email=portal+'@example.com',fullName='Test '+portal
const u=await M('User').create({email,fullName,role,isVerified:true,status:'active',agencyId:['agency','staff'].includes(portal)?a._id:undefined,passwordHash:await bcrypt.hash('Example-only-Test937!',10)})
const c=portal==='candidate'?await M('Candidate').create({userId:u._id,fullName,email}):null
const payload={userId:String(u._id),email,role,agencyId:u.agencyId?.toString(),candidateId:c?._id.toString(),tokenVersion:0}
sessions[portal]={token:generateToken(payload),user:{...payload,_id:payload.userId,fullName,isVerified:true}}
}
const express=(await import('express')).default
const web=express()
web.use('/api',(req,res,next)=>{req.url='/api'+req.url;delete req.headers.origin;app(req,res,next)})
web.use(express.static('../../shield-frontend/dist'))
web.use((req,res)=>res.sendFile('index.html',{root:'../../shield-frontend/dist'}))
const api=web.listen(5199,'127.0.0.1')
console.log('READY')

const {chromium}=await import('playwright')
const b=await chromium.launch()
try {
await M('Organization').collection.insertOne({agencyId:a._id,owner:new mongoose.Types.ObjectId(sessions.agency.user._id),seats:2,expiresAt:new Date(Date.now()+86400000),members:[{active:true,userId:new mongoose.Types.ObjectId(sessions.staff.user._id),role:'recruiter'}]})
const {applySettlement,CyberPolicy,CyberTerm}=await import('../src/services/cyberLicensing.ts')
const agencyId=String(a._id)
const plan={code:'shop',name:'Shop',pricePaise:59900,months:1,employees:10,devices:2}
await CyberPolicy.create({actor:sessions.admin.user.userId,snapshot:{plans:[plan],products:[],enabled:[1]}})
for(const width of [1366,390]){
 const orderId=String(width)
 await applySettlement({agencyId,plan,orderId},{orderId,agencyId,paymentId:orderId,state:'captured',product:'cybershield',planCode:plan.code,currency:'INR',amount:plan.pricePaise})
 const p=await b.newPage({viewport:{width,height:800}})
 const base='http://127.0.0.1:5199'
 await p.route('**/*',r=>new URL(r.request().url()).origin===base?r.continue():r.abort())
 const writes=[],errors=[]
 p.setDefaultTimeout(10000)
 p.on('pageerror',e=>errors.push(e.message))
 p.on('response',r=>{if(r.url().includes('/cybershield'))console.log(r.status(),new URL(r.url()).pathname)})
 p.on('request',r=>{if(r.method()==='POST')writes.push(r.url())})
 await p.addInitScript(ss=>{for(const k of ['agency','admin'])for(const [f,v] of Object.entries(ss[k]))sessionStorage.setItem('workessy_'+f+'_'+k,typeof v==='string'?v:JSON.stringify(v))},sessions)
 const invite=await p.request.post(base+'/api/cybershield/invite',{headers:{Authorization:'Bearer '+sessions.agency.token},data:{email:'agency@example.com'}})
 assert.equal(invite.status(),200)
    const check=async label=>{
      assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth+1),false,'Overflow '+label);
    };
    const click=name=>p.getByRole('button',{name,exact:true}).click();
    const nav=name=>p.getByRole('link',{name,exact:true}).first().click();
    await p.goto(base+'/agency/addons');
    await p.getByText('Employee seats assigned',{exact:true}).count();
    await p.getByText('Paid subscription · In development').waitFor();
    await check('catalog');
    await p.locator('a[href="/agency/addons/cybershield"]').first().click();
    await nav('Demo');await click('Run simulation');await p.getByText('Request for a private code').waitFor();await check('demo');
    await nav('Devices');
    await click('Accept invitation');assert(!writes.some(s=>s.endsWith('/accept')));
    await p.getByLabel(/I accept/).check();await click('Accept invitation');
    await p.getByLabel('Device label').fill('Example');await p.getByLabel(/I consent/).check();await click('Enrol device');
    await p.getByText(/Example · mobile/).first().waitFor();await check('devices');
    await nav('Checks');await p.getByLabel('Your device').selectOption({label:'Example'});
    await p.locator('textarea[name="text"]').fill('Share OTP immediately');await click('Send for review');
    await p.getByText('Request for a private code').waitFor();await check('checks');
    for(const name of ['Employees','Incidents','Policies','Reports','Subscription']){
      await nav(name);await check(name);
    }
    await p.goto(base+'/admin/cybershield');await click('+ Add paid plan');await check('admin');
    assert.deepEqual(errors,[]);
    console.log('PASS',width,writes);
    await p.close();
  }
}finally{await b.close();api.close()}
}finally{await mongoose.disconnect();await db.stop()}
process.exit()
