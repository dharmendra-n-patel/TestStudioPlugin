// A job's progress for the developer, as a short log that lib/watch.mjs follows (through Claude Code's Monitor tool).
// One file per repo, outside it, in the temp folder: one job runs per repo at a time (the .lock). Lines:
//   # pid <n> started <ms>     the job's process (so the watcher can tell a crash from a quiet stretch) and start
//   Started: …                 what's being done
//   Progress: …                where it is; at most one every 30 s, and one a minute when nothing changed
//   Done: … / Failed: … / Stopped: …   the end
import { appendFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const EVERY = 30_000, QUIET = 60_000;
export const END = /^(Done|Failed|Stopped):/;

/** The progress log for a repo. */
export const progressFile = repo => join(tmpdir(), `ts-progress-${createHash('sha256').update(resolve(repo).toLowerCase()).digest('hex').slice(0, 16)}.log`);

let active = null;

/** Starts a job's log (replacing the last one) with its first line, and returns the reporter. */
export function startProgress(repo, text) {
  const file = progressFile(repo);
  writeFileSync(file, `# pid ${process.pid} started ${Date.now()}\n`);
  let last = 0, pending = null, ended = false;
  const line = s => { try { appendFileSync(file, s.replace(/\s+/g, ' ').trim() + '\n'); } catch { } last = Date.now(); };
  // Nothing new for a minute: say what it's still on, so a long page doesn't look like a hang.
  let current = text;
  const timer = setInterval(() => { if (!ended && Date.now() - last >= QUIET) line(`Progress: still working. ${current}`); }, 5_000);
  timer.unref();
  const end = s => { if (ended) return; ended = true; clearInterval(timer); line(s); };
  active = {
    /** Where the job is now; written when 30 s have passed since the last line. */
    step(s) { current = s; pending = s; if (Date.now() - last >= EVERY) { line(`Progress: ${s}`); pending = null; } },
    /** A line worth saying at once (a phase starting). */
    note(s) { current = s; line(`Progress: ${s}`); },
    done: s => end(`Done: ${s}`),
    failed: s => end(`Failed: ${s}`),
    stopped: s => end(`Stopped: ${s}`),
  };
  line(`Started: ${text}`);
  return active;
}

/** Ends the running job's log as failed, when there is one (an error before its own Done). */
export function failActive(message) { active?.failed(message); }

/** A phase worth saying at once in the running job's log, when there is one. */
export function noteActive(message) { active?.note(message); }
