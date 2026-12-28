import { request } from 'node:http';
import { requestJob } from './accountJobs.js';
import { createHmac, timingSafeEqual } from 'node:crypto';

export type MaintenanceAction = 'provision' | 'begin-deletion' | 'delete';

export function maintenanceToken(secret: string): string {
  return createHmac('sha256', secret).update('pdfit account maintenance v1').digest('hex');
}

export function acceptsMaintenanceToken(secret: string, candidate: string | undefined): boolean {
  return typeof candidate === 'string' && /^[0-9a-f]{64}$/.test(candidate) &&
    timingSafeEqual(Buffer.from(maintenanceToken(secret), 'hex'), Buffer.from(candidate, 'hex'));
}

export function accountMaintenance(config: { socketPath: string; maintenancePort?: number; jobDirectory?: string }, secret: string,
  action: MaintenanceAction, accountId: string): Promise<void> {
  if (config.jobDirectory) return requestJob(config.jobDirectory, action, accountId);
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ accountId });
    const req = request({
      ...(config.maintenancePort ? { host: '127.0.0.1', port: config.maintenancePort } : { socketPath: config.socketPath }),
      method: 'POST', path: '/' + action,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body),
        ...(config.maintenancePort && { 'X-Pdfit-Maintenance': maintenanceToken(secret) }) },
    }, (res) => {
      res.resume();
      if (res.statusCode === 204) resolve();
      else reject(new Error('PDFit account maintenance rejected ' + action));
    });
    req.on('error', reject);
    req.setTimeout(180_000, () => req.destroy(new Error('PDFit account maintenance timed out.')));
    req.end(body);
  });
}
