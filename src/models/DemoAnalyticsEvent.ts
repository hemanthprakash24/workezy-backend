import mongoose, { Schema, Document } from 'mongoose';

export interface IDemoAnalyticsEvent extends Document {
  demoSessionId: string;
  eventType:
    | 'session_started'
    | 'session_reset'
    | 'jd_analyzed'
    | 'matching_run'
    | 'walkthrough_completed'
    | 'lead_submitted';
  metadata?: Record<string, any>;
  createdAt: Date;
}

const DemoAnalyticsEventSchema = new Schema<IDemoAnalyticsEvent>(
  {
    demoSessionId: { type: String, required: true, index: true },
    eventType: {
      type: String,
      enum: [
        'session_started',
        'session_reset',
        'jd_analyzed',
        'matching_run',
        'walkthrough_completed',
        'lead_submitted',
      ],
      required: true,
      index: true,
    },
    metadata: { type: Schema.Types.Mixed },
  },
  {
    timestamps: true,
    collection: 'demo_analytics_events',
  }
);

export const DemoAnalyticsEvent = mongoose.model<IDemoAnalyticsEvent>(
  'DemoAnalyticsEvent',
  DemoAnalyticsEventSchema
);
