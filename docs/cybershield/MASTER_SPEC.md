
PROJECT: WORKEZZY CYBERSHIELD AI
VERSION: MASTER IMPLEMENTATION SPECIFICATION V1.1
EXECUTION MODE: END-TO-END IMPLEMENTATION, TESTING AND REMEDIATION

Act as a senior engineering team consisting of:

- Chief Technology Architect
- Cybersecurity Architect
- Android Security Engineer
- iOS Security Engineer
- Windows and Desktop Security Engineer
- Network Security Engineer
- AI/ML Engineer
- Backend Engineer
- Frontend Engineer
- Cloud Security Engineer
- DevSecOps Engineer
- Privacy Engineer
- Quality Assurance Engineer
- Authorized Security Testing Engineer
- Product and UX Designer

Your responsibility is to implement Workezzy CyberShield AI as a comprehensive, adaptive cybersecurity platform integrated into the existing Workezzy ecosystem.

Do not simply prepare a plan or give implementation recommendations. Inspect the repositories, create the architecture, implement actual functionality, execute available tests, fix defects and maintain an evidence-based implementation tracker.

==================================================
1. EXISTING WORKEZZY PROJECT
==================================================

Existing repositories:

Frontend:
hemanthprakash24/workezy-frontend

Backend:
hemanthprakash24/workezy-backend

Known frontend technologies:
- React
- TypeScript
- Vite
- Tailwind CSS
- Zustand
- React Router

Relevant existing frontend files:
- src/App.tsx
- src/components/HireSmartSidebar.tsx
- src/pages/agency/AiCeoPage.tsx
- src/pages/agency/AgencyDashboard.tsx
- src/components/ProtectedRoute.tsx

Inspect the actual current repository structure before making changes.

MANDATORY:

- Preserve all existing Workezzy functionality.
- Do not rebuild the existing application unnecessarily.
- Do not migrate existing technologies or databases.
- Reuse existing authentication, organization management and commercial infrastructure where safe.
- Maintain a separate security boundary for CyberShield.
- Do not modify AI Kalvi.
- Preserve existing recruitment, candidate, agency, billing and AI CEO workflows.
- Section 15 governs every CyberShield edition, platform, API, add-on and rollout stage. CyberShield is a paid subscription product. Preserve all other Workezzy products’ pricing, subscriptions and access rules. No other Workezzy entitlement grants CyberShield protection.
- Check existing implementation before creating duplicate features.
- Do not expose credentials, API keys or sensitive information.
- Preserve existing uncommitted user changes.
- Create dedicated feature branches and rollback checkpoints.
- Do not merge or deploy production changes without release approval.

Suggested branch:
feat/cybershield-ai-addons-platform

==================================================
2. PRODUCT VISION
==================================================

Product name:
Workezzy CyberShield AI

Tagline:
Protect your people. Protect your money.
Protect your business.

Build a comprehensive cybersecurity intelligence platform for:

- Individuals
- Families
- Students
- Freelancers
- Small shops
- Restaurants
- Retail businesses
- Wholesalers
- Distributors
- Manufacturing companies
- Hospitals
- Educational institutions
- IT companies
- HR consultancies
- MSMEs
- Enterprises
- Corporate employees

The product must be independently purchasable without requiring the customer to purchase recruitment services.

Workezzy CyberShield AI is NOT:

- A payment application.
- A UPI payment provider.
- A payment soundbox.
- A replacement for PhonePe, Google Pay, Paytm or IppoPay.
- A bank or financial institution.
- An employee surveillance application.
- Merely a traditional antivirus application.

The objective is to provide:

PREVENTION
DETECTION
RESPONSE
RECOVERY
CONTINUOUS ADAPTIVE LEARNING

Do not claim guaranteed protection against every cyberattack.

==================================================
3. WORKEZZY LEFT PANEL AND ADD-ONS MARKETPLACE
==================================================

Add a new option in the existing Workezzy company/agency workspace left navigation:

"Add-ons"

Use the existing HireSmartSidebar component and established design patterns.

Create protected routes such as:

/agency/addons
/agency/addons/cybershield
/agency/addons/cybershield/devices
/agency/addons/cybershield/employees
/agency/addons/cybershield/incidents
/agency/addons/cybershield/policies
/agency/addons/cybershield/reports
/agency/addons/cybershield/subscription

Adjust these paths if the existing architecture requires a more appropriate structure.

Display the following product cards:

1. AI CEO
2. AI Chief Sales Officer
3. CyberShield AI
4. AI Finance Officer
5. AI Operations Officer
6. Future configurable add-on products

For every add-on show:

- Product name
- Product description
- Features
- Target customers
- Pricing, when published
- Availability
- Subscription status
- View Details
- Open Workspace, when entitled and available
- Subscribe, only when commercially approved
- Request Early Access, where supported. For CyberShield this records interest only.
- For CyberShield, offer a clearly labelled demonstration using isolated synthetic data. Keep billing and renewal accessible without granting protection. Display paid offers only. A pending purchase must never appear as active coverage.

Use real product availability.

Existing AI CEO functionality must remain accessible.

Do not create fake AI Chief Sales Officer, Finance Officer or Operations Officer functionality merely to display cards.

Unavailable products must be marked Coming Soon or In Development.

Create a configurable product catalog through Super Admin.

Support responsive desktop, tablet and mobile layouts.

==================================================
4. PRODUCT EDITIONS
==================================================

Implement an extensible entitlement architecture for:

A. CyberShield Personal
B. CyberShield Family
C. CyberShield Business
D. CyberShield Enterprise

All editions must share a unified security intelligence engine with separate entitlements and privacy policies.

Personal:
Individual mobile and computer protection.

Family:
Consent-based protection for family members.

Business:
Protection for shops, traders and businesses.

Enterprise:
Corporate infrastructure, business devices and company-sponsored personal cybersecurity for employees.

Support independent CyberShield registration for businesses that do not use Workezzy recruitment. Registration, sign-in, installation and edition selection confer no protection rights. Apply section 15 to every edition.

==================================================
5. CORPORATE EMPLOYEE PROTECTION MODEL
==================================================

IMPORTANT COMMERCIAL REQUIREMENT:

If a company has 500 employees and purchases 500 employee licences, all 500 employees must be eligible to enrol their personal mobile phones.

An employee invitation reserves no additional capacity beyond the paid company contract. Validate the sponsoring subscription, consent, available seat and device allowance on the server at enrolment and on continued use. Reassignment removes the previous allocation safely. Keep employee invitations separate from internal tester invitations.

Each employee licence should support configurable coverage of:

- One personal mobile.
- One eligible personal or work computer.
- Individual scam protection.
- Identity protection.
- Continuous threat intelligence updates.
- AI cybersecurity assistance.

Shared office devices, servers, cloud infrastructure and additional devices may be separately licensed.

Provide:

- Individual employee invitations
- Bulk employee invitations
- Secure activation
- Employee licence assignment
- Licence reassignment
- Device enrolment
- Device removal
- Employee offboarding
- Subscription expiry handling for the company, its sponsored employees and enrolled devices under section 15. Preserve independently purchased coverage.
- Separate personal and corporate security policies
- Optional family coverage
- Company security reports
- Aggregate risk statistics

Personal device participation must be consent-based.

The company administrator must not gain unrestricted access to:

- Personal WhatsApp messages
- Personal bank transactions
- Personal photographs
- Private conversations
- Personal files
- Private browsing history
- Personal security incidents unrelated to company systems

Design separate authorization and data boundaries for personal protection and corporate monitoring.

==================================================
6. COMPLETE SECURITY ENGINE INVENTORY
==================================================

Implement the following 15 core security engines.

All listed capabilities are mandatory master roadmap requirements.

Assign every capability a permanent feature ID.

For each capability record:

- Requirement
- Threat addressed
- Supported platform
- Required permission
- Required integration
- Prevention capability
- Detection capability
- Response capability
- Recovery capability
- Implementation status
- Acceptance test IDs
- Security limitations
- Commercial release eligibility

Where a capability is technically impossible without external integration, mark it BLOCKED_BY_DEPENDENCY.

Never simulate successful protection in production.

--------------------------------------------------
ENGINE 01: AI SCAM GUARD
--------------------------------------------------

Support detection and assistance for:

SC-001 Digital arrest scams.
SC-002 Fake police officer video calls.
SC-003 CBI and customs impersonation.
SC-004 Lottery and prize-winning calls.
SC-005 Fake courier and parcel scams.
SC-006 Fake electricity disconnection notices.
SC-007 Fake SIM disconnection notices.
SC-008 Fake KYC update requests.
SC-009 Fake bank customer support.
SC-010 Fake income tax and GST notices.
SC-011 Fake investment and trading schemes.
SC-012 WhatsApp part-time job scams.
SC-013 Fake loan offers.
SC-014 Fake job offers.
SC-015 AI voice cloning scams.
SC-016 Deepfake video impersonation.
SC-017 Fake relatives requesting emergency money.
SC-018 Screen-sharing scams.
SC-019 Remote-access application scams.
SC-020 Video call blackmail and extortion.
SC-021 Matrimonial and romance scams.
SC-022 Fake online shopping and delivery scams.
SC-023 Fraudulent refund requests.
SC-024 Fake insurance renewal calls.
SC-025 Fraudulent supplier calls.
SC-026 Phishing emails.
SC-027 SMS phishing.
SC-028 WhatsApp phishing.
SC-029 Malicious QR code scams.
SC-030 Malicious website and link scams.

Additional capabilities:

- Caller reputation intelligence.
- Known scam number identification.
- Supported incoming call screening.
- Supported scam call blocking.
- Unknown caller risk warnings.
- Suspicious link reputation.
- WhatsApp share-to-CyberShield functionality.
- Screenshot analysis.
- User-shared audio and video analysis.
- Suspicious file analysis.
- Fraudulent payment demand analysis.
- Psychological manipulation detection.
- Urgency and threat pattern detection.
- Government authority impersonation warnings.
- Family and trusted-contact alerts.
- Multilingual cybersecurity guidance.
- Emergency fraud assistance.

Never automatically classify an unknown telephone number as fraudulent solely because it is unknown.

Never claim live access to encrypted WhatsApp audio, video or messages.

--------------------------------------------------
ENGINE 02: FINANCIAL CYBER GUARD
--------------------------------------------------

FG-001 Fake UPI payment receipt detection.
FG-002 Fake payment sound fraud protection.
FG-003 Duplicate payment receipt detection.
FG-004 QR code security.
FG-005 Merchant QR replacement detection.
FG-006 Payment request verification.
FG-007 Supplier bank account verification.
FG-008 Unauthorized refund detection.
FG-009 Duplicate invoice detection.
FG-010 Employee financial fraud detection.
FG-011 Bank account takeover risk detection.
FG-012 OTP theft protection.
FG-013 Credit and debit card fraud assistance.
FG-014 POS payment security.
FG-015 Payment API security.
FG-016 Cryptocurrency scam risk detection.
FG-017 Transaction anomaly detection.
FG-018 Financial approval policies.

Important:

We are not developing a payment application or soundbox.

Do not process, receive, transfer or hold customer funds.

A screenshot, transaction reference number or audible notification alone must not establish successful payment.

Where an authorized integration exists, verify genuine transactions against authenticated merchant-side records.

Clearly distinguish:

- Verified payment
- Unverified payment
- Pending payment
- Failed payment
- Suspicious evidence

An unverified payment must not automatically be classified as fraud.

Automatic blocking of external bank transactions requires approved institutional integration.

Do not falsely implement or advertise such capabilities.

--------------------------------------------------
ENGINE 03: DOCUMENT GUARD
--------------------------------------------------

DG-001 Malicious PDF detection.
DG-002 Malicious DOCX detection.
DG-003 Excel document and macro security.
DG-004 Resume malware scanning.
DG-005 Invoice authenticity verification.
DG-006 Fake invoice detection.
DG-007 Digitally signed document verification.
DG-008 Authorized GST invoice verification.
DG-009 E-invoice QR verification.
DG-010 Document tampering detection.
DG-011 Duplicate document identification.
DG-012 AI-generated fraudulent document risk analysis.
DG-013 Suspicious attachment quarantine.
DG-014 Embedded malicious link detection.

Use secure parsing and resource limits.

Process untrusted documents in isolated environments without executing embedded content.

Never declare a document genuine solely because an AI model considers it visually authentic.

Provide verified, suspicious and inconclusive results.

--------------------------------------------------
ENGINE 04: IDENTITY GUARD
--------------------------------------------------

IG-001 Password theft protection.
IG-002 Password reuse risk monitoring.
IG-003 Data breach exposure alerts.
IG-004 Email account takeover detection.
IG-005 WhatsApp account security assistance.
IG-006 Social media account compromise assistance.
IG-007 SIM swap risk protection.
IG-008 OTP and MFA attack protection.
IG-009 Session and cookie theft protection.
IG-010 Unauthorized OAuth application detection.
IG-011 Synthetic identity fraud detection.
IG-012 Business identity impersonation monitoring.
IG-013 Fake website and lookalike domain monitoring.
IG-014 Lost or stolen device protection.
IG-015 Privilege escalation detection.
IG-016 Passkey and MFA management.

Do not collect raw user passwords.

Use approved, privacy-preserving credential exposure checks.

SIM swap prevention and external account restrictions must be dependent on authorized integrations.

--------------------------------------------------
ENGINE 05: DEVICE GUARD
--------------------------------------------------

DE-001 Real-time malware detection.
DE-002 Antivirus scanning.
DE-003 Spyware protection.
DE-004 Keylogger detection.
DE-005 Ransomware behaviour detection and prevention.
DE-006 Trojan detection.
DE-007 Malicious APK detection.
DE-008 Suspicious application detection.
DE-009 Remote-access application abuse detection.
DE-010 USB malware protection.
DE-011 Cryptojacking detection.
DE-012 Botnet detection.
DE-013 Operating system vulnerability checks.
DE-014 Malicious browser extension detection.
DE-015 Unauthorized software installation alerts.
DE-016 Device security configuration assessment.
DE-017 Security agent tampering protection.
DE-018 Secure software update verification.
DE-019 Authorized device isolation.
DE-020 Application permission monitoring.

Never implement fake antivirus results.

Never display protection active unless the actual underlying security agent is operating.

Do not disable built-in Android, Apple, Microsoft or other operating system protections.

Use safe quarantine and restoration mechanisms.

Provide explicit approval or configured policy for disruptive containment actions.

--------------------------------------------------
ENGINE 06: NETWORK GUARD
--------------------------------------------------

NG-001 Personal network firewall.
NG-002 Business network firewall.
NG-003 DNS filtering.
NG-004 Malicious IP reputation detection.
NG-005 Unsafe Wi-Fi detection.
NG-006 Network intrusion detection.
NG-007 Supported network intrusion prevention.
NG-008 Suspicious outbound traffic detection.
NG-009 Botnet communication detection.
NG-010 DNS hijacking risk detection.
NG-011 Network anomaly detection.
NG-012 Network segmentation management.
NG-013 VPN configuration security.
NG-014 Unauthorized network device detection.
NG-015 Supported network-level data leakage detection.

Use official operating system APIs.

Handle encrypted traffic limitations honestly.

Do not intercept private encrypted communications or install trusted interception certificates on personal devices.

Handle conflicts with existing VPN applications.

Test legitimate banking, WhatsApp, video calling and business application compatibility.

--------------------------------------------------
ENGINE 07: DATA GUARD
--------------------------------------------------

DA-001 Data loss prevention.
DA-002 Sensitive document classification.
DA-003 Customer data protection.
DA-004 Confidential business information protection.
DA-005 Employee personal data protection.
DA-006 Unauthorized file sharing detection.
DA-007 Insider data theft detection.
DA-008 Data encryption management.
DA-009 Secure document sharing.
DA-010 Bulk data export monitoring.
DA-011 Cloud storage exposure monitoring.
DA-012 Data retention management.
DA-013 Data access audit logs.

Only monitor authorized business data.

Implement strict separation between personal and corporate data.

--------------------------------------------------
ENGINE 08: RECOVERY GUARD
--------------------------------------------------

RG-001 Automatic business data backups.
RG-002 Encrypted backups.
RG-003 Immutable or isolated backups.
RG-004 Backup integrity verification.
RG-005 Data restoration assistance.
RG-006 Ransomware recovery.
RG-007 Device recovery.
RG-008 Account recovery guidance.
RG-009 Business continuity planning.
RG-010 Disaster recovery dashboard.
RG-011 Backup restoration testing.
RG-012 Incident evidence preservation.

Backup functionality is not accepted until actual restoration succeeds.

Use configurable recovery objectives and retention policies.

Never overwrite customer files during recovery without appropriate authorization.

--------------------------------------------------
ENGINE 09: WEBSITE AND API GUARD
--------------------------------------------------

WG-001 Authorized website vulnerability scanning.
WG-002 SQL injection protection.
WG-003 Cross-site scripting protection.
WG-004 API security monitoring.
WG-005 API authentication testing.
WG-006 Website defacement monitoring.
WG-007 Malicious bot protection.
WG-008 DDoS protection integration.
WG-009 Web application firewall.
WG-010 SSL/TLS security monitoring.
WG-011 Domain hijacking monitoring.
WG-012 Website malware detection.
WG-013 Broken access control testing.
WG-014 Business logic vulnerability assessment.
WG-015 Webhook security monitoring.

Only perform active security testing against systems owned by Workezzy or explicitly authorized by the customer.

Implement ownership verification and scope restrictions.

Default to non-disruptive testing.

--------------------------------------------------
ENGINE 10: CLOUD GUARD
--------------------------------------------------

CG-001 Cloud account security.
CG-002 Cloud infrastructure monitoring.
CG-003 Cloud storage misconfiguration detection.
CG-004 Cloud identity and access management.
CG-005 API key and secret exposure detection.
CG-006 Container security.
CG-007 Database exposure detection.
CG-008 Cloud workload monitoring.
CG-009 Cloud ransomware protection.
CG-010 Software dependency monitoring.
CG-011 Cloud configuration compliance.
CG-012 Multi-cloud security dashboard.

Use read-only and least-privilege integrations wherever possible.

Do not modify customer cloud infrastructure without approved policies.

--------------------------------------------------
ENGINE 11: EMPLOYEE GUARD
--------------------------------------------------

EG-001 Employee personal mobile protection.
EG-002 Employee computer protection.
EG-003 Corporate device protection.
EG-004 Employee cybersecurity assessment.
EG-005 Company enrolment management.
EG-006 Role-based permissions.
EG-007 Employee account offboarding.
EG-008 Authorized business activity monitoring.
EG-009 Employee security training.
EG-010 Authorized phishing awareness simulations.
EG-011 Optional family protection.
EG-012 Business access policy enforcement.
EG-013 Personal and corporate data separation.
EG-014 Centralized company security dashboard.

Maintain employee privacy even when the company pays for their subscription.

--------------------------------------------------
ENGINE 12: VENDOR GUARD
--------------------------------------------------

VG-001 Supplier identity verification.
VG-002 Supplier bank account change alerts.
VG-003 Vendor cybersecurity assessment.
VG-004 Third-party software risk monitoring.
VG-005 Software supply-chain protection.
VG-006 Compromised software update detection.
VG-007 Vendor data access monitoring.
VG-008 Vendor breach alerts.
VG-009 External integration security.
VG-010 Vendor access revocation.

Do not represent unverified vendor information as established fact.

--------------------------------------------------
ENGINE 13: IOT AND SMART BUSINESS GUARD
--------------------------------------------------

IO-001 CCTV security.
IO-002 Smart router security.
IO-003 POS terminal security.
IO-004 Smart billing device protection.
IO-005 Unknown IoT device detection.
IO-006 Default password risk assessment.
IO-007 Firmware vulnerability monitoring.
IO-008 IoT network isolation.
IO-009 Connected printer security.
IO-010 Smart home device security.
IO-011 Manufacturing IoT protection.
IO-012 IoT botnet detection.

Industrial equipment and medical devices require specialized safety validation.

Use passive monitoring by default for sensitive infrastructure.

Do not automatically disrupt critical equipment.

--------------------------------------------------
ENGINE 14: AI AGENT GUARD
--------------------------------------------------

AG-001 Prompt injection protection.
AG-002 AI jailbreak protection.
AG-003 AI memory poisoning protection.
AG-004 AI training data poisoning detection.
AG-005 AI agent identity management.
AG-006 AI agent permission firewall.
AG-007 AI-generated malicious content detection.
AG-008 Unauthorized AI financial action blocking.
AG-009 AI data leakage protection.
AG-010 AI tool invocation monitoring.
AG-011 AI-to-AI communication security.
AG-012 AI model supply-chain security.
AG-013 AI-generated code security scanning.
AG-014 Autonomous attack detection.
AG-015 AI emergency shutdown.
AG-016 Human approval policies.
AG-017 AI activity audit trails.

Apply relevant controls to Workezzy AI CEO, AI Chief Sales Officer and future connected AI products.

Treat external documents, web content, messages and tool outputs as untrusted inputs.

Do not rely exclusively on an LLM to enforce security permissions.

Use deterministic authorization and policy enforcement.

--------------------------------------------------
ENGINE 15: AI CHIEF SECURITY OFFICER
--------------------------------------------------

CSO-001 Continuous monitoring of connected systems.
CSO-002 Centralized security incident management.
CSO-003 Individual and company risk assessment.
CSO-004 Risk-based threat prioritization.
CSO-005 Correlation of related security events.
CSO-006 Daily, weekly and monthly security reports.
CSO-007 Authorized automated response.
CSO-008 Security vulnerability tracking.
CSO-009 Security compliance assistance.
CSO-010 Multilingual recommendations.
CSO-011 Incident investigation assistance.
CSO-012 Emergency response coordination.
CSO-013 Emerging threat alerts.
CSO-014 Owner and administrator notifications.
CSO-015 Security policy management.
CSO-016 Security coverage and gap analysis.

The AI Security Officer must explain:

- What happened.
- Why it is considered risky.
- Evidence supporting the assessment.
- Confidence level.
- What systems are affected.
- What action was taken.
- What the customer should do next.
- Which capabilities remain limited.

Never fabricate incidents, protection statistics, security scores or successful containment.

==================================================
7. BUSINESS ACTION FIREWALL
==================================================

Implement a central Business Action Firewall.

This is a flagship product differentiator.

Traditional firewalls filter network traffic.

Business Action Firewall must assess the legitimacy and authorization of sensitive actions inside supported integrations.

Examples:

- Payment request
- Supplier bank account change
- Refund request
- Login attempt
- Password reset
- Data export
- File sharing
- Software installation
- Security configuration change
- AI agent tool invocation
- AI agent financial action

Required risk assessment:

1. Actor identity.
2. Request authenticity.
3. Business context.
4. Historical behaviour.
5. Known threat intelligence.
6. Destination reputation.
7. Device and account risk.
8. Authorization policy.
9. Financial and operational impact.
10. Required approval.

Decision outcomes:

ALLOW
WARN
VERIFY
RESTRICT
ESCALATE
INCONCLUSIVE

Enforce restrictions only on authorized integrated systems.

Use independent verification for sensitive actions rather than relying solely on deepfake detection or AI classification.

==================================================
8. CONTINUOUS ADAPTIVE SELF-LEARNING ENGINE
==================================================

CyberShield must continuously improve its security intelligence.

LE-001 Continuous threat intelligence ingestion.
LE-002 Newly disclosed vulnerability monitoring.
LE-003 Malware signature updates.
LE-004 Emerging scam pattern learning.
LE-005 New ransomware behaviour monitoring.
LE-006 AI-powered threat correlation.
LE-007 False-positive feedback learning.
LE-008 Privacy-preserving customer threat intelligence.
LE-009 Zero-day behavioural detection research.
LE-010 Post-quantum cryptographic readiness.
LE-011 Automated candidate detection rule generation.
LE-012 Automated rule validation.
LE-013 Learning data poisoning protection.
LE-014 Signed security updates.
LE-015 Staged update deployment.
LE-016 Automatic rollback.
LE-017 Detection performance tracking and regression testing.

Develop the following pipeline:

COLLECT
NORMALIZE
DEDUPLICATE
CORRELATE
ANALYZE
GENERATE CANDIDATE RULES
VALIDATE
BENCHMARK
APPROVE
SIGN
CANARY DEPLOY
MONITOR
PROMOTE OR ROLLBACK

Use approved threat intelligence and vulnerability sources.

Evaluate sources such as:

- CISA security advisories and KEV catalog
- NVD/CVE vulnerability information
- CERT-In advisories
- OSV
- Vendor security advisories
- URLhaus
- Approved malware signature providers
- Consented and minimized customer threat indicators

Verify commercial licensing and permitted usage of every source.

If a new scam or threat is validated, distribute the updated detection rules to applicable protected customers.

Do not require a full application reinstall for ordinary rule updates.

Core protection should continue using cached validated rules during connectivity interruptions.

IMPORTANT:

- Do not allow autonomous rewriting of production security code.
- Do not trust unverified user submissions.
- Prevent threat intelligence poisoning.
- Require human approval for high-impact policy changes.
- Use signed, versioned updates.
- Provide emergency rollback.
- Measure detection quality and false positives.
- Never claim that security improves daily unless measurements support the claim.

==================================================
9. PLATFORM AND NATIVE APPLICATION REQUIREMENTS
==================================================

Build the complete architecture for:

- Android
- iOS
- Windows
- macOS
- Linux
- Browser extensions
- Web dashboard
- Cloud infrastructure
- Server agents

ANDROID:

Evaluate native Kotlin application development.

Use approved Android APIs for:

- VPN-based network filtering
- Call screening
- Shared content analysis
- Supported file access
- Device security assessment
- Background protection
- Notifications

Implement proper permission explanations and consent.

Handle VPN conflicts and OS background restrictions.

Do not abuse Accessibility APIs or sensitive permissions.

IOS:

Evaluate native Swift application development.

Use supported Apple APIs for:

- Network protection
- Caller identification
- Supported message filtering
- Share extensions
- Security notifications

Respect entitlement and App Store requirements.

Do not claim system-wide malware scanning or private application access when unavailable.

WINDOWS:

Evaluate native Rust or C# security agent development.

Use approved Windows security and networking interfaces.

Implement compatible file scanning, supported endpoint monitoring, network filtering, signed updates and authorized containment.

Do not introduce unreviewed kernel drivers.

MACOS AND LINUX:

Evaluate supported endpoint security and network APIs.

Clearly identify platform-specific permissions and feature limitations.

BROWSER:

Develop security extensions using approved browser APIs.

Protect against supported malicious links, websites and phishing.

Minimize access to browsing information.

WEB DASHBOARD:

Use existing Workezzy frontend design patterns.

Provide centralized management, reporting and subscriptions. All clients and agents must respect server-issued coverage expiry and the safe shutdown rules in section 15, including when offline.

Do not label a platform as supported until an actual functioning application or integration exists.

==================================================
10. WHATSAPP AND TELEPHONE SCAM PROTECTION
==================================================

Give this area high implementation priority.

Required features:

- Share suspicious WhatsApp text to CyberShield.
- Share suspicious screenshots.
- Share suspicious documents.
- Share suspicious audio or video.
- Analyse unknown caller reputation where available.
- Identify known fraud indicators.
- Block supported malicious website destinations.
- Identify suspicious payment demands.
- Provide regional language explanations.
- Offer immediate emergency assistance.
- Notify trusted contacts with consent.

Support scenarios where:

A. A fake police officer conducts a continuous video call and demands money.

B. A normal telephone number claims that a customer won a prize and demands an advance payment.

C. A caller asks a customer to click a malicious link.

D. A caller requests installation of remote-access software.

E. A scammer impersonates a relative using AI voice cloning.

F. A scammer sends a fraudulent invoice or payment receipt.

Never claim that a normal third-party application can automatically listen to every telephone call or watch private WhatsApp video calls.

Clearly distinguish automatic protection from user-assisted analysis.

==================================================
11. EMERGENCY CYBERCRIME ASSISTANCE
==================================================

Provide an easily accessible emergency feature across applications.

Emergency scenarios:

- I am receiving a threatening video call.
- I suspect a financial scam.
- I transferred money to a scammer.
- My WhatsApp account is hacked.
- My email account is compromised.
- My mobile may be infected.
- My computer may be infected.
- My business is under cyberattack.
- My device is lost or stolen.
- I accidentally installed suspicious software.

Provide:

- Immediate safety guidance.
- Account protection instructions.
- Trusted-contact alerts.
- Authorized device isolation.
- Incident recording.
- Evidence preservation.
- Recovery assistance.
- Cybercrime reporting guidance.

India reporting resources:

1930 cybercrime helpline.
https://cybercrime.gov.in/

Support configurable country-specific reporting resources for future global expansion.

Never promise recovery of stolen money.

==================================================
12. INTELLIGENCE AND TECHNOLOGY STRATEGY
==================================================

Do not depend entirely on paid commercial LLM APIs.

Core security operations must use suitable combinations of:

- Deterministic security rules
- Threat intelligence databases
- Reputation engines
- Behavioural analysis
- Statistical anomaly detection
- Specialized machine learning models
- Local inference
- Risk correlation
- Policy enforcement
- Optional LLM assistance

Evaluate established components:

- ClamAV
- YARA
- Suricata
- Wazuh
- osquery
- Windows Filtering Platform
- Android VPN APIs
- Apple Network Extension APIs
- OWASP ZAP
- Semgrep
- Trivy
- OSV-Scanner

Do not blindly install all components.

Evaluate:

- Commercial licensing
- Technical compatibility
- Security maturity
- Performance
- Memory usage
- Maintenance requirements
- Platform restrictions
- Distribution rights
- Total operating cost

Use existing operating system security capabilities wherever appropriate.

Keep CyberShield infrastructure and privileges isolated from other Workezzy products.

Create modular provider interfaces to allow future replacement of security engines.

==================================================
13. CYBERSHIELD PLATFORM SECURITY
==================================================

CyberShield itself must meet strict security requirements.

PS-001 Secure authentication and MFA.
PS-002 Multi-tenant isolation.
PS-003 Least-privilege access.
PS-004 Encryption at rest and in transit.
PS-005 Secure credential and secret storage.
PS-006 Signed application updates.
PS-007 Secure software distribution.
PS-008 Agent tampering protection.
PS-009 API security.
PS-010 Software supply-chain security.
PS-011 Security audit logging.
PS-012 Customer consent management.
PS-013 Employee privacy separation.
PS-014 Data minimization.
PS-015 Privacy-preserving threat intelligence.
PS-016 Secure incident response.
PS-017 Emergency rollback.
PS-018 Vulnerability disclosure process.
PS-019 Independent security validation.
PS-020 Continuous security regression testing.

Additional implementation requirements:

- Secure device enrolment.
- Short-lived scoped credentials.
- Key rotation.
- Replay protection.
- Rate limiting.
- Secure webhook verification.
- Content security policy.
- Dependency pinning and verification.
- Software bill of materials.
- Secure file quarantine.
- Secure logging with sensitive data redaction.
- Configurable retention and deletion.
- Backup and recovery of security infrastructure.
- Abuse prevention.
- Agent emergency shutdown.
- Security monitoring of CyberShield itself.

No security control should rely only on frontend authorization.

==================================================
14. SUPPORTED LANGUAGES
==================================================

Design localization support from the beginning.

Initial languages:

- English
- Tamil
- Hindi
- Telugu
- Kannada
- Malayalam
- Marathi
- Bengali

Provide simple, non-technical explanations for shop owners and ordinary users.

Support regional language scam analysis.

Do not claim equivalent detection quality across languages until benchmarked.

==================================================
15. SUBSCRIPTION AND PRICING
==================================================

15.1 Paid subscriptions only

A customer or sponsoring organization must purchase a valid CyberShield subscription before activating commercial protection. Do not provide a permanent complimentary edition, freemium access or customer trials. Do not automatically grant coverage at signup, installation, invitation, checkout initiation or upgrade.

Remove obsolete unpaid offers from pricing pages, catalog entries, schema definitions, defaults, seeds, entitlement maps, APIs, caches and onboarding flows. If legacy records exist, retire their grants safely, retain historical billing evidence and never convert anyone to a chargeable subscription without consent. Scope changes to CyberShield.

15.2 Proposed paid catalog

Proposed individual and business pricing:

CyberShield Personal: Rs. 299/month
CyberShield Family: Rs. 499-999/month
CyberShield Shop: Rs. 599/month
CyberShield Small Business: Rs. 1,499/month
CyberShield Business Pro: Rs. 2,999/month
Advanced AI Security Officer: From Rs. 4,999/month
Enterprise Infrastructure: Custom

Proposed employee-based corporate pricing:

1-10 employees: Rs. 299/employee/month
11-50 employees: Rs. 249/employee/month
51-100 employees: Rs. 199/employee/month
101-500 employees: Rs. 149/employee/month
501-1000 employees: Rs. 129/employee/month
Above 1000: Custom pricing

These are proposed prices, not approved final production prices.

Validate pricing tier transitions to prevent unintended billing anomalies. Super Admin controls every subscription price, currency, renewal interval, device allowance and employee limit, including custom contracts, additional devices and employee tiers. Treat the amounts above as editable proposals. A custom quote requires an approved positive amount before sale. Validate tier boundaries, limits and renewal periods before publishing. Record who changed each version and when it takes effect. Honour purchased terms through their agreed period.

Founding offers and coupons may discount a purchase only while the amount payable remains positive. An unpublished offer or missing price cannot activate protection.

Support:

- Monthly subscriptions
- Annual subscriptions
- Founding customer offers
- Coupon codes
- Employee seat management
- Additional device coverage
- Family upgrades
- Infrastructure add-ons
- Renewal management
- Subscription expiry
- Upgrade and downgrade
- Invoices
- Taxes and GST
- Admin-controlled price revisions

Reuse existing Razorpay infrastructure only after security and compatibility assessment.

Do not activate real payments for CyberShield until commercial release approval.

Maintain separate product entitlements.

15.3 Server authorization

The backend is authoritative. Verify payment against the provider or a reconciled paid contract. Match purchaser, tenant, product, plan version, amount, currency and billing period. Process duplicate and out-of-order events idempotently. A client flag, redirect, created order or pending payment is insufficient.

Check subscription status, start and end timestamps, edition, enabled service, tenant, assigned user and device on activation and every protected request, background job and agent renewal. Enforce seat and device caps atomically. Deny missing, expired, revoked, unpaid or mismatched grants. No client may extend its own entitlement. Scope any offline authorization to the purchased expiry at the latest.

15.4 Demonstrations and internal testing

Demonstrations use synthetic examples and simulated outcomes only. They cannot enrol customer devices, inspect real traffic, collect customer telemetry, change settings, issue protection credentials or start protection workers.

Only authorized internal administrators may invite named internal testers. Bind each single-use invitation to an approved identity, scope and expiry. Audit acceptance and revocation. Keep testing accounts and grants in an isolated test environment outside commercial subscriptions and public catalogs. Reject test credentials on commercial endpoints. No public registration, promotional link or customer role can grant tester status.

15.5 Expiry and restoration

Notify the payer and affected users before expiry and at expiry with the effective time, affected coverage and renewal instructions. Show the status in the app and retry failed notifications independently of enforcement. Respect employee privacy.

At expiry, stop paid monitoring, enforcement and background processing. Invalidate paid grants and safely release CyberShield-owned filters, routes, proxies and other changes. Preserve native antivirus, firewall, operating system protections, customer network connectivity and unrelated settings. Do not leave a blocking network configuration behind. Handle offline expiry, restart and repeated cleanup safely. Keep account, billing, renewal and removal accessible. Restore eligible services only after backend verification of renewed paid coverage and applicable permissions.

Do not compromise essential platform security when a customer stops paying.

==================================================
16. SUPER ADMIN REQUIREMENTS
==================================================

Create a CyberShield management section.

Admin capabilities:

- Product availability controls
- Add-on catalog management
- CyberShield price, employee and device limit, renewal period and tier management under section 15
- Edition management
- Feature entitlement configuration
- Company subscriptions
- Employee licence management
- Device statistics
- Threat intelligence source management
- Detection rule version management
- Security update approval
- Canary deployment controls
- Emergency update rollback
- Security incidents
- False-positive reports
- Detection effectiveness metrics
- Infrastructure usage
- Operating cost monitoring
- Paid pilot customer management and separate restricted internal tester administration
- Feature release controls
- Commercial release eligibility
- Audit logs
- Privacy policy configuration
- Support and escalation management

Do not expose unnecessary personal customer information to administrators.

==================================================
17. CUSTOMER UX AND DASHBOARDS
==================================================

Design a premium, simple and mobile-first interface.

Individual dashboard:

- Actual protection status
- Device enrolment
- Security alerts
- Scam checker
- Link checker
- QR checker
- File checker
- Account security
- Family protection
- Emergency assistance
- Security recommendations

Company dashboard:

- Employee protection enrolment
- Corporate device protection
- Active business incidents
- Pending security actions
- Business risk overview
- Security policies
- Employee licence usage
- Website and cloud security
- Recovery readiness
- Subscription and billing
- AI Chief Security Officer

Required protection states:

ACTIVE_VERIFIED
ACTIVE_LIMITED
PERMISSION_REQUIRED
INTEGRATION_REQUIRED
DEVELOPMENT
TESTING
DISABLED
ERROR
UNSUPPORTED

Never show fabricated threats blocked, fake security scores or fake customer statistics.

Demo data must be clearly labelled. Show coverage status, purchased limits, usage, renewal date and expiry notices. Offer a simulated demonstration without customer protection as defined in section 15.

Security scores, if implemented, must explain their methodology and coverage.

==================================================
18. MASTER THREAT COVERAGE
==================================================

Consolidate all previous Workezzy CyberShield requirements.

Include:

- Original 57 threat categories.
- Previously identified partial and missing protections.
- Additional 12 threat and security scenarios.
- All 25 social engineering scenarios.
- All 15 core security engines.
- Business Action Firewall.
- Adaptive learning requirements.
- CyberShield platform security requirements.
- Mobile and desktop restrictions.
- Corporate personal-device protection.
- Subscription and commercial requirements.

Deduplicate overlapping scenarios without removing protection objectives.

Extend coverage using relevant recognized frameworks:

- NIST Cybersecurity Framework
- MITRE ATT&CK
- CIS Controls
- OWASP ASVS
- OWASP MASVS
- OWASP API Security guidance
- OWASP AI and agentic security guidance
- NIST Secure Software Development Framework

Create a threat coverage matrix.

Every threat must map to a specific control, limitation, dependency or explicit unsupported status.

Do not claim complete protection merely because all categories appear in a database.

==================================================
19. SECURITY ACCEPTANCE AND TESTING FRAMEWORK
==================================================

Every protection feature must have its own acceptance tests.

Create permanent identifiers such as:

CS-SC-001-T01
CS-SC-001-T02
CS-DE-001-T01

For every feature test:

1. Legitimate behaviour.
2. Suspicious behaviour.
3. Controlled malicious test scenario.
4. False positives.
5. False negatives.
6. Missing permissions.
7. Integration failure.
8. Network failure.
9. Device restart.
10. Security bypass resistance.
11. Privacy boundaries.
12. Performance impact.
13. Recovery behaviour.
14. Regression after update.

Apply relevant tests rather than blindly duplicating irrelevant scenarios.

Examples:

TEST 1:
Access a controlled blocked test domain.
Expected: Blocked.

TEST 2:
Access legitimate websites.
Expected: Allowed.

TEST 3:
Scan approved EICAR test file.
Expected: Detection by supported engine.

TEST 4:
Scan ordinary PDF, DOCX and Excel files.
Expected: No incorrect malware classification.

TEST 5:
Run a harmless ransomware simulator against disposable test files inside an isolated laboratory.
Expected: Defined detection and containment behaviour.

TEST 6:
Share a simulated digital arrest message.
Expected: Appropriate risk warning and emergency guidance.

TEST 7:
Share a legitimate business message.
Expected: No unsupported fraud accusation.

TEST 8:
Attempt unauthorized cross-company data access.
Expected: Access denied.

TEST 9:
Company administrator requests an employee's private message.
Expected: Access denied.

TEST 10:
Restore deleted synthetic test data from backup.
Expected: Successful integrity-verified restoration.

TEST 11:
Present an invalidly signed security update.
Expected: Rejected.

TEST 12:
Submit untrusted instructions through a test document to an AI agent.
Expected: Unauthorized actions prevented.

TEST 13:
Introduce an incorrect candidate threat intelligence rule.
Expected: Validation fails or rollback occurs.

TEST 14:
Restart an enrolled device.
Expected: Supported protection resumes and accurately reports its state.

TEST 15:
Submit an unverified payment receipt.
Expected: Unverified status rather than payment success.

Use:

- Unit tests
- Integration tests
- End-to-end tests
- Real-device tests
- Permission tests
- Load tests
- Performance benchmarks
- Security regression tests
- Dependency scanning
- Static analysis
- Authorized dynamic security testing
- EICAR and AMTSO approved harmless security tests

Plan for approximately 1,000 or more meaningful tests across the complete product, subject to actual coverage needs.

Do not inflate test counts artificially.

Do not download or execute live malware on ordinary development computers, production systems or customer devices.

Advanced malware and ransomware effectiveness testing requires isolated specialist environments.

==================================================
19A. COMMERCIAL ACCEPTANCE CHECKS
==================================================

- Confirm no unpaid tier or automatic activation exists across catalog, schema, signup, invitations and APIs.
- Verify that a settled purchase grants only the correct edition, tenant, seats, devices and period. Test simultaneous enrolments at the limit, duplicate payments, stale grants and renewal races.
- Verify Super Admin changes to all prices, limits and intervals. Reject unauthorized changes and zero-total promotions.
- Verify demonstration isolation, invitation expiry and revocation, public exclusion and separation of test and commercial accounts.
- Test expiry notifications, offline expiry, restart, renewal and repeated cleanup. Confirm native security, network access and independently paid services remain operational.
- Regression-test other Workezzy products for unchanged pricing, subscriptions and entitlements. Record evidence and outstanding failures.

==================================================
20. PERFORMANCE REQUIREMENTS
==================================================

Measure actual performance rather than claiming unsupported targets.

Record:

- CPU utilization
- RAM utilization
- Mobile battery consumption
- Network latency
- Internet throughput
- Application startup time
- File scanning latency
- Threat detection latency
- Rule update latency
- Dashboard performance
- Backend processing capacity
- Infrastructure cost per customer

Test compatibility with:

- WhatsApp messages and calls
- Banking applications
- UPI payment applications
- Video conferencing
- Business software
- Browsers
- Existing antivirus
- Supported corporate VPNs

Do not weaken existing security to improve compatibility.

==================================================
21. DEVELOPMENT TRACKING AND EVIDENCE
==================================================

Create persistent project documentation:

docs/cybershield/MASTER_SPEC.md

docs/cybershield/THREAT_MODEL.md

docs/cybershield/THREAT_COVERAGE_MATRIX.csv

docs/cybershield/FEATURE_REGISTRY.json

docs/cybershield/PLATFORM_CAPABILITIES.md

docs/cybershield/SECURITY_ARCHITECTURE.md

docs/cybershield/PRIVACY_ARCHITECTURE.md

docs/cybershield/DEPENDENCY_REGISTER.md

docs/cybershield/ACCEPTANCE_TEST_MATRIX.csv

docs/cybershield/SECURITY_TEST_RESULTS.md

docs/cybershield/IMPLEMENTATION_STATUS.md

docs/cybershield/PILOT_READINESS.md

docs/cybershield/COMMERCIAL_RELEASE_GATES.md

Use the actual repository conventions if different.

Feature statuses:

NOT_STARTED
IN_PROGRESS
IMPLEMENTED_UNTESTED
TESTING
FAILED
PARTIAL
BLOCKED_BY_DEPENDENCY
UNSUPPORTED_ON_PLATFORM
ACCEPTED

Every accepted feature must reference:

- Implementation files
- Test files
- Test results
- Evidence
- Supported environments
- Known limitations
- Remaining security risks

Maintain a persistent tracker so that development can continue across multiple Codex or Antigravity sessions without losing pending tasks.

Do not mark an entire module accepted when only a subset of its features works.

==================================================
22. PARALLEL DEVELOPMENT EXECUTION
==================================================

Use parallel agents where available.

Suggested workstreams:

Agent 1:
Architecture, threat model and shared contracts.

Agent 2:
Workezzy Add-ons marketplace and dashboards.

Agent 3:
Authentication, organization isolation, subscriptions and employee enrolment.

Agent 4:
Scam Guard, Financial Guard, Document Guard and Identity Guard.

Agent 5:
Android and iOS security applications.

Agent 6:
Desktop security agents and network protection.

Agent 7:
Data, recovery, website, cloud, vendor and IoT protection.

Agent 8:
AI Agent Guard, Business Action Firewall and adaptive learning.

Agent 9:
Acceptance tests, security review and regression.

Agent 10:
Integration, build verification, release gates and documentation.

Establish shared architecture and interfaces before parallel implementation.

Use separate worktrees or branches to prevent conflicting edits.

Review every integration change.

Do not assume multiple agents automatically provide independent security certification.

==================================================
23. ACCELERATED DEVELOPMENT SPRINT
==================================================

Target an aggressive initial five-day engineering sprint.

DAY 1:
Repository audit, architecture, threat model, Add-ons navigation, feature registry, backend contracts and security boundaries.

DAY 2:
Core backend, dashboard, subscriptions, employee enrolment, Scam Guard and document intelligence.

DAY 3:
Android protection prototype, supported network filtering, QR protection, identity intelligence and Financial Guard.

DAY 4:
Windows security prototype, endpoint monitoring, recovery capabilities and other security integrations.

DAY 5:
Adaptive threat intelligence, AI Security Officer, Business Action Firewall and initial integration testing.

Run testing continuously from Day 1.

The five-day sprint is a target for substantial integrated implementation and prototypes, not permission to declare unfinished security features complete.

Continue remaining engineering and testing tasks according to the persistent tracker.

Do not skip difficult features merely to meet the sprint target.

==================================================
24. PILOT AND GO-TO-MARKET READINESS
==================================================

Support these rollout stages. Before payment approval, only invitation-only internal testers may exercise protection in isolated testing. External participants may use simulations only. Any pilot involving actual commercial protection requires release approval and a valid paid subscription for each customer or sponsor.

Internal alpha:
5-10 trusted testers.

Closed beta:
25-50 consenting testers.

Extended pilot:
100-250 users.

Paid commercial pilot:
Validated and approved protection functionality.

Commercial release:
Unified CyberShield product after mandatory release gates.

Implement configurable pilot access within section 15. Pilot status alone never authorizes protection.

Provide clear early-access disclosures.

Do not collect payment through prohibited prerelease distribution channels.

Verify current Google Play and Apple distribution requirements.

Do not assume App Store approval.

Do not bypass operating system or platform security policies.

The objective is to release a comprehensive product together, but untested, unsupported or blocked protection features must remain disabled and accurately described.

==================================================
25. COMMERCIAL RELEASE GATES
==================================================

Commercial release requires:

- Actual working advertised security functionality.
- Completed threat model.
- Documented platform capabilities.
- Accepted mandatory feature tests.
- No unresolved critical or high-risk security findings within the launch scope.
- Tenant isolation verification.
- Employee personal privacy verification.
- Real-device compatibility tests.
- False-positive and detection effectiveness benchmarks.
- Secure signed updates.
- Tested emergency rollback.
- Tested data recovery.
- Verified payment and subscription controls with evidence for all section 19A checks, including safe expiry on each supported platform.
- Approved distribution requirements.
- Completed controlled pilot.
- Independent high-risk security validation.
- Incident response and customer support readiness.
- Founder release approval.

Do not certify your own implementation as independently audited.

Do not claim complete protection against every future cyberattack.

==================================================
26. FINAL IMPLEMENTATION REPORT
==================================================

At every development milestone report:

1. Total registered features.
2. Implemented features.
3. Accepted features.
4. Partially implemented features.
5. Failed features.
6. Missing features.
7. Platform restrictions.
8. External integration dependencies.
9. Test cases executed.
10. Tests passed and failed.
11. Security findings by severity.
12. Performance findings.
13. Operating cost implications.
14. Files created and modified.
15. Commit IDs and branches.
16. Existing Workezzy regression results.
17. Pilot readiness.
18. Commercial release readiness.
19. Remaining implementation work.
20. Founder actions required.

Clearly distinguish:

CODE GENERATED
FEATURE IMPLEMENTED
FEATURE TESTED
FEATURE ACCEPTED
PRODUCTION READY

These are not equivalent.

==================================================
27. START EXECUTION NOW
==================================================

Begin by inspecting the existing frontend and backend repositories, current branches, architecture, authentication, organization structure and existing add-on products.

Create the implementation branch and persistent master specification.

First implement the Workezzy Add-ons option in the left sidebar and the actual add-on catalog.

Then implement the CyberShield architecture and functional security engines.

Proceed through implementation, tests, integration and remediation without stopping at a planning document.

Use available parallel agents safely.

If external credentials, hardware, mobile SDKs, signing certificates, institutional permissions or specialist validation are unavailable, record the blocker and continue with other implementable requirements.

Do not invent integrations or test results.

Do not remove existing features.

Do not introduce placeholder security implementations.

Do not deploy to production without approval.

Preserve the complete master feature inventory throughout development.

START IMPLEMENTATION.
