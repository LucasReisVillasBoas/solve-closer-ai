import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

// Keep private settings out of Vite's public environment and its resolved-env debug log.
export function createServerEnvironment(mode, directory, inherited = process.env) {
  const overrides = Object.fromEntries(Object.entries(inherited).filter(([name]) => name.startsWith('SOLVE_')));
  const names = ['.env', '.env.local', '.env.' + mode, '.env.' + mode + '.local'];
  let revision, settings;
  return () => {
    const state = statSync(resolve(directory, '.env.local'), { bigint: true, throwIfNoEntry: false });
    const next = state ? [state.ino, state.mtimeNs, state.ctimeNs, state.size].join(':') : 'absent';
    if (next !== revision) {
      const values = {};
      for (const name of names) {
        let content;
        try { content = readFileSync(resolve(directory, name), 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        for (const [key, value] of Object.entries(parseEnv(content))) {
          if (key.startsWith('SOLVE_')) values[key] = value;
        }
      }
      settings = { ...values, ...overrides };
      revision = next;
    }
    return settings;
  };
}
