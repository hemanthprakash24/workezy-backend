# Operating Cost & Unit-Economics Validation

> **Scope:** Production operating cost validation for **Workessy / HireSmart**, **AI CEO & AI Chief Sales Officer (CSO)**, and **CyberShield** (`shield-backend`).

---

## 1. LLM API Cost Analysis (`FREE_TIER_ONLY=true`)

`AIGatewayService` (`src/services/ai/aiGateway.ts`) enforces `FREE_TIER_ONLY=true` by default (`process.env.FREE_TIER_ONLY !== 'false' && process.env.ALLOW_PAID_AI !== 'true'`). Paid providers such as `openai:gpt-4o-mini` are explicitly marked `freeTierApproved: false` and blocked before any network call is dispatched.

| Workload | Primary Execution Path | Mandatory Paid LLM APIs | Cost at 1,000–10,000 Users |
| --- | --- | --- | --- |
| **CyberShield Endpoint Protection** | On-device deterministic & local heuristics + signed Ed25519 threat-rule bundles | **None (\$0)** | **\$0 / ₹0** |
| **AI CEO & AI CSO** | Deterministic company clock (`companyDay.ts`), standup/assignment tracking, rule-based pipeline & goal orchestration, optional free-tier LLM (`groq:openai/gpt-oss-20b`, `gemini:gemini-2.0-flash`, or local `ollama:qwen2.5:3b`) | **None (\$0)** | **\$0 / ₹0** |
| **HireSmart Candidate Matching** | Universal Competency Hierarchy (`universalCompetencyHierarchyAndMatching`) + deterministic scoring, skill KB sync, and optional free-tier quota-guarded enrichment | **None (\$0)** | **\$0 / ₹0** |

**Free-Tier Quota Guardrails (`AIGatewayService`):**
- `gemini:gemini-2.0-flash`: 15 RPM / 1,500 RPD / 1,500,000 TPD (`freeTierApproved: true`).
- `groq:openai/gpt-oss-20b` & `gpt-oss-120b`: 30 RPM / 8,000 TPM / 100 RPD / 500,000 TPD (`freeTierApproved: true`).
- `ollama:qwen2.5:3b`: Local/self-hosted fallback (`freeTierApproved: true`).
- 20% minute-TPM reservation (`AI_AGENCY_RESERVED_PERCENT=20`) protects agency JD flows from being starved by background tasks.

**Conclusion:** There are **zero mandatory paid LLM API costs** across CyberShield, AI CSO, AI CEO, and HireSmart candidate matching.

---

## 2. Render Free-Tier Sleep Analysis & Minimum Reliable Infrastructure

### Why Render Free Tier Is Insufficient for Production Schedulers
Render Free Web Services automatically **spin down after 15 minutes of inbound HTTP inactivity**. When the Node.js process is suspended:
- All in-process `setInterval` schedulers in `src/index.ts` and `src/services/cyberLearning.ts` stop firing:
  - **AI CEO / Company Clock** (`runCompanyClock` every 15 minutes via `setInterval(tick, 15*60*1000)` in `src/index.ts`).
  - **CyberShield License Expiry Notices** (`sendExpiryNotices` every 15 minutes via `setInterval(notify, 15*60*1000)` in `src/index.ts`).
  - **CyberShield Threat Ingestion & Learning** (`cyberLearning.ts` `setInterval` cycle, default 60 minutes).
  - **AI Chief Sales Officer (CSO)** & **Resume Quality / Extraction / Queue Workers** (`resumeQuality.ts`, `extractionWorker.ts`, `queueService.ts`).
- Cold starts on wake-up also introduce 30–60s latency spikes for CyberShield device heartbeats and HireSmart user requests.

### Minimum Reliable Production Infrastructure

| Component | Tier / Plan | Monthly Cost (USD) | Monthly Cost (INR @ ₹85/\$) | Role |
| --- | --- | --- | --- | --- |
| **Compute (API + Workers)** | **Render Starter** (always-on, 512 MB RAM, no 15-min sleep) + external cron trigger (e.g., GitHub Actions / cron-job.org / Render Cron) or persistent worker loop | **\$7.00** | **₹595** | Keeps `setInterval` schedulers (AI CEO, AI CSO, CyberShield threat ingestion & notices) alive 24/7 with zero cold-start drops |
| **Database** | **MongoDB Atlas M0** (512 MB free) → **Flex / M2** (at 10k devices) | **\$0.00** (1k) / **\$9.00** (10k) | **₹0** (1k) / **₹765** (10k) | Tenant state, licenses, AI CEO standups, HireSmart profiles, threat metadata |
| **Cache / Rate-Limit / Dedup** | **Upstash Redis Free** (256 MB, 500k cmds/mo) → **Pay-as-you-go** | **\$0.00** (1k) / **\$5.00** (10k) | **₹0** (1k) / **₹425** (10k) | Heartbeat dedup, rate limiting, queue coordination |
| **Encrypted Backup Storage** | **Backblaze B2** (\$0.006/GB/mo storage, 3× free egress via Cloudflare/Bandwidth Alliance or \$0.01/GB) | **\$0.60–\$3.00** | **₹51–₹255** | Capped per-device encrypted CyberShield backups & HireSmart private CVs |
| **LLM APIs** | `FREE_TIER_ONLY=true` (Groq / Gemini Free / Ollama) | **\$0.00** | **₹0** | Zero mandatory paid AI inference |

---

## 3. Honest Unit-Economics Breakdown (CyberShield at 1,000 & 10,000 Customers)

### Architectural Cost-Containment Levers
1. **On-Device Processing:** Malware/phishing/ransomware scanning, URL/file heuristics, and telemetry filtering execute locally on the customer's endpoint — **zero cloud CPU/GPU per scan**.
2. **Centralized Ed25519 Rule Bundles:** Threat intelligence is compiled centrally once per cycle, signed with **Ed25519**, and distributed as a compact static bundle (CDN/cacheable). Verifying signatures on-device costs zero server compute.
3. **12-Hour Heartbeats:** Devices check in once every 12 hours (`2 req/day/device` = `60 req/month/device`), rather than persistent WebSockets or 1-minute polling:
   - At **1,000 customers**: `60,000` heartbeat requests/month (~0.023 RPS average).
   - At **10,000 customers**: `600,000` heartbeat requests/month (~0.23 RPS average).
4. **Configurable Backup Caps:** Cloud backup quotas per device are strictly capped (e.g., 100 MB–500 MB compressed/encrypted delta per active seat on Backblaze B2 at \$0.006/GB/mo = **₹0.05–₹0.26/device/month** for storage).

### Monthly Infrastructure & Per-Customer Cost Table

*(Assumes USD/INR = ₹85.00; excludes payment gateway percentage fees which are variable per transaction rather than fixed serving cost.)*

| Cost Line Item | 1,000 Customers | 10,000 Customers | Notes |
| --- | --- | --- | --- |
| **Render Web Service** (Always-On) | \$7.00 (₹595) | \$25.00 (₹2,125) | Starter (\$7) handles 1k; Standard (\$25, 2 GB RAM) comfortably handles 10k @ 0.23 RPS + workers |
| **MongoDB Atlas** | \$0.00 (₹0, M0) – \$9.00 (₹765, Flex) | \$25.00 (₹2,125, M10/Flex) | Compact 12h heartbeat & license docs (~1–2 KB/device) |
| **Upstash Redis** | \$0.00 (₹0) | \$5.00 (₹425) | Free tier covers 1k; PAYG covers 10k |
| **Backblaze B2 Storage** (100–500 MB cap/seat) | \$0.60–\$3.00 (₹51–₹255) | \$6.00–\$30.00 (₹510–₹2,550) | \$0.006/GB/mo × 0.1–0.5 GB/customer |
| **LLM APIs (`FREE_TIER_ONLY=true`)** | \$0.00 (₹0) | \$0.00 (₹0) | Deterministic + free-tier guarded |
| **Total Monthly Infra Cost** | **\$7.60 – \$19.00** (**₹646 – ₹1,615**) | **\$61.00 – \$85.00** (**₹5,185 – ₹7,225**) | |
| **Cost per Customer / Month** | **₹0.65 – ₹1.62** | **₹0.52 – ₹0.72** | **Well under ₹10/month** and **≤ ₹5/month target** |

### Headroom & Sensitivity Check
Even if we conservatively add:
- A dedicated Render Background Worker (\$7/mo = ₹595),
- Higher backup utilization (1 GB/customer on B2 = ₹0.51/customer/mo), and
- Transactional email/SMS alert allowance (~₹0.50–₹1.00/customer/mo),

the total serving cost remains **~₹2.20–₹3.10/customer/month at 1,000 customers** and **~₹1.50–₹2.25/customer/month at 10,000 customers** — comfortably **under the ₹10/month ceiling** and **below the ≤ ₹5/month scale target**.
