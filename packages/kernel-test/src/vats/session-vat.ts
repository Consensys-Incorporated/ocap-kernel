import { E } from '@endo/eventual-send';
import { makeDefaultExo } from '@consensys/kernel-utils/exo';
import type { Baggage } from '@consensys/ocap-kernel';

type Session = { read: () => string; close: () => void };
type Sessions = { open: () => Session };

/**
 * Build function for a vat that reads sessions from a per-subcluster service.
 *
 * @param _vatPowers - Special powers granted to this vat.
 * @param _parameters - Initialization parameters from the vat's config object.
 * @param baggage - Root of vat's persistent state, which keeps the service
 * across a restart, when `bootstrap` is not called again.
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject(
  _vatPowers: unknown,
  _parameters: unknown,
  baggage: Baggage,
) {
  const sessions = (): Sessions => baggage.get('sessions') as Sessions;
  let kept: Session | undefined;

  return makeDefaultExo('root', {
    async bootstrap(_vats: unknown, services: { sessions: Sessions }) {
      baggage.init('sessions', services.sessions);
    },
    async readSession(): Promise<string> {
      const session = await E(sessions()).open();
      const text = await E(session).read();
      await E(session).close();
      return text;
    },
    async keepSession(): Promise<string> {
      kept = await E(sessions()).open();
      return E(kept).read();
    },
  });
}
