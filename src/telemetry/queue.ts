import { batchSize, type UsageEvent } from './schema';

export class EventQueue {
  private pending: UsageEvent[] = [];

  get size(): number { return this.pending.length; }

  enqueue(event: UsageEvent): boolean {
    if (this.size < 100) this.pending.push(event);
    return this.size >= batchSize;
  }

  take(): UsageEvent[] { return this.pending.splice(0, batchSize); }
  clear(): void { this.pending.length = 0; }
}
