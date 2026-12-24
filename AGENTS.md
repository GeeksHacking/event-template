# Working on an event

Read [README.md](README.md) and [deploy/README.md](deploy/README.md). Run the fresh-copy checks in order. Use a disposable database for migration tests. Never commit credentials or production participant data.

Keep reusable fixes separate from event customisations. Include a regression test. Keep branding, venue data, sponsor assets and questions in the event.

For a downstream fix, open a separate PR against GeeksHacking/event-template. Link the original PR and Linear issue. If maintainers enabled [draft backports](backport/README.md), label the isolated event PR `backport-template` before merging to main. Check for an existing draft before opening a manual PR. Port skipped or rejected changes manually. Review the full diff, run template checks with a blank event and update the draft title before requesting merge. Existing events need their own upgrade PRs.

Change shared packages in GeeksHacking/geekykey. Never edit packed archives by hand.
