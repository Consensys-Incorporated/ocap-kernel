/**
 * The Open /v1 server the kernel's language model service asks: `LMS_BASE_URL`
 * at build time, or a local Ollama.
 */
export const LMS_BASE_URL =
  process.env.LMS_BASE_URL ?? 'http://localhost:11434';

const STRIP_ORIGIN_RULE_ID = 1;

/**
 * Remove the `Origin` header from the extension's requests to the language
 * model server, for the session.
 *
 * Ollama refuses requests from origins outside `OLLAMA_ORIGINS`, and a
 * `chrome-extension://` origin is outside its default. The host permission
 * spares these requests the browser's CORS check, but the header still goes.
 *
 * @param options - Options.
 * @param options.declarativeNetRequest - The `chrome.declarativeNetRequest` API.
 * @param options.baseUrl - The language model server's base URL.
 */
export async function stripLanguageModelOrigin({
  declarativeNetRequest,
  baseUrl,
}: {
  declarativeNetRequest: Pick<
    typeof chrome.declarativeNetRequest,
    'updateSessionRules'
  >;
  baseUrl: string;
}): Promise<void> {
  await declarativeNetRequest.updateSessionRules({
    removeRuleIds: [STRIP_ORIGIN_RULE_ID],
    addRules: [
      {
        id: STRIP_ORIGIN_RULE_ID,
        priority: 1,
        action: {
          type: 'modifyHeaders' as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders: [
            {
              header: 'origin',
              operation:
                'remove' as chrome.declarativeNetRequest.HeaderOperation,
            },
          ],
        },
        condition: {
          urlFilter: `|${baseUrl.replace(/\/$/u, '')}/`,
          // Requests from no tab: the extension's own, not pages'.
          tabIds: [-1],
          resourceTypes: [
            'xmlhttprequest' as chrome.declarativeNetRequest.ResourceType,
          ],
        },
      },
    ],
  });
}
