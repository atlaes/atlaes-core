// NAT: the crons and the Stripe webhook are Lambdas inside this VPC (they
// need the private RDS instance), so they sit in private subnets. Without a
// NAT they cannot reach SES or any other AWS/public endpoint and every
// e-mail they send times out. "ec2" runs one fck-nat t4g.nano per AZ
// (~10x cheaper than a managed NAT Gateway); the Fargate backend is in a
// public subnet and does not use it. A bastion added later reuses it.
export const vpc = new sst.aws.Vpc('AtlaesVpc', { nat: 'ec2' });

// ECS Cluster for backend services
export const cluster = new sst.aws.Cluster('AtlaesCluster', { vpc });
