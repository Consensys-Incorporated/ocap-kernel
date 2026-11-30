import { E } from '@endo/eventual-send';
import { makeDefaultExo } from '@metamask/kernel-utils/exo';

type Session = { read: () => string; close: () => void };
type Sessions = { open: () => Session };

/**
 * Build function for a vat that reads sessions from a per-subcluster service.
 *
 * @returns The root object for the new vat.
 */
// oxlint-disable-next-line typescript/explicit-function-return-type
export function buildRootObject() {
  let sessions: Sessions;
  let kept: Session | undefined;

  return makeDefaultExo('root', {
    async bootstrap(_vats: unknown, services: { sessions: Sessions }) {
      sessions = services.sessions;
    },
    async readSession(): Promise<string> {
      const session = await E(sessions).open();
      const text = await E(session).read();
      await E(session).close();
      return text;
    },
    async keepSession(): Promise<string> {
      kept = await E(sessions).open();
      return E(kept).read();
    },
  });
}
