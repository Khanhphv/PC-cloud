#pragma once

// Phần chạy TRONG lúc app đang crash: chỉ dùng Win32 và vùng nhớ trên stack, không dùng Qt hay cấp phát,
// vì heap có thể đã hỏng. Đọc và gửi báo cáo ở lần mở sau: pccloudcrash.h.
#ifdef _WIN32
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

// Ghi file text: dòng 1 phiên bản, dòng 2 mã lỗi + nơi lỗi, dòng 3 tên file log của lần chạy này, còn lại là
// stack dạng <module>+0x<offset>. Không có nội dung bộ nhớ. Đổi ra tên hàm bằng PDB kèm release (README).
bool writeCrashReport(const wchar_t* path, const char* version, const char* logName, const EXCEPTION_POINTERS* info);
#endif
