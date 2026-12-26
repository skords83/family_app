// Inlined by next.config.mjs (buildInfo.mjs) at build time.
export function BuildInfo({
  version = process.env.NEXT_PUBLIC_APP_VERSION,
  commit = process.env.NEXT_PUBLIC_GIT_COMMIT,
  date = process.env.NEXT_PUBLIC_BUILD_DATE,
}: {
  version?: string;
  commit?: string;
  date?: string;
}) {
  const built =
    date && Number.isFinite(Date.parse(date))
      ? new Date(date).toLocaleString('de-DE', {
          timeZone: 'Europe/Berlin',
          dateStyle: 'medium',
          timeStyle: 'short',
        })
      : 'unbekannt';
  return (
    <p className="text-xs text-family-text3" aria-label="Versionsinformationen">
      {version ? 'Version ' + version : 'Version unbekannt'} · Commit {commit || 'unbekannt'} · Build {built}
    </p>
  );
}
