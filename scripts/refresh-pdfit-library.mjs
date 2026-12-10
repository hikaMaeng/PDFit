import { existsSync, readFileSync } from 'node:fs';

function readEnvFileValue(name) {
  if (!existsSync('.env')) return undefined;
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match?.[1] === name) return match[2];
  }
  return undefined;
}

const standalonePort = process.env.PDFIT_STANDALONE_PORT ?? readEnvFileValue('PDFIT_STANDALONE_PORT') ?? '15203';
const baseUrl = process.env.PDFIT_LOCAL_BASE_URL ?? `http://127.0.0.1:${standalonePort}`;

for (let attempt = 0; attempt < 60; attempt += 1) {
  try {
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(4000) });
    if (response.ok) {
      console.log(`[pdfit] Account server ready at ${baseUrl}.`);
      process.exit(0);
    }
  } catch {
    // PostgreSQL and the account schema may still be starting.
  }
  await new Promise((resolve) => setTimeout(resolve, 1000));
}
throw new Error(`[pdfit] Timed out waiting for ${baseUrl}/health.`);
