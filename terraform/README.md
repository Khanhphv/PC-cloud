# Terraform — hạ tầng Singapore (AWS ap-southeast-1)

Dựng **1 EC2 instance** (Ubuntu 22.04) chạy chung cả 2 docker-compose stack hiện có của dự án:
`pc-server/docker-compose.yml` (server điều phối) và `pc-server/headscale/docker-compose.yml`
(Headscale control-plane + derper DERP relay + Caddy). Lý do chạy chung 1 instance: quy mô 1
operator, 2 stack không đụng cổng nhau (`8080` / Caddy `80`+`443`+`8443` / derper `3340`+`3478/udp`; `8080` và `3340` chỉ dùng nội bộ, Caddy gọi vào, không mở ra Internet).

**Terraform ở đây CHỈ dựng hạ tầng** (network, security group, EC2, Elastic IP, cài sẵn Docker
qua `cloud-init.sh`). Terraform **KHÔNG** tự deploy app, không đụng `.env`/secrets, không trỏ DNS.
Các bước đó vẫn làm tay như `pc-server/README.md` và `pc-server/headscale/README.md` đã hướng dẫn
— chỉ khác là SSH vào instance do Terraform dựng, thay vì VPS thuê tay.

**Chưa kiểm chứng**: chưa từng `terraform apply` lên tài khoản AWS thật — chưa xác nhận security
group/user-data chạy đúng trên EC2 thật. Theo tinh thần "chưa kiểm chứng" (`docs/unverified-on-windows.md`): chạy thật
rồi báo log/lỗi để sửa tiếp.

## Chi phí tham khảo

`t3.small` (2 vCPU/2GB) ở `ap-southeast-1` — vài USD/tháng (on-demand). Elastic IP miễn phí khi còn
gắn vào instance đang chạy, tính phí nếu bỏ không dùng.

## Điều kiện trước

- Có tài khoản AWS + access key/secret key (hoặc AWS SSO) đã cấu hình cho AWS CLI
  (`aws configure`, hoặc biến môi trường `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY`).
- Đã cài `terraform` (>= 1.5).

## Cài lần đầu

1. **Tạo SSH key mới riêng cho VPS này** (không dùng chung key cá nhân sẵn có):
   ```bash
   ssh-keygen -t ed25519 -f ~/.ssh/pc-cloud-sgp -C "pc-cloud-sgp" -N ""
   ```
2. ```bash
   cp terraform.tfvars.example terraform.tfvars   # điền allowed_ssh_cidr = IP của bạn (vd 1.2.3.4/32)
   terraform init
   terraform plan
   terraform apply
   ```
3. Lấy IP vừa dựng:
   ```bash
   terraform output public_ip
   ```
4. **Trỏ DNS tay** (Terraform không làm bước này) — vào DNS provider của `pc-gaming.cloud`, tạo 4 A record
   về IP ở bước 3 (xem `terraform output dns_records_to_create`). Mọi host đều qua Caddy cổng 443
   (8443 giữ thêm cho agent/client bản cũ):

   | Tên | Dùng cho |
   |---|---|
   | `pc-gaming.cloud` (domain gốc) | Trang giới thiệu (`pc-server-nest`); `/app/...` chuyển hướng sang `server.` |
   | `server.pc-gaming.cloud` | `pc-server-nest`: web quản trị `/app/`, API, agent WebSocket |
   | `headscale.pc-gaming.cloud` | Headscale |
   | `derp.pc-gaming.cloud` | derper (DERP relay qua Caddy; STUN 3478/udp đi thẳng) |

5. SSH vào instance (lệnh đầy đủ: `terraform output ssh_command`):
   ```bash
   ssh -i ~/.ssh/pc-cloud-sgp ubuntu@<public_ip>
   ```
6. Copy 2 thư mục `pc-server/` và `pc-server/headscale/` lên instance (ví dụ `scp -r` hoặc `git clone`
   repo riêng trên instance), rồi làm đúng như README gốc của từng thư mục:
   - `pc-server/headscale/README.md` § "Cài lần đầu" (từ bước 3 — DNS đã trỏ ở bước 4 trên) để dựng
     Headscale + derper + Caddy, tạo pre-auth key.
   - `pc-server/README.md` § "Chạy bằng Docker" để dựng `pc-server`, điền `TS_AUTHKEY`/`TS_LOGIN_SERVER`
     lấy từ bước trên.

## Khi cần đổi

- `terraform plan`/`terraform apply` lại sau khi sửa `.tf`.
- `terraform destroy` để xóa toàn bộ hạ tầng (sẽ mất Elastic IP — nhớ cập nhật lại DNS nếu dựng lại).

## Việc KHÔNG làm ở đây (xem thêm `AGENTS.md` § Lộ trình, `docs/design-decisions.md`)

- Không quản lý DNS bằng Terraform (Cloudflare/Route53...) — trỏ tay.
- Không dùng remote state backend (S3/DynamoDB lock) — state local (`terraform.tfstate`, đã gitignore).
- Không tự động deploy app bằng Terraform provisioner/Ansible, không làm CI/CD — để sau khi verify
  xong 1 lần deploy tay thật trên VPS này.
