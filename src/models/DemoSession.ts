import mongoose, { Schema, Document } from 'mongoose';

export interface IDemoSkillConfig {
  skillName: string;
  matchRule:
    | 'mandatory_current_project'
    | 'mandatory_current_or_previous'
    | 'preferred_current_or_previous'
    | 'additional_general';
  minYearsExperience?: number;
  weight?: number;
}

export interface IDemoCandidateDecision {
  candidateId: string;
  status: 'shortlisted' | 'rejected' | 'pending';
  note?: string;
  updatedAt: Date;
}

export interface IDemoSession extends Document {
  sessionId: string;
  clientIpHash: string;
  expiresAt: Date;
  lastActivityAt: Date;
  aiAnalysesUsed: number;
  matchRunsUsed: number;
  walkthroughCompleted: boolean;
  activeRequirement: {
    title: string;
    description: string;
    location: string;
    openToRemote: boolean;
    minExperienceYears: number;
    maxExperienceYears: number;
    skills: IDemoSkillConfig[];
  };
  decisions: IDemoCandidateDecision[];
  createdAt: Date;
  updatedAt: Date;
}

const DemoSessionSchema = new Schema<IDemoSession>(
  {
    sessionId: { type: String, required: true, unique: true, index: true },
    clientIpHash: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    lastActivityAt: { type: Date, default: Date.now },
    aiAnalysesUsed: { type: Number, default: 0 },
    matchRunsUsed: { type: Number, default: 0 },
    walkthroughCompleted: { type: Boolean, default: false },
    activeRequirement: {
      title: { type: String, default: 'Senior Java Microservices Engineer' },
      description: { type: String, default: '' },
      location: { type: String, default: 'Bengaluru' },
      openToRemote: { type: Boolean, default: true },
      minExperienceYears: { type: Number, default: 3 },
      maxExperienceYears: { type: Number, default: 8 },
      skills: [
        {
          skillName: { type: String, required: true },
          matchRule: {
            type: String,
            enum: [
              'mandatory_current_project',
              'mandatory_current_or_previous',
              'preferred_current_or_previous',
              'additional_general',
            ],
            required: true,
          },
          minYearsExperience: { type: Number, default: 1 },
          weight: { type: Number, default: 8 },
        },
      ],
    },
    decisions: [
      {
        candidateId: { type: String, required: true },
        status: { type: String, enum: ['shortlisted', 'rejected', 'pending'], default: 'pending' },
        note: { type: String },
        updatedAt: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true,
    collection: 'demo_sessions',
  }
);

export const DemoSession = mongoose.model<IDemoSession>('DemoSession', DemoSessionSchema);
