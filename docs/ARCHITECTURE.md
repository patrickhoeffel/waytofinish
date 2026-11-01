# Weftotum architecture

Weftotum ("weave the whole") is a personal, agentic task manager. The task list is the center of the
app. A swarm of agents reads the user's messages, calendars, tickets and feeds through MCP, weaves what
it finds into a knowledge graph of the user's commitments, and acts on the user's behalf under an
explicit trust policy.

## Decisions (2026-10-04)

| Area | Decision | Why |
| --- | --- | --- |
| Repo | pnpm workspaces + Turborepo monorepo | one toolchain, shared types end to end |
| Backend | TypeScript on Node (Hono) | embeds in the desktop shell; same language as every front end |
| Jobs | Temporal | durable retries, long waits, human-in-the-loop pauses |
| Database | Postgres (server) and PGlite (embedded) through Drizzle | one schema serves cloud and local mode |
| Web | React + Vite | |
| Mobile | React Native (Expo) | shares API client, contracts, state and tokens with web; components are native |
| Desktop | Electron shell over the web build | cloud shell ships first; local mode designed in from day one |
| Integrations | MCP | actions and on-demand reads; ingestion is Temporal polling the same servers |
| Identity | Firebase Auth (cloud); fixed single user (local) | self-registration for free; first matching email becomes superuser |
| Tests | Playwright (web, desktop), Maestro (mobile) | |
| Tenancy | one person = one tenant | personal app; business licences attach to individuals |

## Packages

```
apps/web         Vite + React. Tasks (home) and one Settings page.
apps/admin       Vite + React, web only, superuser only. Users, activity, connector fleet. Links out to CI and deploys.
apps/mobile      Expo + React Native. Same ApiClient and contracts as web.
apps/desktop     Electron. cloud mode loads the hosted web app; local mode runs the API in-process on PGlite.
apps/api         Hono. `createApp()` is a library; `server.ts` mounts it for cloud mode.
apps/worker      Temporal worker. Workflows: pollConnector (ingestion), performAction (trust gate).
packages/schema  Drizzle tables + zod contracts. The single source of truth for shapes.
packages/db      createDb({mode:'postgres'|'pglite'}). Migrations.
packages/graph   Commitments graph queries, always scoped to one user.
packages/mcp     Catalog, MCP client, credential vault, tool policy.
packages/agents  Agent interface and the extractor (placeholder until model calls are added).
packages/ui-core Typed ApiClient and design tokens shared by every front end.
packages/ui-web  Firebase sign-in, AuthGate and base styles shared by web and admin.
e2e              Playwright, runs the web app against the API in local mode (no external services).
```

Database libraries (`drizzle-orm`, `pg`, `@electric-sql/pglite`) live in the root `package.json` on
purpose. Drizzle's types break when two copies exist, and pnpm will make two copies if peers differ.

## The graph

Nodes are typed by `kind` (open vocabulary; natively understood kinds are in `NodeKind`):
`commitment`, `event`, `person`, `organization`, `project`, `message`, `document`, `place`, `topic`.

A **commitment** is a node plus a `commitments` row carrying status, due/start/end, priority and
who it is owed to. Status is `proposed` when an agent extracted it and the user has not yet accepted it.

Edges carry a `relation` (open vocabulary; natively understood relations are in `Relation`):

| from | relation | to | meaning |
| --- | --- | --- | --- |
| commitment | owed_to | person | I promised this to them |
| commitment | requested_by | person | they asked me for it |
| commitment | assigned_to | person | delegated; I am waiting on them |
| commitment, event | part_of | project | |
| commitment | blocks | commitment | |
| commitment | scheduled_as | event | the time I blocked to do it |
| commitment | prepares_for | event | prep for a meeting |
| commitment | follows_up | event, message | produced by that meeting or thread |
| person | attends | event | |
| person | works_at | organization | |
| event, organization | located_at | place | |
| any | mentioned_in | message, document | where the agent saw it |
| message, document | about | topic, project, person | |
| document | attached_to | message, event | |
| any | derived_from | any | the agent inferred this from that |

`sources` records provenance: which MCP server and which upstream id each node came from, with the
raw payload for re-processing. Ingestion de-duplicates on (server, externalId) before extracting.

## The three-column interface

| Column | Width | What it shows |
| --- | --- | --- |
| Sources | 30% | Everything the agents read, grouped by **system** (each connected account), **people** (senders), or **project**. Selecting a group filters the task list; selecting a message opens its conversation in the workspace. |
| To do | 40% | The prioritized to-do list, one verb per row (see **The to-do list** below), then a collapsible **Completed today** list with Uncomplete. Tasks are edited inline from the row rail. |
| Workspace | 30% | **Task** mode shows where the selected task is headed (who it is for, waiting on, project, channel), the evidence quote, the live source conversation, and a reply box. **Chat** mode talks with the agent. An action bar under the Workspace finishes the selected item. |

Dispositions on the rail depend on the task: Accept and Dismiss for proposals; Mark complete;
Move to later (in 3 hours, tomorrow morning, next week); Open in source app; Reply here; Generate
proposed response; Begin task (a 25-minute Pomodoro, then a 5-minute break, marking the task in
progress); Edit. Show results will appear for task types that produce results, such as research.

**Data behind it.** Every ingested item is a `message` node, one per conversation thread, linked to
its sender (`sent_by`) and to the commitments found in it (`mentioned_in`). The extractor also names a
project, deal or team; those become `project` nodes linked by `part_of`, and known project names are
passed back to the extractor so it reuses them.

**Replies.** Conversations are fetched live from Gmail and Chat. Replies are user actions: the reply
box sends only after Send and a confirmation, threaded into the original conversation, and each send
is audited. Gmail replies go to the last sender (not reply-all). Generate drafts a reply with Claude
into the box; it never sends. These use the products' REST APIs while the Workspace MCP servers are
preview-gated; Gmail's MCP server has no send tool, only drafts.

**Calendar strip.** A horizontally scrolling timeline spans the top of the page in Day or Week view,
with Previous, Today and Next, a current-time line, and a diamond for every task due in the window
(click to open the task). Events come live from every connected Google Calendar account, read-only,
de-duplicated when the same meeting sits on several calendars; declined and cancelled events are
hidden, unanswered invites are dashed. Clicking an event shows time, place, people, the video link,
and a link to Google Calendar. The strip collapses and remembers it.

**Month view.** The calendar button beside the date opens a month at a glance
(`MonthPicker.tsx`). It shows six weeks starting on Monday, as Week view does, with today circled and
the day on screen outlined. Each day has a dot per event (up to three) and a square when a task is
due. The hovered or focused day's events and due tasks are listed underneath. Picking a day moves
the strip and the task list to it.

On the keyboard, the arrow keys move by day and week, Page Up and Page Down by month, Enter picks,
and Escape closes.

**Meetings.** Calendar sync (with the timed sync, below, or the Sync button; no model calls) stores each
event from yesterday through two weeks out as an `event` node. Every timed event you have not declined
becomes its own meeting task, linked `scheduled_as`; it moves when the meeting moves, is renamed with it
unless you retitled it, is dropped if the meeting disappears, and moves to Completed when it ends.
Prep and follow-ups are separate tasks linked `prepares_for` / `follows_up` to the same event, due 30
minutes before and a day after by default. The task list nests them under their meeting; the workspace
shows the meeting with its prep and follow-ups. The strip draws from the stored events (instant) and
only asks Google for weeks outside the synced range.

**Meeting agents.** The meeting-prep agent (`MeetingPrepAgent`, the prep model, Claude Sonnet 5.5 at medium effort by default, no tools,
invite text framed as data) looks once at each upcoming meeting during calendar sync and proposes up
to three prep tasks only when the meeting warrants them; most get none. It reads the title, time,
attendees (and how many are external), organizer, recurrence and description. Suggestions arrive as
proposed prep tasks due before the meeting. The meeting follow-up agent takes a pasted transcript,
notes or instructions (`POST /api/workspace/tasks/:id/followups-from-notes`), runs the commitment
extractor over it, and proposes follow-ups linked to the meeting and to the people involved. When
Meet transcripts and recordings are reachable (Drive), they feed the same path automatically.

**Time zones.** Every time on screen is shown in one display zone, labelled (e.g. "1:00–1:30 PM MDT").
The header picker defaults to Auto, which follows the device so the schedule reads in the zone you are
in while travelling; a fixed zone can be pinned. Days, the period filter, the strip, the date editor and
"Move to later" all use it. The zone is also saved on the user, so extraction resolves "Friday EOD"
there.

**Follow-ups on messages.** Any email thread or chat message can carry follow-up tasks: "Add
follow-up task" (title prefilled, Later today / Tomorrow morning / Next week / No date or a picked
time) and "Find tasks in this thread" (the extractor re-reads the whole thread and proposes what was
missed, skipping titles already there). They link `mentioned_in` and `follows_up` to the message, so
Reply here and Open in source work from the task, the row shows "re: <subject>", and the workspace
lists every task from the message.

**Event context (automatic).** After every mail, chat and calendar sync, messages are scored against
meetings from 12 days back to 3 weeks ahead (`packages/graph/src/context.ts`). Evidence: the sender is
invited (weak for colleagues on big meetings), a title word in the subject (full) or body (half), a
title word embedded in the sender's address or domain (cyndy**hhlm**@), an acronym spelled out ("His
Healing Light Ministries" → HHLM), a matching tag, the meeting's weekday mentioned, and, once other
material from the same sender is linked, coherence. Years, your own name and organisation, words shared
by three or more meeting series, role mailboxes (board@) and calendar notices count for little or
nothing. A message links automatically only to its single best meeting (the nearest instance for a
series), at score 4 or more and clearly ahead of any other meeting; 2–4 is a suggestion. Automatic
links show their reason with Keep and Undo; Undo is remembered so it never comes back. Works for
meetings with no invite or attendees.

**Messages linked to meetings.** An email thread or chat message can be linked to a meeting
(`about`, message -> event), from either side: "Link messages…" on the meeting (searchable, likely
ones first: from attendees, or sharing words with the title) or "Link to meeting" on the message
(likely meetings first, then upcoming). Linked messages are listed on the meeting and open in its
workspace for reading and replying. The picker also searches Gmail itself (every connected account,
all mail, Gmail query syntax), so threads older than the sync window can be linked; picking one
brings it into Weftotum first.

**Deleting.** Any task can be deleted after an inline confirmation. A meeting takes its prep and
follow-ups with it and the event is marked dismissed, so sync never recreates it. Only meetings on
calendars you own become tasks; calendars others share with you show on the strip, drawn lighter. The
same meeting seen through two connected accounts gets one task.

Narrow screens (under 1024px) show one column at a time with tabs.

### Filtering the task list

The Commitments header holds a filter box. Press "/" to focus it and Esc to clear it. Every term must
match, quoted phrases stay together, and case and accents are ignored. A term can match the title,
notes, source, project, meeting, the message the task came from, or a checklist item. A meeting stays
when any of its prep or follow-ups match, and filtering opens collapsed meetings. While a filter is set, the
list searches every day, not just the strip's period. Matches are grouped as Overdue, each day from
today on, and No date, and completed tasks from any day match too. Clearing the filter returns to the
period. The API returns up to 1000 open and 1000 completed tasks, so the search runs in the browser.

## The to-do list

The home screen (`/`) keeps three columns, and each column has one job:

| Column | Job |
| --- | --- |
| Sources (left) | Where things come from, with the Taskboard switcher at the top. Picking a source or a group filters the center, and a "From …" chip clears it. |
| To do (center) | The prioritized to-do list, and only that. Every row is a verb. No raw messages or events appear here. |
| Workspace (right) | The work surface for the selected item, never a list. An action bar under it finishes the item. Selection then moves to the next row, and an Undo toast appears. |

`GET /api/todo?board=…&source=…` (`Graph.todo`, `packages/graph/src/todo-view.ts`) collects the same
facts the lane scorer uses (`focus.ts`, `focus-lanes.ts`). It then turns them into to-do items through
pure rules in `packages/graph/src/todo.ts` (`buildTodo`, unit-tested). There are no model calls.

**Verbs:** Read, Reply, Do, Prepare, Attend and Nudge.

**Rules**
- **One item per thread, or none.** A thread that needs a reply is one Reply. That covers reading it
  ("read+reply"), with the why "{name} is waiting {time}". A thread worth reading with nothing to answer is
  one Read. Glance and skip threads make no item. If a thread already has open tasks, the tasks stand
  for it. It also gets a Reply only when it still needs one and no task is already about replying.
- **Tasks:**
  - **Prepare or Do:** an open task is Prepare when it's prep, and Do otherwise.
  - **Suggestions:** suggested tasks show a "Suggested" chip and sort after accepted ones. Their actions
    are Accept and Dismiss.
- **Meetings:** a meeting that hasn't ended and starts by tomorrow is Attend, with Join when it has a
  link. Light prep folds into it as "Prep for and attend …" ("prep+attend"). Prep is light when it's
  reading, reviewing or a checklist, and wasn't typed by you. Heavier prep stays its own Prepare row.
- **Owed to you:** a task someone owes you is a Nudge when it's overdue (Today). Otherwise it's
  "Waiting on {name}" under Waiting, which is collapsed.
- **Groups and order:**
  - **Now:** items in the Now lane, plus meetings in progress or within 2 hours.
  - **Today:** due or overdue today, today's reads and today's meetings.
  - **Later:** the rest.
  - **Waiting:** things owed to you that aren't due yet.
  - **Within a group:** accepted before suggested, then by urgency, importance and time.

**Finishing an item.** The bar's buttons depend on the verb:

| Verb | Buttons |
| --- | --- |
| Read | Done reading, Make a task |
| Reply | Send in the composer, or No reply needed |
| Attend | Join, Done |
| Nudge | Draft a nudge, Done |
| Do, Prepare | Done, Later |

- **API:** `POST /api/todo/items/:id/handle` with `{ as: read | no_reply | done }`, and
  `POST /api/todo/items/:id/undo`. Both are audited.
- **Threads:** a handled thread stores `handledAt` and `handledAs` on its message node. Sending a reply
  from the Workspace marks it `replied`. A newer message on the thread reopens it.
- **Tasks and meetings:** these are set to done. The previous status is kept so Undo can restore it.
- **Keyboard:** ↑ ↓ or j k move through the list, and Enter opens an item.
- **Phones:** finishing an item returns to the list.

**Finished.** When no Read, Reply or due Nudge is left in the current lens, the list says "Your inbox
is finished. Every reply is sent. Now you can relax." It also shows the catch-up measure: threads
cleared today and the median time they waited.

**Taskboards** are lenses over the one graph, not silos. One Gmail account or calendar often feeds
several boards.
- **What a board holds:** a name, a colour (a group palette slot, so Color strength applies), an order
  and rules.
  - **Include rules:** sources, either a whole connection (`conn:<id>`) or a single queue (a mail account,
    a chat space, a calendar, direct messages, "Typed by you"), plus tags, projects and people.
  - **Exclude rules:** the same kinds, for example Home excludes work senders.
- **Matching:** an item is on a board if it matches any include and no exclude
  (`packages/graph/src/taskboard-rules.ts`, unit-tested). A board with no includes shows nothing yet.
  Matching uses everything about the item:
  - **Sources:** its connection and queue.
  - **Tags:** its thread's tags, or the task's own tags.
  - **Projects:** the task's project, or the projects of a thread's tasks.
  - **People:** the sender, or the person a task is owed to or by.
- **Unsorted:** items on no board go to the built-in Unsorted lens, which can't be deleted.
- **Typed tasks:** a task typed on a board joins it through the board's first included project, else its
  first included tag.
- **Storage and API:** boards are stored in `taskboards` (migration 0007), with `rules` and `settings`
  as jsonb.
  - **Routes:** `GET/POST /api/taskboards`, `PATCH/DELETE /api/taskboards/:id`,
    `GET /api/taskboards/options`, `POST /api/taskboards/preview` (the editor's live count of to-do items)
    and `POST /api/taskboards/:id/tasks`.
  - **The lens:** `GET /api/todo?board=all|unsorted|<id>` returns the board counts and, on a board, the
    message and task ids in the lens. The Sources column uses those ids to narrow itself to match.
- **Interface:** the switcher sits at the top of the Sources column. On first run it offers Work, PTA and
  Home starters. The editor is a drawer. The last board used is remembered in this browser.

The earlier `/focus` prototype (the source ring, action lanes, squelch dials and Focus Overlay) is gone.
`/focus` now redirects to `/`.

**Not built yet** (the seams are in place):
- **Pre-written drafts:** Reply items should open with a draft ready to send. Today, Generate in the
  Workspace writes one on request.
- **Mark read in Gmail:** handling a thread doesn't change Gmail yet. That needs the `gmail.modify`
  scope. The hook is `Todo.markThreadHandled`.
- **AI scoring:** no model decides the uncertain cases, such as whether a thread needs a reply.
- **More sources:** Slack, Teams and RSS.

### Rescheduling by dragging

Drag a Do, Prepare or Nudge row by its grip (the dots on its left; the rest of the row stays a plain
click) onto a group to give it that group's date. While a drag is in progress, a bar of every place
it can go floats over the top of the list, so nothing in the list moves under the pointer. Rows that
don't move by date (threads, meetings) keep the grip's space empty, so titles stay aligned.

| Drop on | New due date |
| --- | --- |
| Today | Today at the task's own time. If that's passed, 5 PM. If that's passed too, the next full hour |
| Tomorrow | Tomorrow at the task's own time, or 5 PM if it has none |
| This Week / Next Week | Friday of that week at 5 PM |
| Upcoming | The Monday after the week group, 9 AM |
| Later | No date |

On the keyboard, **T** moves the selected task to tomorrow and **W** pushes it a week later, keeping
its time. Every move shows a toast with Undo. Now and Waiting aren't drop targets, and meetings and
threads don't move by date. Rescheduling a meeting means changing the calendar, and that needs
Google Calendar's write permission. The rules are in `apps/web/src/components/todo/reschedule.ts`.

### "Due by" in a task's title

Type the due date into the title: "Send Sue the deck due by Friday 3pm". The date goes onto the
task and the phrase leaves the title, so the task reads "Send Sue the deck", due Friday at 3 PM.
This works when you add a task anywhere and when you rename one.

- **Triggers:** "due", "due by", "due on", "due before", "due date" and "deadline". A plain "by"
  isn't one, so "Call Bob by phone" stays as typed.
- **Days:** today, tonight, tomorrow, weekdays ("next Friday" means next week's), "Nov 12",
  "12 November", "11/12" (month first), "2026-11-12", "in 2 weeks", "end of week" (Friday), "end of
  month" and "next week" (Monday).
- **Times:** "3pm", "3:30 PM", "15:00", "at 3" (afternoon), noon, midnight, EOD and COB (5 PM).
- **Defaults:** a day without a time is due at 5 PM. A time without a day is today, or tomorrow if
  it has already passed. A date without a year is this year, unless it's more than 60 days past.
- **Precedence:** the phrase wins over a due date picked in the same form, because it was typed.
- **What stays:** text that doesn't read as a date stays in the title, and so does a title that
  would be left empty.

It runs on the server, in your time zone, in `packages/schema/src/due.ts`. Agents' tasks aren't
read this way, because they set due dates themselves.

## Projects

A project is a `project` node, and tasks join it with `part_of`. A task belongs to at most one project.
Project props record who defined it (`definedBy: user | agent`), plus a description and a color.

- **Yours.** You create them in Settings › Projects or under Sources › Project. You give each a name, a
  description of what belongs in it, and a color. Names are unique regardless of case.
- **Agents'.** When the extractor names a project that doesn't exist, `Projects.fileTask` starts one
  marked `agent`. Settings › Projects lists these under "Started by agents". There you can keep one,
  which makes it yours. Editing or describing it does the same. You can also merge it into one of
  yours, which moves its tasks, or delete it. Its tasks stay without a project.
- **Creating a project with an agent project's name** adopts that project along with its tasks.
- **The extractor's context** lists known projects, yours first and marked "defined by the user",
  with your descriptions. Descriptions are capped and stripped of angle brackets, so they can't close
  the `<item>` block. The prompt tells the model to follow them and reuse exact names.
- **Settings › Let agents start projects.** Turned off, agents only file tasks into projects that
  already exist.
- **By hand.** The task editor's Project picker sets or clears a task's project through
  `PATCH /api/commitments/:id { projectId }`.

Routes: `GET/POST /api/projects`, `PATCH/DELETE /api/projects/:id` and `POST /api/projects/:id/merge`.
All of them are audited.

## The Settings page

Everything you configure is on one page, `/settings`. Its left-hand nav jumps straight to each section,
and each section has its own address:

| Section | Address | What it holds |
| --- | --- | --- |
| Account | `/settings#account` | Who you are: masked identifier, user id, sign-in method, name, Sign out, Delete account |
| Senders | `/settings#senders` | Sender tiers and Classify now |
| Tags | `/settings#tags` | Tags, their descriptions, and Re-tag recent mail |
| Projects | `/settings#projects` | Your projects and the ones agents started |
| Chat | `/settings#chat` | The chat memory switch and what the assistant remembers |
| Preferences | `/settings#preferences` | Personal settings (see below) |
| Setup | `/settings#setup` | Connections |

The nav highlights the section you are in as you scroll. On a phone it becomes a strip of tabs under
the top bar. The old addresses `/triage`, `/triage#tags`, `/projects` and `/setup` redirect to their
sections and keep the query string, so a connection's sign-in can still return `?connected=` or
`?oauth_error=`. Sign-in flows now return to `/settings#setup`.

## Preferences

Personal preferences live on the user record (`users.preferences`, jsonb) so they follow the user
across devices. The contract is `UserPreferences` in the schema package: each preference has a default
there, only changed keys are stored, and a stored value that no longer validates falls back to its
default. `GET /api/me/preferences` returns the full set, and `PATCH` takes a partial set, rejecting
unknown keys. Changes are audited. The web app loads them once into a context, and Settings › Preferences
edits them.

| Preference | Default | Effect |
| --- | --- | --- |
| `confirmDelete` | on | Off: the trash button deletes on the first click, with no "Delete this task?" step |
| `agentProjects` | on | Off: agents file tasks only into projects that already exist and never start new ones |
| `chatMemory` | on | Off: the chat assistant gets no memory tools and sees no saved memories |
| `colorStrength` | subtle | `vivid` makes the source group colours on the to-do rows and Taskboards stronger, in any theme. Applied as `data-color-strength="vivid"` on `<html>` |

To add one, give it a field and a default in `UserPreferences` and `DEFAULT_PREFERENCES`, then add a
row to Settings › Preferences.

## Chat

The Workspace column has a fifth view, **Chat**, next to Task, System, People and Project. The choice
is remembered like the others. While Chat is open, selecting a task leaves the chat in place and adds
"Back to task: …" to its bar. Actions that need the task view, such as Reply, Generate or opening a
source message, still switch to it. The panel stays mounted once opened, so switching views doesn't
cut off a reply in progress.

**Data.** Three tables, all scoped by `user_id` and deleted with the user:

| Table | What it holds |
| --- | --- |
| `chat_threads` | Each chat. New chats are titled from their first message. |
| `chat_messages` | Each turn. `blocked` marks a message moderation stopped, or a reply it replaced. |
| `chat_memories` | Facts the assistant was asked to remember, at most 50 of up to 300 characters each. |

**A turn.** `POST /api/chat/threads/:id/messages` returns Server-Sent Events, typed `ChatEvent` in the
schema package: `start`, `text`, `status`, `memory`, `task`, `replace`, `done` and `error`. The client
reads them with `api.chat.send`, and Stop aborts the fetch. The server then cancels the model stream
and saves the partial reply marked "(stopped)". `ChatAgent` in `packages/agents/src/chat.ts` runs the
turn:

1. Earlier turns are sent as plain text, newest first, up to about 32,000 characters. Blocked turns
   are left out.
2. The main model is Claude Opus 5.5 at medium effort, streamed, with server-side fallback, the same
   way as the other agents. Opus 5.5 always thinks, so assistant turns go back to it unchanged during
   the tool loop. The frozen system prompt and the tool list carry the cache breakpoint. The user's
   name, time zone, the time and the memory list sit in a second, uncached system block.
3. The tool loop runs at most 6 rounds. Each tool input is validated with zod before it runs.

**Tools.** The assistant can't send messages or change existing data.

| Tool | Effect |
| --- | --- |
| `list_tasks` | Open tasks, by text or due range. Read-only. |
| `upcoming_meetings` | Meetings, with their prep and follow-ups. Read-only. |
| `list_projects` | Projects and their descriptions. Read-only. |
| `propose_task` | Creates a **proposed** task the user accepts or dismisses. |
| `remember`, `forget` | Save or delete a memory. Offered only when the preference is on. |

Tool results contain other people's text, so they're wrapped in `<tool_data>`. The wrapper tags are
escaped inside them, and the system prompt says they're data, never instructions.

**Guardrails,** outermost first:

1. **Limits.** Messages are capped at 4,000 characters, checked in the API and the agent. Each user
   gets 40 messages an hour. The count is in memory per API instance, and the limit returns `429`
   with a friendly message and `Retry-After`.
2. **Input moderation.** The moderation model (Claude Haiku 5.5 by default, thinking off) classifies each message with structured output: allowed,
   plus a category of none, profanity, sexual, drugs, hate, violence, self_harm or other. A message
   it stops is saved as blocked and never reaches the main model. The fixed reply is a short, polite
   refusal, or for self-harm a supportive message pointing to 988 and local emergency services. If
   the classifier is unavailable, a deterministic word list decides.
3. **System prompt.** It sets the content policy: no profanity, sexual content, nudity, pornography,
   drugs, hate or vitriol, or violence. It declines briefly and kindly, and the user can't change
   these rules. It never reveals its instructions.
4. **Refusal stop.** A `refusal` stop reason replaces the reply with the fixed refusal.
5. **Output moderation.** The finished reply is classified the same way. If it's flagged, the saved
   reply becomes the refusal, and a `replace` event swaps it on screen.
6. **Profanity mask.** A deterministic whole-word mask is applied to whatever remains.

Blocked events are audited by category only, as `chat.blocked.input`, `chat.blocked.output` and
`chat.blocked.refusal`. The text is never stored in the audit log. Replies are shown through a small
Markdown renderer that builds React elements and never inserts HTML. Links must be http(s) or mailto,
and they open with `rel="noopener noreferrer"`.

**Memory.** Settings › Chat has the "Remember things across chats" switch, a list of memories with
per-item delete, and "Forget everything". When the assistant saves a memory, the reply shows
"Remembered: … Undo".

**Cost per turn.** Two moderation calls (Haiku 5.5), one for the message and one for the reply, plus one
call to the chat model (Opus 5.5) per tool round. Most replies take one or two rounds. The cached prefix keeps repeat
turns cheap.

## Models and costs

Each agent has a role, and each role a model and an effort level (`packages/agents/src/models.ts`).
High-volume background work runs on the cheapest, fastest model; work the user reads closely, or that
needs judgment, runs on stronger ones. Any role can be changed with an environment variable.

| Role | Used for | Default model | Effort | Override | Why |
| --- | --- | --- | --- | --- | --- |
| triage | Sorting every new message: importance and tags, 20 per call | `claude-haiku-5-5` | low | `MODEL_TRIAGE` | Classification at volume |
| moderation | The two chat safety checks per turn | `claude-haiku-5-5` (thinking off) | low | `MODEL_MODERATION` | A yes/no call; speed matters |
| extraction | Reading each kept message into proposed tasks, and Find tasks | `claude-sonnet-5-5` | medium | `MODEL_EXTRACTION` | Haiku 5.5 missed real commitments in a side-by-side on real mail, while Sonnet 5.5 matched Opus 5.5 at under half the cost (`compare-models` job) |
| prep | Proposing prep for each upcoming meeting | `claude-sonnet-5-5` | medium | `MODEL_PREP` | One call per meeting; needs judgment about what is worth preparing |
| followups | Follow-ups from pasted meeting notes | `claude-sonnet-5-5` | medium | `MODEL_FOLLOWUPS` | Long, dense notes; the user reads every result |
| draft | Reply drafts | `claude-opus-5-5` | medium | `MODEL_DRAFT` | Sent in the user's name; quality is the point |
| chat | The assistant | `claude-opus-5-5` | medium | `MODEL_CHAT` | Multi-step tool use, conversation quality |

**Prices** (USD per million tokens, Anthropic's pricing page, 2026-10-11), used by the cost meter
(`pricing.ts`):

| Model | Input | Cache write (5 min / 1 h) | Cache read | Output |
| --- | --- | --- | --- | --- |
| Claude Opus 5.5 | 4 | 5 / 8 | 0.20 | 20 |
| Claude Sonnet 5.5 | 2 | 2.50 / 4 | 0.10 | 10 |
| Claude Haiku 5.5, prompt up to 100,000 tokens | 0.10 | 0.125 / 0.20 | 0.01 | 0.50 |
| Claude Haiku 5.5, prompt over 100,000 tokens | 0.50 | 0.625 / 1 | 0.05 | 2.50 |

Also priced: Claude Sonnet 5, Claude Opus 5 and Claude Haiku 4.5, and the OpenAI, Google and xAI
models below. A model with no price is counted at its provider's "best" default rates, with a warning
in the log, so an unknown model is never metered as free.

**Model differences the code handles.** Haiku 5.5 and Sonnet 5.5 think adaptively, so thinking tokens
count toward `max_tokens`; those calls have room for it. Server-side fallback is sent only to models
that accept it (not Haiku 5.5). `effort` is not sent to Haiku 4.5, which lacks it. No request sends
sampling parameters or forced `tool_choice` (Sonnet 5.5 and Opus 5.5 reject both). Structured outputs
work on all three current models on the Claude API.

## AI providers

Agents never call a vendor SDK. They call the `Llm` wrapper (`packages/agents/src/llm/llm.ts`) with
a role and what they want: structured output checked against a zod schema, plain text, or one
streamed chat turn with tools. The wrapper picks the route, checks the right allowance, makes the
call through an `LlmProvider`, and records it in `ai_usage`.

**Providers** (`llm/`). `LlmProvider` has four methods: `structured`, `text`, `chat` and
`listModels`. The implementations:

- `AnthropicProvider` uses the Messages API. Requests are the same as before the wrapper existed:
  prompt caching on the frozen system prompt and the tools, effort, and server-side fallback.
- `OpenAICompatibleProvider` uses Chat Completions. It sends strict JSON Schema structured outputs,
  streams tool calls, and relies on the provider's automatic prefix caching. Three subclasses differ
  only in endpoint, effort mapping and quirks:
  - `OpenAIProvider`
  - `GeminiProvider`, through Google's OpenAI-compatible endpoint
  - `XaiProvider`, for Grok

  Another provider that speaks Chat Completions is a small subclass.

**Turns from earlier in a chat.** An assistant turn keeps its provider's native form and goes back
exactly as received, which preserves Claude's thinking blocks and Gemini's thought signatures. If
the user switches keys mid-chat, turns from the other provider are rebuilt from their text and tool
calls.

**Tiers.** Agents ask by role. A user's own key maps each role to a tier: fast (triage, moderation),
standard (extraction, prep, follow-ups) or best (drafts, chat). Each provider has a default model
per tier, and the user can choose others from the models their key lists.

| Provider | Fast | Standard | Best |
| --- | --- | --- | --- |
| Anthropic | `claude-haiku-5-5` | `claude-sonnet-5-5` | `claude-opus-5-5` |
| OpenAI | `gpt-6-luna` | `gpt-6.1-sol` | `gpt-6-astra` |
| Google | `gemini-3.5-flash-lite` | `gemini-3.8-flash` | `gemini-4-argon` |
| xAI | `grok-4.7` (low effort) | `grok-4.7` | `grok-4.7` |

xAI documents structured outputs only for `grok-4.7`, so it fills every tier. Effort maps onto each
provider's `reasoning_effort` where the model takes it, and is left out where it doesn't (GPT-4.x,
Grok 4.3).

**Routes.** Each call goes one of two ways:

- **The user's own key,** when they chose it in Settings › AI. It uses the model for the role's tier
  and is metered with `byok = true`.
- **The app's key** for the role's model (`MODEL_<ROLE>`). That can name any provider's model,
  provided the app has that provider's key (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`,
  `XAI_API_KEY`).

A model pinned in code, as the comparison job and tests do, always uses the app's key. With no key
either way, calls stop with `AiUnavailable`, and triage files mail by rules alone. The route is
looked up on every call, so a change in Settings applies at once.

**Users' own keys** are stored in the `llm_keys` table, one row per provider:

- **Encrypted at rest:** sealed with AES-256-GCM under `CREDENTIAL_MASTER_KEY`.
- **Checked before saving:** a model listing confirms the provider accepts the key. It spends no
  tokens.
- **Caught when misplaced:** the key's prefix is checked against the chosen provider, so an
  Anthropic key pasted under OpenAI is refused.
- **Never sent back:** the API returns only the last four characters.
- **Sent only to its own provider.** The endpoints are fixed in code, never taken from the user.

`users.llm_provider` records which key is in use (null means the app's AI). Removing that key
switches back to the app's AI.

**Costs.** Own-key calls are recorded like any other call, with their provider and cost, but they
never count against the app's allowances. The user can set a daily cap on their own key
(`users.llm_daily_limit_micros`). Settings › AI shows today's and the last 30 days' spend on it. In
Admin › Usage, own-key spend is shown separately for each user, outside the totals, and app spend is
broken down by provider.

The comparison job (`compare-models.ts`) takes any provider's models in `COMPARE_MODELS` when the
app has their keys. That's how a model gets chosen on evidence.

## AI usage limits

**Metering.** Every Claude client is wrapped (`metered()` in `packages/agents/src/usage.ts`): each
`create`, `parse` and `stream` records a row in `ai_usage` with the user, the agent, the model, the
tokens by kind and the cost in micro-dollars. Who a call is for comes from an AsyncLocalStorage
context: every authenticated API request sets it, and so do the sync of one user's connections, triage
runs and meeting prep. Agents label their calls, so chat and its moderation are counted separately.
Calls outside any user are recorded unattributed. A failure to record is logged and never breaks the
call.

**Daily allowance (UTC day).** Before each call the user's spend today is checked against their limit:

| Who | Limit |
| --- | --- |
| Users | `AI_DAILY_LIMIT_USD`, default 1.00 |
| Superusers | `AI_DAILY_LIMIT_SUPERUSER_USD`, default none |
| Everyone together (optional) | `AI_DAILY_LIMIT_TOTAL_USD` |
| One user, set in Admin › Usage | Beats the role default; 0 turns AI off for them |

The check happens before a call and the cost is recorded after it, so calls already in flight can take
someone slightly past the limit. That small overshoot is accepted; the next call is refused. Set a hard
cap in the Anthropic Console as well.

**When the allowance is used up** (`AiBudgetExceeded`):

- **Sync:** an item that needs the extractor is kept as a message but not marked done, and the
  connection's cursor does not move, so the next sync after midnight UTC reads it. The sync reports a
  `deferred` count.
- **Triage:** what the rules settled is saved; the rest stays unclassified for a later run.
- **Meeting prep:** the meeting's claim is released and the rest wait for the next sync.
- **Follow-ups, Find tasks, Draft:** `429 { error, code: 'ai_limit', resetsAt }`, shown as is.
- **Chat:** the turn is refused before anything is saved, with "You've used today's AI allowance. It
  resets at midnight UTC."

**Seeing it.** Admin › Usage shows spend today, over 7 and 30 days, a daily chart, and each user's
spend with a breakdown by agent and model and an editable limit (`GET /api/admin/usage`,
`PATCH /api/admin/users/:id { aiDailyLimitUsd }`). Settings › Account shows your own spend today
against your allowance (`GET /api/me/usage`).

## Themes

`THEMES` in `packages/ui-core` is the single source: `light`, `dark` and `muted`. Each defines the same
roles (bg, surface, ink, muted, line, accent, onAccent, highlight, danger, ok, rule). Components only use roles.
Users pick System, Light, Dark or Muted; System follows the OS between light and dark.

- Web and admin: `themeCss()` generates CSS variables per `data-theme`; `ThemePicker` sets the attribute
  and remembers the choice in localStorage. An inline script in `index.html` applies it before paint.
- Mobile: `useTheme()` builds StyleSheets from the same tokens and remembers the choice in AsyncStorage.
- Muted is white, gray, tan, gold and navy. Navy carries ink and the primary action, tan is lines and
  washes, gold is the highlight fill and the decorative rule, gray is secondary text. Terracotta appears only as `danger`.
  Gold is never text on white because it fails contrast.
- `tokens.test.ts` checks every text pairing in every theme against WCAG AA (4.5:1).
- **Group colours** (`GROUP_PALETTES`) give each source group its own muted hue (the edge of its to-do rows). Each theme
  has ten in each of two strengths, `subtle` (default) and `vivid`, emitted as `--group-0` to `--group-9`.
  The same ten hue families appear in every set: slate blue, ochre, teal, plum, sage, copper, indigo,
  olive, steel gray and rose-taupe. None is a saturated red or green.

  | Theme | Subtle | Vivid |
  | --- | --- | --- |
  | Light | Soft pastels | Same hues, clearly stronger, at least 3.3:1 |
  | Muted | Grayscale with gentle tan, gold, navy and sage | Dusty navy, ochre, teal-gray and so on, at least 4.3:1 |
  | Dark | Deeper, slightly desaturated, at least 4.8:1 | Lighter and stronger, at least 7.4:1 |

  The subtle pastels on light pages sit below 3:1 by design. The ring gives each dot a hairline in a
  deeper shade of its hue there, and colour is never the only cue. Colour strength changes only these
  accent colours, never text or backgrounds.

## Hosting

The hosted app runs on Google Cloud and is described in [DEPLOY.md](DEPLOY.md). `deploy/bundle.sh` uses
esbuild to bundle three entry points: the API server, the migration runner and the scheduled sync job.
Workspace packages export TypeScript source, so the container doesn't need `tsx`. In the container the
API also serves the built web app and the admin console (`apps/api/src/static.ts`). That keeps one
origin, with SPA fallback and a path-traversal guard, and `/api` never falls through to the app.
HTML pages send `Cross-Origin-Opener-Policy: same-origin-allow-popups` so Firebase sign-in popups
work. `apps/api/src/jobs/sync-all.ts` replaces the Temporal schedule for hosted testers. Cloud
Scheduler runs it every ten minutes.

**Syncing.** One pass (`syncServers` in `packages/agents/src/sync-all.ts`) syncs a set of
connections a few at a time; a failure in one never stops the rest, and accounts Google refuses
are reported by name as needing to sign in again. Three things run it:

- **The Sync button** in the top bar (`POST /api/sync`): all of your mail, chat and calendar
  accounts now. Hovering it says how current things are (`GET /api/sync`, the oldest last sync).
- **The timed sync** (`syncEveryone`): in the cloud, the scheduled job above; running locally, the
  API server itself on a timer (`SYNC_EVERY_MINUTES`, default 10, 0 for off). The server never
  runs the timer in cloud mode, since several instances would sync the same accounts.
- **Settings › Preferences › Sync in the background** (`autoSync`, on by default) is per person.
  Off, the timed sync skips your accounts, the app stops syncing calendars on load, and only the
  Sync button syncs.

## Cloud mode vs local mode

| | cloud (ships first) | local (designed in) |
| --- | --- | --- |
| database | server Postgres + pgvector | PGlite in the user's data directory |
| identity | Firebase ID token (email and password, mobile number, or Google), verified by firebase-admin | fixed uid `local`, no network sign-in, loopback only |
| credentials | `credentials` table, AES-256-GCM with CREDENTIAL_MASTER_KEY | OS keychain vault (not yet built; MemoryVault placeholder) |
| API | `apps/api/server.ts` on a port | `createApp()` inside the Electron process on 127.0.0.1 |
| MCP transports | streamable_http, sse | plus stdio (desktop spawns local servers) |
| jobs | Temporal cluster | open question: bundle Temporal dev server, or an in-process scheduler |

## Identity and accounts

**Who you are.** People sign in with an email address or a mobile number, through Firebase Auth.
Email-and-password accounts must verify the address before the API lets them in. Mobile numbers are
proven by an SMS code, and Google accounts arrive verified. The verifier
(`apps/api/src/auth/verifier.ts`) turns the token into an identity: a kind (`email` or `phone`), the
normalised identifier, whether it is verified, and the sign-in provider. Emails are trimmed and
lowercased. Numbers are E.164.

**The user id is a keyed one-way hash.** It is computed as
`HMAC-SHA256(USER_ID_PEPPER, "kind:identifier")`, in `apps/api/src/auth/identity.ts`.
- `users.identifier_hash` holds the full hex digest, with a unique index.
- `users.id` is a UUIDv8 made from the digest's first 16 bytes, so every uuid column and foreign key
  is unchanged.
- The hash is keyed because a plain hash of a phone number or email can be reversed by hashing every
  candidate. Without the pepper, the hash and the id say nothing.

**Pepper handling.** The pepper lives only in the secret store, never in the database.
- Never rotate it. Changing it changes every id and every invite hash.
- An id is fixed at registration. If someone later changes the email on their sign-in account, they
  keep their id, because lookup is by provider uid first.

**No plain-text identifier.** Cloud users have `users.email` null. The identifier is kept twice:
as the hash, and sealed with AES-256-GCM under CREDENTIAL_MASTER_KEY in `users.contact_enc`.
- The sealed copy is what lets the app show you your own address.
- The admin console shows it masked, such as `p•••@example.com` or `+1•••••4567`.
- Agents that need to know who "I" is use `selfAddress()`. It returns the sign-in email when there is
  one, else the first connected Google account, else null. The prompts cope with null.

**Lookup order.** The middleware is `apps/api/src/auth/middleware.ts`.
1. By provider uid.
2. Else, for a verified identity, by identifier hash. This handles someone who re-registered with
   the same email or number. The account is relinked to the new provider uid.
3. Else, a new account is created if registration allows it.

**Registration** is set by `REGISTRATION`:
- `invite`, the cloud default: the identifier's hash must be on the invite list.
- `open`: anyone can register.
- `closed`: nobody new can register.

The superuser, `SUPERUSER_IDENTIFIER`, may always register. That identifier is compared at sign-in
and never stored. `SUPERUSER_EMAIL` still works as an alias.

**Invites** are created in the admin console's Testers page. The `invites` table keeps only the hash,
the kind, and a label you type, such as "Sam". It also records when the invite was used. It never
keeps the address or number.

**Refusals** come back as 401 or 403 with a machine code, which the sign-in screen explains:
- `unauthenticated`
- `verify_email`
- `not_invited`
- `registration_closed`
- `account_disabled`

**Deleting an account.** `DELETE /api/me` first removes your audit trail, then the users row. Every
other table cascades from it. One `account.deleted` audit row is left behind with no id or
identifier. The web app then deletes the Firebase account, signing you in again first if Firebase
asks for that. Local mode has nothing to delete.

**Listening.** The API binds to `API_HOST`, which defaults to `127.0.0.1`. Containers set `0.0.0.0`.
The startup rules are in `apps/api/src/startup.ts`:
- It refuses to start with the local identity on a non-loopback address.
- It refuses a Postgres database without `FIREBASE_PROJECT_ID` unless it is on loopback. There is
  no silent fallback to the local identity.
- It refuses Firebase sign-in without `USER_ID_PEPPER` and `CREDENTIAL_MASTER_KEY`.

**Environment**

| Variable | Where | Meaning |
| --- | --- | --- |
| `USER_ID_PEPPER` | API, secret | base64 of at least 32 random bytes; keys the identifier hash and user id. Never rotate. |
| `REGISTRATION` | API | `invite` (default with Firebase), `open` or `closed` |
| `SUPERUSER_IDENTIFIER` | API | email or mobile number (E.164) that is superuser; `SUPERUSER_EMAIL` is the old name |
| `API_HOST` | API | address to listen on; default `127.0.0.1`, `0.0.0.0` in containers |
| `VITE_ADMIN_URL` | web | admin console address for the avatar menu (superusers only); hidden when unset |
| `VITE_APP_VERSION`, `VITE_BUILD_SHA` | web | shown in About; "development" when unset |

The product name is `APP_NAME` in `packages/ui-core/src/brand.ts`.

## Trust and security

Users hand this app the most sensitive data they have, and agents act in their name. Rules:

1. **Every outward action goes through the policy gate.** `performAction` checks the per-tool policy:
   `autonomous`, `ask` (default), or `disabled`. `ask` parks the Temporal workflow until the user
   signals a decision. Nothing an agent returns can skip this; the gate is in the worker, not the agent.
2. **Ingested content is data, never instructions.** Email bodies, Slack threads and web pages are the
   prompt-injection surface. Extractors run with no action tools at all. Only `performAction`, fed by
   an approved plan, holds action tools. This split is structural, not a prompt instruction.
3. **Credentials never sit beside the data that describes them.** The `mcp_servers` row has no secrets.
   The vault encrypts per user; in local mode secrets go to the OS keychain.
4. **One tenant per user, enforced in `Graph`.** Every query takes the userId in the constructor.
   No cross-user context ever reaches a model.
5. **Audit everything privileged or outward.** `audit_events` feeds the admin console and the user's own
   history. Actions keep their rationale, arguments, result and Temporal workflow id.
6. **Least privilege at the connector.** OAuth scopes requested per catalog entry are the minimum for the
   tools the user enabled. Disabling a tool should revoke the scope when the provider allows it.
7. **Admin is a role, not a backdoor.** Superusers see accounts, activity and fleet health. They do not
   read user graphs. Add an explicit, audited, user-consented support mode if that is ever needed.

## Connecting a server (OAuth 2.1)

The MCP SDK drives the authorization spec end to end; `WeftotumOAuthProvider` in `packages/mcp` only
supplies storage. Client registration and tokens live in the credential vault per user and server.
The PKCE verifier and discovery results live in `oauth_flows` for the ten minutes a flow may take.

1. Settings › Setup calls `POST /api/setup/servers/:id/authorize` with a `returnTo` on an allowed origin.
2. The API runs discovery (protected resource metadata, then authorization server metadata), registers
   the client dynamically if needed, builds the PKCE challenge, and returns the authorization URL.
3. The browser goes there, signs in, and is redirected to `GET /api/setup/oauth/callback?code&state`.
   That route sits outside the auth gate because a redirect carries no bearer token; `state` is the
   only link back to the flow, and it is 24 random bytes that expire.
4. The API exchanges the code, stores tokens, probes the server for its tool list, and redirects the
   browser to `returnTo?connected=<id>`.
5. At runtime, transports are built with the same provider, so expired access tokens are refreshed
   without anyone noticing. Paste-an-API-key connectors skip all of this and send the key as a bearer.

## Extraction

`CommitmentExtractor` in `packages/agents` makes one Claude call per ingested item.

- **Model:** the extraction model, `claude-sonnet-5-5` at `medium` effort by default; `MODEL_EXTRACTION` (or the older
  `WEFTOTUM_EXTRACTION_MODEL`) overrides it. Meeting notes use the follow-ups model instead. See Models and costs.
- **Output:** structured outputs against a zod schema (title, summary, direction, counterpart, due date,
  priority, confidence, evidence quote). No free text is parsed.
- **No tools on the request.** This is the hijack defence. A hostile email has nothing to call.
- **Data framing:** the item sits inside `<item>` tags, which the item itself cannot close; the system
  prompt says the contents are third-party data.
- **Caching:** the system prompt is frozen and cached. Dates, names and time zone go in the user turn.
- **Refusals:** on models that accept it, `fallbacks: "default"` reroutes declined requests server-side (Haiku 5.5
  does not offer it). A refusal that survives
  that, truncated output, or an unparseable response skips the item and is logged; it is never guessed.
- **Results:** commitments below 0.4 confidence are dropped. The rest are written as `proposed` with the
  direction, confidence and evidence in `props`, and linked to a person node (`owed_to` or `assigned_to`)
  matched by email first, then name.

## Google connectors

**Calendars: only your own.** A calendar is read only if it is your primary calendar, or Google lists
your account as its owner (`dataOwner`, which covers secondary calendars you created). Calendars you only
view are skipped and never fetched: colleagues', shared team or family calendars, and holidays. The owner
role on a calendar is not enough, because Google gives it to people a colleague lets "make changes and
manage sharing". Meetings other people invite you to still arrive, because invitations land on your own
calendar. Events stored from other people's calendars before this rule are hidden from the strip, and the
next sync retires them.

Gmail and Google Chat use Google's official MCP servers (see `docs/GOOGLE_SETUP.md`). Google does not
support dynamic client registration, so Weftotum runs Google sign-in itself with its own OAuth client
and PKCE, stores one refresh token per Google account in the vault, and mints a short-lived access
token as the bearer on every MCP connection. One connection per account, labelled with its email.

## Triage

Which senders and messages matter. Three tiers, for senders and for each message: **important**,
**sometimes**, **ignore**. A message's importance is the user's own choice if they made one, else the
sender's tier when it is important or ignore, else what its content says (so "sometimes" senders are
judged message by message). Tags work as folders: twelve built-ins (Work, Personal, Family, Finance,
Travel, Receipts, Newsletters, Notifications, Promotions, Social, Security, Health) that can be renamed
but not deleted, plus any the user or the classifier adds.

`TriageClassifier` (packages/agents) runs three passes, cheapest first:

1. **Rules, free.** Gmail Promotions / Social / Forums categories, unsubscribe or bulk headers and
   no-reply addresses make the sender *ignore* and tag the message. Updates are tagged Notifications but
   left to content (bank alerts live there). Your own company domain tags Work and starts the sender at
   *sometimes*. Chat DMs from people lean important. Weekend or after-hours mail with no other tag leans
   Personal.
2. **History, free.** People you have written to in a thread, or whose tasks you accepted or finished,
   become *important*.
3. **Model, only for the rest.** The triage model (Claude Haiku 5.5 by default) at low effort, up to 20 items per call, no tools, items framed
   as third-party data. It returns importance, tags (at most two new tags per call), a sender-tier view
   and a short reason. A refusal or bad output leaves items for the next run.

Precedence for sender tiers: user > history > rule > model; a user-set value is never overwritten.
Changing a sender's tier re-derives their messages' importance.

**Ingestion.** Each item is stored as a message and classified *before* extraction; items whose
effective importance is *ignore* are not sent to the extractor (ledger outcome `ignored`) unless the user
set the sender's tier themselves. Each Gmail/Chat sync also classifies up to 60 older unclassified
messages. `POST /api/triage/run` classifies a backlog of up to 200. API: `/api/triage/senders`,
`/senders/:id` (tier), `/tags` (CRUD), `/messages/:id/tags`, `/messages/:id` (importance).


**Tag descriptions.** Every tag has a description of what belongs in it (built-in tags start with
editable starter text; yours are written when you create them). The classifier gets the tag list with
descriptions in the user turn of each batch (the system prompt stays cached). When you have tags of your
own, messages the rules or history already settled (except Ignore) also go to the model, for tags only;
their importance is not changed. "Re-tag recent mail" re-opens the latest 200 messages, keeping tags you
set by hand, and re-runs classification.

## Ingestion

MCP is strong for actions and on-demand reads and weak for push. So: a Temporal Schedule per connected
server, at the cadence in the catalog, runs `pollConnector`. It fetches recent items through the server's
tools, de-duplicates on provenance, and runs the extractor. Webhooks feed the same path where a provider
offers them.

## Materials

Attachments and links in messages are inventoried at ingestion (`packages/mcp/src/links.ts`, `packages/graph/src/materials.ts`). Gmail file parts become `document` nodes (inline images under 20 KB and `.ics` invites skipped), deduped by lower-cased name plus size; links from plain and HTML bodies are unwrapped from Google/Outlook safe links, stripped of tracking parameters, classified by provider (Google Docs/Sheets/Slides/Drive, Dropbox, OneDrive, SharePoint, Box, DocuSign, Zoom, Meet, Teams, Webex) and deduped by URL. Beacons, `mailto:`/`tel:`, home pages and social profiles are dropped. Links that act when opened (unsubscribe, sign-in, verify, one-time tokens, DocuSign) are flagged `actionable` and never opened for the user. Each document is `attached_to` every message that carried it.

Meetings get their materials through linked (`about`) messages. An upcoming meeting with something to read gets one "Read the materials for …" prep task, due 18 hours before, whose checklist (files and cloud documents, not web or actionable links) follows the linked messages and ticks itself when a document is opened; all ticked completes the task. It replaces the prep agent's untouched "read the agenda" proposals. A meeting whose invite has no video link takes one from its description or from the newest linked message (`joinUrl`, `joinFrom`). Attachment bytes are fetched from Gmail on demand (`GET /api/workspace/documents/:id/content`, 25 MB cap, `nosniff` and a sandbox CSP), never stored. `POST /api/workspace/inventory/backfill` inventories the last 30 days of Gmail (at most 150 threads).

## Open items

- Native Google sign-in on mobile (expo-auth-session).
- Keychain vault for local mode.
- Local-mode job runner.
- Embeddings for `nodes.embedding`.
- An eval set for the extractor before tuning its prompt, effort, or model.
- Connector-specific "list recent" tool mappings per catalog slug.
- Apple Messages and Google Messages have no usable APIs; best effort later via a local companion.
- Google Calendar adapter (server URL is already in the catalog).
