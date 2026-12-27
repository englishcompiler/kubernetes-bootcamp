# Kubernetes Bootcamp

A complete Kubernetes course as a notes-style website, with **a real Kubernetes cluster that runs in the browser**. Read a section, press **Run**, and watch what the command changed.

**Read it here: https://englishcompiler.github.io/kubernetes-bootcamp/**

- **From the beginning.** Starts at processes and containers, ends with releases, operations, incident handling and a production set-up on AWS. 63 chapters in 11 parts.
- **The modern toolbox, in depth.** A part of its own for the tools production clusters add: Argo CD, Argo Rollouts, Karpenter, KEDA, policy as code (admission policies, Kyverno, Gatekeeper), the usual add-ons (cert-manager, External Secrets, ExternalDNS, Velero and more) and service meshes (Istio, Linkerd, Cilium). Each chapter teaches the mechanism by hand in the browser cluster and the real tool on your own machine.
- **Easy to scan.** Every section starts with a coloured band that says what kind of section it is (how it works, your turn, what goes wrong, outside this page, remember), and every chapter opens with its facts and contents.
- **Where to go next.** Every chapter ends with a checked reading list, and one page collects the best guides, courses, books and practice sites.
- **A cluster in the page.** The Kubernetes API server, controllers, scheduler and `kubectl` run in your tab as WebAssembly, and pods run real container images. Nothing to install, no account, no server.
- **A Visualize tab.** After each command it shows what was created, changed and deleted, which component did it (API server, controllers, scheduler, kubelet), and the state of the cluster now.
- **Checked tasks and a skill map.** A task passes when your cluster is in the state it asks for. Each topic has a level from 0 to 5 that only goes up through checks, later review tasks and break-fix drills.
- **Automation included.** `lab/` holds a full local lab for the parts a browser cannot do: a kind cluster, a Helm chart, pipelines, break scripts, load tests and cloud templates.

## How it is built

| Part | Where | Notes |
|---|---|---|
| Chapters | `content/*.md`, `content/course.json` | Markdown with a few special blocks. The rules are in [docs/AUTHORING.md](docs/AUTHORING.md). |
| Generator | `scripts/build.mjs` | Markdown to static HTML, lint, search index. |
| Page | `src/` | Navigation, Run buttons, progress, the cluster panel (`app.js`) and the Visualize tab (`viz.js`). No framework. |
| Cluster | [Tabernetes](https://github.com/jkroepke/tabernetes) 2.2.0 | Used as published, from npm. |
| Images | `scripts/registry.mjs`, `images.json` | Copies public `linux/arm64` images into a folder that any static host can serve as a read-only registry, and builds the demo app (`images/app`) without Docker. |
| Checks | `scripts/test.mjs`, `diagrams.mjs`, `links.mjs`, `ui.mjs` | Every command and every task of every chapter is run against a real cluster in a headless browser. |

The chapter [How this site works](https://englishcompiler.github.io/kubernetes-bootcamp/site-design/) explains the design and the reasons in detail.

## Run it locally

Needs Node.js 22 or newer, Go 1.24 or newer (for the demo image) and, for the checks, Google Chrome.

```sh
npm install
npm run images     # container images into ./registry (about 50 MB, needs network)
npm run build      # the site into ./dist
npm run serve      # http://127.0.0.1:4173/kubernetes-bootcamp/
```

Checks:

```sh
node scripts/build.mjs --lint          # every chapter: blocks, tools, images, links
node scripts/diagrams.mjs              # every diagram parses
node scripts/links.mjs                 # every link to another site answers
node scripts/test.mjs                  # every chapter against a real cluster (slow); or: node scripts/test.mjs pods
node scripts/ui.mjs                    # the site itself in a browser
node scripts/lab.mjs -c 'kubectl get nodes'    # any commands in a fresh cluster
```

Publish (pushes the built site to the `gh-pages` branch):

```sh
npm run deploy
```

## What the browser cluster cannot do

Two to four nodes with eight pods each, no internet access from pods, no metrics, no ingress controller, and no Helm, Docker, `curl` or `jq` in the terminal. The course marks those parts as *Your machine* and gives the same exercise for a local `kind` cluster. Pods need Chrome or Edge 137, Firefox 153 or Safari 27, or newer.

## License

Text and code: [MIT](LICENSE). The published site also contains software of others under their own licenses, listed in [THIRD-PARTY.md](THIRD-PARTY.md).

Not affiliated with or endorsed by the Kubernetes project or the CNCF.
