#include "crashwriter.h"

#ifdef _WIN32
#include <stdio.h>
#include <string.h>

static bool writeText(HANDLE file, const char* text)
{
    DWORD written = 0;
    const DWORD size = (DWORD)strlen(text);
    return WriteFile(file, text, size, &written, nullptr) && written == size;
}

// Chỉ lấy tên file của module: đường dẫn đầy đủ có thể chứa tên người dùng Windows.
static void describeAddress(DWORD64 address, char* out, size_t size)
{
    HMODULE module = nullptr;
    wchar_t path[MAX_PATH];
    char name[MAX_PATH * 3];
    if (address != 0 &&
            GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
                               (LPCWSTR)(ULONG_PTR)address, &module) && module) {
        const DWORD length = GetModuleFileNameW(module, path, MAX_PATH);
        if (length > 0 && length < MAX_PATH) {
            const wchar_t* base = wcsrchr(path, L'\\');
            if (WideCharToMultiByte(CP_UTF8, 0, base ? base + 1 : path, -1, name, sizeof(name), nullptr, nullptr) > 0) {
                snprintf(out, size, "%s+0x%llX", name, (unsigned long long)(address - (DWORD64)(ULONG_PTR)module));
                return;
            }
        }
    }
    snprintf(out, size, "?+0x%llX", (unsigned long long)address);
}

static bool writeReport(HANDLE file, const char* version, const char* logName, const EXCEPTION_POINTERS* info)
{
    char where[MAX_PATH * 3 + 32];
    char line[sizeof(where) + 64];
    describeAddress((DWORD64)(ULONG_PTR)info->ExceptionRecord->ExceptionAddress, where, sizeof(where));
    snprintf(line, sizeof(line), "\n0x%08lX %s\n", (unsigned long)info->ExceptionRecord->ExceptionCode, where);
    bool ok = writeText(file, version) && writeText(file, line) && writeText(file, logName) && writeText(file, "\n");

#if defined(_M_X64) || defined(__x86_64__) || defined(_M_ARM64)
    CONTEXT context = *info->ContextRecord;
    for (int frame = 0; ok && frame < 64; frame++) {
#ifdef _M_ARM64
        const DWORD64 pc = context.Pc, sp = context.Sp;
#else
        const DWORD64 pc = context.Rip, sp = context.Rsp;
#endif
        if (pc == 0 && frame > 0) {
            break;
        }
        describeAddress(pc, where, sizeof(where));
        snprintf(line, sizeof(line), "#%02d %s\n", frame, where);
        ok = writeText(file, line);

        DWORD64 base = 0;
        PRUNTIME_FUNCTION function = pc ? RtlLookupFunctionEntry(pc, &base, nullptr) : nullptr;
        if (function) {
            PVOID handlerData = nullptr;
            DWORD64 establisher = 0;
            RtlVirtualUnwind(UNW_FLAG_NHANDLER, base, pc, function, &context, &handlerData, &establisher, nullptr);
        } else {
            // Hàm lá, hoặc nhảy tới địa chỉ sai: địa chỉ trả về nằm ở đỉnh stack (x64) hoặc thanh ghi Lr (ARM64).
#ifdef _M_ARM64
            if (context.Lr == pc) {
                break;
            }
            context.Pc = context.Lr;
#else
            SIZE_T read = 0;
            if (!ReadProcessMemory(GetCurrentProcess(), (LPCVOID)(ULONG_PTR)sp, &context.Rip, sizeof(context.Rip), &read) ||
                    read != sizeof(context.Rip)) {
                break;
            }
            context.Rsp += sizeof(DWORD64);
#endif
        }
#ifdef _M_ARM64
        if (context.Pc == pc && context.Sp == sp) {
#else
        if (context.Rip == pc && context.Rsp == sp) {
#endif
            break;
        }
    }
#endif
    return ok;
}

bool writeCrashReport(const wchar_t* path, const char* version, const char* logName, const EXCEPTION_POINTERS* info)
{
    HANDLE file = CreateFileW(path, GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (file == INVALID_HANDLE_VALUE) {
        return false;
    }
    bool ok = false;
#ifdef _MSC_VER
    // Stack đã hỏng thì việc lần stack có thể crash tiếp. Phải chặn ở đây, nếu không app chết trước khi ghi dump.
    __try {
        ok = writeReport(file, version, logName, info);
    } __except (EXCEPTION_EXECUTE_HANDLER) {
        ok = false;
    }
#else
    ok = writeReport(file, version, logName, info);
#endif
    CloseHandle(file);
    return ok;
}
#endif
