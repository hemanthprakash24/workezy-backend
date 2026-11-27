import { describe, it, expect, vi } from 'vitest';
import { BillingService } from '../services/billingService.js';
import crypto from 'crypto';

describe('Commercial Billing & Financial Rules', () => {
  it('calculates 18% GST correctly for slot purchases', () => {
    const slotPrice = 2500;
    const bill = BillingService.calculateGST(slotPrice, 18);

    expect(bill.basePriceRupees).toBe(2500);
    expect(bill.gstRatePercent).toBe(18);
    expect(bill.gstAmountRupees).toBe(450);
    expect(bill.totalAmountRupees).toBe(2950);
  });

  it('calculates GST correctly for Profile Packages (₹999 and ₹1260)', () => {
    const pkg30Bill = BillingService.calculateGST(999, 18);
    expect(pkg30Bill.basePriceRupees).toBe(999);
    expect(pkg30Bill.gstAmountRupees).toBe(179.82);
    expect(pkg30Bill.totalAmountRupees).toBe(1178.82);

    const pkg50Bill = BillingService.calculateGST(1260, 18);
    expect(pkg50Bill.basePriceRupees).toBe(1260);
    expect(pkg50Bill.gstAmountRupees).toBe(226.8);
    expect(pkg50Bill.totalAmountRupees).toBe(1486.8);
  });

  it('calculates Candidate Job Assist pricing (₹200 for 6 months)', () => {
    const jobAssistBill = BillingService.calculateGST(200, 18);
    expect(jobAssistBill.basePriceRupees).toBe(200);
    expect(jobAssistBill.gstAmountRupees).toBe(36);
    expect(jobAssistBill.totalAmountRupees).toBe(236);
  });

  it('verifies valid Razorpay HMAC SHA256 payment signature', () => {
    const orderId = 'order_987654321';
    const paymentId = 'pay_123456789';
    const secret = 'test_razorpay_secret_key';

    const validSignature = crypto
      .createHmac('sha256', secret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const isValid = BillingService.verifyRazorpaySignature(orderId, paymentId, validSignature, secret);
    expect(isValid).toBe(true);

    const isInvalid = BillingService.verifyRazorpaySignature(orderId, paymentId, 'tampered_signature', secret);
    expect(isInvalid).toBe(false);
  });

  it('enforces that candidates who applied through Job Assist are never double-charged during recruiter reveal', async () => {
    const { ProfilePackage } = await import('../models/ProfilePackage.js');
    const { ProfileReveal } = await import('../models/ProfileReveal.js');
    const { JobApplication } = await import('../models/JobApplication.js');
    const { CandidateMatch } = await import('../models/CandidateMatch.js');

    const mockPackage: any = {
      _id: 'pkg_active_1',
      profileAllowance: 30,
      profilesRevealedCount: 5,
      save: vi.fn(),
    };

    ProfilePackage.findOne = vi.fn().mockResolvedValue(mockPackage);
    ProfileReveal.find = vi.fn().mockReturnValue({ lean: () => Promise.resolve([]) });

    const testCandId = '507f1f77bcf86cd799439013';
    const testReqId = '507f1f77bcf86cd799439012';

    // Mock candidate has already applied to this opening via Job Assist!
    JobApplication.find = vi.fn().mockReturnValue({
      lean: () => Promise.resolve([{ requirementId: testReqId, candidateId: testCandId, source: 'job_assist_auto' }]),
    });
    CandidateMatch.updateOne = vi.fn().mockResolvedValue({ acknowledged: true });

    const result = await BillingService.revealCandidateProfiles(
      '507f1f77bcf86cd799439011',
      testReqId,
      [testCandId],
      '507f1f77bcf86cd799439014'
    );

    // Verify 0 newly revealed from quota and 0 quota deducted
    expect(result.newlyRevealedCount).toBe(0);
    expect(result.jobAssistFreeCount).toBe(1);
    expect(result.remainingPackageAllowance).toBe(25);
    expect(mockPackage.save).not.toHaveBeenCalled(); // No quota deducted!
  });
});
