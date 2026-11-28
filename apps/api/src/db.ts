import postgres from 'postgres';
import { Role, UiLocale, Uuid } from '@arbio/contracts';

export type DatabaseSql = postgres.Sql;
export type TransactionSql = postgres.TransactionSql;

export interface ProfileRecord {
  userId: string;
  organizationId: string;
  role: Role;
  displayName: string;
  uiLocale: UiLocale;
}

export type ProfileLoader = (userId: string) => Promise<ProfileRecord | null>;

export interface Database {
  readonly sql: DatabaseSql;
  loadProfile: ProfileLoader;
  close(): Promise<void>;
}

interface RawProfileRow {
  id: string;
  org_id: string;
  role: string;
  display_name: string | null;
  locale: string;
}

export function createDatabase(
  databaseUrl: string,
  options?: { poolMax?: number },
): Database {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error('DATABASE_URL is required to initialize the database client.');
  }

  const rawPoolMax = options?.poolMax ?? Number.parseInt(process.env['DB_POOL_MAX'] ?? '25', 10);
  const poolMax = Number.isFinite(rawPoolMax) && rawPoolMax >= 5 ? Math.min(rawPoolMax, 100) : 25;

  const sql = postgres(databaseUrl, {
    max: poolMax,
    idle_timeout: 20,
    connect_timeout: 10,
    onnotice: false,
  });

  async function loadProfile(userId: string): Promise<ProfileRecord | null> {
    const parsedUserId = Uuid.safeParse(userId);
    if (!parsedUserId.success) {
      return null;
    }

    const rows = await sql<RawProfileRow[]>`
      select id, org_id, role, display_name, locale
      from public.profiles
      where id = ${parsedUserId.data}::uuid
      limit 1
    `;

    const row = rows[0];
    if (!row) {
      return null;
    }

    const roleParsed = Role.safeParse(row.role);
    const orgParsed = Uuid.safeParse(row.org_id);
    const localeParsed = UiLocale.safeParse(row.locale);
    if (!roleParsed.success || !orgParsed.success) {
      return null;
    }

    return {
      userId: parsedUserId.data,
      organizationId: orgParsed.data,
      role: roleParsed.data,
      displayName: row.display_name ?? '',
      uiLocale: localeParsed.success ? localeParsed.data : 'en',
    };
  }

  return {
    sql,
    loadProfile,
    async close() {
      await sql.end({ timeout: 5 });
    },
  };
}
