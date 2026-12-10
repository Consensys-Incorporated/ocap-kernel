const STRIP_ORIGIN_RULE_ID = 1;

/**
 * Remove the `Origin` header from the extension's own requests to this
 * machine, on any port, for the session.
 *
 * A local Ollama refuses requests from origins outside `OLLAMA_ORIGINS`, and
 * a `chrome-extension://` origin is outside its default. The host permission
 * spares these requests the browser's CORS check, but the header still goes.
 *
 * @param declarativeNetRequest - The `chrome.declarativeNetRequest` API.
 */
export async function stripLocalOrigin(
  declarativeNetRequest: Pick<
    typeof chrome.declarativeNetRequest,
    'updateSessionRules'
  >,
): Promise<void> {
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
          requestDomains: ['localhost', '127.0.0.1'],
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
