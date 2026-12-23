'use strict';
// Return-visit counter (MONFR-23). Server-side, one file per user on the data volume, so it survives restarts
// and is included in the volume backup (MONFR-7).
//
//   DATA_DIR/users/<username>/visits.json   { username, days: ["YYYY-MM-DD", ...], updatedAt }
//
// A "visit" is a UTC calendar day on which the user made at least one logged-in request. Every page load asks
// GET /api/state (also when the page itself came from the service worker cache), so one online open of the app
// counts. A "return visit" is any visit day after the user's first one. Fully offline use is not counted.
//
// The same metrics run on two sources, so the counter can be compared with the history from before it existed:
//   counter  = visits.json (from MONFR-23 onwards)
//   backups  = users/<u>/backups/state-YYYY-MM-DD.json, one file per UTC day on which the user saved anything
//              (kept forever by store.writeState). A save day is also a visit day, so this is a lower bound.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const store = require('./store');

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
const visitsFile = u => path.join(store.userDir(u), 'visits.json');

// { days, corrupt }: corrupt = the file exists but could not be read as { days: [...] }. The reporting path
// counts it as empty; the write path moves it aside first, so a damaged file never silently wipes history.
async function readVisitsState(u) {
  let doc;
  try {
    doc = await store.readJson(visitsFile(u)); // null when the file does not exist
  } catch (e) {
    return { days: [], corrupt: true };
  }
  if (!doc || !Array.isArray(doc.days)) return { days: [], corrupt: doc !== null };
  return { days: [...new Set(doc.days.filter(d => DAY_RE.test(d)))].sort(), corrupt: false };
}

async function readVisits(u) {
  return (await readVisitsState(u)).days;
}

const lastRecorded = new Map(); // username -> day already on disk (saves a file read on every request)
const queues = new Map();       // serialize writes per user
function recordVisit(username, now = Date.now()) {
  const day = utcDay(now);
  if (lastRecorded.get(username) === day) return Promise.resolve(false);
  const run = async () => {
    const { days, corrupt } = await readVisitsState(username);
    if (corrupt) {
      // Never overwrite a damaged file: move it aside so the old history stays on disk and recoverable.
      const aside = `${visitsFile(username)}.corrupt-${now}`;
      await fsp.mkdir(store.userDir(username), { recursive: true });
      await fsp.rename(visitsFile(username), aside);
      console.error(`visit counter: ${username}'s visits.json was damaged; kept as ${path.basename(aside)}`);
    }
    let added = false;
    if (!days.includes(day)) {
      days.push(day); days.sort(); added = true;
      await fsp.mkdir(store.userDir(username), { recursive: true });
      await store.writeJson(visitsFile(username), { username, days, updatedAt: now });
    }
    lastRecorded.set(username, day);
    return added;
  };
  const p = (queues.get(username) || Promise.resolve()).then(run, run);
  queues.set(username, p.catch(() => {}));
  return p;
}
const pendingVisits = () => Promise.allSettled([...queues.values()]);

async function backupDays(u) {
  const names = await fsp.readdir(path.join(store.userDir(u), 'backups')).catch(() => []);
  const days = names.map(n => (n.match(/^state-(\d{4}-\d{2}-\d{2})\.json$/) || [])[1]).filter(Boolean);
  return [...new Set(days)].sort();
}

// All users with a folder under users/ (deleted accounts keep their data, and their history still counts).
async function userNames() {
  const names = await fsp.readdir(store.DIRS.users, { withFileTypes: true }).catch(() => []);
  return names.filter(d => d.isDirectory() && store.validUsername(d.name)).map(d => d.name).sort();
}

const addDays = (day, n) => utcDay(Date.parse(day + 'T00:00:00Z') + n * 86400e3);

/* The metrics, for days in [since, until] (inclusive, UTC):
   - users:            users with at least one visit day in the window
   - returningUsers:   of those, users with two or more visit days (came back at least once)
   - returnUserRate:   returningUsers / users
   - visitDays:        user-days with a visit;  returnVisits = visitDays - users (every day after a user's first)
   - return7d:         of the visit days d with d+7 <= until (so the whole week after is observed), the share
                       followed by another visit of the same user within d+1..d+7. */
function metrics(perUser, { since = '0000-00-00', until = '9999-12-31' } = {}) {
  const rows = [];
  let eligible = 0, returned7 = 0;
  const lastEligible = until === '9999-12-31' ? null : addDays(until, -7);
  for (const [username, all] of Object.entries(perUser)) {
    const days = all.filter(d => d >= since && d <= until);
    if (!days.length) continue;
    let e = 0, r = 0;
    if (lastEligible) {
      for (const d of days) {
        if (d > lastEligible) continue;
        e++;
        const end = addDays(d, 7);
        if (days.some(x => x > d && x <= end)) r++;
      }
    }
    eligible += e; returned7 += r;
    rows.push({ username, days: days.length, returnVisits: days.length - 1, first: days[0], last: days[days.length - 1], e7: e, r7: r });
  }
  const users = rows.length, returningUsers = rows.filter(r => r.days >= 2).length;
  const visitDays = rows.reduce((n, r) => n + r.days, 0);
  const pct = (a, b) => b ? Math.round(1000 * a / b) / 10 : null;
  return {
    since, until, users, returningUsers, returnUserRate: pct(returningUsers, users),
    visitDays, returnVisits: visitDays - users,
    return7d: lastEligible ? { eligibleDays: eligible, returnedWithin7: returned7, rate: pct(returned7, eligible) } : null,
    rows,
  };
}

async function collect(source, { exclude = [] } = {}) {
  const read = source === 'backups' ? backupDays : readVisits;
  const out = {};
  for (const u of await userNames()) if (!exclude.includes(u)) out[u] = await read(u);
  return out;
}

module.exports = { utcDay, recordVisit, pendingVisits, readVisits, backupDays, metrics, collect, visitsFile, addDays };
