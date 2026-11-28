const maximumTimerDelay = 2_147_483_647;

/** Validate a configured duration without Node's timer overflow coercion. */
export function validateTimeout(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0 || value > maximumTimerDelay) {
    throw new TypeError(`${name} must be a positive timer delay`);
  }
  return value;
}

/** A reschedulable duration measured from the original phase start. */
export class Deadline {
  private expires = 0;
  private started?: number;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly expired: () => void,
    private readonly keepAlive = false,
  ) {}

  start(duration: number): void {
    this.started = Date.now();
    this.update(duration);
  }

  stop(): void {
    clearTimeout(this.timer);
    this.started = undefined;
  }

  update(duration: number): void {
    if (this.started === undefined) return;
    this.expires = this.started + duration;
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (Date.now() < this.expires) this.schedule();
      else {
        this.stop();
        this.expired();
      }
    }, Math.max(1, Math.min(this.expires - Date.now(), maximumTimerDelay)));
    if (!this.keepAlive) this.timer.unref();
  }
}
