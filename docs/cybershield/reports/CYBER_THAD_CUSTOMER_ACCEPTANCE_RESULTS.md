# Cyber THaD — Customer Acceptance Test Results (2026-12-30)

Executed via automated HTTP integration tests (`cyberThadMasterAcceptance.test.ts`, `cyberCustomerBilling.test.ts`, `cyberCustomerAndPartner.test.ts`) and frontend unit/render tests (`cyberCustomer.test.tsx`).

| # | Scenario | Result | Verified Behaviour |
|---|---|---|---|
| 1 | Individual computer user | **PASS (Web)** | Paid gating (`403` unpaid), device enrollment, self-reported OS health, scam/privacy checks |
| 2 | Android mobile user | **PARTIAL (Emulator Beta)** | Debug APK installs & launches on emulator; web scam/UPI checks pass; Play Store release blocked on signing |
| 3 | Senior citizen | **PASS (Web)** | Simplified dashboard, Tamil/regional warning text, voice guidance button, 1930 SOS |
| 4 | Family account | **PASS (Web)** | Atomic `family_admin` invite & `family_member` consent accept; sponsor expiry revokes member access |
| 5 | Small grocery shop | **PASS (Web)** | Shop profile, UPI Shield refund-trap QR check, AnyDesk remote-access warning |
| 6 | Medium retail shop | **PASS (Web)** | Multi-device enrollment within paid `deviceLimit`, 6-category posture summary |
| 7 | CCTV owner | **PASS (Web)** | Authorized LAN/Wi-Fi (`WEP`/ports `554,23`/default creds) risk assessment & remediation |
| 8 | Small manufacturing business | **PASS (Web)** | Business profile, cross-tenant `404` device isolation, zero OT/ICS interference |
| 9 | Business owner with multiple employees | **PASS (Web)** | `memberLimit` enforcement & tenant isolation |
| 10 | Multi-device / expiry / offline handling | **PASS (Web)** | Expired `annualExpiresAt` returns `403`; offline native agent accurately shows `Device offline` |
