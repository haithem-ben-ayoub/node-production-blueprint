export interface Session {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export function isSessionActive(session: Session, now: Date): boolean {
  return session.expiresAt.getTime() > now.getTime();
}
