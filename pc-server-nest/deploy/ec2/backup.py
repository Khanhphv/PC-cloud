"""Sao lưu / khôi phục SQLite của pc-server-nest (chạy bằng sudo vì DB thuộc UID 10001).

  backup.py backup  <db> <file-backup>   chép online bằng SQLite backup API, kiểm tra quick_check
  backup.py restore <file-backup> <db>   thay DB, kể cả khi DB cũ hỏng hoặc chưa có (container phải dừng)
  backup.py check   <file-backup>        kiểm tra đọc được và in số dòng, không sửa gì

Dùng backup API thay vì cp vì DB chạy chế độ WAL: chép file thô có thể thiếu dữ liệu nằm
trong -wal. Khôi phục giữ chủ sở hữu file DB để container (user 10001) còn ghi được.
"""

import os
import sqlite3
import stat
import sys
from contextlib import closing
from pathlib import Path


def check(conn):
    if conn.execute('PRAGMA quick_check').fetchall() != [('ok',)]:
        raise SystemExit('Kiểm tra toàn vẹn SQLite lỗi')


def summary(conn):
    # Bảng tiền chỉ có từ bản có thanh toán; deploy.sh vẫn phải sao lưu được DB của bản cũ hơn.
    names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if 'agents' not in names:
        raise SystemExit('Không phải DB của pc-server')
    for table in ('agents', 'clients', 'client_host_access', 'pair_attempts', 'ledger', 'rentals', 'bank_transactions'):
        if table in names:
            print(f"{table}: {conn.execute('SELECT count(*) FROM ' + table).fetchone()[0]}", flush=True)


def verify(file):
    if not file.is_file():
        raise SystemExit('Thiếu file backup')
    # immutable: không tạo -wal/-shm cạnh file backup.
    with sqlite3.connect(file.as_uri() + '?mode=ro&immutable=1', uri=True) as conn:
        check(conn)
        summary(conn)


def backup(source, destination):
    os.umask(0o077)
    if not source.is_file() or destination.exists():
        raise SystemExit('Nguồn không tồn tại hoặc file backup đã có')
    with sqlite3.connect(source.as_uri() + '?mode=ro', uri=True, timeout=10) as original:
        with sqlite3.connect(destination) as copy:
            original.backup(copy)
            check(copy)
            summary(copy)
    print(f'Đã sao lưu SQLite: {destination}', flush=True)


def restore(backup_file, target):
    if not backup_file.is_file() or not target.parent.is_dir():
        raise SystemExit('Thiếu file backup hoặc thư mục chứa DB')
    # Dựng xong ở file tạm rồi mới thay: DB đích hỏng thì SQLite không mở được để ghi đè, và lỗi giữa
    # chừng thì DB cũ còn nguyên.
    os.umask(0o077)
    owner = (target if target.exists() else target.parent).stat()
    mode = stat.S_IMODE(owner.st_mode) if target.exists() else 0o600
    fresh = target.with_name(target.name + '.restoring')
    fresh.unlink(missing_ok=True)
    try:
        # closing: "with connect()" không đóng kết nối, phải đóng để SQLite gộp -wal trước khi đổi tên.
        with closing(sqlite3.connect(backup_file.as_uri() + '?mode=ro', uri=True)) as source:
            with closing(sqlite3.connect(fresh)) as copy:
                source.backup(copy)
                check(copy)
                summary(copy)
        os.chown(fresh, owner.st_uid, owner.st_gid)
        os.chmod(fresh, mode)
        with open(fresh, 'rb') as file:
            os.fsync(file.fileno())
        # Trước khi thay: -wal của DB cũ mà nằm cạnh DB mới thì SQLite có thể áp nhầm.
        for suffix in ('-wal', '-shm'):
            Path(f'{target}{suffix}').unlink(missing_ok=True)
        os.replace(fresh, target)
    finally:
        for suffix in ('', '-wal', '-shm'):
            Path(f'{fresh}{suffix}').unlink(missing_ok=True)
    print(f'Đã khôi phục {target} từ {backup_file}', flush=True)


def main(argv):
    if len(argv) == 3 and argv[1] == 'check':
        return verify(Path(argv[2]))
    if len(argv) != 4 or argv[1] not in ('backup', 'restore'):
        raise SystemExit(__doc__)
    action = backup if argv[1] == 'backup' else restore
    action(Path(argv[2]), Path(argv[3]))


if __name__ == '__main__':
    main(sys.argv)
