import { Router } from 'express';
import type { Pool } from 'pg';
import { gestureRoute, parseGestureSettings, type GestureSettings } from '@pdfit/pdfit/common/protocol/media-inputs';

const key = 'gesture-rules-v2';

export function createGestureRouter(pool: Pool) {
  const router = Router();
  router.get(gestureRoute.path, async (_req, res, next) => {
    try {
      const { rows } = await pool.query('SELECT value FROM app_settings WHERE key=$1', [key]);
      res.json({ rules: rows.length ? JSON.parse(rows[0].value) : null } satisfies GestureSettings);
    } catch (error) { next(error); }
  });
  router.put(gestureRoute.path, async (req, res, next) => {
    const settings = parseGestureSettings(req.body);
    if (!settings?.rules) { res.sendStatus(400); return; }
    try {
      const conflict = req.get('If-None-Match') === '*' ? 'NOTHING' : 'UPDATE SET value=excluded.value, updated_at=excluded.updated_at';
      const result = await pool.query('INSERT INTO app_settings(key,value) VALUES ($1,$2) ON CONFLICT(key) DO ' + conflict,
        [key, JSON.stringify(settings.rules)]);
      res.sendStatus(result.rowCount ? 204 : 412);
    } catch (error) { next(error); }
  });
  return router;
}
