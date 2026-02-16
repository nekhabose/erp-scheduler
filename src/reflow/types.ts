// src/reflow/types.ts

export type DocType = "workOrder" | "workCenter" | "manufacturingOrder";

export type Shift = {
  dayOfWeek: number; // 0-6, Sunday = 0
  startHour: number; // 0-23
  endHour: number; // 0-24
};

export type MaintenanceWindow = {
  startDate: string; // ISO UTC
  endDate: string; // ISO UTC
  reason?: string;
};

export type WorkOrderData = {
  workOrderNumber: string;
  manufacturingOrderId: string;
  workCenterId: string;

  startDate: string; // ISO UTC
  endDate: string; // ISO UTC
  durationMinutes: number;

  isMaintenance: boolean;
  dependsOnWorkOrderIds: string[];
};

export type WorkCenterData = {
  name: string;
  shifts: Shift[];
  maintenanceWindows: MaintenanceWindow[];
};

export type ManufacturingOrderData = {
  manufacturingOrderNumber: string;
  itemId: string;
  quantity: number;
  dueDate: string; // ISO UTC
};

export type WorkOrderDoc = {
  docId: string;
  docType: "workOrder";
  data: WorkOrderData;
};

export type WorkCenterDoc = {
  docId: string;
  docType: "workCenter";
  data: WorkCenterData;
};

export type ManufacturingOrderDoc = {
  docId: string;
  docType: "manufacturingOrder";
  data: ManufacturingOrderData;
};

export type AnyDoc = WorkOrderDoc | WorkCenterDoc | ManufacturingOrderDoc;

export type Block = {
  startMs: number;
  endMs: number;
  reason?: string;
};

export type ReflowChange = {
  workOrderId: string;
  workCenterId: string;
  oldStartDate: string;
  oldEndDate: string;
  newStartDate: string;
  newEndDate: string;
  deltaMinutesStart: number;
  deltaMinutesEnd: number;
  reason: string;
};

export type ReflowResult = {
  updatedWorkOrders: WorkOrderDoc[];
  changes: ReflowChange[];
  explanation: string;
  metrics: {
    movedWorkOrders: number;
    unchangedWorkOrders: number;
    totalWorkOrders: number;
    totalDelayIntroducedMinutes: number;
    totalEndDeltaMinutes: number;
    maxEndDeltaMinutes: number;
    totalWorkingMinutes: number;
    totalAvailableShiftMinutes: number;
    utilizationPercent: number;
    totalIdleMinutes: number;
    workCenterAnalysis: Array<{
      workCenterId: string;
      totalWorkingMinutes: number;
      totalAvailableShiftMinutes: number;
      utilizationPercent: number;
      totalIdleMinutes: number;
      movedWorkOrders: number;
    }>;
  };
};
