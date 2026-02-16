// src/index.ts
import fs from "fs";
import readline from "readline";
import { ReflowService } from "./reflow/reflow.service";
import type { AnyDoc, WorkCenterDoc, WorkOrderDoc } from "./reflow/types";
import { validateSchedule } from "./reflow/constraint-checker";

async function loadNdjson(path: string): Promise<AnyDoc[]> {
  const input = fs.createReadStream(path, { encoding: "utf-8" });
  const rl = readline.createInterface({ input, crlfDelay: Infinity });

  const docs: AnyDoc[] = [];
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    docs.push(JSON.parse(trimmed));
  }
  return docs;
}

async function main() {
  const args = process.argv.slice(2);
  const inputPath = args.find((a) => !a.startsWith("-"));
  const strictMaintenanceOverlap = !args.includes("--allow-maint-overlap");
  const enforceMaintenanceShifts = args.includes("--enforce-maint-shifts");

  if (!inputPath) {
    console.error(
      "Usage: npx ts-node src/index.ts <path-to-ndjson> [--allow-maint-overlap]\n" +
        "Default validation is strict and flags maintenance-vs-maintenance overlaps.\n" +
        "Pass --enforce-maint-shifts to validate maintenance work orders against shift boundaries."
    );
    process.exit(1);
  }

  const docs = await loadNdjson(inputPath);

  const workOrders = docs.filter((d) => d.docType === "workOrder") as WorkOrderDoc[];
  const workCenters = docs.filter((d) => d.docType === "workCenter") as WorkCenterDoc[];

  const service = new ReflowService();
  const result = service.reflow({ workOrders, workCenters });
  const issues = validateSchedule(result.updatedWorkOrders, workCenters, {
    strictMaintenanceOverlap,
    enforceMaintenanceShifts,
  });

  console.log("Updated work orders:", result.updatedWorkOrders.length);
  console.log("Changes:", result.changes.length);
  console.log("Metrics:", result.metrics);
  console.log("Strict maintenance overlap validation:", strictMaintenanceOverlap);
  console.log("Enforce maintenance shift validation:", enforceMaintenanceShifts);
  console.log("Validation issues:", issues.length);
  console.log("Explanation:", result.explanation);

  fs.writeFileSync("updated_work_orders.json", JSON.stringify(result.updatedWorkOrders, null, 2));
  fs.writeFileSync("changes.json", JSON.stringify(result.changes, null, 2));
  fs.writeFileSync("validation_issues.json", JSON.stringify(issues, null, 2));
  fs.writeFileSync("explanation.txt", `${result.explanation}\n`);
  fs.writeFileSync("metrics.json", JSON.stringify(result.metrics, null, 2));

  if (issues.length > 0) {
    console.log("First 20 issues:", issues.slice(0, 20));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
