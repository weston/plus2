#!/usr/bin/env bash
# Release a committed API image. --check reads AWS state without publishing.
set -euo pipefail
umask 077
export AWS_PAGER=''
TF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$TF_DIR/.." && pwd)"
cd "$ROOT"

fail() { echo "$*" >&2; exit 1; }
mode=${1:---deploy}
case "$mode" in
  --check|--publish-only|--deploy) ;;
  *) fail "Usage: terraform/deploy.sh [--check|--publish-only|--deploy]" ;;
esac
[[ $# -le 1 ]] || fail "Supply a single mode."

# A deployment-only CLI profile can use explicit resource names and never
# needs the Terraform state file (which may contain secrets).
if [[ -n "${PLUS2_CLUSTER:-}${PLUS2_SERVICE:-}${PLUS2_REPOSITORY:-}" ]]; then
  CLUSTER=${PLUS2_CLUSTER:?Set PLUS2_CLUSTER}
  SERVICE=${PLUS2_SERVICE:?Set PLUS2_SERVICE}
  REPO=${PLUS2_REPOSITORY:?Set PLUS2_REPOSITORY}
  REGION=${AWS_REGION:?Set AWS_REGION}
  URL=$(aws ecr describe-repositories --region "$REGION" --repository-names "$REPO" \
    --query 'repositories[0].repositoryUri' --output text)
else
  output() { terraform -chdir="$TF_DIR" output -raw "$1"; }
  URL=$(output ecr_repository_url)
  REPO=${URL#*/}
  CLUSTER=$(output ecs_cluster_name)
  SERVICE=$(output ecs_service_name)
  REGION=$(output aws_region)
  if [[ "$mode" != --publish-only && "$(output api_image_tag)" != latest ]]; then
    fail "Task image is pinned. Publish with --publish-only and update api_image_tag through Terraform."
  fi
fi
[[ "$URL" == *".dkr.ecr.$REGION.amazonaws.com/$REPO" ]] || fail "Unexpected ECR repository."
echo "Target $CLUSTER / $SERVICE in $REGION, repository $REPO"

digest() {
  aws ecr describe-images --region "$REGION" --repository-name "$REPO" --image-ids "imageTag=$1" \
    --query 'imageDetails[0].imageDigest' --output text
}

# Verify the running task, not just Terraform's last applied setting. A forced
# redeployment of an older pinned task would otherwise restart the old image.
check_live() {
  local state active running desired count rollout task_ids images expected seen=0 image hash status
  local -a tasks
  state=$(aws ecs describe-services --region "$REGION" --cluster "$CLUSTER" --services "$SERVICE" \
    --query 'services[0].[status,runningCount,desiredCount,length(deployments),deployments[0].rolloutState]' --output text)
  read -r active running desired count rollout <<< "$state"
  [[ "$active" == ACTIVE && "$rollout" == COMPLETED && "$count" == 1 && "$running" == "$desired" && "$running" -gt 0 ]] ||
    fail "Expected a stable service with running tasks. Check deployments before proceeding."
  task_ids=$(aws ecs list-tasks --region "$REGION" --cluster "$CLUSTER" --service-name "$SERVICE" \
    --query 'taskArns' --output text)
  read -r -a tasks <<< "$task_ids"
  [[ "${#tasks[@]}" == "$desired" ]] || fail "Task count changed. Check the deployment."
  images=$(aws ecs describe-tasks --region "$REGION" --cluster "$CLUSTER" --tasks "${tasks[@]}" \
    --query 'tasks[].containers[?name==`api`].[image,imageDigest,lastStatus] | []' --output text)
  expected=$(digest latest)
  [[ "$expected" == sha256:* ]] || fail "Missing the latest image."
  while read -r image hash status; do
    [[ "$image" == "$URL:latest" ]] || fail "Unexpected or pinned API image. Review the task definition."
    [[ "$status" == RUNNING && "$hash" == "$expected" ]] || fail "Running API differs from ECR latest."
    seen=$((seen + 1))
  done <<< "$images"
  [[ "$seen" == "$desired" ]] || fail "Expected one API container per task."
  printf '%s\n' "$expected"
}

if [[ "$mode" != --publish-only ]]; then
  previous=$(check_live)
  echo "Stable API image $previous"
  if [[ "$mode" == --check ]]; then exit 0; fi
fi

revision=$(git rev-parse HEAD)
tag=$(git rev-parse --short HEAD)
[[ -z "$(git status --porcelain)" ]] || fail "Commit or set aside local changes first."
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir "$scratch/source" "$scratch/registry"
git archive "$revision" | tar -x -C "$scratch/source"
docker buildx build --platform linux/amd64 --provenance=false --load \
  --label "org.opencontainers.image.revision=$revision" -t "$URL:$tag" \
  -f "$scratch/source/apps/api/Dockerfile" "$scratch/source"

# Keep the short-lived registry login out of the user's Docker configuration.
endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
registry_docker() { DOCKER_CONFIG="$scratch/registry" DOCKER_HOST="$endpoint" docker "$@"; }
aws ecr get-login-password --region "$REGION" |
  registry_docker login --username AWS --password-stdin "${URL%%/*}"
registry_docker push "$URL:$tag"
published=$(digest "$tag")
[[ "$published" == sha256:* ]] || fail "No ECR digest for $tag."
echo "Published $tag $published"
if [[ "$mode" == --publish-only ]]; then exit 0; fi

current=$(check_live)
[[ "$current" == "$previous" ]] || fail "The service changed during the build."
docker tag "$URL:$tag" "$URL:latest"
registry_docker push "$URL:latest"
[[ "$(digest latest)" == "$published" ]] || fail "The latest tag differs from the built image."
aws ecs update-service --region "$REGION" --cluster "$CLUSTER" --service "$SERVICE" \
  --force-new-deployment --query 'service.serviceName' --output text
aws ecs wait services-stable --region "$REGION" --cluster "$CLUSTER" --services "$SERVICE"
current=$(check_live)
[[ "$current" == "$published" ]] || fail "ECS did not deploy the published image."
echo "Verified $tag on $SERVICE ($published)"
