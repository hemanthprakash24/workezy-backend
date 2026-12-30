# Cyber THaD — Financial Integration Requirements & Sandbox Contract (2026-12-30)

## A. UPI Shield (Sending Protection) — Active Web/Mobile Risk Layer
- **Scope:** Pre-payment `upi://pay` URI & VPA risk inspection before redirecting to GPay/PhonePe/Paytm.
- **Privacy Rule:** Never collects UPI PINs, OTPs, or bank passwords. Unknown VPAs are explicitly labelled `unverified_external`.
- **Target Feeds:** I4C Citizen Financial Cyber Fraud Reporting & Management System, RBI Innovation Hub MuleHunter.AI, NPCI Fraud Intelligence.

## B. UPI Transaction Trace (Receiving Protection) — `BLOCKED_BY_EXTERNAL_PARTNERSHIP`
- **Problem:** Distinguishing genuine completed, processing-delay, sender-debit/credit-pending, failed, reversed, and reused-screenshot claims without replacing the shopkeeper's permanent QR or soundbox.
- **Required Authorizations:** NPCI UPI Merchant Verification API / Acquiring Bank / Licensed PSP Webhook (`UTR` / `txnId` read-only status query with merchant OAuth consent).
- **Proposed Sandbox Contract (`POST /api/cybershield/merchant/upi-trace/verify` — Disabled Commercially):**
  - Input: `{ merchantId, utrOrTxnRef, expectedAmountPaise, windowMinutes }`
  - Output: `{ status: 'settled' | 'processing_delay' | 'pending_credit' | 'failed' | 'reversed' | 'unverified', providerTimestamp, source }`
  - **Commercial Gate:** Remains `BLOCKED_BY_EXTERNAL_PARTNERSHIP` and disabled in UI/API until acquiring bank / NPCI sandbox credentials and legal agreement are signed.
