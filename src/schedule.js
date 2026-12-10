'use strict';

// Schedule ("Tidsplan"): happy hours and announcements that start and stop by themselves.
// An entry has a kind (happy = highlights drinks, info = only a message), weekdays (none = every day), a start and
// end time (end before start = runs past midnight; equal = all day), an optional date range, and for happy hours
// the drinks it applies to (none = all). Times are the server's local time (TZ).

const MAX_ENTRIES = 50;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const mins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const atMinutes = (day, m) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, m, 0, 0).getTime();

// Does the entry's window that STARTS on the given calendar day exist? Returns { start, end } in ms or null.
function windowOn(e, day) {
  if (!e.active) return null;
  if (e.days.length && !e.days.includes(day.getDay())) return null;
  const date = ymd(day);
  if ((e.dateFrom && date < e.dateFrom) || (e.dateTo && date > e.dateTo)) return null;
  const s = mins(e.start); const f = mins(e.end);
  const start = atMinutes(day, s);
  const end = f === s ? atMinutes(day, s + 1440) : f > s ? atMinutes(day, f) : atMinutes(day, f + 1440);
  return { start, end };
}

// What is on at `now`, and what starts in the next `horizonH` hours.
function agenda(entries, now = Date.now(), horizonH = 24) {
  const today = new Date(now);
  const days = [-1, 0, 1, 2].map((n) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + n, 12));
  const active = []; const upcoming = [];
  for (const e of entries) {
    let isActive = false;
    for (const day of days) {
      const w = windowOn(e, day);
      if (!w) continue;
      if (w.start <= now && now < w.end) { if (!isActive) { active.push({ ...pub(e), startsAt: w.start, endsAt: w.end }); isActive = true; } }
      else if (w.start > now && w.start <= now + horizonH * 3600e3 && !upcoming.some((u) => u.id === e.id)) upcoming.push({ ...pub(e), startsAt: w.start, endsAt: w.end });
    }
  }
  upcoming.sort((a, b) => a.startsAt - b.startsAt);
  active.sort((a, b) => a.endsAt - b.endsAt);
  return { active, upcoming: upcoming.filter((u) => !active.some((a) => a.id === u.id)) };
}
const pub = (e) => ({ id: e.id, kind: e.kind, title: e.title, note: e.note, start: e.start, end: e.end, drinkIds: e.drinkIds });

function parseEntry(b, { str, U }) {
  const kind = b.kind === 'info' ? 'info' : b.kind === 'happy' || b.kind === undefined ? 'happy' : null;
  if (!kind) throw U.httpError(400, 'invalid_kind');
  const title = str(b.title, 40);
  if (!title) throw U.httpError(400, 'invalid_name');
  const note = str(b.note, 120);
  if (!TIME_RE.test(String(b.start || '')) || !TIME_RE.test(String(b.end || ''))) throw U.httpError(400, 'invalid_time');
  const days = [...new Set((Array.isArray(b.days) ? b.days : []).map(Number))];
  if (days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) throw U.httpError(400, 'invalid_days');
  const dateFrom = b.dateFrom ? String(b.dateFrom) : ''; const dateTo = b.dateTo ? String(b.dateTo) : '';
  if ((dateFrom && !DATE_RE.test(dateFrom)) || (dateTo && !DATE_RE.test(dateTo)) || (dateFrom && dateTo && dateTo < dateFrom)) throw U.httpError(400, 'invalid_date');
  const ids = (Array.isArray(b.drinkIds) ? b.drinkIds : []).map((x) => String(x)).filter((x) => /^[A-Za-z0-9_-]{1,64}$/.test(x)).slice(0, 200);
  return { kind, title, note, days, start: b.start, end: b.end, dateFrom, dateTo, drinkIds: kind === 'happy' ? [...new Set(ids)] : [], active: b.active === false ? 0 : 1 };
}

function registerSchedule(ctx) {
  const { route, ADMIN, db, row, rows, run, audit, U, str } = ctx;
  const out = (r) => ({ id: r.id, kind: r.kind, title: r.title, note: r.note, days: JSON.parse(r.days), start: r.start, end: r.end, dateFrom: r.date_from, dateTo: r.date_to, drinkIds: JSON.parse(r.drink_ids), active: !!r.active });
  const all = () => rows('SELECT * FROM schedule ORDER BY start, id').map(out);
  const now = () => agenda(all());

  route('GET', '/api/schedule', ADMIN, ({ res }) => U.sendJson(res, 200, { entries: all(), agenda: now() }));
  const save = (sql, e, extra = []) => run(sql, e.kind, e.title, e.note, JSON.stringify(e.days), e.start, e.end, e.dateFrom, e.dateTo, JSON.stringify(e.drinkIds), e.active, ...extra);
  route('POST', '/api/schedule', ADMIN, async ({ req, res, ip }) => {
    if (row('SELECT COUNT(*) AS n FROM schedule').n >= MAX_ENTRIES) throw U.httpError(400, 'too_many_entries');
    const e = parseEntry(await U.readJson(req), { str, U });
    const id = save('INSERT INTO schedule (kind, title, note, days, start, end, date_from, date_to, drink_ids, active, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)', e, [Date.now()]).lastInsertRowid;
    audit(db, 'admin', ip, 'schedule_created', { title: e.title });
    U.sendJson(res, 201, out(row('SELECT * FROM schedule WHERE id = ?', id)));
  });
  route('PUT', '/api/schedule/:id', ADMIN, async ({ req, res, params, ip }) => {
    const id = Number(params.id);
    if (!row('SELECT id FROM schedule WHERE id = ?', id)) throw U.httpError(404, 'not_found');
    const e = parseEntry(await U.readJson(req), { str, U });
    save('UPDATE schedule SET kind = ?, title = ?, note = ?, days = ?, start = ?, end = ?, date_from = ?, date_to = ?, drink_ids = ?, active = ? WHERE id = ?', e, [id]);
    audit(db, 'admin', ip, 'schedule_updated', { title: e.title });
    U.sendJson(res, 200, out(row('SELECT * FROM schedule WHERE id = ?', id)));
  });
  route('DELETE', '/api/schedule/:id', ADMIN, ({ res, params, ip }) => {
    const r = row('SELECT id, title FROM schedule WHERE id = ?', Number(params.id));
    if (!r) throw U.httpError(404, 'not_found');
    run('DELETE FROM schedule WHERE id = ?', r.id);
    audit(db, 'admin', ip, 'schedule_deleted', { title: r.title });
    U.sendJson(res, 200, { ok: true });
  });

  return { agenda: now, MAX_ENTRIES };
}

module.exports = { registerSchedule, agenda, windowOn, parseEntry, MAX_ENTRIES };
