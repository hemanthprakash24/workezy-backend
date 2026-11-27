import { Router } from 'express';
import crypto from 'crypto';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { BillingService } from '../services/billingService.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { Payment } from '../models/Payment.js';
import { Candidate } from '../models/Candidate.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';
import { v4 as uuidv4 } from 'uuid';

const router = Router();

// 1. Create Razorpay Payment Order with GST calculation
router.post('/create-order', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { itemType, quantity = 1, packageType = 'pkg_30', requirementId, amountRupees } = req.body;
    const pricing = await BillingService.getPricingSettings();

    let baseAmount = 0;
    if (itemType === 'requirement_slots') {
      baseAmount = pricing.requirementSlotPriceRupees * quantity;
    } else if (itemType === 'profile_package') {
      baseAmount = packageType === 'pkg_30' ? pricing.profilePackage30PriceRupees : pricing.profilePackage50PriceRupees;
    } else if (itemType === 'job_assist') {
      baseAmount = pricing.jobAssistPriceRupees;
    } else if (itemType === 'wallet_topup') {
      baseAmount = Number(amountRupees) || 1000;
    } else {
      return res.status(400).json({ success: false, message: 'Invalid itemType specified.' });
    }

    const bill = BillingService.calculateGST(baseAmount, pricing.gstRatePercent);
    const orderId = `order_${Date.now()}_${uuidv4().slice(0, 6)}`;
    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    // Create preliminary payment order record
    const payment = await Payment.create({
      orderId,
      userId: req.user?.userId,
      agencyId: req.user?.agencyId,
      itemType,
      itemId: requirementId,
      amountRupees: bill.basePriceRupees,
      gstAmountRupees: bill.gstAmountRupees,
      totalAmountRupees: bill.totalAmountRupees,
      status: 'created',
      invoiceNumber,
      metadata: { quantity, packageType, requirementId },
    });

    res.json({
      success: true,
      order: {
        id: orderId,
        amount: Math.round(bill.totalAmountRupees * 100), // in paise for Razorpay
        currency: 'INR',
        bill,
        paymentRecordId: payment._id,
        invoiceNumber,
        keyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_workessy_demo',
      },
    });
  } catch (err) {
    next(err);
  }
});

// 2. Verify Razorpay Payment Signature and Fulfill Service
router.post('/verify', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (!req.user?.userId) {
      return res.status(401).json({ success: false, message: 'Authentication required.' });
    }

    const {
      orderId,
      paymentId,
      signature,
      itemType,
      quantity = 1,
      packageType = 'pkg_30',
      requirementId,
      amountRupees,
    } = req.body;

    if (!orderId || !paymentId) {
      return res.status(400).json({ success: false, message: 'Order ID and Payment ID are required.' });
    }

    const existingPayment = await Payment.findOne({ orderId });
    if (!existingPayment) {
      return res.status(404).json({ success: false, message: 'Payment order record not found.' });
    }

    // Idempotency Protection: If already marked paid and fulfilled, return without repeating fulfillment
    if (existingPayment.status === 'paid') {
      return res.json({
        success: true,
        message: 'Payment was already verified and fulfilled.',
        alreadyFulfilled: true,
        invoiceNumber: existingPayment.invoiceNumber,
      });
    }

    // Verify signature when provided or in production
    if (signature) {
      const isValid = BillingService.verifyRazorpaySignature(orderId, paymentId, signature);
      if (!isValid && process.env.NODE_ENV === 'production') {
        return res.status(400).json({ success: false, message: 'Invalid Razorpay payment signature.' });
      }
    }

    let fulfillmentResult: any = {};

    // Execute commercial transaction fulfillment deterministically
    if (itemType === 'requirement_slots') {
      if (!req.user?.agencyId) throw new Error('Agency ID required for slot purchase.');
      fulfillmentResult = await BillingService.purchaseRequirementSlots(
        req.user.agencyId,
        quantity,
        req.user.userId
      );
    } else if (itemType === 'profile_package') {
      if (!req.user?.agencyId || !requirementId) throw new Error('Agency ID and Requirement ID required.');
      fulfillmentResult = await BillingService.purchaseProfilePackage(
        req.user.agencyId,
        requirementId,
        packageType,
        req.user.userId
      );
    } else if (itemType === 'job_assist') {
      const cand = await Candidate.findOne({ userId: req.user?.userId });
      if (!cand) throw new Error('Candidate profile not found.');
      fulfillmentResult = await JobAssistService.subscribeJobAssist(
        cand._id.toString(),
        req.user.userId,
        { paymentId, orderId }
      );
    } else if (itemType === 'wallet_topup') {
      if (!req.user?.agencyId) throw new Error('Agency ID required for wallet recharge.');
      fulfillmentResult = await BillingService.creditWallet(
        req.user.agencyId,
        Number(amountRupees) || 1000,
        'razorpay_topup',
        `Online wallet recharge via Razorpay (${paymentId})`
      );
    }

    // Update payment record to paid
    await Payment.findOneAndUpdate(
      { orderId },
      {
        paymentId,
        signature,
        status: 'paid',
        paymentMethod: 'razorpay',
      }
    );

    res.json({
      success: true,
      message: 'Payment verified and service successfully activated.',
      fulfillment: fulfillmentResult,
    });
  } catch (err) {
    next(err);
  }
});

// 3. Razorpay Webhook Handler with Idempotent Delivery Protection
router.post('/webhook', async (req, res, next) => {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || 'workessy_webhook_secret';
    const signature = req.headers['x-razorpay-signature'] as string;

    if (signature && (process.env.NODE_ENV === 'production' || process.env.STRICT_WEBHOOK_CHECK === 'true')) {
      const expectedSignature = crypto
        .createHmac('sha256', webhookSecret)
        .update(JSON.stringify(req.body))
        .digest('hex');

      if (expectedSignature !== signature) {
        return res.status(400).json({ success: false, message: 'Invalid webhook signature.' });
      }
    }

    const event = req.body.event;
    const payload = req.body.payload || {};
    const paymentEntity = payload.payment?.entity || {};
    const orderEntity = payload.order?.entity || {};

    const orderId = paymentEntity.order_id || orderEntity.id || req.body.orderId;
    const paymentId = paymentEntity.id || req.body.paymentId;

    console.log(`[Razorpay Webhook] Processing event: ${event} for order: ${orderId}, payment: ${paymentId}`);

    if (orderId) {
      const paymentRecord = await Payment.findOne({ orderId });

      if (paymentRecord) {
        // IDEMPOTENCY CHECK: If already marked paid and webhook repeats 'order.paid' or 'payment.captured'
        if (['payment.captured', 'order.paid'].includes(event)) {
          if (paymentRecord.status === 'paid') {
            console.log(`[Razorpay Webhook] Duplicate delivery ignored for order ${orderId} (already fulfilled).`);
            return res.json({ status: 'ok', message: 'Webhook event already processed (idempotent).' });
          }

          // Fulfill based on itemType if not yet fulfilled
          let fulfillmentResult: any = {};
          if (paymentRecord.itemType === 'requirement_slots' && paymentRecord.agencyId) {
            const qty = paymentRecord.metadata?.quantity || 1;
            fulfillmentResult = await BillingService.purchaseRequirementSlots(
              paymentRecord.agencyId.toString(),
              qty,
              paymentRecord.userId.toString()
            );
          } else if (paymentRecord.itemType === 'wallet_topup' && paymentRecord.agencyId) {
            fulfillmentResult = await BillingService.creditWallet(
              paymentRecord.agencyId.toString(),
              paymentRecord.amountRupees,
              'razorpay_webhook',
              `Wallet recharge confirmed via webhook (${paymentId})`
            );
          } else if (paymentRecord.itemType === 'profile_package' && paymentRecord.agencyId && paymentRecord.itemId) {
            const pkgType = paymentRecord.metadata?.packageType || 'pkg_30';
            fulfillmentResult = await BillingService.purchaseProfilePackage(
              paymentRecord.agencyId.toString(),
              paymentRecord.itemId,
              pkgType,
              paymentRecord.userId.toString()
            );
          } else if (paymentRecord.itemType === 'job_assist') {
            const cand = await Candidate.findOne({ userId: paymentRecord.userId });
            if (cand) {
              fulfillmentResult = await JobAssistService.subscribeJobAssist(
                cand._id.toString(),
                paymentRecord.userId.toString(),
                { paymentId, orderId }
              );
            }
          }

          paymentRecord.status = 'paid';
          paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
          paymentRecord.metadata = { ...paymentRecord.metadata, webhookFulfillment: fulfillmentResult };
          await paymentRecord.save();
        } else if (['payment.failed'].includes(event)) {
          paymentRecord.status = 'failed';
          paymentRecord.metadata = {
            ...paymentRecord.metadata,
            failureReason: paymentEntity.error_description || 'Payment failed at gateway.',
          };
          await paymentRecord.save();
        } else if (['refund.processed', 'refund.created'].includes(event)) {
          paymentRecord.status = 'refunded';
          paymentRecord.metadata = {
            ...paymentRecord.metadata,
            refundId: payload.refund?.entity?.id,
            refundAmount: payload.refund?.entity?.amount ? payload.refund.entity.amount / 100 : paymentRecord.totalAmountRupees,
          };
          await paymentRecord.save();

          await AuditLog.create({
            userRole: 'system',
            action: 'PAYMENT_REFUND_PROCESSED',
            entityType: 'Payment',
            entityId: paymentRecord._id.toString(),
            details: { orderId, paymentId, refundDetails: payload.refund?.entity },
          });
        }
      }
    }

    res.json({ status: 'ok', received: true, event });
  } catch (err) {
    next(err);
  }
});

// 4. Payment Refund and Reconciliation (Super Admin Only)
router.post('/refund', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { orderId, reason } = req.body;
    if (!orderId) {
      return res.status(400).json({ success: false, message: 'orderId is required for refund processing.' });
    }

    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment record not found.' });
    }

    if (payment.status !== 'paid') {
      return res.status(400).json({
        success: false,
        message: `Cannot refund payment with current status: ${payment.status}`,
      });
    }

    payment.status = 'refunded';
    payment.metadata = {
      ...payment.metadata,
      refundReason: reason || 'Administrative refund initiated by Super Admin',
      refundedAt: new Date(),
      refundedBy: req.user?.userId,
    };
    await payment.save();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_INITIATED_PAYMENT_REFUND',
      entityType: 'Payment',
      entityId: payment._id.toString(),
      details: { orderId, amountRupees: payment.totalAmountRupees, reason },
    });

    res.json({
      success: true,
      message: `Payment order ${orderId} refunded successfully.`,
      payment,
    });
  } catch (err) {
    next(err);
  }
});

// 4. Payment History and Invoices
router.get('/history', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const query: any = {};
    if (req.user?.agencyId) {
      query.agencyId = req.user.agencyId;
    } else {
      query.userId = req.user?.userId;
    }

    const payments = await Payment.find(query).sort({ createdAt: -1 }).limit(50);
    res.json({ success: true, payments });
  } catch (err) {
    next(err);
  }
});

export default router;
