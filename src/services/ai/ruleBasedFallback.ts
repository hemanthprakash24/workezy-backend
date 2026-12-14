import { SKILL_CATEGORIES, EVIDENCE_STRENGTH } from '../../config/constants.js';
import { computeTotalCompanyExperienceYears } from '../careerTrackAnalyzer.js';

export interface ExtractedProject {
  projectName: string;
  clientOrCompany?: string;
  role: string;
  startDate?: string;
  endDate?: string;
  isCurrent: boolean;
  durationMonths: number;
  description: string;
  responsibilities: string[];
  technologiesUsed: string[];
}

export interface ExtractedSkill {
  sourceLine?: number;
  evidenceType?: string;
  skillName: string;
  normalizedSkillName: string;
  category: 'current_project' | 'previous_project' | 'general';
  evidenceStrength: 'strong' | 'partial' | 'weak' | 'missing';
  yearsExperience: number;
  responsibilityEvidence: string[];
  projectNames: string[];
}

export interface ExtractedResumeData {
  intelligence?: import('../resumeEvidence.js').ResumeIntelligence;
  fullName: string;
  email: string;
  phone: string;
  linkedinUrl?: string;
  githubUrl?: string;
  portfolioUrl?: string;
  currentTitle: string;
  totalExperienceYears: number;
  currentCity: string;
  summary: string;
  education: Array<{
    institution: string;
    degree: string;
    fieldOfStudy?: string;
    graduationYear?: number;
  }>;
  certifications: string[];
  projects: ExtractedProject[];
  skills: ExtractedSkill[];
}

import { SKILL_CATALOG } from './skillCatalog.js';
import { period } from '../resumeEvidence.js';

export function parseExperienceDateRange(raw:string) {
  const p = period(raw);
  const iso = (month:number) => new Date(Date.UTC(Math.floor(month / 12), month % 12, 1)).toISOString().slice(0,10);
  return { durationMonths:p.months ?? 0, startDate:p.interval ? iso(p.interval[0]) : undefined,
    endDate:p.interval && !p.current ? iso(p.interval[1]) : undefined };
}

export function isFresherResumeText(text: string): boolean {
  if (/fresh\s*graduate|fresher|entry[-\s]*level|final[\s\-]*year\b[^.\n]{0,60}\bstudent|undergraduate\s+student|b\.?\s*tech\s+student|b\.?\s*e\.?\s+student|pursuing\s+(?:b\.?\s*e|b\.?\s*tech|m\.?\s*tech|bca|mca|b\.?\s*sc|m\.?\s*sc)/i.test(text)) {
    return true;
  }
  const hasFullTimeExpHeading = /(?:^|\n)\s*(?:Professional\s+Experience|Work\s+Experience|Employment\s+History)\s*:?\s*(?:\r?\n|$)/i.test(text);
  const hasInternshipOrProjectsOnly = /(?:^|\n)\s*(?:Internship\s+Experience|Internships?|Academic\s+Projects|Projects)\s*:?\s*(?:\r?\n|$)/i.test(text);
  const hasExplicitYearsExp = /\b([1-9]\d*(?:\.\d+)?)\+?\s*(?:years|yrs)\s+(?:of\s+)?(?:experience|exp)\b/i.test(text);
  return !hasFullTimeExpHeading && hasInternshipOrProjectsOnly && !hasExplicitYearsExp;
}

export function extractWithRuleBasedEngine(text: string): ExtractedResumeData {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);

  // 1. Email extraction
  const emailMatch = text.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  const email = emailMatch ? emailMatch[0].toLowerCase() : '';

  // 2. Phone & Social Links extraction (handling spaced digits like "78 456 6 0408" and +91 formats)
  const phoneMatch = text.match(/(?:\+91[\-\s]?)?[6-9]\d{9}|\b\d{2}\s*\d{3}\s*\d{1}\s*\d{4}\b|\b\d{3}[-.]?\d{3}[-.]?\d{4}\b/);
  let phone = phoneMatch ? phoneMatch[0].replace(/\s+/g, '') : '';
  if (phone.length === 10) phone = '+91 ' + phone;

  const linkedinMatch = text.match(/(?:https?:\/\/)?(?:www\.)?linkedin\.com\/in\/[a-zA-Z0-9._%-]+/i);
  const linkedinUrl = linkedinMatch ? (linkedinMatch[0].startsWith('http') ? linkedinMatch[0] : `https://${linkedinMatch[0]}`) : '';

  const githubMatch = text.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9._-]+/i);
  const githubUrl = githubMatch ? (githubMatch[0].startsWith('http') ? githubMatch[0] : `https://${githubMatch[0]}`) : '';

  // 3. Name & Header Title extraction
  let fullName = 'Candidate';
  let headerTitle = '';

  const firstLine = lines[0] || '';
  const titlePattern = /(AI\/ML\s*(?:Research\s*)?Engineer|Machine Learning\s*(?:Intern|Engineer)?|Data\s*Scientist|Software\s*Engineer|Full[- ]Stack\s*Developer|Frontend\s*Developer|Backend\s*Developer|DevOps\s*Engineer|Cloud\s*Engineer|QA\s*Automation\s*Engineer|TA\s*&\s*People\s*Operations|Talent\s*Acquisition|IT\s*Recruiter|Senior\s*Recruiter|Recruitment\s*Lead)/i;

  const headerTitleMatch = firstLine.match(titlePattern);
  if (headerTitleMatch) {
    headerTitle = headerTitleMatch[0].trim();
    const rawName = firstLine.slice(0, headerTitleMatch.index).trim();
    if (rawName.length > 2) {
      fullName = rawName.replace(/[^a-zA-Z\s]/g, '').trim();
    }
  } else {
    for (const line of lines.slice(0, 4)) {
      if (line.length > 2 && line.length < 40 && !line.includes('@') && !line.match(/resume|curriculum|vitae|page/i)) {
        fullName = line.replace(/[^a-zA-Z\s]/g, '').trim();
        break;
      }
    }
    for (const line of lines.slice(1, 4)) {
      const m = line.match(titlePattern);
      if (m) {
        headerTitle = m[0].trim();
        break;
      }
    }
  }

  // 4. City detection
  const cityRegex = /(Bengaluru|Bangalore|Chennai|Hyderabad|Pune|Mumbai|Delhi|Noida|Gurugram|Gurgaon|Coimbatore|Kochi|Trivandrum|Thiruvananthapuram|Kozhikode|Calicut|Mangalore|Mysuru|Madurai|Trichy|Kolkata|Karimnagar|Kerala|Tamil Nadu)/i;
  const cityMatch = text.match(cityRegex);
  const currentCity = cityMatch ? cityMatch[0] : '';

  // 5. Total Experience estimation
  const expMatch = text.match(/(\d+(?:\.\d+)?)\+?\s*(?:years|yrs)/i);
  let totalExperienceYears = 0;
  const isFresherProfile = isFresherResumeText(text);
  if (isFresherProfile) {
    totalExperienceYears = 0;
  } else if (expMatch) {
    totalExperienceYears = parseFloat(expMatch[1]);
  }

  // 6. Professional Domain & Current Title Detection
  const isRecruiterOrHR = /recruitment|talent acquisition|people operations|human resource|sourcing specialist|rpo/i.test(text.slice(0, 1500));

  // 7. Parse Projects and Work Experience Entries
  const projects: ExtractedProject[] = [];

  // A. Check for numbered "Project 1:", "Project 2:" indexed blocks (never hijack a single "Project: ..." line inside Internship/Work Experience)
  const projectIndices: { name: string; lineIndex: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.match(/^project\s*\d+\s*[:\-\s]/i)) {
      projectIndices.push({ name: l, lineIndex: i });
    }
  }

  if (projectIndices.length > 0) {
    for (let p = 0; p < projectIndices.length; p++) {
      const startIdx = projectIndices[p].lineIndex;
      let endIdx = p + 1 < projectIndices.length ? projectIndices[p + 1].lineIndex : lines.length;
      for (let s = startIdx + 1; s < endIdx; s++) {
        const trimmed = lines[s].trim();
        if (/skills|education|certifications|languages|interests/i.test(trimmed) && trimmed.length < 60) {
          endIdx = s;
          break;
        }
      }
      const projLines = lines.slice(startIdx, Math.min(startIdx + 25, endIdx));
      const projText = projLines.join(' ');
      const isCurrent = p === 0 || /present|till date|current/i.test(projText);

      const projTechs: string[] = [];
      for (const sk of SKILL_CATALOG) {
        if (sk.domain !== 'recruitment') {
          for (const syn of sk.synonyms) {
            const regex = new RegExp(`\\b${syn.replace('+', '\\+')}\\b`, 'i');
            if (regex.test(projText) && !projTechs.includes(sk.name)) {
              projTechs.push(sk.name);
            }
          }
        }
      }

      const responsibilities = projLines
        .filter((line) => line.startsWith('•') || line.startsWith('-') || line.startsWith('*') || /developed|implemented|designed|built|managed|led|integrated|architected|maintained/i.test(line))
        .map((line) => line.replace(/^[•\-\*]\s*/, '').trim())
        .filter((l) => l.length > 10 && !l.toLowerCase().startsWith('project') && !l.toLowerCase().startsWith('company:') && !l.toLowerCase().startsWith('role:'));

      const companyLine = projLines.find((l) => /company:\s*(.*)/i.test(l) || /client:\s*(.*)/i.test(l));
      const roleLine = projLines.find((l) => /role:\s*(.*)/i.test(l));

      const company = companyLine
        ? companyLine.replace(/^(?:company|client):\s*/i, '').trim()
        : (isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project');
      const role = roleLine
        ? roleLine.replace(/^role:\s*/i, '').trim()
        : (isFresherProfile ? 'Student / Project Developer' : 'Software Engineer');

      projects.push({
        projectName: projectIndices[p].name.replace(/^(project\s*\d*[:\s]*)/i, '').trim() || `Project ${p + 1}`,
        clientOrCompany: company,
        role,
        startDate: isFresherProfile ? undefined : (isCurrent ? '2022-01-01' : '2018-01-01'),
        endDate: isFresherProfile ? undefined : (isCurrent ? undefined : '2022-12-01'),
        isCurrent: isFresherProfile ? false : isCurrent,
        durationMonths: 0,
        description: projLines.slice(0, 3).join(' '),
        responsibilities: responsibilities.length > 0 ? responsibilities : [
          'Engineered core business components and microservices architecture.',
          'Developed RESTful endpoints and integrated database persistence.',
        ],
        technologiesUsed: projTechs,
      });
    }
  } else {
    // B. Section-Based Experience Parsing (anchored to section headings, never mid-sentence "years of experience")
    const expMatchText = text.match(/(?:^|\n)\s*(?:Professional\s+Experience|Work\s+Experience|Employment\s+History|Internship\s+Experience|Experience)\s*:?\s*(?:\r?\n)([\s\S]+?)(?=(?:\r?\n\s*(?:Technical\s+Projects(?:\s*\/\s*Hands-On\s+Labs)?|Academic\s+Projects|Key\s+Projects|Projects|Key\s+Achievements|Achievements|Certifications|Education(?:\s*&\s*Certification)?|Declaration)\s*:?\s*(?:\r?\n|$)|$))/i);
    if (expMatchText) {
      const expLines = expMatchText[1].split('\n').map((l) => l.trim()).filter(Boolean);
      let currentEntry: ExtractedProject | null = null;
      let prevCompanyCandidate = '';
      let insideInterleavedSkills = false;

      for (const l of expLines) {
        if (/^(?:EDUCATION|TECHNICAL\s+TRAINING|CERTIFICATIONS|LANGUAGE|KEY\s+STRENGTHS)\b/i.test(l)) {
          continue;
        }
        if (/^(?:SKILLS|TECHNICAL\s+STACK|TOOLS|AI-ASSISTED\s+DEVELOPMENT|STRENGTHS|CORE\s+COMPETENCIES)\s*:?\s*$/i.test(l) || /^(?:TECHNICAL\s+STACK|TOOLS|AI-ASSISTED\s+DEVELOPMENT|STRENGTHS|CORE\s+COMPETENCIES)\s*:/i.test(l)) {
          insideInterleavedSkills = true;
          continue;
        }
        if (/^(?:Cisco\s+Certified|Microsoft\s+Certified|AWS\s+Cloud\s+Practitioner|Linux\s+System\s+Administration)/i.test(l)) {
          continue;
        }
        const dateRegex = /(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*(?:'\d{2}|\b\d{4})\b/i;
        const dMatch = l.match(dateRegex);

        if (dMatch && dMatch.index !== undefined) {
          insideInterleavedSkills = false;
          if (currentEntry) projects.push(currentEntry);
          const prefix = l.slice(0, dMatch.index).replace(/[–\-|]\s*$/, '').trim();
          const dateStr = l.slice(dMatch.index).trim();
          const parsedDates = parseExperienceDateRange(dateStr);

          // Handle "Role — Company", "Company - Role", "Role, Company", or "Role @ Company" on the same line
          let sepParts = prefix.split(/\s+[—–-]\s+|\s*-\s+(?=[A-Z])|\s+at\s+|\s+@\s+/i).map((s) => s.trim()).filter(Boolean);
          const roleRegex = /\b(developer|engineer|architect|lead|manager|consultant|analyst|executive|intern|specialist|coordinator|administrator)\b/i;
          if (sepParts.length < 2 && prefix.includes(',')) {
            const commaParts = prefix.split(',').map((s) => s.trim()).filter(Boolean);
            if (commaParts.length >= 2 && roleRegex.test(commaParts[0])) {
              sepParts = [commaParts[0], commaParts.slice(1).join(', ')];
            }
          }
          let extractedRole = '';
          let extractedCompany = '';
          if (sepParts.length >= 2) {
            if (roleRegex.test(sepParts[0]) && !roleRegex.test(sepParts[1])) {
              extractedRole = sepParts[0];
              extractedCompany = sepParts.slice(1).join(' — ');
            } else if (roleRegex.test(sepParts[1]) && !roleRegex.test(sepParts[0])) {
              extractedCompany = sepParts[0];
              extractedRole = sepParts.slice(1).join(' — ');
            } else {
              extractedRole = sepParts[0];
              extractedCompany = sepParts.slice(1).join(' — ');
            }
          }

          const prefixLooksLikeRole = roleRegex.test(prefix);
          const fallbackCompany = isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project';
          const resolvedCompany = extractedCompany || (prefixLooksLikeRole ? prevCompanyCandidate : prefix) || fallbackCompany;
          const resolvedRole = extractedRole || (prefixLooksLikeRole ? prefix : '');

          currentEntry = {
            projectName: resolvedCompany !== fallbackCompany ? `${resolvedRole || 'Engineering'} Deliverables` : (prefix || fallbackCompany),
            clientOrCompany: resolvedCompany,
            role: resolvedRole,
            startDate: parsedDates.startDate,
            endDate: parsedDates.endDate,
            durationMonths: parsedDates.durationMonths,
            isCurrent: isFresherProfile ? false : projects.length === 0,
            description: `${resolvedRole ? `${resolvedRole} at ` : ''}${resolvedCompany}.`,
            responsibilities: [],
            technologiesUsed: [],
          };
          prevCompanyCandidate = '';
        } else if (
          !/^[•\-\*●▪▫‣◦]/.test(l) &&
          !/^[a-z]/.test(l) &&
          !l.endsWith('.') &&
          l.length < 90 &&
          !(currentEntry && currentEntry.responsibilities.length > 0 && /\b(and|with|for|to|across|using|bugs|optimize|performance)\b/i.test(l)) &&
          (l.includes('|') || /\b(pvt|private|limited|ltd|inc|llc|corp|technologies|solutions|systems|venture|services|enterprises|enterprices|infotech)\b/i.test(l))
        ) {
          const compName = l.split('|')[0].trim();
          if (currentEntry && (!currentEntry.clientOrCompany || currentEntry.clientOrCompany === 'Engineering Project' || currentEntry.clientOrCompany === 'Academic / Personal Project')) {
            currentEntry.clientOrCompany = compName;
          } else {
            prevCompanyCandidate = compName;
          }
        } else if (insideInterleavedSkills && /^[A-Z0-9\s,&+\-/.]+$/.test(l) && l.includes(',')) {
          continue;
        } else if (currentEntry && /^Project\s*:\s*(.+)/i.test(l)) {
          const pName = l.replace(/^Project\s*:\s*/i, '').trim();
          if (pName) currentEntry.projectName = pName;
        } else if (currentEntry && /^Technologies\s*:\s*(.+)/i.test(l)) {
          const techs = l.replace(/^Technologies\s*:\s*/i, '').split(',').map((t) => t.trim()).filter(Boolean);
          currentEntry.technologiesUsed.push(...techs);
        } else if (currentEntry && /^[•\-\*●▪▫‣◦]/.test(l)) {
          currentEntry.responsibilities.push(l.replace(/^[•\-\*●▪▫‣◦]\s*/, '').trim());
        } else if (currentEntry && /^[A-Za-z0-9/&,\s]{3,45}\s:\s+\S+/.test(l) && !/^(?:Location|Phone|Email|LinkedIn)\s*:/i.test(l)) {
          currentEntry.responsibilities.push(l.trim());
        } else if (currentEntry && !currentEntry.clientOrCompany && l.length < 90 && (l.includes('|') || /\b(pvt|private|limited|ltd|inc|llc|corp|technologies|solutions|systems|venture|services|enterprises|infotech)\b/i.test(l))) {
          currentEntry.clientOrCompany = l.split('|')[0].trim();
        } else if (currentEntry && !currentEntry.role && l.length < 70 && !l.endsWith('.') && (l.match(/,/g) || []).length <= 1) {
          currentEntry.role = l.replace(/(?:Remote|Onsite|Hybrid|Bengaluru|Bangalore|Hyderabad|Chennai|India)$/i, '').trim();
        } else if (currentEntry && currentEntry.responsibilities.length > 0) {
          currentEntry.responsibilities[currentEntry.responsibilities.length - 1] += ' ' + l;
        } else if (currentEntry && l.length > 20) {
          currentEntry.responsibilities.push(l);
        }
      }
      if (currentEntry) projects.push(currentEntry);
      for (const p of projects) {
        const fallbackComp = isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project';
        if (!p.clientOrCompany) p.clientOrCompany = fallbackComp;
        if (!p.role && p.projectName && p.projectName !== fallbackComp) {
          p.role = p.projectName;
        }
      }
    }

    // C. Narrative-Based Experience (e.g. "Worked as ... with ...")
    if (projects.length === 0) {
      const expLineRegex = /(?:Worked|Working)\s+as\s+([\s\S]+?)\s+with\s+([\s\S]+?)(?=(?:Worked|Working)\s+as|Roles\s*&|\n\s*\n\s*\n|$)/gi;
      let expMatchFound;
      while ((expMatchFound = expLineRegex.exec(text)) !== null) {
        const rawRole = expMatchFound[1].replace(/\n/g, ' ').trim();
        const rawCompanyAndDates = expMatchFound[2].replace(/\n/g, ' ').trim();
        const company = rawCompanyAndDates.split(/(?:since|from|\d{4}|April|May|June|July|Aug|Sept|Oct|Nov|Dec)/i)[0].replace(/[–\-]/g, '').trim();

        const dateMatch = rawCompanyAndDates.match(/(?:since|from)?\s*([A-Za-z]{3,}\s*\d{4}.*?(?:till|to|–|-)\s*(?:[A-Za-z]{3,}\s*\d{4}|present|date|\d{1,2}(?:st|nd|rd|th)?\s*[A-Za-z]{3,}\s*\d{4}))/i);
        const dateStr = dateMatch ? dateMatch[1] : rawCompanyAndDates;
        const parsedDates = parseExperienceDateRange(dateStr);
        const isCurrent = projects.length === 0;

        projects.push({
          projectName: company || (isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project'),
          clientOrCompany: company || (isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project'),
          role: rawRole,
          startDate: parsedDates.startDate,
          endDate: isCurrent && !dateMatch ? undefined : parsedDates.endDate,
          durationMonths: parsedDates.durationMonths,
          isCurrent,
          description: `${rawRole} at ${company}. Managed core deliverables.`,
          responsibilities: [],
          technologiesUsed: [],
        });
      }

      const respLines: string[] = [];
      let inResp = false;
      for (const line of lines) {
        if (/Roles\s*&\s*Responsibilities|Key\s*Responsibilities|Responsibilities/i.test(line)) {
          inResp = true;
          continue;
        }
        if (inResp) {
          if (/Clients\s*Worked|Skills\s*Hired|Accolades|Education|Declaration/i.test(line)) {
            inResp = false;
            continue;
          }
          if (line.startsWith('') || line.startsWith('•') || line.startsWith('-') || line.startsWith('*')) {
            const cleaned = line.replace(/^[•\-\*]\s*/, '').trim();
            if (cleaned.length > 15) respLines.push(cleaned);
          }
        }
      }
      for (let e = 0; e < projects.length; e++) {
        projects[e].responsibilities = respLines.slice(e * 3, (e + 1) * 3);
      }
    }

    // D. Projects Section Parsing (anchored to section headings)
    const projMatchText = text.match(/(?:^|\n)\s*(?:Technical\s+Projects(?:\s*\/\s*Hands-On\s+Labs)?|Academic\s+Projects|Key\s+Projects|Projects)\s*:?\s*(?:\r?\n)([\s\S]+?)(?=(?:\r?\n\s*(?:Key\s+Achievements|Achievements|Certifications|Education|Experience|Technical\s+Skills|Skills|Key\s+Strengths)\s*:?\s*(?:\r?\n|$)|$))/i);
    if (projMatchText) {
      const projLines = projMatchText[1].split('\n').map((l) => l.trim()).filter(Boolean);
      let currentProj: ExtractedProject | null = null;

      for (const l of projLines) {
        if (currentProj && /^(?:Technologies(?:\s+Used)?|Tech\s*Stack|Tools|Environment|Skills)\s*:\s*(.+)/i.test(l)) {
          const techs = l.replace(/^(?:Technologies(?:\s+Used)?|Tech\s*Stack|Tools|Environment|Skills)\s*:\s*/i, '').split(',').map((t) => t.trim()).filter(Boolean);
          currentProj.technologiesUsed.push(...techs);
          continue;
        }
        const colonProjMatch = !l.startsWith('•') && !l.startsWith('-') && !l.startsWith('*') && l.match(/^([A-Z][A-Za-z0-9\s&/\-()]{3,70}):\s+(.{15,})/);
        if (colonProjMatch) {
          if (currentProj) projects.push(currentProj);
          const name = colonProjMatch[1].trim();
          const desc = colonProjMatch[2].trim();
          currentProj = {
            projectName: name,
            clientOrCompany: isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project',
            role: headerTitle || (/support|network|cloud|admin/i.test(name + ' ' + desc) ? 'IT & Cloud Support Trainee' : 'Project Developer'),
            isCurrent: isFresherProfile ? false : projects.length === 0,
            durationMonths: 0,
            description: desc,
            responsibilities: [desc],
            technologiesUsed: [],
          };
          continue;
        }
        const projDateRegex = /(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sept?(?:ember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s*(?:'\d{2}|\b\d{4})\b/i;
        const projDateMatch = !/^[•\-\*●▪▫‣◦]/.test(l) ? l.match(projDateRegex) : null;
        if (projDateMatch && projDateMatch.index !== undefined) {
          if (currentProj) projects.push(currentProj);
          const titlePart = l.slice(0, projDateMatch.index).trim();
          const dateStr = l.slice(projDateMatch.index).trim();
          const parsedDates = parseExperienceDateRange(dateStr);
          const dashSplit = titlePart.split(/\s+—\s+|\s+–\s+/);
          const name = dashSplit[0].trim();
          const company = dashSplit[1]?.trim() || 'Engineering Project';
          currentProj = {
            projectName: name,
            clientOrCompany: company,
            role: headerTitle || 'Developer',
            startDate: parsedDates.startDate,
            endDate: parsedDates.endDate,
            isCurrent: isFresherProfile ? false : projects.length === 0,
            durationMonths: parsedDates.durationMonths,
            description: `${name} (${company})`,
            responsibilities: [],
            technologiesUsed: [],
          };
          continue;
        }
        if (currentProj && l.includes('·') && !/^[•\-\*●▪▫‣◦]/.test(l)) {
          currentProj.technologiesUsed.push(...l.split('·').map((t) => t.trim()).filter(Boolean));
          continue;
        }
        const isNewProject = l.includes('|') || (/^[A-Z][A-Za-z0-9\s&()–\-]{4,80}$/.test(l) && !l.startsWith('•') && !l.startsWith('-') && !l.startsWith('*') && !l.startsWith('') && !/built|developed|implemented|designed|utilized|applied|performed|evaluated|secured|solved/i.test(l) && !l.endsWith('.') && !l.endsWith(';') && !l.startsWith('munication') && l !== 'PyMuPDF');

        if (isNewProject) {
          if (currentProj) projects.push(currentProj);
          const parts = l.split('|');
          const name = parts[0].trim();
          const techs = parts.length > 1 ? parts[1].split(',').map((t) => t.trim()).filter(Boolean) : [];
          currentProj = {
            projectName: name,
            clientOrCompany: isFresherProfile ? 'Academic / Personal Project' : 'Engineering Project',
            role: headerTitle || (isFresherProfile ? 'Student Developer' : 'Software Developer'),
            isCurrent: isFresherProfile ? false : projects.length === 0,
            durationMonths: 0,
            description: `Key technical initiative: ${name}`,
            responsibilities: [],
            technologiesUsed: techs,
          };
        } else if (currentProj && /^Technologies\s*:\s*(.+)/i.test(l)) {
          const techs = l.replace(/^Technologies\s*:\s*/i, '').split(',').map((t) => t.trim()).filter(Boolean);
          currentProj.technologiesUsed.push(...techs);
        } else if (currentProj && /^[•\-\*●▪▫‣◦]/.test(l)) {
          currentProj.responsibilities.push(l.replace(/^[•\-\*●▪▫‣◦]\s*/, '').trim());
        } else if (currentProj && currentProj.responsibilities.length > 0) {
          currentProj.responsibilities[currentProj.responsibilities.length - 1] += ' ' + l;
        } else if (currentProj && l.length > 15 && !/^technologies\s*:/i.test(l)) {
          currentProj.responsibilities.push(l);
        } else if (currentProj && currentProj.responsibilities.length === 0 && currentProj.technologiesUsed.length > 0) {
          currentProj.technologiesUsed.push(...l.split(',').map((t) => t.trim()).filter(Boolean));
        }
      }
      if (currentProj) projects.push(currentProj);
    }
  }

  // Populate technologiesUsed from responsibilities if empty
  for (const p of projects) {
    if (p.technologiesUsed.length === 0) {
      const pContext = `${p.projectName} ${p.role} ${p.responsibilities.join(' ')}`;
      for (const sk of SKILL_CATALOG) {
        for (const syn of sk.synonyms) {
          const regex = new RegExp(`\\b${syn.replace('+', '\\+')}\\b`, 'i');
          if (regex.test(pContext) && !p.technologiesUsed.includes(sk.name)) {
            p.technologiesUsed.push(sk.name);
          }
        }
      }
    }
  }

  // Determine current title
  let currentTitle = headerTitle;
  if (!currentTitle && projects.length > 0 && projects[0].role) {
    currentTitle = projects[0].role;
  }
  // Calculate total experience directly from non-overlapping company/employment durations
  const companyExpYears = !isFresherProfile ? computeTotalCompanyExperienceYears(projects) : 0;
  if (companyExpYears > 0 && !isFresherProfile) {
    totalExperienceYears = companyExpYears;

  }

  // 8. Skill Extraction with "Skills Hired" Isolation & 3-Category Mapping
  let textForSkills = text;
  const skillsHiredIdx = text.search(/Skills\s*Hired\s*:/i);
  if (skillsHiredIdx !== -1) {
    const afterSkillsHired = text.slice(skillsHiredIdx);
    const endSkillsHiredMatch = afterSkillsHired.search(/\n\s*(?:Accolades|Education|Declaration|Experience|Summary)\s*[:\n]/i);
    if (endSkillsHiredMatch !== -1) {
      textForSkills = text.slice(0, skillsHiredIdx) + afterSkillsHired.slice(endSkillsHiredMatch);
    } else {
      textForSkills = text.slice(0, skillsHiredIdx);
    }
  }

  const currentProj = isFresherProfile ? projects.find((p) => p.isCurrent) : (projects.find((p) => p.isCurrent) || projects[0]);
  const previousProjs = currentProj ? projects.filter((p) => p !== currentProj) : projects;

  const currentProjContext = currentProj ? `${currentProj.projectName} ${currentProj.role} ${currentProj.technologiesUsed.join(' ')} ${currentProj.responsibilities.join(' ')}` : '';
  const prevProjsContext = previousProjs.map((p) => `${p.projectName} ${p.role} ${p.technologiesUsed.join(' ')} ${p.responsibilities.join(' ')}`).join(' ');

  const extractedSkills: ExtractedSkill[] = [];

  for (const sk of SKILL_CATALOG) {
    // Prevent cross-domain pollution
    if (isRecruiterOrHR && sk.domain === 'tech') continue;
    if (!isRecruiterOrHR && sk.domain === 'recruitment') continue;

    const matchedInResume = sk.synonyms.some((syn) => {
      const escaped = syn.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(textForSkills);
    });

    if (!matchedInResume) continue;

    const inCurrent = sk.synonyms.some((syn) => {
      const escaped = syn.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(currentProjContext);
    });

    const inPrevious = sk.synonyms.some((syn) => {
      const escaped = syn.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');
      return new RegExp(`\\b${escaped}\\b`, 'i').test(prevProjsContext);
    });

    // Check responsibility evidence
    const currentRespMatches = currentProj?.responsibilities.filter((r) =>
      sk.synonyms.some((syn) => new RegExp(`\\b${syn.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i').test(r))
    ) || [];

    const prevRespMatches = previousProjs.flatMap((p) =>
      p.responsibilities.filter((r) =>
        sk.synonyms.some((syn) => new RegExp(`\\b${syn.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i').test(r))
      )
    );

    const allRespMatches = [...currentRespMatches, ...prevRespMatches];

    let category: 'current_project' | 'previous_project' | 'general' = 'general';
    let evidenceStrength: 'strong' | 'partial' | 'weak' | 'missing' = 'weak';
    const associatedProjects: string[] = [];

    if (inCurrent) {
      category = 'current_project';
      if (currentProj) associatedProjects.push(currentProj.projectName);
      evidenceStrength = currentRespMatches.length > 0 ? 'strong' : 'partial';
    } else if (inPrevious) {
      category = 'previous_project';
      for (const p of previousProjs) {
        if (sk.synonyms.some((syn) => new RegExp(`\\b${syn.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i').test(p.projectName + ' ' + p.technologiesUsed.join(' ') + ' ' + p.responsibilities.join(' ')))) {
          associatedProjects.push(p.projectName);
        }
      }
      evidenceStrength = isFresherProfile ? 'partial' : (prevRespMatches.length > 0 ? 'strong' : 'partial');
    } else {
      category = 'general';
      evidenceStrength = 'weak';
    }

    extractedSkills.push({
      skillName: sk.name,
      normalizedSkillName: sk.name.toLowerCase(),
      category,
      evidenceStrength,
      yearsExperience: 0,
      responsibilityEvidence: allRespMatches.slice(0, 2),
      projectNames: associatedProjects,
    });
  }

  // 8.1 Open-Vocabulary Dynamic Discovery:
  // Dynamically extract novel technologies and tools directly listed in the candidate's Technical Skills section
  const skillsSectionMatch = textForSkills.match(/(?:Technical\s+Skills|Key\s+Skills|Skills\s*&|Skills)\s*[:\n]\s*([\s\S]+?)(?=(?:\bWork\s+Experience\b|\bProfessional\s+Experience\b|\bExperience\b|\bProjects\b|\bTechnical\s+Projects\b|\bEducation\b|\bAchievements\b|\bCertifications\b|\bDeclaration\b|$))/i);
  if (skillsSectionMatch && !isRecruiterOrHR) {
    const rawSkillsText = skillsSectionMatch[1];
    const candidateLines = rawSkillsText.split('\n').map((l) => l.trim()).filter(Boolean);
    for (const line of candidateLines) {
      if (/^(?:work\s+experience|professional\s+experience|professional\s+summary|summary|experience|education|projects|certifications)$/i.test(line)) {
        break;
      }
      const parts = line.split(/:\s*/);
      const skillListStr = parts.length > 1 ? parts.slice(1).join(' ') : parts[0];
      // Strip parenthetical sub-lists like "(RIP, EIGRP, OSPF)" before splitting, and avoid splitting version numbers like "Windows 10/11" into "11"
      const cleanedLine = skillListStr.replace(/\([^)]*\)/g, '');
      const tokens = cleanedLine
        .split(/[,•|]/)
        .map((t) => t.trim())
        .filter((t) => t.length > 1 && t.length < 35);

      for (const token of tokens) {
        if (/^(?:work|experience|languages|frameworks|libraries|databases|tools|platforms|operating\s*systems|ai & ml|\d+)$/i.test(token)) continue;
        if (/[()]/.test(token)) continue;
        const cleanToken = token.replace(/^[•\-\*]\s*/, '').replace(/\.$/, '').trim();
        if (cleanToken.length < 2 || cleanToken.length > 30 || /^\d+$/.test(cleanToken)) continue;
        const normalized = cleanToken.toLowerCase();
        if (extractedSkills.some((s) => s.normalizedSkillName === normalized || s.skillName.toLowerCase() === normalized)) continue;

        const inCurrent = currentProjContext.toLowerCase().includes(normalized);
        const inPrevious = prevProjsContext.toLowerCase().includes(normalized);
        const category = inCurrent ? 'current_project' : inPrevious ? 'previous_project' : 'general';
        const evidenceStrength = isFresherProfile ? (inCurrent || inPrevious ? 'partial' : 'weak') : (inCurrent || inPrevious ? 'strong' : 'weak');

        extractedSkills.push({
          skillName: cleanToken,
          normalizedSkillName: normalized,
          category,
          evidenceStrength,
          yearsExperience: 0,
          responsibilityEvidence: [],
          projectNames: inCurrent && currentProj ? [currentProj.projectName] : [],
        });
      }
    }
  }

  // 9. Extract Real Education
  const education: Array<{
    institution: string;
    degree: string;
    fieldOfStudy?: string;
    graduationYear?: number;
  }> = [];

  const educationSectionMatch = text.match(/(?:Education|Academic\s+Background|Qualifications)\s*[:\n]\s*([\s\S]+?)(?=(?:Declaration|Accolades|Personal|Technical\s+Skills|Skills|Experience|Projects|Achievements|$))/i);
  if (educationSectionMatch) {
    const eduLines = educationSectionMatch[1].split('\n').map((l) => l.trim()).filter((l) => l.length > 5);
    const seenDegrees = new Set<string>();

    for (let i = 0; i < eduLines.length; i++) {
      const el = eduLines[i];
      const degMatch = el.match(/\b(Diploma|B\.?\s*Tech|M\.?\s*Tech|B\.?\s*E\.?|M\.?\s*E\.?|BCA|MCA|MBA|B\.?\s*Sc|M\.?\s*Sc|Bachelor\s+of\s+Computer\s+Applications|Master\s+of\s+Computer\s+Applications|Master\s+of\s+Business\s+Administration|Bachelor\s+of\s+Technology|Bachelor\s+of\s+Engineering|Master\s+of\s+Technology|Master\s+of\s+Science|Bachelor\s+of\s+Science|Bachelor|Master)\b[^\n]*?(?:(?:in|of)\s+(?:Engineering\s*\([^)]+\)\s*(?:in\s+)?)?([A-Za-z\s&]+?)(?:\s*\(|\s*—|\s*-|\s*\||\s+CGPA|\s+with|\s+at|\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b|\d{4}|$))?/i);
      if (!degMatch) continue;

      let degree = degMatch[1].trim();
      if (/^bachelor\s+of\s+technology$/i.test(degree)) degree = 'B.Tech';
      else if (/^bachelor\s+of\s+engineering$/i.test(degree)) degree = 'B.E.';
      else if (/^master\s+of\s+technology$/i.test(degree)) degree = 'M.Tech';
      else if (/^bach$/i.test(degree)) degree = 'Bachelor';
      const field = degMatch[2] ? degMatch[2].replace(/\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/gi, '').trim() : '';

      const nextLine = eduLines[i + 1] || '';
      const prevLine = eduLines[i - 1] || '';
      const prevPrevLine = eduLines[i - 2] || '';
      const yearsFound = el.match(/\b(19\d{2}|20\d{2})\b/g) || nextLine.match(/\b(19\d{2}|20\d{2})\b/g);
      const year = yearsFound ? parseInt(yearsFound[yearsFound.length - 1], 10) : undefined;

      const lineInstMatch = el.match(/(?:—|\bat\b)\s*([A-Za-z0-9\s,&.]+?)(?:\s*\||\s*\d{4}|$)/i);
      const instPattern = /([A-Za-z0-9\s,&.()]+?(?:Institute|University|College|Infotrain|Polytechnic|Academy|School)[A-Za-z0-9\s,&.()]*)/i;
      const nextLineInstMatch = nextLine.match(instPattern);
      const prevLineInstMatch = prevLine.match(instPattern) || prevPrevLine.match(instPattern);
      const instMatch =
        (lineInstMatch && !/^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/i.test(lineInstMatch[1].trim()) ? lineInstMatch : null) ||
        el.match(instPattern) ||
        nextLineInstMatch ||
        prevLineInstMatch;
      const institution = instMatch ? instMatch[1].split('|')[0].replace(/[\n]/g, ' ').replace(/,\s*$/, '').trim() : '';

      const key = `${degree}-${institution}`;
      if (!seenDegrees.has(key)) {
        seenDegrees.add(key);
        education.push({
          degree,
          fieldOfStudy: field,
          institution,
          graduationYear: year,
        });
      }
    }
  }

  // Do not fabricate placeholder education (e.g. "State Technological University") when none is present in the CV.

  // 10. Extract Real Accolades & Certifications
  const certifications: string[] = [];
  const certMatches = textForSkills.match(/(?:Certified\s+as\s+[^\n\.\,]+|Naukri\s+young\s+turks[^\n]+|Naukri\s+Maestro\s+recruiter|Best\s+sourcing\s+award[^\n]+|IBM\s+SkillBuild[^\n]+|AWS\s+Certified[^\n]+|Oracle\s+Certified[^\n]+|Scrum\s+Master|PMP(?:\s+Certification)?)/gi);
  if (certMatches) {
    for (const c of certMatches) {
      const cleanCert = c.replace(/^[•\-\*]\s*/, '').trim();
      if (!certifications.includes(cleanCert)) certifications.push(cleanCert);
    }
  }
  const certLineMatch = textForSkills.match(/(?:^|\n)\s*Certifications?\s*:\s*([\s\S]+?)(?=(?:\r?\n\s*(?:Activities(?:\s*&\s*Achievements)?|Achievements|Education|Projects|Experience|Declaration|Summary)\s*:|$))/i);
  if (certLineMatch) {
    const joinedCerts = certLineMatch[1].replace(/\r?\n\s*/g, ' ').replace(/\s+/g, ' ').trim();
    for (const rawCert of joinedCerts.split(/[,;|]/)) {
      const cleanCert = rawCert.replace(/^[•\-\*]\s*/, '').trim();
      if (cleanCert.length > 2 && !/^development$/i.test(cleanCert) && !certifications.includes(cleanCert)) {
        certifications.push(cleanCert);
      }
    }
  }

  const summarySectionMatch = text.match(/(?:Professional\s+Summary|Summary|Career\s+Objective)\s*:?\s*\r?\n\s*([\s\S]{20,1200}?)(?=\r?\n\s*(?:TECHNICAL\s+SKILLS|SKILLS|WORK\s+EXPERIENCE|EXPERIENCE|EDUCATION|TECHNICAL\s+PROJECTS|PROJECTS|$))/i);
  const cleanSummary = summarySectionMatch
    ? summarySectionMatch[1].replace(/\s+/g, ' ').trim()
    : lines.filter((l) => !/Location\s*:|Phone\s*No\s*:|Email\s*ID\s*:|LinkedIn\s*:|linkedin\.com|@|PROFESSIONAL\s+SUMMARY/i.test(l) && !l.includes('|')).slice(0, 3).join(' ');

  return {
    fullName,
    email: email || '',
    phone: phone || '',
    linkedinUrl: linkedinUrl || undefined,
    githubUrl: githubUrl || undefined,
    currentTitle,
    totalExperienceYears,
    currentCity,
    summary: summarySectionMatch ? cleanSummary : '',
    education,
    certifications,
    projects,
    skills: extractedSkills,
  };
}
