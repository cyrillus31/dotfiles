# How should the map teach a flow?

Start with the user-visible problem and advance in execution order. At each step, name the component that acts, the data it reads or writes, and the result the next component receives.

1. **Why does the step exist?** Name the problem in the question. Write a short answer that can serve as the refresher in the sequence list. If the obvious approach fails, put the smallest failure case beside the answer. Keep the same example and change one condition. For a review, preserve step and path IDs so the reader can inspect both revisions at the same point.
2. **What should I be able to verify?** Carry one example ID from the client, through each important service boundary, to the stored row and the returned value or final effect. Keep unchanged fields visible when they connect steps. Label invented values. Give the address and source for each excerpt. Define a new term where it appears.
3. **What should I remember?** Ask one optional prediction before showing the result at a consequential fork. Explain why the result follows. Use **Picture so far** to repeat the goal and last result. End with one takeaway.

## Where did these priorities come from?

A local sample matched 283 distinct explanation requests in the Codex and Claude prompt histories. The counts come from overlapping keyword matches in messages of 45–3,500 characters. They are an indication of repeat requests, not an exhaustive classification.

| Request pattern | Matches |
| --- | ---: |
| Why, what problem, failure, or before and after | 94 |
| Ordered steps and walkthroughs | 76 |
| Concrete examples, snippets, and evidence | 36 |
| Beginner context and plain definitions | 33 |
| Request, handler, database, and other flow details | 30 |
| Recap, checks, and takeaways | 8 |

Worked examples and retrieval practice inform the step card. Short definitions and comparisons stay visible. A disclosure holds longer examples and payloads beside the question. The stored map carries the evidence and prediction content so the reader can open it independently. [IES practice guide](https://ies.ed.gov/ncee/wwc/Docs/PracticeGuide/20072004.pdf) · [Apple disclosure controls](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls) · [Richland, Kornell, and Kao on pretesting](https://www.uciscienceoflearning.org/uploads/1/1/7/8/117864006/richlandkornellkao.pdf)
