import { app } from 'electron';
import { join } from 'node:path';

/**
 * Everything the app writes, resolved from Electron's per-user data directory.
 *
 * The dev build gets a suffixed directory (see `src/main/index.ts`), so running from source never
 * shares settings or window state with an installed build.
 */
export const AppPaths = {
  userData: (): string => app.getPath('userData'),
  settings: (): string => join(app.getPath('userData'), 'settings.json'),
  windowState: (): string => join(app.getPath('userData'), 'window-state.json'),
  settingsWindowState: (): string =>
    join(app.getPath('userData'), 'settings-window-state.json'),
  /** Encrypted Jira token, kept out of `settings.json` on purpose. */
  jiraToken: (): string => join(app.getPath('userData'), 'jira-token.bin'),
  /**
   * Where the Git tab writes commit messages before handing them to `git commit -F`.
   *
   * Under `userData` rather than the system temp folder: a hook can reject a commit, and the message
   * that was typed is then worth keeping somewhere a cleanup job will not sweep it away.
   */
  commitMessages: (): string => join(app.getPath('userData'), 'commit-messages'),
  /**
   * The last review of each pull request.
   *
   * Its own file rather than a key in `settings.json`: this is a result, not a preference, it is
   * rewritten by a long-running run, and these rows describe things that happened on **GitHub**, so
   * they are the record of what was said publicly and under whose name. A settings save must never
   * be able to drop that.
   */
  pullReviews: (): string => join(app.getPath('userData'), 'pull-reviews.json'),
  /**
   * What the app remembers about each ticket handed to an unattended run.
   *
   * Its own file for the reasons the two above have one, plus the one that makes it load bearing: it
   * holds the phase that stops a feedback pass running twice. Losing it would not lose a preference,
   * it would re-arm an agent on a pull request that has already had its pass.
   */
  autoRuns: (): string => join(app.getPath('userData'), 'auto-runs.json'),
  /**
   * The rules that act on their own, their ledgers, and when each scheduled one last ran.
   *
   * Its own file for the reasons above, plus the load-bearing one: the ledger is what stops a rule
   * firing twice on the same fact. Losing it would not lose a preference, it would replay a
   * morning's worth of notifications and re-arm every rule.
   */
  automations: (): string => join(app.getPath('userData'), 'automations.json'),
  /**
   * The coding agent tabs to reopen at the next launch, with the conversation each one resumes.
   *
   * Its own file because it is rewritten whenever a session changes, which a settings save must
   * never have to race.
   */
  agentSessions: (): string => join(app.getPath('userData'), 'agent-sessions.json'),
  /** The last routine list read from claude.ai: a whitelist of fields, never a routine's prompt. */
  routines: (): string => join(app.getPath('userData'), 'routines.json'),
  /** The last Microsoft 365 digest of the Today tab: a whitelist of fields, never a message body. */
  todayDigest: (): string => join(app.getPath('userData'), 'today-digest.json'),
  /** Encrypted time tracking password, kept out of `settings.json` like the Jira token. */
  tipeePassword: (): string => join(app.getPath('userData'), 'tipee-password.bin'),
  /** The default folder of the local tickets, one Markdown file each. */
  tickets: (): string => join(app.getPath('userData'), 'tickets'),
  /**
   * The vault: names, lifetimes and the secrets themselves, encrypted as one blob.
   *
   * Its own file for the reason `jira-token.bin` has one, and `.bin` for the same reason: the
   * content is base64 ciphertext, so that the text-only atomic write can be reused as it is. It is
   * the one file this app writes that would matter if it were copied off the machine, and DPAPI is
   * what makes that copy useless.
   */
  vault: (): string => join(app.getPath('userData'), 'vault.bin'),
  /**
   * The decision cards coding agents leave for the Decisions tab, one JSON file each.
   *
   * A folder and not a file because the agents write in it too, each its own card: one shared file
   * would need a lock between processes that do not know about each other. Handed to every terminal
   * as `OXUM_DECISIONS_DIR`, which is how an agent finds it without knowing where this app lives.
   */
  decisions: (): string => join(app.getPath('userData'), 'decisions'),
  /**
   * What each agent's Claude Code hook says about it, one `<conversation>.json` per session.
   *
   * Written by the hook, read by this app, the decisions folder's arrangement. Handed to every
   * terminal as `OXUM_AGENT_STATE_DIR`, so a hook knows where to write and writes nothing for a
   * session this app did not start.
   */
  agentState: (): string => join(app.getPath('userData'), 'agent-state'),
  /**
   * What an agent concluded about each ticket, one `<KEY>.json` per ticket, shown in the Tickets tab.
   *
   * Written by the agents, read by this app, the same arrangement again, handed to every terminal as
   * `OXUM_TICKET_TAGS_DIR`.
   */
  ticketTags: (): string => join(app.getPath('userData'), 'ticket-tags'),
  /**
   * Bodies posted to pull requests, one file per review.
   *
   * Written before the post and **kept after it**, exactly like a commit message and for the same
   * reason plus one: when a post is refused, by a token without the scope or by a pull request that
   * closed in the meantime, this file is the only surviving copy of a run that cost minutes.
   */
  reviewBodies: (): string => join(app.getPath('userData'), 'review-bodies'),
} as const;
