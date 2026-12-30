import { Candidate } from '../models/Candidate.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { CandidateProject } from '../models/CandidateProject.js';
import type { CanonicalResumeInput } from './resumeOptimizationService.js';

export async function loadCanonicalResumeForUser(userId: string): Promise<{ candidate: any; canonical: CanonicalResumeInput } | null> {
  const candidate = await Candidate.findOne({ userId }).select('+resumeIntelligence').lean<any>();
  if (!candidate) return null;

  const skills = await CandidateSkill.find({ candidateId: candidate._id }).lean<any[]>();
  const projects = await CandidateProject.find({ candidateId: candidate._id }).lean<any[]>();

  const canonical: CanonicalResumeInput = {
    fullName: candidate.fullName || 'Candidate',
    email: candidate.email,
    phone: candidate.phone,
    location: candidate.currentCity,
    summary: candidate.summary || candidate.bio || '',
    skills: Array.from(new Set((skills || []).map((s) => s.skillName).filter(Boolean))),
    experience: (candidate.resumeIntelligence?.entries || [])
      .filter((e: any) => e.employment === true && (e.role || e.company))
      .map((e: any) => ({
        title: e.role || '',
        company: e.company || '',
        duration: [e.start, e.current === true ? 'Present' : e.end].filter(Boolean).join(' - '),
        highlights: Array.isArray(e.source) ? e.source
          .filter((v: any) => typeof v.text === 'string' && /^(?:[-*•]|built |developed |managed |led |created |designed |implemented |responsible |used |delivered |collaborated )/i.test(v.text.trim()))
          .map((v: any) => v.text.trim()).slice(0, 12) : [],
      })),
    projects: (projects || []).map((p) => ({
      name: p.projectName || '',
      technologies: Array.isArray(p.technologiesUsed) ? p.technologiesUsed : [],
      description: p.description || '',
    })),
    education: Array.isArray(candidate.education)
      ? candidate.education.map((ed: any) => ({
          degree: ed.degree || '',
          institution: ed.institution || '',
          year: String(ed.graduationYear || ''),
        }))
      : [],
    totalExperienceYears: candidate.totalExperienceYears,
  };

  return { candidate, canonical };
}
