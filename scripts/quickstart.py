#!/usr/bin/env python3
"""Bootstrap a private, loopback-only Life Planner from a Git commit."""

import argparse
import getpass
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tarfile
import tempfile
import uuid

REPO = Path(__file__).resolve().parents[1]
DEFAULT_DIR = Path.home() / ".local/share/life-planner-local"
OWNER = "owner@example.invalid"
USER = f"{os.getuid()}:{os.getgid()}"


def run(*args, **kwargs):
    return subprocess.run(args, cwd=REPO, check=True, **kwargs)


def output(*args):
    return run(*args, stdout=subprocess.PIPE).stdout.decode().strip()


def write(path, value):
    if isinstance(value, dict):
        value = json.dumps(value, separators=(",", ":")) + "\n"
    with path.open("xb") as stream:
        stream.write(value.encode() if isinstance(value, str) else value)


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def build(commit, tag):
    # Only tracked files from this commit enter the build context.
    with tempfile.TemporaryFile() as source, tempfile.TemporaryDirectory() as context:
        run("git", "archive", "--format=tar", commit, stdout=source)
        source.seek(0)
        # Buildx can mistake an archive on stdin for a single Dockerfile.
        with tarfile.open(fileobj=source, mode="r:") as archive:
            for member in archive:
                if (Path(member.name).is_absolute() or ".." in Path(member.name).parts
                        or not (member.isfile() or member.isdir())):
                    sys.exit("Unexpected path or file type in the source archive.")
                archive.extract(member, context, set_attrs=False)
                # The application runs under the host UID. Keep only the public
                # source tree readable by that UID inside the compiled image.
                mode = 0o755 if member.isdir() or member.mode & 0o111 else 0o644
                (Path(context) / member.name).chmod(mode)
        # Some Linux Docker installations have Compose without the Buildx plugin.
        flags = ["--provenance=false"] if "--provenance" in output("docker", "build", "--help") else []
        run("docker", "build", *flags, "-t", tag, context)
    return output("docker", "image", "inspect", "-f", "{{.Id}}", tag)


def bootstrap(root, port, commit, image, tag, password):
    """Create a fresh local generation with a private runtime directory."""
    root.mkdir(mode=0o700, parents=True, exist_ok=False)
    isolation = ["docker", "run", "--rm", "--network", "none", "--user", USER]
    run(*isolation, "-i", "-v", f"{root}:/operations", "--entrypoint", "python3",
        image, "-", input=run("git", "show", commit + ":scripts/life-planner/"
                              "provision-operations-root.py", stdout=subprocess.PIPE).stdout)
    keys = json.loads(output(*isolation, "--entrypoint", "node", image, "-e",
                             "console.log(JSON.stringify(require('web-push').generateVAPIDKeys()))"))
    live = root / "live-instance"
    runtime = live / "runtime"
    runtime.mkdir(mode=0o700)
    write(root / "secrets/owner.email", OWNER)
    write(root / "secrets/owner.password", password)
    runtime_keys = {
        "session.secret": secrets.token_hex(64),
        "subscription.key": secrets.token_bytes(32),
        "encryption.key": secrets.token_hex(32),
        "vapid.public": keys["publicKey"],
        "vapid.private": keys["privateKey"],
        "vapid.subject": f"mailto:{OWNER}",
    }
    for name, value in runtime_keys.items():
        write(runtime / name, value)
    rows = "".join(f"{key}:{digest(runtime / key)}\n" for key in sorted(runtime_keys))
    run("docker", "image", "save", "--output", runtime / "life-planner.tar", tag)
    run("git", "archive", "--format=tar", "--prefix=life-planner-hermes/",
        "--output", runtime / "hermes-life-planner.tar", commit + ":integrations/hermes")
    migrations = output("git", "ls-tree", "--name-only", commit + ":backend/migrations")
    schema_version = max(re.findall(r"^(\d{14})-.*\.js$", migrations, re.MULTILINE))
    binding = {"app_commit": commit, "image_id": image}
    write(runtime / "release-manifest.json", {
        "schema": "life-planner-bootstrap-runtime-v1", **binding,
    })
    hermes = digest(runtime / "hermes-life-planner.tar")
    selection = {
        **binding,
        "release_manifest_sha256": digest(runtime / "release-manifest.json"),
        "image_archive_sha256": digest(runtime / "life-planner.tar"),
        "hermes_archive_sha256": hermes,
        "hermes_tree_digest": hermes,
    }
    write(runtime / "selection.json", {
        "schema": "life-planner-runtime-selection-v1", **selection,
    })
    write(live / ".life-planner-instance.json", {
        "schema": "life-planner-instance-generation-v1",
        **selection,
        "generation_id": "bootstrap-" + commit[:12],
        "schema_version": schema_version,
        "tree_digest": hashlib.sha256(b"").hexdigest(),
        "session_fingerprint": digest(runtime / "session.secret"),
        "runtime_config_digest": hashlib.sha256(rows.encode()).hexdigest(),
    })
    write(root / "quickstart.json", {
        **binding, "project": "lp-" + uuid.uuid4().hex, "port": port,
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["start", "stop", "status"], nargs="?", default="start")
    parser.add_argument("--data-dir", type=Path, default=DEFAULT_DIR)
    parser.add_argument("--port", type=int, help="first start only, default 4380")
    args = parser.parse_args()
    os.umask(0o077)
    root = args.data_dir.expanduser().resolve()
    if os.getuid() == 0:
        sys.exit("Run as your regular user without sudo.")
    if root == REPO or REPO in root.parents or ":" in str(root):
        sys.exit("Choose a private data directory outside the checkout.")
    run("docker", "compose", "version")
    if not root.exists():
        if args.action != "start":
            sys.exit("No local installation at " + str(root))
        port = 4380 if args.port is None else args.port
        if not 1024 <= port <= 65535:
            sys.exit("Choose a port between 1024 and 65535.")
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", port))
        commit = output("git", "rev-parse", "--verify", "HEAD")
        if not re.fullmatch("[0-9a-f]{40}", commit) or Path(
            output("git", "rev-parse", "--show-toplevel")
        ).resolve() != REPO:
            sys.exit("Use a Git clone of this project.")
        if not sys.stdin.isatty():
            sys.exit("Start in an interactive terminal to set your password.")
        password = getpass.getpass("New owner password (12+ characters): ")
        if (len(password) < 12 or len(password.encode()) > 72 or
                password.strip() != password or password != getpass.getpass("Repeat password: ")):
            sys.exit("Use matching passwords, 12+ characters, max 72 bytes, no outer spaces.")
        tag = "life-planner-local:" + commit + "-" + uuid.uuid4().hex[:8]
        image = build(commit, tag)
        bootstrap(root, port, commit, image, tag, password)
    if root.stat().st_uid != os.getuid() or root.stat().st_mode & 0o077:
        sys.exit("Data directory must be private and owned by your account.")
    state = root / "quickstart.json"
    if not state.is_file() or state.is_symlink():
        sys.exit(f"Refusing to overwrite an existing folder at {root}.")
    settings = json.loads(state.read_text())
    project, image, port = (settings[k] for k in ("project", "image_id", "port"))
    if not (re.fullmatch(r"lp-[0-9a-f]{32}", project)
            and re.fullmatch(r"sha256:[0-9a-f]{64}", image)
            and type(port) is int and 1024 <= port <= 65535):
        sys.exit("Invalid quickstart.json")
    db = root / "live-instance/database.sqlite3"
    known = root / ".quickstart-initialized"
    if args.action == "start" and known.exists() and (not db.is_file() or db.stat().st_size == 0):
        sys.exit("The calendar database is missing. Restore your private data before starting.")
    if args.port is not None and port != args.port:
        sys.exit(f"Existing installation uses port {port}.")
    env = dict(os.environ, LP_DATA=str(root), LP_USER=USER, LP_IMAGE_ID=image, LP_PORT=str(port))
    commands = {"start": ["up", "--detach", "--wait", "--wait-timeout", "180"],
                "stop": ["stop"], "status": ["ps", "--all"]}
    run("docker", "compose", "--env-file", os.devnull, "-f", REPO / "compose.yaml",
        "-p", project, *commands[args.action], env=env)
    if args.action == "start":
        if not known.exists():
            write(known, "initialized\n")
        print(f"Open http://127.0.0.1:{port} and log in as {OWNER}")
        print(f"Private data: {root}")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        sys.exit(f"Quick start failed: {error}")
