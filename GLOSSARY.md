# pi-subagents-rex-inspector

A pi-subagents inspector plugin that opens inspectors for pi-subagents background runs in a Rex bottom pane or tab.

## Language

### Inspectors

**Inspector**:
A live, read-mostly view of a pi-subagents background run, drawn by pi-subagents' inspector runner in its own Rex terminal. Closing one never stops the run.
_Avoid_: Attach, child pane

**Run inspector**:
An **Inspector** showing a whole background run or workflow, with all its children.
_Avoid_: Dashboard, aggregate inspector, root inspector

**Child inspector**:
An **Inspector** showing one child of a background run.
_Avoid_: Agent inspector, inspected agent

**Parent Pi**:
The Rex pane an **Inspector** was opened from, and whichever Pi runs in it. A Pi that is reloaded, resumed, or quit and started again in that pane is the same **Parent Pi**; a Pi in any other pane is another Pi.
_Avoid_: Owner, opener, parent process

**Inspector binding**:
The saved record that an **Inspector** is open for a background run or one of its children, readable by any Pi on the machine, so any Pi can report on or close that **Inspector**.
_Avoid_: Pane entry, registration

### Placement

**Placement**:
Where an **Inspector** opens in Rex: the **Parent Pi**'s **Bottom pane** or a **Tab**. One setting covers **Run inspectors** and **Child inspectors**.
_Avoid_: Layout, location

**Bottom pane**:
The one pane under the **Parent Pi**'s pane that shows the current **Inspector**. A newly opened **Inspector** swaps in, and the one it replaces becomes a **Waiting inspector**.
_Avoid_: Pane, split, slot, column

**Floating window**:
A Rex window floating over the tab holding the **Parent Pi**. Not a **Placement**: it's where a **Waiting inspector** sits, minimized.
_Avoid_: Floating pane, layer, popup

**Waiting inspector**:
An **Inspector** swapped out of the **Bottom pane**, waiting in a **Floating window** until it's asked for again or closed.
_Avoid_: Parked, hidden, background inspector

**Tab**:
A **Placement** in a new Rex tab of the **Parent Pi**'s Rex session.
_Avoid_: Window

### Closing

**Finished**:
A background run, or one of its children, that has stopped for good, whether it succeeded or not.
_Avoid_: Complete, done, terminal

**Linger**:
How long an **Inspector** stays open after its run or child is **Finished**.
_Avoid_: Grace, close delay, timeout

**Orphan**:
An **Inspector** whose **Parent Pi**'s pane is gone.
_Avoid_: Abandoned, stray
