import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { signCustomerToken, CyberCustomerAccount } from '../services/cyberCustomer.js';
import { CyberAuditLog, CyberTerm } from '../services/cyberLicensing.js';
import { Subscription } from '../models/Subscription.js';
import { Agency } from '../models/Agency.js';
import { AiCsoWorkspace } from '../services/aiChiefSales.js';
import {
  PackageValidationError,
  WorkezzyPackage,
  WorkezzyPackageSubscription,
  cancelPackageSubscription,
  computePackagePricing,
} from '../services/workezzyPackages.js';

let mongoServer: MongoMemoryServer;

describe('Dynamic Workezzy Package Engine & Multi-Division Entitlements', () => {
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  },60000);

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
  },60000);

  beforeEach(async () => {
    await Promise.all([
      WorkezzyPackage.deleteMany({}),
      WorkezzyPackageSubscription.deleteMany({}),
      CyberAuditLog.deleteMany({}),
      Subscription.deleteMany({}),
      CyberTerm.deleteMany({}),
    ]);
  });

  const superAdminToken = () =>
    generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'super@workezzy.test',
      role: 'super_admin',
    });

  const agencyAdminToken = (agencyId = new mongoose.Types.ObjectId().toString()) =>
    generateToken({
      userId: new mongoose.Types.ObjectId().toString(),
      email: 'owner@agency.test',
      role: 'agency_admin',
      agencyId,
    });

  describe('Server-side pricing & validation (computePackagePricing)', () => {
    it('computes regular total, discount, GST, and proportional revenueAllocation without double-counting', () => {
      const items = [
        { division: 'cybershield' as const, serviceCode: 'cs_business', label: 'CyberShield Business', quantity: 2, regularPricePaise: 500000 },
        { division: 'cybershield' as const, serviceCode: 'cs_endpoint', label: 'Endpoint Add-on', quantity: 1, regularPricePaise: 200000 },
        { division: 'ai_chiefs' as const, serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 800000 },
      ];
      // Total regular: (500000*2 + 200000) + 800000 = 1,200,000 + 800,000 = 2,000,000 paise
      // Discounted selling price: 1,500,000 paise (25% off)
      const pricing = computePackagePricing(items, 1500000, 18);

      expect(pricing.totalRegularPricePaise).toBe(2000000);
      expect(pricing.discountedSellingPricePaise).toBe(1500000);
      expect(pricing.discountAmountPaise).toBe(500000);
      expect(pricing.discountPct).toBe(25);
      expect(pricing.taxPaise).toBe(270000);
      expect(pricing.totalPayablePaise).toBe(1770000);

      // CyberShield: 1,200,000 / 2,000,000 = 60% of 1,500,000 = 900,000
      // AI Chiefs: 800,000 / 2,000,000 = 40% of 1,500,000 = 600,000
      expect(pricing.revenueAllocation).toHaveLength(2);
      const csAlloc = pricing.revenueAllocation.find((a) => a.division === 'cybershield');
      const aiAlloc = pricing.revenueAllocation.find((a) => a.division === 'ai_chiefs');
      expect(csAlloc?.amountPaise).toBe(900000);
      expect(aiAlloc?.amountPaise).toBe(600000);
      expect(pricing.revenueAllocation.reduce((s, a) => s + a.amountPaise, 0)).toBe(1500000);
    });

    it('distributes rounding remainder so revenueAllocation always sums exactly to discountedSellingPricePaise', () => {
      const items = [
        { division: 'cybershield' as const, serviceCode: 'cs_1', label: 'CS', quantity: 1, regularPricePaise: 1000 },
        { division: 'ai_chiefs' as const, serviceCode: 'ai_1', label: 'AI', quantity: 1, regularPricePaise: 1000 },
        { division: 'hiresmart' as const, serviceCode: 'hs_1', label: 'HS', quantity: 1, regularPricePaise: 1000 },
      ];
      const pricing = computePackagePricing(items, 1000, 18);
      const sum = pricing.revenueAllocation.reduce((s, a) => s + a.amountPaise, 0);
      expect(sum).toBe(1000);
    });

    it('rejects negative prices, negative discounts, and free CyberShield packages', () => {
      const cyberItems = [
        { division: 'cybershield' as const, serviceCode: 'cs_1', label: 'CyberShield', quantity: 1, regularPricePaise: 100000 },
      ];
      expect(() => computePackagePricing(cyberItems, -100, 18)).toThrow(PackageValidationError);
      expect(() => computePackagePricing(cyberItems, 150000, 18)).toThrow(PackageValidationError);
      expect(() => computePackagePricing(cyberItems, 0, 18)).toThrow(PackageValidationError);

      // Non-CyberShield free package is allowed
      const nonCyberItems = [
        { division: 'hiresmart' as const, serviceCode: 'hs_promo', label: 'HireSmart Trial', quantity: 1, regularPricePaise: 50000 },
      ];
      const freeNonCyber = computePackagePricing(nonCyberItems, 0, 18);
      expect(freeNonCyber.discountedSellingPricePaise).toBe(0);
      expect(freeNonCyber.taxPaise).toBe(0);
    });
  });

  describe('Admin lifecycle, RBAC & Audit Logging', () => {
    it('restricts admin endpoints to super_admin and writes CyberAuditLog', async () => {
      const payload = {
        packageName: 'Cyber + AI CEO Bundle',
        shortDescription: 'Security + Executive AI',
        items: [
          { division: 'cybershield', serviceCode: 'cs-personal', label: 'CyberShield Pro', quantity: 1, regularPricePaise: 100000 },
          { division: 'ai_chiefs', serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 100000 },
        ],
        billingPeriod: 'annual',
        discountedSellingPricePaise: 150000,
        commercialApproved: true,
      };

      // Non-super_admin rejected
      const forbidden = await request(app)
        .post('/api/packages/admin')
        .set('Authorization', `Bearer ${agencyAdminToken()}`)
        .send(payload);
      expect(forbidden.status).toBe(403);

      const token = superAdminToken();
      const created = await request(app)
        .post('/api/packages/admin')
        .set('Authorization', `Bearer ${token}`)
        .send(payload);
      expect(created.status).toBe(201);
      expect(created.body.package.status).toBe('draft');
      expect(created.body.package.totalRegularPricePaise).toBe(200000);
      expect(created.body.package.discountAmountPaise).toBe(50000);

      const pkgId = created.body.package._id;

      const updated = await request(app)
        .put(`/api/packages/admin/${pkgId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ discountedSellingPricePaise: 160000 });
      expect(updated.status).toBe(200);
      expect(updated.body.package.version).toBe(2);
      expect(updated.body.package.discountAmountPaise).toBe(40000);

      const published = await request(app)
        .post(`/api/packages/admin/${pkgId}/publish`)
        .set('Authorization', `Bearer ${token}`)
        .send();
      expect(published.status).toBe(200);
      expect(published.body.package.status).toBe('published');

      const archived = await request(app)
        .post(`/api/packages/admin/${pkgId}/archive`)
        .set('Authorization', `Bearer ${token}`)
        .send();
      expect(archived.status).toBe(200);
      expect(archived.body.package.status).toBe('archived');

      const logs = await CyberAuditLog.find({ targetId: pkgId }).sort({ createdAt: 1 }).lean();
      expect(logs.map((l) => l.action)).toEqual([
        'PACKAGE_CREATED',
        'PACKAGE_UPDATED',
        'PACKAGE_PUBLISHED',
        'PACKAGE_ARCHIVED',
      ]);
    });

    it('rejects creating a free CyberShield package via admin API', async () => {
      const res = await request(app)
        .post('/api/packages/admin')
        .set('Authorization', `Bearer ${superAdminToken()}`)
        .send({
          packageName: 'Free CyberShield',
          items: [
            { division: 'cybershield', serviceCode: 'cs-personal', label: 'CyberShield', quantity: 1, regularPricePaise: 99900 },
          ],
          discountedSellingPricePaise: 0,
        });
      expect(res.status).toBe(400);
    });
  });

  describe('Public catalog & Sandbox activation rejections', () => {
    it('GET /public returns only published, commercially approved, valid-window packages', async () => {
      const now = Date.now();
      await WorkezzyPackage.create([
        {
          packageName: 'Visible Valid Package',
          status: 'published',
          commercialApproved: true,
          items: [{ division: 'ai_chiefs', serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 80000,
          discountAmountPaise: 20000,
          discountPct: 20,
          gstPct: 18,
          renewalPricePaise: 80000,
          effectiveFrom: new Date(now - 60_000),
          expiresAt: new Date(now + 86_400_000),
        },
        {
          packageName: 'Draft Package',
          status: 'draft',
          commercialApproved: true,
          items: [{ division: 'ai_chiefs', serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 80000,
          discountAmountPaise: 20000,
          discountPct: 20,
          gstPct: 18,
          renewalPricePaise: 80000,
        },
        {
          packageName: 'Unapproved Package',
          status: 'published',
          commercialApproved: false,
          items: [{ division: 'ai_chiefs', serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 80000,
          discountAmountPaise: 20000,
          discountPct: 20,
          gstPct: 18,
          renewalPricePaise: 80000,
        },
        {
          packageName: 'Expired Package',
          status: 'published',
          commercialApproved: true,
          items: [{ division: 'ai_chiefs', serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 80000,
          discountAmountPaise: 20000,
          discountPct: 20,
          gstPct: 18,
          renewalPricePaise: 80000,
          expiresAt: new Date(now - 1000),
        },
      ]);

      const res = await request(app).get('/api/packages/public');
      expect(res.status).toBe(200);
      expect(res.body.packages).toHaveLength(1);
      expect(res.body.packages[0].packageName).toBe('Visible Valid Package');
    });

    it('rejects client-submitted prices, unpublished, unapproved, and expired packages on sandbox-activate', async () => {
      const token = agencyAdminToken();
      const now = Date.now();

      const [draftPkg, unapprovedPkg, expiredPkg, validPkg] = await WorkezzyPackage.create([
        {
          packageName: 'Draft',
          status: 'draft',
          commercialApproved: true,
          items: [{ division: 'cybershield', serviceCode: 'cs_1', label: 'CS', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 90000,
          discountAmountPaise: 10000,
          discountPct: 10,
          gstPct: 18,
          renewalPricePaise: 90000,
        },
        {
          packageName: 'Unapproved',
          status: 'published',
          commercialApproved: false,
          items: [{ division: 'cybershield', serviceCode: 'cs_1', label: 'CS', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 90000,
          discountAmountPaise: 10000,
          discountPct: 10,
          gstPct: 18,
          renewalPricePaise: 90000,
        },
        {
          packageName: 'Expired',
          status: 'published',
          commercialApproved: true,
          items: [{ division: 'cybershield', serviceCode: 'cs_1', label: 'CS', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 90000,
          discountAmountPaise: 10000,
          discountPct: 10,
          gstPct: 18,
          renewalPricePaise: 90000,
          expiresAt: new Date(now - 5000),
        },
        {
          packageName: 'Valid',
          status: 'published',
          commercialApproved: true,
          items: [{ division: 'cybershield', serviceCode: 'cs_1', label: 'CS', quantity: 1, regularPricePaise: 100000 }],
          totalRegularPricePaise: 100000,
          discountedSellingPricePaise: 90000,
          discountAmountPaise: 10000,
          discountPct: 10,
          gstPct: 18,
          renewalPricePaise: 90000,
        },
      ]);

      const clientPriceRes = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(validPkg._id), paymentOrderId: 'ord-tamper', amountPaidPaise: 1 });
      expect(clientPriceRes.status).toBe(400);

      const draftRes = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(draftPkg._id), paymentOrderId: 'ord-draft' });
      expect(draftRes.status).toBe(400);

      const unapprovedRes = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(unapprovedPkg._id), paymentOrderId: 'ord-unapproved' });
      expect(unapprovedRes.status).toBe(400);

      const expiredRes = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(expiredPkg._id), paymentOrderId: 'ord-expired' });
      expect(expiredRes.status).toBe(400);
    });
  });

  describe('Atomic multi-division activation, idempotency, dual-JWT & upgrade preservation', () => {
    it('activates CyberShield + AI CEO without activating HireSmart or AI CSO, and is idempotent by paymentOrderId', async () => {
      const agencyId = new mongoose.Types.ObjectId().toString();
      const token = agencyAdminToken(agencyId);

      const pkg = await WorkezzyPackage.create({
        packageName: 'CyberShield + AI CEO',
        status: 'published',
        commercialApproved: true,
        items: [
          { division: 'cybershield', serviceCode: 'cybershield_business', label: 'CyberShield Business', quantity: 1, regularPricePaise: 1000000, limits: { devices: 25 } },
          { division: 'ai_chiefs', serviceCode: 'ac-ceo', label: 'AI CEO', quantity: 1, regularPricePaise: 500000, limits: { seats: 5 } },
        ],
        billingPeriod: 'annual',
        totalRegularPricePaise: 1500000,
        discountedSellingPricePaise: 1200000,
        discountAmountPaise: 300000,
        discountPct: 20,
        gstPct: 18,
        renewalPricePaise: 1200000,
      });

      const act1 = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(pkg._id), paymentOrderId: 'order_idem_001' });

      expect(act1.status).toBe(201);
      expect(act1.body.idempotent).toBe(false);
      expect(act1.body.subscription.amountPaidPaise).toBe(1416000); // 1,200,000 + 18% GST
      expect(act1.body.subscription.taxPaise).toBe(216000);

      // Idempotent replay
      const act2 = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(pkg._id), paymentOrderId: 'order_idem_001' });

      expect(act2.status).toBe(200);
      expect(act2.body.idempotent).toBe(true);
      expect(act2.body.subscription._id).toBe(act1.body.subscription._id);
      expect(await WorkezzyPackageSubscription.countDocuments({ paymentOrderId: 'order_idem_001' })).toBe(1);

      // Verify /my-products returns ONLY CyberShield + AI CEO and does NOT leak HireSmart or AI CSO
      const myProducts = await request(app)
        .get('/api/packages/my-products')
        .set('Authorization', `Bearer ${token}`);

      expect(myProducts.status).toBe(200);
      expect(myProducts.body.activeDivisions.sort()).toEqual(['ai_chiefs', 'cybershield']);
      expect(myProducts.body.activeDivisions).not.toContain('hiresmart');
      const serviceCodes = myProducts.body.entitlements.map((e: any) => e.serviceCode);
      expect(serviceCodes).toEqual(['cybershield_business', 'ac-ceo']);
      expect(serviceCodes).not.toContain('ai_cso');
      expect(serviceCodes).not.toContain('hiresmart');
    });

    it('supports CyberShield Customer JWT on /sandbox-activate and /my-products', async () => {
      const customerId = new mongoose.Types.ObjectId().toString();
      const customerToken = signCustomerToken(customerId, 'individual');

      const pkg = await WorkezzyPackage.create({
        packageName: 'Personal CyberShield',
        status: 'published',
        commercialApproved: true,
        items: [
          { division: 'cybershield', serviceCode: 'personal_annual', label: 'Personal Shield', quantity: 1, regularPricePaise: 99900 },
        ],
        billingPeriod: 'annual',
        totalRegularPricePaise: 99900,
        discountedSellingPricePaise: 99900,
        discountAmountPaise: 0,
        discountPct: 0,
        gstPct: 18,
        renewalPricePaise: 99900,
      });

      const act = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${customerToken}`)
        .send({ packageId: String(pkg._id), paymentOrderId: 'cust_ord_101' });

      expect(act.status).toBe(201);
      expect(act.body.subscription.subscriberKind).toBe('customer');
      expect(act.body.subscription.subscriberId).toBe(customerId);

      const myProducts = await request(app)
        .get('/api/packages/my-products')
        .set('Authorization', `Bearer ${customerToken}`);

      expect(myProducts.status).toBe(200);
      expect(myProducts.body.activeDivisions).toEqual(['cybershield']);
      expect(myProducts.body.entitlements).toHaveLength(1);
    });

    it('preserves unrelated existing individual subscriptions on package upgrade and cancellation', async () => {
      const userId = new mongoose.Types.ObjectId();
      const candidateId = new mongoose.Types.ObjectId();
      const agencyId = new mongoose.Types.ObjectId().toString();
      const token = generateToken({
        userId: userId.toString(),
        email: 'user@workezzy.test',
        role: 'agency_admin',
        agencyId,
      });

      // Pre-existing unrelated individual candidate Subscription & CyberTerm
      const individualSub = await Subscription.create({
        candidateId,
        userId,
        planType: 'job_assist_6m',
        durationMonths: 6,
        pricePaidRupees: 999,
        expiresDate: new Date(Date.now() + 30 * 86_400_000),
        isActive: true,
      });

      const individualCyberTerm = await CyberTerm.create({
        agencyId,
        paymentId: 'pay_existing_indiv',
        orderId: 'ord_existing_indiv',
        plan: { code: 'indiv_shield', name: 'Individual Shield', pricePaise: 99900, employees: 1, devices: 2, months: 12 },
        startsAt: new Date(),
        expiresAt: new Date(Date.now() + 365 * 86_400_000),
      });

      const pkg = await WorkezzyPackage.create({
        packageName: 'HireSmart Growth Pack',
        status: 'published',
        commercialApproved: true,
        items: [
          { division: 'hiresmart', serviceCode: 'hs_pro', label: 'HireSmart Pro', quantity: 1, regularPricePaise: 400000 },
        ],
        billingPeriod: 'monthly',
        totalRegularPricePaise: 400000,
        discountedSellingPricePaise: 300000,
        discountAmountPaise: 100000,
        discountPct: 25,
        gstPct: 18,
        renewalPricePaise: 300000,
      });

      const act1 = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(pkg._id), paymentOrderId: 'ord_pkg_1' });
      expect(act1.status).toBe(201);

      const act2 = await request(app)
        .post('/api/packages/sandbox-activate')
        .set('Authorization', `Bearer ${token}`)
        .send({ packageId: String(pkg._id), paymentOrderId: 'ord_pkg_2', upgradeHandling: 'extend' });
      expect(act2.status).toBe(201);

      // Extended expiry should be > first expiry
      const firstExp = new Date(act1.body.subscription.childEntitlements[0].expiresAt).getTime();
      const secondExp = new Date(act2.body.subscription.childEntitlements[0].expiresAt).getTime();
      expect(secondExp).toBeGreaterThan(firstExp);

      // Cancel first package subscription
      await cancelPackageSubscription(act1.body.subscription._id, agencyId);

      // Unrelated individual subscriptions remain untouched and active
      const freshIndivSub = await Subscription.findById(individualSub._id).lean();
      const freshCyberTerm = await CyberTerm.findById(individualCyberTerm._id).lean();
      expect(freshIndivSub?.isActive).toBe(true);
      expect(freshCyberTerm?.revoked).toBe(false);
    });
  });
  it('validates immutable server SKU and typed entitlement, publishes and quotes without starting checkout',async()=>{
    const token=superAdminToken();
    const item={division:'ai_chiefs',serviceCode:'ac-cso',label:'Tamper label',quantity:1,regularPricePaise:399900,limits:{devices:999,workspaces:999}};
    const payload={packageCode:'verified-cso-test',packageName:'CSO Review',items:[item],billingPeriod:'monthly',discountedSellingPricePaise:350000,commercialApproved:true};
    const bad=await request(app).post('/api/packages/admin').set('Authorization','Bearer '+token).send({...payload,items:[{...item,serviceCode:'unknown'}]});
    expect(bad.status).toBe(400);
    const created=await request(app).post('/api/packages/admin').set('Authorization','Bearer '+token).send(payload);
    expect(created.status).toBe(201);
    expect(created.body.package.items[0].limits).toEqual({workspaces:1});
    expect(created.body.package.items[0].label).toBe('AI Chief Sales Officer');
    const id=String(created.body.package._id);
    const denied=await request(app).get('/api/packages/admin').set('Authorization','Bearer '+agencyAdminToken());
    expect(denied.status).toBe(403);
    const admin=await request(app).get('/api/packages/admin').set('Authorization','Bearer '+token);
    expect(admin.body.packages.some((p:any)=>p._id===id)).toBe(true);
    expect((await request(app).get('/api/packages/public')).body.packages).toHaveLength(0);
    expect((await request(app).put('/api/packages/admin/'+id).set('Authorization','Bearer '+token).send({packageCode:'changed-code'})).status).toBe(400);
    expect((await request(app).post('/api/packages/admin/'+id+'/publish').set('Authorization','Bearer '+token)).status).toBe(200);
    const q=await request(app).get('/api/packages/public/'+id+'/quote');
    expect(q.status).toBe(200);
    expect(q.body.quote.checkoutAvailable).toBe(false);
    expect(q.body.quote.totalPayablePaise).toBe(413000);
    expect((await request(app).post('/api/packages/checkout')).status).toBe(503);
    expect(await WorkezzyPackageSubscription.countDocuments({packageId:id})).toBe(0);
    expect((await request(app).post('/api/packages/admin/'+id+'/archive').set('Authorization','Bearer '+token)).status).toBe(200);
    expect((await request(app).get('/api/packages/public/'+id+'/quote')).status).toBe(404);
  });

  it('uses active product account grants, not generic agency role, for standalone AI Chiefs',async()=>{
    const unique=String(new mongoose.Types.ObjectId());
    const agency=await Agency.create({name:'Synthetic AI Chiefs',officialEmail:unique+'@example.test',phone:'0000000000',city:'Test',productAccountType:'ai_chiefs_only'});
    const token=agencyAdminToken(String(agency._id));
    let status=await request(app).get('/api/packages/my-products').set('Authorization','Bearer '+token);
    expect(status.status).toBe(200);
    expect(status.body.activeProducts).toEqual([]);
    await AiCsoWorkspace.create({agencyId:agency._id,companyName:'Synthetic AI Chiefs',annualRevenueTargetPaise:0,subscriptionStatus:'active',active:true,subscriptionExpiresAt:new Date(Date.now()+86400000)});
    status=await request(app).get('/api/packages/my-products').set('Authorization','Bearer '+token);
    expect(status.status).toBe(200);
    expect(status.body.activeProducts.map((p:any)=>p.productCode)).toEqual(['ai-cso']);
    await AiCsoWorkspace.updateOne({agencyId:agency._id},{$set:{subscriptionExpiresAt:new Date(Date.now()-1000)}});
    status=await request(app).get('/api/packages/my-products').set('Authorization','Bearer '+token);
    expect(status.body.activeProducts).toEqual([]);
    await Agency.findByIdAndUpdate(agency._id,{productAccountType:'hiresmart'});
    status=await request(app).get('/api/packages/my-products').set('Authorization','Bearer '+token);
    expect(status.body.activeProducts.map((p:any)=>p.productCode)).toEqual(['hiresmart']);
  });
  it('only displays a Cyber family member product while their paid sponsor remains active',async()=>{
    const expiresAt=new Date(Date.now()+86400000);
    const familyGroupId=String(new mongoose.Types.ObjectId());
    const sponsor=await CyberCustomerAccount.create({email:'sponsor-access@example.test',fullName:'Synthetic Sponsor',accountType:'family_admin',passwordHash:'test-only',subscriptionStatus:'active',annualExpiresAt:expiresAt,familyGroupId});
    const member=await CyberCustomerAccount.create({email:'member-access@example.test',fullName:'Synthetic Member',accountType:'family_member',passwordHash:'test-only',subscriptionStatus:'active',annualExpiresAt:expiresAt,familyGroupId,invitedByCustomerId:String(sponsor._id)});
    const auth='Bearer '+signCustomerToken(String(member._id),'family_member');
    let r=await request(app).get('/api/packages/my-products').set('Authorization',auth).expect(200);
    expect(r.body.activeProducts.map((p:any)=>p.productCode)).toEqual(['cybershield']);
    await CyberCustomerAccount.updateOne({_id:sponsor._id},{$set:{subscriptionStatus:'inactive'}});
    r=await request(app).get('/api/packages/my-products').set('Authorization',auth).expect(200);
    expect(r.body.activeProducts).toEqual([]);
  });

});
