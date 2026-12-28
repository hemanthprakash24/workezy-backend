import {it,expect} from 'vitest';
import mongoose from 'mongoose';
import {MongoMemoryServer} from 'mongodb-memory-server';
import {executiveInsights} from '../services/executiveInsights.js';
import {AgencyInvoice,AgencyCollection,FeeAgreement} from '../models/AgencyIntelligence.js';
import {AiCeoEmployeeProfile,AiCeoManagerAssignment} from '../models/AiCeo.js';
import {CandidatePipelineState} from '../models/RecruitmentPipeline.js';
import {JobRequirement} from '../models/JobRequirement.js';
import {Client} from '../models/Client.js';

it('scopes cash, placement outcomes, payroll and assignments to one agency and period',async()=>{
 const db=await MongoMemoryServer.create();
 try{
 await mongoose.connect(db.getUri());
 const id=()=>new mongoose.Types.ObjectId();
 const agencyId=id(),userId=id(),clientId=id(),requirementId=id(),invoiceId=id(),assigneeEmployeeId=id();
 const pair={agencyId,requirementId,candidateAssociationId:id()};
 const now=new Date('2026-04-15T06:00Z');
 await Client.collection.insertOne({_id:clientId,agencyId,clientName:'Example'} as any);
 await JobRequirement.collection.insertOne({_id:requirementId,agencyId,clientId,title:'Engineer',status:'active',openingsCount:3} as any);
 await FeeAgreement.collection.insertOne({agencyId,clientId,isActive:true,feeType:'fixed',fixedAmountRupees:10000} as any);
 await AiCeoEmployeeProfile.collection.insertOne({_id:assigneeEmployeeId,agencyId,userId,active:true,monthlySalaryRupees:20000,fullName:'Alex',department:'Sales'} as any);
 await AiCeoManagerAssignment.collection.insertOne({agencyId,requirementId,assigneeEmployeeId,assignedDate:'2026-03-04'} as any);
 await CandidatePipelineState.collection.insertMany([{...pair,assignedRecruiterId:userId,semanticCategory:'joined'},{...pair,candidateAssociationId:id(),semanticCategory:'withdrawn'}] as any);
 await AgencyInvoice.collection.insertOne({...pair,_id:invoiceId,status:'partially_collected',invoiceNumber:'A',invoicedAmountRupees:50000,collectedAmountRupees:35000,dueDate:new Date('2026-04-01'),expectedPaymentDate:new Date('2026-05-01')} as any);
 for(const [date,amountRupees] of [['2026-03-05',30000],['2026-04-02',5000]] as const)
 await AgencyCollection.collection.insertOne({agencyId,invoiceId,collectedAt:new Date(date),amountRupees} as any);
 const data=await executiveInsights(String(agencyId),now);
 expect(data).toMatchObject({current:5000,prior:30000,forecast:10000,expected:15000,missing:1,payroll:20000,
 changes:[{name:'Example',delta:-25000}],clients:[{net:10000}],teams:[{net:10000}],people:[{net:10000}],
 overdue:[{days:14,balance:15000}],priority:[{slots:2,potential:20000}],losses:[{count:1}]});
 expect(await executiveInsights(String(id()),now)).toMatchObject({people:[],priority:[],current:0,forecast:null,overdue:[]});
 }finally{await mongoose.disconnect();await db.stop()}
},45000);
