# Workessy Backend API & Recruitment Intelligence Engine

Workessy is an AI-powered recruitment intelligence and automation SaaS platform connecting candidates, recruitment agencies, and employers.

## Tech Stack
- **Runtime:** Node.js (v20+) with TypeScript
- **Framework:** Express.js
- **Database:** MongoDB with Mongoose ODM (Replica Set transactions supported)
- **Caching & Queues:** Redis with BullMQ (In-process idempotent fallback with MongoDB distributed locks)
- **AI Integrations:** Google Gemini 1.5 Flash, Groq (Llama 3.3 70B), OpenAI (GPT-4o Mini), Ollama with deterministic rule-based fallback
- **Payments:** Razorpay Sandbox (India) with GST calculation and webhook idempotency
- **Testing:** Vitest & Supertest (46 automated tests)

## Getting Started

### 1. Installation
```bash
npm install
```

### 2. Environment Configuration
Copy `.env.example` to `.env`:
```bash
cp .env.example .env
```

### 3. Seed Demo Data
Pre-seeds 1 Super Admin, 2 Agencies, 10 Candidates, and 10 Job Requirements:
```bash
npm run seed
```

### 4. Run Development Server
```bash
npm run dev
```
Server runs on `http://localhost:5000`.

### 5. Run Automated Tests
```bash
npm test
```

## Security & Tenant Isolation
- Strict agency tenant isolation on all client and job requirement queries (`enforceAgencyIsolation`).
- Candidate contact masking until explicit profile reveals or authorized applications.
- Anti-brute force and DDoS rate limiting (`express-rate-limit`).
- Secure HTTP headers (`helmet`).
