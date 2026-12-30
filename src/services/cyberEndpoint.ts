import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { model, Schema } from 'mongoose';

const execFileAsync = promisify(execFile);

export const EICAR_TEST_SIGNATURE =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export type MalwareScanStatus =
  | 'CLEAN'
  | 'THREAT_DETECTED'
  | 'SCAN_FAILED'
  | 'SCANNER_UNAVAILABLE'
  | 'INCONCLUSIVE';

export interface EndpointScanResult {
  status: MalwareScanStatus;
  clean: boolean;
  engine: string;
  sha256: string;
  threatName: string | null;
  defenderCliAvailable: boolean;
  defenderExitCode: number | null;
  findings: string[];
}

export function getDefenderCliPath(): string | null {
  if (process.platform !== 'win32') return null;
  const candidate = path.join(
    process.env.ProgramFiles || 'C:\\Program Files',
    'Windows Defender',
    'MpCmdRun.exe',
  );
  return existsSync(candidate) ? candidate : null;
}

export async function scanBufferWithEndpointEngine(
  content: Buffer | string,
  fileName = 'sample.bin',
  options?: { runDefenderCli?: boolean },
): Promise<EndpointScanResult> {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : content;
  const sha256 = createHash('sha256').update(buf).digest('hex');
  const findings: string[] = [];
  let threatName: string | null = null;

  if (buf.length === 0) {
    return {
      status: 'INCONCLUSIVE',
      clean: false,
      engine: 'CyberShield-LocalScanner',
      sha256,
      threatName: null,
      defenderCliAvailable: Boolean(getDefenderCliPath()),
      defenderExitCode: null,
      findings: ['Empty file cannot be verified as clean'],
    };
  }

  const textView = buf.toString('utf8');
  if (textView.includes(EICAR_TEST_SIGNATURE)) {
    threatName = 'EICAR-Test-File (Harmless Standard Antivirus Test)';
    findings.push(`Malware test signature matched: ${threatName}`);
  }

  const ext = path.extname(fileName).toLowerCase();
  const isPe = buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a;
  const isElf = buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  if ((isPe || isElf) && ['.pdf', '.docx', '.xlsx', '.jpg', '.png', '.txt'].includes(ext)) {
    threatName = threatName || 'Suspicious.Executable.DisguisedExtension';
    findings.push(`Executable header (${isPe ? 'PE/MZ' : 'ELF'}) disguised with ${ext} extension`);
  }

  const defenderPath = getDefenderCliPath();
  let defenderExitCode: number | null = null;
  let status: MalwareScanStatus = findings.length > 0 ? 'THREAT_DETECTED' : 'CLEAN';

  if (options?.runDefenderCli) {
    if (!defenderPath) {
      return {
        status: findings.length > 0 ? 'THREAT_DETECTED' : 'SCANNER_UNAVAILABLE',
        clean: false,
        engine: 'WindowsDefender-Unavailable',
        sha256,
        threatName,
        defenderCliAvailable: false,
        defenderExitCode: null,
        findings: findings.length > 0 ? findings : ['Windows Defender MpCmdRun.exe is not available on this host'],
      };
    }

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cybershield-scan-'));
    const targetFile = path.join(tmpDir, path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'scan.bin');
    try {
      await writeFile(targetFile, buf);
      try {
        await execFileAsync(defenderPath, ['-Scan', '-ScanType', '3', '-File', targetFile, '-DisableRemediation'], {
          timeout: 25000,
          windowsHide: true,
        });
        defenderExitCode = 0;
      } catch (err: unknown) {
        const code = typeof (err as { code?: unknown })?.code === 'number' ? (err as { code: number }).code : -1;
        defenderExitCode = code;
        if (code === 2) {
          threatName = threatName || 'WindowsDefender.DetectedThreat';
          findings.push('Windows Defender MpCmdRun detected a threat in scanned file');
          status = 'THREAT_DETECTED';
        } else {
          // Never treat a failed scan as clean!
          findings.push(`Windows Defender scan failed with exit code ${code}`);
          status = findings.some((f) => f.includes('Malware') || f.includes('Executable')) ? 'THREAT_DETECTED' : 'SCAN_FAILED';
        }
      }
    } catch {
      status = findings.length > 0 ? 'THREAT_DETECTED' : 'SCAN_FAILED';
      findings.push('Failed to stage file for Defender scan');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  return {
    status,
    clean: status === 'CLEAN',
    engine: defenderPath && options?.runDefenderCli ? 'WindowsDefender+CyberShield' : 'CyberShield-LocalScanner',
    sha256,
    threatName,
    defenderCliAvailable: Boolean(defenderPath),
    defenderExitCode,
    findings,
  };
}

export const CyberQuarantineItem = model(
  'CyberQuarantineItem',
  new Schema(
    {
      agencyId: { type: String, required: true, index: true },
      userId: { type: String, required: true },
      fileName: { type: String, required: true },
      sha256: { type: String, required: true },
      threatName: { type: String, required: true },
      status: { type: String, enum: ['QUARANTINED', 'RESTORED'], default: 'QUARANTINED' },
      isolatedPayloadBase64: { type: String, required: true },
      quarantinedAt: { type: Date, default: Date.now },
      restoredAt: { type: Date },
    },
    { timestamps: true },
  ),
);

export async function quarantineSuspiciousFile(input: {
  agencyId: string;
  userId: string;
  fileName: string;
  contentBase64: string;
  threatName: string;
}) {
  const buf = Buffer.from(input.contentBase64, 'base64');
  const sha256 = createHash('sha256').update(buf).digest('hex');
  return CyberQuarantineItem.create({
    agencyId: input.agencyId,
    userId: input.userId,
    fileName: input.fileName.trim(),
    sha256,
    threatName: input.threatName,
    status: 'QUARANTINED',
    isolatedPayloadBase64: input.contentBase64,
  });
}

export async function restoreQuarantinedFile(input: {
  quarantineId: string;
  agencyId: string;
}) {
  const doc = await CyberQuarantineItem.findOne({ _id: input.quarantineId, agencyId: input.agencyId });
  if (!doc) throw new Error('Quarantined item not found.');
  const buf = Buffer.from(doc.isolatedPayloadBase64, 'base64');
  const sha256 = createHash('sha256').update(buf).digest('hex');
  if (sha256 !== doc.sha256) throw new Error('Quarantined payload integrity mismatch.');
  doc.status = 'RESTORED';
  doc.restoredAt = new Date();
  await doc.save();
  return {
    restored: true,
    fileName: doc.fileName,
    sha256,
    contentBase64: doc.isolatedPayloadBase64,
    restoredAt: doc.restoredAt,
  };
}

export function detectRansomwareBehavior(telemetry: {
  renameCountPerMinute: number;
  highEntropyWrites: number;
  canaryFileTouched: boolean;
  suspiciousExtensionMutations: string[];
}) {
  const indicators: string[] = [];
  if (telemetry.canaryFileTouched) indicators.push('Canary decoy file modified or encrypted');
  if (telemetry.renameCountPerMinute >= 25) indicators.push(`Rapid file rename burst (${telemetry.renameCountPerMinute}/min)`);
  if (telemetry.highEntropyWrites >= 15) indicators.push(`High-entropy write burst (${telemetry.highEntropyWrites} writes)`);
  if ((telemetry.suspiciousExtensionMutations ?? []).some((ext) => /\.(locked|enc|crypt|wannacry|ryuk)$/i.test(ext))) {
    indicators.push('Known ransomware extension mutation detected');
  }
  const severity = telemetry.canaryFileTouched || indicators.length >= 2 ? 'CRITICAL' : indicators.length === 1 ? 'HIGH' : 'LOW';
  return {
    ransomwareSuspected: indicators.length > 0,
    severity,
    containmentRecommended: severity === 'CRITICAL' || severity === 'HIGH',
    indicators,
  };
}

export async function inspectLocalHostProcessesAndSockets(blockedIps: string[] = ['198.51.100.99', '203.0.113.66']) {
  const findings: string[] = [];
  let processCount = 0;
  let socketCount = 0;
  try {
    const procCmd = process.platform === 'win32' ? ['tasklist', ['/FO', 'CSV', '/NH']] : ['ps', ['-eo', 'comm']];
    const { stdout: procOut } = await execFileAsync(procCmd[0] as string, procCmd[1] as string[], { timeout: 8000, windowsHide: true });
    const lines = procOut.split(/\r?\n/).filter(Boolean);
    processCount = lines.length;
    const ratPattern = /\b(anydesk|teamviewer|rustdesk|ammyy|ultraviewer|xmrig|minerd)\b/i;
    for (const line of lines) {
      const m = line.match(ratPattern);
      if (m) findings.push(`Risky remote-access or miner process active: ${m[1]}`);
    }
  } catch {
    findings.push('Process listing unavailable in current execution context');
  }

  try {
    const netCmd = process.platform === 'win32' ? ['netstat', ['-ano']] : ['ss', ['-tun']];
    const { stdout: netOut } = await execFileAsync(netCmd[0] as string, netCmd[1] as string[], { timeout: 8000, windowsHide: true });
    const netLines = netOut.split(/\r?\n/).filter(Boolean);
    socketCount = netLines.length;
    for (const ip of blockedIps) {
      if (netOut.includes(ip)) findings.push(`Active connection to blocked malicious IP: ${ip}`);
    }
  } catch {
    findings.push('Socket table unavailable in current execution context');
  }

  return {
    audited: true,
    platform: process.platform,
    processCount,
    socketCount,
    findings,
  };
}

export interface EndpointManifestFinding {
  controlId: string;
  severity: 'MEDIUM' | 'HIGH' | 'CRITICAL';
  message: string;
}

/**
 * Deterministic endpoint manifest & telemetry evaluator for DE-006, DE-008, DE-009,
 * DE-011, DE-012, DE-014, and DE-015.
 */
export function evaluateEndpointThreatManifest(input: {
  processName?: string;
  binaryPath?: string;
  commandLine?: string;
  signedBinary?: boolean;
  remoteAccessApproved?: boolean;
  cpuUsagePct?: number;
  beaconingIntervalSec?: number;
  knownBotnetFamily?: string;
  extensionId?: string;
  extensionPermissions?: string[];
  extensionVerified?: boolean;
  installedSoftware?: string[];
  approvedSoftwareList?: string[];
}) {
  const findings: EndpointManifestFinding[] = [];
  const proc = (input.processName || '').toLowerCase();
  const cmd = (input.commandLine || '').toLowerCase();
  const binPath = (input.binaryPath || '').toLowerCase();

  // DE-006: Trojan detection
  if (
    /svchost32|csrss_update|winlogon_helper|dropper/.test(proc) ||
    /(certutil\s+-urlcache|bitsadmin\s+\/transfer|mshta\s+https?:|powershell\s+-enc)/i.test(cmd)
  ) {
    findings.push({
      controlId: 'DE-006',
      severity: 'CRITICAL',
      message: 'Trojan dropper or masqueraded system process indicator detected',
    });
  }

  // DE-008: Suspicious application detection
  if (
    input.signedBinary === false &&
    (/(appdata\\local\\temp|\\temp\\|\/tmp\/|\/dev\/shm\/)/i.test(binPath) || proc.length > 0)
  ) {
    findings.push({
      controlId: 'DE-008',
      severity: 'HIGH',
      message: 'Unsigned application executing from untrusted or temporary path',
    });
  }

  // DE-009: Remote-access application abuse detection
  if (
    input.remoteAccessApproved !== true &&
    /(anydesk|teamviewer|ammyy|rustdesk|screenconnect|ngrok)/i.test(`${proc} ${cmd} ${binPath}`)
  ) {
    findings.push({
      controlId: 'DE-009',
      severity: 'HIGH',
      message: 'Unapproved remote-access tool execution detected',
    });
  }

  // DE-011: Cryptojacking detection
  if (
    /(xmrig|minerd|coinhive|stratum\+tcp:\/\/|cryptonight)/i.test(`${proc} ${cmd}`) ||
    ((input.cpuUsagePct || 0) >= 90 && /worker|miner/i.test(proc))
  ) {
    findings.push({
      controlId: 'DE-011',
      severity: 'HIGH',
      message: 'Cryptojacking miner signature or sustained mining CPU burst detected',
    });
  }

  // DE-012: Botnet detection
  if (
    Boolean(input.knownBotnetFamily) ||
    (input.beaconingIntervalSec !== undefined && input.beaconingIntervalSec > 0 && input.beaconingIntervalSec <= 60 && /irc|tor|c2/i.test(cmd))
  ) {
    findings.push({
      controlId: 'DE-012',
      severity: 'CRITICAL',
      message: `Botnet C2 beaconing indicator detected${input.knownBotnetFamily ? ` (${input.knownBotnetFamily})` : ''}`,
    });
  }

  // DE-014: Malicious browser extension detection
  const perms = (input.extensionPermissions || []).map((p) => p.toLowerCase());
  const hasBroadHost = perms.includes('<all_urls>') || perms.includes('*://*/*');
  const hasSensitiveApi = perms.some((p) => ['webrequestblocking', 'cookies', 'clipboardread', 'nativemessaging'].includes(p));
  if (input.extensionVerified === false || (hasBroadHost && hasSensitiveApi)) {
    findings.push({
      controlId: 'DE-014',
      severity: 'HIGH',
      message: `Risky or unverified browser extension manifest${input.extensionId ? ` (${input.extensionId})` : ''}`,
    });
  }

  // DE-015: Unauthorized software installation alerts
  if (input.installedSoftware?.length && input.approvedSoftwareList) {
    const approved = new Set(input.approvedSoftwareList.map((s) => s.trim().toLowerCase()));
    const unauthorized = input.installedSoftware.filter((s) => !approved.has(s.trim().toLowerCase()));
    if (unauthorized.length > 0) {
      findings.push({
        controlId: 'DE-015',
        severity: 'MEDIUM',
        message: `Unauthorized software installed: ${unauthorized.join(', ')}`,
      });
    }
  }

  return {
    status: findings.length > 0 ? ('THREAT_DETECTED' as const) : ('CLEAN' as const),
    clean: findings.length === 0,
    matchedControlIds: [...new Set(findings.map((f) => f.controlId))],
    findings,
  };
}
