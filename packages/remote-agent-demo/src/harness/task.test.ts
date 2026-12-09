import { describe, it, expect, vi } from 'vitest';

import { NOT_RUN } from './session.ts';
import { compactLog, makeTask, makeTaskRecord } from './task.ts';
import type { Task } from './task.ts';
import type { AgentEvent, FsExo, TaskRecord } from './types.ts';
import { makeStreamingChat } from '../../test/streaming-chat.ts';
import type { StreamedReply } from '../../test/streaming-chat.ts';

const writeCall: StreamedReply = {
  toolCalls: [
    {
      id: 'c1',
      name: 'write_file',
      args: { path: '/a/out.txt', content: 'hi' },
    },
  ],
};

const makeFs = (): FsExo => ({
  readFile: vi.fn(),
  writeFile: vi.fn(async () => undefined),
  readdir: vi.fn(),
});

/**
 * Open a task on `replies`, from `record` or a new one, keeping each record
 * it saves.
 *
 * @param options - Options.
 * @param options.replies - What the model streams, in order.
 * @param options.record - A record kept from before, if any.
 * @param options.write - The write mode on `/a`.
 * @returns The task, its fs, and the records it saved.
 */
const open = ({
  replies,
  record,
  write = 'ask',
}: {
  replies: StreamedReply[];
  record?: TaskRecord;
  write?: 'on' | 'ask' | 'off';
}) => {
  const fs = makeFs();
  const saved: TaskRecord[] = [];
  const task = makeTask({
    record:
      record ??
      makeTaskRecord({
        id: 1,
        message: 'Write hi',
        permissions: { '/a': { read: 'on', write } },
        directories: ['/a'],
      }),
    save: (next) => saved.push(next),
    chatStream: makeStreamingChat(replies).chatStream,
    directories: [{ path: '/a', fs }],
  });
  return { task, fs, saved, last: () => saved.at(-1) as TaskRecord };
};

/**
 * @param task - A task.
 * @param until - The event type to stop after.
 * @param from - The first event to read.
 * @returns Its events from `from`, up to and including the first of type
 * `until`.
 */
const readUntil = async (
  task: Task,
  until: AgentEvent['type'],
  from = 0,
): Promise<AgentEvent[]> => {
  const watcher = task.watch(from);
  const read: AgentEvent[] = [];
  for (;;) {
    const { done, value } = await watcher.next();
    if (done) {
      return read;
    }
    for (const event of value) {
      read.push(event);
      if (event.type === until) {
        await watcher.return?.();
        return read;
      }
    }
  }
};

const types = (events: AgentEvent[]): string[] =>
  events.map(({ type }) => type);

describe('compactLog', () => {
  it('joins consecutive pieces of thinking and of reply', () => {
    expect(
      compactLog([
        { type: 'thinking', text: 'a' },
        { type: 'thinking', text: 'b' },
        { type: 'step-end' },
        { type: 'reply', text: 'c' },
        { type: 'reply', text: 'd' },
      ]),
    ).toStrictEqual([
      { type: 'thinking', text: 'ab' },
      { type: 'step-end' },
      { type: 'reply', text: 'cd' },
    ]);
  });
});

describe('makeTask', () => {
  it('runs a message, and keeps the conversation, the log and its status', async () => {
    const { task, last } = open({ replies: [{ content: ['Hel', 'lo.'] }] });

    task.send('Hi');
    const events = await readUntil(task, 'turn-end');

    expect({
      events,
      summary: task.summary(),
      saved: {
        status: last().status,
        log: last().log,
        history: last().history.slice(1),
      },
    }).toStrictEqual({
      events: [
        { type: 'user', text: 'Hi' },
        { type: 'reply', text: 'Hel' },
        { type: 'reply', text: 'lo.' },
        { type: 'step-end' },
        { type: 'turn-end' },
      ],
      summary: {
        id: 1,
        title: 'Write hi',
        status: 'idle',
        pendingApproval: null,
      },
      saved: {
        status: 'idle',
        log: [
          { type: 'user', text: 'Hi' },
          { type: 'reply', text: 'Hello.' },
          { type: 'step-end' },
          { type: 'turn-end' },
        ],
        history: [
          { role: 'user', content: 'Hi' },
          { role: 'assistant', content: 'Hello.' },
        ],
      },
    });
  });

  it('takes a follow-up, but not while the agent works', async () => {
    const { task } = open({
      replies: [{ content: ['One.'] }, { content: ['Two.'] }],
    });

    task.send('First');
    expect(() => task.send('Too soon')).toThrow('The agent is still working');
    await readUntil(task, 'turn-end');
    task.send('Second');
    const all = await readUntil(task, 'turn-end', 4);

    expect(all).toStrictEqual([
      { type: 'user', text: 'Second' },
      { type: 'reply', text: 'Two.' },
      { type: 'step-end' },
      { type: 'turn-end' },
    ]);
  });

  it('waits for the answer to an approval request', async () => {
    const { task, fs, last } = open({
      replies: [writeCall, { content: ['Wrote it.'] }],
    });

    task.send('Write hi');
    await readUntil(task, 'approval-request');
    const waiting = { summary: task.summary(), saved: last().status };
    task.answer('approval-1', true);
    const all = await readUntil(task, 'turn-end');

    expect({
      waiting,
      after: types(all).slice(3),
      written: vi.mocked(fs.writeFile).mock.calls,
    }).toStrictEqual({
      waiting: {
        summary: {
          id: 1,
          title: 'Write hi',
          status: 'awaiting-approval',
          pendingApproval: {
            id: 'approval-1',
            op: 'write',
            path: '/a/out.txt',
          },
        },
        saved: 'awaiting-approval',
      },
      after: [
        'approval-request',
        'approval',
        'tool-result',
        'reply',
        'step-end',
        'turn-end',
      ],
      written: [[['a', 'out.txt'], 'hi', 'utf8']],
    });
  });

  it('ends a watch that is returned while it waits', async () => {
    const { task } = open({ replies: [] });
    const watcher = task.watch(0);

    const waiting = watcher.next();
    await watcher.return?.();

    expect(await waiting).toStrictEqual({ done: true, value: undefined });
  });

  describe('after a restart', () => {
    /**
     * @returns The record a task waiting on an approval kept, as a restart
     * would find it.
     */
    const waitingRecord = async (): Promise<TaskRecord> => {
      const { task, last } = open({ replies: [writeCall] });
      task.send('Write hi');
      await readUntil(task, 'approval-request');
      return last();
    };

    it('is interrupted, and still shows the approval it waits on', async () => {
      const { task, last } = open({
        replies: [],
        record: await waitingRecord(),
      });

      expect({ summary: task.summary(), saved: last().status }).toStrictEqual({
        summary: {
          id: 1,
          title: 'Write hi',
          status: 'interrupted',
          pendingApproval: {
            id: 'approval-1',
            op: 'write',
            path: '/a/out.txt',
          },
        },
        saved: 'interrupted',
      });
    });

    it('runs the call the approval was for, once approved, and carries on', async () => {
      const { task, fs } = open({
        replies: [{ content: ['Done.'] }],
        record: await waitingRecord(),
      });

      task.answer('approval-1', true);
      const all = await readUntil(task, 'turn-end');

      expect({
        resumed: types(all).slice(-6),
        written: vi.mocked(fs.writeFile).mock.calls,
      }).toStrictEqual({
        resumed: [
          'approval',
          'tool-call',
          'tool-result',
          'reply',
          'step-end',
          'turn-end',
        ],
        written: [[['a', 'out.txt'], 'hi', 'utf8']],
      });
    });

    it('tells the model a declined call was declined, and carries on', async () => {
      const { task, fs, last } = open({
        replies: [{ content: ['Understood.'] }],
        record: await waitingRecord(),
      });

      task.answer('approval-1', false);
      await readUntil(task, 'turn-end');

      expect({
        toModel: last().history.at(-2),
        written: vi.mocked(fs.writeFile).mock.calls,
      }).toStrictEqual({
        toModel: {
          role: 'tool',
          tool_call_id: 'c1',
          content: 'Error: The user declined to let you write /a/out.txt',
        },
        written: [],
      });
    });

    it('asks again for the approval when resumed', async () => {
      const { task } = open({
        replies: [{ content: ['Done.'] }],
        record: await waitingRecord(),
      });

      task.resume();
      const all = await readUntil(task, 'approval-request', 4);

      expect(all.at(-1)).toStrictEqual({
        type: 'approval-request',
        id: 'approval-2',
        op: 'write',
        path: '/a/out.txt',
      });
    });

    it('takes feedback instead, leaving the call unrun', async () => {
      const { task, fs, last } = open({
        replies: [{ content: ['Changed course.'] }],
        record: await waitingRecord(),
      });

      task.send('Write it to /a/other.txt instead');
      await readUntil(task, 'turn-end');

      expect({
        history: last().history.slice(-3),
        written: vi.mocked(fs.writeFile).mock.calls,
      }).toStrictEqual({
        history: [
          { role: 'tool', tool_call_id: 'c1', content: NOT_RUN },
          { role: 'user', content: 'Write it to /a/other.txt instead' },
          { role: 'assistant', content: 'Changed course.' },
        ],
        written: [],
      });
    });

    it('refuses an answer to no request', async () => {
      const { task } = open({ replies: [], record: await waitingRecord() });

      expect(() => task.answer('approval-9', true)).toThrow(
        'No approval request approval-9 is waiting',
      );
    });

    it('refuses to resume a task that was not interrupted', () => {
      const { task } = open({ replies: [] });

      expect(() => task.resume()).toThrow(
        'Only an interrupted task can be resumed',
      );
    });
  });

  it('declines a waiting request, ends its watches and keeps it closed on close', async () => {
    const { task, fs, last } = open({
      replies: [writeCall, { content: ['Could not.'] }],
    });

    task.send('Write hi');
    await readUntil(task, 'approval-request');
    const watcher = task.watch(0);
    await watcher.next();
    task.close();

    expect({
      watch: await watcher.next(),
      saved: last().status,
      written: vi.mocked(fs.writeFile).mock.calls,
    }).toStrictEqual({
      watch: { done: true, value: undefined },
      saved: 'closed',
      written: [],
    });
    expect(() => task.send('More')).toThrow('The task is closed');
  });

  it('reports a failed turn as an error', async () => {
    const { task } = open({ replies: [] });

    task.send('Hi');

    expect(await readUntil(task, 'turn-end')).toStrictEqual([
      { type: 'user', text: 'Hi' },
      { type: 'error', message: 'no more replies' },
      { type: 'turn-end' },
    ]);
  });
});
