import { describe, it, expect } from 'vitest';
import { rubric } from '../services/careerCoach.js';
import { buildEvidenceGroundedOptimizedResume, validateResumeFactualAccuracy, canRenderSelectableAtsPdf, generateSelectableAtsPdf } from '../services/resumeOptimizationService.js';
describe('no fabricated target-role evidence', () => {
  it('does not invent hands-on experience, and rejects a tampered role or summary', () => {
    const original = {fullName:'Synthetic Fresher',skills:[],experience:[],projects:[],education:[],totalExperienceYears:0};
    const result = buildEvidenceGroundedOptimizedResume(original,'Senior Cardiothoracic Surgeon');
    expect(result.optimized.summary).toBe('');
    expect(validateResumeFactualAccuracy(original,result.optimized).valid).toBe(true);
    expect(validateResumeFactualAccuracy(original,{...result.optimized,summary:'Senior surgeon with hands-on experience.'}).valid).toBe(false);
  });
});

it('fails closed for scripts the font cannot display rather than stripping a name', () => {
  const input = { fullName:'\u0ba4\u0bae\u0bbf\u0bb4\u0bcd', skills:[],experience:[],projects:[],education:[] };
  expect(canRenderSelectableAtsPdf(input)).toBe(false);
  expect(() => generateSelectableAtsPdf(input)).toThrow('PDF_SCRIPT_NOT_SUPPORTED');
  expect(canRenderSelectableAtsPdf({...input,fullName:'Synthetic Tester'})).toBe(true);
});

it('does not give a perfect practice score for an unrelated structured answer', () => {
  const offTopic='My team had a project. I decided because of the context and improved the result.';
  const result=rubric(offTopic,'How did you use Kubernetes for deployment?');
  expect(result.score).toBeLessThan(100);
  expect(result.feedback).toContain('No explicit question-topic cue');
  expect(result.feedback).toContain('cannot verify technical correctness');
});
