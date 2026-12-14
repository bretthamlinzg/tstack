import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPosition } from "./check_loop.ts";
import { buildRunReportFromState, formatRunReportMarkdown } from "./report.ts";
import { noContractKeyOut, withPipelineScenario } from "./test_helpers/pipeline_scenario.ts";

test("an unavailable proof stops without a product fix and resumes with the same budget", async () => {
  const dir = mkdtempSync(join(tmpdir(), "proof-runner-"));
  try {
    const branch = "feat/proof";
    await withPipelineScenario(dir, "runner", {
      branch,
      bareRemote: true,
      initialCommit: { file: "label.txt", content: "Select a message\n", message: "Change label" },
    }, async (s) => {
      s.fake.setOutputHandler(() => noContractKeyOut("A text change."));
      const unavailable = "printf '%s\\n' '{\"status\":\"BLOCKED\",\"reason\":\"No tests selected\"}'";
      s.initRun({ proofCommands: [unavailable + "; exit 2"] });
      let fixes = 0;
      const options = {
        buildRunner: () => ({ headSha: s.headSha, branch, baseBranch: "main" }),
        maxProofFixRounds: 0,
        fixRunner: () => {
          fixes += 1;
          throw new Error("No product fix is authorized");
        },
        sweepRunner: () => ({ status: "failed" as const, reason: "End of proof fixture", needsAdapter: true }),
      };
      const stopped = await s.run(options);
      expect(stopped.runStopped?.stopReason).toEqual("proof_runner_unavailable");
      expect(stopped.proofs.map((p) => [p.passed, p.blocked, p.summary])).toEqual([[false, true, "No tests selected"]]);
      expect(formatRunReportMarkdown(buildRunReportFromState(stopped))).toContain("**Proof:** BLOCKED");
      const resume = (cmd: string) => s.run({ ...options, resumeInput: { proofCommands: [cmd] } });
      const selectionOnly = "printf '%s\\n' '{\"blocked\":true,\"reason\":\"Discovery only\"}'";
      for (const block of [await s.run(options), await resume(selectionOnly), await resume(unavailable), await resume("exit 127")]) {
        expect(block.runStopped?.stopReason).toEqual("proof_runner_unavailable");
        expect(checkPosition(block, "proof", s.headSha)).toEqual({ failedCount: 0 });
      }
      const failed = await resume("echo 'Assertion failed' >&2; exit 1");
      expect(failed.runStopped?.stopReason).toEqual("proof_fix_limit_reached");
      expect(checkPosition(failed, "proof", s.headSha)).toEqual({ failedCount: 1 });
      expect(failed.runStopped?.question).toContain("after 1 attempt(s)");
      expect(fixes).toEqual(0);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
