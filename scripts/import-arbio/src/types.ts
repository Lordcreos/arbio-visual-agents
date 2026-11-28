/**
 * Importer-specific constants and quality-report types.
 * Domain fixture contracts (`ArbioFixtures`, `PropertyNode`, `Unit`, `ImportedReservation`,
 * `StaffMember`, `ServiceJob`, `Money`, etc.) are imported directly from `@arbio/contracts`.
 */

export type {
  ArbioFixtures,
  ImportedReservation,
  Money,
  PropertyNode,
  ReservationGuest,
  ServiceJob,
  StaffMember,
  Unit,
} from "@arbio/contracts";

export const LAYER = {
  CITY: "city",
  PROPERTY: "property",
  BUILDING: "building",
  UNIT: "unit",
} as const;
export type Layer = (typeof LAYER)[keyof typeof LAYER];

export const PROVENANCE_LAYER = {
  CITY: "city",
  PROPERTY: "property",
  BUILDING: "building",
  UNIT: "unit",
  NONE: "none",
} as const;
export type ProvenanceLayer =
  (typeof PROVENANCE_LAYER)[keyof typeof PROVENANCE_LAYER];

export const EQUIPMENT_STATUS = {
  OPERATIONAL: "operational",
  OUT_OF_ORDER: "out_of_order",
  MAINTENANCE: "maintenance",
  NOT_AVAILABLE: "not_available",
  TO_BE_REPLACED: "to_be_replaced",
} as const;
export type EquipmentStatus =
  (typeof EQUIPMENT_STATUS)[keyof typeof EQUIPMENT_STATUS];

export const QUALITY_SEVERITY = {
  ERROR: "error",
  WARNING: "warning",
  INFO: "info",
} as const;
export type QualitySeverity =
  (typeof QUALITY_SEVERITY)[keyof typeof QUALITY_SEVERITY];

export const REDACTED_CODE_PLACEHOLDER = "[REDACTED_CODE]" as const;

export interface RedactionSummary {
  placeholder: typeof REDACTED_CODE_PLACEHOLDER;
  /** Distinct code values removed from the output (values themselves are not listed). */
  distinctCodes: number;
  /** Total prose replacements performed across emitted fixture strings. */
  replacements: number;
  /** Smart lock access_codes omitted from fixtures.json (never exported). */
  accessCodesOmitted: number;
  /** Step defaultCode fields omitted from checkInSteps. */
  stepDefaultCodesRedacted: number;
}

export interface DanglingReferenceFinding {
  sourceFile: string;
  sourceId: string;
  field: string;
  targetValue: string;
  expectedTarget: string;
  severity: QualitySeverity;
  note: string;
}

export interface ConflictFinding {
  id: string;
  category: string;
  severity: QualitySeverity;
  entityIds: string[];
  summary: string;
  sources: string[];
}

export interface KnowledgeAuditFinding {
  resourceId: string;
  title: string;
  reasons: string[];
  severity: QualitySeverity;
}

export interface EntityCounts {
  cities: number;
  properties: number;
  buildings: number;
  units: number;
  reservations: number;
  guests: number;
  people: number;
  conversations: number;
  messages: number;
  emails: number;
  jobs: number;
  smartLockDevices: number;
  smartLockAccessCodesInSource: number;
  knowledgeEntries: number;
  situations: number;
  situationEvents: number;
}

export interface QualityReport {
  /** Fixed string so re-runs are byte-identical (no wall-clock timestamps). */
  generator: string;
  snapshotAt: string;
  sourceCommit: string;
  counts: EntityCounts;
  danglingReferences: DanglingReferenceFinding[];
  duplicatedFactsWithConflicts: ConflictFinding[];
  knowledgeAudit: KnowledgeAuditFinding[];
  redaction: RedactionSummary;
}
