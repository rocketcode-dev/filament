/** Validate a configured duration without Node's timer overflow coercion. */
export declare function validateTimeout(value: number, name: string): number;
/** A reschedulable duration measured from the original phase start. */
export declare class Deadline {
    private readonly expired;
    private readonly keepAlive;
    private expires;
    private started?;
    private timer?;
    constructor(expired: () => void, keepAlive?: boolean);
    start(duration: number): void;
    stop(): void;
    update(duration: number): void;
    private schedule;
}
//# sourceMappingURL=deadline.d.ts.map