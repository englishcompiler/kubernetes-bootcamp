---
summary: Pick your next goal and find the documentation, courses, labs, books, certifications and projects that take you there.
time: 25 min
---

You finished the course, or you want a second explanation of one part of it. There is far more Kubernetes material than anyone can read. This page is a short map of the good places, so that you spend your time learning instead of searching.

## How to use this page

Do not read every link. Pick **one goal**, choose **one main resource** for it, and practise on a cluster while you go. Come back when you finish.

The loop below is the same whatever the goal. Look at the arrow that goes back: building something shows you what to read next.

```mermaid
flowchart TD
  goal["1 Pick one goal"] --> main["2 Choose one course or book"]
  main --> practise["3 Practise on a cluster"]
  practise --> build["4 Build a project of your own"]
  build --> gap["5 Note what you did not understand"]
  gap --> docs["6 Read the official page for it"]
  docs --> practise
```

How to read the tables:

| Column | Values |
|---|---|
| Cost | **Free**: nothing to pay. **Online**: a book you can read free in the browser. **Part**: some free, some paid. **Paid**: you pay. |
| Level | **B** beginner (you can start now), **I** intermediate (after this course), **A** advanced (after some real work) |

> [!NOTE]
> Checked in December 2026. Prices, course contents and web addresses change: look at the page before you pay.

## What next, by goal

Start in the row that matches what you want.

| Your goal | Start here | Then | Practise in |
|---|---|---|---|
| Get certified | [CNCF exam curricula](https://github.com/cncf/curriculum) (free, B) | [Certifications](#certifications) below | [Killercoda](https://killercoda.com/kubernetes) (part, B) |
| Run production clusters | [Production environment](https://kubernetes.io/docs/setup/production-environment/) (free, I) | [Site Reliability Workbook](https://sre.google/workbook/table-of-contents/) (online, I) | [[project-shop]], then [[break-fix-drills]] |
| Become a platform engineer | [CNCF Platforms white paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/) (free, I) | [Maturity model](https://tag-app-delivery.cncf.io/whitepapers/platform-eng-maturity-model/) (free, I) | [[platform-map]], [[argo-cd]] |
| Go deep on networking | [The Kubernetes network model](https://kubernetes.io/docs/concepts/services-networking/) (free, I) | [The Kubernetes Networking Guide](https://www.tkng.io/) (free, A) | [Network policy recipes](https://github.com/ahmetb/kubernetes-network-policy-recipes) (free, I) |
| Go deep on security | [Security checklist](https://kubernetes.io/docs/concepts/security/security-checklist/) (free, I) | [OWASP Kubernetes Top Ten](https://kubernetes-top10.owasp.org/) (free, I) | [Kubernetes Goat](https://madhuakula.com/kubernetes-goat/) (free, I) |
| Go deep on AWS | [What is Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html) (free, B) | [EKS best practices](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html) (free, I) | [EKS Workshop](https://www.eksworkshop.com/) (free text, the AWS resources cost money, I) |

## Official documentation to bookmark

The Kubernetes documentation has three kinds of page. Knowing which one you need saves time: **concepts** explain, **tasks** show how, **reference** lists every field.

| Topic | Page | By | Good for | Cost | Level |
|---|---|---|---|---|---|
| How-to | [Tasks](https://kubernetes.io/docs/tasks/) | Kubernetes project | one job, step by step | Free | B |
| Lookup | [Reference](https://kubernetes.io/docs/reference/) | Kubernetes project | API, commands, flags | Free | I |
| Fields | [Kubernetes API](https://kubernetes.io/docs/reference/kubernetes-api/) | Kubernetes project | every field of every kind | Free | I |
| Commands | [kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/) | Kubernetes project | the everyday commands | Free | B |
| Networking | [Services and networking](https://kubernetes.io/docs/concepts/services-networking/) | Kubernetes project | Services, DNS, Ingress, policies | Free | I |
| Gateway | [Gateway API](https://gateway-api.sigs.k8s.io/docs/) | Kubernetes SIG Network | the newer way to take traffic in | Free | I |
| Security | [Security](https://kubernetes.io/docs/concepts/security/) | Kubernetes project | identity, pod security, secrets | Free | I |
| Operations | [Cluster administration](https://kubernetes.io/docs/concepts/cluster-administration/) | Kubernetes project | planning and running a cluster | Free | I |
| Faults | [Monitoring, logging and debugging](https://kubernetes.io/docs/tasks/debug/) | Kubernetes project | finding what is wrong | Free | I |

## Free courses and labs

Reading is not enough. Each of these puts your hands on something.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Kubernetes basics](https://kubernetes.io/docs/tutorials/kubernetes-basics/) | Kubernetes project | a second, short tour of the basics | Free | B |
| [Kubernetes tutorials](https://kubernetes.io/docs/tutorials/) | Kubernetes project | longer guided exercises | Free | B |
| [Introduction to Kubernetes (LFS158)](https://training.linuxfoundation.org/training/introduction-to-kubernetes/) | Linux Foundation | a self-paced course from the start; needs an account | Free | B |
| [Killercoda scenarios](https://killercoda.com/kubernetes) | Killercoda | short guided tasks in the browser | Part | B |
| [Killercoda playground](https://killercoda.com/playgrounds/scenario/kubernetes) | Killercoda | a throwaway `kubeadm` cluster; the free account asks once for a card to verify you | Part | B |
| [iximiuz Labs playgrounds](https://labs.iximiuz.com/playgrounds) | iximiuz Labs | real virtual machines for Linux, containers and clusters; free daily time is limited | Part | I |
| [iximiuz Labs challenges](https://labs.iximiuz.com/challenges) | Ivan Velichko and other authors | problems that are checked for you | Part | I |
| [EKS Workshop](https://www.eksworkshop.com/) | Amazon Web Services | guided labs on a real EKS cluster; AWS bills you for it | Part | I |
| [Kubernetes The Hard Way](https://github.com/kelseyhightower/kubernetes-the-hard-way) | Kelsey Hightower | building a cluster by hand to understand every part | Free | A |

> [!NOTE]
> Older guides send you to "Play with Kubernetes". It was retired in March 2026. Use Killercoda, iximiuz Labs, or `kind` on your own machine ([[lab-tour#your-own-machine|how to set it up]]).

## Paid courses

These are widely used. They differ in style, so try a free sample before you pay. The order here means nothing.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [CKA course](https://kodekloud.com/courses/cka-certification-course-certified-kubernetes-administrator/) | KodeKloud | video lessons with labs in the browser, aimed at the exam ([plans](https://kodekloud.com/pricing)) | Paid | B |
| [Kubernetes Fundamentals (LFS258)](https://training.linuxfoundation.org/training/kubernetes-fundamentals/) | Linux Foundation | the administrator track; USD 299 for the course alone | Paid | I |
| [Kubernetes for Developers (LFD259)](https://training.linuxfoundation.org/training/kubernetes-for-developers/) | Linux Foundation | building and running applications; USD 299 | Paid | I |
| [Security Essentials (LFS260)](https://training.linuxfoundation.org/training/kubernetes-security-essentials-lfs260/) | Linux Foundation | the security track; USD 299 | Paid | A |
| [A Cloud Guru](https://www.pluralsight.com/cloud-guru) | Pluralsight | cloud and Kubernetes courses with sandboxes, by subscription | Paid | B |

## Certifications

A certificate shows an employer that you passed a standard test. It does not replace experience. The CNCF (Cloud Native Computing Foundation, the home of Kubernetes) and the Linux Foundation run five Kubernetes exams.

The arrows show a sensible order. Only one of them is a rule: you must pass CKA before you may take CKS.

```mermaid
flowchart TD
  kcna["KCNA<br/>foundations"] --> cka["CKA<br/>administrator"]
  kcna --> ckad["CKAD<br/>developer"]
  kcna --> kcsa["KCSA<br/>security foundations"]
  cka -->|"required"| cks["CKS<br/>security specialist"]
  kcsa --> cks
```

| Exam | What it tests | Form | Cost | Level |
|---|---|---|---|---|
| [KCNA](https://www.cncf.io/training/certification/kcna/) by CNCF | Kubernetes and cloud native ideas | multiple choice | Paid, USD 250 | B |
| [KCSA](https://www.cncf.io/training/certification/kcsa/) by CNCF | cloud and cluster security ideas | multiple choice | Paid, USD 250 | B |
| [CKA](https://www.cncf.io/training/certification/cka/) by CNCF | install, run and repair a cluster; troubleshooting is the largest part | tasks on a command line, 2 hours | Paid, USD 445 | I |
| [CKAD](https://www.cncf.io/training/certification/ckad/) by CNCF | design, deploy and observe applications | tasks on a command line, 2 hours | Paid, USD 445 | I |
| [CKS](https://www.cncf.io/training/certification/cks/) by CNCF | harden clusters, supply chain, runtime security | tasks on a command line, 2 hours | Paid, USD 445 | A |

Each price includes one free retake, and each certificate is valid for two years. Holding all five earns the title [Kubestronaut](https://www.cncf.io/training/kubestronaut/).

To prepare:

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Exam curricula](https://github.com/cncf/curriculum) | CNCF | the exact topics and weights; use it as your checklist | Free | B |
| [Resources allowed in the exam](https://docs.linuxfoundation.org/tc-docs/certification/certification-resources-allowed) | Linux Foundation | which documentation sites you may open; practise searching them | Free | I |
| [Candidate handbook](https://docs.linuxfoundation.org/tc-docs/certification/lf-handbook2) | Linux Foundation | rules, identity check, how proctoring works | Free | B |
| [Killer Shell simulators](https://killer.sh/) | Killer Shell | practice exams that are close to the real form; two sessions come with a CKA, CKAD or CKS purchase | Paid | I |

> [!TIP]
> The command-line exams reward speed. Practise `kubectl create ... --dry-run=client -o yaml` and `kubectl explain` until you do not have to think ([[commands]]).

## Books

### Free to read online

| Book | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Site Reliability Engineering](https://sre.google/sre-book/table-of-contents/) | Google | how a large operator thinks about reliability | Online | I |
| [The Site Reliability Workbook](https://sre.google/workbook/table-of-contents/) | Google | the same ideas as practical recipes | Online | I |
| [Building Secure and Reliable Systems](https://google.github.io/building-secure-and-reliable-systems/raw/toc.html) | Google | security and reliability designed together | Online | A |
| [Kubernetes Patterns, 2nd edition](https://www.redhat.com/rhdc/managed-files/cl-oreilly-kubernetes-patterns-ebook-399085-202306-en.pdf) | Bilgin Ibryam and Roland Huss (PDF hosted by Red Hat) | named, reusable ways to build on Kubernetes | Free | I |
| [The Linux Command Line](https://linuxcommand.org/tlcl.php) | William Shotts | the shell skills everything else sits on | Free | B |

### Paid

| Book | By | Good for | Cost | Level |
|---|---|---|---|---|
| [The Kubernetes Book](https://leanpub.com/thekubernetesbook) | Nigel Poulton | a clear first book | Paid | B |
| [Kubernetes in Action, 2nd edition](https://www.manning.com/books/kubernetes-in-action-second-edition) | Marko Lukša and Kevin Conner (Manning) | a long, detailed explanation of how it all works | Paid | I |
| [Designing Data-Intensive Applications](https://dataintensive.net/) | Martin Kleppmann | replication, consistency and why data is hard | Paid | A |
| [Systems Performance, 2nd edition](https://www.brendangregg.com/systems-performance-2nd-edition-book.html) | Brendan Gregg | finding why a system is slow | Paid | A |

## Best-practice guides

Use these as a review list before something goes to production. Do not try to apply all of one in a day.

| Guide | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Configuration good practices](https://kubernetes.io/blog/2025/11/25/configuration-good-practices/) | Kubernetes blog | tidy, safe manifests | Free | B |
| [Production readiness checklist](https://learnkube.com/production-best-practices) | LearnKube | a go-live checklist for one application | Free | I |
| [Security checklist](https://kubernetes.io/docs/concepts/security/security-checklist/) | Kubernetes project | the cluster baseline | Free | I |
| [Application security checklist](https://kubernetes.io/docs/concepts/security/application-security-checklist/) | Kubernetes project | the baseline for developers | Free | I |
| [EKS best practices](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html) | Amazon Web Services | clusters on AWS, with reasons | Free | I |
| [GKE best practices](https://docs.cloud.google.com/kubernetes-engine/docs/best-practices) | Google Cloud | clusters on Google Cloud | Free | I |
| [AKS best practices](https://learn.microsoft.com/en-us/azure/aks/best-practices) | Microsoft | clusters on Azure | Free | I |
| [Kubernetes Hardening Guide](https://www.cisa.gov/news-events/alerts/2022/03/15/updated-kubernetes-hardening-guide) | US agencies NSA and CISA | threats and defences; from 2022, so check newer features elsewhere | Free | A |
| [CIS Kubernetes Benchmark](https://www.cisecurity.org/benchmark/kubernetes) | Center for Internet Security | a numbered list of settings to audit; the download asks for your details | Free | A |
| [kube-bench](https://github.com/aquasecurity/kube-bench) | Aqua Security | runs the CIS checks against a cluster | Free | A |
| [OWASP Kubernetes Top Ten](https://kubernetes-top10.owasp.org/) | OWASP | the most common security risks | Free | I |
| [Kubernetes security cheat sheet](https://cheatsheetseries.owasp.org/cheatsheets/Kubernetes_Security_Cheat_Sheet.html) | OWASP | short, practical measures | Free | I |

## The platform tools, one by one

The part "Platform tools" introduces these. [[platform-map]] says when each is worth adding. For every tool, read the official start page, try the tutorial on a local cluster, and only then plan for production.

### Delivery: Argo CD, Argo Rollouts, Flux

See [[argo-cd]] and [[argo-rollouts]]. **GitOps** means that a program in the cluster keeps it equal to what is written in a git repository ([[gitops]]).

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Argo CD documentation](https://argo-cd.readthedocs.io/en/stable/) | Argo project | the main reference, with [core concepts](https://argo-cd.readthedocs.io/en/stable/core_concepts/) | Free | I |
| [Argo CD getting started](https://argo-cd.readthedocs.io/en/stable/getting_started/) | Argo project | your first application | Free | B |
| [Argo CD best practices](https://argo-cd.readthedocs.io/en/stable/user-guide/best_practices/) | Argo project | how to lay out repositories | Free | I |
| [Introduction to GitOps and Argo CD](https://academy.akuity.io/courses/gitops-argocd-intro) | Akuity | a guided course with a lab | Free | B |
| [Argo Rollouts documentation](https://argo-rollouts.readthedocs.io/en/stable/) | Argo project | canary and blue-green releases | Free | I |
| [Rollouts best practices](https://argo-rollouts.readthedocs.io/en/stable/best-practices/) | Argo project | when not to use it | Free | A |
| [Flux documentation](https://fluxcd.io/flux/) | Flux project | the other main GitOps tool | Free | I |
| [Get started with Flux](https://fluxcd.io/flux/get-started/) | Flux project | a first setup from a repository | Free | I |
| [OpenGitOps principles](https://opengitops.dev/) | CNCF working group | what GitOps means, without any tool | Free | B |

### Scaling: Karpenter and KEDA

See [[karpenter]] and [[keda]]. Karpenter adds and removes **nodes**. KEDA scales **pods** on events such as the length of a queue.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Karpenter documentation](https://karpenter.sh/docs/) | Karpenter project | NodePools and how nodes are chosen | Free | I |
| [Getting started with Karpenter](https://karpenter.sh/docs/getting-started/getting-started-with-karpenter/) | Karpenter project | a full setup on AWS; the cluster costs money | Free | I |
| [Karpenter best practices](https://docs.aws.amazon.com/eks/latest/best-practices/karpenter.html) | Amazon Web Services | production settings | Free | A |
| [Karpenter lab](https://www.eksworkshop.com/docs/fundamentals/compute/karpenter/) | Amazon Web Services | a guided exercise; the AWS resources cost money | Part | I |
| [KEDA concepts](https://keda.sh/docs/latest/concepts/) | KEDA project | ScaledObject, ScaledJob, scaling to zero | Free | I |
| [KEDA scalers](https://keda.sh/docs/latest/scalers/) | KEDA project | the list of event sources | Free | I |

### Policy: Kyverno, Gatekeeper and built-in policies

See [[policy-as-code]]. A **policy** is a rule that the cluster checks before it accepts an object.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Validating admission policy](https://kubernetes.io/docs/reference/access-authn-authz/validating-admission-policy/) | Kubernetes project | rules with nothing to install; start here | Free | I |
| [Kyverno quick start](https://kyverno.io/docs/introduction/quick-start/) | Kyverno project | check, change and create objects with YAML | Free | I |
| [Kyverno policy library](https://kyverno.io/policies/) | Kyverno project | ready-made policies | Free | I |
| [Gatekeeper documentation](https://open-policy-agent.github.io/gatekeeper/website/docs/) | Open Policy Agent project | constraints and templates | Free | I |
| [Gatekeeper library](https://open-policy-agent.github.io/gatekeeper-library/website/) | Open Policy Agent project | ready-made constraints | Free | I |

### Add-ons: certificates, secrets, DNS, backups

See [[platform-addons]].

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [cert-manager documentation](https://cert-manager.io/docs/) | cert-manager project | certificates that renew themselves | Free | I |
| [External Secrets Operator](https://external-secrets.io/latest/) | External Secrets project | copy secrets from an outside store into the cluster | Free | I |
| [External Secrets getting started](https://external-secrets.io/latest/introduction/getting-started/) | External Secrets project | install and first secret | Free | I |
| [ExternalDNS](https://kubernetes-sigs.github.io/external-dns/latest/) | Kubernetes SIG Network | DNS records made from Services and Ingresses | Free | I |
| [Velero basic install](https://velero.io/docs/main/basic-install/) | Velero project | install and storage setup (development version of the docs) | Free | I |
| [Velero examples](https://velero.io/docs/main/examples/) | Velero project | a backup and restore to try | Free | I |

### Service mesh and networking: Istio, Linkerd, Cilium

See [[service-mesh]]. A **service mesh** adds encryption, retries and traffic rules between your services without changing their code.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Istio documentation](https://istio.io/latest/docs/) | Istio project | the full reference | Free | I |
| [Istio ambient getting started](https://istio.io/latest/docs/ambient/getting-started/) | Istio project | the mode without a proxy in every pod | Free | I |
| [Istio best practices](https://istio.io/latest/docs/ops/best-practices/) | Istio project | deployment, security, traffic | Free | A |
| [Linkerd overview](https://linkerd.io/docs/overview/) | Linkerd project | how a smaller mesh works | Free | B |
| [Linkerd getting started](https://linkerd.io/docs/getting-started/) | Linkerd project | install and a sample app; a good first mesh exercise | Free | I |
| [Cilium documentation](https://docs.cilium.io/en/stable/) | Cilium project | eBPF networking and policies | Free | A |
| [Cilium quick installation](https://docs.cilium.io/en/stable/gettingstarted/k8s-install-default/) | Cilium project | try it on a local cluster | Free | I |
| [Isovalent labs](https://isovalent.com/labs/) | Isovalent, a Cilium vendor | guided labs on Cilium and eBPF | Free | I |
| [What is eBPF](https://ebpf.io/what-is-ebpf/) | eBPF community | the technology under Cilium: small safe programs in the Linux kernel | Free | I |

### Seeing what happens: OpenTelemetry, Prometheus, Grafana

See [[observability]].

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [OpenTelemetry documentation](https://opentelemetry.io/docs/) | OpenTelemetry project | traces, metrics, logs from your code | Free | I |
| [OpenTelemetry on Kubernetes](https://opentelemetry.io/docs/platforms/kubernetes/) | OpenTelemetry project | the Collector and its operator | Free | I |
| [OpenTelemetry demo](https://opentelemetry.io/docs/demo/) | OpenTelemetry project | a complete system to explore | Free | I |
| [Prometheus overview](https://prometheus.io/docs/introduction/overview/) | Prometheus project | what it is for, and what it is not | Free | B |
| [Prometheus getting started](https://prometheus.io/docs/prometheus/latest/getting_started/) | Prometheus project | run it and write first queries | Free | B |
| [PromQL cheat sheet](https://promlabs.com/promql-cheat-sheet/) | PromLabs | queries to copy | Free | I |
| [Grafana fundamentals](https://grafana.com/docs/grafana/latest/fundamentals/) | Grafana Labs | dashboards and data sources | Free | B |

### Building a platform: Crossplane and Backstage

A **platform** is what one team builds so that other teams can ship without asking for help each time.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Crossplane get started](https://docs.crossplane.io/latest/get-started/) | Crossplane project | manage cloud resources as Kubernetes objects | Free | A |
| [What is Backstage](https://backstage.io/docs/overview/what-is-backstage) | Backstage project | a developer portal with a list of all services | Free | I |
| [Platform engineering community](https://platformengineering.org/) | platformengineering.org | articles and events | Free | I |

## Staying current

Kubernetes has about three releases a year. You do not need to follow everything. One habit is enough: read the release announcement, and check what was **removed** before you upgrade.

| Resource | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Releases](https://kubernetes.io/releases/) | Kubernetes project | which versions are supported, and until when | Free | B |
| [Deprecation guide](https://kubernetes.io/docs/reference/using-api/deprecation-guide/) | Kubernetes project | APIs that disappear | Free | I |
| [Kubernetes blog](https://kubernetes.io/blog/) | Kubernetes project | new features explained | Free | I |
| [Last Week in Kubernetes Development](https://lwkd.info/) | community authors | what changed in the code this week | Free | A |
| [SRE Weekly](https://sreweekly.com/) | SRE Weekly | a newsletter on reliability and outages | Free | I |
| [Kubernetes Podcast](https://kubernetespodcast.com/) | Google | news and interviews | Free | I |
| [KubeFM](https://kube.fm/) | KubeFM | people describing problems they solved | Free | I |
| [CNCF videos](https://www.youtube.com/@cncf) | CNCF | recorded conference talks | Free | I |
| [KubeCon + CloudNativeCon](https://www.cncf.io/kubecon-cloudnativecon-events/) | CNCF | the main conference; tickets cost money, talks appear online later | Part | I |
| [CNCF Landscape](https://landscape.cncf.io/) | CNCF | the map of projects and products | Free | I |

Where to ask questions:

| Place | By | Good for | Cost | Level |
|---|---|---|---|---|
| [Discuss Kubernetes](https://discuss.kubernetes.io/) | Kubernetes project | longer questions that others can find later | Free | B |
| [Kubernetes Slack](https://slack.k8s.io/) | Kubernetes project | quick questions; needs an account | Free | B |
| [Local community groups](https://community.cncf.io/) | CNCF | meet-ups near you and online | Free | B |

> [!TIP]
> A good question states what you wanted, what happened, the exact error, the version and what you already tried. Remove secrets, host names and account numbers before you paste anything.

## After each part of this course

Finished a part and want one or two things more? Take them from this table.

| Part | Read or do next | Then |
|---|---|---|
| Start | [Kubernetes basics](https://kubernetes.io/docs/tutorials/kubernetes-basics/) (free, B) | [[why-kubernetes]] |
| Foundations | [The Linux Command Line](https://linuxcommand.org/tlcl.php) (free, B) | [Dockerfile best practices](https://docs.docker.com/build/building/best-practices/) (free, I) |
| Core objects | [Kubernetes Patterns](https://www.redhat.com/rhdc/managed-files/cl-oreilly-kubernetes-patterns-ebook-399085-202306-en.pdf) (free, I) | [Configuration good practices](https://kubernetes.io/blog/2025/11/25/configuration-good-practices/) (free, B) |
| Networking | [The Kubernetes Networking Guide](https://www.tkng.io/) (free, A) | [Network policy editor](https://editor.networkpolicy.io/) (free, B) |
| Security | [RBAC good practices](https://kubernetes.io/docs/concepts/security/rbac-good-practices/) (free, I) | [Secrets good practices](https://kubernetes.io/docs/concepts/security/secrets-good-practices/) (free, I) |
| Delivery and automation | [Helm chart best practices](https://helm.sh/docs/chart_best_practices/) (free, I) | [The Kubebuilder Book](https://book.kubebuilder.io/) (free, A), to write an operator |
| Platform tools | [CNCF Platforms white paper](https://tag-app-delivery.cncf.io/whitepapers/platforms/) (free, I) | [Choose boring technology](https://boringtechnology.club/) (free, B) |
| Operations | [Site Reliability Workbook](https://sre.google/workbook/table-of-contents/) (online, I) | [Failure stories](https://k8s.af/) (free, I) |
| Cloud | [EKS best practices](https://docs.aws.amazon.com/eks/latest/best-practices/introduction.html) (free, I) | [EKS Blueprints for Terraform](https://aws-ia.github.io/terraform-aws-eks-blueprints/) (free, A) |
| Projects | [Kubernetes The Hard Way](https://github.com/kelseyhightower/kubernetes-the-hard-way) (free, A) | the practice ideas below |
| Reference | [Kubernetes API](https://kubernetes.io/docs/reference/kubernetes-api/) (free, I) | [Cloud Native Glossary](https://glossary.cncf.io/) (free, B) |

For the delivery part, two more official starting points help when you automate: [GitHub Actions](https://docs.github.com/en/actions) (free, B) for pipelines and HashiCorp's [Terraform tutorials for Kubernetes](https://developer.hashicorp.com/terraform/tutorials/kubernetes) (free, I). For the supply chain: [Trivy](https://trivy.dev/docs/latest/guide/) (free, I) scans images, [Sigstore](https://docs.sigstore.dev/) (free, A) signs them, and [SLSA](https://slsa.dev/) (free, A) describes the levels of protection.

## Practice projects, easiest first

Projects teach what courses cannot: the mistakes are your own. Keep each one in a git repository, and write a short note on what broke.

The five stages build on each other.

```mermaid
flowchart TD
  one["1 Run one app well"] --> two["2 Deliver it from git"]
  two --> three["3 See it and alert on it"]
  three --> four["4 Secure and scale it"]
  four --> five["5 Lose it and get it back"]
```

| # | Build this | You practise | Done when |
|---|---|---|---|
| 1 | a small web app of your own on `kind`, with probes, limits and a ConfigMap | [[deployments]], [[config]] | an update causes no failed request |
| 2 | add a database with a volume, and a Job that backs it up | [[storage]], [[data-services]] | you delete everything and restore the data |
| 3 | package it with Helm or Kustomize, for two environments | [[helm]], [[kustomize]] | one command creates either environment |
| 4 | a pipeline that builds the image, and Argo CD that deploys it | [[ci-pipelines]], [[argo-cd]] | a commit reaches the cluster with no typed command |
| 5 | metrics, a dashboard, two alerts and a load test | [[observability]], [[performance-capacity]] | you can say what one pod can carry |
| 6 | NetworkPolicy, restricted pod security, least-privilege RBAC, policies | [[network-policy]], [[pod-security]], [[policy-as-code]] | a test of each forbidden action is refused |
| 7 | a canary release that aborts by itself | [[argo-rollouts]] | a bad version never reaches most users |
| 8 | a worker that scales from zero on a queue | [[keda]] | pods appear with work and disappear after it |
| 9 | the whole system on a cloud cluster from code | [[infrastructure-as-code]], [[eks-production]] | you destroy it and rebuild it in under an hour |

> [!WARNING]
> Cloud clusters cost money for every hour they exist. Set a budget alert before you create one, and delete load balancers and volumes when you finish.

## What to remember

- Pick one goal and one main resource. More links do not make you learn faster.
- Practise on a real cluster: `kind`, a browser lab, or a cloud account with a budget.
- When a blog and the official documentation disagree, check the documentation for your version.
- KCNA and KCSA test ideas; CKA, CKAD and CKS test what you can do at a command line, and CKS needs CKA first.
- Before an upgrade, read what was removed.
- Build projects, break them on purpose and write down what you learned.
