import { mergeConfig } from '@ocap/repo-tools/vitest-config';
import { fileURLToPath } from 'node:url';
import { defineConfig, defineProject } from 'vitest/config';

import defaultConfig from '../../vitest.config.ts';

export default defineConfig((args) => {
  return mergeConfig(
    args,
    defaultConfig,
    defineProject({
      test: {
        name: 'nodejs:e2e',
        pool: 'forks',
        // Run test files sequentially to prevent port conflicts between
        // relay-dependent test suites (remote-comms, relay-connectivity, quic-transport).
        fileParallelism: false,
        setupFiles: [
          fileURLToPath(
            import.meta.resolve('@consensys/kernel-shims/endoify-node'),
          ),
          fileURLToPath(
            new URL(
              './test/e2e/setup-suppress-datachannel-error.ts',
              import.meta.url,
            ),
          ),
        ],
        include: ['./test/e2e/**/*.test.ts'],
        exclude: ['./src/**/*'],
        hookTimeout: 30_000, // Increase hook timeout for network cleanup
        env: {
          // Prevent SES from calling process.exit on uncaught exceptions.
          // Vitest v4+ intercepts process.exit and throws errors.
          LOCKDOWN_ERROR_TRAPPING: 'none',
        },
      },
    }),
  );
});
