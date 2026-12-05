import type { Logger } from '@consensys/logger';
import { rm, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  printRelayStatus,
  startRelayWithBookkeeping,
  stopRelay,
} from './relay.ts';
import { isProcessAlive, readPidFile, sendSignal, waitFor } from '../utils.ts';

vi.mock('@consensys/kernel-utils/libp2p', () => ({
  startRelay: vi.fn(),
}));

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal()),
  mkdir: vi.fn(),
  rm: vi.fn(),
  writeFile: vi.fn(),
}));

vi.mock('../utils.ts', () => ({
  isProcessAlive: vi.fn(),
  readPidFile: vi.fn(),
  sendSignal: vi.fn(),
  waitFor: vi.fn(),
}));

const mockLogger: Logger = {
  info: vi.fn(),
  error: vi.fn(),
} as unknown as Logger;

const makeLibp2pMock = (
  addrs: string[] = ['/ip4/127.0.0.1/tcp/9001/ws/p2p/QmFoo'],
  peerId = 'QmFoo',
) => ({
  stop: vi.fn().mockResolvedValue(undefined),
  getMultiaddrs: () => addrs.map((addr) => ({ toString: () => addr })),
  peerId: { toString: () => peerId },
});

describe('relay', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  describe('startRelayWithBookkeeping', () => {
    it('throws if the relay is already running', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(9999);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);

      await expect(startRelayWithBookkeeping(mockLogger)).rejects.toThrow(
        'Relay is already running (PID: 9999).',
      );
      expect(writeFile).not.toHaveBeenCalled();
    });

    it('writes PID and addr files and starts the relay', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      vi.mocked(startRelay).mockResolvedValueOnce(makeLibp2pMock() as never);

      await startRelayWithBookkeeping(mockLogger);

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.pid'),
        String(process.pid),
      );
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.addr'),
        '/ip4/127.0.0.1/tcp/9001/ws/p2p/QmFoo',
      );
      expect(startRelay).toHaveBeenCalledWith(mockLogger, {});
    });

    it('writes a synthesized multiaddr when publicIp is supplied, ignoring the picker', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      // Surface only an internal address from getMultiaddrs(); the test
      // proves the synthesized publicIp wins anyway.
      vi.mocked(startRelay).mockResolvedValueOnce(
        makeLibp2pMock(
          ['/ip4/10.48.0.5/tcp/9001/ws/p2p/QmRelay'],
          'QmRelay',
        ) as never,
      );

      await startRelayWithBookkeeping(mockLogger, { publicIp: '164.92.86.40' });

      expect(startRelay).toHaveBeenCalledWith(mockLogger, {
        publicIp: '164.92.86.40',
      });
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.addr'),
        '/ip4/164.92.86.40/tcp/9001/ws/p2p/QmRelay',
      );
    });

    it('prefers a non-loopback public multiaddr over loopback', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      vi.mocked(startRelay).mockResolvedValueOnce(
        makeLibp2pMock([
          '/ip4/127.0.0.1/tcp/9001/ws/p2p/QmFoo',
          '/ip4/192.168.1.5/tcp/9001/ws/p2p/QmFoo',
          '/ip4/164.92.86.40/tcp/9001/ws/p2p/QmFoo',
        ]) as never,
      );

      await startRelayWithBookkeeping(mockLogger);

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.addr'),
        '/ip4/164.92.86.40/tcp/9001/ws/p2p/QmFoo',
      );
    });

    it('falls back to a private (RFC 1918) address when no public is available', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      vi.mocked(startRelay).mockResolvedValueOnce(
        makeLibp2pMock([
          '/ip4/127.0.0.1/tcp/9001/ws/p2p/QmFoo',
          '/ip4/192.168.1.5/tcp/9001/ws/p2p/QmFoo',
        ]) as never,
      );

      await startRelayWithBookkeeping(mockLogger);

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.addr'),
        '/ip4/192.168.1.5/tcp/9001/ws/p2p/QmFoo',
      );
    });

    it('falls back to loopback when no other multiaddr is available', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      vi.mocked(startRelay).mockResolvedValueOnce(
        makeLibp2pMock(['/ip4/127.0.0.1/tcp/9001/ws/p2p/QmFoo']) as never,
      );

      await startRelayWithBookkeeping(mockLogger);

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.addr'),
        '/ip4/127.0.0.1/tcp/9001/ws/p2p/QmFoo',
      );
    });

    it('overwrites stale PID file when process is dead', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(9999);
      vi.mocked(isProcessAlive).mockReturnValueOnce(false);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      vi.mocked(startRelay).mockResolvedValueOnce(makeLibp2pMock() as never);

      await startRelayWithBookkeeping(mockLogger);

      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining('relay.pid'),
        String(process.pid),
      );
    });

    it('throws when no WS multiaddr is available, stops libp2p, and removes PID file', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      const libp2pMock = makeLibp2pMock(['/ip4/0.0.0.0/tcp/9002']);
      vi.mocked(startRelay).mockResolvedValueOnce(libp2pMock as never);

      await expect(startRelayWithBookkeeping(mockLogger)).rejects.toThrow(
        'Relay started but no /tcp/9001/ws multiaddr found',
      );
      expect(libp2pMock.stop).toHaveBeenCalled();
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.pid'), {
        force: true,
      });
    });

    it('removes PID file if startRelay throws', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);

      const { startRelay } = await import('@consensys/kernel-utils/libp2p');
      vi.mocked(startRelay).mockRejectedValueOnce(new Error('port in use'));

      await expect(startRelayWithBookkeeping(mockLogger)).rejects.toThrow(
        'port in use',
      );
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.pid'), {
        force: true,
      });
    });
  });

  describe('printRelayStatus', () => {
    it('prints running status when relay is alive', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(1234);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);
      const writeSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      await printRelayStatus();

      expect(writeSpy).toHaveBeenCalledWith('Relay is running (PID: 1234).\n');
      expect(process.exitCode).toBeUndefined();
    });

    it('prints not running and sets exit code 1 when no PID file', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);
      const writeSpy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      await printRelayStatus();

      expect(writeSpy).toHaveBeenCalledWith('Relay is not running.\n');
      expect(process.exitCode).toBe(1);
      expect(rm).not.toHaveBeenCalled();
    });

    it('cleans up stale PID and addr files when process is dead', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(9999);
      vi.mocked(isProcessAlive).mockReturnValueOnce(false);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      await printRelayStatus();

      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.pid'), {
        force: true,
      });
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.addr'), {
        force: true,
      });
      expect(process.exitCode).toBe(1);
    });
  });

  describe('stopRelay', () => {
    it('returns true when no PID file exists', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(undefined);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      expect(await stopRelay()).toBe(true);
    });

    it('cleans up stale PID and addr files and returns true when process is dead', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(9999);
      vi.mocked(isProcessAlive).mockReturnValueOnce(false);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      expect(await stopRelay()).toBe(true);
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.pid'), {
        force: true,
      });
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.addr'), {
        force: true,
      });
    });

    it('sends SIGTERM and removes PID and addr files when process stops', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(1234);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);
      vi.mocked(sendSignal).mockReturnValueOnce(true);
      vi.mocked(waitFor).mockResolvedValueOnce(true);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      expect(await stopRelay()).toBe(true);
      expect(sendSignal).toHaveBeenCalledWith(1234, 'SIGTERM');
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.pid'), {
        force: true,
      });
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.addr'), {
        force: true,
      });
    });

    it('returns true immediately when SIGTERM finds process already gone', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(1234);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);
      vi.mocked(sendSignal).mockReturnValueOnce(false);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      expect(await stopRelay()).toBe(true);
      expect(rm).toHaveBeenCalledWith(expect.stringContaining('relay.pid'), {
        force: true,
      });
    });

    it('returns false when SIGTERM times out and force is not set', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(1234);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);
      vi.mocked(sendSignal).mockReturnValueOnce(true);
      vi.mocked(waitFor).mockResolvedValueOnce(false);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      expect(await stopRelay()).toBe(false);
    });

    it('propagates EPERM from sendSignal', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(1234);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);
      vi.mocked(sendSignal).mockImplementationOnce(() => {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      });
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      await expect(stopRelay()).rejects.toThrow('EPERM');
    });

    it('escalates to SIGKILL with force option', async () => {
      vi.mocked(readPidFile).mockResolvedValueOnce(1234);
      vi.mocked(isProcessAlive).mockReturnValueOnce(true);
      vi.mocked(sendSignal).mockReturnValueOnce(true).mockReturnValueOnce(true);
      vi.mocked(waitFor)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);
      vi.spyOn(process.stderr, 'write').mockReturnValue(true);

      expect(await stopRelay({ force: true })).toBe(true);
      expect(sendSignal).toHaveBeenCalledWith(1234, 'SIGTERM');
      expect(sendSignal).toHaveBeenCalledWith(1234, 'SIGKILL');
    });
  });
});
