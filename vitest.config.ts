import { defineConfig } from 'vitest/config';

// The unit tests of this repository only: not those of a checkout or worktree inside it.
// `pnpm parity` has a configuration of its own (scripts/parity.config.ts).
export default defineConfig({ test: { include: ['test/**/*.test.ts'] } });
