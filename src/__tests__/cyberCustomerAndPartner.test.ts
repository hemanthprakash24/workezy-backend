import { afterAll, beforeAll, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import routes from '../routes/cyberShield.routes.js';
import { User } from '../models/User.js';
import { generateToken } from '../utils/jwt.js';
import { CyberCustomerAccount } from '../services/cyberCustomer.js';

const app = express().use(express.json()).use('/api/cybershield', routes);
const oid = () => new mongoose.Types.ObjectId().toString();
const superAdminId = oid();
let db: MongoMemoryServer;
let adminToken: string;

beforeAll(async () => {
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
  await User.create({
    _id: superAdminId,
    email: 'superadmin@workezzy.example',
    role: 'super_admin',
    fullName: 'Super Admin',
    status: 'active',
    isVerified: true,
    passwordHash: randomUUID(),
  });
  adminToken = generateToken({ userId: superAdminId, email: 'superadmin@workezzy.example', role: 'super_admin' });
}, 45000);

afterAll(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

it('serves paid-only public catalog with zero free plans and allows independent individual & shop registration without HireSmart', async () => {
  const cat = await request(app).get('/api/cybershield/public/catalog').expect(200);
  expect(cat.body.paidOnly).toBe(true);
  expect(cat.body.freePlansAvailable).toBe(false);
  expect(cat.body.freeTrialsAvailable).toBe(false);
  expect(cat.body.accountTypes).toEqual(
    expect.arrayContaining(['individual', 'family_admin', 'family_member', 'shop_owner', 'business_admin', 'corporate_employee']),
  );

  // Individual registers directly (no HireSmart User record needed)
  const reg = await request(app)
    .post('/api/cybershield/customer/register')
    .send({
      email: 'citizen@example.in',
      fullName: 'Arun Kumar',
      accountType: 'individual',
      password: 'StrongCitizen#2026!',
    })
    .expect(201);
  expect(reg.body.subscriptionStatus).toBe('inactive');

  // Cannot enroll device without active paid subscription
  await request(app)
    .post('/api/cybershield/customer/devices')
    .set('Authorization', `Bearer ${reg.body.token}`)
    .send({ label: 'Pixel 8', kind: 'mobile' })
    .expect(403);
});

it('supports distribution partner registration, Super Admin approval, annual activation, commission tracking & customer privacy', async () => {
  const partnerReg = await request(app)
    .post('/api/cybershield/partners/register')
    .send({
      partnerName: 'Sri Murugan Mobile & CCTV Care',
      email: 'partner@murugancctv.example',
      partnerType: 'cctv_installer',
    })
    .expect(201);
  expect(partnerReg.body.approved).toBe(false);

  // Unapproved partner cannot activate
  await request(app)
    .post('/api/cybershield/partners/activate')
    .set('Authorization', 'Bearer ' + adminToken)
    .send({ referralCode: partnerReg.body.referralCode, customerEmail: 'citizen@example.in', planCode: 'personal_annual' })
    .expect(403);

  // Super Admin approves partner with 20% initial and 12% renewal commission
  await request(app)
    .post(`/api/cybershield/admin/partners/${partnerReg.body.partnerId}/approve`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ approved: true, commissionPct: 20, renewalCommissionPct: 12 })
    .expect(200);

  await request(app).post('/api/cybershield/partners/activate')
    .send({referralCode:partnerReg.body.referralCode,customerEmail:'citizen@example.in',planCode:'personal_annual'})
    .expect(401);
  const act = await request(app)
    .post('/api/cybershield/partners/activate')
    .set('Authorization', 'Bearer ' + adminToken)
    .send({ referralCode: partnerReg.body.referralCode, customerEmail: 'citizen@example.in', planCode: 'personal_annual' })
    .expect(201);

  expect(act.body.activated).toBe(true);
  expect(act.body.commissionPaise).toBe(19980); // 20% of 99900
  expect(act.body.devices).toBeUndefined(); // Partner never receives private customer details

  // Customer can now log in & enroll device on personal dashboard
  const login = await request(app)
    .post('/api/cybershield/customer/login')
    .send({ email: 'citizen@example.in', password: 'StrongCitizen#2026!' })
    .expect(200);
  expect(login.body.subscriptionStatus).toBe('active');

  await request(app)
    .post('/api/cybershield/customer/devices')
    .set('Authorization', `Bearer ${login.body.token}`)
    .send({ label: 'Pixel 8', kind: 'mobile' })
    .expect(201);

  const dash = await request(app)
    .get('/api/cybershield/customer/dashboard')
    .set('Authorization', `Bearer ${login.body.token}`)
    .expect(200);
  expect(dash.body.devices).toHaveLength(1);
});

it('supports family administrator inviting family member with consent and privacy separation', async () => {
  const famAdmin = await request(app)
    .post('/api/cybershield/customer/register')
    .send({ email: 'head@family.example', fullName: 'Lakshmi', accountType: 'family_admin', password: 'FamilyStrong#2026!' })
    .expect(201);
  const famMember = await request(app)
    .post('/api/cybershield/customer/register')
    .send({ email: 'member@family.example', fullName: 'Karthik', accountType: 'family_member', password: 'MemberStrong#2026!' })
    .expect(201);

  const partner = await request(app)
    .post('/api/cybershield/partners/register')
    .send({ partnerName: 'Tally Care Co', email: 'tally@care.example', partnerType: 'tally_erp_provider' })
    .expect(201);
  await request(app)
    .post(`/api/cybershield/admin/partners/${partner.body.partnerId}/approve`)
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ approved: true })
    .expect(200);
  await request(app)
    .post('/api/cybershield/partners/activate')
    .set('Authorization', 'Bearer ' + adminToken)
    .send({ referralCode: partner.body.referralCode, customerEmail: 'head@family.example', planCode: 'family_annual' })
    .expect(201);

  await request(app)
    .post('/api/cybershield/customer/family/invite')
    .set('Authorization', `Bearer ${famAdmin.body.token}`)
    .send({ memberEmail: 'member@family.example' })
    .expect(200);

  const joined = await request(app)
    .post('/api/cybershield/customer/family/accept')
    .set('Authorization', `Bearer ${famMember.body.token}`)
    .send({ consent: true })
    .expect(200);
  expect(joined.body.joined).toBe(true);

  const adminDash = await request(app)
    .get('/api/cybershield/customer/dashboard')
    .set('Authorization', `Bearer ${famAdmin.body.token}`)
    .expect(200);
  expect(adminDash.body.familyMembersCount).toBe(1);
  expect(adminDash.body.deviceLimit).toBe(2); // Family plan allows ten total, two per member.
  const extras=await Promise.all(Array.from({length:5},(_,i)=>request(app).post('/api/cybershield/customer/register').send({email:'extra'+i+'@family.example',fullName:'Synthetic Member '+i,accountType:'family_member',password:'SyntheticStrong2026!'}).expect(201)));
  await Promise.all(extras.map((_,i)=>request(app).post('/api/cybershield/customer/family/invite').set('Authorization','Bearer '+famAdmin.body.token).send({memberEmail:'extra'+i+'@family.example'}).expect(200)));
  const accepts=await Promise.all(extras.map(r=>request(app).post('/api/cybershield/customer/family/accept').set('Authorization','Bearer '+r.body.token).send({consent:true})));
  expect(accepts.filter(r=>r.status===200)).toHaveLength(3);
  expect(accepts.filter(r=>r.status===409)).toHaveLength(2);
  const finalDash=await request(app).get('/api/cybershield/customer/dashboard').set('Authorization','Bearer '+famAdmin.body.token).expect(200);
  expect(finalDash.body.familyMembersCount).toBe(4);
  await request(app).post('/api/cybershield/customer/checks/scam').set('Authorization','Bearer '+adminToken).send({text:'synthetic'}).expect(401);
  await request(app).post('/api/cybershield/customer/checks/scam').set('Authorization','Bearer '+famMember.body.token).send({text:'synthetic'}).expect(200);
  await CyberCustomerAccount.updateOne({email:'head@family.example'},{$set:{annualExpiresAt:new Date(Date.now()-1000)}});
  await request(app).post('/api/cybershield/customer/checks/scam').set('Authorization','Bearer '+famMember.body.token).send({text:'synthetic'}).expect(403);
  const expired=await request(app).get('/api/cybershield/customer/dashboard').set('Authorization','Bearer '+famMember.body.token).expect(200);
  expect(expired.body.subscriptionStatus).toBe('inactive');
});

it('publishes monthly choices, allows only Super Admin to configure prices and leaves unconfigured plans unavailable',async()=>{
  const cat=await request(app).get('/api/cybershield/public/catalog').expect(200);
  expect(cat.body.plans.find((p:any)=>p.code==='personal_monthly')).toMatchObject({pricePaise:19900,configured:true,months:1});
  expect(cat.body.plans.find((p:any)=>p.code==='family_monthly')).toMatchObject({pricePaise:null,configured:false,months:1});
  await request(app).put('/api/cybershield/admin/customer-pricing').send({personal_monthly:19900,family_monthly:50000,shop_msme_monthly:null,business_monthly:null}).expect(401);
  await request(app).put('/api/cybershield/admin/customer-pricing').set('Authorization','Bearer '+adminToken).send({personal_monthly:0,family_monthly:null,shop_msme_monthly:null,business_monthly:null}).expect(400);
  await request(app).put('/api/cybershield/admin/customer-pricing').set('Authorization','Bearer '+adminToken).send({personal_monthly:19900,family_monthly:50000,shop_msme_monthly:null,business_monthly:null}).expect(200);
  const revised=await request(app).get('/api/cybershield/public/catalog').expect(200);
  expect(revised.body.plans.find((p:any)=>p.code==='family_monthly')).toMatchObject({pricePaise:50000,configured:true,months:1});
  expect(revised.body.plans.find((p:any)=>p.code==='family_annual')).toMatchObject({pricePaise:249900,months:12});
});