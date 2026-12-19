import {afterAll,beforeAll,describe,it,expect} from 'vitest';
import mongoose,{Types} from 'mongoose';
import {isolatedDatabase} from './isolatedDatabase.js';
import {ProcessingRun,ResultGrant,screeningResults} from '../services/screeningResults.js';
import {ScreeningCreditLot} from '../models/ScreeningCredit.js';
import {PrivateAgencyCandidate} from '../models/PrivateAgencyCandidate.js';
import {UsageCounter,admit,safeDistribution} from '../services/premiumAccess.js';

const id=()=>new Types.ObjectId();
const agencyId=id(),requirementId=id(),actor=id();
const scope={agencyId,requirementId,requirementVersion:1,source:'private_cv'};
const query={...scope,agencyId:String(agencyId),requirementId:String(requirementId),actor:String(actor),requestId:'',count:0};
const ids=Array.from({length:50},id);

describe('Scoped results on isolated replica',()=>{
  beforeAll(async()=>{
    await mongoose.connect(isolatedDatabase('results'));
    await Promise.all([ResultGrant.init(),ProcessingRun.init(),UsageCounter.init(),mongoose.model('UnlockRequest').init()]);
    const lot=await ScreeningCreditLot.create({...scope,source:'screen_50',scopeSource:scope.source,totalCredits:50,
      remainingCredits:0,purchasedByUserId:actor,resultAllowance:15,remainingResults:15,resultExpiresAt:new Date(Date.now()+86400000)});
    await PrivateAgencyCandidate.collection.insertMany(ids.map((_id,i)=>({_id,agencyId,sourceFileHash:String(i)})));
    await ProcessingRun.create({...scope,lotId:lot._id,results:ids.map((candidateId,i)=>({
      candidateId,overallScore:100-i,mandatoryPassed:i<40,skillMatches:[{evidence:'example'+i}]}))});
  },30000);
  afterAll(async()=>{await mongoose.disconnect()});
  it('withholds locked associations, caps concurrent requests and excludes other scopes',async()=>{
    expect(await screeningResults(query)).toEqual({qualifying:40,suppressed:false,remaining:15,results:[]});
    const first={...query,count:10,requestId:String(id())};
    const second={...first,requestId:String(id())};
    await Promise.all([screeningResults(first),screeningResults(second)]);
    const data=await screeningResults(first);
    expect(data.remaining).toBe(0);
    expect(data.results).toHaveLength(15);
    expect(JSON.stringify(data)).not.toContain(String(ids[15]));
    expect(await ResultGrant.countDocuments()).toBe(15);
    for (const change of [{agencyId:String(id())},{requirementId:String(id())},{source:'external_app'},{requirementVersion:2}])
      expect((await screeningResults({...query,...change})).results).toEqual([]);
    await PrivateAgencyCandidate.deleteOne({_id:ids[0]});
    expect((await screeningResults(query)).results).toHaveLength(14);
  });
  it('limits concurrent admissions and suppresses small cohorts',async()=>{
    expect((await Promise.all(Array.from({length:12},()=>admit(query.agencyId,'jd',3)))).filter(Boolean)).toHaveLength(3);
    expect(safeDistribution({a:4,b:5})).toEqual({a:0,b:5});
  });
});
