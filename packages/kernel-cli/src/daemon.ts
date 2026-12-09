/**
 * The daemon's client side, for scripts that start a daemon and drive it over
 * its socket as the `ocap daemon` commands do.
 */
export {
  getSocketPath,
  pingDaemon,
  sendCommand,
} from './commands/daemon-client.ts';
export { ensureDaemon } from './commands/daemon-spawn.ts';
export { getRelayAddrPath } from './commands/relay.ts';
export { getOcapHome } from './ocap-home.ts';
