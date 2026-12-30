import {describe,expect,it,vi} from 'vitest';
import {compileCustomerScamReport,compileCustomerHealthReport} from '../services/cyberCustomerProtection.js';
describe('Standalone defensive checks',()=>{
  it('checks static link and QR syntax without calling a network or exposing supplied data',()=>{
    const fetch=vi.fn();vi.stubGlobal('fetch',fetch);
    try{
      const report=compileCustomerScamReport({text:'Visit http://bit.ly/synthetic or https://example.test/demo.apk',qrPayload:'upi://pay?pa=sample@upi&am=5'});
      expect(report.outcome).toBe('review');
      expect(report.findings).toEqual(expect.arrayContaining(['Shortened link hides the final destination.','Unencrypted HTTP link; do not submit credentials or payment details.']));
      expect(report.findings.some(x=>x.includes('UPI pay intent'))).toBe(true);
      expect(JSON.stringify(report)).not.toContain('sample@upi');
      expect(fetch).not.toHaveBeenCalled();
    }finally{vi.unstubAllGlobals();}
  });
  it('does not mark unrecognized input safe; rejects extra parameters and unsupported file operations',()=>{
    expect(compileCustomerScamReport({text:'Synthetic greeting'}).outcome).toBe('inconclusive');
    expect(()=>compileCustomerScamReport({text:'test',engine:8} as any)).toThrow();
    expect(()=>compileCustomerScamReport({text:'x'.repeat(4097)})).toThrow();
    expect(()=>compileCustomerScamReport({})).toThrow();
  });
  it('keeps unknown settings unassessed and never implies device protection',()=>{
    const report=compileCustomerHealthReport({firewall:false});
    expect(report.findings).toEqual(['Firewall reported disabled']);
    expect(report.unassessed).toContain('encrypted');
    expect(report.source).toBe('user_reported');
    expect(compileCustomerHealthReport({encrypted:true,updates:true}).outcome).toBe('inconclusive');
    expect(()=>compileCustomerHealthReport({})).toThrow();
  });
});