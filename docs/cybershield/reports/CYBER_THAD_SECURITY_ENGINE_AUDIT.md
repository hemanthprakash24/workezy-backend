# Cyber THaD — Security Engine Audit (2026-12-30)

## Internal 15 Security Engines Mapped to 6 Customer Categories
1. **Scam & Phishing (`cyberEngines.ts`, `cyberCustomerProtection.ts`):** Deterministic NFKC normalization, zero-width char stripping, digital arrest/remote-access/fake-job/UPI-refund rules, URL scheme & punycode/IP/shortener checks. No external URL fetching.
2. **Financial & Mule Risk (`cyberFinancialIntel.ts`):** `upi://pay` parser, SHA-256 hashed `CyberFinancialIdentifier` lookup with provenance, confidence, expiry, and `unverified_external` fallback.
3. **Endpoint & Malware (`cyberEndpoint.ts`, `Companion.cs`):** Explicitly separates `WINDOWS_DEFENDER_ASSISTED` from `CYBER_THAD_HEURISTIC` and `USER_REPORTED`. Never disables OS Defender.
4. **Network & CCTV (`cyberCustomerProtection.ts` -> `analyzeNetworkCctvRisk`):** Explicitly requires `authorizedOwnerConsent: true`; evaluates WEP/WPA/Open Wi-Fi, ports `23/80/554/8000/37777/3389`, default camera credentials, and outdated firmware.
5. **Privacy & Encrypted Backup (`cyberBackup.ts`, `analyzePrivacyDataRisk`):** AES-256-GCM authenticated encryption + zero-storage secret pattern check.
6. **Adaptive Learning & Signed Rules (`cyberLearning.ts`):** Ed25519 signed rule bundles with signature verification and rollback.
7. **AI Chief Security Officer (`buildCustomerSecuritySummary`):** Aggregates actual device, subscription, and check posture without fabricated scores.

## Critical Honesty Controls
- Windows Defender events are never presented as independent Cyber THaD detection.
- Unknown UPI IDs are never marked "guaranteed safe".
- Green `Protected` badge is never shown when an engine is inactive, offline, or integration-blocked.
