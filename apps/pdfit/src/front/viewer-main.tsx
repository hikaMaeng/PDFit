import { bootFreeApp } from './auth/bootstrap';

void bootFreeApp('viewer', async (session) => {
  const { createAuthenticatedViewer } = await import('./viewerApp');
  return createAuthenticatedViewer(session);
});
