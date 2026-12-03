// Queue time measures observed eligibility up to the first Host attempt. A thread acknowledgement is a separate event.
export function observeReady(job, reasons, at = new Date().toISOString()) {
  if (!job.timingVersion || job.firstAttemptAt) return;
  if (reasons.length) {
    if (job.readySince) {
      job.readyElapsedMs = (job.readyElapsedMs || 0) + Math.max(0, Date.parse(at) - Date.parse(job.readySince));
      delete job.readySince;
    }
  } else if (!job.readySince) {
    job.readyAt ||= at;
    job.readySince = at;
  }
}
export function firstAttempt(job, at) {
  if (!job.timingVersion || job.firstAttemptAt) return;
  job.firstAttemptAt = at;
  if (job.readySince) {
    job.readyElapsedMs = (job.readyElapsedMs || 0) + Math.max(0, Date.parse(at) - Date.parse(job.readySince));
    delete job.readySince;
  }
}
export function timing(job, reasons = [], at = Date.now()) {
  if (!job) return {};
  const delta = job.readySince && !job.firstAttemptAt && !reasons.length ? Math.max(0, at - Date.parse(job.readySince)) : 0;
  const queueWaitMs = job.readyAt ? (job.readyElapsedMs || 0) + delta : null;
  let state = "unknown";
  if (job.status === "done" || job.status === "superseded") state = job.status;
  else if (["error","dispatch-error"].includes(job.status)) state = "retry";
  else if (job.status === "running") state = job.waitingFor ? "human" : "running";
  else if (job.status === "queued") {
    if (job.dispatching) state = "dispatching";
    else if (reasons.length) state = "dependency";
    else state = "ready"; // An eligible legacy job has a known state but no historical duration.
  }
  return { requestId:job.requestId || null, queueState:state, queueWaitMs,
    submittedAt:job.submittedAt || null, readyAt:job.readyAt || null, firstAttemptAt:job.firstAttemptAt || null,
    startedAt:job.startedAt || null, submitToAttemptMs:job.submittedAt && job.firstAttemptAt
      ? Math.max(0, Date.parse(job.firstAttemptAt) - Date.parse(job.submittedAt)) : null,
    waitingFor:job.waitingFor || "", dependencyReasons:reasons };
}
export function queueSummary(records) {
  const result = {readyCount:0,dependencyCount:0,humanCount:0,dispatchingCount:0,oldestReady:null};
  for (const {job,goal,view} of records.values()) {
    switch (view.queueState) {
      case "ready": {
        result.readyCount++;
        if (job.firstAttemptAt || view.queueWaitMs === null) break;
        if (!result.oldestReady || result.oldestReady.waitMs < view.queueWaitMs) {
          result.oldestReady = {key:job.key,title:job.title,goal,readyAt:view.readyAt,waitMs:view.queueWaitMs};
        }
        break;
      }
      case "dependency": result.dependencyCount++; break;
      case "human": result.humanCount++; break;
      case "dispatching": result.dispatchingCount++; break;
    }
  }
  return result;
}
