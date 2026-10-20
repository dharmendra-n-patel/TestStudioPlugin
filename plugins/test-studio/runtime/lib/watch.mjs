// Follows a job's progress log (lib/progress.mjs) and prints each new line, for Claude Code's Monitor tool: every
// printed line is one event. Exits after Done, Failed or Stopped, or with a Failed line when the job's process is gone
// without one (a crash is never silent), or when no job starts within --wait seconds.
//
//   node watch.mjs --repo=<repo root> [--wait=120]
//
// A finished log from before the watch began is the last job's and isn't replayed; joining a job that's still
// running (a watch started again after expiring) shows only its latest line. Ending the watch never stops the job.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findRepo } from './repo.mjs';
import { END, progressFile } from './progress.mjs';

const arg = name => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
// No .teststudio/ yet: discovery is about to set one up in that folder.
const repo = findRepo(arg('repo')) ?? resolve(arg('repo') ?? process.cwd());
const file = progressFile(repo);
const wait = (Number(arg('wait')) || 120) * 1000;
const began = Date.now();
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

let header = null, shown = 0, pid = null, crashed = null;
const tick = () => {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  const h = /^# pid (\d+) started (\d+)/.exec(lines[0] ?? '');
  if (h && h[0] !== header) {
    // A log we haven't seen: a job started after the watch began, or one that was already going.
    header = h[0]; crashed = null;
    const finished = lines.some(l => END.test(l));
    if (Number(h[2]) >= began - 5_000) { pid = Number(h[1]); shown = 1; }
    else if (!finished && alive(Number(h[1]))) { pid = Number(h[1]); shown = Math.max(1, lines.length - 1); }
    else {
      // The last job's: wait for the next. One that died without an end line is reported after 15 s, unless a new
      // job (just started, not yet logging) replaces it first.
      pid = null; shown = lines.length;
      if (!finished) crashed = Date.now();
    }
  }
  if (crashed && Date.now() - crashed > 15_000) { console.log('Failed: the last job ended without finishing. Its own output says why.'); process.exit(1); }
  for (const l of lines.slice(shown)) {
    shown++;
    console.log(l);
    if (END.test(l)) process.exit(0);
  }
  if (pid && !alive(pid)) { console.log('Failed: the job ended without finishing. Its own output says why.'); process.exit(1); }
  if (!pid && Date.now() - began > wait) { console.log(`Failed: no Test Studio job started in ${wait / 1000} s.`); process.exit(1); }
};
tick();
setInterval(tick, 1000);
