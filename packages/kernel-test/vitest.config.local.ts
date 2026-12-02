import { mergeConfig } from '@ocap/repo-tools/vitest-config';
import { fileURLToPath } from 'node:url';
import { defineConfig, defineProject } from 'vitest/config';

import defaultConfig from '../../vitest.config.ts';

// Tests against a locally hosted language model, run with `test:e2e:local`
// rather than in the default suite. See test/local/SETUP.md.
export default defineConfig((args) => {
  const config = mergeConfig(
    args,
    defaultConfig,
    defineProject({
      test: {
        name: 'kernel-test:local',
        globalSetup: ['./test/local/global-setup.ts'],
        setupFiles: [
          fileURLToPath(
            import.meta.resolve('@metamask/kernel-shims/endoify-node'),
          ),
        ],
        include: ['./test/local/**/*.local.test.ts'],
        testTimeout: 60_000,
        hookTimeout: 10_000,
      },
    }),
  );
  if (args.mode !== 'development') {
    config.test.coverage.enabled = false;
  }
  return config;
});
