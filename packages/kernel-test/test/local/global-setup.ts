import { LMS_BASE_URL, LMS_CHAT_MODEL, LMS_PROVIDER } from './constants.ts';

/**
 * Fail the run unless the language model server is up and has the model,
 * rather than let every test time out.
 */
export default async function setup(): Promise<void> {
  const url = `${LMS_BASE_URL}/v1/models`;
  const hint = 'See packages/kernel-test/test/local/SETUP.md.';
  let response: Response;
  try {
    response = await fetch(url);
  } catch (error) {
    throw new Error(`No ${LMS_PROVIDER} server answers at ${url}. ${hint}`, {
      cause: error,
    });
  }
  if (!response.ok) {
    throw new Error(
      `${url} answered ${response.status} ${response.statusText}. ${hint}`,
    );
  }
  const { data = [] } = (await response.json()) as {
    data?: { id: string }[];
  };
  const models = data.map(({ id }) => id);
  if (!models.includes(LMS_CHAT_MODEL)) {
    throw new Error(
      `${LMS_PROVIDER} does not have ${LMS_CHAT_MODEL}, only: ${models.join(', ') || 'none'}. ${hint}`,
    );
  }
}
