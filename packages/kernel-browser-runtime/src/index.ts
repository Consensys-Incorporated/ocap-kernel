import { rpcMethodSpecs as kernelRpcMethodSpecs } from '@consensys/ocap-kernel/rpc';

import { languageModelMethodSpecs } from './language-model/rpc.ts';

export { rpcHandlers } from '@consensys/ocap-kernel/rpc';

/** The methods a UI may call: the kernel's, and the browser runtime's own. */
export const rpcMethodSpecs = {
  ...kernelRpcMethodSpecs,
  ...languageModelMethodSpecs,
};

export type KernelControlMethod = keyof typeof rpcMethodSpecs;
export type {
  LanguageModelConfig,
  LanguageModelState,
  PublicLanguageModelConfig,
} from './language-model/settings.ts';
export {
  connectToKernel,
  receiveInternalConnections,
} from './internal-comms/index.ts';
export type {
  KernelRpcReplyStream,
  KernelRpcStream,
} from './internal-comms/index.ts';
export * from './makeIframeVatWorker.ts';
export * from './PlatformServicesClient.ts';
export * from './PlatformServicesServer.ts';
export * from './utils/index.ts';
export {
  makeBackgroundCapTP,
  isCapTPNotification,
  getCapTPMessage,
  makeCapTPNotification,
  type BackgroundCapTP,
  type BackgroundCapTPOptions,
  type CapTPMessage,
} from './background-captp.ts';
