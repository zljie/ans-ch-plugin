#!/usr/bin/env python3
"""Isolated native-CLI peer. All state lives in the temporary project cwd."""
import json
from pathlib import Path
import sys
import time

root = Path.cwd()
args = sys.argv[1:]
store = root / "test-threads.jsonl"

def saved():
    return [json.loads(line) for line in store.read_text().splitlines()] if store.exists() else []

def flag(name):
    file = root / ("delay-" + name)
    if file.exists():
        file.rename(root / ("running-" + name))
        time.sleep(11.5)

def output(data):
    print(json.dumps(data, ensure_ascii=False))

if args[:2] == ["thread", "list"]:
    ref = args[args.index("--ref") + 1]
    output({"threads": [{"threadId": row["id"]} for row in saved() if row["ref"] == ref]})
elif args[:2] == ["delegate", "start"]:
    ref = args[args.index("--ref") + 1]
    request = args[args.index("--request-id") + 1]
    assert ref == "urn:ans:sprint:" + request
    row = {"id": "test-" + request, "ref": ref, "prompt": sys.stdin.read()}
    with store.open("a") as stream:
        stream.write(json.dumps(row) + "\n")
    flag("start")
    # The Host accepted the thread, but the caller never received its ID.
    if (root / "lose-reply").exists():
        (root / "lose-reply").unlink()
        sys.exit("fixture lost the reply after accepting the thread")
    output({"threadId": row["id"]})
elif args[:2] == ["thread", "read"]:
    row = next(r for r in saved() if r["id"] == args[2])
    assert args[args.index("--view") + 1] == "messages"
    flag("query")
    output({"threadId": row["id"], "cwd": str(root), "totalTurns": 1,
            "turns": [{"turnNumber": 1, "status": "completed", "messages": [
                {"id": "user1", "role": "user", "text": row["prompt"]},
                {"id": "reply1", "role": "agent", "text": "请说明本轮的诉求。"}]}]})
else:
    sys.exit("unexpected fixture operation")
