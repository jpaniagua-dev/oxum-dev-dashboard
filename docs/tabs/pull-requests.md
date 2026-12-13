# Pull requests

The followed repositories on the left (a project is followed when **Follow pull requests** is ticked
in its settings), their pull requests on the right. **Mine** shows the ones you authored or are asked
to review; **All** every open one.

Each row shows the title, the author, your involvement, the review state and the checks. `no review`
means the repository requires none, not that it is approved. Click a row to open it on GitHub; the
terminal icon opens a shell in that repository. **Right-click** a row for everything else: review it,
read its review, open it as a workspace, approve or post, mark it draft or ready, or copy its link.

## The review

A headless agent run reads a pull request against your team's standards and gives a verdict.

- **Start it** from a repository row (everything open, or only what has no verdict at its current
  commit) or from a pull request row (its play icon, or **Review** in its menu).
- **Read it** with **Read the review** in the row's menu: the verdict, the findings and what would
  be posted open beside the list, with the same actions. **Close** puts them away.
- **Verdicts**: `clean` offers **Approve**; `remarks` posts its remarks as a comment review;
  `blocking` posts them the same way, then asks on its card in Decisions whether to request
  changes; `unclear` posts nothing.
- **Approve without the review**, in the row's menu, approves a pull request you have checked
  yourself, with no review run. It approves the commit the list shows, and is refused if the pull
  request has moved since.
- **Nothing is posted** until **Let the review submit to GitHub** is on in the settings. Approve and
  Request changes are never automatic. An approval, and any answer on a card, is refused if the
  pull request moved since the review.
- Drafts and your own pull requests are reviewed and shown, never posted to.
- The same review is never posted twice, and at most ten pull requests are read per run; whatever
  the cap left out is named.

## Opening one to look at it

**Open as a workspace** checks the pull request out in a worktree, links `node_modules` from the main
checkout so nothing is installed, and starts the project's dev server on a free port, beside the one
already running on your own branch.
