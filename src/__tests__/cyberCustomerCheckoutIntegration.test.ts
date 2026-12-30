import { describe,it,expect,vi,beforeAll,afterAll } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { CyberCustomerAccount, hashCustomerPassword, signCustomerToken } from '../services/cyberCustomer.js';
import { CyberCustomerPayment,createCyberOrder,settleCyberCapture,verifyCyberOrder,handleCyberPaymentWebhook } from '../services/cyberCustomerBilling.js';
import { BillingService } from '../services/billingService.js';
import { RazorpayService } from '../services/razorpayService.js';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import customerRoutes from '../routes/cyberCustomer.routes.js';
const app=express().use(express.json()).use('/api/cybershield',customerRoutes);
import { createCyberDevicePairing, activateCyberDevice, heartbeatCyberDevice, revokeCyberDevice, publicCyberDevice } from '../services/cyberCustomerDevices.js';
let repl:MongoMemoryReplSet;
beforeAll(async()=>{
  repl=await MongoMemoryReplSet.create({replSet:{count:1}});
  await mongoose.connect(repl.getUri(),{dbName:'cyber_checkout_isolated_test'});
  await CyberCustomerAccount.init();await CyberCustomerPayment.init();
  vi.stubEnv('APP_ENV','test');vi.stubEnv('JWT_SECRET','synthetic-isolated-customer-device-test-secret-123456');vi.stubEnv('CYBER_THAD_CHECKOUT_MODE','test');vi.stubEnv('RAZORPAY_KEY_ID','rzp_test_example_only');vi.stubEnv('RAZORPAY_KEY_SECRET','test-only-secret');vi.stubEnv('RAZORPAY_WEBHOOK_SECRET','test-only-webhook-secret');
  vi.spyOn(BillingService,'getPricingSettings').mockResolvedValue({gstRatePercent:18,launchControls:{pauseNewPayments:false}} as any);
  vi.spyOn(RazorpayService,'isLiveGatewayConfigured').mockReturnValue(true);
  vi.spyOn(RazorpayService,'createGatewayOrder').mockImplementation(async input=>({id:'order_'+randomUUID(),amount:input.amountPaise,currency:'INR',receipt:input.receipt,status:'created',mode:'razorpay_test_mode'}));
},60000);
afterAll(async()=>{vi.restoreAllMocks();vi.unstubAllEnvs();await mongoose.disconnect();await repl?.stop();},60000);
describe('isolated database: Cyber THaD purchase',()=>{
  it('registers no paid access, quotes server pricing, rejects tampered capture, activates once, and handles full refund',async()=>{
    const a=await CyberCustomerAccount.create({email:'qa-cyber@example.test',fullName:'Synthetic Tester',accountType:'individual',passwordHash:hashCustomerPassword('test-password-123')});
    const b=await CyberCustomerAccount.create({email:'qa-other@example.test',fullName:'Other Synthetic Tester',accountType:'individual',passwordHash:hashCustomerPassword('test-password-456')});
    expect(a.subscriptionStatus).toBe('inactive');
    const key=randomUUID();const order=await createCyberOrder(String(a._id),'personal_annual',key,'v1.0-2026-12-15');
    expect(order.amount).toBe(117882);
    expect((await createCyberOrder(String(a._id),'personal_annual',key,'v1.0-2026-12-15')).id).toBe(order.id);
    expect((await CyberCustomerAccount.findById(a._id))?.subscriptionStatus).toBe('inactive');
    const payment={id:'pay_synthetic',order_id:order.id,status:'captured',currency:'INR',amount:order.amount};
    await expect(settleCyberCapture(order.id,{...payment,amount:100})).rejects.toThrow();
    await expect(verifyCyberOrder(String(b._id),order.id,'pay_synthetic','0'.repeat(64))).rejects.toThrow('not found');
    const result=await settleCyberCapture(order.id,payment);expect(result?.status).toBe('paid');
    const first=await CyberCustomerAccount.findById(a._id);expect(first?.subscriptionStatus).toBe('active');expect(first?.deviceLimit).toBe(2);
    await settleCyberCapture(order.id,payment);
    expect((await CyberCustomerAccount.findById(a._id))?.annualExpiresAt?.getTime()).toBe(first?.annualExpiresAt?.getTime());
    const attempts=await Promise.allSettled([
      createCyberDevicePairing(String(a._id),{label:'QA phone',kind:'mobile'}),
      createCyberDevicePairing(String(a._id),{label:'QA computer',kind:'computer'}),
      createCyberDevicePairing(String(a._id),{label:'Third device',kind:'computer'}),
    ]);
    const accepted=attempts.filter((r):r is PromiseFulfilledResult<Awaited<ReturnType<typeof createCyberDevicePairing>>>=>r.status==='fulfilled');
    expect(accepted).toHaveLength(2);
    const pairs=accepted.map(x=>x.value);
    const fresh=await CyberCustomerAccount.findById(a._id);
    const chosen=fresh!.devices.find(d=>d.id===pairs[0].deviceId)!;
    const platform=chosen.kind==='mobile'?'android':'windows';
    const otherPlatform=platform==='android'?'windows':'android';
    await expect(activateCyberDevice(pairs[0].pairingCode,otherPlatform)).rejects.toThrow();
    const activation=await activateCyberDevice(pairs[0].pairingCode,platform);
    expect(activation.deviceId).toBe(chosen.id);
    expect(activation.status).toBe('connected');
    expect(activation.deviceCredential).toHaveLength(43);
    await expect(activateCyberDevice(pairs[0].pairingCode,platform)).rejects.toThrow();
    await expect(heartbeatCyberDevice(activation.deviceId,'tampered')).rejects.toThrow();
    expect((await heartbeatCyberDevice(activation.deviceId,activation.deviceCredential)).status).toBe('connected');
    const saved=await CyberCustomerAccount.findById(a._id);
    const view=publicCyberDevice(saved!.devices.find(d=>d.id===activation.deviceId));
    expect(view.status).toBe('connected');
    expect(view).not.toHaveProperty('credentialHash');
    expect(view).not.toHaveProperty('pairingHash');
    await expect(revokeCyberDevice(String(b._id),activation.deviceId)).rejects.toThrow();
    await revokeCyberDevice(String(a._id),pairs[1].deviceId);
    const reused=await createCyberDevicePairing(String(a._id),{label:'Replacement device',kind:'computer'});
    expect(reused.status).toBe('pairing_pending');
    const ownerAuth='Bearer '+signCustomerToken(String(a._id),'individual');
    const apiActivation=await request(app).post('/api/cybershield/customer/device-activation')
      .send({pairingCode:reused.pairingCode,platform:'windows',consent:true}).expect(201);
    expect(apiActivation.body.deviceId).toBe(reused.deviceId);
    const deviceHeader='Bearer '+apiActivation.body.deviceCredential;
    await request(app).post('/api/cybershield/customer/devices/'+reused.deviceId+'/heartbeat').set('Authorization',deviceHeader).send({}).expect(200);
    await request(app).post('/api/cybershield/customer/devices/'+reused.deviceId+'/heartbeat').set('Authorization',ownerAuth).send({}).expect(401);
    const dash=await request(app).get('/api/cybershield/customer/dashboard').set('Authorization',ownerAuth).expect(200);
    expect(dash.body.devices.find((d:any)=>d.id===reused.deviceId)).toMatchObject({id:reused.deviceId,status:'connected',platform:'windows'});
    expect(JSON.stringify(dash.body)).not.toContain('credentialHash');
    expect(JSON.stringify(dash.body)).not.toContain(apiActivation.body.deviceCredential);
    await request(app).delete('/api/cybershield/customer/devices/'+reused.deviceId).set('Authorization',ownerAuth).expect(200);
    await request(app).post('/api/cybershield/customer/devices/'+reused.deviceId+'/heartbeat').set('Authorization',deviceHeader).send({}).expect(401);
    await handleCyberPaymentWebhook('refund.processed',undefined,{}, {id:'refund_synthetic',payment_id:payment.id,currency:'INR',amount:order.amount});
    expect((await CyberCustomerAccount.findById(a._id))?.subscriptionStatus).toBe('inactive');
    expect((await CyberCustomerAccount.findById(b._id))?.subscriptionStatus).toBe('inactive');
    await expect(heartbeatCyberDevice(activation.deviceId,activation.deviceCredential)).rejects.toThrow();
  },30000);
});
