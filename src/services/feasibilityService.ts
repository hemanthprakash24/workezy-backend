import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { FeasibilitySnapshot } from '../models/SourcingAndFeasibility.js';
import { MatchingEngine } from './matchingEngine.js';

export const FEASIBILITY_SCOPE_NOTE =
  'Counts reflect eligible internal Workezzy candidate profiles only and do not represent the entire external employment market.';

const CONDITION_LABELS: Record<string, string> = {
  noticePeriodDaysMax: 'the maximum notice period limit',
  location: 'the preferred work location filter',
  salaryMaxLPA: 'the maximum compensation budget',
  experienceRange: 'the required experience range',
};

export async function analyzeRequirementFeasibility(requirementId: string, agencyId: string) {
  const requirement = await JobRequirement.findOne({ _id: requirementId, agencyId }).lean<any>();
  if (!requirement) {
    throw Object.assign(new Error('Requirement not found or access denied.'), { statusCode: 404 });
  }

  const reqVersion = requirement.intelligenceVersion ?? 1;
  const hasEntitlement =
    Boolean(requirement.activePackageId) ||
    Boolean(
      await ProfilePackage.exists({
        agencyId,
        requirementId,
        $or: [{ requirementVersion: reqVersion }, { requirementVersion: { $exists: false } }],
      })
    );
  if (!hasEntitlement) {
    throw Object.assign(
      new Error(
        'Active Talent Search entitlement required. Purchase a CV reveal package for this requirement to unlock internal pool feasibility analysis.'
      ),
      { statusCode: 402 }
    );
  }

  const reqSkills = await JobRequirementSkill.find({ requirementId }).lean<any[]>();
  const candidates = await Candidate.find({
    'consent.profileVisibility': { $ne: 'private' },
    'consent.allowResumeSharing': { $ne: false },
  })
    .limit(2000)
    .lean<any[]>();

  const candIds = candidates.map((c) => c._id);
  const [allSkills, allProjects] = await Promise.all([
    candIds.length ? CandidateSkill.find({ candidateId: { $in: candIds } }).lean<any[]>() : Promise.resolve([]),
    candIds.length ? CandidateProject.find({ candidateId: { $in: candIds } }).lean<any[]>() : Promise.resolve([]),
  ]);

  const skillMap = new Map<string, any[]>();
  for (const s of allSkills) {
    const k = String(s.candidateId);
    const arr = skillMap.get(k) || [];
    arr.push(s);
    skillMap.set(k, arr);
  }
  const projMap = new Map<string, any[]>();
  for (const p of allProjects) {
    const k = String(p.candidateId);
    const arr = projMap.get(k) || [];
    arr.push(p);
    projMap.set(k, arr);
  }

  const evaluated = candidates.map((c) => {
    const evalRes = MatchingEngine.evaluateCandidateInMemory(
      requirement,
      c,
      reqSkills as any,
      (skillMap.get(String(c._id)) || []) as any,
      (projMap.get(String(c._id)) || []) as any
    );
    const expOk =
      Number(c.totalExperienceYears ?? 0) >= Number(requirement.minExperienceYears ?? 0) &&
      (!requirement.maxExperienceYears || Number(c.totalExperienceYears ?? 0) <= Number(requirement.maxExperienceYears));
    const locLower = String(requirement.location || '').trim().toLowerCase();
    const hasCandidateLocation =
      Boolean(String(c.currentCity || '').trim()) ||
      (Array.isArray(c.preferences?.targetLocations) && c.preferences.targetLocations.length > 0);
    const locUnknown = Boolean(locLower) && requirement.workMode !== 'remote' && !hasCandidateLocation;
    const locOk =
      !locLower ||
      requirement.workMode === 'remote' ||
      (!locUnknown &&
        (String(c.currentCity || '').toLowerCase().includes(locLower) ||
          (Array.isArray(c.preferences?.targetLocations) &&
            c.preferences.targetLocations.some((l: string) => String(l).toLowerCase().includes(locLower)))));
    const np = c.preferences?.noticePeriodDays;
    const noticeUnknown = typeof np !== 'number';
    const noticeOk = !requirement.noticePeriodDaysMax || (!noticeUnknown && np <= Number(requirement.noticePeriodDaysMax));
    const sal = c.preferences?.expectedSalaryLPA;
    const salUnknown = typeof sal !== 'number';
    const salOk = !requirement.salaryMaxLPA || (!salUnknown && sal <= Number(requirement.salaryMaxLPA));

    return {
      skillsOk: evalRes.mandatoryPassed,
      expOk,
      locOk,
      locUnknown,
      noticeOk,
      noticeUnknown,
      salOk,
      salUnknown,
    };
  });

  const stage1 = evaluated.length;
  const stage2 = evaluated.filter((e) => e.skillsOk);
  const stage3 = stage2.filter((e) => e.expOk);
  const stage4 = stage3.filter((e) => e.locOk);
  const stage5 = stage4.filter((e) => e.noticeOk);
  const stage6 = stage5.filter((e) => e.salOk);

  const funnel = [
    { stage: 'eligible_pool', label: 'Eligible Internal Pool', count: stage1, unknownCount: 0 },
    { stage: 'mandatory_skills', label: 'Mandatory Skills Passed', count: stage2.length, unknownCount: 0 },
    { stage: 'experience', label: 'Experience Range', count: stage3.length, unknownCount: 0 },
    {
      stage: 'location',
      label: 'Location / Work Mode',
      count: stage4.length,
      unknownCount: stage3.filter((e) => e.locUnknown).length,
    },
    {
      stage: 'notice_period',
      label: 'Notice Period',
      count: stage5.length,
      unknownCount: stage4.filter((e) => e.noticeUnknown).length,
    },
    {
      stage: 'compensation',
      label: 'Compensation Budget',
      count: stage6.length,
      unknownCount: stage5.filter((e) => e.salUnknown).length,
    },
  ];

  const finalCount = stage6.length;
  const leaveOneOut = [
    {
      condition: 'noticePeriodDaysMax',
      relaxedPoolCount: evaluated.filter((e) => e.skillsOk && e.expOk && e.locOk && e.salOk).length,
      delta: 0,
    },
    {
      condition: 'location',
      relaxedPoolCount: evaluated.filter((e) => e.skillsOk && e.expOk && e.noticeOk && e.salOk).length,
      delta: 0,
    },
    {
      condition: 'salaryMaxLPA',
      relaxedPoolCount: evaluated.filter((e) => e.skillsOk && e.expOk && e.locOk && e.noticeOk).length,
      delta: 0,
    },
    {
      condition: 'experienceRange',
      relaxedPoolCount: evaluated.filter((e) => e.skillsOk && e.locOk && e.noticeOk && e.salOk).length,
      delta: 0,
    },
  ].map((item) => ({ ...item, delta: Math.max(0, item.relaxedPoolCount - finalCount) }));

  const contradictions: string[] = [];
  if (
    requirement.maxExperienceYears &&
    Number(requirement.minExperienceYears || 0) > Number(requirement.maxExperienceYears)
  ) {
    contradictions.push('Minimum experience exceeds maximum experience.');
  }
  const maxSkillYears = reqSkills.reduce((m, s) => Math.max(m, Number(s.minYearsExperience || 0)), 0);
  if (requirement.maxExperienceYears && maxSkillYears > Number(requirement.maxExperienceYears)) {
    contradictions.push(`Skill experience requirement (${maxSkillYears} yrs) exceeds maximum role experience (${requirement.maxExperienceYears} yrs).`);
  }

  const recommendations: string[] = [];
  for (const l of leaveOneOut) {
    if (l.delta > 0) {
      const friendlyCondition = CONDITION_LABELS[l.condition] || l.condition;
      recommendations.push(
        `Relaxing ${friendlyCondition} increases the matching internal pool from ${finalCount} to ${l.relaxedPoolCount} (+${l.delta}).`
      );
    }
  }

  const snapshot = await FeasibilitySnapshot.create({
    requirementId,
    agencyId,
    requirementVersion: requirement.intelligenceVersion ?? 1,
    totalEligiblePool: stage1,
    funnel,
    leaveOneOut,
    contradictions,
    recommendations,
    scopeNote: FEASIBILITY_SCOPE_NOTE,
  });

  return snapshot.toObject();
}
