import type { Response } from 'express';

// Both named library notifications and JSON streams need a bounded write queue.
export function writeEventFrame(res: Response, frame: string) {
  if (res.destroyed || res.writableEnded) return false;
  if (res.writableLength > 2 * 1024 * 1024) { res.destroy(); return false; }
  return res.write(frame);
}

export function openEventStream<Event extends object>(res: Response, contentType: string) {
  res.set({
    'Content-Type': contentType,
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  const active = () => !res.destroyed && !res.writableEnded;
  const heartbeat = setInterval(() => { writeEventFrame(res, ': keep-alive\n\n'); }, 15_000);
  heartbeat.unref();
  res.once('close', () => clearInterval(heartbeat));
  return {
    write(event: Event) {
      return writeEventFrame(res, `data: ${JSON.stringify(event)}\n\n`);
    },
    close() {
      clearInterval(heartbeat);
      if (active()) res.end();
    },
  };
}
