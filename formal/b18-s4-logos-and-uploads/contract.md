# B18/S4 Merchant logos

- `[criterion:B18-SOURCE]` A takedown keeps the name and hides all logos. Otherwise select the private image, approved image, Plaid image, browser request or monogram in that order.
- `[criterion:B18-PRIVATE]` Only the correct Space and Merchant can supply a private path. Sign each distinct path once for one hour. Match the replies by path.
- `[criterion:B18-DISPLAY]` Only the browser builds the Brandfetch URL. Use it only if no earlier source applies and the client ID and domain are valid. If any image fails, show initials without another request.
- `[criterion:B18-UPLOAD]` Before decode, reject files that exceed the byte, dimension or scan bounds. Reject unknown formats and animated WebP files. Remove the PNG colour profile before decode. Apply the orientation and return a WebP of at most 256 pixels per side without metadata.

The model follows one row and one upload. A private path can match, belong to another Space or be absent.
Storage can fail to sign the path. The one image that the browser selects can fail.
The negative control requests a private signature during a takedown.
