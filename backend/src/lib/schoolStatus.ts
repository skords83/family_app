export type SchoolStatus = 'not-school' | 'planned' | 'school';
export type SchoolProfile = { status: SchoolStatus; start: string | null };

// This namespace holds durable parent configuration, not expiring widget data.
export const schoolProfilePrefix = 'school-profile:v1:';

export function parseSchoolProfile(input: unknown): SchoolProfile | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { status, start } = input as Record<string, unknown>;
  if (status !== 'not-school' && status !== 'planned' && status !== 'school') return null;
  if (start != null) {
    if (status !== 'planned' || typeof start !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(start) || start.startsWith('0000-')) return null;
    const parsed = new Date(start + 'T00:00:00Z');
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== start) return null;
  }
  return { status, start: typeof start === 'string' ? start : null };
}

export function isSchoolchild(role: string, profile: unknown, today: string): boolean {
  if (role !== 'child') return false;
  // Legacy members remain visible until a parent explicitly configures them.
  if (profile == null) return true;
  const config = parseSchoolProfile(profile);
  return config?.status === 'school' ||
    (config?.status === 'planned' && config.start !== null && config.start <= today);
}
