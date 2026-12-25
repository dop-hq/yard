"""The `post` notifier: a landed wave leaves a draft post on the yard (ADR-0004).

Named in policy.yaml as `notifiers: [post]`. It hands the text to a `dop-yard post add` of its own
and returns, so a slow yard never holds up the engine; what that process says goes to `LOG`.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

from dopflow.plugin import CONTRACT_VERSION, NotifierEvent, RoundEnded

from dop_yard import posts

LOG = Path.home() / ".local" / "state" / "dop" / "yard-post.log"


class PostNotifier:
    name = "post"
    contract_version = CONTRACT_VERSION

    def notify(self, event: NotifierEvent) -> None:
        if not isinstance(event, RoundEnded) or not (event.ok and event.landed):
            return
        text = posts.wave_text(event.report)
        if text is None:
            return
        LOG.parent.mkdir(parents=True, exist_ok=True)
        # the engine runs in a repository that agents write: `-P` and `cwd` keep its files off the import path
        command = [sys.executable, "-P", "-c", "from dop_yard.cli import main; main()"]
        command += ["post", "add", "--kind", "wave", "--key", f"wave:{event.round_id}"]
        with LOG.open("ab") as log:
            process = subprocess.Popen(
                command, cwd=LOG.parent, stdin=subprocess.PIPE, stdout=log, stderr=log, start_new_session=True
            )
        assert process.stdin is not None
        process.stdin.write(text.encode())
        process.stdin.close()
