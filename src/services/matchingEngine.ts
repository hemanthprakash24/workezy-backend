import { JobRequirement, IJobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill, IJobRequirementSkill } from '../models/JobRequirementSkill.js';
import { Candidate, ICandidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateMatch, ICandidateMatch, ISkillMatchItem } from '../models/CandidateMatch.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';
import { SkillKnowledgeService } from './skillKnowledgeService.js';
import { agencySharingFilter } from './candidateSharingConsent.js';
import { parseBooleanQuery, evaluateBooleanAst } from './booleanQueryParser.js';


function formatMonthsLabel(totalMonths: number): string {
  const yrs = Math.floor(totalMonths / 12);
  const mos = totalMonths % 12;
  if (yrs > 0 && mos > 0) return `${yrs} yr${yrs > 1 ? 's' : ''} ${mos} mo${mos > 1 ? 's' : ''}`;
  if (yrs > 0) return `${yrs} yr${yrs > 1 ? 's' : ''}`;
  return `${mos} mo${mos !== 1 ? 's' : ''}`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function categoryRank(cat?: string): number {
  if (cat === 'current_project') return 3;
  if (cat === 'previous_project') return 2;
  if (cat === 'general_skills') return 1;
  return 0;
}

function strengthRank(str?: string): number {
  if (str === EVIDENCE_STRENGTH.STRONG) return 3;
  if (str === EVIDENCE_STRENGTH.PARTIAL) return 2;
  if (str === EVIDENCE_STRENGTH.WEAK) return 1;
  return 0;
}

/**
 * Order-invariant best-evidence selector across all matching candidate skill aliases.
 * Prevents first-match short-circuiting when a weak alias precedes a strong current-project alias.
 */
type EvidenceCandidate = { skillName: string; category?: string; evidenceStrength?: string; yearsExperience?: number; yearsOfExperience?: number };
type EvidenceRequirement = { matchRule: string; minYearsExperience?: number };

// Eligibility precedes preference. A prior-project record can satisfy a current-or-previous
// gate even if an exact alias in the current project has no verified duration.
function evidenceMeetsRequirement(candidate: EvidenceCandidate, requirement: EvidenceRequirement): boolean {
  const isCurrent = candidate.category === 'current_project';
  const isPrevious = candidate.category === 'previous_project';
  const years = Number(candidate.yearsExperience ?? candidate.yearsOfExperience ?? 0);
  const minYears = Number(requirement.minYearsExperience || 0);
  const durationVerified = minYears <= 0 || (Number.isFinite(years) && Math.max(0, Math.round(years * 12)) >= Math.round(minYears * 12));
  if (requirement.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT) return isCurrent && candidate.evidenceStrength !== EVIDENCE_STRENGTH.MISSING && durationVerified;
  if (requirement.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS || requirement.matchRule === MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS) return (isCurrent || isPrevious) && candidate.evidenceStrength !== EVIDENCE_STRENGTH.MISSING && durationVerified;
  return true;
}
function selectBestCandidateSkill<T extends EvidenceCandidate>(
  matches: T[], requirement?: EvidenceRequirement
): T | null {
  if (!matches || matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  return [...matches].sort((a, b) => {
    if (requirement) {
      const eligibilityDiff = Number(evidenceMeetsRequirement(b, requirement)) - Number(evidenceMeetsRequirement(a, requirement));
      if (eligibilityDiff !== 0) return eligibilityDiff;
    }
    const catDiff = categoryRank(b.category) - categoryRank(a.category);
    if (catDiff !== 0) return catDiff;
    const strDiff = strengthRank(b.evidenceStrength) - strengthRank(a.evidenceStrength);
    if (strDiff !== 0) return strDiff;
    const expDiff = Number(b.yearsExperience ?? b.yearsOfExperience ?? 0) - Number(a.yearsExperience ?? a.yearsOfExperience ?? 0);
    if (expDiff !== 0) return expDiff;
    return String(a.skillName || '').localeCompare(String(b.skillName || ''));
  })[0];
}

/**
 * Phrase-aware, negation-safe raw resume discovery check.
 * Never splits multi-word phrases into independent OR tokens and never treats negated mentions as matches.
 */
function findPhraseInRawResume(rawText: string, phrases: string[]): string | null {
  if (!rawText || !rawText.trim()) return null;
  const negationPrefix = /\b(?:no|without|lack|lacks|lacking|not|never|zero)\s+(?:hands-on\s+)?(?:experience|knowledge|exposure|familiarity|skills?|proficiency)?\s*(?:in|with|of|on)?\s*$/i;
  for (const phrase of phrases) {
    const clean = String(phrase || '').trim();
    if (clean.length < 2) continue;
    const pattern = new RegExp(`(^|[^a-zA-Z0-9+#.])(${escapeRegExp(clean)})(?=$|[^a-zA-Z0-9+#.])`, 'gi');
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(rawText)) !== null) {
      const startIdx = m.index + (m[1] ? m[1].length : 0);
      const preceding = rawText.slice(Math.max(0, startIdx - 50), startIdx);
      if (!negationPrefix.test(preceding)) {
        return m[2];
      }
    }
  }
  return null;
}

export class MatchingEngine {
  /**
   * Pure skill matching evaluation against recruiter rules
   */
  static evaluateSkillMatchItems(
    candSkills: Array<{
      skillName: string;
      category?: string;
      evidenceStrength?: string;
      yearsExperience?: number;
      responsibilityEvidence?: string[];
    }>,
    reqSkills: Array<{
      skillName: string;
      weight?: number;
      matchRule: string;
      minYearsExperience?: number;
      synonyms?: string[];
      groupType?: 'single' | 'or_alternative' | 'and_composite';
      groupId?: string;
      acceptableAlternatives?: string[];
      compositeSkills?: string[];
      parentSkill?: string;
      recommendedPriority?: string;
      recruiterConfirmedPriority?: string;
      allowTechnicalEvidenceToSatisfyMandatory?: boolean;
    }>,
    options?: {
      allowTechnicalEvidenceToSatisfyMandatory?: boolean;
      resumeTextRaw?: string;
    }
  ): {
    totalWeight: number;
    earnedWeight: number;
    mandatoryPassed: boolean;
    skillMatches: ISkillMatchItem[];
    explanationParts: string[];
    skillScorePercent: number;
  } {
    let totalWeight = 0;
    let earnedWeight = 0;
    let mandatoryPassed = true;
    const skillMatches: ISkillMatchItem[] = [];
    const explanationParts: string[] = [];

    const reqCanonicalSet = new Set(
      reqSkills.map((rs) => SkillKnowledgeService.normalize(rs.skillName || '')).filter(Boolean)
    );
    const seenCanonicalSkills = new Set<string>();
    const childBoostByParent = new Map<string, number>();

    // Evaluate each requirement skill against candidate's project evidence
    for (const reqSkill of reqSkills) {
      const canonicalKey = SkillKnowledgeService.normalize(reqSkill.skillName || '');
      const parentKey = reqSkill.parentSkill
        ? SkillKnowledgeService.normalize(reqSkill.parentSkill)
        : '';
      const isSupportingChild =
        !String(reqSkill.matchRule || '').startsWith('mandatory') &&
        (reqSkill.recruiterConfirmedPriority === 'supporting' ||
          (!reqSkill.recruiterConfirmedPriority && reqSkill.recommendedPriority === 'supporting'));
      const isGroupedChild =
        Boolean(parentKey) &&
        parentKey !== canonicalKey &&
        reqCanonicalSet.has(parentKey) &&
        isSupportingChild;
      const isDuplicateCanonical = Boolean(canonicalKey) && seenCanonicalSkills.has(canonicalKey);
      if (canonicalKey) seenCanonicalSkills.add(canonicalKey);

      const weight = reqSkill.weight || 5;
      if (!isGroupedChild && !isDuplicateCanonical) {
        totalWeight += weight;
      }

      const groupType = reqSkill.groupType || (reqSkill.acceptableAlternatives && reqSkill.acceptableAlternatives.length > 0 ? 'or_alternative' : 'single');
      let matchedCandSkill: any = null;
      let matchedAlternativeName: string | undefined = undefined;
      let isTechnicalEvidenceMatch = false;

      // 1. Primary Skill / Automatic Backend Synonyms Match (zero LLM calls at scoring time)
      const autoExpandedSynonyms = Array.from(
        new Set([
          ...(Array.isArray(reqSkill.synonyms) ? reqSkill.synonyms : []),
          ...SkillKnowledgeService.getSynonyms(reqSkill.skillName),
        ])
      );
      const primaryMatches = candSkills.filter((cs) => {
        if (SkillKnowledgeService.areSkillsEquivalent(cs.skillName, reqSkill.skillName)) {
          return true;
        }
        for (const syn of autoExpandedSynonyms) {
          if (SkillKnowledgeService.areSkillsEquivalent(cs.skillName, syn)) {
            return true;
          }
        }
        return false;
      });
      matchedCandSkill = selectBestCandidateSkill(primaryMatches, reqSkill);

      let isOrAlternativeMatch = false;
      let relationshipType = 'unrelated_incompatible';
      let evidenceSource: 'structured_skill' | 'technical_evidence' | 'raw_resume_mention' | 'missing' = 'missing';

      if (matchedCandSkill) {
        matchedAlternativeName = matchedCandSkill.skillName;
        relationshipType = SkillKnowledgeService.classifyRelationship(matchedCandSkill.skillName, reqSkill.skillName);
        evidenceSource = 'structured_skill';
      }
      if ((!matchedCandSkill || !evidenceMeetsRequirement(matchedCandSkill, reqSkill)) &&
        (groupType === 'or_alternative' || (reqSkill.acceptableAlternatives && reqSkill.acceptableAlternatives.length > 0)) &&
        reqSkill.acceptableAlternatives &&
        reqSkill.acceptableAlternatives.length > 0
      ) {
        // 2. OR-Alternative Evaluation: evaluate strictly recruiter-approved alternatives
        // Unapproved alternatives must never match automatically without recruiter authorization
        const alternatives = reqSkill.acceptableAlternatives;
        const altCandidates: any[] = [];

        for (const alt of alternatives) {
          const altMatches = candSkills.filter((cs) => {
            return (
              SkillKnowledgeService.areSkillsEquivalent(cs.skillName, alt) ||
              cs.skillName.toLowerCase() === alt.toLowerCase()
            );
          });
          altCandidates.push(...altMatches);
        }
        const bestAlt = selectBestCandidateSkill(altCandidates, reqSkill);
        if (bestAlt && (!matchedCandSkill || evidenceMeetsRequirement(bestAlt, reqSkill))) {
          matchedCandSkill = bestAlt;
          matchedAlternativeName = bestAlt.skillName;
          isOrAlternativeMatch = true;
          relationshipType = 'alternative_product';
          evidenceSource = 'structured_skill';
        }
      }

      // 3. Technical Component Evidence Evaluation:
      // If exact skill was not directly matched, check if candidate possesses recognized sub-components/tools
      // (e.g. Blue Prism Control Room, Process Studio, Object Studio for Blue Prism)
      if (!matchedCandSkill) {
        const techMatches = candSkills.filter((cs) => {
          return SkillKnowledgeService.isTechnicalEvidence(cs.skillName, reqSkill.skillName);
        });
        const techMatch = selectBestCandidateSkill(techMatches, reqSkill);

        if (techMatch) {
          matchedCandSkill = techMatch;
          matchedAlternativeName = techMatch.skillName;
          isTechnicalEvidenceMatch = true;
          relationshipType = 'technical_evidence';
          evidenceSource = 'technical_evidence';
        }
      }

      // 3. AND-Composite Skill Evaluation (e.g. Java AND Spring Boot)
      let compositeDeficit = false;
      let missingComposites: string[] = [];
      if (groupType === 'and_composite' && reqSkill.compositeSkills && reqSkill.compositeSkills.length > 0) {
        const requiredComposites = reqSkill.compositeSkills;
        const matchedComps: any[] = [];
        for (const comp of requiredComposites) {
          const compFound = selectBestCandidateSkill(
            candSkills.filter((cs) => SkillKnowledgeService.areSkillsEquivalent(cs.skillName, comp)), reqSkill
          );
          // Every AND component must independently satisfy the requested evidence scope and duration.
          if (!compFound || !evidenceMeetsRequirement(compFound, reqSkill)) {
            compositeDeficit = true;
            missingComposites.push(comp);
          } else {
            matchedComps.push(compFound);
          }
        }
        if (!compositeDeficit && matchedComps.length > 0) {
          // Report conservative evidence for the entire AND group rather than the strongest component.
          matchedCandSkill = [...matchedComps].sort((a,b)=>strengthRank(a.evidenceStrength)-strengthRank(b.evidenceStrength) || categoryRank(a.category)-categoryRank(b.category) || Number(a.yearsExperience??a.yearsOfExperience??0)-Number(b.yearsExperience??b.yearsOfExperience??0))[0];
          matchedAlternativeName = reqSkill.skillName;
          relationshipType = 'exact_equivalence';
          evidenceSource = 'structured_skill';
        }
      }

      let ruleSatisfied = false;
      let contribution = 0;
      let candidateCategory: string | undefined = undefined;
      let evidenceStrength: any = EVIDENCE_STRENGTH.MISSING;
      let candExpYears = 0;
      let demonstratedResponsibilities: string[] = [];
      let reason = '';

      if (matchedCandSkill && !compositeDeficit) {
        candidateCategory = matchedCandSkill.category;
        evidenceStrength = matchedCandSkill.evidenceStrength || EVIDENCE_STRENGTH.PARTIAL;
        candExpYears = matchedCandSkill.yearsExperience ?? (matchedCandSkill as any).yearsOfExperience ?? 0;
        demonstratedResponsibilities = matchedCandSkill.responsibilityEvidence || [];

        // Architecture Evidence Verification: Verify architecture-specific actions
        const isArchitectureRequirement =
          reqSkill.skillName.toLowerCase().includes('cloud architecture') ||
          reqSkill.skillName.toLowerCase().includes('solutions architecture') ||
          reqSkill.skillName.toLowerCase().includes('infrastructure architecture');

        let archEvidenceNote = '';
        if (isArchitectureRequirement) {
          const allEvidenceSnippets = [
            ...(demonstratedResponsibilities || []),
            ...((matchedCandSkill as any).projectEvidence || []),
          ];

          const hasArchitectureEvidence = allEvidenceSnippets.some((snippet) =>
            /\b(design(ed|ing)?|architect(ed|ing|ure)?|infrastructure\s+assessment|dependency\s+mapping|scalab(le|ility)|security\s+decisions?|cost\s+optimiz(ed|ation|ing)|well-architected|high\s+availability|fault\s+toleran(t|ce))\b/i.test(snippet)
          );

          if (allEvidenceSnippets.length > 0 && !hasArchitectureEvidence) {
            evidenceStrength = EVIDENCE_STRENGTH.PARTIAL;
            archEvidenceNote = ' (General platform experience verified; lacks explicit architecture design or cost optimization evidence)';
          }
        }

        let techEvidenceNote = '';
        if (isTechnicalEvidenceMatch) {
          evidenceStrength = EVIDENCE_STRENGTH.PARTIAL;
          techEvidenceNote = ` (Matched via technical component evidence: '${matchedCandSkill.skillName}'; partial evidence credit awarded)`;
        }

        const altNote =
          matchedAlternativeName && matchedAlternativeName.toLowerCase() !== reqSkill.skillName.toLowerCase()
            ? isOrAlternativeMatch
              ? ` (matched acceptable OR-alternative: ${matchedAlternativeName})`
              : ` (matched via alias: ${matchedAlternativeName})`
            : '';

        const allowTechForMandatory = Boolean(
          reqSkill.allowTechnicalEvidenceToSatisfyMandatory ??
          options?.allowTechnicalEvidenceToSatisfyMandatory ??
          false
        );

        const reqMinYears = Number(reqSkill.minYearsExperience || 0);
        const reqMinMonths = reqMinYears > 0 ? Math.round(reqMinYears * 12) : 0;
        const candExpMonths = Math.max(0, Math.round(Number(candExpYears || 0) * 12));
        const hasSufficientExp = reqMinMonths === 0 || candExpMonths >= reqMinMonths;

        // Evaluate according to recruiter-defined match rule:
        switch (reqSkill.matchRule) {
          case MATCH_RULES.MANDATORY_CURRENT_PROJECT:
            if (candidateCategory === 'current_project' && evidenceStrength !== EVIDENCE_STRENGTH.MISSING) {
              if (isTechnicalEvidenceMatch && !allowTechForMandatory) {
                // Technical component evidence contributes partial score, but does NOT satisfy mandatory gate by default
                ruleSatisfied = false;
                mandatoryPassed = false;
                contribution = weight * 0.8;
                reason = `Mandatory requirement for '${reqSkill.skillName}' not satisfied by exact skill. Candidate demonstrated technical component evidence '${matchedCandSkill.skillName}' (partial evidence credit awarded), but technical evidence is not configured to satisfy this mandatory gate.`;
              } else if (!hasSufficientExp) {
                ruleSatisfied = false;
                mandatoryPassed = false;
                contribution = 0;
                reason =
                  candExpMonths === 0
                    ? `Mandatory '${reqSkill.skillName}' experience requires ${formatMonthsLabel(reqMinMonths)}, but project dates/duration are missing or unverified${altNote}.`
                    : `Insufficient mandatory '${reqSkill.skillName}' experience: demonstrated ${formatMonthsLabel(candExpMonths)}, requires at least ${formatMonthsLabel(reqMinMonths)}${altNote}.`;
              } else {
                ruleSatisfied = true;
                const strengthMultiplier = isTechnicalEvidenceMatch
                  ? 0.8
                  : evidenceStrength === EVIDENCE_STRENGTH.STRONG
                  ? 1.0
                  : 0.8;
                contribution = weight * strengthMultiplier;
                reason = `Current project requirement satisfied with ${evidenceStrength} responsibility evidence${altNote}${archEvidenceNote}${techEvidenceNote}.`;
              }
            } else {
              ruleSatisfied = false;
              mandatoryPassed = false;
              contribution = 0;
              reason = candidateCategory === 'previous_project'
                ? `Mandatory current project experience required, but candidate only demonstrated this in previous projects${altNote}.`
                : `Mandatory current project experience required, but candidate only has general/unsubstantiated knowledge${altNote}.`;
            }
            break;

          case MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS:
            if (['current_project', 'previous_project'].includes(candidateCategory!) && evidenceStrength !== EVIDENCE_STRENGTH.MISSING) {
              if (isTechnicalEvidenceMatch && !allowTechForMandatory) {
                // Technical component evidence contributes partial score, but does NOT satisfy mandatory gate by default
                ruleSatisfied = false;
                mandatoryPassed = false;
                contribution = weight * 0.8;
                reason = `Mandatory requirement for '${reqSkill.skillName}' not satisfied by exact skill. Candidate demonstrated technical component evidence '${matchedCandSkill.skillName}' (partial evidence credit awarded), but technical evidence is not configured to satisfy this mandatory gate.`;
              } else if (!hasSufficientExp) {
                ruleSatisfied = false;
                mandatoryPassed = false;
                contribution = 0;
                reason =
                  candExpMonths === 0
                    ? `Mandatory '${reqSkill.skillName}' experience requires ${formatMonthsLabel(reqMinMonths)}, but project dates/duration are missing or unverified${altNote}.`
                    : `Insufficient mandatory '${reqSkill.skillName}' experience: demonstrated ${formatMonthsLabel(candExpMonths)}, requires at least ${formatMonthsLabel(reqMinMonths)}${altNote}.`;
              } else {
                ruleSatisfied = true;
                const multiplier = isTechnicalEvidenceMatch ? 0.8 : (evidenceStrength === EVIDENCE_STRENGTH.STRONG ? 1.0 : 0.85);
                contribution = weight * multiplier;
                reason = `Project experience verified (${candidateCategory}) with ${evidenceStrength} evidence${altNote}${techEvidenceNote}.`;
              }
            } else {
              ruleSatisfied = false;
              mandatoryPassed = false;
              contribution = 0;
              reason = `Mandatory project experience not satisfied (appears only in general skills or missing)${altNote}.`;
            }
            break;

          case MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS:
            if (candidateCategory === 'current_project') {
              ruleSatisfied = hasSufficientExp;
              const prefMultiplier = (isTechnicalEvidenceMatch ? 0.8 : 1.0) * (hasSufficientExp ? 1.0 : Math.max(0.25, candExpMonths / Math.max(1, reqMinMonths)));
              contribution = weight * prefMultiplier;
              reason = hasSufficientExp
                ? `Preferred skill present in current project (${evidenceStrength} evidence)${altNote}${techEvidenceNote}.`
                : `Preferred skill in current project (${formatMonthsLabel(candExpMonths)}), below preferred ${formatMonthsLabel(reqMinMonths)}${altNote}.`;
            } else if (candidateCategory === 'previous_project') {
              ruleSatisfied = hasSufficientExp;
              const prefMultiplier = (isTechnicalEvidenceMatch ? 0.7 : 0.85) * (hasSufficientExp ? 1.0 : Math.max(0.25, candExpMonths / Math.max(1, reqMinMonths)));
              contribution = weight * prefMultiplier;
              reason = hasSufficientExp
                ? `Preferred skill present in previous project (${evidenceStrength} evidence)${altNote}${techEvidenceNote}.`
                : `Preferred skill in previous project (${formatMonthsLabel(candExpMonths)}), below preferred ${formatMonthsLabel(reqMinMonths)}${altNote}.`;
            } else if (candidateCategory === 'general') {
              ruleSatisfied = true;
              contribution = weight * 0.4;
              reason = `Skill present in general skills list without direct project linkage${altNote}${techEvidenceNote}.`;
            } else {
              ruleSatisfied = false;
              contribution = 0;
              reason = 'Skill not detected in candidate profile.';
            }
            break;

          case MATCH_RULES.ADDITIONAL_GENERAL:
            if (matchedCandSkill) {
              ruleSatisfied = true;
              contribution = weight * 1.0;
              reason = `Additional skill present in profile (${candidateCategory})${altNote}.`;
            } else {
              ruleSatisfied = false;
              contribution = 0;
              reason = 'Additional skill not mentioned.';
            }
            break;
        }
      } else if (compositeDeficit) {
        ruleSatisfied = false;
        if (
          reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT ||
          reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS
        ) {
          mandatoryPassed = false;
        }
        reason = `Composite AND requirement partially unsatisfied. Missing required components: ${missingComposites.join(', ')} (absent or insufficient project evidence).`;
      } else {
        // 4. Phrase-aware, negation-safe raw resume discovery fallback (never satisfies mandatory rules)
        const rawResumeHit =
          options?.resumeTextRaw && !compositeDeficit
            ? findPhraseInRawResume(options.resumeTextRaw, [reqSkill.skillName, ...autoExpandedSynonyms])
            : null;

        if (rawResumeHit) {
          matchedAlternativeName = rawResumeHit;
          evidenceSource = 'raw_resume_mention';
          relationshipType = SkillKnowledgeService.classifyRelationship(rawResumeHit, reqSkill.skillName);
          evidenceStrength = EVIDENCE_STRENGTH.WEAK;
          candidateCategory = 'general_skills';
          ruleSatisfied = false;
          if (
            reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT ||
            reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS
          ) {
            mandatoryPassed = false;
            contribution = 0;
            reason = `Unverified raw resume mention '${rawResumeHit}' found for mandatory '${reqSkill.skillName}', but does not establish project evidence or mandatory compliance.`;
          } else {
            contribution = weight * 0.25;
            reason = `Unverified mention '${rawResumeHit}' discovered in raw resume text (weak discovery signal; no project duration).`;
          }
        } else {
          // Skill completely missing
          ruleSatisfied = false;
          if (
            reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_PROJECT ||
            reqSkill.matchRule === MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS
          ) {
            mandatoryPassed = false;
            const hasGeneralPlatform = candSkills.some((cs) => {
              const norm = cs.skillName.toLowerCase();
              return norm === 'aws' || norm === 'amazon web services' || norm === 'aws cloud';
            });
            // Check if candidate has a related technology that was not approved as an alternative
            const candidateHasRelated = candSkills.find((cs) =>
              SkillKnowledgeService.isRelatedTechnology(cs.skillName, reqSkill.skillName)
            );

            if (
              hasGeneralPlatform &&
              (reqSkill.skillName.toLowerCase().includes('cloud architecture') ||
                reqSkill.skillName.toLowerCase().includes('solutions architecture'))
            ) {
              reason = `Mandatory requirement for '${reqSkill.skillName}' not satisfied. General AWS platform experience alone does not prove Cloud Architecture experience (requires architecture design, dependency mapping, scalability, or cost optimization responsibilities).`;
            } else if (candidateHasRelated) {
              reason = `Mandatory requirement for '${reqSkill.skillName}' not satisfied. Candidate possesses related technology '${candidateHasRelated.skillName}', which is not approved as an equivalent without recruiter authorization.`;
            } else {
              reason = `Mandatory requirement for '${reqSkill.skillName}' completely absent from candidate profile.`;
            }
          } else {
            reason = `Skill '${reqSkill.skillName}' not found.`;
          }
        }
      }

      let effectiveContribution = contribution;
      let effectiveReason = reason;
      if (isGroupedChild) {
        if (contribution > 0 && parentKey) {
          const prevBest = childBoostByParent.get(parentKey) || 0;
          childBoostByParent.set(parentKey, Math.max(prevBest, contribution));
        }
        effectiveContribution = 0;
        effectiveReason = `${reason} (Grouped under parent competency '${reqSkill.parentSkill}'; no duplicate score inflation.)`;
      } else if (isDuplicateCanonical) {
        effectiveContribution = 0;
        effectiveReason = `${reason} (Equivalent competency already scored; no duplicate score inflation.)`;
      } else {
        earnedWeight += contribution;
      }

      skillMatches.push({
        skillName: reqSkill.skillName,
        rule: reqSkill.matchRule,
        ruleSatisfied,
        candidateCategory,
        evidenceStrength,
        candidateExperienceYears: candExpYears,
        demonstratedResponsibilities,
        scoreContribution: Math.round(effectiveContribution * 10) / 10,
        reason: effectiveReason,
        matchedAlternative: matchedAlternativeName,
        actualCandidateKeyword: matchedAlternativeName,
        relationshipType,
        evidenceSource,
        groupType,
      });

      explanationParts.push(`${reqSkill.skillName}: ${effectiveReason}`);
    }

    // Credit parent competency once (capped at 0.5x parent weight) if parent itself scored 0 but child evidence matched
    if (childBoostByParent.size > 0) {
      for (const sm of skillMatches) {
        const smKey = SkillKnowledgeService.normalize(sm.skillName || '');
        const bestChild = childBoostByParent.get(smKey);
        if (bestChild && sm.scoreContribution === 0) {
          const parentReq = reqSkills.find(
            (rs) => SkillKnowledgeService.normalize(rs.skillName || '') === smKey
          );
          const parentWeight = parentReq?.weight || 5;
          const boundedBoost = Math.round(Math.min(parentWeight * 0.5, bestChild) * 10) / 10;
          if (boundedBoost > 0) {
            sm.scoreContribution = boundedBoost;
            sm.reason = `${sm.reason} Supported by child-skill evidence (+${boundedBoost} capped).`;
            earnedWeight += boundedBoost;
          }
        }
      }
    }

    const skillScorePercent = totalWeight > 0 ? (earnedWeight / totalWeight) * 100 : 70;

    return {
      totalWeight,
      earnedWeight,
      mandatoryPassed,
      skillMatches,
      explanationParts,
      skillScorePercent,
    };
  }

  /**
   * Pure in-memory candidate evaluation against requirement and candidate skills.
   * Completely decoupled from database I/O for ultra-fast batch evaluation.
   */
  static matchCandidateToRequirement(
    candidate: ICandidate | any,
    requirement: IJobRequirement | any,
    candSkills: Array<any> = [],
    reqSkills: IJobRequirementSkill[] | any[] = []
  ) {
    return this.evaluateCandidateInMemory(requirement, candidate, reqSkills, candSkills);
  }

  static evaluateCandidateInMemory(
    requirement: IJobRequirement | any,
    candidate: ICandidate | any,
    reqSkills: IJobRequirementSkill[] | any[],
    candSkills: Array<any>,
    candProjects: Array<any> = []
  ): {
    overallScore: number;
    mandatoryPassed: boolean;
    scoreCategory: '80_plus' | '70_to_79' | '50_to_69' | 'below_50';
    skillMatches: ISkillMatchItem[];
    matchingExplanation: string;
    locationMatch: boolean;
    salaryMatch: boolean;
    noticePeriodMatch: boolean;
    experienceMatchScore: number;
  } {
    const {
      totalWeight,
      earnedWeight,
      mandatoryPassed: skillMandatoryPassed,
      skillMatches,
      explanationParts,
      skillScorePercent,
    } = this.evaluateSkillMatchItems(candSkills as any, reqSkills as any, {
      allowTechnicalEvidenceToSatisfyMandatory: Boolean(requirement?.allowTechnicalEvidenceToSatisfyMandatory),
      resumeTextRaw: typeof candidate?.resumeTextRaw === 'string' ? candidate.resumeTextRaw : undefined,
    });
    let mandatoryPassed = skillMandatoryPassed;

    // 2. Experience Match Score (respecting multi-track career switches & consultant preference)
    let experienceMatchScore = 100;
    const expMode = requirement.experienceCountMode || 'include_related_consultant';
    const trackList: Array<{ track: string; years: number; isCurrentTrack: boolean }> = Array.isArray(candidate.experienceByTrack)
      ? candidate.experienceByTrack
      : [];
    const currentTrackYears = trackList.find((t) => t.isCurrentTrack)?.years;
    const candExp =
      expMode === 'total_experience'
        ? candidate.totalExperienceYears || 0
        : expMode === 'current_track_only'
        ? (currentTrackYears !== undefined ? currentTrackYears : candidate.relevantExperienceYears ?? candidate.totalExperienceYears ?? 0)
        : (candidate.relevantExperienceYears !== undefined && candidate.relevantExperienceYears !== null
            ? candidate.relevantExperienceYears
            : candidate.totalExperienceYears || 0);
    const reqMinExp = requirement.minExperienceYears;
    const reqMaxExp = requirement.maxExperienceYears;

    if (
      reqMinExp !== null &&
      reqMinExp !== undefined &&
      !requirement.isExperienceUnspecified &&
      reqMinExp > 0
    ) {
      if (candExp < reqMinExp) {
        const deficit = reqMinExp - candExp;
        experienceMatchScore = Math.max(30, Math.round(100 - deficit * 20));
        explanationParts.push(`Experience: ${candExp} yrs (requires ${reqMinExp}+ yrs).`);
      } else {
        explanationParts.push(`Experience: ${candExp} yrs satisfies ${reqMinExp}-${reqMaxExp ?? 'open'} yrs requirement.`);
      }
    } else {
      // JD experience unspecified: do NOT penalize candidate!
      experienceMatchScore = 100;
      explanationParts.push(`Experience: ${candExp} yrs (JD experience unspecified; no experience penalty applied).`);
    }

    // 3. Location & Relocation Sourcing Filter
    const normalizeCity = (val: string) => {
      const c = String(val || '').trim().toLowerCase();
      if (!c) return '';
      if (c === 'bangalore' || c === 'bengaluru' || c === 'blr') return 'bengaluru';
      if (c === 'gurgaon' || c === 'gurugram') return 'gurugram';
      if (c === 'bombay' || c === 'mumbai') return 'mumbai';
      if (c === 'madras' || c === 'chennai') return 'chennai';
      if (c === 'calcutta' || c === 'kolkata') return 'kolkata';
      if (c === 'trivandrum' || c === 'thiruvananthapuram') return 'thiruvananthapuram';
      if (c === 'cochin' || c === 'kochi') return 'kochi';
      if (c === 'new delhi' || c === 'delhi' || c === 'delhi ncr') return 'delhi';
      return c;
    };

    const cityMatches = (a: string, b: string) => {
      const na = normalizeCity(a);
      const nb = normalizeCity(b);
      if (!na || !nb) return false;
      return na === nb || na.includes(nb) || nb.includes(na);
    };

    let locationMatch = true;
    const reqSourceCity = String(requirement.sourceCurrentLocation || '').trim();
    const reqPreferredCity = String(requirement.preferredRelocationLocation || '').trim();
    const candCurrentCity = String(candidate.currentCity || '').trim();
    const candTargetLocs: string[] = Array.isArray(candidate.preferences?.targetLocations)
      ? candidate.preferences.targetLocations
      : [];

    if (reqSourceCity) {
      if (!candCurrentCity || !cityMatches(candCurrentCity, reqSourceCity)) {
        locationMatch = false;
        mandatoryPassed = false;
        explanationParts.push(`Current Location Filter: Candidate is in '${candCurrentCity || 'unspecified'}', not '${reqSourceCity}'.`);
      }
    }

    if (reqPreferredCity) {
      const matchesPreferred = candTargetLocs.some((loc: string) => cityMatches(loc, reqPreferredCity));
      if (!matchesPreferred) {
        locationMatch = false;
        mandatoryPassed = false;
        explanationParts.push(`Preferred Relocation Filter: Candidate has not listed '${reqPreferredCity}' as a preferred location.`);
      }
    }

    if (!reqSourceCity && !reqPreferredCity && !requirement.openToRemote && requirement.location) {
      const prefersLocation = candTargetLocs.some((loc: string) => cityMatches(loc, requirement.location));
      locationMatch = cityMatches(candCurrentCity, requirement.location) || Boolean(prefersLocation);
    }

    // 4. Salary Match
    let salaryMatch = true;
    if (requirement.maxSalaryLPA && candidate.preferences?.expectedSalaryLPA) {
      salaryMatch = candidate.preferences.expectedSalaryLPA <= requirement.maxSalaryLPA * 1.15; // 15% negotiation tolerance
    }

    // 5. Notice Period Match (handles 0 = Immediate Joiner too)
    let noticePeriodMatch = true;
    if (
      requirement.noticePeriodDaysMax !== undefined &&
      requirement.noticePeriodDaysMax !== null &&
      candidate.preferences?.noticePeriodDays !== undefined &&
      candidate.preferences?.noticePeriodDays !== null
    ) {
      noticePeriodMatch = candidate.preferences.noticePeriodDays <= requirement.noticePeriodDaysMax + 15;
    }

    // 5B. Diversity Hiring Filter (Women / Diversity)
    if (requirement.diversityPreference === 'women') {
      if (candidate.gender && candidate.gender !== 'female') {
        mandatoryPassed = false;
        explanationParts.push('Diversity Filter: Requirement is targeted for Women / Diversity candidates.');
      } else if (candidate.gender === 'female') {
        explanationParts.push('Diversity Match: Candidate matches Women / Diversity hiring preference.');
      }
    }

    // 5C. Target Company Filter (selects candidates from target companies only when specified)
    const targetCompanies: string[] = Array.isArray(requirement.targetCompanies)
      ? requirement.targetCompanies.map((c: string) => String(c).trim()).filter(Boolean)
      : [];
    if (targetCompanies.length > 0) {
      const companyTexts = [
        ...(candProjects || []).map((p) => p.clientOrCompany || ''),
        candidate.resumeTextRaw || '',
      ]
        .join('\n')
        .toLowerCase();
      const matchedCompany = targetCompanies.find((tc) => companyTexts.includes(tc.toLowerCase()));
      if (matchedCompany) {
        explanationParts.push(`Target Company Match: Verified experience at '${matchedCompany}'.`);
      } else {
        mandatoryPassed = false;
        explanationParts.push(
          `Target Company Filter: Candidate has no recorded experience at target companies [${targetCompanies.join(', ')}].`
        );
      }
    }

    // 5D. Target Project Name Search (matches candidates who worked on specified project(s))
    const targetProjectNames: string[] = Array.isArray(requirement.targetProjectNames)
      ? requirement.targetProjectNames.map((p: string) => String(p).trim()).filter(Boolean)
      : [];
    let projectNameMatched = false;
    if (targetProjectNames.length > 0) {
      const projectCorpus = [
        ...(candProjects || []).map(
          (p) => `${p.projectName || ''} ${p.description || ''} ${(p.responsibilities || []).join(' ')}`
        ),
        candidate.resumeTextRaw || '',
      ]
        .join('\n')
        .toLowerCase();
      const matchedProject = targetProjectNames.find((tp) => projectCorpus.includes(tp.toLowerCase()));
      if (matchedProject) {
        projectNameMatched = true;
        explanationParts.push(`Project Match: Candidate worked on target project '${matchedProject}'.`);
      } else {
        mandatoryPassed = false;
        explanationParts.push(
          `Project Filter: No matching experience found for project [${targetProjectNames.join(', ')}].`
        );
      }
    }

    // 6. Designation / Role Alignment Check (with Alternate Designations)
    let designationMatched = false;
    let matchedDesignationName = '';
    const candTitle = candidate.currentTitle || '';
    const targetTitles = candidate.preferences?.targetJobTitles || [];
    const allCandTitles = [candTitle, ...targetTitles].filter(Boolean);

    const reqTitle = requirement.title || '';
    const customAlternates = requirement.alternateDesignations || [];

    for (const t of allCandTitles) {
      if (SkillKnowledgeService.areDesignationsEquivalent(t, reqTitle, customAlternates)) {
        designationMatched = true;
        matchedDesignationName = t;
        break;
      }
    }

    if (designationMatched) {
      explanationParts.push(`Role Alignment: Candidate designation '${matchedDesignationName}' satisfies requirement '${reqTitle}' (via alternate designations).`);
    }

    // 6B. Consultant Role & Technical vs Client-Facing Ratio Filter
    const consultantPref = requirement.consultantProfilePreference || 'any';
    const candTechPct = typeof candidate.technicalPercent === 'number' ? candidate.technicalPercent : undefined;
    const candClientPct = typeof candidate.clientFacingPercent === 'number' ? candidate.clientFacingPercent : undefined;
    if (consultantPref !== 'any' && candidate.consultantRoleType && candidate.consultantRoleType !== consultantPref) {
      mandatoryPassed = false;
      explanationParts.push(
        `Consultant Orientation: Profile is '${candidate.consultantRoleType.replace(/_/g, ' ')}' (${candTechPct ?? '?'}% Technical / ${candClientPct ?? '?'}% Client-Facing), while recruiter requested '${consultantPref.replace(/_/g, ' ')}'.`
      );
    }
    if (typeof requirement.minTechnicalPercent === 'number' && candTechPct !== undefined && candTechPct < requirement.minTechnicalPercent) {
      mandatoryPassed = false;
      explanationParts.push(`Technical Ratio: ${candTechPct}% Technical is below recruiter minimum ${requirement.minTechnicalPercent}%.`);
    }
    if (typeof requirement.minClientFacingPercent === 'number' && candClientPct !== undefined && candClientPct < requirement.minClientFacingPercent) {
      mandatoryPassed = false;
      explanationParts.push(`Client-Facing Ratio: ${candClientPct}% Client-Facing is below recruiter minimum ${requirement.minClientFacingPercent}%.`);
    }

    // 7. Compute Final Overall Match Score (0 - 100%) with Activity Recency Prioritization
    const designationBonus = designationMatched ? 5 : 0;
    const projectBonus = projectNameMatched ? 5 : 0;
    let activityBonus = 0;
    if (candidate.lastActiveAt) {
      const hoursSinceActive = (Date.now() - new Date(candidate.lastActiveAt).getTime()) / (1000 * 60 * 60);
      if (hoursSinceActive <= 24) activityBonus = 4;
      else if (hoursSinceActive <= 24 * 7) activityBonus = 2;
      else if (hoursSinceActive <= 24 * 30) activityBonus = 1;
    }
    let rawScore = (skillScorePercent * 0.70) + (experienceMatchScore * 0.15) + (locationMatch ? 10 : 0) + designationBonus + projectBonus + activityBonus;
    let overallScore = Math.min(100, Math.max(0, Math.round(rawScore)));

    // CRITICAL REQUIREMENT: A candidate with high overall match score MUST NOT pass if a mandatory skill condition is not satisfied.
    // If mandatory checks fail, overallScore is capped or clearly flagged so it cannot pass mandatory filters.
    if (!mandatoryPassed) {
      overallScore = Math.min(overallScore, 49); // Cap below 50% for mandatory failure
    }

    // 7. Match Quality Tier Categorization
    let scoreCategory: '80_plus' | '70_to_79' | '50_to_69' | 'below_50';
    if (overallScore >= 80 && mandatoryPassed) {
      scoreCategory = '80_plus';
    } else if (overallScore >= 70 && mandatoryPassed) {
      scoreCategory = '70_to_79';
    } else if (overallScore >= 50 && mandatoryPassed) {
      scoreCategory = '50_to_69';
    } else {
      scoreCategory = 'below_50';
    }

    const matchingExplanation = explanationParts.join(' | ');

    return {
      overallScore,
      mandatoryPassed,
      scoreCategory,
      skillMatches,
      matchingExplanation,
      locationMatch,
      salaryMatch,
      noticePeriodMatch,
      experienceMatchScore,
    };
  }

  /**
   * Run the Project-to-Requirement Intelligence matching algorithm for a single candidate against a requirement.
   */
  static async evaluateCandidate(
    requirement: IJobRequirement,
    candidate: ICandidate,
    reqSkills: IJobRequirementSkill[]
  ): Promise<{
    overallScore: number;
    mandatoryPassed: boolean;
    scoreCategory: '80_plus' | '70_to_79' | '50_to_69' | 'below_50';
    skillMatches: ISkillMatchItem[];
    matchingExplanation: string;
    locationMatch: boolean;
    salaryMatch: boolean;
    noticePeriodMatch: boolean;
    experienceMatchScore: number;
  }> {
    // 1. Fetch candidate skills and projects
    const [candSkills, candProjects] = await Promise.all([
      CandidateSkill.find({ candidateId: candidate._id }).lean(),
      CandidateProject.find({ candidateId: candidate._id }).lean(),
    ]);
    return this.evaluateCandidateInMemory(requirement, candidate, reqSkills, candSkills, candProjects);
  }

  /**
   * High-Performance Batch Matching Engine (P0 Optimization):
   * Eliminates the 15,000-query sequential network round-trip bottleneck.
   * Chunks candidates, loads all skills in bulk with $in queries, evaluates
   * purely in-memory, and commits matches via bulkWrite upsert operations.
   */
  static async runMatchingForRequirement(
    requirementId: string,
    options: { batchSize?: number; countsOnly?: boolean } = {}
  ): Promise<{
    totalEvaluated: number;
    distribution: {
      tier80Plus: number;
      tier70To79: number;
      tier50To69: number;
      tierBelow50: number;
    };
  }> {
    const requirement = await JobRequirement.findById(requirementId);
    if (!requirement) throw new Error('Requirement not found.');

    const reqSkills = await JobRequirementSkill.find({ requirementId }).lean();

    const normCity = (val: string) => {
      const c = String(val || '').trim().toLowerCase();
      if (!c) return '';
      if (c === 'bangalore' || c === 'bengaluru' || c === 'blr') return 'bengaluru';
      if (c === 'gurgaon' || c === 'gurugram') return 'gurugram';
      if (c === 'bombay' || c === 'mumbai') return 'mumbai';
      if (c === 'madras' || c === 'chennai') return 'chennai';
      if (c === 'calcutta' || c === 'kolkata') return 'kolkata';
      if (c === 'trivandrum' || c === 'thiruvananthapuram') return 'thiruvananthapuram';
      if (c === 'cochin' || c === 'kochi') return 'kochi';
      if (c === 'new delhi' || c === 'delhi' || c === 'delhi ncr') return 'delhi';
      return c;
    };
    const isCityMatch = (a: string, b: string) => {
      const na = normCity(a);
      const nb = normCity(b);
      return Boolean(na && nb && (na === nb || na.includes(nb) || nb.includes(na)));
    };
    const srcLoc = String((requirement as any).sourceCurrentLocation || '').trim();
    const prefLoc = String((requirement as any).preferredRelocationLocation || '').trim();

    let tier80Plus = 0;
    let tier70To79 = 0;
    let tier50To69 = 0;
    let tierBelow50 = 0;
    let totalEvaluated = 0;

    const batchSize = options.batchSize || 500;
    const baseFilter: Record<string, any> = {
      ...agencySharingFilter(),
      extractionStatus: { $nin: ['degraded', 'failed'] },
      $or: [{ resumeIntelligence: { $exists: false } }, { isProfileConfirmed: true }],
    };

    const projection = {
      fullName: 1,
      currentTitle: 1,
      totalExperienceYears: 1,
      relevantExperienceYears: 1,
      experienceByTrack: 1,
      technicalPercent: 1,
      clientFacingPercent: 1,
      consultantRoleType: 1,
      roleSpecialization: 1,
      currentCity: 1,
      preferences: 1,
      consent: 1,
      lastActiveAt: 1,
      isProfileConfirmed: 1,
      education: 1,
      gender: 1,
    };

    let lastId: any = null;
    while (true) {
      const pageQuery: Record<string, any> = lastId
        ? { ...baseFilter, _id: { $gt: lastId } }
        : baseFilter;

      const cursorQuery: any = Candidate.find(pageQuery, projection);
      const hasCursor = typeof cursorQuery.sort === 'function';
      const fetchedBatch = hasCursor
        ? await cursorQuery.sort({ _id: 1 }).limit(batchSize).lean()
        : await cursorQuery.lean();

      if (fetchedBatch.length === 0) break;
      lastId = fetchedBatch[fetchedBatch.length - 1]._id;

      // If Candidate.find was unpaginated (e.g. unit-test mock returning > batchSize), chunk in-memory and exit loop
      const subBatches: any[][] = [];
      if (!hasCursor || fetchedBatch.length > batchSize) {
        for (let k = 0; k < fetchedBatch.length; k += batchSize) {
          subBatches.push(fetchedBatch.slice(k, k + batchSize));
        }
      } else {
        subBatches.push(fetchedBatch);
      }

      for (const rawBatch of subBatches) {
        const chunk = rawBatch.filter((cand: any) => {
          if (srcLoc && !isCityMatch(cand.currentCity || '', srcLoc)) return false;
          if (prefLoc) {
            const targets: string[] = Array.isArray(cand.preferences?.targetLocations)
              ? cand.preferences.targetLocations
              : [];
            if (!targets.some((loc) => isCityMatch(loc, prefLoc))) return false;
          }
          return true;
        });

        if (chunk.length === 0) continue;

        totalEvaluated += chunk.length;
        const chunkCandIds = chunk.map((c) => c._id);

        const [allSkills, allProjects] = await Promise.all([
          CandidateSkill.find({ candidateId: { $in: chunkCandIds } }).lean(),
          CandidateProject.find({ candidateId: { $in: chunkCandIds } }).lean(),
        ]);

        const skillsByCand = new Map<string, any[]>();
        for (const skill of allSkills) {
          const cIdStr = skill.candidateId.toString();
          if (!skillsByCand.has(cIdStr)) skillsByCand.set(cIdStr, []);
          skillsByCand.get(cIdStr)!.push(skill);
        }

        const projectsByCand = new Map<string, any[]>();
        for (const proj of allProjects) {
          const cIdStr = proj.candidateId.toString();
          if (!projectsByCand.has(cIdStr)) projectsByCand.set(cIdStr, []);
          projectsByCand.get(cIdStr)!.push(proj);
        }

        const bulkOps: any[] = [];

        for (const candidate of chunk) {
          const candSkills = skillsByCand.get(candidate._id.toString()) || [];
          const candProjects = projectsByCand.get(candidate._id.toString()) || [];
          const evaluation = this.evaluateCandidateInMemory(requirement, candidate, reqSkills, candSkills, candProjects);

          if (evaluation.scoreCategory === '80_plus') tier80Plus++;
          else if (evaluation.scoreCategory === '70_to_79') tier70To79++;
          else if (evaluation.scoreCategory === '50_to_69') tier50To69++;
          else tierBelow50++;

          if (options.countsOnly) continue;
          bulkOps.push({
            updateOne: {
              filter: { requirementId: requirement._id, candidateId: candidate._id },
              update: {
                $set: {
                  requirementId: requirement._id,
                  candidateId: candidate._id,
                  overallScore: evaluation.overallScore,
                  mandatoryPassed: evaluation.mandatoryPassed,
                  scoreCategory: evaluation.scoreCategory,
                  skillMatches: evaluation.skillMatches,
                  matchingExplanation: evaluation.matchingExplanation,
                  experienceMatchScore: evaluation.experienceMatchScore,
                  locationMatch: evaluation.locationMatch,
                  salaryMatch: evaluation.salaryMatch,
                  noticePeriodMatch: evaluation.noticePeriodMatch,
                },
              },
              upsert: true,
            },
          });
        }

        if (bulkOps.length > 0) {
          await CandidateMatch.bulkWrite(bulkOps, { ordered: false });
        }
      }

      if (!hasCursor || fetchedBatch.length < batchSize) break;
    }

    return {
      totalEvaluated,
      distribution: {
        tier80Plus,
        tier70To79,
        tier50To69,
        tierBelow50,
      },
    };
  }

  /**
   * Zero-LLM Boolean AST evaluation against structured CandidateSkill and optional phrase-aware raw resume text.
   */
  static evaluateBooleanSkillExpression(
    expression: string,
    candSkills: Array<{ skillName: string; category?: string; evidenceStrength?: string }>,
    resumeTextRaw?: string
  ): boolean {
    const ast = parseBooleanQuery(expression);
    if (!ast) return true;
    return evaluateBooleanAst(ast, (term) => {
      const syns = SkillKnowledgeService.getSynonyms(term);
      const hasStructured = candSkills.some(
        (cs) =>
          SkillKnowledgeService.areSkillsEquivalent(cs.skillName, term) ||
          syns.some((s) => SkillKnowledgeService.areSkillsEquivalent(cs.skillName, s))
      );
      if (hasStructured) return true;
      if (resumeTextRaw) {
        return Boolean(findPhraseInRawResume(resumeTextRaw, [term, ...syns]));
      }
      return false;
    });
  }
}
