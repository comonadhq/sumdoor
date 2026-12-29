# A first pass preserves the original

B19/S4 (#442) implements DS-372. ADR 0010 D4 covers this record.

- [criterion:EXTRACT-ACCESS] The service verifies the Space and path before it reads Vault. A refusal preserves the file and the `processing` row. Logs omit the input and answer.
- [criterion:EXTRACT-ROUTE] The fast model reads files and mail text inline. A statement or other document goes to the archive. Only a PDF can switch to text after a timeout. It can do so once.
- [criterion:EXTRACT-FIELDS] Pure rules convert decimal strings with the currency exponent. A missing exponent leaves amounts unknown. The synthetic replay must meet each field minimum in the reviewed profile.

The model follows one document. The Space and path can match or fail the check.
The file can be a PDF or another input. The exponent can be known or absent.
Each of the four classes can follow a read. The model allows refusal at each call.

The first pass leaves receipt and invoice persistence to S4b.
The negative run removes the ownership check. A read from another Space violates `OwnSpace`.

Tests cover the actual bytes, database predicates, Gateway options, rounding and replay scores.
The model omits concurrent writes, network timing and later passes.
Replay measures consistency. Live model accuracy requires a separate measurement.
