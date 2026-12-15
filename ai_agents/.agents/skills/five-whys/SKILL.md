---
name: five-whys
description: Use automatically when explaining a topic or when explaining, investigating, or solving a problem. Find the context a newcomer needs, connect observed effects to causes, and explain why a proposed change would help.
---

# Five Whys

Give a reader with no project context enough information to understand why the topic matters, what makes the current situation possible, and what a proposed action would change.

## When to use

Apply this skill to explanations, investigations, and problem solving, including short follow-ups, reviews, incidents, and design decisions. For a simple definition or factual question, give the minimum context that makes the answer useful. A mechanical request with no explanation needs no analysis.

## Build the explanation

1. **Start with the situation.** Identify who uses the system, what they are trying to do, and what happens today or what requirement applies. For a proposed change, identify what would happen if the current behavior continued. Name the exact component, object, or decision the answer concerns. Define it by its role.
2. **Work back from the effect.** Ask why the current behavior occurs, why that condition exists, and why it matters for this task. Each answer should explain the preceding fact. Read the chain forward from cause to effect to check it. For a design or a concept with no failure, identify the need or constraint that explains why it exists.
3. **Check the links that matter.** For a real case, use the smallest available example, such as a review comment, request, log, or policy. If two causes contribute independently, trace each material cause. If the evidence stops, state what is known and which observation could settle the next question. Treat the author's motivation as unknown unless a source establishes it.
4. **Connect the action to the cause.** Explain how the proposed action changes the relevant condition. State what result would show that it worked. If the action addresses only part of the problem, name the part that remains. If the answer is a definition or a factual explanation, give the practical implication when it helps.

Use five as a prompt to look beyond the first answer. Stop when the reader has enough context or the evidence ends. Give the direct answer first, with the necessary context in the same opening. Show the meaningful links in plain language. Use a numbered causal chain when useful or requested. Apply this skill within the user's scope and permissions. When another skill controls presentation, use five-whys to find the explanation and that skill to present it.

## Examples

**Why does this merge request exist?** “We need to replace the key” names the action and leaves the reason open.

Illustrative facts: GitLab includes a shared webhook key in event requests to Copilot. Copilot accepts requests that present the configured key. A departing group administrator can still read the key. An approved policy says to revoke keys that departing administrators can read.

Explain: “This merge request replaces the shared key that Copilot uses to verify GitLab events. A departing administrator can still read the current key. Replacing it and removing the old key from the accepted set prevents requests that present the old key from passing verification.” If the available evidence only shows a key change, report that the reason for the change is still unknown.

**Why does a meeting have a written agenda?** “The agenda gives participants the decisions they need to prepare for. For example, if the meeting will choose a launch date, the release owner can bring the dates the team can support.” The explanation answers the purpose without inventing a past failure.

## Before you answer

- Can a newcomer name the person or system affected, the exact thing involved, and why it matters?
- Does each causal claim account for the effect that comes before it?
- Can the reader tell which facts are verified and which questions are open?
- If you propose a fix, can the reader tell what will change and how to check it?
