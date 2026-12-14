# API pagination policy

This policy defines the shared pagination rules for Aaraj collection APIs. The
frontend may choose a smaller page size for a specific interaction, but it
must use the same API contract and cannot enforce server limits or permissions.

## Shared page-size policy

- `limit` is optional and defaults to 20 for shared paginated collections. The
  public product grid has a separate grid-specific default.
- The API accepts `limit` values from 1 through 100. Values outside that range
  are rejected as invalid requests.
- Collection services enforce the requested limit in the database query and
  fetch at most one additional row to determine whether another page exists.
- Offset-paginated responses return their effective `limit` and `offset`,
  along with `hasMore` and `nextOffset`, so clients navigate from API metadata.
- These values are Aaraj's shared policy, not universal values prescribed by a
  standards body. The 20-row default applies consistently to data tables, and
  the maximum of 100 remains the shared resource bound.

The Zod schemas and constants live in `packages/contracts/src/common/pagination.ts`.
Feature contracts compose those shared schemas rather than redefining limits.

## Continuation strategies

Each list contract uses the continuation mechanism suited to that collection:

- The storefront banner asset picker uses a cursor and keeps its dedicated
  50-asset page bound; it is separate from the 20-row data-table default.
- Product and size-guide administration currently use `limit` and `offset`,
  returning the effective `limit` and `offset` with named collections,
  `hasMore`, and `nextOffset`. Their query
  order must remain deterministic and unique. The current maximum offset is
  100,000; reaching that boundary is reported to the caller rather than
  silently presented as the end of the collection. This ceiling is inherited
  from the earlier contract and has not been validated against production-scale
  query plans.
- Category forms and selectors receive the complete category tree; the API
  enforces the existing 500-category cap. The category management directory
  uses a separate server-filtered, offset-paginated view with the shared
  metadata contract. Keep full-tree reads for hierarchy choices and form
  relationships. Review their query and payload costs before increasing the
  category cap.
- The audit log uses `limit` and a cursor, returning `events` and
  `nextCursor`. The token is encrypted and authenticated, expires after three
  days, and binds the continuation point to the list filters. Its encryption
  key is derived from `BETTER_AUTH_SECRET`, so rotating that secret invalidates
  outstanding cursors. The API must authorize each request independently of
  the cursor.

Offset pagination supports direct page URLs and previous/next navigation, but
deep offsets can require PostgreSQL to compute many skipped rows. Treat the
current offset ceiling as provisional until it has realistic query-plan and
load measurements; do not raise it without that evidence. For new, high-volume
append-heavy collections such as orders and audit events, prefer a stable
keyset cursor from the initial API contract. Migrate existing product or
size-guide lists only if representative load tests, expected collection size,
or real deep-page usage justify the added cursor contract. A cursor must not
encode authorization.

Catalog REST endpoints are served under `/api/v1`; first-party workspace
clients use that version. Before deployment, check whether any separately
deployed consumer still depends on the former unversioned paths or array
response. Migrate such consumers or define a bounded compatibility period;
do not assume the route change is invisible to them.

## Storefront product grids

The homepage starts with 10 new arrivals. Shop, search, categories and New
Arrivals default to 24 products. The first batch and the next page link are
server-rendered. Each direct page has its own offset URL. Scrolling appends
results in place without adding a history entry per batch. Back can restore
the accumulated cards while Next.js retains that page. Reloading starts
from the offset in the URL.

The grid observes the load link with a 400 px bottom margin to start fetching
before the last row leaves the screen. It requests once per intersection
and uses the API's next offset, even if products moved between pages. The
same link supports keyboard loading, retries and ordinary page navigation
without JavaScript. Product links opt out of automatic route prefetching.

- [Next.js guidance for large lists of links](https://nextjs.org/docs/app/guides/prefetching#preventing-too-many-prefetches)
- [Next.js Link navigation](https://nextjs.org/docs/app/api-reference/components/link#onnavigate)
- [Intersection Observer API](https://developer.mozilla.org/en-US/docs/Web/API/Intersection_Observer_API)
- [Google Search guidance on incremental loading](https://developers.google.com/search/docs/specialty/ecommerce/pagination-and-incremental-page-loading)

## Frontend responsibilities

- Keep the requested `limit` and continuation value in the URL when users
  navigate, so reloads and browser history preserve the page.
- Render controls from API continuation metadata; do not infer that the API
  returned the whole collection from a short sample or request the maximum to
  simulate “fetch all.”
- Treat query-string values as untrusted input and validate them before making
  an API request. The API repeats validation and remains authoritative.
- Apply filtering and sorting before pagination on the server. If sortable
  columns are introduced, map an explicit contract enum to known database
  expressions; never interpolate a client-provided column name or sort only the
  currently visible page.
- Preserve staff authorization on every page request.

The numeric examples in vendor guidance are examples, not mandatory values.
Microsoft recommends bounded `limit`/`offset` pages and documented defaults;
OWASP recommends limiting records returned per request. Google AIP-158 uses a
page-token pattern and requires opaque tokens. PostgreSQL requires a unique
ordering for predictable offset pages and warns that deep offsets can be
inefficient. Next.js supports loading server-side filtered, paginated, and
sorted data from the Page `searchParams` prop. Aaraj follows the shared limits
above while using offsets for current catalog administration and a cursor for
the audit stream.

References: [Next.js Page convention](https://nextjs.org/docs/app/api-reference/file-conventions/page), [Microsoft REST API design](https://learn.microsoft.com/en-us/azure/architecture/best-practices/api-design), [OWASP API4:2023](https://api-security.owasp.org/editions/2023/en/0xa4-unrestricted-resource-consumption/), [Google AIP-158](https://google.aip.dev/158), and [PostgreSQL `LIMIT` and `OFFSET`](https://www.postgresql.org/docs/current/queries-limit.html).
