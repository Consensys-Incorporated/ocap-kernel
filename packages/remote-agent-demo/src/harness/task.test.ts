import type {
  ChatMessage,
  ChatResult,
} from '@consensys/kernel-language-model-service';
import { describe, it, expect, vi } from 'vitest';

import type { BoundChat } from './session.ts';
import { startTask } from './task.ts';
import type { AgentEvent, FsExo } from './types.ts';

const reply = (message: Omit<ChatMessage & { role: 'assistant' }, 'role'>) =>
  ({
    id: 'r',
    model: 'm',
    choices: [
      {
        message: { role: 'assistant', ...message },
        index: 0,
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
  }) as ChatResult;

const writeCall = reply({
  content: null,
  tool_calls: [
    {
      id: 'c1',
      type: 'function',
      function: {
        name: 'write_file',
        arguments: JSON.stringify({ path: '/a/out.txt', content: 'hi' }),
      },
    },
  ],
});

const makeChat = (replies: ChatResult[]): BoundChat =>
  vi.fn(async () => {
    const next = replies.shift();
    if (!next) {
      throw new Error('no more replies');
    }
    return next;
  });

const makeFs = (): FsExo => ({
  readFile: vi.fn(),
  writeFile: vi.fn(async () => undefined),
  readdir: vi.fn(),
});

/**
 * @param events - A task's events.
 * @param until - The event type to stop after.
 * @returns The events up to and including the first of type `until`.
 */
const readUntil = async (
  events: AsyncIterator<AgentEvent>,
  until: AgentEvent['type'],
): Promise<AgentEvent[]> => {
  const read: AgentEvent[] = [];
  for (;;) {
    const { done, value } = await events.next();
    if (done) {
      return read;
    }
    read.push(value);
    if (value.type === until) {
      return read;
    }
  }
};

describe('startTask', () => {
  it('runs the first message, then a follow-up', async () => {
    const task = startTask({
      chat: makeChat([reply({ content: 'One.' }), reply({ content: 'Two.' })]),
      directories: [],
      permissions: {},
      message: 'First',
    });

    const first = await readUntil(task.events, 'turn-end');
    task.send('Second');
    const second = await readUntil(task.events, 'turn-end');

    expect({ first, second }).toStrictEqual({
      first: [
        { type: 'user', text: 'First' },
        { type: 'assistant', text: 'One.' },
        { type: 'turn-end' },
      ],
      second: [
        { type: 'user', text: 'Second' },
        { type: 'assistant', text: 'Two.' },
        { type: 'turn-end' },
      ],
    });
  });

  it('refuses a follow-up while the agent is answering', () => {
    const task = startTask({
      chat: makeChat([reply({ content: 'One.' })]),
      directories: [],
      permissions: {},
      message: 'First',
    });

    expect(() => task.send('Too soon')).toThrow(
      'The agent is still answering the last message',
    );
  });

  it('waits for the answer to an approval request', async () => {
    const fs = makeFs();
    const task = startTask({
      chat: makeChat([writeCall, reply({ content: 'Wrote it.' })]),
      directories: [{ path: '/a', fs }],
      permissions: { '/a': { read: 'on', write: 'ask' } },
      message: 'Write hi',
    });

    const asked = await readUntil(task.events, 'approval-request');
    task.answer('approval-1', true);
    const rest = await readUntil(task.events, 'turn-end');

    expect({
      asked: asked.at(-1),
      rest: rest.map(({ type }) => type),
      written: vi.mocked(fs.writeFile).mock.calls,
    }).toStrictEqual({
      asked: {
        type: 'approval-request',
        id: 'approval-1',
        op: 'write',
        path: '/a/out.txt',
      },
      rest: ['approval', 'tool-result', 'assistant', 'turn-end'],
      written: [[['a', 'out.txt'], 'hi', 'utf8']],
    });
  });

  it('refuses an answer to no request', () => {
    const task = startTask({
      chat: makeChat([reply({ content: 'One.' })]),
      directories: [],
      permissions: {},
      message: 'First',
    });

    expect(() => task.answer('approval-9', true)).toThrow(
      'No approval request approval-9 is waiting',
    );
  });

  it('declines waiting requests and ends the events on close', async () => {
    const fs = makeFs();
    const task = startTask({
      chat: makeChat([writeCall, reply({ content: 'Could not.' })]),
      directories: [{ path: '/a', fs }],
      permissions: { '/a': { read: 'on', write: 'ask' } },
      message: 'Write hi',
    });

    await readUntil(task.events, 'approval-request');
    task.close();

    expect({
      next: await task.events.next(),
      written: vi.mocked(fs.writeFile).mock.calls,
    }).toStrictEqual({
      next: { done: true, value: undefined },
      written: [],
    });
    expect(() => task.send('More')).toThrow('The task is closed');
  });

  it('reports a failed turn as an error', async () => {
    const task = startTask({
      chat: makeChat([]),
      directories: [],
      permissions: {},
      message: 'First',
    });

    expect(await readUntil(task.events, 'turn-end')).toStrictEqual([
      { type: 'user', text: 'First' },
      { type: 'error', message: 'no more replies' },
      { type: 'turn-end' },
    ]);
  });
});
