import type { JsonRpcMiddleware } from '@metamask/json-rpc-engine/v2';
import { RpcService } from '@consensys/kernel-rpc-methods';
import { isJsonRpcRequest } from '@metamask/utils';

import { languageModelHandlers } from '../../language-model/rpc.ts';
import type { LanguageModelSettings } from '../../language-model/settings.ts';

/**
 * Serve the UI's requests to configure the kernel's language model service,
 * passing any other request on.
 *
 * @param languageModel - The service's settings.
 * @returns The middleware.
 */
export const makeLanguageModelMiddleware = (
  languageModel: LanguageModelSettings,
): JsonRpcMiddleware => {
  const rpcService: RpcService<typeof languageModelHandlers> = new RpcService(
    languageModelHandlers,
    { languageModel },
  );

  return async ({ request, next }) => {
    const { method, params } = request;
    if (!Object.hasOwn(languageModelHandlers, method)) {
      return next();
    }
    rpcService.assertHasMethod(method);
    const result = await rpcService.execute(method, params);
    return isJsonRpcRequest(request) ? result : undefined;
  };
};
