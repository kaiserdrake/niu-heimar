/**
 * Guards async VCS status loads and mutations against session switches and
 * out-of-order responses so session A's data or follow-ups never leak into session B.
 */
export interface ScopedState<T> {
  sessionId: string;
  value: T;
}

export interface RequestToken {
  sessionId: string;
  seq: number;
}

export function readScoped<T>(scoped: ScopedState<T> | null, sessionId: string): T | null {
  return scoped && scoped.sessionId === sessionId ? scoped.value : null;
}

export class SessionRequestGuard {
  private activeSession: string;
  private statusSeq = 0;
  private opSeq = 0;

  constructor(initialSessionId: string) {
    this.activeSession = initialSessionId;
  }

  /** Switches active session and invalidates all in-flight status loads and operations. */
  syncSession(sessionId: string): boolean {
    if (this.activeSession === sessionId) return false;
    this.activeSession = sessionId;
    this.statusSeq += 1;
    this.opSeq += 1;
    return true;
  }

  beginStatus(sessionId: string): RequestToken {
    this.syncSession(sessionId);
    this.statusSeq += 1;
    return { sessionId, seq: this.statusSeq };
  }

  isStatusCurrent(token: RequestToken): boolean {
    return this.activeSession === token.sessionId && this.statusSeq === token.seq;
  }

  beginOp(sessionId: string): RequestToken {
    this.syncSession(sessionId);
    this.opSeq += 1;
    return { sessionId, seq: this.opSeq };
  }

  /** True while the user is still on the session that initiated the request. */
  isSessionActive(sessionId: string): boolean {
    return this.activeSession === sessionId;
  }

  /** True while this operation is still the latest in-flight op for the active session. */
  isOpCurrent(token: RequestToken): boolean {
    return this.activeSession === token.sessionId && this.opSeq === token.seq;
  }
}
