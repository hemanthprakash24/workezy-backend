import { MATCH_RULES } from '../config/constants.js';
import { IDemoSkillConfig } from '../models/DemoSession.js';

export interface DemoSampleJd {
  id: string;
  stack: 'Java' | 'Python' | 'React' | 'DevOps' | 'QA';
  title: string;
  location: string;
  openToRemote: boolean;
  minExperienceYears: number;
  maxExperienceYears: number;
  description: string;
  skills: IDemoSkillConfig[];
}

export const DEMO_SAMPLE_JDS: DemoSampleJd[] = [
  {
    id: 'jd-java-microservices',
    stack: 'Java',
    title: 'Senior Java Microservices Engineer',
    location: 'Bengaluru',
    openToRemote: true,
    minExperienceYears: 4,
    maxExperienceYears: 9,
    description:
      'We are hiring a Senior Java Microservices Engineer to architect and scale high-throughput payment and order services using Java 17, Spring Boot, Apache Kafka, and PostgreSQL on Kubernetes. Candidates must have active current-project execution in Java and Spring Boot.',
    skills: [
      { skillName: 'Java', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
      { skillName: 'Spring Boot', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
      { skillName: 'Kafka', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 8 },
      { skillName: 'PostgreSQL', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 6 },
      { skillName: 'Kubernetes', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 5 },
    ],
  },
  {
    id: 'jd-python-backend',
    stack: 'Python',
    title: 'Senior Python & FastAPI Backend Engineer',
    location: 'Hyderabad',
    openToRemote: true,
    minExperienceYears: 3,
    maxExperienceYears: 8,
    description:
      'Looking for a Senior Python Engineer building low-latency data ingestion and RAG/AI APIs with FastAPI, PostgreSQL, Redis, and Celery. Must actively use Python and FastAPI in current project deliverables.',
    skills: [
      { skillName: 'Python', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
      { skillName: 'FastAPI', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 1, weight: 9 },
      { skillName: 'PostgreSQL', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
      { skillName: 'Redis', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 6 },
      { skillName: 'Docker', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 5 },
    ],
  },
  {
    id: 'jd-react-frontend',
    stack: 'React',
    title: 'Lead React & TypeScript Frontend Engineer',
    location: 'Bengaluru',
    openToRemote: true,
    minExperienceYears: 3,
    maxExperienceYears: 7,
    description:
      'Seeking a Lead Frontend Engineer to own our enterprise SaaS design system and real-time analytics dashboards using React 18, TypeScript, Tailwind CSS, and React Query.',
    skills: [
      { skillName: 'React', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
      { skillName: 'TypeScript', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
      { skillName: 'Tailwind CSS', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 7 },
      { skillName: 'GraphQL', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 6 },
      { skillName: 'Next.js', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 5 },
    ],
  },
  {
    id: 'jd-devops-platform',
    stack: 'DevOps',
    title: 'Principal DevOps & Kubernetes Platform Engineer',
    location: 'Pune',
    openToRemote: true,
    minExperienceYears: 4,
    maxExperienceYears: 10,
    description:
      'Need a Principal DevOps Engineer to manage multi-region EKS clusters, Terraform IaC modules, GitHub Actions CI/CD pipelines, and Prometheus/Grafana observability.',
    skills: [
      { skillName: 'Kubernetes', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 10 },
      { skillName: 'Terraform', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
      { skillName: 'AWS', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 3, weight: 8 },
      { skillName: 'Docker', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 6 },
      { skillName: 'Prometheus', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 5 },
    ],
  },
  {
    id: 'jd-qa-sdet',
    stack: 'QA',
    title: 'Senior SDET / QA Automation Engineer',
    location: 'Chennai',
    openToRemote: true,
    minExperienceYears: 3,
    maxExperienceYears: 7,
    description:
      'Hiring a Senior SDET to build end-to-end UI and API automation frameworks using Playwright, Selenium, REST Assured, and CI/CD quality gates.',
    skills: [
      { skillName: 'Playwright', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 1, weight: 10 },
      { skillName: 'TypeScript', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 8 },
      { skillName: 'Selenium', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
      { skillName: 'REST Assured', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 6 },
      { skillName: 'Jenkins', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 5 },
    ],
  },
];
