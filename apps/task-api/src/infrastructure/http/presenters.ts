import type { IssuedSession } from '../../application/auth-service.ts';
import type { Task } from '../../domain/task.ts';
import type { User } from '../../domain/user.ts';

// Explicit response shapes: nothing reaches the client unless it is listed here.

export const presentUser = (user: User) => ({
  id: user.id,
  email: user.email,
  name: user.name,
  createdAt: user.createdAt.toISOString(),
  updatedAt: user.updatedAt.toISOString(),
});

export const presentSession = (session: IssuedSession) => ({
  token: session.token,
  tokenType: 'Bearer' as const,
  expiresAt: session.expiresAt.toISOString(),
});

export const presentTask = (task: Task) => ({
  id: task.id,
  title: task.title,
  description: task.description,
  completed: task.completed,
  dueAt: task.dueAt?.toISOString() ?? null,
  createdAt: task.createdAt.toISOString(),
  updatedAt: task.updatedAt.toISOString(),
});
