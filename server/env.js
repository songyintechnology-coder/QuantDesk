// Minimal .env loader (no dependencies): KEY=value lines from the project's .env file.
// Variables already set in the environment win, so `PORT=4000 npm start` still works.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env');
let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch {}
for (const raw of text.split(/\r?\n/)) {
  const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (!m) continue;
  let v = m[2].trim();
  if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1); else v = v.startsWith('#') ? '' : v.replace(/\s+#.*$/, '');
  if (process.env[m[1]] === undefined && v !== '') process.env[m[1]] = v;
}
