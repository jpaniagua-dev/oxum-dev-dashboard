import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  readAgentState,
  waitingByTab,
  type AgentStateFile,
  type AgentWaiting,
} from '@shared/agent-state.js';
import { CONVERSATION_ID_PATTERN } from '@shared/agent-profile.js';
import type { TerminalId, TerminalSession } from '@shared/contracts.js';

/** How often the folder is read. A turn that ends shows on its tab within this long. */
const POLL_MS = 3_000;

/**
 * Keeps each agent tab's "waiting since" in step with the agent-state folder.
 *
 * Polled, the way `ConversationTracker` reads Claude Code's registry: file reads and no spawn, and
 * only `<conversation>.json` for the conversations of the live agent tabs, so a folder full of stale
 * files from sessions long gone costs nothing. A watcher would add the burst of events one atomic
 * rename makes on Windows, for a list read at a glance. Anything unreadable is no information: a
 * missing folder or file, a file half written or not this version's.
 */
export class AgentStateWatcher {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    private readonly folder: string,
    private readonly ports: {
      readonly sessions: () => readonly TerminalSession[];
      readonly setWaiting: (waiting: ReadonlyMap<TerminalId, AgentWaiting>) => void;
    },
  ) {}

  start(): void {
    if (this.timer !== null) {
      return;
    }
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    this.timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  /** One pass. Never throws: it rides a timer, and a bad file is simply skipped. */
  async tick(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = true;
    try {
      const agents = this.ports
        .sessions()
        .filter((session) => session.running && session.agent?.conversation !== undefined);
      const files = await this.read(agents.map((session) => session.agent?.conversation?.id ?? ''));
      // Read the sessions again: a tab may have closed while the files were being read.
      this.ports.setWaiting(waitingByTab(this.ports.sessions(), files));
    } catch (error) {
      console.warn(`Could not read the agent states: ${String(error)}`);
    } finally {
      this.busy = false;
    }
  }

  private async read(conversations: readonly string[]): Promise<AgentStateFile[]> {
    const files: AgentStateFile[] = [];
    for (const conversation of new Set(conversations)) {
      // The id lands in a path: only a conversation id names a file here.
      if (!CONVERSATION_ID_PATTERN.test(conversation)) {
        continue;
      }
      try {
        const raw: unknown = JSON.parse(await readFile(join(this.folder, `${conversation}.json`), 'utf8'));
        const file = readAgentState(raw);
        if (file !== null && file.session.toLowerCase() === conversation.toLowerCase()) {
          files.push(file);
        }
      } catch {
        // No file, one being replaced as we read it, or not a state file: no information.
      }
    }
    return files;
  }
}
