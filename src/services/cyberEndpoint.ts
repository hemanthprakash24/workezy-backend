import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const EICAR_TEST_SIGNATURE =
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

export interface EndpointScanResult {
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

  const textView = buf.toString('utf8');
  if (textView.includes(EICAR_TEST_SIGNATURE)) {
    threatName = 'EICAR-Test-File (Harmless Standard Antivirus Test)';
    findings.push(`Malware test signature matched: ${threatName}`);
  }

  // Executable magic-byte spoofing check (MZ/PE or ELF disguised as PDF/DOCX/JPG)
  const ext = path.extname(fileName).toLowerCase();
  const isPe = buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a;
  const isElf = buf.length >= 4 && buf[0] === 0x7f && buf[1] === 0x45 && buf[2] === 0x4c && buf[3] === 0x46;
  if ((isPe || isElf) && ['.pdf', '.docx', '.xlsx', '.jpg', '.png', '.txt'].includes(ext)) {
    threatName = threatName || 'Suspicious.Executable.DisguisedExtension';
    findings.push(`Executable header (${isPe ? 'PE/MZ' : 'ELF'}) disguised with ${ext} extension`);
  }

  const defenderPath = getDefenderCliPath();
  let defenderExitCode: number | null = null;

  if (options?.runDefenderCli && defenderPath) {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cybershield-scan-'));
    const targetFile = path.join(tmpDir, path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '_') || 'scan.bin');
    try {
      await writeFile(targetFile, buf);
      try {
        await execFileAsync(defenderPath, ['-Scan', '-ScanType', '3', '-File', targetFile, '-DisableRemediation'], {
          timeout: 20000,
          windowsHide: true,
        });
        defenderExitCode = 0;
      } catch (err: unknown) {
        const code = typeof (err as { code?: unknown })?.code === 'number' ? (err as { code: number }).code : 2;
        defenderExitCode = code;
        // MpCmdRun exit code 2 indicates threat found
        if (code === 2) {
          threatName = threatName || 'WindowsDefender.DetectedThreat';
          findings.push('Windows Defender MpCmdRun detected a threat in scanned file');
        }
      }
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }

  return {
    clean: findings.length === 0,
    engine: defenderPath && options?.runDefenderCli ? 'WindowsDefender+CyberShield' : 'CyberShield-LocalScanner',
    sha256,
    threatName,
    defenderCliAvailable: Boolean(defenderPath),
    defenderExitCode,
    findings,
  };
}
