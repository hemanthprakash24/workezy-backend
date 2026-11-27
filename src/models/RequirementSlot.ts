import mongoose, { Schema, Document } from 'mongoose';

export interface IRequirementSlot extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  slotCode: string;
  status: 'available' | 'occupied' | 'expired';
  currentRequirementId?: mongoose.Types.ObjectId;
  pricePaidRupees: number;
  gstPaidRupees: number;
  purchaseDate: Date;
  activatedDate?: Date;
  expiresDate?: Date;
  remindersSent: number[]; // e.g. [15, 25]
  extensionGranted: boolean;
  extensionDays: number;
  reusableCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const RequirementSlotSchema = new Schema<IRequirementSlot>(
  {
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    slotCode: {
      type: String,
      required: true,
      unique: true,
    },
    status: {
      type: String,
      enum: ['available', 'occupied', 'expired'],
      default: 'available',
      index: true,
    },
    currentRequirementId: {
      type: Schema.Types.ObjectId,
      ref: 'JobRequirement',
      index: true,
    },
    pricePaidRupees: {
      type: Number,
      required: true,
    },
    gstPaidRupees: {
      type: Number,
      default: 0,
    },
    purchaseDate: {
      type: Date,
      default: Date.now,
    },
    activatedDate: {
      type: Date,
    },
    expiresDate: {
      type: Date,
      index: true,
    },
    remindersSent: {
      type: [Number],
      default: [],
    },
    extensionGranted: {
      type: Boolean,
      default: false,
    },
    extensionDays: {
      type: Number,
      default: 0,
    },
    reusableCount: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

export const RequirementSlot = mongoose.model<IRequirementSlot>(
  'RequirementSlot',
  RequirementSlotSchema
);
