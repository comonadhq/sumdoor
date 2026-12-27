type Waiter = () => void;
const queues = new Map<string, Set<Waiter>>();

function enqueue(queue: Set<Waiter>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      queue.delete(wake);
      reject(signal.reason);
    };
    const wake = () => {
      queue.delete(wake);
      signal.removeEventListener("abort", cancel);
      resolve();
    };
    queue.add(wake);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function inSessionQueue<R>(
  key: string,
  signal: AbortSignal,
  work: () => Promise<R>,
): Promise<R> {
  signal.throwIfAborted();
  const queue = queues.get(key) ?? new Set<Waiter>();
  if (queues.has(key)) await enqueue(queue, signal);
  else queues.set(key, queue);
  try {
    signal.throwIfAborted();
    return await work();
  } finally {
    const [next] = queue;
    if (next) next();
    else queues.delete(key);
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

export async function waitForSessionLock(signal: AbortSignal, tryLock: () => Promise<boolean>) {
  let backoff = 20;
  for (;;) {
    signal.throwIfAborted();
    if (await tryLock()) return;
    signal.throwIfAborted();
    await pause(backoff * (0.5 + Math.random() / 2), signal);
    backoff = Math.min(backoff * 2, 250);
  }
}
