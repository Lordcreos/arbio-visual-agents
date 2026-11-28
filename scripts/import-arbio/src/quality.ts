import { createHash } from "node:crypto";
import { deriveParentPmsId, type InheritanceResult } from "./inheritance.js";
import type { RawSource } from "./load.js";
import { codesInText } from "./redact.js";
import {
  EQUIPMENT_STATUS,
  PROVENANCE_LAYER,
  QUALITY_SEVERITY,
  type ConflictFinding,
  type DanglingReferenceFinding,
  type EntityCounts,
  type KnowledgeAuditFinding,
  type QualityReport,
  type QualitySeverity,
  type RedactionSummary,
} from "./types.js";

export const QUALITY_GENERATOR = "arbio-importer@0.1.0";

const AUTOMATION_SENT_BY = "Arbio (automatic message)";
const INACTIVE_LIFECYCLES: ReadonlySet<string> = new Set([
  "cancelled",
  "expired",
  "no_show",
]);

const SEVERITY_RANK: Record<QualitySeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function stableGuestId(email: string): string {
  const hash = createHash("sha256")
    .update(email.trim().toLowerCase())
    .digest("hex")
    .slice(0, 12);
  return `gst-${hash}`;
}

function daysBetween(olderIso: string, newerIso: string): number {
  const olderMs = Date.parse(olderIso);
  const newerMs = Date.parse(newerIso);
  if (Number.isNaN(olderMs) || Number.isNaN(newerMs)) return 0;
  return Math.floor((newerMs - olderMs) / 86_400_000);
}

function parseWordOrDigitCount(text: string, pattern: RegExp): number | null {
  const match = text.match(pattern);
  if (!match || !match[1]) return null;
  const token = match[1].toLowerCase();
  const wordMap: Record<string, number> = {
    one: 1,
    erste: 1,
    ersten: 1,
    two: 2,
    twice: 2,
    zwei: 2,
    zweite: 2,
    zweiten: 2,
    three: 3,
    third: 3,
    drei: 3,
    dritte: 3,
    dritten: 3,
  };
  if (token in wordMap) {
    return wordMap[token] ?? null;
  }
  const num = Number.parseInt(token, 10);
  return Number.isNaN(num) ? null : num;
}

function extractWifiSsidFromMarkdown(markdown: string): string | null {
  const match = markdown.match(
    /(?:WLAN|Wi-?Fi|SSID)\s*:\s*(?:\*\*)?([^\n*]+?)(?:\*\*)?(?:\n|$)/i,
  );
  return match?.[1]?.trim() ?? null;
}

function extractWifiPasswordFromMarkdown(markdown: string): string | null {
  const match = markdown.match(
    /(?:Passwort|Password)\s*:\s*(?:\*\*)?([^\n*]+?)(?:\*\*)?(?:\n|$)/i,
  );
  return match?.[1]?.trim() ?? null;
}

function extractRouterFromMarkdown(markdown: string): string | null {
  const match = markdown.match(/Router\s*:\s*([^,\n]+)/i);
  return match?.[1]?.trim() ?? null;
}

export interface QualityFindings {
  danglingReferences: DanglingReferenceFinding[];
  duplicatedFactsWithConflicts: ConflictFinding[];
  knowledgeAudit: KnowledgeAuditFinding[];
  uniqueGuestCount: number;
}

/**
 * Audits all 11 raw source files and normalized lineage WITHOUT silently fixing anything
 * and WITHOUT leaking any raw lock/door/keybox codes in the resulting report.
 */
export function analyzeQuality(
  raw: RawSource,
  inheritance: InheritanceResult,
): QualityFindings {
  const dangling: DanglingReferenceFinding[] = [];
  const conflicts: ConflictFinding[] = [];
  const knowledgeAudit: KnowledgeAuditFinding[] = [];
  const knowledgeFlagsById = new Map<string, string[]>();

  const addKnowledgeFlag = (kneId: string, flag: string): void => {
    const list = knowledgeFlagsById.get(kneId) ?? [];
    if (!list.includes(flag)) {
      list.push(flag);
      knowledgeFlagsById.set(kneId, list);
    }
  };

  // Lookup tables
  const allPmsIds = new Set<string>([
    ...raw.properties.map((p) => p.pmsId),
    ...raw.units.map((u) => u.pmsId),
  ]);
  const geoResourceIds = new Set<string>([
    ...raw.properties.map((p) => p.resourceId),
    ...raw.units.map((u) => u.resourceId),
  ]);
  const unitById = new Map(raw.units.map((u) => [u.resourceId, u]));
  const unitIdByRef = new Map(raw.units.map((u) => [u.idReference, u.resourceId]));
  const reservationById = new Map(raw.reservations.map((r) => [r.resourceId, r]));
  const deviceById = new Map(
    raw.smartLocks.devices.map((d) => [d.resourceId, d]),
  );
  const personById = new Map(raw.people.map((p) => [p._id, p]));
  const personNames = new Set(raw.people.map((p) => p.name));

  // -------------------------------------------------------------------------
  // 1. Dangling Reference & Hierarchy Checks
  // -------------------------------------------------------------------------
  for (const node of raw.properties) {
    const derivedParent = deriveParentPmsId(node.pmsId);
    if (node.parent !== derivedParent) {
      dangling.push({
        sourceFile: "properties.json",
        sourceId: node.resourceId,
        field: "parent",
        targetValue: String(node.parent),
        expectedTarget: String(derivedParent),
        severity: QUALITY_SEVERITY.WARNING,
        note: `Declared parent "${String(node.parent)}" differs from pmsId prefix "${String(derivedParent)}".`,
      });
    }
    if (node.parent !== null && !allPmsIds.has(node.parent)) {
      dangling.push({
        sourceFile: "properties.json",
        sourceId: node.resourceId,
        field: "parent",
        targetValue: node.parent,
        expectedTarget: "properties.pmsId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Parent pmsId "${node.parent}" not found in properties.json.`,
      });
    }
    if (node.layer !== "city") {
      for (const step of node.accessInfo.checkInSteps) {
        const lockId = step.lock?.smartLockResourceId;
        if (lockId && !deviceById.has(lockId)) {
          dangling.push({
            sourceFile: "properties.json",
            sourceId: `${node.resourceId}/${step.resourceId}`,
            field: "accessInfo.checkInSteps[].lock.smartLockResourceId",
            targetValue: lockId,
            expectedTarget: "smart_locks.devices[].resourceId",
            severity: QUALITY_SEVERITY.ERROR,
            note: `Smart lock device "${lockId}" not found in smart_locks.json.`,
          });
        }
      }
    }
  }

  for (const unit of raw.units) {
    const derivedParent = deriveParentPmsId(unit.pmsId);
    if (unit.parent !== derivedParent) {
      dangling.push({
        sourceFile: "units.json",
        sourceId: unit.resourceId,
        field: "parent",
        targetValue: unit.parent,
        expectedTarget: String(derivedParent),
        severity: QUALITY_SEVERITY.WARNING,
        note: `Unit parent "${unit.parent}" differs from pmsId prefix "${String(derivedParent)}".`,
      });
    }
    if (!allPmsIds.has(unit.parent)) {
      dangling.push({
        sourceFile: "units.json",
        sourceId: unit.resourceId,
        field: "parent",
        targetValue: unit.parent,
        expectedTarget: "properties.pmsId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Unit parent pmsId "${unit.parent}" not found in properties.json.`,
      });
    }
    for (const step of unit.accessInfo.checkInSteps) {
      const lockId = step.lock?.smartLockResourceId;
      if (lockId && !deviceById.has(lockId)) {
        dangling.push({
          sourceFile: "units.json",
          sourceId: `${unit.resourceId}/${step.resourceId}`,
          field: "accessInfo.checkInSteps[].lock.smartLockResourceId",
          targetValue: lockId,
          expectedTarget: "smart_locks.devices[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Smart lock device "${lockId}" not found in smart_locks.json.`,
        });
      }
    }
  }

  for (const rsv of raw.reservations) {
    if (!unitById.has(rsv.unitResourceId)) {
      dangling.push({
        sourceFile: "reservations.json",
        sourceId: rsv.resourceId,
        field: "unitResourceId",
        targetValue: rsv.unitResourceId,
        expectedTarget: "units[].resourceId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Reservation references unknown unit "${rsv.unitResourceId}".`,
      });
    }
  }

  for (const conv of raw.conversations) {
    const rsv = reservationById.get(conv.reservationResourceId);
    if (!rsv) {
      dangling.push({
        sourceFile: "conversations.json",
        sourceId: conv.id,
        field: "reservationResourceId",
        targetValue: conv.reservationResourceId,
        expectedTarget: "reservations[].resourceId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Conversation references unknown reservation "${conv.reservationResourceId}".`,
      });
    } else if (Number(rsv.externalId) !== conv.externalReservationId) {
      dangling.push({
        sourceFile: "conversations.json",
        sourceId: conv.id,
        field: "externalReservationId",
        targetValue: String(conv.externalReservationId),
        expectedTarget: `reservations[${rsv.resourceId}].externalId (${rsv.externalId})`,
        severity: QUALITY_SEVERITY.WARNING,
        note: `Conversation externalReservationId does not match reservation externalId.`,
      });
    }

    const expectedUnitId = unitIdByRef.get(`LST-${conv.listingId}`);
    if (!expectedUnitId || (rsv && rsv.unitResourceId !== expectedUnitId)) {
      dangling.push({
        sourceFile: "conversations.json",
        sourceId: conv.id,
        field: "listingId",
        targetValue: String(conv.listingId),
        expectedTarget: "units[].idReference (LST-<listingId>)",
        severity: QUALITY_SEVERITY.WARNING,
        note: `Conversation listingId "${conv.listingId}" does not match reservation unit.`,
      });
    }

    for (const msg of conv.messages) {
      if (
        msg.sentBy !== null &&
        msg.sentBy !== AUTOMATION_SENT_BY &&
        !personNames.has(msg.sentBy)
      ) {
        dangling.push({
          sourceFile: "conversations.json",
          sourceId: msg.id,
          field: "messages[].sentBy",
          targetValue: msg.sentBy,
          expectedTarget: "people[].name",
          severity: QUALITY_SEVERITY.WARNING,
          note: `Message sender "${msg.sentBy}" is not present in people.json.`,
        });
      }
    }
  }

  for (const job of raw.jobs) {
    if (!unitById.has(job.unitResourceId)) {
      dangling.push({
        sourceFile: "cleaning_and_repairs.json",
        sourceId: String(job.jobId),
        field: "unitResourceId",
        targetValue: job.unitResourceId,
        expectedTarget: "units[].resourceId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Job references unknown unit "${job.unitResourceId}".`,
      });
    }
    const refUnitId = unitIdByRef.get(job.listingExternalId);
    if (refUnitId !== job.unitResourceId) {
      dangling.push({
        sourceFile: "cleaning_and_repairs.json",
        sourceId: String(job.jobId),
        field: "listingExternalId",
        targetValue: job.listingExternalId,
        expectedTarget: "units[].idReference",
        severity: QUALITY_SEVERITY.WARNING,
        note: `Job listingExternalId "${job.listingExternalId}" does not match unitResourceId "${job.unitResourceId}".`,
      });
    }
    if (
      job.reservationResourceId !== null &&
      !reservationById.has(job.reservationResourceId)
    ) {
      dangling.push({
        sourceFile: "cleaning_and_repairs.json",
        sourceId: String(job.jobId),
        field: "reservationResourceId",
        targetValue: job.reservationResourceId,
        expectedTarget: "reservations[].resourceId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Job references unknown reservation "${job.reservationResourceId}".`,
      });
    }
    for (const assignee of job.assignees) {
      if (!personNames.has(assignee)) {
        dangling.push({
          sourceFile: "cleaning_and_repairs.json",
          sourceId: String(job.jobId),
          field: "assignees[]",
          targetValue: assignee,
          expectedTarget: "people[].name",
          severity: QUALITY_SEVERITY.WARNING,
          note: `Job assignee "${assignee}" ("${job.name}") is not registered in people.json.`,
        });
      }
    }
  }

  for (const code of raw.smartLocks.accessCodes) {
    if (!deviceById.has(code.smartLockResourceId)) {
      dangling.push({
        sourceFile: "smart_locks.json",
        sourceId: code.resourceId,
        field: "accessCodes[].smartLockResourceId",
        targetValue: code.smartLockResourceId,
        expectedTarget: "smart_locks.devices[].resourceId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Access code references unknown smart lock device "${code.smartLockResourceId}".`,
      });
    }
    if (!reservationById.has(code.reservationResourceId)) {
      dangling.push({
        sourceFile: "smart_locks.json",
        sourceId: code.resourceId,
        field: "accessCodes[].reservationResourceId",
        targetValue: code.reservationResourceId,
        expectedTarget: "reservations[].resourceId",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Access code references unknown reservation "${code.reservationResourceId}".`,
      });
    }
  }

  for (const person of raw.people) {
    if (person.parent !== null && !personById.has(person.parent)) {
      dangling.push({
        sourceFile: "people.json",
        sourceId: person._id,
        field: "parent",
        targetValue: person.parent,
        expectedTarget: "people[]._id",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Person parent "${person.parent}" not found in people.json.`,
      });
    }
  }

  for (const kne of raw.knowledge) {
    if (!personById.has(kne.latestRevision.createdBy)) {
      dangling.push({
        sourceFile: "knowledge.json",
        sourceId: kne.resourceId,
        field: "latestRevision.createdBy",
        targetValue: kne.latestRevision.createdBy,
        expectedTarget: "people[]._id",
        severity: QUALITY_SEVERITY.ERROR,
        note: `Knowledge author "${kne.latestRevision.createdBy}" not found in people.json.`,
      });
    }
    for (const link of kne.links) {
      if (!geoResourceIds.has(link.resourceId)) {
        dangling.push({
          sourceFile: "knowledge.json",
          sourceId: kne.resourceId,
          field: "links[].resourceId",
          targetValue: link.resourceId,
          expectedTarget: "properties[].resourceId | units[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Knowledge link target "${link.resourceId}" (${link.resourceType}) not found.`,
        });
      }
    }
  }

  for (const sit of raw.situations) {
    for (const uid of sit.refs.unitResourceIds) {
      if (!unitById.has(uid)) {
        dangling.push({
          sourceFile: "situations.json",
          sourceId: sit.id,
          field: "refs.unitResourceIds[]",
          targetValue: uid,
          expectedTarget: "units[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Situation references unknown unit "${uid}".`,
        });
      }
    }
    for (const rid of sit.refs.reservationResourceIds) {
      if (!reservationById.has(rid)) {
        dangling.push({
          sourceFile: "situations.json",
          sourceId: sit.id,
          field: "refs.reservationResourceIds[]",
          targetValue: rid,
          expectedTarget: "reservations[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Situation references unknown reservation "${rid}".`,
        });
      }
    }
    for (const ev of sit.whatCanStillHappen) {
      if (ev.refs.unitResourceId && !unitById.has(ev.refs.unitResourceId)) {
        dangling.push({
          sourceFile: "situations.json",
          sourceId: `${sit.id}@${ev.at}`,
          field: "whatCanStillHappen[].refs.unitResourceId",
          targetValue: ev.refs.unitResourceId,
          expectedTarget: "units[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Situation event references unknown unit "${ev.refs.unitResourceId}".`,
        });
      }
      if (
        ev.refs.reservationResourceId &&
        !reservationById.has(ev.refs.reservationResourceId)
      ) {
        dangling.push({
          sourceFile: "situations.json",
          sourceId: `${sit.id}@${ev.at}`,
          field: "whatCanStillHappen[].refs.reservationResourceId",
          targetValue: ev.refs.reservationResourceId,
          expectedTarget: "reservations[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Situation event references unknown reservation "${ev.refs.reservationResourceId}".`,
        });
      }
      if (
        ev.refs.smartLockResourceId &&
        !deviceById.has(ev.refs.smartLockResourceId)
      ) {
        dangling.push({
          sourceFile: "situations.json",
          sourceId: `${sit.id}@${ev.at}`,
          field: "whatCanStillHappen[].refs.smartLockResourceId",
          targetValue: ev.refs.smartLockResourceId,
          expectedTarget: "smart_locks.devices[].resourceId",
          severity: QUALITY_SEVERITY.ERROR,
          note: `Situation event references unknown smart lock "${ev.refs.smartLockResourceId}".`,
        });
      }
      if (ev.by !== "guest" && !personNames.has(ev.by)) {
        dangling.push({
          sourceFile: "situations.json",
          sourceId: `${sit.id}@${ev.at}`,
          field: "whatCanStillHappen[].by",
          targetValue: ev.by,
          expectedTarget: "people[].name | 'guest'",
          severity: QUALITY_SEVERITY.WARNING,
          note: `Situation event actor "${ev.by}" is not registered in people.json.`,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 2. Duplicated Facts with Different Values & Operational Conflicts
  // -------------------------------------------------------------------------

  // 2a. Knowledge vs Unit Wi-Fi / Router / Access code / Equipment conflicts
  for (const kne of raw.knowledge) {
    const md = kne.latestRevision.bodyMarkdown;
    const kneSsid = extractWifiSsidFromMarkdown(md);
    const knePassword = extractWifiPasswordFromMarkdown(md);
    const kneRouter = extractRouterFromMarkdown(md);
    const kneCodes = codesInText(md);

    for (const link of kne.links) {
      if (link.resourceType === "unit") {
        const unit = unitById.get(link.resourceId);
        if (!unit) continue;

        if (unit.profile.wifiDetails) {
          const diffs: string[] = [];
          if (kneSsid && kneSsid !== unit.profile.wifiDetails.ssid) {
            diffs.push(
              `SSID "${kneSsid}" in knowledge vs "${unit.profile.wifiDetails.ssid}" in unit profile`,
            );
          }
          if (knePassword && knePassword !== unit.profile.wifiDetails.password) {
            diffs.push("Wi-Fi password in knowledge differs from unit profile");
          }
          const routerEquip = unit.equipmentAndAmenities.find(
            (eq) => eq.name.toLowerCase() === "router",
          );
          if (
            kneRouter &&
            routerEquip?.model &&
            !kneRouter.toLowerCase().includes(routerEquip.model.toLowerCase())
          ) {
            diffs.push(
              `router "${kneRouter}" in knowledge vs "${routerEquip.model}" in unit equipment`,
            );
          }
          if (diffs.length > 0) {
            addKnowledgeFlag(kne.resourceId, "conflicts_with_unit_wifi");
            conflicts.push({
              id: `conflict:wifi:${unit.resourceId}:${kne.resourceId}`,
              category: "wifi_credentials_and_hardware",
              severity: QUALITY_SEVERITY.ERROR,
              entityIds: [unit.resourceId, kne.resourceId],
              summary: `${unit.profile.name}: ${diffs.join("; ")}.`,
              sources: [
                `units.json:${unit.resourceId}.profile.wifiDetails`,
                `knowledge.json:${kne.resourceId}`,
              ],
            });
          }
        }

        const unitNoteCodes = unit.operationalInfo.notes
          ? codesInText(unit.operationalInfo.notes)
          : [];
        if (kneCodes.length > 0 && unitNoteCodes.length > 0) {
          const kneSet = new Set(kneCodes);
          const unitSet = new Set(unitNoteCodes);
          const differs =
            kneCodes.some((c) => !unitSet.has(c)) ||
            unitNoteCodes.some((c) => !kneSet.has(c));
          if (differs) {
            addKnowledgeFlag(kne.resourceId, "conflicts_with_unit_access_code");
            conflicts.push({
              id: `conflict:access_code:${unit.resourceId}:${kne.resourceId}`,
              category: "access_code_mismatch",
              severity: QUALITY_SEVERITY.ERROR,
              entityIds: [unit.resourceId, kne.resourceId],
              summary: `${unit.profile.name}: backup keybox/door code in units.json operationalInfo.notes disagrees with knowledge entry "${kne.latestRevision.title}" (values redacted).`,
              sources: [
                `units.json:${unit.resourceId}.operationalInfo.notes`,
                `knowledge.json:${kne.resourceId}`,
              ],
            });
          }
        }

        const speakerMatch = md.match(/\b(\d+)\s+Bluetooth speakers?\b/i);
        if (speakerMatch?.[1]) {
          const kneCount = Number.parseInt(speakerMatch[1], 10);
          const equipCount = unit.equipmentAndAmenities.filter((eq) =>
            eq.name.toLowerCase().includes("bluetooth speaker"),
          ).length;
          if (kneCount !== equipCount) {
            addKnowledgeFlag(kne.resourceId, "conflicts_with_unit_equipment");
            conflicts.push({
              id: `conflict:equipment_count:${unit.resourceId}:${kne.resourceId}`,
              category: "equipment_inventory_mismatch",
              severity: QUALITY_SEVERITY.WARNING,
              entityIds: [unit.resourceId, kne.resourceId],
              summary: `${unit.profile.name}: knowledge entry states ${kneCount} Bluetooth speakers (with pending owner removal note), whereas units.json lists ${equipCount} Bluetooth speaker entry.`,
              sources: [
                `units.json:${unit.resourceId}.equipmentAndAmenities`,
                `knowledge.json:${kne.resourceId}`,
              ],
            });
          }
        }
      }

      if (link.resourceType === "property") {
        const prop = inheritance.propertyById.get(link.resourceId);
        if (!prop) continue;

        const propNotes = prop.operationalInfo.notes ?? "";
        const propThreshold = parseWordOrDigitCount(
          propNotes,
          /\b(one|two|three|\d+)\s+complaints?\b/i,
        );
        const kneThreshold = parseWordOrDigitCount(
          md,
          /\b(?:nach der|after the)\s+(ersten?|zweiten?|dritten?|first|second|third|\d+\.?)\s+(?:Beschwerde|complaint)/i,
        );
        if (
          propThreshold !== null &&
          kneThreshold !== null &&
          propThreshold !== kneThreshold
        ) {
          addKnowledgeFlag(kne.resourceId, "conflicts_with_property_policy");
          conflicts.push({
            id: `conflict:complaint_threshold:${prop.resourceId}:${kne.resourceId}`,
            category: "policy_threshold_mismatch",
            severity: QUALITY_SEVERITY.WARNING,
            entityIds: [prop.resourceId, kne.resourceId],
            summary: `${prop.profile.name}: property operational notes state owner escalation after ${propThreshold} complaints, whereas knowledge entry "${kne.latestRevision.title}" specifies ${kneThreshold}.`,
            sources: [
              `properties.json:${prop.resourceId}.operationalInfo.notes`,
              `knowledge.json:${kne.resourceId}`,
            ],
          });
        }
      }
    }
  }

  // 2b. Monthly / rotating building door code vs emails announcing a newer code
  for (const bld of inheritance.buildingById.values()) {
    const prop = inheritance.propertyByPmsId.get(bld.parent);
    if (!prop) continue;
    const street = prop.profile.address.street.toLowerCase();

    for (const step of bld.accessInfo.checkInSteps) {
      const currentCode = step.lock?.defaultCode;
      if (!currentCode) continue;

      for (const email of raw.emails) {
        const haystack = `${email.subject}\n${email.body}`.toLowerCase();
        if (!haystack.includes(street)) continue;
        const emailCodes = codesInText(email.body);
        if (emailCodes.length > 0 && emailCodes.some((c) => c !== currentCode)) {
          const linkedKnes = raw.knowledge.filter(
            (k) =>
              k.links.some((l) => l.resourceId === prop.resourceId) &&
              codesInText(k.latestRevision.bodyMarkdown).includes(currentCode),
          );
          for (const lk of linkedKnes) {
            addKnowledgeFlag(lk.resourceId, "superseded_by_email");
          }
          conflicts.push({
            id: `conflict:door_code_rotation:${bld.resourceId}:${email.id}`,
            category: "door_code_pending_update",
            severity: QUALITY_SEVERITY.ERROR,
            entityIds: [
              bld.resourceId,
              prop.resourceId,
              ...linkedKnes.map((k) => k.resourceId),
              email.id,
            ],
            summary: `${prop.profile.name}: building check-in step (${step.resourceId}) and linked knowledge still carry the current month door code, while ${email.read ? "read" : "unread"} email "${email.subject}" announces a replacement code (values redacted).`,
            sources: [
              `properties.json:${bld.resourceId}.accessInfo.checkInSteps`,
              ...linkedKnes.map((k) => `knowledge.json:${k.resourceId}`),
              `emails.json:${email.id}`,
            ],
          });
        }
      }
    }
  }

  // 2c. Unit advertised description/facilities vs out-of-order equipment
  for (const unit of raw.units) {
    const advertisedText = [
      unit.profile.description,
      unit.profile.facilities.laundry ?? "",
      unit.profile.facilities.parking ?? "",
    ]
      .join(" ")
      .toLowerCase();

    for (const eq of unit.equipmentAndAmenities) {
      if (eq.status === EQUIPMENT_STATUS.OPERATIONAL) continue;
      if (advertisedText.includes(eq.name.toLowerCase())) {
        conflicts.push({
          id: `conflict:equipment_status:${unit.resourceId}:${eq.resourceId}`,
          category: "advertised_amenity_out_of_order",
          severity: QUALITY_SEVERITY.ERROR,
          entityIds: [unit.resourceId, eq.resourceId],
          summary: `${unit.profile.name}: profile/facilities advertise "${eq.name}", but equipmentAndAmenities marks it "${eq.status}"${eq.statusNote ? ` (${eq.statusNote})` : ""}.`,
          sources: [
            `units.json:${unit.resourceId}.profile`,
            `units.json:${unit.resourceId}.equipmentAndAmenities:${eq.resourceId}`,
          ],
        });
      }
    }
  }

  // 2d. Emails carrying operational updates not reflected in unit/building notes
  for (const email of raw.emails) {
    const emailText = `${email.subject}\n${email.body}`.toLowerCase();

    for (const unit of raw.units) {
      const unitMeta = inheritance.unitMetaById.get(unit.resourceId);
      const street = unitMeta?.street?.toLowerCase() ?? "";
      const streetPrefix = street.slice(0, 10);
      const unitNum = unit.profile.unitNumber.toLowerCase();
      const notes = (unit.operationalInfo.notes ?? "").toLowerCase();

      if (
        notes.includes("offer") &&
        notes.includes("open") &&
        emailText.includes("angebot") &&
        emailText.includes("gastherme") &&
        streetPrefix.length > 0 &&
        emailText.includes(streetPrefix)
      ) {
        conflicts.push({
          id: `conflict:stale_unit_note:${unit.resourceId}:${email.id}`,
          category: "stale_operational_note_vs_email",
          severity: QUALITY_SEVERITY.WARNING,
          entityIds: [unit.resourceId, email.id],
          summary: `${unit.profile.name}: unit operationalInfo.notes still marks the new boiler offer as "open", while email "${email.subject}" (${email.receivedAt}) already delivered the quote.`,
          sources: [
            `units.json:${unit.resourceId}.operationalInfo.notes`,
            `emails.json:${email.id}`,
          ],
        });
      }

      const unitComplaintCount = parseWordOrDigitCount(
        notes,
        /complained\s+(once|twice|two|three|\d+)/i,
      );
      const emailComplaintCount = parseWordOrDigitCount(
        emailText,
        /\b(?:ist die|is the)\s+(erste|zweite|dritte|first|second|third|\d+\.?)\s+(?:beschwerde|complaint)/i,
      );
      if (
        unitComplaintCount !== null &&
        emailComplaintCount !== null &&
        emailText.includes(unitNum) &&
        emailComplaintCount > unitComplaintCount
      ) {
        conflicts.push({
          id: `conflict:complaint_count:${unit.resourceId}:${email.id}`,
          category: "stale_operational_note_vs_email",
          severity: QUALITY_SEVERITY.WARNING,
          entityIds: [unit.resourceId, email.id],
          summary: `${unit.profile.name}: unit notes record ${unitComplaintCount} neighbour complaints, whereas ${email.read ? "read" : "unread"} email "${email.subject}" reports complaint #${emailComplaintCount}.`,
          sources: [
            `units.json:${unit.resourceId}.operationalInfo.notes`,
            `emails.json:${email.id}`,
          ],
        });
      }
    }

    if (
      !email.read &&
      (emailText.includes("kein warmwasser") ||
        emailText.includes("keine heizung") ||
        emailText.includes("wartungsarbeiten"))
    ) {
      const affectedBuildings = [...inheritance.buildingById.values()].filter(
        (bld) => {
          const prop = inheritance.propertyByPmsId.get(bld.parent);
          const streetPrefix =
            prop?.profile.address.street.toLowerCase().slice(0, 10) ?? "";
          const isFront =
            (bld.operationalInfo.notes ?? "").toLowerCase().includes("vorderhaus") &&
            emailText.includes("vorderhaus");
          return streetPrefix.length > 0 && emailText.includes(streetPrefix) && isFront;
        },
      );
      if (affectedBuildings.length > 0) {
        conflicts.push({
          id: `conflict:unread_outage_email:${email.id}`,
          category: "unprocessed_critical_email",
          severity: QUALITY_SEVERITY.ERROR,
          entityIds: [
            email.id,
            ...affectedBuildings.map((b) => b.resourceId),
          ],
          summary: `Unread email "${email.subject}" (${email.receivedAt}) announces a building-wide heating/hot water shutoff not reflected in system records.`,
          sources: [
            `emails.json:${email.id}`,
            ...affectedBuildings.map((b) => `properties.json:${b.resourceId}`),
          ],
        });
      }
    }
  }

  // 2e. Overlapping active reservations on the same unit (double bookings)
  const activeReservations = raw.reservations
    .filter((r) => !INACTIVE_LIFECYCLES.has(r.lifecycleState))
    .sort((a, b) => compareStrings(a.resourceId, b.resourceId));

  for (let i = 0; i < activeReservations.length; i += 1) {
    const a = activeReservations[i];
    if (!a) continue;
    for (let j = i + 1; j < activeReservations.length; j += 1) {
      const b = activeReservations[j];
      if (!b) continue;
      if (
        a.unitResourceId === b.unitResourceId &&
        a.arrivalDate < b.departureDate &&
        b.arrivalDate < a.departureDate
      ) {
        conflicts.push({
          id: `conflict:double_booking:${a.unitResourceId}:${a.resourceId}:${b.resourceId}`,
          category: "overlapping_reservations",
          severity: QUALITY_SEVERITY.ERROR,
          entityIds: [a.unitResourceId, a.resourceId, b.resourceId],
          summary: `${a.listingName}: overlapping active reservations ${a.resourceId} (${a.arrivalDate}..${a.departureDate}, ${a.channelName}) and ${b.resourceId} (${b.arrivalDate}..${b.departureDate}, ${b.channelName}).`,
          sources: [
            `reservations.json:${a.resourceId}`,
            `reservations.json:${b.resourceId}`,
          ],
        });
      }
    }
  }

  // 2f. Same guest email with differing contact details across reservations
  const reservationsByEmail = new Map<string, RawSource["reservations"]>();
  for (const rsv of raw.reservations) {
    const key = rsv.guest.email.trim().toLowerCase();
    const bucket = reservationsByEmail.get(key) ?? [];
    bucket.push(rsv);
    reservationsByEmail.set(key, bucket);
  }
  for (const [emailKey, bucket] of reservationsByEmail.entries()) {
    if (bucket.length < 2) continue;
    const distinctPhones = [
      ...new Set(
        bucket.map((r) => r.guest.phone).filter((p): p is string => p !== null),
      ),
    ].sort();
    if (distinctPhones.length > 1) {
      const guestId = stableGuestId(emailKey);
      const first = bucket[0];
      conflicts.push({
        id: `conflict:guest_phone:${guestId}`,
        category: "duplicated_guest_contact_mismatch",
        severity: QUALITY_SEVERITY.WARNING,
        entityIds: [guestId, ...bucket.map((r) => r.resourceId).sort()],
        summary: `Guest "${first?.guest.fullName ?? emailKey}" (${first?.guest.email ?? emailKey}) appears across ${bucket.length} reservations with ${distinctPhones.length} different phone numbers.`,
        sources: bucket
          .map((r) => `reservations.json:${r.resourceId}.guest.phone`)
          .sort(),
      });
    }
  }

  // 2g. Property-level garage fee inherited by a unit that explicitly disables parking
  for (const unit of inheritance.units) {
    const meta = inheritance.unitMetaById.get(unit.externalRef);
    if (
      meta &&
      meta.parkingProvenance === PROVENANCE_LAYER.UNIT &&
      !meta.hasParking &&
      meta.inheritedFeeNames.some(
        (name) =>
          name.toLowerCase().includes("garage") ||
          name.toLowerCase().includes("parking"),
      )
    ) {
      conflicts.push({
        id: `conflict:inherited_parking_fee:${unit.externalRef}`,
        category: "inheritance_fee_mismatch",
        severity: QUALITY_SEVERITY.INFO,
        entityIds: [
          unit.externalRef,
          ...(meta.propertyExternalRef ? [meta.propertyExternalRef] : []),
        ],
        summary: `${unit.name}: unit explicitly sets accessInfo.parking=null, yet inherits a property-level garage/parking fee.`,
        sources: [
          `units.json:${unit.externalRef}.accessInfo.parking`,
          ...(meta.propertyExternalRef
            ? [`properties.json:${meta.propertyExternalRef}.profile.fees`]
            : []),
        ],
      });
    }
  }

  // 2h. Critically low smart lock battery (< 15%) at snapshot
  for (const device of raw.smartLocks.devices) {
    if (device.batteryLevel !== null && device.batteryLevel < 15) {
      conflicts.push({
        id: `conflict:low_lock_battery:${device.resourceId}`,
        category: "critical_device_battery",
        severity: QUALITY_SEVERITY.WARNING,
        entityIds: [device.resourceId],
        summary: `Smart lock "${device.name}" (${device.resourceId}) reports critically low battery (${device.batteryLevel}%) at snapshot.`,
        sources: [`smart_locks.json:devices:${device.resourceId}`],
      });
    }
  }

  // -------------------------------------------------------------------------
  // 3. Knowledge Base Audit (Outdated / Contradictory / Hygiene Heuristics)
  // -------------------------------------------------------------------------
  const snapshotYear = Number.parseInt(raw.meta.snapshotAt.slice(0, 4), 10);

  for (const kne of raw.knowledge) {
    const reasons: string[] = [];
    let severity: QualitySeverity = QUALITY_SEVERITY.INFO;
    const raiseSeverity = (next: QualitySeverity): void => {
      if (SEVERITY_RANK[next] < SEVERITY_RANK[severity]) {
        severity = next;
      }
    };

    const md = kne.latestRevision.bodyMarkdown;
    const ageDays = daysBetween(kne.latestRevision.createdAt, raw.meta.snapshotAt);

    const existingFlags = knowledgeFlagsById.get(kne.resourceId) ?? [];
    if (existingFlags.includes("conflicts_with_unit_wifi")) {
      reasons.push(
        "Contradicts linked unit's current Wi-Fi credentials and/or router hardware (likely outdated after router replacement).",
      );
      raiseSeverity(QUALITY_SEVERITY.ERROR);
    }
    if (existingFlags.includes("conflicts_with_unit_access_code")) {
      reasons.push(
        "Embedded backup/door code disagrees with the linked unit's operational notes.",
      );
      raiseSeverity(QUALITY_SEVERITY.ERROR);
    }
    if (existingFlags.includes("superseded_by_email")) {
      reasons.push(
        "Contains a monthly-rotating door code that is already superseded by a newer code received via email.",
      );
      raiseSeverity(QUALITY_SEVERITY.ERROR);
    }
    if (existingFlags.includes("conflicts_with_property_policy")) {
      reasons.push(
        "Policy threshold (complaint count before owner escalation) disagrees with linked property operational notes.",
      );
      raiseSeverity(QUALITY_SEVERITY.WARNING);
    }
    if (existingFlags.includes("conflicts_with_unit_equipment")) {
      reasons.push(
        "Mentions equipment count/pending removal that disagrees with linked unit equipment inventory.",
      );
      raiseSeverity(QUALITY_SEVERITY.WARNING);
    }

    if (ageDays > 365) {
      reasons.push(
        `Last revised ${ageDays} days before snapshot (${kne.latestRevision.createdAt.slice(0, 10)}); >1 year old and should be reviewed.`,
      );
      raiseSeverity(QUALITY_SEVERITY.WARNING);
    } else if (ageDays > 180) {
      reasons.push(
        `Last revised ${ageDays} days before snapshot (${kne.latestRevision.createdAt.slice(0, 10)}); >6 months old.`,
      );
    }

    if (kne.aiEligible && codesInText(md).length > 0) {
      reasons.push(
        "Marked aiEligible=true while embedding a raw door/keybox code in markdown (risk of secret disclosure or staleness).",
      );
      raiseSeverity(QUALITY_SEVERITY.WARNING);
    }

    if (/changes on the 1st of every month/i.test(md)) {
      reasons.push(
        "Documents a monthly-rotating code; becomes stale on the 1st of next month unless updated.",
      );
      raiseSeverity(QUALITY_SEVERITY.WARNING);
    }

    const lifespanMatch = md.match(/(\d+)\s+year\s+battery/i);
    const installedMatch = md.match(/Installed\s*:\s*(\d{4})/i);
    if (lifespanMatch?.[1] && installedMatch?.[1]) {
      const years = Number.parseInt(lifespanMatch[1], 10);
      const installedYear = Number.parseInt(installedMatch[1], 10);
      if (installedYear + years <= snapshotYear) {
        reasons.push(
          `Documents ${years}-year sealed battery hardware installed in ${installedYear}; expected end-of-life reached in ${installedYear + years}.`,
        );
        raiseSeverity(QUALITY_SEVERITY.WARNING);
      }
    }

    if (
      kne.aiEligible &&
      (/nicht verlinken in G[äa]stenachrichten/i.test(md) ||
        /\bwe have no key\b/i.test(md) ||
        kne.latestRevision.tags.includes("owner") ||
        kne.latestRevision.tags.includes("history"))
    ) {
      reasons.push(
        "Marked aiEligible=true despite containing internal staff/owner directives or incident history.",
      );
      raiseSeverity(QUALITY_SEVERITY.WARNING);
    }

    if (kne.links.length === 0) {
      reasons.push(
        "Not linked to any city, property, or unit (global/internal note).",
      );
    }

    if (reasons.length > 0) {
      knowledgeAudit.push({
        resourceId: kne.resourceId,
        title: kne.latestRevision.title,
        reasons,
        severity,
      });
    }
  }

  dangling.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      compareStrings(a.sourceFile, b.sourceFile) ||
      compareStrings(a.sourceId, b.sourceId) ||
      compareStrings(a.field, b.field) ||
      compareStrings(a.targetValue, b.targetValue),
  );

  conflicts.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      compareStrings(a.id, b.id),
  );

  knowledgeAudit.sort(
    (a, b) =>
      SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
      compareStrings(a.resourceId, b.resourceId),
  );

  return {
    danglingReferences: dangling,
    duplicatedFactsWithConflicts: conflicts,
    knowledgeAudit,
    uniqueGuestCount: reservationsByEmail.size,
  };
}

export function assembleQualityReport(
  raw: RawSource,
  sourceCommit: string,
  counts: EntityCounts,
  findings: QualityFindings,
  redaction: RedactionSummary,
): QualityReport {
  return {
    generator: QUALITY_GENERATOR,
    snapshotAt: raw.meta.snapshotAt,
    sourceCommit,
    counts,
    danglingReferences: findings.danglingReferences,
    duplicatedFactsWithConflicts: findings.duplicatedFactsWithConflicts,
    knowledgeAudit: findings.knowledgeAudit,
    redaction,
  };
}
