import { Router } from 'express';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { BillingService } from '../services/billingService.js';
import { JobAssistService } from '../services/jobAssistService.js';
import { RazorpayService } from '../services/razorpayService.js';
import { Payment, IPayment } from '../models/Payment.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { AuditLog } from '../models/AuditLog.js';
import { ROLES } from '../config/constants.js';
import { getRazorpayKeyId } from '../config/secrets.js';
import { v4 as uuidv4 } from 'uuid';

const router = Router();
const inFlightOrders = new Set<string>();
const ORDER_TTL_MS = 30 * 60 * 1000;

async function fulfillPaymentOrder(
  paymentRecord: IPayment,
  actorUserId?: string,
  overrides?: {
    itemType?: string;
    quantity?: number;
    packageType?: 'pkg_30' | 'pkg_50';
    requirementId?: string;
    amountRupees?: number;
    agencyId?: string;
    walletSource?: string;
    walletDescription?: string;
  }
): Promise<any> {
  const itemType = paymentRecord.itemType || overrides?.itemType;
  const quantity = paymentRecord.metadata?.quantity ?? overrides?.quantity ?? 1;
  const packageType = (paymentRecord.metadata?.packageType || overrides?.packageType || 'pkg_30') as 'pkg_30' | 'pkg_50';
  const requirementId = paymentRecord.itemId || paymentRecord.metadata?.requirementId || overrides?.requirementId;
  const effectiveUserId = (paymentRecord.userId || actorUserId || '').toString();

  if (itemType === 'requirement_slots') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    if (!targetAgencyId) throw new Error('Agency ID required for slot purchase.');
    return BillingService.purchaseRequirementSlots(
      targetAgencyId,
      quantity,
      effectiveUserId,
      { paymentMethod: 'razorpay', skipLedger: true }
    );
  }
  if (itemType === 'profile_package') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    if (!targetAgencyId || !requirementId) throw new Error('Agency ID and Requirement ID required.');
    return BillingService.purchaseProfilePackage(
      targetAgencyId,
      requirementId,
      packageType,
      effectiveUserId,
      { paymentMethod: 'razorpay', skipLedger: true }
    );
  }
  if (itemType === 'job_assist') {
    const cand = await Candidate.findOne({ userId: paymentRecord.userId || actorUserId });
    if (!cand) throw new Error('Candidate profile not found.');
    return JobAssistService.subscribeJobAssist(
      cand._id.toString(),
      effectiveUserId,
      { paymentId: paymentRecord.paymentId, orderId: paymentRecord.orderId }
    );
  }
  if (itemType === 'wallet_topup') {
    const targetAgencyId = paymentRecord.agencyId?.toString() || overrides?.agencyId;
    if (!targetAgencyId) throw new Error('Agency ID required for wallet recharge.');
    const amount = Number(paymentRecord.amountRupees ?? overrides?.amountRupees) || 1000;
    return BillingService.creditWallet(
      targetAgencyId,
      amount,
      overrides?.walletSource || 'razorpay_topup',
      overrides?.walletDescription || `Online wallet recharge via Razorpay (${paymentRecord.paymentId || paymentRecord.orderId})`
    );
  }
  throw new Error(`Unsupported itemType for fulfillment: ${itemType}`);
}

// 1. Create Razorpay Payment Order with GST calculation
router.post('/create-order', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const { itemType, quantity = 1, packageType = 'pkg_30', requirementId, amountRupees } = req.body;

    if (['requirement_slots', 'profile_package', 'wallet_topup'].includes(itemType)) {
      if (!req.user?.agencyId || ![ROLES.AGENCY_ADMIN, ROLES.RECRUITER, ROLES.SUPER_ADMIN].includes(req.user.role as any)) {
        return res.status(403).json({ success: false, message: 'Forbidden: Agency authorization required for this order type.' });
      }
    } else if (itemType === 'job_assist') {
      if (![ROLES.CANDIDATE, ROLES.SUPER_ADMIN].includes(req.user?.role as any)) {
        return res.status(403).json({ success: false, message: 'Forbidden: Candidate authorization required for Job Assist.' });
      }
    }

    const pricing = await BillingService.getPricingSettings();

    let baseAmount = 0;
    if (itemType === 'requirement_slots') {
      const qty = Math.floor(Number(quantity));
      if (!Number.isFinite(qty) || qty < 1 || qty > 100) {
        return res.status(400).json({ success: false, message: 'Slot quantity must be an integer between 1 and 100.' });
      }
      baseAmount = pricing.requirementSlotPriceRupees * qty;
    } else if (itemType === 'profile_package') {
      if (!['pkg_30', 'pkg_50'].includes(packageType)) {
        return res.status(400).json({ success: false, message: 'Invalid packageType. Must be pkg_30 or pkg_50.' });
      }
      if (!requirementId || !mongoose.isValidObjectId(requirementId)) {
        return res.status(400).json({ success: false, message: 'Valid requirementId is required for profile package orders.' });
      }
      if (mongoose.connection.readyState === 1 && req.user?.role !== ROLES.SUPER_ADMIN) {
        const ownsReq = await JobRequirement.exists({ _id: requirementId, agencyId: req.user?.agencyId });
        if (!ownsReq) {
          return res.status(403).json({ success: false, message: 'Forbidden: Requirement does not belong to your agency.' });
        }
      }
      baseAmount = packageType === 'pkg_30' ? pricing.profilePackage30PriceRupees : pricing.profilePackage50PriceRupees;
    } else if (itemType === 'job_assist') {
      baseAmount = pricing.jobAssistPriceRupees;
    } else if (itemType === 'wallet_topup') {
      const topup = Number(amountRupees);
      if (!Number.isFinite(topup) || topup < 100 || topup > 500_000) {
        return res.status(400).json({ success: false, message: 'Wallet top-up amount must be between ₹100 and ₹500,000.' });
      }
      baseAmount = topup;
    } else {
      return res.status(400).json({ success: false, message: 'Invalid itemType specified.' });
    }

    const bill = BillingService.calculateGST(baseAmount, pricing.gstRatePercent);
    const invoiceNumber = `INV-${Date.now().toString(36).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;
    const gatewayOrder = await RazorpayService.createGatewayOrder({
      amountPaise: Math.round(bill.totalAmountRupees * 100),
      currency: 'INR',
      receipt: invoiceNumber,
      notes: { itemType, userId: String(req.user?.userId || '') },
    });
    const orderId = gatewayOrder.id;
    const expiresAt = new Date(Date.now() + ORDER_TTL_MS);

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
      currency: 'INR',
      status: 'created',
      fulfillmentStatus: 'pending',
      expiresAt,
      invoiceNumber,
      metadata: { quantity, packageType, requirementId, gatewayMode: gatewayOrder.mode },
    });

    res.json({
      success: true,
      order: {
        id: orderId,
        amount: gatewayOrder.amount, // in paise for Razorpay
        currency: 'INR',
        bill,
        paymentRecordId: payment._id,
        invoiceNumber,
        keyId: getRazorpayKeyId(),
        mode: gatewayOrder.mode,
        expiresAt,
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
      itemType: bodyItemType,
      quantity: bodyQuantity,
      packageType: bodyPackageType,
      requirementId: bodyRequirementId,
      amountRupees: bodyAmountRupees,
      currency: bodyCurrency,
    } = req.body;

    if (!orderId || !paymentId) {
      return res.status(400).json({ success: false, message: 'Order ID and Payment ID are required.' });
    }

    if (bodyCurrency && String(bodyCurrency).toUpperCase() !== 'INR') {
      return res.status(400).json({ success: false, message: 'Unsupported payment currency. Only INR is accepted.' });
    }

    const existingPayment = await Payment.findOne({ orderId });
    if (!existingPayment) {
      return res.status(404).json({ success: false, message: 'Payment order record not found.' });
    }

    // Verify caller owns this payment order (if ownership fields are present on the record)
    const ownerUserId = existingPayment.userId?.toString();
    const ownerAgencyId = existingPayment.agencyId?.toString();
    if (
      req.user.role !== ROLES.SUPER_ADMIN &&
      ownerUserId &&
      ownerUserId !== req.user.userId &&
      (!ownerAgencyId || ownerAgencyId !== req.user.agencyId)
    ) {
      return res.status(403).json({ success: false, message: 'Forbidden: You do not own this payment order.' });
    }

    // Idempotency Protection: If already marked paid and fulfilled, return without repeating fulfillment
    if (existingPayment.status === 'paid' && existingPayment.fulfillmentStatus !== 'failed') {
      return res.json({
        success: true,
        message: 'Payment was already verified and fulfilled.',
        alreadyFulfilled: true,
        invoiceNumber: existingPayment.invoiceNumber,
      });
    }

    // Reject expired unfulfilled orders
    if (
      existingPayment.status === 'created' &&
      existingPayment.expiresAt &&
      new Date(existingPayment.expiresAt).getTime() < Date.now()
    ) {
      return res.status(410).json({
        success: false,
        message: 'Payment order has expired. Please create a new order.',
      });
    }

    // Prevent paymentId replay across different orders, users, or agencies
    if (mongoose.connection.readyState === 1) {
      const replayedPayment = await Payment.findOne({
        paymentId,
        status: 'paid',
        orderId: { $ne: orderId },
      }).lean();
      if (replayedPayment) {
        return res.status(409).json({
          success: false,
          message: 'This Razorpay paymentId has already been applied to another order.',
        });
      }
    }

    // Reject client-tampered amount if explicitly passed
    if (
      bodyAmountRupees !== undefined &&
      existingPayment.amountRupees !== undefined &&
      Number(bodyAmountRupees) !== Number(existingPayment.amountRupees) &&
      Number(bodyAmountRupees) !== Number(existingPayment.totalAmountRupees)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Payment amount mismatch against server-side order record.',
      });
    }

    // Enforce mandatory cryptographic signature verification for unfulfilled orders
    if (!signature) {
      return res.status(400).json({ success: false, message: 'Razorpay payment signature is required.' });
    }

    const isValid = RazorpayService.verifyCheckoutSignature(orderId, paymentId, signature);
    if (!isValid) {
      return res.status(400).json({ success: false, message: 'Invalid Razorpay payment signature.' });
    }

    if (inFlightOrders.has(orderId)) {
      return res.json({
        success: true,
        message: 'Payment was already verified and fulfilled.',
        alreadyFulfilled: true,
        invoiceNumber: existingPayment.invoiceNumber,
      });
    }
    inFlightOrders.add(orderId);

    try {
      const isRetryAfterFailure =
        existingPayment.status === 'paid' && existingPayment.fulfillmentStatus === 'failed';

      if (!isRetryAfterFailure) {
        // Atomically claim the order before executing fulfillment
        const claimed = await Payment.findOneAndUpdate(
          { orderId, status: { $ne: 'paid' } },
          {
            paymentId,
            signature,
            status: 'paid',
            paymentMethod: 'razorpay',
          }
        );

        if (!claimed) {
          return res.json({
            success: true,
            message: 'Payment was already verified and fulfilled.',
            alreadyFulfilled: true,
            invoiceNumber: existingPayment.invoiceNumber,
          });
        }
      }

      existingPayment.paymentId = paymentId;
      existingPayment.signature = signature;
      existingPayment.status = 'paid';
      existingPayment.paymentMethod = 'razorpay';

      let fulfillmentResult: any = {};
      try {
        fulfillmentResult = await fulfillPaymentOrder(existingPayment, req.user.userId, {
          itemType: bodyItemType,
          quantity: bodyQuantity,
          packageType: bodyPackageType,
          requirementId: bodyRequirementId,
          amountRupees: bodyAmountRupees !== undefined ? Number(bodyAmountRupees) : undefined,
          agencyId: req.user?.agencyId,
        });
        if (mongoose.connection.readyState === 1) {
          await Payment.updateOne(
            { orderId },
            { $set: { fulfillmentStatus: 'fulfilled', fulfilledAt: new Date(), fulfillmentError: null } }
          );
        } else {
          existingPayment.fulfillmentStatus = 'fulfilled';
          existingPayment.fulfilledAt = new Date();
        }
      } catch (fulfillErr: any) {
        if (mongoose.connection.readyState === 1) {
          await Payment.updateOne(
            { orderId },
            { $set: { fulfillmentStatus: 'failed', fulfillmentError: fulfillErr?.message || 'Fulfillment failed' } }
          );
        } else {
          existingPayment.fulfillmentStatus = 'failed';
          existingPayment.fulfillmentError = fulfillErr?.message || 'Fulfillment failed';
        }
        throw fulfillErr;
      }

      res.json({
        success: true,
        message: 'Payment verified and service successfully activated.',
        fulfillment: fulfillmentResult,
      });
    } finally {
      inFlightOrders.delete(orderId);
    }
  } catch (err) {
    next(err);
  }
});

// 3. Razorpay Webhook Handler with Idempotent Delivery Protection
router.post('/webhook', async (req, res, next) => {
  try {
    const enforceSignature = process.env.NODE_ENV === 'production' || process.env.STRICT_WEBHOOK_CHECK === 'true';
    const signature = req.headers['x-razorpay-signature'] as string | undefined;

    if (enforceSignature) {
      if (!signature) {
        return res.status(401).json({ success: false, message: 'Missing Razorpay webhook signature.' });
      }

      const rawPayload: Buffer | string = (req as any).rawBody instanceof Buffer
        ? (req as any).rawBody
        : JSON.stringify(req.body);

      if (!RazorpayService.verifyWebhookSignature(rawPayload, signature)) {
        return res.status(400).json({ success: false, message: 'Invalid webhook signature.' });
      }
    }

    const event = req.body.event;
    const payload = req.body.payload || {};
    const paymentEntity = payload.payment?.entity || {};
    const orderEntity = payload.order?.entity || {};

    const orderId = paymentEntity.order_id || orderEntity.id || req.body.orderId;
    const paymentId = paymentEntity.id || req.body.paymentId;
    const eventId = (req.headers['x-razorpay-event-id'] as string) || `${event || 'unknown'}:${orderId || ''}:${paymentId || ''}`;

    console.log(`[Razorpay Webhook] Processing event: ${event} for order: ${orderId}, payment: ${paymentId}`);

    if (orderId) {
      const paymentRecord = await Payment.findOne({ orderId });

      if (paymentRecord) {
        if (Array.isArray(paymentRecord.processedWebhookEvents) && paymentRecord.processedWebhookEvents.includes(eventId)) {
          console.log(`[Razorpay Webhook] Duplicate event ${eventId} ignored for order ${orderId}.`);
          return res.json({ status: 'ok', message: 'Webhook event already processed (idempotent).' });
        }

        // Payment authorized (not captured): record state only, NEVER fulfill entitlements
        if (event === 'payment.authorized') {
          if (paymentRecord.status === 'created') {
            paymentRecord.status = 'authorized';
            paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
            paymentRecord.processedWebhookEvents = [...(paymentRecord.processedWebhookEvents || []), eventId];
            await paymentRecord.save();
          }
          return res.json({ status: 'ok', message: 'Payment authorized recorded (awaiting capture).' });
        }

        // IDEMPOTENCY CHECK: If already marked paid and webhook repeats 'order.paid' or 'payment.captured'
        if (['payment.captured', 'order.paid'].includes(event)) {
          if (paymentRecord.status === 'paid' || inFlightOrders.has(orderId)) {
            console.log(`[Razorpay Webhook] Duplicate delivery ignored for order ${orderId} (already fulfilled).`);
            return res.json({ status: 'ok', message: 'Webhook event already processed (idempotent).' });
          }

          // Validate server-side amount, currency, and gateway status when provided in Razorpay payload
          if (paymentEntity.currency && String(paymentEntity.currency).toUpperCase() !== 'INR') {
            return res.status(400).json({ success: false, message: 'Webhook payment currency mismatch.' });
          }
          const expectedRupees = paymentRecord.totalAmountRupees ?? paymentRecord.amountRupees;
          if (typeof paymentEntity.amount === 'number' && typeof expectedRupees === 'number') {
            if (Math.round(expectedRupees * 100) !== paymentEntity.amount) {
              return res.status(400).json({ success: false, message: 'Webhook payment amount mismatch.' });
            }
          }
          if (event === 'payment.captured' && paymentEntity.status && paymentEntity.status !== 'captured') {
            return res.status(400).json({ success: false, message: 'Webhook payment is not in captured status.' });
          }

          // Cross-order paymentId replay check
          if (paymentId && mongoose.connection.readyState === 1) {
            const replayed = await Payment.findOne({ paymentId, orderId: { $ne: orderId } }).lean();
            if (replayed) {
              return res.status(409).json({ success: false, message: 'Webhook paymentId already applied to another order.' });
            }
          }

          inFlightOrders.add(orderId);
          try {
            if (mongoose.connection.readyState === 1) {
              const claimed = await Payment.findOneAndUpdate(
                { orderId, status: { $ne: 'paid' }, processedWebhookEvents: { $ne: eventId } },
                {
                  $set: { status: 'paid', paymentMethod: 'razorpay', paymentId: paymentId || paymentRecord.paymentId },
                  $addToSet: { processedWebhookEvents: eventId },
                }
              );
              if (!claimed) {
                return res.json({ status: 'ok', message: 'Webhook event already processed (idempotent).' });
              }
            } else {
              paymentRecord.status = 'paid';
              paymentRecord.paymentMethod = 'razorpay';
              paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
              paymentRecord.processedWebhookEvents = [...(paymentRecord.processedWebhookEvents || []), eventId];
            }

            paymentRecord.paymentId = paymentId || paymentRecord.paymentId;
            let fulfillmentResult: any = {};
            try {
              fulfillmentResult = await fulfillPaymentOrder(paymentRecord, undefined, {
                walletSource: 'razorpay_webhook',
                walletDescription: `Wallet recharge confirmed via webhook (${paymentId})`,
              });
              if (mongoose.connection.readyState !== 1) {
                paymentRecord.fulfillmentStatus = 'fulfilled';
                paymentRecord.fulfilledAt = new Date();
                paymentRecord.metadata = { ...paymentRecord.metadata, webhookFulfillment: fulfillmentResult };
                await paymentRecord.save();
              } else {
                await Payment.updateOne(
                  { orderId },
                  {
                    $set: {
                      fulfillmentStatus: 'fulfilled',
                      fulfilledAt: new Date(),
                      fulfillmentError: null,
                      'metadata.webhookFulfillment': fulfillmentResult,
                    },
                  }
                );
              }
            } catch (fulfillErr: any) {
              if (mongoose.connection.readyState !== 1) {
                paymentRecord.fulfillmentStatus = 'failed';
                paymentRecord.fulfillmentError = fulfillErr?.message || 'Webhook fulfillment failed';
                await paymentRecord.save();
              } else {
                await Payment.updateOne(
                  { orderId },
                  { $set: { fulfillmentStatus: 'failed', fulfillmentError: fulfillErr?.message || 'Webhook fulfillment failed' } }
                );
              }
              throw fulfillErr;
            }
          } finally {
            inFlightOrders.delete(orderId);
          }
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

// 5. Payment Reconciliation Report (Super Admin Only)
router.get('/reconcile', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (_req: AuthenticatedRequest, res, next) => {
  try {
    const staleThreshold = new Date(Date.now() - ORDER_TTL_MS);

    const [paidWithoutFulfillment, stuckPendingOrders, failedPayments, duplicatePaymentIds] = await Promise.all([
      Payment.find({ status: 'paid', fulfillmentStatus: { $in: ['failed', 'pending'] } })
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean(),
      Payment.find({ status: { $in: ['created', 'authorized'] }, createdAt: { $lt: staleThreshold } })
        .sort({ createdAt: -1 })
        .limit(100)
        .lean(),
      Payment.find({ status: 'failed' })
        .sort({ updatedAt: -1 })
        .limit(100)
        .lean(),
      mongoose.connection.readyState === 1
        ? Payment.aggregate([
            { $match: { paymentId: { $exists: true, $ne: null } } },
            { $group: { _id: '$paymentId', count: { $sum: 1 }, orderIds: { $push: '$orderId' } } },
            { $match: { count: { $gt: 1 } } },
          ])
        : Promise.resolve([]),
    ]);

    res.json({
      success: true,
      summary: {
        paidWithoutFulfillmentCount: paidWithoutFulfillment.length,
        stuckPendingOrdersCount: stuckPendingOrders.length,
        failedPaymentsCount: failedPayments.length,
        duplicatePaymentIdsCount: duplicatePaymentIds.length,
      },
      paidWithoutFulfillment,
      stuckPendingOrders,
      failedPayments,
      duplicatePaymentIds,
    });
  } catch (err) {
    next(err);
  }
});

// 6. Manual Safe Retry of Paid-but-Unfulfilled Order (Super Admin Only)
router.post('/reconcile/:orderId/retry', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const orderId = req.params.orderId as string;
    const payment = await Payment.findOne({ orderId });
    if (!payment) {
      return res.status(404).json({ success: false, message: 'Payment order not found.' });
    }
    if (payment.status !== 'paid') {
      return res.status(400).json({ success: false, message: `Cannot retry fulfillment for payment status: ${payment.status}` });
    }
    if (payment.fulfillmentStatus === 'fulfilled') {
      return res.json({ success: true, message: 'Order is already fulfilled.', alreadyFulfilled: true });
    }

    const fulfillmentResult = await fulfillPaymentOrder(payment, req.user?.userId);
    payment.fulfillmentStatus = 'fulfilled';
    payment.fulfilledAt = new Date();
    payment.fulfillmentError = undefined;
    await payment.save();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_PAYMENT_FULFILLMENT_RETRY',
      entityType: 'Payment',
      entityId: payment._id.toString(),
      details: { orderId, itemType: payment.itemType },
    });

    res.json({
      success: true,
      message: `Successfully retried fulfillment for order ${orderId}.`,
      fulfillment: fulfillmentResult,
    });
  } catch (err) {
    next(err);
  }
});

export default router;
