import { createHash, sign, verify, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

let releaseKeys: { publicKey: KeyObject; privateKey: KeyObject } | null = null;
function getReleaseKeys() {
  if (!releaseKeys) releaseKeys = generateKeyPairSync('ed25519');
  return releaseKeys;
}

export function generateRuntimeIntegrityBaseline(filePaths: string[]) {
  const hashes: Record<string, string> = {};
  for (const fp of filePaths) {
    if (existsSync(fp)) {
      hashes[path.basename(fp)] = createHash('sha256').update(readFileSync(fp)).digest('hex');
    }
  }
  const canonical = JSON.stringify(hashes, Object.keys(hashes).sort());
  const { privateKey, publicKey } = getReleaseKeys();
  const signatureBase64 = sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
  const publicKeySpkiBase64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
  return { hashes, signatureBase64, publicKeySpkiBase64 };
}

export function verifyAgentRuntimeIntegrity(
  filePaths: string[],
  baseline: { hashes: Record<string, string>; signatureBase64: string; publicKeySpkiBase64: string },
) {
  const current: Record<string, string> = {};
  const tamperedFiles: string[] = [];
  for (const fp of filePaths) {
    const name = path.basename(fp);
    if (!existsSync(fp)) {
      tamperedFiles.push(`${name}:missing`);
      continue;
    }
    const sha = createHash('sha256').update(readFileSync(fp)).digest('hex');
    current[name] = sha;
    if (baseline.hashes[name] && baseline.hashes[name] !== sha) {
      tamperedFiles.push(`${name}:modified`);
    }
  }
  return {
    intact: tamperedFiles.length === 0,
    checkedCount: Object.keys(current).length,
    tamperedFiles,
  };
}

export function auditProjectDependencies(packageJsonPath: string) {
  if (!existsSync(packageJsonPath)) {
    return { audited: false, totalDependencies: 0, unpinnedCount: 0, findings: ['package.json not found'] };
  }
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const unpinned: string[] = [];
  for (const [name, ver] of Object.entries(deps)) {
    if (ver === '*' || ver === 'latest' || ver.startsWith('http://') || ver.startsWith('git+')) {
      unpinned.push(`${name}@${ver}`);
    }
  }
  return {
    audited: true,
    totalDependencies: Object.keys(deps).length,
    unpinnedCount: unpinned.length,
    findings: unpinned.map((u) => `Unpinned or remote dependency: ${u}`),
  };
}

export function signSoftwareReleaseManifest(artifacts: Array<{ name: string; filePath: string; version: string }>) {
  const entries = artifacts
    .filter((a) => existsSync(a.filePath))
    .map((a) => ({
      name: a.name,
      version: a.version,
      sha256: createHash('sha256').update(readFileSync(a.filePath)).digest('hex'),
    }));
  const payload = { issuedAt: new Date().toISOString(), entries };
  const canonical = `CyberShield/release-manifest/v1\n${JSON.stringify(payload)}`;
  const { privateKey, publicKey } = getReleaseKeys();
  const signatureBase64 = sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
  const publicKeySpkiBase64 = (publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64');
  return { payload, signatureBase64, publicKeySpkiBase64, verified: verify(null, Buffer.from(canonical, 'utf8'), publicKey, Buffer.from(signatureBase64, 'base64')) };
}
