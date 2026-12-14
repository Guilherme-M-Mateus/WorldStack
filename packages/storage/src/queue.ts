/** Runs async tasks strictly in order (SQLite writes must not interleave). Errors are kept until the next flush. */
export class Queue {
  #tail: Promise<void> = Promise.resolve();
  #errors: unknown[] = [];

  constructor(private readonly onError: (e: unknown) => void = () => {}) {}

  push(task: () => Promise<void>): void {
    this.#tail = this.#tail.then(task).catch((e: unknown) => {
      this.#errors.push(e);
      this.onError(e);
    });
  }

  /**
   * Runs `task` after every task queued so far and returns its result. Its error goes to the caller, not to flush.
   * Never await this inside a queued task: it waits for that task to finish, so it deadlocks.
   */
  run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.#tail = this.#tail.then(task).then(resolve, reject);
    });
  }

  /**
   * Resolves when every task queued so far has run, without consuming errors (use before reads).
   * Never await this inside a queued task: it waits for that task to finish, so it deadlocks.
   */
  async idle(): Promise<void> {
    // a task may queue more tasks (e.g. reindex the entities anchored to a moved event): wait for those too
    let tail: Promise<void>;
    do {
      tail = this.#tail;
      await tail;
    } while (tail !== this.#tail);
  }

  /** Resolves when every queued task has run; rejects with the first error since the last flush. */
  async flush(): Promise<void> {
    await this.idle();
    const [first] = this.#errors.splice(0);
    if (first !== undefined) throw first;
  }
}
