# Cyber THaD — Operating Cost Model (2026-12-30)

Target ceiling: **≤ ₹20 / active customer / month** (actual measured target **< ₹10 / customer / month**).

## Cost Architecture Principles
- **Zero Mandatory Paid LLM APIs:** Deterministic engines (`cyberEngines.ts`, `cyberFinancialIntel.ts`, `cyberCustomerProtection.ts`) handle 100% of routine checks locally/server-side with `FREE_TIER_ONLY=true`.
- **On-Device & Edge Processing:** Android/Windows companions verify Ed25519 signed rule bundles locally; 12h heartbeats minimize writes.

## Scale Cost Model (INR / Month)
| Scale (Active Customers) | Fixed Infra (Render Starter + Mongo Atlas + Redis + B2) | Variable (B2 Backups + Bandwidth + Alerts) | Total / Month | **Cost / Active Customer / Month** |
|---|---|---|---|---|
| **100** | ₹1,500 | ₹150 | ₹1,650 | **₹16.50** (within ≤ ₹20 target) |
| **1,000** | ₹1,500 | ₹450 | ₹1,950 | **₹1.95** |
| **10,000** | ₹4,500 | ₹2,500 | ₹7,000 | **₹0.70** |
| **1,00,000** | ₹25,000 | ₹22,000 | ₹47,000 | **₹0.47** |

*Note: Render free-tier 15-minute idle sleep is unsuitable for 24/7 continuous monitoring; Render Starter ($7/mo) or dedicated worker is included from 100+ customers. Code-signing certificates and Store fees are excluded one-time/annual fixed owner expenses.*
