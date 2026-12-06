export interface OperationalMetricsSnapshot {
  uptimeSeconds: number;
  memoryRssMb: number;
  counters: {
    http5xx: number;
    webhookFailures: number;
    storageFailures: number;
    redisFailures: number;
  };
  recentAlertCount: number;
  lastErrorAt: string | null;
}

export class MonitoringService {
  private static startedAt = Date.now();
  private static counters = {
    http5xx: 0,
    webhookFailures: 0,
    storageFailures: 0,
    redisFailures: 0,
  };
  private static lastErrorAt: string | null = null;
  private static recentAlerts = 0;

  static recordHttp5xx(context: { method: string; path: string; name?: string }): void {
    this.counters.http5xx++;
    this.lastErrorAt = new Date().toISOString();
    void this.emitAlert('HTTP_5XX', `${context.method} ${context.path} (${context.name || 'Error'})`);
  }

  static recordWebhookFailure(reason: string): void {
    this.counters.webhookFailures++;
    this.lastErrorAt = new Date().toISOString();
    void this.emitAlert('RAZORPAY_WEBHOOK_FAILURE', reason);
  }

  static recordStorageFailure(reason: string): void {
    this.counters.storageFailures++;
    this.lastErrorAt = new Date().toISOString();
    void this.emitAlert('STORAGE_FAILURE', reason);
  }

  static recordRedisFailure(reason: string): void {
    this.counters.redisFailures++;
    this.lastErrorAt = new Date().toISOString();
    void this.emitAlert('REDIS_FAILURE', reason);
  }

  static getSnapshot(): OperationalMetricsSnapshot {
    return {
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      counters: { ...this.counters },
      recentAlertCount: this.recentAlerts,
      lastErrorAt: this.lastErrorAt,
    };
  }

  private static async emitAlert(category: string, summary: string): Promise<void> {
    const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
    if (!webhookUrl || !webhookUrl.startsWith('https://')) return;

    this.recentAlerts++;
    try {
      await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          service: 'workezzy-backend',
          environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
          category,
          summary: summary.slice(0, 300),
          timestamp: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(3000),
      });
    } catch {
      // Never throw from alert dispatch
    }
  }
}
