/** High-confidence explanations for common test-runner failures. This module has no filesystem or runner dependencies. */
export function failureHint(failureText: string, writtenFiles: string | readonly string[] = []): string | undefined {
  const files = typeof writtenFiles === 'string' ? writtenFiles : writtenFiles.join('\n');
  const evidence = `${failureText}\n${files}`;

  if (/\b(?:document|window) is not defined\b/i.test(failureText)
    && /\b(?:vitest|jest)\b/i.test(evidence)) {
    return 'This test is running without a browser-like environment. Configure the test environment as jsdom or happy-dom, and check that the environment package is installed.';
  }

  if (/(?:cannot find (?:module|package) ['"]|\bmodule not found\b|failed to resolve import ['"]|could not resolve ['"]|unable to resolve module)/i.test(failureText)) {
    return 'The import could not be resolved. Check the import path and package.json first; install a package only if it is genuinely missing.';
  }

  if (/Invalid Chai property: ['"]?to(?:Be|Have)\w+|\bto(?:BeInTheDocument|BeVisible|HaveTextContent)\b[^\n]{0,40}is not a function/i.test(failureText)) {
    return 'The DOM matcher is unavailable. Set up @testing-library/jest-dom for this test runner (for Vitest, use its vitest entry point) in the test setup file.';
  }

  const timedOut = /\b(?:timed out|timeout|exceeded.*(?:time|\d+\s*ms)|\d+\s*ms\s*timeout)\b/i.test(failureText);
  const vitest = /\bvitest\b|\bvi\.useFakeTimers\b/i.test(evidence);
  const testingLibrary = /@testing-library\/(?:react|dom|user-event)|\b(?:waitFor|findBy\w+|userEvent)\b/i.test(evidence);
  const fakeTimers = /\bvi\.useFakeTimers\s*\(|\bvi\.useFakeTimers\b/i.test(files);
  if (timedOut && vitest && testingLibrary && fakeTimers) {
    return 'This timeout may come from Vitest fake timers: Testing Library waits and user-event can stall when fake time is not advanced. Try vi.useFakeTimers({ shouldAdvanceTime: true }); for user-event, configure userEvent.setup({ advanceTimers: vi.advanceTimersByTime }), or use real timers if this test does not need fake time.';
  }

  return undefined;
}
