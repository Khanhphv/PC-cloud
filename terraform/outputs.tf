output "public_ip" {
  description = "Elastic IP của instance — trỏ A record domain gốc + 3 subdomain về IP này"
  value       = aws_eip.app.public_ip
}

output "ssh_command" {
  description = "Lệnh SSH vào instance"
  value       = "ssh -i ~/.ssh/pc-cloud-sgp ubuntu@${aws_eip.app.public_ip}"
}

output "dns_records_to_create" {
  description = "A record cần tự trỏ tay ở DNS provider của pc-gaming.cloud (Terraform không đụng DNS)"
  value = {
    "pc-gaming.cloud"           = aws_eip.app.public_ip
    "headscale.pc-gaming.cloud" = aws_eip.app.public_ip
    "derp.pc-gaming.cloud"      = aws_eip.app.public_ip
    "server.pc-gaming.cloud"    = aws_eip.app.public_ip
  }
}
