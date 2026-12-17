#pragma once

// Lưu bí mật nhỏ (token đăng nhập app) trong QSettings, mã hóa bằng DPAPI của Windows: chỉ đúng
// tài khoản Windows trên đúng máy giải mã được. Ngoài Windows (không phát hành) lưu nguyên văn.
#include <QByteArray>

#ifdef Q_OS_WIN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <wincrypt.h>
#ifdef _MSC_VER
#pragma comment(lib, "crypt32.lib")
#endif
#endif

namespace PcCloudSecret {

inline QByteArray protect(const QByteArray& plain)
{
#ifdef Q_OS_WIN
    DATA_BLOB in{DWORD(plain.size()), reinterpret_cast<BYTE*>(const_cast<char*>(plain.constData()))};
    DATA_BLOB out{};
    if (!CryptProtectData(&in, L"PC Cloud", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out))
        return {};
    QByteArray result(reinterpret_cast<const char*>(out.pbData), int(out.cbData));
    LocalFree(out.pbData);
    return result;
#else
    return plain;
#endif
}

inline QByteArray unprotect(const QByteArray& sealed)
{
#ifdef Q_OS_WIN
    DATA_BLOB in{DWORD(sealed.size()), reinterpret_cast<BYTE*>(const_cast<char*>(sealed.constData()))};
    DATA_BLOB out{};
    if (sealed.isEmpty() || !CryptUnprotectData(&in, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &out))
        return {};
    QByteArray result(reinterpret_cast<const char*>(out.pbData), int(out.cbData));
    SecureZeroMemory(out.pbData, out.cbData);
    LocalFree(out.pbData);
    return result;
#else
    return sealed;
#endif
}

}
