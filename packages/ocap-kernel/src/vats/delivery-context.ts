/** The `Response` methods that read its body. */
const BODY_READS: Set<string | symbol> = new Set([
  'arrayBuffer',
  'blob',
  'bytes',
  'formData',
  'json',
  'text',
]);

/** The reader methods that read from the body. */
const READS: Set<string | symbol> = new Set(['read']);

/** The iterator methods that read from the body. */
const STEPS: Set<string | symbol> = new Set(['next', 'return', 'throw']);

/** The stream methods that read the whole body into a sink. */
const PIPES: Set<string | symbol> = new Set(['pipeTo']);

/**
 * The crank a vat's work is charged to, kept by the supervisor so that a
 * callback the vat schedules during a delivery runs as that delivery's
 * work. The vat sees none of it; the crank number stays in the supervisor's
 * closures.
 *
 * A callback is charged to a crank for its own run and the microtasks that
 * follow it, which end before the next macrotask: the charge is lifted by a
 * timer of the supervisor's own queued as the callback starts.
 */
export class DeliveryContext {
  /** The crank of the delivery in progress, if one is. */
  #delivering: number | undefined;

  /** The crank a callback now running was scheduled in, if one is. */
  #scheduled: number | undefined;

  /** Numbers each callback run, so a lifted charge is only its own. */
  #runs = 0;

  /**
   * Construct a context with nothing charged.
   */
  constructor() {
    harden(this);
  }

  /**
   * Whether a delivery is in progress.
   *
   * @returns True if one is.
   */
  get delivering(): boolean {
    return this.#delivering !== undefined;
  }

  /**
   * The crank the work now running is charged to, if any.
   *
   * @returns The crank, or undefined.
   */
  get crank(): number | undefined {
    return this.#delivering ?? this.#scheduled;
  }

  /**
   * Run a delivery as a crank's work.
   *
   * @param crankNumber - The crank, if the kernel said.
   * @param work - The delivery.
   * @returns What the delivery returns.
   */
  async deliver<Result>(
    crankNumber: number | undefined,
    work: () => Promise<Result>,
  ): Promise<Result> {
    this.#delivering = crankNumber;
    try {
      return await work();
    } finally {
      this.#delivering = undefined;
    }
  }

  /**
   * Charge what runs from now until the next macrotask to a crank, as a
   * callback scheduled in it starts. One scheduled in no crank charges
   * nothing, and ends the charge of a callback before it, whose lift has
   * not yet run.
   *
   * @param crankNumber - The crank, if the callback was scheduled in one.
   */
  resume(crankNumber: number | undefined): void {
    this.#runs += 1;
    const run = this.#runs;
    this.#scheduled = crankNumber;
    if (crankNumber === undefined) {
      return;
    }
    setTimeout(() => {
      if (this.#runs === run) {
        this.#scheduled = undefined;
      }
    }, 0);
  }

  /**
   * A timer whose callbacks are charged to the crank they were scheduled in.
   *
   * @param set - A `setTimeout` or `setInterval`.
   * @returns One that charges its callbacks.
   */
  timer<Set extends (handler: unknown, ...rest: unknown[]) => unknown>(
    set: Set,
  ): Set {
    const charging = (handler: unknown, ...rest: unknown[]): unknown => {
      if (typeof handler !== 'function') {
        return set(handler, ...rest);
      }
      const crankNumber = this.crank;
      return set(
        (...args: unknown[]) => {
          this.resume(crankNumber);
          return handler(...args);
        },
        ...rest,
      );
    };
    return harden(charging) as Set;
  }

  /**
   * A `fetch` whose responses, and their bodies, are charged to the crank
   * the request was made in.
   *
   * @param base - The `fetch`.
   * @returns One that charges what it returns.
   */
  fetch(base: typeof fetch): typeof fetch {
    const charging: typeof fetch = async (...args) => {
      const crankNumber = this.crank;
      let response: Response;
      try {
        response = await base(...args);
      } finally {
        this.resume(crankNumber);
      }
      return this.#chargingResponse(response, crankNumber);
    };
    return harden(charging);
  }

  /**
   * A response whose body reads are charged to a crank: its own reads, those
   * of its clones, and those made through its body's reader. A proxy rather
   * than a mirror, so that it is still a `Response` to anything that checks,
   * with `redirected` and `clone` left on the prototype for the guarded
   * fetch's redirect proxy to override.
   *
   * @param response - The response.
   * @param crankNumber - The crank.
   * @returns The response, charging.
   */
  #chargingResponse(
    response: Response,
    crankNumber: number | undefined,
  ): Response {
    // One body, so that it is the same stream each time it is asked for.
    let body: ReadableStream<Uint8Array> | null | undefined;
    return new Proxy(response, {
      get: (target, property) => {
        if (property === 'clone') {
          return () => this.#chargingResponse(target.clone(), crankNumber);
        }
        if (property === 'body') {
          if (body === undefined) {
            body =
              target.body === null
                ? null
                : this.#chargingStream(target.body, crankNumber);
          }
          return body;
        }
        return this.#bound(target, property, crankNumber, BODY_READS);
      },
    });
  }

  /**
   * A body stream whose reader's reads are charged to a crank.
   *
   * @param stream - The stream.
   * @param crankNumber - The crank.
   * @returns The stream, charging.
   */
  #chargingStream(
    stream: ReadableStream<Uint8Array>,
    crankNumber: number | undefined,
  ): ReadableStream<Uint8Array> {
    return new Proxy(stream, {
      get: (target, property) => {
        if (property === 'getReader') {
          return (...args: unknown[]) =>
            new Proxy(
              (target.getReader as (...rest: unknown[]) => object)(...args),
              {
                get: (reader, name) =>
                  this.#bound(reader, name, crankNumber, READS),
              },
            );
        }
        if (property === Symbol.asyncIterator || property === 'values') {
          return (...args: unknown[]) =>
            new Proxy(
              (target.values as (...rest: unknown[]) => object)(...args),
              {
                get: (iterator, name) =>
                  this.#bound(iterator, name, crankNumber, STEPS),
              },
            );
        }
        if (property === 'tee') {
          return () =>
            target
              .tee()
              .map((branch) => this.#chargingStream(branch, crankNumber));
        }
        if (property === 'pipeThrough') {
          return (...args: unknown[]) =>
            this.#chargingStream(
              (
                target.pipeThrough as (
                  ...rest: unknown[]
                ) => ReadableStream<Uint8Array>
              )(...args),
              crankNumber,
            );
        }
        return this.#bound(target, property, crankNumber, PIPES);
      },
    });
  }

  /**
   * A property of a proxied object, read off the object itself, since a
   * platform object reaches its state through `this`; a method bound to it,
   * and charging the crank if it is one of the reads named.
   *
   * @param target - The object.
   * @param property - The property.
   * @param crankNumber - The crank.
   * @param charged - The methods whose completion is charged, if any.
   * @returns The value.
   */
  #bound(
    target: object,
    property: string | symbol,
    crankNumber: number | undefined,
    charged?: Set<string | symbol>,
  ): unknown {
    const value = Reflect.get(target, property, target) as unknown;
    if (typeof value !== 'function') {
      return value;
    }
    const method = value.bind(target) as (...args: unknown[]) => unknown;
    if (!charged?.has(property)) {
      return method;
    }
    return async (...args: unknown[]) => {
      try {
        return await method(...args);
      } finally {
        this.resume(crankNumber);
      }
    };
  }
}
harden(DeliveryContext);
