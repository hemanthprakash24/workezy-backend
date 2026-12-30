# Cyber THaD — External Dependencies Register (2026-12-30)

| Dependency | Affected Features | Blocker Type | Owner Action Required |
|---|---|---|---|
| **NPCI / Acquiring Bank / PSP API** | Receiver-side UPI Transaction Trace | `BLOCKED_BY_EXTERNAL_PARTNERSHIP` | Sign authorized merchant verification API/webhook agreement; keep disabled until live. |
| **I4C / RBI MuleHunter / Bank Risk Feed** | Real-time external mule VPA/account sync | `BLOCKED_BY_EXTERNAL_PARTNERSHIP` | Apply for institutional threat-feed access; internal reviewed store remains active. |
| **Microsoft Partner Center & Authenticode** | Windows MSIX / EXE public distribution | `BLOCKED_BY_SECURITY_APPROVAL` | Complete Microsoft Partner Center business verification and sign MSIX packages. |
| **Google Play Console & Upload Keystore** | Android APK / AAB public distribution | `BLOCKED_BY_SECURITY_APPROVAL` | Provision release upload keystore and complete Play Console closed/open testing. |
| **Atlas Non-SRV TLS URI / Mongoose 9** | `GHSA-qmhq-mh7j-xr7c` SRV DNS risk | `BLOCKED_BY_SECURITY_APPROVAL` | Configure non-SRV Atlas TLS URI in Render or approve Mongoose 9 migration sprint. |
