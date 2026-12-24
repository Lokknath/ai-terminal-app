// Intl rejects `timeZoneName` next to `dateStyle`/`timeStyle`, so list the fields.
export function formatLocalDateTime(timestamp: number, dateOnly = false): string {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    ...(dateOnly
      ? {}
      : { hour: 'numeric' as const, minute: '2-digit' as const, timeZoneName: 'short' as const })
  }).format(timestamp)
}
