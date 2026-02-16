import fs from "fs";
import path from "path";
import readline from "readline";
import { ReflowService } from "./reflow/reflow.service";
import type { AnyDoc, WorkCenterDoc, WorkOrderDoc } from "./reflow/types";
import { validateSchedule } from "./reflow/constraint-checker";

async function loadNdjson(filePath: string): Promise<AnyDoc[]> {
  const input = fs.createReadStream(filePath, { encoding: "utf-8" });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  const docs: AnyDoc[] = [];

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    docs.push(JSON.parse(trimmed));
  }

  return docs;
}

async function runScenario(filePath: string): Promise<void> {
  const docs = await loadNdjson(filePath);
  const workOrders = docs.filter((d) => d.docType === "workOrder") as WorkOrderDoc[];
  const workCenters = docs.filter((d) => d.docType === "workCenter") as WorkCenterDoc[];

  const result = new ReflowService().reflow({ workOrders, workCenters });
  const issues = validateSchedule(result.updatedWorkOrders, workCenters);

  console.log(`\nScenario: ${path.basename(filePath)}`);
  console.log(`- Updated work orders: ${result.updatedWorkOrders.length}`);
  console.log(`- Changes: ${result.changes.length}`);
  console.log(`- Validation issues: ${issues.length}`);
  console.log(`- Metrics: ${JSON.stringify(result.metrics)}`);
  if (result.changes.length === 0) {
    console.log("- Change details: none");
  } else {
    console.log("- Change details (what changed, why):");
    for (const change of result.changes) {
      console.log(
        `  - ${change.workOrderId} @ ${change.workCenterId}: ` +
          `start ${change.oldStartDate} -> ${change.newStartDate} (${change.deltaMinutesStart} min), ` +
          `end ${change.oldEndDate} -> ${change.newEndDate} (${change.deltaMinutesEnd} min). ` +
          `Why: ${change.reason}`
      );
    }
  }
}

async function main(): Promise<void> {
  const files = [
    "scenarios/scenario_delay_cascade.ndjson",
    "scenarios/scenario_shift_and_maintenance.ndjson",
    "scenarios/scenario_multi_parent_dependency.ndjson",
    "scenarios/scenario_long_horizon.ndjson",
    "scenarios/scenario_impossible_cycle.ndjson",
  ];

  for (const file of files) {
    try {
      await runScenario(file);
    } catch (error) {
      console.log(`\nScenario: ${path.basename(file)}`);
      console.log(`- Failed as expected? ${file.includes("impossible") ? "yes" : "no"}`);
      console.log(`- Error: ${(error as Error).message}`);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
