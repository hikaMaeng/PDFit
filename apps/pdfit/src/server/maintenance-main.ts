import 'dotenv/config';
import { createMaintenance, launchMaintenance, prepareAccounts } from './runtime/maintenance.js';
import { runJobs } from './runtime/accountJobs.js';

const command = process.argv[2];
if (!command) {
  await launchMaintenance();
} else {
  const service = await createMaintenance();
  try {
    if (command === 'jobs') {
      if (!service.config.jobDirectory) throw new Error('Missing account job directory.');
      await runJobs(service.config.jobDirectory, async (action, id) => {
        switch (action) {
          case 'startup': await prepareAccounts(service); break;
          case 'provision': await service.provisioner.provision(id); break;
          case 'begin-deletion': await service.provisioner.beginDeletion(id); break;
          case 'delete': await service.deleteAccount(id); break;
        }
      });
    } else if (command === 'bootstrap') {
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
