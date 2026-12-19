const old = require('./resume-old.cjs').extractWithRuleBasedEngine;
import { extractWithRuleBasedEngine as current } from './src/services/ai/ruleBasedFallback.js';
import { groundResume } from './src/services/resumeEvidence.js';
import { writeFileSync } from 'node:fs';
const cases = [
  'Summary\nOperates infrastructure.\nCertifications\nCloud Academy | Cloud Architect | 2015 - Present\nExperience\nRed Studio | Operator | Jun 2023 - Jun 2024\n- Deployed Docker images.\nSkills: Docker',
  'Summary\nFinal year student.\nEducation\nB.Tech in Information Technology, National University | 2025\nAcademic Projects\nInventory | May 2025\n- Built a catalog using SQL.\nSkills: SQL',
  'Selected Projects\nOrchid | May 2025\n- Designed access controls using Java.\nSkills: Java',
  'Total experience: 4+ years\nWork Experience\nAster | Developer | Jan 2020 - Jan 2024\n- Developed REST APIs using Apache Kafka.\n- Built application routing.\nProjects\nPayments | Jan 2015 - Jan 2024\nSkills: RESTful APIs, REST API, Kafka, Apache Kafka',
  'Target role: Compliance analyst\nInternship Experience\nStudio | Development Intern | Jan 2025 - May 2025\n- Built an interface using Python.\nSelected Projects\nFirst Tool | May 2025\nSecond Tool | 2024\nThird Tool | 2023\nSkills: Python, AML',
  'Employment\nAlpha Works | Developer | 3 years 6 months\n- Implemented reports using Java and SQL.\nBlue Works | Freelance | 6 months\n- Deployed Docker images.\nPersonal Projects\nGarden | Ongoing\nSkills: Java, SQL, Docker',
];
const results = cases.map((s, i) => {
  const text = 'Test Person\ntest@example.invalid\n' + s;
  const before = old(text);
  const after = groundResume(text, current(text), null, new Date('2026-12-13'));
  return { id: 'ABCDEF'[i], text, before, after };
});
writeFileSync('../resume-six.json', JSON.stringify(results, null, 2));
console.log(
  results.map(({ id, before: b, after: a }) => [
    id,
    b.totalExperienceYears,
    b.projects.length,
    a.totalExperienceYears,
    a.projects.length,
    a.intelligence.entries.map((e) => e.name),
    a.skills.map((s) => s.skillName),
  ]),
);
