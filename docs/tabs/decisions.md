# Decisions

What your coding agents are waiting on you for, read when you choose. An agent that needs you
leaves a **card** here instead of waiting in its terminal, and goes on as soon as you answer.

The count of cards waiting for an answer is shown on the tab and at the front of the window title,
`(3) Oxum Dev Dashboard`, so it can be read from the taskbar without opening the window. Nothing
notifies you: the tab is where you come when you decide to.

## The cards

Cards are grouped by what they ask, the one that has waited longest first:

- **To validate**: a piece of work ready for you to look at, with its link and the steps to check
  it. Answer `OK`, or write the correction.
- **Questions**: a decision the agent cannot take for you. The proposed answers are buttons, and one
  click answers; or type your own.
- **For information**: something that changes what you do, with nothing to answer, such as a ticket
  that turned out to be blocked. **Seen** removes it. These are not counted.

**Answer** (or `Ctrl+Enter` in the field) sends the text to the agent. **Answered in terminal**
removes a card you already answered in the agent's own terminal: the card is closed with the reason
`Answered elsewhere`, and the agent carries on with what you told it there. **Dismiss** closes the
card without answering, and the agent waiting on it stops. **Open its tab** shows the agent that left the
card; a card says so when no tab of this window holds its agent, since an answer to it is read only
once that agent is resumed.

An answer given here is also typed into that agent's own tab and sent: your answer as you wrote
it, then the line `(My answer on the card "<title>". Reply in the language I use with you.)`. The
agent reads it as your reply and not as a file its tool returned, and answers in your language. Anything left unsent in that tab's prompt goes with it. Nothing is typed
when no tab holds the agent, and never into a shell.

A card closes on its own when its ticket is done in Jira. Answered and closed cards are kept a week
in the folder, then removed.

## Agents waiting in their tab

An agent can also wait for you without leaving a card: it ended its turn, or it stopped on a
permission prompt. When its Claude Code hook reports that (below), the tab lists it at the top under
**Waiting in their tab**, permission requests first, then the one that has waited longest, each with
its age (`waiting 12 min`, `waiting 4 d`). Click a line to show that tab. Tabs a rule opened are
listed apart, at the bottom. An agent that already has an open card is left to its card, unless it
asks for a permission. A line goes when you send the agent a prompt, when its session ends, or when
its tab closes. These lines are not counted on the tab.

## For the agents

A card is one JSON file in the folder given to every terminal as `OXUM_DECISIONS_DIR` (under the
app's data folder, `decisions`). The agent writes its card there, watches that file from a
background process, and wakes when the answer is written into it. Any agent able to write a file
can use the tab; the expected shape is in `src/shared/decisions.ts`.

If the app is closed while an agent waits, the agent is reopened at the next launch with a message
telling it to wait for its card again.

## For the hook that reports an agent's state

Every terminal also gets `OXUM_AGENT_STATE_DIR` (under the app's data folder, `agent-state`). A
Claude Code hook writes one file per conversation there, named `<session id>.json`, replaced
atomically (write a temporary file, then rename it), and deletes it when the session ends:

```json
{"version": 1, "session": "<session id>", "state": "waiting", "reason": "turn-ended",
 "since": "2026-12-02T10:15:00.000Z", "cwd": "C:\\some\\folder"}
```

`state` is `waiting` (with `reason` `turn-ended`, `permission` or `idle`) or `working` (with `reason`
`prompt`); `since` is when that state began. A missing, stale or unreadable file is read as no
information. Write nothing when the variable is not set: the session was not started by the app.
