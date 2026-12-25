/** What is used of a `ws` socket. */
export interface EventSocket {
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  terminate(): void;
}

const OPEN = 1;

/**
 * The sockets on /ws/events, with a bound on what is queued for each. A client that falls too far behind
 * is dropped: it reconnects, refetches its state and joins again with fresh snapshots.
 */
export class EventClients {
  /** For each client, how much of its queue may be snapshots: those do not count against it. */
  private readonly clients = new Map<EventSocket, number>();
  private readonly joining = new Set<EventSocket>();

  constructor(
    private readonly onDrop: (queued: number) => void = () => {},
    private readonly maxQueued = 16 * 1024 * 1024
  ) {}

  get size(): number {
    return this.clients.size;
  }

  add(socket: EventSocket): void {
    this.clients.set(socket, 0);
    this.joining.add(socket);
  }

  delete(socket: EventSocket): void {
    this.clients.delete(socket);
    this.joining.delete(socket);
  }

  broadcast(msg: string): void {
    for (const socket of this.clients.keys()) this.send(socket, msg, false);
  }

  /** Clients still owed their first transcript and attention snapshots. */
  joiners(): Set<EventSocket> {
    return new Set(this.joining);
  }

  /** Sends a state snapshot: to every client when it changed, else only to those that just joined. */
  snapshot(msg: string, changed: boolean, joiners: Set<EventSocket>): void {
    for (const socket of changed ? this.clients.keys() : joiners) this.send(socket, msg, joiners.has(socket));
  }

  joined(joiners: Set<EventSocket>): void {
    for (const socket of joiners) this.joining.delete(socket);
  }

  private send(socket: EventSocket, msg: string, first: boolean): void {
    let allowance = this.clients.get(socket);
    if (allowance === undefined || socket.readyState !== OPEN) return;
    const queued = socket.bufferedAmount;
    if (queued === 0) allowance = 0;
    // Checked before sending, so that one large message never drops a client that keeps up.
    if (queued > this.maxQueued + allowance) {
      this.delete(socket);
      // A close frame would wait behind the queue it cannot drain.
      socket.terminate();
      this.onDrop(queued);
      return;
    }
    socket.send(msg);
    // Bounded too: a first snapshot that keeps being retried must not raise the limit for good.
    if (first) allowance = Math.min(allowance + Buffer.byteLength(msg), 3 * this.maxQueued);
    this.clients.set(socket, allowance);
  }
}
