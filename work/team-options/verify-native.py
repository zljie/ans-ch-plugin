import hashlib
import json
from pathlib import Path

here = Path(__file__).resolve().parent
workspace = here.parents[1]
fixture = Path(json.loads((here / "native-external.json").read_text())["fixture"])
assert fixture.name.startswith("ans-team-live-")
iteration = json.loads((fixture / "wiki/iterations/ITER-1.json").read_text())
initial, selected = iteration["teamHistory"][0], iteration["team"]
assert selected["phase"] == "adopted" and selected["revision"] == 2
assert selected["selected"]["by"] == "隔离验证负责人"
assert "按操作人筛选" in selected["selected"]["title"]
goal = selected["selected"]["goal"]
assert "筛选" in (fixture / "raw/goals" / (goal + ".md")).read_text()
lane = iteration["lanes"][goal]
assert lane["phase"] == "plan" and lane["stories"] and lane["plan"]
assert all(job["status"] == "done" for job in lane["jobs"].values())
assert {job["kind"] for job in lane["jobs"].values()} == {"pm", "architect"}
cycles = []
threads = set()
for t in (initial, selected):
    results = [iteration["jobs"][m["key"]] for m in t["members"]]
    assert len(results) == 6 and all(j["status"] == "done" and j["report"] and j["thread"] for j in results)
    threads.update(j["thread"] for j in results)
    director = iteration["jobs"][t["director"]]
    assert director["status"] == "done"
    assert len(t["result"]["options"]) == 3
    cycles.append({"version":t["revision"], "memberThreads": [j["thread"] for j in results], "director":director["thread"],
        "choices":[o["title"] for o in t["result"]["options"]], "recommended":t["result"]["recommended"]})
assert len(threads) == 12
evidence = {"project":str(fixture),"goal":goal,"comparisons":cycles,"humanSelection":selected["selected"],
    "storyCount":len(lane["stories"]),"taskCount":len(lane["plan"]),
    "taskRoles":sorted(set(e["role"] for e in lane["plan"])), "buildCalls":0,
    "planningThreads":{j["kind"]:j["thread"] for j in lane["jobs"].values()},
    "release":json.loads((here/"install.log").read_text()),"packageSha256":hashlib.sha256((workspace/"outputs/A_20261201_0001.zip").read_bytes()).hexdigest()}
(here / "native-results.json").write_text(json.dumps(evidence,ensure_ascii=False,indent=2)+"\n")
print(goal, evidence["storyCount"], evidence["taskCount"], evidence["taskRoles"])
