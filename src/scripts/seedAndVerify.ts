import { connectDB, disconnectDB } from '../config/db.js';
import { seedInitialData } from '../utils/seed.js';
import { User } from '../models/User.js';
import { Agency } from '../models/Agency.js';
import { Candidate } from '../models/Candidate.js';
import { JobRequirement } from '../models/JobRequirement.js';

async function main() {
  console.log('--- Workessy Local Demo Seed Verification ---');
  await connectDB();
  await seedInitialData();

  const adminCount = await User.countDocuments({ role: 'super_admin' });
  const agencyCount = await Agency.countDocuments();
  const candidateCount = await Candidate.countDocuments();
  const requirementCount = await JobRequirement.countDocuments();

  console.log('=== VERIFICATION METRICS ===');
  console.log(`Super Admin Accounts: ${adminCount} (Expected: 1)`);
  console.log(`Recruitment Agencies: ${agencyCount} (Expected: 2)`);
  console.log(`Candidate Profiles:   ${candidateCount} (Expected: 10)`);
  console.log(`Job Requirements:     ${requirementCount} (Expected: 10)`);

  if (adminCount >= 1 && agencyCount >= 2 && candidateCount >= 10 && requirementCount >= 10) {
    console.log('✅ ALL DEMO CRITERIA FULLY VERIFIED AND SEEDED');
  } else {
    console.warn('⚠️ Some criteria did not meet expected counts');
  }

  await disconnectDB();
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal error during seed verification:', err);
  process.exit(1);
});
