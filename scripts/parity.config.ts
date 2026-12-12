// `pnpm parity`: checks this server against the search page of the portal (scripts/parity.ts).
//
// The portal's own parser and compiler are read from its git repository, at a ref, into a temporary
// folder: nothing is changed or checked out there. Its dependencies (the Lezer parser runtime) are
// resolved from the node_modules of that checkout.
//
//   GLOBALISE_PORTAL_REPO  the checkout (default: ../globalise-research-portal-experimental)
//   GLOBALISE_PORTAL_REF   the ref to read (default: origin/search-vibe, else refs/heads/search-vibe;
//                          a tag has the name of the branch, so the ref is written in full)

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

const repo = resolve(process.env.GLOBALISE_PORTAL_REPO ?? '../globalise-research-portal-experimental');
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024 });

function portalRef(): string {
  if (process.env.GLOBALISE_PORTAL_REF) return process.env.GLOBALISE_PORTAL_REF;
  for (const ref of ['refs/remotes/origin/search-vibe', 'refs/heads/search-vibe']) {
    try {
      git('rev-parse', '--verify', '--quiet', ref);
      return ref;
    } catch {
      // The next one.
    }
  }
  throw new Error(`No search-vibe branch in ${repo}. Set GLOBALISE_PORTAL_REPO to a checkout of globalise-research-portal-experimental, or GLOBALISE_PORTAL_REF to a ref.`);
}

const ref = portalRef();
const commit = git('rev-parse', ref).toString().trim();
const dir = mkdtempSync(join(tmpdir(), 'globalise-parity-'));
execFileSync('tar', ['-x', '-C', dir], { input: git('archive', commit, 'MANUAL.md', 'packages/search/src', 'packages/searchfield/src', 'packages/common/src/uri') });

// The package of the search bar as the compiler needs it: its parser and writer, without the editor.
writeFileSync(
  join(dir, 'searchfield.ts'),
  `export { default as getQuery } from './packages/searchfield/src/getQuery';
export { default as printQuery } from './packages/searchfield/src/lucene/ast/printQuery';
export { escapePattern, isBareRegex, isBareWildcard } from './packages/searchfield/src/lucene/ast/parseQuery';
export { encodeEntityToken } from './packages/searchfield/src/entityToken';
`,
);
writeFileSync(
  join(dir, 'portal.ts'),
  `export { parseSearchQuery } from './packages/search/src/fields/parseSearchQuery';
export { default as compileQuery } from './packages/search/src/indices/documents/compileQuery.server';
export { default as getQueryErrors } from './packages/search/src/utils/getQueryErrors';
export { printQuery } from './searchfield';
`,
);

const portalRequire = createRequire(join(repo, 'package.json'));
const dependency = (name: string) => {
  try {
    return portalRequire.resolve(name);
  } catch {
    throw new Error(`${name} is not installed in ${repo}: run pnpm install there (the parser of the portal needs it).`);
  }
};

export default defineConfig({
  resolve: {
    alias: {
      '@knaw-huc/searchfield': join(dir, 'searchfield.ts'),
      '@globalise/common/uri': join(dir, 'packages/common/src/uri/isInternalUri.ts'),
      '@lezer/lr': dependency('@lezer/lr'),
      '@lezer/common': dependency('@lezer/common'),
    },
  },
  test: {
    include: ['scripts/parity.ts'],
    env: { PARITY_PORTAL_DIR: dir, PARITY_PORTAL_REF: `${ref} (${commit.slice(0, 8)})` },
    // Every query with its result, and what the script says about the run.
    reporters: ['verbose'],
    silent: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    // In the order of the manual, one request after the other.
    fileParallelism: false,
    sequence: { concurrent: false },
  },
});
