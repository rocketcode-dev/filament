const maximumTimerDelay = 2_147_483_647;
/** Validate a configured duration without Node's timer overflow coercion. */
export function validateTimeout(value, name) {
    if (!Number.isFinite(value) || value <= 0 || value > maximumTimerDelay) {
        throw new TypeError(`${name} must be a positive timer delay`);
    }
    return value;
}
/** A reschedulable duration measured from the original phase start. */
export class Deadline {
    expired;
    keepAlive;
    expires = 0;
    started;
    timer;
    constructor(expired, keepAlive = false) {
        this.expired = expired;
        this.keepAlive = keepAlive;
    }
    start(duration) {
        this.started = Date.now();
        this.update(duration);
    }
    stop() {
        clearTimeout(this.timer);
        this.started = undefined;
    }
    update(duration) {
        if (this.started === undefined)
            return;
        this.expires = this.started + duration;
        this.schedule();
    }
    schedule() {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            if (Date.now() < this.expires)
                this.schedule();
            else {
                this.stop();
                this.expired();
            }
        }, Math.max(1, Math.min(this.expires - Date.now(), maximumTimerDelay)));
        if (!this.keepAlive)
            this.timer.unref();
    }
}
//# sourceMappingURL=deadline.js.map