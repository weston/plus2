output "aws_region" {
  description = "AWS region"
  value       = var.aws_region
}

output "vpc_id" {
  description = "VPC ID"
  value       = aws_vpc.main.id
}

output "alb_dns_name" {
  description = "ALB DNS name for the DNS alias"
  value       = aws_lb.main.dns_name
}

output "alb_zone_id" {
  description = "ALB Zone ID (for Route53 alias records)"
  value       = aws_lb.main.zone_id
}

output "ecr_repository_url" {
  description = "ECR repository URL"
  value       = aws_ecr_repository.api.repository_url
}

output "rds_endpoint" {
  description = "RDS endpoint"
  value       = aws_db_instance.main.endpoint
}

output "rds_address" {
  description = "RDS address (without port)"
  value       = aws_db_instance.main.address
}

output "ecs_cluster_name" {
  description = "ECS cluster name"
  value       = aws_ecs_cluster.main.name
}

output "ecs_service_name" {
  description = "ECS service name"
  value       = aws_ecs_service.api.name
}

output "api_url" {
  description = "API URL"
  value       = "https://${aws_acm_certificate.api.domain_name}"
}

output "api_image_tag" {
  description = "API tag configured in the task definition"
  value       = var.api_image_tag
}

output "deploy_commands" {
  description = "Run from the root of the Plus2 repository"
  value = var.api_image_tag == "latest" ? "bash terraform/deploy.sh" : join("\n", [
    "bash terraform/deploy.sh --publish-only",
    "# Set api_image_tag to the published commit tag, review the plan and apply.",
  ])
}
