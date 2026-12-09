# Creative Studio: Where Data Actually Lives

**Comparing the original REST API document against the pzdb-based approach**

This document answers one question for every piece of data the Creative Studio editor touches: *where does it get stored, in each of the two designs?*

- **Old document** = the 26-endpoint REST API contract (Website → Page → Section → Element, each with its own CRUD + reorder endpoints, backed by a traditional server database).
- **pzdb approach** = storing the same data as documents in pzdb, the offline-first client store already built and tested in przma-web (see `src/lib/pzdb/`), syncing to a minimal real backend only where that's unavoidable.

---

## 1. The full map, at a glance

| Data | Old document's storage | pzdb approach's storage | Same or different? |
|---|---|---|---|
| Website (name, slug, status) | Server database, via `POST/GET/PATCH/DELETE /websites` | A pzdb document, `type: "Website"`, written locally via `writeDocument()` | **Different** — moves from server-first to local-first |
| Page (name, slug, order) | Server database, via `/websites/:id/pages` | A pzdb document, `type: "Page"`, referencing its website by ID | **Different** |
| Section (navbar, hero, etc. + props) | Server database, via `/pages/:id/sections` | A pzdb document, `type` = component name, referencing its page by ID | **Different** |
| Element (logo, link, button + props) | Server database, via `/sections/:id/elements` | A pzdb document, `type` = element type, referencing its section by ID | **Different** |
| Section/Element ordering | A stored `order` field, updated via dedicated `PATCH .../order` endpoints (whole array replaced atomically) | A **fractional** `order` field (e.g. `2.5`), updated on just the one moved item via a normal document write — no endpoint at all | **Different** — goes to zero endpoints, not just fewer (see §2) |
| Component default styling (e.g. "buttons are 16px by default") | Not addressed as data — implied to live in a schema definition | Plain TypeScript object in the frontend codebase, never sent to storage at all | **Same in spirit** — both agree this shouldn't be per-user data |
| Property validation ("is `bananaColor` a real property?") | A backend validation layer, checked before accepting a `PATCH` | A function in the editor's own code, checked before calling `writeDocument()`, ideally re-checked again wherever data reaches a real server | **Different location, same idea** |
| Images / uploaded files | Not fully specified — a future `Media` resource, files implied to live in object storage | Same conclusion: **not** stored in pzdb. Object storage (Tigris/MinIO), pzdb only holds a small reference (`url`, `size`, `mediaType`) | **Same** — both keep files out of the main data store |
| Published, live website | A future `POST /pages/:id/publish`, rendered from server-held draft data | A future `POST /pages/:id/publish`, rendered from the pzdb draft once it's synced to the server | **Same requirement** — publishing always needs a real server |
| Contact form submissions | A future `POST /forms/:id/submissions`, stored server-side | Same — stored server-side, because it's an event from a visitor with no pzdb/OPFS of their own | **Same** |
| "List all my websites" | `GET /websites`, a server database query | A small real server endpoint — the one case pzdb doesn't fit, since pzdb organizes data *within* one vault, not *across* a user's vaults | **Same** — both need this to be real and server-side |
| Who's allowed to edit what | Checked on every one of the 17+ CRUD endpoints individually | Checked in exactly one place: wherever a pzdb sync push reaches the real server | **Different** — same guarantee, fewer checkpoints |

---

## 2. Section by section

### Website, Page, Section, Element — the 17 endpoints that disappear

In the old document, every create/edit/delete/reorder action for these four resource types is its own server round trip, validated and persisted in a database on every call.

In the pzdb approach, all four are just documents. The *only* difference between a Website and a button Element is the value of a `type` field and what's inside `body`. One already-tested function (see `src/lib/pzdb/pzdb-resolver.ts`) handles all of them:

```js
// A website
await pzdb.resolver.writeDocument('pzdb://user_123/websites', 'website_001', {
  type: 'Website', name: 'Jothi Club', status: 'draft'
})

// A navbar section
await pzdb.resolver.writeDocument('pzdb://user_123/sections', 'section_navbar', {
  type: 'navbar', pageId: 'page_home', order: 1, backgroundColor: '#ffffff'
})

// A logo element
await pzdb.resolver.writeDocument('pzdb://user_123/elements', 'element_logo', {
  type: 'text', sectionId: 'section_navbar', order: 1, text: 'Jothi Club'
})
```

Reading, editing, deleting, and reordering all reuse this same handful of functions — nothing new to build, and everything already saved locally, instantly, without needing the network.

### Component defaults and property validation

Both documents actually agree here in principle: default styling shouldn't be saved per-user, and only real, expected properties should be accepted. The old document proposes a backend schema for this. In the pzdb approach, defaults live as a plain object in the editor's own code (never touching storage at all), and validation is a small function run before saving — checked again wherever data eventually reaches a real server, since a browser can always be bypassed.

### Images and files

Neither design stores files inside the main data store. A logo or gallery photo goes to object storage (Tigris/MinIO); what actually gets saved alongside the website/page/section data is just a small pointer:

```json
{ "type": "image", "url": "https://bucket.tigris.dev/files/abc123", "size": 204800 }
```

This needs 3 small server endpoints either way — upload, fetch, delete — shared across every image anywhere in the builder.

### Publishing

This is the one place both designs fully agree, and where pzdb genuinely can't take over: a published website has to be visible to random visitors who've never opened przma and have no local device data at all. That means "publish" is always a real server operation — taking whatever's in the current draft and turning it into something a browser can be served without needing pzdb or OPFS.

### Form submissions

Designing a form (its fields, labels, layout) is just editor content — no different from a navbar link. But a visitor actually *submitting* that form is a real-world event, not an edit, and has to be received and stored by a real server endpoint.

### "List all my websites"

The one deliberate exception. pzdb is built to hold everything *inside* one vault (one website) well — it isn't the right tool for "which vaults does this person even have," which is closer to an account fact than website content. This stays a small, ordinary server endpoint.

### Ordering — the one item that goes to zero, not just "fewer"

Unlike media/publish/forms (which stay real endpoints no matter what), the two reorder endpoints below disappear completely, with no smaller replacement:

```
PATCH /api/v1/pages/:pageId/sections/order
PATCH /api/v1/pages/:pageId/sections/:sectionId/elements/order
```

`order` becomes a normal field inside a section's or element's own `props`, and reordering is just a regular `writeDocument()` call on the single item that moved:

```js
await pzdb.resolver.writeDocument('pzdb://user/elements', 'element_about', {
  ...existingProps, order: 2.5   // moved between "home" (2) and "contact" (3)
})
```

**Use fractional values, not integers.** If `order` were plain 1, 2, 3..., moving one item would force rewriting every sibling's number too — several separate writes for a single drag-and-drop, with a window where a partial sync leaves the order briefly inconsistent across devices. A fractional value (`2.5`) lets exactly one row change, no cascading updates, no partial-write window. This is the same "fractional indexing" technique used by Notion, Trello, and Figma for drag-and-drop ordering, and it fits pzdb's one-document-per-write model naturally in a way a literal array-of-IDs never would.

*Known maintenance cost:* many repeated inserts between the same two neighbors eventually produce long decimal values — needs an occasional rebalancing pass (rewriting siblings back to round numbers), same category of upkeep the old design's own concurrency notes (§21-22) already anticipated needing *some* real design attention here.

---

## 3. The final count

| | Old document | pzdb approach |
|---|---|---|
| Website/Page/Section/Element CRUD + reorder | 17 endpoints | 0 — client-side function calls |
| Property validation | A backend layer | Code-level check, not an API |
| Media | 3 endpoints | 3 endpoints (unchanged, unavoidable) |
| Publishing | 1-2 endpoints | 1-2 endpoints (unchanged, unavoidable) |
| Form submissions | 1 endpoint | 1 endpoint (unchanged, unavoidable) |
| List websites | 1 endpoint | 1 endpoint (unchanged, the one exception) |
| **Total server endpoints** | **~26** | **~6-7**, plus the generic pzdb sync endpoints (`_revs_diff` / `_bulk_docs` / `_changes`) already needed regardless of Creative Studio |

The underlying principle in the old document — *"reuse one generic resource instead of building a new API per component"* — is the right principle. pzdb is simply that same principle, already built, already tested, and taken one step further: generic enough to need almost no server at all for the editing experience itself.
