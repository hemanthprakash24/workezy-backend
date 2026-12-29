import {it,expect,beforeAll,afterAll} from 'vitest';
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import routes from '../routes/cyberShield.routes.js';
import lab from '../routes/cyberLab.routes.js';
import {Organization} from '../models/Organization.js';
import {Notification} from '../models/Notification.js';
import {User} from '../models/User.js';
import {generateToken} from '../utils/jwt.js';
import {applySettlement,CyberIncident,CyberTerm,sendExpiryNotices} from '../services/cyberLicensing.js';
import {randomUUID} from 'node:crypto';

const app=express().use(express.json()).use('/api/cybershield',routes);
app.use('/lab',lab);
const oid=()=>new mongoose.Types.ObjectId().toString();
const agencyId=oid(),owner=oid(),employee=oid(),admin=oid(),other=oid();
let db:MongoMemoryServer;
const tokens=new Map<string,string>();
const api=(who:string)=>request.agent(app).set('Authorization','Bearer '+tokens.get(who));
const base='/api/cybershield';
const plan={code:'company',name:'Business',employees:1,devices:1,months:1,pricePaise:59900};
const config={plans:[plan],enabled:[1],products:[]};
const order={agencyId,plan,orderId:'A'};
const receipt={agencyId,product:'cybershield',orderId:'A',paymentId:'P',currency:'INR',amount:59900,state:'captured',planCode:plan.code};
beforeAll(async()=>{
 process.env.JWT_SECRET=randomUUID()+randomUUID();
 db=await MongoMemoryServer.create();await mongoose.connect(db.getUri());
 for(const [userId,role,email,tenant] of [[owner,'agency_admin','a@example.org',agencyId],[employee,'recruiter','b@example.org',agencyId],[admin,'super_admin','c@example.org',undefined],[other,'agency_admin','d@example.org',oid()]] as const){
 await User.create({_id:userId,email,role,fullName:'Example',agencyId:tenant,status:'active',isVerified:true,passwordHash:randomUUID()});
 tokens.set(userId,generateToken({userId,email,role,agencyId:tenant}));
 if(userId===other)await Organization.create({agencyId:tenant,owner:other});
 }
 await Organization.create({agencyId,owner,seats:2,expiresAt:new Date(Date.now()+86400000),members:[{userId:employee,role:'recruiter',active:true}]});
},45000);
afterAll(async()=>{await mongoose.disconnect();await db?.stop()});
it('limits lab testing to a named invitee with revocable single-use consent',async()=>{
 await api(admin).post('/lab/invite').send({identity:employee,engines:[1]}).expect(404);
 process.env.CYBER_LAB='isolated';
 try{
 const grant=(await api(admin).post('/lab/invite').send({identity:employee,engines:[1]}).expect(201)).body;
 const accept=(user:string)=>api(user).post('/lab/accept').send({token:grant.token});
 await accept(owner).expect(403);await accept(employee).expect(204);await accept(employee).expect(403);
 const check=(engine:number)=>api(employee).post('/lab/evaluate').send({engine,input:{text:'Update KYC immediately'}});
 await check(1).expect(200);await check(2).expect(403);
 await api(employee).post(base+'/analyze').send({engine:1}).expect(403);
 await api(admin).post('/lab/revoke').send({id:grant.id}).expect(204);
 await check(1).expect(403);
 }finally{delete process.env.CYBER_LAB}
});
it('restricts policy writes, requires positive prices, isolates demo',async()=>{
 await request(app).get(base+'/dashboard').expect(401);
 await api(owner).put(base+'/admin').send(config).expect(403);
 await api(admin).put(base+'/admin').send({...config,plans:[{...plan,pricePaise:0}]}).expect(400);
 await api(admin).put(base+'/admin').send(config).expect(200);
 await api(owner).post(base+'/demo').send({engine:1,input:{}}).expect(400);
 await api(owner).post(base+'/demo').send({engine:1}).expect(200);
 await api(owner).post(base+'/invite').send({email:'b@example.org'}).expect(403);
 expect(await CyberTerm.countDocuments()).toBe(0);
 expect(await CyberIncident.countDocuments()).toBe(0);
});
it('checks settlement and caps, consent and device ownership',async()=>{
 await expect(applySettlement(order,{...receipt,amount:0})).rejects.toThrow();
 await applySettlement(order,receipt);await applySettlement(order,receipt);
 await expect(applySettlement({...order,orderId:'B'},{...receipt,orderId:'B'})).rejects.toThrow();
 expect(await CyberTerm.countDocuments()).toBe(1);
 await api(owner).post(base+'/invite').send({email:'b@example.org'}).expect(200);
 await api(owner).post(base+'/invite').send({email:'a@example.org'}).expect(409);
 await api(employee).post(base+'/accept').send({consent:false}).expect(400);
 await api(employee).post(base+'/accept').send({consent:true}).expect(200);
 const add=()=>api(employee).post(base+'/devices').send({label:'private phone',kind:'mobile',consent:true});
 const responses=await Promise.all([add(),add()]);
 expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
 const deviceId=responses.find(r=>r.status===200)!.body.id;
 const check={deviceId,engine:1,input:{text:'Share OTP immediately. Update KYC.'}};
 await api(employee).post(base+'/analyze').send({...check,engine:2}).expect(403);
 await api(employee).post(base+'/analyze').send(check).expect(200);
 await api(other).post(base+'/analyze').send(check).expect(403);
 const view=await api(owner).get(base+'/dashboard').expect(200);
 expect(view.body.devices).toEqual([]);expect(view.body.incidents).toEqual([]);
 expect(view.body.seats[0].devices).toBe(1);
 expect(JSON.stringify(await CyberIncident.find())).not.toContain(check.input.text);
 await api(employee).delete(base+'/devices/'+deviceId).expect(200);
 await api(employee).post(base+'/analyze').send(check).expect(403);
});
it('warns and expires safely without duplicate notices',async()=>{
 await CyberTerm.updateOne({agencyId},{expiresAt:new Date(Date.now()+60000)});
 await sendExpiryNotices();await sendExpiryNotices();
 await CyberTerm.updateOne({agencyId},{expiresAt:new Date(Date.now()-1)});
 await sendExpiryNotices();
 expect(await Notification.countDocuments({'metadata.cyberNotice':{$exists:true}})).toBe(4);
 await api(employee).post(base+'/devices').send({label:'phone',kind:'mobile',consent:true}).expect(403);
 await api(owner).delete(base+'/seats/'+employee).expect(200);
 expect((await CyberTerm.findOne())?.seats.length).toBe(0);
});
it('denies commercial activation outside isolated tests and supports revocation',async()=>{
 const next={...order,orderId:'C'};
 const captured={...receipt,orderId:'C',paymentId:'P2'};
 const previous=process.env.APP_ENV;
 process.env.APP_ENV='production';
 try{await expect(applySettlement(next,captured)).rejects.toThrow('closed')}
 finally{if(previous)process.env.APP_ENV=previous;else delete process.env.APP_ENV}
 await applySettlement(next,captured);
 await api(owner).post(base+'/admin/revoke').send({agencyId}).expect(403);
 await api(admin).post(base+'/admin/revoke').send({agencyId}).expect(200);
 expect((await api(owner).get(base+'/dashboard')).body.subscription.active).toBe(false);
});

it('supports offboarding, audit logs, SOS 1930 guidance, and fail-closed business action firewall',async()=>{
 await CyberTerm.deleteMany({agencyId});
 const next={...order,orderId:'D'};
 const captured={...receipt,orderId:'D',paymentId:'P3'};
 await applySettlement(next,captured);
 await api(owner).post(base+'/invite').send({email:'b@example.org'}).expect(200);
 await api(employee).post(base+'/accept').send({consent:true}).expect(200);
 await api(employee).post(base+'/devices').send({label:'work-laptop',kind:'computer',consent:true}).expect(200);

 // Non-owner cannot self-authorize high-impact firewall actions
 const fwRes=await api(employee).post(base+'/firewall/evaluate').send({action:'payment',authorized:true,identified:true,authentic:true,inScope:true,unusual:false,threatMatch:false,destination:'trusted',deviceRisk:'low',accountRisk:'low',impact:'high',independentApproval:true}).expect(200);
 expect(fwRes.body.decision).toBe('RESTRICT');

 // Emergency SOS 1930 assistance
 const sosRes=await api(employee).post(base+'/sos').send({incidentType:'digital_arrest',summary:'Caller claiming CBI demanded UPI transfer'}).expect(201);
 expect(sosRes.body.helpline).toBe('1930');
 expect(sosRes.body.checklist.length).toBeGreaterThanOrEqual(3);

 // Offboard employee seat & devices + inspect audit log
 const offRes=await api(owner).post(base+'/offboard').send({userId:employee}).expect(200);
 expect(offRes.body.offboarded).toBe(true);
 expect(offRes.body.removedDevices).toBe(1);

 const auditRes=await api(owner).get(base+'/audit').expect(200);
 expect(auditRes.body.logs.some((l:any)=>l.action==='CYBER_EMPLOYEE_OFFBOARDED')).toBe(true);
});
