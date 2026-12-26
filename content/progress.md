---
summary: Your level in every topic, how a level is earned, and how to save your progress or carry it to another browser.
time: 5 min
---

## Your skill map

<div id="skillmap"><p>The skill map is drawn by the page. If you see this sentence, JavaScript is switched off.</p></div>

Each row is one topic. The five boxes are the five levels, the number is your level now, and "next" is a link to the one thing that raises it. Start anywhere: the map only records what you have shown, it does not lock anything.

## What the levels mean

| Level | In words | How it is earned on this site |
|---|---|---|
| 0 | Not seen yet. | |
| 1 | Seen. You have met the idea. | You opened the topic's chapter. |
| 2 | Can follow along. | One task of the chapter passed its check. |
| 3 | Can do it with the notes open. | Every ordinary task of the chapter passed. |
| 4 | Can do it without help. | A **review task** for the topic passed. Review tasks sit at the end of a *later* chapter and come without instructions. |
| 5 | Can repair it, and could teach it. | A **drill** for the topic passed: something was broken, you found the cause and fixed it. Drills are in [[break-fix-drills]], [[troubleshooting]] and the [[capstone\|final assessment]]. |

One topic is different: **troubleshooting** has no ordinary tasks, only drills. Its level rises with the share of its drills that you have solved.

Read the ladder from the top. Each step needs the one before it, and each needs a different kind of proof.

```mermaid
flowchart TD
  l0["0: not seen"] -->|"open the chapter"| l1["1: seen"]
  l1 -->|"one task passes its check"| l2["2: can follow along"]
  l2 -->|"all tasks of the chapter pass"| l3["3: can do it with the notes open"]
  l3 -->|"a review task passes, in a later chapter"| l4["4: can do it without help"]
  l4 -->|"a drill passes: find the fault and fix it"| l5["5: can repair it"]
```

## Why levels are strict

A level goes up only when a check passes on your cluster. Reading a chapter twice does not raise it, and neither does pressing **Run** on every block. Three rules stand behind that:

1. **Doing, not recognising.** Reading a solution and thinking "yes, that makes sense" feels like knowing. It is not the same as producing the command when the page is blank. A task asks for a result, and the check looks at the cluster.
2. **Recall after a pause.** What you practised ten minutes ago is still in short-term memory. The review task for a topic is placed in a later chapter on purpose, so that you have to pull the knowledge back up. That act is what makes it last.
3. **Faults, not happy paths.** At work you rarely create a Deployment from nothing. You are called when one is broken. Level 5 therefore asks for a repair.

This is also why the chapters contain **Predict** blocks. Deciding what will happen before you run a command, and then being right or wrong, teaches more than the same command run without a thought.

> [!TIP]
> If a review task feels hard, that is the method working, not you failing. Try for a few minutes before you open the hint. If you needed the solution, go back to the topic's chapter and redo one of its tasks tomorrow.

## What happens when a check runs

The page does not look at what you typed. It asks the cluster.

```mermaid
sequenceDiagram
  participant you as You
  participant page as This page
  participant helper as Hidden second session
  participant api as API server of your cluster
  you->>page: press "Check my cluster"
  page->>helper: run the task's test
  helper->>api: kubectl get ... (read only)
  api-->>helper: the current state
  helper-->>page: test passed, or not
  page-->>you: "Passed" and a higher level, or "Not yet"
```

The test is a small script that every task carries. For "run four copies of `hello`" it reads the number of ready pods from the Deployment and compares it with 4. It never changes your cluster. "Not yet" means the cluster is not in the state the task describes: compare the name, the namespace and the numbers with the task text, and look at the Visualize tab.

## Topics without a cluster check

Some topics cannot be practised inside a browser: building images, Helm, pipelines, cloud accounts. Their tasks are **self-checks**. You do the work on your own machine and tick the task yourself. Such a topic can reach level 3 here. The levels above it are drawn as hatched boxes in the map, because this site has no way to verify them.

Be honest with self-checks. Nobody else sees the map.

## The final assessment

When most topics are at level 3 or above, take the [[capstone|final assessment]]. It mixes all topics: one question or drill for each, and one larger problem that needs several of them together. Its drills count towards level 5 for the topics they cover. Whatever stays below shows you where to go back.

## Save and resume

Your progress is stored in this browser only: no account, no server. Clearing the browser's site data deletes it. To keep a copy, or to continue on another device, save the state block and paste it there.

<div class="buttons">
<button type="button" class="ghost" data-state="save">Save state</button>
<button type="button" class="ghost" data-state="load">Resume from the block below</button>
<button type="button" class="ghost" data-state="clear">Forget all progress</button>
</div>
<textarea class="statebox" id="statebox" aria-label="State block" placeholder="A saved state block appears here, and is copied to the clipboard. To resume, paste a block here and press Resume." spellcheck="false"></textarea>

| Button | What it does |
|---|---|
| Save state | Writes your progress as a block of text into the box and copies it to the clipboard. Keep it in a note. |
| Resume from the block below | Reads a block that you pasted into the box and replaces the progress of this browser with it. |
| Forget all progress | Sets every topic back to 0. There is no undo, so save first if you are not sure. |

The block contains only task names and dates. It holds nothing about you and nothing from your cluster.
