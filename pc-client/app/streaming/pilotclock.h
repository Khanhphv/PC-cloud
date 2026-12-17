#pragma once

#include <QByteArray>
#include <QtGlobal>
#include <atomic>

class PilotClock
{
public:
    void configure(qint64 priorDeadline) {
        m_Enabled = true;
        m_Deadline.store(priorDeadline);
    }

    bool enabled() const { return m_Enabled; }
    qint64 deadline() const { return m_Deadline.load(); }

    void confirmDeadline(qint64 end) {
        qint64 unset = 0;
        if (m_Enabled && end > 0)
            m_Deadline.compare_exchange_strong(unset, end);
    }

    bool expired(qint64 now) const {
        const auto end = deadline();
        return end > 0 && now >= end;
    }

private:
    bool m_Enabled = false;
    std::atomic<qint64> m_Deadline{0};
};

// Nhắc giờ thuê trong lúc stream (overlay chữ của stream). Chuỗi ASCII không dấu vì font overlay
// (ModeSeven) không có glyph tiếng Việt. Hiện 10 giây khi còn 5 phút, hiện liên tục phút cuối,
// và 5 giây khi người thuê bấm Ctrl+Alt+Shift+T.
class PilotReminder
{
public:
    // Gọi mỗi vòng lặp stream (ít nhất 1 lần/giây). Trả true khi chữ cần hiện đổi.
    bool update(qint64 deadline, qint64 now, bool showRequested) {
        QByteArray next;
        if (deadline > 0) {
            const qint64 left = deadline > now ? (deadline - now + 999) / 1000 : 0;
            if (left <= 300 && !m_Warned) {
                m_Warned = true;
                m_ShowUntil = now + 10000;
            }
            if (showRequested)
                m_ShowUntil = qMax(m_ShowUntil, now + 5000);
            if (left <= 60)
                next = "PC Cloud: con " + QByteArray::number(left) + " giay, het gio PC se tu ngat";
            else if (now < m_ShowUntil)
                next = "PC Cloud: con " + clock(left) + " (Ctrl+Alt+Shift+Q de thoat)";
        }
        if (next == m_Text)
            return false;
        m_Text = next;
        return true;
    }

    const QByteArray& text() const { return m_Text; }

    static QByteArray clock(qint64 seconds) {
        const qint64 h = seconds / 3600, m = seconds / 60 % 60, s = seconds % 60;
        const QByteArray mm = QByteArray::number(m).rightJustified(h ? 2 : 1, '0');
        const QByteArray ss = QByteArray::number(s).rightJustified(2, '0');
        return (h ? QByteArray::number(h) + ":" : QByteArray()) + mm + ":" + ss;
    }

private:
    bool m_Warned = false;
    qint64 m_ShowUntil = 0;
    QByteArray m_Text;
};
