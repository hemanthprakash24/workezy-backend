import mongoose, { Schema, Document } from 'mongoose';
import { REQUIREMENT_STATUS, RequirementStatus } from '../config/constants.js';

export interface IJobRequirement extends Document {
  _id: mongoose.Types.ObjectId;
  agencyId: mongoose.Types.ObjectId;
  clientId: mongoose.Types.ObjectId;
  createdById: mongoose.Types.ObjectId;
  title: string;
  description: string;
  minExperienceYears: number;
  maxExperienceYears: number;
  location: string;
  openToRemote: boolean;
  minSalaryLPA?: number;
  maxSalaryLPA?: number;
  noticePeriodDaysMax?: number;
  employmentType: 'full_time' | 'contract' | 'any';
  openingsCount: number;
  status: RequirementStatus;
  slotId?: mongoose.Types.ObjectId;
  slotOccupiedAt?: Date;
  expiresAt?: Date;
  remindersSent: number[];
  extensionCount: number;
  lastExtendedAt?: Date;
  closureReason?: string;
  activePackageId?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const JobRequirementSchema = new Schema<IJobRequirement>(
  {
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      required: true,
      index: true,
    },
    clientId: {
      type: Schema.Types.ObjectId,
      ref: 'Client',
      required: true,
      index: true,
    },
    createdById: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    description: {
      type: String,
      required: true,
    },
    minExperienceYears: {
      type: Number,
      required: true,
      default: 0,
    },
    maxExperienceYears: {
      type: Number,
      required: true,
      default: 30,
    },
    location: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    openToRemote: {
      type: Boolean,
      default: false,
    },
    minSalaryLPA: Number,
    maxSalaryLPA: Number,
    noticePeriodDaysMax: Number,
    employmentType: {
      type: String,
      enum: ['full_time', 'contract', 'any'],
      default: 'full_time',
    },
    openingsCount: {
      type: Number,
      default: 1,
    },
    status: {
      type: String,
      enum: Object.values(REQUIREMENT_STATUS),
      default: REQUIREMENT_STATUS.DRAFT,
      index: true,
    },
    slotId: {
      type: Schema.Types.ObjectId,
      ref: 'RequirementSlot',
    },
    slotOccupiedAt: {
      type: Date,
    },
    expiresAt: {
      type: Date,
      index: true,
    },
    remindersSent: {
      type: [Number],
      default: [],
    },
    extensionCount: {
      type: Number,
      default: 0,
    },
    lastExtendedAt: {
      type: Date,
    },
    closureReason: {
      type: String,
    },
    activePackageId: {
      type: Schema.Types.ObjectId,
      ref: 'ProfilePackage',
    },
  },
  {
    timestamps: true,
  }
);

export const JobRequirement = mongoose.model<IJobRequirement>(
  'JobRequirement',
  JobRequirementSchema
);
