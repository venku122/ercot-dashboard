type Listener = (timestamp: number | null, pinned: boolean) => void;

export class ChartCoordinator {
  private frame: number | null = null;
  private listeners = new Set<Listener>();
  private pendingTimestamp: number | null = null;
  private pinned = false;
  private origin: string | null = null;
  private keyboard = false;

  subscribe(listener: Listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    for (const listener of this.listeners) listener(this.pendingTimestamp, this.pinned);
  }

  publish(timestamp: number | null, origin: string) {
    if (this.pinned || (timestamp === null && this.origin !== origin)) return;
    this.pendingTimestamp = timestamp;
    this.origin = timestamp === null ? null : origin;
    this.keyboard = false;
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.notify();
    });
  }

  step(timestamp: number, origin: string) {
    // Keyboard movement must take effect before an immediate Enter press.
    this.pendingTimestamp = timestamp;
    this.origin = origin;
    this.keyboard = true;
    this.notify();
  }

  togglePin(timestamp: number, origin: string, keyboard = false) {
    if (this.pinned) return this.clearPin();
    this.pinned = true;
    this.pendingTimestamp = timestamp;
    this.origin = origin;
    this.keyboard = keyboard;
    this.notify();
  }

  clearPin() {
    if (this.pendingTimestamp === null && this.frame === null) return;
    this.pinned = false;
    this.origin = null;
    this.pendingTimestamp = null;
    this.keyboard = false;
    this.notify();
  }

  snapshot() {
    return { pinned: this.pinned, timestamp: this.pendingTimestamp };
  }

  detail() {
    return {
      pinned: this.pinned,
      timestamp: this.pendingTimestamp,
      origin: this.origin,
      keyboard: this.keyboard,
    };
  }
}

export const chartCoordinator = new ChartCoordinator();
