# Adaptive lessons

Start the dataflow map as usual. Run the lesson launcher on the host with Node.js and Python 3. Give it the same map input, a use-case ID from the manifest, and the installed walkthrough skill directory.

```sh
DATAFLOW_LESSON_AGENT='["codex","exec","--sandbox","read-only","--skip-git-repo-check","-"]' \
node <dataflow-map>/scripts/adaptive-lesson.mjs /path/to/map-folder <case-id> \
  --walkthrough /path/to/walkthrough --map-url http://127.0.0.1:8767/
```

The command is a JSON array of executable and arguments. It reads one prompt from standard input and writes its final JSON reply to standard output. Substitute any interface with this contract. Choose a model service approved to receive the selected map and reader replies. The launcher sends the selected use case and its linked graphs as lesson context. Use `--view before` for the base revision or omit it for the current revision.

Open the printed map link and select **Adaptive lesson**. The lesson opens in a separate tab with the map still available. Rate your knowledge from 0 to 5, then use multiple-choice checks. The model uses each answer to adjust the next step and update **Picture so far**. Use **Ask for clarification** to ask the model about the current step.

The lesson uses a snapshot of the map at launch. Start a new lesson for updated map data. Leave the launcher running to keep the lesson available. The walkthrough browser keeps answers and progress in a private temporary directory on this machine.

When a lesson explains a particular request, choose **View this request** to open its arrow and payloads. A clarification can link to a nested operation in the same way. The launcher builds these destinations from the selected use case and revision. The model selects a key from `mapTargets` in `step.mapTarget` or a clarification’s `mapTarget`. Unknown keys produce no link. If the live map has changed, the page reports the mismatch and asks you to start a new lesson.
