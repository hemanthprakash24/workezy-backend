import mongoose, { Schema, Document } from 'mongoose';

export interface ICandidateProject extends Document {
  _id: mongoose.Types.ObjectId;
  candidateId: mongoose.Types.ObjectId;
  projectName: string;
  clientOrCompany?: string;
  role: string;
  startDate?: Date;
  endDate?: Date;
  isCurrent: boolean;
  durationMonths: number;
  description?: string;
  responsibilities: string[];
  technologiesUsed: string[];
  createdAt: Date;
  updatedAt: Date;
}

const CandidateProjectSchema = new Schema<ICandidateProject>(
  {
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      required: true,
      index: true,
    },
    projectName: {
      type: String,
      required: true,
      trim: true,
    },
    clientOrCompany: {
      type: String,
      trim: true,
    },
    role: {
      type: String,
      required: true,
      trim: true,
    },
    startDate: {
      type: Date,
    },
    endDate: {
      type: Date,
    },
    isCurrent: {
      type: Boolean,
      default: false,
      index: true,
    },
    durationMonths: {
      type: Number,
      default: 0,
    },
    description: {
      type: String,
    },
    responsibilities: {
      type: [String],
      default: [],
    },
    technologiesUsed: {
      type: [String],
      default: [],
    },
  },
  {
    timestamps: true,
  }
);

export const CandidateProject =
  (mongoose.models.CandidateProject as mongoose.Model<ICandidateProject>) ||
  mongoose.model<ICandidateProject>('CandidateProject', CandidateProjectSchema);
