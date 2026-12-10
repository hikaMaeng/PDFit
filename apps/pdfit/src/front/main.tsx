import { bootFreeApp } from './auth/bootstrap';

void bootFreeApp('service', async (session) => {
  const { createAuthenticatedService } = await import('./serviceApp');
  return createAuthenticatedService(session);
});
