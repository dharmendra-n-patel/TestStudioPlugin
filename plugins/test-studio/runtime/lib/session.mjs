// The signed-in session, found as ts finds it (TestStudio.Local/Sessions.cs), so a sign-in through `ts auth` or the
// ts-auth skill serves both. Claude never reads these files: only their paths pass through here.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative, isAbsolute, resolve } from 'node:path';
import { UserError } from './repo.mjs';

export const AUTH_DIR = join(process.env.LOCALAPPDATA ?? join(process.env.USERPROFILE ?? '', 'AppData', 'Local'), 'TestStudio', 'auth');

/** Where `ts auth` saves the session for this repo and base URL: Repo.HashOf(root lowercased + "|" + origin). */
export function sessionFileFor(repo, baseUrl) {
  const hash = createHash('sha256').update(`${resolve(repo).replace(/[\\/]+$/, '').toLowerCase()}|${new URL(baseUrl).origin.toLowerCase()}`, 'utf8').digest('hex').slice(0, 16);
  return join(AUTH_DIR, `${hash}.json`);
}

const inside = (dir, file) => { const rel = relative(dir, file); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); };

/**
 * The session to use: TS_SESSION_FILE when set (it must exist, outside the repo), else the saved one when there is
 * one, else null (signed out). Returns { file, from } or throws a UserError.
 */
export function resolveSession(repo, baseUrl) {
  const env = process.env.TS_SESSION_FILE;
  if (env) {
    const file = resolve(env);
    if (inside(repo, file)) throw new UserError(2, 'TS_SESSION_FILE points inside the repo, where it could be committed. Keep session files outside the repo.');
    if (!existsSync(file)) throw new UserError(2, `TS_SESSION_FILE names ${file}, which doesn't exist.`);
    return { file, from: 'TS_SESSION_FILE' };
  }
  const saved = sessionFileFor(repo, baseUrl);
  return existsSync(saved) ? { file: saved, from: 'saved sign-in' } : null;
}

/** Refuses a file in .teststudio/ (outside the local scan and result folders) that looks like a browser session. */
export function checkRepo(repo) {
  const dir = join(repo, '.teststudio');
  const local = ['scans', 'results', 'skill-scans'].map(d => join(dir, d));
  const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => {
    const p = join(d, e.name);
    return e.isDirectory() ? (local.some(l => inside(l, p)) ? [] : walk(p)) : e.name.endsWith('.json') ? [p] : [];
  });
  for (const file of existsSync(dir) ? walk(dir) : []) {
    try {
      if (statSync(file).size > 5_000_000) continue;
      const json = JSON.parse(readFileSync(file, 'utf8'));
      if (json && Array.isArray(json.cookies))
        throw new UserError(2, `${file} looks like a browser session (it has cookies). Delete it: sessions must stay outside the repo.`);
    } catch (e) { if (e instanceof UserError) throw e; }
  }
}
