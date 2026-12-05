# Lead summary save validation fix

Installed logs identified conversations:save rejecting the renderer-only __summary key. List records intentionally have empty turns/events. Lead context saving was spreading that summary into a strict full-record request, also treating a returning conversation as a first message.

Added a regression test that reproduced the strict schema rejection. Lead requests now resolve list summaries through getConversation before inspecting history or saving context. Missing, mismatched or incomplete records stop the send; empty summary history is never saved as a substitute. Existing full records are retained.

Before: 1 regression test failed. After: 24 tests passed across Lead summary, delivery, requests and routing suites, including 3 summary tests. Desktop typecheck passed. git diff --check passed.

Version 1.2.48 packaged successfully. Closed the previous app window normally and updated both existing install locations. All 9,174 build files verified in each location. Launched the app and confirmed process path, project window title and executable version 1.2.48.

Not verified: a live model reply after retrying the user's message. No app-data migration, commit or push occurred. Saved conversations were not rewritten during diagnosis.
