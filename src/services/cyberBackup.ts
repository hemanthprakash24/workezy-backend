import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { model, Schema } from 'mongoose';

export const CyberEncryptedBackup = model(
  'CyberEncryptedBackup',
  new Schema(
    {
      agencyId: { type: String, required: true, index: true },
      createdByUserId: { type: String, required: true },
      backupName: { type: String, required: true },
      category: {
        type: String,
        enum: ['tally', 'billing', 'gst_records', 'hr_docs', 'general'],
        default: 'tally',
      },
      algorithm: { type: String, default: 'aes-256-gcm' },
      saltHex: { type: String, required: true },
      ivHex: { type: String, required: true },
      authTagHex: { type: String, required: true },
      ciphertextBase64: { type: String, required: true },
      plaintextSha256: { type: String, required: true },
      ciphertextSha256: { type: String, required: true },
      immutable: { type: Boolean, default: true },
      isolated: { type: Boolean, default: true },
      restoreTested: { type: Boolean, default: false },
      lastRestoreVerifiedAt: { type: Date },
    },
    { timestamps: true }
  )
);

function deriveKey(passphrase: string, salt: Buffer) {
  if (!passphrase || passphrase.length < 12) {
    throw new Error('Backup encryption passphrase must be at least 12 characters.');
  }
  return scryptSync(passphrase, salt, 32);
}

export async function createEncryptedBackup(input: {
  agencyId: string;
  createdByUserId: string;
  backupName: string;
  category?: 'tally' | 'billing' | 'gst_records' | 'hr_docs' | 'general';
  plaintextPayload: string;
  passphrase: string;
}) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = deriveKey(input.passphrase, salt);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(input.plaintextPayload, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const plaintextSha256 = createHash('sha256').update(input.plaintextPayload, 'utf8').digest('hex');
  const ciphertextBase64 = encrypted.toString('base64');
  const ciphertextSha256 = createHash('sha256').update(ciphertextBase64, 'utf8').digest('hex');

  return CyberEncryptedBackup.create({
    agencyId: input.agencyId,
    createdByUserId: input.createdByUserId,
    backupName: input.backupName.trim(),
    category: input.category || 'tally',
    algorithm: 'aes-256-gcm',
    saltHex: salt.toString('hex'),
    ivHex: iv.toString('hex'),
    authTagHex: authTag.toString('hex'),
    ciphertextBase64,
    plaintextSha256,
    ciphertextSha256,
    immutable: true,
    isolated: true,
    restoreTested: false,
  });
}

export async function verifyAndRestoreBackup(input: {
  backupId: string;
  agencyId: string;
  passphrase: string;
}) {
  const doc = await CyberEncryptedBackup.findOne({ _id: input.backupId, agencyId: input.agencyId });
  if (!doc) throw new Error('Backup not found for this organization.');

  const currentCipherHash = createHash('sha256').update(doc.ciphertextBase64, 'utf8').digest('hex');
  if (currentCipherHash !== doc.ciphertextSha256) {
    throw new Error('Backup ciphertext integrity check failed.');
  }

  const key = deriveKey(input.passphrase, Buffer.from(doc.saltHex, 'hex'));
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(doc.ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(doc.authTagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(doc.ciphertextBase64, 'base64')),
    decipher.final(),
  ]).toString('utf8');

  const restoredSha256 = createHash('sha256').update(decrypted, 'utf8').digest('hex');
  if (restoredSha256 !== doc.plaintextSha256) {
    throw new Error('Restored plaintext checksum mismatch.');
  }

  doc.restoreTested = true;
  doc.lastRestoreVerifiedAt = new Date();
  await doc.save();

  return {
    verified: true,
    backupName: doc.backupName,
    category: doc.category,
    restoredSha256,
    restoredPayload: decrypted,
    restoreTestedAt: doc.lastRestoreVerifiedAt,
  };
}

export const CyberBackupSchedule = model(
  'CyberBackupSchedule',
  new Schema(
    {
      agencyId: { type: String, required: true, index: true },
      createdByUserId: { type: String, required: true },
      folderPath: { type: String, required: true },
      category: {
        type: String,
        enum: ['tally', 'billing', 'gst_records', 'hr_docs', 'general'],
        default: 'tally',
      },
      cadenceHours: { type: Number, default: 24, min: 1, max: 168 },
      retentionDays: { type: Number, default: 90, min: 7, max: 3650 },
      enabled: { type: Boolean, default: true },
      lastRunAt: { type: Date },
      lastStatus: { type: String, enum: ['PENDING', 'SUCCESS', 'FAILED'], default: 'PENDING' },
      lastError: { type: String, default: '' },
    },
    { timestamps: true }
  )
);

export function validateAuthorizedBackupFolder(folderPath: string): string {
  const clean = folderPath.trim();
  if (!clean || clean.length > 260) {
    throw new Error('Authorized backup folder path must be 1-260 characters.');
  }
  const lower = clean.toLowerCase();
  if (/(^c:\\windows|^\/etc|^\/usr|^\/bin|^\/dev|system32|scada|plc|modbus)/.test(lower)) {
    throw new Error('System, kernel, and industrial control paths cannot be targeted for backup.');
  }
  return clean;
}
