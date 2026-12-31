"""Exercise Aster's actual SSH step with a temporary key and a fake transport."""

import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import yaml


def run():
    here = Path(__file__).resolve().parent
    workflow = yaml.safe_load(
        (here.parents[1] / ".github/workflows/aster.yml").read_text()
    )
    jobs = workflow["jobs"]
    assert workflow["permissions"] == {"contents": "read"}
    assert "permissions" not in jobs["image"]
    assert jobs["publish"]["permissions"]["packages"] == "write"
    for name in ("image", "publish"):
        assert jobs[name]["needs"] == "security"
        assert any(
            step.get("run") == "sh deploy/compose/build-image"
            for step in jobs[name]["steps"]
        )
    deploy = jobs["deploy"]
    assert deploy["needs"] == ["security", "publish"]
    assert deploy["environment"] == "production"
    assert deploy["permissions"] == {"id-token": "write"}
    assert "needs.security.result == 'success'" in deploy["if"]
    assert "needs.publish.result == 'success'" in deploy["if"]
    assert "inputs.redeploy && needs.publish.result == 'skipped'" in deploy["if"]
    step = deploy["steps"][-1]
    assert step["env"]["ASTER_SSH_KEY"] == "${{ secrets.ASTER_DEPLOY_KEY }}"

    with TemporaryDirectory() as tmp:
        root = Path(tmp)
        for name, body in {
            "ssh": """echo "$*" >> "$TMPDIR/log"
if [ "$RESULT" = busy ]; then
    [ "$(wc -l < "$TMPDIR/log")" = 1 ] && exit 75
    exit 0
fi
exit "$RESULT"
""",
            "sleep": "exit 0",
        }.items():
            tool = root / name
            tool.write_text("#!/bin/sh\n" + body + "\n")
            tool.chmod(0o700)
        key = root / "testkey"
        subprocess.run(
            ["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key], check=True
        )
        private = key.read_text().strip().replace("\n", "\r\n")
        sha = "1" * 40
        for host, credential, result, count, expected in [
            ("100.64.1.2", private, "busy", 2, 0),
            ("100.64.1.2", private, "255", 4, 255),
            ("100.64.1.2", private, "1", 1, 1),
            ("127.0.0.1", private, "0", 0, 1),
            ("100.64.1.2", "", "0", 0, 1),
            ("100.64.1.2", "malformed", "0", 0, 1),
        ]:
            log = root / "log"
            log.write_text("")
            env = {
                "PATH": tmp + ":" + os.environ["PATH"],
                "TMPDIR": tmp,
                "HOST": host,
                "HOST_KEY": "ssh-ed25519 AAAA",
                "ASTER_SSH_KEY": credential,
                "GITHUB_SHA": sha,
                "RESULT": result,
            }
            attempt = subprocess.run(
                ["bash", "-c", step["run"]],
                env=env,
                cwd=root,
                capture_output=True,
                check=False,
            )
            assert attempt.returncode == expected
            calls = log.read_text().splitlines()
            assert len(calls) == count
            assert all(
                "StrictHostKeyChecking=yes" in call
                and call.endswith(f"koala@{host} {sha}")
                for call in calls
            )
            assert not list(root.glob("tmp.*"))


if __name__ == "__main__":
    run()
