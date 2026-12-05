# KAI 1.2.36

Committed as d70ec4a and pushed to origin/main at the user's request.

Fix: repeated Implementer tool calls notify the Architect handoff listener. Local provider runs default to a 30 tool-round wrap-up ceiling.

Validation: desktop typecheck passed; focused runtime and Architect suites passed 152 tests. The desktop release command completed successfully.

Installer: apps/desktop/release/KAI-Setup-1.2.36.exe, 213842730 bytes.

Installed with `node apps/desktop/scripts/install-local.mjs --close`. All 9175 files matched the build byte for byte. KAI relaunched from the installed location with seven processes.

No pending push commands. Rollback: rebuild ba3346e (1.2.35) in a separate checkout and install that build after closing KAI.
