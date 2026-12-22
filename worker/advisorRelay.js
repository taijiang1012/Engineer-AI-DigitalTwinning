// Only one encrypted message at a time. The two browser credentials are
// independent of each other and of the key that encrypts the evidence.
const reply = (value, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
const reject = (status) => reply({ ok: false }, status);
const validToken = (x) => typeof x === "string" && /^[A-Za-z0-9_-]{22}$/.test(x);
const sha = async (x) => {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(x));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
};
export async function advisorRelay(request, db, readJson) {
  if (
    request.method !== "POST" ||
    request.headers.get("Origin") !== new URL(request.url).origin ||
    request.headers.get("Content-Type")?.split(";")[0] !== "application/json"
  )
    return reject(403);
  if (!db) return reject(503);
  const data = await readJson(request, 12288).catch(() => null);
  if (!data || Object.keys(data).some((k) => !["action", "room", "token", "ticket", "packet"].includes(k)))
    return reject(400);
  const { action, room, token, ticket, packet } = data;
  if (!validToken(room) || !validToken(token) || room === token) return reject(400);
  if (
    ["join", "ask", "answer"].includes(action) &&
    (!validToken(ticket) || typeof packet !== "string" || !/^[A-Za-z0-9_-]{39,11600}$/.test(packet))
  )
    return reject(400);
  const now = Date.now(),
    key = await sha(room),
    who = await sha(token);
  const stmt = (sql, ...args) => db.prepare(sql).bind(...args);
  try {
    if (action === "open") {
      // Limit active slots. Do not persist the source address.
      const bucket = await sha(Math.floor(now / 86400000) + ":" + (request.headers.get("CF-Connecting-IP") ?? "local"));
      const expires = now + 600000;
      const [, insert] = await db.batch([
        stmt("DELETE FROM advisor_sessions WHERE expires <= ?", now),
        stmt(
          `INSERT OR IGNORE INTO advisor_sessions (room, owner, bucket, expires)
          SELECT ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM advisor_sessions) < 512
          AND (SELECT COUNT(*) FROM advisor_sessions WHERE bucket = ?) < 20`,
          key,
          who,
          bucket,
          expires,
          bucket,
        ),
      ]);
      return insert.meta.changes ? reply({ expires }) : reject(429);
    }
    if (action === "close") {
      await stmt("DELETE FROM advisor_sessions WHERE room = ? AND (owner = ? OR guest = ?)", key, who, who).run();
      return reply({ ok: true });
    }
    if (action === "poll") {
      const row = await stmt(
        `SELECT expires,phase,ticket,uses,
        CASE WHEN (owner = ? AND phase IN ('joining','question')) OR (guest = ? AND phase = 'answered')
        THEN packet ELSE NULL END AS packet FROM advisor_sessions
        WHERE room = ? AND (owner = ? OR guest = ?) AND expires > ?`,
        who,
        who,
        key,
        who,
        who,
        now,
      ).first();
      return row ? reply(row) : reject(410);
    }
    let op;
    if (action === "join") {
      op = stmt(
        `UPDATE advisor_sessions SET guest = ?, phase = 'joining', ticket = ?, packet = ?, expires = ?
        WHERE room = ? AND phase = 'waiting' AND owner <> ? AND expires > ?`,
        who,
        ticket,
        packet,
        now + 3600000,
        key,
        who,
        now,
      );
    } else if (action === "ask") {
      op = stmt(
        `UPDATE advisor_sessions SET phase = 'question', ticket = ?, packet = ?, uses = uses + 1
        WHERE room = ? AND guest = ? AND phase = 'answered' AND uses < 8 AND ticket <> ? AND expires > ?`,
        ticket,
        packet,
        key,
        who,
        ticket,
        now,
      );
    } else if (action === "claim" && validToken(ticket)) {
      op = stmt(
        `UPDATE advisor_sessions SET phase = 'working', packet = NULL
        WHERE room = ? AND owner = ? AND ticket = ? AND phase = 'question' AND expires > ?`,
        key,
        who,
        ticket,
        now,
      );
    } else if (action === "answer") {
      op = stmt(
        `UPDATE advisor_sessions SET phase = 'answered', packet = ?
        WHERE room = ? AND owner = ? AND ticket = ? AND phase IN ('joining','working') AND expires > ?`,
        packet,
        key,
        who,
        ticket,
        now,
      );
    } else if (action === "clear" && validToken(ticket)) {
      // An old pause or reply must never discard a newer request.
      op = stmt(
        `UPDATE advisor_sessions SET phase = 'answered', packet = NULL
        WHERE room = ? AND guest = ? AND ticket = ? AND phase IN ('question','working','answered') AND expires > ?`,
        key,
        who,
        ticket,
        now,
      );
    } else return reject(400);
    return (await op.run()).meta.changes ? reply({ ok: true }) : reject(409);
  } catch {
    return reject(503);
  }
}
