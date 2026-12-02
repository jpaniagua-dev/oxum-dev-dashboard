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

**Answer** (or `Ctrl+Enter` in the field) sends the text to the agent. **Dismiss** closes the card
without answering, and the agent waiting on it stops. **Open its tab** shows the agent that left the
card; a card says so when no tab of this window holds its agent, since an answer to it is read only
once that agent is resumed.

An answer given here is also typed into that agent's own tab and sent, as
`Answer on the card "<title>": <your answer>`, so the agent reads it as your reply and not as a
file its tool returned. Anything left unsent in that tab's prompt goes with it. Nothing is typed
when no tab holds the agent, and never into a shell.

A card closes on its own when its ticket is done in Jira. Answered and closed cards are kept a week
in the folder, then removed.

## For the agents

A card is one JSON file in the folder given to every terminal as `OXUM_DECISIONS_DIR` (under the
app's data folder, `decisions`). The agent writes its card there, watches that file from a
background process, and wakes when the answer is written into it. Any agent able to write a file
can use the tab; the expected shape is in `src/shared/decisions.ts`.

If the app is closed while an agent waits, the agent is reopened at the next launch with a message
telling it to wait for its card again.
