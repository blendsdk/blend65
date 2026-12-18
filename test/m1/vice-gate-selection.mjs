import { COMPILER_NORMALIZATION_POLICY } from "./vice-compiler-normalization.mjs";
const HASH = /^[a-f0-9]{64}$/u;
const FILE = /^test\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9][a-zA-Z0-9_.-]*\.(?:spec|impl)\.test\.ts$/u;

/** Only complete runtime result evidence may enter the aggregate file key. */
export function validCompilerEvidence(value) {
  return Boolean(
    value &&
    value.version === 1 &&
    typeof value.complete === "boolean" &&
    (value.digest === null || (typeof value.digest === "string" && HASH.test(value.digest))) &&
    (value.normalizedDigest === undefined ||
      value.normalizedDigest === null ||
      (typeof value.normalizedDigest === "string" && HASH.test(value.normalizedDigest))) &&
    Array.isArray(value.reasons) &&
    value.reasons.length <= 64 &&
    value.reasons.every((reason) => typeof reason === "string" && reason.length <= 256) &&
    Array.isArray(value.calls) &&
    value.calls.length <= 10_000 &&
    value.calls.every(
      (call) =>
        call &&
        typeof call.api === "string" &&
        /^[a-zA-Z0-9@/_.:-]{1,160}$/u.test(call.api) &&
        ["return", "throw"].includes(call.outcome) &&
        (call.digest === null || (typeof call.digest === "string" && HASH.test(call.digest))),
    ) &&
    (!value.complete ||
      (HASH.test(value.digest) &&
        value.reasons.length === 0 &&
        value.calls.every((call) => HASH.test(call.digest)))),
  );
}

/** Accept only canonical repository test paths, never scratch or option injection. */
export function validViceFile(file) {
  return typeof file === "string" && FILE.test(file);
}

/** Validate bounded, detached file evidence before using it for selection. */
export function validFileRun(run) {
  return (
    run &&
    run.version === 2 &&
    (run.closure === null || (typeof run.closure === "string" && HASH.test(run.closure))) &&
    (run.fileKey === null || (typeof run.fileKey === "string" && HASH.test(run.fileKey))) &&
    (run.normalizationPolicy === undefined ||
      run.normalizationPolicy === null ||
      run.normalizationPolicy === COMPILER_NORMALIZATION_POLICY) &&
    validCompilerEvidence(run.compiler) &&
    validViceFile(run.file) &&
    typeof run.run === "string" &&
    /^[a-zA-Z0-9-]{1,100}$/u.test(run.run) &&
    typeof run.date === "string" &&
    Number.isFinite(Date.parse(run.date)) &&
    ["prepare", "execute"].includes(run.mode) &&
    ["pass", "fail", "unknown", "prepared"].includes(run.fileOutcome) &&
    typeof run.complete === "boolean" &&
    Array.isArray(run.tests) &&
    run.tests.length <= 10_000 &&
    run.tests.every(
      (test) =>
        test &&
        typeof test.id === "string" &&
        test.id.length > 0 &&
        test.id.length <= 1024 &&
        ["pass", "fail", "skip", "unknown", "prepared"].includes(test.outcome),
    ) &&
    Array.isArray(run.journeys) &&
    run.journeys.length <= 10_000 &&
    run.journeys.every(
      (journey) =>
        journey &&
        typeof journey.id === "string" &&
        journey.id.length > 0 &&
        journey.id.length <= 2048 &&
        typeof journey.testId === "string" &&
        (journey.prelaunch === null || typeof journey.prelaunch === "string") &&
        (journey.runtime === null || typeof journey.runtime === "string") &&
        ["eligible", "ineligible", "not-fingerprinted"].includes(journey.eligibility) &&
        typeof journey.reason === "string" &&
        journey.reason.length <= 2048 &&
        ["completed", "failed", "not-run"].includes(journey.execution),
    )
  );
}

/** A baseline requires the file, every test, and every live journey to have completed successfully. */
export function qualifyFileRun(run) {
  if (
    !validFileRun(run) ||
    run.mode !== "execute" ||
    !run.complete ||
    run.fileOutcome !== "pass" ||
    !run.compiler.complete ||
    !HASH.test(run.fileKey) ||
    !HASH.test(run.closure) ||
    !run.tests.length ||
    !run.journeys.length ||
    !run.tests.every((test) => test.outcome === "pass")
  )
    return false;
  const tests = new Set(run.tests.map((test) => test.id));
  const identities = new Set();
  return run.journeys.every((journey) => {
    if (identities.has(journey.id)) return false;
    identities.add(journey.id);
    return (
      tests.has(journey.testId) &&
      journey.execution === "completed" &&
      journey.eligibility === "eligible" &&
      HASH.test(journey.prelaunch) &&
      HASH.test(journey.runtime)
    );
  });
}

/** Keep the last full pass, latest live attempt, and sticky runtime-variance evidence. */
export function updateFileState(previous, run) {
  if (!validFileRun(run) || run.mode !== "execute") return previous;
  const old = previous?.lastPass;
  const unstable = new Set(previous?.unstable ?? []);
  const observations = [...(previous?.observations ?? [])];
  for (const journey of run.journeys) {
    // A failed inspection still observed requests. Forgetting them after a later
    // pass would hide unexplained feedback, including partial failed transcripts.
    if (HASH.test(journey.prelaunch) && HASH.test(journey.runtime)) {
      const former = observations.find(
        (item) => item.id === journey.id && item.prelaunch === journey.prelaunch,
      );
      if (former && former.runtime !== journey.runtime) unstable.add(journey.prelaunch);
      if (!former)
        observations.push({
          id: journey.id,
          prelaunch: journey.prelaunch,
          runtime: journey.runtime,
        });
    }
  }
  // Exhausting the bounded history disables reuse. Dropping old observations
  // silently would forget a previously seen variance when inputs recur.
  const exhausted = previous?.exhausted === true || observations.length > 10_000;
  return {
    version: 1,
    file: run.file,
    lastAttempt: run,
    lastPass: qualifyFileRun(run) ? run : (old ?? null),
    unstable: [...unstable],
    observations: observations.slice(0, 10_000),
    exhausted,
  };
}

/** Select fail-closed; monitor transcripts never stand in for freshly prepared inputs. */
export function selectViceFiles(files, preparedRuns, states, allowlist = new Map()) {
  const selected = [];
  const skipped = [];
  for (const file of files) {
    const reasons = [];
    const state = states.get(file);
    const prior = state?.lastPass;
    const candidates = preparedRuns.filter((run) => run.file === file);
    const prepared = candidates.length === 1 ? candidates[0] : null;
    const review = allowlist.get(file);
    if (!review) reasons.push("file is not on the reviewed reuse allowlist");
    if (!qualifyFileRun(prior)) reasons.push("no recorded full pass");
    if (!state?.lastAttempt || !qualifyFileRun(state.lastAttempt))
      reasons.push("latest live attempt is not a full pass");
    if (state?.exhausted) reasons.push("runtime observation history exhausted");
    if (
      !validFileRun(prepared) ||
      prepared.mode !== "prepare" ||
      !prepared.complete ||
      prepared.fileOutcome !== "prepared" ||
      !prepared.tests.length ||
      !prepared.tests.every((test) => test.outcome === "prepared")
    )
      reasons.push("incomplete or failed discovery");
    if (validFileRun(prepared)) {
      if (review && review.reviewedClosure !== prepared.closure)
        reasons.push("reviewed source or helper closure changed");
      if (
        review?.normalization === COMPILER_NORMALIZATION_POLICY &&
        (prepared.normalizationPolicy !== COMPILER_NORMALIZATION_POLICY ||
          !HASH.test(prepared.compiler.normalizedDigest))
      )
        reasons.push("reviewed compiler normalization unavailable");
      if (!prepared.compiler.complete || !HASH.test(prepared.fileKey))
        reasons.push("complete runtime compiler capture unavailable");
      if (prior?.fileKey !== prepared.fileKey)
        reasons.push("file compiler results or inputs changed");
      const ids = new Set();
      for (const journey of prepared.journeys) {
        if (ids.has(journey.id)) reasons.push("duplicate journey");
        ids.add(journey.id);
        if (journey.eligibility !== "eligible" || !HASH.test(journey.prelaunch))
          reasons.push(journey.reason || "ineligible, unknown or not fingerprinted journey");
        if (state?.unstable?.includes(journey.prelaunch)) reasons.push("observed runtime variance");
      }
      if (prior) {
        if (
          prepared.journeys.length !== prior.journeys.length ||
          prepared.journeys.some(
            (journey) => !prior.journeys.some((item) => item.id === journey.id),
          )
        )
          reasons.push("new or missing journey");
        for (const journey of prepared.journeys)
          if (
            !prior.journeys.some(
              (item) => item.id === journey.id && item.prelaunch === journey.prelaunch,
            )
          )
            reasons.push("pre-launch inputs or helper closure changed");
        const tests = new Set(prepared.tests.map((test) => test.id));
        if (tests.size !== prior.tests.length || prior.tests.some((test) => !tests.has(test.id)))
          reasons.push("test discovery changed");
      }
    }
    if (reasons.length) selected.push({ file, reasons: [...new Set(reasons)] });
    else skipped.push({ file, run: prior.run, date: prior.date });
  }
  return { selected, skipped };
}
