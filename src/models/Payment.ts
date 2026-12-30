import mongoose, { Schema, Document } from 'mongoose';

export interface IPayment extends Document {
  _id: mongoose.Types.ObjectId;
  orderId: string;
  paymentId?: string;
  signature?: string;
  userId: mongoose.Types.ObjectId;
  agencyId?: mongoose.Types.ObjectId;
  candidateId?: mongoose.Types.ObjectId;
  itemType: 'result_addon' | 'membership' | 'seat_membership' | 'exchange_subscription' | 'requirement_slots' | 'profile_package' | 'screening_package' | 'job_assist' | 'resume_pro' | 'career_intelligence_apply' | 'resume_pro_upgrade' | 'wallet_topup' | 'ai_chiefs_subscription' | 'workezzy_bundle' | 'academy_course_purchase';
  itemId?: string;
  amountRupees: number;
  gstAmountRupees: number;
  totalAmountRupees: number;
  status: 'created' | 'authorized' | 'paid' | 'failed' | 'refunded';
  currency?: string;
  expiresAt?: Date;
  fulfillmentStatus?: 'pending' | 'fulfilled' | 'failed';
  fulfillmentError?: string;
  fulfilledAt?: Date;
  paymentMethod?: string;
  invoiceNumber: string;
  acceptedPolicyVersion?: string;
  acceptedPoliciesAt?: Date;
  refundedAmountRupees?: number;
  processedWebhookEvents?: string[];
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

const PaymentSchema = new Schema<IPayment>(
  {
    orderId: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    paymentId: {
      type: String,
      index: true,
      unique: true,
      sparse: true,
    },
    signature: {
      type: String,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      index: true,
    },
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      index: true,
    },
    itemType: {
      type: String,
      enum: [
        'result_addon',
        'membership',
        'seat_membership',
        'exchange_subscription',
        'requirement_slots',
        'profile_package',
        'screening_package',
        'job_assist',
        'resume_pro',
        'career_intelligence_apply',
        'resume_pro_upgrade',
        'wallet_topup',
        'ai_chiefs_subscription',
        'workezzy_bundle',
        'academy_course_purchase',
      ],
      required: true,
      index: true,
    },
    itemId: {
      type: String,
    },
    amountRupees: {
      type: Number,
      required: true,
    },
    gstAmountRupees: {
      type: Number,
      required: true,
    },
    totalAmountRupees: {
      type: Number,
      required: true,
    },
    status: {
      type: String,
      enum: ['created', 'authorized', 'paid', 'failed', 'refunded'],
      default: 'created',
      index: true,
    },
    currency: {
      type: String,
      default: 'INR',
    },
    expiresAt: {
      type: Date,
    },
    fulfillmentStatus: {
      type: String,
      enum: ['pending', 'fulfilled', 'failed'],
      default: 'pending',
      index: true,
    },
    fulfillmentError: {
      type: String,
    },
    fulfilledAt: {
      type: Date,
    },
    paymentMethod: {
      type: String,
    },
    invoiceNumber: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    acceptedPolicyVersion: {
      type: String,
    },
    acceptedPoliciesAt: {
      type: Date,
    },
    refundedAmountRupees: {
      type: Number,
      default: 0,
    },
    processedWebhookEvents: {
      type: [String],
      default: [],
    },
    metadata: {
      type: Schema.Types.Mixed,
    },
  },
  {
    timestamps: true,
  }
);

export const Payment = mongoose.model<IPayment>('Payment', PaymentSchema);
