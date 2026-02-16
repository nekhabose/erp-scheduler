import { DateTime } from "luxon";
import type { WorkCenterDoc, WorkOrderDoc } from "./types";
import { dtFromISO, findShiftFor, nextShiftStartAtOrAfter, shiftEnd } from "../utils/date-utils";

export type ValidationIssueType = "OVERLAP" | "DEPENDENCY" | "SHIFT" | "MAINTENANCE_WINDOW";

export interface ValidationIssue {
  type: ValidationIssueType;
  workCenterId?: string;
  workOrderId?: string;
  message: string;
}

export interface ValidationOptions {
  strictMaintenanceOverlap?: boolean;
  enforceMaintenanceShifts?: boolean;
}

type TimeSegment = {
  startMs: number;
  endMs: number;
  workOrderId: string;
};

type Range = {
  startMs: number;
  endMs: number;
};

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length === 0) return [];

  const sorted = ranges
    .slice()
    .sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.endMs - b.endMs));
  const merged: Range[] = [{ ...sorted[0] }];

  for (let i = 1; i < sorted.length; i++) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, cur.endMs);
    } else {
      merged.push({ ...cur });
    }
  }

  return merged;
}

function splitByShifts(startMs: number, endMs: number, wc: WorkCenterDoc): Range[] {
  if (endMs <= startMs) return [];

  const shifts = wc.data.shifts || [];
  if (shifts.length === 0) return [];

  const out: Range[] = [];
  let cursor = DateTime.fromMillis(startMs, { zone: "utc" });
  const end = DateTime.fromMillis(endMs, { zone: "utc" });

  while (cursor < end) {
    const shift = findShiftFor(cursor, shifts);
    if (!shift) {
      const next = nextShiftStartAtOrAfter(cursor, shifts);
      if (next <= cursor) break;
      cursor = next;
      continue;
    }

    const segStartMs = cursor.toMillis();
    const segEndMs = Math.min(shiftEnd(cursor, shifts).toMillis(), endMs);
    if (segEndMs > segStartMs) {
      out.push({ startMs: segStartMs, endMs: segEndMs });
    }

    const nextCursor = DateTime.fromMillis(segEndMs, { zone: "utc" });
    if (nextCursor <= cursor) break;
    cursor = nextCursor;
  }

  return out;
}

function subtractRanges(base: Range[], cuts: Range[]): Range[] {
  if (base.length === 0 || cuts.length === 0) return base;

  const mergedCuts = mergeRanges(cuts);
  const out: Range[] = [];
  let cutIdx = 0;

  for (const seg of base) {
    let cursor = seg.startMs;

    while (cutIdx < mergedCuts.length && mergedCuts[cutIdx].endMs <= cursor) {
      cutIdx++;
    }

    let j = cutIdx;
    while (j < mergedCuts.length && mergedCuts[j].startMs < seg.endMs) {
      const cut = mergedCuts[j];

      if (cut.startMs > cursor) {
        out.push({ startMs: cursor, endMs: Math.min(cut.startMs, seg.endMs) });
      }

      cursor = Math.max(cursor, cut.endMs);
      if (cursor >= seg.endMs) break;
      j++;
    }

    if (cursor < seg.endMs) {
      out.push({ startMs: cursor, endMs: seg.endMs });
    }
  }

  return out;
}

function overlapsAny(target: Range, ranges: Range[]): boolean {
  for (const r of ranges) {
    if (r.startMs >= target.endMs) break;
    if (r.endMs > target.startMs) return true;
  }
  return false;
}

function totalMinutes(ranges: Range[]): number {
  let ms = 0;
  for (const r of ranges) {
    ms += r.endMs - r.startMs;
  }
  return Math.round(ms / 60_000);
}

export function validateSchedule(
  workOrders: WorkOrderDoc[],
  workCenters: WorkCenterDoc[],
  options: ValidationOptions = {}
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const strictMaintenanceOverlap = options.strictMaintenanceOverlap ?? true;
  const enforceMaintenanceShifts = options.enforceMaintenanceShifts ?? false;

  const wcById = new Map(workCenters.map((w) => [w.docId, w]));
  const woById = new Map(workOrders.map((w) => [w.docId, w]));
  const isMaintenanceByWO = new Map(workOrders.map((w) => [w.docId, w.data.isMaintenance]));

  const maintenanceByWC = new Map<string, Range[]>();
  const fixedBlocksByWC = new Map<string, Range[]>();
  for (const wc of workCenters) {
    const windowRanges: Range[] = (wc.data.maintenanceWindows || []).map((mw) => ({
      startMs: dtFromISO(mw.startDate).toMillis(),
      endMs: dtFromISO(mw.endDate).toMillis(),
    }));
    maintenanceByWC.set(wc.docId, mergeRanges(windowRanges));
    fixedBlocksByWC.set(wc.docId, windowRanges);
  }

  for (const wo of workOrders) {
    if (!wo.data.isMaintenance) continue;
    const list = fixedBlocksByWC.get(wo.data.workCenterId) || [];
    list.push({
      startMs: dtFromISO(wo.data.startDate).toMillis(),
      endMs: dtFromISO(wo.data.endDate).toMillis(),
    });
    fixedBlocksByWC.set(wo.data.workCenterId, list);
  }

  for (const [wcId, blocks] of fixedBlocksByWC.entries()) {
    fixedBlocksByWC.set(wcId, mergeRanges(blocks));
  }

  const activeByWO = new Map<string, Range[]>();
  for (const wo of workOrders) {
    const wc = wcById.get(wo.data.workCenterId);
    if (!wc) {
      activeByWO.set(wo.docId, []);
      continue;
    }

    const startMs = dtFromISO(wo.data.startDate).toMillis();
    const endMs = dtFromISO(wo.data.endDate).toMillis();

    if (wo.data.isMaintenance) {
      if (enforceMaintenanceShifts) {
        activeByWO.set(wo.docId, splitByShifts(startMs, endMs, wc));
      } else {
        activeByWO.set(
          wo.docId,
          endMs > startMs ? [{ startMs, endMs }] : []
        );
      }
      continue;
    }

    const inShift = splitByShifts(startMs, endMs, wc);
    const fixedBlocks = fixedBlocksByWC.get(wc.docId) || [];
    activeByWO.set(wo.docId, subtractRanges(inShift, fixedBlocks));
  }

  // 1) Work center overlaps (on active processing segments)
  const byWC = new Map<string, WorkOrderDoc[]>();
  for (const wo of workOrders) {
    const wcId = wo.data.workCenterId;
    if (!byWC.has(wcId)) byWC.set(wcId, []);
    byWC.get(wcId)!.push(wo);
  }

  for (const [wcId, list] of byWC.entries()) {
    const segs: TimeSegment[] = [];
    for (const wo of list) {
      for (const s of activeByWO.get(wo.docId) || []) {
        segs.push({ startMs: s.startMs, endMs: s.endMs, workOrderId: wo.docId });
      }
    }

    segs.sort((a, b) => (a.startMs !== b.startMs ? a.startMs - b.startMs : a.endMs - b.endMs));

    let last: TimeSegment | null = null;
    for (const cur of segs) {
      const curIsMaint = isMaintenanceByWO.get(cur.workOrderId) || false;
      const lastIsMaint = last ? isMaintenanceByWO.get(last.workOrderId) || false : false;
      const skipMaintMaint = !strictMaintenanceOverlap && curIsMaint && lastIsMaint;

      if (!skipMaintMaint && last && cur.workOrderId !== last.workOrderId && cur.startMs < last.endMs) {
        issues.push({
          type: "OVERLAP",
          workCenterId: wcId,
          workOrderId: cur.workOrderId,
          message: `Overlap on ${wcId}: ${last.workOrderId} overlaps ${cur.workOrderId}`,
        });
      }

      if (!last || cur.endMs > last.endMs) {
        last = cur;
      }
    }
  }

  // 2) Dependencies must finish before child starts
  for (const wo of workOrders) {
    const childStart = dtFromISO(wo.data.startDate).toMillis();
    for (const parentId of wo.data.dependsOnWorkOrderIds || []) {
      const parent = woById.get(parentId);
      if (!parent) continue;
      const parentEnd = dtFromISO(parent.data.endDate).toMillis();
      if (parentEnd > childStart) {
        issues.push({
          type: "DEPENDENCY",
          workOrderId: wo.docId,
          message: `Dependency violation: ${wo.docId} starts before ${parentId} ends`,
        });
      }
    }
  }

  // 3) Shifts + maintenance windows
  for (const wo of workOrders) {
    const wc = wcById.get(wo.data.workCenterId);
    if (!wc) continue;

    const woStart = dtFromISO(wo.data.startDate);
    const woEnd = dtFromISO(wo.data.endDate);
    const active = activeByWO.get(wo.docId) || [];

    // Maintenance windows
    if (!wo.data.isMaintenance) {
      for (const mw of maintenanceByWC.get(wc.docId) || []) {
        if (
          overlapsAny(
            { startMs: mw.startMs, endMs: mw.endMs },
            active
          )
        ) {
          issues.push({
            type: "MAINTENANCE_WINDOW",
            workCenterId: wc.docId,
            workOrderId: wo.docId,
            message: `Maintenance window overlap: ${wo.docId} overlaps window ${DateTime.fromMillis(
              mw.startMs,
              { zone: "utc" }
            ).toISO()} - ${DateTime.fromMillis(mw.endMs, { zone: "utc" }).toISO()}`,
          });
        }
      }
    }

    // Shift sanity check for movable work: active time should match planned duration
    if (!wo.data.isMaintenance || enforceMaintenanceShifts) {
      const durationOk = totalMinutes(active) === wo.data.durationMinutes;
      const startsOnActiveBoundary = active.length > 0 && active[0].startMs === woStart.toMillis();
      const endsOnActiveBoundary =
        active.length > 0 && active[active.length - 1].endMs === woEnd.toMillis();

      if (!durationOk || !startsOnActiveBoundary || !endsOnActiveBoundary) {
        issues.push({
          type: "SHIFT",
          workCenterId: wc.docId,
          workOrderId: wo.docId,
          message: `Shift boundary issue: ${wo.docId} has invalid active-time placement`,
        });
      }
    }
  }

  return issues;
}
