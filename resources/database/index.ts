import { vpc } from '../network';

const isProduction = $app.stage === 'production';

// PostgreSQL Database
//
// SST's defaults are skipFinalSnapshot: true, no deletion protection and
// deleteBeforeReplace, so a removed or replaced component would drop the
// database with no snapshot (removal: 'retain' does not cover RDS). Client
// data lives here: block deletion and keep a final snapshot on every stage
// that has this resource. To remove a stage on purpose, turn
// deletionProtection off and deploy first.
export const postgres = new sst.aws.Postgres('AtlaesDatabase', {
  vpc,
  proxy: false,
  version: '16.6',
  dev: {
    username: 'vbl_user',
    password: 'vbl_password',
    database: 'vbl_development',
    port: 5432,
    host: 'localhost',
  },
  transform: {
    instance: (args) => {
      args.deletionProtection = true;
      args.skipFinalSnapshot = false;
      args.finalSnapshotIdentifier = `atlaes-${$app.stage}-db-final`;
      args.backupRetentionPeriod = isProduction ? 14 : 7;
      args.copyTagsToSnapshot = true;
    },
  },
});
