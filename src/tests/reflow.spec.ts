import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ReflowService } from "../reflow/reflow.service";
import { validateSchedule } from "../reflow/constraint-checker";
import type { MaintenanceWindow, WorkCenterDoc, WorkOrderDoc } from "../reflow/types";

function wc(
  docId: string,
  shifts: WorkCenterDoc["data"]["shifts"],
  maintenanceWindows: MaintenanceWindow[] = []
): WorkCenterDoc {
  return {
    docId,
    docType: "workCenter",
    data: { name: docId, shifts, maintenanceWindows },
  };
}

function wo(input: {
  id: string;
  wcId: string;
  start: string;
  end: string;
  duration: number;
  deps?: string[];
  maint?: boolean;
}): WorkOrderDoc {
  return {
    docId: input.id,
    docType: "workOrder",
    data: {
      workOrderNumber: input.id,
      manufacturingOrderId: "MO-T",
      workCenterId: input.wcId,
      startDate: input.start,
      endDate: input.end,
      durationMinutes: input.duration,
      isMaintenance: input.maint || false,
      dependsOnWorkOrderIds: input.deps || [],
    },
  };
}

describe("reflow", () => {
  it("flags overlapping maintenance work orders in strict validation mode", () => {
    const workCenters = [wc("WC-M", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }])];
    const workOrders = [
      wo({
        id: "WO-M-1",
        wcId: "WC-M",
        start: "2026-03-02T09:00:00Z",
        end: "2026-03-02T11:00:00Z",
        duration: 120,
        maint: true,
      }),
      wo({
        id: "WO-M-2",
        wcId: "WC-M",
        start: "2026-03-02T10:00:00Z",
        end: "2026-03-02T12:00:00Z",
        duration: 120,
        maint: true,
      }),
    ];

    const issues = validateSchedule(workOrders, workCenters, { strictMaintenanceOverlap: true });
    assert.equal(
      issues.some((i) => i.type === "OVERLAP"),
      true
    );
  });

  it("supports overnight shifts (22:00-06:00)", () => {
    const workCenters = [
      wc("WC-N", [
        { dayOfWeek: 1, startHour: 22, endHour: 6 },
        { dayOfWeek: 2, startHour: 22, endHour: 6 },
        { dayOfWeek: 3, startHour: 22, endHour: 6 },
        { dayOfWeek: 4, startHour: 22, endHour: 6 },
        { dayOfWeek: 5, startHour: 22, endHour: 6 },
      ]),
    ];

    const workOrders = [
      wo({
        id: "WO-N-1",
        wcId: "WC-N",
        start: "2026-03-02T23:00:00Z",
        end: "2026-03-03T01:00:00Z",
        duration: 120,
      }),
      wo({
        id: "WO-N-2",
        wcId: "WC-N",
        start: "2026-03-03T01:00:00Z",
        end: "2026-03-03T03:00:00Z",
        duration: 120,
        deps: ["WO-N-1"],
      }),
    ];

    const result = new ReflowService().reflow({ workOrders, workCenters });
    const byId = new Map(result.updatedWorkOrders.map((w) => [w.docId, w]));

    assert.equal(byId.get("WO-N-1")?.data.startDate, "2026-03-02T23:00:00Z");
    assert.equal(byId.get("WO-N-1")?.data.endDate, "2026-03-03T01:00:00Z");
    assert.equal(byId.get("WO-N-2")?.data.startDate, "2026-03-03T01:00:00Z");
    assert.equal(byId.get("WO-N-2")?.data.endDate, "2026-03-03T03:00:00Z");

    const issues = validateSchedule(result.updatedWorkOrders, workCenters);
    assert.equal(issues.length, 0);
  });

  it("handles maintenance window pauses inside overnight shifts with exact timestamps", () => {
    const workCenters = [
      wc(
        "WC-ON-MW",
        [{ dayOfWeek: 1, startHour: 22, endHour: 6 }],
        [{ startDate: "2026-03-03T00:00:00Z", endDate: "2026-03-03T01:00:00Z", reason: "cleaning" }]
      ),
    ];

    const workOrders = [
      wo({
        id: "WO-ON-1",
        wcId: "WC-ON-MW",
        start: "2026-03-02T23:00:00Z",
        end: "2026-03-03T02:00:00Z",
        duration: 180,
      }),
      wo({
        id: "WO-ON-2",
        wcId: "WC-ON-MW",
        start: "2026-03-03T02:00:00Z",
        end: "2026-03-03T04:00:00Z",
        duration: 120,
        deps: ["WO-ON-1"],
      }),
    ];

    const result = new ReflowService().reflow({ workOrders, workCenters });
    const byId = new Map(result.updatedWorkOrders.map((w) => [w.docId, w]));

    assert.equal(byId.get("WO-ON-1")?.data.startDate, "2026-03-02T23:00:00Z");
    assert.equal(byId.get("WO-ON-1")?.data.endDate, "2026-03-03T03:00:00Z");
    assert.equal(byId.get("WO-ON-2")?.data.startDate, "2026-03-03T03:00:00Z");
    assert.equal(byId.get("WO-ON-2")?.data.endDate, "2026-03-03T05:00:00Z");

    const issues = validateSchedule(result.updatedWorkOrders, workCenters);
    assert.equal(issues.length, 0);
  });

  it("enforces multiple-parent dependencies with exact timestamps", () => {
    const workCenters = [
      wc("WC-P-A", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }]),
      wc("WC-P-B", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }]),
    ];

    const workOrders = [
      wo({
        id: "WO-P-1",
        wcId: "WC-P-A",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
      wo({
        id: "WO-P-2",
        wcId: "WC-P-B",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T10:00:00Z",
        duration: 120,
      }),
      wo({
        id: "WO-P-C",
        wcId: "WC-P-A",
        start: "2026-03-02T08:30:00Z",
        end: "2026-03-02T09:30:00Z",
        duration: 60,
        deps: ["WO-P-1", "WO-P-2"],
      }),
    ];

    const result = new ReflowService().reflow({ workOrders, workCenters });
    const byId = new Map(result.updatedWorkOrders.map((w) => [w.docId, w]));

    assert.equal(byId.get("WO-P-C")?.data.startDate, "2026-03-02T10:00:00Z");
    assert.equal(byId.get("WO-P-C")?.data.endDate, "2026-03-02T11:00:00Z");

    const issues = validateSchedule(result.updatedWorkOrders, workCenters);
    assert.equal(issues.length, 0);
  });

  it("preserves same-work-center original order when competing critical paths are ready", () => {
    const workCenters = [
      wc("WC-ORD", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }]),
      wc("WC-DEP", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }]),
    ];

    const workOrders = [
      wo({
        id: "WO-ORD-A",
        wcId: "WC-ORD",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
      wo({
        id: "WO-ORD-B",
        wcId: "WC-ORD",
        start: "2026-03-02T09:00:00Z",
        end: "2026-03-02T10:00:00Z",
        duration: 60,
      }),
      wo({
        id: "WO-ORD-C",
        wcId: "WC-DEP",
        start: "2026-03-02T10:00:00Z",
        end: "2026-03-02T11:00:00Z",
        duration: 60,
        deps: ["WO-ORD-B"],
      }),
    ];

    const result = new ReflowService().reflow({ workOrders, workCenters });
    const byId = new Map(result.updatedWorkOrders.map((w) => [w.docId, w]));

    assert.equal(byId.get("WO-ORD-A")?.data.startDate, "2026-03-02T08:00:00Z");
    assert.equal(byId.get("WO-ORD-B")?.data.startDate, "2026-03-02T09:00:00Z");
    assert.equal(byId.get("WO-ORD-B")?.data.endDate, "2026-03-02T10:00:00Z");
    assert.equal(byId.get("WO-ORD-C")?.data.startDate, "2026-03-02T10:00:00Z");
  });

  it("supports long-horizon scheduling beyond two weeks", () => {
    const workCenters = [wc("WC-LH", [{ dayOfWeek: 1, startHour: 8, endHour: 9 }])];
    const workOrders = [
      wo({
        id: "WO-LH-1",
        wcId: "WC-LH",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 180,
      }),
    ];

    const result = new ReflowService().reflow({ workOrders, workCenters });
    const out = result.updatedWorkOrders[0];
    assert.equal(out.data.startDate, "2026-03-02T08:00:00Z");
    assert.equal(out.data.endDate, "2026-03-16T09:00:00Z");
  });

  it("detects circular dependency as impossible schedule", () => {
    const workCenters = [wc("WC-C", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }])];
    const workOrders = [
      wo({
        id: "WO-C-1",
        wcId: "WC-C",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
        deps: ["WO-C-2"],
      }),
      wo({
        id: "WO-C-2",
        wcId: "WC-C",
        start: "2026-03-02T09:00:00Z",
        end: "2026-03-02T10:00:00Z",
        duration: 60,
        deps: ["WO-C-1"],
      }),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters }),
      /Likely a circular dependency/
    );
  });

  it("fails fast when a dependency references an unknown work order", () => {
    const workCenters = [wc("WC-F", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }])];
    const workOrders = [
      wo({
        id: "WO-F-1",
        wcId: "WC-F",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
        deps: ["WO-MISSING"],
      }),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters }),
      /depends on unknown workOrderId/
    );
  });

  it("fails fast when a work order references an unknown work center", () => {
    const workCenters = [wc("WC-GOOD", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }])];
    const workOrders = [
      wo({
        id: "WO-F-2",
        wcId: "WC-MISSING",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters }),
      /references unknown workCenterId/
    );
  });

  it("fails fast on negative duration", () => {
    const workCenters = [wc("WC-NEG", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }])];
    const workOrders = [
      wo({
        id: "WO-NEG-1",
        wcId: "WC-NEG",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: -5,
      }),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters }),
      /invalid durationMinutes/
    );
  });

  it("fails fast on invalid work-order timestamps", () => {
    const workCenters = [wc("WC-BAD-DATE", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }])];
    const workOrders = [
      wo({
        id: "WO-BAD-DATE-1",
        wcId: "WC-BAD-DATE",
        start: "not-a-date",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters }),
      /Invalid timestamp/
    );
  });

  it("fails fast on invalid shift day/hour configuration", () => {
    const workCenters = [
      wc("WC-BAD-SHIFT", [{ dayOfWeek: 9, startHour: 8, endHour: 17 }]),
    ];
    const workOrders = [
      wo({
        id: "WO-BAD-SHIFT-1",
        wcId: "WC-BAD-SHIFT",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters }),
      /invalid shift dayOfWeek/
    );

    const badHourCenters = [
      wc("WC-BAD-HOUR", [{ dayOfWeek: 1, startHour: 8, endHour: 25 }]),
    ];

    assert.throws(
      () => new ReflowService().reflow({ workOrders: [{ ...workOrders[0], data: { ...workOrders[0].data, workCenterId: "WC-BAD-HOUR" } }], workCenters: badHourCenters }),
      /invalid shift endHour/
    );
  });

  it("fails fast on invalid maintenance window ranges and timestamps", () => {
    const workOrders = [
      wo({
        id: "WO-MW-1",
        wcId: "WC-MW",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
    ];

    const reversedWindowCenters = [
      wc("WC-MW", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }], [
        { startDate: "2026-03-02T10:00:00Z", endDate: "2026-03-02T09:00:00Z" },
      ]),
    ];
    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters: reversedWindowCenters }),
      /invalid maintenance window/
    );

    const badDateWindowCenters = [
      wc("WC-MW", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }], [
        { startDate: "bad-date", endDate: "2026-03-02T09:00:00Z" },
      ]),
    ];
    assert.throws(
      () => new ReflowService().reflow({ workOrders, workCenters: badDateWindowCenters }),
      /Invalid timestamp/
    );
  });

  it("emits optimization metrics including delay sum and per-work-center idle analysis", () => {
    const workCenters = [
      wc("WC-MET-A", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }]),
      wc("WC-MET-B", [{ dayOfWeek: 1, startHour: 8, endHour: 17 }]),
    ];

    const workOrders = [
      wo({
        id: "WO-MET-1",
        wcId: "WC-MET-A",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T10:00:00Z",
        duration: 120,
      }),
      wo({
        id: "WO-MET-2",
        wcId: "WC-MET-A",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
        deps: ["WO-MET-1"],
      }),
      wo({
        id: "WO-MET-3",
        wcId: "WC-MET-B",
        start: "2026-03-02T08:00:00Z",
        end: "2026-03-02T09:00:00Z",
        duration: 60,
      }),
    ];

    const result = new ReflowService().reflow({ workOrders, workCenters });
    const expectedDelaySum = result.changes.reduce(
      (acc, c) => acc + (c.deltaMinutesEnd > 0 ? c.deltaMinutesEnd : 0),
      0
    );

    assert.equal(result.metrics.totalDelayIntroducedMinutes, expectedDelaySum);
    assert.equal(
      result.metrics.movedWorkOrders + result.metrics.unchangedWorkOrders,
      result.metrics.totalWorkOrders
    );
    assert.equal(result.metrics.totalWorkOrders, workOrders.length);
    assert.equal(result.metrics.workCenterAnalysis.length, workCenters.length);

    const byWC = new Map(result.metrics.workCenterAnalysis.map((m) => [m.workCenterId, m]));
    assert.equal(byWC.get("WC-MET-A")?.movedWorkOrders, 1);
    assert.equal(byWC.get("WC-MET-B")?.movedWorkOrders, 0);
    assert.equal(
      result.metrics.totalIdleMinutes,
      result.metrics.workCenterAnalysis.reduce((acc, wcMetrics) => acc + wcMetrics.totalIdleMinutes, 0)
    );
  });
});
