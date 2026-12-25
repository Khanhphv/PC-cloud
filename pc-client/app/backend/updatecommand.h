#pragma once

#include <QString>

// Dựng lệnh PowerShell cài bản cập nhật: đợi app thoát, chạy msiexec, mở lại app.
// Hàm thuần (không gọi API Windows) để có UT trên mọi hệ điều hành.
struct PcCloudUpdateCommand
{
    qint64 pid = 0;
    QString package;    // file MSI, nằm trong thư mục riêng (xóa cả thư mục sau khi cài)
    QString previous;   // app đang chạy, mở lại khi cài lỗi
    QString installed;  // app sau khi cài
    QString msiexec;
    QString log;        // log của msiexec, để ngoài thư mục chứa MSI

    QString script() const
    {
        return QStringLiteral(
            "$ErrorActionPreference='Stop';"
            "$old=Get-Process -Id %1 -ErrorAction SilentlyContinue;"
            "$package=%2; $previous=%3; $installed=%4; $log=%6;"
            "try {"
            "  if ($old -and !$old.WaitForExit(20000)) { throw 'PC Cloud is still running' };"
            "  $arguments='/i ' + [char]34 + $package + [char]34 + ' /passive /norestart /l*v ' + [char]34 + $log + [char]34;"
            "  $result=Start-Process -FilePath %5 -ArgumentList $arguments -Wait -PassThru;"
            "  if ($result.ExitCode -eq 0 -and (Test-Path -LiteralPath $installed)) { Start-Process -FilePath $installed }"
            "  elseif ($result.ExitCode -eq 3010) {"
            "    Add-Type -AssemblyName System.Windows.Forms;"
            "    [void][Windows.Forms.MessageBox]::Show('Restart Windows to finish updating.', 'PC Cloud');"
            "  } else { throw ('Windows Installer: ' + $result.ExitCode + [Environment]::NewLine + $log) }"
            "} catch {"
            "  if ((!$old -or $old.HasExited) -and (Test-Path -LiteralPath $previous)) { Start-Process -FilePath $previous };"
            "  Add-Type -AssemblyName System.Windows.Forms;"
            "  [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'PC Cloud');"
            "} finally { Remove-Item -LiteralPath (Split-Path -Parent $package) -Recurse -Force -ErrorAction SilentlyContinue }")
            .arg(pid).arg(quote(package), quote(previous), quote(installed), quote(msiexec), quote(log));
    }

private:
    // Qt trả đường dẫn dấu "/", msiexec có thể không mở được MSI (lỗi 1619). Không dùng
    // QDir::toNativeSeparators vì ngoài Windows nó không đổi gì, UT sẽ không bắt được lỗi.
    static QString quote(QString path)
    {
        return "'" + path.replace('/', '\\').replace("'", "''") + "'";
    }
};
