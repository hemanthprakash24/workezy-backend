import mongoose, { Schema, Document } from 'mongoose';

export type EntitlementCategory =
  | 'membership_benefit'
  | 'purchased_intelligence'
  | 'candidate_resume_pro'
  | 'candidate_career_apply'
  | 'promotional_trial'
  | 'wallet_credit';

export type EntitlementOwnerType = 'organization' | 'candidate';

export interface IEntitlementConsumptionEvent {
  idempotencyKey: string;
  action: string;
  quantity: number;
  resourceId?: string;
  actorUserId?: mongoose.Types.ObjectId;
  consumedAt: Date;
}

export interface IEntitlementLedger extends Document {
  productCode: string;
  category: EntitlementCategory;
  ownerType: EntitlementOwnerType;
  ownerId: mongoose.Types.ObjectId;
  organizationId?: mongoose.Types.ObjectId;
  candidateId?: mongoose.Types.ObjectId;
  purchaseRef?: string;
  grantIdempotencyKey: string;
  entitlementType: string;
  grantedQuantity: number;
  consumedQuantity: number;
  remainingQuantity: number;
  validFrom: Date;
  expiresAt?: Date;
  status: 'active' | 'exhausted' | 'expired' | 'reversed';
  rolloverAllowed: boolean;
  nonTransferable: boolean;
  nonCashRedeemable: boolean;
  refundOrReversalStatus?: 'none' | 'reversed' | 'refunded';
  reversalReason?: string;
  consumptionEvents: IEntitlementConsumptionEvent[];
  metadata?: Record<string, any>;
  createdAt: Date;
  updatedAt: Date;
}

const EntitlementConsumptionSchema = new Schema<IEntitlementConsumptionEvent>(
  {
    idempotencyKey: { type: String, required: true },
    action: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    resourceId: { type: String },
    actorUserId: { type: Schema.Types.ObjectId, ref: 'User' },
    consumedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const EntitlementLedgerSchema = new Schema<IEntitlementLedger>(
  {
    productCode: { type: String, required: true, index: true },
    category: {
      type: String,
      enum: [
        'membership_benefit',
        'purchased_intelligence',
        'candidate_resume_pro',
        'candidate_career_apply',
        'promotional_trial',
        'wallet_credit',
      ],
      required: true,
      index: true,
    },
    ownerType: {
      type: String,
      enum: ['organization', 'candidate'],
      required: true,
      index: true,
    },
    ownerId: { type: Schema.Types.ObjectId, required: true, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: 'Agency', index: true },
    candidateId: { type: Schema.Types.ObjectId, ref: 'Candidate', index: true },
    purchaseRef: { type: String, index: true },
    grantIdempotencyKey: { type: String, required: true, unique: true },
    entitlementType: { type: String, required: true, index: true },
    grantedQuantity: { type: Number, required: true, min: 1 },
    consumedQuantity: { type: Number, default: 0, min: 0 },
    remainingQuantity: { type: Number, required: true, min: 0 },
    validFrom: { type: Date, default: Date.now },
    expiresAt: { type: Date, index: true },
    status: {
      type: String,
      enum: ['active', 'exhausted', 'expired', 'reversed'],
      default: 'active',
      index: true,
    },
    rolloverAllowed: { type: Boolean, default: false },
    nonTransferable: { type: Boolean, default: true },
    nonCashRedeemable: { type: Boolean, default: true },
    refundOrReversalStatus: {
      type: String,
      enum: ['none', 'reversed', 'refunded'],
      default: 'none',
    },
    reversalReason: { type: String },
    consumptionEvents: { type: [EntitlementConsumptionSchema], default: [] },
    metadata: { type: Schema.Types.Mixed },
  },
  { timestamps: true }
);

EntitlementLedgerSchema.index({ ownerType: 1, ownerId: 1, category: 1, entitlementType: 1, status: 1 });

export const EntitlementLedger =
  (mongoose.models.EntitlementLedger as mongoose.Model<IEntitlementLedger>) ||
  mongoose.model<IEntitlementLedger>('EntitlementLedger', EntitlementLedgerSchema);
