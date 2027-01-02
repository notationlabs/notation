/**
 * Returns a function that runs each call after the one before it. Use it for
 * the create of a setting that an account has only once. Deploy can create two
 * resources at the same time, and the second has to see what the first wrote.
 */
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(call: () => Promise<T>): Promise<T> => {
    const current = last.then(call, call);
    last = current;
    return current;
  };
}
