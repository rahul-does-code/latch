/** Wait for the listening message to finish before opening any startup pairing window. */
export async function announceListening(write: (done: () => void) => void, after: () => void | Promise<void>): Promise<void> {
  await new Promise<void>(resolve => write(resolve));
  await after();
}
