// Local probes may use a port different from the public origin.
export function acceptsHost(host: string | undefined, url: string, hosts: ReadonlyMap<string, string>) {
  if (!host) return false;
  return hosts.has(host) || (url === '/health' && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host));
}
