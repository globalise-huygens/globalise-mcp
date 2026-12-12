// Caps the number of simultaneous upstream requests, so that one busy client (or many) can't
// flood Elasticsearch or the object store. Extra requests wait their turn, but not for ever: one
// that waits longer than `maxWaitMs` fails, so that no answer hangs behind a queue.

export class Semaphore {
  private active = 0;
  private readonly queue: Array<() => void> = [];
  private readonly max: number;
  private readonly maxWaitMs: number;

  constructor(max: number, maxWaitMs = Number.POSITIVE_INFINITY) {
    this.max = max;
    this.maxWaitMs = maxWaitMs;
  }

  async run<T>(task: () => Promise<T>, busy: () => Error = () => new Error('Too busy')): Promise<T> {
    if (this.active >= this.max) await this.turn(busy);
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      this.queue.shift()?.();
    }
  }

  private turn(busy: () => Error): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const next = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = Number.isFinite(this.maxWaitMs)
        ? setTimeout(() => {
            const at = this.queue.indexOf(next);
            if (at >= 0) this.queue.splice(at, 1);
            reject(busy());
          }, this.maxWaitMs)
        : undefined;
      this.queue.push(next);
    });
  }
}
