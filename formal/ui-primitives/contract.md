# Financial primitive candidate contract

Source: B06/S1b, issue #213 contrast addendum, design-system sections 3 and 4.
Authority: ADR 0007 D1 to D5 and D7, ADR 0003 D1 and D2, ADR 0012 D5, ADR 0023 D2 and D3.
ADR 0010 D4 permits building integrated Proposed decisions.
The separate proof record preserves every authority byte and status.

The shared UI kernel owns financial presentation primitives. The Read aggregate owns one display state.
Money remains an exact safe integer in minor units, with explicit currency exponent and formatting locale.
The caller supplies translated labels. No catalogue or API infrastructure enters this slice.

Objects: AmountProps, formatted parts, Read values, rendered markup.
Arrows: formatAmount maps AmountProps to exact formatted parts; Amount maps props to markup; ReadValue maps Read to markup.
The pure carrier uses ordinary function application. No custom composition, functor, or monad is introduced.
Equality compares formatted strings and observable static markup for identical inputs.
The browser owns image loading and local failure state. No component performs financial I/O.
Tests witness currency precision, masking, exhaustive states, words, and image attributes.

The abstraction hides decimal placement, locale signs, accessible twins, and state selection.
Callers know the currency exponent, locale, value, and translated words.
Deleting these primitives would duplicate those rules in every financial screen.
An alternative using floating division was rejected because the largest safe integer loses minor digits.
A server gallery is deferred to S3. The external fixture imports these components directly.

The finite model covers seven states, three exponent classes, signed small amounts, and both mask choices.
Render computes visibility and displayed integer parts without modelling Intl punctuation or React DOM behavior.
ExactMoney and MissingDistinct relate those decisions to formatAmount and ReadValue.
StableUpdating protects the retained prior value. MaskPrivate protects its visible and accessible output.
No fairness or liveness claim applies. Browser behavior and composited contrast need separate controls.

[criterion:UI-money] Preserve exact minor digits, locale signs, exponent, and masked privacy.
[criterion:UI-states] Distinguish missing, partial, empty, loading, error, updating, and real zero.
[criterion:UI-words] Require a visible status word and retain severity tones.
[criterion:UI-logo] Load a plain bounded logo with a named fallback and refuse auth logos.

#### Formal claim

`formal/ui-primitives/Primitives.tla` checks selected finite render safety.
`formal/ui-primitives/Primitives.cfg` checks TypeOK, MissingDistinct, ExactMoney, StableUpdating, and MaskPrivate.
It also checks DetailAvailable, PopupFocus, FocusReturned, NoFormSubmission, and DetailIsolated.
Exponents are bounded to zero, two and three. Intl punctuation and full integer limits remain test obligations.
No authority record is amended by this evidence.

#### Category composition

`formatAmount` maps explicit `MoneyFormat` inputs to formatted parts without effects.
`ReadValue` maps `Read` inputs and deterministic render functions to observable markup without financial I/O.
Both use ordinary function application. No custom composition, functor or monad is claimed.
The pure carrier uses structural string equality and observable markup equality.
`packages/ui/src/components/amount.test.tsx` and `packages/ui/src/components/read.test.tsx` supply typed witnesses.

#### Implementation correspondence

`formatAmount` corresponds to Render's exact units and fractional remainder.
`ReadValue` corresponds to Render's HasValue predicate, updating retention and missing distinction.
`Amount` corresponds to Render's mask guard on visible and accessible output.
ReadDetails composes the existing kit and corresponds to FocusTrigger, OpenDetail, DismissDetail, and ReturnFocus.
ReadValue retains the separate Retry action.
The relation observes the protocol exposed by that composition, rather than claiming new event handlers in the pure projection.
Status words, logos, empty states and keyboard hints preserve those display distinctions through direct render controls.
`formal/ui-primitives/spec-drift.json` links every selected criterion to implementation controls.

#### Verification

Run the primitive tests and the logo lint, then the package style and contrast gates.
Run the change-proof check on this PR head.
Its named negative control prevents focus return and must violate FocusReturned.
Separate removal controls retain the missing-value and exact-fraction checks.
The unchanged positive model must pass again with identical state counts.


## Detail disclosure contract

Root cause: retry submitted its surrounding form because its button lacked an explicit type.
Root cause: native-title spans expose details only through hover because the spans have no keyboard interaction.
The design-system tooltip wording promises explanatory content. The selected interaction is a named, non-modal dialog disclosure.
This clarification does not claim literal Tooltip behavior or amend any authority record.
The same existing translated status word names its trigger and dialog.
A private ReadDetails helper owns the shared trigger, popup naming, viewport bounds, and focus policy.
Its readonly inputs derive from Pick<StatusChipProps, "word" | "variant"> and ReactNode children.
ReadValue retains all seven state projections, selects the exact reason or request identifier, and owns retry placement.
Both detail triggers use the existing ghost Button and uncontrolled non-modal Popover kit.
Enter, Space, or pointer activation opens the detail. Escape dismisses it and returns focus to its trigger.
Popup focus remains visible. Long content wraps within available viewport bounds and scrolls vertically when needed.
Detail activation does not submit a surrounding form or invoke retry. The retry action remains separate and uses an explicit non-submit button type.
Public props, translated caller inputs, money formatting, masking, and state distinctions remain unchanged.
The pure ReadValue arrow constructs JSX. The existing Popover kit owns browser event, focus, and layout effects.
No new dependency, public abstraction, route, or catalogue is introduced.

[criterion:UI-details] Reach each named detail through keyboard or pointer activation, then dismiss it with focus return and no form submission.
The selected finite detail protocol distinguishes closed, open, dismiss, and returned-focus states.
It applies only to not_available and error. Other read states have no detail disclosure.
The model abstracts DOM focus and kit behavior into protocol transitions.
Actual browser controls must establish their implementation correspondence.
Screen-reader, physical touch, runtime reduced-motion, and full accessibility checks remain outside this bounded claim.
