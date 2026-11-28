import { z } from 'zod';
import { IsoDateTime, LanguageCode, UiLocale, Uuid } from './common.js';

/** Human roles. Stored in organization_memberships (never in user_metadata). */
export const ROLES = ['guest', 'auditor', 'admin'] as const;
export const Role = z.enum(ROLES);
export type Role = z.infer<typeof Role>;

export const Organization = z.object({
  id: Uuid,
  name: z.string().min(1),
  /** Arbio dataset organisationId, kept for traceability of imported fixtures. */
  externalRef: z.string().nullable(),
  createdAt: IsoDateTime,
});
export type Organization = z.infer<typeof Organization>;

/** profiles.id = auth.users.id. No secrets, no role here. */
export const Profile = z.object({
  id: Uuid,
  displayName: z.string().min(1),
  preferredLanguage: LanguageCode.nullable(),
  uiLocale: UiLocale,
  createdAt: IsoDateTime,
});
export type Profile = z.infer<typeof Profile>;

export const OrganizationMembership = z.object({
  organizationId: Uuid,
  userId: Uuid,
  role: Role,
  createdAt: IsoDateTime,
});
export type OrganizationMembership = z.infer<typeof OrganizationMembership>;

/** What the API resolves from a verified Supabase JWT. Never trusted from the client body. */
export const SessionContext = z.object({
  userId: Uuid,
  organizationId: Uuid,
  role: Role,
});
export type SessionContext = z.infer<typeof SessionContext>;

/** Landing route per role after /login (AC01). */
export const ROLE_HOME: Record<Role, string> = {
  guest: '/guest',
  auditor: '/audit',
  admin: '/audit',
};
