import {
  SkillKnowledgeBase,
  ISkillKnowledgeBase,
  UniversalDomain,
  SkillRelationshipCategory,
} from '../models/SkillKnowledgeBase.js';
import { UNIVERSAL_CANONICAL_CATALOG, ICanonicalSkillDefinition } from './canonicalSkillCatalog.js';
import { UpstashRedisService } from './upstashRedisService.js';
import {
  extractTermsFromQuery,
  parseBooleanQuery,
  BooleanAstNode,
} from './booleanQueryParser.js';

// Fast in-memory lookup maps
const CANONICAL_MAP = new Map<string, ICanonicalSkillDefinition>();
const COMPACT_KEY_MAP = new Map<string, string>(); // compactKey -> canonicalId
const ALIAS_LOOKUP = new Map<string, string>();     // normalizedAlias -> canonicalId
const KNOWN_TYPO_MAP = new Map<string, string>();   // compactKey -> canonicalId (probable typos)
const RELATED_TECHNOLOGIES_MAP = new Map<string, Set<string>>(); // canonicalId -> Set<compactKey>
const PARENT_CHILD_MAP = new Map<string, Set<string>>(); // parentCompactKey -> Set<childCompactKey>
const TECHNICAL_EVIDENCE_MAP = new Map<string, string>(); // compactKey -> canonicalId (sub-components / technical evidence)
const TECHNICAL_EVIDENCE_BY_CANONICAL = new Map<string, Set<string>>(); // canonicalId -> Set<compactKey>
const ASSOCIATED_ROLES_MAP = new Map<string, string>(); // compactKey -> canonicalId (associated roles)

// Populate initial in-memory indices from universal catalog
for (const skill of UNIVERSAL_CANONICAL_CATALOG) {
  CANONICAL_MAP.set(skill.id, skill);

  const canonicalCompact = toCompactKey(skill.canonicalName);
  COMPACT_KEY_MAP.set(canonicalCompact, skill.id);

  // Normalize canonical name
  ALIAS_LOOKUP.set(normalizeSkillText(skill.canonicalName), skill.id);

  // Official name
  if (skill.officialName) {
    ALIAS_LOOKUP.set(normalizeSkillText(skill.officialName), skill.id);
    COMPACT_KEY_MAP.set(toCompactKey(skill.officialName), skill.id);
  }

  // Exact Synonyms
  for (const syn of skill.exactSynonyms) {
    ALIAS_LOOKUP.set(normalizeSkillText(syn), skill.id);
    COMPACT_KEY_MAP.set(toCompactKey(syn), skill.id);
  }

  // Spacing Variants
  for (const sp of skill.spacingVariants) {
    ALIAS_LOOKUP.set(normalizeSkillText(sp), skill.id);
    COMPACT_KEY_MAP.set(toCompactKey(sp), skill.id);
  }

  // Abbreviation Variants
  for (const ab of skill.abbreviationVariants) {
    ALIAS_LOOKUP.set(normalizeSkillText(ab), skill.id);
    COMPACT_KEY_MAP.set(toCompactKey(ab), skill.id);
  }

  // Common Spelling Variants (Kept in KNOWN_TYPO_MAP to require recruiter confirmation)
  for (const typo of skill.commonSpellingVariants) {
    KNOWN_TYPO_MAP.set(toCompactKey(typo), skill.id);
  }

  // Technical Evidence (Sub-components, tools, modules - partial evidence credit, NOT exact synonyms)
  if (skill.technicalEvidence) {
    const techSet = new Set<string>();
    for (const te of skill.technicalEvidence) {
      const teCompact = toCompactKey(te);
      TECHNICAL_EVIDENCE_MAP.set(teCompact, skill.id);
      techSet.add(teCompact);
    }
    TECHNICAL_EVIDENCE_BY_CANONICAL.set(skill.id, techSet);
  }

  // Associated Roles / Designations (Roles distinct from skill entities)
  if (skill.associatedRoles) {
    for (const role of skill.associatedRoles) {
      ASSOCIATED_ROLES_MAP.set(toCompactKey(role), skill.id);
    }
  }

  // Related technologies (STRICTLY NOT EQUIVALENT)
  const relatedSet = new Set<string>();
  for (const rel of skill.relatedTechnologies) {
    relatedSet.add(toCompactKey(rel));
  }
  RELATED_TECHNOLOGIES_MAP.set(skill.id, relatedSet);

  // Parent-child relationships
  if (skill.parentTechnology) {
    const parentCompact = toCompactKey(skill.parentTechnology);
    if (!PARENT_CHILD_MAP.has(parentCompact)) {
      PARENT_CHILD_MAP.set(parentCompact, new Set());
    }
    PARENT_CHILD_MAP.get(parentCompact)!.add(canonicalCompact);
  }
}

/**
 * Normalizes text for skill comparison: lowercases, trims, cleans bounding quotes, collapses whitespace
 */
export function normalizeSkillText(skill: string): string {
  if (!skill) return '';
  return skill
    .toLowerCase()
    .trim()
    .replace(/^["']|["']$/g, '')
    .replace(/[\(\)\[\]\{\}]/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Generates an alphanumeric compact key for spacing and punctuation invariance
 * e.g. "Blue Prism" -> "blueprism", "Node.js" -> "nodejs", ".NET" -> "dotnet"
 */
export function toCompactKey(skill: string): string {
  if (!skill) return '';
  let cleaned = skill.toLowerCase().trim();
  // Standardize special developer and domain symbols
  if (cleaned.includes('.net') || cleaned.includes('dot net')) {
    cleaned = cleaned.replace(/\.net/g, 'dotnet').replace(/dot\s*net/g, 'dotnet');
  }
  if (cleaned.includes('c++') || cleaned.includes('c plus plus')) {
    cleaned = cleaned.replace(/c\+\+/g, 'cpp').replace(/c\s*plus\s*plus/g, 'cpp');
  }
  if (cleaned.includes('c#') || cleaned.includes('c-sharp')) {
    cleaned = cleaned.replace(/c#/g, 'csharp').replace(/c-sharp/g, 'csharp');
  }
  return cleaned.replace(/[^a-z0-9]/g, '');
}

/**
 * Fast Levenshtein distance calculation for typo detection
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const row = new Array(a.length + 1);
  for (let i = 0; i <= a.length; i++) row[i] = i;

  for (let j = 1; j <= b.length; j++) {
    let prev = j;
    for (let i = 1; i <= a.length; i++) {
      const val = b[j - 1] === a[i - 1] ? row[i - 1] : Math.min(row[i - 1], prev, row[i]) + 1;
      row[i - 1] = prev;
      prev = val;
    }
    row[a.length] = prev;
  }
  return row[a.length];
}

// Canonical Designation / Title synonym clusters
const DESIGNATION_SYNONYMS: Record<string, string[]> = {
  'java developer': ['java software engineer', 'backend developer java', 'java backend engineer', 'sde java', 'core java developer', 'software engineer java'],
  'python developer': ['python engineer', 'backend developer python', 'python software engineer', 'sde python', 'django developer', 'fastapi developer'],
  'frontend developer': ['frontend engineer', 'front end developer', 'ui developer', 'react developer', 'angular developer', 'web developer'],
  'backend developer': ['backend engineer', 'back end developer', 'server-side engineer', 'api engineer', 'software development engineer'],
  'full stack developer': ['fullstack developer', 'full stack engineer', 'fullstack engineer', 'mern developer', 'mean developer'],
  'devops engineer': [
    'dev ops engineer', 'dev-ops engineer', 'devops', 'dev ops', 'dev-ops', 'dev op', 'dev-op',
    'sre', 'site reliability engineer', 'platform engineer', 'infrastructure engineer', 'cloud engineer',
    'cloud devops engineer', 'devops lead', 'dev ops lead', 'devops specialist'
  ],
  'site reliability engineer': [
    'sre', 'site reliability engineering', 'devops engineer', 'dev ops engineer', 'dev-ops engineer',
    'platform reliability engineer', 'infrastructure engineer', 'production engineer'
  ],
  'aws migration engineer': ['cloud migration engineer', 'senior aws migration engineer', 'senior aws cloud engineer', 'aws infrastructure migration engineer', 'aws cloud solutions architect', 'cloud transformation engineer', 'aws genai cloud engineer'],
  'cloud migration engineer': ['aws migration engineer', 'azure migration engineer', 'cloud transformation engineer', 'workload migration engineer'],
  'data engineer': ['big data engineer', 'data platform engineer', 'etl developer', 'data pipeline engineer'],
  'data scientist': ['machine learning engineer', 'ml engineer', 'ai engineer', 'data science analyst'],
  'qa engineer': ['sdet', 'software test engineer', 'automation test engineer', 'qa analyst', 'quality engineer'],
  'software engineer': ['software developer', 'sde', 'programmer', 'software development engineer', 'developer'],
  'system administrator': [
    'sysadmin', 'sys admin', 'systems administrator', 'systems admin', 'system admin',
    'it administrator', 'linux administrator', 'windows administrator', 'infrastructure administrator',
    'server administrator', 'systems engineer', 'it systems administrator', 'senior system administrator',
    'infrastructure support engineer', 'it infrastructure engineer'
  ],
  'javascript developer': [
    'javascript engineer', 'js developer', 'frontend developer', 'frontend engineer',
    'frontend javascript developer', 'ui developer', 'web developer', 'client-side developer'
  ],
  'talent acquisition specialist': ['recruiter', 'technical recruiter', 'talent acquisition partner', 'talent sourcer', 'ta specialist'],
  'hr manager': ['human resources manager', 'hr business partner', 'hrbp', 'people operations manager'],
  'financial analyst': ['fp&a analyst', 'finance analyst', 'corporate finance analyst', 'financial planning analyst'],
  'supply chain manager': ['supply chain lead', 'logistics manager', 'scm specialist', 'operations supply chain lead'],
};

// Acceptable OR Alternatives (Interchangeable Technologies by Domain)
export const ACCEPTABLE_OR_ALTERNATIVES: Record<string, string[]> = {
  'terraform': ['aws cloudformation', 'cloudformation', 'pulumi', 'ansible'],
  'aws cloudformation': ['terraform', 'pulumi'],
  'kubernetes': ['docker swarm', 'openshift', 'nomad'],
  'postgresql': ['mysql', 'oracle database', 'microsoft sql server', 'mariadb'],
  'mysql': ['postgresql', 'mariadb', 'oracle database'],
  'react': ['vue.js', 'angular', 'svelte'],
  'vue.js': ['react', 'angular'],
  'angular': ['react', 'vue.js'],
  'pytorch': ['tensorflow', 'jax', 'keras'],
  'tensorflow': ['pytorch', 'keras'],
  'snowflake': ['databricks', 'bigquery', 'amazon redshift'],
  'databricks': ['snowflake', 'bigquery', 'apache spark'],
  'jenkins': ['gitlab ci', 'github actions', 'bitbucket pipelines', 'aws codepipeline'],
  'gitlab ci': ['jenkins', 'github actions', 'aws codepipeline'],
  'splunk': ['microsoft sentinel', 'elastic stack', 'elk', 'datadog'],
  'salesforce': ['hubspot', 'zoho crm', 'microsoft dynamics 365'],
  'workday': ['greenhouse', 'lever', 'bamboohr', 'successfactors'],
  'solidworks': ['autocad', 'catia', 'creo', 'inventor'],
  'fastapi': ['flask', 'django'],
  'express': ['fastify', 'koa', 'nestjs'],
  'blue prism': ['uipath', 'automation anywhere', 'robotic process automation'],
  'uipath': ['blue prism', 'automation anywhere', 'robotic process automation'],
  'devops': ['site reliability engineering', 'sre', 'platform engineering', 'cloud engineering'],
  'sre': ['devops', 'platform engineering', 'cloud engineering'],
  'system administration': ['systems engineering', 'infrastructure administration', 'it administration', 'linux administration', 'windows server administration', 'system administrator'],
  'system administrator': ['sysadmin', 'systems administrator', 'systems engineer', 'it administrator', 'infrastructure engineer', 'linux administrator', 'windows administrator'],
  'linux administration': ['unix administration', 'rhel administration', 'system administration'],
  'windows server': ['active directory', 'windows server administration', 'system administration'],
  'javascript': ['typescript', 'ecmascript'],
  'typescript': ['javascript'],
};

/**
 * Context-aware disambiguation for ambiguous abbreviations
 * (JS, CI/CD, VPN, IAM, RPA, SRE)
 */
function disambiguateAbbreviation(
  compact: string,
  context?: { domain?: UniversalDomain | string; text?: string }
): string | null {
  const domain = context?.domain;
  const text = context?.text ? context.text.toLowerCase() : '';

  switch (compact) {
    case 'js':
      // In IT/Software/Cloud/Data or with web/frontend/node/programming context -> JavaScript
      if (
        !domain ||
        ['it_software', 'cloud_devops', 'data_ai', 'tech'].includes(domain) ||
        /\b(frontend|backend|fullstack|web|developer|script|node|react|angular|vue|programming|code)\b/.test(text)
      ) {
        return 'javascript';
      }
      return null;

    case 'cicd':
    case 'ci/cd':
      return 'ci-cd';

    case 'vpn':
      // Generic VPN always resolves to generic VPN entity (aws-vpn is distinct)
      return 'vpn';

    case 'iam':
      // If AWS context or domain cloud_devops with AWS -> aws-iam; if general security or cybersecurity -> iam
      if (domain === 'cloud_devops' || /\b(aws|amazon|s3|ec2|cloudformation|kms)\b/.test(text)) {
        return 'aws-iam';
      }
      return 'iam';

    case 'rpa':
      return 'rpa';

    case 'sre':
      return 'sre';

    default:
      return null;
  }
}

function isDisallowedAmbiguousAbbreviation(
  compact: string,
  context?: { domain?: UniversalDomain | string; text?: string }
): boolean {
  const domain = context?.domain;
  const text = context?.text ? context.text.toLowerCase() : '';

  // E.g. 'js' in finance_accounting or healthcare without software context is disallowed from matching JavaScript
  if (compact === 'js' && domain && ['finance_accounting', 'healthcare_lifesciences', 'hr_recruitment'].includes(domain)) {
    if (!/\b(frontend|backend|fullstack|web|developer|script|node|react|programming|code)\b/.test(text)) {
      return true;
    }
  }

  return false;
}

export class SkillKnowledgeService {
  /**
   * Normalize skill text for comparison (remove punctuation, extra spaces)
   */
  static normalize(skill: string): string {
    return normalizeSkillText(skill);
  }

  /**
   * Computes compact alphanumeric key for spacing and punctuation invariance
   */
  static getCompactKey(skill: string): string {
    return toCompactKey(skill);
  }

  /**
   * Resolves a skill string to its canonical skill definition from the universal catalog
   */
  static resolveCanonicalSkill(
    rawSkill: string,
    context?: { domain?: UniversalDomain | string; text?: string }
  ): ICanonicalSkillDefinition | null {
    if (!rawSkill || !rawSkill.trim()) return null;

    const norm = normalizeSkillText(rawSkill);
    const compact = toCompactKey(rawSkill);

    // 1. Ambiguous Abbreviation Disambiguation with Context
    const disambiguatedId = disambiguateAbbreviation(compact, context);
    if (disambiguatedId) {
      return CANONICAL_MAP.get(disambiguatedId) || null;
    }

    // Check disallowed ambiguous abbreviation (e.g. JS in finance without IT context)
    if (isDisallowedAmbiguousAbbreviation(compact, context)) {
      return null;
    }

    // 2. Direct ID / normalized name lookup
    let canonicalId = ALIAS_LOOKUP.get(norm);
    if (!canonicalId) {
      // 3. Compact key lookup (handles spacing and punctuation variants like 'blueprism', 'dynamodb', 'nodejs')
      canonicalId = COMPACT_KEY_MAP.get(compact);
    }

    // STRICT: Do NOT silently resolve from KNOWN_TYPO_MAP.
    // Typos (e.g. 'blue prisim', 'dyanmodb', 'kuberenetes') must trigger confidence-based
    // typo suggestions via suggestTypoCorrection() rather than silently polluting the synonym dictionary.

    if (canonicalId && CANONICAL_MAP.has(canonicalId)) {
      return CANONICAL_MAP.get(canonicalId)!;
    }

    return null;
  }

  /**
   * Evaluates if raw skill input matches a known typo and generates a recruiter suggestion ("Did you mean X?")
   */
  static suggestTypoCorrection(rawSkill: string): {
    canonicalSkill: ICanonicalSkillDefinition;
    enteredPhrase: string;
    confidence: number;
    message: string;
  } | null {
    if (!rawSkill || rawSkill.trim().length < 3) return null;

    const compact = toCompactKey(rawSkill);
    // If exact match already exists in verified canonical catalog, no typo suggestion is needed
    if (COMPACT_KEY_MAP.has(compact)) return null;

    // 1. Check verified pre-seeded common spelling variants (KNOWN_TYPO_MAP)
    if (KNOWN_TYPO_MAP.has(compact)) {
      const canonicalId = KNOWN_TYPO_MAP.get(compact)!;
      const canonicalSkill = CANONICAL_MAP.get(canonicalId);
      if (canonicalSkill) {
        return {
          canonicalSkill,
          enteredPhrase: rawSkill.trim(),
          confidence: 0.95,
          message: `Did you mean ${canonicalSkill.canonicalName}?`,
        };
      }
    }

    // 2. Damerau-Levenshtein fuzzy similarity against canonical catalog compact keys
    let bestMatch: ICanonicalSkillDefinition | null = null;
    let highestSimilarity = 0;

    for (const [candidateCompact, canonicalId] of COMPACT_KEY_MAP.entries()) {
      if (Math.abs(candidateCompact.length - compact.length) > 3) continue;

      const dist = levenshteinDistance(compact, candidateCompact);
      const maxLen = Math.max(compact.length, candidateCompact.length);
      const similarity = 1 - dist / maxLen;

      if (similarity >= 0.75 && similarity > highestSimilarity) {
        highestSimilarity = similarity;
        bestMatch = CANONICAL_MAP.get(canonicalId) || null;
      }
    }

    if (bestMatch && highestSimilarity >= 0.75) {
      return {
        canonicalSkill: bestMatch,
        enteredPhrase: rawSkill.trim(),
        confidence: Math.round(highestSimilarity * 100) / 100,
        message: `Did you mean ${bestMatch.canonicalName}?`,
      };
    }

    return null;
  }

  /**
   * Robust multi-word quoted phrase & Boolean-aware extractor for recruiter keyword entry.
   * Quoted phrases (e.g. "Blue Prism", "Machine Learning") are preserved intact as single phrases.
   */
  static parseRecruiterKeywordInput(rawInput: string): string[] {
    if (!rawInput || !rawInput.trim()) return [];
    try {
      return extractTermsFromQuery(rawInput)
        .map((t) => t.term.trim())
        .filter((t) => t.length >= 2);
    } catch {
      const tokens: string[] = [];
      const regex = /(?:\"([^\"]+)\"|'([^']+)'|([^,;\n\r]+))/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(rawInput)) !== null) {
        let phrase = (match[1] || match[2] || match[3] || '').trim();
        phrase = phrase.replace(/^["']+|["']+$/g, '').trim();
        if (phrase.length >= 2) {
          tokens.push(phrase);
        }
      }
      return tokens;
    }
  }

  static parseBooleanSearchExpression(rawInput: string): BooleanAstNode | null {
    return parseBooleanQuery(rawInput);
  }

  /**
   * Universal deterministic morphological normalizer for skill/competency phrases
   * (e.g. Systems Administrator <-> System Admin <-> System Administration).
   */
  static normalizeMorphologicalKey(skillName: string): string {
    const norm = normalizeSkillText(skillName);
    if (!norm) return '';
    // Preserve punctuation-sensitive tech tokens verbatim
    if (/^(c\+\+|c#|cpp|csharp|dotnet|\.net|aws|gcp|sql|nosql|js|ts|css|html|php|r|go|rust|java|javascript|jenkins|kubernetes|postgres|redis|linux)$/i.test(norm)) {
      return toCompactKey(norm);
    }
    const words = norm.split(/[\s-]+/).filter(Boolean).map((w) => {
      if (w === 'sysadmin') return 'system admin';
      if (w === 'systems') return 'system';
      if (w === 'administrator' || w === 'administrators' || w === 'administration' || w === 'admins') return 'admin';
      if (w === 'engineers') return 'engineer';
      if (w === 'developers' || w === 'development' || w === 'developing' || w === 'developed' || w === 'develop') return 'develop';
      if (w === 'managers' || w === 'management' || w === 'managing') return 'manage';
      if (w === 'analytics' || w === 'analysis') return 'analy';
      if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && !w.endsWith('js')) {
        return w.slice(0, -1);
      }
      return w;
    });
    return words.join(' ').replace(/[^a-z0-9]/g, '');
  }

  /**
   * Checks if a candidate skill is recognized as technical evidence (sub-component, tool, or module) of a parent canonical skill
   */
  static isTechnicalEvidence(candidateSkill: string, targetSkill: string): boolean {
    if (!candidateSkill || !targetSkill) return false;
    const candCompact = toCompactKey(candidateSkill);
    const targetCanonical = this.resolveCanonicalSkill(targetSkill);
    if (!targetCanonical) return false;

    // Check target's indexed technical evidence
    const techSet = TECHNICAL_EVIDENCE_BY_CANONICAL.get(targetCanonical.id);
    if (techSet && techSet.has(candCompact)) {
      return true;
    }

    const mappedCanonicalId = TECHNICAL_EVIDENCE_MAP.get(candCompact);
    if (mappedCanonicalId && mappedCanonicalId === targetCanonical.id) {
      return true;
    }

    return false;
  }

  /**
   * Retrieves all technical evidence sub-components for a skill
   */
  static getTechnicalEvidence(skillName: string): string[] {
    const canonical = this.resolveCanonicalSkill(skillName);
    if (canonical && canonical.technicalEvidence) {
      return canonical.technicalEvidence;
    }
    return [];
  }

  /**
   * Checks if a designation / job title is an associated role for a skill
   */
  static isAssociatedRole(role: string, targetSkill: string): boolean {
    if (!role || !targetSkill) return false;
    const roleCompact = toCompactKey(role);
    const targetCanonical = this.resolveCanonicalSkill(targetSkill);
    if (!targetCanonical) return false;

    if (targetCanonical.associatedRoles) {
      for (const ar of targetCanonical.associatedRoles) {
        if (toCompactKey(ar) === roleCompact) return true;
      }
    }

    const mappedCanonicalId = ASSOCIATED_ROLES_MAP.get(roleCompact);
    return mappedCanonicalId === targetCanonical.id;
  }

  /**
   * Checks if two skills are related technologies (associated but NOT equivalent)
   */
  static isRelatedTechnology(skillA: string, skillB: string): boolean {
    if (!skillA || !skillB) return false;
    const compactA = toCompactKey(skillA);
    const compactB = toCompactKey(skillB);
    const canonA = this.resolveCanonicalSkill(skillA);
    const canonB = this.resolveCanonicalSkill(skillB);

    if (canonA) {
      const relA = RELATED_TECHNOLOGIES_MAP.get(canonA.id);
      if (relA && (relA.has(compactB) || (canonB && relA.has(toCompactKey(canonB.canonicalName))))) {
        return true;
      }
    }
    if (canonB) {
      const relB = RELATED_TECHNOLOGIES_MAP.get(canonB.id);
      if (relB && (relB.has(compactA) || (canonA && relB.has(toCompactKey(canonA.canonicalName))))) {
        return true;
      }
    }
    return false;
  }

  /**
   * Classifies any recruiter or applicant keyword into:
   * 1. 'primary': Canonical name, exact synonym, spacing/abbreviation variant, or associated role
   * 2. 'technical_evidence': Technical sub-component, studio/module, queue, or specific evidence tool
   * 3. 'alternate_related': Related non-equivalent technology or broader domain concept
   * 4. 'unknown': Custom or uncataloged keyword
   */
  static classifySkillKeyword(rawKeyword: string): {
    category: 'primary' | 'alternate_related' | 'technical_evidence' | 'unknown';
    canonicalSkillName?: string;
    targetSkillName?: string;
    isAssociatedRole?: boolean;
    description: string;
  } {
    if (!rawKeyword || !rawKeyword.trim()) {
      return { category: 'unknown', description: 'Empty keyword' };
    }

    const compact = toCompactKey(rawKeyword);

    // 1. Check if it's an associated role (e.g. Blue Prism Developer)
    const roleCanonicalId = ASSOCIATED_ROLES_MAP.get(compact);
    if (roleCanonicalId) {
      const canonical = CANONICAL_MAP.get(roleCanonicalId);
      return {
        category: 'primary',
        canonicalSkillName: canonical ? canonical.canonicalName : rawKeyword,
        targetSkillName: canonical ? canonical.canonicalName : undefined,
        isAssociatedRole: true,
        description: `Associated role for canonical skill '${canonical?.canonicalName || rawKeyword}'`,
      };
    }

    // 2. Check if canonical or exact synonym/variant
    const canonical = this.resolveCanonicalSkill(rawKeyword);
    if (canonical) {
      return {
        category: 'primary',
        canonicalSkillName: canonical.canonicalName,
        targetSkillName: canonical.canonicalName,
        isAssociatedRole: false,
        description: `Primary canonical skill or exact synonym for '${canonical.canonicalName}'`,
      };
    }

    // 3. Check if technical evidence (sub-components, studio, control room, work queues, etc.)
    const techCanonicalId = TECHNICAL_EVIDENCE_MAP.get(compact);
    if (techCanonicalId) {
      const parentCanon = CANONICAL_MAP.get(techCanonicalId);
      return {
        category: 'technical_evidence',
        canonicalSkillName: rawKeyword,
        targetSkillName: parentCanon?.canonicalName,
        isAssociatedRole: false,
        description: `Technical component evidence for '${parentCanon?.canonicalName || techCanonicalId}'`,
      };
    }

    // 4. Check if related technology in any catalog entry
    for (const [canonId, relSet] of RELATED_TECHNOLOGIES_MAP.entries()) {
      if (relSet.has(compact)) {
        const parentCanon = CANONICAL_MAP.get(canonId);
        return {
          category: 'alternate_related',
          canonicalSkillName: rawKeyword,
          targetSkillName: parentCanon?.canonicalName,
          isAssociatedRole: false,
          description: `Alternate / related technology associated with '${parentCanon?.canonicalName || canonId}'`,
        };
      }
    }

    // 5. Check if known typo
    const typoId = KNOWN_TYPO_MAP.get(compact);
    if (typoId) {
      const typoCanon = CANONICAL_MAP.get(typoId);
      return {
        category: 'primary',
        canonicalSkillName: typoCanon?.canonicalName,
        targetSkillName: typoCanon?.canonicalName,
        isAssociatedRole: false,
        description: `Probable spelling variant / typo for '${typoCanon?.canonicalName}'`,
      };
    }

    return {
      category: 'unknown',
      canonicalSkillName: rawKeyword,
      description: 'Custom or uncataloged keyword',
    };
  }

  /**
   * Deterministic Skill Equivalence Evaluator
   * STRICT CRITERIA:
   * 1. Exact canonical identity
   * 2. Confirmed identical alias / spelling / spacing variant
   * 3. Prohibits technical evidence (technical evidence != exact synonym)
   * 4. Prohibits associated roles (role != exact skill synonym)
   * 5. Prohibits related technologies (e.g. Blue Prism ≠ UiPath, DynamoDB ≠ MongoDB)
   * 6. Prohibits parent-child conflation (e.g. AWS alone does not satisfy EC2)
   * 7. Prohibits partial word/substring false positives (e.g. Java does NOT match JavaScript)
   */
  static areSkillsEquivalent(
    skillA: string,
    skillB: string,
    context?: { domain?: UniversalDomain | string; text?: string }
  ): boolean {
    if (!skillA || !skillB) return false;

    const normA = normalizeSkillText(skillA);
    const normB = normalizeSkillText(skillB);

    if (normA === normB) return true;

    const compactA = toCompactKey(skillA);
    const compactB = toCompactKey(skillB);

    if (compactA === compactB && compactA.length >= 2) {
      return true;
    }

    // Universal morphological equivalence for multi-word / administrative competencies
    // (e.g., System Admin <-> Systems Administrator <-> SysAdmin <-> System Administration)
    // Checked before associatedRole so Systems Administrator <-> System Admin succeeds,
    // while IT Administrator / Systems Engineer still do not match.
    const morphA = this.normalizeMorphologicalKey(skillA);
    const morphB = this.normalizeMorphologicalKey(skillB);
    const wordCountA = normA.split(/\s+/).filter(Boolean).length;
    const wordCountB = normB.split(/\s+/).filter(Boolean).length;
    if (
      morphA &&
      morphB &&
      morphA === morphB &&
      morphA.length >= 6 &&
      (wordCountA >= 2 || wordCountB >= 2 || normA === 'sysadmin' || normB === 'sysadmin')
    ) {
      return true;
    }

    // Explicit Relationship Check: Technical Evidence is NOT an Exact Synonym
    if (this.isTechnicalEvidence(skillA, skillB) || this.isTechnicalEvidence(skillB, skillA)) {
      return false;
    }

    // Explicit Relationship Check: Associated Role / Job Title is NOT an Exact Skill Synonym
    if (this.isAssociatedRole(skillA, skillB) || this.isAssociatedRole(skillB, skillA)) {
      return false;
    }

    // Combined context for abbreviation disambiguation
    const hasAws = skillA.toLowerCase().includes('aws') || skillB.toLowerCase().includes('aws');
    const combinedContext = {
      domain: context?.domain,
      text: `${context?.text || ''} ${hasAws ? 'aws' : ''}`.trim(),
    };

    // Resolve canonical skill definitions
    const canonicalSkillA = this.resolveCanonicalSkill(skillA, combinedContext);
    const canonicalSkillB = this.resolveCanonicalSkill(skillB, combinedContext);

    // If both resolve to the same canonical skill ID -> EQUIVALENT
    if (canonicalSkillA && canonicalSkillB) {
      if (canonicalSkillA.id === canonicalSkillB.id) {
        return true;
      }

      // Check if one is explicitly in the other's related technologies (NEVER EQUIVALENT)
      const relatedA = RELATED_TECHNOLOGIES_MAP.get(canonicalSkillA.id);
      const relatedB = RELATED_TECHNOLOGIES_MAP.get(canonicalSkillB.id);

      if (
        (relatedA && (relatedA.has(compactB) || relatedA.has(toCompactKey(canonicalSkillB.canonicalName)))) ||
        (relatedB && (relatedB.has(compactA) || relatedB.has(toCompactKey(canonicalSkillA.canonicalName))))
      ) {
        return false;
      }
    }

    // Direct check against known related technologies map
    if (canonicalSkillA) {
      const relA = RELATED_TECHNOLOGIES_MAP.get(canonicalSkillA.id);
      if (relA && (relA.has(compactB) || relA.has(normB))) {
        return false;
      }
    }
    if (canonicalSkillB) {
      const relB = RELATED_TECHNOLOGIES_MAP.get(canonicalSkillB.id);
      if (relB && (relB.has(compactA) || relB.has(normA))) {
        return false;
      }
    }

    // Explicit Negative Safeguard: Java vs JavaScript
    if (
      (compactA === 'java' && compactB.startsWith('javascript')) ||
      (compactB === 'java' && compactA.startsWith('javascript'))
    ) {
      return false;
    }

    // Explicit Negative Safeguard: Migration Strategies (Rehost != Replatform != Refactor)
    const migrationStrategies = ['rehost', 'replatform', 'refactor'];
    if (
      migrationStrategies.includes(compactA) &&
      migrationStrategies.includes(compactB) &&
      compactA !== compactB
    ) {
      return false;
    }

    // Explicit Negative Safeguard: Generic VPN vs AWS VPN
    if (
      (compactA === 'vpn' && compactB === 'awsvpn') ||
      (compactB === 'vpn' && compactA === 'awsvpn')
    ) {
      return false;
    }

    // Explicit Negative Safeguard: General AWS Platform vs AWS Cloud Architecture
    const generalAwsKeys = ['aws', 'amazonwebservices', 'awscloud'];
    const awsArchKeys = ['awscloudarchitecture', 'awsarchitecture'];
    if (
      (generalAwsKeys.includes(compactA) && awsArchKeys.includes(compactB)) ||
      (generalAwsKeys.includes(compactB) && awsArchKeys.includes(compactA))
    ) {
      return false;
    }

    // Explicit Negative Safeguard: OpenAI APIs vs LLMs / OpenAI Organization
    const openaiApiKeys = ['openaiaapis', 'openaiapi', 'openaipis', 'chatgptapi'];
    const llmKeys = ['largelanguagemodels', 'llm', 'llms', 'foundationmodels'];
    if (
      (openaiApiKeys.includes(compactA) && llmKeys.includes(compactB)) ||
      (openaiApiKeys.includes(compactB) && llmKeys.includes(compactA))
    ) {
      return false;
    }
    if (
      (compactA === 'openai' && openaiApiKeys.includes(compactB)) ||
      (compactB === 'openai' && openaiApiKeys.includes(compactA))
    ) {
      return false;
    }

    // Explicit Parent-Child Safeguard: Platform experience does NOT satisfy child service
    const isParentA = canonicalSkillA?.isParentPlatform || this.isParentPlatformName(normA);
    const isParentB = canonicalSkillB?.isParentPlatform || this.isParentPlatformName(normB);

    if (isParentA || isParentB) {
      // One is parent platform; unless the other is also the exact same parent platform, return false
      return Boolean(canonicalSkillA && canonicalSkillB && canonicalSkillA.id === canonicalSkillB.id);
    }

    // Check alias lookup graph
    const aliasIdA = ALIAS_LOOKUP.get(normA) || COMPACT_KEY_MAP.get(compactA);
    const aliasIdB = ALIAS_LOOKUP.get(normB) || COMPACT_KEY_MAP.get(compactB);

    if (aliasIdA && aliasIdB && aliasIdA === aliasIdB) {
      return true;
    }

    return false;
  }

  /**
   * Explicit 11-category relationship classifier between a candidate skill and requirement skill
   */
  static classifyRelationship(candidateSkill: string, requirementSkill: string): SkillRelationshipCategory {
    if (!candidateSkill || !requirementSkill) return 'unrelated_incompatible';
    const normA = normalizeSkillText(candidateSkill);
    const normB = normalizeSkillText(requirementSkill);
    if (normA === normB) return 'exact_equivalence';

    if (this.isParentPlatformName(normA) && this.isChildTechnology(requirementSkill, candidateSkill)) {
      return 'parent_technology';
    }
    if (this.isChildTechnology(candidateSkill, requirementSkill)) {
      return 'child_technology';
    }
    if (this.isTechnicalEvidence(candidateSkill, requirementSkill)) {
      return 'technical_evidence';
    }
    if (this.isAssociatedRole(candidateSkill, requirementSkill)) {
      return 'related_designation';
    }
    if (this.areSkillsEquivalent(candidateSkill, requirementSkill)) {
      const canonA = this.resolveCanonicalSkill(candidateSkill);
      const canonB = this.resolveCanonicalSkill(requirementSkill);
      if (canonA && canonB && canonA.id === canonB.id) {
        const abbrs = (canonB.abbreviationVariants || []).map((a) => toCompactKey(a));
        if (abbrs.includes(toCompactKey(candidateSkill))) return 'acronym_expanded_form';
        const spacings = [
          ...(canonB.spacingVariants || []),
          ...(canonB.commonSpellingVariants || []),
        ].map((s) => toCompactKey(s));
        if (spacings.includes(toCompactKey(candidateSkill))) return 'formatting_spelling_variation';
        return 'exact_equivalence';
      }
      return 'formatting_spelling_variation';
    }
    if (this.isRelatedTechnology(candidateSkill, requirementSkill)) {
      const alts = this.getAcceptableAlternatives(requirementSkill).map((a) => toCompactKey(a));
      if (alts.includes(toCompactKey(candidateSkill))) return 'alternative_product';
      return 'related_competency';
    }
    return 'unrelated_incompatible';
  }

  /**
   * Checks if a skill name represents a parent cloud platform
   */
  private static isParentPlatformName(norm: string): boolean {
    const parentTokens = [
      'amazon web services', 'aws', 'aws cloud',
      'google cloud platform', 'gcp', 'google cloud',
      'microsoft azure', 'azure', 'azure cloud',
      'cloud platform', 'cloud',
    ];
    return parentTokens.includes(norm);
  }

  /**
   * Autonomous self-learning: Learn and register newly discovered skills
   * into persistent MongoDB and live in-memory alias dictionary.
   */
  static async learnSkills(
    skills: Array<{
      name: string;
      domain?: string;
      aliases?: string[];
      relationshipCategory?: SkillRelationshipCategory;
      confidence?: number;
      provenance?: string;
      modelVersion?: string;
      schemaVersion?: string;
      validationStatus?: 'seed_verified' | 'recruiter_verified' | 'ai_unverified' | 'invalidated';
    }>,
    source: 'resume_learning' | 'jd_learning' | 'ai_discovery' | 'recruiter_verified' = 'resume_learning'
  ): Promise<void> {
    if (!skills || skills.length === 0) return;

    for (const item of skills) {
      const canonical = item.name.trim();
      const norm = normalizeSkillText(canonical);
      const compact = toCompactKey(canonical);

      if (norm.length < 2 || norm.length > 60) continue;

      const validationStatus =
        item.validationStatus ||
        (source === 'recruiter_verified'
          ? 'recruiter_verified'
          : source === 'ai_discovery'
          ? 'ai_unverified'
          : 'recruiter_verified');

      // Do not publish unverified AI-generated aliases as globally trusted equivalences in memory
      if (validationStatus !== 'ai_unverified' && validationStatus !== 'invalidated') {
        if (!COMPACT_KEY_MAP.has(compact)) {
          COMPACT_KEY_MAP.set(compact, norm);
        }
        if (!ALIAS_LOOKUP.has(norm)) {
          ALIAS_LOOKUP.set(norm, norm);
        }

        if (item.aliases) {
          for (const a of item.aliases) {
            const aNorm = normalizeSkillText(a);
            const aCompact = toCompactKey(a);
            if (!ALIAS_LOOKUP.has(aNorm)) {
              ALIAS_LOOKUP.set(aNorm, norm);
            }
            if (!COMPACT_KEY_MAP.has(aCompact)) {
              COMPACT_KEY_MAP.set(aCompact, norm);
            }
          }
        }
      }

      // Persist in MongoDB
      try {
        await SkillKnowledgeBase.findOneAndUpdate(
          { normalizedName: norm },
          {
            $setOnInsert: {
              canonicalName: canonical,
              compactKey: compact,
              domain: item.domain || 'it_software',
              source,
              relationshipCategory: item.relationshipCategory || 'exact_equivalence',
              confidence: item.confidence ?? (source === 'ai_discovery' ? 0.75 : 1.0),
              provenance: item.provenance || source,
              modelVersion: item.modelVersion,
              schemaVersion: item.schemaVersion || '3.0.0',
              validationStatus,
              firstSeenAt: new Date(),
            },
            $addToSet: {
              aliases: { $each: (item.aliases || []).map((a) => normalizeSkillText(a)) },
            },
            $inc: { frequency: 1 },
            $set: { lastSeenAt: new Date() },
          },
          { upsert: true, returnDocument: 'after' }
        );
      } catch (err) {
        // Silently ignore duplicate key races
      }
    }
    await UpstashRedisService.bumpNamespaceVersion('tax');
  }

  /**
   * Bounded semantic enrichment for unseen skills during requirement preparation (never during Start Search).
   * Respects free-tier quota and returns an honest incomplete status if AI is unavailable.
   */
  static async enrichUnseenSkills(
    unseenSkills: string[]
  ): Promise<{
    enrichmentStatus: 'complete' | 'incomplete_quota_or_unavailable';
    enrichments: Array<{
      skill: string;
      synonyms: string[];
      relatedCompetencies: string[];
      alternativeProducts: string[];
      relatedDesignations: string[];
    }>;
  }> {
    const clean = Array.from(new Set(unseenSkills.map((s) => s.trim()).filter((s) => s.length >= 2))).slice(0, 10);
    if (clean.length === 0) {
      return { enrichmentStatus: 'complete', enrichments: [] };
    }

    try {
      const { AIFactory } = await import('./ai/aiFactory.js');
      const prompt = `Return a strict JSON array for these skills/competencies (IT or non-IT). For each item provide ONLY verified synonyms, relatedCompetencies, alternativeProducts, and relatedDesignations (no hallucinated unrelated tools):\nSkills: ${JSON.stringify(clean)}\nSchema: [{"skill":string,"synonyms":string[],"relatedCompetencies":string[],"alternativeProducts":string[],"relatedDesignations":string[]}]`;
      const res = await AIFactory.executeWithProviderDetails<any[]>(
        async (provider) => {
          const raw = await provider.generateJSON<any>(prompt, 'Return valid JSON array only.', {
            temperature: 0.1,
          });
          return Array.isArray(raw) ? raw : Array.isArray(raw?.skills) ? raw.skills : [];
        },
        'Unseen Skill Enrichment'
      );

      const list = Array.isArray(res.result) ? res.result : [];
      const modelUsed = res.modelName || res.providerName || 'llm';
      for (const item of list) {
        if (!item?.skill) continue;
        await this.learnSkills(
          [
            {
              name: String(item.skill),
              aliases: Array.isArray(item.synonyms) ? item.synonyms.map(String).slice(0, 8) : [],
              relationshipCategory: 'exact_equivalence',
              confidence: 0.78,
              provenance: 'bounded_ai_skill_enrichment',
              modelVersion: modelUsed,
              schemaVersion: '3.0.0',
              validationStatus: 'ai_unverified',
            },
          ],
          'ai_discovery'
        );
      }
      return {
        enrichmentStatus: 'complete',
        enrichments: list.map((item: any) => ({
          skill: String(item.skill || ''),
          synonyms: Array.isArray(item.synonyms) ? item.synonyms.map(String) : [],
          relatedCompetencies: Array.isArray(item.relatedCompetencies) ? item.relatedCompetencies.map(String) : [],
          alternativeProducts: Array.isArray(item.alternativeProducts) ? item.alternativeProducts.map(String) : [],
          relatedDesignations: Array.isArray(item.relatedDesignations) ? item.relatedDesignations.map(String) : [],
        })),
      };
    } catch {
      return {
        enrichmentStatus: 'incomplete_quota_or_unavailable',
        enrichments: [],
      };
    }
  }

  /**
   * Synchronize in-memory dictionary with persistent MongoDB knowledge base on startup
   */
  static async syncWithDatabase(): Promise<number> {
    try {
      const records = await SkillKnowledgeBase.find({}).lean();
      for (const rec of records) {
        const canonical = rec.normalizedName;
        const compact = rec.compactKey || toCompactKey(rec.canonicalName);

        if (!COMPACT_KEY_MAP.has(compact)) {
          COMPACT_KEY_MAP.set(compact, canonical);
        }
        if (!ALIAS_LOOKUP.has(canonical)) {
          ALIAS_LOOKUP.set(canonical, canonical);
        }

        if (rec.aliases && Array.isArray(rec.aliases)) {
          for (const alias of rec.aliases) {
            const aNorm = normalizeSkillText(alias);
            const aCompact = toCompactKey(alias);
            if (!ALIAS_LOOKUP.has(aNorm)) {
              ALIAS_LOOKUP.set(aNorm, canonical);
            }
            if (!COMPACT_KEY_MAP.has(aCompact)) {
              COMPACT_KEY_MAP.set(aCompact, canonical);
            }
          }
        }
      }
      return records.length;
    } catch (err) {
      return 0;
    }
  }

  /**
   * Returns all known aliases/synonyms/spacing variants for a given skill
   */
  static getSynonyms(skillName: string): string[] {
    const canonicalDef = this.resolveCanonicalSkill(skillName);
    if (canonicalDef) {
      const results = new Set<string>([
        canonicalDef.canonicalName,
        ...canonicalDef.exactSynonyms,
        ...canonicalDef.spacingVariants,
        ...canonicalDef.abbreviationVariants,
      ]);
      return Array.from(results);
    }

    const norm = normalizeSkillText(skillName);
    const compact = toCompactKey(skillName);
    const canonicalId = ALIAS_LOOKUP.get(norm) || COMPACT_KEY_MAP.get(compact) || norm;
    const synonyms = new Set<string>([skillName]);

    for (const [alias, root] of ALIAS_LOOKUP.entries()) {
      if (root === canonicalId) {
        synonyms.add(alias);
      }
    }

    return Array.from(synonyms);
  }

  /**
   * Returns known alternate designations/roles for a job title without unsafe substring collisions
   * (e.g., "Blue Prism Developer" must NOT map to generic "Software Engineer" / "SDE").
   */
  static getDesignationSynonyms(title: string): string[] {
    if (!title) return [];
    const norm = normalizeSkillText(title);
    const titleWords = norm.split(/\s+/).filter(Boolean);

    // First pass: exact normalized match in DESIGNATION_SYNONYMS
    for (const [canonical, alternates] of Object.entries(DESIGNATION_SYNONYMS)) {
      const normCanonical = normalizeSkillText(canonical);
      const allNorm = [normCanonical, ...alternates.map((a) => normalizeSkillText(a))];
      if (allNorm.some((a) => a === norm)) {
        return Array.from(new Set([canonical, ...alternates]));
      }
    }

    // Second pass: safe token-boundary match only when no specialized platform/domain prefix is lost
    const specializedPrefixes = /\b(blue\s*prism|uipath|automation\s*anywhere|rpa|sap|salesforce|servicenow|workday|pega|saviynt|oracle|dynamics|power\s*bi|tableau|snowflake|databricks|aws|azure|gcp|kubernetes|devops|sre|qa|sdet|test|security|cyber|network|infra|system|sysadmin)\b/i;
    const hasSpecializedPrefix = specializedPrefixes.test(norm);

    if (!hasSpecializedPrefix) {
      for (const [canonical, alternates] of Object.entries(DESIGNATION_SYNONYMS)) {
        const normCanonical = normalizeSkillText(canonical);
        const allNorm = [normCanonical, ...alternates.map((a) => normalizeSkillText(a))];
        if (allNorm.some((a) => a.split(/\s+/).length >= 2 && (norm.includes(a) || a.includes(norm)))) {
          return Array.from(new Set([canonical, ...alternates]));
        }
      }
    }

    const dynamic: string[] = [title];
    if (/\bblue\s*prism\b/i.test(title)) {
      dynamic.push('Blue Prism Developer', 'Blue Prism Consultant', 'RPA Developer (Blue Prism)');
      return Array.from(new Set(dynamic));
    }

    const isSoftwareDevTitle =
      /\b(software|backend|frontend|full[\s-]*stack|web|mobile|ios|android|java|python|node|react|angular|dotnet|\.net|golang|ruby|php|application)\b/i.test(title) &&
      !/\b(support|network|system|infra|devops|cloud|security|qa|test|sdet|data|ml|ai|mechanical|civil|electrical|hardware|field|sales|site\s+reliability|blue\s*prism|rpa|sap)\b/i.test(title);
    if (norm.includes('developer') && isSoftwareDevTitle) {
      dynamic.push(title.replace(/\bdeveloper\b/i, 'Software Engineer'));
      dynamic.push(title.replace(/\bdeveloper\b/i, 'Engineer'));
    } else if (norm.includes('engineer') && isSoftwareDevTitle) {
      dynamic.push(title.replace(/\bengineer\b/i, 'Developer'));
    }

    // Universal specialization-preserving rearrangement for "Role – Tech1 with Tech2" / "Role - Tech"
    const splitMatch = title.match(/^(Senior|Sr\.?|Lead|Principal|Junior|Jr\.?)?\s*([^-–—]+?)\s*[-–—]\s*(.+)$/i);
    if (splitMatch && isSoftwareDevTitle) {
      const seniority = splitMatch[1] ? `${splitMatch[1].replace(/\.$/, '')} ` : '';
      const spec = splitMatch[3].replace(/\bwith\b/gi, ' ').replace(/\s+/g, ' ').trim();
      if (spec.length >= 2 && spec.length <= 45) {
        dynamic.push(`${seniority}${spec} Engineer`.trim());
        dynamic.push(`${seniority}${spec} Developer`.trim());
      }
    }

    // Universal non-IT role-suffix equivalence preserving domain prefix
    if (!hasSpecializedPrefix && !isSoftwareDevTitle && titleWords.length >= 2 && titleWords.length <= 5) {
      if (/\bexecutive\b/i.test(title)) {
        dynamic.push(title.replace(/\bexecutive\b/i, 'Specialist'));
      } else if (/\bspecialist\b/i.test(title)) {
        dynamic.push(title.replace(/\bspecialist\b/i, 'Executive'));
      }
    }

    return Array.from(new Set(dynamic));
  }

  /**
   * Check if candidate's designation matches requirement title or any alternate designations
   */
  static areDesignationsEquivalent(
    candTitle: string,
    reqTitle: string,
    customAlternates: string[] = []
  ): boolean {
    if (!candTitle || !reqTitle) return false;

    const normCand = normalizeSkillText(candTitle);
    const normReq = normalizeSkillText(reqTitle);

    if (normCand === normReq) return true;
    if (toCompactKey(candTitle) === toCompactKey(reqTitle)) return true;

    for (const alt of customAlternates) {
      const normAlt = normalizeSkillText(alt);
      if (normCand === normAlt || normCand.includes(normAlt) || normAlt.includes(normCand)) {
        return true;
      }
    }

    const knownAlternates = this.getDesignationSynonyms(reqTitle);
    for (const alt of knownAlternates) {
      const normAlt = normalizeSkillText(alt);
      if (normCand === normAlt || normCand.includes(normAlt) || normAlt.includes(normCand)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Get parent technology platform for a child service
   */
  static getParentTechnology(skillName: string): string | null {
    const canonical = this.resolveCanonicalSkill(skillName);
    if (canonical && canonical.parentTechnology) {
      return canonical.parentTechnology;
    }
    const compact = toCompactKey(skillName);
    for (const [parentCompact, childSet] of PARENT_CHILD_MAP.entries()) {
      if (childSet.has(compact)) {
        return parentCompact;
      }
    }
    return null;
  }

  /**
   * Verify if a skill is a child service of a parent platform
   */
  static isChildTechnology(childSkill: string, parentSkill: string): boolean {
    if (!childSkill || !parentSkill) return false;
    const parentCompact = toCompactKey(parentSkill);
    const childCompact = toCompactKey(childSkill);

    const childSet = PARENT_CHILD_MAP.get(parentCompact);
    if (childSet && childSet.has(childCompact)) {
      return true;
    }
    return false;
  }

  /**
   * Get known acceptable OR alternatives for a technology
   */
  static getAcceptableAlternatives(skillName: string): string[] {
    if (!skillName) return [];
    const norm = normalizeSkillText(skillName);
    for (const [key, alts] of Object.entries(ACCEPTABLE_OR_ALTERNATIVES)) {
      if (normalizeSkillText(key) === norm || toCompactKey(key) === toCompactKey(skillName)) {
        return alts;
      }
    }
    return [];
  }
}
