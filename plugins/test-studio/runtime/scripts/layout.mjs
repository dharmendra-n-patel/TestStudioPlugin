// A UI state's layout, from its accessibility snapshot: which roles it has at which depth, without names, text, counts
// or order. Page 3 of a table, the table sorted another way, or the dialog for a third record have the layout of states
// already seen, with other content. Used by discovery (playwright-discover.mjs) and the scan (a11y-scan.mjs).
import { createHash } from 'node:crypto';

export const layoutOf = snap => createHash('sha1').update([...new Set(snap.split('\n')
  .filter(l => !/^\s*- (text|\/url|\/placeholder):/.test(l))
  .map(l => l.replace(/ "(?:[^"\\]|\\.)*"/g, '').replace(/ \[(ref=[^\]]+|active|focused|checked(=[a-z]+)?|pressed(=[a-z]+)?|expanded|selected|cursor=[a-z]+)\]/g, '').replace(/:.*$/, '').trimEnd()))]
  .sort().join('\n')).digest('hex');
