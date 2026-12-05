# Lead and Builder workspace improvements

Implemented the approved six improvements using existing conversation storage, Markdown, check recording and checkpoint review APIs.

1. Clear pane roles: main header says Builder; Lead says Discuss and plan. Builder-off notice is visible beside the composer.
2. Reviewable task card: Markdown sections retained; Change task fills the Lead revision input; Copy instructions copies only the task; Send fills the Builder draft and retains draft replacement confirmation. No automatic execution.
3. Context: persisted optional metadata lists supplied files, omitted sections and unavailable files. A separate disclosure lists completed read_file calls for the latest question. Saved conversations without metadata still load.
4. Result review: an explicit action fetches the linked Builder record and checkpoint before/after changes, passes its actual recorded checks to the selected Lead model, and reports missing evidence. Oversized evidence sections are omitted whole and named.
5. History: first question supplies a meaningful chat title; history shows a question preview and date. Persisted handoff links connect Lead tasks to Builder conversations. Earlier tasks/replies are not attributed to new drafts. Header-only saved conversations are fetched when displaying linked results.
6. Evidence: Checked, Failed or Not checked derives from recorded tool results, not Builder prose. Explicit mock/stub evidence is unverified even when exit code is zero. Older verification records are reclassified in memory on read. Existing data is not rewritten. Check labels describe the historical reply rather than later edits.

Validation: 89 distinct tests passed across 10 targeted suites, including rendered interactions at 300px and 760px, save/load compatibility, task matching, whole evidence budgeting, context disclosure, verification, contracts, themes and stylesheet guard. Desktop typecheck and git diff --check passed.

Limitations: no installed-app or live-provider end-to-end check in this turn. Explicit mock detection does not authenticate arbitrary executable behaviour; concealed stubs may require executable/tool provenance checks. Changes are uncommitted and uninstalled. Learn & Code restoration remains in the working tree. No app-data cleanup, commit or push occurred.
