'use strict';
// MONFR-10: daily backups are pruned to BACKUP_KEEP_DAYS files per user.
// Run: node scripts/backup-test.js   (also invoked by `make test`)
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const KEEP = 3;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-backup-test-'));
process.env.DATA_DIR = dataDir;
process.env.BACKUP_KEEP_DAYS = String(KEEP);
const store = require('../store.js'); // reads env at require time

let failed = 0;
const check = (name, cond) => { console.log((cond ? 'ok  ' : 'FAIL: ') + name); if (!cond) failed++; };

// The default is 30 when BACKUP_KEEP_DAYS is unset (checked in a clean process).
const nxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mf-backup-nx-'));
const def = execFileSync(process.execPath, ['-e', 'console.log(require("./store.js").BACKUP_KEEP_DAYS)'], { cwd: path.join(__dirname, '..'), env: { PATH: process.env.PATH, DATA_DIR: nxDir } });
check('default BACKUP_KEEP_DAYS is 30', String(def).trim() === '30');
fs.rmSync(nxDir, { recursive: true, force: true });
check('store honours BACKUP_KEEP_DAYS', store.BACKUP_KEEP_DAYS === KEEP);

(async () => {
  await store.createUser('tester', 'secret1');
  const bdir = path.join(store.userDir('tester'), 'backups');

  // Seed 10 fake daily backups plus one file that is not a daily backup.
  for (let d = 1; d <= 10; d++) {
    fs.writeFileSync(path.join(bdir, `state-2020-01-${String(d).padStart(2, '0')}.json`), '{}');
  }
  fs.writeFileSync(path.join(bdir, 'state.json'), 'not-a-daily-backup');
  fs.writeFileSync(path.join(bdir, 'notes.txt'), 'untouched');

  // One real write prunes: exactly KEEP daily files remain, newest first by date.
  await store.writeState('tester', { hello: 'world' });
  await store.pendingWrites();
  const today = new Date().toISOString().slice(0, 10);
  const daily = fs.readdirSync(bdir).filter(n => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
  check(`pruning keeps exactly ${KEEP} daily backups`, daily.length === KEEP);
  check(`newest kept are 2020-01-09, 2020-01-10 and today (${today})`,
    daily.join(',') === ['state-2020-01-09.json', 'state-2020-01-10.json', `state-${today}.json`].join(','));
  check('today\'s backup holds the written state',
    JSON.parse(fs.readFileSync(path.join(bdir, `state-${today}.json`), 'utf8')).hello === 'world');
  check('non-daily files in backups/ are not deleted',
    fs.existsSync(path.join(bdir, 'notes.txt')) && fs.existsSync(path.join(bdir, 'state.json')));
  check('state.json still written', (await store.readState('tester')).hello === 'world');

  // A second write on the same day keeps the count at KEEP (no duplicate for today).
  await store.writeState('tester', { hello: 'again' });
  await store.pendingWrites();
  const daily2 = fs.readdirSync(bdir).filter(n => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(n));
  check('same-day rewrite does not add a file', daily2.length === KEEP);

  // Pruning is per user: another user's old backups are untouched.
  await store.createUser('other', 'secret2');
  const obdir = path.join(store.userDir('other'), 'backups');
  fs.writeFileSync(path.join(obdir, 'state-2020-01-01.json'), '{}');
  await store.writeState('tester', { hello: 'third' });
  await store.pendingWrites();
  check('another user\'s backups are not pruned', fs.existsSync(path.join(obdir, 'state-2020-01-01.json')));

  fs.rmSync(dataDir, { recursive: true, force: true });
  if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
  console.log('backup pruning test passed');
})().catch(e => { console.error(e); fs.rmSync(dataDir, { recursive: true, force: true }); process.exit(1); });