import '@consensys/kernel-shims/endoify';
import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

import { sendCommand } from './daemon-client.ts';

vi.mock('node:net', () => ({ createConnection: vi.fn() }));

/** A socket as `createConnection` hands one over, with what was written. */
type FakeSocket = EventEmitter & {
  written: string[];
  destroyed: boolean;
  write: (data: string, callback: (error?: Error) => void) => boolean;
  destroy: () => void;
};

/**
 * A connected socket that records writes and closes when destroyed.
 *
 * @returns The socket.
 */
const makeSocket = (): FakeSocket => {
  const socket = new EventEmitter() as FakeSocket;
  socket.written = [];
  socket.destroyed = false;
  socket.write = (data, callback) => {
    if (socket.destroyed) {
      callback(new Error('write after destroy'));
      return false;
    }
    socket.written.push(data);
    callback();
    return true;
  };
  socket.destroy = () => {
    if (!socket.destroyed) {
      socket.destroyed = true;
      socket.emit('close');
    }
  };
  return socket;
};

describe('sendCommand', () => {
  it('writes the request as a line and reads the response line', async () => {
    const socket = makeSocket();
    vi.mocked(createConnection).mockImplementation(((
      _path: string,
      connected: () => void,
    ) => {
      queueMicrotask(connected);
      return socket;
    }) as never);
    const sending = sendCommand({ socketPath: '/tmp/x.sock', method: 'ping' });
    await vi.waitFor(() => expect(socket.written).toHaveLength(1));
    const { id } = JSON.parse(socket.written[0] as string);
    socket.emit(
      'data',
      Buffer.from(
        `${JSON.stringify({ jsonrpc: '2.0', id, result: 'pong' })}\n`,
      ),
    );
    expect(await sending).toStrictEqual({ jsonrpc: '2.0', id, result: 'pong' });
    expect(socket.destroyed).toBe(true);
  });

  it('gives up a read in progress when told to, without an error going unheard', async () => {
    const socket = makeSocket();
    vi.mocked(createConnection).mockImplementation(((
      _path: string,
      connected: () => void,
    ) => {
      queueMicrotask(connected);
      return socket;
    }) as never);
    const controller = new AbortController();
    const sending = sendCommand({
      socketPath: '/tmp/x.sock',
      method: 'ping',
      signal: controller.signal,
    });
    await vi.waitFor(() => expect(socket.written).toHaveLength(1));
    controller.abort();
    await expect(sending).rejects.toThrow(
      'Socket closed before response received',
    );
    expect(socket.destroyed).toBe(true);
  });

  it('gives up a connection made after it was told to, without writing', async () => {
    const socket = makeSocket();
    const controller = new AbortController();
    vi.mocked(createConnection).mockImplementation(((
      _path: string,
      connected: () => void,
    ) => {
      // Told to give up while connecting: too late for a listener to hear.
      controller.abort(new Error('no need'));
      queueMicrotask(connected);
      return socket;
    }) as never);
    await expect(
      sendCommand({
        socketPath: '/tmp/x.sock',
        method: 'ping',
        signal: controller.signal,
      }),
    ).rejects.toThrow('no need');
    expect({
      destroyed: socket.destroyed,
      written: socket.written,
    }).toStrictEqual({
      destroyed: true,
      written: [],
    });
  });

  it('gives up between the write and the read, rather than waiting for nothing', async () => {
    const socket = makeSocket();
    const controller = new AbortController();
    const { write } = socket;
    socket.write = (data, callback) => {
      const written = write(data, callback);
      // Told to give up as the write lands, with no read yet to fail.
      controller.abort(new Error('no need'));
      return written;
    };
    vi.mocked(createConnection).mockImplementation(((
      _path: string,
      connected: () => void,
    ) => {
      queueMicrotask(connected);
      return socket;
    }) as never);
    await expect(
      sendCommand({
        socketPath: '/tmp/x.sock',
        method: 'ping',
        signal: controller.signal,
      }),
    ).rejects.toThrow('no need');
    expect(socket.destroyed).toBe(true);
  });

  it('does not connect when already told to give up', async () => {
    const controller = new AbortController();
    controller.abort(new Error('no need'));
    await expect(
      sendCommand({
        socketPath: '/tmp/x.sock',
        method: 'ping',
        signal: controller.signal,
      }),
    ).rejects.toThrow('no need');
    expect(createConnection).not.toHaveBeenCalled();
  });
});
