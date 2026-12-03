import { z } from 'zod';

/** E-mail como o Auth compara: sem espaços nas pontas e em minúsculas. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * `POST /auth/password-reset`: pede o e-mail de nova senha. A resposta é a
 * mesma exista ou não conta com o e-mail.
 */
export const passwordResetRequestSchema = z.object({
  email: z.string().transform(normalizeEmail).pipe(z.email()),
});

export type PasswordResetRequest = z.input<typeof passwordResetRequestSchema>;
