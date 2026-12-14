import { z } from 'zod';

// Transport shapes only. Bounds here are generous anti-abuse caps; business rules (password
// length, title length, email format) live in the domain and answer 422, not 400.

const text = (max: number) => z.string().max(max);
const isoDate = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value))
  .nullable();

export const CredentialsBody = z.strictObject({ email: text(320), password: text(1_024) });

export const SignUpBody = z.strictObject({
  email: text(320),
  name: text(500),
  password: text(1_024),
});

export const UpdateProfileBody = z.strictObject({
  email: text(320).optional(),
  name: text(500).optional(),
});

export const ChangePasswordBody = z.strictObject({
  currentPassword: text(1_024),
  newPassword: text(1_024),
});

export const TaskIdParams = z.strictObject({ id: z.uuid() });

const taskFields = {
  description: text(10_000).nullable().optional(),
  dueAt: isoDate.optional(),
  completed: z.boolean().optional(),
};

export const CreateTaskBody = z.strictObject({ title: text(1_000), ...taskFields });

export const UpdateTaskBody = z.strictObject({ title: text(1_000).optional(), ...taskFields });

export const ListTasksQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: text(256).optional(),
  completed: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

/** One line of an NDJSON import. */
export const ImportLine = CreateTaskBody;

export function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.length > 0 ? issue.path.join('.') : 'line'}: ${issue.message}`)
    .join('; ');
}
