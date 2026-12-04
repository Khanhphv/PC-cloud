output "public_ip" {
  description = "Elastic IP của instance — trỏ A record 3 subdomain về IP này"
  value       = aws_eip.app.public_ip
}

output "ssh_command" {
  description = "Lệnh SSH vào instance"
  value       = "ssh -i ~/.ssh/pc-cloud-sgp ubuntu@${aws_eip.app.public_ip}"
}

output "dns_records_to_create" {
  description = "A record cần tự trỏ tay ở DNS provider của vsharp.net (Terraform không đụng DNS)"
  value = {
    "headscale.pc-cloud.vsharp.net" = aws_eip.app.public_ip
    "derp.pc-cloud.vsharp.net"      = aws_eip.app.public_ip
    "server.pc-cloud.vsharp.net"    = aws_eip.app.public_ip
  }
}
