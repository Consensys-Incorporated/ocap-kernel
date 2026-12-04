import { E } from '@endo/eventual-send';
import type { MethodSchema } from '@consensys/kernel-utils';
import { GET_DESCRIPTION } from '@consensys/kernel-utils/discoverable';
import { methodsToRemotableSpec } from '@ocap/service-discovery-types';
import type { RemotableSpec } from '@ocap/service-discovery-types';

/**
 * Build a `RemotableSpec` describing `service`'s API by invoking the
 * discoverable-exo sigil `__getDescription__` and mapping the result into
 * the wire-format spec.
 *
 * @param service - The discoverable service exo.
 * @param description - Natural-language description to attach to the
 * resulting RemotableSpec.
 * @returns A RemotableSpec describing the service's methods.
 */
export async function getRemotableSpec(
  service: unknown,
  description: string,
): Promise<RemotableSpec> {
  const presence = E(service) as unknown as {
    [GET_DESCRIPTION]: () => Promise<Record<string, MethodSchema>>;
  };
  const methods = await presence[GET_DESCRIPTION]();
  return methodsToRemotableSpec({ methods, description });
}
