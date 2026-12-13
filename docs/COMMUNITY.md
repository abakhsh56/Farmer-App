# Community — the feature, its rules and its moderation

The Community tab is one public feed: any farmer can post, and a post does not
depend on where the reader is standing. It is the only screen in the app where the
user is the content, so it is the only screen with rules of conduct, a way to
report something, and a way to stop seeing somebody.

Groups are a different thing and live on the **Chat** tab: see §2a.

This file is the reviewable surface for all of that. **The rules themselves live in
code, not in this document**: `src/data/community-rules.ts` holds every limit, the
term filter, the report reasons, the guidelines, the ladder of consequences and the
terms. Change that file and the app changes with it, in both languages. This file
explains what the code does and why, so that whoever changes it knows what they are
changing.

---

## 1. Where it lives

| Concern | File |
|---|---|
| The rules, limits, term filter, report reasons, guideline and terms copy | `src/data/community-rules.ts` |
| Posts, replies, authors, topics, villages, filters, the seeded feed | `src/data/community.ts` |
| What may be published — pure functions returning a message key | `src/community/validate.ts` |
| Feed, threads, counts, moderation, the offline queue, the persistence codec | `src/community/store.ts` |
| Server rows → app rows, and the merge of the two | `src/community/adapt.ts` |
| The backend: feed, thread, publish, reply, like, report, block, media | `src/community/remote.ts` |
| Phone storage, hydration, the clock, draining the offline queue, syncing | `src/community/CommunityProvider.tsx` |
| Screen: feed, filter chips, states, sheets, the header actions | `src/screens/CommunityScreen.tsx` |
| Cards, threads, composer, stories, moderation sheets | `src/components/community/*` |
| Words, in both languages | `src/i18n/catalog.ts` (`community.*`, `time.*`) |
| Relative times ("2h", "1d") | `src/i18n/format.ts` → `formatRelativeTime` |

Two invariants hold across all of it, and both exist because breaking them produced
defects elsewhere in this app:

1. **Seeded words are message keys, never finished strings.** Post 1 is
   `community.post1`, so the whole feed — including twelve seeded replies — reads in
   Urdu after a language switch, not half in English.
2. **Numbers are counted, never drawn.** "12 replies" is twelve comment rows;
   "Expert answered" is derived from who actually answered; the like count is state.
   A number typed into a component is wrong the moment the thing it counts changes.

## 2. What a farmer can do — the flows

| Flow | Path | Notes |
|---|---|---|
| Read the feed | Community → feed | Newest first, under the chosen filter chip |
| Filter | All / Questions / Cotton | Each chip carries its own rule (see `FILTERS`) |
| Open a thread | Tap a post's text | Nested replies, two levels of indent |
| Ask a question | FAB → Question → topic + village → Post | Shows the "good question" tips |
| Share an update | FAB → Update → Post | Same composer, no tips |
| Reply | Thread → type → Reply | Replies carry photos and voice too |
| Answer a specific reply | Tap **Reply** on that reply | The box says who it is answering |
| Attach a photo or video | Camera icon | Type and size checked before it is accepted |
| Record a voice note | Mic icon (hidden if the device cannot) | Auto-stops after 60 s |
| Like | Heart on a card or in the thread | One tap, one like |
| Report | ⋯ → Report → reason | Reasons are a list, not a text box |
| Block somebody | ⋯ → Block {name} | Their posts leave the feed; the row says so and can be undone |
| Delete own content | ⋯ → Delete | Answered posts become tombstones |
| Add a story | The **Add** ring | 24 hours, then it expires on its own |
| Watch a story | Tap a ring | Marks it read; advances on its own after 5 s |
| Read the rules | The shield in the header | Rules, consequences and terms |
| Post anything public | The **+** in the header | One feed; no room to choose first |

There is no group chip row and no join/leave control on this tab. A farmer who
wants a smaller room makes one on the Chat tab.

## 2a. Groups, communities, broadcasts and channels — on the Chat tab

The **+** on the Chat tab opens the same doors WhatsApp puts behind its own plus:
**New group**, **New community**, **New broadcast**, **New channel**,
**Join a community or channel**, and the shop code this app needs in place of
linked devices.

| Kind | Who writes | Who can join | Where it shows |
|---|---|---|---|
| Group | Everyone in it | Nobody: it is made with chosen people | A row on the Chat list |
| Community | Everyone in it | Anyone, from the join list | The same row, labelled Community |
| Broadcast | Only the creator | Nobody: it is a list one person writes to | The same row, labelled Broadcast |
| Channel | Only the creator | Anyone, from the join list | The same row, labelled Channel |

A group is private; a community and a channel are public rooms, and **Join a
community or channel** is the list where a farmer finds them and joins without
anybody selecting them. A broadcast is **private one-to-many delivery**: it is made
with people the creator picks, and only the creator sends. It is not joinable, and
nobody can add themselves to it — which is what keeps it a different thing from a
channel, where anyone may follow.

| | Group | Community | Broadcast | Channel |
|---|---|---|---|---|
| Who may join | Nobody | Anyone | Nobody | Anyone |
| Who writes | Everyone | Everyone | Creator only | Creator only |
| The count reads | members | members | recipients | followers |

- **The room's page opens from its name in the thread header.** It says what kind
  of room it is, what that kind means, who is in it, and the way out. A joined room
  shows **Leave room**: the copy leaves this phone's list and the room returns to
  the join list, so leaving is not a refusal. A room this phone made shows **Delete
  room**, because there is nobody else to hand it to. Both ask once before they act.
- A joined room knows a number and no names, and the page says so instead of
  inventing a member list.
- **The assistant is an item in the bottom bar**, the last one, not a circle
  floating over the tabs. It leaves with the bar on every inner screen — a shop
  conversation, a room, a room's details, a pushed page — because those screens
  already have a Back button and a composer.
- **Leaving a room deletes the messages you wrote in it.** The confirm says so
  before the second press; the room then returns to the join list.

- The code is `src/chat/groups.ts` (pure state, codec, public rooms) and
  `src/chat/ChatProvider.tsx` (the live state). The sheets and the thread are
  `src/chat/NewChatSheets.tsx` and `src/chat/GroupThread.tsx`.
- **The people offered for a group are the ones who already posted in the
  community**, named the way the feed names them. A member can also be typed by
  name or phone. The app has no address book, and inventing contacts would put
  strangers into a farmer's group.
- A group and a community need a name and at least one member; both are checked in
  the sheet. A channel needs only a name: it has followers, not a list of people.
- **A channel has followers, not members**, and only its creator writes. Its header
  and its empty state say so instead of inviting a reply that cannot happen.
- **The join list is a fixture.** `PUBLIC_ROOMS` ships three rooms (a mandi rates
  channel, a wheat growers community and a pest alerts channel). They have no
  server behind them; joining copies one into this phone's list with the count it
  published. Nothing is fetched and nobody else joins.
- **A room lives on this phone.** There is no server group object yet, so a message
  written here does not reach another farmer's phone. The create sheet says so in
  one line. This is the largest gap in the feature; see §7.
- Groups are saved inside the **chat** document (`CHAT_STORAGE_VERSION`, now 2). A
  version 1 document is read with an empty group list, so an existing chat history
  survives the change.

## 3. Education: what the product teaches, and where

Moderation is the last resort; the first resort is teaching people how to be
answered. Four places do that, all driven by `community-rules.ts`:

- **The composer's tips** (`community.tip.1–3`, shown only when the kind is
  *Question*): name the crop and the village, attach a close photo of the leaf, say
  what you have already sprayed. This is what turns "my crop is sick" into a
  question somebody can answer.
- **The kind picker** — a *Question* and an *Update* are different things, and
  saying which one you are writing sets what the reader expects.
- **The topic and village chips**, so a post is labelled by the person who knows,
  not guessed by the reader.
- **The rules sheet** (shield in the header), readable *before* anything goes wrong,
  including what happens if a rule is broken.

## 4. Moderation

Three separate things, deliberately not merged:

**(a) What the product refuses to publish** — enforced on the device, in
`validate.ts`, before anything is stored. Every refusal names itself on screen.

| Rule | Limit | Where |
|---|---|---|
| Nothing empty | whitespace-only is empty | `checkEntry` |
| Length | post 500 · reply 300 · story 150 characters | `POST_MAX`, `COMMENT_MAX`, `STORY_MAX` |
| Disallowed terms | abuse and scam phrases, matched case-insensitively in three scripts | `BLOCKED_TERMS` |
| No repeats | the same text as one of your last three entries | `DUPLICATE_LOOKBACK` |
| Posting speed | 5 entries per minute | `RATE_LIMIT_COUNT`, `RATE_LIMIT_WINDOW_MS` |
| Attachment type | `image/*`, `video/*` only | `ALLOWED_MEDIA_PREFIXES` |
| Attachment size | 10 MB | `ATTACHMENT_MAX_BYTES` |
| Voice length | 60 s, enforced by stopping the recorder | `VOICE_MAX_MS` |

The order matters: what the farmer wrote is checked before how fast they are
writing, so a burst of bad posts is told what is wrong with the text rather than
told to slow down.

These checks run in the app, not in the database: a client that skips them can still
publish. The server's own limits are in the community migration, and they are the
guard against a modified client.

**(b) What the farmer can do about somebody else** — report, block, and nothing
else. A feed that lets a farmer punish another farmer decides who is right by who
is louder. Reporting sends a reason to the community service
(`community_report_target`), where it is recorded for review; the author is never
told who reported them (`community.report.body`). Blocking hides the author's posts
and leaves a row saying how many, with the unblock next to it — a block the user
cannot see or undo is indistinguishable from a bug. With a backend configured the
block is also stored against the party (`community_block_party`), so it holds on
another phone too.

**(c) The ladder of consequences** — written, not implemented, because the
enforcement belongs to whoever runs the service: first time the content is removed
and the reason given; repeated, a seven-day silence; serious or continuing
(threats, fraud, somebody else's phone number), loss of access and a criminal
matter goes to the police.

**What is deliberately absent:** no downvotes, no crowd-based hiding, no
"reporters decide" queue, no moderator role or review screen in the client. Reports
are rows the service keeps; nobody can review them inside this app yet — see §7.

## 5. Privacy and terms

The terms a farmer is shown (`community.terms.1–4`) state four things, and the code
keeps all four:

- Your name and village appear on your posts; **your phone number is never shown**
  (nothing in the model carries it).
- Anyone can see what you post, and a photo can carry where it was taken.
- Advice — including the Agri Expert's — is guidance, not a guarantee.
- Posts are saved on this phone and, when the farmer is signed in, shared with the
  community service. Clearing the app's data removes the copy on this phone, not
  what has already been shared.
- A group on the Chat tab is a separate room, and it is not part of this public
  feed. It must not be read as a private guarantee: it is saved on this phone only.

## 6. Data, storage and privacy of the device

- One document: the `community` collection in `usePersistentDocument`, owned by the
  account (or by the device before sign-in). It is a mirror on the phone, written on
  every change once the feed has loaded, and a document on the backend when the
  service is configured and the owner is a party uuid. The payload is versioned
  (`STORAGE_VERSION`, now 2).
- Persisted: posts, replies, stories, the block list and anything still waiting to
  be sent. **Not** persisted: the open thread, the filter and the drafts — a
  half-written question is session state, not something to find on the phone three
  days later.
- Reading it back is strict: anything that does not fully parse is refused whole and
  the feed is rebuilt from the seed. Half a feed — a post whose replies were dropped,
  a reply with no author — is worse than a known-good one, because the farmer cannot
  tell which half is missing. Expired stories are the only thing dropped quietly.
  Versions 1 and 2 are both read. Version 2 carried a group membership field; this
  build writes version 2 without it, and an older document's extra field is ignored
  rather than refused. The version number stays at 2 so a document already on a
  phone is neither rewritten nor thrown away.
- Attachments: a photo or voice note is uploaded to the private `community` bucket
  under the farmer's party id, and the post stores the object **path**, never a
  signed URL. The feed re-signs the paths it is about to draw in one request, for an
  hour. A path that cannot be signed draws the honest *"This attachment is not saved
  on this phone"* line rather than a broken image.
- A local `blob:` URL dies with the page. The store drops it on read, for the same
  reason: after a reload the card must not claim to hold a file it does not have.
- Object URLs are released when an attachment is removed or the box closes, so a
  farmer cannot run their phone out of memory by attaching videos all afternoon.

### The offline queue

A post or reply written with no network is saved on the phone with `pending: true`,
and its card says it is waiting. When the network returns, `CommunityProvider`
**publishes** every waiting row in the order it was written: `post` goes through
`gateway.publish` with the local id as its idempotency key, a reply through
`gateway.respond`. On success the local row is dropped and the server's own row
replaces it on the next read.

- A write made **online** that the server then refused is marked pending too, so it
  joins the same queue instead of looking delivered.
- A row is tried once per session; **refresh** clears that memory and tries again.
  Without that guard, a server that keeps refusing would be called in a loop.
- A photo picked before a reload cannot be recovered — its `blob:` URL died with the
  page. The words are still sent, and the card says the file is not on this phone.
- `flushPending` (which only clears the mark) is used **only** when there is no
  backend behind the feed, because there is nothing to send to. Clearing the mark
  instead of sending was a real defect: the words left the queue and never left the
  phone.

## 7. Honest gaps

- **A room is one phone's.** Groups, communities, broadcasts and channels on the
  Chat tab are saved locally. There is no group table, no membership row, no
  delivery to another phone and no room-only moderation. The three public rooms in
  the join list are fixtures, not a directory: nothing is fetched, and nobody else
  joins. A farmer can make, join and read their own rooms; nobody else receives them
  yet.
- **No review screen.** Reports and blocks reach the service, but no one can read,
  triage or act on a report from inside this app. The ladder in §4(c) is copy until
  somebody builds that queue with a named owner.
- **The term filter is a starter list.** Deliberately mild and short, because this
  file lives in a repository: a real deployment replaces `BLOCKED_TERMS` with a
  service, and the "first time / repeated / serious" ladder with a review queue.
- **The seeded content is a fixture.** Three posts, twenty-six replies, three
  stories, written to be plausible: a watering question with a nested argument, a
  leaf-curl case the expert answers first, and a harvest post. It stays under the
  server's rows, and it is the same for every farmer.
- **No editing.** A question edited after it has answers turns the answers into
  non-sequiturs, so the product offers deleting instead. Tombstones keep the
  conversation readable.
- **No notifications.** Nothing tells a farmer that somebody answered. There is no
  community function in `supabase/functions`, and no push is sent for a reply.
- **The server is optional.** Without `serviceConfig.supabase` configured, or for an
  account whose party id never arrived, every write stays on the phone and is marked
  *Waiting to send*. The feed then reads as one device's, which is what it is.

## 8. Changing things — recipes

| To do this | Change |
|---|---|
| Add or reword a rule | `RULES` in `community-rules.ts` + `community.rules.N.title/body` in both catalogs |
| Change a limit | the constant in `community-rules.ts`; `validate.test.ts` states the behaviour |
| Add a report reason | `REPORT_REASONS` + one `community.report.reason.*` key pair |
| Add a filter chip | one row in `FILTERS` in `community.ts`, with its `match` |
| Add a topic or a village | `TOPICS` / `PLACES` in `community.ts` + the label keys |
| Add a field to a post | the types in `community.ts`, then `revivePost` in `store.ts` (and bump `STORAGE_VERSION`) |
| Change what a story lives for | `STORY_LIFETIME_MS` |
| Make the feed show something else first | `visiblePosts` in `store.ts` |
| Change what a waiting row sends | `pendingEntries` in `store.ts` and the drain in `CommunityProvider.tsx` |
| Add a kind of group | `GroupKind` in `chat/groups.ts` + one label key pair in both catalogs |

Anything that changes the shape of the persisted payload **must** bump
`STORAGE_VERSION` and keep a read path for the version before it. A refused version
reseeds the feed, which is safe for a fixture but loses a farmer's own posts.
