// Read-only projections over ANS story contracts, Task evidence and direct dependencies.
const unique = (values) => [...new Set(values)];
const list = (value) =>
  Array.isArray(value) ? value.filter((x) => typeof x === "string" && x) : [];
export function coverage(items) {
  return {
    valid: items.filter((i) => i.status === "valid").length,
    total: items.length,
    items,
  };
}

export function taskCriteria({
  id,
  story,
  criteria,
  text,
  links,
  goal,
  green,
  greenRef,
  current,
  required,
  missing,
  signed,
  runs,
}) {
  return coverage(
    criteria.map((ac) => {
      const link = links[ac],
        tests = list(link?.tests).map((t) => story + "#" + t);
      const bound = list(link?.goal).some((ref) =>
        goal?.criteria.some((key) => ref === goal.id + "#" + key),
      );
      const coversTests =
        tests.length > 0 && tests.every((t) => list(green.covers).includes(t));
      const reasons = [...missing];
      if (!bound) reasons.push("缺少此标准与 Goal 验收条件的有效关联");
      if (!tests.length) reasons.push("未绑定测试用例");
      if (!current)
        reasons.push("缺少与当前输入、测试文件匹配的 GREEN 记录和日志");
      if (tests.length && !coversTests)
        reasons.push(
          "GREEN 未覆盖：" +
            tests.filter((t) => !list(green.covers).includes(t)).join("、"),
        );
      return {
        id: story + "#" + ac,
        text: text(ac),
        status: reasons.length ? "missing" : "valid",
        reasons,
        tasks: [id],
        evidence: unique(
          [
            ...required.filter((p) => !missing.includes(p)),
            ...(current && bound && coversTests ? [greenRef, green.log] : []),
          ].filter(Boolean),
        ),
        runs,
        accepted: signed.has(ac),
      };
    }),
  );
}

export function goalCoverage(goal, stories, cards) {
  const items = [],
    mapped = new Set(),
    byCriterion = new Map();
  for (const card of cards) {
    if (card.goal !== goal.id) continue;
    for (const row of card.coverage.items) {
      if (!byCriterion.has(row.id)) byCriterion.set(row.id, []);
      byCriterion.get(row.id).push(row);
    }
  }
  for (const story of stories) {
    const storyInGoal = story.goals.some((s) => s.startsWith(goal.id + "#"));
    for (const ac of story.acs) {
      const key = story.id + "#" + ac.id;
      const contributions = byCriterion.get(key) || [];
      const bound = ac.goals.filter((ref) =>
        goal.criteria.some((g) => ref === goal.id + "#" + g),
      );
      if (
        !bound.length &&
        !contributions.length &&
        !(storyInGoal && !ac.goals.length)
      )
        continue;
      for (const ref of bound) mapped.add(ref);
      const reasons = unique(
        contributions.flatMap((row) =>
          row.reasons.map((reason) => row.tasks[0] + " · " + reason),
        ),
      );
      if (!bound.length) reasons.push("未关联本 Goal 的有效验收条件");
      if (!contributions.length) reasons.push("尚无 Task 提供此标准的证据");
      items.push({
        id: key,
        text: ac.text,
        status: reasons.length ? "missing" : "valid",
        reasons,
        tasks: unique(contributions.flatMap((i) => i.tasks)),
        evidence: unique(contributions.flatMap((i) => i.evidence)),
        runs: unique(contributions.flatMap((i) => i.runs)),
        accepted:
          contributions.length > 0 && contributions.every((i) => i.accepted),
      });
    }
  }
  for (const gsc of goal.criteria) {
    const key = goal.id + "#" + gsc;
    if (!mapped.has(key))
      items.push({
        id: key,
        text: goal.criterionText[gsc],
        status: "missing",
        reasons: ["尚未绑定 Story 验收标准"],
        tasks: [],
        evidence: [],
        runs: [],
        accepted: false,
      });
  }
  return coverage(items);
}

export function directDependencies(
  cards,
  stories,
  completed = new Set(),
  implementation = {},
) {
  const byId = new Map(cards.map((c) => [c.id, c])),
    byStory = new Map(stories.map((s) => [s.id, s]));
  const children = new Map();
  for (const c of cards) {
    if (!children.has(c.story)) children.set(c.story, []);
    children.get(c.story).push(c);
    c.upstream = [];
    c.downstream = [];
  }
  const done = (c) => completed.has(c.id) || c.accepted;
  const task = (c) => ({
    id: c.id,
    title: c.title,
    kind: "task",
    goal: c.goal,
    stage: c.stage,
  });
  for (const c of cards) {
    for (const id of unique([
      ...c.dependencies,
      ...list(implementation[c.id]?.depends),
    ])) {
      if (id === c.id) continue;
      const source = byId.get(id),
        story = byStory.get(id);
      if (source) {
        const blocking = !done(source);
        c.upstream.push({ ...task(source), blocking });
        source.downstream.push({ ...task(c), blocking });
      } else {
        const parts = children.get(id) || [];
        c.upstream.push({
          id,
          title: story?.title || id,
          kind: story ? "story" : "unknown",
          goal: story?.goals?.[0]?.split("#")[0] || "",
          stage: null,
          blocking: !parts.length || !parts.every(done),
        });
      }
    }
  }
}

export function reviewCoverage(base, row, src) {
  if (!base) return coverage([]);
  const verified = new Map();
  const matches = (ref) => {
    if (!verified.has(ref))
      verified.set(
        ref,
        !!row.digests?.[ref] &&
          src.exists(ref) &&
          src.digest(ref) === row.digests[ref],
      );
    return verified.get(ref);
  };
  return coverage(
    base.items.map((item) => {
      const checks = (row.checks || []).filter((check) =>
        list(check.criteria).includes(item.id),
      );
      const recorded = unique(checks.flatMap((check) => list(check.evidence)));
      // Old guides did not name criteria: compare only paths already bound by the Task.
      const pinned = unique([
        ...recorded,
        ...item.evidence.filter((ref) => Object.hasOwn(row.digests || {}, ref)),
      ]);
      const missing = pinned.filter((ref) => !matches(ref));
      const reasons = unique([
        ...item.reasons,
        ...missing.map((ref) => "回归证据缺失或已变更：" + ref),
        ...checks
          .filter((c) => !list(c.evidence).length)
          .map((c) => "验证步骤缺少证据：" + c.step),
      ]);
      return {
        ...item,
        status: reasons.length ? "missing" : item.status,
        reasons,
        evidence: unique(
          [...item.evidence, ...recorded].filter(
            (ref) => !missing.includes(ref),
          ),
        ),
        runs: unique([
          ...item.runs,
          ...(checks.length && row.runRef ? [row.runRef] : []),
        ]),
      };
    }),
  );
}
