// Navigation is not authorization. The child API still requires the current
// server-issued grant bound to the paired kiosk and the selected profile.
export function childScanTarget(data: unknown, currentId?: string): string | undefined {
  if (!data || typeof data !== 'object') return;
  const user = (data as { user?: { id?: unknown; role?: unknown } }).user;
  if (!user || user.role !== 'child' || typeof user.id !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,80}$/.test(user.id) || user.id === currentId) return;
  return user.id;
}
