import fs from "node:fs";
import { z } from "zod";

const GeoLocationSchema = z
  .object({
    lat: z.number(),
    lng: z.number(),
  })
  .strict();

const PropertyAddressSchema = z
  .object({
    country: z.string(),
    state: z.string(),
    city: z.string(),
    street: z.string(),
    houseNumber: z.string(),
    zipCode: z.string(),
    geoLocation: GeoLocationSchema,
    fullAddress: z.string(),
    publicAddress: z.string(),
  })
  .strict();

const PropertyFeeSchema = z
  .object({
    name: z.string(),
    amount: z.number(),
    currency: z.string(),
    type: z.string(),
  })
  .strict();

const NearbyItemSchema = z
  .object({
    title: z.string(),
    description: z.string(),
    urls: z.array(z.string()),
    images: z.array(z.string()),
    type: z.string(),
    subType: z.string().nullable(),
  })
  .strict();

const OperationalFaqSchema = z
  .object({
    title: z.string(),
    description: z.string(),
    category: z.string(),
  })
  .strict();

const OperationalInfoSchema = z
  .object({
    notes: z.string().nullable(),
    faqs: z.array(OperationalFaqSchema),
    checkInHints: z.string().nullable(),
    legacyIds: z.unknown().nullable().optional(),
  })
  .strict();

const PointOfContactSchema = z
  .object({
    firstName: z.string(),
    lastName: z.string(),
    email: z.string(),
    phone: z.string(),
    type: z.string(),
  })
  .strict();

const ParkingInfoSchema = z
  .object({
    instructions: z.string(),
    video: z.string().nullable(),
    numberOfSpaces: z.number(),
    parkingIncluded: z.boolean(),
  })
  .strict();

const AccessMethodSchema = z
  .object({
    resourceId: z.string().min(1),
    type: z.string(),
    instructions: z.string(),
  })
  .strict();

const StepLockSchema = z
  .object({
    type: z.string(),
    classification: z.string(),
    provider: z.string().nullable(),
    externalId: z.string().nullable(),
    smartLockResourceId: z.string().nullable(),
    brand: z.string().nullable(),
    subtype: z.string().nullable(),
    solution: z.string().nullable(),
    defaultCode: z.string().nullable(),
    storageType: z.string().nullable(),
    storageBrand: z.string().nullable(),
    isVisible: z.boolean(),
    additionalInfo: z.string().nullable(),
  })
  .strict();

const CheckInStepSchema = z
  .object({
    resourceId: z.string().min(1),
    order: z.number().int(),
    name: z.string(),
    description: z.string().nullable(),
    accessPoint: z.string(),
    accessMethods: z.array(AccessMethodSchema),
    lock: StepLockSchema.nullable(),
    additionalInfo: z.string().nullable(),
    images: z.array(z.string()),
    videoUrl: z.string().nullable(),
  })
  .strict();

const NamedInstructionSchema = z
  .object({
    name: z.string(),
    description: z.string(),
  })
  .strict();

const GarbageDisposalSchema = z
  .object({
    collectionSchedule: z.string(),
    wasteSeparationInfo: z.string(),
    trashLocationInstructions: z.array(NamedInstructionSchema),
    trashLocationVideo: z.string().nullable(),
  })
  .strict();

const HouseRulesSchema = z
  .object({
    checkOutTime: z.string(),
    serviceRestrictions: z.string().nullable(),
    checkOutInstructions: z.array(NamedInstructionSchema),
    garbageDisposal: GarbageDisposalSchema.nullable(),
    fireSafetyInstructions: z.array(NamedInstructionSchema),
    firstAidInstructions: z.array(NamedInstructionSchema),
  })
  .strict();

const PropertyAccessInfoSchema = z
  .object({
    parking: ParkingInfoSchema.nullable().optional(),
    checkInSteps: z.array(CheckInStepSchema),
    accessGroupExternalId: z.string().optional(),
  })
  .strict();

const PropertyProfileSchema = z
  .object({
    name: z.string(),
    headline: z.string(),
    description: z.string(),
    address: PropertyAddressSchema,
    smartLockCompatible: z.boolean(),
    fees: z.array(PropertyFeeSchema),
  })
  .strict();

const BuildingProfileSchema = z
  .object({
    wifiDetails: z.unknown().nullable(),
    address: PropertyAddressSchema.nullable(),
    smartLockCompatible: z.boolean(),
    photos: z.array(z.string()),
  })
  .strict();

const BuildingOtherDetailsSchema = z
  .object({
    elevator: z
      .object({
        available: z.boolean(),
        instructions: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const RawCitySchema = z
  .object({
    resourceId: z.string().regex(/^cty-[0-9a-f]{12}$/),
    layer: z.literal("city"),
    pmsId: z.string(),
    idReference: z.string(),
    parent: z.null(),
    city: z.string(),
    country: z.string(),
    nearby: z.array(NearbyItemSchema),
    operationalInfo: OperationalInfoSchema,
  })
  .strict();

export const RawPropertySchema = z
  .object({
    resourceId: z.string().regex(/^prp-[0-9a-f]{12}$/),
    layer: z.literal("property"),
    pmsId: z.string(),
    idReference: z.string(),
    parent: z.string(),
    sku: z.string(),
    profile: PropertyProfileSchema,
    accessInfo: PropertyAccessInfoSchema,
    houseRules: HouseRulesSchema,
    nearby: z.array(NearbyItemSchema),
    pointOfContacts: z.array(PointOfContactSchema),
    operationalInfo: OperationalInfoSchema,
    customFieldValues: z.record(z.string(), z.unknown()),
  })
  .strict();

export const RawBuildingSchema = z
  .object({
    resourceId: z.string().regex(/^bld-[0-9a-f]{12}$/),
    layer: z.literal("building"),
    pmsId: z.string(),
    idReference: z.string(),
    parent: z.string(),
    profile: BuildingProfileSchema,
    accessInfo: PropertyAccessInfoSchema,
    nearby: z.array(NearbyItemSchema),
    otherDetails: BuildingOtherDetailsSchema.optional(),
    operationalInfo: OperationalInfoSchema,
  })
  .strict();

export const PropertiesFileSchema = z.array(
  z.discriminatedUnion("layer", [
    RawCitySchema,
    RawPropertySchema,
    RawBuildingSchema,
  ]),
);

const UnitBedSchema = z
  .object({
    name: z.string(),
    type: z.string(),
    size: z
      .object({
        width: z.number(),
        length: z.number(),
      })
      .strict(),
  })
  .strict();

const UnitRoomSchema = z
  .object({
    name: z.string(),
    type: z.string().optional(),
  })
  .strict();

const UnitFacilitiesSchema = z
  .object({
    storage: z.string().nullable(),
    trash: z.string().nullable(),
    parking: z.string().nullable(),
    laundry: z.string().nullable(),
  })
  .strict();

const UnitTechnicalSchema = z
  .object({
    heating: z.string().nullable(),
    boiler: z.string().nullable(),
    water: z.string().nullable(),
    electrical: z.string().nullable(),
  })
  .strict();

const WifiDetailsSchema = z
  .object({
    ssid: z.string(),
    password: z.string(),
    routerLocation: z.string().nullable(),
    instructions: z.string().nullable(),
  })
  .strict();

const UnitProfileSchema = z
  .object({
    name: z.string(),
    headline: z.string(),
    description: z.string(),
    unitNumber: z.string(),
    unitType: z.string(),
    area: z.number(),
    floor: z.number().int(),
    viewType: z.string(),
    locationInBuilding: z.string(),
    beds: z.array(UnitBedSchema),
    rooms: z.array(UnitRoomSchema),
    facilities: UnitFacilitiesSchema,
    technical: UnitTechnicalSchema,
    wifiDetails: WifiDetailsSchema.nullable(),
    fees: z.array(PropertyFeeSchema).optional(),
  })
  .strict();

const UnitEquipmentSchema = z
  .object({
    resourceId: z.string().regex(/^ame-[0-9a-f]{12}$/),
    type: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    instructions: z.array(NamedInstructionSchema),
    location: z.string().nullable(),
    brand: z.string().nullable(),
    model: z.string().nullable(),
    status: z.enum([
      "operational",
      "out_of_order",
      "maintenance",
      "not_available",
      "to_be_replaced",
    ]),
    statusNote: z.string().nullable(),
    availabilityType: z.string(),
    isOnDemand: z.boolean(),
    notes: z.string().nullable(),
    fields: z.record(z.string(), z.unknown()),
    suppressed: z.boolean(),
  })
  .strict();

export const RawUnitSchema = z
  .object({
    resourceId: z.string().regex(/^unt-[0-9a-f]{12}$/),
    layer: z.literal("unit"),
    pmsId: z.string(),
    idReference: z.string(),
    parent: z.string(),
    sku: z.string(),
    category: z.string().nullable(),
    listingType: z.string(),
    maxOccupancy: z.number().int(),
    bedrooms: z.number().int(),
    bathrooms: z.number().int(),
    balconies: z.number().int(),
    avgRating: z.number(),
    minNights: z.number().int(),
    maxNights: z.number().int(),
    maxChildrenAllowed: z.number().int(),
    maxInfantsAllowed: z.number().int(),
    maxPetsAllowed: z.number().int(),
    profile: UnitProfileSchema,
    nearby: z.array(NearbyItemSchema),
    pointOfContacts: z.array(PointOfContactSchema),
    otherDetails: z.unknown().nullable(),
    operationalInfo: OperationalInfoSchema,
    accessInfo: PropertyAccessInfoSchema,
    equipmentAndAmenities: z.array(UnitEquipmentSchema),
    links: z.array(z.unknown()),
    houseRules: HouseRulesSchema.nullable(),
    customFieldValues: z.record(z.string(), z.unknown()),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .strict();

export const UnitsFileSchema = z.array(RawUnitSchema);

const ReservationGuestSchema = z
  .object({
    firstName: z.string(),
    lastName: z.string(),
    fullName: z.string(),
    email: z.string(),
    phone: z.string().nullable(),
    reservationPagePhone: z.string().nullable(),
    country: z.string().nullable(),
    city: z.string().nullable(),
    address: z.string().nullable(),
    zipCode: z.string().nullable(),
    composition: z
      .object({
        numberOfGuests: z.number().int(),
        adults: z.number().int(),
        children: z.number().int(),
        infants: z.number().int(),
        pets: z.number().int(),
      })
      .strict(),
    identity: z
      .object({
        identityVerified: z.boolean(),
        externalAccountId: z.string().nullable(),
        customerUserId: z.string().nullable(),
        checkinEmail: z.string().nullable(),
      })
      .strict(),
    trip: z
      .object({
        purposeOfTravel: z.string(),
        estimatedArrivalTime: z.string().nullable(),
        estimatedDepartureTime: z.string().nullable(),
      })
      .strict(),
    preferredLanguage: z.string(),
  })
  .strict();

const ReservationExtraSchema = z
  .object({
    name: z.string(),
    amount: z.number(),
    currency: z.string(),
    status: z.string().optional(),
    addedAt: z.string().optional(),
  })
  .strict();

export const RawReservationSchema = z
  .object({
    resourceId: z.string().regex(/^rsv-[0-9a-f]{12}$/),
    isCurrent: z.boolean(),
    externalId: z.string(),
    unitResourceId: z.string().regex(/^unt-[0-9a-f]{12}$/),
    organisationId: z.string(),
    userResourceId: z.string().nullable(),
    sourcePms: z.string(),
    sourceConnectionId: z.string(),
    channelName: z.enum([
      "airbnbOfficial",
      "bookingcom",
      "expedia",
      "homeaway",
      "direct",
    ]),
    channelId: z.number().int(),
    channelReservationId: z.string(),
    listingName: z.string(),
    lifecycleState: z.enum([
      "booked",
      "confirmed",
      "pre_checkin",
      "during_stay",
      "post_checkout",
      "completed",
      "cancelled",
      "expired",
      "no_show",
    ]),
    paymentState: z.enum([
      "pending",
      "awaiting_charge",
      "payment_invalid",
      "charge_failed",
      "partially_paid",
      "paid",
      "refunded",
      "partially_refunded",
    ]),
    reservationCreatedAt: z.string(),
    cancelledAt: z.string().optional(),
    arrivalDate: z.string(),
    departureDate: z.string(),
    checkInTime: z.string(),
    checkOutTime: z.string(),
    totalPrice: z.number(),
    totalPaid: z.number(),
    guest: ReservationGuestSchema,
    pricing: z
      .object({
        accommodation: z.number(),
        nightlyRate: z.number(),
        taxAmount: z.number(),
        cleaningFee: z.number(),
        securityDepositFee: z.number(),
        currency: z.string(),
        couponCode: z.string().nullable(),
        extras: z.array(ReservationExtraSchema),
        channelPricing: z
          .object({
            commissionAmount: z.number(),
          })
          .strict(),
      })
      .strict(),
    operationalData: z
      .object({
        guestNotes: z.string().nullable(),
        invoiceTo: z.string().nullable(),
      })
      .strict(),
    cancellationPolicy: z.string(),
  })
  .strict();

export const ReservationsFileSchema = z.array(RawReservationSchema);

export const RawPersonSchema = z
  .object({
    _id: z.string().regex(/^[0-9a-f]{24}$/),
    type: z.enum([
      "Team",
      "Employee",
      "Technician",
      "Cleaner",
      "Owner",
      "Tool",
      "System",
    ]),
    name: z.string(),
    description: z.string(),
    parent: z.string().nullable(),
    attributes: z
      .object({
        availability: z.string().optional(),
        city: z.string().optional(),
        languages: z.array(z.string()).optional(),
        company: z.string().optional(),
      })
      .strict(),
    contacts: z.array(
      z
        .object({
          type: z.string(),
          value: z.string(),
        })
        .strict(),
    ),
    status: z.string(),
  })
  .strict();

export const PeopleFileSchema = z.array(RawPersonSchema);

const RawMessageAttachmentSchema = z
  .object({
    type: z.string(),
    description: z.string(),
  })
  .strict();

const RawMessageSchema = z
  .object({
    id: z.string().min(1),
    conversationId: z.string().min(1),
    externalId: z.string(),
    body: z.string(),
    isIncoming: z.boolean(),
    isSeen: z.boolean(),
    status: z.string(),
    communicationType: z.enum([
      "airbnb",
      "bookingcom",
      "whatsapp",
      "email",
      "expedia",
    ]),
    sentViaChannelManager: z.boolean(),
    isAutomation: z.boolean(),
    date: z.string(),
    attachments: z.array(RawMessageAttachmentSchema),
    sentBy: z.string().nullable(),
  })
  .strict();

export const RawConversationSchema = z
  .object({
    id: z.string().min(1),
    source: z.string(),
    externalId: z.string(),
    externalReservationId: z.number().int(),
    reservationResourceId: z.string().regex(/^rsv-[0-9a-f]{12}$/),
    listingId: z.number().int(),
    type: z.enum(["airbnb", "bookingcom", "whatsapp", "email", "expedia"]),
    recipientEmail: z.string(),
    recipientName: z.string(),
    hostEmail: z.string(),
    guestEmail: z.string(),
    hasUnreadMessages: z.boolean(),
    messageSentOn: z.string().nullable(),
    messageReceivedOn: z.string().nullable(),
    latestActivityAt: z.string(),
    organisationId: z.string(),
    messages: z.array(RawMessageSchema),
  })
  .strict();

export const ConversationsFileSchema = z.array(RawConversationSchema);

export const RawEmailSchema = z
  .object({
    id: z.string().min(1),
    receivedAt: z.string(),
    from: z
      .object({
        name: z.string(),
        email: z.string(),
      })
      .strict(),
    to: z.array(z.string()),
    cc: z.array(z.string()),
    subject: z.string(),
    body: z.string(),
    attachments: z.array(z.string()),
    read: z.boolean(),
    mailbox: z.string(),
  })
  .strict();

export const EmailsFileSchema = z.array(RawEmailSchema);

export const RawJobSchema = z
  .object({
    jobId: z.number().int(),
    listingExternalId: z.string(),
    unitResourceId: z.string().regex(/^unt-[0-9a-f]{12}$/),
    reservationResourceId: z.string().regex(/^rsv-[0-9a-f]{12}$/).nullable(),
    name: z.string(),
    department: z.enum(["housekeeping", "maintenance"]),
    status: z.enum(["not_started", "finished"]),
    statusName: z.string(),
    scheduledDate: z.string().nullable(),
    scheduledTime: z.string().nullable(),
    finishedAt: z.string().nullable(),
    assignees: z.array(z.string()),
    notes: z.string().nullable(),
  })
  .strict();

export const JobsFileSchema = z.array(RawJobSchema);

export const RawSmartLockDeviceSchema = z
  .object({
    resourceId: z.string().regex(/^sml-[0-9a-f]{12}$/),
    provider: z.enum(["vendor_a", "vendor_b"]),
    externalId: z.string(),
    name: z.string(),
    type: z.string(),
    deviceKind: z.string(),
    hasKeypad: z.boolean(),
    status: z.string(),
    batteryLevel: z.number().nullable(),
    lockState: z.string().nullable(),
    lastSeenAt: z.string(),
  })
  .strict();

export const RawAccessCodeSchema = z
  .object({
    resourceId: z.string().regex(/^slc-[0-9a-f]{12}$/),
    smartLockResourceId: z.string().regex(/^sml-[0-9a-f]{12}$/),
    reservationResourceId: z.string().regex(/^rsv-[0-9a-f]{12}$/),
    code: z.string().min(1),
    validFrom: z.string(),
    validUntil: z.string(),
    status: z.string(),
  })
  .strict();

export const SmartLocksFileSchema = z
  .object({
    devices: z.array(RawSmartLockDeviceSchema),
    accessCodes: z.array(RawAccessCodeSchema),
  })
  .strict();

export const RawKnowledgeEntrySchema = z
  .object({
    resourceId: z.string().regex(/^kne-[0-9a-f]{12}$/),
    status: z.string(),
    aiEligible: z.boolean(),
    latestRevision: z
      .object({
        revision: z.number().int(),
        title: z.string(),
        summary: z.string().nullable(),
        tags: z.array(z.string()),
        bodyMarkdown: z.string(),
        createdAt: z.string(),
        createdBy: z.string(),
      })
      .strict(),
    links: z.array(
      z
        .object({
          resourceType: z.string(),
          resourceId: z.string(),
          linkMode: z.string(),
        })
        .strict(),
    ),
  })
  .strict();

export const KnowledgeFileSchema = z.array(RawKnowledgeEntrySchema);

const RawSituationEventSchema = z
  .object({
    at: z.string(),
    kind: z.string(),
    by: z.string(),
    text: z.string(),
    refs: z
      .object({
        reservationResourceId: z.string().optional(),
        smartLockResourceId: z.string().optional(),
        unitResourceId: z.string().optional(),
        attachments: z.array(z.string()).optional(),
      })
      .strict(),
  })
  .strict();

export const RawSituationSchema = z
  .object({
    id: z.string().min(1),
    title: z.string(),
    whatIsGoingOn: z.string(),
    refs: z
      .object({
        unitResourceIds: z.array(z.string()),
        reservationResourceIds: z.array(z.string()),
      })
      .strict(),
    whatCanStillHappen: z.array(RawSituationEventSchema),
  })
  .strict();

export const SituationsFileSchema = z.array(RawSituationSchema);

export const MetaFileSchema = z
  .object({
    snapshotAt: z.string(),
    timezone: z.string(),
    organisationId: z.string(),
    note: z.string(),
    counts: z.record(z.string(), z.unknown()),
  })
  .strict();

export type RawCity = z.infer<typeof RawCitySchema>;
export type RawProperty = z.infer<typeof RawPropertySchema>;
export type RawBuilding = z.infer<typeof RawBuildingSchema>;
export type RawPropertyNode = RawCity | RawProperty | RawBuilding;
export type RawUnit = z.infer<typeof RawUnitSchema>;
export type RawReservation = z.infer<typeof RawReservationSchema>;
export type RawPerson = z.infer<typeof RawPersonSchema>;
export type RawConversation = z.infer<typeof RawConversationSchema>;
export type RawEmail = z.infer<typeof RawEmailSchema>;
export type RawJob = z.infer<typeof RawJobSchema>;
export type RawSmartLocks = z.infer<typeof SmartLocksFileSchema>;
export type RawKnowledgeEntry = z.infer<typeof RawKnowledgeEntrySchema>;
export type RawSituation = z.infer<typeof RawSituationSchema>;
export type RawMeta = z.infer<typeof MetaFileSchema>;

/**
 * Reads, JSON-parses, and validates a source file against a Zod schema.
 * Fails loudly with the exact file path and Zod issue path on mismatch.
 */
export function parseJsonFile<S extends z.ZodType>(
  filePath: string,
  schema: S,
): z.infer<S> {
  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to read source file "${filePath}": ${detail}`);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in "${filePath}": ${detail}`);
  }

  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    const formattedIssues = result.error.issues
      .map((issue) => {
        const issuePath =
          issue.path.length > 0 ? issue.path.map(String).join(".") : "<root>";
        return `  - ${issuePath}: ${issue.message}`;
      })
      .join("\n");
    throw new Error(
      `Schema validation failed for "${filePath}":\n${formattedIssues}`,
    );
  }

  return result.data as z.infer<S>;
}
