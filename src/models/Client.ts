import mongoose, { Schema, Document } from 'mongoose';

export interface IClient extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  clientName: string;
  industry?: string;
  contactPerson?: string;
  contactEmail?: string;
  contactPhone?: string;
  city?: string;
  notes?: string;
  activeRequirementsCount: number;
  createdAt: Date;
  updatedAt: Date;
}

const ClientSchema = new Schema<IClient>(
  {
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    clientName: {
      type: String,
      required: true,
      trim: true,
    },
    industry: {
      type: String,
      trim: true,
    },
    contactPerson: {
      type: String,
      trim: true,
    },
    contactEmail: {
      type: String,
      trim: true,
      lowercase: true,
    },
    contactPhone: {
      type: String,
      trim: true,
    },
    city: {
      type: String,
      trim: true,
    },
    notes: {
      type: String,
    },
    activeRequirementsCount: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

ClientSchema.index({ agencyId: 1, clientName: 1 });

export const Client = mongoose.model<IClient>('Client', ClientSchema);
