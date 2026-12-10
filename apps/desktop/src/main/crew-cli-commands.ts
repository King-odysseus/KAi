/**
 * What a command-line Claude may do in a crew while the person is away. It has no way to ask anyone, so anything not
 * listed here is refused by Claude Code itself. The list is development commands only: no blanket access, nothing that
 * publishes, and nothing that deletes. A run on its own in a project it may publish to is the one exception, and only
 * for the plain commit and push the person admitted by turning the run on (see `publishing` below).
 */
export type CrewCommands = 'build' | 'build-with-installs' | 'check';

/** What the person's on-its-own toggle and the project's repository admit for git in this run. */
export type CrewPublishing = { commit?: boolean; push?: boolean };

/** Claude Code runs shell commands through either tool on Windows. */
const both = (patterns: readonly string[]): string[] => patterns.flatMap((pattern) => [`Bash(${pattern})`, `PowerShell(${pattern})`]);

const CHECKS = [
  'npm test*', 'npm run test*', 'npm run typecheck*', 'npm run lint*', 'npm run build*',
  'npm --prefix * test*', 'npm --prefix * run test*', 'npm --prefix * run typecheck*', 'npm --prefix * run lint*', 'npm --prefix * run build*',
  'npx tsc*', 'npx vitest*', 'npx eslint*', 'node --test*',
  'cd *', 'echo *', 'ls*', 'cat *', 'head *', 'tail *', 'grep *', 'git status*', 'git diff*', 'git log*',
];
const BUILD = ['mkdir *', 'npx prisma generate*', 'npx prisma validate*', 'npx prisma format*', 'npx prisma migrate dev*', 'npx next build*', 'npx next lint*'];
const INSTALLS = ['npm ci*', 'npm install*', 'npm --prefix * ci*', 'npm --prefix * install*'];
const NEVER = ['git push*', 'npm publish*', 'npm * publish*', 'npm run deploy*', 'npm run release*', 'npm --prefix * run deploy*', 'npm --prefix * run release*', 'npx prisma migrate reset*', 'npx prisma db push*'];

export function claudeCrewPermissions(commands: CrewCommands, publishing: CrewPublishing = {}): { mode: 'acceptEdits' | 'default'; allowed: string[]; denied: string[] } {
  if (commands === 'check') {
    // Not plan mode: plan mode refuses even a listed test command. Editing is switched off by name instead.
    return {
      mode: 'default',
      allowed: [...both(CHECKS), 'mcp__kai-project__get_board', 'mcp__kai-project__list_artifacts', 'mcp__kai-project__read_artifact', 'mcp__kai-project__update_plan'],
      denied: [...both(NEVER), 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'],
    };
  }
  // The two plain git commands a run on its own may make in a project it may publish to. Staging goes with the commit;
  // everything else that publishes (a deploy, a publish, a force push) stays denied.
  const admitting = [
    ...(publishing.commit ? ['git add*', 'git commit*'] : []),
    ...(publishing.push ? ['git push*'] : []),
  ];
  return {
    mode: 'acceptEdits',
    allowed: [...both([...CHECKS, ...BUILD, ...(commands === 'build-with-installs' ? INSTALLS : []), ...admitting]), 'mcp__kai-project'],
    denied: both(NEVER.filter((pattern) => !(publishing.push && pattern === 'git push*'))),
  };
}
