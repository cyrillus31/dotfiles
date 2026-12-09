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
