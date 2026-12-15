import mongoose, { Schema, Document } from 'mongoose';

export type RefundRequestStatus =
  | 'pending_review'
  | 'approved'
  | 'rejected'
  | 'refund_initiated'
  | 'refund_completed'
  | 'refund_failed';

export interface IRefundRequest extends Document {
  _id: mongoose.Types.ObjectId;
  referenceNumber: string;
  paymentRecordId: mongoose.Types.ObjectId;
  orderId: string;
  paymentId?: string;
  userId: mongoose.Types.ObjectId;
  customerName: string;
  customerEmail: string;
  itemType: string;
  capturedAmountRupees: number;
  requestedAmountRupees: number;
  approvedAmountRupees?: number;
  reason: string;
  eligibilitySummary: {
    advisoryEligible: boolean;
    ruleNotes: string;
    daysSincePurchase: number;
  };
  status: RefundRequestStatus;
  decisionReason?: string;
  reviewedBy?: mongoose.Types.ObjectId;
  reviewedAt?: Date;
  razorpayRefundId?: string;
  razorpayRefundStatus?: string;
  refundError?: string;
  auditTrail: Array<{
    action: string;
    actorId?: string;
    actorRole?: string;
    note?: string;
    at: Date;
  }>;
  createdAt: Date;
  updatedAt: Date;
}

const RefundRequestSchema = new Schema<IRefundRequest>(
  {
    referenceNumber: { type: String, required: true, unique: true, index: true },
    paymentRecordId: { type: Schema.Types.ObjectId, ref: 'Payment', required: true, index: true },
    orderId: { type: String, required: true, index: true },
    paymentId: { type: String, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    customerName: { type: String, required: true, trim: true },
    customerEmail: { type: String, required: true, trim: true, lowercase: true },
    itemType: { type: String, required: true },
    capturedAmountRupees: { type: Number, required: true },
    requestedAmountRupees: { type: Number, required: true },
    approvedAmountRupees: { type: Number },
    reason: { type: String, required: true, trim: true, maxlength: 1500 },
    eligibilitySummary: {
      advisoryEligible: { type: Boolean, required: true },
      ruleNotes: { type: String, required: true },
      daysSincePurchase: { type: Number, required: true },
    },
    status: {
      type: String,
      enum: [
        'pending_review',
        'approved',
        'rejected',
        'refund_initiated',
        'refund_completed',
        'refund_failed',
      ],
      default: 'pending_review',
      index: true,
    },
    decisionReason: { type: String, maxlength: 1000 },
    reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    reviewedAt: { type: Date },
    razorpayRefundId: { type: String },
    razorpayRefundStatus: { type: String },
    refundError: { type: String },
    auditTrail: [
      {
        action: { type: String, required: true },
        actorId: { type: String },
        actorRole: { type: String },
        note: { type: String },
        at: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

export const RefundRequest = mongoose.model<IRefundRequest>('RefundRequest', RefundRequestSchema);
