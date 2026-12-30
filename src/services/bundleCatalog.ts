import { CUSTOMER_PAID_PLANS } from './cyberCustomer.js';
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
  {id:'ac-ceo',division:'ai_chiefs',label:'AI CEO Executive Agent',limits:{workspaces:1},defaultEntitlement:'1 executive workspace',checkoutReady:false,billingPeriods:['monthly','annual']},
  {id:'ac-cso',division:'ai_chiefs',label:'AI Chief Sales Officer',limits:{workspaces:1},defaultEntitlement:'1 sales command workspace',checkoutReady:false,billingPeriods:['monthly','annual']},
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
export function buildBundleQuote(pkg:IWorkezzyPackage, now=new Date()) {
  if(pkg.status!=='published'||!pkg.commercialApproved||!isPackageWithinValidityWindow(pkg,now)) throw new PackageValidationError('Package is not available.',404);
  const items=normalizeBundleItems(pkg.items,pkg.billingPeriod);
  const pricing=computePackagePricing(items,pkg.discountedSellingPricePaise,pkg.gstPct);
  // Bundle activation uses independent products and requires an account-link and a fully
  // verified delivery/refund adapter for EVERY SKU. Legacy package ledger rows alone do not
  // activate the native products. Never collect payment until those adapters are online.
  return {packageId:String(pkg._id),version:pkg.version,items,billingPeriod:pkg.billingPeriod,...pricing,
    checkoutAvailable:false,checkoutReason:'Bundle checkout is not yet available. No payment will be taken.'};
}
export function assertBundleCheckoutReady(): never {
  throw new PackageValidationError('Bundle payment is unavailable until all selected product activation and refund adapters are verified.',503);
}
