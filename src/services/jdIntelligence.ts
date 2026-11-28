import { AIFactory } from './ai/aiFactory.js';
import { MATCH_RULES } from '../config/constants.js';
import { SkillKnowledgeService } from './skillKnowledgeService.js';

export interface ExtractedJDRequirement {
  title: string;
  minExperienceYears: number;
  maxExperienceYears: number;
  location: string;
  openToRemote: boolean;
  employmentType: 'full_time' | 'contract' | 'any';
  extractedSkills: Array<{
    skillName: string;
    normalizedSkillName: string;
    matchRule: 'mandatory_current_project' | 'mandatory_current_or_previous' | 'preferred_current_or_previous' | 'additional_general';
    minYearsExperience: number;
    weight: number;
    synonyms: string[];
  }>;
  keyResponsibilities: string[];
}

export class JDIntelligenceService {
  static async analyzeJobDescription(title: string, jdText: string): Promise<ExtractedJDRequirement> {
    const prompt = `
Analyze the following Job Description and identify required skills, matching rules, experience, and responsibilities concisely.

Job Title: ${title}
Job Description:
"""
${jdText.slice(0, 4000)}
"""

CRITICAL RULES:
- Identify if a skill is strictly mandatory or preferred.
- Assign appropriate match rules:
  - "mandatory_current_project": Core skill required in the candidate's active daily work.
  - "mandatory_current_or_previous": Essential skill needed with project experience.
  - "preferred_current_or_previous": Good to have in recent projects.
  - "additional_general": Ancillary tools or nice-to-have general knowledge.
- Keep keyResponsibilities to top 3 bullet points. Extract top 8 key skills.
`;

    const schema = `
Return JSON matching:
{
  "title": string,
  "minExperienceYears": number,
  "maxExperienceYears": number,
  "location": string,
  "openToRemote": boolean,
  "extractedSkills": [
    {
      "skillName": string,
      "normalizedSkillName": string,
      "matchRule": "mandatory_current_project" | "mandatory_current_or_previous" | "preferred_current_or_previous" | "additional_general",
      "minYearsExperience": number,
      "weight": number
    }
  ],
  "keyResponsibilities": [string]
}
`;

    const result = await AIFactory.executeWithFallback<ExtractedJDRequirement>(async (ai) => {
      const parsed = await ai.generateJSON<ExtractedJDRequirement>(prompt, schema);
      if (parsed && parsed.extractedSkills && parsed.extractedSkills.length > 0) {
        return parsed;
      }
      throw new Error('JD Intelligence AI returned empty extractedSkills payload.');
    }, 'Job Description Intelligence');

    let finalResult: ExtractedJDRequirement;
    if (result) {
      finalResult = result;
    } else {
      // Deterministic Rule-Based JD Analysis
      console.warn('[JDIntelligence] AI providers unavailable or failed. Using deterministic rule-based analyzer.');
      finalResult = this.ruleBasedJDAnalysis(title, jdText);
    }

    // Dynamic Self-Learning: Learn newly discovered skills and aliases from JD into knowledge base
    if (finalResult && finalResult.extractedSkills && finalResult.extractedSkills.length > 0) {
      SkillKnowledgeService.learnSkills(
        finalResult.extractedSkills.map((s) => ({
          name: s.skillName,
          domain: 'tech',
          aliases: s.synonyms || [],
        })),
        'jd_learning'
      ).catch((err) => {
        console.warn('[JDIntelligence] Async skill learning non-fatal warning:', err.message);
      });
    }

    return finalResult;
  }

  private static ruleBasedJDAnalysis(title: string, jdText: string): ExtractedJDRequirement {
    const text = `${title} ${jdText}`;
    const expMatch = text.match(/(\d+)\s*(?:-|to)\s*(\d+)\s*(?:years|yrs)/i) || text.match(/(\d+)\+?\s*(?:years|yrs)/i);
    const minExp = expMatch ? parseInt(expMatch[1]) : 3;
    const maxExp = expMatch && expMatch[2] ? parseInt(expMatch[2]) : minExp + 4;

    const cityMatch = text.match(/(Bengaluru|Bangalore|Chennai|Hyderabad|Pune|Mumbai|Delhi|Noida|Coimbatore)/i);
    const location = cityMatch ? cityMatch[0] : 'Bengaluru';
    const openToRemote = /remote|hybrid/i.test(text);

    // Common skills mapping
    const skillList = [
      { name: 'Java', weight: 10, rule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, syn: ['Core Java', 'J2EE'] },
      { name: 'Spring Boot', weight: 9, rule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, syn: ['Spring', 'Spring Cloud'] },
      { name: 'Microservices', weight: 8, rule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, syn: ['Distributed Systems'] },
      { name: 'React', weight: 9, rule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, syn: ['React.js', 'ReactJS'] },
      { name: 'TypeScript', weight: 7, rule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, syn: ['TS'] },
      { name: 'Node.js', weight: 9, rule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, syn: ['Express', 'Node'] },
      { name: 'Python', weight: 9, rule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, syn: ['Python3'] },
      { name: 'FastAPI', weight: 8, rule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, syn: [] },
      { name: 'SQL', weight: 7, rule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, syn: ['PostgreSQL', 'MySQL'] },
      { name: 'MongoDB', weight: 7, rule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, syn: ['NoSQL'] },
      { name: 'AWS', weight: 7, rule: MATCH_RULES.ADDITIONAL_GENERAL, syn: ['Amazon Web Services', 'Cloud'] },
      { name: 'Docker', weight: 6, rule: MATCH_RULES.ADDITIONAL_GENERAL, syn: ['Containers'] },
      { name: 'Kubernetes', weight: 6, rule: MATCH_RULES.ADDITIONAL_GENERAL, syn: ['K8s'] },
      { name: 'Kafka', weight: 8, rule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, syn: ['Message Broker'] },
      { name: 'REST API', weight: 6, rule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, syn: ['Web Services'] },
    ];

    const detectedSkills = [];
    for (const item of skillList) {
      const regex = new RegExp(`\\b${item.name.replace('+', '\\+')}\\b`, 'i');
      if (regex.test(text)) {
        detectedSkills.push({
          skillName: item.name,
          normalizedSkillName: item.name.toLowerCase(),
          matchRule: item.rule as any,
          minYearsExperience: Math.max(1, minExp - 1),
          weight: item.weight,
          synonyms: item.syn,
        });
      }
    }

    if (detectedSkills.length === 0) {
      detectedSkills.push(
        { skillName: 'Java', normalizedSkillName: 'java', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT as any, minYearsExperience: 3, weight: 10, synonyms: [] },
        { skillName: 'Spring Boot', normalizedSkillName: 'spring boot', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS as any, minYearsExperience: 2, weight: 8, synonyms: [] },
        { skillName: 'SQL', normalizedSkillName: 'sql', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS as any, minYearsExperience: 2, weight: 6, synonyms: [] }
      );
    }

    return {
      title,
      minExperienceYears: minExp,
      maxExperienceYears: maxExp,
      location,
      openToRemote,
      employmentType: 'full_time',
      extractedSkills: detectedSkills,
      keyResponsibilities: [
        'Design and implement high-performance, resilient microservices.',
        'Collaborate with cross-functional product and engineering teams.',
        'Write clean, well-tested code following best engineering practices.'
      ],
    };
  }
}
