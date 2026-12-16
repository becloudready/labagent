// Next.js calls register() once when the server starts. The console's worker and sweep run only in the Node.js server,
// and only when CONSOLE_DATA_DIR is set (the container sets it; `next dev` and the tests do not, unless you set it yourself).
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs' || !process.env.CONSOLE_DATA_DIR) return;
  const { bootOrExit } = await import('./lib/boot');
  await bootOrExit();
}
