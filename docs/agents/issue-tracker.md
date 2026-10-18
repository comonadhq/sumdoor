# Issue tracker: GitHub

Issues and specs live as GitHub issues in this repo. Use the `gh` CLI, which infers the repo from `git remote -v` inside a clone.

## Conventions

- Create an issue: `gh issue create --title <title> --body-file <file>`. The body needs astack's ticket headings (see `astack:write-ticket`), or the headings of a template in `.github/ISSUE_TEMPLATE/` when one fits. The astack hook checks them.
- Read an issue: `gh issue view <number> --json number,title,body,labels,comments,parent,blockedBy`.
- List issues: `gh issue list --state open --json number,title,labels,assignees` with `--label` and `--state` filters.
- Make a sub-issue: `gh issue create --parent <parent>`, or `gh issue edit <child> --parent <parent>` afterwards.
- Comment: `gh issue comment <number> --body-file <file>`.
- Apply or remove labels: `gh issue edit <number> --add-label <label>` or `--remove-label <label>`.
- Close: `gh issue close <number> --comment <reason>`.
- Blocking: `gh issue create --blocked-by <numbers>`, or `gh issue edit <number> --add-blocked-by <numbers>`. These are native issue dependencies.

## Pull requests

PRs are not a triage surface. A PR names its ticket on the first line of its body as `Part of #123`. The astack hook refuses a PR body without that line. One line can name more than one ticket, separated by commas. Never put a ticket key or an issue number after a closing word such as `Closes`, `Fixes` or `Resolves`. The astack hook refuses that, because the tracker closes the ticket when the PR merges.

## When a skill says "publish to the issue tracker"

Create a GitHub issue as above.

## When a skill says "fetch the relevant ticket"

Read it as in "Read an issue". Accept `#123` or an issue URL.

## Wayfinding operations

- Map: one issue labelled `wayfinder:map`, in the wayfinder map template.
- Child ticket: a sub-issue of the map with one `wayfinder:<type>` label. Once claimed, the ticket is assigned to the driving developer.
- Blocking: native dependencies, as above. A ticket is unblocked when every issue in its `blockedBy` is closed.
- Frontier query: `gh issue view <map> --json subIssues`, keep the open children, then drop any with an assignee, an open issue in `blockedBy`, or the `decision` label. First in map order wins.
- Claim: `gh issue edit <number> --add-assignee @me`, as the session's first write. On a `wayfinder:research` ticket, then post the comment `AFK research started` with `gh issue comment <number>`.
- Resolve: `gh issue comment <number>` with the answer, `gh issue close <number>`, then add a one-line pointer to the map's Decisions so far.

## Claim other work

The frontier query reads only the children of the map, and it skips a child with the `decision` label. Claim each other kind of work as its line says.

- A session issue `B<nn>/S<n>`: Run `bun run session start B<nn>/S<n>` as the session's first write. Until that script is on `main`, claim by hand in its shape, as `docs/product/sessions.md` §0 says: the assignee, the `started by` comment and the pushed branch.
- A decision sub-issue with the `decision` label: The owner decides it. The board closes it with its `DZ-n` row, as `docs/product/programme.md` §6 says. Never claim it, and never close it.

This file holds text from mattpocock/skills under the MIT License. `.astack/NOTICE` holds the copyright notice and the permission notice.
