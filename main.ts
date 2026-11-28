// The program the harness runs: `node /bot/main.ts` (node22). It reads every
// case from /input/cases.json (a JSON array of {id, input}), answers each one
// alone with run() from solve.js, and writes /output/answers.json: a JSON
// array of the answers, one per case and in the cases' order. Outside a
// container MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR stand in for /input
// and /output.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before solve.js is imported so all of
// its work runs under it (the house baseline runs with it, and an entry
// may tune V8's flags the same way).
setFlagsFromString('--no-incremental-marking');

/** solve.js, imported by its URL (a .js module carries no types) and typed by its contract. */
const { run } = (await import(new URL('./solve.js', import.meta.url).href)) as { run: (input: unknown) => unknown };

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

/** The cases file, validated: an array of {id, input} objects. */
function readCases(): { id: string; input: unknown }[] {
  const parsed: unknown = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8'));
  if (!Array.isArray(parsed)) throw new TypeError('makefun-diff: cases.json must hold a JSON array');
  for (const c of parsed) {
    if (c === null || typeof c !== 'object' || typeof (c as { id?: unknown }).id !== 'string' || !('input' in c)) {
      throw new TypeError('makefun-diff: every case must be {id, input}');
    }
  }
  return parsed as { id: string; input: unknown }[];
}

/** Answer every case alone with run() and write the answers in order. */
function main(): void {
  const cases = readCases();
  const answers: unknown[] = [];
  for (const c of cases) {
    const answer = run(c.input);
    if (typeof answer !== 'string') throw new TypeError('makefun-diff: run() must return the patch as one string');
    answers.push(answer);
  }
  mkdirSync(OUTPUT_DIR, { recursive: true });
  writeFileSync(join(OUTPUT_DIR, 'answers.json'), JSON.stringify(answers));
}

main();
