import { describe,it,expect } from 'vitest';
import { cyberCheckoutMode, getCyberPurchasePlan, assertCyberCapture, addCalendarMonths, isCyberCustomerActive } from '../services/cyberCustomerBilling.js';

describe('Cyber THaD standalone paid checkout safety',()=>{
  it('refuses demo, incomplete and cross-environment gateway configuration',()=>{
    expect(cyberCheckoutMode({})).toBe('disabled');
    expect(cyberCheckoutMode({CYBER_THAD_CHECKOUT_MODE:'live',NODE_ENV:'production',RAZORPAY_KEY_ID:'rzp_test_demo',RAZORPAY_KEY_SECRET:'fake',RAZORPAY_WEBHOOK_SECRET:'fake'})).toBe('disabled');
    expect(cyberCheckoutMode({CYBER_THAD_CHECKOUT_MODE:'live',NODE_ENV:'production',RAZORPAY_KEY_ID:'rzp_live_example',RAZORPAY_KEY_SECRET:'fake'})).toBe('disabled');
    expect(cyberCheckoutMode({CYBER_THAD_CHECKOUT_MODE:'test',NODE_ENV:'production',RAZORPAY_KEY_ID:'rzp_test_example',RAZORPAY_KEY_SECRET:'fake',RAZORPAY_WEBHOOK_SECRET:'fake'})).toBe('disabled');
    expect(cyberCheckoutMode({CYBER_THAD_CHECKOUT_MODE:'test',NODE_ENV:'staging',RAZORPAY_KEY_ID:'rzp_test_example',RAZORPAY_KEY_SECRET:'fake',RAZORPAY_WEBHOOK_SECRET:'fake'})).toBe('test');
    expect(cyberCheckoutMode({CYBER_THAD_CHECKOUT_MODE:'live',NODE_ENV:'production',RAZORPAY_KEY_ID:'rzp_live_example',RAZORPAY_KEY_SECRET:'fake',RAZORPAY_WEBHOOK_SECRET:'fake'})).toBe('live');
  });
  it('resolves product price from the server catalog and rejects wrong account types or forged SKUs',()=>{
    expect(getCyberPurchasePlan('individual','personal_annual').pricePaise).toBe(99900);
    expect(getCyberPurchasePlan('individual','personal_monthly')).toMatchObject({pricePaise:19900,months:1,devices:2});
    expect(()=>getCyberPurchasePlan('family_admin','family_monthly')).toThrow('Monthly price is not configured');
    expect(()=>getCyberPurchasePlan('individual','family_monthly')).toThrow();
    expect(()=>getCyberPurchasePlan('individual','business_annual')).toThrow();
    expect(()=>getCyberPurchasePlan('family_member','family_annual')).toThrow();
    expect(()=>getCyberPurchasePlan('individual','fake_annual')).toThrow();
  });
  it('requires an exact captured, INR, order-specific and amount-matching payment',()=>{
    const order={orderId:'order_demo',totalPaise:117882};
    const entity={id:'pay_demo',order_id:'order_demo',status:'captured',currency:'INR',amount:117882};
    expect(()=>assertCyberCapture(order,entity)).not.toThrow();
    for(const bad of [{amount:1},{currency:'USD'},{status:'authorized'},{order_id:'order_other'},{id:null}])expect(()=>assertCyberCapture(order,{...entity,...bad})).toThrow();
  });
  it('extends a calendar-year term and correctly detects subscription expiry',()=>{
    expect(addCalendarMonths(new Date('2028-02-29T12:00:00Z'),12).toISOString()).toBe('2029-02-28T12:00:00.000Z');
    expect(isCyberCustomerActive({subscriptionStatus:'active',annualExpiresAt:'2027-12-30'},new Date('2026-12-30'))).toBe(true);
    expect(isCyberCustomerActive({subscriptionStatus:'active',annualExpiresAt:'2026-12-29'},new Date('2026-12-30'))).toBe(false);
    expect(isCyberCustomerActive({subscriptionStatus:'inactive',annualExpiresAt:'2028-12-30'},new Date('2026-12-30'))).toBe(false);
  });
});