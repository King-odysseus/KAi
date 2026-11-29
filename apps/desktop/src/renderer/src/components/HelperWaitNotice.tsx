import { useEffect, useState, type ReactNode } from 'react';

/**
 * Says why a reply is slow when the person's own hardware is queueing it. Put it beside a "working" line: it listens
 * only while that line is on screen, so an old wait is never shown against a new request.
 */
export function HelperWaitNotice(): ReactNode {
  const [waiting, setWaiting] = useState<string | null>(null);
  useEffect(() => window.kaiDesktop?.onLearningHelperStatus?.(setWaiting), []);
  return waiting ? <small className="helper-wait-notice" role="status">{waiting}</small> : null;
}
