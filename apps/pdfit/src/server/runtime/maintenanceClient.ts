import { request } from 'node:http';

export type MaintenanceAction = 'provision' | 'begin-deletion' | 'delete';

export function accountMaintenance(socketPath: string, action: MaintenanceAction, accountId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ accountId });
    const req = request({
      socketPath, method: 'POST', path: '/' + action,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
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
