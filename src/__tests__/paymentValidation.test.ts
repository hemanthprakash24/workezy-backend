import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import crypto from 'crypto';
import mongoose from 'mongoose';
import app from '../index.js';
import { generateToken } from '../utils/jwt.js';
import { Payment } from '../models/Payment.js';
import { Agency } from '../models/Agency.js';
import { Candidate } from '../models/Candidate.js';
import { AuditLog } from '../models/AuditLog.js';
import { BillingService } from '../services/billingService.js';
import { ROLES } from '../config/constants.js';

describe('Payment & Razorpay Webhook Idempotency Validation Suite', () => {
  const agencyId = new mongoose.Types.ObjectId().toString();
  const userId = new mongoose.Types.ObjectId().toString();

  const recruiterToken = generateToken({
    userId,
    email: 'finance@agency.com',
    role: ROLES.AGENCY_ADMIN,
    agencyId,
  });

  const superAdminToken = generateToken({
    userId: new mongoose.Types.ObjectId().toString(),
    email: 'admin@workessy.com',
    role: ROLES.SUPER_ADMIN,
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  // 1. Order Creation & GST Computation
  describe('Razorpay Order Creation & GST Calculation', () => {
    it('creates an order with exact 18% GST calculation and stores preliminary payment record', async () => {
      vi.spyOn(BillingService, 'getPricingSettings').mockResolvedValue({
        requirementSlotPriceRupees: 2500,
        gstRatePercent: 18,
      } as any);

      vi.spyOn(Payment, 'create').mockResolvedValue({
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_test_123',
        amountRupees: 2500,
        gstAmountRupees: 450,
        totalAmountRupees: 2950,
        status: 'created',
      } as any);

      const response = await request(app)
        .post('/api/payments/create-order')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          itemType: 'requirement_slots',
          quantity: 1,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.order.bill.basePriceRupees).toBe(2500);
      expect(response.body.order.bill.gstRatePercent).toBe(18);
      expect(response.body.order.bill.gstAmountRupees).toBe(450);
      expect(response.body.order.bill.totalAmountRupees).toBe(2950);
      expect(response.body.order.amount).toBe(295000); // 2950 INR = 295000 paise
    });
  });

  // 2. Successful Payment Verification & Fulfillment
  describe('Payment Verification & Signature Validation', () => {
    const signCheckout = (orderId: string, paymentId: string) => {
      const secret = process.env.RAZORPAY_KEY_SECRET || 'workessy_test_secret';
      return crypto
        .createHmac('sha256', secret)
        .update(`${orderId}|${paymentId}`)
        .digest('hex');
    };

    it('rejects missing signature even on already-paid orders (400 Bad Request, prevents order-state probing)', async () => {
      const orderId = 'order_already_paid_123';
      const paymentId = 'pay_already_paid_456';

      const findOneSpy = vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId,
        status: 'paid',
        fulfillmentStatus: 'fulfilled',
        invoiceNumber: 'INV-PAID-001',
      } as any);

      const purchaseSpy = vi.spyOn(BillingService, 'purchaseRequirementSlots');

      const response = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          orderId,
          paymentId,
          itemType: 'requirement_slots',
          quantity: 1,
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toBe('Order ID, Payment ID, and signature are required.');
      expect(findOneSpy).not.toHaveBeenCalled();
      expect(purchaseSpy).not.toHaveBeenCalled();
    });

    it('rejects payment verification when signature is forged or invalid (400 Bad Request)', async () => {
      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId: 'order_unpaid_123',
        status: 'created',
      } as any);

      const response = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          orderId: 'order_unpaid_123',
          paymentId: 'pay_unverified_456',
          signature: 'forged_fake_signature_abc',
          itemType: 'requirement_slots',
        });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Invalid Razorpay payment signature');
    });

    it('enforces idempotency on valid signature for an already-paid order without repeating fulfillment', async () => {
      const orderId = 'order_already_paid_123';
      const paymentId = 'pay_already_paid_456';
      const validSignature = signCheckout(orderId, paymentId);

      vi.spyOn(Payment, 'findOne').mockResolvedValue({
        orderId,
        status: 'paid',
        fulfillmentStatus: 'fulfilled',
        invoiceNumber: 'INV-PAID-001',
      } as any);

      const purchaseSpy = vi.spyOn(BillingService, 'purchaseRequirementSlots');

      const response = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          orderId,
          paymentId,
          signature: validSignature,
          itemType: 'requirement_slots',
          quantity: 1,
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(response.body.alreadyFulfilled).toBe(true);
      expect(response.body.message).toContain('already verified and fulfilled');
      expect(purchaseSpy).not.toHaveBeenCalled();
    });

    it('verifies valid HMAC-SHA256 signature on unfulfilled order once and returns alreadyFulfilled on replay', async () => {
      const orderId = 'order_valid_123';
      const paymentId = 'pay_razorpay_456';
      const validSignature = signCheckout(orderId, paymentId);

      const mockPaymentRecord = {
        orderId,
        status: 'created',
        fulfillmentStatus: 'pending',
        invoiceNumber: 'INV-2026-001',
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(mockPaymentRecord as any);

      const purchaseSpy = vi
        .spyOn(BillingService, 'purchaseRequirementSlots')
        .mockResolvedValue({
          success: true,
          purchasedQuantity: 1,
          totalSlots: 3,
          availableSlots: 2,
        } as any);

      vi.spyOn(Payment, 'findOneAndUpdate').mockResolvedValue(mockPaymentRecord as any);

      const firstResponse = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          orderId,
          paymentId,
          signature: validSignature,
          itemType: 'requirement_slots',
          quantity: 1,
        });

      expect(firstResponse.status).toBe(200);
      expect(firstResponse.body.success).toBe(true);
      expect(firstResponse.body.fulfillment.purchasedQuantity).toBe(1);
      expect(purchaseSpy).toHaveBeenCalledTimes(1);

      const replayResponse = await request(app)
        .post('/api/payments/verify')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          orderId,
          paymentId,
          signature: validSignature,
          itemType: 'requirement_slots',
          quantity: 1,
        });

      expect(replayResponse.status).toBe(200);
      expect(replayResponse.body.success).toBe(true);
      expect(replayResponse.body.alreadyFulfilled).toBe(true);
      expect(purchaseSpy).toHaveBeenCalledTimes(1);
    });
  });

  // 3. Webhook Signature & Idempotent Delivery
  describe('Razorpay Webhook Handling & Idempotency', () => {
    it('rejects tampered or forged webhook signatures', async () => {
      process.env.STRICT_WEBHOOK_CHECK = 'true';
      const response = await request(app)
        .post('/api/payments/webhook')
        .set('x-razorpay-signature', 'invalid_forged_signature_123')
        .send({ event: 'order.paid', payload: {} });

      expect(response.status).toBe(400);
      expect(response.body.success).toBe(false);
      expect(response.body.message).toContain('Invalid webhook signature');
      delete process.env.STRICT_WEBHOOK_CHECK;
    });

    it('processes order.paid webhook and fulfills wallet top-up if not already paid', async () => {
      const mockPaymentRecord = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_webhook_topup',
        agencyId: new mongoose.Types.ObjectId(agencyId),
        userId: new mongoose.Types.ObjectId(userId),
        itemType: 'wallet_topup',
        amountRupees: 5000,
        status: 'created',
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(mockPaymentRecord as any);
      const creditSpy = vi.spyOn(BillingService, 'creditWallet').mockResolvedValue({
        newBalance: 7500,
      } as any);

      const response = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'order.paid',
          orderId: 'order_webhook_topup',
          paymentId: 'pay_hook_999',
        });

      expect(response.status).toBe(200);
      expect(creditSpy).toHaveBeenCalledWith(
        agencyId,
        5000,
        'razorpay_webhook',
        expect.stringContaining('pay_hook_999')
      );
      expect(mockPaymentRecord.status).toBe('paid');
    });

    it('ignores duplicate webhook delivery gracefully without re-crediting wallet', async () => {
      const mockPaymentRecord = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_duplicate_webhook',
        agencyId: new mongoose.Types.ObjectId(agencyId),
        itemType: 'wallet_topup',
        amountRupees: 5000,
        status: 'paid', // Already paid from previous webhook!
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(mockPaymentRecord as any);
      const creditSpy = vi.spyOn(BillingService, 'creditWallet');

      const response = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'order.paid',
          orderId: 'order_duplicate_webhook',
          paymentId: 'pay_hook_duplicate',
        });

      expect(response.status).toBe(200);
      expect(response.body.message).toContain('already processed (idempotent)');
      expect(creditSpy).not.toHaveBeenCalled();
    });

    it('updates payment status to failed on payment.failed webhook', async () => {
      const mockPaymentRecord = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_failed_123',
        status: 'created',
        metadata: {},
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(mockPaymentRecord as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const response = await request(app)
        .post('/api/payments/webhook')
        .send({
          event: 'payment.failed',
          orderId: 'order_failed_123',
          payload: {
            payment: {
              entity: {
                error_description: 'Card declined by issuing bank',
              },
            },
          },
        });

      expect(response.status).toBe(200);
      expect(mockPaymentRecord.status).toBe('failed');
      expect(mockPaymentRecord.metadata.failureReason).toBe('Card declined by issuing bank');
    });
  });

  // 4. Refunds & Reconciliation
  describe('Refunds & Payment Reconciliation', () => {
    it('allows Super Admin to process refund and mark payment record as refunded', async () => {
      const mockPaymentRecord = {
        _id: new mongoose.Types.ObjectId(),
        orderId: 'order_refund_target',
        totalAmountRupees: 2950,
        status: 'paid',
        save: vi.fn().mockResolvedValue(true),
      };

      vi.spyOn(Payment, 'findOne').mockResolvedValue(mockPaymentRecord as any);
      vi.spyOn(AuditLog, 'create').mockResolvedValue({} as any);

      const response = await request(app)
        .post('/api/payments/refund')
        .set('Authorization', `Bearer ${superAdminToken}`)
        .send({
          orderId: 'order_refund_target',
          reason: 'Client requested cancellation within refund window',
        });

      expect(response.status).toBe(200);
      expect(response.body.success).toBe(true);
      expect(mockPaymentRecord.status).toBe('refunded');
    });

    it('blocks unauthorized recruiter from executing refunds', async () => {
      const response = await request(app)
        .post('/api/payments/refund')
        .set('Authorization', `Bearer ${recruiterToken}`)
        .send({
          orderId: 'order_refund_target',
        });

      expect(response.status).toBe(403);
      expect(response.body.success).toBe(false);
    });
  });
});
