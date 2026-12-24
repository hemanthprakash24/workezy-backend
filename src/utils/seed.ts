import bcrypt from 'bcryptjs';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Client } from '../models/Client.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { JobRequirementSkill } from '../models/JobRequirementSkill.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { Candidate } from '../models/Candidate.js';
import { CandidateProject } from '../models/CandidateProject.js';
import { CandidateSkill } from '../models/CandidateSkill.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { Subscription } from '../models/Subscription.js';
import { SystemSettings } from '../models/SystemSettings.js';
import { MatchingEngine } from '../services/matchingEngine.js';
import { ROLES, MATCH_RULES, REQUIREMENT_STATUS, SKILL_CATEGORIES, EVIDENCE_STRENGTH } from '../config/constants.js';

export async function seedInitialData() {
  try {
    console.log('[Seed] Beginning complete Workessy UAT dataset initialization...');

    const targetAdminEmail = (process.env.SUPER_ADMIN_EMAIL || 'hr@workezzy.co.in').trim().toLowerCase();
    let superAdmin = await User.findOne({ email: targetAdminEmail });
    if (!superAdmin) {
      const legacyAdmin = await User.findOne({ email: 'admin@workessy.com', role: ROLES.SUPER_ADMIN });
      if (legacyAdmin) {
        legacyAdmin.email = targetAdminEmail;
        legacyAdmin.isVerified = true;
        await legacyAdmin.save();
        superAdmin = legacyAdmin;
        console.log(`[Seed] Super Admin email updated to ${targetAdminEmail}`);
      }
    }

    // 1. Seed System Settings
    let settings = await SystemSettings.findOne();
    const isProduction = process.env.NODE_ENV === 'production';
    const isStrict = isProduction || process.env.APP_ENV === 'staging' || process.env.NODE_ENV === 'staging';
    if (settings && isStrict && process.env.FORCE_SEED !== 'true') {
      console.log('[Seed] Existing strict-environment database detected; skipping heavy UAT re-seed.');
      return;
    }
    if (!settings) {
      settings = await SystemSettings.create({
        requirementSlotPriceRupees: 2500,
        profilePackage30PriceRupees: 999,
        profilePackage50PriceRupees: 1260,
        jobAssistPriceRupees: 200,
        jobAssistDurationMonths: 6,
        gstRatePercent: 18,
        defaultSlotValidityDays: 30,
        slotExtensionDays: 15,
        walletExpiryDays: 60,
        aiProvider: isProduction ? 'gemini' : 'ollama',
        activeAIModel: isProduction ? 'gemini-1.5-flash' : 'qwen2.5:3b',
        ollamaBaseUrl: 'http://127.0.0.1:11434',
        ollamaTimeoutMs: 30000,
        aiFallbackProvider: isProduction ? 'none' : 'gemini',
        aiFallbackModel: 'gemini-1.5-flash',
      });
      console.log(`[Seed] System settings initialized (AI Provider: ${settings.aiProvider}, Model: ${settings.activeAIModel}).`);
    } else {
      if (!isProduction) {
        const envProvider = process.env.AI_PROVIDER || 'ollama';
        const envModel = process.env.ACTIVE_AI_MODEL || (envProvider === 'groq' ? 'openai/gpt-oss-20b' : 'qwen2.5:3b');
        const envFallbackProvider = process.env.AI_FALLBACK_PROVIDER || 'ollama';
        const envFallbackModel = process.env.AI_FALLBACK_MODEL || 'qwen2.5:3b';

        settings.aiProvider = envProvider as any;
        settings.activeAIModel = envModel;
        settings.ollamaBaseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
        settings.ollamaTimeoutMs = Number(process.env.OLLAMA_TIMEOUT_MS) || 30000;
        settings.aiFallbackProvider = envFallbackProvider as any;
        settings.aiFallbackModel = envFallbackModel;
        await settings.save();
        console.log(`[Seed] System settings verified with ${envProvider} (${envModel}) active as primary AI provider.`);
      }
    }

    // 2. Seed Super Admin User (if not yet created or migrated above)
    // SECURITY: Never hardcode a default production administrator password or overwrite existing admin passwords.
    if (!superAdmin) {
      const envInitialPass = process.env.INITIAL_SUPER_ADMIN_PASSWORD?.trim();
      const passwordHash = envInitialPass ? await bcrypt.hash(envInitialPass, 12) : undefined;
      superAdmin = await User.create({
        email: targetAdminEmail,
        fullName: 'Workessy Global Administrator',
        role: ROLES.SUPER_ADMIN,
        ...(passwordHash ? { passwordHash } : {}),
        isVerified: true,
      });
      console.log(
        `[Seed] Super Admin record initialized for ${targetAdminEmail} (${passwordHash ? 'env password configured' : 'pending first-time OTP activation'}).`
      );
    }

    // In production, do NOT seed demo agencies or demo candidate personas into the live database.
    // Real agencies and candidates register through the public commercial portals.
    if (process.env.NODE_ENV === 'production') {
      console.log('[Seed] Production mode: Base system settings and Super Admin verified. Skipping demo persona generation.');
      return;
    }

    // 3. Seed AGENCY 1: Apex Talent Solutions (Bengaluru)
    let agency1 = await Agency.findOne({ officialEmail: 'recruiter@apextalent.com' });
    if (!agency1) {
      agency1 = await Agency.create({
        name: 'Apex Talent Solutions',
        officialEmail: 'recruiter@apextalent.com',
        phone: '+91 9845012345',
        city: 'Bengaluru',
        address: 'Indiranagar 100ft Road, Bengaluru, Karnataka 560038',
        gstNumber: '29ABCDE1234F1Z5',
        verificationStatus: 'verified',
        availableSlots: 2,
        totalSlotsPurchased: 5,
        walletBalanceRupees: 5000,
      });

      const recruiterPasswordHash1 = await bcrypt.hash('ApexRecruiter#2026', 10);
      const recruiterUser1 = await User.create({
        email: 'recruiter@apextalent.com',
        fullName: 'Vikram Mehta (Head of IT Recruitment)',
        phone: '+91 9845012345',
        role: ROLES.AGENCY_ADMIN,
        agencyId: agency1._id,
        passwordHash: recruiterPasswordHash1,
        isVerified: true,
      });

      // Agency 1 Clients
      const client1A = await Client.create({
        agencyId: agency1._id,
        clientName: 'Infosys Cloud Enterprise',
        industry: 'Information Technology',
        contactPerson: 'Suresh Narayanan',
        contactEmail: 'suresh.n@infosys.com',
        contactPhone: '+91 9123456780',
        city: 'Bengaluru',
        notes: 'Enterprise cloud migration and microservices accounts.',
      });

      const client1B = await Client.create({
        agencyId: agency1._id,
        clientName: 'Wipro Digital Systems',
        industry: 'Enterprise Software',
        contactPerson: 'Kavita Rao',
        contactEmail: 'kavita.rao@wipro.com',
        contactPhone: '+91 9123456781',
        city: 'Bengaluru',
        notes: 'Data engineering and platform engineering accounts.',
      });

      // Agency 1 Slots (5 slots: 3 occupied, 2 available)
      const slot1A = await RequirementSlot.create({
        agencyId: agency1._id,
        slotCode: 'SLOT-APEX-001',
        status: 'occupied',
        pricePaidRupees: 2500,
        gstPaidRupees: 450,
        purchaseDate: new Date(),
        activatedDate: new Date(),
        expiresDate: new Date(Date.now() + 25 * 24 * 60 * 60 * 1000),
      });

      const slot1B = await RequirementSlot.create({
        agencyId: agency1._id,
        slotCode: 'SLOT-APEX-002',
        status: 'occupied',
        pricePaidRupees: 2500,
        gstPaidRupees: 450,
        purchaseDate: new Date(),
        activatedDate: new Date(),
        expiresDate: new Date(Date.now() + 22 * 24 * 60 * 60 * 1000),
      });

      const slot1C = await RequirementSlot.create({
        agencyId: agency1._id,
        slotCode: 'SLOT-APEX-003',
        status: 'occupied',
        pricePaidRupees: 2500,
        gstPaidRupees: 450,
        purchaseDate: new Date(),
        activatedDate: new Date(),
        expiresDate: new Date(Date.now() + 28 * 24 * 60 * 60 * 1000),
      });

      await RequirementSlot.create([
        { agencyId: agency1._id, slotCode: 'SLOT-APEX-004', status: 'available', pricePaidRupees: 2500, gstPaidRupees: 450, purchaseDate: new Date() },
        { agencyId: agency1._id, slotCode: 'SLOT-APEX-005', status: 'available', pricePaidRupees: 2500, gstPaidRupees: 450, purchaseDate: new Date() },
      ]);

      // Agency 1 Requirements (5 Requirements)
      // Req 1: Senior Java Microservices Architect
      const req1A = await JobRequirement.create({
        agencyId: agency1._id,
        clientId: client1A._id,
        createdById: recruiterUser1._id,
        title: 'Senior Java Microservices Architect',
        description: 'Lead developer with proven hands-on experience in building enterprise microservices using Spring Boot, REST APIs, and Kafka.',
        minExperienceYears: 4,
        maxExperienceYears: 8,
        location: 'Bengaluru',
        openToRemote: true,
        minSalaryLPA: 18,
        maxSalaryLPA: 26,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 3,
        status: REQUIREMENT_STATUS.ACTIVE,
        slotId: slot1A._id,
        slotOccupiedAt: new Date(),
        expiresAt: slot1A.expiresDate,
      });
      slot1A.currentRequirementId = req1A._id;
      await slot1A.save();

      await JobRequirementSkill.create([
        { requirementId: req1A._id, skillName: 'Java', normalizedSkillName: 'java', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
        { requirementId: req1A._id, skillName: 'Spring Boot', normalizedSkillName: 'spring boot', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req1A._id, skillName: 'Microservices', normalizedSkillName: 'microservices', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req1A._id, skillName: 'SQL', normalizedSkillName: 'sql', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
        { requirementId: req1A._id, skillName: 'AWS', normalizedSkillName: 'aws', matchRule: MATCH_RULES.ADDITIONAL_GENERAL, minYearsExperience: 1, weight: 6 },
      ]);

      const pkg1A = await ProfilePackage.create({
        agencyId: agency1._id,
        requirementId: req1A._id,
        packageType: 'pkg_30',
        profileAllowance: 30,
        profilesRevealedCount: 0,
        pricePaidRupees: 999,
        gstAmountRupees: 179.82,
        status: 'active',
        purchasedByUserId: recruiterUser1._id,
      });
      req1A.activePackageId = pkg1A._id;
      await req1A.save();

      // Req 2: Cloud DevOps & SRE Lead
      const req1B = await JobRequirement.create({
        agencyId: agency1._id,
        clientId: client1A._id,
        createdById: recruiterUser1._id,
        title: 'Cloud DevOps & SRE Lead',
        description: 'Managing AWS multi-region infrastructure, Kubernetes clusters, and Terraform CI/CD pipelines.',
        minExperienceYears: 4,
        maxExperienceYears: 9,
        location: 'Bengaluru',
        openToRemote: true,
        minSalaryLPA: 22,
        maxSalaryLPA: 32,
        noticePeriodDaysMax: 45,
        employmentType: 'full_time',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.ACTIVE,
        slotId: slot1B._id,
        slotOccupiedAt: new Date(),
        expiresAt: slot1B.expiresDate,
      });
      slot1B.currentRequirementId = req1B._id;
      await slot1B.save();

      await JobRequirementSkill.create([
        { requirementId: req1B._id, skillName: 'AWS', normalizedSkillName: 'aws', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
        { requirementId: req1B._id, skillName: 'Kubernetes', normalizedSkillName: 'kubernetes', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req1B._id, skillName: 'Terraform', normalizedSkillName: 'terraform', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req1B._id, skillName: 'Docker', normalizedSkillName: 'docker', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
        { requirementId: req1B._id, skillName: 'CI/CD', normalizedSkillName: 'ci/cd', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 6 },
      ]);

      const pkg1B = await ProfilePackage.create({
        agencyId: agency1._id,
        requirementId: req1B._id,
        packageType: 'pkg_30',
        profileAllowance: 30,
        profilesRevealedCount: 0,
        pricePaidRupees: 999,
        gstAmountRupees: 179.82,
        status: 'active',
        purchasedByUserId: recruiterUser1._id,
      });
      req1B.activePackageId = pkg1B._id;
      await req1B.save();

      // Req 3: Enterprise Data Engineer (PySpark)
      const req1C = await JobRequirement.create({
        agencyId: agency1._id,
        clientId: client1B._id,
        createdById: recruiterUser1._id,
        title: 'Enterprise Data Engineer (PySpark)',
        description: 'Building large-scale ETL pipelines, PySpark batch processing, and Snowflake data warehouses.',
        minExperienceYears: 3,
        maxExperienceYears: 7,
        location: 'Bengaluru',
        openToRemote: false,
        minSalaryLPA: 16,
        maxSalaryLPA: 24,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.ACTIVE,
        slotId: slot1C._id,
        slotOccupiedAt: new Date(),
        expiresAt: slot1C.expiresDate,
      });
      slot1C.currentRequirementId = req1C._id;
      await slot1C.save();

      await JobRequirementSkill.create([
        { requirementId: req1C._id, skillName: 'Python', normalizedSkillName: 'python', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
        { requirementId: req1C._id, skillName: 'PySpark', normalizedSkillName: 'pyspark', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req1C._id, skillName: 'SQL', normalizedSkillName: 'sql', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req1C._id, skillName: 'Airflow', normalizedSkillName: 'airflow', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 7 },
        { requirementId: req1C._id, skillName: 'Snowflake', normalizedSkillName: 'snowflake', matchRule: MATCH_RULES.ADDITIONAL_GENERAL, minYearsExperience: 1, weight: 6 },
      ]);

      // Req 4: Backend Python / FastAPI Specialist
      const req1D = await JobRequirement.create({
        agencyId: agency1._id,
        clientId: client1B._id,
        createdById: recruiterUser1._id,
        title: 'Backend Python / FastAPI Specialist',
        description: 'High-throughput async backend services using FastAPI, PostgreSQL, and Redis caching.',
        minExperienceYears: 3,
        maxExperienceYears: 6,
        location: 'Bengaluru',
        openToRemote: true,
        minSalaryLPA: 15,
        maxSalaryLPA: 22,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.DRAFT,
      });

      await JobRequirementSkill.create([
        { requirementId: req1D._id, skillName: 'Python', normalizedSkillName: 'python', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 10 },
        { requirementId: req1D._id, skillName: 'FastAPI', normalizedSkillName: 'fastapi', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 1, weight: 9 },
        { requirementId: req1D._id, skillName: 'PostgreSQL', normalizedSkillName: 'postgresql', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req1D._id, skillName: 'Redis', normalizedSkillName: 'redis', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 7 },
      ]);

      // Req 5: Senior React UI Architect
      const req1E = await JobRequirement.create({
        agencyId: agency1._id,
        clientId: client1A._id,
        createdById: recruiterUser1._id,
        title: 'Senior React UI Architect',
        description: 'Modern frontend design systems, React 18, TypeScript, Tailwind CSS, and Next.js SSR apps.',
        minExperienceYears: 4,
        maxExperienceYears: 8,
        location: 'Bengaluru',
        openToRemote: true,
        minSalaryLPA: 18,
        maxSalaryLPA: 25,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 1,
        status: REQUIREMENT_STATUS.DRAFT,
      });

      await JobRequirementSkill.create([
        { requirementId: req1E._id, skillName: 'React', normalizedSkillName: 'react', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
        { requirementId: req1E._id, skillName: 'TypeScript', normalizedSkillName: 'typescript', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req1E._id, skillName: 'Next.js', normalizedSkillName: 'next.js', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 8 },
        { requirementId: req1E._id, skillName: 'Tailwind CSS', normalizedSkillName: 'tailwind css', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 7 },
      ]);

      console.log('[Seed] Agency 1 created: Apex Talent Solutions (5 Requirements, 5 Slots)');
    }

    // 4. Seed AGENCY 2: Nexus Tech Recruitment (Hyderabad)
    let agency2 = await Agency.findOne({ officialEmail: 'recruiter@nexustech.com' });
    if (!agency2) {
      agency2 = await Agency.create({
        name: 'Nexus Tech Recruitment',
        officialEmail: 'recruiter@nexustech.com',
        phone: '+91 9845099888',
        city: 'Hyderabad',
        address: 'HITEC City Cyber Towers, Madhapur, Hyderabad, Telangana 500081',
        gstNumber: '36ABCDE5678G2Z9',
        verificationStatus: 'verified',
        availableSlots: 2,
        totalSlotsPurchased: 5,
        walletBalanceRupees: 3500,
      });

      const recruiterPasswordHash2 = await bcrypt.hash('NexusRecruiter#2026', 10);
      const recruiterUser2 = await User.create({
        email: 'recruiter@nexustech.com',
        fullName: 'Rohit Kulkarni (Director of Engineering Staffing)',
        phone: '+91 9845099888',
        role: ROLES.AGENCY_ADMIN,
        agencyId: agency2._id,
        passwordHash: recruiterPasswordHash2,
        isVerified: true,
      });

      // Agency 2 Clients
      const client2A = await Client.create({
        agencyId: agency2._id,
        clientName: 'Swiggy Core Infrastructure',
        industry: 'Consumer Internet & Logistics',
        contactPerson: 'Rajesh Verma',
        contactEmail: 'rajesh.verma@swiggy.in',
        contactPhone: '+91 9123456790',
        city: 'Hyderabad',
        notes: 'Mobile and high-scale backend engineering requirements.',
      });

      const client2B = await Client.create({
        agencyId: agency2._id,
        clientName: 'Zomato Platform Engineering',
        industry: 'Food Delivery & Quick Commerce',
        contactPerson: 'Sneha Roy',
        contactEmail: 'sneha.roy@zomato.com',
        contactPhone: '+91 9123456791',
        city: 'Gurugram',
        notes: 'AI/ML algorithms and distributed systems.',
      });

      // Agency 2 Slots (5 slots: 3 occupied, 2 available)
      const slot2A = await RequirementSlot.create({
        agencyId: agency2._id,
        slotCode: 'SLOT-NEXUS-001',
        status: 'occupied',
        pricePaidRupees: 2500,
        gstPaidRupees: 450,
        purchaseDate: new Date(),
        activatedDate: new Date(),
        expiresDate: new Date(Date.now() + 26 * 24 * 60 * 60 * 1000),
      });

      const slot2B = await RequirementSlot.create({
        agencyId: agency2._id,
        slotCode: 'SLOT-NEXUS-002',
        status: 'occupied',
        pricePaidRupees: 2500,
        gstPaidRupees: 450,
        purchaseDate: new Date(),
        activatedDate: new Date(),
        expiresDate: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
      });

      const slot2C = await RequirementSlot.create({
        agencyId: agency2._id,
        slotCode: 'SLOT-NEXUS-003',
        status: 'occupied',
        pricePaidRupees: 2500,
        gstPaidRupees: 450,
        purchaseDate: new Date(),
        activatedDate: new Date(),
        expiresDate: new Date(Date.now() + 29 * 24 * 60 * 60 * 1000),
      });

      await RequirementSlot.create([
        { agencyId: agency2._id, slotCode: 'SLOT-NEXUS-004', status: 'available', pricePaidRupees: 2500, gstPaidRupees: 450, purchaseDate: new Date() },
        { agencyId: agency2._id, slotCode: 'SLOT-NEXUS-005', status: 'available', pricePaidRupees: 2500, gstPaidRupees: 450, purchaseDate: new Date() },
      ]);

      // Agency 2 Requirements (5 Requirements)
      // Req 1: Senior Mobile Engineer (Flutter & React Native)
      const req2A = await JobRequirement.create({
        agencyId: agency2._id,
        clientId: client2A._id,
        createdById: recruiterUser2._id,
        title: 'Senior Mobile Engineer (Flutter & React Native)',
        description: 'Cross-platform mobile apps using Flutter and React Native with clean architecture and reactive state management.',
        minExperienceYears: 3,
        maxExperienceYears: 7,
        location: 'Hyderabad',
        openToRemote: true,
        minSalaryLPA: 16,
        maxSalaryLPA: 24,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.ACTIVE,
        slotId: slot2A._id,
        slotOccupiedAt: new Date(),
        expiresAt: slot2A.expiresDate,
      });
      slot2A.currentRequirementId = req2A._id;
      await slot2A.save();

      await JobRequirementSkill.create([
        { requirementId: req2A._id, skillName: 'Flutter', normalizedSkillName: 'flutter', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 10 },
        { requirementId: req2A._id, skillName: 'Dart', normalizedSkillName: 'dart', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req2A._id, skillName: 'React Native', normalizedSkillName: 'react native', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 8 },
        { requirementId: req2A._id, skillName: 'REST API', normalizedSkillName: 'rest api', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
      ]);

      const pkg2A = await ProfilePackage.create({
        agencyId: agency2._id,
        requirementId: req2A._id,
        packageType: 'pkg_30',
        profileAllowance: 30,
        profilesRevealedCount: 0,
        pricePaidRupees: 999,
        gstAmountRupees: 179.82,
        status: 'active',
        purchasedByUserId: recruiterUser2._id,
      });
      req2A.activePackageId = pkg2A._id;
      await req2A.save();

      // Req 2: Lead QA Automation SDET
      const req2B = await JobRequirement.create({
        agencyId: agency2._id,
        clientId: client2A._id,
        createdById: recruiterUser2._id,
        title: 'Lead QA Automation SDET',
        description: 'End-to-end test automation architecture using Selenium, Playwright, and Java TestNG.',
        minExperienceYears: 4,
        maxExperienceYears: 8,
        location: 'Hyderabad',
        openToRemote: true,
        minSalaryLPA: 16,
        maxSalaryLPA: 23,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.ACTIVE,
        slotId: slot2B._id,
        slotOccupiedAt: new Date(),
        expiresAt: slot2B.expiresDate,
      });
      slot2B.currentRequirementId = req2B._id;
      await slot2B.save();

      await JobRequirementSkill.create([
        { requirementId: req2B._id, skillName: 'Selenium', normalizedSkillName: 'selenium', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
        { requirementId: req2B._id, skillName: 'Playwright', normalizedSkillName: 'playwright', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 1, weight: 9 },
        { requirementId: req2B._id, skillName: 'Java', normalizedSkillName: 'java', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req2B._id, skillName: 'CI/CD', normalizedSkillName: 'ci/cd', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 7 },
      ]);

      // Req 3: C++ Low-Latency Systems Developer
      const req2C = await JobRequirement.create({
        agencyId: agency2._id,
        clientId: client2B._id,
        createdById: recruiterUser2._id,
        title: 'C++ Low-Latency Systems Developer',
        description: 'Building ultra low-latency order execution systems using modern C++ (C++17/20), Linux socket programming, and multi-threaded locks.',
        minExperienceYears: 4,
        maxExperienceYears: 9,
        location: 'Hyderabad',
        openToRemote: false,
        minSalaryLPA: 24,
        maxSalaryLPA: 38,
        noticePeriodDaysMax: 60,
        employmentType: 'full_time',
        openingsCount: 1,
        status: REQUIREMENT_STATUS.ACTIVE,
        slotId: slot2C._id,
        slotOccupiedAt: new Date(),
        expiresAt: slot2C.expiresDate,
      });
      slot2C.currentRequirementId = req2C._id;
      await slot2C.save();

      await JobRequirementSkill.create([
        { requirementId: req2C._id, skillName: 'C++', normalizedSkillName: 'c++', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 4, weight: 10 },
        { requirementId: req2C._id, skillName: 'Linux', normalizedSkillName: 'linux', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 9 },
        { requirementId: req2C._id, skillName: 'Multi-threading', normalizedSkillName: 'multi-threading', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req2C._id, skillName: 'Networking', normalizedSkillName: 'networking', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
      ]);

      // Req 4: AI/ML & NLP Research Engineer
      const req2D = await JobRequirement.create({
        agencyId: agency2._id,
        clientId: client2B._id,
        createdById: recruiterUser2._id,
        title: 'AI/ML & NLP Research Engineer',
        description: 'Developing large language model embeddings, semantic search vectors, and transformer fine-tuning.',
        minExperienceYears: 3,
        maxExperienceYears: 6,
        location: 'Hyderabad',
        openToRemote: true,
        minSalaryLPA: 20,
        maxSalaryLPA: 30,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 2,
        status: REQUIREMENT_STATUS.DRAFT,
      });

      await JobRequirementSkill.create([
        { requirementId: req2D._id, skillName: 'Python', normalizedSkillName: 'python', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 10 },
        { requirementId: req2D._id, skillName: 'PyTorch', normalizedSkillName: 'pytorch', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req2D._id, skillName: 'Transformers', normalizedSkillName: 'transformers', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 8 },
        { requirementId: req2D._id, skillName: 'LLMs', normalizedSkillName: 'llms', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 1, weight: 7 },
      ]);

      // Req 5: Full-Stack Node.js & TypeScript Engineer
      const req2E = await JobRequirement.create({
        agencyId: agency2._id,
        clientId: client2A._id,
        createdById: recruiterUser2._id,
        title: 'Full-Stack Node.js & TypeScript Engineer',
        description: 'Scalable backend microservices with Node.js, Express, TypeScript, and modern React interfaces.',
        minExperienceYears: 3,
        maxExperienceYears: 7,
        location: 'Hyderabad',
        openToRemote: true,
        minSalaryLPA: 16,
        maxSalaryLPA: 24,
        noticePeriodDaysMax: 30,
        employmentType: 'full_time',
        openingsCount: 3,
        status: REQUIREMENT_STATUS.DRAFT,
      });

      await JobRequirementSkill.create([
        { requirementId: req2E._id, skillName: 'Node.js', normalizedSkillName: 'node.js', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 3, weight: 10 },
        { requirementId: req2E._id, skillName: 'TypeScript', normalizedSkillName: 'typescript', matchRule: MATCH_RULES.MANDATORY_CURRENT_PROJECT, minYearsExperience: 2, weight: 9 },
        { requirementId: req2E._id, skillName: 'React', normalizedSkillName: 'react', matchRule: MATCH_RULES.MANDATORY_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 8 },
        { requirementId: req2E._id, skillName: 'PostgreSQL', normalizedSkillName: 'postgresql', matchRule: MATCH_RULES.PREFERRED_CURRENT_OR_PREVIOUS, minYearsExperience: 2, weight: 7 },
      ]);

      console.log('[Seed] Agency 2 created: Nexus Tech Recruitment (5 Requirements, 5 Slots)');
    }

    // 5. Seed 10 REALISTIC CANDIDATE PROFILES
    const candidateConfigs = [
      {
        email: 'arun.java@example.com',
        fullName: 'Arun Kumar',
        phone: '+91 9886011223',
        title: 'Senior Java Software Engineer',
        experience: 5.5,
        city: 'Bengaluru',
        summary: 'Senior Java engineer specializing in resilient microservice ecosystems, Kafka message streams, and scalable cloud architectures.',
        institution: 'PES University, Bangalore',
        degree: 'B.Tech in Computer Science',
        year: 2019,
        jobAssist: true,
        currentProject: {
          name: 'Global Banking Core Gateway',
          company: 'Standard Chartered Global Tech',
          role: 'Senior Java Developer',
          duration: 32,
          desc: 'Engineered high-frequency payment processing pipelines handling 15,000 requests per minute with sub-50ms latency.',
          responsibilities: [
            'Engineered resilient Java 17 and Spring Boot microservices with Spring Cloud Gateway.',
            'Implemented Kafka event streams for asynchronous transaction notifications.',
            'Optimized PostgreSQL database connection pools and indexes for high throughput.',
          ],
          technologies: ['Java', 'Spring Boot', 'Microservices', 'Kafka', 'SQL', 'PostgreSQL'],
        },
        previousProject: {
          name: 'Retail Ecommerce Services',
          company: 'Target India',
          role: 'Software Engineer',
          duration: 33,
          desc: 'Developed inventory catalog and shopping cart microservices.',
          responsibilities: [
            'Developed REST APIs using Java and Spring MVC.',
            'Integrated Redis cache layers reducing read query times by 40%.',
          ],
          technologies: ['Java', 'Spring MVC', 'Redis', 'SQL'],
        },
        skills: [
          { name: 'Java', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered resilient Java 17 and Spring Boot microservices with Spring Cloud Gateway.'] },
          { name: 'Spring Boot', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered resilient Java 17 and Spring Boot microservices with Spring Cloud Gateway.'] },
          { name: 'Microservices', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered resilient Java 17 and Spring Boot microservices with Spring Cloud Gateway.'] },
          { name: 'SQL', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Optimized PostgreSQL database connection pools and indexes for high throughput.'] },
          { name: 'Redis', cat: SKILL_CATEGORIES.PREVIOUS_PROJECT, yrs: 2.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Integrated Redis cache layers reducing read query times by 40%.'] },
          { name: 'AWS', cat: SKILL_CATEGORIES.GENERAL, yrs: 1.0, strength: EVIDENCE_STRENGTH.WEAK, evidence: [] },
        ],
      },
      {
        email: 'priya.fullstack@example.com',
        fullName: 'Priya Sharma',
        phone: '+91 9886022334',
        title: 'Full-Stack Node.js & React Engineer',
        experience: 4.0,
        city: 'Bengaluru',
        summary: 'Full-stack specialist with deep Node.js, Express, TypeScript, and modern React dashboard engineering experience.',
        institution: 'RV College of Engineering',
        degree: 'B.E in Information Science',
        year: 2020,
        jobAssist: true,
        currentProject: {
          name: 'FinTech Merchant Dashboard',
          company: 'Razorpay Partner Labs',
          role: 'Full-Stack Developer',
          duration: 26,
          desc: 'Built multi-tenant merchant onboarding and settlement platform using Node.js, TypeScript, and React.',
          responsibilities: [
            'Architected asynchronous Node.js and TypeScript microservices handling webhook settlements.',
            'Created responsive React dashboards with Tailwind CSS and TanStack Query.',
            'Designed PostgreSQL relational schemas with Prisma ORM.',
          ],
          technologies: ['Node.js', 'TypeScript', 'React', 'Express', 'PostgreSQL', 'Docker'],
        },
        previousProject: {
          name: 'EdTech Course Management',
          company: 'Byju Tech',
          role: 'Junior Fullstack Engineer',
          duration: 22,
          desc: 'Constructed course playback and quizzing portal.',
          responsibilities: [
            'Built REST APIs in Node.js Express.',
            'Containerized services using Docker containers.',
          ],
          technologies: ['Node.js', 'Express', 'Docker', 'MongoDB'],
        },
        skills: [
          { name: 'Node.js', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Architected asynchronous Node.js and TypeScript microservices handling webhook settlements.'] },
          { name: 'TypeScript', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Architected asynchronous Node.js and TypeScript microservices handling webhook settlements.'] },
          { name: 'React', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Created responsive React dashboards with Tailwind CSS and TanStack Query.'] },
          { name: 'PostgreSQL', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 2.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Designed PostgreSQL relational schemas with Prisma ORM.'] },
          { name: 'Docker', cat: SKILL_CATEGORIES.PREVIOUS_PROJECT, yrs: 2.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Containerized services using Docker containers.'] },
        ],
      },
      {
        email: 'rohan.devops@example.com',
        fullName: 'Rohan Verma',
        phone: '+91 9886033445',
        title: 'Lead Cloud DevOps & SRE Engineer',
        experience: 6.0,
        city: 'Bengaluru',
        summary: 'Cloud infrastructure architect automating multi-region AWS environments, Kubernetes orchestrations, and Terraform pipelines.',
        institution: 'SRM Institute of Science and Technology',
        degree: 'B.Tech in Computer Engineering',
        year: 2018,
        jobAssist: false,
        currentProject: {
          name: 'Global Cloud Infrastructure Modernization',
          company: 'Flipkart Cloud Platform',
          role: 'Senior DevOps Specialist',
          duration: 36,
          desc: 'Architected multi-region AWS EKS clusters and automated GitOps continuous deployment pipelines.',
          responsibilities: [
            'Designed and provisioned AWS EKS Kubernetes clusters handling over 200 microservices.',
            'Automated infrastructure as code using Terraform modular blueprints.',
            'Constructed GitLab CI/CD pipelines with zero-downtime canary deployments.',
            'Standardized Docker container images reducing base security vulnerabilities by 70%.',
          ],
          technologies: ['AWS', 'Kubernetes', 'Terraform', 'Docker', 'CI/CD', 'Helm'],
        },
        previousProject: {
          name: 'SaaS Platform Deployment Automation',
          company: 'Freshworks Tech',
          role: 'Cloud Engineer',
          duration: 36,
          desc: 'Maintained cloud infrastructure and monitoring alerts.',
          responsibilities: [
            'Configured Prometheus and Grafana alerts for server health.',
            'Automated Docker build pipelines.',
          ],
          technologies: ['AWS', 'Docker', 'Linux'],
        },
        skills: [
          { name: 'AWS', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 6.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Designed and provisioned AWS EKS Kubernetes clusters handling over 200 microservices.'] },
          { name: 'Kubernetes', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Designed and provisioned AWS EKS Kubernetes clusters handling over 200 microservices.'] },
          { name: 'Terraform', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Automated infrastructure as code using Terraform modular blueprints.'] },
          { name: 'Docker', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Standardized Docker container images reducing base security vulnerabilities by 70%.'] },
          { name: 'CI/CD', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Constructed GitLab CI/CD pipelines with zero-downtime canary deployments.'] },
        ],
      },
      {
        email: 'ananya.data@example.com',
        fullName: 'Ananya Iyer',
        phone: '+91 9886044556',
        title: 'Senior Enterprise Data Engineer',
        experience: 5.0,
        city: 'Bengaluru',
        summary: 'Specializing in PySpark big data pipelines, Snowflake modern data warehouse architectures, and automated Airflow DAG workflows.',
        institution: 'NIT Trichy',
        degree: 'B.Tech in Computer Science',
        year: 2019,
        jobAssist: true,
        currentProject: {
          name: 'Streaming Data Lakehouse Engine',
          company: 'PhonePe Analytics',
          role: 'Lead Data Engineer',
          duration: 30,
          desc: 'Engineered PySpark and Delta Lake streaming pipelines processing 25 TB of transaction logs daily.',
          responsibilities: [
            'Developed high-volume PySpark batch and streaming transformations on AWS EMR.',
            'Built complex SQL analytical views and data marts in Snowflake.',
            'Orchestrated automated data pipelines using Apache Airflow Directed Acyclic Graphs.',
          ],
          technologies: ['Python', 'PySpark', 'SQL', 'Airflow', 'Snowflake', 'AWS'],
        },
        previousProject: {
          name: 'Marketing Attribution Pipeline',
          company: 'InMobi',
          role: 'Data Analyst / Engineer',
          duration: 30,
          desc: 'Built customer conversion tracking pipelines.',
          responsibilities: [
            'Wrote SQL scripts for reporting tables.',
            'Developed Python data cleansing scripts.',
          ],
          technologies: ['Python', 'SQL'],
        },
        skills: [
          { name: 'Python', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Developed high-volume PySpark batch and streaming transformations on AWS EMR.'] },
          { name: 'PySpark', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Developed high-volume PySpark batch and streaming transformations on AWS EMR.'] },
          { name: 'SQL', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Built complex SQL analytical views and data marts in Snowflake.'] },
          { name: 'Airflow', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Orchestrated automated data pipelines using Apache Airflow Directed Acyclic Graphs.'] },
          { name: 'Snowflake', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 2.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Built complex SQL analytical views and data marts in Snowflake.'] },
        ],
      },
      {
        email: 'vikram.python@example.com',
        fullName: 'Vikram Singh',
        phone: '+91 9886055667',
        title: 'Backend Python & FastAPI Specialist',
        experience: 4.5,
        city: 'Bengaluru',
        summary: 'Async Python engineer architecting high-throughput FastAPI REST and WebSocket endpoints with PostgreSQL and Redis caching.',
        institution: 'BITS Pilani',
        degree: 'B.E in Computer Science',
        year: 2020,
        jobAssist: false,
        currentProject: {
          name: 'High-Concurrency Notification Platform',
          company: 'CRED Infrastructure',
          role: 'Senior Python Engineer',
          duration: 28,
          desc: 'Engineered event-driven notification routing system dispatching 10M messages daily.',
          responsibilities: [
            'Built async FastAPI backend services with Pydantic data validation schemas.',
            'Optimized PostgreSQL connection pooling and indexed JSONB columns.',
            'Implemented Redis caching and pub/sub channels for instant notification routing.',
          ],
          technologies: ['Python', 'FastAPI', 'PostgreSQL', 'Redis', 'Docker'],
        },
        previousProject: {
          name: 'E-commerce Recommendation API',
          company: 'Myntra Tech',
          role: 'Backend Engineer',
          duration: 26,
          desc: 'Maintained Python backend services.',
          responsibilities: [
            'Developed REST endpoints with Django Rest Framework.',
          ],
          technologies: ['Python', 'Django', 'SQL'],
        },
        skills: [
          { name: 'Python', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Built async FastAPI backend services with Pydantic data validation schemas.'] },
          { name: 'FastAPI', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Built async FastAPI backend services with Pydantic data validation schemas.'] },
          { name: 'PostgreSQL', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Optimized PostgreSQL connection pooling and indexed JSONB columns.'] },
          { name: 'Redis', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 2.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Implemented Redis caching and pub/sub channels for instant notification routing.'] },
        ],
      },
      {
        email: 'neha.mobile@example.com',
        fullName: 'Neha Patel',
        phone: '+91 9886066778',
        title: 'Lead Mobile Engineer (Flutter & React Native)',
        experience: 5.0,
        city: 'Hyderabad',
        summary: 'Mobile specialist building responsive, high-performance apps on Android and iOS using Flutter, Dart, and React Native.',
        institution: 'IIIT Hyderabad',
        degree: 'B.Tech in Computer Science',
        year: 2019,
        jobAssist: true,
        currentProject: {
          name: 'Next-Gen Food Delivery App',
          company: 'Swiggy Consumer Mobile',
          role: 'Lead Flutter Developer',
          duration: 32,
          desc: 'Led cross-platform app revamp with 60fps animations and offline-first cache architecture.',
          responsibilities: [
            'Engineered cross-platform mobile application using Flutter and Dart with BLoC state management.',
            'Integrated real-time order tracking REST APIs and WebSocket location streams.',
            'Designed fluid mobile UI components adhering to Material Design 3 and iOS Human Interface Guidelines.',
          ],
          technologies: ['Flutter', 'Dart', 'React Native', 'REST API', 'Mobile UI'],
        },
        previousProject: {
          name: 'Ride Sharing Driver App',
          company: 'Ola Cabs',
          role: 'Mobile Engineer',
          duration: 28,
          desc: 'Built React Native driver booking app.',
          responsibilities: [
            'Developed screens in React Native and Redux.',
          ],
          technologies: ['React Native', 'JavaScript', 'REST API'],
        },
        skills: [
          { name: 'Flutter', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered cross-platform mobile application using Flutter and Dart with BLoC state management.'] },
          { name: 'Dart', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered cross-platform mobile application using Flutter and Dart with BLoC state management.'] },
          { name: 'React Native', cat: SKILL_CATEGORIES.PREVIOUS_PROJECT, yrs: 2.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Developed screens in React Native and Redux.'] },
          { name: 'REST API', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Integrated real-time order tracking REST APIs and WebSocket location streams.'] },
        ],
      },
      {
        email: 'rahul.frontend@example.com',
        fullName: 'Rahul Nair',
        phone: '+91 9886077889',
        title: 'Senior Frontend & React UI Architect',
        experience: 6.0,
        city: 'Bengaluru',
        summary: 'Modern frontend architect designing enterprise web apps with React 18, TypeScript, Next.js, Tailwind CSS, and GraphQL.',
        institution: 'Manipal Institute of Technology',
        degree: 'B.Tech in Information Technology',
        year: 2018,
        jobAssist: false,
        currentProject: {
          name: 'Design System & B2B SaaS Portal',
          company: 'Postman Labs',
          role: 'Senior UI Architect',
          duration: 36,
          desc: 'Architected reusable component library and SSR enterprise portal used by over 500,000 developers.',
          responsibilities: [
            'Architected scalable React 18 and Next.js applications with server-side rendering.',
            'Constructed accessible UI design systems with TypeScript and Tailwind CSS.',
            'Integrated GraphQL Apollo Client for optimized nested data queries.',
          ],
          technologies: ['React', 'TypeScript', 'Next.js', 'Tailwind CSS', 'GraphQL'],
        },
        previousProject: {
          name: 'Consumer E-commerce Storefront',
          company: 'Nykaa E-Retail',
          role: 'Frontend Engineer',
          duration: 36,
          desc: 'Built shopping cart and checkout flows.',
          responsibilities: ['Developed React components with Redux.'],
          technologies: ['React', 'JavaScript', 'CSS'],
        },
        skills: [
          { name: 'React', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 6.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Architected scalable React 18 and Next.js applications with server-side rendering.'] },
          { name: 'TypeScript', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Constructed accessible UI design systems with TypeScript and Tailwind CSS.'] },
          { name: 'Next.js', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Architected scalable React 18 and Next.js applications with server-side rendering.'] },
          { name: 'Tailwind CSS', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Constructed accessible UI design systems with TypeScript and Tailwind CSS.'] },
          { name: 'GraphQL', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Integrated GraphQL Apollo Client for optimized nested data queries.'] },
        ],
      },
      {
        email: 'sneha.sdet@example.com',
        fullName: 'Sneha Kulkarni',
        phone: '+91 9886088990',
        title: 'Lead QA Automation SDET',
        experience: 5.0,
        city: 'Hyderabad',
        summary: 'Quality engineering leader building resilient automation frameworks across web, mobile, and APIs using Selenium, Playwright, and Java.',
        institution: 'Osmania University College of Engineering',
        degree: 'B.E in Computer Science',
        year: 2019,
        jobAssist: true,
        currentProject: {
          name: 'End-to-End Enterprise Test Automation Suite',
          company: 'ServiceNow Tech',
          role: 'Lead SDET',
          duration: 32,
          desc: 'Architected parallelized cross-browser test automation pipeline running 4,000 test cases per build.',
          responsibilities: [
            'Built robust end-to-end web test frameworks using Playwright and TypeScript.',
            'Maintained legacy Selenium WebDriver and Java TestNG regression suites.',
            'Integrated automated test execution into GitLab CI/CD pipelines with HTML reporting.',
          ],
          technologies: ['Selenium', 'Playwright', 'Java', 'TestNG', 'CI/CD'],
        },
        previousProject: {
          name: 'Banking API Automation',
          company: 'HDFC Digital',
          role: 'QA Engineer',
          duration: 28,
          desc: 'Automated REST API tests using Postman and RestAssured.',
          responsibilities: ['Wrote Java automation scripts.'],
          technologies: ['Java', 'Selenium'],
        },
        skills: [
          { name: 'Playwright', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Built robust end-to-end web test frameworks using Playwright and TypeScript.'] },
          { name: 'Selenium', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Maintained legacy Selenium WebDriver and Java TestNG regression suites.'] },
          { name: 'Java', cat: SKILL_CATEGORIES.PREVIOUS_PROJECT, yrs: 4.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Maintained legacy Selenium WebDriver and Java TestNG regression suites.'] },
          { name: 'CI/CD', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Integrated automated test execution into GitLab CI/CD pipelines with HTML reporting.'] },
        ],
      },
      {
        email: 'aditya.systems@example.com',
        fullName: 'Aditya Deshmukh',
        phone: '+91 9886099001',
        title: 'Senior C++ Low-Latency Systems Developer',
        experience: 7.0,
        city: 'Hyderabad',
        summary: 'Specializing in high-frequency trading platforms, multi-threaded concurrency, Linux kernel socket optimizations, and low-latency C++.',
        institution: 'IIT Kharagpur',
        degree: 'B.Tech in Computer Science',
        year: 2017,
        jobAssist: false,
        currentProject: {
          name: 'Ultra Low-Latency Order Matching Engine',
          company: 'Tower Research Capital',
          role: 'Senior Systems Engineer',
          duration: 40,
          desc: 'Built sub-microsecond market data parsing and order execution engines in modern C++.',
          responsibilities: [
            'Engineered zero-allocation C++20 systems pipelines with lock-free ring buffers.',
            'Optimized Linux kernel network sockets using epoll and kernel bypass technologies.',
            'Conducted extensive performance profiling using perf, Valgrind, and Google Benchmark.',
          ],
          technologies: ['C++', 'Linux', 'Multi-threading', 'Networking', 'Algorithms'],
        },
        previousProject: {
          name: 'High-Throughput Network Gateway',
          company: 'Cisco Systems',
          role: 'Software Engineer',
          duration: 44,
          desc: 'Developed packet forwarding software in C++.',
          responsibilities: ['Implemented multi-threaded network daemons on Linux.'],
          technologies: ['C++', 'Linux', 'Networking'],
        },
        skills: [
          { name: 'C++', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 7.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered zero-allocation C++20 systems pipelines with lock-free ring buffers.'] },
          { name: 'Linux', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 7.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Optimized Linux kernel network sockets using epoll and kernel bypass technologies.'] },
          { name: 'Multi-threading', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Engineered zero-allocation C++20 systems pipelines with lock-free ring buffers.'] },
          { name: 'Networking', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 5.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Optimized Linux kernel network sockets using epoll and kernel bypass technologies.'] },
        ],
      },
      {
        email: 'meera.aiml@example.com',
        fullName: 'Meera Sundaram',
        phone: '+91 9886100112',
        title: 'AI/ML & NLP Research Engineer',
        experience: 3.5,
        city: 'Hyderabad',
        summary: 'Machine learning practitioner specializing in transformer model fine-tuning, vector search embeddings, PyTorch, and generative AI agents.',
        institution: 'IIIT Bangalore',
        degree: 'M.Tech in Data Science & AI',
        year: 2021,
        jobAssist: true,
        currentProject: {
          name: 'Enterprise GenAI Retrieval-Augmented Generation Engine',
          company: 'Fractal Analytics Labs',
          role: 'Lead ML Engineer',
          duration: 24,
          desc: 'Built semantic enterprise document retrieval agent handling 500,000 queries daily with 94% precision.',
          responsibilities: [
            'Fine-tuned open-source HuggingFace Transformers using PyTorch on AWS GPU instances.',
            'Engineered semantic vector search pipelines with Qdrant vector database and hybrid search.',
            'Developed multi-agent orchestration workflows with LangChain and Python.',
          ],
          technologies: ['Python', 'PyTorch', 'Transformers', 'LLMs', 'LangChain'],
        },
        previousProject: {
          name: 'Customer Sentiment Analysis Pipeline',
          company: 'Mu Sigma',
          role: 'Associate Data Scientist',
          duration: 18,
          desc: 'Trained text classification models.',
          responsibilities: ['Built text preprocessing pipelines in Python.'],
          technologies: ['Python', 'Scikit-Learn'],
        },
        skills: [
          { name: 'Python', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Fine-tuned open-source HuggingFace Transformers using PyTorch on AWS GPU instances.'] },
          { name: 'PyTorch', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 3.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Fine-tuned open-source HuggingFace Transformers using PyTorch on AWS GPU instances.'] },
          { name: 'Transformers', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 2.5, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Fine-tuned open-source HuggingFace Transformers using PyTorch on AWS GPU instances.'] },
          { name: 'LLMs', cat: SKILL_CATEGORIES.CURRENT_PROJECT, yrs: 2.0, strength: EVIDENCE_STRENGTH.STRONG, evidence: ['Developed multi-agent orchestration workflows with LangChain and Python.'] },
        ],
      },
    ];

    // Insert Candidates
    for (const c of candidateConfigs) {
      let candUser = await User.findOne({ email: c.email });
      if (!candUser) {
        const candPassword = await bcrypt.hash('Candidate#2026', 10);
        candUser = await User.create({
          email: c.email,
          fullName: c.fullName,
          phone: c.phone,
          role: ROLES.CANDIDATE,
          passwordHash: candPassword,
          isVerified: true,
        });

        const cand = await Candidate.create({
          userId: candUser._id,
          fullName: c.fullName,
          email: c.email,
          phone: c.phone,
          currentTitle: c.title,
          totalExperienceYears: c.experience,
          currentCity: c.city,
          summary: c.summary,
          education: [
            {
              institution: c.institution,
              degree: c.degree,
              graduationYear: c.year,
            },
          ],
          certifications: ['Professional Engineering Certificate'],
          isProfileConfirmed: true,
          confirmedAt: new Date(),
          hasActiveJobAssist: c.jobAssist,
          jobAssistExpiresAt: c.jobAssist ? new Date(Date.now() + 180 * 24 * 60 * 60 * 1000) : undefined,
          consent: {
            profileVisibility: 'public_to_agencies',
            allowResumeSharing: true,
            allowInternalAutoApply: c.jobAssist,
            consentTimestamp: new Date(),
          },
          preferences: {
            targetJobTitles: [c.title],
            targetLocations: [c.city, 'Remote'],
            expectedSalaryLPA: 22,
            currentSalaryLPA: 16,
            noticePeriodDays: 30,
            openToRemote: true,
            preferredEmploymentType: 'full_time',
          },
        });

        if (c.jobAssist) {
          await Subscription.create({
            candidateId: cand._id,
            userId: candUser._id,
            planType: 'job_assist_6m',
            durationMonths: 6,
            pricePaidRupees: 200,
            gstPaidRupees: 36,
            paymentId: `PAY-SEED-${cand._id}`,
            orderId: `ORD-SEED-${cand._id}`,
            startDate: new Date(),
            expiresDate: cand.jobAssistExpiresAt,
            isActive: true,
          });
        }

        let currentProjDoc: any = null;
        if (c.currentProject) {
          currentProjDoc = await CandidateProject.create({
            candidateId: cand._id,
            projectName: c.currentProject.name,
            clientOrCompany: c.currentProject.company,
            role: c.currentProject.role,
            startDate: new Date('2022-01-01'),
            isCurrent: true,
            durationMonths: c.currentProject.duration,
            description: c.currentProject.desc,
            responsibilities: c.currentProject.responsibilities,
            technologiesUsed: c.currentProject.technologies,
          });
        }

        let prevProjDoc: any = null;
        if (c.previousProject) {
          prevProjDoc = await CandidateProject.create({
            candidateId: cand._id,
            projectName: c.previousProject.name,
            clientOrCompany: c.previousProject.company,
            role: c.previousProject.role,
            startDate: new Date('2019-06-01'),
            endDate: new Date('2021-12-31'),
            isCurrent: false,
            durationMonths: c.previousProject.duration,
            description: c.previousProject.desc,
            responsibilities: c.previousProject.responsibilities,
            technologiesUsed: c.previousProject.technologies,
          });
        }

        // Skills
        for (const sk of c.skills) {
          const projectIds: any[] = [];
          if (sk.cat === SKILL_CATEGORIES.CURRENT_PROJECT && currentProjDoc) {
            projectIds.push(currentProjDoc._id);
          } else if (sk.cat === SKILL_CATEGORIES.PREVIOUS_PROJECT && prevProjDoc) {
            projectIds.push(prevProjDoc._id);
          }

          await CandidateSkill.create({
            candidateId: cand._id,
            skillName: sk.name,
            normalizedSkillName: sk.name.toLowerCase(),
            category: sk.cat,
            projectIds,
            responsibilityEvidence: sk.evidence,
            evidenceStrength: sk.strength,
            yearsExperience: sk.yrs,
            candidateConfirmed: true,
          });
        }

        console.log(`[Seed] Candidate profile created: ${c.fullName} (${c.email})`);
      }
    }

    // Run matching for all active requirements so scores & evidence are immediately ready
    console.log('[Seed] Pre-computing match scores and evidence across all active requirements...');
    const activeReqs = await JobRequirement.find({ status: REQUIREMENT_STATUS.ACTIVE });
    for (const r of activeReqs) {
      await MatchingEngine.runMatchingForRequirement(r._id.toString());
    }

    console.log('[Seed] Seeding completed successfully. 1 Admin, 2 Agencies, 10 Candidates, 10 Requirements ready.');
  } catch (err: any) {
    console.error('[Seed] Error in initial seeding:', err.message);
  }
}
