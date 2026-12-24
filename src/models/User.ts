import mongoose, { Schema, Document } from 'mongoose';
import { ROLES, UserRole } from '../config/constants.js';

export interface IUser extends Document {
  _id: mongoose.Types.ObjectId;
  email: string;
  phone?: string;
  passwordHash?: string;
  fullName: string;
  role: UserRole;
  agencyId?: mongoose.Types.ObjectId;
  isVerified: boolean;
  otpCode?: string;
  otpExpiresAt?: Date;
  otpAttempts?: number;
  otpLastSentAt?: Date;
  resetTokenHash?: string;
  resetTokenExpiresAt?: Date;
  resetTokenAttempts?: number;
  resetLastSentAt?: Date;
  resetAuthTokenHash?: string;
  resetAuthExpiresAt?: Date;
  resetAuthPurpose?: string;
  status: 'active' | 'suspended';
  tokenVersion: number;
  failedLoginAttempts: number;
  loginLockUntil?: Date;
  lastLoginAt?: Date;
  notificationPreferences?: {
    applicationEmails: 'immediate' | 'daily_summary' | 'disabled';
  };
  createdAt: Date;
  updatedAt: Date;
}

const UserSchema = new Schema<IUser>(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    phone: {
      type: String,
      trim: true,
      sparse: true,
    },
    passwordHash: {
      type: String,
    },
    fullName: {
      type: String,
      required: true,
      trim: true,
    },
    role: {
      type: String,
      enum: Object.values(ROLES),
      required: true,
      default: ROLES.CANDIDATE,
      index: true,
    },
    agencyId: {
      type: Schema.Types.ObjectId,
      ref: 'Agency',
      index: true,
    },
    isVerified: {
      type: Boolean,
      default: false,
    },
    otpCode: {
      type: String,
    },
    otpExpiresAt: {
      type: Date,
    },
    otpAttempts: {
      type: Number,
      default: 0,
    },
    otpLastSentAt: {
      type: Date,
    },
    resetTokenHash: {
      type: String,
    },
    resetTokenExpiresAt: {
      type: Date,
    },
    resetTokenAttempts: {
      type: Number,
      default: 0,
    },
    resetLastSentAt: {
      type: Date,
    },
    resetAuthTokenHash: {
      type: String,
    },
    resetAuthExpiresAt: {
      type: Date,
    },
    resetAuthPurpose: {
      type: String,
    },
    status: {
      type: String,
      enum: ['active', 'suspended'],
      default: 'active',
      index: true,
    },
    tokenVersion: {
      type: Number,
      default: 0,
    },
    failedLoginAttempts: {
      type: Number,
      default: 0,
    },
    loginLockUntil: {
      type: Date,
    },
    lastLoginAt: {
      type: Date,
    },
    notificationPreferences: {
      applicationEmails: {
        type: String,
        enum: ['immediate', 'daily_summary', 'disabled'],
        default: 'immediate',
      },
    },
  },
  {
    timestamps: true,
  }
);

export const User = mongoose.model<IUser>('User', UserSchema);
