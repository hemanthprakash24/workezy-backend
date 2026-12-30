# Cyber THaD — Final Commercial Launch Decision (2026-12-30)

## Consolidated Metrics
- **Original Requirements:** `301` (`212` ACCEPTED in registry, `30` PARTIAL, `59` BLOCKED_BY_DEPENDENCY, `0` NOT_STARTED; `78` fully verified end-to-end web/backend, `104` assessment/user-assisted).
- **Customer-Facing Categories Implemented:** `6/6` (AI Scam Shield, Financial/UPI Shield, Device Shield, Network & CCTV Shield, Privacy & Data Shield, AI Chief Security Officer).
- **Operating Cost:** `₹1.95/customer/month` at 1,000 customers (`₹16.50` at 100 customers), within `≤ ₹20/month` target.

## Segment Launch Decisions
| Customer Segment | Decision | Conditions / Rationale |
|---|---|---|
| **Individual Customers** | **CONDITIONAL GO (Web)** | Launchable for Web AI Scam Shield, UPI Shield QR risk checks, Privacy check, and self-reported OS health. Native Android/Windows apps remain **NO-GO** until signed. |
| **Families** | **CONDITIONAL GO (Web)** | Family invite, consent, sponsor-expiry gating, and 6-language scam/UPI web tools verified. |
| **Shopkeepers** | **CONDITIONAL GO (Web)** | Pre-payment UPI Shield, AnyDesk/remote-access warnings, and CCTV/Wi-Fi hygiene ready. Receiver-side **UPI Transaction Trace** remains **NO-GO / Disabled** pending NPCI/Bank partnership. |
| **CCTV Customers** | **CONDITIONAL GO (Advisory Only)** | Authorized port/default-credential/firmware risk checks ready; must clearly state no video-stream monitoring or router-level blocking. |
| **SMEs** | **CONDITIONAL GO (Web)** | Multi-device tracking, privacy/backup readiness, and AI CSO prioritization ready; continuous endpoint protection requires signed Windows agent + always-on worker. |
| **Manufacturing Businesses** | **NO-GO (Continuous Endpoint)** / **CONDITIONAL GO (Web Advisory)** | Keep continuous endpoint & OT/ICS claims disabled until signed Windows distribution, always-on worker, and MongoDB SRV advisory (`GHSA-qmhq-mh7j-xr7c`) are resolved. |
