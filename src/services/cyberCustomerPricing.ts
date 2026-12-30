import { Schema,model } from 'mongoose';
import { CUSTOMER_PAID_PLANS } from './cyberCustomer.js';

// Annual codes/prices are retained for legacy billing. Monthly offers are separate typed SKUs;
// null means unconfigured (not a free plan). Personal monthly reflects the draft ₹199 proposal.
export const CYBER_MONTHLY_CODES=['personal_monthly','family_monthly','shop_msme_monthly','business_monthly'] as const;
export type CyberMonthlyCode=typeof CYBER_MONTHLY_CODES[number];
export type CyberMonthlyPrices=Record<CyberMonthlyCode,number|null>;
export const DEFAULT_CYBER_MONTHLY_PRICES:CyberMonthlyPrices={
  personal_monthly:19900,family_monthly:null,shop_msme_monthly:null,business_monthly:null,
};
const schema=new Schema({
  key:{type:String,unique:true,required:true,default:'customer_monthly_prices'},
  personal_monthly:{type:Number,default:19900,min:100,max:1000000000},
  family_monthly:{type:Number,default:null,min:100,max:1000000000},
  shop_msme_monthly:{type:Number,default:null,min:100,max:1000000000},
  business_monthly:{type:Number,default:null,min:100,max:1000000000},
},{timestamps:true});
export const CyberCustomerPricing=model('CyberCustomerPricing',schema);
export async function loadCyberMonthlyPrices():Promise<CyberMonthlyPrices>{
  const saved=await CyberCustomerPricing.findOne({key:'customer_monthly_prices'}).lean();
  if(!saved)return {...DEFAULT_CYBER_MONTHLY_PRICES};
  return Object.fromEntries(CYBER_MONTHLY_CODES.map(code=>[code,saved[code]??null])) as CyberMonthlyPrices;
}
export async function saveCyberMonthlyPrices(prices:CyberMonthlyPrices){
  await CyberCustomerPricing.updateOne({key:'customer_monthly_prices'},{$set:prices},{upsert:true,runValidators:true});
  return loadCyberMonthlyPrices();
}
export function getCyberCustomerPlanCatalog(prices:CyberMonthlyPrices=DEFAULT_CYBER_MONTHLY_PRICES){
  const annual=CUSTOMER_PAID_PLANS.map(p=>({...p,configured:true,billingPeriod:'annual' as const}));
  const monthly=CUSTOMER_PAID_PLANS.map(p=>{
    const code=p.code.replace(/_annual$/,'_monthly') as CyberMonthlyCode;
    const pricePaise=prices[code];
    return {...p,code,name:p.name.replace(/Annual/g,'Monthly'),months:1,pricePaise,
      configured:Number.isSafeInteger(pricePaise)&&Number(pricePaise)>=100,billingPeriod:'monthly' as const};
  });
  return [...annual,...monthly];
}
export function sameCyberPlanTier(a:string,b:string){
  const known=getCyberCustomerPlanCatalog().map(plan=>plan.code);
  return known.includes(a as any)&&known.includes(b as any)&&a.replace(/_(annual|monthly)$/,'')===b.replace(/_(annual|monthly)$/,'');
}