# Working on an event

Read [README.md](README.md) and [deploy/README.md](deploy/README.md). Run the fresh-copy checks in order. Use a disposable database for migration tests. Never commit credentials or production participant data.

Keep reusable fixes separate from event customisations. Include a regression test. For a fix made downstream, open a separate pull request against GeeksHacking/event-template and link the original change. Test it with a blank event. Existing events need their own upgrade PRs. Automated backports are pending.

Change shared packages in GeeksHacking/geekykey. Never edit packed archives by hand.
