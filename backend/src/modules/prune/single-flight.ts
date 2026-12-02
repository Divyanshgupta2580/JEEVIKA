// An entry shares plain data only. Each waiter uses its own Worker timer and I/O
// context. Requests routed to other isolates maintain independent entries.
const activeFlights = 16;
const callersPerFlight = 32;
const flightDeadlineMs = 4500;
const pollMs = 15;

type Flight<T> = { result?: T; callers: number };

export function singleFlight<T>(unavailable: T) {
  const flights = new Map<string, Flight<T>>();

  return async function join(
    key: string,
    callerSignal: AbortSignal,
    run: (signal: AbortSignal) => Promise<T>,
    keepAlive: (job: Promise<void>) => void,
    onJoin?: () => void,
  ) {
    if (callerSignal.aborted)
      return { result: unavailable, disposition: "cancelled", coalesced: false };
    let flight = flights.get(key);
    const coalesced = Boolean(flight);
    if (flight ? flight.callers >= callersPerFlight : flights.size >= activeFlights)
      return { result: unavailable, disposition: "saturated", coalesced: false };

    if (!flight) {
      const owner: Flight<T> = { callers: 0 };
      flight = owner;
      flights.set(key, owner);
      const deadline = new AbortController();
      const timer = setTimeout(() => {
        deadline.abort();
        owner.result = unavailable;
        flights.delete(key);
      }, flightDeadlineMs);
      const job = (async () => {
        try {
          const result = await run(deadline.signal);
          if (!deadline.signal.aborted) owner.result = result;
        } catch {
          owner.result = unavailable;
        } finally {
          clearTimeout(timer);
          if (flights.get(key) === owner) flights.delete(key);
        }
      })();
      keepAlive(job);
    }

    flight.callers++;
    try {
      if (coalesced) onJoin?.();
      const timeout = AbortSignal.timeout(flightDeadlineMs);
      while (flight.result === undefined && !callerSignal.aborted && !timeout.aborted)
        await new Promise<void>((resolve) => setTimeout(resolve, pollMs));
      return {
        result: callerSignal.aborted || timeout.aborted ? unavailable : flight.result ?? unavailable,
        disposition: callerSignal.aborted ? "cancelled" : "completed",
        coalesced,
      };
    } finally {
      flight.callers--;
    }
  };
}
