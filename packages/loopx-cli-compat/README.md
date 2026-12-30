# LoopX CLI compatibility

The split LoopX metapackage installs this distribution at the same release
version. It supplies the complete parser, canary commands and release
qualification helpers under `loopx.canary`, and Goal Channel command and
operation adapters. Repo-only test harnesses under `loopx.control_plane.testing`
are excluded from shipped wheels. Full installs keep the same CLI commands and
Python import paths. The compatibility wheel pins the matching Core, Workspace,
and capability distributions.

The console script remains owned by Core. Core uses the split installation
checks for Node and optional capabilities, then loads the complete parser when
an invocation needs it and the compatibility distribution is ready.
