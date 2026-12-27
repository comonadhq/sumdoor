# Onboarding for B09/S8

Source: B09/S8, #332, DZ-77, DZ-99 and ADR 0006 D4.

- `[criterion:ONBOARDING-READ]` Each Door returns the same progress. Only Home country and Base currency determine required completion. Bank connections stay off in W1.
- `[criterion:ONBOARDING-CLIENT]` An active key or a renewable grant completes the AI client step. A revoked key alone does not.
- `[criterion:ONBOARDING-DISMISS]` Only a browser User can dismiss the checklist. The write changes only the caller and emits no Activity.
- `[criterion:ONBOARDING-SURFACE]` Home lists unfinished optional steps until dismissal. The first Account changes the Empty state from `no_data` to `none_yet`.

The model checks two Users and two caller kinds. Each read starts with one combination of the required fields, Account presence and client state.
The negative control dismisses both lists with one write. TLC must report a violation of `CallerOnly`.
The tests read the database through each Door. The browser tests verify the rendered copy.
