# Domain docs

How the engineering skills read this repo's domain documentation.

## Before exploring, read these

- `docs/product/glossary.md`, the glossary.
- `docs/product/domain/context-map.md`, the context map.
- The ADRs in `docs/adr/` that touch the area you are about to work in.

Where a skill names `CONTEXT.md` or `GLOSSARY.md`, it means `docs/product/glossary.md`.

Where a skill names `CONTEXT-MAP.md` or `GLOSSARY-MAP.md`, it means `docs/product/domain/context-map.md`.

If one of these files is missing, name it in your output. Do not work as if you read it.

## Use the glossary's vocabulary

Use the glossary's term when your output names a domain concept. This applies to an issue title, a refactor proposal, a hypothesis and a test name. Do not drift to a synonym the glossary avoids.

A concept that is missing from the glossary means you are inventing language the project does not use, or there is a real gap. Note the gap for `astack:domain-modeling`.

## Flag ADR conflicts

When your output contradicts an existing ADR, name the ADR and say why it is worth reopening. Never override it silently.

New ADRs follow the format of the ADRs already in `docs/adr/`.
