import { z } from "zod";

const transferId = z.string().trim().min(1).max(100);
export const stockTransferBatchLimit = 100;
export const stockTransferBatchSchema = z
  .strictObject({
    sourceClinicId: transferId,
    destinationClinicId: transferId,
    reason: z.string().trim().min(1).max(400),
    lines: z
      .array(
        z.strictObject({
          skuId: transferId,
          batchId: transferId,
          units: z.number().int().min(1).max(100_000),
        }),
      )
      .min(1)
      .max(stockTransferBatchLimit),
  })
  .refine(
    ({ sourceClinicId, destinationClinicId, lines }) =>
      sourceClinicId !== destinationClinicId &&
      new Set(lines.map(({ batchId }) => batchId)).size === lines.length,
  );

export type HqOrganization = {
  id: string;
  name: string;
  slug: string;
  adminEmail: string;
  brandingColor: string;
};

export type HqClinic = {
  id: string;
  name: string;
  status: "active" | "paused";
  code: string | null;
  address: string | null;
  tier: string | null;
  bedCapacity: number | null;
  managerName: string | null;
  managerEmail: string | null;
  patientCount: number;
  activeAdmissions: number;
  grossPaise: number;
  saleCount: number;
};

export type HqFleet = {
  organization: HqOrganization | null;
  clinics: HqClinic[];
  day: string;
};
export type HqStock = {
  items: {
    id: string;
    brand: string;
    salt: string;
    strengthMg: number;
    form: string;
  }[];
  batches: {
    id: string;
    skuId: string;
    clinicId: string;
    batchNo: string;
    expiry: string;
    quantity: number;
    available: number;
    costPaise: number;
    pricePaise: number;
  }[];
  day: string;
};

export type HqPeriod = "today" | "week" | "month" | "all";
export type HqGroup = "clinic_id" | "payment_mode" | "sale_type";
export type HqSale = {
  id: string;
  clinicId: string;
  recordedAt: string;
  businessDay: string;
  grossPaise: number;
  netPaise: number;
  cogsPaise: number;
  taxPaise: number;
  payments: { method: string; amountPaise: number }[];
};
export type HqFinance = {
  from: string | null;
  through: string;
  lockDate: string | null;
  journalCount: number;
  debitPaise: number;
  creditPaise: number;
  grossPaise: number;
  revenuePaise: number;
  cogsPaise: number;
  operatingExpensesPaise: number;
  operatingProfitPaise: number;
  saleCount: number;
  unreconciledSales: number;
  branches: {
    clinicId: string;
    grossPaise: number;
    revenuePaise: number;
    cogsPaise: number;
    operatingExpensesPaise: number;
    profitPaise: number;
    saleCount: number;
  }[];
  centralExpensesPaise: number;
  segments: { name: string; paise: number }[];
  selectedGrossPaise: number;
  selectedSaleCount: number;
  paymentSummary: { method: string; amountPaise: number; saleCount: number }[];
  daily: { date: string; grossPaise: number; saleCount: number }[];
  sales: HqSale[];
  salesTruncated: boolean;
};

export type HqTransfer = {
  id: string;
  sourceClinicId: string;
  destinationClinicId: string;
  skuId: string;
  sourceBatchId: string;
  destinationBatchId: string;
  batchNo: string;
  expiry: string;
  unitCostPaise: number;
  unitPricePaise: number;
  units: number;
  reason: string;
  createdAt: string;
  actorId: string;
};
