data "aws_ami" "ubuntu" {
  most_recent = true
  owners      = ["099720109477"] # Canonical

  filter {
    name   = "name"
    values = ["ubuntu/images/hvm-ssd/ubuntu-jammy-22.04-amd64-server-*"]
  }

  filter {
    name   = "virtualization-type"
    values = ["hvm"]
  }
}

resource "aws_key_pair" "app" {
  key_name   = "pc-cloud-sgp"
  public_key = file(pathexpand(var.ssh_public_key_path))
}

resource "aws_instance" "app" {
  ami                    = data.aws_ami.ubuntu.id
  instance_type          = var.instance_type
  subnet_id              = data.aws_subnets.default.ids[0]
  vpc_security_group_ids = [aws_security_group.app.id]
  key_name               = aws_key_pair.app.key_name
  user_data              = file("${path.module}/cloud-init.sh")

  # Data source "aws_ami" lấy bản Ubuntu mới nhất, nên mỗi khi Canonical phát hành AMI mới thì
  # `terraform apply` sẽ PHÁ và tạo lại instance production (mất DB, mất Docker). Ghim AMI và
  # user_data đã dùng lúc tạo; muốn đổi máy thì bỏ dòng ignore_changes một cách chủ ý.
  lifecycle {
    ignore_changes = [ami, user_data]
  }

  tags = {
    Name = "pc-cloud-sgp"
  }
}

resource "aws_eip" "app" {
  domain = "vpc"

  tags = {
    Name = "pc-cloud-sgp"
  }
}

resource "aws_eip_association" "app" {
  instance_id   = aws_instance.app.id
  allocation_id = aws_eip.app.id
}
