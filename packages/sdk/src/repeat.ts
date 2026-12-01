/**
 * Runs `step`, one run at a time, for as long as it resolves true, and resolves when it resolves false (or
 * rejects when it does). It is the loop for work that must wait for each turn before the next: a stream
 * read, a retry, a timer. The chain holds one promise however many turns it runs, so a loop that lives as
 * long as the client does not grow.
 */
export function repeat(step: () => Promise<boolean>): Promise<void> {
  return new Promise((resolve, reject) => {
    const next = (): void => {
      step().then((again) => (again ? next() : resolve()), reject);
    };
    next();
  });
}
