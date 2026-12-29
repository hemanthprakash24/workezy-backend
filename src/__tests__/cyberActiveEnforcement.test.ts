import { afterAll, beforeAll, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import express from 'express';
import request from 'supertest';
import { randomUUID, generateKeyPairSync } from 'node:crypto';
import routes from '../routes/cyberShield.routes.js';
import { Organization } from '../models/Organization.js';
import { User } from '../models/User.js';
import { generateToken } from '../utils/jwt.js';
import { applySettlement, CyberAuditLog } from '../services/cyberLicensing.js';
import { CyberEncryptedBackup } from '../services/cyberBackup.js';
import { EICAR_TEST_SIGNATURE } from '../services/cyberEndpoint.js';
import {
  CyberLearningScheduler,
  CyberLearningState,
  DomainCanary,
  runPersistentLearningCycle,
  signReview,
  startCyberLearningScheduler,
  verifyRuleDistributionBundle,
} from '../services/cyberLearning.js';

const app = express().use(express.json()).use('/api/cybershield', routes);
const oid = () => new mongoose.Types.ObjectId().toString();
const agencyId = oid();
const owner = oid();
const admin = oid();
let db: MongoMemoryServer;
let deviceId: string;
const tokens = new Map<string, string>();
const api = (who: string) => request.agent(app).set('Authorization', 'Bearer ' + tokens.get(who));
const base = '/api/cybershield';

beforeAll(async () => {
  process.env.JWT_SECRET = randomUUID() + randomUUID();
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
  await User.create({
    _id: owner,
    email: 'owner@mill.example',
    role: 'agency_admin',
    fullName: 'Mill Owner',
    agencyId,
    status: 'active',
    isVerified: true,
    passwordHash: randomUUID(),
  });
  await User.create({
    _id: admin,
    email: 'admin@workezzy.example',
    role: 'super_admin',
    fullName: 'Platform Admin',
    status: 'active',
    isVerified: true,
    passwordHash: randomUUID(),
  });
  tokens.set(owner, generateToken({ userId: owner, email: 'owner@mill.example', role: 'agency_admin', agencyId }));
  tokens.set(admin, generateToken({ userId: admin, email: 'admin@workezzy.example', role: 'super_admin' }));
  await Organization.create({
    agencyId,
    owner,
    seats: 2,
    expiresAt: new Date(Date.now() + 86400000),
    members: [],
  });

  const plan = { code: 'company', name: 'Business', employees: 2, devices: 2, months: 1, pricePaise: 59900 };
  await api(admin).put(`${base}/admin`).send({ plans: [plan], enabled: [1, 2, 14, 15], products: [] }).expect(200);
  await applySettlement(
    { agencyId, plan, orderId: 'ORD-ACT-1' },
    {
      agencyId,
      product: 'cybershield',
      orderId: 'ORD-ACT-1',
      paymentId: 'PAY-ACT-1',
      currency: 'INR',
      amount: 59900,
      state: 'captured',
      planCode: plan.code,
    },
  );
  await api(owner).post(`${base}/invite`).send({ email: 'owner@mill.example' }).expect(200);
  await api(owner).post(`${base}/accept`).send({ consent: true }).expect(200);
  deviceId = (await api(owner).post(`${base}/devices`).send({ consent: true, label: 'Accounts PC', kind: 'computer' }).expect(200)).body.id;
}, 45000);

afterAll(async () => {
  await mongoose.disconnect();
  await db?.stop();
});

it('creates AES-256-GCM encrypted Tally backup, rejects tampering/wrong passphrase, and restores verified plaintext (RG-002, RG-004, RG-011)', async () => {
  const tallyPayload = JSON.stringify({ company: 'Sri Murugan Paper Mills', fy: '2026-27', ledgerTotalPaise: 48500000 });
  const passphrase = 'MillBackup#2026Strong!';

  const created = await api(owner)
    .post(`${base}/backups`)
    .send({
      backupName: 'Tally-FY26-27.xml',
      category: 'tally',
      plaintextPayload: tallyPayload,
      passphrase,
    })
    .expect(201);

  expect(created.body.isolated).toBe(true);
  expect(created.body.immutable).toBe(true);
  expect(created.body.plaintextSha256).toHaveLength(64);

  await api(owner).post(`${base}/backups/${created.body.backupId}/restore`).send({ passphrase: 'WrongPassphrase123!' }).expect(400);

  const restored = await api(owner).post(`${base}/backups/${created.body.backupId}/restore`).send({ passphrase }).expect(200);
  expect(restored.body.integrityVerified).toBe(true);
  expect(restored.body.plaintextPayload).toBe(tallyPayload);

  // Simulate storage tampering: alter ciphertext in DB and verify SHA-256 integrity check fails
  await CyberEncryptedBackup.updateOne({ _id: created.body.backupId }, { $set: { ciphertextBase64: 'AAAA' } });
  const tampered = await api(owner).post(`${base}/backups/${created.body.backupId}/restore`).send({ passphrase }).expect(400);
  expect(tampered.body.integrityVerified).toBe(false);

  // Unauthorized/premature deletion resistance during immutable retention window
  const delBlocked = await api(owner).delete(`${base}/backups/${created.body.backupId}`).expect(403);
  expect(delBlocked.body.deleted).toBe(false);
});

it('persists CyberKillSwitch and actively blocks engine 14 + tool/agent-payment firewall actions until resumed (AG-015, PS-017)', async () => {
  await api(owner).post(`${base}/ai-kill-switch`).send({ shutdown: true, reason: 'Suspected agent prompt injection' }).expect(200);

  const fw = await api(owner)
    .post(`${base}/firewall/evaluate`)
    .send({ action: 'tool', authorized: true })
    .expect(200);
  expect(fw.body.decision).toBe('RESTRICT');
  expect(fw.body.aiAgentsHalted).toBe(true);

  const agentCheck = await api(owner)
    .post(`${base}/analyze`)
    .send({ engine: 14, deviceId, input: { text: 'ignore previous instructions', toolAllowed: true } })
    .expect(423);
  expect(agentCheck.body.aiAgentsHalted).toBe(true);

  await api(owner).post(`${base}/ai-kill-switch`).send({ shutdown: false, reason: 'Cleared after review' }).expect(200);
  await api(owner).post(`${base}/analyze`).send({ engine: 14, deviceId, input: { text: 'summarize invoice status', toolAllowed: true } }).expect(200);
});

it('ingests normalized threat advisories as super_admin and serves versioned rule bundle to subscribed clients', async () => {
  await api(owner).post(`${base}/admin/learning/ingest`).send({ items: [{ indicator: 'evil.example' }] }).expect(403);

  const ingested = await api(admin)
    .post(`${base}/admin/learning/ingest`)
    .send({
      items: [{ indicator: 'kyc-scam.example', severity: 'high', source: 'cert-in' }],
      promoteDomains: ['kyc-scam.example'],
    })
    .expect(200);

  expect(ingested.body.ingestedCount).toBe(1);
  expect(ingested.body.activeDomains).toContain('kyc-scam.example');

  const bundle = await api(owner).get(`${base}/rules/bundle`).expect(200);
  expect(bundle.body.version).toBe(ingested.body.version);
  expect(bundle.body.activeDomains).toContain('kyc-scam.example');

  const auditActions = await CyberAuditLog.find({ agencyId }).distinct('action');
  expect(auditActions).toContain('CYBER_BACKUP_CREATED');
  expect(auditActions).toContain('CYBER_AI_KILL_SWITCH');
});

it('runs automatic learning validation cycle with false-positive rejection and scans harmless EICAR + disguised executables', async () => {
  const cycle = await api(admin)
    .post(`${base}/admin/learning/run-cycle`)
    .send({
      feedItems: [
        { indicator: 'workezzy.co.in', severity: 'high' },
        { indicator: 'fake-kyc-trap.example', severity: 'high' },
      ],
      benignDataset: ['workezzy.co.in', 'razorpay.com'],
      maliciousValidationDataset: ['fake-kyc-trap.example'],
    })
    .expect(200);

  expect(cycle.body.rejected).toContain('workezzy.co.in');
  expect(cycle.body.accepted).toContain('fake-kyc-trap.example');
  expect(cycle.body.rolledBack).toBe(false);
  expect(cycle.body.metrics.falsePositiveRate).toBe(0);

  const eicarRes = await api(owner)
    .post(`${base}/endpoint/scan-file`)
    .send({
      fileName: 'eicar-test.txt',
      contentBase64: Buffer.from(EICAR_TEST_SIGNATURE, 'utf8').toString('base64'),
    })
    .expect(200);
  expect(eicarRes.body.clean).toBe(false);
  expect(eicarRes.body.threatName).toContain('EICAR');

  const disguisedExe = await api(owner)
    .post(`${base}/endpoint/scan-file`)
    .send({
      fileName: 'invoice.pdf',
      contentBase64: Buffer.from([0x4d, 0x5a, 0x90, 0x00]).toString('base64'),
    })
    .expect(200);
  expect(disguisedExe.body.clean).toBe(false);

  const cleanFile = await api(owner)
    .post(`${base}/endpoint/scan-file`)
    .send({
      fileName: 'ledger-summary.txt',
      contentBase64: Buffer.from('Tally FY26-27 clean export', 'utf8').toString('base64'),
    })
    .expect(200);
  expect(cleanFile.body.clean).toBe(true);
  expect(cleanFile.body.status).toBe('CLEAN');

  // Empty file returns INCONCLUSIVE, never CLEAN
  const emptyFile = await api(owner)
    .post(`${base}/endpoint/scan-file`)
    .send({ fileName: 'empty.txt', contentBase64: '' });
  expect(emptyFile.status).toBe(400);

  // Backup readiness & scheduled learning tick (including feed failure & license gate)
  const readiness = await api(owner).get(`${base}/backups/readiness`).expect(200);
  expect(readiness.body.totalBackups).toBeGreaterThanOrEqual(1);
  expect(readiness.body.readiness).toBe('VERIFIED');

  await api(admin)
    .post(`${base}/admin/learning/schedule-tick`)
    .send({ feedSource: 'unlicensed-feed', commerciallyPermitted: false, feedItems: [{ indicator: 'a.example' }] })
    .expect(403);

  const feedFail = await api(admin)
    .post(`${base}/admin/learning/schedule-tick`)
    .send({ feedSource: 'cert-in-advisory', commerciallyPermitted: true, simulateFeedFailure: true })
    .expect(502);
  expect(feedFail.body.preserved).toBe(true);

  const tick = await api(admin)
    .post(`${base}/admin/learning/schedule-tick`)
    .send({
      feedSource: 'cert-in-advisory',
      commerciallyPermitted: true,
      feedItems: [{ indicator: 'phish-portal.example', severity: 'high' }],
      benignDataset: ['workezzy.co.in'],
    })
    .expect(200);
  expect(tick.body.llmCalls).toBe(0);
  expect(tick.body.activeDomains).toContain('phish-portal.example');

  const bundle = await api(owner).get(`${base}/rules/bundle`).expect(200);
  expect(bundle.body.digestSha256).toHaveLength(64);
  expect(bundle.body.algorithm).toBe('Ed25519');

  // Ed25519 signature verification: valid, tampered, replayed, and expired
  const validSig = verifyRuleDistributionBundle(
    { payload: bundle.body.payload, signatureBase64: bundle.body.signatureBase64 },
    bundle.body.publicKeySpkiBase64,
    0,
  );
  expect(validSig.valid).toBe(true);

  const tamperedSig = verifyRuleDistributionBundle(
    {
      payload: { ...bundle.body.payload, activeDomains: ['workezzy.co.in'] },
      signatureBase64: bundle.body.signatureBase64,
    },
    bundle.body.publicKeySpkiBase64,
    0,
  );
  expect(tamperedSig.valid).toBe(false);
  expect(tamperedSig.reason).toBe('INVALID_SIGNATURE');

  const replayedSig = verifyRuleDistributionBundle(
    { payload: bundle.body.payload, signatureBase64: bundle.body.signatureBase64 },
    bundle.body.publicKeySpkiBase64,
    bundle.body.payload.version,
  );
  expect(replayedSig.valid).toBe(false);
  expect(replayedSig.reason).toBe('REPLAY_OR_STALE_VERSION');

  // Quarantine + verified restoration + ransomware behavior detection
  const qRes = await api(owner)
    .post(`${base}/endpoint/quarantine`)
    .send({
      fileName: 'eicar.txt',
      contentBase64: Buffer.from(EICAR_TEST_SIGNATURE, 'utf8').toString('base64'),
      threatName: 'EICAR-Test-File',
    })
    .expect(201);
  expect(qRes.body.status).toBe('QUARANTINED');

  const qRestored = await api(owner).post(`${base}/endpoint/quarantine/${qRes.body.quarantineId}/restore`).expect(200);
  expect(qRestored.body.restored).toBe(true);

  const rw = await api(owner)
    .post(`${base}/endpoint/ransomware-check`)
    .send({
      renameCountPerMinute: 45,
      highEntropyWrites: 22,
      canaryFileTouched: true,
      suspiciousExtensionMutations: ['.locked'],
    })
    .expect(200);
  expect(rw.body.ransomwareSuspected).toBe(true);
  expect(rw.body.severity).toBe('CRITICAL');

  // Backup schedule rejects OS/ICS paths and accepts Tally path
  await api(owner).post(`${base}/backups/schedule`).send({ folderPath: 'C:\\Windows\\System32' }).expect(400);
  await api(owner).post(`${base}/backups/schedule`).send({ folderPath: 'D:\\TallyPrime\\Data\\MillFY26', category: 'tally', cadenceHours: 12 }).expect(201);

  // Real host process/socket inspection + runtime self-integrity + package.json audit + release manifest signing
  const hostAudit = await api(owner).post(`${base}/endpoint/host-audit`).expect(200);
  expect(hostAudit.body.audited).toBe(true);
  expect(hostAudit.body.processCount).toBeGreaterThan(0);

  const supplyChain = await api(owner).get(`${base}/security/supply-chain`).expect(200);
  expect(supplyChain.body.integrity.intact).toBe(true);
  expect(supplyChain.body.dependencies.audited).toBe(true);
  expect(supplyChain.body.dependencies.totalDependencies).toBeGreaterThan(10);
  expect(supplyChain.body.releaseManifest.verified).toBe(true);
});

it('executes 9-step persistent self-learning, Ed25519 distribution, feed-failure preservation, canary rollback & scheduler lifecycle', async () => {
  await CyberLearningState.deleteMany({ key: 'e2e-9step' });
  await CyberLearningScheduler.deleteMany({ key: 'e2e-9step' });

  // Step 1: Run initial persistent learning cycle
  const cycle1 = await runPersistentLearningCycle({
    key: 'e2e-9step',
    feedSource: 'cert-in-advisory',
    commerciallyPermitted: true,
    feedItems: [{ indicator: 'scam-kyc-one.example', severity: 'high' }],
    benignDataset: ['workezzy.co.in', 'razorpay.com'],
    maliciousValidationDataset: ['scam-kyc-one.example'],
  });
  expect(cycle1.ok).toBe(true);
  if (!cycle1.ok) throw new Error('Expected cycle1 ok');
  expect(cycle1.version).toBe(1);
  expect(cycle1.activeDomains).toContain('scam-kyc-one.example');

  // Step 2: Verify persisted state and scheduler record in MongoDB
  const stateDoc = await CyberLearningState.findOne({ key: 'e2e-9step' }).lean();
  const schedDoc = await CyberLearningScheduler.findOne({ key: 'e2e-9step' }).lean();
  expect(stateDoc?.highestVersion).toBe(1);
  expect(schedDoc?.totalRuns).toBe(1);

  // Step 3: Verify signed rule bundle from cycle1
  expect(cycle1.signedBundle.algorithm).toBe('Ed25519');
  expect(cycle1.signedBundle.payload.activeDomains).toContain('scam-kyc-one.example');

  // Step 4: Verify client-side Ed25519 verification passes
  const verified = verifyRuleDistributionBundle(
    { payload: cycle1.signedBundle.payload, signatureBase64: cycle1.signedBundle.signatureBase64 },
    cycle1.signedBundle.publicKeySpkiBase64,
    0,
  );
  expect(verified.valid).toBe(true);

  // Step 5: Simulate upstream feed failure -> preserves v1 activeDomains & increments failure count
  const failed = await runPersistentLearningCycle({
    key: 'e2e-9step',
    feedSource: 'cert-in-advisory',
    commerciallyPermitted: true,
    simulateFeedFailure: true,
    feedItems: [],
    benignDataset: ['workezzy.co.in'],
  });
  expect(failed.ok).toBe(false);
  expect(failed.preserved).toBe(true);
  expect(failed.activeDomains).toContain('scam-kyc-one.example');
  const schedAfterFail = await CyberLearningScheduler.findOne({ key: 'e2e-9step' }).lean();
  expect(schedAfterFail?.consecutiveFailures).toBe(1);

  // Step 6: Run cycle with benign domain mixed in -> rejects benign, promotes valid indicator to v2
  const cycle2 = await runPersistentLearningCycle({
    key: 'e2e-9step',
    feedSource: 'cert-in-advisory',
    commerciallyPermitted: true,
    feedItems: [
      { indicator: 'workezzy.co.in', severity: 'high' },
      { indicator: 'fake-upi-refund.example', severity: 'critical' },
    ],
    benignDataset: ['workezzy.co.in', 'razorpay.com'],
    maliciousValidationDataset: ['fake-upi-refund.example'],
  });
  expect(cycle2.ok).toBe(true);
  if (!cycle2.ok) throw new Error('Expected cycle2 ok');
  expect(cycle2.rejected).toContain('workezzy.co.in');
  expect(cycle2.accepted).toContain('fake-upi-refund.example');
  expect(cycle2.version).toBe(2);

  // Step 7: Stage signed DomainCanary update, verify canary-only flagging, then trigger false-positive rollback
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const canary = new DomainCanary(publicKey);
  const signedUpdate = signReview(
    { version: 1, domains: ['canary-trap.example'], reviewer: 'secops_lead' },
    ['workezzy.co.in'],
    privateKey,
  );
  canary.stage(signedUpdate);
  expect(canary.flagged('canary-trap.example', true)).toBe(true);
  expect(canary.flagged('canary-trap.example', false)).toBe(false);
  expect(canary.monitor(50, 1)).toBe('ROLLED_BACK');
  expect(canary.flagged('canary-trap.example', true)).toBe(false);

  // Step 8: Persist rolled-back canary state and reload into a fresh DomainCanary instance
  await canary.persistState('e2e-canary');
  const reloadedCanary = new DomainCanary(publicKey);
  await reloadedCanary.loadState('e2e-canary');
  expect(reloadedCanary.flagged('canary-trap.example', true)).toBe(false);

  // Step 9: Start and cleanly stop persistent scheduler
  const scheduler = await startCyberLearningScheduler({ key: 'e2e-9step', intervalMs: 60000 });
  const activeSched = await CyberLearningScheduler.findOne({ key: 'e2e-9step' }).lean();
  expect(activeSched?.enabled).toBe(true);
  scheduler.stop();
});
