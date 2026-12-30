import crypto from 'crypto';
import Razorpay from 'razorpay';
import { getRazorpayKeyId, getRazorpayKeySecret, getRazorpayWebhookSecret, getTargetEnvironment } from '../config/secrets.js';

export class RazorpayIntegrationError extends Error {
  statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'RazorpayIntegrationError';
    this.statusCode = statusCode;
  }
}

export class RazorpayBadRequestError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'RazorpayBadRequestError';
  }
}

export class RazorpayUnavailableError extends Error {
  statusCode = 503;
  constructor(message: string) {
    super(message);
    this.name = 'RazorpayUnavailableError';
  }
}

export interface GatewayOrderResult {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  status: string;
  mode: 'razorpay_test_mode' | 'razorpay_live_mode' | 'dummy_test_mode';
}

const DUMMY_KEY_ID = 'rzp_test_workessy_demo';
const DUMMY_KEY_SECRET = 'workessy_test_secret';

export class RazorpayService {
  static isLiveGatewayConfigured(): boolean {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    return Boolean(
      keyId &&
      keySecret &&
      keyId !== DUMMY_KEY_ID &&
      keySecret !== DUMMY_KEY_SECRET
    );
  }

  private static createSdkClient(): { client: InstanceType<typeof Razorpay>; keyId: string } {
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    const missing: string[] = [];
    if (!keyId) missing.push('RAZORPAY_KEY_ID');
    if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');
    if (missing.length > 0) {
      console.error(`[Razorpay] Missing required environment variable(s): ${missing.join(', ')}`);
      throw new RazorpayIntegrationError(500, 'payment provider misconfigured');
    }
    return {
      client: new Razorpay({ key_id: keyId!, key_secret: keySecret! }),
      keyId: keyId!,
    };
  }

  private static async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    const maxRetries = 2;
    let lastErr: any;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await fn();
      } catch (err: any) {
        lastErr = err;
        const status = Number(err?.statusCode ?? err?.status ?? 0);
        const code = err?.error?.code || err?.code || 'RAZORPAY_ERROR';
        const desc = err?.error?.description || err?.message || 'Razorpay request failed';

        if (status === 401) {
          console.error(`[Razorpay] Configuration error (401 Unauthorized): ${code}`);
          throw new RazorpayIntegrationError(500, 'payment provider misconfigured');
        }
        if (status === 400) {
          console.warn(`[Razorpay] Bad request (${code}): ${desc}`);
          throw new RazorpayBadRequestError(desc);
        }
        if (status >= 400 && status < 500) {
          throw new RazorpayBadRequestError(desc);
        }
        // Retry only on network timeout / 5xx
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 150 * Math.pow(2, attempt)));
          continue;
        }
        console.error(`[Razorpay] Gateway unavailable after ${maxRetries + 1} attempts (${code}): ${desc}`);
        throw new RazorpayUnavailableError('Payment gateway temporarily unavailable. Please retry.');
      }
    }
    throw lastErr;
  }

  static async createGatewayOrder(params: {
    amountPaise: number;
    currency?: string;
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<GatewayOrderResult> {
    const currency = (params.currency || 'INR').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      throw new RazorpayBadRequestError('currency must be a valid 3-letter ISO 4217 code.');
    }
    const amount = Math.round(params.amountPaise);
    if (!Number.isInteger(amount) || amount < 100) {
      throw new RazorpayBadRequestError('Order amount must be an integer >= 100 subunits.');
    }
    const receipt = String(params.receipt || '').slice(0, 40);

    if (this.isLiveGatewayConfigured()) {
      const { keyId } = this.createSdkClient();
      const keySecret = getRazorpayKeySecret();
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
      const data: any = await this.withRetry(async () => {
        const response = await fetch('https://api.razorpay.com/v1/orders', {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authHeader}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            amount,
            currency,
            receipt,
            notes: params.notes || {},
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const body: any = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw { statusCode: response.status, error: body?.error || { description: `Razorpay HTTP ${response.status}` } };
        }
        return body;
      });

      if (!data?.id) {
        console.error('[Razorpay] Order response contract mismatch: missing id');
        throw new RazorpayIntegrationError(502, 'Invalid order response from payment provider.');
      }

      return {
        id: data.id,
        amount: Number(data.amount ?? amount),
        currency: data.currency || currency,
        receipt: data.receipt || receipt,
        status: data.status || 'created',
        mode: keyId.startsWith('rzp_live_') ? 'razorpay_live_mode' : 'razorpay_test_mode',
      };
    }

    // In production/staging, getRazorpayKeyId() enforces real credentials
    const env = getTargetEnvironment();
    if (env === 'production' || env === 'staging') {
      getRazorpayKeyId();
      getRazorpayKeySecret();
    }

    const randomSuffix = crypto.randomBytes(4).toString('hex');
    return {
      id: `order_${Date.now()}_${randomSuffix}`,
      amount,
      currency,
      receipt,
      status: 'created',
      mode: 'dummy_test_mode',
    };
  }

  static async fetchOrderPayments(orderId: string): Promise<any[]> {
    if (!orderId) throw new RazorpayBadRequestError('order_id is required.');
    if (!this.isLiveGatewayConfigured()) {
      return [];
    }
    const { client } = this.createSdkClient();
    const res: any = await this.withRetry(() => client.orders.fetchPayments(orderId));
    return Array.isArray(res?.items) ? res.items : [];
  }

  static verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean {
    if (!orderId || !paymentId || !signature) return false;
    const secret = getRazorpayKeySecret();
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(signature, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }

  static async createRefund(params: {
    paymentId: string;
    amountPaise: number;
    notes?: Record<string, string>;
  }): Promise<{
    id: string;
    paymentId: string;
    amount: number;
    status: 'processed' | 'pending' | 'failed';
    mode: 'razorpay_test_mode' | 'razorpay_live_mode' | 'dummy_test_mode';
  }> {
    const amount = Math.round(params.amountPaise);
    if (!params.paymentId || amount <= 0) {
      throw new Error('Valid paymentId and positive refund amount are required.');
    }

    if (this.isLiveGatewayConfigured()) {
      const keyId = getRazorpayKeyId();
      const keySecret = getRazorpayKeySecret();
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

      const sanitizedNotes: Record<string, string> = {};
      if (params.notes) {
        for (const [k, v] of Object.entries(params.notes).slice(0, 15)) {
          if (typeof v === 'string' && v.trim()) {
            sanitizedNotes[k.slice(0, 64)] = v.trim().slice(0, 256);
          }
        }
      }

      const refundBody: Record<string, unknown> = {
        amount,
        speed: 'normal',
      };
      if (Object.keys(sanitizedNotes).length > 0) {
        refundBody.notes = sanitizedNotes;
      }

      const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(refundBody),
        signal: AbortSignal.timeout(10_000),
      });

      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || !data?.id) {
        const errCode = data?.error?.code ? `[${data.error.code}] ` : '';
        const errField = data?.error?.field ? ` (field: ${data.error.field})` : '';
        const errReason = data?.error?.reason ? ` (reason: ${data.error.reason})` : '';
        const msg = `${errCode}${data?.error?.description || `Razorpay refund failed (${response.status}).`}${errField}${errReason}`;
        throw new Error(msg);
      }

      return {
        id: data.id,
        paymentId: data.payment_id || params.paymentId,
        amount: data.amount ?? amount,
        status: data.status === 'processed' ? 'processed' : data.status === 'failed' ? 'failed' : 'pending',
        mode: keyId.startsWith('rzp_live_') ? 'razorpay_live_mode' : 'razorpay_test_mode',
      };
    }

    const env = getTargetEnvironment();
    if (env === 'production' || env === 'staging') {
      getRazorpayKeyId();
      getRazorpayKeySecret();
    }

    const randomSuffix = crypto.randomBytes(4).toString('hex');
    return {
      id: `rfnd_test_${Date.now()}_${randomSuffix}`,
      paymentId: params.paymentId,
      amount,
      status: 'processed',
      mode: 'dummy_test_mode',
    };
  }

  static verifyWebhookSignature(rawPayload: Buffer | string, signature: string): boolean {
    if (!rawPayload || !signature) return false;
    const secret = getRazorpayWebhookSecret();
    const expected = crypto
      .createHmac('sha256', secret)
      .update(rawPayload)
      .digest('hex');

    const expectedBuf = Buffer.from(expected, 'utf8');
    const actualBuf = Buffer.from(signature, 'utf8');
    if (expectedBuf.length !== actualBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, actualBuf);
  }
}
