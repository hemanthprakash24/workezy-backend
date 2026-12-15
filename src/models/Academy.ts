import mongoose, { Schema, Document } from 'mongoose';

export interface IAcademyCourse extends Document {
  slug: string;
  title: string;
  shortDescription: string;
  overview: string;
  learningObjectives: string[];
  targetAudience: string;
  difficultyLevel: 'Beginner' | 'Intermediate' | 'All Levels';
  estimatedMinutes: number;
  priceRupees: number;
  gstRatePercent: number;
  thumbnailUrl: string;
  prerequisites: string[];
  deliveryFormat: string;
  accessValidityDays: number;
  refundEligibility: string;
  faqs: Array<{ question: string; answer: string }>;
  isPublished: boolean;
  completionThresholdPercent: number;
  passingScorePercent: number;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const AcademyCourseSchema = new Schema<IAcademyCourse>(
  {
    slug: { type: String, required: true, unique: true, index: true, trim: true, lowercase: true },
    title: { type: String, required: true, trim: true },
    shortDescription: { type: String, required: true },
    overview: { type: String, required: true },
    learningObjectives: { type: [String], default: [] },
    targetAudience: { type: String, required: true },
    difficultyLevel: { type: String, enum: ['Beginner', 'Intermediate', 'All Levels'], default: 'Beginner' },
    estimatedMinutes: { type: Number, required: true },
    priceRupees: { type: Number, required: true, min: 0 },
    gstRatePercent: { type: Number, default: 18 },
    thumbnailUrl: { type: String, default: '' },
    prerequisites: { type: [String], default: [] },
    deliveryFormat: { type: String, default: 'Self-paced text lessons, exercises & MCQ assessment' },
    accessValidityDays: { type: Number, default: 365 },
    refundEligibility: { type: String, default: 'Eligible for full refund within 7 days if less than 20% of lessons are completed and no certificate is issued.' },
    faqs: [{ question: String, answer: String }],
    isPublished: { type: Boolean, default: true, index: true },
    completionThresholdPercent: { type: Number, default: 100 },
    passingScorePercent: { type: Number, default: 70 },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export interface IAcademyModule extends Document {
  courseId: mongoose.Types.ObjectId;
  title: string;
  order: number;
}

const AcademyModuleSchema = new Schema<IAcademyModule>(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
    title: { type: String, required: true },
    order: { type: Number, required: true },
  },
  { timestamps: true }
);

export interface IAcademyLesson extends Document {
  courseId: mongoose.Types.ObjectId;
  moduleId: mongoose.Types.ObjectId;
  title: string;
  order: number;
  estimatedMinutes: number;
  isFreePreview: boolean;
  contentMarkdown: string;
  keyTakeaways: string[];
  exercisePrompt?: string;
  resourceUrl?: string;
}

const AcademyLessonSchema = new Schema<IAcademyLesson>(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
    moduleId: { type: Schema.Types.ObjectId, ref: 'AcademyModule', required: true, index: true },
    title: { type: String, required: true },
    order: { type: Number, required: true },
    estimatedMinutes: { type: Number, default: 5 },
    isFreePreview: { type: Boolean, default: false },
    contentMarkdown: { type: String, required: true },
    keyTakeaways: { type: [String], default: [] },
    exercisePrompt: { type: String },
    resourceUrl: { type: String },
  },
  { timestamps: true }
);

export interface IAcademyAssessment extends Document {
  courseId: mongoose.Types.ObjectId;
  title: string;
  passingScorePercent: number;
  questions: Array<{
    questionId: string;
    prompt: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  }>;
}

const AcademyAssessmentSchema = new Schema<IAcademyAssessment>(
  {
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, unique: true },
    title: { type: String, required: true },
    passingScorePercent: { type: Number, default: 70 },
    questions: [
      {
        questionId: { type: String, required: true },
        prompt: { type: String, required: true },
        options: { type: [String], required: true },
        correctIndex: { type: Number, required: true },
        explanation: { type: String, default: '' },
      },
    ],
  },
  { timestamps: true }
);

export interface IAcademyEnrollment extends Document {
  userId: mongoose.Types.ObjectId;
  courseId: mongoose.Types.ObjectId;
  paymentId?: string;
  orderId?: string;
  enrollmentType: 'paid' | 'complimentary';
  status: 'active' | 'refunded' | 'revoked';
  enrolledAt: Date;
  expiresAt?: Date;
}

const AcademyEnrollmentSchema = new Schema<IAcademyEnrollment>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true, index: true },
    paymentId: { type: String },
    orderId: { type: String },
    enrollmentType: { type: String, enum: ['paid', 'complimentary'], default: 'paid' },
    status: { type: String, enum: ['active', 'refunded', 'revoked'], default: 'active', index: true },
    enrolledAt: { type: Date, default: () => new Date() },
    expiresAt: { type: Date },
  },
  { timestamps: true }
);
AcademyEnrollmentSchema.index({ userId: 1, courseId: 1 }, { unique: true });

export interface IAcademyProgress extends Document {
  userId: mongoose.Types.ObjectId;
  courseId: mongoose.Types.ObjectId;
  completedLessonIds: string[];
  lastLessonId?: string;
  progressPercent: number;
  assessmentScore?: number;
  assessmentPassed: boolean;
  assessmentAttempts: number;
  completedAt?: Date;
}

const AcademyProgressSchema = new Schema<IAcademyProgress>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true },
    completedLessonIds: { type: [String], default: [] },
    lastLessonId: { type: String },
    progressPercent: { type: Number, default: 0 },
    assessmentScore: { type: Number },
    assessmentPassed: { type: Boolean, default: false },
    assessmentAttempts: { type: Number, default: 0 },
    completedAt: { type: Date },
  },
  { timestamps: true }
);
AcademyProgressSchema.index({ userId: 1, courseId: 1 }, { unique: true });

export interface IAcademyCertificate extends Document {
  certificateId: string;
  userId: mongoose.Types.ObjectId;
  courseId: mongoose.Types.ObjectId;
  learnerName: string;
  courseTitle: string;
  issuedAt: Date;
  verificationUrl: string;
}

const AcademyCertificateSchema = new Schema<IAcademyCertificate>(
  {
    certificateId: { type: String, required: true, unique: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    courseId: { type: Schema.Types.ObjectId, ref: 'AcademyCourse', required: true },
    learnerName: { type: String, required: true },
    courseTitle: { type: String, required: true },
    issuedAt: { type: Date, default: () => new Date() },
    verificationUrl: { type: String, required: true },
  },
  { timestamps: true }
);
AcademyCertificateSchema.index({ userId: 1, courseId: 1 }, { unique: true });

export const AcademyCourse =
  mongoose.models.AcademyCourse || mongoose.model<IAcademyCourse>('AcademyCourse', AcademyCourseSchema);
export const AcademyModule =
  mongoose.models.AcademyModule || mongoose.model<IAcademyModule>('AcademyModule', AcademyModuleSchema);
export const AcademyLesson =
  mongoose.models.AcademyLesson || mongoose.model<IAcademyLesson>('AcademyLesson', AcademyLessonSchema);
export const AcademyAssessment =
  mongoose.models.AcademyAssessment || mongoose.model<IAcademyAssessment>('AcademyAssessment', AcademyAssessmentSchema);
export const AcademyEnrollment =
  mongoose.models.AcademyEnrollment || mongoose.model<IAcademyEnrollment>('AcademyEnrollment', AcademyEnrollmentSchema);
export const AcademyProgress =
  mongoose.models.AcademyProgress || mongoose.model<IAcademyProgress>('AcademyProgress', AcademyProgressSchema);
export const AcademyCertificate =
  mongoose.models.AcademyCertificate || mongoose.model<IAcademyCertificate>('AcademyCertificate', AcademyCertificateSchema);
