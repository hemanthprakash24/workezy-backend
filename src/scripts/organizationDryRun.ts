import mongoose from 'mongoose';
import { Agency } from '../models/Agency.js';
import { User } from '../models/User.js';
import { Organization } from '../models/Organization.js';
import { WalletTransaction } from '../models/WalletTransaction.js';
import { JobRequirement } from '../models/JobRequirement.js';
import { Client } from '../models/Client.js';
import { ProfilePackage } from '../models/ProfilePackage.js';
import { ProfileReveal } from '../models/ProfileReveal.js';
import { PrivateAgencyCandidate } from '../models/PrivateAgencyCandidate.js';
import { JobApplication } from '../models/JobApplication.js';
import { Candidate } from '../models/Candidate.js';
import { RequirementSlot } from '../models/RequirementSlot.js';
import { ScreeningCreditLot } from '../models/ScreeningCredit.js';
import { normalizeClaim } from '../services/organizationService.js';

// No automatic index or collection creation. Restrict to an explicit local rehearsal copy.
async function run(){
  const uri = process.env.ORGANIZATION_REHEARSAL_URI;
  if (!uri || !/^mongodb:\/\/127\.0\.0\.1:\d+\/workezzy_rehearsal_[a-z0-9_]+$/.test(uri))
    throw new Error('Explicit local workezzy_rehearsal database required');
  await mongoose.connect(uri,{autoCreate:false,autoIndex:false,serverSelectionTimeoutMS:5000});
  const report=await inventoryOrganization();
  console.log(JSON.stringify(report));
  if(!report.replicaPresent || report.orphanedUsers || report.balanceConflicts || report.ownershipConflicts) process.exitCode=2;
}

export async function inventoryOrganization(){
  const hello=await mongoose.connection.db!.admin().command({hello:1});
  const inventory:Record<string,number>={};
  for(const model of [Agency,User,Client,JobRequirement,ProfilePackage,ProfileReveal,RequirementSlot,
    WalletTransaction,PrivateAgencyCandidate,JobApplication,Candidate,ScreeningCreditLot,Organization]){
    inventory[model.modelName]=await model.collection.countDocuments({});
  }
  const report={inventory,replicaPresent:Boolean(hello.setName),eligible:0,existing:0,ownershipConflicts:0,
    balanceConflicts:0,orphanedUsers:0,duplicateNameSignals:0,balancePaise:0,lotPaise:0,trialLots:0};
  const seen=new Set<string>();
  for await(const agency of Agency.find().lean().cursor()){
    const agencyId=agency._id;
    const claim=normalizeClaim(agency.name);
    if(seen.has(claim)) report.duplicateNameSignals++;
    seen.add(claim);
    const users=await User.find({agencyId}).select('role email status').lean();
    const org=await Organization.findOne({agencyId}).lean();
    if(org){
      report.existing++;
      if(!users.some(u=>u._id.equals(org.owner) && u.status==='active')) report.ownershipConflicts++;
    }else if(users.length===1 && users[0].role==='agency_admin' && users[0].email===agency.officialEmail && users[0].status==='active'){
      report.eligible++;
    }else report.ownershipConflicts++;
    const credits=await WalletTransaction.find({agencyId,type:'credit',isExpired:false}).lean();
    const lots=credits.reduce((sum,lot)=>sum+Math.round(100*lot.remainingAmountRupees),0);
    const balance=Math.round(100*agency.walletBalanceRupees);
    report.lotPaise+=lots;
    report.balancePaise+=balance;
    if(balance!==lots) report.balanceConflicts++;
  }
  for await(const u of User.find({role:{$in:['agency_admin','recruiter']}}).select('agencyId').lean().cursor()){
    if(!u.agencyId || !await Agency.exists({_id:u.agencyId})) report.orphanedUsers++;
  }
  report.trialLots=await ScreeningCreditLot.countDocuments({source:'trial_10'});
  return report;
}
if(require.main===module)
  run().catch(()=>{ console.error('Organization rehearsal unavailable. Check local rehearsal URI and database.'); process.exitCode=1; })
  .finally(()=>mongoose.disconnect());
