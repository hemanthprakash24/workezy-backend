import { describe, expect, it } from 'vitest';
import { groundResume, period, professionalMonths } from '../services/resumeEvidence.js';
import { extractWithRuleBasedEngine } from '../services/ai/ruleBasedFallback.js';
import { CandidateProject } from '../models/CandidateProject.js';
import mongoose from 'mongoose';
import { validateFileContent } from '../utils/fileValidation.js';

const parse = (text: string) => groundResume(text, extractWithRuleBasedEngine(text));
describe('source-grounded projection', () => {
  it('separates rounded summaries from conflicting dates and empty history',()=>{
    const q=parse('Summary\n2 years of experience\nEmployment\nWest | Clerk | Jan 2020 - Feb 2022\nProjects\nCommunity garden');
    expect(q.intelligence.review.filter(v=>v.field==='experience').map(v=>v.severity)).toEqual(['informational']);
    expect(q.intelligence.review.some(v=>v.field==='dates')).toBe(false);
    const reversed=parse('Experience\nWest | Clerk | Jan 2023 - Jan 2022');
    expect(reversed.intelligence.review.some(v=>v.field==='dates'&&v.severity==='critical')).toBe(true);
    const stale=parse('Summary\nHighest Career Level: 2-5 years experience\nTotal years of experience: 2\nExperience\nWest | Clerk | Jan 2020 - Jan 2022');
    expect(stale.intelligence.reportedYears).toBe('2');
  });
  it('joins a line-wrapped date in a labelled work table without counting project dates',()=>{
    const q=parse('Experience\nDesignation\tCompany & Location\tDuration\nSystem Integration\nSpecialist\nWest, London\tAugust 2024 – September\n2024\nProject Experience\nProject Name: Harbour\nDuration: May 2019 - May 2023');
    expect(q.intelligence.professionalMonths).toBe(1);
    expect(q.intelligence.entries[0].role).toBe('System Integration Specialist');
  });
  it('recovers dated positions without a heading and bullet rows with invisible spacing',()=>{
    const p=parse("Summary\nNorth Clinic\nStaff Nurse\n2020/01 – 2021/01 | Central\nWork Experience\u200b\n●\u200b West Hospital - Head Nurse - Ward A\n(May'2021-Feb'2022)");
    expect(p.intelligence.entries.map(e=>[e.role,e.months])).toEqual([['Staff Nurse',12],['Head Nurse',9]]);
    expect(p.intelligence.professionalMonths).toBe(21);
  });
  it('distinguishes binary substrings from active PDF names', () => {
    const valid=(s:string)=>validateFileContent(Buffer.from('%PDF-1.7\n'+s,'latin1'),'document.pdf').isValid;
    expect(valid('/Js\xe5')).toBe(true);
    for(const token of ['/JS(', '/JavaScript ', '/Launch/', '/#4a#53[', '/J#61vaScript\n'])expect(valid(token)).toBe(false);
  });
  it('reads stacked employment metadata and excludes internships', () => {
    const p=parse('Experience\nRegistered Nurse\nOak Hospital | Central\nOn-site\nJanuary 2020 to March 2021\nResearch Intern\nScience Ltd | North\nApril 2021 to May 2021');
    expect(p.intelligence.entries.map(e=>[e.company,e.role,e.months])).toEqual([
      ['Oak Hospital','Registered Nurse',14],['Science Ltd','Research Intern',1]
    ]);
    expect(p.intelligence.professionalMonths).toBe(14);
  });
  it('reads reversed columns and bracketed date ranges', () => {
    const p=parse('Work Experience\n[Example Bank] [Loan Officer]\n[April,2018]-[December,2019]\nLab Ltd\tTechnician\nJan 2020 – Jan 2021');
    expect(p.intelligence.professionalMonths).toBe(32);
    expect(p.intelligence.entries.map(e=>e.role)).toEqual(['Loan Officer','Technician']);
  });
  it('retains an explicit claim without manufacturing missing intervals', () => {
    const p=parse('Summary\nTotal years of experience: 9 years\nExperience\nDesigner | Example Ltd');
    expect(p.intelligence.reportedYears).toBe('9');
    expect(p.intelligence.professionalMonths).toBe(0);
    expect(p.intelligence.diagnostics.experience).toBe(1);
  });
  it('does not label education or projects as employment', () => {
    const p=parse('Education\nExample College\nBachelor of Arts\nProjects\n● Garden Plan — plant mapping\nSkills: HTML, CSS');
    expect(p.projects.map(p=>p.projectName)).toEqual(['Garden Plan']);
    expect(p.skills.map(s=>s.skillName)).toEqual(expect.arrayContaining(['HTML','CSS']));
    expect(p.intelligence.entries.some(e=>e.employment)).toBe(false);
  });
  it('limits explicit duration to its own listed skill', () => {
    const p = parse('Skills: Weaving (6 months), Dyeing');
    expect(p.skills.map((s) => [s.skillName, s.yearsExperience])).toEqual([
      ['Weaving', 0.5],
      ['Dyeing', 0],
    ]);
  });
  it('uses alias evidence and keeps qualification text out of the institution', () => {
    const p = parse(
      'Experience\nStudio | Analyst | Jan 2021 - Jan 2023\n- Built REST APIs.\nSkills: RESTful API\nEducation\nB.Tech in Physics, Example University | 2021',
    );
    expect(p.skills.find((s) => s.normalizedSkillName === 'rest api')?.category).toBe('previous_project');
    expect(p.education[0].institution).toBe('Example University');
  });
  it('allows a missing role', async () => {
    await new CandidateProject({
      candidateId: new mongoose.Types.ObjectId(),
      projectName: 'Atlas',
    }).validate();
  });
  it('keeps certification text out of work and summary', () => {
    const p = parse(
      'Summary\nDesigns distributed systems.\nCertifications\nCloud Academy | Architect | 2020 - Present',
    );
    expect(p.summary).toBe('Designs distributed systems.');
    expect(p.intelligence.entries).toHaveLength(0);
  });
  it('does not manufacture projects for students', () => {
    const p = parse('Education\nB.Tech in Electrical Engineering, North University\nSkills\nKite weaving');
    expect(p.projects).toEqual([]);
    expect(p.totalExperienceYears).toBe(0);
    expect(p.skills.some((s) => s.skillName === 'Kite weaving')).toBe(true);
  });
  it('separates target, internships and selected work', () => {
    const p = parse(
      'Target role: Compliance Analyst\nInternships\nStudio | Intern | Jan 2024 - Apr 2024\nSelected Projects\nAtlas | May 2025\nBravo | Ongoing\nDelta | 2022',
    );
    expect(p.intelligence.target).toBe('Compliance Analyst');
    expect(p.projects.map((p) => p.projectName)).toEqual(['Atlas', 'Bravo', 'Delta']);
    expect(p.totalExperienceYears).toBe(0);
    expect(p.intelligence.entries[1].months).toBeNull();
  });
  it('preserves unplaced duration bounds', () => {
    const p = parse(
      'Employment\nStudio | Designer | 3 years 6 months\nBridge | Freelance | 6 months\nPersonal Projects\nNova | Ongoing',
    );
    expect(p.intelligence.entries.map((e) => e.months)).toEqual([42, 6, null]);
    expect(p.totalExperienceYears).toBe(3.5);
    expect(p.intelligence.issues.join()).toContain('overlap');
  });
  it('deduplicates aliases and counts overlapping work once', () => {
    const p = parse(
      'Total experience: 4+ years\nExperience\nStudio | Developer | Jan 2020 - Jan 2024\n- Built REST APIs using Apache Kafka.\nBridge | Developer | Jan 2021 - Jan 2022\nSkills\nRESTful APIs, REST APIs, Kafka, Apache Kafka',
    );
    expect(p.totalExperienceYears).toBe(4);
    expect(p.skills.filter((s) => s.normalizedSkillName === 'kafka')).toHaveLength(1);
    expect(p.skills.filter((s) => s.normalizedSkillName === 'rest api')).toHaveLength(1);
    expect(p.skills.every((s) => !s.yearsExperience)).toBe(true);
  });
  it('handles reversed, incomplete and ongoing ranges', () => {
    expect(period('May 2025').months).toBeNull();
    expect(period('May 2025 - Feb 2024').conflict).toBe(true);
    expect(period('May 2025 - Present', new Date('2026-12-01')).months).toBe(19);
    expect(professionalMonths([period('2020-01 to 2021-01'), period('03/2021 - 04/2021')])).toBe(13);
  });
});
