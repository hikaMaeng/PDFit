import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { BookBotBook } from '../../common/protocol/book-bot/index.js';
import type { RoboQuiz } from '../../common/protocol/book-bot/robo.js';
import type { RoboGuide, RoboGuideTarget, RoboReason } from '../../common/protocol/book-bot/roboFeedback.js';
import type {
  RoboFeedbackStore, RoboGuideRow, RoboLoggedEvent, RoboMeta, RoboQuizTrial,
} from '../book-bot/types.js';
import { ROBO_BOOK_GUIDES, ROBO_READER_GUIDES } from '../book-bot/robo/reflectionPrompt.js';
import { bookTitleFromFilename } from '../services/tagSuggestion.js';
import { inTransaction } from './transaction.js';

// See docs/14-reader-signal-plan.md. The tables are created by bookBotSchema: the runtime role only has DML here.
const FRESH_EVENTS = 40;
const READ_EVENTS = 20;
const SKIPPED_QUIZZES = 6;
const BANNED_LINES = 30;
const SIGNALS = 20;
const SIGNAL_TEXT = 300;
const LEASE = `interval '10 minutes'`;

/** Thrown by addGuide when the scope is full of the reader's own lines. */
export const ROBO_GUIDE_LIMIT_CODE = 'ROBO_GUIDE_LIMIT';

/** Rows saved before the feedback columns have no meta: a quiz then counts as level 1 in the `case` form. */
export function roboMeta(meta: RoboMeta | null, quiz: boolean): RoboMeta {
  const value = meta && typeof meta === 'object' && !Array.isArray(meta) ? meta : {};
  if (!quiz) return value;
  return { ...value, level: value.level === 2 || value.level === 3 ? value.level : 1,
    form: value.form === 'spot' || value.form === 'predict' ? value.form : 'case' };
}

type Db = Pool | PoolClient;
type GuideRow = {
  id: string; folder: string | null; filename: string | null; applies_to: string; instruction: string; reason: string;
  author: 'robo' | 'reader'; events: unknown; used: number; good: number; bad: number;
};
type EventRow = {
  id: string; type: string; detail: Record<string, unknown>; created_at: Date; folder: string; filename: string; fresh: boolean;
  message_id: string | null; kind: string | null; body: string | null; quiz: RoboQuiz | null; meta: RoboMeta | null;
};

// A bubble counts once per column. An explicit rating decides alone; without one a saved comment is good
// and a removed bubble is bad. Writers report a guide as "c<id>" or "<id>".
// updated_at moves only with the sentence, so a rewritten line starts from zero.
const guideColumns = `g.id::text AS id, g.folder, g.filename, g.applies_to, g.instruction, g.reason, g.author, g.events,
  COALESCE(s.used, 0) AS used, COALESCE(s.good, 0) AS good, COALESCE(s.bad, 0) AS bad`;
const guideResult = `LEFT JOIN LATERAL (
    SELECT count(*)::int AS used,
      count(*) FILTER (WHERE CASE WHEN r.value IN (1, -1) THEN r.value = 1 ELSE m.commented_at IS NOT NULL END)::int AS good,
      count(*) FILTER (WHERE CASE WHEN r.value IN (1, -1) THEN r.value = -1 ELSE m.dismissed_at IS NOT NULL END)::int AS bad
    FROM book_robo_messages m LEFT JOIN LATERAL (
      SELECT (e.detail->>'value')::int AS value FROM book_robo_events e
      WHERE e.message_id = m.id AND e.type = 'rated' ORDER BY e.id DESC LIMIT 1
    ) r ON true
    WHERE m.meta->'used' ? g.id::text AND m.created_at >= g.updated_at
  ) s ON true`;
// What the reader still means. Every click stores the whole reaction, so only the last rating of a bubble counts, and
// likewise its last dismissed/restored. Taking one back is news only if a reflection already read the earlier one.
const meaningful = `e.type <> 'seen' AND NOT EXISTS (
    SELECT 1 FROM book_robo_events later WHERE later.message_id = e.message_id AND later.id > e.id
      AND (later.type = e.type AND e.type = 'rated' OR e.type IN ('dismissed', 'restored') AND later.type IN ('dismissed', 'restored'))
  ) AND (e.type <> 'restored' AND (e.type <> 'rated' OR (e.detail->>'value')::int <> 0) OR EXISTS (
    SELECT 1 FROM book_robo_events earlier WHERE earlier.message_id = e.message_id AND earlier.id < e.id
      AND earlier.reflected_at IS NOT NULL
      AND earlier.type = CASE e.type WHEN 'rated' THEN 'rated' ELSE 'dismissed' END
  ))`;
const eventColumns = `e.id::text AS id, e.type, e.detail, e.created_at, e.folder, e.filename,
  m.id::text AS message_id, m.kind, m.body, m.quiz, m.meta`;

function guide(row: GuideRow): RoboGuideRow {
  return {
    id: row.id, scope: row.folder === null ? 'reader' : 'book', when: row.applies_to as RoboGuideTarget,
    do: row.instruction, why: row.reason, by: row.author, used: row.used, good: row.good, bad: row.bad,
    book: row.folder === null || row.filename === null ? null : { folder: row.folder, filename: row.filename },
    events: Array.isArray(row.events) ? row.events.filter((id): id is string => typeof id === 'string') : [],
  };
}

function logged(row: EventRow): RoboLoggedEvent {
  return {
    id: row.id, type: row.type, detail: row.detail ?? {}, at: row.created_at.toISOString(), fresh: row.fresh,
    book: { folder: row.folder, filename: row.filename }, title: bookTitleFromFilename(row.filename),
    message: row.message_id === null ? null : {
      id: row.message_id, kind: row.kind ?? 'bubble', text: row.body ?? '', ...(row.quiz ? { quiz: row.quiz } : {}),
      meta: roboMeta(row.meta, !!row.quiz),
    },
  };
}

// Serializes card writes across server processes that share this database, so that the caps hold.
const lockCard = (client: PoolClient) => client.query(`SELECT pg_advisory_xact_lock(hashtext('book_robo_guides'))`);
const activeIn = `(SELECT count(*) FROM book_robo_guides c WHERE c.removed_at IS NULL
  AND c.folder IS NOT DISTINCT FROM $1 AND c.filename IS NOT DISTINCT FROM $2)`;

export function createPostgresRoboFeedback(db: Pool): RoboFeedbackStore {
  const guides = async (client: Db, folders: string[], filenames: string[]) => (await client.query<GuideRow>(`
    SELECT ${guideColumns} FROM book_robo_guides g ${guideResult}
    WHERE g.removed_at IS NULL AND (g.folder IS NULL
      OR (g.folder, g.filename) IN (SELECT * FROM unnest($1::text[], $2::text[])))
    ORDER BY (g.folder IS NULL), g.id`, [folders, filenames])).rows.map(guide);

  return {
    async record({ folder, filename }, events) {
      if (!events.length) return 0;
      // One statement: an event of another book's bubble finds no row, a repeated key is skipped, and the
      // last new dismissed/restored of the batch decides dismissed_at together with its event.
      const { rows } = await db.query<{ n: number }>(`
        WITH input AS (
          SELECT * FROM unnest($3::text[], $4::bigint[], $5::text[], $6::text[]) WITH ORDINALITY AS t(key, message_id, type, detail, n)
        ), fresh AS (
          INSERT INTO book_robo_events (event_key, folder, filename, message_id, type, detail)
          SELECT i.key, m.folder, m.filename, m.id, i.type, i.detail::jsonb
          FROM input i JOIN book_robo_messages m ON m.id = i.message_id AND (m.folder, m.filename) = ($1, $2)
          ORDER BY i.n
          ON CONFLICT (event_key) DO NOTHING RETURNING id, message_id, type
        ), final AS (
          SELECT DISTINCT ON (message_id) message_id, type FROM fresh
          WHERE type IN ('dismissed', 'restored') ORDER BY message_id, id DESC
        ), marked AS (
          UPDATE book_robo_messages m SET dismissed_at = CASE WHEN final.type = 'dismissed' THEN clock_timestamp() END
          FROM final WHERE m.id = final.message_id
        )
        SELECT count(*)::int AS n FROM fresh`,
      [folder, filename, events.map(event => event.key), events.map(event => event.messageId),
        events.map(event => event.type), events.map(event => JSON.stringify(event.detail))]);
      return rows[0].n;
    },

    async importSignals({ folder, filename }, signals) {
      if (!signals.length) return;
      // Older reader activity predates the feature. Each call keeps the latest SIGNALS per type.
      await db.query(`
        WITH bound AS (
          SELECT LEAST((SELECT min(created_at) FROM book_robo_events), clock_timestamp() - interval '14 days') AS since
        ), input AS (
          SELECT s.*, row_number() OVER (PARTITION BY s.type ORDER BY s.at DESC, s.key) AS n
          FROM unnest($3::text[], $4::text[], $5::text[], $6::timestamptz[]) AS s(key, type, body, at), bound
          WHERE s.at >= bound.since AND s.type IN ('noted', 'asked') AND length(btrim(s.body)) > 0
        )
        INSERT INTO book_robo_events (event_key, folder, filename, type, detail)
        SELECT i.key, b.folder, b.filename, i.type, jsonb_build_object('text', left(btrim(i.body), $7::int), 'at', i.at)
        FROM input i JOIN books b ON (b.folder, b.filename) = ($1, $2)
        WHERE i.n <= $8 ORDER BY i.at, i.key
        ON CONFLICT (event_key) DO NOTHING`,
      [folder, filename, signals.map(signal => signal.key), signals.map(signal => signal.type),
        signals.map(signal => signal.text.replaceAll('\0', '')), signals.map(signal => signal.at), SIGNAL_TEXT, SIGNALS]);
    },

    async quizTrials({ folder, filename }, limit) {
      const { rows } = await db.query<{
        id: string; page: number; text: string; quiz: RoboQuiz; meta: RoboMeta | null; first: number | null; reasons: unknown; retired: boolean;
      }>(`
        SELECT * FROM (
          SELECT m.id AS n, m.id::text AS id, m.page, m.body AS text, m.quiz, m.meta,
            (SELECT (e.detail->>'choice')::int FROM book_robo_events e WHERE e.message_id = m.id AND e.type = 'answered'
             AND (e.detail->>'attempt')::int = 1 ORDER BY e.id LIMIT 1) AS first,
            (SELECT e.detail->'reasons' FROM book_robo_events e WHERE e.message_id = m.id AND e.type = 'rated'
             ORDER BY e.id DESC LIMIT 1) AS reasons,
            m.dismissed_at IS NOT NULL OR EXISTS (SELECT 1 FROM book_robo_messages again
              WHERE (again.folder, again.filename) = ($1, $2) AND again.meta->>'retryOf' = m.id::text) AS retired
          FROM book_robo_messages m
          WHERE (m.folder, m.filename) = ($1, $2) AND m.quiz IS NOT NULL AND EXISTS (
            SELECT 1 FROM book_robo_events e WHERE e.message_id = m.id AND (e.type IN ('seen', 'answered')
              OR e.type = 'rated' AND e.detail->'reasons' ?| ARRAY['hard', 'obvious']))
            -- The bot took the first attempt and revealed the answer: this quiz says nothing about the reader.
            AND NOT EXISTS (SELECT 1 FROM book_robo_events e WHERE e.message_id = m.id AND e.type = 'answered'
              HAVING min((e.detail->>'attempt')::int) > 1)
          ORDER BY m.id DESC LIMIT $3
        ) trial ORDER BY n`, [folder, filename, limit]);
      return rows.map(({ id, page, text, quiz, meta: stored, first, reasons, retired }): RoboQuizTrial => {
        const meta = roboMeta(stored, true);
        return {
          id, page, text, level: meta.level ?? 1, form: meta.form ?? 'case', correct: quiz.correct, choices: quiz.choices, first, retired,
          ...(meta.clue ? { clue: meta.clue } : {}), ...(meta.retryOf ? { retryOf: meta.retryOf } : {}),
          ...(Array.isArray(meta.missed) ? { missed: meta.missed } : {}),
          reasons: Array.isArray(reasons) ? reasons.filter((reason): reason is RoboReason => typeof reason === 'string') : [],
        };
      });
    },

    async guides({ folder, filename }) {
      return (await guides(db, [folder], [filename]))
        .map(({ book: _book, events: _events, ...line }): RoboGuide => line);
    },

    async addGuide(book, input) {
      const [folder, filename] = input.scope === 'reader' ? [null, null] : [book.folder, book.filename];
      const cap = input.scope === 'reader' ? ROBO_READER_GUIDES : ROBO_BOOK_GUIDES;
      await inTransaction(db, async client => {
        await lockCard(client);
        const { rows: [{ full }] } = await client.query<{ full: boolean }>(`SELECT ${activeIn} >= $3 AS full`, [folder, filename, cap]);
        if (full) {
          // The reader's line takes the place of the robot's oldest one. It is not banned: the reader did not reject it.
          const evicted = await client.query(`
            UPDATE book_robo_guides SET removed_at = clock_timestamp(), removed_by = 'cap' WHERE id = (
              SELECT id FROM book_robo_guides c WHERE c.removed_at IS NULL AND c.author = 'robo'
                AND c.folder IS NOT DISTINCT FROM $1 AND c.filename IS NOT DISTINCT FROM $2 ORDER BY c.id LIMIT 1)`, [folder, filename]);
          if (!evicted.rowCount) throw Object.assign(new Error('The reader card is full'), { code: ROBO_GUIDE_LIMIT_CODE });
        }
        await client.query(`
          INSERT INTO book_robo_guides (folder, filename, applies_to, instruction, author)
          SELECT $1, $2, $3, $4, 'reader'
          WHERE $1::text IS NULL OR EXISTS (SELECT 1 FROM books WHERE (folder, filename) = ($1, $2))`,
        [folder, filename, input.when, input.do]);
      });
    },

    async updateGuide(id, input) {
      const result = await db.query(`
        UPDATE book_robo_guides SET instruction = $2, applies_to = $3, author = 'reader',
          updated_at = CASE WHEN instruction = $2 THEN updated_at ELSE clock_timestamp() END
        WHERE id = $1 AND removed_at IS NULL`, [id, input.do, input.when]);
      return result.rowCount === 1;
    },

    async removeGuide(id) {
      const result = await db.query(`
        UPDATE book_robo_guides SET removed_at = clock_timestamp(), removed_by = 'reader'
        WHERE id = $1 AND removed_at IS NULL`, [id]);
      return result.rowCount === 1;
    },

    async status() {
      const { rows: [row] } = await db.query<{
        pending: number; urgent: boolean; reflecting: boolean | null; reflected_at: Date | null; language: string | null;
      }>(`
        SELECT (SELECT count(*)::int FROM book_robo_events e WHERE e.reflected_at IS NULL AND ${meaningful}) AS pending,
          EXISTS (SELECT 1 FROM book_robo_events e
            WHERE e.reflected_at IS NULL AND e.type = 'rated' AND length(e.detail->>'note') > 0 AND ${meaningful}) AS urgent,
          r.claim IS NOT NULL AND r.claimed_at > clock_timestamp() - ${LEASE} AS reflecting, r.reflected_at, r.language
        FROM (SELECT 1) one LEFT JOIN book_robo_reflection r ON r.id`);
      return { pending: row.pending, urgent: row.urgent, reflecting: row.reflecting === true,
        reflectedAt: row.reflected_at?.toISOString() ?? null, language: row.language };
    },

    async claim(language) {
      const claim = randomUUID();
      return inTransaction(db, async client => {
        // The row lock decides between two servers: the loser re-reads the row and finds a live claim.
        const slot = await client.query(`
          INSERT INTO book_robo_reflection AS r (id, claim, claimed_at, language) VALUES (true, $1, clock_timestamp(), $2)
          ON CONFLICT (id) DO UPDATE SET claim = EXCLUDED.claim, claimed_at = EXCLUDED.claimed_at,
            language = COALESCE(EXCLUDED.language, r.language)
          WHERE r.claim IS NULL OR r.claimed_at <= clock_timestamp() - ${LEASE}`, [claim, language ?? null]);
        if (!slot.rowCount) return null;
        const fresh = (await client.query<EventRow>(`
          SELECT ${eventColumns}, true AS fresh FROM book_robo_events e LEFT JOIN book_robo_messages m ON m.id = e.message_id
          WHERE e.reflected_at IS NULL AND ${meaningful} ORDER BY e.id LIMIT $1`, [FRESH_EVENTS])).rows;
        if (!fresh.length) {
          await client.query('UPDATE book_robo_reflection SET claim = NULL, claimed_at = NULL WHERE claim = $1', [claim]);
          return null;
        }
        const read = (await client.query<EventRow>(`
          SELECT ${eventColumns}, false AS fresh FROM book_robo_events e LEFT JOIN book_robo_messages m ON m.id = e.message_id
          WHERE e.reflected_at IS NOT NULL AND ${meaningful} ORDER BY e.id DESC LIMIT $1`, [READ_EVENTS])).rows;
        // Context only: quizzes shown since the oldest fresh event that the reader left unanswered.
        const skipped = (await client.query<EventRow>(`
          SELECT * FROM (
            SELECT DISTINCT ON (e.message_id) ${eventColumns}, false AS fresh
            FROM book_robo_events e JOIN book_robo_messages m ON m.id = e.message_id
            WHERE e.id > $1 AND e.type = 'seen' AND m.quiz IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM book_robo_events a WHERE a.message_id = m.id AND a.type = 'answered')
            ORDER BY e.message_id, e.id DESC
          ) skipped ORDER BY id::bigint DESC LIMIT $2`, [fresh[0].id, SKIPPED_QUIZZES])).rows;
        const events = [...read, ...skipped, ...fresh].map(logged).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
        const books = new Map(events.map(event => [JSON.stringify([event.book.folder, event.book.filename]), event.book]));
        const folders = [...books.values()].map(book => book.folder);
        const filenames = [...books.values()].map(book => book.filename);
        const banned = await client.query<{ instruction: string }>(`
          SELECT instruction FROM (
            SELECT DISTINCT ON (g.instruction) g.instruction, g.removed_at FROM book_robo_guides g
            WHERE g.removed_by = 'reader' AND (g.folder IS NULL
                OR (g.folder, g.filename) IN (SELECT * FROM unnest($1::text[], $2::text[])))
              AND NOT EXISTS (SELECT 1 FROM book_robo_guides a WHERE a.removed_at IS NULL AND a.instruction = g.instruction)
            ORDER BY g.instruction, g.removed_at DESC
          ) line ORDER BY removed_at DESC LIMIT $3`, [folders, filenames, BANNED_LINES]);
        return { claim, events, guides: await guides(client, folders, filenames), banned: banned.rows.map(row => row.instruction) };
      });
    },

    async apply(batch, changes) {
      return inTransaction(db, async client => {
        const held = await client.query('SELECT 1 FROM book_robo_reflection WHERE id AND claim = $1 FOR UPDATE', [batch.claim]);
        if (!held.rowCount) return false;
        await lockCard(client);
        for (const change of changes) {
          const evidence = JSON.stringify(change.events);
          if (change.op === 'add') {
            const [folder, filename] = change.scope === 'reader' || !change.book ? [null, null] : [change.book.folder, change.book.filename];
            // The card may have changed since the claim: the cap, the reader's deletions and duplicates are checked again.
            await client.query(`
              INSERT INTO book_robo_guides (folder, filename, applies_to, instruction, reason, author, events)
              SELECT $1, $2, $3, $4, $5, 'robo', $6::jsonb
              WHERE ($1::text IS NULL OR EXISTS (SELECT 1 FROM books WHERE (folder, filename) = ($1, $2)))
                AND ${activeIn} < $7
                AND NOT EXISTS (SELECT 1 FROM book_robo_guides x WHERE x.instruction = $4 AND (x.removed_by = 'reader'
                  OR (x.removed_at IS NULL AND x.folder IS NOT DISTINCT FROM $1 AND x.filename IS NOT DISTINCT FROM $2)))`,
            [folder, filename, change.when, change.do, change.why, evidence,
              folder === null ? ROBO_READER_GUIDES : ROBO_BOOK_GUIDES]);
          } else if (change.op === 'revise') {
            await client.query(`
              UPDATE book_robo_guides SET instruction = $2, reason = $3, events = $4::jsonb,
                updated_at = CASE WHEN instruction = $2 THEN updated_at ELSE clock_timestamp() END
              WHERE id = $1 AND author = 'robo' AND removed_at IS NULL`, [change.id, change.do, change.why, evidence]);
            // A line only ever widens from one book to the reader, and only while the reader scope has room.
            if (change.scope === 'reader') await client.query(`
              UPDATE book_robo_guides SET folder = NULL, filename = NULL
              WHERE id = $1 AND author = 'robo' AND removed_at IS NULL AND folder IS NOT NULL
                AND (SELECT count(*) FROM book_robo_guides c WHERE c.removed_at IS NULL AND c.folder IS NULL) < $2`,
            [change.id, ROBO_READER_GUIDES]);
          } else {
            await client.query(`
              UPDATE book_robo_guides SET removed_at = clock_timestamp(), removed_by = 'robo', reason = $2, events = $3::jsonb
              WHERE id = $1 AND author = 'robo' AND removed_at IS NULL`, [change.id, change.why, evidence]);
          }
        }
        await client.query(`UPDATE book_robo_events SET reflected_at = clock_timestamp()
          WHERE id = ANY($1::bigint[]) AND reflected_at IS NULL`, [batch.events.filter(event => event.fresh).map(event => event.id)]);
        await client.query(`UPDATE book_robo_reflection
          SET claim = NULL, claimed_at = NULL, reflected_at = clock_timestamp() WHERE id`);
        return true;
      });
    },

    async release(claim) {
      await db.query('UPDATE book_robo_reflection SET claim = NULL, claimed_at = NULL WHERE claim = $1', [claim]);
    },
  };
}
