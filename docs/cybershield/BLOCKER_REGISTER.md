# Workezzy CyberShield AI — Blocker Register (Categories A–F)

This register classifies every requirement that cannot yet be marked `ACCEPTED` because it requires hardware, OS privileges, external institutional APIs, commercial licensing, or independent security qualification.

## Category A — Locally Resolvable Development Dependencies
| IDs | Requirement | Exact Blocker | Required Dependency | Local Resolution | Founder Action | External Org | Extra Cost | Alternative Approach | Required Acceptance Test |
|---|---|---|---|---|---|---|---|---|---|
| `DE-016`, `NG-005`, `APP-05`, `RG-001`, `RG-002`, `RG-004`, `RG-005`, `RG-011`, `AG-015` | Encrypted backup & verified restore, AI kill-switch runtime enforcement, Browser extension `declarativeNetRequest` rules, Signed bundle API | Needed persistent MongoDB kill-switch enforcement, AES-256-GCM backup/restore service, and MV3 `declarativeNetRequest` rules | Node `crypto`, MongoDB, Chrome MV3 manifest | **RESOLVED IN THIS SESSION** | None | No | ₹0 | Pure Node crypto + Express + MV3 JSON ruleset | `cyberBackup.test.ts`, `cyberLicense.test.ts`, `handoff.test.ts` |
| `APP-01` (APK build) | Android installable APK | JDK 17, Gradle 8.9, Android SDK 35 not installed on workstation | Android Studio / Command-line SDK 35 + JDK 17 | Installable via Winget/Android Studio | Approve SDK install or build on CI | No | ₹0 | Source code + `ACTION_SEND` WhatsApp share manifest ready | `./gradlew assembleDebug` + emulator/device install test |

## Category B — Hardware & Operating System Requirements
| IDs | Requirement | Exact Blocker | Required Dependency | Local Resolution | Founder Action | External Org | Extra Cost | Alternative Approach | Required Acceptance Test |
|---|---|---|---|---|---|---|---|---|---|
| `APP-03`, `DE-001..015`, `DE-017..020` | Windows endpoint protection & real-time malware/ransomware/keylogger/USB protection | Windows Application Control blocks unsigned `CyberShield.exe`; kernel/ETW/AMSI drivers require EV code-signing | Authenticode code-signing certificate + Windows WDAC policy exception | No (cannot bypass WDAC) | Procure code-signing cert & approve WDAC allowlist | Certificate Authority | Yes (EV Cert) | Keep `csc.exe` build + user-assisted web checks | Signed binary execution + EICAR/benign quarantine test |
| `APP-02` | iOS application | Requires macOS, Xcode, Apple Developer account, and physical iPhone | macOS + Xcode + Apple Developer Program | No (Windows host) | Provide macOS build runner + Apple Dev account | Apple Inc. | Yes (\$99/yr) | Swift source + manual web handoff | Xcode build + TestFlight/device run |
| `APP-04` | macOS & Linux desktop agents | Requires macOS/Linux host runtimes | macOS / Linux test hosts | No (Windows host) | Run on Linux/macOS CI or test machines | No | ₹0 | `unix/desktop.mjs` synthetic FileVault/lsblk parser | On-platform CLI execution test |
| `IO-001..012` | CCTV, Smart Router, POS, Manufacturing IoT protection | Requires physical IoT/LAN hardware & authorized network tap | Physical CCTV/router/POS test lab | No | Provide isolated lab devices | Hardware vendors | Optional | Passive config & default-password posture check | Isolated LAN scan & segmentation test |

## Category C — External API & Institutional Integrations
| IDs | Requirement | Exact Blocker | Required Dependency | Local Resolution | Founder Action | External Org | Extra Cost | Alternative Approach | Required Acceptance Test |
|---|---|---|---|---|---|---|---|---|---|
| `DG-007`, `DG-008`, `DG-009` | Independent GST/e-Invoice/Digital Signature verification | Format/checksum checks do not verify live GSTN/IRP registry | NIC/IRP e-Invoice API & PKI root trust | No | Obtain authorized GSTN/IRP API access | GSTN / IRP | Yes | Local GSTIN regex + IRN SHA-256 format check (`PARTIAL`) | Live sandbox IRP verification test |
| `FG-002`, `FG-014`, `FG-015` | Soundbox fraud, POS security, Payment API gateway | Requires live bank/UPI PSP & Razorpay webhook/settlement integration | Authorized PSP / Razorpay live webhook & soundbox SDK | No | Approve live Razorpay sandbox/prod onboarding | Razorpay / Banks | Transaction fees | Offline UTR/collect-request & amount mismatch checks | Sandbox webhook signature & reconciliation test |
| `CG-001..012` | Cloud posture, IAM, container, workload, database exposure | Requires read-only AWS/Azure/GCP IAM roles | Customer cloud read-only credentials | No | Provide sandbox AWS/GCP test account | AWS / GCP / Azure | Usage-based | Local secret/S3 posture & DLP scanner | Read-only cloud posture audit test |
| `IG-003`, `IG-007`, `SC-015`, `SC-016` | Breach exposure lookup, SIM swap telco alerts, AI voice/deepfake models | Requires HIBP/breach API, telco SIM-status API, and audio/video ML inference | Licensed breach/telco feeds & GPU/ML models | No | Approve commercial feed/model budget | Telcos / HIBP | Yes | Callback verification & transcript scam indicators | Licensed API integration test |
| `WG-001..014`, `NG-006..015` | Live website vulnerability scanning, DDoS, WAF, packet IPS | Requires authorized target domains, Cloudflare/WAF API, and packet capture | Customer domain verification + WAF/DNS provider | No | Authorize staging domain for active scans | DNS/WAF provider | Optional | Passive header/TLS/SQLi/XSS/lookalike payload checks | Authorized staging OWASP ZAP / WAF test |

## Category D — Commercial Licensing Dependencies
| IDs | Requirement | Exact Blocker | Required Dependency | Local Resolution | Founder Action | External Org | Extra Cost | Alternative Approach | Required Acceptance Test |
|---|---|---|---|---|---|---|---|---|---|
| `COM-05..09`, `COM-11`, `REG-01`, `REL-01` | Live paid subscriptions, public onboarding, pilot release | Commercial activation intentionally closed by founder policy | Founder release sign-off + Razorpay live CyberShield SKU | No (policy gate) | Approve beta launch & enable checkout flag | Razorpay | Gateway fees | Isolated test-only `applySettlement` & `cyberLab` | Sandbox end-to-end checkout & expiry test |
| `LE-002`, `LE-003`, `LE-005`, `LE-006` | Commercial threat feeds, malware signatures, zero-day research | Commercial redistribution rights for external threat feeds unverified | Licensed threat-intel feed agreements (e.g., Abuse.ch/MISP commercial terms) | No | Review & approve feed licenses | Threat-intel vendors | Yes | Open-source/internal corroborated `DomainCanary` | Feed ingestion & licensing compliance test |

## Category E — Independent Security Validation
| IDs | Requirement | Exact Blocker | Required Dependency | Local Resolution | Founder Action | External Org | Extra Cost | Alternative Approach | Required Acceptance Test |
|---|---|---|---|---|---|---|---|---|---|
| `OPS-01`, `PS-019` | Independent penetration test & performance qualification | Requires external third-party security firm | Independent VAPT / CERT-In empaneled auditor | No | Commission external VAPT | Security audit firm | Yes | Internal Vitest security & race-condition suites | External VAPT report & remediation |

## Category F — Fundamental Platform Restrictions
| IDs | Requirement | Exact Blocker | Required Dependency | Local Resolution | Founder Action | External Org | Extra Cost | Alternative Approach | Required Acceptance Test |
|---|---|---|---|---|---|---|---|---|---|
| `MSG-01` (passive), `SC-002..028` (auto call/WhatsApp intercept) | Passive interception of encrypted WhatsApp messages & live phone calls | Android/iOS/Web platforms forbid third-party passive decryption of WhatsApp/calls | OS-sanctioned `ACTION_SEND` share sheet & Android `CallScreeningService` (caller ID only) | No (OS privacy boundary) | None | No | ₹0 | User-assisted Share-to-CyberShield (`ACTION_SEND`) & Tamil voice warnings | On-device share-intent test |
