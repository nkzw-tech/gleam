// The provider owns the queue. A local dispatch is uncertain until the
// provider acknowledges it, rejects it explicitly, or echoes its client ID.
export type DeliveryState = 'ready' | 'sending' | 'queued' | 'started' | 'rejected';

export function transitionDelivery(current: DeliveryState, next: DeliveryState): DeliveryState {
  if (current === 'started' || next === 'started') {
    return 'started';
  }
  if (current === 'queued' || next === 'queued') {
    return 'queued';
  }
  if (current === 'rejected') {
    return current;
  }
  // Only an explicit refusal before acceptance may make a write retryable.
  return next;
}

export function observeDelivery(
  current: DeliveryState,
  clientId: string,
  items: ReadonlyArray<{ clientId?: string; type: string }>,
  queue?: ReadonlyArray<{ clientId: string }>,
): DeliveryState {
  if (
    items.some(
      (item) => (item.type === 'user' || item.type === 'userMessage') && item.clientId === clientId,
    )
  ) {
    return 'started';
  }
  return queue?.some((item) => item.clientId === clientId)
    ? transitionDelivery(current, 'queued')
    : current;
}

// Desktop IPC only preserves the error message. The relay can also
// distinguish a rejected RPC from a lost connection at the transport.
export function isUncertainDelivery(message: string) {
  return /timed out|disconnect|connection closed|connection lost|ECONNRESET|EPIPE/i.test(message);
}
