import { describeDirectories, makeFileTools } from './file-tools.ts';
import type { SharedDirectory } from './file-tools.ts';
import { makeAgentSession } from './session.ts';
import type { BoundChatStream } from './session.ts';
import type {
  AgentEvent,
  Permissions,
  RequestApproval,
  TaskRecord,
  TaskStatus,
  TaskSummary,
} from './types.ts';

export type Task = {
  /** @returns The task, as the extension lists it. */
  summary: () => TaskSummary;
  /**
   * Watch the task: what has happened in it from `from` on, then what happens
   * as it does, in batches, until it is closed or the watch is returned.
   *
   * @param from - The first event to read.
   * @returns The reader.
   */
  watch: (from: number) => AsyncIterableIterator<AgentEvent[]>;
  /**
   * Send a message: feedback on the last turn, or a follow-up. The task must
   * not be running.
   *
   * @param message - The message.
   */
  send: (message: string) => void;
  /**
   * Answer an approval request, one waiting now or one an interruption left
   * unanswered. Answering the latter carries the task on from there.
   *
   * @param id - The request's id.
   * @param approved - Whether the operation may go ahead.
   */
  answer: (id: string, approved: boolean) => void;
  /**
   * Carry an interrupted task on from where it stopped, asking again for any
   * approval it was waiting on.
   */
  resume: () => void;
  /** End the task, declining any request still waiting for an answer. */
  close: () => void;
};

/**
 * @param permissions - The task's permissions.
 * @returns The system prompt.
 */
const makeSystemPrompt = (permissions: string): string =>
  [
    'You are an agent with access to some directories on a server, through tools.',
    'You may use only these directories, each with what you may do in it:',
    permissions,
    '"on" means you may; "ask" means the user is asked each time and may decline; "off" means you may not.',
    'Use absolute paths. Work step by step, and say briefly what you did when you are done.',
  ].join('\n');

/**
 * Join the streamed pieces of the model's thinking and reply, so a task's log
 * keeps one event for each.
 *
 * @param log - The events.
 * @returns The events, with consecutive pieces joined.
 */
export const compactLog = (log: AgentEvent[]): AgentEvent[] => {
  const compacted: AgentEvent[] = [];
  for (const event of log) {
    const last = compacted.at(-1);
    if (
      (event.type === 'thinking' || event.type === 'reply') &&
      last?.type === event.type
    ) {
      compacted[compacted.length - 1] = {
        type: event.type,
        text: last.text + event.text,
      };
    } else {
      compacted.push(event);
    }
  }
  return compacted;
};

/**
 * Make the record of a new task.
 *
 * @param options - Options.
 * @param options.id - The task's id.
 * @param options.message - The user's first message.
 * @param options.permissions - What the task may do in each directory.
 * @param options.directories - The shared directories' paths.
 * @returns The record.
 */
export const makeTaskRecord = ({
  id,
  message,
  permissions,
  directories,
}: {
  id: number;
  message: string;
  permissions: Permissions;
  directories: string[];
}): TaskRecord => ({
  id,
  title: message,
  permissions,
  history: [
    {
      role: 'system',
      content: makeSystemPrompt(
        describeDirectories({ directories, permissions }),
      ),
    },
  ],
  log: [],
  status: 'idle',
  pendingApproval: null,
  approvals: 0,
});

/**
 * Make a task from its record. A task recorded as running, or as waiting on
 * an approval, was cut off by a restart, and is `interrupted`.
 *
 * @param options - Options.
 * @param options.record - The task's record.
 * @param options.save - Keeps the record. Called at each change of the
 * conversation or status, and for each event other than a streamed piece.
 * @param options.chatStream - Asks the model, streaming its answer.
 * @param options.directories - The shared directories.
 * @returns The task.
 */
export const makeTask = ({
  record,
  save,
  chatStream,
  directories,
}: {
  record: TaskRecord;
  save: (record: TaskRecord) => void;
  chatStream: BoundChatStream;
  directories: SharedDirectory[];
}): Task => {
  const history = [...record.history];
  const log = [...record.log];
  let status: TaskStatus =
    record.status === 'running' || record.status === 'awaiting-approval'
      ? 'interrupted'
      : record.status;
  let { pendingApproval, approvals } = record;
  // The answer an approval asked for now is waiting on.
  let waiting: { id: string; resolve: (approved: boolean) => void } | undefined;
  // Answers given to an approval an interruption left, by tool call.
  const decided = new Map<string, boolean>();
  const wakers = new Set<() => void>();

  const persist = (): void => {
    save(
      harden({
        id: record.id,
        title: record.title,
        permissions: record.permissions,
        history: [...history],
        log: compactLog(log),
        status,
        pendingApproval,
        approvals,
      }),
    );
  };

  const wake = (): void => {
    for (const waker of wakers) {
      waker();
    }
    wakers.clear();
  };

  const emit = (event: AgentEvent): void => {
    log.push(event);
    wake();
    if (event.type !== 'thinking' && event.type !== 'reply') {
      persist();
    }
  };

  const requestApproval: RequestApproval = async ({ op, path, toolCallId }) => {
    const already = decided.get(toolCallId);
    if (already !== undefined) {
      decided.delete(toolCallId);
      return already;
    }
    if (status === 'closed') {
      return false;
    }
    approvals += 1;
    const id = `approval-${approvals}`;
    pendingApproval = { id, op, path, toolCallId };
    status = 'awaiting-approval';
    emit({ type: 'approval-request', id, op, path });
    return new Promise((resolve) => {
      waiting = { id, resolve };
    });
  };

  const session = makeAgentSession({
    chatStream,
    tools: makeFileTools({
      directories,
      permissions: record.permissions,
      requestApproval,
    }),
    history,
    onChange: persist,
  });

  const begin = (work: () => Promise<void>): void => {
    status = 'running';
    persist();
    work()
      .catch((error: unknown) => {
        emit({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        if (status !== 'closed') {
          status = 'idle';
          pendingApproval = null;
          emit({ type: 'turn-end' });
        }
      });
  };

  const assertNotBusy = (): void => {
    if (status === 'closed') {
      throw new Error('The task is closed');
    }
    if (status === 'running' || status === 'awaiting-approval') {
      throw new Error('The agent is still working');
    }
  };

  if (status !== record.status) {
    persist();
  }

  return harden({
    summary: (): TaskSummary =>
      harden({
        id: record.id,
        title: record.title,
        status,
        pendingApproval: pendingApproval && {
          id: pendingApproval.id,
          op: pendingApproval.op,
          path: pendingApproval.path,
        },
      }),

    watch: (from: number): AsyncIterableIterator<AgentEvent[]> => {
      let index = from;
      let stopped = false;
      const done = (): IteratorResult<AgentEvent[], undefined> =>
        harden({ done: true, value: undefined });
      const watcher: AsyncIterableIterator<AgentEvent[]> = {
        async next(): Promise<IteratorResult<AgentEvent[], undefined>> {
          for (;;) {
            if (stopped) {
              return done();
            }
            if (index < log.length) {
              const batch = log.slice(index);
              index = log.length;
              return harden({ done: false, value: harden(batch) });
            }
            if (status === 'closed') {
              return done();
            }
            await new Promise<void>((resolve) => {
              wakers.add(resolve);
            });
          }
        },
        async return(): Promise<IteratorResult<AgentEvent[], undefined>> {
          // Ends a `next` waiting now, too: a generator would queue this
          // behind it.
          stopped = true;
          wake();
          return done();
        },
        [Symbol.asyncIterator]() {
          return watcher;
        },
      };
      return harden(watcher);
    },

    send: (message: string): void => {
      assertNotBusy();
      // An approval an interruption left goes unanswered: the message
      // replaces it, and the call it was for is not run.
      pendingApproval = null;
      begin(async () => {
        session.addUserMessage(message);
        emit({ type: 'user', text: message });
        await session.run(emit);
      });
    },

    answer: (id: string, approved: boolean): void => {
      if (waiting?.id === id) {
        const { resolve } = waiting;
        waiting = undefined;
        pendingApproval = null;
        status = 'running';
        emit({ type: 'approval', id, approved });
        resolve(approved);
        return;
      }
      if (status === 'interrupted' && pendingApproval?.id === id) {
        decided.set(pendingApproval.toolCallId, approved);
        pendingApproval = null;
        emit({ type: 'approval', id, approved });
        begin(async () => session.run(emit));
        return;
      }
      throw new Error(`No approval request ${id} is waiting`);
    },

    resume: (): void => {
      if (status !== 'interrupted') {
        throw new Error('Only an interrupted task can be resumed');
      }
      pendingApproval = null;
      begin(async () => session.run(emit));
    },

    close: (): void => {
      const left = waiting;
      waiting = undefined;
      pendingApproval = null;
      status = 'closed';
      persist();
      wake();
      left?.resolve(false);
    },
  });
};
