import { E } from '@endo/eventual-send';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';

type EphemeralCounter = { increment: () => number };

type Provider = { getEphemeral: () => EphemeralCounter };

/**
 * A consumer vat that obtains an ephemeral exo reference from the provider
 * during bootstrap and calls it on demand.
 *
 * @returns The root object.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject() {
  let ephemeralRef: EphemeralCounter;

  return makeDefaultExo('root', {
    async bootstrap(vats: { provider: Provider }) {
      ephemeralRef = await E(vats.provider).getEphemeral();
    },

    async useEphemeral() {
      return E(ephemeralRef).increment();
    },
  });
}
