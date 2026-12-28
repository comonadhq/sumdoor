# B18/S2 Merchant resolution

- `[criterion:B18-PURE]` The package takes all candidates from its caller. The import check must refuse a database client.
- `[criterion:B18-NAMES]` Keep the original descriptor. Remove payment and branch details from the display name. Fold case and Latin accents for comparison.
- `[criterion:B18-FILTER]` Require an approved Merchant. Refuse inactive aliases, foreign Spaces and Space rules without a Provider. Only global aliases can use a regular expression. Reject a conflict with the Provider, country, MCC or sign.
- `[criterion:B18-ORDER]` Respect a User assignment first. Try the Provider entity ID, exact text, normalised text, a regular expression, a prefix and trigram similarity in order. Prefer an equivalent Space alias. Return the Merchant ID, source, confidence and any alias ID.
- `[criterion:B18-FALLBACK]` Return the tidy descriptor and monogram if no candidate qualifies or two Merchants have similar scores. Leave the Merchant ID and confidence empty.

The model compares up to two matches at a time. Tiers 0 through 6 follow the order above. Tier 7 represents the descriptor.
The status field groups reasons to refuse a candidate. The tests distinguish these reasons and compare the scores with DS-362.

The mutation admits a foreign Space. The import check has a separate control with a database client.
