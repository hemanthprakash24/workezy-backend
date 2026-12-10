import mongoose, { Schema, Document } from 'mongoose';

export interface IDemoLead extends Document {
  demoSessionId?: string;
  actionType: 'request_demo' | 'register_agency' | 'explore_pricing' | 'contact';
  name: string;
  email: string;
  companyName: string;
  phone?: string;
  message?: string;
  consentGiven: boolean;
  consentTimestamp: Date;
  createdAt: Date;
}

const DemoLeadSchema = new Schema<IDemoLead>(
  {
    demoSessionId: { type: String, index: true },
    actionType: {
      type: String,
      enum: ['request_demo', 'register_agency', 'explore_pricing', 'contact'],
      required: true,
    },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, trim: true, lowercase: true },
    companyName: { type: String, required: true, trim: true },
    phone: { type: String, trim: true },
    message: { type: String, trim: true, maxlength: 1000 },
    consentGiven: { type: Boolean, required: true },
    consentTimestamp: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
    collection: 'demo_leads',
  }
);

export const DemoLead = mongoose.model<IDemoLead>('DemoLead', DemoLeadSchema);
