import mongoose, { Schema, Document } from 'mongoose';

export const SUPPORT_CATEGORIES = [
  'course_access',
  'payment_issue',
  'refund_request',
  'cancellation_request',
  'duplicate_payment',
  'invoice_request',
  'recruitment_package',
  'wallet_credits',
  'job_assist',
  'account_support',
  'privacy_request',
  'other_complaints',
] as const;

export type SupportCategory = typeof SUPPORT_CATEGORIES[number];

export interface ISupportTicket extends Document {
  _id: mongoose.Types.ObjectId;
  referenceNumber: string;
  userId?: mongoose.Types.ObjectId;
  name: string;
  email: string;
  category: SupportCategory;
  orderId?: string;
  paymentId?: string;
  subject: string;
  description: string;
  isGrievance: boolean;
  status: 'open' | 'in_review' | 'resolved' | 'closed';
  adminNotes?: string;
  resolvedBy?: mongoose.Types.ObjectId;
  resolvedAt?: Date;
  ipHash?: string;
  createdAt: Date;
  updatedAt: Date;
}

const SupportTicketSchema = new Schema<ISupportTicket>(
  {
    referenceNumber: { type: String, required: true, unique: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    email: { type: String, required: true, trim: true, lowercase: true, maxlength: 160, index: true },
    category: { type: String, enum: SUPPORT_CATEGORIES, required: true, index: true },
    orderId: { type: String, trim: true, maxlength: 100 },
    paymentId: { type: String, trim: true, maxlength: 100 },
    subject: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, required: true, trim: true, maxlength: 3000 },
    isGrievance: { type: Boolean, default: false, index: true },
    status: {
      type: String,
      enum: ['open', 'in_review', 'resolved', 'closed'],
      default: 'open',
      index: true,
    },
    adminNotes: { type: String, maxlength: 1500 },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
    ipHash: { type: String },
  },
  { timestamps: true }
);

export const SupportTicket = mongoose.model<ISupportTicket>('SupportTicket', SupportTicketSchema);
