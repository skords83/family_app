import rateLimit from 'express-rate-limit';

// Gemeinsamer Zähler für alle Stellen, an denen ein Eltern-PIN geprüft wird
// (verify-parent-pin, PIN-Fallback in requireParentAuth). Erfolgreiche
// Requests zählen nicht mit, damit normales Arbeiten im Admin-Bereich nie
// gebremst wird. Fehlversuche müssen daher mit Status >= 400 antworten.
export const pinAttemptLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  message: { valid: false, error: 'Zu viele PIN-Versuche. Bitte später erneut versuchen.' },
});
