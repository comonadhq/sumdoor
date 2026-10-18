# Triage labels

The skills speak in five canonical triage roles. This table maps each role to what this repo's tracker uses.

| Role | In GitHub | Meaning |
|---|---|---|
| `needs-triage` | The `needs-triage` label | A maintainer needs to evaluate it |
| `needs-info` | The `needs-info` label | Waiting on the reporter |
| `ready-for-agent` | The `ready-for-agent` label | Fully specified, ready for an AFK agent |
| `ready-for-human` | The `ready-for-human` label | Needs a human to implement it |
| `wontfix` | The `wontfix` label | Will not be actioned |

When a skill names a role, use the matching row of this table.

Category roles map to existing labels: `bug` is the `defect` label and `enhancement` is the `enhancement` label. A bug also carries the `block:B<nn>` label. The `defect` label does not contain the word "bug". So the astack hook takes an issue with that label as a bug only from its headings or its title. Give a bug the `Steps to reproduce` heading.

This file holds text from mattpocock/skills under the MIT License. `.astack/NOTICE` holds the copyright notice and the permission notice.
