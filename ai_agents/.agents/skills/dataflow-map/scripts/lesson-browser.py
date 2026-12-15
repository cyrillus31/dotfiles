"""Extend the local walkthrough renderer with links from the selected map."""

import html
import json
from pathlib import Path
import sys


def main():
    walkthrough, links_file = sys.argv[1:3]
    del sys.argv[1:3]
    sys.path.insert(0, str(Path(walkthrough) / "scripts"))
    import browser

    targets = json.loads(Path(links_file).read_text(encoding="utf-8"))
    render_visuals = browser.render_visuals

    def render_with_map(section):
        visuals = render_visuals(section)
        # The model selects a key. Only the launcher supplies link destinations.
        key = section.get("mapTarget")
        target = targets.get(key) if isinstance(key, str) else None
        if not target:
            return visuals
        url = html.escape(target["url"], quote=True)
        label = html.escape(target["label"])
        return (
            f'<p><a href="{url}" target="_blank" rel="noopener noreferrer">{label} ↗</a></p>'
            + visuals
        )

    browser.render_visuals = render_with_map
    browser.main()


if __name__ == "__main__":
    main()
