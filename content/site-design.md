---
summary: How this site is put together: the generator, the cluster in the page, the Run buttons, the Visualize tab, the checks and the publishing, with the reason for each choice.
time: 25 min
---

This chapter is about the site itself. Read it if you want to change the course, build something similar, or simply know what happens when you press **Run**. Everything described here is in the [repository](https://github.com/englishcompiler/kubernetes-bootcamp).

## The goals

Four goals decided most of the design.

| Goal | What follows from it |
|---|---|
| Notes you can run | Commands sit inside the text, each with a button, next to a terminal that stays open while you read. |
| Nothing to install, no account | The cluster must run in the browser, and progress must be stored in the browser. |
| No server | The site is static files. That makes it free to host and impossible to overload, and it means even the container images must be plain files. |
| Honest checks | A task is checked against the real state of the cluster, and every command in the course is run against a real cluster before the site is published. |

## The pieces

There are two halves. The upper part of the picture happens once, when the site is built. The lower part happens in your browser.

```mermaid
flowchart TD
  md["content/*.md<br/>the chapters"] --> gen["scripts/build.mjs<br/>the generator"]
  src["src/<br/>page shell, scripts, styles"] --> gen
  imgs["images.json<br/>list of images"] --> reg["scripts/registry.mjs"]
  reg --> regdir["registry/<br/>image layers as files"]
  eng["Tabernetes package<br/>Kubernetes as WebAssembly"] --> dist
  gen --> dist["dist/<br/>the finished site"]
  regdir --> dist
  dist -->|"scripts/deploy.mjs"| pages["GitHub Pages<br/>static hosting"]
  pages -->|"pages and scripts"| page["The page in your browser<br/>app.js, viz.js"]
  pages -->|"image layers"| cluster["The cluster in your browser<br/>control plane and two nodes"]
  page --> cluster
```

| Folder | What is in it |
|---|---|
| `content/` | One Markdown file per chapter, and `course.json`: the parts, the chapter order and the list of skills. |
| `src/` | `template.html` (the page shell), `site.css`, `app.js` (navigation, buttons, progress, the cluster panel), `viz.js` (the Visualize tab), `shell.js` (splits a block into commands), `probe.html` (the hidden second session). |
| `scripts/` | `build.mjs` (generator and linter), `registry.mjs` (images), `test.mjs` (runs every chapter against a real cluster), `diagrams.mjs` (checks every diagram), `ui.mjs` (tests the site in a browser), `serve.mjs` (local web server), `deploy.mjs` (publishing), `lab.mjs` (run any commands in a fresh cluster from the command line). |
| `images/app/` | The demo application, one Go file without dependencies. |
| `lab/` | The full local lab that the *Your machine* parts refer to: a kind cluster, a Helm chart, a pipeline, break scripts and cloud templates. Described in [[automation-index]]. |
| `docs/AUTHORING.md` | The rules for writing a chapter: every block type, the shape of a chapter, what the browser cluster can and cannot do. |

## From Markdown to a page

A chapter is ordinary Markdown with a few special code blocks. The generator turns each of them into an interactive element.

| In the Markdown file | Becomes |
|---|---|
| ` ```sh run ` | A *Cluster terminal* block with **Run** and **Copy** |
| ` ```yaml file=web.yaml apply ` | A file block that the page saves into the terminal, with **Apply** |
| ` ```sh local ` | A *Your machine* block with **Copy** only |
| ` ```output ` | Example output |
| ` ```mermaid ` | A diagram, drawn in the browser by Mermaid |
| ` ```predict ` | A folded question with its answer |
| ` ```task id=... ` | A task with a test, a hint and a solution |
| ` ```setup ` | A button that resets and prepares the cluster |
| `> [!WHY]` and friends | A coloured note |
| `[[deployments]]` | A link to another chapter |

The generator (`scripts/build.mjs`, about 500 lines, one dependency: markdown-it) does four more things:

1. **It writes every page as complete HTML.** The text is readable without JavaScript, by search engines and by screen readers. JavaScript adds the cluster, the buttons and the progress.
2. **It lints.** A command that uses a tool the browser terminal does not have, an image that the site does not serve, a link to a chapter that does not exist, a task without a solution: each stops the build with the file name and the reason.
3. **It records the steps of each chapter** in page order (prepare, file, run, task), which is what the chapter test replays.
4. **It writes two data files:** `course.json` (chapters, tasks and skills, for the progress display) and `search.json` (one entry per section, for the search box).

> [!WHY]
> A general site generator would have rendered the Markdown, but the special blocks, the lint rules and the list of steps for the tests are the actual work. A small generator of its own keeps all three in one place and has nothing to upgrade.

## The look of a page

A chapter is long, so the page is built to be scanned first and read second.

| Part of the look | What it does |
|---|---|
| A thick band above every section, in one of five colours | Says what kind of section follows: blue explains, green is your turn, red is what goes wrong, amber leads outside the page, black is the summary. The generator picks the colour from the section's title. |
| A counter such as `3 / 9` under the band | Shows where you are in the chapter. |
| The facts under the title | Reading time, and the number of tasks, command blocks, diagrams and sections. |
| "In this chapter" | Every section as a link, numbered in its colour. |
| Soft grey panels | Hold code, contents and setup steps. The coloured left edge of a code block says where it runs: blue here, amber on your machine. |
| Boxes with a strong outline | Mark what must not be missed: tasks (green), mistakes (red), your own machine and predictions (amber), "What to remember" (black). |
| Text at most 70 characters wide, tables and diagrams wider | Lines stay easy to follow while wide content gets room. |
| One typeface in two weights | Figtree: heavy for headings, regular for text. It is served by the site itself, so nothing is loaded from elsewhere. |

The colours come in a light and a dark set with the same meanings, and each pair was chosen so that text stays readable against its background. Diagrams take their colours from the same variables and are drawn again when you switch theme.

> [!WHY]
> Colour carries meaning only if it is used sparingly and always for the same thing. Four colours and black are few enough to learn in a minute.

## The cluster in the page

The engine is [Tabernetes](https://github.com/jkroepke/tabernetes), used as published. It contains the real Kubernetes programs compiled to WebAssembly:

- **The control plane** (API server, an etcd-compatible store, controller manager, scheduler) runs in a background worker that all sessions of the site share.
- **Each session is a node.** The visible terminal registers as `tab-1`. The site opens `probe.html` in a hidden frame, which registers as `tab-2`. A chapter that asks for three or four nodes gets more hidden frames.
- **Each pod runs an unmodified `linux/arm64` image** on a Linux kernel that is itself compiled to WebAssembly, with an emulated CPU. That is why real images work, and why pods are slower than on a server.
- **Pod networking** is implemented in the page: pods reach each other, Services and cluster DNS work between pods, and NetworkPolicy is enforced. Nothing leaves the browser.

The hidden second session has three jobs: it is the second node, it reads the cluster for the Visualize tab, and it runs task checks. Because it is a separate session, a long command in the visible terminal never blocks a check or the picture.

### Images without a registry server

A container registry is an HTTP API, but pulling an image needs only two kinds of GET request: one for the manifest (the list of layers) and one for each layer. `scripts/registry.mjs` downloads the images named in `images.json` from their public registries, verifies every digest, and writes them as files in exactly the paths those requests use:

```output
registry/v2/library/busybox/manifests/1.37
registry/v2/library/busybox/blobs/sha256:a820ce83...
```

Any static web server then acts as a read-only registry. The cluster is told to pull from this site, so there is no second origin and no cross-origin set-up.

The demo image `bootcamp/app` is built by the same script **without Docker**: the Go compiler produces a Linux binary, the script packs it into a layer (a tar archive), writes the image configuration and the manifest as JSON, and puts the new layer on top of the busybox layer. An image is only that: some archives and two JSON files. The [[containers]] chapter uses this fact.

## What happens when you press Run

Look at who talks to whom. The page never sends your commands anywhere except into the terminal of your own cluster.

```mermaid
sequenceDiagram
  participant you as You
  participant page as Page (app.js)
  participant viz as Visualize (viz.js)
  participant term as Visible terminal
  participant helper as Hidden session
  you->>page: press Run
  page->>term: save the chapter's files (hidden)
  loop each command of the block
    page->>viz: bring the picture up to date
    viz->>helper: kubectl get everything
    page->>viz: this command starts now
    page->>term: type the command and Enter
    term-->>page: the prompt is back
  end
  viz->>helper: kubectl get everything, about once a second
  helper-->>viz: objects and events
  viz-->>you: what changed, who did it, the cluster now
```

Details that matter:

- **One command at a time.** `shell.js` splits a block into statements. It keeps continued lines, pipes, quoted text and loops together. Each statement is typed as one line, and the page waits until the prompt returns before it types the next. This is why a block with `kubectl rollout status` in the middle behaves the same as when you type it.
- **Files come first.** Every file block of the chapter is written into the terminal's home folder before the first command, by a hidden command. A reset wipes the files, so they are written again after it.
- **Typing by hand counts.** When you press Enter in the terminal, the page reads the line at the prompt and tells the Visualize tab that this command has started.
- **Stop** sends the Ctrl-C character to the terminal. **Reset** asks the engine to wipe its state, then opens the hidden sessions again and waits until all nodes are ready.

## How the Visualize tab works

The tab has no special access to the cluster. It asks the same API that you do, through `kubectl`, and compares answers.

```mermaid
flowchart TD
  poll["Every 0.3 to 3 seconds:<br/>one kubectl get of 26 kinds, as JSON"] --> strip["Drop secret values,<br/>keep only key names"]
  strip --> facts["Reduce each object to a few facts<br/>status, ready, node, image, replicas, selector"]
  facts --> diff["Compare with the facts of the last look"]
  diff --> file["File the differences under the last<br/>command that changed something"]
  events["Events of the cluster"] --> who["Who acted: controllers,<br/>scheduler, kubelet"]
  file --> draw["Draw: what changed"]
  who --> draw
  facts --> map["Draw: the cluster now"]
```

| Decision | Reason |
|---|---|
| Polling, not a watch | One request for everything is about a tenth of a second and 100 KB here. It is simple, and it cannot fall out of step. The interval is short right after a command and longer when nothing happens or the tab is in the background. |
| Compare a few *facts* per object, not the whole object | Kubernetes updates many fields that say nothing to a learner (timestamps, generations, managed fields). Comparing only status, readiness, node, image, replica counts, selectors and labels gives lines such as `ready: 1/2 → 2/2`. |
| Changes belong to the last command that *changed* something | A rollout continues for seconds after `kubectl apply` returns, while you already run `kubectl get pods`. If each command got its own list, the pods would be filed under `get pods`. So read-only commands (`get`, `describe`, `logs`, `rollout status`, `wait` and the like) start no new list. The tab says that they only read. |
| "Who acted" comes from Events | Every Kubernetes event names the component that reported it: `deployment-controller`, `replicaset-controller`, `default-scheduler`, `kubelet`. The row of five stations lights up from those names. Nothing is guessed. |
| Pod status is computed the way `kubectl` does it | The `STATUS` column of `kubectl get pods` is not a field of the pod. It is derived from the container states. The tab uses the same rules, so the chip says `CrashLoopBackOff` exactly when the terminal does. |
| Services explain themselves | For a Service without ready endpoints the tab checks three things in order: does any pod have the selector's labels, is any of them ready, does the target port exist on the pods. Those are the three usual causes. |
| Secret values never reach the page's memory | They are deleted from the answer before anything else looks at it. Only the names of the keys are shown. |
| A drill's preparation is not listed | After a hidden set-up the tab starts from a clean slate, because a list of what the set-up broke would be the solution. |

## How progress is stored

Progress is one small JSON object in the browser's local storage: the ids of passed tasks and of opened chapters, with dates. Levels are not stored. They are computed each time from that object and from `course.json`, with the rules on [[progress|the skill map page]]. Changing a rule or adding a task therefore never corrupts anyone's progress.

**Save state** encodes the same object as text. There is no account and no server, and so nothing to leak.

## How the site is checked

A course that teaches commands must not contain a command that fails. Five checks run before publishing, from fast to slow.

| Check | Command | What it proves |
|---|---|---|
| Lint | `node scripts/build.mjs --lint` | Every block is well formed and uses only tools and images that exist in the browser cluster. Every link has a target. |
| Diagrams | `node scripts/diagrams.mjs` | Every diagram parses with the same Mermaid that the site ships, and none is too wide. |
| Links | `node scripts/links.mjs` | Every link to another site in the text answers. Sites that refuse automated requests are listed separately, to be opened by hand. |
| Chapters | `node scripts/test.mjs` | For each chapter, in a fresh cluster in a headless browser: every prepare step works, every command exits successfully (or fails where the text says it will), every task's test fails before its solution and passes after it. |
| Site | `node scripts/ui.mjs` | The page loads without errors, the cluster starts, **Run** types, the Visualize tab reports the change under the right command, a hand-typed command is noticed, moving to another chapter keeps the cluster, search and reset work, and the phone layout does not overflow. |

The chapter test uses the same engine and the same images as the site, so "it passed" means "it works for the reader". It also found most of the differences between this cluster and a real one that the [[lab-tour#what-is-different-from-a-real-cluster|lab tour]] lists.

## Publishing

`scripts/deploy.mjs` builds the site and pushes the result as the single commit of the branch `gh-pages`. GitHub Pages serves that branch. The source lives on `main`.

- **Why a branch and not a workflow:** the built site is plain files, and pushing a branch needs no build minutes and no extra permissions. A CI workflow that runs the four checks and then the same script is the natural next step. The [[ci-pipelines]] chapter shows the shape.
- **Why one forced commit:** the branch holds about 100 MB of generated files (the engine, the image layers). Their history has no value and would only grow the repository.
- **Why `registry/` is not on `main`:** it is build output, and some file names contain a colon, which Windows cannot check out. `npm run images` recreates it.
- **The base path:** a project site is served under `/kubernetes-bootcamp/`. Every link and every asset path is written with that prefix at build time, and the local server uses the same prefix, so what works locally works when published.

## Limits, and what would lift them

| Limit | Cause | What would change it |
|---|---|---|
| No Helm, `curl` or `jq` in the terminal | The published engine release does not include them. | A newer engine release that does. The course text marks these parts as *Your machine*, so nothing else has to change. |
| Eight pods per node, slow pods | Each pod is a virtual machine in WebAssembly. | Nothing short of a real machine. |
| No metrics, no ingress controller, no outside traffic | They need components that cannot run in a page. | The local lab in `lab/` covers them. |
| Progress is tied to one browser | No server, by design. | The save and resume block. |
| Needs a current browser | Pods need a recent WebAssembly feature. | Time. |

## Run it yourself

```sh local
git clone https://github.com/englishcompiler/kubernetes-bootcamp
cd kubernetes-bootcamp
npm install

npm run images     # downloads and builds the container images into ./registry (needs Go)
npm run build      # writes ./dist
npm run serve      # http://127.0.0.1:4173/kubernetes-bootcamp/
```

The checks need Google Chrome on the machine:

```sh local
node scripts/build.mjs --lint            # all chapters
node scripts/diagrams.mjs
node scripts/test.mjs deployments        # one chapter, or none for all
node scripts/ui.mjs
node scripts/lab.mjs -c 'kubectl get nodes'   # any commands, in a fresh cluster
```

To add a chapter: add its slug and title to `content/course.json`, write `content/<slug>.md` following `docs/AUTHORING.md`, and run the lint and the chapter test for it.

## Go deeper

- [Tabernetes: architecture](https://github.com/jkroepke/tabernetes/wiki/Architecture): the engine's wiki. Follows `kubectl run` to a running pod and lists the changes made to Kubernetes.
- [Tabernetes: pods](https://github.com/jkroepke/tabernetes/wiki/Pods): how each pod gets its own WebAssembly Linux kernel, and how images and volumes work.
- [WebAssembly concepts](https://developer.mozilla.org/en-US/docs/WebAssembly/Guides/Concepts): MDN. What WebAssembly is and how it runs next to JavaScript.
- [Mermaid flowchart syntax](https://mermaid.js.org/syntax/flowchart.html): the Mermaid documentation, for drawing diagrams like the ones in this course.
- [markdown-it](https://github.com/markdown-it/markdown-it): the Markdown parser behind the generator, with its rules for writing plugins.
