import {z} from 'zod';

const actions = ['payment','supplier-change','refund','login','password-reset','export','share','install','policy','tool','agent-payment'] as const;
export const actionSchema = z.strictObject({
  action:z.enum(actions),
  authorized:z.boolean(),
  identified:z.boolean().optional(),
  authentic:z.boolean().optional(),
  inScope:z.boolean().optional(),
  unusual:z.boolean().optional(),
  threatMatch:z.boolean().optional(),
  destination:z.enum(['trusted','unknown','blocked']).optional(),
  deviceRisk:z.enum(['low','medium','high']).optional(),
  accountRisk:z.enum(['low','medium','high']).optional(),
  impact:z.enum(['low','medium','high']).optional(),
  independentApproval:z.boolean().optional()
});

export type Action = z.infer<typeof actionSchema>;
export type Verdict = 'ALLOW'|'WARN'|'VERIFY'|'RESTRICT'|'ESCALATE'|'INCONCLUSIVE';

// Only trusted adapters can supply verified context. User-submitted context is for preview only.
export function decideAction(context:Action): {decision:Verdict; findings:string[]} {
  const parsed=actionSchema.safeParse(context);
  if (!parsed.success) return {decision:'INCONCLUSIVE',findings:['Invalid action context']};
  const c=parsed.data;
  const findings:string[]=[];
  if (!c.authorized) findings.push('Policy does not permit this action');
  if (c.identified===false || c.authentic===false) findings.push('Identity or request verification failed');
  if (c.inScope===false) findings.push('Outside approved business scope');
  if (c.destination==='blocked' || c.threatMatch) findings.push('Blocked destination or known threat match');
  if (findings.length) return {decision:'RESTRICT', findings};
  if (c.accountRisk==='high'||c.deviceRisk==='high') return {decision:'ESCALATE', findings:['High device or account risk requires security review']};
  if (!(c.identified && c.authentic && c.inScope && c.deviceRisk && c.accountRisk && c.destination && c.impact)
      || c.unusual===undefined || c.threatMatch===undefined) {
    return {decision:'INCONCLUSIVE',findings:['Missing identity, policy or risk evidence']};
  }
  if (c.destination==='unknown') findings.push('Destination not independently verified');
  if (c.unusual) findings.push('Action differs from historical behaviour');
  if ((c.action!=='login'||c.impact!=='low') && c.independentApproval!==true)
    findings.push('Independent approval required');
  if (findings.length) return {decision:'VERIFY',findings};
  if (c.deviceRisk==='medium'||c.accountRisk==='medium') return {decision:'WARN',findings:['Moderate risk on device or account']};
  return {decision:'ALLOW',findings};
}

// Call only with server-derived, request-bound facts. Never use posted preview data.
export async function enforceAction<T>(context:Action, perform:()=>Promise<T>) {
  const result=decideAction(context);
  if (result.decision!=='ALLOW') return {...result,executed:false as const};
  return {...result,executed:true as const,value:await perform()};
}
