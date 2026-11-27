import mongoose, { Schema, Document } from 'mongoose';

export interface IProfileReveal extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  requirementId: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  packageId: mongoose.Types.ObjectId;
  revealedByRecruiterId: mongoose.Types.ObjectId;
  revealedAt: Date;
  matchScore: number;
}

const ProfileRevealSchema = new Schema<IProfileReveal>(
  {
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    requirementId: {
      type: Schema.Types.ObjectId,
      ref: 'JobRequirement',
      required: true,
      index: true,
    },
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      required: true,
      index: true,
    },
    packageId: {
      type: Schema.Types.ObjectId,
      ref: 'ProfilePackage',
      required: true,
      index: true,
    },
    revealedByRecruiterId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    revealedAt: {
      type: Date,
      default: Date.now,
    },
    matchScore: {
      type: Number,
      required: true,
    },
  },
  {
    timestamps: true,
  }
);

// Prevent duplicate profile reveal billing for the same candidate under the same requirement
ProfileRevealSchema.index(
  { requirementId: 1, candidateId: 1 },
  { unique: true }
);

export const ProfileReveal = mongoose.model<IProfileReveal>(
  'ProfileReveal',
  ProfileRevealSchema
);
