const closers = new Map<string, () => void>();

export function registerDataSocket(token: string, close: () => void) {
  closers.set(token, close);
}

export function closeDataSocket(token: string) {
  const close = closers.get(token);
  closers.delete(token);
  close?.();
}
