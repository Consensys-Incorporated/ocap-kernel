import { makeEventChannel } from './event-channel.ts';
import type { EventChannel } from './event-channel.ts';
import { describeDirectories, makeFileTools } from './file-tools.ts';
import type { SharedDirectory } from './file-tools.ts';
import { makeAgentSession } from './session.ts';
import type { BoundChatStream } from './session.ts';
import type { AgentEvent, FileOperation, Permissions } from './types.ts';

export type Task = {
  /** What happens in the task, in order, until it is closed. */
  events: AsyncIterableIterator<AgentEvent>;
  /**
   * Send a follow-up message, once the model has answered the last one.
   *
   * @param message - The message.
   */
  send: (message: string) => void;
  /**
   * Answer an approval request.
   *
   * @param id - The request's id.
   * @param approved - Whether the operation may go ahead.
   */
  answer: (id: string, approved: boolean) => void;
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
 * Start a task: an agent session, in which the model may use the shared
 * directories as far as `permissions` allow, beginning with `message`.
 *
 * @param options - Options.
 * @param options.chatStream - Asks the model, streaming its answer.
 * @param options.directories - The shared directories.
 * @param options.permissions - What the task may do in each.
 * @param options.message - The user's first message.
 * @returns The task.
 */
export const startTask = ({
  chatStream,
  directories,
  permissions,
  message,
}: {
  chatStream: BoundChatStream;
  directories: SharedDirectory[];
  permissions: Permissions;
  message: string;
}): Task => {
  const channel: EventChannel<AgentEvent> = makeEventChannel();
  const pending = new Map<string, (approved: boolean) => void>();
  let requests = 0;
  let running = false;

  const requestApproval = async (
    op: FileOperation,
    path: string,
  ): Promise<boolean> => {
    if (channel.isClosed()) {
      return false;
    }
    requests += 1;
    const id = `approval-${requests}`;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      channel.push({ type: 'approval-request', id, op, path });
    });
  };

  const session = makeAgentSession({
    chatStream,
    tools: makeFileTools({ directories, permissions, requestApproval }),
    system: makeSystemPrompt(
      describeDirectories({
        directories: directories.map(({ path }) => path),
        permissions,
      }),
    ),
  });

  const runTurn = (text: string): void => {
    running = true;
    session
      .turn(text, channel.push)
      .catch((error: unknown) => {
        channel.push({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      })
      .finally(() => {
        running = false;
        channel.push({ type: 'turn-end' });
      });
  };

  runTurn(message);

  return harden({
    events: channel.reader,
    send: (text: string) => {
      if (channel.isClosed()) {
        throw new Error('The task is closed');
      }
      if (running) {
        throw new Error('The agent is still answering the last message');
      }
      runTurn(text);
    },
    answer: (id: string, approved: boolean) => {
      const resolve = pending.get(id);
      if (resolve === undefined) {
        throw new Error(`No approval request ${id} is waiting`);
      }
      pending.delete(id);
      channel.push({ type: 'approval', id, approved });
      resolve(approved);
    },
    close: () => {
      for (const resolve of pending.values()) {
        resolve(false);
      }
      pending.clear();
      channel.close();
    },
  });
};
