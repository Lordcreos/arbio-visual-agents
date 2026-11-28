import path from "node:path";
import type { z } from "zod";
import {
  ConversationsFileSchema,
  EmailsFileSchema,
  JobsFileSchema,
  KnowledgeFileSchema,
  MetaFileSchema,
  parseJsonFile,
  PeopleFileSchema,
  PropertiesFileSchema,
  ReservationsFileSchema,
  SituationsFileSchema,
  SmartLocksFileSchema,
  UnitsFileSchema,
} from "./schemas.js";

/** Every source file in `data/`, with the schema that validates it. */
export const SOURCE_FILES = {
  meta: { file: "_meta.json", schema: MetaFileSchema },
  properties: { file: "properties.json", schema: PropertiesFileSchema },
  units: { file: "units.json", schema: UnitsFileSchema },
  reservations: { file: "reservations.json", schema: ReservationsFileSchema },
  conversations: { file: "conversations.json", schema: ConversationsFileSchema },
  knowledge: { file: "knowledge.json", schema: KnowledgeFileSchema },
  people: { file: "people.json", schema: PeopleFileSchema },
  jobs: { file: "cleaning_and_repairs.json", schema: JobsFileSchema },
  smartLocks: { file: "smart_locks.json", schema: SmartLocksFileSchema },
  emails: { file: "emails.json", schema: EmailsFileSchema },
  situations: { file: "situations.json", schema: SituationsFileSchema },
} as const;

type SourceFiles = typeof SOURCE_FILES;
export type RawSource = {
  [K in keyof SourceFiles]: z.infer<SourceFiles[K]["schema"]>;
};

/** Absolute path of one source file inside the pack root (`<root>/data/<file>`). */
export function sourceFilePath(sourceDir: string, key: keyof SourceFiles): string {
  return path.join(sourceDir, "data", SOURCE_FILES[key].file);
}

/** Loads and validates every source file. Throws on the first invalid file. */
export function loadSource(sourceDir: string): RawSource {
  return {
    meta: parseJsonFile(sourceFilePath(sourceDir, "meta"), MetaFileSchema),
    properties: parseJsonFile(
      sourceFilePath(sourceDir, "properties"),
      PropertiesFileSchema,
    ),
    units: parseJsonFile(sourceFilePath(sourceDir, "units"), UnitsFileSchema),
    reservations: parseJsonFile(
      sourceFilePath(sourceDir, "reservations"),
      ReservationsFileSchema,
    ),
    conversations: parseJsonFile(
      sourceFilePath(sourceDir, "conversations"),
      ConversationsFileSchema,
    ),
    knowledge: parseJsonFile(
      sourceFilePath(sourceDir, "knowledge"),
      KnowledgeFileSchema,
    ),
    people: parseJsonFile(sourceFilePath(sourceDir, "people"), PeopleFileSchema),
    jobs: parseJsonFile(sourceFilePath(sourceDir, "jobs"), JobsFileSchema),
    smartLocks: parseJsonFile(
      sourceFilePath(sourceDir, "smartLocks"),
      SmartLocksFileSchema,
    ),
    emails: parseJsonFile(sourceFilePath(sourceDir, "emails"), EmailsFileSchema),
    situations: parseJsonFile(
      sourceFilePath(sourceDir, "situations"),
      SituationsFileSchema,
    ),
  };
}
