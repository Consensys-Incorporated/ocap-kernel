import { readFile } from 'node:fs/promises';

/**
 * Parse and validate a `--timeout` option value (seconds → milliseconds).
 *
 * @param value - The raw option value from yargs.
 * @returns The timeout in milliseconds, or `undefined` if not provided.
 * @throws If the value is not a positive integer.
 */
export function parseTimeoutMs(value: number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`--timeout must be a positive integer, got: ${value}`);
  }
  return value * 1000;
}

/**
 * Parse and validate an `--interval` option value (seconds → milliseconds).
 *
 * @param value - The raw option value from yargs.
 * @returns The interval in milliseconds.
 * @throws If the value is not a positive number.
 */
export function parseIntervalMs(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`--interval must be a positive number, got: ${value}`);
  }
  return value * 1000;
}

/**
 * Validate an option value that counts something.
 *
 * @param option - The option's name, for the error.
 * @param value - The raw option value from yargs.
 * @returns The count, or `undefined` if not provided.
 * @throws If the value is not a non-negative integer.
 */
export function parseCount(
  option: string,
  value: number | undefined,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(
      `--${option} must be a non-negative integer, got: ${value}`,
    );
  }
  return value;
}

/**
 * A filter from command line options: an option left out is no condition.
 *
 * @param options - The options, each as yargs parsed it.
 * @returns The filter.
 */
export function filterOf<Filter extends object>(
  options: Partial<{ [Key in keyof Filter & string]: unknown }>,
): Filter {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  ) as Filter;
}

/**
 * Check whether an unknown error is a Node.js system error with the given code.
 *
 * @param error - The error to check.
 * @param code - The expected error code (e.g. 'ENOENT', 'EPERM').
 * @returns True if the error matches the code.
 */
export function isErrorWithCode(error: unknown, code: string): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === code
  );
}

/**
 * Read a PID from a file.
 *
 * @param pidPath - The PID file path.
 * @returns The PID, or undefined if the file is missing or invalid.
 */
export async function readPidFile(
  pidPath: string,
): Promise<number | undefined> {
  try {
    const pid = Number(await readFile(pidPath, 'utf-8'));
    return pid > 0 && !Number.isNaN(pid) ? pid : undefined;
  } catch (error: unknown) {
    if (isErrorWithCode(error, 'ENOENT')) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Check whether a process is alive by sending signal 0.
 *
 * @param pid - The process ID to check.
 * @returns True if the process exists.
 */
export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    if (isErrorWithCode(error, 'EPERM')) {
      return true;
    }
    return false;
  }
}

/**
 * Send a signal to a process. Returns true if the signal was sent, false if
 * the process does not exist (ESRCH). Re-throws on permission errors (EPERM)
 * and other failures.
 *
 * @param pid - The process ID.
 * @param signal - The signal to send.
 * @returns True if the signal was delivered, false if the process is gone.
 */
export function sendSignal(pid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error: unknown) {
    if (isErrorWithCode(error, 'ESRCH')) {
      return false;
    }
    throw error;
  }
}

/**
 * Poll until a condition is met or the timeout elapses.
 *
 * @param check - A function that returns true when the condition is met.
 * @param timeoutMs - Maximum time to wait in milliseconds.
 * @returns True if the condition was met, false on timeout.
 */
export async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return await check();
}

/**
 * Wrap a promise with a timeout rejection.
 *
 * @param promise - The promise to wrap with a timeout.
 * @param timeout - How many ms to wait before rejecting.
 * @returns A wrapped promise which rejects after timeout miliseconds.
 */
export async function withTimeout<Return>(
  promise: Promise<Return>,
  timeout: number,
): Promise<Return> {
  return Promise.race([
    promise,
    new Promise((_resolve, reject) =>
      setTimeout(
        () =>
          reject(
            new Error(`promise timed out after ${timeout}ms`, {
              cause: promise,
            }),
          ),
        timeout,
      ),
    ),
  ]) as Promise<Return>;
}
