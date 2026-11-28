import type { PropertyNode, Unit } from "@arbio/contracts";
import type {
  RawBuilding,
  RawCity,
  RawProperty,
  RawUnit,
} from "./schemas.js";
import {
  LAYER,
  PROVENANCE_LAYER,
  type Layer,
  type ProvenanceLayer,
} from "./types.js";

const LAYER_RANK: Record<Layer, number> = {
  city: 0,
  property: 1,
  building: 2,
  unit: 3,
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Derives `parentPmsId` from a dotted PMS path (e.g. `"7001.7102.7203"` -> `"7001.7102"`, `"7001"` -> `null`).
 */
export function deriveParentPmsId(pmsId: string): string | null {
  const lastDot = pmsId.lastIndexOf(".");
  return lastDot === -1 ? null : pmsId.slice(0, lastDot);
}

interface RawCheckInStepInput {
  resourceId: string;
  order: number;
  name: string;
  description: string | null;
  accessPoint: string;
  accessMethods: Array<{
    resourceId: string;
    type: string;
    instructions: string;
  }>;
  lock: {
    smartLockResourceId: string | null;
    defaultCode: string | null;
  } | null;
}

interface AnnotatedCheckInStep {
  resourceId: string;
  sourceLayer: Layer;
  order: number;
  name: string;
  accessPoint: string | null;
  instructions: string | null;
  smartLockRef: string | null;
}

interface RawWifiCandidate {
  ssid: string;
  password: string;
  routerLocation: string | null;
}

function isWifiCandidate(value: unknown): value is RawWifiCandidate {
  if (typeof value !== "object" || value === null) return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj["ssid"] === "string" &&
    typeof obj["password"] === "string" &&
    (typeof obj["routerLocation"] === "string" || obj["routerLocation"] === null)
  );
}

function joinStepInstructions(step: RawCheckInStepInput): string | null {
  const parts: string[] = [];
  if (step.description && step.description.trim().length > 0) {
    parts.push(step.description.trim());
  }
  for (const method of step.accessMethods) {
    const trimmed = method.instructions.trim();
    if (trimmed.length > 0) {
      parts.push(trimmed);
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

function extractSteps(
  steps: readonly RawCheckInStepInput[],
  sourceLayer: Layer,
  counter: { stepDefaultCodesRedacted: number },
): AnnotatedCheckInStep[] {
  return steps.map((step) => {
    if (step.lock?.defaultCode && step.lock.defaultCode.length > 0) {
      counter.stepDefaultCodesRedacted += 1;
    }
    return {
      resourceId: step.resourceId,
      sourceLayer,
      order: step.order,
      name: step.name,
      accessPoint: step.accessPoint.length > 0 ? step.accessPoint : null,
      instructions: joinStepInstructions(step),
      smartLockRef: step.lock?.smartLockResourceId ?? null,
    };
  });
}

export interface ResolvedUnitAuditMeta {
  unitExternalRef: string;
  cityExternalRef: string | null;
  propertyExternalRef: string | null;
  buildingExternalRef: string | null;
  street: string | null;
  parkingProvenance: ProvenanceLayer;
  hasParking: boolean;
  inheritedFeeNames: string[];
  checkInStepLayers: Layer[];
}

export interface InheritanceResult {
  properties: PropertyNode[];
  units: Unit[];
  cityByPmsId: ReadonlyMap<string, RawCity>;
  propertyByPmsId: ReadonlyMap<string, RawProperty>;
  buildingByPmsId: ReadonlyMap<string, RawBuilding>;
  cityById: ReadonlyMap<string, RawCity>;
  propertyById: ReadonlyMap<string, RawProperty>;
  buildingById: ReadonlyMap<string, RawBuilding>;
  unitMetaById: ReadonlyMap<string, ResolvedUnitAuditMeta>;
  stepDefaultCodesRedacted: number;
}

/**
 * Resolves the `city -> property -> building -> unit` hierarchy into the
 * `@arbio/contracts` `PropertyNode[]` and `Unit[]` shapes, deriving `parentPmsId`
 * from dotted `pmsId`, inheriting building city/country/address and unit check-in
 * steps/Wi-Fi, and stripping step `defaultCode` values.
 */
export function buildInheritance(
  rawProperties: ReadonlyArray<RawCity | RawProperty | RawBuilding>,
  rawUnits: readonly RawUnit[],
): InheritanceResult {
  const rawCities: RawCity[] = [];
  const rawProps: RawProperty[] = [];
  const rawBuildings: RawBuilding[] = [];

  for (const node of rawProperties) {
    if (node.layer === LAYER.CITY) {
      rawCities.push(node);
    } else if (node.layer === LAYER.PROPERTY) {
      rawProps.push(node);
    } else {
      rawBuildings.push(node);
    }
  }

  const cityByPmsId = new Map<string, RawCity>(
    rawCities.map((c) => [c.pmsId, c]),
  );
  const propertyByPmsId = new Map<string, RawProperty>(
    rawProps.map((p) => [p.pmsId, p]),
  );
  const buildingByPmsId = new Map<string, RawBuilding>(
    rawBuildings.map((b) => [b.pmsId, b]),
  );

  const cityById = new Map<string, RawCity>(
    rawCities.map((c) => [c.resourceId, c]),
  );
  const propertyById = new Map<string, RawProperty>(
    rawProps.map((p) => [p.resourceId, p]),
  );
  const buildingById = new Map<string, RawBuilding>(
    rawBuildings.map((b) => [b.resourceId, b]),
  );

  const counter = { stepDefaultCodesRedacted: 0 };

  const propStepsByPmsId = new Map<string, AnnotatedCheckInStep[]>();
  const bldStepsByPmsId = new Map<string, AnnotatedCheckInStep[]>();

  const propertyNodes: PropertyNode[] = [];

  for (const city of rawCities) {
    propertyNodes.push({
      externalRef: city.resourceId,
      layer: LAYER.CITY,
      pmsId: city.pmsId,
      parentPmsId: deriveParentPmsId(city.pmsId),
      name: city.city,
      city: city.city,
      country: city.country,
      fullAddress: null,
      operationalNotes: city.operationalInfo.notes,
    });
  }

  for (const prop of rawProps) {
    propStepsByPmsId.set(
      prop.pmsId,
      extractSteps(prop.accessInfo.checkInSteps, LAYER.PROPERTY, counter),
    );
    propertyNodes.push({
      externalRef: prop.resourceId,
      layer: LAYER.PROPERTY,
      pmsId: prop.pmsId,
      parentPmsId: deriveParentPmsId(prop.pmsId) ?? prop.parent,
      name: prop.profile.name,
      city: prop.profile.address.city,
      country: prop.profile.address.country,
      fullAddress: prop.profile.address.fullAddress,
      operationalNotes: prop.operationalInfo.notes,
    });
  }

  for (const bld of rawBuildings) {
    bldStepsByPmsId.set(
      bld.pmsId,
      extractSteps(bld.accessInfo.checkInSteps, LAYER.BUILDING, counter),
    );
    const parentPmsId = deriveParentPmsId(bld.pmsId) ?? bld.parent;
    const parentProp = propertyByPmsId.get(parentPmsId);
    const parentCity = parentProp
      ? cityByPmsId.get(parentProp.parent)
      : undefined;

    propertyNodes.push({
      externalRef: bld.resourceId,
      layer: LAYER.BUILDING,
      pmsId: bld.pmsId,
      parentPmsId,
      name: parentProp
        ? `${parentProp.profile.name} (${bld.idReference})`
        : bld.idReference,
      city:
        bld.profile.address?.city ??
        parentProp?.profile.address.city ??
        parentCity?.city ??
        null,
      country:
        bld.profile.address?.country ??
        parentProp?.profile.address.country ??
        parentCity?.country ??
        null,
      fullAddress:
        bld.profile.address?.fullAddress ??
        parentProp?.profile.address.fullAddress ??
        null,
      operationalNotes: bld.operationalInfo.notes,
    });
  }

  propertyNodes.sort(
    (a, b) =>
      LAYER_RANK[a.layer] - LAYER_RANK[b.layer] ||
      compareStrings(a.externalRef, b.externalRef),
  );

  const unitMetaById = new Map<string, ResolvedUnitAuditMeta>();
  const units: Unit[] = [];

  for (const unit of rawUnits) {
    const parentPmsId = deriveParentPmsId(unit.pmsId) ?? unit.parent;
    const building = buildingByPmsId.get(parentPmsId);
    const property = building
      ? propertyByPmsId.get(building.parent)
      : propertyByPmsId.get(parentPmsId);
    const city = property ? cityByPmsId.get(property.parent) : undefined;

    const unitSteps = extractSteps(
      unit.accessInfo.checkInSteps,
      LAYER.UNIT,
      counter,
    );
    const combinedSteps = [
      ...(property ? (propStepsByPmsId.get(property.pmsId) ?? []) : []),
      ...(building ? (bldStepsByPmsId.get(building.pmsId) ?? []) : []),
      ...unitSteps,
    ].sort(
      (a, b) =>
        a.order - b.order ||
        LAYER_RANK[a.sourceLayer] - LAYER_RANK[b.sourceLayer] ||
        compareStrings(a.resourceId, b.resourceId),
    );

    // Wi-Fi: unit wins over building; kept strictly inside Unit.wifi (internal field).
    let wifi: Unit["wifi"] = null;
    if (unit.profile.wifiDetails) {
      wifi = {
        ssid: unit.profile.wifiDetails.ssid,
        password: unit.profile.wifiDetails.password,
        routerLocation: unit.profile.wifiDetails.routerLocation,
      };
    } else if (building && isWifiCandidate(building.profile.wifiDetails)) {
      wifi = {
        ssid: building.profile.wifiDetails.ssid,
        password: building.profile.wifiDetails.password,
        routerLocation: building.profile.wifiDetails.routerLocation,
      };
    }

    // Track parking provenance and merged fees for quality auditing
    let parkingProvenance: ProvenanceLayer = PROVENANCE_LAYER.NONE;
    let hasParking = false;
    if (unit.accessInfo.parking !== undefined) {
      parkingProvenance = PROVENANCE_LAYER.UNIT;
      hasParking = unit.accessInfo.parking !== null;
    } else if (building && building.accessInfo.parking !== undefined) {
      parkingProvenance = PROVENANCE_LAYER.BUILDING;
      hasParking = building.accessInfo.parking !== null;
    } else if (property && property.accessInfo.parking !== undefined) {
      parkingProvenance = PROVENANCE_LAYER.PROPERTY;
      hasParking = property.accessInfo.parking !== null;
    }

    const mergedFeeNames = new Set<string>();
    for (const fee of property?.profile.fees ?? []) mergedFeeNames.add(fee.name);
    for (const fee of unit.profile.fees ?? []) mergedFeeNames.add(fee.name);

    unitMetaById.set(unit.resourceId, {
      unitExternalRef: unit.resourceId,
      cityExternalRef: city?.resourceId ?? null,
      propertyExternalRef: property?.resourceId ?? null,
      buildingExternalRef: building?.resourceId ?? null,
      street:
        building?.profile.address?.street ??
        property?.profile.address.street ??
        null,
      parkingProvenance,
      hasParking,
      inheritedFeeNames: [...mergedFeeNames].sort(compareStrings),
      checkInStepLayers: combinedSteps.map((s) => s.sourceLayer),
    });

    units.push({
      externalRef: unit.resourceId,
      pmsId: unit.pmsId,
      parentPmsId,
      listingRef: unit.idReference,
      sku: unit.sku,
      name: unit.profile.name,
      unitType: unit.profile.unitType,
      floor: unit.profile.floor,
      locationInBuilding: unit.profile.locationInBuilding,
      maxOccupancy: unit.maxOccupancy,
      maxPetsAllowed: unit.maxPetsAllowed,
      technical: {
        heating: unit.profile.technical.heating,
        boiler: unit.profile.technical.boiler,
        water: unit.profile.technical.water,
        electrical: unit.profile.technical.electrical,
      },
      wifi,
      operationalNotes: unit.operationalInfo.notes,
      checkInSteps: combinedSteps.map((step) => ({
        order: step.order,
        name: step.name,
        accessPoint: step.accessPoint,
        instructions: step.instructions,
        smartLockRef: step.smartLockRef,
      })),
    });
  }

  units.sort((a, b) => compareStrings(a.externalRef, b.externalRef));

  return {
    properties: propertyNodes,
    units,
    cityByPmsId,
    propertyByPmsId,
    buildingByPmsId,
    cityById,
    propertyById,
    buildingById,
    unitMetaById,
    stepDefaultCodesRedacted: counter.stepDefaultCodesRedacted,
  };
}
