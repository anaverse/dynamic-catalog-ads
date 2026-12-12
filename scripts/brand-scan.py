#!/usr/bin/env python3
"""Block commits that leak private branding, personal paths or secrets.

Two layers:
  1. Generic patterns kept in this file (emails, home paths, password-manager
     references, key-shaped strings). Safe to publish.
  2. A private denylist of names that must never appear. It is NOT stored in
     this repo, because the list itself would leak them. It is read from:
       - $BRAND_DENYLIST (newline-separated terms; set as a CI secret), or
       - ~/.config/claude-skills/brand-denylist.txt (local pre-commit).
     One term per line, case-insensitive, '#' starts a comment.

Usage: brand-scan.py [--staged | paths...]   (default: every tracked file)
Exit 1 on any hit.
"""
import os
import pathlib
import re
import subprocess
import sys

GENERIC = {
    "email address": r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.(?:com|io|ai|co|net|org)\b",
    "home path": r"(?:/Users|/home)/(?!<|\[|\$|\{)[A-Za-z0-9._-]+/",
    "1Password reference": r"op://(?!<)[^\s'\"]+",  # brand-scan: allow
    "Airtable base id": r"\bapp[A-Za-z0-9]{14}\b",
    "API key shape": r"\b(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|xox[bp]-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16})\b",
}
# Lines a pattern may legitimately match (e.g. the regex that *detects* home paths).
ALLOW_LINE = re.compile(r"brand-scan: allow")
# The repo has to name its own GitHub home for install commands. Only these exact
# strings are exempt; the bare name anywhere else still fails.
REPO_HOME = re.compile(r"github\.com/anaverse\b|\banaverse/dynamic-catalog-ads\b")  # brand-scan: allow
SKIP_SUFFIX = {".pyc", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".mp4", ".bin"}


def denylist():
    raw = os.environ.get("BRAND_DENYLIST")
    if raw is None:
        f = pathlib.Path("~/.config/claude-skills/brand-denylist.txt").expanduser()
        raw = f.read_text() if f.exists() else ""
    terms = [t.split("#")[0].strip() for t in raw.splitlines()]
    return [t for t in terms if t]


def sources(args):
    """Yield (name, text). --staged reads blobs from the index, so the commit is
    scanned as it will be recorded, not the (possibly cleaned) working copy."""
    if args[:1] == ["--staged"]:
        out = subprocess.run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
                             capture_output=True, check=True).stdout
        for name in filter(None, out.decode().split("\0")):
            if pathlib.Path(name).suffix.lower() in SKIP_SUFFIX:
                continue
            blob = subprocess.run(["git", "show", f":{name}"], capture_output=True, check=True).stdout
            yield name, blob.decode(errors="ignore")
        return
    if args:
        paths = [pathlib.Path(a) for a in args]
    else:
        out = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout
        paths = [pathlib.Path(p) for p in out.splitlines()]
    for p in paths:
        if p.suffix.lower() in SKIP_SUFFIX or not p.is_file():
            continue
        try:
            yield str(p), p.read_text(errors="ignore")
        except OSError:
            continue


def main(argv):
    terms = denylist()
    checks = dict(GENERIC)
    for t in terms:
        # Word boundaries so a short term doesn't match inside a longer word.
        checks[f"denylisted term #{terms.index(t) + 1}"] = r"(?i)\b" + re.escape(t) + r"\b"
    compiled = {k: re.compile(v) for k, v in checks.items()}

    hits = 0
    for p, text in sources(argv):
        for n, line in enumerate(text.splitlines(), 1):
            if ALLOW_LINE.search(line):
                continue
            scrubbed = REPO_HOME.sub("", line)
            for label, rx in compiled.items():
                if rx.search(scrubbed):
                    # Print the label, not the matched text, so CI logs never echo a private term.
                    print(f"{p}:{n}: {label}")
                    hits += 1
    if not terms:
        print("warning: no private denylist found; only generic patterns were checked", file=sys.stderr)
    if hits:
        print(f"\nbrand-scan: {hits} hit(s). Remove them before committing.", file=sys.stderr)
        return 1
    print("brand-scan: clean")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
