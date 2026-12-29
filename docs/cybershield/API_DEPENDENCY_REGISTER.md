# Workezzy CyberShield AI — API & Intelligence Dependency Register

## Core Principle
- **Mandatory Paid LLM Dependencies:** **ZERO.** Core CyberShield detection, Ed25519 rule distribution, DNS/IP firewalling, malware/EICAR/Defender scanning, ransomware heuristics, and encrypted backup/recovery operate 100% deterministically without external LLM calls.
- **Workezzy Quota Isolation:** CyberShield tracks its own `CyberAuditLog` and `CyberLearningScheduler` records separately from HireSmart and AI Kalvi quotas.

| Dependency / Feed | Purpose | Commercial License / Cost | Core Dependency? | Status |
|---|---|---|---|---|
| **Ed25519 (`node:crypto`)** | Cryptographic rule bundle signing & anti-replay verification | Built-in Node.js / Free | Yes | Implemented & Verified |
| **Windows Defender (`MpCmdRun.exe`)** | Windows endpoint file scanning (`SCAN_FAILED` / `CLEAN` / `THREAT_DETECTED`) | Built-in Windows / Free | Optional (Windows) | Implemented & Verified |
| **CERT-In / Public Advisories** | Scheduled threat indicator ingestion (with commercial permission check) | Public / Requires explicit commercial feed verification | No (rules cached offline) | Implemented (feed-gated) |
| **Android `VpnService` & `CallScreeningService`** | Local UDP/TCP DNS + IP filtering & caller screening | Built-in Android SDK 29–35 / Free | Yes (Android) | Built in APK (`BUILD SUCCESSFUL`) |
| **Chromium MV3 `declarativeNetRequest`** | Malicious domain blocking in browser extension | Built-in Browser API / Free | Yes (Browser) | Implemented (`rules.json`) |
| **Razorpay Orders & Webhooks** | Paid-only CyberShield subscription settlement | Existing Workezzy merchant account | Billing only | Implemented (checkout closed) |
| **Bank / UPI / GST IRP / Telco APIs** | Live bank payee verification, GSTIN IRP lookup, live carrier caller reputation | Commercial agreements / Paid APIs | No (external) | `BLOCKED_BY_DEPENDENCY` |
| **Optional LLM Explanation** | Human-readable advisory summarization (never required for blocking) | Groq Free Tier (`FREE_TIER_ONLY=true`) | No | Optional / Disabled by default |
