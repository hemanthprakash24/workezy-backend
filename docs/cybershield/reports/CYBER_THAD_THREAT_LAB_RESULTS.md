# Cyber THaD — Internal AI Threat Lab Results (2026-12-30)

## Controlled Non-Destructive Test Environment
- **Fixtures Used:** Standard EICAR antivirus test string (`cyberEndpoint.ts`), synthetic phishing/digital-arrest/AnyDesk strings, synthetic `upi://pay` refund-trap QR payloads, synthetic authorized LAN/CCTV configs (`WEP`, ports `554/23`, default credentials), clean benign messages, and synthetic Tally backup data (`cyberBackup.ts`).
- **Safety Guard:** Zero live malware executed; Windows Defender never disabled; zero external malicious URLs fetched.

## Measured Results
| Test Area | Attribution Source | Result | False-Positive Rate |
|---|---|---|---|
| EICAR Malware Detection | `WINDOWS_DEFENDER_ASSISTED` / `CYBER_THAD_HEURISTIC` | Detected (`cyberActiveEnforcement.test.ts`, `cyberComprehensive.test.ts`) | 0% on clean fixtures |
| Digital Arrest & Remote-Access Scam | `CYBER_THAD_HEURISTIC` | Detected with Tamil/English warnings & action steps (`cyberThadMasterAcceptance.test.ts`) | 0% on clean invoice text |
| UPI Shield Refund-Trap & Flagged VPA | `CYBER_THAD_HEURISTIC` + `cyber_thad_reviewed_intel` | Flagged `reported_suspicious`; unknown VPA marked `unverified_external` | 0% |
| Network & CCTV Default/Port Risk | Owner-authorized config check | Flagged `WEP`, ports `554, 23`, default password | 0% |
| Secret Leakage & Backup Readiness | Zero-storage regex + AES-256-GCM | Flagged synthetic `sk_live_` pattern (`inputStored: false`) | 0% |
| Signed Threat Rule Bundles | Ed25519 signature verification (`cyberLearning.test.ts`) | Tampered rules rejected; valid signed rules applied | 0% |
