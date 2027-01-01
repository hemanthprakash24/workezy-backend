import mongoose, { ClientSession, Types } from 'mongoose';
import {
  EntitlementLedger,
  EntitlementCategory,
  EntitlementOwnerType,
  IEntitlementLedger,
} from '../models/EntitlementLedger.js';

export interface GrantEntitlementInput {
  productCode: string;
  category: EntitlementCategory;
  ownerType: EntitlementOwnerType;
  ownerId: string | Types.ObjectId;
  organizationId?: string | Types.ObjectId;
  candidateId?: string | Types.ObjectId;
  purchaseRef?: string;
  grantIdempotencyKey: string;
  entitlementType: string;
  quantity: number;
  validFrom?: Date;
  expiresAt?: Date;
  rolloverAllowed?: boolean;
  metadata?: Record<string, any>;
}

export interface ConsumeEntitlementInput {
  ownerType: EntitlementOwnerType;
  ownerId: string | Types.ObjectId;
  category?: EntitlementCategory;
  entitlementType: string;
  quantity?: number;
  idempotencyKey: string;
  action: string;
  resourceId?: string;
  actorUserId?: string | Types.ObjectId;
  eligiblePackageType?: string;
}

export class EntitlementLedgerService {
  static async grantEntitlement(
    input: GrantEntitlementInput,
    session?: ClientSession
  ): Promise<{ ledger: IEntitlementLedger; alreadyGranted: boolean }> {
    if (!Number.isFinite(input.quantity) || input.quantity < 1) {
      throw new Error('Entitlement quantity must be at least 1.');
    }

    const existing = await EntitlementLedger.findOne({
      grantIdempotencyKey: input.grantIdempotencyKey,
    }).session(session ?? null);
    if (existing) {
      return { ledger: existing, alreadyGranted: true };
    }

    const docs = await EntitlementLedger.create(
      [
        {
          productCode: input.productCode,
          category: input.category,
          ownerType: input.ownerType,
          ownerId: new Types.ObjectId(String(input.ownerId)),
          organizationId: input.organizationId ? new Types.ObjectId(String(input.organizationId)) : undefined,
          candidateId: input.candidateId ? new Types.ObjectId(String(input.candidateId)) : undefined,
          purchaseRef: input.purchaseRef,
          grantIdempotencyKey: input.grantIdempotencyKey,
          entitlementType: input.entitlementType,
          grantedQuantity: input.quantity,
          consumedQuantity: 0,
          remainingQuantity: input.quantity,
          validFrom: input.validFrom ?? new Date(),
          expiresAt: input.expiresAt,
          status: 'active',
          rolloverAllowed: Boolean(input.rolloverAllowed),
          nonTransferable: true,
          nonCashRedeemable: true,
          refundOrReversalStatus: 'none',
          metadata: input.metadata,
        },
      ],
      session ? { session } : undefined
    );

    return { ledger: docs[0], alreadyGranted: false };
  }

  static async consumeEntitlement(
    input: ConsumeEntitlementInput,
    session?: ClientSession
  ): Promise<{
    consumed: boolean;
    idempotentReplay: boolean;
    ledger?: IEntitlementLedger;
    reason?: string;
  }> {
    const qty = input.quantity ?? 1;
    if (!Number.isFinite(qty) || qty < 1) {
      return { consumed: false, idempotentReplay: false, reason: 'INVALID_QUANTITY' };
    }
    const ownerOid = new Types.ObjectId(String(input.ownerId));

    // 1. Idempotency check: never double-consume for the same idempotencyKey
    const alreadyConsumed = await EntitlementLedger.findOne({
      ownerType: input.ownerType,
      ownerId: ownerOid,
      'consumptionEvents.idempotencyKey': input.idempotencyKey,
    }).session(session ?? null);
    if (alreadyConsumed) {
      const event=alreadyConsumed.consumptionEvents.find(e=>e.idempotencyKey===input.idempotencyKey);
      if(!event || alreadyConsumed.entitlementType!==input.entitlementType ||
        (input.category && alreadyConsumed.category!==input.category) ||
        event.action!==input.action || event.quantity!==qty ||
        String(event.resourceId??'')!==String(input.resourceId??'') ||
        String(event.actorUserId??'')!==String(input.actorUserId??'')) {
        return {consumed:false,idempotentReplay:false,reason:'IDEMPOTENCY_SCOPE_MISMATCH'};
      }
      return { consumed: true, idempotentReplay: true, ledger: alreadyConsumed };
    }

    const now = new Date();
    const baseFilter: Record<string, any> = {
      ownerType: input.ownerType,
      ownerId: ownerOid,
      entitlementType: input.entitlementType,
      status: 'active',
      remainingQuantity: { $gte: qty },
      validFrom: { $lte: now },
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }],
      'consumptionEvents.idempotencyKey': { $ne: input.idempotencyKey },
    };
    if (input.category) {
      baseFilter.category = input.category;
    }

    if(input.eligiblePackageType) baseFilter['metadata.eligiblePackageTypes']=input.eligiblePackageType;

    // 2. Atomic decrement on earliest-expiring eligible active ledger row
    const updated = await EntitlementLedger.findOneAndUpdate(
      baseFilter,
      {
        $inc: { consumedQuantity: qty, remainingQuantity: -qty },
        $push: {
          consumptionEvents: {
            idempotencyKey: input.idempotencyKey,
            action: input.action,
            quantity: qty,
            resourceId: input.resourceId,
            actorUserId: input.actorUserId ? new Types.ObjectId(String(input.actorUserId)) : undefined,
            consumedAt: now,
          },
        },
      },
      {
        returnDocument: 'after',
        sort: { expiresAt: 1, createdAt: 1 },
        session: session ?? undefined,
      }
    );

    if (!updated) {
      return { consumed: false, idempotentReplay: false, reason: 'INSUFFICIENT_OR_EXPIRED_ENTITLEMENT' };
    }

    if (updated.remainingQuantity === 0 && updated.status === 'active') {
      updated.status = 'exhausted';
      await updated.save({ session: session ?? undefined });
    }

    return { consumed: true, idempotentReplay: false, ledger: updated };
  }

  static async reverseByPurchaseRef(
    purchaseRef: string,
    reason: string,
    status: 'reversed' | 'refunded' = 'refunded',
    session?: ClientSession
  ): Promise<number> {
    const res = await EntitlementLedger.updateMany(
      { purchaseRef, status: { $ne: 'reversed' } },
      {
        $set: {
          status: 'reversed',
          remainingQuantity: 0,
          refundOrReversalStatus: status,
          reversalReason: reason,
        },
      },
      session ? { session } : undefined
    );
    return res.modifiedCount ?? 0;
  }

  static async getActiveSummary(ownerType: EntitlementOwnerType, ownerId: string | Types.ObjectId) {
    const now = new Date();
    const ownerOid = new Types.ObjectId(String(ownerId));
    const rows = await EntitlementLedger.find({
      ownerType,
      ownerId: ownerOid,
      status: 'active',
      remainingQuantity: { $gt: 0 },
      validFrom: { $lte: now },
      $or: [{ expiresAt: { $exists: false } }, { expiresAt: null }, { expiresAt: { $gt: now } }],
    })
      .sort({ expiresAt: 1, createdAt: 1 })
      .lean();

    const byCategory: Record<string, Record<string, number>> = {};
    for (const row of rows) {
      if (!byCategory[row.category]) byCategory[row.category] = {};
      byCategory[row.category][row.entitlementType] =
        (byCategory[row.category][row.entitlementType] || 0) + row.remainingQuantity;
    }

    return { activeLedgers: rows, totalsByCategory: byCategory };
  }
}
