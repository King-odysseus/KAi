# Restore learning and format Lead tasks

Three new tests reproduced the initial failures: Builder task Markdown was collapsed into a paragraph; repeated task markers and trailing discussion were included in handoff; explicit end markers were included in handoff. All now pass.

Lead task cards use the existing Markdown renderer. Parsing ends at the next task marker or explicit end marker, preserving fenced code. New Lead replies request short headings, lists and code blocks. Existing saved replies are not rewritten.

Learn & Code again offers Learn, Review and Guided Build. Removed development Lead routing and record-only learning mode. Guided Build uses its own Coach and Builder selections and teaching actions. Existing saved Lead tab choices fall back to Learn; saved progress remains unchanged. The tab strip cannot shrink under content. Teaching runs are independent of the Workspace switch.

The longer prompt exposed an omission-note budget issue; context selection reserves room for that note.

Validation: 10 test files passed, 163 tests passed, 1 skipped. Includes rendered learning tab selection and persistence, learning, Guided Build, Lead, theme and stylesheet tests. Desktop typecheck and git diff --check passed.

Not verified: installed app, live model formatting, full editor interactions. Changes remain uncommitted and uninstalled. The report connector was unavailable, so this report was written locally.
