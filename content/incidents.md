---
summary: Run a production incident calmly, write a runbook that works at 3 a.m., and learn from failures without blame.
time: 60 min
skills: incidents
---

An **incident** is an unplanned event that hurts users, or soon will, and needs people to act now. The technical fix is often small. What makes incidents long is confusion: nobody knows who decides, three people change things at once, and customers hear nothing. This chapter gives you the structure that prevents that, and shows how to turn each failure into a stronger system.

## The life of an incident

```mermaid
flowchart LR
  d["Detect"] --> t["Triage:<br/>how bad?"]
  t --> m["Mitigate:<br/>stop the harm"]
  m --> r["Resolve:<br/>fix the cause"]
  r --> l["Learn:<br/>postmortem"]
  l -.->|"better alerts and design"| d
```

**Mitigate** and **resolve** are different steps. Mitigating means users stop being hurt. Resolving means the fault is truly gone. You can mitigate in two minutes by rolling back and resolve next week.

## Severity levels

A **severity level** says how bad it is, so that everyone reacts with the right size. Agree the levels in advance. Example:

| Level | Means | Example for `shop` | Response |
|---|---|---|---|
| **SEV1** | most users cannot do the main thing, or data is lost or exposed | nobody can place an order | page now, incident commander, updates every 15 minutes |
| **SEV2** | a major function is degraded, or many users are affected | 10% of payments fail | page, updates every 30 minutes |
| **SEV3** | minor or limited impact with a workaround | order history is slow | handle in working hours |

When unsure, choose the higher level. Lowering it later is cheap; raising it after an hour is not.

## Roles

One person can hold several roles in a small team, but each role must have a name next to it.

| Role | Job | Does not |
|---|---|---|
| **Incident commander** | decides, coordinates, keeps the picture | type commands |
| **Operations** (one or more) | investigates and changes the system, says what they will do before doing it | talk to customers |
| **Communications** | informs users, support and managers on a schedule | guess about causes |
| **Scribe** | writes the timeline as it happens | interpret it |

```mermaid
sequenceDiagram
  participant O as Operations
  participant C as Commander
  participant M as Communications
  C->>O: What do we know? What will you try?
  O-->>C: Errors began at 10:41, after release 42. I want to roll back.
  C->>O: Go. Tell me when it is done.
  C->>M: SEV2, rolling back, next update 11:15
  M->>M: publish update
  O-->>C: Rollback done, errors falling
```

The rule that matters most: **changes go through one channel**. "I am restarting the api pods now" is said before it is done, so that two people never fight each other.

## The first ten minutes

1. **Acknowledge** the alert, so others know it is taken.
2. **Confirm** it is real: look at the user-facing graph or try the action yourself.
3. **State the impact** in one sentence: who, what, since when.
4. **Set the severity** and **declare** the incident: open one channel and one document.
5. **Name the roles.** Call for help early.
6. **Ask what changed**: releases, configuration, infrastructure, traffic, providers.
7. **Mitigate.**
8. **Send the first update**, even if it says only that you are looking.

### Mitigate before you diagnose

Understanding is for later. While users are hurt, choose the fastest safe action:

| Situation | Mitigation | Command idea |
|---|---|---|
| started with a release | **roll back** | `kubectl rollout undo deploy/api -n shop` |
| started with a feature | switch it off with a feature flag | your flag tool |
| one zone, node or pod is bad | **take it out**, fail over | `kubectl cordon <node>`, delete the pod |
| not enough capacity | **scale up** | `kubectl scale deploy/api --replicas=12` |
| overload | **shed load**: rate limit, turn off expensive features | gateway rate limit |
| a dependency is down | serve a reduced page, queue the work | application setting |

Two cautions. Save the evidence first if it takes seconds (logs, `describe`, a `-o yaml` copy), because a restart or rollback destroys it. And a rollback is not safe if the new version already changed data in a way the old one cannot read.

```predict
Error rate jumped two minutes after a release. A colleague says "let me find the bug first, it will take twenty minutes". What do you decide?
---
Roll back now. The timing points at the release, the rollback takes a minute and is reversible, and the logs stay for later study. Find the bug when nobody is being hurt.
```

## Communication

Write for someone who knows nothing about your system. Say what users see, what you are doing, and **when you will say more**. Keep that promise even when there is no news.

```text file=status-update.txt local
[SEV2] Orders failing for some customers
Time: 10:52 UTC        Status: investigating
Impact: about 1 in 10 orders fails with an error. Browsing works.
Started: 10:41 UTC
Doing now: rolling back the 10:39 release.
Next update: 11:15 UTC
```

```text file=handover.txt local
HANDOVER at 14:00 - incident commander: A -> B
Situation: mitigated by rollback at 10:58; cause not yet confirmed
Done: rollback, error rate normal since 11:03
Open: confirm cause; 214 failed orders to check with support
Watch: error rate on api; queue length of the worker
Do not: redeploy release 42
Next update due: 15:00, to the support channel
```

A handover ends when the new person says "I have command".

## Escalation

**Escalating** means asking for more people or authority. It is not failure. Escalate when:

- you have made no progress for 15 to 30 minutes;
- the severity is SEV1;
- you need access or knowledge you do not have;
- the fix is risky (deleting data, failing over a database) and needs a second opinion;
- there is a security or legal side (exposed data);
- you are too tired to think clearly.

Keep the contact list outside the system it describes, so you can read it when the system is down.

## Timelines

The scribe writes one line per event, with a time and, if possible, a link or a command. Afterwards nobody remembers the order, and the order is what explains the incident.

```text
10:39  release 42 of api starts
10:41  error rate rises from 0.1% to 9%
10:44  alert ShopApiHighErrorBurn pages on-call
10:47  incident declared, SEV2
10:56  decision: roll back
10:58  rollback complete
11:03  error rate normal
```

From this you can read **time to detect** (10:41 to 10:44), **time to mitigate** (10:41 to 11:03) and where the minutes went.

## Runbooks

A **runbook** is the written procedure for one alert or task. Its reader is tired, stressed and may not know the system. A good one contains:

- what the alert means, in users' terms;
- how to check that it is real and how bad it is;
- the first safe actions, as commands that can be copied;
- how to tell that they worked;
- how to undo them;
- when and whom to escalate to;
- links to dashboards, and the date it was last tested.

Branches, not essays.

```mermaid
flowchart TD
  a["High error rate on the shop API"] --> b{"Release in the<br/>last hour?"}
  b -->|yes| c["Roll back"]
  b -->|no| d{"Pods ready?"}
  d -->|no| e["Read events and logs"]
  d -->|yes| f{"Errors mention the<br/>database or cache?"}
  f -->|yes| g["Follow the database<br/>runbook"]
  f -->|no| h["Scale or escalate"]
```

### A complete example

````markdown
# Runbook: high error rate on the shop API

Alert: ShopApiHighErrorBurn (page). Owner: shop team. Last tested: <date>.

## What it means
More than 1.44% of API requests fail. Customers cannot order or see errors.

## 1. Confirm and size (2 minutes)
- Dashboard: https://grafana.example.com/d/shop-api
- kubectl get deploy,pods -n shop -l app=api -o wide
- kubectl get events -n shop --sort-by=.lastTimestamp | tail -n 20

Declare an incident if it lasts more than 5 minutes or exceeds 5% errors.

## 2. Was there a release?
- kubectl rollout history deploy/api -n shop
- If a release started shortly before the errors:
  - kubectl rollout undo deploy/api -n shop
  - kubectl rollout status deploy/api -n shop --timeout=3m
  - Do NOT roll back if the release ran a database migration that removed
    or renamed a column. Escalate instead.

## 3. Are the pods healthy?
- CrashLoopBackOff: kubectl logs -n shop <pod> --previous --tail=100
- Exit code 137: memory. Raise the limit:
  kubectl set resources deploy/api -n shop --limits=memory=1Gi
  (then put the same value into git, or it will be reverted)
- Pending: kubectl describe pod -n shop <pod>

## 4. What do the errors say?
- kubectl logs -n shop -l app=api --tail=200 --prefix | grep -i error
- "too many clients" or "timeout acquiring connection":
  see runbook "database connections". Do NOT add replicas.
- "connection refused" to the cache: kubectl get pods,endpointslices -n shop

## 5. Only CPU is high and traffic rose
- kubectl scale deploy/api -n shop --replicas=12   (normal: 6, maximum: 15)

## Done when
Error rate below 0.5% for 10 minutes and a test order succeeds.

## Escalate
After 20 minutes without progress: second on-call. Database symptoms: database
owner. Any sign of data exposure: security contact, immediately.
````

Test runbooks in a game day. Every command that fails there would have failed at night. When a step can be done by a program safely, automate it and delete the step.

## Blameless postmortems

A **postmortem** is a written review after an incident. **Blameless** means it assumes people acted reasonably with what they knew, and looks for what in the system let the failure happen. If people fear punishment, they hide the facts you need.

"Sam deleted the volume" ends the thinking. "One command, with no confirmation, run from a terminal that looks the same for test and production, could delete the only copy" starts it.

```markdown
# <what users experienced> - <date>
Severity, duration, author
## Summary          three sentences a manager can understand
## Impact           who, how many, how long, money, data
## Timeline         from the notes taken during the incident
## What happened    the chain of events, with evidence
## Contributing factors
## What went well, what went badly, where we were lucky
## Actions          each with owner, date and how we will check it
```

### The five whys, and their limits

Asking "why?" repeatedly digs past the first answer:

1. Orders failed. Why? The API could not reach the database.
2. Why? The connection limit was full.
3. Why? The autoscaler added pods, each with its own pool.
4. Why? Nobody linked the replica maximum to the database limit.
5. Why? Capacity settings are changed without a check or a test.

It is a useful start, but it draws one straight line, and real failures have **several causes that had to meet**: a release, plus a missing limit, plus an alert that fired late, plus one person on holiday. The answer also depends on who is asking. So also list **contributing factors**, and ask: why did it make sense at the time, why was it not caught, why did recovery take so long?

```mermaid
flowchart LR
  a["Autoscaler maximum<br/>too high"] --> x["Orders failed<br/>for 22 minutes"]
  b["No alert on<br/>connections"] --> x
  c["Runbook out<br/>of date"] --> x
  d["Traffic peak"] --> x
```

### Actions that change the system

| Weak | Strong |
|---|---|
| "be more careful" | make the dangerous command need a second approval |
| "remember to set limits" | a policy rejects manifests without limits |
| "add documentation" | the pipeline checks it and fails |
| "monitor better" | alert on connections above 80% of the maximum |

Give each action an owner and a date, and keep their number small. An action list nobody finishes teaches people that postmortems are theatre.

## On-call health and alert fatigue

**On-call** means a person is reachable to respond. It only works if it is bearable.

- Rotations with enough people, so no one is on call more than about one week in four.
- A primary and a secondary.
- Time to recover after a night call.
- Every page reviewed: did it need a human, right then?

**Alert fatigue** is what happens when most alerts do not matter: people stop reading them, including the one that matters. Count pages per shift. If there are more than about two, or many are closed with no action, fix the alerts first: raise thresholds that are too tight, group duplicates, turn causes into dashboards, delete alerts nobody acts on. See [[observability]].

## Game days and chaos experiments

A **game day** is a practice incident. A **chaos experiment** breaks something on purpose to check a belief: "if one pod dies, users notice nothing".

1. State the belief and the signal that would disprove it.
2. Limit the **blast radius** (a test environment first, one pod, a short time).
3. Agree how to stop.
4. Run it, watch, write down surprises.
5. Turn surprises into actions.

```sh local
kubectl delete pod -n shop <one-api-pod>
kubectl drain <node> --ignore-daemonsets --delete-emptydir-data --timeout=5m
```

Start with a tabletop: one person describes a failure, the others say what they would look at. It costs nothing and finds missing access at once.

## Tasks

```task id=inc-write-runbook
title: Write a runbook for one alert
manual: true
text: |
  Write a runbook for "no ready pod for the payments service". Include what it means, how to confirm, three checks with their commands, a mitigation and how to undo it, when it is done, and whom to escalate to. Then give it to someone else and ask them to follow it; every question they ask is a gap.
```

```task id=inc-triage
title: Triage three reports
manual: true
text: |
  Give a severity and a first action for each: (1) "all customers see an error at checkout"; (2) "the admin report page takes 40 seconds since last week"; (3) "a customer can see another customer's order". (Good answers: SEV1, check for a change and roll back; SEV3, ticket; SEV1 even with one report, because data is exposed: restrict access and call the security contact.)
```

```task id=inc-postmortem
title: Write a blameless postmortem
manual: true
text: |
  Take a failure from the troubleshooting drills, or one you have lived through. Write it with the template: impact, timeline, at least three contributing factors, and two strong actions. Check that no sentence blames a person.
```

## What to remember

- Declare early, give the roles names, and keep one channel for changes.
- Mitigate first: roll back, fail over, scale or shed load. Diagnose afterwards.
- Update on a schedule, even with no news.
- Write the timeline as it happens.
- A runbook is short, has commands, says how to verify and undo, and is tested.
- Postmortems look for system causes, usually several, and produce actions with owners.
- Too many pages is a fault in itself. Fix the alerts.

## Go deeper

- [Managing incidents](https://sre.google/sre-book/managing-incidents/): from Google's free SRE book. One incident told twice, without and with roles.
- [PagerDuty incident response guide](https://docs.pagerduty.com/ops-guides/incident-response-guide): PagerDuty's published process, free to read, with what each role does before, during and after.
- [Postmortem culture](https://sre.google/workbook/postmortem-culture/): from Google's free workbook. A bad postmortem and a good one side by side.
- [Being on-call](https://sre.google/sre-book/being-on-call/) and [On-call](https://sre.google/workbook/on-call/): Google's two chapters on rotations, load and alert fatigue.
- [How complex systems fail](https://how.complexsystems.fail/): Richard Cook's short essay on why one root cause is rarely the truth.
- [Principles of chaos engineering](https://principlesofchaos.org/): the short statement of what an experiment needs before you break something.
- [Chaos Mesh](https://chaos-mesh.org/docs/): the documentation of an open-source tool that injects faults into a cluster, for game days.
