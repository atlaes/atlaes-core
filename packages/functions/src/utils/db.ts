import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from '../drizzle/schema';
import { env } from './env';
import { currentCustomerView } from './customer-view-context';

// Create the connection
const connectionString = env.DATABASE_URL;

// Drizzle 0.31 already JSON.stringifies json/jsonb values before handing
// them to postgres.js, whose default serializer stringifies again. That
// stored every jsonb column (audit details, workflow metadata,
// completed_steps, …) as a JSON *string*; Drizzle reads re-parsed it, so the
// app never noticed, but raw SQL readers and jsonb operators saw a string.
// Pass JSON text through untouched; still encode plain objects from raw
// `sql` templates.
const jsonPassthrough = (value: unknown) =>
  typeof value === 'string' ? value : JSON.stringify(value);

// postgres.js only honours custom (de)serialisers declared through `types`;
// a bare `serializers` option is ignored, which is why the double encoding
// survived the first attempt at this fix.
const jsonType = (oid: number) => ({
  to: oid,
  from: [oid],
  serialize: jsonPassthrough,
  parse: (text: string) => JSON.parse(text),
});

const types = { json: jsonType(114), jsonb: jsonType(3802) };
const client = postgres(connectionString, { max: 10, types });
const main = drizzle(client, { schema });

/**
 * For staff looking at a client's account (utils/customer-view-context.ts):
 * PostgreSQL itself refuses every write on this connection, also one that a
 * read route makes on the side. Opened on first use.
 */
let readOnly: typeof main | undefined;
const readOnlyDb = () =>
  (readOnly ??= drizzle(
    postgres(connectionString, {
      max: 3,
      idle_timeout: 30,
      types,
      connection: { default_transaction_read_only: true },
    }),
    { schema }
  ));

// Create the database instance
export const db: typeof main = new Proxy(main, {
  get(target, key, receiver) {
    const source = currentCustomerView() ? readOnlyDb() : target;
    return Reflect.get(source, key, receiver);
  },
});

// Run pending schema migrations (safe to call repeatedly)
export async function runStartupMigrations() {
  try {
    await client`ALTER TABLE shared.users ADD COLUMN IF NOT EXISTS role VARCHAR(20) DEFAULT 'user'`;
    console.log('Startup migrations: schema verified');
  } catch (error) {
    console.error('Startup migrations failed:', error);
  }
}

// Health check function
export async function checkDatabaseConnection() {
  try {
    await client`SELECT 1`;
    return { status: 'healthy', message: 'Database connection successful' };
  } catch (error) {
    return {
      status: 'unhealthy',
      message: 'Database connection failed',
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

// Graceful shutdown
export async function closeDatabaseConnection() {
  await client.end();
}
