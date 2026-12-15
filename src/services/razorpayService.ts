import crypto from 'crypto';
import { getRazorpayKeyId, getRazorpayKeySecret, getRazorpayWebhookSecret, getTargetEnvironment } from '../config/secrets.js';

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

  static async createGatewayOrder(params: {
    amountPaise: number;
    currency?: string;
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<GatewayOrderResult> {
    const currency = (params.currency || 'INR').toUpperCase();
    const amount = Math.round(params.amountPaise);

    if (amount <= 0) {
      throw new Error('Order amount must be greater than zero.');
    }

    if (this.isLiveGatewayConfigured()) {
      const keyId = getRazorpayKeyId();
      const keySecret = getRazorpayKeySecret();
      const authHeader = Buffer.from(`${keyId}:${keySecret}`).toString('base64');

      const response = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount,
          currency,
          receipt: params.receipt,
          notes: params.notes || {},
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || !data?.id) {
        const msg = data?.error?.description || `Razorpay order creation failed (${response.status}).`;
        throw new Error(msg);
      }

      return {
        id: data.id,
        amount: data.amount,
        currency: data.currency || currency,
        receipt: data.receipt || params.receipt,
        status: data.status || 'created',
        mode: keyId.startsWith('rzp_live_') ? 'razorpay_live_mode' : 'razorpay_test_mode',
      };
    }

    // In production/staging, getRazorpayKeyId() already enforces real credentials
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
      receipt: params.receipt,
      status: 'created',
      mode: 'dummy_test_mode',
    };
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

      const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(params.paymentId)}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount,
          notes: params.notes || {},
        }),
        signal: AbortSignal.timeout(10_000),
      });

      const data: any = await response.json().catch(() => ({}));
      if (!response.ok || !data?.id) {
        const msg = data?.error?.description || `Razorpay refund failed (${response.status}).`;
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
