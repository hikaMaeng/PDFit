import 'dotenv/config';
import { createMaintenance, launchMaintenance } from './runtime/maintenance.js';

const command = process.argv[2];
if (!command) {
  await launchMaintenance();
} else {
  const service = await createMaintenance();
  try {
    if (command === 'bootstrap') {
      const chunks: Buffer[] = [];
      for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
      const request = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { email?: string; password?: string; migrate?: boolean };
      if (!request.email) throw new Error('Installation owner email is required.');
      await service.migrateLibrary();
      await service.bootstrapOwner(request.email, request.password, request.migrate === true);
      console.log('[pdfit] Installation owner is ready.');
    } else if (command === 'book-root-migrate') {
      await service.migrateLibrary();
      console.log('[pdfit] Configured book root is ready.');
    } else if (command === 'book-root-relocate') {
      const expected = process.argv[3];
      if (!expected) throw new Error('The previous configured book root is required.');
      await service.migrateLibrary(expected);
      console.log('[pdfit] Configured book root relocation verified.');
    } else {
      throw new Error('Unknown maintenance command.');
    }
  } finally {
    await service.close();
  }
}
