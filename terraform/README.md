# Plus2 AWS Infrastructure

Terraform configuration for deploying the Plus2 API backend to AWS.

## Architecture

- **ECS Fargate** - Serverless container hosting (uses Spot instances by default for ~70% cost savings)
- **Application Load Balancer** - HTTP/HTTPS load balancer with WebSocket support
- **RDS PostgreSQL** - Managed database (db.t4g.micro for cost savings)
- **ECR** - Container registry for Docker images
- **VPC** - Isolated network with public/private subnets

## Estimated Costs (dev environment)

| Resource | Monthly Cost |
|----------|-------------|
| RDS db.t4g.micro | ~$12 |
| NAT Gateway | ~$32 |
| ALB | ~$16 |
| Fargate Spot (256 CPU, 512 MB) | ~$3-5 |
| ECR | ~$1 |
| **Total** | **~$65/month** |

> **Note:** NAT Gateway is the biggest cost. For even cheaper dev environments, you could use a NAT instance or put ECS in public subnets.

## Configuration

Use Terraform 1.0 or newer, AWS CLI v2, Git and Docker with Buildx. From this
directory, copy `terraform.tfvars.example` to `terraform.tfvars`. Protect both the
variables file and the Terraform state. They can contain database and provider
credentials.

Supply a random access token secret in `jwt_secret` and a **different** random
refresh token secret in an existing SSM Parameter Store SecureString. Put only
the full parameter ARN in `jwt_refresh_secret_arn`. This configuration grants
the ECS execution role read access to that parameter using the default SSM
encryption key. If you use a customer-managed key, grant the execution role
decryption access to that specific key separately. See
[AWS task execution role permissions](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)
and [SSM parameters in ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/secrets-envvar-ssm-paramstore.html).
After rotating a parameter, replace the tasks to pick up the new value. Changing
the refresh secret requires users to sign in again when renewing their sessions.

Set the Google or WCA credentials for web sign-in. Register the callback URLs
from `ecs.tf` with the respective providers. See [provider setup](../SSO_WCA_SETUP.md).

## Infrastructure

Run `terraform init`, `terraform validate` and `terraform plan` here. Review
changes to the database, network, permissions and service before applying.
For a new environment, create the repository and network first and publish
an image before requesting running tasks. One option is to set
`api_desired_count = 0` initially, apply, publish the image, then update the
tag and set the service's desired count via ECS. The service ignores Terraform
changes to desired count after creation. DNS validation of the ACM certificate
must finish before the HTTPS listener and service can be created. Point the
API domain at the ALB and use the HTTPS `api_url` output for health checks.

## Releasing the API

The script reads the applied Terraform outputs by default. A deployment-only
CLI profile can work without the state file by supplying `AWS_REGION`,
`PLUS2_CLUSTER`, `PLUS2_SERVICE` and `PLUS2_REPOSITORY` together. The last
three are resource names. Use the intended AWS profile in either case.

From the repository root, run

```sh
bash terraform/deploy.sh --check
```

This only reads ECS and ECR. It checks for a stable service with all running
API containers using the same `latest` digest as the registry. For a normal
release to such a service, verify the tests and the commit, then run

```sh
bash terraform/deploy.sh --deploy
```

The script builds the committed monorepo for Linux x86-64, pushes the short
Git SHA, checks the live image again, updates `latest` and waits for ECS. A
rollback or a different running digest fails verification. Check the public
`/health` endpoint as well. If a rollout fails, compare the service and
`latest` digests before retrying. A service rollback alone leaves the registry
tag unchanged.

For a pinned task or first image, run `bash terraform/deploy.sh --publish-only`.
It pushes only the Git tag and leaves the service and `latest` alone. Set
`api_image_tag` to the resulting SHA, review the Terraform plan, apply and verify
the running digest. A forced redeployment cannot change a pinned tag.

Back up the database and review pending migrations before deploying a
schema change. Verify the old and new applications can share the schema during
a rolling deployment, or schedule a maintenance window. Live games and searches
are in memory. Drain active games before replacing the API. Use one API instance
until matchmaking and active game state are shared across instances.

## Cleanup

To destroy all resources:

```bash
terraform destroy
```

> **Warning:** This will delete the database and all data!

## Production considerations

Review database deletion protection, backups and recovery procedures. Restrict
access to Terraform state. Check that the HTTPS certificate, DNS records, log
retention, OAuth providers and task secrets are in place before serving traffic.
