/**
 * The language model servers the local tests can run against.
 * Select one with: LMS_PROVIDER=llama-cpp yarn test:e2e:local
 * Override its model with: LMS_MODEL=flint:latest yarn test:e2e:local
 */
const LMS_PROVIDERS = {
  ollama: { baseUrl: 'http://localhost:11434', model: 'llama3.1:latest' },
  'llama-cpp': { baseUrl: 'http://localhost:8080', model: 'glm-4.7-flash' },
} as const;

type LmsProvider = keyof typeof LMS_PROVIDERS;

// oxlint-disable-next-line node/no-process-env
const rawProvider = process.env.LMS_PROVIDER ?? 'ollama';
export const LMS_PROVIDER: LmsProvider =
  rawProvider in LMS_PROVIDERS ? (rawProvider as LmsProvider) : 'ollama';

export const LMS_BASE_URL = LMS_PROVIDERS[LMS_PROVIDER].baseUrl;
export const LMS_CHAT_MODEL: string =
  // oxlint-disable-next-line node/no-process-env
  process.env.LMS_MODEL ?? LMS_PROVIDERS[LMS_PROVIDER].model;

/**
 * Logger tags to leave out of the console, from LOGGER_IGNORE, a
 * comma-separated list. `all` silences the console.
 */
export const IGNORE_TAGS =
  // oxlint-disable-next-line node/no-process-env
  process.env.LOGGER_IGNORE?.split(',').map((tag) => tag.trim()) ?? [];
