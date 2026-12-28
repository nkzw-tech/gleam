export function resetTime(ms: number) {
  if (ms <= 0) {
    return 'Resetting…';
  }
  if (ms < 60_000) {
    return 'Resets in less than a minute';
  }
  const minutes = Math.ceil(ms / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  if (days && hours % 24) {
    return `Resets in ${days}d ${hours % 24}h`;
  }
  if (!days && hours && minutes % 60) {
    return `Resets in ${hours}h ${minutes % 60}m`;
  }
  const count = days || hours || minutes;
  const unit = days ? 'day' : hours ? 'hour' : 'minute';
  return `Resets in ${count} ${unit}${count === 1 ? '' : 's'}`;
}
