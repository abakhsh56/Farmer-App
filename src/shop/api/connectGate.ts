/**
 * One introduction at a time.
 *
 * Opening a conversation reaches `connectToShop` through four doors — the dealer
 * row, the Chat screen's own open, an order's "message shop", and the composer's
 * `ensureConnected` — and more than one of them runs on a single tap. A first tap
 * has no credential yet, so each of those callers asks the shop network to
 * introduce the farmer.
 *
 * `farmer_api_start` is not a read: it retires the live token and writes the new
 * session row. Two of them at once therefore answer 500 to one caller and revoke
 * the token the other one just received, which a farmer sees as "The shop could
 * not be reached. Try again." on a shop that is perfectly reachable, and then as a
 * thread that refuses every message because it holds no credential.
 *
 * So a second caller joins the call already in flight instead of starting one of
 * its own. Its own argument is ignored: the credential is per phone number, not
 * per shop — the shop is chosen afterwards by `farmer_api_contact_shop`.
 */
export function singleFlight<T, A = void>(
  task: (arg: A) => Promise<T>,
): (arg: A) => Promise<T> {
  let inFlight: Promise<T> | null = null;

  const clear = () => {
    inFlight = null;
  };

  return (arg: A) => {
    if (inFlight) return inFlight;
    /* `Promise.resolve().then` so a task that throws synchronously still becomes a
       rejection the caller can handle, and never leaves the gate wedged. */
    const run = Promise.resolve().then(() => task(arg));
    inFlight = run;
    void run.then(clear, clear);
    return run;
  };
}
