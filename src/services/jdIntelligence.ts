import { AIFactory } from './ai/aiFactory.js';
import { MATCH_RULES, MatchRule } from '../config/constants.js';
import { SkillKnowledgeService } from './skillKnowledgeService.js';
import { UNIVERSAL_CANONICAL_CATALOG, ICanonicalSkillDefinition } from './canonicalSkillCatalog.js';
import { wrapUntrustedDocument, sanitizeAiJdPayload } from '../utils/aiSecurity.js';
import { ExtractionCacheService, computeSha256, normalizeTextForHash } from './extractionCacheService.js';

export const JD_INTELLIGENCE_VERSION = '3.2.2-skill-boundaries';
export const JD_CACHE_SCHEMA_VERSION = '3.2.1';

// ============================================================================
// STAGE 1: UNIVERSAL MULTI-DOMAIN RECRUITMENT TAXONOMY (11 DOMAINS)
// ============================================================================

export type UniversalDomain =
  | 'it_software'
  | 'cloud_devops'
  | 'data_ai'
  | 'cybersecurity'
  | 'hr_recruitment'
  | 'sales_marketing'
  | 'finance_accounting'
  | 'healthcare_lifesciences'
  | 'engineering_manufacturing'
  | 'operations_supply_chain'
  | 'general_professional';

export interface DomainMetadata {
  key: UniversalDomain;
  displayName: string;
  jobFamilies: string[];
  keywords: string[];
  patterns: RegExp[];
  sampleTitles: string[];
}

export const UNIVERSAL_DOMAIN_TAXONOMY: Record<UniversalDomain, DomainMetadata> = {
  cloud_devops: {
    key: 'cloud_devops',
    displayName: 'Cloud, DevOps & Infrastructure',
    jobFamilies: [
      'Cloud Engineering',
      'DevOps Engineering',
      'Site Reliability Engineering',
      'Cloud Architecture',
      'Cloud Migration',
      'Infrastructure Engineering',
    ],
    keywords: [
      'aws', 'azure', 'gcp', 'cloud', 'devops', 'sre', 'site reliability', 'kubernetes', 'k8s',
      'docker', 'terraform', 'cloudformation', 'ansible', 'helm', 'jenkins', 'gitlab ci',
      'ec2', 's3', 'lambda', 'ecs', 'eks', 'cloud migration', 'rehost', 'replatform', 'refactor',
      'vpc', 'iam', 'cloudwatch', 'workload migration', 'bedrock', 'direct connect',
      'argocd', 'prometheus', 'grafana', 'github actions', 'azure devops', 'linux', 'bash',
    ],
    patterns: [
      /\b(aws|azure|gcp|cloud|devops|sre|site reliability|kubernetes|k8s|docker|terraform|infrastructure|ci\/cd)\b/i,
      /\b(cloud migration|workload migration|rehost|replatform|cloud architect|solutions architect|argocd|prometheus|grafana)\b/i,
    ],
    sampleTitles: [
      'Senior AWS Migration Engineer',
      'DevOps Engineer',
      'Cloud Solutions Architect',
      'Site Reliability Engineer',
      'Infrastructure Engineer',
    ],
  },
  data_ai: {
    key: 'data_ai',
    displayName: 'Data Engineering, AI & Machine Learning',
    jobFamilies: [
      'Machine Learning Engineering',
      'AI / LLM Engineering',
      'Data Engineering',
      'Data Science',
      'Generative AI',
      'Business Intelligence',
    ],
    keywords: [
      'data engineer', 'data scientist', 'machine learning', 'ml', 'ai / ml engineer', 'ai/ml engineer',
      'artificial intelligence', 'gen ai', 'genai', 'generative ai', 'llm', 'deep learning', 'neural network',
      'neural networks', 'chatbot', 'chatbots', 'image processing', 'feature engineering', 'data preprocessing',
      'model evaluation', 'cloud ai', 'pytorch', 'tensorflow', 'spark', 'pyspark',
      'databricks', 'snowflake', 'bigquery', 'nlp', 'computer vision', 'data warehouse', 'etl',
      'bedrock', 'langchain', 'hugging face', 'vector db',
    ],
    patterns: [
      /\b(data engineer|data science|data scientist|machine learning|ai\s*\/\s*ml\s*engineer|artificial intelligence|gen\s*ai|generative ai|llm|nlp)\b/i,
      /\b(deep learning|neural networks?|chatbots?|image processing|feature engineering|data preprocessing|model evaluation|pytorch|tensorflow|spark|databricks|snowflake|bigquery|etl pipeline|rag)\b/i,
    ],
    sampleTitles: [
      'AI / ML Engineer',
      'Senior Machine Learning Engineer',
      'Data Engineer',
      'Generative AI Architect',
      'Data Scientist',
      'BI Developer',
    ],
  },
  cybersecurity: {
    key: 'cybersecurity',
    displayName: 'Cybersecurity & Information Security',
    jobFamilies: [
      'Security Operations (SOC)',
      'Penetration Testing & Red Teaming',
      'Vulnerability Management',
      'Cloud Security',
      'Identity & Access Management (IAM)',
      'Security Compliance & GRC',
    ],
    keywords: [
      'cybersecurity', 'information security', 'soc', 'siem', 'penetration testing', 'pen test',
      'cissp', 'ceh', 'cism', 'incident response', 'vulnerability', 'firewall', 'zero trust',
      'threat detection', 'iam', 'identity and access', 'iso 27001', 'nist', 'pci dss', 'spluk', 'sentinel',
      'security architect', 'cloud security', 'infosec', 'saviynt', 'identity platform', 'iga',
      'identity governance', 'access management', 'sailpoint', 'eic',
    ],
    patterns: [
      /\b(cybersecurity|infosec|information security|soc analyst|penetration test|pen test|vulnerability management)\b/i,
      /\b(siem|firewall|threat intelligence|incident response|cissp|cism|ceh|zero trust|grc)\b/i,
      /\b(security\s+architect|cloud\s+security|security\s+engineer|identity\s+architect|iam\s+architect|(?:network|application|app|endpoint|cyber|it|data)\s+security)\b/i,
      /\b(iam|identity\s+(?:and|&)\s+access|saviynt|sailpoint|iga|identity\s+governance|cyberark|okta|sod|ars|access\s+management)\b/i,
    ],
    sampleTitles: [
      'Cybersecurity Specialist',
      'Information Security Analyst',
      'SOC Lead',
      'Penetration Tester',
      'Security Architect',
      'Saviynt Security Architect',
      'Cloud Security Architect',
      'IAM Architect',
    ],
  },
  it_software: {
    key: 'it_software',
    displayName: 'Software Engineering & IT',
    jobFamilies: [
      'Full Stack Development',
      'Backend Development',
      'Frontend Development',
      'Mobile Application Development',
      'QA & Automation Testing',
      'Systems Engineering',
    ],
    keywords: [
      'software engineer', 'developer', 'frontend', 'backend', 'fullstack', 'full stack',
      'java', 'python', 'c#', '.net', 'c++', 'javascript', 'typescript', 'react', 'angular',
      'vue', 'node.js', 'spring boot', 'microservices', 'mobile app', 'ios', 'android', 'qa engineer',
      'rest api', 'graphql', 'golang', 'ruby on rails',
      'qa', 'testing', 'automation testing', 'manual testing', 'selenium', 'playwright', 'cypress',
      'jmeter', 'postman', 'testng', 'sdet', 'test engineer', 'regression testing', 'api testing',
      'kafka', 'redis', 'postgresql', 'mongodb', 'next.js', 'fastapi', 'django', 'flask',
    ],
    patterns: [
      /\b(software engineer|software developer|backend developer|frontend developer|full stack|fullstack|web developer)\b/i,
      /\b(java|spring boot|react|node\.js|typescript|c#|\.net|c\+\+|golang|ruby|microservices|api)\b/i,
      /\b(qa\s+(?:engineer|analyst|lead|tester)|sdet|automation\s+testing|manual\s+testing|selenium|playwright|cypress|testng|jmeter|postman)\b/i,
    ],
    sampleTitles: [
      'Senior Java Developer',
      'Full Stack Engineer',
      'Frontend Developer (React)',
      'Backend Engineer (Node.js)',
      'QA Automation Engineer',
    ],
  },
  hr_recruitment: {
    key: 'hr_recruitment',
    displayName: 'HR & Recruitment',
    jobFamilies: [
      'Talent Acquisition',
      'Human Resources Management',
      'People Operations',
      'HR Business Partnering (HRBP)',
      'Compensation & Benefits',
      'HR Operations & Payroll',
    ],
    keywords: [
      'recruiter', 'talent acquisition', 'human resources', 'hr manager', 'hr generalist', 'hrbp',
      'sourcing', 'candidate screening', 'applicant tracking', 'ats', 'onboarding', 'payroll',
      'employee relations', 'talent management', 'people operations', 'hiring', 'workday', 'greenhouse',
      'it recruiter', 'non-it recruiter', 'us recruiter', 'boolean search', 'naukri', 'linkedin recruiter',
      'end-to-end recruitment', 'headhunting', 'offer negotiation', 'interview coordination',
    ],
    patterns: [
      /\b(recruiter|talent acquisition|human resources|hr manager|hrbp|hr generalist|people operations)\b/i,
      /\b(sourcing candidates|employee relations|onboarding|applicant tracking system|workday|talent management|boolean search|naukri|linkedin recruiter)\b/i,
    ],
    sampleTitles: [
      'Technical Recruiter',
      'Talent Acquisition Lead',
      'HR Business Partner',
      'People Operations Specialist',
      'HR Generalist',
    ],
  },
  sales_marketing: {
    key: 'sales_marketing',
    displayName: 'Sales, Marketing & Growth',
    jobFamilies: [
      'Direct & Enterprise Sales',
      'Business Development (BDR/SDR)',
      'Account Management',
      'Digital & Performance Marketing',
      'Product Marketing',
      'Content & Brand Strategy',
    ],
    keywords: [
      'sales', 'business development', 'account executive', 'bdr', 'sdr', 'marketing', 'digital marketing',
      'seo', 'sem', 'content marketing', 'lead generation', 'salesforce', 'crm', 'growth marketing',
      'pipeline generation', 'quota attainment', 'outbound sales', 'inbound marketing', 'hubspot',
      'b2b sales', 'b2c sales', 'cold calling', 'saas sales', 'sales executive', 'relationship manager',
      'territory sales', 'key account', 'zoho crm', 'pipedrive', 'account management',
    ],
    patterns: [
      /\b(account executive|business development|bdr|sdr|sales manager|sales executive|digital marketing|marketing manager|relationship manager)\b/i,
      /\b(lead generation|quota attainment|salesforce|hubspot|zoho crm|cold calling|b2b sales|saas sales|seo|sem|growth marketing|pipeline)\b/i,
    ],
    sampleTitles: [
      'Account Executive',
      'Business Development Manager',
      'Digital Marketing Strategist',
      'Growth Marketing Lead',
      'Inside Sales Specialist',
    ],
  },
  finance_accounting: {
    key: 'finance_accounting',
    displayName: 'Finance, Accounting & Auditing',
    jobFamilies: [
      'Corporate Accounting',
      'Financial Planning & Analysis (FP&A)',
      'Auditing & Compliance',
      'Taxation & Regulatory Reporting',
      'Treasury & Risk Management',
    ],
    keywords: [
      'finance', 'accounting', 'accountant', 'financial analyst', 'chartered accountant', 'ca',
      'cpa', 'auditing', 'internal audit', 'taxation', 'gst', 'balance sheet', 'p&l',
      'financial modeling', 'general ledger', 'accounts payable', 'accounts receivable', 'ifrs', 'gaap', 'tally', 'sap fico',
      'tally prime', 'zoho books', 'bank reconciliation', 'tds', 'gst filing', 'statutory audit', 'bookkeeping',
      'trial balance', 'invoicing', 'payroll accounting', 'tax return', 'financial reporting',
    ],
    patterns: [
      /\b(accountant|financial analyst|chartered accountant|cpa|finance manager|auditor|internal audit|bookkeeper)\b/i,
      /\b(general ledger|balance sheet|profit and loss|p&l|ifrs|gaap|accounts payable|accounts receivable|taxation|gst|tds|tally|zoho books|bank reconciliation|statutory audit)\b/i,
    ],
    sampleTitles: [
      'Senior Financial Analyst',
      'Chartered Accountant (CA)',
      'Staff Accountant',
      'Internal Audit Lead',
      'Finance Manager',
    ],
  },
  healthcare_lifesciences: {
    key: 'healthcare_lifesciences',
    displayName: 'Healthcare & Life Sciences',
    jobFamilies: [
      'Clinical Medicine & Nursing',
      'Pharmaceutical & Pharmacology',
      'Biotechnology & Clinical Research',
      'Medical Coding & Health Informatics',
      'Regulatory Affairs & Compliance',
    ],
    keywords: [
      'healthcare', 'clinical', 'hospital', 'nurse', 'physician', 'doctor', 'patient care',
      'pharmacist', 'pharmaceutical', 'biotechnology', 'clinical trial', 'gcp', 'fda',
      'medical coding', 'ehr', 'emr', 'pathology', 'diagnostics', 'telemedicine', 'biotech',
    ],
    patterns: [
      /\b(nurse|physician|doctor|pharmacist|clinical research|patient care|hospital|biotech|pharma)\b/i,
      /\b(clinical trial|good clinical practice|gcp|fda compliance|medical coding|ehr|emr|pharmacology)\b/i,
    ],
    sampleTitles: [
      'Clinical Research Associate',
      'Registered Nurse (RN)',
      'Medical Officer',
      'Pharmacovigilance Specialist',
      'Regulatory Affairs Manager',
    ],
  },
  engineering_manufacturing: {
    key: 'engineering_manufacturing',
    displayName: 'Mechanical, Electrical, Civil & Manufacturing',
    jobFamilies: [
      'Mechanical Design & Engineering',
      'Electrical & Embedded Systems',
      'Civil & Structural Engineering',
      'Manufacturing & Production',
      'Quality Control & Six Sigma',
    ],
    keywords: [
      'mechanical engineer', 'electrical engineer', 'civil engineer', 'manufacturing', 'production engineer',
      'cad', 'solidworks', 'autocad', 'plc', 'scada', 'embedded systems', 'quality engineering',
      'six sigma', 'lean manufacturing', 'cnc', 'tooling', 'structural engineering', 'hvac', 'matlab',
    ],
    patterns: [
      /\b(mechanical engineer|electrical engineer|civil engineer|manufacturing engineer|production engineer)\b/i,
      /\b(solidworks|autocad|plc programming|scada|lean manufacturing|cnc machining|structural design)\b/i,
    ],
    sampleTitles: [
      'Mechanical Design Engineer',
      'Electrical Systems Engineer',
      'Civil Project Engineer',
      'Quality Control Lead',
      'Manufacturing Operations Specialist',
    ],
  },
  operations_supply_chain: {
    key: 'operations_supply_chain',
    displayName: 'Operations, Supply Chain & Logistics',
    jobFamilies: [
      'Supply Chain Management',
      'Logistics & Freight Forwarding',
      'Warehouse & Fulfillment Operations',
      'Procurement & Strategic Sourcing',
      'Inventory Planning & Control',
    ],
    keywords: [
      'supply chain', 'logistics', 'warehouse', 'procurement', 'inventory', 'sourcing',
      'supply chain manager', 'logistics coordinator', 'vendor management', 'freight',
      'import export', 'distribution', 'materials management', 'purchase order', '3pl',
    ],
    patterns: [
      /\b(supply chain|logistics|warehouse manager|procurement manager|inventory management)\b/i,
      /\b(vendor management|distribution center|freight forwarding|materials planning|purchase order|3pl)\b/i,
    ],
    sampleTitles: [
      'Supply Chain Manager',
      'Procurement Lead',
      'Logistics Operations Specialist',
      'Warehouse Supervisor',
      'Inventory Analyst',
    ],
  },
  general_professional: {
    key: 'general_professional',
    displayName: 'Customer Support, Administration & General Professional',
    jobFamilies: [
      'General Operations',
      'Product & UI/UX Design',
      'Customer Support & Help Desk',
      'Executive Administration',
      'Office & Facilities Management',
      'Client Services & Success',
    ],
    keywords: [
      'customer support', 'customer service', 'administrative assistant', 'office manager',
      'executive assistant', 'help desk', 'call center', 'operations associate', 'data entry',
      'client services', 'front desk', 'receptionist', 'reception', 'visitor management',
      'office administration', 'zendesk', 'ticketing',
    ],
    patterns: [
      /\b(customer support|customer service|executive assistant|office manager|administrative assistant)\b/i,
      /\b(help desk|client services|call center representative|front office|front desk|receptionist|office administration|visitor management|zendesk)\b/i,
    ],
    sampleTitles: [
      'Customer Support Specialist',
      'Executive Assistant',
      'Office Manager',
      'Client Success Representative',
      'Administrative Coordinator',
    ],
  },
};

// ============================================================================
// STAGE 1 INTERFACES
// ============================================================================

export interface JDSectionSegmentation {
  header: string;
  summary: string;
  responsibilities: string;
  requirements: string;
  preferred: string;
  education: string;
  certifications: string;
  other: string;
  rawSnippetMap: Record<string, string>;
}

export interface ExtractedEducation {
  degreeLevel: string;
  fieldOfStudy?: string;
  isMandatory: boolean;
  rawSnippet: string;
  section: string;
}

export interface ExtractedCertification {
  certificationName: string;
  isMandatory: boolean;
  verificationTier?: 'required' | 'preferred' | 'optional';
  rawSnippet: string;
  section: string;
}

export type SkillCategory6 =
  | 'technical'
  | 'functional'
  | 'communication'
  | 'tools_technologies'
  | 'process_specific'
  | 'certification'
  | 'general';

export type SkillPriorityTier =
  | 'explicit_mandatory'
  | 'recommended_mandatory'
  | 'required'
  | 'preferred'
  | 'supporting'
  | 'needs_confirmation';

export interface ExtractedSkillItem {
  skillName: string;
  normalizedSkillName: string;
  matchRule: 'mandatory_current_project' | 'mandatory_current_or_previous' | 'preferred_current_or_previous' | 'additional_general';
  minYearsExperience: number | null;
  weight: number;
  synonyms: string[];
  groupType?: 'single' | 'or_alternative' | 'and_composite';
  acceptableAlternatives?: string[];
  parentSkill?: string;
  subSkills?: string[];
  rawSnippet?: string;
  section?: string;
  skillCategory?: SkillCategory6 | 'primary_mandatory' | 'saviynt_capability' | 'integration_technology' | 'enterprise_integration';
  explicitOrInferred?: 'explicit' | 'inferred';
  extractedPriority?: SkillPriorityTier;
  recommendedPriority?: SkillPriorityTier;
  classificationReason?: string;
  recruiterConfirmedPriority?: 'mandatory' | 'required' | 'preferred' | 'supporting';
  needsConfirmation?: boolean;
  confidence?: 'high' | 'medium' | 'low';
  needsReview?: boolean;
}

export interface ExtractionReliabilityIndex {
  ehriScore: number; // 0 to 100
  recruiterConfirmationCompleteness?: number; // 0 to 100
  sourceCoverageScore: number;
  domainCertaintyScore: number;
  consistencyScore: number;
  schemaValidationScore: number;
  penalties: Array<{ code: string; penalty: number; reason: string }>;
  requiresRecruiterReview: boolean;
  criticalWarnings: string[];
  advisoryMessage?: string;
}

export interface ExtractedJDRequirement {
  title: string;
  originalTitle: string;
  normalizedTitle: string;
  jobFamily: string;
  domain: UniversalDomain;
  domainDisplayName: string;
  alternateDesignations: string[];
  relatedDesignations?: string[];
  minExperienceYears: number | null;
  maxExperienceYears: number | null;
  relevantExperienceYears: number | null;
  isExperienceUnspecified: boolean;
  minSalaryLPA?: number | null;
  maxSalaryLPA?: number | null;
  experienceStatements?: string[];
  experienceConflict?: {
    detected: boolean;
    statements: string[];
    conflictMessage: string;
  };
  location: string;
  openToRemote: boolean;
  workMode?: 'onsite' | 'remote' | 'hybrid' | 'unspecified';
  noticePeriodDaysMax?: number | null;
  shiftRequirements?: string;
  workingDays?: string;
  interviewRequirements?: string;
  languageRequirements?: string[];
  isFresherEligible?: boolean;
  designationConfidence?: 'high' | 'medium' | 'low';
  designationDiscrepancy?: {
    detected: boolean;
    message?: string;
  };
  conflictWarnings?: Array<{
    code: string;
    severity: 'warning' | 'critical';
    message: string;
  }>;
  intelligenceVersion?: string;
  ambiguousRequirements?: string[];
  providerUsed?: string;
  modelUsed?: string;
  extractionStatus?: 'verified' | 'review_required' | 'degraded_preview';
  suggestedRelatedTechnologies?: string[];
  clientIndustry?: string;
  functionalDomain?: string;
  functionalSpecialization?: string;
  requiredBusinessDomain?: string;
  employmentType: 'full_time' | 'contract' | 'contract_to_hire' | 'part_time' | 'any';
  extractedSkills: ExtractedSkillItem[];
  educationRequirements: ExtractedEducation[];
  certificationRequirements: ExtractedCertification[];
  keyResponsibilities: string[];
  summary?: string;
  sections?: Partial<JDSectionSegmentation>;
  reliability: ExtractionReliabilityIndex;
}

// ============================================================================
// STAGE 1: UNIVERSAL JD INTELLIGENCE SERVICE IMPLEMENTATION
// ============================================================================

export class JDIntelligenceService {
  /**
   * Universal JD Analysis Entry Point
   * Uses AI with Schema Validation + Deterministic Multi-Domain Fallback + EHRI Gating
   */
  static async analyzeJobDescription(
    title: string,
    jdText: string,
    options?: { preserveManualTitle?: boolean; tenantScope?: string }
  ): Promise<ExtractedJDRequirement> {
    const rawInputTitle = (title || '').trim();
    const cleanJdText = (jdText || '').trim();
    const preserveManualTitle = Boolean(options?.preserveManualTitle && rawInputTitle.length > 0);
    const jdContentHash = computeSha256(normalizeTextForHash(`${rawInputTitle}\n${cleanJdText}`));

    if (options?.tenantScope) {
      const cached = await ExtractionCacheService.getVerifiedCache<ExtractedJDRequirement>({
        tenantScope: options.tenantScope,
        documentType: 'jd',
        contentHash: jdContentHash,
        promptVersion: JD_INTELLIGENCE_VERSION,
        schemaVersion: JD_CACHE_SCHEMA_VERSION,
      });
      if (cached?.payload) {
        const hasMissingPriorityMetadata =
          Array.isArray(cached.payload.extractedSkills) &&
          cached.payload.extractedSkills.some((sk) => !sk.recommendedPriority);
        if (hasMissingPriorityMetadata) {
          const detSections = this.segmentJDSections(cleanJdText);
          cached.payload.extractedSkills = this.classifyContextualSkillPriorities(
            cached.payload.extractedSkills,
            cached.payload.title || rawInputTitle,
            cleanJdText,
            detSections
          );
        }
        return cached.payload;
      }
    }

    // 1. Universal Document Section Segmentation
    const sections = this.segmentJDSections(cleanJdText);

    // 2. Multi-Domain Heuristic Classification
    // When preserveManualTitle is active, classify the JD body primarily so a mismatched manual title
    // can be flagged as a discrepancy rather than biasing domain detection.
    const jdOnlyDomain = this.classifyDomain('', cleanJdText, sections);
    const { primaryDomain, domainCertaintyScore } = preserveManualTitle
      ? jdOnlyDomain
      : this.classifyDomain(rawInputTitle, cleanJdText, sections);

    // 3. Construct Universal AI Extraction Prompt
    const prompt = this.buildAIExtractionPrompt(rawInputTitle, cleanJdText, primaryDomain);
    const schema = this.getAIExtractionSchema();

    // 4. Execute AI with Gateway Fallback & Telemetry
    const aiExec = await AIFactory.executeWithProviderDetails<Partial<ExtractedJDRequirement>>(
      async (ai) => {
        const parsed = await ai.generateJSON<Partial<ExtractedJDRequirement>>(prompt, schema, {
          reasoningEffort: 'medium',
        } as any);
        const bounded = sanitizeAiJdPayload(parsed);
        if (bounded) {
          return bounded as Partial<ExtractedJDRequirement>;
        }
        throw new Error('JD Intelligence AI returned empty or invalid extraction payload.');
      },
      'Job Description Intelligence'
    );
    const aiResult = aiExec.result;

    let finalResult: ExtractedJDRequirement;

    if (aiResult) {
      // Validate and enrich AI output with semantic safeguards (no noisy deterministic overwrite)
      finalResult = this.normalizeAndEnrichAIResult(
        aiResult,
        rawInputTitle,
        cleanJdText,
        sections,
        primaryDomain,
        domainCertaintyScore
      );
      finalResult.providerUsed = 'ai_provider';
      finalResult.modelUsed = aiExec.modelName;

      // Token-aware / section-aware multi-chunk merge for long JDs > 14,000 chars (no silent truncation)
      if (cleanJdText.length > 14000) {
        const extraChunks: string[] = [];
        for (let offset = 13500; offset < cleanJdText.length; offset += 12000) {
          extraChunks.push(cleanJdText.slice(offset, offset + 12500));
        }
        const seenSkillKeys = new Set(
          finalResult.extractedSkills.map((s) => s.skillName.toLowerCase().replace(/[^a-z0-9]/g, ''))
        );
        for (const chunkText of extraChunks.slice(0, 3)) {
          const chunkPrompt = this.buildAIExtractionPrompt(rawInputTitle || finalResult.title, chunkText, primaryDomain);
          const chunkExec = await AIFactory.executeWithProviderDetails<Partial<ExtractedJDRequirement>>(
            async (ai) => {
              const parsed = await ai.generateJSON<Partial<ExtractedJDRequirement>>(chunkPrompt, schema, {
                reasoningEffort: 'medium',
              } as any);
              return (sanitizeAiJdPayload(parsed) || null) as Partial<ExtractedJDRequirement>;
            },
            'Job Description Intelligence (Long JD Chunk)'
          ).catch(() => ({ result: null } as any));
          if (chunkExec?.result) {
            const normalizedChunk = this.normalizeAndEnrichAIResult(
              chunkExec.result,
              rawInputTitle || finalResult.title,
              chunkText,
              sections,
              primaryDomain,
              domainCertaintyScore
            );
            for (const sk of normalizedChunk.extractedSkills) {
              const key = sk.skillName.toLowerCase().replace(/[^a-z0-9]/g, '');
              if (!seenSkillKeys.has(key)) {
                seenSkillKeys.add(key);
                finalResult.extractedSkills.push(sk);
              }
            }
          }
        }
      }

      // Completeness validation: trigger targeted LLM repair if detailed JD under-extracted competencies (even when > 3 skills)
      const bulletCount = (cleanJdText.match(/^(?:[-•*]|\d+\.)\s+/gm) || []).length;
      const minExpectedSkills = cleanJdText.length > 600 ? Math.min(5, Math.max(3, Math.floor(bulletCount * 0.6))) : 3;
      if (finalResult.extractedSkills.length < minExpectedSkills && cleanJdText.length > 350) {
        const repairPrompt = this.buildTargetedRepairPrompt(rawInputTitle || finalResult.title, cleanJdText, finalResult);
        const repairExec = await AIFactory.executeWithProviderDetails<Partial<ExtractedJDRequirement>>(
          async (ai) => {
            const parsed = await ai.generateJSON<Partial<ExtractedJDRequirement>>(repairPrompt, schema, {
              reasoningEffort: 'medium',
            } as any);
            return (sanitizeAiJdPayload(parsed) || null) as Partial<ExtractedJDRequirement>;
          },
          'JD Critical Correction'
        ).catch(() => ({ result: null } as any));
        if (repairExec?.result && Array.isArray(repairExec.result.extractedSkills) && repairExec.result.extractedSkills.length > finalResult.extractedSkills.length) {
          finalResult = this.normalizeAndEnrichAIResult(
            repairExec.result,
            rawInputTitle,
            cleanJdText,
            sections,
            primaryDomain,
            domainCertaintyScore
          );
          finalResult.providerUsed = 'ai_provider';
          finalResult.modelUsed = repairExec.modelName || aiExec.modelName;
        }
      }

      finalResult.extractionStatus = finalResult.reliability.requiresRecruiterReview ? 'review_required' : 'verified';
    } else {
      // Honest degraded preview: never masquerade deterministic fallback as successful AI analysis
      console.warn(
        `[JDIntelligence] AI engine unavailable or invalid. Returning degraded deterministic preview for domain: ${primaryDomain}.`
      );
      finalResult = this.deterministicUniversalExtraction(
        rawInputTitle,
        cleanJdText,
        sections,
        primaryDomain,
        domainCertaintyScore
      );
      finalResult.providerUsed = 'deterministic_preview';
      finalResult.extractionStatus = 'degraded_preview';
      finalResult.reliability.requiresRecruiterReview = true;
      finalResult.reliability.ehriScore = Math.min(finalResult.reliability.ehriScore ?? 40, 42);
      finalResult.reliability.penalties = [
        ...(finalResult.reliability.penalties || []),
        {
          code: 'LLM_UNAVAILABLE_DEGRADED_PREVIEW',
          penalty: 50,
          reason: 'Primary LLM extraction unavailable; showing incomplete deterministic preview requiring recruiter review.',
        },
      ];
      finalResult.reliability.criticalWarnings = [
        ...(finalResult.reliability.criticalWarnings || []),
        'AI semantic engine was temporarily unavailable. This is an incomplete preview—please retry AI analysis or review skills carefully before activating.',
      ];
    }

    // 4B. Preserve manually entered primary designation when requested (never silently overwrite)
    if (preserveManualTitle) {
      finalResult.title = rawInputTitle;
      finalResult.originalTitle = rawInputTitle;
      if (!aiResult || !finalResult.alternateDesignations || finalResult.alternateDesignations.length === 0) {
        finalResult.alternateDesignations = this.generateAlternateDesignations(rawInputTitle, primaryDomain);
      }
    }

    // 4C. Designation confidence & discrepancy detection
    const desigEval = this.evaluateDesignationConfidence(
      finalResult.title,
      cleanJdText,
      primaryDomain
    );
    finalResult.designationConfidence = desigEval.confidence;
    finalResult.designationDiscrepancy = desigEval.discrepancy;

    // 4D. Extract additional job attributes (workMode, shifts, workingDays, languages, notice, fresher eligibility)
    const attrs = this.extractAdditionalJobAttributes(cleanJdText);
    finalResult.workMode = attrs.workMode;
    if (attrs.workMode === 'onsite') {
      finalResult.openToRemote = false;
    } else if (attrs.workMode === 'remote' || attrs.workMode === 'hybrid') {
      finalResult.openToRemote = true;
    }
    finalResult.shiftRequirements = attrs.shiftRequirements;
    finalResult.workingDays = attrs.workingDays;
    finalResult.interviewRequirements = attrs.interviewRequirements;
    finalResult.languageRequirements = attrs.languageRequirements;
    finalResult.noticePeriodDaysMax = attrs.noticePeriodDaysMax;
    finalResult.isFresherEligible = attrs.isFresherEligible;

    // 4E. Enrich skills with 6-category classification, confidence, contextual priority tiers, and evidence
    const categorizedSkills = finalResult.extractedSkills.map((sk) => {
      const cat6 = this.classifySkillCategory6(sk.skillName, finalResult.domain, sk.skillCategory);
      const preserveSpecificCategory =
        sk.skillCategory &&
        ['primary_mandatory', 'saviynt_capability', 'integration_technology', 'enterprise_integration'].includes(sk.skillCategory);
      const hasExplicitMandatorySignal =
        /\b(must\s+have|mandatory|mandate|essential|compulsory|non[\s-]negotiable|required\s+without\s+exception)\b/i.test(
          sk.rawSnippet || ''
        ) || sk.section === 'requirements';
      const isMandatory = sk.matchRule.startsWith('mandatory');
      return {
        ...sk,
        skillCategory: preserveSpecificCategory ? sk.skillCategory : cat6,
        confidence: sk.confidence || (sk.rawSnippet && sk.rawSnippet.length > 3 ? 'high' : 'medium'),
        needsReview:
          sk.needsReview !== undefined
            ? sk.needsReview
            : Boolean(preserveManualTitle && isMandatory && !hasExplicitMandatorySignal),
      };
    });
    finalResult.extractedSkills = this.classifyContextualSkillPriorities(
      categorizedSkills, finalResult.title, cleanJdText, sections
    );
    // Discard artificial skill + designation joins when the standalone skill exists.
    const designation = (rawInputTitle || finalResult.title || '').trim().toLowerCase();
    const names = new Set(finalResult.extractedSkills.map(s => s.skillName.trim().toLowerCase()));
    finalResult.extractedSkills = finalResult.extractedSkills.filter(s => {
      const name = s.skillName.trim().toLowerCase();
      return !designation || !name.endsWith(' '+designation) ||
        !names.has(name.slice(0,-designation.length).trim()) ||
        cleanJdText.toLowerCase().split(/\r?\n/).some(line=>line.includes(name));
    });

    // 5. Calculate Defensible EHRI (Extraction Heuristic Reliability Index)
    finalResult.reliability = this.calculateEHRI(finalResult, sections, domainCertaintyScore);
    if (finalResult.extractionStatus === 'degraded_preview') {
      finalResult.reliability.ehriScore = Math.min(finalResult.reliability.ehriScore ?? 40, 42);
      finalResult.reliability.requiresRecruiterReview = true;
      finalResult.reliability.penalties = [
        ...(finalResult.reliability.penalties || []),
        {
          code: 'LLM_UNAVAILABLE_DEGRADED_PREVIEW',
          penalty: 50,
          reason: 'Primary LLM extraction unavailable; showing incomplete deterministic preview requiring recruiter review.',
        },
      ];
      finalResult.reliability.criticalWarnings = [
        ...(finalResult.reliability.criticalWarnings || []),
        'AI semantic engine was temporarily unavailable. This is an incomplete preview—please retry AI analysis or review skills carefully before activating.',
      ];
    } else if (finalResult.extractedSkills.length < 3 && cleanJdText.length > 350) {
      finalResult.reliability.ehriScore = Math.min(finalResult.reliability.ehriScore ?? 45, 45);
      finalResult.reliability.requiresRecruiterReview = true;
    }

    // 5B. Conflict Detection (Fresher vs Experience contradiction + Designation Discrepancy + Experience Conflict)
    const conflicts: Array<{ code: string; severity: 'warning' | 'critical'; message: string }> = [];
    if (finalResult.experienceConflict?.detected) {
      conflicts.push({
        code: 'EXPERIENCE_CONFLICT',
        severity: 'warning',
        message: finalResult.experienceConflict.conflictMessage,
      });
    }
    const hasMandatedExperience =
      (finalResult.minExperienceYears !== null && finalResult.minExperienceYears > 0) ||
      /\b(?:relevant\s+experience.*mandat(?:e|ory)|(?:chat|voice|customer\s+service)\s+exp(?:erience)?\s*\)?\s*mandat(?:e|ory)|experienced\s+candidates?\s+only)\b/i.test(
        cleanJdText
      );
    if (attrs.isFresherEligible && hasMandatedExperience) {
      const msg =
        'Contradiction detected: JD states "Fresher can apply" while also mandating prior relevant experience. Please review and clarify.';
      conflicts.push({
        code: 'FRESHER_EXPERIENCE_CONFLICT',
        severity: 'critical',
        message: msg,
      });
      if (!finalResult.reliability.criticalWarnings.includes('FRESHER_EXPERIENCE_CONFLICT')) {
        finalResult.reliability.criticalWarnings.push('FRESHER_EXPERIENCE_CONFLICT');
      }
      finalResult.reliability.requiresRecruiterReview = true;
    }
    if (desigEval.discrepancy.detected && desigEval.discrepancy.message) {
      conflicts.push({
        code: 'DESIGNATION_JD_MISMATCH',
        severity: 'critical',
        message: desigEval.discrepancy.message,
      });
      if (!finalResult.reliability.criticalWarnings.includes('DESIGNATION_JD_MISMATCH')) {
        finalResult.reliability.criticalWarnings.push('DESIGNATION_JD_MISMATCH');
      }
      finalResult.reliability.requiresRecruiterReview = true;
    }
    finalResult.conflictWarnings = conflicts;

    // 6. Dynamic Self-Learning of newly extracted skills & canonical synonyms
    if (finalResult.extractedSkills && finalResult.extractedSkills.length > 0) {
      SkillKnowledgeService.learnSkills(
        finalResult.extractedSkills.map((s) => ({
          name: s.skillName,
          domain: finalResult.domain,
          aliases: s.synonyms || [],
        })),
        'jd_learning'
      ).catch((err) => {
        console.warn('[JDIntelligence] Async skill learning non-fatal warning:', err.message);
      });
    }

    if (aiResult && options?.tenantScope) {
      await ExtractionCacheService.storeVerifiedCache({
        tenantScope: options.tenantScope,
        documentType: 'jd',
        contentHash: jdContentHash,
        promptVersion: JD_INTELLIGENCE_VERSION,
        schemaVersion: JD_CACHE_SCHEMA_VERSION,
        provider: aiExec.providerName || 'ai_provider',
        modelName: aiExec.modelName || 'unknown',
        verificationStatus: 'verified',
        extractedPayload: finalResult as any,
      }).catch(() => undefined);
    }

    return finalResult;
  }

  // ==========================================================================
  // DOCUMENT SEGMENTATION
  // ==========================================================================

  public static segmentJDSections(text: string): JDSectionSegmentation {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    const segmentation: JDSectionSegmentation = {
      header: '',
      summary: '',
      responsibilities: '',
      requirements: '',
      preferred: '',
      education: '',
      certifications: '',
      other: '',
      rawSnippetMap: {},
    };

    let currentSection: keyof Omit<JDSectionSegmentation, 'rawSnippetMap'> = 'header';
    const sectionLines: Record<string, string[]> = {
      header: [],
      summary: [],
      responsibilities: [],
      requirements: [],
      preferred: [],
      education: [],
      certifications: [],
      other: [],
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;

      // Section Header Detection with inline content handling (e.g. "Must have skills :Saviynt Identity Platform")
      const colonIdx = line.indexOf(':');
      const headerPart = colonIdx !== -1 ? line.substring(0, colonIdx).trim() : line;
      const afterColon = colonIdx !== -1 ? line.substring(colonIdx + 1).trim() : '';

      let matchedNewSection: keyof Omit<JDSectionSegmentation, 'rawSnippetMap'> | null = null;

      if (/^(?:key\s+|roles?\s*&\s*)?responsibilities|what\s+you(?:'ll|\s+will)\s+do|duties|job\s+duties/i.test(headerPart)) {
        matchedNewSection = 'responsibilities';
      } else if (/^(?:mandatory\s+|minimum\s+|required\s+|essential\s+|core\s+)?(?:qualifications|requirements|must\s+have(?:\s+skills?)?|what\s+you\s+need|eligibility|key\s+skills|technical\s+skills|required\s+(?:technical\s+|functional\s+)?skills|essential\s+(?:technical\s+)?skills|core\s+(?:technical\s+|functional\s+)?skills|skills\s+required|competencies\s+required|technical\s+requirements|functional\s+requirements|professional\s+&\s+technical\s+skills)/i.test(headerPart)) {
        matchedNewSection = 'requirements';
      } else if (/^(?:preferred(?:\s+qualifications|\s+skills)?|desired(?:\s+skills)?|desirable(?:\s+skills)?|nice\s+to\s+have(?:\s+skills?)?|good\s+to\s+have(?:\s+skills?)?|bonus\s+points|optional\s+skills?|plus)/i.test(headerPart)) {
        matchedNewSection = 'preferred';
      } else if (/^(?:education|educational\s+background|academic\s+qualifications|educational\s+qualification|qualification)\b/i.test(headerPart)) {
        matchedNewSection = 'education';
      } else if (/^(?:certifications?|licenses?|credentials?)/i.test(headerPart)) {
        matchedNewSection = 'certifications';
      } else if (/^(?:about\s+the\s+role|job\s+summary|overview|role\s+summary|summary)\b/i.test(headerPart)) {
        matchedNewSection = 'summary';
      } else if (/^(?:job\s+description|role\s+description|position\s+description)\b/i.test(headerPart)) {
        matchedNewSection = 'responsibilities';
      } else if (/^(?:benefits|benefit\s+package|employee\s+benefits|perks(?:\s*&\s*benefits)?|what\s+we\s+offer|we\s+offer|our\s+offer|what\s+we\s+provide|why\s+join\s+us|compensation(?:\s*&\s*benefits)?|equal\s+opportunity|additional\s+information)/i.test(headerPart)) {
        matchedNewSection = 'other';
      }

      if (matchedNewSection) {
        currentSection = matchedNewSection;
        if (afterColon && afterColon.length > 0 && !/^na|n\/a|none$/i.test(afterColon)) {
          sectionLines[currentSection].push(afterColon);
        }
        continue;
      }

      // If we are at the very beginning (first 4 lines) and no heading matched, assign to header;
      // once past the first 4 lines without a heading, transition to responsibilities so header never swallows the whole JD.
      if (i < 4 && currentSection === 'header') {
        sectionLines.header.push(line);
      } else {
        if (currentSection === 'header') {
          currentSection = 'responsibilities';
        }
        sectionLines[currentSection].push(line);
      }
    }

    segmentation.header = sectionLines.header.join('\n');
    segmentation.summary = sectionLines.summary.join('\n');
    segmentation.responsibilities = sectionLines.responsibilities.join('\n');
    segmentation.requirements = sectionLines.requirements.join('\n');
    segmentation.preferred = sectionLines.preferred.join('\n');
    segmentation.education = sectionLines.education.join('\n');
    segmentation.certifications = sectionLines.certifications.join('\n');
    segmentation.other = sectionLines.other.join('\n');

    return segmentation;
  }

  // ==========================================================================
  // MULTI-DOMAIN CLASSIFICATION
  // ==========================================================================

  public static classifyDomain(
    title: string,
    jdText: string,
    sections: JDSectionSegmentation
  ): { primaryDomain: UniversalDomain; domainCertaintyScore: number } {
    const scores: Record<UniversalDomain, number> = {
      it_software: 0,
      cloud_devops: 0,
      data_ai: 0,
      cybersecurity: 0,
      hr_recruitment: 0,
      sales_marketing: 0,
      finance_accounting: 0,
      healthcare_lifesciences: 0,
      engineering_manufacturing: 0,
      operations_supply_chain: 0,
      general_professional: 0,
    };

    const explicitTitle = (title || '').toLowerCase();
    const headerOnly = (sections.header || '').toLowerCase();
    const requirementsBody = `${sections.requirements} ${sections.responsibilities} ${sections.summary}`.toLowerCase();
    const fullBody = jdText.toLowerCase();

    const hasDomainTerm = (haystack: string, term: string): boolean => {
      if (!haystack || !term) return false;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // Use boundary-aware matching to avoid substring false positives (e.g. 'iam' in 'parliament', 'soc' in 'social')
      return new RegExp(`(?:^|[^a-z0-9])${escaped}(?=$|[^a-z0-9])`, 'i').test(haystack);
    };

    for (const [domainKey, meta] of Object.entries(UNIVERSAL_DOMAIN_TAXONOMY)) {
      const dKey = domainKey as UniversalDomain;

      // 1. Explicit job title matching (Highest weight: 12.0 keyword, 16.0 pattern)
      for (const kw of meta.keywords) {
        if (hasDomainTerm(explicitTitle, kw)) {
          scores[dKey] += 12;
        }
      }
      for (const pat of meta.patterns) {
        if (pat.test(explicitTitle)) {
          scores[dKey] += 16;
        }
      }

      // 2. Document header matching (Weight: 4.0 keyword, 6.0 pattern)
      for (const kw of meta.keywords) {
        if (hasDomainTerm(headerOnly, kw)) {
          scores[dKey] += 4;
        }
      }
      for (const pat of meta.patterns) {
        if (pat.test(headerOnly)) {
          scores[dKey] += 6;
        }
      }

      // 3. Requirements & Responsibilities section matching (Weight: 2.5)
      for (const kw of meta.keywords) {
        if (hasDomainTerm(requirementsBody, kw)) {
          scores[dKey] += 2.5;
        }
      }

      // 4. Overall document pattern matching (Weight: 2.0)
      for (const pat of meta.patterns) {
        if (pat.test(fullBody)) {
          scores[dKey] += 2.0;
        }
      }
    }

    // Resolve domain with highest score
    let highestDomain: UniversalDomain = 'it_software';
    let highestScore = -1;

    for (const [dom, score] of Object.entries(scores)) {
      if (score > highestScore) {
        highestScore = score;
        highestDomain = dom as UniversalDomain;
      }
    }

    // If score is negligible, default to general_professional or it_software
    if (highestScore < 4) {
      highestDomain = title ? 'it_software' : 'general_professional';
      return { primaryDomain: highestDomain, domainCertaintyScore: 45 };
    }

    const certainty = Math.min(100, Math.round(50 + highestScore * 1.5));
    return { primaryDomain: highestDomain, domainCertaintyScore: certainty };
  }

  // ==========================================================================
  // JOB TITLE FIDELITY & EXTRACTION
  // ==========================================================================

  public static extractJobTitle(
    inputTitle: string,
    jdText: string,
    sections: JDSectionSegmentation,
    domain: UniversalDomain
  ): { originalTitle: string; normalizedTitle: string; jobFamily: string; alternateDesignations: string[] } {
    let verbatimTitle = (inputTitle || '').trim();
    const domainMeta = UNIVERSAL_DOMAIN_TAXONOMY[domain];
    const inputLower = verbatimTitle.toLowerCase();
    const inputMatchesDomain =
      verbatimTitle.length > 0 &&
      (domainMeta.keywords.some((k) => inputLower.includes(k)) ||
        domainMeta.patterns.some((p) => p.test(inputLower)));

    // If no title provided, user entered generic placeholder, or stale input title belongs to a different domain,
    // scan JD for exact declared title or summary role statement (e.g. "As an AI / ML Engineer, ...")
    const explicitTitleMatch =
      jdText.match(/\b(?:Job\s+Title|Project\s+Role|Role|Position|Designation|Post)[ \t]*[:\-]+[ \t]*([^\n\r]+)/i) ||
      jdText.match(/\b(?:As\s+an?|You\s+will\s+work\s+as\s+an?)\s+([A-Za-z0-9][A-Za-z0-9\s\/&\-\+\.]{2,55}?)(?:,|\s+(?:you|a\s+typical|who|to|will|is|responsible))/i) ||
      jdText.match(/(?:seeking|hiring(?:\s+for)?|looking\s+for)\s+(?:an?|the)?\s*([A-Za-z0-9\/\s\-]+?)(?:\s+(?:to|who|responsible|with|for)|\.|\n)/i);

    if (explicitTitleMatch && explicitTitleMatch[1]) {
      let candidateTitle = explicitTitleMatch[1].trim().replace(/^(?:for\s+)?(?:an?|the)\s+/i, '').replace(/\s+/g, ' ');
      // If a "Post: A / B (Blended Process)" line lists slash-separated multi-word designations, take the primary designation
      // (preserves compound titles like "AI / ML Engineer" or "UI / UX Designer")
      const slashParts = candidateTitle.split(/\s+\/\s+/);
      if (slashParts.length >= 2 && slashParts[0].split(/\s+/).length >= 2 && slashParts[1].split(/\s+/).length >= 2) {
        candidateTitle = slashParts[0].trim();
      }
      candidateTitle = candidateTitle.replace(/\s*\([^)]*process[^)]*\)\s*$/i, '').trim();
      const candLower = candidateTitle.toLowerCase();
      const candMatchesDomain =
        domainMeta.keywords.some((k) => candLower.includes(k)) ||
        domainMeta.patterns.some((p) => p.test(candLower));
      if (
        !verbatimTitle ||
        verbatimTitle.length < 5 ||
        verbatimTitle.toLowerCase() === 'java developer' ||
        (!inputMatchesDomain && candMatchesDomain)
      ) {
        verbatimTitle = candidateTitle;
      }
    }

    // Header inspection: check first 3 lines of header for strong title signal
    if (!verbatimTitle && sections.header) {
      const headerLines = sections.header.split('\n');
      for (const line of headerLines) {
        const cleanLine = line.replace(/^(?:job\s+description|jd|hiring\s+for)\s*[:\-]?\s*/i, '').trim();
        if (cleanLine.length >= 5 && cleanLine.length <= 80 && !/^(about|we|company|location)/i.test(cleanLine)) {
          verbatimTitle = cleanLine;
          break;
        }
      }
    }

    // Specific AWS Migration Forensic Check
    if (/aws migration|cloud migration/i.test(jdText)) {
      if (/gen ai|generative ai/i.test(jdText) && !/gen ai|generative ai/i.test(verbatimTitle)) {
        verbatimTitle = 'Senior AWS Migration Engineer with Gen AI Expertise';
      } else if (!verbatimTitle || verbatimTitle.toLowerCase() === 'devops / cloud engineer') {
        verbatimTitle = 'Senior AWS Migration Engineer';
      }
    }

    // If still blank or still mismatched against domain with no explicit override
    if (!verbatimTitle) {
      verbatimTitle = domainMeta.sampleTitles[0] || 'Professional';
    }

    // Normalized Title (Clean of fluff words)
    const normalized = verbatimTitle
      .replace(/^(?:urgent\s+requirement\s+for|we\s+are\s+looking\s+for|seeking\s+a)\s+/i, '')
      .trim();

    // Map Job Family universally based on token overlap with title & JD content across all 11 domains
    let jobFamily = domainMeta.jobFamilies[0];
    const titleLower = normalized.toLowerCase();
    const combinedSignal = `${titleLower} ${(sections.summary || '').toLowerCase()} ${jdText.slice(0, 1200).toLowerCase()}`;

    let bestFamilyScore = 0;
    for (const fam of domainMeta.jobFamilies) {
      const famClean = fam.toLowerCase().replace(/[()&\/]/g, ' ');
      const famTokens = famClean.split(/\s+/).filter((t) => t.length >= 2 && !['and', 'of', 'the'].includes(t));
      let score = 0;
      if (titleLower.includes(fam.toLowerCase())) score += 20;
      for (const tok of famTokens) {
        if (titleLower.includes(tok)) score += 6;
        else if (combinedSignal.includes(tok)) score += 2;
      }
      if (score > bestFamilyScore) {
        bestFamilyScore = score;
        jobFamily = fam;
      }
    }

    // Precision refinements for domain-specific subtypes
    if (domain === 'data_ai') {
      if (/\b(machine\s+learning|\bml\b|deep\s+learning|neural\s+networks?|ai\s*\/\s*ml)\b/i.test(combinedSignal)) {
        jobFamily = 'Machine Learning Engineering';
      } else if (/\b(generative\s+ai|gen\s*ai|genai|llm|chatbot|rag)\b/i.test(combinedSignal)) {
        jobFamily = 'AI / LLM Engineering';
      } else if (/\b(data\s+scientist|data\s+science|statistical)\b/i.test(combinedSignal)) {
        jobFamily = 'Data Science';
      } else if (/\b(data\s+engineer|etl|data\s+warehouse|snowflake|databricks)\b/i.test(combinedSignal)) {
        jobFamily = 'Data Engineering';
      }
    } else if (domain === 'it_software') {
      const explicitDevTitle = /\b(full\s*stack|backend|frontend|mobile|ios|android|systems)\b/i.test(titleLower);
      if (/\b(qa|testing|sdet|test\s+engineer|automation\s+testing)\b/i.test(titleLower) || (!explicitDevTitle && /\b(qa|selenium|playwright|cypress|jmeter|postman|test\s+engineer|automation\s+testing)\b/i.test(combinedSignal))) {
        jobFamily = 'QA & Automation Testing';
      }
    } else if (domain === 'general_professional') {
      if (/\b(ui\s*\/\s*ux|ux\s*\/\s*ui|ui|ux|product\s+designer|figma|wireframing)\b/i.test(combinedSignal)) {
        jobFamily = 'Product & UI/UX Design';
      } else if (/\b(front\s+desk|reception|receptionist|visitor\s+management|office\s+admin|facilities)\b/i.test(combinedSignal)) {
        jobFamily = 'Office & Facilities Management';
      } else if (/\b(executive\s+assistant|administrative\s+assistant|calendar\s+management)\b/i.test(combinedSignal)) {
        jobFamily = 'Executive Administration';
      } else if (/\b(customer\s+support|help\s*desk|call\s+center|zendesk|ticketing)\b/i.test(combinedSignal)) {
        jobFamily = 'Customer Support & Help Desk';
      }
    }

    // Alternate Designations Generation (Domain-specific & Equivalent)
    const alternateDesignations = this.generateAlternateDesignations(verbatimTitle, domain);

    return {
      originalTitle: verbatimTitle,
      normalizedTitle: normalized,
      jobFamily,
      alternateDesignations,
    };
  }

  public static generateAlternateDesignations(title: string, domain: UniversalDomain): string[] {
    const lower = title.toLowerCase();

    // Specific handling for AWS Migration
    if (lower.includes('aws') && lower.includes('migration')) {
      return [
        'AWS Migration Engineer',
        'Cloud Migration Engineer',
        'Senior AWS Cloud Engineer',
        'AWS Infrastructure Migration Engineer',
        'AWS Cloud Solutions Architect',
        'Cloud Transformation Engineer',
        'AWS GenAI Cloud Engineer',
      ];
    }

    // Specific handling for AI / ML Engineer roles
    if (domain === 'data_ai' && /\b(ai\s*\/\s*ml|machine\s+learning|ai\s+engineer|ml\s+engineer)\b/i.test(lower)) {
      return [
        'AI / ML Engineer',
        'Machine Learning Engineer',
        'AI Engineer',
        'GenAI Engineer',
        'ML Engineer',
        'Applied AI Engineer',
      ].filter((t) => t.toLowerCase() !== lower);
    }

    // Specific handling for Customer Service / Customer Support roles
    if (/\b(customer\s+service|customer\s+support|customer\s+care|voice\s+process|chat\s+support)\b/i.test(lower)) {
      const csAlts = [
        'Customer Service Executive',
        'Customer Support Executive',
        'Customer Care Executive',
        'Voice Process Executive',
        'Chat Support Executive',
        'Client Support Associate',
      ];
      return csAlts.filter((t) => t.toLowerCase() !== lower).slice(0, 5);
    }

    // Specific handling for Front Desk / Receptionist roles
    if (/\b(front\s+desk|receptionist|front\s+office)\b/i.test(lower)) {
      return [
        'Front Office Executive',
        'Receptionist',
        'Front Desk Coordinator',
        'Guest Relations Executive',
      ].filter((t) => t.toLowerCase() !== lower);
    }

    // Specific handling for Sales / Business Development roles
    if (/\b(sales\s+executive|business\s+development|account\s+executive|inside\s+sales|field\s+sales|sales\s+representative)\b/i.test(lower)) {
      return [
        'Sales Executive',
        'Business Development Executive',
        'Inside Sales Executive',
        'Account Executive',
        'Field Sales Executive',
        'Sales Representative',
      ].filter((t) => t.toLowerCase() !== lower).slice(0, 5);
    }

    // Check knowledge base (excluding the primary title itself)
    const known = (SkillKnowledgeService.getDesignationSynonyms(title) || []).filter(
      (k) => k.toLowerCase().trim() !== lower
    );
    if (known.length > 0) {
      return known;
    }

    // Universal abbreviation / spelling / seniority variants ONLY — never inject unrelated domain sampleTitles
    const normalizedAbbrev = title
      .replace(/\bSr\.?\b/gi, 'Senior')
      .replace(/\bJr\.?\b/gi, 'Junior')
      .replace(/\bMgr\.?\b/gi, 'Manager')
      .replace(/\bEng\.?\b/gi, 'Engineer')
      .replace(/\bDev\.?\b/gi, 'Developer')
      .replace(/\s*&\s*/g, ' and ')
      .replace(/\s+/g, ' ')
      .trim();

    const baseClean = normalizedAbbrev
      .replace(/^(?:senior|sr\.?|junior|jr\.?|lead|principal|staff|associate)\s+/i, '')
      .trim();
    const candidates: string[] = [];

    if (normalizedAbbrev && normalizedAbbrev.toLowerCase() !== lower) {
      candidates.push(normalizedAbbrev);
    }
    if (baseClean && baseClean.toLowerCase() !== lower && baseClean.toLowerCase() !== normalizedAbbrev.toLowerCase()) {
      candidates.push(baseClean);
    }
    if (baseClean && baseClean.split(/\s+/).length >= 2) {
      if (!/^senior\s+/i.test(normalizedAbbrev)) {
        candidates.push(`Senior ${baseClean}`);
      }
      if (!/^lead\s+/i.test(normalizedAbbrev)) {
        candidates.push(`Lead ${baseClean}`);
      }
    }

    return Array.from(new Set(candidates)).slice(0, 6);
  }

  /**
   * Classifies the relationship between a candidate designation and a requirement designation
   * without relying on broad domain buckets.
   */
  public static classifyDesignationRelationship(
    candTitle: string,
    reqTitle: string,
    customAlternates: string[] = []
  ):
    | 'exact_equivalent'
    | 'abbreviation_variant'
    | 'seniority_variant'
    | 'specialization_variant'
    | 'related_role'
    | 'transferable_role'
    | 'unrelated' {
    const c = (candTitle || '').trim().toLowerCase();
    const r = (reqTitle || '').trim().toLowerCase();
    if (!c || !r) return 'unrelated';
    if (c === r) return 'exact_equivalent';

    const stripSeniority = (s: string) =>
      s.replace(/^(?:senior|sr\.?|junior|jr\.?|lead|principal|staff|associate|chief|head\s+of)\s+/i, '').trim();
    const expandAbbrev = (s: string) =>
      s
        .replace(/(?:^|\s)sr\.?(?=\s|$)/gi, ' senior')
        .replace(/(?:^|\s)jr\.?(?=\s|$)/gi, ' junior')
        .replace(/(?:^|\s)mgr\.?(?=\s|$)/gi, ' manager')
        .replace(/(?:^|\s)eng\.?(?=\s|$)/gi, ' engineer')
        .replace(/(?:^|\s)dev\.?(?=\s|$)/gi, ' developer')
        .replace(/\s*&\s*/g, ' and ')
        .replace(/[-/]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

    if (expandAbbrev(c) === expandAbbrev(r)) return 'abbreviation_variant';
    if (stripSeniority(expandAbbrev(c)) === stripSeniority(expandAbbrev(r))) return 'seniority_variant';

    const cTokens = new Set(stripSeniority(expandAbbrev(c)).split(/\s+/).filter((t) => t.length >= 2));
    const rTokens = new Set(stripSeniority(expandAbbrev(r)).split(/\s+/).filter((t) => t.length >= 2));
    const overlap = [...rTokens].filter((t) => cTokens.has(t));
    if (overlap.length > 0 && overlap.length === rTokens.size && cTokens.size > rTokens.size) {
      return 'specialization_variant';
    }

    if (SkillKnowledgeService.areDesignationsEquivalent(candTitle, reqTitle, customAlternates)) {
      return 'exact_equivalent';
    }

    if (overlap.length > 0 && overlap.length === rTokens.size) return 'specialization_variant';
    if (overlap.length > 0 && overlap.length >= Math.ceil(rTokens.size / 2)) return 'related_role';
    if (overlap.length > 0) return 'transferable_role';
    return 'unrelated';
  }

  /**
   * Evaluate consistency between the recruiter-entered primary designation and the JD body.
   */
  public static evaluateDesignationConfidence(
    title: string,
    jdText: string,
    jdDomain: UniversalDomain
  ): {
    confidence: 'high' | 'medium' | 'low';
    discrepancy: { detected: boolean; message?: string };
  } {
    const cleanTitle = (title || '').trim();
    if (!cleanTitle) {
      return {
        confidence: 'low',
        discrepancy: { detected: true, message: 'Primary job designation is missing.' },
      };
    }

    const lowerTitle = cleanTitle.toLowerCase();
    const lowerJd = (jdText || '').toLowerCase();
    const titleTokens = lowerTitle
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'senior', 'junior', 'lead', 'executive', 'specialist', 'manager', 'associate'].includes(t));

    // Direct token overlap in JD
    const matchedTokens = titleTokens.filter((tok) => lowerJd.includes(tok));
    const tokenRatio = titleTokens.length > 0 ? matchedTokens.length / titleTokens.length : 0;

    // Domain match check
    const domainMeta = UNIVERSAL_DOMAIN_TAXONOMY[jdDomain];
    const titleMatchesJdDomain =
      domainMeta.keywords.some((k) => lowerTitle.includes(k)) ||
      domainMeta.patterns.some((p) => p.test(lowerTitle));

    // Check if title strongly belongs to a DIFFERENT domain
    let conflictingDomain: string | null = null;
    for (const [dKey, meta] of Object.entries(UNIVERSAL_DOMAIN_TAXONOMY)) {
      if (dKey === jdDomain) continue;
      const strongHit =
        meta.patterns.some((p) => p.test(lowerTitle)) ||
        meta.keywords.some((k) => k.length >= 4 && lowerTitle.includes(k));
      if (strongHit && !titleMatchesJdDomain && tokenRatio < 0.35) {
        conflictingDomain = meta.displayName;
        break;
      }
    }

    if (conflictingDomain) {
      return {
        confidence: 'low',
        discrepancy: {
          detected: true,
          message: `Entered designation "${cleanTitle}" (${conflictingDomain}) appears inconsistent with the uploaded JD (${domainMeta.displayName}). Please verify before activating.`,
        },
      };
    }

    if (lowerJd.includes(lowerTitle) || tokenRatio >= 0.6 || titleMatchesJdDomain) {
      return { confidence: 'high', discrepancy: { detected: false } };
    }

    if (tokenRatio > 0) {
      return { confidence: 'medium', discrepancy: { detected: false } };
    }

    return {
      confidence: 'medium',
      discrepancy: {
        detected: false,
      },
    };
  }

  /**
   * Extract additional structured job attributes explicitly present in JD text.
   * Never fabricates missing values.
   */
  public static extractAdditionalJobAttributes(jdText: string): {
    workMode: 'onsite' | 'remote' | 'hybrid' | 'unspecified';
    shiftRequirements: string;
    workingDays: string;
    interviewRequirements: string;
    languageRequirements: string[];
    noticePeriodDaysMax: number | null;
    isFresherEligible: boolean;
  } {
    const text = jdText || '';

    // Work Mode (allow CamelCase boundary when DOCX table cells concatenate, e.g. "OfficeExperience:")
    let workMode: 'onsite' | 'remote' | 'hybrid' | 'unspecified' = 'unspecified';
    if (/\bhybrid(?=\b|[A-Z]|$)/i.test(text)) {
      workMode = 'hybrid';
    } else if (
      /\b(work\s+from\s+office|wfo|on[\s-]site|onsite|in[\s-]office)(?=\b|[A-Z]|$)/i.test(text) ||
      /\bwork\s+(?:\d+\s+days?\s+)?from\s+(?:[\w/]+\s+)*office\b/i.test(text)
    ) {
      workMode = 'onsite';
    } else if (/\b(work\s+from\s+home|wfh|fully\s+remote|100%\s+remote|\bremote)(?=\b|[A-Z]|$)/i.test(text)) {
      workMode = 'remote';
    }

    // Shift Requirements (allow concatenated CamelCase header like "YearsShift:")
    let shiftRequirements = '';
    const shiftHeaderMatch = text.match(
      /(?:\b|(?<=[a-z0-9]))Shift\s*[:\-]+\s*([^\n\r]+?)(?=(?:Location|Work\s*Mode|Experience|Salary|CTC|Department|Role)\s*[:\-]|\n|$)/i
    );
    const shiftMatch =
      shiftHeaderMatch ||
      text.match(/\b(24\s*\/\s*7\s+rotational\s+shifts?|rotational\s+shifts?|us\s+night\s+shifts?|night\s+shifts?|day\s+shifts?|us\s+shifts?|uk\s+shifts?|any\s+shift\s+rotational)\b/i);
    if (shiftMatch) {
      shiftRequirements = (shiftMatch[1] || shiftMatch[0]).replace(/\s+/g, ' ').trim();
    }

    // Working Days
    let workingDays = '';
    const daysMatch =
      text.match(/\b([56]\s+days?\s+working(?:\s+and\s+1\s+(?:week\s+)?rotational\s+off)?)\b/i) ||
      text.match(/\b([56]\s+days?)\s+(?:a\s+week\s+)?from\s+(?:[\w/]+\s+)*office\b/i) ||
      text.match(/\b(monday\s+to\s+(?:friday|saturday))\b/i);
    if (daysMatch) {
      workingDays = daysMatch[0].replace(/\s+/g, ' ').trim();
    }

    // Interview Requirements (face-to-face, in-person, walk-in, minimum interview rounds)
    let interviewRequirements = '';
    const interviewMatch = text.match(
      /[^.\n]*(?:(?:face[\s-]+to[\s-]+face|in[\s-]+person|walk[\s-]+in)\s+interview|minimum\s+\d+\s+(?:face[\s-]+to[\s-]+face|technical|hr)?\s*interview)[^.\n]*/i
    );
    if (interviewMatch) {
      interviewRequirements = interviewMatch[0].replace(/\s+/g, ' ').trim();
    }

    // Language Requirements
    const languages = new Set<string>();
    const knownLangs = ['English', 'Hindi', 'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Marathi', 'Bengali', 'Gujarati', 'Punjabi', 'Spanish', 'French', 'German'];
    const langContextMatch = text.match(/(?:language(?:s)?(?:\s+mandatory)?|communication|fluent\s+in)[\s\S]{0,90}/gi) || [];
    for (const ctx of langContextMatch) {
      for (const lang of knownLangs) {
        if (new RegExp(`\\b${lang}\\b`, 'i').test(ctx)) {
          languages.add(lang);
        }
      }
    }

    // Notice Period (handle ranges like 0-15 days, 0 to 15 days, and DOCX-concatenated 015 days)
    let noticePeriodDaysMax: number | null = null;
    const noticeRangeMatch =
      text.match(/\b(?:notice\s+period|joining)\s*[:\-]?\s*(?:immediate\s+joiner(?:s)?(?:\s+only)?\s*\(?\s*)?(?:max(?:imum)?\s*)?(?:(\d{1,3})\s*(?:-|–|to)\s*)?(\d{1,3})\s*days?\b/i) ||
      text.match(/\bimmediate\s+joiner(?:s)?(?:\s+only)?\s*\(\s*0\s*(?:-|–|to)?\s*(\d{1,3})\s*days?\s*\)/i);
    if (noticeRangeMatch) {
      const rawCap = noticeRangeMatch[2] || noticeRangeMatch[1];
      const parsedCap = parseInt(rawCap, 10);
      noticePeriodDaysMax = Number.isFinite(parsedCap) ? parsedCap : null;
    } else if (/\bimmediate\s+joiner(?:s)?\b/i.test(text)) {
      noticePeriodDaysMax = 0;
    }

    // Fresher Eligibility
    const isFresherEligible = /\b(fresher(?:s)?\s+(?:can\s+apply|welcome|eligible|allowed)|open\s+to\s+freshers?)\b/i.test(text);

    return {
      workMode,
      shiftRequirements,
      workingDays,
      interviewRequirements,
      languageRequirements: Array.from(languages),
      noticePeriodDaysMax,
      isFresherEligible,
    };
  }

  /**
   * Classify a skill into one of the 6 standard recruitment skill categories.
   */
  public static classifySkillCategory6(
    skillName: string,
    domain: UniversalDomain,
    existingCat?: string
  ): SkillCategory6 {
    if (
      existingCat === 'technical' ||
      existingCat === 'functional' ||
      existingCat === 'communication' ||
      existingCat === 'tools_technologies' ||
      existingCat === 'process_specific' ||
      existingCat === 'certification'
    ) {
      return existingCat;
    }
    const lower = (skillName || '').toLowerCase();

    if (/\b(certified|certification|cissp|cism|ceh|cka|pmp|csm|cpa|cfa|iso\s*27001)\b/i.test(lower)) {
      return 'certification';
    }
    if (/\b(communication|english|hindi|tamil|telugu|kannada|verbal|written|interpersonal|language)\b/i.test(lower)) {
      return 'communication';
    }
    if (/\b(voice\s+process|chat\s+process|blended\s+process|call\s+handling|visitor\s+management|courier|mailroom|appointment\s+scheduling|ci\/cd|scrum|agile|itil|gst\s+filing|bank\s+reconciliation|accounts\s+payable|payroll|sdlc)\b/i.test(lower)) {
      return 'process_specific';
    }
    if (/\b(saviynt|sailpoint|cyberark|okta|splunk|crowdstrike|burp\s+suite|nessus|docker|kubernetes|terraform|argocd|helm|prometheus|grafana|react|angular|vue|next\.js|spring\s+boot|kafka|redis|postgresql|mongodb|selenium|playwright|cypress|jmeter|postman|testng|tally|sap|salesforce|hubspot|zendesk|figma|sketch|adobe\s+xd|naukri|greenhouse|workday|aws|azure|gcp|amazon\s+s3)\b/i.test(lower)) {
      return 'tools_technologies';
    }
    if (['it_software', 'cloud_devops', 'data_ai', 'cybersecurity'].includes(domain)) {
      return 'technical';
    }
    return 'functional';
  }

  // ==========================================================================
  // DEFENSIVE EXPERIENCE EXTRACTION (NULLABLE, NO DEFAULT 0-30)
  // ==========================================================================

  public static extractExperience(
    jdText: string,
    sections: JDSectionSegmentation
  ): {
    minYears: number | null;
    maxYears: number | null;
    relevantYears: number | null;
    isUnspecified: boolean;
    rawSnippet: string;
    statements: string[];
    experienceConflict?: {
      detected: boolean;
      statements: string[];
      conflictMessage: string;
    };
  } {
    const searchScope = `${sections.requirements} ${sections.header} ${jdText}`;

    // Pattern 1: Explicit Range (e.g., "5 - 8 years", "5 to 8 yrs of experience")
    const rangeMatch = searchScope.match(
      /(?:experience|exp)?\s*[:\-]?\s*(\d+)\s*(?:-|to)\s*(\d+)\s*(?:years?|yrs?)(?:\s*(?:of)?\s*(?:relevant|hands-on|total)?\s*experience)?/i
    );
    if (rangeMatch) {
      const minYears = parseInt(rangeMatch[1], 10);
      const maxYears = parseInt(rangeMatch[2], 10);
      return {
        minYears,
        maxYears,
        relevantYears: minYears,
        isUnspecified: false,
        rawSnippet: rangeMatch[0].trim(),
        statements: [rangeMatch[0].trim()],
      };
    }

    // Pattern 2: Scan for all distinct minimum experience statements across the JD
    const statements: string[] = [];
    const lines = jdText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const foundValues: Array<{ years: number; fullLine: string; isHandsOn: boolean }> = [];

    for (const line of lines) {
      // Exclude education statements (e.g., "15 years full time education")
      if (/education|degree|schooling|qualification/i.test(line) && !/experience|exp/i.test(line)) {
        continue;
      }

      const match =
        line.match(/\b(\d+)\+?\s*(?:years?|yrs?)(?:\s*\([a-z]\))?\b.*?(?:experience|exp)/i) ||
        line.match(/(?:experience|exp).*?\b(\d+)\+?\s*(?:years?|yrs?)(?:\s*\([a-z]\))?\b/i) ||
        line.match(/(?:minimum|at\s+least)\s*(\d+)\s*(?:years?|yrs?)/i);

      if (match && match[1]) {
        const y = parseInt(match[1], 10);
        if (y === 15 && /education/i.test(line)) continue;
        const isHandsOn = /hands[\s-]on|strong\s+hands|development|onboarding|technical|relevant|specific/i.test(line);
        foundValues.push({ years: y, fullLine: line, isHandsOn });
        if (!statements.includes(line)) {
          statements.push(line);
        }
      }
    }

    if (foundValues.length > 0) {
      const distinctYears = Array.from(new Set(foundValues.map((v) => v.years)));
      const minYears = Math.min(...distinctYears);
      const relevantYears = Math.max(...distinctYears);
      const hasConflict = distinctYears.length > 1;

      let conflictObj: { detected: boolean; statements: string[]; conflictMessage: string } | undefined;
      if (hasConflict) {
        conflictObj = {
          detected: true,
          statements,
          conflictMessage: `Experience Conflict: Stated minimum ${minYears} years general experience conflicts with minimum ${relevantYears} years hands-on/technical experience. No maximum experience is specified.`,
        };
      }

      return {
        minYears,
        maxYears: null, // STRICT RULE: Never invent a maximum of 7 years or minYears+4! Keep blank when unspecified in JD.
        relevantYears: hasConflict ? relevantYears : minYears,
        isUnspecified: false,
        rawSnippet: statements.join(' | '),
        statements,
        experienceConflict: conflictObj,
      };
    }

    // STRICT DEFENSIVE RULE: If experience is not explicitly stated in JD, DO NOT default to 0-30!
    return {
      minYears: null,
      maxYears: null,
      relevantYears: null,
      isUnspecified: true,
      rawSnippet: '',
      statements: [],
    };
  }

  // ==========================================================================
  // EDUCATION & CERTIFICATIONS EXTRACTION WITH VERBATIM EVIDENCE
  // ==========================================================================

  public static extractEducation(
    sections: JDSectionSegmentation,
    fullText: string
  ): ExtractedEducation[] {
    const results: ExtractedEducation[] = [];
    const textToScan = `${sections.education} ${sections.requirements} ${sections.header} ${sections.responsibilities || fullText}`;

    const degreePatterns = [
      { pattern: /\b(15\s+years?\s+(?:full[\s-]time\s+)?education)\b/i, degree: "15 years full-time education" },
      { pattern: /\b(b\.e\.|b\.tech|bachelor(?:'s)?\s+degree|bachelor\s+of\s+engineering|b\.?sc\b|bca\b)\b/i, degree: "Bachelor's Degree" },
      { pattern: /\b(any\s+graduate|graduate|grad(?:\s+with)?)\b/i, degree: "Graduate" },
      { pattern: /\b(m\.e\.|m\.tech|master(?:'s)?\s+degree|mca\b|m\.?sc\b)\b/i, degree: "Master's Degree" },
      { pattern: /\b(ph\.?d|doctorate)\b/i, degree: "Doctorate / Ph.D." },
      { pattern: /\b(mba)\b/i, degree: "Master of Business Administration (MBA)" },
      { pattern: /\b(chartered\s+accountant|c\.?a\.?|cpa)\b/i, degree: "Chartered Accountant / CPA" },
      { pattern: /\b(mbbs|md)\b/i, degree: "Medical Degree (MBBS/MD)" },
    ];

    for (const item of degreePatterns) {
      const match = textToScan.match(item.pattern);
      if (match) {
        const matchIdx = match.index ?? 0;
        const surrounding = textToScan.substring(Math.max(0, matchIdx - 60), Math.min(textToScan.length, matchIdx + match[0].length + 60));
        const isMandatory = /mandatory|required|must\s+have|minimum\s+qualification/i.test(surrounding) || sections.education.length > 0;
        
        // Field of study: ONLY extract if explicitly stated in JD text; NEVER invent 'Relevant Field'
        let fieldOfStudy = '';
        if (!item.degree.includes('15 years')) {
          const explicitField = /computer\s+science|information\s+technology|software\s+engineering|mechanical\s+engineering|civil\s+engineering|electrical\s+engineering|finance|accounting/i.exec(textToScan);
          if (explicitField) {
            fieldOfStudy = explicitField[0];
          }
        }

        results.push({
          degreeLevel: item.degree,
          fieldOfStudy,
          isMandatory,
          rawSnippet: match[0],
          section: sections.education ? 'education' : 'requirements',
        });
      }
    }

    return results;
  }

  public static extractCertifications(
    sections: JDSectionSegmentation,
    fullText: string,
    domain: UniversalDomain
  ): ExtractedCertification[] {
    const results: ExtractedCertification[] = [];
    const textToScan = `${sections.certifications} ${sections.requirements} ${fullText}`;

    const certPatterns = [
      { pattern: /aws\s+certified\s+(?:solutions\s+architect|devops\s+engineer|developer)/i, name: 'AWS Certified Solutions Architect' },
      { pattern: /\bcka\b|certified\s+kubernetes\s+administrator/i, name: 'Certified Kubernetes Administrator (CKA)' },
      { pattern: /\bsaviynt\s+cert(?:ified|ification)?\b/i, name: 'Saviynt Certification' },
      { pattern: /\bcissp\b|certified\s+information\s+systems\s+security\s+professional/i, name: 'CISSP' },
      { pattern: /\bpmp\b|project\s+management\s+professional/i, name: 'PMP' },
      { pattern: /certified\s+scrum\s+master|\bcsm\b/i, name: 'Certified Scrum Master (CSM)' },
      { pattern: /\bcpa\b|chartered\s+financial\s+analyst|\bcfa\b/i, name: 'CPA / CFA' },
      { pattern: /six\s+sigma\s+(?:green|black)\s+belt/i, name: 'Six Sigma Certification' },
    ];

    for (const item of certPatterns) {
      const match = textToScan.match(item.pattern);
      if (match) {
        const matchIdx = match.index ?? 0;
        const surrounding = textToScan.substring(Math.max(0, matchIdx - 60), Math.min(textToScan.length, matchIdx + match[0].length + 60));
        const isPreferred = /preferred|desired|optional|plus|good\s+to\s+have/i.test(surrounding);
        const isMandatory = !isPreferred && (/mandatory|must\s+hold|\brequired\b/i.test(surrounding) || (Boolean(sections.certifications) && !isPreferred));
        results.push({
          certificationName: item.name,
          isMandatory,
          verificationTier: isMandatory ? 'required' : 'preferred',
          rawSnippet: match[0],
          section: sections.certifications ? 'certifications' : 'requirements',
        });
      }
    }

    return results;
  }

  /**
   * Universal contextual skill priority classifier:
   * Distinguishes explicit_mandatory, recommended_mandatory, required, preferred, supporting, and needs_confirmation
   * without hardcoding any domain/employer/skill names.
   */
  public static classifyContextualSkillPriorities(
    skills: ExtractedSkillItem[],
    title: string,
    jdText: string,
    sections: JDSectionSegmentation
  ): ExtractedSkillItem[] {
    const titleStopWords = new Set([
      'senior', 'lead', 'junior', 'engineer', 'developer', 'specialist',
      'manager', 'consultant', 'analyst', 'administrator', 'administrators',
      'associate', 'executive', 'head', 'architect', 'officer', 'coordinator',
    ]);
    const titleTokens = new Set(
      (title || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3 && !titleStopWords.has(t))
    );
    const titleNorm = (title || '').toLowerCase();
    // Always merge deterministic source-grounded segmentation so missing/incorrect LLM sections never erase JD evidence
    const detSections = jdText ? this.segmentJDSections(jdText) : sections;
    const effectiveSummary = [sections.summary, detSections.summary].filter(Boolean).join('\n');
    const effectiveRequirements = [sections.requirements, detSections.requirements].filter(Boolean).join('\n');
    const effectivePreferred = [sections.preferred, detSections.preferred].filter(Boolean).join('\n');
    const effectiveResponsibilities = [sections.responsibilities, detSections.responsibilities].filter(Boolean).join('\n');

    const summaryLower = (effectiveSummary || jdText.slice(0, 500) || '').toLowerCase();
    const reqSecLower = effectiveRequirements.toLowerCase();
    const prefSecLower = effectivePreferred.toLowerCase();

    // Missing Required Competency Recovery from authoritative source Requirements section (zero LLM calls)
    const recoveredSkills: ExtractedSkillItem[] = [...skills];
    if (effectiveRequirements.trim().length > 0) {
      const existingNorm = new Set(
        recoveredSkills.map((s) => SkillKnowledgeService.normalize(s.skillName || ''))
      );
      const existingLower = new Set(
        recoveredSkills.map((s) => (s.skillName || '').toLowerCase().trim())
      );
      const reqLines = effectiveRequirements.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      for (const reqLine of reqLines) {
        const lineLower = reqLine.toLowerCase();
        // Skip negated requirement lines
        if (/\b(not\s+required|no\s+(?:prior\s+)?(?:experience|need)|without\s+requiring)\b/i.test(lineLower)) continue;
        const phrases = reqLine
          .split(/[:,;•]|(?:\s+and\s+)/i)
          .map((p) =>
            p
              .replace(/\b(experience|skills?|knowledge|exposure|proficiency|expertise)\b/gi, ' ')
              .replace(/[.()]+/g, ' ')
              .replace(/\s+/g, ' ')
              .trim()
          )
          .filter((p) => p.length >= 2 && p.length <= 60);
        const candidatesToResolve = new Set<string>(phrases);
        for (const p of phrases) {
          for (const w of p.split(/\s+/)) {
            if (w.length >= 3) candidatesToResolve.add(w);
          }
        }
        for (const phrase of candidatesToResolve) {
          const resolved = SkillKnowledgeService.resolveCanonicalSkill(phrase);
          let canon = resolved?.canonicalName || '';
          if (!canon) {
            // Recover unseen technical/functional nouns from explicit "Label: item1, item2" requirement lines
            const colonIdx = reqLine.indexOf(':');
            const isAfterColonPhrase =
              colonIdx !== -1 &&
              reqLine.slice(colonIdx + 1).toLowerCase().includes(phrase.toLowerCase());
            const wordCount = phrase.split(/\s+/).length;
            const noisePhrase =
              /^(?:administration|configuration|management|automation|scripting|methodologies|development|engineering|support|workflows?|custom\s+fields?|screens?|schemes?|permissions?|slas?|queues?|request\s+types?|service\s+desks?|space\s+management|customization|integration|project\s+management|strong|hands|good|working|knowledge|understanding|ability|including|related|various|multiple|other)$/i.test(
                phrase
              );
            if (isAfterColonPhrase && wordCount <= 2 && phrase.length >= 4 && !noisePhrase && !/^\d+$/.test(phrase)) {
              canon = phrase;
            }
          }
          if (!canon) continue;
          const canonNorm = SkillKnowledgeService.normalize(canon);
          if (existingNorm.has(canonNorm) || existingLower.has(canon.toLowerCase())) continue;
          const coveredByMoreSpecific = recoveredSkills.some(
            (ex) => ex.skillName.toLowerCase().includes(canon.toLowerCase())
          );
          if (!coveredByMoreSpecific) {
            existingNorm.add(canonNorm);
            existingLower.add(canon.toLowerCase());
            recoveredSkills.push({
              skillName: canon,
              normalizedSkillName: canonNorm,
              skillCategory: 'technical',
              matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
              minYearsExperience: null,
              weight: 7,
              synonyms: SkillKnowledgeService.getSynonyms(canon).slice(0, 8),
              explicitOrInferred: 'explicit',
              confidence: 'high',
              section: 'Required Technical Skills',
              rawSnippet: reqLine.slice(0, 180),
              needsReview: true,
            });
          }
        }
      }
    }

    const childOperationalPattern =
      /\b(troubleshooting|user\s+management|group\s+management|role\s+management|dashboard|filters|reports|upgrades?|migrations?|patching|backups?|monitoring|maintenance|permissions?|reporting|ticketing|helpdesk|documentation|collaboration|coordination|custom\s+fields?|screens?|schemes?|slas?|queues?|request\s+types?|space\s+management|workflows?)\b/i;
    const broadUmbrellaPattern =
      /\b(expertise|tools?|suite|ecosystem|fundamentals|concepts|platform\s+knowledge|best\s+practices)\b/i;
    const coreDisciplineNounPattern =
      /\b(administration|admin|workflow\s+configuration|configuration|architecture|development|engineering|accounting|recruitment|marketing|support|analytics)\b/i;

    // Pass 1: Section-aware contextual classification (no brand-token flooding)
    const initial = recoveredSkills.map((sk) => {
      const nameLower = (sk.skillName || '').toLowerCase();
      const snippetLower = (sk.rawSnippet || '').toLowerCase();
      const sectionLower = (sk.section || '').toLowerCase();

      // Multi-source evidence reconciliation across all JD sections (not just the first section the LLM tagged)
      const genericRoleSuffixes =
        /\b(administration|admin|management|configuration|integration|automation|development|engineering|skills?|tools?|expertise|framework|methodologies|methodology|optimization|service)\b/gi;
      const coreStem = nameLower
        .replace(genericRoleSuffixes, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const hasDistinctStem = coreStem.length >= 4 && coreStem !== nameLower;
      const stemTokens = coreStem
        .split(/\s+/)
        .filter((t) => t.length >= 3);
      const matchesSectionText = (secText: string): boolean => {
        if (!secText) return false;
        if (secText.includes(nameLower)) return true;
        if (hasDistinctStem) {
          const escaped = coreStem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          if (new RegExp(`\\b${escaped}s?\\b`, 'i').test(secText)) return true;
        }
        return false;
      };

      const findMatchingSentence = (secText: string): string => {
        if (!secText) return '';
        const sentences = secText.split(/[\r\n.;•]+/).map((s) => s.trim()).filter(Boolean);
        const direct = sentences.find((s) => matchesSectionText(s.toLowerCase()));
        if (direct) return direct;
        if (stemTokens.length >= 2) {
          return (
            sentences.find((s) =>
              stemTokens.every((t) => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`, 'i').test(s))
            ) || ''
          );
        }
        return '';
      };

      const reqMatchedSentence = findMatchingSentence(effectiveRequirements);
      const prefMatchedSentence = findMatchingSentence(effectivePreferred);
      const respMatchedSentence = findMatchingSentence(effectiveResponsibilities);
      const sumMatchedSentence = findMatchingSentence(effectiveSummary);

      const negatedInReq =
        /\b(not\s+required|no\s+(?:prior\s+)?(?:experience|need)|without\s+requiring)\b/i.test(reqMatchedSentence);
      const optionalInReq =
        /\b(good[\s-]+to[\s-]+have|nice[\s-]+to[\s-]+have|optional|added\s+advantage|preferred|plus|bonus|exposure\s+to|familiarity\s+with)\b/i.test(
          reqMatchedSentence
        );

      const inRequirementsSection =
        !negatedInReq &&
        !optionalInReq &&
        (sectionLower.includes('require') ||
          sectionLower.includes('qualif') ||
          sectionLower.includes('skill') ||
          Boolean(reqMatchedSentence) ||
          matchesSectionText(reqSecLower));

      const preferredClause =
        /\b(good[\s-]+to[\s-]+have|nice[\s-]+to[\s-]+have|added\s+advantage|desirable|preferred|plus|bonus|exposure\s+to|familiarity\s+with|optional)\b/i.test(
          snippetLower
        ) ||
        optionalInReq ||
        sectionLower.includes('preferred') ||
        sectionLower.includes('good') ||
        sectionLower.includes('optional') ||
        (matchesSectionText(prefSecLower) && !inRequirementsSection);

      const explicitMandatoryTextSignal =
        /\b(must\s+have|mandatory|mandate|essential|compulsory|non[\s-]negotiable|required\s+without\s+exception)\b/i.test(
          `${snippetLower} ${reqMatchedSentence.toLowerCase()}`
        );
      const explicitMandatoryClause =
        explicitMandatoryTextSignal || (sk.matchRule.startsWith('mandatory') && !preferredClause);

      const inResponsibilitiesSection =
        sectionLower.includes('responsib') ||
        matchesSectionText(effectiveResponsibilities.toLowerCase()) ||
        sk.explicitOrInferred === 'inferred';

      const reconciledSections: string[] = [];
      if (sumMatchedSentence || sectionLower.includes('summary')) reconciledSections.push('Role Summary');
      if (inRequirementsSection) reconciledSections.push('Required Technical Skills');
      if (respMatchedSentence || sectionLower.includes('responsib')) reconciledSections.push('Key Responsibilities');
      if (prefMatchedSentence || sectionLower.includes('preferred')) reconciledSections.push('Preferred Qualifications');
      const consolidatedSection =
        reconciledSections.length > 0 ? reconciledSections.join(' + ') : sk.section || 'Job Description';
      const consolidatedSnippet =
        (inRequirementsSection && reqMatchedSentence) ||
        sk.rawSnippet ||
        sumMatchedSentence ||
        respMatchedSentence ||
        prefMatchedSentence ||
        '';

      const skillTokens = nameLower
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((t) => t.length >= 3);
      const overlapsPrimaryTitle = skillTokens.some((t) => titleTokens.has(t));
      const isBroadUmbrella = broadUmbrellaPattern.test(nameLower);
      const isChildOperational =
        childOperationalPattern.test(nameLower) &&
        !/\bworkflow\s+(?:configuration|management)\b/i.test(nameLower);
      const isCommunicationOnly = String(sk.skillCategory || '') === 'communication';
      const isProcessMethodology = String(sk.skillCategory || '') === 'process_specific';

      const strongHandsOnInSummaryOrReq =
        /\b(strong\s+(?:experience|hands[\s-]on|expertise)|hands[\s-]on\s+(?:experience|expertise)|core\s+competenc|primary\s+responsibility)\b/i.test(
          snippetLower
        ) ||
        (summaryLower.includes(nameLower) &&
          /\b(strong\s+hands[\s-]on|strong\s+experience|expertise\s+in|core)\b/i.test(summaryLower));

      // Core role competency: aligns directly with primary title AND is either the core platform/discipline itself
      // or a core discipline noun (e.g., Administration, Workflow Configuration, Development), NOT a child task,
      // NOT a broad umbrella, and NOT a separate secondary module/methodology.
      const isExactTitlePlatform =
        overlapsPrimaryTitle &&
        (titleNorm.includes(nameLower) ||
          coreDisciplineNounPattern.test(nameLower) ||
          (skillTokens.length <= 2 && skillTokens.every((t) => titleTokens.has(t))));

      const isCoreTitleSkill =
        isExactTitlePlatform &&
        !isChildOperational &&
        !isBroadUmbrella &&
        !isCommunicationOnly &&
        !isProcessMethodology;

      const llmRecommended = sk.recommendedPriority === 'recommended_mandatory';
      const allowCoreRecommendation =
        isCoreTitleSkill ||
        (llmRecommended &&
          !isChildOperational &&
          !isBroadUmbrella &&
          !isCommunicationOnly &&
          !isProcessMethodology &&
          strongHandsOnInSummaryOrReq);

      let priority: SkillPriorityTier;
      let roleCategoryLabel: string;
      let matchRule = sk.matchRule;
      let weight = sk.weight || 5;
      let needsConfirmation = Boolean(sk.needsConfirmation);

      if (preferredClause && !explicitMandatoryClause) {
        priority = 'preferred';
        roleCategoryLabel = 'Preferred skill (good-to-have / added advantage)';
        matchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        weight = Math.min(weight, 5);
        needsConfirmation = false;
      } else if (explicitMandatoryClause && !preferredClause) {
        priority = 'explicit_mandatory';
        roleCategoryLabel = 'Explicit mandatory requirement';
        matchRule =
          sk.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT
            ? MATCH_RULES.MANDATORY_CURRENT_PROJECT
            : MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
        weight = Math.max(weight, 9);
        needsConfirmation = false;
      } else if (allowCoreRecommendation) {
        priority = 'recommended_mandatory';
        roleCategoryLabel = 'Core role-defining competency (recruiter confirmation recommended)';
        matchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        weight = Math.max(weight, 8);
        needsConfirmation = true;
      } else if (inRequirementsSection && !isCommunicationOnly && !isChildOperational) {
        // Skills (including Scrum/Kanban/Agile process methodologies) under Required Technical Skills retain 'required'
        priority = 'required';
        roleCategoryLabel = 'Required competency from requirements/skills section';
        matchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        weight = Math.max(weight, 7);
        needsConfirmation = true;
      } else if (inResponsibilitiesSection || isChildOperational || isCommunicationOnly || isBroadUmbrella) {
        priority = 'supporting';
        roleCategoryLabel = isBroadUmbrella
          ? 'Broad umbrella competency'
          : 'Supporting responsibility / operational competency';
        matchRule =
          sk.matchRule === MATCH_RULES.ADDITIONAL_GENERAL
            ? MATCH_RULES.ADDITIONAL_GENERAL
            : MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        weight = Math.min(weight, 4);
        needsConfirmation = false;
      } else {
        priority = 'needs_confirmation';
        roleCategoryLabel = 'Competency awaiting recruiter priority confirmation';
        matchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        weight = 6;
        needsConfirmation = true;
      }

      return {
        sk: {
          ...sk,
          section: consolidatedSection,
          rawSnippet: consolidatedSnippet || sk.rawSnippet,
        },
        priority,
        roleCategoryLabel,
        matchRule,
        weight,
        needsConfirmation,
        isBroadUmbrella,
        isChildOperational,
        tokens: skillTokens,
      };
    });

    // Pass 2: Universal parent-child & broad-overlap deduplication (matching distinct domain tokens only)
    const genericGroupStopWords = new Set([
      'management', 'administration', 'admin', 'configuration', 'integration', 'automation',
      'support', 'services', 'service', 'desk', 'optimization', 'skills', 'skill', 'tools',
      'tool', 'expertise', 'framework', 'methodologies', 'methodology', 'system', 'systems',
      'space', 'spaces', 'project', 'projects', 'process', 'processes',
    ]);
    const getDistinctDomainTokens = (tokens: string[]) =>
      tokens.filter((t) => !genericGroupStopWords.has(t));

    const activeParents = initial.filter(
      (item) => item.priority === 'explicit_mandatory' || item.priority === 'recommended_mandatory'
    );
    const nonBroadSkills = initial.filter((item) => !item.isBroadUmbrella);

    return initial.map((item) => {
      let { priority, roleCategoryLabel, matchRule, weight, needsConfirmation } = item;
      let parentSkill = item.sk.parentSkill;
      let overlapNote = '';
      const itemDistinctTokens = getDistinctDomainTokens(item.tokens);

      // Link child operational competencies to matching parent competency using distinct domain tokens
      if (item.isChildOperational && priority !== 'explicit_mandatory') {
        const matchedParent = activeParents.find((p) => {
          if (p.sk.skillName === item.sk.skillName) return false;
          if (item.sk.parentSkill && p.sk.skillName.toLowerCase() === item.sk.parentSkill.toLowerCase()) {
            return true;
          }
          const parentDistinctTokens = getDistinctDomainTokens(p.tokens);
          return itemDistinctTokens.some((t) => parentDistinctTokens.includes(t));
        });
        if (matchedParent) {
          parentSkill = matchedParent.sk.skillName;
          priority = 'supporting';
          roleCategoryLabel = `Supporting child responsibility under ${matchedParent.sk.skillName}`;
          matchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
          weight = Math.min(weight, 4);
          needsConfirmation = false;
          overlapNote = `Child responsibility covered under core competency ${matchedParent.sk.skillName}.`;
        }
      }

      // Detect broad umbrella competency overlapping specific extracted skills
      if (item.isBroadUmbrella && priority !== 'explicit_mandatory') {
        const overlappingSpecifics = nonBroadSkills
          .filter(
            (s) =>
              s.sk.skillName !== item.sk.skillName &&
              (s.tokens.some((t) => item.tokens.includes(t)) ||
                (s.priority === 'recommended_mandatory' && item.tokens.some((t) => titleTokens.has(t))))
          )
          .map((s) => s.sk.skillName);

        if (overlappingSpecifics.length > 0) {
          priority = 'supporting';
          roleCategoryLabel = 'Broad umbrella competency overlapping specific skills';
          matchRule = MATCH_RULES.ADDITIONAL_GENERAL;
          weight = Math.min(weight, 4);
          needsConfirmation = false;
          overlapNote = `Overlaps with specific competencies: ${overlappingSpecifics.slice(0, 4).join(', ')}.`;
        }
      }

      // Cap recommended_mandatory to the highest-signal core competencies (max 4) so secondary items stay 'required'
      const sourceSection = (item.sk.section || '').trim() || 'Job Description';
      const snippetClean = (item.sk.rawSnippet || '').replace(/\s+/g, ' ').trim();
      const evidenceQuote = snippetClean
        ? ` Evidence: "${snippetClean.slice(0, 140)}${snippetClean.length > 140 ? '…' : ''}"`
        : '';

      const rawExistingReason = (item.sk.classificationReason || '').trim();
      const isGenericReason =
        !rawExistingReason ||
        rawExistingReason.length < 24 ||
        /^(explicit(?:ly)?\s+mention|mentioned\s+in|found\s+in|listed\s+in\s+jd)/i.test(rawExistingReason);

      const builtReason = `${roleCategoryLabel} (Section: ${sourceSection}).${overlapNote ? ` ${overlapNote}` : ''}${evidenceQuote}`;
      const finalReason = isGenericReason || overlapNote ? builtReason : rawExistingReason;

      return {
        ...item.sk,
        parentSkill,
        matchRule,
        weight,
        extractedPriority: item.sk.extractedPriority || priority,
        recommendedPriority: priority,
        classificationReason: finalReason,
        needsConfirmation,
        needsReview: item.sk.needsReview || needsConfirmation,
      };
    });
  }

  // ==========================================================================
  // DEFENSIVE EXTRACTION HEURISTIC RELIABILITY INDEX (EHRI)
  // Scale: 0 to 100
  // Formula: EHRI = max(0, min(100, 0.30*Scov + 0.25*Dcert + 0.25*Ccons + 0.20*Sval - Penalties))
  // ==========================================================================

  public static calculateEHRI(
    extracted: ExtractedJDRequirement,
    sections: JDSectionSegmentation,
    domainCertaintyScore: number
  ): ExtractionReliabilityIndex {
    // 1. Source Coverage Score (Scov): measure extraction grounding rather than penalizing missing section labels
    let sCov = 0;
    const hasResponsibilities = Boolean((sections.responsibilities && sections.responsibilities.length > 20) || (extracted.keyResponsibilities && extracted.keyResponsibilities.length > 0));
    const hasRequirements = Boolean((sections.requirements && sections.requirements.length > 20) || extracted.extractedSkills.length > 0);
    if (hasResponsibilities) sCov += 40;
    if (hasRequirements) sCov += 40;
    if ((sections.header && sections.header.length > 10) || (sections.summary && sections.summary.length > 20) || extracted.title.length >= 3) sCov += 20;

    // 2. Domain Certainty Score (Dcert)
    const dCert = Math.max(0, Math.min(100, domainCertaintyScore));

    // 3. Consistency Score (Ccons)
    let cCons = 100;
    const lowerTitle = extracted.title.toLowerCase();
    const domainMeta = UNIVERSAL_DOMAIN_TAXONOMY[extracted.domain];
    const matchesDomainKeywords = domainMeta.keywords.some((k) => lowerTitle.includes(k));
    if (!matchesDomainKeywords && !domainMeta.patterns.some((p) => p.test(lowerTitle))) {
      cCons = 75;
    }

    // 4. Schema Validation Score (Sval): reward grounded extraction; do not tank when source omits optional fields
    let sVal = 0;
    if (extracted.title && extracted.title.length >= 3) sVal += 30;
    const mandatorySkills = extracted.extractedSkills.filter(
      (s) => s.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT || s.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS
    );
    if (mandatorySkills.length > 0) {
      sVal += 35;
    } else if (extracted.extractedSkills.length > 0) {
      sVal += 30;
    }
    if (!extracted.isExperienceUnspecified) sVal += 20;
    else sVal += 10;
    if (extracted.location || extracted.openToRemote) sVal += 15;
    else sVal += 10;

    // 5. Penalties (only penalize real extraction/conflict defects, not absent source metadata)
    let penaltyTotal = 0;
    const penalties: Array<{ code: string; penalty: number; reason: string }> = [];
    const criticalWarnings: string[] = [];

    if (extracted.experienceConflict?.detected) {
      penaltyTotal += 15;
      penalties.push({
        code: 'EXPERIENCE_CONFLICT',
        penalty: 15,
        reason: extracted.experienceConflict.conflictMessage,
      });
      criticalWarnings.push('EXPERIENCE_CONFLICT');
    }

    const recommendedMandatory = extracted.extractedSkills.filter(
      (s) => s.recommendedPriority === 'recommended_mandatory'
    );
    const confirmationRequiredCount = extracted.extractedSkills.filter(
      (s) =>
        !s.recruiterConfirmedPriority &&
        (s.needsConfirmation || s.recommendedPriority === 'recommended_mandatory')
    ).length;
    const recruiterConfirmationCompleteness =
      extracted.extractedSkills.length > 0
        ? Math.round(
            ((extracted.extractedSkills.length - confirmationRequiredCount) /
              extracted.extractedSkills.length) *
              100
          )
        : 0;

    if (extracted.extractedSkills.length === 0) {
      penaltyTotal += 40;
      penalties.push({
        code: 'CRITICAL_NO_SKILLS_EXTRACTED',
        penalty: 40,
        reason: 'No skills or competencies were extracted from the JD.',
      });
      criticalWarnings.push('CRITICAL_NO_SKILLS_EXTRACTED');
    } else if (
      mandatorySkills.length === 0 &&
      (confirmationRequiredCount > 0 || recruiterConfirmationCompleteness < 100)
    ) {
      // Advisory only: do NOT artificially penalize extraction reliability based on recruiter mandatory count
      criticalWarnings.push(
        recommendedMandatory.length > 0
          ? `${recommendedMandatory.length} AI-recommended core competencies await your confirmation as Mandatory.`
          : 'Core skill priorities require recruiter confirmation before strict mandatory matching.'
      );
    }

    const genericTitles = ['software engineer', 'developer', 'professional', 'engineer', 'associate'];
    if (genericTitles.includes(lowerTitle)) {
      penaltyTotal += 20;
      penalties.push({
        code: 'CRITICAL_AMBIGUOUS_TITLE',
        penalty: 20,
        reason: 'Job title is generic and may attract mismatched candidates.',
      });
      criticalWarnings.push('CRITICAL_AMBIGUOUS_TITLE');
    }

    // Weighted Extraction Reliability Score (independent of recruiter mandatory count)
    const baseEHRI = Math.round(0.3 * sCov + 0.25 * dCert + 0.25 * cCons + 0.2 * sVal);
    const finalEHRI = Math.max(0, Math.min(100, baseEHRI - penaltyTotal));

    const requiresRecruiterReview = finalEHRI < 60 || criticalWarnings.length > 0;

    let advisoryMessage: string | undefined;
    if (requiresRecruiterReview) {
      const reasons: string[] = [];
      if (extracted.isExperienceUnspecified) reasons.push('experience range is unspecified');
      if (extracted.experienceConflict?.detected) reasons.push('experience requirements conflict');
      if (mandatorySkills.length === 0 && confirmationRequiredCount > 0) {
        reasons.push(
          recommendedMandatory.length > 0
            ? `${recommendedMandatory.length} AI-recommended mandatory competencies await confirmation`
            : 'skill priorities await recruiter confirmation'
        );
      }
      if (finalEHRI < 60) reasons.push(`extraction reliability is ${finalEHRI}%`);
      advisoryMessage = `Recruiter review required before activating: ${reasons.join(', ')}.`;
    }

    return {
      ehriScore: finalEHRI,
      recruiterConfirmationCompleteness,
      sourceCoverageScore: sCov,
      domainCertaintyScore: dCert,
      consistencyScore: cCons,
      schemaValidationScore: sVal,
      penalties,
      requiresRecruiterReview,
      criticalWarnings,
      advisoryMessage,
    };
  }

  // ==========================================================================
  // DETERMINISTIC UNIVERSAL MULTI-DOMAIN RULE ENGINE
  // ==========================================================================

  public static extractSalaryLPA(jdText: string): {
    minSalaryLPA: number | null;
    maxSalaryLPA: number | null;
  } {
    const clean = (jdText || '').replace(/,/g, '');
    const lpaUnit = '(?:l\\.?p\\.?a\\.?|lakh(?:s)?|lac(?:s)?|lack(?:s)?|l)(?:\\s*(?:ctc|p\\.?a\\.?|per\\s+annum))?';

    // 1. Range in Lakhs / LPA / CTC:
    // e.g. "Salary :- 2 Lack CTC to 4.5 Lack CTC", "5 - 8 LPA", "INR 6 to 10 Lakhs", "3.5-5.5 L.P.A"
    const rangeRx = new RegExp(
      `(?:salary|ctc|compensation|package|pay|remuneration)?[\\s:\\-]*?(?:rs\\.?|inr|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*(?:${lpaUnit})?\\s*(?:to|\\-|–|—)\\s*(?:rs\\.?|inr|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*${lpaUnit}\\b`,
      'i'
    );
    const rangeMatch = clean.match(rangeRx);
    if (rangeMatch) {
      const a = parseFloat(rangeMatch[1]);
      const b = parseFloat(rangeMatch[2]);
      if (!Number.isNaN(a) && !Number.isNaN(b) && a > 0 && b >= a && b <= 300) {
        return { minSalaryLPA: a, maxSalaryLPA: b };
      }
    }

    // 2. "Upto X LPA / CTC"
    const uptoRx = new RegExp(
      `\\b(?:up\\s*to|upto|max(?:imum)?)\\s*(?:rs\\.?|inr|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*${lpaUnit}\\b`,
      'i'
    );
    const uptoMatch = clean.match(uptoRx);
    if (uptoMatch) {
      const maxVal = parseFloat(uptoMatch[1]);
      if (!Number.isNaN(maxVal) && maxVal > 0 && maxVal <= 300) {
        return { minSalaryLPA: null, maxSalaryLPA: maxVal };
      }
    }

    // 3. Single explicit LPA / Lakh / Lack CTC value: e.g. "CTC: 4.5 LPA", "Salary: 6 Lack CTC"
    const singleRx = new RegExp(
      `(?:salary|ctc|compensation|package)[\\s:\\-]+(?:rs\\.?|inr|₹)?\\s*(\\d+(?:\\.\\d+)?)\\s*${lpaUnit}\\b`,
      'i'
    );
    const singleMatch = clean.match(singleRx);
    if (singleMatch) {
      const val = parseFloat(singleMatch[1]);
      if (!Number.isNaN(val) && val > 0 && val <= 300) {
        return { minSalaryLPA: val, maxSalaryLPA: val };
      }
    }

    // 4. Monthly salary range in INR (e.g. "15000 - 25000 per month" or "20k to 30k / month") -> convert to LPA
    const monthlyRangeRx = /(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(k)?\s*(?:to|\-|–|—)\s*(?:rs\.?|inr|₹)?\s*(\d+(?:\.\d+)?)\s*(k)?\s*(?:per\s+month|\/month|p\.?m\.?)\b/i;
    const monthlyMatch = clean.match(monthlyRangeRx);
    if (monthlyMatch) {
      const m1 = parseFloat(monthlyMatch[1]) * (monthlyMatch[2] ? 1000 : 1);
      const m2 = parseFloat(monthlyMatch[3]) * (monthlyMatch[4] ? 1000 : 1);
      if (!Number.isNaN(m1) && !Number.isNaN(m2) && m1 >= 3000 && m2 >= m1) {
        const minLpa = Math.round(((m1 * 12) / 100000) * 100) / 100;
        const maxLpa = Math.round(((m2 * 12) / 100000) * 100) / 100;
        return { minSalaryLPA: minLpa, maxSalaryLPA: maxLpa };
      }
    }

    return { minSalaryLPA: null, maxSalaryLPA: null };
  }

  public static extractLocation(jdText: string): string {
    const text = jdText || '';
    const headerLoc = text.match(
      /\bLocation\s*[:\-]+\s*([^\n\r]+?)(?=(?:Work\s*Mode|Experience|Shift|Salary|CTC|Department|Role|Job\s*Type)\s*[:\-]|\n|$)/i
    );
    if (headerLoc && headerLoc[1]) {
      const cleaned = headerLoc[1]
        .replace(/\s+/g, ' ')
        .replace(/[.,;:\-]+$/, '')
        .replace(/\s*\((?:hybrid|remote|onsite|on-site|wfh|work\s*from\s*home|work\s*from\s*office)\)\s*$/i, '')
        .replace(/[.,;:\-]+$/, '')
        .trim();
      if (cleaned.length >= 2 && cleaned.length <= 60 && !/^(remote|any|flexible)$/i.test(cleaned)) {
        return cleaned;
      }
    }
    const cityMatch = text.match(
      /\b(Bengaluru|Bangalore|Chennai|Hyderabad|Pune|Mumbai|Delhi|Noida|Coimbatore|Kochi|Gurugram|Mysuru|Kolkata|Ahmedabad|Chandigarh)(?=\b|[A-Z]|$)/i
    );
    return cityMatch ? cityMatch[1] : '';
  }

  public static deterministicUniversalExtraction(
    inputTitle: string,
    jdText: string,
    sections: JDSectionSegmentation,
    domain: UniversalDomain,
    domainCertaintyScore: number
  ): ExtractedJDRequirement {
    const titleExtraction = this.extractJobTitle(inputTitle, jdText, sections, domain);
    const expExtraction = this.extractExperience(jdText, sections);
    const salaryExtraction = this.extractSalaryLPA(jdText);
    const education = this.extractEducation(sections, jdText);
    const certifications = this.extractCertifications(sections, jdText, domain);

    // Location extraction: only populate if explicitly mentioned in JD text. Never assume default city.
    const location = this.extractLocation(jdText);
    const openToRemote = /remote|hybrid/i.test(jdText);

    // Domain Skill Bank Extraction
    const extractedSkills = this.extractDomainSkills(jdText, sections, domain);

    const domainMeta = UNIVERSAL_DOMAIN_TAXONOMY[domain];

    return {
      title: titleExtraction.originalTitle,
      originalTitle: titleExtraction.originalTitle,
      normalizedTitle: titleExtraction.normalizedTitle,
      jobFamily: titleExtraction.jobFamily,
      domain,
      domainDisplayName: domainMeta.displayName,
      alternateDesignations: titleExtraction.alternateDesignations,
      intelligenceVersion: JD_INTELLIGENCE_VERSION,
      minExperienceYears: expExtraction.minYears,
      maxExperienceYears: expExtraction.maxYears,
      relevantExperienceYears: expExtraction.relevantYears,
      isExperienceUnspecified: expExtraction.isUnspecified,
      minSalaryLPA: salaryExtraction.minSalaryLPA,
      maxSalaryLPA: salaryExtraction.maxSalaryLPA,
      experienceStatements: expExtraction.statements,
      experienceConflict: expExtraction.experienceConflict,
      location,
      openToRemote,
      employmentType: this.detectEmploymentType(jdText),
      extractedSkills: this.refineExtractedSkillsUniversal(
        this.decomposeCombinedSkills(extractedSkills),
        sections,
        jdText
      ),
      educationRequirements: education,
      certificationRequirements: certifications,
      keyResponsibilities: this.extractKeyResponsibilities(sections, jdText, domain),
      summary: sections.summary || `Requirement for ${titleExtraction.originalTitle} in ${domainMeta.displayName}.`,
      sections: {
        responsibilities: sections.responsibilities,
        requirements: sections.requirements,
      },
      reliability: {
        ehriScore: 70,
        sourceCoverageScore: 80,
        domainCertaintyScore,
        consistencyScore: 90,
        schemaValidationScore: 80,
        penalties: [],
        requiresRecruiterReview: false,
        criticalWarnings: [],
      },
    };
  }

  // ==========================================================================
  // DOMAIN SKILL EXTRACTION WITH STRICT EVIDENCE & PARENT-CHILD SEPARATION
  // ==========================================================================

  private static extractDomainSkills(
    jdText: string,
    sections: JDSectionSegmentation,
    domain: UniversalDomain
  ): ExtractedSkillItem[] {
    const text = `${sections.requirements} ${sections.responsibilities} ${jdText}`;
    const skills: ExtractedSkillItem[] = [];

    // Comprehensive Universal Skill Catalogs per Domain
    const skillCatalog: Array<{
      domains: UniversalDomain[];
      name: string;
      weight: number;
      defaultRule: MatchRule;
      pattern: RegExp;
      synonyms: string[];
      alternatives?: string[];
      skillCategory?: 'primary_mandatory' | 'saviynt_capability' | 'integration_technology' | 'enterprise_integration' | 'general';
    }> = [
      // Cloud & DevOps (Strict technology entity separation, zero false synonyms)
      // Cloud Platform Parent
      {
        domains: ['cloud_devops'],
        name: 'AWS Cloud Architecture',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\b(aws\s+(?:cloud\s+)?architect(ure)?|cloud\s+architect(ure)?|solutions?\s+architect(ure)?)\b/i,
        synonyms: ['AWS Architecture', 'AWS Solutions Architecture', 'Cloud Architecture (AWS)', 'AWS Infrastructure Architecture'],
        alternatives: [],
      },
      // Cybersecurity, Identity & Access Management (IAM) & IGA
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Saviynt Identity Platform',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        skillCategory: 'primary_mandatory',
        pattern: /\b(saviynt(\s+identity\s+platform|\s+eic)?)\b/i,
        synonyms: ['Saviynt', 'Saviynt EIC', 'Saviynt Identity Governance', 'Saviynt IGA', 'Saviynt Platform'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Saviynt Application Onboarding',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'saviynt_capability',
        pattern: /\b(saviynt\s+application\s+onboarding|application\s+onboarding)\b/i,
        synonyms: ['Application Onboarding', 'Saviynt Onboarding'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Identity Governance and Administration (IGA)',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'saviynt_capability',
        pattern: /\b(iga|identity\s+governance(\s+and\s+administration)?)\b/i,
        synonyms: ['IGA', 'Identity Governance'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Identity & Access Management (IAM)',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'saviynt_capability',
        pattern: /\b(iam|identity\s+(?:and|&)\s+access\s+management)\b/i,
        synonyms: ['IAM', 'Identity & Access Management', 'Identity Governance'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Saviynt Workflows & ARS',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'saviynt_capability',
        pattern: /\b(saviynt\s+workflows?|\bars\b|access\s+request\s+system|sod\s+controls?|segregation\s+of\s+duties)\b/i,
        synonyms: ['ARS', 'SoD Controls', 'Access Request System'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'SCIM',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bscim\b/i,
        synonyms: ['SCIM Protocol', 'System for Cross-domain Identity Management'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Active Directory / Azure AD',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\b(active\s+directory|\bad\b|azure\s+ad|entra\s+id)\b/i,
        synonyms: ['Active Directory', 'Azure AD', 'Entra ID'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'REST API',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\brest(?:\s+api)?\b/i,
        synonyms: ['RESTful API', 'REST Web Services'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'SOAP',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bsoap(?:\s+web\s+services?|\s+api)?\b/i,
        synonyms: ['SOAP API', 'SOAP Web Services'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'JDBC',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bjdbc\b/i,
        synonyms: ['Java Database Connectivity', 'JDBC Connectors'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'SAP GRC',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\bsap\s+grc\b/i,
        synonyms: ['SAP Governance Risk and Compliance'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'ServiceNow',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\bservicenow\b/i,
        synonyms: ['ServiceNow Integration'],
      },
      {
        domains: ['cybersecurity'],
        name: 'SQL',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bsql\b/i,
        synonyms: ['Structured Query Language', 'ANSI SQL'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'JSON',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bjson\b/i,
        synonyms: ['JavaScript Object Notation'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'XML',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bxml\b/i,
        synonyms: ['Extensible Markup Language'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'Web Services',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'integration_technology',
        pattern: /\bweb\s+services?\b/i,
        synonyms: ['Web Service Integration'],
      },
      {
        domains: ['cybersecurity', 'cloud_devops', 'it_software'],
        name: 'SAP',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\bsap\b(?!\s*(?:grc|success\s*factors))/i,
        synonyms: ['SAP ERP', 'SAP NetWeaver'],
      },
      {
        domains: ['cybersecurity', 'hr_recruitment', 'it_software'],
        name: 'SuccessFactors',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\bsuccess\s*factors\b/i,
        synonyms: ['SAP SuccessFactors'],
      },
      {
        domains: ['cybersecurity', 'hr_recruitment', 'it_software'],
        name: 'Workday',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\bworkday\b/i,
        synonyms: ['Workday HCM', 'Workday HRIS'],
      },
      {
        domains: ['cybersecurity'],
        name: 'Databases',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        skillCategory: 'enterprise_integration',
        pattern: /\bdatabases?\b/i,
        synonyms: ['Database Connectors', 'RDBMS'],
      },
      // AWS Migration Tools (Separate canonical entities)
      {
        domains: ['cloud_devops'],
        name: 'AWS Application Migration Service (MGN)',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\b(aws\s+application\s+migration\s+service|aws\s+mgn|\bmgn\b)\b/i,
        synonyms: ['AWS MGN', 'Application Migration Service'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS Database Migration Service (DMS)',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\b(aws\s+database\s+migration\s+service|aws\s+dms|\bdms\b)\b/i,
        synonyms: ['AWS DMS', 'Database Migration Service'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS DataSync',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(aws\s+datasync|datasync)\b/i,
        synonyms: ['DataSync'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS Snowball',
        weight: 7,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(aws\s+snowball|snowball)\b/i,
        synonyms: ['Snowball'],
      },
      // Migration Strategy Capabilities (Separate canonical entities)
      {
        domains: ['cloud_devops'],
        name: 'Rehost',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\b(rehost|rehosting|lift\s+and\s+shift)\b/i,
        synonyms: ['Lift and Shift', 'Rehosting', 'Lift & Shift'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Replatform',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\b(replatform|replatforming|lift,\s+tinker\s+and\s+shift)\b/i,
        synonyms: ['Lift, Tinker and Shift', 'Replatforming'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Refactor',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\b(refactor|refactoring|re-architect|rearchitect)\b/i,
        synonyms: ['Re-architect', 'Refactoring', 'Cloud Native Redesign'],
      },
      // Compute
      {
        domains: ['cloud_devops'],
        name: 'Amazon EC2',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bec2|elastic\s+compute\s+cloud\b/i,
        synonyms: ['EC2', 'Elastic Compute Cloud'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS Lambda',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\blambda|aws\s+lambda\b/i,
        synonyms: ['Lambda', 'AWS Lambda Function'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Amazon ECS',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(ecs|elastic\s+container\s+service)\b/i,
        synonyms: ['ECS', 'AWS ECS', 'Elastic Container Service'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Amazon EKS',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(eks|elastic\s+kubernetes\s+service)\b/i,
        synonyms: ['EKS', 'AWS EKS', 'Elastic Kubernetes Service'],
      },
      // Storage
      {
        domains: ['cloud_devops'],
        name: 'Amazon S3',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bs3|simple\s+storage\s+service\b/i,
        synonyms: ['S3', 'Simple Storage Service'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Amazon EBS',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(ebs|elastic\s+block\s+store)\b/i,
        synonyms: ['EBS', 'AWS EBS', 'Elastic Block Store'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Amazon EFS',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(efs|elastic\s+file\s+system)\b/i,
        synonyms: ['EFS', 'AWS EFS', 'Elastic File System'],
      },
      // Database
      {
        domains: ['cloud_devops'],
        name: 'Amazon RDS',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(rds|relational\s+database\s+service)\b/i,
        synonyms: ['RDS', 'AWS RDS', 'Relational Database Service'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Amazon Aurora',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\baurora\b/i,
        synonyms: ['Aurora', 'AWS Aurora'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Amazon DynamoDB',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(dynamodb|dynamo\s+db)\b/i,
        synonyms: ['DynamoDB', 'AWS DynamoDB'],
      },
      // Networking
      {
        domains: ['cloud_devops'],
        name: 'Amazon VPC',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(vpc|virtual\s+private\s+cloud)\b/i,
        synonyms: ['VPC', 'AWS VPC', 'Virtual Private Cloud'],
      },
      {
        domains: ['cloud_devops'],
        name: 'VPN',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bvpn\b/i,
        synonyms: ['Virtual Private Network', 'IPsec VPN', 'Site-to-Site VPN'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS Direct Connect',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(direct\s+connect|aws\s+direct\s+connect)\b/i,
        synonyms: ['Direct Connect', 'AWS Direct Connect'],
      },
      // Security
      {
        domains: ['cloud_devops'],
        name: 'AWS IAM',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(iam|identity\s+and\s+access\s+management)\b/i,
        synonyms: ['IAM', 'AWS IAM', 'Identity and Access Management'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS KMS',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(kms|key\s+management\s+service)\b/i,
        synonyms: ['KMS', 'AWS KMS', 'Key Management Service'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS Secrets Manager',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(secrets\s+manager|aws\s+secrets\s+manager)\b/i,
        synonyms: ['Secrets Manager', 'AWS Secrets Manager'],
      },
      // Infrastructure as Code
      {
        domains: ['cloud_devops'],
        name: 'Terraform',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bterraform\b/i,
        synonyms: ['IaC Terraform', 'HashiCorp Terraform'],
        alternatives: ['AWS CloudFormation'],
      },
      // CI/CD Deployment Pipelines (Separate tools)
      {
        domains: ['cloud_devops'],
        name: 'GitLab CI',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bgitlab\s+ci\b/i,
        synonyms: ['GitLab CI/CD', 'GitLab-CI'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Jenkins',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bjenkins\b/i,
        synonyms: ['Jenkins CI', 'Jenkins Pipeline'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS CodePipeline',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bcodepipeline\b/i,
        synonyms: ['CodePipeline'],
      },
      // Monitoring & Logging (Separate tools)
      {
        domains: ['cloud_devops'],
        name: 'Amazon CloudWatch',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bcloudwatch\b/i,
        synonyms: ['CloudWatch'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AWS CloudTrail',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bcloudtrail\b/i,
        synonyms: ['CloudTrail'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Prometheus',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bprometheus\b/i,
        synonyms: ['Prometheus Monitoring'],
      },
      // Generative AI Services & Automation
      {
        domains: ['cloud_devops', 'data_ai'],
        name: 'Amazon Bedrock',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bbedrock|amazon\s+bedrock\b/i,
        synonyms: ['Bedrock', 'AWS Bedrock'],
      },
      {
        domains: ['cloud_devops', 'data_ai'],
        name: 'Amazon SageMaker',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bsagemaker|amazon\s+sagemaker\b/i,
        synonyms: ['SageMaker', 'AWS SageMaker'],
      },
      {
        domains: ['cloud_devops', 'data_ai'],
        name: 'OpenAI APIs',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bopenai(\s+apis?)?\b/i,
        synonyms: ['OpenAI API', 'ChatGPT API'],
      },
      {
        domains: ['cloud_devops', 'data_ai'],
        name: 'Large Language Models (LLMs)',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(llm|llms|large\s+language\s+models?)\b/i,
        synonyms: ['LLMs', 'Large Language Models'],
      },
      {
        domains: ['cloud_devops', 'data_ai'],
        name: 'Prompt Engineering',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bprompt\s+engineering\b/i,
        synonyms: ['Prompt Design'],
      },
      {
        domains: ['cloud_devops'],
        name: 'AI-Driven DevOps Automation',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(ai[- ]driven|aiops|automation\s+in\s+devops)\b/i,
        synonyms: ['AIOps', 'Intelligent DevOps Automation'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Kubernetes',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bkubernetes|\bk8s\b/i,
        synonyms: ['K8s', 'Kube', 'Kubernetes Cluster'],
      },
      {
        domains: ['cloud_devops'],
        name: 'Docker',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bdocker|containers\b/i,
        synonyms: ['Containers', 'Containerization'],
      },

      // IT & Software
      {
        domains: ['it_software'],
        name: 'Java',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bjava\b/i,
        synonyms: ['Core Java', 'J2EE', 'Java 8', 'Java 17', 'JVM'],
      },
      {
        domains: ['it_software'],
        name: 'Spring Boot',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bspring\s+boot|spring\s+framework\b/i,
        synonyms: ['Spring Framework', 'Spring Cloud', 'Spring MVC'],
      },
      {
        domains: ['it_software'],
        name: 'React',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\breact(?:\.js)?\b/i,
        synonyms: ['React.js', 'ReactJS'],
      },
      {
        domains: ['it_software'],
        name: 'Node.js',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bnode(?:\.js)?|express(?:\.js)?\b/i,
        synonyms: ['Express', 'NodeJS', 'Express.js'],
      },
      {
        domains: ['it_software', 'data_ai'],
        name: 'Python',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bpython\b/i,
        synonyms: ['Python3', 'Py'],
      },
      {
        domains: ['it_software', 'data_ai'],
        name: 'SQL',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bsql\b|\brdbms\b/i,
        synonyms: ['PostgreSQL', 'MySQL', 'RDBMS'],
      },
      {
        domains: ['it_software'],
        name: 'Microservices',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bmicroservices|distributed\s+systems\b/i,
        synonyms: ['Distributed Systems', 'SOA'],
      },

      // Data & AI
      {
        domains: ['data_ai'],
        name: 'Machine Learning',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        skillCategory: 'primary_mandatory',
        pattern: /\b(machine\s+learning(?:\s*\(ml\))?|\bml\b)\b/i,
        synonyms: ['ML', 'Machine Learning (ML)', 'Predictive Modeling', 'Predictive Analytics'],
      },
      {
        domains: ['data_ai'],
        name: 'Generative AI',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(generative\s+ai|gen\s*ai|genai)\b/i,
        synonyms: ['GenAI', 'Gen AI', 'Generative Artificial Intelligence'],
      },
      {
        domains: ['data_ai'],
        name: 'Deep Learning',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bdeep\s+learning\b/i,
        synonyms: ['DL', 'Deep Neural Networks'],
      },
      {
        domains: ['data_ai'],
        name: 'Neural Networks',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bneural\s+networks?\b/i,
        synonyms: ['Neural Network Architectures', 'ANN'],
      },
      {
        domains: ['data_ai'],
        name: 'Chatbots',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bchatbots?\b/i,
        synonyms: ['Conversational AI', 'Virtual Assistants'],
      },
      {
        domains: ['data_ai'],
        name: 'Image Processing',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bimage\s+processing\b/i,
        synonyms: ['Digital Image Processing', 'Computer Vision'],
      },
      {
        domains: ['data_ai'],
        name: 'Data Preprocessing',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bdata\s+pre[\s-]?processing\b/i,
        synonyms: ['Data Cleaning', 'Data Preparation'],
      },
      {
        domains: ['data_ai'],
        name: 'Feature Engineering',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bfeature\s+engineering\b/i,
        synonyms: ['Feature Extraction', 'Feature Selection'],
      },
      {
        domains: ['data_ai'],
        name: 'Model Evaluation',
        weight: 6,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bmodel\s+evaluation\b/i,
        synonyms: ['Model Validation', 'Model Benchmarking'],
      },
      {
        domains: ['data_ai'],
        name: 'Cloud AI Services',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\bcloud(?:-based)?\s+(?:platforms?\s+and\s+)?ai\s+services\b/i,
        synonyms: ['Cloud AI', 'Cloud Machine Learning Services'],
      },
      {
        domains: ['data_ai'],
        name: 'AI / ML Pipelines',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(?:end-to-end\s+|cloud\s+or\s+on-prem\s+)?(?:application|ml|ai)\s+pipelines?\b/i,
        synonyms: ['ML Pipelines', 'AI Pipelines', 'End-to-End Application Pipelines'],
      },
      {
        domains: ['data_ai'],
        name: 'PyTorch',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bpytorch\b/i,
        synonyms: ['Torch'],
        alternatives: ['TensorFlow'],
      },
      {
        domains: ['data_ai'],
        name: 'Apache Spark',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bspark|pyspark\b/i,
        synonyms: ['PySpark', 'Spark SQL'],
      },
      {
        domains: ['data_ai'],
        name: 'Snowflake',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bsnowflake\b/i,
        synonyms: ['Snowflake Data Cloud'],
        alternatives: ['Databricks', 'BigQuery'],
      },

      // Cybersecurity
      {
        domains: ['cybersecurity'],
        name: 'SIEM & SOC Operations',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bsiem|soc|splunk|sentinel\b/i,
        synonyms: ['SOC Analysis', 'Splunk', 'Security Operations'],
      },
      {
        domains: ['cybersecurity'],
        name: 'Vulnerability Assessment & Pen Testing',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bvulnerability|penetration\s+testing|pen\s+test|nessus\b/i,
        synonyms: ['VAPT', 'Pen Testing', 'Vulnerability Management'],
      },

      // HR & Recruitment
      {
        domains: ['hr_recruitment'],
        name: 'Technical Sourcing & Recruitment',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bsourcing|recruiting|talent\s+acquisition|ats\b/i,
        synonyms: ['Talent Sourcing', 'Candidate Screening', 'Full Lifecycle Recruiting'],
      },
      {
        domains: ['hr_recruitment'],
        name: 'HR Operations & Onboarding',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bonboarding|employee\s+relations|hr\s+operations|workday\b/i,
        synonyms: ['Employee Onboarding', 'People Operations'],
      },

      // Sales & Marketing
      {
        domains: ['sales_marketing'],
        name: 'Lead Generation & Outbound Sales',
        weight: 10,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\blead\s+generation|outbound\s+sales|prospecting|cold\s+outreach\b/i,
        synonyms: ['Outbound Prospecting', 'B2B Sales', 'Pipeline Generation'],
      },
      {
        domains: ['sales_marketing'],
        name: 'Sales Presentations & Pitching',
        weight: 9,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(sales\s+presentations?|product\s+demos?|pitching|persuasive\s+sales)\b/i,
        synonyms: ['Sales Pitching', 'Client Presentations', 'Product Demonstrations'],
      },
      {
        domains: ['sales_marketing'],
        name: 'Deal Closing & Negotiation',
        weight: 9,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(close\s+deals?|deal\s+closing|closing\s+deals?|negotiation)\b/i,
        synonyms: ['Deal Closure', 'Sales Negotiation', 'Contract Closing'],
      },
      {
        domains: ['sales_marketing'],
        name: 'Customer Relationship Management',
        weight: 9,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(customer\s+relationships?|client\s+relationships?|account\s+management)\b/i,
        synonyms: ['Client Relationship Management', 'Account Management', 'Customer Engagement'],
      },
      {
        domains: ['sales_marketing'],
        name: 'Sales Target & Conversion',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(sales\s+targets?|revenue\s+targets?|lead\s+conversion|sales\s+process)\b/i,
        synonyms: ['Target Achievement', 'Lead Conversion', 'Sales Execution'],
      },
      {
        domains: ['sales_marketing'],
        name: 'Salesforce CRM',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bsalesforce|crm|hubspot\b/i,
        synonyms: ['Salesforce', 'CRM Administration'],
      },

      // Finance & Accounting
      {
        domains: ['finance_accounting'],
        name: 'QuickBooks',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bquickbooks\b/i,
        synonyms: ['QuickBooks Online', 'QuickBooks Desktop'],
      },
      {
        domains: ['finance_accounting'],
        name: 'US Payroll Processing',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(us\s+payroll(?:\s+processing)?|payroll\s+processing|end-to-end\s+us\s+payroll)\b/i,
        synonyms: ['US Payroll', 'Payroll Operations', 'Payroll Administration'],
      },
      {
        domains: ['finance_accounting'],
        name: 'W-2 & Payroll Tax Compliance',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(w-?2(?:\s+forms?)?|payroll\s+tax(?:\s+deductions?)?)\b/i,
        synonyms: ['W-2 Forms', 'US Payroll Tax', 'Year-End Payroll'],
      },
      {
        domains: ['finance_accounting'],
        name: '401(k) & Benefits Administration',
        weight: 9,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(401\s*\(\s*k\s*\)|employee\s+benefits(?:\s+administration)?|health\s+insurance\s+plans?)\b/i,
        synonyms: ['401(k)', 'Employee Benefits', 'US Health Insurance Benefits'],
      },
      {
        domains: ['finance_accounting'],
        name: 'Financial Reporting & P&L Analysis',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bfinancial\s+reporting|p&l|balance\s+sheet|general\s+ledger\b/i,
        synonyms: ['P&L Management', 'General Ledger', 'Financial Statements'],
      },
      {
        domains: ['finance_accounting'],
        name: 'Statutory Taxation & Audit',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\btaxation|gst|audit|internal\s+audit|ifrs|gaap\b/i,
        synonyms: ['GST Compliance', 'Tax Audit', 'Statutory Compliance'],
      },

      // Healthcare & Life Sciences
      {
        domains: ['healthcare_lifesciences'],
        name: 'Good Clinical Practice (GCP) & Clinical Trials',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bgcp|clinical\s+trials?|clinical\s+research|fda\b/i,
        synonyms: ['Good Clinical Practice', 'Clinical Protocol Management'],
      },
      {
        domains: ['healthcare_lifesciences'],
        name: 'Patient Care & EHR Management',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bpatient\s+care|ehr|emr|epic|cerner\b/i,
        synonyms: ['Electronic Health Records', 'Clinical Documentation'],
      },

      // Engineering & Manufacturing
      {
        domains: ['engineering_manufacturing'],
        name: 'CAD / SolidWorks Design',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bcad|solidworks|autocad|creo\b/i,
        synonyms: ['SolidWorks', 'AutoCAD', '3D Modeling'],
      },
      {
        domains: ['engineering_manufacturing'],
        name: 'PLC Programming & SCADA',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bplc|scada|automation|hmi\b/i,
        synonyms: ['PLC Automation', 'SCADA Systems'],
      },

      // Operations & Supply Chain
      {
        domains: ['operations_supply_chain'],
        name: 'Logistics & Supply Chain Management',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT,
        pattern: /\bsupply\s+chain|logistics|freight|distribution\b/i,
        synonyms: ['Logistics Coordination', 'Supply Chain Operations'],
      },
      {
        domains: ['operations_supply_chain'],
        name: 'Procurement & Vendor Management',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\bprocurement|vendor\s+management|sourcing|purchase\s+order\b/i,
        synonyms: ['Vendor Negotiations', 'Strategic Sourcing'],
      },

      // General Professional, Customer Support, Reception & Office Administration
      {
        domains: ['general_professional'],
        name: 'Customer Support & Helpdesk',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(customer\s+support|customer\s+service|helpdesk|zendesk|ticketing)\b/i,
        synonyms: ['Help Desk', 'Customer Service', 'Issue Resolution'],
      },
      {
        domains: ['general_professional'],
        name: 'Voice Process',
        weight: 9,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(voice\s+process|inbound\s+calls?|outbound\s+calls?|voice\s+support)\b/i,
        synonyms: ['Voice Support', 'Inbound Voice', 'Telecalling'],
      },
      {
        domains: ['general_professional'],
        name: 'Chat Process',
        weight: 9,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(chat\s+process|live\s+chat|chat\s+support|chat\s*\/\s*voice|voice\s*\/\s*chat)\b/i,
        synonyms: ['Live Chat Support', 'Non-Voice Chat'],
      },
      {
        domains: ['general_professional'],
        name: 'Blended Process',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(blended\s+process)\b/i,
        synonyms: ['Voice & Chat Process', 'Omnichannel Support'],
      },
      {
        domains: ['general_professional'],
        name: 'English Communication',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(english\s+communication|hindi\s*(?:&|and)\s*english|fluent\s+in\s+english|spoken\s+english)\b/i,
        synonyms: ['Fluent English', 'Verbal & Written English'],
      },
      {
        domains: ['general_professional'],
        name: 'Hindi Communication',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(hindi\s*(?:&|and)\s*english|hindi\s+communication|fluent\s+in\s+hindi)\b/i,
        synonyms: ['Fluent Hindi', 'Spoken Hindi'],
      },
      {
        domains: ['general_professional'],
        name: 'Front Desk & Reception Operations',
        weight: 10,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(front\s+desk|reception(?:\s+and\s+waiting\s+area)?|receptionist|front\s+office)\b/i,
        synonyms: ['Front Office', 'Reception Management', 'Receptionist'],
      },
      {
        domains: ['general_professional'],
        name: 'Visitor Management',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(visitor\s+management|visitor\s+pass(?:es)?|visitor\s+entry|greet\s+visitors?|register\s+(?:every\s+)?visitor)\b/i,
        synonyms: ['Visitor Registration', 'Visitor Pass Issuance', 'Guest Handling'],
      },
      {
        domains: ['general_professional'],
        name: 'Call Handling & Routing',
        weight: 9,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(answer\s+and\s+route\s+(?:incoming\s+)?calls?|incoming\s+calls?|call\s+handling|main\s+board\s+line|switchboard|epabx)\b/i,
        synonyms: ['Telephone Etiquette', 'Switchboard Operations', 'Call Routing'],
      },
      {
        domains: ['general_professional'],
        name: 'Email & Correspondence Management',
        weight: 8,
        defaultRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS,
        pattern: /\b(correspondence\s+handling|reception\s+mailbox|routine\s+queries|email\s+correspondence)\b/i,
        synonyms: ['Mailbox Management', 'Written Communication', 'Query Handling'],
      },
      {
        domains: ['general_professional'],
        name: 'Courier & Mailroom Management',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(couriers?|letters\s+and\s+parcels|outgoing\s+courier|mailroom)\b/i,
        synonyms: ['Courier Dispatch', 'Parcel Handling', 'Mail Distribution'],
      },
      {
        domains: ['general_professional'],
        name: 'Appointment Scheduling',
        weight: 8,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(confirm\s+(?:their\s+)?appointments?|appointment\s+scheduling|calendar\s+management)\b/i,
        synonyms: ['Appointment Coordination', 'Schedule Management'],
      },
      {
        domains: ['general_professional'],
        name: 'Access Control & Facility Coordination',
        weight: 7,
        defaultRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        pattern: /\b(security\s+and\s+access[\s-]control|access[\s-]control\s+procedures?|coordinate\s+with\s+security\s+staff)\b/i,
        synonyms: ['Visitor Access Control', 'Facility Security Coordination'],
      },
    ];

    const explicitCurrentProject = this.hasExplicitCurrentProjectConstraint(text);
    const mustHaveHeaderMatch = text.match(/must\s+have\s+skills?\s*:\s*([^\n\r]+)/i);
    const mustHaveHeader = mustHaveHeaderMatch ? mustHaveHeaderMatch[1] : '';
    const seenCompact = new Set<string>();
    const addSkillIfUnique = (item: ExtractedSkillItem) => {
      const compact = item.skillName.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (compact.length < 2 || seenCompact.has(compact)) return;
      seenCompact.add(compact);
      skills.push(item);
    };

    // LAYER 1: Explicit Skill Header & Bullet List Extraction (Works universally for ANY domain & unseen skills)
    const explicitDeclared = this.extractExplicitDeclaredSkills(text, explicitCurrentProject);
    for (const dec of explicitDeclared) {
      addSkillIfUnique(dec);
    }

    // LAYER 2A: Curated Precision Skill Catalog (preserves strict service separation & domain categories)
    const compactSkill = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const explicitlyNamed = new Set(explicitDeclared.flatMap(skill => [
      compactSkill(skill.skillName),
      compactSkill(skill.normalizedSkillName || skill.skillName),
    ]));
    for (const item of skillCatalog) {
      if (item.domains.includes(domain) && item.pattern.test(text)) {
        // An umbrella matched solely by explicitly declared tools/competencies adds no
        // independent evidence. Keep the explicit skill and its priority rather than
        // fabricating a second gate (e.g. AutoCAD -> CAD / SolidWorks Design).
        const triggers = Array.from(text.matchAll(new RegExp(item.pattern.source,
          item.pattern.flags.includes('g') ? item.pattern.flags : item.pattern.flags + 'g')),
          match => compactSkill(match[0])).filter(Boolean);
        if (!seenCompact.has(compactSkill(item.name)) && triggers.length &&
            triggers.every(trigger => explicitlyNamed.has(trigger))) continue;
        // Determine whether skill is mentioned in requirements (mandatory) or preferred
        let assignedRule = item.defaultRule;
        let matchedSection = 'requirements';

        if (mustHaveHeader && item.pattern.test(mustHaveHeader)) {
          assignedRule = MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
          matchedSection = 'requirements';
        } else if (sections.preferred && item.pattern.test(sections.preferred)) {
          assignedRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
          matchedSection = 'preferred';
        } else if (mustHaveHeader) {
          // If explicit "Must have skills :" exists, keep other catalog terms optional unless explicitly mandatory
          assignedRule = item.skillCategory === 'primary_mandatory' ? item.defaultRule : MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
          matchedSection = 'requirements';
        } else if (sections.requirements && item.pattern.test(sections.requirements)) {
          assignedRule = item.defaultRule;
          matchedSection = 'requirements';
        }

        // PROJECT EXPERIENCE CONSTRAINT SAFEGUARD:
        // Do not silently impose MANDATORY_CURRENT_PROJECT unless JD explicitly requires current-project-only experience.
        if (explicitCurrentProject && assignedRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS && matchedSection === 'requirements') {
          assignedRule = MATCH_RULES.MANDATORY_CURRENT_PROJECT;
        } else if (assignedRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT && !explicitCurrentProject) {
          assignedRule = MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
        }

        // Extract raw snippet where skill appeared
        const match = text.match(item.pattern);
        const rawSnippet = match ? match[0] : item.name;

        // Deduplicate synonyms case-insensitively and exclude skill name itself
        const seen = new Set<string>();
        const cleanSynonyms: string[] = [];
        for (const syn of item.synonyms) {
          const sTrim = syn.trim();
          const sLower = sTrim.toLowerCase();
          if (sTrim.length > 1 && !seen.has(sLower) && sLower !== item.name.toLowerCase()) {
            seen.add(sLower);
            cleanSynonyms.push(sTrim);
          }
        }

        const resolvedCat = item.skillCategory || 'general';
        // If already added by Layer 1, merge synonyms and category
        const compactKey = item.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (seenCompact.has(compactKey)) {
          const existing = skills.find((s) => s.skillName.toLowerCase().replace(/[^a-z0-9]/g, '') === compactKey);
          if (existing) {
            const exLower = new Set(existing.synonyms.map((s) => s.toLowerCase()));
            for (const syn of cleanSynonyms) {
              if (!exLower.has(syn.toLowerCase())) {
                existing.synonyms.push(syn);
                exLower.add(syn.toLowerCase());
              }
            }
            if (!existing.skillCategory || existing.skillCategory === 'general') existing.skillCategory = resolvedCat;
          }
          continue;
        }

        addSkillIfUnique({
          skillName: item.name,
          normalizedSkillName: item.name.toLowerCase(),
          matchRule: assignedRule,
          minYearsExperience: null,
          weight: item.weight,
          synonyms: cleanSynonyms,
          acceptableAlternatives: item.alternatives || [],
          rawSnippet,
          section: matchedSection,
          skillCategory: resolvedCat,
        });
      }
    }

    // LAYER 2B: Universal Scan of Full CANONICAL_SKILL_CATALOG across all 11 recruitment domains
    const catalogMatches = this.scanCanonicalCatalogUniversal(text, domain, sections, mustHaveHeader, explicitCurrentProject);
    for (const cm of catalogMatches) {
      addSkillIfUnique(cm);
    }

    // LAYER 3: Universal Grammatical Inline Enumeration & Clause Extractor (for unseen/emerging skills in ANY domain)
    const inlinePhrases = this.extractInlineSkillPhrases(text, sections, domain, seenCompact);
    for (const ip of inlinePhrases) {
      addSkillIfUnique(ip);
    }

    // No fabricated skill or mandatory rule when the source supplied no usable competency.
    // The existing review gate handles empty or unconfirmed extraction explicitly.
    return skills;
  }

  // --------------------------------------------------------------------------
  // LAYER 1 HELPER: Explicit Skill Header & Bullet Parser
  // --------------------------------------------------------------------------
  private static extractExplicitDeclaredSkills(
    text: string,
    explicitCurrentProject: boolean
  ): ExtractedSkillItem[] {
    const results: ExtractedSkillItem[] = [];
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const defaultMandatory = explicitCurrentProject
      ? MATCH_RULES.MANDATORY_CURRENT_PROJECT
      : MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;

    let currentHeaderMode: 'mandatory' | 'optional' | null = null;

    const pushToken = (rawToken: string, isMandatory: boolean) => {
      let cleaned = rawToken
        .replace(/^[\-\*\u2022\d\.\)\s]+/, '')
        .replace(/\(.*?\)/g, (m) => (m.length <= 10 ? '' : m))
        .replace(/\s+/g, ' ')
        .trim();

      // Strip trailing punctuation
      cleaned = cleaned.replace(/[.,;:\-]+$/, '').trim();
      if (!cleaned || cleaned.length < 2 || cleaned.length > 48) return;
      if (/^(na|n\/a|none|nil|any|etc)$/i.test(cleaned)) return;
      // Reject full prose sentences (> 5 words unless canonical match)
      const wordCount = cleaned.split(/\s+/).length;
      const baseWithoutQual = cleaned.replace(/\s+(?:database|databases|framework|frameworks|language|languages|tool|tools|platform|service|services)$/i, '').trim();
      const canon =
        SkillKnowledgeService.resolveCanonicalSkill(cleaned) ||
        (baseWithoutQual.length >= 2 ? SkillKnowledgeService.resolveCanonicalSkill(baseWithoutQual) : null);
      if (!canon && wordCount > 5) return;
      if (!canon && !this.isValidUnseenSkillPhrase(cleaned)) return;

      const finalName = canon ? canon.canonicalName : cleaned;
      results.push({
        skillName: finalName,
        normalizedSkillName: finalName.toLowerCase(),
        matchRule: isMandatory ? defaultMandatory : MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        minYearsExperience: null,
        weight: isMandatory ? 10 : 7,
        synonyms: canon ? canon.exactSynonyms : [],
        rawSnippet: rawToken.trim(),
        section: isMandatory ? 'requirements' : 'preferred',
        skillCategory: isMandatory ? 'primary_mandatory' : 'general',
      });
    };

    const splitAndPush = (segment: string, isMandatory: boolean) => {
      if (!segment || /^(na|n\/a|none|nil)$/i.test(segment.trim())) return;
      // Extract parenthetical alternate items if e.g. "Python (Core Python, Python 3)" or "SQL database (PostgreSQL/MySQL)"
      const parenParts: string[] = [];
      const stripped = segment.replace(/\(([^)]+)\)/g, (_m, inner) => {
        if (inner && inner.length > 3 && !/^(ml|ai|dl|hr|qa|ca|it|eic|iga|iam|ars|sod|sql)$/i.test(inner.trim())) {
          parenParts.push(inner);
          return '';
        }
        return '';
      });

      const parts = stripped
        .split(/\s*(?:,|\bor\b|\band\b|\|)\s*/i)
        .map((p) => p.trim())
        .filter(Boolean);

      for (const p of parts) {
        if (p.includes('/') && !/\b(ci\/cd|ai\s*\/\s*ml|b2b\/b2c)\b/i.test(p)) {
          const sub = p.split(/\s*\/\s*/).map((x) => x.trim()).filter(Boolean);
          sub.forEach((s) => pushToken(s, isMandatory));
        } else {
          pushToken(p, isMandatory);
        }
      }

      for (const inner of parenParts) {
        const sub = inner.split(/\s*(?:,|\/|\bor\b|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean);
        sub.forEach((s) => pushToken(s, isMandatory));
      }
    };

    for (const line of lines) {
      const mandHeader = line.match(/^(?:must\s+have\s+skills?|mandatory\s+skills?|required\s+skills?|core\s+skills?)(?:\s*\((?:current\s+projects?\s+only|current\s+(?:or|and\/or)\s+previous(?:\s+projects?)?)\))?\s*:\s*(.*)$/i);
      if (mandHeader) {
        currentHeaderMode = 'mandatory';
        if (mandHeader[1]) splitAndPush(mandHeader[1], true);
        continue;
      }

      const optHeader = line.match(/^(?:good\s+to\s+have\s+skills?|preferred\s+skills?|nice\s+to\s+have(?:\s+skills?)?|desired\s+skills?)\s*:\s*(.*)$/i);
      if (optHeader) {
        currentHeaderMode = 'optional';
        if (optHeader[1]) splitAndPush(optHeader[1], false);
        continue;
      }

      const neutralHeader = line.match(/^(?:key\s+skills?|technical\s+skills?|skills?|tools?\s*&?\s*technologies?)\s*:\s*(.*)$/i);
      if (neutralHeader) {
        currentHeaderMode = 'optional';
        if (neutralHeader[1]) splitAndPush(neutralHeader[1], false);
        continue;
      }

      // Stop bullet list capture if hitting another document section
      if (/^(?:summary|roles\s*&\s*responsibilities|responsibilities|educational\s+qualification|qualification|minimum\s+\d+|additional\s+information|about|benefits|project\s+role)/i.test(line)) {
        currentHeaderMode = null;
        continue;
      }

      if (currentHeaderMode && /^[\-\*\u2022]/.test(line) && line.length <= 65) {
        splitAndPush(line, currentHeaderMode === 'mandatory');
      } else if (currentHeaderMode && !/^[\-\*\u2022]/.test(line) && line.length > 55) {
        currentHeaderMode = null;
      }
    }

    return results;
  }

  // --------------------------------------------------------------------------
  // LAYER 2B HELPER: Universal Full CANONICAL_SKILL_CATALOG Scanner
  // --------------------------------------------------------------------------
  private static scanCanonicalCatalogUniversal(
    text: string,
    domain: UniversalDomain,
    sections: JDSectionSegmentation,
    mustHaveHeader: string,
    explicitCurrentProject: boolean
  ): ExtractedSkillItem[] {
    const UNIVERSAL_CROSS_DOMAIN_IDS = new Set([
      'sql', 'python', 'java', 'javascript', 'typescript', 'rest-api', 'soap', 'json', 'xml',
      'web-services', 'docker', 'kubernetes', 'ci-cd', 'git', 'sap', 'sap-grc', 'servicenow',
      'workday', 'successfactors', 'active-directory', 'databases', 'scim',
    ]);
    const STOP_TWO_CHAR = new Set([
      'IT', 'IS', 'IN', 'ON', 'OR', 'TO', 'OF', 'BY', 'AT', 'AS', 'IF', 'DO', 'GO', 'SO', 'NO', 'UP', 'US', 'WE', 'HE', 'ME', 'MY', 'NA', 'AD',
    ]);
    const escapeRx = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    const matchesTerm = (term: string, scope: string): string | null => {
      const clean = term.trim();
      if (clean.length <= 1) return null;
      if (clean.length === 2) {
        const up = clean.toUpperCase();
        if (STOP_TWO_CHAR.has(up)) return null;
        const m = scope.match(new RegExp(`\\b${escapeRx(up)}\\b`));
        return m ? m[0] : null;
      }
      if (clean.toLowerCase() === 'sap') {
        const m = scope.match(/\bsap\b(?!\s*(?:grc|fico|success\s*factors))/i);
        return m ? m[0] : null;
      }
      const m = scope.match(new RegExp(`(?:^|[^a-z0-9])${escapeRx(clean)}(?=$|[^a-z0-9])`, 'i'));
      return m ? m[0].trim() : null;
    };

    const matchesCanon = (canon: ICanonicalSkillDefinition, scope: string): string | null => {
      const candidates = [
        canon.canonicalName,
        ...(canon.exactSynonyms || []),
        ...(canon.spacingVariants || []),
        ...(canon.abbreviationVariants || []),
      ];
      for (const cand of candidates) {
        const hit = matchesTerm(cand, scope);
        if (hit) return hit;
      }
      return null;
    };

    const TECH_DOMAINS = new Set(['it_software', 'cloud_devops', 'data_ai', 'cybersecurity']);
    const found: ExtractedSkillItem[] = [];
    for (const canon of UNIVERSAL_CANONICAL_CATALOG) {
      const canonDomain = canon.domain as string;
      const crossTechAllowed =
        TECH_DOMAINS.has(domain) &&
        TECH_DOMAINS.has(canonDomain) &&
        canon.canonicalName.length >= 4 &&
        !canon.parentTechnology &&
        canon.id !== 'amazon-web-services';
      const domainMatches =
        canonDomain === domain ||
        (canonDomain === 'operations_supplychain' && domain === 'operations_supply_chain') ||
        UNIVERSAL_CROSS_DOMAIN_IDS.has(canon.id) ||
        crossTechAllowed;

      if (!domainMatches) continue;

      const hit = matchesCanon(canon, text);
      if (!hit) continue;

      let rule: MatchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
      let section = 'requirements';

      if (mustHaveHeader && matchesCanon(canon, mustHaveHeader)) {
        rule = explicitCurrentProject
          ? MATCH_RULES.MANDATORY_CURRENT_PROJECT
          : MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
        section = 'requirements';
      } else if (sections.preferred && matchesCanon(canon, sections.preferred)) {
        rule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        section = 'preferred';
      }

      found.push({
        skillName: canon.canonicalName,
        normalizedSkillName: canon.canonicalName.toLowerCase(),
        matchRule: rule,
        minYearsExperience: null,
        weight: rule.startsWith('mandatory') ? 10 : 7,
        synonyms: canon.exactSynonyms || [],
        acceptableAlternatives: [],
        rawSnippet: hit,
        section,
        skillCategory: 'general',
      });
    }

    return found;
  }

  // --------------------------------------------------------------------------
  // LAYER 3 HELPER: Universal Grammatical Inline Enumeration Extractor
  // --------------------------------------------------------------------------
  /**
   * Context-aware classifier distinguishing genuine skills/tools/methodologies/certifications
   * from non-skill JD clauses (work environment, industry context, desirability clauses,
   * operational meeting/report artifacts, and incomplete prepositional fragments).
   */
  public static classifyExtractedPhrase(
    phrase: string
  ):
    | 'skill_or_tool'
    | 'work_environment'
    | 'industry_context'
    | 'desirability_or_comparison'
    | 'operational_artifact'
    | 'incomplete_fragment' {
    const raw = (phrase || '').trim();
    const lower = raw.toLowerCase();
    if (lower.length < 2 || lower.length > 42) return 'incomplete_fragment';

    // Known canonical skills always pass immediately
    if (SkillKnowledgeService.resolveCanonicalSkill(raw)) {
      return 'skill_or_tool';
    }

    // Experience duration / numeric threshold fragments (e.g. "Least 3+ Years", "3+ years experience")
    if (/\b(?:\d+\+?\s*(?:years?|yrs?|months?|mos?)|at\s+least|minimum\s+\d+|up\s+to\s+\d+)\b/i.test(lower) || /^(?:least|minimum|min|max)\b/i.test(lower)) {
      return 'incomplete_fragment';
    }

    // Generic verb-led action clauses & section-heading noise (e.g. "Address Issues", "Sharing Across Teams", "Sharing and Qualifications")
    // Preserves legitimate functional competencies like "Incident Management", "Customer Complaint Resolution", "Root Cause Analysis", "Document Management".
    if (
      /^(?:address|resolve|handle|share|sharing|drive|deliver|coordinate|perform|execute|escalate|track)\s+(?:issues?|problems?|teams?|across|stakeholders?|clients?|customers?|tasks?|work|goals?|qualifications?|updates?)\b/i.test(lower) ||
      /\b(?:across\s+teams?|and\s+qualifications?|qualifications?|address\s+issues?)\b/i.test(lower)
    ) {
      return 'incomplete_fragment';
    }

    // Incomplete prepositional / verb / copula fragments (e.g. "in a startup", "with retail", "projects is desirable")
    if (/^(?:the|a|an|in|with|of|on|for|to|at|by|from|as|into|through|across|around|and|or)\b/i.test(lower)) {
      return 'incomplete_fragment';
    }
    if (/\b(?:is|are|was|were|be|been|being|has|have|had|will|would|should|must|can|could|may|might)\b/i.test(lower)) {
      return 'incomplete_fragment';
    }

    // Desirability or comparison clauses (e.g. "similar role", "similar platforms", "preferred", "is desirable")
    if (
      /\b(?:similar\s+(?:role|roles|platform|platforms|tools?|systems?|domain|industry|environment|background)|desirable|preferred|advantageous|bonus|plus|nice\s+to\s+have|proven\s+track\s+record|equivalent\s+experience)\b/i.test(
        lower
      )
    ) {
      return 'desirability_or_comparison';
    }

    // Work environment / company stage preferences (e.g. "high-growth environment", "startup")
    if (
      /\b(?:startup|start-up|high-growth|high\s+growth|fast-paced|fast\s+paced|work\s+environment|dynamic\s+environment|growth\s+environment|remote\s+environment|hybrid\s+environment|corporate\s+environment)\b/i.test(
        lower
      )
    ) {
      return 'work_environment';
    }

    // Industry / client context phrases (e.g. "external clients", "retail", "b2b clients")
    if (
      /^(?:external\s+clients?|internal\s+clients?|retail|e-commerce\s+clients?|enterprise\s+clients?|global\s+clients?)$/i.test(
        lower
      )
    ) {
      return 'industry_context';
    }

    // Generic operational/meeting artifacts (e.g. "meeting notes", "closure reports", "dependencies", "escalations")
    if (
      /^(?:meeting\s+notes?|minutes\s+of\s+meeting|closure\s+reports?|status\s+reports?|weekly\s+reports?|dependencies|escalations|action\s+items?|follow[\s-]ups?|status\s+updates?|daily\s+standups?)$/i.test(
        lower
      )
    ) {
      return 'operational_artifact';
    }

    return 'skill_or_tool';
  }

  private static isValidUnseenSkillPhrase(phrase: string): boolean {
    const lower = phrase.toLowerCase().trim();
    if (lower.length < 2 || lower.length > 38) return false;
    const words = lower.split(/\s+/);
    if (words.length > 4) return false;

    const bannedExact = new Set([
      'experience', 'knowledge', 'skills', 'skill', 'ability', 'proficiency', 'expertise', 'familiarity',
      'understanding', 'exposure', 'background', 'tools', 'technologies', 'services', 'platforms', 'frameworks',
      'solutions', 'applications', 'systems', 'projects', 'teams', 'team', 'clients', 'client', 'stakeholders',
      'requirements', 'best practices', 'business needs', 'high quality', 'various', 'common', 'other',
      'concepts', 'techniques', 'methods', 'processes', 'activities', 'modules', 'packages', 'issues',
      'performance', 'scalability', 'reliability', 'security', 'compliance', 'documentation', 'sop',
      'junior team members', 'cross-functional teams', 'team discussions', 'work related problems',
      'technical solutions', 'technical designs', 'other target applications', 'target applications',
      'new requirements', 'scalable solutions', 'business requirements', 'performance goals',
      'cloud platforms', 'programming languages', 'role', 'summary', 'na', 'none', 'etc',
      'coverage', 'premiums', 'deductions', 'benefits',
    ]);
    if (bannedExact.has(lower)) return false;
    if (/^\d+$/.test(lower)) return false;

    const bannedSubstrings = [
      'should ', 'must ', 'will ', 'can ', 'able to', 'expected to', 'responsible for', 'work with',
      'such as', 'including', 'limited to', 'ensure ', 'maintain ', 'collaborat', 'interact',
      'assist ', 'provide ', 'support ', 'translate ', 'understand', 'demonstrate', 'passion',
      'communication', 'interpersonal', 'problem solving', 'self-starter', 'fast-paced',
    ];
    if (bannedSubstrings.some((b) => lower.includes(b))) return false;

    // Must start and end with alphanumeric / tech chars
    if (!/^[a-z0-9]/.test(lower) || !/[a-z0-9\+#]$/.test(lower)) return false;

    // Universal context-aware classification check
    return this.classifyExtractedPhrase(phrase) === 'skill_or_tool';
  }

  private static extractInlineSkillPhrases(
    text: string,
    sections: JDSectionSegmentation,
    _domain: UniversalDomain,
    existingCompact: Set<string>
  ): ExtractedSkillItem[] {
    // Strictly exclude promotional/benefits ('other') section from competency extraction
    const hasStructuredSections = Boolean((sections.requirements || '').trim() || (sections.preferred || '').trim());
    const scope = hasStructuredSections
      ? `${sections.requirements || ''}\n${sections.preferred || ''}\n${sections.summary || ''}\n${sections.responsibilities || ''}`
      : `${sections.summary || ''}\n${sections.responsibilities || ''}\n${text}`;
    const cueRegex = /(?:proficiency|expertise|experience|hands[\s-]on(?:\s+experience)?|knowledge|understanding|competenc(?:e|ies)|familiarity|exposure|skilled|proficient|well[\s-]versed|using|integrating\s+with|including(?:\s+but\s+not\s+limited\s+to)?|such\s+as|e\.g\.,?)\s*(?:in|with|of|on)?\s+([^\n;()]+)/gi;

    const stripPrefixes = /^(?:strong|good|solid|deep|extensive|sound|practical|working|basic|intermediate|advanced|various|common|modern|scalable|enterprise|related|multiple|other|different|added)\s+/i;
    const qualifierLikePrefix = /^(?:(?:open[\s-]*source|modern|enterprise|various|core|popular|standard)\s+)*(?:frameworks?|tools?|processes|technologies|platforms?|languages?|concepts?|skills?|systems?)\s+(?:such\s+as|like|including)\s+/i;
    const standaloneGerundStop = /^(?:building|managing|using|sharing|delivering|meeting|developing|seeking|taking|working|adding|creating|integrating|handling|utilizing|maintaining|supporting|ensuring|collaborating)$/i;
    const found: ExtractedSkillItem[] = [];
    const localSeen = new Set<string>(existingCompact);

    let m: RegExpExecArray | null;
    while ((m = cueRegex.exec(scope)) !== null) {
      // Stop clause at sentence boundary ". " (preserves dots inside Next.js, Node.js, ASP.NET)
      const clause = (m[1] || '').split(/\.\s+|\.(?:$|\n)/)[0];
      if (!clause || clause.length > 180) continue;

      const rawParts = clause.split(/\s*(?:,|\band\b|\bor\b|&)\s*/i);
      for (let part of rawParts) {
        part = part.trim();
        // Split slash-separated items unless known compound (CI/CD, AI/ML)
        const subParts = part.includes('/') && !/\b(ci\/cd|ai\s*\/\s*ml|b2b\/b2c)\b/i.test(part)
          ? part.split(/\s*\/\s*/)
          : [part];

        for (let token of subParts) {
          let prevToken = '';
          while (token !== prevToken) {
            prevToken = token;
            token = token.replace(/^(?:the|a|an|in|with|of|on|for|to|at|by|from|working\s+in|working\s+with)\s+/i, '').trim();
            token = token.replace(qualifierLikePrefix, '').trim();
          }
          token = token.replace(stripPrefixes, '').replace(stripPrefixes, '').trim();
          token = token.replace(/^(?:methods?|tools?|models?|techniques?|solutions?|architectures?|frameworks?|concepts?)\b/i, '').trim();
          token = token.replace(/\s+(?:methods?|tools?|concepts?|solutions?|projects?|activities|frameworks?)$/i, '').trim();
          token = token.replace(/[.,;:\-]+$/, '').trim();

          if (standaloneGerundStop.test(token)) continue;
          if (!this.isValidUnseenSkillPhrase(token)) continue;

          const canon = SkillKnowledgeService.resolveCanonicalSkill(token);
          const finalName = canon
            ? canon.canonicalName
            : token.replace(/(?:^|[\s\-\/])[a-z]/g, (ch) => ch.toUpperCase());

          const compact = finalName.toLowerCase().replace(/[^a-z0-9]/g, '');
          if (compact.length < 2 || localSeen.has(compact)) continue;

          // Avoid partial noise duplicates like "Machine Learning Algorithms" when "Machine Learning" is already present
          let coveredByExisting = false;
          for (const ex of localSeen) {
            if (ex.length >= 6 && compact.includes(ex) && compact.length > ex.length + 4) {
              coveredByExisting = true;
              break;
            }
          }
          if (coveredByExisting) continue;

          localSeen.add(compact);
          found.push({
            skillName: finalName,
            normalizedSkillName: finalName.toLowerCase(),
            matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
            minYearsExperience: null,
            weight: 6,
            synonyms: canon ? canon.exactSynonyms : [],
            rawSnippet: token,
            section: 'requirements',
            skillCategory: 'general',
          });
        }
      }
    }

    return found;
  }

  private static hasExplicitCurrentProjectConstraint(text: string): boolean {
    return /\b(in\s+(?:their|the|your)?\s*current\s+projects?|currently\s+working\s+(?:on|with|in)|present\s+projects?\s+only|current\s+projects?\s+only|current\s+engagement\s+only|most\s+recent\s+projects?\s+only)\b/i.test(
      text
    );
  }

  private static extractKeyResponsibilities(
    sections: JDSectionSegmentation,
    jdText: string,
    domain: UniversalDomain
  ): string[] {
    if (sections.responsibilities && sections.responsibilities.length > 30) {
      const lines = sections.responsibilities
        .split('\n')
        .map((l) => l.replace(/^[-•*0-9.]+\s*/, '').trim())
        .filter((l) => l.length >= 15 && l.length <= 250);
      if (lines.length > 0) {
        return lines.slice(0, 5);
      }
    }

    const domainMeta = UNIVERSAL_DOMAIN_TAXONOMY[domain];
    return [
      `Execute core professional responsibilities within ${domainMeta.displayName}.`,
      `Collaborate with cross-functional stakeholders to deliver measurable operational outcomes.`,
      `Maintain quality standards, documentation, and compliance protocols.`,
    ];
  }

  // ==========================================================================
  // UNIVERSAL SKILL DECOMPOSITION & ALTERNATIVE SAFEGUARDS
  // ==========================================================================

  public static decomposeCombinedSkills(skills: ExtractedSkillItem[]): ExtractedSkillItem[] {
    const decomposed: ExtractedSkillItem[] = [];
    const seenNames = new Set<string>();

    for (const sk of skills) {
      const lower = sk.skillName.toLowerCase().trim();

      // Safeguard: AWS Cloud Architecture must NOT have multi-cloud alternatives (Azure, GCP) automatically approved
      if (lower.includes('aws cloud architecture') || (lower.includes('aws') && lower.includes('architect'))) {
        sk.acceptableAlternatives = (sk.acceptableAlternatives || []).filter(
          (a) => !/\b(azure|microsoft\s*azure|gcp|google\s*cloud|google\s*cloud\s*platform)\b/i.test(a)
        );
      }

      // Pattern 1: Amazon ECS / EKS or ECS / EKS
      if (/\b(ecs\s*[\/\&]\s*eks|amazon\s+ecs\s*[\/\&]\s*eks)\b/i.test(lower)) {
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon ECS',
          normalizedSkillName: 'amazon ecs',
          synonyms: ['ECS', 'AWS ECS', 'Elastic Container Service'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon EKS',
          normalizedSkillName: 'amazon eks',
          synonyms: ['EKS', 'AWS EKS', 'Elastic Kubernetes Service'],
        });
        continue;
      }

      // Pattern 2: Amazon RDS / Aurora / DynamoDB or RDS / Aurora / DynamoDB
      if (
        (/\brds\b/i.test(lower) && /\baurora\b/i.test(lower)) ||
        (/\brds\b/i.test(lower) && /\bdynamodb\b/i.test(lower)) ||
        /\brds\s*[\/\&]\s*aurora\s*[\/\&]\s*dynamodb\b/i.test(lower)
      ) {
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon RDS',
          normalizedSkillName: 'amazon rds',
          synonyms: ['RDS', 'AWS RDS', 'Relational Database Service'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon Aurora',
          normalizedSkillName: 'amazon aurora',
          synonyms: ['Aurora', 'AWS Aurora'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon DynamoDB',
          normalizedSkillName: 'amazon dynamodb',
          synonyms: ['DynamoDB', 'AWS DynamoDB'],
        });
        continue;
      }

      // Pattern 3: Amazon EBS / EFS or EBS / EFS
      if (/\b(ebs\s*[\/\&]\s*efs|amazon\s+ebs\s*[\/\&]\s*efs)\b/i.test(lower)) {
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon EBS',
          normalizedSkillName: 'amazon ebs',
          synonyms: ['EBS', 'AWS EBS', 'Elastic Block Store'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon EFS',
          normalizedSkillName: 'amazon efs',
          synonyms: ['EFS', 'AWS EFS', 'Elastic File System'],
        });
        continue;
      }

      // Pattern 4: AWS Networking (VPC, VPN, Direct Connect)
      if (/\b(vpc|networking).*vpn.*direct\s*connect/i.test(lower) || (/\bvpc\b/i.test(lower) && /\bdirect\s*connect\b/i.test(lower))) {
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Amazon VPC',
          normalizedSkillName: 'amazon vpc',
          synonyms: ['VPC', 'AWS VPC', 'Virtual Private Cloud'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'VPN',
          normalizedSkillName: 'vpn',
          synonyms: ['Virtual Private Network', 'IPsec VPN', 'Site-to-Site VPN'],
          weight: Math.min(sk.weight, 7),
          matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS,
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'AWS Direct Connect',
          normalizedSkillName: 'aws direct connect',
          synonyms: ['Direct Connect', 'AWS Direct Connect'],
        });
        continue;
      }

      // Pattern 5: AWS Security (IAM, KMS, Secrets Manager)
      if (/\b(security|iam).*kms.*secrets\s*manager/i.test(lower) || (/\biam\b/i.test(lower) && /\bkms\b/i.test(lower))) {
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'AWS IAM',
          normalizedSkillName: 'aws iam',
          synonyms: ['IAM', 'AWS IAM', 'Identity and Access Management'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'AWS KMS',
          normalizedSkillName: 'aws kms',
          synonyms: ['KMS', 'AWS KMS', 'Key Management Service'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'AWS Secrets Manager',
          normalizedSkillName: 'aws secrets manager',
          synonyms: ['Secrets Manager', 'AWS Secrets Manager'],
        });
        continue;
      }

      // Pattern 6: Cloud Migration Strategy (Rehost, Replatform, Refactor)
      if (/\b(rehost|migration\s*strateg).*replatform.*refactor/i.test(lower) || (/\brehost\b/i.test(lower) && /\breplatform\b/i.test(lower))) {
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Rehost',
          normalizedSkillName: 'rehost',
          synonyms: ['Lift and Shift', 'Rehosting', 'Lift & Shift'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Replatform',
          normalizedSkillName: 'replatform',
          synonyms: ['Lift, Tinker and Shift', 'Replatforming'],
        });
        this.pushDecomposedSkill(decomposed, seenNames, {
          ...sk,
          skillName: 'Refactor',
          normalizedSkillName: 'refactor',
          synonyms: ['Re-architect', 'Refactoring', 'Cloud Native Redesign'],
        });
        continue;
      }

      // Generic Pattern: Slash separated items (e.g. "Docker / Kubernetes")
      if (sk.skillName.includes(' / ') || sk.skillName.includes('/')) {
        const parts = sk.skillName.split(/\s*\/\s*/).map((p) => p.trim()).filter((p) => p.length >= 2);
        if (parts.length > 1) {
          const resolvedParts = parts.map((part) => SkillKnowledgeService.resolveCanonicalSkill(part));
          if (resolvedParts.every((r) => r !== null)) {
            for (const r of resolvedParts) {
              if (r) {
                this.pushDecomposedSkill(decomposed, seenNames, {
                  ...sk,
                  skillName: r.canonicalName,
                  normalizedSkillName: r.canonicalName.toLowerCase(),
                  synonyms: r.exactSynonyms || [],
                });
              }
            }
            continue;
          }
        }
      }

      // No combined pattern matched, keep as is
      this.pushDecomposedSkill(decomposed, seenNames, sk);
    }

    return decomposed;
  }

  private static pushDecomposedSkill(
    list: ExtractedSkillItem[],
    seen: Set<string>,
    sk: ExtractedSkillItem
  ): void {
    const compact = sk.skillName.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!seen.has(compact)) {
      seen.add(compact);
      list.push(sk);
    }
  }

  // ==========================================================================
  // AI NORMALIZATION & ENRICHMENT
  // ==========================================================================

  private static normalizeAndEnrichAIResult(
    aiResult: Partial<ExtractedJDRequirement>,
    rawInputTitle: string,
    cleanJdText: string,
    sections: JDSectionSegmentation,
    primaryDomain: UniversalDomain,
    domainCertaintyScore: number
  ): ExtractedJDRequirement {
    const titleExtraction = this.extractJobTitle(
      aiResult.title || rawInputTitle,
      cleanJdText,
      sections,
      primaryDomain
    );

    // Experience: strictly defensive
    const exp = this.extractExperience(cleanJdText, sections);
    const minExp = exp.minYears !== null
      ? exp.minYears
      : (aiResult.minExperienceYears !== undefined && aiResult.minExperienceYears !== null ? aiResult.minExperienceYears : null);
    // STRICT RULE: If JD text has no explicit range (exp.maxYears === null), NEVER fabricate or accept a max from AI!
    const maxExp = exp.maxYears !== null
      ? (aiResult.maxExperienceYears !== undefined && aiResult.maxExperienceYears !== null ? aiResult.maxExperienceYears : exp.maxYears)
      : null;
    const isUnspecified = minExp === null && maxExp === null;

    // Sanitize skills: ensure synonyms are case-insensitively deduplicated & distinct from skillName
    const explicitCurrentProject = this.hasExplicitCurrentProjectConstraint(cleanJdText);
    const deterministicSkills = this.decomposeCombinedSkills(
      this.extractDomainSkills(cleanJdText, sections, primaryDomain)
    );
    const detByCompact = new Map<string, ExtractedSkillItem>();
    for (const ds of deterministicSkills) {
      detByCompact.set(ds.skillName.toLowerCase().replace(/[^a-z0-9]/g, ''), ds);
    }

    const mustHaveHeaderMatch = cleanJdText.match(/must\s+have\s+skills?\s*:\s*([^\n\r]+)/i);
    const mustHaveHeader = mustHaveHeaderMatch ? mustHaveHeaderMatch[1].toLowerCase() : '';
    const titleLower = (rawInputTitle || titleExtraction.originalTitle || '').toLowerCase().trim();
    const locationLineMatches = cleanJdText.match(/^(?:location|work\s*location|city|place)s?\s*[:\-]\s*([^\n\r]+)/gim) || [];
    const headerLocationsLower = locationLineMatches.join(' ').toLowerCase();
    const preferredSectionLower = (sections.preferred || '').toLowerCase();
    const requirementsSectionLower = (sections.requirements || '').toLowerCase();

    const rawSkills: ExtractedSkillItem[] = [];
    if (Array.isArray(aiResult.extractedSkills)) {
      for (const sk of aiResult.extractedSkills) {
        if (!sk.skillName) continue;
        const rawName = String(sk.skillName).trim();
        const lowerName = rawName.toLowerCase();

        // Universal structural exclusion of non-skills (designations, experience durations, section headers, locations)
        if (rawName.length < 2 || rawName.length > 90) continue;
        if (titleLower && (lowerName === titleLower || lowerName.includes(`${titleLower} with `))) continue;
        if (/^\d+\s*[-–to]+\s*\d+\s*\+?\s*(?:years?|yrs?|months?|mos?)(?:\s+of\s+experience)?$/i.test(rawName)) continue;
        if (/\b\d+\s*[-–]\s*\d+\s*(?:years?|yrs?)\s+(?:of\s+)?experience\b/i.test(rawName)) continue;
        if (/^(?:must\s*have|good\s*to\s*have|preferred|requirements|responsibilities|qualifications|about\s+us|job\s+description|skills)$/i.test(rawName)) continue;
        if (
          headerLocationsLower &&
          rawName.length <= 32 &&
          headerLocationsLower.includes(lowerName) &&
          !requirementsSectionLower.includes(lowerName)
        ) {
          continue;
        }

        const resolvedCanon = SkillKnowledgeService.resolveCanonicalSkill(rawName);
        const canonicalName = resolvedCanon ? resolvedCanon.canonicalName : rawName;

        const knownSyn = SkillKnowledgeService.getSynonyms(canonicalName);
        const seen = new Set<string>();
        const cleanSyn: string[] = [];

        for (const s of [...(sk.synonyms || []), ...knownSyn]) {
          const trimmed = (s || '').trim();
          const lower = trimmed.toLowerCase();
          if (trimmed.length > 1 && !seen.has(lower) && lower !== canonicalName.toLowerCase()) {
            seen.add(lower);
            cleanSyn.push(trimmed);
          }
        }

        const compactKey = canonicalName.toLowerCase().replace(/[^a-z0-9]/g, '');
        const matchedDet = detByCompact.get(compactKey);

        let normalizedRule = sk.matchRule || matchedDet?.matchRule || MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
        if (normalizedRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT && !explicitCurrentProject) {
          normalizedRule = MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
        }
        // Section-boundary enforcement: skills appearing strictly under Good-to-Have / Preferred cannot be promoted to mandatory
        const snippetLower = String(sk.rawSnippet || '').toLowerCase();
        const sectionLower = String(sk.section || '').toLowerCase();
        const isInPreferredSection =
          sectionLower.includes('preferred') ||
          sectionLower.includes('good') ||
          sectionLower.includes('optional') ||
          sectionLower.includes('desirable') ||
          (preferredSectionLower &&
            preferredSectionLower.includes(lowerName) &&
            !requirementsSectionLower.includes(lowerName) &&
            !mustHaveHeader.includes(lowerName)) ||
          /\b(?:good[\s-]+to[\s-]+have|nice[\s-]+to[\s-]+have|preferred|desirable|optional)\b/i.test(snippetLower);
        if (isInPreferredSection && normalizedRule.startsWith('mandatory')) {
          normalizedRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
        }
        // When the JD has an explicit "Must have skills : <X>" header, respect mandatory vs optional separation
        if (mustHaveHeader && matchedDet && !isInPreferredSection) {
          normalizedRule = matchedDet.matchRule;
        }

        rawSkills.push({
          skillName: canonicalName,
          normalizedSkillName: canonicalName.toLowerCase().trim(),
          matchRule: normalizedRule,
          minYearsExperience: sk.minYearsExperience ?? null,
          weight: sk.weight || matchedDet?.weight || (normalizedRule.startsWith('mandatory') ? 8 : 5),
          synonyms: cleanSyn.length > 0 ? cleanSyn : (matchedDet?.synonyms || []),
          acceptableAlternatives: sk.acceptableAlternatives || [],
          rawSnippet: sk.rawSnippet || sk.skillName,
          section: sk.section || (isInPreferredSection ? 'preferred' : 'requirements'),
          skillCategory: sk.skillCategory || matchedDet?.skillCategory || 'technical',
          explicitOrInferred: (sk as any).explicitOrInferred || 'explicit',
          extractedPriority: (sk as any).priorityTier || (sk as any).extractedPriority,
          recommendedPriority: (sk as any).priorityTier || (sk as any).recommendedPriority,
          classificationReason: (sk as any).classificationReason,
          needsConfirmation: Boolean((sk as any).needsConfirmation),
        });
      }
    }

    // Automatically decompose combined skills and apply universal section, experience, and OR-group refinement
    const cleanSkills = this.decomposeCombinedSkills(rawSkills);
    const mergedSkills = cleanSkills.length > 0 ? cleanSkills : deterministicSkills;
    const finalSkills = this.refineExtractedSkillsUniversal(mergedSkills, sections, cleanJdText);

    const detEducation = this.extractEducation(sections, cleanJdText);
    const hasExact15YrEdu = detEducation.some((e) => e.degreeLevel === '15 years full-time education');
    const hasExplicitDegreeInText = /\b(bachelor|master|b\.?tech|m\.?tech|b\.?e\.|ph\.?d|mba)\b/i.test(cleanJdText);
    const education =
      hasExact15YrEdu && !hasExplicitDegreeInText
        ? detEducation
        : Array.isArray(aiResult.educationRequirements) && aiResult.educationRequirements.length > 0
          ? aiResult.educationRequirements
          : detEducation;

    const certifications = Array.isArray(aiResult.certificationRequirements) && aiResult.certificationRequirements.length > 0
      ? aiResult.certificationRequirements
      : this.extractCertifications(sections, cleanJdText, primaryDomain);

    const domainMeta = UNIVERSAL_DOMAIN_TAXONOMY[primaryDomain];
    const salaryExtraction = this.extractSalaryLPA(cleanJdText);
    const minSalaryLPA =
      salaryExtraction.minSalaryLPA !== null
        ? salaryExtraction.minSalaryLPA
        : (aiResult.minSalaryLPA ?? null);
    const maxSalaryLPA =
      salaryExtraction.maxSalaryLPA !== null
        ? salaryExtraction.maxSalaryLPA
        : (aiResult.maxSalaryLPA ?? null);

    const location = aiResult.location || this.extractLocation(cleanJdText);
    const primaryTitleForFilter = rawInputTitle || titleExtraction.originalTitle;
    const filteredAlternates = this.filterContextuallyValidAlternates(
      aiResult.alternateDesignations && aiResult.alternateDesignations.length > 0
        ? aiResult.alternateDesignations
        : titleExtraction.alternateDesignations,
      primaryTitleForFilter,
      cleanJdText
    );

    const resolvedEmploymentType: ExtractedJDRequirement['employmentType'] = this.detectEmploymentType(
      cleanJdText,
      aiResult.employmentType
    );

    const reliability = this.computeSemanticEhri({
      cleanJdText,
      primaryTitle: primaryTitleForFilter,
      skills: finalSkills,
      alternateDesignations: filteredAlternates,
      domainCertaintyScore,
      hasExperienceConflict: Boolean(exp.experienceConflict?.detected),
    });

    return {
      title: titleExtraction.originalTitle,
      originalTitle: titleExtraction.originalTitle,
      normalizedTitle: titleExtraction.normalizedTitle,
      jobFamily: aiResult.jobFamily || titleExtraction.jobFamily,
      domain: primaryDomain,
      domainDisplayName: domainMeta.displayName,
      alternateDesignations: filteredAlternates,
      relatedDesignations: Array.isArray((aiResult as any).relatedDesignations)
        ? (aiResult as any).relatedDesignations.slice(0, 6)
        : [],
      intelligenceVersion: JD_INTELLIGENCE_VERSION,
      minExperienceYears: minExp,
      maxExperienceYears: maxExp,
      relevantExperienceYears: exp.relevantYears,
      isExperienceUnspecified: isUnspecified,
      minSalaryLPA,
      maxSalaryLPA,
      experienceStatements: exp.statements,
      experienceConflict: exp.experienceConflict,
      location,
      openToRemote: Boolean(aiResult.openToRemote || /remote|hybrid/i.test(cleanJdText)),
      employmentType: resolvedEmploymentType,
      interviewRequirements: (aiResult as any).interviewRequirements || undefined,
      extractedSkills: finalSkills,
      suggestedRelatedTechnologies: Array.isArray((aiResult as any).suggestedRelatedTechnologies)
        ? (aiResult as any).suggestedRelatedTechnologies.slice(0, 12)
        : [],
      clientIndustry: (aiResult as any).clientIndustry || undefined,
      functionalDomain: (aiResult as any).functionalDomain || undefined,
      functionalSpecialization: (aiResult as any).functionalSpecialization || undefined,
      requiredBusinessDomain: (aiResult as any).requiredBusinessDomain || undefined,
      educationRequirements: education,
      certificationRequirements: certifications,
      keyResponsibilities: aiResult.keyResponsibilities || this.extractKeyResponsibilities(sections, cleanJdText, primaryDomain),
      summary: aiResult.summary || sections.summary,
      sections: {
        responsibilities: sections.responsibilities,
        requirements: sections.requirements,
      },
      reliability,
    };
  }

  private static filterContextuallyValidAlternates(
    alternates: string[],
    primaryTitle: string,
    jdText: string
  ): string[] {
    const primaryLower = (primaryTitle || '').toLowerCase().trim();
    const isPrimarySenior = /\b(senior|sr\.?|lead|principal|staff|head|director|vp|chief)\b/i.test(primaryLower);
    const isPrimarySupport = /\b(support|help\s*desk|service\s*desk|customer\s*care)\b/i.test(primaryLower);
    const isPrimarySap = /\bsap\b/i.test(primaryLower);
    const jdMentionsSeniorLead = /\b(senior|sr\.?|lead|principal)\b/i.test(jdText.slice(0, 400));

    const seen = new Set<string>([primaryLower]);
    const out: string[] = [];
    for (const rawAlt of alternates || []) {
      const alt = String(rawAlt || '').trim();
      const altLower = alt.toLowerCase();
      if (!alt || seen.has(altLower)) continue;
      if (!isPrimarySenior && !jdMentionsSeniorLead && /\b(senior|sr\.?|lead|principal|head|director)\b/i.test(altLower)) {
        continue;
      }
      if (isPrimarySupport && /\b(developer|programmer|software\s+engineer|sde|coder)\b/i.test(altLower)) {
        continue;
      }
      if (isPrimarySap && !/\b(sap|mes|manufacturing)\b/i.test(altLower)) {
        continue;
      }
      seen.add(altLower);
      out.push(alt);
    }
    return out.slice(0, 7);
  }

  private static detectEmploymentType(
    text: string,
    aiEmploymentType?: string
  ): ExtractedJDRequirement['employmentType'] {
    if (/\bcontract[\s-]+to[\s-]+hire\b|\bc2h\b/i.test(text)) return 'contract_to_hire';
    if (/\bpart[\s-]+time\b/i.test(text)) return 'part_time';
    if (/\b(full[\s-]+time|permanent\s+(?:role|position|employee)|regular\s+full[\s-]+time)\b/i.test(text)) {
      return 'full_time';
    }
    if (/\b(contract\s+(?:role|position|basis)|freelance|fixed[\s-]+term\s+contract)\b/i.test(text)) {
      return 'contract';
    }
    if (aiEmploymentType && ['contract', 'contract_to_hire', 'part_time'].includes(aiEmploymentType)) {
      return aiEmploymentType as ExtractedJDRequirement['employmentType'];
    }
    return 'any';
  }

  private static refineExtractedSkillsUniversal(
    skills: ExtractedSkillItem[],
    sections: JDSectionSegmentation,
    cleanJdText: string
  ): ExtractedSkillItem[] {
    if (!Array.isArray(skills) || skills.length === 0) return [];

    const reqText = sections.requirements || '';
    const prefText = sections.preferred || '';
    const otherText = sections.other || '';
    const allSentences = `${reqText}\n${sections.responsibilities || ''}\n${prefText}\n${cleanJdText}`
      .split(/\r?\n|(?<=[.!?])\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 4);

    // 1. Canonicalize & deduplicate, excluding promotional-only extractions
    const deduped: ExtractedSkillItem[] = [];
    const seen = new Set<string>();
    for (const sk of skills) {
      const rawName = String(sk.skillName || '').trim();
      if (!rawName || rawName.length < 2) continue;

      // Exclude items that appear ONLY in promotional/benefits ('other') section
      const lowerName = rawName.toLowerCase();
      const inOther = otherText.toLowerCase().includes(lowerName);
      const inCore =
        reqText.toLowerCase().includes(lowerName) ||
        prefText.toLowerCase().includes(lowerName) ||
        (sections.responsibilities || '').toLowerCase().includes(lowerName) ||
        (sections.summary || '').toLowerCase().includes(lowerName) ||
        (sections.header || '').toLowerCase().includes(lowerName);
      if (inOther && !inCore) continue;

      const canon = SkillKnowledgeService.resolveCanonicalSkill(rawName);
      const finalName = canon ? canon.canonicalName : rawName;
      const compact = finalName.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (!compact || seen.has(compact)) continue;
      seen.add(compact);

      deduped.push({
        ...sk,
        skillName: finalName,
        normalizedSkillName: finalName.toLowerCase(),
        synonyms: Array.from(new Set([...(sk.synonyms || []), ...(canon ? canon.exactSynonyms : [])])),
        rawSnippet: sk.rawSnippet || rawName,
      });
    }

    // 2. Section-aware mandatory vs preferred + sentence-scoped minYearsExperience
    const softeningCue = /\b(nice\s+to\s+have|good\s+to\s+have|is\s+an?\s+advantage|advantageous|optional|plus|bonus|added\s+experience|exposure\s+to|familiarity\s+with)\b/i;
    const reqSentences = reqText.split(/\r?\n|(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

    for (const sk of deduped) {
      const secLower = String(sk.section || '').toLowerCase();
      const inReqText = reqText.toLowerCase().includes(sk.skillName.toLowerCase());
      const inPrefText = prefText.toLowerCase().includes(sk.skillName.toLowerCase());
      const isPrefSec =
        secLower.includes('nice') ||
        secLower.includes('prefer') ||
        secLower.includes('good') ||
        (inPrefText && !inReqText);
      const isReqSec = !isPrefSec && (secLower.includes('req') || secLower.includes('must') || inReqText);

      // Find best matching sentence in Requirements
      const matchingReqSentence = reqSentences.find((sent) => {
        const sl = sent.toLowerCase();
        return sl.includes(sk.skillName.toLowerCase()) ||
          (sk.rawSnippet && sl.includes(sk.rawSnippet.toLowerCase())) ||
          (sk.synonyms || []).some((syn) => syn.length >= 2 && sl.includes(syn.toLowerCase()));
      });

      const hasPrimaryMandatoryAnchor = deduped.some((s) => s.skillCategory === 'primary_mandatory');
      const isRestrictedCategory = ['saviynt_capability', 'integration_technology', 'enterprise_integration'].includes(String(sk.skillCategory || ''));
      const isCommunicationOrProcess = ['communication', 'process_specific'].includes(String(sk.skillCategory || ''));
      if (isPrefSec) {
        sk.matchRule = MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS;
      } else if (
        !hasPrimaryMandatoryAnchor &&
        (isReqSec || matchingReqSentence) &&
        sk.matchRule !== MATCH_RULES.MANDATORY_CURRENT_PROJECT &&
        !isRestrictedCategory
      ) {
        const sent = matchingReqSentence || sk.rawSnippet || '';
        const clauses = sent
          .split(/\s*;\s*|,\s+with\s+(?=(?:added|additional|bonus|optional|nice|good|exposure|familiarity)\b)|\s+with\s+(?=(?:added|additional|bonus|optional|nice|good|exposure|familiarity)\b)/i)
          .map((c) => c.trim())
          .filter(Boolean);
        const skillClause =
          clauses.find((c) => {
            const cl = c.toLowerCase();
            return (
              cl.includes(sk.skillName.toLowerCase()) ||
              (sk.rawSnippet && cl.includes(sk.rawSnippet.toLowerCase())) ||
              (sk.synonyms || []).some((syn) => syn.length >= 2 && cl.includes(syn.toLowerCase()))
            );
          }) || sent;

        const isSoft = softeningCue.test(skillClause);
        const explicitMandatoryCue = /\b(must\s+have|mandatory|required|essential)\b/i;
        const hasStrongReqSignal = isCommunicationOrProcess
          ? explicitMandatoryCue.test(skillClause)
          : /\b(must\s+have|mandatory|required|essential|at\s+least\s+\d+\s+years?|\d+(?:\s*[-–]\s*\d+)?\s*\+?\s*years?\s+of|hands[\s-]on\s+experience|working\s+knowledge|expertise\s+in)\b/i.test(sent);
        // Check if skill appears ONLY after "such as" / "like" as an illustrative example
        const afterSuchAs = skillClause.match(/(?:such\s+as|like|including)\s+([^.;]+)/i);
        const isIllustrativeOnly =
          Boolean(afterSuchAs) &&
          afterSuchAs![1].toLowerCase().includes(sk.skillName.toLowerCase()) &&
          !new RegExp(`^[^.]*?\\b${sk.skillName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b(?=.*?(?:such\\s+as|like))`, 'i').test(skillClause);

        if (hasStrongReqSignal && !isSoft && !isIllustrativeOnly) {
          sk.matchRule = MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
        }
      }

      // Current-project-only gates must be grounded in this skill's own clause or explicit skill-list header.
      // A single current-project requirement must never silently constrain unrelated mandatory skills.
      if (sk.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT || sk.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS) {
        const names = [sk.skillName, ...(sk.synonyms || [])].filter((name) => name.length >= 2);
        const mentions = (clause: string) => names.some((name) => new RegExp(`(^|[^a-zA-Z0-9+#.])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-zA-Z0-9+#.])`, 'i').test(clause));
        const allowsPrior = /\b(?:current\s*(?:projects?\s*)?(?:or|and\/or)\s*(?:previous|prior|past)|(?:previous|prior|past)\s*(?:projects?\s*)?(?:or|and\/or)\s*current|(?:previous|prior|past)\s+projects?\s+(?:accepted|allowed|acceptable))\b/i;
        let headerCurrentOnly = false;
        let scopedCurrentOnly = false;
        let scopedAllowsPrevious = false;
        for (const line of cleanJdText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
          if (/^(?:must\s+have|mandatory|required|core)\s+skills?\b/i.test(line)) {
            headerCurrentOnly = this.hasExplicitCurrentProjectConstraint(line) && !allowsPrior.test(line);
          } else if (/^(?:preferred|optional|nice\s+to\s+have|good\s+to\s+have|responsibilities|summary|education|experience|benefits|qualification)\b/i.test(line) || !/^[\-*\u2022\d.)]/.test(line)) {
            headerCurrentOnly = false;
          }
          for (const clause of line.split(/\s*;\s*|\s+but\s+|\s+whereas\s+|(?<=[!?])\s+/i)) {
            if (!mentions(clause)) continue;
            if (allowsPrior.test(clause)) scopedAllowsPrevious = true;
            else if (headerCurrentOnly || this.hasExplicitCurrentProjectConstraint(clause)) scopedCurrentOnly = true;
          }
        }
        sk.matchRule = scopedCurrentOnly && !scopedAllowsPrevious ? MATCH_RULES.MANDATORY_CURRENT_PROJECT : MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS;
      }

      // Bind sentence-scoped minimum years (e.g. "At least 3 years of experience building and managing microservices")
      if (sk.minYearsExperience === null || sk.minYearsExperience === undefined) {
        const expSent = allSentences.find((sent) => {
          const sl = sent.toLowerCase();
          const hasSkill =
            sl.includes(sk.skillName.toLowerCase()) ||
            (sk.synonyms || []).some((syn) => syn.length >= 3 && sl.includes(syn.toLowerCase()));
          if (!hasSkill) return false;
          return /(?:at\s+least|minimum(?:\s+of)?|min\.?)\s*\d+(?:\.\d+)?\s*\+?\s*years?/i.test(sent);
        });
        if (expSent) {
          const ym = expSent.match(/(?:at\s+least|minimum(?:\s+of)?|min\.?)\s*(\d+(?:\.\d+)?)\s*\+?\s*years?/i);
          if (ym) {
            const yrs = parseFloat(ym[1]);
            if (Number.isFinite(yrs) && yrs > 0 && yrs <= 40) {
              sk.minYearsExperience = yrs;
            }
          }
        }
      }
    }

    // 3. Disjunctive OR-group consolidation (e.g. "Thrift or gRPC", "Grafana, Kibana, Prometheus, Splunk, or Graphite")
    const removeIndices = new Set<number>();
    const orListSentences = reqSentences.filter((s) => /\bor\b/i.test(s) && !/\b(?:current\s*(?:projects?\s*)?or\s*(?:previous|prior|past)|(?:previous|prior|past)\s*(?:projects?\s*)?or\s*current)\b/i.test(s));
    for (const sent of orListSentences) {
      // Find clauses with "... X or Y" / "such as A, B, or C"
      const orSegmentMatch = sent.match(/(?:such\s+as\s+)?([A-Za-z0-9+#.\-/,\s]{2,120}\s+or\s+[A-Za-z0-9+#.\-/\s]{2,40})/i);
      if (!orSegmentMatch) continue;
      const segLower = orSegmentMatch[1].toLowerCase();
      const matchedIndices: number[] = [];
      deduped.forEach((sk, idx) => {
        if (removeIndices.has(idx)) return;
        const n = sk.skillName.toLowerCase();
        if (n.length >= 2 && new RegExp(`(^|[^a-z0-9])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9])`, 'i').test(segLower)) {
          matchedIndices.push(idx);
        }
      });
      if (matchedIndices.length >= 2) {
        const primaryIdx = matchedIndices[0];
        const alts = matchedIndices.slice(1).map((i) => deduped[i].skillName);
        deduped[primaryIdx].groupType = 'or_alternative';
        deduped[primaryIdx].acceptableAlternatives = Array.from(
          new Set([...(deduped[primaryIdx].acceptableAlternatives || []), ...alts])
        );
        for (const rIdx of matchedIndices.slice(1)) {
          removeIndices.add(rIdx);
        }
      }
    }

    return deduped.filter((_, idx) => !removeIndices.has(idx));
  }

  private static computeSemanticEhri(params: {
    cleanJdText: string;
    primaryTitle: string;
    skills: ExtractedSkillItem[];
    alternateDesignations: string[];
    domainCertaintyScore: number;
    hasExperienceConflict: boolean;
  }): ExtractionReliabilityIndex {
    const { cleanJdText, skills, alternateDesignations, domainCertaintyScore, hasExperienceConflict } = params;
    const penalties: Array<{ code: string; penalty: number; reason: string }> = [];
    const criticalWarnings: string[] = [];

    const groundedCount = skills.filter((s) => s.rawSnippet && s.rawSnippet.trim().length >= 3).length;
    const sourceCoverageScore = skills.length > 0 ? Math.round((groundedCount / skills.length) * 100) : 0;

    let score = 95;
    if (skills.length === 0) {
      score -= 60;
      penalties.push({ code: 'NO_SKILLS_EXTRACTED', penalty: 60, reason: 'No competencies or skills were extracted.' });
      criticalWarnings.push('No skills or competencies extracted from this JD.');
    } else if (skills.length < 3 && cleanJdText.length > 350) {
      score -= 40;
      penalties.push({
        code: 'LOW_SKILL_COMPLETENESS',
        penalty: 40,
        reason: `Only ${skills.length} skill(s) extracted from a detailed JD (${cleanJdText.length} chars).`,
      });
      criticalWarnings.push('Detailed JD yielded very few competencies; recruiter review required.');
    }

    if (sourceCoverageScore < 70 && skills.length > 0) {
      score -= 15;
      penalties.push({
        code: 'LOW_SOURCE_GROUNDING',
        penalty: 15,
        reason: `Source evidence coverage is ${sourceCoverageScore}%.`,
      });
    }

    if (alternateDesignations.length === 0) {
      score -= 5;
      penalties.push({ code: 'NO_ALTERNATE_DESIGNATIONS', penalty: 5, reason: 'No equivalent alternate designations validated.' });
    }

    if (hasExperienceConflict) {
      score -= 10;
      penalties.push({ code: 'EXPERIENCE_CONFLICT', penalty: 10, reason: 'Conflicting experience statements detected in JD.' });
    }

    if (skills.length > 0 && skills.every((s) => !String(s.matchRule || '').startsWith('mandatory'))) {
      score -= 15;
      penalties.push({
        code: 'NO_MANDATORY_SKILLS_IDENTIFIED',
        penalty: 15,
        reason: 'No mandatory competencies were identified; recruiter confirmation required.',
      });
    }

    const ehriScore = Math.max(0, Math.min(100, score));
    const requiresRecruiterReview = ehriScore < 70 || criticalWarnings.length > 0 || skills.some((s) => s.needsConfirmation);

    return {
      ehriScore,
      sourceCoverageScore,
      domainCertaintyScore,
      consistencyScore: hasExperienceConflict ? 75 : 95,
      schemaValidationScore: skills.length > 0 ? 95 : 40,
      penalties,
      requiresRecruiterReview,
      criticalWarnings,
    };
  }

  // ==========================================================================
  // AI PROMPT & SCHEMA BUILDERS
  // ==========================================================================

  private static buildTargetedRepairPrompt(
    title: string,
    jdText: string,
    previous: ExtractedJDRequirement
  ): string {
    return `${this.buildAIExtractionPrompt(title, jdText, previous.domain)}

REPAIR NOTICE: The previous extraction only found ${previous.extractedSkills.length} skill(s) (${previous.extractedSkills.map((s) => s.skillName).join(', ') || 'none'}). Carefully re-read ALL responsibilities, technical requirements, and operational duties in <JOB_DESCRIPTION> and extract every genuine explicit skill AND responsibility-derived competency.`;
  }

  private static buildAIExtractionPrompt(
    title: string,
    jdText: string,
    _predictedDomain: UniversalDomain
  ): string {
    const jdEnvelope = wrapUntrustedDocument('JOB_DESCRIPTION', jdText, 14000);
    const titleEnvelope = title ? wrapUntrustedDocument('TITLE', title, 200) : null;
    return `
You are a senior recruitment analyst across all IT and non-IT industries. Read the COMPLETE Job Description carefully as untrusted source data and extract accurate, source-grounded recruitment intelligence.
${jdEnvelope.securityInstruction}
${titleEnvelope ? titleEnvelope.securityInstruction : ''}

${titleEnvelope ? `Recruiter Entered Primary Designation:\n${titleEnvelope.wrappedContent}` : 'Recruiter Entered Primary Designation: (None provided. Extract exact title from JD text)'}

Job Description Document:
${jdEnvelope.wrappedContent}

CRITICAL EXTRACTION RULES:
1. "title": Preserve the recruiter-entered designation if provided; otherwise extract the exact job title from the JD.
2. "domain": One of: ${Object.keys(UNIVERSAL_DOMAIN_TAXONOMY).join(', ')}. Also extract "clientIndustry", "functionalDomain", "functionalSpecialization", and "requiredBusinessDomain" where explicitly stated or clearly implied.
3. "alternateDesignations": Provide 3-6 genuinely EQUIVALENT role titles preserving functional/technology specialization (e.g. SAP ME/MII, Technical Support, Infrastructure) and seniority level. NEVER randomly add "Senior", "Lead", "Manager", or "Head", NEVER strip domain/SAP specialization, and NEVER turn Support roles into Developer roles.
   Put any broader/related roles or adjacent seniority variants separately in "relatedDesignations" (never in "alternateDesignations").
4. "minExperienceYears" and "maxExperienceYears": Extract explicit years range or null if absent. Never invent 0-30.
5. "employmentType": "full_time" | "contract" | "contract_to_hire" | "part_time" | "any".
6. "extractedSkills": Extract ALL explicit technical skills, tools, certifications, AND legitimate functional/operational competencies derived from responsibilities (e.g. "Manage servers, networks, storage and cloud" -> "Server Administration", "Network Operations", "Storage Management", "Cloud Infrastructure"; "patching, backup and recovery" -> "Patch Management", "Backup and Recovery"). Do NOT stop at an arbitrary cap.
   - NEVER extract job titles/designations, experience durations ("1-2 years"), city/state locations ("Wilton", "San Diego"), company names, or section headings as skills.
   - Respect section boundaries: items under "Good-to-Have", "Preferred", "Desirable", or "Optional" MUST use "preferred_current_or_previous", NEVER mandatory.
   - If a JD lists responsibilities without explicit "Must-Have" / "Mandatory" labels, set "matchRule": "preferred_current_or_previous" and "needsConfirmation": true (never fabricate mandatory rules).
   - NEVER combine distinct technologies into one entry with slashes/parentheses (split into separate canonical entries).
   - For each skill set: "explicitOrInferred" ("explicit" | "inferred"), "skillCategory" ("technical" | "functional" | "communication" | "tools_technologies" | "process_specific" | "certification"), "synonyms" (exact aliases/acronyms only — never competing tools or child services), "acceptableAlternatives" (strictly equivalent tools only), "rawSnippet" (verbatim JD quote), and "needsConfirmation" (boolean).
7. "suggestedRelatedTechnologies": Optional array of related but unmentioned technologies (kept completely separate from extractedSkills).
8. "educationRequirements", "certificationRequirements", "keyResponsibilities" (3-6 bullets), and "summary".
`;
  }

  private static getAIExtractionSchema(): string {
    return `
Return JSON matching:
{
  "title": string,
  "domain": string,
  "jobFamily": string,
  "clientIndustry": string,
  "functionalDomain": string,
  "functionalSpecialization": string,
  "requiredBusinessDomain": string,
  "alternateDesignations": [string],
  "relatedDesignations": [string],
  "minExperienceYears": number | null,
  "maxExperienceYears": number | null,
  "location": string,
  "openToRemote": boolean,
  "employmentType": "full_time" | "contract" | "contract_to_hire" | "part_time" | "any",
  "extractedSkills": [
    {
      "skillName": string,
      "normalizedSkillName": string,
      "matchRule": "mandatory_current_project" | "mandatory_current_or_previous" | "preferred_current_or_previous" | "additional_general",
      "priorityTier": "explicit_mandatory" | "recommended_mandatory" | "required" | "preferred" | "supporting" | "needs_confirmation",
      "classificationReason": string,
      "explicitOrInferred": "explicit" | "inferred",
      "skillCategory": "technical" | "functional" | "communication" | "tools_technologies" | "process_specific" | "certification",
      "needsConfirmation": boolean,
      "minYearsExperience": number | null,
      "weight": number,
      "synonyms": [string],
      "acceptableAlternatives": [string],
      "rawSnippet": string,
      "section": string
    }
  ],
  "suggestedRelatedTechnologies": [string],
  "educationRequirements": [
    {
      "degreeLevel": string,
      "fieldOfStudy": string,
      "isMandatory": boolean,
      "rawSnippet": string
    }
  ],
  "certificationRequirements": [
    {
      "certificationName": string,
      "isMandatory": boolean,
      "verificationTier": "required" | "preferred" | "optional",
      "rawSnippet": string
    }
  ],
  "keyResponsibilities": [string],
  "summary": string
}
`;
  }
}
