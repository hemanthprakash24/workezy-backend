import { Router } from 'express';
import crypto from 'crypto';
import rateLimit from 'express-rate-limit';
import { SupportTicket, SUPPORT_CATEGORIES } from '../models/SupportTicket.js';
import { NotificationDeliveryService } from '../services/notificationDeliveryService.js';
import { requireAuth, requireRole, AuthenticatedRequest } from '../middleware/auth.js';
import { ROLES } from '../config/constants.js';
import { AuditLog } from '../models/AuditLog.js';

const router = Router();

const supportLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many support requests from this IP. Please try again later.' },
});

const SENSITIVE_CREDENTIAL_PATTERN = /\b(?:\d[ -]?){13,19}\b|\bcvv\s*[:=]?\s*\d{3,4}\b|\bupi\s*pin\s*[:=]?\s*\d{4,6}\b/i;

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

// Public: Submit Customer Support or Grievance Ticket
router.post('/tickets', supportLimiter, async (req, res, next) => {
  try {
    const {
      name,
      email,
      category,
      orderId,
      paymentId,
      subject,
      description,
      isGrievance,
      website, // honeypot
    } = req.body || {};

    // Spam honeypot check
    if (website && String(website).trim().length > 0) {
      return res.status(400).json({ success: false, message: 'Invalid form submission.' });
    }

    const cleanName = String(name || '').trim();
    const cleanEmail = String(email || '').trim().toLowerCase();
    const cleanSubject = String(subject || '').trim();
    const cleanDescription = String(description || '').trim();
    const cleanOrderId = orderId ? String(orderId).trim() : undefined;
    const cleanPaymentId = paymentId ? String(paymentId).trim() : undefined;

    if (!cleanName || cleanName.length < 2) {
      return res.status(400).json({ success: false, message: 'Please enter your full name.' });
    }
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please enter a valid email address.' });
    }
    if (!SUPPORT_CATEGORIES.includes(category)) {
      return res.status(400).json({ success: false, message: 'Please select a valid support category.' });
    }
    if (!cleanSubject || cleanSubject.length < 4) {
      return res.status(400).json({ success: false, message: 'Please enter a clear subject (minimum 4 characters).' });
    }
    if (!cleanDescription || cleanDescription.length < 10) {
      return res.status(400).json({ success: false, message: 'Please describe your request (minimum 10 characters).' });
    }
    if (
      SENSITIVE_CREDENTIAL_PATTERN.test(cleanDescription) ||
      SENSITIVE_CREDENTIAL_PATTERN.test(cleanSubject)
    ) {
      return res.status(400).json({
        success: false,
        message: 'For your security, do not submit card numbers, CVV, UPI PINs, or banking passwords.',
      });
    }

    const referenceNumber = `SUP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const ipHash = req.ip ? crypto.createHash('sha256').update(req.ip).digest('hex').slice(0, 16) : undefined;

    const ticket = await SupportTicket.create({
      referenceNumber,
      name: cleanName,
      email: cleanEmail,
      category,
      orderId: cleanOrderId,
      paymentId: cleanPaymentId,
      subject: cleanSubject,
      description: cleanDescription,
      isGrievance: Boolean(isGrievance),
      ipHash,
    });

    let emailDeliveryStatus: { delivered: boolean; provider?: string } = { delivered: false };
    try {
      const delivery = await NotificationDeliveryService.sendEmail({
        to: cleanEmail,
        subject: `Workezzy Support Request Received — ${referenceNumber}`,
        text: [
          `Hello ${cleanName},`,
          '',
          `We have received your ${Boolean(isGrievance) ? 'grievance' : 'support'} request on Workezzy.`,
          `Reference Number: ${referenceNumber}`,
          `Category: ${category}`,
          `Subject: ${cleanSubject}`,
          cleanOrderId ? `Order ID: ${cleanOrderId}` : '',
          cleanPaymentId ? `Payment ID: ${cleanPaymentId}` : '',
          '',
          'Our support team targets acknowledgment within 2 business days.',
          'Please keep your Reference Number for follow-up.',
          '',
          'Regards,',
          'Workezzy Support',
        ]
          .filter(Boolean)
          .join('\n'),
        purpose: 'support_confirmation',
      });
      emailDeliveryStatus = { delivered: delivery.delivered, provider: delivery.provider };
    } catch {
      // Do not fail ticket creation if email sandbox/provider is temporarily unavailable
      emailDeliveryStatus = { delivered: false };
    }

    return res.status(201).json({
      success: true,
      referenceNumber,
      emailDelivery: emailDeliveryStatus,
      ticket: {
        referenceNumber: ticket.referenceNumber,
        category: ticket.category,
        subject: ticket.subject,
        status: ticket.status,
        isGrievance: ticket.isGrievance,
        createdAt: ticket.createdAt,
      },
    });
  } catch (err) {
    next(err);
  }
});

// Public: Lookup ticket status by referenceNumber + email
router.get('/tickets/:referenceNumber', async (req, res, next) => {
  try {
    const email = String(req.query.email || '').trim().toLowerCase();
    if (!email || !isValidEmail(email)) {
      return res.status(400).json({ success: false, message: 'Registered email query parameter is required.' });
    }
    const ticket = await SupportTicket.findOne({
      referenceNumber: req.params.referenceNumber,
      email,
    })
      .select('referenceNumber category subject status isGrievance orderId paymentId createdAt updatedAt')
      .lean();
    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Support ticket not found.' });
    }
    return res.json({ success: true, ticket });
  } catch (err) {
    next(err);
  }
});

// Super Admin: List support & grievance tickets
router.get('/admin/tickets', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req, res, next) => {
  try {
    const { status, isGrievance } = req.query;
    const query: any = {};
    if (status) query.status = status;
    if (isGrievance === 'true') query.isGrievance = true;
    const tickets = await SupportTicket.find(query).sort({ createdAt: -1 }).limit(100).lean();
    return res.json({ success: true, tickets });
  } catch (err) {
    next(err);
  }
});

// Super Admin: Update ticket status
router.patch('/admin/tickets/:id', requireAuth, requireRole(ROLES.SUPER_ADMIN), async (req: AuthenticatedRequest, res, next) => {
  try {
    const { status, adminNotes } = req.body || {};
    const ticket = await SupportTicket.findById(req.params.id);
    if (!ticket) {
      return res.status(404).json({ success: false, message: 'Ticket not found.' });
    }
    if (status && ['open', 'in_review', 'resolved', 'closed'].includes(status)) {
      ticket.status = status;
      if (status === 'resolved' || status === 'closed') {
        ticket.resolvedBy = req.user?.userId as any;
        ticket.resolvedAt = new Date();
      }
    }
    if (adminNotes !== undefined) {
      ticket.adminNotes = String(adminNotes).slice(0, 1500);
    }
    await ticket.save();

    await AuditLog.create({
      userId: req.user?.userId,
      userRole: req.user?.role,
      action: 'ADMIN_SUPPORT_TICKET_UPDATED',
      entityType: 'SupportTicket',
      entityId: ticket._id.toString(),
      details: { referenceNumber: ticket.referenceNumber, status: ticket.status },
    });

    return res.json({ success: true, ticket });
  } catch (err) {
    next(err);
  }
});

export default router;
