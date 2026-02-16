// src/reflow/reflow.service.ts
import { DateTime } from "luxon";
import type {
  Block,
  ReflowChange,
  ReflowResult,
  WorkCenterDoc,
  WorkOrderDoc,
} from "./types";
import {
  dtFromISO,
  isoFromDT,
  MS_PER_MIN,
  nextShiftStartAtOrAfter,
  findShiftFor,
  shiftEnd,
  maxMs,
  ceilToMinuteMs,
} from "../utils/date-utils";
import { validateSchedule } from "./constraint-checker";

type ReadyItem = {
  id: string;
  workCenterId: string;
  criticalPathMinutes: number;
  originalStartMs: number;
};

class MinHeap<T> {
  private a: T[] = [];
  constructor(private less: (x: T, y: T) => boolean) {}

  isEmpty(): boolean {
    return this.a.length === 0;
  }

  push(x: T): void {
    this.a.push(x);
    this.siftUp(this.a.length - 1);
  }

  pop(): T | undefined {
    const n = this.a.length;
    if (n === 0) return undefined;
    const top = this.a[0];
    const last = this.a.pop()!;
    if (n > 1) {
      this.a[0] = last;
      this.siftDown(0);
    }
    return top;
  }

  private siftUp(i: number): void {
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(this.a[i], this.a[p])) break;
      [this.a[i], this.a[p]] = [this.a[p], this.a[i]];
      i = p;
    }
  }

  private siftDown(i: number): void {
    const n = this.a.length;
    while (true) {
      const l = i * 2 + 1;
      const r = l + 1;
      let m = i;

      if (l < n && this.less(this.a[l], this.a[m])) m = l;
      if (r < n && this.less(this.a[r], this.a[m])) m = r;

      if (m === i) break;
      [this.a[i], this.a[m]] = [this.a[m], this.a[i]];
      i = m;
    }
  }
}

interface WCState {
  wc: WorkCenterDoc;
  cursorMs: number;
  blocks: Block[]; // sorted, merged (ONLY fixed blocks: maintenance windows + fixed maintenance work orders)
  blockIdx: number; // pointer that only moves forward during scheduling on this WC
}

type Range = { startMs: number; endMs: number };
type ScheduleContext = { workOrderId: string; workOrderNumber: string };

function assertFiniteMs(label: string, value: number): void {
  if (!Number.isFinite(value)) {
    throw new Error(`Invalid timestamp for ${label}`);
  }
}

function validateInput(workOrders: WorkOrderDoc[], workCenters: WorkCenterDoc[]): void {
  const wcIds = new Set(workCenters.map((w) => w.docId));
  const woIds = new Set(workOrders.map((w) => w.docId));

  for (const wo of workOrders) {
    if (!wcIds.has(wo.data.workCenterId)) {
      throw new Error(
        `Work order ${wo.docId} references unknown workCenterId ${wo.data.workCenterId}`
      );
    }

    if (!Number.isFinite(wo.data.durationMinutes) || wo.data.durationMinutes < 0) {
      throw new Error(
        `Work order ${wo.docId} has invalid durationMinutes ${wo.data.durationMinutes}`
      );
    }

    const startMs = dtFromISO(wo.data.startDate).toMillis();
    const endMs = dtFromISO(wo.data.endDate).toMillis();
    assertFiniteMs(`work order ${wo.docId} startDate=${wo.data.startDate}`, startMs);
    assertFiniteMs(`work order ${wo.docId} endDate=${wo.data.endDate}`, endMs);

    for (const dep of wo.data.dependsOnWorkOrderIds || []) {
      if (!woIds.has(dep)) {
        throw new Error(`Work order ${wo.docId} depends on unknown workOrderId ${dep}`);
      }
    }
  }

  for (const wc of workCenters) {
    for (const s of wc.data.shifts || []) {
      if (!Number.isInteger(s.dayOfWeek) || s.dayOfWeek < 0 || s.dayOfWeek > 6) {
        throw new Error(`Work center ${wc.docId} has invalid shift dayOfWeek ${s.dayOfWeek}`);
      }
      if (!Number.isFinite(s.startHour) || s.startHour < 0 || s.startHour > 23) {
        throw new Error(`Work center ${wc.docId} has invalid shift startHour ${s.startHour}`);
      }
      if (!Number.isFinite(s.endHour) || s.endHour < 0 || s.endHour > 24) {
        throw new Error(`Work center ${wc.docId} has invalid shift endHour ${s.endHour}`);
      }
    }

    for (const mw of wc.data.maintenanceWindows || []) {
      const a = dtFromISO(mw.startDate).toMillis();
      const b = dtFromISO(mw.endDate).toMillis();
      assertFiniteMs(`work center ${wc.docId} maintenanceWindow.startDate=${mw.startDate}`, a);
      assertFiniteMs(`work center ${wc.docId} maintenanceWindow.endDate=${mw.endDate}`, b);
      if (!(a < b)) {
        throw new Error(
          `Work center ${wc.docId} has invalid maintenance window ${mw.startDate} to ${mw.endDate}`
        );
      }
    }
  }
}

function computeCriticalPathMinutes(
  workOrders: WorkOrderDoc[],
  children: Map<string, string[]>,
  indeg: Map<string, number>
): Map<string, number> {
  const indegTmp = new Map(indeg);
  const topo: string[] = [];
  const q: string[] = [];
  let qHead = 0;

  for (const wo of workOrders) {
    if ((indegTmp.get(wo.docId) || 0) === 0) {
      q.push(wo.docId);
    }
  }

  while (qHead < q.length) {
    const id = q[qHead++];
    topo.push(id);

    for (const ch of children.get(id) || []) {
      const next = (indegTmp.get(ch) || 0) - 1;
      indegTmp.set(ch, next);
      if (next === 0) q.push(ch);
    }
  }

  const woById = new Map(workOrders.map((w) => [w.docId, w]));
  const cp = new Map<string, number>();

  for (let i = topo.length - 1; i >= 0; i--) {
    const id = topo[i];
    const wo = woById.get(id);
    if (!wo) continue;

    let bestChild = 0;
    for (const ch of children.get(id) || []) {
      const childCp = cp.get(ch) || 0;
      if (childCp > bestChild) bestChild = childCp;
    }

    cp.set(id, wo.data.durationMinutes + bestChild);
  }

  return cp;
}

function blockSort(a: Block, b: Block): number {
  if (a.startMs !== b.startMs) return a.startMs - b.startMs;
  return a.endMs - b.endMs;
}

function mergeAndSortBlocks(blocks: Block[]): Block[] {
  const sorted = blocks.slice().sort(blockSort);
  const merged: Block[] = [];

  for (const b of sorted) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push({ ...b });
      continue;
    }

    if (b.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, b.endMs);
      if (!last.reason) last.reason = b.reason;
    } else {
      merged.push({ ...b });
    }
  }

  return merged;
}

function overlapsAnyBlock(blocks: Block[], startMs: number, endMs: number): boolean {
  for (const b of blocks) {
    if (b.startMs >= endMs) break;
    if (b.endMs > startMs) return true;
  }
  return false;
}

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

function overlapMinutes(a: Range, b: Range): number {
  const start = Math.max(a.startMs, b.startMs);
  const end = Math.min(a.endMs, b.endMs);
  return end > start ? Math.floor((end - start) / MS_PER_MIN) : 0;
}

function collectShiftSegments(wc: WorkCenterDoc, startMs: number, endMs: number): Range[] {
  if (endMs <= startMs) return [];
  const segments: Range[] = [];
  let cursor = DateTime.fromMillis(startMs, { zone: "utc" });
  const end = DateTime.fromMillis(endMs, { zone: "utc" });
  const shifts = wc.data.shifts || [];

  while (cursor < end) {
    const inShift = findShiftFor(cursor, shifts);
    if (!inShift) {
      const next = nextShiftStartAtOrAfter(cursor, shifts);
      if (next <= cursor) break;
      cursor = next;
      continue;
    }

    const segStartMs = cursor.toMillis();
    const segEndMs = Math.min(shiftEnd(cursor, shifts).toMillis(), endMs);
    if (segEndMs > segStartMs) {
      segments.push({ startMs: segStartMs, endMs: segEndMs });
    }
    cursor = DateTime.fromMillis(segEndMs, { zone: "utc" });
  }

  return segments;
}

function advancePastBlocks(state: WCState, tMs: number): number {
  // Move idx past blocks that are already fully behind time
  while (state.blockIdx < state.blocks.length && state.blocks[state.blockIdx].endMs <= tMs) {
    state.blockIdx++;
  }

  // If time is inside a block, jump to end and continue
  while (state.blockIdx < state.blocks.length) {
    const b = state.blocks[state.blockIdx];
    if (tMs < b.startMs) break;
    if (tMs >= b.startMs && tMs < b.endMs) {
      tMs = b.endMs;
      state.blockIdx++;
      continue;
    }
    break;
  }
  return tMs;
}

function advanceToWorkingTime(state: WCState, tMs: number, ctx?: ScheduleContext): number {
  const shifts = state.wc.data.shifts || [];
  if (shifts.length === 0) {
    const prefix = ctx
      ? `workOrderId=${ctx.workOrderId} workOrderNumber=${ctx.workOrderNumber} `
      : "";
    throw new Error(`${prefix}workCenterId=${state.wc.docId} has no shifts configured`);
  }

  let t = DateTime.fromMillis(tMs, { zone: "utc" });

  // If not inside a shift, jump to next shift start
  if (!findShiftFor(t, shifts)) {
    try {
      t = nextShiftStartAtOrAfter(t, shifts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const prefix = ctx
        ? `workOrderId=${ctx.workOrderId} workOrderNumber=${ctx.workOrderNumber} `
        : "";
      throw new Error(
        `${prefix}workCenterId=${state.wc.docId} cursor=${t.toISO()} ${msg}`
      );
    }
  }

  // Then jump past any blocks
  let ms = t.toMillis();
  ms = advancePastBlocks(state, ms);

  // After jumping past blocks, might land outside shift again
  t = DateTime.fromMillis(ms, { zone: "utc" });
  if (!findShiftFor(t, shifts)) {
    try {
      t = nextShiftStartAtOrAfter(t, shifts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const prefix = ctx
        ? `workOrderId=${ctx.workOrderId} workOrderNumber=${ctx.workOrderNumber} `
        : "";
      throw new Error(
        `${prefix}workCenterId=${state.wc.docId} cursor=${t.toISO()} ${msg}`
      );
    }
    ms = advancePastBlocks(state, t.toMillis());
  }

  return ceilToMinuteMs(ms);
}

function scheduleDuration(
  state: WCState,
  earliestStartMs: number,
  durationMinutes: number,
  ctx?: ScheduleContext
): { startMs: number; endMs: number } {
  const shifts = state.wc.data.shifts || [];

  let startMs = advanceToWorkingTime(state, earliestStartMs, ctx);
  let remaining = durationMinutes;
  let curMs = startMs;

  while (remaining > 0) {
    curMs = advanceToWorkingTime(state, curMs, ctx);

    const cur = DateTime.fromMillis(curMs, { zone: "utc" });
    const s = findShiftFor(cur, shifts);
    if (!s) {
      // Safety, though advanceToWorkingTime should prevent this
      try {
        curMs = nextShiftStartAtOrAfter(cur, shifts).toMillis();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const prefix = ctx
          ? `workOrderId=${ctx.workOrderId} workOrderNumber=${ctx.workOrderNumber} `
          : "";
        throw new Error(
          `${prefix}workCenterId=${state.wc.docId} cursor=${cur.toISO()} ${msg}`
        );
      }
      continue;
    }

    let segmentEndMs = shiftEnd(cur, shifts).toMillis();

    // If there's a future block starting before shift end, cut segment
    if (state.blockIdx < state.blocks.length) {
      const nb = state.blocks[state.blockIdx];
      if (nb.startMs > curMs) {
        segmentEndMs = Math.min(segmentEndMs, nb.startMs);
      } else if (nb.startMs <= curMs && nb.endMs > curMs) {
        // Already inside block, jump out
        curMs = advancePastBlocks(state, curMs);
        continue;
      }
    }

    const availableMinutes = Math.floor((segmentEndMs - curMs) / MS_PER_MIN);
    if (availableMinutes <= 0) {
      // Move to end of shift or block end, whichever is later
      let jumpMs = segmentEndMs;
      if (state.blockIdx < state.blocks.length) {
        jumpMs = Math.max(jumpMs, state.blocks[state.blockIdx].endMs);
      }
      curMs = jumpMs;
      continue;
    }

    const consume = remaining < availableMinutes ? remaining : availableMinutes;
    curMs += consume * MS_PER_MIN;
    remaining -= consume;
  }

  return { startMs, endMs: ceilToMinuteMs(curMs) };
}

export class ReflowService {
  reflow(input: { workOrders: WorkOrderDoc[]; workCenters: WorkCenterDoc[] }): ReflowResult {
    const workOrders = input.workOrders.slice();
    const workCenters = input.workCenters.slice();
    validateInput(workOrders, workCenters);

    const wcById = new Map<string, WorkCenterDoc>(workCenters.map((w) => [w.docId, w]));
    const woById = new Map<string, WorkOrderDoc>(workOrders.map((w) => [w.docId, w]));

    // Build dependency graph for topological scheduling
    const indeg = new Map<string, number>();
    const children = new Map<string, string[]>();
    for (const wo of workOrders) {
      indeg.set(wo.docId, 0);
      children.set(wo.docId, []);
    }

    for (const wo of workOrders) {
      for (const p of wo.data.dependsOnWorkOrderIds || []) {
        if (!woById.has(p)) continue;
        indeg.set(wo.docId, (indeg.get(wo.docId) || 0) + 1);
        children.get(p)!.push(wo.docId);
      }
    }

    // Per work center state: fixed blocks + cursor
    const wcStates = new Map<string, WCState>();
    for (const wc of workCenters) {
      const blocks: Block[] = [];

      // Maintenance windows are fixed blocks
      for (const mw of wc.data.maintenanceWindows || []) {
        blocks.push({
          startMs: dtFromISO(mw.startDate).toMillis(),
          endMs: dtFromISO(mw.endDate).toMillis(),
          reason: mw.reason || "maintenanceWindow",
        });
      }

      wcStates.set(wc.docId, {
        wc,
        cursorMs: 0,
        blocks: mergeAndSortBlocks(blocks),
        blockIdx: 0,
      });
    }

    // Fixed maintenance work orders are also blocks (cannot move)
    for (const wo of workOrders) {
      if (!wo.data.isMaintenance) continue;
      const st = wcStates.get(wo.data.workCenterId);
      if (!st) continue;

      st.blocks.push({
        startMs: dtFromISO(wo.data.startDate).toMillis(),
        endMs: dtFromISO(wo.data.endDate).toMillis(),
        reason: "fixedMaintenanceWorkOrder",
      });
    }

    // Finalize blocks
    for (const st of wcStates.values()) {
      st.blocks = mergeAndSortBlocks(st.blocks);
      st.blockIdx = 0;
      st.cursorMs = 0;
    }

    const criticalPathMinutesById = computeCriticalPathMinutes(workOrders, children, indeg);
    const origStartById = new Map<string, number>();
    for (const wo of workOrders) {
      origStartById.set(wo.docId, dtFromISO(wo.data.startDate).toMillis());
    }

    // Ready queue priority:
    // 1) higher critical-path minutes first (reduce downstream cascade risk)
    // 2) for same work center, preserve earlier original start (reduce churn)
    // 3) earlier original start
    // 4) stable id tie-breaker
    const ready = new MinHeap<ReadyItem>((a, b) => {
      if (a.workCenterId === b.workCenterId && a.originalStartMs !== b.originalStartMs) {
        return a.originalStartMs < b.originalStartMs;
      }
      if (a.criticalPathMinutes !== b.criticalPathMinutes) {
        return a.criticalPathMinutes > b.criticalPathMinutes;
      }
      if (a.originalStartMs !== b.originalStartMs) {
        return a.originalStartMs < b.originalStartMs;
      }
      return a.id < b.id;
    });
    for (const wo of workOrders) {
      if ((indeg.get(wo.docId) || 0) === 0) {
        ready.push({
          id: wo.docId,
          workCenterId: wo.data.workCenterId,
          criticalPathMinutes: criticalPathMinutesById.get(wo.docId) || wo.data.durationMinutes,
          originalStartMs: origStartById.get(wo.docId) || 0,
        });
      }
    }

    const scheduledEndMs = new Map<string, number>();
    let updated: WorkOrderDoc[] = [];
    const changes: ReflowChange[] = [];

    let processed = 0;

    while (!ready.isEmpty()) {
      const item = ready.pop();
      if (!item) break;

      const wo = woById.get(item.id);
      if (!wo) continue;

      processed++;

      const wcId = wo.data.workCenterId;
      const wcState = wcStates.get(wcId);
      const wc = wcById.get(wcId);
      if (!wcState || !wc) throw new Error(`Missing work center ${wcId} for ${wo.docId}`);

      const origStartMs = dtFromISO(wo.data.startDate).toMillis();
      const origEndMs = dtFromISO(wo.data.endDate).toMillis();
      const wcCursorBeforeMs = wcState.cursorMs;

      // Dependencies end time
      let depsEndMs = 0;
      for (const p of wo.data.dependsOnWorkOrderIds || []) {
        const pe = scheduledEndMs.get(p);
        if (pe && pe > depsEndMs) depsEndMs = pe;
      }

      // Earliest must respect: original start, deps end, wc cursor
      const earliestMs = maxMs(origStartMs, maxMs(depsEndMs, wcState.cursorMs));

      let newStartMs = origStartMs;
      let newEndMs = origEndMs;

      if (wo.data.isMaintenance) {
        // Fixed as-is, but cursor must not run into it
        newStartMs = origStartMs;
        newEndMs = origEndMs;
        wcState.cursorMs = Math.max(wcState.cursorMs, newEndMs);
      } else {
        const placed = scheduleDuration(wcState, earliestMs, wo.data.durationMinutes, {
          workOrderId: wo.docId,
          workOrderNumber: wo.data.workOrderNumber,
        });
        newStartMs = placed.startMs;
        newEndMs = placed.endMs;

        // IMPORTANT: do NOT insert scheduled work into blocks.
        // No overlap is enforced by wcState.cursorMs which only moves forward.
        wcState.cursorMs = Math.max(wcState.cursorMs, newEndMs);
      }

      scheduledEndMs.set(wo.docId, newEndMs);

      const newWO: WorkOrderDoc = {
        ...wo,
        data: {
          ...wo.data,
          startDate: isoFromDT(DateTime.fromMillis(newStartMs, { zone: "utc" })),
          endDate: isoFromDT(DateTime.fromMillis(newEndMs, { zone: "utc" })),
        },
      };

      updated.push(newWO);

      if (newStartMs !== origStartMs || newEndMs !== origEndMs) {
        let reason = "Schedule adjusted by reflow constraints";

        if (!wo.data.isMaintenance) {
          const reasonParts: string[] = [];
          const depsConstraintMs = depsEndMs;
          const wcConstraintMs = wcCursorBeforeMs;
          const baseEarliestMs = Math.max(origStartMs, depsConstraintMs);
          const cursorEarliestMs = Math.max(baseEarliestMs, wcConstraintMs);

          if (depsConstraintMs > origStartMs) {
            reasonParts.push("Dependency completion pushed earliest start");
          }

          if (wcConstraintMs > baseEarliestMs) {
            reasonParts.push("Work center capacity/cursor constraint delayed start");
          }

          if (newStartMs > cursorEarliestMs) {
            reasonParts.push("Earliest feasible time was outside shifts or inside fixed blocked windows");
          }

          const elapsedMinutes = Math.round((newEndMs - newStartMs) / MS_PER_MIN);
          if (elapsedMinutes > wo.data.durationMinutes) {
            reasonParts.push("Paused/resumed due to shifts or fixed blocked windows");
          }

          if (overlapsAnyBlock(wcState.blocks, newStartMs, newEndMs)) {
            reasonParts.push("Spans around maintenance/fixed maintenance blocks");
          }

          if (reasonParts.length > 0) {
            reason = reasonParts.join("; ");
          }
        } else {
          reason = "Fixed maintenance work order kept at original timing";
        }

        changes.push({
          workOrderId: wo.docId,
          workCenterId: wcId,
          oldStartDate: wo.data.startDate,
          oldEndDate: wo.data.endDate,
          newStartDate: newWO.data.startDate,
          newEndDate: newWO.data.endDate,
          deltaMinutesStart: Math.round((newStartMs - origStartMs) / MS_PER_MIN),
          deltaMinutesEnd: Math.round((newEndMs - origEndMs) / MS_PER_MIN),
          reason,
        });
      }

      // Release children
      for (const ch of children.get(wo.docId) || []) {
        indeg.set(ch, (indeg.get(ch) || 0) - 1);
        if ((indeg.get(ch) || 0) === 0) {
          const cwo = woById.get(ch)!;
          ready.push({
            id: ch,
            workCenterId: cwo.data.workCenterId,
            criticalPathMinutes: criticalPathMinutesById.get(ch) || cwo.data.durationMinutes,
            originalStartMs: origStartById.get(ch) || dtFromISO(cwo.data.startDate).toMillis(),
          });
        }
      }
    }

    if (processed !== workOrders.length) {
      throw new Error(
        `Not all work orders were scheduled. Processed ${processed}/${workOrders.length}. Likely a circular dependency.`
      );
    }

    // Post-pass optimization: minimize moved work orders by restoring originals when still globally valid.
    // This is an exact feasibility check against all constraints for each candidate restoration.
    const updatedById = new Map(updated.map((wo) => [wo.docId, wo]));
    const movedCandidates = changes
      .map((c) => c.workOrderId)
      .filter((id) => !woById.get(id)?.data.isMaintenance);

    for (const workOrderId of movedCandidates) {
      const original = woById.get(workOrderId);
      const current = updatedById.get(workOrderId);
      if (!original || !current) continue;
      if (
        current.data.startDate === original.data.startDate &&
        current.data.endDate === original.data.endDate
      ) {
        continue;
      }

      const restored: WorkOrderDoc = {
        ...current,
        data: {
          ...current.data,
          startDate: original.data.startDate,
          endDate: original.data.endDate,
        },
      };

      updatedById.set(workOrderId, restored);
      const tentative = Array.from(updatedById.values());
      const issues = validateSchedule(tentative, workCenters, {
        strictMaintenanceOverlap: true,
        enforceMaintenanceShifts: false,
      });

      if (issues.length === 0) {
        const idx = changes.findIndex((c) => c.workOrderId === workOrderId);
        if (idx >= 0) changes.splice(idx, 1);
      } else {
        updatedById.set(workOrderId, current);
      }
    }

    updated = Array.from(updatedById.values());
    updated.sort((a, b) => a.data.workOrderNumber.localeCompare(b.data.workOrderNumber));

    const movedWorkOrders = changes.length;
    const totalWorkOrders = updated.length;
    const unchangedWorkOrders = totalWorkOrders - movedWorkOrders;
    const totalDelayIntroducedMinutes = changes.reduce(
      (acc, c) => acc + (c.deltaMinutesEnd > 0 ? c.deltaMinutesEnd : 0),
      0
    );
    const totalEndDeltaMinutes = changes.reduce((acc, c) => acc + c.deltaMinutesEnd, 0);
    const maxEndDeltaMinutes = changes.reduce(
      (acc, c) => (c.deltaMinutesEnd > acc ? c.deltaMinutesEnd : acc),
      0
    );

    const workCenterAnalysis = workCenters.map((wc) => {
      const wcOrders = updated.filter((wo) => wo.data.workCenterId === wc.docId);
      const wcWorkingMinutes = wcOrders.reduce((acc, wo) => acc + wo.data.durationMinutes, 0);
      const wcMovedWorkOrders = changes.filter((c) => c.workCenterId === wc.docId).length;

      if (wcOrders.length === 0) {
        return {
          workCenterId: wc.docId,
          totalWorkingMinutes: 0,
          totalAvailableShiftMinutes: 0,
          utilizationPercent: 0,
          totalIdleMinutes: 0,
          movedWorkOrders: wcMovedWorkOrders,
        };
      }

      const wcStartMs = wcOrders.reduce((m, wo) => {
        const st = dtFromISO(wo.data.startDate).toMillis();
        return st < m ? st : m;
      }, Number.POSITIVE_INFINITY);
      const wcEndMs = wcOrders.reduce((m, wo) => {
        const en = dtFromISO(wo.data.endDate).toMillis();
        return en > m ? en : m;
      }, 0);

      let wcAvailableShiftMinutes = 0;
      if (wcStartMs < wcEndMs) {
        const shiftSegments = collectShiftSegments(wc, wcStartMs, wcEndMs);
        const shiftMinutes = shiftSegments.reduce(
          (acc, s) => acc + Math.floor((s.endMs - s.startMs) / MS_PER_MIN),
          0
        );

        const maintenanceWindows = mergeRanges(
          (wc.data.maintenanceWindows || []).map((mw) => ({
            startMs: dtFromISO(mw.startDate).toMillis(),
            endMs: dtFromISO(mw.endDate).toMillis(),
          }))
        );

        let blockedShiftMinutes = 0;
        for (const seg of shiftSegments) {
          for (const mw of maintenanceWindows) {
            if (mw.startMs >= seg.endMs) break;
            blockedShiftMinutes += overlapMinutes(seg, mw);
          }
        }

        wcAvailableShiftMinutes = Math.max(0, shiftMinutes - blockedShiftMinutes);
      }

      const wcIdleMinutes = Math.max(0, wcAvailableShiftMinutes - wcWorkingMinutes);
      const wcUtilizationPercent =
        wcAvailableShiftMinutes > 0
          ? Number(((wcWorkingMinutes / wcAvailableShiftMinutes) * 100).toFixed(2))
          : 0;

      return {
        workCenterId: wc.docId,
        totalWorkingMinutes: wcWorkingMinutes,
        totalAvailableShiftMinutes: wcAvailableShiftMinutes,
        utilizationPercent: wcUtilizationPercent,
        totalIdleMinutes: wcIdleMinutes,
        movedWorkOrders: wcMovedWorkOrders,
      };
    });

    const totalWorkingMinutes = workCenterAnalysis.reduce(
      (acc, wc) => acc + wc.totalWorkingMinutes,
      0
    );
    const totalAvailableShiftMinutes = workCenterAnalysis.reduce(
      (acc, wc) => acc + wc.totalAvailableShiftMinutes,
      0
    );
    const totalIdleMinutes = workCenterAnalysis.reduce((acc, wc) => acc + wc.totalIdleMinutes, 0);
    const utilizationPercent =
      totalAvailableShiftMinutes > 0
        ? Number(((totalWorkingMinutes / totalAvailableShiftMinutes) * 100).toFixed(2))
        : 0;

    return {
      updatedWorkOrders: updated,
      changes,
      explanation:
        "Topological (dependency-aware) scheduling with critical-path-aware ready-queue prioritization. Each work center schedules sequentially forward using a cursor, respecting shift boundaries and fixed maintenance blocks. Maintenance work orders remain fixed. A post-pass restores original timestamps when globally feasible to minimize moved work orders.",
      metrics: {
        movedWorkOrders,
        unchangedWorkOrders,
        totalWorkOrders,
        totalDelayIntroducedMinutes,
        totalEndDeltaMinutes,
        maxEndDeltaMinutes,
        totalWorkingMinutes,
        totalAvailableShiftMinutes,
        utilizationPercent,
        totalIdleMinutes,
        workCenterAnalysis,
      },
    };
  }
}
