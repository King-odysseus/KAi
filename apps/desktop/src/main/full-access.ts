/**
 * Conversations the person has given full access to while they were already running. A run keeps the access it started
 * with, so without this "Allow & use full access" changed only the next run and the same run went on asking.
 */
export class FullAccessGrants {
  private readonly granted = new Set<string>();

  set(conversationId: string, full: boolean): void {
    if (full) this.granted.add(conversationId);
    else this.granted.delete(conversationId);
  }

  /** True when a permission request needs no asking. Questions put to the person are always put to them. */
  answers(conversationId: string, request: { runQuestion?: unknown; options?: unknown; always?: boolean }): boolean {
    return this.granted.has(conversationId) && !request.runQuestion && !request.options && !request.always;
  }
}

export const fullAccessGrants = new FullAccessGrants();
