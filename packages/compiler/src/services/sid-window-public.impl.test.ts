import { describe, expect, it } from "vitest";
import { buildSidProgram, sidRecords } from "../../test-support/sid-public-build.js";
import { SID_PUBLIC_PROGRAMS } from "../../test-support/sid-public-programs.js";
import { isEvidenceRecord } from "../artifacts/evidence-validation.js";

describe.each(SID_PUBLIC_PROGRAMS)("public optimized SID program: $name", (program) => {
  it.each(["none", "balanced", "speed", "size"] as const)(
    "should preserve real output and fixed resource limits in %s mode",
    async (optimization) => {
      const { costs, debug, prg } = await buildSidProgram(
        program.name,
        program.source,
        program.target,
        optimization,
      );
      expect(debug.profileId).toBe(program.target);
      expect(debug.optimization).toBe(optimization);
      expect(debug.safety.boundsCheck).toBe(false);
      expect(costs.totals.programBytes).toBe(prg.length - 2);
      expect(costs.totals.programBytes).toBeLessThanOrEqual(program.maxBytes);
      const resources = new Map(costs.totals.resources.map((record) => [record.id, record.value]));
      expect(resources.get("residentRam")).toBeLessThanOrEqual(1024);
      expect(resources.get("zeroPage")).toBeLessThanOrEqual(24);
      expect(resources.get("hardwareStack")).toBeLessThanOrEqual(8);
      expect(resources.get("scratch")).toBe(0);
      if (optimization === "none") {
        expect(costs.decisions).toEqual([]);
        return;
      }
      const decision = costs.decisions[0];
      expect(decision?.mode).toBe(optimization);
      const candidates = sidRecords(decision?.candidates);
      const ordinary = candidates.filter(
        ({ id }) => typeof id === "string" && /:(closed|direct):original:full$/u.test(id),
      );
      expect(ordinary.length).toBeGreaterThan(0);
      if (program.expectsRawAdmission) {
        expect(
          ordinary.some(
            ({ feasibility }) => isEvidenceRecord(feasibility) && feasibility.kind === "feasible",
          ),
        ).toBe(true);
      } else {
        // A successful public fallback is not proof that this optional raw route closed.
        expect(
          ordinary.some(
            ({ feasibility }) =>
              isEvidenceRecord(feasibility) &&
              feasibility.kind === "rejected" &&
              sidRecords(feasibility.reasons).some(
                ({ detail }) =>
                  typeof detail === "string" && /Raw|raw|address|control flow/u.test(detail),
              ),
          ),
        ).toBe(true);
      }
    },
  );
});
