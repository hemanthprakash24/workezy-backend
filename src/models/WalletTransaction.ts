import mongoose, { Schema, Document } from 'mongoose';

export interface IWalletTransaction extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  lotId: string; // Unique ID identifying the credit batch for FIFO expiration
  type: 'credit' | 'debit';
  amountRupees: number;
  remainingAmountRupees: number; // Remaining unspent portion in this credit lot
  balanceAfterRupees: number;
  source: string; // e.g., 'refund_unfilled_slot', 'direct_topup', 'admin_grant'
  description: string;
  expiryDate?: Date; // Strict 60-day expiry date per credit lot
  isExpired: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const WalletTransactionSchema = new Schema<IWalletTransaction>(
  {
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    lotId: {
      type: String,
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ['credit', 'debit'],
      required: true,
      index: true,
    },
    amountRupees: {
      type: Number,
      required: true,
    },
    remainingAmountRupees: {
      type: Number,
      required: true,
      default: 0,
    },
    balanceAfterRupees: {
      type: Number,
      required: true,
    },
    source: {
      type: String,
      required: true,
    },
    description: {
      type: String,
      required: true,
    },
    expiryDate: {
      type: Date,
      index: true,
    },
    isExpired: {
      type: Boolean,
      default: false,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

export const WalletTransaction = mongoose.model<IWalletTransaction>(
  'WalletTransaction',
  WalletTransactionSchema
);
