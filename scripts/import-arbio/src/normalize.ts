import {
  ArbioFixtures,
  PaymentState,
  ReservationLifecycle,
  type ImportedReservation,
  type Money,
  type ServiceJob,
  type StaffMember,
} from "@arbio/contracts";
import { ARBIO_SOURCE_REPO } from "./git-check.js";
import { buildInheritance } from "./inheritance.js";
import type { RawSource } from "./load.js";
import { analyzeQuality, assembleQualityReport } from "./quality.js";
import { collectCodes, createRedactor, redactDeep } from "./redact.js";
import {
  LAYER,
  REDACTED_CODE_PLACEHOLDER,
  type EntityCounts,
  type QualityReport,
  type RedactionSummary,
} from "./types.js";

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Converts a decimal currency amount into integer minor units (cents). */
export function toMoneyMinor(amount: number, currency: string): Money {
  return {
    amountMinor: Math.round(amount * 100),
    currency,
  };
}

export interface NormalizationOutput {
  fixtures: ArbioFixtures;
  quality: QualityReport;
}

/**
 * Deterministically normalizes the Arbio data pack into the `@arbio/contracts`
 * `ArbioFixtures` schema (validated via `ArbioFixtures.parse()`), omitting
 * `access_codes`, redacting any lock/keybox/door codes from prose, converting
 * money to integer minor units, and emitting a non-destructive `QualityReport`.
 */
export function normalizeSource(
  raw: RawSource,
  sourceCommit: string,
): NormalizationOutput {
  const collected = collectCodes(raw);
  const inheritance = buildInheritance(raw.properties, raw.units);

  // Run quality analysis BEFORE prose redaction so code conflicts are detectable
  // while never printing raw code values in findings.
  const qualityFindings = analyzeQuality(raw, inheritance);

  const redactor = createRedactor(collected.codes);

  const reservations: ImportedReservation[] = raw.reservations
    .map((r) => ({
      externalRef: r.resourceId,
      unitExternalRef: r.unitResourceId,
      channelName: r.channelName,
      channelReservationId: r.channelReservationId,
      listingName: r.listingName,
      lifecycleState: ReservationLifecycle.parse(r.lifecycleState),
      paymentState: PaymentState.parse(r.paymentState),
      arrivalDate: r.arrivalDate,
      departureDate: r.departureDate,
      checkInTime: r.checkInTime,
      checkOutTime: r.checkOutTime,
      totalPrice: toMoneyMinor(r.totalPrice, r.pricing.currency),
      totalPaid: toMoneyMinor(r.totalPaid, r.pricing.currency),
      guest: {
        firstName: r.guest.firstName,
        lastName: r.guest.lastName,
        fullName: r.guest.fullName,
        email: r.guest.email,
        phone: r.guest.phone,
        country: r.guest.country,
        preferredLanguage: r.guest.preferredLanguage,
        composition: { ...r.guest.composition },
      },
      guestNotes: r.operationalData.guestNotes,
      cancellationPolicy: r.cancellationPolicy,
    }))
    .sort((a, b) => compareStrings(a.externalRef, b.externalRef));

  const people: StaffMember[] = raw.people
    .map((p) => ({
      externalRef: p._id,
      type: p.type,
      name: p.name,
      description: p.description,
      parentExternalRef: p.parent,
      languages: [...(p.attributes.languages ?? [])].sort(compareStrings),
      city: p.attributes.city ?? null,
      availability: p.attributes.availability ?? null,
      contacts: p.contacts.map((c) => ({ type: c.type, value: c.value })),
      active: p.status === "active",
    }))
    .sort((a, b) => compareStrings(a.externalRef, b.externalRef));

  const jobs: ServiceJob[] = [...raw.jobs]
    .sort((a, b) => a.jobId - b.jobId)
    .map((job) => ({
      externalRef: String(job.jobId),
      unitExternalRef: job.unitResourceId,
      reservationExternalRef: job.reservationResourceId,
      name: job.name,
      department: job.department,
      status: job.status,
      scheduledDate: job.scheduledDate,
      scheduledTime: job.scheduledTime,
      finishedAt: job.finishedAt,
      assignees: [...job.assignees],
      notes: job.notes,
    }));

  // Redact all collected lock/keybox/door/pickup codes from prose fields before contract validation.
  const redactedFixturesCandidate: ArbioFixtures = {
    source: {
      repo: ARBIO_SOURCE_REPO,
      commit: sourceCommit,
      snapshotAt: raw.meta.snapshotAt,
      organisationId: raw.meta.organisationId,
    },
    properties: redactDeep(inheritance.properties, redactor.redact),
    units: redactDeep(inheritance.units, redactor.redact),
    reservations: redactDeep(reservations, redactor.redact),
    people: redactDeep(people, redactor.redact),
    jobs: redactDeep(jobs, redactor.redact),
  };

  // Validate against the shared @arbio/contracts schema (fails loudly on any drift).
  const fixtures = ArbioFixtures.parse(redactedFixturesCandidate);

  const redaction: RedactionSummary = {
    placeholder: REDACTED_CODE_PLACEHOLDER,
    distinctCodes: collected.codes.length,
    replacements: redactor.count(),
    accessCodesOmitted: raw.smartLocks.accessCodes.length,
    stepDefaultCodesRedacted: inheritance.stepDefaultCodesRedacted,
  };

  const counts: EntityCounts = {
    cities: fixtures.properties.filter((p) => p.layer === LAYER.CITY).length,
    properties: fixtures.properties.filter((p) => p.layer === LAYER.PROPERTY)
      .length,
    buildings: fixtures.properties.filter((p) => p.layer === LAYER.BUILDING)
      .length,
    units: fixtures.units.length,
    reservations: fixtures.reservations.length,
    guests: qualityFindings.uniqueGuestCount,
    people: fixtures.people.length,
    conversations: raw.conversations.length,
    messages: raw.conversations.reduce((sum, c) => sum + c.messages.length, 0),
    emails: raw.emails.length,
    jobs: fixtures.jobs.length,
    smartLockDevices: raw.smartLocks.devices.length,
    smartLockAccessCodesInSource: raw.smartLocks.accessCodes.length,
    knowledgeEntries: raw.knowledge.length,
    situations: raw.situations.length,
    situationEvents: raw.situations.reduce(
      (sum, s) => sum + s.whatCanStillHappen.length,
      0,
    ),
  };

  // Defense in depth: ensure the quality report also never contains any raw lock code.
  const qualityRedactor = createRedactor(collected.codes);
  const quality = redactDeep(
    assembleQualityReport(
      raw,
      sourceCommit,
      counts,
      qualityFindings,
      redaction,
    ),
    qualityRedactor.redact,
  );

  return { fixtures, quality };
}
