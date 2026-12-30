export interface StatusMessageOptions {
  message?: string | null;
  tone?: 'info' | 'success' | 'error';
  action?: { label: string; onClick: () => void; disabled?: boolean };
  /** Omit to keep the message until its publishing panel unmounts. */
  durationSeconds?: number;
}
export interface StatusEntry extends StatusMessageOptions { id: number }

/** One shared strip; new publishers appear first, and expiry closes the gap. */
export class StatusMessages {
  private entries: StatusEntry[] = [];
  private nextId = 0;
  private listeners = new Set<() => void>();
  private timers = new Map<number, ReturnType<typeof setTimeout>>();

  private notify() { this.listeners.forEach((listener) => listener()); }

  private remove(id: number) {
    const timer = this.timers.get(id);
    if (timer !== undefined) clearTimeout(timer);
    this.timers.delete(id);
    const remaining = this.entries.filter((entry) => entry.id !== id);
    if (remaining.length === this.entries.length) return;
    this.entries = remaining;
    this.notify();
  }

  getSnapshot = () => this.entries;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  clear() {
    this.timers.forEach((timer) => clearTimeout(timer));
    this.timers.clear();
    if (!this.entries.length) return;
    this.entries = [];
    this.notify();
  }

  publish(options: StatusMessageOptions) {
    if (!options.message) return () => {};
    const id = ++this.nextId;
    this.entries = [{ ...options, id }, ...this.entries];
    if (options.durationSeconds !== undefined) {
      this.timers.set(id, setTimeout(() => this.remove(id), Math.max(0, options.durationSeconds) * 1000));
    }
    this.notify();
    return () => this.remove(id);
  }
}

export function createStatusMessages() {
  return new StatusMessages();
}
