import {
  AcademyAssessment,
  AcademyCourse,
  AcademyLesson,
  AcademyModule,
} from '../models/Academy.js';

interface SeedLesson {
  title: string;
  estimatedMinutes: number;
  isFreePreview?: boolean;
  contentMarkdown: string;
  keyTakeaways: string[];
  exercisePrompt: string;
}

interface SeedCourse {
  slug: string;
  title: string;
  shortDescription: string;
  overview: string;
  learningObjectives: string[];
  targetAudience: string;
  difficultyLevel: 'Beginner' | 'Intermediate' | 'All Levels';
  estimatedMinutes: number;
  priceRupees: number;
  prerequisites: string[];
  faqs: Array<{ question: string; answer: string }>;
  modules: Array<{ title: string; lessons: SeedLesson[] }>;
  assessment: {
    title: string;
    questions: Array<{
      questionId: string;
      prompt: string;
      options: string[];
      correctIndex: number;
      explanation: string;
    }>;
  };
}

export const ACADEMY_COURSES_CATALOG: SeedCourse[] = [
  {
    slug: 'professional-resume-building',
    title: 'Professional Resume Building',
    shortDescription: 'Structure evidence-backed resumes that clearly communicate employment, project impact, and verified skills.',
    overview:
      'Learn how recruiters and modern hiring systems evaluate resumes. This course teaches you how to structure career history, write crisp summaries, separate employers from projects, present technical and functional skills with evidence, and avoid common ATS pitfalls.',
    learningObjectives: [
      'Organize resume sections in clean reverse-chronological reading order',
      'Write concise, factual professional summaries without buzzword stuffing',
      'Present employment roles, nested projects, and measurable responsibilities',
      'Format resumes for reliable ATS and human recruiter readability',
    ],
    targetAudience: 'Freshers, working professionals, and career switchers',
    difficultyLevel: 'Beginner',
    estimatedMinutes: 45,
    priceRupees: 99,
    prerequisites: ['Basic familiarity with your work or academic history'],
    faqs: [
      { question: 'Do I need to upload a resume on Workezzy before taking this course?', answer: 'No. You can purchase and complete this course without uploading a resume.' },
      { question: 'Does completing this course guarantee job placement?', answer: 'No. This is an educational career-readiness course and does not guarantee employment or salary outcomes.' },
    ],
    modules: [
      {
        title: 'Module 1: Resume Architecture & Summaries',
        lessons: [
          {
            title: 'Understanding Resume Structure',
            estimatedMinutes: 5,
            isFreePreview: true,
            contentMarkdown:
              'A strong resume uses a predictable single-column or cleanly separated hierarchy: Header (Name, City, Email, Phone, LinkedIn/GitHub) -> Professional Summary -> Work Experience (with nested projects) -> Education -> Certifications.\n\nAvoid placing critical dates or job titles inside decorative graphics or text boxes that scramble reading order.',
            keyTakeaways: ['Keep layout clean and scannable', 'Use standard section headings', 'Put the most relevant experience first'],
            exercisePrompt: 'Audit your current resume header and list any missing contact or portfolio links.',
          },
          {
            title: 'Writing Professional Summaries',
            estimatedMinutes: 5,
            contentMarkdown:
              'Your professional summary should state your core role, total years of verified experience, primary domain/stack, and 1–2 concrete deliverables in 3–4 lines.\n\nAvoid generic claims like "hardworking team player". Replace them with specific capabilities supported by your work history.',
            keyTakeaways: ['Lead with role and experience', 'Anchor claims to real tools and domains', 'Keep summaries under 60 words'],
            exercisePrompt: 'Draft a 3-sentence professional summary referencing only skills you have actually used.',
          },
          {
            title: 'Presenting Employment Experience',
            estimatedMinutes: 6,
            contentMarkdown:
              'Each employment block must clearly list: Employer Name, Job Title/Designation, Location, Start Date, and End Date (or Present).\n\nIf you held multiple roles or promotions at the same company, list each role with its own date range so tenure is never double-counted.',
            keyTakeaways: ['Include exact month/year dates', 'Separate distinct roles at one employer', 'State responsibilities factually'],
            exercisePrompt: 'Format your most recent role with exact start/end months and 3 outcome-focused bullets.',
          },
        ],
      },
      {
        title: 'Module 2: Projects, Skills & ATS Hygiene',
        lessons: [
          {
            title: 'Describing Projects and Responsibilities',
            estimatedMinutes: 6,
            contentMarkdown:
              'Recruiters look for project-level proof. For each project, state the project name, associated employer (or Academic/Personal), your specific role, technologies used, and what you built or delivered.\n\nExample: "Built idempotent webhook processor in Node.js and Redis, cutting duplicate settlement retries."',
            keyTakeaways: ['Tie skills to specific project actions', 'Distinguish personal/academic projects from paid employment', 'Avoid vague team-only descriptions'],
            exercisePrompt: 'Rewrite one project bullet using the Action + Tool + Deliverable pattern.',
          },
          {
            title: 'Presenting Technical and Functional Skills',
            estimatedMinutes: 5,
            contentMarkdown:
              'Group skills logically (Languages, Frameworks, Databases, Cloud/Tools, Functional Competencies). Never list a skill in your summary or skills block unless you are prepared to explain where you learned or applied it.',
            keyTakeaways: ['Separate project-backed skills from general familiarity', 'Use standard industry names', 'Keep lists accurate'],
            exercisePrompt: 'Tag each skill on your resume as Current Project, Previous Project, or General Knowledge.',
          },
          {
            title: 'Understanding ATS-Friendly Resumes',
            estimatedMinutes: 5,
            contentMarkdown:
              'Applicant Tracking Systems and AI parsers extract plain text from PDFs and DOCX files. Heavy multi-column tables, icons for headings, and scanned image PDFs reduce extraction accuracy. Always export text-selectable PDFs.',
            keyTakeaways: ['Export text-selectable PDFs', 'Avoid image-only text', 'Use clear bullet characters'],
            exercisePrompt: 'Open your PDF resume and verify you can highlight and copy every line cleanly.',
          },
          {
            title: 'Common Resume Mistakes',
            estimatedMinutes: 5,
            contentMarkdown:
              'Top mistakes include: overlapping date math errors, claiming full company tenure for a 2-month tool, copying JD text verbatim, and forgetting to update contact details or notice period.',
            keyTakeaways: ['Verify date consistency', 'Never copy-paste JD buzzwords', 'Proofread numbers and links'],
            exercisePrompt: 'Check your resume dates for overlaps or gaps and verify total experience math.',
          },
          {
            title: 'Sample Resume Templates & Checklist',
            estimatedMinutes: 8,
            contentMarkdown:
              'Standard Chronological Template:\n[Full Name] | [City] | [Email] | [Phone] | [LinkedIn]\nSUMMARY: [Role + Years + Core Stack]\nEXPERIENCE: [Company] | [Title] | [MMM YYYY - MMM YYYY]\n- [Responsibility/Deliverable]\nProject: [Name] ([MMM YYYY - MMM YYYY]) - [Stack & Impact]\nEDUCATION: [Degree, Field, Institution, Year]\nCERTIFICATIONS: [Separate line per certification]',
            keyTakeaways: ['Use consistent date formatting', 'Keep certifications separate from skills', 'Review before uploading'],
            exercisePrompt: 'Map your own background onto the chronological template above.',
          },
        ],
      },
    ],
    assessment: {
      title: 'Professional Resume Building — Final Assessment',
      questions: [
        {
          questionId: 'prb_q1',
          prompt: 'Which resume format best preserves reading order for both ATS parsers and recruiters?',
          options: ['Scanned image PDF', 'Text-selectable single-column or cleanly separated layout', 'Text inside PNG screenshots', 'Multi-page decorative tables'],
          correctIndex: 1,
          explanation: 'Text-selectable structured layouts preserve exact reading order and prevent parsing errors.',
        },
        {
          questionId: 'prb_q2',
          prompt: 'How should multiple promotions at the same employer be presented?',
          options: ['Merge all titles into one generic line', 'List each role separately with its own start and end dates', 'Omit earlier roles', 'Count the tenure twice'],
          correctIndex: 1,
          explanation: 'Listing each role with its own dates shows progression clearly without double-counting tenure.',
        },
        {
          questionId: 'prb_q3',
          prompt: 'What makes skill evidence credible to a recruiter?',
          options: ['Repeating the keyword 10 times', 'Demonstrating the skill inside specific project responsibilities', 'Listing every trending tool', 'Using smaller fonts'],
          correctIndex: 1,
          explanation: 'Recruiters evaluate where and how a skill was actually applied in projects or work.',
        },
      ],
    },
  },
  {
    slug: 'interview-preparation-essentials',
    title: 'Interview Preparation Essentials',
    shortDescription: 'Master self-introductions, behavioral STAR answers, technical/functional rounds, and salary discussions.',
    overview:
      'Prepare systematically for HR, behavioral, and technical/functional interviews. Learn structured storytelling using the STAR method, how to handle tricky questions, and professional interview etiquette.',
    learningObjectives: [
      'Deliver a crisp 60-second professional self-introduction',
      'Answer behavioral questions using the Situation-Task-Action-Result (STAR) method',
      'Prepare effectively for technical and domain-specific problem solving',
      'Navigate compensation discussions professionally',
    ],
    targetAudience: 'Job seekers preparing for HR, technical, or functional interviews',
    difficultyLevel: 'Beginner',
    estimatedMinutes: 90,
    priceRupees: 149,
    prerequisites: ['An updated resume or clear summary of your projects'],
    faqs: [
      { question: 'Is this suitable for non-IT candidates?', answer: 'Yes. The STAR method, HR preparation, etiquette, and salary negotiation lessons apply across IT and non-IT roles.' },
    ],
    modules: [
      {
        title: 'Module 1: Foundations & HR Rounds',
        lessons: [
          {
            title: 'Preparing for an Interview',
            estimatedMinutes: 10,
            isFreePreview: true,
            contentMarkdown:
              'Before any interview, research the company, re-read the Job Description line by line, and map 3 of your real projects to the mandatory skills listed in the JD.',
            keyTakeaways: ['Map JD requirements to your real projects', 'Test your audio/video 15 minutes early', 'Prepare 2 thoughtful questions for the interviewer'],
            exercisePrompt: 'Take a target JD and write one matching project example for each top requirement.',
          },
          {
            title: 'Professional Self-Introduction',
            estimatedMinutes: 10,
            contentMarkdown:
              'Structure your "Tell me about yourself" in 3 parts: Present (current role/education and core strength), Past (key project or achievement), and Future (why this role fits your career direction). Keep it under 90 seconds.',
            keyTakeaways: ['Use Present-Past-Future structure', 'Avoid reciting your entire resume word-for-word', 'End with enthusiasm for the role'],
            exercisePrompt: 'Write and time your 60-second introduction aloud.',
          },
          {
            title: 'HR Interview Questions',
            estimatedMinutes: 12,
            contentMarkdown:
              'Common HR questions test clarity, reliability, and cultural fit: "Why are you looking for a change?", "What is your notice period?", and "Tell me about a challenge you faced." Answer honestly and constructively without criticizing past employers.',
            keyTakeaways: ['Stay positive when discussing past employers', 'Be transparent about notice period and location', 'Support strengths with examples'],
            exercisePrompt: 'Draft a 2-sentence constructive answer for why you are seeking a new opportunity.',
          },
          {
            title: 'Behavioral Interview Techniques & STAR Method',
            estimatedMinutes: 15,
            contentMarkdown:
              'The STAR framework keeps behavioral answers concrete:\n- Situation: Brief context.\n- Task: Your specific responsibility.\n- Action: What YOU actually did (use "I", not just "we").\n- Result: Measurable or observable outcome.',
            keyTakeaways: ['Focus 60% of the answer on Action and Result', 'Use "I" for your own contribution', 'Prepare 4 STAR stories before interviews'],
            exercisePrompt: 'Write one complete STAR story about resolving a production or customer issue.',
          },
        ],
      },
      {
        title: 'Module 2: Technical Rounds, Compensation & Etiquette',
        lessons: [
          {
            title: 'Technical & Functional Interview Preparation',
            estimatedMinutes: 15,
            contentMarkdown:
              'Explain your architecture or workflow clearly before jumping into details. If you do not know an answer, state what you do know and how you would verify or debug it rather than guessing.',
            keyTakeaways: ['Think aloud during problem solving', 'Clarify requirements before answering', 'Never bluff when uncertain'],
            exercisePrompt: 'Practice explaining your most complex project architecture in 3 minutes.',
          },
          {
            title: 'Salary Discussion',
            estimatedMinutes: 10,
            contentMarkdown:
              'Research market ranges for your experience and city before discussing CTC. Share current and expected CTC clearly when asked, and consider total compensation, role scope, and growth.',
            keyTakeaways: ['Know your current and expected CTC clearly', 'Discuss compensation professionally', 'Evaluate total role value'],
            exercisePrompt: 'Write down your target compensation range and key non-salary priorities.',
          },
          {
            title: 'Interview Etiquette',
            estimatedMinutes: 8,
            contentMarkdown:
              'Join 5–10 minutes early, maintain eye contact, dress professionally, mute notifications, and send a brief thank-you note after the interview.',
            keyTakeaways: ['Punctuality builds immediate trust', 'Keep environment quiet and well-lit', 'Follow up politely'],
            exercisePrompt: 'Create a 5-point pre-interview environment checklist.',
          },
          {
            title: 'Practice Assessment Prep',
            estimatedMinutes: 10,
            contentMarkdown:
              'Review your STAR stories, self-introduction, and technical fundamentals before attempting the final assessment.',
            keyTakeaways: ['Consistency across resume and spoken answers matters', 'Practice concise responses'],
            exercisePrompt: 'Review all 4 STAR stories and check they match your resume.',
          },
        ],
      },
    ],
    assessment: {
      title: 'Interview Preparation Essentials — Practice Assessment',
      questions: [
        {
          questionId: 'ipe_q1',
          prompt: 'What does the "A" in the STAR behavioral interview method stand for?',
          options: ['Assumption', 'Action', 'Agreement', 'Assessment'],
          correctIndex: 1,
          explanation: 'STAR stands for Situation, Task, Action, and Result.',
        },
        {
          questionId: 'ipe_q2',
          prompt: 'How should you respond if you do not know the answer to a technical question?',
          options: ['Invent an answer confidently', 'State what you know honestly and explain how you would investigate or solve it', 'Change the topic', 'End the interview'],
          correctIndex: 1,
          explanation: 'Honesty and structured problem-solving are valued over guessing.',
        },
        {
          questionId: 'ipe_q3',
          prompt: 'How long should an effective "Tell me about yourself" introduction typically be?',
          options: ['10 seconds', '60–90 seconds', '10 minutes', '20 minutes'],
          correctIndex: 1,
          explanation: 'A focused 60–90 second Present-Past-Future summary keeps the interviewer engaged.',
        },
      ],
    },
  },
  {
    slug: 'job-search-strategies',
    title: 'Job Search Strategies',
    shortDescription: 'Find relevant openings faster, decode job descriptions, track applications, and avoid recruitment scams.',
    overview:
      'Replace random mass-applying with a focused, trackable job search system. Learn how to read job descriptions accurately, use targeted keywords, spot fraudulent job offers, and follow up professionally.',
    learningObjectives: [
      'Decode mandatory vs preferred requirements in any JD',
      'Organize a repeatable application tracker',
      'Identify and avoid fake job scams and prohibited fee requests',
      'Write concise professional follow-up messages',
    ],
    targetAudience: 'Active job seekers across all experience levels',
    difficultyLevel: 'Beginner',
    estimatedMinutes: 45,
    priceRupees: 99,
    prerequisites: ['None'],
    faqs: [
      { question: 'Does this cover how to spot fake job scams?', answer: 'Yes, Lesson 7 covers red flags including upfront fees, unverified domains, and unsolicited payment requests.' },
    ],
    modules: [
      {
        title: 'Module 1: Targeting & JD Decoding',
        lessons: [
          {
            title: 'Identifying Suitable Job Opportunities',
            estimatedMinutes: 6,
            isFreePreview: true,
            contentMarkdown:
              'Applying to 20 well-matched roles yields better response rates than applying blindly to 200 unrelated postings. Match your core designation, experience band, and mandatory skills first.',
            keyTakeaways: ['Prioritize quality over blind volume', 'Check location and notice period fit'],
            exercisePrompt: 'List 3 target job titles that genuinely align with your background.',
          },
          {
            title: 'Understanding Job Descriptions',
            estimatedMinutes: 6,
            contentMarkdown:
              'Split every JD into three buckets: Mandatory skills (must-haves), Preferred skills (nice-to-haves), and Domain/Experience constraints. Focus on demonstrating project proof for the mandatory bucket.',
            keyTakeaways: ['Separate must-haves from nice-to-haves', 'Verify domain and shift requirements'],
            exercisePrompt: 'Pick one live JD and highlight its mandatory skills vs preferred skills.',
          },
          {
            title: 'Selecting Relevant Job Portals & Keywords',
            estimatedMinutes: 6,
            contentMarkdown:
              'Use role-specific portals, company career pages, and Workezzy’s evidence-based matching. Search using exact role titles plus 2–3 core skills or abbreviations (e.g., "K8s" OR "Kubernetes").',
            keyTakeaways: ['Combine exact titles with core skills', 'Use recognized aliases when searching'],
            exercisePrompt: 'Create 3 Boolean search strings for your target role.',
          },
          {
            title: 'Customizing & Tracking Applications',
            estimatedMinutes: 6,
            contentMarkdown:
              'Keep a simple tracker recording: Company, Role, Date Applied, Contact/Portal, Status, and Follow-up Date. Tailor your summary to highlight relevant project evidence truthfully.',
            keyTakeaways: ['Never apply twice to the same opening', 'Maintain a clean application log'],
            exercisePrompt: 'Set up a 6-column application tracking sheet.',
          },
        ],
      },
      {
        title: 'Module 2: Safety & Follow-Up',
        lessons: [
          {
            title: 'Identifying Recruitment Scams',
            estimatedMinutes: 7,
            contentMarkdown:
              'Legitimate employers and verified agencies NEVER ask candidates to pay security deposits, laptop fees, or interview charges for job offers. Always verify sender domains and report suspicious postings.',
            keyTakeaways: ['Never pay money for a job offer', 'Verify official company domains', 'Report suspicious recruiters immediately'],
            exercisePrompt: 'Review 3 red flags of fake job emails.',
          },
          {
            title: 'Professional Follow-Up',
            estimatedMinutes: 6,
            contentMarkdown:
              'Wait 5–7 business days after an application or interview before sending one polite, concise follow-up reiterating your interest and key qualification.',
            keyTakeaways: ['Keep follow-ups polite and brief', 'Avoid daily spamming'],
            exercisePrompt: 'Draft a 4-line polite post-interview follow-up email.',
          },
        ],
      },
    ],
    assessment: {
      title: 'Job Search Strategies — Final Assessment',
      questions: [
        {
          questionId: 'jss_q1',
          prompt: 'Which is a major red flag indicating a potential recruitment scam?',
          options: ['A technical interview assignment', 'Asking the candidate to pay an upfront security deposit or registration fee for an offer', 'Asking for notice period details', 'Scheduling a video call'],
          correctIndex: 1,
          explanation: 'Legitimate employers never charge candidates fees to receive a job offer.',
        },
        {
          questionId: 'jss_q2',
          prompt: 'How long should you typically wait before sending a polite follow-up after an interview?',
          options: ['2 hours', '5–7 business days', '6 months', 'Never'],
          correctIndex: 1,
          explanation: 'Waiting 5–7 business days respects hiring timelines while showing continued interest.',
        },
      ],
    },
  },
  {
    slug: 'linkedin-profile-optimization',
    title: 'LinkedIn Profile Optimization',
    shortDescription: 'Craft searchable headlines, credible About sections, skill proof, and professional recruiter outreach.',
    overview:
      'Turn your LinkedIn profile into an accurate, searchable professional showcase. Learn how recruiters filter profiles, how to write effective headlines and About sections, and how to network respectfully.',
    learningObjectives: [
      'Write a clear, keyword-accurate LinkedIn headline',
      'Build an About section backed by real projects and outcomes',
      'Message recruiters professionally without copy-paste spam',
      'Configure visibility and privacy settings safely',
    ],
    targetAudience: 'Students, professionals, and job seekers',
    difficultyLevel: 'Beginner',
    estimatedMinutes: 45,
    priceRupees: 99,
    prerequisites: ['A LinkedIn account'],
    faqs: [
      { question: 'Does this cover privacy settings?', answer: 'Yes, Lesson 6 covers controlling public visibility, Open-to-Work settings, and contact safety.' },
    ],
    modules: [
      {
        title: 'Module 1: Profile Setup & Storytelling',
        lessons: [
          {
            title: 'Professional Profile Setup & Headlines',
            estimatedMinutes: 8,
            isFreePreview: true,
            contentMarkdown:
              'Your headline appears in every recruiter search result. Use the formula: [Target/Current Role] | [Top 3 Core Skills] | [Domain/Experience]. Avoid vague slogans.',
            keyTakeaways: ['Use a clean, clear headshot', 'Put your primary role and core stack in the headline'],
            exercisePrompt: 'Write a new LinkedIn headline under 120 characters.',
          },
          {
            title: 'Writing an About Section & Presenting Experience',
            estimatedMinutes: 10,
            contentMarkdown:
              'Write your About section in first person, highlighting what you build or manage, your core tools, and 2–3 concrete project achievements. Ensure dates match your resume.',
            keyTakeaways: ['Keep LinkedIn dates consistent with your resume', 'Highlight concrete deliverables'],
            exercisePrompt: 'Draft a 120-word About section matching your resume summary.',
          },
        ],
      },
      {
        title: 'Module 2: Networking, Outreach & Privacy',
        lessons: [
          {
            title: 'Professional Networking & Communicating with Recruiters',
            estimatedMinutes: 12,
            contentMarkdown:
              'When messaging a recruiter, attach context in 3 sentences: the exact role you applied for, your relevant years/skills, and a polite ask. Never send "Hi" alone without context.',
            keyTakeaways: ['Personalize connection notes', 'Lead with role fit and respect their time'],
            exercisePrompt: 'Write a 3-sentence recruiter outreach message.',
          },
          {
            title: 'LinkedIn Job Search, Visibility & Privacy',
            estimatedMinutes: 15,
            contentMarkdown:
              'Use job alerts with exact filters, verify recruiter-only visibility if you are currently employed, and avoid posting sensitive phone numbers or personal documents publicly.',
            keyTakeaways: ['Protect personal contact info', 'Configure Open-to-Work visibility thoughtfully'],
            exercisePrompt: 'Audit your LinkedIn privacy settings.',
          },
        ],
      },
    ],
    assessment: {
      title: 'LinkedIn Profile Optimization — Final Assessment',
      questions: [
        {
          questionId: 'lpo_q1',
          prompt: 'What should a strong LinkedIn headline prioritize?',
          options: ['Motivational quotes', 'Your role, core skills, and domain focus', 'Only your university name', 'Personal hobbies'],
          correctIndex: 1,
          explanation: 'Recruiters search by role titles and core skills.',
        },
        {
          questionId: 'lpo_q2',
          prompt: 'Why should your LinkedIn employment dates match your uploaded resume?',
          options: ['They do not need to match', 'Consistency builds recruiter trust and prevents verification discrepancies', 'LinkedIn deletes mismatched profiles', 'Only freshers need matching dates'],
          correctIndex: 1,
          explanation: 'Discrepancies between resume and LinkedIn dates raise verification flags.',
        },
      ],
    },
  },
  {
    slug: 'career-readiness-for-freshers',
    title: 'Career Readiness for Freshers',
    shortDescription: 'Bridge the campus-to-corporate transition with fresher resumes, academic project storytelling, and workplace etiquette.',
    overview:
      'Designed specifically for final-year students and recent graduates. Learn how to present academic and internship projects credibly, write professional emails, communicate effectively in teams, and plan your first year at work.',
    learningObjectives: [
      'Present academic lab projects and internships without inflating experience',
      'Write clear professional emails and workplace messages',
      'Navigate corporate etiquette and team collaboration',
      'Prepare confidently for campus and off-campus fresher interviews',
    ],
    targetAudience: 'Final-year students and recent graduates (0–1 years experience)',
    difficultyLevel: 'Beginner',
    estimatedMinutes: 120,
    priceRupees: 199,
    prerequisites: ['None'],
    faqs: [
      { question: 'Should academic projects be listed as full-time work experience?', answer: 'No. Always label academic projects and internships accurately—employers respect honesty and project depth.' },
    ],
    modules: [
      {
        title: 'Module 1: Campus to Career Foundation',
        lessons: [
          {
            title: 'Understanding Career Opportunities & Identifying Strengths',
            estimatedMinutes: 15,
            isFreePreview: true,
            contentMarkdown:
              'Explore entry-level tracks across software engineering, QA/testing, technical support, operations, finance, and HR. Map your strongest coursework and hands-on projects to 1–2 realistic entry roles.',
            keyTakeaways: ['Pick 1–2 focused entry tracks', 'Match your projects to real job responsibilities'],
            exercisePrompt: 'List your top 3 strengths backed by coursework or college events.',
          },
          {
            title: 'Building a Fresher Resume & Presenting Academic Projects',
            estimatedMinutes: 25,
            contentMarkdown:
              'As a fresher, your Academic Projects and Internships are your primary evidence. State the problem statement, your exact contribution, tools used, and what worked. Never label a 3-month college project as full-time employment.',
            keyTakeaways: ['Separate Internships from Academic Projects', 'Explain your own module in team projects'],
            exercisePrompt: 'Write a 4-bullet description of your final-year or lab project.',
          },
        ],
      },
      {
        title: 'Module 2: Workplace Communication & Planning',
        lessons: [
          {
            title: 'Communication Skills & Professional Email Writing',
            estimatedMinutes: 25,
            contentMarkdown:
              'Every professional email needs: a clear Subject Line, polite greeting, concise body (context + ask), and clean sign-off. Avoid SMS abbreviations in workplace communication.',
            keyTakeaways: ['Use specific subject lines', 'Proofread recipient and attachments before sending'],
            exercisePrompt: 'Draft an email applying for an entry-level role with your resume attached.',
          },
          {
            title: 'Workplace Etiquette, Interview Prep & Career Planning',
            estimatedMinutes: 35,
            contentMarkdown:
              'Show up on time, take notes in onboarding meetings, ask clarifying questions early, and set 30-60-90 day learning goals in your first job.',
            keyTakeaways: ['Reliability and curiosity set top freshers apart', 'Keep learning consistently'],
            exercisePrompt: 'Create a 90-day learning plan for your target entry role.',
          },
        ],
      },
    ],
    assessment: {
      title: 'Career Readiness for Freshers — Final Assessment',
      questions: [
        {
          questionId: 'crf_q1',
          prompt: 'How should a fresher classify their final-year college capstone project on a resume?',
          options: ['Full-time employment', 'Academic Project', 'Senior Architect role', 'Client consulting'],
          correctIndex: 1,
          explanation: 'Academic projects must be labeled as Academic Projects rather than full-time work.',
        },
        {
          questionId: 'crf_q2',
          prompt: 'What makes a professional job-application email effective?',
          options: ['Blank subject line and "PFA"', 'Specific subject line, brief role-fit summary, and polite sign-off', 'All-caps text', '5-page essay'],
          correctIndex: 1,
          explanation: 'Clear subject lines and concise context help recruiters review applications faster.',
        },
      ],
    },
  },
  {
    slug: 'hr-recruitment-fundamentals',
    title: 'HR Recruitment Fundamentals',
    shortDescription: 'Master end-to-end recruitment: JD intake, Boolean sourcing, evidence-based screening, ethics, and hiring metrics.',
    overview:
      'A practical foundation for aspiring recruiters, agency coordinators, and HR executives. Learn how to decode client requirements, distinguish mandatory vs preferred skills, screen resumes for real project evidence, coordinate interviews, and protect candidate privacy.',
    learningObjectives: [
      'Conduct structured client requirement intake and JD analysis',
      'Distinguish mandatory project-backed skills from general keywords',
      'Coordinate candidate interviews and professional status updates',
      'Apply recruitment ethics, privacy rules, and core hiring metrics',
    ],
    targetAudience: 'Aspiring HR recruiters, agency sourcers, and talent coordinators',
    difficultyLevel: 'Intermediate',
    estimatedMinutes: 120,
    priceRupees: 299,
    prerequisites: ['Interest in talent acquisition or HR operations'],
    faqs: [
      { question: 'Does this cover recruitment ethics and data privacy?', answer: 'Yes, Module 3 covers candidate consent, confidential data handling, and anti-discrimination practices.' },
    ],
    modules: [
      {
        title: 'Module 1: Intake, JD Analysis & Sourcing',
        lessons: [
          {
            title: 'Understanding Recruitment Processes & Client Requirements',
            estimatedMinutes: 20,
            isFreePreview: true,
            contentMarkdown:
              'End-to-end recruitment follows: Requirement Intake -> JD Analysis -> Sourcing -> Evidence Screening -> Client Submission -> Interview Coordination -> Offer & Onboarding. Strong intake prevents wasted sourcing cycles.',
            keyTakeaways: ['Confirm must-haves, budget, location, and notice period at intake', 'Align on alternate designations early'],
            exercisePrompt: 'List 6 essential intake questions to ask a hiring manager.',
          },
          {
            title: 'Job Description Analysis & Mandatory vs Preferred Skills',
            estimatedMinutes: 25,
            contentMarkdown:
              'Separate mandatory current-project skills, mandatory current-or-previous skills, acceptable OR-alternatives, and preferred skills. Never treat every word in a JD as a mandatory barrier.',
            keyTakeaways: ['Use OR-alternatives where the client accepts equivalent tools', 'Verify domain experience separately'],
            exercisePrompt: 'Break down a sample JD into Mandatory, OR-Alternative, and Preferred groups.',
          },
          {
            title: 'Candidate Sourcing & Resume Screening',
            estimatedMinutes: 25,
            contentMarkdown:
              'Do not shortlist merely on keyword count. Check whether the candidate actually applied the mandatory skill inside a dated project or employment responsibility, and verify notice period and location alignment.',
            keyTakeaways: ['Screen for project evidence, not keyword stuffing', 'Validate experience math from employment dates'],
            exercisePrompt: 'Compare two sample resumes and identify which has project-backed proof.',
          },
        ],
      },
      {
        title: 'Module 2: Coordination, Ethics & Metrics',
        lessons: [
          {
            title: 'Candidate Fitment, Interview Coordination & Communication',
            estimatedMinutes: 25,
            contentMarkdown:
              'Send clear interview invites with agenda, panel details, and preparation notes. Keep candidates informed promptly on feedback and next steps.',
            keyTakeaways: ['Timely communication improves offer acceptance', 'Brief candidates clearly before interviews'],
            exercisePrompt: 'Write a structured interview confirmation message.',
          },
          {
            title: 'Recruitment Ethics, Privacy & Metrics',
            estimatedMinutes: 25,
            contentMarkdown:
              'Protect candidate contact details and CVs strictly for authorized roles; never share resumes without consent or charge candidates fees. Track Time-to-Fill, Submission-to-Interview ratio, and Offer Acceptance Rate.',
            keyTakeaways: ['Respect candidate consent and data privacy', 'Track conversion ratios at each funnel stage'],
            exercisePrompt: 'Calculate Submission-to-Interview ratio for 20 submissions resulting in 6 interviews.',
          },
        ],
      },
    ],
    assessment: {
      title: 'HR Recruitment Fundamentals — Final Assessment',
      questions: [
        {
          questionId: 'hrf_q1',
          prompt: 'Why should recruiters screen resumes for project-level evidence rather than raw keyword count?',
          options: ['Keywords are always accurate', 'Project evidence verifies whether the candidate actually applied the skill in real deliverables', 'It takes longer', 'Only freshers use keywords'],
          correctIndex: 1,
          explanation: 'Project evidence distinguishes practical experience from superficial keyword listing.',
        },
        {
          questionId: 'hrf_q2',
          prompt: 'Which practice violates recruitment privacy and ethics?',
          options: ['Obtaining candidate consent before sharing their CV with a client', 'Sharing a candidate’s private resume or contact info with unrelated third parties without authorization', 'Sending interview feedback', 'Tracking time-to-fill'],
          correctIndex: 1,
          explanation: 'Candidate CVs and personal data must only be shared with explicit authorization.',
        },
      ],
    },
  },
];

export async function seedAcademyCatalog(): Promise<void> {
  for (const c of ACADEMY_COURSES_CATALOG) {
    let course = await AcademyCourse.findOne({ slug: c.slug });
    if (!course) {
      course = await AcademyCourse.create({
        slug: c.slug,
        title: c.title,
        shortDescription: c.shortDescription,
        overview: c.overview,
        learningObjectives: c.learningObjectives,
        targetAudience: c.targetAudience,
        difficultyLevel: c.difficultyLevel,
        estimatedMinutes: c.estimatedMinutes,
        priceRupees: c.priceRupees,
        gstRatePercent: 18,
        thumbnailUrl: `/academy-thumbnails/${c.slug}.svg`,
        prerequisites: c.prerequisites,
        deliveryFormat: 'Self-paced text lessons, practical exercises & MCQ assessment',
        accessValidityDays: 365,
        refundEligibility:
          'Eligible for full refund within 7 days if less than 20% of lessons are completed and no certificate is issued.',
        faqs: c.faqs,
        isPublished: true,
        completionThresholdPercent: 100,
        passingScorePercent: 70,
      });
    }

    const existingModules = await AcademyModule.countDocuments({ courseId: course._id });
    if (existingModules === 0) {
      let lessonOrder = 1;
      for (let mIdx = 0; mIdx < c.modules.length; mIdx++) {
        const modData = c.modules[mIdx];
        const mod = await AcademyModule.create({
          courseId: course._id,
          title: modData.title,
          order: mIdx + 1,
        });
        for (const l of modData.lessons) {
          await AcademyLesson.create({
            courseId: course._id,
            moduleId: mod._id,
            title: l.title,
            order: lessonOrder++,
            estimatedMinutes: l.estimatedMinutes,
            isFreePreview: Boolean(l.isFreePreview),
            contentMarkdown: l.contentMarkdown,
            keyTakeaways: l.keyTakeaways,
            exercisePrompt: l.exercisePrompt,
          });
        }
      }
    }

    const existingAssessment = await AcademyAssessment.findOne({ courseId: course._id });
    if (!existingAssessment) {
      await AcademyAssessment.create({
        courseId: course._id,
        title: c.assessment.title,
        passingScorePercent: 70,
        questions: c.assessment.questions,
      });
    }
  }
}
