import { describe, it, expect } from 'vitest';
import { MatchingEngine } from '../services/matchingEngine.js';
import { JDIntelligenceService } from '../services/jdIntelligence.js';
import { MATCH_RULES, EVIDENCE_STRENGTH } from '../config/constants.js';

const skill = (skillName:string,category:string,yearsExperience:number) => ({skillName,category,yearsExperience,evidenceStrength:EVIDENCE_STRENGTH.STRONG});
const requirement = (matchRule:string) => ({skillName:'Java',matchRule,minYearsExperience:3,weight:10});

describe('Explicit-skill umbrella duplication regression', () => {
  const samples = [
    { title: 'Site Engineer', domain: 'engineering_manufacturing' as const,
      mandatory: ['AutoCAD', 'Quantity Surveying'], preferred: 'Revit', unwanted: 'CAD / SolidWorks Design' },
    { title: 'Sales Executive', domain: 'sales_marketing' as const,
      mandatory: ['Lead Generation', 'CRM'], preferred: 'Salesforce', unwanted: 'Lead Generation & Outbound Sales' },
  ];
  for (const sample of samples) it('keeps explicitly stated skills without duplicate umbrella: '+sample.title, () => {
    const jd = [sample.title, 'Experience: 4 - 6 years', 'Location: Bengaluru',
      'Mandatory skills: '+sample.mandatory.join(', '), 'Preferred skills: '+sample.preferred,
      'Responsibilities: Deliver projects using '+sample.mandatory.join(' and ')+'. Review quality with clients and document outcomes.'].join('\n');
    const result = JDIntelligenceService.deterministicUniversalExtraction(sample.title, jd, JDIntelligenceService.segmentJDSections(jd), sample.domain, 80);
    expect(result.extractedSkills.some(skill=>skill.skillName === sample.unwanted)).toBe(false);
    for(const name of [sample.mandatory[0], sample.preferred]) expect(result.extractedSkills.some(skill=>skill.skillName.toLowerCase()===name.toLowerCase())).toBe(true);
  });
  it('preserves separately stated catalog evidence', () => {
    const jd = 'Sales Executive\nMandatory skills: Lead Generation, CRM\nPreferred skills: Salesforce\nResponsibilities: Perform outbound sales and prospecting.';
    const result = JDIntelligenceService.deterministicUniversalExtraction('Sales Executive', jd, JDIntelligenceService.segmentJDSections(jd), 'sales_marketing', 80);
    expect(result.extractedSkills.some(skill=>skill.skillName === 'Lead Generation & Outbound Sales')).toBe(true);
  });
});

describe('Held-out JD and project evidence semantics',()=>{
  it('uses qualifying prior evidence rather than insufficient current alias for current-or-previous',()=>{
    const evidence=[skill('Java','current_project',1),skill('Core Java','previous_project',4)];
    const req=[requirement(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS)];
    for(const candidates of [evidence,[...evidence].reverse()]) {
      const result=MatchingEngine.evaluateSkillMatchItems(candidates,req);
      expect(result.mandatoryPassed).toBe(true);
      expect(result.skillMatches[0].reason).toContain('previous_project');
    }
    expect(MatchingEngine.evaluateSkillMatchItems(evidence,[requirement(MATCH_RULES.MANDATORY_CURRENT_PROJECT)]).mandatoryPassed).toBe(false);
  });
  it('uses recruiter-approved alternative if exact skill has insufficient current evidence',()=>{
    const evidence=[skill('Blue Prism','previous_project',5),skill('UiPath','current_project',4)];
    const strict={skillName:'Blue Prism',matchRule:MATCH_RULES.MANDATORY_CURRENT_PROJECT,weight:10,minYearsExperience:3};
    expect(MatchingEngine.evaluateSkillMatchItems(evidence,[strict]).mandatoryPassed).toBe(false);
    const result=MatchingEngine.evaluateSkillMatchItems(evidence,[{...strict,groupType:'or_alternative',acceptableAlternatives:['UiPath']}]);
    expect(result.mandatoryPassed).toBe(true);
    expect(result.skillMatches[0].reason).toContain('UiPath');
  });
  it('requires every mandatory AND component to meet scope and duration',()=>{
    const req={skillName:'Java and Spring Boot',matchRule:MATCH_RULES.MANDATORY_CURRENT_PROJECT,minYearsExperience:3,weight:10,groupType:'and_composite' as const,compositeSkills:['Java','Spring Boot']};
    expect(MatchingEngine.evaluateSkillMatchItems([skill('Java','current_project',5),skill('Spring Boot','previous_project',4)],[req]).mandatoryPassed).toBe(false);
    expect(MatchingEngine.evaluateSkillMatchItems([skill('Java','current_project',5),skill('Spring Boot','current_project',1)],[req]).mandatoryPassed).toBe(false);
    expect(MatchingEngine.evaluateSkillMatchItems([skill('Java','current_project',5),skill('Spring Boot','current_project',4)],[req]).mandatoryPassed).toBe(true);
  });
  it('does not impose a current-only gate on an unrelated mandatory line',()=>{
    const jd='Role: Backend Engineer\nMandatory Skills: Java, PostgreSQL\nRequirements:\n- Java required in their current project.\n- PostgreSQL required; current or previous project experience accepted.';
    const r=JDIntelligenceService.deterministicUniversalExtraction('Backend Engineer',jd,JDIntelligenceService.segmentJDSections(jd),'it_software',80);
    const java=r.extractedSkills.find(x=>x.skillName.toLowerCase()==='java');
    const pg=r.extractedSkills.find(x=>x.skillName.toLowerCase()==='postgresql');
    expect(java?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_PROJECT);
    expect(pg?.matchRule).toBe(MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS);
  });
  it('does not manufacture mandatory role-name skills for a title-only JD',()=>{
    const jd='Role: Custom Operations Liaison\nBenefits: Paid annual leave.';
    const r=JDIntelligenceService.deterministicUniversalExtraction('Custom Operations Liaison',jd,JDIntelligenceService.segmentJDSections(jd),'general_professional',80);
    expect(r.extractedSkills.some(x=>x.skillName.toLowerCase()==='custom operations liaison')).toBe(false);
    expect(r.extractedSkills.some(x=>String(x.matchRule).startsWith('mandatory'))).toBe(false);
  });
});