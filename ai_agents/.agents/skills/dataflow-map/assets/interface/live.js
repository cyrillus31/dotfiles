(() => {
  const notice = document.getElementById("live-update");
  const message = notice.querySelector("span");
  const apply = notice.querySelector("button");
  apply.addEventListener("click", () => location.reload());

  async function check() {
    try {
      const response = await fetch("/map-version", { cache: "no-store" });
      const state = await response.json();
      const changed = response.ok && state.version !== liveVersion;
      const text = !response.ok ? "Map edits could not be loaded. Check the source files."
        : changed ? "Map source changed." : "";
      if (message.textContent !== text) message.textContent = text;
      apply.hidden = !changed;
      notice.hidden = !text;
    } catch {
      apply.hidden = true;
      message.textContent = "The local map server is disconnected.";
      notice.hidden = false;
    } finally {
      setTimeout(check, 2200);
    }
  }
  setTimeout(check, 2200);
})();

(() => {
  const button = document.getElementById("check-revisions");
  const origin = button.dataset.origin;
  if (!origin) return;
  const { revisions } = JSON.parse(document.getElementById("graph-data").textContent);
  const status = document.getElementById("check-status");
  document.getElementById("revision-tools").hidden = false;
  button.addEventListener("click", async () => {
    button.disabled = true;
    status.textContent = "Checking GitLab…";
    const entries = document.querySelectorAll("#review-sources li");
    for (const entry of entries) entry.querySelector(".revision-result")?.remove();
    try {
      const response = await fetch(origin + "/revisions", { signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error();
      const current = await response.json();
      for (const entry of entries) {
        const saved = revisions[entry.dataset.revision];
        const latest = current.find(item => item.url && item.url === saved.url);
        const result = document.createElement("span");
        result.className = "revision-result";
        const changes = [];
        for (const [part, label] of [["head", "MR commit"], ["base", "Base commit"]]) {
          const sha = latest?.[part];
          if (!sha) changes.push(label + " unavailable");
          else if (!sha.startsWith(saved[part])) {
            changes.push(label + " changed " + saved[part].slice(0, 8) + " → " + sha.slice(0, 8));
          }
        }
        result.textContent = changes.join(" · ") || "Matches GitLab";
        result.classList.add(changes.length ? "changed" : "added");
        entry.append(result);
      }
      status.textContent = "Checked at " + new Date().toLocaleTimeString() + ". The map shows the saved commits.";
    } catch {
      status.textContent = "Check unavailable. Start the local GitLab helper and retry.";
    } finally {
      button.disabled = false;
    }
  });
})();
