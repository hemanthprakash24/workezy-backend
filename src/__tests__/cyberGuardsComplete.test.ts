import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import {
  CyberFinancialIdentifier,
  analyzeVoiceAndDeepfakeRisk,
  hashFinancialIdentifier,
  validateSupplierBankFormat,
} from '../services/cyberFinancialIntel.js';
import { generateCloudflareFreeEdgePolicy } from '../services/cyberWebGuard.js';
import { validateGstInvoiceDeterministically } from '../services/cyberDocumentGuard.js';
import {
  SECURITY_EVENT_TYPES,
  deviceEventSchema,
  ingestDeviceSecurityEvent,
} from '../services/cyberTelemetryAndCso.js';

const GSTIN_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

function makeValidGstin(prefix14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const cp = GSTIN_ALPHABET.indexOf(prefix14[i]);
    const factor = i % 2 === 0 ? 1 : 2;
    const product = cp * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const checkCp = (36 - (sum % 36)) % 36;
  return `${prefix14}${GSTIN_ALPHABET[checkCp]}`;
}

let mongod: MongoMemoryServer;

describe('Cyber Guards Complete (FG-007, DG-005, DG-008, Telemetry Event Types)', () => {
  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri());
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongod.stop();
  });

  describe('FG-007: validateSupplierBankFormat', () => {
    it('validates correct IFSC and 9..18 digit account number and states live verification is external', async () => {
      const res = await validateSupplierBankFormat({
        ifsc: 'hdfc0001234',
        accountNumber: '123456789012',
        supplierName: 'Acme Supplies Pvt Ltd',
      });

      expect(res.validFormat).toBe(true);
      expect(res.ifscValid).toBe(true);
      expect(res.accountNumberValid).toBe(true);
      expect(res.flagged).toBe(false);
      expect(res.normalizedIfsc).toBe('HDFC0001234');
      expect(res.bankCode).toBe('HDFC');
      expect(res.livePennyDropVerified).toBe(false);
      expect(res.liveNpciVerified).toBe(false);
      expect(res.summary.toLowerCase()).toContain('external');
      expect(res.summary.toLowerCase()).toContain('penny-drop');
    });

    it('rejects invalid IFSC and out-of-range account numbers', async () => {
      const badIfsc = await validateSupplierBankFormat({
        ifsc: 'HDFC1001234', // 5th char is not 0
        accountNumber: '1234567890',
      });
      expect(badIfsc.ifscValid).toBe(false);
      expect(badIfsc.validFormat).toBe(false);

      const shortAcc = await validateSupplierBankFormat({
        ifsc: 'SBIN0004321',
        accountNumber: '12345678', // 8 digits (<9)
      });
      expect(shortAcc.accountNumberValid).toBe(false);
      expect(shortAcc.validFormat).toBe(false);

      const longAcc = await validateSupplierBankFormat({
        ifsc: 'SBIN0004321',
        accountNumber: '1234567890123456789', // 19 digits (>18)
      });
      expect(longAcc.accountNumberValid).toBe(false);
      expect(longAcc.validFormat).toBe(false);
    });

    it('flags bank_account present in CyberFinancialIdentifier risk intel', async () => {
      const riskyAccount = '998877665544';
      await CyberFinancialIdentifier.create({
        identifierHash: hashFinancialIdentifier('bank_account', riskyAccount),
        identifierType: 'bank_account',
        maskedLabel: '99***44',
        sourceProvenance: 'i4c_partner_feed',
        confidenceLevel: 'high',
        reviewStatus: 'confirmed_fraud',
        reasonSummary: 'Mule account reported in vendor impersonation case',
        expiresAt: new Date(Date.now() + 86_400_000),
      });

      const res = await validateSupplierBankFormat({
        ifsc: 'ICIC0000123',
        accountNumber: riskyAccount,
      });

      expect(res.validFormat).toBe(true);
      expect(res.flagged).toBe(true);
      expect(res.riskMatch).not.toBeNull();
      expect(res.riskMatch?.reviewStatus).toBe('confirmed_fraud');
      expect(res.livePennyDropVerified).toBe(false);
    });
  });

  describe('DG-005 & DG-008: validateGstInvoiceDeterministically', () => {
    const validSupplierGstin = makeValidGstin('27AAPFU0939F1Z');
    const validBuyerGstin = makeValidGstin('29ABCDE1234F1Z');

    it('passes valid GSTINs (state 01..38, PAN, mod-36 check digit) and valid tax math', () => {
      const res = validateGstInvoiceDeterministically({
        supplierGstin: validSupplierGstin,
        buyerGstin: validBuyerGstin,
        invoiceNumber: 'INV-2026-001',
        subtotal: 10000,
        taxAmount: 1800,
        totalAmount: 11800,
      });

      expect(res.valid).toBe(true);
      expect(res.supplierGstinValid).toBe(true);
      expect(res.buyerGstinValid).toBe(true);
      expect(res.mathValid).toBe(true);
      expect(res.anomalies).toHaveLength(0);
      expect(res.stateCode).toBe('27');
      expect(res.pan).toBe('AAPFU0939F');
      expect(res.liveGstnVerified).toBe(false);
      expect(res.summary.toLowerCase()).toContain('gstn');
      expect(res.summary.toLowerCase()).toContain('external');
    });

    it('flags invalid state code, invalid mod-36 check digit, and math mismatch', () => {
      const badStateGstin = makeValidGstin('39AAPFU0939F1Z');
      const resBadState = validateGstInvoiceDeterministically({
        supplierGstin: badStateGstin,
        invoiceNumber: 'INV-2026-002',
        subtotal: 1000,
        taxAmount: 180,
        totalAmount: 1180,
      });
      expect(resBadState.valid).toBe(false);
      expect(resBadState.supplierGstinValid).toBe(false);
      expect(resBadState.anomalies.some((a) => a.includes('state code'))).toBe(true);

      const wrongCheckChar = validSupplierGstin[14] === 'A' ? 'B' : 'A';
      const badCheckGstin = `${validSupplierGstin.slice(0, 14)}${wrongCheckChar}`;
      const resBadCheck = validateGstInvoiceDeterministically({
        supplierGstin: badCheckGstin,
        invoiceNumber: 'INV-2026-003',
        subtotal: 1000,
        taxAmount: 180,
        totalAmount: 1180,
      });
      expect(resBadCheck.valid).toBe(false);
      expect(resBadCheck.supplierGstinValid).toBe(false);
      expect(resBadCheck.anomalies.some((a) => a.includes('mod-36 check digit'))).toBe(true);

      const resBadMath = validateGstInvoiceDeterministically({
        supplierGstin: validSupplierGstin,
        invoiceNumber: 'INV-2026-004',
        subtotal: 1000,
        taxAmount: 180,
        totalAmount: 1500,
      });
      expect(resBadMath.valid).toBe(false);
      expect(resBadMath.mathValid).toBe(false);
      expect(resBadMath.anomalies.some((a) => a.includes('math mismatch'))).toBe(true);
    });

    it('flags self-invoicing when supplier and buyer GSTIN match', () => {
      const res = validateGstInvoiceDeterministically({
        supplierGstin: validSupplierGstin,
        buyerGstin: validSupplierGstin,
        invoiceNumber: 'INV-2026-005',
        subtotal: 500,
        taxAmount: 90,
        totalAmount: 590,
      });
      expect(res.valid).toBe(false);
      expect(res.anomalies.some((a) => a.includes('identical'))).toBe(true);
    });
  });

  describe('Telemetry SECURITY_EVENT_TYPES expansion', () => {
    const requiredNewEventTypes = [
      'dns_hijack_risk',
      'browser_extension_risk',
      'network_anomaly',
      'trojan_suspicious_process',
      'cryptojacking_risk',
      'botnet_outbound_risk',
    ] as const;

    it('includes all required network and endpoint security event types', () => {
      for (const eventType of requiredNewEventTypes) {
        expect(SECURITY_EVENT_TYPES).toContain(eventType);
        const parsed = deviceEventSchema.parse({
          eventType,
          severity: 'high',
          detectionSource: 'CYBER_THAD_HEURISTIC',
          title: `Detected ${eventType}`,
        });
        expect(parsed.eventType).toBe(eventType);
      }
    });

    it('ingests new security event types via ingestDeviceSecurityEvent', async () => {
      const res = await ingestDeviceSecurityEvent('cust-test-1', 'dev-test-1', {
        eventType: 'cryptojacking_risk',
        severity: 'high',
        detectionSource: 'CYBER_THAD_HEURISTIC',
        title: 'Sustained high CPU Stratum mining traffic detected',
        processName: 'xmrig.exe',
      });
      expect(res.deduplicated).toBe(false);
      expect(res.event.eventType).toBe('cryptojacking_risk');
      expect(res.event.severity).toBe('high');
    });
  });

  describe('SC-015, SC-016 & WG-007..009: Zero-Cost Voice/Deepfake & Cloudflare Free Guards', () => {
    it('flags synthetic voice-cloning & deepfake video coercion accurately (SC-015, SC-016)', () => {
      const res = analyzeVoiceAndDeepfakeRisk({
        transcriptOrNotes: 'Urgent CBI digital arrest video call, keep secret, robotic cloned voice demanding transfer',
        claimedIdentity: 'CBI Officer',
        mediaChannel: 'video_call',
        lipSyncMismatch: true,
        roboticCadence: true,
        requestsSecrecyOrUrgentTransfer: true,
      });
      expect(res.riskLevel).toBe('CRITICAL');
      expect(res.riskScore).toBe(100);
      expect(res.indicators.length).toBeGreaterThanOrEqual(4);
      expect(res.liveStreamInterceptionAvailable).toBe(false);
    });

    it('generates zero-cost Cloudflare Free WAF/Bot/DDoS policy and detects cf-ray (WG-007..009)', () => {
      const res = generateCloudflareFreeEdgePolicy({
        domain: 'www.workezzy.co.in',
        authorizedDomains: ['www.workezzy.co.in'],
        headers: { 'cf-ray': '8f123abc-MAA', 'strict-transport-security': 'max-age=31536000' },
      });
      expect(res.cloudflareFreeEligible).toBe(true);
      expect(res.edgeProxyActive).toBe(true);
      expect(res.recommendedFreeControls).toHaveLength(3);
    });
  });
});
