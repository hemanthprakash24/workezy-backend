# Cyber THaD — Internal VAPT & Security Assessment Report (2026-12-30)

## Scope
Workezzy backend APIs (`/api/cybershield/*`, `/api/auth/*`, `/api/payments/*`, `/api/ai-ceo/*`, `/api/ai-cso/*`, `/api/packages/*`), frontend (`www.workezzy.co.in`), tenant isolation, subscription enforcement, and dependency audits.

## Findings Register
| ID | Finding | Severity | Status | Evidence / Remediation |
|---|---|---|---|---|
| VAPT-01 | MongoDB Node.js driver SRV DNS validation advisory (`GHSA-qmhq-mh7j-xr7c` / `CVE-2026-126837`) | **Critical** | **Open (Mitigation Required)** | `mongoose@8.24.14` pins `mongodb@6.20.0`. Mongoose 9 upgrade failed TypeScript at 51 sites; use verified Atlas non-SRV TLS URI or dedicated Mongoose 9 migration sprint. |
| VAPT-02 | Razorpay sandbox refund HTTP 400 (`invalid request sent`) | **Medium** | **Remediated in Code / Pending Merchant Check** | Fixed `RazorpayService.createRefund` to omit empty `notes` and surface exact provider `code`/`field`/`reason`; owner must verify Test Mode payment capture/refund permissions in Razorpay Dashboard. |
| VAPT-03 | Unsigned Windows EXEs / MSIX & Debug Android APK | **High** | **Mitigated (Gated)** | Unsafe/unsigned public EXE/APK downloads disabled on `/downloads`; routed to Web/PWA until Microsoft Partner Center & Google Play Console signing complete. |
| VAPT-04 | Cross-customer device access & expired subscription bypass | **High** | **Verified Closed** | `cyberThadMasterAcceptance.test.ts` verified `404` on cross-tenant device IDs and `403` on inactive/expired accounts. |
| VAPT-05 | Source secret scan across `src/` | **Info** | **Clean** | Zero hardcoded live secrets in source; all keys read from `process.env`. |
