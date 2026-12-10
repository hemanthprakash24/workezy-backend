import mongoose, { Schema, Document } from 'mongoose';

export interface ICandidateResumeFile extends Document {
  candidateId: mongoose.Types.ObjectId;
  originalFileName: string;
  mimeType: string;
  fileSizeBytes: number;
  data: Buffer;
  updatedAt: Date;
}

const CandidateResumeFileSchema = new Schema<ICandidateResumeFile>(
  {
    candidateId: {
      type: Schema.Types.ObjectId,
      ref: 'Candidate',
      required: true,
      unique: true,
      index: true,
    },
    originalFileName: {
      type: String,
      required: true,
    },
    mimeType: {
      type: String,
      required: true,
    },
    fileSizeBytes: {
      type: Number,
      required: true,
    },
    data: {
      type: Buffer,
      required: true,
    },
  },
  {
    timestamps: true,
    collection: 'candidate_resume_files',
  }
);

export const CandidateResumeFile = mongoose.model<ICandidateResumeFile>(
  'CandidateResumeFile',
  CandidateResumeFileSchema
);
