import mongoose, { Schema, Document } from 'mongoose';

export interface ISubscription extends Document {
  _id: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  planType: 'job_assist_6m' | 'career_intelligence_4m';
  durationMonths: number;
  pricePaidRupees: number;
  gstPaidRupees: number;
  paymentId?: string;
  orderId?: string;
  startDate: Date;
  expiresDate: Date;
  isActive: boolean;
  totalApplicationsTriggered: number;
  createdAt: Date;
  updatedAt: Date;
}

const SubscriptionSchema = new Schema<ISubscription>(
  {
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      required: true,
      index: true,
    },
    userId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    planType: {
      type: String,
      enum: ['job_assist_6m', 'career_intelligence_4m'],
      default: 'job_assist_6m',
      required: true,
    },
    durationMonths: {
      type: Number,
      default: 6,
    },
    pricePaidRupees: {
      type: Number,
      required: true,
    },
    gstPaidRupees: {
      type: Number,
      default: 0,
    },
    paymentId: {
      type: String,
    },
    orderId: {
      type: String,
    },
    startDate: {
      type: Date,
      default: Date.now,
    },
    expiresDate: {
      type: Date,
      required: true,
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    totalApplicationsTriggered: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

export const Subscription = mongoose.model<ISubscription>(
  'Subscription',
  SubscriptionSchema
);
