# Propose a reusable event fix

Automation is off by default. The [workflow](backport-template.yml) lives outside
GitHub Actions. Use the manual process in [AGENTS.md](../AGENTS.md) until the
event maintainers complete setup and a trial.

## What qualifies

Only public GeeksHacking event repositories other than event-template qualify.
Merge a same-repository PR into main with the `backport-template` label already
applied. Include an isolated fix and a regression test. A closed, unmerged PR,
a fork PR or a label added after merge won't start a backport.

The job reads the PR diff and file metadata, then stages the entire diff against
public GeeksHacking/event-template main. It never checks out or runs event code.
The initial scope covers existing regular .ts, .tsx and .css files and new
.test.ts or .test.tsx files in these directories.

- `apps/event-service/src/{event,lib}`
- `apps/event-web/src/{api,components/ui,lib}`

The gate excludes customization paths such as profiles, maps, themes, questions
and sponsor data. It rejects mixed changes, renames, deletions, binary files,
executable files, symlinks, conflicts, incomplete diffs and PRs over 100 files.
Port these manually. File checks cannot detect event content hidden in code.
**Before approving the job**, review the entire patch and workflow for unsafe
code, private data, credentials, artwork and event-specific text. A draft branch
is public and can trigger template CI.

## Setup by maintainers

1. Confirm publication rights (BAC-225), public template access and approval
   to share the change. Protect main in both repositories. Require review of
   workflow changes and template PRs. Keep the App out of bypass lists.
2. Install a dedicated GitHub App only on GeeksHacking/event-template with
   Contents and Pull requests read/write. Give it no workflow write permission.
3. In the downstream repository create the `template-backport` environment.
   Require trusted reviewers, prevent self-review and restrict deployments
   to main. Store `BACKPORT_PRIVATE_KEY` as an environment secret and
   `BACKPORT_CLIENT_ID` as an environment variable. Anyone able to run
   approved jobs there can use the App key. Only provision trusted events.
4. In a disposable public GeeksHacking event first, create the
   `backport-template` label and copy the reviewed YAML to
   `.github/workflows/backport-template.yml` on main. Set the **repository**
   variable `ENABLE_TEMPLATE_BACKPORT` to `true` last. Remove it to stop new
   jobs and cancel any pending runs. Repeat setup per approved event after trial.

## Trial

Run the offline tests from the root with Python 3, PyYAML and actionlint.
They use temporary Git repositories and a fake GitHub CLI.

```sh
python3 backport/test-backport.py
actionlint backport/backport-template.yml
```

The live trial writes a real branch and draft to the template. Coordinate with
its maintainers first. Use fictional data and a small change to the web CSV
helper and its test. Verify an unlabeled merge skips the job. Merge a labeled
mixed change including a starter profile edit and verify rejection before App
token creation. For a clean labeled merge, verify the job waits for environment
approval, then check the draft base, source link and full diff. Rerun and
confirm only one draft exists. Close the trial draft and remove its branch.

For real drafts, add the Linear issue, correct the title, review the patch and
run template CI and the [blank-event checks](../deploy/README.md) before merge.
An existing PR in any state suppresses duplicates. If a push succeeded but PR
creation failed, inspect `backport/<event>-<number>` and open the draft manually.
The job refuses to overwrite an existing branch. Plan separate upgrade PRs
for existing events.
