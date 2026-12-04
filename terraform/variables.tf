variable "region" {
  description = "AWS region — Singapore"
  type        = string
  default     = "ap-southeast-1"
}

variable "instance_type" {
  description = "Loại EC2 instance. t3.small đủ cho pc-server (SQLite nhẹ) + Headscale/derper/Caddy ở quy mô 1 operator."
  type        = string
  default     = "t3.small"
}

variable "ssh_public_key_path" {
  description = "Đường dẫn tới PUBLIC key SSH riêng cho VPS này (tạo mới bằng ssh-keygen, xem README.md — không dùng chung key cá nhân sẵn có)."
  type        = string
  default     = "~/.ssh/pc-cloud-sgp.pub"
}

variable "allowed_ssh_cidr" {
  description = "CIDR được phép SSH vào instance (vd IP của bạn + /32). KHÔNG để 0.0.0.0/0."
  type        = string
}
