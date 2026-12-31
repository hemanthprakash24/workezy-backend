import { CUSTOMER_PAID_PLANS } from './cyberCustomer.js';
import { cyberCheckoutMode, type CyberCheckoutMode } from './cyberCustomerBilling.js';
import type { IPackageItem, IWorkezzyPackage, PackageDivision } from './workezzyPackages.js';
import { computePackagePricing, isPackageWithinValidityWindow, PackageValidationError } from './workezzyPackages.js';

export const BUNDLE_CATEGORIES = ['Personal','Family','Shop','Manufacturing','Enterprise','Recruitment','AI Leadership'] as const;
type Limits = Readonly<Record<string, number>>;
interface BundleOption {
  id: string; division: PackageDivision; label: string; limits: Limits;
  defaultEntitlement: string; checkoutReady: boolean; billingPeriods: readonly string[];
}
const cyberCodes = ['cs-personal','cs-family','cs-shop','cs-business'] as const;
const cyberOptions: BundleOption[] = CUSTOMER_PAID_PLANS.map((plan,index)=>({
  id:cyberCodes[index], division:'cybershield', label: 'Cyber THaD '+plan.name,
  limits:{members:plan.employees,devices:plan.devices}, defaultEntitlement:plan.employees+' member(s), '+plan.devices+' device(s)',
  checkoutReady:false, billingPeriods:['annual'],
}));
export const BUNDLE_OPTIONS: readonly BundleOption[] = Object.freeze([
  ...cyberOptions,
  {id:'ac-ceo',division:'ai_chiefs',label:'AI CEO Executive Agent',limits:{workspaces:1},defaultEntitlement:'1 executive workspace',checkoutReady:true,billingPeriods:['monthly','annual']},
  {id:'ac-cso',division:'ai_chiefs',label:'AI Chief Sales Officer',limits:{workspaces:1},defaultEntitlement:'1 sales command workspace',checkoutReady:true,billingPeriods:['monthly','annual']},
  {id:'hs-talent',division:'hiresmart',label:'HireSmart Talent Search',limits:{profileReveals:50},defaultEntitlement:'50 candidate reveals (assignment required)',checkoutReady:false,billingPeriods:['monthly','quarterly','annual']},
  {id:'hs-screening',division:'hiresmart',label:'HireSmart CV Screening',limits:{cvScreenings:500},defaultEntitlement:'500 screening credits (result and assignment limits apply)',checkoutReady:false,billingPeriods:['monthly','quarterly','annual']},
  {id:'hs-screening-50',division:'hiresmart',label:'HireSmart 50 CV Screening Credits',limits:{cvScreenings:50},defaultEntitlement:'50 screening credits (result and assignment limits apply)',checkoutReady:false,billingPeriods:['monthly','quarterly','annual']},
  {id:'hs-screening-100',division:'hiresmart',label:'HireSmart 100 CV Screening Credits',limits:{cvScreenings:100},defaultEntitlement:'100 screening credits (result and assignment limits apply)',checkoutReady:false,billingPeriods:['monthly','quarterly','annual']},
  {id:'hs-screening-250',division:'hiresmart',label:'HireSmart 250 CV Screening Credits',limits:{cvScreenings:250},defaultEntitlement:'250 screening credits (result and assignment limits apply)',checkoutReady:false,billingPeriods:['monthly','quarterly','annual']},
  {id:'hs-screening-1000',division:'hiresmart',label:'HireSmart 1000 CV Screening Credits',limits:{cvScreenings:1000},defaultEntitlement:'1000 screening credits (result and assignment limits apply)',checkoutReady:false,billingPeriods:['monthly','quarterly','annual']},
]);
export function normalizeBundleItems(items: IPackageItem[], billingPeriod: string): IPackageItem[] {
  if (!Array.isArray(items) || !items.length || items.length > 50) throw new PackageValidationError('Select at least one valid product.');
  const seen=new Set<string>();
  return items.map(item=>{
    const option=BUNDLE_OPTIONS.find(o=>o.id===item.serviceCode&&o.division===item.division);
    if (!option) throw new PackageValidationError('Unknown bundle product SKU or division.');
    if (seen.has(option.id)) throw new PackageValidationError('Duplicate bundle product SKU.');
    seen.add(option.id);
    if (!option.billingPeriods.includes(billingPeriod)) throw new PackageValidationError(option.label+' is not available for this billing period.');
    if (item.quantity!==1) throw new PackageValidationError('Each bundle SKU represents one fixed entitlement.');
    if (!Number.isSafeInteger(item.regularPricePaise)||item.regularPricePaise<=0||item.regularPricePaise>1000000000) throw new PackageValidationError('Product reference price must be positive and within bounds.');
    // Display/limits are derived from the registered SKU, never arbitrary client text.
    return {division:option.division,serviceCode:option.id,label:option.label,quantity:1,regularPricePaise:item.regularPricePaise,limits:{...option.limits}};
  });
}
export function bundleReadiness(items:IPackageItem[],period:string,env=process.env):{mode:CyberCheckoutMode;checkoutAvailable:boolean;checkoutReason:string}{
  const notReady=(checkoutReason:string)=>({mode:'disabled' as const,checkoutAvailable:false,checkoutReason});
  if(!['monthly','annual'].includes(period)||!items.length||items.some(i=>i.division!=='ai_chiefs'||!['ac-ceo','ac-cso'].includes(i.serviceCode)||i.quantity!==1)){
    return notReady('Online checkout is not offered for this combination. Cyber THaD and HireSmart mixed-product fulfillment and account linkage are not yet verified. Contact support for details; no payment will be taken.');
  }
  const mode=cyberCheckoutMode({...env,CYBER_THAD_CHECKOUT_MODE:env.WORKEZZY_BUNDLE_CHECKOUT_MODE});
  if(mode==='disabled')return notReady('AI Boardroom bundle checkout is awaiting commercial enablement. No payment will be taken.');
  for(const item of items){
    const nativeMode=cyberCheckoutMode({...env,CYBER_THAD_CHECKOUT_MODE:item.serviceCode==='ac-ceo'?env.AI_CEO_CHECKOUT_MODE:env.AI_CHIEFS_CHECKOUT_MODE});
    if(nativeMode!==mode)return notReady(item.label+' checkout is not enabled for the same payment environment. No payment will be taken.');
  }
  return {mode,checkoutAvailable:true,checkoutReason:'Sign in as the business owner to obtain your authoritative bundle quote. Only the selected AI Boardroom agents are activated after verified capture.'};
}
export function buildBundleQuote(pkg:IWorkezzyPackage, now=new Date()) {
  if(pkg.status!=='published'||!pkg.commercialApproved||!isPackageWithinValidityWindow(pkg,now)) throw new PackageValidationError('Package is not available.',404);
  const items=normalizeBundleItems(pkg.items,pkg.billingPeriod);
  const pricing=computePackagePricing(items,pkg.discountedSellingPricePaise,pkg.gstPct);
  const readiness=bundleReadiness(items,pkg.billingPeriod);
  return {packageId:String(pkg._id),version:pkg.version,items,billingPeriod:pkg.billingPeriod,...pricing,...readiness};
}
