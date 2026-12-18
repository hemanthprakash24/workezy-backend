import { describe, it, expect, vi, afterEach } from 'vitest';
import { GroqProvider } from '../services/ai/groqProvider.js';

describe('GroqProvider Zero-Token Health Check Suite', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns invalid_credentials when GROQ_API_KEY is missing without calling network', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = new GroqProvider('', 'openai/gpt-oss-20b');
    const res = await provider.checkHealth();

    expect(res.healthy).toBe(false);
    expect(res.statusCategory).toBe('invalid_credentials');
    expect(res.error).toContain('GROQ_API_KEY');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('returns healthy when /openai/v1/models lists configured reasoning model (0 completion tokens used)', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: 'openai/gpt-oss-20b' }, { id: 'openai/gpt-oss-120b' }],
      }),
    } as any);

    const provider = new GroqProvider('gsk_test_dummy', 'openai/gpt-oss-20b');
    const res = await provider.checkHealth();

    expect(res.healthy).toBe(true);
    expect(res.statusCategory).toBe('healthy');
    expect(res.model).toBe('openai/gpt-oss-20b');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.groq.com/openai/v1/models',
      expect.objectContaining({ method: 'GET' })
    );
  });

  it('distinguishes invalid_credentials (401), invalid_model (missing model), rate_limit_exceeded (429), provider_unavailable (503), and timeout', async () => {
    // 401 invalid credentials
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false, status: 401 } as any);
    const r401 = await new GroqProvider('bad_key', 'openai/gpt-oss-20b').checkHealth();
    expect(r401.healthy).toBe(false);
    expect(r401.statusCategory).toBe('invalid_credentials');

    // 200 OK but model absent
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ data: [{ id: 'llama-3.1-8b-instant' }] }),
    } as any);
    const rMissingModel = await new GroqProvider('gsk_test_dummy', 'openai/gpt-oss-20b').checkHealth();
    expect(rMissingModel.healthy).toBe(false);
    expect(rMissingModel.statusCategory).toBe('invalid_model');

    // 429 rate limit
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false, status: 429 } as any);
    const r429 = await new GroqProvider('gsk_test_dummy', 'openai/gpt-oss-20b').checkHealth();
    expect(r429.healthy).toBe(false);
    expect(r429.statusCategory).toBe('rate_limit_exceeded');

    // 503 provider unavailable
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({ ok: false, status: 503 } as any);
    const r503 = await new GroqProvider('gsk_test_dummy', 'openai/gpt-oss-20b').checkHealth();
    expect(r503.healthy).toBe(false);
    expect(r503.statusCategory).toBe('provider_unavailable');

    // Timeout
    const timeoutErr = new Error('Timed out');
    timeoutErr.name = 'TimeoutError';
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(timeoutErr);
    const rTimeout = await new GroqProvider('gsk_test_dummy', 'openai/gpt-oss-20b').checkHealth();
    expect(rTimeout.healthy).toBe(false);
    expect(rTimeout.statusCategory).toBe('timeout');
  });
});
